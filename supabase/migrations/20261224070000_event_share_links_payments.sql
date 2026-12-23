-- Shareable public links, registration, 15-minute payment holds, configurable
-- FIFO waitlist offers, eligibility controls, optional platform fee, and
-- staff/admin payment confirmation for Open Play sessions and Tournaments.
--
-- Safety & invariants:
--   * Additive only: preserves all earlier migrations, PR #98 tournament RPC
--     signatures, and the reservation-write pause (no direct table writes on
--     open_plays, open_play_signups, or court_allocations; paused RPCs stay paused).
--   * No ALTER TYPE calls: new statuses/eligibility use text + CHECK constraints.
--   * New table public.open_play_registrations is closed to direct PostgREST
--     access via restrictive RLS and revoked privileges; all access goes through
--     SECURITY DEFINER functions with search_path = '' and explicit checks.
--   * Every foreign key has a covering non-partial index in matching column order.
--   * Open play player names are never returned on public or member/player views.
--   * Club payment methods are never returned to anonymous visitors.
--   * Capacity is never exceeded: every write locks the parent row FOR UPDATE,
--     sweeps expired holds/offers, and counts confirmed + unexpired holds +
--     awaiting_confirmation + unexpired waitlist offers.

-- ---------------------------------------------------------------------------
-- 1. Prerequisites
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.club_tournaments') is null
     or to_regclass('public.club_tournament_registrations') is null
     or to_regprocedure('private.club_manage_actor(uuid)') is null
     or to_regprocedure('private.club_manage_audit(text, text, uuid, jsonb)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.ensure_club_player_member(uuid, uuid)') is null
     or to_regprocedure('private.require_tournament_staff_or_admin()') is null
     or to_regprocedure('private.require_tournament_admin(text, jsonb)') is null
     or to_regprocedure('private.require_tournament_viewer()') is null
     or to_regprocedure('private.tournament_platform_audit(text, uuid, jsonb)') is null
     or to_regprocedure('private.live_match_fields_json(public.club_tournament_matches)') is null
     or to_regprocedure('private.can_operate_venue(uuid, uuid)') is null then
    raise exception 'Required prerequisites missing before 20261224070000_event_share_links_payments.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Schema extensions & closed public.open_play_registrations table
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.open_plays'::regclass
      and contype = 'u'
      and conname = 'open_plays_club_id_key'
  ) then
    alter table public.open_plays
      add constraint open_plays_club_id_key unique (club_id, id);
  end if;
end;
$$;

alter table public.open_plays
  add column if not exists is_published boolean not null default true,
  add column if not exists signup_deadline timestamptz,
  add column if not exists eligibility text not null default 'everyone'
    constraint open_plays_eligibility_check check (eligibility in ('everyone', 'members_only')),
  add column if not exists platform_fee_php numeric(10, 2) not null default 0
    constraint open_plays_platform_fee_check check (platform_fee_php >= 0 and platform_fee_php <= 10000),
  add column if not exists waitlist_offer_minutes integer not null default 120
    constraint open_plays_offer_minutes_check check (waitlist_offer_minutes between 15 and 1440);

