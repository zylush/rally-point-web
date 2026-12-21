begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(54);

-- Fixture:
--   user 1: platform superadmin (no club role)
--   user 2: Gensan admin (confirmed email)
--   user 3: Gensan staff
--   user 4: second club admin (confirmed email)
--   user 5: signed-in account with no club role
-- Weeks are relative to today in Philippine time: w1 finished two weeks ago, w0 is older
-- than the first billed week, and this week is still running.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select ('d7000000-0000-4000-8000-00000000000' || n)::uuid, 'pfee-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Fee Bill User ' || n), now()
from generate_series(1, 5) n;
insert into public.platform_roles (user_id) values ('d7000000-0000-4000-8000-000000000001');
delete from public.members where user_id = 'd7000000-0000-4000-8000-000000000001';
insert into public.clubs (id, slug, name, is_active) values
  ('d7100000-0000-4000-8000-00000000000a', 'fee-bill-second', 'Fee Bill Second Club', true);
insert into public.venues (id, club_id, slug, name) values
  ('d7100000-0000-4000-8000-00000000000b', 'd7100000-0000-4000-8000-00000000000a', 'main', 'Second Main');
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd7000000-0000-4000-8000-000000000002', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd7000000-0000-4000-8000-000000000003', 'staff'),
  ('d7100000-0000-4000-8000-00000000000a', 'd7000000-0000-4000-8000-000000000004', 'admin');

create temporary table fx_weeks on commit drop as
select private.platform_fee_week_start(now()) as this_week,
       private.platform_fee_week_start(now()) - 14 as w1,
       private.platform_fee_week_start(now()) - 21 as w0;
grant select on fx_weeks to authenticated, service_role;
update public.platform_fee_settings set billing_starts_on = (select w1 from fx_weeks);

-- Structure, grants and the empty QR placeholder.
select extensions.ok(
  (select bool_and(c.relrowsecurity) from pg_class c
   where c.oid in ('public.platform_fee_settings'::regclass, 'public.platform_fee_bills'::regclass,
                   'public.platform_fee_payments'::regclass, 'public.platform_fee_reminders'::regclass,
                   'public.platform_fee_email_outbox'::regclass)),
  'every platform fee table has row security');
