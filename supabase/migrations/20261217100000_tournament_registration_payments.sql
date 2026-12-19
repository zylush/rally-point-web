-- Phase 2 upgrade: Division self-registration, capacity caps & waitlist,
-- doubles team invites / BR-code lookup / free-agent pool, and GCash/Maya
-- payment reference submission + club confirmation (PHP 0 platform fee).
--
-- Security & invariants:
--   * No ALTER TYPE calls: fee/registration states use text + CHECK constraints,
--     and ledger entries use transactions.type = 'other'::public.tx_type with
--     service_fee = 0 and verification_status = 'unverified'.
--   * Preserves all existing tournament triggers and function signatures.
--   * public.club_tournament_registrations is closed to direct PostgREST access
--     via restrictive RLS and revoked privileges; all access goes through
--     SECURITY DEFINER functions with search_path = '' and explicit checks.
--   * Every foreign key has a covering non-partial index in matching column order.

do $$
begin
  if to_regclass('public.club_tournament_events') is null
     or to_regclass('public.club_tournament_entries') is null
     or to_regprocedure('private.sync_tournament_players_from_entries(uuid, uuid)') is null
     or to_regprocedure('private.require_club_admin()') is null then
    raise exception 'Apply 20261217090000_tournament_events_and_formats.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Schema extensions & club_tournament_registrations table
-- ---------------------------------------------------------------------------

alter table public.club_tournaments
  add column registration_open boolean not null default false,
  add column registration_opens_at timestamptz,
  add column registration_closes_at timestamptz,
  add column max_entries integer constraint club_tournaments_max_entries_check
    check (max_entries is null or (max_entries between 2 and 64)),
  add column entry_fee_php numeric(10, 2) not null default 0 constraint club_tournaments_entry_fee_check
    check (entry_fee_php >= 0 and entry_fee_php <= 100000),
  add column fee_mode text not null default 'free' constraint club_tournaments_fee_mode_check
    check (fee_mode in ('free', 'per_player', 'per_team')),
  add column waitlist_enabled boolean not null default true,
  add column allow_free_agents boolean not null default true,
  add constraint club_tournaments_reg_window_check
    check (
      registration_opens_at is null
      or registration_closes_at is null
      or registration_closes_at > registration_opens_at
    ),
  add constraint club_tournaments_fee_consistency_check
    check (
      (fee_mode = 'free' and entry_fee_php = 0)
      or (fee_mode in ('per_player', 'per_team') and entry_fee_php > 0)
    );

create table public.club_tournament_registrations (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  tournament_id uuid not null,
  member_id uuid not null,
  partner_member_id uuid,
  invited_member_id uuid,
  team_name text constraint club_tournament_registrations_team_name_check
    check (team_name is null or (char_length(team_name) between 1 and 80 and team_name = btrim(team_name))),
  is_free_agent boolean not null default false,
  invite_code text unique constraint club_tournament_registrations_invite_code_check
    check (
      invite_code is null
      or (char_length(invite_code) between 6 and 24 and invite_code = upper(btrim(invite_code)))
    ),
  status text not null default 'confirmed' constraint club_tournament_registrations_status_check
    check (status in (
      'pending_partner',
      'pending_payment',
      'awaiting_confirmation',
      'confirmed',
      'waitlisted',
      'rejected',
      'cancelled'
    )),
  fee_amount numeric(10, 2) not null default 0 constraint club_tournament_registrations_fee_check
    check (fee_amount >= 0),
  payment_method_id uuid references public.club_payment_methods (id) on delete set null,
  payment_reference text constraint club_tournament_registrations_pay_ref_check
    check (
      payment_reference is null
      or (char_length(payment_reference) between 2 and 80 and payment_reference = btrim(payment_reference))
    ),
  payment_submitted_at timestamptz,
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users (id) on delete set null,
  decision_reason text constraint club_tournament_registrations_reason_check
    check (
      decision_reason is null
      or (char_length(decision_reason) between 1 and 200 and decision_reason = btrim(decision_reason))
    ),
  transaction_id uuid references public.transactions (id) on delete set null,
  waitlist_position integer constraint club_tournament_registrations_waitlist_pos_check
    check (waitlist_position is null or waitlist_position >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (club_id, id),
  constraint club_tournament_registrations_distinct_partner
    check (partner_member_id is null or partner_member_id <> member_id),
  constraint club_tournament_registrations_free_agent_partner
    check (not (is_free_agent and partner_member_id is not null)),
  constraint club_tournament_registrations_tournament_fk
    foreign key (club_id, tournament_id) references public.club_tournaments (club_id, id) on delete cascade,
  constraint club_tournament_registrations_member_fk
    foreign key (club_id, member_id) references public.members (club_id, id) on delete restrict,
  constraint club_tournament_registrations_partner_fk
    foreign key (club_id, partner_member_id) references public.members (club_id, id) on delete restrict,
  constraint club_tournament_registrations_invited_fk
    foreign key (club_id, invited_member_id) references public.members (club_id, id) on delete restrict
);

create index club_tournament_registrations_club_invited
  on public.club_tournament_registrations (club_id, invited_member_id);
create unique index club_tournament_registrations_active_payment_ref_uniq
  on public.club_tournament_registrations (club_id, lower(payment_reference))
  where payment_reference is not null and status not in ('rejected', 'cancelled');

create index club_tournament_registrations_club_tournament
  on public.club_tournament_registrations (club_id, tournament_id);
create index club_tournament_registrations_club_member
  on public.club_tournament_registrations (club_id, member_id);
create index club_tournament_registrations_club_partner
  on public.club_tournament_registrations (club_id, partner_member_id);
create index club_tournament_registrations_payment_method
  on public.club_tournament_registrations (payment_method_id);
create index club_tournament_registrations_confirmed_by
  on public.club_tournament_registrations (confirmed_by);
create index club_tournament_registrations_transaction
  on public.club_tournament_registrations (transaction_id);

create unique index club_tournament_registrations_active_member_uniq
  on public.club_tournament_registrations (tournament_id, member_id)
  where status not in ('rejected', 'cancelled');
create unique index club_tournament_registrations_active_partner_uniq
  on public.club_tournament_registrations (tournament_id, partner_member_id)
  where partner_member_id is not null and status not in ('rejected', 'cancelled');

alter table public.club_tournament_registrations enable row level security;
revoke all on table public.club_tournament_registrations from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.club_tournament_registrations
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 2. Private registration, materialization, and payload helpers
-- ---------------------------------------------------------------------------

create or replace function private.require_tournament_staff_or_admin(
  out club_id uuid,
  out role public.user_role
)
returns record
language plpgsql stable security definer set search_path = ''
as $$
begin
  club_id := private.current_club_id();
  role := private.current_club_role(club_id);
  if auth.uid() is null
     or club_id is null
     or role is null
     or role not in ('staff'::public.user_role, 'admin'::public.user_role) then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;
end;
$$;

create or replace function private.ensure_club_player_member(
  p_club_id uuid,
  p_user_id uuid
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_member public.members;
begin
  if p_user_id is null or auth.uid() is null then
    raise exception 'Please sign in to register' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club tournaments' using errcode = '42501';
  end if;
  if not exists (
    select 1
    from public.clubs c
    join public.club_accounts a on a.club_id = c.id
    where c.id = p_club_id and c.is_active and a.status = 'active'
  ) then
    raise exception 'This club is not accepting registrations' using errcode = '22023';
  end if;

  select * into v_member
  from public.members m
  where m.club_id = p_club_id and m.user_id = p_user_id
  limit 1;

  if found then
    if v_member.status = 'suspended'::public.member_status then
      raise exception 'Your club membership is currently on hold' using errcode = '42501';
    end if;
    return v_member.id;
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = p_user_id;

  if v_profile.id is null then
    raise exception 'Your profile is not ready yet' using errcode = '42501';
  end if;

  insert into public.members (
    club_id, user_id, member_code, full_name, email, phone,
    membership_type, status, join_date, expiry_date, qr_token
  )
  values (
    p_club_id,
    p_user_id,
    'BR-' || upper(substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 8)),
    v_profile.full_name,
    v_profile.email,
    v_profile.phone,
    null,
    'active'::public.member_status,
    current_date,
    null,
    'q_' || substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 24)
  )
  on conflict (club_id, user_id) do nothing;

  select m.id into v_member.id
  from public.members m
  where m.club_id = p_club_id and m.user_id = p_user_id
  limit 1;

  return v_member.id;
