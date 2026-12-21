begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(53);

-- Fixture. Signing up gives every new account a Gensan membership row (standard, active).
--   user 1: platform superadmin (no club role, Gensan member row removed)
--   user 2: Gensan admin
--   user 3: Gensan staff
--   user 4: admin of the synthetic second club
--   user 5: Gensan member (pays the member rate)
--   user 6: Gensan player who books online
-- Places come from supabase/seed.sql: Gensan Lagao (...aaac) with Lagao Court A (...aaad) and
-- B (...aaae); the second club's Synthetic Main (...bbbc) with Synthetic Court A (...bbbe).
-- Booking ids are kept in test.* settings.
insert into auth.users (id, email, raw_user_meta_data)
select ('d8000000-0000-4000-8000-00000000000' || n)::uuid, 'manage-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Manage User ' || n)
from generate_series(1, 6) n;
delete from public.members where user_id = 'd8000000-0000-4000-8000-000000000001';
insert into public.platform_roles (user_id) values ('d8000000-0000-4000-8000-000000000001');
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd8000000-0000-4000-8000-000000000002', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd8000000-0000-4000-8000-000000000003', 'staff'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'd8000000-0000-4000-8000-000000000004', 'admin');
update public.members set membership_type = null, expiry_date = null
where user_id = 'd8000000-0000-4000-8000-000000000006' and club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
-- A walk-in member of the second club with no app account.
insert into public.members (id, club_id, member_code, full_name, membership_type, status, join_date, expiry_date)
values ('d8100000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'MG-1', 'Phone Caller Second',
        null, 'active', current_date, null);
update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
update public.venues set open_hour = 6, close_hour = 22, is_active = true
where id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc');
update public.courts set status = 'available', hourly_rate = 500, member_rate = 400 where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad';
update public.courts set status = 'available', hourly_rate = 500, member_rate = null where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae';
update public.courts set status = 'available', hourly_rate = 400, member_rate = null where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe';
insert into public.courts (id, club_id, venue_id, name, status, hourly_rate) values
  ('d8200000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'Manage Closed Court', 'maintenance', 500);
select set_config('test.day', ((now() at time zone 'Asia/Manila')::date + 7)::text, true);
select set_config('test.m5', (select id::text from public.members where user_id = 'd8000000-0000-4000-8000-000000000005'), true);
select set_config('test.m6', (select id::text from public.members where user_id = 'd8000000-0000-4000-8000-000000000006'), true);

-- Structure: functions for signed-in users only; no new table grants; the pause holds.
select extensions.ok(
  has_function_privilege('authenticated', 'public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.club_manage_mark_paid(uuid, text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.club_manage_move_booking(uuid, uuid, date, integer)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.club_manage_cancel_booking(uuid, text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.club_manage_bookings(uuid, uuid, date, integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_cancel_booking(uuid, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_options(uuid)', 'EXECUTE'),
  'the manage functions are for signed-in users and check the role themselves');
select extensions.ok(
  not has_function_privilege('authenticated', 'private.club_manage_actor(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.club_manage_slot(uuid, uuid, date, integer, integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.club_manage_booking_for_update(uuid)', 'EXECUTE'),
  'the helpers are private');
select extensions.ok(
  not has_table_privilege('authenticated', 'public.bookings', 'INSERT')
  and not has_table_privilege('authenticated', 'public.bookings', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.court_allocations', 'INSERT')
  and not has_table_privilege('authenticated', 'public.court_allocations', 'UPDATE'),
  'bookings and court time are still not writable through the API');
select extensions.ok(
  not has_function_privilege('authenticated', 'public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.cancel_booking_reservation(uuid)', 'EXECUTE'),
  'the paused booking functions stay paused');

-- 72 hours: the player books online and sends a payment.
set local role authenticated;
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000006', true);
select set_config('test.online', (public.hold_court_booking(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
  current_setting('test.day')::date, 8, 1)).id::text, true);
select extensions.lives_ok(
  $$select public.submit_booking_payment(current_setting('test.online')::uuid, '8012345678')$$,
  'the player sends the GCash reference');
reset role;
select extensions.is(
  (select b.confirm_by = now() + interval '72 hours' from public.bookings b where b.id = current_setting('test.online')::uuid),
  true, 'the club has 72 hours to confirm a booking that starts later than that');
-- A booking that starts in under 72 hours: the club must answer before it starts.
insert into public.bookings (id, club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, service_fee, status, hold_expires_at)
values ('d8300000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.m6')::uuid,
        date_trunc('hour', now()) + interval '5 hours', date_trunc('hour', now()) + interval '6 hours', 1, 515, 15,
        'pending_payment', now() + interval '10 minutes');
insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
        'booking', 'd8300000-0000-4000-8000-000000000001',
        tstzrange(date_trunc('hour', now()) + interval '5 hours', date_trunc('hour', now()) + interval '6 hours', '[)'), 'held');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000006', true);
