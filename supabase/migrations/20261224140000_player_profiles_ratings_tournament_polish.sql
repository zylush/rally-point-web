-- Phase 5 Player Profiles, Quarterly Season Ratings (rated after 10 games),
-- Streaks, Milestone Badges & Privacy Controls.
--
-- Note on tournament double-elimination walkover propagation:
--   Verified in 20261217090000_tournament_events_and_formats.sql (lines 2724-2745)
--   that loser_next_match_id routing and private.propagate_double_elim_byes already
--   run for walkovers, so no patch to the tournament core is required here.
--
-- Safety & invariants:
--   * Additive only; closed tables with restrictive RLS & revoked grants.
--   * Every foreign key has a covering index; every function sets search_path = ''.
--   * Public player profile strictly respects privacy toggles and never exposes
--     email, phone, or member_code.

do $$
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.open_play_rally_sessions') is null
     or to_regclass('public.open_play_rally_players') is null
     or to_regclass('public.open_play_rally_matches') is null
     or to_regprocedure('private.public_roster_display_name(text, text, text)') is null
     or to_regprocedure('private.tidy_name(text)') is null
     or to_regprocedure('public.rally_record_score(uuid, integer, integer)') is null then
    raise exception 'Required prerequisites missing before 20261224140000_player_profiles_ratings_tournament_polish.sql';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Profile columns
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column if not exists self_skill_level text
    constraint profiles_self_skill_level_check
      check (self_skill_level is null or self_skill_level in ('beginner', 'intermediate', 'advanced')),
  add column if not exists skill_rating_label text
    constraint profiles_skill_rating_label_check
      check (skill_rating_label is null or char_length(skill_rating_label) <= 20),
  add column if not exists bio text
    constraint profiles_bio_check
      check (bio is null or char_length(bio) <= 200),
  add column if not exists show_rating_publicly boolean not null default true,
  add column if not exists show_match_history_publicly boolean not null default true;

-- ---------------------------------------------------------------------------
-- 2. Quarterly season ratings & milestone badges tables
-- ---------------------------------------------------------------------------

create table if not exists public.player_season_ratings (
  user_id uuid not null references auth.users (id) on delete cascade,
  season_key text not null constraint player_season_ratings_key_check
    check (season_key ~ '^[0-9]{4}-Q[1-4]$'),
  rating numeric(6, 2) not null default 1200,
  games_played integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  is_rated boolean generated always as (games_played >= 10) stored,
  current_win_streak integer not null default 0,
  best_win_streak integer not null default 0,
  weekly_play_streak integer not null default 0,
  best_weekly_streak integer not null default 0,
  last_played_week text,
  updated_at timestamptz not null default now(),
  primary key (user_id, season_key)
);

create index if not exists player_season_ratings_season_rating
  on public.player_season_ratings (season_key, rating desc);

alter table public.player_season_ratings enable row level security;
revoke all on table public.player_season_ratings from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.player_season_ratings;
create policy no_direct_api_access on public.player_season_ratings
  as restrictive for all to anon, authenticated using (false) with check (false);

create table if not exists public.player_badges (
  user_id uuid not null references auth.users (id) on delete cascade,
  badge_code text not null constraint player_badges_code_check
    check (char_length(badge_code) between 1 and 40),
  label text not null,
  description text not null,
  earned_at timestamptz not null default now(),
  primary key (user_id, badge_code)
);

alter table public.player_badges enable row level security;
revoke all on table public.player_badges from public, anon, authenticated, service_role;
drop policy if exists no_direct_api_access on public.player_badges;
create policy no_direct_api_access on public.player_badges
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 3. Season & Elo rating helpers
-- ---------------------------------------------------------------------------

create or replace function private.current_season_key(p_at timestamptz default now())
returns text
language sql immutable security definer set search_path = ''
as $$
  select to_char(p_at at time zone 'Asia/Manila', 'YYYY')
    || '-Q'
    || extract(quarter from (p_at at time zone 'Asia/Manila'))::integer::text;
$$;

create or replace function private.grant_player_badge(
  p_user_id uuid,
  p_code text,
  p_label text,
  p_description text
)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.player_badges (user_id, badge_code, label, description)
  values (p_user_id, p_code, p_label, p_description)
  on conflict (user_id, badge_code) do nothing;
