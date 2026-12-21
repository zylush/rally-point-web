-- Admin bookings release lapsed holds: postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after 20261212090000_club_manage_release_lapsed_holds.sql.
-- Every row with required = true must have ok = true.
-- This release only makes club_manage_create_booking and club_manage_move_booking release the
-- lapsed unpaid holds of the club before they write. Their role checks, owner, search path and
-- grants stay, the sweep itself is unchanged and private, and the reservation-write pause holds.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only (never names, emails, phones or ids).
with changed(signature, sweep, role_check) as (
  values
    ('public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)',
     'perform private.release_lapsed_holds(p_club_id);', 'private.club_manage_actor(p_club_id)'),
    ('public.club_manage_move_booking(uuid, uuid, date, integer)',
     'perform private.release_lapsed_holds(v_booking.club_id);', 'private.club_manage_booking_for_update(p_booking_id)')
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
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_lapsed_holds_fix', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261212090000')
         and (select count(*) from supabase_migrations.schema_migrations) = 62,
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
  select 3, 'changed_functions_keep_settings', true,
         not exists (
           select 1 from changed f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or not p.prosecdef or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or not has_function_privilege('authenticated', p.oid, 'EXECUTE')),
         'both functions stay definer, owned by postgres and signed-in only'
  union all
  select 4, 'role_check_before_the_sweep', true,
         not exists (
           select 1 from changed f
           cross join lateral (select pg_get_functiondef(to_regprocedure(f.signature)) as body) d
           where coalesce(strpos(d.body, f.role_check), 0) = 0
              or coalesce(strpos(d.body, f.sweep), 0) <= strpos(d.body, f.role_check)),
         'each function checks the club admin or superadmin first, then releases lapsed holds of that club'
  union all
  select 5, 'sweep_only_unpaid_holds_and_private', true,
         coalesce((select strpos(p.prosrc, 'b.payment_submitted_at is null') > 0 and strpos(p.prosrc, 'b.hold_expires_at <= now()') > 0
                     and strpos(p.prosrc, 'b.club_id = p_club_id') > 0
                     and not has_function_privilege('anon', p.oid, 'EXECUTE')
                     and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
                   from pg_proc p where p.oid = to_regprocedure('private.release_lapsed_holds(uuid)')), false),
         'the sweep still cancels only unpaid holds past their time, for one club'
  union all
  select 6, 'lapsed_holds_waiting', false, true,
         (select count(*)::text from public.bookings b
          where b.status = 'pending_payment' and b.hold_expires_at <= now() and b.payment_submitted_at is null)
         || ' lapsed unpaid holds not swept yet'
)
select check_name, required, ok, detail from checks order by sort;