select public.submit_booking_payment('d8300000-0000-4000-8000-000000000001', '8012345679');
reset role;
select extensions.is(
  (select b.confirm_by = b.start_at from public.bookings b where b.id = 'd8300000-0000-4000-8000-000000000001'),
  true, 'a booking starting sooner must be confirmed by its start time');
-- The club does not answer: long past every deadline, nothing cancels the sent payment.
update public.bookings set hold_expires_at = now() - interval '5 days', confirm_by = now() - interval '1 day'
where id = current_setting('test.online')::uuid;
select private.release_lapsed_holds('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
select extensions.is(
  (select b.status::text || ':' || a.status from public.bookings b
   join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id = current_setting('test.online')::uuid),
  'pending_payment:held', 'an overdue payment stays waiting for the club and keeps its hours (never auto-cancelled)');

-- The Gensan admin.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.is(
  (select count(*)::int from public.club_manage_options('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') where court_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad'),
  1, 'the admin sees the club''s courts to book');
select extensions.is(
  (select count(*)::int from public.club_manage_options('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') o
   where not exists (select 1 from public.courts c where c.id = o.court_id and c.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  0, 'and only this club''s courts');
select extensions.is(
  (select string_agg(full_name, ',') from public.club_manage_find_members('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Manage User 5')),
  'Manage User 5', 'the admin finds the caller by name');
select extensions.throws_ok(
  $$select * from public.club_manage_find_members('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'M')$$,
  '22023', 'Type at least 2 letters of the name or the member code', 'a search needs 2 letters');

-- A phone booking, unpaid.
select set_config('test.phone1', public.club_manage_create_booking(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.m5')::uuid,
  current_setting('test.day')::date, 10, 2, false, null)::text, true);
reset role;
select extensions.is(
  (select b.status::text || ':' || b.amount || ':' || b.service_fee || ':' || coalesce(b.hold_expires_at::text, 'no hold') || ':' || a.status
   from public.bookings b join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id = current_setting('test.phone1')::uuid),
  'pending_payment:800.00:0.00:no hold:reserved',
  'a phone booking holds its hours at once at the member rate, with no service fee and no 15-minute hold');
select extensions.is(
  (select count(*)::int from public.transactions t where t.member_id = current_setting('test.m5')::uuid),
  0, 'an unpaid phone booking records no charge yet');
select extensions.is(
  (select string_agg(title, ',') from public.notifications where user_id = 'd8000000-0000-4000-8000-000000000005'),
  'Booking made for you', 'the player is told the club booked for them');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad',
      current_setting('test.m6')::uuid, current_setting('test.day')::date, 11, 1, true, null)$$,
  '23P01', 'That time is already booked. Pick another time.', 'a phone booking cannot overlap another booking');
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd8200000-0000-4000-8000-000000000001',
      current_setting('test.m6')::uuid, current_setting('test.day')::date, 11, 1, true, null)$$,
  '55000', 'This court is out of service. Pick another court.', 'an out-of-service court cannot be booked');
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      current_setting('test.m6')::uuid, current_setting('test.day')::date, 21, 2, true, null)$$,
  '22023', 'That time is outside this location''s opening hours', 'a booking must fit the opening hours');
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      current_setting('test.m6')::uuid, (now() at time zone 'Asia/Manila')::date - 1, 10, 1, true, null)$$,
  '22023', 'That time has already passed. Pick a later time.', 'a booking cannot be in the past');
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      'd8100000-0000-4000-8000-000000000001', current_setting('test.day')::date, 10, 1, true, null)$$,
  'P0002', 'Pick a member of this club', 'another club''s member cannot be booked here');

-- A phone booking marked paid at once.
select set_config('test.phone2', public.club_manage_create_booking(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.m6')::uuid,
  current_setting('test.day')::date, 14, 1, true, 'Paid cash')::text, true);