select extensions.ok(
  not has_table_privilege('anon', 'public.platform_fee_bills', 'SELECT')
  and not has_table_privilege('authenticated', 'public.platform_fee_bills', 'INSERT')
  and not has_table_privilege('authenticated', 'public.platform_fee_bills', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.platform_fee_payments', 'INSERT')
  and not has_table_privilege('authenticated', 'public.platform_fee_settings', 'SELECT')
  and not has_table_privilege('authenticated', 'public.platform_fee_email_outbox', 'SELECT')
  and not has_table_privilege('service_role', 'public.platform_fee_email_outbox', 'SELECT'),
  'nobody writes bills or payments directly, and the settings and email queue are not readable through the API');
select extensions.ok(
  has_function_privilege('authenticated', 'public.admin_platform_fee_bills()', 'EXECUTE')
  and not has_function_privilege('anon', 'public.admin_platform_fee_bills()', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.platform_decide_fee_payment(uuid, boolean, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_decide_fee_payment(uuid, boolean, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.run_platform_fee_billing(uuid)', 'EXECUTE'),
  'the bill functions are for signed-in users and check the role themselves; the billing run is private');
select extensions.ok(
  has_function_privilege('service_role', 'public.platform_fee_claim_emails(integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.platform_fee_claim_emails(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.platform_fee_claim_emails(integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.platform_fee_mark_email(uuid, boolean, text)', 'EXECUTE'),
  'only the email function (service role) reads the email queue');
select extensions.is(
  (select coalesce(qr_image_url, 'none') || ':' || coalesce(pay_to_method, 'none') from public.platform_fee_settings),
  'none:none', 'Brinely''s QR starts empty until the client gives it');

-- Charges: two online bookings and a desk rental in w1 at Gensan, one online booking this week,
-- one in w0 (before billing starts), and one online booking in w1 at the second club.
insert into public.transactions (id, club_id, venue_id, amount, type, description) values
  ('d7200000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 500, 'booking', 'Fee bill w1 a'),
  ('d7200000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 300, 'booking', 'Fee bill w1 b'),
  ('d7200000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 400, 'court_rental', 'Fee bill w1 desk'),
  ('d7200000-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 500, 'booking', 'Fee bill this week'),
  ('d7200000-0000-4000-8000-000000000005', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', 500, 'booking', 'Fee bill w0'),
  ('d7200000-0000-4000-8000-000000000006', 'd7100000-0000-4000-8000-00000000000a', 'd7100000-0000-4000-8000-00000000000b', 600, 'booking', 'Fee bill second club');
update public.platform_commissions pc
set created_at = (case
    when pc.transaction_id in ('d7200000-0000-4000-8000-000000000001', 'd7200000-0000-4000-8000-000000000002',
                               'd7200000-0000-4000-8000-000000000003', 'd7200000-0000-4000-8000-000000000006')
      then (select w1 from fx_weeks) + 2
    when pc.transaction_id = 'd7200000-0000-4000-8000-000000000005' then (select w0 from fx_weeks) + 3
    else (select this_week from fx_weeks) end + time '10:00') at time zone 'Asia/Manila'
where pc.transaction_id::text like 'd7200000-%' and pc.transaction_id <> 'd7200000-0000-4000-8000-000000000004';
update public.platform_commissions set created_at = now()
where transaction_id = 'd7200000-0000-4000-8000-000000000004';
select extensions.is(
  (select string_agg(commission_amount::text, ',' order by transaction_id) from public.platform_commissions
   where transaction_id::text like 'd7200000-%'),
  '15.00,15.00,0.00,15.00,15.00,15.00', 'online bookings carry the 15-peso fee and the desk rental none');

-- The Gensan admin opens Platform fee: one bill for w1 with the two online bookings.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000002', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.is(
  (select string_agg(week_start::text || ':' || amount::text || ':' || booking_count || ':' || status, ',')
   from public.admin_platform_fee_bills()),
  (select w1::text || ':30.00:2:unpaid' from fx_weeks),
  'a finished week becomes one bill of the online booking fees only (no desk rental, no older week, not this week)');
select extensions.is(
  (select extract(isodow from due_on)::int || ':' || (due_on - week_start) || ':' || (week_end - week_start)
   from public.admin_platform_fee_bills()),
  '6:12:6', 'the week runs Monday to Sunday and is due the Saturday after');
select extensions.is(
  (select is_overdue from public.admin_platform_fee_bills()), true, 'a bill past its Saturday shows as overdue');
select extensions.is(
  (select amount::text || ':' || booking_count || ':' || (week_start = (select this_week from fx_weeks))
   from public.admin_platform_fee_current_week()),
  '15.00:1:true', 'this week so far shows the running total, not a bill');
select extensions.is(
  (select count(*)::int from public.platform_fee_bills), 1, 'the Gensan admin sees only Gensan''s bill');
select extensions.is(
  (select string_agg(title, ' | ' order by title) from public.notifications
   where user_id = 'd7000000-0000-4000-8000-000000000002'),
  'Oops! Your platform fee is overdue | Your weekly platform fee is ready',
  'the admin is told in the app that the bill is ready, and that it is overdue');
select extensions.is(
  (select count(*)::int from public.admin_platform_fee_bills()), 1, 'opening the bills again makes no second bill');
select extensions.is(
  (select count(*)::int from public.notifications where user_id = 'd7000000-0000-4000-8000-000000000002'),
  2, 'and sends no second notice');
select extensions.is(
  (select string_agg(coalesce(pay_to_method, 'none') || ':' || coalesce(qr_image_url, 'none'), ',')
   from public.get_platform_fee_pay_to()),
  'none:none', 'the admin sees the empty pay-to placeholder');

-- Club isolation: staff, a plain account, and an admin of the wrong club are refused.
select extensions.throws_ok(
  $$select public.platform_set_fee_pay_to('GCash', 'Brinely', '0917', null, null)$$,
  '42501', 'Platform access required', 'a club admin cannot set Brinely''s pay-to details');
select set_config('request.headers', '{"x-club-id":"d7100000-0000-4000-8000-00000000000a"}', true);
select extensions.throws_ok(
  $$select * from public.admin_platform_fee_bills()$$,
  '42501', 'Only this club''s admins can see or pay its platform fee', 'the Gensan admin cannot open the second club''s bills');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  $$select * from public.admin_platform_fee_bills()$$,
  '42501', 'Only this club''s admins can see or pay its platform fee', 'staff cannot see the platform fee');
select extensions.is((select count(*)::int from public.platform_fee_bills), 0, 'staff read no bills');
select extensions.throws_ok(
  $$select * from public.get_platform_fee_pay_to()$$,
  '42501', 'Only this club''s admins can see or pay its platform fee', 'staff cannot read the pay-to details');
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000005', true);
select extensions.throws_ok(
  $$select * from public.admin_platform_fee_current_week()$$,
  '42501', 'Only this club''s admins can see or pay its platform fee', 'an account with no club role is refused');

-- The second club's admin sees only their own bill.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"d7100000-0000-4000-8000-00000000000a"}', true);
select extensions.is(
  (select string_agg(amount::text || ':' || booking_count, ',') from public.admin_platform_fee_bills()),
  '15.00:1', 'the second club''s admin sees their own bill');
reset role;
create temporary table fx_ids on commit drop as select id, club_id from public.platform_fee_bills;
grant select on fx_ids to authenticated;
set local role authenticated;
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, 'REF12345')$$,
    (select id from fx_ids where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  'P0002', 'Bill not found', 'the second club''s admin cannot pay another club''s bill');
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, 'REF12345')$$,
    (select id from fx_ids where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  '42501', 'Only this club''s admins can see or pay its platform fee', 'naming the other club in the header gives no access');

-- The superadmin sets Brinely's pay-to details (audited).
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{}', true);
select extensions.throws_ok(
  $$select public.platform_set_fee_pay_to('GCash', 'Brinely', '0917', 'http://example.invalid/qr.png', null)$$,
  '22023', 'The QR picture must be an https:// link', 'the QR must be an https link');
select public.platform_set_fee_pay_to(' GCash ', 'Brinely Inc.', '0917 000 0000', 'https://example.invalid/qr.png', 'Send the exact amount');
select extensions.is(
  (select pay_to_method || ':' || pay_to_name || ':' || qr_image_url from public.get_platform_fee_pay_to()),
  'GCash:Brinely Inc.:https://example.invalid/qr.png', 'the superadmin saves Brinely''s pay-to details');
reset role;
select extensions.is(
  (select count(*)::int from public.platform_audit_log where action = 'platform_fee.pay_to' and actor_id = 'd7000000-0000-4000-8000-000000000001'),
  1, 'saving the pay-to details is audited');
set local role authenticated;

-- The Gensan admin sends a payment reference.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000002', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
create temporary table fx_bill on commit drop as select id from public.admin_platform_fee_bills();
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, '!!')$$, (select id from fx_bill)),
  '22023', 'Enter the payment reference number (4 to 60 letters or numbers)', 'a bad reference is refused');
select extensions.lives_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, 'GC 1234 5678', 'Sent from the club GCash')$$, (select id from fx_bill)),
  'the admin sends the payment reference');
