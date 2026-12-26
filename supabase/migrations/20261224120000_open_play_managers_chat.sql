-- Phase 3 Open Play upgrades:
--   1. Per-session managers (up to 5 per session; club staff or trusted club members)
--      scoped strictly to that session (no club admin/revenue access).
--   2. Optional payment confirmation delegation per session (still never their own).
--   3. Participant-only group chat (open_play_messages) with rate limits, cap,
--      pinned host announcements, and moderation (pin/unpin/delete).
--
-- Safety & invariants:
--   * Additive only; closed tables with restrictive RLS & revoked grants.
--   * Every foreign key has a covering index; every function sets search_path = ''.

do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_registrations') is null
     or to_regprocedure('private.can_manage_open_play_session(uuid, uuid, uuid)') is null
     or to_regprocedure('private.public_roster_display_name(text, text, text)') is null
     or to_regprocedure('private.tidy_name(text)') is null
     or to_regprocedure('public.staff_decide_open_play_registration(uuid, text, text)') is null then
    raise exception 'Required prerequisites missing before 20261224120000_open_play_managers_chat.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Tables & covering foreign-key indexes
-- ---------------------------------------------------------------------------

create table if not exists public.open_play_managers (
  club_id uuid not null,
  open_play_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  can_confirm_payments boolean not null default false,
  assigned_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (club_id, open_play_id, user_id),
  constraint open_play_managers_open_play_fk
    foreign key (club_id, open_play_id) references public.open_plays (club_id, id) on delete cascade
);

create index if not exists open_play_managers_user_id on public.open_play_managers (user_id);
create index if not exists open_play_managers_assigned_by on public.open_play_managers (assigned_by);

alter table public.open_play_managers enable row level security;
revoke all on table public.open_play_managers from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_managers;
create policy no_direct_api_access on public.open_play_managers
  as restrictive for all to anon, authenticated using (false) with check (false);

create table if not exists public.open_play_messages (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  open_play_id uuid not null,
  sender_user_id uuid not null references auth.users (id) on delete cascade,
  body text not null constraint open_play_messages_body_check
    check (char_length(body) between 1 and 500 and body = btrim(body)),
  is_announcement boolean not null default false,
  is_pinned boolean not null default false,
  deleted_at timestamptz,
  deleted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint open_play_messages_open_play_fk
    foreign key (club_id, open_play_id) references public.open_plays (club_id, id) on delete cascade
);

create index if not exists open_play_messages_session_created
  on public.open_play_messages (club_id, open_play_id, created_at desc);
create index if not exists open_play_messages_sender
  on public.open_play_messages (sender_user_id);
create index if not exists open_play_messages_deleted_by
  on public.open_play_messages (deleted_by);

alter table public.open_play_messages enable row level security;
revoke all on table public.open_play_messages from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_messages;
create policy no_direct_api_access on public.open_play_messages
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 2. Extend session authority helper to include assigned session managers
-- ---------------------------------------------------------------------------

create or replace function private.can_manage_open_play_session(
  p_club_id uuid,
  p_open_play_id uuid,
  p_venue_id uuid
)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_role public.user_role;
begin
  if v_user is null or p_club_id is null then
    return false;
  end if;
  if private.is_platform_superadmin() then
    return private.current_club_id() = p_club_id;
  end if;
  if exists (
    select 1 from public.open_play_managers om
    where om.club_id = p_club_id
      and om.open_play_id = p_open_play_id
      and om.user_id = v_user
      and (
        exists (
          select 1 from public.club_staff_roles csr
          where csr.club_id = p_club_id and csr.user_id = v_user and csr.is_active
        )
        or exists (
          select 1 from public.members m
          where m.club_id = p_club_id and m.user_id = v_user and m.status <> 'suspended'::public.member_status
        )
      )
  ) then
    return true;
  end if;
  if private.current_club_id() is distinct from p_club_id then
    return false;
  end if;
  v_role := private.current_club_role(p_club_id);
  if v_role = 'admin'::public.user_role then
    return true;
  end if;
  if v_role = 'staff'::public.user_role then
    return p_venue_id is null or coalesce(private.can_operate_venue(p_club_id, p_venue_id), false);
  end if;
  return false;
end;
$$;