create table if not exists public.open_play_registrations (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  venue_id uuid,
  open_play_id uuid not null,
  member_id uuid not null,
  status text not null default 'confirmed'
    constraint open_play_registrations_status_check check (status in (
      'holding',
      'awaiting_confirmation',
      'confirmed',
      'waitlisted',
      'offered',
      'rejected',
      'expired',
      'cancelled'
    )),
  fee_amount numeric(10, 2) not null default 0
    constraint open_play_registrations_fee_check check (fee_amount >= 0),
  platform_fee_php numeric(10, 2) not null default 0
    constraint open_play_registrations_platform_fee_check check (platform_fee_php >= 0 and platform_fee_php <= fee_amount),
  hold_expires_at timestamptz,
  offer_expires_at timestamptz,
  payment_method_id uuid references public.club_payment_methods (id) on delete set null,
  payment_reference text
    constraint open_play_registrations_pay_ref_check check (
      payment_reference is null
      or (char_length(payment_reference) between 2 and 80 and payment_reference = btrim(payment_reference))
    ),
  payment_submitted_at timestamptz,
  confirm_by timestamptz,
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users (id) on delete set null,
  decision_reason text
    constraint open_play_registrations_reason_check check (
      decision_reason is null
      or (char_length(decision_reason) between 1 and 200 and decision_reason = btrim(decision_reason))
    ),
  transaction_id uuid references public.transactions (id) on delete set null,
  waitlist_position integer
    constraint open_play_registrations_waitlist_pos_check check (waitlist_position is null or waitlist_position >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint open_play_registrations_open_play_fk
    foreign key (club_id, open_play_id) references public.open_plays (club_id, id) on delete cascade,
  constraint open_play_registrations_member_fk
    foreign key (club_id, member_id) references public.members (club_id, id) on delete restrict,
  constraint open_play_registrations_venue_fk
    foreign key (club_id, venue_id) references public.venues (club_id, id) on delete restrict
);

create index if not exists open_play_registrations_club_open_play
  on public.open_play_registrations (club_id, open_play_id);
create index if not exists open_play_registrations_club_member
  on public.open_play_registrations (club_id, member_id);
create index if not exists open_play_registrations_club_venue
  on public.open_play_registrations (club_id, venue_id);
create index if not exists open_play_registrations_payment_method
  on public.open_play_registrations (payment_method_id);
create index if not exists open_play_registrations_confirmed_by
  on public.open_play_registrations (confirmed_by);
create index if not exists open_play_registrations_transaction
  on public.open_play_registrations (transaction_id);

create unique index if not exists open_play_registrations_active_member_uniq
  on public.open_play_registrations (open_play_id, member_id)
  where status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered');

create unique index if not exists open_play_registrations_club_ref_uniq
  on public.open_play_registrations (club_id, upper(payment_reference))
  where payment_reference is not null and status in ('awaiting_confirmation', 'confirmed');

alter table public.open_play_registrations enable row level security;
revoke all on table public.open_play_registrations from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_registrations;
create policy no_direct_api_access on public.open_play_registrations
  as restrictive for all to anon, authenticated using (false) with check (false);

-- Tournament extensions
alter table public.club_tournaments
  add column if not exists is_published boolean not null default true,
  add column if not exists eligibility text not null default 'everyone'
    constraint club_tournaments_eligibility_check check (eligibility in ('everyone', 'members_only')),
  add column if not exists platform_fee_php numeric(10, 2) not null default 0
    constraint club_tournaments_platform_fee_check check (platform_fee_php >= 0 and platform_fee_php <= 10000),
  add column if not exists waitlist_offer_minutes integer not null default 120
    constraint club_tournaments_offer_minutes_check check (waitlist_offer_minutes between 15 and 1440);

alter table public.club_tournament_registrations
  drop constraint if exists club_tournament_registrations_status_check;

alter table public.club_tournament_registrations
  add constraint club_tournament_registrations_status_check check (status in (
    'pending_partner',
    'pending_payment',
    'awaiting_confirmation',
    'confirmed',
    'waitlisted',
    'offered',
    'rejected',
    'expired',
    'cancelled'
  ));

alter table public.club_tournament_registrations
  add column if not exists platform_fee_php numeric(10, 2) not null default 0
    constraint club_tournament_registrations_platform_fee_check check (platform_fee_php >= 0 and platform_fee_php <= fee_amount),
  add column if not exists hold_expires_at timestamptz,
  add column if not exists offer_expires_at timestamptz,
  add column if not exists confirm_by timestamptz;

drop index if exists public.club_tournament_registrations_active_member_uniq;
create unique index club_tournament_registrations_active_member_uniq
  on public.club_tournament_registrations (tournament_id, member_id)
  where status not in ('rejected', 'expired', 'cancelled');

drop index if exists public.club_tournament_registrations_active_partner_uniq;
create unique index club_tournament_registrations_active_partner_uniq
  on public.club_tournament_registrations (tournament_id, partner_member_id)
  where partner_member_id is not null and status not in ('rejected', 'expired', 'cancelled');

drop index if exists public.club_tournament_registrations_active_payment_ref_uniq;
create unique index club_tournament_registrations_active_payment_ref_uniq
  on public.club_tournament_registrations (club_id, upper(payment_reference))
  where payment_reference is not null and status in ('awaiting_confirmation', 'confirmed');

-- ---------------------------------------------------------------------------
-- 3. Private helpers
-- ---------------------------------------------------------------------------

create or replace function private.notify_member(
  p_club_id uuid,
  p_venue_id uuid,
  p_member_id uuid,
  p_title text,
  p_body text
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if p_member_id is null then
    return;
  end if;
  select m.user_id into v_user_id
  from public.members m
  where m.club_id = p_club_id and m.id = p_member_id;

  if v_user_id is null then
    return;
  end if;

  insert into public.notifications (club_id, venue_id, user_id, title, body)
  values (p_club_id, p_venue_id, v_user_id, left(p_title, 120), left(p_body, 500));
end;
$$;

create or replace function private.require_event_eligibility(
  p_club_id uuid,
  p_user_id uuid,
  p_eligibility text
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member public.members;
begin
  if p_user_id is null or auth.uid() is null then
    raise exception 'Please sign in to join' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club events' using errcode = '42501';
  end if;
  if not exists (
    select 1
    from public.clubs c
    join public.club_accounts a on a.club_id = c.id
    where c.id = p_club_id and c.is_active and a.status = 'active'
  ) then
    raise exception 'This club is not accepting registrations' using errcode = '22023';
  end if;

  if coalesce(p_eligibility, 'everyone') = 'members_only' then
    select * into v_member
    from public.members m
    where m.club_id = p_club_id and m.user_id = p_user_id
    limit 1;

    if not found then
      raise exception 'This event is for active club members only' using errcode = '42501';
    end if;
    if v_member.status = 'suspended'::public.member_status then
      raise exception 'Your club membership is currently on hold' using errcode = '42501';
    end if;
    if v_member.status <> 'active'::public.member_status
       or v_member.membership_type is null
       or v_member.expiry_date is null
       or v_member.expiry_date < (now() at time zone 'Asia/Manila')::date then
      raise exception 'This event is for active club members only' using errcode = '42501';
    end if;
    return v_member.id;
  end if;

  return private.ensure_club_player_member(p_club_id, p_user_id);
end;
$$;

create or replace function private.open_play_confirmed_count(p_open_play_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (
    (select count(*)::integer
     from public.open_play_registrations r
     where r.open_play_id = p_open_play_id
       and r.status = 'confirmed')
    +
    (select count(*)::integer
     from public.open_play_signups su
     where su.open_play_id = p_open_play_id
       and su.status = 'joined'::public.open_play_signup_status
       and not exists (
         select 1 from public.open_play_registrations r
         where r.open_play_id = p_open_play_id
           and r.member_id = su.member_id
           and r.status = 'confirmed'
       ))
  )::integer;
$$;

create or replace function private.open_play_occupied_count(p_open_play_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (
    (select count(*)::integer
     from public.open_play_registrations r
     where r.open_play_id = p_open_play_id
       and (
         r.status in ('confirmed', 'awaiting_confirmation')
         or (r.status = 'holding' and (r.hold_expires_at is null or r.hold_expires_at > now()))
         or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
       ))
    +
    (select count(*)::integer
     from public.open_play_signups su
     where su.open_play_id = p_open_play_id
       and su.status = 'joined'::public.open_play_signup_status
       and not exists (
         select 1 from public.open_play_registrations r
         where r.open_play_id = p_open_play_id
           and r.member_id = su.member_id
           and (
             r.status in ('confirmed', 'awaiting_confirmation')
             or (r.status = 'holding' and (r.hold_expires_at is null or r.hold_expires_at > now()))
             or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
           )
       ))
  )::integer;
$$;

create or replace function private.next_open_play_waitlist_position(p_open_play_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce(max(r.waitlist_position), 0)::integer + 1
  from public.open_play_registrations r
  where r.open_play_id = p_open_play_id
    and r.status = 'waitlisted';
$$;

create or replace function private.renumber_open_play_waitlist(p_open_play_id uuid)
returns void
language sql volatile security definer set search_path = ''
as $$
  with ordered as (
    select r.id,
           row_number() over (order by r.waitlist_position asc nulls last, r.created_at asc, r.id asc)::integer as pos
    from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.status = 'waitlisted'
  )
  update public.open_play_registrations r
  set waitlist_position = o.pos
  from ordered o
  where r.id = o.id
    and r.waitlist_position is distinct from o.pos;
$$;

-- Expects caller to hold FOR UPDATE on public.open_plays row.
create or replace function private.sweep_open_play_registrations(p_open_play_id uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_expired_row record;
  v_next public.open_play_registrations;
  v_total numeric(10, 2);
  v_plat numeric(10, 2);
  v_cap timestamptz;
  v_exp timestamptz;
begin
  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id;

  if not found then
    return;
  end if;

  for v_expired_row in
    update public.open_play_registrations r
    set status = 'expired',
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        updated_at = now()
    where r.open_play_id = p_open_play_id
      and (
        (r.status = 'holding' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
    returning r.member_id, r.status
  loop
    perform private.notify_member(
      v_op.club_id,
      v_op.venue_id,
      v_expired_row.member_id,
      'Open play hold expired',
      'Your time to claim or pay for ' || v_op.title || ' ran out, so the place was released.'
    );
  end loop;

  if v_op.is_published
     and v_op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
     and now() < v_op.start_at
     and (v_op.signup_deadline is null or now() <= v_op.signup_deadline) then
    while private.open_play_occupied_count(v_op.id) < v_op.capacity loop
      select * into v_next
      from public.open_play_registrations r
      where r.open_play_id = v_op.id
        and r.status = 'waitlisted'
      order by r.waitlist_position asc nulls last, r.created_at asc, r.id asc
      limit 1
      for update;

      exit when not found;

      v_plat := coalesce(v_op.platform_fee_php, 0);
      v_total := coalesce(v_op.fee, 0) + v_plat;

      if v_total = 0 then
        update public.open_play_registrations
        set status = 'confirmed',
            fee_amount = 0,
            platform_fee_php = 0,
            confirmed_at = now(),
            waitlist_position = null,
            hold_expires_at = null,
            offer_expires_at = null,
            updated_at = now()
        where id = v_next.id;

        perform private.notify_member(
          v_op.club_id,
          v_op.venue_id,
          v_next.member_id,
          'You are in for open play!',
          'A place opened in ' || v_op.title || ' and your spot is now confirmed.'
        );
      else
        v_cap := least(v_op.start_at, coalesce(v_op.signup_deadline, v_op.start_at));
        v_exp := least(now() + make_interval(mins => v_op.waitlist_offer_minutes), v_cap);
        exit when v_exp <= now();

        update public.open_play_registrations
        set status = 'offered',
            fee_amount = v_total,
            platform_fee_php = v_plat,
            offer_expires_at = v_exp,
            hold_expires_at = null,
            waitlist_position = null,
            updated_at = now()
        where id = v_next.id;

        perform private.notify_member(
          v_op.club_id,
          v_op.venue_id,
          v_next.member_id,
          'Place offered for open play',
          'A place opened in ' || v_op.title || '. Open the session link to claim and pay before '
            || to_char(v_exp at time zone 'Asia/Manila', 'Mon FMDD, FMHH12:MI AM') || ' PH.'
        );
      end if;
    end loop;
  end if;

  perform private.renumber_open_play_waitlist(p_open_play_id);
end;
$$;

create or replace function private.open_play_registration_json(p_reg_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'club_id', r.club_id,
    'venue_id', r.venue_id,
    'open_play_id', r.open_play_id,
    'member_id', r.member_id,
    'status', r.status,
    'fee_amount', r.fee_amount,
    'platform_fee_php', r.platform_fee_php,
    'hold_expires_at', r.hold_expires_at,
    'offer_expires_at', r.offer_expires_at,
    'payment_method_id', r.payment_method_id,
    'payment_reference', r.payment_reference,
    'payment_submitted_at', r.payment_submitted_at,
    'confirm_by', r.confirm_by,
    'confirmed_at', r.confirmed_at,
    'decision_reason', r.decision_reason,
    'transaction_id', r.transaction_id,
    'waitlist_position', r.waitlist_position,
    'created_at', r.created_at,
    'updated_at', r.updated_at
  )
  from public.open_play_registrations r
  where r.id = p_reg_id;
$$;

create or replace function private.open_play_staff_registration_json(p_reg_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select private.open_play_registration_json(r.id) || jsonb_build_object(
    'member_name', coalesce(m.full_name, 'Player'),
    'member_code', coalesce(m.member_code, '')
  )
  from public.open_play_registrations r
  join public.members m on m.club_id = r.club_id and m.id = r.member_id
  where r.id = p_reg_id;
$$;

-- Public/player-safe Open Play payload (ZERO other players' names!).
create or replace function private.open_play_public_payload(
  p_club_id uuid,
  p_open_play_id uuid,
  p_my_member_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_club jsonb;
  v_venue jsonb := null;
  v_court jsonb := null;
  v_my_reg jsonb := null;
  v_payment_methods jsonb := '[]'::jsonb;
  v_confirmed integer;
  v_occupied integer;
  v_waitlist integer;
  v_total_fee numeric(10, 2);
  v_signup_open boolean;
begin
  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = p_club_id;

  if not found or not v_op.is_published or v_op.status = 'cancelled'::public.open_play_status then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  if v_op.venue_id is not null then
    select jsonb_build_object(
      'id', v.id,
      'name', v.name,
      'address', v.address,
      'city', v.city,
      'latitude', v.latitude,
      'longitude', v.longitude
    )
    into v_venue
    from public.venues v
    where v.club_id = p_club_id and v.id = v_op.venue_id;
  end if;

  if v_op.court_id is not null then
    select jsonb_build_object('id', c.id, 'name', c.name)
    into v_court
    from public.courts c
    where c.club_id = p_club_id and c.id = v_op.court_id;
  end if;

  v_confirmed := private.open_play_confirmed_count(v_op.id);
  v_occupied := private.open_play_occupied_count(v_op.id);

  select count(*)::integer into v_waitlist
  from public.open_play_registrations r
  where r.open_play_id = v_op.id and r.status = 'waitlisted';

  v_total_fee := coalesce(v_op.fee, 0) + coalesce(v_op.platform_fee_php, 0);
  v_signup_open := v_op.is_published
    and v_op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
    and now() < v_op.start_at
    and (v_op.signup_deadline is null or now() <= v_op.signup_deadline);

  if p_my_member_id is not null then
    select private.open_play_registration_json(r.id)
    into v_my_reg
    from public.open_play_registrations r
    where r.club_id = p_club_id
      and r.open_play_id = v_op.id
      and r.member_id = p_my_member_id
      and r.status <> 'cancelled'
    order by
      case when r.status not in ('rejected', 'expired') then 0 else 1 end,
      r.updated_at desc,
      r.created_at desc
    limit 1;
  end if;

  -- Payment QR details are ONLY returned to a signed-in player actively in a payment/offer step.
  if p_my_member_id is not null
     and v_my_reg is not null
     and (v_my_reg ->> 'status') in ('holding', 'offered')
     and coalesce((v_my_reg ->> 'fee_amount')::numeric, 0) > 0 then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pm.id,
        'label', pm.label,
        'account_name', pm.account_name,
        'account_number', pm.account_number,
        'qr_path', pm.qr_path
      ) order by pm.position asc, pm.created_at asc)
      from public.club_payment_methods pm
      where pm.club_id = p_club_id and pm.is_active
    ), '[]'::jsonb)
    into v_payment_methods;
  end if;

  return jsonb_build_object(
    'club', v_club,
    'venue', v_venue,
    'session', jsonb_build_object(
      'id', v_op.id,
      'club_id', v_op.club_id,
      'club_slug', v_club ->> 'slug',
      'venue_id', v_op.venue_id,
      'title', v_op.title,
      'court_id', v_op.court_id,
      'court', v_court,
      'start_at', v_op.start_at,
      'end_at', v_op.end_at,
      'capacity', v_op.capacity,
      'fee', v_op.fee,
      'platform_fee_php', v_op.platform_fee_php,
      'total_fee', v_total_fee,
      'skill_level', v_op.skill_level,
      'status', case
        when v_op.status = 'open'::public.open_play_status and v_occupied >= v_op.capacity then 'full'
        else v_op.status::text
      end,
      'notes', v_op.notes,
      'is_published', v_op.is_published,
      'signup_deadline', v_op.signup_deadline,
      'eligibility', v_op.eligibility,
      'waitlist_offer_minutes', v_op.waitlist_offer_minutes,
      'signup_open', v_signup_open,
      'confirmed_seats', v_confirmed,
      'occupied_seats', v_occupied,
      'seats_taken', v_occupied,
      'spots_left', greatest(v_op.capacity - v_occupied, 0),
      'waitlist_count', v_waitlist,
      'created_at', v_op.created_at
    ),
    'my_registration', v_my_reg,
    'payment_methods', v_payment_methods
  );
end;
$$;

-- Tournament occupied count (confirmed + unexpired 15-min holds + awaiting_confirmation + unexpired offers).
create or replace function private.tournament_occupied_slot_count(
  p_t public.club_tournaments
)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (
    private.tournament_confirmed_slot_count(p_t)
    +
    (select count(*)::integer
     from public.club_tournament_registrations r
     where r.club_id = p_t.club_id
       and r.tournament_id = p_t.id
       and (
         r.status = 'awaiting_confirmation'
         or (r.status = 'pending_payment' and r.hold_expires_at > now())
         or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
       ))
  )::integer;
$$;

create or replace function private.renumber_tournament_waitlist(p_tournament_id uuid)
returns void
language sql volatile security definer set search_path = ''
as $$
  with ordered as (
    select r.id,
           row_number() over (order by r.waitlist_position asc nulls last, r.created_at asc, r.id asc)::integer as pos
    from public.club_tournament_registrations r
    where r.tournament_id = p_tournament_id
      and r.status = 'waitlisted'
  )
  update public.club_tournament_registrations r
  set waitlist_position = o.pos
  from ordered o
  where r.id = o.id
    and r.waitlist_position is distinct from o.pos;
$$;

-- Expects caller to hold FOR UPDATE on public.club_tournaments row.
create or replace function private.sweep_tournament_registrations(p_tournament_id uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_expired_row record;
  v_next public.club_tournament_registrations;
  v_base numeric(10, 2);
  v_plat numeric(10, 2);
  v_total numeric(10, 2);
  v_cap timestamptz;
  v_exp timestamptz;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id;

  if not found then
    return;
  end if;

  for v_expired_row in
    update public.club_tournament_registrations r
    set status = 'expired',
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        updated_at = now()
    where r.tournament_id = p_tournament_id
      and (
        (r.status = 'pending_payment' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
    returning r.member_id, r.partner_member_id
  loop
    perform private.notify_member(
      v_t.club_id,
      v_t.venue_id,
      v_expired_row.member_id,
      'Tournament hold expired',
      'Your time to claim or pay for ' || v_t.title || ' ran out, so the place was released.'
    );
    perform private.notify_member(
      v_t.club_id,
      v_t.venue_id,
      v_expired_row.partner_member_id,
      'Tournament hold expired',
      'Your team''s time to claim or pay for ' || v_t.title || ' ran out, so the place was released.'
    );
  end loop;

  if v_t.status = 'setup'
     and v_t.is_published
     and v_t.registration_open
     and (v_t.registration_closes_at is null or now() <= v_t.registration_closes_at) then
    while v_t.max_entries is null or private.tournament_occupied_slot_count(v_t) < v_t.max_entries loop
      select * into v_next
      from public.club_tournament_registrations r
      where r.tournament_id = v_t.id
        and r.status = 'waitlisted'
      order by r.waitlist_position asc nulls last, r.created_at asc, r.id asc
      limit 1
      for update;

      exit when not found;

      v_base := private.compute_registration_fee(v_t, v_next.partner_member_id is not null);
      v_plat := coalesce(v_t.platform_fee_php, 0);
      v_total := v_base + v_plat;

      if v_total = 0 then
        update public.club_tournament_registrations
        set status = 'confirmed',
            fee_amount = 0,
            platform_fee_php = 0,
            confirmed_at = now(),
            waitlist_position = null,
            hold_expires_at = null,
            offer_expires_at = null,
            updated_at = now()
        where id = v_next.id;

        perform private.materialize_confirmed_registration(v_next.id);

        perform private.notify_member(
          v_t.club_id, v_t.venue_id, v_next.member_id,
          'You are in for the tournament!',
          'A place opened in ' || v_t.title || ' and your entry is now confirmed.'
        );
        perform private.notify_member(
          v_t.club_id, v_t.venue_id, v_next.partner_member_id,
          'You are in for the tournament!',
          'A place opened in ' || v_t.title || ' and your team entry is now confirmed.'
        );
      else
        v_cap := least(
          coalesce(v_t.registration_closes_at, v_t.scheduled_at, now() + make_interval(mins => v_t.waitlist_offer_minutes)),
          coalesce(v_t.scheduled_at, v_t.registration_closes_at, now() + make_interval(mins => v_t.waitlist_offer_minutes))
        );
        v_exp := least(now() + make_interval(mins => v_t.waitlist_offer_minutes), v_cap);
        exit when v_exp <= now();

        update public.club_tournament_registrations
        set status = 'offered',
            fee_amount = v_total,
            platform_fee_php = v_plat,
            offer_expires_at = v_exp,
            hold_expires_at = null,
            waitlist_position = null,
            updated_at = now()
        where id = v_next.id;

        perform private.notify_member(
          v_t.club_id, v_t.venue_id, v_next.member_id,
          'Place offered for tournament',
          'A place opened in ' || v_t.title || '. Open the link to claim and pay before '
            || to_char(v_exp at time zone 'Asia/Manila', 'Mon FMDD, FMHH12:MI AM') || ' PH.'
        );
        perform private.notify_member(
          v_t.club_id, v_t.venue_id, v_next.partner_member_id,
          'Place offered for tournament',
          'A place opened in ' || v_t.title || '. Open the link to claim and pay before '
            || to_char(v_exp at time zone 'Asia/Manila', 'Mon FMDD, FMHH12:MI AM') || ' PH.'
        );
      end if;
    end loop;
  end if;

  perform private.renumber_tournament_waitlist(p_tournament_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Open Play RPCs (unpaused SECURITY DEFINER writers & privacy-safe readers)
-- ---------------------------------------------------------------------------

-- Keep exact 10-param signature for backwards compatibility; add release_lapsed_holds.
create or replace function public.club_manage_create_open_play(
  p_club_id uuid,
  p_venue_id uuid,
  p_court_id uuid,
  p_title text,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_capacity integer,
  p_fee numeric,
  p_skill_level public.skill_level,
  p_notes text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_venue_id uuid := p_venue_id;
  v_court public.courts;
  v_op public.open_plays;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a session title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 300 then
    raise exception 'Notes are limited to 300 characters' using errcode = '22023';
  end if;
  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'End time must be after start time' using errcode = '22023';
  end if;
  if p_start_at < now() - interval '5 minutes' then
    raise exception 'Pick a start time that has not passed' using errcode = '22023';
  end if;
  if p_end_at > p_start_at + interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if p_capacity is null or p_capacity < 2 or p_capacity > 64 then
    raise exception 'Capacity must be between 2 and 64' using errcode = '22023';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;

  if p_court_id is not null then
    select * into v_court
    from public.courts c
    where c.id = p_court_id and c.club_id = p_club_id;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court.status = 'maintenance'::public.court_status then
      raise exception 'This court is out of service. Pick another court.' using errcode = '22023';
    end if;
    if v_venue_id is null then
      v_venue_id := v_court.venue_id;
    elsif v_court.venue_id <> v_venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
  elsif v_venue_id is null then
    select v.id into v_venue_id
    from public.venues v
    where v.club_id = p_club_id and v.is_active
    order by v.created_at asc
    limit 1;
  end if;

  if v_venue_id is null or not exists (
    select 1 from public.venues v where v.id = v_venue_id and v.club_id = p_club_id and v.is_active
  ) then
    raise exception 'Active location not found in this club' using errcode = 'P0002';
  end if;

  perform private.release_lapsed_holds(p_club_id);

  insert into public.open_plays (
    club_id, venue_id, title, court_id, start_at, end_at,
    capacity, fee, skill_level, notes, created_by
  )
  values (
    p_club_id, v_venue_id, v_title, p_court_id, p_start_at, p_end_at,
    p_capacity, p_fee, coalesce(p_skill_level, 'all'::public.skill_level), v_notes, auth.uid()
  )
  returning * into v_op;

  if p_court_id is not null then
    begin
      insert into public.court_allocations (
        club_id, venue_id, court_id, source, source_id, interval, status, created_by
      )
      values (
        p_club_id, v_venue_id, p_court_id, 'open_play', v_op.id,
        tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
      );
    exception when exclusion_violation then
      raise exception 'That court is already reserved during that time. Pick another court or time.' using errcode = '23P01';
    end;
  end if;

  perform private.club_manage_audit(
    v_actor,
    'open_play.create',
    p_club_id,
    jsonb_build_object(
      'open_play_id', v_op.id,
      'venue_id', v_venue_id,
      'court_id', p_court_id,
      'title', v_title
    )
  );

  return (
    select elem
    from jsonb_array_elements(public.club_manage_open_plays(p_club_id, true, v_venue_id)) as elem
    where (elem ->> 'id')::uuid = v_op.id
    limit 1
  );
end;
$$;

-- Create or update Open Play session with publish, deadline, eligibility, platform fee & waitlist offer window.
create or replace function public.club_manage_save_open_play(
  p_club_id uuid,
  p_open_play_id uuid default null,
  p_venue_id uuid default null,
  p_court_id uuid default null,
  p_title text default null,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null,
  p_capacity integer default 8,
  p_fee numeric default 0,
  p_skill_level public.skill_level default 'all',
  p_notes text default null,
  p_is_published boolean default true,
  p_signup_deadline timestamptz default null,
  p_eligibility text default 'everyone',
  p_platform_fee_php numeric default 0,
  p_waitlist_offer_minutes integer default 120
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_eligibility text := lower(btrim(coalesce(p_eligibility, 'everyone')));
  v_platform_fee numeric(10, 2) := coalesce(p_platform_fee_php, 0);
  v_offer_mins integer := coalesce(p_waitlist_offer_minutes, 120);
  v_venue_id uuid := p_venue_id;
  v_court public.courts;
  v_op public.open_plays;
  v_occupied integer;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a session title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 300 then
    raise exception 'Notes are limited to 300 characters' using errcode = '22023';
  end if;
  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'End time must be after start time' using errcode = '22023';
  end if;
  if p_end_at > p_start_at + interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if p_capacity is null or p_capacity < 2 or p_capacity > 64 then
    raise exception 'Capacity must be between 2 and 64' using errcode = '22023';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;
  if v_platform_fee < 0 or v_platform_fee > 10000 then
    raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
  end if;
  if v_offer_mins < 15 or v_offer_mins > 1440 then
    raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
  end if;
  if v_eligibility not in ('everyone', 'members_only') then
    raise exception 'Choose who may join: everyone or members only' using errcode = '22023';
  end if;
  if p_signup_deadline is not null and p_signup_deadline > p_end_at then
    raise exception 'Sign-up deadline must be before the session ends' using errcode = '22023';
  end if;

  if p_court_id is not null then
    select * into v_court
    from public.courts c
    where c.id = p_court_id and c.club_id = p_club_id;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court.status = 'maintenance'::public.court_status then
      raise exception 'This court is out of service. Pick another court.' using errcode = '22023';
    end if;
    if v_venue_id is null then
      v_venue_id := v_court.venue_id;
    elsif v_court.venue_id <> v_venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
  elsif v_venue_id is null then
    select v.id into v_venue_id
    from public.venues v
    where v.club_id = p_club_id and v.is_active
    order by v.created_at asc
    limit 1;
  end if;

  if v_venue_id is null or not exists (
    select 1 from public.venues v where v.id = v_venue_id and v.club_id = p_club_id and v.is_active
  ) then
    raise exception 'Active location not found in this club' using errcode = 'P0002';
  end if;

  perform private.release_lapsed_holds(p_club_id);

  if p_open_play_id is null then
    if p_start_at < now() - interval '5 minutes' then
      raise exception 'Pick a start time that has not passed' using errcode = '22023';
    end if;
    insert into public.open_plays (
      club_id, venue_id, title, court_id, start_at, end_at,
      capacity, fee, skill_level, notes, created_by,
      is_published, signup_deadline, eligibility, platform_fee_php, waitlist_offer_minutes
    )
    values (
      p_club_id, v_venue_id, v_title, p_court_id, p_start_at, p_end_at,
      p_capacity, p_fee, coalesce(p_skill_level, 'all'::public.skill_level), v_notes, auth.uid(),
      coalesce(p_is_published, true), p_signup_deadline, v_eligibility, v_platform_fee, v_offer_mins
    )
    returning * into v_op;

    if p_court_id is not null then
      begin
        insert into public.court_allocations (
          club_id, venue_id, court_id, source, source_id, interval, status, created_by
        )
        values (
          p_club_id, v_venue_id, p_court_id, 'open_play', v_op.id,
          tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
        );
      exception when exclusion_violation then
        raise exception 'That court is already reserved during that time. Pick another court or time.' using errcode = '23P01';
      end;
    end if;

    perform private.club_manage_audit(
      v_actor,
      'open_play.create',
      p_club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'venue_id', v_venue_id,
        'court_id', p_court_id,
        'title', v_title,
        'is_published', v_op.is_published,
        'eligibility', v_eligibility,
        'platform_fee_php', v_platform_fee,
        'waitlist_offer_minutes', v_offer_mins
      )
    );
  else
    select * into v_op
    from public.open_plays op
    where op.id = p_open_play_id and op.club_id = p_club_id
    for update;

    if not found then
      raise exception 'Open play session not found' using errcode = 'P0002';
    end if;

    if v_op.status not in ('open'::public.open_play_status, 'full'::public.open_play_status) then
      raise exception 'Only an upcoming session can be changed' using errcode = '22023';
    end if;
    if p_start_at is distinct from v_op.start_at and p_start_at < now() - interval '5 minutes' then
      raise exception 'Pick a start time that has not passed' using errcode = '22023';
    end if;

    perform private.sweep_open_play_registrations(v_op.id);
    v_occupied := private.open_play_occupied_count(v_op.id);
    if p_capacity < v_occupied then
      raise exception 'Player limit cannot be lower than the % places already taken or held', v_occupied using errcode = '22023';
    end if;

    update public.open_plays
    set venue_id = v_venue_id,
        court_id = p_court_id,
        title = v_title,
        start_at = p_start_at,
        end_at = p_end_at,
        capacity = p_capacity,
        fee = p_fee,
        skill_level = coalesce(p_skill_level, 'all'::public.skill_level),
        notes = v_notes,
        is_published = coalesce(p_is_published, true),
        signup_deadline = p_signup_deadline,
        eligibility = v_eligibility,
        platform_fee_php = v_platform_fee,
        waitlist_offer_minutes = v_offer_mins,
        status = case
          when status in ('open'::public.open_play_status, 'full'::public.open_play_status) then
            case when v_occupied >= p_capacity then 'full'::public.open_play_status else 'open'::public.open_play_status end
          else status
        end
    where id = v_op.id and club_id = p_club_id
    returning * into v_op;

    if p_court_id is null then
      delete from public.court_allocations
      where source = 'open_play' and source_id = v_op.id and club_id = p_club_id;
    else
      begin
        insert into public.court_allocations (
          club_id, venue_id, court_id, source, source_id, interval, status, created_by
        )
        values (
          p_club_id, v_venue_id, p_court_id, 'open_play', v_op.id,
          tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
        )
        on conflict (source, source_id) do update
        set venue_id = excluded.venue_id,
            court_id = excluded.court_id,
            interval = excluded.interval,
            status = 'reserved';
      exception when exclusion_violation then
        raise exception 'That court is already reserved during that time. Pick another court or time.' using errcode = '23P01';
      end;
    end if;

    perform private.sweep_open_play_registrations(v_op.id);

    perform private.club_manage_audit(
      v_actor,
      'open_play.update',
      p_club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'title', v_title,
        'is_published', v_op.is_published,
        'eligibility', v_eligibility,
        'platform_fee_php', v_platform_fee,
        'waitlist_offer_minutes', v_offer_mins
      )
    );
  end if;

  return (
    select elem
    from jsonb_array_elements(public.club_manage_open_plays(p_club_id, true, v_venue_id)) as elem
    where (elem ->> 'id')::uuid = v_op.id
    limit 1
  );
end;
$$;

-- Management view: allows club staff (venue-scoped), club admin, and platform superadmin.
create or replace function public.club_manage_open_plays(
  p_club_id uuid,
  p_include_past boolean default true,
  p_venue_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_include_past boolean := coalesce(p_include_past, true);
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_role public.user_role := null;
  v_op_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    if p_club_id is null or not exists (select 1 from public.clubs c where c.id = p_club_id) then
      raise exception 'Club not found' using errcode = 'P0002';
    end if;
  else
    if p_club_id is null or p_club_id is distinct from private.current_club_id() then
      raise exception 'Only club staff, admins, or the Brinely superadmin can manage open play' using errcode = '42501';
    end if;
    v_role := private.current_club_role(p_club_id);
    if v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
      raise exception 'Only club staff, admins, or the Brinely superadmin can manage open play' using errcode = '42501';
    end if;
  end if;

  for v_op_id in
    select distinct r.open_play_id
    from public.open_play_registrations r
    where r.club_id = p_club_id
      and (p_venue_id is null or r.venue_id = p_venue_id)
      and (
        (r.status = 'holding' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  loop
    perform 1 from public.open_plays op where op.id = v_op_id and op.club_id = p_club_id for update skip locked;
    if found then
      perform private.sweep_open_play_registrations(v_op_id);
    end if;
  end loop;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', op.id,
        'club_id', op.club_id,
        'club_slug', cl.slug,
        'venue_id', op.venue_id,
        'title', op.title,
        'court_id', op.court_id,
        'start_at', op.start_at,
        'end_at', op.end_at,
        'capacity', op.capacity,
        'fee', op.fee,
        'platform_fee_php', op.platform_fee_php,
        'skill_level', op.skill_level,
        'status', case when op.status = 'open'::public.open_play_status and s.occupied_seats >= op.capacity then 'full' else op.status::text end,
        'notes', op.notes,
        'is_published', op.is_published,
        'signup_deadline', op.signup_deadline,
        'eligibility', op.eligibility,
        'waitlist_offer_minutes', op.waitlist_offer_minutes,
        'created_by', op.created_by,
        'created_at', op.created_at,
        'seats_taken', s.occupied_seats,
        'confirmed_seats', s.confirmed_seats,
        'occupied_seats', s.occupied_seats,
        'waitlist_count', s.waitlist_count,
        'pending_payment_count', s.pending_payment_count,
        'court', case when c.id is not null then jsonb_build_object(
          'id', c.id,
          'club_id', c.club_id,
          'venue_id', c.venue_id,
          'name', c.name,
          'type', c.court_type,
          'surface', null,
          'status', c.status,
          'hourly_rate', c.hourly_rate,
          'member_rate', c.member_rate,
          'notes', null
        ) else null end,
        'registrations', coalesce((
          select jsonb_agg(
            private.open_play_staff_registration_json(r.id)
            order by
              case r.status
                when 'awaiting_confirmation' then 0
                when 'holding' then 1
                when 'offered' then 2
                when 'waitlisted' then 3
                when 'confirmed' then 4
                when 'rejected' then 5
                when 'expired' then 6
                else 7
              end,
              r.waitlist_position asc nulls last,
              r.created_at asc
          )
          from public.open_play_registrations r
          where r.open_play_id = op.id and r.club_id = op.club_id
        ), '[]'::jsonb),
        'signups', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', su.id,
              'club_id', su.club_id,
              'venue_id', su.venue_id,
              'open_play_id', su.open_play_id,
              'member_id', su.member_id,
              'status', su.status,
              'created_at', su.created_at,
              'member', case when m.id is not null then jsonb_build_object(
                'id', m.id,
                'club_id', m.club_id,
                'member_code', m.member_code,
                'full_name', m.full_name,
                'status', m.status
              ) else null end
            )
            order by su.created_at asc
          )
          from public.open_play_signups su
          left join public.members m on m.id = su.member_id and m.club_id = op.club_id
          where su.open_play_id = op.id
            and su.club_id = op.club_id
            and su.status <> 'cancelled'::public.open_play_signup_status
        ), '[]'::jsonb)
      )
      order by op.start_at asc
    )
    from public.open_plays op
    join public.clubs cl on cl.id = op.club_id
    left join public.courts c on c.id = op.court_id and c.club_id = op.club_id
    cross join lateral (
      select
        private.open_play_confirmed_count(op.id) as confirmed_seats,
        private.open_play_occupied_count(op.id) as occupied_seats,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'waitlisted') as waitlist_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'awaiting_confirmation') as pending_payment_count
    ) s
    where op.club_id = p_club_id
      and (p_venue_id is null or op.venue_id = p_venue_id)
      and (
        v_is_superadmin
        or v_role = 'admin'::public.user_role
        or private.can_operate_venue(p_club_id, op.venue_id)
      )
      and (
        v_include_past
        or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
      )
  ), '[]'::jsonb);
end;
$$;

-- Public Open Play share link read (anonymous + signed in; ZERO player names!).
create or replace function public.get_public_open_play(
  p_slug text,
  p_open_play_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_my_member_id uuid := null;
  v_op_id uuid;
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';

  if v_club_id is null or p_open_play_id is null then
    return null;
  end if;

  if exists (
    select 1 from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.club_id = v_club_id
      and (
        (r.status = 'holding' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  ) then
    select op.id into v_op_id
    from public.open_plays op
    where op.id = p_open_play_id and op.club_id = v_club_id
    for update;
    if v_op_id is not null then
      perform private.sweep_open_play_registrations(v_op_id);
    end if;
  end if;

  if auth.uid() is not null and not private.is_platform_superadmin() then
    select m.id into v_my_member_id
    from public.members m
    where m.club_id = v_club_id and m.user_id = auth.uid()
    limit 1;
  end if;

  return private.open_play_public_payload(v_club_id, p_open_play_id, v_my_member_id);
end;
$$;

-- Member Open Play list (published sessions only, counts only, ZERO other players' names!).
create or replace function public.list_member_open_plays(
  p_venue_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_member_id uuid := null;
  v_op_id uuid;
begin
  if auth.uid() is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player' using errcode = '42501';
  end if;
  if v_club is null then
    raise exception 'Club not selected' using errcode = '42501';
  end if;

  select m.id into v_member_id
  from public.members m
  where m.club_id = v_club and m.user_id = auth.uid()
  limit 1;

  for v_op_id in
    select distinct r.open_play_id
    from public.open_play_registrations r
    where r.club_id = v_club
      and (p_venue_id is null or r.venue_id = p_venue_id)
      and (
        (r.status = 'holding' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  loop
    perform 1 from public.open_plays op where op.id = v_op_id and op.club_id = v_club for update skip locked;
    if found then
      perform private.sweep_open_play_registrations(v_op_id);
    end if;
  end loop;

  return coalesce((
    select jsonb_agg(
      (payload -> 'session') || jsonb_build_object(
        'my_registration', payload -> 'my_registration'
      )
      order by (payload -> 'session' ->> 'start_at') asc
    )
    from (
      select private.open_play_public_payload(v_club, op.id, v_member_id) as payload
      from public.open_plays op
      where op.club_id = v_club
        and op.is_published
        and op.status <> 'cancelled'::public.open_play_status
        and op.end_at >= now() - interval '30 minutes'
        and (p_venue_id is null or op.venue_id = p_venue_id)
      order by op.start_at asc
    ) rows
    where payload is not null
  ), '[]'::jsonb);
end;
$$;

create or replace function public.member_join_open_play(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_member_id uuid;
  v_occupied integer;
  v_plat numeric(10, 2);
  v_total numeric(10, 2);
  v_status text;
  v_hold_exp timestamptz := null;
  v_wl_pos integer := null;
  v_reg_id uuid;
begin
  if v_user is null then
    raise exception 'Please sign in to join' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club events' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id
  for update;

  if not found or not v_op.is_published or v_op.status = 'cancelled'::public.open_play_status then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if v_op.status = 'completed'::public.open_play_status or now() >= v_op.start_at then
    raise exception 'This session has already started or ended' using errcode = '22023';
  end if;
  if v_op.signup_deadline is not null and now() > v_op.signup_deadline then
    raise exception 'The sign-up deadline has passed' using errcode = '22023';
  end if;

  v_member_id := private.require_event_eligibility(v_op.club_id, v_user, v_op.eligibility);

  perform private.sweep_open_play_registrations(v_op.id);

  if exists (
    select 1 from public.open_play_registrations r
    where r.open_play_id = v_op.id
      and r.member_id = v_member_id
      and r.status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered')
  ) then
    raise exception 'You already have an active spot or waitlist entry for this session' using errcode = '23505';
  end if;

  v_occupied := private.open_play_occupied_count(v_op.id);
  v_plat := coalesce(v_op.platform_fee_php, 0);
  v_total := coalesce(v_op.fee, 0) + v_plat;

  if v_occupied < v_op.capacity then
    if v_total = 0 then
      v_status := 'confirmed';
      v_plat := 0;
    else
      v_status := 'holding';
      v_hold_exp := now() + interval '15 minutes';
    end if;
  else
    v_status := 'waitlisted';
    v_total := 0;
    v_plat := 0;
    v_wl_pos := private.next_open_play_waitlist_position(v_op.id);
  end if;

  insert into public.open_play_registrations (
    club_id, venue_id, open_play_id, member_id, status,
    fee_amount, platform_fee_php, hold_expires_at, confirmed_at, waitlist_position
  )
  values (
    v_op.club_id, v_op.venue_id, v_op.id, v_member_id, v_status,
    v_total, v_plat, v_hold_exp, case when v_status = 'confirmed' then now() else null end, v_wl_pos
  )
  returning id into v_reg_id;

  if v_status = 'confirmed' then
    perform private.notify_member(
      v_op.club_id, v_op.venue_id, v_member_id,
      'Open play confirmed',
      'Your spot in ' || v_op.title || ' is confirmed.'
    );
  elsif v_status = 'waitlisted' then
    perform private.notify_member(
      v_op.club_id, v_op.venue_id, v_member_id,
      'Added to waitlist',
      v_op.title || ' is full. You are #' || v_wl_pos || ' on the waitlist — no payment needed until a place opens.'
    );
  end if;

  return jsonb_build_object(
    'registration', private.open_play_registration_json(v_reg_id),
    'detail', private.open_play_public_payload(v_op.club_id, v_op.id, v_member_id)
  );
end;
$$;

create or replace function public.member_claim_open_play_offer(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_member_id uuid;
  v_reg public.open_play_registrations;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id
  for update;

  if not found or v_op.status = 'cancelled'::public.open_play_status then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  select m.id into v_member_id
  from public.members m
  where m.club_id = v_op.club_id and m.user_id = v_user
  limit 1;

  if v_member_id is null then
    raise exception 'Offer not found' using errcode = 'P0002';
  end if;

  perform private.sweep_open_play_registrations(v_op.id);

  select * into v_reg
  from public.open_play_registrations r
  where r.open_play_id = v_op.id
    and r.member_id = v_member_id
    and r.status = 'offered'
  for update;

  if not found then
    raise exception 'Your offer is no longer available or has expired' using errcode = '55000';
  end if;

  if v_reg.fee_amount = 0 then
    update public.open_play_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        offer_expires_at = null,
        hold_expires_at = null,
        updated_at = now()
    where id = v_reg.id;
  else
    update public.open_play_registrations
    set status = 'holding',
        offer_expires_at = null,
        hold_expires_at = now() + interval '15 minutes',
        updated_at = now()
    where id = v_reg.id;
  end if;

  return jsonb_build_object(
    'registration', private.open_play_registration_json(v_reg.id),
    'detail', private.open_play_public_payload(v_op.club_id, v_op.id, v_member_id)
  );
end;
$$;

create or replace function public.member_submit_open_play_payment(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_ref text := private.tidy_name(p_payment_reference);
  v_reg public.open_play_registrations;
  v_op public.open_plays;
  v_caller_member public.members;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;
  if char_length(v_ref) < 2 or char_length(v_ref) > 80 then
    raise exception 'Enter the payment reference number from your payment app (2 to 80 characters)' using errcode = '22023';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = v_reg.open_play_id and op.club_id = v_reg.club_id
  for update;

  if v_op.id is null then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id
  for update;

  select * into v_caller_member
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member.id is null or v_caller_member.id <> v_reg.member_id then
    raise exception 'Only the player who holds this place can submit payment' using errcode = '42501';
  end if;
  if v_caller_member.status = 'suspended'::public.member_status then
    raise exception 'Your account at this club is on hold. Ask the desk.' using errcode = '42501';
  end if;
  if v_reg.status = 'awaiting_confirmation' then
    raise exception 'You already sent a payment reference for this session' using errcode = '55000';
  end if;
  if v_reg.status <> 'holding' then
    raise exception 'This registration is not waiting for payment' using errcode = '22023';
  end if;
  if v_reg.hold_expires_at is not null and v_reg.hold_expires_at <= now() then
    perform private.sweep_open_play_registrations(v_op.id);
    raise exception 'Your 15 minutes to pay ran out, so your place was released.' using errcode = '55000';
  end if;
  if p_payment_method_id is not null and not exists (
    select 1 from public.club_payment_methods pm
    where pm.id = p_payment_method_id and pm.club_id = v_reg.club_id and pm.is_active
  ) then
    raise exception 'Selected payment method is not available for this club' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.open_play_registrations r
    where r.club_id = v_reg.club_id
      and r.id <> v_reg.id
      and upper(r.payment_reference) = upper(v_ref)
      and r.status in ('awaiting_confirmation', 'confirmed')
  ) then
    raise exception 'That payment reference was already used. Check the number from your payment app.' using errcode = '23505';
  end if;

  update public.open_play_registrations
  set status = 'awaiting_confirmation',
      payment_method_id = p_payment_method_id,
      payment_reference = v_ref,
      payment_submitted_at = now(),
      confirm_by = case when v_op.start_at > now() then least(now() + interval '72 hours', v_op.start_at) else now() + interval '72 hours' end,
      hold_expires_at = null,
      updated_at = now()
  where id = v_reg.id;

  return private.open_play_registration_json(v_reg.id);
end;
$$;

create or replace function public.member_leave_open_play(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_member_id uuid;
  v_reg public.open_play_registrations;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  select m.id into v_member_id
  from public.members m
  where m.club_id = v_op.club_id and m.user_id = v_user
  limit 1;

  if v_member_id is null then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.open_play_id = v_op.id
    and r.member_id = v_member_id
    and r.status in ('holding', 'awaiting_confirmation', 'offered', 'waitlisted', 'confirmed')
  for update;

  if not found then
    raise exception 'No active registration found for this session' using errcode = 'P0002';
  end if;
  if v_reg.status = 'awaiting_confirmation' then
    raise exception 'Your payment was already sent and is waiting for club staff to confirm. Ask the desk if you need help.' using errcode = '55000';
  end if;
  if v_reg.status = 'confirmed' and now() >= v_op.start_at then
    raise exception 'Cannot leave after the session has started' using errcode = '22023';
  end if;

  update public.open_play_registrations
  set status = 'cancelled',
      waitlist_position = null,
      hold_expires_at = null,
      offer_expires_at = null,
      updated_at = now()
  where id = v_reg.id;

  perform private.sweep_open_play_registrations(v_op.id);

  return private.open_play_registration_json(v_reg.id);
end;
$$;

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
    v_club := private.current_club_id();
    v_role := private.current_club_role(v_club);
    if v_club is null or v_reg.club_id <> v_club or v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
      raise exception 'Club staff or admin access required' using errcode = '42501';
    end if;
  end if;

  if exists (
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
  if v_role = 'staff'::public.user_role and private.can_operate_venue(v_club, v_op.venue_id) is not true then
    raise exception 'Only staff assigned to this location can decide payments' using errcode = '42501';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id
  for update;

  perform private.sweep_open_play_registrations(v_op.id);

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id;

  if v_decision = 'confirm' then
    if v_op.status = 'cancelled'::public.open_play_status then
      raise exception 'Cannot confirm a registration for a cancelled session' using errcode = '22023';
    end if;
    if v_reg.status not in ('awaiting_confirmation', 'holding') then
      raise exception 'This registration is not waiting for payment confirmation' using errcode = '22023';
    end if;

    v_tx_id := v_reg.transaction_id;
    if v_reg.fee_amount > 0 and v_tx_id is null then
      insert into public.transactions (
        club_id, venue_id, member_id, amount, service_fee,
        type, description, created_by, verification_status
      )
      values (
        v_club,
        v_op.venue_id,
        v_reg.member_id,
        v_reg.fee_amount,
        coalesce(v_reg.platform_fee_php, 0),
        'other'::public.tx_type,
        left('Open play: ' || v_op.title || coalesce(' · Ref ' || v_reg.payment_reference, ''), 200),
        auth.uid(),
        'unverified'
      )
      returning id into v_tx_id;
    end if;

    update public.open_play_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        confirmed_by = auth.uid(),
        transaction_id = v_tx_id,
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        decision_reason = null,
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

-- Unified staff/admin desk list of pending Open Play & Tournament payment references.
create or replace function public.staff_list_pending_event_payments(
  p_venue_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_role public.user_role := null;
begin
  if auth.uid() is null or private.is_platform_superadmin() then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_club is null or v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(item order by (item ->> 'confirm_by') asc nulls last, (item ->> 'payment_submitted_at') asc nulls last)
    from (
      select jsonb_build_object(
        'kind', 'open_play',
        'registration_id', r.id,
        'event_id', op.id,
        'event_title', op.title,
        'venue_id', op.venue_id,
        'starts_at', op.start_at,
        'member_name', coalesce(m.full_name, 'Player'),
        'member_code', coalesce(m.member_code, ''),
        'fee_amount', r.fee_amount,
        'platform_fee_php', r.platform_fee_php,
        'payment_reference', r.payment_reference,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.open_play_registrations r
      join public.open_plays op on op.id = r.open_play_id and op.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      where r.club_id = v_club
        and r.status = 'awaiting_confirmation'
        and (p_venue_id is null or op.venue_id = p_venue_id)
        and (v_role = 'admin'::public.user_role or private.can_operate_venue(v_club, op.venue_id))

      union all

      select jsonb_build_object(
        'kind', 'tournament',
        'registration_id', r.id,
        'event_id', t.id,
        'event_title', t.title,
        'venue_id', t.venue_id,
        'starts_at', t.scheduled_at,
        'member_name', coalesce(m.full_name, 'Player') || coalesce(' & ' || m2.full_name, ''),
        'member_code', coalesce(m.member_code, ''),
        'fee_amount', r.fee_amount,
        'platform_fee_php', r.platform_fee_php,
        'payment_reference', r.payment_reference,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.club_tournament_registrations r
      join public.club_tournaments t on t.id = r.tournament_id and t.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      left join public.members m2 on m2.id = r.partner_member_id and m2.club_id = r.club_id
      where r.club_id = v_club
        and r.status = 'awaiting_confirmation'
        and (p_venue_id is null or t.venue_id = p_venue_id)
        and (v_role = 'admin'::public.user_role or t.venue_id is null or private.can_operate_venue(v_club, t.venue_id))
    ) combined
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Tournament extensions (preserving PR #98 signatures & superadmin audits)
-- ---------------------------------------------------------------------------

create or replace function private.tournament_registration_json(
  p_reg_id uuid
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'club_id', r.club_id,
    'tournament_id', r.tournament_id,
    'member_id', r.member_id,
    'member_name', coalesce(m1.full_name, 'Player'),
    'member_code', coalesce(m1.member_code, ''),
    'partner_member_id', r.partner_member_id,
    'partner_name', m2.full_name,
    'partner_code', m2.member_code,
    'team_name', r.team_name,
    'is_free_agent', r.is_free_agent,
    'invite_code', r.invite_code,
    'status', r.status,
    'fee_amount', r.fee_amount,
    'platform_fee_php', r.platform_fee_php,
    'hold_expires_at', r.hold_expires_at,
    'offer_expires_at', r.offer_expires_at,
    'confirm_by', r.confirm_by,
    'payment_method_id', r.payment_method_id,
    'payment_reference', r.payment_reference,
    'payment_submitted_at', r.payment_submitted_at,
    'confirmed_at', r.confirmed_at,
    'decision_reason', r.decision_reason,
    'transaction_id', r.transaction_id,
    'waitlist_position', r.waitlist_position,
    'created_at', r.created_at,
    'updated_at', r.updated_at
  )
  from public.club_tournament_registrations r
  join public.members m1 on m1.club_id = r.club_id and m1.id = r.member_id
  left join public.members m2 on m2.club_id = r.club_id and m2.id = r.partner_member_id
  where r.id = p_reg_id;
$$;

create or replace function private.tournament_summary_json(p_tournament_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'club_id', t.club_id,
    'event_id', t.event_id,
    'division_label', t.division_label,
    'division_order', t.division_order,
    'venue_id', t.venue_id,
    'venue_name', v.name,
    'title', t.title,
    'format', t.format,
    'team_size', t.team_size,
    'team_mode', t.team_mode,
    'match_format', t.match_format,
    'pool_count', t.pool_count,
    'qualifiers_per_pool', t.qualifiers_per_pool,
    'has_third_place', t.has_third_place,
    'swiss_rounds', t.swiss_rounds,
    'kotc_win_streak_cap', t.kotc_win_streak_cap,
    'is_published', t.is_published,
    'eligibility', t.eligibility,
    'platform_fee_php', t.platform_fee_php,
    'waitlist_offer_minutes', t.waitlist_offer_minutes,
    'registration_open', t.registration_open,
    'registration_opens_at', t.registration_opens_at,
    'registration_closes_at', t.registration_closes_at,
    'max_entries', t.max_entries,
    'entry_fee_php', t.entry_fee_php,
    'fee_mode', t.fee_mode,
    'waitlist_enabled', t.waitlist_enabled,
    'allow_free_agents', t.allow_free_agents,
    'confirmed_slots', private.tournament_confirmed_slot_count(t),
    'occupied_slots', private.tournament_occupied_slot_count(t),
    'spots_left', case
      when t.max_entries is null then null
      else greatest(t.max_entries - private.tournament_occupied_slot_count(t), 0)
    end,
    'waitlist_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status = 'waitlisted'
    ),
    'pending_payment_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status in ('pending_payment', 'awaiting_confirmation', 'offered')
    ),
    'free_agent_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.is_free_agent and r.status = 'pending_partner'
    ),
    'status', t.status,
    'counts_for_leaderboard', t.counts_for_leaderboard,
    'scheduled_at', t.scheduled_at,
    'notes', t.notes,
    'started_at', t.started_at,
    'completed_at', t.completed_at,
    'created_at', t.created_at,
    'player_count', (
      select count(*)::integer from public.club_tournament_entries e
      where e.tournament_id = t.id
    ),
    'team_count', (
      select count(*)::integer from public.club_tournament_teams tt
      where tt.tournament_id = t.id
    ),
    'active_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status in ('ready', 'playing')
    ),
    'completed_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status = 'completed'
    ),
    'total_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status not in ('bye', 'voided')
    ),
    'champion_label', case
      when t.status <> 'completed' then null
      when t.format in ('single_elimination', 'pools_knockout') then (
        select case when m.winner_side = 'a' then ta.name else tb.name end
        from public.club_tournament_matches m
        left join public.club_tournament_teams ta on ta.id = m.team_a_id
        left join public.club_tournament_teams tb on tb.id = m.team_b_id
        where m.tournament_id = t.id
          and m.stage = 'main'
          and m.next_match_id is null
          and m.status = 'completed'
        limit 1
      )
      when t.format = 'double_elimination' then (
        select coalesce(
          (
            select case when m.winner_side = 'a' then ta.name else tb.name end
            from public.club_tournament_matches m
            left join public.club_tournament_teams ta on ta.id = m.team_a_id
            left join public.club_tournament_teams tb on tb.id = m.team_b_id
            where m.tournament_id = t.id
              and m.stage = 'grand_finals_reset'
              and m.status = 'completed'
            limit 1
          ),
          (
            select case when m.winner_side = 'a' then ta.name else tb.name end
            from public.club_tournament_matches m
            left join public.club_tournament_teams ta on ta.id = m.team_a_id
            left join public.club_tournament_teams tb on tb.id = m.team_b_id
            where m.tournament_id = t.id
              and m.stage = 'grand_finals'
              and m.status = 'completed'
            limit 1
          )
        )
      )
      when t.format in ('round_robin', 'swiss') then (
        select r.name
        from private.tournament_team_standings_rows(t.club_id, t.id, null) r
        where r.games_played > 0 or r.byes > 0
        order by r.rank asc
        limit 1
      )
      else (
        select private.entry_display_name(st.entry_id)
        from (
          select
            u.entry_id,
            count(*) filter (where u.won) as wins,
            count(*) filter (where not u.won) as losses,
            (count(*) filter (where u.won) * 3 + count(*) filter (where not u.won)) as points,
            sum(u.diff) as score_diff,
            count(*) as games_played
          from (
            select
              mp_id as entry_id,
              (m.winner_side = side_label) as won,
              case
                when m.score_a is null or m.score_b is null then 0
                when side_label = 'a' then m.score_a - m.score_b
                else m.score_b - m.score_a
              end as diff
            from public.club_tournament_matches m
            cross join lateral (
              select unnest(m.team_a_entry_ids) as mp_id, 'a'::text as side_label
              union all
              select unnest(m.team_b_entry_ids) as mp_id, 'b'::text as side_label
            ) sides
            where m.tournament_id = t.id and m.status = 'completed'
          ) u
          group by u.entry_id
        ) st
        order by
          st.points desc,
          st.wins desc,
          (st.wins::numeric / greatest(st.games_played, 1)) desc,
          st.score_diff desc,
          st.games_played desc,
          st.entry_id asc
        limit 1
      )
    end
  )
  from public.club_tournaments t
  left join public.venues v on v.club_id = t.club_id and v.id = t.venue_id
  where t.id = p_tournament_id;
$$;

-- Tighten payment_methods privacy: never return QR/account details to anonymous visitors
-- or players not actively in a pending_payment/offered step.
create or replace function private.tournament_detail_payload(
  p_club_id uuid,
  p_tournament_id uuid,
  p_my_member_id uuid default null,
  p_include_admin boolean default false
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_club jsonb;
  v_event jsonb := null;
  v_summary jsonb;
  v_players jsonb;
  v_entries jsonb;
  v_teams jsonb;
  v_matches jsonb;
  v_standings jsonb;
  v_team_standings jsonb;
  v_pool_standings jsonb := '[]'::jsonb;
  v_scorers jsonb := '[]'::jsonb;
  v_my_registration jsonb := null;
  v_payment_methods jsonb := '[]'::jsonb;
  v_registrations jsonb := '[]'::jsonb;
  v_total_rounds integer := 1;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club_id;

  if not found then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  if v_t.event_id is not null then
    v_event := private.event_summary_json(v_t.event_id);
  end if;

  v_summary := private.tournament_summary_json(p_tournament_id);

  select greatest(
    coalesce(
      max(m.round_number) filter (where m.stage in ('main', 'winners')),
      max(m.round_number),
      1
    ),
    1
  )::integer
  into v_total_rounds
  from public.club_tournament_matches m
  where m.tournament_id = p_tournament_id and m.club_id = p_club_id and m.status <> 'voided';

  select coalesce((
    select jsonb_agg(private.entry_summary_json(e.id) order by e.seed_order asc, e.created_at asc, e.id asc)
    from public.club_tournament_entries e
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_entries;

  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'entry_id', e.id,
      'member_id', e.member_id,
      'guest_name', e.guest_name,
      'is_guest', (e.member_id is null),
      'is_active', e.is_active,
      'full_name', coalesce(mem.full_name, e.guest_name, 'Guest'),
      'nickname', prof.nickname,
      'photo_path', prof.photo_path
    ) order by e.seed_order asc, lower(coalesce(mem.full_name, e.guest_name, '')), e.id asc)
    from public.club_tournament_entries e
    left join public.members mem on mem.club_id = e.club_id and mem.id = e.member_id
    left join public.profiles prof on prof.id = mem.user_id
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_players;

  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', tt.id,
      'seed', tt.seed,
      'name', tt.name,
      'pool_label', tt.pool_label,
      'is_withdrawn', tt.is_withdrawn,
      'entry_ids', array_remove(array[tt.entry_1_id, tt.entry_2_id], null),
      'players', coalesce((
        select jsonb_agg(private.entry_summary_json(slots.entry_id) order by slots.slot_num)
        from (
          select tt.entry_1_id as entry_id, 1 as slot_num where tt.entry_1_id is not null
          union all
          select tt.entry_2_id as entry_id, 2 as slot_num where tt.entry_2_id is not null
        ) slots
      ), '[]'::jsonb)
    ) order by tt.seed asc)
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_teams;

  select coalesce((
    select jsonb_agg((jsonb_build_object(
      'id', m.id,
      'tournament_id', m.tournament_id,
      'round_number', m.round_number,
      'match_order', m.match_order,
      'stage', m.stage,
      'pool_label', m.pool_label,
      'round_label', private.tournament_match_label(
        v_t.format,
        m.stage,
        m.pool_label,
        m.round_number,
        case
          when m.stage = 'losers' then coalesce((
            select max(lm.round_number) from public.club_tournament_matches lm
            where lm.tournament_id = p_tournament_id and lm.stage = 'losers' and lm.status <> 'voided'
          ), m.round_number)
          else v_total_rounds
        end,
        m.match_order
      ),
      'court_id', m.court_id,
      'court_name', c.name,
      'team_a_id', m.team_a_id,
      'team_b_id', m.team_b_id,
      'team_a_name', ta.name,
      'team_b_name', tb.name,
      'team_a_seed', ta.seed,
      'team_b_seed', tb.seed,
      'team_a_players', coalesce((
        select jsonb_agg(private.entry_summary_json(u.entry_id) order by u.ord)
        from unnest(m.team_a_entry_ids) with ordinality as u(entry_id, ord)
      ), '[]'::jsonb),
      'team_b_players', coalesce((
        select jsonb_agg(private.entry_summary_json(u.entry_id) order by u.ord)
        from unnest(m.team_b_entry_ids) with ordinality as u(entry_id, ord)
      ), '[]'::jsonb),
      'status', m.status,
      'winner_side', m.winner_side,
      'score_a', m.score_a,
      'score_b', m.score_b,
      'set_scores', m.set_scores,
      'is_walkover', m.is_walkover,
      'match_meta', m.match_meta,
      'next_match_id', m.next_match_id,
      'next_match_side', m.next_match_side,
      'loser_next_match_id', m.loser_next_match_id,
      'loser_next_match_side', m.loser_next_match_side,
      'club_match_id', m.club_match_id,
      'completed_at', m.completed_at,
      'created_at', m.created_at
    ) || private.live_match_fields_json(m)) order by
      case m.stage
        when 'pool' then 0
        when 'winners' then 1
        when 'losers' then 2
        when 'main' then 3
        when 'third_place' then 4
        when 'grand_finals' then 5
        when 'grand_finals_reset' then 6
        else 7
      end,
      coalesce(m.pool_label, ''),
      m.round_number asc,
      m.match_order asc)
    from public.club_tournament_matches m
    left join public.courts c on c.id = m.court_id and c.club_id = m.club_id
    left join public.club_tournament_teams ta on ta.id = m.team_a_id and ta.club_id = m.club_id
    left join public.club_tournament_teams tb on tb.id = m.team_b_id and tb.club_id = m.club_id
    where m.club_id = p_club_id and m.tournament_id = p_tournament_id and m.status <> 'voided'
  ), '[]'::jsonb)
  into v_matches;

  with
  entries as (
    select e.id as entry_id
    from public.club_tournament_entries e
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ),
  completed as (
    select
      m.id, m.match_order, m.completed_at, m.created_at,
      m.winner_side, m.score_a, m.score_b, m.set_scores, m.is_walkover,
      m.team_a_entry_ids, m.team_b_entry_ids
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status = 'completed'
  ),
  entry_matches as (
    select
      mp_id as entry_id,
      (c.winner_side = side_label) as won,
      case
        when c.is_walkover then 0
        when jsonb_typeof(c.set_scores) = 'array' and jsonb_array_length(c.set_scores) > 0 then
          coalesce((
            select sum(
              case when side_label = 'a'
                then (s ->> 'a')::integer - (s ->> 'b')::integer
                else (s ->> 'b')::integer - (s ->> 'a')::integer
              end
            )::integer
            from jsonb_array_elements(c.set_scores) s
          ), 0)
        when c.score_a is null or c.score_b is null then 0
        when side_label = 'a' then c.score_a - c.score_b
        else c.score_b - c.score_a
      end as diff,
      row_number() over (
        partition by mp_id
        order by coalesce(c.completed_at, c.created_at) desc, c.match_order desc, c.id desc
      ) as rn
    from completed c
    cross join lateral (
      select unnest(c.team_a_entry_ids) as mp_id, 'a'::text as side_label
      union all
      select unnest(c.team_b_entry_ids) as mp_id, 'b'::text as side_label
    ) sides
  ),
  streaks as (
    select
      em.entry_id,
      case
        when bool_and(em.won) filter (where em.rn = 1) then
          coalesce((
            select min(em2.rn) - 1
            from entry_matches em2
            where em2.entry_id = em.entry_id and not em2.won
          ), count(*))
        else
          -coalesce((
            select min(em2.rn) - 1
            from entry_matches em2
            where em2.entry_id = em.entry_id and em2.won
          ), count(*))
      end::integer as streak
    from entry_matches em
    group by em.entry_id
  ),
  agg as (
    select
      en.entry_id, e.member_id, e.guest_name,
      count(em.entry_id) filter (where em.won)::integer as wins,
      count(em.entry_id) filter (where em.entry_id is not null and not em.won)::integer as losses,
      count(em.entry_id)::integer as games_played,
      (count(em.entry_id) filter (where em.won) * 3 + count(em.entry_id) filter (where em.entry_id is not null and not em.won))::integer as points,
      coalesce(sum(em.diff), 0)::integer as score_diff,
      coalesce(st.streak, 0)::integer as streak
    from entries en
    join public.club_tournament_entries e on e.id = en.entry_id
    left join entry_matches em on em.entry_id = en.entry_id
    left join streaks st on st.entry_id = en.entry_id
    group by en.entry_id, e.member_id, e.guest_name, st.streak
  ),
  ranked as (
    select
      row_number() over (
        order by
          a.points desc, a.wins desc,
          (a.wins::numeric / greatest(a.games_played, 1)) desc,
          a.score_diff desc, a.games_played desc,
          lower(coalesce(mem.full_name, a.guest_name, '')), a.entry_id asc
      )::integer as rank,
      a.entry_id,
      coalesce(a.member_id, a.entry_id) as member_id,
      (a.member_id is null) as is_guest,
      coalesce(mem.full_name, a.guest_name, 'Guest') as full_name,
      prof.nickname, prof.photo_path,
      a.points, a.wins, a.losses, a.games_played,
      case when a.games_played = 0 then 0 else round((a.wins::numeric * 100) / a.games_played)::integer end as win_pct,
      a.score_diff, a.streak
    from agg a
    left join public.members mem on mem.club_id = p_club_id and mem.id = a.member_id
    left join public.profiles prof on prof.id = mem.user_id
  )
  select coalesce((
    select jsonb_agg(to_jsonb(r) order by r.rank)
    from ranked r
  ), '[]'::jsonb)
  into v_standings;

  v_team_standings := private.tournament_team_standings_json(p_club_id, p_tournament_id, null);

  if v_t.format = 'pools_knockout' then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'pool_label', p.pool_label,
        'standings', private.tournament_team_standings_json(p_club_id, p_tournament_id, p.pool_label)
      ) order by p.pool_label asc)
      from (
        select distinct tt.pool_label
        from public.club_tournament_teams tt
        where tt.club_id = p_club_id
          and tt.tournament_id = p_tournament_id
          and tt.pool_label is not null
      ) p
    ), '[]'::jsonb)
    into v_pool_standings;
  end if;

  if p_my_member_id is not null then
    select private.tournament_registration_json(r.id)
    into v_my_registration
    from public.club_tournament_registrations r
    where r.club_id = p_club_id
      and r.tournament_id = p_tournament_id
      and (r.member_id = p_my_member_id or r.partner_member_id = p_my_member_id)
      and r.status <> 'cancelled'
    order by
      case when r.status not in ('rejected', 'expired') then 0 else 1 end,
      r.updated_at desc,
      r.created_at desc
    limit 1;
  end if;

  -- Payment QR details are ONLY shown to club admins/managers or to the signed-in
  -- registrant actively in a payment/offer step.
  if p_include_admin
     or (
       p_my_member_id is not null
       and v_my_registration is not null
       and (v_my_registration ->> 'status') in ('pending_payment', 'offered')
       and coalesce((v_my_registration ->> 'fee_amount')::numeric, 0) > 0
     ) then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pm.id,
        'label', pm.label,
        'account_name', pm.account_name,
        'account_number', pm.account_number,
        'qr_path', pm.qr_path
      ) order by pm.position asc, pm.created_at asc)
      from public.club_payment_methods pm
      where pm.club_id = p_club_id and pm.is_active
    ), '[]'::jsonb)
    into v_payment_methods;
  end if;

  if p_include_admin then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', r.user_id,
        'full_name', coalesce(p.full_name, 'Staff'),
        'email', case when private.is_platform_superadmin() then '' else coalesce(p.email, '') end,
        'is_club_scorer', (cs.user_id is not null),
        'can_score', (cs.user_id is not null or ts.user_id is not null)
      ) order by lower(coalesce(p.full_name, '')), r.user_id)
      from public.club_staff_roles r
      left join public.profiles p on p.id = r.user_id
      left join public.club_leaderboard_scorers cs on cs.club_id = r.club_id and cs.user_id = r.user_id
      left join public.club_tournament_scorers ts
        on ts.club_id = r.club_id and ts.tournament_id = p_tournament_id and ts.user_id = r.user_id
      where r.club_id = p_club_id
        and r.role = 'staff'::public.user_role
        and r.is_active
    ), '[]'::jsonb)
    into v_scorers;

    select coalesce((
      select jsonb_agg(private.tournament_registration_json(r.id) order by
        case r.status
          when 'awaiting_confirmation' then 0
          when 'pending_payment' then 1
          when 'offered' then 2
          when 'pending_partner' then 3
          when 'waitlisted' then 4
          when 'confirmed' then 5
          when 'rejected' then 6
          when 'expired' then 7
          else 8
        end,
        r.waitlist_position asc nulls last,
        r.created_at asc
      )
      from public.club_tournament_registrations r
      where r.club_id = p_club_id and r.tournament_id = p_tournament_id
    ), '[]'::jsonb)
    into v_registrations;
  end if;

  return jsonb_build_object(
    'club', v_club,
    'event', v_event,
    'tournament', v_summary,
    'players', v_players,
    'entries', v_entries,
    'teams', v_teams,
    'matches', v_matches,
    'standings', v_standings,
    'team_standings', v_team_standings,
    'pool_standings', v_pool_standings,
    'scorers', v_scorers,
    'my_member_id', p_my_member_id,
    'my_registration', v_my_registration,
    'payment_methods', v_payment_methods,
    'registrations', v_registrations
  );
end;
$$;

-- Staff also receive registrations list on get_club_tournament for payment confirmation.
create or replace function public.get_club_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_is_admin boolean;
  v_is_staff boolean := false;
  v_member_id uuid := null;
  v_payload jsonb;
  v_registrations jsonb;
begin
  select club_id, is_admin_view into v_club, v_is_admin from private.require_tournament_viewer();
  if p_tournament_id is null then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if not private.is_platform_superadmin() then
    v_is_staff := (private.current_club_role(v_club) = 'staff'::public.user_role);
    select mem.id into v_member_id
    from public.members mem
    where mem.club_id = v_club and mem.user_id = auth.uid()
    limit 1;
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = p_tournament_id
      and r.club_id = v_club
      and (
        (r.status = 'pending_payment' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  ) then
    perform 1 from public.club_tournaments t where t.id = p_tournament_id and t.club_id = v_club for update skip locked;
    if found then
      perform private.sweep_tournament_registrations(p_tournament_id);
    end if;
  end if;

  v_payload := private.tournament_detail_payload(
    v_club,
    p_tournament_id,
    v_member_id,
    v_is_admin
  );
  if v_payload is null then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if v_is_staff and not v_is_admin then
    select coalesce((
      select jsonb_agg(private.tournament_registration_json(r.id) order by
        case r.status
          when 'awaiting_confirmation' then 0
          when 'pending_payment' then 1
          when 'offered' then 2
          when 'pending_partner' then 3
          when 'waitlisted' then 4
          when 'confirmed' then 5
          when 'rejected' then 6
          when 'expired' then 7
          else 8
        end,
        r.waitlist_position asc nulls last,
        r.created_at asc
      )
      from public.club_tournament_registrations r
      where r.club_id = v_club and r.tournament_id = p_tournament_id
    ), '[]'::jsonb)
    into v_registrations;
    v_payload := v_payload || jsonb_build_object('registrations', v_registrations);
  end if;

  return v_payload || jsonb_build_object(
    'can_score', private.can_score_tournament(v_club, p_tournament_id),
    'can_manage', v_is_admin
  );
end;
$$;

-- Filter unpublished tournaments from public reads & sweep expired holds/offers on public detail read.
create or replace function public.list_public_tournaments(
  p_status text default null,
  p_limit integer default 30
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if v_status is not null and v_status not in ('live', 'setup', 'completed') then
    raise exception 'Unknown tournament status' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(
      private.tournament_summary_json(t.id)
        || jsonb_build_object('club', jsonb_build_object('slug', t.slug, 'name', t.name, 'city', t.city))
      order by t.status_order, t.created_at desc, t.id desc
    )
    from (
      select tr.id, tr.created_at, c.slug, c.name, a.city,
             case tr.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournaments tr
      join public.clubs c on c.id = tr.club_id
      join public.club_accounts a on a.club_id = c.id
      where c.is_active
        and a.status = 'active'
        and tr.is_published
        and tr.status in ('live', 'setup', 'completed')
        and (v_status is null or tr.status = v_status)
      order by status_order, tr.created_at desc, tr.id desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

create or replace function public.list_public_club_tournaments(
  p_slug text,
  p_limit integer default 20
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null then
    return null;
  end if;

  return coalesce((
    select jsonb_agg(private.tournament_summary_json(t.id) order by
      case t.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end,
      t.created_at desc,
      t.id desc
    )
    from (
      select t.id, t.status, t.created_at
      from public.club_tournaments t
      where t.club_id = v_club_id
        and t.is_published
        and t.status <> 'cancelled'
      order by
        case t.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end,
        t.created_at desc,
        t.id desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

create or replace function private.published_event_counts(p_event_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'division_count', (
      select count(*)::integer from public.club_tournaments t
      where t.event_id = p_event_id and t.status <> 'cancelled' and t.is_published
    ),
    'total_players', (
      select count(*)::integer
      from public.club_tournament_entries en
      join public.club_tournaments t on t.id = en.tournament_id and t.club_id = en.club_id
      where t.event_id = p_event_id and t.status <> 'cancelled' and t.is_published
    )
  );
$$;

create or replace function public.list_public_tournament_events(
  p_status text default null,
  p_limit integer default 30
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if v_status is not null and v_status not in ('live', 'setup', 'completed') then
    raise exception 'Unknown event status' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || private.published_event_counts(ev.id)
        || jsonb_build_object(
          'club', jsonb_build_object('slug', ev.slug, 'name', ev.club_name, 'city', ev.city),
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
            where t.club_id = ev.club_id and t.event_id = ev.id and t.status <> 'cancelled' and t.is_published
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.club_id, e.scheduled_at, e.created_at,
             c.slug, c.name as club_name, a.city,
             case e.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournament_events e
      join public.clubs c on c.id = e.club_id
      join public.club_accounts a on a.club_id = c.id
      where c.is_active
        and a.status = 'active'
        and e.status in ('live', 'setup', 'completed')
        and (v_status is null or e.status = v_status)
        and exists (
          select 1 from public.club_tournaments t
          where t.club_id = e.club_id and t.event_id = e.id and t.status <> 'cancelled' and t.is_published
        )
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_public_tournament_event(
  p_slug text,
  p_event_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_payload jsonb;
  v_published_divisions jsonb;
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null or p_event_id is null then
    return null;
  end if;

  v_payload := private.event_detail_payload(v_club_id, p_event_id, false);
  if v_payload is null or (v_payload -> 'event' ->> 'status') = 'cancelled' then
    return null;
  end if;

  select coalesce(jsonb_agg(d.elem order by d.ord), '[]'::jsonb)
  into v_published_divisions
  from jsonb_array_elements(coalesce(v_payload -> 'divisions', '[]'::jsonb)) with ordinality as d(elem, ord)
  where coalesce((d.elem ->> 'is_published')::boolean, true) = true;

  if jsonb_array_length(v_published_divisions) = 0 then
    return null;
  end if;

  return v_payload || jsonb_build_object(
    'event', (v_payload -> 'event') || private.published_event_counts(p_event_id),
    'divisions', v_published_divisions,
    'can_manage', false
  );
end;
$$;

create or replace function public.get_public_tournament(
  p_slug text,
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_my_member_id uuid := null;
  v_payload jsonb;
  v_t_id uuid;
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null or p_tournament_id is null then
    return null;
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = p_tournament_id
      and r.club_id = v_club_id
      and (
        (r.status = 'pending_payment' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  ) then
    select t.id into v_t_id
    from public.club_tournaments t
    where t.id = p_tournament_id and t.club_id = v_club_id
    for update;
    if v_t_id is not null then
      perform private.sweep_tournament_registrations(v_t_id);
    end if;
  end if;

  if auth.uid() is not null and not private.is_platform_superadmin() then
    select m.id into v_my_member_id
    from public.members m
    where m.club_id = v_club_id and m.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.tournament_detail_payload(v_club_id, p_tournament_id, v_my_member_id, false);
  if v_payload is null
     or (v_payload -> 'tournament' ->> 'status') = 'cancelled'
     or coalesce((v_payload -> 'tournament' ->> 'is_published')::boolean, true) = false then
    return null;
  end if;
  if jsonb_typeof(v_payload -> 'event') = 'object' then
    v_payload := jsonb_set(v_payload, '{event}',
      (v_payload -> 'event') || private.published_event_counts((v_payload -> 'event' ->> 'id')::uuid));
  end if;
  return v_payload || jsonb_build_object('can_score', false, 'can_manage', false);
end;
$$;

create or replace function public.admin_update_tournament_share_settings(
  p_tournament_id uuid,
  p_is_published boolean default true,
  p_eligibility text default 'everyone',
  p_platform_fee_php numeric default 0,
  p_waitlist_offer_minutes integer default 120
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.share_settings_update',
    jsonb_build_object(
      'tournament_id', p_tournament_id,
      'is_published', coalesce(p_is_published, true),
      'eligibility', coalesce(p_eligibility, 'everyone'),
      'platform_fee_php', coalesce(p_platform_fee_php, 0),
      'waitlist_offer_minutes', coalesce(p_waitlist_offer_minutes, 120)
    )
  );
  v_eligibility text := lower(btrim(coalesce(p_eligibility, 'everyone')));
  v_plat numeric(10, 2) := coalesce(p_platform_fee_php, 0);
  v_offer_mins integer := coalesce(p_waitlist_offer_minutes, 120);
  v_member_id uuid := null;
  v_payload jsonb;
begin
  if v_eligibility not in ('everyone', 'members_only') then
    raise exception 'Choose who may join: everyone or members only' using errcode = '22023';
  end if;
  if v_plat < 0 or v_plat > 10000 then
    raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
  end if;
  if v_offer_mins < 15 or v_offer_mins > 1440 then
    raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
  end if;

  update public.club_tournaments
  set is_published = coalesce(p_is_published, true),
      eligibility = v_eligibility,
      platform_fee_php = v_plat,
      waitlist_offer_minutes = v_offer_mins
  where id = p_tournament_id and club_id = v_club;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if not private.is_platform_superadmin() then
    select m.id into v_member_id
    from public.members m
    where m.club_id = v_club and m.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.tournament_detail_payload(v_club, p_tournament_id, v_member_id, true);
  return v_payload || jsonb_build_object('can_score', true, 'can_manage', true);
end;
$$;

-- Keep exact 5-param signature; read optional share/eligibility/fee/offer fields from p_divisions.
create or replace function public.admin_create_tournament_event(
  p_title text,
  p_venue_id uuid default null,
  p_scheduled_at timestamptz default null,
  p_notes text default null,
  p_divisions jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_event_id uuid;
  v_div jsonb;
  v_ord integer := 0;
  v_div_label text;
  v_div_format text;
  v_div_team_size integer;
  v_div_team_mode text;
  v_div_match_format text;
  v_div_notes text;
  v_div_counts boolean;
  v_div_pools integer;
  v_div_quals integer;
  v_div_third boolean;
  v_div_swiss integer;
  v_div_kotc integer;
  v_reg_open boolean;
  v_reg_opens_at timestamptz;
  v_reg_closes_at timestamptz;
  v_max_entries integer;
  v_entry_fee numeric(10, 2);
  v_fee_mode text;
  v_waitlist_enabled boolean;
  v_allow_free_agents boolean;
  v_is_published boolean;
  v_eligibility text;
  v_platform_fee numeric(10, 2);
  v_offer_mins integer;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter an event title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 240 then
    raise exception 'Notes are limited to 240 characters' using errcode = '22023';
  end if;
  if p_venue_id is not null and not exists (
    select 1 from public.venues v where v.id = p_venue_id and v.club_id = v_club
  ) then
    raise exception 'Venue not found in this club' using errcode = 'P0002';
  end if;
  if jsonb_typeof(coalesce(p_divisions, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_divisions, '[]'::jsonb)) < 1
     or jsonb_array_length(coalesce(p_divisions, '[]'::jsonb)) > 20 then
    raise exception 'Add between 1 and 20 divisions to create an event' using errcode = '22023';
  end if;

  insert into public.club_tournament_events (
    club_id, venue_id, title, scheduled_at, notes, created_by
  )
  values (
    v_club, p_venue_id, v_title, p_scheduled_at, v_notes, auth.uid()
  )
  returning id into v_event_id;

  for v_div in select * from jsonb_array_elements(p_divisions) loop
    v_ord := v_ord + 1;
    v_div_label := private.tidy_name(coalesce(v_div ->> 'division_label', v_div ->> 'title', 'Division ' || v_ord));
    if v_div_label = '' or char_length(v_div_label) > 80 then
      raise exception 'Division name must be 1 to 80 characters' using errcode = '22023';
    end if;
    v_div_format := lower(btrim(coalesce(v_div ->> 'format', 'single_elimination')));
    if v_div_format not in (
      'single_elimination', 'double_elimination', 'round_robin',
      'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
    ) then
      raise exception 'Choose a valid division format' using errcode = '22023';
    end if;
    v_div_team_size := coalesce((v_div ->> 'team_size')::integer, 2);
    if v_div_team_size not in (1, 2) then
      raise exception 'Choose singles or doubles for each division' using errcode = '22023';
    end if;
    v_div_team_mode := lower(btrim(coalesce(v_div ->> 'team_mode', 'fixed')));
    if v_div_team_mode not in ('fixed', 'random_pairs') then
      raise exception 'Choose fixed teams or random pairs' using errcode = '22023';
    end if;
    v_div_match_format := lower(btrim(coalesce(v_div ->> 'match_format', 'single_game')));
    if v_div_match_format not in ('single_game', 'best_of_3') then
      raise exception 'Choose 1-game or Best-of-3 match scoring' using errcode = '22023';
    end if;
    v_div_counts := coalesce((v_div ->> 'counts_for_leaderboard')::boolean, true);
    v_div_pools := (v_div ->> 'pool_count')::integer;
    v_div_quals := (v_div ->> 'qualifiers_per_pool')::integer;
    v_div_third := coalesce((v_div ->> 'has_third_place')::boolean, false);
    v_div_swiss := (v_div ->> 'swiss_rounds')::integer;
    v_div_kotc := (v_div ->> 'kotc_win_streak_cap')::integer;
    v_div_notes := nullif(private.tidy_name(v_div ->> 'notes'), '');

    v_reg_open := coalesce((v_div ->> 'registration_open')::boolean, false);
    v_reg_opens_at := (v_div ->> 'registration_opens_at')::timestamptz;
    v_reg_closes_at := (v_div ->> 'registration_closes_at')::timestamptz;
    v_max_entries := (v_div ->> 'max_entries')::integer;
    v_fee_mode := lower(btrim(coalesce(v_div ->> 'fee_mode', 'free')));
    v_entry_fee := coalesce((v_div ->> 'entry_fee_php')::numeric(10, 2), 0);
    if v_fee_mode not in ('free', 'per_player', 'per_team') then
      raise exception 'Choose Free, Per player, or Per team entry fee' using errcode = '22023';
    end if;
    if v_fee_mode = 'free' then
      v_entry_fee := 0;
    elsif v_entry_fee <= 0 or v_entry_fee > 100000 then
      raise exception 'Entry fee must be between 1 and 100,000 PHP' using errcode = '22023';
    end if;
    if v_max_entries is not null and (v_max_entries < 2 or v_max_entries > 64) then
      raise exception 'Division cap must be between 2 and 64' using errcode = '22023';
    end if;
    v_waitlist_enabled := coalesce((v_div ->> 'waitlist_enabled')::boolean, true);
    v_allow_free_agents := coalesce((v_div ->> 'allow_free_agents')::boolean, true);
    v_is_published := coalesce((v_div ->> 'is_published')::boolean, true);
    v_eligibility := lower(btrim(coalesce(v_div ->> 'eligibility', 'everyone')));
    if v_eligibility not in ('everyone', 'members_only') then
      raise exception 'Choose who may join: everyone or members only' using errcode = '22023';
    end if;
    v_platform_fee := coalesce((v_div ->> 'platform_fee_php')::numeric(10, 2), 0);
    if v_platform_fee < 0 or v_platform_fee > 10000 then
      raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
    end if;
    v_offer_mins := coalesce((v_div ->> 'waitlist_offer_minutes')::integer, 120);
    if v_offer_mins < 15 or v_offer_mins > 1440 then
      raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
    end if;

    insert into public.club_tournaments (
      club_id, event_id, division_label, division_order, venue_id,
      title, format, team_size, team_mode, match_format,
      pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
      registration_open, registration_opens_at, registration_closes_at,
      max_entries, entry_fee_php, fee_mode, waitlist_enabled, allow_free_agents,
      is_published, eligibility, platform_fee_php, waitlist_offer_minutes,
      counts_for_leaderboard, scheduled_at, notes, created_by
    )
    values (
      v_club, v_event_id, v_div_label, v_ord, p_venue_id,
      left(v_title || ' — ' || v_div_label, 120),
      v_div_format, v_div_team_size::smallint, v_div_team_mode, v_div_match_format,
      v_div_pools::smallint, v_div_quals::smallint, v_div_third, v_div_swiss::smallint, v_div_kotc::smallint,
      v_reg_open, v_reg_opens_at, v_reg_closes_at,
      v_max_entries, v_entry_fee, v_fee_mode, v_waitlist_enabled, v_allow_free_agents,
      v_is_published, v_eligibility, v_platform_fee, v_offer_mins,
      v_div_counts, p_scheduled_at, coalesce(v_div_notes, v_notes), auth.uid()
    );
  end loop;

  perform private.tournament_platform_audit(
    'tournament.event_create',
    v_club,
    jsonb_build_object('event_id', v_event_id, 'title', v_title, 'divisions', v_ord)
  );

  return public.get_club_tournament_event(v_event_id);
end;
$$;

create or replace function public.member_register_for_tournament(
  p_tournament_id uuid,
  p_mode text default 'solo',
  p_partner_member_code text default null,
  p_team_name text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_mode text := lower(btrim(coalesce(p_mode, 'solo')));
  v_team_name text := nullif(private.tidy_name(p_team_name), '');
  v_partner_code text := nullif(upper(btrim(coalesce(p_partner_member_code, ''))), '');
  v_t public.club_tournaments;
  v_member_id uuid;
  v_partner_id uuid := null;
  v_invited_id uuid := null;
  v_is_team_slot boolean;
  v_occupied integer;
  v_is_full boolean;
  v_base_fee numeric(10, 2);
  v_plat_fee numeric(10, 2);
  v_fee numeric(10, 2);
  v_status text;
  v_invite text := null;
  v_hold_exp timestamptz := null;
  v_waitlist_pos integer := null;
  v_reg_id uuid;
begin
  if v_user is null then
    raise exception 'Please sign in to register' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club tournaments' using errcode = '42501';
  end if;
  if v_mode not in ('solo', 'create_invite', 'partner_code', 'free_agent') then
    raise exception 'Choose a valid registration mode' using errcode = '22023';
  end if;
  if v_team_name is not null and char_length(v_team_name) > 80 then
    raise exception 'Team name is limited to 80 characters' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id
  for update;

  if not found or v_t.status = 'cancelled' or not v_t.is_published then
    raise exception 'Division not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Registration is closed because play has already started' using errcode = '22023';
  end if;
  if not v_t.registration_open then
    raise exception 'Online registration is not open for this division' using errcode = '22023';
  end if;
  if v_t.registration_opens_at is not null and now() < v_t.registration_opens_at then
    raise exception 'Registration has not opened yet' using errcode = '22023';
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Registration deadline has passed' using errcode = '22023';
  end if;

  v_member_id := private.require_event_eligibility(v_t.club_id, v_user, v_t.eligibility);
  perform private.sweep_tournament_registrations(v_t.id);

  v_is_team_slot := private.registration_is_team_slot(v_t);

  if v_is_team_slot then
    if v_mode = 'solo' then
      raise exception 'This doubles division requires a partner invite, member code, or free-agent entry' using errcode = '22023';
    end if;
    if v_mode = 'free_agent' and not v_t.allow_free_agents then
      raise exception 'Free-agent partner matching is turned off for this division' using errcode = '22023';
    end if;
  elsif v_mode <> 'solo' then
    raise exception 'Partner registration is only available for fixed doubles divisions' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = v_t.id
      and (r.member_id = v_member_id or r.partner_member_id = v_member_id)
      and r.status not in ('rejected', 'expired', 'cancelled')
  ) or exists (
    select 1 from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_member_id
  ) then
    raise exception 'You are already registered in this division' using errcode = '23505';
  end if;

  if v_mode = 'partner_code' then
    if v_partner_code is null then
      raise exception 'Enter your partner member code' using errcode = '22023';
    end if;
    select m.id into v_partner_id
    from public.members m
    where m.club_id = v_t.club_id
      and upper(m.member_code) = v_partner_code
      and m.status <> 'suspended'::public.member_status
    limit 1;

    if v_partner_id is null then
      raise exception 'No active club member found with that member code' using errcode = 'P0002';
    end if;
    if v_partner_id = v_member_id then
      raise exception 'Choose another player as your doubles partner' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.club_tournament_registrations r
      where r.tournament_id = v_t.id
        and (r.member_id = v_partner_id or r.partner_member_id = v_partner_id)
        and r.status not in ('rejected', 'expired', 'cancelled')
    ) or exists (
      select 1 from public.club_tournament_entries e
      where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_partner_id
    ) then
      raise exception 'Your partner is already registered in this division' using errcode = '23505';
    end if;
    v_invited_id := v_partner_id;
    v_partner_id := null;
  end if;

  v_occupied := private.tournament_occupied_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_occupied >= v_t.max_entries;
  v_plat_fee := coalesce(v_t.platform_fee_php, 0);

  if v_mode in ('create_invite', 'free_agent', 'partner_code') then
    if v_is_full and not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_status := 'pending_partner';
    v_base_fee := private.compute_registration_fee(v_t, true);
    v_fee := v_base_fee + v_plat_fee;
    if v_mode in ('create_invite', 'partner_code') then
      v_invite := 'TM-' || upper(substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 10));
    end if;
  else
    v_base_fee := private.compute_registration_fee(v_t, v_partner_id is not null);
    v_fee := v_base_fee + v_plat_fee;
    if v_is_full then
      if not v_t.waitlist_enabled then
        raise exception 'This division is full' using errcode = '22023';
      end if;
      v_status := 'waitlisted';
      v_fee := 0;
      v_plat_fee := 0;
      v_waitlist_pos := private.next_waitlist_position(v_t.id);
    elsif v_fee > 0 then
      v_status := 'pending_payment';
      v_hold_exp := now() + interval '15 minutes';
    else
      v_status := 'confirmed';
      v_plat_fee := 0;
    end if;
  end if;

  insert into public.club_tournament_registrations (
    club_id, tournament_id, member_id, partner_member_id, invited_member_id, team_name,
    is_free_agent, invite_code, status, fee_amount, platform_fee_php,
    hold_expires_at, confirmed_at, waitlist_position
  )
  values (
    v_t.club_id, v_t.id, v_member_id, v_partner_id, v_invited_id, v_team_name,
    (v_mode = 'free_agent'), v_invite, v_status, v_fee, v_plat_fee,
    v_hold_exp, case when v_status = 'confirmed' then now() else null end, v_waitlist_pos
  )
  returning id into v_reg_id;

  if v_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_reg_id);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg_id),
    'tournament', private.tournament_summary_json(v_t.id)
  );
end;
$$;

create or replace function public.member_join_tournament_invite(
  p_invite_code text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_invite_code, '')));
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_partner_id uuid;
  v_occupied integer;
  v_is_full boolean;
  v_base_fee numeric(10, 2);
  v_plat_fee numeric(10, 2);
  v_fee numeric(10, 2);
  v_next_status text;
  v_hold_exp timestamptz := null;
  v_waitlist_pos integer := null;
begin
  if v_user is null then
    raise exception 'Please sign in to join this team' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club tournaments' using errcode = '42501';
  end if;
  if v_code = '' then
    raise exception 'Enter a team invite code' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.invite_code = v_code and r.status = 'pending_partner'
  for update;

  if not found then
    raise exception 'Invite code is invalid or already used' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  if not found or v_t.status <> 'setup' or not v_t.registration_open or not v_t.is_published then
    raise exception 'Registration for this division is no longer open' using errcode = '22023';
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Registration deadline has passed' using errcode = '22023';
  end if;

  v_partner_id := private.require_event_eligibility(v_t.club_id, v_user, v_t.eligibility);
  perform private.sweep_tournament_registrations(v_t.id);

  if v_partner_id = v_reg.member_id then
    raise exception 'You cannot join your own team invite' using errcode = '22023';
  end if;
  if v_reg.invited_member_id is not null and v_reg.invited_member_id <> v_partner_id then
    raise exception 'Invite code is invalid or already used' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = v_t.id
      and (r.member_id = v_partner_id or r.partner_member_id = v_partner_id)
      and r.status not in ('rejected', 'expired', 'cancelled')
  ) or exists (
    select 1 from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_partner_id
  ) then
    raise exception 'You are already registered in this division' using errcode = '23505';
  end if;

  v_occupied := private.tournament_occupied_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_occupied >= v_t.max_entries;
  v_base_fee := private.compute_registration_fee(v_t, true);
  v_plat_fee := coalesce(v_t.platform_fee_php, 0);
  v_fee := v_base_fee + v_plat_fee;

  if v_is_full then
    if not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_next_status := 'waitlisted';
    v_fee := 0;
    v_plat_fee := 0;
    v_waitlist_pos := private.next_waitlist_position(v_t.id);
  elsif v_fee > 0 then
    v_next_status := 'pending_payment';
    v_hold_exp := now() + interval '15 minutes';
  else
    v_next_status := 'confirmed';
    v_plat_fee := 0;
  end if;

  update public.club_tournament_registrations
  set partner_member_id = v_partner_id,
      is_free_agent = false,
      invite_code = null,
      status = v_next_status,
      fee_amount = v_fee,
      platform_fee_php = v_plat_fee,
      hold_expires_at = v_hold_exp,
      confirmed_at = case when v_next_status = 'confirmed' then now() else null end,
      waitlist_position = v_waitlist_pos,
      updated_at = now()
  where id = v_reg.id;

  if v_next_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_reg.id);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg.id),
    'tournament', private.tournament_summary_json(v_t.id)
  );
end;
$$;

create or replace function public.member_claim_tournament_offer(
  p_registration_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_caller_member_id uuid;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player' using errcode = '42501';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  if v_t.id is null or v_t.status <> 'setup' then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  select m.id into v_caller_member_id
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member_id is null
     or (v_caller_member_id <> v_reg.member_id and v_caller_member_id is distinct from v_reg.partner_member_id) then
    raise exception 'Only the registered player or partner can claim this offer' using errcode = '42501';
  end if;

  perform private.sweep_tournament_registrations(v_t.id);

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id
  for update;

  if v_reg.id is null or v_reg.status <> 'offered' then
    raise exception 'Your offer is no longer available or has expired' using errcode = '55000';
  end if;

  if v_reg.fee_amount = 0 then
    update public.club_tournament_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        offer_expires_at = null,
        hold_expires_at = null,
        updated_at = now()
    where id = v_reg.id;
    perform private.materialize_confirmed_registration(v_reg.id);
  else
    update public.club_tournament_registrations
    set status = 'pending_payment',
        offer_expires_at = null,
        hold_expires_at = now() + interval '15 minutes',
        updated_at = now()
    where id = v_reg.id;
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg.id),
    'tournament', private.tournament_summary_json(v_t.id)
  );
end;
$$;

create or replace function public.member_submit_tournament_payment(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_ref text := private.tidy_name(p_payment_reference);
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_caller_member_id uuid;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;
  if char_length(v_ref) < 2 or char_length(v_ref) > 80 then
    raise exception 'Enter the payment reference number from your payment app (2 to 80 characters)' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id
  for update;

  select m.id into v_caller_member_id
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member_id is null or (v_caller_member_id <> v_reg.member_id and v_caller_member_id is distinct from v_reg.partner_member_id) then
    raise exception 'Only the registered player or partner can submit payment' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.members m
    where m.id = v_caller_member_id and m.club_id = v_reg.club_id and m.status = 'suspended'::public.member_status
  ) then
    raise exception 'Your account at this club is on hold. Ask the desk.' using errcode = '42501';
  end if;
  if v_t.id is null or v_t.status <> 'setup' then
    raise exception 'Payments cannot be submitted after the division starts' using errcode = '22023';
  end if;
  if v_reg.status = 'awaiting_confirmation' then
    raise exception 'You already sent a payment reference for this registration' using errcode = '55000';
  end if;
  if v_reg.status <> 'pending_payment' then
    raise exception 'This registration is not awaiting payment' using errcode = '22023';
  end if;
  if v_reg.hold_expires_at is not null and v_reg.hold_expires_at <= now() then
    perform private.sweep_tournament_registrations(v_t.id);
    raise exception 'Your 15 minutes to pay ran out, so your place was released.' using errcode = '55000';
  end if;
  if p_payment_method_id is not null and not exists (
    select 1 from public.club_payment_methods pm
    where pm.id = p_payment_method_id and pm.club_id = v_reg.club_id and pm.is_active
  ) then
    raise exception 'Selected payment method is not available for this club' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.club_tournament_registrations r
    where r.club_id = v_reg.club_id and r.id <> v_reg.id
      and upper(r.payment_reference) = upper(v_ref)
      and r.status in ('awaiting_confirmation', 'confirmed')
  ) then
    raise exception 'That payment reference was already used. Check the number from your payment app.' using errcode = '23505';
  end if;

  update public.club_tournament_registrations
  set status = 'awaiting_confirmation',
      payment_method_id = p_payment_method_id,
      payment_reference = v_ref,
      payment_submitted_at = now(),
      confirm_by = case
        when v_t.scheduled_at is not null and v_t.scheduled_at > now()
          then least(now() + interval '72 hours', v_t.scheduled_at)
        else now() + interval '72 hours'
      end,
      hold_expires_at = null,
      updated_at = now()
  where id = v_reg.id;

  return private.tournament_registration_json(v_reg.id);
end;
$$;

create or replace function public.member_withdraw_tournament_registration(
  p_registration_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_caller_member_id uuid;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Sign in to withdraw your registration' using errcode = '42501';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id
  for update;

  select m.id into v_caller_member_id
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member_id is null or (v_caller_member_id <> v_reg.member_id and v_caller_member_id is distinct from v_reg.partner_member_id) then
    raise exception 'Only the registered player or partner can withdraw' using errcode = '42501';
  end if;
  if v_t.id is null or v_t.status <> 'setup' then
    raise exception 'Cannot withdraw after the tournament has started' using errcode = '22023';
  end if;
  if v_reg.status = 'awaiting_confirmation' then
    raise exception 'Your payment was already sent and is waiting for club staff to confirm. Ask the desk if you need help.' using errcode = '55000';
  end if;
  if v_reg.status in ('cancelled', 'rejected', 'expired') then
    raise exception 'Registration is already closed' using errcode = '22023';
  end if;

  if v_reg.status = 'confirmed' then
    perform private.dematerialize_registration(v_reg);
  end if;

  update public.club_tournament_registrations
  set status = 'cancelled',
      waitlist_position = null,
      hold_expires_at = null,
      offer_expires_at = null,
      invite_code = null,
      updated_at = now()
  where id = v_reg.id;

  perform private.sweep_tournament_registrations(v_t.id);

  return private.tournament_registration_json(v_reg.id);
end;
$$;

create or replace function public.staff_decide_tournament_registration(
  p_registration_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_reg public.club_tournament_registrations;
  v_was_waitlisted boolean;
  v_t public.club_tournaments;
  v_confirmed integer;
  v_occupied integer;
  v_base_fee numeric(10, 2);
  v_plat_fee numeric(10, 2);
  v_total_fee numeric(10, 2);
  v_tx_id uuid := null;
  v_detail jsonb;
  v_registrations jsonb;
begin
  select club_id, role into v_club, v_role from private.require_tournament_staff_or_admin();
  if v_decision not in ('confirm', 'promote', 'reject') then
    raise exception 'Choose confirm, promote, or reject' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'Reason is limited to 200 characters' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id and r.club_id = v_club;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.members m
    where m.club_id = v_club and m.user_id = auth.uid()
      and m.id in (v_reg.member_id, v_reg.partner_member_id)
  ) then
    raise exception 'Another staff member or an admin must decide your own registration' using errcode = '42501';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_club
  for update;

  if not found or v_t.status <> 'setup' then
    raise exception 'Registrations can only be updated before the tournament starts' using errcode = '22023';
  end if;
  if v_role = 'staff'::public.user_role
     and v_t.venue_id is not null
     and private.can_operate_venue(v_club, v_t.venue_id) is not true then
    raise exception 'Only staff assigned to this location can decide payments' using errcode = '42501';
  end if;

  -- Re-read under the division lock, then remember it: the sweep below may itself give a free place
  -- to this waitlisted entry, and that is what staff asked for, not an error.
  select r.status = 'waitlisted' into v_was_waitlisted
  from public.club_tournament_registrations r
  where r.id = p_registration_id and r.club_id = v_club
  for update;

  perform private.sweep_tournament_registrations(v_t.id);

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id and r.club_id = v_club
  for update;

  if v_was_waitlisted and v_reg.status = 'confirmed' and v_decision in ('confirm', 'promote') then
    null;
  elsif v_decision = 'confirm' then
    if v_reg.status not in ('awaiting_confirmation', 'pending_payment', 'waitlisted')
       and not (v_was_waitlisted and v_reg.status = 'offered') then
      raise exception 'This registration cannot be confirmed in its current state' using errcode = '22023';
    end if;
    if v_reg.status in ('waitlisted', 'offered') then
      v_occupied := private.tournament_occupied_slot_count(v_t)
        - case when v_reg.status = 'offered' then 1 else 0 end;
      if v_t.max_entries is not null and v_occupied >= v_t.max_entries then
        raise exception 'Division is already at capacity' using errcode = '22023';
      end if;
      v_base_fee := private.compute_registration_fee(v_t, v_reg.partner_member_id is not null);
      v_plat_fee := coalesce(v_t.platform_fee_php, 0);
      v_total_fee := v_base_fee + v_plat_fee;
      if v_total_fee = 0 then
        v_plat_fee := 0;
      end if;
      v_reg.fee_amount := v_total_fee;
      v_reg.platform_fee_php := v_plat_fee;
    else
      v_confirmed := private.tournament_confirmed_slot_count(v_t);
      if v_t.max_entries is not null and v_confirmed >= v_t.max_entries then
        raise exception 'Division is already at capacity' using errcode = '22023';
      end if;
    end if;

    v_tx_id := v_reg.transaction_id;
    if v_reg.fee_amount > 0 and v_tx_id is null then
      insert into public.transactions (
        club_id, venue_id, member_id, amount, service_fee,
        type, description, created_by, verification_status
      )
      values (
        v_club,
        v_t.venue_id,
        v_reg.member_id,
        v_reg.fee_amount,
        coalesce(v_reg.platform_fee_php, 0),
        'other'::public.tx_type,
        left(v_t.title || ' entry fee' || coalesce(' · Ref ' || v_reg.payment_reference, ''), 200),
        auth.uid(),
        'unverified'
      )
      returning id into v_tx_id;
    end if;

    update public.club_tournament_registrations
    set status = 'confirmed',
        fee_amount = v_reg.fee_amount,
        platform_fee_php = coalesce(v_reg.platform_fee_php, 0),
        confirmed_at = now(),
        confirmed_by = auth.uid(),
        transaction_id = v_tx_id,
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        decision_reason = null,
        updated_at = now()
    where id = v_reg.id;

    perform private.materialize_confirmed_registration(v_reg.id);

    perform private.notify_member(
      v_club, v_t.venue_id, v_reg.member_id,
      'Tournament entry confirmed',
      'Your entry for ' || v_t.title || ' is confirmed!'
    );
    perform private.notify_member(
      v_club, v_t.venue_id, v_reg.partner_member_id,
      'Tournament entry confirmed',
      'Your team entry for ' || v_t.title || ' is confirmed!'
    );

  elsif v_decision = 'promote' then
    if v_reg.status not in ('waitlisted', 'offered') then
      raise exception 'Only waitlisted or offered registrations can be promoted' using errcode = '22023';
    end if;
    v_occupied := private.tournament_occupied_slot_count(v_t)
      - case when v_reg.status = 'offered' then 1 else 0 end;
    if v_t.max_entries is not null and v_occupied >= v_t.max_entries then
      raise exception 'Division is still at capacity' using errcode = '22023';
    end if;

    v_base_fee := private.compute_registration_fee(v_t, v_reg.partner_member_id is not null);
    v_plat_fee := coalesce(v_t.platform_fee_php, 0);
    v_total_fee := v_base_fee + v_plat_fee;

    if v_total_fee > 0 then
      update public.club_tournament_registrations
      set status = 'pending_payment',
          fee_amount = v_total_fee,
          platform_fee_php = v_plat_fee,
          hold_expires_at = now() + interval '15 minutes',
          offer_expires_at = null,
          waitlist_position = null,
          updated_at = now()
      where id = v_reg.id;
    else
      update public.club_tournament_registrations
      set status = 'confirmed',
          fee_amount = 0,
          platform_fee_php = 0,
          confirmed_at = now(),
          confirmed_by = auth.uid(),
          offer_expires_at = null,
          waitlist_position = null,
          updated_at = now()
      where id = v_reg.id;
      perform private.materialize_confirmed_registration(v_reg.id);
    end if;

  else
    if v_reg.status in ('rejected', 'cancelled', 'expired') then
      raise exception 'Registration is already closed' using errcode = '22023';
    end if;
    if v_reg.status = 'confirmed' then
      perform private.dematerialize_registration(v_reg);
    end if;

    update public.club_tournament_registrations
    set status = 'rejected',
        decision_reason = v_reason,
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        invite_code = null,
        updated_at = now()
    where id = v_reg.id;

    perform private.notify_member(
      v_club, v_t.venue_id, v_reg.member_id,
      'Tournament payment not confirmed',
      'Your entry for ' || v_t.title || ' was declined' || coalesce(': ' || v_reason, '.')
    );
    perform private.notify_member(
      v_club, v_t.venue_id, v_reg.partner_member_id,
      'Tournament payment not confirmed',
      'Your team entry for ' || v_t.title || ' was declined' || coalesce(': ' || v_reason, '.')
    );

    perform private.sweep_tournament_registrations(v_t.id);
  end if;

  perform private.tournament_platform_audit(
    'tournament.registration_decide',
    v_club,
    jsonb_build_object('tournament_id', v_t.id, 'registration_id', v_reg.id, 'decision', v_decision)
  );

  v_detail := private.tournament_detail_payload(v_club, v_t.id, null, (v_role = 'admin'::public.user_role))
    || jsonb_build_object(
      'can_score', private.can_score_tournament(v_club, v_t.id),
      'can_manage', (v_role = 'admin'::public.user_role)
    );

  if v_role = 'staff'::public.user_role then
    select coalesce((
      select jsonb_agg(private.tournament_registration_json(r.id) order by
        case r.status
          when 'awaiting_confirmation' then 0
          when 'pending_payment' then 1
          when 'offered' then 2
          when 'pending_partner' then 3
          when 'waitlisted' then 4
          when 'confirmed' then 5
          when 'rejected' then 6
          when 'expired' then 7
          else 8
        end,
        r.waitlist_position asc nulls last,
        r.created_at asc
      )
      from public.club_tournament_registrations r
      where r.club_id = v_club and r.tournament_id = v_t.id
    ), '[]'::jsonb)
    into v_registrations;
    v_detail := v_detail || jsonb_build_object('registrations', v_registrations);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg.id),
    'detail', v_detail
  );