end;
$$;

create or replace function private.registration_is_team_slot(
  p_t public.club_tournaments
)
returns boolean
language sql immutable security definer set search_path = ''
as $$
  select p_t.team_size = 2
     and p_t.team_mode = 'fixed'
     and p_t.format in (
       'single_elimination',
       'double_elimination',
       'round_robin',
       'pools_knockout',
       'swiss'
     );
$$;

create or replace function private.tournament_confirmed_slot_count(
  p_t public.club_tournaments
)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case
    when private.registration_is_team_slot(p_t) then (
      select count(*)::integer
      from public.club_tournament_teams tt
      where tt.club_id = p_t.club_id and tt.tournament_id = p_t.id
    )
    else (
      select count(*)::integer
      from public.club_tournament_entries e
      where e.club_id = p_t.club_id and e.tournament_id = p_t.id
    )
  end;
$$;

create or replace function private.compute_registration_fee(
  p_t public.club_tournaments,
  p_has_partner boolean
)
returns numeric
language sql immutable security definer set search_path = ''
as $$
  select case
    when p_t.fee_mode = 'free' or coalesce(p_t.entry_fee_php, 0) <= 0 then 0::numeric(10, 2)
    when p_t.fee_mode = 'per_team' then p_t.entry_fee_php
    when p_has_partner then (p_t.entry_fee_php * 2)::numeric(10, 2)
    else p_t.entry_fee_php
  end;
$$;

create or replace function private.next_waitlist_position(
  p_tournament_id uuid
)
returns integer
language sql stable security definer set search_path = ''
as $$
  select coalesce(max(r.waitlist_position), 0)::integer + 1
  from public.club_tournament_registrations r
  where r.tournament_id = p_tournament_id
    and r.status = 'waitlisted';
$$;

