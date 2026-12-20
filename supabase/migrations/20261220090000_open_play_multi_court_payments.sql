-- Multi-court Open Play: courts & levels, paid join flow, drafts, cancellation with manual refund flagging, and public share pages.
--
-- Security & invariants:
--   * No ALTER TYPE calls: draft, skill_levels, payment_status, and refund_status use columns + CHECK constraints.
--   * Every foreign key has a covering non-partial index in matching column order.
--   * Only club admins and audited platform superadmins can create, publish, delete drafts, cancel, or mark refunds.
--   * Club staff can view open play sessions and confirm/reject player payments, but cannot create/publish/delete/cancel sessions.
--   * Publishing reserves all selected courts atomically in public.court_allocations (all or none, naming any taken court).
--   * Cancelling releases all court allocations, notifies players, and flags sent/confirmed payments for manual refund.
--   * Public share RPCs are PII-free and only expose published sessions.

-- ---------------------------------------------------------------------------
-- 1. Prerequisites
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_signups') is null
     or to_regclass('public.court_allocations') is null
     or to_regclass('public.club_payment_methods') is null
     or to_regprocedure('private.club_manage_actor(uuid)') is null
     or to_regprocedure('private.club_manage_audit(text, text, uuid, jsonb)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.current_club_id()') is null
     or to_regprocedure('private.current_club_role(uuid)') is null
     or to_regprocedure('private.can_operate_venue(uuid, uuid)') is null then
    raise exception 'Base open play, court allocation, and club management prerequisites are required before 20261220090000';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. Schema extensions: multi-court, drafts, skill levels, cancellation, payments & refunds
-- ---------------------------------------------------------------------------

alter table public.open_plays
  add column if not exists is_draft boolean not null default false,
  add column if not exists skill_levels text[] not null default array['all']::text[],
  add column if not exists skill_level_other text,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text,
  add column if not exists cancelled_by uuid references public.profiles (id) on delete set null;

update public.open_plays
set skill_levels = array[skill_level::text]
where skill_levels = array['all']::text[]
  and skill_level::text <> 'all';

alter table public.open_plays
  drop constraint if exists open_plays_skill_levels_check,
  add constraint open_plays_skill_levels_check check (
    cardinality(skill_levels) >= 1
    and skill_levels <@ array['all', 'beginner', 'novice', 'intermediate', 'advanced', 'other']::text[]
    and (not ('all' = any(skill_levels)) or cardinality(skill_levels) = 1)
    and (not ('other' = any(skill_levels)) or nullif(btrim(coalesce(skill_level_other, '')), '') is not null)
  );

alter table public.open_plays
  drop constraint if exists open_plays_skill_level_other_check,
  add constraint open_plays_skill_level_other_check check (
    skill_level_other is null or char_length(btrim(skill_level_other)) between 1 and 80
  );

alter table public.open_plays
  drop constraint if exists open_plays_cancel_reason_check,
  add constraint open_plays_cancel_reason_check check (
    cancel_reason is null or char_length(btrim(cancel_reason)) <= 300
  );

create index if not exists open_plays_cancelled_by_idx on public.open_plays (cancelled_by);

