-- Earlier functions that booking add-ons (20261223151411) and draft divisions (20261224070000) leave wrong:
--   * hold_court_booking locks the chosen add-ons, so a price edit cannot split the total from its lines;
--   * club_manage_move_booking keeps limited add-ons within stock at the new time;
--   * club_manage_mark_paid records the same court, add-on and fee breakdown as staff_confirm_booking_payment;
--   * list_public_club_tournament_events hides draft divisions, and events with only drafts, from visitors.
-- booking_addons also gets its missing foreign-key index and loses its service_role grant.
-- Signatures and API grants of the functions are unchanged.
do $$
begin
  if to_regclass('public.booking_addons') is null
     or to_regprocedure('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb)') is null
     or to_regprocedure('public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer)') is null
     or to_regprocedure('public.club_manage_move_booking(uuid, uuid, date, integer)') is null
     or to_regprocedure('public.club_manage_mark_paid(uuid, text)') is null
     or to_regprocedure('public.list_public_club_tournament_events(text, integer)') is null
     or not exists (select 1 from pg_attribute where attrelid = 'public.club_tournaments'::regclass
                    and attname = 'is_published' and not attisdropped) then
    raise exception 'Booking add-ons and event share links are required before 20261224080000';
  end if;
end;
$$;

create index if not exists booking_addons_addon_idx on public.booking_addons (addon_id);
revoke all on table public.booking_addons from service_role;

create or replace function public.admin_upsert_club_addon(
  p_addon_id uuid,
  p_name text,
  p_description text,
  p_price numeric,
  p_unit text,
  p_is_active boolean,
  p_online_bookable boolean default false,
  p_stock_limit integer default null
)
returns public.club_addons
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_admin();
  v_row public.club_addons;
  v_constraint text;
begin
  if p_price is null or p_price < 0 or p_price > 100000 or p_price <> round(p_price, 2) then
    raise exception 'Price must be between 0 and 100,000 pesos' using errcode = '22023';
  end if;
  if p_unit is null or p_unit not in ('per_hour', 'per_booking', 'per_item', 'per_person') then
    raise exception 'Choose how the price is charged' using errcode = '22023';
  end if;
  if p_stock_limit is not null and (p_stock_limit < 1 or p_stock_limit > 999) then
    raise exception 'Stock limit must be between 1 and 999 (or blank for unlimited)' using errcode = '22023';
  end if;

  if p_addon_id is null then
    perform pg_advisory_xact_lock(hashtextextended('club_addons:' || v_club::text, 0));
    if (select count(*) from public.club_addons a where a.club_id = v_club) >= 30 then
      raise exception 'A club can list up to 30 add-ons' using errcode = '22023';
    end if;
    insert into public.club_addons (
      club_id, name, description, price, unit, is_active, online_bookable, stock_limit, position
    )
    values (
      v_club, btrim(coalesce(p_name, '')), nullif(btrim(p_description), ''), p_price, p_unit,
      coalesce(p_is_active, true), coalesce(p_online_bookable, false), p_stock_limit,
      coalesce((select max(a.position) + 1 from public.club_addons a where a.club_id = v_club), 0)
    )
    returning * into v_row;
  else
    update public.club_addons a
    set name = btrim(coalesce(p_name, '')),
        description = nullif(btrim(p_description), ''),
        price = p_price,
        unit = p_unit,
        is_active = coalesce(p_is_active, true),
        online_bookable = coalesce(p_online_bookable, false),
        stock_limit = p_stock_limit,
        updated_at = now()
    where a.id = p_addon_id and a.club_id = v_club
    returning * into v_row;
    if v_row.id is null then
      raise exception 'add-on not found' using errcode = 'P0002';
    end if;
  end if;
  return v_row;
exception
  when unique_violation then
    raise exception 'This club already has an add-on with that name' using errcode = '23505';
  when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    raise exception '%', private.club_profile_message(v_constraint) using errcode = '22023';
end;
$$;

alter function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) owner to postgres;
revoke all on function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) from public, anon, service_role;
grant execute on function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) to authenticated;

create or replace function public.hold_court_booking(
  p_club_id uuid,
  p_venue_id uuid,
  p_court_id uuid,
  p_date date,
  p_start_hour integer,
  p_hours integer,
  p_addons jsonb default '[]'::jsonb
)
returns public.bookings
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c_booking_window_days constant integer := 30;
  c_max_payments_waiting constant integer := 4;
  v_user uuid := auth.uid();
  v_club uuid := private.current_club_id();
  v_member public.members;
  v_venue public.venues;
  v_court public.courts;
  v_start timestamptz;
  v_end timestamptz;
  v_rate numeric(12,2);
  v_court_amount numeric(12,2);
  v_addons_total numeric(12,2) := 0;
  v_service_fee numeric(10,2);
  v_waiting integer;
  v_booking public.bookings;
  v_addons_json jsonb := coalesce(p_addons, '[]'::jsonb);
  v_req record;
  v_addon public.club_addons;
  v_reserved integer;
  v_available integer;
  v_line_total numeric(12,2);
