begin;
select plan(25);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, aud, role)
values
  ('11111111-1000-0000-0000-000000000001', 'rc-admin@example.com', '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
  ('11111111-1000-0000-0000-000000000002', 'rc-member@example.com', '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');

insert into public.profiles (id, email, full_name, role)
values
  ('11111111-1000-0000-0000-000000000001', 'rc-admin@example.com', 'RC Admin', 'admin'),
  ('11111111-1000-0000-0000-000000000002', 'rc-member@example.com', 'RC Member', 'member')
on conflict (id) do update set email = excluded.email, full_name = excluded.full_name, role = excluded.role;

insert into public.clubs (id, slug, name, is_active)
values ('22222222-1000-0000-0000-000000000001', 'rc-club', 'Rally Checkin Club', true);

insert into public.club_accounts (club_id, status)
values ('22222222-1000-0000-0000-000000000001', 'active')
on conflict (club_id) do update set status = excluded.status;

insert into public.club_staff_roles (club_id, user_id, role, is_active)
values ('22222222-1000-0000-0000-000000000001', '11111111-1000-0000-0000-000000000001', 'admin', true);

insert into public.members (id, club_id, user_id, member_code, full_name, status, membership_type, expiry_date)
values ('55555555-1000-0000-0000-000000000002', '22222222-1000-0000-0000-000000000001', '11111111-1000-0000-0000-000000000002', 'BR-RC01', 'RC Member', 'active', null, null);

insert into public.venues (id, club_id, slug, name, timezone, open_hour, close_hour, is_active)
values ('33333333-1000-0000-0000-000000000001', '22222222-1000-0000-0000-000000000001', 'main', 'Main Venue', 'Asia/Manila', 6, 22, true);

insert into public.open_plays (id, club_id, venue_id, title, start_at, end_at, capacity, fee, skill_level, status, is_published)
values ('44444444-1000-0000-0000-000000000001', '22222222-1000-0000-0000-000000000001', '33333333-1000-0000-0000-000000000001', 'Checkin Night', now() + interval '1 day', now() + interval '1 day 2 hours', 12, 150, 'all', 'open', true);

-- Seed 3 confirmed registrations: Alice (checked in, paid), Bob (checked in), Cara (NOT checked in -> offline)
insert into public.open_play_registrations (id, club_id, venue_id, open_play_id, guest_name, status, is_walk_in, door_payment_method, fee_amount, platform_fee_php, checked_in_at)
values
  ('66666666-1000-0000-0000-000000000001', '22222222-1000-0000-0000-000000000001', '33333333-1000-0000-0000-000000000001', '44444444-1000-0000-0000-000000000001', 'Alice Paid', 'confirmed', true, 'cash', 150, 0, now()),
  ('66666666-1000-0000-0000-000000000002', '22222222-1000-0000-0000-000000000001', '33333333-1000-0000-0000-000000000001', '44444444-1000-0000-0000-000000000001', 'Bob Ready', 'confirmed', true, 'comped', 0, 0, now()),
  ('66666666-1000-0000-0000-000000000003', '22222222-1000-0000-0000-000000000001', '33333333-1000-0000-0000-000000000001', '44444444-1000-0000-0000-000000000001', 'Cara Late', 'confirmed', false, null, 0, 0, null);

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '11111111-1000-0000-0000-000000000001', 'role', 'authenticated')::text, true);
select set_config('request.headers', json_build_object('x-club-id', '22222222-1000-0000-0000-000000000001')::text, true);

-- Start Rally (singles, 2 courts)
select public.rally_start_or_update(
  '44444444-1000-0000-0000-000000000001',
  jsonb_build_object('scoring_target', 11, 'scoring_mode', 'rally', 'win_by_two', false, 'team_size', 1, 'court_count', 2, 'counts_for_rating', false)
) as rs1 \gset

select (select elem ->> 'id' from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'display_name' = 'Alice Paid') as alice_id \gset
select (select elem ->> 'id' from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'display_name' = 'Bob Ready') as bob_id \gset
select (select elem ->> 'id' from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'display_name' = 'Cara Late') as cara_id \gset

-- 1-3: Initial sync respects door desk check-in status & paid flags
select is(
  (select elem ->> 'attendance_status' from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'id' = :'alice_id'),
  'checked_in',
  'checked-in player syncs as checked_in'
);
select is(
  (select elem ->> 'attendance_status' from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'id' = :'cara_id'),
  'offline',
  'unchecked-in player syncs as offline'
);
select is(
  (select (elem ->> 'has_paid')::boolean from jsonb_array_elements((:'rs1'::jsonb) -> 'players') elem where elem ->> 'id' = :'alice_id'),
  true,
  'paid player exposes has_paid = true to staff'
);

