-- Add a member to a desk session resumes (reservation-write pause, phase 1 of 3).
--
-- add_member_to_session has been paused since 20260925174111_reservation_write_pause.sql. This
-- migration reworks it for clubs and gives execute back to signed-in callers only.
--
-- What changes from the 20260921090000_tenant_ready.sql definition:
--   - Club: the session must be in the request's club (private.current_club_id(), active clubs
--     only). A session id from another club is refused with the same words as a missing one.
--     Platform accounts never run a club's desk.
--   - Role: club staff with a grant for the session's location, or a club admin.
--   - Session: only a session still in play takes a member.
--   - Member: must belong to the club and not be suspended.
--   - Lapsed online holds are released first, like every function that writes a club's
--     reservations.
-- As before, a session that already names a member keeps it, and the price is not changed
-- (the charge was recorded when the rental started).

do $guard$
begin
  if to_regprocedure('public.add_member_to_session(uuid, uuid)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.is_platform_superadmin()') is null then
    raise exception 'Apply 20261128100800_suspended_member_payments.sql and earlier migrations first';
  end if;
end
$guard$;

create or replace function public.add_member_to_session(p_session_id uuid, p_member_id uuid)
returns public.court_sessions
language plpgsql volatile security definer set search_path = pg_catalog, public, private
as $$
declare
  v_club uuid := private.current_club_id();
  v public.court_sessions;
  v_member public.members;
begin
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot run a club''s desk' using errcode = '42501';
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
  select m.* into v_member from public.members m where m.id = p_member_id and m.club_id = v_club;
  if v_member.id is null then
    raise exception 'That member is not in this club' using errcode = 'P0002';
  end if;
  if v_member.status = 'suspended' then
    raise exception 'This member''s account is on hold. Ask a club admin.' using errcode = '42501';
  end if;
  update public.court_sessions
  set member_id = coalesce(member_id, v_member.id), created_by = auth.uid()
  where id = v.id
  returning * into v;
  return v;
end;
$$;

alter function public.add_member_to_session(uuid, uuid) owner to postgres;
revoke all on function public.add_member_to_session(uuid, uuid) from public, anon, service_role;
grant execute on function public.add_member_to_session(uuid, uuid) to authenticated;

comment on function public.add_member_to_session(uuid, uuid) is
  'Club staff at the location (or a club admin) name the club member playing in a desk session that is still in play. Resumed from the reservation-write pause in phase 1.';
