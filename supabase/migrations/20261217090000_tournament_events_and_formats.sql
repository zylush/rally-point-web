-- Phase 1 upgrade: Multi-division tournament events, 7 tournament formats,
-- Best-of-3 match scores, fixed teams, walk-in guest entries, manual/live seeding,
-- player substitutions, unplayed slot swaps, and walkovers.
--
-- Formats supported:
--   * single_elimination (with optional 3rd-place Bronze match)
--   * double_elimination (Winners + Losers + Grand Finals + conditional Reset)
--   * round_robin (Circle / Berger schedule + standard pickleball tiebreakers)
--   * pools_knockout (Snake-seeded Round Robin pools -> Cross-seeded Knockout)
--   * swiss (Round-by-round record pairing avoiding rematches)
--   * random_queue (Fair-rotation queue mixer)
--   * king_of_the_court (Winners-stay court rotation with optional win-streak cap)
--
-- Backwards compatibility & security:
--   * Preserves all 24 existing tournament function signatures and triggers.
--   * All new tables are closed to direct PostgREST access via restrictive RLS
--     and revoked table privileges; every read/write runs through SECURITY DEFINER
--     functions with search_path = '' and explicit club/role checks.
--   * Every foreign key has a covering non-partial index in matching column order.
--   * Nothing inside the reservation-write pause is modified.

do $$
begin
  if to_regclass('public.club_tournaments') is null
     or to_regprocedure('public.staff_void_tournament_match(uuid, uuid, text)') is null
     or to_regprocedure('private.enforce_tournament_limits()') is null
     or to_regprocedure('private.check_tournament_match_court()') is null then
    raise exception 'Apply 20261126090000_club_tournaments.sql and 20261126110000_tournament_review_fixes.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Tables, columns, constraints, and covering FK indexes
-- ---------------------------------------------------------------------------

create table public.club_tournament_events (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  venue_id uuid,
  title text not null constraint club_tournament_events_title_check
    check (char_length(title) between 1 and 120 and title = btrim(title)),
  scheduled_at timestamptz,
  notes text constraint club_tournament_events_notes_check
    check (notes is null or (char_length(notes) between 1 and 240 and notes = btrim(notes))),
  status text not null default 'setup' constraint club_tournament_events_status_check
    check (status in ('setup', 'live', 'completed', 'cancelled')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (club_id, id),
  constraint club_tournament_events_venue_fk
    foreign key (club_id, venue_id) references public.venues (club_id, id) on delete restrict
);
create index club_tournament_events_club_created on public.club_tournament_events (club_id, created_at desc);
create index club_tournament_events_club_venue on public.club_tournament_events (club_id, venue_id);
create index club_tournament_events_created_by on public.club_tournament_events (created_by);

alter table public.club_tournament_events enable row level security;
revoke all on table public.club_tournament_events from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.club_tournament_events
  as restrictive for all to anon, authenticated using (false) with check (false);

alter table public.club_tournaments
  drop constraint if exists club_tournaments_format_check;

alter table public.club_tournaments
  add column event_id uuid,
  add column division_label text constraint club_tournaments_division_label_check
    check (division_label is null or (char_length(division_label) between 1 and 80 and division_label = btrim(division_label))),
  add column division_order integer not null default 1 constraint club_tournaments_division_order_check
    check (division_order >= 1),
  add column team_mode text not null default 'random_pairs' constraint club_tournaments_team_mode_check
    check (team_mode in ('fixed', 'random_pairs')),
  add column match_format text not null default 'single_game' constraint club_tournaments_match_format_check
    check (match_format in ('single_game', 'best_of_3')),
  add column pool_count smallint constraint club_tournaments_pool_count_check
    check (pool_count is null or (pool_count between 2 and 8)),
  add column qualifiers_per_pool smallint constraint club_tournaments_qualifiers_check
    check (qualifiers_per_pool is null or (qualifiers_per_pool between 1 and 4)),
  add column has_third_place boolean not null default false,
  add column swiss_rounds smallint constraint club_tournaments_swiss_rounds_check
    check (swiss_rounds is null or (swiss_rounds between 1 and 10)),
  add column kotc_win_streak_cap smallint constraint club_tournaments_kotc_cap_check
    check (kotc_win_streak_cap is null or (kotc_win_streak_cap between 1 and 20)),
  add constraint club_tournaments_format_check
    check (format in (
      'single_elimination',
      'double_elimination',
      'round_robin',
      'pools_knockout',
      'swiss',
      'random_queue',
      'king_of_the_court'
    )),
  add constraint club_tournaments_event_fk
    foreign key (club_id, event_id) references public.club_tournament_events (club_id, id) on delete cascade;

create index club_tournaments_club_event on public.club_tournaments (club_id, event_id);

-- Entries hold both registered club members and admin-added walk-in guests.
create table public.club_tournament_entries (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  tournament_id uuid not null,
  member_id uuid,
  guest_name text constraint club_tournament_entries_guest_check
    check (guest_name is null or (char_length(guest_name) between 1 and 80 and guest_name = btrim(guest_name))),
  seed_order integer not null default 1 constraint club_tournament_entries_seed_check check (seed_order >= 1),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (club_id, id),
  constraint club_tournament_entries_kind_check
    check ((member_id is not null) <> (guest_name is not null)),
  constraint club_tournament_entries_tournament_fk
    foreign key (club_id, tournament_id) references public.club_tournaments (club_id, id) on delete cascade,
  constraint club_tournament_entries_member_fk
    foreign key (club_id, member_id) references public.members (club_id, id) on delete restrict
);
create index club_tournament_entries_club_tournament on public.club_tournament_entries (club_id, tournament_id);
create index club_tournament_entries_club_member on public.club_tournament_entries (club_id, member_id);
create unique index club_tournament_entries_unique_member
  on public.club_tournament_entries (tournament_id, member_id)
  where member_id is not null;

alter table public.club_tournament_entries enable row level security;
revoke all on table public.club_tournament_entries from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.club_tournament_entries
  as restrictive for all to anon, authenticated using (false) with check (false);

-- Backfill existing member rosters into entries.
insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order, created_at)
select tp.club_id, tp.tournament_id, tp.member_id, tp.seed_order, tp.created_at
from public.club_tournament_players tp
on conflict do nothing;

create or replace function private.enforce_tournament_entries_limit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select 1
    from (select distinct n.tournament_id from new_rows n) t
    where (select count(*) from public.club_tournament_entries e where e.tournament_id = t.tournament_id) > 64
  ) then
    raise exception 'A tournament can have at most 64 players' using errcode = '22023';
  end if;
  return null;
end;
$$;

create trigger club_tournament_entries_limit
  after insert on public.club_tournament_entries
  referencing new table as new_rows
  for each statement execute function private.enforce_tournament_entries_limit();

-- Teams now link to entries (supporting guests) while keeping player_1_id / player_2_id synced for members.
alter table public.club_tournament_teams
  alter column player_1_id drop not null;

alter table public.club_tournament_teams
  add column entry_1_id uuid,
  add column entry_2_id uuid,
  add column pool_label text constraint club_tournament_teams_pool_check
    check (pool_label is null or (char_length(pool_label) between 1 and 16 and pool_label = btrim(pool_label))),
  add column is_withdrawn boolean not null default false,
  add constraint club_tournament_teams_distinct_entries
    check (entry_2_id is null or entry_1_id <> entry_2_id),
  add constraint club_tournament_teams_entry_1_fk
    foreign key (club_id, entry_1_id) references public.club_tournament_entries (club_id, id) on delete restrict,
  add constraint club_tournament_teams_entry_2_fk
    foreign key (club_id, entry_2_id) references public.club_tournament_entries (club_id, id) on delete restrict;

create index club_tournament_teams_club_entry_1 on public.club_tournament_teams (club_id, entry_1_id);
create index club_tournament_teams_club_entry_2 on public.club_tournament_teams (club_id, entry_2_id);

update public.club_tournament_teams tt
set entry_1_id = e1.id,
    entry_2_id = (select e2.id from public.club_tournament_entries e2
                  where e2.club_id = tt.club_id and e2.tournament_id = tt.tournament_id
                    and e2.member_id = tt.player_2_id)
from public.club_tournament_entries e1
where e1.club_id = tt.club_id
  and e1.tournament_id = tt.tournament_id
  and e1.member_id = tt.player_1_id
  and tt.entry_1_id is null;

-- Matches gain stage, pool, loser advancement, entry arrays, Best-of-3 sets, walkover, and KOTC meta.
alter table public.club_tournament_matches
  add column stage text not null default 'main' constraint club_tournament_matches_stage_check
    check (stage in (
      'main',
      'pool',
      'winners',
      'losers',
      'grand_finals',
      'grand_finals_reset',
      'third_place',
      'round_robin',
      'swiss',
      'queue',
      'kotc'
    )),
  add column pool_label text constraint club_tournament_matches_pool_check
    check (pool_label is null or (char_length(pool_label) between 1 and 16 and pool_label = btrim(pool_label))),
  add column loser_next_match_id uuid references public.club_tournament_matches (id) on delete set null,
  add column loser_next_match_side text constraint club_tournament_matches_loser_side_check
    check (loser_next_match_side is null or loser_next_match_side in ('a', 'b')),
  add column team_a_entry_ids uuid[] not null default '{}',
  add column team_b_entry_ids uuid[] not null default '{}',
  add column set_scores jsonb,
  add column is_walkover boolean not null default false,
  add column match_meta jsonb not null default '{}'::jsonb,
  add constraint club_tournament_matches_loser_next_pair
    check ((loser_next_match_id is null) = (loser_next_match_side is null));

create index club_tournament_matches_loser_next on public.club_tournament_matches (loser_next_match_id);

update public.club_tournament_matches m
set team_a_entry_ids = coalesce((
      select array_agg(e.id order by u.ord)
      from unnest(m.team_a_player_ids) with ordinality as u(member_id, ord)
      join public.club_tournament_entries e
        on e.club_id = m.club_id and e.tournament_id = m.tournament_id and e.member_id = u.member_id
    ), '{}'::uuid[]),
    team_b_entry_ids = coalesce((
      select array_agg(e.id order by u.ord)
      from unnest(m.team_b_player_ids) with ordinality as u(member_id, ord)
      join public.club_tournament_entries e
        on e.club_id = m.club_id and e.tournament_id = m.tournament_id and e.member_id = u.member_id
    ), '{}'::uuid[])
where cardinality(m.team_a_player_ids) > 0 or cardinality(m.team_b_player_ids) > 0;

-- ---------------------------------------------------------------------------
-- 2. Private helpers for labels, entries, teams, and standings
-- ---------------------------------------------------------------------------

create or replace function private.entry_display_name(p_entry_id uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    nullif(btrim(prof.nickname), ''),
    mem.full_name,
    e.guest_name,
    'Player'
  )
  from public.club_tournament_entries e
  left join public.members mem on mem.club_id = e.club_id and mem.id = e.member_id
  left join public.profiles prof on prof.id = mem.user_id
  where e.id = p_entry_id;
$$;

create or replace function private.entry_summary_json(p_entry_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'entry_id', e.id,
    'member_id', e.member_id,
    'guest_name', e.guest_name,
    'is_guest', (e.member_id is null),
    'is_active', e.is_active,
    'seed_order', e.seed_order,
    'full_name', coalesce(mem.full_name, e.guest_name, 'Guest'),
    'nickname', prof.nickname,
    'photo_path', prof.photo_path
  )
  from public.club_tournament_entries e
  left join public.members mem on mem.club_id = e.club_id and mem.id = e.member_id
  left join public.profiles prof on prof.id = mem.user_id
  where e.id = p_entry_id;
$$;

create or replace function private.sync_tournament_players_from_entries(
  p_club_id uuid,
  p_tournament_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  delete from public.club_tournament_players tp
  where tp.club_id = p_club_id
    and tp.tournament_id = p_tournament_id
    and not exists (
      select 1 from public.club_tournament_entries e
      where e.club_id = p_club_id
        and e.tournament_id = p_tournament_id
        and e.member_id = tp.member_id
    );

  insert into public.club_tournament_players (club_id, tournament_id, member_id, seed_order)
  select e.club_id, e.tournament_id, e.member_id, e.seed_order
  from public.club_tournament_entries e
  where e.club_id = p_club_id
    and e.tournament_id = p_tournament_id
    and e.member_id is not null
  on conflict (tournament_id, member_id)
  do update set seed_order = excluded.seed_order;
end;
$$;

create or replace function private.refresh_event_status(
  p_club_id uuid,
  p_event_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_total integer;
  v_live integer;
  v_setup integer;
  v_completed integer;
  v_next_status text;
begin
  if p_event_id is null then
    return;
  end if;

  select
    count(*) filter (where status <> 'cancelled')::integer,
    count(*) filter (where status = 'live')::integer,
    count(*) filter (where status = 'setup')::integer,
    count(*) filter (where status = 'completed')::integer
  into v_total, v_live, v_setup, v_completed
  from public.club_tournaments
  where club_id = p_club_id and event_id = p_event_id;

  if v_total = 0 then
    v_next_status := 'cancelled';
  elsif v_live > 0 or (v_completed > 0 and v_setup > 0) then
    v_next_status := 'live';
  elsif v_completed = v_total then
    v_next_status := 'completed';
  else
    v_next_status := 'setup';
  end if;

  update public.club_tournament_events
  set status = v_next_status,
      updated_at = clock_timestamp()
  where id = p_event_id and club_id = p_club_id and status <> 'cancelled';
end;
$$;

create or replace function private.tournament_match_label(
  p_format text,
  p_stage text,
  p_pool_label text,
  p_round integer,
  p_total_rounds integer,
  p_match_order integer
)
returns text
language sql immutable security definer set search_path = ''
as $$
  select case
    when p_format = 'random_queue' or p_stage = 'queue' then 'Game ' || p_match_order
    when p_format = 'king_of_the_court' or p_stage = 'kotc' then 'Court King #' || p_match_order
    when p_stage = 'third_place' then 'Bronze Match'
    when p_stage = 'grand_finals' then 'Grand Finals'
    when p_stage = 'grand_finals_reset' then 'Grand Finals (Reset)'
    when p_stage = 'pool' then 'Pool ' || coalesce(p_pool_label, 'A') || ' · Rd ' || p_round
    when p_stage = 'round_robin' then 'Round Robin · Rd ' || p_round
    when p_stage = 'swiss' then 'Swiss · Rd ' || p_round
    when p_stage = 'winners' then
      case
        when p_round >= p_total_rounds then 'Winners Finals'
        when p_round = p_total_rounds - 1 and p_total_rounds >= 2 then 'Winners Semis'
        else 'Winners R' || p_round
      end
    when p_stage = 'losers' then
      case
        when p_round >= p_total_rounds then 'Losers Finals'
        else 'Losers R' || greatest(p_round - 100, 1)
      end
    else private.tournament_round_label('single_elimination', p_round, p_total_rounds, p_match_order)
  end;
$$;

-- Team standings with pickleball tiebreakers:
--   1. Wins DESC
--   2. Head-to-Head (for 2-way ties on wins)
--   3. Point Diff DESC (summed over set_scores if present)
--   4. Points For DESC
--   5. Seed ASC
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
  ),
  h2h as (
    -- Head-to-head bonus (1 or 0) ONLY when exactly 2 teams share the same win count.
    select
      a.team_id,
      case
        when (select count(*) from agg b where b.wins = a.wins) = 2 then
          coalesce((
            select sum(case when ms.won then 1 else -1 end)::integer
            from match_sides ms
            join agg opp on opp.team_id = ms.opp_id and opp.wins = a.wins and opp.team_id <> a.team_id
            where ms.team_id = a.team_id and ms.match_status = 'completed'
          ), 0)
        else 0
      end as h2h_edge
    from agg a
  )
  select
    row_number() over (
      order by
        a.is_withdrawn asc,
        a.wins desc,
        h.h2h_edge desc,
        a.score_diff desc,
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
  join h2h h on h.team_id = a.team_id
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
    select jsonb_agg(to_jsonb(r) order by r.rank)
    from private.tournament_team_standings_rows(p_club_id, p_tournament_id, p_pool_label) r
  ), '[]'::jsonb);
$$;

-- ---------------------------------------------------------------------------
-- 3. Draw generators for all drawn formats
-- ---------------------------------------------------------------------------

