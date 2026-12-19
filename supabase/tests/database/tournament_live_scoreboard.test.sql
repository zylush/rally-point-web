begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(28);

-- Fixtures:
--   user 1: Gensan member
--   user 2: Gensan non-scorer staff
--   user 3: Gensan tournament-designated staff scorer
--   user 4: Gensan admin
--   user 5: Foreign Club B admin
--   user 6: Platform superadmin
insert into auth.users (id, email, raw_user_meta_data)
select ('7c000000-0000-4000-8000-00000000000' || n)::uuid, 'tlive-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Live Test User ' || n)
from generate_series(1, 6) n;

insert into public.platform_roles (user_id) values ('7c000000-0000-4000-8000-000000000006');
delete from public.members where user_id = '7c000000-0000-4000-8000-000000000006';

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '7c000000-0000-4000-8000-000000000002', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '7c000000-0000-4000-8000-000000000003', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '7c000000-0000-4000-8000-000000000004', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '7c000000-0000-4000-8000-000000000005', 'admin');

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.members (club_id, member_code, full_name, status, membership_type)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'TL-' || lpad(n::text, 3, '0'), 'Live Player ' || lpad(n::text, 2, '0'), 'active', null
from generate_series(1, 8) n;

insert into public.courts (id, club_id, venue_id, name, status, hourly_rate)
select
  ('7d000000-0000-4000-8000-00000000000' || n)::uuid,
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  (select id from public.venues where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' order by created_at asc limit 1),
  'Live Court ' || n,
  'available',
  400
from generate_series(1, 2) n
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 1-3: Schema, covering indexes, closed RLS, and function security
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'public.club_tournament_matches'::regclass)
  and not has_table_privilege('anon', 'public.club_tournament_matches', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_matches', 'SELECT, INSERT, UPDATE, DELETE')
  and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'club_tournament_matches_live_scorer')
  and exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'club_tournament_matches_live_tv'),
  'club_tournament_matches remains locked down and carries live scoreboard covering indexes');

select extensions.is(
  (select count(*)::int from information_schema.columns
   where table_schema = 'public' and table_name = 'club_tournament_matches'
     and column_name in (
       'live_scoring_mode', 'live_target_points', 'live_win_by_two',
       'live_score_a', 'live_score_b', 'live_set_number',
       'live_sets_a', 'live_sets_b', 'live_completed_sets',
       'live_serving_side', 'live_server_number', 'live_history',
       'live_started_at', 'live_updated_at', 'live_scorer_id', 'is_featured_on_tv'
     )),
  16, 'all 16 live scoreboard columns exist on club_tournament_matches');

select extensions.is(
  (select count(*)::int from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where ((n.nspname = 'private' and p.proname in ('live_match_fields_json', 'tournament_detail_payload'))
       or (n.nspname = 'public' and p.proname in (
         'staff_score_tournament_match_v2', 'staff_void_tournament_match',
         'staff_start_live_match', 'staff_record_live_point', 'staff_undo_live_point',
         'staff_reset_live_match', 'staff_finalize_live_match', 'staff_set_featured_live_match',
         'get_public_club_live_scoreboard'
       )))
     and p.prosecdef
     and p.proowner = 'postgres'::regrole
     and array_to_string(p.proconfig, ',') like '%search_path=%'),
  11, 'all 11 live scoreboard functions are owned by postgres, SECURITY DEFINER, with search_path locked');

-- Setup live single-game 4-team bracket (M1: Team 1 vs Team 4, M2: Team 2 vs Team 3)
-- plus Best-of-3 2-team Finals tournament.
set local role authenticated;
select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

do $$
declare
  v_p1 uuid[];
  v_p2 uuid[];
  v_t1 jsonb;
  v_t2 jsonb;
