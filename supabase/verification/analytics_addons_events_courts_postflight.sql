-- Analytics periods, booking add-ons and event registration postflight. Read-only: catalog, ledger and row counts only.
-- Run against the target after migrations 20261223151404 to 20261224090000. The platform fee QR has its own file.
-- Copy of analytics_addons_events_postflight.sql that follows the save function to its 18 arguments (20261226110000).
-- Copy of the levels copy that follows the save function to its court list version (20270102093124).
-- Every row with required = true must have ok = true. Rows with required = false give counts only.
with functions(signature, callers) as (
  values ('public.admin_club_analytics(uuid, integer, text, date, date)', 'signed_in'),
         ('public.platform_analytics(integer, text, date, date)', 'signed_in'),
         ('public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer)', 'signed_in'),
         ('public.club_addon_availability(uuid, uuid, date, integer, integer)', 'visitors'),
         ('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)', 'signed_in'),
         ('public.staff_confirm_booking_payment(uuid)', 'signed_in'),
         ('public.get_public_club_profile(text)', 'visitors'),
         ('public.club_manage_mark_paid(uuid, text)', 'signed_in'),
         ('public.club_manage_move_booking(uuid, uuid, date, integer)', 'signed_in'),
         ('public.club_manage_open_plays(uuid, boolean, uuid)', 'signed_in'),
         ('public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text)', 'signed_in'),
         ('public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text)', 'signed_in'),
         ('public.get_public_open_play(text, uuid)', 'visitors'),
         ('public.list_member_open_plays(uuid)', 'signed_in'),
         ('public.member_join_open_play(uuid)', 'signed_in'),
         ('public.member_leave_open_play(uuid)', 'signed_in'),
         ('public.member_claim_open_play_offer(uuid)', 'signed_in'),
         ('public.member_submit_open_play_payment(uuid, text, uuid)', 'signed_in'),
         ('public.staff_decide_open_play_registration(uuid, text, text)', 'signed_in'),
         ('public.staff_list_pending_event_payments(uuid)', 'signed_in'),
         ('public.admin_update_tournament_share_settings(uuid, boolean, text, numeric, integer)', 'signed_in'),
         ('public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb)', 'signed_in'),
         ('public.get_club_tournament(uuid)', 'signed_in'),
         ('public.get_public_tournament(text, uuid)', 'visitors'),
         ('public.get_public_tournament_event(text, uuid)', 'visitors'),
         ('public.list_public_club_tournament_events(text, integer)', 'visitors'),
         ('public.list_public_club_tournaments(text, integer)', 'visitors'),
         ('public.list_public_tournament_events(text, integer)', 'visitors'),
         ('public.list_public_tournaments(text, integer)', 'visitors'),
         ('public.member_claim_tournament_offer(uuid)', 'signed_in'),
         ('public.member_join_tournament_invite(text)', 'signed_in'),
         ('public.member_register_for_tournament(uuid, text, text, text)', 'signed_in'),
         ('public.member_submit_tournament_payment(uuid, text, uuid)', 'signed_in'),
         ('public.member_withdraw_tournament_registration(uuid)', 'signed_in'),
         ('public.staff_decide_tournament_registration(uuid, text, text)', 'signed_in'),
         ('public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text)', 'signed_in'),
         ('private.next_open_play_waitlist_position(uuid)', 'nobody'),
         ('private.notify_member(uuid, uuid, uuid, text, text)', 'nobody'),
         ('private.open_play_confirmed_count(uuid)', 'nobody'),
         ('private.open_play_occupied_count(uuid)', 'nobody'),
         ('private.open_play_public_payload(uuid, uuid, uuid)', 'nobody'),
         ('private.open_play_registration_json(uuid)', 'nobody'),
         ('private.open_play_staff_registration_json(uuid)', 'nobody'),
         ('private.published_event_counts(uuid)', 'nobody'),
         ('private.renumber_open_play_waitlist(uuid)', 'nobody'),
         ('private.renumber_tournament_waitlist(uuid)', 'nobody'),
         ('private.require_event_eligibility(uuid, uuid, text)', 'nobody'),
         ('private.sweep_open_play_registrations(uuid)', 'nobody'),
         ('private.sweep_tournament_registrations(uuid)', 'nobody'),
         ('private.tournament_detail_payload(uuid, uuid, uuid, boolean)', 'nobody'),
         ('private.tournament_occupied_slot_count(public.club_tournaments)', 'nobody'),
         ('private.tournament_registration_json(uuid)', 'nobody'),
         ('private.tournament_summary_json(uuid)', 'nobody')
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
), procs as (
  select f.signature, f.callers, p.oid, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
  from functions f
  left join pg_proc p on p.oid = to_regprocedure(f.signature)
), src(name, body) as (
  select split_part(p.signature, '(', 1), pg_get_functiondef(p.oid) from procs p where p.oid is not null
), checks(sort, check_name, required, ok, detail) as (
  select 1, 'ledger_has_analytics_addons_events', true,
         (select count(*) from supabase_migrations.schema_migrations
          where version in ('20261223151404', '20261223151411', '20261224070000', '20261224080000', '20261224090000')) = 5
         and (select count(*) from supabase_migrations.schema_migrations) = 72,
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
  select 3, 'registrations_table_closed', true,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.open_play_registrations')), false)
         and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = 'open_play_registrations'
                     and p.policyname = 'no_direct_api_access' and p.permissive = 'RESTRICTIVE')
         and not exists (select 1 from api_roles r
                         where has_table_privilege(r.name, 'public.open_play_registrations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                            or has_any_column_privilege(r.name, 'public.open_play_registrations', 'SELECT, INSERT, UPDATE')),
         'open play registrations have row security, a deny policy and no API grants'
  union all
  select 4, 'booking_addons_read_only', true,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.booking_addons')), false)
         and has_table_privilege('authenticated', 'public.booking_addons', 'SELECT')
         and not has_table_privilege('authenticated', 'public.booking_addons', 'INSERT, UPDATE, DELETE, TRUNCATE')
         and not has_any_column_privilege('authenticated', 'public.booking_addons', 'INSERT, UPDATE')
         and not exists (select 1 from (values ('anon'), ('service_role')) r(name)
                         where has_table_privilege(r.name, 'public.booking_addons', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
                            or has_any_column_privilege(r.name, 'public.booking_addons', 'SELECT, INSERT, UPDATE'))
         and (select count(*) = 1 and bool_and(p.cmd = 'SELECT' and p.policyname = 'booking_addons_select_via_booking')
              from pg_policies p where p.schemaname = 'public' and p.tablename = 'booking_addons'),
         'signed-in callers may only read add-on lines, through the booking they can see'
  union all
  select 5, 'new_foreign_keys_indexed', true,
         not exists (
           select 1 from pg_constraint k
           where k.contype = 'f'
             and (k.conrelid in ('public.booking_addons'::regclass, 'public.open_play_registrations'::regclass)
                  or k.conname = 'transactions_booking_id_fkey')
             and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid
                             and (i.indkey::int2[])[0:cardinality(k.conkey) - 1] = k.conkey)),
         'every new foreign key has an index'
  union all
  select 6, 'functions_keep_settings', true,
         not exists (
           select 1 from procs p
           where p.oid is null or not p.prosecdef or p.owner <> 'postgres'
              or p.proconfig is distinct from array['search_path=""']
              or has_function_privilege('public', p.oid, 'EXECUTE')
              or has_function_privilege('service_role', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE') <> (p.callers = 'visitors')
              or has_function_privilege('authenticated', p.oid, 'EXECUTE') <> (p.callers <> 'nobody')),
         (select count(*)::text from procs where oid is not null) || ' definer functions owned by postgres, visitors only read'
  union all
  select 7, 'one_version_of_each_function', true,
         not exists (
           select 1 from (select split_part(f.signature, '.', 1) as schema_name,
                                 split_part(split_part(f.signature, '.', 2), '(', 1) as function_name from functions f) f
           where (select count(*) from pg_proc p
                  where p.pronamespace = f.schema_name::regnamespace and p.proname = f.function_name) <> case f.function_name when 'club_manage_save_open_play' then 2 else 1 end),
         'no older version of a replaced function is left behind'
  union all
  select 8, 'outsiders_cannot_decide_payments', true,
         exists (select 1 from src where name = 'public.staff_decide_open_play_registration'
                 and strpos(body, 'v_reg.club_id <> v_club or v_role is null or v_role not in (') > 0)
         and exists (select 1 from src where name = 'public.staff_list_pending_event_payments'
                     and strpos(body, 'if v_club is null or v_role is null or v_role not in (') > 0),
         'a caller with no role in the club can neither decide nor list event payments'
  union all
  select 9, 'staff_decide_at_their_location', true,
         exists (select 1 from src where name = 'public.staff_decide_open_play_registration'
                 and strpos(body, 'private.can_operate_venue(v_club, v_op.venue_id) is not true') > 0
                 and strpos(body, 'Another staff member or an admin must decide your own registration') > 0),
         'staff decide only at the location the session is at now, and never their own entry'
  union all
  select 10, 'session_times_checked', true,
         (select count(*) from src where name in ('public.club_manage_create_open_play', 'public.club_manage_save_open_play')
          and strpos(body, 'p_end_at > p_start_at + interval ''24 hours''') > 0
          and strpos(body, 'p_start_at < now() - interval ''5 minutes''') > 0) = 2
         and exists (select 1 from src where name = 'public.club_manage_save_open_play'
                     and strpos(body, 'Only an upcoming session can be changed') > 0),
         'past or overlong sessions and edits to closed sessions are refused'
  union all
  select 11, 'open_play_reads_real_columns', true,
         exists (select 1 from src where name = 'public.club_manage_open_plays'
                 and strpos(body, '''type'', c.court_type,') > 0
                 and strpos(body, 'c.surface') = 0 and strpos(body, 'c.notes') = 0),
         'the open play list reads only court columns that exist'
  union all
  select 12, 'drafts_hidden_from_visitors', true,
         exists (select 1 from src where name = 'public.list_public_club_tournament_events'
                 and strpos(body, 't.event_id = ev.id and t.status <> ''cancelled'' and t.is_published') > 0
                 and strpos(body, 't.event_id = e.id and t.status <> ''cancelled'' and t.is_published') > 0)
         and (select count(*) from src where name in ('public.list_public_club_tournament_events', 'public.list_public_tournament_events',
                                                      'public.get_public_tournament_event', 'public.get_public_tournament')
              and strpos(body, 'private.published_event_counts(') > 0) = 4,
         'visitors see neither draft divisions, nor events that hold only drafts, nor counts of them'
  union all
  select 13, 'waitlist_decisions_work', true,
         exists (select 1 from src where name = 'public.staff_decide_tournament_registration'
                 and strpos(body, 'v_was_waitlisted and v_reg.status = ''confirmed'' and v_decision in (''confirm'', ''promote'')') > 0
                 and strpos(body, 'v_was_waitlisted and v_reg.status = ''offered''') > 0),
         'promoting or confirming a waitlisted entry works when a place has just opened'
  union all
  select 14, 'old_unpaid_entries_hold_no_place', true,
         exists (select 1 from src where name = 'private.tournament_occupied_slot_count'
                 and strpos(body, '(r.status = ''pending_payment'' and r.hold_expires_at > now())') > 0),
         'an unpaid entry without a hold time does not take a place'
  union all
  select 15, 'addon_stock_guarded', true,
         exists (select 1 from src where name = 'public.hold_court_booking'
                 and strpos(body, 'booking_addons:') > 0 and strpos(body, 'for share;') > 0
                 and strpos(body, 'if v_req.qty > v_available then') > 0)
         and exists (select 1 from src where name = 'public.club_manage_move_booking'
                     and strpos(body, 'booking_addons:') > 0 and strpos(body, ') > a.stock_limit') > 0),
         'a hold and a move share one lock and stay within the stock of limited add-ons'
  union all
  select 16, 'payments_record_the_breakdown', true,
         exists (select 1 from src where name = 'public.staff_confirm_booking_payment'
                 and strpos(body, 'v_booking.amount, v_court_amount, v_addons_amount, v_booking.service_fee, v_addon_items') > 0)
         and exists (select 1 from src where name = 'public.club_manage_mark_paid'
                     and strpos(body, 'booking_id, amount, court_amount, addons_amount, service_fee, addon_items') > 0),
         'both ways of confirming a payment record court, add-on and fee amounts'
  union all
  select 17, 'existing_rows', false, true,
         (select count(*)::text from public.club_addons) || ' add-ons, '
           || (select count(*)::text from public.booking_addons) || ' add-on lines, '
           || (select count(*)::text from public.open_play_registrations) || ' open play registrations, '
           || (select count(*)::text from public.club_tournament_registrations
               where status = 'pending_payment' and hold_expires_at is null) || ' unpaid tournament entries without a hold time, '
           || (select count(*)::text from public.bookings
               where court_amount is not null and court_amount + addons_amount + service_fee <> amount)
           || ' bookings whose parts do not add up'
)
select check_name, required, ok, detail from checks order by sort;
