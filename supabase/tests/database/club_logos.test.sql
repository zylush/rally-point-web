begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(55);

-- Fixture:
--   user 1: Gensan admin
--   user 2: Gensan staff
--   user 3: signed-in account with no club role
--   user 4: admin of the synthetic second club only
--   user 5: platform superadmin (no club role)
-- Gensan is aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa, the synthetic second club is bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb (from supabase/seed.sql).
-- Logo files are named <club id>/eeeeeeee-eeee-4eee-8eee-00000000000N.<ext>.
insert into auth.users (id, email, raw_user_meta_data)
select ('c8000000-0000-4000-8000-00000000000' || n)::uuid, 'logo-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Logo User ' || n)
from generate_series(1, 5) n;
delete from public.members where user_id = 'c8000000-0000-4000-8000-000000000005';
insert into public.platform_roles (user_id) values ('c8000000-0000-4000-8000-000000000005');
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c8000000-0000-4000-8000-000000000001', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c8000000-0000-4000-8000-000000000002', 'staff'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'c8000000-0000-4000-8000-000000000004', 'admin');

-- ---------------------------------------------------------------------------
-- Structure and privileges
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select public and file_size_limit = 1048576
          and allowed_mime_types @> array['image/webp', 'image/jpeg', 'image/png']
          and array_length(allowed_mime_types, 1) = 3
   from storage.buckets where id = 'club-logos'),
  'club-logos is a public bucket limited to 1 MB PNG, JPEG and WebP');
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'public.club_logos'::regclass),
  'club_logos has row security');
select extensions.ok(
  not has_table_privilege('anon', 'public.club_logos', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_logos', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'),
  'nobody reads or writes club_logos directly through the API');
select extensions.ok(
  exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'club_logos'
          and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE'),
  'club_logos has an explicit deny policy');
select extensions.ok(
  (select bool_and(prosecdef and 'search_path=""' = any(proconfig)) from pg_proc
   where oid in ('public.admin_get_club_logo()'::regprocedure,
                 'public.admin_set_club_logo(text)'::regprocedure,
                 'public.platform_set_club_logo(uuid, text)'::regprocedure,
                 'public.list_club_logos()'::regprocedure,
                 'private.club_logo_club(text)'::regprocedure,
                 'private.can_manage_club_logo(text)'::regprocedure,
                 'private.set_club_logo(uuid, text)'::regprocedure)),
  'the logo functions run with definer rights and an empty search path');
