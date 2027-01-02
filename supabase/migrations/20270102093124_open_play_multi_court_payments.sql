-- Multi-court Open Play (PR #100) on top of the staging open play model from #105, #106, #112, #113 and #114.
--
-- What this adds, without replacing staging behaviour:
--   * public.open_play_courts: every court a session reserves. open_plays.court_id stays the first court.
--   * club_manage_save_open_play keeps its staging 18-argument signature, and gains a 19-argument
--     overload with p_court_ids uuid[] (first parameter, no default, so calls without it still resolve to the old signature). All chosen courts are reserved together in
--     public.court_allocations (all or none, naming the court that is taken). Callers that only send p_court_id
--     keep the old single-court behaviour.
--   * club_manage_create_open_play_series reads optional court_ids from its jsonb input.
--   * public.open_play_available_courts lists a venue's courts with is_available for a time range.
--   * Cancelling a session (single or series) flags paid registrations (payment sent or confirmed, amount > 0)
--     as manual_refund_required and tells those players. club_manage_mark_open_play_refunded marks one refunded.
--   * Payloads add court_ids / courts, and staff payloads add manual_refund_count and registration refund fields.
--
-- court_allocations keeps UNIQUE (source, source_id): the first court of a session is allocated with
-- source_id = open play id (as before), and each extra court is allocated with source_id = its open_play_courts.id.
-- Not applied to staging or production by this PR.

do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_registrations') is null
     or to_regclass('public.court_allocations') is null
     or to_regclass('public.open_play_series') is null
     or to_regprocedure('private.club_manage_actor(uuid)') is null
     or to_regprocedure('public.club_manage_save_open_play(uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,integer,numeric,public.skill_level,text,boolean,timestamptz,text,numeric,integer,text[],text)') is null
     or to_regprocedure('public.club_manage_cancel_open_play(uuid)') is null then
    raise exception 'Staging open play migrations through 20261226110000 are required before this migration';
  end if;
end
$$;

-- 1. Schema ---------------------------------------------------------------------------
create table if not exists public.open_play_courts (
  id uuid primary key default gen_random_uuid(),
  open_play_id uuid not null references public.open_plays (id) on delete cascade,
  club_id uuid not null references public.clubs (id) on delete cascade,
  court_id uuid not null references public.courts (id) on delete cascade,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (open_play_id, court_id)
);
create index if not exists open_play_courts_club_court_idx on public.open_play_courts (club_id, court_id);
create index if not exists open_play_courts_court_idx on public.open_play_courts (court_id);

alter table public.open_play_courts enable row level security;
revoke all on table public.open_play_courts from public, anon, authenticated;
drop policy if exists no_direct_api_access on public.open_play_courts;
create policy no_direct_api_access on public.open_play_courts
  as restrictive for all to public using (false) with check (false);

insert into public.open_play_courts (open_play_id, club_id, court_id, position)
select op.id, op.club_id, op.court_id, 0
from public.open_plays op
where op.court_id is not null and op.club_id is not null
on conflict (open_play_id, court_id) do nothing;

alter table public.open_plays
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text;

alter table public.open_play_registrations
  add column if not exists refund_status text not null default 'none',
  add column if not exists refund_flagged_at timestamptz,
  add column if not exists refunded_at timestamptz,
  add column if not exists refunded_by uuid references auth.users (id) on delete set null;

alter table public.open_play_registrations drop constraint if exists open_play_registrations_refund_status_check;
alter table public.open_play_registrations add constraint open_play_registrations_refund_status_check
  check (refund_status in ('none', 'manual_refund_required', 'refunded'));

create index if not exists open_play_registrations_refunded_by_idx on public.open_play_registrations (refunded_by);
create index if not exists open_play_registrations_refund_due_idx
  on public.open_play_registrations (club_id, open_play_id)
  where refund_status = 'manual_refund_required';

-- 2. Helpers --------------------------------------------------------------------------
create or replace function private.open_play_court_ids(p_open_play_id uuid)
returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select array_agg(opc.court_id order by opc.position, opc.created_at, opc.court_id)
       from public.open_play_courts opc where opc.open_play_id = p_open_play_id),
    (select case when op.court_id is null then array[]::uuid[] else array[op.court_id] end
       from public.open_plays op where op.id = p_open_play_id),
    array[]::uuid[]
  )
$$;

create or replace function private.open_play_courts_json(p_open_play_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by opc.position, opc.created_at, opc.court_id), '[]'::jsonb)
  from public.open_play_courts opc
  join public.courts c on c.id = opc.court_id and c.club_id = opc.club_id
  where opc.open_play_id = p_open_play_id
$$;

-- Release every allocation of a session: the primary one (source_id = session id) and extras (source_id = court row id).
create or replace function private.release_open_play_court_allocations(p_club_id uuid, p_open_play_id uuid)
returns void
language sql volatile security definer set search_path = ''
as $$
  delete from public.court_allocations ca
  where ca.club_id = p_club_id
    and ca.source = 'open_play'
    and (
      ca.source_id = p_open_play_id
      or ca.source_id in (select opc.id from public.open_play_courts opc where opc.open_play_id = p_open_play_id)
    )
$$;