reset role;
select extensions.is(
  (select b.status::text || ':' || b.amount from public.bookings b where b.id = current_setting('test.phone2')::uuid),
  'confirmed:500.00', 'marked paid, the phone booking is confirmed at the regular rate');
select extensions.is(
  (select t.type::text || ':' || t.amount || ':' || t.service_fee || ':' || pc.commission_amount || ':' || t.description
   from public.transactions t join public.platform_commissions pc on pc.transaction_id = t.id
   where t.member_id = current_setting('test.m6')::uuid),
  'booking:500.00:0.00:0.00:Lagao Court B booking · marked paid by the club · Paid cash',
  'its charge is recorded with no platform fee');

-- Mark paid: the unpaid phone booking and the online payment the club never answered.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.lives_ok(
  $$select public.club_manage_mark_paid(current_setting('test.phone1')::uuid, null)$$, 'the admin marks the phone booking paid');
select extensions.throws_ok(
  $$select public.club_manage_mark_paid(current_setting('test.phone1')::uuid, null)$$,
  '55000', 'Only a booking that is waiting for payment can be marked paid', 'it cannot be marked paid twice');
select extensions.lives_ok(
  $$select public.club_manage_mark_paid(current_setting('test.online')::uuid, null)$$, 'the admin marks the overdue online payment paid');
reset role;
select extensions.is(
  (select string_agg(b.status::text || ':' || a.status, ',' order by b.start_at)
   from public.bookings b join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id in (current_setting('test.phone1')::uuid, current_setting('test.online')::uuid)),
  'confirmed:reserved,confirmed:reserved', 'both are confirmed and their hours reserved');
select extensions.is(
  (select t.amount::text || ':' || t.service_fee from public.transactions t
   where t.member_id = current_setting('test.m6')::uuid and t.service_fee > 0),
  '515.00:15.00', 'an online booking marked paid keeps its service fee');
select extensions.is(
  (select count(*)::int from public.transactions t where t.member_id = current_setting('test.m5')::uuid and t.amount = 800),
  1, 'the phone booking''s charge is recorded once');

-- Modify a confirmed booking.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.lives_ok(
  $$select public.club_manage_move_booking(current_setting('test.phone1')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      current_setting('test.day')::date, 16)$$,
  'the admin moves a confirmed booking to another court and time');
select extensions.throws_ok(
  $$select public.club_manage_move_booking(current_setting('test.phone1')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      current_setting('test.day')::date, 13)$$,
  '23P01', 'That time is already booked. Pick another time.', 'a move cannot overlap another booking');
reset role;
select extensions.is(
  (select c.name || ':' || to_char(b.start_at at time zone 'Asia/Manila', 'HH24') || '-' || to_char(b.end_at at time zone 'Asia/Manila', 'HH24')
          || ':' || b.amount || ':' || (a.court_id = b.court_id and a.interval = tstzrange(b.start_at, b.end_at, '[)'))::text
   from public.bookings b join public.courts c on c.id = b.court_id
   join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id = current_setting('test.phone1')::uuid),
  'Lagao Court B:16-18:800.00:true', 'the booking and its court time move together; the price stays');
select extensions.is(
  (select count(*)::int from public.notifications where user_id = 'd8000000-0000-4000-8000-000000000005' and title = 'Booking changed'),
  1, 'the player is told about the change');

-- Cancel.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select public.club_manage_cancel_booking(current_setting('test.phone1')::uuid, 'x')$$,
  '22023', 'Give a reason of 3 to 200 characters', 'a cancellation needs a reason');
select extensions.lives_ok(
  $$select public.club_manage_cancel_booking(current_setting('test.phone1')::uuid, 'Court repairs')$$,
  'the admin cancels the booking');
select extensions.throws_ok(
  $$select public.club_manage_cancel_booking(current_setting('test.phone1')::uuid, 'Court repairs')$$,
  '55000', 'Only a waiting or confirmed booking can be cancelled', 'it cannot be cancelled twice');
select extensions.is(
  (select count(*)::int from public.club_manage_bookings('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
     current_setting('test.day')::date, 1) where status in ('confirmed', 'cancelled')),
  3, 'the admin''s list shows the day''s bookings');
