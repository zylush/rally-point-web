begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(42);

-- Phase 1 of lifting the reservation-write pause: the four desk functions
-- (20261208090000-20261208090300). Fixture, all in Gensan unless noted:
--   user 1: staff with a grant for gensan-main (...ab) only
--   user 2: Gensan admin
--   user 3: staff at the second club (bbbbbbbb-...) for synthetic-main
--   user 4: platform superadmin, also a Gensan admin
--   user 5: staff at Gensan with no venue grant
-- Courts c1..c4 are new courts at gensan-main (open 0-24); c1 has a member rate.
insert into auth.users (id, email, raw_user_meta_data)
select ('d1500000-0000-4000-8000-00000000000' || n)::uuid, 'desk-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Desk User ' || n)
from generate_series(1, 5) n;
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd1500000-0000-4000-8000-000000000001', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd1500000-0000-4000-8000-000000000002', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'd1500000-0000-4000-8000-000000000003', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd1500000-0000-4000-8000-000000000004', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd1500000-0000-4000-8000-000000000005', 'staff');
insert into public.staff_venue_grants (club_id, user_id, venue_id) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd1500000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'd1500000-0000-4000-8000-000000000003', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc');
insert into public.platform_roles (user_id) values ('d1500000-0000-4000-8000-000000000004');
insert into public.courts (id, club_id, venue_id, name, status, hourly_rate, member_rate) values
  ('d15c0000-0000-4000-8000-0000000000c1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Desk Court 1', 'available', 500, 400),
  ('d15c0000-0000-4000-8000-0000000000c2', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Desk Court 2', 'available', 500, null),
  ('d15c0000-0000-4000-8000-0000000000c3', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Desk Court 3', 'available', 500, null),
  ('d15c0000-0000-4000-8000-0000000000c4', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Desk Court 4', 'maintenance', 500, null);
-- m1: active member (member rate); m2: player (no plan); m3: suspended; m4: other club.
insert into public.members (id, club_id, member_code, full_name, membership_type, status, join_date, expiry_date) values
  ('d15e0000-0000-4000-8000-0000000000e1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'DESK-1', 'Desk Member', 'standard', 'active', current_date, current_date + 30),
  ('d15e0000-0000-4000-8000-0000000000e2', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'DESK-2', 'Desk Player', null, 'active', current_date, null),
  ('d15e0000-0000-4000-8000-0000000000e3', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'DESK-3', 'Desk Suspended', 'standard', 'suspended', current_date, current_date + 30),
  ('d15e0000-0000-4000-8000-0000000000e4', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'DESK-4', 'Other Club Member', 'standard', 'active', current_date, current_date + 30);
-- A booking on c2 starting in 30 minutes (the desk must not run over it), and a lapsed
-- online hold on c3 covering now (released before a rental there).
insert into public.bookings (id, club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, status, hold_expires_at) values
  ('d15b0000-0000-4000-8000-0000000000b1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c2',
   'd15e0000-0000-4000-8000-0000000000e2', now() + interval '30 minutes', now() + interval '90 minutes', 1, 500, 'confirmed', null),
  ('d15b0000-0000-4000-8000-0000000000b2', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c3',
   'd15e0000-0000-4000-8000-0000000000e2', now() - interval '10 minutes', now() + interval '50 minutes', 1, 515, 'pending_payment', now() - interval '1 minute');
insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c2', 'booking', 'd15b0000-0000-4000-8000-0000000000b1',
   tstzrange(now() + interval '30 minutes', now() + interval '90 minutes', '[)'), 'reserved'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c3', 'booking', 'd15b0000-0000-4000-8000-0000000000b2',
   tstzrange(now() - interval '10 minutes', now() + interval '50 minutes', '[)'), 'held');

-- ---------------------------------------------------------------------------
-- Grants: the four desk functions are open to signed-in callers only; the other five stay paused
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select bool_and(has_function_privilege('authenticated', f, 'EXECUTE')
                   and not has_function_privilege('anon', f, 'EXECUTE')
                   and not has_function_privilege('service_role', f, 'EXECUTE')
                   and not has_function_privilege('public', f, 'EXECUTE'))
   from unnest(array[
     'public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)',
     'public.add_member_to_session(uuid, uuid)',
     'public.extend_desk_session(uuid, integer)',
     'public.end_desk_session(uuid)']::regprocedure[]) f),
  'the four desk functions run for signed-in callers only');
select extensions.ok(
  not exists (
    select 1 from unnest(array[
      'public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)',
      'public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text)',
      'public.join_open_play_session(uuid, uuid)',
      'public.leave_open_play_session(uuid, uuid)',
      'public.cancel_booking_reservation(uuid)']) f,
      (values ('public'), ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_function_privilege(r.role, f, 'EXECUTE')),
  'unpaid desk booking, open play and cancellation stay paused');
select extensions.ok(
  (select bool_and(p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres'
                   and p.proconfig = array['search_path=pg_catalog, public, private'])
   from pg_proc p
   where p.oid in ('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)'::regprocedure,
                   'public.add_member_to_session(uuid, uuid)'::regprocedure,
                   'public.extend_desk_session(uuid, integer)'::regprocedure,
                   'public.end_desk_session(uuid)'::regprocedure)),
  'the four desk functions stay security definer, owned by postgres, with a fixed search path');
select extensions.ok(
  not exists (
    select 1 from unnest(array['bookings', 'court_sessions', 'open_plays', 'open_play_signups', 'court_allocations', 'courts']) t,
      (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_table_privilege(r.role, format('public.%I', t), 'INSERT, UPDATE, DELETE')),
  'the table write pause on API roles still holds');

-- ---------------------------------------------------------------------------
-- Who may run the desk
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000005', true);
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, 'Walk-in', 1)$$,
  '42501', 'Only club staff at this location can start a court rental', 'staff without a grant for the location cannot start a rental');

select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, 'Walk-in', 1)$$,
  '42501', 'Only club staff at this location can start a court rental', 'another club''s staff cannot start a rental here');

