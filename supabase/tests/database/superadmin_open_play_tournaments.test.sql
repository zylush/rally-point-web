begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(28);

-- Fixtures:
--   user 1: Club A member
--   user 2: Club A staff
--   user 3: Club A admin
--   user 4: Club B admin
--   user 5: Platform superadmin (no club_staff_roles or club membership)
insert into auth.users (id, email, raw_user_meta_data)
select ('8d000000-0000-4000-8000-00000000000' || n)::uuid, 'satour-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'SA Tour User ' || n)
from generate_series(1, 5) n;

insert into public.platform_roles (user_id) values ('8d000000-0000-4000-8000-000000000005');
delete from public.members where user_id = '8d000000-0000-4000-8000-000000000005';

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '8d000000-0000-4000-8000-000000000002', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '8d000000-0000-4000-8000-000000000003', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '8d000000-0000-4000-8000-000000000004', 'admin');

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.members (club_id, member_code, full_name, email, phone, status, membership_type)
select 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'BB-' || lpad(n::text, 3, '0'),
       'Club B Player ' || lpad(n::text, 2, '0'),
       'player' || n || '@clubb.invalid', '+63917000000' || n, 'active', null
from generate_series(1, 4) n;

insert into public.venues (id, club_id, name, slug, timezone, open_hour, close_hour, is_active)
values (
  '8e000000-0000-4000-8000-000000000001',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'Club B Main Venue',
  'club-b-main',
  'Asia/Manila',
  6,
  22,
  true
)
on conflict (id) do nothing;

insert into public.courts (id, club_id, venue_id, name, status, hourly_rate)
values (
  '8e000000-0000-4000-8000-000000000002',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  '8e000000-0000-4000-8000-000000000001',
  'Club B Court 1',
  'available',
  400
)
on conflict (id) do nothing;

-- 1. Security properties on new helpers & open play/roster RPCs
select extensions.is(
  (select count(*)::int from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where ((n.nspname = 'private' and p.proname in (
            'require_explicit_superadmin_club', 'tournament_platform_audit',
            'require_tournament_viewer', 'require_tournament_admin',
            'require_tournament_staff_or_admin', 'can_score_tournament', 'require_tournament_scorer',
            'can_score_club_matches', 'require_club_scorer'
          ))
       or (n.nspname = 'public' and p.proname in (
            'club_manage_open_plays', 'club_manage_create_open_play', 'club_manage_tournament_roster',
            'get_club_leaderboard', 'staff_record_club_match', 'staff_void_club_match',
            'admin_list_leaderboard_scorers', 'admin_set_leaderboard_scorer'
          )))
     and p.prosecdef
     and p.proowner = 'postgres'::regrole
     and array_to_string(p.proconfig, ',') like '%search_path=%'),
  17, 'new helpers, open play/roster, and leaderboard RPCs are owned by postgres, SECURITY DEFINER, with search_path locked');

-- 2. Anon is refused execute on new public RPCs
set local role anon;
select extensions.throws_ok(
  $$select public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true, null)$$,
  '42501', null, 'anon cannot call club_manage_open_plays');

-- 3-5. Member, Club A staff, and Club B admin cannot call Club A open play/roster RPCs
set local role authenticated;
select set_config('request.jwt.claim.sub', '8d000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok(
  $$select public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true, null)$$,
  '42501', null, 'member cannot call club_manage_open_plays');

select set_config('request.jwt.claim.sub', '8d000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select * from public.club_manage_tournament_roster('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
  '42501', null, 'staff cannot call club_manage_tournament_roster');

select set_config('request.jwt.claim.sub', '8d000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  $$select public.club_manage_create_open_play('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, null, 'Blocked', now() + interval '1 day', now() + interval '1 day 2 hours', 8, 250, 'all', null)$$,
  '42501', null, 'foreign club admin cannot create open play in Club A');

-- 6-7. Superadmin without explicit x-club-id header is denied on tournament read & write RPCs
select set_config('request.jwt.claim.sub', '8d000000-0000-4000-8000-000000000005', true);
select set_config('request.headers', '{}', true);
select extensions.throws_ok(
  $$select public.list_club_tournaments(50)$$,
  '42501', null, 'superadmin without explicit club header cannot list_club_tournaments');
select extensions.throws_ok(
  $$select public.admin_create_tournament_v2('No Header Cup', 'round_robin', 2)$$,
  '42501', null, 'superadmin without explicit club header cannot create tournament');

