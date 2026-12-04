-- Booking fee breakdown: ₱15.00 default service fee added on top of the club's court price.
--
-- Owner & task decision (2026-11-28): players pay the club's court booking fee plus the
-- platform's flat Service fee (defaulting to PHP 15.00 per online booking, adjustable per club
-- by the superadmin via platform_set_booking_fee). The club keeps its full court booking fee,
-- and the platform earns the flat service fee.
--
-- Online holds snapshot `bookings.service_fee` when held, and confirmed online bookings pass
-- that snapshot to `transactions.service_fee` so `private.record_platform_commission()`
-- records the exact fee quoted at checkout even if the club's fee changes before confirmation.
-- Desk bookings (and earlier bookings/transactions) keep `service_fee = 0` / NULL.

do $$
begin
  if to_regclass('public.club_accounts') is null
     or to_regclass('public.platform_commissions') is null
     or to_regclass('public.bookings') is null
     or to_regclass('public.transactions') is null
     or not exists (
       select 1 from pg_attribute
       where attrelid = 'public.club_accounts'::regclass and attname = 'booking_fee' and not attisdropped
     )
     or not exists (
       select 1 from pg_attribute
       where attrelid = 'public.bookings'::regclass and attname = 'hold_expires_at' and not attisdropped
     )
     or to_regprocedure('private.current_club_id()') is null
     or to_regprocedure('private.record_platform_commission()') is null
     or to_regprocedure('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer)') is null
     or to_regprocedure('public.staff_confirm_booking_payment(uuid)') is null then
    raise exception 'Apply the flat booking fee and GCash checkout migrations first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Default platform booking fee: PHP 15.00 per booking
-- ---------------------------------------------------------------------------

alter table public.club_accounts
  alter column booking_fee set default 15;

update public.club_accounts
set booking_fee = 15,
    updated_at = now()
where booking_fee = 0;

comment on column public.club_accounts.booking_fee is
  'Platform service fee in pesos for each online court booking (defaults to PHP 15.00, added on top at online checkout; desk walk-in rentals carry PHP 0). Set by the superadmin.';

-- ---------------------------------------------------------------------------
-- Fee snapshots on bookings and transactions (reservation-write pause kept)
-- ---------------------------------------------------------------------------

alter table public.bookings
  add column service_fee numeric(10,2) not null default 0;

alter table public.bookings
  add constraint bookings_service_fee_check check (service_fee >= 0 and service_fee <= amount);

comment on column public.bookings.service_fee is
  'Flat platform service fee in pesos added to the court price at online checkout; 0 for desk and earlier bookings.';

-- Keep direct writes paused on bookings (SELECT stays as granted).
revoke insert, update, delete, truncate, references, trigger, maintain
  on table public.bookings from public, anon, authenticated, service_role;

alter table public.transactions
  add column service_fee numeric(10,2);

alter table public.transactions
  add constraint transactions_service_fee_check check (service_fee is null or (service_fee >= 0 and service_fee <= amount));

comment on column public.transactions.service_fee is
  'Snapshotted platform service fee in pesos when recorded from an online booking checkout; NULL for desk/legacy charges.';

revoke insert, update, delete, truncate, references, trigger, maintain
  on table public.transactions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Public / player read-only booking fee lookup
-- ---------------------------------------------------------------------------

-- Returns only the active club's flat booking fee for online checkout display; inactive
-- clubs and unknown links return NULL, and no contact or billing details are exposed.
create or replace function public.get_public_club_booking_fee(p_slug text default null)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select a.booking_fee
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.is_active
    and a.status = 'active'
    and case
      when nullif(btrim(coalesce(p_slug, '')), '') is not null then lower(c.slug) = lower(btrim(p_slug))
      else c.id = private.current_club_id()
    end
  limit 1;
$$;

alter function public.get_public_club_booking_fee(text) owner to postgres;
revoke all on function public.get_public_club_booking_fee(text) from public;
grant execute on function public.get_public_club_booking_fee(text) to anon, authenticated;

comment on function public.get_public_club_booking_fee(text) is
  'Public read-only lookup of an active club''s flat online booking service fee in pesos.';

-- ---------------------------------------------------------------------------
-- Online hold adds service_fee on top of court price and snapshots it,
-- keeping the 30-day window and 4-waiting-payments security checks intact
-- ---------------------------------------------------------------------------

create or replace function public.hold_court_booking(
  p_club_id uuid,
  p_venue_id uuid,
  p_court_id uuid,
  p_date date,
  p_start_hour integer,
  p_hours integer
)
returns public.bookings
language plpgsql volatile security definer set search_path = ''
as $$
declare
  -- BOOKING_WINDOW_DAYS: a booking date is at most this many days after today (venue time).
  c_booking_window_days constant integer := 30;
  -- MAX_PAYMENTS_WAITING: sent payments a player may have waiting for this club at once.
  c_max_payments_waiting constant integer := 4;
  v_user uuid := auth.uid();
  v_club uuid := private.current_club_id();
  v_member public.members;
  v_venue public.venues;
  v_court public.courts;
  v_start timestamptz;
  v_end timestamptz;
  v_rate numeric(12,2);
  v_service_fee numeric(10,2);
  v_waiting integer;
  v_booking public.bookings;