select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000004', true);
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, 'Walk-in', 1)$$,
  '42501', 'Platform accounts cannot run a club''s desk', 'a platform superadmin cannot run a club''s desk, even with a club role');

select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  $$select public.create_desk_rental('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, 'Walk-in', 1)$$,
  '42501', 'Only club staff at this location can start a court rental', 'p_club_id must be the request''s club');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', null, 'Walk-in', 1)$$,
  '42501', 'Only club staff at this location can start a court rental', 'staff cannot start a rental at a location they have no grant for');

-- ---------------------------------------------------------------------------
-- create_desk_rental checks
-- ---------------------------------------------------------------------------
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, 'Walk-in', 5)$$,
  '22023', 'A desk rental is 1 to 4 hours', 'a rental is 1 to 4 hours');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', null, 'Walk-in', 1)$$,
  'P0002', 'That court is not at this location', 'a court from another location is refused');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c4', null, 'Walk-in', 1)$$,
  '55000', 'This court is out of service. Pick another court.', 'an out-of-service court is refused');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', 'd15e0000-0000-4000-8000-0000000000e4', null, 1)$$,
  'P0002', 'That member is not in this club', 'a member of another club is refused');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', 'd15e0000-0000-4000-8000-0000000000e3', null, 1)$$,
  '42501', 'This member''s account is on hold. Ask a club admin.', 'a suspended member is refused');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', null, repeat('x', 81), 1)$$,
  '22023', 'Guest name is limited to 80 characters', 'a guest name is limited to 80 characters');
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c2', null, 'Walk-in', 1)$$,
  '23P01', 'This court is already booked for part of that time. Pick another court or fewer hours.',
  'a rental cannot run into a booking; the desk gets a plain answer');

-- Member rate for an active member, the court marked occupied, a charge recorded.
select extensions.lives_ok(
  $$select set_config('desk.s1', (public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c1', 'd15e0000-0000-4000-8000-0000000000e1', null, 2)).id::text, true)$$,
  'assigned staff start a 2 hour rental for an active member');
set local role postgres;
select extensions.is(
  (select amount from public.court_sessions where id = current_setting('desk.s1')::uuid), 800.00::numeric,
  'an active member pays the member rate (2 x 400)');
select extensions.is(
  (select status::text from public.courts where id = 'd15c0000-0000-4000-8000-0000000000c1'), 'occupied',
  'the court shows occupied');
select extensions.is(
  (select count(*)::integer from public.transactions where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and type = 'court_rental' and amount = 800 and created_by = 'd1500000-0000-4000-8000-000000000001'),
  1, 'a court_rental charge is recorded for the rental');
select extensions.is(
  (select count(*)::integer from public.court_allocations where source = 'session' and source_id = current_setting('desk.s1')::uuid and status = 'playing'),
  1, 'the rental takes the court in court_allocations');

-- A lapsed online hold is released first, so the desk can use those hours.
set local role authenticated;
select extensions.lives_ok(
  $$select set_config('desk.s3', (public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'd15c0000-0000-4000-8000-0000000000c3', 'd15e0000-0000-4000-8000-0000000000e2', '  Desk   Player  ', 1)).id::text, true)$$,
  'a rental over a lapsed online hold goes through');
set local role postgres;
select extensions.is(
  (select status::text from public.bookings where id = 'd15b0000-0000-4000-8000-0000000000b2'), 'cancelled',
  'the lapsed hold was released before the rental');
select extensions.is(
  (select amount from public.court_sessions where id = current_setting('desk.s3')::uuid), 500.00::numeric,
  'a player without a plan pays the regular rate');
select extensions.is(
  (select guest_name from public.court_sessions where id = current_setting('desk.s3')::uuid), 'Desk Player',
  'the guest name is tidied');

-- ---------------------------------------------------------------------------
-- add_member_to_session
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000003', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  format($$select public.add_member_to_session(%L, 'd15e0000-0000-4000-8000-0000000000e4')$$, current_setting('desk.s3')),
  'P0002', 'Session not found at this location', 'another club cannot add a member to this club''s session');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  format($$select public.add_member_to_session(%L, 'd15e0000-0000-4000-8000-0000000000e3')$$, current_setting('desk.s3')),
  '42501', 'This member''s account is on hold. Ask a club admin.', 'a suspended member cannot be added');
