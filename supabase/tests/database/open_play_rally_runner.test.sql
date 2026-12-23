begin;
select plan(7);

select has_table('public', 'open_play_rally_sessions', 'has open_play_rally_sessions');
select has_table('public', 'open_play_rally_players', 'has open_play_rally_players');
select has_table('public', 'open_play_rally_matches', 'has open_play_rally_matches');
select ok(
  not has_table_privilege('authenticated', 'public.open_play_rally_sessions', 'SELECT'),
  'direct SELECT revoked on open_play_rally_sessions'
);
select ok(
  has_function_privilege('anon', 'public.get_public_rally_watch(text, uuid)', 'execute'),
  'anon can read public Rally watch board'
);
select ok(
  not has_function_privilege('anon', 'public.rally_record_score(uuid, integer, integer)', 'execute'),
  'anon cannot record Rally scores'
);
select ok(
  not has_function_privilege('anon', 'public.rally_start_or_update(uuid, jsonb)', 'execute'),
  'anon cannot start Rally'
);

select * from finish();
rollback;
