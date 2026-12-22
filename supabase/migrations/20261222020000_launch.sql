-- Feedback from players, and counts of visits (src/launch).
--
-- The browser calls two functions with the public key and never with a signed-in user's token, so
-- neither knows who is asking. Nobody reaches the tables from a browser, signed in or not: row level
-- security is on with no policies, and the grants are taken back. The owner reads them with the
-- service key (scripts/launch-stats.mjs) or in the dashboard.
--
-- No row here holds an address, an account, a device or anything else that says who sent it, but for
-- what somebody types in a message themselves.

-- ---------------------------------------------------------------------------------------------
-- A brake against floods: how many requests of a kind have been taken in an hour or a day, from
-- everyone together. It holds a number and nothing about who asked.
-- ---------------------------------------------------------------------------------------------

create table public.launch_brake (
  kind text not null check (kind in ('feedback-hour', 'feedback-day', 'visit-hour')),
  since timestamptz not null,
  taken integer not null,
  primary key (kind, since)
);

alter table public.launch_brake enable row level security;
revoke all on public.launch_brake from public, anon, authenticated;

-- Takes one of the `p_most` places of the hour or day that began at `p_since`; false when they have all gone.
create function public.launch_take(p_kind text, p_since timestamptz, p_most integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  got integer;
begin
  insert into public.launch_brake as b (kind, since, taken) values (p_kind, p_since, 1)
    on conflict (kind, since) do update set taken = b.taken + 1 where b.taken < p_most
    returning b.taken into got;
  -- The first of a new hour or day clears away the old ones.
  if got = 1 then
    delete from public.launch_brake b where b.since < now() - interval '2 days';
  end if;
  return got is not null;
end;
$$;

revoke all on function public.launch_take(text, timestamptz, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Feedback: one row a message, kept for up to 12 months.
-- ---------------------------------------------------------------------------------------------

create table public.feedback (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  -- Made up by the browser for this one message, so that trying again after a lost answer doesn't store it twice.
  send_key uuid not null unique,
  message text not null check (char_length(message) between 1 and 1000),
  -- How to reach whoever wrote it, only if they gave it.
  contact text check (char_length(contact) between 1 and 120),
  -- Where it was written ("home", "settle:next"), the build, the window ("390x664") and the browser's family.
  screen text not null check (screen ~ '^[a-z0-9:-]{1,60}$'),
  version text not null check (version ~ '^[a-z0-9 .-]{0,40}$'),
  viewport text not null check (viewport ~ '^[0-9]{1,5}x[0-9]{1,5}$'),
  browser text not null check (browser in ('Chrome', 'Safari', 'Firefox', 'Edge', 'Samsung Internet', 'Opera', 'Other'))
);

create index feedback_created_at on public.feedback (created_at);

alter table public.feedback enable row level security;
revoke all on public.feedback from public, anon, authenticated;

-- The table's own checks refuse whatever is too long or not of the right form. At most 40 messages an
-- hour and 200 a day are taken, from everyone together: past that the answer is "busy" (HTTP 429),
-- nothing is stored, and the page keeps the text and says to try later.
create function public.send_feedback(
  p_key uuid,
  p_message text,
  p_contact text,
  p_screen text,
  p_version text,
  p_viewport text,
  p_browser text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Sent before, and the answer was lost on the way: it is stored.
  if exists (select 1 from public.feedback f where f.send_key = p_key) then
    return;
  end if;
  if not public.launch_take('feedback-hour', date_trunc('hour', now()), 40)
    or not public.launch_take('feedback-day', date_trunc('day', now()), 200) then
    raise sqlstate 'PT429' using message = 'busy';
  end if;
  insert into public.feedback (send_key, message, contact, screen, version, viewport, browser)
    values (p_key, btrim(p_message, E' \t\r\n'), nullif(btrim(p_contact, E' \t\r\n'), ''), p_screen, p_version, p_viewport, p_browser)
    on conflict (send_key) do nothing;
  delete from public.feedback f where f.created_at < now() - interval '12 months';
end;
$$;

revoke all on function public.send_feedback(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.send_feedback(uuid, text, text, text, text, text, text) to anon;

-- ---------------------------------------------------------------------------------------------
-- Visits: totals only. A visit adds one to a number; there is no row for a visit or a device.
-- ---------------------------------------------------------------------------------------------

create table public.visit_counts (
  day date not null,
  page text not null check (page in ('main', 'simple')),
  -- Opened as an app from the Home Screen or dock, not in a browser tab.
  installed boolean not null,
  -- Days since the device's first visit, and on how many different days it has been used, as ranges.
  since_first text not null check (since_first in ('0', '1', '2-6', '7-13', '14-29', '30+')),
  days_used text not null check (days_used in ('1', '2', '3-5', '6-10', '11+')),
  visits integer not null check (visits > 0),
  primary key (day, page, installed, since_first, days_used)
);

alter table public.visit_counts enable row level security;
revoke all on public.visit_counts from public, anon, authenticated;

-- The day is the visitor's own date, so it may be one either side of the server's; no other is taken,
-- and with every other value from a short list there can be no more than 120 rows a day. At most 3,000
-- visits an hour are counted: past that they are let go without a word, and that hour reads too low.
create function public.count_visit(p_day text, p_page text, p_installed boolean, p_since_first text, p_days_used text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'utc')::date;
  the_day date;
begin
  select d into the_day from unnest(array[today - 1, today, today + 1]) as d where to_char(d, 'YYYY-MM-DD') = p_day;
  if the_day is null
    or p_installed is null
    or coalesce(p_page in ('main', 'simple'), false) = false
    or coalesce(p_since_first in ('0', '1', '2-6', '7-13', '14-29', '30+'), false) = false
    or coalesce(p_days_used in ('1', '2', '3-5', '6-10', '11+'), false) = false then
    raise exception 'That isn''t a visit.' using errcode = '22023';
  end if;
  if not public.launch_take('visit-hour', date_trunc('hour', now()), 3000) then
    return;
  end if;
  insert into public.visit_counts as v (day, page, installed, since_first, days_used, visits)
    values (the_day, p_page, p_installed, p_since_first, p_days_used, 1)
    on conflict (day, page, installed, since_first, days_used) do update set visits = v.visits + 1;
  -- Old messages go on time even when no new ones come in.
  delete from public.feedback f where f.created_at < now() - interval '12 months';
end;
$$;

revoke all on function public.count_visit(text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.count_visit(text, text, boolean, text, text) to anon;

-- The owner's side: reading both, and taking a message out when somebody asks for that.
grant select, delete on public.feedback to service_role;
grant select on public.visit_counts, public.launch_brake to service_role;
