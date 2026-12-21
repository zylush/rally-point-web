begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(42);

-- Fixture:
--   user 1: Gensan member
--   user 2: Gensan staff
--   user 3: Gensan admin
--   user 4: Club B admin only
--   members TF-01..TF-16: Gensan players
insert into auth.users (id, email, raw_user_meta_data)
select ('5a000000-0000-4000-8000-00000000000' || n)::uuid, 'tf-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Tournament Format User ' || n)
from generate_series(1, 4) n;

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '5a000000-0000-4000-8000-000000000002', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '5a000000-0000-4000-8000-000000000003', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '5a000000-0000-4000-8000-000000000004', 'admin');

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.members (club_id, member_code, full_name, status, membership_type)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'TF-' || lpad(n::text, 3, '0'), 'Format Player ' || lpad(n::text, 2, '0'), 'active', null
from generate_series(1, 16) n;

create temporary table tf_players on commit drop as
select row_number() over (order by member_code) as n, id
from public.members
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and member_code like 'TF-%';
grant select on tf_players to authenticated;

-- ---------------------------------------------------------------------------
-- 1-5: Structure, RLS, covering FK indexes, function security & triggers
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select bool_and(relrowsecurity) from pg_class
   where oid in (
     'public.club_tournament_events'::regclass,
     'public.club_tournament_entries'::regclass
   ))
  and not has_table_privilege('anon', 'public.club_tournament_events', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_events', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('anon', 'public.club_tournament_entries', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_entries', 'SELECT, INSERT, UPDATE, DELETE'),
  'new tournament tables have RLS enabled and zero direct API privileges');

select extensions.is(
  (select count(*)::int from pg_policies
   where schemaname = 'public'
     and tablename in ('club_tournament_events', 'club_tournament_entries')
     and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE' and qual = 'false'),
  2, 'new tournament tables have restrictive deny-all API policies');

select extensions.is(
  (select count(*)::int from pg_constraint c
   where c.conrelid in (
     'public.club_tournament_events'::regclass,
     'public.club_tournaments'::regclass,
     'public.club_tournament_scorers'::regclass,
     'public.club_tournament_players'::regclass,
     'public.club_tournament_entries'::regclass,
     'public.club_tournament_teams'::regclass,
     'public.club_tournament_matches'::regclass
   )
     and c.contype = 'f'
     and not exists (
       select 1 from pg_index i
       where i.indrelid = c.conrelid and i.indisvalid and i.indpred is null
         and (string_to_array(i.indkey::text, ' ')::smallint[])[1:cardinality(c.conkey)] = c.conkey)),
  0, 'every foreign key across all 7 tournament tables has a covering non-partial index');

select extensions.ok(
  (select bool_and(p.prosecdef and 'search_path=""' = any(p.proconfig) and pg_get_userbyid(p.proowner) = 'postgres')
   from unnest(array[
     'private.enforce_tournament_entries_limit()',
     'private.tournament_team_standings_rows(uuid, uuid, text)',
     'private.build_single_elim_stage(uuid, uuid, uuid[], integer, text, boolean)',
     'private.build_double_elim_draw(uuid, uuid, uuid[])',
     'private.build_round_robin_matches(uuid, uuid, uuid[], text, text)',
     'private.build_pools_draw(uuid, uuid, uuid[])',
     'private.build_swiss_round(uuid, uuid, integer)',
     'private.score_tournament_match_core(uuid, uuid, uuid, text, integer, integer, jsonb, uuid, boolean)',
     'private.void_tournament_match_core(uuid, public.club_tournament_matches)',
     'public.list_public_tournament_events(text, integer)',
     'public.list_public_club_tournament_events(text, integer)',
     'public.get_public_tournament_event(text, uuid)',
     'public.list_club_tournament_events(integer)',
     'public.get_club_tournament_event(uuid)',
     'public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer)',
     'public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb)',
     'public.admin_add_tournament_guest(uuid, text)',
     'public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid)',
     'public.admin_reorder_tournament_seeds(uuid, uuid[])',
     'public.admin_advance_pools_to_knockout(uuid)',
     'public.admin_generate_next_swiss_round(uuid)',
     'public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text)',
     'public.admin_swap_unplayed_match_teams(uuid, uuid, uuid)',
     'public.admin_set_team_walkover(uuid, uuid)',
     'public.admin_toggle_queue_player_active(uuid, uuid, boolean)',
     'public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean)'
   ]) f
   join pg_proc p on p.oid = to_regprocedure(f)::oid),
  'all new tournament functions are security definer with empty search_path and postgres owner');

select extensions.ok(
  has_function_privilege('anon', 'public.list_public_tournament_events(text, integer)', 'EXECUTE')
  and has_function_privilege('anon', 'public.get_public_tournament_event(text, uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.list_club_tournament_events(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.score_tournament_match_core(uuid, uuid, uuid, text, integer, integer, jsonb, uuid, boolean)', 'EXECUTE'),
  'execute grants separate public, signed-in, and private functions');

-- ---------------------------------------------------------------------------
-- 6-8: Authorization & cross-club isolation checks
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '5a000000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  $$select public.admin_create_tournament_event('Blocked Event', null, null, null, '[{"division_label":"Open","format":"round_robin","team_size":2}]'::jsonb)$$,
  '42501', null, 'non-admin member cannot create a tournament event');

