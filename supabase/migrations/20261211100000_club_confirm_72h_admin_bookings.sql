-- Booking: the club has 72 hours to confirm a sent payment, and club admins and the Brinely
-- superadmin manage bookings (phone bookings marked paid, moving and cancelling).
--
-- Card "Booking: club has 72 hours to confirm a payment" (go-ahead from Dayle, 2026-12-10).
-- Ezzy's answers: the 72 hours is the club's time to confirm. A payment nobody decides stays
-- "waiting for the club" and is never cancelled automatically (it only shows as overdue).
-- Club admins and the Brinely superadmin may modify any confirmed booking, cancel bookings, and
-- make bookings for customers who call in, with a simple "mark as paid".
--
-- 1. public.submit_booking_payment: its latest definition (20261128100800) copied unchanged
--    except confirm_by, which becomes 72 hours after the payment was sent, but never later than
--    the booking's start time. Nothing cancels a sent payment: private.release_lapsed_holds only
--    ever touched unpaid holds (payment_submitted_at is null), and that is unchanged. The
--    player's 15 minutes to pay are unchanged too.
-- 2. New club_manage_* functions. The caller is either an admin of the club the request names
--    (club_staff_roles, never the header alone) or a platform superadmin, who may act in any
--    club and whose every call is written to platform_audit_log. Staff, players and other
--    clubs' admins are refused.
--    - club_manage_options / club_manage_find_members / club_manage_bookings: what the screens
--      need (locations and courts; members by name or code, without contact details; bookings).
--    - club_manage_create_booking: a booking for a member who called in, held at once like a desk
--      booking (no 15-minute hold), either unpaid or marked paid. Marked paid records the charge
--      with no platform service fee (it is not an online booking).
--    - club_manage_mark_paid: marks a waiting or unpaid booking paid (confirmed, charge recorded).
--    - club_manage_move_booking: moves a waiting or confirmed booking to another court, day or
--      time, same length and price.
--    - club_manage_cancel_booking: cancels a waiting or confirmed booking with a reason; its hours
--      are free again and the player is told. A charge already recorded stays (bookings are final).
--
-- Release note: bookings and court_allocations are inside the reservation-write pause. Like
-- hold_court_booking, this adds narrow definer functions, not table grants, and the nine paused
-- functions stay paused.

do $$
begin
  if to_regprocedure('public.submit_booking_payment(uuid, text)') is null
     or to_regprocedure('private.own_booking_for_update(uuid)') is null
     or to_regprocedure('private.booking_slot_text(uuid)') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null
     or not exists (
       select 1 from pg_attribute
       where attrelid = 'public.bookings'::regclass and attname = 'service_fee' and not attisdropped
     ) then
    raise exception 'Apply the GCash checkout, suspended member and booking fee migrations first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The club has 72 hours to confirm a sent payment
-- ---------------------------------------------------------------------------

create or replace function public.submit_booking_payment(p_booking_id uuid, p_reference text)
returns public.bookings
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reference text := regexp_replace(coalesce(p_reference, ''), '\s', '', 'g');
  v_booking public.bookings;
