-- Multi-select Open Play skill levels (Beginners / Novice / Intermediate / Advanced / Others with required text)
-- and 'novice' option for member self-reported skill level.
-- Preserves legacy public.skill_level enum and keeps open_plays.skill_level synced for backward compatibility.

-- 0. Prerequisites
do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_series') is null
     or to_regclass('public.open_play_managers') is null
     or to_regprocedure('private.tidy_name(text)') is null
     or to_regprocedure('private.club_manage_actor(uuid)') is null
     or to_regprocedure('private.open_play_staff_registration_json(uuid)') is null then
    raise exception 'Required prerequisites missing before 20261226110000_open_play_multi_skill_levels.sql';
  end if;
end;
$$;

-- 1. Columns, backfill, and check constraints
alter table public.open_plays
  add column if not exists skill_levels text[] not null default array[]::text[],
  add column if not exists skill_level_other text;

update public.open_plays
set skill_levels = array[skill_level::text]
where coalesce(array_length(skill_levels, 1), 0) = 0
  and skill_level in ('beginner'::public.skill_level, 'intermediate'::public.skill_level, 'advanced'::public.skill_level);

alter table public.open_plays drop constraint if exists open_plays_skill_levels_check;
alter table public.open_plays add constraint open_plays_skill_levels_check
  check (skill_levels <@ array['beginner', 'novice', 'intermediate', 'advanced', 'other']::text[]);

alter table public.open_plays drop constraint if exists open_plays_skill_level_other_check;
alter table public.open_plays add constraint open_plays_skill_level_other_check
  check (skill_level_other is null or (btrim(skill_level_other) <> '' and char_length(skill_level_other) <= 60));

alter table public.open_plays drop constraint if exists open_plays_skill_level_other_required_check;
alter table public.open_plays add constraint open_plays_skill_level_other_required_check
  check (not ('other' = any(skill_levels)) or skill_level_other is not null);

alter table public.open_play_series
  add column if not exists skill_levels text[] not null default array[]::text[],
  add column if not exists skill_level_other text;

update public.open_play_series
set skill_levels = array[skill_level::text]
where coalesce(array_length(skill_levels, 1), 0) = 0
  and skill_level in ('beginner'::public.skill_level, 'intermediate'::public.skill_level, 'advanced'::public.skill_level);

alter table public.open_play_series drop constraint if exists open_play_series_skill_levels_check;
alter table public.open_play_series add constraint open_play_series_skill_levels_check
  check (skill_levels <@ array['beginner', 'novice', 'intermediate', 'advanced', 'other']::text[]);

alter table public.open_play_series drop constraint if exists open_play_series_skill_level_other_check;
alter table public.open_play_series add constraint open_play_series_skill_level_other_check
  check (skill_level_other is null or (btrim(skill_level_other) <> '' and char_length(skill_level_other) <= 60));

alter table public.open_play_series drop constraint if exists open_play_series_skill_level_other_required_check;
alter table public.open_play_series add constraint open_play_series_skill_level_other_required_check
  check (not ('other' = any(skill_levels)) or skill_level_other is not null);

alter table public.profiles drop constraint if exists profiles_self_skill_level_check;
alter table public.profiles add constraint profiles_self_skill_level_check
  check (self_skill_level is null or self_skill_level in ('beginner', 'novice', 'intermediate', 'advanced'));

-- 2. Shared normalization helper
create or replace function private.normalize_open_play_skill_levels(
  p_levels text[] default null,
  p_legacy public.skill_level default 'all'::public.skill_level,
  p_other text default null
)
returns table (
  skill_levels text[],
  skill_level_other text,
  legacy_skill_level public.skill_level
)
language plpgsql immutable security definer set search_path = ''
as $$
declare
  v_raw text[];
  v_token text;
  v_normalized text[] := array[]::text[];
  v_order constant text[] := array['beginner', 'novice', 'intermediate', 'advanced', 'other'];
  v_opt text;
  v_other text := nullif(private.tidy_name(p_other), '');
  v_legacy public.skill_level := 'all'::public.skill_level;