-- Replace a session's courts and reservations, all or none.
create or replace function private.set_open_play_courts(
  p_club_id uuid,
  p_venue_id uuid,
  p_open_play_id uuid,
  p_court_ids uuid[],
  p_start_at timestamptz,
  p_end_at timestamptz
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_ids uuid[] := array[]::uuid[];
  v_court_id uuid;
  v_court public.courts;
  v_row_id uuid;
  v_i integer := 0;
begin
  foreach v_court_id in array coalesce(p_court_ids, array[]::uuid[]) loop
    if v_court_id is not null and not (v_court_id = any(v_ids)) then
      v_ids := array_append(v_ids, v_court_id);
    end if;
  end loop;

  perform private.release_open_play_court_allocations(p_club_id, p_open_play_id);
  delete from public.open_play_courts where open_play_id = p_open_play_id;

  foreach v_court_id in array v_ids loop
    select * into v_court from public.courts c where c.id = v_court_id and c.club_id = p_club_id;
    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court.status = 'maintenance'::public.court_status then
      raise exception '% is out of service. Pick another court.', v_court.name using errcode = '22023';
    end if;
    if p_venue_id is not null and v_court.venue_id <> p_venue_id then
      raise exception '% belongs to another location', v_court.name using errcode = '22023';
    end if;

    insert into public.open_play_courts (open_play_id, club_id, court_id, position)
    values (p_open_play_id, p_club_id, v_court_id, v_i)
    returning id into v_row_id;

    begin
      insert into public.court_allocations (
        club_id, venue_id, court_id, source, source_id, interval, status, created_by
      )
      values (
        p_club_id, coalesce(p_venue_id, v_court.venue_id), v_court_id, 'open_play',
        case when v_i = 0 then p_open_play_id else v_row_id end,
        tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
      );
    exception when exclusion_violation then
      raise exception '% is already reserved during that time. Pick another court or time.', v_court.name using errcode = '23P01';
    end;
    v_i := v_i + 1;
  end loop;

  update public.open_plays
  set court_id = v_ids[1]
  where id = p_open_play_id and club_id = p_club_id;
end;
$$;

-- Flag paid registrations of a cancelled session for a manual refund and notify those players.
create or replace function private.flag_open_play_manual_refunds(p_club_id uuid, p_open_play_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_count integer := 0;
  v_title text;
  v_venue uuid;
begin
  select op.title, op.venue_id into v_title, v_venue
  from public.open_plays op where op.id = p_open_play_id and op.club_id = p_club_id;

  with flagged as (
    update public.open_play_registrations r
    set refund_status = 'manual_refund_required',
        refund_flagged_at = now(),
        updated_at = now()
    where r.club_id = p_club_id
      and r.open_play_id = p_open_play_id
      and r.status in ('awaiting_confirmation', 'confirmed')
      and (r.payment_submitted_at is not null or r.payment_reference is not null)
      and coalesce(r.fee_amount, 0) + coalesce(r.platform_fee_php, 0) > 0
      and r.refund_status = 'none'
    returning r.member_id
  )
  select count(*)::integer into v_count from flagged;

  insert into public.notifications (club_id, venue_id, user_id, title, body)
  select distinct p_club_id, v_venue, m.user_id,
    'Manual refund for cancelled open play',
    coalesce(v_title, 'Your open play session') || ' was cancelled. Your payment is flagged for a manual refund from the club.'
  from public.open_play_registrations r
  join public.members m on m.club_id = r.club_id and m.id = r.member_id
  where r.club_id = p_club_id
    and r.open_play_id = p_open_play_id
    and r.refund_status = 'manual_refund_required'
    and m.user_id is not null;

  return v_count;
end;
$$;


-- 3. Save (create/edit) with multi-court selection -------------------------------------

drop function if exists public.club_manage_save_open_play(uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,integer,numeric,public.skill_level,text,boolean,timestamptz,text,numeric,integer,text[],text);

CREATE OR REPLACE FUNCTION public.club_manage_save_open_play(p_court_ids uuid[], p_club_id uuid, p_open_play_id uuid DEFAULT NULL::uuid, p_venue_id uuid DEFAULT NULL::uuid, p_court_id uuid DEFAULT NULL::uuid, p_title text DEFAULT NULL::text, p_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_capacity integer DEFAULT 8, p_fee numeric DEFAULT 0, p_skill_level skill_level DEFAULT 'all'::skill_level, p_notes text DEFAULT NULL::text, p_is_published boolean DEFAULT true, p_signup_deadline timestamp with time zone DEFAULT NULL::timestamp with time zone, p_eligibility text DEFAULT 'everyone'::text, p_platform_fee_php numeric DEFAULT 0, p_waitlist_offer_minutes integer DEFAULT 120, p_skill_levels text[] DEFAULT NULL::text[], p_skill_level_other text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_eligibility text := lower(btrim(coalesce(p_eligibility, 'everyone')));
  v_platform_fee numeric(10, 2) := coalesce(p_platform_fee_php, 0);
  v_offer_mins integer := coalesce(p_waitlist_offer_minutes, 120);
  v_venue_id uuid := p_venue_id;
  v_court public.courts;
  v_op public.open_plays;
  v_occupied integer;
  v_skill_levels text[];
  v_skill_level_other text;
  v_legacy_skill public.skill_level;
  v_court_ids uuid[];
  v_primary_court uuid;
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
  if p_end_at > p_start_at + interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if p_capacity is null or p_capacity < 2 or p_capacity > 64 then
    raise exception 'Capacity must be between 2 and 64' using errcode = '22023';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;
  if v_platform_fee < 0 or v_platform_fee > 10000 then
    raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
  end if;
  if v_offer_mins < 15 or v_offer_mins > 1440 then
    raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
  end if;
  if v_eligibility not in ('everyone', 'members_only') then
    raise exception 'Choose who may join: everyone or members only' using errcode = '22023';
  end if;
  if p_signup_deadline is not null and p_signup_deadline > p_end_at then
    raise exception 'Sign-up deadline must be before the session ends' using errcode = '22023';
  end if;

  select n.skill_levels, n.skill_level_other, n.legacy_skill_level
  into v_skill_levels, v_skill_level_other, v_legacy_skill
  from private.normalize_open_play_skill_levels(p_skill_levels, p_skill_level, p_skill_level_other) n;

  if p_court_ids is not null then
    select coalesce(array_agg(cid order by ord), array[]::uuid[]) into v_court_ids
    from (
      select cid, min(ord) as ord
      from unnest(p_court_ids) with ordinality as u(cid, ord)
      where cid is not null
      group by cid
    ) d;
  elsif p_court_id is not null then
    v_court_ids := array[p_court_id];
  else
    v_court_ids := array[]::uuid[];
  end if;
  v_primary_court := v_court_ids[1];

  if v_primary_court is not null then
    select * into v_court
    from public.courts c
    where c.id = v_primary_court and c.club_id = p_club_id;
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

  if p_open_play_id is null then
    if p_start_at < now() - interval '5 minutes' then
      raise exception 'Pick a start time that has not passed' using errcode = '22023';
    end if;
    insert into public.open_plays (
      club_id, venue_id, title, court_id, start_at, end_at,
      capacity, fee, skill_level, skill_levels, skill_level_other, notes, created_by,
      is_published, signup_deadline, eligibility, platform_fee_php, waitlist_offer_minutes
    )
    values (
      p_club_id, v_venue_id, v_title, v_primary_court, p_start_at, p_end_at,
      p_capacity, p_fee, v_legacy_skill, v_skill_levels, v_skill_level_other, v_notes, auth.uid(),
      coalesce(p_is_published, true), p_signup_deadline, v_eligibility, v_platform_fee, v_offer_mins
    )
    returning * into v_op;

    perform private.set_open_play_courts(p_club_id, v_venue_id, v_op.id, v_court_ids, p_start_at, p_end_at);

    perform private.club_manage_audit(
      v_actor,
      'open_play.create',
      p_club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'venue_id', v_venue_id,
        'court_id', v_primary_court,
        'title', v_title,
        'skill_levels', v_skill_levels,
        'skill_level_other', v_skill_level_other,
        'is_published', v_op.is_published,
        'eligibility', v_eligibility,
        'platform_fee_php', v_platform_fee,
        'waitlist_offer_minutes', v_offer_mins
      )
    );
  else
    select * into v_op
    from public.open_plays op
    where op.id = p_open_play_id and op.club_id = p_club_id
    for update;

    if not found then
      raise exception 'Open play session not found' using errcode = 'P0002';
    end if;

    if v_op.status not in ('open'::public.open_play_status, 'full'::public.open_play_status) then
      raise exception 'Only an upcoming session can be changed' using errcode = '22023';
    end if;
    if p_start_at is distinct from v_op.start_at and p_start_at < now() - interval '5 minutes' then
      raise exception 'Pick a start time that has not passed' using errcode = '22023';
    end if;

    perform private.sweep_open_play_registrations(v_op.id);
    v_occupied := private.open_play_occupied_count(v_op.id);
    if p_capacity < v_occupied then
      raise exception 'Player limit cannot be lower than the % places already taken or held', v_occupied using errcode = '22023';
    end if;

    update public.open_plays
    set venue_id = v_venue_id,
        court_id = v_primary_court,
        title = v_title,
        start_at = p_start_at,
        end_at = p_end_at,
        capacity = p_capacity,
        fee = p_fee,
        skill_level = v_legacy_skill,
        skill_levels = v_skill_levels,
        skill_level_other = v_skill_level_other,
        notes = v_notes,
        is_published = coalesce(p_is_published, true),
        signup_deadline = p_signup_deadline,
        eligibility = v_eligibility,
        platform_fee_php = v_platform_fee,
        waitlist_offer_minutes = v_offer_mins,
        status = case
          when status in ('open'::public.open_play_status, 'full'::public.open_play_status) then
            case when v_occupied >= p_capacity then 'full'::public.open_play_status else 'open'::public.open_play_status end
          else status
        end
    where id = v_op.id and club_id = p_club_id
    returning * into v_op;

    perform private.set_open_play_courts(p_club_id, v_venue_id, v_op.id, v_court_ids, p_start_at, p_end_at);

    perform private.sweep_open_play_registrations(v_op.id);

    perform private.club_manage_audit(
      v_actor,
      'open_play.update',
      p_club_id,
      jsonb_build_object(
        'open_play_id', v_op.id,
        'title', v_title,
        'skill_levels', v_skill_levels,
        'skill_level_other', v_skill_level_other,
        'is_published', v_op.is_published,
        'eligibility', v_eligibility,
        'platform_fee_php', v_platform_fee,
        'waitlist_offer_minutes', v_offer_mins
      )
    );
  end if;

  return (
    select elem
    from jsonb_array_elements(public.club_manage_open_plays(p_club_id, true, v_venue_id)) as elem
    where (elem ->> 'id')::uuid = v_op.id
    limit 1
  );
end;
$function$;


alter function public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) owner to postgres;
revoke all on function public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) from public, anon, service_role;
grant execute on function public.club_manage_save_open_play(uuid[], uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) to authenticated;

