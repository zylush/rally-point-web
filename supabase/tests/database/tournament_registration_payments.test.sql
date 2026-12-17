begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(32);

-- Fixtures:
--   user 1: Gensan signed-in member
--   user 2: Gensan signed-in member (partner)
--   user 3: Out-of-club signed-in player (not initially in Gensan)
--   user 4: Gensan staff
--   user 5: Gensan admin
--   user 6: Foreign Club B admin
--   user 7: Platform superadmin
insert into auth.users (id, email, raw_user_meta_data)
select ('6b000000-0000-4000-8000-00000000000' || n)::uuid, 'treg-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Reg Test User ' || n)
from generate_series(1, 7) n;

insert into public.platform_roles (user_id) values ('6b000000-0000-4000-8000-000000000007');
delete from public.members where user_id in ('6b000000-0000-4000-8000-000000000003', '6b000000-0000-4000-8000-000000000007');

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6b000000-0000-4000-8000-000000000004', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6b000000-0000-4000-8000-000000000005', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '6b000000-0000-4000-8000-000000000006', 'admin');

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.club_payment_methods (id, club_id, label, account_name, account_number, is_active, position)
values ('6c000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'GCash', 'Rally Point Gensan', '09171234567', true, 1);

select set_config('test.m1_code', (
  select member_code from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '6b000000-0000-4000-8000-000000000001'
  limit 1
), true);

select set_config('test.m2_code', (
  select member_code from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '6b000000-0000-4000-8000-000000000002'
  limit 1
), true);

-- ---------------------------------------------------------------------------
-- 1-5: Schema, closed RLS, covering FK indexes & SECURITY DEFINER grants
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'public.club_tournament_registrations'::regclass)
  and not has_table_privilege('anon', 'public.club_tournament_registrations', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.club_tournament_registrations', 'SELECT, INSERT, UPDATE, DELETE'),
  '1. club_tournament_registrations has RLS enabled and zero direct API privileges');

select extensions.is(
  (select count(*)::int from pg_policies
   where schemaname = 'public'
     and tablename = 'club_tournament_registrations'
     and policyname = 'no_direct_api_access' and permissive = 'RESTRICTIVE' and qual = 'false'),
  1, '2. club_tournament_registrations has restrictive deny-all API policy');

select extensions.is(
  (select count(*)::int from pg_constraint c
   where c.conrelid = 'public.club_tournament_registrations'::regclass
     and c.contype = 'f'
     and not exists (
       select 1 from pg_index i
       where i.indrelid = c.conrelid and i.indisvalid and i.indpred is null
         and (string_to_array(i.indkey::text, ' ')::smallint[])[1:cardinality(c.conkey)] = c.conkey)),
  0, '3. every foreign key on club_tournament_registrations has a covering non-partial index');

select extensions.ok(
  (select bool_and(p.prosecdef and 'search_path=""' = any(p.proconfig) and pg_get_userbyid(p.proowner) = 'postgres')
   from unnest(array[
     'private.require_tournament_staff_or_admin()',
     'private.ensure_club_player_member(uuid, uuid)',
     'private.materialize_confirmed_registration(uuid)',
     'private.dematerialize_registration(public.club_tournament_registrations)',
     'public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean)',
     'public.member_register_for_tournament(uuid, text, text, text)',
     'public.member_join_tournament_invite(text)',
     'public.member_submit_tournament_payment(uuid, text, uuid)',
     'public.member_withdraw_tournament_registration(uuid)',
     'public.member_get_my_tournament_registrations()',
     'public.staff_list_tournament_registrations(uuid)',
     'public.staff_decide_tournament_registration(uuid, text, text)',
     'public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text)'
   ]) f
   join pg_proc p on p.oid = to_regprocedure(f)::oid),
  '4. all Phase 2 functions are SECURITY DEFINER with empty search_path and postgres owner');

