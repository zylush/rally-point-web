-- Phase 3: Courtside Rally / Side-out Live Scorekeeper & Public TV Multi-Court Scoreboard Grid.
--
-- Security & compatibility invariants:
--   * Zero changes to existing enum types (`ALTER TYPE`) and zero extra triggers.
--   * `public.club_tournament_matches` stays closed to direct PostgREST access.
--   * All RPCs are SECURITY DEFINER SET search_path = '', owned by postgres, with explicit revokes/grants.
--   * Live scoring state uses dedicated `live_*` columns so `club_tournament_matches_winner_score`
--     (`score_a`, `score_b`, `winner_side`) remains intact until `staff_finalize_live_match`.
--   * `get_public_club_live_scoreboard` exposes zero player PII or staff/scorer identity.

-- ---------------------------------------------------------------------------
-- 1. Schema extensions & covering indexes on public.club_tournament_matches
-- ---------------------------------------------------------------------------

alter table public.club_tournament_matches
  add column live_scoring_mode text not null default 'rally'
    constraint club_tournament_matches_live_mode_check
      check (live_scoring_mode in ('rally', 'side_out')),
  add column live_target_points smallint not null default 11
    constraint club_tournament_matches_live_target_check
      check (live_target_points in (11, 15, 21)),
  add column live_win_by_two boolean not null default true,
  add column live_score_a smallint not null default 0
    constraint club_tournament_matches_live_score_a_check
      check (live_score_a between 0 and 99),
  add column live_score_b smallint not null default 0
    constraint club_tournament_matches_live_score_b_check
      check (live_score_b between 0 and 99),
  add column live_set_number smallint not null default 1
    constraint club_tournament_matches_live_set_num_check
      check (live_set_number between 1 and 3),
  add column live_sets_a smallint not null default 0
    constraint club_tournament_matches_live_sets_a_check
      check (live_sets_a between 0 and 2),
  add column live_sets_b smallint not null default 0
    constraint club_tournament_matches_live_sets_b_check
      check (live_sets_b between 0 and 2),
  add column live_completed_sets jsonb not null default '[]'::jsonb,
  add column live_serving_side text not null default 'a'
    constraint club_tournament_matches_live_serve_side_check
      check (live_serving_side in ('a', 'b')),
  add column live_server_number smallint not null default 2
    constraint club_tournament_matches_live_server_num_check
      check (live_server_number in (1, 2)),
  add column live_history jsonb not null default '[]'::jsonb,
  add column live_started_at timestamptz,
  add column live_updated_at timestamptz,
  add column live_scorer_id uuid references auth.users (id) on delete set null,
  add column is_featured_on_tv boolean not null default false;

create index club_tournament_matches_live_scorer
  on public.club_tournament_matches (live_scorer_id);

create index club_tournament_matches_live_tv
  on public.club_tournament_matches (club_id, status, is_featured_on_tv);

-- ---------------------------------------------------------------------------
-- 2. Live match JSON projection helper (never exposes live_scorer_id or stack)
-- ---------------------------------------------------------------------------