end;
$$;

create or replace function public.staff_pair_tournament_free_agents(
  p_tournament_id uuid,
  p_reg_1_id uuid,
  p_reg_2_id uuid,
  p_team_name text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
  v_t public.club_tournaments;
  v_r1 public.club_tournament_registrations;
  v_r2 public.club_tournament_registrations;
  v_team_name text := nullif(private.tidy_name(p_team_name), '');
  v_occupied integer;
  v_is_full boolean;
  v_base_fee numeric(10, 2);
  v_plat_fee numeric(10, 2);
  v_fee numeric(10, 2);
  v_next_status text;
  v_hold_exp timestamptz := null;
  v_waitlist_pos integer := null;
  v_detail jsonb;
  v_registrations jsonb;
begin
  select club_id, role into v_club, v_role from private.require_tournament_staff_or_admin();

  if p_reg_1_id is null or p_reg_2_id is null or p_reg_1_id = p_reg_2_id then
    raise exception 'Select two distinct free-agent registrations to pair' using errcode = '22023';
  end if;
  if v_team_name is not null and char_length(v_team_name) > 80 then
    raise exception 'Team name is limited to 80 characters' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' or v_t.team_size <> 2 then
    raise exception 'Free agents can only be paired in a doubles division during setup' using errcode = '22023';
  end if;

  perform private.sweep_tournament_registrations(v_t.id);

  select * into v_r1
  from public.club_tournament_registrations r
  where r.id = p_reg_1_id and r.club_id = v_club and r.tournament_id = v_t.id
  for update;

  select * into v_r2
  from public.club_tournament_registrations r
  where r.id = p_reg_2_id and r.club_id = v_club and r.tournament_id = v_t.id
  for update;

  if v_r1.id is null or v_r2.id is null then
    raise exception 'Both free-agent registrations must belong to this division' using errcode = 'P0002';
  end if;
  if not (v_r1.is_free_agent and v_r2.is_free_agent and v_r1.status = 'pending_partner' and v_r2.status = 'pending_partner') then
    raise exception 'Both registrations must be waiting free agents' using errcode = '22023';
  end if;
  if v_r1.partner_member_id is not null or v_r2.partner_member_id is not null or v_r1.member_id = v_r2.member_id then
    raise exception 'Selected registrations cannot be paired together' using errcode = '22023';
  end if;

  v_occupied := private.tournament_occupied_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_occupied >= v_t.max_entries;
  v_base_fee := private.compute_registration_fee(v_t, true);
  v_plat_fee := coalesce(v_t.platform_fee_php, 0);
  v_fee := v_base_fee + v_plat_fee;

  if v_is_full then
    if not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_next_status := 'waitlisted';
    v_fee := 0;
    v_plat_fee := 0;
    v_waitlist_pos := private.next_waitlist_position(v_t.id);
  elsif v_fee > 0 then
    v_next_status := 'pending_payment';
    v_hold_exp := now() + interval '15 minutes';
  else
    v_next_status := 'confirmed';
    v_plat_fee := 0;
  end if;

  update public.club_tournament_registrations
  set status = 'cancelled',
      is_free_agent = false,
      decision_reason = 'Paired with partner',
      updated_at = now()
  where id = v_r2.id;

  update public.club_tournament_registrations
  set partner_member_id = v_r2.member_id,
      is_free_agent = false,
      invite_code = null,
      team_name = coalesce(v_team_name, v_r1.team_name),
      status = v_next_status,
      fee_amount = v_fee,
      platform_fee_php = v_plat_fee,
      hold_expires_at = v_hold_exp,
      confirmed_at = case when v_next_status = 'confirmed' then now() else null end,
      waitlist_position = v_waitlist_pos,
      updated_at = now()
  where id = v_r1.id;

  if v_next_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_r1.id);
  end if;

  perform private.tournament_platform_audit(
    'tournament.free_agents_pair',
    v_club,
    jsonb_build_object('tournament_id', v_t.id, 'registration_id', v_r1.id)
  );

  v_detail := private.tournament_detail_payload(v_club, v_t.id, null, (v_role = 'admin'::public.user_role))
    || jsonb_build_object(
      'can_score', private.can_score_tournament(v_club, v_t.id),
      'can_manage', (v_role = 'admin'::public.user_role)
    );

  if v_role = 'staff'::public.user_role then
    select coalesce((
      select jsonb_agg(private.tournament_registration_json(r.id) order by
        case r.status
          when 'awaiting_confirmation' then 0
          when 'pending_payment' then 1
          when 'offered' then 2
          when 'pending_partner' then 3
          when 'waitlisted' then 4
          when 'confirmed' then 5
          when 'rejected' then 6
          when 'expired' then 7
          else 8
        end,
        r.waitlist_position asc nulls last,
        r.created_at asc
      )
      from public.club_tournament_registrations r
      where r.club_id = v_club and r.tournament_id = v_t.id
    ), '[]'::jsonb)
    into v_registrations;
    v_detail := v_detail || jsonb_build_object('registrations', v_registrations);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_r1.id),
    'detail', v_detail
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Ownership & execute grants
-- ---------------------------------------------------------------------------

