-- End a desk session resumes (reservation-write pause, phase 1 of 3).
--
-- end_desk_session has been paused since 20260925174111_reservation_write_pause.sql. This
-- migration reworks it for clubs and gives execute back to signed-in callers only.
--
-- What changes from the 20260921090000_tenant_ready.sql definition:
--   - Club: the session must be in the request's club (active clubs only); another club's
--     session is refused like a missing one. Platform accounts never run a club's desk.
--   - Role: club staff with a grant for the session's location, or a club admin.
--   - Session: only a session still in play can be ended (ending twice is refused instead of
--     silently rewriting it).
--   - Court status: the court shows available again unless another session, hold or booking
--     covers the court right now. Before, any future booking on the court kept it 'occupied'
--     after the session ended.
--   - Lapsed online holds are released first, like every function that writes a club's
--     reservations.

do $guard$
begin
  if to_regprocedure('public.end_desk_session(uuid)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null
     or to_regprocedure('private.is_platform_superadmin()') is null then
    raise exception 'Apply 20261128100800_suspended_member_payments.sql and earlier migrations first';
  end if;
end
$guard$;

create or replace function public.end_desk_session(p_session_id uuid)
returns public.court_sessions
language plpgsql volatile security definer set search_path = pg_catalog, public, private
as $$
declare
  v_club uuid := private.current_club_id();
  v public.court_sessions;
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
  update public.court_sessions set status = 'completed', end_at = least(end_at, now())
  where id = v.id
  returning * into v;
  update public.court_allocations set status = 'completed'
  where source = 'session' and source_id = v.id and status = 'playing';
  update public.courts c set status = 'available'
  where c.id = v.court_id and c.club_id = v_club and c.status = 'occupied'
    and not exists (
      select 1 from public.court_allocations a
      where a.court_id = v.court_id
        and a.status in ('held', 'reserved', 'playing')
        and a.interval @> now()
    );
  return v;
end;
$$;

alter function public.end_desk_session(uuid) owner to postgres;
revoke all on function public.end_desk_session(uuid) from public, anon, service_role;
grant execute on function public.end_desk_session(uuid) to authenticated;

comment on function public.end_desk_session(uuid) is
  'Club staff at the location (or a club admin) end a desk session still in play; the court shows available unless something else covers it now. Resumed from the reservation-write pause in phase 1.';
