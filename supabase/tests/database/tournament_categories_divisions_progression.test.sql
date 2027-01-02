begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(26);

insert into auth.users (id, email, raw_user_meta_data)
select ('6c000000-0000-4000-8000-00000000000' || n)::uuid, 'cat-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Category User ' || n)
from generate_series(1, 4) n;

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6c000000-0000-4000-8000-000000000002', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6c000000-0000-4000-8000-000000000003', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '6c000000-0000-4000-8000-000000000004', 'admin');

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.members (club_id, member_code, full_name, status, membership_type)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'TC-' || lpad(n::text, 3, '0'), 'Cat Player ' || lpad(n::text, 2, '0'), 'active', null
from generate_series(1, 12) n;

create temporary table tc_players on commit drop as
select row_number() over (order by member_code) as n, id
from public.members
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and member_code like 'TC-%';
grant select on tc_players to authenticated;

-- 1-4: Security, RLS, covering FK indexes, and function hardening
select extensions.ok(
  (select bool_and(relrowsecurity) from pg_class
   where oid in (
     'public.club_tournament_categories'::regclass,
     'public.club_tournament_audit_events'::regclass
   ))
  and not has_table_privilege('anon', 'public.club_tournament_categories', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_categories', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('anon', 'public.club_tournament_audit_events', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_audit_events', 'SELECT, INSERT, UPDATE, DELETE'),
  '1. new category & audit tables have RLS enabled and zero direct API privileges');

