begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select extensions.no_plan();

-- 1 no link to Gensan, 2 staff at Main, 3 staff at Lagao, 4 Gensan admin, 5 second club admin, 6 to 14 Gensan players.
-- Places come from supabase/seed.sql: Main (...aaab), Lagao (...aaac) with courts A (...aaad) and B (...aaae).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select ('e1000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'review-' || n || '@fixture.invalid',
       jsonb_build_object('full_name', 'Review User ' || n), now()
from generate_series(1, 14) n;
delete from public.members
where user_id in ('e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005');
insert into public.club_staff_roles (club_id, user_id, role) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'e1000000-0000-4000-8000-000000000002', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'e1000000-0000-4000-8000-000000000003', 'staff'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'e1000000-0000-4000-8000-000000000004', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'e1000000-0000-4000-8000-000000000005', 'admin');
insert into public.staff_venue_grants (club_id, user_id, venue_id) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'e1000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'e1000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac');
update public.club_accounts set status = 'active', booking_fee = 15
where club_id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
update public.venues set open_hour = 6, close_hour = 22 where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
update public.courts set status = 'available', hourly_rate = 500, member_rate = null, court_type = 'indoor'
where id in ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae');
insert into public.club_payment_methods (id, club_id, label, account_name, account_number, is_active, position)
values ('e2000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Sample pay', 'Sample Name', '0000', true, 1);
insert into public.club_addons (id, club_id, name, price, unit, online_bookable, stock_limit, position) values
  ('e3000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Review Paddle', 50, 'per_item', true, 4, 20),
  ('e3000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Review Lights', 30, 'per_hour', true, null, 21),
  ('e3000000-0000-4000-8000-000000000003', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Other Club Paddle', 10, 'per_item', true, null, 20);
select set_config('test.day', ((now() at time zone 'Asia/Manila')::date + 7)::text, true);

create function pg_temp.act_as(p_user integer, p_club text default 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
returns void language sql volatile
as $$
  select set_config('request.jwt.claim.sub', 'e1000000-0000-4000-8000-0000000000' || lpad(p_user::text, 2, '0'), true),
         set_config('request.headers', jsonb_build_object('x-club-id', p_club)::text, true);
$$;
create function pg_temp.id(p_name text) returns uuid language sql stable
as $$ select current_setting('test.' || p_name)::uuid $$;
create function pg_temp.keep(p_name text, p_id text) returns void language sql volatile
as $$ select set_config('test.' || p_name, p_id, true) $$;

-- ---------------------------------------------------------------------------
-- Open play sessions: list, create, save
-- ---------------------------------------------------------------------------
create function pg_temp.save_session(
  p_id uuid, p_start timestamptz, p_end timestamptz, p_title text default 'Review Session',
  p_venue uuid default 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', p_court uuid default null
) returns jsonb language sql volatile
as $$
  select public.club_manage_save_open_play(
    p_club_id => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_open_play_id => p_id, p_venue_id => p_venue, p_court_id => p_court,
    p_title => p_title, p_start_at => p_start, p_end_at => p_end, p_capacity => 4, p_fee => 200);
$$;
create function pg_temp.create_session(p_start timestamptz, p_end timestamptz, p_title text default 'Review Created')
returns jsonb language sql volatile
as $$
  select public.club_manage_create_open_play(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad',
    p_title, p_start, p_end, 8, 100, 'all'::public.skill_level, null);
$$;

set local role authenticated;
select pg_temp.act_as(4);
select extensions.is(
  pg_temp.create_session(now() + interval '20 days', now() + interval '20 days 2 hours') -> 'court' ->> 'type',
  'indoor', 'an admin creates a session and gets its court and court type back');
select pg_temp.keep('session', pg_temp.save_session(null, now() + interval '2 days', now() + interval '2 days 2 hours') ->> 'id');
select extensions.is(
  pg_temp.save_session(pg_temp.id('session'), now() + interval '2 days', now() + interval '2 days 3 hours', 'Review Renamed') ->> 'title',
  'Review Renamed', 'saving an existing session works');
select extensions.is(
  (select string_agg(s ->> 'title', ',' order by s ->> 'title')
   from jsonb_array_elements(public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) s where s ->> 'title' like 'Review%'),
  'Review Created,Review Renamed', 'the admin lists both sessions');
select pg_temp.act_as(3);
select extensions.is(
  (select string_agg(s ->> 'title', ',')
   from jsonb_array_elements(public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')) s where s ->> 'title' like 'Review%'),
  'Review Created', 'staff list only their own location');
select pg_temp.act_as(1);
select extensions.throws_ok(
  $$select public.club_manage_open_plays('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$, '42501', null, 'an outsider cannot list sessions');

select pg_temp.act_as(4);
select extensions.throws_ok(
  $$select pg_temp.create_session(now() - interval '10 minutes', now() + interval '1 hour')$$,
  '22023', 'Pick a start time that has not passed', 'create refuses a past start');
select extensions.throws_ok(
  $$select pg_temp.create_session(now() + interval '3 days', now() + interval '4 days 1 minute')$$,
  '22023', 'An open play session can last up to 24 hours', 'create refuses more than 24 hours');
select extensions.throws_ok(
  $$select pg_temp.save_session(null, now() - interval '10 minutes', now() + interval '1 hour')$$,
  '22023', 'Pick a start time that has not passed', 'save refuses a past start for a new session');
select extensions.throws_ok(
  $$select pg_temp.save_session(null, now() + interval '3 days', now() + interval '4 days 1 minute')$$,
  '22023', 'An open play session can last up to 24 hours', 'save refuses more than 24 hours');
select extensions.throws_ok(
  $$select pg_temp.save_session(pg_temp.id('session'), now() - interval '10 minutes', now() + interval '1 hour')$$,
  '22023', 'Pick a start time that has not passed', 'save refuses moving a session into the past');

set local role postgres;
insert into public.open_plays (id, club_id, venue_id, court_id, title, start_at, end_at, capacity, status) values
  ('e4000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', null, 'Review Cancelled', now() + interval '5 days', now() + interval '5 days 2 hours', 8, 'cancelled'),
  ('e4000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', null, 'Review Completed', now() - interval '5 days', now() - interval '4 days 22 hours', 8, 'completed'),
  ('e4000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', null, 'Review Running', now() - interval '1 hour', now() + interval '1 hour', 8, 'open');
set local role authenticated;
select extensions.throws_ok(
  $$select pg_temp.save_session('e4000000-0000-4000-8000-000000000001', now() + interval '5 days', now() + interval '5 days 2 hours', 'Changed',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae')$$,
  '22023', 'Only an upcoming session can be changed', 'a cancelled session cannot be edited');
select extensions.throws_ok(
  $$select pg_temp.save_session('e4000000-0000-4000-8000-000000000002', now() - interval '5 days', now() - interval '4 days 22 hours')$$,
  '22023', 'Only an upcoming session can be changed', 'nor can a completed one');
select extensions.lives_ok(
  $$select pg_temp.save_session('e4000000-0000-4000-8000-000000000003', now() - interval '1 hour', now() + interval '2 hours', 'Review Running',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac')$$,
  'a session that already started can still be edited while its start stays the same');
set local role postgres;
select extensions.is(
  (select count(*)::int from public.court_allocations where source = 'open_play' and source_id = 'e4000000-0000-4000-8000-000000000001'),
  0, 'the refused edit reserves no court for the cancelled session');

-- ---------------------------------------------------------------------------
-- Who decides and lists event payments
-- ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act_as(6);
select pg_temp.keep('op_reg', public.member_join_open_play(pg_temp.id('session')) -> 'registration' ->> 'id');
select public.member_submit_open_play_payment(pg_temp.id('op_reg'), 'REVIEW-OP-1', 'e2000000-0000-4000-8000-000000000001');
select pg_temp.act_as(7);
select pg_temp.keep('op_reg2', public.member_join_open_play(pg_temp.id('session')) -> 'registration' ->> 'id');
select public.member_submit_open_play_payment(pg_temp.id('op_reg2'), 'REVIEW-OP-2', 'e2000000-0000-4000-8000-000000000001');

-- A tournament with no location: any staff member of the club may see its payments, but nobody else.
select pg_temp.act_as(4);
select pg_temp.keep('paid', public.admin_create_tournament_event('Review Paid', null, now() + interval '9 days', null,
  '[{"division_label":"Paid","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2,"fee_mode":"per_player","entry_fee_php":300,"platform_fee_php":15}]'
  ) -> 'divisions' -> 0 ->> 'id');
select pg_temp.act_as(6);
select pg_temp.keep('paid_1', public.member_register_for_tournament(pg_temp.id('paid'), 'solo') -> 'registration' ->> 'id');
select public.member_submit_tournament_payment(pg_temp.id('paid_1'), 'REVIEW-T-1', 'e2000000-0000-4000-8000-000000000001');

create function pg_temp.pending() returns text language sql stable
as $$
  select coalesce(string_agg(p ->> 'payment_reference', ',' order by p ->> 'payment_reference'), 'none')
  from jsonb_array_elements(public.staff_list_pending_event_payments()) p where p ->> 'payment_reference' like 'REVIEW%'
$$;
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg2'), 'confirm')$$,
  '42501', 'Club staff or admin access required', 'a player cannot decide a payment');
select pg_temp.act_as(1);
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'confirm')$$,
  '42501', 'Club staff or admin access required', 'an outsider naming the club in the header cannot confirm a payment');
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'reject', 'Sample')$$,
  '42501', 'Club staff or admin access required', 'or reject one');
select extensions.throws_ok(
  'select public.staff_list_pending_event_payments()',
  '42501', 'Club staff or admin access required', 'or list the waiting payments');
select pg_temp.act_as(5);
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'confirm')$$,
  '42501', 'Club staff or admin access required', 'nor can another club''s admin confirm');
select extensions.throws_ok(
  'select public.staff_list_pending_event_payments()',
  '42501', 'Club staff or admin access required', 'or list');
select pg_temp.act_as(3);
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'confirm')$$,
  '42501', 'Only staff assigned to this location can decide payments', 'staff of another location cannot decide');