-- 4: Rejects placing Offline player in a new match
select throws_ok(
  format(
    $q$select public.rally_create_matches('44444444-1000-0000-0000-000000000001', jsonb_build_array(jsonb_build_object('court_name','Court 1','team_a_player_ids',jsonb_build_array('%s'),'team_b_player_ids',jsonb_build_array('%s'))))$q$,
    :'alice_id', :'cara_id'
  ),
  '22023',
  'Offline or removed players cannot be placed in a new game',
  'blocks offline player from being placed in a new match'
);

-- 5: Create active match Alice vs Bob, then reject double-booking Alice
select public.rally_create_matches(
  '44444444-1000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'court_name', 'Court 1',
    'team_a_player_ids', jsonb_build_array(:'alice_id'),
    'team_b_player_ids', jsonb_build_array(:'bob_id')
  ))
) as m1 \gset
select ((:'m1'::jsonb) -> 'matches' -> 0 ->> 'id') as match1_id \gset

-- Check in Cara via Door Desk RPC -> trigger auto-syncs Rally!
select public.staff_toggle_open_play_checkin('66666666-1000-0000-0000-000000000003', true) as door_ci \gset
select public.rally_get_state('44444444-1000-0000-0000-000000000001') as rs_after_door \gset

select is(
  (select elem ->> 'attendance_status' from jsonb_array_elements((:'rs_after_door'::jsonb) -> 'players') elem where elem ->> 'id' = :'cara_id'),
  'checked_in',
  'door desk check-in automatically syncs Rally player to checked_in'
);

-- 6: Reject double-booking Alice (already in Court 1) with Cara
select throws_ok(
  format(
    $q$select public.rally_create_matches('44444444-1000-0000-0000-000000000001', jsonb_build_array(jsonb_build_object('court_name','Court 2','team_a_player_ids',jsonb_build_array('%s'),'team_b_player_ids',jsonb_build_array('%s'))))$q$,
    :'alice_id', :'cara_id'
  ),
  '22023',
  'A player is already in an active game',
  'blocks double-booking a player already in an active game'
);

-- 7-8: Check out Alice during active match -> game continues, idempotent second check-out does not duplicate audit
select public.rally_set_player_attendance(:'alice_id'::uuid, 'offline') as rs_co1 \gset
select jsonb_array_length((:'rs_co1'::jsonb) -> 'audit_log') as audit_count_1 \gset
select public.rally_set_player_attendance(:'alice_id'::uuid, 'offline') as rs_co2 \gset

select is(
  ((:'rs_co1'::jsonb) -> 'matches' -> 0 ->> 'status'),
  'playing',
  'checking out a player during an active match leaves the match playing'
);
select is(
  jsonb_array_length((:'rs_co2'::jsonb) -> 'audit_log'),
  :'audit_count_1'::integer,
  'idempotent check-out does not add duplicate audit log entry'
);

-- 9: Add player mid-session (Dan Bench, checked in) and edit guest name (Cara Late -> Cara Arrived)
select public.rally_add_player(
  '44444444-1000-0000-0000-000000000001',
  jsonb_build_object('guest_name', 'Dan Bench', 'payment_method', 'comped', 'checked_in', true)
) as rs_added \gset
select (select elem ->> 'id' from jsonb_array_elements((:'rs_added'::jsonb) -> 'players') elem where elem ->> 'display_name' = 'Dan Bench') as dan_id \gset

select ok(:'dan_id' is not null and length(:'dan_id') > 10, 'mid-session rally_add_player adds Dan Bench');

select public.rally_edit_player(:'cara_id'::uuid, 'Cara Arrived') as rs_edited \gset
select is(
  (select elem ->> 'display_name' from jsonb_array_elements((:'rs_edited'::jsonb) -> 'players') elem where elem ->> 'id' = :'cara_id'),
  'Cara Arrived',
  'rally_edit_player updates guest display name'
);

-- 11-12: Swap player in active match (replace Alice with Cara, and reject swapping in offline Alice)
select public.rally_swap_match_player(:'match1_id'::uuid, :'alice_id'::uuid, :'cara_id'::uuid, false) as rs_swapped \gset
select is(
  ((:'rs_swapped'::jsonb) -> 'matches' -> 0 -> 'team_a_player_ids' ->> 0),
  :'cara_id',
  'rally_swap_match_player replaces outgoing player in active match'
);

select throws_ok(
  format(
    $q$select public.rally_swap_match_player('%s'::uuid, '%s'::uuid, '%s'::uuid, false)$q$,
    :'match1_id', :'cara_id', :'alice_id'
  ),
  '22023',
  'Replacement player must be Checked in',
  'rejects swapping in an offline player'
);

