-- Euchre Room: accounts, sync, friend tables and the daily leaderboard.
--
-- Everything the browser does goes through the anon (publishable) key and a signed-in user's token,
-- so every table has row level security on and the policies below are the whole access model.
-- Run with `npx supabase db push`, or paste into the SQL editor. Safe to run once on a fresh project.

-- ---------------------------------------------------------------------------------------------
-- Profiles: the name shown to tablemates and on the daily leaderboard.
-- ---------------------------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Player' check (char_length(display_name) between 1 and 20),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Names are public" on public.profiles for select to anon, authenticated using (true);
create policy "Add your own profile" on public.profiles for insert to authenticated with check (id = (select auth.uid()));
create policy "Change your own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- A profile for every new user: the name from Google, else the part of the email before the @, else Guest.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  wanted text;
begin
  wanted := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Guest'
  );
  insert into public.profiles (id, display_name) values (new.id, left(wanted, 20)) on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Sync: finished games (one row each) and one row of practice progress and settings per user.
-- ---------------------------------------------------------------------------------------------

create table public.games (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- The whole match as src/engine/record.ts packs it.
  code text not null check (char_length(code) between 9 and 6000),
  code_hash text generated always as (md5(code)) stored,
  -- When the match ended, in milliseconds since 1970 (the client's clock).
  at bigint not null,
  level text not null check (level in ('casual', 'strong', 'expert')),
  score_us smallint not null check (score_us >= 0),
  score_them smallint not null check (score_them >= 0),
  won boolean not null,
  accuracy real check (accuracy is null or (accuracy >= 0 and accuracy <= 100)),
  tally jsonb not null,
  primary key (user_id, code_hash)
);

alter table public.games enable row level security;

create policy "Read your own games" on public.games for select to authenticated using (user_id = (select auth.uid()));
create policy "Add your own games" on public.games for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Change your own games" on public.games for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Delete your own games" on public.games for delete to authenticated using (user_id = (select auth.uid()));

create index games_user_at on public.games (user_id, at desc);

create table public.user_state (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  practice jsonb,
  settings jsonb,
  -- Games that ended at or before this moment were cleared from the history; no device brings them back.
  history_cleared_at bigint not null default 0,
  -- Goes up by one with every write, so two devices writing at once can't lose each other's changes.
  rev integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.user_state enable row level security;

create policy "Read your own state" on public.user_state for select to authenticated using (user_id = (select auth.uid()));
create policy "Add your own state" on public.user_state for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Change your own state" on public.user_state for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Friend tables.
--
-- The host's browser runs the game: it alone knows the seed (table_secrets), so it alone can work
-- out every hand. Everyone else sees:
--   * tables.state    what the whole table can see (bids, cards played, scores), written by the host;
--   * table_hands     their own five cards, one row per player, readable only by that player.
-- Players ask for a move by adding a row to table_intents (the database stamps who asked); the host
-- checks it against the rules and publishes the new state.
-- ---------------------------------------------------------------------------------------------

create table public.tables (
  id uuid primary key default gen_random_uuid(),
  -- The invite code: six letters and digits, none that look alike.
  code text not null unique,
  host_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'done')),
  bot_level text not null default 'strong' check (bot_level in ('casual', 'strong', 'expert')),
  -- Seconds a player has for a move before a bot makes it; 0 for no limit.
  turn_seconds smallint not null default 0 check (turn_seconds between 0 and 600),
  state jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.table_seats (
  table_id uuid not null references public.tables (id) on delete cascade,
  seat smallint not null check (seat between 0 and 3),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  primary key (table_id, seat),
  unique (table_id, user_id)
);

create table public.table_hands (
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  hand_number integer not null,
  -- The five cards dealt to this player, and what they discarded as dealer.
  cards jsonb not null,
  discarded jsonb,
  primary key (table_id, user_id)
);

create table public.table_intents (
  id bigint generated always as identity primary key,
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  hand_number integer not null,
  -- How many moves the hand had when this one was asked for; a stale ask is ignored.
  step integer not null,
  -- The move, as src/engine/record.ts numbers them (63: ready for the next hand).
  action smallint not null check (action between 0 and 63),
  created_at timestamptz not null default now()
);

create index table_intents_table on public.table_intents (table_id, id);

create table public.table_secrets (
  table_id uuid primary key references public.tables (id) on delete cascade,
  host_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  seed bigint not null,
  first_dealer smallint not null check (first_dealer between 0 and 3),
  -- Every move so far, one character each, so the host can pick the game back up after a reload.
  actions text not null default ''
);

-- These run as the table owner so that the policies using them don't have to read tables that
-- themselves have policies (which would go round in circles).
create function public.is_table_host(p_table uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tables t where t.id = p_table and t.host_id = (select auth.uid()));
$$;

create function public.is_table_member(p_table uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.table_seats s where s.table_id = p_table and s.user_id = (select auth.uid()))
      or exists (select 1 from public.tables t where t.id = p_table and t.host_id = (select auth.uid()));
$$;

alter table public.tables enable row level security;
alter table public.table_seats enable row level security;
alter table public.table_hands enable row level security;
alter table public.table_intents enable row level security;
alter table public.table_secrets enable row level security;

-- A table is found by its code through join_table below, never by listing.
create policy "Players see their table" on public.tables for select to authenticated using (public.is_table_member(id));
create policy "The host runs the table" on public.tables for update to authenticated
  using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()));
