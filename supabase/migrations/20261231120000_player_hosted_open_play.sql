-- Player-Hosted Open Play (Dec 29 client meeting, Part 5 of 5 — Open Play first)
--
-- Lets any registered Brinely user with a confirmed email create and host an
-- Open Play session (with no club or court owner required).
--
-- Confirmed product rules:
--   * Players pay the host's own QR (or cash) and the host confirms; platform fee = 0.
--   * A host may pick any active Brinely venue: if they have a CONFIRMED booking
--     covering the full start..end window, it auto-approves immediately; otherwise
--     it stays 'pending' (hidden and unjoinable) until that venue's club admin
--     approves it. Picking a venue never reserves a court. "Other place" rejects
--     names matching active Brinely clubs/venues to prevent spoofing.
--   * Results do NOT count toward leaderboards or season ratings (counts_for_rating = false).
--   * Guardrails: confirmed email required, at most 3 active open events per host
--     (a weekly recurring series counts as 1 of the 3), and platform superadmin
--     can hide/unhide events with a reason and audit entry.
--   * Strict isolation: player-hosted events are managed ONLY by host_user_id or
--     assigned open_play_managers — never by other hosts or club admins/staff.
--     Club events keep their exact existing authority and behavior.

do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_registrations') is null
     or to_regclass('public.open_play_managers') is null
     or to_regclass('public.open_play_messages') is null
     or to_regclass('public.open_play_rally_sessions') is null
     or to_regclass('public.open_play_rally_players') is null
     or to_regclass('public.open_play_rally_matches') is null then
    raise exception 'Required prerequisites missing before 20261231120000_player_hosted_open_play.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Host payment QR methods (closed table)
-- ---------------------------------------------------------------------------

create table if not exists public.player_payment_methods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 80),
  provider text not null default 'gcash' check (provider in ('gcash', 'maya', 'bank', 'other')),
  account_name text not null check (char_length(btrim(account_name)) between 1 and 120),
  account_number text not null check (char_length(btrim(account_number)) between 1 and 60),
  instructions text check (instructions is null or char_length(instructions) <= 300),
  qr_bytes bytea,
  qr_content_type text check (qr_content_type is null or qr_content_type in ('image/png', 'image/jpeg', 'image/webp')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists player_payment_methods_user_id
  on public.player_payment_methods (user_id);

alter table public.player_payment_methods enable row level security;
revoke all on table public.player_payment_methods from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.player_payment_methods;
create policy no_direct_api_access on public.player_payment_methods
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 2. Extend open_plays & related tables for nullable club_id (player-hosted)
-- ---------------------------------------------------------------------------

alter table public.open_plays
  alter column club_id drop not null,
  add column if not exists host_user_id uuid references auth.users (id) on delete cascade,
  add column if not exists hosted_venue_id uuid references public.venues (id) on delete set null,
  add column if not exists venue_approval_status text not null default 'not_required'
    check (venue_approval_status in ('not_required', 'approved', 'pending', 'declined')),
  add column if not exists venue_approved_by_booking_id uuid references public.bookings (id) on delete set null,
  add column if not exists venue_approval_reason text
    check (venue_approval_reason is null or char_length(venue_approval_reason) <= 300),
  add column if not exists venue_approval_decided_at timestamptz,
  add column if not exists venue_approval_decided_by uuid references auth.users (id) on delete set null,
  add column if not exists custom_place_name text check (custom_place_name is null or char_length(btrim(custom_place_name)) between 1 and 120),
  add column if not exists custom_place_address text check (custom_place_address is null or char_length(btrim(custom_place_address)) between 1 and 240),
  add column if not exists custom_place_city text check (custom_place_city is null or char_length(btrim(custom_place_city)) between 1 and 80),
  add column if not exists custom_place_lat double precision check (custom_place_lat is null or custom_place_lat between -90 and 90),
  add column if not exists custom_place_lng double precision check (custom_place_lng is null or custom_place_lng between -180 and 180),
  add column if not exists accepts_cash boolean not null default true,
  add column if not exists host_payment_method_ids uuid[] not null default array[]::uuid[],
  add column if not exists hidden_by_platform boolean not null default false,
  add column if not exists hidden_reason text check (hidden_reason is null or char_length(hidden_reason) <= 300),
  add column if not exists hidden_at timestamptz,
  add column if not exists hidden_by uuid references auth.users (id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.open_plays'::regclass
      and conname = 'open_plays_owner_xor_check'
  ) then
    alter table public.open_plays
      add constraint open_plays_owner_xor_check
      check ((club_id is not null) <> (host_user_id is not null));
  end if;
end;
$$;

create index if not exists open_plays_host_user_id on public.open_plays (host_user_id);
create index if not exists open_plays_hosted_venue_id on public.open_plays (hosted_venue_id);
create index if not exists open_plays_hidden_by on public.open_plays (hidden_by);

do $$
begin
  if to_regclass('public.open_play_series') is not null then
    alter table public.open_play_series
      alter column club_id drop not null,
      add column if not exists host_user_id uuid references auth.users (id) on delete cascade;
    create index if not exists open_play_series_host_user_id on public.open_play_series (host_user_id);
  end if;
end;
$$;

-- Drop composite (club_id, open_play_id) FKs where needed so club_id can be NULL
alter table public.open_play_registrations
  alter column club_id drop not null,
  add column if not exists user_id uuid references auth.users (id) on delete set null,
  add column if not exists host_payment_method_id uuid references public.player_payment_methods (id) on delete set null;

alter table public.open_play_registrations
  drop constraint if exists open_play_registrations_open_play_fk,
  drop constraint if exists open_play_registrations_subject_check;

alter table public.open_play_registrations
  add constraint open_play_registrations_open_play_id_fk
    foreign key (open_play_id) references public.open_plays (id) on delete cascade,
  add constraint open_play_registrations_subject_check
    check ((member_id is not null) or (user_id is not null) or (guest_name is not null));

create index if not exists open_play_registrations_open_play_id on public.open_play_registrations (open_play_id);
create index if not exists open_play_registrations_user_id on public.open_play_registrations (user_id);
create index if not exists open_play_registrations_host_pay_method on public.open_play_registrations (host_payment_method_id);

drop index if exists public.open_play_registrations_active_user_uniq;
create unique index open_play_registrations_active_user_uniq
  on public.open_play_registrations (open_play_id, user_id)
  where user_id is not null
    and status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered');

alter table public.open_play_managers
  alter column club_id drop not null;
alter table public.open_play_managers
  drop constraint if exists open_play_managers_open_play_fk,
  drop constraint if exists open_play_managers_pkey;
alter table public.open_play_managers
  add constraint open_play_managers_pkey primary key (open_play_id, user_id),
  add constraint open_play_managers_open_play_id_fk
    foreign key (open_play_id) references public.open_plays (id) on delete cascade;

alter table public.open_play_messages
  alter column club_id drop not null;
alter table public.open_play_messages
  drop constraint if exists open_play_messages_open_play_fk;
alter table public.open_play_messages
  add constraint open_play_messages_open_play_id_fk
    foreign key (open_play_id) references public.open_plays (id) on delete cascade;
create index if not exists open_play_messages_open_play_created
  on public.open_play_messages (open_play_id, created_at desc);

alter table public.open_play_rally_sessions
  alter column club_id drop not null;
alter table public.open_play_rally_sessions
  drop constraint if exists open_play_rally_open_play_fk;
alter table public.open_play_rally_sessions
  add constraint open_play_rally_open_play_id_fk
    foreign key (open_play_id) references public.open_plays (id) on delete cascade;

alter table public.open_play_rally_players
  alter column club_id drop not null;
alter table public.open_play_rally_players
  drop constraint if exists open_play_rally_players_session_fk;
alter table public.open_play_rally_players
  add constraint open_play_rally_players_session_id_fk
    foreign key (rally_session_id) references public.open_play_rally_sessions (id) on delete cascade;
create index if not exists open_play_rally_players_session_id
  on public.open_play_rally_players (rally_session_id);

alter table public.open_play_rally_matches
  alter column club_id drop not null;
alter table public.open_play_rally_matches
  drop constraint if exists open_play_rally_matches_session_fk;
alter table public.open_play_rally_matches
  add constraint open_play_rally_matches_session_id_fk
    foreign key (rally_session_id) references public.open_play_rally_sessions (id) on delete cascade;
create index if not exists open_play_rally_matches_session_id
  on public.open_play_rally_matches (rally_session_id);

do $$
begin
  if to_regclass('public.event_payment_proofs') is not null then
    alter table public.event_payment_proofs alter column club_id drop not null;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Authority & guardrail helpers
-- ---------------------------------------------------------------------------

create or replace function private.require_confirmed_email()
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_confirmed timestamptz;
begin
  if v_user is null then
    raise exception 'Please sign in first' using errcode = '42501';
  end if;
  select u.email_confirmed_at into v_confirmed
  from auth.users u
  where u.id = v_user;
  if v_confirmed is null then
    raise exception 'Confirm your email address before hosting an Open Play session.' using errcode = '42501';
  end if;
  return v_user;
end;
$$;

create or replace function private.host_active_open_play_count(p_user_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select count(distinct coalesce(op.series_id, op.id))::integer
  from public.open_plays op
  where op.host_user_id = p_user_id
    and op.status = 'open'
    and op.venue_approval_status <> 'declined'
    and op.end_at > now()
    and not op.hidden_by_platform;
$$;

create or replace function private.normalize_place_name(p_name text)
returns text
language sql immutable security definer set search_path = ''
as $$
  select btrim(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function private.find_matching_brinely_place_name(p_custom_name text)
returns text
language sql stable security definer set search_path = ''
as $$
  with target as (select private.normalize_place_name(p_custom_name) as norm)
  select hit.name
  from (
    select cl.name, 1 as prio
    from public.clubs cl
    left join public.club_accounts ca on ca.club_id = cl.id
    cross join target t
    where cl.is_active
      and (ca.club_id is null or ca.status = 'active')
      and char_length(private.normalize_place_name(cl.name)) >= 4
      and (t.norm = private.normalize_place_name(cl.name)
           or strpos(t.norm, private.normalize_place_name(cl.name)) > 0)
    union all
    select v.name, 2 as prio
    from public.venues v
    join public.clubs cl on cl.id = v.club_id
    left join public.club_accounts ca on ca.club_id = cl.id
    cross join target t
    where v.is_active
      and cl.is_active
      and (ca.club_id is null or ca.status = 'active')
      and char_length(private.normalize_place_name(v.name)) >= 4
      and (t.norm = private.normalize_place_name(v.name)
           or strpos(t.norm, private.normalize_place_name(v.name)) > 0)
  ) hit
  order by hit.prio asc, char_length(hit.name) desc
  limit 1;
$$;

create or replace function private.find_host_covering_booking(
  p_user_id uuid,
  p_venue_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz
)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select b.id
  from public.bookings b
  join public.members m on m.id = b.member_id
  left join public.courts c on c.id = b.court_id
  where m.user_id = p_user_id
    and b.status = 'confirmed'::public.booking_status
    and coalesce(c.venue_id, b.venue_id) = p_venue_id
    and b.start_at <= p_start_at
    and b.end_at >= p_end_at
  order by b.start_at asc
  limit 1;
$$;

create or replace function private.host_has_venue_booking_on_date(
  p_user_id uuid,
  p_venue_id uuid,
  p_start_at timestamptz
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.bookings b
    join public.members m on m.id = b.member_id
    left join public.courts c on c.id = b.court_id
    where m.user_id = p_user_id
      and b.status = 'confirmed'::public.booking_status
      and coalesce(c.venue_id, b.venue_id) = p_venue_id
      and timezone('Asia/Manila', b.start_at)::date = timezone('Asia/Manila', p_start_at)::date
  );
$$;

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
  v_host_user_id uuid;
  v_op_club_id uuid;
  v_role public.user_role;
begin
  if v_user is null then
    return false;
  end if;

  if p_open_play_id is not null then
    select op.host_user_id, op.club_id into v_host_user_id, v_op_club_id
    from public.open_plays op
    where op.id = p_open_play_id;

    if v_host_user_id is not null then
      -- Strict isolation: player-hosted events are managed ONLY by host or assigned co-host managers.
      if v_user = v_host_user_id then
        return true;
      end if;
      return exists (
        select 1 from public.open_play_managers om
        where om.open_play_id = p_open_play_id
          and om.user_id = v_user
      );
    end if;
    p_club_id := coalesce(p_club_id, v_op_club_id);
  end if;

  if p_club_id is null then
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
    select 1 from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.status = 'confirmed'
      and (
        r.user_id = v_user
        or exists (
          select 1 from public.members m
          where m.id = r.member_id and m.user_id = v_user
        )
      )
  ) then
    return true;
  end if;
  return exists (
    select 1 from public.open_play_signups su
    join public.members m on m.id = su.member_id
    where su.open_play_id = p_open_play_id
      and su.status = 'joined'::public.open_play_signup_status
      and m.user_id = v_user
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Host payment QR RPCs
-- ---------------------------------------------------------------------------

create or replace function public.list_my_player_payment_methods()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', pm.id,
        'user_id', pm.user_id,
        'label', pm.label,
        'provider', pm.provider,
        'account_name', pm.account_name,
        'account_number', pm.account_number,
        'instructions', pm.instructions,
        'qr_url', case when pm.qr_bytes is not null then 'data:' || coalesce(pm.qr_content_type, 'image/png') || ';base64,' || encode(pm.qr_bytes, 'base64') else null end,
        'is_active', pm.is_active,
        'created_at', pm.created_at,
        'updated_at', pm.updated_at
      )
      order by pm.created_at asc
    )
    from public.player_payment_methods pm
    where pm.user_id = v_user and pm.is_active
  ), '[]'::jsonb);