create or replace function private.can_participate_open_play_chat(
  p_club_id uuid,
  p_open_play_id uuid,
  p_venue_id uuid
)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    return false;
  end if;
  if private.can_manage_open_play_session(p_club_id, p_open_play_id, p_venue_id) then
    return true;
  end if;
  if exists (
    select 1
    from public.open_play_registrations r
    join public.members m on m.club_id = r.club_id and m.id = r.member_id
    where r.club_id = p_club_id
      and r.open_play_id = p_open_play_id
      and m.user_id = v_user
      and r.status = 'confirmed'
  ) then
    return true;
  end if;
  if exists (
    select 1
    from public.open_play_signups su
    join public.members m on m.club_id = su.club_id and m.id = su.member_id
    where su.club_id = p_club_id
      and su.open_play_id = p_open_play_id
      and m.user_id = v_user
      and su.status = 'joined'::public.open_play_signup_status
  ) then
    return true;
  end if;
  return false;
end;
$$;

-- Allow delegated session managers with can_confirm_payments=true to view payment proof screenshots
-- for registrations belonging to their assigned session (still checking active club status).
create or replace function private.can_view_event_payment_proof(p_proof_id uuid)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_proof public.event_payment_proofs;
  v_role public.user_role;
  v_venue_id uuid;
begin
  if v_user is null or p_proof_id is null then
    return false;
  end if;

  select * into v_proof
  from public.event_payment_proofs p
  where p.id = p_proof_id;

  if not found then
    return false;
  end if;
  if v_proof.uploaded_by = v_user then
    return true;
  end if;
  if private.is_platform_superadmin() then
    return true;
  end if;

  v_role := private.current_club_role(v_proof.club_id);
  if v_role = 'admin'::public.user_role then
    return true;
  end if;

  if v_proof.kind = 'open_play' then
    if exists (
      select 1
      from public.open_play_registrations r
      join public.members m on m.club_id = r.club_id and m.id = r.member_id
      where r.id = v_proof.open_play_registration_id
        and m.user_id = v_user
    ) then
      return true;
    end if;
    if v_role = 'staff'::public.user_role then
      select op.venue_id into v_venue_id
      from public.open_play_registrations r
      join public.open_plays op on op.club_id = r.club_id and op.id = r.open_play_id
      where r.id = v_proof.open_play_registration_id;
      if private.can_operate_venue(v_proof.club_id, v_venue_id) is true then
        return true;
      end if;
    end if;
    return exists (
      select 1
      from public.open_play_registrations r
      join public.open_play_managers om
        on om.club_id = r.club_id
       and om.open_play_id = r.open_play_id
       and om.user_id = v_user
       and om.can_confirm_payments
      where r.id = v_proof.open_play_registration_id
        and r.club_id = v_proof.club_id
        and (
          exists (
            select 1 from public.club_staff_roles csr
            where csr.club_id = v_proof.club_id and csr.user_id = v_user and csr.is_active
          )
          or exists (
            select 1 from public.members m
            where m.club_id = v_proof.club_id and m.user_id = v_user and m.status <> 'suspended'::public.member_status
          )
        )
    );
  end if;

  if v_proof.kind = 'tournament' then
    if exists (
      select 1
      from public.club_tournament_registrations r
      left join public.members m1 on m1.club_id = r.club_id and m1.id = r.member_id
      left join public.members m2 on m2.club_id = r.club_id and m2.id = r.partner_member_id
      where r.id = v_proof.tournament_registration_id
        and (m1.user_id = v_user or m2.user_id = v_user)
    ) then
      return true;
    end if;
    if v_role = 'staff'::public.user_role then
      select t.venue_id into v_venue_id
      from public.club_tournament_registrations r
      join public.club_tournaments t on t.club_id = r.club_id and t.id = r.tournament_id
      where r.id = v_proof.tournament_registration_id;
      return v_venue_id is null or private.can_operate_venue(v_proof.club_id, v_venue_id) is true;
    end if;
    return false;
  end if;

  return false;
end;
$$;

