-- pgTAP tests for multi-select Open Play skill levels and 'novice' player profile level.
begin;
select plan(20);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_plays' and column_name = 'skill_levels'
  ),
  'open_plays.skill_levels column exists'
);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_plays' and column_name = 'skill_level_other'
  ),
  'open_plays.skill_level_other column exists'
);

select ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'open_play_series' and column_name = 'skill_levels'
  ),
  'open_play_series.skill_levels column exists'
);

select ok(
  (select skill_levels = array['beginner', 'novice', 'intermediate', 'other']::text[]
     and skill_level_other = 'DUPR 3.25+'
     and legacy_skill_level = 'all'::public.skill_level
   from private.normalize_open_play_skill_levels(
     array['intermediate', 'Novice', 'beginner', 'other', 'novice'],
     'all'::public.skill_level,
     '  DUPR   3.25+  '
   )),
  'normalize_open_play_skill_levels deduplicates, orders canonically, and trims other text'
);

select throws_ok(
  $$select * from private.normalize_open_play_skill_levels(array['beginner', 'other'], 'all'::public.skill_level, '   ')$$,
  '22023',
  'Please specify the other skill level',
  'other requires non-empty text'
);

select throws_ok(
  $$select * from private.normalize_open_play_skill_levels(array['pro'], 'all'::public.skill_level, null)$$,
  '22023',
  'Invalid skill level selected',
  'unknown skill level token is rejected'
);

select ok(
  (select skill_levels = array['beginner']::text[]
     and skill_level_other is null
     and legacy_skill_level = 'beginner'::public.skill_level
   from private.normalize_open_play_skill_levels(
     array['beginner'],
     'all'::public.skill_level,
     'ignored text'
   )),
  'single legacy level syncs legacy_skill_level and clears unused other text'
);

select ok(
  (select skill_levels = array[]::text[]
     and skill_level_other is null
     and legacy_skill_level = 'all'::public.skill_level
   from private.normalize_open_play_skill_levels(null, 'all'::public.skill_level, null)),
  'empty/all normalizes to empty array with legacy all'
);

select ok(
  (select pg_get_constraintdef(oid) like '%novice%'
   from pg_constraint
   where conname = 'profiles_self_skill_level_check'),
  'profiles_self_skill_level_check permits novice'
);

select ok(
  not has_function_privilege('anon', 'public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'execute'),
  'anon cannot execute 18-arg club_manage_save_open_play'
);

select ok(
  has_function_privilege('authenticated', 'public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'execute'),
  'authenticated can execute 18-arg club_manage_save_open_play (RBAC checked inside)'
);

select ok(
  has_function_privilege('anon', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'execute'),
  'anon can execute list_public_open_plays directory RPC'
);

insert into auth.users (id, email, raw_user_meta_data) values
  ('2a000000-0000-4000-8000-000000000001', 'levels-admin@fixture.invalid', '{"full_name":"Levels Admin"}'::jsonb);
insert into public.club_staff_roles (club_id, user_id, role) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2a000000-0000-4000-8000-000000000001', 'admin');
update public.club_accounts set status = 'active' where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claims', '{"sub":"2a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select set_config('test.saved', public.club_manage_save_open_play(
  p_club_id => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_venue_id => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', p_title => 'Two Levels',
  p_start_at => now() + interval '2 days', p_end_at => now() + interval '2 days 2 hours',
  p_skill_levels => array['intermediate', 'novice'])::text, true);
select is(current_setting('test.saved')::jsonb -> 'skill_levels', '["novice", "intermediate"]'::jsonb, 'an admin saves two levels');
select is(current_setting('test.saved')::jsonb ->> 'skill_level', 'all', 'two levels keep the old single level at all');

select set_config('test.old', public.club_manage_save_open_play(
  p_club_id => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_open_play_id => null, p_venue_id => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', p_court_id => null, p_title => 'Old Screen',
  p_start_at => now() + interval '3 days', p_end_at => now() + interval '3 days 2 hours', p_capacity => 8, p_fee => 0,
  p_skill_level => 'beginner', p_notes => null, p_is_published => true, p_signup_deadline => null,
  p_eligibility => 'everyone', p_platform_fee_php => 0, p_waitlist_offer_minutes => 120)::text, true);
select is(current_setting('test.old')::jsonb -> 'skill_levels', '["beginner"]'::jsonb,
  'the site published before this release still saves with its sixteen values');

select set_config('test.series', public.club_manage_create_open_play_series(jsonb_build_object(
  'title', 'Weekly Others', 'venue_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'start_at', now() + interval '4 days', 'end_at', now() + interval '4 days 2 hours',
  'repeat_weeks', 2, 'skill_levels', jsonb_build_array('other'), 'skill_level_other', 'DUPR 4.0'))::text, true);
reset role;
select is((select count(*)::int from public.open_plays where series_id = (current_setting('test.series')::jsonb ->> 'series_id')::uuid
  and skill_levels = array['other'] and skill_level_other = 'DUPR 4.0'), 2, 'every week of a series carries its levels');

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select set_config('test.novice', public.list_public_open_plays(p_skill_level => 'novice')::text, true);
select ok(strpos(current_setting('test.novice'), 'Two Levels') > 0, 'visitors find the session by one of its levels');
select ok(strpos(current_setting('test.novice'), 'Old Screen') = 0, 'and not a session for another level');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"2a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$select public.update_my_player_profile('novice')$$, 'a player can call themselves novice');
select throws_ok($$select public.update_my_player_profile('pro')$$, '22023', null, 'an unknown level is refused');
reset role;

select * from finish();
rollback;
