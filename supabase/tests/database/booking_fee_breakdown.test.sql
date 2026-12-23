begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(29);

-- Fixture:
--   user 71: platform superadmin
--   user 72: Gensan member (active membership, gets member_rate on Court A)
--   user 73: Gensan player (no membership, pays regular hourly_rate)
--   user 74: Gensan staff (Lagao venue)
insert into auth.users (id, email, raw_user_meta_data)
select ('b9000000-0000-4000-8000-0000000000' || n)::uuid, 'feebd-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Fee Breakdown User ' || n)
from generate_series(71, 74) n;

insert into public.platform_roles (user_id) values ('b9000000-0000-4000-8000-000000000071');
delete from public.members where user_id = 'b9000000-0000-4000-8000-000000000071';
update public.members set membership_type = null, expiry_date = null
where user_id = 'b9000000-0000-4000-8000-000000000073' and club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into public.club_staff_roles (club_id, user_id, role)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b9000000-0000-4000-8000-000000000074', 'staff');
insert into public.staff_venue_grants (club_id, user_id, venue_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b9000000-0000-4000-8000-000000000074', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac');

update public.club_accounts set status = 'active', commission_rate = 0, booking_fee = 15
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
update public.venues set open_hour = 6, close_hour = 22
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
update public.courts set status = 'available', hourly_rate = 500, member_rate = 400
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad';
update public.courts set status = 'available', hourly_rate = 500, member_rate = null
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae';

insert into public.clubs (id, slug, name, is_active) values
  ('b9100000-0000-4000-8000-000000000001', 'fee-bd-prov', 'Fee BD Provisioning', false),
  ('b9100000-0000-4000-8000-000000000002', 'fee-bd-susp', 'Fee BD Suspended', false);
update public.club_accounts set status = 'suspended', booking_fee = 45
where club_id = 'b9100000-0000-4000-8000-000000000002';

-- ---------------------------------------------------------------------------
-- 1-4: Schema, constraints, pause protections and definer security
-- ---------------------------------------------------------------------------
select extensions.ok(
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bookings' and column_name = 'service_fee'
      and data_type = 'numeric' and is_nullable = 'NO'
  )
  and exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'transactions' and column_name = 'service_fee'
      and data_type = 'numeric' and is_nullable = 'YES'
  )
  and (
    select count(*) from pg_constraint c
    where c.convalidated and (
      (c.conrelid = 'public.bookings'::regclass and c.conname = 'bookings_service_fee_check')
      or (c.conrelid = 'public.transactions'::regclass and c.conname = 'transactions_service_fee_check')
    )
  ) = 2,
  'bookings and transactions carry validated service_fee columns');

select extensions.ok(
  not exists (
    select 1 from unnest(array['public', 'anon', 'authenticated', 'service_role']) r(name)
    where has_table_privilege(r.name, 'public.bookings', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
       or has_any_column_privilege(r.name, 'public.bookings', 'INSERT, UPDATE')
  )
  and has_table_privilege('authenticated', 'public.bookings', 'SELECT'),
  'reservation-write pause stays intact on bookings including the new service_fee column');

select extensions.ok(
  has_function_privilege('anon', 'public.get_public_club_booking_fee(text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.get_public_club_booking_fee(text)', 'EXECUTE')
  and not has_function_privilege('public', 'public.get_public_club_booking_fee(text)', 'EXECUTE')
  and (
    select p.prosecdef and 'search_path=""' = any(coalesce(p.proconfig, '{}')) and pg_get_userbyid(p.proowner) = 'postgres'
    from pg_proc p where p.oid = 'public.get_public_club_booking_fee(text)'::regprocedure
  ),
  'get_public_club_booking_fee is public read-only with definer rights, postgres owner and empty search_path');

select extensions.ok(
  (
    select bool_and(p.prosecdef and 'search_path=""' = any(coalesce(p.proconfig, '{}')) and pg_get_userbyid(p.proowner) = 'postgres')
    from unnest(array[
      'public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)',
      'public.staff_confirm_booking_payment(uuid)',
      'private.record_platform_commission()'
    ]) f
    join pg_proc p on p.oid = to_regprocedure(f)::oid
  )
  and exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('private.record_platform_commission()')::oid
      and p.prosrc like '%exception when others then%'
  ),
  'checkout and commission trigger functions keep definer rights, empty search_path, postgres owner and fail-open handler');

