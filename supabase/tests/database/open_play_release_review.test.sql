begin;
select plan(33);

insert into auth.users (id, email, raw_user_meta_data) values
  ('9a000000-0000-4000-8000-000000000001', 'review-admin@fixture.invalid', '{"full_name":"Review Admin"}'::jsonb),
  ('9a000000-0000-4000-8000-000000000002', 'review-one@fixture.invalid', '{"full_name":"Paolo Reviewer"}'::jsonb),
  ('9a000000-0000-4000-8000-000000000003', 'review-two@fixture.invalid', '{"full_name":"Bea Reviewer"}'::jsonb),
  ('9a000000-0000-4000-8000-000000000004', 'review-host@fixture.invalid', '{"full_name":"Host Reviewer"}'::jsonb),
  ('9a000000-0000-4000-8000-000000000005', 'review-other@fixture.invalid', '{"full_name":"Other Player"}'::jsonb);

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9a000000-0000-4000-8000-000000000001', 'admin');

do $$
declare
  v_club uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_venue uuid;
  v_op uuid;
  v_reg uuid;
begin
  select id into v_venue from public.venues where club_id = v_club and is_active order by created_at limit 1;
  insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, status, is_published)
  values (v_club, v_venue, 'Review Session', now() + interval '2 days', now() + interval '2 days 2 hours', 3, 200, 'all', 'open', true)
  returning id into v_op;
  insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, fee_amount, hold_expires_at)
  select v_club, v_venue, v_op, m.id, 'holding', 200, now() + interval '15 minutes'
  from public.members m where m.club_id = v_club and m.user_id = '9a000000-0000-4000-8000-000000000002'
  returning id into v_reg;
  perform set_config('test.op', v_op::text, true);
  perform set_config('test.reg', v_reg::text, true);
  perform set_config('test.slug', (select slug from public.clubs where id = v_club), true);
  perform set_config('test.two', (select id::text from public.members
    where club_id = v_club and user_id = '9a000000-0000-4000-8000-000000000003'), true);
end;
$$;

select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

-- Payment with a receipt
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000002', true);
select throws_ok(
  $$select public.member_submit_open_play_payment_with_proof(current_setting('test.reg')::uuid, 'REF-1', null, encode('not a picture', 'base64'))$$,
  '22023', null, 'a receipt that is not a picture is refused');
select isnt(
  public.member_submit_open_play_payment_with_proof(current_setting('test.reg')::uuid, 'REF-1', null,
    encode(decode('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex'), 'base64')) ->> 'payment_proof_path',
  null, 'a player sends a payment with a receipt');
reset role;
select set_config('test.proof', (select id::text from public.event_payment_proofs
  where open_play_registration_id = current_setting('test.reg')::uuid), true);
select throws_ok(
  $$update public.event_payment_proofs set mime_type = 'image/webp' where id = current_setting('test.proof')::uuid$$,
  '55000', null, 'a sent receipt cannot be changed');
select throws_ok(
  $$delete from public.event_payment_proofs where id = current_setting('test.proof')::uuid$$,
  '55000', null, 'a sent receipt cannot be deleted');

set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000005', true);
select throws_ok(
  $$select * from public.get_event_payment_proof(current_setting('test.proof')::uuid)$$,
  '42501', null, 'another player of the club cannot see the receipt');
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select is((select mime_type from public.get_event_payment_proof(current_setting('test.proof')::uuid)),
  'image/png', 'the club admin sees the receipt');
select is(
  (select item ->> 'payment_proof_path' from jsonb_array_elements(public.staff_list_pending_event_payments(null)) item
   where item ->> 'registration_id' = current_setting('test.reg')),
  current_setting('test.proof'), 'the desk queue links the receipt');
select is(public.staff_decide_open_play_registration(current_setting('test.reg')::uuid, 'confirm', null) ->> 'status',
  'confirmed', 'the admin confirms the payment');

-- Walk-ins
select is(public.staff_add_open_play_walk_in(current_setting('test.op')::uuid, null, 'Gina Guest', 'cash', 150, false) ->> 'member_name',
  'Gina Guest', 'a guest walks in');
select is((public.staff_add_open_play_walk_in(current_setting('test.op')::uuid, current_setting('test.two')::uuid, null, 'comped', null, false) ->> 'fee_amount')::numeric,
  0::numeric, 'a comped member pays nothing');
select throws_ok(
  $$select public.staff_add_open_play_walk_in(current_setting('test.op')::uuid, current_setting('test.two')::uuid, null, 'cash', null, true)$$,
  '23505', null, 'the same member cannot be added twice');
select throws_ok(
  $$select public.staff_add_open_play_walk_in(current_setting('test.op')::uuid, null, 'Late Guest', 'cash', null, false)$$,
  '22023', null, 'a full session refuses a walk-in');
select is(public.staff_add_open_play_walk_in(current_setting('test.op')::uuid, null, 'Late Guest', 'gcash', null, true) ->> 'is_over_capacity',
  'true', 'a host can seat past capacity');
