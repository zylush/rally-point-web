-- Booking add-ons & full payment breakdown.
--
-- Players choose online-bookable club add-ons (e.g. paddle rental) during court booking
-- and see the full breakdown before paying: court amount, each add-on with quantity and
-- line total, flat "Platform fee" (once per booking, nothing extra for add-ons), and total.
--
-- Key invariants:
-- 1. Club admins mark which club_addons can be ordered online (online_bookable) and can
--    set an optional rental stock_limit enforced across overlapping active bookings/holds.
-- 2. per_hour add-ons are charged for the whole booking duration (price * quantity * hours).
-- 3. bookings stores court_amount and addons_amount separately from service_fee and amount,
--    and booking_addons snapshots each chosen add-on's name, unit, unit_price, quantity,
--    hours, and line_total when the 15-minute hold starts so later price edits never alter
--    existing bookings.
-- 4. staff_confirm_booking_payment copies court_amount, addons_amount, service_fee, and
--    addon_items onto the recorded transaction so booking details, booking emails, and
--    recorded charges all show the exact same breakdown lines.

do $$
begin
  if to_regclass('public.club_addons') is null
     or to_regclass('public.bookings') is null
     or to_regclass('public.transactions') is null
     or to_regprocedure('public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean)') is null
     or to_regprocedure('public.get_public_club_profile(text)') is null
     or to_regprocedure('public.hold_court_booking(uuid, uuid, uuid, date, integer, integer)') is null
     or to_regprocedure('public.staff_confirm_booking_payment(uuid)') is null then
    raise exception 'Apply the club business profile and booking fee breakdown migrations first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Club add-ons: online_bookable flag + optional rental stock_limit
-- ---------------------------------------------------------------------------

alter table public.club_addons
  add column if not exists online_bookable boolean not null default false;

alter table public.club_addons
  add column if not exists stock_limit integer null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.club_addons'::regclass
      and conname = 'club_addons_stock_limit_check'
  ) then
    alter table public.club_addons
      add constraint club_addons_stock_limit_check
      check (stock_limit is null or (stock_limit >= 1 and stock_limit <= 999));
  end if;
end;
$$;

comment on column public.club_addons.online_bookable is
  'Whether players can order this add-on online while booking a court.';
comment on column public.club_addons.stock_limit is
  'Optional rental stock cap enforced across overlapping active bookings and holds; NULL means unlimited.';

-- Replace 6-arg admin_upsert_club_addon with 8-arg version (defaults keep older callers compatible).
drop function if exists public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean);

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
    raise exception 'An add-on with that name already exists' using errcode = '23505';
  when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    raise exception '%', private.club_profile_message(v_constraint) using errcode = '22023';
end;
$$;

alter function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) owner to postgres;
revoke all on function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) from public, anon, service_role;
grant execute on function public.admin_upsert_club_addon(uuid, text, text, numeric, text, boolean, boolean, integer) to authenticated;

-- Include online_bookable and stock_limit in public club profile add-ons.
create or replace function public.get_public_club_profile(p_slug text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'about', p.about,
    'phone', p.phone,
    'email', p.email,
    'facebook_url', p.facebook_url,
    'messenger_url', p.messenger_url,
    'instagram_url', p.instagram_url,
    'website_url', p.website_url,
    'amenities', coalesce(to_jsonb(p.amenities), '[]'::jsonb),
    'payment_note', p.payment_note,
    'house_rules', p.house_rules,
    'cancellation_policy', p.cancellation_policy,
    'terms', p.terms,
    'payment_methods', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'label', m.label, 'account_name', m.account_name,
        'account_number', m.account_number, 'qr_path', m.qr_path
      ) order by m.position, m.created_at)
      from public.club_payment_methods m where m.club_id = c.id and m.is_active
    ), '[]'::jsonb),
    'addons', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'description', a.description, 'price', a.price, 'unit', a.unit,
        'online_bookable', a.online_bookable, 'stock_limit', a.stock_limit
      ) order by a.position, a.created_at)
      from public.club_addons a where a.club_id = c.id and a.is_active
    ), '[]'::jsonb),
    'coaches', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', co.id, 'full_name', co.full_name, 'headline', co.headline, 'bio', co.bio,
        'hourly_rate', co.hourly_rate, 'contact_phone', co.contact_phone,
        'contact_url', co.contact_url, 'photo_path', co.photo_path
      ) order by co.position, co.created_at)
      from public.club_coaches co where co.club_id = c.id and co.is_active
    ), '[]'::jsonb),
    'gallery', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'path', g.path, 'caption', g.caption)
        order by g.position, g.created_at)
      from public.club_gallery_photos g where g.club_id = c.id
    ), '[]'::jsonb)
  )
  from public.clubs c
  join public.club_accounts a on a.club_id = c.id
  left join public.club_profiles p on p.club_id = c.id
  where c.slug = lower(btrim(p_slug)) and c.is_active and a.status = 'active';
$$;