begin
  if v_user is null then
    raise exception 'Please sign in to book a court' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot book courts' using errcode = '42501';
  end if;
  -- Like the desk functions, p_club_id must be the club the request names. The
  -- header grants nothing: the caller's own members row there is what counts.
  if v_club is null or p_club_id is distinct from v_club
     or not exists (
       select 1 from public.club_accounts a where a.club_id = v_club and a.status = 'active'
     ) then
    raise exception 'This club is not taking bookings' using errcode = '22023';
  end if;
  select m.* into v_member
  from public.members m
  where m.club_id = v_club and m.user_id = v_user;
  if v_member.id is null then
    raise exception 'Join this club before booking a court' using errcode = '42501';
  end if;
  if v_member.status = 'suspended' then
    raise exception 'Your account at this club is on hold. Ask the desk.' using errcode = '42501';
  end if;

  if p_hours is null or p_hours < 1 then
    raise exception 'Pick at least 1 hour' using errcode = '22023';
  end if;
  if p_date is null or p_start_hour is null or p_start_hour not between 0 and 23 then
    raise exception 'Pick a date and a start time' using errcode = '22023';
  end if;
  if p_start_hour + p_hours > 24 then
    raise exception 'A booking must end by midnight' using errcode = '22023';
  end if;

  select v.* into v_venue
  from public.venues v
  where v.club_id = v_club and v.id = p_venue_id and v.is_active;
  select c.* into v_court
  from public.courts c
  where c.id = p_court_id and c.club_id = v_club and c.venue_id = p_venue_id;
  if v_venue.id is null or v_court.id is null then
    raise exception 'That court is not at this location' using errcode = 'P0002';
  end if;
  if v_court.status = 'maintenance' then
    raise exception 'This court is out of service. Pick another court.' using errcode = '55000';
  end if;
  if p_start_hour < v_venue.open_hour or p_start_hour + p_hours > v_venue.close_hour then
    raise exception 'That time is outside this location''s opening hours' using errcode = '22023';
  end if;

  -- Venues are held to Asia/Manila, so the date and hour are Philippine time.
  v_start := (p_date::timestamp + make_interval(hours => p_start_hour)) at time zone v_venue.timezone;
  v_end := v_start + make_interval(hours => p_hours);
  if v_start < now() - interval '5 minutes' then
    raise exception 'That time has already passed. Pick a later time.' using errcode = '22023';
  end if;

  -- One request at a time per player, so two quick taps cannot take two holds.
  perform pg_advisory_xact_lock(hashtextextended('booking_hold:' || v_member.id::text, 0));

  -- BOOKING_WINDOW_DAYS: up to 30 days after today, counted in the venue's time zone.
  if p_date > (now() at time zone v_venue.timezone)::date + c_booking_window_days then
    raise exception 'You can book up to % days ahead. Pick an earlier date.', c_booking_window_days
      using errcode = '22023';
  end if;

  -- MAX_PAYMENTS_WAITING: a sent payment never lapses (the player paid; the club confirms or
  -- rejects it), so without a cap one account could hold every court with made-up references.
  -- Only this player's online bookings in this club whose payment was sent count: desk bookings
  -- (no hold_expires_at), unpaid holds and other clubs do not. Their rows are locked first, so a
  -- payment sent for the player's unpaid hold at this same moment is counted too.
  perform 1
  from public.bookings b
  where b.club_id = v_club
    and b.member_id = v_member.id
    and b.status = 'pending_payment'
    and b.hold_expires_at is not null
  for update of b;
  select count(*)::integer into v_waiting
  from public.bookings b
  where b.club_id = v_club
    and b.member_id = v_member.id
    and b.status = 'pending_payment'
    and b.hold_expires_at is not null
    and b.payment_submitted_at is not null;
  if v_waiting >= c_max_payments_waiting then
    raise exception 'You have % % waiting for the club to check. You can book again once the club confirms or rejects one.',
      v_waiting, case when v_waiting = 1 then 'payment' else 'payments' end
      using errcode = '55000';
  end if;

  -- Cancel the club's lapsed holds first, so their hours are free again for the
  -- overlap constraint.
  perform private.release_lapsed_holds(v_club);

  -- One unpaid hold per player: starting again (say, after leaving checkout or a
  -- refresh) gives back the previous hold. Only online holds count: a hold whose
  -- payment was sent, and desk bookings (no hold_expires_at), are never touched.
  with mine as (
    update public.bookings b
    set status = 'cancelled'
    where b.club_id = v_club
      and b.member_id = v_member.id
      and b.status = 'pending_payment'
      and b.payment_submitted_at is null
      and b.hold_expires_at is not null
    returning b.id
  )
  update public.court_allocations a
  set status = 'cancelled'
  from mine m
  where a.source = 'booking' and a.source_id = m.id and a.status = 'held';

  -- An active membership: a plan, status 'active', and an expiry date that has
  -- not passed in Philippine time. Players (no plan) pay the regular rate.
  v_rate := case
    when v_court.member_rate is not null
     and v_member.membership_type is not null
     and v_member.status = 'active'
     and v_member.expiry_date >= (now() at time zone 'Asia/Manila')::date
    then v_court.member_rate
    else v_court.hourly_rate
  end;

  select a.booking_fee into v_service_fee
  from public.club_accounts a
  where a.club_id = v_club;
  v_service_fee := coalesce(v_service_fee, 15.00);

  begin
    insert into public.bookings (
      club_id, venue_id, court_id, member_id, start_at, end_at, hours, amount, service_fee, status, hold_expires_at
    )
    values (
      v_club, p_venue_id, p_court_id, v_member.id, v_start, v_end, p_hours,
      (v_rate * p_hours) + v_service_fee, v_service_fee, 'pending_payment', now() + interval '15 minutes'
    )
    returning * into v_booking;

    insert into public.court_allocations (
      club_id, venue_id, court_id, source, source_id, interval, status, created_by
    )
    values (
      v_club, p_venue_id, p_court_id, 'booking', v_booking.id,
      tstzrange(v_start, v_end, '[)'), 'held', v_user
    );
  exception when exclusion_violation then
    raise exception 'That time was just taken. Pick another time.' using errcode = '23P01';
  end;

  return v_booking;