create or replace function private.materialize_confirmed_registration(
  p_reg_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_e1 uuid;
  v_e2 uuid := null;
  v_next_seed integer;
  v_team_name text;
begin
  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_reg_id
  for update;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_t.club_id and m.tournament_id = v_t.id
  ) then
    raise exception 'Clear the draw before adding more confirmed players' using errcode = '22023';
  end if;

  select e.id into v_e1
  from public.club_tournament_entries e
  where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_reg.member_id;

  if v_e1 is null then
    select coalesce(max(e.seed_order), 0)::integer + 1 into v_next_seed
    from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id;

    insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order, is_active)
    values (v_t.club_id, v_t.id, v_reg.member_id, v_next_seed, true)
    returning id into v_e1;
  end if;

  if v_reg.partner_member_id is not null then
    select e.id into v_e2
    from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_reg.partner_member_id;

    if v_e2 is null then
      select coalesce(max(e.seed_order), 0)::integer + 1 into v_next_seed
      from public.club_tournament_entries e
      where e.club_id = v_t.club_id and e.tournament_id = v_t.id;

      insert into public.club_tournament_entries (club_id, tournament_id, member_id, seed_order, is_active)
      values (v_t.club_id, v_t.id, v_reg.partner_member_id, v_next_seed, true)
      returning id into v_e2;
    end if;
  end if;

  perform private.sync_tournament_players_from_entries(v_t.club_id, v_t.id);

  if private.registration_is_team_slot(v_t) and v_e2 is not null then
    if not exists (
      select 1
      from public.club_tournament_teams tt
      where tt.club_id = v_t.club_id
        and tt.tournament_id = v_t.id
        and (
          tt.entry_1_id in (v_e1, v_e2)
          or tt.entry_2_id in (v_e1, v_e2)
        )
    ) then
      select coalesce(max(tt.seed), 0)::integer + 1 into v_next_seed
      from public.club_tournament_teams tt
      where tt.club_id = v_t.club_id and tt.tournament_id = v_t.id;

      v_team_name := coalesce(
        nullif(btrim(v_reg.team_name), ''),
        left(private.entry_display_name(v_e1) || ' / ' || private.entry_display_name(v_e2), 160)
      );

      insert into public.club_tournament_teams (
        club_id, tournament_id, seed, name, player_1_id, player_2_id, entry_1_id, entry_2_id
      )
      values (
        v_t.club_id, v_t.id, v_next_seed, v_team_name,
        v_reg.member_id, v_reg.partner_member_id, v_e1, v_e2
      );
    end if;
  end if;
end;
$$;

create or replace function private.dematerialize_registration(
  p_reg public.club_tournament_registrations
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t public.club_tournaments;
  v_has_matches boolean;
  v_e1 uuid;
  v_e2 uuid;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_reg.tournament_id and t.club_id = p_reg.club_id
  for update;

  if not found or v_t.status <> 'setup' then
    return;
  end if;

  select exists (
    select 1 from public.club_tournament_matches m
    where m.club_id = v_t.club_id and m.tournament_id = v_t.id
  ) into v_has_matches;

  if v_has_matches then
    raise exception 'Withdrawals cannot remove confirmed entries after the draw has been generated' using errcode = '22023';
  end if;

  select e.id into v_e1
  from public.club_tournament_entries e
  where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = p_reg.member_id;

  if p_reg.partner_member_id is not null then
    select e.id into v_e2
    from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = p_reg.partner_member_id;
  end if;

  delete from public.club_tournament_teams tt
  where tt.club_id = v_t.club_id
    and tt.tournament_id = v_t.id
    and (
      (v_e1 is not null and (tt.entry_1_id = v_e1 or tt.entry_2_id = v_e1))
      or (v_e2 is not null and (tt.entry_1_id = v_e2 or tt.entry_2_id = v_e2))
    );

  delete from public.club_tournament_entries e
  where e.club_id = v_t.club_id
    and e.tournament_id = v_t.id
    and e.id in (v_e1, v_e2);

  perform private.sync_tournament_players_from_entries(v_t.club_id, v_t.id);
end;
$$;

create or replace function private.tournament_registration_json(
  p_reg_id uuid
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', r.id,
    'club_id', r.club_id,
    'tournament_id', r.tournament_id,
    'member_id', r.member_id,
    'member_name', coalesce(m1.full_name, 'Player'),
    'member_code', coalesce(m1.member_code, ''),
    'partner_member_id', r.partner_member_id,
    'partner_name', m2.full_name,
    'partner_code', m2.member_code,
    'team_name', r.team_name,
    'is_free_agent', r.is_free_agent,
    'invite_code', r.invite_code,
    'status', r.status,
    'fee_amount', r.fee_amount,
    'payment_method_id', r.payment_method_id,
    'payment_reference', r.payment_reference,
    'payment_submitted_at', r.payment_submitted_at,
    'confirmed_at', r.confirmed_at,
    'decision_reason', r.decision_reason,
    'transaction_id', r.transaction_id,
    'waitlist_position', r.waitlist_position,
    'created_at', r.created_at,
    'updated_at', r.updated_at
  )
  from public.club_tournament_registrations r
  join public.members m1 on m1.club_id = r.club_id and m1.id = r.member_id
  left join public.members m2 on m2.club_id = r.club_id and m2.id = r.partner_member_id
  where r.id = p_reg_id;
$$;

-- Extend summary & detail payloads while preserving all Phase 1 keys.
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
    'registration_open', t.registration_open,
    'registration_opens_at', t.registration_opens_at,
    'registration_closes_at', t.registration_closes_at,
    'max_entries', t.max_entries,
    'entry_fee_php', t.entry_fee_php,
    'fee_mode', t.fee_mode,
    'waitlist_enabled', t.waitlist_enabled,
    'allow_free_agents', t.allow_free_agents,
    'confirmed_slots', private.tournament_confirmed_slot_count(t),
    'waitlist_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status = 'waitlisted'
    ),
    'pending_payment_count', (
      select count(*)::integer from public.club_tournament_registrations r
      where r.tournament_id = t.id and r.status in ('pending_payment', 'awaiting_confirmation')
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
    ) order by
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
    where m.club_id = p_club_id and m.tournament_id = p_tournament_id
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