$$;

create or replace function private.apply_rated_match_outcome(
  p_team_a_user_ids uuid[],
  p_team_b_user_ids uuid[],
  p_winner_side text,
  p_is_kotc boolean default false,
  p_played_at timestamptz default now()
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_season text := private.current_season_key(p_played_at);
  v_week text := to_char(p_played_at at time zone 'Asia/Manila', 'IYYY-"W"IW');
  v_prev_week text := to_char((p_played_at - interval '7 days') at time zone 'Asia/Manila', 'IYYY-"W"IW');
  v_avg_a numeric := 1200;
  v_avg_b numeric := 1200;
  v_exp_a numeric;
  v_uid uuid;
  v_row public.player_season_ratings;
  v_won boolean;
  v_k numeric;
  v_new_rating numeric;
  v_new_win_streak integer;
  v_new_weekly integer;
  v_club_count integer;
begin
  if p_winner_side not in ('a', 'b') then
    return;
  end if;

  -- Ensure rows exist for all participating users.
  foreach v_uid in array coalesce(p_team_a_user_ids, array[]::uuid[]) || coalesce(p_team_b_user_ids, array[]::uuid[]) loop
    if v_uid is not null then
      insert into public.player_season_ratings (user_id, season_key)
      values (v_uid, v_season)
      on conflict (user_id, season_key) do nothing;
    end if;
  end loop;

  select coalesce(avg(r.rating), 1200) into v_avg_a
  from public.player_season_ratings r
  where r.season_key = v_season and r.user_id = any(coalesce(p_team_a_user_ids, array[]::uuid[]));

  select coalesce(avg(r.rating), 1200) into v_avg_b
  from public.player_season_ratings r
  where r.season_key = v_season and r.user_id = any(coalesce(p_team_b_user_ids, array[]::uuid[]));

  v_exp_a := 1.0 / (1.0 + power(10.0, (v_avg_b - v_avg_a) / 400.0));

  -- Update Team A
  foreach v_uid in array coalesce(p_team_a_user_ids, array[]::uuid[]) loop
    if v_uid is null then continue; end if;
    select * into v_row from public.player_season_ratings where user_id = v_uid and season_key = v_season for update;
    v_won := (p_winner_side = 'a');
    v_k := case when v_row.games_played < 10 then 32 else 20 end;
    v_new_rating := round((v_row.rating + v_k * ((case when v_won then 1.0 else 0.0 end) - v_exp_a))::numeric, 2);
    v_new_win_streak := case when v_won then v_row.current_win_streak + 1 else 0 end;
    v_new_weekly := case
      when v_row.last_played_week = v_week then v_row.weekly_play_streak
      when v_row.last_played_week = v_prev_week then v_row.weekly_play_streak + 1
      else 1
    end;

    update public.player_season_ratings
    set rating = v_new_rating,
        games_played = games_played + 1,
        wins = wins + case when v_won then 1 else 0 end,
        losses = losses + case when v_won then 0 else 1 end,
        current_win_streak = v_new_win_streak,
        best_win_streak = greatest(best_win_streak, v_new_win_streak),
        weekly_play_streak = v_new_weekly,
        best_weekly_streak = greatest(best_weekly_streak, v_new_weekly),
        last_played_week = v_week,
        updated_at = now()
    where user_id = v_uid and season_key = v_season;

    perform private.grant_player_badge(v_uid, 'first_game', 'First Rally', 'Completed your first rated game');
    if v_row.games_played + 1 >= 10 then
      perform private.grant_player_badge(v_uid, 'rated_10', 'Officially Rated', 'Played 10 games in a season');
    end if;
    if v_new_win_streak >= 5 then
      perform private.grant_player_badge(v_uid, 'hot_streak_5', 'Hot Streak', 'Won 5 games in a row');
    end if;
    if v_new_weekly >= 4 then
      perform private.grant_player_badge(v_uid, 'weekly_streak_4', 'Regular', 'Played 4 consecutive weeks');
    end if;
    if p_is_kotc and v_won then
      perform private.grant_player_badge(v_uid, 'kotc_winner', 'Court Royalty', 'Won a King of the Court match');
    end if;
    select count(distinct m.club_id)::integer into v_club_count from public.members m where m.user_id = v_uid;
    if v_club_count >= 2 then
      perform private.grant_player_badge(v_uid, 'multi_club', 'Court Explorer', 'Active at 2 or more clubs');
    end if;
  end loop;

  -- Update Team B
  foreach v_uid in array coalesce(p_team_b_user_ids, array[]::uuid[]) loop
    if v_uid is null then continue; end if;
    select * into v_row from public.player_season_ratings where user_id = v_uid and season_key = v_season for update;
    v_won := (p_winner_side = 'b');
    v_k := case when v_row.games_played < 10 then 32 else 20 end;
    v_new_rating := round((v_row.rating + v_k * ((case when v_won then 1.0 else 0.0 end) - (1.0 - v_exp_a)))::numeric, 2);
    v_new_win_streak := case when v_won then v_row.current_win_streak + 1 else 0 end;
    v_new_weekly := case
      when v_row.last_played_week = v_week then v_row.weekly_play_streak
      when v_row.last_played_week = v_prev_week then v_row.weekly_play_streak + 1
      else 1
    end;

    update public.player_season_ratings
    set rating = v_new_rating,
        games_played = games_played + 1,
        wins = wins + case when v_won then 1 else 0 end,
        losses = losses + case when v_won then 0 else 1 end,
        current_win_streak = v_new_win_streak,
        best_win_streak = greatest(best_win_streak, v_new_win_streak),
        weekly_play_streak = v_new_weekly,
        best_weekly_streak = greatest(best_weekly_streak, v_new_weekly),
        last_played_week = v_week,
        updated_at = now()
    where user_id = v_uid and season_key = v_season;

    perform private.grant_player_badge(v_uid, 'first_game', 'First Rally', 'Completed your first rated game');
    if v_row.games_played + 1 >= 10 then
      perform private.grant_player_badge(v_uid, 'rated_10', 'Officially Rated', 'Played 10 games in a season');
    end if;
    if v_new_win_streak >= 5 then
      perform private.grant_player_badge(v_uid, 'hot_streak_5', 'Hot Streak', 'Won 5 games in a row');
    end if;
    if v_new_weekly >= 4 then
      perform private.grant_player_badge(v_uid, 'weekly_streak_4', 'Regular', 'Played 4 consecutive weeks');
    end if;
    if p_is_kotc and v_won then
      perform private.grant_player_badge(v_uid, 'kotc_winner', 'Court Royalty', 'Won a King of the Court match');
    end if;
    select count(distinct m.club_id)::integer into v_club_count from public.members m where m.user_id = v_uid;
    if v_club_count >= 2 then
      perform private.grant_player_badge(v_uid, 'multi_club', 'Court Explorer', 'Active at 2 or more clubs');
    end if;
  end loop;
end;
$$;

-- Seed Rally players with their current-season rating for skill-balanced matchmaking.
create or replace function private.rally_sync_players_internal(p_rally_session_id uuid, p_open_play_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_added integer := 0;
  v_club uuid;
  v_season text := private.current_season_key(now());
begin
  select rs.club_id into v_club from public.open_play_rally_sessions rs where rs.id = p_rally_session_id;

  with inserted as (
    insert into public.open_play_rally_players (
      club_id, rally_session_id, registration_id, member_id, user_id,
      display_name, public_display_name, photo_path, skill_rating, is_active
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
      coalesce(sr.rating, 1200),
      true
    from public.open_play_registrations r
    left join public.members m on m.club_id = r.club_id and m.id = r.member_id
    left join public.profiles p on p.id = m.user_id
    left join public.player_season_ratings sr on sr.user_id = m.user_id and sr.season_key = v_season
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

-- Wire quarterly rating updates into rally_record_score when counts_for_rating is true.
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
      jsonb_build_object('open_play_id', v_op.id, 'match_id', v_m.id, 'score_a', p_score_a, 'score_b', p_score_b)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Player profile & stats RPCs
-- ---------------------------------------------------------------------------

create or replace function public.update_my_player_profile(
  p_self_skill_level text default null,
  p_skill_rating_label text default null,
  p_bio text default null,
  p_show_rating_publicly boolean default true,
  p_show_match_history_publicly boolean default true
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_skill text := nullif(lower(btrim(coalesce(p_self_skill_level, ''))), '');
  v_label text := nullif(private.tidy_name(p_skill_rating_label), '');
  v_bio text := nullif(btrim(coalesce(p_bio, '')), '');
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  if v_skill is not null and v_skill not in ('beginner', 'intermediate', 'advanced') then
    raise exception 'Choose beginner, intermediate or advanced' using errcode = '22023';
  end if;
  if v_label is not null and char_length(v_label) > 20 then
    raise exception 'Skill rating label is limited to 20 characters' using errcode = '22023';
  end if;
  if v_bio is not null and char_length(v_bio) > 200 then
    raise exception 'Bio is limited to 200 characters' using errcode = '22023';
  end if;

  update public.profiles
  set self_skill_level = v_skill,
      skill_rating_label = v_label,
      bio = v_bio,
      show_rating_publicly = coalesce(p_show_rating_publicly, true),
      show_match_history_publicly = coalesce(p_show_match_history_publicly, true)
  where id = v_user;
end;
$$;

create or replace function private.build_player_stats_json(
  p_user_id uuid,
  p_include_rating boolean,
  p_include_history boolean
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_season text := private.current_season_key(now());
  v_current jsonb := null;
  v_past jsonb := '[]'::jsonb;
  v_badges jsonb := '[]'::jsonb;
  v_recent jsonb := '[]'::jsonb;
begin
  if p_include_rating then
    select jsonb_build_object(
      'user_id', r.user_id,
      'season_key', r.season_key,
      'rating', r.rating,
      'games_played', r.games_played,
      'wins', r.wins,
      'losses', r.losses,
      'is_rated', r.is_rated,
      'current_win_streak', r.current_win_streak,
      'best_win_streak', r.best_win_streak,
      'weekly_play_streak', r.weekly_play_streak,
      'best_weekly_streak', r.best_weekly_streak,
      'updated_at', r.updated_at
    ) into v_current
    from public.player_season_ratings r
    where r.user_id = p_user_id and r.season_key = v_season;

    if v_current is null then
      v_current := jsonb_build_object(
        'user_id', p_user_id,
        'season_key', v_season,
        'rating', 1200,
        'games_played', 0,
        'wins', 0,
        'losses', 0,
        'is_rated', false,
        'current_win_streak', 0,
        'best_win_streak', 0,
        'weekly_play_streak', 0,
        'best_weekly_streak', 0,
        'updated_at', now()
      );
    end if;

    select coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'user_id', r.user_id,
          'season_key', r.season_key,
          'rating', r.rating,
          'games_played', r.games_played,
          'wins', r.wins,
          'losses', r.losses,
          'is_rated', r.is_rated,
          'current_win_streak', r.current_win_streak,
          'best_win_streak', r.best_win_streak,
          'weekly_play_streak', r.weekly_play_streak,
          'best_weekly_streak', r.best_weekly_streak,
          'updated_at', r.updated_at
        )
        order by r.season_key desc
      )
      from public.player_season_ratings r
      where r.user_id = p_user_id and r.season_key <> v_season
    ), '[]'::jsonb) into v_past;
  end if;

  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'badge_code', b.badge_code,
        'label', b.label,
        'description', b.description,
        'earned_at', b.earned_at
      )
      order by b.earned_at desc
    )
    from public.player_badges b
    where b.user_id = p_user_id
  ), '[]'::jsonb) into v_badges;

  if p_include_history then
    select coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'match_id', recent.match_id,
          'club_name', recent.club_name,
          'event_title', recent.event_title,
          'score_a', recent.score_a,
          'score_b', recent.score_b,
          'won', recent.won,
          'played_at', recent.played_at
        )
        order by recent.played_at desc
      )
      from (
        select
          m.id as match_id,
          c.name as club_name,
          op.title as event_title,
          m.score_a,
          m.score_b,
          (
            (rp.id = any(m.team_a_player_ids) and m.winner_side = 'a')
            or (rp.id = any(m.team_b_player_ids) and m.winner_side = 'b')
          ) as won,
          coalesce(m.completed_at, m.started_at) as played_at
        from (
          select rp2.id, rp2.rally_session_id
          from public.open_play_rally_players rp2
          where rp2.user_id = p_user_id
        ) rp
        join public.open_play_rally_matches m on m.rally_session_id = rp.rally_session_id
          and m.status = 'completed'
          and (rp.id = any(m.team_a_player_ids) or rp.id = any(m.team_b_player_ids))
        join public.open_play_rally_sessions rs on rs.id = m.rally_session_id
        join public.open_plays op on op.id = rs.open_play_id
        join public.clubs c on c.id = op.club_id
        order by coalesce(m.completed_at, m.started_at) desc
        limit 15
      ) recent
    ), '[]'::jsonb) into v_recent;
  end if;

  return jsonb_build_object(
    'current_season', v_current,
    'past_seasons', v_past,
    'badges', v_badges,
    'recent_matches', v_recent
  );
