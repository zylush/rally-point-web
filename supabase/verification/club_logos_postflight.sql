-- Club logos postflight. Read-only: catalog and row counts only.
-- Run against the target after 20261211110000_club_logos.sql.
-- Every row with required = true must have ok = true.
-- This release lets a club's admins (and the platform superadmin) upload one square logo per club
-- into the public club-logos bucket, in the club's own folder. The logo's path is kept in the new
-- club_logos table, which the API cannot touch directly. No existing table grant changes and the
-- reservation write pause is untouched.
-- Rows with required = false give counts only (never names, emails, paths or ids).
with logo_functions(signature) as (
  values ('public.admin_get_club_logo()'),
         ('public.admin_set_club_logo(text)'),
         ('public.platform_set_club_logo(uuid, text)')
), private_functions(signature) as (
  values ('private.club_logo_club(text)'), ('private.set_club_logo(uuid, text)')
), paused_functions(signature) as (
  values ('public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)'),
         ('public.cancel_booking_reservation(uuid)')
), paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_club_logos', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261211110000'),
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'bucket_public_1mb_images_only', true,
         coalesce((select public and file_size_limit = 1048576
                          and array_length(allowed_mime_types, 1) = 3
                          and allowed_mime_types @> array['image/webp', 'image/jpeg', 'image/png']
                   from storage.buckets where id = 'club-logos'), false),
         'club-logos is public, capped at 1 MB, PNG/JPEG/WebP only'
  union all
  select 3, 'table_closed_to_the_api', true,
         coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.club_logos')), false)
         and not has_table_privilege('anon', 'public.club_logos', 'SELECT, INSERT, UPDATE, DELETE')
         and not has_table_privilege('authenticated', 'public.club_logos', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
         and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'club_logos'
                     and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE'),
         'club_logos has row security, an explicit deny policy and no API grants'
  union all
  select 4, 'storage_policies_insert_select_delete_only', true,
         (select count(*) from pg_policies
          where schemaname = 'storage' and tablename = 'objects'
            and policyname in ('club_logos_admin_upload', 'club_logos_admin_select', 'club_logos_admin_delete')) = 3
         and not exists (select 1 from pg_policies
                         where schemaname = 'storage' and tablename = 'objects'
                           and policyname like 'club_logos_%' and cmd in ('UPDATE', 'ALL')),
         'club admins and the superadmin can add, list and delete in their folder; nobody can overwrite'
  union all
  select 5, 'logo_functions_signed_in_only', true,
         (select count(*) from logo_functions f
          where to_regprocedure(f.signature) is not null
            and has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')
            and (select p.prosecdef from pg_proc p where p.oid = to_regprocedure(f.signature))) = 3,
         'the three change functions are definer functions for signed-in users and check roles inside'
  union all
  select 6, 'public_logo_list_readable', true,
         coalesce(to_regprocedure('public.list_club_logos()') is not null
                  and has_function_privilege('anon', 'public.list_club_logos()', 'EXECUTE')
                  and has_function_privilege('authenticated', 'public.list_club_logos()', 'EXECUTE'), false),
         'visitors can read each active club''s logo by slug'
  union all
  select 7, 'logo_helpers_private', true,
         (select count(*) from private_functions f
          where to_regprocedure(f.signature) is not null
            and not has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')) = 2
         -- The storage policies run as the signed-in caller, so this one check is open to them (not to visitors).
         and has_function_privilege('authenticated', 'private.can_manage_club_logo(text)', 'EXECUTE')
         and not has_function_privilege('anon', 'private.can_manage_club_logo(text)', 'EXECUTE'),
         'the helpers are not callable through the API; only the storage policy check is open to signed-in users'
  union all
  select 8, 'reservation_tables_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')),
         'no API role can write the paused reservation tables'
  union all
  select 9, 'paused_functions_still_paused', true,
         not exists (
           select 1 from paused_functions f, api_roles r
           where to_regprocedure(f.signature) is not null
             and has_function_privilege(r.name, to_regprocedure(f.signature), 'EXECUTE')),
         'the paused desk and cancel functions stay closed'
  union all
  select 10, 'logos_saved', false, true,
         (select count(*)::text from public.club_logos) || ' clubs have a logo, '
           || (select count(*)::text from public.clubs where is_active) || ' active clubs'
)
select sort, check_name, required, ok, detail from checks order by sort;