-- Include caller's my_member_id on public tournament view when signed in (no other PII exposed).
create or replace function public.get_public_tournament(
  p_slug text,
  p_tournament_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_my_member_id uuid := null;
  v_payload jsonb;
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null or p_tournament_id is null then
    return null;
  end if;

  if auth.uid() is not null and not private.is_platform_superadmin() then
    select m.id into v_my_member_id
    from public.members m
    where m.club_id = v_club_id and m.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.tournament_detail_payload(v_club_id, p_tournament_id, v_my_member_id, false);
  if v_payload is null or (v_payload -> 'tournament' ->> 'status') = 'cancelled' then
    return null;
  end if;
  return v_payload || jsonb_build_object('can_score', false, 'can_manage', false);
end;
$$;

-- Update admin_create_tournament_event (preserving exact 5-param signature) to read optional Phase 2 division fields.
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
  v_reg_open boolean;
  v_reg_opens_at timestamptz;
  v_reg_closes_at timestamptz;
  v_max_entries integer;
  v_entry_fee numeric(10, 2);
  v_fee_mode text;
  v_waitlist_enabled boolean;
  v_allow_free_agents boolean;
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

    insert into public.club_tournaments (
      club_id, event_id, division_label, division_order, venue_id,
      title, format, team_size, team_mode, match_format,
      pool_count, qualifiers_per_pool, has_third_place, swiss_rounds, kotc_win_streak_cap,
      registration_open, registration_opens_at, registration_closes_at,
      max_entries, entry_fee_php, fee_mode, waitlist_enabled, allow_free_agents,
      counts_for_leaderboard, scheduled_at, notes, created_by
    )
    values (
      v_club, v_event_id, v_div_label, v_ord, p_venue_id,
      left(v_title || ' — ' || v_div_label, 120),
      v_div_format, v_div_team_size::smallint, v_div_team_mode, v_div_match_format,
      v_div_pools::smallint, v_div_quals::smallint, v_div_third, v_div_swiss::smallint, v_div_kotc::smallint,
      v_reg_open, v_reg_opens_at, v_reg_closes_at,
      v_max_entries, v_entry_fee, v_fee_mode, v_waitlist_enabled, v_allow_free_agents,
      v_div_counts, p_scheduled_at, coalesce(v_div_notes, v_notes), auth.uid()
    );
  end loop;

  return public.get_club_tournament_event(v_event_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Public RPCs for registration settings, member signup & staff approval
-- ---------------------------------------------------------------------------

create or replace function public.admin_update_tournament_registration_settings(
  p_tournament_id uuid,
  p_registration_open boolean,
  p_registration_opens_at timestamptz default null,
  p_registration_closes_at timestamptz default null,
  p_max_entries integer default null,
  p_entry_fee_php numeric default 0,
  p_fee_mode text default 'free',
  p_waitlist_enabled boolean default true,
  p_allow_free_agents boolean default true
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_t public.club_tournaments;
  v_fee_mode text := lower(btrim(coalesce(p_fee_mode, 'free')));
  v_fee numeric(10, 2) := coalesce(p_entry_fee_php, 0);
  v_member_id uuid;
  v_payload jsonb;
begin
  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Registration settings can only be changed during setup' using errcode = '22023';
  end if;
  if p_registration_opens_at is not null
     and p_registration_closes_at is not null
     and p_registration_closes_at <= p_registration_opens_at then
    raise exception 'Registration close time must be after open time' using errcode = '22023';
  end if;
  if p_max_entries is not null then
    if p_max_entries < 2 or p_max_entries > 64 then
      raise exception 'Capacity limit must be between 2 and 64' using errcode = '22023';
    end if;
    if private.registration_is_team_slot(v_t) and p_max_entries > 32 then
      raise exception 'Fixed doubles divisions support at most 32 teams (64 players)' using errcode = '22023';
    end if;
  end if;
  if v_fee_mode not in ('free', 'per_player', 'per_team') then
    raise exception 'Choose Free, Per player, or Per team entry fee' using errcode = '22023';
  end if;
  if v_fee_mode = 'free' then
    v_fee := 0;
  elsif v_fee <= 0 or v_fee > 100000 then
    raise exception 'Entry fee must be between 1 and 100,000 PHP' using errcode = '22023';
  end if;

  update public.club_tournaments
  set registration_open = coalesce(p_registration_open, false),
      registration_opens_at = p_registration_opens_at,
      registration_closes_at = p_registration_closes_at,
      max_entries = p_max_entries,
      entry_fee_php = v_fee,
      fee_mode = v_fee_mode,
      waitlist_enabled = coalesce(p_waitlist_enabled, true),
      allow_free_agents = coalesce(p_allow_free_agents, true)
  where id = v_t.id and club_id = v_club;

  select m.id into v_member_id
  from public.members m
  where m.club_id = v_club and m.user_id = auth.uid()
  limit 1;

  v_payload := private.tournament_detail_payload(v_club, v_t.id, v_member_id, true);
  return v_payload || jsonb_build_object('can_score', true, 'can_manage', true);
end;
$$;

create or replace function public.member_register_for_tournament(
  p_tournament_id uuid,
  p_mode text default 'solo',
  p_partner_member_code text default null,
  p_team_name text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_mode text := lower(btrim(coalesce(p_mode, 'solo')));
  v_team_name text := nullif(private.tidy_name(p_team_name), '');
  v_partner_code text := nullif(upper(btrim(coalesce(p_partner_member_code, ''))), '');
  v_t public.club_tournaments;
  v_member_id uuid;
  v_partner_id uuid := null;
  v_invited_id uuid := null;
  v_is_team_slot boolean;
  v_confirmed integer;
  v_is_full boolean;
  v_fee numeric(10, 2);
  v_status text;
  v_invite text := null;
  v_waitlist_pos integer := null;
  v_reg_id uuid;
begin
  if v_user is null then
    raise exception 'Please sign in to register' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club tournaments' using errcode = '42501';
  end if;
  if v_mode not in ('solo', 'create_invite', 'partner_code', 'free_agent') then
    raise exception 'Choose a valid registration mode' using errcode = '22023';
  end if;
  if v_team_name is not null and char_length(v_team_name) > 80 then
    raise exception 'Team name is limited to 80 characters' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id
  for update;

  if not found or v_t.status = 'cancelled' then
    raise exception 'Division not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' then
    raise exception 'Registration is closed because play has already started' using errcode = '22023';
  end if;
  if not v_t.registration_open then
    raise exception 'Online registration is not open for this division' using errcode = '22023';
  end if;
  if v_t.registration_opens_at is not null and now() < v_t.registration_opens_at then
    raise exception 'Registration has not opened yet' using errcode = '22023';
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Registration deadline has passed' using errcode = '22023';
  end if;

  v_member_id := private.ensure_club_player_member(v_t.club_id, v_user);
  v_is_team_slot := private.registration_is_team_slot(v_t);

  if v_is_team_slot then
    if v_mode = 'solo' then
      raise exception 'This doubles division requires a partner invite, member code, or free-agent entry' using errcode = '22023';
    end if;
    if v_mode = 'free_agent' and not v_t.allow_free_agents then
      raise exception 'Free-agent partner matching is turned off for this division' using errcode = '22023';
    end if;
  elsif v_mode <> 'solo' then
    raise exception 'Partner registration is only available for fixed doubles divisions' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = v_t.id
      and (r.member_id = v_member_id or r.partner_member_id = v_member_id)
      and r.status not in ('rejected', 'cancelled')
  ) or exists (
    select 1 from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_member_id
  ) then
    raise exception 'You are already registered in this division' using errcode = '23505';
  end if;

  if v_mode = 'partner_code' then
    if v_partner_code is null then
      raise exception 'Enter your partner member code' using errcode = '22023';
    end if;
    select m.id into v_partner_id
    from public.members m
    where m.club_id = v_t.club_id
      and upper(m.member_code) = v_partner_code
      and m.status <> 'suspended'::public.member_status
    limit 1;

    if v_partner_id is null then
      raise exception 'No active club member found with that member code' using errcode = 'P0002';
    end if;
    if v_partner_id = v_member_id then
      raise exception 'Choose another player as your doubles partner' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.club_tournament_registrations r
      where r.tournament_id = v_t.id
        and (r.member_id = v_partner_id or r.partner_member_id = v_partner_id)
        and r.status not in ('rejected', 'cancelled')
    ) or exists (
      select 1 from public.club_tournament_entries e
      where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_partner_id
    ) then
      raise exception 'Your partner is already registered in this division' using errcode = '23505';
    end if;
    v_invited_id := v_partner_id;
    v_partner_id := null;
  end if;

  v_confirmed := private.tournament_confirmed_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_confirmed >= v_t.max_entries;

  if v_mode in ('create_invite', 'free_agent', 'partner_code') then
    if v_is_full and not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_status := 'pending_partner';
    v_fee := private.compute_registration_fee(v_t, true);
    if v_mode in ('create_invite', 'partner_code') then
      v_invite := 'TM-' || upper(substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 10));
    end if;
  else
    v_fee := private.compute_registration_fee(v_t, v_partner_id is not null);
    if v_is_full then
      if not v_t.waitlist_enabled then
        raise exception 'This division is full' using errcode = '22023';
      end if;
      v_status := 'waitlisted';
      v_waitlist_pos := private.next_waitlist_position(v_t.id);
    elsif v_fee > 0 then
      v_status := 'pending_payment';
    else
      v_status := 'confirmed';
    end if;
  end if;

  insert into public.club_tournament_registrations (
    club_id, tournament_id, member_id, partner_member_id, invited_member_id, team_name,
    is_free_agent, invite_code, status, fee_amount,
    confirmed_at, waitlist_position
  )
  values (
    v_t.club_id,
    v_t.id,
    v_member_id,
    v_partner_id,
    v_invited_id,
    v_team_name,
    (v_mode = 'free_agent'),
    v_invite,
    v_status,
    v_fee,
    case when v_status = 'confirmed' then now() else null end,
    v_waitlist_pos
  )
  returning id into v_reg_id;

  if v_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_reg_id);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg_id),
    'tournament', private.tournament_summary_json(v_t.id)
  );
