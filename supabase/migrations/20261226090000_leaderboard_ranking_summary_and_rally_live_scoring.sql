-- Client update: Running ranking summary (Wins -> Points Diff -> Points Ratio)
-- across Club Leaderboard, Tournaments, and Open Play Rally, plus Open Play
-- live point-by-point scoring with 1st/2nd server tracking.
--
-- Safety & invariants:
--   * Strictly additive columns on public.open_play_rally_matches; no table drops or rewrites.
--   * Every new FK has a covering index; every function sets search_path = ''.
--   * private.tournament_team_standings_rows preserves its exact RETURNS TABLE signature.
--   * private.tournament_detail_payload preserves all fields/payment QR gating from 20261224070000.
--   * public.rally_finalize_live_match delegates to public.rally_record_score so standings,
--     season ratings (20261224140000), and superadmin audit remain single-sourced.

do $$
begin
  if to_regclass('public.open_play_rally_matches') is null
     or to_regclass('public.club_matches') is null
     or to_regclass('public.club_tournament_matches') is null
     or to_regprocedure('private.can_manage_open_play_session(uuid, uuid, uuid)') is null
     or to_regprocedure('private.apply_rated_match_outcome(uuid[], uuid[], text, boolean, timestamptz)') is null
     or to_regprocedure('public.rally_record_score(uuid, integer, integer)') is null then
    raise exception 'Required prerequisites missing before 20261226090000_leaderboard_ranking_summary_and_rally_live_scoring.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Shared point-ratio helpers
-- ---------------------------------------------------------------------------

create or replace function private.point_ratio_value(
  p_for integer,
  p_against integer
)
returns numeric
language sql immutable security definer set search_path = ''
as $$
  select case
    when coalesce(p_against, 0) > 0 then round(coalesce(p_for, 0)::numeric / p_against::numeric, 2)
    else null
  end;
$$;

create or replace function private.point_ratio_sort_key(
  p_for integer,
  p_against integer
)
returns numeric
language sql immutable security definer set search_path = ''
as $$
  select case
    when coalesce(p_against, 0) > 0 then coalesce(p_for, 0)::numeric / p_against::numeric
    when coalesce(p_for, 0) > 0 then 999999999::numeric
    else -1::numeric
  end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Live scoring columns on public.open_play_rally_matches
-- ---------------------------------------------------------------------------

alter table public.open_play_rally_matches
  add column if not exists live_scoring_mode text not null default 'side_out'
    constraint open_play_rally_matches_live_mode_check
      check (live_scoring_mode in ('rally', 'side_out')),
  add column if not exists live_win_by_two boolean not null default true,
  add column if not exists live_score_a smallint not null default 0
    constraint open_play_rally_matches_live_score_a_check
      check (live_score_a between 0 and 99),
  add column if not exists live_score_b smallint not null default 0
    constraint open_play_rally_matches_live_score_b_check
      check (live_score_b between 0 and 99),
  add column if not exists live_serving_side text not null default 'a'
    constraint open_play_rally_matches_live_serve_side_check
      check (live_serving_side in ('a', 'b')),
  add column if not exists live_server_number smallint not null default 2
    constraint open_play_rally_matches_live_server_num_check
      check (live_server_number in (1, 2)),
  add column if not exists live_history jsonb not null default '[]'::jsonb,
  add column if not exists live_started_at timestamptz,
  add column if not exists live_updated_at timestamptz,
  add column if not exists live_scorer_id uuid references auth.users (id) on delete set null;

create index if not exists open_play_rally_matches_live_scorer
  on public.open_play_rally_matches (live_scorer_id);

-- ---------------------------------------------------------------------------
-- 3. Update private.rally_payload (Wins -> Diff -> Ratio + live scoring fields)
-- ---------------------------------------------------------------------------

create or replace function private.rally_payload(p_open_play_id uuid, p_public boolean default false)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_club jsonb;
  v_rs public.open_play_rally_sessions;
  v_courts jsonb;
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
        'live_updated_at', m.live_updated_at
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
      'scoring_target', v_rs.scoring_target,
      'kotc_streak_cap', v_rs.kotc_streak_cap,
      'skill_balanced', v_rs.skill_balanced,
      'court_ids', to_jsonb(v_rs.court_ids),
      'status', v_rs.status,
      'counts_for_rating', v_rs.counts_for_rating,
      'started_at', v_rs.started_at,
      'ended_at', v_rs.ended_at
    ),
    'available_courts', v_courts,
    'players', v_players,
    'matches', v_matches
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Open Play Rally live scoring RPCs
-- ---------------------------------------------------------------------------