select extensions.is(pg_temp.pending(), 'REVIEW-T-1', 'and see only the payment with no location');
select pg_temp.act_as(2);
select extensions.is(pg_temp.pending(), 'REVIEW-OP-1,REVIEW-OP-2,REVIEW-T-1', 'staff of the session''s location see its payments');
select extensions.is(
  public.staff_decide_open_play_registration(pg_temp.id('op_reg2'), 'confirm') ->> 'status', 'confirmed', 'and confirm one');

select pg_temp.act_as(4);
select pg_temp.save_session(pg_temp.id('session'), now() + interval '2 days', now() + interval '2 days 3 hours', 'Review Renamed',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac');
select pg_temp.act_as(2);
select extensions.throws_ok(
  $$select public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'confirm')$$,
  '42501', 'Only staff assigned to this location can decide payments', 'after the session moves, staff of the old location cannot decide');
select extensions.is(pg_temp.pending(), 'REVIEW-T-1', 'and no longer see its payment');
select pg_temp.act_as(3);
select extensions.is(pg_temp.pending(), 'REVIEW-OP-1,REVIEW-T-1', 'staff of the new location see it');
select extensions.is(
  public.staff_decide_open_play_registration(pg_temp.id('op_reg'), 'confirm') ->> 'status', 'confirmed', 'and decide it');

