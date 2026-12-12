-- Clubs upload their own logo.
--
-- Card "Clubs upload their own logo" (approved by Paolo on 2026-12-07: staging first, production only
-- after it passes there). A club admin adds one square logo; clubs without one keep the initials badge.
--
-- Files live in the new public Storage bucket "club-logos", at most 1 MB each (PNG, JPEG or WebP):
--   <club id>/<random id>.<webp|jpg|png>
-- Storage requests do not carry the x-club-id header, so the Storage policies read the club from the
-- file's folder. Only an admin of THAT club, or a platform superadmin, may add or delete files in it.
-- No policy allows an overwrite: a logo is replaced by adding a new file, recording it, and deleting
-- the old file (the app does the delete, as SQL cannot delete Storage files).
--
-- public.club_logos records which file is each club's logo. Nobody reads or writes it directly: club
-- admins use admin_get_club_logo / admin_set_club_logo (their active club), the platform superadmin
-- uses platform_set_club_logo (any club, audited), and everyone sees logos through list_club_logos.
-- The browser crops the picture square before upload; the database only enforces who, where and size.
--
-- A new table and bucket outside the reservation-write pause; no booking table or function changes.
-- A hosted apply needs its own approved release.

do $$
begin
  if to_regprocedure('private.current_club_id()') is null
     or to_regprocedure('private.current_club_role(uuid)') is null
     or to_regprocedure('private.is_platform_superadmin()') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null then
    raise exception 'Club logos need the club context and platform control migrations first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Logo records
-- ---------------------------------------------------------------------------

create table public.club_logos (
  club_id uuid primary key references public.clubs (id) on delete cascade,
  path text not null unique check (char_length(path) <= 120),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create index club_logos_updated_by on public.club_logos (updated_by);

alter table public.club_logos enable row level security;
revoke all on table public.club_logos from public, anon, authenticated;
-- Say so with an explicit deny policy, like the other closed tables (Supabase lint 0008).
create policy no_direct_api_access on public.club_logos
  as restrictive for all to anon, authenticated using (false) with check (false);

-- ---------------------------------------------------------------------------
-- Which club a Storage path belongs to
-- ---------------------------------------------------------------------------

-- The club of a well-formed logo path ("<club id>/<random id>.<webp|jpg|png>"), else NULL.
create or replace function private.club_logo_club(p_name text)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select c.id
  from (
    select regexp_match(
      coalesce(p_name, ''),
      '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg|png)$'
    ) as part
  ) m
  join public.clubs c on c.id = m.part[1]::uuid;
$$;

-- True only for an admin of the club the path belongs to, or a platform superadmin.
create or replace function private.can_manage_club_logo(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select private.current_club_role(t.club) = 'admin' or private.is_platform_superadmin()
     from (select private.club_logo_club(p_name) as club) t
     where t.club is not null),
    false
  );
$$;

-- ---------------------------------------------------------------------------
-- Storage bucket and policies
-- ---------------------------------------------------------------------------

-- Public: anyone can view a logo by its link. Nobody can list the bucket. 1 MB, PNG, JPEG or WebP.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('club-logos', 'club-logos', true, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- No UPDATE policy: a stored logo is never overwritten, only added or removed.
create policy club_logos_admin_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'club-logos' and private.can_manage_club_logo(name));
create policy club_logos_admin_select on storage.objects
  for select to authenticated
  using (bucket_id = 'club-logos' and private.can_manage_club_logo(name));
