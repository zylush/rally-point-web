begin;
select plan(8);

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

select * from finish();
rollback;