begin
  if auth.uid() is null then
    raise exception 'Please sign in to pay for a booking' using errcode = '42501';
  end if;
  if v_reference !~ '^[A-Za-z0-9]{6,30}$' then
    raise exception 'Enter the GCash reference number: 6 to 30 letters or digits' using errcode = '22023';
  end if;
  v_booking := private.own_booking_for_update(p_booking_id);
  -- New: a member the club put on hold cannot pay for hours held before that, as they cannot hold.
  if exists (
    select 1 from public.members m
    where m.id = v_booking.member_id and m.club_id = v_booking.club_id and m.status = 'suspended'
  ) then
    raise exception 'Your account at this club is on hold. Ask the desk.' using errcode = '42501';
  end if;
  if v_booking.hold_expires_at is null then
    raise exception 'This booking was made at the desk. Pay the club directly.' using errcode = '55000';
  end if;
  if v_booking.payment_submitted_at is not null then
    raise exception 'You already sent a payment for this booking' using errcode = '55000';
  end if;
  -- Whether or not a sweep has cancelled it yet.
  if v_booking.hold_expires_at <= now() then
    raise exception 'Your 15 minutes to pay ran out, so those hours were released. Pick a time again.'
      using errcode = '55000';
  end if;
  if v_booking.status <> 'pending_payment' then
    raise exception 'This hold was released. Pick a time again.' using errcode = '55000';
  end if;
  -- An old GCash receipt cannot pay for a second booking: a reference already on
  -- another live or confirmed booking at this club is refused. The unique index
  -- bookings_club_payment_reference_key settles two attempts at the same moment.
  if exists (
    select 1 from public.bookings b
    where b.club_id = v_booking.club_id
      and b.id <> v_booking.id
      and b.status <> 'cancelled'
      and upper(b.payment_reference) = upper(v_reference)
  ) then
    raise exception 'This GCash reference number was already used for another booking' using errcode = '23505';
  end if;

  begin
    update public.bookings b
    set payment_reference = v_reference,
        payment_submitted_at = now(),
        -- CONFIRM_PAYMENT_HOURS: 72 hours for the club, but never later than the booking's start.
        confirm_by = case when b.start_at > now() then least(now() + interval '72 hours', b.start_at)
                          else now() + interval '72 hours' end,
        payment_method = 'gcash'::public.payment_method
    where b.id = v_booking.id
    returning b.* into v_booking;
  exception when unique_violation then
    raise exception 'This GCash reference number was already used for another booking' using errcode = '23505';
  end;
  return v_booking;
end;
$$;

alter function public.submit_booking_payment(uuid, text) owner to postgres;

comment on column public.bookings.confirm_by is
  'When the club should have checked the payment: 72 hours after it was sent, never later than the booking''s start. After it the request is overdue, but its hours stay held and it is never cancelled automatically.';

-- ---------------------------------------------------------------------------
-- 2. Club admins and the Brinely superadmin manage bookings
-- ---------------------------------------------------------------------------

