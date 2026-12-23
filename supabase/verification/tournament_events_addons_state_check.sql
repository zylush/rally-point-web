-- Copy of tournament_events_postflight.sql for staging at 69 migrations: the same checks, plus the analytics
-- periods and booking add-ons migrations that were applied outside a release on 2026-12-23.
-- Tournament events postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after the four tournament migrations (20261217090000 to 20261218090000).
-- Every row with required = true must have ok = true.
-- The release adds tournament events and divisions, self-registration with entry-fee confirmation,
-- live scoring with a public TV scoreboard, and superadmin management of tournaments, open play and
-- the leaderboard. Each source check looks for text on one line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only.
with functions(name, callers) as (
  values ('private.build_double_elim_draw', 'nobody'),
         ('private.build_pools_draw', 'nobody'),
         ('private.build_round_robin_matches', 'nobody'),
         ('private.build_single_elim_stage', 'nobody'),
         ('private.build_swiss_round', 'nobody'),
         ('private.build_tournament_bracket_draw', 'nobody'),
         ('private.can_score_club_matches', 'nobody'),
         ('private.can_score_tournament', 'nobody'),
         ('private.compute_registration_fee', 'nobody'),
         ('private.dematerialize_registration', 'nobody'),
         ('private.draw_next_tournament_queue_match', 'nobody'),
         ('private.enforce_tournament_entries_limit', 'nobody'),
         ('private.ensure_club_player_member', 'nobody'),
         ('private.ensure_tournament_teams_for_draw', 'nobody'),
         ('private.entry_display_name', 'nobody'),
         ('private.entry_summary_json', 'nobody'),
         ('private.event_detail_payload', 'nobody'),
         ('private.event_summary_json', 'nobody'),
         ('private.live_match_fields_json', 'nobody'),
         ('private.materialize_confirmed_registration', 'nobody'),
         ('private.next_waitlist_position', 'nobody'),
         ('private.propagate_double_elim_byes', 'nobody'),
         ('private.refresh_event_status', 'nobody'),
         ('private.registration_is_team_slot', 'nobody'),
         ('private.require_club_scorer', 'nobody'),
         ('private.require_explicit_superadmin_club', 'nobody'),
         ('private.require_tournament_admin', 'nobody'),
         ('private.require_tournament_scorer', 'nobody'),
         ('private.require_tournament_staff_or_admin', 'nobody'),
         ('private.require_tournament_viewer', 'nobody'),
         ('private.score_tournament_match_core', 'nobody'),
         ('private.sync_tournament_players_from_entries', 'nobody'),
         ('private.team_roster_arrays', 'nobody'),
         ('private.tournament_confirmed_slot_count', 'nobody'),
         ('private.tournament_detail_payload', 'nobody'),
         ('private.tournament_match_label', 'nobody'),
         ('private.tournament_platform_audit', 'nobody'),
         ('private.tournament_registration_json', 'nobody'),
         ('private.tournament_summary_json', 'nobody'),
         ('private.tournament_team_standings_json', 'nobody'),
         ('private.tournament_team_standings_rows', 'nobody'),
         ('private.void_tournament_match_core', 'nobody'),
         ('public.admin_add_event_division', 'signed_in'),
         ('public.admin_add_tournament_guest', 'signed_in'),
         ('public.admin_advance_pools_to_knockout', 'signed_in'),
         ('public.admin_cancel_tournament', 'signed_in'),
         ('public.admin_complete_tournament', 'signed_in'),
         ('public.admin_create_tournament', 'signed_in'),
         ('public.admin_create_tournament_event', 'signed_in'),
         ('public.admin_create_tournament_v2', 'signed_in'),
         ('public.admin_generate_next_swiss_round', 'signed_in'),
         ('public.admin_generate_tournament_draw', 'signed_in'),
         ('public.admin_list_leaderboard_scorers', 'signed_in'),
         ('public.admin_remove_tournament_entry', 'signed_in'),
         ('public.admin_remove_tournament_team', 'signed_in'),
         ('public.admin_reorder_tournament_seeds', 'signed_in'),
         ('public.admin_set_leaderboard_scorer', 'signed_in'),
         ('public.admin_set_team_walkover', 'signed_in'),
         ('public.admin_set_tournament_players', 'signed_in'),
         ('public.admin_set_tournament_scorer', 'signed_in'),
         ('public.admin_shuffle_tournament_seeds', 'signed_in'),
         ('public.admin_start_tournament', 'signed_in'),
         ('public.admin_substitute_tournament_player', 'signed_in'),
         ('public.admin_swap_unplayed_match_teams', 'signed_in'),
         ('public.admin_toggle_queue_player_active', 'signed_in'),
         ('public.admin_update_tournament_event', 'signed_in'),
         ('public.admin_update_tournament_registration_settings', 'signed_in'),
         ('public.admin_upsert_tournament_team', 'signed_in'),
         ('public.club_manage_create_open_play', 'signed_in'),
         ('public.club_manage_open_plays', 'signed_in'),
         ('public.club_manage_tournament_roster', 'signed_in'),
         ('public.get_club_leaderboard', 'signed_in'),
         ('public.get_club_tournament', 'signed_in'),
         ('public.get_club_tournament_event', 'signed_in'),
         ('public.get_public_club_live_scoreboard', 'visitors'),
         ('public.get_public_tournament', 'visitors'),
         ('public.get_public_tournament_event', 'visitors'),
         ('public.list_club_tournament_events', 'signed_in'),
         ('public.list_club_tournaments', 'signed_in'),
         ('public.list_public_club_tournament_events', 'visitors'),
         ('public.list_public_tournament_events', 'visitors'),
         ('public.member_get_my_tournament_registrations', 'signed_in'),
         ('public.member_join_tournament_invite', 'signed_in'),
         ('public.member_register_for_tournament', 'signed_in'),
         ('public.member_submit_tournament_payment', 'signed_in'),
         ('public.member_withdraw_tournament_registration', 'signed_in'),
         ('public.staff_cancel_tournament_queue_match', 'signed_in'),
         ('public.staff_decide_tournament_registration', 'signed_in'),
         ('public.staff_finalize_live_match', 'signed_in'),
         ('public.staff_list_tournament_registrations', 'signed_in'),
         ('public.staff_pair_tournament_free_agents', 'signed_in'),
         ('public.staff_record_club_match', 'signed_in'),
         ('public.staff_record_live_point', 'signed_in'),
         ('public.staff_reset_live_match', 'signed_in'),
         ('public.staff_score_tournament_match', 'signed_in'),
         ('public.staff_score_tournament_match_v2', 'signed_in'),
         ('public.staff_set_featured_live_match', 'signed_in'),
         ('public.staff_start_live_match', 'signed_in'),
         ('public.staff_undo_live_point', 'signed_in'),
         ('public.staff_void_club_match', 'signed_in'),
         ('public.staff_void_tournament_match', 'signed_in')
), new_tables(name) as (
  values ('club_tournament_events'), ('club_tournament_entries'), ('club_tournament_registrations')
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
  select f.name, f.callers, p.oid, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
  from functions f
  left join pg_proc p on p.pronamespace = split_part(f.name, '.', 1)::regnamespace and p.proname = split_part(f.name, '.', 2)
), src(name, body) as (
  select p.name, pg_get_functiondef(p.oid) from procs p where p.oid is not null
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_tournament_events', true,
         (select count(*) from supabase_migrations.schema_migrations
          where version in ('20261217090000', '20261217100000', '20261217110000', '20261218090000')) = 4
         and (select count(*) from supabase_migrations.schema_migrations
              where version in ('20261223151404', '20261223151411')) = 2
         and (select count(*) from supabase_migrations.schema_migrations) = 69,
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
  select 3, 'new_tables_closed', true,
         not exists (
           select 1 from new_tables t
           where not coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass(format('public.%I', t.name))), false)
              or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.name
                             and p.policyname = 'no_direct_api_access' and p.permissive = 'RESTRICTIVE')
              or exists (select 1 from api_roles r
                         where has_table_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                            or has_any_column_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE'))),
         'events, entries and registrations have row security, a deny policy and no API grants'
  union all
  select 4, 'tournament_foreign_keys_indexed', true,
         not exists (
           select 1 from pg_constraint k
           where k.contype = 'f'
             and k.conrelid in ('public.club_tournament_events'::regclass, 'public.club_tournament_entries'::regclass,
                                'public.club_tournament_registrations'::regclass, 'public.club_tournament_teams'::regclass,
                                'public.club_tournament_matches'::regclass, 'public.club_tournaments'::regclass)
             and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid and i.indpred is null
                             and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)),
         'every tournament foreign key has an index'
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
         (select count(*)::text from procs where oid is not null) || ' definer functions owned by postgres; visitors only read'
  union all
  select 6, 'staff_never_decide_their_own_entry', true,
         exists (select 1 from src where name = 'public.staff_decide_tournament_registration'
                 and strpos(body, 'Another staff member or an admin must decide your own registration') > 0),
         'a staff member or admin cannot confirm, promote or reject their own registration'
  union all
  select 7, 'partner_code_needs_acceptance', true,
         exists (select 1 from src where name = 'public.member_register_for_tournament'
                 and strpos(body, 'v_invited_id := v_partner_id;') > 0
                 and strpos(body, 'replace(extensions.gen_random_uuid()::text, ''-'', ''''), 1, 10)') > 0)
         and exists (select 1 from src where name = 'public.member_join_tournament_invite'
                     and strpos(body, 'v_reg.invited_member_id is not null and v_reg.invited_member_id <> v_partner_id') > 0),
         'a partner code reserves an invite that only that member can accept'
  union all
  select 8, 'payment_reference_used_once', true,
         exists (select 1 from pg_indexes where schemaname = 'public'
                 and indexname = 'club_tournament_registrations_active_payment_ref_uniq'
                 and strpos(indexdef, 'UNIQUE') > 0)
         and exists (select 1 from src where name = 'public.member_submit_tournament_payment'
                     and strpos(body, 'That payment reference was already used') > 0),
         'one payment reference per active registration in a club'
  union all
  select 9, 'superadmin_sees_no_staff_email', true,
         (select count(*) from src where name in ('private.tournament_detail_payload', 'public.admin_list_leaderboard_scorers')
          and strpos(body, '''email'', case when private.is_platform_superadmin() then '''' else coalesce(p.email, '''') end') > 0) = 2
         and not exists (select 1 from src where strpos(body, '''email'', coalesce(p.email') > 0),
         'staff emails are blank for platform superadmins'
  union all
  select 10, 'superadmin_writes_audited', true,
         exists (select 1 from src where name = 'private.require_tournament_admin'
                 and strpos(body, 'perform private.platform_audit(p_audit_action, v_club') > 0)
         and exists (select 1 from src where name = 'private.tournament_platform_audit'
                     and strpos(body, 'perform private.platform_audit(p_action, p_club_id') > 0),
         'superadmin tournament writes write a platform audit row'
  union all
  select 11, 'open_play_releases_lapsed_holds', true,
         exists (select 1 from src where name = 'public.club_manage_create_open_play'
                 and strpos(body, 'perform private.release_lapsed_holds(p_club_id);') > 0
                 and strpos(body, 'An open play session can last up to 24 hours') > 0
                 and strpos(body, 'Pick a start time that has not passed') > 0),
         'open play clears lapsed holds first and refuses past or overlong sessions'
  union all
  select 12, 'payload_hides_voided_matches', true,
         exists (select 1 from src where name = 'private.tournament_detail_payload'
                 and strpos(body, 'm.tournament_id = p_tournament_id and m.status <> ''voided''') > 0
                 and strpos(body, 'jsonb_array_elements(c.set_scores)') > 0),
         'brackets leave out voided matches and standings count best-of-3 points'
  union all
  select 13, 'live_scoring_guards', true,
         exists (select 1 from src where name = 'public.staff_start_live_match'
                 and strpos(body, 'This court is out of service. Pick another court.') > 0
                 and strpos(body, 'This match already has a live score. Reset it first to start again.') > 0),
         'live scoring refuses out-of-service courts and never wipes a live score'
  union all
  select 14, 'late_confirmations_keep_the_draw', true,
         exists (select 1 from src where name = 'private.materialize_confirmed_registration'
                 and strpos(body, 'Clear the draw before adding more confirmed players') > 0),
         'a confirmation after a draft draw is refused until the draw is cleared'
  union all
  select 15, 'roster_and_open_play_columns', true,
         exists (select 1 from src where name = 'public.club_manage_tournament_roster'
                 and strpos(body, 'left join public.profiles p on p.id = m.user_id') > 0)
         and exists (select 1 from src where name = 'public.club_manage_open_plays'
                     and strpos(body, '''type'', c.court_type,') > 0 and strpos(body, 'c.surface') = 0),
         'roster reads the nickname from profiles; open play reads court_type'
  union all
  select 16, 'tournament_counts', false, true,
         (select count(*)::text from public.club_tournament_events) || ' events, '
           || (select count(*)::text from public.club_tournaments) || ' divisions, '
           || (select count(*)::text from public.club_tournament_registrations) || ' registrations'
)
select check_name, required, ok, detail from checks order by sort;