select is(
  (select (op ->> 'walk_in_count') || '/' || (op ->> 'checked_in_count') || '/' || (op ->> 'occupied_seats')
   from jsonb_array_elements(public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true, null)) op
   where op ->> 'id' = current_setting('test.op')),
  '3/3/4', 'the management list counts walk-ins and check-ins');
select isnt(public.staff_toggle_open_play_checkin(current_setting('test.reg')::uuid, true) ->> 'checked_in_at',
  null, 'a confirmed player is checked in');

reset role;
select is(
  (select count(*)::integer from public.transactions t join public.open_play_registrations r on r.transaction_id = t.id
   where r.open_play_id = current_setting('test.op')::uuid and r.is_walk_in),
  2, 'paid walk-ins are charged and comped ones are not');

-- Public directory and session page
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select is(
  (select s -> 'session' ->> 'status' from jsonb_array_elements(public.list_public_open_plays()) s
   where s -> 'session' ->> 'id' = current_setting('test.op')),
  'full', 'a visitor finds the session in the directory');
select is(
  (select count(*)::integer from jsonb_array_elements(public.list_public_open_plays(p_open_only => true)) s
   where s -> 'session' ->> 'id' = current_setting('test.op')),
  0, 'a full session is left out when only open ones are asked for');
select ok(
  public.get_public_open_play(current_setting('test.slug'), current_setting('test.op')::uuid)::text ~ 'Paolo R\.',
  'the public session page shows the short name');
select ok(
  public.get_public_open_play(current_setting('test.slug'), current_setting('test.op')::uuid)::text
    !~ 'Reviewer|Gina Guest|review-one@|REF-1',
  'the public session page shows no full name, email or payment reference');

-- Session manager and chat
set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000001', true);
select is(jsonb_array_length(public.club_set_open_play_manager(current_setting('test.op')::uuid,
  '9a000000-0000-4000-8000-000000000004', true, false)), 1, 'an admin names a session manager');
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000004', true);
select is(jsonb_array_length(public.list_my_managed_open_plays()), 1, 'the manager sees the session');
select isnt(public.send_open_play_message(current_setting('test.op')::uuid, 'Welcome', true) ->> 'id', null, 'the manager posts an announcement');
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000005', true);
select throws_ok($$select public.send_open_play_message(current_setting('test.op')::uuid, 'Hi', false)$$,
  '42501', null, 'a player outside the session cannot post');

-- Rally: one rated game, a hidden rating and the public board
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000003', true);
select lives_ok($$select public.update_my_player_profile('beginner', '3.0', 'Hello', false, false)$$, 'a player hides rating and history');
reset role;
insert into public.player_season_ratings (user_id, season_key, rating)
values ('9a000000-0000-4000-8000-000000000003', private.current_season_key(now()), 1377);

set local role authenticated;
select set_config('request.jwt.claim.sub', '9a000000-0000-4000-8000-000000000004', true);
select is(jsonb_array_length(public.rally_start_or_update(current_setting('test.op')::uuid, '{"team_size":1}'::jsonb) -> 'players'),
  4, 'the manager starts Rally with every confirmed player');
reset role;
select set_config('test.p1', (select id::text from public.open_play_rally_players where user_id = '9a000000-0000-4000-8000-000000000002'), true);
select set_config('test.p2', (select id::text from public.open_play_rally_players where user_id = '9a000000-0000-4000-8000-000000000003'), true);
set local role authenticated;
select set_config('test.match', public.rally_create_matches(current_setting('test.op')::uuid, jsonb_build_array(jsonb_build_object(
  'court_name', 'Court 1', 'team_a_player_ids', jsonb_build_array(current_setting('test.p1')),
  'team_b_player_ids', jsonb_build_array(current_setting('test.p2'))))) -> 'matches' -> 0 ->> 'id', true);
select is(public.rally_record_score(current_setting('test.match')::uuid, 11, 7) -> 'players' -> 0 ->> 'id',
  current_setting('test.p1'), 'the winner leads the standings');

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select is(
  (select count(*)::integer from jsonb_array_elements(
     public.get_public_rally_watch(current_setting('test.slug'), current_setting('test.op')::uuid) -> 'players') p
   where (p ->> 'skill_rating')::numeric = 1377),
  0, 'the public board does not show a hidden rating');
select ok(
  public.get_public_rally_watch(current_setting('test.slug'), current_setting('test.op')::uuid)::text !~ 'Reviewer|Gina Guest',
  'the public board shows no full name');
select is(
  public.get_public_player_profile('9a000000-0000-4000-8000-000000000003') -> 'stats' -> 'current_season',
  'null'::jsonb, 'the public profile hides the rating');

reset role;
select is((select games_played from public.player_season_ratings where user_id = '9a000000-0000-4000-8000-000000000002'),
  1, 'the game counts towards the rating');

-- Deleting an account
select lives_ok($$delete from auth.users where id = '9a000000-0000-4000-8000-000000000002'$$,
  'an account that sent a receipt can still be deleted');
select is(
  (select p.uploaded_by is null and p.image is not null from public.event_payment_proofs p where p.id = current_setting('test.proof')::uuid),
  true, 'the club keeps the receipt after the account is gone');

select * from finish();
rollback;