begin
  if p_levels is null then
    if p_legacy is not null and p_legacy <> 'all'::public.skill_level then
      v_raw := array[lower(p_legacy::text)];
    else
      v_raw := array[]::text[];
    end if;
  else
    v_raw := p_levels;
  end if;

  foreach v_token in array coalesce(v_raw, array[]::text[]) loop
    v_token := lower(btrim(coalesce(v_token, '')));
    if v_token = '' or v_token = 'all' then
      continue;
    end if;
    if v_token not in ('beginner', 'novice', 'intermediate', 'advanced', 'other') then
      raise exception 'Invalid skill level selected' using errcode = '22023';
    end if;
    if not (v_token = any(v_normalized)) then
      v_normalized := array_append(v_normalized, v_token);
    end if;
  end loop;

  -- Sort in canonical display order
  skill_levels := array[]::text[];
  foreach v_opt in array v_order loop
    if v_opt = any(v_normalized) then
      skill_levels := array_append(skill_levels, v_opt);
    end if;
  end loop;

  if 'other' = any(skill_levels) then
    if v_other is null then
      raise exception 'Please specify the other skill level' using errcode = '22023';
    end if;
    if char_length(v_other) > 60 then
      raise exception 'Other skill level is limited to 60 characters' using errcode = '22023';
    end if;
    skill_level_other := v_other;
  else
    skill_level_other := null;
  end if;

  if coalesce(array_length(skill_levels, 1), 0) = 1
     and skill_levels[1] in ('beginner', 'intermediate', 'advanced') then
    v_legacy := skill_levels[1]::public.skill_level;
  else
    v_legacy := 'all'::public.skill_level;
  end if;
  legacy_skill_level := v_legacy;

  return next;
end;
$$;

-- 3. Player profile self skill level RPC ('novice' added)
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
  if v_skill is not null and v_skill not in ('beginner', 'novice', 'intermediate', 'advanced') then
    raise exception 'Choose beginner, novice, intermediate or advanced' using errcode = '22023';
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

-- 4. Save Open Play RPC (replace 16-arg with 18-arg supporting multi-select levels & custom 'other')
drop function if exists public.club_manage_save_open_play(
  uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric,
  public.skill_level, text, boolean, timestamptz, text, numeric, integer
);