-- ---------------------------------------------------------------------------
-- Draft divisions
-- ---------------------------------------------------------------------------
select pg_temp.act_as(4);
select public.admin_create_tournament_event('Review Mixed', null, now() + interval '7 days', null,
  '[{"division_label":"Shown","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":true},
    {"division_label":"Hidden","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":false}]');
select public.admin_create_tournament_event('Review All Draft', null, now() + interval '8 days', null,
  '[{"division_label":"Hidden Too","format":"round_robin","team_size":1,"team_mode":"fixed","is_published":false}]');
create function pg_temp.public_events() returns setof jsonb language sql stable
as $$
  select e from jsonb_array_elements(public.list_public_club_tournament_events('rally-point-gensan', 50)) e
  where e ->> 'title' in ('Review Mixed', 'Review All Draft')
$$;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select extensions.is(
  (select string_agg(e ->> 'title', ',') from pg_temp.public_events() e), 'Review Mixed', 'visitors do not see an event with only drafts');
select extensions.is(
  (select string_agg(d ->> 'division_label', ',') from pg_temp.public_events() e, jsonb_array_elements(e -> 'divisions') d),
  'Shown', 'or a draft division of a public event');
select extensions.is(
  (select (e ->> 'division_count')::int from pg_temp.public_events() e where e ->> 'title' = 'Review Mixed'),
  1, 'and the division count does not include the draft');
