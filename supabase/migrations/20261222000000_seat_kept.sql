-- A seat left in the middle of a game is kept for whoever left it. Joining again used to give the lowest
-- free seat, so leaving and coming back could put a player across from their own partner, holding a
-- second hand of a deal they had already seen one of.
--
-- table_left remembers who sat where once a game is under way. It has row level security and no
-- policies: only the functions here read or write it, and it goes with its table.
create table if not exists public.table_left (
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seat smallint not null check (seat between 0 and 3),
  primary key (table_id, user_id)
);

alter table public.table_left enable row level security;
revoke all on public.table_left from public, anon, authenticated;

create or replace function public.remember_seat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Nothing to remember when the seat goes because its table or its player does.
  insert into public.table_left (table_id, user_id, seat)
    select t.id, u.id, old.seat
      from public.tables t, auth.users u
      where t.id = old.table_id and t.status = 'playing' and u.id = old.user_id
    on conflict (table_id, user_id) do nothing;
  return old;
end;
$$;

revoke execute on function public.remember_seat() from public, anon, authenticated;

drop trigger if exists table_seats_left on public.table_seats;
create trigger table_seats_left after delete on public.table_seats for each row execute function public.remember_seat();

-- As before, but someone who has already sat at this game gets that seat back or none.
create or replace function public.join_table(p_code text, p_name text, p_seat integer default null) returns public.tables
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  joined public.tables;
  free integer;
  mine integer;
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
  select l.seat into mine from public.table_left l where l.table_id = joined.id and l.user_id = me;
  select s into free
    from generate_series(0, 3) as s
    where not exists (select 1 from public.table_seats t where t.table_id = joined.id and t.seat = s)
      and (mine is null or s = mine)
    order by (s = p_seat) desc, s
    limit 1;
  if free is null then
    if mine is not null then
      raise exception 'Someone else has taken your seat';
    end if;
    raise exception 'That table is full';
  end if;
  insert into public.table_seats (table_id, seat, user_id, name) values (joined.id, free, me, public.clean_name(p_name));
  return joined;
end;
$$;

revoke execute on function public.join_table(text, text, integer) from public, anon;
grant execute on function public.join_table(text, text, integer) to authenticated;
