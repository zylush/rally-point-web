begin;
select plan(8);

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

select * from finish();
rollback;
