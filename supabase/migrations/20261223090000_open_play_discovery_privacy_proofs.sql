-- Phase 1 Open Play upgrades:
--   1. Public "Open play near you" cross-club directory (list_public_open_plays).
--   2. Privacy-aware "Who's in" roster on open play sessions + profile visibility toggle
--      (profiles.open_play_roster_visibility, set_my_open_play_privacy).
--   3. Optional payment-proof receipt screenshots in private Storage bucket
--      'event-payment-proofs' for Open Play and Tournament payment holds.
--
-- Safety & invariants:
--   * Additive only: preserves all earlier migrations, 3-arg payment submission RPC
--     signatures (no PostgREST overload ambiguity), and the reservation-write pause.
--   * No ALTER TYPE calls, no direct table grants, every function uses search_path = ''.
--   * Public roster never exposes email, phone, member_code, user_id, member_id, or full surname.
--   * Payment proof bucket is PRIVATE (public = false): only the uploader, active staff/admin
--     of the path's club, or a platform superadmin may read a proof object.
--   * Future staging/production release packages must add 'event-payment-proofs' to
--     knownStorageBuckets in scripts/club-platform-staging.mjs.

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
     or to_regprocedure('public.member_submit_tournament_payment(uuid, text, uuid)') is null then
    raise exception 'Required prerequisites missing before 20261223090000_open_play_discovery_privacy_proofs.sql';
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
language plpgsql immutable set search_path = ''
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
    select *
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
-- 5. Private payment-proof Storage bucket, columns & RPCs
-- ---------------------------------------------------------------------------

create or replace function private.is_own_payment_proof(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null
     and coalesce(p_name, '') ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
       || auth.uid()::text
       || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$');
$$;

create or replace function private.payment_proof_folder_has_room()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null
     and (
       select count(*)
       from storage.objects o
       where o.bucket_id = 'event-payment-proofs'
         and o.name like '%/' || auth.uid()::text || '/%'
     ) < 50;
$$;

create or replace function private.can_view_payment_proof(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_parts text[];
  v_club_id uuid;
begin
  if auth.uid() is null then
    return false;
  end if;
  if private.is_own_payment_proof(p_name) then
    return true;
  end if;
  if private.is_platform_superadmin() then
    return true;
  end if;

  v_parts := regexp_match(
    coalesce(p_name, ''),
    '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'
  );
  if v_parts is null or array_length(v_parts, 1) < 1 then
    return false;
  end if;

  v_club_id := v_parts[1]::uuid;
  return private.current_club_role(v_club_id) in ('staff'::public.user_role, 'admin'::public.user_role);
end;
$$;

-- PRIVATE bucket: receipts are never publicly accessible.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('event-payment-proofs', 'event-payment-proofs', false, 5242880, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists event_payment_proofs_owner_upload on storage.objects;
drop policy if exists event_payment_proofs_authorized_select on storage.objects;
drop policy if exists event_payment_proofs_owner_delete on storage.objects;

create policy event_payment_proofs_owner_upload on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'event-payment-proofs'
    and private.is_own_payment_proof(name)
    and private.payment_proof_folder_has_room()
  );

create policy event_payment_proofs_authorized_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'event-payment-proofs'
    and private.can_view_payment_proof(name)
  );

create policy event_payment_proofs_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'event-payment-proofs'
    and private.is_own_payment_proof(name)
  );

alter table public.open_play_registrations
  add column if not exists payment_proof_path text
    constraint open_play_registrations_proof_path_check check (
      payment_proof_path is null
      or payment_proof_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'
    );

alter table public.club_tournament_registrations
  add column if not exists payment_proof_path text
    constraint club_tournament_registrations_proof_path_check check (
      payment_proof_path is null
      or payment_proof_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'
    );

