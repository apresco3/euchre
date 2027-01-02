-- One person, one chair; and the host can take someone off the table.
--
-- A guest is known by the browser they came in with. A friend who opens the link inside another app (Messages,
-- Discord) and then again in their own browser is two guests to the database, and so held two chairs: the one
-- they sat in, and one marked "Away" that nobody could free. Now a guest who has gone quiet makes way for
-- someone who sits down under the same name, in the same chair, and the double of someone who is here goes by
-- itself while the table waits to begin. Only guests: an account is the same person in every browser.

-- Who may not sit down at a table again: somebody its host has taken off it while they were there.
create table public.table_removed (
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (table_id, user_id)
);
create index table_removed_user on public.table_removed (user_id);
alter table public.table_removed enable row level security;
revoke all on public.table_removed from public, anon, authenticated;

-- The guest at this table under this name whose browser hasn't been heard from for this long, if there is one.
-- Names nobody has picked say nothing about who somebody is.
create function public.table_double(p_table uuid, p_name text, p_not uuid, p_quiet interval) returns public.table_seats
language sql stable security definer set search_path = '' as $$
  select s.*
    from public.table_seats s
    join public.table_here h on h.table_id = s.table_id and h.user_id = s.user_id
    join auth.users u on u.id = s.user_id
    where s.table_id = p_table and s.user_id <> p_not and u.is_anonymous
      and lower(s.name) = lower(p_name) and lower(p_name) not in ('player', 'guest')
      and h.at < now() - p_quiet
    order by h.at
    limit 1;
$$;
revoke execute on function public.table_double(uuid, text, uuid, interval) from public, anon, authenticated;

-- As before, but a guest's double gives its chair (and the table, if it was the host) to them, and whoever was taken off stays off.
create or replace function public.join_table(p_code text, p_name text, p_seat integer default null) returns public.tables
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  called text := public.clean_name(p_name);
  joined public.tables;
  double public.table_seats;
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
  if exists (select 1 from public.table_removed r where r.table_id = joined.id and r.user_id = me) then
    raise exception 'The host has taken you off this table';
  end if;
  if joined.status = 'done' then
    raise exception 'That game is over';
  end if;
  -- One at a time per table, so two people can't be given the same seat.
  perform 1 from public.tables where id = joined.id for update;
  select l.seat into mine from public.table_left l where l.table_id = joined.id and l.user_id = me;
  -- (25 seconds: AWAY_MS in src/online/calls.ts.)
  double := public.table_double(joined.id, called, me, interval '25 seconds');
  if double.seat is not null and (mine is null or mine = double.seat) then
    delete from public.table_seats s where s.table_id = joined.id and s.user_id = double.user_id;
    delete from public.table_here h where h.table_id = joined.id and h.user_id = double.user_id;
    update public.tables t set host_id = me where t.id = joined.id and t.host_id = double.user_id returning * into joined;
    if not found then
      select * into joined from public.tables t where t.id = double.table_id;
    end if;
    free := double.seat;
  else
    select s into free
      from generate_series(0, 3) as s
      where not exists (select 1 from public.table_seats t where t.table_id = joined.id and t.seat = s)
        and (mine is null or s = mine)
      order by (s = p_seat) desc, s
      limit 1;
  end if;
  if free is null then
    if mine is not null then
      raise exception 'Someone else has taken your seat';
    end if;
    raise exception 'That table is full';
  end if;
  insert into public.table_seats (table_id, seat, user_id, name) values (joined.id, free, me, called);
  -- (Here from this moment, so that their own double can't be told from them by who has been heard from.)
  insert into public.table_here (table_id, user_id) values (joined.id, me) on conflict (table_id, user_id) do update set at = now();
  return joined;
end;
$$;
revoke execute on function public.join_table(text, text, integer) from public, anon;
grant execute on function public.join_table(text, text, integer) to authenticated;

-- A browser at a table says it is there. While the table waits to begin, a double of its player's goes: soon
-- before the first game, and only after ten minutes before a later one, when somebody of the same name may
-- still be looking at the last one's result or its review (where a browser isn't heard from).
create or replace function public.table_here(p_table uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  called text;
  played boolean;
  double public.table_seats;
begin
  select s.name into called from public.table_seats s where s.table_id = p_table and s.user_id = me;
  if not found then
    return;
  end if;
  insert into public.table_here (table_id, user_id) values (p_table, me) on conflict (table_id, user_id) do update set at = now();
  select t.same_cards is not null into played from public.tables t where t.id = p_table and t.status = 'lobby';
  if not found then
    return;
  end if;
  double := public.table_double(p_table, called, me, case when played then interval '10 minutes' else interval '25 seconds' end);
  if double.seat is null then
    return;
  end if;
  perform 1 from public.tables t where t.id = p_table and t.status = 'lobby' for update;
  if not found then
    return;
  end if;
  delete from public.table_seats s where s.table_id = p_table and s.user_id = double.user_id;
  delete from public.table_here h where h.table_id = p_table and h.user_id = double.user_id;
  update public.tables t set host_id = me where t.id = p_table and t.host_id = double.user_id;
end;
$$;
revoke execute on function public.table_here(uuid) from public, anon;
grant execute on function public.table_here(uuid) to authenticated;

-- The host takes somebody off the table: a bot has their chair, and the game goes on. They can't come back to it,
-- unless `p_back`: the host saw them as away, and wanted only the chair. (What the host was shown decides, and
-- not when their browser was last heard from: the two differ for a while after somebody has closed the page.)
create function public.remove_player(p_table uuid, p_user uuid, p_back boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  perform 1 from public.tables t where t.id = p_table and t.host_id = me for update;
  if not found then
    raise exception 'Only the host can do that';
  end if;
  if p_user = me then
    raise exception 'That is your own chair';
  end if;
  delete from public.table_seats s where s.table_id = p_table and s.user_id = p_user;
  if not found then
    return;
  end if;
  delete from public.table_here h where h.table_id = p_table and h.user_id = p_user;
  if not p_back then
    insert into public.table_removed (table_id, user_id) values (p_table, p_user) on conflict do nothing;
  end if;
end;
$$;
revoke execute on function public.remove_player(uuid, uuid, boolean) from public, anon;
grant execute on function public.remove_player(uuid, uuid, boolean) to authenticated;

-- Everybody gets up by leave_table, and is taken off by remove_player: no browser deletes a chair itself any more.
drop policy "Leave, or be removed by the host" on public.table_seats;
revoke delete on public.table_seats from authenticated;

-- A host who invites a friend they had taken off means it: they may sit down again.
create or replace function public.friend_invite(p_user uuid, p_table uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
begin
  if not public.are_friends(me, p_user) then
    raise exception 'You can only invite a friend';
  end if;
  if not exists (select 1 from public.table_seats s join public.tables t on t.id = s.table_id where s.table_id = p_table and s.user_id = me and t.status <> 'done') then
    raise exception 'You aren''t at that table';
  end if;
  delete from public.table_removed r using public.tables t where r.table_id = p_table and r.user_id = p_user and t.id = p_table and t.host_id = me;
  insert into public.friend_invites (from_id, to_id, table_id) values (me, p_user, p_table)
    on conflict (from_id, to_id) do update set table_id = excluded.table_id, at = now();
end;
$$;
revoke execute on function public.friend_invite(uuid, uuid) from public, anon;
grant execute on function public.friend_invite(uuid, uuid) to authenticated;
