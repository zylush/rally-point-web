-- Phase 4 Open Play "Rally" game runner:
--   * Pull checked-in/confirmed roster and walk-ins
--   * Multi-court Fair Rotation & King of the Court live match tracking
--   * Live standings recomputation (wins, losses, diff, win streak)
--   * Public Watch link & QR board (privacy-safe display names only, zero PII)
--
-- Safety & invariants:
--   * Additive only; closed tables with restrictive RLS & revoked grants.
--   * Every foreign key has a covering index; every function sets search_path = ''.

do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_registrations') is null
     or to_regprocedure('private.can_manage_open_play_session(uuid, uuid, uuid)') is null
     or to_regprocedure('private.public_roster_display_name(text, text, text)') is null then
    raise exception 'Required prerequisites missing before 20261224130000_open_play_rally_runner.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Tables & covering foreign-key indexes
-- ---------------------------------------------------------------------------

create table if not exists public.open_play_rally_sessions (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  open_play_id uuid not null,
  mode text not null default 'fair_rotation'
    constraint open_play_rally_mode_check check (mode in ('fair_rotation', 'king_of_the_court')),
  team_size smallint not null default 2
    constraint open_play_rally_team_size_check check (team_size in (1, 2)),
  scoring_target smallint not null default 11
    constraint open_play_rally_target_check check (scoring_target in (11, 15, 21)),
  kotc_streak_cap smallint not null default 3
    constraint open_play_rally_kotc_cap_check check (kotc_streak_cap between 1 and 20),
  skill_balanced boolean not null default false,
  court_ids uuid[] not null default array[]::uuid[],
  status text not null default 'live'
    constraint open_play_rally_status_check check (status in ('setup', 'live', 'completed')),
  counts_for_rating boolean not null default true,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (open_play_id),
  unique (club_id, id),
  constraint open_play_rally_open_play_fk
    foreign key (club_id, open_play_id) references public.open_plays (club_id, id) on delete cascade
);

create index if not exists open_play_rally_sessions_club_open_play on public.open_play_rally_sessions (club_id, open_play_id);
create index if not exists open_play_rally_sessions_created_by on public.open_play_rally_sessions (created_by);

alter table public.open_play_rally_sessions enable row level security;
revoke all on table public.open_play_rally_sessions from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_rally_sessions;
create policy no_direct_api_access on public.open_play_rally_sessions
  as restrictive for all to anon, authenticated using (false) with check (false);

create table if not exists public.open_play_rally_players (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  rally_session_id uuid not null,
  registration_id uuid references public.open_play_registrations (id) on delete set null,
  member_id uuid references public.members (id) on delete set null,
  user_id uuid references auth.users (id) on delete set null,
  display_name text not null,
  public_display_name text not null,
  photo_path text,
  skill_rating numeric(6, 2) not null default 1200,
  is_active boolean not null default true,
  games_played integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  points_for integer not null default 0,
  points_against integer not null default 0,
  win_streak integer not null default 0,
  last_played_round integer not null default 0,
  created_at timestamptz not null default now(),
  constraint open_play_rally_players_session_fk
    foreign key (club_id, rally_session_id) references public.open_play_rally_sessions (club_id, id) on delete cascade
);

create index if not exists open_play_rally_players_session on public.open_play_rally_players (club_id, rally_session_id);
create index if not exists open_play_rally_players_reg on public.open_play_rally_players (registration_id);
create index if not exists open_play_rally_players_member on public.open_play_rally_players (member_id);
create index if not exists open_play_rally_players_user on public.open_play_rally_players (user_id);
create unique index if not exists open_play_rally_players_unique_reg
  on public.open_play_rally_players (rally_session_id, registration_id)
  where registration_id is not null;

alter table public.open_play_rally_players enable row level security;
revoke all on table public.open_play_rally_players from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_rally_players;
create policy no_direct_api_access on public.open_play_rally_players
  as restrictive for all to anon, authenticated using (false) with check (false);