end;
$$;

create or replace function public.save_my_player_payment_method(p_input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := private.require_confirmed_email();
  v_id uuid := nullif(btrim(coalesce(p_input ->> 'id', '')), '')::uuid;
  v_label text := btrim(coalesce(p_input ->> 'label', ''));
  v_provider text := lower(btrim(coalesce(p_input ->> 'provider', 'gcash')));
  v_acct_name text := btrim(coalesce(p_input ->> 'account_name', ''));
  v_acct_num text := btrim(coalesce(p_input ->> 'account_number', ''));
  v_instr text := nullif(btrim(coalesce(p_input ->> 'instructions', '')), '');
  v_qr_data text := nullif(btrim(coalesce(p_input ->> 'qr_data_url', '')), '');
  v_clear_qr boolean := coalesce((p_input ->> 'clear_qr')::boolean, false);
  v_qr_bytes bytea;
  v_qr_type text;
  v_row public.player_payment_methods;
begin
  if char_length(v_label) < 1 or char_length(v_label) > 80 then
    raise exception 'Enter a payment label (1–80 characters)' using errcode = '22023';
  end if;
  if v_provider not in ('gcash', 'maya', 'bank', 'other') then
    raise exception 'Choose gcash, maya, bank, or other' using errcode = '22023';
  end if;
  if char_length(v_acct_name) < 1 or char_length(v_acct_num) < 1 then
    raise exception 'Enter account name and number' using errcode = '22023';
  end if;

  if v_qr_data is not null then
    if v_qr_data ~* '^data:(image/png|image/jpeg|image/webp);base64,' then
      v_qr_type := lower(substring(v_qr_data from '^data:([^;]+);base64,'));
      v_qr_bytes := decode(regexp_replace(v_qr_data, '^data:[^;]+;base64,', ''), 'base64');
    else
      raise exception 'Upload a PNG, JPEG, or WebP QR image' using errcode = '22023';
    end if;
  end if;

  if v_id is not null then
    update public.player_payment_methods
    set label = v_label,
        provider = v_provider,
        account_name = v_acct_name,
        account_number = v_acct_num,
        instructions = v_instr,
        qr_bytes = case when v_clear_qr then null when v_qr_bytes is not null then v_qr_bytes else qr_bytes end,
        qr_content_type = case when v_clear_qr then null when v_qr_type is not null then v_qr_type else qr_content_type end,
        updated_at = now()
    where id = v_id and user_id = v_user
    returning * into v_row;
    if not found then
      raise exception 'Payment method not found' using errcode = 'P0002';
    end if;
  else
    insert into public.player_payment_methods (
      user_id, label, provider, account_name, account_number, instructions, qr_bytes, qr_content_type
    )
    values (
      v_user, v_label, v_provider, v_acct_name, v_acct_num, v_instr, v_qr_bytes, v_qr_type
    )
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'user_id', v_row.user_id,
    'label', v_row.label,
    'provider', v_row.provider,
    'account_name', v_row.account_name,
    'account_number', v_row.account_number,
    'instructions', v_row.instructions,
    'qr_url', case when v_row.qr_bytes is not null then 'data:' || coalesce(v_row.qr_content_type, 'image/png') || ';base64,' || encode(v_row.qr_bytes, 'base64') else null end,
    'is_active', v_row.is_active,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

create or replace function public.delete_my_player_payment_method(p_method_id uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Please sign in first' using errcode = '42501';
  end if;
  update public.player_payment_methods
  set is_active = false, updated_at = now()
  where id = p_method_id and user_id = v_user;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Active Brinely venues for a host (confirmed covering bookings pinned first)
-- ---------------------------------------------------------------------------

drop function if exists public.list_my_host_bookable_venues(text);

create or replace function public.list_my_host_bookable_venues(
  p_date text,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_date date;
  v_has_range boolean := p_start_at is not null and p_end_at is not null and p_end_at > p_start_at;
begin
  if v_user is null then
    return '[]'::jsonb;
  end if;
  v_date := nullif(btrim(coalesce(p_date, '')), '')::date;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'venue_id', v.id,
        'venue_name', v.name,
        'club_id', cl.id,
        'club_name', cl.name,
        'club_slug', cl.slug,
        'address', v.address,
        'city', v.city,
        'latitude', v.latitude,
        'longitude', v.longitude,
        'has_booking', (bk.id is not null),
        'booking_id', bk.id,
        'booking_start_at', bk.start_at,
        'booking_end_at', bk.end_at
      )
      order by (bk.id is not null) desc, lower(cl.name) asc, lower(v.name) asc
    )
    from public.venues v
    join public.clubs cl on cl.id = v.club_id
    left join public.club_accounts ca on ca.club_id = cl.id
    left join lateral (
      select b.id, b.start_at, b.end_at
      from public.bookings b
      join public.members m on m.id = b.member_id
      left join public.courts c on c.id = b.court_id
      where m.user_id = v_user
        and b.status = 'confirmed'::public.booking_status
        and coalesce(c.venue_id, b.venue_id) = v.id
        and (
          (v_has_range and b.start_at <= p_start_at and b.end_at >= p_end_at)
          or (not v_has_range and v_date is not null and timezone('Asia/Manila', b.start_at)::date = v_date)
        )
      order by b.start_at asc
      limit 1
    ) bk on true
    where v.is_active
      and cl.is_active
      and (ca.club_id is null or ca.status = 'active')
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Save / list player-hosted open play (never reserves courts)
-- ---------------------------------------------------------------------------

create or replace function public.save_player_hosted_open_play(p_input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := private.require_confirmed_email();
  v_id uuid := nullif(btrim(coalesce(p_input ->> 'id', '')), '')::uuid;
  v_title text := btrim(coalesce(p_input ->> 'title', ''));
  v_start timestamptz := (p_input ->> 'start_at')::timestamptz;
  v_end timestamptz := (p_input ->> 'end_at')::timestamptz;
  v_repeat integer := greatest(1, least(coalesce((p_input ->> 'repeat_weeks')::integer, 1), 26));
  v_cap integer := coalesce((p_input ->> 'capacity')::integer, 8);
  v_fee numeric(10, 2) := greatest(0, coalesce((p_input ->> 'fee')::numeric, 0));
  v_accepts_cash boolean := coalesce((p_input ->> 'accepts_cash')::boolean, true);
  v_place_mode text := lower(btrim(coalesce(p_input ->> 'place_mode', 'other')));
  v_hosted_venue_id uuid := nullif(btrim(coalesce(p_input ->> 'hosted_venue_id', '')), '')::uuid;
  v_place_name text := nullif(btrim(coalesce(p_input ->> 'custom_place_name', '')), '');
  v_place_addr text := nullif(btrim(coalesce(p_input ->> 'custom_place_address', '')), '');
  v_place_city text := nullif(btrim(coalesce(p_input ->> 'custom_place_city', '')), '');
  v_lat double precision := (p_input ->> 'custom_place_lat')::double precision;
  v_lng double precision := (p_input ->> 'custom_place_lng')::double precision;
  v_notes text := nullif(btrim(coalesce(p_input ->> 'notes', '')), '');
  v_offer_mins integer := greatest(15, least(coalesce((p_input ->> 'waitlist_offer_minutes')::integer, 120), 1440));
  v_deadline timestamptz := case when nullif(btrim(coalesce(p_input ->> 'signup_deadline', '')), '') is not null then (p_input ->> 'signup_deadline')::timestamptz else null end;
  v_published boolean := coalesce((p_input ->> 'is_published')::boolean, true);
  v_pay_ids uuid[] := array[]::uuid[];
  v_series_id uuid;
  v_first_id uuid;
  v_i integer;
  v_occ_start timestamptz;
  v_occ_end timestamptz;
  v_covering_booking uuid;
  v_approval_status text;
  v_matched_place text;
  v_local_start timestamp;
  v_dur_hours smallint;
  v_row public.open_plays;
begin
  if private.is_platform_superadmin() then
    raise exception 'Use the club Open Play desk for official club events.' using errcode = '42501';
  end if;
  if char_length(v_title) < 2 or char_length(v_title) > 120 then
    raise exception 'Enter a title (2–120 characters).' using errcode = '22023';
  end if;
  if v_start is null or v_end is null or v_end <= v_start then
    raise exception 'Enter valid start and end times.' using errcode = '22023';
  end if;
  if v_cap < 2 or v_cap > 64 then
    raise exception 'Maximum players must be between 2 and 64.' using errcode = '22023';
  end if;
  if v_place_mode not in ('brinely', 'other') then
    raise exception 'Choose a Brinely location or Other place.' using errcode = '22023';
  end if;

  if v_place_mode = 'brinely' then
    if v_hosted_venue_id is null then
      raise exception 'Pick a Brinely location or choose Other place.' using errcode = '22023';
    end if;
    if not exists (
      select 1
      from public.venues v
      join public.clubs cl on cl.id = v.club_id
      left join public.club_accounts ca on ca.club_id = cl.id
      where v.id = v_hosted_venue_id
        and v.is_active
        and cl.is_active
        and (ca.club_id is null or ca.status = 'active')
    ) then
      raise exception 'That Brinely location is not available. Pick another location or choose Other place.' using errcode = '22023';
    end if;
    v_place_name := null;
    v_place_addr := null;
    v_place_city := null;
    v_lat := null;
    v_lng := null;
  else
    if v_place_name is null then
      raise exception 'Enter the place name.' using errcode = '22023';
    end if;
    v_matched_place := private.find_matching_brinely_place_name(v_place_name);
    if v_matched_place is not null then
      raise exception 'That looks like a Brinely location (%). Switch to Brinely location so your booking or club approval can be verified.', v_matched_place using errcode = '22023';
    end if;
    v_hosted_venue_id := null;
  end if;

  if jsonb_typeof(p_input -> 'host_payment_method_ids') = 'array' then
    select coalesce(array_agg(x::uuid), array[]::uuid[]) into v_pay_ids
    from jsonb_array_elements_text(p_input -> 'host_payment_method_ids') x;
  end if;
  if array_length(v_pay_ids, 1) is not null then
    if exists (
      select 1 from unnest(v_pay_ids) pid
      where not exists (
        select 1 from public.player_payment_methods pm
        where pm.id = pid and pm.user_id = v_user and pm.is_active
      )
    ) then
      raise exception 'Payment QR must belong to your account.' using errcode = '42501';
    end if;
  end if;
  if v_fee > 0 and not v_accepts_cash and coalesce(array_length(v_pay_ids, 1), 0) = 0 then
    raise exception 'Select at least one payment method (Cash or your QR).' using errcode = '22023';
  end if;

  if v_id is not null then
    select * into v_row from public.open_plays where id = v_id for update;
    if not found or v_row.host_user_id is distinct from v_user then
      raise exception 'You can only edit your own hosted Open Play sessions.' using errcode = '42501';
    end if;
    if v_place_mode = 'brinely' and v_hosted_venue_id is not null then
      v_covering_booking := private.find_host_covering_booking(v_user, v_hosted_venue_id, v_start, v_end);
      if v_covering_booking is not null then
        v_approval_status := 'approved';
      elsif v_row.hosted_venue_id = v_hosted_venue_id
            and v_row.start_at = v_start
            and v_row.end_at = v_end
            and v_row.venue_approval_status = 'approved'
            and v_row.venue_approved_by_booking_id is null then
        v_approval_status := 'approved';
      else
        v_approval_status := 'pending';
      end if;
    else
      v_covering_booking := null;
      v_approval_status := 'not_required';
    end if;
    update public.open_plays
    set title = v_title,
        start_at = v_start,
        end_at = v_end,
        capacity = v_cap,
        fee = v_fee,
        platform_fee_php = 0,
        accepts_cash = v_accepts_cash,
        host_payment_method_ids = v_pay_ids,
        hosted_venue_id = v_hosted_venue_id,
        venue_approval_status = v_approval_status,
        venue_approved_by_booking_id = v_covering_booking,
        venue_approval_reason = case when v_approval_status = 'pending' then null else venue_approval_reason end,
        venue_approval_decided_at = case when v_approval_status = 'pending' then null else venue_approval_decided_at end,
        venue_approval_decided_by = case when v_approval_status = 'pending' then null else venue_approval_decided_by end,
        custom_place_name = v_place_name,
        custom_place_address = v_place_addr,
        custom_place_city = v_place_city,
        custom_place_lat = v_lat,
        custom_place_lng = v_lng,
        notes = v_notes,
        waitlist_offer_minutes = v_offer_mins,
        signup_deadline = v_deadline,
        is_published = v_published
    where id = v_id
    returning * into v_row;
    return to_jsonb(v_row);
  end if;

  -- Creating new event/series: enforce max 3 active hosted events (series counts as 1)
  if private.host_active_open_play_count(v_user) >= 3 then
    raise exception 'You can have at most 3 open hosted events at a time.' using errcode = '22023';
  end if;

  if v_repeat > 1 then
    v_local_start := v_start at time zone 'Asia/Manila';
    v_dur_hours := greatest(1, least(12, round(extract(epoch from (v_end - v_start)) / 3600.0)::integer))::smallint;
    insert into public.open_play_series (
      club_id, host_user_id, title, weekday, start_hour, duration_hours,
      capacity, fee, platform_fee_php, notes, is_published, session_count, created_by
    )
    values (
      null, v_user, v_title,
      extract(dow from v_local_start)::smallint,
      extract(hour from v_local_start)::smallint,
      v_dur_hours,
      v_cap, least(v_fee, 100000), 0,
      case when v_notes is not null then nullif(btrim(left(v_notes, 300)), '') else null end,
      v_published, v_repeat::smallint, v_user
    )
    returning id into v_series_id;
  end if;

  for v_i in 0..(v_repeat - 1) loop
    v_occ_start := v_start + make_interval(days => v_i * 7);
    v_occ_end := v_end + make_interval(days => v_i * 7);
    if v_hosted_venue_id is not null then
      v_covering_booking := private.find_host_covering_booking(v_user, v_hosted_venue_id, v_occ_start, v_occ_end);
      v_approval_status := case when v_covering_booking is not null then 'approved' else 'pending' end;
    else
      v_covering_booking := null;
      v_approval_status := 'not_required';
    end if;
    insert into public.open_plays (
      club_id, host_user_id, series_id, title, start_at, end_at, capacity,
      fee, platform_fee_php, accepts_cash, host_payment_method_ids,
      hosted_venue_id, venue_approval_status, venue_approved_by_booking_id,
      custom_place_name, custom_place_address, custom_place_city,
      custom_place_lat, custom_place_lng, notes, waitlist_offer_minutes,
      signup_deadline, is_published, status, eligibility, created_by
    )
    values (
      null, v_user, v_series_id, v_title,
      v_occ_start, v_occ_end,
      v_cap, v_fee, 0, v_accepts_cash, v_pay_ids,
      v_hosted_venue_id, v_approval_status, v_covering_booking,
      v_place_name, v_place_addr, v_place_city,
      v_lat, v_lng, v_notes, v_offer_mins,
      case when v_deadline is not null then v_deadline + make_interval(days => v_i * 7) else null end,
      v_published, 'open', 'everyone', v_user
    )
    returning * into v_row;
    if v_first_id is null then
      v_first_id := v_row.id;
    end if;
  end loop;

  select * into v_row from public.open_plays where id = v_first_id;
  return to_jsonb(v_row);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Player-hosted detail, join, manager-by-email, Rally watch, and moderation
-- ---------------------------------------------------------------------------

create or replace function public.join_player_hosted_open_play(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_existing public.open_play_registrations;
  v_occupied integer;
  v_status text;
  v_hold timestamptz := null;
  v_pos integer := null;
  v_reg public.open_play_registrations;
begin
  if v_user is null then
    raise exception 'Please sign in to join this session.' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for Open Play events.' using errcode = '42501';
  end if;

  select * into v_op from public.open_plays where id = p_open_play_id for update;
  if not found or v_op.host_user_id is null or v_op.hidden_by_platform then
    raise exception 'Open play session not found.' using errcode = 'P0002';
  end if;
  if v_op.status <> 'open' then
    raise exception 'This session is no longer open for registration.' using errcode = '22023';
  end if;
  if v_op.hosted_venue_id is not null and v_op.venue_approval_status = 'pending' then
    raise exception 'This session is waiting for the club to approve the venue before players can join.' using errcode = '42501';
  end if;
  if v_op.hosted_venue_id is not null and v_op.venue_approval_status = 'declined' then
    raise exception 'This session was declined by the venue and is not open for registration.' using errcode = '42501';
  end if;

  select * into v_existing
  from public.open_play_registrations r
  where r.open_play_id = v_op.id
    and r.user_id = v_user
    and r.status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered')
  limit 1;
  if found then
    return to_jsonb(v_existing);
  end if;

  select count(*)::integer into v_occupied
  from public.open_play_registrations r
  where r.open_play_id = v_op.id
    and (
      r.status in ('confirmed', 'awaiting_confirmation')
      or (r.status = 'holding' and (r.hold_expires_at is null or r.hold_expires_at > now()))
      or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
    );

  if v_occupied >= v_op.capacity then
    v_status := 'waitlisted';
    select coalesce(max(r.waitlist_position), 0) + 1 into v_pos
    from public.open_play_registrations r
    where r.open_play_id = v_op.id and r.status = 'waitlisted';
  elsif coalesce(v_op.fee, 0) > 0 then
    v_status := 'holding';
    v_hold := now() + interval '15 minutes';
  else
    v_status := 'confirmed';
  end if;

  insert into public.open_play_registrations (
    club_id, open_play_id, member_id, user_id, status,
    fee_amount, platform_fee_php, hold_expires_at, waitlist_position,
    confirmed_at
  )
  values (
    null, v_op.id, null, v_user, v_status,
    coalesce(v_op.fee, 0), 0, v_hold, v_pos,
    case when v_status = 'confirmed' then now() else null end
  )
  returning * into v_reg;

  return to_jsonb(v_reg);
end;
$$;

create or replace function public.set_player_hosted_open_play_manager_by_email(
  p_open_play_id uuid,
  p_email text,
  p_can_confirm_payments boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_target uuid;
  v_count integer;
begin
  select * into v_op from public.open_plays where id = p_open_play_id;
  if not found or v_op.host_user_id is null then
    raise exception 'Hosted Open Play session not found.' using errcode = 'P0002';
  end if;
  if v_user is distinct from v_op.host_user_id then
    raise exception 'Only the event host can add managers.' using errcode = '42501';
  end if;

  select u.id into v_target
  from auth.users u
  where lower(u.email) = lower(btrim(coalesce(p_email, '')))
  limit 1;
  if v_target is null then
    raise exception 'No registered Brinely player found with that email.' using errcode = 'P0002';
  end if;
  if v_target = v_op.host_user_id then
    raise exception 'You are already the host of this event.' using errcode = '22023';
  end if;

  select count(*)::integer into v_count
  from public.open_play_managers om
  where om.open_play_id = v_op.id;
  if v_count >= 5 and not exists (
    select 1 from public.open_play_managers om where om.open_play_id = v_op.id and om.user_id = v_target
  ) then
    raise exception 'A session can have at most 5 session managers.' using errcode = '22023';
  end if;

  insert into public.open_play_managers (club_id, open_play_id, user_id, can_confirm_payments, assigned_by)
  values (null, v_op.id, v_target, coalesce(p_can_confirm_payments, false), v_user)
  on conflict (open_play_id, user_id) do update
    set can_confirm_payments = excluded.can_confirm_payments;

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
    )
    from public.open_play_managers om
    left join public.profiles p on p.id = om.user_id
    where om.open_play_id = v_op.id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.platform_set_open_play_hidden(
  p_open_play_id uuid,
  p_hidden boolean,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_row public.open_plays;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not private.is_platform_superadmin() then
    raise exception 'Platform superadmin access required.' using errcode = '42501';
  end if;
  update public.open_plays
  set hidden_by_platform = coalesce(p_hidden, false),
      hidden_reason = case when coalesce(p_hidden, false) then v_reason else null end,
      hidden_at = case when coalesce(p_hidden, false) then now() else null end,
      hidden_by = case when coalesce(p_hidden, false) then auth.uid() else null end
  where id = p_open_play_id
  returning * into v_row;
  if not found then
    raise exception 'Open play session not found.' using errcode = 'P0002';
  end if;

  perform private.platform_audit(
    case when p_hidden then 'open_play.platform_hide' else 'open_play.platform_unhide' end,
    v_row.club_id,
    jsonb_build_object('open_play_id', v_row.id, 'reason', v_reason)
  );
  return to_jsonb(v_row);
end;
$$;

-- Enforce counts_for_rating = false for player-hosted Rally sessions via trigger
create or replace function private.enforce_player_hosted_rally_unrated()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_host uuid;
begin
  select op.host_user_id into v_host
  from public.open_plays op
  where op.id = new.open_play_id;
  if v_host is not null then
    new.club_id := null;
    new.counts_for_rating := false;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_player_hosted_rally_unrated on public.open_play_rally_sessions;
create trigger trg_enforce_player_hosted_rally_unrated
  before insert or update on public.open_play_rally_sessions
  for each row execute function private.enforce_player_hosted_rally_unrated();

-- ---------------------------------------------------------------------------
-- 7b. Player-hosted read RPCs & Rally Watch by ID
-- ---------------------------------------------------------------------------

create or replace function public.list_my_hosted_open_plays()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(
      to_jsonb(op) || jsonb_build_object(
        'is_player_hosted', true,
        'host_display_name', private.public_roster_display_name(p.full_name, p.nickname, 'display_name'),
        'venue_name', coalesce(v.name, op.custom_place_name),
        'platform_fee_php', 0,
        'total_fee', greatest(0, coalesce(op.fee, 0)),
        'confirmed_seats', (
          select count(*)::integer from public.open_play_registrations r
          where r.open_play_id = op.id and r.status = 'confirmed'
        ),
        'occupied_seats', (
          select count(*)::integer from public.open_play_registrations r
          where r.open_play_id = op.id
            and (
              r.status in ('confirmed', 'awaiting_confirmation')
              or (r.status = 'holding' and (r.hold_expires_at is null or r.hold_expires_at > now()))
              or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
            )
        ),
        'waitlist_count', (
          select count(*)::integer from public.open_play_registrations r
          where r.open_play_id = op.id and r.status = 'waitlisted'
        ),
        'pending_payment_count', (
          select count(*)::integer from public.open_play_registrations r
          where r.open_play_id = op.id and r.status = 'awaiting_confirmation'
        ),
        'can_confirm_payments', (
          op.host_user_id = v_user
          or exists (
            select 1 from public.open_play_managers om
            where om.open_play_id = op.id and om.user_id = v_user and om.can_confirm_payments
          )
        )
      )
      order by op.start_at asc
    )
    from public.open_plays op
    left join public.profiles p on p.id = op.host_user_id
    left join public.venues v on v.id = op.hosted_venue_id
    where op.host_user_id is not null
      and (
        op.host_user_id = v_user
        or exists (
          select 1 from public.open_play_managers om
          where om.open_play_id = op.id and om.user_id = v_user
        )
      )
      and (op.end_at >= now() - interval '24 hours' or op.status = 'open')
  ), '[]'::jsonb);
end;
$$;

create or replace function public.player_hosted_open_play_detail(p_open_play_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_is_super boolean := private.is_platform_superadmin();
  v_is_owner boolean;
  v_can_manage boolean;
  v_host_name text;
  v_venue jsonb;
  v_roster jsonb;
  v_waitlist jsonb;
  v_my_reg jsonb;
  v_payment_methods jsonb := '[]'::jsonb;
  v_regs jsonb := null;
  v_confirmed integer;
  v_occupied integer;
begin
  select * into v_op from public.open_plays op
  where op.id = p_open_play_id and op.host_user_id is not null;
  if not found then
    return null;
  end if;

  v_is_owner := v_user is not null and v_op.host_user_id = v_user;
  v_can_manage := v_is_owner or (
    v_user is not null and exists (
      select 1 from public.open_play_managers om
      where om.open_play_id = v_op.id and om.user_id = v_user
    )
  );

  if (v_op.hidden_by_platform or not coalesce(v_op.is_published, true))
     and not v_can_manage and not v_is_super then
    return null;
  end if;
  if v_op.hosted_venue_id is not null
     and v_op.venue_approval_status <> 'approved'
     and not v_can_manage
     and not v_is_super
     and not exists (
       select 1 from public.venues v
       where v.id = v_op.hosted_venue_id
         and private.current_club_role(v.club_id) = 'admin'::public.user_role
     ) then
    return null;
  end if;

  select private.public_roster_display_name(p.full_name, p.nickname, 'display_name')
  into v_host_name
  from public.profiles p where p.id = v_op.host_user_id;

  if v_op.hosted_venue_id is not null then
    select jsonb_build_object(
      'id', v.id, 'name', v.name, 'address', v.address,
      'city', v.city, 'latitude', v.latitude, 'longitude', v.longitude
    )
    into v_venue
    from public.venues v where v.id = v_op.hosted_venue_id;
  else
    v_venue := jsonb_build_object(
      'id', v_op.id,
      'name', coalesce(v_op.custom_place_name, 'Open floor'),
      'address', v_op.custom_place_address,
      'city', v_op.custom_place_city,
      'latitude', v_op.custom_place_lat,
      'longitude', v_op.custom_place_lng
    );
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'display_name', private.public_roster_display_name(coalesce(p.full_name, r.guest_name), p.nickname, p.open_play_roster_visibility),
      'photo_path', case when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null else p.photo_path end,
      'is_anonymous', coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden',
      'joined_at', coalesce(r.confirmed_at, r.created_at)
    )
    order by coalesce(r.confirmed_at, r.created_at) asc
  ), '[]'::jsonb)
  into v_roster
  from public.open_play_registrations r
  left join public.profiles p on p.id = r.user_id
  where r.open_play_id = v_op.id and r.status = 'confirmed';

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'display_name', private.public_roster_display_name(coalesce(p.full_name, r.guest_name), p.nickname, p.open_play_roster_visibility),
      'photo_path', case when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null else p.photo_path end,
      'is_anonymous', coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden',
      'joined_at', r.created_at
    )
    order by coalesce(r.waitlist_position, 999) asc, r.created_at asc
  ), '[]'::jsonb)
  into v_waitlist
  from public.open_play_registrations r
  left join public.profiles p on p.id = r.user_id
  where r.open_play_id = v_op.id and r.status = 'waitlisted';

  if v_user is not null then
    select to_jsonb(r) into v_my_reg
    from public.open_play_registrations r
    where r.open_play_id = v_op.id and r.user_id = v_user
    order by case when r.status in ('holding', 'awaiting_confirmation', 'confirmed', 'waitlisted', 'offered') then 0 else 1 end, r.created_at desc
    limit 1;

    if v_can_manage
       or (
         v_my_reg is not null
         and (v_my_reg ->> 'status') in ('holding', 'offered')
         and coalesce(v_op.fee, 0) > 0
       ) then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', pm.id,
          'label', pm.label,
          'account_name', pm.account_name,
          'account_number', pm.account_number,
          'qr_url', case when pm.qr_bytes is not null then 'data:' || coalesce(pm.qr_content_type, 'image/png') || ';base64,' || encode(pm.qr_bytes, 'base64') else null end
        )
        order by pm.created_at asc
      ), '[]'::jsonb)
      into v_payment_methods
      from public.player_payment_methods pm
      where pm.id = any(v_op.host_payment_method_ids)
        and pm.user_id = v_op.host_user_id
        and pm.is_active;
    end if;
  end if;

  if v_can_manage then
    select coalesce(jsonb_agg(
      to_jsonb(r) || jsonb_build_object(
        'member_name', coalesce(p.full_name, r.guest_name, 'Player'),
        'member_code', case when r.guest_name is not null then 'Guest' else '' end
      )
      order by r.created_at asc
    ), '[]'::jsonb)
    into v_regs
    from public.open_play_registrations r
    left join public.profiles p on p.id = r.user_id
    where r.open_play_id = v_op.id;
  end if;

  select count(*)::integer into v_confirmed
  from public.open_play_registrations r
  where r.open_play_id = v_op.id and r.status = 'confirmed';

  select count(*)::integer into v_occupied
  from public.open_play_registrations r
  where r.open_play_id = v_op.id
    and (
      r.status in ('confirmed', 'awaiting_confirmation')
      or (r.status = 'holding' and (r.hold_expires_at is null or r.hold_expires_at > now()))
      or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at > now()))
    );

  return jsonb_build_object(
    'club', jsonb_build_object('id', '', 'slug', '', 'name', 'Community Open Play', 'logo_url', null),
    'venue', v_venue,
    'session', jsonb_build_object(
      'id', v_op.id,
      'club_id', v_op.club_id,
      'venue_id', v_op.venue_id,
      'hosted_venue_id', v_op.hosted_venue_id,
      'venue_approval_status', v_op.venue_approval_status,
      'venue_approval_reason', v_op.venue_approval_reason,
      'custom_place_name', v_op.custom_place_name,
      'custom_place_address', v_op.custom_place_address,
      'custom_place_city', v_op.custom_place_city,
      'custom_place_lat', v_op.custom_place_lat,
      'custom_place_lng', v_op.custom_place_lng,
      'title', v_op.title,
      'start_at', v_op.start_at,
      'end_at', v_op.end_at,
      'capacity', v_op.capacity,
      'fee', v_op.fee,
      'platform_fee_php', 0,
      'total_fee', greatest(0, coalesce(v_op.fee, 0)),
      'skill_level', v_op.skill_level,
      'skill_levels', v_op.skill_levels,
      'skill_level_other', v_op.skill_level_other,
      'status', v_op.status,
      'notes', v_op.notes,
      'is_published', v_op.is_published,
      'signup_deadline', v_op.signup_deadline,
      'eligibility', v_op.eligibility,
      'waitlist_offer_minutes', v_op.waitlist_offer_minutes,
      'series_id', v_op.series_id,
      'accepts_cash', v_op.accepts_cash,
      'hidden_by_platform', v_op.hidden_by_platform,
      'hidden_reason', v_op.hidden_reason,
      'created_at', v_op.created_at,
      'is_player_hosted', true,
      'host_display_name', coalesce(v_host_name, 'Community host'),
      'confirmed_seats', v_confirmed,
      'occupied_seats', v_occupied,
      'seats_taken', v_occupied,
      'spots_left', greatest(v_op.capacity - v_occupied, 0),
      'waitlist_count', jsonb_array_length(v_waitlist),
      'can_confirm_payments', v_is_owner or (
        v_user is not null and exists (
          select 1 from public.open_play_managers om
          where om.open_play_id = v_op.id and om.user_id = v_user and om.can_confirm_payments
        )
      ),
      'registrations', v_regs
    ) || case
      when v_can_manage then jsonb_build_object('host_payment_method_ids', to_jsonb(v_op.host_payment_method_ids))
      else '{}'::jsonb
    end,
    'my_registration', v_my_reg,
    'payment_methods', v_payment_methods,
    'roster', v_roster,
    'public_waitlist', v_waitlist,
    'can_manage', v_can_manage,
    'is_host_owner', v_is_owner,
    'host_display_name', coalesce(v_host_name, 'Community host'),
    'is_player_hosted', true,
    'accepts_cash', v_op.accepts_cash,
    'hidden_by_platform', v_op.hidden_by_platform,
    'hidden_reason', v_op.hidden_reason,
    'registrations', v_regs
  );
