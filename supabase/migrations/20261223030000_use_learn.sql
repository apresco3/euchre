-- More parts counted (src/launch/uses.ts): a game asked for from under a linked hand (onward), a lesson of
-- learning to play begun (learn), and each of the six finished (learn1 to learn6).

alter table public.use_counts drop constraint use_counts_part_check;
alter table public.use_counts add constraint use_counts_part_check
  check (part in ('game', 'hand', 'finish', 'review', 'puzzle', 'rush', 'daily', 'today', 'lesson', 'lab', 'settle', 'stats', 'open', 'friends', 'linked', 'onward', 'learn', 'learn1', 'learn2', 'learn3', 'learn4', 'learn5', 'learn6'));

create or replace function public.count_use(p_day text, p_part text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'utc')::date;
  the_day date;
begin
  select d into the_day from unnest(array[today - 1, today, today + 1]) as d where to_char(d, 'YYYY-MM-DD') = p_day;
  if the_day is null
    or coalesce(p_part in ('game', 'hand', 'finish', 'review', 'puzzle', 'rush', 'daily', 'today', 'lesson', 'lab', 'settle', 'stats', 'open', 'friends', 'linked', 'onward', 'learn', 'learn1', 'learn2', 'learn3', 'learn4', 'learn5', 'learn6'), false) = false then
    raise exception 'That isn''t a part of the game.' using errcode = '22023';
  end if;
  if not public.launch_take('use-hour', date_trunc('hour', now()), 20000) then
    return;
  end if;
  insert into public.use_counts as u (day, part, devices) values (the_day, p_part, 1)
    on conflict (day, part) do update set devices = u.devices + 1;
end;
$$;
