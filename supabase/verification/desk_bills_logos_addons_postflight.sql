-- Copy of desk_bills_logos_postflight.sql for databases with migrations 20261223151404 to 20261224090000,
-- which replace some of the functions it names. The fee payment check moved into a private helper that both payment functions call.
-- Every check is kept; the original stays frozen for the releases that used it.
-- Desk, weekly bills, booking management and club logos: release postflight. Read-only: catalog,
-- ledger and row counts only. Run after the seven migrations 20261208090000 to 20261211110000.
-- Every row with required = true must have ok = true.
-- The four pull requests ship their own postflights (desk_resume, platform_fee_weekly_bills,
-- club_confirm_72h_admin_bookings, club_logos). This one covers the release as a whole: the exact
-- ledger, the definer setting, search path, owner and grants of every function it creates or
-- replaces, the private helpers, the closed tables, the foreign key indexes, and the rule each
-- function must keep in its source. Four booking functions are open to signed-in callers again;
-- the other five and every direct write on the paused tables stay closed.
-- Each source check looks for text on one line, so it holds for LF and CRLF files.
-- Rows with required = false give counts only (never names, emails, phones, references or ids).
with release_versions(version) as (
  values ('20261208090000'), ('20261208090100'), ('20261208090200'), ('20261208090300'),
         ('20261211090000'), ('20261211100000'), ('20261211110000')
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
), new_tables(name) as (
  values ('platform_fee_settings'), ('platform_fee_bills'), ('platform_fee_payments'),
         ('platform_fee_reminders'), ('platform_fee_email_outbox'), ('club_logos')
), desk_path(value) as (
  values ('search_path=pg_catalog, public, private')
), public_functions(signature, config, callers) as (
  select f.signature, d.value, 'signed_in'
  from desk_path d, (values
    ('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)'),
    ('public.add_member_to_session(uuid, uuid)'),
    ('public.extend_desk_session(uuid, integer)'),
    ('public.end_desk_session(uuid)')) f(signature)
  union all
  select f.signature, 'search_path=""', f.callers
  from (values
    ('public.submit_booking_payment(uuid, text)', 'signed_in'),
    ('public.club_manage_options(uuid)', 'signed_in'),
    ('public.club_manage_find_members(uuid, text)', 'signed_in'),
    ('public.club_manage_bookings(uuid, uuid, date, integer)', 'signed_in'),
    ('public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)', 'signed_in'),
    ('public.club_manage_mark_paid(uuid, text)', 'signed_in'),
    ('public.club_manage_move_booking(uuid, uuid, date, integer)', 'signed_in'),
    ('public.club_manage_cancel_booking(uuid, text)', 'signed_in'),
    ('public.get_platform_fee_pay_to()', 'signed_in'),
    ('public.admin_platform_fee_bills()', 'signed_in'),
    ('public.admin_platform_fee_current_week()', 'signed_in'),
    ('public.admin_submit_platform_fee_payment(uuid, text, text)', 'signed_in'),
    ('public.admin_set_platform_fee_reminder(integer, integer, text)', 'signed_in'),
    ('public.platform_set_fee_pay_to(text, text, text, text, text)', 'signed_in'),
    ('public.platform_fee_bills(text)', 'signed_in'),
    ('public.platform_decide_fee_payment(uuid, boolean, text)', 'signed_in'),
    ('public.platform_close_fee_week(uuid, text)', 'signed_in'),
    ('public.platform_reopen_fee_week(uuid, text)', 'signed_in'),
    ('public.admin_get_club_logo()', 'signed_in'),
    ('public.admin_set_club_logo(text)', 'signed_in'),
    ('public.platform_set_club_logo(uuid, text)', 'signed_in'),
    ('public.list_club_logos()', 'visitors'),
    ('public.platform_fee_claim_emails(integer)', 'service'),
    ('public.platform_fee_mark_email(uuid, boolean, text)', 'service')) f(signature, callers)
), private_functions(signature, definer) as (
  values
    ('private.platform_fee_week_start(timestamptz)', false), ('private.platform_fee_today()', false),
    ('private.platform_fee_money(numeric)', false), ('private.platform_fee_week_label(date)', false),
    ('private.platform_fee_reason(text)', false),
    ('private.notify_club_fee_admins(uuid, uuid, text, text, text)', true),
    ('private.run_platform_fee_billing(uuid)', true), ('private.require_club_fee_admin()', true),
    ('private.club_manage_actor(uuid)', true), ('private.club_manage_audit(text, text, uuid, jsonb)', true),
    ('private.club_manage_notify(uuid, text, text)', true), ('private.club_manage_booking_for_update(uuid)', true),
    ('private.club_manage_slot(uuid, uuid, date, integer, integer)', true),
    ('private.club_logo_club(text)', true), ('private.set_club_logo(uuid, text)', true)
), markers(topic, signature, marker) as (
  values
    ('desk', 'public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'if v_club is null or p_club_id is distinct from v_club'),
    ('desk', 'public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'if private.is_platform_superadmin() then'),
    ('desk', 'public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'perform private.release_lapsed_holds(v_club);'),
    ('desk', 'public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)', 'if v_hour + p_hours > v_venue.close_hour then'),
    ('desk', 'public.add_member_to_session(uuid, uuid)', 'if v.id is null or private.can_operate_venue(v_club, v.venue_id) is not true then'),
    ('desk', 'public.add_member_to_session(uuid, uuid)', 'perform private.release_lapsed_holds(v_club);'),
    ('desk', 'public.extend_desk_session(uuid, integer)', 'if v.id is null or private.can_operate_venue(v_club, v.venue_id) is not true then'),
    ('desk', 'public.extend_desk_session(uuid, integer)', 'if v_end_hour > v_venue.close_hour then'),
    ('desk', 'public.end_desk_session(uuid)', 'if v.id is null or private.can_operate_venue(v_club, v.venue_id) is not true then'),
    ('desk', 'public.end_desk_session(uuid)', 'and a.interval @> now()'),
    ('bills', 'private.require_club_fee_admin()', 'private.current_club_role(v_club) is distinct from ''admin'''),
    ('bills', 'public.admin_platform_fee_bills()', 'private.require_club_fee_admin()'),
    ('bills', 'public.admin_platform_fee_current_week()', 'private.require_club_fee_admin()'),
    ('bills', 'public.admin_submit_platform_fee_payment(uuid, text, text)', 'private.submit_platform_fee_payment(p_bill_id, p_reference, p_note)'),
    ('bills', 'public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text)', 'private.submit_platform_fee_payment(p_bill_id, p_reference, p_note)'),
    ('bills', 'private.submit_platform_fee_payment(uuid, text, text)', 'where b.id = p_bill_id and b.club_id = v_club for update'),
    ('bills', 'public.admin_set_platform_fee_reminder(integer, integer, text)', 'private.require_club_fee_admin()'),
    ('bills', 'public.get_platform_fee_pay_to()', 'perform private.require_club_fee_admin();'),
    ('bills', 'public.platform_set_fee_pay_to(text, text, text, text, text)', 'perform private.require_platform_superadmin();'),
    ('bills', 'public.platform_fee_bills(text)', 'perform private.require_platform_superadmin();'),
    ('bills', 'public.platform_decide_fee_payment(uuid, boolean, text)', 'perform private.require_platform_superadmin();'),
    ('bills', 'public.platform_close_fee_week(uuid, text)', 'perform private.require_platform_superadmin();'),
    ('bills', 'public.platform_reopen_fee_week(uuid, text)', 'perform private.require_platform_superadmin();'),
    ('bills', 'private.run_platform_fee_billing(uuid)', 'private.platform_fee_week_start(pc.created_at) < v_this_week'),
    ('manage', 'private.club_manage_actor(uuid)', 'if p_club_id is null or p_club_id is distinct from private.current_club_id()'),
    ('manage', 'private.club_manage_actor(uuid)', 'private.current_club_role(p_club_id) is distinct from ''admin'''),
    ('manage', 'public.club_manage_options(uuid)', 'private.club_manage_actor(p_club_id)'),
    ('manage', 'public.club_manage_find_members(uuid, text)', 'private.club_manage_actor(p_club_id)'),
    ('manage', 'public.club_manage_bookings(uuid, uuid, date, integer)', 'private.club_manage_actor(p_club_id)'),
    ('manage', 'public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)', 'private.club_manage_actor(p_club_id)'),
    ('manage', 'public.club_manage_mark_paid(uuid, text)', 'private.club_manage_booking_for_update(p_booking_id)'),
    ('manage', 'public.club_manage_move_booking(uuid, uuid, date, integer)', 'private.club_manage_booking_for_update(p_booking_id)'),
    ('manage', 'public.club_manage_cancel_booking(uuid, text)', 'private.club_manage_booking_for_update(p_booking_id)'),
    ('payment', 'public.submit_booking_payment(uuid, text)', 'least(now() + interval ''72 hours'', b.start_at)'),
    ('payment', 'public.submit_booking_payment(uuid, text)', 'm.status = ''suspended'''),
    ('payment', 'public.submit_booking_payment(uuid, text)', 'upper(b.payment_reference) = upper(v_reference)'),
    ('logos', 'public.admin_set_club_logo(text)', 'private.current_club_role(v_club) is distinct from ''admin'''),
    ('logos', 'public.platform_set_club_logo(uuid, text)', 'perform private.require_platform_superadmin();'),
    ('logos', 'private.set_club_logo(uuid, text)', 'private.club_logo_club(p_path) is distinct from p_club_id'),
    ('logos', 'private.can_manage_club_logo(text)', 'private.current_club_role(t.club) = ''admin'' or private.is_platform_superadmin()')
), missing_markers(topic) as (
  select m.topic from markers m
  where coalesce(strpos(pg_get_functiondef(to_regprocedure(m.signature)), m.marker), 0) = 0
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_desk_bills_logos', true,
         (select count(*) from supabase_migrations.schema_migrations s join release_versions v on v.version = s.version) = 7
         and (select count(*) from supabase_migrations.schema_migrations) = 61,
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
  select 3, 'public_functions_keep_settings', true,
         not exists (
           select 1 from public_functions f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or not p.prosecdef or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array[f.config]),
         (select count(*)::text from public_functions) || ' functions are definer, owned by postgres, with a fixed search path'
  union all
  select 4, 'public_functions_open_to_the_right_callers', true,
         not exists (
           select 1 from public_functions f
           where to_regprocedure(f.signature) is null
              or has_function_privilege('public', to_regprocedure(f.signature), 'EXECUTE')
              or has_function_privilege('anon', to_regprocedure(f.signature), 'EXECUTE') <> (f.callers = 'visitors')
              or has_function_privilege('authenticated', to_regprocedure(f.signature), 'EXECUTE') <> (f.callers <> 'service')
              or (f.callers = 'service' and not has_function_privilege('service_role', to_regprocedure(f.signature), 'EXECUTE'))),
         'only the logo list is open to visitors, only the email queue is for the service role, the rest need a sign-in'
  union all
  select 5, 'private_helpers_closed', true,
         not exists (
           select 1 from private_functions f
           left join pg_proc p on p.oid = to_regprocedure(f.signature)
           where p.oid is null or p.prosecdef <> f.definer or pg_get_userbyid(p.proowner) <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE')
              or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
         and coalesce((select p.prosecdef and pg_get_userbyid(p.proowner) = 'postgres'
                         and p.proconfig = array['search_path=""']
                         and has_function_privilege('authenticated', p.oid, 'EXECUTE')
                         and not has_function_privilege('anon', p.oid, 'EXECUTE')
                         and not has_function_privilege('public', p.oid, 'EXECUTE')
                       from pg_proc p where p.oid = to_regprocedure('private.can_manage_club_logo(text)')), false),
         'the helpers are closed to API callers; only the Storage policy check is open to signed-in users'
  union all
  select 6, 'new_tables_closed', true,
         not exists (
           select 1 from new_tables t
           left join pg_class c on c.oid = to_regclass(format('public.%I', t.name))
           where c.oid is null or not c.relrowsecurity
              or has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
              or has_table_privilege('authenticated', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_table_privilege('authenticated', c.oid, 'SELECT')
                 <> (t.name in ('platform_fee_bills', 'platform_fee_payments', 'platform_fee_reminders')))
         and (select count(*) from pg_policies
              where schemaname = 'public' and cmd = 'SELECT' and permissive = 'PERMISSIVE'
                and policyname in ('platform_fee_bills_admin_select', 'platform_fee_payments_admin_select', 'platform_fee_reminders_admin_select')
                and strpos(qual, 'current_club_id') > 0 and strpos(qual, 'current_club_role') > 0) = 3,
         'six new tables with row security; only a club admin reads that club bills, payments and reminder'
  union all
  select 7, 'new_foreign_keys_indexed', true,
         not exists (
           select 1 from new_tables t
           join pg_constraint k on k.conrelid = to_regclass(format('public.%I', t.name)) and k.contype = 'f'
           where not exists (
             select 1 from pg_index i
             where i.indrelid = k.conrelid and i.indisvalid and i.indpred is null
               and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)),
         'every foreign key on the new tables has an index in its own column order'
  union all
  select 8, 'desk_functions_check_club_and_hours', true,
         not exists (select 1 from missing_markers where topic = 'desk'),
         'the four desk functions check the club, the location role and opening hours, and release lapsed holds'
  union all
  select 9, 'bills_checked_by_role', true,
         not exists (select 1 from missing_markers where topic = 'bills'),
         'club admins reach only their club bills, the superadmin decides, and only finished weeks are billed'
  union all
  select 10, 'booking_management_checked_by_role', true,
         not exists (select 1 from missing_markers where topic = 'manage'),
         'every booking management function starts with the club admin or superadmin check'
  union all
  select 11, 'payment_checks_kept', true,
         not exists (select 1 from missing_markers where topic = 'payment'),
         'the club gets 72 hours, and a member on hold or a used reference is still refused'
  union all
  select 12, 'logos_checked_by_club', true,
         not exists (select 1 from missing_markers where topic = 'logos'),
         'a logo is set only by that club admin or the superadmin, from that club folder'
  union all
  select 13, 'first_billed_week_is_a_monday', true,
         (select count(*) = 1 and bool_and(extract(isodow from s.billing_starts_on) = 1) from public.platform_fee_settings s),
         'one settings row, first billed week ' || coalesce((select min(s.billing_starts_on)::text from public.platform_fee_settings s), 'missing')
  union all
  select 14, 'release_counts', false, true,
         (select count(*)::text from public.court_sessions where status = 'playing') || ' desk sessions in play, '
         || (select count(*)::text from public.platform_fee_bills) || ' bills, '
         || (select count(*)::text from public.platform_fee_email_outbox where sent_at is null) || ' emails queued, '
         || (select count(*)::text from public.club_logos) || ' logos'
  union all
  select 15, 'lapsed_holds_not_swept', false,
         not exists (select 1 from public.bookings b where b.status = 'pending_payment' and b.hold_expires_at <= now() and b.payment_submitted_at is null),
         (select count(*)::text from public.bookings b
          where b.status = 'pending_payment' and b.hold_expires_at <= now() and b.payment_submitted_at is null)
         || ' unpaid holds past their time that still occupy a court slot until the next sweep'
)
select check_name, required, ok, detail from checks order by sort;
