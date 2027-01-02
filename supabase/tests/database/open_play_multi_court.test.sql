begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(54);

-- Users: 1 admin, 2 staff, 3 to 5 players of club A; 6 admin of club B; 7 platform superadmin.
insert into auth.users (id, email, raw_user_meta_data)
select ('3c000000-0000-4000-8000-00000000000' || n)::uuid, 'opmc-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'OPMC User ' || n)
from generate_series(1, 7) n;
update auth.users set email_confirmed_at = now() where id::text like '3c000000-%';
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '3c000000-0000-4000-8000-000000000001', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '3c000000-0000-4000-8000-000000000002', 'staff'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '3c000000-0000-4000-8000-000000000006', 'admin');
insert into public.platform_roles (user_id, role) values ('3c000000-0000-4000-8000-000000000007', 'superadmin');
update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as club, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab' as venue,
       'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac' as other_venue, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad' as other_court,
       'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbe' as foreign_court \gset
insert into public.courts (club_id, venue_id, name, hourly_rate)
select :'club', :'venue', 'MC ' || n, 100 from generate_series(1, 4) n;
select (select id from public.courts where name = 'MC 1') as c1, (select id from public.courts where name = 'MC 2') as c2,
       (select id from public.courts where name = 'MC 3') as c3, (select id from public.courts where name = 'MC 4') as c4 \gset
update public.courts set status = 'maintenance' where id = :'c4';
select ((date_trunc('day', now() at time zone 'Asia/Manila') + interval '3 days 9 hours') at time zone 'Asia/Manila') as t0 \gset

create function pg_temp.act_as(p_n integer) returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', '3c000000-0000-4000-8000-00000000000' || p_n, 'role', 'authenticated')::text, true);
  select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
$$;
create function pg_temp.courts_held(p_op uuid) returns text language sql security definer as $$
  select coalesce(string_agg(c.name, ',' order by c.name), '')
  from public.court_allocations a join public.courts c on c.id = a.court_id
  where a.source = 'open_play' and a.status = 'reserved'
    and (a.source_id = p_op or a.source_id in (select id from public.open_play_courts where open_play_id = p_op))
$$;
grant execute on function pg_temp.act_as(integer), pg_temp.courts_held(uuid) to authenticated;

-- 1-4: access
select extensions.ok(not exists (
  select 1 from (values ('anon'), ('authenticated'), ('service_role')) r(name)
  where has_table_privilege(r.name, 'public.open_play_courts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')),
  'no API role reaches the session courts table');
select extensions.ok(not has_function_privilege('anon', 'public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.club_manage_mark_open_play_refunded(uuid)', 'EXECUTE'), 'visitors cannot call the new functions');
set local role authenticated;
select pg_temp.act_as(3);
select extensions.throws_ok(format('select * from public.open_play_available_courts(%L, %L, %L, %L)', :'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'),
  '42501', null, 'a player cannot list free courts');
select pg_temp.act_as(6);
select extensions.throws_ok(format('select * from public.open_play_available_courts(%L, %L, %L, %L)', :'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'),
  '42501', null, 'another club''s admin cannot list free courts');

-- 5-7: only admins save
select pg_temp.act_as(2);
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L]::uuid[], p_club_id => %L, p_title => ''X'', p_start_at => %L, p_end_at => %L)',
  :'c1', :'club', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'), '42501', null, 'staff cannot create a session');
select pg_temp.act_as(6);
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L]::uuid[], p_club_id => %L, p_title => ''X'', p_start_at => %L, p_end_at => %L)',
  :'c1', :'club', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'), '42501', null, 'another club''s admin cannot create a session');
select pg_temp.act_as(1);
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_venue_id => %L, p_title => ''X'', p_start_at => %L, p_end_at => %L)',
  :'c1', :'foreign_court', :'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'), 'P0002', null, 'another club''s court is refused');

-- 8-13: create with several courts, duplicates and nulls dropped
select public.club_manage_save_open_play(p_court_ids => array[:'c2', null, :'c1', :'c2']::uuid[], p_club_id => :'club', p_venue_id => :'venue',
  p_title => 'Two courts', p_start_at => :'t0'::timestamptz, p_end_at => :'t0'::timestamptz + interval '2 hours', p_capacity => 4, p_fee => 200, p_platform_fee_php => 15)::text as saved \gset