end;
$$;

create or replace function public.platform_list_player_hosted_open_plays()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_platform_superadmin() then
    raise exception 'Platform superadmin access required.' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      to_jsonb(op) || jsonb_build_object(
        'is_player_hosted', true,
        'host_display_name', private.public_roster_display_name(p.full_name, p.nickname, 'display_name'),
        'venue_name', coalesce(v.name, op.custom_place_name),
        'platform_fee_php', 0,
        'total_fee', greatest(0, coalesce(op.fee, 0))
      )
      order by op.created_at desc
    )
    from public.open_plays op
    left join public.profiles p on p.id = op.host_user_id
    left join public.venues v on v.id = op.hosted_venue_id
    where op.host_user_id is not null
  ), '[]'::jsonb);
end;
$$;

create or replace function public.public_rally_watch_by_id(p_open_play_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
begin
  select * into v_op from public.open_plays op
  where op.id = p_open_play_id
    and op.host_user_id is not null
    and coalesce(op.is_published, true)
    and not op.hidden_by_platform
    and (op.hosted_venue_id is null or op.venue_approval_status = 'approved')
    and op.status <> 'cancelled';
  if not found then
    return null;
  end if;
  return private.rally_payload(v_op.id, true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7c. Club Admin review RPCs for player-hosted venue requests
-- ---------------------------------------------------------------------------

create or replace function public.club_list_hosted_venue_requests(p_venue_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid := private.current_club_id();
begin
  if v_club_id is null then
    raise exception 'Select a club first.' using errcode = '42501';
  end if;
  if not private.is_platform_superadmin()
     and private.current_club_role(v_club_id) is distinct from 'admin'::public.user_role then
    raise exception 'Only club admins can review venue requests.' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      to_jsonb(op) || jsonb_build_object(
        'is_player_hosted', true,
        'host_display_name', private.public_roster_display_name(p.full_name, p.nickname, 'display_name'),
        'venue_name', v.name,
        'platform_fee_php', 0,
        'total_fee', greatest(0, coalesce(op.fee, 0)),
        'can_confirm_payments', false
      )
      order by case when op.venue_approval_status = 'pending' then 0 else 1 end asc, op.start_at asc
    )
    from public.open_plays op
    join public.venues v on v.id = op.hosted_venue_id
    left join public.profiles p on p.id = op.host_user_id
    where op.host_user_id is not null
      and v.club_id = v_club_id
      and (p_venue_id is null or v.id = p_venue_id)
      and op.status = 'open'
      and not op.hidden_by_platform
      and op.venue_approval_status in ('pending', 'declined')
  ), '[]'::jsonb);