create policy "The host closes the table" on public.tables for delete to authenticated using (host_id = (select auth.uid()));

create policy "Players see who is seated" on public.table_seats for select to authenticated using (public.is_table_member(table_id));
create policy "Leave, or be removed by the host" on public.table_seats for delete to authenticated
  using (user_id = (select auth.uid()) or public.is_table_host(table_id));

-- The point of the design: a hand can be read by the player it was dealt to and by nobody else at the
-- table. (The host, who dealt it and knows the seed, can read it back too; that gives the host nothing new.)
create policy "Read only your own hand" on public.table_hands for select to authenticated
  using (user_id = (select auth.uid()) or public.is_table_host(table_id));
create policy "The host deals" on public.table_hands for insert to authenticated with check (public.is_table_host(table_id));
create policy "The host updates hands" on public.table_hands for update to authenticated
  using (public.is_table_host(table_id)) with check (public.is_table_host(table_id));
create policy "The host clears hands" on public.table_hands for delete to authenticated using (public.is_table_host(table_id));

create policy "Ask for your own moves" on public.table_intents for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_table_member(table_id));
create policy "The host reads the asks" on public.table_intents for select to authenticated
  using (user_id = (select auth.uid()) or public.is_table_host(table_id));
create policy "The host clears the asks" on public.table_intents for delete to authenticated using (public.is_table_host(table_id));

create policy "Only the host knows the seed" on public.table_secrets for all to authenticated
  using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()) and public.is_table_host(table_id));

create function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger tables_touch before update on public.tables for each row execute function public.touch_updated_at();
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();
create trigger user_state_touch before update on public.user_state for each row execute function public.touch_updated_at();

create function public.clean_name(p_name text) returns text language sql immutable set search_path = '' as $$
  select coalesce(nullif(left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 20), ''), 'Player');
$$;

-- Opens a table with the caller as host in the first seat. Old tables are swept away as new ones are made.
create function public.create_table(p_name text, p_bot_level text default 'strong') returns public.tables
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  made public.tables;
  tries integer := 0;
  new_code text;
begin
  if me is null then
    raise exception 'Sign in first';
  end if;
  delete from public.tables where updated_at < now() - interval '2 days';
  delete from public.tables where host_id = me and status <> 'playing';
  loop
    new_code := '';
    for i in 1..6 loop
      new_code := new_code || substr(alphabet, 1 + floor(random() * length(alphabet))::integer, 1);
    end loop;
    begin
      insert into public.tables (code, host_id, bot_level) values (new_code, me, p_bot_level) returning * into made;
      exit;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 8 then
        raise;
      end if;
    end;
  end loop;
  insert into public.table_seats (table_id, seat, user_id, name) values (made.id, 0, me, public.clean_name(p_name));
  return made;
end;
$$;

