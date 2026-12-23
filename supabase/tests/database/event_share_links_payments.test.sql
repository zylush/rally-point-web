begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(28);

-- Fixtures:
--   user 1: Gensan active member (with standard membership, unexpired)
--   user 2: Gensan active player (no membership_type — non-member)
--   user 3: Out-of-club player (not yet in Gensan)
--   user 4: Gensan staff
--   user 5: Gensan admin
--   user 6: Foreign Club B admin
--   user 7: Platform superadmin
insert into auth.users (id, email, raw_user_meta_data)
select ('9a000000-0000-4000-8000-00000000000' || n)::uuid, 'eshare-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Share Test User ' || n)
from generate_series(1, 7) n;

insert into public.platform_roles (user_id) values ('9a000000-0000-4000-8000-000000000007');
delete from public.members where user_id in ('9a000000-0000-4000-8000-000000000003', '9a000000-0000-4000-8000-000000000007');

-- Make user 1 an active club member, user 2 a plain player (no membership plan)
update public.members
set membership_type = 'standard', status = 'active', expiry_date = current_date + 30
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '9a000000-0000-4000-8000-000000000001';

update public.members
set membership_type = null, status = 'active', expiry_date = null
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '9a000000-0000-4000-8000-000000000002';

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9a000000-0000-4000-8000-000000000004', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9a000000-0000-4000-8000-000000000005', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '9a000000-0000-4000-8000-000000000006', 'admin');

insert into public.staff_venue_grants (club_id, user_id, venue_id, is_active)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9a000000-0000-4000-8000-000000000004'::uuid, v.id, true
from public.venues v
where v.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and v.is_active
on conflict do nothing;

update public.club_accounts set status = 'active'
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