reset role;
select extensions.is(
  (select b.status::text || ':' || a.status from public.bookings b
   join public.court_allocations a on a.source = 'booking' and a.source_id = b.id
   where b.id = current_setting('test.phone1')::uuid),
  'cancelled:cancelled', 'the cancelled booking frees its hours');
select extensions.is(
  (select body from public.notifications where user_id = 'd8000000-0000-4000-8000-000000000005' and title = 'Booking cancelled'),
  'The club cancelled your booking for Lagao Court B, ' || to_char(current_setting('test.day')::date, 'Mon FMDD') || ', 4:00 PM to 6:00 PM. Reason: Court repairs',
  'the player is told why');
select extensions.is(
  (select count(*)::int from public.platform_audit_log where actor_id = 'd8000000-0000-4000-8000-000000000002'),
  0, 'a club admin''s own actions are not written to the platform audit log');

-- Club isolation.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  $$select public.club_manage_create_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      current_setting('test.m6')::uuid, current_setting('test.day')::date, 18, 1, true, null)$$,
  '42501', 'Only this club''s admins or the Brinely superadmin can manage its bookings', 'staff cannot make phone bookings');
select extensions.throws_ok(
  $$select public.club_manage_cancel_booking(current_setting('test.phone2')::uuid, 'Not allowed')$$,
  'P0002', 'Booking not found', 'staff cannot cancel bookings');
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000005', true);
select extensions.throws_ok(
  $$select * from public.club_manage_bookings('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, current_setting('test.day')::date, 1)$$,
  '42501', 'Only this club''s admins or the Brinely superadmin can manage its bookings', 'a player cannot list the club''s bookings');
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  $$select * from public.club_manage_options('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
  '42501', 'Only this club''s admins or the Brinely superadmin can manage its bookings', 'another club''s admin cannot open Gensan''s courts');
select extensions.throws_ok(
  $$select public.club_manage_move_booking(current_setting('test.phone2')::uuid, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe',
      current_setting('test.day')::date, 10)$$,
  'P0002', 'Booking not found', 'another club''s admin cannot move a Gensan booking');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok(
  $$select * from public.club_manage_options('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
  '42501', 'Only this club''s admins or the Brinely superadmin can manage its bookings', 'switching the header does not make them a Gensan admin');
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select public.club_manage_create_booking('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe',
      'd8100000-0000-4000-8000-000000000001', current_setting('test.day')::date, 10, 1, true, null)$$,
  '42501', 'Only this club''s admins or the Brinely superadmin can manage its bookings', 'the Gensan admin cannot book at another club');
select extensions.is(
  (select count(*)::int from public.club_manage_bookings('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, current_setting('test.day')::date, 1)
   where venue_id not in (select id from public.venues where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  0, 'the Gensan admin''s list holds only Gensan bookings');

-- The Brinely superadmin: any club, every call audited.
select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{}', true);
select extensions.is(
  (select count(*)::int from public.club_manage_options('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') where court_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe'),
  1, 'the superadmin opens another club''s courts');
select set_config('test.phone3', public.club_manage_create_booking(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe', 'd8100000-0000-4000-8000-000000000001',
  current_setting('test.day')::date, 9, 2, true, null)::text, true);
select extensions.lives_ok(
  $$select public.club_manage_cancel_booking(current_setting('test.phone2')::uuid, 'Player asked by phone')$$,
  'the superadmin cancels a Gensan booking');
select extensions.throws_ok(
  $$select * from public.club_manage_options('d8999999-0000-4000-8000-000000000000')$$,
  'P0002', 'Club not found', 'an unknown club is refused');
reset role;
select extensions.is(
  (select b.status::text || ':' || b.amount || ':' || b.club_id from public.bookings b where b.id = current_setting('test.phone3')::uuid),
  'confirmed:800.00:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'the superadmin''s phone booking is confirmed in that club');
select extensions.is(
  (select string_agg(action || '@' || coalesce(club_id::text, '-'), ',' order by created_at) from public.platform_audit_log
   where actor_id = 'd8000000-0000-4000-8000-000000000001'),
  'booking.manual_create@bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb,booking.cancel@aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'each superadmin change is written to the platform audit log');
set local role anon;
select extensions.throws_ok(
  $$select * from public.club_manage_options('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
  '42501', null, 'visitors cannot call the manage functions');
reset role;

select * from extensions.finish();
rollback;