create or replace function public.club_manage_save_open_play(
  p_club_id uuid,
  p_open_play_id uuid default null,
  p_venue_id uuid default null,
  p_court_id uuid default null,
  p_title text default null,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null,
  p_capacity integer default 8,
  p_fee numeric default 0,
  p_skill_level public.skill_level default 'all',
  p_notes text default null,
  p_is_published boolean default true,
  p_signup_deadline timestamptz default null,
  p_eligibility text default 'everyone',
  p_platform_fee_php numeric default 0,
  p_waitlist_offer_minutes integer default 120,
  p_skill_levels text[] default null,
  p_skill_level_other text default null
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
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
      p_club_id, v_venue_id, v_title, p_court_id, p_start_at, p_end_at,
      p_capacity, p_fee, v_legacy_skill, v_skill_levels, v_skill_level_other, v_notes, auth.uid(),
      coalesce(p_is_published, true), p_signup_deadline, v_eligibility, v_platform_fee, v_offer_mins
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
        court_id = p_court_id,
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

    if p_court_id is null then
      delete from public.court_allocations
      where source = 'open_play' and source_id = v_op.id and club_id = p_club_id;
    else
      begin
        insert into public.court_allocations (
          club_id, venue_id, court_id, source, source_id, interval, status, created_by
        )
        values (
          p_club_id, v_venue_id, p_court_id, 'open_play', v_op.id,
          tstzrange(p_start_at, p_end_at, '[)'), 'reserved', auth.uid()
        )
        on conflict (source, source_id) do update
        set venue_id = excluded.venue_id,
            court_id = excluded.court_id,
            interval = excluded.interval,
            status = 'reserved';
      exception when exclusion_violation then
        raise exception 'That court is already reserved during that time. Pick another court or time.' using errcode = '23P01';
      end;
    end if;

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
$$;

-- 5. Recurring series RPC (store multi-select levels on series and generated sessions)
create or replace function public.club_manage_create_open_play_series(p_input jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_venue uuid;
  v_court uuid;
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

  v_court := nullif(btrim(coalesce(p_input ->> 'court_id', '')), '')::uuid;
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

    if v_court is not null then
      begin
        insert into public.court_allocations (
          club_id, venue_id, court_id, source, source_id, interval, status, created_by
        )
        values (
          v_club, v_venue, v_court, 'open_play', v_op_id,
          tstzrange(v_occ_start, v_occ_end, '[)'), 'reserved', auth.uid()
        );
      exception when exclusion_violation then
        raise exception 'Court conflict on week % — that court is already reserved during that time.', v_i + 1 using errcode = '23P01';
      end;
    end if;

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
$$;

-- 6. Public payload (used by get_public_open_play and list_member_open_plays)
create or replace function private.open_play_public_payload(
  p_club_id uuid,
  p_open_play_id uuid,
  p_my_member_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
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
$$;

-- 7. Cross-club public Open Play directory RPC (match multi-select skill_levels)
create or replace function public.list_public_open_plays(
  p_city text default null,
  p_skill_level text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_max_fee numeric default null,
  p_open_only boolean default false,
  p_club_slug text default null,
  p_limit integer default 60
)
returns jsonb
language sql stable security definer set search_path = ''
as $$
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
$$;

-- 8. Staff/admin management list RPC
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
$$;

-- 9. Delegated open play manager list RPC
create or replace function public.list_my_managed_open_plays()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', op.id,
        'club_id', op.club_id,
        'club_slug', c.slug,
        'venue_id', op.venue_id,
        'title', op.title,
        'court_id', op.court_id,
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
$$;

-- 10. Ownership and privileges
alter function private.normalize_open_play_skill_levels(text[], public.skill_level, text) owner to postgres;
revoke all on function private.normalize_open_play_skill_levels(text[], public.skill_level, text) from public, anon, authenticated, service_role;

alter function public.update_my_player_profile(text, text, text, boolean, boolean) owner to postgres;
revoke all on function public.update_my_player_profile(text, text, text, boolean, boolean) from public, anon, service_role;
grant execute on function public.update_my_player_profile(text, text, text, boolean, boolean) to authenticated;

alter function public.club_manage_save_open_play(
  uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric,
  public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text
) owner to postgres;
revoke all on function public.club_manage_save_open_play(
  uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric,
  public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text
) from public, anon, service_role;
grant execute on function public.club_manage_save_open_play(
  uuid, uuid, uuid, uuid, text, timestamptz, timestamptz, integer, numeric,
  public.skill_level, text, boolean, timestamptz, text, numeric, integer, text[], text
) to authenticated;

alter function public.club_manage_create_open_play_series(jsonb) owner to postgres;
revoke all on function public.club_manage_create_open_play_series(jsonb) from public, anon, service_role;
grant execute on function public.club_manage_create_open_play_series(jsonb) to authenticated;

alter function private.open_play_public_payload(uuid, uuid, uuid) owner to postgres;
revoke all on function private.open_play_public_payload(uuid, uuid, uuid) from public, anon, authenticated, service_role;

alter function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) owner to postgres;
revoke all on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) from public, service_role;
grant execute on function public.list_public_open_plays(text, text, date, date, numeric, boolean, text, integer) to anon, authenticated;

alter function public.club_manage_open_plays(uuid, boolean, uuid) owner to postgres;
revoke all on function public.club_manage_open_plays(uuid, boolean, uuid) from public, anon, service_role;
grant execute on function public.club_manage_open_plays(uuid, boolean, uuid) to authenticated;

alter function public.list_my_managed_open_plays() owner to postgres;
revoke all on function public.list_my_managed_open_plays() from public, anon, service_role;
grant execute on function public.list_my_managed_open_plays() to authenticated;
