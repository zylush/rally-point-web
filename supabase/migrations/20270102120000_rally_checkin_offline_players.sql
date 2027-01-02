-- Rally check-in/out, Offline players, mid-session roster edits & match player swaps
-- Client meeting Dec 29, Part 2 of 5 (after Rally setup rules).
--
-- Goals & guardrails:
-- 1. Single source of truth for attendance between Door Desk (open_play_registrations.checked_in_at)
--    and Rally (open_play_rally_players.attendance_status in ('checked_in', 'offline', 'removed')).
--    is_active is enforced by a CHECK constraint to equal (attendance_status = 'checked_in').
-- 2. Late/absent/checked-out players stay on the list as 'offline' and are blocked server-side
--    from being placed into new matches.
-- 3. Checking out during an active match lets the current match continue and excludes the player
--    from the next draw. No third 'Resting' status.
-- 4. Staff/host can add, edit (including guest names), and remove players mid-session. Removed or
--    last-minute-cancelled players keep their completed matches and standings intact.
-- 5. Staff/host can safely swap a player in an in-progress ('playing') match with a checked-in
--    bench player, with row locks and no double-booking across active matches.
-- 6. Full server-side staff/admin/manager authorization, idempotent transitions, audit trail,
--    and strict RLS (no_direct_api_access).

-- ---------------------------------------------------------------------------
-- 1. Schema updates on public.open_play_rally_players
-- ---------------------------------------------------------------------------

alter table public.open_play_rally_players
  add column if not exists attendance_status text not null default 'offline',
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_out_at timestamptz,
  add column if not exists removed_at timestamptz,
  add column if not exists removed_reason text,
  add column if not exists updated_at timestamptz not null default now();

-- Backfill existing rally players cleanly from their linked registration (if any)
update public.open_play_rally_players rp
set
  attendance_status = case
    when r.id is not null and r.status <> 'confirmed' then 'removed'
    when r.id is not null and r.checked_in_at is not null then 'checked_in'
    when r.id is null and rp.is_active then 'checked_in'
    else 'offline'
  end,
  is_active = case
    when r.id is not null and r.status <> 'confirmed' then false
    when r.id is not null and r.checked_in_at is not null then true
    when r.id is null and rp.is_active then true
    else false
  end,
  checked_in_at = case
    when r.id is not null then r.checked_in_at
    when rp.is_active then coalesce(rp.checked_in_at, rp.created_at)
    else null
  end,
  removed_at = case
    when r.id is not null and r.status <> 'confirmed' then coalesce(rp.removed_at, r.updated_at, now())
    else rp.removed_at
  end,
  removed_reason = case
    when r.id is not null and r.status <> 'confirmed' then coalesce(rp.removed_reason, r.decision_reason, 'Cancelled')
    else rp.removed_reason
  end,
  updated_at = now()
from public.open_play_rally_players rp2
left join public.open_play_registrations r on r.id = rp2.registration_id
where rp.id = rp2.id;

alter table public.open_play_rally_players
  drop constraint if exists open_play_rally_players_attendance_check;
alter table public.open_play_rally_players
  add constraint open_play_rally_players_attendance_check
    check (attendance_status in ('checked_in', 'offline', 'removed'));

alter table public.open_play_rally_players
  drop constraint if exists open_play_rally_players_active_sync_check;
alter table public.open_play_rally_players
  add constraint open_play_rally_players_active_sync_check
    check (is_active = (attendance_status = 'checked_in'));

alter table public.open_play_rally_players
  alter column is_active set default false;

create index if not exists open_play_rally_players_session_attendance
  on public.open_play_rally_players (rally_session_id, attendance_status);

-- ---------------------------------------------------------------------------
-- 2. Audit log table for Rally attendance, roster changes & swaps
-- ---------------------------------------------------------------------------