select set_config('request.jwt.claim.sub', '5a000000-0000-4000-8000-000000000004', true);
select extensions.throws_ok(
  $$select public.admin_create_tournament_event('Cross Club Event', null, null, null, '[{"division_label":"Open","format":"round_robin","team_size":2}]'::jsonb)$$,
  '42501', null, 'foreign club admin cannot create a tournament event in Gensan');

select set_config('request.jwt.claim.sub', '5a000000-0000-4000-8000-000000000003', true);

-- ---------------------------------------------------------------------------
-- 9-14: Multi-division event, fixed teams, walk-in guests, manual seeds, Best-of-3 & Bronze
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.ev',
    public.admin_create_tournament_event(
      'Gensan Open Cup',
      null,
      timestamptz '2026-12-20 08:00+08',
      'Annual club championship',
      '[
        {"division_label":"Mens Doubles 3.5","format":"single_elimination","team_size":2,"team_mode":"fixed","match_format":"best_of_3","has_third_place":true},
        {"division_label":"Open Singles","format":"round_robin","team_size":1,"team_mode":"fixed","match_format":"single_game"}
      ]'::jsonb
    ) -> 'event' ->> 'id', true)$$,
  'admin creates a multi-division tournament event');

select extensions.is(
  (public.get_public_tournament_event('rally-point-gensan', current_setting('test.ev')::uuid) -> 'event' ->> 'division_count')::int,
  2, 'public event detail shows both divisions');

select set_config('test.d_dbl',
  (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 0 ->> 'id'), true);
select set_config('test.d_sng',
  (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 1 ->> 'id'), true);

-- Add 6 registered members + 2 walk-in guests = 8 players -> 4 fixed doubles teams
select extensions.lives_ok(
  $$select public.admin_set_tournament_players(
      current_setting('test.d_dbl')::uuid,
      (select array_agg(id order by n) from tf_players where n <= 6)
    ),
    public.admin_add_tournament_guest(current_setting('test.d_dbl')::uuid, 'Walk-in Marco'),
    public.admin_add_tournament_guest(current_setting('test.d_dbl')::uuid, 'Walk-in Bea')$$,
  'admin adds registered players and walk-in guests to doubles division');

