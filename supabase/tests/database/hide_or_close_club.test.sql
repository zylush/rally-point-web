begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(41);

-- Fixture:
--   user 31: platform superadmin
--   user 32: Gensan member
--   user 33: Gensan admin
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select ('c1000000-0000-4000-8000-0000000000' || n)::uuid, 'hide-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Hide User ' || n), now()
from generate_series(31, 33) n;
insert into public.platform_roles (user_id) values ('c1000000-0000-4000-8000-000000000031');
delete from public.members where user_id = 'c1000000-0000-4000-8000-000000000031';
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c1000000-0000-4000-8000-000000000033', 'admin');

-- Privileges
select extensions.ok(
  has_function_privilege('authenticated', 'public.platform_set_club_visibility(uuid, text, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_set_club_visibility(uuid, text, text)', 'EXECUTE'),
  'only signed-in users can call the hide/close function, which checks the role itself');
select extensions.ok(
  has_function_privilege('authenticated', 'public.platform_club_visibility()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_club_visibility()', 'EXECUTE'),
  'the visibility overview is not callable anonymously');
select extensions.ok(
  has_function_privilege('anon', 'public.get_public_club_visibility(text)', 'EXECUTE'),
  'anyone can ask whether a club link is closed');
select extensions.ok(
  has_function_privilege('authenticated', 'public.list_my_closed_clubs()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.list_my_closed_clubs()', 'EXECUTE'),
  'closed clubs of a person are only listed to signed-in users');
select extensions.ok(
  not has_table_privilege('authenticated', 'public.club_visibility', 'SELECT')
  and not has_table_privilege('anon', 'public.club_visibility', 'SELECT')
  and (select relrowsecurity from pg_class where oid = 'public.club_visibility'::regclass),
  'the hide/close table is not readable by clients and has row security on');
select extensions.ok(
  not has_function_privilege('authenticated', 'private.club_is_listed(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.club_is_listed(uuid)', 'EXECUTE'),
  'private helpers are not callable from the API');
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'public.club_accounts'::regclass),
  'row security stays on for club accounts');

-- A member cannot hide or close.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000032', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000032","role":"authenticated"}', true);
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'close', 'Member tries')$$,
  '42501', 'Platform access required', 'a member cannot close a club');
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hide', 'Member tries')$$,
  '42501', 'Platform access required', 'a member cannot hide a club');
select extensions.throws_ok(
  $$select * from public.platform_club_visibility()$$,
  '42501', 'Platform access required', 'a member cannot read the visibility overview');
set local role anon;
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'close', 'Anon tries')$$,
  '42501', null, 'anonymous visitors cannot close a club');

-- Superadmin
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000031', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000031","role":"authenticated"}', true);
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hide', '  ')$$,
  '22023', 'Enter a reason of at least 3 characters', 'hiding needs a reason');
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'close', null)$$,
  '22023', 'Enter a reason of at least 3 characters', 'closing needs a reason');
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'delete', 'Remove it')$$,
  '22023', 'Unknown action', 'unknown actions are refused');
select extensions.throws_ok(
  $$select public.platform_set_club_status('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'suspended')$$,
  '22023', 'Close this club with a reason', 'the older status function no longer suspends without a reason');

-- Hide the default club
select extensions.lives_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hide', 'Launch cleanup')$$,
  'the superadmin can hide the default sign-up club');
select extensions.is(
  (select count(*)::int from public.list_public_clubs() where slug = 'rally-point-gensan'), 0,
  'a hidden club leaves Find a court');
select extensions.is(
  (select count(*)::int from public.list_featured_clubs() where slug = 'rally-point-gensan'), 0,
  'a hidden club leaves the featured clubs');
select extensions.is(
  (select count(*)::int from public.get_public_club('rally-point-gensan')), 1,
  'a hidden club keeps its join link');
select extensions.ok(
  public.get_public_club_detail('rally-point-gensan') is not null,
  'a hidden club keeps its club page');
select extensions.is(
  (select state from public.get_public_club_visibility('rally-point-gensan')), 'hidden',
  'the public state of a hidden club is hidden');
