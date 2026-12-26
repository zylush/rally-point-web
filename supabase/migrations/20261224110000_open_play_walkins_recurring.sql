-- Phase 2 Open Play upgrades:
--   1. Door walk-ins (existing member or guest name), check-in toggle, door payment
--      recording (cash/gcash/maya/comped), and host override past capacity.
--   2. Weekly recurring series (2 to 26 weekly sessions) and cancel future in series.
--   3. Reusable private.can_manage_open_play_session helper (extended by Phase 3
--      to include per-session open_play_managers).
--
-- Safety & invariants:
--   * Additive only: preserves all earlier migrations and the reservation-write pause.
--   * Closed table public.open_play_series with restrictive RLS & revoked grants.
--   * Every foreign key has a covering index; every function sets search_path = ''.

do $$
begin
  if to_regclass('public.open_play_registrations') is null
     or to_regclass('public.open_plays') is null
     or to_regprocedure('private.open_play_public_roster_json(uuid, integer)') is null
     or to_regprocedure('private.open_play_registration_json(uuid)') is null
     or to_regprocedure('private.open_play_staff_registration_json(uuid)') is null
     or to_regprocedure('private.sweep_open_play_registrations(uuid)') is null
     or to_regprocedure('private.open_play_occupied_count(uuid)') is null
     or to_regprocedure('private.can_operate_venue(uuid, uuid)') is null
     or to_regprocedure('private.tidy_name(text)') is null then
    raise exception 'Required prerequisites missing before 20261224110000_open_play_walkins_recurring.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Walk-ins & check-in columns on public.open_play_registrations
-- ---------------------------------------------------------------------------

alter table public.open_play_registrations
  alter column member_id drop not null;

alter table public.open_play_registrations
  add column if not exists guest_name text
    constraint open_play_registrations_guest_name_check check (
      guest_name is null
      or (char_length(guest_name) between 1 and 80 and guest_name = btrim(guest_name))
    ),
  add column if not exists is_walk_in boolean not null default false,
  add column if not exists is_over_capacity boolean not null default false,
  add column if not exists door_payment_method text
    constraint open_play_registrations_door_pay_check check (
      door_payment_method is null
      or door_payment_method in ('cash', 'gcash', 'maya', 'comped')
    ),
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_in_by uuid references auth.users (id) on delete set null;

create index if not exists open_play_registrations_checked_in_by
  on public.open_play_registrations (checked_in_by);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.open_play_registrations'::regclass
      and conname = 'open_play_registrations_subject_check'
  ) then
    alter table public.open_play_registrations
      add constraint open_play_registrations_subject_check
        check ((member_id is not null) <> (guest_name is not null));
  end if;
end;
$$;

drop index if exists public.open_play_registrations_active_member_uniq;
create unique index open_play_registrations_active_member_uniq
  on public.open_play_registrations (open_play_id, member_id)
  where member_id is not null
    and status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered');

-- ---------------------------------------------------------------------------
-- 2. Weekly recurring series table
-- ---------------------------------------------------------------------------

create table if not exists public.open_play_series (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  venue_id uuid,
  court_id uuid,
  title text not null constraint open_play_series_title_check
    check (char_length(title) between 1 and 120 and title = btrim(title)),
  weekday smallint not null constraint open_play_series_weekday_check
    check (weekday between 0 and 6),
  start_hour smallint not null constraint open_play_series_start_hour_check
    check (start_hour between 0 and 23),
  duration_hours smallint not null constraint open_play_series_duration_check
    check (duration_hours between 1 and 12),
  capacity integer not null constraint open_play_series_capacity_check
    check (capacity between 2 and 64),
  fee numeric(10, 2) not null default 0 constraint open_play_series_fee_check
    check (fee >= 0 and fee <= 100000),
  platform_fee_php numeric(10, 2) not null default 0 constraint open_play_series_platform_fee_check
    check (platform_fee_php >= 0 and platform_fee_php <= 10000),
  skill_level public.skill_level not null default 'all',
  eligibility text not null default 'everyone' constraint open_play_series_eligibility_check
    check (eligibility in ('everyone', 'members_only')),
  waitlist_offer_minutes integer not null default 120 constraint open_play_series_offer_mins_check
    check (waitlist_offer_minutes between 15 and 1440),
  notes text constraint open_play_series_notes_check
    check (notes is null or (char_length(notes) between 1 and 300 and notes = btrim(notes))),
  is_published boolean not null default true,
  session_count smallint not null constraint open_play_series_count_check
    check (session_count between 2 and 26),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint open_play_series_venue_fk
    foreign key (club_id, venue_id) references public.venues (club_id, id) on delete restrict,
  constraint open_play_series_court_fk
    foreign key (club_id, court_id) references public.courts (club_id, id) on delete set null
);

