-- Part 1 of 5: Rally setup rules (Random Rotation, court count + courts in use,
-- scoring type, custom points 1–50, win by 1 / win by 2, per-game rule snapshotting,
-- and "Ended early" confirmation).
--
-- Additive and PR #100 compatible:
--   * Reads open_play_court_ids from public.open_play_courts when present (PR #100),
--     falling back to public.open_plays.court_id otherwise.
--   * Relaxes scoring_target check on open_play_rally_sessions to 1..50.
--   * Snapshots target_points, team_size, live_scoring_mode, and live_win_by_two on
--     every new open_play_rally_matches row so running games keep the rules they started with.
--   * Enforces target + win-by-1/win-by-2 on both typed and live final scores unless
--     p_ended_early = true (higher score wins; ties always rejected).
--   * Leaves tournament scoring untouched.

-- 0. Prerequisites
do $$
begin
  if to_regclass('public.open_play_rally_sessions') is null
     or to_regclass('public.open_play_rally_matches') is null
     or to_regprocedure('private.rally_payload(uuid, boolean)') is null
     or to_regprocedure('public.rally_start_or_update(uuid, jsonb)') is null
     or to_regprocedure('public.rally_create_matches(uuid, jsonb)') is null
     or to_regprocedure('public.rally_record_score(uuid, integer, integer)') is null
     or to_regprocedure('public.rally_finalize_live_match(uuid)') is null then
    raise exception 'Required prerequisites missing before 20261231100000_rally_setup_rules_and_ended_early.sql';
  end if;
end;
$$;

-- 1. Session & match schema extensions
alter table public.open_play_rally_sessions
  drop constraint if exists open_play_rally_target_check;

alter table public.open_play_rally_sessions
  add constraint open_play_rally_target_check check (scoring_target between 1 and 50);

alter table public.open_play_rally_sessions
  add column if not exists court_count smallint not null default 1
    constraint open_play_rally_court_count_check check (court_count between 1 and 24),
  add column if not exists scoring_mode text not null default 'side_out'
    constraint open_play_rally_scoring_mode_check check (scoring_mode in ('side_out', 'rally')),
  add column if not exists win_by_two boolean not null default true;

update public.open_play_rally_sessions
set court_count = greatest(1, least(coalesce(array_length(court_ids, 1), 1), 24))::smallint
where court_count = 1
  and coalesce(array_length(court_ids, 1), 0) > 1;

alter table public.open_play_rally_matches
  add column if not exists target_points smallint not null default 11
    constraint open_play_rally_matches_target_check check (target_points between 1 and 50),
  add column if not exists team_size smallint not null default 2
    constraint open_play_rally_matches_team_size_check check (team_size in (1, 2)),
  add column if not exists ended_early boolean not null default false;

update public.open_play_rally_matches m
set target_points = greatest(1, least(rs.scoring_target, 50))::smallint,
    team_size = case when rs.team_size = 1 then 1 else 2 end::smallint
from public.open_play_rally_sessions rs
where rs.id = m.rally_session_id;

-- 2. Private score rule helper
create or replace function private.rally_score_meets_rules(
  p_score_a integer,
  p_score_b integer,
  p_target integer,
  p_win_by_two boolean
)
returns boolean
language sql immutable security definer set search_path = ''
as $$
  select p_score_a is not null
     and p_score_b is not null
     and p_score_a <> p_score_b
     and greatest(p_score_a, p_score_b) >= coalesce(p_target, 11)
     and (case when coalesce(p_win_by_two, true) then abs(p_score_a - p_score_b) >= 2 else true end);
$$;

-- 3. Update private.rally_payload (adds open_play_court_ids, session rules, match snapshots)
create or replace function private.rally_payload(p_open_play_id uuid, p_public boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_club jsonb;
  v_rs public.open_play_rally_sessions;
  v_courts jsonb;
  v_open_play_court_ids uuid[] := array[]::uuid[];
  v_players jsonb;
  v_matches jsonb;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club from public.clubs c where c.id = v_op.club_id;

  select * into v_rs from public.open_play_rally_sessions rs where rs.open_play_id = v_op.id;

  if to_regclass('public.open_play_courts') is not null then
    execute
      'select coalesce(array_agg(opc.court_id order by opc.position asc, opc.created_at asc), array[]::uuid[])
       from public.open_play_courts opc
       where opc.open_play_id = $1 and opc.club_id = $2'
      into v_open_play_court_ids
      using v_op.id, v_op.club_id;
  end if;
  if coalesce(array_length(v_open_play_court_ids, 1), 0) = 0 and v_op.court_id is not null then
    v_open_play_court_ids := array[v_op.court_id];
  end if;

  select coalesce((
    select jsonb_agg(jsonb_build_object('id', ct.id, 'name', ct.name, 'status', ct.status::text) order by ct.name asc)
    from public.courts ct
    where ct.club_id = v_op.club_id
      and (v_op.venue_id is null or ct.venue_id = v_op.venue_id)
      and ct.status <> 'maintenance'::public.court_status
  ), '[]'::jsonb) into v_courts;

  if v_rs.id is null then
    return jsonb_build_object(
      'club', v_club,
      'open_play_id', v_op.id,
      'open_play_title', v_op.title,
      'start_at', v_op.start_at,
      'end_at', v_op.end_at,
      'session', null,
      'open_play_court_ids', to_jsonb(v_open_play_court_ids),
      'available_courts', v_courts,
      'players', '[]'::jsonb,
      'matches', '[]'::jsonb
    );
  end if;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', rp.id,
        'rally_session_id', rp.rally_session_id,
        'registration_id', case when p_public then null else rp.registration_id end,
        'member_id', case when p_public then null else rp.member_id end,
        'user_id', case when p_public then null else rp.user_id end,
        'display_name', case when p_public then rp.public_display_name else rp.display_name end,
        'public_display_name', rp.public_display_name,
        'photo_path', rp.photo_path,
        'skill_rating', case when p_public then null else rp.skill_rating end,
        'is_active', rp.is_active,
        'games_played', rp.games_played,
        'wins', rp.wins,
        'losses', rp.losses,
        'points_for', rp.points_for,
        'points_against', rp.points_against,
        'score_diff', rp.points_for - rp.points_against,
        'point_ratio', private.point_ratio_value(rp.points_for, rp.points_against),
        'win_streak', rp.win_streak,
        'last_played_round', rp.last_played_round
      )
      order by
        rp.wins desc,
        (rp.points_for - rp.points_against) desc,
        private.point_ratio_sort_key(rp.points_for, rp.points_against) desc,
        rp.points_for desc,
        rp.games_played asc,
        rp.display_name asc
    )
    from public.open_play_rally_players rp
    where rp.rally_session_id = v_rs.id
  ), '[]'::jsonb) into v_players;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'rally_session_id', m.rally_session_id,
        'round_number', m.round_number,
        'court_id', m.court_id,
        'court_name', m.court_name,
        'status', m.status,
        'team_a_player_ids', to_jsonb(m.team_a_player_ids),
        'team_b_player_ids', to_jsonb(m.team_b_player_ids),
        'score_a', m.score_a,
        'score_b', m.score_b,
        'winner_side', m.winner_side,
        'started_at', m.started_at,
        'completed_at', m.completed_at,
        'live_scoring_mode', m.live_scoring_mode,
        'live_win_by_two', m.live_win_by_two,
        'live_score_a', m.live_score_a,
        'live_score_b', m.live_score_b,
        'live_serving_side', m.live_serving_side,
        'live_server_number', m.live_server_number,
        'live_history_count', jsonb_array_length(coalesce(m.live_history, '[]'::jsonb)),
        'live_started_at', m.live_started_at,
        'live_updated_at', m.live_updated_at,
        'target_points', m.target_points,
        'team_size', m.team_size,
        'ended_early', m.ended_early
      )
      order by case when m.status = 'playing' then 0 else 1 end, m.started_at desc, m.id desc
    )
    from public.open_play_rally_matches m
    where m.rally_session_id = v_rs.id
      and (not p_public or m.status <> 'voided')
  ), '[]'::jsonb) into v_matches;

  return jsonb_build_object(
    'club', v_club,
    'open_play_id', v_op.id,
    'open_play_title', v_op.title,
    'start_at', v_op.start_at,
    'end_at', v_op.end_at,
    'session', jsonb_build_object(
      'id', v_rs.id,
      'club_id', v_rs.club_id,
      'open_play_id', v_rs.open_play_id,
      'mode', v_rs.mode,
      'team_size', v_rs.team_size,
      'scoring_mode', v_rs.scoring_mode,
      'scoring_target', v_rs.scoring_target,
      'win_by_two', v_rs.win_by_two,
      'kotc_streak_cap', v_rs.kotc_streak_cap,
      'skill_balanced', v_rs.skill_balanced,
      'court_count', v_rs.court_count,
      'court_ids', to_jsonb(v_rs.court_ids),
      'status', v_rs.status,
      'counts_for_rating', v_rs.counts_for_rating,
      'started_at', v_rs.started_at,
      'ended_at', v_rs.ended_at
    ),
    'open_play_court_ids', to_jsonb(v_open_play_court_ids),
    'available_courts', v_courts,
    'players', v_players,
    'matches', v_matches
  );
