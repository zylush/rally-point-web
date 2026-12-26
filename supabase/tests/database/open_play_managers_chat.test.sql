begin;
select plan(12);

select has_table('public', 'open_play_managers', 'has open_play_managers table');
select has_table('public', 'open_play_messages', 'has open_play_messages table');
select ok(
  not has_table_privilege('authenticated', 'public.open_play_managers', 'SELECT'),
  'direct SELECT revoked on open_play_managers'
);
select ok(
  not has_table_privilege('authenticated', 'public.open_play_messages', 'SELECT'),
  'direct SELECT revoked on open_play_messages'
);
select ok(
  not has_function_privilege('anon', 'public.club_set_open_play_manager(uuid, uuid, boolean, boolean)', 'execute'),
  'anon cannot assign managers'
);
select ok(
  not has_function_privilege('anon', 'public.list_open_play_messages(uuid, integer)', 'execute'),
  'anon cannot read group chat'
);
select ok(
  not has_function_privilege('anon', 'public.send_open_play_message(uuid, text, boolean)', 'execute'),
  'anon cannot post in group chat'
);

-- Fixtures for delegated receipt access, suspended-manager denial, and chat anonymity
insert into auth.users (id, email, raw_user_meta_data) values
  ('9d000000-0000-4000-8000-000000000001', 'op-mgr-active@fixture.invalid', '{"full_name":"Active Host"}'::jsonb),
  ('9d000000-0000-4000-8000-000000000002', 'op-mgr-hidden@fixture.invalid', '{"full_name":"Hidden Sender"}'::jsonb),
  ('9d000000-0000-4000-8000-000000000003', 'op-mgr-viewer@fixture.invalid', '{"full_name":"Regular Viewer"}'::jsonb),
  ('9d000000-0000-4000-8000-000000000004', 'op-mgr-outsider@fixture.invalid', '{"full_name":"No Role Outsider"}'::jsonb);

delete from public.members
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and user_id = '9d000000-0000-4000-8000-000000000004';

update public.profiles
set open_play_roster_visibility = 'hidden'
where id = '9d000000-0000-4000-8000-000000000002';

do $$
declare
  v_club uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_venue uuid;
  v_op uuid;
  v_m_hidden uuid;
  v_m_viewer uuid;
  v_reg_hidden uuid;
  v_proof_id uuid;
  v_png bytea := decode('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
begin
  select id into v_venue from public.venues where club_id = v_club and is_active limit 1;
  select id into v_m_hidden from public.members where club_id = v_club and user_id = '9d000000-0000-4000-8000-000000000002';
  select id into v_m_viewer from public.members where club_id = v_club and user_id = '9d000000-0000-4000-8000-000000000003';

  insert into public.open_plays (club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, status, is_published)
  values (v_club, v_venue, 'Delegated Chat Test', now() + interval '3 days', now() + interval '3 days 2 hours', 8, 200, 'all', 'open', true)
  returning id into v_op;

  insert into public.open_play_managers (club_id, open_play_id, user_id, can_confirm_payments)
  values (v_club, v_op, '9d000000-0000-4000-8000-000000000001', true);

  insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, fee_amount)
  values (v_club, v_venue, v_op, v_m_hidden, 'confirmed', 200)
  returning id into v_reg_hidden;

  insert into public.open_play_registrations (club_id, venue_id, open_play_id, member_id, status, fee_amount)
  values (v_club, v_venue, v_op, v_m_viewer, 'confirmed', 200);

  insert into public.event_payment_proofs (club_id, kind, open_play_registration_id, uploaded_by, image, mime_type)
  values (v_club, 'open_play', v_reg_hidden, '9d000000-0000-4000-8000-000000000002', v_png, 'image/png')
  returning id into v_proof_id;

  insert into public.open_play_messages (club_id, open_play_id, sender_user_id, body)
  values (v_club, v_op, '9d000000-0000-4000-8000-000000000002', 'On my way!');

  perform set_config('test.mgr_op', v_op::text, true);
  perform set_config('test.mgr_proof', v_proof_id::text, true);
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '9d000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
select ok(
  exists (
    select 1 from public.get_event_payment_proof(current_setting('test.mgr_proof')::uuid)
  ),
  'active delegated manager with can_confirm_payments can view session receipt proof'
);

set local role postgres;
update public.members
set status = 'suspended'
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and user_id = '9d000000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claim.sub', '9d000000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$select * from public.get_event_payment_proof(current_setting('test.mgr_proof')::uuid)$$,
  '42501',
  null,
  'suspended delegated manager cannot view session receipt proof'
);

select set_config('request.jwt.claim.sub', '9d000000-0000-4000-8000-000000000004', true);
select throws_ok(
  $$select public.club_set_open_play_manager(current_setting('test.mgr_op')::uuid, '9d000000-0000-4000-8000-000000000003'::uuid, true, true)$$,
  '42501',
  null,
  'null-role outsider cannot assign session managers'
);
select throws_ok(
  $$select * from public.get_event_payment_proof(current_setting('test.mgr_proof')::uuid)$$,
  '42501',
  null,
  'null-role outsider cannot view session receipt proof'
);

select set_config('request.jwt.claim.sub', '9d000000-0000-4000-8000-000000000003', true);
select is(
  (public.list_open_play_messages(current_setting('test.mgr_op')::uuid, 20) -> 'messages' -> 0 ->> 'sender_user_id'),
  null,
  'list_open_play_messages masks sender_user_id for hidden players viewed by non-moderator'
);

select * from finish();
rollback;