create index if not exists open_play_series_club_created
  on public.open_play_series (club_id, created_at desc);
create index if not exists open_play_series_club_venue
  on public.open_play_series (club_id, venue_id);
create index if not exists open_play_series_club_court
  on public.open_play_series (club_id, court_id);
create index if not exists open_play_series_created_by
  on public.open_play_series (created_by);

alter table public.open_play_series enable row level security;
revoke all on table public.open_play_series from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_series;
create policy no_direct_api_access on public.open_play_series
  as restrictive for all to anon, authenticated using (false) with check (false);

alter table public.open_plays
  add column if not exists series_id uuid references public.open_play_series (id) on delete set null;

create index if not exists open_plays_series_id
  on public.open_plays (series_id);

-- ---------------------------------------------------------------------------
-- 3. Session authority helper & updated JSON helpers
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
  v_role public.user_role;
begin
  if auth.uid() is null or p_club_id is null then
    return false;
  end if;
  if private.is_platform_superadmin() then
    return private.current_club_id() = p_club_id;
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

create or replace function private.open_play_public_roster_json(
  p_open_play_id uuid,
  p_limit integer default 64
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with combined as (
    select
      r.id as row_id,
      r.member_id,
      r.guest_name,
      coalesce(r.confirmed_at, r.created_at) as joined_at
    from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.status = 'confirmed'

    union all

    select
      su.id as row_id,
      su.member_id,
      null::text as guest_name,
      su.created_at as joined_at
    from public.open_play_signups su
    where su.open_play_id = p_open_play_id
      and su.status = 'joined'::public.open_play_signup_status
      and not exists (
        select 1
        from public.open_play_registrations r2
        where r2.open_play_id = p_open_play_id
          and r2.member_id = su.member_id
          and r2.status = 'confirmed'
      )
  ),
  ordered as (
    select
      c.row_id,
      c.joined_at,
      private.public_roster_display_name(
        coalesce(m.full_name, c.guest_name),
        p.nickname,
        p.open_play_roster_visibility
      ) as display_name,
      case
        when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null
        else p.photo_path
      end as photo_path,
      (coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden') as is_anonymous
    from combined c
    left join public.members m on m.id = c.member_id
    left join public.profiles p on p.id = m.user_id
    order by c.joined_at asc, c.row_id asc
    limit greatest(1, least(coalesce(p_limit, 64), 64))
  )
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', o.row_id,
        'display_name', o.display_name,
        'photo_path', o.photo_path,
        'is_anonymous', o.is_anonymous,
        'joined_at', o.joined_at
      )
      order by o.joined_at asc, o.row_id asc
    )
    from ordered o
  ), '[]'::jsonb);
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
    'guest_name', r.guest_name,
    'is_walk_in', r.is_walk_in,
    'is_over_capacity', r.is_over_capacity,
    'door_payment_method', r.door_payment_method,
    'checked_in_at', r.checked_in_at,
    'status', r.status,
    'fee_amount', r.fee_amount,
    'platform_fee_php', r.platform_fee_php,
    'hold_expires_at', r.hold_expires_at,
    'offer_expires_at', r.offer_expires_at,
    'payment_method_id', r.payment_method_id,
    'payment_reference', r.payment_reference,
    'payment_proof_path', p.id::text,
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
  left join public.event_payment_proofs p on p.open_play_registration_id = r.id
  where r.id = p_reg_id;
$$;