create table if not exists public.open_play_courts (
  id uuid primary key default gen_random_uuid(),
  open_play_id uuid not null references public.open_plays (id) on delete cascade,
  club_id uuid not null references public.clubs (id) on delete cascade,
  court_id uuid not null references public.courts (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (open_play_id, court_id)
);

create index if not exists open_play_courts_open_play_idx on public.open_play_courts (open_play_id);
create index if not exists open_play_courts_club_court_idx on public.open_play_courts (club_id, court_id);
create index if not exists open_play_courts_court_idx on public.open_play_courts (court_id);

insert into public.open_play_courts (open_play_id, club_id, court_id)
select op.id, op.club_id, op.court_id
from public.open_plays op
where op.court_id is not null
  and op.club_id is not null
on conflict (open_play_id, court_id) do nothing;

alter table public.open_play_courts enable row level security;
revoke all on table public.open_play_courts from public, anon, authenticated;
drop policy if exists no_direct_api_access on public.open_play_courts;
create policy no_direct_api_access on public.open_play_courts
  as restrictive for all to public using (false) with check (false);

alter table public.open_play_signups
  add column if not exists payment_status text not null default 'free',
  add column if not exists fee_amount numeric(12, 2) not null default 0,
  add column if not exists payment_method_id uuid references public.club_payment_methods (id) on delete set null,
  add column if not exists payment_reference text,
  add column if not exists payment_submitted_at timestamptz,
  add column if not exists payment_confirmed_at timestamptz,
  add column if not exists payment_confirmed_by uuid references public.profiles (id) on delete set null,
  add column if not exists payment_rejected_reason text,
  add column if not exists hold_expires_at timestamptz,
  add column if not exists confirm_by timestamptz,
  add column if not exists refund_status text not null default 'none',
  add column if not exists refund_flagged_at timestamptz,
  add column if not exists refunded_at timestamptz,
  add column if not exists refunded_by uuid references public.profiles (id) on delete set null;

alter table public.open_play_signups
  drop constraint if exists open_play_signups_payment_status_check,
  add constraint open_play_signups_payment_status_check check (
    payment_status in ('free', 'awaiting_payment', 'payment_sent', 'confirmed', 'rejected')
  );

alter table public.open_play_signups
  drop constraint if exists open_play_signups_fee_amount_check,
  add constraint open_play_signups_fee_amount_check check (fee_amount >= 0);

alter table public.open_play_signups
  drop constraint if exists open_play_signups_refund_status_check,
  add constraint open_play_signups_refund_status_check check (
    refund_status in ('none', 'manual_refund_required', 'refunded')
  );

create index if not exists open_play_signups_payment_method_idx on public.open_play_signups (payment_method_id);
create index if not exists open_play_signups_payment_confirmed_by_idx on public.open_play_signups (payment_confirmed_by);
create index if not exists open_play_signups_refunded_by_idx on public.open_play_signups (refunded_by);
create index if not exists open_play_signups_op_status_pay_idx on public.open_play_signups (open_play_id, status, payment_status);

create unique index if not exists open_play_signups_club_ref_uniq
  on public.open_play_signups (club_id, upper(payment_reference))
  where payment_reference is not null
    and payment_status in ('payment_sent', 'confirmed');

-- ---------------------------------------------------------------------------
-- 3. Private helpers
-- ---------------------------------------------------------------------------

create or replace function private.release_lapsed_open_play_holds(p_club_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  update public.open_play_signups su
  set status = 'cancelled'::public.open_play_signup_status,
      hold_expires_at = null
  where su.club_id = p_club_id
    and su.status = 'joined'::public.open_play_signup_status
    and su.payment_status = 'awaiting_payment'
    and su.payment_submitted_at is null
    and su.hold_expires_at is not null
    and su.hold_expires_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function private.normalize_open_play_levels(
  p_skill_levels text[],
  p_skill_level_other text,
  p_fallback_skill public.skill_level default 'all'::public.skill_level,
  out normalized_levels text[],
  out normalized_other text,
  out legacy_skill public.skill_level
)
returns record
language plpgsql immutable set search_path = ''
as $$
declare
  v_raw text[];
  v_clean text[] := '{}'::text[];
  v_item text;
  v_other text := nullif(btrim(coalesce(p_skill_level_other, '')), '');
begin
  v_raw := coalesce(p_skill_levels, array[coalesce(p_fallback_skill, 'all'::public.skill_level)::text]);
  if cardinality(v_raw) = 0 then
    v_raw := array[coalesce(p_fallback_skill, 'all'::public.skill_level)::text];
  end if;

  foreach v_item in array v_raw loop
    v_item := lower(btrim(coalesce(v_item, '')));
    if v_item = '' then
      continue;
    end if;
    if v_item not in ('all', 'beginner', 'novice', 'intermediate', 'advanced', 'other') then
      raise exception 'Unknown skill level: %', v_item using errcode = '22023';
    end if;
    if not (v_item = any(v_clean)) then
      v_clean := array_append(v_clean, v_item);
    end if;
  end loop;

  if cardinality(v_clean) = 0 then
    raise exception 'Choose at least one skill level or All levels' using errcode = '22023';
  end if;

  if 'all' = any(v_clean) then
    v_clean := array['all']::text[];
    v_other := null;
  elsif 'other' = any(v_clean) then
    if v_other is null then
      raise exception 'Describe the "Other" skill level' using errcode = '22023';
    end if;
    if char_length(v_other) > 80 then
      raise exception 'Custom skill level is limited to 80 characters' using errcode = '22023';
    end if;
  else
    v_other := null;
  end if;

  normalized_levels := v_clean;
  normalized_other := v_other;

  if cardinality(v_clean) = 1 and v_clean[1] in ('all', 'beginner', 'intermediate', 'advanced') then
    legacy_skill := v_clean[1]::public.skill_level;
  else
    legacy_skill := 'all'::public.skill_level;
  end if;
end;
$$;

create or replace function private.reserve_open_play_courts(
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
  v_court_id uuid;
  v_court public.courts;
  v_sorted uuid[];
begin
  if p_court_ids is null or cardinality(p_court_ids) = 0 then
    raise exception 'Choose at least one court for this session' using errcode = '22023';
  end if;

  select array_agg(distinct cid order by cid) into v_sorted
  from unnest(p_court_ids) as cid
  where cid is not null;

  if v_sorted is null or cardinality(v_sorted) = 0 then
    raise exception 'Choose at least one court for this session' using errcode = '22023';
  end if;

  perform private.release_lapsed_holds(p_club_id);
  perform private.release_lapsed_open_play_holds(p_club_id);

  foreach v_court_id in array v_sorted loop
    select * into v_court
    from public.courts c
    where c.id = v_court_id and c.club_id = p_club_id;

    if not found then
      raise exception 'Court not found in this club' using errcode = 'P0002';
    end if;
    if v_court.status = 'maintenance'::public.court_status then
      raise exception '% is out of service. Pick another court.', v_court.name using errcode = '22023';
    end if;
    if v_court.venue_id <> p_venue_id then
      raise exception '% belongs to another location', v_court.name using errcode = '22023';
    end if;

    begin
      insert into public.court_allocations (
        club_id, venue_id, court_id, source, source_id, interval, status, created_by
      )
      values (
        p_club_id, p_venue_id, v_court_id, 'open_play', p_open_play_id,
        tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
      );
    exception when exclusion_violation then
      raise exception '% is already reserved during that time. Pick another court or time.', v_court.name using errcode = '23P01';
    end;
  end loop;
end;
$$;

create or replace function private.open_play_payment_actor(
  p_club_id uuid,
  p_venue_id uuid
)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role public.user_role;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    if p_club_id is null or not exists (select 1 from public.clubs c where c.id = p_club_id) then
      raise exception 'Club not found' using errcode = 'P0002';
    end if;
    return 'platform';
  end if;
  if p_club_id is null or p_club_id is distinct from private.current_club_id() then
    raise exception 'Staff or admin access required' using errcode = '42501';
  end if;
  v_role := private.current_club_role(p_club_id);
  if v_role = 'admin'::public.user_role then
    return 'admin';
  end if;
  if v_role = 'staff'::public.user_role and private.can_operate_venue(p_club_id, p_venue_id) then
    return 'staff';
  end if;
  raise exception 'Staff or admin access required for this location' using errcode = '42501';
end;
$$;

create or replace function private.open_play_payload(
  p_open_play_id uuid,
  p_include_signups boolean default true,
  p_only_member_id uuid default null
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', op.id,
    'club_id', op.club_id,
    'club_slug', cl.slug,
    'club_name', cl.name,
    'venue_id', op.venue_id,
    'venue_name', v.name,
    'title', op.title,
    'court_id', coalesce(op.court_id, first_court.id),
    'court_ids', coalesce(court_list.ids, '[]'::jsonb),
    'courts', coalesce(court_list.items, '[]'::jsonb),
    'court', first_court.item,
    'start_at', op.start_at,
    'end_at', op.end_at,
    'capacity', op.capacity,
    'fee', op.fee,
    'skill_level', op.skill_level,
    'skill_levels', to_jsonb(op.skill_levels),
    'skill_level_other', op.skill_level_other,
    'is_draft', op.is_draft,
    'status', case
      when op.status = 'open'::public.open_play_status and not op.is_draft and s.seats_taken >= op.capacity then 'full'
      else op.status::text
    end,
    'notes', op.notes,
    'cancelled_at', op.cancelled_at,
    'cancel_reason', op.cancel_reason,
    'created_by', op.created_by,
    'created_at', op.created_at,
    'seats_taken', s.seats_taken,
    'waitlist_count', s.waitlist_count,
    'pending_payment_count', s.pending_payment_count,
    'manual_refund_count', s.manual_refund_count,
    'signups', case when p_include_signups then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', su.id,
          'club_id', su.club_id,
          'venue_id', su.venue_id,
          'open_play_id', su.open_play_id,
          'member_id', su.member_id,
          'status', su.status,
          'payment_status', su.payment_status,
          'fee_amount', su.fee_amount,
          'payment_method_id', su.payment_method_id,
          'payment_reference', su.payment_reference,
          'payment_submitted_at', su.payment_submitted_at,
          'payment_confirmed_at', su.payment_confirmed_at,
          'payment_rejected_reason', su.payment_rejected_reason,
          'hold_expires_at', su.hold_expires_at,
          'confirm_by', su.confirm_by,
          'refund_status', su.refund_status,
          'refund_flagged_at', su.refund_flagged_at,
          'refunded_at', su.refunded_at,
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
        and (
          su.status <> 'cancelled'::public.open_play_signup_status
          or su.refund_status <> 'none'
          or (p_only_member_id is not null and su.member_id = p_only_member_id and su.payment_status = 'rejected')
        )
        and (p_only_member_id is null or su.member_id = p_only_member_id)
    ), '[]'::jsonb) else '[]'::jsonb end
  )
  from public.open_plays op
  join public.clubs cl on cl.id = op.club_id
  left join public.venues v on v.id = op.venue_id and v.club_id = op.club_id
  left join lateral (
    select
      jsonb_agg(c.id order by c.name asc, c.id asc) as ids,
      jsonb_agg(
        jsonb_build_object(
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
        )
        order by c.name asc, c.id asc
      ) as items
    from (
      select c.id, c.club_id, c.venue_id, c.name, c.court_type, c.status, c.hourly_rate, c.member_rate
      from public.open_play_courts opc
      join public.courts c on c.id = opc.court_id and c.club_id = op.club_id
      where opc.open_play_id = op.id
      union
      select c.id, c.club_id, c.venue_id, c.name, c.court_type, c.status, c.hourly_rate, c.member_rate
      from public.courts c
      where c.id = op.court_id
        and c.club_id = op.club_id
        and not exists (select 1 from public.open_play_courts opc2 where opc2.open_play_id = op.id)
    ) c
  ) court_list on true
  left join lateral (
    select
      (court_list.items -> 0 ->> 'id')::uuid as id,
      court_list.items -> 0 as item
  ) first_court on true
  cross join lateral (
    select
      count(*) filter (
        where su2.status = 'joined'::public.open_play_signup_status
          and su2.payment_status in ('free', 'awaiting_payment', 'payment_sent', 'confirmed')
          and not (
            su2.payment_status = 'awaiting_payment'
            and su2.payment_submitted_at is null
            and coalesce(su2.hold_expires_at <= now(), false)
          )
      )::integer as seats_taken,
      count(*) filter (
        where su2.status = 'waitlist'::public.open_play_signup_status
      )::integer as waitlist_count,
      count(*) filter (
        where su2.status = 'joined'::public.open_play_signup_status
          and su2.payment_status = 'payment_sent'
      )::integer as pending_payment_count,
      count(*) filter (
        where su2.refund_status = 'manual_refund_required'
      )::integer as manual_refund_count
    from public.open_play_signups su2
    where su2.open_play_id = op.id
      and su2.club_id = op.club_id
  ) s
  where op.id = p_open_play_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Available courts check for multi-court selection
-- ---------------------------------------------------------------------------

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
  perform private.club_manage_actor(p_club_id);
  if p_venue_id is null or p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'Choose a valid location and time range' using errcode = '22023';
  end if;

  perform private.release_lapsed_holds(p_club_id);
  perform private.release_lapsed_open_play_holds(p_club_id);

  return query
  select
    c.id,
    c.club_id,
    c.venue_id,
    c.name,
    c.court_type,
    c.status,
    c.hourly_rate,
    c.member_rate,
    (
      c.status <> 'maintenance'::public.court_status
      and not exists (
        select 1
        from public.court_allocations ca
        where ca.club_id = p_club_id
          and ca.court_id = c.id
          and ca.status in ('held', 'reserved')
          and ca.interval && tstzrange(p_start_at, p_end_at, '[)')
          and not (
            p_exclude_open_play_id is not null
            and ca.source = 'open_play'
            and ca.source_id = p_exclude_open_play_id
          )
      )
    ) as is_available
  from public.courts c
  where c.club_id = p_club_id
    and c.venue_id = p_venue_id
  order by c.name asc, c.id asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Listing, Creating, Publishing, Deleting Drafts, Cancelling & Marking Refunds
-- ---------------------------------------------------------------------------

create or replace function public.club_manage_open_plays(
  p_club_id uuid,
  p_include_past boolean default true,
  p_venue_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_include_past boolean := coalesce(p_include_past, true);
begin
  perform private.club_manage_actor(p_club_id);
  perform private.release_lapsed_open_play_holds(p_club_id);

  return coalesce((
    select jsonb_agg(private.open_play_payload(op.id, true, null) order by op.start_at asc)
    from public.open_plays op
    where op.club_id = p_club_id
      and (p_venue_id is null or op.venue_id = p_venue_id)
      and (
        v_include_past
        or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
      )
  ), '[]'::jsonb);
end;
$$;

create or replace function public.list_open_play_sessions(
  p_include_past boolean default false,
  p_venue_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_role public.user_role;
  v_member_id uuid;
  v_include_past boolean := coalesce(p_include_past, false);
begin
  if auth.uid() is null or v_club is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_role is null then
    raise exception 'You do not belong to this club' using errcode = '42501';
  end if;

  perform private.release_lapsed_open_play_holds(v_club);

  if v_role = 'admin'::public.user_role then
    return coalesce((
      select jsonb_agg(private.open_play_payload(op.id, true, null) order by op.start_at asc)
      from public.open_plays op
      where op.club_id = v_club
        and (p_venue_id is null or op.venue_id = p_venue_id)
        and (
          v_include_past
          or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
        )
    ), '[]'::jsonb);
  elsif v_role = 'staff'::public.user_role then
    return coalesce((
      select jsonb_agg(private.open_play_payload(op.id, true, null) order by op.start_at asc)
      from public.open_plays op
      where op.club_id = v_club
        and not op.is_draft
        and private.can_operate_venue(v_club, op.venue_id)
        and (p_venue_id is null or op.venue_id = p_venue_id)
        and (
          v_include_past
          or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
        )
    ), '[]'::jsonb);
  else
    select m.id into v_member_id
    from public.members m
    where m.club_id = v_club and m.user_id = auth.uid()
    limit 1;

    return coalesce((
      select jsonb_agg(private.open_play_payload(op.id, true, v_member_id) order by op.start_at asc)
      from public.open_plays op
      where op.club_id = v_club
        and not op.is_draft
        and (p_venue_id is null or op.venue_id = p_venue_id)
        and (
          v_include_past
          or (op.status <> 'cancelled'::public.open_play_status and op.end_at >= clock_timestamp() - interval '30 minutes')
        )
    ), '[]'::jsonb);
  end if;
end;
$$;

create or replace function public.club_manage_create_open_play_v2(
  p_club_id uuid,
  p_venue_id uuid,
  p_court_ids uuid[],
  p_title text,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_capacity integer,
  p_fee numeric,
  p_skill_levels text[],
  p_skill_level_other text default null,
  p_notes text default null,
  p_is_draft boolean default false
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_title text := private.tidy_name(p_title);
  v_notes text := nullif(private.tidy_name(p_notes), '');
  v_venue_id uuid := p_venue_id;
  v_levels text[];
  v_other text;
  v_legacy public.skill_level;
  v_sorted_courts uuid[];
  v_first_court uuid;
  v_court_id uuid;
  v_op public.open_plays;
  v_is_draft boolean := coalesce(p_is_draft, false);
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

  select normalized_levels, normalized_other, legacy_skill
  into v_levels, v_other, v_legacy
  from private.normalize_open_play_levels(p_skill_levels, p_skill_level_other, 'all'::public.skill_level);

  select array_agg(distinct cid order by cid) into v_sorted_courts
  from unnest(coalesce(p_court_ids, '{}'::uuid[])) as cid
  where cid is not null;

  if v_sorted_courts is null or cardinality(v_sorted_courts) = 0 then
    raise exception 'Choose at least one court for this session' using errcode = '22023';
  end if;

  v_first_court := v_sorted_courts[1];

  if v_venue_id is null then
    select c.venue_id into v_venue_id
    from public.courts c
    where c.id = v_first_court and c.club_id = p_club_id;
  end if;

  if v_venue_id is null or not exists (
    select 1 from public.venues v where v.id = v_venue_id and v.club_id = p_club_id and v.is_active
  ) then
    raise exception 'Active location not found in this club' using errcode = 'P0002';
  end if;

  -- Validate courts belong to this club & location
  foreach v_court_id in array v_sorted_courts loop
    if not exists (
      select 1 from public.courts c
      where c.id = v_court_id and c.club_id = p_club_id and c.venue_id = v_venue_id
    ) then
      raise exception 'All chosen courts must belong to the selected location' using errcode = '22023';
    end if;
  end loop;

  insert into public.open_plays (
    club_id, venue_id, title, court_id, start_at, end_at,
    capacity, fee, skill_level, skill_levels, skill_level_other,
    is_draft, notes, created_by
  )
  values (
    p_club_id, v_venue_id, v_title, v_first_court, p_start_at, p_end_at,
    p_capacity, p_fee, v_legacy, v_levels, v_other,
    v_is_draft, v_notes, auth.uid()
  )
  returning * into v_op;

  insert into public.open_play_courts (open_play_id, club_id, court_id)
  select v_op.id, p_club_id, cid
  from unnest(v_sorted_courts) as cid;

  if not v_is_draft then
    perform private.reserve_open_play_courts(
      p_club_id, v_venue_id, v_op.id, v_sorted_courts, p_start_at, p_end_at
    );
  end if;

  perform private.club_manage_audit(
    v_actor,
    case when v_is_draft then 'open_play.create_draft' else 'open_play.create' end,
    p_club_id,
    jsonb_build_object(
      'open_play_id', v_op.id,
      'venue_id', v_venue_id,
      'court_ids', v_sorted_courts,
      'skill_levels', v_levels,
      'is_draft', v_is_draft,
      'title', v_title
    )
  );

  return private.open_play_payload(v_op.id, true, null);
end;
$$;

-- Re-enable legacy single-court create_open_play_session by delegating to v2 (admin / audited superadmin only)
create or replace function public.create_open_play_session(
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
begin
  return public.club_manage_create_open_play_v2(
    p_club_id,
    p_venue_id,
    case when p_court_id is not null then array[p_court_id] else '{}'::uuid[] end,
    p_title,
    p_start_at,
    p_end_at,
    p_capacity,
    p_fee,
    array[coalesce(p_skill_level, 'all'::public.skill_level)::text],
    null,
    p_notes,
    false
  );
end;
$$;

create or replace function public.club_manage_publish_open_play(
  p_club_id uuid,
  p_open_play_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_op public.open_plays;
  v_court_ids uuid[];
begin
  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not v_op.is_draft then
    raise exception 'This session is already published' using errcode = '22023';
  end if;
  if v_op.status <> 'open'::public.open_play_status then
    raise exception 'Only open drafts can be published' using errcode = '22023';
  end if;
  if v_op.start_at < now() - interval '5 minutes' then
    raise exception 'Pick a start time that has not passed' using errcode = '22023';
  end if;

  select array_agg(opc.court_id order by opc.court_id) into v_court_ids
  from public.open_play_courts opc
  where opc.open_play_id = v_op.id and opc.club_id = p_club_id;

  perform private.reserve_open_play_courts(
    p_club_id, v_op.venue_id, v_op.id, v_court_ids, v_op.start_at, v_op.end_at
  );

  update public.open_plays
  set is_draft = false
  where id = v_op.id;

  perform private.club_manage_audit(
    v_actor,
    'open_play.publish',
    p_club_id,
    jsonb_build_object(
      'open_play_id', v_op.id,
      'venue_id', v_op.venue_id,
      'court_ids', v_court_ids,
      'title', v_op.title
    )
  );

  return private.open_play_payload(v_op.id, true, null);
end;
$$;

create or replace function public.club_manage_delete_open_play_draft(
  p_club_id uuid,
  p_open_play_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_op public.open_plays;
begin
  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not v_op.is_draft then
    raise exception 'Published sessions cannot be deleted. Cancel the session instead.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.open_play_signups su
    where su.open_play_id = v_op.id
      and su.payment_status in ('payment_sent', 'confirmed')
  ) then
    raise exception 'A session with sent or confirmed payments cannot be deleted. Cancel it instead.' using errcode = '22023';
  end if;

  delete from public.open_plays where id = v_op.id;

  perform private.club_manage_audit(
    v_actor,
    'open_play.delete_draft',
    p_club_id,
    jsonb_build_object('open_play_id', v_op.id, 'title', v_op.title)
  );
end;
$$;

create or replace function public.club_manage_cancel_open_play(
  p_club_id uuid,
  p_open_play_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_op public.open_plays;
  v_courts_released integer := 0;
  v_flagged_refunds integer := 0;
  v_notified integer := 0;
  v_su record;
begin
  if v_reason is not null and char_length(v_reason) > 300 then
    raise exception 'Cancellation reason is limited to 300 characters' using errcode = '22023';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id and op.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if v_op.is_draft then
    raise exception 'Drafts can be deleted directly instead of cancelled' using errcode = '22023';
  end if;
  if v_op.status in ('cancelled'::public.open_play_status, 'completed'::public.open_play_status) then
    raise exception 'This session is already %', v_op.status using errcode = '22023';
  end if;

  update public.open_plays
  set status = 'cancelled'::public.open_play_status,
      cancelled_at = now(),
      cancel_reason = v_reason,
      cancelled_by = auth.uid()
  where id = v_op.id;

  -- Free all reserved courts for this session
  update public.court_allocations
  set status = 'released'
  where club_id = p_club_id
    and source = 'open_play'
    and source_id = v_op.id
    and status <> 'released';
  get diagnostics v_courts_released = row_count;

  -- Flag sent/confirmed payments for manual refund, cancel all active signups, and notify players
  for v_su in
    select su.id, su.member_id, su.payment_status, su.fee_amount, su.payment_reference, m.user_id
    from public.open_play_signups su
    left join public.members m on m.id = su.member_id and m.club_id = p_club_id
    where su.open_play_id = v_op.id
      and su.club_id = p_club_id
      and su.status <> 'cancelled'::public.open_play_signup_status
    for update of su
  loop
    if v_su.payment_status in ('payment_sent', 'confirmed') then
      update public.open_play_signups
      set status = 'cancelled'::public.open_play_signup_status,
          refund_status = 'manual_refund_required',
          refund_flagged_at = now()
      where id = v_su.id;
      v_flagged_refunds := v_flagged_refunds + 1;

      if v_su.user_id is not null then
        insert into public.notifications (club_id, venue_id, user_id, title, body)
        values (
          p_club_id,
          v_op.venue_id,
          v_su.user_id,
          'Open play cancelled — refund flagged',
          v_op.title || ' was cancelled'
            || coalesce(': ' || v_reason, '')
            || '. Your payment'
            || coalesce(' (Ref ' || v_su.payment_reference || ')', '')
            || ' has been flagged for a manual refund by the club.'
        );
        v_notified := v_notified + 1;
      end if;
    else
      update public.open_play_signups
      set status = 'cancelled'::public.open_play_signup_status,
          hold_expires_at = null
      where id = v_su.id;

      if v_su.user_id is not null then
        insert into public.notifications (club_id, venue_id, user_id, title, body)
        values (
          p_club_id,
          v_op.venue_id,
          v_su.user_id,
          'Open play cancelled',
          v_op.title || ' was cancelled' || coalesce(': ' || v_reason, '.')
        );
        v_notified := v_notified + 1;
      end if;
    end if;
  end loop;

  perform private.club_manage_audit(
    v_actor,
    'open_play.cancel',
    p_club_id,
    jsonb_build_object(
      'open_play_id', v_op.id,
      'title', v_op.title,
      'reason', v_reason,
      'courts_released', v_courts_released,
      'flagged_refunds', v_flagged_refunds,
      'players_notified', v_notified
    )
  );

  return private.open_play_payload(v_op.id, true, null);
end;
$$;

create or replace function public.club_manage_mark_open_play_refunded(
  p_club_id uuid,
  p_signup_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_su public.open_play_signups;
  v_op public.open_plays;
  v_user_id uuid;
begin
  select * into v_su
  from public.open_play_signups su
  where su.id = p_signup_id and su.club_id = p_club_id
  for update;

  if not found then
    raise exception 'Open play signup not found' using errcode = 'P0002';
  end if;
  if v_su.refund_status <> 'manual_refund_required' then
    raise exception 'This payment is not waiting for a manual refund' using errcode = '22023';
  end if;

  update public.open_play_signups
  set refund_status = 'refunded',
      refunded_at = now(),
      refunded_by = auth.uid()
  where id = v_su.id;

  select * into v_op from public.open_plays where id = v_su.open_play_id;
  select m.user_id into v_user_id from public.members m where m.id = v_su.member_id;

  if v_user_id is not null then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      p_club_id,
      v_op.venue_id,
      v_user_id,
      'Open play refund completed',
      'Your manual refund for ' || coalesce(v_op.title, 'open play') || ' has been marked completed.'
    );
  end if;

  perform private.club_manage_audit(
    v_actor,
    'open_play.mark_refunded',
    p_club_id,
    jsonb_build_object('open_play_id', v_su.open_play_id, 'signup_id', v_su.id, 'member_id', v_su.member_id)
  );

  return private.open_play_payload(v_su.open_play_id, true, null);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Player Join, Payment Submission, Staff Confirmation/Rejection & Leave
-- ---------------------------------------------------------------------------

create or replace function public.join_open_play_session(
  p_open_play_id uuid,
  p_member_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_op public.open_plays;
  v_member public.members;
  v_existing public.open_play_signups;
  v_seats integer;
  v_status public.open_play_signup_status;
  v_pay_status text;
  v_hold timestamptz := null;
  v_signup public.open_play_signups;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to join open play' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = p_open_play_id
  for update;

  if not found or v_op.is_draft then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if v_op.status in ('cancelled'::public.open_play_status, 'completed'::public.open_play_status) then
    raise exception 'This session is closed' using errcode = '22023';
  end if;
  if v_op.end_at < now() then
    raise exception 'This session has already ended' using errcode = '22023';
  end if;

  select * into v_member
  from public.members m
  where m.id = p_member_id
    and m.club_id = v_op.club_id
    and m.user_id = auth.uid();

  if not found then
    raise exception 'No active club membership found for your account' using errcode = '42501';
  end if;
  if v_member.status = 'suspended'::public.member_status then
    raise exception 'Your account at this club is on hold. Ask the desk.' using errcode = '42501';
  end if;

  perform private.release_lapsed_open_play_holds(v_op.club_id);

  select * into v_existing
  from public.open_play_signups su
  where su.open_play_id = v_op.id
    and su.member_id = v_member.id
  for update;

  if found and v_existing.status <> 'cancelled'::public.open_play_signup_status then
    return jsonb_build_object(
      'signup', to_jsonb(v_existing),
      'session', private.open_play_payload(v_op.id, true, v_member.id)
    );
  end if;

  -- Skill levels are descriptive only and never restrict who can join.
  select count(*)::integer into v_seats
  from public.open_play_signups su
  where su.open_play_id = v_op.id
    and su.club_id = v_op.club_id
    and su.status = 'joined'::public.open_play_signup_status
    and su.payment_status in ('free', 'awaiting_payment', 'payment_sent', 'confirmed');

  if v_seats >= v_op.capacity then
    v_status := 'waitlist'::public.open_play_signup_status;
    v_pay_status := 'free';
  elsif v_op.fee > 0 then
    v_status := 'joined'::public.open_play_signup_status;
    v_pay_status := 'awaiting_payment';
    v_hold := now() + interval '15 minutes';
  else
    v_status := 'joined'::public.open_play_signup_status;
    v_pay_status := 'free';
  end if;

  if found then
    update public.open_play_signups
    set status = v_status,
        payment_status = v_pay_status,
        fee_amount = v_op.fee,
        payment_method_id = null,
        payment_reference = null,
        payment_submitted_at = null,
        payment_confirmed_at = null,
        payment_confirmed_by = null,
        payment_rejected_reason = null,
        hold_expires_at = v_hold,
        confirm_by = null,
        refund_status = 'none',
        refund_flagged_at = null,
        refunded_at = null,
        refunded_by = null,
        created_at = now()
    where id = v_existing.id
    returning * into v_signup;
  else
    insert into public.open_play_signups (
      club_id, venue_id, open_play_id, member_id, status,
      payment_status, fee_amount, hold_expires_at
    )
    values (
      v_op.club_id, v_op.venue_id, v_op.id, v_member.id, v_status,
      v_pay_status, v_op.fee, v_hold
    )
    returning * into v_signup;
  end if;

  if v_status = 'waitlist'::public.open_play_signup_status then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      v_op.club_id, v_op.venue_id, auth.uid(),
      'Added to open play waitlist',
      v_op.title || ' is full — you are on the waitlist.'
    );
  elsif v_pay_status = 'free' then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      v_op.club_id, v_op.venue_id, auth.uid(),
      'Open play joined',
      v_op.title || ' — you are in!'
    );
    insert into public.reminders (club_id, venue_id, user_id, kind, title, body, fire_at, open_play_id)
    values (
      v_op.club_id, v_op.venue_id, auth.uid(),
      'open_play_reminder', 'Open play in 1 hour', v_op.title,
      v_op.start_at - interval '1 hour', v_op.id
    );
  end if;

  return jsonb_build_object(
    'signup', to_jsonb(v_signup),
    'session', private.open_play_payload(v_op.id, true, v_member.id)
  );
end;
$$;

create or replace function public.submit_open_play_payment(
  p_signup_id uuid,
  p_payment_reference text,
  p_payment_method_id uuid default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_su public.open_play_signups;
  v_op public.open_plays;
  v_ref text := regexp_replace(coalesce(p_payment_reference, ''), '\s+', '', 'g');
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select su.* into v_su
  from public.open_play_signups su
  join public.members m on m.id = su.member_id and m.club_id = su.club_id
  where su.id = p_signup_id
    and m.user_id = auth.uid()
  for update of su;

  if not found then
    raise exception 'Open play signup not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays where id = v_su.open_play_id;
  if v_op.status in ('cancelled'::public.open_play_status, 'completed'::public.open_play_status) then
    raise exception 'This open play session is closed' using errcode = '22023';
  end if;

  if v_su.status <> 'joined'::public.open_play_signup_status or v_su.payment_status <> 'awaiting_payment' then
    if v_su.payment_status = 'payment_sent' then
      raise exception 'You already sent this payment. The club is checking it.' using errcode = '22023';
    end if;
    raise exception 'This spot is not awaiting payment' using errcode = '22023';
  end if;

  if v_su.hold_expires_at is not null and v_su.hold_expires_at <= now() then
    update public.open_play_signups
    set status = 'cancelled'::public.open_play_signup_status,
        hold_expires_at = null
    where id = v_su.id;
    raise exception 'Your 15 minutes to pay ran out, so your spot was released. Join again to hold a new spot.' using errcode = '22023';
  end if;

  if v_ref !~ '^[A-Za-z0-9]{6,30}$' then
    raise exception 'Enter the 6 to 30 character payment reference number' using errcode = '22023';
  end if;

  if p_payment_method_id is not null and not exists (
    select 1 from public.club_payment_methods pm
    where pm.id = p_payment_method_id and pm.club_id = v_su.club_id
  ) then
    raise exception 'Payment method not found for this club' using errcode = 'P0002';
  end if;

  begin
    update public.open_play_signups
    set payment_status = 'payment_sent',
        payment_reference = v_ref,
        payment_method_id = p_payment_method_id,
        payment_submitted_at = now(),
        hold_expires_at = null,
        confirm_by = least(now() + interval '72 hours', v_op.start_at)
    where id = v_su.id
    returning * into v_su;
  exception when unique_violation then
    raise exception 'This payment reference was already used for another open play entry' using errcode = '23505';
  end;

  return jsonb_build_object(
    'signup', to_jsonb(v_su),
    'session', private.open_play_payload(v_op.id, true, v_su.member_id)
  );
end;
$$;

create or replace function public.staff_confirm_open_play_payment(
  p_signup_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_su public.open_play_signups;
  v_op public.open_plays;
  v_actor text;
  v_user_id uuid;
begin
  select * into v_su
  from public.open_play_signups su
  where su.id = p_signup_id
  for update;

  if not found then
    raise exception 'Open play signup not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays where id = v_su.open_play_id;
  v_actor := private.open_play_payment_actor(v_su.club_id, v_op.venue_id);

  if v_su.status <> 'joined'::public.open_play_signup_status or v_su.payment_status <> 'payment_sent' then
    raise exception 'This payment was already checked' using errcode = '22023';
  end if;

  update public.open_play_signups
  set payment_status = 'confirmed',
      payment_confirmed_at = now(),
      payment_confirmed_by = auth.uid()
  where id = v_su.id
  returning * into v_su;

  if v_su.fee_amount > 0 then
    insert into public.transactions (
      club_id, venue_id, member_id, amount, service_fee, type,
      verification_status, description, created_by
    )
    values (
      v_su.club_id, v_op.venue_id, v_su.member_id, v_su.fee_amount, 0, 'other'::public.tx_type,
      'unverified', 'Open play: ' || v_op.title || coalesce(' (Ref ' || v_su.payment_reference || ')', ''), auth.uid()
    );
  end if;

  select m.user_id into v_user_id from public.members m where m.id = v_su.member_id;
  if v_user_id is not null then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      v_su.club_id, v_op.venue_id, v_user_id,
      'Open play payment confirmed',
      v_op.title || ' · Ref ' || coalesce(v_su.payment_reference, 'verified') || '. Your spot is confirmed!'
    );
    insert into public.reminders (club_id, venue_id, user_id, kind, title, body, fire_at, open_play_id)
    values (
      v_su.club_id, v_op.venue_id, v_user_id,
      'open_play_reminder', 'Open play in 1 hour', v_op.title,
      v_op.start_at - interval '1 hour', v_op.id
    );
  end if;

  perform private.club_manage_audit(
    v_actor,
    'open_play.confirm_payment',
    v_su.club_id,
    jsonb_build_object('open_play_id', v_op.id, 'signup_id', v_su.id, 'member_id', v_su.member_id)
  );

  return private.open_play_payload(v_op.id, true, null);
end;
$$;

create or replace function public.staff_reject_open_play_payment(
  p_signup_id uuid,
  p_reason text
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_su public.open_play_signups;
  v_op public.open_plays;
  v_actor text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_user_id uuid;
  v_wait public.open_play_signups;
  v_wait_user uuid;
begin
  if v_reason = '' or char_length(v_reason) > 200 then
    raise exception 'Enter a short reason (1 to 200 characters)' using errcode = '22023';
  end if;

  select * into v_su
  from public.open_play_signups su
  where su.id = p_signup_id
  for update;

  if not found then
    raise exception 'Open play signup not found' using errcode = 'P0002';
  end if;

  select * into v_op from public.open_plays where id = v_su.open_play_id for update;
  v_actor := private.open_play_payment_actor(v_su.club_id, v_op.venue_id);

  if v_su.status <> 'joined'::public.open_play_signup_status or v_su.payment_status <> 'payment_sent' then
    raise exception 'This payment was already checked' using errcode = '22023';
  end if;

  update public.open_play_signups
  set payment_status = 'rejected',
      payment_rejected_reason = v_reason,
      status = 'cancelled'::public.open_play_signup_status,
      hold_expires_at = null
  where id = v_su.id;

  select m.user_id into v_user_id from public.members m where m.id = v_su.member_id;
  if v_user_id is not null then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      v_su.club_id, v_op.venue_id, v_user_id,
      'Open play payment not confirmed',
      v_op.title || ': ' || v_reason
    );
  end if;

  -- Promote earliest waitlisted player if session is still open
  if v_op.status in ('open'::public.open_play_status, 'full'::public.open_play_status) then
    select * into v_wait
    from public.open_play_signups su
    where su.open_play_id = v_op.id
      and su.status = 'waitlist'::public.open_play_signup_status
    order by su.created_at asc
    limit 1
    for update;

    if found then
      update public.open_play_signups
      set status = 'joined'::public.open_play_signup_status,
          payment_status = case when v_op.fee > 0 then 'awaiting_payment' else 'free' end,
          hold_expires_at = case when v_op.fee > 0 then now() + interval '15 minutes' else null end
      where id = v_wait.id;

      select m.user_id into v_wait_user from public.members m where m.id = v_wait.member_id;
      if v_wait_user is not null then
        insert into public.notifications (club_id, venue_id, user_id, title, body)
        values (
          v_su.club_id, v_op.venue_id, v_wait_user,
          'Spot opened in open play',
          v_op.title || (case when v_op.fee > 0 then ' — a spot opened! Complete payment within 15 minutes to confirm.' else ' — a spot opened and you are in!' end)
        );
      end if;
    end if;
  end if;

  perform private.club_manage_audit(
    v_actor,
    'open_play.reject_payment',
    v_su.club_id,
    jsonb_build_object('open_play_id', v_op.id, 'signup_id', v_su.id, 'reason', v_reason)
  );

  return private.open_play_payload(v_op.id, true, null);
end;
$$;

create or replace function public.leave_open_play_session(
  p_open_play_id uuid,
  p_member_id uuid
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_su public.open_play_signups;
  v_op public.open_plays;
  v_wait public.open_play_signups;
  v_wait_user uuid;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;

  select su.* into v_su
  from public.open_play_signups su
  join public.members m on m.id = su.member_id and m.club_id = su.club_id
  where su.open_play_id = p_open_play_id
    and su.member_id = p_member_id
    and m.user_id = auth.uid()
    and su.status <> 'cancelled'::public.open_play_signup_status
  for update of su;

  if not found then
    return;
  end if;

  select * into v_op from public.open_plays where id = p_open_play_id for update;

  if v_su.payment_status in ('payment_sent', 'confirmed') then
    update public.open_play_signups
    set status = 'cancelled'::public.open_play_signup_status,
        refund_status = 'manual_refund_required',
        refund_flagged_at = now()
    where id = v_su.id;
  else
    update public.open_play_signups
    set status = 'cancelled'::public.open_play_signup_status,
        hold_expires_at = null
    where id = v_su.id;
  end if;

  if v_su.status = 'joined'::public.open_play_signup_status
     and v_op.status in ('open'::public.open_play_status, 'full'::public.open_play_status) then
    select * into v_wait
    from public.open_play_signups su
    where su.open_play_id = v_op.id
      and su.status = 'waitlist'::public.open_play_signup_status
    order by su.created_at asc
    limit 1
    for update;

    if found then
      update public.open_play_signups
      set status = 'joined'::public.open_play_signup_status,
          payment_status = case when v_op.fee > 0 then 'awaiting_payment' else 'free' end,
          hold_expires_at = case when v_op.fee > 0 then now() + interval '15 minutes' else null end
      where id = v_wait.id;

      select m.user_id into v_wait_user from public.members m where m.id = v_wait.member_id;
      if v_wait_user is not null then
        insert into public.notifications (club_id, venue_id, user_id, title, body)
        values (
          v_op.club_id, v_op.venue_id, v_wait_user,
          'Spot opened in open play',
          v_op.title || (case when v_op.fee > 0 then ' — a spot opened! Complete payment within 15 minutes to confirm.' else ' — a spot opened and you are in!' end)
        );
      end if;
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Public share pages (PII-free)
-- ---------------------------------------------------------------------------

create or replace function public.public_club_open_plays(
  p_club_slug text
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(private.open_play_payload(op.id, false, null) order by op.start_at asc)
    from public.open_plays op
    join public.clubs c on c.id = op.club_id
    where lower(c.slug) = lower(btrim(coalesce(p_club_slug, '')))
      and c.is_active
      and not op.is_draft
      and op.status <> 'cancelled'::public.open_play_status
      and op.end_at >= clock_timestamp() - interval '30 minutes'
  ), '[]'::jsonb);
$$;

create or replace function public.public_open_play_detail(
  p_club_slug text,
  p_open_play_id uuid
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_op_id uuid;
  v_club_id uuid;
  v_member_id uuid := null;
  v_payload jsonb;
  v_methods jsonb := '[]'::jsonb;
begin
  select op.id, op.club_id into v_op_id, v_club_id
  from public.open_plays op
  join public.clubs c on c.id = op.club_id
  where op.id = p_open_play_id
    and lower(c.slug) = lower(btrim(coalesce(p_club_slug, '')))
    and c.is_active
    and not op.is_draft;

  if v_op_id is null then
    return null;
  end if;

  if auth.uid() is not null then
    select m.id into v_member_id
    from public.members m
    where m.club_id = v_club_id and m.user_id = auth.uid()
    limit 1;
  end if;

  v_payload := private.open_play_payload(v_op_id, v_member_id is not null, v_member_id);

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', pm.id,
      'label', pm.label,
      'account_name', pm.account_name,
      'account_number', pm.account_number,
      'qr_path', pm.qr_path
    )
    order by pm.position asc, pm.created_at asc
  ), '[]'::jsonb)
  into v_methods
  from public.club_payment_methods pm
  where pm.club_id = v_club_id
    and pm.is_active;

  return v_payload || jsonb_build_object('payment_methods', v_methods);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Update board.public_schedule_rows() for multi-court published open plays
-- ---------------------------------------------------------------------------

create or replace function board.public_schedule_rows()
returns table (id uuid, club_id uuid, venue_id uuid, venue_name text, court_id uuid, court_name text,
  kind text, title text, start_at timestamptz, end_at timestamptz, status text, subtitle text)
language sql stable security definer set search_path = ''
as $$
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
  join (
    select opc.open_play_id, opc.court_id from public.open_play_courts opc
    union
    select o2.id as open_play_id, o2.court_id
    from public.open_plays o2
    where o2.court_id is not null
      and not exists (select 1 from public.open_play_courts opc2 where opc2.open_play_id = o2.id)
  ) oc on oc.open_play_id = o.id
  left join public.courts c on c.id = oc.court_id and c.club_id = o.club_id
  where o.club_id = private.current_club_id()
    and not o.is_draft
    and o.status in ('open', 'full')
$$;

-- ---------------------------------------------------------------------------
-- 9. Ownership and grants
-- ---------------------------------------------------------------------------

alter function private.release_lapsed_open_play_holds(uuid) owner to postgres;
alter function private.normalize_open_play_levels(text[], text, public.skill_level) owner to postgres;
alter function private.reserve_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) owner to postgres;
alter function private.open_play_payment_actor(uuid, uuid) owner to postgres;
alter function private.open_play_payload(uuid, boolean, uuid) owner to postgres;

revoke all on function private.release_lapsed_open_play_holds(uuid) from public, anon, authenticated, service_role;
revoke all on function private.normalize_open_play_levels(text[], text, public.skill_level) from public, anon, authenticated, service_role;
revoke all on function private.reserve_open_play_courts(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.open_play_payment_actor(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.open_play_payload(uuid, boolean, uuid) from public, anon, authenticated, service_role;

alter function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) owner to postgres;
alter function public.club_manage_open_plays(uuid, boolean, uuid) owner to postgres;
alter function public.list_open_play_sessions(boolean, uuid) owner to postgres;
alter function public.club_manage_create_open_play_v2(uuid, uuid, uuid[], text, timestamptz, timestamptz, integer, numeric, text[], text, text, boolean) owner to postgres;
alter function public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) owner to postgres;
alter function public.club_manage_publish_open_play(uuid, uuid) owner to postgres;
alter function public.club_manage_delete_open_play_draft(uuid, uuid) owner to postgres;
alter function public.club_manage_cancel_open_play(uuid, uuid, text) owner to postgres;
alter function public.club_manage_mark_open_play_refunded(uuid, uuid) owner to postgres;
alter function public.join_open_play_session(uuid, uuid) owner to postgres;
alter function public.submit_open_play_payment(uuid, text, uuid) owner to postgres;
alter function public.staff_confirm_open_play_payment(uuid) owner to postgres;
alter function public.staff_reject_open_play_payment(uuid, text) owner to postgres;
alter function public.leave_open_play_session(uuid, uuid) owner to postgres;
alter function public.public_club_open_plays(text) owner to postgres;
alter function public.public_open_play_detail(text, uuid) owner to postgres;

revoke all on function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) from public, anon, service_role;
revoke all on function public.club_manage_open_plays(uuid, boolean, uuid) from public, anon, service_role;
revoke all on function public.list_open_play_sessions(boolean, uuid) from public, anon, service_role;
revoke all on function public.club_manage_create_open_play_v2(uuid, uuid, uuid[], text, timestamptz, timestamptz, integer, numeric, text[], text, text, boolean) from public, anon, service_role;
revoke all on function public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) from public, anon, service_role;
revoke all on function public.club_manage_publish_open_play(uuid, uuid) from public, anon, service_role;
revoke all on function public.club_manage_delete_open_play_draft(uuid, uuid) from public, anon, service_role;
revoke all on function public.club_manage_cancel_open_play(uuid, uuid, text) from public, anon, service_role;
revoke all on function public.club_manage_mark_open_play_refunded(uuid, uuid) from public, anon, service_role;
revoke all on function public.join_open_play_session(uuid, uuid) from public, anon, service_role;
revoke all on function public.submit_open_play_payment(uuid, text, uuid) from public, anon, service_role;
revoke all on function public.staff_confirm_open_play_payment(uuid) from public, anon, service_role;
revoke all on function public.staff_reject_open_play_payment(uuid, text) from public, anon, service_role;
revoke all on function public.leave_open_play_session(uuid, uuid) from public, anon, service_role;
revoke all on function public.public_club_open_plays(text) from public, service_role;
revoke all on function public.public_open_play_detail(text, uuid) from public, service_role;

grant execute on function public.open_play_available_courts(uuid, uuid, timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.club_manage_open_plays(uuid, boolean, uuid) to authenticated;
grant execute on function public.list_open_play_sessions(boolean, uuid) to authenticated;
grant execute on function public.club_manage_create_open_play_v2(uuid, uuid, uuid[], text, timestamptz, timestamptz, integer, numeric, text[], text, text, boolean) to authenticated;
grant execute on function public.create_open_play_session(uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric, public.skill_level, text) to authenticated;
grant execute on function public.club_manage_publish_open_play(uuid, uuid) to authenticated;
grant execute on function public.club_manage_delete_open_play_draft(uuid, uuid) to authenticated;
grant execute on function public.club_manage_cancel_open_play(uuid, uuid, text) to authenticated;
grant execute on function public.club_manage_mark_open_play_refunded(uuid, uuid) to authenticated;
grant execute on function public.join_open_play_session(uuid, uuid) to authenticated;
grant execute on function public.submit_open_play_payment(uuid, text, uuid) to authenticated;
grant execute on function public.staff_confirm_open_play_payment(uuid) to authenticated;
grant execute on function public.staff_reject_open_play_payment(uuid, text) to authenticated;
grant execute on function public.leave_open_play_session(uuid, uuid) to authenticated;
grant execute on function public.public_club_open_plays(text) to anon, authenticated;
grant execute on function public.public_open_play_detail(text, uuid) to anon, authenticated;
grant execute on function board.public_schedule_rows() to anon, authenticated, service_role;