-- Sits the caller at the table with this code (in the seat asked for, if it is free), or finds their seat again.
create function public.join_table(p_code text, p_name text, p_seat integer default null) returns public.tables
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  joined public.tables;
  free integer;
begin
  if me is null then
    raise exception 'Sign in first';
  end if;
  select * into joined from public.tables where code = upper(trim(p_code));
  if not found then
    raise exception 'No table has that code';
  end if;
  if exists (select 1 from public.table_seats where table_id = joined.id and user_id = me) then
    return joined;
  end if;
  if joined.status = 'done' then
    raise exception 'That game is over';
  end if;
  -- One at a time per table, so two people can't be given the same seat.
  perform 1 from public.tables where id = joined.id for update;
  select s into free
    from generate_series(0, 3) as s
    where not exists (select 1 from public.table_seats t where t.table_id = joined.id and t.seat = s)
    order by (s = p_seat) desc, s
    limit 1;
  if free is null then
    raise exception 'That table is full';
  end if;
  insert into public.table_seats (table_id, seat, user_id, name) values (joined.id, free, me, public.clean_name(p_name));
  return joined;
end;
$$;

-- Moves the caller to another seat before the game starts.
create function public.take_seat(p_table uuid, p_seat integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  perform 1 from public.tables where id = p_table and status = 'lobby' for update;
  if not found then
    raise exception 'Seats are fixed once the game has started';
  end if;
  if exists (select 1 from public.table_seats where table_id = p_table and seat = p_seat) then
    raise exception 'That seat is taken';
  end if;
  update public.table_seats set seat = p_seat where table_id = p_table and user_id = me;
end;
$$;

revoke execute on function public.create_table(text, text) from public, anon;
revoke execute on function public.join_table(text, text, integer) from public, anon;
revoke execute on function public.take_seat(uuid, integer) from public, anon;
grant execute on function public.create_table(text, text) to authenticated;
grant execute on function public.join_table(text, text, integer) to authenticated;
grant execute on function public.take_seat(uuid, integer) to authenticated;

-- Push changes to the browsers at the table. Realtime checks the same policies before sending a row.
alter publication supabase_realtime add table public.tables, public.table_seats, public.table_hands, public.table_intents;
alter table public.table_seats replica identity full;

-- ---------------------------------------------------------------------------------------------
-- Daily puzzle leaderboard. A player's first result for a day stands (there is no update policy).
-- Results are reported by the browser, so this is a friendly board, not a tamper-proof one.
-- ---------------------------------------------------------------------------------------------

create table public.daily_results (
  date_key text not null check (date_key ~ '^\d{4}-\d{2}-\d{2}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  solved_first_try boolean not null,
  ms integer not null check (ms between 0 and 86400000),
  created_at timestamptz not null default now(),
  primary key (date_key, user_id)
);

alter table public.daily_results enable row level security;

create policy "The board is public" on public.daily_results for select to anon, authenticated using (true);
-- Guests (anonymous sign-ins) can play with friends but don't go on the board.
create policy "Post your own result" on public.daily_results for insert to authenticated
  with check (user_id = (select auth.uid()) and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false);

create function public.daily_board(p_date text, p_limit integer default 50)
returns table (name text, solved_first_try boolean, ms integer, you boolean)
language sql stable set search_path = '' as $$
  select coalesce(p.display_name, 'Player'), r.solved_first_try, r.ms, r.user_id = (select auth.uid())
  from public.daily_results r
  left join public.profiles p on p.id = r.user_id
  where r.date_key = p_date
  order by r.solved_first_try desc, r.ms asc, r.created_at asc
  limit least(greatest(p_limit, 1), 200);
$$;

grant execute on function public.daily_board(text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Grants. Row level security above decides which rows; these decide which verbs.
-- ---------------------------------------------------------------------------------------------

grant select on public.profiles, public.daily_results to anon;
grant select, insert, update on public.profiles, public.user_state to authenticated;
grant select, insert, update, delete on public.games, public.table_hands, public.table_secrets to authenticated;
grant select, update, delete on public.tables to authenticated;
grant select, delete on public.table_seats to authenticated;
grant select, insert, delete on public.table_intents to authenticated;
grant select, insert on public.daily_results to authenticated;