create or replace function private.open_play_staff_registration_json(p_reg_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select private.open_play_registration_json(r.id) || jsonb_build_object(
    'member_name', coalesce(m.full_name, r.guest_name, 'Walk-in guest'),
    'member_code', coalesce(m.member_code, case when r.guest_name is not null then 'Guest' else '' end)
  )
  from public.open_play_registrations r
  left join public.members m on m.club_id = r.club_id and m.id = r.member_id
  where r.id = p_reg_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Door walk-in, check-in, and removal RPCs
-- ---------------------------------------------------------------------------

create or replace function public.staff_add_open_play_walk_in(
  p_open_play_id uuid,
  p_member_id uuid default null,
  p_guest_name text default null,
  p_payment_method text default 'cash',
  p_amount numeric default null,
  p_allow_over_capacity boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_guest text := nullif(private.tidy_name(p_guest_name), '');
  v_method text := lower(btrim(coalesce(p_payment_method, 'cash')));
  v_amount numeric(10, 2);
  v_occupied integer;
  v_over boolean := false;
  v_tx_id uuid := null;
  v_reg_id uuid;
  v_member_name text;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if (p_member_id is not null) = (v_guest is not null) then
    raise exception 'Pick a club member or enter a guest name' using errcode = '22023';
  end if;
  if v_guest is not null and char_length(v_guest) > 80 then
    raise exception 'Guest name is limited to 80 characters' using errcode = '22023';
  end if;
  if v_method not in ('cash', 'gcash', 'maya', 'comped') then
    raise exception 'Choose cash, gcash, maya or comped' using errcode = '22023';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to manage this session' using errcode = '42501';
  end if;
  if v_op.status in ('cancelled'::public.open_play_status, 'completed'::public.open_play_status) then
    raise exception 'Cannot add walk-ins to a closed or cancelled session' using errcode = '22023';
  end if;

  perform private.sweep_open_play_registrations(v_op.id);

  if p_member_id is not null then
    select m.full_name into v_member_name
    from public.members m
    where m.club_id = v_op.club_id and m.id = p_member_id;
    if v_member_name is null then
      raise exception 'Member not found in this club' using errcode = 'P0002';
    end if;
    if exists (
      select 1 from public.open_play_registrations r
      where r.open_play_id = v_op.id
        and r.member_id = p_member_id
        and r.status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered')
    ) then
      raise exception 'This player already has a spot or waitlist entry in this session' using errcode = '23505';
    end if;
  end if;

  v_occupied := private.open_play_occupied_count(v_op.id);
  if v_occupied >= v_op.capacity then
    if not coalesce(p_allow_over_capacity, false) then
      raise exception 'Session is full. Turn on "Seat past capacity" to add a walk-in.' using errcode = '22023';
    end if;
    v_over := true;
  end if;

  if v_method = 'comped' then
    v_amount := 0;
  else
    v_amount := round(coalesce(p_amount, v_op.fee, 0)::numeric, 2);
    if v_amount < 0 or v_amount > 100000 then
      raise exception 'Amount must be between 0 and 100,000 PHP' using errcode = '22023';
    end if;
  end if;

  if v_amount > 0 then
    insert into public.transactions (
      club_id, venue_id, member_id, amount, service_fee, type, description, verification_status, created_by
    )
    values (
      v_op.club_id,
      v_op.venue_id,
      p_member_id,
      v_amount,
      0,
      'walk_in'::public.tx_type,
      left('Open play walk-in: ' || v_op.title || ' · ' || coalesce(v_member_name, v_guest) || ' (' || v_method || ')', 200),
      'unverified',
      auth.uid()
    )
    returning id into v_tx_id;
  end if;

  insert into public.open_play_registrations (
    club_id, venue_id, open_play_id, member_id, guest_name,
    status, fee_amount, platform_fee_php,
    is_walk_in, is_over_capacity, door_payment_method,
    checked_in_at, checked_in_by,
    confirmed_at, confirmed_by, transaction_id
  )
  values (
    v_op.club_id, v_op.venue_id, v_op.id, p_member_id, v_guest,
    'confirmed', v_amount, 0,
    true, v_over, v_method,
    now(), auth.uid(),
    now(), auth.uid(), v_tx_id
  )
  returning id into v_reg_id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.walk_in_add',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'registration_id', v_reg_id, 'payment_method', v_method, 'over_capacity', v_over)
    );
  end if;

  return private.open_play_staff_registration_json(v_reg_id);
end;
$$;

create or replace function public.staff_toggle_open_play_checkin(
  p_registration_id uuid,
  p_checked_in boolean
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reg public.open_play_registrations;
  v_op public.open_plays;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select * into v_reg from public.open_play_registrations r where r.id = p_registration_id for update;
  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays op where op.id = v_reg.open_play_id;
  if not found or not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to manage this session' using errcode = '42501';
  end if;
  if v_reg.status <> 'confirmed' then
    raise exception 'Only confirmed players can be checked in' using errcode = '22023';
  end if;

  update public.open_play_registrations
  set checked_in_at = case when coalesce(p_checked_in, false) then now() else null end,
      checked_in_by = case when coalesce(p_checked_in, false) then auth.uid() else null end,
      updated_at = now()
  where id = v_reg.id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.checkin_toggle',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'registration_id', v_reg.id, 'checked_in', coalesce(p_checked_in, false))
    );
  end if;

  return private.open_play_staff_registration_json(v_reg.id);
end;
$$;

create or replace function public.staff_remove_open_play_player(
  p_registration_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reg public.open_play_registrations;
  v_op public.open_plays;
  v_reason text := nullif(private.tidy_name(p_reason), '');
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select * into v_reg from public.open_play_registrations r where r.id = p_registration_id;
  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays op where op.id = v_reg.open_play_id for update;
  if not found or not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to manage this session' using errcode = '42501';
  end if;

  update public.open_play_registrations
  set status = 'cancelled',
      decision_reason = coalesce(left(v_reason, 200), 'Removed by host'),
      waitlist_position = null,
      hold_expires_at = null,
      offer_expires_at = null,
      checked_in_at = null,
      checked_in_by = null,
      updated_at = now()
  where id = v_reg.id;

  perform private.sweep_open_play_registrations(v_op.id);

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.player_remove',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'registration_id', v_reg.id)
    );
  end if;

  return private.open_play_staff_registration_json(v_reg.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Weekly recurring series RPCs (2 to 26 weeks)
-- ---------------------------------------------------------------------------

create or replace function public.club_manage_create_open_play_series(p_input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_venue uuid;
  v_court uuid;
  v_title text := private.tidy_name(p_input ->> 'title');
  v_notes text := nullif(private.tidy_name(p_input ->> 'notes'), '');
  v_start timestamptz := (p_input ->> 'start_at')::timestamptz;
  v_end timestamptz := (p_input ->> 'end_at')::timestamptz;
  v_deadline timestamptz := nullif(btrim(coalesce(p_input ->> 'signup_deadline', '')), '')::timestamptz;
  v_capacity integer := coalesce((p_input ->> 'capacity')::integer, 8);
  v_fee numeric(10, 2) := coalesce((p_input ->> 'fee')::numeric, 0);
  v_plat numeric(10, 2) := coalesce((p_input ->> 'platform_fee_php')::numeric, 0);
  v_skill public.skill_level := coalesce((p_input ->> 'skill_level')::public.skill_level, 'all'::public.skill_level);
  v_elig text := coalesce(nullif(btrim(coalesce(p_input ->> 'eligibility', '')), ''), 'everyone');
  v_offer_mins integer := coalesce((p_input ->> 'waitlist_offer_minutes')::integer, 120);
  v_published boolean := coalesce((p_input ->> 'is_published')::boolean, true);
  v_weeks integer := coalesce((p_input ->> 'repeat_weeks')::integer, 0);
  v_series_id uuid;
  v_created_ids uuid[] := array[]::uuid[];
  v_op_id uuid;
  v_i integer;
  v_occ_start timestamptz;
  v_occ_end timestamptz;
  v_court_status public.court_status;
  v_explicit_venue uuid;
  v_local_start timestamp;
  v_dur_hours integer;
  v_deadline_offset interval;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  perform private.release_lapsed_holds(v_club);

  if v_weeks < 2 or v_weeks > 26 then
    raise exception 'Repeat weeks must be between 2 and 26' using errcode = '22023';
  end if;
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a session title (1 to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 300 then
    raise exception 'Notes are limited to 300 characters' using errcode = '22023';
  end if;
  if v_start is null or v_end is null or v_end <= v_start then
    raise exception 'End time must be after start time' using errcode = '22023';
  end if;
  if v_end > v_start + interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if v_start < now() - interval '5 minutes' then
    raise exception 'First session must be in the future' using errcode = '22023';
  end if;
  if v_capacity < 2 or v_capacity > 64 then
    raise exception 'Player limit must be between 2 and 64' using errcode = '22023';
  end if;
  if v_fee < 0 or v_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;
  if v_plat < 0 or v_plat > 10000 then
    raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
  end if;
  if v_elig not in ('everyone', 'members_only') then
    raise exception 'Choose everyone or members_only' using errcode = '22023';
  end if;
  if v_offer_mins < 15 or v_offer_mins > 1440 then
    raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
  end if;

  v_court := nullif(btrim(coalesce(p_input ->> 'court_id', '')), '')::uuid;
  if v_court is not null then
    select c.venue_id, c.status into v_venue, v_court_status
    from public.courts c
    where c.club_id = v_club and c.id = v_court;
    if v_venue is null then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court_status = 'maintenance'::public.court_status then
      raise exception 'Court is currently under maintenance' using errcode = '22023';
    end if;
  end if;

  v_explicit_venue := nullif(btrim(coalesce(p_input ->> 'venue_id', '')), '')::uuid;
  if v_explicit_venue is not null then
    if not exists (
      select 1 from public.venues v
      where v.id = v_explicit_venue and v.club_id = v_club and v.is_active
    ) then
      raise exception 'Active venue not found' using errcode = 'P0002';
    end if;
    if v_venue is not null and v_venue <> v_explicit_venue then
      raise exception 'Selected court does not belong to that venue' using errcode = '22023';
    end if;
    v_venue := v_explicit_venue;
  end if;

  if v_venue is null then
    select v.id into v_venue
    from public.venues v
    where v.club_id = v_club and v.is_active
    order by v.created_at asc
    limit 1;
  end if;
  if v_venue is null then
    raise exception 'Active venue not found' using errcode = 'P0002';
  end if;

  v_local_start := v_start at time zone 'Asia/Manila';
  v_dur_hours := greatest(1, least(12, round(extract(epoch from (v_end - v_start)) / 3600.0)::integer));
  if v_deadline is not null then
    v_deadline_offset := v_start - v_deadline;
  end if;

  insert into public.open_play_series (
    club_id, venue_id, court_id, title, weekday, start_hour, duration_hours,
    capacity, fee, platform_fee_php, skill_level, eligibility,
    waitlist_offer_minutes, notes, is_published, session_count, created_by
  )
  values (
    v_club, v_venue, v_court, v_title,
    extract(dow from v_local_start)::smallint,
    extract(hour from v_local_start)::smallint,
    v_dur_hours::smallint,
    v_capacity, v_fee, v_plat, v_skill, v_elig,
    v_offer_mins, v_notes, v_published, v_weeks::smallint, auth.uid()
  )
  returning id into v_series_id;

  for v_i in 0..(v_weeks - 1) loop
    v_occ_start := v_start + make_interval(days => v_i * 7);
    v_occ_end := v_end + make_interval(days => v_i * 7);

    insert into public.open_plays (
      club_id, venue_id, court_id, series_id, title,
      start_at, end_at, capacity, fee, platform_fee_php,
      skill_level, status, notes, is_published, signup_deadline,
      eligibility, waitlist_offer_minutes, created_by
    )
    values (
      v_club, v_venue, v_court, v_series_id, v_title,
      v_occ_start,
      v_occ_end,
      v_capacity, v_fee, v_plat,
      v_skill, 'open'::public.open_play_status, v_notes, v_published,
      case when v_deadline is not null then v_occ_start - v_deadline_offset else null end,
      v_elig, v_offer_mins, auth.uid()
    )
    returning id into v_op_id;

    if v_court is not null then
      begin
        insert into public.court_allocations (
          club_id, venue_id, court_id, source, source_id, interval, status, created_by
        )
        values (
          v_club, v_venue, v_court, 'open_play', v_op_id,
          tstzrange(v_occ_start, v_occ_end, '[)'), 'reserved', auth.uid()
        );
      exception when exclusion_violation then
        raise exception 'Court conflict on week % — that court is already reserved during that time.', v_i + 1 using errcode = '23P01';
      end;
    end if;

    v_created_ids := array_append(v_created_ids, v_op_id);
  end loop;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.series_create',
      v_club,
      jsonb_build_object('series_id', v_series_id, 'created_count', v_weeks)
    );
  end if;

  return jsonb_build_object(
    'series_id', v_series_id,
    'created_count', v_weeks,
    'session_ids', to_jsonb(v_created_ids)
  );
end;
$$;

create or replace function public.club_manage_cancel_open_play_series(
  p_series_id uuid,
  p_from_start_at timestamptz default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_cutoff timestamptz := coalesce(p_from_start_at, now());
  v_cancelled_ids uuid[] := array[]::uuid[];
  v_cancelled integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  if not exists (
    select 1 from public.open_play_series s where s.id = p_series_id and s.club_id = v_club
  ) then
    raise exception 'Recurring series not found' using errcode = 'P0002';
  end if;

  with updated as (
    update public.open_plays op
    set status = 'cancelled'::public.open_play_status
    where op.club_id = v_club
      and op.series_id = p_series_id
      and op.start_at >= v_cutoff
      and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
    returning op.id
  )
  select coalesce(array_agg(id), array[]::uuid[]), count(*)::integer
  into v_cancelled_ids, v_cancelled
  from updated;

  if array_length(v_cancelled_ids, 1) is not null then
    delete from public.court_allocations
    where club_id = v_club
      and source = 'open_play'
      and source_id = any(v_cancelled_ids);
  end if;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.series_cancel',
      v_club,
      jsonb_build_object('series_id', p_series_id, 'cancelled_count', v_cancelled)
    );
  end if;

  return jsonb_build_object(
    'series_id', p_series_id,
    'cancelled_count', v_cancelled
  );
end;
$$;

-- Extend management view so live mode returns series_id, checked_in_count, and walk_in_count.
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
        'series_id', op.series_id,
        'checked_in_count', s.checked_in_count,
        'walk_in_count', s.walk_in_count,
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
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'awaiting_confirmation') as pending_payment_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'confirmed' and r.checked_in_at is not null) as checked_in_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'confirmed' and r.is_walk_in) as walk_in_count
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