select extensions.is(
  (select array_agg((e ->> 'division_count')::int) from jsonb_array_elements(public.list_public_tournament_events(null, 60)) e
   where e ->> 'title' = 'Review Mixed'),
  array[1], 'nor does the count in the list of all clubs');
select extensions.is(
  (select array[public.get_public_tournament_event(c.slug, (e ->> 'id')::uuid) -> 'event' ->> 'division_count',
                public.get_public_tournament(c.slug, (e -> 'divisions' -> 0 ->> 'id')::uuid) -> 'event' ->> 'division_count']
   from pg_temp.public_events() e
   cross join lateral (select l -> 'club' ->> 'slug' as slug
                       from jsonb_array_elements(public.list_public_tournament_events(null, 60)) l
                       where l ->> 'id' = e ->> 'id') c
   where e ->> 'title' = 'Review Mixed'),
  array['1', '1'], 'nor the counts on the event page and the bracket page');

-- ---------------------------------------------------------------------------
-- Waitlisted entries after the cap is raised
-- ---------------------------------------------------------------------------
set local role postgres;
create function pg_temp.set_cap(p_division text, p_cap integer, p_fee numeric default 0) returns void language sql volatile
as $$
  select public.admin_update_tournament_registration_settings(
    pg_temp.id(p_division), true, null, null, p_cap, p_fee, case when p_fee > 0 then 'per_player' else 'free' end, true, true)
$$;
create function pg_temp.join_division(p_user integer, p_division text, p_name text) returns text language plpgsql volatile
as $$
declare v jsonb;
begin
  perform pg_temp.act_as(p_user);
  v := public.member_register_for_tournament(pg_temp.id(p_division), 'solo') -> 'registration';
  perform pg_temp.keep(p_name, v ->> 'id');
  return v ->> 'status';
end;
$$;
create function pg_temp.reg(p_name text) returns public.club_tournament_registrations language sql stable security definer
as $$ select r from public.club_tournament_registrations r where r.id = pg_temp.id(p_name) $$;
create function pg_temp.entries(p_division text) returns integer language sql stable security definer
as $$ select count(*)::int from public.club_tournament_entries where tournament_id = pg_temp.id(p_division) $$;