select extensions.ok(
  has_function_privilege('authenticated', 'public.admin_set_club_logo(text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.admin_get_club_logo()', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.platform_set_club_logo(uuid, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_set_club_logo(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_get_club_logo()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_set_club_logo(uuid, text)', 'EXECUTE'),
  'the change functions are for signed-in users and check the role themselves');
select extensions.ok(
  has_function_privilege('anon', 'public.list_club_logos()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.set_club_logo(uuid, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.club_logo_club(text)', 'EXECUTE')
  and not has_function_privilege('anon', 'private.can_manage_club_logo(text)', 'EXECUTE'),
  'visitors can see logos; the helpers stay private');
select extensions.is(
  (select count(*)::int from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and policyname like 'club_logos_%' and cmd in ('UPDATE', 'ALL')),
  0, 'no policy lets anyone overwrite a stored logo');

-- ---------------------------------------------------------------------------
-- Path helper
-- ---------------------------------------------------------------------------
select extensions.is(
  (select private.club_logo_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp')), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  'a well-formed path names its club');
select extensions.is(
  (select private.club_logo_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.gif')), null::uuid,
  'only webp, jpg and png names count');
select extensions.is(
  (select private.club_logo_club('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/sub/eeeeeeee-eeee-4eee-8eee-000000000001.webp')), null::uuid,
  'a nested folder is not a logo path');
select extensions.is(
  (select private.club_logo_club('cccccccc-cccc-4ccc-8ccc-cccccccccccc/eeeeeeee-eeee-4eee-8eee-000000000001.webp')), null::uuid,
  'an unknown club is not a logo path');

-- ---------------------------------------------------------------------------
-- User 1: Gensan admin (no club header: Gensan by default)
-- ---------------------------------------------------------------------------
select set_config('request.headers', '', true);
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000001', true);
-- Supabase refuses raw SQL deletes in Storage; the Storage API sets this flag, so the deletes below act like it.
select set_config('storage.allow_delete_query', 'true', true);

select extensions.is((select public.admin_get_club_logo()), null::text, 'a club starts with no logo (the initials badge)');
select extensions.lives_ok(
  $$insert into storage.objects (bucket_id, name) values
    ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp'),
    ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg'),
    ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000003.png')$$,
  'an admin uploads into their club''s folder');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values
    ('club-logos', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000004.webp')$$,
  '42501', null, 'an admin cannot upload into another club''s folder');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/logo.webp')$$,
  '42501', null, 'badly named files are refused');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000005.gif')$$,
  '42501', null, 'only webp, jpg and png names are accepted');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('court-photos-other', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000006.webp')$$,
  '42501', null, 'the logo rule gives no access to other buckets');

select extensions.throws_ok(
  $$select public.admin_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000009.webp')$$,
  'P0002', 'Upload the logo first', 'a logo must be uploaded before it is recorded');
select extensions.throws_ok(
  $$select public.admin_set_club_logo('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000009.webp')$$,
  '22023', 'This logo is not in this club''s folder', 'another club''s folder cannot be attached to this club');
select extensions.throws_ok(
  $$select public.admin_set_club_logo('not-a-path')$$,
  '22023', 'This logo is not in this club''s folder', 'a malformed path is refused');

select extensions.is((select public.admin_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp')), null::text,
  'the first logo replaces nothing');
select extensions.is((select public.admin_get_club_logo()), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp', 'the admin reads the saved logo');
select extensions.is((select public.admin_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg')),
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp', 'a new logo returns the replaced file so the app can delete it');
select extensions.is((select public.admin_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg')), null::text,
  'saving the same logo again replaces nothing');
select extensions.is((select count(*)::int from public.list_club_logos()), 1, 'one club has a logo');
select extensions.is((select slug || ':' || logo_path from public.list_club_logos()),
  (select c.slug from public.clubs c where c.id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') || ':aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg',
  'the list gives each club''s logo by slug');
select extensions.lives_ok(
  $$delete from storage.objects where bucket_id = 'club-logos' and name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000001.webp'$$,
  'the admin deletes the replaced file');
select extensions.is((select count(*)::int from storage.objects where bucket_id = 'club-logos' and name like 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%'), 2,
  'and only that file went');

-- ---------------------------------------------------------------------------
-- Staff, a plain account and another club's admin
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok($$select public.admin_get_club_logo()$$, '42501', 'admin access required', 'staff cannot read the admin logo view');
select extensions.throws_ok($$select public.admin_set_club_logo(null)$$, '42501', 'admin access required', 'staff cannot change the logo');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000007.webp')$$,
  '42501', null, 'staff cannot upload a logo file');
select extensions.is((select count(*)::int from storage.objects where bucket_id = 'club-logos'), 0,
  'staff cannot see the logo files in Storage');

select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok($$select public.admin_set_club_logo(null)$$, '42501', 'admin access required', 'a plain account cannot change the logo');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000007.webp')$$,
  '42501', null, 'a plain account cannot upload a logo file');

select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000008.png')$$,
  'the second club''s admin uploads into their own folder');
select extensions.throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000007.webp')$$,
  '42501', null, 'and not into Gensan''s');
select extensions.throws_ok(
  $$select public.admin_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg')$$,
  '22023', 'This logo is not in this club''s folder', 'they cannot attach Gensan''s file to their club');
select extensions.is((select count(*)::int from storage.objects where bucket_id = 'club-logos' and name like 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%'), 0,
  'they cannot see Gensan''s files');
select extensions.lives_ok(
  $$delete from storage.objects where bucket_id = 'club-logos' and name like 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%'$$,
  'a delete aimed at Gensan''s files runs but finds nothing');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok($$select public.admin_set_club_logo(null)$$, '42501', 'admin access required',
  'switching the header to Gensan does not make them a Gensan admin');
select set_config('request.headers', '{"x-club-id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}', true);
select extensions.is((select public.admin_set_club_logo('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000008.png')), null::text,
  'the second club sets its own logo');
reset role;
select extensions.is((select count(*)::int from storage.objects where bucket_id = 'club-logos' and name like 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%'), 2,
  'Gensan''s files are all still there');

-- ---------------------------------------------------------------------------
-- The platform superadmin: any club, audited
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.headers', '', true);
select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000005', true);
select extensions.lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('club-logos', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000010.webp')$$,
  'the superadmin uploads into any club''s folder');
select extensions.is(
  (select public.platform_set_club_logo('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000010.webp')),
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000008.png', 'the superadmin replaces another club''s logo and gets the old file back');
select extensions.throws_ok(
  $$select public.platform_set_club_logo('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg')$$,
  '22023', 'This logo is not in this club''s folder', 'the file must sit in the named club''s folder');
select extensions.throws_ok(
  $$select public.platform_set_club_logo('cccccccc-cccc-4ccc-8ccc-cccccccccccc', null)$$,
  'P0002', 'Club not found', 'an unknown club is refused');
select extensions.throws_ok($$select public.admin_set_club_logo(null)$$, '42501', 'admin access required',
  'the superadmin has no club admin access through the club function');
select extensions.lives_ok(
  $$delete from storage.objects where bucket_id = 'club-logos' and name = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/eeeeeeee-eeee-4eee-8eee-000000000008.png'$$,
  'the superadmin deletes a replaced file');
select extensions.is((select public.platform_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null)), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-000000000002.jpg',
  'the superadmin clears Gensan''s logo and gets its file back');
select set_config('request.jwt.claim.sub', 'c8000000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  $$select public.platform_set_club_logo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null)$$,
  '42501', 'Platform access required', 'a club admin cannot use the platform function');
reset role;
select extensions.is(
  (select string_agg(action || ':' || club_id::text || ':' || (details->>'cleared'), ',' order by created_at)
   from public.platform_audit_log where actor_id = 'c8000000-0000-4000-8000-000000000005'),
  'club.logo_set:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:false,club.logo_set:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:true',
  'each superadmin change is written to the platform audit log');

-- ---------------------------------------------------------------------------
-- Visitors and inactive clubs
-- ---------------------------------------------------------------------------
set local role anon;
select extensions.is((select count(*)::int from public.list_club_logos()), 1, 'a visitor sees the logos of active clubs');
select extensions.throws_ok($$select public.admin_set_club_logo(null)$$, '42501', null, 'a visitor cannot change a logo');
reset role;
update public.clubs set is_active = false where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
select extensions.is((select count(*)::int from public.list_club_logos()), 0, 'a deactivated club''s logo is not listed');

select * from extensions.finish();
rollback;