select (:'saved'::jsonb ->> 'id') as op \gset
select extensions.is(:'saved'::jsonb -> 'court_ids', jsonb_build_array(:'c2', :'c1'), 'courts keep the chosen order without repeats');
select extensions.is(:'saved'::jsonb ->> 'court_id', :'c2', 'the first chosen court stays the main court');
select extensions.is(jsonb_array_length(:'saved'::jsonb -> 'courts'), 2, 'the payload names both courts');
select extensions.is(pg_temp.courts_held(:'op'), 'MC 1,MC 2', 'both courts are reserved');
select extensions.is((select string_agg(court_name, ',' order by court_name) from public.public_schedule where id = :'op'::uuid), 'MC 1,MC 2', 'the schedule board has one row per court');
select extensions.is((select string_agg(name, ',' order by name) from public.open_play_available_courts(:'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '1 hour')
  where is_available and name like 'MC %'), 'MC 3', 'taken and out-of-service courts are not free');

-- 14-20: conflicts are all or nothing
select extensions.is((select string_agg(name, ',' order by name) from public.open_play_available_courts(:'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '1 hour', :'op')
  where is_available and name like 'MC %'), 'MC 1,MC 2,MC 3', 'a session being edited does not block itself');
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_venue_id => %L, p_title => ''Clash'', p_start_at => %L, p_end_at => %L)',
  :'c3', :'c1', :'club', :'venue', :'t0'::timestamptz + interval '1 hour', :'t0'::timestamptz + interval '3 hours'),
  '23P01', 'MC 1 is already reserved during that time. Pick another court or time.', 'a clash names the taken court');
select extensions.is((select count(*)::integer from public.public_schedule where court_name = 'MC 3'), 0, 'nothing is saved when one court is taken');
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_venue_id => %L, p_title => ''Closed'', p_start_at => %L, p_end_at => %L)',
  :'c3', :'c4', :'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'), '22023', 'MC 4 is out of service. Pick another court.', 'an out-of-service court is refused');
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_venue_id => %L, p_title => ''Far'', p_start_at => %L, p_end_at => %L)',
  :'c3', :'other_court', :'club', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '2 hours'), '22023', null, 'courts of two locations cannot be mixed');
select pg_temp.act_as(3);
select extensions.throws_ok(format('select public.hold_court_booking(%L, %L, %L, %L::date, 9, 1)', :'club', :'venue', :'c1', (:'t0'::timestamptz at time zone 'Asia/Manila')::date),
  null, null, 'a player cannot book the second reserved court');
select pg_temp.act_as(1);
select extensions.lives_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_venue_id => %L, p_title => ''Next'', p_start_at => %L, p_end_at => %L)',
  :'c1', :'c2', :'club', :'venue', :'t0'::timestamptz + interval '2 hours', :'t0'::timestamptz + interval '3 hours'), 'the same courts are free right after the session');

-- 21-27: editing
select public.club_manage_save_open_play(p_club_id => :'club', p_open_play_id => :'op', p_venue_id => :'venue', p_court_id => :'c2',
  p_title => 'Renamed', p_start_at => :'t0'::timestamptz, p_end_at => :'t0'::timestamptz + interval '2 hours', p_capacity => 4, p_fee => 200, p_platform_fee_php => 15)::text as saved \gset
select extensions.is(:'saved'::jsonb -> 'court_ids', jsonb_build_array(:'c2', :'c1'), 'the earlier save signature keeps the extra courts');
select public.club_manage_save_open_play(p_court_ids => array[:'c3', :'c1']::uuid[], p_club_id => :'club', p_open_play_id => :'op', p_venue_id => :'venue',
  p_title => 'Renamed', p_start_at => :'t0'::timestamptz, p_end_at => :'t0'::timestamptz + interval '2 hours', p_capacity => 4, p_fee => 200, p_platform_fee_php => 15)::text as saved \gset
select extensions.is(pg_temp.courts_held(:'op'), 'MC 1,MC 3', 'changing courts frees the old one and keeps the rest');
select extensions.is(:'saved'::jsonb ->> 'court_id', :'c3', 'the main court follows the new choice');
select extensions.throws_ok(format('select public.club_manage_save_open_play(p_court_ids => array[%L, %L]::uuid[], p_club_id => %L, p_open_play_id => %L, p_venue_id => %L, p_title => ''Late'', p_start_at => %L, p_end_at => %L)',
  :'c3', :'c1', :'club', :'op', :'venue', :'t0'::timestamptz, :'t0'::timestamptz + interval '3 hours'), '23P01', null, 'an edit that runs into the next session is refused');
