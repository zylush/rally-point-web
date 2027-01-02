-- Fixes for 20270102093124_open_play_multi_court_payments.sql, which reached staging before its review.

-- The session courts table is reached only through the checked functions, like the other open play tables.
revoke all on table public.open_play_courts from service_role;

-- A payment the desk confirmed without a reference is money received too. Cash walk-ins are settled at the door.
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
      and (r.payment_submitted_at is not null or r.payment_reference is not null
           or (r.transaction_id is not null and not r.is_walk_in))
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

-- Record when a series session was cancelled, like a single cancel does.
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
    set status = 'cancelled'::public.open_play_status,
        cancelled_at = now()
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

-- Declining a payment on a cancelled session means no money arrived, so nothing is left to refund.
CREATE OR REPLACE FUNCTION public.staff_decide_open_play_registration(p_registration_id uuid, p_decision text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_reason text := nullif(private.tidy_name(p_reason), '');
  v_reg public.open_play_registrations;
  v_op public.open_plays;
  v_is_superadmin boolean := private.is_platform_superadmin();
  v_club uuid;
  v_role public.user_role;
  v_is_delegated boolean := false;
  v_tx_id uuid := null;
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_decision not in ('confirm', 'reject') then
    raise exception 'Choose confirm or reject' using errcode = '22023';
  end if;
  if v_decision = 'reject' and (v_reason is null or char_length(v_reason) > 200) then
    raise exception 'Enter a short reason (1 to 200 characters)' using errcode = '22023';
  end if;

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id;

  if not found then
    raise exception 'Registration not found' using errcode = 'P0002';
  end if;

  if v_is_superadmin then
    v_club := private.require_explicit_superadmin_club();
    if v_reg.club_id <> v_club then
      raise exception 'Registration not found' using errcode = 'P0002';
    end if;
  else
    v_is_delegated := exists (
      select 1 from public.open_play_managers om
      where om.club_id = v_reg.club_id
        and om.open_play_id = v_reg.open_play_id
        and om.user_id = auth.uid()
        and om.can_confirm_payments
        and (
          exists (
            select 1 from public.club_staff_roles csr
            where csr.club_id = v_reg.club_id and csr.user_id = auth.uid() and csr.is_active
          )
          or exists (
            select 1 from public.members m
            where m.club_id = v_reg.club_id and m.user_id = auth.uid() and m.status <> 'suspended'::public.member_status
          )
        )
    );
    if v_is_delegated then
      v_club := v_reg.club_id;
    else
      v_club := private.current_club_id();
      v_role := private.current_club_role(v_club);
      if v_club is null or v_reg.club_id <> v_club or v_role is null or v_role not in ('staff'::public.user_role, 'admin'::public.user_role) then
        raise exception 'Club staff or admin access required' using errcode = '42501';
      end if;
    end if;
  end if;

  if v_reg.member_id is not null and exists (
    select 1 from public.members m
    where m.club_id = v_club and m.user_id = auth.uid() and m.id = v_reg.member_id
  ) then
    raise exception 'Another staff member or an admin must decide your own registration' using errcode = '42501';
  end if;

  select * into v_op
  from public.open_plays op
  where op.id = v_reg.open_play_id and op.club_id = v_club
  for update;

  if v_op.id is null then
    raise exception 'Open play session not found' using errcode = 'P0002';
  end if;
  if not v_is_delegated and v_role = 'staff'::public.user_role and private.can_operate_venue(v_club, v_op.venue_id) is not true then
    raise exception 'Only staff assigned to this location can decide payments' using errcode = '42501';
  end if;

  perform private.sweep_open_play_registrations(v_op.id);

  select * into v_reg
  from public.open_play_registrations r
  where r.id = p_registration_id
  for update;

  if v_decision = 'confirm' then
    if v_op.status = 'cancelled'::public.open_play_status then
      raise exception 'Cannot confirm a registration for a cancelled session' using errcode = '22023';
    end if;
    if v_reg.status not in ('awaiting_confirmation', 'holding') then
      raise exception 'This registration is not waiting for payment confirmation' using errcode = '22023';
    end if;

    if v_reg.fee_amount > 0 and v_reg.transaction_id is null then
      insert into public.transactions (
        club_id, venue_id, member_id, amount, service_fee, type, description, verification_status, created_by
      )
      values (
        v_club,
        v_op.venue_id,
        v_reg.member_id,
        v_reg.fee_amount,
        v_reg.platform_fee_php,
        'other'::public.tx_type,
        left('Open play: ' || v_op.title || coalesce(' · Ref ' || v_reg.payment_reference, ''), 200),
        'unverified',
        auth.uid()
      )
      returning id into v_tx_id;
    else
      v_tx_id := v_reg.transaction_id;
    end if;

    update public.open_play_registrations
    set status = 'confirmed',
        confirmed_at = now(),
        confirmed_by = auth.uid(),
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        decision_reason = null,
        transaction_id = v_tx_id,
        updated_at = now()
    where id = v_reg.id;

    perform private.notify_member(
      v_club, v_op.venue_id, v_reg.member_id,
      'Open play payment confirmed',
      'Your payment for ' || v_op.title || ' was confirmed. You are in!'
    );
  else
    if v_reg.status in ('rejected', 'cancelled', 'expired') then
      raise exception 'Registration is already closed' using errcode = '22023';
    end if;

    update public.open_play_registrations
    set status = 'rejected',
        decision_reason = v_reason,
        refund_status = case when refund_status = 'manual_refund_required' then 'none' else refund_status end,
        refund_flagged_at = case when refund_status = 'manual_refund_required' then null else refund_flagged_at end,
        hold_expires_at = null,
        offer_expires_at = null,
        waitlist_position = null,
        updated_at = now()
    where id = v_reg.id;

    perform private.notify_member(
      v_club, v_op.venue_id, v_reg.member_id,
      'Open play payment not confirmed',
      'Your payment for ' || v_op.title || ' could not be confirmed: ' || v_reason
    );

    perform private.sweep_open_play_registrations(v_op.id);
  end if;

  if v_is_superadmin then
    perform private.platform_audit(
      'open_play.registration_decide',
      v_club,
      jsonb_build_object('open_play_id', v_op.id, 'registration_id', v_reg.id, 'decision', v_decision)
    );
  end if;

  return private.open_play_staff_registration_json(v_reg.id);
end;
$function$;
