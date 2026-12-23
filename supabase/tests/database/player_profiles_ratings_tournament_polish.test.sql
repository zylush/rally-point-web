begin;
select plan(10);

select has_column('public', 'profiles', 'self_skill_level', 'profiles has self_skill_level');
select has_column('public', 'profiles', 'show_rating_publicly', 'profiles has show_rating_publicly');
select has_column('public', 'profiles', 'show_match_history_publicly', 'profiles has show_match_history_publicly');
select has_table('public', 'player_season_ratings', 'has player_season_ratings table');
select has_table('public', 'player_badges', 'has player_badges table');
select ok(
  has_function_privilege('anon', 'public.get_public_player_profile(uuid)', 'execute'),
  'anon can call get_public_player_profile'
);
select ok(
  not has_function_privilege('anon', 'public.update_my_player_profile(text, text, text, boolean, boolean)', 'execute'),
  'anon cannot call update_my_player_profile'
);
select ok(
  not has_function_privilege('anon', 'public.get_my_player_stats()', 'execute'),
  'anon cannot call get_my_player_stats'
);

insert into auth.users (id, email, raw_user_meta_data) values
  ('9f000000-0000-4000-8000-000000000001', 'profile-super@fixture.invalid', '{"full_name":"Super Hidden"}'::jsonb),
  ('9f000000-0000-4000-8000-000000000002', 'profile-anon@fixture.invalid', '{"full_name":"Anon Bio"}'::jsonb);

insert into public.platform_roles (user_id) values ('9f000000-0000-4000-8000-000000000001');
update public.profiles
set open_play_roster_visibility = 'hidden',
    bio = 'Identifying bio text'
where id = '9f000000-0000-4000-8000-000000000002';

set local role anon;
select is(
  public.get_public_player_profile('9f000000-0000-4000-8000-000000000001'::uuid),
  null,
  'get_public_player_profile hides platform superadmin accounts'
);
select is(
  (public.get_public_player_profile('9f000000-0000-4000-8000-000000000002'::uuid) ->> 'bio'),
  null,
  'get_public_player_profile masks bio when visibility is hidden'
);

select * from finish();
rollback;
