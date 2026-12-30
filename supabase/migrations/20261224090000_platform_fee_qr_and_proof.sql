-- Platform fee: the QR clubs scan to pay, a screenshot with a payment, and one live payment per
-- reference number.
--
-- Pictures are bytea in closed tables, not Storage files, so a database backup is complete by
-- itself. Only the checked functions below reach them.

do $$
begin
  if to_regclass('public.platform_fee_settings') is null
     or to_regclass('public.platform_fee_payments') is null
     or to_regprocedure('private.require_club_fee_admin()') is null
     or to_regprocedure('private.require_platform_superadmin()') is null
     or to_regprocedure('private.is_platform_superadmin()') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null
     or to_regprocedure('public.admin_submit_platform_fee_payment(uuid, text, text)') is null
     or to_regprocedure('public.platform_set_fee_pay_to(text, text, text, text, text)') is null then
    raise exception 'Apply the platform fee weekly bills migration first.';
  end if;

  if exists (
    select 1 from public.platform_fee_payments p
    where p.status in ('pending', 'approved')
    group by upper(replace(replace(p.reference, ' ', ''), '-', ''))
    having count(*) > 1
  ) then
    raise exception 'Some platform fee payments waiting or approved share one reference number. Reject one, or reopen its week, then apply this migration again.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.platform_fee_qr_versions (
  id uuid primary key default extensions.gen_random_uuid(),
  image bytea not null check (octet_length(image) between 1 and 1048576),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  sha256 text not null generated always as (encode(pg_catalog.sha256(image), 'hex')) stored,
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid references auth.users (id) on delete set null,
  retired_at timestamptz,
  retired_by uuid references auth.users (id) on delete set null
);
create unique index platform_fee_qr_versions_one_current on public.platform_fee_qr_versions ((true)) where retired_at is null;
create index platform_fee_qr_versions_created_by_idx on public.platform_fee_qr_versions (created_by);
create index platform_fee_qr_versions_retired_by_idx on public.platform_fee_qr_versions (retired_by);

create table public.platform_fee_payment_proofs (
  payment_id uuid primary key references public.platform_fee_payments (id) on delete cascade,
  image bytea not null check (octet_length(image) between 1 and 512000),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  sha256 text not null generated always as (encode(pg_catalog.sha256(image), 'hex')) stored,
  created_at timestamptz not null default clock_timestamp()
);

create unique index platform_fee_payments_live_reference
  on public.platform_fee_payments (upper(replace(replace(reference, ' ', ''), '-', '')))
  where status in ('pending', 'approved');

alter table public.platform_fee_qr_versions enable row level security;
alter table public.platform_fee_payment_proofs enable row level security;
revoke all on table public.platform_fee_qr_versions, public.platform_fee_payment_proofs
  from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.platform_fee_qr_versions
  as restrictive for all to anon, authenticated using (false) with check (false);
create policy no_direct_api_access on public.platform_fee_payment_proofs
  as restrictive for all to anon, authenticated using (false) with check (false);

create or replace function private.keep_platform_fee_qr_version()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  raise exception 'Platform fee QR versions are kept as they were set' using errcode = '55000';
end;
$$;

create trigger platform_fee_qr_versions_kept
before delete or update of id, image, mime_type, created_at on public.platform_fee_qr_versions
for each row execute function private.keep_platform_fee_qr_version();

create or replace function private.keep_platform_fee_payment_proof()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Deleting a payment, or its bill, cascades here once the payment is gone; that must still work.
  if tg_op = 'DELETE' and not exists (
    select 1 from public.platform_fee_payments p where p.id = old.payment_id
  ) then
    return old;
  end if;
  raise exception 'A sent proof of payment cannot be changed or deleted' using errcode = '55000';
end;
$$;

create trigger platform_fee_payment_proofs_kept
before delete or update on public.platform_fee_payment_proofs
for each row execute function private.keep_platform_fee_payment_proof();

