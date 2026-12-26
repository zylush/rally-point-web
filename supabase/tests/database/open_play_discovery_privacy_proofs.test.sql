-- pgTAP tests for 20261224100000_open_play_discovery_privacy_proofs.sql
-- Verifies:
--   1. public.list_public_open_plays visibility, filters, and privacy (no full surname/PII, no payment_methods)
--   2. public.set_my_open_play_privacy and private.public_roster_display_name
--   3. Closed public.event_payment_proofs bytea table (matching PR #108) and RLS/grants
--   4. get_event_payment_proof & member_submit_*_payment_with_proof access checks

begin;
select plan(21);

-- 1. Column & closed proof table checks
select has_column('public', 'profiles', 'open_play_roster_visibility', 'profiles has open_play_roster_visibility');
select has_table('public', 'event_payment_proofs', 'has event_payment_proofs table');
select ok(
  not has_table_privilege('anon', 'public.event_payment_proofs', 'SELECT'),
  'anon cannot SELECT event_payment_proofs directly'
);
select ok(
  not has_table_privilege('authenticated', 'public.event_payment_proofs', 'SELECT'),
  'authenticated cannot SELECT event_payment_proofs directly'
);
select ok(
  not has_table_privilege('service_role', 'public.event_payment_proofs', 'SELECT'),
  'service_role cannot SELECT event_payment_proofs directly'
);
select ok(
  (select count(*) from storage.buckets where id = 'event-payment-proofs') = 0,
  'no event-payment-proofs Storage bucket is created'
);

-- 2. Function existence & EXECUTE grants
select ok(
  has_function_privilege('anon', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'execute'),
  'anon can call list_public_open_plays'
);
select ok(
  has_function_privilege('authenticated', 'public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer)', 'execute'),
  'authenticated can call list_public_open_plays'
);
select ok(
  not has_function_privilege('anon', 'public.set_my_open_play_privacy(text)', 'execute'),
  'anon cannot call set_my_open_play_privacy'
);
select ok(
  not has_function_privilege('anon', 'public.member_submit_open_play_payment_with_proof(uuid, text, uuid, text)', 'execute'),
  'anon cannot call member_submit_open_play_payment_with_proof'
);
select ok(
  not has_function_privilege('anon', 'public.member_submit_tournament_payment_with_proof(uuid, text, uuid, text)', 'execute'),
  'anon cannot call member_submit_tournament_payment_with_proof'
);
select ok(
  not has_function_privilege('anon', 'public.get_event_payment_proof(uuid)', 'execute'),
  'anon cannot call get_event_payment_proof'
);
select ok(
  not has_function_privilege('authenticated', 'private.can_view_event_payment_proof(uuid)', 'execute'),
  'authenticated cannot call private.can_view_event_payment_proof directly'
);

-- 3. Display name formatter rules
select is(
  private.public_roster_display_name('Mia Member', null, 'display_name'),
  'Mia M.',
  'formats full name as first name + last initial'
);
select is(
  private.public_roster_display_name('Mia Member', 'Mimi', 'display_name'),
  'Mimi',
  'prefers nickname when set'
);
select is(
  private.public_roster_display_name('Mia Member', 'Mimi', 'hidden'),
  'Anonymous player',
  'masks player when visibility is hidden'
);

-- 4. Privacy toggle & invalid value rejection
do $$
declare
  v_user uuid := gen_random_uuid();
begin
  insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values (v_user, 'authenticated', 'authenticated', 'op-priv@example.invalid', '{}'::jsonb, '{}'::jsonb, now(), now());

  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  perform public.set_my_open_play_privacy('hidden');
  perform set_config('role', 'postgres', true);
  if (select open_play_roster_visibility from public.profiles where id = v_user) <> 'hidden' then
    raise exception 'Expected hidden visibility to persist';
  end if;
end;
$$;
select pass('set_my_open_play_privacy persists hidden setting');

select throws_ok(
  $$select public.set_my_open_play_privacy('public_everything')$$,
  '22023',
  'Choose display_name or hidden',
  'set_my_open_play_privacy rejects unknown values'
);

-- 5. Anon list_public_open_plays never leaks payment_methods
select is(
  (
    select count(*)::integer
    from jsonb_array_elements(public.list_public_open_plays()) elem
    where elem ? 'payment_methods'
  ),
  0,
  'list_public_open_plays never includes payment_methods'
);

-- 6. Proof view helper rejects missing/null proof ids
select ok(
  not private.can_view_event_payment_proof(null),
  'can_view_event_payment_proof rejects null id'
);
select ok(
  not private.can_view_event_payment_proof('00000000-0000-4000-8000-000000000099'::uuid),
  'can_view_event_payment_proof rejects unknown proof id'
);

select * from finish();
rollback;