select extensions.is(pg_temp.courts_held(:'op'), 'MC 1,MC 3', 'a refused edit keeps the courts it had');
select public.club_manage_save_open_play(p_club_id => :'club', p_open_play_id => :'op', p_venue_id => :'venue', p_court_id => null,
  p_title => 'Floor', p_start_at => :'t0'::timestamptz, p_end_at => :'t0'::timestamptz + interval '2 hours', p_capacity => 4, p_fee => 200, p_platform_fee_php => 15)::text as saved \gset
select extensions.is(pg_temp.courts_held(:'op'), '', 'open floor frees every court');
select extensions.is((select count(*)::integer from public.public_schedule where id = :'op'::uuid and court_id is null), 1, 'an open floor session keeps one schedule row');
select public.club_manage_save_open_play(p_court_ids => array[:'c1', :'c3']::uuid[], p_club_id => :'club', p_open_play_id => :'op', p_venue_id => :'venue',
  p_title => 'Paid', p_start_at => :'t0'::timestamptz, p_end_at => :'t0'::timestamptz + interval '2 hours', p_capacity => 4, p_fee => 200, p_platform_fee_php => 15);

-- 28-38: cancelling flags the people who paid
select pg_temp.act_as(3);
select public.member_join_open_play(:'op')::text as j3 \gset
select pg_temp.act_as(4);
select public.member_join_open_play(:'op')::text as j4 \gset
select pg_temp.act_as(5);
select public.member_join_open_play(:'op')::text as j5 \gset
set local role postgres;
select (select r.id from public.open_play_registrations r join public.members m on m.id = r.member_id where r.open_play_id = :'op'::uuid and m.user_id::text like '%3') as r3,
       (select r.id from public.open_play_registrations r join public.members m on m.id = r.member_id where r.open_play_id = :'op'::uuid and m.user_id::text like '%4') as r4,
       (select r.id from public.open_play_registrations r join public.members m on m.id = r.member_id where r.open_play_id = :'op'::uuid and m.user_id::text like '%5') as r5 \gset
set local role authenticated;
select pg_temp.act_as(3);
select public.member_submit_open_play_payment(:'r3', 'REF-3');
select pg_temp.act_as(1);
select public.staff_decide_open_play_registration(:'r4', 'confirm');
select public.staff_add_open_play_walk_in(:'op', null, 'Door guest', 'cash', 200)::text as walk_in \gset
select extensions.throws_ok(format('select public.club_manage_mark_open_play_refunded(%L)', :'r3'), '22023', null, 'a live registration has no refund to mark');
select extensions.is(public.club_manage_cancel_open_play(:'op') ->> 'status', 'cancelled', 'the admin cancels the session');
select extensions.is(pg_temp.courts_held(:'op'), '', 'cancelling frees every court');
select (select elem::text from jsonb_array_elements(public.club_manage_open_plays(:'club', true, :'venue')) elem where elem ->> 'id' = :'op') as listed \gset
select extensions.is((:'listed'::jsonb ->> 'manual_refund_count')::integer, 2, 'a sent payment and a desk-confirmed payment are flagged');
select extensions.ok(:'listed'::jsonb ->> 'cancelled_at' is not null, 'the cancel time is recorded');
set local role postgres;
select extensions.is((select refund_status from public.open_play_registrations where id = (:'walk_in'::jsonb ->> 'id')::uuid), 'none', 'a cash walk-in is settled at the door');
select extensions.is((select status || '/' || refund_status from public.open_play_registrations where id = :'r5'), 'cancelled/none', 'an unpaid hold is closed without a refund');
select extensions.is((select count(*)::integer from public.notifications where title = 'Manual refund for cancelled open play' and user_id::text like '3c000000-%'), 2, 'each paid player is told once');
set local role authenticated;
select pg_temp.act_as(2);
select extensions.throws_ok(format('select public.club_manage_mark_open_play_refunded(%L)', :'r4'), '42501', null, 'staff cannot mark a refund');
select pg_temp.act_as(6);
select extensions.throws_ok(format('select public.club_manage_mark_open_play_refunded(%L)', :'r4'), '42501', null, 'another club''s admin cannot mark a refund');
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(format('select public.club_manage_mark_open_play_refunded(%L)', :'r4'), 'P0002', null, 'from their own club they cannot find it');