create policy club_logos_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'club-logos' and private.can_manage_club_logo(name));

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Records `p_path` as the club's logo (NULL clears it) and returns the replaced file's path, if any,
-- so the app can delete it. Shared by the admin and platform functions.
create or replace function private.set_club_logo(p_club_id uuid, p_path text)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_old text;
begin
  if p_path is not null then
    if private.club_logo_club(p_path) is distinct from p_club_id then
      raise exception 'This logo is not in this club''s folder' using errcode = '22023';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'club-logos' and o.name = p_path) then
      raise exception 'Upload the logo first' using errcode = 'P0002';
    end if;
  end if;

  -- One change at a time per club, so the old path returned is always the one replaced.
  perform pg_advisory_xact_lock(hashtextextended('club_logos:' || p_club_id::text, 0));
  select l.path into v_old from public.club_logos l where l.club_id = p_club_id;
  if p_path is null then
    delete from public.club_logos l where l.club_id = p_club_id;
  else
    insert into public.club_logos (club_id, path) values (p_club_id, p_path)
    on conflict (club_id) do update
      set path = excluded.path, updated_by = auth.uid(), updated_at = now();
  end if;
  return case when v_old is distinct from p_path then v_old end;
end;
$$;

-- The active club's logo file path, or NULL. Club admins only.
create or replace function public.admin_get_club_logo()
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
begin
  if v_club is null or private.current_club_role(v_club) is distinct from 'admin' then
    raise exception 'admin access required' using errcode = '42501';
  end if;
  return (select l.path from public.club_logos l where l.club_id = v_club);
end;
$$;

-- Sets (or with a NULL path, clears) the active club's logo. Returns the replaced file's path, if any.
create or replace function public.admin_set_club_logo(p_path text)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_club uuid := private.current_club_id();
begin
  if v_club is null or private.current_club_role(v_club) is distinct from 'admin' then
    raise exception 'admin access required' using errcode = '42501';
  end if;
  return private.set_club_logo(v_club, p_path);
end;
$$;

-- The platform superadmin sets or clears any club's logo (audited). Returns the replaced file's path.
create or replace function public.platform_set_club_logo(p_club_id uuid, p_path text)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_old text;
begin
  perform private.require_platform_superadmin();
  if not exists (select 1 from public.clubs c where c.id = p_club_id) then
    raise exception 'Club not found' using errcode = 'P0002';
  end if;
  v_old := private.set_club_logo(p_club_id, p_path);
  perform private.platform_audit('club.logo_set', p_club_id, jsonb_build_object('cleared', p_path is null));
  return v_old;
end;
$$;

-- Every active club's logo file path, by club slug. Open to visitors, like list_public_club_covers.
create or replace function public.list_club_logos()
returns table (slug text, logo_path text)
language sql stable security definer set search_path = ''
as $$
  select c.slug, l.path
  from public.club_logos l
  join public.clubs c on c.id = l.club_id
  where c.is_active;
$$;

-- ---------------------------------------------------------------------------
-- Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.club_logo_club(text) owner to postgres;
alter function private.can_manage_club_logo(text) owner to postgres;
alter function private.set_club_logo(uuid, text) owner to postgres;
alter function public.admin_get_club_logo() owner to postgres;
alter function public.admin_set_club_logo(text) owner to postgres;
alter function public.platform_set_club_logo(uuid, text) owner to postgres;
alter function public.list_club_logos() owner to postgres;

revoke all on function private.club_logo_club(text) from public, anon, authenticated;
revoke all on function private.set_club_logo(uuid, text) from public, anon, authenticated;
revoke all on function private.can_manage_club_logo(text) from public, anon;
-- Storage policies run as the caller, so signed-in users need to call the check.
grant execute on function private.can_manage_club_logo(text) to authenticated;

revoke all on function public.admin_get_club_logo() from public, anon;
revoke all on function public.admin_set_club_logo(text) from public, anon;
revoke all on function public.platform_set_club_logo(uuid, text) from public, anon;
grant execute on function public.admin_get_club_logo() to authenticated;
grant execute on function public.admin_set_club_logo(text) to authenticated;
grant execute on function public.platform_set_club_logo(uuid, text) to authenticated;

revoke all on function public.list_club_logos() from public;
grant execute on function public.list_club_logos() to anon, authenticated;

comment on table public.club_logos is
  'One logo file per club (Storage bucket club-logos). Written only by admin_set_club_logo and platform_set_club_logo.';
