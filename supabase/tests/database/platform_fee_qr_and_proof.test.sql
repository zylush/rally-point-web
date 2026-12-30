begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.no_plan();

-- user 1 superadmin, 2 Gensan admin, 3 Gensan staff, 4 second club admin, 5 Gensan player
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select ('d8000000-0000-4000-8000-00000000000' || n)::uuid, 'pfqr-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Fee QR User ' || n), now()
from generate_series(1, 5) n;
insert into public.platform_roles (user_id) values ('d8000000-0000-4000-8000-000000000001');
delete from public.members where user_id = 'd8000000-0000-4000-8000-000000000001';
insert into public.clubs (id, slug, name, is_active) values
  ('d8100000-0000-4000-8000-00000000000a', 'fee-qr-second', 'Fee QR Second Club', true);
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd8000000-0000-4000-8000-000000000002', 'admin'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'd8000000-0000-4000-8000-000000000003', 'staff'),
  ('d8100000-0000-4000-8000-00000000000a', 'd8000000-0000-4000-8000-000000000004', 'admin');
insert into public.platform_fee_bills (id, club_id, week_start, amount, booking_count)
select ('d8200000-0000-4000-8000-00000000000' || v.n)::uuid, v.club::uuid,
       private.platform_fee_week_start(now()) - 7 * v.weeks, 45, 3
from (values (1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2), (2, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 3),
             (4, 'd8100000-0000-4000-8000-00000000000a', 2)) v(n, club, weeks);

create temporary table fx_pictures on commit drop as
select name, replace(encode(image, 'base64'), chr(10), '') as b64
from (values
  ('png', '\x89504e470d0a1a0a'::bytea || decode(repeat('01', 100), 'hex')),
  ('png2', '\x89504e470d0a1a0a'::bytea || decode(repeat('02', 100), 'hex')),
  ('jpeg', '\xffd8ffe000104a464946'::bytea),
  ('webp', '\x524946460000000057454250'::bytea),
  ('gif', '\x47494638396100000000'::bytea),
  ('riff', '\x524946460000000057415645'::bytea),
  ('svg', convert_to('<svg xmlns="http://www.w3.org/2000/svg"/>', 'UTF8')),
  ('proof_max', '\xffd8ff'::bytea || decode(repeat('00', 512000 - 3), 'hex')),
  ('proof_over', '\xffd8ff'::bytea || decode(repeat('00', 512001 - 3), 'hex')),
  ('qr_max', '\x89504e470d0a1a0a'::bytea || decode(repeat('00', 1048576 - 8), 'hex')),
  ('qr_over', '\x89504e470d0a1a0a'::bytea || decode(repeat('00', 1048577 - 8), 'hex'))
) v(name, image);
grant select on fx_pictures to anon, authenticated, service_role;

create function pg_temp.pic(p_name text) returns text language sql stable
as $$ select b64 from fx_pictures where name = p_name $$;
create function pg_temp.act_as(p_user integer, p_club text) returns void language sql volatile
as $$
  select set_config('request.jwt.claim.sub', 'd8000000-0000-4000-8000-00000000000' || p_user, true),
         set_config('request.headers', case p_club
           when 'gensan' then '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}'
           when 'second' then '{"x-club-id":"d8100000-0000-4000-8000-00000000000a"}'
           else '{}' end, true);
$$;

create function pg_temp.save_link() returns void language sql volatile
as $$ select public.platform_set_fee_pay_to('Sample', 'Old Name', '0000 1', 'https://example.invalid/qr.png', null) $$;
create function pg_temp.pay_to() returns text language sql stable
as $$ select coalesce(qr_image_url, 'no link') || ':' || pay_to_name || ':' || pay_to_account from public.get_platform_fee_pay_to() $$;

-- Structure and grants.
select extensions.ok(
  (select bool_and(c.relrowsecurity) from pg_class c
   where c.oid in ('public.platform_fee_qr_versions'::regclass, 'public.platform_fee_payment_proofs'::regclass)),
  'both picture tables have row security');
select extensions.is(
  (select count(*)::int from pg_policies where schemaname = 'public' and policyname = 'no_direct_api_access'
     and permissive = 'RESTRICTIVE' and tablename in ('platform_fee_qr_versions', 'platform_fee_payment_proofs')),
  2, 'both have an explicit deny policy');
