-- Hide or close a club (Notion: "Hide or close a club").
--
-- Hide: the club stays open for its members and anyone with its link, but it
--   disappears from the public lists (Find a court, featured clubs, Rent a
--   coach, the tournament lists and the open play directory).
-- Close: the club is suspended (club_accounts.status = 'suspended' and
--   clubs.is_active = false), exactly as the existing suspend did, so no new
--   bookings, joins or sign-ups reach it. Existing bookings, memberships and
--   platform-fee bills are left untouched.
-- Both need a reason and are written to the platform audit log. Both can be
-- undone (unhide, reopen). Nothing is deleted.
--
-- The default sign-up club (rally-point-gensan) may now be hidden or closed
-- through platform_set_club_visibility. Closing it is safe: handle_new_user
-- already keeps the profile and skips the membership when the default club is
-- not active, so sign-ups without a club link are never put in a closed club.
-- The older platform_set_club_status still refuses to suspend it.

-- Hide state and the reasons live in their own table, which no client role can
-- read. club_accounts keeps its grants and policies unchanged.
create table if not exists public.club_visibility (
  club_id uuid primary key references public.clubs (id) on delete cascade,
  is_hidden boolean not null default false,
  hidden_reason text check (hidden_reason is null or char_length(hidden_reason) <= 300),
  hidden_at timestamptz,
  closed_reason text check (closed_reason is null or char_length(closed_reason) <= 300),
  closed_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.club_visibility enable row level security;
revoke all on table public.club_visibility from public, anon, authenticated;

comment on table public.club_visibility is
  'Clubs hidden from public lists by the superadmin, with the reasons for hiding or closing. Read only through platform functions.';

create or replace function private.club_is_listed(p_club_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select not coalesce((select v.is_hidden from public.club_visibility v where v.club_id = p_club_id), false);
$$;
alter function private.club_is_listed(uuid) owner to postgres;
revoke all on function private.club_is_listed(uuid) from public, anon, authenticated;

create or replace function private.clean_club_reason(p_reason text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if char_length(v) < 3 then
    raise exception 'Enter a reason of at least 3 characters' using errcode = '22023';
  end if;
  if char_length(v) > 300 then
    raise exception 'Keep the reason to 300 characters' using errcode = '22023';
  end if;
  return v;
end;
$$;
alter function private.clean_club_reason(text) owner to postgres;
revoke all on function private.clean_club_reason(text) from public, anon, authenticated;

-- Public lists leave out hidden clubs. Direct club pages and links are unchanged.

create or replace function public.list_public_clubs()
 RETURNS TABLE(slug text, name text, city text, address text, cities text[], venue_count integer, court_count integer, min_rate numeric, min_member_rate numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.slug, c.name, a.city, a.address,
         -- The club's city plus its locations' cities, for the city filter.
         array(
           select distinct x.city from (
             select a.city as city
             union all
             select v.city from public.venues v where v.club_id = c.id and v.is_active
           ) x
           where x.city is not null
           order by x.city
         ),
         (select count(*)::int from public.venues v where v.club_id = c.id and v.is_active),
         (select count(*)::int from public.courts ct
            join public.venues v on v.club_id = ct.club_id and v.id = ct.venue_id
          where ct.club_id = c.id and v.is_active and ct.status <> 'maintenance'),
         (select min(ct.hourly_rate) from public.courts ct
            join public.venues v on v.club_id = ct.club_id and v.id = ct.venue_id
          where ct.club_id = c.id and v.is_active and ct.status <> 'maintenance'),
         (select min(coalesce(ct.member_rate, ct.hourly_rate)) from public.courts ct
            join public.venues v on v.club_id = ct.club_id and v.id = ct.venue_id
          where ct.club_id = c.id and v.is_active and ct.status <> 'maintenance')
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.is_active and a.status = 'active'
    and private.club_is_listed(c.id)
    and exists (select 1 from public.venues v where v.club_id = c.id and v.is_active)
  order by c.name;
$function$;

create or replace function public.list_public_club_covers()
 RETURNS TABLE(slug text, cover_photo text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.slug,
         coalesce(
           (select p.path from public.court_photos p
              join public.venues v on v.club_id = p.club_id and v.id = p.venue_id
            where p.club_id = c.id and p.court_id is null and v.is_active
            order by v.name limit 1),
           (select p.path from public.court_photos p
              join public.venues v on v.club_id = p.club_id and v.id = p.venue_id
              join public.courts ct on ct.club_id = p.club_id and ct.id = p.court_id
            where p.club_id = c.id and v.is_active
            order by v.name, ct.name, p.position, p.created_at limit 1)
         )
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.is_active and a.status = 'active'
    and private.club_is_listed(c.id)
    and exists (select 1 from public.venues v where v.club_id = c.id and v.is_active);
$function$;

create or replace function public.list_public_club_court_types()
 RETURNS TABLE(slug text, indoor_courts integer, outdoor_courts integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.slug,
         (select count(*)::int from public.courts ct
            join public.venues v on v.club_id = ct.club_id and v.id = ct.venue_id
          where ct.club_id = c.id and v.is_active and ct.status <> 'maintenance'
            and ct.court_type = 'indoor'),
         (select count(*)::int from public.courts ct
            join public.venues v on v.club_id = ct.club_id and v.id = ct.venue_id
          where ct.club_id = c.id and v.is_active and ct.status <> 'maintenance'
            and ct.court_type = 'outdoor')
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.is_active and a.status = 'active'
    and private.club_is_listed(c.id)
    and exists (select 1 from public.venues v where v.club_id = c.id and v.is_active);
$function$;

create or replace function public.list_featured_clubs()
 RETURNS TABLE(slug text, place integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select c.slug, f.place::integer
  from public.featured_clubs f
  join public.clubs c on c.id = f.club_id
  where c.is_active
    and private.club_is_listed(c.id)
  order by f.place;
$function$;

create or replace function public.list_public_coaches(p_club_slug text DEFAULT NULL::text, p_from timestamp with time zone DEFAULT now(), p_until timestamp with time zone DEFAULT (now() + '30 days'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_slug text := nullif(lower(btrim(coalesce(p_club_slug, ''))), '');
  v_until timestamptz;
begin
  if p_from is null or p_until is null or p_until <= p_from then
    raise exception 'Choose a valid date range' using errcode = '22023';
  end if;
  v_until := least(p_until, greatest(p_from, now()) + interval '90 days');

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', co.id,
        'full_name', co.full_name,
        'headline', co.headline,
        'bio', co.bio,
        'hourly_rate', co.hourly_rate,
        'contact_phone', co.contact_phone,
        'contact_url', co.contact_url,
        'photo_path', co.photo_path,
        'booking_policy', co.booking_policy,
        'accepts_requests', (co.account_user_id is not null),
        'club', jsonb_build_object(
          'id', c.id,
          'slug', c.slug,
          'name', c.name,
          'city', a.city
        ),
        'slots', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'slot_id', s.id,
              'starts_at', s.starts_at,
              'ends_at', s.ends_at,
              'lesson_type', s.lesson_type,
              'pricing_model', s.pricing_model,
              'rate', s.rate,
              'max_students', s.max_students,
              'remaining_students', s.max_students - coalesce((
                select sum(r.student_count)::integer
                from public.coach_booking_requests r
                where r.slot_id = s.id and r.status in ('requested', 'accepted')
              ), 0)
            )
            order by s.starts_at, s.id
          )
          from public.coach_booking_slots s
          where s.coach_id = co.id
            and s.club_id = c.id
            and s.is_open
            and s.starts_at >= greatest(p_from, now())
            and s.starts_at < v_until
            and not exists (
              select 1 from public.coach_booking_requests r
              where r.slot_id = s.id and r.status = 'requested'
            )
            and s.max_students > coalesce((
              select sum(r.student_count)::integer
              from public.coach_booking_requests r
              where r.slot_id = s.id and r.status in ('requested', 'accepted')
            ), 0)
        ), '[]'::jsonb)
      )
      order by (c.slug <> 'rally-point-gensan'), c.name, co.position, co.created_at, co.id
    )
    from public.club_coaches co
    join public.clubs c on c.id = co.club_id
    join public.club_accounts a on a.club_id = c.id
    where c.is_active
      and a.status = 'active'
      and co.is_active
      and (v_slug is null or c.slug = v_slug)
      and (v_slug is not null or private.club_is_listed(c.id))
  ), '[]'::jsonb);
end;
$function$;

create or replace function public.list_public_tournaments(p_status text DEFAULT NULL::text, p_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        and private.club_is_listed(c.id)
        and tr.is_published
        and tr.status in ('live', 'setup', 'completed')
        and (v_status is null or tr.status = v_status)
      order by status_order, tr.created_at desc, tr.id desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$function$;

create or replace function public.list_public_tournament_events(p_status text DEFAULT NULL::text, p_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
          'categories', private.event_categories_json(ev.club_id, ev.id, false, true),
          'divisions', coalesce((
            select jsonb_agg(
              private.tournament_summary_json(t.id)
              order by coalesce(cat.sort_order, 9999) asc, t.division_order asc, t.created_at asc
            )
            from public.club_tournaments t
            left join public.club_tournament_categories cat
              on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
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
        and private.club_is_listed(c.id)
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
$function$;

create or replace function public.list_public_open_plays(p_city text DEFAULT NULL::text, p_skill_level text DEFAULT NULL::text, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_max_fee numeric DEFAULT NULL::numeric, p_open_only boolean DEFAULT false, p_club_slug text DEFAULT NULL::text, p_limit integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      and (p.max_fee is null or (coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0)) <= p.max_fee)
      and (p.club_slug is null or lower(c.slug) = p.club_slug)
      and (p.club_slug is not null or private.club_is_listed(c.id))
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
          'platform_fee_php', (f.op).platform_fee_php,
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
-- Superadmin: hide, unhide, close, reopen
-- ---------------------------------------------------------------------------

create or replace function public.platform_set_club_visibility(
  p_club_id uuid,
  p_action text,
  p_reason text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_reason text;
  v_status text;
  v_hidden boolean;
  v_slug text;
  v_upcoming integer;
  v_unpaid integer;
begin
  perform private.require_platform_superadmin();
  if v_action not in ('hide', 'unhide', 'close', 'reopen') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  v_reason := private.clean_club_reason(p_reason);

  select a.status, c.slug into v_status, v_slug
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.id = p_club_id
  for update of a;
  select coalesce((select v.is_hidden from public.club_visibility v where v.club_id = p_club_id), false)
    into v_hidden;
  if v_slug is null then
    raise exception 'Club not found' using errcode = 'P0002';
  end if;

  if v_action = 'hide' then
    if v_hidden then
      raise exception 'This club is already hidden' using errcode = '22023';
    end if;
    insert into public.club_visibility (club_id, is_hidden, hidden_reason, hidden_at)
    values (p_club_id, true, v_reason, now())
    on conflict (club_id) do update
    set is_hidden = true, hidden_reason = excluded.hidden_reason, hidden_at = excluded.hidden_at, updated_at = now();
  elsif v_action = 'unhide' then
    if not v_hidden then
      raise exception 'This club is not hidden' using errcode = '22023';
    end if;
    update public.club_visibility
    set is_hidden = false, hidden_reason = null, hidden_at = null, updated_at = now()
    where club_id = p_club_id;
  elsif v_action = 'close' then
    if v_status = 'suspended' then
      raise exception 'This club is already closed' using errcode = '22023';
    end if;
    -- Same state the existing suspend writes, so every existing check applies.
    update public.club_accounts
    set status = 'suspended', updated_at = now()
    where club_id = p_club_id;
    insert into public.club_visibility (club_id, closed_reason, closed_at)
    values (p_club_id, v_reason, now())
    on conflict (club_id) do update
    set closed_reason = excluded.closed_reason, closed_at = excluded.closed_at, updated_at = now();
    update public.clubs set is_active = false where id = p_club_id;
  else
    if v_status <> 'suspended' then
      raise exception 'This club is not closed' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.club_staff_roles r
      where r.club_id = p_club_id and r.role = 'admin' and r.is_active
    ) then
      raise exception 'Assign a club admin before reopening this club' using errcode = '22023';
    end if;
    update public.club_accounts
    set status = 'active', updated_at = now()
    where club_id = p_club_id;
    update public.club_visibility
    set closed_reason = null, closed_at = null, updated_at = now()
    where club_id = p_club_id;
    update public.clubs set is_active = true where id = p_club_id;
  end if;

  -- Upcoming bookings are only counted, never changed: the club handles them.
  select count(*)::int into v_upcoming
  from public.bookings b
  where b.club_id = p_club_id and b.start_at > now()
    and b.status in ('pending_payment', 'confirmed');
  select count(*)::int into v_unpaid
  from public.platform_fee_bills b
  where b.club_id = p_club_id and b.status in ('unpaid', 'payment_sent');

  perform private.platform_audit('club.' || v_action, p_club_id, jsonb_build_object(
    'reason', v_reason,
    'from_status', v_status,
    'was_hidden', v_hidden,
    'upcoming_bookings', v_upcoming,
    'unpaid_fee_bills', v_unpaid
  ));

  return jsonb_build_object(
    'club_id', p_club_id,
    'action', v_action,
    'upcoming_bookings', v_upcoming,
    'unpaid_fee_bills', v_unpaid
  );
end;
$$;

-- What the superadmin sees before and after acting: visibility, reasons, and
-- the upcoming bookings and unpaid platform-fee bills that stay as they are.
create or replace function public.platform_club_visibility()
returns table (
  club_id uuid,
  is_hidden boolean,
  hidden_reason text,
  hidden_at timestamptz,
  closed_reason text,
  closed_at timestamptz,
  upcoming_bookings integer,
  unpaid_fee_bills integer
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_platform_superadmin();
  return query
  select
    a.club_id, coalesce(v.is_hidden, false), v.hidden_reason, v.hidden_at,
    case when a.status = 'suspended' then v.closed_reason end,
    case when a.status = 'suspended' then v.closed_at end,
    (select count(*)::int from public.bookings b
      where b.club_id = a.club_id and b.start_at > now()
        and b.status in ('pending_payment', 'confirmed')),
    (select count(*)::int from public.platform_fee_bills b
      where b.club_id = a.club_id and b.status in ('unpaid', 'payment_sent'))
  from public.club_accounts a
  left join public.club_visibility v on v.club_id = a.club_id;
end;
$$;

-- Public: whether a club link points to an open, hidden or closed club, so a
-- closed club's pages can say so. Only the slug, name and state are returned;
-- reasons stay with the superadmin.
create or replace function public.get_public_club_visibility(p_slug text)
returns table (slug text, name text, state text)
language sql stable security definer set search_path = ''
as $$
  select c.slug, c.name,
    case
      when a.status = 'suspended' then 'closed'
      when not c.is_active or a.status <> 'active' then 'unavailable'
      when not private.club_is_listed(c.id) then 'hidden'
      else 'open'
    end
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')));
$$;

-- Signed-in people: the closed clubs they belong to, so they see why the club
-- is gone instead of a generic error. Only clubs where they are a member or
-- active staff.
create or replace function public.list_my_closed_clubs()
returns table (club_id uuid, slug text, name text)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.slug, c.name
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where (select auth.uid()) is not null
    and (a.status = 'suspended' or not c.is_active)
    and a.status <> 'provisioning'
    and (
      exists (select 1 from public.members m where m.club_id = c.id and m.user_id = (select auth.uid()))
      or exists (select 1 from public.club_staff_roles r
                 where r.club_id = c.id and r.user_id = (select auth.uid()) and r.is_active)
    )
  order by c.name, c.id;
$$;

alter function public.platform_set_club_visibility(uuid, text, text) owner to postgres;
alter function public.platform_club_visibility() owner to postgres;
alter function public.get_public_club_visibility(text) owner to postgres;
alter function public.list_my_closed_clubs() owner to postgres;

revoke all on function public.platform_set_club_visibility(uuid, text, text) from public, anon;
revoke all on function public.platform_club_visibility() from public, anon;
revoke all on function public.get_public_club_visibility(text) from public;
revoke all on function public.list_my_closed_clubs() from public, anon;
grant execute on function public.platform_set_club_visibility(uuid, text, text) to authenticated;
grant execute on function public.platform_club_visibility() to authenticated;
grant execute on function public.get_public_club_visibility(text) to anon, authenticated;
grant execute on function public.list_my_closed_clubs() to authenticated;

-- The older status function no longer suspends or reactivates a club, so a
-- close or reopen always carries a reason and an audit entry. Activating a club
-- in setup still works as before.
create or replace function public.platform_set_club_status(p_club_id uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_old text;
  v_slug text;
begin
  perform private.require_platform_superadmin();
  if p_status is null or p_status not in ('provisioning', 'active', 'suspended') then
    raise exception 'Unknown club status' using errcode = '22023';
  end if;
  select a.status, c.slug into v_old, v_slug
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.id = p_club_id
  for update of a;
  if v_slug is null then
    raise exception 'Club not found' using errcode = 'P0002';
  end if;
  -- Closing and reopening need a reason, so they go through
  -- platform_set_club_visibility, which also allows the default sign-up club.
  if p_status = 'suspended' then
    raise exception 'Close this club with a reason' using errcode = '22023';
  end if;
  if v_old = 'suspended' then
    raise exception 'Reopen this club with a reason' using errcode = '22023';
  end if;
  if p_status = 'active' and not exists (
    select 1 from public.club_staff_roles r
    where r.club_id = p_club_id and r.role = 'admin' and r.is_active
  ) then
    raise exception 'Assign a club admin before activating this club' using errcode = '22023';
  end if;
  update public.club_accounts set status = p_status, updated_at = now() where club_id = p_club_id;
  update public.clubs set is_active = (p_status = 'active') where id = p_club_id;
  perform private.platform_audit('club.status', p_club_id, jsonb_build_object('from', v_old, 'to', p_status));
end;
$function$;

-- Row security is on with an explicit deny-all policy: only the security definer
-- platform functions above read or write this table.
create policy club_visibility_no_client_access on public.club_visibility
  for all to anon, authenticated using (false) with check (false);