-- 39-44: refunded, declined
select pg_temp.act_as(1);
select extensions.is(public.club_manage_mark_open_play_refunded(:'r4') ->> 'refund_status', 'refunded', 'the admin marks the refund done');
select extensions.is(public.club_manage_mark_open_play_refunded(:'r4') ->> 'refund_status', 'refunded', 'marking it twice changes nothing');
select extensions.is(public.staff_decide_open_play_registration(:'r3', 'reject', 'No money arrived') ->> 'refund_status', 'none', 'declining a payment clears its refund flag');
select extensions.is((select (elem ->> 'manual_refund_count')::integer from jsonb_array_elements(public.club_manage_open_plays(:'club', true, :'venue')) elem where elem ->> 'id' = :'op'), 0, 'no refund is left to do');
set local role postgres;
select extensions.is((select refunded_by from public.open_play_registrations where id = :'r4'), '3c000000-0000-4000-8000-000000000001'::uuid, 'who refunded is recorded');
select extensions.is((select count(*)::integer from public.notifications where title = 'Manual refund for cancelled open play' and user_id::text like '3c000000-%'), 2, 'no second refund notice is sent');

-- 45-50: weekly series
set local role authenticated;
select pg_temp.act_as(1);
select public.club_manage_create_open_play_series(jsonb_build_object('title', 'Weekly', 'venue_id', :'venue', 'court_ids', jsonb_build_array(:'c1', :'c3'),
  'start_at', :'t0'::timestamptz + interval '5 hours', 'end_at', :'t0'::timestamptz + interval '7 hours', 'capacity', 4, 'fee', 100, 'repeat_weeks', 2))::text as series \gset
select (:'series'::jsonb -> 'session_ids' ->> 0) as s1, (:'series'::jsonb -> 'session_ids' ->> 1) as s2 \gset
select extensions.is(pg_temp.courts_held(:'s1') || ' ' || pg_temp.courts_held(:'s2'), 'MC 1,MC 3 MC 1,MC 3', 'every week reserves both courts');
select extensions.throws_ok(format('select public.club_manage_create_open_play_series(%L::jsonb)', jsonb_build_object('title', 'Clash', 'venue_id', :'venue', 'court_ids', jsonb_build_array(:'c2', :'c3'),
  'start_at', :'t0'::timestamptz - interval '7 days' + interval '14 days 5 hours', 'end_at', :'t0'::timestamptz - interval '7 days' + interval '14 days 6 hours', 'repeat_weeks', 2)),
  '23P01', null, 'a series that clashes in one week is refused');
select extensions.is((select count(*)::integer from public.public_schedule where title = 'Open play' and court_name = 'MC 2' and start_at > :'t0'::timestamptz + interval '4 hours'), 0, 'a refused series leaves nothing behind');
select pg_temp.act_as(3);
select public.member_join_open_play(:'s1');
set local role postgres;
select (select id from public.open_play_registrations where open_play_id = :'s1'::uuid) as rs \gset
set local role authenticated;
select public.member_submit_open_play_payment(:'rs', 'REF-S');
select pg_temp.act_as(1);
select extensions.is((public.club_manage_cancel_open_play_series((:'series'::jsonb ->> 'series_id')::uuid) ->> 'cancelled_count')::integer, 2, 'the series is cancelled');
select extensions.is(pg_temp.courts_held(:'s1') || pg_temp.courts_held(:'s2'), '', 'cancelling the series frees every court');
set local role postgres;
select extensions.ok((select refund_status = 'manual_refund_required' from public.open_play_registrations where id = :'rs')
  and (select cancelled_at is not null from public.open_plays where id = :'s1'::uuid), 'a paid series player is flagged and the cancel time recorded');

-- 51-52: delete frees every court
set local role authenticated;
select pg_temp.act_as(1);
select public.club_manage_save_open_play(p_court_ids => array[:'c1', :'c3']::uuid[], p_club_id => :'club', p_venue_id => :'venue',
  p_title => 'Empty', p_start_at => :'t0'::timestamptz + interval '8 hours', p_end_at => :'t0'::timestamptz + interval '9 hours') ->> 'id' as gone \gset
select public.club_manage_delete_open_play(:'gone');
set local role postgres;
select extensions.is((select count(*)::integer from public.court_allocations where court_id in (:'c1', :'c3') and "interval" && tstzrange(:'t0'::timestamptz + interval '8 hours', :'t0'::timestamptz + interval '9 hours')), 0, 'deleting frees every court');
select extensions.is((select count(*)::integer from public.open_play_courts where open_play_id = :'gone'::uuid), 0, 'deleting removes its court rows');

-- 53-54: superadmin works in a named club and is audited
set local role authenticated;
select pg_temp.act_as(7);
select extensions.ok(public.club_manage_mark_open_play_refunded(:'rs') ->> 'refund_status' = 'refunded', 'the superadmin marks a refund in the named club');
set local role postgres;
select extensions.is((select count(*)::integer from public.platform_audit_log where action = 'open_play.refund_marked'), 1, 'the superadmin refund is audited');

select * from extensions.finish();
rollback;
