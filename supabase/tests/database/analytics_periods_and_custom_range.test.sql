begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(18);

-- Fixture: two clubs (A and B) with admins and a platform superadmin.
insert into auth.users (id, email, raw_user_meta_data)
select ('e8100000-0000-4000-8000-00000000000' || n)::uuid, 'anp-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Analytics Period User ' || n)
from generate_series(1, 3) n;

insert into public.clubs (id, slug, name, is_active) values
  ('e8000000-0000-4000-8000-00000000000a', 'anp-fixture-a', 'ANP Fixture A', true),
  ('e8000000-0000-4000-8000-00000000000b', 'anp-fixture-b', 'ANP Fixture B', true);

insert into public.venues (id, club_id, slug, name, open_hour, close_hour, is_active) values
  ('e8000000-0000-4000-8000-0000000000a1', 'e8000000-0000-4000-8000-00000000000a', 'main', 'ANP Main', 6, 22, true);

insert into public.club_staff_roles (club_id, user_id, role) values
  ('e8000000-0000-4000-8000-00000000000a', 'e8100000-0000-4000-8000-000000000001', 'admin'),
  ('e8000000-0000-4000-8000-00000000000b', 'e8100000-0000-4000-8000-000000000002', 'admin');
insert into public.platform_roles (user_id) values ('e8100000-0000-4000-8000-000000000003');

-- One charge 2 hours ago in Club A, one charge 30 hours ago in Club A (previous 24h), one charge 2 hours ago in Club B.
insert into public.transactions (club_id, venue_id, member_id, amount, type, description, created_at) values
  ('e8000000-0000-4000-8000-00000000000a', 'e8000000-0000-4000-8000-0000000000a1', null, 500, 'booking', '24h cur', now() - interval '2 hours'),
  ('e8000000-0000-4000-8000-00000000000a', 'e8000000-0000-4000-8000-0000000000a1', null, 300, 'booking', '24h prev', now() - interval '30 hours'),
  ('e8000000-0000-4000-8000-00000000000b', null, null, 700, 'booking', 'Club B cur', now() - interval '2 hours');

-- Helper to act as an authenticated user with a chosen club header.
create function pg_temp.act_as(p_user uuid, p_club uuid default null) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.headers', case when p_club is null then '{}' else jsonb_build_object('x-club-id', p_club)::text end, true);
end;
$$;

set local role authenticated;

-- 1-6: Club A admin: 24h returns 24 hourly rows and sums match current totals; scoped to Club A only.
select pg_temp.act_as('e8100000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-00000000000a');

select is(
  (public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => '24h')->'period'->>'kind'),
  '24h',
  'club 24h sets period.kind = 24h'
);
select is(
  jsonb_array_length(public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => '24h')->'by_hour'),
  24,
  'club 24h returns 24 hourly buckets'
);
select is(
  (public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => '24h')->'current'->>'charges')::numeric,
  500::numeric,
  'club 24h current charges include only Club A last 24h'
);
select is(
  (public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => '24h')->'previous'->>'charges')::numeric,
  300::numeric,
  'club 24h previous charges include prior 24h window'
);
select is(
  (select sum((elem->>'charges')::numeric)
   from jsonb_array_elements(public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => '24h')->'by_hour') elem),
  500::numeric,
  'club 24h by_hour charges sum equals current.charges'
);
select is(
  (public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => 'mtd')->'period'->>'kind'),
  'mtd',
  'club mtd sets period.kind = mtd'
);

-- 7-11: Club admin custom range validation & club scoping.
select is(
  (public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => 'custom', p_from => '2026-11-01', p_to => '2026-11-10')->'period'->>'days')::integer,
  10,
  'club custom range computes inclusive days'
);
select throws_ok(
  $$select public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => 'custom', p_from => '2026-11-10', p_to => '2026-11-01')$$,
  '22023',
  null,
  'club custom range rejects start > end'
);
select throws_ok(
  $$select public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => 'custom', p_from => '2025-01-01', p_to => '2026-01-02')$$,
  '22023',
  null,
  'club custom range rejects > 366 days'
);
select throws_ok(
  $$select public.admin_club_analytics('e8000000-0000-4000-8000-00000000000a', p_period => 'custom', p_from => '2026-11-01', p_to => null)$$,
  '22023',
  null,
  'club custom range rejects missing end date'
);
select throws_ok(
  $$select public.admin_club_analytics('e8000000-0000-4000-8000-00000000000b', p_period => 'custom', p_from => '2026-11-01', p_to => '2026-11-10')$$,
  '42501',
  null,
  'club admin cannot query another club with custom range'
);

-- 12-18: Platform superadmin: 24h, mtd, custom, bad ranges, and non-superadmin denial.
select throws_ok(
  $$select public.platform_analytics(p_period => '24h')$$,
  '42501',
  null,
  'club admin cannot call platform_analytics'
);

select pg_temp.act_as('e8100000-0000-4000-8000-000000000003');

select is(
  jsonb_array_length(public.platform_analytics(p_period => '24h')->'by_hour'),
  24,
  'platform 24h returns 24 hourly buckets'
);
select is(
  (public.platform_analytics(p_period => 'mtd')->'period'->>'kind'),
  'mtd',
  'platform mtd sets period.kind = mtd'
);
select is(
  (public.platform_analytics(p_period => 'custom', p_from => '2026-11-01', p_to => '2026-11-05')->'period'->>'days')::integer,
  5,
  'platform custom range computes inclusive days'
);
select throws_ok(
  $$select public.platform_analytics(p_period => 'custom', p_from => '2026-11-10', p_to => '2026-11-01')$$,
  '22023',
  null,
  'platform custom range rejects start > end'
);
select throws_ok(
  $$select public.platform_analytics(p_period => 'custom', p_from => '2025-01-01', p_to => '2026-01-02')$$,
  '22023',
  null,
  'platform custom range rejects > 366 days'
);
select is(
  (public.platform_analytics(30)->'period'->>'days')::integer,
  30,
  'legacy platform_analytics(30) signature still works'
);

select * from finish();
rollback;
