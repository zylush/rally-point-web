-- Sign-in and form protection: owner call-request limits per visitor (Notion: "Sign-in and form
-- protection on the live site").
--
-- Before: public.request_owner_call refused floods with 3 requests a day from the same phone or
-- email, and 30 requests an hour from everyone together. The shared 30-an-hour limit meant one
-- sender could use it up and block the form for every court owner for an hour.
--
-- Now:
--   * 3 a day from the same phone or email (unchanged).
--   * 5 an hour and 10 a day from the same visitor address (IP), read from the request headers
--     the API gateway sets (cf-connecting-ip, else the first x-forwarded-for entry, else
--     x-real-ip). Only a SHA-256 hash of the address is kept, in
--     private.form_rate_limit_events, and rows older than 2 days are deleted as requests arrive.
--     When no address is available (local SQL, a direct database connection) this check is skipped.
--   * 300 an hour from everyone, as a last-resort ceiling against a flood from many addresses.
--     One visitor can send at most 5 an hour, so one sender can no longer block the form.
--   * A new version of the function, public.request_owner_call_checked, also takes the hidden
--     honeypot field and how long the form was open. A filled honeypot gets a made-up id and
--     nothing is saved. A form sent less than 3 seconds after it opened is refused with a plain
--     message. These two checks run in the browser's own request; a script calling the API
--     directly can skip them, which is why the per-visitor limits above are the real guard.
--
-- The old 9-argument function keeps its signature, owner and grants, so older published builds
-- of the site keep working and get the new limits too.
-- Nothing here changes row security or table grants. A hosted apply needs its own approved release.

do $$
begin
  if to_regprocedure('public.request_owner_call(text, text, text, integer, text, text, date, text, text)') is null then
    raise exception 'Sign-in and form protection needs 20261116090000_owner_call_requests.sql first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Short-lived, hashed per-visitor counters for public forms
-- ---------------------------------------------------------------------------

create table private.form_rate_limit_events (
  id bigint generated always as identity primary key,
  form text not null constraint form_rate_limit_events_form_check check (form in ('owner_call')),
  subject_hash text not null constraint form_rate_limit_events_subject_check check (subject_hash ~ '^[0-9a-f]{64}$'),
  attempted_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index form_rate_limit_events_lookup_idx
  on private.form_rate_limit_events (form, subject_hash, attempted_at);
create index form_rate_limit_events_expiry_idx on private.form_rate_limit_events (attempted_at);

alter table private.form_rate_limit_events enable row level security;
revoke all on table private.form_rate_limit_events from public, anon, authenticated, service_role;
-- Say so with an explicit deny policy, like the owner call requests table (Supabase lint 0008).
create policy no_direct_api_access on private.form_rate_limit_events
  as restrictive for all to anon, authenticated using (false) with check (false);

comment on table private.form_rate_limit_events is
  'Short-lived hashed per-visitor counters for public forms (owner call requests). Keeps SHA-256 hashes only, never IP addresses.';

-- The visitor address as the API gateway reports it, or null.
create or replace function private.request_client_ip()
returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_headers jsonb;
  v_ip text;
begin
  begin
    v_headers := nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb;
  exception when others then
    return null;
  end;
  if v_headers is null or pg_catalog.jsonb_typeof(v_headers) <> 'object' then
    return null;
  end if;
  v_ip := coalesce(
    nullif(btrim(v_headers ->> 'cf-connecting-ip'), ''),
    nullif(btrim(pg_catalog.split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    nullif(btrim(v_headers ->> 'x-real-ip'), '')
  );
  if v_ip is null or pg_catalog.char_length(v_ip) > 64 then
    return null;
  end if;
  return pg_catalog.lower(v_ip);
end;
$$;

-- Records one attempt for a visitor and says whether it is within p_limit in p_window.
create or replace function private.form_rate_limit_hit(
  p_form text,
  p_subject_hash text,
  p_limit integer,
  p_window interval,
  p_at timestamptz default pg_catalog.clock_timestamp()
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_form || ':' || p_subject_hash, 1));

  delete from private.form_rate_limit_events
  where attempted_at <= p_at - interval '2 days';

  select count(*)::integer into v_count
  from private.form_rate_limit_events
  where form = p_form and subject_hash = p_subject_hash and attempted_at > p_at - p_window;

  if v_count >= p_limit then
    return false;
  end if;

  insert into private.form_rate_limit_events (form, subject_hash, attempted_at)
  values (p_form, p_subject_hash, p_at);
  return true;
end;
$$;

alter function private.request_client_ip() owner to postgres;
alter function private.form_rate_limit_hit(text, text, integer, interval, timestamptz) owner to postgres;
revoke all on function private.request_client_ip() from public, anon, authenticated, service_role;
revoke all on function private.form_rate_limit_hit(text, text, integer, interval, timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The request itself, shared by the old and the new function
-- ---------------------------------------------------------------------------

create or replace function private.owner_call_submit(
  p_full_name text,
  p_club_name text,
  p_city text,
  p_court_count integer,
  p_phone text,
  p_email text,
  p_preferred_date date,
  p_preferred_time text,
  p_message text,
  p_website text,
  p_elapsed_ms integer
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_name text := btrim(coalesce(p_full_name, ''));
  v_club text := btrim(coalesce(p_club_name, ''));
  v_city text := btrim(coalesce(p_city, ''));
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_digits text;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_ip text;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  -- Field checks, unchanged and in the same order, so people see the same messages.
  if char_length(v_name) < 2 or char_length(v_name) > 80 then
    raise exception 'Enter your name (2 to 80 characters)' using errcode = '22023';
  end if;
  if char_length(v_club) < 2 or char_length(v_club) > 120 then
    raise exception 'Enter your club or venue name (2 to 120 characters)' using errcode = '22023';
  end if;
  if char_length(v_city) < 2 or char_length(v_city) > 80 then
    raise exception 'Enter the city (2 to 80 characters)' using errcode = '22023';
  end if;
  if p_court_count is null or p_court_count < 1 or p_court_count > 50 then
    raise exception 'Enter how many courts you have (1 to 50)' using errcode = '22023';
  end if;
  if v_phone is null and v_email is null then
    raise exception 'Give a mobile number or an email so we can reach you' using errcode = '22023';
  end if;
  if v_phone is not null and v_phone !~ '^\+?[0-9 ()-]{7,24}$' then
    raise exception 'Enter a mobile number like 0917 123 4567' using errcode = '22023';
  end if;
  if v_email is not null and (char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'Enter an email like name@example.com' using errcode = '22023';
  end if;
  if p_preferred_date is null or p_preferred_date < v_today or p_preferred_date > v_today + 60 then
    raise exception 'Choose a day from today to 60 days ahead' using errcode = '22023';
  end if;
  if p_preferred_time is null or p_preferred_time not in ('morning', 'afternoon', 'evening') then
    raise exception 'Choose morning, afternoon or evening' using errcode = '22023';
  end if;
  if v_message is not null and char_length(v_message) > 1000 then
    raise exception 'Keep the message under 1,000 characters' using errcode = '22023';
  end if;

  -- Hidden field that people never see. A bot that filled it gets a made-up id and nothing is saved.
  if nullif(btrim(coalesce(p_website, '')), '') is not null then
    return extensions.gen_random_uuid();
  end if;

  -- A form sent almost as soon as it opened was not filled in by a person.
  if p_elapsed_ms is not null and p_elapsed_ms < 3000 then
    raise exception 'That was sent very quickly. Please check your details and send it again.' using errcode = '22023';
  end if;

  -- One request at a time, so the flood checks below count correctly.
  perform pg_advisory_xact_lock(hashtext('public.owner_call_requests'));

  v_digits := nullif(regexp_replace(coalesce(v_phone, ''), '\D', '', 'g'), '');
  if (
    select count(*) from public.owner_call_requests r
    where r.created_at > now() - interval '1 day'
      and ((v_digits is not null and regexp_replace(coalesce(r.phone, ''), '\D', '', 'g') = v_digits)
        or (v_email is not null and r.email = v_email))
  ) >= 3 then
    raise exception 'You already asked us to call. We will contact you soon.' using errcode = '54000';
  end if;

  -- Per visitor: 5 an hour and 10 a day. Every attempt that reaches this point counts,
  -- including refused ones, so retrying with new phone numbers does not help.
  v_ip := private.request_client_ip();
  if v_ip is not null then
    if not private.form_rate_limit_hit('owner_call', private.auth_rate_limit_hash('owner-call-ip-hour', v_ip), 5, interval '1 hour', v_now)
       or not private.form_rate_limit_hit('owner_call', private.auth_rate_limit_hash('owner-call-ip-day', v_ip), 10, interval '1 day', v_now) then
      raise exception 'Too many requests were sent from your connection. Please try again later, or message us instead.' using errcode = '54000';
    end if;
  end if;

  -- Last-resort ceiling for everyone together.
  if (select count(*) from public.owner_call_requests r where r.created_at > now() - interval '1 hour') >= 300 then
    raise exception 'We are getting many requests right now. Please try again in an hour.' using errcode = '54000';
  end if;

  insert into public.owner_call_requests (
    full_name, club_name, city, court_count, phone, email, preferred_date, preferred_time, message
  )
  values (v_name, v_club, v_city, p_court_count, v_phone, v_email, p_preferred_date, p_preferred_time, v_message)
  returning id into v_id;
  return v_id;
end;
$$;

alter function private.owner_call_submit(text, text, text, integer, text, text, date, text, text, text, integer) owner to postgres;
revoke all on function private.owner_call_submit(text, text, text, integer, text, text, date, text, text, text, integer)
  from public, anon, authenticated, service_role;

-- The old signature, now with the new limits.
create or replace function public.request_owner_call(
  p_full_name text,
  p_club_name text,
  p_city text,
  p_court_count integer,
  p_phone text,
  p_email text,
  p_preferred_date date,
  p_preferred_time text,
  p_message text
)
returns uuid
language sql volatile security definer set search_path = ''
as $$
  select private.owner_call_submit(
    p_full_name, p_club_name, p_city, p_court_count, p_phone, p_email, p_preferred_date, p_preferred_time, p_message,
    null, null);
$$;

-- The new version the current site calls, with the honeypot and time-on-form checks.
create or replace function public.request_owner_call_checked(
  p_full_name text,
  p_club_name text,
  p_city text,
  p_court_count integer,
  p_phone text,
  p_email text,
  p_preferred_date date,
  p_preferred_time text,
  p_message text,
  p_website text,
  p_elapsed_ms integer
)
returns uuid
language sql volatile security definer set search_path = ''
as $$
  select private.owner_call_submit(
    p_full_name, p_club_name, p_city, p_court_count, p_phone, p_email, p_preferred_date, p_preferred_time, p_message,
    p_website, p_elapsed_ms);
$$;

alter function public.request_owner_call(text, text, text, integer, text, text, date, text, text) owner to postgres;
alter function public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer) owner to postgres;

revoke all on function public.request_owner_call(text, text, text, integer, text, text, date, text, text) from public;
grant execute on function public.request_owner_call(text, text, text, integer, text, text, date, text, text) to anon, authenticated;

revoke all on function public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer) from public;
grant execute on function public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer) to anon, authenticated;

comment on function public.request_owner_call_checked(text, text, text, integer, text, text, date, text, text, text, integer) is
  'Owner call request with bot checks: a filled honeypot is silently dropped, a form sent in under 3 seconds is refused. Same limits as request_owner_call.';