create table if not exists public.open_play_rally_audit_log (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null,
  rally_session_id uuid not null,
  open_play_id uuid not null,
  action text not null
    constraint open_play_rally_audit_action_check check (
      action in (
        'checked_in',
        'checked_out',
        'player_added',
        'player_edited',
        'player_removed',
        'player_swapped'
      )
    ),
  rally_player_id uuid references public.open_play_rally_players (id) on delete set null,
  match_id uuid references public.open_play_rally_matches (id) on delete set null,
  actor_user_id uuid references auth.users (id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint open_play_rally_audit_session_fk
    foreign key (rally_session_id) references public.open_play_rally_sessions (id) on delete cascade,
  constraint open_play_rally_audit_open_play_fk
    foreign key (club_id, open_play_id) references public.open_plays (club_id, id) on delete cascade
);

create index if not exists open_play_rally_audit_session_time
  on public.open_play_rally_audit_log (rally_session_id, created_at desc);
create index if not exists open_play_rally_audit_club_op_time
  on public.open_play_rally_audit_log (club_id, open_play_id, created_at desc);
create index if not exists open_play_rally_audit_player
  on public.open_play_rally_audit_log (rally_player_id);
create index if not exists open_play_rally_audit_match
  on public.open_play_rally_audit_log (match_id);
create index if not exists open_play_rally_audit_actor
  on public.open_play_rally_audit_log (actor_user_id);

alter table public.open_play_rally_audit_log enable row level security;
drop policy if exists no_direct_api_access on public.open_play_rally_audit_log;
create policy no_direct_api_access on public.open_play_rally_audit_log
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- 3. Internal helpers: audit writer, player-in-active-match check, roster sync
-- ---------------------------------------------------------------------------

create or replace function private.rally_log_audit(
  p_club_id uuid,
  p_rally_session_id uuid,
  p_open_play_id uuid,
  p_action text,
  p_rally_player_id uuid default null,
  p_match_id uuid default null,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.open_play_rally_audit_log (
    club_id, rally_session_id, open_play_id, action,
    rally_player_id, match_id, actor_user_id, details
  )
  values (
    p_club_id,
    p_rally_session_id,
    p_open_play_id,
    p_action,
    p_rally_player_id,
    p_match_id,
    auth.uid(),
    coalesce(p_details, '{}'::jsonb)
  );
end;
$$;

create or replace function private.rally_player_in_active_match(
  p_rally_session_id uuid,
  p_rally_player_id uuid
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.open_play_rally_matches m
    where m.rally_session_id = p_rally_session_id
      and m.status = 'playing'
      and (
        p_rally_player_id = any(m.team_a_player_ids)
        or p_rally_player_id = any(m.team_b_player_ids)
      )
  );
$$;

create or replace function private.rally_sync_players_internal(
  p_rally_session_id uuid,
  p_open_play_id uuid
)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_added integer := 0;
  v_club uuid;
begin
  select rs.club_id into v_club
  from public.open_play_rally_sessions rs
  where rs.id = p_rally_session_id;

  if v_club is null then
    return 0;
  end if;

  -- 1) Insert any newly confirmed registrations, matching door desk check-in status.
  with inserted as (
    insert into public.open_play_rally_players (
      club_id, rally_session_id, registration_id, member_id, user_id,
      display_name, public_display_name, photo_path,
      attendance_status, is_active, checked_in_at, updated_at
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
      case when r.checked_in_at is not null then 'checked_in' else 'offline' end,
      (r.checked_in_at is not null),
      r.checked_in_at,
      now()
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

  -- 2) Reconcile existing Rally players whose linked registration is confirmed.
  update public.open_play_rally_players rp
  set
    attendance_status = case when r.checked_in_at is not null then 'checked_in' else 'offline' end,
    is_active = (r.checked_in_at is not null),
    checked_in_at = r.checked_in_at,
    checked_out_at = case
      when r.checked_in_at is null and rp.attendance_status = 'checked_in' then now()
      else rp.checked_out_at
    end,
    removed_at = null,
    removed_reason = null,
    display_name = case
      when rp.member_id is null and nullif(private.tidy_name(r.guest_name), '') is not null
        then private.tidy_name(r.guest_name)
      else rp.display_name
    end,
    public_display_name = case
      when rp.member_id is null and nullif(private.tidy_name(r.guest_name), '') is not null
        then private.public_roster_display_name(private.tidy_name(r.guest_name), null, 'display_name')
      else rp.public_display_name
    end,
    updated_at = now()
  from public.open_play_registrations r
  where rp.rally_session_id = p_rally_session_id
    and rp.registration_id = r.id
    and r.status = 'confirmed'
    and (
      rp.attendance_status <> (case when r.checked_in_at is not null then 'checked_in' else 'offline' end)
      or rp.checked_in_at is distinct from r.checked_in_at
      or (rp.member_id is null and nullif(private.tidy_name(r.guest_name), '') is not null and rp.display_name <> private.tidy_name(r.guest_name))
    );

  -- 3) Reconcile registrations that were cancelled/removed at the door or self-cancelled.
  --    Keep the rally_players row so completed matches & standings stay intact.
  update public.open_play_rally_players rp
  set
    attendance_status = 'removed',
    is_active = false,
    removed_at = coalesce(rp.removed_at, r.updated_at, now()),
    removed_reason = coalesce(rp.removed_reason, r.decision_reason, 'Cancelled'),
    updated_at = now()
  from public.open_play_registrations r
  where rp.rally_session_id = p_rally_session_id
    and rp.registration_id = r.id
    and r.status <> 'confirmed'
    and rp.attendance_status <> 'removed';

  return v_added;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Automatic Door Desk -> Rally sync trigger on open_play_registrations
-- ---------------------------------------------------------------------------

create or replace function private.rally_sync_on_registration_change()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_rs public.open_play_rally_sessions;
  v_rp public.open_play_rally_players;
  v_member_name text;
  v_user_id uuid;
  v_nick text;
  v_vis text;
  v_photo text;
  v_full_name text;
  v_pub_name text;
  v_next_status text;
  v_had_paid boolean;
begin
  if current_setting('rally.skip_reg_trigger', true) = '1' then
    return new;
  end if;

  select * into v_rs
  from public.open_play_rally_sessions rs
  where rs.open_play_id = new.open_play_id
    and rs.status in ('setup', 'live');

  if not found then
    return new;
  end if;

  if new.member_id is not null then
    select m.full_name, m.user_id into v_member_name, v_user_id
    from public.members m
    where m.club_id = new.club_id and m.id = new.member_id;

    if v_user_id is not null then
      select p.nickname, p.open_play_roster_visibility, p.photo_path
      into v_nick, v_vis, v_photo
      from public.profiles p
      where p.id = v_user_id;
    end if;
  end if;

  v_full_name := coalesce(v_member_name, nullif(private.tidy_name(new.guest_name), ''), 'Walk-in guest');
  v_pub_name := private.public_roster_display_name(v_full_name, v_nick, v_vis);
  if coalesce(v_vis, 'display_name') = 'hidden' then
    v_photo := null;
  end if;

  select * into v_rp
  from public.open_play_rally_players rp
  where rp.rally_session_id = v_rs.id
    and rp.registration_id = new.id
  for update;

  if new.status = 'confirmed' then
    v_next_status := case when new.checked_in_at is not null then 'checked_in' else 'offline' end;

    if not found then
      insert into public.open_play_rally_players (
        club_id, rally_session_id, registration_id, member_id, user_id,
        display_name, public_display_name, photo_path,
        attendance_status, is_active, checked_in_at, updated_at
      )
      values (
        new.club_id, v_rs.id, new.id, new.member_id, v_user_id,
        v_full_name, v_pub_name, v_photo,
        v_next_status, (v_next_status = 'checked_in'), new.checked_in_at, now()
      )
      returning * into v_rp;

      perform private.rally_log_audit(
        v_rs.club_id, v_rs.id, v_rs.open_play_id, 'player_added',
        v_rp.id, null,
        jsonb_build_object(
          'display_name', v_rp.display_name,
          'attendance_status', v_rp.attendance_status,
          'is_walk_in', coalesce(new.is_walk_in, false),
          'source', 'door_desk'
        )
      );
    else
      if v_rp.attendance_status <> v_next_status
         or v_rp.checked_in_at is distinct from new.checked_in_at
         or (v_rp.member_id is null and v_rp.display_name <> v_full_name) then
        update public.open_play_rally_players
        set
          attendance_status = v_next_status,
          is_active = (v_next_status = 'checked_in'),
          checked_in_at = new.checked_in_at,
          checked_out_at = case
            when v_next_status = 'offline' and v_rp.attendance_status = 'checked_in' then now()
            else v_rp.checked_out_at
          end,
          removed_at = null,
          removed_reason = null,
          display_name = case when v_rp.member_id is null then v_full_name else v_rp.display_name end,
          public_display_name = case when v_rp.member_id is null then v_pub_name else v_rp.public_display_name end,
          updated_at = now()
        where id = v_rp.id;

        if v_rp.attendance_status <> v_next_status then
          perform private.rally_log_audit(
            v_rs.club_id, v_rs.id, v_rs.open_play_id,
            case when v_next_status = 'checked_in' then 'checked_in' else 'checked_out' end,
            v_rp.id, null,
            jsonb_build_object(
              'display_name', v_full_name,
              'from_status', v_rp.attendance_status,
              'to_status', v_next_status,
              'in_active_match', private.rally_player_in_active_match(v_rs.id, v_rp.id),
              'source', 'door_desk'
            )
          );
        elsif v_rp.member_id is null and v_rp.display_name <> v_full_name then
          perform private.rally_log_audit(
            v_rs.club_id, v_rs.id, v_rs.open_play_id, 'player_edited',
            v_rp.id, null,
            jsonb_build_object('old_name', v_rp.display_name, 'new_name', v_full_name, 'source', 'door_desk')
          );
        end if;
      end if;
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'confirmed' and found and v_rp.attendance_status <> 'removed' then
    v_had_paid := coalesce(new.fee_amount, 0) > 0
      and (
        new.transaction_id is not null
        or new.payment_submitted_at is not null
        or (coalesce(new.is_walk_in, false) and coalesce(new.door_payment_method, '') <> 'comped')
      );

    update public.open_play_rally_players
    set
      attendance_status = 'removed',
      is_active = false,
      removed_at = now(),
      removed_reason = coalesce(new.decision_reason, 'Cancelled'),
      updated_at = now()
    where id = v_rp.id;

    perform private.rally_log_audit(
      v_rs.club_id, v_rs.id, v_rs.open_play_id, 'player_removed',
      v_rp.id, null,
      jsonb_build_object(
        'display_name', v_rp.display_name,
        'reason', coalesce(new.decision_reason, 'Cancelled'),
        'had_paid', v_had_paid,
        'fee_amount', coalesce(new.fee_amount, 0),
        'in_active_match', private.rally_player_in_active_match(v_rs.id, v_rp.id),
        'source', 'registration_change'
      )
    );
  end if;

  return new;
end;
$$;

drop trigger if exists trg_rally_sync_on_registration_change on public.open_play_registrations;
create trigger trg_rally_sync_on_registration_change
  after insert or update on public.open_play_registrations
  for each row
  execute function private.rally_sync_on_registration_change();

-- ---------------------------------------------------------------------------
-- 5. Update private.rally_payload with attendance, paid flags, and audit log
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
  v_open_play_court_ids uuid[] := array[]::uuid[];
  v_players jsonb;
  v_matches jsonb;
  v_audit jsonb := '[]'::jsonb;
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
      'matches', '[]'::jsonb,
      'audit_log', '[]'::jsonb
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
        'attendance_status', rp.attendance_status,
        'checked_in_at', case when p_public then null else rp.checked_in_at end,
        'checked_out_at', case when p_public then null else rp.checked_out_at end,
        'removed_at', case when p_public then null else rp.removed_at end,
        'removed_reason', case when p_public then null else rp.removed_reason end,
        'is_guest', (rp.member_id is null),
        'has_paid', case
          when p_public then false
          else (
            coalesce(r.fee_amount, 0) > 0
            and (
              r.transaction_id is not null
              or r.payment_submitted_at is not null
              or (coalesce(r.is_walk_in, false) and coalesce(r.door_payment_method, '') <> 'comped')
            )
          )
        end,
        'fee_amount', case when p_public then null else coalesce(r.fee_amount, 0) end,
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
        case when rp.attendance_status = 'removed' and rp.games_played = 0 then 1 else 0 end asc,
        rp.wins desc,
        (rp.points_for - rp.points_against) desc,
        private.point_ratio_sort_key(rp.points_for, rp.points_against) desc,
        rp.points_for desc,
        rp.games_played asc,
        rp.display_name asc
    )
    from public.open_play_rally_players rp
    left join public.open_play_registrations r on r.id = rp.registration_id
    where rp.rally_session_id = v_rs.id
      and (not p_public or rp.attendance_status <> 'removed' or rp.games_played > 0)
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

  if not p_public then
    select coalesce((
      select jsonb_agg(row_json order by created_at desc, id desc)
      from (
        select
          al.id,
          al.created_at,
          jsonb_build_object(
            'id', al.id,
            'action', al.action,
            'rally_player_id', al.rally_player_id,
            'match_id', al.match_id,
            'actor_name', pr.full_name,
            'details', al.details,
            'created_at', al.created_at
          ) as row_json
        from public.open_play_rally_audit_log al
        left join public.profiles pr on pr.id = al.actor_user_id
        where al.rally_session_id = v_rs.id
        order by al.created_at desc, al.id desc
        limit 50
      ) sub
    ), '[]'::jsonb) into v_audit;
  end if;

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
    'matches', v_matches,
    'audit_log', v_audit
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Guarded match creation: checked-in players only, no double-booking
-- ---------------------------------------------------------------------------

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
  v_busy_pids uuid[] := array[]::uuid[];
  v_server_num smallint;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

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

  -- Lock all players currently in this session and collect players already in active matches.
  perform 1 from public.open_play_rally_players rp where rp.rally_session_id = v_rs.id for update;

  select coalesce(array_agg(distinct pid), array[]::uuid[])
  into v_busy_pids
  from public.open_play_rally_matches m,
       unnest(m.team_a_player_ids || m.team_b_player_ids) as pid
  where m.rally_session_id = v_rs.id
    and m.status = 'playing';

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
    if exists (
      select 1
      from public.open_play_rally_players rp
      where rp.rally_session_id = v_rs.id
        and rp.id = any(v_all_pids)
        and rp.attendance_status <> 'checked_in'
    ) then
      raise exception 'Offline or removed players cannot be placed in a new game' using errcode = '22023';
    end if;
    if exists (
      select 1
      from unnest(v_all_pids) pid
      where pid = any(v_busy_pids)
    ) then
      raise exception 'A player is already in an active game' using errcode = '22023';
    end if;

    insert into public.open_play_rally_matches (
      club_id, rally_session_id, round_number, court_id, court_name,
      status, team_a_player_ids, team_b_player_ids,
      live_scoring_mode, live_win_by_two, live_server_number,
      target_points, team_size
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
      v_rs.team_size
    );

    v_busy_pids := v_busy_pids || v_all_pids;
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