-- Allow delegated session managers with can_confirm_payments=true to confirm/reject payments
-- for their assigned session (still never their own registration).
create or replace function public.staff_decide_open_play_registration(
  p_registration_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_reg public.open_play_registrations;
  v_op public.open_plays;
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_role public.user_role;
  v_is_delegated boolean := false;
  v_tx_id uuid := null;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_decision not in ('confirm', 'reject') then
    raise exception 'Choose confirm or reject' using errcode = '22023';
  end if;
  if v_decision = 'reject' and (v_reason is null or char_length(v_reason) > 200) then
    raise exception 'Enter a short reason (1 to 200 characters)' using errcode = '22023';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
    if v_reg.club_id <> v_club then
      raise exception 'Registration not found' using errcode = 'P0002';
    end if;
  else
    v_is_delegated := exists (
      select 1 from public.open_play_managers om
      where om.club_id = v_reg.club_id
        and om.open_play_id = v_reg.open_play_id
        and om.user_id = auth.uid()
        and om.can_confirm_payments
        and (
          exists (
            select 1 from public.club_staff_roles csr
            where csr.club_id = v_reg.club_id and csr.user_id = auth.uid() and csr.is_active
          )
          or exists (
            select 1 from public.members m
            where m.club_id = v_reg.club_id and m.user_id = auth.uid() and m.status <> 'suspended'::public.member_status
          )
        )
    );
    if v_is_delegated then
      v_club := v_reg.club_id;
    else
      v_club := private.current_club_id();
      v_role := private.current_club_role(v_club);
      if v_club is null or v_reg.club_id <> v_club or v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
        raise exception 'Club staff or admin access required' using errcode = '42501';
      end if;
    end if;
  end if;

  if v_reg.member_id is not null and exists (
    select 1 from public.members m
    where m.club_id = v_club and m.user_id = auth.uid() and m.id = v_reg.member_id
  ) then
    raise exception 'Another staff member or an admin must decide your own registration' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = v_reg.open_play_id and op.club_id = v_club
  for update;

  if v_op.id is null then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not v_is_delegated and v_role = 'staff'::public.user_role and private.can_operate_venue(v_club, v_op.venue_id) is not true then
    raise exception 'Only staff assigned to this location can decide payments' using errcode = '42501';
  end if;

  perform private.sweep_open_play_registrations(v_op.id);

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id
  for update;

  if v_decision = 'confirm' then
    if v_op.status = 'cancelled'::public.open_play_status then
      raise exception 'Cannot confirm a registration for a cancelled session' using errcode = '22023';
    end if;
    if v_reg.status not in ('awaiting_confirmation', 'holding') then
      raise exception 'This registration is not waiting for payment confirmation' using errcode = '22023';
    end if;

    if v_reg.fee_amount > 0 and v_reg.transaction_id is null then
      insert into public.transactions (
        club_id, venue_id, member_id, amount, service_fee, type, description, verification_status, created_by
      )
      values (
        v_club,
        v_op.venue_id,
        v_reg.member_id,
        v_reg.fee_amount,
        v_reg.platform_fee_php,
        'other'::public.tx_type,
        left('Open play: ' || v_op.title || coalesce(' · Ref ' || v_reg.payment_reference, ''), 200),
        'unverified',
        auth.uid()
      )
      returning id into v_tx_id;
    else
      v_tx_id := v_reg.transaction_id;
    end if;

    update public.open_play_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        confirmed_by = auth.uid(),
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        decision_reason = null,
        transaction_id = v_tx_id,
        updated_at = now()
    where id = v_reg.id;

    perform private.notify_member(
      v_club, v_op.venue_id, v_reg.member_id,
      'Open play payment confirmed',
      'Your payment for ' || v_op.title || ' was confirmed. You are in!'
    );
  else
    if v_reg.status in ('rejected', 'cancelled', 'expired') then
      raise exception 'Registration is already closed' using errcode = '22023';
    end if;

    update public.open_play_registrations
    set status = 'rejected',
        decision_reason = v_reason,
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        updated_at = now()
    where id = v_reg.id;

    perform private.notify_member(
      v_club, v_op.venue_id, v_reg.member_id,
      'Open play payment not confirmed',
      'Your payment for ' || v_op.title || ' could not be confirmed: ' || v_reason
    );

    perform private.sweep_open_play_registrations(v_op.id);
  end if;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.registration_decide',
      v_club,
      jsonb_build_object('open_play_id', v_op.id, 'registration_id', v_reg.id, 'decision', v_decision)
    );
  end if;

  return private.open_play_staff_registration_json(v_reg.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Session manager RPCs
-- ---------------------------------------------------------------------------

create or replace function public.club_list_open_play_managers(p_open_play_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to view managers for this session' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'club_id', om.club_id,
        'open_play_id', om.open_play_id,
        'user_id', om.user_id,
        'full_name', coalesce(p.full_name, 'Host'),
        'nickname', p.nickname,
        'photo_path', p.photo_path,
        'can_confirm_payments', om.can_confirm_payments,
        'created_at', om.created_at
      )
      order by om.created_at asc
    )
    from public.open_play_managers om
    left join public.profiles p on p.id = om.user_id
    where om.club_id = v_op.club_id and om.open_play_id = v_op.id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.club_set_open_play_manager(
  p_open_play_id uuid,
  p_user_id uuid,
  p_enabled boolean,
  p_can_confirm_payments boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select * into v_op from public.open_plays op where op.id = p_open_play_id for update;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  if v_is_superadmin then
    if private.require_explicit_superadmin_club() <> v_op.club_id then
      raise exception 'Open play session not found' using errcode = 'P0002';
    end if;
  else
    if private.current_club_id() is distinct from v_op.club_id
       or private.current_club_role(v_op.club_id) is distinct from 'admin'::public.user_role then
      raise exception 'Only club admins can assign session managers' using errcode = '42501';
    end if;
  end if;

  if coalesce(p_enabled, false) then
    if exists (select 1 from public.platform_roles pr where pr.user_id = p_user_id and pr.role = 'superadmin'::public.user_role) then
      raise exception 'Platform accounts cannot be assigned as session managers' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.club_staff_roles csr
      where csr.club_id = v_op.club_id and csr.user_id = p_user_id and csr.is_active
    ) and not exists (
      select 1 from public.members m
      where m.club_id = v_op.club_id and m.user_id = p_user_id and m.status <> 'suspended'::public.member_status
    ) then
      raise exception 'Choose an active club member or staff account' using errcode = '22023';
    end if;

    if not exists (
      select 1 from public.open_play_managers om
      where om.club_id = v_op.club_id and om.open_play_id = v_op.id and om.user_id = p_user_id
    ) then
      select count(*)::integer into v_count
      from public.open_play_managers om
      where om.club_id = v_op.club_id and om.open_play_id = v_op.id;
      if v_count >= 5 then
        raise exception 'A session can have at most 5 session managers' using errcode = '22023';
      end if;
    end if;

    insert into public.open_play_managers (club_id, open_play_id, user_id, can_confirm_payments, assigned_by)
    values (v_op.club_id, v_op.id, p_user_id, coalesce(p_can_confirm_payments, false), auth.uid())
    on conflict (club_id, open_play_id, user_id) do update
      set can_confirm_payments = excluded.can_confirm_payments,
          assigned_by = excluded.assigned_by;
  else
    delete from public.open_play_managers
    where club_id = v_op.club_id and open_play_id = v_op.id and user_id = p_user_id;
  end if;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.manager_set',
      v_op.club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'user_id', p_user_id,
        'enabled', coalesce(p_enabled, false),
        'can_confirm_payments', coalesce(p_can_confirm_payments, false)
      )
    );
  end if;

  return public.club_list_open_play_managers(v_op.id);