end;
$$;

create or replace function public.club_decide_hosted_venue_request(
  p_open_play_id uuid,
  p_decision text,
  p_reason text default null,
  p_apply_to_series boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_op public.open_plays;
  v_venue public.venues;
  v_next_status text;
  v_reason text;
  v_affected integer := 0;
begin
  if v_user is null then
    raise exception 'Please sign in first.' using errcode = '42501';
  end if;
  if lower(btrim(coalesce(p_decision, ''))) not in ('approve', 'decline') then
    raise exception 'Decision must be approve or decline.' using errcode = '22023';
  end if;

  select * into v_op from public.open_plays
  where id = p_open_play_id and host_user_id is not null and hosted_venue_id is not null
  for update;
  if not found then
    raise exception 'Venue request not found.' using errcode = 'P0002';
  end if;

  select * into v_venue from public.venues where id = v_op.hosted_venue_id;
  if not found then
    raise exception 'Venue not found.' using errcode = 'P0002';
  end if;

  if not private.is_platform_superadmin()
     and private.current_club_role(v_venue.club_id) is distinct from 'admin'::public.user_role then
    raise exception 'Only an admin of this venue''s club can decide this request.' using errcode = '42501';
  end if;

  v_next_status := case when lower(btrim(p_decision)) = 'approve' then 'approved' else 'declined' end;
  v_reason := case when v_next_status = 'declined' then coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Declined by the club') else null end;

  update public.open_plays op
  set venue_approval_status = v_next_status,
      venue_approval_reason = v_reason,
      venue_approval_decided_at = now(),
      venue_approval_decided_by = v_user,
      venue_approved_by_booking_id = case when v_next_status = 'declined' then null else op.venue_approved_by_booking_id end
  where op.id = v_op.id
     or (
       coalesce(p_apply_to_series, false)
       and v_op.series_id is not null
       and op.series_id = v_op.series_id
       and op.hosted_venue_id = v_op.hosted_venue_id
       and op.host_user_id = v_op.host_user_id
       and op.venue_approval_status = 'pending'
     );
  get diagnostics v_affected = row_count;

  perform private.platform_audit(
    case when v_next_status = 'approved' then 'open_play.venue_request_approve' else 'open_play.venue_request_decline' end,
    v_venue.club_id,
    jsonb_build_object('open_play_id', v_op.id, 'venue_id', v_venue.id, 'affected_count', v_affected, 'reason', v_reason)
  );

  select * into v_op from public.open_plays where id = p_open_play_id;
  return to_jsonb(v_op);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7d. Live-mode parity for club_id IS NULL
-- ---------------------------------------------------------------------------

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
      r.user_id,
      r.guest_name,
      coalesce(r.confirmed_at, r.created_at) as joined_at
    from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.status = 'confirmed'

    union all

    select
      su.id as row_id,
      su.member_id,
      null::uuid as user_id,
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
        coalesce(m.full_name, p.full_name, c.guest_name),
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
    left join public.profiles p on p.id = coalesce(c.user_id, m.user_id)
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

create or replace function private.rally_sync_players_internal(p_rally_session_id uuid, p_open_play_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_added integer := 0;
  v_club uuid;
  v_season text := private.current_season_key(now());
begin
  select rs.club_id into v_club from public.open_play_rally_sessions rs where rs.id = p_rally_session_id;

  with inserted as (
    insert into public.open_play_rally_players (
      club_id, rally_session_id, registration_id, member_id, user_id,
      display_name, public_display_name, photo_path, skill_rating, is_active
    )
    select
      r.club_id,
      p_rally_session_id,
      r.id,
      r.member_id,
      coalesce(r.user_id, m.user_id),
      coalesce(m.full_name, p.full_name, r.guest_name, 'Walk-in guest'),
      private.public_roster_display_name(
        coalesce(m.full_name, p.full_name, r.guest_name),
        p.nickname,
        p.open_play_roster_visibility
      ),
      case when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null else p.photo_path end,
      coalesce(sr.rating, 1200),
      true
    from public.open_play_registrations r
    left join public.members m on m.club_id = r.club_id and m.id = r.member_id
    left join public.profiles p on p.id = coalesce(r.user_id, m.user_id)
    left join public.player_season_ratings sr on sr.user_id = coalesce(r.user_id, m.user_id) and sr.season_key = v_season
    where r.club_id is not distinct from v_club
      and r.open_play_id = p_open_play_id
      and r.status = 'confirmed'
      and not exists (
        select 1 from public.open_play_rally_players rp
        where rp.rally_session_id = p_rally_session_id and rp.registration_id = r.id
      )
    returning id
  )
  select count(*)::integer into v_added from inserted;

  return v_added;
end;
$$;

create or replace function private.rally_payload(p_open_play_id uuid, p_public boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_club jsonb;
  v_rs public.open_play_rally_sessions;
  v_courts jsonb := '[]'::jsonb;
  v_open_play_court_ids uuid[] := array[]::uuid[];
  v_players jsonb;
  v_matches jsonb;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    return null;
  end if;

  if v_op.club_id is not null then
    select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
    into v_club from public.clubs c where c.id = v_op.club_id;
  else
    v_club := jsonb_build_object('id', '', 'slug', '', 'name', 'Community Open Play');
  end if;

  select * into v_rs from public.open_play_rally_sessions rs where rs.open_play_id = v_op.id;

  if v_op.club_id is not null then
    if to_regclass('public.open_play_courts') is not null then
      execute
        'select coalesce(array_agg(opc.court_id order by opc.position asc, opc.created_at asc), array[]::uuid[])
         from public.open_play_courts opc
         where opc.open_play_id = $1 and opc.club_id = $2'
        into v_open_play_court_ids
        using v_op.id, v_op.club_id;
    end if;
    if coalesce(array_length(v_open_play_court_ids, 1), 0) = 0 and v_op.court_id is not null then
      v_open_play_court_ids := array[v_op.court_id];
    end if;

    select coalesce((
      select jsonb_agg(jsonb_build_object('id', ct.id, 'name', ct.name, 'status', ct.status::text) order by ct.name asc)
      from public.courts ct
      where ct.club_id = v_op.club_id
        and (v_op.venue_id is null or ct.venue_id = v_op.venue_id)
        and ct.status <> 'maintenance'::public.court_status
    ), '[]'::jsonb) into v_courts;
  end if;

  if v_rs.id is null then
    return jsonb_build_object(
      'club', v_club,
      'open_play_id', v_op.id,
      'open_play_title', v_op.title,
      'start_at', v_op.start_at,
      'end_at', v_op.end_at,
      'session', null,
      'open_play_court_ids', to_jsonb(v_open_play_court_ids),
      'available_courts', v_courts,
      'players', '[]'::jsonb,
      'matches', '[]'::jsonb
    );
  end if;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', rp.id,
        'rally_session_id', rp.rally_session_id,
        'registration_id', case when p_public then null else rp.registration_id end,
        'member_id', case when p_public then null else rp.member_id end,
        'user_id', case when p_public then null else rp.user_id end,
        'display_name', case when p_public then rp.public_display_name else rp.display_name end,
        'public_display_name', rp.public_display_name,
        'photo_path', rp.photo_path,
        'skill_rating', case when p_public then null else rp.skill_rating end,
        'is_active', rp.is_active,
        'games_played', rp.games_played,
        'wins', rp.wins,
        'losses', rp.losses,
        'points_for', rp.points_for,
        'points_against', rp.points_against,
        'score_diff', rp.points_for - rp.points_against,
        'point_ratio', private.point_ratio_value(rp.points_for, rp.points_against),
        'win_streak', rp.win_streak,
        'last_played_round', rp.last_played_round
      )
      order by
        rp.wins desc,
        (rp.points_for - rp.points_against) desc,
        private.point_ratio_sort_key(rp.points_for, rp.points_against) desc,
        rp.points_for desc,
        rp.games_played asc,
        rp.display_name asc
    )
    from public.open_play_rally_players rp
    where rp.rally_session_id = v_rs.id
  ), '[]'::jsonb) into v_players;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'rally_session_id', m.rally_session_id,
        'round_number', m.round_number,
        'court_id', m.court_id,
        'court_name', m.court_name,
        'status', m.status,
        'team_a_player_ids', to_jsonb(m.team_a_player_ids),
        'team_b_player_ids', to_jsonb(m.team_b_player_ids),
        'score_a', m.score_a,
        'score_b', m.score_b,
        'winner_side', m.winner_side,
        'started_at', m.started_at,
        'completed_at', m.completed_at,
        'live_scoring_mode', m.live_scoring_mode,
        'live_win_by_two', m.live_win_by_two,
        'live_score_a', m.live_score_a,
        'live_score_b', m.live_score_b,
        'live_serving_side', m.live_serving_side,
        'live_server_number', m.live_server_number,
        'live_history_count', jsonb_array_length(coalesce(m.live_history, '[]'::jsonb)),
        'live_started_at', m.live_started_at,
        'live_updated_at', m.live_updated_at,
        'target_points', m.target_points,
        'team_size', m.team_size,
        'ended_early', m.ended_early
      )
      order by case when m.status = 'playing' then 0 else 1 end, m.started_at desc, m.id desc
    )
    from public.open_play_rally_matches m
    where m.rally_session_id = v_rs.id
      and (not p_public or m.status <> 'voided')
  ), '[]'::jsonb) into v_matches;

  return jsonb_build_object(
    'club', v_club,
    'open_play_id', v_op.id,
    'open_play_title', v_op.title,
    'start_at', v_op.start_at,
    'end_at', v_op.end_at,
    'session', jsonb_build_object(
      'id', v_rs.id,
      'club_id', v_rs.club_id,
      'open_play_id', v_rs.open_play_id,
      'mode', v_rs.mode,
      'team_size', v_rs.team_size,
      'scoring_mode', v_rs.scoring_mode,
      'scoring_target', v_rs.scoring_target,
      'win_by_two', v_rs.win_by_two,
      'kotc_streak_cap', v_rs.kotc_streak_cap,
      'skill_balanced', v_rs.skill_balanced,
      'court_count', v_rs.court_count,
      'court_ids', to_jsonb(v_rs.court_ids),
      'status', v_rs.status,
      'counts_for_rating', v_rs.counts_for_rating,
      'started_at', v_rs.started_at,
      'ended_at', v_rs.ended_at
    ),
    'open_play_court_ids', to_jsonb(v_open_play_court_ids),
    'available_courts', v_courts,
    'players', v_players,
    'matches', v_matches
  );
