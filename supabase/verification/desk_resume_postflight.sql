-- Desk resume postflight. Read-only: catalog and ledger only, no rows are read from app tables.
-- Run against the target after the four desk migrations 20261208090000_desk_rental_resume.sql to
-- 20261208090300_desk_end_resume.sql. Every row with required = true must have ok = true.
-- This release turns four of the nine paused booking functions back on, for signed-in callers
-- only: create_desk_rental, add_member_to_session, extend_desk_session and end_desk_session. Each
-- checks the active club and the caller's role inside. The other five stay closed to every API
-- role (create_unpaid_desk_booking, the three open play functions, cancel_booking_reservation), and
-- the paused tables keep no write grant for any API role.
-- Each source check looks for one marker, so it holds for LF and CRLF files.
with paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), desk_functions(signature, marker) as (
  values
    ('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'Only club staff at this location can start a court rental'),
    ('public.add_member_to_session(uuid, uuid)', 'Session not found at this location'),
    ('public.extend_desk_session(uuid, integer)', 'Session not found at this location'),
    ('public.end_desk_session(uuid)', 'Session not found at this location')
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
  select 1, 'ledger_has_desk_resume', true,
         (select count(*) from supabase_migrations.schema_migrations
          where version in ('20261208090000', '20261208090100', '20261208090200', '20261208090300')) = 4,
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'desk_functions_open_to_signed_in_only', true,
         (select bool_and(to_regprocedure(f.signature) is not null
                          and has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
                          and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')
                          and not has_function_privilege('service_role', to_regprocedure(f.signature), 'EXECUTE')
                          and not has_function_privilege('public', to_regprocedure(f.signature), 'EXECUTE'))
          from desk_functions f),
         (select count(*)::text from desk_functions) || ' desk functions checked for public, anon, authenticated and service_role'
  union all
  select 3, 'desk_functions_definer_owner_search_path', true,
         (select bool_and(p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres'
                          and p.proconfig = array['search_path=pg_catalog, public, private'])
          from desk_functions f join pg_proc p on p.oid = to_regprocedure(f.signature)),
         'security definer, owned by postgres, fixed search path'
  union all
  select 4, 'desk_functions_check_club_and_role', true,
         (select bool_and(strpos(p.prosrc, f.marker) > 0 and strpos(p.prosrc, 'can_operate_venue') > 0
                          and (f.signature not like '%create_desk_rental%' or strpos(p.prosrc, 'is_platform_superadmin') > 0))
          from desk_functions f join pg_proc p on p.oid = to_regprocedure(f.signature)),
         'each desk function checks the venue role inside; the rental also refuses platform accounts'
  union all
  select 5, 'other_five_functions_still_paused', true,
         not exists (select 1 from still_paused s, api_roles r
                     where to_regprocedure(s.signature) is null
                        or has_function_privilege(r.name, to_regprocedure(s.signature), 'EXECUTE')
                        or has_function_privilege('public', to_regprocedure(s.signature), 'EXECUTE')),
         (select count(*)::text from still_paused) || ' booking functions checked for public, anon, authenticated and service_role'
  union all
  select 6, 'paused_tables_closed_to_api_writes', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where to_regclass(format('public.%I', t.name)) is null
              or coalesce(has_table_privilege(r.name, to_regclass(format('public.%I', t.name)), 'INSERT, UPDATE, DELETE'), true)
              or coalesce(has_table_privilege(r.name, to_regclass(format('public.%I', t.name)), 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN'), true)
              or coalesce(has_any_column_privilege(r.name, to_regclass(format('public.%I', t.name)), 'INSERT, UPDATE'), true)),
         (select count(*)::text from paused_tables) || ' tables checked for anon, authenticated and service_role'
)
select check_name, required, ok, detail from checks order by sort;
