-- Single-session Open Play cancel and safe delete RPCs (admin & platform superadmin).
--
-- Safety & invariants:
--   * Strictly additive RPCs; zero schema changes or direct table grants.
--   * Delete is only allowed when zero registrations, legacy signups, or Rally games exist.
--   * Cancel keeps history intact, unpublishes the link, releases court allocations,
--     cancels active holds/offers, and notifies affected players.
--   * Every function sets search_path = '', is owned by postgres, and grants authenticated only.

do $$
begin
  if to_regclass('public.open_plays') is null
     or to_regclass('public.open_play_registrations') is null
     or to_regclass('public.open_play_signups') is null
     or to_regclass('public.open_play_rally_sessions') is null
     or to_regclass('public.open_play_rally_matches') is null
     or to_regclass('public.court_allocations') is null
     or to_regclass('public.event_payment_proofs') is null
     or to_regprocedure('private.require_explicit_superadmin_club()') is null then
    raise exception 'Required prerequisites missing before 20261226100000_open_play_cancel_and_delete.sql';
  end if;
end;
$$;

create or replace function public.club_manage_cancel_open_play(
  p_open_play_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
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
      is_published = false
  where id = v_op.id and club_id = v_club;

  delete from public.court_allocations
  where club_id = v_club
    and source = 'open_play'
    and source_id = v_op.id;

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
$$;

create or replace function public.club_manage_delete_open_play(
  p_open_play_id uuid
)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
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

  delete from public.court_allocations
  where club_id = v_club
    and source = 'open_play'
    and source_id = v_op.id;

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
$$;

create or replace function public.staff_list_pending_event_payments(
  p_venue_id uuid default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
  v_role public.user_role := null;
begin
  if auth.uid() is null or private.is_platform_superadmin() then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;
  v_role := private.current_club_role(v_club);
  if v_club is null or v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
    raise exception 'Club staff or admin access required' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(item order by (item ->> 'confirm_by') asc nulls last, (item ->> 'payment_submitted_at') asc nulls last)
    from (
      select jsonb_build_object(
        'kind', 'open_play',
        'registration_id', r.id,
        'event_id', op.id,
        'event_title', op.title,
        'venue_id', op.venue_id,
        'starts_at', op.start_at,
        'member_name', coalesce(m.full_name, 'Player'),
        'member_code', coalesce(m.member_code, ''),
        'fee_amount', r.fee_amount,
        'platform_fee_php', r.platform_fee_php,
        'payment_reference', r.payment_reference,
        'payment_proof_path', p.id::text,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.open_play_registrations r
      join public.open_plays op on op.id = r.open_play_id and op.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      left join public.event_payment_proofs p on p.open_play_registration_id = r.id
      where r.club_id = v_club
        and r.status = 'awaiting_confirmation'
        and op.status <> 'cancelled'::public.open_play_status
        and (p_venue_id is null or op.venue_id = p_venue_id)
        and (v_role = 'admin'::public.user_role or private.can_operate_venue(v_club, op.venue_id))

      union all

      select jsonb_build_object(
        'kind', 'tournament',
        'registration_id', r.id,
        'event_id', t.id,
        'event_title', t.title,
        'venue_id', t.venue_id,
        'starts_at', t.scheduled_at,
        'member_name', coalesce(m.full_name, 'Player') || coalesce(' & ' || m2.full_name, ''),
        'member_code', coalesce(m.member_code, ''),
        'fee_amount', r.fee_amount,
        'platform_fee_php', r.platform_fee_php,
        'payment_reference', r.payment_reference,
        'payment_proof_path', p.id::text,
        'payment_submitted_at', r.payment_submitted_at,
        'confirm_by', r.confirm_by
      ) as item
      from public.club_tournament_registrations r
      join public.club_tournaments t on t.id = r.tournament_id and t.club_id = r.club_id
      join public.members m on m.id = r.member_id and m.club_id = r.club_id
      left join public.members m2 on m2.id = r.partner_member_id and m2.club_id = r.club_id
      left join public.event_payment_proofs p on p.tournament_registration_id = r.id
      where r.club_id = v_club
        and r.status = 'awaiting_confirmation'
        and (p_venue_id is null or t.venue_id = p_venue_id)
        and (v_role = 'admin'::public.user_role or t.venue_id is null or private.can_operate_venue(v_club, t.venue_id))
    ) combined
  ), '[]'::jsonb);
end;
$$;

alter function public.club_manage_cancel_open_play(uuid) owner to postgres;
alter function public.club_manage_delete_open_play(uuid) owner to postgres;
alter function public.staff_list_pending_event_payments(uuid) owner to postgres;

revoke all on function public.club_manage_cancel_open_play(uuid) from public, anon, service_role;
grant execute on function public.club_manage_cancel_open_play(uuid) to authenticated;

revoke all on function public.club_manage_delete_open_play(uuid) from public, anon, service_role;
grant execute on function public.club_manage_delete_open_play(uuid) to authenticated;

revoke all on function public.staff_list_pending_event_payments(uuid) from public, anon, service_role;
grant execute on function public.staff_list_pending_event_payments(uuid) to authenticated;
