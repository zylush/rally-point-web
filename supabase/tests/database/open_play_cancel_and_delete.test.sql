begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(25);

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

insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Empty Draft', now() + interval '2 days', now() + interval '2 days 2 hours', 8, 0, 'all', false, 'open')
returning id as op_empty \gset

insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Booked Session', now() + interval '3 days', now() + interval '3 days 2 hours', 8, 100, 'all', true, 'open')
returning id as op_booked \gset

insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Rally Session', now() + interval '4 days', now() + interval '4 days 2 hours', 8, 0, 'all', true, 'open')
returning id as op_rally \gset

insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, hold_expires_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_booked', current_setting('test.m3')::uuid, 'holding', now() + interval '15 minutes');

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

insert into auth.users (id, email, raw_user_meta_data)
select ('1e000000-0000-4000-8000-00000000000' || n)::uuid, 'opcd-' || n || '@fixture.invalid', jsonb_build_object('full_name', 'OP CD User ' || n)
from generate_series(4, 6) n;
insert into public.club_staff_roles (club_id, user_id, role) values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '1e000000-0000-4000-8000-000000000006', 'admin');
update public.club_accounts set status = 'active' where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Ended Session', now() - interval '3 hours', now() - interval '1 hour', 8, 0, 'all', true, 'open')
returning id as op_ended \gset
insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Paid Session', now() + interval '5 days', now() + interval '5 days 2 hours', 8, 100, 'all', true, 'open')
returning id as op_paid \gset
insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, fee_amount, payment_reference, payment_submitted_at)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_paid', m.id, 'awaiting_confirmation', 100, 'REF-OPCD-1', now()
from public.members m where m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and m.user_id = '1e000000-0000-4000-8000-000000000004'
returning id as reg_paid \gset
insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, waitlist_position)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_paid', m.id, 'waitlisted', 1
from public.members m where m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and m.user_id = '1e000000-0000-4000-8000-000000000005';
insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_ended', m.id, 'confirmed'
from public.members m where m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and m.user_id = '1e000000-0000-4000-8000-000000000004';

set local role authenticated;
select extensions.throws_ok(format('select public.club_manage_cancel_open_play(%L::uuid)', :'op_ended'),
  '22023', 'This session has already ended, so it cannot be cancelled', 'an ended session cannot be cancelled');
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select extensions.throws_ok(format('select public.club_manage_cancel_open_play(%L::uuid)', :'op_paid'),
  '42501', null, 'staff cannot cancel open play');
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
select extensions.throws_ok(format('select public.club_manage_cancel_open_play(%L::uuid)', :'op_paid'),
  '42501', null, 'another club admin cannot cancel by naming this club');
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(format('select public.club_manage_cancel_open_play(%L::uuid)', :'op_paid'),
  'P0002', null, 'another club admin does not find this session in their own club');
select extensions.throws_ok(format('select public.club_manage_delete_open_play(%L::uuid)', :'op_paid'),
  'P0002', null, 'another club admin cannot delete it either');

select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claims', '{"sub":"1e000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.club_manage_cancel_open_play(:'op_paid'::uuid);
select extensions.ok(not exists (select 1 from jsonb_array_elements(public.staff_list_pending_event_payments(null)) i
  where i ->> 'registration_id' = :'reg_paid'), 'a cancelled session leaves the payments-to-confirm list');
select extensions.throws_ok(format('select public.staff_decide_open_play_registration(%L::uuid, %L, null)', :'reg_paid', 'confirm'),
  '22023', null, 'a payment for a cancelled session cannot be confirmed');
set local role postgres;
select extensions.is((select status || ' ' || payment_reference from public.open_play_registrations where id = :'reg_paid'::uuid),
  'awaiting_confirmation REF-OPCD-1', 'a sent payment keeps its reference, so the club can give the money back');
select extensions.is((select count(*)::int from public.open_play_registrations where open_play_id = :'op_paid'::uuid and status = 'waitlisted'),
  0, 'the waitlist is closed');
select extensions.is((select count(*)::int from public.notifications where title = 'Open play cancelled'
    and user_id in ('1e000000-0000-4000-8000-000000000004', '1e000000-0000-4000-8000-000000000005')), 2, 'the paying player and the waiting player are both told');
set local role authenticated;
select extensions.is(public.staff_decide_open_play_registration(:'reg_paid'::uuid, 'reject', 'Session cancelled, refunded') ->> 'status',
  'rejected', 'the admin can close the payment after returning it');

set local role postgres;
select * from extensions.finish();
rollback;