set local role postgres;
select set_config('test.e1', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 1)), true);
select set_config('test.e2', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 2)), true);
select set_config('test.e3', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 3)), true);
select set_config('test.e4', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 4)), true);
select set_config('test.e5', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 5)), true);
select set_config('test.e6', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and member_id = (select id from tf_players where n = 6)), true);
select set_config('test.eg1', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and guest_name = 'Walk-in Marco'), true);
select set_config('test.eg2', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.d_dbl')::uuid and guest_name = 'Walk-in Bea'), true);
set local role authenticated;

select extensions.lives_ok(
  $$select public.admin_upsert_tournament_team(current_setting('test.d_dbl')::uuid, current_setting('test.e1')::uuid, current_setting('test.e2')::uuid, 'Seed One'),
           public.admin_upsert_tournament_team(current_setting('test.d_dbl')::uuid, current_setting('test.e3')::uuid, current_setting('test.e4')::uuid, 'Seed Two'),
           public.admin_upsert_tournament_team(current_setting('test.d_dbl')::uuid, current_setting('test.e5')::uuid, current_setting('test.e6')::uuid, 'Seed Three'),
           public.admin_upsert_tournament_team(current_setting('test.d_dbl')::uuid, current_setting('test.eg1')::uuid, current_setting('test.eg2')::uuid, 'Guest Pair')$$,
  'admin forms 4 fixed doubles teams including a walk-in guest pair');

select extensions.lives_ok(
  $$select public.admin_reorder_tournament_seeds(
      current_setting('test.d_dbl')::uuid,
      (select array_agg(id order by case name when 'Guest Pair' then 1 when 'Seed One' then 2 when 'Seed Two' then 3 else 4 end)
       from (select (t ->> 'id')::uuid as id, t ->> 'name' as name
             from jsonb_array_elements(public.get_club_tournament(current_setting('test.d_dbl')::uuid) -> 'teams') t) s)
    ),
    public.admin_generate_tournament_draw(current_setting('test.d_dbl')::uuid),
    public.admin_start_tournament(current_setting('test.d_dbl')::uuid)$$,
  'admin reorders seeds, draws bracket with bronze match, and starts division');

set local role postgres;
select set_config('test.semi1', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.d_dbl')::uuid and round_number = 1 and match_order = 1), true);
select set_config('test.semi2', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.d_dbl')::uuid and round_number = 1 and match_order = 2), true);
select set_config('test.bronze', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.d_dbl')::uuid and stage = 'third_place'), true);
select set_config('test.finals', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.d_dbl')::uuid and stage = 'main' and round_number = 2), true);
set local role authenticated;

-- Best-of-3 scoring: invalid 1-set score is rejected, valid 3-set score succeeds
select extensions.throws_ok(
  $$select public.staff_score_tournament_match_v2(
      current_setting('test.d_dbl')::uuid, current_setting('test.semi1')::uuid,
      'a', null, null, '[{"a":11,"b":5}]'::jsonb
    )$$,
  '22023', null, 'Best-of-3 rejects single-set submission');

select extensions.lives_ok(
  $$select public.staff_score_tournament_match_v2(
      current_setting('test.d_dbl')::uuid, current_setting('test.semi1')::uuid,
      'a', null, null, '[{"a":11,"b":8},{"a":9,"b":11},{"a":11,"b":6}]'::jsonb
    ),
    public.staff_score_tournament_match_v2(
      current_setting('test.d_dbl')::uuid, current_setting('test.semi2')::uuid,
      'a', null, null, '[{"a":11,"b":4},{"a":11,"b":7}]'::jsonb
    )$$,
  'Best-of-3 semifinals score cleanly');

set local role postgres;
select extensions.is(
  (select count(*)::int from public.club_matches where tournament_id = current_setting('test.d_dbl')::uuid),
  1, 'guest match skips club_matches leaderboard while member-only match records');
select extensions.is(
  (select status from public.club_tournament_matches where id = current_setting('test.bronze')::uuid),
  'ready', 'bronze match becomes ready when both semifinals finish');
set local role authenticated;

select extensions.lives_ok(
  $$select public.staff_score_tournament_match_v2(
      current_setting('test.d_dbl')::uuid, current_setting('test.finals')::uuid,
      'a', null, null, '[{"a":11,"b":5},{"a":11,"b":6}]'::jsonb
    ),
    public.staff_score_tournament_match_v2(
      current_setting('test.d_dbl')::uuid, current_setting('test.bronze')::uuid,
      'b', null, null, '[{"a":8,"b":11},{"a":7,"b":11}]'::jsonb
    )$$,
  'Finals and Bronze match finish and complete the division');

select extensions.is(
  public.get_club_tournament(current_setting('test.d_dbl')::uuid) -> 'tournament' ->> 'status',
  'completed', 'division completes after both Finals and Bronze finish');

-- ---------------------------------------------------------------------------
-- 15-21: Double Elimination (5 teams with BYEs + Grand Finals Reset + Undo)
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.de',
    public.admin_create_tournament_v2(
      'Double Elim 5', 'double_elimination', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 5),
      'fixed', 'single_game'
    ) -> 'tournament' ->> 'id', true),
    public.admin_generate_tournament_draw(current_setting('test.de')::uuid),
    public.admin_start_tournament(current_setting('test.de')::uuid)$$,
  'admin creates and starts a 5-player Double Elimination bracket');

do $$
declare
  v_tid uuid := current_setting('test.de')::uuid;
  v_mid uuid;
  v_stage text;
  v_steps integer := 0;
begin
  loop
    set local role postgres;
    select id, stage into v_mid, v_stage
    from public.club_tournament_matches
    where tournament_id = v_tid and status = 'ready'
    order by round_number asc, match_order asc
    limit 1;
    set local role authenticated;
    exit when v_mid is null;
    v_steps := v_steps + 1;
    -- Let Losers champ ('b') win Grand Finals so Grand Finals Reset triggers!
    if v_stage = 'grand_finals' then
      perform public.staff_score_tournament_match(v_tid, v_mid, 'b', 9, 11);
    else
      perform public.staff_score_tournament_match(v_tid, v_mid, 'a', 11, 6);
    end if;
    if v_steps > 20 then
      raise exception 'Unexpected loop count in double elimination';
    end if;
  end loop;
end;
$$;

select extensions.is(
  public.get_club_tournament(current_setting('test.de')::uuid) -> 'tournament' ->> 'status',
  'completed', '5-player Double Elimination completes after Grand Finals Reset');

set local role postgres;
select extensions.is(
  (select status from public.club_tournament_matches
   where tournament_id = current_setting('test.de')::uuid and stage = 'grand_finals_reset'),
  'completed', 'Grand Finals Reset was activated and played when Losers champ won GF');
select set_config('test.de_gfr', (select id::text from public.club_tournament_matches
  where tournament_id = current_setting('test.de')::uuid and stage = 'grand_finals_reset'), true);
set local role authenticated;

select extensions.lives_ok(
  $$select public.staff_void_tournament_match(current_setting('test.de')::uuid, current_setting('test.de_gfr')::uuid)$$,
  'undoing Grand Finals Reset reopens Double Elimination bracket');

select extensions.is(
  public.get_club_tournament(current_setting('test.de')::uuid) -> 'tournament' ->> 'status',
  'live', 'Double Elimination status returns to live after undoing Reset');

-- ---------------------------------------------------------------------------
-- 22-25: Round Robin + Head-to-Head Tiebreaker
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.rr',
    public.admin_create_tournament_v2(
      'Round Robin 3', 'round_robin', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 3),
      'fixed', 'single_game'
    ) -> 'tournament' ->> 'id', true),
    public.admin_start_tournament(current_setting('test.rr')::uuid)$$,
  '3-player Round Robin starts');