begin
  set local role postgres;
  select array_agg(id order by member_code) into v_p1
  from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and member_code between 'TL-001' and 'TL-008';

  select array_agg(id order by member_code) into v_p2
  from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and member_code between 'TL-001' and 'TL-004';
  set local role authenticated;

  v_t1 := public.admin_create_tournament_v2(
    'Live Single Bracket', 'single_elimination', 2, null, true, null, null, v_p1,
    'random_pairs', 'single_game', null, null, false, null, null
  );
  perform set_config('test.tour_sg', v_t1 -> 'tournament' ->> 'id', true);
  perform public.admin_start_tournament((v_t1 -> 'tournament' ->> 'id')::uuid);
  perform public.admin_set_tournament_scorer((v_t1 -> 'tournament' ->> 'id')::uuid, '7c000000-0000-4000-8000-000000000003', true);

  v_t1 := public.get_club_tournament((v_t1 -> 'tournament' ->> 'id')::uuid);
  perform set_config('test.m1_id', v_t1 -> 'matches' -> 0 ->> 'id', true);
  perform set_config('test.m2_id', v_t1 -> 'matches' -> 1 ->> 'id', true);

  v_t2 := public.admin_create_tournament_v2(
    'Live Best-of-3 Bracket', 'single_elimination', 2, null, true, null, null, v_p2,
    'random_pairs', 'best_of_3', null, null, false, null, null
  );
  perform set_config('test.tour_bo3', v_t2 -> 'tournament' ->> 'id', true);
  perform public.admin_start_tournament((v_t2 -> 'tournament' ->> 'id')::uuid);
  perform public.admin_set_tournament_scorer((v_t2 -> 'tournament' ->> 'id')::uuid, '7c000000-0000-4000-8000-000000000003', true);
  v_t2 := public.get_club_tournament((v_t2 -> 'tournament' ->> 'id')::uuid);
  perform set_config('test.bo3_m1', v_t2 -> 'matches' -> 0 ->> 'id', true);
end $$;

-- ---------------------------------------------------------------------------
-- 4-8: Strict authorization boundaries on staff_*_live_* RPCs
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L)', current_setting('test.tour_sg'), current_setting('test.m1_id')),
  '42501', null, 'anon is denied execute on staff_start_live_match');

set local role authenticated;
select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L)', current_setting('test.tour_sg'), current_setting('test.m1_id')),
  '42501', null, 'member cannot start live match scoring');

select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L)', current_setting('test.tour_sg'), current_setting('test.m1_id')),
  '42501', null, 'non-scorer staff cannot start live match scoring');

select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000005', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L)', current_setting('test.tour_sg'), current_setting('test.m1_id')),
  null, null, 'foreign club admin cannot score another club tournament match');

select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000006', true);
select set_config('request.headers', '{}', true);
select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L)', current_setting('test.tour_sg'), current_setting('test.m1_id')),
  '42501', null, 'platform superadmin without explicit club header cannot operate live scoreboard');

-- ---------------------------------------------------------------------------
-- 9-16: Designated scorer Rally mode, court conflict, point adjust, undo, reset
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000003', true);
select extensions.is(
  (select public.staff_start_live_match(
    current_setting('test.tour_sg')::uuid,
    current_setting('test.m1_id')::uuid,
    'rally', 11::smallint, true, 'a',
    '7d000000-0000-4000-8000-000000000001'::uuid
  ) -> 'matches' -> 0 ->> 'status'),
  'playing', 'designated scorer can start live match on Live Court 1');

select extensions.is(
  (select (public.get_club_tournament(current_setting('test.tour_sg')::uuid) -> 'matches' -> 0 ->> 'live_scoring_mode') || ':' ||
          (public.get_club_tournament(current_setting('test.tour_sg')::uuid) -> 'matches' -> 0 ->> 'live_score_a') || ':' ||
          (public.get_club_tournament(current_setting('test.tour_sg')::uuid) -> 'matches' -> 0 ->> 'live_score_b')),
  'rally:0:0', 'started live match initializes rally 0:0 state');

select extensions.throws_ok(
  format('select public.staff_start_live_match(%L, %L, ''rally'', 11::smallint, true, ''a'', %L)',
    current_setting('test.tour_sg'), current_setting('test.m2_id'), '7d000000-0000-4000-8000-000000000001'),
  '22023', null, 'court already occupied by a playing match rejects a second live match');