end;
$$;

create or replace function public.get_my_player_stats()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  return private.build_player_stats_json(auth.uid(), true, true);
end;
$$;

create or replace function public.get_public_player_profile(p_user_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_p public.profiles;
  v_stats jsonb;
begin
  select * into v_p from public.profiles p where p.id = p_user_id;
  if not found then
    return null;
  end if;
  if exists (select 1 from public.platform_roles pr where pr.user_id = v_p.id) then
    return null;
  end if;

  v_stats := private.build_player_stats_json(
    v_p.id,
    coalesce(v_p.show_rating_publicly, true),
    coalesce(v_p.show_match_history_publicly, true)
  );

  return jsonb_build_object(
    'user_id', v_p.id,
    'display_name', private.public_roster_display_name(v_p.full_name, v_p.nickname, v_p.open_play_roster_visibility),
    'photo_path', case when coalesce(v_p.open_play_roster_visibility, 'display_name') = 'hidden' then null else v_p.photo_path end,
    'is_anonymous', coalesce(v_p.open_play_roster_visibility, 'display_name') = 'hidden',
    'self_skill_level', v_p.self_skill_level,
    'skill_rating_label', v_p.skill_rating_label,
    'bio', case when coalesce(v_p.open_play_roster_visibility, 'display_name') = 'hidden' then null else v_p.bio end,
    'show_rating_publicly', coalesce(v_p.show_rating_publicly, true),
    'show_match_history_publicly', coalesce(v_p.show_match_history_publicly, true),
    'stats', v_stats
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.current_season_key(timestamptz) owner to postgres;
alter function private.grant_player_badge(uuid, text, text, text) owner to postgres;
alter function private.apply_rated_match_outcome(uuid[], uuid[], text, boolean, timestamptz) owner to postgres;
alter function private.build_player_stats_json(uuid, boolean, boolean) owner to postgres;
alter function private.rally_sync_players_internal(uuid, uuid) owner to postgres;

alter function public.rally_record_score(uuid, integer, integer) owner to postgres;
alter function public.update_my_player_profile(text, text, text, boolean, boolean) owner to postgres;
alter function public.get_my_player_stats() owner to postgres;
alter function public.get_public_player_profile(uuid) owner to postgres;

revoke all on function private.current_season_key(timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.grant_player_badge(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function private.apply_rated_match_outcome(uuid[], uuid[], text, boolean, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.build_player_stats_json(uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function private.rally_sync_players_internal(uuid, uuid) from public, anon, authenticated, service_role;

revoke all on function public.rally_record_score(uuid, integer, integer) from public, anon, service_role;
grant execute on function public.rally_record_score(uuid, integer, integer) to authenticated;

revoke all on function public.update_my_player_profile(text, text, text, boolean, boolean) from public, anon, service_role;
grant execute on function public.update_my_player_profile(text, text, text, boolean, boolean) to authenticated;

revoke all on function public.get_my_player_stats() from public, anon, service_role;
grant execute on function public.get_my_player_stats() to authenticated;

revoke all on function public.get_public_player_profile(uuid) from public, service_role;
grant execute on function public.get_public_player_profile(uuid) to anon, authenticated;