set local role authenticated;
select pg_temp.act_as(4);
select pg_temp.keep('free_a', d -> 0 ->> 'id'), pg_temp.keep('free_b', d -> 1 ->> 'id')
from (select public.admin_create_tournament_event('Review Free', null, now() + interval '10 days', null,
  '[{"division_label":"A","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2},
    {"division_label":"B","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2}]') -> 'divisions' as d) e;
select extensions.is(
  (select string_agg(pg_temp.join_division(u, 'free_a', 'a' || u), ',' order by u) from generate_series(6, 9) u),
  'confirmed,confirmed,waitlisted,waitlisted', 'a free division of two fills and then waitlists');
select extensions.is(
  (select string_agg(pg_temp.join_division(u, 'free_b', 'b' || u), ',' order by u) from generate_series(6, 8) u),
  'confirmed,confirmed,waitlisted', 'and so does the other');

select pg_temp.act_as(4);
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('a8'), 'promote')$$, '22023', 'Division is still at capacity', 'promote is refused while full');
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('a8'), 'confirm')$$, '22023', 'Division is already at capacity', 'and so is confirm');
select pg_temp.set_cap('free_a', 3);
select pg_temp.set_cap('free_b', 3);
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('a9'), 'promote')$$, '22023', 'Division is still at capacity', 'the new place belongs to the first in line, not the second');
select extensions.lives_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('a8'), 'promote')$$, 'free division: promote works after the cap is raised');
select extensions.lives_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('b8'), 'confirm')$$, 'free division: so does confirm');
select extensions.is(
  (pg_temp.reg('a8')).status || ',' || (pg_temp.reg('b8')).status || ',' || (pg_temp.reg('a9')).status, 'confirmed,confirmed,waitlisted', 'both players are in and the next one still waits');
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('a9'), 'confirm')$$, '22023', 'Division is already at capacity', 'the last one cannot be pushed in');
select extensions.is(pg_temp.entries('free_a') || ',' || pg_temp.entries('free_b'), '3,3', 'neither free division is overfilled');

-- Paid: player 6 already sent a payment for the only division of "Review Paid" (cap 2, 300 plus 15).
select extensions.is(
  (select string_agg(pg_temp.join_division(u, 'paid', 'p' || u), ',' order by u) from generate_series(7, 10) u),
  'pending_payment,waitlisted,waitlisted,waitlisted', 'a paid division counts unpaid holds and sent payments as taken');
select pg_temp.act_as(4);
select pg_temp.set_cap('paid', 3, 300);
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('p9'), 'confirm')$$, '22023', 'Division is already at capacity', 'paid division: the second in line cannot take the one new place');
select extensions.lives_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('p8'), 'promote')$$, 'paid division: promote works after the cap is raised');
select extensions.is(
  (pg_temp.reg('p8')).status || ':' || (pg_temp.reg('p8')).fee_amount || ':' || ((pg_temp.reg('p8')).hold_expires_at > now()),
  'pending_payment:315.00:true', 'the player then has time to pay the full fee');
select pg_temp.set_cap('paid', 4, 300);
select extensions.lives_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('p9'), 'confirm')$$, 'paid division: confirm works after the cap is raised');
set local role postgres;
select extensions.is(
  (select r.status || ':' || t.amount || ':' || t.service_fee from public.club_tournament_registrations r
   join public.transactions t on t.id = r.transaction_id where r.id = pg_temp.id('p9')),
  'confirmed:315.00:15.00', 'and records the full fee');
select extensions.is(
  (select private.tournament_occupied_slot_count(t) from public.club_tournaments t where t.id = pg_temp.id('paid')), 4, 'all four places are taken');
set local role authenticated;
select extensions.throws_ok(
  $$select public.staff_decide_tournament_registration(pg_temp.id('p10'), 'confirm')$$, '22023', 'Division is already at capacity', 'and a fifth player is refused');

-- Unpaid entries from before holds had an end time.
select pg_temp.act_as(4);
select pg_temp.keep('old', public.admin_create_tournament_event('Review Old Entries', null, now() + interval '11 days', null,
  '[{"division_label":"Old","format":"round_robin","team_size":1,"team_mode":"fixed","registration_open":true,"max_entries":2,"fee_mode":"per_player","entry_fee_php":300}]'
  ) -> 'divisions' -> 0 ->> 'id');
