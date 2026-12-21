-- Today's deal (src/today): four hands a day, the same for everyone, scored against an Expert bot.
--
-- 1. The player's log of days follows the account, in a column of its own on the row each player
--    already has in user_state, so that a site deployed before this one, which writes the other
--    columns whole, can't drop it. That table's row level security (a player reads and writes only
--    their own row) and its grants cover the new column.
-- 2. An optional board for the day. Results are reported by the browser, so it is a friendly board,
--    not a tamper-proof one; the checks below only keep out what could not be a result at all.

alter table public.user_state add column if not exists today jsonb;

create table if not exists public.today_results (
  date_key text not null check (date_key ~ '^\d{4}-\d{2}-\d{2}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Each hand's points for the player's side, or less the other side's: a hand is worth 1, 2 or 4 to one side.
  hands smallint[] not null check (
    array_ndims(hands) = 1
    and cardinality(hands) = 4
    and array_position(hands, null) is null
    and hands <@ array[-4, -2, -1, 1, 2, 4]::smallint[]
  ),
  net smallint generated always as (hands[1] + hands[2] + hands[3] + hands[4]) stored,
  created_at timestamptz not null default now(),
  primary key (date_key, user_id)
);

alter table public.today_results enable row level security;

-- A player sees their own rows; everyone else's reach them only through today_board below, which
-- gives display names and scores and nothing else (no user ids).
drop policy if exists "Read your own result" on public.today_results;
create policy "Read your own result" on public.today_results for select to authenticated
  using (user_id = (select auth.uid()));

-- Own rows only, never as a guest (an anonymous sign-in), and only for a day that is today somewhere
-- in the world or next to it: the day is the player's local date, so it can be a day either side of
-- the server's. There is no update or delete policy, and no grant for either: a player's first
-- result of a day stands.
drop policy if exists "Post your own result" on public.today_results;
create policy "Post your own result" on public.today_results for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    and to_date(date_key, 'YYYY-MM-DD') between (now() at time zone 'utc')::date - 1 and (now() at time zone 'utc')::date + 1
  );

-- The day's board: display names only, best first (the higher score, then whoever posted earlier).
-- It runs with its owner's rights to read every player's row for the day, and gives out just these columns.
create or replace function public.today_board(p_date text, p_limit integer default 50)
returns table (name text, net smallint, hands smallint[], you boolean)
language sql stable security definer set search_path = '' as $$
  select coalesce(p.display_name, 'Player'), r.net, r.hands, r.user_id = (select auth.uid())
  from public.today_results r
  left join public.profiles p on p.id = r.user_id
  where r.date_key = p_date
  order by r.net desc, r.created_at asc
  limit least(greatest(p_limit, 1), 200);
$$;

-- Signed-in players only (Supabase grants new functions to anon by default, so that is taken back by name).
revoke all on function public.today_board(text, integer) from public, anon;
grant execute on function public.today_board(text, integer) to authenticated;

revoke all on public.today_results from anon, authenticated;
grant select, insert on public.today_results to authenticated;