insert into public.club_payment_methods (id, club_id, label, account_name, account_number, is_active, position)
values ('9b000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'GCash', 'Rally Point Gensan', '09179998888', true, 1);

-- ---------------------------------------------------------------------------
-- 1-3: Closed RLS, covering FK indexes & SECURITY DEFINER properties
-- ---------------------------------------------------------------------------
select extensions.ok(
  (select relrowsecurity from pg_class where oid = 'public.open_play_registrations'::regclass)
  and not has_table_privilege('anon', 'public.open_play_registrations', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.open_play_registrations', 'SELECT, INSERT, UPDATE, DELETE'),
  '1. open_play_registrations has RLS enabled and zero direct API privileges');

select extensions.is(
  (select count(*)::int from pg_constraint c
   where c.conrelid = 'public.open_play_registrations'::regclass
     and c.contype = 'f'
     and not exists (
       select 1 from pg_index i
       where i.indrelid = c.conrelid and i.indisvalid and i.indpred is null
         and (string_to_array(i.indkey::text, ' ')::smallint[])[1:cardinality(c.conkey)] = c.conkey)),
  0, '2. every foreign key on open_play_registrations has a covering non-partial index');

select extensions.ok(
  not has_function_privilege('anon', 'public.member_join_open_play(uuid)', 'EXECUTE')
  and has_function_privilege('anon', 'public.get_public_open_play(text, uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.sweep_open_play_registrations(uuid)', 'EXECUTE'),
  '3. execute grants separate anon, authenticated, and private functions');

-- ---------------------------------------------------------------------------
-- 4-14: Open Play publish, name privacy, payment privacy, holds, waitlist offer & reject cascade
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000005', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

-- Create paid open play (cap=2, fee=200, platform_fee=20, offer_window=60 min, published=true)
select set_config('test.op_paid',
  public.club_manage_save_open_play(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, null, null,
    'Paid Share Open Play', now() + interval '2 days', now() + interval '2 days 2 hours',
    2, 200, 'all', 'Bring paddles', true, now() + interval '1 day', 'everyone', 20, 60
  ) ->> 'id', true);

-- Create unpublished draft
select set_config('test.op_draft',
  public.club_manage_save_open_play(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, null, null,
    'Draft Open Play', now() + interval '3 days', now() + interval '3 days 2 hours',
    8, 0, 'all', null, false, null, 'everyone', 0, 120
  ) ->> 'id', true);

-- Create members-only free session
select set_config('test.op_memonly',
  public.club_manage_save_open_play(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, null, null,
    'Members Only Free', now() + interval '4 days', now() + interval '4 days 2 hours',
    2, 0, 'all', null, true, null, 'members_only', 0, 120
  ) ->> 'id', true);

set local role anon;
select extensions.is(
  public.get_public_open_play('rally-point-gensan', current_setting('test.op_draft')::uuid),
  null, '4. unpublished open play draft is hidden from anon');

select extensions.ok(
  (public.get_public_open_play('rally-point-gensan', current_setting('test.op_paid')::uuid) -> 'payment_methods') = '[]'::jsonb,
  '5. anon visitor never receives club payment_methods on open play share link');

set local role authenticated;
-- User 3 (non-member out of club) blocked from members_only
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  $$select public.member_join_open_play(current_setting('test.op_memonly')::uuid)$$,
  '42501', null, '6. non-member cannot join members_only open play');

-- User 2 (player with no membership plan) blocked from members_only
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000002', true);
select extensions.throws_ok(
  $$select public.member_join_open_play(current_setting('test.op_memonly')::uuid)$$,
  '42501', null, '7. player without active membership cannot join members_only open play');

-- User 1 (active member) joins members_only free -> confirmed immediately
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select extensions.is(
  public.member_join_open_play(current_setting('test.op_memonly')::uuid) -> 'registration' ->> 'status',
  'confirmed', '8. free eligible open play confirms immediately');

-- Fill paid open play (cap=2) with User 1 & User 2 -> holding 15m, total fee = 220
select set_config('test.opr_1',
  public.member_join_open_play(current_setting('test.op_paid')::uuid) -> 'registration' ->> 'id', true);
select extensions.ok(
  (select (public.get_public_open_play('rally-point-gensan', current_setting('test.op_paid')::uuid) -> 'my_registration' ->> 'fee_amount')::numeric = 220
   and jsonb_array_length(public.get_public_open_play('rally-point-gensan', current_setting('test.op_paid')::uuid) -> 'payment_methods') = 1),
  '9. signed-in holder sees fee breakdown (200+20=220) and club payment_methods');

select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000002', true);
select set_config('test.opr_2',
  public.member_join_open_play(current_setting('test.op_paid')::uuid) -> 'registration' ->> 'id', true);

-- User 3 (out of club) joins full paid session (everyone) -> auto-joins as BR- player and waitlists #1 with fee 0
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select set_config('test.opr_3',
  public.member_join_open_play(current_setting('test.op_paid')::uuid) -> 'registration' ->> 'id', true);

set local role postgres;
select extensions.ok(
  (select status = 'waitlisted' and waitlist_position = 1 and fee_amount = 0
   from public.open_play_registrations where id = current_setting('test.opr_3')::uuid),
  '10. 3rd player on full cap=2 open play is waitlisted #1 with fee 0');

-- Open play public payload has ZERO player names
set local role anon;
select extensions.ok(
  (public.get_public_open_play('rally-point-gensan', current_setting('test.op_paid')::uuid)::text) not like '%Share Test User%',
  '11. public open play link never exposes player names');

-- Member list also has ZERO other players' names
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select extensions.ok(
  (public.list_member_open_plays(null)::text) not like '%Share Test User%',
  '12. list_member_open_plays never exposes other players names');

-- User 1 submits payment ref -> awaiting_confirmation; cannot self-leave while awaiting_confirmation
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select extensions.is(
  public.member_submit_open_play_payment(current_setting('test.opr_1')::uuid, 'GCASH-OP-101', '9b000000-0000-4000-8000-000000000001'::uuid) ->> 'status',
  'awaiting_confirmation', '13. open play payment reference moves holding -> awaiting_confirmation');

select extensions.throws_ok(
  $$select public.member_leave_open_play(current_setting('test.op_paid')::uuid)$$,
  '55000', null, '14. player cannot self-leave while payment is awaiting_confirmation');

-- Staff rejects User 1 payment -> User 3 (waitlist #1) automatically gets offered with 60-min window!
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000004', true);
select extensions.is(
  (public.staff_decide_open_play_registration(current_setting('test.opr_1')::uuid, 'reject', 'Reference not found')) ->> 'status',
  'rejected', '15. staff rejects open play payment with reason');

set local role postgres;
select extensions.ok(
  (select status = 'offered' and fee_amount = 220 and offer_expires_at is not null
   from public.open_play_registrations where id = current_setting('test.opr_3')::uuid),
  '16. rejected open play payment auto-offers freed place to FIFO waitlist #1');

-- User 2 hold expires -> swept cleanly
update public.open_play_registrations
set hold_expires_at = now() - interval '1 minute'
where id = current_setting('test.opr_2')::uuid;

set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select extensions.is(
  (public.member_claim_open_play_offer(current_setting('test.op_paid')::uuid) -> 'registration' ->> 'status'),
  'holding', '17. waitlisted player claims offer and enters 15-min holding step');

set local role postgres;
select extensions.is(
  (select status from public.open_play_registrations where id = current_setting('test.opr_2')::uuid),
  'expired', '18. lapsed 15-min open play hold expires on sweep');

-- Staff confirms User 3 payment -> records transaction with service_fee = 20
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select public.member_submit_open_play_payment(current_setting('test.opr_3')::uuid, 'GCASH-OP-303', '9b000000-0000-4000-8000-000000000001'::uuid);
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000004', true);
select extensions.is(
  (public.staff_decide_open_play_registration(current_setting('test.opr_3')::uuid, 'confirm', null)) ->> 'status',
  'confirmed', '19. staff confirms open play payment');

set local role postgres;
select extensions.ok(
  (select t.amount = 220 and t.service_fee = 20 and t.verification_status = 'unverified'
   from public.open_play_registrations r
   join public.transactions t on t.id = r.transaction_id
   where r.id = current_setting('test.opr_3')::uuid),
  '20. confirmed open play transaction records total 220 and platform service_fee 20');

-- ---------------------------------------------------------------------------
-- 21-26: Tournament share settings, capacity (pending counts), anon payment privacy, superadmin audit & waitlisted fee recomputation
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000007', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('test.tev',
  public.admin_create_tournament_event(
    'Share Tour Event', null, now() + interval '5 days', null,
    '[{"division_label":"Singles Cap 1","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2,"fee_mode":"per_player","entry_fee_php":300,"waitlist_enabled":true,"platform_fee_php":15,"waitlist_offer_minutes":90}]'::jsonb
  ) -> 'divisions' -> 0 ->> 'id', true);

select extensions.lives_ok(
  $$select public.admin_update_tournament_share_settings(current_setting('test.tev')::uuid, true, 'everyone', 25, 180)$$,
  '21. superadmin updates tournament share settings with explicit x-club-id');

set local role postgres;
select extensions.ok(
  exists (select 1 from public.platform_audit_log where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and action = 'tournament.share_settings_update'),
  '22. superadmin tournament share settings update is audited');

-- Fill cap=2 with two pending_payment holds; 3rd must waitlist (never exceed limit!)
set local role authenticated;
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select set_config('test.treg_1',
  public.member_register_for_tournament(current_setting('test.tev')::uuid, 'solo', null, null) -> 'registration' ->> 'id', true);
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000002', true);
select set_config('test.treg_2',
  public.member_register_for_tournament(current_setting('test.tev')::uuid, 'solo', null, null) -> 'registration' ->> 'id', true);
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select set_config('test.treg_3',
  public.member_register_for_tournament(current_setting('test.tev')::uuid, 'solo', null, null) -> 'registration' ->> 'id', true);

set local role postgres;
select extensions.is(
  (select status from public.club_tournament_registrations where id = current_setting('test.treg_3')::uuid),
  'waitlisted', '23. 3rd tournament player is waitlisted when 2 unpaid 15-min holds fill cap=2');

-- Anon gets zero payment_methods on tournament public link
set local role anon;
select extensions.is(
  (public.get_public_tournament('rally-point-gensan', current_setting('test.tev')::uuid) -> 'payment_methods')::text,
  '[]', '24. anon visitor never receives club payment_methods on tournament link');

-- Unconfirmed players are NOT in club_tournament_entries roster
set local role postgres;
select extensions.is(
  (select count(*)::int from public.club_tournament_entries where tournament_id = current_setting('test.tev')::uuid),
  0, '25. only confirmed players enter tournament roster (0 unconfirmed entries)');

-- Staff manually promoting waitlisted player on paid tournament recomputes full fee (300 + 25 = 325)
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select public.member_withdraw_tournament_registration(current_setting('test.treg_1')::uuid);

set local role postgres;
select extensions.ok(
  (select status = 'offered' and fee_amount = 325 and platform_fee_php = 25
   from public.club_tournament_registrations where id = current_setting('test.treg_3')::uuid),
  '26. withdrawing tournament holder auto-offers waitlisted player with recomputed fee 300+25=325');

-- 27. Venue-scoped staff denied on another venue's tournament; granted staff receives registrations in detail
set local role postgres;
insert into public.venues (id, club_id, slug, name, timezone, open_hour, close_hour, is_active)
values ('9c000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'other-branch', 'Other Branch', 'Asia/Manila', 6, 22, true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000005', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select set_config('test.tev_other_venue',
  public.admin_create_tournament_event(
    'Other Branch Event', '9c000000-0000-4000-8000-000000000002'::uuid, now() + interval '6 days', null,
    '[{"division_label":"Branch Singles","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":4,"fee_mode":"per_player","entry_fee_php":100,"waitlist_enabled":true,"platform_fee_php":0,"waitlist_offer_minutes":90}]'::jsonb
  ) -> 'divisions' -> 0 ->> 'id', true);

select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select set_config('test.treg_other_venue',
  public.member_register_for_tournament(current_setting('test.tev_other_venue')::uuid, 'solo', null, null) -> 'registration' ->> 'id', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000004', true);
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(current_setting('test.treg_other_venue')::uuid, 'reject', 'Wrong branch')$$,
  '42501', null, '27. venue-scoped staff cannot decide tournament payments for an unassigned venue');

-- 28. get_public_tournament_event hides draft divisions and returns null when all divisions are drafts
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000005', true);
select set_config('test.ev_mixed',
  public.admin_create_tournament_event(
    'Mixed Draft Event', null, now() + interval '7 days', null,
    '[{"division_label":"Published Div","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":true},{"division_label":"Draft Div","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":false}]'::jsonb
  ) -> 'event' ->> 'id', true);

select set_config('test.ev_all_draft',
  public.admin_create_tournament_event(
    'All Draft Event', null, now() + interval '8 days', null,
    '[{"division_label":"Hidden Div","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":false}]'::jsonb
  ) -> 'event' ->> 'id', true);

set local role anon;
select extensions.ok(
  jsonb_array_length(public.get_public_tournament_event('rally-point-gensan', current_setting('test.ev_mixed')::uuid) -> 'divisions') = 1
  and public.get_public_tournament_event('rally-point-gensan', current_setting('test.ev_all_draft')::uuid) is null,
  '28. get_public_tournament_event filters out draft divisions and hides all-draft events');

select * from extensions.finish();
rollback;
