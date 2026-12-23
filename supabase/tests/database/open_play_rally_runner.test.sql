begin;
select plan(11);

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

insert into auth.users (id, email, raw_user_meta_data) values
  ('9e000000-0000-4000-8000-000000000001', 'rally-admin@fixture.invalid', '{"full_name":"Rally Admin"}'::jsonb);

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9e000000-0000-4000-8000-000000000001', 'admin');

do $$
declare
  v_club uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_venue uuid;
  v_op uuid;
  v_rs uuid;
  v_p1 uuid;
  v_p2 uuid;
  v_m_void uuid;
begin
  select id into v_venue from public.venues where club_id = v_club and is_active limit 1;
  insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, status, is_published)
  values (v_club, v_venue, 'Rally Validation Test', now() + interval '2 days', now() + interval '2 days 2 hours', 8, 0, 'all', 'open', true)
  returning id into v_op;

  insert into public.open_play_rally_sessions (club_id, open_play_id, mode, team_size, scoring_target, status)
  values (v_club, v_op, 'fair_rotation', 1, 11, 'live')
  returning id into v_rs;

  insert into public.open_play_rally_players (club_id, rally_session_id, display_name, public_display_name)
  values (v_club, v_rs, 'Player One', 'Player O.') returning id into v_p1;
  insert into public.open_play_rally_players (club_id, rally_session_id, display_name, public_display_name)
  values (v_club, v_rs, 'Player Two', 'Player T.') returning id into v_p2;

  insert into public.open_play_rally_matches (club_id, rally_session_id, round_number, court_name, status, team_a_player_ids, team_b_player_ids)
  values (v_club, v_rs, 1, 'Court 1', 'voided', array[v_p1], array[v_p2])
  returning id into v_m_void;

  perform set_config('test.rally_op', v_op::text, true);
  perform set_config('test.rally_p1', v_p1::text, true);
  perform set_config('test.rally_void_match', v_m_void::text, true);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '9e000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

select throws_ok(
  $$select public.rally_create_matches(
    current_setting('test.rally_op')::uuid,
    jsonb_build_array(jsonb_build_object(
      'court_name', 'Court 1',
      'team_a_player_ids', jsonb_build_array(current_setting('test.rally_p1')::uuid),
      'team_b_player_ids', jsonb_build_array('00000000-0000-4000-8000-000000000099'::uuid)
    ))
  )$$,
  '22023',
  null,
  'rally_create_matches rejects foreign player IDs'
);

select throws_ok(
  $$select public.rally_record_score(current_setting('test.rally_void_match')::uuid, 11, 5)$$,
  '22023',
  null,
  'rally_record_score rejects scoring a voided match'
);

select is(
  public.rally_end_session(current_setting('test.rally_op')::uuid) -> 'session' ->> 'status',
  'completed',
  'rally_end_session marks session completed'
);

select throws_ok(
  $$select public.rally_create_matches(
    current_setting('test.rally_op')::uuid,
    jsonb_build_array(jsonb_build_object(
      'court_name', 'Court 1',
      'team_a_player_ids', jsonb_build_array(current_setting('test.rally_p1')::uuid),
      'team_b_player_ids', jsonb_build_array(current_setting('test.rally_p1')::uuid)
    ))
  )$$,
  '22023',
  null,
  'rally_create_matches rejects matches after session has ended'
);

select * from finish();
rollback;