select extensions.is(
  (select (public.add_member_to_session(current_setting('desk.s3')::uuid, 'd15e0000-0000-4000-8000-0000000000e1')).member_id),
  'd15e0000-0000-4000-8000-0000000000e2'::uuid,
  'a session that names a member keeps it (as before)');

-- ---------------------------------------------------------------------------
-- extend_desk_session
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000003', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  format($$select public.extend_desk_session(%L, 1)$$, current_setting('desk.s1')),
  'P0002', 'Session not found at this location', 'another club cannot extend this club''s session');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  format($$select public.extend_desk_session(%L, 0)$$, current_setting('desk.s1')),
  '22023', 'An extension is 1 to 4 hours', 'an extension is 1 to 4 hours');
select extensions.is(
  (select (public.extend_desk_session(current_setting('desk.s1')::uuid, 1)).amount), 1200.00::numeric,
  'the extra hour uses the member rate (800 + 400)');
set local role postgres;
select extensions.is(
  (select upper(interval) from public.court_allocations where source = 'session' and source_id = current_setting('desk.s1')::uuid),
  (select end_at from public.court_sessions where id = current_setting('desk.s1')::uuid),
  'the court allocation follows the new end time');
-- A booking right after the session: the extension must not run into it.
insert into public.bookings (id, club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, status)
select 'd15b0000-0000-4000-8000-0000000000b3', club_id, venue_id, court_id, 'd15e0000-0000-4000-8000-0000000000e2', end_at, end_at + interval '1 hour', 1, 500, 'confirmed'
from public.court_sessions where id = current_setting('desk.s1')::uuid;
insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status)
select club_id, venue_id, court_id, 'booking', id, tstzrange(start_at, end_at, '[)'), 'reserved'
from public.bookings where id = 'd15b0000-0000-4000-8000-0000000000b3';
set local role authenticated;
select extensions.throws_ok(
  format($$select public.extend_desk_session(%L, 1)$$, current_setting('desk.s1')),
  '23P01', 'The court is booked right after this session. It cannot be extended by that much.',
  'an extension cannot run into the next booking');
-- Closing time: Lagao closes at the end of the current hour, so 2 more hours never fit.
set local role postgres;
update public.venues set open_hour = 0,
  close_hour = (extract(hour from now() at time zone 'Asia/Manila')::integer + 1)
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select public.create_desk_rental('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', null, 'Late', 2)$$,
  '22023', 'That would run past closing time. Pick fewer hours.', 'a rental cannot run past the location''s closing time');

-- ---------------------------------------------------------------------------
-- end_desk_session
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000003', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  format($$select public.end_desk_session(%L)$$, current_setting('desk.s1')),
  'P0002', 'Session not found at this location', 'another club cannot end this club''s session');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'd1500000-0000-4000-8000-000000000001', true);
select extensions.is(
  (select (public.end_desk_session(current_setting('desk.s1')::uuid)).status::text), 'completed',
  'assigned staff end the session');
set local role postgres;
select extensions.is(
  (select status::text from public.courts where id = 'd15c0000-0000-4000-8000-0000000000c1'), 'available',
  'the court shows available again, even with a booking later on it');
select extensions.is(
  (select status::text from public.court_allocations where source = 'session' and source_id = current_setting('desk.s1')::uuid), 'completed',
  'the session''s court allocation is completed');
set local role authenticated;
select extensions.throws_ok(
  format($$select public.end_desk_session(%L)$$, current_setting('desk.s1')),
  '55000', 'This session has already ended', 'a session cannot be ended twice');
select extensions.throws_ok(
  format($$select public.extend_desk_session(%L, 1)$$, current_setting('desk.s1')),
  '55000', 'This session has already ended', 'an ended session cannot be extended');
select extensions.throws_ok(
  format($$select public.add_member_to_session(%L, 'd15e0000-0000-4000-8000-0000000000e1')$$, current_setting('desk.s1')),
  '55000', 'This session has already ended', 'an ended session takes no member');

-- Visitors cannot call the desk at all.
set local role anon;
select extensions.throws_ok(
  format($$select public.end_desk_session(%L)$$, current_setting('desk.s3')),
  '42501', null, 'a visitor cannot call the desk functions');

select * from extensions.finish();
rollback;