-- ---------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.can_manage_open_play_session(uuid, uuid, uuid) owner to postgres;
alter function private.open_play_public_roster_json(uuid, integer) owner to postgres;
alter function private.open_play_registration_json(uuid) owner to postgres;
alter function private.open_play_staff_registration_json(uuid) owner to postgres;

alter function public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean) owner to postgres;
alter function public.staff_toggle_open_play_checkin(uuid, boolean) owner to postgres;
alter function public.staff_remove_open_play_player(uuid, text) owner to postgres;
alter function public.club_manage_create_open_play_series(jsonb) owner to postgres;
alter function public.club_manage_cancel_open_play_series(uuid, timestamptz) owner to postgres;
alter function public.club_manage_open_plays(uuid, boolean, uuid) owner to postgres;

revoke all on function private.can_manage_open_play_session(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_roster_json(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function private.open_play_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_staff_registration_json(uuid) from public, anon, authenticated, service_role;

revoke all on function public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean) from public, anon, service_role;
grant execute on function public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean) to authenticated;

revoke all on function public.staff_toggle_open_play_checkin(uuid, boolean) from public, anon, service_role;
grant execute on function public.staff_toggle_open_play_checkin(uuid, boolean) to authenticated;

revoke all on function public.staff_remove_open_play_player(uuid, text) from public, anon, service_role;
grant execute on function public.staff_remove_open_play_player(uuid, text) to authenticated;

revoke all on function public.club_manage_create_open_play_series(jsonb) from public, anon, service_role;
grant execute on function public.club_manage_create_open_play_series(jsonb) to authenticated;

revoke all on function public.club_manage_cancel_open_play_series(uuid, timestamptz) from public, anon, service_role;
grant execute on function public.club_manage_cancel_open_play_series(uuid, timestamptz) to authenticated;

revoke all on function public.club_manage_open_plays(uuid, boolean, uuid) from public, anon, service_role;
grant execute on function public.club_manage_open_plays(uuid, boolean, uuid) to authenticated;
