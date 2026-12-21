-- Desk rental resumes (reservation-write pause, phase 1 of 3; owner-approved order on the
-- Notion card "Lift the booking-write pause": desk, then open play, then cancellations).
--
-- create_desk_rental has been paused since 20260925174111_reservation_write_pause.sql (execute
-- revoked from every API role). This migration reworks it for clubs and gives execute back to
-- signed-in callers only. The other paused functions stay paused, including
-- create_unpaid_desk_booking (no screen uses it yet).
--
-- What changes from the 20260921090000_tenant_ready.sql definition:
--   - Club: the club comes from the request (private.current_club_id(), active clubs only), and
--     p_club_id must name that club. Platform accounts never run a club's desk.
--   - Role: club staff with a grant for the location, or a club admin
--     (private.can_operate_venue, which also needs the location to be active).
--   - Court: must be at that location and not out of service.
--   - Member: must belong to the club and not be suspended. A guest name is tidied like
--     account names and limited to 80 characters.
--   - Opening hours: the rental starts now and must end by the location's closing hour, and
--     cannot start before it opens, in the location's time zone.
--   - Lapsed online holds are released first (private.release_lapsed_holds), so their hours
--     are free again for the court_allocations overlap rule.
--   - Overlap: if the court is already held, booked or in play for part of those hours, the
--     desk gets a plain answer (23P01) instead of a constraint name.
--   - Member rate: a member with an active membership (a plan, status active, expiry not
--     passed in Philippine time) pays the court's member rate when it has one, like
--     hold_court_booking. Everyone else pays the regular rate.
-- The session, allocation, court status and 'court_rental' transaction rows are written as
-- before (security definer, owned by postgres; the table write pause on API roles stays).

do $guard$
begin
  if to_regprocedure('public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.tidy_name(text)') is null
     or to_regprocedure('private.is_platform_superadmin()') is null
     or to_regprocedure('private.can_operate_venue(uuid, uuid)') is null then
    raise exception 'Apply 20261128100800_suspended_member_payments.sql and earlier migrations first';
  end if;
end
$guard$;

create or replace function public.create_desk_rental(
  p_club_id uuid, p_venue_id uuid, p_court_id uuid, p_member_id uuid, p_guest_name text, p_hours integer
)
returns public.court_sessions
language plpgsql volatile security definer set search_path = pg_catalog, public, private
as $$
declare
  v_club uuid := private.current_club_id();
  v public.court_sessions;
  v_venue public.venues;
  v_court public.courts;
  v_member public.members;
  v_guest text := nullif(private.tidy_name(p_guest_name), '');
  v_start timestamptz := now();
  v_end timestamptz;
  v_local timestamp;
  v_hour numeric;
  v_rate numeric;
begin
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot run a club''s desk' using errcode = '42501';
  end if;
  if v_club is null or p_club_id is distinct from v_club
     or private.can_operate_venue(v_club, p_venue_id) is not true then
    raise exception 'Only club staff at this location can start a court rental' using errcode = '42501';
  end if;
  if p_hours is null or p_hours not between 1 and 4 then
    raise exception 'A desk rental is 1 to 4 hours' using errcode = '22023';
  end if;
  if char_length(coalesce(v_guest, '')) > 80 then
    raise exception 'Guest name is limited to 80 characters' using errcode = '22023';
  end if;

  select vn.* into v_venue from public.venues vn where vn.id = p_venue_id and vn.club_id = v_club;
  select c.* into v_court from public.courts c
  where c.id = p_court_id and c.club_id = v_club and c.venue_id = p_venue_id;
  if v_court.id is null then
    raise exception 'That court is not at this location' using errcode = 'P0002';
  end if;
  if v_court.status = 'maintenance' then
    raise exception 'This court is out of service. Pick another court.' using errcode = '55000';
  end if;

  if p_member_id is not null then
    select m.* into v_member from public.members m where m.id = p_member_id and m.club_id = v_club;
    if v_member.id is null then
      raise exception 'That member is not in this club' using errcode = 'P0002';
    end if;
    if v_member.status = 'suspended' then
      raise exception 'This member''s account is on hold. Ask a club admin.' using errcode = '42501';
    end if;
  end if;

  -- The rental starts now, in the location's time zone, and must fit in its opening hours.
  v_end := v_start + make_interval(hours => p_hours);
  v_local := v_start at time zone coalesce(v_venue.timezone, 'Asia/Manila');
  v_hour := extract(epoch from (v_local - date_trunc('day', v_local))) / 3600;
  if v_hour < v_venue.open_hour then
    raise exception 'This location is not open yet' using errcode = '22023';
  end if;
  if v_hour + p_hours > v_venue.close_hour then
    raise exception 'That would run past closing time. Pick fewer hours.' using errcode = '22023';
  end if;

  perform private.release_lapsed_holds(v_club);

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
    insert into public.court_sessions (club_id, venue_id, court_id, member_id, guest_name, start_at, end_at, status, amount, created_by)
    values (v_club, p_venue_id, p_court_id, v_member.id, v_guest, v_start, v_end, 'playing', v_rate * p_hours, auth.uid())
    returning * into v;
    insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status, created_by)
    values (v_club, p_venue_id, p_court_id, 'session', v.id, tstzrange(v_start, v_end, '[)'), 'playing', auth.uid());
  exception when exclusion_violation then
    raise exception 'This court is already booked for part of that time. Pick another court or fewer hours.'
      using errcode = '23P01';
  end;
  update public.courts set status = 'occupied' where id = p_court_id and club_id = v_club;
  insert into public.transactions (club_id, venue_id, member_id, amount, type, description, created_by, verification_status)
  values (v_club, p_venue_id, v_member.id, v.amount, 'court_rental', 'Desk rental — recorded charge', auth.uid(), 'unverified');
  return v;
end;
$$;

alter function public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer) owner to postgres;
revoke all on function public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer) from public, anon, service_role;
grant execute on function public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer) to authenticated;

comment on function public.create_desk_rental(uuid, uuid, uuid, uuid, text, integer) is
  'Club staff at the location (or a club admin) start a 1 to 4 hour walk-in court session from now, within opening hours, for a member (member rate when active) or a guest. Resumed from the reservation-write pause in phase 1.';