create table if not exists public.open_play_rally_matches (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  rally_session_id uuid not null,
  round_number integer not null default 1,
  court_id uuid references public.courts (id) on delete set null,
  court_name text not null,
  status text not null default 'playing'
    constraint open_play_rally_matches_status_check check (status in ('playing', 'completed', 'voided')),
  team_a_player_ids uuid[] not null,
  team_b_player_ids uuid[] not null,
  score_a integer check (score_a is null or (score_a between 0 and 99)),
  score_b integer check (score_b is null or (score_b between 0 and 99)),
  winner_side text check (winner_side is null or winner_side in ('a', 'b')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  recorded_by uuid references auth.users (id) on delete set null,
  constraint open_play_rally_matches_session_fk
    foreign key (club_id, rally_session_id) references public.open_play_rally_sessions (club_id, id) on delete cascade
);

create index if not exists open_play_rally_matches_session on public.open_play_rally_matches (club_id, rally_session_id, started_at desc);
create index if not exists open_play_rally_matches_court on public.open_play_rally_matches (court_id);
create index if not exists open_play_rally_matches_recorded_by on public.open_play_rally_matches (recorded_by);

alter table public.open_play_rally_matches enable row level security;
revoke all on table public.open_play_rally_matches from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.open_play_rally_matches;
create policy no_direct_api_access on public.open_play_rally_matches
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 2. Internal helpers: recompute standings, sync roster, build payload
-- ---------------------------------------------------------------------------

create or replace function private.rally_recompute_standings(p_rally_session_id uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_pid uuid;
begin
  update public.open_play_rally_players
  set games_played = 0,
      wins = 0,
      losses = 0,
      points_for = 0,
      points_against = 0,
      win_streak = 0,
      last_played_round = 0
  where rally_session_id = p_rally_session_id;

  for v_m in
    select *
    from public.open_play_rally_matches m
    where m.rally_session_id = p_rally_session_id
      and m.status = 'completed'
    order by coalesce(m.completed_at, m.started_at) asc, m.round_number asc, m.id asc
  loop
    foreach v_pid in array v_m.team_a_player_ids loop
      update public.open_play_rally_players
      set games_played = games_played + 1,
          wins = wins + case when v_m.winner_side = 'a' then 1 else 0 end,
          losses = losses + case when v_m.winner_side = 'b' then 1 else 0 end,
          points_for = points_for + coalesce(v_m.score_a, 0),
          points_against = points_against + coalesce(v_m.score_b, 0),
          win_streak = case when v_m.winner_side = 'a' then win_streak + 1 else 0 end,
          last_played_round = greatest(last_played_round, v_m.round_number)
      where id = v_pid and rally_session_id = p_rally_session_id;
    end loop;

    foreach v_pid in array v_m.team_b_player_ids loop
      update public.open_play_rally_players
      set games_played = games_played + 1,
          wins = wins + case when v_m.winner_side = 'b' then 1 else 0 end,
          losses = losses + case when v_m.winner_side = 'a' then 1 else 0 end,
          points_for = points_for + coalesce(v_m.score_b, 0),
          points_against = points_against + coalesce(v_m.score_a, 0),
          win_streak = case when v_m.winner_side = 'b' then win_streak + 1 else 0 end,
          last_played_round = greatest(last_played_round, v_m.round_number)
      where id = v_pid and rally_session_id = p_rally_session_id;
    end loop;
  end loop;
end;
$$;

create or replace function private.rally_sync_players_internal(p_rally_session_id uuid, p_open_play_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_added integer := 0;
  v_club uuid;
begin
  select rs.club_id into v_club from public.open_play_rally_sessions rs where rs.id = p_rally_session_id;

  with inserted as (
    insert into public.open_play_rally_players (
      club_id, rally_session_id, registration_id, member_id, user_id,
      display_name, public_display_name, photo_path, is_active
    )
    select
      r.club_id,
      p_rally_session_id,
      r.id,
      r.member_id,
      m.user_id,
      coalesce(m.full_name, r.guest_name, 'Walk-in guest'),
      private.public_roster_display_name(
        coalesce(m.full_name, r.guest_name),
        p.nickname,
        p.open_play_roster_visibility
      ),
      case when coalesce(p.open_play_roster_visibility, 'display_name') = 'hidden' then null else p.photo_path end,
      true
    from public.open_play_registrations r
    left join public.members m on m.club_id = r.club_id and m.id = r.member_id
    left join public.profiles p on p.id = m.user_id
    where r.club_id = v_club
      and r.open_play_id = p_open_play_id
      and r.status = 'confirmed'
      and not exists (
        select 1 from public.open_play_rally_players rp
        where rp.rally_session_id = p_rally_session_id and rp.registration_id = r.id
      )
    returning id
  )
  select count(*)::integer into v_added from inserted;

  return v_added;
end;
$$;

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
        'win_streak', rp.win_streak,
        'last_played_round', rp.last_played_round
      )
      order by rp.wins desc, (rp.points_for - rp.points_against) desc, rp.points_for desc, rp.games_played asc, rp.display_name asc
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
        'completed_at', m.completed_at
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
-- 3. Public & host RPCs
-- ---------------------------------------------------------------------------

create or replace function public.rally_get_state(p_open_play_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_start_or_update(p_open_play_id uuid, p_config jsonb default '{}'::jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_mode text := coalesce(nullif(btrim(coalesce(p_config ->> 'mode', '')), ''), 'fair_rotation');
  v_team_size smallint := coalesce((p_config ->> 'team_size')::smallint, 2);
  v_target smallint := coalesce((p_config ->> 'scoring_target')::smallint, 11);
  v_cap smallint := coalesce((p_config ->> 'kotc_streak_cap')::smallint, 3);
  v_balanced boolean := coalesce((p_config ->> 'skill_balanced')::boolean, false);
  v_rated boolean := coalesce((p_config ->> 'counts_for_rating')::boolean, true);
  v_court_ids uuid[] := array[]::uuid[];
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
  if v_target not in (11, 15, 21) then
    raise exception 'Choose scoring target 11, 15 or 21' using errcode = '22023';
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

  insert into public.open_play_rally_sessions (
    club_id, open_play_id, mode, team_size, scoring_target, kotc_streak_cap,
    skill_balanced, court_ids, status, counts_for_rating, created_by
  )
  values (
    v_op.club_id, v_op.id, v_mode, v_team_size, v_target, v_cap,
    v_balanced, v_court_ids, 'live', v_rated, auth.uid()
  )
  on conflict (open_play_id) do update
    set mode = excluded.mode,
        team_size = excluded.team_size,
        scoring_target = excluded.scoring_target,
        kotc_streak_cap = excluded.kotc_streak_cap,
        skill_balanced = excluded.skill_balanced,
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
      jsonb_build_object('open_play_id', v_op.id, 'rally_session_id', v_rs_id, 'mode', v_mode)
    );
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_sync_roster(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_rs public.open_play_rally_sessions;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.open_play_id = v_op.id;
  if not found then
    raise exception 'Start Rally first' using errcode = 'P0002';
  end if;
  perform private.rally_sync_players_internal(v_rs.id, v_op.id);
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_toggle_player(p_rally_player_id uuid, p_is_active boolean)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_rp public.open_play_rally_players;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
begin
  select * into v_rp from public.open_play_rally_players rp where rp.id = p_rally_player_id;
  if not found then
    raise exception 'Player not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_rp.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;

  update public.open_play_rally_players set is_active = coalesce(p_is_active, true) where id = v_rp.id;
  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_toggle_player',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'rally_player_id', v_rp.id, 'is_active', coalesce(p_is_active, true))
    );
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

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
      status, team_a_player_ids, team_b_player_ids
    )
    values (
      v_op.club_id,
      v_rs.id,
      coalesce((v_item ->> 'round_number')::integer, v_round),
      v_court_id,
      coalesce(nullif(private.tidy_name(v_item ->> 'court_name'), ''), 'Court'),
      'playing',
      v_team_a,
      v_team_b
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

create or replace function public.rally_record_score(
  p_match_id uuid,
  p_score_a integer,
  p_score_b integer
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_winner text;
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

  v_winner := case when p_score_a > p_score_b then 'a' else 'b' end;

  update public.open_play_rally_matches
  set status = 'completed',
      score_a = p_score_a,
      score_b = p_score_b,
      winner_side = v_winner,
      completed_at = now(),
      recorded_by = auth.uid()
  where id = v_m.id;

  perform private.rally_recompute_standings(v_rs.id);
  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_record_score',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id, 'score_a', p_score_a, 'score_b', p_score_b)
    );
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_void_match(p_match_id uuid)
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
    raise exception 'You do not have permission to void Rally matches' using errcode = '42501';
  end if;

  update public.open_play_rally_matches set status = 'voided' where id = v_m.id;
  perform private.rally_recompute_standings(v_rs.id);
  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_void_match',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id)
    );
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_end_session(p_open_play_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
begin
  select * into v_op from public.open_plays op where op.id = p_open_play_id;
  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to end this Rally session' using errcode = '42501';
  end if;

  update public.open_play_rally_sessions
  set status = 'completed', ended_at = now(), updated_at = now()
  where open_play_id = v_op.id;
  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_end_session',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id)
    );
  end if;
  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.get_public_rally_watch(p_club_slug text, p_open_play_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select private.rally_payload(op.id, true)
  from public.open_plays op
  join public.clubs c on c.id = op.club_id and c.is_active
  join public.club_accounts a on a.club_id = c.id and a.status = 'active'
  where op.id = p_open_play_id
    and lower(c.slug) = lower(btrim(coalesce(p_club_slug, '')))
    and op.is_published
    and op.status <> 'cancelled'::public.open_play_status
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 4. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.rally_recompute_standings(uuid) owner to postgres;
alter function private.rally_sync_players_internal(uuid, uuid) owner to postgres;
alter function private.rally_payload(uuid, boolean) owner to postgres;

alter function public.rally_get_state(uuid) owner to postgres;
alter function public.rally_start_or_update(uuid, jsonb) owner to postgres;
alter function public.rally_sync_roster(uuid) owner to postgres;
alter function public.rally_toggle_player(uuid, boolean) owner to postgres;
alter function public.rally_create_matches(uuid, jsonb) owner to postgres;
alter function public.rally_record_score(uuid, integer, integer) owner to postgres;
alter function public.rally_void_match(uuid) owner to postgres;
alter function public.rally_end_session(uuid) owner to postgres;
alter function public.get_public_rally_watch(text, uuid) owner to postgres;

revoke all on function private.rally_recompute_standings(uuid) from public, anon, authenticated, service_role;
revoke all on function private.rally_sync_players_internal(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.rally_payload(uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.rally_get_state(uuid) from public, anon, service_role;
grant execute on function public.rally_get_state(uuid) to authenticated;

revoke all on function public.rally_start_or_update(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_start_or_update(uuid, jsonb) to authenticated;

revoke all on function public.rally_sync_roster(uuid) from public, anon, service_role;
grant execute on function public.rally_sync_roster(uuid) to authenticated;

revoke all on function public.rally_toggle_player(uuid, boolean) from public, anon, service_role;
grant execute on function public.rally_toggle_player(uuid, boolean) to authenticated;

revoke all on function public.rally_create_matches(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_create_matches(uuid, jsonb) to authenticated;

revoke all on function public.rally_record_score(uuid, integer, integer) from public, anon, service_role;
grant execute on function public.rally_record_score(uuid, integer, integer) to authenticated;

revoke all on function public.rally_void_match(uuid) from public, anon, service_role;
grant execute on function public.rally_void_match(uuid) to authenticated;

revoke all on function public.rally_end_session(uuid) from public, anon, service_role;
grant execute on function public.rally_end_session(uuid) to authenticated;

revoke all on function public.get_public_rally_watch(text, uuid) from public, service_role;
grant execute on function public.get_public_rally_watch(text, uuid) to anon, authenticated;