set local role postgres;
insert into public.club_tournament_registrations (club_id, tournament_id, member_id, status, fee_amount, hold_expires_at)
select m.club_id, pg_temp.id('old'), m.id, 'pending_payment', 300, null
from public.members m
where m.club_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  and m.user_id in ('e1000000-0000-4000-8000-000000000011', 'e1000000-0000-4000-8000-000000000012');
select extensions.is(
  (select private.tournament_occupied_slot_count(t) from public.club_tournaments t where t.id = pg_temp.id('old')), 0, 'old unpaid entries with no hold time take no place');
set local role authenticated;
select extensions.is(
  (select string_agg(pg_temp.join_division(u, 'old', 'o' || u), ',' order by u) from generate_series(6, 8) u),
  'pending_payment,pending_payment,waitlisted', 'so new players still get the two places');

-- ---------------------------------------------------------------------------
-- Booking add-ons
-- ---------------------------------------------------------------------------
set local role postgres;
create function pg_temp.hold(p_user integer, p_court text, p_hour integer, p_paddles integer, p_lights integer default 0, p_hours integer default 2)
returns text language plpgsql volatile
as $$
declare v public.bookings;
begin
  perform pg_temp.act_as(p_user);
  v := public.hold_court_booking(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac', p_court::uuid,
    current_setting('test.day')::date, p_hour, p_hours,
    (select coalesce(jsonb_agg(jsonb_build_object('addon_id', a.id, 'quantity', a.qty)), '[]'::jsonb)
     from (values ('e3000000-0000-4000-8000-000000000001', p_paddles), ('e3000000-0000-4000-8000-000000000002', p_lights)) a(id, qty)
     where a.qty > 0));
  perform pg_temp.keep('bk' || p_user, v.id::text);
  return v.court_amount || '+' || v.addons_amount || '+' || v.service_fee || '=' || v.amount;
end;
$$;
create function pg_temp.start_hour(p_name text) returns integer language sql stable security definer
as $$ select extract(hour from start_at at time zone 'Asia/Manila')::int from public.bookings where id = pg_temp.id(p_name) $$;