create or replace function private.live_match_fields_json(
  p_m public.club_tournament_matches
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'live_scoring_mode', p_m.live_scoring_mode,
    'live_target_points', p_m.live_target_points,
    'live_win_by_two', p_m.live_win_by_two,
    'live_score_a', p_m.live_score_a,
    'live_score_b', p_m.live_score_b,
    'live_set_number', p_m.live_set_number,
    'live_sets_a', p_m.live_sets_a,
    'live_sets_b', p_m.live_sets_b,
    'live_completed_sets', coalesce(p_m.live_completed_sets, '[]'::jsonb),
    'live_serving_side', p_m.live_serving_side,
    'live_server_number', p_m.live_server_number,
    'live_history_count', jsonb_array_length(coalesce(p_m.live_history, '[]'::jsonb)),
    'live_started_at', p_m.live_started_at,
    'live_updated_at', p_m.live_updated_at,
    'is_featured_on_tv', p_m.is_featured_on_tv
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. Update private.tournament_detail_payload to include live scoreboard fields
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
      m.id,
      m.match_order,
      m.completed_at,
      m.created_at,
      m.winner_side,
      m.score_a,
      m.score_b,
      m.set_scores,
      m.is_walkover,
      m.team_a_entry_ids,
      m.team_b_entry_ids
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
      en.entry_id,
      e.member_id,
      e.guest_name,
      count(em.entry_id) filter (where em.won)::integer as wins,
      count(em.entry_id) filter (where em.entry_id is not null and not em.won)::integer as losses,
      count(em.entry_id)::integer as games_played,
      (count(em.entry_id) filter (where em.won) * 3 + count(em.entry_id) filter (where em.entry_id is not null and not em.won))::integer as points,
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
          a.points desc,
          a.wins desc,
          (a.wins::numeric / greatest(a.games_played, 1)) desc,
          a.score_diff desc,
          a.games_played desc,
          lower(coalesce(mem.full_name, a.guest_name, '')),
          a.entry_id asc
      )::integer as rank,
      a.entry_id,
      coalesce(a.member_id, a.entry_id) as member_id,
      (a.member_id is null) as is_guest,
      coalesce(mem.full_name, a.guest_name, 'Guest') as full_name,
      prof.nickname,
      prof.photo_path,
      a.points,
      a.wins,
      a.losses,
      a.games_played,
      case when a.games_played = 0 then 0 else round((a.wins::numeric * 100) / a.games_played)::integer end as win_pct,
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

  if p_my_member_id is not null then
    select private.tournament_registration_json(r.id)
    into v_my_registration
    from public.club_tournament_registrations r
    where r.club_id = p_club_id
      and r.tournament_id = p_tournament_id
      and (r.member_id = p_my_member_id or r.partner_member_id = p_my_member_id)
      and r.status <> 'cancelled'
    order by
      case when r.status <> 'rejected' then 0 else 1 end,
      r.created_at desc
    limit 1;
  end if;

  if v_t.fee_mode <> 'free' and (v_t.registration_open or p_include_admin) then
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
          when 'pending_partner' then 2
          when 'waitlisted' then 3
          when 'confirmed' then 4
          when 'rejected' then 5
          else 6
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
-- 4. Keep manual scoring & match voiding synced with live TV flags
-- ---------------------------------------------------------------------------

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
  perform private.score_tournament_match_core(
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

  update public.club_tournament_matches
  set is_featured_on_tv = false,
      live_updated_at = clock_timestamp()
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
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
  else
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
  end if;

  update public.club_tournament_matches
  set live_score_a = 0,
      live_score_b = 0,
      live_set_number = 1,
      live_sets_a = 0,
      live_sets_b = 0,
      live_completed_sets = '[]'::jsonb,
      live_history = '[]'::jsonb,
      live_started_at = null,
      live_updated_at = null,
      live_scorer_id = null,
      is_featured_on_tv = false
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Courtside Live Scorekeeper RPCs (designated scorer / club admin only)
-- ---------------------------------------------------------------------------

create or replace function public.staff_start_live_match(
  p_tournament_id uuid,
  p_match_id uuid,
  p_scoring_mode text default 'rally',
  p_target_points smallint default 11,
  p_win_by_two boolean default true,
  p_serving_side text default 'a',
  p_court_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_mode text := lower(btrim(coalesce(p_scoring_mode, 'rally')));
  v_target smallint := coalesce(p_target_points, 11);
  v_win2 boolean := coalesce(p_win_by_two, true);
  v_serve text := lower(btrim(coalesce(p_serving_side, 'a')));
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
  v_court_id uuid;
  v_court_venue_id uuid;
  v_server_num smallint;
begin
  if v_mode not in ('rally', 'side_out') then
    raise exception 'Choose rally or side-out scoring' using errcode = '22023';
  end if;
  if v_target not in (11, 15, 21) then
    raise exception 'Target points must be 11, 15, or 21' using errcode = '22023';
  end if;
  if v_serve not in ('a', 'b') then
    raise exception 'Choose Team A or Team B to serve first' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament before scoring live matches' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status not in ('ready', 'playing') then
    raise exception 'Only an active or ready match can start live scoring' using errcode = '22023';
  end if;
  if v_m.status = 'playing' and v_m.live_started_at is not null
     and (v_m.live_score_a > 0 or v_m.live_score_b > 0 or v_m.live_sets_a > 0 or v_m.live_sets_b > 0) then
    raise exception 'This match already has a live score. Reset it first to start again.' using errcode = '22023';
  end if;
  if coalesce(array_length(v_m.team_a_entry_ids, 1), 0) <> v_t.team_size
     or coalesce(array_length(v_m.team_b_entry_ids, 1), 0) <> v_t.team_size then
    raise exception 'Both teams must be set before starting live scoring' using errcode = '22023';
  end if;

  v_court_id := coalesce(p_court_id, v_m.court_id);
  if v_court_id is not null then
    select co.venue_id into v_court_venue_id
    from public.courts co
    where co.id = v_court_id and co.club_id = v_club;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.courts co where co.id = v_court_id and co.status = 'maintenance'::public.court_status) then
      raise exception 'This court is out of service. Pick another court.' using errcode = '22023';
    end if;
    if v_t.venue_id is not null and v_court_venue_id <> v_t.venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
    if exists (
      select 1
      from public.club_tournament_matches om
      where om.club_id = v_club
        and om.id <> p_match_id
        and om.status = 'playing'
        and om.court_id = v_court_id
    ) then
      raise exception 'That court already has a live match in progress' using errcode = '22023';
    end if;
  end if;

  v_server_num := case when v_mode = 'side_out' and v_t.team_size = 2 then 2 else 1 end;

  update public.club_tournament_matches
  set status = 'playing',
      court_id = v_court_id,
      live_scoring_mode = v_mode,
      live_target_points = v_target,
      live_win_by_two = v_win2,
      live_score_a = 0,
      live_score_b = 0,
      live_set_number = 1,
      live_sets_a = 0,
      live_sets_b = 0,
      live_completed_sets = '[]'::jsonb,
      live_serving_side = v_serve,
      live_server_number = v_server_num,
      live_history = '[]'::jsonb,
      live_started_at = clock_timestamp(),
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_record_live_point(
  p_tournament_id uuid,
  p_match_id uuid,
  p_action text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
  v_a integer;
  v_b integer;
  v_set_num integer;
  v_sets_a integer;
  v_sets_b integer;
  v_completed jsonb;
  v_serve text;
  v_server smallint;
  v_history jsonb;
  v_snapshot jsonb;
begin
  if v_action not in ('rally_a', 'rally_b', 'point_a', 'point_b', 'switch_serve', 'end_set') then
    raise exception 'Unknown live score action' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Tournament is not live' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Start live scoring before updating the score' using errcode = '22023';
  end if;

  v_a := v_m.live_score_a;
  v_b := v_m.live_score_b;
  v_set_num := v_m.live_set_number;
  v_sets_a := v_m.live_sets_a;
  v_sets_b := v_m.live_sets_b;
  v_completed := coalesce(v_m.live_completed_sets, '[]'::jsonb);
  v_serve := v_m.live_serving_side;
  v_server := v_m.live_server_number;
  v_history := coalesce(v_m.live_history, '[]'::jsonb);

  v_snapshot := jsonb_build_object(
    'a', v_a,
    'b', v_b,
    'set_number', v_set_num,
    'sets_a', v_sets_a,
    'sets_b', v_sets_b,
    'completed_sets', v_completed,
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
      elsif v_t.team_size = 2 and v_server = 1 then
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
      elsif v_t.team_size = 2 and v_server = 1 then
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
    if v_m.live_scoring_mode = 'side_out' and v_t.team_size = 2 then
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
  elsif v_action = 'end_set' then
    if v_t.match_format <> 'best_of_3' then
      raise exception 'Set breaks are only used in Best-of-3 matches' using errcode = '22023';
    end if;
    if v_a = v_b then
      raise exception 'A set cannot end in a tie' using errcode = '22023';
    end if;
    if v_sets_a >= 2 or v_sets_b >= 2 or v_set_num >= 3 then
      raise exception 'Match is won — tap Finish match to submit' using errcode = '22023';
    end if;
    if v_a > v_b then
      v_sets_a := v_sets_a + 1;
    else
      v_sets_b := v_sets_b + 1;
    end if;
    if v_sets_a >= 2 or v_sets_b >= 2 then
      raise exception 'Match is won — tap Finish match to submit' using errcode = '22023';
    end if;
    v_completed := v_completed || jsonb_build_array(jsonb_build_object('a', v_a, 'b', v_b));
    v_set_num := v_set_num + 1;
    v_a := 0;
    v_b := 0;
    v_serve := case when v_serve = 'a' then 'b' else 'a' end;
    v_server := case when v_m.live_scoring_mode = 'side_out' and v_t.team_size = 2 then 2 else 1 end;
  end if;

  if v_a > 99 or v_b > 99 then
    raise exception 'Score limit reached' using errcode = '22023';
  end if;

  v_history := coalesce((
    select jsonb_agg(sub.elem order by sub.ord)
    from (
      select elem, ord
      from jsonb_array_elements(v_history) with ordinality as h(elem, ord)
      order by ord desc
      limit 39
    ) sub
  ), '[]'::jsonb) || jsonb_build_array(v_snapshot);

  update public.club_tournament_matches
  set live_score_a = v_a,
      live_score_b = v_b,
      live_set_number = v_set_num,
      live_sets_a = v_sets_a,
      live_sets_b = v_sets_b,
      live_completed_sets = v_completed,
      live_serving_side = v_serve,
      live_server_number = v_server,
      live_history = v_history,
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_undo_live_point(
  p_tournament_id uuid,
  p_match_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
  v_history jsonb;
  v_len integer;
  v_prev jsonb;
  v_trimmed jsonb;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Tournament is not live' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Undo is only available during a live match' using errcode = '22023';
  end if;

  v_history := coalesce(v_m.live_history, '[]'::jsonb);
  v_len := jsonb_array_length(v_history);
  if v_len <= 0 then
    raise exception 'Nothing to undo' using errcode = '22023';
  end if;

  v_prev := v_history -> (v_len - 1);
  v_trimmed := coalesce((
    select jsonb_agg(elem order by ord)
    from jsonb_array_elements(v_history) with ordinality as h(elem, ord)
    where ord < v_len
  ), '[]'::jsonb);

  update public.club_tournament_matches
  set live_score_a = coalesce((v_prev ->> 'a')::smallint, 0),
      live_score_b = coalesce((v_prev ->> 'b')::smallint, 0),
      live_set_number = coalesce((v_prev ->> 'set_number')::smallint, 1),
      live_sets_a = coalesce((v_prev ->> 'sets_a')::smallint, 0),
      live_sets_b = coalesce((v_prev ->> 'sets_b')::smallint, 0),
      live_completed_sets = coalesce(v_prev -> 'completed_sets', '[]'::jsonb),
      live_serving_side = coalesce(v_prev ->> 'serving_side', 'a'),
      live_server_number = coalesce((v_prev ->> 'server_number')::smallint, 1),
      live_history = v_trimmed,
      live_updated_at = clock_timestamp(),
      live_scorer_id = auth.uid()
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_reset_live_match(
  p_tournament_id uuid,
  p_match_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Tournament is not live' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Only a live match can be reset' using errcode = '22023';
  end if;

  update public.club_tournament_matches
  set status = 'ready',
      live_score_a = 0,
      live_score_b = 0,
      live_set_number = 1,
      live_sets_a = 0,
      live_sets_b = 0,
      live_completed_sets = '[]'::jsonb,
      live_server_number = case when live_scoring_mode = 'side_out' and v_t.team_size = 2 then 2 else 1 end,
      live_history = '[]'::jsonb,
      live_started_at = null,
      live_updated_at = null,
      live_scorer_id = null,
      is_featured_on_tv = false
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_finalize_live_match(
  p_tournament_id uuid,
  p_match_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_t public.club_tournaments;
  v_m public.club_tournament_matches;
  v_winner text;
  v_all_sets jsonb;
  v_set jsonb;
  v_sa integer;
  v_sb integer;
  v_sets_a integer := 0;
  v_sets_b integer := 0;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'live' then
    raise exception 'Tournament is not live' using errcode = '22023';
  end if;

  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;
  if v_m.status <> 'playing' then
    raise exception 'Start live scoring before finishing the match' using errcode = '22023';
  end if;

  if coalesce(v_t.match_format, 'single_game') = 'single_game' then
    if v_m.live_score_a = v_m.live_score_b then
      raise exception 'Scores cannot be tied when finishing a match' using errcode = '22023';
    end if;
    v_winner := case when v_m.live_score_a > v_m.live_score_b then 'a' else 'b' end;
    perform private.score_tournament_match_core(
      v_club,
      p_tournament_id,
      p_match_id,
      v_winner,
      v_m.live_score_a::integer,
      v_m.live_score_b::integer,
      null,
      v_m.court_id,
      false
    );
  else
    v_all_sets := coalesce(v_m.live_completed_sets, '[]'::jsonb);
    if v_m.live_score_a > 0 or v_m.live_score_b > 0 then
      if v_m.live_score_a = v_m.live_score_b then
        raise exception 'Current set cannot end in a tie when finishing' using errcode = '22023';
      end if;
      v_all_sets := v_all_sets || jsonb_build_array(
        jsonb_build_object('a', v_m.live_score_a, 'b', v_m.live_score_b)
      );
    end if;

    for v_set in select value from jsonb_array_elements(v_all_sets) loop
      v_sa := coalesce((v_set ->> 'a')::integer, 0);
      v_sb := coalesce((v_set ->> 'b')::integer, 0);
      if v_sa > v_sb then
        v_sets_a := v_sets_a + 1;
      elsif v_sb > v_sa then
        v_sets_b := v_sets_b + 1;
      end if;
    end loop;

    if not ((v_sets_a = 2 and v_sets_b <= 1) or (v_sets_b = 2 and v_sets_a <= 1)) then
      raise exception 'Best-of-3 requires a team to win 2 sets before finishing' using errcode = '22023';
    end if;

    v_winner := case when v_sets_a > v_sets_b then 'a' else 'b' end;
    perform private.score_tournament_match_core(
      v_club,
      p_tournament_id,
      p_match_id,
      v_winner,
      null,
      null,
      v_all_sets,
      v_m.court_id,
      false
    );
  end if;

  update public.club_tournament_matches
  set is_featured_on_tv = false,
      live_updated_at = clock_timestamp()
  where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

create or replace function public.staff_set_featured_live_match(
  p_tournament_id uuid,
  p_match_id uuid,
  p_featured boolean default true
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_scorer(p_tournament_id);
  v_featured boolean := coalesce(p_featured, true);
  v_m public.club_tournament_matches;
begin
  select * into v_m
  from public.club_tournament_matches m
  where m.id = p_match_id and m.tournament_id = p_tournament_id and m.club_id = v_club
  for update;
  if not found then
    raise exception 'Tournament match not found' using errcode = 'P0002';
  end if;

  if v_featured then
    if v_m.status <> 'playing' then
      raise exception 'Only a live match in progress can be featured on the TV board' using errcode = '22023';
    end if;

    update public.club_tournament_matches
    set is_featured_on_tv = false
    where club_id = v_club
      and id <> p_match_id
      and is_featured_on_tv = true;

    update public.club_tournament_matches
    set is_featured_on_tv = true,
        live_updated_at = clock_timestamp()
    where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;
  else
    update public.club_tournament_matches
    set is_featured_on_tv = false,
        live_updated_at = clock_timestamp()
    where id = p_match_id and tournament_id = p_tournament_id and club_id = v_club;
  end if;

  return public.get_club_tournament(p_tournament_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Public TV Multi-Court Live Scoreboard Grid RPC (strictly PII-free)
-- ---------------------------------------------------------------------------

create or replace function public.get_public_club_live_scoreboard(
  p_slug text,
  p_venue_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_club jsonb;
  v_live_matches jsonb := '[]'::jsonb;
  v_featured jsonb := null;
  v_up_next jsonb := '[]'::jsonb;
  v_recent_results jsonb := '[]'::jsonb;
begin
  select c.id, jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club_id, v_club
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';

  if v_club_id is null then
    return null;
  end if;

  with live_tournaments as (
    select
      t.id,
      t.title,
      t.division_label,
      t.event_id,
      ev.title as event_title,
      t.format,
      t.team_size,
      t.match_format,
      t.venue_id,
      greatest(
        coalesce((
          select max(m2.round_number) filter (where m2.stage in ('main', 'winners'))
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), (
          select max(m2.round_number)
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), 1),
        1
      )::integer as total_rounds
    from public.club_tournaments t
    left join public.club_tournament_events ev
      on ev.id = t.event_id and ev.club_id = t.club_id
    where t.club_id = v_club_id
      and t.status = 'live'
  )
  select coalesce((
    select jsonb_agg((jsonb_build_object(
      'id', m.id,
      'tournament_id', m.tournament_id,
      'tournament_title', lt.title,
      'division_label', lt.division_label,
      'event_id', lt.event_id,
      'event_title', lt.event_title,
      'format', lt.format,
      'team_size', lt.team_size,
      'match_format', lt.match_format,
      'round_label', private.tournament_match_label(
        lt.format,
        m.stage,
        m.pool_label,
        m.round_number,
        case
          when m.stage = 'losers' then coalesce((
            select max(lm.round_number)
            from public.club_tournament_matches lm
            where lm.tournament_id = m.tournament_id and lm.stage = 'losers' and lm.status <> 'voided'
          ), m.round_number)
          else lt.total_rounds
        end,
        m.match_order
      ),
      'stage', m.stage,
      'pool_label', m.pool_label,
      'court_id', m.court_id,
      'court_name', c.name,
      'venue_id', coalesce(c.venue_id, lt.venue_id),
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
      'completed_at', m.completed_at
    ) || private.live_match_fields_json(m)) order by
      m.is_featured_on_tv desc,
      lower(coalesce(c.name, 'zzzz')) asc,
      m.live_started_at asc nulls last,
      m.id asc
    )
    from public.club_tournament_matches m
    join live_tournaments lt on lt.id = m.tournament_id
    left join public.courts c on c.id = m.court_id and c.club_id = m.club_id
    left join public.club_tournament_teams ta on ta.id = m.team_a_id and ta.club_id = m.club_id
    left join public.club_tournament_teams tb on tb.id = m.team_b_id and tb.club_id = m.club_id
    where m.club_id = v_club_id
      and m.status = 'playing'
      and (p_venue_id is null or coalesce(c.venue_id, lt.venue_id) = p_venue_id)
  ), '[]'::jsonb)
  into v_live_matches;

  select elem into v_featured
  from jsonb_array_elements(v_live_matches) elem
  where coalesce((elem ->> 'is_featured_on_tv')::boolean, false)
  limit 1;

  with live_tournaments as (
    select
      t.id,
      t.title,
      t.division_label,
      t.event_id,
      ev.title as event_title,
      t.format,
      t.team_size,
      t.match_format,
      t.venue_id,
      greatest(
        coalesce((
          select max(m2.round_number) filter (where m2.stage in ('main', 'winners'))
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), (
          select max(m2.round_number)
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), 1),
        1
      )::integer as total_rounds
    from public.club_tournaments t
    left join public.club_tournament_events ev
      on ev.id = t.event_id and ev.club_id = t.club_id
    where t.club_id = v_club_id
      and t.status = 'live'
  )
  select coalesce((
    select jsonb_agg(sub.item order by sub.round_number asc, sub.match_order asc, sub.id asc)
    from (
      select
        m.round_number,
        m.match_order,
        m.id,
        (jsonb_build_object(
          'id', m.id,
          'tournament_id', m.tournament_id,
          'tournament_title', lt.title,
          'division_label', lt.division_label,
          'event_id', lt.event_id,
          'event_title', lt.event_title,
          'format', lt.format,
          'team_size', lt.team_size,
          'match_format', lt.match_format,
          'round_label', private.tournament_match_label(
            lt.format,
            m.stage,
            m.pool_label,
            m.round_number,
            case
              when m.stage = 'losers' then coalesce((
                select max(lm.round_number)
                from public.club_tournament_matches lm
                where lm.tournament_id = m.tournament_id and lm.stage = 'losers' and lm.status <> 'voided'
              ), m.round_number)
              else lt.total_rounds
            end,
            m.match_order
          ),
          'stage', m.stage,
          'pool_label', m.pool_label,
          'court_id', m.court_id,
          'court_name', c.name,
          'venue_id', coalesce(c.venue_id, lt.venue_id),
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
          'completed_at', m.completed_at
        ) || private.live_match_fields_json(m)) as item
      from public.club_tournament_matches m
      join live_tournaments lt on lt.id = m.tournament_id
      left join public.courts c on c.id = m.court_id and c.club_id = m.club_id
      left join public.club_tournament_teams ta on ta.id = m.team_a_id and ta.club_id = m.club_id
      left join public.club_tournament_teams tb on tb.id = m.team_b_id and tb.club_id = m.club_id
      where m.club_id = v_club_id
        and m.status = 'ready'
        and coalesce(array_length(m.team_a_entry_ids, 1), 0) = lt.team_size
        and coalesce(array_length(m.team_b_entry_ids, 1), 0) = lt.team_size
        and (p_venue_id is null or coalesce(c.venue_id, lt.venue_id) = p_venue_id)
      order by m.round_number asc, m.match_order asc, m.id asc
      limit 8
    ) sub
  ), '[]'::jsonb)
  into v_up_next;

  with live_tournaments as (
    select
      t.id,
      t.title,
      t.division_label,
      t.event_id,
      ev.title as event_title,
      t.format,
      t.team_size,
      t.match_format,
      t.venue_id,
      greatest(
        coalesce((
          select max(m2.round_number) filter (where m2.stage in ('main', 'winners'))
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), (
          select max(m2.round_number)
          from public.club_tournament_matches m2
          where m2.tournament_id = t.id and m2.club_id = v_club_id and m2.status <> 'voided'
        ), 1),
        1
      )::integer as total_rounds
    from public.club_tournaments t
    left join public.club_tournament_events ev
      on ev.id = t.event_id and ev.club_id = t.club_id
    where t.club_id = v_club_id
      and t.status in ('live', 'completed')
  )
  select coalesce((
    select jsonb_agg(sub.item order by sub.completed_at desc nulls last, sub.id desc)
    from (
      select
        m.completed_at,
        m.id,
        (jsonb_build_object(
          'id', m.id,
          'tournament_id', m.tournament_id,
          'tournament_title', lt.title,
          'division_label', lt.division_label,
          'event_id', lt.event_id,
          'event_title', lt.event_title,
          'format', lt.format,
          'team_size', lt.team_size,
          'match_format', lt.match_format,
          'round_label', private.tournament_match_label(
            lt.format,
            m.stage,
            m.pool_label,
            m.round_number,
            case
              when m.stage = 'losers' then coalesce((
                select max(lm.round_number)
                from public.club_tournament_matches lm
                where lm.tournament_id = m.tournament_id and lm.stage = 'losers' and lm.status <> 'voided'
              ), m.round_number)
              else lt.total_rounds
            end,
            m.match_order
          ),
          'stage', m.stage,
          'pool_label', m.pool_label,
          'court_id', m.court_id,
          'court_name', c.name,
          'venue_id', coalesce(c.venue_id, lt.venue_id),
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
          'completed_at', m.completed_at
        ) || private.live_match_fields_json(m)) as item
      from public.club_tournament_matches m
      join live_tournaments lt on lt.id = m.tournament_id
      left join public.courts c on c.id = m.court_id and c.club_id = m.club_id
      left join public.club_tournament_teams ta on ta.id = m.team_a_id and ta.club_id = m.club_id
      left join public.club_tournament_teams tb on tb.id = m.team_b_id and tb.club_id = m.club_id
      where m.club_id = v_club_id
        and m.status = 'completed'
        and (p_venue_id is null or coalesce(c.venue_id, lt.venue_id) = p_venue_id)
      order by m.completed_at desc nulls last, m.id desc
      limit 6
    ) sub
  ), '[]'::jsonb)
  into v_recent_results;

  return jsonb_build_object(
    'club', v_club,
    'updated_at', clock_timestamp(),
    'featured_match', v_featured,
    'live_matches', v_live_matches,
    'up_next', v_up_next,
    'recent_results', v_recent_results
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Ownership, search_path lock, and explicit privileges
-- ---------------------------------------------------------------------------

alter function private.live_match_fields_json(public.club_tournament_matches) owner to postgres;
alter function private.tournament_detail_payload(uuid, uuid, uuid, boolean) owner to postgres;
alter function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) owner to postgres;
alter function public.staff_void_tournament_match(uuid, uuid, text) owner to postgres;
alter function public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid) owner to postgres;
alter function public.staff_record_live_point(uuid, uuid, text) owner to postgres;
alter function public.staff_undo_live_point(uuid, uuid) owner to postgres;
alter function public.staff_reset_live_match(uuid, uuid) owner to postgres;
alter function public.staff_finalize_live_match(uuid, uuid) owner to postgres;
alter function public.staff_set_featured_live_match(uuid, uuid, boolean) owner to postgres;
alter function public.get_public_club_live_scoreboard(text, uuid) owner to postgres;

revoke all on function private.live_match_fields_json(public.club_tournament_matches) from public, anon, authenticated, service_role;
revoke all on function private.tournament_detail_payload(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) from public, anon, service_role;
grant execute on function public.staff_score_tournament_match_v2(uuid, uuid, text, integer, integer, jsonb, uuid, boolean) to authenticated;

revoke all on function public.staff_void_tournament_match(uuid, uuid, text) from public, anon, service_role;
grant execute on function public.staff_void_tournament_match(uuid, uuid, text) to authenticated;

revoke all on function public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid) from public, anon, service_role;
grant execute on function public.staff_start_live_match(uuid, uuid, text, smallint, boolean, text, uuid) to authenticated;

revoke all on function public.staff_record_live_point(uuid, uuid, text) from public, anon, service_role;
grant execute on function public.staff_record_live_point(uuid, uuid, text) to authenticated;

revoke all on function public.staff_undo_live_point(uuid, uuid) from public, anon, service_role;
grant execute on function public.staff_undo_live_point(uuid, uuid) to authenticated;

revoke all on function public.staff_reset_live_match(uuid, uuid) from public, anon, service_role;
grant execute on function public.staff_reset_live_match(uuid, uuid) to authenticated;

revoke all on function public.staff_finalize_live_match(uuid, uuid) from public, anon, service_role;
grant execute on function public.staff_finalize_live_match(uuid, uuid) to authenticated;

revoke all on function public.staff_set_featured_live_match(uuid, uuid, boolean) from public, anon, service_role;
grant execute on function public.staff_set_featured_live_match(uuid, uuid, boolean) to authenticated;

revoke all on function public.get_public_club_live_scoreboard(text, uuid) from public, service_role;
grant execute on function public.get_public_club_live_scoreboard(text, uuid) to anon, authenticated;