create or replace function private.ensure_tournament_teams_for_draw(
  p_club_id uuid,
  p_tournament_id uuid
)
returns uuid[]
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_entry_ids uuid[];
  v_member_ids uuid[];
  v_names text[];
  v_entry_count integer;
  v_team_count integer;
  v_team_ids uuid[] := '{}'::uuid[];
  v_e1 uuid;
  v_e2 uuid;
  v_m1 uuid;
  v_m2 uuid;
  v_n1 text;
  v_n2 text;
  v_team_name text;
  v_team_id uuid;
  v_idx integer;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if v_t.team_mode = 'fixed' then
    select count(*)::integer into v_team_count
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id;

    if v_team_count = 0 then
      if v_t.team_size = 1 then
        -- Singles fixed seeding: materialize 1 team per active entry in seed_order.
        for v_e1, v_m1, v_n1 in
          select e.id, e.member_id, private.entry_display_name(e.id)
          from public.club_tournament_entries e
          where e.club_id = p_club_id and e.tournament_id = p_tournament_id and e.is_active
          order by e.seed_order asc, e.created_at asc, e.id asc
        loop
          v_team_count := v_team_count + 1;
          insert into public.club_tournament_teams (
            club_id, tournament_id, seed, name, player_1_id, player_2_id, entry_1_id, entry_2_id
          )
          values (
            p_club_id, p_tournament_id, v_team_count, left(v_n1, 160), v_m1, null, v_e1, null
          );
        end loop;
      else
        raise exception 'Create doubles teams before generating the draw, or switch to random pairs' using errcode = '22023';
      end if;
    end if;

    -- Re-normalize seeds 1..N while keeping existing relative seed order.
    with ordered as (
      select tt.id, row_number() over (order by tt.seed asc, tt.created_at asc, tt.id asc)::integer as new_seed
      from public.club_tournament_teams tt
      where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id
    )
    update public.club_tournament_teams tt
    set seed = o.new_seed + 10000
    from ordered o
    where tt.id = o.id;

    update public.club_tournament_teams tt
    set seed = tt.seed - 10000
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id and tt.seed > 10000;

    select coalesce(array_agg(tt.id order by tt.seed asc), '{}'::uuid[])
    into v_team_ids
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id and not tt.is_withdrawn;

    v_team_count := coalesce(array_length(v_team_ids, 1), 0);
    if v_team_count < 2 then
      raise exception 'Need at least 2 teams to generate the draw' using errcode = '22023';
    end if;
    if v_team_count > 32 then
      raise exception 'Brackets support up to 32 teams' using errcode = '22023';
    end if;
    return v_team_ids;
  end if;

  -- Random pairs mode: shuffle active entries and build teams.
  select
    coalesce(array_agg(s.id order by s.ord), '{}'::uuid[]),
    coalesce(array_agg(s.member_id order by s.ord), '{}'::uuid[]),
    coalesce(array_agg(s.disp order by s.ord), '{}'::text[])
  into v_entry_ids, v_member_ids, v_names
  from (
    select
      e.id,
      e.member_id,
      private.entry_display_name(e.id) as disp,
      row_number() over (order by random()) as ord
    from public.club_tournament_entries e
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id and e.is_active
  ) s;

  v_entry_count := coalesce(array_length(v_entry_ids, 1), 0);
  if v_t.team_size = 1 and v_entry_count < 2 then
    raise exception 'Add at least 2 players to create a singles draw' using errcode = '22023';
  end if;
  if v_t.team_size = 2 and (v_entry_count < 4 or mod(v_entry_count, 2) <> 0) then
    raise exception 'Doubles draws need an even number of players (at least 4)' using errcode = '22023';
  end if;

  v_team_count := v_entry_count / v_t.team_size;
  if v_team_count > 32 then
    raise exception 'Brackets support up to 32 teams' using errcode = '22023';
  end if;

  delete from public.club_tournament_teams
  where club_id = p_club_id and tournament_id = p_tournament_id;

  for v_idx in 1..v_team_count loop
    if v_t.team_size = 1 then
      v_e1 := v_entry_ids[v_idx];
      v_e2 := null;
      v_m1 := v_member_ids[v_idx];
      v_m2 := null;
      v_team_name := left(v_names[v_idx], 160);
    else
      v_e1 := v_entry_ids[(v_idx - 1) * 2 + 1];
      v_e2 := v_entry_ids[(v_idx - 1) * 2 + 2];
      v_m1 := v_member_ids[(v_idx - 1) * 2 + 1];
      v_m2 := v_member_ids[(v_idx - 1) * 2 + 2];
      v_team_name := left(v_names[(v_idx - 1) * 2 + 1] || ' / ' || v_names[(v_idx - 1) * 2 + 2], 160);
    end if;

    insert into public.club_tournament_teams (
      club_id, tournament_id, seed, name, player_1_id, player_2_id, entry_1_id, entry_2_id
    )
    values (
      p_club_id, p_tournament_id, v_idx, v_team_name, v_m1, v_m2, v_e1, v_e2
    )
    returning id into v_team_id;

    v_team_ids := v_team_ids || v_team_id;
  end loop;

  return v_team_ids;
end;
$$;

create or replace function private.team_roster_arrays(
  p_team_id uuid,
  out member_ids uuid[],
  out entry_ids uuid[]
)
language sql stable security definer set search_path = ''
as $$
  select
    coalesce(
      case
        when tt.player_1_id is not null and tt.player_2_id is not null then array[tt.player_1_id, tt.player_2_id]
        when tt.player_1_id is not null then array[tt.player_1_id]
        when tt.player_2_id is not null then array[tt.player_2_id]
        else '{}'::uuid[]
      end,
      '{}'::uuid[]
    ),
    coalesce(
      case
        when tt.entry_1_id is not null and tt.entry_2_id is not null then array[tt.entry_1_id, tt.entry_2_id]
        when tt.entry_1_id is not null then array[tt.entry_1_id]
        when tt.entry_2_id is not null then array[tt.entry_2_id]
        else '{}'::uuid[]
      end,
      '{}'::uuid[]
    )
  from public.club_tournament_teams tt
  where tt.id = p_team_id;
$$;

