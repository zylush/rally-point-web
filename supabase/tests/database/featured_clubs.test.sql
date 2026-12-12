begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(33);

-- user 1: platform superadmin    user 2: Gensan admin    user 3: signed-in account with no role
insert into auth.users (id, email, raw_user_meta_data)
select ('da000000-0000-4000-8000-00000000000' || n)::uuid, 'featured-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Featured User ' || n)
from generate_series(1, 3) n;
delete from public.members where user_id = 'da000000-0000-4000-8000-000000000001';
insert into public.platform_roles (user_id) values ('da000000-0000-4000-8000-000000000001');
insert into public.club_staff_roles (club_id, user_id, role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'da000000-0000-4000-8000-000000000002', 'admin');
-- Seven more clubs: 1 to 6 active, 7 switched off.
insert into public.clubs (id, slug, name, is_active)
select ('da100000-0000-4000-8000-00000000000' || n)::uuid, 'featured-club-' || n, 'Featured Club ' || n, n < 7
from generate_series(1, 7) n;

create function pg_temp.club(n integer) returns uuid language sql immutable as
  $$ select ('da100000-0000-4000-8000-00000000000' || n)::uuid $$;
create function pg_temp.places() returns text language sql stable security definer as
  $$ select coalesce(string_agg(place || ':' || replace(slug, 'featured-club-', ''), ' ' order by place), '')
     from public.featured_clubs f join public.clubs c on c.id = f.club_id $$;

-- Start and structure.
select extensions.is(pg_temp.places(), '1:rally-point-gensan', 'Rally Point Gensan starts as the one featured club');
select extensions.ok((select relrowsecurity from pg_class where oid = 'public.featured_clubs'::regclass), 'the table has row security');
select extensions.ok(
  not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) r(name)
              where has_table_privilege(r.name, 'public.featured_clubs', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')),
  'no API role reads or writes the table directly');
select extensions.ok(
  has_function_privilege('anon', 'public.list_featured_clubs()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_list_featured_clubs()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_set_club_featured(uuid, boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_move_featured_club(uuid, boolean)', 'EXECUTE'),
  'visitors can only read the public list');

-- Nobody but the superadmin.
set local role authenticated;
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'da000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok($$select public.platform_set_club_featured('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false)$$,
  '42501', 'Platform access required', 'a club admin cannot change the featured clubs, even for their own club');
select extensions.throws_ok($$select public.platform_move_featured_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false)$$,
  '42501', 'Platform access required', 'nor the order');
select extensions.throws_ok($$select * from public.platform_list_featured_clubs()$$,
  '42501', 'Platform access required', 'nor read the superadmin list');
select set_config('request.jwt.claim.sub', 'da000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok($$select public.platform_set_club_featured('da100000-0000-4000-8000-000000000001', true)$$,
  '42501', 'Platform access required', 'a plain account cannot feature a club');

-- The superadmin adds clubs.
select set_config('request.headers', '', true);
select set_config('request.jwt.claim.sub', 'da000000-0000-4000-8000-000000000001', true);
select extensions.lives_ok($$select public.platform_set_club_featured(pg_temp.club(n), true) from generate_series(1, 5) n$$,
  'the superadmin features five more clubs');
select extensions.is(pg_temp.places(), '1:rally-point-gensan 2:1 3:2 4:3 5:4 6:5', 'each goes to the end');
select extensions.throws_ok($$select public.platform_set_club_featured(pg_temp.club(6), true)$$,
  '22023', 'Up to 6 clubs can be featured. Remove one first.', 'a seventh is refused');
select extensions.lives_ok($$select public.platform_set_club_featured(pg_temp.club(1), true)$$, 'featuring a featured club again is fine');
select extensions.is(pg_temp.places(), '1:rally-point-gensan 2:1 3:2 4:3 5:4 6:5', 'and changes nothing');

-- Order.
select extensions.lives_ok($$select public.platform_move_featured_club(pg_temp.club(2), true)$$, 'a club moves up');
select extensions.is(pg_temp.places(), '1:rally-point-gensan 2:2 3:1 4:3 5:4 6:5', 'swapping with the one before it');
select extensions.lives_ok($$select public.platform_move_featured_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false)$$, 'the first moves down');
select extensions.is(pg_temp.places(), '1:2 2:rally-point-gensan 3:1 4:3 5:4 6:5', 'swapping with the one after it');
select extensions.lives_ok(
  $$select public.platform_move_featured_club(pg_temp.club(2), true), public.platform_move_featured_club(pg_temp.club(5), false)$$,
  'moving past either end is fine');
select extensions.is(pg_temp.places(), '1:2 2:rally-point-gensan 3:1 4:3 5:4 6:5', 'and changes nothing');

-- Removing closes the gap.
select extensions.lives_ok($$select public.platform_set_club_featured('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false)$$,
  'the superadmin removes a club, even the default one');
select extensions.is(pg_temp.places(), '1:2 2:1 3:3 4:4 5:5', 'the rest close up');
select extensions.lives_ok($$select public.platform_set_club_featured('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false)$$, 'removing it again is fine');
select extensions.throws_ok($$select public.platform_move_featured_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true)$$,
  'P0002', 'This club is not featured', 'a club that is not featured cannot be moved');
select extensions.throws_ok($$select public.platform_set_club_featured(pg_temp.club(7), true)$$,
  '55000', 'Only an active club can be featured', 'a club that is switched off cannot be featured');
select extensions.throws_ok($$select public.platform_set_club_featured('da100000-0000-4000-8000-000000000099', true)$$,
  'P0002', 'Club not found', 'an unknown club is refused');

-- A suspended club leaves the public list but keeps its place.
reset role;
update public.clubs set is_active = false where id = pg_temp.club(1);
set local role anon;
select extensions.is((select string_agg(slug, ' ' order by place) from public.list_featured_clubs()),
  'featured-club-2 featured-club-3 featured-club-4 featured-club-5', 'visitors see only active featured clubs, in order');
set local role authenticated;
select extensions.is((select count(*)::integer from public.platform_list_featured_clubs()), 5, 'the superadmin still sees the suspended one');
select extensions.lives_ok($$select public.platform_set_club_featured(pg_temp.club(1), false)$$, 'and can remove it');
reset role;

select extensions.is(
  (select string_agg(action, ',' order by created_at) from public.platform_audit_log where actor_id = 'da000000-0000-4000-8000-000000000001'),
  'club.feature,club.feature,club.feature,club.feature,club.feature,club.feature_move,club.feature_move,club.unfeature,club.unfeature',
  'every real change is in the audit log, and repeats are not');
delete from public.clubs where id = pg_temp.club(2);
select extensions.is(pg_temp.places(), '2:3 3:4 4:5', 'deleting a club removes it from the list');
set local role authenticated;
select extensions.lives_ok($$select public.platform_set_club_featured(pg_temp.club(6), true)$$, 'and a club can still be added after that');
select extensions.is(pg_temp.places(), '1:3 2:4 3:5 4:6', 'which closes the gap');
reset role;
select extensions.ok(not has_function_privilege('authenticated', 'private.tidy_featured_clubs()', 'EXECUTE'), 'the helper is private');

select * from extensions.finish();
rollback;
