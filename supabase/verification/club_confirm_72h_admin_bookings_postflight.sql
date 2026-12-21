-- Club confirm 72h and admin booking management postflight. Read-only: catalog and row counts only.
-- Run against the target after 20261211100000_club_confirm_72h_admin_bookings.sql.
-- Every row with required = true must have ok = true.
-- This release gives the club 72 hours (never past the booking's start) to confirm a sent GCash
-- payment, keeps an undecided payment waiting (never cancelled automatically), and adds the
-- club_manage_* functions for club admins (their club) and the platform superadmin (any club,
-- audited): phone bookings marked paid, mark paid, move and cancel. No table grant changes and
-- the nine paused functions stay paused.
-- Rows with required = false give counts only (never names, emails, phones or ids).
with manage_functions(signature) as (
  values ('public.club_manage_options(uuid)'),
         ('public.club_manage_find_members(uuid, text)'),
         ('public.club_manage_bookings(uuid, uuid, date, integer)'),
         ('public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)'),
         ('public.club_manage_mark_paid(uuid, text)'),
         ('public.club_manage_move_booking(uuid, uuid, date, integer)'),
         ('public.club_manage_cancel_booking(uuid, text)')
), private_functions(signature) as (
  values ('private.club_manage_actor(uuid)'), ('private.club_manage_audit(text, text, uuid, jsonb)'),
         ('private.club_manage_notify(uuid, text, text)'), ('private.club_manage_booking_for_update(uuid)'),
         ('private.club_manage_slot(uuid, uuid, date, integer, integer)')
), paused_functions(signature) as (
  values ('public.create_unpaid_desk_booking(uuid, uuid, uuid, uuid, date, integer, integer)'),
         ('public.cancel_booking_reservation(uuid)')
), paused_tables(name) as (
  values ('bookings'), ('court_sessions'), ('open_plays'), ('open_play_signups'), ('court_allocations'), ('courts')
), api_roles(name) as (
  values ('anon'), ('authenticated'), ('service_role')
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_club_confirm_72h', true,
         exists (select 1 from supabase_migrations.schema_migrations where version = '20261211100000'),
         (select count(*)::text from supabase_migrations.schema_migrations) || ' versions recorded'
  union all
  select 2, 'submit_payment_gives_72_hours', true,
         position('interval ''72 hours''' in pg_get_functiondef('public.submit_booking_payment(uuid, text)'::regprocedure)) > 0
         and position('interval ''15 minutes''' in pg_get_functiondef('public.submit_booking_payment(uuid, text)'::regprocedure)) = 0,
         'confirm_by is 72 hours after the payment, never past the start'
  union all
  select 3, 'lapse_sweep_only_unpaid_holds', true,
         position('payment_submitted_at is null' in pg_get_functiondef('private.release_lapsed_holds(uuid)'::regprocedure)) > 0,
         'the sweep still releases only holds with no payment sent'
  union all
  select 4, 'manage_functions_signed_in_only', true,
         (select count(*) from manage_functions f
          where to_regprocedure(f.signature) is not null
            and has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')
            and (select p.prosecdef from pg_proc p where p.oid = to_regprocedure(f.signature))) = 7,
         'the seven manage functions are definer functions for signed-in users and check roles inside'
  union all
  select 5, 'manage_helpers_private', true,
         (select count(*) from private_functions f
          where to_regprocedure(f.signature) is not null
            and not has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE')
            and not has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE')) = 5,
         'the helpers are not callable through the API'
  union all
  select 6, 'reservation_tables_still_paused', true,
         not exists (
           select 1 from paused_tables t, api_roles r
           where has_table_privilege(r.name, format('public.%I', t.name), 'INSERT, UPDATE, DELETE, TRUNCATE')),
         'no API role can write the paused reservation tables'
  union all
  select 7, 'paused_functions_still_paused', true,
         not exists (
           select 1 from paused_functions f, api_roles r
           where to_regprocedure(f.signature) is not null
             and has_function_privilege(r.name, to_regprocedure(f.signature), 'EXECUTE')),
         'the paused desk and cancel functions stay closed'
  union all
  select 8, 'payments_waiting', false, true,
         (select count(*)::text from public.bookings where status = 'pending_payment' and payment_submitted_at is not null)
           || ' payments waiting for a club, '
           || (select count(*)::text from public.bookings where status = 'pending_payment' and confirm_by < now())
           || ' overdue'
)
select sort, check_name, required, ok, detail from checks order by sort;