alter function private.notify_member(uuid, uuid, uuid, text, text) owner to postgres;
alter function private.require_event_eligibility(uuid, uuid, text) owner to postgres;
alter function private.open_play_confirmed_count(uuid) owner to postgres;
alter function private.open_play_occupied_count(uuid) owner to postgres;
alter function private.next_open_play_waitlist_position(uuid) owner to postgres;
alter function private.renumber_open_play_waitlist(uuid) owner to postgres;
alter function private.sweep_open_play_registrations(uuid) owner to postgres;
alter function private.open_play_registration_json(uuid) owner to postgres;
alter function private.open_play_staff_registration_json(uuid) owner to postgres;
alter function private.open_play_public_payload(uuid, uuid, uuid) owner to postgres;
alter function private.tournament_occupied_slot_count(public.club_tournaments) owner to postgres;
alter function private.published_event_counts(uuid) owner to postgres;
alter function private.renumber_tournament_waitlist(uuid) owner to postgres;
alter function private.sweep_tournament_registrations(uuid) owner to postgres;
alter function private.tournament_registration_json(uuid) owner to postgres;
alter function private.tournament_summary_json(uuid) owner to postgres;
alter function private.tournament_detail_payload(uuid, uuid, uuid, boolean) owner to postgres;

revoke all on function private.notify_member(uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function private.require_event_eligibility(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.open_play_confirmed_count(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_occupied_count(uuid) from public, anon, authenticated, service_role;
revoke all on function private.next_open_play_waitlist_position(uuid) from public, anon, authenticated, service_role;
revoke all on function private.renumber_open_play_waitlist(uuid) from public, anon, authenticated, service_role;
revoke all on function private.sweep_open_play_registrations(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_staff_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_payload(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_occupied_slot_count(public.club_tournaments) from public, anon, authenticated, service_role;
revoke all on function private.published_event_counts(uuid) from public, anon, authenticated, service_role;
revoke all on function private.renumber_tournament_waitlist(uuid) from public, anon, authenticated, service_role;
revoke all on function private.sweep_tournament_registrations(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_detail_payload(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- Public & authenticated RPCs
alter function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) owner to postgres;
alter function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer) owner to postgres;
alter function public.club_manage_open_plays(uuid, boolean, uuid) owner to postgres;
alter function public.get_public_open_play(text, uuid) owner to postgres;
alter function public.list_member_open_plays(uuid) owner to postgres;
alter function public.member_join_open_play(uuid) owner to postgres;
alter function public.member_claim_open_play_offer(uuid) owner to postgres;
alter function public.member_submit_open_play_payment(uuid, text, uuid) owner to postgres;
alter function public.member_leave_open_play(uuid) owner to postgres;
alter function public.staff_decide_open_play_registration(uuid, text, text) owner to postgres;
alter function public.staff_list_pending_event_payments(uuid) owner to postgres;
alter function public.get_club_tournament(uuid) owner to postgres;
alter function public.list_public_tournaments(text, integer) owner to postgres;
alter function public.list_public_club_tournaments(text, integer) owner to postgres;
alter function public.list_public_tournament_events(text, integer) owner to postgres;
alter function public.get_public_tournament_event(text, uuid) owner to postgres;
alter function public.get_public_tournament(text, uuid) owner to postgres;
alter function public.admin_update_tournament_share_settings(uuid, boolean, text, numeric, integer) owner to postgres;
alter function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) owner to postgres;
alter function public.member_register_for_tournament(uuid, text, text, text) owner to postgres;
alter function public.member_join_tournament_invite(text) owner to postgres;
alter function public.member_claim_tournament_offer(uuid) owner to postgres;
alter function public.member_submit_tournament_payment(uuid, text, uuid) owner to postgres;
alter function public.member_withdraw_tournament_registration(uuid) owner to postgres;
alter function public.staff_decide_tournament_registration(uuid, text, text) owner to postgres;
alter function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) owner to postgres;

revoke all on function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) from public, anon, service_role;
grant execute on function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) to authenticated;

revoke all on function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer) from public, anon, service_role;
grant execute on function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer) to authenticated;