end;
$$;

-- 4. Update public.rally_start_or_update
create or replace function public.rally_start_or_update(p_open_play_id uuid, p_config jsonb default '{}'::jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_mode text := coalesce(nullif(btrim(coalesce(p_config ->> 'mode', '')), ''), 'fair_rotation');
  v_team_size smallint := coalesce((p_config ->> 'team_size')::smallint, 2);
  v_scoring_mode text := lower(coalesce(nullif(btrim(coalesce(p_config ->> 'scoring_mode', '')), ''), 'side_out'));
  v_target integer := coalesce((p_config ->> 'scoring_target')::integer, 11);
  v_win_by_two boolean := coalesce((p_config ->> 'win_by_two')::boolean, true);
  v_cap smallint := coalesce((p_config ->> 'kotc_streak_cap')::smallint, 3);
  v_balanced boolean := coalesce((p_config ->> 'skill_balanced')::boolean, false);
  v_rated boolean := coalesce((p_config ->> 'counts_for_rating')::boolean, true);
  v_court_ids uuid[] := array[]::uuid[];
  v_court_count integer;
  v_rs_id uuid;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id for update;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;
  if v_mode not in ('fair_rotation', 'king_of_the_court') then
    raise exception 'Invalid Rally mode' using errcode = '22023';
  end if;
  if v_team_size not in (1, 2) then
    raise exception 'Choose singles (1) or doubles (2)' using errcode = '22023';
  end if;
  if v_scoring_mode not in ('side_out', 'rally') then
    raise exception 'Choose side-out or rally scoring' using errcode = '22023';
  end if;
  if v_target < 1 or v_target > 50 then
    raise exception 'Points to win must be between 1 and 50' using errcode = '22023';
  end if;

  if jsonb_typeof(p_config -> 'court_ids') = 'array' then
    select coalesce(array_agg(x::uuid), array[]::uuid[]) into v_court_ids
    from jsonb_array_elements_text(p_config -> 'court_ids') x;
  end if;

  if array_length(v_court_ids, 1) is not null then
    if (
      select count(distinct c.id)
      from public.courts c
      where c.club_id = v_op.club_id
        and c.id = any(v_court_ids)
        and c.status <> 'maintenance'::public.court_status
    ) <> (select count(distinct x) from unnest(v_court_ids) x) then
      raise exception 'Selected courts must belong to this club and be available' using errcode = '22023';
    end if;
  end if;

  v_court_count := coalesce(
    (p_config ->> 'court_count')::integer,
    greatest(1, least(coalesce(array_length(v_court_ids, 1), 1), 24))
  );
  if v_court_count < 1 or v_court_count > 24 then
    raise exception 'Number of courts must be between 1 and 24' using errcode = '22023';
  end if;

  insert into public.open_play_rally_sessions (
    club_id, open_play_id, mode, team_size, scoring_mode, scoring_target, win_by_two,
    kotc_streak_cap, skill_balanced, court_count, court_ids, status, counts_for_rating, created_by
  )
  values (
    v_op.club_id, v_op.id, v_mode, v_team_size, v_scoring_mode, v_target::smallint, v_win_by_two,
    v_cap, v_balanced, v_court_count::smallint, v_court_ids, 'live', v_rated, auth.uid()
  )
  on conflict (open_play_id) do update
    set mode = excluded.mode,
        team_size = excluded.team_size,
        scoring_mode = excluded.scoring_mode,
        scoring_target = excluded.scoring_target,
        win_by_two = excluded.win_by_two,
        kotc_streak_cap = excluded.kotc_streak_cap,
        skill_balanced = excluded.skill_balanced,
        court_count = excluded.court_count,
        court_ids = excluded.court_ids,
        counts_for_rating = excluded.counts_for_rating,
        status = case when open_play_rally_sessions.status = 'completed' then 'live' else open_play_rally_sessions.status end,
        updated_at = now()
  returning id into v_rs_id;

  perform private.rally_sync_players_internal(v_rs_id, v_op.id);
  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_start_or_update',
      v_op.club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'rally_session_id', v_rs_id,
        'mode', v_mode,
        'scoring_mode', v_scoring_mode,
        'scoring_target', v_target,
        'win_by_two', v_win_by_two,
        'court_count', v_court_count
      )
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