-- Who may manage this club's bookings: 'admin' (an admin of the club the request names) or
-- 'platform' (a platform superadmin, any club, audited by each function).
create or replace function private.club_manage_actor(p_club_id uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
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
  if p_club_id is null or p_club_id is distinct from private.current_club_id()
     or private.current_club_role(p_club_id) is distinct from 'admin' then
    raise exception 'Only this club''s admins or the Brinely superadmin can manage its bookings' using errcode = '42501';
  end if;
  return 'admin';
end;
$$;

create or replace function private.club_manage_audit(p_actor text, p_action text, p_club_id uuid, p_details jsonb)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_actor = 'platform' then
    perform private.platform_audit(p_action, p_club_id, p_details);
  end if;
end;
$$;

-- Tells the booking's player, when the member has an account.
create or replace function private.club_manage_notify(p_booking_id uuid, p_title text, p_body text)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.notifications (club_id, venue_id, user_id, title, body)
  select b.club_id, b.venue_id, m.user_id, p_title, p_body
  from public.bookings b
  join public.members m on m.id = b.member_id and m.club_id = b.club_id
  where b.id = p_booking_id and m.user_id is not null;
$$;

-- A booking of a club the caller may manage, locked.
create or replace function private.club_manage_booking_for_update(p_booking_id uuid, out booking public.bookings, out actor text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  select b.club_id into v_club from public.bookings b where b.id = p_booking_id;
  if v_club is null then
    raise exception 'Booking not found' using errcode = 'P0002';
  end if;
  begin
    actor := private.club_manage_actor(v_club);
  exception when insufficient_privilege then
    -- Another club's booking looks the same as a missing one.
    raise exception 'Booking not found' using errcode = 'P0002';
  end;
  select b.* into booking from public.bookings b where b.id = p_booking_id for update;
end;
$$;

-- Checks a court and time for the club and returns the court, its location and the times.
create or replace function private.club_manage_slot(
  p_club_id uuid, p_court_id uuid, p_date date, p_start_hour integer, p_hours integer,
  out court public.courts, out venue public.venues, out start_at timestamptz, out end_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_hours is null or p_hours < 1 or p_hours > 24 then
    raise exception 'Pick at least 1 hour' using errcode = '22023';
  end if;
  if p_date is null or p_start_hour is null or p_start_hour not between 0 and 23 then
    raise exception 'Pick a date and a start time' using errcode = '22023';
  end if;
  if p_start_hour + p_hours > 24 then
    raise exception 'A booking must end by midnight' using errcode = '22023';
  end if;
  select c.* into court from public.courts c where c.id = p_court_id and c.club_id = p_club_id;
  select v.* into venue from public.venues v where v.club_id = p_club_id and v.id = court.venue_id and v.is_active;
  if court.id is null or venue.id is null then
    raise exception 'That court is not at this club' using errcode = 'P0002';
  end if;
  if court.status = 'maintenance' then
    raise exception 'This court is out of service. Pick another court.' using errcode = '55000';
  end if;
  if p_start_hour < venue.open_hour or p_start_hour + p_hours > venue.close_hour then
    raise exception 'That time is outside this location''s opening hours' using errcode = '22023';
  end if;
  start_at := (p_date::timestamp + make_interval(hours => p_start_hour)) at time zone venue.timezone;
  end_at := start_at + make_interval(hours => p_hours);
  if start_at < now() - interval '5 minutes' then
    raise exception 'That time has already passed. Pick a later time.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.club_manage_options(p_club_id uuid)
returns table (
  venue_id uuid, venue_name text, timezone text, open_hour integer, close_hour integer,
  court_id uuid, court_name text, court_status text, hourly_rate numeric, member_rate numeric
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.club_manage_actor(p_club_id);
  return query
  select v.id, v.name, v.timezone, v.open_hour::integer, v.close_hour::integer, c.id, c.name, c.status::text, c.hourly_rate, c.member_rate
  from public.venues v
  join public.courts c on c.club_id = v.club_id and c.venue_id = v.id
  where v.club_id = p_club_id and v.is_active
  order by v.name, c.name;
end;
$$;

-- Members by name or member code, without contact details.
create or replace function public.club_manage_find_members(p_club_id uuid, p_query text)
returns table (member_id uuid, full_name text, member_code text, status text)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_query text := btrim(coalesce(p_query, ''));
begin
  if char_length(v_query) < 2 or char_length(v_query) > 60 then
    raise exception 'Type at least 2 letters of the name or the member code' using errcode = '22023';
  end if;
  perform private.club_manage_audit(v_actor, 'booking.member_search', p_club_id, jsonb_build_object('query_length', char_length(v_query)));
  return query
  select m.id, m.full_name, m.member_code, m.status::text
  from public.members m
  where m.club_id = p_club_id
    and (m.full_name ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%' or m.member_code ilike v_query || '%')
  order by m.full_name, m.id
  limit 20;
end;
$$;

create or replace function public.club_manage_bookings(p_club_id uuid, p_venue_id uuid, p_from date, p_days integer default 7)
returns table (
  id uuid, venue_id uuid, venue_name text, court_id uuid, court_name text, member_id uuid, member_name text,
  start_at timestamptz, end_at timestamptz, hours integer, amount numeric, service_fee numeric, status text,
  payment_reference text, payment_submitted_at timestamptz, confirm_by timestamptz, hold_expires_at timestamptz,
  checked_in boolean, created_at timestamptz
)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor text := private.club_manage_actor(p_club_id);
  v_days integer := coalesce(p_days, 7);
  v_from timestamptz;
begin
  if p_from is null or v_days < 1 or v_days > 31 then
    raise exception 'Pick a start day and 1 to 31 days' using errcode = '22023';
  end if;
  v_from := p_from::timestamp at time zone 'Asia/Manila';
  perform private.club_manage_audit(v_actor, 'booking.list', p_club_id, jsonb_build_object('from', p_from, 'days', v_days));
  return query
  select b.id, b.venue_id, v.name, b.court_id, c.name, b.member_id, m.full_name, b.start_at, b.end_at, b.hours,
         b.amount, b.service_fee, b.status::text, b.payment_reference, b.payment_submitted_at, b.confirm_by,
         b.hold_expires_at, b.session_id is not null, b.created_at
  from public.bookings b
  join public.courts c on c.id = b.court_id and c.club_id = b.club_id
  join public.venues v on v.id = b.venue_id and v.club_id = b.club_id
  left join public.members m on m.id = b.member_id and m.club_id = b.club_id
  where b.club_id = p_club_id
    and (p_venue_id is null or b.venue_id = p_venue_id)
    and b.start_at >= v_from and b.start_at < v_from + make_interval(days => v_days)
  order by b.start_at, c.name, b.id;
end;
$$;

-- A booking for a member who called in. Held at once (no 15-minute hold); marked paid records
-- the charge with no platform service fee.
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

-- Marks a waiting or unpaid booking paid: confirmed, and its charge recorded.
create or replace function public.club_manage_mark_paid(p_booking_id uuid, p_note text default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_found record;
  v_booking public.bookings;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_found from private.club_manage_booking_for_update(p_booking_id);
  v_booking := v_found.booking;
  if v_note is not null and char_length(v_note) > 120 then
    raise exception 'Keep the note to 120 characters' using errcode = '22023';
  end if;
  if v_booking.status <> 'pending_payment' then
    raise exception 'Only a booking that is waiting for payment can be marked paid' using errcode = '55000';
  end if;
  if v_booking.hold_expires_at is not null and v_booking.payment_submitted_at is null
     and v_booking.hold_expires_at <= now() then
    raise exception 'The player''s time to pay ran out, so those hours were released. Make a new booking.' using errcode = '55000';
  end if;
  update public.court_allocations a
  set status = 'reserved'
  where a.source = 'booking' and a.source_id = v_booking.id and a.status in ('held', 'reserved');
  if not found then
    raise exception 'This booking no longer holds its court time' using errcode = '55000';
  end if;
  update public.bookings b
  set status = 'confirmed', payment_ref = coalesce(b.payment_reference, b.payment_ref)
  where b.id = v_booking.id
  returning b.* into v_booking;
  if v_booking.amount > 0 then
    insert into public.transactions (
      club_id, venue_id, member_id, amount, service_fee, type, description, created_by, verification_status
    )
    values (
      v_booking.club_id, v_booking.venue_id, v_booking.member_id, v_booking.amount, v_booking.service_fee, 'booking',
      coalesce((select c.name from public.courts c where c.id = v_booking.court_id and c.club_id = v_booking.club_id), 'Court')
        || ' booking · marked paid by the club' || coalesce(' · ' || v_note, ''),
      auth.uid(), 'unverified'
    );
  end if;
  perform private.club_manage_notify(
    v_booking.id, 'Booking confirmed',
    'The club marked your booking paid. ' || coalesce(private.booking_slot_text(v_booking.id), 'Your court time') || ' is booked.'
  );
  perform private.club_manage_audit(v_found.actor, 'booking.mark_paid', v_booking.club_id, jsonb_build_object(
    'booking_id', v_booking.id, 'amount', v_booking.amount
  ));
end;
$$;

-- Moves a waiting or confirmed booking to another court, day or time (same length and price).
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

-- Cancels a waiting or confirmed booking with a reason. A recorded charge stays.
create or replace function public.club_manage_cancel_booking(p_booking_id uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_found record;
  v_booking public.bookings;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v_found from private.club_manage_booking_for_update(p_booking_id);
  v_booking := v_found.booking;
  if char_length(v_reason) < 3 or char_length(v_reason) > 200 then
    raise exception 'Give a reason of 3 to 200 characters' using errcode = '22023';
  end if;
  if v_booking.status not in ('pending_payment', 'confirmed') then
    raise exception 'Only a waiting or confirmed booking can be cancelled' using errcode = '55000';
  end if;
  if v_booking.session_id is not null then
    raise exception 'This booking is already checked in at the desk' using errcode = '55000';
  end if;
  update public.bookings b set status = 'cancelled' where b.id = v_booking.id;
  update public.court_allocations a
  set status = 'cancelled'
  where a.source = 'booking' and a.source_id = v_booking.id and a.status in ('held', 'reserved');
  perform private.club_manage_notify(
    v_booking.id, 'Booking cancelled',
    'The club cancelled your booking for ' || coalesce(private.booking_slot_text(v_booking.id), 'your court time')
      || '. Reason: ' || v_reason
  );
  perform private.club_manage_audit(v_found.actor, 'booking.cancel', v_booking.club_id, jsonb_build_object(
    'booking_id', v_booking.id, 'from', v_booking.status, 'reason', v_reason
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- Owners and grants
-- ---------------------------------------------------------------------------

alter function private.club_manage_actor(uuid) owner to postgres;
alter function private.club_manage_audit(text, text, uuid, jsonb) owner to postgres;
alter function private.club_manage_notify(uuid, text, text) owner to postgres;
alter function private.club_manage_booking_for_update(uuid) owner to postgres;
alter function private.club_manage_slot(uuid, uuid, date, integer, integer) owner to postgres;
alter function public.club_manage_options(uuid) owner to postgres;
alter function public.club_manage_find_members(uuid, text) owner to postgres;
alter function public.club_manage_bookings(uuid, uuid, date, integer) owner to postgres;
alter function public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text) owner to postgres;
alter function public.club_manage_mark_paid(uuid, text) owner to postgres;
alter function public.club_manage_move_booking(uuid, uuid, date, integer) owner to postgres;
alter function public.club_manage_cancel_booking(uuid, text) owner to postgres;

revoke all on function private.club_manage_actor(uuid) from public, anon, authenticated;
revoke all on function private.club_manage_audit(text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.club_manage_notify(uuid, text, text) from public, anon, authenticated;
revoke all on function private.club_manage_booking_for_update(uuid) from public, anon, authenticated;
revoke all on function private.club_manage_slot(uuid, uuid, date, integer, integer) from public, anon, authenticated;
revoke all on function public.club_manage_options(uuid) from public, anon, service_role;
revoke all on function public.club_manage_find_members(uuid, text) from public, anon, service_role;
revoke all on function public.club_manage_bookings(uuid, uuid, date, integer) from public, anon, service_role;
revoke all on function public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text) from public, anon, service_role;
revoke all on function public.club_manage_mark_paid(uuid, text) from public, anon, service_role;
revoke all on function public.club_manage_move_booking(uuid, uuid, date, integer) from public, anon, service_role;
revoke all on function public.club_manage_cancel_booking(uuid, text) from public, anon, service_role;
grant execute on function public.club_manage_options(uuid) to authenticated;
grant execute on function public.club_manage_find_members(uuid, text) to authenticated;
grant execute on function public.club_manage_bookings(uuid, uuid, date, integer) to authenticated;
grant execute on function public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text) to authenticated;
grant execute on function public.club_manage_mark_paid(uuid, text) to authenticated;
grant execute on function public.club_manage_move_booking(uuid, uuid, date, integer) to authenticated;
grant execute on function public.club_manage_cancel_booking(uuid, text) to authenticated;

comment on function public.club_manage_create_booking(uuid, uuid, uuid, date, integer, integer, boolean, text) is
  'Club admins (their club) or the platform superadmin (any club, audited): a booking for a member who called in, unpaid or marked paid (no platform service fee).';
comment on function public.club_manage_cancel_booking(uuid, text) is
  'Club admins (their club) or the platform superadmin (any club, audited): cancel a waiting or confirmed booking with a reason; the player is told.';
