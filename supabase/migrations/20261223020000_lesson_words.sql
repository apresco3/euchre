-- New wording for the lessons, suggested on the page itself (src/simple/edit.ts) by someone who has the password.
--
-- What is kept is the sentence as it is in the game, and what it should say instead. Players never get
-- these: a suggestion shows only to whoever has the password, until it is put in the game's own code.
-- The password is kept as a salted hash, set by hand and never part of this repository. Until it is set
-- nothing is let in.

create table public.lesson_editor (
  only_one boolean primary key default true check (only_one),
  pass_hash text not null
);
alter table public.lesson_editor enable row level security;
revoke all on public.lesson_editor from public, anon, authenticated;

create table public.lesson_words (
  was text primary key check (char_length(was) between 1 and 600),
  now text not null check (char_length(now) between 1 and 600),
  changed_at timestamptz not null default now()
);
alter table public.lesson_words enable row level security;
revoke all on public.lesson_words from public, anon, authenticated;

alter table public.launch_brake drop constraint launch_brake_kind_check;
alter table public.launch_brake add constraint launch_brake_kind_check
  check (kind in ('feedback-hour', 'feedback-day', 'visit-hour', 'mail-day', 'use-hour', 'edit-hour', 'edit-miss'));

-- Gives every suggestion there is, after storing one if there is one to store (an empty p_now takes it back).
-- Says why when it doesn't: "password", or "wait" after 30 wrong passwords in an hour from everyone together.
-- (It answers and doesn't raise, or the count of wrong ones would be undone.)
create function public.lesson_words(p_pass text, p_was text default null, p_now text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  the_hour timestamptz := date_trunc('hour', now());
  kept text;
begin
  if exists (select 1 from public.launch_brake b where b.kind = 'edit-miss' and b.since = the_hour and b.taken >= 30)
    or not public.launch_take('edit-hour', the_hour, 3000) then
    return jsonb_build_object('why', 'wait');
  end if;
  select e.pass_hash into kept from public.lesson_editor e;
  -- (Capitals and spaces at the ends don't count: a phone puts them in by itself.)
  if kept is null or p_pass is null or char_length(p_pass) > 72
    or extensions.crypt(lower(btrim(p_pass)), kept) <> kept then
    perform public.launch_take('edit-miss', the_hour, 30);
    return jsonb_build_object('why', 'password');
  end if;
  if p_was is not null then
    if coalesce(btrim(p_now), '') = '' then
      delete from public.lesson_words w where w.was = p_was;
    elsif exists (select 1 from public.lesson_words w where w.was = p_was) or (select count(*) from public.lesson_words) < 500 then
      insert into public.lesson_words as w (was, now) values (p_was, btrim(p_now))
        on conflict (was) do update set now = excluded.now, changed_at = pg_catalog.now();
    else
      return jsonb_build_object('why', 'full');
    end if;
  end if;
  return jsonb_build_object('words', coalesce((select jsonb_agg(jsonb_build_object('was', w.was, 'now', w.now) order by w.changed_at) from public.lesson_words w), '[]'::jsonb));
end;
$$;

revoke all on function public.lesson_words(text, text, text) from public, authenticated;
grant execute on function public.lesson_words(text, text, text) to anon;
