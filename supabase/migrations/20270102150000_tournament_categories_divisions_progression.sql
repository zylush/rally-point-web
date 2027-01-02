-- Nested tournament categories -> divisions -> brackets, guarded structure edits,
-- explicit audited bracket resets, and deterministic idempotent stage progression.
--
-- Hierarchy:
--   club_tournament_events -> club_tournament_categories -> club_tournaments (divisions/brackets)
--
-- Backwards compatibility & security:
--   * Existing single-level events are backfilled into a default 'General' category
--     with zero data loss; standalone tournaments (event_id is null) remain unchanged.
--   * All existing RPC signatures (admin_create_tournament_event, admin_add_event_division,
--     admin_advance_pools_to_knockout, public/club list & get RPCs) are preserved.
--   * All new tables enforce restrictive deny-all RLS and revoked direct privileges;
--     every foreign key has a covering non-partial index; every function is
--     SECURITY DEFINER with search_path = '' and owned by postgres.

do $$
begin
  if to_regclass('public.club_tournament_events') is null
     or to_regclass('public.club_tournaments') is null
     or to_regprocedure('private.tournament_summary_json(uuid)') is null
     or to_regprocedure('private.event_summary_json(uuid)') is null
     or to_regprocedure('private.event_detail_payload(uuid, uuid, boolean)') is null
     or to_regprocedure('private.published_event_counts(uuid)') is null then
    raise exception 'Apply prior tournament event migrations before 20270102150000_tournament_categories_divisions_progression.sql.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Tables, columns, constraints, covering FK indexes, and backfill
-- ---------------------------------------------------------------------------

create table public.club_tournament_categories (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  event_id uuid not null,
  name text not null constraint club_tournament_categories_name_check
    check (char_length(name) between 1 and 80 and name = btrim(name)),
  description text constraint club_tournament_categories_description_check
    check (description is null or (char_length(description) between 1 and 200 and description = btrim(description))),
  sort_order integer not null default 1 constraint club_tournament_categories_sort_order_check
    check (sort_order >= 1),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (club_id, id),
  unique (club_id, event_id, id),
  constraint club_tournament_categories_event_fk
    foreign key (club_id, event_id) references public.club_tournament_events (club_id, id) on delete cascade
);

create index club_tournament_categories_club_event
  on public.club_tournament_categories (club_id, event_id);
create index club_tournament_categories_created_by
  on public.club_tournament_categories (created_by);
create unique index club_tournament_categories_event_name_unique
  on public.club_tournament_categories (club_id, event_id, lower(name));

alter table public.club_tournament_categories enable row level security;
revoke all on table public.club_tournament_categories from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.club_tournament_categories
  as restrictive for all to anon, authenticated using (false) with check (false);

