-- Extend a desk session resumes (reservation-write pause, phase 1 of 3).
--
-- extend_desk_session has been paused since 20260925174111_reservation_write_pause.sql. This
-- migration reworks it for clubs and gives execute back to signed-in callers only.
--
-- What changes from the 20260921090000_tenant_ready.sql definition:
--   - Club: the session must be in the request's club (active clubs only); another club's
--     session is refused like a missing one. Platform accounts never run a club's desk.
--   - Role: club staff with a grant for the session's location, or a club admin.
--   - Session: only a session still in play can be extended, by 1 to 4 hours.
--   - Opening hours: the new end must be by the location's closing hour on the day the
--     session started, in the location's time zone.
--   - Lapsed online holds are released first, so their hours are free for the overlap rule.
--   - Overlap: if the court is held or booked for part of the extra time, the desk gets a
--     plain answer (23P01), and nothing changes.
--   - Member rate: the extra hours use the member rate when the session's member has an
--     active membership and the court has a member rate, like create_desk_rental.
-- The 'extension' transaction is recorded as before.

do $guard$
begin
  if to_regprocedure('public.extend_desk_session(uuid, integer)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.is_platform_superadmin()') is null then
    raise exception 'Apply 20261128100800_suspended_member_payments.sql and earlier migrations first';
  end if;
end
$guard$;

create or replace function public.extend_desk_session(p_session_id uuid, p_hours integer)
returns public.court_sessions
language plpgsql volatile security definer set search_path = pg_catalog, public, private
as $$
declare
  v_club uuid := private.current_club_id();
  v public.court_sessions;
  v_venue public.venues;
  v_court public.courts;
  v_member public.members;
  v_tz text;
  v_end timestamptz;
  v_end_hour numeric;
  v_rate numeric;
begin
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot run a club''s desk' using errcode = '42501';
  end if;
  if p_hours is null or p_hours not between 1 and 4 then
    raise exception 'An extension is 1 to 4 hours' using errcode = '22023';
  end if;
  if v_club is null then
    raise exception 'Session not found at this location' using errcode = 'P0002';
  end if;
  perform private.release_lapsed_holds(v_club);
  select s.* into v from public.court_sessions s
  where s.id = p_session_id and s.club_id = v_club
  for update;
  if v.id is null or private.can_operate_venue(v_club, v.venue_id) is not true then
    raise exception 'Session not found at this location' using errcode = 'P0002';
  end if;
  if v.status <> 'playing' then
    raise exception 'This session has already ended' using errcode = '55000';
  end if;

  select vn.* into v_venue from public.venues vn where vn.id = v.venue_id and vn.club_id = v_club;
  select c.* into v_court from public.courts c where c.id = v.court_id and c.club_id = v_club;
  v_tz := coalesce(v_venue.timezone, 'Asia/Manila');
  v_end := v.end_at + make_interval(hours => p_hours);
  v_end_hour := extract(epoch from ((v_end at time zone v_tz) - date_trunc('day', v.start_at at time zone v_tz))) / 3600;
  if v_end_hour > v_venue.close_hour then
    raise exception 'That would run past closing time. Pick fewer hours.' using errcode = '22023';
  end if;

  if v.member_id is not null then
    select m.* into v_member from public.members m where m.id = v.member_id and m.club_id = v_club;
  end if;
  v_rate := case
    when v_member.id is not null
     and v_court.member_rate is not null
     and v_member.membership_type is not null
     and v_member.status = 'active'
     and v_member.expiry_date >= (now() at time zone 'Asia/Manila')::date
    then v_court.member_rate
    else v_court.hourly_rate
  end;

  begin
    update public.court_allocations
    set interval = tstzrange(v.start_at, v_end, '[)')
    where source = 'session' and source_id = v.id and status = 'playing';
  exception when exclusion_violation then
    raise exception 'The court is booked right after this session. It cannot be extended by that much.'
      using errcode = '23P01';
  end;
  update public.court_sessions set end_at = v_end, amount = amount + (v_rate * p_hours)
  where id = v.id
  returning * into v;
  insert into public.transactions (club_id, venue_id, member_id, amount, type, description, created_by, verification_status)
  values (v_club, v.venue_id, v.member_id, v_rate * p_hours, 'extension', 'Desk extension — recorded charge', auth.uid(), 'unverified');
  return v;
end;
$$;

alter function public.extend_desk_session(uuid, integer) owner to postgres;
revoke all on function public.extend_desk_session(uuid, integer) from public, anon, service_role;
grant execute on function public.extend_desk_session(uuid, integer) to authenticated;

comment on function public.extend_desk_session(uuid, integer) is
  'Club staff at the location (or a club admin) add 1 to 4 hours to a desk session still in play, up to closing time and only if the court is free. Resumed from the reservation-write pause in phase 1.';