end;
$$;

create or replace function public.list_my_managed_open_plays()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', op.id,
        'club_id', op.club_id,
        'club_slug', c.slug,
        'venue_id', op.venue_id,
        'title', op.title,
        'court_id', op.court_id,
        'start_at', op.start_at,
        'end_at', op.end_at,
        'capacity', op.capacity,
        'fee', op.fee,
        'platform_fee_php', op.platform_fee_php,
        'total_fee', coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0),
        'skill_level', op.skill_level,
        'status', op.status::text,
        'notes', op.notes,
        'is_published', op.is_published,
        'eligibility', op.eligibility,
        'waitlist_offer_minutes', op.waitlist_offer_minutes,
        'series_id', op.series_id,
        'can_confirm_payments', om.can_confirm_payments,
        'confirmed_seats', private.open_play_confirmed_count(op.id),
        'occupied_seats', private.open_play_occupied_count(op.id),
        'spots_left', greatest(op.capacity - private.open_play_occupied_count(op.id), 0),
        'checked_in_count', (
          select count(*)::integer
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
            and r.status = 'confirmed'
            and r.checked_in_at is not null
        ),
        'walk_in_count', (
          select count(*)::integer
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
            and r.status = 'confirmed'
            and r.is_walk_in
        ),
        'registrations', coalesce((
          select jsonb_agg(
            private.open_play_staff_registration_json(r.id)
            order by r.created_at asc
          )
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
        ), '[]'::jsonb),
        'created_at', op.created_at
      )
      order by op.start_at asc
    )
    from public.open_play_managers om
    join public.open_plays op on op.club_id = om.club_id and op.id = om.open_play_id
    join public.clubs c on c.id = op.club_id
    where om.user_id = auth.uid()
      and op.status <> 'cancelled'::public.open_play_status
      and op.end_at >= now() - interval '24 hours'
      and (
        exists (
          select 1 from public.club_staff_roles csr
          where csr.club_id = om.club_id and csr.user_id = auth.uid() and csr.is_active
        )
        or exists (
          select 1 from public.members m
          where m.club_id = om.club_id and m.user_id = auth.uid() and m.status <> 'suspended'::public.member_status
        )
      )
  ), '[]'::jsonb);
