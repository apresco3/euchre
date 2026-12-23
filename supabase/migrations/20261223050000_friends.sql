-- Friends: people to ask to a table without sending a link each time (src/online/friends.ts).
--
-- For signed-in players only, not guests. Two people become friends when one opens the other's own link
-- (whoever gives the link has said yes by giving it, and can change it), or when somebody who has sat at a
-- table with another asks them and they say yes. Nobody can be looked up by name, and only friends see
-- whether a player is there or at a table.
--
-- All of it goes through the functions here: the tables have row level security on, no policies, and no grants.

create table public.friend_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code text not null unique
);
-- One row for two friends, the lower id first.
create table public.friends (
  a uuid not null references auth.users (id) on delete cascade,
  b uuid not null references auth.users (id) on delete cascade,
  since timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);
create index friends_b on public.friends (b);
create table public.friend_asks (
  from_id uuid not null references auth.users (id) on delete cascade,
  to_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  -- Said no to: kept, so that the same person can't be asked again and again.
  refused boolean not null default false,
  primary key (from_id, to_id)
);
create index friend_asks_to on public.friend_asks (to_id);
create table public.friend_invites (
  from_id uuid not null references auth.users (id) on delete cascade,
  to_id uuid not null references auth.users (id) on delete cascade,
  table_id uuid not null references public.tables (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (from_id, to_id)
);
create index friend_invites_to on public.friend_invites (to_id);
-- When a player with friends last had the game open. One time a player, written over; nothing of where they were.
create table public.friend_seen (
  user_id uuid primary key references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);

alter table public.friend_codes enable row level security;
alter table public.friends enable row level security;
alter table public.friend_asks enable row level security;
alter table public.friend_invites enable row level security;
alter table public.friend_seen enable row level security;
revoke all on public.friend_codes, public.friends, public.friend_asks, public.friend_invites, public.friend_seen from public, anon, authenticated;

-- The signed-in player asking; an error for a guest or nobody.
create function public.friend_me() returns uuid language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Sign in to have friends here';
  end if;
  return auth.uid();
end;
$$;

create function public.are_friends(p_one uuid, p_other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friends f where f.a = least(p_one, p_other) and f.b = greatest(p_one, p_other));
$$;

create function public.make_friends(p_one uuid, p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.friends f where p_one in (f.a, f.b)) >= 100 or (select count(*) from public.friends f where p_other in (f.a, f.b)) >= 100 then
    raise exception 'That is as many friends as fit on a list (100)';
  end if;
  insert into public.friends (a, b) values (least(p_one, p_other), greatest(p_one, p_other)) on conflict do nothing;
  delete from public.friend_asks k where (k.from_id = p_one and k.to_id = p_other) or (k.from_id = p_other and k.to_id = p_one);
end;
$$;

create function public.friend_new_code(p_user uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  made text;
  bytes bytea;
begin
  loop
    bytes := extensions.gen_random_bytes(12);
    select string_agg(substr(alphabet, 1 + get_byte(bytes, i) % length(alphabet), 1), '') into made from generate_series(0, 11) i;
    begin
      insert into public.friend_codes (user_id, code) values (p_user, made) on conflict (user_id) do update set code = excluded.code;
      return made;
    exception when unique_violation then
      null;
    end;
  end loop;
end;
$$;

-- Everything a player's list shows, and that they are here.
create function public.friends_look() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
begin
  insert into public.friend_seen (user_id) values (me) on conflict (user_id) do update set at = now();
  delete from public.friend_invites i where i.at < now() - interval '10 minutes';
  return jsonb_build_object(
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.display_name,
        'here', coalesce(s.at > now() - interval '45 seconds', false),
        'playing', exists (select 1 from public.table_here h join public.tables t on t.id = h.table_id where h.user_id = p.id and h.at > now() - interval '30 seconds' and t.status <> 'done')
      ) order by lower(p.display_name))
      from public.friends f
      join public.profiles p on p.id = case when f.a = me then f.b else f.a end
      left join public.friend_seen s on s.user_id = p.id
      where me in (f.a, f.b)), '[]'::jsonb),
    'asks', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name) order by k.at)
      from public.friend_asks k join public.profiles p on p.id = k.from_id where k.to_id = me and not k.refused), '[]'::jsonb),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'code', t.code, 'at', floor(extract(epoch from i.at) * 1000)) order by i.at desc)
      from public.friend_invites i join public.profiles p on p.id = i.from_id join public.tables t on t.id = i.table_id
      where i.to_id = me and t.status <> 'done' and public.are_friends(me, i.from_id)), '[]'::jsonb));