select extensions.ok(
  not has_function_privilege('anon', 'public.member_register_for_tournament(uuid, text, text, text)', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.member_register_for_tournament(uuid, text, text, text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.ensure_club_player_member(uuid, uuid)', 'EXECUTE'),
  '5. execute grants separate anon, authenticated, and private functions');

-- ---------------------------------------------------------------------------
-- 6-8: Event creation with Phase 2 division config & settings auth checks
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000005', true);

select extensions.lives_ok(
  $$select set_config('test.ev',
    public.admin_create_tournament_event(
      'Gensan Reg Open',
      null,
      timestamptz '2026-12-28 08:00+08',
      'Public signups open',
      '[
        {"division_label":"Free Singles","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2,"fee_mode":"free","entry_fee_php":0,"waitlist_enabled":true},
        {"division_label":"Paid Doubles","format":"single_elimination","team_size":2,"team_mode":"fixed","registration_open":true,"max_entries":4,"fee_mode":"per_team","entry_fee_php":600,"waitlist_enabled":true,"allow_free_agents":true},
        {"division_label":"Free Agents Doubles","format":"single_elimination","team_size":2,"team_mode":"fixed","registration_open":true,"max_entries":4,"fee_mode":"per_player","entry_fee_php":250,"waitlist_enabled":true,"allow_free_agents":true}
      ]'::jsonb
    ) -> 'event' ->> 'id', true)$$,
  '6. admin creates multi-division event with registration & fee settings');

select set_config('test.div_sng', (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 0 ->> 'id'), true);
select set_config('test.div_dbl', (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 1 ->> 'id'), true);
select set_config('test.div_fa',  (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 2 ->> 'id'), true);

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  $$select public.admin_update_tournament_registration_settings(current_setting('test.div_sng')::uuid, false, null, null, 4, 0, 'free', true, true)$$,
  '42501', null, '7. non-admin cannot change division registration settings');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000006', true);
select extensions.throws_ok(
  $$select public.admin_update_tournament_registration_settings(current_setting('test.div_sng')::uuid, false, null, null, 4, 0, 'free', true, true)$$,
  '42501', null, '8. foreign club admin cannot change Gensan registration settings');

-- ---------------------------------------------------------------------------
-- 9-15: Superadmin block, auto-join, capacity cap & waitlist promotion
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000007', true);
select extensions.throws_ok(
  $$select public.member_register_for_tournament(current_setting('test.div_sng')::uuid, 'solo', null, null)$$,
  '42501', null, '9. platform superadmin cannot self-register for club tournaments');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000003', true);
select extensions.lives_ok(
  $$select set_config('test.reg_u3',
    public.member_register_for_tournament(current_setting('test.div_sng')::uuid, 'solo', null, null) -> 'registration' ->> 'id',
    true)$$,
  '10. out-of-club signed-in player self-registers and auto-joins club');

select extensions.is(
  (select m.membership_type is null and m.member_code like 'BR-%'
   from public.members m
   where m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and m.user_id = '6b000000-0000-4000-8000-000000000003'),
  true, '11. auto-joined player receives BR- code and null membership_type');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000001', true);
select extensions.is(
  public.member_register_for_tournament(current_setting('test.div_sng')::uuid, 'solo', null, null) -> 'registration' ->> 'status',
  'confirmed', '12. 2nd free singles player auto-confirms up to max_entries = 2');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000002', true);
select set_config('test.reg_u2_wl',
  public.member_register_for_tournament(current_setting('test.div_sng')::uuid, 'solo', null, null) -> 'registration' ->> 'id',
  true);
select extensions.is(
  (select status || ':' || waitlist_position from public.club_tournament_registrations where id = current_setting('test.reg_u2_wl')::uuid),
  'waitlisted:1', '13. 3rd player is waitlisted at position 1 when cap reached');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000003', true);
select extensions.is(
  public.member_withdraw_tournament_registration(current_setting('test.reg_u3')::uuid) ->> 'status',
  'cancelled', '14. withdrawing confirmed registration cancels and frees spot');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000004', true);
select extensions.is(
  public.staff_decide_tournament_registration(current_setting('test.reg_u2_wl')::uuid, 'promote', null) -> 'registration' ->> 'status',
  'confirmed', '15. staff promotes waitlisted free registration straight to confirmed');

-- ---------------------------------------------------------------------------
-- 16-24: Paid doubles invite code, GCash payment ref, zero-fee tx & fixed team
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000001', true);
select set_config('test.inv_reg',
  public.member_register_for_tournament(current_setting('test.div_dbl')::uuid, 'create_invite', null, 'Power Pair') -> 'registration' ->> 'id',
  true);
select set_config('test.inv_code',
  (select invite_code from public.club_tournament_registrations where id = current_setting('test.inv_reg')::uuid),
  true);

select extensions.ok(
  (select status = 'pending_partner' and invite_code like 'TM-%' from public.club_tournament_registrations where id = current_setting('test.inv_reg')::uuid),
  '16. create_invite registration stays pending_partner with TM- code');

select extensions.throws_ok(
  $$select public.member_join_tournament_invite(current_setting('test.inv_code'))$$,
  '22023', null, '17. captain cannot join their own team invite code');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000002', true);
select extensions.is(
  public.member_join_tournament_invite(current_setting('test.inv_code')) -> 'registration' ->> 'status',
  'pending_payment', '18. partner joining paid division moves registration to pending_payment');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  $$select public.member_submit_tournament_payment(current_setting('test.inv_reg')::uuid, 'GCASH-99999', '6c000000-0000-4000-8000-000000000001'::uuid)$$,
  '42501', null, '19. unrelated user cannot submit payment reference for another team');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000002', true);
