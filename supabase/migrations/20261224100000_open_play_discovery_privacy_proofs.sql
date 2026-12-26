-- Phase 1 Open Play upgrades:
--   1. Public "Open play near you" cross-club directory (list_public_open_plays).
--   2. Privacy-aware "Who's in" roster on open play sessions + profile visibility toggle
--      (profiles.open_play_roster_visibility, set_my_open_play_privacy).
--   3. Optional payment-proof receipt screenshots stored as bytea in the closed
--      public.event_payment_proofs table (matching PR #108's platform_fee_payment_proofs)
--      so database backups stay complete without extra Storage buckets.
--
-- Safety & invariants:
--   * Additive only: preserves all earlier migrations, 3-arg payment submission RPC
--     signatures (no PostgREST overload ambiguity), and the reservation-write pause.
--   * No ALTER TYPE calls, no direct table grants, every function uses search_path = ''.
--   * Public roster never exposes email, phone, member_code, user_id, member_id, or full surname.
--   * Payment proofs are stored in a closed table (RLS enabled, no API grants): only the
--     uploader/player, active staff at the venue, club admin, or a platform superadmin may
--     read a proof through public.get_event_payment_proof(uuid).

-- ---------------------------------------------------------------------------
-- 1. Prerequisites
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.open_play_registrations') is null
     or to_regclass('public.club_tournament_registrations') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.club_logos') is null
     or to_regprocedure('private.tidy_name(text)') is null
     or to_regprocedure('private.open_play_public_payload(uuid, uuid, uuid)') is null
     or to_regprocedure('private.open_play_confirmed_count(uuid)') is null
     or to_regprocedure('private.open_play_occupied_count(uuid)') is null
     or to_regprocedure('private.open_play_registration_json(uuid)') is null
     or to_regprocedure('private.tournament_registration_json(uuid)') is null
     or to_regprocedure('public.staff_list_pending_event_payments(uuid)') is null
     or to_regprocedure('public.member_submit_open_play_payment(uuid, text, uuid)') is null
     or to_regprocedure('public.member_submit_tournament_payment(uuid, text, uuid)') is null
     or to_regprocedure('private.platform_fee_picture(text, integer, text, text)') is null
     or to_regprocedure('private.platform_fee_picture_type(bytea)') is null
     or to_regprocedure('private.platform_fee_picture_base64(bytea)') is null then
    raise exception 'Required prerequisites missing before 20261224100000_open_play_discovery_privacy_proofs.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Profile privacy toggle & public display name formatter
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists open_play_roster_visibility text not null default 'display_name'
    constraint profiles_open_play_roster_visibility_check
      check (open_play_roster_visibility in ('display_name', 'hidden'));

comment on column public.profiles.open_play_roster_visibility is
  'Controls how the player appears on public Open Play "Who''s in" rosters: display_name (nickname or first name + last initial) or hidden (Anonymous player).';

create or replace function private.public_roster_display_name(
  p_full_name text,
  p_nickname text,
  p_visibility text
)
returns text
language plpgsql immutable security definer set search_path = ''
as $$
declare
  v_nick text;
  v_full text;
  v_parts text[];
  v_count integer;
begin
  if coalesce(p_visibility, 'display_name') = 'hidden' then
    return 'Anonymous player';
  end if;

  v_nick := nullif(private.tidy_name(p_nickname), '');
  if v_nick is not null then
    return v_nick;
  end if;

  v_full := nullif(private.tidy_name(p_full_name), '');
  if v_full is null then
    return 'Player';
  end if;

  v_parts := regexp_split_to_array(v_full, ' ');
  v_count := array_length(v_parts, 1);
  if v_count is null or v_count <= 1 then
    return v_full;
  end if;

  return v_parts[1] || ' ' || left(v_parts[v_count], 1) || '.';
end;
$$;

create or replace function public.set_my_open_play_privacy(p_visibility text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_vis text := lower(btrim(coalesce(p_visibility, '')));
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  if v_vis not in ('display_name', 'hidden') then
    raise exception 'Choose display_name or hidden' using errcode = '22023';
  end if;

  update public.profiles
  set open_play_roster_visibility = v_vis
  where id = v_user;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Public "Who's in" roster helper & updated open play detail payload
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
      coalesce(r.confirmed_at, r.created_at) as joined_at
    from public.open_play_registrations r
    where r.open_play_id = p_open_play_id
      and r.status = 'confirmed'

    union all

    select
      su.id as row_id,
      su.member_id,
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
      private.public_roster_display_name(m.full_name, p.nickname, p.open_play_roster_visibility) as display_name,
      case
        when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null
        else p.photo_path
      end as photo_path,
      (coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden') as is_anonymous
    from combined c
    join public.members m on m.id = c.member_id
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

-- Preserves all existing keys while adding privacy-aware 'roster' array.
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
    'payment_methods', v_payment_methods,
    'roster', private.open_play_public_roster_json(v_op.id, 64)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Cross-club public Open Play directory RPC (open to visitors)
-- ---------------------------------------------------------------------------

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
as $$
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
      coalesce(v.city, a.city) as resolved_city,
      v.latitude as venue_latitude,
      v.longitude as venue_longitude,
      ct.id as court_row_id,
      ct.name as court_name,
      private.open_play_confirmed_count(op.id) as confirmed_count,
      private.open_play_occupied_count(op.id) as occupied_count,
      (select count(*)::integer
       from public.open_play_registrations r
       where r.open_play_id = op.id and r.status = 'waitlisted') as waitlist_count,
      (coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0)) as total_fee,
      (op.is_published
        and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
        and now() < op.start_at
        and (op.signup_deadline is null or now() <= op.signup_deadline)) as signup_open
    from public.open_plays op
    join public.clubs c on c.id = op.club_id and c.is_active
    join public.club_accounts a on a.club_id = c.id and a.status = 'active'
    left join public.club_logos cl on cl.club_id = c.id
    left join public.venues v on v.club_id = op.club_id and v.id = op.venue_id
    left join public.courts ct on ct.club_id = op.club_id and ct.id = op.court_id
    cross join params p
    where op.is_published
      and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
      and op.end_at >= now()
      and (p.city_filter is null or lower(btrim(coalesce(v.city, a.city, ''))) = p.city_filter)
      and (p.skill_filter is null or lower(op.skill_level::text) = p.skill_filter)
      and (p.date_from is null or (op.start_at at time zone 'Asia/Manila')::date >= p.date_from)
      and (p.date_to is null or (op.start_at at time zone 'Asia/Manila')::date <= p.date_to)
      and (p.max_fee is null or (coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0)) <= p.max_fee)
      and (p.club_slug is null or lower(c.slug) = p.club_slug)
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
        'club', jsonb_build_object(
          'id', f.club_id,
          'slug', f.club_slug,
          'name', f.club_name,
          'logo_path', f.club_logo_path
        ),
        'venue', case
          when f.venue_row_id is not null then jsonb_build_object(
            'id', f.venue_row_id,
            'name', f.venue_name,
            'address', f.venue_address,
            'city', f.resolved_city,
            'latitude', f.venue_latitude,
            'longitude', f.venue_longitude
          )
          when f.resolved_city is not null then jsonb_build_object(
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
          'title', (f.op).title,
          'court_id', (f.op).court_id,
          'court', case
            when f.court_row_id is not null then jsonb_build_object('id', f.court_row_id, 'name', f.court_name)
            else null
          end,
          'start_at', (f.op).start_at,
          'end_at', (f.op).end_at,
          'capacity', (f.op).capacity,
          'fee', (f.op).fee,
          'platform_fee_php', (f.op).platform_fee_php,
          'total_fee', f.total_fee,
          'skill_level', (f.op).skill_level,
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
$$;

-- ---------------------------------------------------------------------------
-- 5. Closed event_payment_proofs table (bytea, matching PR #108) & RPCs
-- ---------------------------------------------------------------------------

create table if not exists public.event_payment_proofs (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  kind text not null constraint event_payment_proofs_kind_check
    check (kind in ('open_play', 'tournament')),
  open_play_registration_id uuid unique references public.open_play_registrations (id) on delete cascade,
  tournament_registration_id uuid unique references public.club_tournament_registrations (id) on delete cascade,
  uploaded_by uuid references auth.users (id) on delete set null,
  image bytea not null constraint event_payment_proofs_image_size_check
    check (octet_length(image) between 1 and 512000),
  mime_type text not null constraint event_payment_proofs_mime_check
    check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  sha256 text not null generated always as (encode(pg_catalog.sha256(image), 'hex')) stored,
  created_at timestamptz not null default clock_timestamp(),
  constraint event_payment_proofs_target_check check (
    (kind = 'open_play' and open_play_registration_id is not null and tournament_registration_id is null)
    or (kind = 'tournament' and tournament_registration_id is not null and open_play_registration_id is null)
  )
);

create index if not exists event_payment_proofs_club_id
  on public.event_payment_proofs (club_id);
create index if not exists event_payment_proofs_uploaded_by
  on public.event_payment_proofs (uploaded_by);

alter table public.event_payment_proofs enable row level security;
revoke all on table public.event_payment_proofs from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.event_payment_proofs;
create policy no_direct_api_access on public.event_payment_proofs
  as restrictive for all to anon, authenticated using (false) with check (false);

create or replace function private.keep_event_payment_proof()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Deleting a parent registration cascades here once the registration row is gone.
  if tg_op = 'DELETE' then
    if old.kind = 'open_play' and not exists (
      select 1 from public.open_play_registrations r where r.id = old.open_play_registration_id
    ) then
      return old;
    end if;
    if old.kind = 'tournament' and not exists (
      select 1 from public.club_tournament_registrations r where r.id = old.tournament_registration_id
    ) then
      return old;
    end if;
  end if;
  -- Deleting the account that sent it only clears uploaded_by; the club keeps the receipt.
  -- sha256 is generated, so it is still empty in a before trigger.
  if tg_op = 'UPDATE' and new.uploaded_by is null
     and to_jsonb(new) - '{uploaded_by,sha256}'::text[] = to_jsonb(old) - '{uploaded_by,sha256}'::text[] then
    return new;
  end if;
  raise exception 'A sent proof of payment cannot be changed or deleted' using errcode = '55000';
end;
$$;

drop trigger if exists event_payment_proofs_kept on public.event_payment_proofs;
create trigger event_payment_proofs_kept
before delete or update on public.event_payment_proofs
for each row execute function private.keep_event_payment_proof();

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
      return private.can_operate_venue(v_proof.club_id, v_venue_id) is true;
    end if;
    return false;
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

create or replace function public.get_event_payment_proof(p_proof_id uuid)
returns table (mime_type text, image_base64 text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Please sign in to view this receipt' using errcode = '42501';
  end if;
  if not private.can_view_event_payment_proof(p_proof_id) then
    raise exception 'You do not have permission to view this receipt' using errcode = '42501';
  end if;

  return query
  select p.mime_type, private.platform_fee_picture_base64(p.image)
  from public.event_payment_proofs p
  where p.id = p_proof_id;
end;
$$;

-- Expose payment proof id (as payment_proof_path) in registration JSON payloads & unified desk queue.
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
    'payment_proof_path', p.id::text,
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
  left join public.event_payment_proofs p on p.tournament_registration_id = r.id
  where r.id = p_reg_id;
$$;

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
        'payment_proof_path', p.id::text,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.open_play_registrations r
      join public.open_plays op on op.id = r.open_play_id and op.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      left join public.event_payment_proofs p on p.open_play_registration_id = r.id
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
        'payment_proof_path', p.id::text,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.club_tournament_registrations r
      join public.club_tournaments t on t.id = r.tournament_id and t.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      left join public.members m2 on m2.id = r.partner_member_id and m2.club_id = r.club_id
      left join public.event_payment_proofs p on p.tournament_registration_id = r.id
      where r.club_id = v_club
        and r.status = 'awaiting_confirmation'
        and (p_venue_id is null or t.venue_id = p_venue_id)
        and (v_role = 'admin'::public.user_role or t.venue_id is null or private.can_operate_venue(v_club, t.venue_id))
    ) combined
  ), '[]'::jsonb);
end;
$$;

-- Non-overloaded payment submission RPCs accepting an optional base64 receipt screenshot (<= 500 KB).
create or replace function public.member_submit_open_play_payment_with_proof(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null,
  p_proof_base64 text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_proof text := nullif(btrim(coalesce(p_proof_base64, '')), '');
  v_image bytea;
  v_reg public.open_play_registrations;
  v_res jsonb;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;

  if v_proof is not null then
    v_image := private.platform_fee_picture(v_proof, 512000, 'receipt screenshot', '500 KB');
  end if;

  v_res := public.member_submit_open_play_payment(p_registration_id, p_payment_reference, p_payment_method_id);

  if v_image is not null then
    select * into v_reg
    from public.open_play_registrations r
    where r.id = p_registration_id;

    insert into public.event_payment_proofs (
      club_id, kind, open_play_registration_id, uploaded_by, image, mime_type
    )
    values (
      v_reg.club_id, 'open_play', v_reg.id, v_user, v_image, private.platform_fee_picture_type(v_image)
    );
    v_res := private.open_play_registration_json(p_registration_id);
  end if;

  return v_res;
end;
$$;

create or replace function public.member_submit_tournament_payment_with_proof(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null,
  p_proof_base64 text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_proof text := nullif(btrim(coalesce(p_proof_base64, '')), '');
  v_image bytea;
  v_reg public.club_tournament_registrations;
  v_res jsonb;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;

  if v_proof is not null then
    v_image := private.platform_fee_picture(v_proof, 512000, 'receipt screenshot', '500 KB');
  end if;

  v_res := public.member_submit_tournament_payment(p_registration_id, p_payment_reference, p_payment_method_id);

  if v_image is not null then
    select * into v_reg
    from public.club_tournament_registrations r
    where r.id = p_registration_id;

    insert into public.event_payment_proofs (
      club_id, kind, tournament_registration_id, uploaded_by, image, mime_type
    )
    values (
      v_reg.club_id, 'tournament', v_reg.id, v_user, v_image, private.platform_fee_picture_type(v_image)
    );
    v_res := private.tournament_registration_json(p_registration_id);
  end if;

  return v_res;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.public_roster_display_name(text, text, text) owner to postgres;
alter function private.open_play_public_roster_json(uuid, integer) owner to postgres;
alter function private.open_play_public_payload(uuid, uuid, uuid) owner to postgres;
alter function private.open_play_registration_json(uuid) owner to postgres;
alter function private.tournament_registration_json(uuid) owner to postgres;
alter function private.keep_event_payment_proof() owner to postgres;
alter function private.can_view_event_payment_proof(uuid) owner to postgres;

alter function public.set_my_open_play_privacy(text) owner to postgres;
alter function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) owner to postgres;
alter function public.get_event_payment_proof(uuid) owner to postgres;
alter function public.staff_list_pending_event_payments(uuid) owner to postgres;
alter function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) owner to postgres;
alter function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) owner to postgres;

revoke all on function private.public_roster_display_name(text, text, text) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_roster_json(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_payload(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.keep_event_payment_proof() from public, anon, authenticated, service_role;
revoke all on function private.can_view_event_payment_proof(uuid) from public, anon, authenticated, service_role;

revoke all on function public.set_my_open_play_privacy(text) from public, anon, service_role;
grant execute on function public.set_my_open_play_privacy(text) to authenticated;

revoke all on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) from public, service_role;
grant execute on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) to anon, authenticated;

revoke all on function public.get_event_payment_proof(uuid) from public, anon, service_role;
grant execute on function public.get_event_payment_proof(uuid) to authenticated;

revoke all on function public.staff_list_pending_event_payments(uuid) from public, anon, service_role;
grant execute on function public.staff_list_pending_event_payments(uuid) to authenticated;

revoke all on function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) to authenticated;

revoke all on function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) to authenticated;

comment on table public.event_payment_proofs is
  'Optional receipt screenshot sent with an open play or tournament payment. Never changed; read through get_event_payment_proof.';