end;
$$;

create or replace function public.list_public_open_plays(
  p_city text default null,
  p_skill_level text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_max_fee numeric default null,
  p_open_only boolean default false,
  p_club_slug text default null,
  p_limit integer default 60
)
returns jsonb
language sql stable security definer set search_path = ''
as $function$
  with params as (
    select
      nullif(lower(btrim(coalesce(p_city, ''))), '') as city_filter,
      nullif(lower(btrim(coalesce(p_skill_level, ''))), '') as skill_filter,
      p_date_from as date_from,
      p_date_to as date_to,
      case when p_max_fee is not null and p_max_fee >= 0 then p_max_fee else null end as max_fee,
      coalesce(p_open_only, false) as open_only,
      nullif(lower(btrim(coalesce(p_club_slug, ''))), '') as club_slug,
      greatest(1, least(coalesce(p_limit, 60), 120)) as row_limit
  ),
  candidates as (
    select
      op,
      c.id as club_id,
      c.slug as club_slug,
      c.name as club_name,
      cl.path as club_logo_path,
      v.id as venue_row_id,
      v.name as venue_name,
      v.address as venue_address,
      hv.id as hosted_venue_row_id,
      hv.name as hosted_venue_name,
      hv.address as hosted_venue_address,
      hv.latitude as hosted_venue_latitude,
      hv.longitude as hosted_venue_longitude,
      coalesce(v.city, a.city, hv.city, op.custom_place_city) as resolved_city,
      v.latitude as venue_latitude,
      v.longitude as venue_longitude,
      ct.id as court_row_id,
      ct.name as court_name,
      private.public_roster_display_name(hp.full_name, hp.nickname, 'display_name') as host_display_name,
      private.open_play_confirmed_count(op.id) as confirmed_count,
      private.open_play_occupied_count(op.id) as occupied_count,
      (select count(*)::integer
       from public.open_play_registrations r
       where r.open_play_id = op.id and r.status = 'waitlisted') as waitlist_count,
      (coalesce(op.fee, 0) + case when op.host_user_id is not null then 0 else coalesce(op.platform_fee_php, 0) end) as total_fee,
      (op.is_published
        and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
        and now() < op.start_at
        and (op.signup_deadline is null or now() <= op.signup_deadline)) as signup_open
    from public.open_plays op
    left join public.clubs c on c.id = op.club_id and c.is_active
    left join public.club_accounts a on a.club_id = c.id and a.status = 'active'
    left join public.club_logos cl on cl.club_id = c.id
    left join public.venues v on v.club_id = op.club_id and v.id = op.venue_id
    left join public.venues hv on hv.id = op.hosted_venue_id
    left join public.profiles hp on hp.id = op.host_user_id
    left join public.courts ct on ct.club_id = op.club_id and ct.id = op.court_id
    cross join params p
    where op.is_published
      and not op.hidden_by_platform
      and (
        (op.club_id is not null and c.id is not null and a.club_id is not null)
        or (op.host_user_id is not null and (op.hosted_venue_id is null or op.venue_approval_status = 'approved'))
      )
      and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
      and op.end_at >= now()
      and (p.city_filter is null or lower(btrim(coalesce(v.city, a.city, hv.city, op.custom_place_city, ''))) = p.city_filter)
      and (
        p.skill_filter is null
        or (
          p.skill_filter = 'all'
          and coalesce(array_length(op.skill_levels, 1), 0) = 0
          and op.skill_level = 'all'::public.skill_level
        )
        or (
          p.skill_filter <> 'all'
          and (
            p.skill_filter = any(op.skill_levels)
            or (coalesce(array_length(op.skill_levels, 1), 0) = 0 and lower(op.skill_level::text) = p.skill_filter)
          )
        )
      )
      and (p.date_from is null or (op.start_at at time zone 'Asia/Manila')::date >= p.date_from)
      and (p.date_to is null or (op.start_at at time zone 'Asia/Manila')::date <= p.date_to)
      and (p.max_fee is null or (coalesce(op.fee, 0) + case when op.host_user_id is not null then 0 else coalesce(op.platform_fee_php, 0) end) <= p.max_fee)
      and (p.club_slug is null or (c.slug is not null and lower(c.slug) = p.club_slug))
  ),
  filtered as (
    select cand.*
    from candidates cand
    cross join params p
    where (not p.open_only or (cand.signup_open and cand.occupied_count < (cand.op).capacity))
    order by (cand.op).start_at asc, (cand.op).id asc
    limit (select row_limit from params)
  )
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'club', case
          when (f.op).club_id is not null then jsonb_build_object(
            'id', f.club_id,
            'slug', f.club_slug,
            'name', f.club_name,
            'logo_path', f.club_logo_path
          )
          else jsonb_build_object(
            'id', '',
            'slug', '',
            'name', 'Community Open Play',
            'logo_path', null
          )
        end,
        'venue', case
          when f.venue_row_id is not null then jsonb_build_object(
            'id', f.venue_row_id,
            'name', f.venue_name,
            'address', f.venue_address,
            'city', f.resolved_city,
            'latitude', f.venue_latitude,
            'longitude', f.venue_longitude
          )
          when f.hosted_venue_row_id is not null then jsonb_build_object(
            'id', f.hosted_venue_row_id,
            'name', f.hosted_venue_name,
            'address', f.hosted_venue_address,
            'city', f.resolved_city,
            'latitude', f.hosted_venue_latitude,
            'longitude', f.hosted_venue_longitude
          )
          when (f.op).custom_place_name is not null then jsonb_build_object(
            'id', (f.op).id,
            'name', (f.op).custom_place_name,
            'address', (f.op).custom_place_address,
            'city', f.resolved_city,
            'latitude', (f.op).custom_place_lat,
            'longitude', (f.op).custom_place_lng
          )
          when f.resolved_city is not null and f.club_id is not null then jsonb_build_object(
            'id', f.club_id,
            'name', f.club_name,
            'address', null,
            'city', f.resolved_city,
            'latitude', null,
            'longitude', null
          )
          else null
        end,
        'session', jsonb_build_object(
          'id', (f.op).id,
          'club_id', (f.op).club_id,
          'club_slug', f.club_slug,
          'venue_id', (f.op).venue_id,
          'hosted_venue_id', (f.op).hosted_venue_id,
          'venue_approval_status', (f.op).venue_approval_status,
          'custom_place_name', (f.op).custom_place_name,
          'custom_place_address', (f.op).custom_place_address,
          'custom_place_city', (f.op).custom_place_city,
          'accepts_cash', (f.op).accepts_cash,
          'is_player_hosted', ((f.op).host_user_id is not null),
          'host_display_name', case when (f.op).host_user_id is not null then coalesce(f.host_display_name, 'Community host') else null end,
          'title', (f.op).title,
          'court_id', (f.op).court_id,
          'court_ids', to_jsonb(private.open_play_court_ids((f.op).id)),
          'courts', private.open_play_courts_json((f.op).id),
          'court', case
            when f.court_row_id is not null then jsonb_build_object('id', f.court_row_id, 'name', f.court_name)
            else null
          end,
          'start_at', (f.op).start_at,
          'end_at', (f.op).end_at,
          'capacity', (f.op).capacity,
          'fee', (f.op).fee,
          'platform_fee_php', case when (f.op).host_user_id is not null then 0 else (f.op).platform_fee_php end,
          'total_fee', f.total_fee,
          'skill_level', (f.op).skill_level,
          'skill_levels', (f.op).skill_levels,
          'skill_level_other', (f.op).skill_level_other,
          'status', case
            when (f.op).status = 'open'::public.open_play_status and f.occupied_count >= (f.op).capacity then 'full'
            else (f.op).status::text
          end,
          'notes', (f.op).notes,
          'is_published', (f.op).is_published,
          'signup_deadline', (f.op).signup_deadline,
          'eligibility', (f.op).eligibility,
          'waitlist_offer_minutes', (f.op).waitlist_offer_minutes,
          'signup_open', f.signup_open,
          'confirmed_seats', f.confirmed_count,
          'occupied_seats', f.occupied_count,
          'seats_taken', f.occupied_count,
          'spots_left', greatest((f.op).capacity - f.occupied_count, 0),
          'waitlist_count', f.waitlist_count,
          'created_at', (f.op).created_at
        ),
        'roster_preview', private.open_play_public_roster_json((f.op).id, 6)
      )
      order by (f.op).start_at asc, (f.op).id asc
    )
    from filtered f
  ), '[]'::jsonb);