create or replace function public.rally_start_live_scoring(
  p_match_id uuid,
  p_scoring_mode text default 'side_out',
  p_win_by_two boolean default true,
  p_serving_side text default 'a'
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_mode text := lower(btrim(coalesce(p_scoring_mode, 'side_out')));
  v_serve text := lower(btrim(coalesce(p_serving_side, 'a')));
  v_win2 boolean := coalesce(p_win_by_two, true);
  v_server_num smallint;
begin
  if v_mode not in ('rally', 'side_out') then
    raise exception 'Choose rally or side-out scoring' using errcode = '22023';
  end if;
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

  v_server_num := case when v_mode = 'side_out' and v_rs.team_size = 2 then 2 else 1 end;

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
      elsif v_rs.team_size = 2 and v_server = 1 then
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
      elsif v_rs.team_size = 2 and v_server = 1 then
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
    if v_m.live_scoring_mode = 'side_out' and v_rs.team_size = 2 then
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

create or replace function public.rally_undo_live_point(p_match_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_history jsonb;
  v_len integer;
  v_prev jsonb;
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
    raise exception 'Start live scoring before undoing a point' using errcode = '22023';
  end if;

  v_history := coalesce(v_m.live_history, '[]'::jsonb);
  v_len := jsonb_array_length(v_history);
  if v_len = 0 then
    raise exception 'Nothing to undo' using errcode = '22023';
  end if;

  v_prev := v_history -> (v_len - 1);
  v_history := v_history - (v_len - 1);

  update public.open_play_rally_matches
  set live_score_a = coalesce((v_prev ->> 'a')::smallint, 0),
      live_score_b = coalesce((v_prev ->> 'b')::smallint, 0),
      live_serving_side = coalesce(v_prev ->> 'serving_side', 'a'),
      live_server_number = coalesce((v_prev ->> 'server_number')::smallint, 1),
      live_history = v_history,
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = v_m.id;

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_live_undo',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id)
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

  v_server_num := case when v_m.live_scoring_mode = 'side_out' and v_rs.team_size = 2 then 2 else 1 end;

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

create or replace function public.rally_finalize_live_match(p_match_id uuid)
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

  -- Delegate to public.rally_record_score so standings, season ratings, and audit stay single-sourced.
  return public.rally_record_score(v_m.id, v_m.live_score_a::integer, v_m.live_score_b::integer);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Update private.club_leaderboard_payload (Wins -> Diff -> Ratio + PF/PA)
-- ---------------------------------------------------------------------------

create or replace function private.club_leaderboard_payload(
  p_club_id uuid,
  p_period text,
  p_format text,
  p_limit integer,
  p_include_voided boolean,
  p_my_member_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_period text := lower(btrim(coalesce(p_period, 'month')));
  v_format text := lower(btrim(coalesce(p_format, 'all')));
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_since timestamptz := null;
  v_club jsonb;
  v_entries jsonb;
  v_recent jsonb;
  v_my_entry jsonb;
  v_total_players integer := 0;
  v_total_matches integer := 0;
begin
  if v_period not in ('month', 'all') then
    raise exception 'Invalid leaderboard period' using errcode = '22023';
  end if;
  if v_format not in ('all', 'doubles', 'singles') then
    raise exception 'Invalid match format' using errcode = '22023';
  end if;
  if v_period = 'month' then
    v_since := date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  with scoped_completed as (
    select m.*
    from public.club_matches m
    where m.club_id = p_club_id
      and m.status = 'completed'
      and (v_since is null or m.played_at >= v_since)
      and (v_format = 'all' or m.format = v_format)
  ),
  player_games as (
    select
      mp.member_id,
      (m.winner_side = mp.side) as won,
      case
        when m.score_a is null or m.score_b is null then 0
        when mp.side = 'a' then m.score_a
        else m.score_b
      end as pf,
      case
        when m.score_a is null or m.score_b is null then 0
        when mp.side = 'a' then m.score_b
        else m.score_a
      end as pa,
      case
        when m.score_a is null or m.score_b is null then 0
        when mp.side = 'a' then m.score_a - m.score_b
        else m.score_b - m.score_a
      end as diff,
      row_number() over (partition by mp.member_id order by m.played_at desc, m.created_at desc, m.id desc) as rn
    from scoped_completed m
    join public.club_match_players mp on mp.club_id = m.club_id and mp.match_id = m.id
  ),
  latest_outcomes as (
    select member_id, won as first_won
    from player_games
    where rn = 1
  ),
  streak_breaks as (
    select pg.member_id, min(pg.rn) as break_rn
    from player_games pg
    join latest_outcomes lo on lo.member_id = pg.member_id
    where pg.won <> lo.first_won
    group by pg.member_id
  ),
  agg as (
    select
      pg.member_id,
      count(*) filter (where pg.won)::integer as wins,
      count(*) filter (where not pg.won)::integer as losses,
      count(*)::integer as games_played,
      (count(*) filter (where pg.won) * 3 + count(*) filter (where not pg.won))::integer as points,
      coalesce(sum(pg.pf), 0)::integer as points_for,
      coalesce(sum(pg.pa), 0)::integer as points_against,
      coalesce(sum(pg.diff), 0)::integer as score_diff,
      case
        when lo.first_won then coalesce(sb.break_rn - 1, count(*))::integer
        else -coalesce(sb.break_rn - 1, count(*))::integer
      end as streak
    from player_games pg
    join latest_outcomes lo on lo.member_id = pg.member_id
    left join streak_breaks sb on sb.member_id = pg.member_id
    group by pg.member_id, lo.first_won, sb.break_rn
  ),
  ranked as (
    select
      row_number() over (
        order by
          a.wins desc,
          a.score_diff desc,
          private.point_ratio_sort_key(a.points_for, a.points_against) desc,
          a.points_for desc,
          a.games_played desc,
          lower(mem.full_name) asc,
          mem.id asc
      )::integer as rank,
      mem.id as member_id,
      mem.full_name,
      prof.nickname,
      prof.photo_path,
      a.points,
      a.wins,
      a.losses,
      a.games_played,
      round((a.wins::numeric * 100.0) / greatest(a.games_played, 1))::integer as win_pct,
      a.points_for,
      a.points_against,
      a.score_diff,
      private.point_ratio_value(a.points_for, a.points_against) as point_ratio,
      a.streak
    from agg a
    join public.members mem on mem.club_id = p_club_id and mem.id = a.member_id
    left join public.profiles prof on prof.id = mem.user_id
  )
  select
    count(*)::integer,
    coalesce((
      select jsonb_agg(to_jsonb(r) order by r.rank)
      from ranked r
      where r.rank <= v_limit
    ), '[]'::jsonb),
    (
      select to_jsonb(r)
      from ranked r
      where p_my_member_id is not null and r.member_id = p_my_member_id
      limit 1
    )
  into v_total_players, v_entries, v_my_entry
  from ranked;

  select count(*)::integer
  into v_total_matches
  from public.club_matches m
  where m.club_id = p_club_id
    and m.status = 'completed'
    and (v_since is null or m.played_at >= v_since)
    and (v_format = 'all' or m.format = v_format);

  select coalesce((
    select jsonb_agg(private.club_match_json(m.id) order by m.played_at desc, m.created_at desc, m.id desc)
    from (
      select m.id, m.played_at, m.created_at
      from public.club_matches m
      where m.club_id = p_club_id
        and (p_include_voided or m.status = 'completed')
        and (v_since is null or m.played_at >= v_since)
        and (v_format = 'all' or m.format = v_format)
      order by m.played_at desc, m.created_at desc, m.id desc
      limit 25
    ) m
  ), '[]'::jsonb)
  into v_recent;

  return jsonb_build_object(
    'club', v_club,
    'period', v_period,
    'format', v_format,
    'entries', coalesce(v_entries, '[]'::jsonb),
    'recent_matches', coalesce(v_recent, '[]'::jsonb),
    'total_players', coalesce(v_total_players, 0),
    'total_matches', coalesce(v_total_matches, 0),
    'my_member_id', p_my_member_id,
    'my_entry', v_my_entry
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Update tournament team/pool standings (Wins -> Diff -> Ratio; keep RETURNS TABLE intact)
-- ---------------------------------------------------------------------------

create or replace function private.tournament_team_standings_rows(
  p_club_id uuid,
  p_tournament_id uuid,
  p_pool_label text default null
)
returns table (
  rank integer,
  team_id uuid,
  seed integer,
  name text,
  pool_label text,
  is_withdrawn boolean,
  wins integer,
  losses integer,
  byes integer,
  games_played integer,
  win_pct integer,
  points_for integer,
  points_against integer,
  score_diff integer,
  points integer,
  players jsonb
)
language sql stable security definer set search_path = ''
as $$
  with match_sides as (
    select
      m.id as match_id,
      m.team_a_id as team_id,
      m.team_b_id as opp_id,
      (m.winner_side = 'a') as won,
      m.status as match_status,
      m.stage as match_stage,
      m.is_walkover,
      case
        when m.status = 'bye' then 0
        when m.is_walkover then 0
        when jsonb_typeof(m.set_scores) = 'array' and jsonb_array_length(m.set_scores) > 0 then
          coalesce((select sum((s ->> 'a')::integer) from jsonb_array_elements(m.set_scores) s), 0)
        else coalesce(m.score_a, 0)
      end as pf,
      case
        when m.status = 'bye' then 0
        when m.is_walkover then 0
        when jsonb_typeof(m.set_scores) = 'array' and jsonb_array_length(m.set_scores) > 0 then
          coalesce((select sum((s ->> 'b')::integer) from jsonb_array_elements(m.set_scores) s), 0)
        else coalesce(m.score_b, 0)
      end as pa
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and (p_pool_label is null or (m.stage = 'pool' and m.pool_label = p_pool_label))
      and (
        m.status = 'completed'
        or (m.status = 'bye' and m.stage = 'swiss' and m.team_a_id is not null)
      )
    union all
    select
      m.id as match_id,
      m.team_b_id as team_id,
      m.team_a_id as opp_id,
      (m.winner_side = 'b') as won,
      m.status as match_status,
      m.stage as match_stage,
      m.is_walkover,
      case
        when m.is_walkover then 0
        when jsonb_typeof(m.set_scores) = 'array' and jsonb_array_length(m.set_scores) > 0 then
          coalesce((select sum((s ->> 'b')::integer) from jsonb_array_elements(m.set_scores) s), 0)
        else coalesce(m.score_b, 0)
      end as pf,
      case
        when m.is_walkover then 0
        when jsonb_typeof(m.set_scores) = 'array' and jsonb_array_length(m.set_scores) > 0 then
          coalesce((select sum((s ->> 'a')::integer) from jsonb_array_elements(m.set_scores) s), 0)
        else coalesce(m.score_a, 0)
      end as pa
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and (p_pool_label is null or (m.stage = 'pool' and m.pool_label = p_pool_label))
      and m.status = 'completed'
      and m.team_b_id is not null
  ),
  agg as (
    select
      tt.id as team_id,
      tt.seed,
      tt.name,
      tt.pool_label,
      tt.is_withdrawn,
      tt.entry_1_id,
      tt.entry_2_id,
      tt.player_1_id,
      tt.player_2_id,
      coalesce(count(ms.match_id) filter (where ms.won), 0)::integer as wins,
      coalesce(count(ms.match_id) filter (where ms.match_id is not null and not ms.won), 0)::integer as losses,
      coalesce(count(ms.match_id) filter (where ms.match_status = 'bye'), 0)::integer as byes,
      coalesce(count(ms.match_id) filter (where ms.match_status = 'completed'), 0)::integer as games_played,
      coalesce(sum(ms.pf), 0)::integer as points_for,
      coalesce(sum(ms.pa), 0)::integer as points_against,
      coalesce(sum(ms.pf - ms.pa), 0)::integer as score_diff
    from public.club_tournament_teams tt
    left join match_sides ms on ms.team_id = tt.id
    where tt.club_id = p_club_id
      and tt.tournament_id = p_tournament_id
      and (p_pool_label is null or tt.pool_label = p_pool_label)
    group by tt.id
  )
  select
    row_number() over (
      order by
        a.is_withdrawn asc,
        a.wins desc,
        a.score_diff desc,
        private.point_ratio_sort_key(a.points_for, a.points_against) desc,
        a.points_for desc,
        a.seed asc,
        a.team_id asc
    )::integer as rank,
    a.team_id,
    a.seed,
    a.name,
    a.pool_label,
    a.is_withdrawn,
    a.wins,
    a.losses,
    a.byes,
    a.games_played,
    case when a.games_played = 0 then 0 else round((a.wins::numeric * 100.0) / a.games_played)::integer end as win_pct,
    a.points_for,
    a.points_against,
    a.score_diff,
    (a.wins * 3 + a.losses)::integer as points,
    coalesce((
      select jsonb_agg(private.entry_summary_json(s.entry_id) order by s.slot_num)
      from (
        select a.entry_1_id as entry_id, 1 as slot_num where a.entry_1_id is not null
        union all
        select a.entry_2_id as entry_id, 2 as slot_num where a.entry_2_id is not null
      ) s
    ), '[]'::jsonb) as players
  from agg a
  order by rank asc;
$$;

create or replace function private.tournament_team_standings_json(
  p_club_id uuid,
  p_tournament_id uuid,
  p_pool_label text default null
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(
      to_jsonb(r) || jsonb_build_object('point_ratio', private.point_ratio_value(r.points_for, r.points_against))
      order by r.rank
    )
    from private.tournament_team_standings_rows(p_club_id, p_tournament_id, p_pool_label) r
  ), '[]'::jsonb);
$$;

-- ---------------------------------------------------------------------------
-- 7. Update private.tournament_detail_payload (latest 20261224070000 body + PF/PA/Ratio sort)
-- ---------------------------------------------------------------------------

create or replace function private.tournament_detail_payload(
  p_club_id uuid,
  p_tournament_id uuid,
  p_my_member_id uuid default null,
  p_include_admin boolean default false
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_club jsonb;
  v_event jsonb := null;
  v_summary jsonb;
  v_players jsonb;
  v_entries jsonb;
  v_teams jsonb;
  v_matches jsonb;
  v_standings jsonb;
  v_team_standings jsonb;
  v_pool_standings jsonb := '[]'::jsonb;
  v_scorers jsonb := '[]'::jsonb;
  v_my_registration jsonb := null;
  v_payment_methods jsonb := '[]'::jsonb;
  v_registrations jsonb := '[]'::jsonb;
  v_total_rounds integer := 1;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club_id;

  if not found then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  if v_t.event_id is not null then
    v_event := private.event_summary_json(v_t.event_id);
  end if;

  v_summary := private.tournament_summary_json(p_tournament_id);

  select greatest(
    coalesce(
      max(m.round_number) filter (where m.stage in ('main', 'winners')),
      max(m.round_number),
      1
    ),
    1
  )::integer
  into v_total_rounds
  from public.club_tournament_matches m
  where m.tournament_id = p_tournament_id and m.club_id = p_club_id and m.status <> 'voided';

  select coalesce((
    select jsonb_agg(private.entry_summary_json(e.id) order by e.seed_order asc, e.created_at asc, e.id asc)
    from public.club_tournament_entries e
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_entries;

  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'entry_id', e.id,
      'member_id', e.member_id,
      'guest_name', e.guest_name,
      'is_guest', (e.member_id is null),
      'is_active', e.is_active,
      'full_name', coalesce(mem.full_name, e.guest_name, 'Guest'),
      'nickname', prof.nickname,
      'photo_path', prof.photo_path
    ) order by e.seed_order asc, lower(coalesce(mem.full_name, e.guest_name, '')), e.id asc)
    from public.club_tournament_entries e
    left join public.members mem on mem.club_id = e.club_id and mem.id = e.member_id
    left join public.profiles prof on prof.id = mem.user_id
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_players;

  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', tt.id,
      'seed', tt.seed,
      'name', tt.name,
      'pool_label', tt.pool_label,
      'is_withdrawn', tt.is_withdrawn,
      'entry_ids', array_remove(array[tt.entry_1_id, tt.entry_2_id], null),
      'players', coalesce((
        select jsonb_agg(private.entry_summary_json(slots.entry_id) order by slots.slot_num)
        from (
          select tt.entry_1_id as entry_id, 1 as slot_num where tt.entry_1_id is not null
          union all
          select tt.entry_2_id as entry_id, 2 as slot_num where tt.entry_2_id is not null
        ) slots
      ), '[]'::jsonb)
    ) order by tt.seed asc)
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id
  ), '[]'::jsonb)
  into v_teams;

  select coalesce((
    select jsonb_agg((jsonb_build_object(
      'id', m.id,
      'tournament_id', m.tournament_id,
      'round_number', m.round_number,
      'match_order', m.match_order,
      'stage', m.stage,
      'pool_label', m.pool_label,
      'round_label', private.tournament_match_label(
        v_t.format,
        m.stage,
        m.pool_label,
        m.round_number,
        case
          when m.stage = 'losers' then coalesce((
            select max(lm.round_number) from public.club_tournament_matches lm
            where lm.tournament_id = p_tournament_id and lm.stage = 'losers' and lm.status <> 'voided'
          ), m.round_number)
          else v_total_rounds
        end,
        m.match_order
      ),
      'court_id', m.court_id,
      'court_name', c.name,
      'team_a_id', m.team_a_id,
      'team_b_id', m.team_b_id,
      'team_a_name', ta.name,
      'team_b_name', tb.name,
      'team_a_seed', ta.seed,
      'team_b_seed', tb.seed,
      'team_a_players', coalesce((
        select jsonb_agg(private.entry_summary_json(u.entry_id) order by u.ord)
        from unnest(m.team_a_entry_ids) with ordinality as u(entry_id, ord)
      ), '[]'::jsonb),
      'team_b_players', coalesce((
        select jsonb_agg(private.entry_summary_json(u.entry_id) order by u.ord)
        from unnest(m.team_b_entry_ids) with ordinality as u(entry_id, ord)
      ), '[]'::jsonb),
      'status', m.status,
      'winner_side', m.winner_side,
      'score_a', m.score_a,
      'score_b', m.score_b,
      'set_scores', m.set_scores,
      'is_walkover', m.is_walkover,
      'match_meta', m.match_meta,
      'next_match_id', m.next_match_id,
      'next_match_side', m.next_match_side,
      'loser_next_match_id', m.loser_next_match_id,
      'loser_next_match_side', m.loser_next_match_side,
      'club_match_id', m.club_match_id,
      'completed_at', m.completed_at,
      'created_at', m.created_at
    ) || private.live_match_fields_json(m)) order by
      case m.stage
        when 'pool' then 0
        when 'winners' then 1
        when 'losers' then 2
        when 'main' then 3
        when 'third_place' then 4
        when 'grand_finals' then 5
        when 'grand_finals_reset' then 6
        else 7
      end,
      coalesce(m.pool_label, ''),
      m.round_number asc,
      m.match_order asc)
    from public.club_tournament_matches m
    left join public.courts c on c.id = m.court_id and c.club_id = m.club_id
    left join public.club_tournament_teams ta on ta.id = m.team_a_id and ta.club_id = m.club_id
    left join public.club_tournament_teams tb on tb.id = m.team_b_id and tb.club_id = m.club_id
    where m.club_id = p_club_id and m.tournament_id = p_tournament_id and m.status <> 'voided'
  ), '[]'::jsonb)
  into v_matches;

  with
  entries as (
    select e.id as entry_id
    from public.club_tournament_entries e
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
  ),
  completed as (
    select
      m.id, m.match_order, m.completed_at, m.created_at,
      m.winner_side, m.score_a, m.score_b, m.set_scores, m.is_walkover,
      m.team_a_entry_ids, m.team_b_entry_ids
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status = 'completed'
  ),
  entry_matches as (
    select
      mp_id as entry_id,
      (c.winner_side = side_label) as won,
      case
        when c.is_walkover then 0
        when jsonb_typeof(c.set_scores) = 'array' and jsonb_array_length(c.set_scores) > 0 then
          coalesce((
            select sum(
              case when side_label = 'a'
                then (s ->> 'a')::integer
                else (s ->> 'b')::integer
              end
            )::integer
            from jsonb_array_elements(c.set_scores) s
          ), 0)
        when c.score_a is null or c.score_b is null then 0
        when side_label = 'a' then c.score_a
        else c.score_b
      end as pf,
      case
        when c.is_walkover then 0
        when jsonb_typeof(c.set_scores) = 'array' and jsonb_array_length(c.set_scores) > 0 then
          coalesce((
            select sum(
              case when side_label = 'a'
                then (s ->> 'b')::integer
                else (s ->> 'a')::integer
              end
            )::integer
            from jsonb_array_elements(c.set_scores) s
          ), 0)
        when c.score_a is null or c.score_b is null then 0
        when side_label = 'a' then c.score_b
        else c.score_a
      end as pa,
      case
        when c.is_walkover then 0
        when jsonb_typeof(c.set_scores) = 'array' and jsonb_array_length(c.set_scores) > 0 then
          coalesce((
            select sum(
              case when side_label = 'a'
                then (s ->> 'a')::integer - (s ->> 'b')::integer
                else (s ->> 'b')::integer - (s ->> 'a')::integer
              end
            )::integer
            from jsonb_array_elements(c.set_scores) s
          ), 0)
        when c.score_a is null or c.score_b is null then 0
        when side_label = 'a' then c.score_a - c.score_b
        else c.score_b - c.score_a
      end as diff,
      row_number() over (
        partition by mp_id
        order by coalesce(c.completed_at, c.created_at) desc, c.match_order desc, c.id desc
      ) as rn
    from completed c
    cross join lateral (
      select unnest(c.team_a_entry_ids) as mp_id, 'a'::text as side_label
      union all
      select unnest(c.team_b_entry_ids) as mp_id, 'b'::text as side_label
    ) sides
  ),
  streaks as (
    select
      em.entry_id,
      case
        when bool_and(em.won) filter (where em.rn = 1) then
          coalesce((
            select min(em2.rn) - 1
            from entry_matches em2
            where em2.entry_id = em.entry_id and not em2.won
          ), count(*))
        else
          -coalesce((
            select min(em2.rn) - 1
            from entry_matches em2
            where em2.entry_id = em.entry_id and em2.won
          ), count(*))
      end::integer as streak
    from entry_matches em
    group by em.entry_id
  ),
  agg as (
    select
      en.entry_id, e.member_id, e.guest_name,
      count(em.entry_id) filter (where em.won)::integer as wins,
      count(em.entry_id) filter (where em.entry_id is not null and not em.won)::integer as losses,
      count(em.entry_id)::integer as games_played,
      (count(em.entry_id) filter (where em.won) * 3 + count(em.entry_id) filter (where em.entry_id is not null and not em.won))::integer as points,
      coalesce(sum(em.pf), 0)::integer as points_for,
      coalesce(sum(em.pa), 0)::integer as points_against,
      coalesce(sum(em.diff), 0)::integer as score_diff,
      coalesce(st.streak, 0)::integer as streak
    from entries en
    join public.club_tournament_entries e on e.id = en.entry_id
    left join entry_matches em on em.entry_id = en.entry_id
    left join streaks st on st.entry_id = en.entry_id
    group by en.entry_id, e.member_id, e.guest_name, st.streak
  ),
  ranked as (
    select
      row_number() over (
        order by
          a.wins desc,
          a.score_diff desc,
          private.point_ratio_sort_key(a.points_for, a.points_against) desc,
          a.points_for desc,
          a.games_played desc,
          lower(coalesce(mem.full_name, a.guest_name, '')) asc,
          a.entry_id asc
      )::integer as rank,
      a.entry_id,
      coalesce(a.member_id, a.entry_id) as member_id,
      (a.member_id is null) as is_guest,
      coalesce(mem.full_name, a.guest_name, 'Guest') as full_name,
      prof.nickname, prof.photo_path,
      a.points, a.wins, a.losses, a.games_played,
      case when a.games_played = 0 then 0 else round((a.wins::numeric * 100) / a.games_played)::integer end as win_pct,
      a.points_for,
      a.points_against,
      a.score_diff,
      private.point_ratio_value(a.points_for, a.points_against) as point_ratio,
      a.streak
    from agg a
    left join public.members mem on mem.club_id = p_club_id and mem.id = a.member_id
    left join public.profiles prof on prof.id = mem.user_id
  )
  select coalesce((
    select jsonb_agg(to_jsonb(r) order by r.rank)
    from ranked r
  ), '[]'::jsonb)
  into v_standings;

  v_team_standings := private.tournament_team_standings_json(p_club_id, p_tournament_id, null);

  if v_t.format = 'pools_knockout' then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'pool_label', p.pool_label,
        'standings', private.tournament_team_standings_json(p_club_id, p_tournament_id, p.pool_label)
      ) order by p.pool_label asc)
      from (
        select distinct tt.pool_label
        from public.club_tournament_teams tt
        where tt.club_id = p_club_id
          and tt.tournament_id = p_tournament_id
          and tt.pool_label is not null
      ) p
    ), '[]'::jsonb)
    into v_pool_standings;
  end if;

  if p_my_member_id is not null then
    select private.tournament_registration_json(r.id)
    into v_my_registration
    from public.club_tournament_registrations r
    where r.club_id = p_club_id
      and r.tournament_id = p_tournament_id
      and (r.member_id = p_my_member_id or r.partner_member_id = p_my_member_id)
      and r.status <> 'cancelled'
    order by
      case when r.status not in ('rejected', 'expired') then 0 else 1 end,
      r.updated_at desc,
      r.created_at desc
    limit 1;
  end if;

  -- Payment QR details are ONLY shown to club admins/managers or to the signed-in
  -- registrant actively in a payment/offer step.
  if p_include_admin
     or (
       p_my_member_id is not null
       and v_my_registration is not null
       and (v_my_registration ->> 'status') in ('pending_payment', 'offered')
       and coalesce((v_my_registration ->> 'fee_amount')::numeric, 0) > 0
     ) then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pm.id,
        'label', pm.label,
        'account_name', pm.account_name,
        'account_number', pm.account_number,
        'qr_path', pm.qr_path
      ) order by pm.position asc, pm.created_at asc)
      from public.club_payment_methods pm
      where pm.club_id = p_club_id and pm.is_active
    ), '[]'::jsonb)
    into v_payment_methods;
  end if;

  if p_include_admin then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', r.user_id,
        'full_name', coalesce(p.full_name, 'Staff'),
        'email', case when private.is_platform_superadmin() then '' else coalesce(p.email, '') end,
        'is_club_scorer', (cs.user_id is not null),
        'can_score', (cs.user_id is not null or ts.user_id is not null)
      ) order by lower(coalesce(p.full_name, '')), r.user_id)
      from public.club_staff_roles r
      left join public.profiles p on p.id = r.user_id
      left join public.club_leaderboard_scorers cs on cs.club_id = r.club_id and cs.user_id = r.user_id
      left join public.club_tournament_scorers ts
        on ts.club_id = r.club_id and ts.tournament_id = p_tournament_id and ts.user_id = r.user_id
      where r.club_id = p_club_id
        and r.role = 'staff'::public.user_role
        and r.is_active
    ), '[]'::jsonb)
    into v_scorers;

    select coalesce((
      select jsonb_agg(private.tournament_registration_json(r.id) order by
        case r.status
          when 'awaiting_confirmation' then 0
          when 'pending_payment' then 1
          when 'offered' then 2
          when 'pending_partner' then 3
          when 'waitlisted' then 4
          when 'confirmed' then 5
          when 'rejected' then 6
          when 'expired' then 7
          else 8
        end,
        r.waitlist_position asc nulls last,
        r.created_at asc
      )
      from public.club_tournament_registrations r
      where r.club_id = p_club_id and r.tournament_id = p_tournament_id
    ), '[]'::jsonb)
    into v_registrations;
  end if;

  return jsonb_build_object(
    'club', v_club,
    'event', v_event,
    'tournament', v_summary,
    'players', v_players,
    'entries', v_entries,
    'teams', v_teams,
    'matches', v_matches,
    'standings', v_standings,
    'team_standings', v_team_standings,
    'pool_standings', v_pool_standings,
    'scorers', v_scorers,
    'my_member_id', p_my_member_id,
    'my_registration', v_my_registration,
    'payment_methods', v_payment_methods,
    'registrations', v_registrations
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.point_ratio_value(integer, integer) owner to postgres;
alter function private.point_ratio_sort_key(integer, integer) owner to postgres;
alter function private.rally_payload(uuid, boolean) owner to postgres;
alter function private.club_leaderboard_payload(uuid, text, text, integer, boolean, uuid) owner to postgres;
alter function private.tournament_team_standings_rows(uuid, uuid, text) owner to postgres;
alter function private.tournament_team_standings_json(uuid, uuid, text) owner to postgres;
alter function private.tournament_detail_payload(uuid, uuid, uuid, boolean) owner to postgres;

alter function public.rally_start_live_scoring(uuid, text, boolean, text) owner to postgres;
alter function public.rally_record_live_point(uuid, text) owner to postgres;
alter function public.rally_undo_live_point(uuid) owner to postgres;
alter function public.rally_reset_live_score(uuid) owner to postgres;
alter function public.rally_finalize_live_match(uuid) owner to postgres;

revoke all on function private.point_ratio_value(integer, integer) from public, anon, authenticated, service_role;
revoke all on function private.point_ratio_sort_key(integer, integer) from public, anon, authenticated, service_role;
revoke all on function private.rally_payload(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function private.club_leaderboard_payload(uuid, text, text, integer, boolean, uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_team_standings_rows(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.tournament_team_standings_json(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.tournament_detail_payload(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.rally_start_live_scoring(uuid, text, boolean, text) from public, anon, service_role;
grant execute on function public.rally_start_live_scoring(uuid, text, boolean, text) to authenticated;

revoke all on function public.rally_record_live_point(uuid, text) from public, anon, service_role;
grant execute on function public.rally_record_live_point(uuid, text) to authenticated;

revoke all on function public.rally_undo_live_point(uuid) from public, anon, service_role;
grant execute on function public.rally_undo_live_point(uuid) to authenticated;

revoke all on function public.rally_reset_live_score(uuid) from public, anon, service_role;
grant execute on function public.rally_reset_live_score(uuid) to authenticated;

revoke all on function public.rally_finalize_live_match(uuid) from public, anon, service_role;
grant execute on function public.rally_finalize_live_match(uuid) to authenticated;