-- Score 3 matches so P1 and P2 both finish 1W-1L, with P2 beating P1 head-to-head
set local role postgres;
select set_config('test.rr_t1', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.rr')::uuid and seed = 1), true);
select set_config('test.rr_t2', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.rr')::uuid and seed = 2), true);
select set_config('test.rr_t3', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.rr')::uuid and seed = 3), true);
set local role authenticated;

do $$
declare
  v_tid uuid := current_setting('test.rr')::uuid;
  v_t1 uuid := current_setting('test.rr_t1')::uuid;
  v_t2 uuid := current_setting('test.rr_t2')::uuid;
  v_t3 uuid := current_setting('test.rr_t3')::uuid;
  v_m record;
  v_win text;
  v_sa int;
  v_sb int;
begin
  -- T3 beats T1 11-9 and T2 11-2; T2 beats T1 11-10. T1 and T2 both finish 1W-1L,
  -- T1 with the better point difference (-3 vs -8) but T2 wins head-to-head.
  set local role postgres;
  create temporary table tf_rr_ready on commit drop as
    select id, team_a_id, team_b_id, round_number, match_order
    from public.club_tournament_matches
    where tournament_id = v_tid and status = 'ready';
  grant select on tf_rr_ready to authenticated;
  set local role authenticated;
  for v_m in
    select id, team_a_id, team_b_id from tf_rr_ready order by round_number, match_order
  loop
    if (v_m.team_a_id = v_t3 and v_m.team_b_id = v_t1) then
      v_win := 'a'; v_sa := 11; v_sb := 9;
    elsif (v_m.team_a_id = v_t1 and v_m.team_b_id = v_t3) then
      v_win := 'b'; v_sa := 9; v_sb := 11;
    elsif (v_m.team_a_id = v_t3 and v_m.team_b_id = v_t2) then
      v_win := 'a'; v_sa := 11; v_sb := 2;
    elsif (v_m.team_a_id = v_t2 and v_m.team_b_id = v_t3) then
      v_win := 'b'; v_sa := 2; v_sb := 11;
    elsif (v_m.team_a_id = v_t2 and v_m.team_b_id = v_t1) then
      v_win := 'a'; v_sa := 11; v_sb := 10;
    else
      v_win := 'b'; v_sa := 10; v_sb := 11;
    end if;
    perform public.staff_score_tournament_match(v_tid, v_m.id, v_win, v_sa, v_sb);
  end loop;
end;
$$;

select extensions.is(
  public.get_club_tournament(current_setting('test.rr')::uuid) -> 'team_standings' -> 1 ->> 'team_id',
  current_setting('test.rr_t2'),
  'Round Robin Head-to-Head tiebreaker ranks T2 (#2) above T1 despite lower point diff');

select extensions.is(
  public.get_club_tournament(current_setting('test.rr')::uuid) -> 'tournament' ->> 'status',
  'completed', 'Round Robin auto-completes when all matches finish');

-- ---------------------------------------------------------------------------
-- 26-30: Pools -> Knockout + pool-undo guard
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.pk',
    public.admin_create_tournament_v2(
      'Pools Cup', 'pools_knockout', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 8),
      'fixed', 'single_game', 2, 2, false, null, null
    ) -> 'tournament' ->> 'id', true),
    public.admin_start_tournament(current_setting('test.pk')::uuid)$$,
  '8-player 2-pool Pools -> Knockout tournament starts');

