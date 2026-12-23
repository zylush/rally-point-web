begin;
select plan(7);

select has_table('public', 'open_play_managers', 'has open_play_managers table');
select has_table('public', 'open_play_messages', 'has open_play_messages table');
select ok(
  not has_table_privilege('authenticated', 'public.open_play_managers', 'SELECT'),
  'direct SELECT revoked on open_play_managers'
);
select ok(
  not has_table_privilege('authenticated', 'public.open_play_messages', 'SELECT'),
  'direct SELECT revoked on open_play_messages'
);
select ok(
  not has_function_privilege('anon', 'public.club_set_open_play_manager(uuid, uuid, boolean, boolean)', 'execute'),
  'anon cannot assign managers'
);
select ok(
  not has_function_privilege('anon', 'public.list_open_play_messages(uuid, integer)', 'execute'),
  'anon cannot read group chat'
);
select ok(
  not has_function_privilege('anon', 'public.send_open_play_message(uuid, text, boolean)', 'execute'),
  'anon cannot post in group chat'
);

select * from finish();
rollback;
