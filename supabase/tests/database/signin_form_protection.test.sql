begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(23);

select set_config('test.tomorrow', ((now() at time zone 'Asia/Manila')::date + 1)::text, true);

-- Structure and privileges.
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'private.form_rate_limit_events'::regclass),
  'row security is on for the form counters');
select extensions.ok(
  not exists (
    select 1 from (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where has_table_privilege(r.role, 'private.form_rate_limit_events', 'SELECT, INSERT, UPDATE, DELETE')),
  'no API role can read or write the form counters');
select extensions.ok(
  has_function_privilege('anon', 'public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer)', 'EXECUTE')
  and has_function_privilege('anon', 'public.request_owner_call(text, text, text, integer, text, text, date, text, text)', 'EXECUTE'),
  'visitors can use the old and the checked request functions');
select extensions.ok(
  not exists (
    select 1 from (values ('anon'), ('authenticated')) r(role),
      unnest(array['private.owner_call_submit(text, text, text, integer, text, text, date, text, text, text, integer)',
                   'private.form_rate_limit_hit(text, text, integer, interval, timestamptz)',
                   'private.request_client_ip()']) f
    where has_function_privilege(r.role, f, 'EXECUTE')),
  'API roles cannot call the private helpers directly');
select extensions.ok(
  (select bool_and(prosecdef and 'search_path=""' = any(proconfig)) from pg_proc
   where oid in ('public.request_owner_call(text, text, text, integer, text, text, date, text, text)'::regprocedure,
                 'public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer)'::regprocedure,
                 'private.owner_call_submit(text, text, text, integer, text, text, date, text, text, text, integer)'::regprocedure)),
  'the request functions run as definer with a fixed, empty search path');
select extensions.ok(
  not has_table_privilege('anon', 'public.owner_call_requests', 'SELECT')
  and not has_table_privilege('authenticated', 'public.owner_call_requests', 'INSERT'),
  'owner call requests still have no direct API access');

-- Visitor address from the gateway headers.
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1"}', true);
select extensions.is(private.request_client_ip(), '203.0.113.7', 'cf-connecting-ip is preferred');
select set_config('request.headers', '{"x-forwarded-for": "198.51.100.1, 10.0.0.1"}', true);
select extensions.is(private.request_client_ip(), '198.51.100.1', 'otherwise the first x-forwarded-for entry');
select set_config('request.headers', 'not json', true);
select extensions.is(private.request_client_ip(), null, 'unreadable headers give no address');
select set_config('request.headers', '', true);
select extensions.is(private.request_client_ip(), null, 'no headers give no address');

-- Bot checks on the checked function.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select extensions.ok(
  public.request_owner_call_checked('Bot One', 'Bot Club', 'Davao City', 2, '0920 555 0001', null,
    current_setting('test.tomorrow')::date, 'morning', null, 'http://spam.example', 20000) is not null,
  'a filled honeypot gets an id back');
set local role postgres;
select extensions.is((select count(*)::int from public.owner_call_requests where phone = '0920 555 0001'), 0,
  'but nothing is saved for a filled honeypot');
set local role anon;
select extensions.throws_ok(
  $$select public.request_owner_call_checked('Fast Person', 'Fast Club', 'Davao City', 2, '0920 555 0002', null,
    current_setting('test.tomorrow')::date, 'morning', null, '', 900)$$,
  '22023', 'That was sent very quickly. Please check your details and send it again.',
  'a form sent in under 3 seconds is refused');
select extensions.lives_ok(
  $$select public.request_owner_call_checked('Real Owner', 'Real Club', 'Davao City', 2, '0920 555 0003', null,
    current_setting('test.tomorrow')::date, 'morning', null, '', 15000)$$,
  'a normal request through the checked function is saved');
select extensions.throws_ok(
  $$select public.request_owner_call_checked('X', 'Fast Club', 'Davao City', 2, '0920 555 0004', null,
    current_setting('test.tomorrow')::date, 'morning', null, '', 900)$$,
  '22023', 'Enter your name (2 to 80 characters)',
  'field problems are reported before the bot checks');

-- Per visitor: 5 an hour from one address, while another address is unaffected.
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.10"}', true);
select public.request_owner_call_checked('Visitor A', 'Club A', 'Davao City', 2, '0921 555 00' || lpad(n::text, 2, '0'), null,
  current_setting('test.tomorrow')::date, 'morning', null, '', 15000)
from generate_series(1, 5) n;
select extensions.throws_ok(
  $$select public.request_owner_call('Visitor A', 'Club A', 'Davao City', 2, '0921 555 0099', null,
    current_setting('test.tomorrow')::date, 'morning', null)$$,
  '54000', 'Too many requests were sent from your connection. Please try again later, or message us instead.',
  'a sixth request in an hour from the same address is refused, also through the old function');
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.11"}', true);
select extensions.lives_ok(
  $$select public.request_owner_call('Other Owner', 'Other Club', 'Davao City', 2, '0922 555 0001', null,
    current_setting('test.tomorrow')::date, 'morning', null)$$,
  'one visitor using up their limit does not block another visitor');

-- Per visitor: 10 a day.
set local role postgres;
insert into private.form_rate_limit_events (form, subject_hash, attempted_at)
select 'owner_call', private.auth_rate_limit_hash('owner-call-ip-day', '203.0.113.20'), now() - interval '3 hours'
from generate_series(1, 10);
set local role anon;
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.20"}', true);
select extensions.throws_ok(
  $$select public.request_owner_call('Daily Owner', 'Daily Club', 'Davao City', 2, '0923 555 0001', null,
    current_setting('test.tomorrow')::date, 'morning', null)$$,
  '54000', 'Too many requests were sent from your connection. Please try again later, or message us instead.',
  'an eleventh request in a day from the same address is refused');

-- Only hashes are kept.
set local role postgres;
select extensions.is(
  (select count(*)::int from private.form_rate_limit_events where subject_hash like '%203.0.113%'), 0,
  'no address is stored in plain text');
select extensions.ok(
  (select count(*) from private.form_rate_limit_events) >= 6,
  'visitor attempts are counted');

-- Old rows are cleaned up.
insert into private.form_rate_limit_events (form, subject_hash, attempted_at)
values ('owner_call', repeat('a', 64), now() - interval '3 days');
set local role anon;
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.30"}', true);
select public.request_owner_call('Clean Owner', 'Clean Club', 'Davao City', 2, '0924 555 0001', null,
  current_setting('test.tomorrow')::date, 'morning', null);
set local role postgres;
select extensions.is(
  (select count(*)::int from private.form_rate_limit_events where subject_hash = repeat('a', 64)), 0,
  'counter rows older than 2 days are deleted');

-- Without an address, the per-visitor check is skipped.
set local role anon;
select set_config('request.headers', '', true);
select public.request_owner_call('No Ip', 'No Ip Club', 'Davao City', 2, '0925 555 00' || lpad(n::text, 2, '0'), null,
  current_setting('test.tomorrow')::date, 'morning', null)
from generate_series(1, 6) n;
select extensions.lives_ok(
  $$select public.request_owner_call('No Ip', 'No Ip Club', 'Davao City', 2, '0925 555 0099', null,
    current_setting('test.tomorrow')::date, 'morning', null)$$,
  'requests without a visitor address are not limited per visitor');

-- Last-resort ceiling: 300 an hour from everyone.
set local role postgres;
insert into public.owner_call_requests (full_name, club_name, city, court_count, phone, preferred_date, preferred_time)
select 'Ceiling ' || n, 'Ceiling Club ' || n, 'Davao City', 2, '0926 ' || lpad(n::text, 7, '0'),
       current_setting('test.tomorrow')::date, 'morning'
from generate_series(1, 300 - (select count(*)::int from public.owner_call_requests where created_at > now() - interval '1 hour')) n;
set local role anon;
select set_config('request.headers', '{"cf-connecting-ip": "203.0.113.40"}', true);
select extensions.throws_ok(
  $$select public.request_owner_call('Late Owner', 'Late Club', 'Davao City', 2, '0927 555 0001', null,
    current_setting('test.tomorrow')::date, 'morning', null)$$,
  '54000', 'We are getting many requests right now. Please try again in an hour.',
  'more than 300 requests in an hour from everyone are refused');

select * from extensions.finish();
rollback;