select extensions.throws_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'hide', 'Again')$$,
  '22023', 'This club is already hidden', 'hiding twice is refused');
set local role postgres;
select extensions.is(
  (select details ->> 'reason' from public.platform_audit_log where action = 'club.hide' order by created_at desc limit 1),
  'Launch cleanup', 'hiding is audited with its reason');
select extensions.is(
  (select count(*)::int from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = 'c1000000-0000-4000-8000-000000000032'),
  1, 'hiding keeps the club members');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000032', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000032","role":"authenticated"}', true);
select extensions.is(
  (select count(*)::int from public.list_my_clubs() where slug = 'rally-point-gensan'), 1,
  'members of a hidden club still see it');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000031', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000031","role":"authenticated"}', true);
select extensions.lives_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'unhide', 'Show again')$$,
  'the superadmin can unhide a club');
select extensions.is(
  (select count(*)::int from public.list_public_clubs() where slug = 'rally-point-gensan'), 1,
  'an unhidden club is listed again');

-- Close the default club
select extensions.lives_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'close', 'Owner asked to close')$$,
  'the superadmin can close the default sign-up club with a reason');
select extensions.is(
  (select state from public.get_public_club_visibility('rally-point-gensan')), 'closed',
  'the public state of a closed club is closed');
select extensions.is(
  (select count(*)::int from public.get_public_club('rally-point-gensan')), 0,
  'a closed club takes no joins through its link');
select extensions.is(
  (select count(*)::int from public.list_public_clubs() where slug = 'rally-point-gensan'), 0,
  'a closed club leaves Find a court');
set local role postgres;
select extensions.is(
  (select a.status || ':' || c.is_active::text from public.club_accounts a join public.clubs c on c.id = a.club_id
   where c.slug = 'rally-point-gensan'),
  'suspended:false', 'closing writes the same suspended state as before');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values ('c1000000-0000-4000-8000-000000000099', 'hide-99@fixture.invalid', '{"full_name":"New Ninety Nine"}', now());
select extensions.is(
  (select count(*)::int from public.members where user_id = 'c1000000-0000-4000-8000-000000000099'), 0,
  'sign-ups without a club link are not put in the closed default club');
select extensions.is(
  (select count(*)::int from public.profiles where id = 'c1000000-0000-4000-8000-000000000099'), 1,
  'those sign-ups still get a profile');
select extensions.throws_ok(
  $$insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
    values ('c1000000-0000-4000-8000-000000000098', 'hide-98@fixture.invalid',
            '{"full_name":"New Ninety Eight","club_slug":"rally-point-gensan"}', now())$$,
  '22023', 'This club link is not valid', 'sign-ups through the closed club link are refused');
select extensions.is(
  (select count(*)::int from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = 'c1000000-0000-4000-8000-000000000032'),
  1, 'closing keeps the club members');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000032', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000032","role":"authenticated"}', true);
select extensions.is(
  (select string_agg(slug, ',') from public.list_my_closed_clubs()), 'rally-point-gensan',
  'a member sees their closed club');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c1000000-0000-4000-8000-000000000031', true);
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000031","role":"authenticated"}', true);
select extensions.throws_ok(
  $$select public.platform_set_club_status('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'active')$$,
  '22023', 'Reopen this club with a reason', 'the older status function no longer reopens without a reason');
select extensions.lives_ok(
  $$select public.platform_set_club_visibility('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'reopen', 'Owner asked to reopen')$$,
  'the superadmin can reopen a closed club with a reason');
select extensions.is(
  (select state from public.get_public_club_visibility('rally-point-gensan')), 'open',
  'a reopened club is open again');
set local role postgres;
select extensions.is(
  (select string_agg(action, ',' order by created_at) from public.platform_audit_log
   where action in ('club.hide', 'club.unhide', 'club.close', 'club.reopen')),
  'club.hide,club.unhide,club.close,club.reopen', 'every hide, unhide, close and reopen is audited');

select * from extensions.finish();
rollback;
