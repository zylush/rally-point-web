-- Platform fee: weekly bills, Brinely's pay-to details, open and closed weeks.
--
-- Cards "Platform fee: weekly bill, Brinely QR, superadmin marks Paid" and "Platform fee:
-- open/closed weeks for audit + admin payment reminder" (go-ahead from Dayle, 2026-12-10).
-- Answers on the cards: all bills are due on Saturday, payment is weekly, clubs are told in the
-- app and by email, the fee covers online bookings only (desk walk-ins carry none), weeks are
-- Open until paid and then Closed, only the superadmin closes or reopens a week, and Brinely's
-- QR comes from the client later (so it is a setting, empty until the superadmin fills it in).
--
-- How it works:
-- - A bill covers one week, Monday to Sunday in Philippine time, for one club. It adds up the
--   platform fee on the club's online court bookings (platform_commissions lines whose charge
--   is a 'booking'), by the time the line was recorded. It is due the Saturday after the week.
-- - Bills are made for finished weeks only, from platform_fee_settings.billing_starts_on, and
--   only when something is owed. A finished week's lines no longer change, so a bill's amount
--   is fixed when it is made. They are made when a club admin or the superadmin opens the bills,
--   and by private.run_platform_fee_billing(), which a scheduled job may also call.
-- - The club admin sends a payment reference; the superadmin approves it (the bill becomes Paid
--   and its week Closed) or rejects it with a reason. Every superadmin decision is audited.
-- - A Closed week is locked: no payments, no decisions. The superadmin may close an unpaid week
--   with a reason (nothing more is owed: status 'waived'), or reopen a closed week with a
--   reason (it becomes Unpaid again and any approved payment is voided). Both are audited.
-- - Club admins are told in the app (public.notifications) and by email (a queue read only by
--   the send-platform-fee-emails function with the service role) when a bill is ready, when a
--   payment is approved or rejected, when a bill is overdue, and at the reminder time they pick.
--
-- Only that club's admins see or pay its bills; staff, players and other clubs never do. The
-- reservation-write pause is untouched: no booking, transaction or ledger function changes.

do $$
begin
  if to_regclass('public.platform_commissions') is null
     or to_regclass('public.notifications') is null
     or to_regprocedure('private.require_platform_superadmin()') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null
     or to_regprocedure('private.current_club_id()') is null
     or to_regprocedure('private.current_club_role(uuid)') is null
     or not exists (
       select 1 from pg_attribute
       where attrelid = 'public.transactions'::regclass and attname = 'service_fee' and not attisdropped
     ) then
    raise exception 'Apply the platform control and booking fee breakdown migrations first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Week helpers (Philippine time, Monday to Sunday, due the Saturday after)
-- ---------------------------------------------------------------------------

create or replace function private.platform_fee_week_start(p_at timestamptz)
returns date
language sql immutable set search_path = ''
as $$
  select date_trunc('week', p_at at time zone 'Asia/Manila')::date;
$$;

create or replace function private.platform_fee_today()
returns date
language sql stable set search_path = ''
as $$
  select (now() at time zone 'Asia/Manila')::date;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- One row: where clubs pay Brinely, and the first week that is billed.