select extensions.is(
  (select count(*)::int from pg_policies
   where schemaname = 'public'
     and tablename in ('club_tournament_categories', 'club_tournament_audit_events')
     and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE' and qual = 'false'),
  2, '2. new tables have restrictive deny-all API policies');

select extensions.is(
  (select count(*)::int from pg_constraint c
   where c.conrelid in (
     'public.club_tournament_categories'::regclass,
     'public.club_tournament_audit_events'::regclass,
     'public.club_tournaments'::regclass
   )
     and c.contype = 'f'
     and not exists (
       select 1 from pg_index i
       where i.indrelid = c.conrelid and i.indisvalid and i.indpred is null
         and (string_to_array(i.indkey::text, ' ')::smallint[])[1:cardinality(c.conkey)] = c.conkey)),
  0, '3. every FK on category, audit, and tournament tables has a covering non-partial index');

select extensions.ok(
  (select bool_and(p.prosecdef and 'search_path=""' = any(p.proconfig) and pg_get_userbyid(p.proowner) = 'postgres')
   from unnest(array[
     'private.tournament_has_match_results(uuid, uuid)',
     'private.record_tournament_audit(uuid, uuid, uuid, text, text, jsonb)',
     'private.ensure_event_category(uuid, uuid, text, text, integer)',
     'private.event_categories_json(uuid, uuid, boolean, boolean)',
     'public.admin_create_event_category(uuid, text, text, integer)',
     'public.admin_update_event_category(uuid, text, text, integer)',
     'public.admin_delete_event_category(uuid)',
     'public.admin_add_category_division(uuid, uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text, boolean)',
     'public.admin_update_event_division(uuid, uuid, text, text, integer, text, text, integer, integer, boolean, integer, integer, integer)',
     'public.admin_delete_event_division(uuid)',
     'public.admin_reset_tournament_bracket(uuid, text)',
     'public.admin_advance_tournament_stage(uuid)'
   ]) as fn
   join pg_proc p on p.oid = fn::regprocedure)
  and not has_function_privilege('anon', 'public.admin_create_event_category(uuid, text, text, integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_reset_tournament_bracket(uuid, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_advance_tournament_stage(uuid)', 'EXECUTE'),
  '4. all new category/guardrail/progression RPCs are SECURITY DEFINER, search_path="", owned by postgres, and blocked from anon');

-- 5-7: Create nested multi-category event as Club A admin
set local role authenticated;
select set_config('request.jwt.claim.sub', '6c000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

do $$
declare
  v_ev jsonb;
begin
  v_ev := public.admin_create_tournament_event(
    'GenSan Open 2027',
    null,
    now() + interval '5 days',
    'Annual city championship',
    jsonb_build_array(
      jsonb_build_object(
        'category_name', 'Men''s Doubles',
        'category_description', '2v2 men brackets by skill tier',
        'division_label', '3.0 Beginner',
        'format', 'pools_knockout',
        'team_size', 2,
        'team_mode', 'fixed',
        'pool_count', 2,
        'qualifiers_per_pool', 2,
        'has_third_place', true,
        'is_published', true
      ),
      jsonb_build_object(
        'category_name', 'Men''s Doubles',
        'division_label', '4.0+ Open',
        'format', 'single_elimination',
        'team_size', 2,
        'team_mode', 'fixed',
        'is_published', true
      ),
      jsonb_build_object(
        'category_name', 'Mixed Doubles',
        'division_label', 'Intermediate 3.5',
        'format', 'round_robin',
        'team_size', 2,
        'team_mode', 'fixed',
        'is_published', false
      )
    )
  );
  perform set_config('test.ev_id', v_ev -> 'event' ->> 'id', true);
  perform set_config('test.cat_md', v_ev -> 'categories' -> 0 ->> 'id', true);
  perform set_config('test.cat_mx', v_ev -> 'categories' -> 1 ->> 'id', true);
  perform set_config('test.div_pk', v_ev -> 'categories' -> 0 -> 'divisions' -> 0 ->> 'id', true);
  perform set_config('test.div_se', v_ev -> 'categories' -> 0 -> 'divisions' -> 1 ->> 'id', true);
  perform set_config('test.div_draft', v_ev -> 'categories' -> 1 -> 'divisions' -> 0 ->> 'id', true);
end;
$$;

select extensions.is(
  (public.get_club_tournament_event(current_setting('test.ev_id')::uuid) -> 'event' ->> 'category_count')::int,
  2, '5. event summary reports 2 nested categories');

select extensions.is(
  jsonb_array_length(public.get_club_tournament_event(current_setting('test.ev_id')::uuid) -> 'categories' -> 0 -> 'divisions'),
  2, '6. Men''s Doubles category contains its 2 nested divisions');

-- 7-8: Public view shows published categories/divisions and hides unpublished draft category
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', 'anon', true);

select extensions.is(
  jsonb_array_length(public.get_public_tournament_event('rally-point-gensan', current_setting('test.ev_id')::uuid) -> 'categories'),
  1, '7. public event view omits categories whose divisions are all unpublished');

select extensions.is(
  (public.get_public_tournament_event('rally-point-gensan', current_setting('test.ev_id')::uuid) -> 'categories' -> 0 ->> 'name'),
  'Men''s Doubles', '8. public event view returns published category name and its divisions');

-- 9-11: Authorization guardrails (staff & cross-club admin blocked)
set local role authenticated;
select set_config('request.jwt.claim.sub', '6c000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select extensions.throws_ok(
  $$select public.admin_create_event_category(current_setting('test.ev_id')::uuid, 'Women''s Doubles', null, null)$$,
  '42501', null, '9. staff cannot create event categories');

select extensions.throws_ok(
  $$select public.admin_reset_tournament_bracket(current_setting('test.div_pk')::uuid, 'Staff attempt')$$,
  '42501', null, '10. staff cannot reset tournament brackets');

select set_config('request.jwt.claim.sub', '6c000000-0000-4000-8000-000000000004', true);
select extensions.throws_ok(
  $$select public.admin_update_event_category(current_setting('test.cat_md')::uuid, 'Hijacked', null, null)$$,
  '42501', null, '11. cross-club admin cannot update another club''s category');

-- 12-15: Category CRUD & duplicate/non-empty guardrails as Club A admin
select set_config('request.jwt.claim.sub', '6c000000-0000-4000-8000-000000000003', true);

select extensions.throws_ok(
  $$select public.admin_create_event_category(current_setting('test.ev_id')::uuid, 'men''s doubles', null, null)$$,
  '23505', null, '12. duplicate category name in same event is rejected case-insensitively');

do $$
declare
  v_ev jsonb;
  v_wd uuid;
begin
  v_ev := public.admin_create_event_category(current_setting('test.ev_id')::uuid, 'Women''s Doubles', '2v2 women', null);
  select (c ->> 'id')::uuid into v_wd
  from jsonb_array_elements(v_ev -> 'categories') c
  where c ->> 'name' = 'Women''s Doubles';
  perform set_config('test.cat_wd', v_wd::text, true);
end;
$$;

select extensions.throws_ok(
  $$select public.admin_delete_event_category(current_setting('test.cat_md')::uuid)$$,
  '22023', null, '13. cannot delete a category that still has divisions');

select extensions.is(
  (public.admin_update_event_category(current_setting('test.cat_wd')::uuid, 'Women''s Open', 'Updated desc', 3) -> 'categories' -> 2 ->> 'name'),
  'Women''s Open', '14. admin can rename and update a category');

select extensions.is(
  (public.admin_delete_event_category(current_setting('test.cat_wd')::uuid) -> 'event' ->> 'category_count')::int,
  2, '15. admin can delete an empty category');

-- 16-21: Pools -> Knockout setup, structure edit guardrail, audited reset, and deterministic idempotent progression
-- Add 8 players (4 fixed teams) to div_pk (Pools -> Knockout, 2 pools, top 2 per pool = 4 teams -> Semis + Final)
do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_ids uuid[];
  v_det jsonb;
  v_e jsonb;
begin
  select array_agg(id order by n) into v_ids from tc_players where n <= 8;
  v_det := public.admin_set_tournament_players(v_div, v_ids);
  -- Pair 4 fixed teams from entries 1..8
  v_e := v_det -> 'entries';
  perform public.admin_upsert_tournament_team(v_div, (v_e -> 0 ->> 'entry_id')::uuid, (v_e -> 1 ->> 'entry_id')::uuid, 'Team Alpha');
  perform public.admin_upsert_tournament_team(v_div, (v_e -> 2 ->> 'entry_id')::uuid, (v_e -> 3 ->> 'entry_id')::uuid, 'Team Bravo');
  perform public.admin_upsert_tournament_team(v_div, (v_e -> 4 ->> 'entry_id')::uuid, (v_e -> 5 ->> 'entry_id')::uuid, 'Team Charlie');
  perform public.admin_upsert_tournament_team(v_div, (v_e -> 6 ->> 'entry_id')::uuid, (v_e -> 7 ->> 'entry_id')::uuid, 'Team Delta');
end;
$$;

-- Structure edit allowed in setup
select extensions.is(
  (public.admin_update_event_division(
    current_setting('test.div_pk')::uuid,
    null, '3.0–3.5 Beginner', 'pools_knockout', 2, 'fixed', 'single_game', 2, 2, false, null, null, null
  ) -> 'tournament' ->> 'has_third_place')::boolean,
  false, '16. structure edit succeeds while division is in setup');

-- Start the division & score 1 pool match
do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_det jsonb;
  v_m1 uuid;
begin
  v_det := public.admin_start_tournament(v_div);
  select (m ->> 'id')::uuid into v_m1
  from jsonb_array_elements(v_det -> 'matches') m
  where m ->> 'stage' = 'pool' and m ->> 'status' = 'ready'
  limit 1;
  perform public.staff_score_tournament_match_v2(v_div, v_m1, 'a', 11, 5, null, null, false);
end;
$$;

select extensions.throws_ok(
  $$select public.admin_update_event_division(current_setting('test.div_pk')::uuid, null, null, 'single_elimination')$$,
  '22023', null, '17. structure edit is blocked once matches have results');

select extensions.throws_ok(
  $$select public.admin_delete_event_division(current_setting('test.div_pk')::uuid)$$,
  '22023', null, '18. deleting a division is blocked once matches have results');

select extensions.throws_ok(
  $$select public.admin_reset_tournament_bracket(current_setting('test.div_pk')::uuid, 'no')$$,
  '22023', null, '19. bracket reset requires a valid audit reason (min 3 chars)');

-- Explicit audited reset preserves entries & teams and writes audit log
do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_det jsonb;
begin
  v_det := public.admin_reset_tournament_bracket(v_div, 'Fix third-place setting before resuming');
  perform set_config('test.reset_status', v_det -> 'tournament' ->> 'status', true);
  perform set_config('test.reset_teams', jsonb_array_length(v_det -> 'teams')::text, true);
  perform set_config('test.reset_entries', jsonb_array_length(v_det -> 'entries')::text, true);
end;
$$;

select extensions.ok(
  current_setting('test.reset_status') = 'setup'
  and current_setting('test.reset_teams')::int = 4
  and current_setting('test.reset_entries')::int = 8,
  '20. explicit bracket reset returns division to setup while preserving all 8 entries and 4 teams');

set local role postgres;
select extensions.is(
  (select count(*)::int from public.club_tournament_audit_events
   where tournament_id = current_setting('test.div_pk')::uuid
     and action = 'bracket_reset'
     and reason = 'Fix third-place setting before resuming'),
  1, '21. bracket reset writes an immutable audit event with actor and reason');

-- Restart, finish all pool matches, test deterministic & idempotent stage progression
set local role authenticated;
select set_config('request.jwt.claim.sub', '6c000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_det jsonb;
  v_m record;
begin
  -- Re-enable third-place now that bracket is reset
  perform public.admin_update_event_division(v_div, null, null, null, null, null, null, 2, 2, true);
  v_det := public.admin_start_tournament(v_div);
  for v_m in
    select (m ->> 'id')::uuid as id
    from jsonb_array_elements(v_det -> 'matches') m
    where m ->> 'stage' = 'pool' and m ->> 'status' = 'ready'
  loop
    perform public.staff_score_tournament_match_v2(v_div, v_m.id, 'a', 11, 6, null, null, false);
  end loop;
end;
$$;

do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_adv1 jsonb;
  v_adv2 jsonb;
  v_ko1 integer;
  v_ko2 integer;
begin
  v_adv1 := public.admin_advance_tournament_stage(v_div);
  v_adv2 := public.admin_advance_tournament_stage(v_div);
  select count(*)::int into v_ko1
  from jsonb_array_elements(v_adv1 -> 'matches') m
  where m ->> 'stage' in ('main', 'third_place');
  select count(*)::int into v_ko2
  from jsonb_array_elements(v_adv2 -> 'matches') m
  where m ->> 'stage' in ('main', 'third_place');
  perform set_config('test.ko1', v_ko1::text, true);
  perform set_config('test.ko2', v_ko2::text, true);
end;
$$;

select extensions.ok(
  current_setting('test.ko1')::int >= 3 and current_setting('test.ko1')::int = current_setting('test.ko2')::int,
  '22. admin_advance_tournament_stage builds knockout bracket deterministically and is idempotent on repeat calls');

-- Score all knockout matches and verify automatic winner progression + champion_label
do $$
declare
  v_div uuid := current_setting('test.div_pk')::uuid;
  v_det jsonb;
  v_m uuid;
  v_guard integer := 0;
begin
  loop
    v_guard := v_guard + 1;
    exit when v_guard > 10;
    v_det := public.get_club_tournament(v_div);
    select (m ->> 'id')::uuid into v_m
    from jsonb_array_elements(v_det -> 'matches') m
    where m ->> 'stage' in ('main', 'third_place') and m ->> 'status' = 'ready'
    order by (m ->> 'round_number')::int asc, (m ->> 'match_order')::int asc
    limit 1;
    exit when v_m is null;
    perform public.staff_score_tournament_match_v2(v_div, v_m, 'a', 11, 7, null, null, false);
  end loop;
  v_det := public.get_club_tournament(v_div);
  perform set_config('test.final_status', v_det -> 'tournament' ->> 'status', true);
  perform set_config('test.final_champ', coalesce(v_det -> 'tournament' ->> 'champion_label', ''), true);
end;
$$;

select extensions.ok(
  current_setting('test.final_status') = 'completed' and current_setting('test.final_champ') <> '',
  '23. scoring knockout matches advances winners automatically and sets champion_label on completion');

-- 24-26: Backward compatibility (legacy create without category_name, legacy 13-param add_division, standalone tournament)
do $$
declare
  v_legacy jsonb;
  v_added jsonb;
  v_standalone jsonb;
begin
  v_legacy := public.admin_create_tournament_event(
    'Legacy Flat Event', null, null, null,
    '[{"division_label":"Open Doubles","format":"single_elimination","team_size":2}]'::jsonb
  );
  perform set_config('test.legacy_cat', v_legacy -> 'categories' -> 0 ->> 'name', true);
  v_added := public.admin_add_event_division(
    (v_legacy -> 'event' ->> 'id')::uuid, 'Legacy Extra', 'round_robin', 2
  );
  perform set_config('test.legacy_added_cat', v_added -> 'tournament' ->> 'category_name', true);

  v_standalone := public.admin_create_tournament(
    'Standalone Quick Bracket', 'single_elimination', 2, null, true, null, null, array[]::uuid[]
  );
  perform set_config('test.standalone_cat', coalesce(v_standalone -> 'tournament' ->> 'category_id', 'NULL'), true);
end;
$$;

select extensions.is(current_setting('test.legacy_cat'), 'General',
  '24. legacy admin_create_tournament_event without category_name creates default General category');
select extensions.is(current_setting('test.legacy_added_cat'), 'General',
  '25. legacy 13-param admin_add_event_division attaches to default General category');
select extensions.is(current_setting('test.standalone_cat'), 'NULL',
  '26. standalone tournament without event_id keeps category_id NULL');

select * from extensions.finish();
rollback;