-- Keep the staging signature so existing callers, tests and release checks still find it.
-- A single-court caller that leaves the primary court unchanged keeps the session's extra courts.
create or replace function public.club_manage_save_open_play(p_club_id uuid, p_open_play_id uuid DEFAULT NULL::uuid, p_venue_id uuid DEFAULT NULL::uuid, p_court_id uuid DEFAULT NULL::uuid, p_title text DEFAULT NULL::text, p_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_capacity integer DEFAULT 8, p_fee numeric DEFAULT 0, p_skill_level skill_level DEFAULT 'all'::skill_level, p_notes text DEFAULT NULL::text, p_is_published boolean DEFAULT true, p_signup_deadline timestamp with time zone DEFAULT NULL::timestamp with time zone, p_eligibility text DEFAULT 'everyone'::text, p_platform_fee_php numeric DEFAULT 0, p_waitlist_offer_minutes integer DEFAULT 120, p_skill_levels text[] DEFAULT NULL::text[], p_skill_level_other text DEFAULT NULL::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_existing uuid[];
  v_ids uuid[];
begin
  if p_open_play_id is not null and exists (select 1 from public.open_plays op where op.id = p_open_play_id and op.club_id = p_club_id) then
    v_existing := private.open_play_court_ids(p_open_play_id);
    if p_court_id is not distinct from v_existing[1] then
      v_ids := v_existing;
    elsif p_court_id is null then
      v_ids := array[]::uuid[];
    else
      v_ids := array[p_court_id];
    end if;
  else
    v_ids := case when p_court_id is null then array[]::uuid[] else array[p_court_id] end;
  end if;

  return public.club_manage_save_open_play(
    p_club_id => p_club_id,
    p_open_play_id => p_open_play_id,
    p_venue_id => p_venue_id,
    p_court_id => p_court_id,
    p_title => p_title,
    p_start_at => p_start_at,
    p_end_at => p_end_at,
    p_capacity => p_capacity,
    p_fee => p_fee,
    p_skill_level => p_skill_level,
    p_notes => p_notes,
    p_is_published => p_is_published,
    p_signup_deadline => p_signup_deadline,
    p_eligibility => p_eligibility,
    p_platform_fee_php => p_platform_fee_php,
    p_waitlist_offer_minutes => p_waitlist_offer_minutes,
    p_skill_levels => p_skill_levels,
    p_skill_level_other => p_skill_level_other,
    p_court_ids => v_ids
  );
end;
$function$;

alter function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) owner to postgres;
revoke all on function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) from public, anon, service_role;
grant execute on function public.club_manage_save_open_play(uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text) to authenticated;