-- ---------------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------------

create or replace function private.platform_fee_picture_type(p_image bytea)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when substring(p_image from 1 for 8) = '\x89504e470d0a1a0a'::bytea then 'image/png'
    when substring(p_image from 1 for 3) = '\xffd8ff'::bytea then 'image/jpeg'
    when substring(p_image from 1 for 4) = '\x52494646'::bytea
     and substring(p_image from 9 for 4) = '\x57454250'::bytea then 'image/webp'
  end;
$$;

create or replace function private.platform_fee_picture(p_base64 text, p_max_bytes integer, p_name text, p_limit text)
returns bytea
language plpgsql immutable set search_path = ''
as $$
declare
  v_image bytea;
begin
  if octet_length(p_base64) > 4 * ((p_max_bytes + 2) / 3) then
    raise exception 'The % must be % or smaller', p_name, p_limit using errcode = '22023';
  end if;
  if p_base64 is null or octet_length(p_base64) % 4 <> 0 or p_base64 !~ '^[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'This % could not be read. Choose it again.', p_name using errcode = '22023';
  end if;
  begin
    v_image := decode(p_base64, 'base64');
  exception when invalid_parameter_value then
    raise exception 'This % could not be read. Choose it again.', p_name using errcode = '22023';
  end;
  if octet_length(v_image) > p_max_bytes then
    raise exception 'The % must be % or smaller', p_name, p_limit using errcode = '22023';
  end if;
  if private.platform_fee_picture_type(v_image) is null then
    raise exception 'The % must be a PNG, JPEG or WebP file', p_name using errcode = '22023';
  end if;
  return v_image;
end;
$$;

create or replace function private.platform_fee_picture_base64(p_image bytea)
returns text
language sql immutable set search_path = ''
as $$
  -- encode() breaks base64 into 76-character lines.
  select replace(encode(p_image, 'base64'), chr(10), '');
$$;