select extensions.is(
  (select status || ':' || payment_status || ':' || payment_reference from public.admin_platform_fee_bills()),
  'payment_sent:pending:GC 1234 5678', 'the bill shows Payment sent');
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, 'GC99999')$$, (select id from fx_bill)),
  '22023', 'A payment for this week is already waiting for Brinely to check it.', 'only one payment waits at a time');
select extensions.throws_ok(
  format($$select public.platform_decide_fee_payment(%L, true)$$,
    (select payment_id from public.admin_platform_fee_bills())),
  '42501', 'Platform access required', 'a club admin cannot approve their own payment');

-- The superadmin rejects it with a reason, then approves the next one.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{}', true);
select extensions.is(
  (select string_agg(club_name || ':' || status, ',' order by status) from public.platform_fee_bills()),
  'Rally Point Gensan:payment_sent,Fee Bill Second Club:unpaid', 'the superadmin sees every club''s bills');
select extensions.throws_ok(
  format($$select public.platform_decide_fee_payment(%L, false, ' ')$$,
    (select payment_id from public.platform_fee_bills('payment_sent'))),
  '22023', 'Give a reason of 3 to 300 characters', 'a rejection needs a reason');
select public.platform_decide_fee_payment((select payment_id from public.platform_fee_bills('payment_sent')), false, 'Reference not found in GCash');
select extensions.is(
  (select status || ':' || payment_status || ':' || payment_decision_reason from public.platform_fee_bills()
   where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  'unpaid:rejected:Reference not found in GCash', 'a rejected payment puts the bill back to Unpaid');

set local role postgres;
select extensions.is(
  (select count(*)::int from public.notifications
   where user_id = 'd7000000-0000-4000-8000-000000000002' and title = 'Oops! Platform fee payment not approved'
     and body like '%Reference not found in GCash%'),
  1, 'the admin is told why in the app');
select extensions.is(
  (select string_agg(kind, ',' order by created_at) from public.platform_fee_email_outbox
   where user_id = 'd7000000-0000-4000-8000-000000000002'),
  'bill_ready,overdue,payment_rejected', 'and an email is queued for each notice');
set local role authenticated;

select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000002', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select public.admin_submit_platform_fee_payment((select id from fx_bill), 'GC87654321');
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{}', true);
select public.platform_decide_fee_payment((select payment_id from public.platform_fee_bills('payment_sent')), true);
select extensions.is(
  (select status || ':' || is_closed || ':' || payment_status from public.platform_fee_bills()
   where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  'paid:true:approved', 'an approved payment makes the bill Paid and closes the week');
select extensions.throws_ok(
  format($$select public.platform_close_fee_week(%L, 'Closing twice')$$, (select id from fx_bill)),
  '22023', 'This week is already closed', 'a closed week cannot be closed again');

-- A closed week is locked for the club.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000002', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment(%L, 'GC11112222')$$, (select id from fx_bill)),
  '22023', 'This week is closed. Nothing more can be paid on it.', 'nothing can be paid on a closed week');
select extensions.is(
  (select count(*)::int from public.notifications
   where user_id = 'd7000000-0000-4000-8000-000000000002' and title = 'Platform fee paid'),
  1, 'the admin is told the fee is paid');

-- Reopening needs a reason, voids the approved payment and is audited.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{}', true);
select extensions.throws_ok(
  format($$select public.platform_reopen_fee_week(%L, '')$$, (select id from fx_bill)),
  '22023', 'Give a reason of 3 to 300 characters', 'reopening a week needs a reason');
select public.platform_reopen_fee_week((select id from fx_bill), 'Payment bounced');
select extensions.is(
  (select status || ':' || is_closed || ':' || payment_status from public.platform_fee_bills()
   where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  'unpaid:false:voided', 'a reopened week is Unpaid again and its payment is voided');

-- Closing an unpaid week: nothing more is owed.
select public.platform_close_fee_week(
  (select id from public.platform_fee_bills() where club_id = 'd7100000-0000-4000-8000-00000000000a'), 'Club closed for repairs');
select extensions.is(
  (select status || ':' || is_closed || ':' || close_reason || ':' || is_overdue from public.platform_fee_bills()
   where club_id = 'd7100000-0000-4000-8000-00000000000a'),
  'waived:true:Club closed for repairs:false', 'closing an unpaid week waives it, and it is no longer overdue');
reset role;
select extensions.is(
  (select string_agg(action, ',' order by created_at) from public.platform_audit_log where action like 'platform_fee.%'),
  'platform_fee.pay_to,platform_fee.payment_rejected,platform_fee.payment_approved,platform_fee.week_reopened,platform_fee.week_closed',
  'every superadmin decision goes into the platform audit log');
set local role authenticated;

-- The admin's own reminder: a day from Monday to Saturday and an hour.
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000002', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.throws_ok(
  $$select public.admin_set_platform_fee_reminder(7, 9, null)$$,
  '22023', 'Pick a day from Monday to Saturday (bills are due on Saturday)', 'a Sunday reminder is refused');
select public.admin_set_platform_fee_reminder(1, 0, 'Ask Ana for the GCash phone');
select extensions.is(
  (select weekday || ':' || hour || ':' || note from public.platform_fee_reminders),
  '1:0:Ask Ana for the GCash phone', 'the admin saves the reminder day, hour and note');
select count(*) from public.admin_platform_fee_bills();
select count(*) from public.admin_platform_fee_bills();
select extensions.is(
  (select count(*)::int from public.notifications
   where user_id = 'd7000000-0000-4000-8000-000000000002' and title = 'Reminder: pay your platform fee'
     and body like 'Ask Ana for the GCash phone%'),
  1, 'the reminder is sent once a week, at the chosen time, while a bill is unpaid');
select set_config('request.jwt.claim.sub', 'd7000000-0000-4000-8000-000000000004', true);
select set_config('request.headers', '{"x-club-id":"d7100000-0000-4000-8000-00000000000a"}', true);
select extensions.is((select count(*)::int from public.platform_fee_reminders), 0, 'admins read only their own club''s reminder');
select extensions.is(
  (select count(*)::int from public.notifications where title like '%platform fee%' or title like '%Platform fee%'),
  2, 'the second club''s admin got only their own bill notices');

-- The email queue: only the service role claims emails, each one once.
set local role service_role;
create temporary table fx_claim on commit drop as select * from public.platform_fee_claim_emails(100);
select extensions.ok(
  (select count(*) from fx_claim where email = 'pfee-2@fixture.invalid') >= 5
  and (select count(*) from fx_claim where email = 'pfee-4@fixture.invalid') = 2
  and (select count(*) from fx_claim where email not like 'pfee-%') = 0,
  'the email function gets each admin''s queued emails with their own address');
select extensions.is(
  (select count(*)::int from public.platform_fee_claim_emails(100)), 0, 'a claimed email is not handed out twice');
select public.platform_fee_mark_email(id, true) from fx_claim;
set local role postgres;
select extensions.is(
  (select count(*)::int from public.platform_fee_email_outbox where sent_at is null), 0, 'sent emails are marked sent');
select extensions.is(
  (select count(*)::int from public.platform_fee_email_outbox where user_id = 'd7000000-0000-4000-8000-000000000003'),
  0, 'staff get no platform fee emails');

select * from extensions.finish();
rollback;