select extensions.is(
  jsonb_array_length(public.get_club_tournament(current_setting('test.pk')::uuid) -> 'pool_standings'),
  2, '2 pools A and B appear in pool_standings');

-- Score all 12 pool matches
do $$
declare
  v_tid uuid := current_setting('test.pk')::uuid;
  v_ids uuid[];
  v_id uuid;
begin
  set local role postgres;
  select array_agg(id order by round_number, match_order) into v_ids
  from public.club_tournament_matches
  where tournament_id = v_tid and stage = 'pool' and status = 'ready';
  set local role authenticated;
  foreach v_id in array coalesce(v_ids, '{}'::uuid[])
  loop
    perform public.staff_score_tournament_match(v_tid, v_id, 'a', 11, 5);
  end loop;
end;
$$;

select extensions.lives_ok(
  $$select public.admin_advance_pools_to_knockout(current_setting('test.pk')::uuid)$$,
  'advancing finished pools generates the cross-seeded knockout bracket');

set local role postgres;
select set_config('test.pk_pool_m', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.pk')::uuid and stage = 'pool' limit 1), true);
set local role authenticated;

select extensions.throws_ok(
  $$select public.staff_void_tournament_match(current_setting('test.pk')::uuid, current_setting('test.pk_pool_m')::uuid)$$,
  '22023', 'Cannot undo a pool match after the knockout bracket has started',
  'pool matches cannot be undone once knockout bracket starts');

-- ---------------------------------------------------------------------------
-- 31-33: Swiss multi-round pairing avoiding rematches
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.sw',
    public.admin_create_tournament_v2(
      'Swiss 5', 'swiss', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 5),
      'fixed', 'single_game', null, null, false, 3, null
    ) -> 'tournament' ->> 'id', true),
    public.admin_start_tournament(current_setting('test.sw')::uuid)$$,
  '5-player 3-round Swiss tournament starts with Round 1 + 1 bye');