select extensions.is(
  public.member_submit_tournament_payment(current_setting('test.inv_reg')::uuid, 'GCASH-88123', '6c000000-0000-4000-8000-000000000001'::uuid) ->> 'status',
  'awaiting_confirmation', '20. partner submits GCash reference -> awaiting_confirmation');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000004', true);
select extensions.is(
  public.staff_decide_tournament_registration(current_setting('test.inv_reg')::uuid, 'confirm', null) -> 'registration' ->> 'status',
  'confirmed', '21. club staff confirms paid registration');

select extensions.ok(
  (select t.amount = 600 and t.service_fee = 0 and t.type = 'other'::public.tx_type and t.verification_status = 'unverified'
   from public.club_tournament_registrations r
   join public.transactions t on t.id = r.transaction_id
   where r.id = current_setting('test.inv_reg')::uuid),
  '22. confirmed entry fee logs PHP 0 platform service_fee and unverified transaction');

select extensions.ok(
  (select count(*) = 1 and min(name) = 'Power Pair'
   from public.club_tournament_teams
   where tournament_id = current_setting('test.div_dbl')::uuid),
  '23. confirmed doubles team materializes fixed team in club_tournament_teams');

select extensions.is(
  (public.get_public_tournament('rally-point-gensan', current_setting('test.div_dbl')::uuid) ->> 'registrations'),
  '[]', '24. public tournament payload never leaks other registrations');

-- ---------------------------------------------------------------------------
-- 25-32: Partner BR-code lookup, Free Agent pairing, my-registrations & cross-club staff guard
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000001', true);
select set_config('test.reg_fa1',
  public.member_register_for_tournament(current_setting('test.div_fa')::uuid, 'free_agent', null, null) -> 'registration' ->> 'id',
  true);
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000002', true);
select set_config('test.reg_fa2',
  public.member_register_for_tournament(current_setting('test.div_fa')::uuid, 'free_agent', null, null) -> 'registration' ->> 'id',
  true);

select extensions.is(
  jsonb_array_length(public.member_get_my_tournament_registrations()),
  3, '25. member_get_my_tournament_registrations returns active & confirmed division registrations');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000004', true);
select extensions.is(
  (public.staff_pair_tournament_free_agents(current_setting('test.div_fa')::uuid, current_setting('test.reg_fa1')::uuid, current_setting('test.reg_fa2')::uuid, 'Paired Duo') -> 'registration' ->> 'fee_amount')::numeric,
  500::numeric, '26. staff pairs two free agents with per_player fee x 2 = 500');

select extensions.is(
  (select status from public.club_tournament_registrations where id = current_setting('test.reg_fa2')::uuid),
  'cancelled', '27. paired 2nd free-agent row is cleanly cancelled after merge');

-- Partner code lookup on Paid Doubles division using User 3 + newly joined member? Use User 3 -> wait User 3 needs partner not yet registered in test.div_dbl: reset partner code via withdraw inv_reg? Let's test partner_code on div_sng? Re-open div_dbl with User 3 + new User? Let's test partner_code error for unknown code + valid pair in a fresh division!
select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000005', true);
select set_config('test.div_code',
  (public.admin_add_event_division(
    current_setting('test.ev')::uuid,
    'Code Lookup Doubles',
    'single_elimination',
    2,
    'fixed',
    'single_game',
    true
  ) -> 'tournament' ->> 'id'),
  true);
select extensions.lives_ok(
  $$select public.admin_update_tournament_registration_settings(current_setting('test.div_code')::uuid, true, null, null, 8, 0, 'free', true, true)$$,
  '28. admin opens registration on newly added division');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000001', true);
select extensions.throws_ok(
  $$select public.member_register_for_tournament(current_setting('test.div_code')::uuid, 'partner_code', 'BR-NOTFOUND', null)$$,
  'P0002', null, '29. unknown partner member code raises error');

select extensions.is(
  public.member_register_for_tournament(current_setting('test.div_code')::uuid, 'partner_code', current_setting('test.m2_code'), 'Code Pair') -> 'registration' ->> 'status',
  'confirmed', '30. valid BR- partner code registers and confirms doubles team');

select set_config('request.jwt.claim.sub', '6b000000-0000-4000-8000-000000000006', true);
select extensions.throws_ok(
  $$select public.staff_list_tournament_registrations(current_setting('test.div_dbl')::uuid)$$,
  '42501', null, '31. foreign club staff/admin cannot list Gensan tournament registrations');

select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(current_setting('test.reg_fa1')::uuid, 'reject', 'Foreign')$$,
  '42501', null, '32. foreign club staff/admin cannot decide Gensan registration');

select * from finish();
rollback;