set local role authenticated;
select extensions.is(
  pg_temp.hold(6, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', 8, 4, 1), '1000.00+260.00+15.00=1275.00',
  'a hold adds 4 paddles (per item) and 1 set of lights (per hour, 2 hours) to the court and the fee');
select extensions.results_eq(
  $$select addon_name, unit_price, quantity, hours, line_total from public.booking_addons where booking_id = pg_temp.id('bk6') order by addon_name$$,
  $$values ('Review Lights'::text, 30.00::numeric, 1, 2, 60.00::numeric), ('Review Paddle', 50.00, 4, 1, 200.00)$$,
  'the player reads their own lines');
select extensions.throws_ok(
  $$select pg_temp.hold(7, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 9, 1)$$, '55000', 'Review Paddle is out of stock for this time.', 'an overlapping hold cannot take a fifth paddle');
select extensions.throws_ok(
  $$select pg_temp.hold(7, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 12, 5)$$, '55000', 'Only 4 Review Paddle available for this time.', 'nor can one hold ask for more than the stock');
select pg_temp.act_as(7);
select extensions.throws_ok(
  $$select public.hold_court_booking('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', current_setting('test.day')::date, 12, 1,
      '[{"addon_id":"e3000000-0000-4000-8000-000000000003","quantity":1}]')$$,
  '22023', 'One of the selected add-ons is no longer available online. Review your add-ons and try again.', 'another club''s add-on is refused');
select extensions.is((select count(*)::int from public.booking_addons), 0, 'another player reads none of the lines');
select extensions.throws_ok('insert into public.booking_addons default values', '42501', null, 'nobody signed in writes them directly');
select pg_temp.act_as(5, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
select extensions.is((select count(*)::int from public.booking_addons), 0, 'another club''s admin reads none');
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select extensions.throws_ok('select 1 from public.booking_addons', '42501', null, 'visitors cannot read the table');
set local role service_role;
select extensions.throws_ok('select 1 from public.booking_addons', '42501', null, 'nor can service_role');
set local role postgres;
select extensions.ok(
  not has_table_privilege('service_role', 'public.booking_addons', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
  and not has_table_privilege('authenticated', 'public.booking_addons', 'INSERT, UPDATE, DELETE, TRUNCATE'),
  'service_role has no grant on the table, and signed-in users only read');

-- Moving a booking. 6 has 4 paddles at 08:00, 7 has 4 at 10:00, 8 has 1 at 14:00, 9 has 3 at 16:00.
set local role authenticated;
select pg_temp.hold(7, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 10, 4),
       pg_temp.hold(8, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 14, 1),
       pg_temp.hold(9, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad', 16, 3);
do $$
begin
  for u in 6..9 loop
    perform pg_temp.act_as(u);
    perform public.submit_booking_payment(pg_temp.id('bk' || u), 'REVIEWBK' || u);
  end loop;
end;
$$;
select pg_temp.act_as(4);
create function pg_temp.move(p_name text, p_court text, p_hour integer) returns void language sql volatile
as $$ select public.club_manage_move_booking(pg_temp.id(p_name), p_court::uuid, current_setting('test.day')::date, p_hour) $$;
select extensions.throws_ok(
  $$select pg_temp.move('bk7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 8)$$,
  '55000', 'Not enough Review Paddle left at that time for this booking. Pick another time.', 'a move that would promise 8 of 4 paddles is refused');
select extensions.throws_ok(
  $$select pg_temp.move('bk7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 9)$$,
  '55000', 'Not enough Review Paddle left at that time for this booking. Pick another time.', 'also when the times only partly overlap');
select extensions.is(pg_temp.start_hour('bk7'), 10, 'the refused booking stays where it was');
select extensions.lives_ok(
  $$select pg_temp.move('bk7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 11)$$, 'a booking''s own paddles do not block moving it an hour');
select extensions.lives_ok(
  $$select pg_temp.move('bk8', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaae', 16)$$, 'a move that uses exactly the stock (3 and 1) works');
select extensions.is(pg_temp.start_hour('bk7') || ',' || pg_temp.start_hour('bk8'), '11,16', 'both moved');

-- Marking a booking paid keeps the price from the hold, even after the club changes it.
select public.admin_upsert_club_addon('e3000000-0000-4000-8000-000000000001', 'Review Paddle', null, 99, 'per_item', true, true, 4);
select extensions.lives_ok($$select public.club_manage_mark_paid(pg_temp.id('bk6'))$$, 'the admin marks the booking paid');
set local role postgres;
select extensions.is(
  (select string_agg(unit_price::text, ',' order by addon_name) from public.booking_addons where booking_id = pg_temp.id('bk6')),
  '30.00,50.00', 'a later price change leaves the booked price alone');
select extensions.is(
  (select court_amount || '+' || addons_amount || '+' || service_fee || '=' || amount || ':' || type || ':' || verification_status
   from public.transactions where booking_id = pg_temp.id('bk6')),
  '1000.00+260.00+15.00=1275.00:booking:unverified', 'the charge records the court, add-on and fee amounts');
select extensions.is(
  (select jsonb_array_length(t.addon_items) || ':' || (select sum((i ->> 'line_total')::numeric) from jsonb_array_elements(t.addon_items) i)
   from public.transactions t where t.booking_id = pg_temp.id('bk6')),
  '2:260.00', 'and items that add up to the add-on amount');
select extensions.is(
  (select count(*) || ':' || min(c.commission_amount) || ':' || min(c.gross_amount) from public.platform_commissions c
   join public.transactions t on t.id = c.transaction_id where t.booking_id = pg_temp.id('bk6')),
  '1:15.00:1275.00', 'with one commission row for the platform fee');

select * from extensions.finish();
rollback;