$function$;

-- ---------------------------------------------------------------------------
-- 8. Ownership & grants
-- ---------------------------------------------------------------------------

alter function private.require_confirmed_email() owner to postgres;
alter function private.host_active_open_play_count(uuid) owner to postgres;
alter function private.normalize_place_name(text) owner to postgres;
alter function private.find_matching_brinely_place_name(text) owner to postgres;
alter function private.find_host_covering_booking(uuid, uuid, timestamptz, timestamptz) owner to postgres;
alter function private.host_has_venue_booking_on_date(uuid, uuid, timestamptz) owner to postgres;
alter function private.can_manage_open_play_session(uuid, uuid, uuid) owner to postgres;
alter function private.can_participate_open_play_chat(uuid, uuid, uuid) owner to postgres;
alter function private.enforce_player_hosted_rally_unrated() owner to postgres;
alter function private.open_play_public_roster_json(uuid, integer) owner to postgres;
alter function private.rally_sync_players_internal(uuid, uuid) owner to postgres;
alter function private.rally_payload(uuid, boolean) owner to postgres;

revoke all on function private.require_confirmed_email() from public, anon, authenticated, service_role;
revoke all on function private.host_active_open_play_count(uuid) from public, anon, authenticated, service_role;
revoke all on function private.normalize_place_name(text) from public, anon, authenticated, service_role;
revoke all on function private.find_matching_brinely_place_name(text) from public, anon, authenticated, service_role;
revoke all on function private.find_host_covering_booking(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.host_has_venue_booking_on_date(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.can_manage_open_play_session(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.can_participate_open_play_chat(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.enforce_player_hosted_rally_unrated() from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_roster_json(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function private.rally_sync_players_internal(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.rally_payload(uuid, boolean) from public, anon, authenticated, service_role;

alter function public.list_my_player_payment_methods() owner to postgres;
alter function public.save_my_player_payment_method(jsonb) owner to postgres;
alter function public.delete_my_player_payment_method(uuid) owner to postgres;
alter function public.list_my_host_bookable_venues(text, timestamptz, timestamptz) owner to postgres;
alter function public.save_player_hosted_open_play(jsonb) owner to postgres;
alter function public.join_player_hosted_open_play(uuid) owner to postgres;
alter function public.set_player_hosted_open_play_manager_by_email(uuid, text, boolean) owner to postgres;
alter function public.platform_set_open_play_hidden(uuid, boolean, text) owner to postgres;
alter function public.list_my_hosted_open_plays() owner to postgres;
alter function public.player_hosted_open_play_detail(uuid) owner to postgres;
alter function public.platform_list_player_hosted_open_plays() owner to postgres;
alter function public.public_rally_watch_by_id(uuid) owner to postgres;
alter function public.club_list_hosted_venue_requests(uuid) owner to postgres;
alter function public.club_decide_hosted_venue_request(uuid, text, text, boolean) owner to postgres;
alter function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) owner to postgres;

revoke all on function public.list_my_player_payment_methods() from public, anon, service_role;
revoke all on function public.save_my_player_payment_method(jsonb) from public, anon, service_role;
revoke all on function public.delete_my_player_payment_method(uuid) from public, anon, service_role;
revoke all on function public.list_my_host_bookable_venues(text, timestamptz, timestamptz) from public, anon, service_role;
revoke all on function public.save_player_hosted_open_play(jsonb) from public, anon, service_role;
revoke all on function public.join_player_hosted_open_play(uuid) from public, anon, service_role;
revoke all on function public.set_player_hosted_open_play_manager_by_email(uuid, text, boolean) from public, anon, service_role;
revoke all on function public.platform_set_open_play_hidden(uuid, boolean, text) from public, anon, service_role;
revoke all on function public.list_my_hosted_open_plays() from public, anon, service_role;
revoke all on function public.platform_list_player_hosted_open_plays() from public, anon, service_role;
revoke all on function public.club_list_hosted_venue_requests(uuid) from public, anon, service_role;
revoke all on function public.club_decide_hosted_venue_request(uuid, text, text, boolean) from public, anon, service_role;
revoke all on function public.player_hosted_open_play_detail(uuid) from public, service_role;
revoke all on function public.public_rally_watch_by_id(uuid) from public, service_role;
revoke all on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) from public, service_role;

grant execute on function public.list_my_player_payment_methods() to authenticated;
grant execute on function public.save_my_player_payment_method(jsonb) to authenticated;
grant execute on function public.delete_my_player_payment_method(uuid) to authenticated;
grant execute on function public.list_my_host_bookable_venues(text, timestamptz, timestamptz) to authenticated;
grant execute on function public.save_player_hosted_open_play(jsonb) to authenticated;
grant execute on function public.join_player_hosted_open_play(uuid) to authenticated;
grant execute on function public.set_player_hosted_open_play_manager_by_email(uuid, text, boolean) to authenticated;
grant execute on function public.platform_set_open_play_hidden(uuid, boolean, text) to authenticated;
grant execute on function public.list_my_hosted_open_plays() to authenticated;
grant execute on function public.platform_list_player_hosted_open_plays() to authenticated;
grant execute on function public.club_list_hosted_venue_requests(uuid) to authenticated;
grant execute on function public.club_decide_hosted_venue_request(uuid, text, text, boolean) to authenticated;
grant execute on function public.player_hosted_open_play_detail(uuid) to anon, authenticated;
grant execute on function public.public_rally_watch_by_id(uuid) to anon, authenticated;
grant execute on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) to anon, authenticated;
