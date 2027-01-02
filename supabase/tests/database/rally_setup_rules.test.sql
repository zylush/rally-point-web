begin;
select plan(9);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, aud, role)
values
  ('11111111-0000-0000-0000-000000000001', 'rs-admin@example.com', '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('11111111-0000-0000-0000-000000000002', 'rs-member@example.com', '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');

insert into public.profiles (id, email, full_name, role)
values
  ('11111111-0000-0000-0000-000000000001', 'rs-admin@example.com', 'RS Admin', 'admin'),
  ('11111111-0000-0000-0000-000000000002', 'rs-member@example.com', 'RS Member', 'member');

insert into public.clubs (id, slug, name, is_active)
values ('22222222-0000-0000-0000-000000000001', 'rs-club', 'Rally Setup Club', true);

insert into public.club_accounts (club_id, status)
values ('22222222-0000-0000-0000-000000000001', 'active');

insert into public.club_staff_roles (club_id, user_id, role, is_active)
values ('22222222-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 'admin', true);

insert into public.members (club_id, user_id, member_code, full_name, status)
values ('22222222-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002', 'BR-RS01', 'RS Member', 'active');

insert into public.venues (id, club_id, slug, name, timezone, open_hour, close_hour, is_active)
values ('33333333-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', 'main', 'Main Venue', 'Asia/Manila', 6, 22, true);

insert into public.open_plays (id, club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, status, is_published)
values ('44444444-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', 'Setup Night', now() + interval '1 day', now() + interval '1 day 2 hours', 8, 0, 'all', 'open', true);

insert into public.open_play_registrations (club_id, venue_id, open_play_id, guest_name, status, is_walk_in, fee_amount, platform_fee_php, checked_in_at)
values
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', '44444444-0000-0000-0000-000000000001', 'Alice One', 'confirmed', true, 0, 0, now()),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', '44444444-0000-0000-0000-000000000001', 'Bob Two', 'confirmed', true, 0, 0, now());

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '22222222-0000-0000-0000-000000000001')::text, true);

-- 1. Rejects custom points outside 1..50
select throws_ok(
  $$
  select public.rally_start_or_update(
    '44444444-0000-0000-0000-000000000001',
    jsonb_build_object('scoring_target', 51, 'scoring_mode', 'rally', 'win_by_two', true, 'team_size', 1, 'court_count', 2)
  )
  $$,
  '22023',
  'Points to win must be between 1 and 50',
  'rejects scoring_target above 50'
);

-- 2. Start Rally to 11, Win by 2, Singles, 2 virtual courts
select public.rally_start_or_update(
  '44444444-0000-0000-0000-000000000001',
  jsonb_build_object('scoring_target', 11, 'scoring_mode', 'side_out', 'win_by_two', true, 'team_size', 1, 'court_count', 2, 'counts_for_rating', false)
) as rs1 \gset

select is(
  ((:'rs1'::jsonb) -> 'session' ->> 'court_count')::integer,
  2,
  'stores court_count = 2 for venue without Brinely courts'
);

select public.rally_create_matches(
  '44444444-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'court_name', 'Court 1',
    'team_a_player_ids', jsonb_build_array((:'rs1'::jsonb) -> 'players' -> 0 ->> 'id'),
    'team_b_player_ids', jsonb_build_array((:'rs1'::jsonb) -> 'players' -> 1 ->> 'id')
  ))
) as m1 \gset

-- 3. Change session setup to custom 7 points, Rally, Win by 1 -> running match keeps 11 / Win by 2
select public.rally_start_or_update(
  '44444444-0000-0000-0000-000000000001',
  jsonb_build_object('scoring_target', 7, 'scoring_mode', 'rally', 'win_by_two', false, 'team_size', 1, 'court_count', 2, 'counts_for_rating', false)
) as rs2 \gset

select is(
  ((:'rs2'::jsonb) -> 'matches' -> 0 ->> 'target_points')::integer,
  11,
  'running match keeps target_points = 11 after session setup changes to 7'
);

-- 3b. Plain club member is denied access to Rally setup and scoring RPCs
select set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-0000-0000-000000000002', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '22222222-0000-0000-0000-000000000001')::text, true);

select throws_ok(
  $$
  select public.rally_start_or_update(
    '44444444-0000-0000-0000-000000000001',
    jsonb_build_object('scoring_target', 11)
  )
  $$,
  '42501',
  null,
  'denies plain club member from updating Rally setup'
);

select throws_ok(
  format(
    $$select public.rally_record_score(%L::uuid, 11, 5, false)$$,
    (:'m1'::jsonb) -> 'matches' -> 0 ->> 'id'
  ),
  '42501',
  null,
  'denies plain club member from recording Rally match scores'
);

select set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '22222222-0000-0000-0000-000000000001')::text, true);

-- 4. 11-10 fails on running Win by 2 game without p_ended_early
select throws_ok(
  format(
    $$select public.rally_record_score(%L::uuid, 11, 10, false)$$,
    (:'m1'::jsonb) -> 'matches' -> 0 ->> 'id'
  ),
  '22023',
  null,
  'rejects 11-10 under Win by 2 without p_ended_early'
);

-- 5. 11-10 succeeds when explicitly confirmed as Ended early
select public.rally_record_score(((:'m1'::jsonb) -> 'matches' -> 0 ->> 'id')::uuid, 11, 10, true) as saved_early \gset

select is(
  ((:'saved_early'::jsonb) -> 'matches' -> 0 ->> 'ended_early')::boolean,
  true,
  'marks game saved before win condition as ended_early = true'
);

-- 6. New match uses updated custom 7 points, Win by 1 -> 7-6 wins cleanly
select public.rally_create_matches(
  '44444444-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'court_name', 'Court 2',
    'team_a_player_ids', jsonb_build_array((:'rs2'::jsonb) -> 'players' -> 0 ->> 'id'),
    'team_b_player_ids', jsonb_build_array((:'rs2'::jsonb) -> 'players' -> 1 ->> 'id')
  ))
) as m2 \gset

select public.rally_record_score(((:'m2'::jsonb) -> 'matches' -> 0 ->> 'id')::uuid, 7, 6, false) as saved_custom \gset

select is(
  ((:'saved_custom'::jsonb) -> 'matches' -> 0 ->> 'ended_early')::boolean,
  false,
  '7-6 wins cleanly under custom To 7 / Win by 1'
);

select is(
  ((:'saved_custom'::jsonb) -> 'matches' -> 0 ->> 'winner_side'),
  'a',
  'higher score wins under Win by 1'
);

select * from finish();
rollback;