-- 4. Weekly series: optional court_ids in the jsonb input ----------------------------
CREATE OR REPLACE FUNCTION public.club_manage_create_open_play_series(p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_venue uuid;
  v_court uuid;
  v_court_ids uuid[];
  v_title text := private.tidy_name(p_input ->> 'title');
  v_notes text := nullif(private.tidy_name(p_input ->> 'notes'), '');
  v_start timestamptz := (p_input ->> 'start_at')::timestamptz;
  v_end timestamptz := (p_input ->> 'end_at')::timestamptz;
  v_deadline timestamptz := nullif(btrim(coalesce(p_input ->> 'signup_deadline', '')), '')::timestamptz;
  v_capacity integer := coalesce((p_input ->> 'capacity')::integer, 8);
  v_fee numeric(10, 2) := coalesce((p_input ->> 'fee')::numeric, 0);
  v_plat numeric(10, 2) := coalesce((p_input ->> 'platform_fee_php')::numeric, 0);
  v_raw_skill public.skill_level := coalesce((p_input ->> 'skill_level')::public.skill_level, 'all'::public.skill_level);
  v_raw_skill_levels text[] := case
    when jsonb_typeof(p_input -> 'skill_levels') = 'array'
      then array(select jsonb_array_elements_text(p_input -> 'skill_levels'))
    else null
  end;
  v_skill_levels text[];
  v_skill_level_other text;
  v_skill public.skill_level;
  v_elig text := coalesce(nullif(btrim(coalesce(p_input ->> 'eligibility', '')), ''), 'everyone');
  v_offer_mins integer := coalesce((p_input ->> 'waitlist_offer_minutes')::integer, 120);
  v_published boolean := coalesce((p_input ->> 'is_published')::boolean, true);
  v_weeks integer := coalesce((p_input ->> 'repeat_weeks')::integer, 0);
  v_series_id uuid;
  v_created_ids uuid[] := array[]::uuid[];
  v_op_id uuid;
  v_i integer;
  v_occ_start timestamptz;
  v_occ_end timestamptz;
  v_court_status public.court_status;
  v_explicit_venue uuid;
  v_local_start timestamp;
  v_dur_hours integer;
  v_deadline_offset interval;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  perform private.release_lapsed_holds(v_club);

  if v_weeks < 2 or v_weeks > 26 then
    raise exception 'Repeat weeks must be between 2 and 26' using errcode = '22023';
  end if;
  if v_title = '' or char_length(v_title) > 120 then
    raise exception 'Enter a session title (1 to 120 characters)' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 300 then
    raise exception 'Notes are limited to 300 characters' using errcode = '22023';
  end if;
  if v_start is null or v_end is null or v_end <= v_start then
    raise exception 'End time must be after start time' using errcode = '22023';
  end if;
  if v_end > v_start + interval '24 hours' then
    raise exception 'An open play session can last up to 24 hours' using errcode = '22023';
  end if;
  if v_start < now() - interval '5 minutes' then
    raise exception 'First session must be in the future' using errcode = '22023';
  end if;
  if v_capacity < 2 or v_capacity > 64 then
    raise exception 'Player limit must be between 2 and 64' using errcode = '22023';
  end if;
  if v_fee < 0 or v_fee > 100000 then
    raise exception 'Fee must be between 0 and 100,000 PHP' using errcode = '22023';
  end if;
  if v_plat < 0 or v_plat > 10000 then
    raise exception 'Platform fee must be between 0 and 10,000 PHP' using errcode = '22023';
  end if;
  if v_elig not in ('everyone', 'members_only') then
    raise exception 'Choose everyone or members_only' using errcode = '22023';
  end if;
  if v_offer_mins < 15 or v_offer_mins > 1440 then
    raise exception 'Waitlist offer time must be between 15 minutes and 24 hours' using errcode = '22023';
  end if;

  select n.skill_levels, n.skill_level_other, n.legacy_skill_level
  into v_skill_levels, v_skill_level_other, v_skill
  from private.normalize_open_play_skill_levels(
    v_raw_skill_levels,
    v_raw_skill,
    p_input ->> 'skill_level_other'
  ) n;

  if jsonb_typeof(p_input -> 'court_ids') = 'array' then
    select coalesce(array_agg(cid order by ord), array[]::uuid[]) into v_court_ids
    from (
      select nullif(btrim(val), '')::uuid as cid, min(ord) as ord
      from jsonb_array_elements_text(p_input -> 'court_ids') with ordinality as u(val, ord)
      where nullif(btrim(val), '') is not null
      group by nullif(btrim(val), '')::uuid
    ) d;
    v_court := v_court_ids[1];
  else
    v_court := nullif(btrim(coalesce(p_input ->> 'court_id', '')), '')::uuid;
    v_court_ids := case when v_court is null then array[]::uuid[] else array[v_court] end;
  end if;
  if v_court is not null then
    select c.venue_id, c.status into v_venue, v_court_status
    from public.courts c
    where c.club_id = v_club and c.id = v_court;
    if v_venue is null then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court_status = 'maintenance'::public.court_status then
      raise exception 'Court is currently under maintenance' using errcode = '22023';
    end if;
  end if;

  v_explicit_venue := nullif(btrim(coalesce(p_input ->> 'venue_id', '')), '')::uuid;
  if v_explicit_venue is not null then
    if not exists (
      select 1 from public.venues v
      where v.id = v_explicit_venue and v.club_id = v_club and v.is_active
    ) then
      raise exception 'Active venue not found' using errcode = 'P0002';
    end if;
    if v_venue is not null and v_venue <> v_explicit_venue then
      raise exception 'Selected court does not belong to that venue' using errcode = '22023';
    end if;
    v_venue := v_explicit_venue;
  end if;

  if v_venue is null then
    select v.id into v_venue
    from public.venues v
    where v.club_id = v_club and v.is_active
    order by v.created_at asc
    limit 1;
  end if;
  if v_venue is null then
    raise exception 'Active venue not found' using errcode = 'P0002';
  end if;

  v_local_start := v_start at time zone 'Asia/Manila';
  v_dur_hours := greatest(1, least(12, round(extract(epoch from (v_end - v_start)) / 3600.0)::integer));
  if v_deadline is not null then
    v_deadline_offset := v_start - v_deadline;
  end if;

  insert into public.open_play_series (
    club_id, venue_id, court_id, title, weekday, start_hour, duration_hours,
    capacity, fee, platform_fee_php, skill_level, skill_levels, skill_level_other, eligibility,
    waitlist_offer_minutes, notes, is_published, session_count, created_by
  )
  values (
    v_club, v_venue, v_court, v_title,
    extract(dow from v_local_start)::smallint,
    extract(hour from v_local_start)::smallint,
    v_dur_hours::smallint,
    v_capacity, v_fee, v_plat, v_skill, v_skill_levels, v_skill_level_other, v_elig,
    v_offer_mins, v_notes, v_published, v_weeks::smallint, auth.uid()
  )
  returning id into v_series_id;

  for v_i in 0..(v_weeks - 1) loop
    v_occ_start := v_start + make_interval(days => v_i * 7);
    v_occ_end := v_end + make_interval(days => v_i * 7);

    insert into public.open_plays (
      club_id, venue_id, court_id, series_id, title,
      start_at, end_at, capacity, fee, platform_fee_php,
      skill_level, skill_levels, skill_level_other, status, notes, is_published, signup_deadline,
      eligibility, waitlist_offer_minutes, created_by
    )
    values (
      v_club, v_venue, v_court, v_series_id, v_title,
      v_occ_start,
      v_occ_end,
      v_capacity, v_fee, v_plat,
      v_skill, v_skill_levels, v_skill_level_other, 'open'::public.open_play_status, v_notes, v_published,
      case when v_deadline is not null then v_occ_start - v_deadline_offset else null end,
      v_elig, v_offer_mins, auth.uid()
    )
    returning id into v_op_id;

    begin
      perform private.set_open_play_courts(v_club, v_venue, v_op_id, v_court_ids, v_occ_start, v_occ_end);
    exception when exclusion_violation or sqlstate '22023' or sqlstate 'P0002' then
      raise exception 'Court conflict on week % — %.', v_i + 1, sqlerrm using errcode = '23P01';
    end;

    v_created_ids := array_append(v_created_ids, v_op_id);
  end loop;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.series_create',
      v_club,
      jsonb_build_object('series_id', v_series_id, 'created_count', v_weeks)
    );
  end if;

  return jsonb_build_object(
    'series_id', v_series_id,
    'created_count', v_weeks,
    'session_ids', to_jsonb(v_created_ids)
  );
end;
$function$;


-- 5. Cancel: release every reserved court and flag paid registrations for manual refund --
CREATE OR REPLACE FUNCTION public.club_manage_cancel_open_play(p_open_play_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_op public.open_plays;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = v_club
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  if v_op.status = 'cancelled'::public.open_play_status then
    return jsonb_build_object(
      'id', v_op.id,
      'status', 'cancelled'
    );
  end if;

  if v_op.status not in ('open'::public.open_play_status, 'full'::public.open_play_status) or v_op.end_at <= now() then
    raise exception 'This session has already ended, so it cannot be cancelled' using errcode = '22023';
  end if;

  update public.open_plays
  set status = 'cancelled'::public.open_play_status,
      is_published = false,
      cancelled_at = now()
  where id = v_op.id and club_id = v_club;

  perform private.release_open_play_court_allocations(v_club, v_op.id);

  -- Notify members whose active spot/hold/waitlist is affected before cancelling holds/offers.
  insert into public.notifications (club_id, venue_id, user_id, title, body)
  select distinct
    v_club,
    v_op.venue_id,
    m.user_id,
    'Open play cancelled',
    v_op.title || ' has been cancelled by the club.'
  from public.open_play_registrations r
  join public.members m on m.club_id = v_club and m.id = r.member_id
  where r.club_id = v_club
    and r.open_play_id = v_op.id
    and r.status in ('confirmed', 'awaiting_confirmation', 'holding', 'offered', 'waitlisted')
    and m.user_id is not null;

  update public.open_play_registrations
  set status = 'cancelled',
      hold_expires_at = null,
      offer_expires_at = null,
      waitlist_position = null,
      decision_reason = 'Session cancelled by club',
      updated_at = now()
  where club_id = v_club
    and open_play_id = v_op.id
    and status in ('holding', 'offered', 'waitlisted');

  perform private.flag_open_play_manual_refunds(v_club, v_op.id);

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.cancel',
      v_club,
      jsonb_build_object('open_play_id', v_op.id, 'title', v_op.title)
    );
  end if;

  return jsonb_build_object(
    'id', v_op.id,
    'status', 'cancelled'
  );
