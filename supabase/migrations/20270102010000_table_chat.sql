-- Chat at a friends' table (src/online/chat.ts): short lines that everyone sitting there can read, and nobody else.
--
-- A line is added only by table_say below, which puts the name of the speaker's chair on it. It goes with its
-- table: when the last player has left, or two days after the table was last used. Nobody watching a shared
-- game sees any of it, and there is no way to speak to one player only: a word to a partner is a word to the table.

create table public.table_chat (
  id bigint generated always as identity primary key,
  table_id uuid not null references public.tables (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  body text not null check (char_length(body) between 1 and 200),
  at timestamptz not null default now()
);
create index table_chat_table on public.table_chat (table_id, id);
create index table_chat_user on public.table_chat (user_id, at);

alter table public.table_chat enable row level security;
revoke all on public.table_chat from public, anon, authenticated;
grant select on public.table_chat to authenticated;
create policy "The table reads its own chat" on public.table_chat for select to authenticated using (public.is_table_member(table_id));

-- The text as it is kept: one line, without control characters or the marks that turn the direction of other people's text around.
create function public.clean_line(p_body text) returns text language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p_body, ''), '[\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g'), '[[:cntrl:][:space:]]+', ' ', 'g')), 200);
$$;
revoke execute on function public.clean_line(text) from public, anon, authenticated;

-- Says something to the table. Gives the line's number and its text as kept.
create function public.table_say(p_table uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  called text;
  line text := public.clean_line(p_body);
  made bigint;
begin
  -- (The table first and the chair second, as everything else that takes both: or a line sent while its speaker is
  -- being taken off would hold them both up. The chair is held so that lines sent at once are counted one by one.)
  perform 1 from public.tables t where t.id = p_table for key share;
  select s.name into called from public.table_seats s where s.table_id = p_table and s.user_id = me for update;
  if not found then
    raise exception 'You aren''t at this table';
  end if;
  if line = '' then
    raise exception 'Type something first';
  end if;
  if (select count(*) from public.table_chat c where c.user_id = me and c.at > now() - interval '10 seconds') >= 6
    or (select count(*) from public.table_chat c where c.user_id = me and c.at > now() - interval '10 minutes') >= 120 then
    raise exception 'That was a lot at once. Wait a moment';
  end if;
  insert into public.table_chat (table_id, user_id, name, body) values (p_table, me, called, line) returning id into made;
  -- The last 200 lines are kept, and those of the last ten minutes, which the limit above counts.
  delete from public.table_chat c where c.table_id = p_table and c.id <= (select o.id from public.table_chat o where o.table_id = p_table order by o.id desc offset 200 limit 1) and c.at < now() - interval '10 minutes';
  return jsonb_build_object('id', made, 'body', line);
end;
$$;
revoke execute on function public.table_say(uuid, text) from public, anon;
grant execute on function public.table_say(uuid, text) to authenticated;

alter publication supabase_realtime add table public.table_chat;
