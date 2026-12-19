begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.plan(16);

-- Fixtures:
--   user 1, 2: Gensan members; user 3: Gensan member who is not invited
--   user 4: Gensan staff (also a member); user 5: Gensan admin; user 7: platform superadmin
insert into auth.users (id, email, raw_user_meta_data)
select ('6f000000-0000-4000-8000-00000000000' || n)::uuid, 'tfix-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Fix Test User ' || n)
from generate_series(1, 7) n;

insert into public.platform_roles (user_id) values ('6f000000-0000-4000-8000-000000000007');
delete from public.members where user_id = '6f000000-0000-4000-8000-000000000007';

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6f000000-0000-4000-8000-000000000004', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '6f000000-0000-4000-8000-000000000005', 'admin');

update public.club_accounts set status = 'active' where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

select set_config('test.m2_code', (
  select member_code from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '6f000000-0000-4000-8000-000000000002'
), true);
select set_config('test.m2_id', (
  select id::text from public.members
  where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '6f000000-0000-4000-8000-000000000002'
), true);
select set_config('test.venue', (
  select v.id::text from public.venues v
  where v.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and v.is_active order by v.created_at limit 1
), true);

-- 1-3: grants and source markers for fixes that need no fixture
select extensions.is(
  (select count(*)::int from unnest(array[
     'public.list_public_tournament_events(text, integer)',
     'public.member_register_for_tournament(uuid, text, text, text)',
     'public.member_submit_tournament_payment(uuid, text, uuid)',
     'public.staff_list_tournament_registrations(uuid)',
     'public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid)',
     'public.get_public_club_live_scoreboard(text, uuid)',
     'public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text)'
   ]) f where has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')),
  0, '1. service_role cannot run the new public functions');

select extensions.ok(
  strpos(pg_get_functiondef('private.tournament_detail_payload(uuid, uuid, uuid, boolean)'::regprocedure),
         'm.tournament_id = p_tournament_id and m.status <> ''voided''') > 0
  and strpos(pg_get_functiondef('private.tournament_detail_payload(uuid, uuid, uuid, boolean)'::regprocedure),
         'jsonb_array_elements(c.set_scores)') > 0,
  '2. the detail payload leaves out voided matches and counts best-of-3 points');

select extensions.ok(
  strpos(pg_get_functiondef('public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid)'::regprocedure),
         'This court is out of service') > 0
  and strpos(pg_get_functiondef('public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid)'::regprocedure),
         'This match already has a live score') > 0,
  '3. live scoring refuses out-of-service courts and never wipes a live score');

-- 4-8: a partner code reserves an invite; only that member can accept it
set local role authenticated;
select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000005', true);
select set_config('test.ev', (public.admin_create_tournament_event(
  'Fix Check Open', null, timestamptz '2026-12-28 08:00+08', null,
  '[
    {"division_label":"Free Doubles","format":"single_elimination","team_size":2,"team_mode":"fixed","registration_open":true,"max_entries":8,"fee_mode":"free","entry_fee_php":0,"waitlist_enabled":true},
    {"division_label":"Paid Singles","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":8,"fee_mode":"per_player","entry_fee_php":300,"waitlist_enabled":true}
  ]'::jsonb) -> 'event' ->> 'id'), true);
select set_config('test.div_dbl', (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 0 ->> 'id'), true);
select set_config('test.div_paid', (public.get_club_tournament_event(current_setting('test.ev')::uuid) -> 'divisions' -> 1 ->> 'id'), true);

select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000001', true);
select set_config('test.code_reg', (public.member_register_for_tournament(
  current_setting('test.div_dbl')::uuid, 'partner_code', current_setting('test.m2_code'), 'Fix Pair') -> 'registration' ->> 'id'), true);

set local role postgres;
select extensions.is(
  (select status || ':' || (partner_member_id is null)::text || ':' || (invited_member_id::text = current_setting('test.m2_id'))::text
   from public.club_tournament_registrations where id = current_setting('test.code_reg')::uuid),
  'pending_partner:true:true', '4. a partner code waits for the partner, who is not entered yet');
select set_config('test.code_invite', (select invite_code from public.club_tournament_registrations
  where id = current_setting('test.code_reg')::uuid), true);
set local role authenticated;

select extensions.ok(
  char_length(current_setting('test.code_invite')) = 13 and current_setting('test.code_invite') like 'TM-%',
  '5. team invite codes carry 10 random characters');

select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000003', true);
select extensions.throws_ok(
  format('select public.member_join_tournament_invite(%L)', current_setting('test.code_invite')),
  'P0002', null, '6. another member cannot take an invite reserved for someone else');

select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000002', true);
select extensions.ok(
  set_config('test.m2_paid_reg', public.member_register_for_tournament(
    current_setting('test.div_paid')::uuid, 'solo', null, null) -> 'registration' ->> 'id', true) is not null,
  '7. the invited member can still register elsewhere while the invite waits');
select extensions.is(
  public.member_join_tournament_invite(current_setting('test.code_invite')) -> 'registration' ->> 'status',
  'confirmed', '8. the invited member accepts and the free team is confirmed');

-- 9-11: staff never confirm their own entry; payment references are used once
select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000004', true);
select set_config('test.staff_reg', (public.member_register_for_tournament(
  current_setting('test.div_paid')::uuid, 'solo', null, null) -> 'registration' ->> 'id'), true);
select extensions.throws_ok(
  format('select public.staff_decide_tournament_registration(%L::uuid, %L, null)', current_setting('test.staff_reg'), 'confirm'),
  '42501', null, '9. staff cannot confirm their own registration');

select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000002', true);
select extensions.lives_ok(
  format('select public.member_submit_tournament_payment(%L::uuid, %L, null)', current_setting('test.m2_paid_reg'), 'FIXREF-0001'),
  '10. a player sends a payment reference');

select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000004', true);
select extensions.throws_ok(
  format('select public.member_submit_tournament_payment(%L::uuid, %L, null)', current_setting('test.staff_reg'), 'fixref-0001'),
  '23505', null, '11. the same payment reference cannot be used twice in a club');

-- 12-13: the superadmin sees no staff email
set local role postgres;
insert into public.club_tournament_scorers (club_id, tournament_id, user_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', current_setting('test.div_dbl')::uuid, '6f000000-0000-4000-8000-000000000004')
on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000007', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select extensions.is(
  (select count(*)::int from jsonb_array_elements(public.get_club_tournament(current_setting('test.div_dbl')::uuid) -> 'scorers') s
   where coalesce(s ->> 'email', '') <> ''),
  0, '12. the superadmin tournament view carries no staff email');
select extensions.is(
  (select count(*)::int from jsonb_array_elements(public.admin_list_leaderboard_scorers()) s
   where coalesce(s ->> 'email', '') <> ''),
  0, '13. the superadmin scorer list carries no staff email');

-- 14-16: open play and roster run, and open play refuses past and overlong sessions
select set_config('request.headers', '{}', true);
select set_config('request.jwt.claim.sub', '6f000000-0000-4000-8000-000000000005', true);
select extensions.lives_ok(
  $$select public.club_manage_tournament_roster('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid)$$,
  '14. the tournament roster loads');
select extensions.throws_ok(
  format($$select public.club_manage_create_open_play('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, %L::uuid, null,
    'Past session', now() - interval '2 days', now() - interval '1 day', 8, 0, 'all', null)$$, current_setting('test.venue')),
  '22023', null, '15. open play cannot start in the past');
select extensions.throws_ok(
  format($$select public.club_manage_create_open_play('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, %L::uuid, null,
    'Long session', now() + interval '1 day', now() + interval '3 days', 8, 0, 'all', null)$$, current_setting('test.venue')),
  '22023', null, '16. open play lasts at most 24 hours');

select * from extensions.finish();
rollback;
