-- Admin phone bookings and moves release lapsed holds first.
--
-- A player's online hold lapses after 15 unpaid minutes, but its row and its court time stay until
-- something sweeps them (private.release_lapsed_holds). Every function that writes a club's bookings
-- must sweep first; club_manage_create_booking and club_manage_move_booking (20261211100000) did
-- not, so an admin was told "That time is already booked" for hours that were free again.
--
-- Both functions are copied unchanged from 20261211100000_club_confirm_72h_admin_bookings.sql
-- except for that one call, made after every check and just before the write. The sweep only ever
-- cancels this club's unpaid holds whose time is up: a sent payment, a hold still in its 15
-- minutes and a desk or phone booking are never touched. Signatures, owners and grants stay.

do $$
begin
  if to_regprocedure('public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text)') is null
     or to_regprocedure('public.club_manage_move_booking(uuid, uuid, date, integer)') is null
     or to_regprocedure('private.release_lapsed_holds(uuid)') is null then
    raise exception 'Apply 20261211100000_club_confirm_72h_admin_bookings.sql first.';
  end if;
end;
$$;

create or replace function public.club_manage_create_booking(
  p_club_id uuid, p_court_id uuid, p_member_id uuid, p_date date, p_start_hour integer, p_hours integer,
  p_mark_paid boolean default false, p_note text default null
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_slot record;
  v_member public.members;
  v_rate numeric(12,2);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_paid boolean := coalesce(p_mark_paid, false);
  v_booking public.bookings;
begin
  if v_note is not null and char_length(v_note) > 120 then
    raise exception 'Keep the note to 120 characters' using errcode = '22023';
  end if;
  select * into v_slot from private.club_manage_slot(p_club_id, p_court_id, p_date, p_start_hour, p_hours);
  select m.* into v_member from public.members m where m.id = p_member_id and m.club_id = p_club_id;
  if v_member.id is null then
    raise exception 'Pick a member of this club' using errcode = 'P0002';
  end if;
  if v_member.status = 'suspended' then
    raise exception 'This member''s account is on hold' using errcode = '55000';
  end if;
  v_rate := case
    when (v_slot.court).member_rate is not null and v_member.membership_type is not null and v_member.status = 'active'
     and v_member.expiry_date >= (now() at time zone 'Asia/Manila')::date
    then (v_slot.court).member_rate
    else (v_slot.court).hourly_rate
  end;

  -- New: cancel the club's lapsed unpaid holds first, so their hours are free again.
  perform private.release_lapsed_holds(p_club_id);

  begin
    insert into public.bookings (
      club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, service_fee, status
    )
    values (
      p_club_id, (v_slot.venue).id, p_court_id, v_member.id, v_slot.start_at, v_slot.end_at, p_hours,
      v_rate * p_hours, 0, case when v_paid then 'confirmed' else 'pending_payment' end::public.booking_status
    )
    returning * into v_booking;
    insert into public.court_allocations (club_id, venue_id, court_id, source, source_id, interval, status, created_by)
    values (
      p_club_id, (v_slot.venue).id, p_court_id, 'booking', v_booking.id,
      tstzrange(v_slot.start_at, v_slot.end_at, '[)'), 'reserved', auth.uid()
    );
  exception when exclusion_violation then
    raise exception 'That time is already booked. Pick another time.' using errcode = '23P01';
  end;

  if v_paid and v_booking.amount > 0 then
    insert into public.transactions (
      club_id, venue_id, member_id, amount, service_fee, type, description, created_by, verification_status
    )
    values (
      p_club_id, v_booking.venue_id, v_member.id, v_booking.amount, 0, 'booking',
      (v_slot.court).name || ' booking · marked paid by the club' || coalesce(' · ' || v_note, ''),
      auth.uid(), 'unverified'
    );
  end if;

  perform private.club_manage_notify(
    v_booking.id, 'Booking made for you',
    'The club booked ' || coalesce(private.booking_slot_text(v_booking.id), 'a court') || ' for you. '
      || case when v_paid then 'It is paid.' else 'Pay at the club.' end
  );
  perform private.club_manage_audit(v_actor, 'booking.manual_create', p_club_id, jsonb_build_object(
    'booking_id', v_booking.id, 'paid', v_paid, 'hours', p_hours, 'amount', v_booking.amount
  ));
  return v_booking.id;
end;
$$;

create or replace function public.club_manage_move_booking(p_booking_id uuid, p_court_id uuid, p_date date, p_start_hour integer)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_found record;
  v_booking public.bookings;
  v_slot record;
  v_from text;
begin
  select * into v_found from private.club_manage_booking_for_update(p_booking_id);
  v_booking := v_found.booking;
  if v_booking.status not in ('pending_payment', 'confirmed') then
    raise exception 'Only a waiting or confirmed booking can be changed' using errcode = '55000';
  end if;
  if v_booking.session_id is not null then
    raise exception 'This booking is already checked in at the desk' using errcode = '55000';
  end if;
  if v_booking.hold_expires_at is not null and v_booking.payment_submitted_at is null and v_booking.status = 'pending_payment' then
    raise exception 'The player is still paying for this booking. Change it once the payment is sent.' using errcode = '55000';
  end if;
  select * into v_slot from private.club_manage_slot(v_booking.club_id, p_court_id, p_date, p_start_hour, v_booking.hours);
  v_from := private.booking_slot_text(v_booking.id);
  -- New: cancel the club's lapsed unpaid holds first, so their hours are free again.
  perform private.release_lapsed_holds(v_booking.club_id);
  begin
    update public.court_allocations a
    set venue_id = (v_slot.venue).id, court_id = p_court_id, interval = tstzrange(v_slot.start_at, v_slot.end_at, '[)')
    where a.source = 'booking' and a.source_id = v_booking.id and a.status in ('held', 'reserved');
    if not found then
      raise exception 'This booking no longer holds its court time' using errcode = '55000';
    end if;
    update public.bookings b
    set venue_id = (v_slot.venue).id, court_id = p_court_id, start_at = v_slot.start_at, end_at = v_slot.end_at
    where b.id = v_booking.id;
  exception when exclusion_violation then
    raise exception 'That time is already booked. Pick another time.' using errcode = '23P01';
  end;
  perform private.club_manage_notify(
    v_booking.id, 'Booking changed',
    'The club moved your booking from ' || coalesce(v_from, 'its old time') || ' to '
      || coalesce(private.booking_slot_text(v_booking.id), 'a new time') || '.'
  );
  perform private.club_manage_audit(v_found.actor, 'booking.move', v_booking.club_id, jsonb_build_object(
    'booking_id', v_booking.id, 'court_id', p_court_id, 'start_at', v_slot.start_at
  ));
end;
$$;