select extensions.is_empty(
  $$select r, t from unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['public.platform_fee_qr_versions', 'public.platform_fee_payment_proofs']) t
    where has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       or has_any_column_privilege(r, t, 'SELECT, INSERT, UPDATE, REFERENCES')$$,
  'no API role, service_role included, has any grant on them');
select extensions.is_empty(
  $$select f from unnest(array['public.platform_fee_qr()', 'public.platform_set_fee_qr(text)',
      'public.admin_submit_platform_fee_payment(uuid, text, text)',
      'public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text)',
      'public.platform_set_fee_pay_to(text, text, text, text, text)',
      'public.platform_fee_proof_ids()', 'public.platform_fee_proof(uuid)']) f
    where not has_function_privilege('authenticated', f, 'EXECUTE')
       or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('service_role', f, 'EXECUTE')
       or has_function_privilege('public', f, 'EXECUTE')$$,
  'the functions run for signed-in users only');
select extensions.is_empty(
  $$select p.oid::regprocedure, r from pg_proc p, unnest(array['anon', 'authenticated', 'service_role']) r
    where p.pronamespace = 'private'::regnamespace
      and p.proname in ('platform_fee_picture', 'platform_fee_picture_type', 'platform_fee_picture_base64',
        'submit_platform_fee_payment', 'keep_platform_fee_qr_version', 'keep_platform_fee_payment_proof')
      and has_function_privilege(r, p.oid, 'EXECUTE')$$,
  'the helpers are private');
select extensions.is_empty(
  $$select k.conname from pg_constraint k
    where k.contype = 'f' and k.conrelid in ('public.platform_fee_qr_versions'::regclass, 'public.platform_fee_payment_proofs'::regclass)
      and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indpred is null and i.indkey[0] = k.conkey[1])$$,
  'every foreign key has an index');

-- Before a QR is set.
set local role authenticated;
select pg_temp.act_as(2, 'gensan');
select extensions.is_empty('select * from public.platform_fee_qr()', 'no row while no QR is set');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('png'))$$, '42501', 'Platform access required', 'a club admin cannot set the QR');
select extensions.throws_ok(
  'select public.platform_set_fee_qr(null)', '42501', 'Platform access required', 'or remove it');

-- The superadmin sets it; bad pictures change nothing.
select pg_temp.act_as(1, 'none');
select extensions.is(public.platform_set_fee_qr(null), null, 'removing a QR that is not there does nothing');

-- The older pasted link: setting or removing the QR clears it, a refused picture does not.
select extensions.throws_ok(
  $$select public.platform_set_fee_pay_to('Sample', 'Old Name', '0000 1', 'http://example.invalid/qr.png', null)$$,
  '22023', 'The QR picture must be an https:// link', 'before the first upload, a link is checked as before');
select pg_temp.save_link();
select extensions.is(pg_temp.pay_to(), 'https://example.invalid/qr.png:Old Name:0000 1', 'and saved as before');
select extensions.is(public.platform_set_fee_qr(null), null, 'removing the QR with only a link saved');
select extensions.is(pg_temp.pay_to(), 'no link:Old Name:0000 1', 'clears the link and keeps the account details');
select pg_temp.save_link();
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('gif'))$$, '22023', 'The QR picture must be a PNG, JPEG or WebP file', 'a refused picture');
select extensions.is(pg_temp.pay_to(), 'https://example.invalid/qr.png:Old Name:0000 1', 'leaves the link alone');
select extensions.isnt(public.platform_set_fee_qr(pg_temp.pic('png')), null, 'the superadmin sets the QR');
select extensions.is(pg_temp.pay_to(), 'no link:Old Name:0000 1', 'which clears the link too');
select extensions.results_eq(
  'select mime_type, image_base64 from public.platform_fee_qr()',
  $$values ('image/png'::text, pg_temp.pic('png'))$$, 'and reads back the same picture, as one line of base64');
