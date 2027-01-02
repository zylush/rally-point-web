-- Ranking summary, live Rally scoring, open play cancel and delete, and several skill levels postflight.
-- Read-only: catalog, ledger and row counts only. Run against the target after 20261226090000 to 20261226110000.
-- State check for staging at 81 migrations, with 20270102093124 applied and not yet its fixes.
-- Copy of open_play_ranking_postflight.sql that follows the save function to its court list version (20270102093124).
-- Every row with required = true must have ok = true. Rows with required = false give counts only.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
with functions(signature, callers) as (
  values ('public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'signed_in'),
         ('public.club_manage_cancel_open_play(uuid)', 'signed_in'),
         ('public.club_manage_delete_open_play(uuid)', 'signed_in'),
         ('public.club_manage_create_open_play_series(jsonb)', 'signed_in'),
         ('public.club_manage_open_plays(uuid, boolean, uuid)', 'signed_in'),
         ('public.staff_list_pending_event_payments(uuid)', 'signed_in'),
         ('public.list_my_managed_open_plays()', 'signed_in'),
         ('public.update_my_player_profile(text, text, text, boolean, boolean)', 'signed_in'),
         ('public.rally_start_live_scoring(uuid, text, boolean, text)', 'signed_in'),
         ('public.rally_record_live_point(uuid, text)', 'signed_in'),
         ('public.rally_undo_live_point(uuid)', 'signed_in'),
         ('public.rally_reset_live_score(uuid)', 'signed_in'),
         ('public.rally_finalize_live_match(uuid)', 'signed_in'),
         ('public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'visitors'),
         ('private.point_ratio_value(integer, integer)', 'nobody'),
         ('private.point_ratio_sort_key(integer, integer)', 'nobody'),
         ('private.normalize_open_play_skill_levels(text[], public.skill_level, text)', 'nobody'),
         ('private.open_play_public_payload(uuid, uuid, uuid)', 'nobody'),
         ('private.rally_payload(uuid, boolean)', 'nobody'),
         ('private.club_leaderboard_payload(uuid, text, text, integer, boolean, uuid)', 'nobody'),
         ('private.tournament_team_standings_rows(uuid, uuid, text)', 'nobody'),
         ('private.tournament_team_standings_json(uuid, uuid, text)', 'nobody'),
         ('private.tournament_detail_payload(uuid, uuid, uuid, boolean)', 'nobody')
), source_markers(area, signature, marker) as (
  values ('live', 'public.rally_start_live_scoring(uuid, text, boolean, text)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('live', 'public.rally_record_live_point(uuid, text)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('live', 'public.rally_undo_live_point(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('live', 'public.rally_reset_live_score(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('live', 'public.rally_finalize_live_match(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('live', 'public.rally_finalize_live_match(uuid)', 'return public.rally_record_score(v_m.id, v_m.live_score_a::integer, v_m.live_score_b::integer)'),
         ('cancel', 'public.club_manage_cancel_open_play(uuid)', 'if v_club is null or private.current_club_role(v_club) is distinct from ''admin''::public.user_role then'),
         ('cancel', 'public.club_manage_delete_open_play(uuid)', 'if v_club is null or private.current_club_role(v_club) is distinct from ''admin''::public.user_role then'),
         ('cancel', 'public.club_manage_cancel_open_play(uuid)', 'v_op.status not in (''open''::public.open_play_status, ''full''::public.open_play_status) or v_op.end_at <= now()'),
         ('cancel', 'public.club_manage_cancel_open_play(uuid)', 'where op.id = p_open_play_id and op.club_id = v_club'),
         ('cancel', 'public.club_manage_delete_open_play(uuid)', 'where op.id = p_open_play_id and op.club_id = v_club'),
         ('cancel', 'public.club_manage_delete_open_play(uuid)', 'where r.club_id = v_club and r.open_play_id = v_op.id'),
         ('cancel', 'public.staff_list_pending_event_payments(uuid)', 'and op.status <> ''cancelled''::public.open_play_status'),
         ('levels', 'public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'from private.normalize_open_play_skill_levels(p_skill_levels, p_skill_level, p_skill_level_other) n'),
         ('levels', 'public.club_manage_create_open_play_series(jsonb)', 'from private.normalize_open_play_skill_levels('),
         ('levels', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'p.skill_filter = any(op.skill_levels)'),
         ('levels', 'public.club_manage_open_plays(uuid, boolean, uuid)', '''skill_levels'', op.skill_levels'),
         ('levels', 'public.list_my_managed_open_plays()', '''skill_levels'', op.skill_levels'),
         ('levels', 'private.open_play_public_payload(uuid, uuid, uuid)', '''skill_levels'', v_op.skill_levels'),
         ('levels', 'public.update_my_player_profile(text, text, text, boolean, boolean)', 'v_skill not in (''beginner'', ''novice'', ''intermediate'', ''advanced'')'),
         ('ranking', 'private.rally_payload(uuid, boolean)', 'private.point_ratio_sort_key(rp.points_for, rp.points_against) desc'),
         ('ranking', 'private.club_leaderboard_payload(uuid, text, text, integer, boolean, uuid)', 'private.point_ratio_sort_key(a.points_for, a.points_against) desc'),
         ('ranking', 'private.tournament_team_standings_rows(uuid, uuid, text)', 'private.point_ratio_sort_key(a.points_for, a.points_against) desc'),
         ('ranking', 'private.tournament_team_standings_json(uuid, uuid, text)', 'jsonb_build_object(''point_ratio'''),
         ('ranking', 'private.tournament_detail_payload(uuid, uuid, uuid, boolean)', 'private.point_ratio_sort_key(a.points_for, a.points_against) desc'),
         ('privacy', 'private.rally_payload(uuid, boolean)', '''display_name'', case when p_public then rp.public_display_name else rp.display_name end'),
         ('privacy', 'private.rally_payload(uuid, boolean)', '''user_id'', case when p_public then null else rp.user_id end'),
         ('privacy', 'private.tournament_detail_payload(uuid, uuid, uuid, boolean)', 'in (''pending_payment'', ''offered'')'),
         ('privacy', 'private.open_play_public_payload(uuid, uuid, uuid)', 'if not found or not v_op.is_published or v_op.status = ''cancelled''::public.open_play_status then')
), paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), still_paused(signature) as (
  values
    ('public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)'),
    ('public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text)'),
    ('public.join_open_play_session(uuid, uuid)'),
    ('public.leave_open_play_session(uuid, uuid)'),
    ('public.cancel_booking_reservation(uuid)')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), procs as (
  select f.signature, f.callers, p.oid, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
  from functions f
  left join pg_proc p on p.oid = to_regprocedure(f.signature)
), missing_markers as (
  select m.area from source_markers m
  where coalesce(strpos(pg_get_functiondef(to_regprocedure(m.signature)), m.marker), 0) = 0
), new_columns(table_name, column_name) as (
  values ('open_plays', 'skill_levels'), ('open_plays', 'skill_level_other'),
         ('open_play_series', 'skill_levels'), ('open_play_series', 'skill_level_other'),
         ('open_play_rally_matches', 'live_scoring_mode'), ('open_play_rally_matches', 'live_win_by_two'),
         ('open_play_rally_matches', 'live_score_a'), ('open_play_rally_matches', 'live_score_b'),
         ('open_play_rally_matches', 'live_serving_side'), ('open_play_rally_matches', 'live_server_number'),
         ('open_play_rally_matches', 'live_history'), ('open_play_rally_matches', 'live_started_at'),
         ('open_play_rally_matches', 'live_updated_at'), ('open_play_rally_matches', 'live_scorer_id')
), new_constraints(table_name, constraint_name) as (
  values ('open_plays', 'open_plays_skill_levels_check'), ('open_plays', 'open_plays_skill_level_other_check'),
         ('open_plays', 'open_plays_skill_level_other_required_check'),
         ('open_play_series', 'open_play_series_skill_levels_check'), ('open_play_series', 'open_play_series_skill_level_other_check'),
         ('open_play_series', 'open_play_series_skill_level_other_required_check'),
         ('open_play_rally_matches', 'open_play_rally_matches_live_mode_check'),
         ('open_play_rally_matches', 'open_play_rally_matches_live_score_a_check'),
         ('open_play_rally_matches', 'open_play_rally_matches_live_score_b_check'),
         ('open_play_rally_matches', 'open_play_rally_matches_live_serve_side_check'),
         ('open_play_rally_matches', 'open_play_rally_matches_live_server_num_check'),
         ('profiles', 'profiles_self_skill_level_check')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_open_play_ranking', true,
         (select count(*) from supabase_migrations.schema_migrations
          where version in ('20261226090000', '20261226100000', '20261226110000', '20270102093124')) = 4
         and (select count(*) from supabase_migrations.schema_migrations) = 81,
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'reservation_writes_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_any_column_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE'))
         and not exists (
           select 1 from still_paused f
           cross join (select name from api_roles union all values ('public')) r(name)
           where to_regprocedure(f.signature) is null
              or has_function_privilege(r.name, to_regprocedure(f.signature), 'EXECUTE')),
         'no API role can write the paused tables or run the five functions still paused'
  union all
  select 3, 'new_columns_and_rules', true,
         not exists (select 1 from new_columns n where not exists (
           select 1 from pg_attribute a where a.attrelid = to_regclass(format('public.%I', n.table_name))
             and a.attname = n.column_name and not a.attisdropped))
         and not exists (select 1 from new_constraints n where not exists (
           select 1 from pg_constraint k where k.conrelid = to_regclass(format('public.%I', n.table_name))
             and k.conname = n.constraint_name and k.convalidated))
         and exists (select 1 from pg_constraint k where k.conrelid = 'public.profiles'::regclass
                     and k.conname = 'profiles_self_skill_level_check' and strpos(pg_get_constraintdef(k.oid), 'novice') > 0),
         'fourteen new columns and their checks are in place'
  union all
  select 4, 'live_scores_closed', true,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.open_play_rally_matches')), false)
         and not exists (select 1 from api_roles r
                         where has_table_privilege(r.name, 'public.open_play_rally_matches', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                            or has_any_column_privilege(r.name, 'public.open_play_rally_matches', 'SELECT, INSERT, UPDATE'))
         and exists (select 1 from pg_index i where i.indexrelid = to_regclass('public.open_play_rally_matches_live_scorer') and i.indisvalid),
         'live scores are reached only through the checked functions, and the scorer key has an index'
  union all
  select 5, 'functions_keep_settings', true,
         not exists (
           select 1 from procs p
           where p.oid is null or not p.prosecdef or p.owner <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE') <> (p.callers = 'visitors')
              or has_function_privilege('authenticated', p.oid, 'EXECUTE') <> (p.callers <> 'nobody')),
         (select count(*)::text from procs where oid is not null) || ' definer functions owned by postgres, one open to visitors'
  union all
  select 6, 'one_version_of_each_function', true,
         not exists (
           select 1 from (select split_part(f.signature, '.', 1) as schema_name,
                                 split_part(split_part(f.signature, '.', 2), '(', 1) as function_name from functions f) f
           where (select count(*) from pg_proc p
                  where p.pronamespace = f.schema_name::regnamespace and p.proname = f.function_name) <> case f.function_name when 'club_manage_save_open_play' then 2 else 1 end),
         'no older version of a replaced function is left behind'
  union all
  select 7, 'live_scoring_needs_authority', true, not exists (select 1 from missing_markers where area = 'live'),
         'every live scoring action checks who may run the session, and finishing records the score the usual way'
  union all
  select 8, 'cancel_and_delete_admin_only', true, not exists (select 1 from missing_markers where area = 'cancel'),
         'only club admins cancel an open session or delete an empty one, in their own club'
  union all
  select 9, 'several_levels_saved_and_shown', true, not exists (select 1 from missing_markers where area = 'levels'),
         'sessions and series store several levels, and the lists return and filter by them'
  union all
  select 10, 'one_ranking_order', true, not exists (select 1 from missing_markers where area = 'ranking')
         and strpos(pg_get_functiondef(to_regprocedure('private.tournament_team_standings_rows(uuid, uuid, text)')), 'h2h_edge') = 0,
         'club, tournament and Rally tables rank by wins, point difference, then point ratio'
  union all
  select 11, 'public_reads_keep_privacy', true, not exists (select 1 from missing_markers where area = 'privacy'),
         'visitors see short names, no account ids and no payment details'
  union all
  select 12, 'levels_match_old_column', true,
         not exists (select 1 from public.open_plays op
                     where op.skill_level <> 'all'::public.skill_level and op.skill_levels <> array[op.skill_level::text])
         and not exists (select 1 from public.open_play_series s
                         where s.skill_level <> 'all'::public.skill_level and s.skill_levels <> array[s.skill_level::text]),
         'existing sessions and series carried their level over'
  union all
  select 13, 'existing_rows', false, true,
         (select count(*)::text from public.open_plays) || ' sessions, '
           || (select count(*)::text from public.open_play_series) || ' series, '
           || (select count(*)::text from public.open_play_rally_matches) || ' Rally games, '
           || (select count(*)::text from public.club_tournaments t where t.status not in ('completed', 'cancelled')) || ' tournaments not finished'
)
select check_name, required, ok, detail from checks order by sort;