do $$
declare
  v_tid uuid := current_setting('test.sw')::uuid;
  v_ids uuid[];
  v_id uuid;
begin
  set local role postgres;
  select array_agg(id) into v_ids
  from public.club_tournament_matches
  where tournament_id = v_tid and round_number = 1 and status = 'ready';
  set local role authenticated;
  foreach v_id in array coalesce(v_ids, '{}'::uuid[])
  loop
    perform public.staff_score_tournament_match(v_tid, v_id, 'a', 11, 7);
  end loop;
end;
$$;

select extensions.lives_ok(
  $$select public.admin_generate_next_swiss_round(current_setting('test.sw')::uuid)$$,
  'generating Swiss Round 2 pairs by standings without rematch');

set local role postgres;
select extensions.is(
  (select count(*)::int from public.club_tournament_matches where tournament_id = current_setting('test.sw')::uuid and round_number = 2),
  3, 'Swiss Round 2 creates 2 matches + 1 bye');
set local role authenticated;

-- ---------------------------------------------------------------------------
-- 34-37: King of the Court (winners stay + streak cap + pause player)
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.kotc',
    public.admin_create_tournament_v2(
      'Friday KOTC', 'king_of_the_court', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 4),
      'random_pairs', 'single_game', null, null, false, null, 2
    ) -> 'tournament' ->> 'id', true),
    public.admin_start_tournament(current_setting('test.kotc')::uuid)$$,
  '4-player King of the Court starts with streak cap 2');