select extensions.is(
  public.platform_set_fee_qr(pg_temp.pic('png')), (select id from public.platform_fee_qr()),
  'setting the same picture again keeps the current version');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('qr_over'))$$, '22023', 'The QR picture must be 1 MB or smaller', 'one byte over 1 MB is refused');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(repeat('!', 3000000))$$, '22023', 'The QR picture must be 1 MB or smaller', 'a huge text is refused before it is decoded');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('gif'))$$, '22023', 'The QR picture must be a PNG, JPEG or WebP file', 'a GIF is refused');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('svg'))$$, '22023', 'The QR picture must be a PNG, JPEG or WebP file', 'an SVG is refused');
select extensions.throws_ok(
  $$select public.platform_set_fee_qr(pg_temp.pic('riff'))$$, '22023', 'The QR picture must be a PNG, JPEG or WebP file', 'a RIFF file that is not WebP is refused');
select extensions.throws_ok(
  format('select public.platform_set_fee_qr(%L)', v.b64), '22023', 'This QR picture could not be read. Choose it again.', v.label || ' is refused')
from (values ('', 'an empty text'), ('data:image/png;base64,' || pg_temp.pic('png'), 'a data: link'), ('iVBORw0KGg=', 'a cut-off text'),
             ('====', 'padding alone'), ('iVBO' || chr(10) || 'Rw0', 'a line break'), ('iVBORw0KGgo*', 'a character outside base64')) v(b64, label);
select extensions.is((select image_base64 from public.platform_fee_qr()), pg_temp.pic('png'), 'the QR is unchanged after the refusals');
select extensions.lives_ok($$select public.platform_set_fee_qr(pg_temp.pic('qr_max'))$$, 'exactly 1 MB is accepted');
select public.platform_set_fee_qr(pg_temp.pic('webp'));
select extensions.is((select mime_type from public.platform_fee_qr()), 'image/webp', 'a WebP is recognised');
select extensions.is(public.platform_set_fee_qr(null), null, 'removing the QR returns null');
select extensions.is_empty('select * from public.platform_fee_qr()', 'and clubs see none');
select pg_temp.save_link();
select extensions.is(pg_temp.pay_to(), 'no link:Old Name:0000 1', 'an old tab cannot bring a link back, even after the QR was removed');
select public.platform_set_fee_qr(pg_temp.pic('png2'));

set local role postgres;
select extensions.is(
  (select count(*) || ':' || count(*) filter (where retired_at is null) || ':' || count(*) filter (where retired_by = 'd8000000-0000-4000-8000-000000000001')
   from public.platform_fee_qr_versions),
  '4:1:3', 'every version is kept, one is current, and the old ones say who replaced them');
select extensions.results_eq(
  $$select details ->> 'old_sha256', details ->> 'new_sha256', details ->> 'link_cleared' from public.platform_audit_log
    where action = 'platform_fee.qr' and actor_id = 'd8000000-0000-4000-8000-000000000001' order by created_at$$,
  $$with s as (select name, encode(sha256(decode(b64, 'base64')), 'hex') as h from fx_pictures)
    select (select h from s where name = v.old), (select h from s where name = v.new), v.cleared
    from (values (1, null, null, 'true'), (2, null, 'png', 'true'), (3, 'png', 'qr_max', 'false'), (4, 'qr_max', 'webp', 'false'),
                 (5, 'webp', null, 'false'), (6, null, 'png2', 'false')) v(n, old, new, cleared)
    order by v.n$$,
  'the audit log records the old and new fingerprint of every change, and when a link was cleared');
select extensions.throws_ok(
  $$update public.platform_fee_qr_versions set image = '\x00'$$, '55000', 'Platform fee QR versions are kept as they were set', 'a version cannot be changed');
select extensions.throws_ok(
  'delete from public.platform_fee_qr_versions', '55000', 'Platform fee QR versions are kept as they were set', 'or deleted');
select extensions.throws_ok(
  $$insert into public.platform_fee_qr_versions (image, mime_type) values ('\xffd8ff', 'image/jpeg')$$,
  '23505', null, 'there is never a second current QR');

-- Who sees the QR.
set local role authenticated;
select pg_temp.act_as(2, 'gensan');
select extensions.is((select image_base64 from public.platform_fee_qr()), pg_temp.pic('png2'), 'a club admin sees the QR');
select pg_temp.act_as(4, 'second');
select extensions.is((select image_base64 from public.platform_fee_qr()), pg_temp.pic('png2'), 'so does another club''s admin');