end;
$function$;


-- 6. Delete: release every reserved court ---------------------------------------------
CREATE OR REPLACE FUNCTION public.club_manage_delete_open_play(p_open_play_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_op public.open_plays;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = v_club
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.open_play_registrations r
    where r.club_id = v_club and r.open_play_id = v_op.id
  )
  or exists (
    select 1 from public.open_play_signups s
    where s.club_id = v_club and s.open_play_id = v_op.id
  )
  or exists (
    select 1
    from public.open_play_rally_matches rm
    join public.open_play_rally_sessions rs
      on rs.club_id = rm.club_id and rs.id = rm.rally_session_id
    where rs.club_id = v_club and rs.open_play_id = v_op.id
  ) then
    raise exception 'This session already has player registrations or game history. Cancel it instead.' using errcode = '22023';
  end if;

  perform private.release_open_play_court_allocations(v_club, v_op.id);

  delete from public.open_plays
  where id = v_op.id and club_id = v_club;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.delete',
      v_club,
      jsonb_build_object('open_play_id', v_op.id, 'title', v_op.title)
    );
  end if;

  return jsonb_build_object(
    'id', v_op.id,
    'deleted', true
  );
end;
$function$;


-- 7. Series cancel: release every reserved court and flag refunds ----------------------
CREATE OR REPLACE FUNCTION public.club_manage_cancel_open_play_series(p_series_id uuid, p_from_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_cutoff timestamptz := coalesce(p_from_start_at, now());
  v_cancelled_ids uuid[] := array[]::uuid[];
  v_cancelled integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  if not exists (
    select 1 from public.open_play_series s where s.id = p_series_id and s.club_id = v_club
  ) then
    raise exception 'Recurring series not found' using errcode = 'P0002';
  end if;

  with updated as (
    update public.open_plays op
    set status = 'cancelled'::public.open_play_status
    where op.club_id = v_club
      and op.series_id = p_series_id
      and op.start_at >= v_cutoff
      and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
    returning op.id
  )
  select coalesce(array_agg(id), array[]::uuid[]), count(*)::integer
  into v_cancelled_ids, v_cancelled
  from updated;

  if array_length(v_cancelled_ids, 1) is not null then
    declare
      v_cancelled_id uuid;
    begin
      foreach v_cancelled_id in array v_cancelled_ids loop
        perform private.release_open_play_court_allocations(v_club, v_cancelled_id);
        perform private.flag_open_play_manual_refunds(v_club, v_cancelled_id);
      end loop;
    end;
  end if;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.series_cancel',
      v_club,
      jsonb_build_object('series_id', p_series_id, 'cancelled_count', v_cancelled)
    );
  end if;

  return jsonb_build_object(
    'series_id', p_series_id,
    'cancelled_count', v_cancelled
  );
end;
$function$;


-- 8. Available courts for a venue and time range ---------------------------------------
create or replace function public.open_play_available_courts(
  p_club_id uuid,
  p_venue_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_exclude_open_play_id uuid default null
)
returns table (
  id uuid,
  club_id uuid,
  venue_id uuid,
  name text,
  court_type text,
  status public.court_status,
  hourly_rate numeric,
  member_rate numeric,
  is_available boolean
)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    if p_club_id is null or not exists (select 1 from public.clubs c where c.id = p_club_id) then
      raise exception 'Club not found' using errcode = 'P0002';
    end if;
  elsif p_club_id is distinct from private.current_club_id()
     or private.current_club_role(p_club_id) is null
     or private.current_club_role(p_club_id) not in ('admin'::public.user_role, 'staff'::public.user_role) then
    raise exception 'Staff or admin access required' using errcode = '42501';
  end if;
  if p_venue_id is null or p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'Choose a valid location and time range' using errcode = '22023';
  end if;

  perform private.release_lapsed_holds(p_club_id);

  return query
  select
    c.id, c.club_id, c.venue_id, c.name, c.court_type::text, c.status, c.hourly_rate, c.member_rate,
    (
      c.status <> 'maintenance'::public.court_status
      and not exists (
        select 1
        from public.court_allocations ca
        where ca.club_id = p_club_id
          and ca.court_id = c.id
          and ca.status in ('held', 'reserved', 'playing')
          and ca.interval && tstzrange(p_start_at, p_end_at, '[)')
          and not (
            p_exclude_open_play_id is not null
            and ca.source = 'open_play'
            and (
              ca.source_id = p_exclude_open_play_id
              or ca.source_id in (select opc.id from public.open_play_courts opc where opc.open_play_id = p_exclude_open_play_id)
            )
          )
      )
    ) as is_available
  from public.courts c
  where c.club_id = p_club_id
    and c.venue_id = p_venue_id
  order by c.name asc, c.id asc;
end;
$$;

-- 9. Mark a flagged manual refund as done (club admin or audited superadmin) -------------
create or replace function public.club_manage_mark_open_play_refunded(p_registration_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_reg public.open_play_registrations;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
  else
    v_club := private.current_club_id();
    if v_club is null or private.current_club_role(v_club) is distinct from 'admin'::public.user_role then
      raise exception 'Club admin access required' using errcode = '42501';
    end if;
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id and r.club_id = v_club
  for update;
  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;
  if v_reg.refund_status = 'refunded' then
    return private.open_play_staff_registration_json(v_reg.id);
  end if;
  if v_reg.refund_status <> 'manual_refund_required' then
    raise exception 'This registration is not flagged for a manual refund' using errcode = '22023';
  end if;

  update public.open_play_registrations
  set refund_status = 'refunded',
      refunded_at = now(),
      refunded_by = auth.uid(),
      updated_at = now()
  where id = v_reg.id;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.refund_marked',
      v_club,
      jsonb_build_object('registration_id', v_reg.id, 'open_play_id', v_reg.open_play_id)
    );
  else
    perform private.club_manage_audit(
      'admin',
      'open_play.refund_marked',
      v_club,
      jsonb_build_object('registration_id', v_reg.id, 'open_play_id', v_reg.open_play_id)
    );
  end if;

  return private.open_play_staff_registration_json(v_reg.id);
end;
$$;

-- 10. Payloads: court_ids / courts, refund fields, manual_refund_count -----------------

CREATE OR REPLACE FUNCTION private.open_play_registration_json(p_reg_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', r.id,
    'club_id', r.club_id,
    'venue_id', r.venue_id,
    'open_play_id', r.open_play_id,
    'member_id', r.member_id,
    'guest_name', r.guest_name,
    'is_walk_in', r.is_walk_in,
    'is_over_capacity', r.is_over_capacity,
    'door_payment_method', r.door_payment_method,
    'checked_in_at', r.checked_in_at,
    'status', r.status,
    'fee_amount', r.fee_amount,
    'platform_fee_php', r.platform_fee_php,
    'hold_expires_at', r.hold_expires_at,
    'offer_expires_at', r.offer_expires_at,
    'payment_method_id', r.payment_method_id,
    'payment_reference', r.payment_reference,
    'payment_proof_path', p.id::text,
    'payment_submitted_at', r.payment_submitted_at,
    'confirm_by', r.confirm_by,
    'confirmed_at', r.confirmed_at,
    'decision_reason', r.decision_reason,
    'transaction_id', r.transaction_id,
    'waitlist_position', r.waitlist_position,
    'refund_status', r.refund_status,
    'refund_flagged_at', r.refund_flagged_at,
    'refunded_at', r.refunded_at,
    'created_at', r.created_at,
    'updated_at', r.updated_at
  )
  from public.open_play_registrations r
  left join public.event_payment_proofs p on p.open_play_registration_id = r.id
  where r.id = p_reg_id;