select extensions.is(
  (select (m ->> 'live_score_a') || '-' || (m ->> 'live_score_b') || '-' || (m ->> 'live_serving_side')
   from jsonb_array_elements(
     (select public.staff_record_live_point(
       current_setting('test.tour_sg')::uuid,
       current_setting('test.m1_id')::uuid,
       'rally_b'
     ) from (
       select public.staff_record_live_point(
         current_setting('test.tour_sg')::uuid,
         current_setting('test.m1_id')::uuid,
         'rally_a'
       )
     ) s) -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  '1-1-b', 'rally scoring increments points and flips serving side');

select extensions.is(
  (select (m ->> 'live_score_a') || '-' || (m ->> 'live_score_b') || '-' || (m ->> 'live_history_count')
   from jsonb_array_elements(
     public.staff_record_live_point(
       current_setting('test.tour_sg')::uuid,
       current_setting('test.m1_id')::uuid,
       'point_a'
     ) -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  '2-1-3', 'direct point adjustment updates score and history depth');

select extensions.is(
  (select (m ->> 'live_score_a') || '-' || (m ->> 'live_score_b') || '-' || (m ->> 'live_history_count')
   from jsonb_array_elements(
     public.staff_undo_live_point(
       current_setting('test.tour_sg')::uuid,
       current_setting('test.m1_id')::uuid
     ) -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  '1-1-2', 'undo_live_point restores prior score and pops snapshot');

select extensions.throws_ok(
  format($$
    select public.staff_undo_live_point(%L, %L)
    from (
      select public.staff_undo_live_point(%L, %L)
      from (select public.staff_undo_live_point(%L, %L)) u1
    ) u2
  $$,
    current_setting('test.tour_sg'), current_setting('test.m1_id'),
    current_setting('test.tour_sg'), current_setting('test.m1_id'),
    current_setting('test.tour_sg'), current_setting('test.m1_id')
  ),
  '22023', null, 'undoing when history is empty throws Nothing to undo');

select extensions.is(
  (select (m ->> 'status') || ':' || (m ->> 'live_score_a') || ':' || coalesce(m ->> 'live_started_at', 'null')
   from jsonb_array_elements(
     public.staff_reset_live_match(
       current_setting('test.tour_sg')::uuid,
       current_setting('test.m1_id')::uuid
     ) -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  'ready:0:null', 'reset_live_match restores match to ready and clears live metadata');

-- ---------------------------------------------------------------------------
-- 17-20: Doubles Side-Out (0-0-2) progression & TV spotlight exclusivity
-- ---------------------------------------------------------------------------
do $$
declare
  v_payload jsonb;
  v_action text;
begin
  perform public.staff_start_live_match(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid, 'side_out', 11::smallint, true, 'a', '7d000000-0000-4000-8000-000000000001'::uuid);
  foreach v_action in array array['rally_a', 'rally_b', 'rally_a', 'rally_b', 'rally_a'] loop
    v_payload := public.staff_record_live_point(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid, v_action);
  end loop;
  perform set_config('test.side_out_payload', v_payload::text, true);
end $$;

select extensions.is(
  (select (m ->> 'live_score_a') || '-' || (m ->> 'live_score_b') || '-' || (m ->> 'live_serving_side') || '-' || (m ->> 'live_server_number')
   from jsonb_array_elements(current_setting('test.side_out_payload')::jsonb -> 'matches') m
   where m ->> 'id' = current_setting('test.m1_id')),
  '1-1-a-1', 'doubles side-out rules progress correctly from 0-0-2 through faults and side-outs');

select extensions.is(
  (select (m ->> 'is_featured_on_tv')::boolean
   from jsonb_array_elements(
     public.staff_set_featured_live_match(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid, true) -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  true, 'staff can feature a playing match on the TV spotlight');

select extensions.throws_ok(
  format('select public.staff_set_featured_live_match(%L, %L, true)', current_setting('test.tour_sg'), current_setting('test.m2_id')),
  '22023', null, 'cannot feature a ready non-playing match on TV');

select extensions.is(
  (select count(*)::int
   from public.staff_start_live_match(current_setting('test.tour_sg')::uuid, current_setting('test.m2_id')::uuid, 'rally', 11::smallint, true, 'a', '7d000000-0000-4000-8000-000000000002'::uuid) p0,
        jsonb_array_elements(public.staff_set_featured_live_match(current_setting('test.tour_sg')::uuid, current_setting('test.m2_id')::uuid, true) -> 'matches') m
   where (m ->> 'is_featured_on_tv')::boolean),
  1, 'featuring M2 leaves exactly one featured match across the club');

-- ---------------------------------------------------------------------------
-- 21-23: Best-of-3 set transitions, premature guard, finalize + leaderboard sync
-- ---------------------------------------------------------------------------
do $$
declare
  v_payload jsonb;
  v_action text;
begin
  perform public.staff_start_live_match(current_setting('test.tour_bo3')::uuid, current_setting('test.bo3_m1')::uuid, 'rally', 11::smallint, true, 'a', null);
  foreach v_action in array array['rally_a', 'rally_a', 'rally_b', 'end_set'] loop
    v_payload := public.staff_record_live_point(current_setting('test.tour_bo3')::uuid, current_setting('test.bo3_m1')::uuid, v_action);
  end loop;
  perform set_config('test.bo3_set1_payload', v_payload::text, true);
end $$;

select extensions.is(
  (select (m ->> 'live_sets_a') || '-' || (m ->> 'live_sets_b') || ':set' || (m ->> 'live_set_number') || ':' || (m ->> 'live_score_a') || '-' || (m ->> 'live_score_b')
   from jsonb_array_elements(current_setting('test.bo3_set1_payload')::jsonb -> 'matches') m
   where m ->> 'id' = current_setting('test.bo3_m1')),
  '1-0:set2:0-0', 'end_set records Set 1 and advances Best-of-3 to Set 2 0-0');

select extensions.throws_ok(
  format('select public.staff_finalize_live_match(%L, %L)', current_setting('test.tour_bo3'), current_setting('test.bo3_m1')),
  '22023', null, 'Best-of-3 cannot finalize at 1-0 sets');

do $$
declare
  v_action text;
begin
  foreach v_action in array array['rally_a', 'rally_a', 'rally_b'] loop
    perform public.staff_record_live_point(current_setting('test.tour_bo3')::uuid, current_setting('test.bo3_m1')::uuid, v_action);
  end loop;
end $$;

select extensions.is(
  (select (m ->> 'status') || ':' || (m ->> 'winner_side') || ':' || coalesce((m ->> 'club_match_id') is not null, false)::text || ':' || (m ->> 'is_featured_on_tv')
   from jsonb_array_elements(
     public.staff_finalize_live_match(current_setting('test.tour_bo3')::uuid, current_setting('test.bo3_m1')::uuid) -> 'matches'
   ) m
   where m ->> 'id' = current_setting('test.bo3_m1')),
  'completed:a:true:false', 'finalizing 2-0 Best-of-3 completes match, syncs leaderboard, and clears TV star');

-- ---------------------------------------------------------------------------
-- 24-27: Public TV Multi-Court Live Scoreboard Grid (anon access & zero PII)
-- ---------------------------------------------------------------------------
-- Finalize Single Bracket M1 so recent_results has an entry too, leaving M2 live/featured
select public.staff_record_live_point(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid, 'rally_a');
select public.staff_finalize_live_match(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid);

set local role anon;
select set_config('request.jwt.claim.sub', '', true);

select extensions.is(
  (select (tv -> 'featured_match' ->> 'id') || ':' || jsonb_array_length(tv -> 'live_matches') || ':' || (jsonb_array_length(tv -> 'recent_results') >= 1)::text
   from (select public.get_public_club_live_scoreboard('rally-point-gensan', null) as tv) q),
  current_setting('test.m2_id') || ':1:true',
  'anon can load club TV live scoreboard with featured_match, live_matches, and recent_results');

select extensions.is(
  (select jsonb_array_length(public.get_public_club_live_scoreboard('rally-point-gensan', '00000000-0000-4000-8000-000000000099'::uuid) -> 'live_matches')),
  0, 'venue filter returns zero live matches for an unused venue');

select extensions.ok(
  public.get_public_club_live_scoreboard('missing-club-slug', null) is null,
  'get_public_club_live_scoreboard returns null for missing club');

select extensions.ok(
  (select tv::text !~ '(email|member_code|payment_reference|live_scorer_id|@fixture\.invalid|TL-00)'
   from (select public.get_public_club_live_scoreboard('rally-point-gensan', null) as tv) q),
  'public live scoreboard JSON contains zero player or scorer PII');

-- ---------------------------------------------------------------------------
-- 28: Voiding a live-finalized match clears all live_* columns cleanly
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '7c000000-0000-4000-8000-000000000003', true);
select extensions.is(
  (select (m ->> 'status') || ':' || (m ->> 'live_score_a') || ':' || (m ->> 'live_sets_a') || ':' || (m ->> 'live_history_count')
   from jsonb_array_elements(
     public.staff_void_tournament_match(current_setting('test.tour_sg')::uuid, current_setting('test.m1_id')::uuid, 'Correction') -> 'matches'
   ) m where m ->> 'id' = current_setting('test.m1_id')),
  'ready:0:0:0', 'voiding a completed match resets all live scoreboard fields to defaults');

select * from extensions.finish();
rollback;
