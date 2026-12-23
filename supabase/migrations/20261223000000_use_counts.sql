-- Which parts of the game are used (src/launch/uses.ts): totals only, like the visits of
-- 20261222020000_launch.sql. A device adds one to a part's number at most once a day; there is no row
-- for a device or for what one did, and nothing ties one part's number to another's.

create table public.use_counts (
  day date not null,
  part text not null check (part in ('game', 'hand', 'finish', 'review', 'puzzle', 'rush', 'daily', 'today', 'lesson', 'lab', 'settle', 'stats', 'open', 'friends')),
  devices integer not null check (devices > 0),
  primary key (day, part)
);

alter table public.use_counts enable row level security;
revoke all on public.use_counts from public, anon, authenticated;

-- The brake against floods gets a kind for these.
alter table public.launch_brake drop constraint launch_brake_kind_check;
alter table public.launch_brake add constraint launch_brake_kind_check check (kind in ('feedback-hour', 'feedback-day', 'visit-hour', 'mail-day', 'use-hour'));

-- The day is the player's own date, one either side of the server's at most. Past 20,000 an hour they are let go without a word.
create function public.count_use(p_day text, p_part text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'utc')::date;
  the_day date;
begin
  select d into the_day from unnest(array[today - 1, today, today + 1]) as d where to_char(d, 'YYYY-MM-DD') = p_day;
  if the_day is null
    or coalesce(p_part in ('game', 'hand', 'finish', 'review', 'puzzle', 'rush', 'daily', 'today', 'lesson', 'lab', 'settle', 'stats', 'open', 'friends'), false) = false then
    raise exception 'That isn''t a part of the game.' using errcode = '22023';
  end if;
  if not public.launch_take('use-hour', date_trunc('hour', now()), 20000) then
    return;
  end if;
  insert into public.use_counts as u (day, part, devices) values (the_day, p_part, 1)
    on conflict (day, part) do update set devices = u.devices + 1;
end;
$$;

revoke all on function public.count_use(text, text) from public, anon, authenticated;
grant execute on function public.count_use(text, text) to anon;

grant select on public.use_counts to service_role;