$function$;

CREATE OR REPLACE FUNCTION public.club_manage_open_plays(p_club_id uuid, p_include_past boolean DEFAULT true, p_venue_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_include_past boolean := coalesce(p_include_past, true);
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_role public.user_role := null;
  v_op_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_is_superadmin then
    if p_club_id is null or not exists (select 1 from public.clubs c where c.id = p_club_id) then
      raise exception 'Club not found' using errcode = 'P0002';
    end if;
  else
    if p_club_id is null or p_club_id is distinct from private.current_club_id() then
      raise exception 'Only club staff, admins, or the Brinely superadmin can manage open play' using errcode = '42501';
    end if;
    v_role := private.current_club_role(p_club_id);
    if v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
      raise exception 'Only club staff, admins, or the Brinely superadmin can manage open play' using errcode = '42501';
    end if;
  end if;

  for v_op_id in
    select distinct r.open_play_id
    from public.open_play_registrations r
    where r.club_id = p_club_id
      and (p_venue_id is null or r.venue_id = p_venue_id)
      and (
        (r.status = 'holding' and r.hold_expires_at is not null and r.hold_expires_at <= now())
        or (r.status = 'offered' and r.offer_expires_at is not null and r.offer_expires_at <= now())
      )
  loop
    perform 1 from public.open_plays op where op.id = v_op_id and op.club_id = p_club_id for update skip locked;
    if found then
      perform private.sweep_open_play_registrations(v_op_id);
    end if;
  end loop;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', op.id,
        'club_id', op.club_id,
        'club_slug', cl.slug,
        'venue_id', op.venue_id,
        'title', op.title,
        'court_id', op.court_id,
        'court_ids', to_jsonb(private.open_play_court_ids(op.id)),
        'courts', private.open_play_courts_json(op.id),
        'cancelled_at', op.cancelled_at,
        'manual_refund_count', (
          select count(*)::integer from public.open_play_registrations rr
          where rr.club_id = op.club_id and rr.open_play_id = op.id and rr.refund_status = 'manual_refund_required'
        ),
        'start_at', op.start_at,
        'end_at', op.end_at,
        'capacity', op.capacity,
        'fee', op.fee,
        'platform_fee_php', op.platform_fee_php,
        'skill_level', op.skill_level,
        'skill_levels', op.skill_levels,
        'skill_level_other', op.skill_level_other,
        'status', case when op.status = 'open'::public.open_play_status and s.occupied_seats >= op.capacity then 'full' else op.status::text end,
        'notes', op.notes,
        'is_published', op.is_published,
        'signup_deadline', op.signup_deadline,
        'eligibility', op.eligibility,
        'waitlist_offer_minutes', op.waitlist_offer_minutes,
        'series_id', op.series_id,
        'checked_in_count', s.checked_in_count,
        'walk_in_count', s.walk_in_count,
        'created_by', op.created_by,
        'created_at', op.created_at,
        'seats_taken', s.occupied_seats,
        'confirmed_seats', s.confirmed_seats,
        'occupied_seats', s.occupied_seats,
        'waitlist_count', s.waitlist_count,
        'pending_payment_count', s.pending_payment_count,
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
        'registrations', coalesce((
          select jsonb_agg(
            private.open_play_staff_registration_json(r.id)
            order by
              case r.status
                when 'awaiting_confirmation' then 0
                when 'holding' then 1
                when 'offered' then 2
                when 'waitlisted' then 3
                when 'confirmed' then 4
                when 'rejected' then 5
                when 'expired' then 6
                else 7
              end,
              r.waitlist_position asc nulls last,
              r.created_at asc
          )
          from public.open_play_registrations r
          where r.open_play_id = op.id and r.club_id = op.club_id
        ), '[]'::jsonb),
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
      order by op.start_at asc
    )
    from public.open_plays op
    join public.clubs cl on cl.id = op.club_id
    left join public.courts c on c.id = op.court_id and c.club_id = op.club_id
    cross join lateral (
      select
        private.open_play_confirmed_count(op.id) as confirmed_seats,
        private.open_play_occupied_count(op.id) as occupied_seats,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'waitlisted') as waitlist_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'awaiting_confirmation') as pending_payment_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'confirmed' and r.checked_in_at is not null) as checked_in_count,
        (select count(*)::integer from public.open_play_registrations r where r.open_play_id = op.id and r.status = 'confirmed' and r.is_walk_in) as walk_in_count
    ) s
    where op.club_id = p_club_id
      and (p_venue_id is null or op.venue_id = p_venue_id)
      and (
        v_is_superadmin
        or v_role = 'admin'::public.user_role
        or private.can_operate_venue(p_club_id, op.venue_id)
      )
      and (
        v_include_past
        or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
      )
  ), '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_my_managed_open_plays()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', op.id,
        'club_id', op.club_id,
        'club_slug', c.slug,
        'venue_id', op.venue_id,
        'title', op.title,
        'court_id', op.court_id,
        'court_ids', to_jsonb(private.open_play_court_ids(op.id)),
        'courts', private.open_play_courts_json(op.id),
        'manual_refund_count', (
          select count(*)::integer from public.open_play_registrations rr
          where rr.club_id = op.club_id and rr.open_play_id = op.id and rr.refund_status = 'manual_refund_required'
        ),
        'start_at', op.start_at,
        'end_at', op.end_at,
        'capacity', op.capacity,
        'fee', op.fee,
        'platform_fee_php', op.platform_fee_php,
        'total_fee', coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0),
        'skill_level', op.skill_level,
        'skill_levels', op.skill_levels,
        'skill_level_other', op.skill_level_other,
        'status', op.status::text,
        'notes', op.notes,
        'is_published', op.is_published,
        'eligibility', op.eligibility,
        'waitlist_offer_minutes', op.waitlist_offer_minutes,
        'series_id', op.series_id,
        'can_confirm_payments', om.can_confirm_payments,
        'confirmed_seats', private.open_play_confirmed_count(op.id),
        'occupied_seats', private.open_play_occupied_count(op.id),
        'spots_left', greatest(op.capacity - private.open_play_occupied_count(op.id), 0),
        'checked_in_count', (
          select count(*)::integer
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
            and r.status = 'confirmed'
            and r.checked_in_at is not null
        ),
        'walk_in_count', (
          select count(*)::integer
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
            and r.status = 'confirmed'
            and r.is_walk_in
        ),
        'registrations', coalesce((
          select jsonb_agg(
            private.open_play_staff_registration_json(r.id)
            order by r.created_at asc
          )
          from public.open_play_registrations r
          where r.open_play_id = op.id
            and r.club_id = op.club_id
        ), '[]'::jsonb),
        'created_at', op.created_at
      )
      order by op.start_at asc
    )
    from public.open_play_managers om
    join public.open_plays op on op.club_id = om.club_id and op.id = om.open_play_id
    join public.clubs c on c.id = op.club_id
    where om.user_id = auth.uid()
      and op.status <> 'cancelled'::public.open_play_status
      and op.end_at >= now() - interval '24 hours'
      and (
        exists (
          select 1 from public.club_staff_roles csr
          where csr.club_id = om.club_id and csr.user_id = auth.uid() and csr.is_active
        )
        or exists (
          select 1 from public.members m
          where m.club_id = om.club_id and m.user_id = auth.uid() and m.status <> 'suspended'::public.member_status
        )
      )
  ), '[]'::jsonb);