begin
  if v_user is null then
    raise exception 'Please sign in to book a court' using errcode = '42501';
  end if;
  if private.is_platform_superadmin() then
    raise exception 'Platform accounts cannot book courts' using errcode = '42501';
  end if;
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
  if jsonb_typeof(v_addons_json) <> 'array' then
    raise exception 'Add-ons must be a list' using errcode = '22023';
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

  v_start := (p_date::timestamp + make_interval(hours => p_start_hour)) at time zone v_venue.timezone;
  v_end := v_start + make_interval(hours => p_hours);
  if v_start < now() - interval '5 minutes' then
    raise exception 'That time has already passed. Pick a later time.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('booking_hold:' || v_member.id::text, 0));

  if p_date > (now() at time zone v_venue.timezone)::date + c_booking_window_days then
    raise exception 'You can book up to % days ahead. Pick an earlier date.', c_booking_window_days
      using errcode = '22023';
  end if;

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

  perform private.release_lapsed_holds(v_club);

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

  v_rate := case
    when v_court.member_rate is not null
     and v_member.membership_type is not null
     and v_member.status = 'active'
     and v_member.expiry_date >= (now() at time zone 'Asia/Manila')::date
    then v_court.member_rate
    else v_court.hourly_rate
  end;
  v_court_amount := round(v_rate * p_hours, 2);

  select a.booking_fee into v_service_fee
  from public.club_accounts a
  where a.club_id = v_club;
  v_service_fee := coalesce(v_service_fee, 15.00);

  -- Lock add-on inventory for this club when any add-ons are requested, then validate
  -- availability and sum the snapshotted line totals.
  if jsonb_array_length(v_addons_json) > 0 then
    perform pg_advisory_xact_lock(hashtextextended('booking_addons:' || v_club::text, 0));

    for v_req in
      select
        (elem->>'addon_id')::uuid as addon_id,
        sum((elem->>'quantity')::integer)::integer as qty
      from jsonb_array_elements(v_addons_json) elem
      where elem ? 'addon_id' and elem ? 'quantity'
      group by (elem->>'addon_id')::uuid
      order by 1
    loop
      if v_req.addon_id is null or v_req.qty is null or v_req.qty < 1 or v_req.qty > 999 then
        raise exception 'Choose a valid add-on quantity' using errcode = '22023';
      end if;

      select a.* into v_addon
      from public.club_addons a
      where a.id = v_req.addon_id
        and a.club_id = v_club
        and a.is_active
        and a.online_bookable
      for share;
      if v_addon.id is null then
        raise exception 'One of the selected add-ons is no longer available online. Review your add-ons and try again.'
          using errcode = '22023';
      end if;

      if v_addon.stock_limit is not null then
        select coalesce(sum(ba.quantity), 0)::integer into v_reserved
        from public.booking_addons ba
        join public.bookings b on b.id = ba.booking_id
        where ba.club_id = v_club
          and ba.addon_id = v_addon.id
          and (
            b.status = 'confirmed'
            or (
              b.status = 'pending_payment'
              and (
                b.payment_submitted_at is not null
                or b.hold_expires_at is null
                or b.hold_expires_at > now()
              )
            )
          )
          and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(v_start, v_end, '[)');

        v_available := greatest(0, v_addon.stock_limit - v_reserved);
        if v_req.qty > v_available then
          if v_available = 0 then
            raise exception '% is out of stock for this time.', v_addon.name using errcode = '55000';
          else
            raise exception 'Only % % available for this time.', v_available, v_addon.name using errcode = '55000';
          end if;
        end if;
      end if;

      v_line_total := case
        when v_addon.unit = 'per_hour' then round(v_addon.price * v_req.qty * p_hours, 2)
        else round(v_addon.price * v_req.qty, 2)
      end;
      v_addons_total := round(v_addons_total + v_line_total, 2);
    end loop;
  end if;

  begin
    insert into public.bookings (
      club_id, venue_id, court_id, member_id, start_at, end_at, hours,
      court_amount, addons_amount, service_fee, amount, status, hold_expires_at
    )
    values (
      v_club, p_venue_id, p_court_id, v_member.id, v_start, v_end, p_hours,
      v_court_amount, v_addons_total, v_service_fee,
      round(v_court_amount + v_addons_total + v_service_fee, 2),
      'pending_payment', now() + interval '15 minutes'
    )
    returning * into v_booking;

    if jsonb_array_length(v_addons_json) > 0 then
      insert into public.booking_addons (
        booking_id, club_id, addon_id, addon_name, unit, unit_price, quantity, hours, line_total
      )
      select
        v_booking.id,
        v_club,
        a.id,
        a.name,
        a.unit,
        a.price,
        req.qty,
        case when a.unit = 'per_hour' then p_hours else 1 end,
        case when a.unit = 'per_hour' then round(a.price * req.qty * p_hours, 2) else round(a.price * req.qty, 2) end
      from (
        select
          (elem->>'addon_id')::uuid as addon_id,
          sum((elem->>'quantity')::integer)::integer as qty
        from jsonb_array_elements(v_addons_json) elem
        where elem ? 'addon_id' and elem ? 'quantity'
        group by (elem->>'addon_id')::uuid
      ) req
      join public.club_addons a on a.id = req.addon_id and a.club_id = v_club
      order by a.position, a.created_at;
    end if;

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

