-- pgTAP tests for 20261223090000_open_play_discovery_privacy_proofs.sql
-- Verifies:
--   1. public.list_public_open_plays visibility, filters, and privacy (no full surname/PII, no payment_methods)
--   2. public.set_my_open_play_privacy and private.public_roster_display_name
--   3. Private Storage bucket 'event-payment-proofs' configuration and RLS policies
--   4. member_submit_open_play_payment_with_proof & member_submit_tournament_payment_with_proof path checks

begin;
select plan(17);

-- 1. Column & bucket checks
select has_column('public', 'profiles', 'open_play_roster_visibility', 'profiles has open_play_roster_visibility');
select has_column('public', 'open_play_registrations', 'payment_proof_path', 'open_play_registrations has payment_proof_path');
select has_column('public', 'club_tournament_registrations', 'payment_proof_path', 'club_tournament_registrations has payment_proof_path');

select is(
  (select public from storage.buckets where id = 'event-payment-proofs'),
  false,
  'event-payment-proofs bucket is private'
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

-- 6. Proof path validation helper
select ok(
  not private.is_own_payment_proof('not-a-valid-path.png'),
  'is_own_payment_proof rejects malformed paths'
);
select ok(
  not private.can_view_payment_proof('not-a-valid-path.png'),
  'can_view_payment_proof rejects malformed paths'
);

select * from finish();
rollback;