$function$;

CREATE OR REPLACE FUNCTION private.open_play_public_payload(p_club_id uuid, p_open_play_id uuid, p_my_member_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_op public.open_plays;
  v_club jsonb;
  v_venue jsonb := null;
  v_court jsonb := null;
  v_my_reg jsonb := null;
  v_payment_methods jsonb := '[]'::jsonb;
  v_confirmed integer;
  v_occupied integer;
  v_waitlist integer;
  v_total_fee numeric(10, 2);
  v_signup_open boolean;
begin
  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = p_club_id;

  if not found or not v_op.is_published or v_op.status = 'cancelled'::public.open_play_status then
    return null;
  end if;

  select jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name)
  into v_club
  from public.clubs c
  where c.id = p_club_id;

  if v_op.venue_id is not null then
    select jsonb_build_object(
      'id', v.id,
      'name', v.name,
      'address', v.address,
      'city', v.city,
      'latitude', v.latitude,
      'longitude', v.longitude
    )
    into v_venue
    from public.venues v
    where v.club_id = p_club_id and v.id = v_op.venue_id;
  end if;

  if v_op.court_id is not null then
    select jsonb_build_object('id', c.id, 'name', c.name)
    into v_court
    from public.courts c
    where c.club_id = p_club_id and c.id = v_op.court_id;
  end if;

  v_confirmed := private.open_play_confirmed_count(v_op.id);
  v_occupied := private.open_play_occupied_count(v_op.id);

  select count(*)::integer into v_waitlist
  from public.open_play_registrations r
  where r.open_play_id = v_op.id and r.status = 'waitlisted';

  v_total_fee := coalesce(v_op.fee, 0) + coalesce(v_op.platform_fee_php, 0);
  v_signup_open := v_op.is_published
    and v_op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
    and now() < v_op.start_at
    and (v_op.signup_deadline is null or now() <= v_op.signup_deadline);

  if p_my_member_id is not null then
    select private.open_play_registration_json(r.id)
    into v_my_reg
    from public.open_play_registrations r
    where r.club_id = p_club_id
      and r.open_play_id = v_op.id
      and r.member_id = p_my_member_id
      and r.status <> 'cancelled'
    order by
      case when r.status not in ('rejected', 'expired') then 0 else 1 end,
      r.updated_at desc,
      r.created_at desc
    limit 1;
  end if;

  if p_my_member_id is not null
     and v_my_reg is not null
     and (v_my_reg ->> 'status') in ('holding', 'offered')
     and coalesce((v_my_reg ->> 'fee_amount')::numeric, 0) > 0 then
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

  return jsonb_build_object(
    'club', v_club,
    'venue', v_venue,
    'session', jsonb_build_object(
      'id', v_op.id,
      'club_id', v_op.club_id,
      'club_slug', v_club ->> 'slug',
      'venue_id', v_op.venue_id,
      'title', v_op.title,
      'court_id', v_op.court_id,
      'court', v_court,
      'court_ids', to_jsonb(private.open_play_court_ids(v_op.id)),
      'courts', private.open_play_courts_json(v_op.id),
      'start_at', v_op.start_at,
      'end_at', v_op.end_at,
      'capacity', v_op.capacity,
      'fee', v_op.fee,
      'platform_fee_php', v_op.platform_fee_php,
      'total_fee', v_total_fee,
      'skill_level', v_op.skill_level,
      'skill_levels', v_op.skill_levels,
      'skill_level_other', v_op.skill_level_other,
      'status', case
        when v_op.status = 'open'::public.open_play_status and v_occupied >= v_op.capacity then 'full'
        else v_op.status::text
      end,
      'notes', v_op.notes,
      'is_published', v_op.is_published,
      'signup_deadline', v_op.signup_deadline,
      'eligibility', v_op.eligibility,
      'waitlist_offer_minutes', v_op.waitlist_offer_minutes,
      'signup_open', v_signup_open,
      'confirmed_seats', v_confirmed,
      'occupied_seats', v_occupied,
      'seats_taken', v_occupied,
      'spots_left', greatest(v_op.capacity - v_occupied, 0),
      'waitlist_count', v_waitlist,
      'created_at', v_op.created_at
    ),
    'my_registration', v_my_reg,
    'payment_methods', v_payment_methods,
    'roster', private.open_play_public_roster_json(v_op.id, 64)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_public_open_plays(p_city text DEFAULT NULL::text, p_skill_level text DEFAULT NULL::text, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_max_fee numeric DEFAULT NULL::numeric, p_open_only boolean DEFAULT false, p_club_slug text DEFAULT NULL::text, p_limit integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with params as (
    select
      nullif(lower(btrim(coalesce(p_city, ''))), '') as city_filter,
      nullif(lower(btrim(coalesce(p_skill_level, ''))), '') as skill_filter,
      p_date_from as date_from,
      p_date_to as date_to,
      case when p_max_fee is not null and p_max_fee >= 0 then p_max_fee else null end as max_fee,
      coalesce(p_open_only, false) as open_only,
      nullif(lower(btrim(coalesce(p_club_slug, ''))), '') as club_slug,
      greatest(1, least(coalesce(p_limit, 60), 120)) as row_limit
  ),
  candidates as (
    select
      op,
      c.id as club_id,
      c.slug as club_slug,
      c.name as club_name,
      cl.path as club_logo_path,
      v.id as venue_row_id,
      v.name as venue_name,
      v.address as venue_address,
      coalesce(v.city, a.city) as resolved_city,
      v.latitude as venue_latitude,
      v.longitude as venue_longitude,
      ct.id as court_row_id,
      ct.name as court_name,
      private.open_play_confirmed_count(op.id) as confirmed_count,
      private.open_play_occupied_count(op.id) as occupied_count,
      (select count(*)::integer
       from public.open_play_registrations r
       where r.open_play_id = op.id and r.status = 'waitlisted') as waitlist_count,
      (coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0)) as total_fee,
      (op.is_published
        and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
        and now() < op.start_at
        and (op.signup_deadline is null or now() <= op.signup_deadline)) as signup_open
    from public.open_plays op
    join public.clubs c on c.id = op.club_id and c.is_active
    join public.club_accounts a on a.club_id = c.id and a.status = 'active'
    left join public.club_logos cl on cl.club_id = c.id
    left join public.venues v on v.club_id = op.club_id and v.id = op.venue_id
    left join public.courts ct on ct.club_id = op.club_id and ct.id = op.court_id
    cross join params p
    where op.is_published
      and op.status in ('open'::public.open_play_status, 'full'::public.open_play_status)
      and op.end_at >= now()
      and (p.city_filter is null or lower(btrim(coalesce(v.city, a.city, ''))) = p.city_filter)
      and (
        p.skill_filter is null
        or (
          p.skill_filter = 'all'
          and coalesce(array_length(op.skill_levels, 1), 0) = 0
          and op.skill_level = 'all'::public.skill_level
        )
        or (
          p.skill_filter <> 'all'
          and (
            p.skill_filter = any(op.skill_levels)
            or (coalesce(array_length(op.skill_levels, 1), 0) = 0 and lower(op.skill_level::text) = p.skill_filter)
          )
        )
      )
      and (p.date_from is null or (op.start_at at time zone 'Asia/Manila')::date >= p.date_from)
      and (p.date_to is null or (op.start_at at time zone 'Asia/Manila')::date <= p.date_to)
      and (p.max_fee is null or (coalesce(op.fee, 0) + coalesce(op.platform_fee_php, 0)) <= p.max_fee)
      and (p.club_slug is null or lower(c.slug) = p.club_slug)
  ),
  filtered as (
    select cand.*
    from candidates cand
    cross join params p
    where (not p.open_only or (cand.signup_open and cand.occupied_count < (cand.op).capacity))
    order by (cand.op).start_at asc, (cand.op).id asc
    limit (select row_limit from params)
  )
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'club', jsonb_build_object(
          'id', f.club_id,
          'slug', f.club_slug,
          'name', f.club_name,
          'logo_path', f.club_logo_path
        ),
        'venue', case
          when f.venue_row_id is not null then jsonb_build_object(
            'id', f.venue_row_id,
            'name', f.venue_name,
            'address', f.venue_address,
            'city', f.resolved_city,
            'latitude', f.venue_latitude,
            'longitude', f.venue_longitude
          )
          when f.resolved_city is not null then jsonb_build_object(
            'id', f.club_id,
            'name', f.club_name,
            'address', null,
            'city', f.resolved_city,
            'latitude', null,
            'longitude', null
          )
          else null
        end,
        'session', jsonb_build_object(
          'id', (f.op).id,
          'club_id', (f.op).club_id,
          'club_slug', f.club_slug,
          'venue_id', (f.op).venue_id,
          'title', (f.op).title,
          'court_id', (f.op).court_id,
          'court_ids', to_jsonb(private.open_play_court_ids((f.op).id)),
          'courts', private.open_play_courts_json((f.op).id),
          'court', case
            when f.court_row_id is not null then jsonb_build_object('id', f.court_row_id, 'name', f.court_name)
            else null
          end,
          'start_at', (f.op).start_at,
          'end_at', (f.op).end_at,
          'capacity', (f.op).capacity,
          'fee', (f.op).fee,
          'platform_fee_php', (f.op).platform_fee_php,
          'total_fee', f.total_fee,
          'skill_level', (f.op).skill_level,
          'skill_levels', (f.op).skill_levels,
          'skill_level_other', (f.op).skill_level_other,
          'status', case
            when (f.op).status = 'open'::public.open_play_status and f.occupied_count >= (f.op).capacity then 'full'
            else (f.op).status::text
          end,
          'notes', (f.op).notes,
          'is_published', (f.op).is_published,
          'signup_deadline', (f.op).signup_deadline,
          'eligibility', (f.op).eligibility,
          'waitlist_offer_minutes', (f.op).waitlist_offer_minutes,
          'signup_open', f.signup_open,
          'confirmed_seats', f.confirmed_count,
          'occupied_seats', f.occupied_count,
          'seats_taken', f.occupied_count,
          'spots_left', greatest((f.op).capacity - f.occupied_count, 0),
          'waitlist_count', f.waitlist_count,
          'created_at', (f.op).created_at
        ),
        'roster_preview', private.open_play_public_roster_json((f.op).id, 6)
      )
      order by (f.op).start_at asc, (f.op).id asc
    )
    from filtered f
  ), '[]'::jsonb);
