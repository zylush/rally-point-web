-- Platform fee QR and proof postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after 20261224090000_platform_fee_qr_and_proof.sql.
-- Every row with required = true must have ok = true.
-- This release adds two closed picture tables (every QR version, and one screenshot per platform fee
-- payment), five functions, and one live payment per reference number. It redefines two functions with
-- the same signatures. No booking function changes, so the reservation-write pause holds.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only (never pictures, names, references or ids).
with functions(signature, callers, arguments, result) as (
  values ('public.platform_fee_qr()', 'signed_in', '',
          'TABLE(id uuid, mime_type text, image_base64 text, updated_at timestamp with time zone)'),
         ('public.platform_set_fee_qr(text)', 'signed_in', 'p_image_base64 text', 'uuid'),
         ('public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text)', 'signed_in',
          'p_bill_id uuid, p_reference text, p_note text, p_proof_base64 text', 'uuid'),
         ('public.admin_submit_platform_fee_payment(uuid, text, text)', 'signed_in',
          'p_bill_id uuid, p_reference text, p_note text DEFAULT NULL::text', 'uuid'),
         ('public.platform_fee_proof_ids()', 'signed_in', '', 'TABLE(payment_id uuid)'),
         ('public.platform_fee_proof(uuid)', 'signed_in', 'p_payment_id uuid', 'TABLE(mime_type text, image_base64 text)'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)', 'signed_in',
          'p_method text, p_name text, p_account text, p_qr_image_url text, p_instructions text', 'void'),
         ('private.submit_platform_fee_payment(uuid, text, text)', 'nobody',
          'p_bill_id uuid, p_reference text, p_note text', 'uuid'),
         ('private.keep_platform_fee_qr_version()', 'nobody', '', 'trigger'),
         ('private.keep_platform_fee_payment_proof()', 'nobody', '', 'trigger')
), helpers(signature) as (
  values ('private.platform_fee_picture_type(bytea)'),
         ('private.platform_fee_picture(text, integer, text, text)'),
         ('private.platform_fee_picture_base64(bytea)')
), source_markers(signature, marker) as (
  values ('public.platform_fee_qr()', 'if not private.is_platform_superadmin() then'),
         ('public.platform_fee_qr()', 'perform private.require_club_fee_admin();'),
         ('public.platform_set_fee_qr(text)', 'perform private.require_platform_superadmin();'),
         ('public.platform_set_fee_qr(text)', 'private.platform_fee_picture(p_image_base64, 1048576,'),
         ('public.platform_set_fee_qr(text)', 'from public.platform_fee_settings s where s.id for update;'),
         ('public.platform_set_fee_qr(text)', 'set qr_image_url = null,'),
         ('public.platform_set_fee_qr(text)',
          '''old_sha256'', v_old_sha256, ''new_sha256'', v_new_sha256, ''link_cleared'', v_had_link'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)', 'perform private.require_platform_superadmin();'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)',
          'from public.platform_fee_settings s where s.id for update;'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)',
          'if exists (select 1 from public.platform_fee_qr_versions) then'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)',
          '''old_name'', v_old_name, ''new_name'', v_name, ''old_account'', v_old_account, ''new_account'', v_account'),
         ('public.admin_submit_platform_fee_payment(uuid, text, text)', 'return private.submit_platform_fee_payment('),
         ('public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text)', 'perform private.require_club_fee_admin();'),
         ('public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text)', 'private.platform_fee_picture(p_proof_base64, 512000,'),
         ('private.submit_platform_fee_payment(uuid, text, text)', 'v_club uuid := private.require_club_fee_admin();'),
         ('private.submit_platform_fee_payment(uuid, text, text)', 'This reference number was already used for another payment. Check it and try again.'),
         ('private.submit_platform_fee_payment(uuid, text, text)', 'if v_constraint is distinct from ''platform_fee_payments_live_reference'' then'),
         ('public.platform_fee_proof_ids()', 'if not private.is_platform_superadmin() then'),
         ('public.platform_fee_proof(uuid)', 'if not private.is_platform_superadmin() then'),
         ('public.platform_fee_proof_ids()', 'v_club := private.require_club_fee_admin();'),
         ('public.platform_fee_proof_ids()', 'where v_club is null or p.club_id = v_club'),
         ('public.platform_fee_proof(uuid)', 'v_club := private.require_club_fee_admin();'),
         ('public.platform_fee_proof(uuid)', 'where x.payment_id = p_payment_id and (v_club is null or p.club_id = v_club)')
), picture_tables(name) as (
  values ('platform_fee_qr_versions'), ('platform_fee_payment_proofs')
), paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_platform_fee_qr_and_proof', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261224090000'),
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'picture_tables_closed', true,
         not exists (
           select 1 from picture_tables t
           left join pg_class c on c.oid = to_regclass(format('public.%I', t.name))
           where c.oid is null or not c.relrowsecurity
              or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.name
                             and p.policyname = 'no_direct_api_access' and p.permissive = 'RESTRICTIVE' and p.qual = 'false'))
         and not exists (
           select 1 from picture_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(r.name, format('public.%I', t.name), 'SELECT, INSERT, UPDATE, REFERENCES')),
         'both picture tables have row security, an explicit deny policy and no API grants, service_role included'
  union all
  select 3, 'functions_keep_settings', true,
         not exists (
           select 1 from functions f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or not p.prosecdef or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE')
              or has_function_privilege('authenticated', p.oid, 'EXECUTE') <> (f.callers = 'signed_in')
              or pg_get_function_arguments(p.oid) <> f.arguments or pg_get_function_result(p.oid) <> f.result),
         'definer functions owned by postgres, for signed-in users only, with the agreed inputs and results'
  union all
  select 4, 'picture_helpers_private', true,
         not exists (
           select 1 from helpers h
           left join pg_proc p on p.oid = to_regprocedure(h.signature)
           where p.oid is null or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or exists (select 1 from api_roles r where has_function_privilege(r.name, p.oid, 'EXECUTE'))),
         'no API role runs the picture helpers'
  union all
  select 5, 'functions_check_role_and_club', true,
         not exists (
           select 1 from source_markers m
           where coalesce(strpos(pg_get_functiondef(to_regprocedure(m.signature)), m.marker), 0) = 0),
         'each function checks the role and club, limits the picture size and keeps its audit fields'
  union all
  select 6, 'one_live_payment_per_reference', true,
         exists (
           select 1 from pg_index i
           where i.indexrelid = to_regclass('public.platform_fee_payments_live_reference')
             and i.indrelid = to_regclass('public.platform_fee_payments') and i.indisunique and i.indisvalid
             and strpos(pg_get_indexdef(i.indexrelid), 'upper(replace(replace(reference, '' ''::text, ''''::text), ''-''::text, ''''::text))') > 0
             and strpos(pg_get_expr(i.indpred, i.indrelid), 'pending') > 0
             and strpos(pg_get_expr(i.indpred, i.indrelid), 'approved') > 0
             and strpos(pg_get_expr(i.indpred, i.indrelid), 'rejected') = 0
             and strpos(pg_get_expr(i.indpred, i.indrelid), 'voided') = 0),
         'a unique index covers waiting and approved payments, ignoring case, spaces and hyphens'
  union all
  select 7, 'one_current_qr', true,
         exists (
           select 1 from pg_index i
           where i.indexrelid = to_regclass('public.platform_fee_qr_versions_one_current')
             and i.indisunique and i.indisvalid
             and pg_get_expr(i.indpred, i.indrelid) = '(retired_at IS NULL)'),
         'only one QR version can be current'
  union all
  select 8, 'pictures_cannot_change', true,
         (select count(*) from pg_trigger t
          where t.tgenabled = 'O' and not t.tgisinternal
            and ((t.tgrelid = to_regclass('public.platform_fee_qr_versions') and t.tgname = 'platform_fee_qr_versions_kept'
                  and strpos(pg_get_triggerdef(t.oid), 'BEFORE DELETE OR UPDATE OF id, image, mime_type, created_at ON') > 0)
              or (t.tgrelid = to_regclass('public.platform_fee_payment_proofs') and t.tgname = 'platform_fee_payment_proofs_kept'
                  and strpos(pg_get_triggerdef(t.oid), 'BEFORE DELETE OR UPDATE ON') > 0))) = 2,
         'triggers refuse changes to a QR version or a sent proof'
  union all
  select 9, 'picture_size_and_type_checked', true,
         (select count(*) from pg_constraint k
          where k.contype = 'c' and k.convalidated
            and ((k.conrelid = to_regclass('public.platform_fee_qr_versions') and strpos(pg_get_constraintdef(k.oid), '(octet_length(image) <= 1048576)') > 0)
              or (k.conrelid = to_regclass('public.platform_fee_payment_proofs') and strpos(pg_get_constraintdef(k.oid), '(octet_length(image) <= 512000)') > 0)
              or (k.conrelid in (to_regclass('public.platform_fee_qr_versions'), to_regclass('public.platform_fee_payment_proofs'))
                  and strpos(pg_get_constraintdef(k.oid), 'image/webp') > 0))) = 4,
         'the tables hold PNG, JPEG or WebP only, 1 MB for a QR and 500 KB for a proof'
  union all
  select 10, 'picture_foreign_keys_indexed', true,
         (select count(*) from pg_constraint k
          where k.contype = 'f' and k.conrelid in (to_regclass('public.platform_fee_qr_versions'), to_regclass('public.platform_fee_payment_proofs'))
            and exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid and i.indpred is null
                        and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)) = 3,
         'all three foreign keys have an index'
  union all
  select 11, 'uploaded_qr_replaces_link', true,
         not exists (select 1 from public.platform_fee_qr_versions)
         or not exists (select 1 from public.platform_fee_settings where qr_image_url is not null),
         'no pasted QR link is left once a QR was uploaded'
  union all
  select 12, 'reservation_tables_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_any_column_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE')),
         'no API role can write the paused reservation tables'
  union all
  select 13, 'picture_counts', false, true,
         (select count(*)::text from public.platform_fee_qr_versions) || ' QR versions, '
           || (select count(*)::text from public.platform_fee_qr_versions where retired_at is null) || ' current, '
           || (select count(*)::text from public.platform_fee_payment_proofs) || ' proofs, '
           || (select count(*)::text from public.platform_fee_payments) || ' payments'
)
select check_name, required, ok, detail from checks order by sort;
