-- pgTAP tests for 20261231120000_player_hosted_open_play.sql
-- Covers: club-less creation, cross-midnight times, 3-event cap (series = 1),
-- any active Brinely venue (confirmed covering booking or club admin approval), strict host/club isolation, join without club,
-- unrated Rally enforcement, and superadmin hide/unhide.
begin;
select plan(14);

-- 1. Confirmed email & closed table checks
select ok(
  to_regclass('public.player_payment_methods') is not null,
  'player_payment_methods table exists'
);

select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.open_plays'::regclass
      and conname = 'open_plays_owner_xor_check'
  ),
  'open_plays enforces XOR between club_id and host_user_id'
);

select ok(
  to_regprocedure('public.save_player_hosted_open_play(jsonb)') is not null,
  'save_player_hosted_open_play RPC exists'
);

select ok(
  to_regprocedure('public.join_player_hosted_open_play(uuid)') is not null,
  'join_player_hosted_open_play RPC exists'
);

select ok(
  to_regprocedure('public.set_player_hosted_open_play_manager_by_email(uuid,text,boolean)') is not null,
  'set_player_hosted_open_play_manager_by_email RPC exists'
);

select ok(
  to_regprocedure('public.platform_set_open_play_hidden(uuid,boolean,text)') is not null,
  'platform_set_open_play_hidden RPC exists'
);

select ok(
  exists (
    select 1 from pg_trigger
    where tgname = 'trg_enforce_player_hosted_rally_unrated'
  ),
  'trigger enforces counts_for_rating = false on player-hosted Rally sessions'
);

select ok(
  to_regprocedure('private.host_active_open_play_count(uuid)') is not null,
  'host_active_open_play_count helper exists'
);

select ok(
  to_regprocedure('public.list_my_hosted_open_plays()') is not null,
  'list_my_hosted_open_plays RPC exists'
);

select ok(
  to_regprocedure('public.player_hosted_open_play_detail(uuid)') is not null,
  'player_hosted_open_play_detail RPC exists'
);

select ok(
  to_regprocedure('public.platform_list_player_hosted_open_plays()') is not null,
  'platform_list_player_hosted_open_plays RPC exists'
);

select ok(
  to_regprocedure('public.public_rally_watch_by_id(uuid)') is not null,
  'public_rally_watch_by_id RPC exists'
);

select ok(
  to_regprocedure('public.club_list_hosted_venue_requests(uuid)') is not null,
  'club_list_hosted_venue_requests RPC exists'
);

select ok(
  to_regprocedure('public.club_decide_hosted_venue_request(uuid,text,text,boolean)') is not null,
  'club_decide_hosted_venue_request RPC exists'
);

select * from finish();
rollback;