-- Pay-to details: the audit row has the old and new account; the uploaded QR stays.
select pg_temp.act_as(1, 'none');
select pg_temp.save_link();
select extensions.is(pg_temp.pay_to(), 'no link:Old Name:0000 1', 'a link is ignored while a QR is uploaded');
select extensions.lives_ok(
  $$select public.platform_set_fee_pay_to('Sample', 'Old Name', '0000 1', 'http://example.invalid/qr.png', null)$$, 'whatever it says');
select public.platform_set_fee_pay_to('Sample', 'New Name', '0000 2', null, 'Send the exact amount');
select extensions.is((select image_base64 from public.platform_fee_qr()), pg_temp.pic('png2'), 'saving account details keeps the uploaded QR');
select extensions.is(
  (select pay_to_name || ':' || pay_to_account || ':' || instructions from public.get_platform_fee_pay_to()),
  'New Name:0000 2:Send the exact amount', 'the pay-to details still save');
set local role postgres;
select extensions.is(
  (select details from public.platform_audit_log where action = 'platform_fee.pay_to' order by created_at desc limit 1),
  '{"method":"Sample","has_qr":true,"old_name":"Old Name","new_name":"New Name","old_account":"0000 1","new_account":"0000 2"}'::jsonb,
  'the audit row has the old and new account name and number');
set local role authenticated;

-- Sending a payment with a screenshot.
select pg_temp.act_as(2, 'gensan');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB 1234-5678', null, null)$$,
  '22023', 'Attach the screenshot of your payment', 'this function needs a screenshot');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB 1234-5678', null, pg_temp.pic('proof_over'))$$,
  '22023', 'The screenshot must be 500 KB or smaller', 'one byte over the limit is refused');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB 1234-5678', null, pg_temp.pic('gif'))$$,
  '22023', 'The screenshot must be a PNG, JPEG or WebP file', 'a wrong type is refused');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB 1234-5678', null, 'not base64')$$,
  '22023', 'This screenshot could not be read. Choose it again.', 'broken base64 is refused');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', '!!', null, pg_temp.pic('jpeg'))$$,
  '22023', 'Enter the payment reference number (4 to 60 letters or numbers)', 'the reference is still required');
select extensions.is(
  (select status || ':' || (select count(*) from public.platform_fee_payments) from public.platform_fee_bills
   where id = 'd8200000-0000-4000-8000-000000000001'),
  'unpaid:0', 'a refused payment leaves nothing behind');
select extensions.isnt(
  public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB 1234-5678', ' Sample note ', pg_temp.pic('jpeg')),
  null, 'the admin sends the payment with its screenshot');
select extensions.is(
  (select b.status || ':' || p.status || ':' || p.reference || ':' || p.note || ':' || p.amount
   from public.platform_fee_bills b join public.platform_fee_payments p on p.bill_id = b.id
   where b.id = 'd8200000-0000-4000-8000-000000000001'),
  'payment_sent:pending:AB 1234-5678:Sample note:45.00', 'the bill shows Payment sent');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000001', 'AB99999', null, pg_temp.pic('jpeg'))$$,
  '22023', 'A payment for this week is already waiting for Brinely to check it.', 'one payment waits at a time');

-- One live payment per reference, in any spelling, in any club, through either function.
select extensions.throws_ok(
  format($$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000002', %L)$$, v),
  '23505', 'This reference number was already used for another payment. Check it and try again.', 'the reference is refused as ' || v)
from unnest(array['AB 1234-5678', 'ab12345678', 'aB-1234 56-78']) v;
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000002', 'ab12345678', null, pg_temp.pic('jpeg'))$$,
  '23505', 'This reference number was already used for another payment. Check it and try again.', 'and with a screenshot');
select pg_temp.act_as(4, 'second');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000004', 'AB12345678', null)$$,
  '23505', 'This reference number was already used for another payment. Check it and try again.', 'and from another club, without naming it');
select extensions.is(
  (select status from public.platform_fee_bills where id = 'd8200000-0000-4000-8000-000000000004'), 'unpaid', 'the refused bill stays Unpaid');
select extensions.lives_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000004', 'CD12345678', null, pg_temp.pic('proof_max'))$$,
  'the second club pays with its own reference and a screenshot of exactly the largest size');

