-- Open play directory, receipts, walk-ins, series, session managers, chat, Rally and player ratings postflight.
-- Read-only: catalog, ledger and row counts only. Run against the target after 20261224100000 to 20261224140000.
-- Every row with required = true must have ok = true. Rows with required = false give counts only.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
with functions(signature, callers) as (
  values ('public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'visitors'),
         ('public.get_public_rally_watch(text, uuid)', 'visitors'),
         ('public.get_public_player_profile(uuid)', 'visitors'),
         ('public.set_my_open_play_privacy(text)', 'signed_in'),
         ('public.get_event_payment_proof(uuid)', 'signed_in'),
         ('public.staff_list_pending_event_payments(uuid)', 'signed_in'),
         ('public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text)', 'signed_in'),
         ('public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text)', 'signed_in'),
         ('public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean)', 'signed_in'),
         ('public.staff_toggle_open_play_checkin(uuid, boolean)', 'signed_in'),
         ('public.staff_remove_open_play_player(uuid, text)', 'signed_in'),
         ('public.club_manage_create_open_play_series(jsonb)', 'signed_in'),
         ('public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'signed_in'),
         ('public.club_manage_open_plays(uuid, boolean, uuid)', 'signed_in'),
         ('public.staff_decide_open_play_registration(uuid, text, text)', 'signed_in'),
         ('public.club_list_open_play_managers(uuid)', 'signed_in'),
         ('public.club_set_open_play_manager(uuid, uuid, boolean, boolean)', 'signed_in'),
         ('public.list_my_managed_open_plays()', 'signed_in'),
         ('public.list_open_play_messages(uuid, integer)', 'signed_in'),
         ('public.send_open_play_message(uuid, text, boolean)', 'signed_in'),
         ('public.moderate_open_play_message(uuid, text)', 'signed_in'),
         ('public.rally_get_state(uuid)', 'signed_in'),
         ('public.rally_start_or_update(uuid, jsonb)', 'signed_in'),
         ('public.rally_sync_roster(uuid)', 'signed_in'),
         ('public.rally_toggle_player(uuid, boolean)', 'signed_in'),
         ('public.rally_create_matches(uuid, jsonb)', 'signed_in'),
         ('public.rally_record_score(uuid, integer, integer)', 'signed_in'),
         ('public.rally_void_match(uuid)', 'signed_in'),
         ('public.rally_end_session(uuid)', 'signed_in'),
         ('public.update_my_player_profile(text, text, text, boolean, boolean)', 'signed_in'),
         ('public.get_my_player_stats()', 'signed_in'),
         ('private.public_roster_display_name(text, text, text)', 'nobody'),
         ('private.open_play_public_roster_json(uuid, integer)', 'nobody'),
         ('private.open_play_public_payload(uuid, uuid, uuid)', 'nobody'),
         ('private.open_play_registration_json(uuid)', 'nobody'),
         ('private.open_play_staff_registration_json(uuid)', 'nobody'),
         ('private.tournament_registration_json(uuid)', 'nobody'),
         ('private.keep_event_payment_proof()', 'nobody'),
         ('private.can_view_event_payment_proof(uuid)', 'nobody'),
         ('private.can_manage_open_play_session(uuid, uuid, uuid)', 'nobody'),
         ('private.can_participate_open_play_chat(uuid, uuid, uuid)', 'nobody'),
         ('private.rally_recompute_standings(uuid)', 'nobody'),
         ('private.rally_sync_players_internal(uuid, uuid)', 'nobody'),
         ('private.rally_payload(uuid, boolean)', 'nobody'),
         ('private.current_season_key(timestamptz)', 'nobody'),
         ('private.grant_player_badge(uuid, text, text, text)', 'nobody'),
         ('private.apply_rated_match_outcome(uuid[], uuid[], text, boolean, timestamptz)', 'nobody'),
         ('private.build_player_stats_json(uuid, boolean, boolean)', 'nobody')
), source_markers(area, signature, marker) as (
  values ('session', 'public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.staff_toggle_open_play_checkin(uuid, boolean)', 'if not found or not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.staff_remove_open_play_player(uuid, text)', 'if not found or not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.club_list_open_play_managers(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_get_state(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_start_or_update(uuid, jsonb)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_sync_roster(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_toggle_player(uuid, boolean)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_create_matches(uuid, jsonb)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_record_score(uuid, integer, integer)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_void_match(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('session', 'public.rally_end_session(uuid)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('admin', 'public.club_manage_create_open_play_series(jsonb)', 'if v_club is null or private.current_club_role(v_club) is distinct from ''admin''::public.user_role then'),
         ('admin', 'public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'if v_club is null or private.current_club_role(v_club) is distinct from ''admin''::public.user_role then'),
         ('admin', 'public.club_set_open_play_manager(uuid, uuid, boolean, boolean)', 'or private.current_club_role(v_op.club_id) is distinct from ''admin''::public.user_role then'),
         ('admin', 'public.club_set_open_play_manager(uuid, uuid, boolean, boolean)', 'if exists (select 1 from public.platform_roles pr where pr.user_id = p_user_id) then'),
         ('manager', 'private.can_manage_open_play_session(uuid, uuid, uuid)', 'and om.open_play_id = p_open_play_id'),
         ('manager', 'private.can_manage_open_play_session(uuid, uuid, uuid)', 'm.status <> ''suspended''::public.member_status'),
         ('manager', 'private.can_view_event_payment_proof(uuid)', 'and om.can_confirm_payments'),
         ('manager', 'public.staff_decide_open_play_registration(uuid, text, text)', 'and om.can_confirm_payments'),
         ('manager', 'public.staff_decide_open_play_registration(uuid, text, text)', 'Another staff member or an admin must decide your own registration'),
         ('chat', 'public.list_open_play_messages(uuid, integer)', 'if not private.can_participate_open_play_chat(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('chat', 'public.send_open_play_message(uuid, text, boolean)', 'if not private.can_participate_open_play_chat(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('chat', 'public.moderate_open_play_message(uuid, text)', 'if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then'),
         ('receipt', 'public.get_event_payment_proof(uuid)', 'if not private.can_view_event_payment_proof(p_proof_id) then'),
         ('receipt', 'public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text)', 'private.platform_fee_picture(v_proof, 512000,'),
         ('receipt', 'public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text)', 'private.platform_fee_picture(v_proof, 512000,'),
         ('receipt', 'private.keep_event_payment_proof()', 'and to_jsonb(new) - ''{uploaded_by,sha256}''::text[] = to_jsonb(old) - ''{uploaded_by,sha256}''::text[] then'),
         ('public', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'select cand.*'),
         ('public', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'where op.is_published'),
         ('public', 'private.rally_payload(uuid, boolean)', '''skill_rating'', case when p_public then null else rp.skill_rating end,'),
         ('public', 'private.rally_payload(uuid, boolean)', '''display_name'', case when p_public then rp.public_display_name else rp.display_name end,'),
         ('public', 'private.public_roster_display_name(text, text, text)', 'return ''Anonymous player'';'),
         ('public', 'public.get_public_rally_watch(text, uuid)', 'and op.is_published'),
         ('public', 'public.get_public_player_profile(uuid)', 'if exists (select 1 from public.platform_roles pr where pr.user_id = v_p.id) then'),
         ('public', 'public.get_public_player_profile(uuid)', 'coalesce(v_p.show_rating_publicly, true),')
), new_tables(name) as (
  values ('event_payment_proofs'), ('open_play_series'), ('open_play_managers'), ('open_play_messages'),
         ('open_play_rally_sessions'), ('open_play_rally_players'), ('open_play_rally_matches'),
         ('player_season_ratings'), ('player_badges')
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
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_open_play_upgrades', true,
         (select count(*) from supabase_migrations.schema_migrations
          where version in ('20261224100000', '20261224110000', '20261224120000', '20261224130000', '20261224140000')) = 5
         and (select count(*) from supabase_migrations.schema_migrations) = 77,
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
           left join pg_class c on c.oid = to_regclass(format('public.%I', t.name))
           where c.oid is null or not c.relrowsecurity
              or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.name
                             and p.policyname = 'no_direct_api_access' and p.permissive = 'RESTRICTIVE' and p.qual = 'false'))
         and not exists (
           select 1 from new_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE, REFERENCES')),
         'all nine tables have row security, a deny policy and no API grants, service_role included'
  union all
  select 4, 'new_foreign_keys_indexed', true,
         not exists (
           select 1 from pg_constraint k
           where k.contype = 'f'
             and (k.conrelid in (select to_regclass(format('public.%I', t.name)) from new_tables t)
                  or (k.conrelid = 'public.open_plays'::regclass and k.confrelid = to_regclass('public.open_play_series'))
                  or k.conrelid = 'public.open_play_registrations'::regclass)
             and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid
                             and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)),
         'every new foreign key has an index'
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
         (select count(*)::text from procs where oid is not null) || ' definer functions owned by postgres, three open to visitors'
  union all
  select 6, 'one_version_of_each_function', true,
         not exists (
           select 1 from (select split_part(f.signature, '.', 1) as schema_name,
                                 split_part(split_part(f.signature, '.', 2), '(', 1) as function_name from functions f) f
           where (select count(*) from pg_proc p
                  where p.pronamespace = f.schema_name::regnamespace and p.proname = f.function_name) <> 1),
         'no older version of a replaced function is left behind'
  union all
  select 7, 'session_work_needs_authority', true, not exists (select 1 from missing_markers where area = 'session'),
         'walk-ins, check-in, removal and every Rally action check who may run the session'
  union all
  select 8, 'series_and_managers_admin_only', true, not exists (select 1 from missing_markers where area = 'admin'),
         'only club admins create or cancel a series or name managers, and never a platform account'
  union all
  select 9, 'managers_stay_in_their_session', true, not exists (select 1 from missing_markers where area = 'manager'),
         'a manager acts only in the session given, not while on hold, and decides payments only when allowed'
  union all
  select 10, 'chat_for_participants', true, not exists (select 1 from missing_markers where area = 'chat'),
         'only confirmed players and hosts read or post, and only hosts moderate'
  union all
  select 11, 'receipts_checked_and_kept', true,
         not exists (select 1 from missing_markers where area = 'receipt')
         and exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.event_payment_proofs')
                     and t.tgname = 'event_payment_proofs_kept' and t.tgenabled = 'O'
                     and strpos(pg_get_triggerdef(t.oid), 'BEFORE DELETE OR UPDATE ON') > 0)
         and exists (select 1 from pg_constraint k where k.conrelid = to_regclass('public.event_payment_proofs') and k.convalidated
                     and strpos(pg_get_constraintdef(k.oid), '(octet_length(image) <= 512000)') > 0),
         'receipts are pictures up to 500 KB, seen by the right people, and only lose their sender when that account goes'
  union all
  select 12, 'public_reads_keep_privacy', true, not exists (select 1 from missing_markers where area = 'public'),
         'visitors see published sessions, short names and no hidden rating'
  union all
  select 13, 'registration_rules', true,
         exists (select 1 from pg_constraint k where k.conrelid = 'public.open_play_registrations'::regclass
                 and k.conname = 'open_play_registrations_subject_check' and k.convalidated)
         and exists (select 1 from pg_index i where i.indexrelid = to_regclass('public.open_play_registrations_active_member_uniq')
                     and i.indisunique and i.indisvalid),
         'a place belongs to a member or a named guest, and a member holds one place a session'
  union all
  select 14, 'existing_rows', false, true,
         (select count(*)::text from public.open_plays) || ' sessions, '
           || (select count(*)::text from public.open_play_registrations) || ' registrations, '
           || (select count(*)::text from public.event_payment_proofs) || ' receipts, '
           || (select count(*)::text from public.player_season_ratings) || ' ratings'
)
select check_name, required, ok, detail from checks order by sort;
