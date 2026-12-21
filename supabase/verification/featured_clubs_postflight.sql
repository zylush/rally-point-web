-- Featured clubs postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after 20261212100000_featured_clubs.sql.
-- Every row with required = true must have ok = true.
-- This release adds featured_clubs (up to 6 clubs with a place), one public read and three functions
-- for the platform superadmin. No booking, member or club table changes, and the reservation-write
-- pause holds. Each source check looks for text on one line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only.
with functions(signature, callers) as (
  values ('public.list_featured_clubs()', 'visitors'),
         ('public.platform_list_featured_clubs()', 'signed_in'),
         ('public.platform_set_club_featured(uuid, boolean)', 'signed_in'),
         ('public.platform_move_featured_club(uuid, boolean)', 'signed_in'),
         ('private.tidy_featured_clubs()', 'nobody')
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
  select 1, 'ledger_has_featured_clubs', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261212100000')
         and (select count(*) from supabase_migrations.schema_migrations) = 63,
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
  select 3, 'featured_table_closed', true,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.featured_clubs')), false)
         and not exists (select 1 from api_roles r
                         where has_table_privilege(r.name, 'public.featured_clubs', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                            or has_any_column_privilege(r.name, 'public.featured_clubs', 'SELECT, INSERT, UPDATE'))
         and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'featured_clubs'
                     and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE'),
         'featured_clubs has row security, an explicit deny policy and no API grants'
  union all
  select 4, 'at_most_six_places', true,
         exists (select 1 from pg_constraint k where k.conrelid = 'public.featured_clubs'::regclass and k.contype = 'c'
                 and k.convalidated and strpos(pg_get_constraintdef(k.oid), '(place >= 1)') > 0
                 and strpos(pg_get_constraintdef(k.oid), '(place <= 6)') > 0)
         and exists (select 1 from pg_constraint k where k.conrelid = 'public.featured_clubs'::regclass
                     and k.conname = 'featured_clubs_place_key' and k.contype = 'u'),
         'places run from 1 to 6 and no two clubs share one'
  union all
  select 5, 'functions_keep_settings', true,
         not exists (
           select 1 from functions f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or not p.prosecdef or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE') <> (f.callers = 'visitors')
              or has_function_privilege('authenticated', p.oid, 'EXECUTE') <> (f.callers <> 'nobody')),
         'definer functions owned by postgres; visitors only read the list'
  union all
  select 6, 'only_the_superadmin_changes_them', true,
         not exists (
           select 1 from functions f
           where f.signature like 'public.platform%'
             and coalesce(strpos(pg_get_functiondef(to_regprocedure(f.signature)), 'perform private.require_platform_superadmin();'), 0) = 0)
         and strpos(pg_get_functiondef('public.list_featured_clubs()'::regprocedure), 'where c.is_active') > 0,
         'every platform function checks the platform role, and the public list has active clubs only'
  union all
  select 7, 'featured_foreign_keys_indexed', true,
         not exists (
           select 1 from pg_constraint k
           where k.conrelid = 'public.featured_clubs'::regclass and k.contype = 'f'
             and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid and i.indpred is null
                             and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)),
         'both foreign keys have an index'
  union all
  select 8, 'featured_count', false, true,
         (select count(*)::text from public.featured_clubs) || ' featured clubs, '
           || (select count(*)::text from public.list_featured_clubs()) || ' shown to players'
)
select check_name, required, ok, detail from checks order by sort;
