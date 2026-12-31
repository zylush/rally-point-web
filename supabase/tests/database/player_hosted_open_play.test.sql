-- pgTAP behavioral & denied-access tests for 20261231120000_player_hosted_open_play.sql
-- Covers: unconfirmed email denial, club-less cross-midnight creation, public directory listing,
-- anon privacy & payment method redaction, host edit (no updated_at error), strict host/club isolation,
-- Brinely venue auto-approval on confirmed booking, pending recurring series approval & join denial,
-- 3-event cap (series = 1), club admin approval, club-less join + unrated Rally sync + watch payload,
-- and superadmin hide/unhide with denied access for non-superadmins.
begin;
select plan(25);

-- Seed test actors
insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
values
  ('91000000-0000-4000-8000-000000000001', 'ph-unconfirmed@example.com', null, '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('91000000-0000-4000-8000-000000000002', 'ph-host@example.com', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('91000000-0000-4000-8000-000000000003', 'ph-player2@example.com', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('91000000-0000-4000-8000-000000000004', 'ph-clubadmin@example.com', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('91000000-0000-4000-8000-000000000005', 'ph-superadmin@example.com', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');

insert into public.profiles (id, email, full_name, role)
values
  ('91000000-0000-4000-8000-000000000001', 'ph-unconfirmed@example.com', 'PH Unconfirmed', 'member'),
  ('91000000-0000-4000-8000-000000000002', 'ph-host@example.com', 'PH Host', 'member'),
  ('91000000-0000-4000-8000-000000000003', 'ph-player2@example.com', 'PH Player Two', 'member'),
  ('91000000-0000-4000-8000-000000000004', 'ph-clubadmin@example.com', 'PH Club Admin', 'admin'),
  ('91000000-0000-4000-8000-000000000005', 'ph-superadmin@example.com', 'PH Superadmin', 'member');

insert into public.platform_roles (user_id, role)
values ('91000000-0000-4000-8000-000000000005', 'superadmin');

insert into public.clubs (id, slug, name, is_active)
values ('92000000-0000-4000-8000-000000000001', 'ph-test-club', 'Skyline Pickleball Club', true);

insert into public.club_accounts (club_id, status, city)
values ('92000000-0000-4000-8000-000000000001', 'active', 'General Santos');

insert into public.club_staff_roles (club_id, user_id, role, is_active)
values ('92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000004', 'admin', true);

insert into public.venues (id, club_id, slug, name, city, timezone, open_hour, close_hour, is_active)
values ('93000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001', 'skyline-main', 'Skyline Courts', 'General Santos', 'Asia/Manila', 6, 22, true);

insert into public.courts (id, club_id, venue_id, name, status, hourly_rate)
values ('94000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001', '93000000-0000-4000-8000-000000000001', 'Court 1', 'available', 500);

insert into public.members (id, club_id, user_id, member_code, full_name, status)
values ('95000000-0000-4000-8000-000000000001', '92000000-0000-4000-8000-000000000001', '91000000-0000-4000-8000-000000000002', 'PH-HOST1', 'PH Host', 'active');

-- Covering confirmed booking for host at Skyline Courts (2 days ahead, 10:00–12:00 Asia/Manila)
insert into public.bookings (id, club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, status)
values (
  '96000000-0000-4000-8000-000000000001',
  '92000000-0000-4000-8000-000000000001',
  '93000000-0000-4000-8000-000000000001',
  '94000000-0000-4000-8000-000000000001',
  '95000000-0000-4000-8000-000000000001',
  (((now() at time zone 'Asia/Manila')::date + 2) + time '10:00') at time zone 'Asia/Manila',
  (((now() at time zone 'Asia/Manila')::date + 2) + time '12:00') at time zone 'Asia/Manila',
  2, 1000, 'confirmed'::public.booking_status
);

