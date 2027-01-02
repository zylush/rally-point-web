-- Open play on several courts and manual refunds postflight.
-- Read-only: catalog, ledger and row counts only. Run against the target after 20270102093124 and 20270102100000.
-- Every row with required = true must have ok = true. Rows with required = false give counts only.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
with functions(signature, callers, versions) as (
  values ('public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'signed_in', 2),
         ('public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'signed_in', 2),
         ('public.club_manage_create_open_play_series(jsonb)', 'signed_in', 1),
         ('public.club_manage_cancel_open_play(uuid)', 'signed_in', 1),
         ('public.club_manage_delete_open_play(uuid)', 'signed_in', 1),
         ('public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'signed_in', 1),
         ('public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid)', 'signed_in', 1),
         ('public.club_manage_mark_open_play_refunded(uuid)', 'signed_in', 1),
         ('public.staff_decide_open_play_registration(uuid, text, text)', 'signed_in', 1),
         ('public.club_manage_open_plays(uuid, boolean, uuid)', 'signed_in', 1),
         ('public.list_my_managed_open_plays()', 'signed_in', 1),
         ('public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'visitors', 1),
         ('private.open_play_public_payload(uuid, uuid, uuid)', 'nobody', 1),
         ('private.open_play_registration_json(uuid)', 'nobody', 1),
         ('private.open_play_court_ids(uuid)', 'nobody', 1),
         ('private.open_play_courts_json(uuid)', 'nobody', 1),
         ('private.release_open_play_court_allocations(uuid, uuid)', 'nobody', 1),
         ('private.set_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz)', 'nobody', 1),
         ('private.flag_open_play_manual_refunds(uuid, uuid)', 'nobody', 1)
), source_markers(area, signature, marker) as (
  values ('courts', 'public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'private.set_open_play_courts(p_club_id, v_venue_id, v_op.id, v_court_ids, p_start_at, p_end_at)'),
         ('courts', 'public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'v_actor text := private.club_manage_actor(p_club_id);'),
         ('courts', 'public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'if p_court_id is not distinct from v_existing[1] then'),
         ('courts', 'public.club_manage_create_open_play_series(jsonb)', 'private.set_open_play_courts(v_club, v_venue, v_op_id, v_court_ids, v_occ_start, v_occ_end)'),
         ('courts', 'private.set_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz)', 'where c.id = v_court_id and c.club_id = p_club_id'),
         ('courts', 'private.set_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz)', 'exception when exclusion_violation then'),
         ('courts', 'board.public_schedule_rows()', 'select opc.court_id from public.open_play_courts opc where opc.open_play_id = o.id'),
         ('release', 'public.club_manage_cancel_open_play(uuid)', 'private.release_open_play_court_allocations(v_club, v_op.id)'),
         ('release', 'public.club_manage_delete_open_play(uuid)', 'private.release_open_play_court_allocations(v_club, v_op.id)'),
         ('release', 'public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'private.release_open_play_court_allocations(v_club, v_cancelled_id)'),
         ('refunds', 'public.club_manage_cancel_open_play(uuid)', 'private.flag_open_play_manual_refunds(v_club, v_op.id)'),
         ('refunds', 'public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'private.flag_open_play_manual_refunds(v_club, v_cancelled_id)'),
         ('refunds', 'public.club_manage_cancel_open_play_series(uuid, timestamptz)', 'cancelled_at = now()'),
         ('refunds', 'private.flag_open_play_manual_refunds(uuid, uuid)', 'or (r.transaction_id is not null and not r.is_walk_in)'),
         ('refunds', 'public.staff_decide_open_play_registration(uuid, text, text)', 'refund_status = case when refund_status = ''manual_refund_required'' then ''none'' else refund_status end'),
         ('access', 'public.club_manage_mark_open_play_refunded(uuid)', 'if v_club is null or private.current_club_role(v_club) is distinct from ''admin''::public.user_role then'),
         ('access', 'public.club_manage_mark_open_play_refunded(uuid)', 'where r.id = p_registration_id and r.club_id = v_club'),
         ('access', 'public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid)', 'elsif p_club_id is distinct from private.current_club_id()'),
         ('access', 'public.staff_decide_open_play_registration(uuid, text, text)', 'raise exception ''Only staff assigned to this location can decide payments'' using errcode = ''42501'''),
         ('access', 'private.open_play_public_payload(uuid, uuid, uuid)', 'if not found or not v_op.is_published or v_op.status = ''cancelled''::public.open_play_status then')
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
  values ('open_plays', 'cancelled_at'), ('open_plays', 'cancel_reason'),
         ('open_play_registrations', 'refund_status'), ('open_play_registrations', 'refund_flagged_at'),
         ('open_play_registrations', 'refunded_at'), ('open_play_registrations', 'refunded_by')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_open_play_courts', true,
         (select count(*) from supabase_migrations.schema_migrations where version in ('20270102093124', '20270102100000')) = 2
         and (select count(*) from supabase_migrations.schema_migrations) = 82,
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
  select 3, 'session_courts_table_closed', true,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.open_play_courts')), false)
         and not exists (select 1 from api_roles r
                         where has_table_privilege(r.name, 'public.open_play_courts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                            or has_any_column_privilege(r.name, 'public.open_play_courts', 'SELECT, INSERT, UPDATE')),
         'session courts are reached only through the checked functions'
  union all
  select 4, 'new_columns_and_rules', true,
         not exists (select 1 from new_columns n where not exists (
           select 1 from pg_attribute a where a.attrelid = to_regclass(format('public.%I', n.table_name))
             and a.attname = n.column_name and not a.attisdropped))
         and exists (select 1 from pg_constraint k where k.conrelid = 'public.open_play_registrations'::regclass
                     and k.conname = 'open_play_registrations_refund_status_check' and k.convalidated)
         and exists (select 1 from pg_constraint k where k.conrelid = 'public.court_allocations'::regclass
                     and k.conname = 'court_allocations_no_overlap' and k.contype = 'x'),
         'refund columns and their check are in place, and courts still cannot be reserved twice'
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
  select 6, 'expected_function_versions', true,
         not exists (
           select 1 from functions f
           where (select count(*) from pg_proc p
                  where p.pronamespace = split_part(f.signature, '.', 1)::regnamespace
                    and p.proname = split_part(split_part(f.signature, '.', 2), '(', 1)) <> f.versions),
         'the save function has its two versions and every other function has one'
  union all
  select 7, 'every_court_reserved_and_shown', true, not exists (select 1 from missing_markers where area = 'courts'),
         'sessions and series reserve every chosen court of their own club, and the board shows each one'
  union all
  select 8, 'every_court_released', true, not exists (select 1 from missing_markers where area = 'release'),
         'cancelling and deleting free every court'
  union all
  select 9, 'refunds_flagged', true, not exists (select 1 from missing_markers where area = 'refunds'),
         'cancelling flags paid players, and declining a payment clears the flag'
  union all
  select 10, 'access_checked', true, not exists (select 1 from missing_markers where area = 'access'),
         'refunds are for club admins, free courts for staff, and visitors see only published sessions'
  union all
  select 11, 'old_sessions_have_their_court', true,
         not exists (select 1 from public.open_plays op
                     where op.court_id is not null and op.club_id is not null
                       and not exists (select 1 from public.open_play_courts c
                                       where c.open_play_id = op.id and c.court_id = op.court_id and c.club_id = op.club_id)),
         'every session that names a court has it in its court list'
  union all
  select 12, 'existing_rows', false, true,
         (select count(*)::text from public.open_plays) || ' sessions, '
           || (select count(*)::text from public.open_play_courts) || ' session courts, '
           || (select count(*)::text from public.open_play_registrations) || ' registrations'
)
select check_name, required, ok, detail from checks order by sort;
