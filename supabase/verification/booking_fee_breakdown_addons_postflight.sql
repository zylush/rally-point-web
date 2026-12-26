-- Copy of booking_fee_breakdown_postflight.sql for databases with migrations 20261223151404 to 20261224090000,
-- which replace some of the functions it names. The hold function takes add-ons as a seventh argument. The charge also carries the add-on amounts.
-- Every check is kept; the original stays frozen for the releases that used it.
-- Booking fee breakdown postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after 20261129130000_booking_fee_breakdown.sql.
-- Every row with required = true must have ok = true.
-- This release adds the flat platform service fee on top of the court price at online checkout
-- instead of taking it out of the club charge: club_accounts.booking_fee defaults to 15 and every
-- club at 0 moves to 15, bookings.service_fee (not null, default 0) and transactions.service_fee
-- (nullable) snapshot the fee quoted at the hold, hold_court_booking adds it to the amount,
-- staff_confirm_booking_payment carries it to the charge, and the ledger trigger records that
-- snapshot (desk rentals carry no fee, extensions none as before). The new
-- get_public_club_booking_fee is a public read of one active club fee. The reservation-write
-- pause is unchanged: the paused tables keep no write grant for any API role.
-- Each source check looks for one new line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only (never names, emails, phones or ids).
with paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), paused_functions(signature) as (
  values
    ('public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)'),
    ('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)'),
    ('public.add_member_to_session(uuid, uuid)'),
    ('public.extend_desk_session(uuid, integer)'),
    ('public.end_desk_session(uuid)'),
    ('public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text)'),
    ('public.join_open_play_session(uuid, uuid)'),
    ('public.leave_open_play_session(uuid, uuid)'),
    ('public.cancel_booking_reservation(uuid)')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), fee_columns(tbl, not_null, default_expr, constraint_name) as (
  values ('public.bookings', true, '0', 'bookings_service_fee_check'),
         ('public.transactions', false, '', 'transactions_service_fee_check')
), signed_in_functions(signature, marker) as (
  values ('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)',
          'round(v_court_amount + v_addons_total + v_service_fee, 2),'),
         ('public.staff_confirm_booking_payment(uuid)',
          'v_booking.amount, v_court_amount, v_addons_amount, v_booking.service_fee, v_addon_items,')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_booking_fee_breakdown', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261129130000')
         and (select count(*) from supabase_migrations.schema_migrations) = 54,
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'reservation_writes_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_any_column_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE'))
         and not exists (
           select 1 from paused_functions f, api_roles r
           where has_function_privilege(r.name, to_regprocedure(f.signature), 'EXECUTE')
             and not (r.name = 'authenticated' and f.signature in ('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'public.add_member_to_session(uuid, uuid)', 'public.extend_desk_session(uuid, integer)', 'public.end_desk_session(uuid)'))),
         'no API role can write paused tables or run paused booking functions'
  union all
  select 3, 'service_fee_columns_checked', true,
         not exists (
           select 1 from fee_columns c
           left join pg_attribute a on a.attrelid = to_regclass(c.tbl) and a.attname = 'service_fee' and not a.attisdropped
           left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
           where a.attnum is null or a.attnotnull <> c.not_null
              or format_type(a.atttypid, a.atttypmod) <> 'numeric(10,2)'
              or coalesce(pg_get_expr(d.adbin, d.adrelid), '') <> c.default_expr
              or not exists (select 1 from pg_constraint k where k.conrelid = to_regclass(c.tbl)
                             and k.conname = c.constraint_name and k.contype = 'c' and k.convalidated)),
         'bookings.service_fee (not null, default 0) and transactions.service_fee (nullable) are checked pesos, never more than the amount'
  union all
  select 4, 'transactions_writes_closed', true,
         not exists (
           select 1 from (values ('anon'), ('authenticated')) r(name)
           where has_table_privilege(r.name, 'public.transactions', 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_any_column_privilege(r.name, 'public.transactions', 'INSERT, UPDATE')),
         'signed-in and anonymous callers cannot write charges directly'
  union all
  select 5, 'booking_fee_defaults', true,
         (select pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d
          join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
          where d.adrelid = 'public.club_accounts'::regclass and a.attname = 'booking_fee') = '15'
         and (select pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d
              join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
              where d.adrelid = 'public.platform_commissions'::regclass and a.attname = 'booking_fee') = '0'
         and exists (select 1 from pg_constraint k where k.conrelid = 'public.club_accounts'::regclass
                     and k.conname = 'club_accounts_booking_fee_check' and k.convalidated),
         'new clubs start at a PHP 15 service fee, ledger lines still default to 0'
  union all
  select 6, 'fee_lookup_public_read_only', true,
         coalesce((select p.prosecdef and p.provolatile = 's'
                     and 'search_path=""' = any(coalesce(p.proconfig, '{}'))
                     and pg_get_userbyid(p.proowner) = 'postgres'
                     and format_type(p.prorettype, null) = 'numeric'
                     and not has_function_privilege('public', p.oid, 'EXECUTE')
                     and has_function_privilege('anon', p.oid, 'EXECUTE')
                     and has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     and strpos(pg_get_functiondef(p.oid), 'and a.status = ''active''') > 0
                   from pg_proc p where p.oid = to_regprocedure('public.get_public_club_booking_fee(text)')), false),
         'get_public_club_booking_fee is a stable definer read of an active club fee, open to visitors'
  union all
  select 7, 'changed_functions_keep_settings', true,
         not exists (
           select 1 from signed_in_functions f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or not p.prosecdef
              or not ('search_path=""' = any(coalesce(p.proconfig, '{}')))
              or pg_get_userbyid(p.proowner) <> 'postgres'
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
         and coalesce((select p.prosecdef and 'search_path=""' = any(coalesce(p.proconfig, '{}'))
                         and pg_get_userbyid(p.proowner) = 'postgres'
                       from pg_proc p where p.oid = to_regprocedure('private.record_platform_commission()')), false)
         and not exists (select 1 from (values ('public'), ('anon'), ('authenticated')) r(name)
                         where has_function_privilege(r.name, 'private.record_platform_commission()', 'EXECUTE')),
         'hold_court_booking and staff_confirm_booking_payment stay definer and signed-in only, the ledger trigger function stays private'
  union all
  select 8, 'checkout_adds_and_carries_fee', true,
         not exists (
           select 1 from signed_in_functions f
           where strpos(pg_get_functiondef(to_regprocedure(f.signature)), f.marker) = 0),
         'the hold adds the quoted fee on top of the court price and the confirmation carries it to the charge'
  union all
  select 9, 'ledger_uses_quoted_fee', true,
         strpos(pg_get_functiondef('private.record_platform_commission()'::regprocedure),
                'v_fee := coalesce(new.service_fee, case when new.type = ''booking'' then coalesce(v_fee, 0) else 0 end)') > 0
         and exists (select 1 from pg_trigger t
                     where t.tgrelid = 'public.transactions'::regclass
                       and t.tgname = 'transactions_record_platform_commission' and t.tgenabled <> 'D'),
         'the ledger records the fee quoted at checkout, the club fee only for other bookings, and none for desk rentals'
  union all
  select 10, 'hold_security_checks_kept', true,
         strpos(pg_get_functiondef('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)'::regprocedure),
                'c_booking_window_days constant integer := 30') > 0
         and strpos(pg_get_functiondef('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)'::regprocedure),
                    'c_max_payments_waiting constant integer := 4') > 0,
         'the 30-day window and the 4 waiting payments cap stay in the hold'
  union all
  select 11, 'service_fee_counts', false, true,
         (select count(*)::text from public.club_accounts where booking_fee = 15) || ' clubs at PHP 15, '
         || (select count(*)::text from public.club_accounts where booking_fee <> 15) || ' at another fee, '
         || (select count(*)::text from public.bookings where service_fee > 0) || ' bookings and '
         || (select count(*)::text from public.transactions where service_fee > 0) || ' charges with a quoted fee'
  union all
  select 12, 'holds_quoted_before_the_fee', false,
         not exists (select 1 from public.bookings
                     where status = 'pending_payment' and hold_expires_at is not null and service_fee = 0),
         (select count(*)::text from public.bookings
          where status = 'pending_payment' and hold_expires_at is not null and service_fee = 0)
         || ' online bookings waiting with no quoted fee (confirmed without a platform fee)'
)
select check_name, required, ok, detail from checks order by sort;