-- 13: Create second active match? Need 2 checked-in bench players; check Alice back in, start Court 2 (Alice vs Dan), then reject swapping Dan into Court 1 (double-booking)
select public.rally_set_player_attendance(:'alice_id'::uuid, 'checked_in') as rs_ci_alice \gset
select public.rally_create_matches(
  '44444444-1000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'court_name', 'Court 2',
    'team_a_player_ids', jsonb_build_array(:'alice_id'),
    'team_b_player_ids', jsonb_build_array(:'dan_id')
  ))
) as m2 \gset

select throws_ok(
  format(
    $q$select public.rally_swap_match_player('%s'::uuid, '%s'::uuid, '%s'::uuid, false)$q$,
    :'match1_id', :'cara_id', :'dan_id'
  ),
  '22023',
  'Replacement player is already in another active game',
  'blocks swapping in a player already in another active match'
);

-- 14-16: Finish Court 1 (Cara beats Bob 11-5), then reject swapping in completed match, then remove Cara -> standings stay!
select public.rally_record_score(:'match1_id'::uuid, 11, 5, false) as rs_scored \gset

select throws_ok(
  format(
    $q$select public.rally_swap_match_player('%s'::uuid, '%s'::uuid, '%s'::uuid, false)$q$,
    :'match1_id', :'cara_id', :'dan_id'
  ),
  '22023',
  'Players can only be swapped during an active game',
  'blocks swapping players in a completed match'
);

select public.rally_remove_player(:'cara_id'::uuid, 'Left early') as rs_removed \gset
select is(
  (select elem ->> 'attendance_status' from jsonb_array_elements((:'rs_removed'::jsonb) -> 'players') elem where elem ->> 'id' = :'cara_id'),
  'removed',
  'rally_remove_player marks player as removed'
);
select is(
  (select (elem ->> 'wins')::integer from jsonb_array_elements((:'rs_removed'::jsonb) -> 'players') elem where elem ->> 'id' = :'cara_id'),
  1,
  'removing a player preserves their finished games and standings'
);

-- 17: Removed player cannot be checked back in directly
select throws_ok(
  format($q$select public.rally_set_player_attendance('%s'::uuid, 'checked_in')$q$, :'cara_id'),
  '22023',
  'Removed players cannot be checked in; add them again first',
  'blocks checking in a removed player'
);

-- 18: Door Desk removal syncs to Rally automatically (remove Alice via staff_remove_open_play_player)
select public.staff_remove_open_play_player('66666666-1000-0000-0000-000000000001', 'No show') as door_rm \gset
select public.rally_get_state('44444444-1000-0000-0000-000000000001') as rs_after_door_rm \gset
select is(
  (select elem ->> 'attendance_status' from jsonb_array_elements((:'rs_after_door_rm'::jsonb) -> 'players') elem where elem ->> 'id' = :'alice_id'),
  'removed',
  'door desk player removal automatically marks Rally player as removed'
);

-- 19: Public watch board hides audit_log and paid flags
select public.get_public_rally_watch('rc-club', '44444444-1000-0000-0000-000000000001') as pub_watch \gset
select is(
  jsonb_array_length((:'pub_watch'::jsonb) -> 'audit_log'),
  0,
  'public watch board never exposes internal audit_log'
);

-- 20-24: Denied-access checks for non-manager club member
select set_config('request.jwt.claims', json_build_object('sub', '11111111-1000-0000-0000-000000000002', 'role', 'authenticated')::text, true);

select throws_ok(
  format($q$select public.rally_set_player_attendance('%s'::uuid, 'offline')$q$, :'bob_id'),
  '42501',
  'You do not have permission to run Rally for this session',
  'non-manager member cannot change Rally player attendance'
);
select throws_ok(
  $q$select public.rally_add_player('44444444-1000-0000-0000-000000000001', jsonb_build_object('guest_name','Intruder'))$q$,
  '42501',
  'You do not have permission to run Rally for this session',
  'non-manager member cannot add Rally players'
);
select throws_ok(
  format($q$select public.rally_edit_player('%s'::uuid, 'Hacked Name')$q$, :'bob_id'),
  '42501',
  'You do not have permission to run Rally for this session',
  'non-manager member cannot edit Rally player names'
);
select throws_ok(
  format($q$select public.rally_remove_player('%s'::uuid, 'nope')$q$, :'bob_id'),
  '42501',
  'You do not have permission to run Rally for this session',
  'non-manager member cannot remove Rally players'
);
select throws_ok(
  format($q$select public.rally_swap_match_player('%s'::uuid, '%s'::uuid, '%s'::uuid, false)$q$, :'match1_id', :'cara_id', :'dan_id'),
  '42501',
  'You do not have permission to run Rally for this session',
  'non-manager member cannot swap players in a Rally match'
);
select is(
  (select count(*)::integer from public.open_play_rally_audit_log),
  0,
  'RLS blocks direct authenticated reads of open_play_rally_audit_log'
);

select * from finish();
rollback;