$function$;


-- 11. Public schedule board: one row per reserved court ---------------------------------
CREATE OR REPLACE FUNCTION board.public_schedule_rows()
 RETURNS TABLE(id uuid, club_id uuid, venue_id uuid, venue_name text, court_id uuid, court_name text, kind text, title text, start_at timestamp with time zone, end_at timestamp with time zone, status text, subtitle text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select s.id, s.club_id, s.venue_id, v.name as venue_name, s.court_id, c.name as court_name,
         'session'::text as kind, 'In use'::text as title,
         s.start_at, s.end_at,
         case when s.status = 'playing' then 'playing' else 'scheduled' end::text as status,
         case when s.status = 'playing' then 'playing' else 'scheduled' end::text as subtitle
  from public.court_sessions s
  join public.courts c on c.id = s.court_id and c.club_id = s.club_id
  join public.venues v on v.id = s.venue_id and v.club_id = s.club_id
  where s.club_id = private.current_club_id()
    and s.status in ('scheduled', 'playing', 'pending_payment')
  union all
  select b.id, b.club_id, b.venue_id, v.name, b.court_id, c.name,
         'booking'::text, 'Reserved'::text,
         b.start_at, b.end_at, 'reserved'::text, 'reserved'::text
  from public.bookings b
  join public.courts c on c.id = b.court_id and c.club_id = b.club_id
  join public.venues v on v.id = b.venue_id and v.club_id = b.club_id
  where b.club_id = private.current_club_id()
    and b.session_id is null and b.status in ('pending_payment', 'confirmed')
    and not (b.status = 'pending_payment' and b.payment_submitted_at is null
             and coalesce(b.hold_expires_at <= now(), false))
  union all
  select o.id, o.club_id, o.venue_id, v.name, oc.court_id, c.name,
         'open_play'::text, 'Open play'::text,
         o.start_at, o.end_at, o.status::text, (o.capacity::text || ' seats')::text
  from public.open_plays o
  join public.venues v on v.id = o.venue_id and v.club_id = o.club_id
  left join lateral (
    select opc.court_id from public.open_play_courts opc where opc.open_play_id = o.id
    union
    select o.court_id
    where o.court_id is not null
      and not exists (select 1 from public.open_play_courts opc2 where opc2.open_play_id = o.id)
    union
    select null::uuid
    where o.court_id is null
      and not exists (select 1 from public.open_play_courts opc3 where opc3.open_play_id = o.id)
  ) oc on true
  left join public.courts c on c.id = oc.court_id and c.club_id = o.club_id
  where o.club_id = private.current_club_id() and o.status in ('open', 'full')
$function$;


-- 12. Ownership and grants --------------------------------------------------------------
alter function private.open_play_court_ids(uuid) owner to postgres;
alter function private.open_play_courts_json(uuid) owner to postgres;
alter function private.release_open_play_court_allocations(uuid, uuid) owner to postgres;
alter function private.set_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) owner to postgres;
alter function private.flag_open_play_manual_refunds(uuid, uuid) owner to postgres;
revoke all on function private.open_play_court_ids(uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_courts_json(uuid) from public, anon, authenticated, service_role;
revoke all on function private.release_open_play_court_allocations(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.set_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.flag_open_play_manual_refunds(uuid, uuid) from public, anon, authenticated, service_role;

alter function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) owner to postgres;
revoke all on function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) from public, anon, service_role;
grant execute on function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) to authenticated;

alter function public.club_manage_mark_open_play_refunded(uuid) owner to postgres;
revoke all on function public.club_manage_mark_open_play_refunded(uuid) from public, anon, service_role;
grant execute on function public.club_manage_mark_open_play_refunded(uuid) to authenticated;