create table public.platform_fee_settings (
  id boolean primary key default true check (id),
  pay_to_method text check (pay_to_method is null or char_length(pay_to_method) between 1 and 60),
  pay_to_name text check (pay_to_name is null or char_length(pay_to_name) between 1 and 120),
  pay_to_account text check (pay_to_account is null or char_length(pay_to_account) between 1 and 80),
  qr_image_url text check (qr_image_url is null or (char_length(qr_image_url) <= 2048 and qr_image_url ~ '^https://')),
  instructions text check (instructions is null or char_length(instructions) <= 500),
  billing_starts_on date not null default private.platform_fee_week_start(now())
    check (extract(isodow from billing_starts_on) = 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
insert into public.platform_fee_settings (id) values (true);

comment on table public.platform_fee_settings is
  'Brinely''s pay-to details for weekly platform fee bills (set by the superadmin; empty until the client gives the QR) and the first billed week.';

create table public.platform_fee_bills (
  id uuid primary key default extensions.gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  week_end date generated always as (week_start + 6) stored,
  due_on date generated always as (week_start + 12) stored,
  amount numeric(12,2) not null check (amount >= 0),
  booking_count integer not null check (booking_count >= 0),
  status text not null default 'unpaid' check (status in ('unpaid', 'payment_sent', 'paid', 'waived')),
  is_closed boolean not null default false,
  closed_at timestamptz,
  closed_by uuid references auth.users (id) on delete set null,
  close_reason text check (close_reason is null or char_length(close_reason) <= 300),
  overdue_notified_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (club_id, week_start),
  check (is_closed = (status in ('paid', 'waived')))
);
create index platform_fee_bills_status_idx on public.platform_fee_bills (status, due_on);

create table public.platform_fee_payments (
  id uuid primary key default extensions.gen_random_uuid(),
  bill_id uuid not null references public.platform_fee_bills (id) on delete cascade,
  club_id uuid not null references public.clubs (id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  reference text not null check (char_length(reference) between 4 and 60),
  note text check (note is null or char_length(note) <= 300),
  submitted_by uuid references auth.users (id) on delete set null,
  submitted_at timestamptz not null default clock_timestamp(),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'voided')),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  decision_reason text check (decision_reason is null or char_length(decision_reason) <= 300)
);
create index platform_fee_payments_bill_idx on public.platform_fee_payments (bill_id, submitted_at desc);
create index platform_fee_payments_status_idx on public.platform_fee_payments (status, submitted_at);
create unique index platform_fee_payments_one_pending on public.platform_fee_payments (bill_id) where status = 'pending';

-- The club admins' own reminder: a weekday (Monday 1 to Saturday 6, on or before the Saturday
-- due date) and an hour in Philippine time, with a note to themselves.
create table public.platform_fee_reminders (
  club_id uuid primary key references public.clubs (id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 6),
  hour smallint not null check (hour between 0 and 23),
  note text check (note is null or char_length(note) <= 200),
  last_sent_week date,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Emails waiting to go out. Only the send-platform-fee-emails function (service role) reads it.
create table public.platform_fee_email_outbox (
  id uuid primary key default extensions.gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  bill_id uuid references public.platform_fee_bills (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('bill_ready', 'payment_approved', 'payment_rejected', 'overdue', 'reminder')),
  subject text not null,
  body text not null,
  created_at timestamptz not null default clock_timestamp(),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts integer not null default 0,
  last_error text
);
create index platform_fee_email_outbox_pending_idx on public.platform_fee_email_outbox (created_at) where sent_at is null;

alter table public.platform_fee_settings enable row level security;
alter table public.platform_fee_bills enable row level security;
alter table public.platform_fee_payments enable row level security;
alter table public.platform_fee_reminders enable row level security;
alter table public.platform_fee_email_outbox enable row level security;

revoke all on table public.platform_fee_settings, public.platform_fee_bills, public.platform_fee_payments,
  public.platform_fee_reminders, public.platform_fee_email_outbox from public, anon, authenticated, service_role;

-- Club admins read their own club's bills, payments and reminder; writes go through functions.
grant select on table public.platform_fee_bills, public.platform_fee_payments, public.platform_fee_reminders to authenticated;

create policy platform_fee_bills_admin_select on public.platform_fee_bills
for select to authenticated
using (club_id = (select private.current_club_id()) and private.current_club_role(club_id) = 'admin');

create policy platform_fee_payments_admin_select on public.platform_fee_payments
for select to authenticated
using (club_id = (select private.current_club_id()) and private.current_club_role(club_id) = 'admin');

create policy platform_fee_reminders_admin_select on public.platform_fee_reminders
for select to authenticated
using (club_id = (select private.current_club_id()) and private.current_club_role(club_id) = 'admin');

-- Only the definer functions below touch these two tables.
create policy platform_fee_settings_no_api on public.platform_fee_settings
  as restrictive for all to anon, authenticated using (false) with check (false);
create policy platform_fee_email_outbox_no_api on public.platform_fee_email_outbox
  as restrictive for all to anon, authenticated using (false) with check (false);

-- Every foreign key gets an index in its own column order.
create index platform_fee_settings_updated_by_idx on public.platform_fee_settings (updated_by);
create index platform_fee_bills_closed_by_idx on public.platform_fee_bills (closed_by);
create index platform_fee_payments_club_idx on public.platform_fee_payments (club_id);
create index platform_fee_payments_submitted_by_idx on public.platform_fee_payments (submitted_by);
create index platform_fee_payments_decided_by_idx on public.platform_fee_payments (decided_by);
create index platform_fee_reminders_updated_by_idx on public.platform_fee_reminders (updated_by);
create index platform_fee_email_outbox_club_idx on public.platform_fee_email_outbox (club_id);
create index platform_fee_email_outbox_bill_idx on public.platform_fee_email_outbox (bill_id);
create index platform_fee_email_outbox_user_idx on public.platform_fee_email_outbox (user_id);

-- ---------------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------------

create or replace function private.platform_fee_money(p_amount numeric)
returns text
language sql immutable set search_path = ''
as $$
  select 'PHP ' || to_char(coalesce(p_amount, 0), 'FM999,999,990.00');
$$;

create or replace function private.platform_fee_week_label(p_week_start date)
returns text
language sql immutable set search_path = ''
as $$
  select to_char(p_week_start, 'FMMon FMDD') || ' to ' || to_char(p_week_start + 6, 'FMMon FMDD, YYYY');
$$;

-- Tells every active admin of the club, in the app and by email (queued).
create or replace function private.notify_club_fee_admins(
  p_club_id uuid, p_bill_id uuid, p_kind text, p_title text, p_body text
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.notifications (club_id, venue_id, user_id, title, body)
  select p_club_id, null, r.user_id, p_title, p_body
  from public.club_staff_roles r
  join public.profiles p on p.id = r.user_id
  where r.club_id = p_club_id and r.role = 'admin' and r.is_active;

  insert into public.platform_fee_email_outbox (club_id, bill_id, user_id, kind, subject, body)
  select p_club_id, p_bill_id, r.user_id, p_kind, p_title, p_body
  from public.club_staff_roles r
  join auth.users u on u.id = r.user_id
  where r.club_id = p_club_id and r.role = 'admin' and r.is_active
    and u.email is not null and u.email_confirmed_at is not null;
end;
$$;

-- Makes the bills for finished weeks (one club, or every club when p_club_id is null), then
-- sends overdue notices and the admins' own reminders that are due. Safe to run any time.
create or replace function private.run_platform_fee_billing(p_club_id uuid default null)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_today date := private.platform_fee_today();
  v_this_week date := private.platform_fee_week_start(now());
  v_starts date;
  v_made integer := 0;
  r record;
begin
  select s.billing_starts_on into v_starts from public.platform_fee_settings s where s.id;
  v_starts := coalesce(v_starts, v_this_week);

  for r in
    insert into public.platform_fee_bills (club_id, week_start, amount, booking_count)
    select pc.club_id, private.platform_fee_week_start(pc.created_at),
           sum(pc.commission_amount), count(*)::int
    from public.platform_commissions pc
    join public.transactions t on t.id = pc.transaction_id and t.type = 'booking'
    where (p_club_id is null or pc.club_id = p_club_id)
      and pc.commission_amount > 0
      and private.platform_fee_week_start(pc.created_at) >= v_starts
      and private.platform_fee_week_start(pc.created_at) < v_this_week
    group by pc.club_id, private.platform_fee_week_start(pc.created_at)
    on conflict (club_id, week_start) do nothing
    returning id, club_id, week_start, due_on, amount
  loop
    v_made := v_made + 1;
    perform private.notify_club_fee_admins(
      r.club_id, r.id, 'bill_ready', 'Your weekly platform fee is ready',
      'Platform fee for ' || private.platform_fee_week_label(r.week_start) || ': '
        || private.platform_fee_money(r.amount) || ', due Saturday ' || to_char(r.due_on, 'FMMon FMDD')
        || '. Open Platform fee in your admin menu to pay it.'
    );
  end loop;

  -- Overdue: once per bill, the day after its Saturday due date.
  for r in
    update public.platform_fee_bills b
    set overdue_notified_at = now(), updated_at = clock_timestamp()
    where (p_club_id is null or b.club_id = p_club_id)
      and b.status = 'unpaid' and not b.is_closed and b.due_on < v_today and b.overdue_notified_at is null
    returning b.id, b.club_id, b.week_start, b.amount
  loop
    perform private.notify_club_fee_admins(
      r.club_id, r.id, 'overdue', 'Oops! Your platform fee is overdue',
      'The platform fee for ' || private.platform_fee_week_label(r.week_start) || ' ('
        || private.platform_fee_money(r.amount) || ') was due on Saturday. Please pay it as soon as you can, '
        || 'or tell Brinely if there is a delay.'
    );
  end loop;

  -- The admins' own reminder, once a week at the day and hour they chose, while a bill is unpaid.
  for r in
    update public.platform_fee_reminders m
    set last_sent_week = v_this_week
    where (p_club_id is null or m.club_id = p_club_id)
      and m.last_sent_week is distinct from v_this_week
      and (v_this_week + (m.weekday - 1) + make_interval(hours => m.hour))
          <= (now() at time zone 'Asia/Manila')
      and exists (
        select 1 from public.platform_fee_bills b
        where b.club_id = m.club_id and b.status = 'unpaid' and not b.is_closed
      )
    returning m.club_id, m.note
  loop
    perform private.notify_club_fee_admins(
      r.club_id, null, 'reminder', 'Reminder: pay your platform fee',
      coalesce(nullif(r.note, '') || ' · ', '') || 'You have an unpaid platform fee bill. It is due on Saturday.'
    );
  end loop;

  return v_made;
end;
$$;

create or replace function private.require_club_fee_admin()
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
begin
  if v_club is null or private.current_club_role(v_club) is distinct from 'admin' then
    raise exception 'Only this club''s admins can see or pay its platform fee' using errcode = '42501';
  end if;
  return v_club;
end;
$$;

create or replace function private.platform_fee_reason(p_reason text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_reason, ''));
begin
  if char_length(v) < 3 or char_length(v) > 300 then
    raise exception 'Give a reason of 3 to 300 characters' using errcode = '22023';
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Club admin functions
-- ---------------------------------------------------------------------------

-- Where to pay. Any club admin (of the active club) or the superadmin may read it.
create or replace function public.get_platform_fee_pay_to()
returns table (pay_to_method text, pay_to_name text, pay_to_account text, qr_image_url text, instructions text, updated_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_platform_superadmin() then
    perform private.require_club_fee_admin();
  end if;
  return query
  select s.pay_to_method, s.pay_to_name, s.pay_to_account, s.qr_image_url, s.instructions, s.updated_at
  from public.platform_fee_settings s where s.id;
end;
$$;

-- The active club's bills, newest week first, with the latest payment on each. Makes any
-- missing bills for finished weeks first.
create or replace function public.admin_platform_fee_bills()
returns table (
  id uuid, week_start date, week_end date, due_on date, amount numeric, booking_count integer,
  status text, is_closed boolean, closed_at timestamptz, close_reason text, is_overdue boolean,
  payment_id uuid, payment_status text, payment_reference text, payment_submitted_at timestamptz,
  payment_decision_reason text
)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_club uuid := private.require_club_fee_admin();
begin
  perform private.run_platform_fee_billing(v_club);
  return query
  select b.id, b.week_start, b.week_end, b.due_on, b.amount, b.booking_count, b.status, b.is_closed,
         b.closed_at, b.close_reason,
         (b.status = 'unpaid' and not b.is_closed and b.due_on < private.platform_fee_today()),
         p.id, p.status, p.reference, p.submitted_at, p.decision_reason
  from public.platform_fee_bills b
  left join lateral (
    select x.* from public.platform_fee_payments x where x.bill_id = b.id
    order by x.submitted_at desc limit 1
  ) p on true
  where b.club_id = v_club
  order by b.week_start desc;
end;
$$;

-- This week so far (not billed until the week ends).
create or replace function public.admin_platform_fee_current_week()
returns table (week_start date, week_end date, due_on date, amount numeric, booking_count integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_fee_admin();
  v_week date := private.platform_fee_week_start(now());
begin
  return query
  select v_week, v_week + 6, v_week + 12,
         coalesce(sum(pc.commission_amount), 0)::numeric, count(pc.id)::int
  from public.platform_commissions pc
  join public.transactions t on t.id = pc.transaction_id and t.type = 'booking'
  where pc.club_id = v_club and pc.commission_amount > 0
    and private.platform_fee_week_start(pc.created_at) = v_week;
end;
$$;

-- The club admin sends the reference number of the payment they made to Brinely.
create or replace function public.admin_submit_platform_fee_payment(p_bill_id uuid, p_reference text, p_note text default null)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_fee_admin();
  v_bill public.platform_fee_bills;
  v_ref text := btrim(coalesce(p_reference, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
begin
  select * into v_bill from public.platform_fee_bills b where b.id = p_bill_id and b.club_id = v_club for update;
  if not found then
    raise exception 'Bill not found' using errcode = 'P0002';
  end if;
  if v_bill.is_closed then
    raise exception 'This week is closed. Nothing more can be paid on it.' using errcode = '22023';
  end if;
  if v_bill.status <> 'unpaid' then
    raise exception 'A payment for this week is already waiting for Brinely to check it.' using errcode = '22023';
  end if;
  if v_ref !~ '^[A-Za-z0-9][A-Za-z0-9 -]{2,58}[A-Za-z0-9]$' then
    raise exception 'Enter the payment reference number (4 to 60 letters or numbers)' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    raise exception 'Keep the note to 300 characters' using errcode = '22023';
  end if;
  insert into public.platform_fee_payments (bill_id, club_id, amount, reference, note, submitted_by)
  values (v_bill.id, v_club, v_bill.amount, v_ref, v_note, auth.uid())
  returning id into v_id;
  update public.platform_fee_bills set status = 'payment_sent', updated_at = clock_timestamp() where id = v_bill.id;
  return v_id;
end;
$$;

-- The club admins' reminder day, hour and note. A null weekday turns the reminder off.
create or replace function public.admin_set_platform_fee_reminder(p_weekday integer, p_hour integer, p_note text default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_fee_admin();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_weekday is null then
    delete from public.platform_fee_reminders where club_id = v_club;
    return;
  end if;
  if p_weekday < 1 or p_weekday > 6 then
    raise exception 'Pick a day from Monday to Saturday (bills are due on Saturday)' using errcode = '22023';
  end if;
  if p_hour is null or p_hour < 0 or p_hour > 23 then
    raise exception 'Pick an hour from 0 to 23' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'Keep the note to 200 characters' using errcode = '22023';
  end if;
  insert into public.platform_fee_reminders (club_id, weekday, hour, note, updated_by, updated_at)
  values (v_club, p_weekday, p_hour, v_note, auth.uid(), now())
  on conflict (club_id) do update
    set weekday = excluded.weekday, hour = excluded.hour, note = excluded.note,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end;
$$;

-- ---------------------------------------------------------------------------
-- Superadmin functions (audited)
-- ---------------------------------------------------------------------------

create or replace function public.platform_set_fee_pay_to(
  p_method text, p_name text, p_account text, p_qr_image_url text, p_instructions text
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_qr text := nullif(btrim(coalesce(p_qr_image_url, '')), '');
begin
  perform private.require_platform_superadmin();
  if v_qr is not null and v_qr !~ '^https://' then
    raise exception 'The QR picture must be an https:// link' using errcode = '22023';
  end if;
  update public.platform_fee_settings
  set pay_to_method = nullif(btrim(coalesce(p_method, '')), ''),
      pay_to_name = nullif(btrim(coalesce(p_name, '')), ''),
      pay_to_account = nullif(btrim(coalesce(p_account, '')), ''),
      qr_image_url = v_qr,
      instructions = nullif(btrim(coalesce(p_instructions, '')), ''),
      updated_at = now(), updated_by = auth.uid()
  where id;
  perform private.platform_audit('platform_fee.pay_to', null, jsonb_build_object(
    'method', nullif(btrim(coalesce(p_method, '')), ''), 'has_qr', v_qr is not null
  ));
end;
$$;

-- Every club's bills (optionally one status), newest first. Makes missing bills first.
create or replace function public.platform_fee_bills(p_status text default null)
returns table (
  id uuid, club_id uuid, club_name text, week_start date, week_end date, due_on date, amount numeric,
  booking_count integer, status text, is_closed boolean, closed_at timestamptz, close_reason text,
  is_overdue boolean, payment_id uuid, payment_status text, payment_reference text, payment_note text,
  payment_submitted_at timestamptz, payment_decision_reason text
)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_platform_superadmin();
  if p_status is not null and p_status not in ('unpaid', 'payment_sent', 'paid', 'waived') then
    raise exception 'Unknown bill status' using errcode = '22023';
  end if;
  perform private.run_platform_fee_billing(null);
  return query
  select b.id, b.club_id, c.name, b.week_start, b.week_end, b.due_on, b.amount, b.booking_count, b.status,
         b.is_closed, b.closed_at, b.close_reason,
         (b.status = 'unpaid' and not b.is_closed and b.due_on < private.platform_fee_today()),
         p.id, p.status, p.reference, p.note, p.submitted_at, p.decision_reason
  from public.platform_fee_bills b
  join public.clubs c on c.id = b.club_id
  left join lateral (
    select x.* from public.platform_fee_payments x where x.bill_id = b.id
    order by x.submitted_at desc limit 1
  ) p on true
  where p_status is null or b.status = p_status
  order by (b.status = 'payment_sent') desc, b.week_start desc, c.name
  limit 500;
end;
$$;

-- Approve (the bill becomes Paid and its week Closed) or reject (with a reason) a sent payment.
create or replace function public.platform_decide_fee_payment(p_payment_id uuid, p_approve boolean, p_reason text default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_pay public.platform_fee_payments;
  v_bill public.platform_fee_bills;
  v_reason text;
begin
  perform private.require_platform_superadmin();
  if p_approve is null then
    raise exception 'Choose approve or reject' using errcode = '22023';
  end if;
  select * into v_pay from public.platform_fee_payments x where x.id = p_payment_id for update;
  if not found then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  select * into v_bill from public.platform_fee_bills b where b.id = v_pay.bill_id for update;
  if v_pay.status <> 'pending' or v_bill.is_closed then
    raise exception 'This payment was already decided' using errcode = '22023';
  end if;

  if p_approve then
    v_reason := nullif(btrim(coalesce(p_reason, '')), '');
    update public.platform_fee_payments
    set status = 'approved', decided_by = auth.uid(), decided_at = clock_timestamp(), decision_reason = v_reason
    where id = v_pay.id;
    update public.platform_fee_bills
    set status = 'paid', is_closed = true, closed_at = clock_timestamp(), closed_by = auth.uid(),
        close_reason = 'Paid', updated_at = clock_timestamp()
    where id = v_bill.id;
    perform private.platform_audit('platform_fee.payment_approved', v_bill.club_id, jsonb_build_object(
      'bill_id', v_bill.id, 'payment_id', v_pay.id, 'week_start', v_bill.week_start, 'amount', v_pay.amount
    ));
    perform private.notify_club_fee_admins(
      v_bill.club_id, v_bill.id, 'payment_approved', 'Platform fee paid',
      'Brinely confirmed your payment of ' || private.platform_fee_money(v_pay.amount) || ' for '
        || private.platform_fee_week_label(v_bill.week_start) || '. Thank you!'
    );
  else
    v_reason := private.platform_fee_reason(p_reason);
    update public.platform_fee_payments
    set status = 'rejected', decided_by = auth.uid(), decided_at = clock_timestamp(), decision_reason = v_reason
    where id = v_pay.id;
    update public.platform_fee_bills set status = 'unpaid', updated_at = clock_timestamp() where id = v_bill.id;
    perform private.platform_audit('platform_fee.payment_rejected', v_bill.club_id, jsonb_build_object(
      'bill_id', v_bill.id, 'payment_id', v_pay.id, 'week_start', v_bill.week_start, 'reason', v_reason
    ));
    perform private.notify_club_fee_admins(
      v_bill.club_id, v_bill.id, 'payment_rejected', 'Oops! Platform fee payment not approved',
      'Brinely could not confirm your payment for ' || private.platform_fee_week_label(v_bill.week_start)
        || ': ' || v_reason || '. Please check it and send the reference again.'
    );
  end if;
end;
$$;

-- Close an unpaid week with a reason: nothing more is owed on it (status 'waived').
create or replace function public.platform_close_fee_week(p_bill_id uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_bill public.platform_fee_bills;
  v_reason text;
begin
  perform private.require_platform_superadmin();
  v_reason := private.platform_fee_reason(p_reason);
  select * into v_bill from public.platform_fee_bills b where b.id = p_bill_id for update;
  if not found then
    raise exception 'Bill not found' using errcode = 'P0002';
  end if;
  if v_bill.is_closed then
    raise exception 'This week is already closed' using errcode = '22023';
  end if;
  update public.platform_fee_payments
  set status = 'voided', decided_by = auth.uid(), decided_at = clock_timestamp(), decision_reason = v_reason
  where bill_id = v_bill.id and status = 'pending';
  update public.platform_fee_bills
  set status = 'waived', is_closed = true, closed_at = clock_timestamp(), closed_by = auth.uid(),
      close_reason = v_reason, updated_at = clock_timestamp()
  where id = v_bill.id;
  perform private.platform_audit('platform_fee.week_closed', v_bill.club_id, jsonb_build_object(
    'bill_id', v_bill.id, 'week_start', v_bill.week_start, 'amount', v_bill.amount, 'from', v_bill.status, 'reason', v_reason
  ));
end;
$$;

-- Reopen a closed week with a reason: it is Unpaid again and any approved payment is voided.
create or replace function public.platform_reopen_fee_week(p_bill_id uuid, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_bill public.platform_fee_bills;
  v_reason text;
begin
  perform private.require_platform_superadmin();
  v_reason := private.platform_fee_reason(p_reason);
  select * into v_bill from public.platform_fee_bills b where b.id = p_bill_id for update;
  if not found then
    raise exception 'Bill not found' using errcode = 'P0002';
  end if;
  if not v_bill.is_closed then
    raise exception 'This week is already open' using errcode = '22023';
  end if;
  update public.platform_fee_payments
  set status = 'voided', decided_by = auth.uid(), decided_at = clock_timestamp(),
      decision_reason = 'Week reopened: ' || v_reason
  where bill_id = v_bill.id and status = 'approved';
  update public.platform_fee_bills
  set status = 'unpaid', is_closed = false, closed_at = null, closed_by = null, close_reason = null,
      overdue_notified_at = null, updated_at = clock_timestamp()
  where id = v_bill.id;
  perform private.platform_audit('platform_fee.week_reopened', v_bill.club_id, jsonb_build_object(
    'bill_id', v_bill.id, 'week_start', v_bill.week_start, 'from', v_bill.status, 'reason', v_reason
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- Email queue (service role only: the send-platform-fee-emails function)
-- ---------------------------------------------------------------------------

-- Hands out up to p_limit unsent emails with their address. An email claimed in the last
-- 10 minutes is not handed out again, so two runs never send the same one.
create or replace function public.platform_fee_claim_emails(p_limit integer default 20)
returns table (id uuid, email text, full_name text, club_name text, kind text, subject text, body text)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  with picked as (
    select o.id from public.platform_fee_email_outbox o
    where o.sent_at is null and o.attempts < 5
      and (o.claimed_at is null or o.claimed_at < now() - interval '10 minutes')
    order by o.created_at
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  ), claimed as (
    update public.platform_fee_email_outbox o
    set claimed_at = now(), attempts = o.attempts + 1
    from picked where o.id = picked.id
    returning o.*
  )
  select c.id, u.email::text, p.full_name, cl.name, c.kind, c.subject, c.body
  from claimed c
  join auth.users u on u.id = c.user_id
  left join public.profiles p on p.id = c.user_id
  join public.clubs cl on cl.id = c.club_id;
end;
$$;

create or replace function public.platform_fee_mark_email(p_id uuid, p_sent boolean, p_error text default null)
returns void
language sql volatile security definer set search_path = ''
as $$
  update public.platform_fee_email_outbox
  set sent_at = case when p_sent then now() else null end,
      claimed_at = case when p_sent then claimed_at else null end,
      last_error = case when p_sent then null else left(coalesce(p_error, 'unknown error'), 300) end
  where id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- Owners and grants
-- ---------------------------------------------------------------------------

alter function private.platform_fee_week_start(timestamptz) owner to postgres;
alter function private.platform_fee_today() owner to postgres;
alter function private.platform_fee_money(numeric) owner to postgres;
alter function private.platform_fee_week_label(date) owner to postgres;
alter function private.notify_club_fee_admins(uuid, uuid, text, text, text) owner to postgres;
alter function private.run_platform_fee_billing(uuid) owner to postgres;
alter function private.require_club_fee_admin() owner to postgres;
alter function private.platform_fee_reason(text) owner to postgres;
alter function public.get_platform_fee_pay_to() owner to postgres;
alter function public.admin_platform_fee_bills() owner to postgres;
alter function public.admin_platform_fee_current_week() owner to postgres;
alter function public.admin_submit_platform_fee_payment(uuid, text, text) owner to postgres;
alter function public.admin_set_platform_fee_reminder(integer, integer, text) owner to postgres;
alter function public.platform_set_fee_pay_to(text, text, text, text, text) owner to postgres;
alter function public.platform_fee_bills(text) owner to postgres;
alter function public.platform_decide_fee_payment(uuid, boolean, text) owner to postgres;
alter function public.platform_close_fee_week(uuid, text) owner to postgres;
alter function public.platform_reopen_fee_week(uuid, text) owner to postgres;
alter function public.platform_fee_claim_emails(integer) owner to postgres;
alter function public.platform_fee_mark_email(uuid, boolean, text) owner to postgres;

revoke all on function private.platform_fee_week_start(timestamptz) from public, anon, authenticated;
revoke all on function private.platform_fee_today() from public, anon, authenticated;
revoke all on function private.platform_fee_money(numeric) from public, anon, authenticated;
revoke all on function private.platform_fee_week_label(date) from public, anon, authenticated;
revoke all on function private.notify_club_fee_admins(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function private.run_platform_fee_billing(uuid) from public, anon, authenticated;
revoke all on function private.require_club_fee_admin() from public, anon, authenticated;
revoke all on function private.platform_fee_reason(text) from public, anon, authenticated;

revoke all on function public.get_platform_fee_pay_to() from public, anon;
revoke all on function public.admin_platform_fee_bills() from public, anon;
revoke all on function public.admin_platform_fee_current_week() from public, anon;
revoke all on function public.admin_submit_platform_fee_payment(uuid, text, text) from public, anon;
revoke all on function public.admin_set_platform_fee_reminder(integer, integer, text) from public, anon;
revoke all on function public.platform_set_fee_pay_to(text, text, text, text, text) from public, anon;
revoke all on function public.platform_fee_bills(text) from public, anon;
revoke all on function public.platform_decide_fee_payment(uuid, boolean, text) from public, anon;
revoke all on function public.platform_close_fee_week(uuid, text) from public, anon;
revoke all on function public.platform_reopen_fee_week(uuid, text) from public, anon;
revoke all on function public.platform_fee_claim_emails(integer) from public, anon, authenticated;
revoke all on function public.platform_fee_mark_email(uuid, boolean, text) from public, anon, authenticated;

grant execute on function public.get_platform_fee_pay_to() to authenticated;
grant execute on function public.admin_platform_fee_bills() to authenticated;
grant execute on function public.admin_platform_fee_current_week() to authenticated;
grant execute on function public.admin_submit_platform_fee_payment(uuid, text, text) to authenticated;
grant execute on function public.admin_set_platform_fee_reminder(integer, integer, text) to authenticated;
grant execute on function public.platform_set_fee_pay_to(text, text, text, text, text) to authenticated;
grant execute on function public.platform_fee_bills(text) to authenticated;
grant execute on function public.platform_decide_fee_payment(uuid, boolean, text) to authenticated;
grant execute on function public.platform_close_fee_week(uuid, text) to authenticated;
grant execute on function public.platform_reopen_fee_week(uuid, text) to authenticated;
grant execute on function public.platform_fee_claim_emails(integer) to service_role;
grant execute on function public.platform_fee_mark_email(uuid, boolean, text) to service_role;

comment on function public.admin_platform_fee_bills() is
  'Club admins only: the active club''s weekly platform fee bills, newest first (makes missing bills for finished weeks).';
comment on function public.platform_decide_fee_payment(uuid, boolean, text) is
  'Platform superadmin only: approve (Paid, week Closed) or reject (with a reason) a club''s platform fee payment. Audited.';
comment on function public.platform_fee_claim_emails(integer) is
  'Service role only (send-platform-fee-emails): claims unsent platform fee emails with their address.';