revoke all on function public.club_manage_open_plays(uuid, boolean, uuid) from public, anon, service_role;
grant execute on function public.club_manage_open_plays(uuid, boolean, uuid) to authenticated;

revoke all on function public.get_public_open_play(text, uuid) from public, service_role;
grant execute on function public.get_public_open_play(text, uuid) to anon, authenticated;

revoke all on function public.list_member_open_plays(uuid) from public, anon, service_role;
grant execute on function public.list_member_open_plays(uuid) to authenticated;

revoke all on function public.member_join_open_play(uuid) from public, anon, service_role;
grant execute on function public.member_join_open_play(uuid) to authenticated;

revoke all on function public.member_claim_open_play_offer(uuid) from public, anon, service_role;
grant execute on function public.member_claim_open_play_offer(uuid) to authenticated;

revoke all on function public.member_submit_open_play_payment(uuid, text, uuid) from public, anon, service_role;
grant execute on function public.member_submit_open_play_payment(uuid, text, uuid) to authenticated;

revoke all on function public.member_leave_open_play(uuid) from public, anon, service_role;
grant execute on function public.member_leave_open_play(uuid) to authenticated;

revoke all on function public.staff_decide_open_play_registration(uuid, text, text) from public, anon, service_role;
grant execute on function public.staff_decide_open_play_registration(uuid, text, text) to authenticated;