-- ---------------------------------------------------------------------------
-- 7. Attendance & mid-session roster RPCs
-- ---------------------------------------------------------------------------

create or replace function public.rally_set_player_attendance(
  p_rally_player_id uuid,
  p_status text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_rp public.open_play_rally_players;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_target text := lower(btrim(coalesce(p_status, '')));
  v_in_match boolean;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_target not in ('checked_in', 'offline') then
    raise exception 'Attendance status must be checked_in or offline' using errcode = '22023';
  end if;

  select * into v_rp from public.open_play_rally_players rp where rp.id = p_rally_player_id for update;
  if not found then
    raise exception 'Player not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_rp.rally_session_id for update;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;

  if v_rp.attendance_status = 'removed' then
    raise exception 'Removed players cannot be checked in; add them again first' using errcode = '22023';
  end if;

  -- Idempotent transition: no-op if already in target state.
  if v_rp.attendance_status = v_target then
    return private.rally_payload(v_op.id, false);
  end if;

  v_in_match := private.rally_player_in_active_match(v_rs.id, v_rp.id);

  update public.open_play_rally_players
  set
    attendance_status = v_target,
    is_active = (v_target = 'checked_in'),
    checked_in_at = case when v_target = 'checked_in' then now() else null end,
    checked_out_at = case when v_target = 'offline' then now() else v_rp.checked_out_at end,
    updated_at = now()
  where id = v_rp.id;

  if v_rp.registration_id is not null then
    perform set_config('rally.skip_reg_trigger', '1', true);
    update public.open_play_registrations
    set
      checked_in_at = case when v_target = 'checked_in' then now() else null end,
      checked_in_by = case when v_target = 'checked_in' then auth.uid() else null end,
      updated_at = now()
    where id = v_rp.registration_id
      and status = 'confirmed';
    perform set_config('rally.skip_reg_trigger', '0', true);
  end if;

  perform private.rally_log_audit(
    v_op.club_id, v_rs.id, v_op.id,
    case when v_target = 'checked_in' then 'checked_in' else 'checked_out' end,
    v_rp.id, null,
    jsonb_build_object(
      'display_name', v_rp.display_name,
      'from_status', v_rp.attendance_status,
      'to_status', v_target,
      'in_active_match', v_in_match,
      'source', 'rally'
    )
  );

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_set_player_attendance',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'rally_player_id', v_rp.id, 'status', v_target)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_toggle_player(p_rally_player_id uuid, p_is_active boolean)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return public.rally_set_player_attendance(
    p_rally_player_id,
    case when coalesce(p_is_active, true) then 'checked_in' else 'offline' end
  );
