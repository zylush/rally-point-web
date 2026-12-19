-- Audited Superadmin Open Play & Tournament Management
-- Keeps superadmins strictly within /superadmin/* (selected via explicit x-club-id header or explicit p_club_id RPC parameter).
-- Every superadmin write records an entry in public.platform_audit_log.
-- private.require_club_admin() is intentionally left untouched for club business/profile/billing endpoints.

-- ---------------------------------------------------------------------------
-- 1. Prerequisites
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('private.is_platform_superadmin()') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null
     or to_regprocedure('private.club_manage_actor(uuid)') is null
     or to_regprocedure('private.require_club_admin()') is null
     or to_regprocedure('private.require_tournament_staff_or_admin()') is null
     or to_regprocedure('private.tournament_detail_payload(uuid, uuid, uuid, boolean)') is null
     or to_regprocedure('private.can_score_club_matches(uuid)') is null
     or to_regprocedure('public.get_club_leaderboard(text, text, integer)') is null then
    raise exception 'Base tournament and platform prerequisites are required before 20261218090000';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. Superadmin-aware tournament authorization & audit helpers (private)
-- ---------------------------------------------------------------------------

-- Superadmins must always pass an explicit, active x-club-id header; never fall back to a default club.
create or replace function private.require_explicit_superadmin_club()
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_headers jsonb;
  v_raw text;
  v_club uuid;
begin
  if auth.uid() is null or private.is_platform_superadmin() is not true then
    raise exception 'Platform superadmin access required' using errcode = '42501';
  end if;

  v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_raw := lower(btrim(coalesce(v_headers ->> 'x-club-id', '')));
  if v_raw = '' then
    raise exception 'Select a club first' using errcode = '42501';
  end if;

  begin
    v_club := v_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Select a club first' using errcode = '42501';
  end;

  if not exists (select 1 from public.clubs c where c.id = v_club and c.is_active) then
    raise exception 'Club not found' using errcode = 'P0002';
  end if;

  return v_club;
end;
$$;

create or replace function private.tournament_platform_audit(
  p_action text,
  p_club_id uuid,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if private.is_platform_superadmin() then
    perform private.platform_audit(p_action, p_club_id, coalesce(p_details, '{}'::jsonb));
  end if;
end;
$$;

create or replace function private.require_tournament_viewer(
  out club_id uuid,
  out is_admin_view boolean
)
returns record
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role public.user_role;
begin
  if auth.uid() is null then
    raise exception 'Sign in to view club tournaments' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    club_id := private.require_explicit_superadmin_club();
    is_admin_view := true;
    return;
  end if;

  club_id := private.current_club_id();
  if club_id is null then
    raise exception 'Sign in to view club tournaments' using errcode = '42501';
  end if;

  v_role := private.current_club_role(club_id);
  if v_role is null then
    raise exception 'You do not belong to this club' using errcode = '42501';
  end if;

  is_admin_view := (v_role = 'admin'::public.user_role);
end;
$$;

create or replace function private.require_tournament_admin(
  p_audit_action text default null,
  p_details jsonb default '{}'::jsonb
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  if private.is_platform_superadmin() then
    v_club := private.require_explicit_superadmin_club();
    if p_audit_action is not null then
      perform private.platform_audit(p_audit_action, v_club, coalesce(p_details, '{}'::jsonb));
    end if;
    return v_club;
  end if;

  return private.require_club_admin();
end;
$$;

create or replace function private.require_tournament_staff_or_admin(
  out club_id uuid,
  out role public.user_role
)
returns record
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    club_id := private.require_explicit_superadmin_club();
    role := 'admin'::public.user_role;
    return;
  end if;

  club_id := private.current_club_id();
  role := private.current_club_role(club_id);
  if club_id is null
     or role is null
     or role not in ('staff'::public.user_role, 'admin'::public.user_role) then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;
end;
$$;

create or replace function private.can_score_tournament(p_club_id uuid, p_tournament_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null
     and p_club_id is not null
     and p_tournament_id is not null
     and (
       (
         private.is_platform_superadmin()
         and lower(nullif(
           btrim(coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-club-id', '')),
           ''
         )) = p_club_id::text
         and exists (
           select 1 from public.club_tournaments t
           where t.id = p_tournament_id and t.club_id = p_club_id
         )
       )
       or private.can_score_club_matches(p_club_id)
       or (
         private.current_club_role(p_club_id) = 'staff'::public.user_role
         and exists (
           select 1 from public.club_tournament_scorers ts
           where ts.club_id = p_club_id
             and ts.tournament_id = p_tournament_id
             and ts.user_id = auth.uid()
         )
       )
     );
$$;

-- Volatile so superadmin scorer operations can record an audit entry in platform_audit_log.
create or replace function private.require_tournament_scorer(p_tournament_id uuid)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  if auth.uid() is null or p_tournament_id is null then
    raise exception 'Only club admins and designated scorers can score this tournament' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    v_club := private.require_explicit_superadmin_club();
    if not exists (
      select 1 from public.club_tournaments t
      where t.id = p_tournament_id and t.club_id = v_club
    ) then
      raise exception 'Tournament not found' using errcode = 'P0002';
    end if;
    perform private.platform_audit(
      'tournament.match_operate',
      v_club,
      jsonb_build_object('tournament_id', p_tournament_id)
    );
    return v_club;
  end if;

  v_club := private.current_club_id();
  if v_club is null or private.can_score_tournament(v_club, p_tournament_id) is not true then
    raise exception 'Only club admins and designated scorers can score this tournament' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.club_tournaments t
    where t.id = p_tournament_id and t.club_id = v_club
  ) then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;
  return v_club;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Club & Superadmin Open Play + Tournament Roster RPCs
-- ---------------------------------------------------------------------------

create or replace function public.club_manage_open_plays(
  p_club_id uuid,
  p_include_past boolean default true,
  p_venue_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_include_past boolean := coalesce(p_include_past, true);
begin
  perform private.club_manage_actor(p_club_id);

  return coalesce((
    select jsonb_agg(
      (
        select jsonb_build_object(
          'id', op.id,
          'club_id', op.club_id,
          'venue_id', op.venue_id,
          'title', op.title,
          'court_id', op.court_id,
          'start_at', op.start_at,
          'end_at', op.end_at,
          'capacity', op.capacity,
          'fee', op.fee,
          'skill_level', op.skill_level,
          'status', case when op.status = 'open'::public.open_play_status and s.seats_taken >= op.capacity then 'full' else op.status::text end,
          'notes', op.notes,
          'created_by', op.created_by,
          'created_at', op.created_at,
          'seats_taken', s.seats_taken,
          'court', case when c.id is not null then jsonb_build_object(
            'id', c.id,
            'club_id', c.club_id,
            'venue_id', c.venue_id,
            'name', c.name,
            'type', c.court_type,
            'surface', null,
            'status', c.status,
            'hourly_rate', c.hourly_rate,
            'member_rate', c.member_rate,
            'notes', null
          ) else null end,
          'signups', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', su.id,
                'club_id', su.club_id,
                'venue_id', su.venue_id,
                'open_play_id', su.open_play_id,
                'member_id', su.member_id,
                'status', su.status,
                'created_at', su.created_at,
                'member', case when m.id is not null then jsonb_build_object(
                  'id', m.id,
                  'club_id', m.club_id,
                  'member_code', m.member_code,
                  'full_name', m.full_name,
                  'status', m.status
                ) else null end
              )
              order by su.created_at asc
            )
            from public.open_play_signups su
            left join public.members m on m.id = su.member_id and m.club_id = op.club_id
            where su.open_play_id = op.id
              and su.club_id = op.club_id
              and su.status <> 'cancelled'::public.open_play_signup_status
          ), '[]'::jsonb)
        )
      )
      order by op.start_at asc
    )
    from public.open_plays op
    left join public.courts c on c.id = op.court_id and c.club_id = op.club_id
    cross join lateral (
      select count(*)::integer as seats_taken
      from public.open_play_signups su2
      where su2.open_play_id = op.id
        and su2.club_id = op.club_id
        and su2.status = 'joined'::public.open_play_signup_status
    ) s
    where op.club_id = p_club_id
      and (p_venue_id is null or op.venue_id = p_venue_id)
      and (
        v_include_past
        or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
      )
  ), '[]'::jsonb);
end;
$$;

create or replace function public.club_manage_create_open_play(
  p_club_id uuid,
  p_venue_id uuid,
  p_court_id uuid,
  p_title text,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_capacity integer,
  p_fee numeric,
  p_skill_level public.skill_level,
  p_notes text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_venue_id uuid := p_venue_id;
  v_court public.courts;
  v_op public.open_plays;
begin
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a session title (up to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 300 then
    raise exception 'Notes are limited to 300 characters' using errcode = '22023';
  end if;
  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'End time must be after start time' using errcode = '22023';
  end if;
  if p_start_at < now() - interval '5 minutes' then
    raise exception 'Pick a start time that has not passed' using errcode = '22023';
  end if;
  if p_end_at - p_start_at > interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if p_capacity is null or p_capacity < 2 or p_capacity > 64 then
    raise exception 'Capacity must be between 2 and 64' using errcode = '22023';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;

  if p_court_id is not null then
    select * into v_court
    from public.courts c
    where c.id = p_court_id and c.club_id = p_club_id;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court.status = 'maintenance'::public.court_status then
      raise exception 'This court is out of service. Pick another court.' using errcode = '22023';
    end if;
    if v_venue_id is null then
      v_venue_id := v_court.venue_id;
    elsif v_court.venue_id <> v_venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
  elsif v_venue_id is null then
    select v.id into v_venue_id
    from public.venues v
    where v.club_id = p_club_id and v.is_active
    order by v.created_at asc
    limit 1;
  end if;

  if v_venue_id is null or not exists (
    select 1 from public.venues v where v.id = v_venue_id and v.club_id = p_club_id and v.is_active
  ) then
    raise exception 'Active location not found in this club' using errcode = 'P0002';
  end if;

  perform private.release_lapsed_holds(p_club_id);

  insert into public.open_plays (
    club_id, venue_id, title, court_id, start_at, end_at,
    capacity, fee, skill_level, notes, created_by
  )
  values (
    p_club_id, v_venue_id, v_title, p_court_id, p_start_at, p_end_at,
    p_capacity, p_fee, coalesce(p_skill_level, 'all'::public.skill_level), v_notes, auth.uid()
  )
  returning * into v_op;

  if p_court_id is not null then
    begin
      insert into public.court_allocations (
        club_id, venue_id, court_id, source, source_id, interval, status, created_by
      )
      values (
        p_club_id, v_venue_id, p_court_id, 'open_play', v_op.id,
        tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
      );
    exception when exclusion_violation then
      raise exception 'That court is already reserved during that time. Pick another court or time.' using errcode = '23P01';
    end;
  end if;

  perform private.club_manage_audit(
    v_actor,
    'open_play.create',
    p_club_id,
    jsonb_build_object(
      'open_play_id', v_op.id,
      'venue_id', v_venue_id,
      'court_id', p_court_id,
      'title', v_title
    )
  );

  return (
    select elem
    from jsonb_array_elements(public.club_manage_open_plays(p_club_id, true, v_venue_id)) as elem
    where (elem ->> 'id')::uuid = v_op.id
    limit 1
  );
end;
$$;

-- PII-free club member list for admin/superadmin tournament creation & player selection.
create or replace function public.club_manage_tournament_roster(
  p_club_id uuid
)
returns table (
  id uuid,
  club_id uuid,
  member_code text,
  full_name text,
  nickname text,
  status public.member_status
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.club_manage_actor(p_club_id);
  return query
  select m.id, m.club_id, m.member_code, m.full_name, p.nickname, m.status
  from public.members m
  left join public.profiles p on p.id = m.user_id
  where m.club_id = p_club_id
  order by m.full_name asc, m.id asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Tournament read RPCs (superadmin-aware with explicit x-club-id)
-- ---------------------------------------------------------------------------

create or replace function public.list_club_tournaments(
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
    select jsonb_agg(private.tournament_summary_json(t.id) order by
      case t.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end,
      t.created_at desc,
      t.id desc
    )
    from (
      select t.id, t.status, t.created_at
      from public.club_tournaments t
      where t.club_id = v_club
        and (v_is_admin or t.status <> 'cancelled')
      order by
        case t.status when 'live' then 0 when 'setup' then 1 when 'completed' then 2 else 3 end,
        t.created_at desc,
        t.id desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_club_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_is_admin boolean;
  v_member_id uuid := null;
  v_payload jsonb;
begin
  select club_id, is_admin_view into v_club, v_is_admin from private.require_tournament_viewer();
  if p_tournament_id is null then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if not private.is_platform_superadmin() then
    select mem.id into v_member_id
    from public.members mem
    where mem.club_id = v_club and mem.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.tournament_detail_payload(
    v_club,
    p_tournament_id,
    v_member_id,
    v_is_admin
  );
  if v_payload is null then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  return v_payload || jsonb_build_object(
    'can_score', private.can_score_tournament(v_club, p_tournament_id),
    'can_manage', v_is_admin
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
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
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

create or replace function public.get_club_tournament_event(
  p_event_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_is_admin boolean;
  v_payload jsonb;
begin
  select club_id, is_admin_view into v_club, v_is_admin from private.require_tournament_viewer();
  if p_event_id is null then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;

  v_payload := private.event_detail_payload(v_club, p_event_id, v_is_admin);
  if v_payload is null then
    raise exception 'Tournament event not found' using errcode = 'P0002';
  end if;

  return v_payload || jsonb_build_object('can_manage', v_is_admin);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Staff registration review write RPCs (audited when called by superadmin)
-- ---------------------------------------------------------------------------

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
  if exists (
    select 1 from public.members m
    where m.club_id = v_club and m.user_id = auth.uid()
      and m.id in (v_reg.member_id, v_reg.partner_member_id)
  ) then
    raise exception 'Another staff member or an admin must decide your own registration' using errcode = '42501';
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

  perform private.tournament_platform_audit(
    'tournament.registration_decide',
    v_club,
    jsonb_build_object('tournament_id', v_t.id, 'registration_id', v_reg.id, 'decision', v_decision)
  );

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

  perform private.tournament_platform_audit(
    'tournament.free_agents_pair',
    v_club,
    jsonb_build_object('tournament_id', v_t.id, 'registration_id', v_r1.id)
  );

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
-- 6. Admin tournament & event RPCs (updated to private.require_tournament_admin)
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
  v_club uuid := private.require_tournament_admin();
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

  perform private.tournament_platform_audit(
    'tournament.create',
    v_club,
    jsonb_build_object('tournament_id', v_tournament_id, 'title', v_title)
  );

  return public.get_club_tournament(v_tournament_id);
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
  v_club uuid := private.require_tournament_admin();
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

  perform private.tournament_platform_audit(
    'tournament.create',
    v_club,
    jsonb_build_object('tournament_id', v_tournament_id, 'title', v_title, 'format', v_format)
  );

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
  v_club uuid := private.require_tournament_admin();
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

  perform private.tournament_platform_audit(
    'tournament.event_create',
    v_club,
    jsonb_build_object('event_id', v_event_id, 'title', v_title, 'divisions', v_ord)
  );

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
  v_club uuid := private.require_tournament_admin(
    'tournament.event_update',
    jsonb_build_object('event_id', p_event_id)
  );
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
  v_club uuid := private.require_tournament_admin();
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
  perform private.tournament_platform_audit(
    'tournament.division_add',
    v_club,
    jsonb_build_object('event_id', p_event_id, 'tournament_id', v_tid, 'label', v_label)
  );
  return public.get_club_tournament(v_tid);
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
  v_club uuid := private.require_tournament_admin(
    'tournament.players_set',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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

create or replace function public.admin_add_tournament_guest(
  p_tournament_id uuid,
  p_guest_name text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.guest_add',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.entry_remove',
    jsonb_build_object('tournament_id', p_tournament_id, 'entry_id', p_entry_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.team_upsert',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.team_remove',
    jsonb_build_object('tournament_id', p_tournament_id, 'team_id', p_team_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.seeds_reorder',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.seeds_shuffle',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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

create or replace function public.admin_generate_tournament_draw(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.draw_generate',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
begin
  perform private.build_tournament_bracket_draw(v_club, p_tournament_id);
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
  v_club uuid := private.require_tournament_admin(
    'tournament.start',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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

create or replace function public.admin_advance_pools_to_knockout(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.pools_advance',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.swiss_next_round',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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

create or replace function public.admin_complete_tournament(
  p_tournament_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.complete',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.cancel',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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

create or replace function public.admin_set_tournament_scorer(
  p_tournament_id uuid,
  p_user_id uuid,
  p_can_score boolean
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_tournament_admin(
    'tournament.scorer_set',
    jsonb_build_object('tournament_id', p_tournament_id, 'user_id', p_user_id, 'can_score', coalesce(p_can_score, false))
  );
begin
  if not exists (
    select 1 from public.club_tournaments t
    where t.id = p_tournament_id and t.club_id = v_club
  ) then
    raise exception 'Tournament not found' using errcode = 'P0002';
  end if;

  if p_user_id is null or not exists (
    select 1 from public.club_staff_roles r
    where r.club_id = v_club
      and r.user_id = p_user_id
      and r.role = 'staff'::public.user_role
      and r.is_active
  ) then
    raise exception 'Active staff member not found in this club' using errcode = 'P0002';
  end if;

  if coalesce(p_can_score, false) then
    insert into public.club_tournament_scorers (club_id, tournament_id, user_id, granted_by)
    values (v_club, p_tournament_id, p_user_id, auth.uid())
    on conflict (tournament_id, user_id) do nothing;
  else
    delete from public.club_tournament_scorers ts
    where ts.club_id = v_club and ts.tournament_id = p_tournament_id and ts.user_id = p_user_id;
  end if;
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
  v_club uuid := private.require_tournament_admin(
    'tournament.queue_player_toggle',
    jsonb_build_object('tournament_id', p_tournament_id, 'entry_id', p_entry_id, 'is_active', coalesce(p_is_active, true))
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.player_substitute',
    jsonb_build_object('tournament_id', p_tournament_id, 'team_id', p_team_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.teams_swap',
    jsonb_build_object('tournament_id', p_tournament_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.team_walkover',
    jsonb_build_object('tournament_id', p_tournament_id, 'team_id', p_team_id)
  );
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
  v_club uuid := private.require_tournament_admin(
    'tournament.registration_settings',
    jsonb_build_object('tournament_id', p_tournament_id, 'registration_open', coalesce(p_registration_open, false))
  );
  v_t public.club_tournaments;
  v_fee_mode text := lower(btrim(coalesce(p_fee_mode, 'free')));
  v_fee numeric(10, 2) := coalesce(p_entry_fee_php, 0);
  v_member_id uuid := null;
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

  if not private.is_platform_superadmin() then
    select m.id into v_member_id
    from public.members m
    where m.club_id = v_club and m.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.tournament_detail_payload(v_club, v_t.id, v_member_id, true);
  return v_payload || jsonb_build_object('can_score', true, 'can_manage', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Superadmin-aware Leaderboard RPCs
-- ---------------------------------------------------------------------------

create or replace function private.can_score_club_matches(p_club_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null
     and p_club_id is not null
     and (
       (
         private.is_platform_superadmin()
         and lower(nullif(
           btrim(coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-club-id', '')),
           ''
         )) = p_club_id::text
         and exists (
           select 1 from public.clubs c
           where c.id = p_club_id and c.is_active
         )
       )
       or private.current_club_role(p_club_id) = 'admin'::public.user_role
       or (
         private.current_club_role(p_club_id) = 'staff'::public.user_role
         and exists (
           select 1 from public.club_leaderboard_scorers s
           where s.club_id = p_club_id and s.user_id = auth.uid()
         )
       )
     );
$$;

create or replace function private.require_club_scorer()
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  if auth.uid() is null then
    raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    return private.require_explicit_superadmin_club();
  end if;

  v_club := private.current_club_id();
  if v_club is null or private.can_score_club_matches(v_club) is not true then
    raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
  end if;
  return v_club;
end;
$$;

create or replace function public.get_club_leaderboard(
  p_period text default 'month',
  p_format text default 'all',
  p_limit integer default 100
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
  v_role public.user_role;
  v_member_id uuid;
  v_payload jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sign in to view club standings' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    v_club := private.require_explicit_superadmin_club();
    v_payload := private.club_leaderboard_payload(v_club, p_period, p_format, p_limit, true, null);
    return v_payload || jsonb_build_object('can_score', private.can_score_club_matches(v_club));
  end if;

  v_club := private.current_club_id();
  if v_club is null then
    raise exception 'Sign in to view club standings' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_role is null then
    raise exception 'You do not belong to this club' using errcode = '42501';
  end if;

  select mem.id into v_member_id
  from public.members mem
  where mem.club_id = v_club and mem.user_id = auth.uid()
  limit 1;

  v_payload := private.club_leaderboard_payload(
    v_club,
    p_period,
    p_format,
    p_limit,
    v_role in ('staff'::public.user_role, 'admin'::public.user_role),
    v_member_id
  );
  return v_payload || jsonb_build_object('can_score', private.can_score_club_matches(v_club));
end;
$$;

create or replace function public.staff_record_club_match(
  p_format text,
  p_team_a uuid[],
  p_team_b uuid[],
  p_winner_side text,
  p_score_a integer default null,
  p_score_b integer default null,
  p_venue_id uuid default null,
  p_court_id uuid default null,
  p_notes text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_scorer();
  v_format text := lower(btrim(coalesce(p_format, '')));
  v_winner text := lower(btrim(coalesce(p_winner_side, '')));
  v_expected_size integer;
  v_all_players uuid[];
  v_distinct_count integer;
  v_member_count integer;
  v_venue_id uuid := p_venue_id;
  v_court_venue_id uuid;
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_match_id uuid;
begin
  if v_format not in ('doubles', 'singles') then
    raise exception 'Choose singles or doubles' using errcode = '22023';
  end if;
  if v_winner not in ('a', 'b') then
    raise exception 'Choose which team won' using errcode = '22023';
  end if;

  v_expected_size := case when v_format = 'singles' then 1 else 2 end;
  if array_ndims(p_team_a) is distinct from 1
     or array_ndims(p_team_b) is distinct from 1
     or coalesce(array_length(p_team_a, 1), 0) <> v_expected_size
     or coalesce(array_length(p_team_b, 1), 0) <> v_expected_size then
    raise exception 'Choose % player(s) per team for %', v_expected_size, v_format using errcode = '22023';
  end if;

  v_all_players := p_team_a || p_team_b;
  select count(distinct x)::integer into v_distinct_count
  from unnest(v_all_players) as t(x)
  where x is not null;
  if v_distinct_count <> (v_expected_size * 2) then
    raise exception 'Choose different players for each spot' using errcode = '22023';
  end if;

  select count(*)::integer into v_member_count
  from public.members mem
  where mem.club_id = v_club and mem.id = any(v_all_players);
  if v_member_count <> (v_expected_size * 2) then
    raise exception 'Every player must belong to this club' using errcode = '22023';
  end if;

  if (p_score_a is null) <> (p_score_b is null) then
    raise exception 'Enter scores for both teams, or leave both blank' using errcode = '22023';
  end if;
  if p_score_a is not null then
    if p_score_a < 0 or p_score_a > 99 or p_score_b < 0 or p_score_b > 99 then
      raise exception 'Scores must be between 0 and 99' using errcode = '22023';
    end if;
    if (v_winner = 'a' and p_score_a <= p_score_b) or (v_winner = 'b' and p_score_b <= p_score_a) then
      raise exception 'Winning team score must be higher than the losing team score' using errcode = '22023';
    end if;
  end if;

  if v_notes is not null and char_length(v_notes) > 200 then
    raise exception 'Notes are limited to 200 characters' using errcode = '22023';
  end if;

  if p_court_id is not null then
    select co.venue_id into v_court_venue_id
    from public.courts co
    where co.id = p_court_id and co.club_id = v_club;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_venue_id is not null and v_venue_id <> v_court_venue_id then
      raise exception 'Court belongs to another venue' using errcode = '22023';
    end if;
    v_venue_id := v_court_venue_id;
  elsif v_venue_id is not null then
    if not exists (select 1 from public.venues v where v.id = v_venue_id and v.club_id = v_club) then
      raise exception 'Venue not found in this club' using errcode = 'P0002';
    end if;
  end if;

  insert into public.club_matches (
    club_id, venue_id, court_id, format, winner_side, score_a, score_b, notes, recorded_by
  )
  values (
    v_club, v_venue_id, p_court_id, v_format, v_winner, p_score_a, p_score_b, v_notes, auth.uid()
  )
  returning id into v_match_id;

  insert into public.club_match_players (match_id, club_id, member_id, side, slot)
  select v_match_id, v_club, u.member_id, 'a', u.ord::smallint
  from unnest(p_team_a) with ordinality as u(member_id, ord)
  union all
  select v_match_id, v_club, u.member_id, 'b', u.ord::smallint
  from unnest(p_team_b) with ordinality as u(member_id, ord);

  perform private.tournament_platform_audit(
    'leaderboard.match_record',
    v_club,
    jsonb_build_object('match_id', v_match_id, 'format', v_format, 'winner_side', v_winner)
  );

  return private.club_match_json(v_match_id);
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
  v_club uuid;
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_match public.club_matches;
  v_tm public.club_tournament_matches;
begin
  if auth.uid() is null then
    raise exception 'Only club admins and designated scorers can record match results' using errcode = '42501';
  end if;

  if private.is_platform_superadmin() then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
  end if;

  if v_club is null then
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

  perform private.tournament_platform_audit(
    'leaderboard.match_void',
    v_club,
    jsonb_build_object('match_id', p_match_id, 'tournament_id', v_match.tournament_id, 'reason', v_reason)
  );
end;
$$;

create or replace function public.admin_list_leaderboard_scorers()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := case
    when private.is_platform_superadmin() then private.require_explicit_superadmin_club()
    else private.require_club_admin()
  end;
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', r.user_id,
      'full_name', coalesce(p.full_name, 'Staff'),
      'email', case when private.is_platform_superadmin() then '' else coalesce(p.email, '') end,
      'can_score', (s.user_id is not null)
    ) order by lower(coalesce(p.full_name, '')), r.user_id)
    from public.club_staff_roles r
    left join public.profiles p on p.id = r.user_id
    left join public.club_leaderboard_scorers s on s.club_id = r.club_id and s.user_id = r.user_id
    where r.club_id = v_club
      and r.role = 'staff'::public.user_role
      and r.is_active
  ), '[]'::jsonb);
end;
$$;

create or replace function public.admin_set_leaderboard_scorer(
  p_user_id uuid,
  p_can_score boolean
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := case
    when private.is_platform_superadmin() then private.require_explicit_superadmin_club()
    else private.require_club_admin()
  end;
begin
  if p_user_id is null or not exists (
    select 1 from public.club_staff_roles r
    where r.club_id = v_club
      and r.user_id = p_user_id
      and r.role = 'staff'::public.user_role
      and r.is_active
  ) then
    raise exception 'Active staff member not found in this club' using errcode = 'P0002';
  end if;

  if coalesce(p_can_score, false) then
    insert into public.club_leaderboard_scorers (club_id, user_id, granted_by)
    values (v_club, p_user_id, auth.uid())
    on conflict (club_id, user_id) do nothing;
  else
    delete from public.club_leaderboard_scorers s
    where s.club_id = v_club and s.user_id = p_user_id;
  end if;

  perform private.tournament_platform_audit(
    'leaderboard.scorer_set',
    v_club,
    jsonb_build_object('user_id', p_user_id, 'can_score', coalesce(p_can_score, false))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. Ownership, revokes & execution grants
-- ---------------------------------------------------------------------------

alter function private.require_explicit_superadmin_club() owner to postgres;
alter function private.tournament_platform_audit(text, uuid, jsonb) owner to postgres;
alter function private.require_tournament_viewer() owner to postgres;
alter function private.require_tournament_admin(text, jsonb) owner to postgres;
alter function private.require_tournament_staff_or_admin() owner to postgres;
alter function private.can_score_tournament(uuid, uuid) owner to postgres;
alter function private.require_tournament_scorer(uuid) owner to postgres;
alter function private.can_score_club_matches(uuid) owner to postgres;
alter function private.require_club_scorer() owner to postgres;

alter function public.club_manage_open_plays(uuid, boolean, uuid) owner to postgres;
alter function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) owner to postgres;
alter function public.club_manage_tournament_roster(uuid) owner to postgres;
alter function public.list_club_tournaments(integer) owner to postgres;
alter function public.get_club_tournament(uuid) owner to postgres;
alter function public.list_club_tournament_events(integer) owner to postgres;
alter function public.get_club_tournament_event(uuid) owner to postgres;
alter function public.staff_decide_tournament_registration(uuid, text, text) owner to postgres;
alter function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) owner to postgres;
alter function public.admin_create_tournament(text, text, integer, uuid, boolean, timestamptz, text, uuid[]) owner to postgres;
alter function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) owner to postgres;
alter function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) owner to postgres;
alter function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) owner to postgres;
alter function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) owner to postgres;
alter function public.admin_set_tournament_players(uuid, uuid[]) owner to postgres;
alter function public.admin_add_tournament_guest(uuid, text) owner to postgres;
alter function public.admin_remove_tournament_entry(uuid, uuid) owner to postgres;
alter function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) owner to postgres;
alter function public.admin_remove_tournament_team(uuid, uuid) owner to postgres;
alter function public.admin_reorder_tournament_seeds(uuid, uuid[]) owner to postgres;
alter function public.admin_shuffle_tournament_seeds(uuid) owner to postgres;
alter function public.admin_generate_tournament_draw(uuid) owner to postgres;
alter function public.admin_start_tournament(uuid) owner to postgres;
alter function public.admin_advance_pools_to_knockout(uuid) owner to postgres;
alter function public.admin_generate_next_swiss_round(uuid) owner to postgres;
alter function public.admin_complete_tournament(uuid) owner to postgres;
alter function public.admin_cancel_tournament(uuid) owner to postgres;
alter function public.admin_set_tournament_scorer(uuid, uuid, boolean) owner to postgres;
alter function public.admin_toggle_queue_player_active(uuid, uuid, boolean) owner to postgres;
alter function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) owner to postgres;
alter function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) owner to postgres;
alter function public.admin_set_team_walkover(uuid, uuid) owner to postgres;
alter function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) owner to postgres;
alter function public.get_club_leaderboard(text, text, integer) owner to postgres;
alter function public.staff_record_club_match(text, uuid[], uuid[], text, integer, integer, uuid, uuid, text) owner to postgres;
alter function public.staff_void_club_match(uuid, text) owner to postgres;
alter function public.admin_list_leaderboard_scorers() owner to postgres;
alter function public.admin_set_leaderboard_scorer(uuid, boolean) owner to postgres;

revoke all on function private.require_explicit_superadmin_club() from public, anon, authenticated, service_role;
revoke all on function private.tournament_platform_audit(text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.require_tournament_viewer() from public, anon, authenticated, service_role;
revoke all on function private.require_tournament_admin(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.require_tournament_staff_or_admin() from public, anon, authenticated, service_role;
revoke all on function private.can_score_tournament(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.require_tournament_scorer(uuid) from public, anon, authenticated, service_role;
revoke all on function private.can_score_club_matches(uuid) from public, anon, authenticated, service_role;
revoke all on function private.require_club_scorer() from public, anon, authenticated, service_role;

revoke all on function public.club_manage_open_plays(uuid, boolean, uuid) from public, anon, service_role;
revoke all on function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) from public, anon, service_role;
revoke all on function public.club_manage_tournament_roster(uuid) from public, anon, service_role;
revoke all on function public.list_club_tournaments(integer) from public, anon, service_role;
revoke all on function public.get_club_tournament(uuid) from public, anon, service_role;
revoke all on function public.list_club_tournament_events(integer) from public, anon, service_role;
revoke all on function public.get_club_tournament_event(uuid) from public, anon, service_role;
revoke all on function public.staff_decide_tournament_registration(uuid, text, text) from public, anon, service_role;
revoke all on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) from public, anon, service_role;
revoke all on function public.admin_create_tournament(text, text, integer, uuid, boolean, timestamptz, text, uuid[]) from public, anon, service_role;
revoke all on function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) from public, anon, service_role;
revoke all on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) from public, anon, service_role;
revoke all on function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) from public, anon, service_role;
revoke all on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) from public, anon, service_role;
revoke all on function public.admin_set_tournament_players(uuid, uuid[]) from public, anon, service_role;
revoke all on function public.admin_add_tournament_guest(uuid, text) from public, anon, service_role;
revoke all on function public.admin_remove_tournament_entry(uuid, uuid) from public, anon, service_role;
revoke all on function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) from public, anon, service_role;
revoke all on function public.admin_remove_tournament_team(uuid, uuid) from public, anon, service_role;
revoke all on function public.admin_reorder_tournament_seeds(uuid, uuid[]) from public, anon, service_role;
revoke all on function public.admin_shuffle_tournament_seeds(uuid) from public, anon, service_role;
revoke all on function public.admin_generate_tournament_draw(uuid) from public, anon, service_role;
revoke all on function public.admin_start_tournament(uuid) from public, anon, service_role;
revoke all on function public.admin_advance_pools_to_knockout(uuid) from public, anon, service_role;
revoke all on function public.admin_generate_next_swiss_round(uuid) from public, anon, service_role;
revoke all on function public.admin_complete_tournament(uuid) from public, anon, service_role;
revoke all on function public.admin_cancel_tournament(uuid) from public, anon, service_role;
revoke all on function public.admin_set_tournament_scorer(uuid, uuid, boolean) from public, anon, service_role;
revoke all on function public.admin_toggle_queue_player_active(uuid, uuid, boolean) from public, anon, service_role;
revoke all on function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) from public, anon, service_role;
revoke all on function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) from public, anon, service_role;
revoke all on function public.admin_set_team_walkover(uuid, uuid) from public, anon, service_role;
revoke all on function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) from public, anon, service_role;
revoke all on function public.get_club_leaderboard(text, text, integer) from public, anon, service_role;
revoke all on function public.staff_record_club_match(text, uuid[], uuid[], text, integer, integer, uuid, uuid, text) from public, anon, service_role;
revoke all on function public.staff_void_club_match(uuid, text) from public, anon, service_role;
revoke all on function public.admin_list_leaderboard_scorers() from public, anon, service_role;
revoke all on function public.admin_set_leaderboard_scorer(uuid, boolean) from public, anon, service_role;

grant execute on function public.club_manage_open_plays(uuid, boolean, uuid) to authenticated;
grant execute on function public.club_manage_create_open_play(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) to authenticated;
grant execute on function public.club_manage_tournament_roster(uuid) to authenticated;
grant execute on function public.list_club_tournaments(integer) to authenticated;
grant execute on function public.get_club_tournament(uuid) to authenticated;
grant execute on function public.list_club_tournament_events(integer) to authenticated;
grant execute on function public.get_club_tournament_event(uuid) to authenticated;
grant execute on function public.staff_decide_tournament_registration(uuid, text, text) to authenticated;
grant execute on function public.staff_pair_tournament_free_agents(uuid, uuid, uuid, text) to authenticated;
grant execute on function public.admin_create_tournament(text, text, integer, uuid, boolean, timestamptz, text, uuid[]) to authenticated;
grant execute on function public.admin_create_tournament_v2(text, text, integer, uuid, boolean, timestamptz, text, uuid[], text, text, integer, integer, boolean, integer, integer) to authenticated;
grant execute on function public.admin_create_tournament_event(text, uuid, timestamptz, text, jsonb) to authenticated;
grant execute on function public.admin_update_tournament_event(uuid, text, uuid, timestamptz, text) to authenticated;
grant execute on function public.admin_add_event_division(uuid, text, text, integer, text, text, boolean, integer, integer, boolean, integer, integer, text) to authenticated;
grant execute on function public.admin_set_tournament_players(uuid, uuid[]) to authenticated;
grant execute on function public.admin_add_tournament_guest(uuid, text) to authenticated;
grant execute on function public.admin_remove_tournament_entry(uuid, uuid) to authenticated;
grant execute on function public.admin_upsert_tournament_team(uuid, uuid, uuid, text, uuid) to authenticated;
grant execute on function public.admin_remove_tournament_team(uuid, uuid) to authenticated;
grant execute on function public.admin_reorder_tournament_seeds(uuid, uuid[]) to authenticated;
grant execute on function public.admin_shuffle_tournament_seeds(uuid) to authenticated;
grant execute on function public.admin_generate_tournament_draw(uuid) to authenticated;
grant execute on function public.admin_start_tournament(uuid) to authenticated;
grant execute on function public.admin_advance_pools_to_knockout(uuid) to authenticated;
grant execute on function public.admin_generate_next_swiss_round(uuid) to authenticated;
grant execute on function public.admin_complete_tournament(uuid) to authenticated;
grant execute on function public.admin_cancel_tournament(uuid) to authenticated;
grant execute on function public.admin_set_tournament_scorer(uuid, uuid, boolean) to authenticated;
grant execute on function public.admin_toggle_queue_player_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.admin_substitute_tournament_player(uuid, uuid, uuid, uuid, text) to authenticated;
grant execute on function public.admin_swap_unplayed_match_teams(uuid, uuid, uuid) to authenticated;
grant execute on function public.admin_set_team_walkover(uuid, uuid) to authenticated;
grant execute on function public.admin_update_tournament_registration_settings(uuid, boolean, timestamptz, timestamptz, integer, numeric, text, boolean, boolean) to authenticated;
grant execute on function public.get_club_leaderboard(text, text, integer) to authenticated;
grant execute on function public.staff_record_club_match(text, uuid[], uuid[], text, integer, integer, uuid, uuid, text) to authenticated;
grant execute on function public.staff_void_club_match(uuid, text) to authenticated;
grant execute on function public.admin_list_leaderboard_scorers() to authenticated;
grant execute on function public.admin_set_leaderboard_scorer(uuid, boolean) to authenticated;
