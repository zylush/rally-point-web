-- Platform fee weekly bills postflight. Read-only: catalog and row counts only.
-- Run against the target after 20261211090000_platform_fee_weekly_bills.sql.
-- Every row with required = true must have ok = true.
-- This release adds weekly platform fee bills per club (online bookings only, Monday to Sunday
-- in Philippine time, due the Saturday after), club payments that the superadmin approves or
-- rejects, open and closed weeks, the club admins' reminder, Brinely's pay-to details (empty
-- until the client gives the QR) and an email queue for the send-platform-fee-emails function.
-- No booking, transaction or ledger function changes, so the reservation-write pause holds.
-- Rows with required = false give counts only (never names, emails, phones or ids).
with fee_tables(name) as (
  values ('platform_fee_settings'), ('platform_fee_bills'), ('platform_fee_payments'),
         ('platform_fee_reminders'), ('platform_fee_email_outbox')
), signed_in_functions(signature) as (
  values ('public.get_platform_fee_pay_to()'),
         ('public.admin_platform_fee_bills()'),
         ('public.admin_platform_fee_current_week()'),
         ('public.admin_submit_platform_fee_payment(uuid, text, text)'),
         ('public.admin_set_platform_fee_reminder(integer, integer, text)'),
         ('public.platform_set_fee_pay_to(text, text, text, text, text)'),
         ('public.platform_fee_bills(text)'),
         ('public.platform_decide_fee_payment(uuid, boolean, text)'),
         ('public.platform_close_fee_week(uuid, text)'),
         ('public.platform_reopen_fee_week(uuid, text)')
), service_functions(signature) as (
  values ('public.platform_fee_claim_emails(integer)'), ('public.platform_fee_mark_email(uuid, boolean, text)')
), paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_platform_fee_weekly_bills', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261211090000'),
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'fee_tables_have_row_security', true,
         (select count(*) from fee_tables t join pg_class c on c.oid = to_regclass(format('public.%I', t.name))
          where c.relrowsecurity) = 5,
         'all five platform fee tables exist with row security'
  union all
  select 3, 'fee_tables_written_only_by_functions', true,
         not exists (
           select 1 from fee_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE'))
         and not has_table_privilege('authenticated', 'public.platform_fee_settings', 'SELECT')
         and not has_table_privilege('authenticated', 'public.platform_fee_email_outbox', 'SELECT')
         and not has_table_privilege('anon', 'public.platform_fee_bills', 'SELECT'),
         'no API role writes the fee tables; settings and the email queue are not readable'
  union all
  select 4, 'fee_functions_signed_in_only', true,
         (select count(*) from signed_in_functions f
          where to_regprocedure(f.signature) is not null
            and has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')) = 10,
         'the ten fee functions are for signed-in users and check roles inside'
  union all
  select 5, 'email_queue_service_role_only', true,
         (select count(*) from service_functions f
          where to_regprocedure(f.signature) is not null
            and has_function_privilege('service_role', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')) = 2,
         'only the email function claims and marks queued emails'
  union all
  select 6, 'billing_run_private', true,
         to_regprocedure('private.run_platform_fee_billing(uuid)') is not null
         and not has_function_privilege('authenticated', 'private.run_platform_fee_billing(uuid)', 'EXECUTE')
         and not has_function_privilege('anon', 'private.run_platform_fee_billing(uuid)', 'EXECUTE'),
         'the billing run is private'
  union all
  select 7, 'reservation_tables_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')),
         'no API role can write the paused reservation tables'
  union all
  select 8, 'one_settings_row', true,
         (select count(*) from public.platform_fee_settings) = 1,
         'one pay-to settings row'
  union all
  select 9, 'pay_to_qr_set', false,
         true,
         case when exists (select 1 from public.platform_fee_settings where qr_image_url is not null)
              then 'QR set' else 'QR not set yet (placeholder shown)' end
  union all
  select 10, 'bill_count', false, true,
         (select count(*)::text from public.platform_fee_bills) || ' bills'
)
select sort, check_name, required, ok, detail from checks order by sort;