select set_config('test.night_start', ((((now() at time zone 'Asia/Manila')::date + 2) + time '23:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.night_end', ((((now() at time zone 'Asia/Manila')::date + 3) + time '01:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.booked_start', ((((now() at time zone 'Asia/Manila')::date + 2) + time '10:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.booked_end', ((((now() at time zone 'Asia/Manila')::date + 2) + time '12:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.unbooked_start', ((((now() at time zone 'Asia/Manila')::date + 3) + time '16:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.unbooked_end', ((((now() at time zone 'Asia/Manila')::date + 3) + time '18:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.extra_start', ((((now() at time zone 'Asia/Manila')::date + 4) + time '16:00') at time zone 'Asia/Manila')::text, true);
select set_config('test.extra_end', ((((now() at time zone 'Asia/Manila')::date + 4) + time '18:00') at time zone 'Asia/Manila')::text, true);

-- 1. Unconfirmed email user is denied creating a player-hosted event
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
select set_config('request.headers', '{}', true);

select throws_ok(
  format(
    $$
    select public.save_player_hosted_open_play(jsonb_build_object(
      'title', 'Unconfirmed Night',
      'start_at', %L,
      'end_at', %L,
      'capacity', 8,
      'fee', 0,
      'place_mode', 'other',
      'custom_place_name', 'Barangay Covered Gym'
    ))
    $$,
    current_setting('test.night_start'),
    current_setting('test.night_end')
  ),
  '42501',
  null,
  'denies unconfirmed-email user from creating a player-hosted session'
);

-- 2-3. Confirmed host saves a payment method and creates a cross-midnight paid "Other place" event
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select public.save_my_player_payment_method(jsonb_build_object(
  'label', 'Host GCash',
  'provider', 'gcash',
  'account_name', 'PH Host',
  'account_number', '09171234567'
)) as host_pm \gset

select public.save_player_hosted_open_play(jsonb_build_object(
  'title', 'Midnight Barangay Rally',
  'start_at', current_setting('test.night_start'),
  'end_at', current_setting('test.night_end'),
  'capacity', 8,
  'fee', 150,
  'accepts_cash', false,
  'host_payment_method_ids', jsonb_build_array((:'host_pm'::jsonb) ->> 'id'),
  'place_mode', 'other',
  'custom_place_name', 'Barangay Covered Gym',
  'custom_place_city', 'General Santos'
)) as op_other \gset

select set_config('test.op_other_id', (:'op_other'::jsonb) ->> 'id', true);

select is(
  ((:'op_other'::jsonb) ->> 'club_id'),
  null,
  'player-hosted event stores null club_id'
);

select is(
  ((:'op_other'::jsonb) ->> 'venue_approval_status'),
  'not_required',
  'other-place event sets venue_approval_status = not_required'
);

-- 4-6. Anon sees event in public directory, without host_user_id or payment methods
set local role anon;
select set_config('request.jwt.claims', '{}', true);

select ok(
  exists (
    select 1
    from jsonb_array_elements(public.list_public_open_plays('General Santos')) elem
    where (elem -> 'session' ->> 'id') = current_setting('test.op_other_id')
      and (elem -> 'session' ->> 'is_player_hosted')::boolean = true
  ),
  'anon sees player-hosted event in list_public_open_plays with is_player_hosted = true'
);

select public.player_hosted_open_play_detail(current_setting('test.op_other_id')::uuid) as anon_detail \gset

select is(
  ((:'anon_detail'::jsonb) -> 'session') ? 'host_user_id',
  false,
  'anon player_hosted_open_play_detail omits host_user_id'
);

select is(
  jsonb_array_length((:'anon_detail'::jsonb) -> 'payment_methods'),
  0,
  'anon player_hosted_open_play_detail returns empty payment_methods'
);

-- 7. Host edits own event successfully (proves updated_at removal)
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select public.save_player_hosted_open_play(jsonb_build_object(
  'id', current_setting('test.op_other_id'),
  'title', 'Midnight Barangay Rally Updated',
  'start_at', current_setting('test.night_start'),
  'end_at', current_setting('test.night_end'),
  'capacity', 8,
  'fee', 150,
  'accepts_cash', false,
  'host_payment_method_ids', jsonb_build_array((:'host_pm'::jsonb) ->> 'id'),
  'place_mode', 'other',
  'custom_place_name', 'Barangay Covered Gym',
  'custom_place_city', 'General Santos'
)) as op_other_edited \gset

select is(
  (:'op_other_edited'::jsonb) ->> 'title',
  'Midnight Barangay Rally Updated',
  'host can edit own player-hosted event without updated_at error'
);

-- 8-9. Strict isolation: another player and a club admin are denied editing host event
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
select throws_ok(
  format(
    $$
    select public.save_player_hosted_open_play(jsonb_build_object(
      'id', %L,
      'title', 'Hijacked Title',
      'start_at', %L,
      'end_at', %L,
      'capacity', 8,
      'fee', 0,
      'place_mode', 'other',
      'custom_place_name', 'Barangay Covered Gym'
    ))
    $$,
    current_setting('test.op_other_id'),
    current_setting('test.night_start'),
    current_setting('test.night_end')
  ),
  '42501',
  null,
  'denies another player from editing host event'
);

select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '92000000-0000-4000-8000-000000000001')::text, true);
select throws_ok(
  format(
    $$
    select public.save_player_hosted_open_play(jsonb_build_object(
      'id', %L,
      'title', 'Admin Hijacked Title',
      'start_at', %L,
      'end_at', %L,
      'capacity', 8,
      'fee', 0,
      'place_mode', 'other',
      'custom_place_name', 'Barangay Covered Gym'
    ))
    $$,
    current_setting('test.op_other_id'),
    current_setting('test.night_start'),
    current_setting('test.night_end')
  ),
  '42501',
  null,
  'denies club admin from editing player-hosted event'
);

-- 10. Brinely venue with confirmed covering booking auto-approves
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
select set_config('request.headers', '{}', true);

select public.save_player_hosted_open_play(jsonb_build_object(
  'title', 'Booked Skyline Session',
  'start_at', current_setting('test.booked_start'),
  'end_at', current_setting('test.booked_end'),
  'capacity', 8,
  'fee', 0,
  'place_mode', 'brinely',
  'hosted_venue_id', '93000000-0000-4000-8000-000000000001'
)) as op_booked \gset

select is(
  (:'op_booked'::jsonb) ->> 'venue_approval_status',
  'approved',
  'auto-approves Brinely venue when host has a confirmed covering booking'
);

-- 11. Weekly recurring series at Brinely venue without covering booking succeeds and stays pending
select public.save_player_hosted_open_play(jsonb_build_object(
  'title', 'Weekly Skyline Series',
  'start_at', current_setting('test.unbooked_start'),
  'end_at', current_setting('test.unbooked_end'),
  'repeat_weeks', 2,
  'capacity', 8,
  'fee', 0,
  'place_mode', 'brinely',
  'hosted_venue_id', '93000000-0000-4000-8000-000000000001',
  'notes', 'Bring your own paddles'
)) as op_series \gset

select set_config('test.op_series_id', (:'op_series'::jsonb) ->> 'id', true);

select is(
  (:'op_series'::jsonb) ->> 'venue_approval_status',
  'pending',
  'unbooked Brinely venue series creates cleanly and waits for club approval'
);

-- 12. Pending Brinely venue event is hidden from anon
set local role anon;
select set_config('request.jwt.claims', '{}', true);

select is(
  public.player_hosted_open_play_detail(current_setting('test.op_series_id')::uuid),
  null,
  'anon cannot view pending Brinely-venue hosted event'
);

-- 13. Player cannot join pending Brinely-venue event
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);

select throws_ok(
  format($$select public.join_player_hosted_open_play(%L::uuid)$$, current_setting('test.op_series_id')),
  '42501',
  null,
  'denies joining pending Brinely-venue hosted event'
);

-- 14. 4th active hosted event is rejected (series counts as 1 of the 3)
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select throws_ok(
  format(
    $$
    select public.save_player_hosted_open_play(jsonb_build_object(
      'title', 'Fourth Active Event',
      'start_at', %L,
      'end_at', %L,
      'capacity', 8,
      'fee', 0,
      'place_mode', 'other',
      'custom_place_name', 'Another Gym'
    ))
    $$,
    current_setting('test.extra_start'),
    current_setting('test.extra_end')
  ),
  '22023',
  null,
  'enforces max 3 active hosted events (recurring series counts as 1)'
);

-- 15-17. Non-admin denied deciding venue request; club admin approves series and anon sees it
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);

select throws_ok(
  format(
    $$select public.club_decide_hosted_venue_request(%L::uuid, 'approve', null, true)$$,
    current_setting('test.op_series_id')
  ),
  '42501',
  null,
  'denies non-admin from deciding hosted venue request'
);

select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000004', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '92000000-0000-4000-8000-000000000001')::text, true);

select public.club_decide_hosted_venue_request(current_setting('test.op_series_id')::uuid, 'approve', null, true) as decided \gset

select is(
  (:'decided'::jsonb) ->> 'venue_approval_status',
  'approved',
  'club admin approves hosted venue request for series'
);

set local role anon;
select set_config('request.jwt.claims', '{}', true);
select set_config('request.headers', '{}', true);

select ok(
  public.player_hosted_open_play_detail(current_setting('test.op_series_id')::uuid) is not null,
  'anon can view Brinely-venue hosted event after club admin approval'
);

-- 18-21. Convert op_other to free, club-less player2 joins, Rally forces unrated and syncs player2, watch returns Community Open Play
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select public.save_player_hosted_open_play(jsonb_build_object(
  'id', current_setting('test.op_other_id'),
  'title', 'Midnight Barangay Rally Free',
  'start_at', current_setting('test.night_start'),
  'end_at', current_setting('test.night_end'),
  'capacity', 8,
  'fee', 0,
  'accepts_cash', true,
  'place_mode', 'other',
  'custom_place_name', 'Barangay Covered Gym',
  'custom_place_city', 'General Santos'
)) as op_free \gset

select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);

select public.join_player_hosted_open_play(current_setting('test.op_other_id')::uuid) as joined \gset

select is(
  (:'joined'::jsonb) ->> 'status',
  'confirmed',
  'club-less player confirms spot in free player-hosted event'
);

select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select public.rally_start_or_update(
  current_setting('test.op_other_id')::uuid,
  jsonb_build_object('scoring_target', 11, 'scoring_mode', 'side_out', 'win_by_two', true, 'team_size', 2, 'court_count', 1, 'counts_for_rating', true)
) as rally_state \gset

select is(
  ((:'rally_state'::jsonb) -> 'session' ->> 'counts_for_rating')::boolean,
  false,
  'trigger forces counts_for_rating = false on player-hosted Rally session'
);

select ok(
  exists (
    select 1
    from jsonb_array_elements((:'rally_state'::jsonb) -> 'players') pl
    where (pl ->> 'user_id') = '91000000-0000-4000-8000-000000000003'
  ),
  'rally_sync_players_internal syncs club-less player when club_id is null'
);

set local role anon;
select set_config('request.jwt.claims', '{}', true);

select is(
  (public.public_rally_watch_by_id(current_setting('test.op_other_id')::uuid) -> 'club' ->> 'name'),
  'Community Open Play',
  'public_rally_watch_by_id returns Community Open Play for player-hosted session'
);

-- 22-25. Non-superadmin denied hiding; superadmin hides & unhides event
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);

select throws_ok(
  format(
    $$select public.platform_set_open_play_hidden(%L::uuid, true, 'spam')$$,
    current_setting('test.op_other_id')
  ),
  '42501',
  null,
  'denies non-superadmin from hiding player-hosted event'
);

select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000005', 'role', 'authenticated')::text, true);

select public.platform_set_open_play_hidden(current_setting('test.op_other_id')::uuid, true, 'Moderation review') as hidden_res \gset

select is(
  ((:'hidden_res'::jsonb) ->> 'hidden_by_platform')::boolean,
  true,
  'superadmin can hide player-hosted event'
);

set local role anon;
select set_config('request.jwt.claims', '{}', true);

select is(
  public.player_hosted_open_play_detail(current_setting('test.op_other_id')::uuid),
  null,
  'anon cannot view event hidden by platform superadmin'
);

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '91000000-0000-4000-8000-000000000005', 'role', 'authenticated')::text, true);
select public.platform_set_open_play_hidden(current_setting('test.op_other_id')::uuid, false, null) as unhidden_res \gset

set local role anon;
select set_config('request.jwt.claims', '{}', true);

select ok(
  public.player_hosted_open_play_detail(current_setting('test.op_other_id')::uuid) is not null,
  'anon can view event again after superadmin unhides it'
);

select * from finish();
rollback;
