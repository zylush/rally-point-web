-- Dashboard analytics: support 24h, 7d, month-to-date (mtd), 30d, 90d, and custom PH date ranges.
--
-- Updates both read-only aggregate summary functions:
--   public.admin_club_analytics(p_club_id, p_days, p_period, p_from, p_to)
--   public.platform_analytics(p_days, p_period, p_from, p_to)
--
-- Backward compatible with legacy callers passing (p_club_id, p_days) or (p_days) with 7, 30, or 90.
-- New callers pass p_period in ('24h', '7d', 'mtd', '30d', '90d', 'custom'), plus p_from / p_to
-- (Philippine calendar dates, max 366 inclusive days) when p_period = 'custom'.
--
-- Rules (all in Philippine time, Asia/Manila, UTC+8):
--   * 24h: rolling 24 hours up to now(), compared against the 24 hours before that; also returns
--     24 hourly rows in by_hour whose sums match current totals.
--   * mtd: 1st of the current PH month at 00:00 PHT up to now(), compared against the same elapsed
--     span of the previous PH month (clamped to the end of the previous month at month-end).
--   * 7d / 30d / 90d: N Philippine calendar days ending today inclusive, compared against the N
--     calendar days immediately before.
--   * custom: p_from..p_to Philippine calendar days inclusive (validated: both required,
--     p_from <= p_to, max 366 days), compared against the same number of days immediately before.
--
-- Security: admin_club_analytics enforces private.require_club_admin() and p_club_id = v_club;
-- platform_analytics enforces private.require_platform_superadmin(). No PII leaves either function.

do $$
begin
  if to_regprocedure('private.current_club_id()') is null
     or to_regprocedure('private.current_club_role(uuid)') is null
     or to_regprocedure('private.require_club_admin()') is null
     or to_regprocedure('private.require_platform_superadmin()') is null
     or to_regclass('public.platform_commissions') is null
     or to_regclass('public.club_accounts') is null
     or to_regclass('public.owner_call_requests') is null
     or to_regclass('public.coach_booking_requests') is null then
    raise exception 'Analytics periods migration needs the base dashboard analytics prerequisites first.';
  end if;
end;
$$;

drop function if exists public.admin_club_analytics(uuid, integer);
drop function if exists public.platform_analytics(integer);

-- ---------------------------------------------------------------------------
-- Club admin: one club's figures
-- ---------------------------------------------------------------------------