alter function public.get_public_club_profile(text) owner to postgres;
revoke all on function public.get_public_club_profile(text) from public, service_role;
grant execute on function public.get_public_club_profile(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Separate court_amount & addons_amount on bookings + booking_addons snapshots
-- ---------------------------------------------------------------------------

alter table public.bookings
  add column if not exists court_amount numeric(12,2);

alter table public.bookings
  add column if not exists addons_amount numeric(12,2) not null default 0;

update public.bookings
set court_amount = greatest(0, round(amount - coalesce(service_fee, 0) - coalesce(addons_amount, 0), 2))
where court_amount is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bookings'::regclass
      and conname = 'bookings_court_amount_check'
  ) then
    alter table public.bookings
      add constraint bookings_court_amount_check check (court_amount is null or court_amount >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bookings'::regclass
      and conname = 'bookings_addons_amount_check'
  ) then
    alter table public.bookings
      add constraint bookings_addons_amount_check check (addons_amount >= 0);
  end if;
end;
$$;

comment on column public.bookings.court_amount is
  'Court rental amount in pesos stored separately from add-ons and platform fee.';
comment on column public.bookings.addons_amount is
  'Sum of snapshotted booking_addons line totals in pesos for this booking.';

create table if not exists public.booking_addons (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  club_id uuid not null references public.clubs (id) on delete cascade,
  addon_id uuid references public.club_addons (id) on delete set null,
  addon_name text not null constraint booking_addons_name_check check (char_length(addon_name) between 1 and 60),
  unit text not null constraint booking_addons_unit_check
    check (unit in ('per_hour', 'per_booking', 'per_item', 'per_person')),
  unit_price numeric(12,2) not null constraint booking_addons_price_check check (unit_price >= 0 and unit_price <= 100000),
  quantity integer not null constraint booking_addons_qty_check check (quantity >= 1 and quantity <= 999),
  hours integer not null default 1 constraint booking_addons_hours_check check (hours >= 1 and hours <= 24),
  line_total numeric(12,2) not null constraint booking_addons_total_check check (line_total >= 0),
  created_at timestamptz not null default now()
);

create index if not exists booking_addons_booking_idx on public.booking_addons (booking_id);
create index if not exists booking_addons_club_addon_idx on public.booking_addons (club_id, addon_id);

alter table public.booking_addons enable row level security;
revoke all on table public.booking_addons from public, anon, authenticated;
grant select on table public.booking_addons to authenticated;

drop policy if exists booking_addons_select_via_booking on public.booking_addons;
create policy booking_addons_select_via_booking on public.booking_addons
  for select to authenticated
  using (
    exists (
      select 1 from public.bookings b
      where b.id = booking_addons.booking_id
    )
  );

comment on table public.booking_addons is
  'Price-snapshotted add-ons chosen on a court booking hold. Direct writes are disabled; rows are created inside hold_court_booking.';

-- ---------------------------------------------------------------------------
-- 3. Breakdown columns on transactions (recorded charges)
-- ---------------------------------------------------------------------------

alter table public.transactions
  add column if not exists booking_id uuid references public.bookings (id) on delete set null;

alter table public.transactions
  add column if not exists court_amount numeric(12,2);

alter table public.transactions
  add column if not exists addons_amount numeric(12,2) not null default 0;

alter table public.transactions
  add column if not exists addon_items jsonb not null default '[]'::jsonb;

create index if not exists transactions_booking_idx
  on public.transactions (booking_id) where booking_id is not null;

update public.transactions
set court_amount = greatest(0, round(amount - coalesce(service_fee, 0) - coalesce(addons_amount, 0), 2))
where type = 'booking' and court_amount is null;

comment on column public.transactions.court_amount is
  'Court rental amount in pesos for booking transactions, stored separately from add-ons and platform fee.';
comment on column public.transactions.addons_amount is
  'Total add-ons amount in pesos for booking transactions.';
comment on column public.transactions.addon_items is
  'Snapshotted add-on breakdown lines [{addon_id, name, unit, unit_price, quantity, hours, line_total}] for booking transactions.';

-- ---------------------------------------------------------------------------
-- 4. Public & authenticated RPC: live add-on availability for a chosen window
-- ---------------------------------------------------------------------------