end;
$$;

create or replace function public.rally_add_player(
  p_open_play_id uuid,
  p_input jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_rs public.open_play_rally_sessions;
  v_reg_json jsonb;
  v_reg_id uuid;
  v_member_id uuid;
  v_guest_name text;
  v_payment_method text;
  v_amount numeric;
  v_allow_over boolean;
  v_checked_in boolean;
  v_rp_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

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
  if v_rs.status = 'completed' then
    raise exception 'Rally session has ended; restart settings to add players' using errcode = '22023';
  end if;

  v_member_id := case
    when btrim(coalesce(p_input ->> 'member_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then btrim(p_input ->> 'member_id')::uuid
    else null
  end;
  v_guest_name := nullif(private.tidy_name(p_input ->> 'guest_name'), '');
  v_payment_method := coalesce(nullif(lower(btrim(coalesce(p_input ->> 'payment_method', ''))), ''), 'comped');
  v_amount := case
    when p_input ? 'amount' and nullif(btrim(coalesce(p_input ->> 'amount', '')), '') is not null
      then (p_input ->> 'amount')::numeric
    else null
  end;
  v_allow_over := coalesce((p_input ->> 'allow_over_capacity')::boolean, false);
  v_checked_in := coalesce((p_input ->> 'checked_in')::boolean, true);

  v_reg_json := public.staff_add_open_play_walk_in(
    p_open_play_id,
    v_member_id,
    v_guest_name,
    v_payment_method,
    v_amount,
    v_allow_over
  );
  v_reg_id := (v_reg_json ->> 'id')::uuid;

  perform private.rally_sync_players_internal(v_rs.id, v_op.id);

  if not v_checked_in and v_reg_id is not null then
    select rp.id into v_rp_id
    from public.open_play_rally_players rp
    where rp.rally_session_id = v_rs.id and rp.registration_id = v_reg_id;

    if v_rp_id is not null then
      return public.rally_set_player_attendance(v_rp_id, 'offline');
    end if;
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_edit_player(
  p_rally_player_id uuid,
  p_display_name text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_rp public.open_play_rally_players;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_clean text := private.tidy_name(p_display_name);
  v_nick text;
  v_vis text;
  v_pub text;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if char_length(v_clean) < 1 or char_length(v_clean) > 80 then
    raise exception 'Player name must be between 1 and 80 characters' using errcode = '22023';
  end if;

  select * into v_rp from public.open_play_rally_players rp where rp.id = p_rally_player_id for update;
  if not found then
    raise exception 'Player not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_rp.rally_session_id;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;

  if v_rp.display_name = v_clean then
    return private.rally_payload(v_op.id, false);
  end if;

  if v_rp.user_id is not null then
    select p.nickname, p.open_play_roster_visibility into v_nick, v_vis
    from public.profiles p where p.id = v_rp.user_id;
  end if;
  v_pub := private.public_roster_display_name(v_clean, v_nick, coalesce(v_vis, 'display_name'));

  update public.open_play_rally_players
  set
    display_name = v_clean,
    public_display_name = v_pub,
    updated_at = now()
  where id = v_rp.id;

  -- Keep Door Desk guest_name in sync for walk-in guests.
  if v_rp.member_id is null and v_rp.registration_id is not null then
    perform set_config('rally.skip_reg_trigger', '1', true);
    update public.open_play_registrations
    set guest_name = v_clean,
        updated_at = now()
    where id = v_rp.registration_id;
    perform set_config('rally.skip_reg_trigger', '0', true);
  end if;

  perform private.rally_log_audit(
    v_op.club_id, v_rs.id, v_op.id, 'player_edited',
    v_rp.id, null,
    jsonb_build_object('old_name', v_rp.display_name, 'new_name', v_clean, 'source', 'rally')
  );

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_edit_player',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'rally_player_id', v_rp.id)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_remove_player(
  p_rally_player_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_rp public.open_play_rally_players;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_reg public.open_play_registrations;
  v_reason text := coalesce(nullif(left(private.tidy_name(p_reason), 200), ''), 'Removed by host');
  v_had_paid boolean := false;
  v_fee numeric := 0;
  v_in_match boolean;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select * into v_rp from public.open_play_rally_players rp where rp.id = p_rally_player_id for update;
  if not found then
    raise exception 'Player not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_rp.rally_session_id for update;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id for update;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;

  -- Idempotent: already removed
  if v_rp.attendance_status = 'removed' then
    return private.rally_payload(v_op.id, false);
  end if;

  v_in_match := private.rally_player_in_active_match(v_rs.id, v_rp.id);

  if v_rp.registration_id is not null then
    select * into v_reg from public.open_play_registrations r where r.id = v_rp.registration_id for update;
    if found then
      v_fee := coalesce(v_reg.fee_amount, 0);
      v_had_paid := v_fee > 0
        and (
          v_reg.transaction_id is not null
          or v_reg.payment_submitted_at is not null
          or (coalesce(v_reg.is_walk_in, false) and coalesce(v_reg.door_payment_method, '') <> 'comped')
        );

      perform set_config('rally.skip_reg_trigger', '1', true);
      update public.open_play_registrations
      set status = 'cancelled',
          decision_reason = v_reason,
          waitlist_position = null,
          hold_expires_at = null,
          offer_expires_at = null,
          checked_in_at = null,
          checked_in_by = null,
          updated_at = now()
      where id = v_reg.id;
      perform private.sweep_open_play_registrations(v_op.id);
      perform set_config('rally.skip_reg_trigger', '0', true);
    end if;
  end if;

  -- Keep the rally_players row so completed games and standings stay intact.
  update public.open_play_rally_players
  set
    attendance_status = 'removed',
    is_active = false,
    removed_at = now(),
    removed_reason = v_reason,
    updated_at = now()
  where id = v_rp.id;

  perform private.rally_log_audit(
    v_op.club_id, v_rs.id, v_op.id, 'player_removed',
    v_rp.id, null,
    jsonb_build_object(
      'display_name', v_rp.display_name,
      'reason', v_reason,
      'had_paid', v_had_paid,
      'fee_amount', v_fee,
      'in_active_match', v_in_match,
      'source', 'rally'
    )
  );

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_remove_player',
      v_op.club_id,
      jsonb_build_object('open_play_id', v_op.id, 'rally_player_id', v_rp.id, 'had_paid', v_had_paid)
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

create or replace function public.rally_swap_match_player(
  p_match_id uuid,
  p_out_player_id uuid,
  p_in_player_id uuid,
  p_mark_out_offline boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_m public.open_play_rally_matches;
  v_rs public.open_play_rally_sessions;
  v_op public.open_plays;
  v_out public.open_play_rally_players;
  v_in public.open_play_rally_players;
  v_side text;
  v_new_a uuid[];
  v_new_b uuid[];
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select * into v_m from public.open_play_rally_matches m where m.id = p_match_id for update;
  if not found then
    raise exception 'Match not found' using errcode = 'P0002';
  end if;
  select * into v_rs from public.open_play_rally_sessions rs where rs.id = v_m.rally_session_id for update;
  select * into v_op from public.open_plays op where op.id = v_rs.open_play_id;
  if not private.can_manage_open_play_session(v_op.club_id, v_op.id, v_op.venue_id) then
    raise exception 'You do not have permission to run Rally for this session' using errcode = '42501';
  end if;

  if v_m.status <> 'playing' then
    raise exception 'Players can only be swapped during an active game' using errcode = '22023';
  end if;

  if p_out_player_id = any(v_m.team_a_player_ids) then
    v_side := 'a';
  elsif p_out_player_id = any(v_m.team_b_player_ids) then
    v_side := 'b';
  else
    raise exception 'Outgoing player is not in this game' using errcode = '22023';
  end if;

  -- Idempotent no-op if swapping a player with themselves.
  if p_out_player_id = p_in_player_id then
    return private.rally_payload(v_op.id, false);
  end if;

  -- Lock both player rows in deterministic id order to prevent deadlocks.
  perform 1
  from public.open_play_rally_players rp
  where rp.id in (p_out_player_id, p_in_player_id)
  order by rp.id
  for update;

  select * into v_out from public.open_play_rally_players rp where rp.id = p_out_player_id;
  select * into v_in from public.open_play_rally_players rp
  where rp.id = p_in_player_id and rp.rally_session_id = v_rs.id;

  if not found then
    raise exception 'Replacement player must belong to this Rally session' using errcode = '22023';
  end if;
  if v_in.attendance_status <> 'checked_in' then
    raise exception 'Replacement player must be Checked in' using errcode = '22023';
  end if;
  if p_in_player_id = any(v_m.team_a_player_ids || v_m.team_b_player_ids) then
    raise exception 'Replacement player is already in this game' using errcode = '22023';
  end if;
  if exists (
    select 1
    from public.open_play_rally_matches om
    where om.rally_session_id = v_rs.id
      and om.status = 'playing'
      and om.id <> v_m.id
      and (
        p_in_player_id = any(om.team_a_player_ids)
        or p_in_player_id = any(om.team_b_player_ids)
      )
  ) then
    raise exception 'Replacement player is already in another active game' using errcode = '22023';
  end if;

  if v_side = 'a' then
    v_new_a := array_replace(v_m.team_a_player_ids, p_out_player_id, p_in_player_id);
    v_new_b := v_m.team_b_player_ids;
  else
    v_new_a := v_m.team_a_player_ids;
    v_new_b := array_replace(v_m.team_b_player_ids, p_out_player_id, p_in_player_id);
  end if;

  update public.open_play_rally_matches
  set
    team_a_player_ids = v_new_a,
    team_b_player_ids = v_new_b
  where id = v_m.id;

  if coalesce(p_mark_out_offline, false) and v_out.id is not null and v_out.attendance_status = 'checked_in' then
    update public.open_play_rally_players
    set
      attendance_status = 'offline',
      is_active = false,
      checked_in_at = null,
      checked_out_at = now(),
      updated_at = now()
    where id = v_out.id;

    if v_out.registration_id is not null then
      perform set_config('rally.skip_reg_trigger', '1', true);
      update public.open_play_registrations
      set checked_in_at = null,
          checked_in_by = null,
          updated_at = now()
      where id = v_out.registration_id
        and status = 'confirmed';
      perform set_config('rally.skip_reg_trigger', '0', true);
    end if;
  end if;

  perform private.rally_log_audit(
    v_op.club_id, v_rs.id, v_op.id, 'player_swapped',
    v_in.id, v_m.id,
    jsonb_build_object(
      'court_name', v_m.court_name,
      'side', v_side,
      'out_player_id', p_out_player_id,
      'out_player_name', coalesce(v_out.display_name, 'Player'),
      'in_player_id', p_in_player_id,
      'in_player_name', v_in.display_name,
      'marked_out_offline', coalesce(p_mark_out_offline, false)
    )
  );

  if private.is_platform_superadmin() then
    perform private.platform_audit(
      'open_play.rally_swap_match_player',
      v_op.club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'match_id', v_m.id,
        'out_player_id', p_out_player_id,
        'in_player_id', p_in_player_id
      )
    );
  end if;

  return private.rally_payload(v_op.id, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Privileges
-- ---------------------------------------------------------------------------

revoke all on function private.rally_log_audit(uuid, uuid, uuid, text, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.rally_player_in_active_match(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.rally_sync_on_registration_change() from public, anon, authenticated, service_role;

revoke all on function public.rally_create_matches(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_create_matches(uuid, jsonb) to authenticated;

revoke all on function public.rally_set_player_attendance(uuid, text) from public, anon, service_role;
grant execute on function public.rally_set_player_attendance(uuid, text) to authenticated;

revoke all on function public.rally_toggle_player(uuid, boolean) from public, anon, service_role;
grant execute on function public.rally_toggle_player(uuid, boolean) to authenticated;

revoke all on function public.rally_add_player(uuid, jsonb) from public, anon, service_role;
grant execute on function public.rally_add_player(uuid, jsonb) to authenticated;

revoke all on function public.rally_edit_player(uuid, text) from public, anon, service_role;
grant execute on function public.rally_edit_player(uuid, text) to authenticated;

revoke all on function public.rally_remove_player(uuid, text) from public, anon, service_role;
grant execute on function public.rally_remove_player(uuid, text) to authenticated;

revoke all on function public.rally_swap_match_player(uuid, uuid, uuid, boolean) from public, anon, service_role;
grant execute on function public.rally_swap_match_player(uuid, uuid, uuid, boolean) to authenticated;