end;
$$;

create or replace function public.member_join_tournament_invite(
  p_invite_code text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_invite_code, '')));
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_partner_id uuid;
  v_confirmed integer;
  v_is_full boolean;
  v_fee numeric(10, 2);
  v_next_status text;
  v_waitlist_pos integer := null;
begin
  if v_user is null then
    raise exception 'Please sign in to join this team' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot register for club tournaments' using errcode = '42501';
  end if;
  if v_code = '' then
    raise exception 'Enter a team invite code' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.invite_code = v_code and r.status = 'pending_partner'
  for update;

  if not found then
    raise exception 'Invite code is invalid or already used' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id
  for update;

  if not found or v_t.status <> 'setup' or not v_t.registration_open then
    raise exception 'Registration for this division is no longer open' using errcode = '22023';
  end if;
  if v_t.registration_closes_at is not null and now() > v_t.registration_closes_at then
    raise exception 'Registration deadline has passed' using errcode = '22023';
  end if;

  v_partner_id := private.ensure_club_player_member(v_t.club_id, v_user);
  if v_partner_id = v_reg.member_id then
    raise exception 'You cannot join your own team invite' using errcode = '22023';
  end if;
  if v_reg.invited_member_id is not null and v_reg.invited_member_id <> v_partner_id then
    raise exception 'Invite code is invalid or already used' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.club_tournament_registrations r
    where r.tournament_id = v_t.id
      and (r.member_id = v_partner_id or r.partner_member_id = v_partner_id)
      and r.status not in ('rejected', 'cancelled')
  ) or exists (
    select 1 from public.club_tournament_entries e
    where e.club_id = v_t.club_id and e.tournament_id = v_t.id and e.member_id = v_partner_id
  ) then
    raise exception 'You are already registered in this division' using errcode = '23505';
  end if;

  v_confirmed := private.tournament_confirmed_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_confirmed >= v_t.max_entries;
  v_fee := private.compute_registration_fee(v_t, true);

  if v_is_full then
    if not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_next_status := 'waitlisted';
    v_waitlist_pos := private.next_waitlist_position(v_t.id);
  elsif v_fee > 0 then
    v_next_status := 'pending_payment';
  else
    v_next_status := 'confirmed';
  end if;

  update public.club_tournament_registrations
  set partner_member_id = v_partner_id,
      is_free_agent = false,
      invite_code = null,
      status = v_next_status,
      fee_amount = v_fee,
      confirmed_at = case when v_next_status = 'confirmed' then now() else null end,
      waitlist_position = v_waitlist_pos,
      updated_at = now()
  where id = v_reg.id;

  if v_next_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_reg.id);
  end if;

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg.id),
    'tournament', private.tournament_summary_json(v_t.id)
  );