-- 5. Update public.rally_create_matches (snapshot rules onto each new game)
create or replace function public.rally_create_matches(p_open_play_id uuid, p_matches jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_rs public.open_play_rally_sessions;
  v_item jsonb;
  v_round integer;
  v_court_id uuid;
  v_team_a uuid[];
  v_team_b uuid[];
  v_all_pids uuid[];
  v_server_num smallint;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id for update;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.open_play_id = v_op.id for update;
  if not found then
    raise exception 'Start Rally first' using errcode = 'P0002';
  end if;
  if v_rs.status <> 'live' then
    raise exception 'Rally session has ended; restart settings to add more games' using errcode = '22023';
  end if;

  select coalesce(max(m.round_number), 0) + 1 into v_round
  from public.open_play_rally_matches m where m.rally_session_id = v_rs.id;

  v_server_num := case when v_rs.scoring_mode = 'side_out' and v_rs.team_size = 2 then 2 else 1 end;

  for v_item in select * from jsonb_array_elements(coalesce(p_matches, '[]'::jsonb)) loop
    v_court_id := case
      when btrim(coalesce(v_item ->> 'court_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then btrim(v_item ->> 'court_id')::uuid
      else null
    end;
    if v_court_id is not null and not exists (
      select 1 from public.courts c
      where c.id = v_court_id and c.club_id = v_op.club_id and c.status <> 'maintenance'::public.court_status
    ) then
      raise exception 'Match court must belong to this club and be available' using errcode = '22023';
    end if;

    v_team_a := array(select jsonb_array_elements_text(coalesce(v_item -> 'team_a_player_ids', '[]'::jsonb))::uuid);
    v_team_b := array(select jsonb_array_elements_text(coalesce(v_item -> 'team_b_player_ids', '[]'::jsonb))::uuid);
    if coalesce(array_length(v_team_a, 1), 0) <> v_rs.team_size
       or coalesce(array_length(v_team_b, 1), 0) <> v_rs.team_size then
      raise exception 'Each team must have exactly % player(s)', v_rs.team_size using errcode = '22023';
    end if;

    v_all_pids := v_team_a || v_team_b;
    if (select count(distinct x) from unnest(v_all_pids) x) <> array_length(v_all_pids, 1) then
      raise exception 'Players cannot appear twice in the same match' using errcode = '22023';
    end if;
    if (
      select count(*)
      from public.open_play_rally_players rp
      where rp.rally_session_id = v_rs.id and rp.id = any(v_all_pids)
    ) <> array_length(v_all_pids, 1) then
      raise exception 'All match players must belong to this Rally session' using errcode = '22023';
    end if;

    insert into public.open_play_rally_matches (
      club_id, rally_session_id, round_number, court_id, court_name,
      status, team_a_player_ids, team_b_player_ids,
      live_scoring_mode, live_win_by_two, live_server_number,
      target_points, team_size, ended_early
    )
    values (
      v_op.club_id,
      v_rs.id,
      coalesce((v_item ->> 'round_number')::integer, v_round),
      v_court_id,
      coalesce(nullif(private.tidy_name(v_item ->> 'court_name'), ''), 'Court'),
      'playing',
      v_team_a,
      v_team_b,
      v_rs.scoring_mode,
      v_rs.win_by_two,
      v_server_num,
      v_rs.scoring_target,
      v_rs.team_size,
      false
    );
  end loop;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_create_matches',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'rally_session_id', v_rs.id, 'count', jsonb_array_length(coalesce(p_matches, '[]'::jsonb)))
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

-- 6. Update live scoring RPCs to respect snapshotted match rules
create or replace function public.rally_start_live_scoring(
  p_match_id uuid,
  p_scoring_mode text default null,
  p_win_by_two boolean default null,
  p_serving_side text default 'a'
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_mode text;
  v_serve text := lower(btrim(coalesce(p_serving_side, 'a')));
  v_win2 boolean;
  v_server_num smallint;
begin
  if v_serve not in ('a', 'b') then
    raise exception 'Choose Team A or Team B to serve first' using errcode = '22023';
  end if;

  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to score Rally matches' using errcode = '42501';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Only an active game can start live scoring' using errcode = '22023';
  end if;
  if v_m.live_started_at is not null and (v_m.live_score_a > 0 or v_m.live_score_b > 0) then
    raise exception 'This game already has a live score. Reset it first to start again.' using errcode = '22023';
  end if;

  v_mode := lower(btrim(coalesce(nullif(p_scoring_mode, ''), v_m.live_scoring_mode, v_rs.scoring_mode, 'side_out')));
  if v_mode not in ('rally', 'side_out') then
    raise exception 'Choose rally or side-out scoring' using errcode = '22023';
  end if;
  v_win2 := coalesce(p_win_by_two, v_m.live_win_by_two, v_rs.win_by_two, true);
  v_server_num := case when v_mode = 'side_out' and v_m.team_size = 2 then 2 else 1 end;

  update public.open_play_rally_matches
  set live_scoring_mode = v_mode,
      live_win_by_two = v_win2,
      live_score_a = 0,
      live_score_b = 0,
      live_serving_side = v_serve,
      live_server_number = v_server_num,
      live_history = '[]'::jsonb,
      live_started_at = clock_timestamp(),
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = v_m.id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_live_start',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id, 'scoring_mode', v_mode)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_record_live_point(
  p_match_id uuid,
  p_action text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_a integer;
  v_b integer;
  v_serve text;
  v_server smallint;
  v_history jsonb;
  v_snapshot jsonb;
begin
  if v_action not in ('rally_a', 'rally_b', 'point_a', 'point_b', 'switch_serve') then
    raise exception 'Unknown live score action' using errcode = '22023';
  end if;

  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to score Rally matches' using errcode = '42501';
  end if;
  if v_m.status <> 'playing' or v_m.live_started_at is null then
    raise exception 'Start live scoring before updating the score' using errcode = '22023';
  end if;

  v_a := v_m.live_score_a;
  v_b := v_m.live_score_b;
  v_serve := v_m.live_serving_side;
  v_server := v_m.live_server_number;
  v_history := coalesce(v_m.live_history, '[]'::jsonb);

  v_snapshot := jsonb_build_object(
    'a', v_a,
    'b', v_b,
    'serving_side', v_serve,
    'server_number', v_server
  );

  if v_action = 'rally_a' then
    if v_m.live_scoring_mode = 'rally' then
      v_a := v_a + 1;
      v_serve := 'a';
      v_server := 1;
    else
      if v_serve = 'a' then
        v_a := v_a + 1;
      elsif v_m.team_size = 2 and v_server = 1 then
        v_server := 2;
      else
        v_serve := 'a';
        v_server := 1;
      end if;
    end if;
  elsif v_action = 'rally_b' then
    if v_m.live_scoring_mode = 'rally' then
      v_b := v_b + 1;
      v_serve := 'b';
      v_server := 1;
    else
      if v_serve = 'b' then
        v_b := v_b + 1;
      elsif v_m.team_size = 2 and v_server = 1 then
        v_server := 2;
      else
        v_serve := 'b';
        v_server := 1;
      end if;
    end if;
  elsif v_action = 'point_a' then
    v_a := v_a + 1;
  elsif v_action = 'point_b' then
    v_b := v_b + 1;
  elsif v_action = 'switch_serve' then
    if v_m.live_scoring_mode = 'side_out' and v_m.team_size = 2 then
      if v_serve = 'a' and v_server = 1 then
        v_server := 2;
      elsif v_serve = 'a' and v_server = 2 then
        v_serve := 'b';
        v_server := 1;
      elsif v_serve = 'b' and v_server = 1 then
        v_server := 2;
      else
        v_serve := 'a';
        v_server := 1;
      end if;
    else
      v_serve := case when v_serve = 'a' then 'b' else 'a' end;
      v_server := 1;
    end if;
  end if;

  if v_a > 99 or v_b > 99 then
    raise exception 'Scores must be between 0 and 99' using errcode = '22023';
  end if;

  v_history := v_history || jsonb_build_array(v_snapshot);
  if jsonb_array_length(v_history) > 200 then
    v_history := v_history - 0;
  end if;

  update public.open_play_rally_matches
  set live_score_a = v_a::smallint,
      live_score_b = v_b::smallint,
      live_serving_side = v_serve,
      live_server_number = v_server,
      live_history = v_history,
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = v_m.id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_live_point',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id, 'action', v_action)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_reset_live_score(p_match_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_server_num smallint;
begin
  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to score Rally matches' using errcode = '42501';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Only an active game can reset live scoring' using errcode = '22023';
  end if;

  v_server_num := case when v_m.live_scoring_mode = 'side_out' and v_m.team_size = 2 then 2 else 1 end;

  update public.open_play_rally_matches
  set live_score_a = 0,
      live_score_b = 0,
      live_server_number = v_server_num,
      live_history = '[]'::jsonb,
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = v_m.id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_live_reset',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

-- 7. Replace rally_record_score (3-arg -> 4-arg) & rally_finalize_live_match (1-arg -> 2-arg)
drop function if exists public.rally_finalize_live_match(uuid);
drop function if exists public.rally_record_score(uuid, integer, integer);

create or replace function public.rally_record_score(
  p_match_id uuid,
  p_score_a integer,
  p_score_b integer,
  p_ended_early boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_winner text;
  v_ended_early boolean := false;
  v_meets_rules boolean;
  v_users_a uuid[];
  v_users_b uuid[];
begin
  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to score Rally matches' using errcode = '42501';
  end if;
  if v_m.status = 'voided' then
    raise exception 'Cannot score a voided match' using errcode = '22023';
  end if;
  if p_score_a is null or p_score_b is null or p_score_a < 0 or p_score_b < 0 or p_score_a > 99 or p_score_b > 99 then
    raise exception 'Scores must be between 0 and 99' using errcode = '22023';
  end if;
  if p_score_a = p_score_b then
    raise exception 'Games cannot end in a tie' using errcode = '22023';
  end if;

  v_meets_rules := private.rally_score_meets_rules(p_score_a, p_score_b, v_m.target_points, v_m.live_win_by_two);
  if not v_meets_rules then
    if not coalesce(p_ended_early, false) then
      if greatest(p_score_a, p_score_b) < v_m.target_points then
        raise exception 'Neither team reached % points yet (%–%). Save as Ended early?', v_m.target_points, p_score_a, p_score_b
          using errcode = '22023';
      else
        raise exception 'This game is Win by 2 to % — %–% needs a 2-point lead. Save as Ended early?', v_m.target_points, p_score_a, p_score_b
          using errcode = '22023';
      end if;
    end if;
    v_ended_early := true;
  end if;

  v_winner := case when p_score_a > p_score_b then 'a' else 'b' end;

  update public.open_play_rally_matches
  set status = 'completed',
      score_a = p_score_a,
      score_b = p_score_b,
      winner_side = v_winner,
      ended_early = v_ended_early,
      completed_at = now(),
      recorded_by = auth.uid()
  where id = v_m.id;

  perform private.rally_recompute_standings(v_rs.id);

  if v_rs.counts_for_rating and v_m.status = 'playing' then
    select coalesce(array_agg(rp.user_id), array[]::uuid[]) into v_users_a
    from public.open_play_rally_players rp
    where rp.id = any(v_m.team_a_player_ids) and rp.user_id is not null;

    select coalesce(array_agg(rp.user_id), array[]::uuid[]) into v_users_b
    from public.open_play_rally_players rp
    where rp.id = any(v_m.team_b_player_ids) and rp.user_id is not null;

    perform private.apply_rated_match_outcome(
      v_users_a,
      v_users_b,
      v_winner,
      v_rs.mode = 'king_of_the_court',
      now()
    );
  end if;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_record_score',
      v_op.club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'match_id', v_m.id,
        'score_a', p_score_a,
        'score_b', p_score_b,
        'ended_early', v_ended_early
      )
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_finalize_live_match(
  p_match_id uuid,
  p_ended_early boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
begin
  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to score Rally matches' using errcode = '42501';
  end if;
  if v_m.status <> 'playing' or v_m.live_started_at is null then
    raise exception 'Start live scoring before finishing this game' using errcode = '22023';
  end if;
  if v_m.live_score_a = v_m.live_score_b then
    raise exception 'Games cannot end in a tie' using errcode = '22023';
  end if;

  return public.rally_record_score(
    v_m.id,
    v_m.live_score_a::integer,
    v_m.live_score_b::integer,
    coalesce(p_ended_early, false)
  );
end;
$$;

-- 8. Ownership and privileges
alter function private.rally_score_meets_rules(integer, integer, integer, boolean) owner to postgres;
revoke all on function private.rally_score_meets_rules(integer, integer, integer, boolean) from public, anon, authenticated, service_role;

alter function private.rally_payload(uuid, boolean) owner to postgres;
revoke all on function private.rally_payload(uuid, boolean) from public, anon, authenticated, service_role;

alter function public.rally_start_or_update(uuid, jsonb) owner to postgres;
revoke all on function public.rally_start_or_update(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_start_or_update(uuid, jsonb) to authenticated;

alter function public.rally_create_matches(uuid, jsonb) owner to postgres;
revoke all on function public.rally_create_matches(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_create_matches(uuid, jsonb) to authenticated;

alter function public.rally_start_live_scoring(uuid, text, boolean, text) owner to postgres;
revoke all on function public.rally_start_live_scoring(uuid, text, boolean, text) from public, anon, service_role;
grant execute on function public.rally_start_live_scoring(uuid, text, boolean, text) to authenticated;

alter function public.rally_record_live_point(uuid, text) owner to postgres;
revoke all on function public.rally_record_live_point(uuid, text) from public, anon, service_role;
grant execute on function public.rally_record_live_point(uuid, text) to authenticated;

alter function public.rally_reset_live_score(uuid) owner to postgres;
revoke all on function public.rally_reset_live_score(uuid) from public, anon, service_role;
grant execute on function public.rally_reset_live_score(uuid) to authenticated;

alter function public.rally_record_score(uuid, integer, integer, boolean) owner to postgres;
revoke all on function public.rally_record_score(uuid, integer, integer, boolean) from public, anon, service_role;
grant execute on function public.rally_record_score(uuid, integer, integer, boolean) to authenticated;

alter function public.rally_finalize_live_match(uuid, boolean) owner to postgres;
revoke all on function public.rally_finalize_live_match(uuid, boolean) from public, anon, service_role;
grant execute on function public.rally_finalize_live_match(uuid, boolean) to authenticated;