revoke all on function public.staff_list_pending_event_payments(uuid) from public, anon, service_role;
grant execute on function public.staff_list_pending_event_payments(uuid) to authenticated;

revoke all on function public.get_club_tournament(uuid) from public, anon, service_role;
grant execute on function public.get_club_tournament(uuid) to authenticated;

revoke all on function public.list_public_tournaments(text, integer) from public, service_role;
grant execute on function public.list_public_tournaments(text, integer) to anon, authenticated;

revoke all on function public.list_public_club_tournaments(text, integer) from public, service_role;
grant execute on function public.list_public_club_tournaments(text, integer) to anon, authenticated;

revoke all on function public.list_public_tournament_events(text, integer) from public, service_role;
grant execute on function public.list_public_tournament_events(text, integer) to anon, authenticated;

revoke all on function public.get_public_tournament_event(text, uuid) from public, service_role;
grant execute on function public.get_public_tournament_event(text, uuid) to anon, authenticated;

revoke all on function public.get_public_tournament(text, uuid) from public, service_role;
grant execute on function public.get_public_tournament(text, uuid) to anon, authenticated;

revoke all on function public.admin_update_tournament_share_settings(uuid, boolean, text, numeric, integer) from public, anon, service_role;
grant execute on function public.admin_update_tournament_share_settings(uuid, boolean, text, numeric, integer) to authenticated;

revoke all on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) from public, anon, service_role;
grant execute on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) to authenticated;

revoke all on function public.member_register_for_tournament(uuid, text, text, text) from public, anon, service_role;
grant execute on function public.member_register_for_tournament(uuid, text, text, text) to authenticated;

revoke all on function public.member_join_tournament_invite(text) from public, anon, service_role;
grant execute on function public.member_join_tournament_invite(text) to authenticated;

revoke all on function public.member_claim_tournament_offer(uuid) from public, anon, service_role;
grant execute on function public.member_claim_tournament_offer(uuid) to authenticated;

revoke all on function public.member_submit_tournament_payment(uuid, text, uuid) from public, anon, service_role;
grant execute on function public.member_submit_tournament_payment(uuid, text, uuid) to authenticated;

revoke all on function public.member_withdraw_tournament_registration(uuid) from public, anon, service_role;
grant execute on function public.member_withdraw_tournament_registration(uuid) to authenticated;

revoke all on function public.staff_decide_tournament_registration(uuid, text, text) from public, anon, service_role;
grant execute on function public.staff_decide_tournament_registration(uuid, text, text) to authenticated;

revoke all on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) from public, anon, service_role;
grant execute on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) to authenticated;