$$;

-- ---------------------------------------------------------------------------
-- 4. Group chat RPCs
-- ---------------------------------------------------------------------------

create or replace function public.list_open_play_messages(
  p_open_play_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_can_moderate boolean;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_participate_open_play_chat(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'Join this session to view the group chat' using errcode = '42501';
  end if;

  v_can_moderate := private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id);

  return jsonb_build_object(
    'can_moderate', v_can_moderate,
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', msg.id,
          'open_play_id', msg.open_play_id,
          'sender_user_id', case
            when v_can_moderate
              or msg.sender_user_id = auth.uid()
              or coalesce(p.open_play_roster_visibility, 'display_name') <> 'hidden'
              then msg.sender_user_id
            else null
          end,
          'is_mine', (msg.sender_user_id = auth.uid()),
          'sender_name', private.public_roster_display_name(p.full_name, p.nickname, case when v_can_moderate then 'display_name' else p.open_play_roster_visibility end),
          'sender_photo_path', case when v_can_moderate or coalesce(p.open_play_roster_visibility, 'display_name') <> 'hidden' then p.photo_path else null end,
          'is_host', (
            exists (select 1 from public.open_play_managers om where om.club_id = v_op.club_id and om.open_play_id = v_op.id and om.user_id = msg.sender_user_id)
            or exists (select 1 from public.club_staff_roles csr where csr.club_id = v_op.club_id and csr.user_id = msg.sender_user_id and csr.is_active)
          ),
          'body', case when msg.deleted_at is not null then '' else msg.body end,
          'is_announcement', msg.is_announcement,
          'is_pinned', msg.is_pinned and msg.deleted_at is null,
          'is_deleted', msg.deleted_at is not null,
          'created_at', msg.created_at
        )
        order by msg.created_at asc, msg.id asc
      )
      from (
        select *
        from public.open_play_messages m
        where m.club_id = v_op.club_id and m.open_play_id = v_op.id
        order by m.created_at desc, m.id desc
        limit greatest(1, least(coalesce(p_limit, 100), 300))
      ) msg
      left join public.profiles p on p.id = msg.sender_user_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.send_open_play_message(
  p_open_play_id uuid,
  p_body text,
  p_is_announcement boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_body text := private.tidy_name(p_body);
  v_announce boolean := coalesce(p_is_announcement, false);
  v_total integer;
  v_recent integer;
  v_msg_id uuid;
begin
  if v_user is null then
    raise exception 'Please sign in to send messages' using errcode = '42501';
  end if;
  if v_body = '' or char_length(v_body) > 500 then
    raise exception 'Message must be 1 to 500 characters' using errcode = '22023';
  end if;

  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_participate_open_play_chat(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'Only confirmed players and hosts can post in this chat' using errcode = '42501';
  end if;
  if v_announce and not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'Only hosts or session managers can post announcements' using errcode = '42501';
  end if;

  select count(*)::integer into v_total
  from public.open_play_messages m
  where m.club_id = v_op.club_id and m.open_play_id = v_op.id;
  if v_total >= 300 then
    raise exception 'This session chat has reached its 300-message limit' using errcode = '22023';
  end if;

  select count(*)::integer into v_recent
  from public.open_play_messages m
  where m.club_id = v_op.club_id
    and m.open_play_id = v_op.id
    and m.sender_user_id = v_user
    and m.created_at >= now() - interval '1 minute';
  if v_recent >= 5 then
    raise exception 'Please wait a moment before sending another message' using errcode = '22023';
  end if;

  insert into public.open_play_messages (club_id, open_play_id, sender_user_id, body, is_announcement, is_pinned)
  values (v_op.club_id, v_op.id, v_user, v_body, v_announce, v_announce)
  returning id into v_msg_id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.chat_send',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'message_id', v_msg_id, 'is_announcement', v_announce)
    );
  end if;

  return jsonb_build_object('id', v_msg_id);
end;
$$;

create or replace function public.moderate_open_play_message(
  p_message_id uuid,
  p_action text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_msg public.open_play_messages;
  v_op public.open_plays;
  v_action text := lower(btrim(coalesce(p_action, '')));
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_action not in ('delete', 'pin', 'unpin') then
    raise exception 'Choose delete, pin or unpin' using errcode = '22023';
  end if;

  select * into v_msg from public.open_play_messages m where m.id = p_message_id for update;
  if not found then
    raise exception 'Message not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays op where op.id = v_msg.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    if not (v_action = 'delete' and v_msg.sender_user_id = auth.uid()) then
      raise exception 'Only hosts or session managers can moderate messages' using errcode = '42501';
    end if;
  end if;

  if v_action = 'delete' then
    update public.open_play_messages
    set deleted_at = now(), deleted_by = auth.uid(), is_pinned = false
    where id = v_msg.id;
  elsif v_action = 'pin' then
    update public.open_play_messages set is_pinned = true where id = v_msg.id and deleted_at is null;
  else
    update public.open_play_messages set is_pinned = false where id = v_msg.id;
  end if;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.chat_moderate',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'message_id', v_msg.id, 'action', v_action)
    );
  end if;

  return jsonb_build_object('id', v_msg.id, 'action', v_action);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.can_manage_open_play_session(uuid, uuid, uuid) owner to postgres;
alter function private.can_participate_open_play_chat(uuid, uuid, uuid) owner to postgres;
alter function private.can_view_event_payment_proof(uuid) owner to postgres;
alter function public.staff_decide_open_play_registration(uuid, text, text) owner to postgres;
alter function public.club_list_open_play_managers(uuid) owner to postgres;
alter function public.club_set_open_play_manager(uuid, uuid, boolean, boolean) owner to postgres;
alter function public.list_my_managed_open_plays() owner to postgres;
alter function public.list_open_play_messages(uuid, integer) owner to postgres;
alter function public.send_open_play_message(uuid, text, boolean) owner to postgres;
alter function public.moderate_open_play_message(uuid, text) owner to postgres;

revoke all on function private.can_manage_open_play_session(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.can_participate_open_play_chat(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.can_view_event_payment_proof(uuid) from public, anon, authenticated, service_role;

revoke all on function public.staff_decide_open_play_registration(uuid, text, text) from public, anon, service_role;
grant execute on function public.staff_decide_open_play_registration(uuid, text, text) to authenticated;

revoke all on function public.club_list_open_play_managers(uuid) from public, anon, service_role;
grant execute on function public.club_list_open_play_managers(uuid) to authenticated;

revoke all on function public.club_set_open_play_manager(uuid, uuid, boolean, boolean) from public, anon, service_role;
grant execute on function public.club_set_open_play_manager(uuid, uuid, boolean, boolean) to authenticated;

revoke all on function public.list_my_managed_open_plays() from public, anon, service_role;
grant execute on function public.list_my_managed_open_plays() to authenticated;

revoke all on function public.list_open_play_messages(uuid, integer) from public, anon, service_role;
grant execute on function public.list_open_play_messages(uuid, integer) to authenticated;

revoke all on function public.send_open_play_message(uuid, text, boolean) from public, anon, service_role;
grant execute on function public.send_open_play_message(uuid, text, boolean) to authenticated;

revoke all on function public.moderate_open_play_message(uuid, text) from public, anon, service_role;
grant execute on function public.moderate_open_play_message(uuid, text) to authenticated;