end;
$$;

create or replace function public.member_submit_tournament_payment(
  p_registration_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_ref text := private.tidy_name(p_payment_reference);
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_caller_member_id uuid;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Please sign in as a player to submit payment' using errcode = '42501';
  end if;
  if char_length(v_ref) < 2 or char_length(v_ref) > 80 then
    raise exception 'Enter the payment reference number from your payment app (2 to 80 characters)' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id
  for update;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select m.id into v_caller_member_id
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member_id is null or (v_caller_member_id <> v_reg.member_id and v_caller_member_id is distinct from v_reg.partner_member_id) then
    raise exception 'Only the registered player or partner can submit payment' using errcode = '42501';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id;

  if not found or v_t.status <> 'setup' then
    raise exception 'Payments cannot be submitted after the division starts' using errcode = '22023';
  end if;
  if v_reg.status not in ('pending_payment', 'awaiting_confirmation') then
    raise exception 'This registration is not awaiting payment' using errcode = '22023';
  end if;
  if p_payment_method_id is not null and not exists (
    select 1 from public.club_payment_methods pm
    where pm.id = p_payment_method_id and pm.club_id = v_reg.club_id and pm.is_active
  ) then
    raise exception 'Selected payment method is not available for this club' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.club_tournament_registrations r
    where r.club_id = v_reg.club_id and r.id <> v_reg.id
      and lower(r.payment_reference) = lower(v_ref)
      and r.status not in ('rejected', 'cancelled')
  ) then
    raise exception 'That payment reference was already used. Check the number from your payment app.' using errcode = '23505';
  end if;

  update public.club_tournament_registrations
  set status = 'awaiting_confirmation',
      payment_method_id = p_payment_method_id,
      payment_reference = v_ref,
      payment_submitted_at = now(),
      updated_at = now()
  where id = v_reg.id;

  return private.tournament_registration_json(v_reg.id);
end;
$$;