create or replace function private.build_single_elim_stage(
  p_club_id uuid,
  p_tournament_id uuid,
  p_team_ids uuid[],
  p_start_round integer default 1,
  p_stage text default 'main',
  p_has_third_place boolean default false
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_team_count integer := coalesce(array_length(p_team_ids, 1), 0);
  v_bracket_size integer := 2;
  v_total_rounds integer := 1;
  v_seed_order integer[] := array[1, 2];
  v_next_order integer[];
  v_cur_size integer := 2;
  v_round_offset integer;
  v_round integer;
  v_match_count integer;
  v_match_idx integer;
  v_next_round_ids uuid[] := '{}'::uuid[];
  v_cur_round_ids uuid[] := '{}'::uuid[];
  v_next_match_id uuid;
  v_next_side text;
  v_third_place_id uuid := null;
  v_loser_next_id uuid;
  v_loser_next_side text;
  v_new_match_id uuid;
  v_seed_a integer;
  v_seed_b integer;
  v_ta_id uuid;
  v_tb_id uuid;
  v_ta_players uuid[];
  v_ta_entries uuid[];
  v_tb_players uuid[];
  v_tb_entries uuid[];
begin
  if v_team_count < 2 or v_team_count > 32 then
    raise exception 'Knockout brackets support 2 to 32 teams' using errcode = '22023';
  end if;

  while v_bracket_size < v_team_count loop
    v_bracket_size := v_bracket_size * 2;
    v_total_rounds := v_total_rounds + 1;
  end loop;

  while v_cur_size < v_bracket_size loop
    v_next_order := '{}'::integer[];
    for v_match_idx in 1..v_cur_size loop
      v_next_order := v_next_order
        || v_seed_order[v_match_idx]
        || ((v_cur_size * 2) + 1 - v_seed_order[v_match_idx]);
    end loop;
    v_seed_order := v_next_order;
    v_cur_size := v_cur_size * 2;
  end loop;

  if p_has_third_place and v_team_count >= 4 and v_total_rounds >= 2 then
    insert into public.club_tournament_matches (
      club_id, tournament_id, round_number, match_order, stage, status
    )
    values (
      p_club_id, p_tournament_id, p_start_round + v_total_rounds - 1, 2, 'third_place', 'pending'
    )
    returning id into v_third_place_id;
  end if;

  for v_round_offset in reverse v_total_rounds..1 loop
    v_round := p_start_round + v_round_offset - 1;
    v_match_count := (power(2, v_total_rounds - v_round_offset))::integer;
    v_cur_round_ids := '{}'::uuid[];

    for v_match_idx in 1..v_match_count loop
      if v_round_offset = v_total_rounds then
        v_next_match_id := null;
        v_next_side := null;
      else
        v_next_match_id := v_next_round_ids[((v_match_idx - 1) / 2) + 1];
        v_next_side := case when mod(v_match_idx, 2) = 1 then 'a' else 'b' end;
      end if;

      if v_third_place_id is not null and v_round_offset = v_total_rounds - 1 then
        v_loser_next_id := v_third_place_id;
        v_loser_next_side := case when v_match_idx = 1 then 'a' else 'b' end;
      else
        v_loser_next_id := null;
        v_loser_next_side := null;
      end if;

      if v_round_offset = 1 then
        v_seed_a := v_seed_order[(v_match_idx - 1) * 2 + 1];
        v_seed_b := v_seed_order[(v_match_idx - 1) * 2 + 2];

        v_ta_id := p_team_ids[v_seed_a];
        select member_ids, entry_ids into v_ta_players, v_ta_entries
        from private.team_roster_arrays(v_ta_id);

        if v_seed_b <= v_team_count then
          v_tb_id := p_team_ids[v_seed_b];
          select member_ids, entry_ids into v_tb_players, v_tb_entries
          from private.team_roster_arrays(v_tb_id);

          insert into public.club_tournament_matches (
            club_id, tournament_id, round_number, match_order, stage,
            team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
            team_a_entry_ids, team_b_entry_ids,
            status, next_match_id, next_match_side, loser_next_match_id, loser_next_match_side
          )
          values (
            p_club_id, p_tournament_id, v_round, v_match_idx, p_stage,
            v_ta_id, v_tb_id, v_ta_players, v_tb_players,
            v_ta_entries, v_tb_entries,
            'ready', v_next_match_id, v_next_side, v_loser_next_id, v_loser_next_side
          )
          returning id into v_new_match_id;
        else
          insert into public.club_tournament_matches (
            club_id, tournament_id, round_number, match_order, stage,
            team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
            team_a_entry_ids, team_b_entry_ids,
            status, winner_side, next_match_id, next_match_side, completed_at
          )
          values (
            p_club_id, p_tournament_id, v_round, v_match_idx, p_stage,
            v_ta_id, null, v_ta_players, '{}'::uuid[],
            v_ta_entries, '{}'::uuid[],
            'bye', 'a', v_next_match_id, v_next_side, now()
          )
          returning id into v_new_match_id;

          if v_next_match_id is not null then
            if v_next_side = 'a' then
              update public.club_tournament_matches
              set team_a_id = v_ta_id,
                  team_a_player_ids = v_ta_players,
                  team_a_entry_ids = v_ta_entries
              where id = v_next_match_id;
            else
              update public.club_tournament_matches
              set team_b_id = v_ta_id,
                  team_b_player_ids = v_ta_players,
                  team_b_entry_ids = v_ta_entries
              where id = v_next_match_id;
            end if;
          end if;
        end if;
      else
        insert into public.club_tournament_matches (
          club_id, tournament_id, round_number, match_order, stage,
          status, next_match_id, next_match_side, loser_next_match_id, loser_next_match_side
        )
        values (
          p_club_id, p_tournament_id, v_round, v_match_idx, p_stage,
          'pending', v_next_match_id, v_next_side, v_loser_next_id, v_loser_next_side
        )
        returning id into v_new_match_id;
      end if;

      v_cur_round_ids := v_cur_round_ids || v_new_match_id;
    end loop;

    v_next_round_ids := v_cur_round_ids;
  end loop;

  update public.club_tournament_matches
  set status = 'ready'
  where club_id = p_club_id
    and tournament_id = p_tournament_id
    and round_number >= p_start_round
    and status = 'pending'
    and team_a_id is not null
    and team_b_id is not null;
end;
$$;

create or replace function private.propagate_double_elim_byes(
  p_club_id uuid,
  p_tournament_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_iter integer;
  v_changed boolean;
  v_lm record;
  v_dead_a boolean;
  v_dead_b boolean;
  v_win_team_id uuid;
  v_win_players uuid[];
  v_win_entries uuid[];
  v_win_side text;
begin
  for v_iter in 1..12 loop
    v_changed := false;

    for v_lm in
      select m.*
      from public.club_tournament_matches m
      where m.club_id = p_club_id
        and m.tournament_id = p_tournament_id
        and m.status = 'pending'
        and m.stage in ('winners', 'losers')
      order by m.round_number asc, m.match_order asc
    loop
      -- Side A dead check: any match feeding side A ended in a BYE with no advancing team (or loser-drop from a BYE)
      select exists (
        select 1 from public.club_tournament_matches f
        where f.tournament_id = p_tournament_id
          and f.status = 'bye'
          and (
            (f.loser_next_match_id = v_lm.id and f.loser_next_match_side = 'a')
            or (f.next_match_id = v_lm.id and f.next_match_side = 'a' and f.winner_side is null)
          )
      ) into v_dead_a;

      select exists (
        select 1 from public.club_tournament_matches f
        where f.tournament_id = p_tournament_id
          and f.status = 'bye'
          and (
            (f.loser_next_match_id = v_lm.id and f.loser_next_match_side = 'b')
            or (f.next_match_id = v_lm.id and f.next_match_side = 'b' and f.winner_side is null)
          )
      ) into v_dead_b;

      if v_dead_a and v_dead_b then
        update public.club_tournament_matches
        set status = 'bye', winner_side = null, completed_at = coalesce(completed_at, now())
        where id = v_lm.id;
        v_changed := true;
      elsif (v_dead_a and v_lm.team_b_id is not null) or (v_dead_b and v_lm.team_a_id is not null) then
        if v_lm.team_a_id is not null then
          v_win_side := 'a';
          v_win_team_id := v_lm.team_a_id;
          v_win_players := v_lm.team_a_player_ids;
          v_win_entries := v_lm.team_a_entry_ids;
        else
          v_win_side := 'b';
          v_win_team_id := v_lm.team_b_id;
          v_win_players := v_lm.team_b_player_ids;
          v_win_entries := v_lm.team_b_entry_ids;
        end if;

        update public.club_tournament_matches
        set status = 'bye', winner_side = v_win_side, completed_at = coalesce(completed_at, now())
        where id = v_lm.id;

        if v_lm.next_match_id is not null then
          if v_lm.next_match_side = 'a' then
            update public.club_tournament_matches
            set team_a_id = v_win_team_id,
                team_a_player_ids = v_win_players,
                team_a_entry_ids = v_win_entries
            where id = v_lm.next_match_id;
          else
            update public.club_tournament_matches
            set team_b_id = v_win_team_id,
                team_b_player_ids = v_win_players,
                team_b_entry_ids = v_win_entries
            where id = v_lm.next_match_id;
          end if;
        end if;
        v_changed := true;
      elsif v_lm.team_a_id is not null and v_lm.team_b_id is not null then
        update public.club_tournament_matches
        set status = 'ready'
        where id = v_lm.id and status = 'pending';
        v_changed := true;
      end if;
    end loop;

    update public.club_tournament_matches
    set status = 'ready'
    where club_id = p_club_id
      and tournament_id = p_tournament_id
      and stage = 'grand_finals'
      and status = 'pending'
      and team_a_id is not null
      and team_b_id is not null;

    exit when not v_changed;
  end loop;
end;
$$;

create or replace function private.build_double_elim_draw(
  p_club_id uuid,
  p_tournament_id uuid,
  p_team_ids uuid[]
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_team_count integer := coalesce(array_length(p_team_ids, 1), 0);
  v_bracket_size integer := 4;
  v_w_rounds integer := 2;
  v_seed_order integer[] := array[1, 2];
  v_next_order integer[];
  v_cur_size integer := 2;
  v_gf_id uuid;
  v_gf_reset_id uuid;
  v_l_rounds integer;
  v_l_round_ids uuid[][];
  v_cur_l_ids uuid[];
  v_prev_l_ids uuid[];
  v_w_round_ids uuid[][];
  v_cur_w_ids uuid[];
  v_next_w_ids uuid[];
  v_l_round integer;
  v_w_round integer;
  v_match_count integer;
  v_idx integer;
  v_next_match_id uuid;
  v_next_side text;
  v_loser_next_id uuid;
  v_loser_next_side text;
  v_new_id uuid;
  v_drop_idx integer;
  v_seed_a integer;
  v_seed_b integer;
  v_ta_id uuid;
  v_tb_id uuid;
  v_ta_players uuid[];
  v_ta_entries uuid[];
  v_tb_players uuid[];
  v_tb_entries uuid[];
  v_drop_list uuid[];
  v_rev boolean;
begin
  if v_team_count < 3 or v_team_count > 32 then
    raise exception 'Double elimination supports 3 to 32 teams' using errcode = '22023';
  end if;

  while v_bracket_size < v_team_count loop
    v_bracket_size := v_bracket_size * 2;
    v_w_rounds := v_w_rounds + 1;
  end loop;

  while v_cur_size < v_bracket_size loop
    v_next_order := '{}'::integer[];
    for v_idx in 1..v_cur_size loop
      v_next_order := v_next_order
        || v_seed_order[v_idx]
        || ((v_cur_size * 2) + 1 - v_seed_order[v_idx]);
    end loop;
    v_seed_order := v_next_order;
    v_cur_size := v_cur_size * 2;
  end loop;

  -- Grand Finals Reset (round 202) and Grand Finals (round 201)
  insert into public.club_tournament_matches (
    club_id, tournament_id, round_number, match_order, stage, status
  )
  values (
    p_club_id, p_tournament_id, 202, 1, 'grand_finals_reset', 'pending'
  )
  returning id into v_gf_reset_id;

  insert into public.club_tournament_matches (
    club_id, tournament_id, round_number, match_order, stage, status, next_match_id, next_match_side
  )
  values (
    p_club_id, p_tournament_id, 201, 1, 'grand_finals', 'pending', v_gf_reset_id, 'a'
  )
  returning id into v_gf_id;

  -- Build Losers bracket from Losers Finals (2*(W-1)) down to L1 (1).
  v_l_rounds := 2 * (v_w_rounds - 1);
  v_prev_l_ids := array[v_gf_id];
  v_l_round_ids := array_fill(null::uuid, array[v_l_rounds, v_bracket_size]);

  for v_l_round in reverse v_l_rounds..1 loop
    -- Matches in Losers round r: B / 2^(floor((r+1)/2) + 1)
    v_match_count := (v_bracket_size / power(2, ((v_l_round + 1) / 2) + 1)::integer)::integer;
    v_cur_l_ids := '{}'::uuid[];

    for v_idx in 1..v_match_count loop
      if v_l_round = v_l_rounds then
        v_next_match_id := v_gf_id;
        v_next_side := 'b';
      elsif mod(v_l_round, 2) = 1 then
        -- Odd Losers round -> 1-to-1 into next even Losers round side 'a'
        v_next_match_id := v_prev_l_ids[v_idx];
        v_next_side := 'a';
      else
        -- Even Losers round -> pairs into next odd Losers round
        v_next_match_id := v_prev_l_ids[((v_idx - 1) / 2) + 1];
        v_next_side := case when mod(v_idx, 2) = 1 then 'a' else 'b' end;
      end if;

      insert into public.club_tournament_matches (
        club_id, tournament_id, round_number, match_order, stage,
        status, next_match_id, next_match_side
      )
      values (
        p_club_id, p_tournament_id, 100 + v_l_round, v_idx, 'losers',
        'pending', v_next_match_id, v_next_side
      )
      returning id into v_new_id;

      v_cur_l_ids := v_cur_l_ids || v_new_id;
      v_l_round_ids[v_l_round][v_idx] := v_new_id;
    end loop;

    v_prev_l_ids := v_cur_l_ids;
  end loop;

  -- Build Winners bracket from Winners Finals (W) down to W1 (1), wiring loser_next_match_id into Losers.
  v_next_w_ids := array[v_gf_id];
  for v_w_round in reverse v_w_rounds..1 loop
    v_match_count := (power(2, v_w_rounds - v_w_round))::integer;
    v_cur_w_ids := '{}'::uuid[];

    for v_idx in 1..v_match_count loop
      if v_w_round = v_w_rounds then
        v_next_match_id := v_gf_id;
        v_next_side := 'a';
      else
        v_next_match_id := v_next_w_ids[((v_idx - 1) / 2) + 1];
        v_next_side := case when mod(v_idx, 2) = 1 then 'a' else 'b' end;
      end if;

      if v_w_round = 1 then
        v_loser_next_id := v_l_round_ids[1][((v_idx - 1) / 2) + 1];
        v_loser_next_side := case when mod(v_idx, 2) = 1 then 'a' else 'b' end;
      else
        -- W-round k>=2 drops into even Losers round 2*(k-1), side 'b' (reverse on odd drops to prevent rematches)
        v_l_round := 2 * (v_w_round - 1);
        v_rev := mod(v_w_round, 2) = 0;
        v_drop_idx := case when v_rev then (v_match_count - v_idx + 1) else v_idx end;
        v_loser_next_id := v_l_round_ids[v_l_round][v_drop_idx];
        v_loser_next_side := 'b';
      end if;

      if v_w_round = 1 then
        v_seed_a := v_seed_order[(v_idx - 1) * 2 + 1];
        v_seed_b := v_seed_order[(v_idx - 1) * 2 + 2];

        v_ta_id := p_team_ids[v_seed_a];
        select member_ids, entry_ids into v_ta_players, v_ta_entries
        from private.team_roster_arrays(v_ta_id);

        if v_seed_b <= v_team_count then
          v_tb_id := p_team_ids[v_seed_b];
          select member_ids, entry_ids into v_tb_players, v_tb_entries
          from private.team_roster_arrays(v_tb_id);

          insert into public.club_tournament_matches (
            club_id, tournament_id, round_number, match_order, stage,
            team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
            team_a_entry_ids, team_b_entry_ids,
            status, next_match_id, next_match_side, loser_next_match_id, loser_next_match_side
          )
          values (
            p_club_id, p_tournament_id, 1, v_idx, 'winners',
            v_ta_id, v_tb_id, v_ta_players, v_tb_players,
            v_ta_entries, v_tb_entries,
            'ready', v_next_match_id, v_next_side, v_loser_next_id, v_loser_next_side
          )
          returning id into v_new_id;
        else
          insert into public.club_tournament_matches (
            club_id, tournament_id, round_number, match_order, stage,
            team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
            team_a_entry_ids, team_b_entry_ids,
            status, winner_side, next_match_id, next_match_side, loser_next_match_id, loser_next_match_side, completed_at
          )
          values (
            p_club_id, p_tournament_id, 1, v_idx, 'winners',
            v_ta_id, null, v_ta_players, '{}'::uuid[],
            v_ta_entries, '{}'::uuid[],
            'bye', 'a', v_next_match_id, v_next_side, v_loser_next_id, v_loser_next_side, now()
          )
          returning id into v_new_id;

          if v_next_side = 'a' then
            update public.club_tournament_matches
            set team_a_id = v_ta_id, team_a_player_ids = v_ta_players, team_a_entry_ids = v_ta_entries
            where id = v_next_match_id;
          else
            update public.club_tournament_matches
            set team_b_id = v_ta_id, team_b_player_ids = v_ta_players, team_b_entry_ids = v_ta_entries
            where id = v_next_match_id;
          end if;
        end if;
      else
        insert into public.club_tournament_matches (
          club_id, tournament_id, round_number, match_order, stage,
          status, next_match_id, next_match_side, loser_next_match_id, loser_next_match_side
        )
        values (
          p_club_id, p_tournament_id, v_w_round, v_idx, 'winners',
          'pending', v_next_match_id, v_next_side, v_loser_next_id, v_loser_next_side
        )
        returning id into v_new_id;
      end if;

      v_cur_w_ids := v_cur_w_ids || v_new_id;
    end loop;

    v_next_w_ids := v_cur_w_ids;
  end loop;

  perform private.propagate_double_elim_byes(p_club_id, p_tournament_id);
end;
$$;

create or replace function private.build_round_robin_matches(
  p_club_id uuid,
  p_tournament_id uuid,
  p_team_ids uuid[],
  p_stage text default 'round_robin',
  p_pool_label text default null
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n integer := coalesce(array_length(p_team_ids, 1), 0);
  v_slots uuid[];
  v_total_slots integer;
  v_rounds integer;
  v_half integer;
  v_round integer;
  v_i integer;
  v_ta_id uuid;
  v_tb_id uuid;
  v_ta_players uuid[];
  v_ta_entries uuid[];
  v_tb_players uuid[];
  v_tb_entries uuid[];
  v_next_order integer;
  v_rotated uuid[];
begin
  if v_n < 2 or v_n > 24 then
    raise exception 'Round Robin supports 2 to 24 teams per group' using errcode = '22023';
  end if;

  v_slots := p_team_ids;
  if mod(v_n, 2) = 1 then
    v_slots := v_slots || null::uuid;
  end if;
  v_total_slots := array_length(v_slots, 1);
  v_rounds := v_total_slots - 1;
  v_half := v_total_slots / 2;

  for v_round in 1..v_rounds loop
    select coalesce(max(m.match_order), 0)
    into v_next_order
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.round_number = v_round;

    for v_i in 1..v_half loop
      v_ta_id := v_slots[v_i];
      v_tb_id := v_slots[v_total_slots - v_i + 1];

      if v_ta_id is not null and v_tb_id is not null then
        -- Alternate home/away for slot 1 fairness
        if mod(v_round, 2) = 0 and v_i = 1 then
          v_ta_id := v_slots[v_total_slots];
          v_tb_id := v_slots[1];
        end if;

        select member_ids, entry_ids into v_ta_players, v_ta_entries from private.team_roster_arrays(v_ta_id);
        select member_ids, entry_ids into v_tb_players, v_tb_entries from private.team_roster_arrays(v_tb_id);
        v_next_order := v_next_order + 1;

        insert into public.club_tournament_matches (
          club_id, tournament_id, round_number, match_order, stage, pool_label,
          team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
          team_a_entry_ids, team_b_entry_ids, status
        )
        values (
          p_club_id, p_tournament_id, v_round, v_next_order, p_stage, p_pool_label,
          v_ta_id, v_tb_id, v_ta_players, v_tb_players,
          v_ta_entries, v_tb_entries, 'ready'
        );
      end if;
    end loop;

    -- Circle rotation: fix slot 1, rotate slots 2..N clockwise by 1
    v_rotated := array[v_slots[1], v_slots[v_total_slots]];
    for v_i in 2..(v_total_slots - 1) loop
      v_rotated := v_rotated || v_slots[v_i];
    end loop;
    v_slots := v_rotated;
  end loop;
end;
$$;

create or replace function private.build_pools_draw(
  p_club_id uuid,
  p_tournament_id uuid,
  p_team_ids uuid[]
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_team_count integer := coalesce(array_length(p_team_ids, 1), 0);
  v_pool_count integer;
  v_pool_labels text[] := array['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  v_pool_teams uuid[][];
  v_idx integer;
  v_row integer;
  v_col integer;
  v_pool_idx integer;
  v_label text;
  v_group uuid[];
begin
  select * into v_t from public.club_tournaments where id = p_tournament_id and club_id = p_club_id;

  v_pool_count := coalesce(
    v_t.pool_count,
    case
      when v_team_count >= 20 then 8
      when v_team_count >= 10 then 4
      else 2
    end
  );

  if v_pool_count < 2 or v_pool_count > 8 then
    raise exception 'Choose between 2 and 8 pools' using errcode = '22023';
  end if;
  if v_team_count < v_pool_count * 2 then
    raise exception 'Need at least % teams for % pools', (v_pool_count * 2), v_pool_count using errcode = '22023';
  end if;

  update public.club_tournament_teams
  set pool_label = null
  where club_id = p_club_id and tournament_id = p_tournament_id;

  -- Snake seeding into pools A..H
  for v_idx in 1..v_team_count loop
    v_row := (v_idx - 1) / v_pool_count;
    v_col := mod(v_idx - 1, v_pool_count);
    v_pool_idx := case when mod(v_row, 2) = 0 then v_col + 1 else v_pool_count - v_col end;
    v_label := v_pool_labels[v_pool_idx];

    update public.club_tournament_teams
    set pool_label = v_label
    where id = p_team_ids[v_idx] and club_id = p_club_id;
  end loop;

  for v_pool_idx in 1..v_pool_count loop
    v_label := v_pool_labels[v_pool_idx];
    select coalesce(array_agg(tt.id order by tt.seed asc), '{}'::uuid[])
    into v_group
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id
      and tt.tournament_id = p_tournament_id
      and tt.pool_label = v_label
      and not tt.is_withdrawn;

    if coalesce(array_length(v_group, 1), 0) >= 2 then
      perform private.build_round_robin_matches(p_club_id, p_tournament_id, v_group, 'pool', v_label);
    end if;
  end loop;
end;
$$;

create or replace function private.build_swiss_round(
  p_club_id uuid,
  p_tournament_id uuid,
  p_round_number integer
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ordered_ids uuid[];
  v_bye_team_id uuid := null;
  v_pool uuid[];
  v_n integer;
  v_used boolean[];
  v_i integer;
  v_j integer;
  v_partner integer;
  v_ta_id uuid;
  v_tb_id uuid;
  v_ta_players uuid[];
  v_ta_entries uuid[];
  v_tb_players uuid[];
  v_tb_entries uuid[];
  v_match_order integer := 0;
  v_had_played boolean;
begin
  if p_round_number = 1 then
    select coalesce(array_agg(tt.id order by tt.seed asc), '{}'::uuid[])
    into v_ordered_ids
    from public.club_tournament_teams tt
    where tt.club_id = p_club_id and tt.tournament_id = p_tournament_id and not tt.is_withdrawn;
  else
    select coalesce(array_agg(r.team_id order by r.rank asc), '{}'::uuid[])
    into v_ordered_ids
    from private.tournament_team_standings_rows(p_club_id, p_tournament_id, null) r
    where not r.is_withdrawn;
  end if;

  v_n := coalesce(array_length(v_ordered_ids, 1), 0);
  if v_n < 2 then
    raise exception 'Swiss rounds require at least 2 active teams' using errcode = '22023';
  end if;

  if mod(v_n, 2) = 1 then
    -- Lowest-ranked team that has not yet had a bye gets the bye.
    for v_i in reverse v_n..1 loop
      if not exists (
        select 1 from public.club_tournament_matches m
        where m.club_id = p_club_id
          and m.tournament_id = p_tournament_id
          and m.status = 'bye'
          and m.team_a_id = v_ordered_ids[v_i]
      ) then
        v_bye_team_id := v_ordered_ids[v_i];
        exit;
      end if;
    end loop;
    if v_bye_team_id is null then
      v_bye_team_id := v_ordered_ids[v_n];
    end if;

    select coalesce(array_agg(x order by u_ord), '{}'::uuid[])
    into v_pool
    from unnest(v_ordered_ids) with ordinality as u(x, u_ord)
    where x <> v_bye_team_id;
  else
    v_pool := v_ordered_ids;
  end if;

  v_n := coalesce(array_length(v_pool, 1), 0);
  v_used := array_fill(false, array[v_n]);

  if p_round_number = 1 then
    -- Standard Swiss Round 1: top half vs bottom half (1 vs N/2+1, ...)
    for v_i in 1..(v_n / 2) loop
      v_ta_id := v_pool[v_i];
      v_tb_id := v_pool[(v_n / 2) + v_i];
      select member_ids, entry_ids into v_ta_players, v_ta_entries from private.team_roster_arrays(v_ta_id);
      select member_ids, entry_ids into v_tb_players, v_tb_entries from private.team_roster_arrays(v_tb_id);
      v_match_order := v_match_order + 1;
      insert into public.club_tournament_matches (
        club_id, tournament_id, round_number, match_order, stage,
        team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
        team_a_entry_ids, team_b_entry_ids, status
      )
      values (
        p_club_id, p_tournament_id, p_round_number, v_match_order, 'swiss',
        v_ta_id, v_tb_id, v_ta_players, v_tb_players,
        v_ta_entries, v_tb_entries, 'ready'
      );
    end loop;
  else
    for v_i in 1..v_n loop
      continue when v_used[v_i];
      v_used[v_i] := true;
      v_partner := null;

      -- First pass: pick highest-ranked unused opponent not yet played.
      for v_j in (v_i + 1)..v_n loop
        continue when v_used[v_j];
        select exists (
          select 1 from public.club_tournament_matches m
          where m.club_id = p_club_id
            and m.tournament_id = p_tournament_id
            and m.status <> 'voided'
            and (
              (m.team_a_id = v_pool[v_i] and m.team_b_id = v_pool[v_j])
              or (m.team_a_id = v_pool[v_j] and m.team_b_id = v_pool[v_i])
            )
        ) into v_had_played;
        if not v_had_played then
          v_partner := v_j;
          exit;
        end if;
      end loop;

      -- Fallback if all remaining opponents were already played.
      if v_partner is null then
        for v_j in (v_i + 1)..v_n loop
          if not v_used[v_j] then
            v_partner := v_j;
            exit;
          end if;
        end loop;
      end if;

      v_used[v_partner] := true;
      v_ta_id := v_pool[v_i];
      v_tb_id := v_pool[v_partner];
      select member_ids, entry_ids into v_ta_players, v_ta_entries from private.team_roster_arrays(v_ta_id);
      select member_ids, entry_ids into v_tb_players, v_tb_entries from private.team_roster_arrays(v_tb_id);
      v_match_order := v_match_order + 1;

      insert into public.club_tournament_matches (
        club_id, tournament_id, round_number, match_order, stage,
        team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
        team_a_entry_ids, team_b_entry_ids, status
      )
      values (
        p_club_id, p_tournament_id, p_round_number, v_match_order, 'swiss',
        v_ta_id, v_tb_id, v_ta_players, v_tb_players,
        v_ta_entries, v_tb_entries, 'ready'
      );
    end loop;
  end if;

  if v_bye_team_id is not null then
    select member_ids, entry_ids into v_ta_players, v_ta_entries from private.team_roster_arrays(v_bye_team_id);
    v_match_order := v_match_order + 1;
    insert into public.club_tournament_matches (
      club_id, tournament_id, round_number, match_order, stage,
      team_a_id, team_b_id, team_a_player_ids, team_b_player_ids,
      team_a_entry_ids, team_b_entry_ids, status, winner_side, completed_at
    )
    values (
      p_club_id, p_tournament_id, p_round_number, v_match_order, 'swiss',
      v_bye_team_id, null, v_ta_players, '{}'::uuid[],
      v_ta_entries, '{}'::uuid[], 'bye', 'a', now()
    );
  end if;
end;
$$;

-- Preserve exact signature private.build_tournament_bracket_draw(uuid, uuid).
create or replace function private.build_tournament_bracket_draw(
  p_club_id uuid,
  p_tournament_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_team_ids uuid[];
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.format in ('random_queue', 'king_of_the_court') then
    raise exception 'Bracket draws apply only to structured formats' using errcode = '22023';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Teams can only be randomized before the tournament starts' using errcode = '22023';
  end if;

  delete from public.club_tournament_matches
  where club_id = p_club_id and tournament_id = p_tournament_id;

  v_team_ids := private.ensure_tournament_teams_for_draw(p_club_id, p_tournament_id);

  if v_t.format = 'single_elimination' then
    perform private.build_single_elim_stage(p_club_id, p_tournament_id, v_team_ids, 1, 'main', v_t.has_third_place);
  elsif v_t.format = 'double_elimination' then
    perform private.build_double_elim_draw(p_club_id, p_tournament_id, v_team_ids);
  elsif v_t.format = 'round_robin' then
    perform private.build_round_robin_matches(p_club_id, p_tournament_id, v_team_ids, 'round_robin', null);
  elsif v_t.format = 'pools_knockout' then
    perform private.build_pools_draw(p_club_id, p_tournament_id, v_team_ids);
  elsif v_t.format = 'swiss' then
    perform private.build_swiss_round(p_club_id, p_tournament_id, 1);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Queue Mixer & King of the Court draw engine
-- ---------------------------------------------------------------------------

-- Preserve exact signature private.draw_next_tournament_queue_match(uuid, uuid, uuid).
create or replace function private.draw_next_tournament_queue_match(
  p_club_id uuid,
  p_tournament_id uuid,
  p_court_id uuid default null
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_picked uuid[];
  v_team_a_entries uuid[];
  v_team_b_entries uuid[];
  v_team_a_players uuid[];
  v_team_b_players uuid[];
  v_court_id uuid := p_court_id;
  v_court_venue_id uuid;
  v_next_order integer;
  v_match_id uuid;
  v_stage text;
  v_king_streak integer := 0;
  v_prev public.club_tournament_matches;
  v_prev_winners uuid[];
  v_prev_losers uuid[];
  v_prev_streak integer;
  v_cap integer;
  v_needed integer;
  v_king_ok boolean := false;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.format not in ('random_queue', 'king_of_the_court') then
    raise exception 'Random match draws are only available for queue mixer or King of the Court tournaments' using errcode = '22023';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament before drawing queue matches' using errcode = '22023';
  end if;

  if v_court_id is not null then
    select co.venue_id into v_court_venue_id
    from public.courts co
    where co.id = v_court_id and co.club_id = p_club_id;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_t.venue_id is not null and v_court_venue_id <> v_t.venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
  else
    select co.id into v_court_id
    from public.courts co
    where co.club_id = p_club_id
      and co.status <> 'maintenance'
      and (v_t.venue_id is null or co.venue_id = v_t.venue_id)
      and not exists (
        select 1 from public.club_tournament_matches m
        where m.club_id = p_club_id
          and m.status in ('ready', 'playing')
          and m.court_id = co.id
      )
    order by co.name asc, co.id asc
    limit 1;
  end if;

  v_stage := case when v_t.format = 'king_of_the_court' then 'kotc' else 'queue' end;

  if v_t.format = 'king_of_the_court' then
    -- Check last completed match on this court (or latest completed match in division if unassigned).
    select * into v_prev
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status = 'completed'
      and (v_court_id is null or m.court_id = v_court_id)
    order by coalesce(m.completed_at, m.created_at) desc, m.match_order desc
    limit 1;

    if found then
      if v_prev.winner_side = 'a' then
        v_prev_winners := v_prev.team_a_entry_ids;
        v_prev_losers := v_prev.team_b_entry_ids;
        v_prev_streak := coalesce((v_prev.match_meta ->> 'king_streak')::integer, 0) + 1;
      else
        v_prev_winners := v_prev.team_b_entry_ids;
        v_prev_losers := v_prev.team_a_entry_ids;
        v_prev_streak := 1;
      end if;

      v_cap := coalesce(v_t.kotc_win_streak_cap, 999);
      if coalesce(array_length(v_prev_winners, 1), 0) = v_t.team_size
         and v_prev_streak < v_cap
         and (
           select count(*)::integer from public.club_tournament_entries e
           where e.club_id = p_club_id and e.tournament_id = p_tournament_id
             and e.id = any(v_prev_winners) and e.is_active
         ) = v_t.team_size
         and not exists (
           select 1 from public.club_tournament_matches am
           where am.club_id = p_club_id and am.tournament_id = p_tournament_id
             and am.status in ('ready', 'playing')
             and (am.team_a_entry_ids && v_prev_winners or am.team_b_entry_ids && v_prev_winners)
         ) then
        v_king_ok := true;
      end if;
    end if;
  end if;

  if v_king_ok then
    v_team_a_entries := v_prev_winners;
    v_king_streak := v_prev_streak;
    v_needed := v_t.team_size;

    with active_entries as (
      select unnest(m.team_a_entry_ids || m.team_b_entry_ids) as entry_id
      from public.club_tournament_matches m
      where m.club_id = p_club_id
        and m.tournament_id = p_tournament_id
        and m.status in ('ready', 'playing')
    ),
    game_counts as (
      select u.entry_id, count(*)::integer as games
      from public.club_tournament_matches m
      cross join lateral unnest(m.team_a_entry_ids || m.team_b_entry_ids) as u(entry_id)
      where m.club_id = p_club_id
        and m.tournament_id = p_tournament_id
        and m.status = 'completed'
      group by u.entry_id
    ),
    free_challengers as (
      select e.id as entry_id
      from public.club_tournament_entries e
      left join game_counts gc on gc.entry_id = e.id
      where e.club_id = p_club_id
        and e.tournament_id = p_tournament_id
        and e.is_active
        and not (e.id = any(v_team_a_entries))
        and not exists (select 1 from active_entries ae where ae.entry_id = e.id)
      order by
        (case when e.id = any(coalesce(v_prev_losers, '{}'::uuid[])) then 1 else 0 end) asc,
        coalesce(gc.games, 0) asc,
        random()
      limit v_needed
    )
    select coalesce(array_agg(fc.entry_id), '{}'::uuid[])
    into v_team_b_entries
    from free_challengers fc;

    if coalesce(array_length(v_team_b_entries, 1), 0) < v_needed then
      raise exception 'Not enough free players for another match right now. Finish a current game or add more players.' using errcode = '22023';
    end if;
  else
    v_needed := v_t.team_size * 2;
    v_king_streak := 0;

    with active_entries as (
      select unnest(m.team_a_entry_ids || m.team_b_entry_ids) as entry_id
      from public.club_tournament_matches m
      where m.club_id = p_club_id
        and m.tournament_id = p_tournament_id
        and m.status in ('ready', 'playing')
    ),
    game_counts as (
      select u.entry_id, count(*)::integer as games
      from public.club_tournament_matches m
      cross join lateral unnest(m.team_a_entry_ids || m.team_b_entry_ids) as u(entry_id)
      where m.club_id = p_club_id
        and m.tournament_id = p_tournament_id
        and m.status = 'completed'
      group by u.entry_id
    ),
    free_players as (
      select e.id as entry_id
      from public.club_tournament_entries e
      left join game_counts gc on gc.entry_id = e.id
      where e.club_id = p_club_id
        and e.tournament_id = p_tournament_id
        and e.is_active
        and not exists (select 1 from active_entries ae where ae.entry_id = e.id)
      order by coalesce(gc.games, 0) asc, random()
      limit v_needed
    )
    select coalesce(array_agg(fp.entry_id), '{}'::uuid[])
    into v_picked
    from free_players fp;

    if coalesce(array_length(v_picked, 1), 0) < v_needed then
      raise exception 'Not enough free players for another match right now. Finish a current game or add more players.' using errcode = '22023';
    end if;

    if v_t.team_size = 1 then
      v_team_a_entries := array[v_picked[1]];
      v_team_b_entries := array[v_picked[2]];
    else
      with pair_options as (
        select array[v_picked[1], v_picked[2]] as team_a, array[v_picked[3], v_picked[4]] as team_b
        union all
        select array[v_picked[1], v_picked[3]], array[v_picked[2], v_picked[4]]
        union all
        select array[v_picked[1], v_picked[4]], array[v_picked[2], v_picked[3]]
      ),
      scored as (
        select
          po.team_a,
          po.team_b,
          (
            select count(*)::integer
            from public.club_tournament_matches m
            where m.club_id = p_club_id
              and m.tournament_id = p_tournament_id
              and m.status <> 'voided'
              and (
                m.team_a_entry_ids @> po.team_a
                or m.team_b_entry_ids @> po.team_a
                or m.team_a_entry_ids @> po.team_b
                or m.team_b_entry_ids @> po.team_b
              )
          ) as repeat_partners
        from pair_options po
      )
      select s.team_a, s.team_b
      into v_team_a_entries, v_team_b_entries
      from scored s
      order by s.repeat_partners asc, random()
      limit 1;
    end if;
  end if;

  select coalesce(array_agg(e.member_id order by u.ord) filter (where e.member_id is not null), '{}'::uuid[])
  into v_team_a_players
  from unnest(v_team_a_entries) with ordinality as u(entry_id, ord)
  join public.club_tournament_entries e on e.id = u.entry_id;

  select coalesce(array_agg(e.member_id order by u.ord) filter (where e.member_id is not null), '{}'::uuid[])
  into v_team_b_players
  from unnest(v_team_b_entries) with ordinality as u(entry_id, ord)
  join public.club_tournament_entries e on e.id = u.entry_id;

  select coalesce(max(m.match_order), 0) + 1
  into v_next_order
  from public.club_tournament_matches m
  where m.club_id = p_club_id and m.tournament_id = p_tournament_id;

  insert into public.club_tournament_matches (
    club_id, tournament_id, round_number, match_order, stage, court_id,
    team_a_player_ids, team_b_player_ids,
    team_a_entry_ids, team_b_entry_ids,
    status, match_meta
  )
  values (
    p_club_id, p_tournament_id, 1, v_next_order, v_stage, v_court_id,
    v_team_a_players, v_team_b_players,
    v_team_a_entries, v_team_b_entries,
    'ready',
    case when v_t.format = 'king_of_the_court'
      then jsonb_build_object('king_streak', v_king_streak)
      else '{}'::jsonb
    end
  )
  returning id into v_match_id;

  return v_match_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Summary and detail payloads (preserving exact existing signatures)
-- ---------------------------------------------------------------------------

create or replace function private.tournament_summary_json(p_tournament_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'club_id', t.club_id,
    'event_id', t.event_id,
    'division_label', t.division_label,
    'division_order', t.division_order,
    'venue_id', t.venue_id,
    'venue_name', v.name,
    'title', t.title,
    'format', t.format,
    'team_size', t.team_size,
    'team_mode', t.team_mode,
    'match_format', t.match_format,
    'pool_count', t.pool_count,
    'qualifiers_per_pool', t.qualifiers_per_pool,
    'has_third_place', t.has_third_place,
    'swiss_rounds', t.swiss_rounds,
    'kotc_win_streak_cap', t.kotc_win_streak_cap,
    'status', t.status,
    'counts_for_leaderboard', t.counts_for_leaderboard,
    'scheduled_at', t.scheduled_at,
    'notes', t.notes,
    'started_at', t.started_at,
    'completed_at', t.completed_at,
    'created_at', t.created_at,
    'player_count', (
      select count(*)::integer from public.club_tournament_entries e
      where e.tournament_id = t.id
    ),
    'team_count', (
      select count(*)::integer from public.club_tournament_teams tt
      where tt.tournament_id = t.id
    ),
    'active_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status in ('ready', 'playing')
    ),
    'completed_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status = 'completed'
    ),
    'total_matches', (
      select count(*)::integer from public.club_tournament_matches m
      where m.tournament_id = t.id and m.status not in ('bye', 'voided')
    ),
    'champion_label', case
      when t.status <> 'completed' then null
      when t.format in ('single_elimination', 'pools_knockout') then (
        select case when m.winner_side = 'a' then ta.name else tb.name end
        from public.club_tournament_matches m
        left join public.club_tournament_teams ta on ta.id = m.team_a_id
        left join public.club_tournament_teams tb on tb.id = m.team_b_id
        where m.tournament_id = t.id
          and m.stage = 'main'
          and m.next_match_id is null
          and m.status = 'completed'
        limit 1
      )
      when t.format = 'double_elimination' then (
        select coalesce(
          (
            select case when m.winner_side = 'a' then ta.name else tb.name end
            from public.club_tournament_matches m
            left join public.club_tournament_teams ta on ta.id = m.team_a_id
            left join public.club_tournament_teams tb on tb.id = m.team_b_id
            where m.tournament_id = t.id
              and m.stage = 'grand_finals_reset'
              and m.status = 'completed'
            limit 1
          ),
          (
            select case when m.winner_side = 'a' then ta.name else tb.name end
            from public.club_tournament_matches m
            left join public.club_tournament_teams ta on ta.id = m.team_a_id
            left join public.club_tournament_teams tb on tb.id = m.team_b_id
            where m.tournament_id = t.id
              and m.stage = 'grand_finals'
              and m.status = 'completed'
            limit 1
          )
        )
      )
      when t.format in ('round_robin', 'swiss') then (
        select r.name
        from private.tournament_team_standings_rows(t.club_id, t.id, null) r
        where r.games_played > 0 or r.byes > 0
        order by r.rank asc
        limit 1
      )
      else (
        select private.entry_display_name(st.entry_id)
        from (
          select
            u.entry_id,
            count(*) filter (where u.won) as wins,
            count(*) filter (where not u.won) as losses,
            (count(*) filter (where u.won) * 3 + count(*) filter (where not u.won)) as points,
            sum(u.diff) as score_diff,
            count(*) as games_played
          from (
            select
              mp_id as entry_id,
              (m.winner_side = side_label) as won,
              case
                when m.score_a is null or m.score_b is null then 0
                when side_label = 'a' then m.score_a - m.score_b
                else m.score_b - m.score_a
              end as diff
            from public.club_tournament_matches m
            cross join lateral (
              select unnest(m.team_a_entry_ids) as mp_id, 'a'::text as side_label
              union all
              select unnest(m.team_b_entry_ids) as mp_id, 'b'::text as side_label
            ) sides
            where m.tournament_id = t.id and m.status = 'completed'
          ) u
          group by u.entry_id
        ) st
        order by
          st.points desc,
          st.wins desc,
          (st.wins::numeric / greatest(st.games_played, 1)) desc,
          st.score_diff desc,
          st.games_played desc,
          st.entry_id asc
        limit 1
      )
    end
  )
  from public.club_tournaments t
  left join public.venues v on v.club_id = t.club_id and v.id = t.venue_id
  where t.id = p_tournament_id;
$$;

create or replace function private.event_summary_json(p_event_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id,
    'club_id', e.club_id,
    'venue_id', e.venue_id,
    'venue_name', v.name,
    'title', e.title,
    'scheduled_at', e.scheduled_at,
    'notes', e.notes,
    'status', e.status,
    'created_at', e.created_at,
    'updated_at', e.updated_at,
    'division_count', (
      select count(*)::integer from public.club_tournaments t
      where t.club_id = e.club_id and t.event_id = e.id and t.status <> 'cancelled'
    ),
    'total_players', (
      select count(*)::integer
      from public.club_tournament_entries en
      join public.club_tournaments t on t.id = en.tournament_id and t.club_id = en.club_id
      where t.club_id = e.club_id and t.event_id = e.id and t.status <> 'cancelled'
    )
  )
  from public.club_tournament_events e
  left join public.venues v on v.club_id = e.club_id and v.id = e.venue_id
  where e.id = p_event_id;
$$;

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

  -- Legacy member list + full entry list (members & walk-in guests)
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
    select jsonb_agg(jsonb_build_object(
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
      'court_name', co.name,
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
    ) order by m.round_number asc, m.match_order asc)
    from public.club_tournament_matches m
    left join public.courts co on co.club_id = p_club_id and co.id = m.court_id
    left join public.club_tournament_teams ta on ta.id = m.team_a_id
    left join public.club_tournament_teams tb on tb.id = m.team_b_id
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status <> 'voided'
  ), '[]'::jsonb)
  into v_matches;

  -- Player-level standings (includes guests via entry_id, keeps member_id for registered players)
  with tournament_games as (
    select
      u.entry_id,
      (m.winner_side = u.side_label) as won,
      case
        when m.is_walkover then 0
        when jsonb_typeof(m.set_scores) = 'array' and jsonb_array_length(m.set_scores) > 0 then
          coalesce((
            select sum(
              case when u.side_label = 'a'
                then (s ->> 'a')::integer - (s ->> 'b')::integer
                else (s ->> 'b')::integer - (s ->> 'a')::integer
              end
            )::integer
            from jsonb_array_elements(m.set_scores) s
          ), 0)
        when m.score_a is null or m.score_b is null then 0
        when u.side_label = 'a' then m.score_a - m.score_b
        else m.score_b - m.score_a
      end as diff,
      row_number() over (
        partition by u.entry_id
        order by coalesce(m.completed_at, m.created_at) desc, m.match_order desc, m.id desc
      ) as rn
    from public.club_tournament_matches m
    cross join lateral (
      select unnest(m.team_a_entry_ids) as entry_id, 'a'::text as side_label
      union all
      select unnest(m.team_b_entry_ids) as entry_id, 'b'::text as side_label
    ) u
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status = 'completed'
  ),
  latest_outcomes as (
    select entry_id, won as first_won
    from tournament_games
    where rn = 1
  ),
  streak_breaks as (
    select tg.entry_id, min(tg.rn) as break_rn
    from tournament_games tg
    join latest_outcomes lo on lo.entry_id = tg.entry_id
    where tg.won <> lo.first_won
    group by tg.entry_id
  ),
  agg as (
    select
      e.id as entry_id,
      e.member_id,
      e.guest_name,
      count(tg.entry_id) filter (where tg.won)::integer as wins,
      count(tg.entry_id) filter (where not tg.won)::integer as losses,
      count(tg.entry_id)::integer as games_played,
      (count(tg.entry_id) filter (where tg.won) * 3 + count(tg.entry_id) filter (where not tg.won))::integer as points,
      coalesce(sum(tg.diff), 0)::integer as score_diff,
      case
        when lo.first_won is null then 0
        when lo.first_won then coalesce(sb.break_rn - 1, count(tg.entry_id))::integer
        else -coalesce(sb.break_rn - 1, count(tg.entry_id))::integer
      end as streak
    from public.club_tournament_entries e
    left join tournament_games tg on tg.entry_id = e.id
    left join latest_outcomes lo on lo.entry_id = e.id
    left join streak_breaks sb on sb.entry_id = e.id
    where e.club_id = p_club_id and e.tournament_id = p_tournament_id
    group by e.id, e.member_id, e.guest_name, lo.first_won, sb.break_rn
  ),
  ranked as (
    select
      row_number() over (
        order by
          a.points desc,
          a.wins desc,
          (a.wins::numeric / greatest(a.games_played, 1)) desc,
          a.score_diff desc,
          a.games_played desc,
          lower(coalesce(mem.full_name, a.guest_name, '')) asc,
          a.entry_id asc
      )::integer as rank,
      a.entry_id,
      a.member_id,
      (a.member_id is null) as is_guest,
      coalesce(mem.full_name, a.guest_name, 'Guest') as full_name,
      prof.nickname,
      prof.photo_path,
      a.points,
      a.wins,
      a.losses,
      a.games_played,
      case when a.games_played = 0 then 0 else round((a.wins::numeric * 100.0) / a.games_played)::integer end as win_pct,
      a.score_diff,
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

  if p_include_admin then
    select coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', r.user_id,
        'full_name', coalesce(p.full_name, 'Staff'),
        'email', coalesce(p.email, ''),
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
    'my_member_id', p_my_member_id
  );
end;
$$;

create or replace function private.event_detail_payload(
  p_club_id uuid,
  p_event_id uuid,
  p_include_cancelled boolean default false
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_e public.club_tournament_events;
  v_club jsonb;
  v_event jsonb;
  v_divisions jsonb;
begin
  select * into v_e
  from public.club_tournament_events e
  where e.id = p_event_id and e.club_id = p_club_id;

  if not found then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  v_event := private.event_summary_json(p_event_id);

  select coalesce((
    select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc, t.id asc)
    from public.club_tournaments t
    where t.club_id = p_club_id
      and t.event_id = p_event_id
      and (p_include_cancelled or t.status <> 'cancelled')
  ), '[]'::jsonb)
  into v_divisions;

  return jsonb_build_object(
    'club', v_club,
    'event', v_event,
    'divisions', v_divisions
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Scoring and voiding cores (supporting 1-game, Best-of-3, Double Elim, Guests, Walkovers)
-- ---------------------------------------------------------------------------

create or replace function private.score_tournament_match_core(
  p_club uuid,
  p_tournament_id uuid,
  p_match_id uuid,
  p_winner_side text,
  p_score_a integer default null,
  p_score_b integer default null,
  p_set_scores jsonb default null,
  p_court_id uuid default null,
  p_is_walkover boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_winner text := lower(btrim(coalesce(p_winner_side, '')));
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
  v_total_rounds integer := 1;
  v_court_id uuid;
  v_court_venue_id uuid;
  v_club_match_id uuid := null;
  v_notes text;
  v_win_team_id uuid;
  v_win_players uuid[];
  v_win_entries uuid[];
  v_lose_team_id uuid;
  v_lose_players uuid[];
  v_lose_entries uuid[];
  v_score_a integer := p_score_a;
  v_score_b integer := p_score_b;
  v_set_scores jsonb := p_set_scores;
  v_sets_a integer := 0;
  v_sets_b integer := 0;
  v_set jsonb;
  v_sa integer;
  v_sb integer;
  v_set_count integer := 0;
  v_gf_reset_id uuid;
begin
  if v_winner not in ('a', 'b') then
    raise exception 'Choose which team won' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = p_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament before scoring matches' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = p_club
  for update;

  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status not in ('ready', 'playing') then
    raise exception 'This match is not ready to be scored' using errcode = '22023';
  end if;
  if coalesce(array_length(v_m.team_a_entry_ids, 1), 0) <> v_t.team_size
     or coalesce(array_length(v_m.team_b_entry_ids, 1), 0) <> v_t.team_size then
    raise exception 'Both teams must be set before scoring' using errcode = '22023';
  end if;

  if coalesce(p_is_walkover, false) then
    v_score_a := null;
    v_score_b := null;
    v_set_scores := null;
  elsif v_set_scores is not null then
    if jsonb_typeof(v_set_scores) <> 'array' then
      raise exception 'Set scores must be a list of game scores' using errcode = '22023';
    end if;
    v_set_count := jsonb_array_length(v_set_scores);
    if v_t.match_format = 'best_of_3' then
      if v_set_count not in (2, 3) then
        raise exception 'Best-of-3 matches require 2 or 3 set scores' using errcode = '22023';
      end if;
    elsif v_set_count <> 1 then
      raise exception 'Single-game matches accept 1 set score' using errcode = '22023';
    end if;

    for v_set in select * from jsonb_array_elements(v_set_scores) loop
      if jsonb_typeof(v_set) <> 'object'
         or not (v_set ? 'a' and v_set ? 'b')
         or (v_set ->> 'a') !~ '^[0-9]+$'
         or (v_set ->> 'b') !~ '^[0-9]+$' then
        raise exception 'Each set must include whole number scores for both teams' using errcode = '22023';
      end if;
      v_sa := (v_set ->> 'a')::integer;
      v_sb := (v_set ->> 'b')::integer;
      if v_sa < 0 or v_sa > 99 or v_sb < 0 or v_sb > 99 or v_sa = v_sb then
        raise exception 'Set scores must be between 0 and 99 with no tie' using errcode = '22023';
      end if;
      if v_sa > v_sb then
        v_sets_a := v_sets_a + 1;
      else
        v_sets_b := v_sets_b + 1;
      end if;
    end loop;

    if v_t.match_format = 'best_of_3' then
      if (v_winner = 'a' and v_sets_a <> 2) or (v_winner = 'b' and v_sets_b <> 2) then
        raise exception 'Winning team must win 2 sets in a Best-of-3 match' using errcode = '22023';
      end if;
      v_score_a := v_sets_a;
      v_score_b := v_sets_b;
    else
      if (v_winner = 'a' and v_sets_a <= v_sets_b) or (v_winner = 'b' and v_sets_b <= v_sets_a) then
        raise exception 'Winning team score must be higher than the losing team score' using errcode = '22023';
      end if;
      v_score_a := (v_set_scores -> 0 ->> 'a')::integer;
      v_score_b := (v_set_scores -> 0 ->> 'b')::integer;
    end if;
  else
    if (v_score_a is null) <> (v_score_b is null) then
      raise exception 'Enter scores for both teams, or leave both blank' using errcode = '22023';
    end if;
    if v_score_a is not null then
      if v_score_a < 0 or v_score_a > 99 or v_score_b < 0 or v_score_b > 99 then
        raise exception 'Scores must be between 0 and 99' using errcode = '22023';
      end if;
      if (v_winner = 'a' and v_score_a <= v_score_b) or (v_winner = 'b' and v_score_b <= v_score_a) then
        raise exception 'Winning team score must be higher than the losing team score' using errcode = '22023';
      end if;
    end if;
  end if;

  v_court_id := coalesce(p_court_id, v_m.court_id);
  if v_court_id is not null then
    select co.venue_id into v_court_venue_id
    from public.courts co
    where co.id = v_court_id and co.club_id = p_club;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_t.venue_id is not null and v_court_venue_id <> v_t.venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
  end if;

  select greatest(
    coalesce(max(m.round_number) filter (where m.stage in ('main', 'winners')), max(m.round_number), 1),
    1
  )::integer
  into v_total_rounds
  from public.club_tournament_matches m
  where m.tournament_id = p_tournament_id and m.club_id = p_club and m.status <> 'voided';

  -- Only sync to club_matches when counts_for_leaderboard, non-walkover, and zero guest players.
  if v_t.counts_for_leaderboard
     and not coalesce(p_is_walkover, false)
     and coalesce(array_length(v_m.team_a_player_ids, 1), 0) = v_t.team_size
     and coalesce(array_length(v_m.team_b_player_ids, 1), 0) = v_t.team_size then
    v_notes := left(
      v_t.title || ' · ' || private.tournament_match_label(
        v_t.format, v_m.stage, v_m.pool_label, v_m.round_number, v_total_rounds, v_m.match_order
      ),
      200
    );

    insert into public.club_matches (
      club_id, venue_id, court_id, tournament_id, format, winner_side, score_a, score_b, notes, recorded_by
    )
    values (
      p_club,
      coalesce(v_court_venue_id, v_t.venue_id),
      v_court_id,
      p_tournament_id,
      case when v_t.team_size = 1 then 'singles' else 'doubles' end,
      v_winner,
      v_score_a,
      v_score_b,
      v_notes,
      auth.uid()
    )
    returning id into v_club_match_id;

    insert into public.club_match_players (match_id, club_id, member_id, side, slot)
    select v_club_match_id, p_club, u.member_id, 'a', u.ord::smallint
    from unnest(v_m.team_a_player_ids) with ordinality as u(member_id, ord)
    union all
    select v_club_match_id, p_club, u.member_id, 'b', u.ord::smallint
    from unnest(v_m.team_b_player_ids) with ordinality as u(member_id, ord);
  end if;

  update public.club_tournament_matches
  set status = 'completed',
      winner_side = v_winner,
      score_a = v_score_a,
      score_b = v_score_b,
      set_scores = v_set_scores,
      is_walkover = coalesce(p_is_walkover, false),
      court_id = v_court_id,
      club_match_id = v_club_match_id,
      recorded_by = auth.uid(),
      completed_at = clock_timestamp()
  where id = p_match_id and club_id = p_club;

  if v_winner = 'a' then
    v_win_team_id := v_m.team_a_id;
    v_win_players := v_m.team_a_player_ids;
    v_win_entries := v_m.team_a_entry_ids;
    v_lose_team_id := v_m.team_b_id;
    v_lose_players := v_m.team_b_player_ids;
    v_lose_entries := v_m.team_b_entry_ids;
  else
    v_win_team_id := v_m.team_b_id;
    v_win_players := v_m.team_b_player_ids;
    v_win_entries := v_m.team_b_entry_ids;
    v_lose_team_id := v_m.team_a_id;
    v_lose_players := v_m.team_a_player_ids;
    v_lose_entries := v_m.team_a_entry_ids;
  end if;

  -- Advance winner (except grand_finals, which conditionally triggers reset).
  if v_m.stage = 'grand_finals' then
    if v_winner = 'a' then
      -- Winners Bracket champ won Grand Finals: void the unused reset slot and finish.
      if v_m.next_match_id is not null then
        update public.club_tournament_matches
        set status = 'voided', team_a_id = null, team_b_id = null,
            team_a_player_ids = '{}'::uuid[], team_b_player_ids = '{}'::uuid[],
            team_a_entry_ids = '{}'::uuid[], team_b_entry_ids = '{}'::uuid[]
        where id = v_m.next_match_id and club_id = p_club;
      end if;
      update public.club_tournaments
      set status = 'completed', completed_at = clock_timestamp()
      where id = p_tournament_id and club_id = p_club;
    else
      -- Losers Bracket champ beat Winners champ: activate Grand Finals Reset!
      if v_m.next_match_id is not null then
        update public.club_tournament_matches
        set status = 'ready',
            team_a_id = v_m.team_a_id,
            team_b_id = v_m.team_b_id,
            team_a_player_ids = v_m.team_a_player_ids,
            team_b_player_ids = v_m.team_b_player_ids,
            team_a_entry_ids = v_m.team_a_entry_ids,
            team_b_entry_ids = v_m.team_b_entry_ids
        where id = v_m.next_match_id and club_id = p_club;
      end if;
    end if;
  elsif v_m.next_match_id is not null then
    if v_m.next_match_side = 'a' then
      update public.club_tournament_matches
      set team_a_id = v_win_team_id,
          team_a_player_ids = v_win_players,
          team_a_entry_ids = v_win_entries,
          status = case when team_b_id is not null then 'ready' else status end
      where id = v_m.next_match_id and club_id = p_club;
    else
      update public.club_tournament_matches
      set team_b_id = v_win_team_id,
          team_b_player_ids = v_win_players,
          team_b_entry_ids = v_win_entries,
          status = case when team_a_id is not null then 'ready' else status end
      where id = v_m.next_match_id and club_id = p_club;
    end if;
  end if;

  -- Route loser (Double Elimination or 3rd-place Bronze match).
  if v_m.loser_next_match_id is not null then
    if v_m.loser_next_match_side = 'a' then
      update public.club_tournament_matches
      set team_a_id = v_lose_team_id,
          team_a_player_ids = v_lose_players,
          team_a_entry_ids = v_lose_entries,
          status = case when team_b_id is not null then 'ready' else status end
      where id = v_m.loser_next_match_id and club_id = p_club;
    else
      update public.club_tournament_matches
      set team_b_id = v_lose_team_id,
          team_b_player_ids = v_lose_players,
          team_b_entry_ids = v_lose_entries,
          status = case when team_a_id is not null then 'ready' else status end
      where id = v_m.loser_next_match_id and club_id = p_club;
    end if;
  end if;

  if v_t.format = 'double_elimination' then
    perform private.propagate_double_elim_byes(p_club, p_tournament_id);
  end if;

  -- Completion check by format:
  if v_t.format in ('single_elimination', 'pools_knockout') then
    if (v_m.stage in ('main', 'third_place'))
       and not exists (
         select 1 from public.club_tournament_matches om
         where om.club_id = p_club and om.tournament_id = p_tournament_id
           and om.stage in ('main', 'third_place')
           and om.status in ('pending', 'ready', 'playing')
       ) then
      update public.club_tournaments
      set status = 'completed', completed_at = clock_timestamp()
      where id = p_tournament_id and club_id = p_club;
    end if;
  elsif v_t.format = 'double_elimination' and v_m.stage = 'grand_finals_reset' then
    update public.club_tournaments
    set status = 'completed', completed_at = clock_timestamp()
    where id = p_tournament_id and club_id = p_club;
  elsif v_t.format = 'round_robin' then
    if not exists (
      select 1 from public.club_tournament_matches om
      where om.club_id = p_club and om.tournament_id = p_tournament_id
        and om.status in ('pending', 'ready', 'playing')
    ) then
      update public.club_tournaments
      set status = 'completed', completed_at = clock_timestamp()
      where id = p_tournament_id and club_id = p_club;
    end if;
  elsif v_t.format = 'swiss' then
    -- Auto-complete only once target swiss_rounds are all finished.
    if (
      select coalesce(max(m2.round_number), 0)
      from public.club_tournament_matches m2
      where m2.club_id = p_club and m2.tournament_id = p_tournament_id and m2.status <> 'voided'
    ) >= coalesce(v_t.swiss_rounds, 3)
    and not exists (
      select 1 from public.club_tournament_matches om
      where om.club_id = p_club and om.tournament_id = p_tournament_id
        and om.status in ('pending', 'ready', 'playing')
    ) then
      update public.club_tournaments
      set status = 'completed', completed_at = clock_timestamp()
      where id = p_tournament_id and club_id = p_club;
    end if;
  end if;

  perform private.refresh_event_status(p_club, v_t.event_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function private.void_tournament_match_core(
  p_club uuid,
  p_tm public.club_tournament_matches
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_next_status text;
  v_loser_next public.club_tournament_matches;
  v_downstream_status text;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tm.tournament_id and t.club_id = p_club
  for update;

  if v_t.format in ('random_queue', 'king_of_the_court') then
    update public.club_tournament_matches
    set status = 'voided',
        club_match_id = null
    where id = p_tm.id and club_id = p_club;
    return;
  end if;

  if v_t.format = 'pools_knockout' and p_tm.stage = 'pool' and exists (
    select 1 from public.club_tournament_matches km
    where km.club_id = p_club and km.tournament_id = v_t.id
      and km.stage in ('main', 'third_place') and km.status <> 'voided'
  ) then
    raise exception 'Cannot undo a pool match after the knockout bracket has started' using errcode = '22023';
  end if;

  if v_t.format = 'swiss' and exists (
    select 1 from public.club_tournament_matches sm
    where sm.club_id = p_club and sm.tournament_id = v_t.id
      and sm.round_number > p_tm.round_number and sm.status <> 'voided'
  ) then
    raise exception 'Cannot undo a Swiss match after the next round has been drawn' using errcode = '22023';
  end if;

  -- Check next_match_id downstream (winner advancement or GF Reset)
  if p_tm.next_match_id is not null then
    select nm.status into v_next_status
    from public.club_tournament_matches nm
    where nm.id = p_tm.next_match_id and nm.club_id = p_club
    for update;

    if v_next_status = 'completed' then
      raise exception 'Cannot void a bracket match after the next round has been played' using errcode = '22023';
    end if;

    if p_tm.stage = 'grand_finals' then
      update public.club_tournament_matches
      set status = 'pending',
          team_a_id = null, team_b_id = null,
          team_a_player_ids = '{}'::uuid[], team_b_player_ids = '{}'::uuid[],
          team_a_entry_ids = '{}'::uuid[], team_b_entry_ids = '{}'::uuid[]
      where id = p_tm.next_match_id and club_id = p_club;
    elsif p_tm.next_match_side = 'a' then
      update public.club_tournament_matches
      set team_a_id = null, team_a_player_ids = '{}'::uuid[], team_a_entry_ids = '{}'::uuid[], status = 'pending'
      where id = p_tm.next_match_id and club_id = p_club;
    else
      update public.club_tournament_matches
      set team_b_id = null, team_b_player_ids = '{}'::uuid[], team_b_entry_ids = '{}'::uuid[], status = 'pending'
      where id = p_tm.next_match_id and club_id = p_club;
    end if;
  end if;

  -- Check loser_next_match_id downstream (Double Elim or 3rd place)
  if p_tm.loser_next_match_id is not null then
    select * into v_loser_next
    from public.club_tournament_matches lm
    where lm.id = p_tm.loser_next_match_id and lm.club_id = p_club
    for update;

    if v_loser_next.status = 'completed' then
      raise exception 'Cannot void a match after the next losers or bronze match has been played' using errcode = '22023';
    end if;

    -- If loser_next auto-resolved as a BYE into an even deeper match, roll that back too if unplayed.
    if v_loser_next.status = 'bye' and v_loser_next.next_match_id is not null then
      select dm.status into v_downstream_status
      from public.club_tournament_matches dm
      where dm.id = v_loser_next.next_match_id and dm.club_id = p_club
      for update;

      if v_downstream_status = 'completed' then
        raise exception 'Cannot void a match after the next losers match has been played' using errcode = '22023';
      end if;

      if v_loser_next.next_match_side = 'a' then
        update public.club_tournament_matches
        set team_a_id = null, team_a_player_ids = '{}'::uuid[], team_a_entry_ids = '{}'::uuid[], status = 'pending'
        where id = v_loser_next.next_match_id and club_id = p_club;
      else
        update public.club_tournament_matches
        set team_b_id = null, team_b_player_ids = '{}'::uuid[], team_b_entry_ids = '{}'::uuid[], status = 'pending'
        where id = v_loser_next.next_match_id and club_id = p_club;
      end if;
    end if;

    if p_tm.loser_next_match_side = 'a' then
      update public.club_tournament_matches
      set team_a_id = null, team_a_player_ids = '{}'::uuid[], team_a_entry_ids = '{}'::uuid[],
          status = 'pending', winner_side = null, completed_at = null
      where id = p_tm.loser_next_match_id and club_id = p_club;
    else
      update public.club_tournament_matches
      set team_b_id = null, team_b_player_ids = '{}'::uuid[], team_b_entry_ids = '{}'::uuid[],
          status = 'pending', winner_side = null, completed_at = null
      where id = p_tm.loser_next_match_id and club_id = p_club;
    end if;
  end if;

  update public.club_tournaments
  set status = 'live', completed_at = null
  where id = p_tm.tournament_id and club_id = p_club and status = 'completed';

  update public.club_tournament_matches
  set status = 'ready',
      winner_side = null,
      score_a = null,
      score_b = null,
      set_scores = null,
      is_walkover = false,
      club_match_id = null,
      completed_at = null
  where id = p_tm.id and club_id = p_club;

  perform private.refresh_event_status(p_club, v_t.event_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Updated legacy RPCs (preserving exact signatures)
-- ---------------------------------------------------------------------------

create or replace function public.admin_create_tournament(
  p_title text,
  p_format text,
  p_team_size integer,
  p_venue_id uuid default null,
  p_counts_for_leaderboard boolean default true,
  p_scheduled_at timestamptz default null,
  p_notes text default null,
  p_player_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_title text := private.tidy_name(p_title);
  v_format text := lower(btrim(coalesce(p_format, '')));
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_players uuid[] := coalesce(p_player_ids, '{}'::uuid[]);
  v_distinct_players integer := 0;
  v_member_count integer := 0;
  v_tournament_id uuid;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a tournament title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_format not in (
    'single_elimination', 'double_elimination', 'round_robin',
    'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
  ) then
    raise exception 'Choose a valid tournament format' using errcode = '22023';
  end if;
  if p_team_size not in (1, 2) then
    raise exception 'Choose singles or doubles' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 240 then
    raise exception 'Notes are limited to 240 characters' using errcode = '22023';
  end if;
  if p_venue_id is not null and not exists (
    select 1 from public.venues v where v.id = p_venue_id and v.club_id = v_club
  ) then
    raise exception 'Venue not found in this club' using errcode = 'P0002';
  end if;

  if array_length(v_players, 1) is not null then
    select count(distinct x)::integer into v_distinct_players
    from unnest(v_players) as t(x)
    where x is not null;
    if v_distinct_players <> array_length(v_players, 1) then
      raise exception 'Each player can only be added once' using errcode = '22023';
    end if;
    select count(*)::integer into v_member_count
    from public.members m
    where m.club_id = v_club and m.id = any(v_players);
    if v_member_count <> v_distinct_players then
      raise exception 'Every player must belong to this club' using errcode = '22023';
    end if;
  end if;

  insert into public.club_tournaments (
    club_id, venue_id, title, format, team_size,
    team_mode, counts_for_leaderboard, scheduled_at, notes, created_by
  )
  values (
    v_club, p_venue_id, v_title, v_format, p_team_size::smallint,
    'random_pairs',
    coalesce(p_counts_for_leaderboard, true), p_scheduled_at, v_notes, auth.uid()
  )
  returning id into v_tournament_id;

  if v_distinct_players > 0 then
    insert into public.club_tournament_players (club_id, tournament_id, member_id, seed_order)
    select v_club, v_tournament_id, u.member_id, u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord);

    insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order)
    select v_club, v_tournament_id, u.member_id, u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord);
  end if;

  return public.get_club_tournament(v_tournament_id);
end;
$$;

create or replace function public.admin_set_tournament_players(
  p_tournament_id uuid,
  p_player_ids uuid[]
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_players uuid[] := coalesce(p_player_ids, '{}'::uuid[]);
  v_distinct_players integer := 0;
  v_member_count integer := 0;
  v_max_seed integer := 0;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status in ('completed', 'cancelled') then
    raise exception 'Finished or cancelled tournaments cannot be edited' using errcode = '22023';
  end if;
  if v_t.status = 'live' and v_t.format not in ('random_queue', 'king_of_the_court') then
    raise exception 'Bracket rosters cannot change after the tournament starts' using errcode = '22023';
  end if;

  if array_length(v_players, 1) is not null then
    select count(distinct x)::integer into v_distinct_players
    from unnest(v_players) as t(x)
    where x is not null;
    if v_distinct_players <> array_length(v_players, 1) then
      raise exception 'Each player can only be added once' using errcode = '22023';
    end if;
    select count(*)::integer into v_member_count
    from public.members m
    where m.club_id = v_club and m.id = any(v_players);
    if v_member_count <> v_distinct_players then
      raise exception 'Every player must belong to this club' using errcode = '22023';
    end if;
  end if;

  if v_t.status = 'live' then
    if exists (
      select 1 from public.club_tournament_players tp
      where tp.club_id = v_club
        and tp.tournament_id = p_tournament_id
        and not (tp.member_id = any(v_players))
    ) then
      raise exception 'Players cannot be removed after the tournament starts' using errcode = '22023';
    end if;

    select coalesce(max(seed_order), 0) into v_max_seed
    from public.club_tournament_entries
    where club_id = v_club and tournament_id = p_tournament_id;

    insert into public.club_tournament_players (club_id, tournament_id, member_id, seed_order)
    select v_club, p_tournament_id, u.member_id, v_max_seed + u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord)
    on conflict (tournament_id, member_id) do nothing;

    insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order)
    select v_club, p_tournament_id, u.member_id, v_max_seed + u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord)
    on conflict (tournament_id, member_id) where member_id is not null do nothing;
  else
    delete from public.club_tournament_matches
    where club_id = v_club and tournament_id = p_tournament_id;

    delete from public.club_tournament_teams
    where club_id = v_club and tournament_id = p_tournament_id;

    delete from public.club_tournament_players
    where club_id = v_club and tournament_id = p_tournament_id;

    delete from public.club_tournament_entries
    where club_id = v_club and tournament_id = p_tournament_id and member_id is not null;

    if v_distinct_players > 0 then
      insert into public.club_tournament_players (club_id, tournament_id, member_id, seed_order)
      select v_club, p_tournament_id, u.member_id, u.ord::integer
      from unnest(v_players) with ordinality as u(member_id, ord);

      select coalesce(max(seed_order), 0) into v_max_seed
      from public.club_tournament_entries
      where club_id = v_club and tournament_id = p_tournament_id;

      insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order)
      select v_club, p_tournament_id, u.member_id, v_max_seed + u.ord::integer
      from unnest(v_players) with ordinality as u(member_id, ord);
    end if;
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_start_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_entry_count integer;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Tournament has already started or ended' using errcode = '22023';
  end if;

  select count(*)::integer into v_entry_count
  from public.club_tournament_entries e
  where e.club_id = v_club and e.tournament_id = p_tournament_id and e.is_active;

  if v_t.format in ('random_queue', 'king_of_the_court') then
    if v_entry_count < (v_t.team_size * 2) then
      raise exception 'Add at least % players to start this queue mixer', (v_t.team_size * 2) using errcode = '22023';
    end if;
    update public.club_tournaments
    set status = 'live', started_at = clock_timestamp()
    where id = p_tournament_id and club_id = v_club;
    perform private.draw_next_tournament_queue_match(v_club, p_tournament_id, null);
  else
    if not exists (
      select 1 from public.club_tournament_matches m
      where m.club_id = v_club and m.tournament_id = p_tournament_id and m.status <> 'voided'
    ) then
      perform private.build_tournament_bracket_draw(v_club, p_tournament_id);
    end if;
    update public.club_tournaments
    set status = 'live', started_at = clock_timestamp()
    where id = p_tournament_id and club_id = v_club;
  end if;

  perform private.refresh_event_status(v_club, v_t.event_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_complete_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Only live tournaments can be marked finished' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id and m.status in ('ready', 'playing')
  ) then
    raise exception 'Finish or cancel active court matches before ending the tournament' using errcode = '22023';
  end if;

  update public.club_tournaments
  set status = 'completed', completed_at = clock_timestamp()
  where id = p_tournament_id and club_id = v_club;

  perform private.refresh_event_status(v_club, v_t.event_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_cancel_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status in ('completed', 'cancelled') then
    raise exception 'Tournament has already ended' using errcode = '22023';
  end if;

  update public.club_tournaments
  set status = 'cancelled', completed_at = clock_timestamp()
  where id = p_tournament_id and club_id = v_club;

  perform private.refresh_event_status(v_club, v_t.event_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_cancel_tournament_queue_match(
  p_tournament_id uuid,
  p_match_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_format text;
begin
  select t.format into v_format
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club;

  if v_format not in ('random_queue', 'king_of_the_court') then
    raise exception 'Only queued mixer matches can be cancelled' using errcode = '22023';
  end if;

  update public.club_tournament_matches m
  set status = 'voided'
  where m.id = p_match_id
    and m.tournament_id = p_tournament_id
    and m.club_id = v_club
    and m.status in ('ready', 'playing');

  if not found then
    raise exception 'Active queue match not found' using errcode = 'P0002';
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_score_tournament_match(
  p_tournament_id uuid,
  p_match_id uuid,
  p_winner_side text,
  p_score_a integer default null,
  p_score_b integer default null,
  p_court_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
begin
  return private.score_tournament_match_core(
    v_club, p_tournament_id, p_match_id, p_winner_side, p_score_a, p_score_b, null, p_court_id, false
  );
end;
$$;

create or replace function public.staff_void_tournament_match(
  p_tournament_id uuid,
  p_match_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_t public.club_tournaments;
  v_tm public.club_tournament_matches;
  v_tournament_status text;
  v_match_status text;
  v_club_match_id uuid;
begin
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'Reason is limited to 200 characters' using errcode = '22023';
  end if;

  select t.status into v_tournament_status
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_tournament_status not in ('live', 'completed') then
    raise exception 'Results can only be undone in a running or finished tournament' using errcode = '22023';
  end if;

  select m.status, m.club_match_id into v_match_status, v_club_match_id
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_match_status <> 'completed' then
    raise exception 'Only a finished match can be undone' using errcode = '22023';
  end if;

  if v_club_match_id is not null then
    perform public.staff_void_club_match(v_club_match_id, v_reason);
    return public.get_club_tournament(p_tournament_id);
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  select * into v_tm
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if v_t.status not in ('live', 'completed') or v_tm.status <> 'completed' or v_tm.club_match_id is not null then
    raise exception 'This result changed while it was being undone; try again' using errcode = '40001';
  end if;

  perform private.void_tournament_match_core(v_club, v_tm);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_void_club_match(
  p_match_id uuid,
  p_reason text default null
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_match public.club_matches;
  v_tm public.club_tournament_matches;
begin
  if auth.uid() is null or v_club is null then
    raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'Reason is limited to 200 characters' using errcode = '22023';
  end if;

  select * into v_match
  from public.club_matches m
  where m.id = p_match_id
    and m.club_id = v_club
    and m.status = 'completed'
  for update;

  if not found then
    if private.can_score_club_matches(v_club) is not true
       and not exists (
         select 1 from public.club_tournament_scorers ts
         where ts.club_id = v_club and ts.user_id = auth.uid()
       ) then
      raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
    end if;
    raise exception 'Match not found or already voided' using errcode = 'P0002';
  end if;

  if v_match.tournament_id is not null then
    if private.can_score_tournament(v_club, v_match.tournament_id) is not true then
      raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
    end if;
  elsif private.can_score_club_matches(v_club) is not true then
    raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
  end if;

  select * into v_tm
  from public.club_tournament_matches tm
  where tm.club_match_id = p_match_id and tm.club_id = v_club
  for update;

  if found then
    perform private.void_tournament_match_core(v_club, v_tm);
  end if;

  update public.club_matches
  set status = 'voided',
      voided_by = auth.uid(),
      voided_at = clock_timestamp(),
      void_reason = v_reason
  where id = p_match_id and club_id = v_club;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. New Multi-Division Event, Format, Seeding, Guest & Live-Edit RPCs
-- ---------------------------------------------------------------------------

create or replace function public.list_public_tournament_events(
  p_status text default null,
  p_limit integer default 30
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if v_status is not null and v_status not in ('live', 'setup', 'completed') then
    raise exception 'Unknown event status' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || jsonb_build_object(
          'club', jsonb_build_object('slug', ev.slug, 'name', ev.club_name, 'city', ev.city),
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
            where t.club_id = ev.club_id and t.event_id = ev.id and t.status <> 'cancelled'
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.club_id, e.scheduled_at, e.created_at,
             c.slug, c.name as club_name, a.city,
             case e.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournament_events e
      join public.clubs c on c.id = e.club_id
      join public.club_accounts a on a.club_id = c.id
      where c.is_active
        and a.status = 'active'
        and e.status in ('live', 'setup', 'completed')
        and (v_status is null or e.status = v_status)
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

create or replace function public.list_public_club_tournament_events(
  p_slug text,
  p_limit integer default 20
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null then
    return null;
  end if;

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || jsonb_build_object(
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
            where t.club_id = v_club_id and t.event_id = ev.id and t.status <> 'cancelled'
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.scheduled_at, e.created_at,
             case e.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournament_events e
      where e.club_id = v_club_id and e.status <> 'cancelled'
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_public_tournament_event(
  p_slug text,
  p_event_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_payload jsonb;
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null or p_event_id is null then
    return null;
  end if;

  v_payload := private.event_detail_payload(v_club_id, p_event_id, false);
  if v_payload is null or (v_payload -> 'event' ->> 'status') = 'cancelled' then
    return null;
  end if;
  return v_payload || jsonb_build_object('can_manage', false);
end;
$$;

create or replace function public.list_club_tournament_events(
  p_limit integer default 50
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_role public.user_role;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if auth.uid() is null or v_club is null then
    raise exception 'Sign in to view club tournament events' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_role is null then
    raise exception 'You do not belong to this club' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || jsonb_build_object(
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
            where t.club_id = v_club and t.event_id = ev.id
              and (v_role = 'admin'::public.user_role or t.status <> 'cancelled')
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.scheduled_at, e.created_at,
             case e.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end as status_order
      from public.club_tournament_events e
      where e.club_id = v_club
        and (v_role = 'admin'::public.user_role or e.status <> 'cancelled')
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_club_tournament_event(
  p_event_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_role public.user_role;
  v_payload jsonb;
begin
  if auth.uid() is null or v_club is null then
    raise exception 'Sign in to view tournament event' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_role is null then
    raise exception 'You do not belong to this club' using errcode = '42501';
  end if;
  if p_event_id is null then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;

  v_payload := private.event_detail_payload(v_club, p_event_id, v_role = 'admin'::public.user_role);
  if v_payload is null then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;

  return v_payload || jsonb_build_object('can_manage', (v_role = 'admin'::public.user_role));
end;
$$;

create or replace function public.admin_create_tournament_v2(
  p_title text,
  p_format text,
  p_team_size integer,
  p_venue_id uuid default null,
  p_counts_for_leaderboard boolean default true,
  p_scheduled_at timestamptz default null,
  p_notes text default null,
  p_player_ids uuid[] default '{}'::uuid[],
  p_team_mode text default 'random_pairs',
  p_match_format text default 'single_game',
  p_pool_count integer default null,
  p_qualifiers_per_pool integer default null,
  p_has_third_place boolean default false,
  p_swiss_rounds integer default null,
  p_kotc_win_streak_cap integer default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_title text := private.tidy_name(p_title);
  v_format text := lower(btrim(coalesce(p_format, '')));
  v_team_mode text := lower(btrim(coalesce(p_team_mode, 'random_pairs')));
  v_match_format text := lower(btrim(coalesce(p_match_format, 'single_game')));
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_players uuid[] := coalesce(p_player_ids, '{}'::uuid[]);
  v_distinct_players integer := 0;
  v_member_count integer := 0;
  v_tournament_id uuid;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a tournament title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_format not in (
    'single_elimination', 'double_elimination', 'round_robin',
    'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
  ) then
    raise exception 'Choose a valid tournament format' using errcode = '22023';
  end if;
  if p_team_size not in (1, 2) then
    raise exception 'Choose singles or doubles' using errcode = '22023';
  end if;
  if v_team_mode not in ('fixed', 'random_pairs') then
    raise exception 'Choose fixed teams or random pairs' using errcode = '22023';
  end if;
  if v_match_format not in ('single_game', 'best_of_3') then
    raise exception 'Choose 1-game or Best-of-3 match scoring' using errcode = '22023';
  end if;
  if p_pool_count is not null and (p_pool_count < 2 or p_pool_count > 8) then
    raise exception 'Pools must be between 2 and 8' using errcode = '22023';
  end if;
  if p_qualifiers_per_pool is not null and (p_qualifiers_per_pool < 1 or p_qualifiers_per_pool > 4) then
    raise exception 'Qualifiers per pool must be between 1 and 4' using errcode = '22023';
  end if;
  if p_swiss_rounds is not null and (p_swiss_rounds < 1 or p_swiss_rounds > 10) then
    raise exception 'Swiss rounds must be between 1 and 10' using errcode = '22023';
  end if;
  if p_kotc_win_streak_cap is not null and (p_kotc_win_streak_cap < 1 or p_kotc_win_streak_cap > 20) then
    raise exception 'King of the Court streak cap must be between 1 and 20' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 240 then
    raise exception 'Notes are limited to 240 characters' using errcode = '22023';
  end if;
  if p_venue_id is not null and not exists (
    select 1 from public.venues v where v.id = p_venue_id and v.club_id = v_club
  ) then
    raise exception 'Venue not found in this club' using errcode = 'P0002';
  end if;

  if array_length(v_players, 1) is not null then
    select count(distinct x)::integer into v_distinct_players
    from unnest(v_players) as t(x)
    where x is not null;
    if v_distinct_players <> array_length(v_players, 1) then
      raise exception 'Each player can only be added once' using errcode = '22023';
    end if;
    select count(*)::integer into v_member_count
    from public.members m
    where m.club_id = v_club and m.id = any(v_players);
    if v_member_count <> v_distinct_players then
      raise exception 'Every player must belong to this club' using errcode = '22023';
    end if;
  end if;

  insert into public.club_tournaments (
    club_id, venue_id, title, format, team_size, team_mode, match_format,
    pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
    counts_for_leaderboard, scheduled_at, notes, created_by
  )
  values (
    v_club, p_venue_id, v_title, v_format, p_team_size::smallint, v_team_mode, v_match_format,
    p_pool_count::smallint, p_qualifiers_per_pool::smallint, coalesce(p_has_third_place, false),
    p_swiss_rounds::smallint, p_kotc_win_streak_cap::smallint,
    coalesce(p_counts_for_leaderboard, true), p_scheduled_at, v_notes, auth.uid()
  )
  returning id into v_tournament_id;

  if v_distinct_players > 0 then
    insert into public.club_tournament_players (club_id, tournament_id, member_id, seed_order)
    select v_club, v_tournament_id, u.member_id, u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord);

    insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order)
    select v_club, v_tournament_id, u.member_id, u.ord::integer
    from unnest(v_players) with ordinality as u(member_id, ord);
  end if;

  return public.get_club_tournament(v_tournament_id);
end;
$$;

create or replace function public.admin_create_tournament_event(
  p_title text,
  p_venue_id uuid default null,
  p_scheduled_at timestamptz default null,
  p_notes text default null,
  p_divisions jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_event_id uuid;
  v_div jsonb;
  v_ord integer := 0;
  v_div_label text;
  v_div_format text;
  v_div_team_size integer;
  v_div_team_mode text;
  v_div_match_format text;
  v_div_notes text;
  v_div_counts boolean;
  v_div_pools integer;
  v_div_quals integer;
  v_div_third boolean;
  v_div_swiss integer;
  v_div_kotc integer;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter an event title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 240 then
    raise exception 'Notes are limited to 240 characters' using errcode = '22023';
  end if;
  if p_venue_id is not null and not exists (
    select 1 from public.venues v where v.id = p_venue_id and v.club_id = v_club
  ) then
    raise exception 'Venue not found in this club' using errcode = 'P0002';
  end if;
  if jsonb_typeof(coalesce(p_divisions, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_divisions, '[]'::jsonb)) < 1
     or jsonb_array_length(coalesce(p_divisions, '[]'::jsonb)) > 20 then
    raise exception 'Add between 1 and 20 divisions to create an event' using errcode = '22023';
  end if;

  insert into public.club_tournament_events (
    club_id, venue_id, title, scheduled_at, notes, created_by
  )
  values (
    v_club, p_venue_id, v_title, p_scheduled_at, v_notes, auth.uid()
  )
  returning id into v_event_id;

  for v_div in select * from jsonb_array_elements(p_divisions) loop
    v_ord := v_ord + 1;
    v_div_label := private.tidy_name(coalesce(v_div ->> 'division_label', v_div ->> 'title', 'Division ' || v_ord));
    if v_div_label = '' or char_length(v_div_label) > 80 then
      raise exception 'Division name must be 1 to 80 characters' using errcode = '22023';
    end if;
    v_div_format := lower(btrim(coalesce(v_div ->> 'format', 'single_elimination')));
    if v_div_format not in (
      'single_elimination', 'double_elimination', 'round_robin',
      'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
    ) then
      raise exception 'Choose a valid division format' using errcode = '22023';
    end if;
    v_div_team_size := coalesce((v_div ->> 'team_size')::integer, 2);
    if v_div_team_size not in (1, 2) then
      raise exception 'Choose singles or doubles for each division' using errcode = '22023';
    end if;
    v_div_team_mode := lower(btrim(coalesce(v_div ->> 'team_mode', 'fixed')));
    if v_div_team_mode not in ('fixed', 'random_pairs') then
      raise exception 'Choose fixed teams or random pairs' using errcode = '22023';
    end if;
    v_div_match_format := lower(btrim(coalesce(v_div ->> 'match_format', 'single_game')));
    if v_div_match_format not in ('single_game', 'best_of_3') then
      raise exception 'Choose 1-game or Best-of-3 match scoring' using errcode = '22023';
    end if;
    v_div_counts := coalesce((v_div ->> 'counts_for_leaderboard')::boolean, true);
    v_div_pools := (v_div ->> 'pool_count')::integer;
    v_div_quals := (v_div ->> 'qualifiers_per_pool')::integer;
    v_div_third := coalesce((v_div ->> 'has_third_place')::boolean, false);
    v_div_swiss := (v_div ->> 'swiss_rounds')::integer;
    v_div_kotc := (v_div ->> 'kotc_win_streak_cap')::integer;
    v_div_notes := nullif(private.tidy_name(v_div ->> 'notes'), '');

    insert into public.club_tournaments (
      club_id, event_id, division_label, division_order, venue_id,
      title, format, team_size, team_mode, match_format,
      pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
      counts_for_leaderboard, scheduled_at, notes, created_by
    )
    values (
      v_club, v_event_id, v_div_label, v_ord, p_venue_id,
      left(v_title || ' — ' || v_div_label, 120),
      v_div_format, v_div_team_size::smallint, v_div_team_mode, v_div_match_format,
      v_div_pools::smallint, v_div_quals::smallint, v_div_third, v_div_swiss::smallint, v_div_kotc::smallint,
      v_div_counts, p_scheduled_at, coalesce(v_div_notes, v_notes), auth.uid()
    );
  end loop;

  return public.get_club_tournament_event(v_event_id);
end;
$$;

create or replace function public.admin_update_tournament_event(
  p_event_id uuid,
  p_title text,
  p_venue_id uuid default null,
  p_scheduled_at timestamptz default null,
  p_notes text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter an event title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 240 then
    raise exception 'Notes are limited to 240 characters' using errcode = '22023';
  end if;
  if p_venue_id is not null and not exists (
    select 1 from public.venues v where v.id = p_venue_id and v.club_id = v_club
  ) then
    raise exception 'Venue not found in this club' using errcode = 'P0002';
  end if;

  update public.club_tournament_events
  set title = v_title,
      venue_id = p_venue_id,
      scheduled_at = p_scheduled_at,
      notes = v_notes,
      updated_at = clock_timestamp()
  where id = p_event_id and club_id = v_club;

  if not found then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;

  return public.get_club_tournament_event(p_event_id);
end;
$$;

create or replace function public.admin_add_event_division(
  p_event_id uuid,
  p_division_label text,
  p_format text,
  p_team_size integer,
  p_team_mode text default 'fixed',
  p_match_format text default 'single_game',
  p_counts_for_leaderboard boolean default true,
  p_pool_count integer default null,
  p_qualifiers_per_pool integer default null,
  p_has_third_place boolean default false,
  p_swiss_rounds integer default null,
  p_kotc_win_streak_cap integer default null,
  p_notes text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_e public.club_tournament_events;
  v_label text := private.tidy_name(p_division_label);
  v_format text := lower(btrim(coalesce(p_format, '')));
  v_team_mode text := lower(btrim(coalesce(p_team_mode, 'fixed')));
  v_match_format text := lower(btrim(coalesce(p_match_format, 'single_game')));
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_next_order integer;
  v_tid uuid;
begin
  select * into v_e
  from public.club_tournament_events e
  where e.id = p_event_id and e.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;
  if v_e.status = 'cancelled' then
    raise exception 'Cannot add divisions to a cancelled event' using errcode = '22023';
  end if;
  if v_label = '' or char_length(v_label) > 80 then
    raise exception 'Division name must be 1 to 80 characters' using errcode = '22023';
  end if;
  if v_format not in (
    'single_elimination', 'double_elimination', 'round_robin',
    'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
  ) then
    raise exception 'Choose a valid tournament format' using errcode = '22023';
  end if;
  if p_team_size not in (1, 2) then
    raise exception 'Choose singles or doubles' using errcode = '22023';
  end if;
  if v_team_mode not in ('fixed', 'random_pairs') then
    raise exception 'Choose fixed teams or random pairs' using errcode = '22023';
  end if;
  if v_match_format not in ('single_game', 'best_of_3') then
    raise exception 'Choose 1-game or Best-of-3 match scoring' using errcode = '22023';
  end if;

  select coalesce(max(t.division_order), 0) + 1
  into v_next_order
  from public.club_tournaments t
  where t.club_id = v_club and t.event_id = p_event_id;

  insert into public.club_tournaments (
    club_id, event_id, division_label, division_order, venue_id,
    title, format, team_size, team_mode, match_format,
    pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
    counts_for_leaderboard, scheduled_at, notes, created_by
  )
  values (
    v_club, p_event_id, v_label, v_next_order, v_e.venue_id,
    left(v_e.title || ' — ' || v_label, 120),
    v_format, p_team_size::smallint, v_team_mode, v_match_format,
    p_pool_count::smallint, p_qualifiers_per_pool::smallint, coalesce(p_has_third_place, false),
    p_swiss_rounds::smallint, p_kotc_win_streak_cap::smallint,
    coalesce(p_counts_for_leaderboard, true), v_e.scheduled_at, coalesce(v_notes, v_e.notes), auth.uid()
  )
  returning id into v_tid;

  perform private.refresh_event_status(v_club, p_event_id);
  return public.get_club_tournament(v_tid);
end;
$$;

create or replace function public.admin_add_tournament_guest(
  p_tournament_id uuid,
  p_guest_name text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_name text := private.tidy_name(p_guest_name);
  v_next_seed integer;
begin
  if v_name = '' or char_length(v_name) > 80 then
    raise exception 'Enter a guest player name (up to 80 characters)' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status in ('completed', 'cancelled') then
    raise exception 'Finished or cancelled tournaments cannot be edited' using errcode = '22023';
  end if;
  if v_t.status = 'live' and v_t.format not in ('random_queue', 'king_of_the_court') then
    raise exception 'Use player substitution to swap someone in a live bracket or pool' using errcode = '22023';
  end if;

  select coalesce(max(seed_order), 0) + 1
  into v_next_seed
  from public.club_tournament_entries
  where club_id = v_club and tournament_id = p_tournament_id;

  insert into public.club_tournament_entries (club_id, tournament_id, guest_name, seed_order)
  values (v_club, p_tournament_id, v_name, v_next_seed);

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_remove_tournament_entry(
  p_tournament_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Players can only be removed before the tournament starts' using errcode = '22023';
  end if;

  delete from public.club_tournament_matches
  where club_id = v_club and tournament_id = p_tournament_id;

  delete from public.club_tournament_teams
  where club_id = v_club and tournament_id = p_tournament_id
    and (entry_1_id = p_entry_id or entry_2_id = p_entry_id);

  delete from public.club_tournament_entries
  where club_id = v_club and tournament_id = p_tournament_id and id = p_entry_id;

  if not found then
    raise exception 'Entry not found in this tournament' using errcode = 'P0002';
  end if;

  perform private.sync_tournament_players_from_entries(v_club, p_tournament_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_upsert_tournament_team(
  p_tournament_id uuid,
  p_entry_1_id uuid,
  p_entry_2_id uuid default null,
  p_team_name text default null,
  p_team_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_e1 public.club_tournament_entries;
  v_e2 public.club_tournament_entries;
  v_name text := nullif(private.tidy_name(p_team_name), '');
  v_next_seed integer;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Teams can only be edited before the tournament starts' using errcode = '22023';
  end if;
  if v_t.team_size = 1 and p_entry_2_id is not null then
    raise exception 'Singles teams have only one player' using errcode = '22023';
  end if;
  if v_t.team_size = 2 and p_entry_2_id is null then
    raise exception 'Doubles teams require two players' using errcode = '22023';
  end if;
  if p_entry_2_id is not null and p_entry_1_id = p_entry_2_id then
    raise exception 'Pick two different players for a doubles team' using errcode = '22023';
  end if;

  select * into v_e1
  from public.club_tournament_entries e
  where e.id = p_entry_1_id and e.tournament_id = p_tournament_id and e.club_id = v_club;
  if not found then
    raise exception 'Player 1 is not in this tournament' using errcode = 'P0002';
  end if;

  if p_entry_2_id is not null then
    select * into v_e2
    from public.club_tournament_entries e
    where e.id = p_entry_2_id and e.tournament_id = p_tournament_id and e.club_id = v_club;
    if not found then
      raise exception 'Player 2 is not in this tournament' using errcode = 'P0002';
    end if;
  end if;

  if exists (
    select 1 from public.club_tournament_teams tt
    where tt.club_id = v_club
      and tt.tournament_id = p_tournament_id
      and (p_team_id is null or tt.id <> p_team_id)
      and (
        tt.entry_1_id = p_entry_1_id or tt.entry_2_id = p_entry_1_id
        or (p_entry_2_id is not null and (tt.entry_1_id = p_entry_2_id or tt.entry_2_id = p_entry_2_id))
      )
  ) then
    raise exception 'A selected player is already assigned to another team' using errcode = '22023';
  end if;

  if v_name is null then
    if p_entry_2_id is null then
      v_name := left(private.entry_display_name(p_entry_1_id), 160);
    else
      v_name := left(private.entry_display_name(p_entry_1_id) || ' / ' || private.entry_display_name(p_entry_2_id), 160);
    end if;
  elsif char_length(v_name) > 160 then
    raise exception 'Team name is limited to 160 characters' using errcode = '22023';
  end if;

  -- Clear any draft draw matches when teams change during setup.
  delete from public.club_tournament_matches
  where club_id = v_club and tournament_id = p_tournament_id;

  if p_team_id is not null then
    update public.club_tournament_teams
    set name = v_name,
        player_1_id = v_e1.member_id,
        player_2_id = case when p_entry_2_id is not null then v_e2.member_id else null end,
        entry_1_id = p_entry_1_id,
        entry_2_id = p_entry_2_id
    where id = p_team_id and tournament_id = p_tournament_id and club_id = v_club;
    if not found then
      raise exception 'Team not found in this tournament' using errcode = 'P0002';
    end if;
  else
    select coalesce(max(seed), 0) + 1
    into v_next_seed
    from public.club_tournament_teams
    where club_id = v_club and tournament_id = p_tournament_id;

    insert into public.club_tournament_teams (
      club_id, tournament_id, seed, name, player_1_id, player_2_id, entry_1_id, entry_2_id
    )
    values (
      v_club, p_tournament_id, v_next_seed, v_name,
      v_e1.member_id, case when p_entry_2_id is not null then v_e2.member_id else null end,
      p_entry_1_id, p_entry_2_id
    );
  end if;

  update public.club_tournaments
  set team_mode = 'fixed'
  where id = p_tournament_id and club_id = v_club and team_mode <> 'fixed';

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_remove_tournament_team(
  p_tournament_id uuid,
  p_team_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Teams can only be removed before the tournament starts' using errcode = '22023';
  end if;

  delete from public.club_tournament_matches
  where club_id = v_club and tournament_id = p_tournament_id;

  delete from public.club_tournament_teams
  where id = p_team_id and tournament_id = p_tournament_id and club_id = v_club;

  if not found then
    raise exception 'Team not found in this tournament' using errcode = 'P0002';
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_reorder_tournament_seeds(
  p_tournament_id uuid,
  p_team_ids uuid[]
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_existing_count integer;
  v_input_count integer := coalesce(array_length(p_team_ids, 1), 0);
  v_matched_count integer;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Seed order can only be changed before the tournament starts' using errcode = '22023';
  end if;

  select count(*)::integer into v_existing_count
  from public.club_tournament_teams
  where club_id = v_club and tournament_id = p_tournament_id;

  select count(distinct tt.id)::integer into v_matched_count
  from unnest(coalesce(p_team_ids, '{}'::uuid[])) u(id)
  join public.club_tournament_teams tt
    on tt.id = u.id and tt.tournament_id = p_tournament_id and tt.club_id = v_club;

  if v_existing_count = 0 or v_input_count <> v_existing_count or v_matched_count <> v_existing_count then
    raise exception 'Provide every team in this tournament to reorder seeds' using errcode = '22023';
  end if;

  update public.club_tournament_teams tt
  set seed = tt.seed + 10000
  where tt.club_id = v_club and tt.tournament_id = p_tournament_id;

  update public.club_tournament_teams tt
  set seed = u.ord::integer
  from unnest(p_team_ids) with ordinality as u(id, ord)
  where tt.id = u.id and tt.tournament_id = p_tournament_id and tt.club_id = v_club;

  -- If a draw was already previewed in setup, regenerate it with the new seeds.
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id
  ) then
    update public.club_tournaments set team_mode = 'fixed' where id = p_tournament_id;
    perform private.build_tournament_bracket_draw(v_club, p_tournament_id);
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_shuffle_tournament_seeds(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_shuffled uuid[];
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Seeds can only be shuffled before the tournament starts' using errcode = '22023';
  end if;

  select coalesce(array_agg(tt.id order by random()), '{}'::uuid[])
  into v_shuffled
  from public.club_tournament_teams tt
  where tt.club_id = v_club and tt.tournament_id = p_tournament_id;

  if coalesce(array_length(v_shuffled, 1), 0) = 0 then
    raise exception 'Create teams first before shuffling seeds' using errcode = '22023';
  end if;

  return public.admin_reorder_tournament_seeds(p_tournament_id, v_shuffled);
end;
$$;

create or replace function public.admin_advance_pools_to_knockout(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_quals integer;
  v_pool_labels text[];
  v_pool_count integer;
  v_tier integer;
  v_p_idx integer;
  v_pool_idx integer;
  v_qualifiers uuid[] := '{}'::uuid[];
  v_picked uuid;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.format <> 'pools_knockout' then
    raise exception 'Only Pools to Knockout tournaments advance from pools' using errcode = '22023';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament and finish pool play first' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id
      and m.stage = 'pool' and m.status in ('pending', 'ready', 'playing')
  ) then
    raise exception 'Finish all pool matches before advancing to the knockout bracket' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id
      and m.stage in ('main', 'third_place') and m.status <> 'voided'
  ) then
    raise exception 'Knockout bracket has already been created' using errcode = '22023';
  end if;

  v_quals := coalesce(v_t.qualifiers_per_pool, 2);

  select coalesce(array_agg(distinct tt.pool_label order by tt.pool_label), '{}'::text[])
  into v_pool_labels
  from public.club_tournament_teams tt
  where tt.club_id = v_club and tt.tournament_id = p_tournament_id and tt.pool_label is not null;

  v_pool_count := coalesce(array_length(v_pool_labels, 1), 0);
  if v_pool_count < 2 then
    raise exception 'At least 2 pools are required to advance' using errcode = '22023';
  end if;

  -- Interleave across pools so Round 1 of knockout avoids same-pool matchups.
  for v_tier in 1..v_quals loop
    for v_p_idx in 1..v_pool_count loop
      if mod(v_tier, 2) = 1 or v_pool_count = 2 then
        v_pool_idx := v_p_idx;
      else
        v_pool_idx := mod(v_p_idx + greatest(v_pool_count / 2, 1) - 1, v_pool_count) + 1;
      end if;
      select r.team_id into v_picked
      from private.tournament_team_standings_rows(v_club, p_tournament_id, v_pool_labels[v_pool_idx]) r
      where not r.is_withdrawn
        and r.rank = v_tier;
      if v_picked is not null then
        v_qualifiers := v_qualifiers || v_picked;
      end if;
    end loop;
  end loop;

  if coalesce(array_length(v_qualifiers, 1), 0) < 2 then
    raise exception 'Need at least 2 advancing teams to build the knockout bracket' using errcode = '22023';
  end if;

  perform private.build_single_elim_stage(
    v_club, p_tournament_id, v_qualifiers, 101, 'main', v_t.has_third_place
  );

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_generate_next_swiss_round(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_cur_round integer;
  v_max_rounds integer;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.format <> 'swiss' then
    raise exception 'Next round pairing only applies to Swiss tournaments' using errcode = '22023';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament before pairing the next Swiss round' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id
      and m.status in ('pending', 'ready', 'playing')
  ) then
    raise exception 'Finish all matches in the current Swiss round first' using errcode = '22023';
  end if;

  select coalesce(max(m.round_number), 0)
  into v_cur_round
  from public.club_tournament_matches m
  where m.club_id = v_club and m.tournament_id = p_tournament_id and m.status <> 'voided';

  v_max_rounds := coalesce(v_t.swiss_rounds, 3);
  if v_cur_round >= v_max_rounds then
    raise exception 'All % Swiss rounds have already been generated', v_max_rounds using errcode = '22023';
  end if;

  perform private.build_swiss_round(v_club, p_tournament_id, v_cur_round + 1);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_substitute_tournament_player(
  p_tournament_id uuid,
  p_team_id uuid,
  p_old_entry_id uuid,
  p_new_member_id uuid default null,
  p_new_guest_name text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_team public.club_tournament_teams;
  v_guest text := nullif(private.tidy_name(p_new_guest_name), '');
  v_new_entry_id uuid;
  v_new_member_id uuid := p_new_member_id;
  v_next_seed integer;
  v_other_entry_id uuid;
  v_new_team_name text;
  v_new_p1 uuid;
  v_new_p2 uuid;
begin
  if (v_new_member_id is null) = (v_guest is null) then
    raise exception 'Choose either a club member or enter a guest name' using errcode = '22023';
  end if;
  if v_guest is not null and char_length(v_guest) > 80 then
    raise exception 'Guest name is limited to 80 characters' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status not in ('setup', 'live') then
    raise exception 'Players can only be substituted before the tournament ends' using errcode = '22023';
  end if;

  select * into v_team
  from public.club_tournament_teams tt
  where tt.id = p_team_id and tt.tournament_id = p_tournament_id and tt.club_id = v_club
  for update;

  if not found then
    raise exception 'Team not found in this tournament' using errcode = 'P0002';
  end if;
  if v_team.entry_1_id <> p_old_entry_id and coalesce(v_team.entry_2_id, '00000000-0000-0000-0000-000000000000'::uuid) <> p_old_entry_id then
    raise exception 'Original player is not on this team' using errcode = '22023';
  end if;

  if v_new_member_id is not null then
    if not exists (
      select 1 from public.members m where m.id = v_new_member_id and m.club_id = v_club
    ) then
      raise exception 'Replacement player must belong to this club' using errcode = '22023';
    end if;

    select e.id into v_new_entry_id
    from public.club_tournament_entries e
    where e.club_id = v_club and e.tournament_id = p_tournament_id and e.member_id = v_new_member_id;

    if v_new_entry_id is not null and exists (
      select 1 from public.club_tournament_teams tt
      where tt.club_id = v_club and tt.tournament_id = p_tournament_id
        and (tt.entry_1_id = v_new_entry_id or tt.entry_2_id = v_new_entry_id)
    ) then
      raise exception 'Replacement player is already on a team in this tournament' using errcode = '22023';
    end if;
  end if;

  if v_new_entry_id is null then
    select coalesce(max(seed_order), 0) + 1
    into v_next_seed
    from public.club_tournament_entries
    where club_id = v_club and tournament_id = p_tournament_id;

    insert into public.club_tournament_entries (club_id, tournament_id, member_id, guest_name, seed_order)
    values (v_club, p_tournament_id, v_new_member_id, v_guest, v_next_seed)
    returning id into v_new_entry_id;
  end if;

  if v_team.entry_1_id = p_old_entry_id then
    v_other_entry_id := v_team.entry_2_id;
    v_new_p1 := v_new_member_id;
    v_new_p2 := v_team.player_2_id;
    v_new_team_name := case when v_other_entry_id is null
      then left(private.entry_display_name(v_new_entry_id), 160)
      else left(private.entry_display_name(v_new_entry_id) || ' / ' || private.entry_display_name(v_other_entry_id), 160)
    end;

    update public.club_tournament_teams
    set entry_1_id = v_new_entry_id,
        player_1_id = v_new_p1,
        name = v_new_team_name
    where id = p_team_id;
  else
    v_other_entry_id := v_team.entry_1_id;
    v_new_p1 := v_team.player_1_id;
    v_new_p2 := v_new_member_id;
    v_new_team_name := left(private.entry_display_name(v_other_entry_id) || ' / ' || private.entry_display_name(v_new_entry_id), 160);

    update public.club_tournament_teams
    set entry_2_id = v_new_entry_id,
        player_2_id = v_new_p2,
        name = v_new_team_name
    where id = p_team_id;
  end if;

  -- Update ONLY unplayed ('pending', 'ready', 'playing') matches; completed match history stays intact.
  update public.club_tournament_matches m
  set team_a_entry_ids = array_replace(m.team_a_entry_ids, p_old_entry_id, v_new_entry_id),
      team_a_player_ids = array_remove(array[v_new_p1, v_new_p2], null)
  where m.club_id = v_club
    and m.tournament_id = p_tournament_id
    and m.team_a_id = p_team_id
    and m.status in ('pending', 'ready', 'playing');

  update public.club_tournament_matches m
  set team_b_entry_ids = array_replace(m.team_b_entry_ids, p_old_entry_id, v_new_entry_id),
      team_b_player_ids = array_remove(array[v_new_p1, v_new_p2], null)
  where m.club_id = v_club
    and m.tournament_id = p_tournament_id
    and m.team_b_id = p_team_id
    and m.status in ('pending', 'ready', 'playing');

  perform private.sync_tournament_players_from_entries(v_club, p_tournament_id);
  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_swap_unplayed_match_teams(
  p_tournament_id uuid,
  p_team_id_1 uuid,
  p_team_id_2 uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_t1 public.club_tournament_teams;
  v_t2 public.club_tournament_teams;
  v_t1_players uuid[];
  v_t1_entries uuid[];
  v_t2_players uuid[];
  v_t2_entries uuid[];
begin
  if p_team_id_1 is null or p_team_id_2 is null or p_team_id_1 = p_team_id_2 then
    raise exception 'Choose two different teams to swap' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status not in ('setup', 'live') then
    raise exception 'Slots can only be swapped before the tournament ends' using errcode = '22023';
  end if;

  select * into v_t1
  from public.club_tournament_teams tt
  where tt.id = p_team_id_1 and tt.tournament_id = p_tournament_id and tt.club_id = v_club
  for update;
  select * into v_t2
  from public.club_tournament_teams tt
  where tt.id = p_team_id_2 and tt.tournament_id = p_tournament_id and tt.club_id = v_club
  for update;

  if v_t1.id is null or v_t2.id is null then
    raise exception 'Both teams must belong to this tournament' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club
      and m.tournament_id = p_tournament_id
      and m.status in ('completed', 'playing')
      and (m.team_a_id in (p_team_id_1, p_team_id_2) or m.team_b_id in (p_team_id_1, p_team_id_2))
  ) then
    raise exception 'Cannot swap teams after either team has played or started a match' using errcode = '22023';
  end if;

  if v_t.status = 'live' and exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club
      and m.tournament_id = p_tournament_id
      and m.status = 'bye'
      and (m.team_a_id in (p_team_id_1, p_team_id_2) or m.team_b_id in (p_team_id_1, p_team_id_2))
  ) then
    raise exception 'Cannot swap a team that already received a live bye' using errcode = '22023';
  end if;

  -- Swap seeds and pool labels.
  update public.club_tournament_teams set seed = v_t1.seed + 10000 where id = p_team_id_1;
  update public.club_tournament_teams set seed = v_t1.seed, pool_label = v_t1.pool_label where id = p_team_id_2;
  update public.club_tournament_teams set seed = v_t2.seed, pool_label = v_t2.pool_label where id = p_team_id_1;

  if v_t.status = 'setup' and exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id
  ) then
    update public.club_tournaments set team_mode = 'fixed' where id = p_tournament_id;
    perform private.build_tournament_bracket_draw(v_club, p_tournament_id);
  else
    select member_ids, entry_ids into v_t1_players, v_t1_entries from private.team_roster_arrays(p_team_id_1);
    select member_ids, entry_ids into v_t2_players, v_t2_entries from private.team_roster_arrays(p_team_id_2);

    update public.club_tournament_matches m
    set team_a_id = case
          when m.team_a_id = p_team_id_1 then p_team_id_2
          when m.team_a_id = p_team_id_2 then p_team_id_1
          else m.team_a_id
        end,
        team_a_player_ids = case
          when m.team_a_id = p_team_id_1 then v_t2_players
          when m.team_a_id = p_team_id_2 then v_t1_players
          else m.team_a_player_ids
        end,
        team_a_entry_ids = case
          when m.team_a_id = p_team_id_1 then v_t2_entries
          when m.team_a_id = p_team_id_2 then v_t1_entries
          else m.team_a_entry_ids
        end,
        team_b_id = case
          when m.team_b_id = p_team_id_1 then p_team_id_2
          when m.team_b_id = p_team_id_2 then p_team_id_1
          else m.team_b_id
        end,
        team_b_player_ids = case
          when m.team_b_id = p_team_id_1 then v_t2_players
          when m.team_b_id = p_team_id_2 then v_t1_players
          else m.team_b_player_ids
        end,
        team_b_entry_ids = case
          when m.team_b_id = p_team_id_1 then v_t2_entries
          when m.team_b_id = p_team_id_2 then v_t1_entries
          else m.team_b_entry_ids
        end
    where m.club_id = v_club
      and m.tournament_id = p_tournament_id
      and m.status in ('pending', 'ready')
      and (m.team_a_id in (p_team_id_1, p_team_id_2) or m.team_b_id in (p_team_id_1, p_team_id_2));
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_set_team_walkover(
  p_tournament_id uuid,
  p_team_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_team public.club_tournament_teams;
  v_m record;
  v_opp_side text;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Walkovers can only be recorded in a live tournament' using errcode = '22023';
  end if;

  select * into v_team
  from public.club_tournament_teams tt
  where tt.id = p_team_id and tt.tournament_id = p_tournament_id and tt.club_id = v_club
  for update;

  if not found then
    raise exception 'Team not found in this tournament' using errcode = 'P0002';
  end if;

  update public.club_tournament_teams
  set is_withdrawn = true
  where id = p_team_id and club_id = v_club;

  for v_m in
    select m.id, m.team_a_id, m.team_b_id
    from public.club_tournament_matches m
    where m.club_id = v_club
      and m.tournament_id = p_tournament_id
      and m.status in ('ready', 'playing')
      and (m.team_a_id = p_team_id or m.team_b_id = p_team_id)
    order by m.round_number asc, m.match_order asc
  loop
    v_opp_side := case when v_m.team_a_id = p_team_id then 'b' else 'a' end;
    perform private.score_tournament_match_core(
      v_club, p_tournament_id, v_m.id, v_opp_side, null, null, null, null, true
    );
  end loop;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.admin_toggle_queue_player_active(
  p_tournament_id uuid,
  p_entry_id uuid,
  p_is_active boolean
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status not in ('setup', 'live') then
    raise exception 'Finished or cancelled tournaments cannot be edited' using errcode = '22023';
  end if;

  update public.club_tournament_entries
  set is_active = coalesce(p_is_active, true)
  where id = p_entry_id and tournament_id = p_tournament_id and club_id = v_club;

  if not found then
    raise exception 'Player entry not found in this tournament' using errcode = 'P0002';
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_score_tournament_match_v2(
  p_tournament_id uuid,
  p_match_id uuid,
  p_winner_side text,
  p_score_a integer default null,
  p_score_b integer default null,
  p_set_scores jsonb default null,
  p_court_id uuid default null,
  p_is_walkover boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
begin
  return private.score_tournament_match_core(
    v_club,
    p_tournament_id,
    p_match_id,
    p_winner_side,
    p_score_a,
    p_score_b,
    p_set_scores,
    p_court_id,
    coalesce(p_is_walkover, false)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.enforce_tournament_entries_limit() owner to postgres;
alter function private.entry_display_name(uuid) owner to postgres;
alter function private.entry_summary_json(uuid) owner to postgres;
alter function private.sync_tournament_players_from_entries(uuid, uuid) owner to postgres;
alter function private.refresh_event_status(uuid, uuid) owner to postgres;
alter function private.tournament_match_label(text, text, text, integer, integer, integer) owner to postgres;
alter function private.tournament_team_standings_rows(uuid, uuid, text) owner to postgres;
alter function private.tournament_team_standings_json(uuid, uuid, text) owner to postgres;
alter function private.ensure_tournament_teams_for_draw(uuid, uuid) owner to postgres;
alter function private.team_roster_arrays(uuid) owner to postgres;
alter function private.build_single_elim_stage(uuid, uuid, uuid[], integer, text, boolean) owner to postgres;
alter function private.propagate_double_elim_byes(uuid, uuid) owner to postgres;
alter function private.build_double_elim_draw(uuid, uuid, uuid[]) owner to postgres;
alter function private.build_round_robin_matches(uuid, uuid, uuid[], text, text) owner to postgres;
alter function private.build_pools_draw(uuid, uuid, uuid[]) owner to postgres;
alter function private.build_swiss_round(uuid, uuid, integer) owner to postgres;
alter function private.build_tournament_bracket_draw(uuid, uuid) owner to postgres;
alter function private.draw_next_tournament_queue_match(uuid, uuid, uuid) owner to postgres;
alter function private.tournament_summary_json(uuid) owner to postgres;
alter function private.event_summary_json(uuid) owner to postgres;
alter function private.tournament_detail_payload(uuid, uuid, uuid, boolean) owner to postgres;
alter function private.event_detail_payload(uuid, uuid, boolean) owner to postgres;
alter function private.score_tournament_match_core(uuid, uuid, uuid, text, integer, integer, jsonb, uuid, boolean) owner to postgres;
alter function private.void_tournament_match_core(uuid, public.club_tournament_matches) owner to postgres;

alter function public.admin_create_tournament(text, text, integer, uuid, boolean, timestamptz, text, uuid[]) owner to postgres;
alter function public.admin_set_tournament_players(uuid, uuid[]) owner to postgres;
alter function public.admin_start_tournament(uuid) owner to postgres;
alter function public.admin_complete_tournament(uuid) owner to postgres;
alter function public.admin_cancel_tournament(uuid) owner to postgres;
alter function public.staff_cancel_tournament_queue_match(uuid, uuid) owner to postgres;
alter function public.staff_score_tournament_match(uuid, uuid, text, integer, integer, uuid) owner to postgres;
alter function public.staff_void_tournament_match(uuid, uuid, text) owner to postgres;
alter function public.staff_void_club_match(uuid, text) owner to postgres;

alter function public.list_public_tournament_events(text, integer) owner to postgres;
alter function public.list_public_club_tournament_events(text, integer) owner to postgres;
alter function public.get_public_tournament_event(text, uuid) owner to postgres;
alter function public.list_club_tournament_events(integer) owner to postgres;
alter function public.get_club_tournament_event(uuid) owner to postgres;
alter function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) owner to postgres;
alter function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) owner to postgres;
alter function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) owner to postgres;
alter function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) owner to postgres;
alter function public.admin_add_tournament_guest(uuid, text) owner to postgres;
alter function public.admin_remove_tournament_entry(uuid, uuid) owner to postgres;
alter function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) owner to postgres;
alter function public.admin_remove_tournament_team(uuid, uuid) owner to postgres;
alter function public.admin_reorder_tournament_seeds(uuid, uuid[]) owner to postgres;
alter function public.admin_shuffle_tournament_seeds(uuid) owner to postgres;
alter function public.admin_advance_pools_to_knockout(uuid) owner to postgres;
alter function public.admin_generate_next_swiss_round(uuid) owner to postgres;
alter function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) owner to postgres;
alter function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) owner to postgres;
alter function public.admin_set_team_walkover(uuid, uuid) owner to postgres;
alter function public.admin_toggle_queue_player_active(uuid, uuid, boolean) owner to postgres;
alter function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) owner to postgres;

revoke all on function private.enforce_tournament_entries_limit() from public, anon, authenticated, service_role;
revoke all on function private.entry_display_name(uuid) from public, anon, authenticated, service_role;
revoke all on function private.entry_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.sync_tournament_players_from_entries(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.refresh_event_status(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_match_label(text, text, text, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function private.tournament_team_standings_rows(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.tournament_team_standings_json(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.ensure_tournament_teams_for_draw(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.team_roster_arrays(uuid) from public, anon, authenticated, service_role;
revoke all on function private.build_single_elim_stage(uuid, uuid, uuid[], integer, text, boolean) from public, anon, authenticated, service_role;
revoke all on function private.propagate_double_elim_byes(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.build_double_elim_draw(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function private.build_round_robin_matches(uuid, uuid, uuid[], text, text) from public, anon, authenticated, service_role;
revoke all on function private.build_pools_draw(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function private.build_swiss_round(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function private.event_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_detail_payload(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function private.score_tournament_match_core(uuid, uuid, uuid, text, integer, integer, jsonb, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function private.void_tournament_match_core(uuid, public.club_tournament_matches) from public, anon, authenticated, service_role;

revoke all on function public.list_public_tournament_events(text, integer) from public, service_role;
grant execute on function public.list_public_tournament_events(text, integer) to anon, authenticated;

revoke all on function public.list_public_club_tournament_events(text, integer) from public, service_role;
grant execute on function public.list_public_club_tournament_events(text, integer) to anon, authenticated;

revoke all on function public.get_public_tournament_event(text, uuid) from public, service_role;
grant execute on function public.get_public_tournament_event(text, uuid) to anon, authenticated;

revoke all on function public.list_club_tournament_events(integer) from public, anon, service_role;
grant execute on function public.list_club_tournament_events(integer) to authenticated;

revoke all on function public.get_club_tournament_event(uuid) from public, anon, service_role;
grant execute on function public.get_club_tournament_event(uuid) to authenticated;

revoke all on function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) from public, anon, service_role;
grant execute on function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) to authenticated;

revoke all on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) from public, anon, service_role;
grant execute on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) to authenticated;

revoke all on function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) from public, anon, service_role;
grant execute on function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) to authenticated;

revoke all on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) from public, anon, service_role;
grant execute on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) to authenticated;

revoke all on function public.admin_add_tournament_guest(uuid, text) from public, anon, service_role;
grant execute on function public.admin_add_tournament_guest(uuid, text) to authenticated;

revoke all on function public.admin_remove_tournament_entry(uuid, uuid) from public, anon, service_role;
grant execute on function public.admin_remove_tournament_entry(uuid, uuid) to authenticated;

revoke all on function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) from public, anon, service_role;
grant execute on function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) to authenticated;

revoke all on function public.admin_remove_tournament_team(uuid, uuid) from public, anon, service_role;
grant execute on function public.admin_remove_tournament_team(uuid, uuid) to authenticated;

revoke all on function public.admin_reorder_tournament_seeds(uuid, uuid[]) from public, anon, service_role;
grant execute on function public.admin_reorder_tournament_seeds(uuid, uuid[]) to authenticated;

revoke all on function public.admin_shuffle_tournament_seeds(uuid) from public, anon, service_role;
grant execute on function public.admin_shuffle_tournament_seeds(uuid) to authenticated;

revoke all on function public.admin_advance_pools_to_knockout(uuid) from public, anon, service_role;
grant execute on function public.admin_advance_pools_to_knockout(uuid) to authenticated;

revoke all on function public.admin_generate_next_swiss_round(uuid) from public, anon, service_role;
grant execute on function public.admin_generate_next_swiss_round(uuid) to authenticated;

revoke all on function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) from public, anon, service_role;
grant execute on function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) to authenticated;

revoke all on function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) to authenticated;

revoke all on function public.admin_set_team_walkover(uuid, uuid) from public, anon, service_role;
grant execute on function public.admin_set_team_walkover(uuid, uuid) to authenticated;

revoke all on function public.admin_toggle_queue_player_active(uuid, uuid, boolean) from public, anon, service_role;
grant execute on function public.admin_toggle_queue_player_active(uuid, uuid, boolean) to authenticated;

revoke all on function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) from public, anon, service_role;
grant execute on function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) to authenticated;

revoke all on function public.staff_score_tournament_match(uuid, uuid, text, integer, integer, uuid) from public, anon, service_role;
grant execute on function public.staff_score_tournament_match(uuid, uuid, text, integer, integer, uuid) to authenticated;

revoke all on function public.staff_cancel_tournament_queue_match(uuid, uuid) from public, anon, service_role;
grant execute on function public.staff_cancel_tournament_queue_match(uuid, uuid) to authenticated;

comment on table public.club_tournament_events is
  'Parent multi-division tournament event container grouping one or more club_tournaments divisions.';
comment on table public.club_tournament_entries is
  'Tournament roster entries supporting both registered club members and admin-added walk-in guests.';