end;
$$;

create function public.friend_link(p_new boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
  kept text;
begin
  select c.code into kept from public.friend_codes c where c.user_id = me;
  return case when kept is null or p_new then public.friend_new_code(me) else kept end;
end;
$$;

-- Opened somebody's link: friends at once. Gives their name.
create function public.friend_add(p_code text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
  other uuid;
begin
  select c.user_id into other from public.friend_codes c where c.code = upper(btrim(p_code));
  if other is null then
    raise exception 'That link doesn''t work any more. Ask your friend for a new one';
  end if;
  if other = me then
    raise exception 'That is your own link. Send it to a friend';
  end if;
  perform public.make_friends(me, other);
  return (select p.display_name from public.profiles p where p.id = other);
end;
$$;

-- Asks somebody one has sat at a table with. If they have asked already, that is a yes to it.
create function public.friend_ask(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
begin
  if p_user = me or public.are_friends(me, p_user) then
    return;
  end if;
  if not exists (select 1 from public.table_seats x join public.table_seats y on y.table_id = x.table_id where x.user_id = me and y.user_id = p_user) then
    raise exception 'You can only ask someone at your table';
  end if;
  if exists (select 1 from auth.users u where u.id = p_user and u.is_anonymous) then
    raise exception 'They are playing as a guest. They need to sign in first';
  end if;
  if exists (select 1 from public.friend_asks k where k.from_id = p_user and k.to_id = me) then
    perform public.make_friends(me, p_user);
    return;
  end if;
  if (select count(*) from public.friend_asks k where k.from_id = me) >= 100 then
    raise exception 'You have asked a lot of people already';
  end if;
  insert into public.friend_asks (from_id, to_id) values (me, p_user) on conflict do nothing;
end;
$$;

create function public.friend_answer(p_user uuid, p_yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
begin
  if not exists (select 1 from public.friend_asks k where k.from_id = p_user and k.to_id = me) then
    return;
  end if;
  if p_yes then
    perform public.make_friends(me, p_user);
  else
    update public.friend_asks k set refused = true where k.from_id = p_user and k.to_id = me;
  end if;
end;
$$;

create function public.friend_remove(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.friend_me();
begin
  delete from public.friends f where f.a = least(me, p_user) and f.b = greatest(me, p_user);
  delete from public.friend_invites i where (i.from_id = me and i.to_id = p_user) or (i.from_id = p_user and i.to_id = me);
end;
$$;

create function public.friend_invite(p_user uuid, p_table uuid) returns void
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
  insert into public.friend_invites (from_id, to_id, table_id) values (me, p_user, p_table)
    on conflict (from_id, to_id) do update set table_id = excluded.table_id, at = now();
end;
$$;

-- An invitation answered, either way: it isn't shown again.
create function public.friend_invite_seen(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.friend_invites i where i.from_id = p_user and i.to_id = public.friend_me();
$$;

revoke execute on function public.friend_me(), public.are_friends(uuid, uuid), public.make_friends(uuid, uuid), public.friend_new_code(uuid) from public, anon, authenticated;
revoke execute on function public.friends_look(), public.friend_link(boolean), public.friend_add(text), public.friend_ask(uuid), public.friend_answer(uuid, boolean), public.friend_remove(uuid), public.friend_invite(uuid, uuid), public.friend_invite_seen(uuid) from public, anon;
grant execute on function public.friends_look(), public.friend_link(boolean), public.friend_add(text), public.friend_ask(uuid), public.friend_answer(uuid, boolean), public.friend_remove(uuid), public.friend_invite(uuid, uuid), public.friend_invite_seen(uuid) to authenticated;