end;
$$;

alter function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer) owner to postgres;
revoke all on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer) from public, anon, service_role;
grant execute on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer) to authenticated;

comment on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer) is
  'A player or member of the club holds one or more court hours in a row (ending by midnight) for 15 minutes while paying the club''s GCash QR. Adds and snapshots the club''s flat service fee on top of the court price.';

-- ---------------------------------------------------------------------------
-- Confirming payment carries the snapshotted service_fee to transactions/ledger
-- ---------------------------------------------------------------------------

create or replace function public.staff_confirm_booking_payment(p_booking_id uuid)
returns public.bookings
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_player uuid;
begin
  v_booking := private.payment_to_decide(p_booking_id, 'confirm');

  update public.bookings b
  set status = 'confirmed',
      payment_ref = b.payment_reference
  where b.id = v_booking.id
  returning b.* into v_booking;
  update public.court_allocations a
  set status = 'reserved'
  where a.source = 'booking' and a.source_id = v_booking.id and a.status = 'held';
  if not found then
    raise exception 'This booking no longer holds its court time' using errcode = '55000';
  end if;

  -- A 'booking' charge, so the platform commission trigger records its line with
  -- the exact service_fee quoted when the booking was held.
  insert into public.transactions (
    club_id, venue_id, member_id, amount, service_fee, type, description, created_by, verification_status
  )
  values (
    v_booking.club_id, v_booking.venue_id, v_booking.member_id, v_booking.amount, v_booking.service_fee, 'booking',
    coalesce((select c.name from public.courts c
              where c.id = v_booking.court_id and c.club_id = v_booking.club_id), 'Court')
      || ' booking · GCash ref ' || v_booking.payment_reference,
    auth.uid(), 'unverified'
  );

  select m.user_id into v_player
  from public.members m
  where m.id = v_booking.member_id and m.club_id = v_booking.club_id;
  if v_player is not null then
    insert into public.notifications (club_id, venue_id, user_id, title, body)
    values (
      v_booking.club_id, v_booking.venue_id, v_player, 'Booking confirmed',
      'The club confirmed your GCash payment. '
        || coalesce(private.booking_slot_text(v_booking.id), 'Your court time') || ' is booked.'
    );
  end if;

  return v_booking;
end;
$$;

alter function public.staff_confirm_booking_payment(uuid) owner to postgres;
revoke all on function public.staff_confirm_booking_payment(uuid) from public, anon, service_role;
grant execute on function public.staff_confirm_booking_payment(uuid) to authenticated;

comment on function public.staff_confirm_booking_payment(uuid) is
  'Staff or an admin at the booking''s location confirms a sent GCash payment: booked, charge (with snapshotted service_fee) recorded, player told.';

create or replace function private.record_platform_commission()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_rate numeric(5,2);
  v_fee numeric(10,2);
  v_commission numeric(12,2);
begin
  begin
    select a.commission_rate, a.booking_fee into v_rate, v_fee
    from public.club_accounts a where a.club_id = new.club_id;
    v_rate := coalesce(v_rate, 0);
    v_fee := coalesce(new.service_fee, case when new.type = 'booking' then coalesce(v_fee, 0) else 0 end);
    v_commission := least(new.amount, v_fee + round(new.amount * v_rate / 100, 2));
    insert into public.platform_commissions (
      club_id, venue_id, transaction_id, gross_amount, commission_rate, booking_fee,
      commission_amount, club_net_amount, verification_status
    )
    values (
      new.club_id, new.venue_id, new.id, new.amount, v_rate, v_fee,
      v_commission, new.amount - v_commission, coalesce(new.verification_status, 'unverified')
    )
    on conflict (transaction_id) do nothing;
  exception when others then
    raise warning 'Platform commission not recorded for transaction %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

alter function private.record_platform_commission() owner to postgres;
revoke all on function private.record_platform_commission() from public, anon, authenticated;