create table public.club_tournament_audit_events (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  event_id uuid,
  tournament_id uuid,
  action text not null constraint club_tournament_audit_events_action_check
    check (action in (
      'bracket_reset',
      'structure_updated',
      'category_created',
      'category_updated',
      'category_deleted',
      'division_deleted',
      'stage_advanced'
    )),
  reason text constraint club_tournament_audit_events_reason_check
    check (reason is null or (char_length(reason) between 1 and 300 and reason = btrim(reason))),
  actor_user_id uuid references auth.users (id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint club_tournament_audit_events_event_fk
    foreign key (club_id, event_id) references public.club_tournament_events (club_id, id) on delete cascade,
  constraint club_tournament_audit_events_tournament_fk
    foreign key (club_id, tournament_id) references public.club_tournaments (club_id, id) on delete cascade
);

create index club_tournament_audit_events_club_created
  on public.club_tournament_audit_events (club_id, created_at desc);
create index club_tournament_audit_events_club_event
  on public.club_tournament_audit_events (club_id, event_id);
create index club_tournament_audit_events_club_tournament
  on public.club_tournament_audit_events (club_id, tournament_id);
create index club_tournament_audit_events_actor
  on public.club_tournament_audit_events (actor_user_id);

alter table public.club_tournament_audit_events enable row level security;
revoke all on table public.club_tournament_audit_events from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.club_tournament_audit_events
  as restrictive for all to anon, authenticated using (false) with check (false);

alter table public.club_tournaments
  add column category_id uuid,
  add constraint club_tournaments_category_requires_event
    check (event_id is not null or category_id is null),
  add constraint club_tournaments_category_fk
    foreign key (club_id, event_id, category_id)
    references public.club_tournament_categories (club_id, event_id, id)
    on delete restrict;

create index club_tournaments_club_event_category
  on public.club_tournaments (club_id, event_id, category_id);

-- Backfill: every existing tournament event gets a default 'General' category,
-- and every existing division in that event is linked to it without losing data.
insert into public.club_tournament_categories (
  club_id, event_id, name, sort_order, created_by, created_at, updated_at
)
select
  e.club_id,
  e.id,
  'General',
  1,
  e.created_by,
  e.created_at,
  now()
from public.club_tournament_events e
where not exists (
  select 1
  from public.club_tournament_categories cat
  where cat.club_id = e.club_id and cat.event_id = e.id
)
on conflict (club_id, event_id, lower(name)) do nothing;

update public.club_tournaments t
set category_id = (
  select cat.id
  from public.club_tournament_categories cat
  where cat.club_id = t.club_id and cat.event_id = t.event_id
  order by cat.sort_order asc, cat.created_at asc, cat.id asc
  limit 1
)
where t.event_id is not null
  and t.category_id is null;

-- ---------------------------------------------------------------------------
-- 2. Private helpers for guardrails, audit logging, and category payloads
-- ---------------------------------------------------------------------------

create or replace function private.tournament_has_match_results(
  p_club_id uuid,
  p_tournament_id uuid
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.club_tournament_matches m
    where m.club_id = p_club_id
      and m.tournament_id = p_tournament_id
      and m.status in ('playing', 'completed')
  );
$$;

create or replace function private.record_tournament_audit(
  p_club_id uuid,
  p_event_id uuid,
  p_tournament_id uuid,
  p_action text,
  p_reason text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.club_tournament_audit_events (
    club_id, event_id, tournament_id, action, reason, actor_user_id, metadata
  )
  values (
    p_club_id,
    p_event_id,
    p_tournament_id,
    p_action,
    nullif(private.tidy_name(p_reason), ''),
    auth.uid(),
    coalesce(p_metadata, '{}'::jsonb)
  );
  perform private.tournament_platform_audit(
    'tournament.' || p_action,
    p_club_id,
    jsonb_strip_nulls(jsonb_build_object(
      'event_id', p_event_id,
      'tournament_id', p_tournament_id,
      'reason', nullif(private.tidy_name(p_reason), '')
    )) || coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

create or replace function private.ensure_event_category(
  p_club_id uuid,
  p_event_id uuid,
  p_name text default null,
  p_description text default null,
  p_sort_order integer default null
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_name text := coalesce(nullif(private.tidy_name(p_name), ''), 'General');
  v_desc text := nullif(private.tidy_name(p_description), '');
  v_cat_id uuid;
  v_next_order integer;
begin
  if char_length(v_name) > 80 then
    raise exception 'Category name must be 1 to 80 characters' using errcode = '22023';
  end if;
  if v_desc is not null and char_length(v_desc) > 200 then
    raise exception 'Category description is limited to 200 characters' using errcode = '22023';
  end if;

  select cat.id
  into v_cat_id
  from public.club_tournament_categories cat
  where cat.club_id = p_club_id
    and cat.event_id = p_event_id
    and lower(cat.name) = lower(v_name)
  limit 1;

  if v_cat_id is not null then
    return v_cat_id;
  end if;

  if p_sort_order is not null and p_sort_order >= 1 then
    v_next_order := p_sort_order;
  else
    select coalesce(max(cat.sort_order), 0) + 1
    into v_next_order
    from public.club_tournament_categories cat
    where cat.club_id = p_club_id and cat.event_id = p_event_id;
  end if;

  insert into public.club_tournament_categories (
    club_id, event_id, name, description, sort_order, created_by
  )
  values (
    p_club_id, p_event_id, v_name, v_desc, v_next_order, auth.uid()
  )
  returning id into v_cat_id;

  return v_cat_id;
end;
$$;

create or replace function private.tournament_summary_json(p_tournament_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'club_id', t.club_id,
    'event_id', t.event_id,
    'category_id', t.category_id,
    'category_name', cat.name,
    'category_order', cat.sort_order,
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
    'is_published', t.is_published,
    'eligibility', t.eligibility,
    'platform_fee_php', t.platform_fee_php,
    'waitlist_offer_minutes', t.waitlist_offer_minutes,
    'registration_open', t.registration_open,
    'registration_opens_at', t.registration_opens_at,
    'registration_closes_at', t.registration_closes_at,
    'max_entries', t.max_entries,
    'entry_fee_php', t.entry_fee_php,
    'fee_mode', t.fee_mode,
    'waitlist_enabled', t.waitlist_enabled,
    'allow_free_agents', t.allow_free_agents,
    'confirmed_slots', private.tournament_confirmed_slot_count(t),
    'occupied_slots', private.tournament_occupied_slot_count(t),
    'spots_left', case
      when t.max_entries is null then null
      else greatest(t.max_entries - private.tournament_occupied_slot_count(t), 0)
    end,
    'waitlist_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status = 'waitlisted'
    ),
    'pending_payment_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status in ('pending_payment', 'awaiting_confirmation', 'offered')
    ),
    'free_agent_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.is_free_agent and r.status = 'pending_partner'
    ),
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
    )
  ) || jsonb_build_object(
    'has_match_results', private.tournament_has_match_results(t.club_id, t.id),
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
  left join public.club_tournament_categories cat
    on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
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
    'category_count', (
      select count(*)::integer from public.club_tournament_categories cat
      where cat.club_id = e.club_id and cat.event_id = e.id
    ),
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

create or replace function private.published_event_counts(p_event_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'category_count', (
      select count(distinct t.category_id)::integer from public.club_tournaments t
      where t.event_id = p_event_id and t.status <> 'cancelled' and t.is_published and t.category_id is not null
    ),
    'division_count', (
      select count(*)::integer from public.club_tournaments t
      where t.event_id = p_event_id and t.status <> 'cancelled' and t.is_published
    ),
    'total_players', (
      select count(*)::integer
      from public.club_tournament_entries en
      join public.club_tournaments t on t.id = en.tournament_id and t.club_id = en.club_id
      where t.event_id = p_event_id and t.status <> 'cancelled' and t.is_published
    )
  );
$$;

create or replace function private.event_categories_json(
  p_club_id uuid,
  p_event_id uuid,
  p_include_cancelled boolean default false,
  p_published_only boolean default false
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', cat.id,
        'club_id', cat.club_id,
        'event_id', cat.event_id,
        'name', cat.name,
        'description', cat.description,
        'sort_order', cat.sort_order,
        'created_at', cat.created_at,
        'updated_at', cat.updated_at,
        'division_count', (
          select count(*)::integer
          from public.club_tournaments t
          where t.club_id = cat.club_id
            and t.event_id = cat.event_id
            and t.category_id = cat.id
            and (p_include_cancelled or t.status <> 'cancelled')
            and (not p_published_only or t.is_published)
        ),
        'total_players', (
          select count(*)::integer
          from public.club_tournament_entries en
          join public.club_tournaments t on t.id = en.tournament_id and t.club_id = en.club_id
          where t.club_id = cat.club_id
            and t.event_id = cat.event_id
            and t.category_id = cat.id
            and (p_include_cancelled or t.status <> 'cancelled')
            and (not p_published_only or t.is_published)
        ),
        'divisions', coalesce((
          select jsonb_agg(
            private.tournament_summary_json(t.id)
            order by t.division_order asc, t.created_at asc, t.id asc
          )
          from public.club_tournaments t
          where t.club_id = cat.club_id
            and t.event_id = cat.event_id
            and t.category_id = cat.id
            and (p_include_cancelled or t.status <> 'cancelled')
            and (not p_published_only or t.is_published)
        ), '[]'::jsonb)
      )
      order by cat.sort_order asc, cat.created_at asc, cat.id asc
    )
    from public.club_tournament_categories cat
    where cat.club_id = p_club_id
      and cat.event_id = p_event_id
      and (
        not p_published_only
        or exists (
          select 1
          from public.club_tournaments t
          where t.club_id = cat.club_id
            and t.event_id = cat.event_id
            and t.category_id = cat.id
            and t.status <> 'cancelled'
            and t.is_published
        )
      )
  ), '[]'::jsonb);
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
  v_categories jsonb;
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
  v_categories := private.event_categories_json(p_club_id, p_event_id, p_include_cancelled, false);

  select coalesce((
    select jsonb_agg(
      private.tournament_summary_json(t.id)
      order by coalesce(cat.sort_order, 9999) asc, t.division_order asc, t.created_at asc, t.id asc
    )
    from public.club_tournaments t
    left join public.club_tournament_categories cat
      on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
    where t.club_id = p_club_id
      and t.event_id = p_event_id
      and (p_include_cancelled or t.status <> 'cancelled')
  ), '[]'::jsonb)
  into v_divisions;

  return jsonb_build_object(
    'club', v_club,
    'event', v_event,
    'categories', v_categories,
    'divisions', v_divisions
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Public & club read RPCs updated to include nested categories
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
        || private.published_event_counts(ev.id)
        || jsonb_build_object(
          'club', jsonb_build_object('slug', ev.slug, 'name', ev.club_name, 'city', ev.city),
          'categories', private.event_categories_json(ev.club_id, ev.id, false, true),
          'divisions', coalesce((
            select jsonb_agg(
              private.tournament_summary_json(t.id)
              order by coalesce(cat.sort_order, 9999) asc, t.division_order asc, t.created_at asc
            )
            from public.club_tournaments t
            left join public.club_tournament_categories cat
              on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
            where t.club_id = ev.club_id and t.event_id = ev.id and t.status <> 'cancelled' and t.is_published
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
        and exists (
          select 1 from public.club_tournaments t
          where t.club_id = e.club_id and t.event_id = e.id and t.status <> 'cancelled' and t.is_published
        )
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
        || private.published_event_counts(ev.id)
        || jsonb_build_object(
          'categories', private.event_categories_json(v_club_id, ev.id, false, true),
          'divisions', coalesce((
            select jsonb_agg(
              private.tournament_summary_json(t.id)
              order by coalesce(cat.sort_order, 9999) asc, t.division_order asc, t.created_at asc
            )
            from public.club_tournaments t
            left join public.club_tournament_categories cat
              on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
            where t.club_id = v_club_id and t.event_id = ev.id and t.status <> 'cancelled' and t.is_published
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.scheduled_at, e.created_at,
             case e.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournament_events e
      where e.club_id = v_club_id
        and e.status in ('live', 'setup', 'completed')
        and exists (
          select 1 from public.club_tournaments t
          where t.club_id = v_club_id and t.event_id = e.id and t.status <> 'cancelled' and t.is_published
        )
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
  v_published_divisions jsonb;
  v_published_categories jsonb;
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

  select coalesce(jsonb_agg(d.elem order by d.ord), '[]'::jsonb)
  into v_published_divisions
  from jsonb_array_elements(coalesce(v_payload -> 'divisions', '[]'::jsonb)) with ordinality as d(elem, ord)
  where coalesce((d.elem ->> 'is_published')::boolean, true) = true;

  if jsonb_array_length(v_published_divisions) = 0 then
    return null;
  end if;

  v_published_categories := private.event_categories_json(v_club_id, p_event_id, false, true);

  return v_payload || jsonb_build_object(
    'event', (v_payload -> 'event') || private.published_event_counts(p_event_id),
    'categories', v_published_categories,
    'divisions', v_published_divisions,
    'can_manage', false
  );
end;
$$;

create or replace function public.list_club_tournament_events(
  p_limit integer default 50
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_is_admin boolean;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  select club_id, is_admin_view into v_club, v_is_admin from private.require_tournament_viewer();

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || jsonb_build_object(
          'categories', private.event_categories_json(v_club, ev.id, v_is_admin, false),
          'divisions', coalesce((
            select jsonb_agg(
              private.tournament_summary_json(t.id)
              order by coalesce(cat.sort_order, 9999) asc, t.division_order asc, t.created_at asc
            )
            from public.club_tournaments t
            left join public.club_tournament_categories cat
              on cat.club_id = t.club_id and cat.event_id = t.event_id and cat.id = t.category_id
            where t.club_id = v_club and t.event_id = ev.id
              and (v_is_admin or t.status <> 'cancelled')
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.scheduled_at, e.created_at,
             case e.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end as status_order
      from public.club_tournament_events e
      where e.club_id = v_club
        and (v_is_admin or e.status <> 'cancelled')
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Event creation, category CRUD, division CRUD (guarded), reset, progression
-- ---------------------------------------------------------------------------

-- Preserves exact 5-param signature; supports optional category_name/category_description/category_order on each division.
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
  v_club uuid := private.require_tournament_admin();
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_event_id uuid;
  v_div jsonb;
  v_ord integer := 0;
  v_cat_id uuid;
  v_cat_name text;
  v_cat_desc text;
  v_cat_order integer;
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
  v_reg_open boolean;
  v_reg_opens_at timestamptz;
  v_reg_closes_at timestamptz;
  v_max_entries integer;
  v_entry_fee numeric(10, 2);
  v_fee_mode text;
  v_waitlist_enabled boolean;
  v_allow_free_agents boolean;
  v_is_published boolean;
  v_eligibility text;
  v_platform_fee numeric(10, 2);
  v_offer_mins integer;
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
     or jsonb_array_length(coalesce(p_divisions, '[]'::jsonb)) > 30 then
    raise exception 'Add between 1 and 30 divisions to create an event' using errcode = '22023';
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
    v_cat_name := nullif(private.tidy_name(coalesce(v_div ->> 'category_name', v_div ->> 'category_label')), '');
    v_cat_desc := nullif(private.tidy_name(v_div ->> 'category_description'), '');
    v_cat_order := (v_div ->> 'category_order')::integer;
    v_cat_id := private.ensure_event_category(v_club, v_event_id, v_cat_name, v_cat_desc, v_cat_order);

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

    if v_div_pools is not null and (v_div_pools < 2 or v_div_pools > 8) then
      raise exception 'Pool count must be between 2 and 8' using errcode = '22023';
    end if;
    if v_div_quals is not null and (v_div_quals < 1 or v_div_quals > 4) then
      raise exception 'Qualifiers per pool must be between 1 and 4' using errcode = '22023';
    end if;
    if v_div_swiss is not null and (v_div_swiss < 1 or v_div_swiss > 10) then
      raise exception 'Swiss rounds must be between 1 and 10' using errcode = '22023';
    end if;
    if v_div_kotc is not null and (v_div_kotc < 1 or v_div_kotc > 20) then
      raise exception 'Win streak cap must be between 1 and 20' using errcode = '22023';
    end if;

    v_reg_open := coalesce((v_div ->> 'registration_open')::boolean, false);
    v_reg_opens_at := (v_div ->> 'registration_opens_at')::timestamptz;
    v_reg_closes_at := (v_div ->> 'registration_closes_at')::timestamptz;
    v_max_entries := (v_div ->> 'max_entries')::integer;
    v_fee_mode := lower(btrim(coalesce(v_div ->> 'fee_mode', 'free')));
    v_entry_fee := coalesce((v_div ->> 'entry_fee_php')::numeric(10, 2), 0);
    if v_fee_mode not in ('free', 'per_player', 'per_team') then
      raise exception 'Choose Free, Per player, or Per team entry fee' using errcode = '22023';
    end if;
    if v_fee_mode = 'free' then
      v_entry_fee := 0;
    elsif v_entry_fee <= 0 or v_entry_fee > 100000 then
      raise exception 'Entry fee must be between 1 and 100,000 PHP' using errcode = '22023';
    end if;
    if v_max_entries is not null and (v_max_entries < 2 or v_max_entries > 64) then
      raise exception 'Division cap must be between 2 and 64' using errcode = '22023';
    end if;
    v_waitlist_enabled := coalesce((v_div ->> 'waitlist_enabled')::boolean, true);
    v_allow_free_agents := coalesce((v_div ->> 'allow_free_agents')::boolean, true);
    v_is_published := coalesce((v_div ->> 'is_published')::boolean, true);
    v_eligibility := lower(btrim(coalesce(v_div ->> 'eligibility', 'everyone')));
    if v_eligibility not in ('everyone', 'members_only') then
      raise exception 'Choose who may join: everyone or members only' using errcode = '22023';
    end if;
    v_platform_fee := coalesce((v_div ->> 'platform_fee_php')::numeric(10, 2), 0);
    if v_platform_fee < 0 or v_platform_fee > 10000 then
      raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
    end if;
    v_offer_mins := coalesce((v_div ->> 'waitlist_offer_minutes')::integer, 120);
    if v_offer_mins < 15 or v_offer_mins > 1440 then
      raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
    end if;

    insert into public.club_tournaments (
      club_id, event_id, category_id, division_label, division_order, venue_id,
      title, format, team_size, team_mode, match_format,
      pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
      registration_open, registration_opens_at, registration_closes_at,
      max_entries, entry_fee_php, fee_mode, waitlist_enabled, allow_free_agents,
      is_published, eligibility, platform_fee_php, waitlist_offer_minutes,
      counts_for_leaderboard, scheduled_at, notes, created_by
    )
    values (
      v_club, v_event_id, v_cat_id, v_div_label, v_ord, p_venue_id,
      left(
        case
          when v_cat_name is not null and lower(v_cat_name) <> 'general'
            then v_title || ' — ' || v_cat_name || ' · ' || v_div_label
          else v_title || ' — ' || v_div_label
        end,
        120
      ),
      v_div_format, v_div_team_size::smallint, v_div_team_mode, v_div_match_format,
      v_div_pools::smallint, v_div_quals::smallint, v_div_third, v_div_swiss::smallint, v_div_kotc::smallint,
      v_reg_open, v_reg_opens_at, v_reg_closes_at,
      v_max_entries, v_entry_fee, v_fee_mode, v_waitlist_enabled, v_allow_free_agents,
      v_is_published, v_eligibility, v_platform_fee, v_offer_mins,
      v_div_counts, p_scheduled_at, coalesce(v_div_notes, v_notes), auth.uid()
    );
  end loop;

  perform private.tournament_platform_audit(
    'tournament.event_create',
    v_club,
    jsonb_build_object('event_id', v_event_id, 'title', v_title, 'divisions', v_ord)
  );

  return public.get_club_tournament_event(v_event_id);
end;
$$;

-- Preserves exact 13-param signature; assigns to the event's first/default category.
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
  v_club uuid := private.require_tournament_admin();
  v_cat_id uuid;
begin
  select cat.id
  into v_cat_id
  from public.club_tournament_categories cat
  where cat.club_id = v_club and cat.event_id = p_event_id
  order by cat.sort_order asc, cat.created_at asc, cat.id asc
  limit 1;

  if v_cat_id is null then
    v_cat_id := private.ensure_event_category(v_club, p_event_id, 'General', null, 1);
  end if;

  return public.admin_add_category_division(
    p_event_id,
    v_cat_id,
    p_division_label,
    p_format,
    p_team_size,
    p_team_mode,
    p_match_format,
    p_counts_for_leaderboard,
    p_pool_count,
    p_qualifiers_per_pool,
    p_has_third_place,
    p_swiss_rounds,
    p_kotc_win_streak_cap,
    p_notes,
    true
  );
end;
$$;

create or replace function public.admin_add_category_division(
  p_event_id uuid,
  p_category_id uuid,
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
  p_notes text default null,
  p_is_published boolean default true
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_e public.club_tournament_events;
  v_cat public.club_tournament_categories;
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

  select * into v_cat
  from public.club_tournament_categories cat
  where cat.id = p_category_id
    and cat.event_id = p_event_id
    and cat.club_id = v_club;

  if not found then
    raise exception 'Tournament category not found in this event' using errcode = 'P0002';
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
  if p_pool_count is not null and (p_pool_count < 2 or p_pool_count > 8) then
    raise exception 'Pool count must be between 2 and 8' using errcode = '22023';
  end if;
  if p_qualifiers_per_pool is not null and (p_qualifiers_per_pool < 1 or p_qualifiers_per_pool > 4) then
    raise exception 'Qualifiers per pool must be between 1 and 4' using errcode = '22023';
  end if;
  if p_swiss_rounds is not null and (p_swiss_rounds < 1 or p_swiss_rounds > 10) then
    raise exception 'Swiss rounds must be between 1 and 10' using errcode = '22023';
  end if;
  if p_kotc_win_streak_cap is not null and (p_kotc_win_streak_cap < 1 or p_kotc_win_streak_cap > 20) then
    raise exception 'Win streak cap must be between 1 and 20' using errcode = '22023';
  end if;

  select coalesce(max(t.division_order), 0) + 1
  into v_next_order
  from public.club_tournaments t
  where t.club_id = v_club and t.event_id = p_event_id and t.category_id = p_category_id;

  insert into public.club_tournaments (
    club_id, event_id, category_id, division_label, division_order, venue_id,
    title, format, team_size, team_mode, match_format,
    pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
    is_published, counts_for_leaderboard, scheduled_at, notes, created_by
  )
  values (
    v_club, p_event_id, p_category_id, v_label, v_next_order, v_e.venue_id,
    left(
      case
        when lower(v_cat.name) <> 'general' then v_e.title || ' — ' || v_cat.name || ' · ' || v_label
        else v_e.title || ' — ' || v_label
      end,
      120
    ),
    v_format, p_team_size::smallint, v_team_mode, v_match_format,
    p_pool_count::smallint, p_qualifiers_per_pool::smallint, coalesce(p_has_third_place, false),
    p_swiss_rounds::smallint, p_kotc_win_streak_cap::smallint,
    coalesce(p_is_published, true), coalesce(p_counts_for_leaderboard, true),
    v_e.scheduled_at, coalesce(v_notes, v_e.notes), auth.uid()
  )
  returning id into v_tid;

  perform private.refresh_event_status(v_club, p_event_id);
  perform private.tournament_platform_audit(
    'tournament.division_add',
    v_club,
    jsonb_build_object('event_id', p_event_id, 'category_id', p_category_id, 'tournament_id', v_tid, 'label', v_label)
  );
  return public.get_club_tournament(v_tid);
end;
$$;

create or replace function public.admin_create_event_category(
  p_event_id uuid,
  p_name text,
  p_description text default null,
  p_sort_order integer default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_e public.club_tournament_events;
  v_name text := private.tidy_name(p_name);
  v_desc text := nullif(private.tidy_name(p_description), '');
  v_next_order integer;
  v_cat_id uuid;
begin
  select * into v_e
  from public.club_tournament_events e
  where e.id = p_event_id and e.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;
  if v_e.status = 'cancelled' then
    raise exception 'Cannot add categories to a cancelled event' using errcode = '22023';
  end if;
  if v_name = '' or char_length(v_name) > 80 then
    raise exception 'Category name must be 1 to 80 characters' using errcode = '22023';
  end if;
  if v_desc is not null and char_length(v_desc) > 200 then
    raise exception 'Category description is limited to 200 characters' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_categories cat
    where cat.club_id = v_club and cat.event_id = p_event_id and lower(cat.name) = lower(v_name)
  ) then
    raise exception 'A category with that name already exists in this event' using errcode = '23505';
  end if;

  if p_sort_order is not null and p_sort_order >= 1 then
    v_next_order := p_sort_order;
  else
    select coalesce(max(cat.sort_order), 0) + 1
    into v_next_order
    from public.club_tournament_categories cat
    where cat.club_id = v_club and cat.event_id = p_event_id;
  end if;

  insert into public.club_tournament_categories (
    club_id, event_id, name, description, sort_order, created_by
  )
  values (
    v_club, p_event_id, v_name, v_desc, v_next_order, auth.uid()
  )
  returning id into v_cat_id;

  perform private.record_tournament_audit(
    v_club, p_event_id, null, 'category_created', null,
    jsonb_build_object('category_id', v_cat_id, 'name', v_name, 'sort_order', v_next_order)
  );

  return public.get_club_tournament_event(p_event_id);
end;
$$;

create or replace function public.admin_update_event_category(
  p_category_id uuid,
  p_name text default null,
  p_description text default null,
  p_sort_order integer default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_cat public.club_tournament_categories;
  v_name text;
  v_desc text;
  v_order integer;
begin
  select * into v_cat
  from public.club_tournament_categories cat
  where cat.id = p_category_id and cat.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament category not found' using errcode = 'P0002';
  end if;

  v_name := case when p_name is null then v_cat.name else private.tidy_name(p_name) end;
  if v_name = '' or char_length(v_name) > 80 then
    raise exception 'Category name must be 1 to 80 characters' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_categories other
    where other.club_id = v_club
      and other.event_id = v_cat.event_id
      and other.id <> v_cat.id
      and lower(other.name) = lower(v_name)
  ) then
    raise exception 'A category with that name already exists in this event' using errcode = '23505';
  end if;

  v_desc := case when p_description is null then v_cat.description else nullif(private.tidy_name(p_description), '') end;
  if v_desc is not null and char_length(v_desc) > 200 then
    raise exception 'Category description is limited to 200 characters' using errcode = '22023';
  end if;

  v_order := coalesce(p_sort_order, v_cat.sort_order);
  if v_order < 1 then
    raise exception 'Category sort order must be at least 1' using errcode = '22023';
  end if;

  update public.club_tournament_categories
  set name = v_name,
      description = v_desc,
      sort_order = v_order,
      updated_at = now()
  where id = v_cat.id and club_id = v_club;

  perform private.record_tournament_audit(
    v_club, v_cat.event_id, null, 'category_updated', null,
    jsonb_build_object('category_id', v_cat.id, 'name', v_name, 'sort_order', v_order)
  );

  return public.get_club_tournament_event(v_cat.event_id);
end;
$$;

create or replace function public.admin_delete_event_category(
  p_category_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_cat public.club_tournament_categories;
  v_div_count integer;
begin
  select * into v_cat
  from public.club_tournament_categories cat
  where cat.id = p_category_id and cat.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament category not found' using errcode = 'P0002';
  end if;

  select count(*)::integer
  into v_div_count
  from public.club_tournaments t
  where t.club_id = v_club
    and t.event_id = v_cat.event_id
    and t.category_id = v_cat.id
    and t.status <> 'cancelled';

  if v_div_count > 0 then
    raise exception 'Move or remove all divisions in this category before deleting it' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.club_tournaments t
    where t.club_id = v_club and t.event_id = v_cat.event_id and t.category_id = v_cat.id
  ) then
    raise exception 'Cannot delete a category that still has archived divisions' using errcode = '22023';
  end if;

  perform private.record_tournament_audit(
    v_club, v_cat.event_id, null, 'category_deleted', null,
    jsonb_build_object('category_id', v_cat.id, 'name', v_cat.name)
  );

  delete from public.club_tournament_categories
  where id = v_cat.id and club_id = v_club;

  return public.get_club_tournament_event(v_cat.event_id);
end;
$$;

create or replace function public.admin_update_event_division(
  p_tournament_id uuid,
  p_category_id uuid default null,
  p_division_label text default null,
  p_format text default null,
  p_team_size integer default null,
  p_team_mode text default null,
  p_match_format text default null,
  p_pool_count integer default null,
  p_qualifiers_per_pool integer default null,
  p_has_third_place boolean default null,
  p_swiss_rounds integer default null,
  p_kotc_win_streak_cap integer default null,
  p_division_order integer default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_t public.club_tournaments;
  v_e public.club_tournament_events;
  v_cat public.club_tournament_categories;
  v_next_cat_id uuid;
  v_next_label text;
  v_next_format text;
  v_next_team_size integer;
  v_next_team_mode text;
  v_next_match_format text;
  v_next_pools integer;
  v_next_quals integer;
  v_next_third boolean;
  v_next_swiss integer;
  v_next_kotc integer;
  v_next_order integer;
  v_structure_changed boolean := false;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament division not found' using errcode = 'P0002';
  end if;
  if v_t.status = 'cancelled' then
    raise exception 'Cannot edit a cancelled division' using errcode = '22023';
  end if;

  v_next_cat_id := coalesce(p_category_id, v_t.category_id);
  if p_category_id is not null then
    if v_t.event_id is null then
      raise exception 'Standalone tournaments cannot be assigned to an event category' using errcode = '22023';
    end if;
    select * into v_cat
    from public.club_tournament_categories cat
    where cat.id = p_category_id and cat.event_id = v_t.event_id and cat.club_id = v_club;
    if not found then
      raise exception 'Target category not found in this event' using errcode = 'P0002';
    end if;
  elsif v_next_cat_id is not null then
    select * into v_cat
    from public.club_tournament_categories cat
    where cat.id = v_next_cat_id and cat.club_id = v_club;
  end if;

  v_next_label := case when p_division_label is null then v_t.division_label else private.tidy_name(p_division_label) end;
  if p_division_label is not null and (v_next_label = '' or char_length(v_next_label) > 80) then
    raise exception 'Division name must be 1 to 80 characters' using errcode = '22023';
  end if;

  v_next_format := case when p_format is null then v_t.format else lower(btrim(p_format)) end;
  if v_next_format not in (
    'single_elimination', 'double_elimination', 'round_robin',
    'pools_knockout', 'swiss', 'random_queue', 'king_of_the_court'
  ) then
    raise exception 'Choose a valid tournament format' using errcode = '22023';
  end if;

  v_next_team_size := coalesce(p_team_size, v_t.team_size::integer);
  if v_next_team_size not in (1, 2) then
    raise exception 'Choose singles or doubles' using errcode = '22023';
  end if;

  v_next_team_mode := case when p_team_mode is null then v_t.team_mode else lower(btrim(p_team_mode)) end;
  if v_next_team_mode not in ('fixed', 'random_pairs') then
    raise exception 'Choose fixed teams or random pairs' using errcode = '22023';
  end if;

  v_next_match_format := case when p_match_format is null then v_t.match_format else lower(btrim(p_match_format)) end;
  if v_next_match_format not in ('single_game', 'best_of_3') then
    raise exception 'Choose 1-game or Best-of-3 match scoring' using errcode = '22023';
  end if;

  v_next_pools := coalesce(p_pool_count, v_t.pool_count::integer);
  if v_next_pools is not null and (v_next_pools < 2 or v_next_pools > 8) then
    raise exception 'Pool count must be between 2 and 8' using errcode = '22023';
  end if;

  v_next_quals := coalesce(p_qualifiers_per_pool, v_t.qualifiers_per_pool::integer);
  if v_next_quals is not null and (v_next_quals < 1 or v_next_quals > 4) then
    raise exception 'Qualifiers per pool must be between 1 and 4' using errcode = '22023';
  end if;

  v_next_third := coalesce(p_has_third_place, v_t.has_third_place);

  v_next_swiss := coalesce(p_swiss_rounds, v_t.swiss_rounds::integer);
  if v_next_swiss is not null and (v_next_swiss < 1 or v_next_swiss > 10) then
    raise exception 'Swiss rounds must be between 1 and 10' using errcode = '22023';
  end if;

  v_next_kotc := coalesce(p_kotc_win_streak_cap, v_t.kotc_win_streak_cap::integer);
  if v_next_kotc is not null and (v_next_kotc < 1 or v_next_kotc > 20) then
    raise exception 'Win streak cap must be between 1 and 20' using errcode = '22023';
  end if;

  v_next_order := coalesce(p_division_order, v_t.division_order);
  if v_next_order < 1 then
    raise exception 'Division order must be at least 1' using errcode = '22023';
  end if;

  v_structure_changed := (
    v_next_format is distinct from v_t.format
    or v_next_team_size is distinct from v_t.team_size::integer
    or v_next_team_mode is distinct from v_t.team_mode
    or v_next_match_format is distinct from v_t.match_format
    or v_next_pools is distinct from v_t.pool_count::integer
    or v_next_quals is distinct from v_t.qualifiers_per_pool::integer
    or v_next_third is distinct from v_t.has_third_place
    or v_next_swiss is distinct from v_t.swiss_rounds::integer
    or v_next_kotc is distinct from v_t.kotc_win_streak_cap::integer
  );

  if v_structure_changed and (
    v_t.status <> 'setup'
    or private.tournament_has_match_results(v_club, v_t.id)
  ) then
    raise exception 'Cannot edit bracket structure once matches have started or have results. Reset the bracket with a reason first.'
      using errcode = '22023';
  end if;

  if v_t.event_id is not null then
    select * into v_e
    from public.club_tournament_events e
    where e.id = v_t.event_id and e.club_id = v_club;
  end if;

  update public.club_tournaments
  set category_id = v_next_cat_id,
      division_label = v_next_label,
      division_order = v_next_order,
      title = case
        when v_t.event_id is not null and v_e.id is not null and v_next_label is not null then
          left(
            case
              when v_cat.id is not null and lower(v_cat.name) <> 'general'
                then v_e.title || ' — ' || v_cat.name || ' · ' || v_next_label
              else v_e.title || ' — ' || v_next_label
            end,
            120
          )
        else title
      end,
      format = v_next_format,
      team_size = v_next_team_size::smallint,
      team_mode = v_next_team_mode,
      match_format = v_next_match_format,
      pool_count = v_next_pools::smallint,
      qualifiers_per_pool = v_next_quals::smallint,
      has_third_place = v_next_third,
      swiss_rounds = v_next_swiss::smallint,
      kotc_win_streak_cap = v_next_kotc::smallint
  where id = v_t.id and club_id = v_club;

  perform private.record_tournament_audit(
    v_club, v_t.event_id, v_t.id, 'structure_updated', null,
    jsonb_build_object(
      'category_id', v_next_cat_id,
      'division_label', v_next_label,
      'format', v_next_format,
      'structure_changed', v_structure_changed
    )
  );

  return public.get_club_tournament(v_t.id);
end;
$$;

create or replace function public.admin_delete_event_division(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_t public.club_tournaments;
  v_event_id uuid;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament division not found' using errcode = 'P0002';
  end if;
  if v_t.event_id is null then
    raise exception 'Only event divisions can be removed with this action' using errcode = '22023';
  end if;
  if v_t.status <> 'setup' or private.tournament_has_match_results(v_club, v_t.id) then
    raise exception 'Cannot delete a division once matches have started or have results. Reset the bracket first.'
      using errcode = '22023';
  end if;
  if exists (
    select 1 from public.club_tournament_registrations r
    where r.club_id = v_club and r.tournament_id = v_t.id
      and r.status in ('confirmed', 'awaiting_confirmation', 'pending_payment', 'offered')
  ) then
    raise exception 'Cannot delete a division that has active player registrations' using errcode = '22023';
  end if;

  v_event_id := v_t.event_id;

  perform private.record_tournament_audit(
    v_club, v_event_id, null, 'division_deleted', null,
    jsonb_build_object('deleted_tournament_id', v_t.id, 'division_label', v_t.division_label, 'category_id', v_t.category_id)
  );

  delete from public.club_tournaments
  where id = v_t.id and club_id = v_club;

  perform private.refresh_event_status(v_club, v_event_id);
  return public.get_club_tournament_event(v_event_id);
end;
$$;

create or replace function public.admin_reset_tournament_bracket(
  p_tournament_id uuid,
  p_reason text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_t public.club_tournaments;
  v_reason text := private.tidy_name(p_reason);
  v_completed_count integer;
  v_total_count integer;
begin
  if v_reason = '' or char_length(v_reason) < 3 or char_length(v_reason) > 300 then
    raise exception 'Provide a reset reason (3 to 300 characters) for the audit log' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status = 'cancelled' then
    raise exception 'Cannot reset a cancelled tournament' using errcode = '22023';
  end if;

  select
    count(*) filter (where m.status = 'completed')::integer,
    count(*) filter (where m.status <> 'voided')::integer
  into v_completed_count, v_total_count
  from public.club_tournament_matches m
  where m.club_id = v_club and m.tournament_id = v_t.id;

  -- Record explicit audit entry BEFORE clearing matches.
  perform private.record_tournament_audit(
    v_club,
    v_t.event_id,
    v_t.id,
    'bracket_reset',
    v_reason,
    jsonb_build_object(
      'previous_status', v_t.status,
      'cleared_completed_matches', v_completed_count,
      'cleared_total_matches', v_total_count
    )
  );

  -- Clear matches and pool assignments while preserving all entries, teams, seeds, and registrations.
  delete from public.club_tournament_matches
  where club_id = v_club and tournament_id = v_t.id;

  update public.club_tournament_teams
  set pool_label = null
  where club_id = v_club and tournament_id = v_t.id;

  update public.club_tournaments
  set status = 'setup',
      started_at = null,
      completed_at = null
  where id = v_t.id and club_id = v_club;

  if v_t.event_id is not null then
    perform private.refresh_event_status(v_club, v_t.event_id);
  end if;

  return public.get_club_tournament(v_t.id);
end;
$$;

-- Deterministic, idempotent stage progression across tournament formats.
create or replace function public.admin_advance_tournament_stage(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin();
  v_t public.club_tournaments;
  v_quals integer;
  v_pool_labels text[];
  v_pool_count integer;
  v_tier integer;
  v_p_idx integer;
  v_pool_idx integer;
  v_qualifiers uuid[] := '{}'::uuid[];
  v_picked uuid;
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
  if v_t.status = 'completed' then
    return public.get_club_tournament(p_tournament_id);
  end if;
  if v_t.status <> 'live' then
    raise exception 'Start the tournament before advancing stages' using errcode = '22023';
  end if;

  if v_t.format = 'pools_knockout' then
    -- Idempotent: if knockout bracket already exists, return current detail without error or duplicates.
    if exists (
      select 1 from public.club_tournament_matches m
      where m.club_id = v_club and m.tournament_id = p_tournament_id
        and m.stage in ('main', 'third_place') and m.status <> 'voided'
    ) then
      return public.get_club_tournament(p_tournament_id);
    end if;

    if exists (
      select 1 from public.club_tournament_matches m
      where m.club_id = v_club and m.tournament_id = p_tournament_id
        and m.stage = 'pool' and m.status in ('pending', 'ready', 'playing')
    ) then
      raise exception 'Finish all pool matches before advancing to the knockout bracket' using errcode = '22023';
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

    -- Deterministic cross-seeding across pools.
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
          and r.rank = v_tier
        order by r.team_id asc
        limit 1;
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

    perform private.record_tournament_audit(
      v_club, v_t.event_id, v_t.id, 'stage_advanced', null,
      jsonb_build_object('from_stage', 'pool', 'to_stage', 'main', 'qualifiers', array_length(v_qualifiers, 1))
    );

    return public.get_club_tournament(p_tournament_id);
  elsif v_t.format = 'swiss' then
    select coalesce(max(m.round_number), 0)::integer
    into v_cur_round
    from public.club_tournament_matches m
    where m.club_id = v_club and m.tournament_id = p_tournament_id and m.status <> 'voided';

    v_max_rounds := coalesce(v_t.swiss_rounds, 3);

    -- Idempotent: if already at max rounds or current round still has open matches, return current state cleanly.
    if v_cur_round >= v_max_rounds then
      return public.get_club_tournament(p_tournament_id);
    end if;
    if exists (
      select 1 from public.club_tournament_matches m
      where m.club_id = v_club and m.tournament_id = p_tournament_id
        and m.round_number = v_cur_round and m.status in ('pending', 'ready', 'playing')
    ) then
      raise exception 'Finish all matches in Round % before pairing the next Swiss round', v_cur_round using errcode = '22023';
    end if;

    perform private.build_swiss_round(v_club, p_tournament_id, v_cur_round + 1);

    perform private.record_tournament_audit(
      v_club, v_t.event_id, v_t.id, 'stage_advanced', null,
      jsonb_build_object('from_round', v_cur_round, 'to_round', v_cur_round + 1)
    );

    return public.get_club_tournament(p_tournament_id);
  end if;

  -- Bracket/round-robin/queue formats advance automatically on match completion.
  return public.get_club_tournament(p_tournament_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Function ownership and execute privileges
-- ---------------------------------------------------------------------------

alter function private.tournament_has_match_results(uuid, uuid) owner to postgres;
alter function private.record_tournament_audit(uuid, uuid, uuid, text, text, jsonb) owner to postgres;
alter function private.ensure_event_category(uuid, uuid, text, text, integer) owner to postgres;
alter function private.tournament_summary_json(uuid) owner to postgres;
alter function private.event_summary_json(uuid) owner to postgres;
alter function private.published_event_counts(uuid) owner to postgres;
alter function private.event_categories_json(uuid, uuid, boolean, boolean) owner to postgres;
alter function private.event_detail_payload(uuid, uuid, boolean) owner to postgres;
alter function public.list_public_tournament_events(text, integer) owner to postgres;
alter function public.list_public_club_tournament_events(text, integer) owner to postgres;
alter function public.get_public_tournament_event(text, uuid) owner to postgres;
alter function public.list_club_tournament_events(integer) owner to postgres;
alter function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) owner to postgres;
alter function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) owner to postgres;
alter function public.admin_add_category_division(uuid, uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text, boolean) owner to postgres;
alter function public.admin_create_event_category(uuid, text, text, integer) owner to postgres;
alter function public.admin_update_event_category(uuid, text, text, integer) owner to postgres;
alter function public.admin_delete_event_category(uuid) owner to postgres;
alter function public.admin_update_event_division(uuid, uuid, text, text, integer, text, text, integer, integer, boolean, integer, integer, integer) owner to postgres;
alter function public.admin_delete_event_division(uuid) owner to postgres;
alter function public.admin_reset_tournament_bracket(uuid, text) owner to postgres;
alter function public.admin_advance_tournament_stage(uuid) owner to postgres;

revoke all on function private.tournament_has_match_results(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.record_tournament_audit(uuid, uuid, uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.ensure_event_category(uuid, uuid, text, text, integer) from public, anon, authenticated, service_role;
revoke all on function private.tournament_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.published_event_counts(uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_categories_json(uuid, uuid, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function private.event_detail_payload(uuid, uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.list_public_tournament_events(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.list_public_club_tournament_events(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.get_public_tournament_event(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.list_club_tournament_events(integer) from public, anon, authenticated, service_role;
revoke all on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_add_category_division(uuid, uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.admin_create_event_category(uuid, text, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.admin_update_event_category(uuid, text, text, integer) from public, anon, authenticated, service_role;
revoke all on function public.admin_delete_event_category(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_update_event_division(uuid, uuid, text, text, integer, text, text, integer, integer, boolean, integer, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.admin_delete_event_division(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_reset_tournament_bracket(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_advance_tournament_stage(uuid) from public, anon, authenticated, service_role;

grant execute on function public.list_public_tournament_events(text, integer) to anon, authenticated;
grant execute on function public.list_public_club_tournament_events(text, integer) to anon, authenticated;
grant execute on function public.get_public_tournament_event(text, uuid) to anon, authenticated;
grant execute on function public.list_club_tournament_events(integer) to authenticated;
grant execute on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) to authenticated;
grant execute on function public.admin_add_category_division(uuid, uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text, boolean) to authenticated;
grant execute on function public.admin_create_event_category(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_update_event_category(uuid, text, text, integer) to authenticated;
grant execute on function public.admin_delete_event_category(uuid) to authenticated;
grant execute on function public.admin_update_event_division(uuid, uuid, text, text, integer, text, text, integer, integer, boolean, integer, integer, integer) to authenticated;
grant execute on function public.admin_delete_event_division(uuid) to authenticated;
grant execute on function public.admin_reset_tournament_bracket(uuid, text) to authenticated;
grant execute on function public.admin_advance_tournament_stage(uuid) to authenticated;