set local role postgres;
create temporary table fx_payments on commit drop as select id, bill_id, club_id from public.platform_fee_payments;
create function pg_temp.pay(p_bill integer) returns uuid language sql stable
as $$ select id from fx_payments where bill_id = ('d8200000-0000-4000-8000-00000000000' || p_bill)::uuid $$;
create temporary table fx_calls on commit drop as
select * from (values
  ('platform_fee_qr', 'select * from public.platform_fee_qr()'),
  ('platform_fee_proof_ids', 'select * from public.platform_fee_proof_ids()'),
  ('platform_fee_proof', 'select * from public.platform_fee_proof(pg_temp.pay(1))'),
  ('submit with proof', $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000002', 'EF12345678', null, pg_temp.pic('jpeg'))$$),
  ('submit', $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000002', 'EF12345678', null)$$)
) v(name, call);
grant select on fx_payments, fx_calls to anon, authenticated, service_role;
set local role authenticated;

-- Who sees which proof.
select pg_temp.act_as(2, 'gensan');
select extensions.results_eq('select payment_id from public.platform_fee_proof_ids()', 'select pg_temp.pay(1)', 'an admin lists only their own club''s proof');
select extensions.results_eq(
  'select mime_type, image_base64 from public.platform_fee_proof(pg_temp.pay(1))',
  $$values ('image/jpeg'::text, pg_temp.pic('jpeg'))$$, 'and opens it');
select extensions.is_empty('select * from public.platform_fee_proof(pg_temp.pay(4))', 'another club''s proof looks like no proof');
select extensions.is_empty('select * from public.platform_fee_proof(null)', 'and so does no payment');
select pg_temp.act_as(4, 'second');
select extensions.results_eq('select payment_id from public.platform_fee_proof_ids()', 'select pg_temp.pay(4)', 'the second club lists its own');
select extensions.is_empty('select * from public.platform_fee_proof(pg_temp.pay(1))', 'and cannot open the first club''s');
select pg_temp.act_as(1, 'none');
select extensions.is((select count(*)::int from public.platform_fee_proof_ids()), 2, 'the superadmin lists every club''s proof');
select extensions.is((select image_base64 from public.platform_fee_proof(pg_temp.pay(1))), pg_temp.pic('jpeg'), 'and opens any');
select extensions.ok(
  (select image_base64 = pg_temp.pic('proof_max') from public.platform_fee_proof(pg_temp.pay(4))), 'also the largest one, whole');

-- Everyone else is refused by each function: staff, a player, and an admin who names another club.
select pg_temp.act_as(3, 'gensan');
select extensions.throws_ok(call, '42501', 'Only this club''s admins can see or pay its platform fee', 'staff refused: ' || name) from fx_calls;
select extensions.throws_ok($$select public.platform_set_fee_qr(pg_temp.pic('png'))$$, '42501', 'Platform access required', 'staff cannot set the QR');
select pg_temp.act_as(5, 'gensan');
select extensions.throws_ok(call, '42501', 'Only this club''s admins can see or pay its platform fee', 'player refused: ' || name) from fx_calls;
select extensions.throws_ok($$select public.platform_set_fee_qr(pg_temp.pic('png'))$$, '42501', 'Platform access required', 'a player cannot set the QR');
select pg_temp.act_as(4, 'gensan');
select extensions.throws_ok(call, '42501', 'Only this club''s admins can see or pay its platform fee', 'forged club header refused: ' || name) from fx_calls;
select pg_temp.act_as(4, 'second');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000002', 'EF12345678', null, pg_temp.pic('jpeg'))$$,
  'P0002', 'Bill not found', 'another club''s bill cannot be paid');
select extensions.throws_ok('select 1 from public.platform_fee_payment_proofs', '42501', null, 'signed-in users cannot read the proof table');
select extensions.throws_ok('select 1 from public.platform_fee_qr_versions', '42501', null, 'or the QR table');

-- An inactive club's admin loses access, even to that club's own bill and proof.
set local role postgres;
update public.clubs set is_active = false where id = 'd8100000-0000-4000-8000-00000000000a';
set local role authenticated;
select extensions.throws_ok(v.call, '42501', 'Only this club''s admins can see or pay its platform fee', 'inactive club refused: ' || v.name)
from (values
  ('platform_fee_qr', 'select * from public.platform_fee_qr()'),
  ('platform_fee_proof_ids', 'select * from public.platform_fee_proof_ids()'),
  ('platform_fee_proof', 'select * from public.platform_fee_proof(pg_temp.pay(4))'),
  ('submit with proof', $$select public.admin_submit_platform_fee_payment_with_proof('d8200000-0000-4000-8000-000000000004', 'EF12345678', null, pg_temp.pic('jpeg'))$$),
  ('submit', $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000004', 'EF12345678', null)$$)
) v(name, call);
set local role postgres;
update public.clubs set is_active = true where id = 'd8100000-0000-4000-8000-00000000000a';

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select extensions.throws_ok(call, '42501', null, 'visitor refused: ' || name) from fx_calls;
select extensions.throws_ok($$select public.platform_set_fee_qr(null)$$, '42501', null, 'a visitor cannot remove the QR');
set local role service_role;
select extensions.throws_ok(call, '42501', null, 'service_role refused: ' || name) from fx_calls;
select extensions.throws_ok($$select public.platform_set_fee_qr(null)$$, '42501', null, 'service_role cannot remove the QR');
select extensions.throws_ok('select 1 from public.platform_fee_payment_proofs', '42501', null, 'service_role cannot read the proof table');
select extensions.throws_ok('select 1 from public.platform_fee_qr_versions', '42501', null, 'or the QR table');

-- A proof never changes, even for the database owner, and stays after the decision.
set local role postgres;
select extensions.throws_ok(
  $$update public.platform_fee_payment_proofs set image = '\xffd8ff00'$$, '55000', 'A sent proof of payment cannot be changed or deleted', 'a proof cannot be changed');
select extensions.throws_ok(
  'delete from public.platform_fee_payment_proofs', '55000', 'A sent proof of payment cannot be changed or deleted', 'or deleted');

-- Rejecting or reopening frees the reference; an approved payment keeps it.
set local role authenticated;
select pg_temp.act_as(1, 'none');
select public.platform_decide_fee_payment(pg_temp.pay(4), false, 'Sample rejection');
select extensions.is((select count(*)::int from public.platform_fee_proof(pg_temp.pay(4))), 1, 'a rejected payment keeps its proof');
select pg_temp.act_as(4, 'second');
select extensions.lives_ok(
  $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000004', 'CD12345678')$$,
  'a rejected reference can be sent again, by the old function with its default note');
select extensions.is((select count(*)::int from public.platform_fee_proof_ids()), 1, 'a payment without a screenshot is not listed');
select pg_temp.act_as(1, 'none');
select public.platform_decide_fee_payment(pg_temp.pay(1), true);
select pg_temp.act_as(2, 'gensan');
select extensions.throws_ok(
  $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000002', 'ab-1234-5678')$$,
  '23505', 'This reference number was already used for another payment. Check it and try again.', 'an approved reference stays used');
select pg_temp.act_as(1, 'none');
select public.platform_reopen_fee_week('d8200000-0000-4000-8000-000000000001', 'Sample reopening');
select pg_temp.act_as(2, 'gensan');
select extensions.lives_ok(
  $$select public.admin_submit_platform_fee_payment('d8200000-0000-4000-8000-000000000001', 'AB 1234 5678')$$,
  'after its week is reopened, the reference can be sent again');
select extensions.is(
  (select string_agg(status, ',' order by submitted_at) from public.platform_fee_payments where bill_id = 'd8200000-0000-4000-8000-000000000001'),
  'voided,pending', 'the old payment is voided and the new one waits');

set local role postgres;
select extensions.throws_ok(
  $$delete from public.clubs where id = 'd8100000-0000-4000-8000-00000000000a'$$,
  '23503', null, 'a club that was sent notices cannot be deleted');
delete from public.notifications where club_id = 'd8100000-0000-4000-8000-00000000000a';
select extensions.lives_ok(
  $$delete from public.clubs where id = 'd8100000-0000-4000-8000-00000000000a'$$, 'without them, its proof does not block the delete');
select extensions.results_eq(
  'select payment_id from public.platform_fee_payment_proofs', 'select pg_temp.pay(1)', 'its proof goes with it, and only its own');

select * from extensions.finish();
rollback;
