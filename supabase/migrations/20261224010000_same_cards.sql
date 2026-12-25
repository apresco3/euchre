-- Another game at a friends' table on the cards of the last one.
--
-- What the cards are dealt from stays in table_games, which only the server reads. The table's own row says no more
-- than whether the next game is on the same cards: null when there is no last game to take them from.
alter table public.tables add column same_cards boolean;

create or replace function public.table_store(p_table uuid, p_rev bigint, p_status text, p_level text, p_turn_seconds integer, p_state jsonb, p_data jsonb, p_hands jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  now_at bigint;
  same boolean := (p_data -> 'last' ->> 'same')::boolean;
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
  update public.tables t set status = p_status, bot_level = p_level, turn_seconds = p_turn_seconds, state = p_state, same_cards = same
    where t.id = p_table and (t.status, t.bot_level, t.turn_seconds, t.state, t.same_cards) is distinct from (p_status, p_level, p_turn_seconds::smallint, p_state, same);
  return true;
end;
$$;
