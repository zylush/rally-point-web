begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(14);

-- Fixture users:
--   1: Club A admin
--   2: Club A staff
--   3: Club A member
insert into auth.users (id, email, raw_user_meta_data)
select ('1e000000-0000-4000-8000-00000000000' || n)::uuid, 'opcd-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'OP CD User ' || n)
from generate_series(1, 3) n;

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '1e000000-0000-4000-8000-000000000001', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '1e000000-0000-4000-8000-000000000002', 'staff');

update public.club_accounts set status = 'active'
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

select set_config('test.m3', (select id::text from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '1e000000-0000-4000-8000-000000000003'), true);

insert into public.open_plays (club_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Empty Draft', now() + interval '2 days', now() + interval '2 days 2 hours', 8, 0, 'all', false, 'open')
returning id as op_empty \gset

insert into public.open_plays (club_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Booked Session', now() + interval '3 days', now() + interval '3 days 2 hours', 8, 100, 'all', true, 'open')
returning id as op_booked \gset

insert into public.open_plays (club_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Rally Session', now() + interval '4 days', now() + interval '4 days 2 hours', 8, 0, 'all', true, 'open')
returning id as op_rally \gset

insert into public.open_play_registrations (club_id, open_play_id, member_id, status, hold_expires_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'op_booked', current_setting('test.m3')::uuid, 'holding', now() + interval '15 minutes');

insert into public.open_play_rally_sessions (club_id, open_play_id, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'op_rally', 'live')
returning id as rs_id \gset

insert into public.open_play_rally_matches (club_id, rally_session_id, court_name, team_a_player_ids, team_b_player_ids, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', :'rs_id', 'Court 1', array[]::uuid[], array[]::uuid[], 'playing');

insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', c.venue_id, c.id, 'open_play', :'op_booked'::uuid,
       tstzrange(now() + interval '3 days', now() + interval '3 days 2 hours', '[)'), 'reserved'
from public.courts c
where c.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
limit 1;

-- 1: Privileges
select extensions.ok(
  has_function_privilege('authenticated', 'public.club_manage_cancel_open_play(uuid)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.club_manage_delete_open_play(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_cancel_open_play(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_delete_open_play(uuid)', 'EXECUTE'),
  'cancel/delete open play RPCs are authenticated-only');

-- 2-4: Non-admin denials
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

select extensions.throws_ok(
  format('select public.club_manage_cancel_open_play(%L::uuid)', :'op_empty'),
  '42501', null, 'member cannot cancel open play');
select extensions.throws_ok(
  format('select public.club_manage_delete_open_play(%L::uuid)', :'op_empty'),
  '42501', null, 'member cannot delete open play');

select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select extensions.throws_ok(
  format('select public.club_manage_delete_open_play(%L::uuid)', :'op_empty'),
  '42501', null, 'staff cannot delete open play');

-- 5-8: Admin delete allowed on empty, blocked when registrations or rally matches exist
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select extensions.is(
  (public.club_manage_delete_open_play(:'op_empty'::uuid) ->> 'deleted')::boolean,
  true, 'admin can delete empty open play session');

set local role postgres;
select extensions.ok(
  not exists (select 1 from public.open_plays where id = :'op_empty'::uuid),
  'deleted open play row is removed');

set local role authenticated;
select extensions.throws_ok(
  format('select public.club_manage_delete_open_play(%L::uuid)', :'op_booked'),
  '22023', null, 'delete blocked when registration exists');
select extensions.throws_ok(
  format('select public.club_manage_delete_open_play(%L::uuid)', :'op_rally'),
  '22023', null, 'delete blocked when rally game history exists');

-- 9-13: Admin cancel updates status, unpublishes, releases allocation, cancels hold, notifies player
select set_config('test.cancel_res', public.club_manage_cancel_open_play(:'op_booked'::uuid)::text, true);
select extensions.is(
  current_setting('test.cancel_res')::jsonb ->> 'status',
  'cancelled', 'cancel RPC returns cancelled status');

set local role postgres;
select extensions.is(
  (select is_published from public.open_plays where id = :'op_booked'::uuid),
  false, 'cancelled session is unpublished');
select extensions.is(
  (select count(*)::int from public.court_allocations where source = 'open_play' and source_id = :'op_booked'::uuid),
  0, 'cancelled session releases court allocations');
select extensions.is(
  (select status from public.open_play_registrations where open_play_id = :'op_booked'::uuid limit 1),
  'cancelled', 'cancelled session cancels active holds');
set local role postgres;
select extensions.is(
  (select count(*)::int from public.notifications where user_id = '1e000000-0000-4000-8000-000000000003' and title = 'Open play cancelled'),
  1, 'cancelled session notifies affected member');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select public.club_manage_cancel_open_play(:'op_booked'::uuid);

set local role postgres;
select extensions.is(
  (select count(*)::int from public.notifications where user_id = '1e000000-0000-4000-8000-000000000003' and title = 'Open play cancelled'),
  1, 're-cancelling an already-cancelled session does not send duplicate notifications');

select * from extensions.finish();
rollback;