create or replace function public.member_withdraw_tournament_registration(
  p_registration_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_caller_member_id uuid;
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Sign in to withdraw your registration' using errcode = '42501';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id
  for update;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select m.id into v_caller_member_id
  from public.members m
  where m.club_id = v_reg.club_id and m.user_id = v_user
  limit 1;

  if v_caller_member_id is null or (v_caller_member_id <> v_reg.member_id and v_caller_member_id is distinct from v_reg.partner_member_id) then
    raise exception 'Only the registered player or partner can withdraw' using errcode = '42501';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_reg.club_id;

  if not found or v_t.status <> 'setup' then
    raise exception 'Cannot withdraw after the tournament has started' using errcode = '22023';
  end if;
  if v_reg.status in ('cancelled', 'rejected') then
    raise exception 'Registration is already closed' using errcode = '22023';
  end if;

  if v_reg.status = 'confirmed' then
    perform private.dematerialize_registration(v_reg);
  end if;

  update public.club_tournament_registrations
  set status = 'cancelled',
      waitlist_position = null,
      invite_code = null,
      updated_at = now()
  where id = v_reg.id;

  return private.tournament_registration_json(v_reg.id);
end;
$$;

create or replace function public.member_get_my_tournament_registrations()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or private.is_platform_superadmin() then
    raise exception 'Sign in to view your registrations' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      private.tournament_registration_json(r.id) || jsonb_build_object(
        'club_slug', c.slug,
        'club_name', c.name,
        'tournament_title', t.title,
        'division_label', t.division_label,
        'event_id', t.event_id,
        'event_title', ev.title,
        'tournament_status', t.status,
        'scheduled_at', coalesce(t.scheduled_at, ev.scheduled_at)
      )
      order by r.created_at desc
    )
    from public.club_tournament_registrations r
    join public.members m on m.club_id = r.club_id and (m.id = r.member_id or m.id = r.partner_member_id)
    join public.club_tournaments t on t.id = r.tournament_id and t.club_id = r.club_id
    join public.clubs c on c.id = r.club_id
    left join public.club_tournament_events ev on ev.id = t.event_id and ev.club_id = t.club_id
    where m.user_id = v_user
      and r.status <> 'cancelled'
      and t.status <> 'cancelled'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.staff_list_tournament_registrations(
  p_tournament_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
begin
  select club_id, role into v_club, v_role from private.require_tournament_staff_or_admin();

  if not exists (
    select 1 from public.club_tournaments t where t.id = p_tournament_id and t.club_id = v_club
  ) then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  return coalesce((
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
    where r.club_id = v_club and r.tournament_id = p_tournament_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.staff_decide_tournament_registration(
  p_registration_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_reg public.club_tournament_registrations;
  v_t public.club_tournaments;
  v_confirmed integer;
  v_tx_id uuid := null;
  v_detail jsonb;
begin
  select club_id, role into v_club, v_role from private.require_tournament_staff_or_admin();
  if v_decision not in ('confirm', 'promote', 'reject') then
    raise exception 'Choose confirm, promote, or reject' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'Reason is limited to 200 characters' using errcode = '22023';
  end if;

  select * into v_reg
  from public.club_tournament_registrations r
  where r.id = p_registration_id and r.club_id = v_club
  for update;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = v_reg.tournament_id and t.club_id = v_club
  for update;

  if not found or v_t.status <> 'setup' then
    raise exception 'Registrations can only be updated before the tournament starts' using errcode = '22023';
  end if;

  if v_decision = 'confirm' then
    if v_reg.status not in ('awaiting_confirmation', 'pending_payment', 'waitlisted') then
      raise exception 'This registration cannot be confirmed in its current state' using errcode = '22023';
    end if;
    v_confirmed := private.tournament_confirmed_slot_count(v_t);
    if v_t.max_entries is not null and v_confirmed >= v_t.max_entries then
      raise exception 'Division is already at capacity' using errcode = '22023';
    end if;

    v_tx_id := v_reg.transaction_id;
    if v_reg.fee_amount > 0 and v_tx_id is null then
      -- Club-collected tournament fee: PHP 0 platform service_fee and unverified until bank review.
      insert into public.transactions (
        club_id, venue_id, member_id, amount, service_fee,
        type, description, created_by, verification_status
      )
      values (
        v_club,
        v_t.venue_id,
        v_reg.member_id,
        v_reg.fee_amount,
        0,
        'other'::public.tx_type,
        left(v_t.title || ' entry fee' || coalesce(' · Ref ' || v_reg.payment_reference, ''), 200),
        auth.uid(),
        'unverified'
      )
      returning id into v_tx_id;
    end if;

    update public.club_tournament_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        confirmed_by = auth.uid(),
        transaction_id = v_tx_id,
        waitlist_position = null,
        decision_reason = null,
        updated_at = now()
    where id = v_reg.id;

    perform private.materialize_confirmed_registration(v_reg.id);

  elsif v_decision = 'promote' then
    if v_reg.status <> 'waitlisted' then
      raise exception 'Only waitlisted registrations can be promoted' using errcode = '22023';
    end if;
    v_confirmed := private.tournament_confirmed_slot_count(v_t);
    if v_t.max_entries is not null and v_confirmed >= v_t.max_entries then
      raise exception 'Division is still at capacity' using errcode = '22023';
    end if;

    if v_reg.fee_amount > 0 then
      update public.club_tournament_registrations
      set status = 'pending_payment',
          waitlist_position = null,
          updated_at = now()
      where id = v_reg.id;
    else
      update public.club_tournament_registrations
      set status = 'confirmed',
          confirmed_at = now(),
          confirmed_by = auth.uid(),
          waitlist_position = null,
          updated_at = now()
      where id = v_reg.id;
      perform private.materialize_confirmed_registration(v_reg.id);
    end if;

  else
    if v_reg.status in ('rejected', 'cancelled') then
      raise exception 'Registration is already closed' using errcode = '22023';
    end if;
    if v_reg.status = 'confirmed' then
      perform private.dematerialize_registration(v_reg);
    end if;

    update public.club_tournament_registrations
    set status = 'rejected',
        decision_reason = v_reason,
        waitlist_position = null,
        invite_code = null,
        updated_at = now()
    where id = v_reg.id;
  end if;

  v_detail := private.tournament_detail_payload(v_club, v_t.id, null, (v_role = 'admin'::public.user_role))
    || jsonb_build_object(
      'can_score', private.can_score_tournament(v_club, v_t.id),
      'can_manage', (v_role = 'admin'::public.user_role)
    );

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_reg.id),
    'detail', v_detail
  );
end;
$$;

create or replace function public.staff_pair_tournament_free_agents(
  p_tournament_id uuid,
  p_reg_1_id uuid,
  p_reg_2_id uuid,
  p_team_name text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
  v_t public.club_tournaments;
  v_r1 public.club_tournament_registrations;
  v_r2 public.club_tournament_registrations;
  v_team_name text := nullif(private.tidy_name(p_team_name), '');
  v_confirmed integer;
  v_is_full boolean;
  v_fee numeric(10, 2);
  v_next_status text;
  v_waitlist_pos integer := null;
  v_detail jsonb;
begin
  select club_id, role into v_club, v_role from private.require_tournament_staff_or_admin();

  if p_reg_1_id is null or p_reg_2_id is null or p_reg_1_id = p_reg_2_id then
    raise exception 'Select two distinct free-agent registrations to pair' using errcode = '22023';
  end if;
  if v_team_name is not null and char_length(v_team_name) > 80 then
    raise exception 'Team name is limited to 80 characters' using errcode = '22023';
  end if;

  select * into v_t
  from public.club_tournaments t
  where t.id = p_tournament_id and t.club_id = v_club
  for update;

  if not found then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  if v_t.status <> 'setup' or v_t.team_size <> 2 then
    raise exception 'Free agents can only be paired in a doubles division during setup' using errcode = '22023';
  end if;

  select * into v_r1
  from public.club_tournament_registrations r
  where r.id = p_reg_1_id and r.club_id = v_club and r.tournament_id = v_t.id
  for update;

  select * into v_r2
  from public.club_tournament_registrations r
  where r.id = p_reg_2_id and r.club_id = v_club and r.tournament_id = v_t.id
  for update;

  if v_r1.id is null or v_r2.id is null then
    raise exception 'Both free-agent registrations must belong to this division' using errcode = 'P0002';
  end if;
  if not (v_r1.is_free_agent and v_r2.is_free_agent and v_r1.status = 'pending_partner' and v_r2.status = 'pending_partner') then
    raise exception 'Both registrations must be waiting free agents' using errcode = '22023';
  end if;
  if v_r1.partner_member_id is not null or v_r2.partner_member_id is not null or v_r1.member_id = v_r2.member_id then
    raise exception 'Selected registrations cannot be paired together' using errcode = '22023';
  end if;

  v_confirmed := private.tournament_confirmed_slot_count(v_t);
  v_is_full := v_t.max_entries is not null and v_confirmed >= v_t.max_entries;
  v_fee := private.compute_registration_fee(v_t, true);

  if v_is_full then
    if not v_t.waitlist_enabled then
      raise exception 'This division is full' using errcode = '22023';
    end if;
    v_next_status := 'waitlisted';
    v_waitlist_pos := private.next_waitlist_position(v_t.id);
  elsif v_fee > 0 then
    v_next_status := 'pending_payment';
  else
    v_next_status := 'confirmed';
  end if;

  update public.club_tournament_registrations
  set status = 'cancelled',
      is_free_agent = false,
      decision_reason = 'Paired with partner',
      updated_at = now()
  where id = v_r2.id;

  update public.club_tournament_registrations
  set partner_member_id = v_r2.member_id,
      is_free_agent = false,
      invite_code = null,
      team_name = coalesce(v_team_name, v_r1.team_name),
      status = v_next_status,
      fee_amount = v_fee,
      confirmed_at = case when v_next_status = 'confirmed' then now() else null end,
      waitlist_position = v_waitlist_pos,
      updated_at = now()
  where id = v_r1.id;

  if v_next_status = 'confirmed' then
    perform private.materialize_confirmed_registration(v_r1.id);
  end if;

  v_detail := private.tournament_detail_payload(v_club, v_t.id, null, (v_role = 'admin'::public.user_role))
    || jsonb_build_object(
      'can_score', private.can_score_tournament(v_club, v_t.id),
      'can_manage', (v_role = 'admin'::public.user_role)
    );

  return jsonb_build_object(
    'registration', private.tournament_registration_json(v_r1.id),
    'detail', v_detail
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Ownership & execution grants
-- ---------------------------------------------------------------------------

alter function private.require_tournament_staff_or_admin() owner to postgres;
alter function private.ensure_club_player_member(uuid, uuid) owner to postgres;
alter function private.registration_is_team_slot(public.club_tournaments) owner to postgres;
alter function private.tournament_confirmed_slot_count(public.club_tournaments) owner to postgres;
alter function private.compute_registration_fee(public.club_tournaments, boolean) owner to postgres;
alter function private.next_waitlist_position(uuid) owner to postgres;
alter function private.materialize_confirmed_registration(uuid) owner to postgres;
alter function private.dematerialize_registration(public.club_tournament_registrations) owner to postgres;
alter function private.tournament_registration_json(uuid) owner to postgres;
alter function private.tournament_summary_json(uuid) owner to postgres;
alter function private.tournament_detail_payload(uuid, uuid, uuid, boolean) owner to postgres;

alter function public.get_public_tournament(text, uuid) owner to postgres;
alter function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) owner to postgres;
alter function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) owner to postgres;
alter function public.member_register_for_tournament(uuid, text, text, text) owner to postgres;
alter function public.member_join_tournament_invite(text) owner to postgres;
alter function public.member_submit_tournament_payment(uuid, text, uuid) owner to postgres;
alter function public.member_withdraw_tournament_registration(uuid) owner to postgres;
alter function public.member_get_my_tournament_registrations() owner to postgres;
alter function public.staff_list_tournament_registrations(uuid) owner to postgres;
alter function public.staff_decide_tournament_registration(uuid, text, text) owner to postgres;
alter function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) owner to postgres;

revoke all on function private.require_tournament_staff_or_admin() from public, anon, authenticated, service_role;
revoke all on function private.ensure_club_player_member(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.registration_is_team_slot(public.club_tournaments) from public, anon, authenticated, service_role;
revoke all on function private.tournament_confirmed_slot_count(public.club_tournaments) from public, anon, authenticated, service_role;
revoke all on function private.compute_registration_fee(public.club_tournaments, boolean) from public, anon, authenticated, service_role;
revoke all on function private.next_waitlist_position(uuid) from public, anon, authenticated, service_role;
revoke all on function private.materialize_confirmed_registration(uuid) from public, anon, authenticated, service_role;
revoke all on function private.dematerialize_registration(public.club_tournament_registrations) from public, anon, authenticated, service_role;
revoke all on function private.tournament_registration_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_summary_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.tournament_detail_payload(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.get_public_tournament(text, uuid) from public, service_role;
grant execute on function public.get_public_tournament(text, uuid) to anon, authenticated;

revoke all on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) from public, anon, service_role;
grant execute on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) to authenticated;

revoke all on function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) from public, anon, service_role;
grant execute on function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) to authenticated;