create or replace function private.submit_platform_fee_payment(p_bill_id uuid, p_reference text, p_note text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.require_club_fee_admin();
  v_bill public.platform_fee_bills;
  v_ref text := btrim(coalesce(p_reference, ''));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_constraint text;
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
  begin
    insert into public.platform_fee_payments (bill_id, club_id, amount, reference, note, submitted_by)
    values (v_bill.id, v_club, v_bill.amount, v_ref, v_note, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'platform_fee_payments_live_reference' then
      raise;
    end if;
    raise exception 'This reference number was already used for another payment. Check it and try again.' using errcode = '23505';
  end;
  update public.platform_fee_bills set status = 'payment_sent', updated_at = clock_timestamp() where id = v_bill.id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The QR
-- ---------------------------------------------------------------------------

create or replace function public.platform_fee_qr()
returns table (id uuid, mime_type text, image_base64 text, updated_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_platform_superadmin() then
    perform private.require_club_fee_admin();
  end if;
  return query
  select q.id, q.mime_type, private.platform_fee_picture_base64(q.image), q.created_at
  from public.platform_fee_qr_versions q
  where q.retired_at is null;
end;
$$;

create or replace function public.platform_set_fee_qr(p_image_base64 text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_image bytea;
  v_old_id uuid;
  v_old_sha256 text;
  v_new_id uuid;
  v_new_sha256 text;
  v_had_link boolean;
begin
  perform private.require_platform_superadmin();
  if p_image_base64 is not null then
    v_image := private.platform_fee_picture(p_image_base64, 1048576, 'QR picture', '1 MB');
    v_new_sha256 := encode(pg_catalog.sha256(v_image), 'hex');
  end if;

  -- Two uploads at once take turns on the one settings row.
  select s.qr_image_url is not null into v_had_link from public.platform_fee_settings s where s.id for update;
  select q.id, q.sha256 into v_old_id, v_old_sha256
  from public.platform_fee_qr_versions q where q.retired_at is null;
  if v_new_sha256 is not distinct from v_old_sha256 and not v_had_link then
    return v_old_id;
  end if;

  -- The older pasted link would otherwise show again once this QR is removed.
  if v_had_link then
    update public.platform_fee_settings
    set qr_image_url = null, updated_at = now(), updated_by = auth.uid()
    where id;
  end if;
  if v_new_sha256 is not distinct from v_old_sha256 then
    v_new_id := v_old_id;
  else
    update public.platform_fee_qr_versions q
    set retired_at = clock_timestamp(), retired_by = auth.uid()
    where q.id = v_old_id;
    if v_image is not null then
      insert into public.platform_fee_qr_versions (image, mime_type, created_by)
      values (v_image, private.platform_fee_picture_type(v_image), auth.uid())
      returning id into v_new_id;
    end if;
  end if;
  perform private.platform_audit('platform_fee.qr', null, jsonb_build_object(
    'old_sha256', v_old_sha256, 'new_sha256', v_new_sha256, 'link_cleared', v_had_link
  ));
  return v_new_id;
end;
$$;

create or replace function public.platform_set_fee_pay_to(
  p_method text, p_name text, p_account text, p_qr_image_url text, p_instructions text
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_qr text := nullif(btrim(coalesce(p_qr_image_url, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_account text := nullif(btrim(coalesce(p_account, '')), '');
  v_old_name text;
  v_old_account text;
begin
  perform private.require_platform_superadmin();
  select s.pay_to_name, s.pay_to_account into v_old_name, v_old_account
  from public.platform_fee_settings s where s.id for update;
  -- A tab opened before the first upload still sends the old link; it must not replace the uploaded QR.
  if exists (select 1 from public.platform_fee_qr_versions) then
    v_qr := null;
  end if;
  if v_qr is not null and v_qr !~ '^https://' then
    raise exception 'The QR picture must be an https:// link' using errcode = '22023';
  end if;
  update public.platform_fee_settings
  set pay_to_method = nullif(btrim(coalesce(p_method, '')), ''),
      pay_to_name = v_name,
      pay_to_account = v_account,
      qr_image_url = v_qr,
      instructions = nullif(btrim(coalesce(p_instructions, '')), ''),
      updated_at = now(), updated_by = auth.uid()
  where id;
  perform private.platform_audit('platform_fee.pay_to', null, jsonb_build_object(
    'method', nullif(btrim(coalesce(p_method, '')), ''),
    'has_qr', v_qr is not null or exists (select 1 from public.platform_fee_qr_versions q where q.retired_at is null),
    'old_name', v_old_name, 'new_name', v_name, 'old_account', v_old_account, 'new_account', v_account
  ));
end;
$$;

-- ---------------------------------------------------------------------------
-- Payments and their proof
-- ---------------------------------------------------------------------------

create or replace function public.admin_submit_platform_fee_payment(p_bill_id uuid, p_reference text, p_note text default null)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return private.submit_platform_fee_payment(p_bill_id, p_reference, p_note);
end;
$$;

create or replace function public.admin_submit_platform_fee_payment_with_proof(
  p_bill_id uuid, p_reference text, p_note text, p_proof_base64 text
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_image bytea;
  v_id uuid;
begin
  perform private.require_club_fee_admin();
  if p_proof_base64 is null then
    raise exception 'Attach the screenshot of your payment' using errcode = '22023';
  end if;
  v_image := private.platform_fee_picture(p_proof_base64, 512000, 'screenshot', '500 KB');
  v_id := private.submit_platform_fee_payment(p_bill_id, p_reference, p_note);
  insert into public.platform_fee_payment_proofs (payment_id, image, mime_type)
  values (v_id, v_image, private.platform_fee_picture_type(v_image));
  return v_id;
end;
$$;

create or replace function public.platform_fee_proof_ids()
returns table (payment_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  if not private.is_platform_superadmin() then
    v_club := private.require_club_fee_admin();
  end if;
  -- Newest first, because the API returns at most 1000 rows.
  return query
  select x.payment_id
  from public.platform_fee_payment_proofs x
  join public.platform_fee_payments p on p.id = x.payment_id
  where v_club is null or p.club_id = v_club
  order by p.submitted_at desc;
end;
$$;

create or replace function public.platform_fee_proof(p_payment_id uuid)
returns table (mime_type text, image_base64 text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid;
begin
  if not private.is_platform_superadmin() then
    v_club := private.require_club_fee_admin();
  end if;
  return query
  select x.mime_type, private.platform_fee_picture_base64(x.image)
  from public.platform_fee_payment_proofs x
  join public.platform_fee_payments p on p.id = x.payment_id
  where x.payment_id = p_payment_id and (v_club is null or p.club_id = v_club);
end;
$$;

-- ---------------------------------------------------------------------------
-- Owners and grants
-- ---------------------------------------------------------------------------

alter function private.keep_platform_fee_qr_version() owner to postgres;
alter function private.keep_platform_fee_payment_proof() owner to postgres;
alter function private.platform_fee_picture_type(bytea) owner to postgres;
alter function private.platform_fee_picture(text, integer, text, text) owner to postgres;
alter function private.platform_fee_picture_base64(bytea) owner to postgres;
alter function private.submit_platform_fee_payment(uuid, text, text) owner to postgres;
alter function public.platform_fee_qr() owner to postgres;
alter function public.platform_set_fee_qr(text) owner to postgres;
alter function public.platform_set_fee_pay_to(text, text, text, text, text) owner to postgres;
alter function public.admin_submit_platform_fee_payment(uuid, text, text) owner to postgres;
alter function public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text) owner to postgres;
alter function public.platform_fee_proof_ids() owner to postgres;
alter function public.platform_fee_proof(uuid) owner to postgres;

revoke all on function private.keep_platform_fee_qr_version() from public, anon, authenticated, service_role;
revoke all on function private.keep_platform_fee_payment_proof() from public, anon, authenticated, service_role;
revoke all on function private.platform_fee_picture_type(bytea) from public, anon, authenticated, service_role;
revoke all on function private.platform_fee_picture(text, integer, text, text) from public, anon, authenticated, service_role;
revoke all on function private.platform_fee_picture_base64(bytea) from public, anon, authenticated, service_role;
revoke all on function private.submit_platform_fee_payment(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.platform_fee_qr() from public, anon, service_role;
revoke all on function public.platform_set_fee_qr(text) from public, anon, service_role;
revoke all on function public.platform_set_fee_pay_to(text, text, text, text, text) from public, anon, service_role;
revoke all on function public.admin_submit_platform_fee_payment(uuid, text, text) from public, anon, service_role;
revoke all on function public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text) from public, anon, service_role;
revoke all on function public.platform_fee_proof_ids() from public, anon, service_role;
revoke all on function public.platform_fee_proof(uuid) from public, anon, service_role;

grant execute on function public.platform_fee_qr() to authenticated;
grant execute on function public.platform_set_fee_qr(text) to authenticated;
grant execute on function public.platform_set_fee_pay_to(text, text, text, text, text) to authenticated;
grant execute on function public.admin_submit_platform_fee_payment(uuid, text, text) to authenticated;
grant execute on function public.admin_submit_platform_fee_payment_with_proof(uuid, text, text, text) to authenticated;
grant execute on function public.platform_fee_proof_ids() to authenticated;
grant execute on function public.platform_fee_proof(uuid) to authenticated;

comment on table public.platform_fee_qr_versions is
  'Every QR picture clubs were shown for paying the platform fee. The row with no retired_at is the current one. Written only by platform_set_fee_qr.';
comment on table public.platform_fee_payment_proofs is
  'The screenshot sent with a platform fee payment. Never changed; read by that club''s admins and the superadmin through platform_fee_proof.';