create or replace function public.club_addon_availability(
  p_club_id uuid,
  p_venue_id uuid,
  p_date date,
  p_start_hour integer,
  p_hours integer
)
returns table (
  addon_id uuid,
  name text,
  description text,
  price numeric,
  unit text,
  stock_limit integer,
  reserved_quantity integer,
  available_stock integer
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_venue public.venues;
  v_start timestamptz;
  v_end timestamptz;
  v_user uuid := auth.uid();
  v_member_id uuid;
begin
  if p_club_id is null or p_venue_id is null or p_date is null
     or p_start_hour is null or p_start_hour not between 0 and 23
     or p_hours is null or p_hours < 1 or p_start_hour + p_hours > 24 then
    return;
  end if;

  if not exists (
    select 1 from public.clubs c
    join public.club_accounts ca on ca.club_id = c.id
    where c.id = p_club_id and c.is_active and ca.status = 'active'
  ) then
    return;
  end if;

  select v.* into v_venue
  from public.venues v
  where v.club_id = p_club_id and v.id = p_venue_id and v.is_active;
  if v_venue.id is null then
    return;
  end if;

  v_start := (p_date::timestamp + make_interval(hours => p_start_hour)) at time zone v_venue.timezone;
  v_end := v_start + make_interval(hours => p_hours);

  if v_user is not null then
    select m.id into v_member_id
    from public.members m
    where m.club_id = p_club_id and m.user_id = v_user;
  end if;

  return query
  with reserved as (
    select ba.addon_id, coalesce(sum(ba.quantity), 0)::integer as qty
    from public.booking_addons ba
    join public.bookings b on b.id = ba.booking_id
    where ba.club_id = p_club_id
      and ba.addon_id is not null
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
      -- Exclude caller's own unpaid hold since starting a new hold releases it.
      and not (
        v_member_id is not null
        and b.member_id = v_member_id
        and b.status = 'pending_payment'
        and b.payment_submitted_at is null
        and b.hold_expires_at is not null
      )
      and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(v_start, v_end, '[)')
    group by ba.addon_id
  )
  select
    a.id as addon_id,
    a.name,
    a.description,
    a.price,
    a.unit,
    a.stock_limit,
    coalesce(r.qty, 0)::integer as reserved_quantity,
    case
      when a.stock_limit is null then null
      else greatest(0, a.stock_limit - coalesce(r.qty, 0))::integer
    end as available_stock
  from public.club_addons a
  left join reserved r on r.addon_id = a.id
  where a.club_id = p_club_id
    and a.is_active
    and a.online_bookable
  order by a.position, a.created_at;
end;
$$;

alter function public.club_addon_availability(uuid, uuid, date, integer, integer) owner to postgres;
revoke all on function public.club_addon_availability(uuid, uuid, date, integer, integer) from public, service_role;
grant execute on function public.club_addon_availability(uuid, uuid, date, integer, integer) to anon, authenticated;

comment on function public.club_addon_availability(uuid, uuid, date, integer, integer) is
  'Returns active online-bookable add-ons for a club with current prices and rental stock remaining for the requested time window.';

-- ---------------------------------------------------------------------------
-- 5. hold_court_booking with optional p_addons snapshot & rental stock enforcement
-- ---------------------------------------------------------------------------

drop function if exists public.hold_court_booking(uuid, uuid, uuid, date, integer, integer);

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
    loop
      if v_req.addon_id is null or v_req.qty is null or v_req.qty < 1 or v_req.qty > 999 then
        raise exception 'Choose a valid add-on quantity' using errcode = '22023';
      end if;

      select a.* into v_addon
      from public.club_addons a
      where a.id = v_req.addon_id
        and a.club_id = v_club
        and a.is_active
        and a.online_bookable;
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

comment on function public.hold_court_booking(uuid, uuid, uuid, date, integer, integer, jsonb) is
  'Holds court hours for 15 minutes with optional online-bookable add-ons (stock-checked and price-snapshotted) plus flat platform fee.';

-- ---------------------------------------------------------------------------
-- 6. staff_confirm_booking_payment carries court_amount, addons_amount, addon_items
-- ---------------------------------------------------------------------------

create or replace function public.staff_confirm_booking_payment(p_booking_id uuid)
returns public.bookings
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_player uuid;
  v_addon_items jsonb;
  v_court_amount numeric(12,2);
  v_addons_amount numeric(12,2);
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'addon_id', ba.addon_id,
    'name', ba.addon_name,
    'unit', ba.unit,
    'unit_price', ba.unit_price,
    'quantity', ba.quantity,
    'hours', ba.hours,
    'line_total', ba.line_total
  ) order by ba.created_at, ba.id), '[]'::jsonb)
  into v_addon_items
  from public.booking_addons ba
  where ba.booking_id = v_booking.id;

  v_addons_amount := coalesce(v_booking.addons_amount, 0);
  v_court_amount := coalesce(
    v_booking.court_amount,
    greatest(0, round(v_booking.amount - coalesce(v_booking.service_fee, 0) - v_addons_amount, 2))
  );

  insert into public.transactions (
    club_id, venue_id, member_id, booking_id,
    amount, court_amount, addons_amount, service_fee, addon_items,
    type, description, created_by, verification_status
  )
  values (
    v_booking.club_id, v_booking.venue_id, v_booking.member_id, v_booking.id,
    v_booking.amount, v_court_amount, v_addons_amount, v_booking.service_fee, v_addon_items,
    'booking',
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
  'Staff or an admin at the booking''s location confirms a sent GCash payment: booked, charge (with snapshotted court_amount, addons_amount, service_fee, and addon_items) recorded, player told.';