-- 8. Superadmin can create & list Club B open play and fetch PII-free roster, audited to platform_audit_log
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.is(
  (select (public.club_manage_create_open_play(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    '8e000000-0000-4000-8000-000000000001',
    '8e000000-0000-4000-8000-000000000002',
    'Superadmin Open Play',
    now() + interval '2 days',
    now() + interval '2 days 2 hours',
    12,
    250,
    'all',
    null
  )) ->> 'title'),
  'Superadmin Open Play', 'superadmin can create Club B open play session');

select extensions.ok(
  jsonb_array_length(public.club_manage_open_plays('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true, null)) >= 1
  and (select count(*) from public.club_manage_tournament_roster('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')) >= 4,
  'superadmin lists Club B open play sessions and PII-free roster');

-- 9-14. Superadmin creates, edits, starts, live-scores, finalizes & completes a Club B tournament
do $$
declare
  v_mids uuid[];
  v_detail jsonb;
  v_tour_id uuid;
  v_match_id uuid;
begin
  select array_agg(id order by full_name) into v_mids
  from public.club_manage_tournament_roster('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

  v_detail := public.admin_create_tournament_v2(
    'Club B Superadmin Queue',
    'random_queue',
    2,
    '8e000000-0000-4000-8000-000000000001',
    true,
    null,
    null,
    v_mids,
    'random_pairs',
    'single_game'
  );
  v_tour_id := (v_detail -> 'tournament' ->> 'id')::uuid;
  perform set_config('test.sa_tour_id', v_tour_id::text, true);

  perform public.admin_add_tournament_guest(v_tour_id, 'SA Guest One');
  v_detail := public.admin_start_tournament(v_tour_id);
  v_match_id := (v_detail -> 'matches' -> 0 ->> 'id')::uuid;
  perform set_config('test.sa_match_id', v_match_id::text, true);

  perform public.staff_start_live_match(v_tour_id, v_match_id, 'rally', 11::smallint, true, 'a', '8e000000-0000-4000-8000-000000000002');
  perform public.staff_record_live_point(v_tour_id, v_match_id, 'rally_a');
  perform public.staff_finalize_live_match(v_tour_id, v_match_id);
end
$$;

select extensions.is(
  (public.get_club_tournament(current_setting('test.sa_tour_id')::uuid) ->> 'can_manage')::boolean,
  true, 'get_club_tournament returns can_manage=true for superadmin');

select extensions.is(
  (public.get_club_tournament(current_setting('test.sa_tour_id')::uuid) ->> 'can_score')::boolean,
  true, 'get_club_tournament returns can_score=true for superadmin');

select extensions.is(
  (public.get_club_tournament(current_setting('test.sa_tour_id')::uuid) -> 'matches' -> 0 ->> 'status'),
  'completed', 'superadmin finalized live tournament match');

select extensions.is(
  ((public.admin_complete_tournament(current_setting('test.sa_tour_id')::uuid)) -> 'tournament' ->> 'status'),
  'completed', 'superadmin can complete live tournament');

-- Setup a second tournament in setup status to verify registration settings & registrations list
do $$
declare
  v_setup_id uuid;
begin
  v_setup_id := ((public.admin_create_tournament_v2('Setup Reg Tour', 'round_robin', 2)) -> 'tournament' ->> 'id')::uuid;
  perform set_config('test.sa_setup_tour_id', v_setup_id::text, true);
end
$$;

select extensions.is(
  ((public.admin_update_tournament_registration_settings(
    current_setting('test.sa_setup_tour_id')::uuid,
    true, null, null, 16, 300, 'per_team', true, true
  )) -> 'tournament' ->> 'registration_open')::boolean,
  true, 'superadmin can update registration settings on Club B division');

select extensions.is(
  ((public.staff_list_tournament_registrations(current_setting('test.sa_setup_tour_id')::uuid)))::text,
  '[]', 'superadmin can list registrations for Club B division');

-- 15. platform_audit_log recorded open play create, tournament create, start, match operate, registration settings
set local role postgres;
select extensions.ok(
  exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'open_play.create')
  and exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'tournament.create')
  and exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'tournament.start')
  and exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'tournament.match_operate')
  and exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'tournament.registration_settings'),
  'platform_audit_log recorded superadmin open play and tournament writes for Club B');

