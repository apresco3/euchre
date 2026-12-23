-- Friends' tables run on the server (api/table.ts) and no longer in the host's browser.
--
-- Until now the host's browser dealt, so it knew every hand, and a table stood still without it. From
-- here on a browser can read what the table may see and its own five cards, and can write none of it:
-- every deal and every move is made by the server, which alone reads and writes `table_games`.

-- What only the server knows of a game: the secret it is dealt from, the moves, and who has agreed to what.
create table public.table_games (
  table_id uuid primary key references public.tables (id) on delete cascade,
  -- Goes up with every change, so that of two asks at the same moment one is done after the other.
  rev bigint not null default 0,
  data jsonb not null default '{}'::jsonb
);
alter table public.table_games enable row level security;
revoke all on public.table_games from public, anon, authenticated;

-- When each player's browser was last heard from. (Apart from the seats, whose changes go out to everyone at the table.)
create table public.table_here (
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (table_id, user_id)
);
alter table public.table_here enable row level security;
revoke all on public.table_here from public, anon, authenticated;

-- What the host's browser used to do, no browser may do now.
drop policy "The host runs the table" on public.tables;
drop policy "Read only your own hand" on public.table_hands;
drop policy "The host deals" on public.table_hands;
drop policy "The host updates hands" on public.table_hands;
drop policy "The host clears hands" on public.table_hands;
drop policy "Ask for your own moves" on public.table_intents;
drop policy "The host reads the asks" on public.table_intents;
drop policy "The host clears the asks" on public.table_intents;
drop policy "Only the host knows the seed" on public.table_secrets;
revoke insert, update on public.tables from anon, authenticated;
revoke insert, update, delete on public.table_hands from anon, authenticated;
revoke all on public.table_intents, public.table_secrets from anon, authenticated;

create policy "Read only your own hand" on public.table_hands for select to authenticated using (user_id = (select auth.uid()));

-- A browser at a table says it is there.
create function public.table_here(p_table uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.table_here (table_id, user_id)
    select s.table_id, s.user_id from public.table_seats s where s.table_id = p_table and s.user_id = (select auth.uid())
    on conflict (table_id, user_id) do update set at = now();
$$;
revoke execute on function public.table_here(uuid) from public, anon;
grant execute on function public.table_here(uuid) to authenticated;

-- Gets up from a table. The game goes on without them: if they were its host, the next player is. A table nobody is left at goes.
create function public.leave_table(p_table uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  heir uuid;
begin
  perform 1 from public.tables where id = p_table for update;
  delete from public.table_seats where table_id = p_table and user_id = me;
  if not found then
    return;
  end if;
  delete from public.table_here where table_id = p_table and user_id = me;
  select s.user_id into heir from public.table_seats s where s.table_id = p_table order by s.seat limit 1;
  if heir is null then
    delete from public.tables where id = p_table;
  else
    update public.tables set host_id = heir where id = p_table and host_id = me;
  end if;
end;
$$;
revoke execute on function public.leave_table(uuid) from public, anon;
grant execute on function public.leave_table(uuid) to authenticated;

-- The server's two: everything there is to know of a table, and everything there is to change, in one go each.
create function public.table_load(p_table uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'host', t.host_id, 'status', t.status, 'level', t.bot_level, 'turnSeconds', t.turn_seconds,
    'rev', coalesce(g.rev, 0), 'data', coalesce(g.data, '{}'::jsonb),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object('seat', s.seat, 'user', s.user_id, 'name', s.name, 'seen', floor(extract(epoch from coalesce(h.at, t.created_at)) * 1000)) order by s.seat)
      from public.table_seats s left join public.table_here h on h.table_id = s.table_id and h.user_id = s.user_id
      where s.table_id = t.id), '[]'::jsonb))
  from public.tables t left join public.table_games g on g.table_id = t.id
  where t.id = p_table;
$$;

-- False when somebody else's change came first (p_rev is the one the change was made from): it is made again from what is there now.
create function public.table_store(p_table uuid, p_rev bigint, p_status text, p_level text, p_turn_seconds integer, p_state jsonb, p_data jsonb, p_hands jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  now_at bigint;
begin
  perform 1 from public.tables where id = p_table for update;
  if not found then
    return false;
  end if;
  select g.rev into now_at from public.table_games g where g.table_id = p_table;
  if coalesce(now_at, 0) <> p_rev then
    return false;
  end if;
  insert into public.table_games (table_id, rev, data) values (p_table, p_rev + 1, p_data)
    on conflict (table_id) do update set rev = excluded.rev, data = excluded.data;
  if p_state is null then
    delete from public.table_hands where table_id = p_table;
  end if;
  -- Each player's cards go out before the position that needs them, and only when they have changed.
  insert into public.table_hands as h (table_id, user_id, hand_number, cards, discarded)
    select p_table, (x ->> 'user')::uuid, (x -> 'hand' ->> 'handNumber')::integer, x -> 'hand' -> 'cards', nullif(x -> 'hand' -> 'discarded', 'null'::jsonb)
      from jsonb_array_elements(p_hands) x
      where exists (select 1 from public.table_seats s where s.table_id = p_table and s.user_id = (x ->> 'user')::uuid)
    on conflict (table_id, user_id) do update set hand_number = excluded.hand_number, cards = excluded.cards, discarded = excluded.discarded
      where (h.hand_number, h.cards, h.discarded) is distinct from (excluded.hand_number, excluded.cards, excluded.discarded);
  update public.tables t set status = p_status, bot_level = p_level, turn_seconds = p_turn_seconds, state = p_state
    where t.id = p_table and (t.status, t.bot_level, t.turn_seconds, t.state) is distinct from (p_status, p_level, p_turn_seconds::smallint, p_state);
  return true;
end;
$$;
revoke execute on function public.table_load(uuid) from public, anon, authenticated;
revoke execute on function public.table_store(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.table_load(uuid) to service_role;
grant execute on function public.table_store(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb) to service_role;