set local role postgres;
select set_config('test.kotc_m1', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.kotc')::uuid and status = 'ready'), true);
select set_config('test.kotc_m1_winner', (select (team_a_entry_ids[1])::text from public.club_tournament_matches where id = current_setting('test.kotc_m1')::uuid), true);
select set_config('test.kotc_paused', (select id::text from public.club_tournament_entries where tournament_id = current_setting('test.kotc')::uuid and id <> current_setting('test.kotc_m1_winner')::uuid limit 1), true);
set local role authenticated;

select extensions.lives_ok(
  $$select public.admin_toggle_queue_player_active(current_setting('test.kotc')::uuid, current_setting('test.kotc_paused')::uuid, false),
           public.staff_score_tournament_match(current_setting('test.kotc')::uuid, current_setting('test.kotc_m1')::uuid, 'a', 11, 4),
           public.staff_draw_tournament_queue_match(current_setting('test.kotc')::uuid, null)$$,
  'winner stays on court in KOTC while paused player is skipped');

set local role postgres;
select extensions.ok(
  (select m.team_a_entry_ids[1] = current_setting('test.kotc_m1_winner')::uuid
      and (m.match_meta ->> 'king_streak')::int = 1
      and m.team_b_entry_ids[1] <> current_setting('test.kotc_paused')::uuid
   from public.club_tournament_matches m
   where m.tournament_id = current_setting('test.kotc')::uuid and m.status = 'ready'
   limit 1),
  'defending king stays on Side A with streak 1 and paused player is excluded');
set local role authenticated;

-- ---------------------------------------------------------------------------
-- 38-42: Live substitution, unplayed swap, and walkover advancement
-- ---------------------------------------------------------------------------
select extensions.lives_ok(
  $$select set_config('test.lv',
    public.admin_create_tournament_v2(
      'Live Edits Open', 'single_elimination', 1, null, false, null, null,
      (select array_agg(id order by n) from tf_players where n <= 4),
      'fixed', 'single_game'
    ) -> 'tournament' ->> 'id', true),
    public.admin_generate_tournament_draw(current_setting('test.lv')::uuid),
    public.admin_start_tournament(current_setting('test.lv')::uuid)$$,
  '4-player bracket starts for live edit checks');

set local role postgres;
select set_config('test.lv_t1', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.lv')::uuid and seed = 1), true);
select set_config('test.lv_t2', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.lv')::uuid and seed = 2), true);
select set_config('test.lv_t4', (select id::text from public.club_tournament_teams where tournament_id = current_setting('test.lv')::uuid and seed = 4), true);
select set_config('test.lv_e1', (select entry_1_id::text from public.club_tournament_teams where id = current_setting('test.lv_t1')::uuid), true);
select set_config('test.lv_sub_m', (select id::text from tf_players where n = 10), true);
select set_config('test.lv_m1', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.lv')::uuid and round_number = 1 and match_order = 1), true);
select set_config('test.lv_m2', (select id::text from public.club_tournament_matches where tournament_id = current_setting('test.lv')::uuid and round_number = 1 and match_order = 2), true);
set local role authenticated;

-- Swap two unplayed teams before either plays
select extensions.lives_ok(
  $$select public.admin_swap_unplayed_match_teams(current_setting('test.lv')::uuid, current_setting('test.lv_t1')::uuid, current_setting('test.lv_t2')::uuid)$$,
  'unplayed teams can be swapped in a live bracket');

-- Score match 1, then verify completed team cannot be swapped
select public.staff_score_tournament_match(current_setting('test.lv')::uuid, current_setting('test.lv_m1')::uuid, 'a', 11, 4);

select extensions.throws_ok(
  $$select public.admin_swap_unplayed_match_teams(current_setting('test.lv')::uuid, current_setting('test.lv_t2')::uuid, current_setting('test.lv_t4')::uuid)$$,
  '22023', 'Cannot swap teams after either team has played or started a match',
  'completed team cannot be swapped');

-- Live player substitution updates team for future unplayed match without rewriting completed match
select extensions.lives_ok(
  $$select public.admin_substitute_tournament_player(
      current_setting('test.lv')::uuid,
      current_setting('test.lv_t2')::uuid,
      (select (entry_1_id)::uuid from (select (t -> 'entry_ids' ->> 0) as entry_1_id from jsonb_array_elements(public.get_club_tournament(current_setting('test.lv')::uuid) -> 'teams') t where (t ->> 'id')::uuid = current_setting('test.lv_t2')::uuid) s),
      current_setting('test.lv_sub_m')::uuid,
      null
    )$$,
  'live player substitution succeeds');

-- Walkover withdraws team 1 and auto-advances opponent in unplayed match 2
select extensions.lives_ok(
  $$select public.admin_set_team_walkover(current_setting('test.lv')::uuid, current_setting('test.lv_t1')::uuid)$$,
  'marking a team withdrawn records walkover on their active match');

set local role postgres;
select extensions.ok(
  (select m.status = 'completed' and m.is_walkover and m.winner_side is not null
   from public.club_tournament_matches m where m.id = current_setting('test.lv_m2')::uuid),
  'walkover completes the unplayed match and advances opponent');

select * from extensions.finish();
rollback;