create or replace function public.admin_club_analytics(
  p_club_id uuid,
  p_days integer default null,
  p_period text default null,
  p_from date default null,
  p_to date default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_now timestamptz := now();
  v_now_ph timestamp := v_now at time zone 'Asia/Manila';
  v_today date := v_now_ph::date;
  v_kind text;
  v_from date;
  v_to date;
  v_prev_from date;
  v_prev_to date;
  v_cur_days integer;
  v_prev_days integer;
  v_cur_start timestamptz;
  v_cur_end timestamptz;
  v_cur_end_excl boolean := true;
  v_prev_start timestamptz;
  v_prev_end timestamptz;
  v_prev_end_excl boolean := true;
  v_elapsed interval;
  v_result jsonb;
begin
  -- Enforce club scoping: caller must be admin of the requested club.
  if p_club_id is distinct from v_club then
    raise exception 'admin access required' using errcode = '42501';
  end if;

  -- Resolve period mode.
  if p_period is not null then
    v_kind := lower(btrim(p_period));
    if v_kind not in ('24h', '7d', 'mtd', '30d', '90d', 'custom') then
      raise exception 'Choose a valid analytics period (24h, 7d, mtd, 30d, 90d, or custom)' using errcode = '22023';
    end if;
  elsif p_from is not null or p_to is not null then
    v_kind := 'custom';
  elsif p_days is not null then
    if p_days not in (7, 30, 90) then
      raise exception 'Choose a period of 7, 30 or 90 days' using errcode = '22023';
    end if;
    v_kind := p_days::text || 'd';
  else
    raise exception 'Choose a valid analytics period' using errcode = '22023';
  end if;

  -- Compute exact Philippine-time current and comparison windows.
  if v_kind = '24h' then
    v_cur_end := v_now;
    v_cur_start := v_now - interval '24 hours';
    v_cur_end_excl := false;
    v_prev_end := v_cur_start;
    v_prev_start := v_cur_start - interval '24 hours';
    v_prev_end_excl := true;
    v_from := (v_cur_start at time zone 'Asia/Manila')::date;
    v_to := v_today;
    v_prev_from := (v_prev_start at time zone 'Asia/Manila')::date;
    v_prev_to := (v_prev_end at time zone 'Asia/Manila')::date;
    v_cur_days := 1;
    v_prev_days := 1;
  elsif v_kind = 'mtd' then
    v_from := date_trunc('month', v_now_ph)::date;
    v_to := v_today;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := v_now;
    v_cur_end_excl := false;
    v_cur_days := (v_to - v_from) + 1;
    v_prev_from := (v_from - interval '1 month')::date;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_elapsed := v_cur_end - v_cur_start;
    if v_prev_start + v_elapsed >= v_cur_start then
      v_prev_end := v_cur_start;
      v_prev_end_excl := true;
      v_prev_to := v_from - 1;
      v_prev_days := (v_prev_to - v_prev_from) + 1;
    else
      v_prev_end := v_prev_start + v_elapsed;
      v_prev_end_excl := false;
      v_prev_to := (v_prev_end at time zone 'Asia/Manila')::date;
      v_prev_days := (v_prev_to - v_prev_from) + 1;
    end if;
  elsif v_kind = 'custom' then
    if p_from is null or p_to is null then
      raise exception 'Choose both a start date and an end date' using errcode = '22023';
    end if;
    if p_from > p_to then
      raise exception 'Start date must be on or before end date' using errcode = '22023';
    end if;
    v_cur_days := (p_to - p_from) + 1;
    if v_cur_days > 366 then
      raise exception 'Choose a date range of 366 days or less' using errcode = '22023';
    end if;
    v_from := p_from;
    v_to := p_to;
    v_prev_days := v_cur_days;
    v_prev_from := v_from - v_cur_days;
    v_prev_to := v_from - 1;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := (v_to + 1)::timestamp at time zone 'Asia/Manila';
    v_cur_end_excl := true;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_prev_end := v_cur_start;
    v_prev_end_excl := true;
  else
    v_cur_days := case v_kind when '7d' then 7 when '30d' then 30 else 90 end;
    v_from := v_today - (v_cur_days - 1);
    v_to := v_today;
    v_prev_days := v_cur_days;
    v_prev_from := v_from - v_cur_days;
    v_prev_to := v_from - 1;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := (v_to + 1)::timestamp at time zone 'Asia/Manila';
    v_cur_end_excl := true;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_prev_end := v_cur_start;
    v_prev_end_excl := true;
  end if;

  with periods (is_current, days) as (
    values (true, v_cur_days), (false, v_prev_days)
  ),
  days as (
    select v_from + g.i as day from generate_series(0, (v_to - v_from)) as g(i)
  ),
  hours_series as (
    select g.i as idx,
           v_cur_start + make_interval(hours => g.i) as h_start,
           v_cur_start + make_interval(hours => g.i + 1) as h_end
    from generate_series(0, 23) as g(i)
    where v_kind = '24h'
  ),
  tx_raw as (
    select (t.created_at at time zone 'Asia/Manila')::date as day,
           t.created_at,
           t.amount,
           t.type::text as tx_type,
           t.venue_id,
           (t.created_at >= v_cur_start and (case when v_cur_end_excl then t.created_at < v_cur_end else t.created_at <= v_cur_end end)) as in_cur,
           (t.created_at >= v_prev_start and (case when v_prev_end_excl then t.created_at < v_prev_end else t.created_at <= v_prev_end end)) as in_prev
    from public.transactions t
    where t.club_id = v_club
      and t.created_at >= v_prev_start
      and (case when v_cur_end_excl then t.created_at < v_cur_end else t.created_at <= v_cur_end end)
  ),
  tx as (
    select x.day, x.created_at, x.amount, x.tx_type, x.venue_id,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from tx_raw x
    where x.in_cur or x.in_prev
  ),
  bk_raw as (
    select (b.start_at at time zone 'Asia/Manila')::date as day,
           b.start_at,
           extract(hour from (b.start_at at time zone 'Asia/Manila'))::integer as start_hour,
           b.court_id, b.hours, b.amount, b.status::text as status,
           b.status in ('confirmed', 'completed', 'no_show') as held,
           b.payment_reference is not null as online,
           (b.start_at >= v_cur_start and (case when v_cur_end_excl then b.start_at < v_cur_end else b.start_at <= v_cur_end end)) as in_cur,
           (b.start_at >= v_prev_start and (case when v_prev_end_excl then b.start_at < v_prev_end else b.start_at <= v_prev_end end)) as in_prev
    from public.bookings b
    where b.club_id = v_club
      and b.start_at >= v_prev_start
      and (case when v_cur_end_excl then b.start_at < v_cur_end else b.start_at <= v_cur_end end)
  ),
  bk as (
    select x.day, x.start_at, x.start_hour, x.court_id, x.hours, x.amount, x.status, x.held, x.online,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.start_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from bk_raw x
    where x.in_cur or x.in_prev
  ),
  mem_all as (
    select coalesce(m.join_date, (m.created_at at time zone 'Asia/Manila')::date) as day,
           (m.created_at at time zone 'Asia/Manila')::date as created_day,
           m.created_at,
           m.membership_type is not null as has_membership,
           m.status::text as status, m.expiry_date
    from public.members m
    where m.club_id = v_club
  ),
  mem_period as (
    select case when v_kind = '24h' then x.created_day else x.day end as day,
           x.has_membership,
           case when v_kind = '24h'
                then (x.created_at >= v_cur_start and x.created_at <= v_cur_end)
                else (x.day between v_from and v_to) end as in_cur,
           case when v_kind = '24h'
                then (x.created_at >= v_prev_start and x.created_at < v_cur_start)
                else (x.day between v_prev_from and v_prev_to) end as in_prev,
           case when v_kind = '24h' and x.created_at >= v_cur_start and x.created_at <= v_cur_end
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from mem_all x
  ),
  com_raw as (
    select (pc.created_at at time zone 'Asia/Manila')::date as day,
           pc.created_at,
           pc.commission_amount as amount,
           (pc.created_at >= v_cur_start and (case when v_cur_end_excl then pc.created_at < v_cur_end else pc.created_at <= v_cur_end end)) as in_cur,
           (pc.created_at >= v_prev_start and (case when v_prev_end_excl then pc.created_at < v_prev_end else pc.created_at <= v_prev_end end)) as in_prev
    from public.platform_commissions pc
    where pc.club_id = v_club
      and pc.created_at >= v_prev_start
      and (case when v_cur_end_excl then pc.created_at < v_cur_end else pc.created_at <= v_cur_end end)
  ),
  com as (
    select x.day, x.created_at, x.amount,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from com_raw x
    where x.in_cur or x.in_prev
  ),
  coach_raw as (
    select r.status,
           (r.created_at >= v_cur_start and (case when v_cur_end_excl then r.created_at < v_cur_end else r.created_at <= v_cur_end end)) as in_cur,
           (r.created_at >= v_prev_start and (case when v_prev_end_excl then r.created_at < v_prev_end else r.created_at <= v_prev_end end)) as in_prev
    from public.coach_booking_requests r
    where r.club_id = v_club
      and r.created_at >= v_prev_start
      and (case when v_cur_end_excl then r.created_at < v_cur_end else r.created_at <= v_cur_end end)
  ),
  venue_open as (
    select v.id, v.name,
           case when v.is_active then greatest(0, v.close_hour - v.open_hour) else 0 end as per_day
    from public.venues v
    where v.club_id = v_club
  ),
  court_rows as (
    select c.id, c.name, coalesce(vo.name, '') as venue_name,
           case when c.status = 'maintenance' then 0 else coalesce(vo.per_day, 0) end as open_per_day
    from public.courts c
    left join venue_open vo on vo.id = c.venue_id
    where c.club_id = v_club
  ),
  tx_day as (
    select x.day, sum(x.amount) as charges from tx x where x.in_cur group by x.day
  ),
  bk_day as (
    select x.day,
           count(*) filter (where x.held) as bookings,
           coalesce(sum(x.hours) filter (where x.held), 0) as hours,
           count(*) filter (where x.status in ('cancelled', 'no_show')) as cancellations
    from bk x where x.in_cur group by x.day
  ),
  mem_day as (
    select x.day,
           count(*) as joined_all
    from mem_period x
    where x.in_cur
    group by x.day
  ),
  com_day as (
    select x.day, sum(x.amount) as commission from com x where x.in_cur group by x.day
  ),
  tx_hr as (
    select x.hr_idx, sum(x.amount) as charges from tx x where x.hr_idx is not null group by x.hr_idx
  ),
  bk_hr as (
    select x.hr_idx,
           count(*) filter (where x.held) as bookings,
           coalesce(sum(x.hours) filter (where x.held), 0) as hours,
           count(*) filter (where x.status in ('cancelled', 'no_show')) as cancellations
    from bk x where x.hr_idx is not null group by x.hr_idx
  ),
  mem_hr as (
    select x.hr_idx, count(*) as joined_all from mem_period x where x.hr_idx is not null group by x.hr_idx
  ),
  com_hr as (
    select x.hr_idx, sum(x.amount) as commission from com x where x.hr_idx is not null group by x.hr_idx
  ),
  totals as (
    select p.is_current, jsonb_build_object(
      'charges', coalesce((select sum(x.amount) from tx x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'bookings', coalesce((select count(*) filter (where x.held) from bk x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'hours', coalesce((select sum(x.hours) filter (where x.held) from bk x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'open_hours', (select coalesce(sum(c.open_per_day), 0) from court_rows c) * p.days,
      'new_members', coalesce((select count(*) filter (where x.has_membership) from mem_period x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'new_players', coalesce((select count(*) filter (where not x.has_membership) from mem_period x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'cancellations', coalesce((select count(*) filter (where x.status in ('cancelled', 'no_show')) from bk x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'avg_booking', (
        select case when count(*) filter (where x.held) > 0
                    then round(sum(x.amount) filter (where x.held) / count(*) filter (where x.held), 2) else 0 end
        from bk x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)),
      'commission', coalesce((select sum(x.amount) from com x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0)
    ) as figures
    from periods p
  )
  select jsonb_build_object(
    'period', jsonb_build_object(
      'from', to_char(v_from, 'YYYY-MM-DD'),
      'to', to_char(v_to, 'YYYY-MM-DD'),
      'days', v_cur_days,
      'start_at', to_char(v_cur_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_at', to_char(v_cur_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_exclusive', v_cur_end_excl,
      'kind', v_kind
    ),
    'previous_period', jsonb_build_object(
      'from', to_char(v_prev_from, 'YYYY-MM-DD'),
      'to', to_char(v_prev_to, 'YYYY-MM-DD'),
      'days', v_prev_days,
      'start_at', to_char(v_prev_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_at', to_char(v_prev_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_exclusive', v_prev_end_excl,
      'kind', v_kind
    ),
    'current', (select t.figures from totals t where t.is_current),
    'previous', (select t.figures from totals t where not t.is_current),
    'by_day', (
      select jsonb_agg(jsonb_build_object(
               'day', to_char(d.day, 'YYYY-MM-DD'),
               'charges', coalesce(t.charges, 0),
               'bookings', coalesce(b.bookings, 0),
               'hours', coalesce(b.hours, 0),
               'new_members', coalesce(m.joined_all, 0),
               'cancellations', coalesce(b.cancellations, 0),
               'commission', coalesce(c.commission, 0)
             ) order by d.day)
      from days d
      left join tx_day t on t.day = d.day
      left join bk_day b on b.day = d.day
      left join mem_day m on m.day = d.day
      left join com_day c on c.day = d.day),
    'charges_by_type', coalesce((
      select jsonb_agg(jsonb_build_object('type', s.tx_type, 'amount', s.amount)
               order by array_position(
                 array['booking', 'court_rental', 'extension', 'membership', 'walk_in', 'other'], s.tx_type),
               s.tx_type)
      from (
        select x.tx_type, sum(x.amount) as amount
        from tx x where x.in_cur
        group by x.tx_type
      ) s), '[]'::jsonb),
    'charges_by_venue', coalesce((
      select jsonb_agg(jsonb_build_object('venue_id', s.venue_id, 'name', s.name, 'amount', s.amount)
               order by s.amount desc, s.name, s.venue_id)
      from (
        select x.venue_id,
               case when x.venue_id is null then 'No location'
                    else coalesce(max(vo.name), 'Other location') end as name,
               sum(x.amount) as amount
        from tx x
        left join venue_open vo on vo.id = x.venue_id
        where x.in_cur
        group by x.venue_id
      ) s), '[]'::jsonb),
    'bookings_by_status', coalesce((
      select jsonb_agg(jsonb_build_object('status', s.status, 'count', s.n)
               order by array_position(
                 array['confirmed', 'completed', 'pending_payment', 'cancelled', 'no_show'], s.status),
               s.status)
      from (
        select x.status, count(*) as n
        from bk x where x.in_cur
        group by x.status
      ) s), '[]'::jsonb),
    'courts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'court_id', c.id, 'name', c.name, 'venue_name', c.venue_name,
               'hours', coalesce(h.hours, 0), 'open_hours', c.open_per_day * v_cur_days)
               order by coalesce(h.hours, 0) desc, c.name, c.id)
      from court_rows c
      left join (
        select x.court_id, sum(x.hours) as hours
        from bk x where x.held and x.in_cur
        group by x.court_id
      ) h on h.court_id = c.id), '[]'::jsonb),
    'busy_hours', (
      select jsonb_agg(r.cells order by r.wd)
      from (
        select w.wd, jsonb_agg(coalesce(bh.n, 0) order by hr.h) as cells
        from generate_series(0, 6) as w(wd)
        cross join generate_series(0, 23) as hr(h)
        left join (
          select extract(isodow from x.day)::integer - 1 as wd, x.start_hour + k.k as h, count(*) as n
          from bk x
          cross join lateral generate_series(0, x.hours - 1) as k(k)
          where x.held and x.in_cur and x.start_hour + k.k < 24
          group by 1, 2
        ) bh on bh.wd = w.wd and bh.h = hr.h
        group by w.wd
      ) r),
    'payment_split', (
      select jsonb_build_object(
               'online', count(*) filter (where x.online),
               'desk', count(*) filter (where not x.online))
      from bk x where x.held and x.in_cur),
    'members', (
      select jsonb_build_object(
               'active_members', count(*) filter (
                 where x.has_membership and x.status = 'active'
                   and (x.expiry_date is null or x.expiry_date >= v_today)),
               'ending_soon', count(*) filter (
                 where x.has_membership and x.status = 'active'
                   and x.expiry_date >= v_today and x.expiry_date <= v_today + 7),
               'players', count(*) filter (where not x.has_membership))
      from mem_all x),
    'coaching', (
      select jsonb_build_object(
               'requests', count(*) filter (where x.in_cur),
               'previous_requests', count(*) filter (where not x.in_cur and x.in_prev),
               'accepted', count(*) filter (
                 where x.in_cur and x.status in ('accepted', 'completed', 'no_show')))
      from coach_raw x),
    'source', 'server'
  ) || (
    case when v_kind = '24h' then
      jsonb_build_object(
        'by_hour', (
          select jsonb_agg(jsonb_build_object(
                   'hour_start', to_char(hs.h_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                   'hour_end', to_char(hs.h_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                   'charges', coalesce(t.charges, 0),
                   'bookings', coalesce(b.bookings, 0),
                   'hours', coalesce(b.hours, 0),
                   'new_members', coalesce(m.joined_all, 0),
                   'cancellations', coalesce(b.cancellations, 0),
                   'commission', coalesce(c.commission, 0)
                 ) order by hs.idx)
          from hours_series hs
          left join tx_hr t on t.hr_idx = hs.idx
          left join bk_hr b on b.hr_idx = hs.idx
          left join mem_hr m on m.hr_idx = hs.idx
          left join com_hr c on c.hr_idx = hs.idx)
      )
    else '{}'::jsonb end
  )
  into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Platform superadmin: figures across clubs
-- ---------------------------------------------------------------------------

create or replace function public.platform_analytics(
  p_days integer default null,
  p_period text default null,
  p_from date default null,
  p_to date default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_now_ph timestamp := v_now at time zone 'Asia/Manila';
  v_today date := v_now_ph::date;
  v_kind text;
  v_from date;
  v_to date;
  v_prev_from date;
  v_prev_to date;
  v_cur_days integer;
  v_prev_days integer;
  v_cur_start timestamptz;
  v_cur_end timestamptz;
  v_cur_end_excl boolean := true;
  v_prev_start timestamptz;
  v_prev_end timestamptz;
  v_prev_end_excl boolean := true;
  v_elapsed interval;
  v_result jsonb;
begin
  perform private.require_platform_superadmin();

  if p_period is not null then
    v_kind := lower(btrim(p_period));
    if v_kind not in ('24h', '7d', 'mtd', '30d', '90d', 'custom') then
      raise exception 'Choose a valid analytics period (24h, 7d, mtd, 30d, 90d, or custom)' using errcode = '22023';
    end if;
  elsif p_from is not null or p_to is not null then
    v_kind := 'custom';
  elsif p_days is not null then
    if p_days not in (7, 30, 90) then
      raise exception 'Choose a period of 7, 30 or 90 days' using errcode = '22023';
    end if;
    v_kind := p_days::text || 'd';
  else
    raise exception 'Choose a valid analytics period' using errcode = '22023';
  end if;

  if v_kind = '24h' then
    v_cur_end := v_now;
    v_cur_start := v_now - interval '24 hours';
    v_cur_end_excl := false;
    v_prev_end := v_cur_start;
    v_prev_start := v_cur_start - interval '24 hours';
    v_prev_end_excl := true;
    v_from := (v_cur_start at time zone 'Asia/Manila')::date;
    v_to := v_today;
    v_prev_from := (v_prev_start at time zone 'Asia/Manila')::date;
    v_prev_to := (v_prev_end at time zone 'Asia/Manila')::date;
    v_cur_days := 1;
    v_prev_days := 1;
  elsif v_kind = 'mtd' then
    v_from := date_trunc('month', v_now_ph)::date;
    v_to := v_today;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := v_now;
    v_cur_end_excl := false;
    v_cur_days := (v_to - v_from) + 1;
    v_prev_from := (v_from - interval '1 month')::date;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_elapsed := v_cur_end - v_cur_start;
    if v_prev_start + v_elapsed >= v_cur_start then
      v_prev_end := v_cur_start;
      v_prev_end_excl := true;
      v_prev_to := v_from - 1;
      v_prev_days := (v_prev_to - v_prev_from) + 1;
    else
      v_prev_end := v_prev_start + v_elapsed;
      v_prev_end_excl := false;
      v_prev_to := (v_prev_end at time zone 'Asia/Manila')::date;
      v_prev_days := (v_prev_to - v_prev_from) + 1;
    end if;
  elsif v_kind = 'custom' then
    if p_from is null or p_to is null then
      raise exception 'Choose both a start date and an end date' using errcode = '22023';
    end if;
    if p_from > p_to then
      raise exception 'Start date must be on or before end date' using errcode = '22023';
    end if;
    v_cur_days := (p_to - p_from) + 1;
    if v_cur_days > 366 then
      raise exception 'Choose a date range of 366 days or less' using errcode = '22023';
    end if;
    v_from := p_from;
    v_to := p_to;
    v_prev_days := v_cur_days;
    v_prev_from := v_from - v_cur_days;
    v_prev_to := v_from - 1;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := (v_to + 1)::timestamp at time zone 'Asia/Manila';
    v_cur_end_excl := true;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_prev_end := v_cur_start;
    v_prev_end_excl := true;
  else
    v_cur_days := case v_kind when '7d' then 7 when '30d' then 30 else 90 end;
    v_from := v_today - (v_cur_days - 1);
    v_to := v_today;
    v_prev_days := v_cur_days;
    v_prev_from := v_from - v_cur_days;
    v_prev_to := v_from - 1;
    v_cur_start := v_from::timestamp at time zone 'Asia/Manila';
    v_cur_end := (v_to + 1)::timestamp at time zone 'Asia/Manila';
    v_cur_end_excl := true;
    v_prev_start := v_prev_from::timestamp at time zone 'Asia/Manila';
    v_prev_end := v_cur_start;
    v_prev_end_excl := true;
  end if;

  with periods (is_current) as (
    values (true), (false)
  ),
  days as (
    select v_from + g.i as day from generate_series(0, (v_to - v_from)) as g(i)
  ),
  hours_series as (
    select g.i as idx,
           v_cur_start + make_interval(hours => g.i) as h_start,
           v_cur_start + make_interval(hours => g.i + 1) as h_end
    from generate_series(0, 23) as g(i)
    where v_kind = '24h'
  ),
  ledger_raw as (
    select (pc.created_at at time zone 'Asia/Manila')::date as day,
           pc.created_at,
           pc.club_id, pc.gross_amount, pc.commission_amount,
           (pc.created_at >= v_cur_start and (case when v_cur_end_excl then pc.created_at < v_cur_end else pc.created_at <= v_cur_end end)) as in_cur,
           (pc.created_at >= v_prev_start and (case when v_prev_end_excl then pc.created_at < v_prev_end else pc.created_at <= v_prev_end end)) as in_prev
    from public.platform_commissions pc
    where pc.created_at >= v_prev_start
      and (case when v_cur_end_excl then pc.created_at < v_cur_end else pc.created_at <= v_cur_end end)
  ),
  ledger as (
    select x.day, x.created_at, x.club_id, x.gross_amount, x.commission_amount,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from ledger_raw x
    where x.in_cur or x.in_prev
  ),
  club_rows as (
    select c.id, c.name,
           coalesce(a.status, case when c.is_active then 'active' else 'provisioning' end) as status,
           (c.created_at at time zone 'Asia/Manila')::date as day,
           c.created_at,
           (c.created_at >= v_cur_start and (case when v_cur_end_excl then c.created_at < v_cur_end else c.created_at <= v_cur_end end)) as in_cur,
           (c.created_at >= v_prev_start and (case when v_prev_end_excl then c.created_at < v_prev_end else c.created_at <= v_prev_end end)) as in_prev
    from public.clubs c
    left join public.club_accounts a on a.club_id = c.id
  ),
  club_period as (
    select x.day, x.created_at,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from club_rows x
    where x.in_cur or x.in_prev
  ),
  owner_requests_raw as (
    select (r.created_at at time zone 'Asia/Manila')::date as day,
           r.created_at,
           r.status,
           coalesce(nullif(btrim(r.city), ''), 'Not given') as city,
           (r.created_at >= v_cur_start and (case when v_cur_end_excl then r.created_at < v_cur_end else r.created_at <= v_cur_end end)) as in_cur,
           (r.created_at >= v_prev_start and (case when v_prev_end_excl then r.created_at < v_prev_end else r.created_at <= v_prev_end end)) as in_prev
    from public.owner_call_requests r
    where r.created_at >= v_prev_start
      and (case when v_cur_end_excl then r.created_at < v_cur_end else r.created_at <= v_cur_end end)
  ),
  owner_requests as (
    select x.day, x.created_at, x.status, x.city,
           x.in_cur, (not x.in_cur and x.in_prev) as in_prev,
           case when v_kind = '24h' and x.in_cur
                then least(23, greatest(0, floor(extract(epoch from (x.created_at - v_cur_start)) / 3600)::integer))
                else null end as hr_idx
    from owner_requests_raw x
    where x.in_cur or x.in_prev
  ),
  ledger_day as (
    select x.day, sum(x.gross_amount) as gross, sum(x.commission_amount) as commission, count(*) as lines
    from ledger x where x.in_cur group by x.day
  ),
  club_day as (
    select x.day, count(*) as new_clubs from club_period x where x.in_cur group by x.day
  ),
  request_day as (
    select x.day, count(*) as requests from owner_requests x where x.in_cur group by x.day
  ),
  ledger_hr as (
    select x.hr_idx, sum(x.gross_amount) as gross, sum(x.commission_amount) as commission, count(*) as lines
    from ledger x where x.hr_idx is not null group by x.hr_idx
  ),
  club_hr as (
    select x.hr_idx, count(*) as new_clubs from club_period x where x.hr_idx is not null group by x.hr_idx
  ),
  request_hr as (
    select x.hr_idx, count(*) as requests from owner_requests x where x.hr_idx is not null group by x.hr_idx
  ),
  totals as (
    select p.is_current, jsonb_build_object(
      'gross', coalesce((select sum(x.gross_amount) from ledger x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'commission', coalesce((select sum(x.commission_amount) from ledger x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'lines', coalesce((select count(*) from ledger x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'new_clubs', coalesce((select count(*) from club_period x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0),
      'requests', coalesce((select count(*) from owner_requests x where (p.is_current and x.in_cur) or (not p.is_current and x.in_prev)), 0)
    ) as figures
    from periods p
  )
  select jsonb_build_object(
    'period', jsonb_build_object(
      'from', to_char(v_from, 'YYYY-MM-DD'),
      'to', to_char(v_to, 'YYYY-MM-DD'),
      'days', v_cur_days,
      'start_at', to_char(v_cur_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_at', to_char(v_cur_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_exclusive', v_cur_end_excl,
      'kind', v_kind
    ),
    'previous_period', jsonb_build_object(
      'from', to_char(v_prev_from, 'YYYY-MM-DD'),
      'to', to_char(v_prev_to, 'YYYY-MM-DD'),
      'days', v_prev_days,
      'start_at', to_char(v_prev_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_at', to_char(v_prev_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end_exclusive', v_prev_end_excl,
      'kind', v_kind
    ),
    'current', (select t.figures from totals t where t.is_current),
    'previous', (select t.figures from totals t where not t.is_current),
    'by_day', (
      select jsonb_agg(jsonb_build_object(
               'day', to_char(d.day, 'YYYY-MM-DD'),
               'gross', coalesce(l.gross, 0),
               'commission', coalesce(l.commission, 0),
               'lines', coalesce(l.lines, 0),
               'new_clubs', coalesce(c.new_clubs, 0),
               'requests', coalesce(r.requests, 0)
             ) order by d.day)
      from days d
      left join ledger_day l on l.day = d.day
      left join club_day c on c.day = d.day
      left join request_day r on r.day = d.day),
    'top_clubs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'club_id', s.club_id, 'name', s.name, 'gross', s.gross,
               'commission', s.commission, 'lines', s.lines)
               order by s.gross desc, s.name, s.club_id)
      from (
        select x.club_id, c.name, sum(x.gross_amount) as gross,
               sum(x.commission_amount) as commission, count(*) as lines
        from ledger x
        join public.clubs c on c.id = x.club_id
        where x.in_cur
        group by x.club_id, c.name
      ) s), '[]'::jsonb),
    'clubs_by_status', coalesce((
      select jsonb_agg(jsonb_build_object('status', s.status, 'count', s.n)
               order by array_position(array['active', 'provisioning', 'suspended'], s.status), s.status)
      from (select x.status, count(*) as n from club_rows x group by x.status) s), '[]'::jsonb),
    'requests_by_status', coalesce((
      select jsonb_agg(jsonb_build_object('status', s.status, 'count', s.n)
               order by array_position(array['new', 'called', 'closed'], s.status), s.status)
      from (
        select x.status, count(*) as n
        from owner_requests x where x.in_cur
        group by x.status
      ) s), '[]'::jsonb),
    'requests_by_city', coalesce((
      select jsonb_agg(jsonb_build_object('city', s.city, 'count', s.n) order by s.n desc, s.city)
      from (
        select x.city, count(*) as n
        from owner_requests x where x.in_cur
        group by x.city
      ) s), '[]'::jsonb),
    'ledger_capped', false,
    'source', 'server'
  ) || (
    case when v_kind = '24h' then
      jsonb_build_object(
        'by_hour', (
          select jsonb_agg(jsonb_build_object(
                   'hour_start', to_char(hs.h_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                   'hour_end', to_char(hs.h_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                   'gross', coalesce(l.gross, 0),
                   'commission', coalesce(l.commission, 0),
                   'lines', coalesce(l.lines, 0),
                   'new_clubs', coalesce(c.new_clubs, 0),
                   'requests', coalesce(r.requests, 0)
                 ) order by hs.idx)
          from hours_series hs
          left join ledger_hr l on l.hr_idx = hs.idx
          left join club_hr c on c.hr_idx = hs.idx
          left join request_hr r on r.hr_idx = hs.idx)
      )
    else '{}'::jsonb end
  )
  into v_result;

  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Ownership and grants. Both functions enforce caller permissions inside.
-- ---------------------------------------------------------------------------

alter function public.admin_club_analytics(uuid, integer, text, date, date) owner to postgres;
alter function public.platform_analytics(integer, text, date, date) owner to postgres;

revoke all on function public.admin_club_analytics(uuid, integer, text, date, date) from public, anon, service_role;
revoke all on function public.platform_analytics(integer, text, date, date) from public, anon, service_role;

grant execute on function public.admin_club_analytics(uuid, integer, text, date, date) to authenticated;
grant execute on function public.platform_analytics(integer, text, date, date) to authenticated;

comment on function public.admin_club_analytics(uuid, integer, text, date, date) is
  'Club admin only: read-only totals for the current club over 24h, 7d, mtd, 30d, 90d, or a custom PH date range (max 366 days) and its comparison window. Counts and sums only, never people.';
comment on function public.platform_analytics(integer, text, date, date) is
  'Platform superadmin only: read-only totals across clubs over 24h, 7d, mtd, 30d, 90d, or a custom PH date range (max 366 days) and its comparison window. Counts and sums only, never people.';