revoke all on function public.member_register_for_tournament(uuid, text, text, text) from public, anon, service_role;
grant execute on function public.member_register_for_tournament(uuid, text, text, text) to authenticated;

revoke all on function public.member_join_tournament_invite(text) from public, anon, service_role;
grant execute on function public.member_join_tournament_invite(text) to authenticated;

revoke all on function public.member_submit_tournament_payment(uuid, text, uuid) from public, anon, service_role;
grant execute on function public.member_submit_tournament_payment(uuid, text, uuid) to authenticated;

revoke all on function public.member_withdraw_tournament_registration(uuid) from public, anon, service_role;
grant execute on function public.member_withdraw_tournament_registration(uuid) to authenticated;

revoke all on function public.member_get_my_tournament_registrations() from public, anon, service_role;
grant execute on function public.member_get_my_tournament_registrations() to authenticated;

revoke all on function public.staff_list_tournament_registrations(uuid) from public, anon, service_role;
grant execute on function public.staff_list_tournament_registrations(uuid) to authenticated;

revoke all on function public.staff_decide_tournament_registration(uuid, text, text) from public, anon, service_role;
grant execute on function public.staff_decide_tournament_registration(uuid, text, text) to authenticated;

revoke all on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) from public, anon, service_role;
grant execute on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) to authenticated;