-- Expose payment_proof_path in registration JSON payloads & unified desk queue.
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
    'payment_proof_path', r.payment_proof_path,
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
    'payment_proof_path', r.payment_proof_path,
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
  if v_club is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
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
        'payment_proof_path', r.payment_proof_path,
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
        'payment_proof_path', r.payment_proof_path,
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

-- Non-overloaded payment submission RPCs accepting an optional uploaded receipt proof path.
create or replace function public.member_submit_open_play_payment_with_proof(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null,
  p_payment_proof_path text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_proof text := nullif(btrim(coalesce(p_payment_proof_path, '')), '');
  v_reg public.open_play_registrations;
  v_res jsonb;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;

  v_res := public.member_submit_open_play_payment(p_registration_id, p_payment_reference, p_payment_method_id);

  if v_proof is not null then
    select * into v_reg
    from public.open_play_registrations r
    where r.id = p_registration_id;

    if v_proof !~ ('^' || v_reg.club_id::text || '/' || v_user::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$') then
      raise exception 'Invalid payment receipt path' using errcode = '22023';
    end if;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'event-payment-proofs'
        and o.name = v_proof
    ) then
      raise exception 'Upload the receipt screenshot first' using errcode = 'P0002';
    end if;

    update public.open_play_registrations
    set payment_proof_path = v_proof,
        updated_at = now()
    where id = p_registration_id;
    v_res := private.open_play_registration_json(p_registration_id);
  end if;

  return v_res;
end;
$$;

create or replace function public.member_submit_tournament_payment_with_proof(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null,
  p_payment_proof_path text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_proof text := nullif(btrim(coalesce(p_payment_proof_path, '')), '');
  v_reg public.club_tournament_registrations;
  v_res jsonb;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;

  v_res := public.member_submit_tournament_payment(p_registration_id, p_payment_reference, p_payment_method_id);

  if v_proof is not null then
    select * into v_reg
    from public.club_tournament_registrations r
    where r.id = p_registration_id;

    if v_proof !~ ('^' || v_reg.club_id::text || '/' || v_user::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$') then
      raise exception 'Invalid payment receipt path' using errcode = '22023';
    end if;
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'event-payment-proofs'
        and o.name = v_proof
    ) then
      raise exception 'Upload the receipt screenshot first' using errcode = 'P0002';
    end if;

    update public.club_tournament_registrations
    set payment_proof_path = v_proof,
        updated_at = now()
    where id = p_registration_id;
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
alter function private.is_own_payment_proof(text) owner to postgres;
alter function private.payment_proof_folder_has_room() owner to postgres;
alter function private.can_view_payment_proof(text) owner to postgres;

alter function public.set_my_open_play_privacy(text) owner to postgres;
alter function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) owner to postgres;
alter function public.staff_list_pending_event_payments(uuid) owner to postgres;
alter function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) owner to postgres;
alter function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) owner to postgres;

revoke all on function private.public_roster_display_name(text, text, text) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_roster_json(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function private.open_play_public_payload(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_registration_json(uuid) from public, anon, authenticated, service_role;

-- Storage policies evaluate as the caller, so signed-in users need EXECUTE on these checks.
revoke all on function private.is_own_payment_proof(text) from public, anon, service_role;
revoke all on function private.payment_proof_folder_has_room() from public, anon, service_role;
revoke all on function private.can_view_payment_proof(text) from public, anon, service_role;
grant execute on function private.is_own_payment_proof(text) to authenticated;
grant execute on function private.payment_proof_folder_has_room() to authenticated;
grant execute on function private.can_view_payment_proof(text) to authenticated;

revoke all on function public.set_my_open_play_privacy(text) from public, anon, service_role;
grant execute on function public.set_my_open_play_privacy(text) to authenticated;

revoke all on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) from public, service_role;
grant execute on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) to anon, authenticated;

revoke all on function public.staff_list_pending_event_payments(uuid) from public, anon, service_role;
grant execute on function public.staff_list_pending_event_payments(uuid) to authenticated;

revoke all on function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text) to authenticated;

revoke all on function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text) to authenticated;
