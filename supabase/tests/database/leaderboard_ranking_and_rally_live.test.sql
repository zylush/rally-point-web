begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(18);

-- Fixture users:
--   1: Club A admin
--   2: Club A member 1 (outsider for rally management)
--   3..6: Club A players (1-4)
insert into auth.users (id, email, raw_user_meta_data)
select ('1f000000-0000-4000-8000-00000000000' || n)::uuid, 'rrl-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Ratio Player ' || n)
from generate_series(1, 6) n;

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '1f000000-0000-4000-8000-000000000001', 'admin');

update public.club_accounts set status = 'active'
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

select set_config('test.m3', (select id::text from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '1f000000-0000-4000-8000-000000000003'), true);
select set_config('test.m4', (select id::text from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '1f000000-0000-4000-8000-000000000004'), true);
select set_config('test.m5', (select id::text from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '1f000000-0000-4000-8000-000000000005'), true);
select set_config('test.m6', (select id::text from public.members where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '1f000000-0000-4000-8000-000000000006'), true);

-- 1-3: Privileges & helpers
select extensions.ok(
  has_function_privilege('authenticated', 'public.rally_start_live_scoring(uuid, text, boolean, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rally_start_live_scoring(uuid, text, boolean, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rally_record_live_point(uuid, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.point_ratio_sort_key(integer, integer)', 'EXECUTE'),
  'rally live RPCs are authenticated-only and private ratio helpers stay closed');

select extensions.is(private.point_ratio_value(22, 3), 7.33::numeric, 'point_ratio_value rounds to 2 decimals');
select extensions.is(private.point_ratio_value(11, 0), null, 'point_ratio_value returns null when points_against is 0');
select extensions.ok(
  private.point_ratio_sort_key(11, 0) > private.point_ratio_sort_key(100, 1)
  and private.point_ratio_sort_key(0, 0) < private.point_ratio_sort_key(1, 99),
  'point_ratio_sort_key orders shutout above finite ratios and 0/0 last');

-- 4-6: Club leaderboard ranking (Wins -> Diff -> Ratio) and PF/PA/ratio fields
insert into public.club_matches (club_id, format, winner_side, score_a, score_b, status, played_at)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'singles', 'a', 11, 3, 'completed', now()),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'singles', 'a', 11, 2, 'completed', now());

with ms as (
  select id, row_number() over (order by score_b desc) as rn
  from public.club_matches
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and score_b in (2, 3)
)
insert into public.club_match_players (club_id, match_id, member_id, side, slot)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, id,
       case when rn = 1 then current_setting('test.m3')::uuid else current_setting('test.m4')::uuid end,
       'a', 1 from ms
union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, id,
       case when rn = 1 then current_setting('test.m5')::uuid else current_setting('test.m6')::uuid end,
       'b', 1 from ms;

-- Add a second match for m3/m4 tie on Wins (1W) and Diff (+8) with different ratios
insert into public.club_matches (club_id, format, winner_side, score_a, score_b, status, played_at)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'singles', 'a', 15, 7, 'completed', now());
-- m3 gets 15-7 (diff +8, ratio 2.14) vs m4 gets 11-2 (diff +9 -> wait, use 11-3 vs 15-7)
delete from public.club_match_players where match_id in (select id from public.club_matches where score_a = 11 and score_b in (2, 3));
delete from public.club_matches where score_a = 11 and score_b in (2, 3);
insert into public.club_matches (club_id, format, winner_side, score_a, score_b, status, played_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'singles', 'a', 11, 3, 'completed', now());

with m_high as (select id from public.club_matches where score_a = 15 and score_b = 7 limit 1),
     m_low as (select id from public.club_matches where score_a = 11 and score_b = 3 limit 1)
insert into public.club_match_players (club_id, match_id, member_id, side, slot)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, m_high.id, current_setting('test.m3')::uuid, 'a', 1 from m_high
union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, m_high.id, current_setting('test.m5')::uuid, 'b', 1 from m_high
union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, m_low.id, current_setting('test.m4')::uuid, 'a', 1 from m_low
union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, m_low.id, current_setting('test.m6')::uuid, 'b', 1 from m_low;

select extensions.is(
  ((private.club_leaderboard_payload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'all', 'singles', 10, false, null) -> 'entries') -> 0 ->> 'member_id'),
  current_setting('test.m4'),
  'club leaderboard breaks Wins+Diff tie by Points Ratio (11/3=3.67 beats 15/7=2.14)');

select extensions.is(
  ((private.club_leaderboard_payload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'all', 'singles', 10, false, null) -> 'entries') -> 0 ->> 'points_for')::int,
  11,
  'club leaderboard exposes points_for');

select extensions.is(
  ((private.club_leaderboard_payload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'all', 'singles', 10, false, null) -> 'entries') -> 0 ->> 'point_ratio')::numeric,
  3.67::numeric,
  'club leaderboard exposes rounded point_ratio');

-- 7-18: Open Play Rally live scoring & public watch privacy
insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, is_published, status)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 'Live Rally Ratio Night', now() + interval '1 day', now() + interval '1 day 2 hours', 8, 0, 'all', true, 'open')
returning id as op_id \gset

insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_id', current_setting('test.m3')::uuid, 'confirmed'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_id', current_setting('test.m4')::uuid, 'confirmed'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_id', current_setting('test.m5')::uuid, 'confirmed'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', :'op_id', current_setting('test.m6')::uuid, 'confirmed');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1f000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

select public.rally_start_or_update(:'op_id'::uuid, '{"mode":"fair_rotation","team_size":2,"scoring_target":11,"counts_for_rating":false}'::jsonb) as rs_json \gset

select set_config('test.rp1', ((:'rs_json'::jsonb -> 'players') -> 0 ->> 'id'), true);
select set_config('test.rp2', ((:'rs_json'::jsonb -> 'players') -> 1 ->> 'id'), true);
select set_config('test.rp3', ((:'rs_json'::jsonb -> 'players') -> 2 ->> 'id'), true);
select set_config('test.rp4', ((:'rs_json'::jsonb -> 'players') -> 3 ->> 'id'), true);

select public.rally_create_matches(
  :'op_id'::uuid,
  jsonb_build_array(jsonb_build_object(
    'court_name', 'Court 1',
    'team_a_player_ids', jsonb_build_array(current_setting('test.rp1'), current_setting('test.rp2')),
    'team_b_player_ids', jsonb_build_array(current_setting('test.rp3'), current_setting('test.rp4'))
  ))
) as rm_json \gset
select set_config('test.rm_id', ((:'rm_json'::jsonb -> 'matches') -> 0 ->> 'id'), true);

select set_config('test.started', public.rally_start_live_scoring(current_setting('test.rm_id')::uuid, 'side_out', true, 'a')::text, true);

select extensions.is(
  ((current_setting('test.started')::jsonb -> 'matches') -> 0 ->> 'live_server_number')::int,
  2,
  'doubles side-out starts on server #2');

select set_config('test.p1', public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'rally_a')::text, true);
select extensions.is(
  ((current_setting('test.p1')::jsonb -> 'matches') -> 0 ->> 'live_score_a')::int,
  1,
  'serving team scores on rally_a');

-- Side-out from Team A server 2 to Team B server 1
select set_config('test.p2', public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'rally_b')::text, true);
select extensions.is(
  ((current_setting('test.p2')::jsonb -> 'matches') -> 0 ->> 'live_serving_side'),
  'b',
  'side-out transfers serve to Team B');
select extensions.is(
  ((current_setting('test.p2')::jsonb -> 'matches') -> 0 ->> 'live_server_number')::int,
  1,
  'side-out resets server number to 1');

-- Team A wins rally while B is server 1 -> advances B to server 2
select set_config('test.p3', public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'rally_a')::text, true);
select extensions.is(
  ((current_setting('test.p3')::jsonb -> 'matches') -> 0 ->> 'live_server_number')::int,
  2,
  'first fault advances server number from 1 to 2');

-- Undo brings back server 1
select set_config('test.u1', public.rally_undo_live_point(current_setting('test.rm_id')::uuid)::text, true);
select extensions.is(
  ((current_setting('test.u1')::jsonb -> 'matches') -> 0 ->> 'live_server_number')::int,
  1,
  'undo restores previous server number');

-- Non-manager denied
select set_config('request.jwt.claims', '{"sub":"1f000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select extensions.throws_ok(
  format('select public.rally_record_live_point(%L::uuid, %L)', current_setting('test.rm_id'), 'rally_a'),
  '42501',
  null,
  'non-manager cannot score live Rally match');

-- Admin resets then scores and finalizes
select set_config('request.jwt.claims', '{"sub":"1f000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select set_config('test.rst', public.rally_reset_live_score(current_setting('test.rm_id')::uuid)::text, true);
select extensions.is(
  ((current_setting('test.rst')::jsonb -> 'matches') -> 0 ->> 'live_score_a')::int,
  0,
  'reset clears live score back to 0');

select public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'point_a');
select public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'point_a');
select public.rally_record_live_point(current_setting('test.rm_id')::uuid, 'point_b');
select set_config('test.fin', public.rally_finalize_live_match(current_setting('test.rm_id')::uuid)::text, true);
select extensions.is(
  ((current_setting('test.fin')::jsonb -> 'matches') -> 0 ->> 'status'),
  'completed',
  'finalize completes live Rally match');
select extensions.is(
  ((current_setting('test.fin')::jsonb -> 'players') -> 0 ->> 'point_ratio')::numeric,
  2.00::numeric,
  'finalized Rally match updates standings point_ratio');

-- Public watch masks live_history and live_scorer_id
select set_config('test.pub', public.get_public_rally_watch('rally-point-gensan', :'op_id'::uuid)::text, true);
select extensions.ok(
  not (((current_setting('test.pub')::jsonb -> 'matches') -> 0) ? 'live_history')
  and not (((current_setting('test.pub')::jsonb -> 'matches') -> 0) ? 'live_scorer_id'),
  'public rally watch never exposes live_history or live_scorer_id');

select * from extensions.finish();
rollback;