alter function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb) owner to postgres;
revoke all on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb) from public, anon, service_role;
grant execute on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb) to authenticated;

create or replace function public.club_manage_move_booking(p_booking_id uuid, p_court_id uuid, p_date date, p_start_hour integer)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_found record;
  v_booking public.bookings;
  v_slot record;
  v_from text;
  v_short text;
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
  perform private.release_lapsed_holds(v_booking.club_id);
  if exists (select 1 from public.booking_addons ba where ba.booking_id = v_booking.id) then
    -- Same lock as hold_court_booking, so a hold and a move cannot both take the last items.
    perform pg_advisory_xact_lock(hashtextextended('booking_addons:' || v_booking.club_id::text, 0));
    select a.name into v_short
    from (
      select ba.addon_id, sum(ba.quantity) as qty
      from public.booking_addons ba
      where ba.booking_id = v_booking.id and ba.addon_id is not null
      group by ba.addon_id
    ) mine
    join public.club_addons a on a.id = mine.addon_id and a.stock_limit is not null
    where mine.qty + (
      select coalesce(sum(o.quantity), 0)
      from public.booking_addons o
      join public.bookings b on b.id = o.booking_id
      where o.addon_id = mine.addon_id
        and b.id <> v_booking.id
        and b.status in ('confirmed', 'pending_payment')
        and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(v_slot.start_at, v_slot.end_at, '[)')
    ) > a.stock_limit
    order by a.name
    limit 1;
    if v_short is not null then
      raise exception 'Not enough % left at that time for this booking. Pick another time.', v_short using errcode = '55000';
    end if;
  end if;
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

alter function public.club_manage_move_booking(uuid, uuid, date, integer) owner to postgres;
revoke all on function public.club_manage_move_booking(uuid, uuid, date, integer) from public, anon, service_role;
grant execute on function public.club_manage_move_booking(uuid, uuid, date, integer) to authenticated;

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
      club_id, venue_id, member_id, booking_id, amount, court_amount, addons_amount, service_fee, addon_items,
      type, description, created_by, verification_status
    )
    values (
      v_booking.club_id, v_booking.venue_id, v_booking.member_id, v_booking.id, v_booking.amount,
      coalesce(v_booking.court_amount,
        greatest(0, round(v_booking.amount - coalesce(v_booking.service_fee, 0) - v_booking.addons_amount, 2))),
      v_booking.addons_amount, v_booking.service_fee,
      (select coalesce(jsonb_agg(jsonb_build_object(
         'addon_id', ba.addon_id, 'name', ba.addon_name, 'unit', ba.unit, 'unit_price', ba.unit_price,
         'quantity', ba.quantity, 'hours', ba.hours, 'line_total', ba.line_total
       ) order by ba.created_at, ba.id), '[]'::jsonb)
       from public.booking_addons ba where ba.booking_id = v_booking.id),
      'booking',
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

alter function public.club_manage_mark_paid(uuid, text) owner to postgres;
revoke all on function public.club_manage_mark_paid(uuid, text) from public, anon, service_role;
grant execute on function public.club_manage_mark_paid(uuid, text) to authenticated;

create or replace function public.list_public_club_tournament_events(
  p_slug text,
  p_limit integer default 20
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  select c.id into v_club_id
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  where c.slug = lower(btrim(coalesce(p_slug, '')))
    and c.is_active
    and a.status = 'active';
  if v_club_id is null then
    return null;
  end if;

  return coalesce((
    select jsonb_agg(
      private.event_summary_json(ev.id)
        || private.published_event_counts(ev.id)
        || jsonb_build_object(
          'divisions', coalesce((
            select jsonb_agg(private.tournament_summary_json(t.id) order by t.division_order asc, t.created_at asc)
            from public.club_tournaments t
            where t.club_id = v_club_id and t.event_id = ev.id and t.status <> 'cancelled' and t.is_published
          ), '[]'::jsonb)
        )
      order by ev.status_order, ev.scheduled_at asc nulls last, ev.created_at desc, ev.id desc
    )
    from (
      select e.id, e.scheduled_at, e.created_at,
             case e.status when 'live' then 0 when 'setup' then 1 else 2 end as status_order
      from public.club_tournament_events e
      where e.club_id = v_club_id and e.status <> 'cancelled'
        and exists (
          select 1 from public.club_tournaments t
          where t.club_id = e.club_id and t.event_id = e.id and t.status <> 'cancelled' and t.is_published
        )
      order by status_order, e.scheduled_at asc nulls last, e.created_at desc, e.id desc
      limit v_limit
    ) ev
  ), '[]'::jsonb);
end;
$$;

alter function public.list_public_club_tournament_events(text, integer) owner to postgres;
revoke all on function public.list_public_club_tournament_events(text, integer) from public, service_role;
grant execute on function public.list_public_club_tournament_events(text, integer) to anon, authenticated;
