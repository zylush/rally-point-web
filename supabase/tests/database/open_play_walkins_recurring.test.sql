begin;
select plan(16);

select has_column('public', 'open_play_registrations', 'guest_name', 'has guest_name');
select has_column('public', 'open_play_registrations', 'is_walk_in', 'has is_walk_in');
select has_column('public', 'open_play_registrations', 'is_over_capacity', 'has is_over_capacity');
select has_column('public', 'open_play_registrations', 'checked_in_at', 'has checked_in_at');
select has_table('public', 'open_play_series', 'has open_play_series table');
select has_column('public', 'open_plays', 'series_id', 'open_plays has series_id');
select ok(
  not has_function_privilege('anon', 'public.staff_add_open_play_walk_in(uuid, uuid, text, text, numeric, boolean)', 'execute'),
  'anon cannot call staff_add_open_play_walk_in'
);
select ok(
  not has_function_privilege('anon', 'public.club_manage_create_open_play_series(jsonb)', 'execute'),
  'anon cannot call club_manage_create_open_play_series'
);

-- Fixtures for recurring series court_allocations & denied-access checks
insert into auth.users (id, email, raw_user_meta_data) values
  ('9c000000-0000-4000-8000-000000000001', 'op-series-admin@fixture.invalid', '{"full_name":"Series Admin"}'::jsonb),
  ('9c000000-0000-4000-8000-000000000002', 'op-series-member@fixture.invalid', '{"full_name":"Series Member"}'::jsonb),
  ('9c000000-0000-4000-8000-000000000003', 'op-series-outsider@fixture.invalid', '{"full_name":"Series Outsider"}'::jsonb);

delete from public.members
where club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and user_id = '9c000000-0000-4000-8000-000000000003';

insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '9c000000-0000-4000-8000-000000000001', 'admin');

do $$
declare
  v_court uuid;
  v_res jsonb;
  v_series uuid;
  v_alloc_count integer;
  v_start timestamptz := now() + interval '10 days';
  v_end timestamptz := now() + interval '10 days 2 hours';
begin
  select c.id into v_court
  from public.courts c
  where c.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and c.status <> 'maintenance'::public.court_status
  limit 1;

  perform set_config('test.series_court', coalesce(v_court::text, ''), true);
  perform set_config('test.series_start', v_start::text, true);
  perform set_config('test.series_end', v_end::text, true);

  perform set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000001', true);
  perform set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);
  perform set_config('role', 'authenticated', true);

  v_res := public.club_manage_create_open_play_series(jsonb_build_object(
    'title', 'Weekly Court Series',
    'court_id', v_court,
    'start_at', v_start,
    'end_at', v_end,
    'capacity', 8,
    'fee', 100,
    'skill_level', 'all',
    'repeat_weeks', 2
  ));
  v_series := (v_res ->> 'series_id')::uuid;
  perform set_config('test.series_id', v_series::text, true);

  perform set_config('role', 'postgres', true);
  select count(*)::integer into v_alloc_count
  from public.court_allocations ca
  join public.open_plays op on op.id = ca.source_id
  where ca.source = 'open_play' and op.series_id = v_series;

  perform set_config('test.alloc_before_cancel', v_alloc_count::text, true);
end;
$$;

select is(
  current_setting('test.alloc_before_cancel')::integer,
  2,
  'recurring series creates court_allocations for each week'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000001', true);
select set_config('request.headers', '{"x-club-id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}', true);

select throws_ok(
  $$select public.club_manage_create_open_play_series(jsonb_build_object(
    'title', 'Overlapping Series',
    'court_id', current_setting('test.series_court')::uuid,
    'start_at', current_setting('test.series_start')::timestamptz,
    'end_at', current_setting('test.series_end')::timestamptz,
    'capacity', 8,
    'fee', 100,
    'skill_level', 'all',
    'repeat_weeks', 2
  ))$$,
  '23P01',
  null,
  'recurring series rejects overlapping court allocation'
);

select set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000002', true);
select throws_ok(
  $$select public.club_manage_cancel_open_play_series(current_setting('test.series_id')::uuid, null)$$,
  '42501',
  null,
  'non-admin cannot cancel recurring series'
);

select set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$select public.club_manage_create_open_play_series(jsonb_build_object(
    'title', 'Outsider Series',
    'start_at', current_setting('test.series_start')::timestamptz + interval '30 days',
    'end_at', current_setting('test.series_start')::timestamptz + interval '30 days 2 hours',
    'capacity', 8,
    'fee', 100,
    'skill_level', 'all',
    'repeat_weeks', 2
  ))$$,
  '42501',
  null,
  'null-role outsider cannot create recurring series'
);
select throws_ok(
  $$select public.club_manage_cancel_open_play_series(current_setting('test.series_id')::uuid, null)$$,
  '42501',
  null,
  'null-role outsider cannot cancel recurring series'
);

select set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000001', true);
select throws_ok(
  $$select public.club_manage_create_open_play_series(jsonb_build_object(
    'title', 'Overlong Series',
    'start_at', current_setting('test.series_start')::timestamptz + interval '40 days',
    'end_at', current_setting('test.series_start')::timestamptz + interval '41 days 1 hour',
    'capacity', 8,
    'fee', 100,
    'skill_level', 'all',
    'repeat_weeks', 2
  ))$$,
  '22023',
  'An open play session can last up to 24 hours',
  'recurring series rejects sessions longer than 24 hours'
);

select set_config('request.jwt.claim.sub', '9c000000-0000-4000-8000-000000000001', true);
select is(
  (public.club_manage_cancel_open_play_series(current_setting('test.series_id')::uuid, current_setting('test.series_start')::timestamptz) ->> 'cancelled_count')::integer,
  2,
  'cancelling recurring series reports 2 cancelled sessions'
);

set local role postgres;
select is(
  (
    select count(*)::integer
    from public.court_allocations ca
    join public.open_plays op on op.id = ca.source_id
    where ca.source = 'open_play' and op.series_id = current_setting('test.series_id')::uuid
  ),
  0,
  'cancelling recurring series frees court_allocations'
);

select * from finish();
rollback;
