begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(15);

-- Fixture. Signing up gives every new account a Gensan membership row.
--   user 1: platform superadmin    user 2: Gensan admin    user 4: admin of the synthetic second club
--   user 5: Gensan member who phones in    user 6: Gensan player who books online
-- Holds on Lagao Court A (written directly, as hold_court_booking would leave them):
--   1 (10:00), 2 (11:00) and 6 (15:00): unpaid, time ran out an hour ago
--   3 (12:00): unpaid, still has 10 minutes    4 (13:00): time ran out but the payment was sent
--   5 (10:00): the second club's own lapsed hold
insert into auth.users (id, email, raw_user_meta_data)
select ('d9000000-0000-4000-8000-00000000000' || n)::uuid, 'lapsed-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Lapsed User ' || n)
from unnest(array[1, 2, 4, 5, 6]) n;
delete from public.members where user_id = 'd9000000-0000-4000-8000-000000000001';
insert into public.platform_roles (user_id) values ('d9000000-0000-4000-8000-000000000001');
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd9000000-0000-4000-8000-000000000002', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'd9000000-0000-4000-8000-000000000004', 'admin');
insert into public.members (id, club_id, member_code, full_name, membership_type, status, join_date, expiry_date)
values ('d9100000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'LH-1', 'Lapsed Second Club', null, 'active', current_date, null);
update public.club_accounts set status = 'active' where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
update public.venues set open_hour = 6, close_hour = 22, is_active = true where id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc');
update public.courts set status = 'available', hourly_rate = 500 where id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe');
select set_config('test.day', ((now() at time zone 'Asia/Manila')::date + 7)::text, true);
select set_config('test.m4', 'd9100000-0000-4000-8000-000000000001', true);
select set_config('test.m5', (select id::text from public.members where user_id = 'd9000000-0000-4000-8000-000000000005'), true);
select set_config('test.m6', (select id::text from public.members where user_id = 'd9000000-0000-4000-8000-000000000006'), true);

create temp table hold_fixture (id uuid, club_id uuid, venue_id uuid, court_id uuid, member_id uuid, hour integer, expires interval, sent boolean) on commit drop;
insert into hold_fixture values
  ('d9300000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m6')::uuid, 10, interval '-1 hour', false),
  ('d9300000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m6')::uuid, 11, interval '-1 hour', false),
  ('d9300000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m6')::uuid, 12, interval '10 minutes', false),
  ('d9300000-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m6')::uuid, 13, interval '-1 hour', true),
  ('d9300000-0000-4000-8000-000000000005', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe', current_setting('test.m4')::uuid, 10, interval '-1 hour', false),
  ('d9300000-0000-4000-8000-000000000006', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m6')::uuid, 15, interval '-1 hour', false);
insert into public.bookings (id, club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, status,
  hold_expires_at, payment_submitted_at, payment_reference, confirm_by)
select h.id, h.club_id, h.venue_id, h.court_id, h.member_id,
       (current_setting('test.day')::timestamp + make_interval(hours => h.hour)) at time zone 'Asia/Manila',
       (current_setting('test.day')::timestamp + make_interval(hours => h.hour + 1)) at time zone 'Asia/Manila',
       1, 500, 'pending_payment', now() + h.expires,
       case when h.sent then now() - interval '70 minutes' end, case when h.sent then 'LAPSED1234' end,
       case when h.sent then now() + interval '1 day' end
from hold_fixture h;
insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status)
select b.club_id, b.venue_id, b.court_id, 'booking', b.id, tstzrange(b.start_at, b.end_at, '[)'), 'held'
from public.bookings b join hold_fixture h on h.id = b.id;

select extensions.is((select count(*)::int from public.court_allocations a join hold_fixture h on h.id = a.source_id where a.status = 'held'),
  6, 'before any sweep every hold still occupies its hours');

-- A refused booking changes nothing: the sweep runs only after every check passed.
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd9000000-0000-4000-8000-000000000006', true);
select extensions.throws_ok($$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m5')::uuid, current_setting('test.day')::date, 10, 1, false, null)$$, '42501',
  'Only this club''s admins or the Brinely superadmin can manage its bookings', 'a player still cannot make phone bookings');
reset role;
select extensions.is((select status::text from public.bookings where id = 'd9300000-0000-4000-8000-000000000001'), 'pending_payment',
  'and the refused call swept nothing');

-- The Gensan admin books hours whose hold lapsed.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd9000000-0000-4000-8000-000000000002', true);
select extensions.lives_ok($$select set_config('test.phone', public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m5')::uuid, current_setting('test.day')::date, 10, 1, false, null)::text, true)$$,
  'the admin books hours held by a lapsed unpaid hold');
reset role;
select extensions.is(
  (select string_agg(b.status::text || ':' || a.status, ',' order by b.id) from public.bookings b
   join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id in ('d9300000-0000-4000-8000-000000000001', 'd9300000-0000-4000-8000-000000000002')),
  'cancelled:cancelled,cancelled:cancelled', 'the club''s lapsed holds are cancelled and their hours freed');
select extensions.is(
  (select string_agg(b.status::text || ':' || a.status, ',' order by b.id) from public.bookings b
   join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id in ('d9300000-0000-4000-8000-000000000003', 'd9300000-0000-4000-8000-000000000004')),
  'pending_payment:held,pending_payment:held', 'a hold still in its 15 minutes and a sent payment are not touched');
select extensions.is((select status::text from public.bookings where id = 'd9300000-0000-4000-8000-000000000005'), 'pending_payment',
  'another club''s lapsed hold is left to that club');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd9000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok($$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m5')::uuid, current_setting('test.day')::date, 12, 1, false, null)$$, '23P01', 'That time is already booked. Pick another time.',
  'hours a player is still paying for stay taken');
select extensions.throws_ok($$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m5')::uuid, current_setting('test.day')::date, 13, 1, false, null)$$, '23P01', 'That time is already booked. Pick another time.',
  'hours with a sent payment stay taken');

-- A move onto hours whose hold lapsed after the booking above swept the club.
reset role;
update public.bookings set status = 'pending_payment' where id = 'd9300000-0000-4000-8000-000000000006';
update public.court_allocations set status = 'held' where source_id = 'd9300000-0000-4000-8000-000000000006';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd9000000-0000-4000-8000-000000000002', true);
select extensions.lives_ok(
  $$select public.club_manage_move_booking(current_setting('test.phone')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.day')::date, 15)$$,
  'the admin moves a booking onto hours held by a lapsed unpaid hold');
select extensions.throws_ok(
  $$select public.club_manage_move_booking(current_setting('test.phone')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.day')::date, 13)$$,
  '23P01', 'That time is already booked. Pick another time.', 'but not onto a sent payment');
reset role;
select extensions.is(
  (select to_char(b.start_at at time zone 'Asia/Manila', 'HH24') || ':' || a.status || ':' || (a.interval = tstzrange(b.start_at, b.end_at, '[)'))::text
   from public.bookings b join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id = current_setting('test.phone')::uuid),
  '15:reserved:true', 'the booking and its court time moved together');
select extensions.is(
  (select b.status::text || ':' || a.status from public.bookings b join public.court_allocations a on a.source_id = b.id
   where b.id = 'd9300000-0000-4000-8000-000000000006'),
  'cancelled:cancelled', 'and the lapsed hold there was cancelled');

-- The superadmin has no active club of their own: the sweep uses the club being managed.
set local role authenticated;
select set_config('request.headers', '', true);
select set_config('request.jwt.claim.sub', 'd9000000-0000-4000-8000-000000000001', true);
select extensions.lives_ok($$select public.club_manage_create_booking('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe', current_setting('test.m4')::uuid, current_setting('test.day')::date, 10, 1, false, null)$$,
  'the superadmin books hours held by the second club''s lapsed hold');
reset role;
select extensions.is((select status::text from public.bookings where id = 'd9300000-0000-4000-8000-000000000005'), 'cancelled',
  'and that club''s lapsed hold is cancelled');

select * from extensions.finish();
rollback;