-- ---------------------------------------------------------------------------
-- 5-9: Public booking fee lookup
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.headers', '', true);
select extensions.is(public.get_public_club_booking_fee('Rally-Point-Gensan'), 15.00,
  'visitors read the club''s flat booking fee case-insensitively');
select extensions.is(public.get_public_club_booking_fee(null), 15.00,
  'omitting slug falls back to the active request club');
select extensions.is(public.get_public_club_booking_fee('fee-bd-prov'), null::numeric,
  'provisioning clubs return null');
select extensions.is(public.get_public_club_booking_fee('no-such-club'), null::numeric,
  'unknown club slugs return null');
select set_config('request.headers', '{"x-club-id":"b9100000-0000-4000-8000-000000000002"}', true);
select extensions.is(public.get_public_club_booking_fee(null), null::numeric,
  'suspended club header fails closed with null');
select set_config('request.headers', '', true);

-- ---------------------------------------------------------------------------
-- 10-22: Additive 15-peso fee on online holds, snapshot preserved & superadmin visibility
-- ---------------------------------------------------------------------------
select set_config('test.day1', ((now() at time zone 'Asia/Manila')::date + 2)::text, true);
select set_config('test.day2', ((now() at time zone 'Asia/Manila')::date + 3)::text, true);

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000073', true);
select extensions.lives_ok(
  $$select set_config('test.fb1', (public.hold_court_booking(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.day1')::date, 9, 1)).id::text, true)$$,
  'player holds 1 hour at the 500-peso regular rate');
reset role;
select extensions.is(
  (select amount::text || ':' || service_fee::text from public.bookings
   where id = nullif(current_setting('test.fb1', true), '')::uuid),
  '515.00:15.00',
  '1-hour booking adds the 15.00 service fee on top (500 + 15 = 515.00)');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000073', true);
select extensions.lives_ok(
  $$select set_config('test.fb2', (public.hold_court_booking(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.day1')::date, 10, 2)).id::text, true)$$,
  'player holds 2 hours (replacing the earlier unpaid hold)');
reset role;
select extensions.is(
  (select amount::text || ':' || service_fee::text from public.bookings
   where id = nullif(current_setting('test.fb2', true), '')::uuid),
  '1015.00:15.00',
  '2-hour booking charges one flat 15.00 service fee on top (1000 + 15 = 1015.00)');

set local role authenticated;
select extensions.lives_ok(
  $$select public.submit_booking_payment(nullif(current_setting('test.fb2', true), '')::uuid, 'FEEBD123456')$$,
  'player submits GCash reference');

-- Superadmin changes the club fee after payment submission; confirmation must use the snapshotted 15.00.
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000071', true);
select extensions.lives_ok(
  $$select public.platform_set_booking_fee('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 30)$$,
  'superadmin raises the club''s booking fee to 30.00 mid-flight');
select extensions.is(public.get_public_club_booking_fee('rally-point-gensan'), 30.00,
  'public fee lookup immediately reflects the new 30.00 fee for new checkouts');

select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000074', true);
select extensions.lives_ok(
  $$select public.staff_confirm_booking_payment(nullif(current_setting('test.fb2', true), '')::uuid)$$,
  'staff confirms the payment that was quoted at 15.00');
reset role;
select extensions.is(
  (select t.amount::text || ':' || coalesce(t.service_fee::text, 'null')
   from public.transactions t where t.description like '%GCash ref FEEBD123456'),
  '1015.00:15.00',
  'recorded transaction captures the snapshotted 15.00 service_fee');
select extensions.is(
  (select pc.gross_amount::text || ':' || pc.booking_fee::text || ':' || pc.commission_amount::text || ':' || pc.club_net_amount::text
   from public.platform_commissions pc
   join public.transactions t on t.id = pc.transaction_id
   where t.description like '%GCash ref FEEBD123456'),
  '1015.00:15.00:15.00:1000.00',
  'commission ledger gives the club its full 1000.00 court price and credits the platform 15.00');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000071', true);
select extensions.is(
  (select l.gross_amount::text || ':' || l.commission_amount::text || ':' || l.club_net_amount::text
   from public.platform_commission_ledger('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 20) l
   where l.description like '%GCash ref FEEBD123456'),
  '1015.00:15.00:1000.00',
  'superadmin ledger shows the confirmed online booking with 15.00 platform fee and 1000.00 club payout');
select extensions.ok(
  exists (
    select 1 from public.platform_list_clubs() c
    where c.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      and c.gross_amount >= 1015.00
      and c.commission_amount >= 15.00
  ),
  'superadmin club list totals include the confirmed booking revenue and fee');
select extensions.ok(
  coalesce((public.platform_analytics(30) -> 'current' ->> 'commission')::numeric, 0) >= 15.00
  and coalesce((public.platform_analytics(30) -> 'current' ->> 'gross')::numeric, 0) >= 1015.00,
  'superadmin platform analytics include the confirmed booking commission revenue');
reset role;

-- ---------------------------------------------------------------------------
-- 23-26: Zero fee and custom fee with member rate
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000071', true);
select public.platform_set_booking_fee('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 0);
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000073', true);
select extensions.lives_ok(
  $$select set_config('test.fb3', (public.hold_court_booking(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.day1')::date, 13, 1)).id::text, true)$$,
  'player holds when club service fee is 0');
reset role;
select extensions.is(
  (select amount::text || ':' || service_fee::text from public.bookings
   where id = nullif(current_setting('test.fb3', true), '')::uuid),
  '500.00:0.00',
  'with 0 service fee, customer pays the exact court price');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000071', true);
select public.platform_set_booking_fee('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 25);
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000072', true);
select extensions.lives_ok(
  $$select set_config('test.fb4', (public.hold_court_booking(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', current_setting('test.day1')::date, 14, 2)).id::text, true)$$,
  'active member holds 2 hours at the 400-peso member rate with 25-peso service fee');
reset role;
select extensions.is(
  (select amount::text || ':' || service_fee::text from public.bookings
   where id = nullif(current_setting('test.fb4', true), '')::uuid),
  '825.00:25.00',
  'member pays 2 * 400 + 25 = 825.00');

-- ---------------------------------------------------------------------------
-- 27-29: Desk bookings and walk-in rentals stay at 0.00 platform fee
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'b9000000-0000-4000-8000-000000000074', true);
select extensions.lives_ok(
  $$select set_config('test.desk_fb', (public.create_unpaid_desk_booking(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae',
      (select m.id from public.members m
       where m.user_id = 'b9000000-0000-4000-8000-000000000073'
         and m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
      current_setting('test.day2')::date, 9, 1)).id::text, true)$$,
  'desk booking runs cleanly as migration owner');
select extensions.is(
  (select amount::text || ':' || service_fee::text from public.bookings
   where id = nullif(current_setting('test.desk_fb', true), '')::uuid),
  '500.00:0.00',
  'desk booking keeps service_fee = 0.00 and charges court rate only');

insert into public.transactions (id, club_id, venue_id, amount, type, description) values
  ('b9200000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 500, 'court_rental', 'Desk walk-in court rental');
select extensions.is(
  (select pc.gross_amount::text || ':' || pc.booking_fee::text || ':' || pc.commission_amount::text || ':' || pc.club_net_amount::text
   from public.platform_commissions pc
   where pc.transaction_id = 'b9200000-0000-4000-8000-000000000001'),
  '500.00:0.00:0.00:500.00',
  'desk walk-in rental charges 0.00 platform fee even when club online booking_fee is set');

select * from extensions.finish();
rollback;