-- 16-18. Superadmin still cannot register as player or touch non-tournament club profile settings
set local role authenticated;
select set_config('request.jwt.claim.sub', '8d000000-0000-4000-8000-000000000005', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.throws_ok(
  format('select public.member_register_for_tournament(%L, ''solo'', null, null)', current_setting('test.sa_setup_tour_id')),
  '42501', null, 'superadmin still cannot self-register as a tournament player');

select extensions.throws_ok(
  $$select public.admin_cancel_tournament('00000000-0000-0000-0000-000000000000')$$,
  'P0002', null, 'superadmin sees Tournament not found on nonexistent tournament id');

select extensions.throws_ok(
  $$select public.admin_update_club_profile('About', null, null, null, null, null, null, '{}'::text[], null, null, null, null)$$,
  '42501', null, 'non-tournament club admin endpoints still refuse platform superadmin');

-- 19-22. Superadmin without explicit x-club-id header is denied on leaderboard read & write RPCs
select set_config('request.headers', '{}', true);
select extensions.throws_ok(
  $$select public.get_club_leaderboard('month', 'all', 50)$$,
  '42501', null, 'superadmin without explicit club header cannot read get_club_leaderboard');
select extensions.throws_ok(
  $$select public.staff_record_club_match('singles', array['00000000-0000-0000-0000-000000000001'::uuid], array['00000000-0000-0000-0000-000000000002'::uuid], 'a')$$,
  '42501', null, 'superadmin without explicit club header cannot call staff_record_club_match');
select extensions.throws_ok(
  $$select public.admin_list_leaderboard_scorers()$$,
  '42501', null, 'superadmin without explicit club header cannot list leaderboard scorers');
select extensions.throws_ok(
  $$select public.admin_set_leaderboard_scorer('8d000000-0000-4000-8000-000000000002', true)$$,
  '42501', null, 'superadmin without explicit club header cannot set leaderboard scorer');

-- 23-28. Superadmin WITH explicit x-club-id reads leaderboard, records & voids standalone match, manages scorers, and writes audit entries
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.is(
  (public.get_club_leaderboard('month', 'all', 50) ->> 'can_score')::boolean,
  true, 'get_club_leaderboard returns can_score=true for superadmin with explicit club header');

do $$
declare
  v_mids uuid[];
  v_recorded jsonb;
begin
  select array_agg(id order by full_name) into v_mids
  from public.club_manage_tournament_roster('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

  v_recorded := public.staff_record_club_match(
    'singles',
    array[v_mids[1]],
    array[v_mids[2]],
    'a',
    11,
    6,
    '8e000000-0000-4000-8000-000000000001',
    '8e000000-0000-4000-8000-000000000002',
    'Superadmin standalone match'
  );
  perform set_config('test.sa_lb_match_id', v_recorded ->> 'id', true);
end
$$;

select extensions.ok(
  (select count(*) from jsonb_array_elements(public.get_club_leaderboard('month', 'singles', 50) -> 'entries')) >= 2,
  'superadmin standalone match updates Club B leaderboard standings');

do $$
begin
  perform public.staff_void_club_match(current_setting('test.sa_lb_match_id')::uuid, 'Mistaken entry');
end
$$;

select extensions.is(
  (
    select m ->> 'status'
    from jsonb_array_elements(public.get_club_leaderboard('month', 'singles', 50) -> 'recent_matches') m
    where m ->> 'id' = current_setting('test.sa_lb_match_id')
  ),
  'voided', 'superadmin can void a Club B leaderboard match');

select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
do $$
begin
  perform public.admin_set_leaderboard_scorer('8d000000-0000-4000-8000-000000000002', true);
end
$$;

select extensions.is(
  (
    select (s ->> 'can_score')::boolean
    from jsonb_array_elements(public.admin_list_leaderboard_scorers()) s
    where (s ->> 'user_id')::uuid = '8d000000-0000-4000-8000-000000000002'::uuid
  ),
  true, 'superadmin can list and grant leaderboard scorer access for active staff in Club A');

set local role postgres;
select extensions.ok(
  exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'leaderboard.match_record')
  and exists (select 1 from public.platform_audit_log where club_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' and action = 'leaderboard.match_void')
  and exists (select 1 from public.platform_audit_log where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and action = 'leaderboard.scorer_set'),
  'platform_audit_log recorded superadmin leaderboard match record, match void, and scorer toggle');

select * from extensions.finish();
rollback;
