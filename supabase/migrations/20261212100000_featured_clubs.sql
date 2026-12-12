-- Featured clubs: the platform superadmin picks up to 6 clubs, in order, for Find a court and the home page.
--
-- Until now the one featured club was fixed in the app (Rally Point Gensan). It stays featured, in
-- first place, until the superadmin changes it.
--
-- public.featured_clubs keeps one row per featured club with its place, 1 to 6. Nobody reads or writes
-- it directly: everyone sees the active featured clubs through list_featured_clubs, and only the
-- platform superadmin changes them, through functions that check the platform role and write the audit
-- log. A suspended club is left out of the public list but keeps its place, so it comes back when it is
-- reactivated; the superadmin still sees it and can remove it.
--
-- Nothing in the reservation-write pause changes. A hosted apply needs its own approved release.

do $$
begin
  if to_regprocedure('private.require_platform_superadmin()') is null
     or to_regprocedure('private.platform_audit(text, uuid, jsonb)') is null then
    raise exception 'Featured clubs need the platform control migration first.';
  end if;
end;
$$;

-- The unique rule is checked at the end of each statement, so one update can swap or close up places.
create table public.featured_clubs (
  club_id uuid primary key references public.clubs (id) on delete cascade,
  place smallint not null check (place between 1 and 6),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint featured_clubs_place_key unique (place) deferrable initially immediate
);

create index featured_clubs_updated_by_idx on public.featured_clubs (updated_by);

alter table public.featured_clubs enable row level security;
revoke all on table public.featured_clubs from public, anon, authenticated, service_role;
create policy no_direct_api_access on public.featured_clubs
  as restrictive for all to anon, authenticated using (false) with check (false);

-- What players see today.
insert into public.featured_clubs (club_id, place)
select c.id, 1 from public.clubs c where c.slug = 'rally-point-gensan';

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- The active featured clubs by slug, in order. Open to visitors, like list_club_logos.
create or replace function public.list_featured_clubs()
returns table (slug text, place integer)
language sql stable security definer set search_path = ''
as $$
  select c.slug, f.place::integer
  from public.featured_clubs f
  join public.clubs c on c.id = f.club_id
  where c.is_active
  order by f.place;
$$;

-- Every featured club, suspended ones too, in order. Platform superadmin only.
create or replace function public.platform_list_featured_clubs()
returns table (club_id uuid, place integer)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform private.require_platform_superadmin();
  return query select f.club_id, f.place::integer from public.featured_clubs f order by f.place;
end;
$$;

-- Takes the list for this change, so two changes never overlap, and closes any gap (a removed or
-- deleted club leaves one), so places are always 1, 2, 3 and so on.
create or replace function private.tidy_featured_clubs()
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('featured_clubs', 0));
  update public.featured_clubs f
  set place = t.place
  from (select x.club_id, row_number() over (order by x.place) as place from public.featured_clubs x) t
  where t.club_id = f.club_id and t.place <> f.place;
end;
$$;

-- Features an active club in the last place, or removes one and closes the gap. Repeating a choice
-- changes nothing. Platform superadmin only, audited.
create or replace function public.platform_set_club_featured(p_club_id uuid, p_featured boolean)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_active boolean;
  v_place smallint;
  v_count integer;
begin
  perform private.require_platform_superadmin();
  if p_featured is null then
    raise exception 'Choose whether to feature the club' using errcode = '22023';
  end if;
  select c.is_active into v_active from public.clubs c where c.id = p_club_id;
  if not found then
    raise exception 'Club not found' using errcode = 'P0002';
  end if;

  perform private.tidy_featured_clubs();
  select f.place into v_place from public.featured_clubs f where f.club_id = p_club_id;

  if p_featured then
    if v_place is not null then
      return;
    end if;
    if not v_active then
      raise exception 'Only an active club can be featured' using errcode = '55000';
    end if;
    select count(*)::integer into v_count from public.featured_clubs;
    if v_count >= 6 then
      raise exception 'Up to 6 clubs can be featured. Remove one first.' using errcode = '22023';
    end if;
    insert into public.featured_clubs (club_id, place) values (p_club_id, v_count + 1);
    perform private.platform_audit('club.feature', p_club_id, jsonb_build_object('place', v_count + 1));
  else
    if v_place is null then
      return;
    end if;
    delete from public.featured_clubs f where f.club_id = p_club_id;
    perform private.tidy_featured_clubs();
    perform private.platform_audit('club.unfeature', p_club_id, jsonb_build_object('place', v_place));
  end if;
end;
$$;

-- Swaps a featured club with the one before it (up) or after it (down). At the end of the list it
-- stays where it is. Platform superadmin only, audited.
create or replace function public.platform_move_featured_club(p_club_id uuid, p_up boolean)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_place smallint;
  v_to smallint;
begin
  perform private.require_platform_superadmin();
  if p_up is null then
    raise exception 'Choose up or down' using errcode = '22023';
  end if;
  perform private.tidy_featured_clubs();
  select f.place into v_place from public.featured_clubs f where f.club_id = p_club_id;
  if v_place is null then
    raise exception 'This club is not featured' using errcode = 'P0002';
  end if;
  v_to := v_place + case when p_up then -1 else 1 end;
  if not exists (select 1 from public.featured_clubs f where f.place = v_to) then
    return;
  end if;
  update public.featured_clubs f
  set place = case when f.club_id = p_club_id then v_to else v_place end,
      updated_by = auth.uid(), updated_at = now()
  where f.place in (v_place, v_to);
  perform private.platform_audit('club.feature_move', p_club_id, jsonb_build_object('from', v_place, 'to', v_to));
end;
$$;

-- ---------------------------------------------------------------------------
-- Ownership and privileges
-- ---------------------------------------------------------------------------

alter function private.tidy_featured_clubs() owner to postgres;
alter function public.list_featured_clubs() owner to postgres;
alter function public.platform_list_featured_clubs() owner to postgres;
alter function public.platform_set_club_featured(uuid, boolean) owner to postgres;
alter function public.platform_move_featured_club(uuid, boolean) owner to postgres;

revoke all on function private.tidy_featured_clubs() from public, anon, authenticated, service_role;
revoke all on function public.list_featured_clubs() from public, service_role;
revoke all on function public.platform_list_featured_clubs() from public, anon, service_role;
revoke all on function public.platform_set_club_featured(uuid, boolean) from public, anon, service_role;
revoke all on function public.platform_move_featured_club(uuid, boolean) from public, anon, service_role;
grant execute on function public.list_featured_clubs() to anon, authenticated;
grant execute on function public.platform_list_featured_clubs() to authenticated;
grant execute on function public.platform_set_club_featured(uuid, boolean) to authenticated;
grant execute on function public.platform_move_featured_club(uuid, boolean) to authenticated;

comment on table public.featured_clubs is
  'Up to 6 clubs shown first to players, in order. Written only by the platform superadmin through platform_set_club_featured and platform_move_featured_club.';
