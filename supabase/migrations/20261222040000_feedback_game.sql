-- A game sent along with a message, when whoever writes leaves that ticked (src/launch/feedbackSheet.ts):
-- the bots' level ("c", "s" or "e"), a full stop, and the record a game link carries (src/engine/record.ts):
-- the deals and the moves, with no name in it. The longest game to 10 is under 600 characters.
-- It goes with its message, after 12 months at the latest. The mail about a message doesn't mention it.

alter table public.feedback add column game text
  check (char_length(game) between 11 and 800 and game ~ '^[cse][.][A-Za-z0-9_-]+$');

-- One function in place of the old one, not beside it: with two, a call without a game would fit both.
-- The new value may be left out, so a page opened before this change goes on sending as it did.
drop function public.send_feedback(uuid, text, text, text, text, text, text);

create function public.send_feedback(
  p_key uuid,
  p_message text,
  p_contact text,
  p_screen text,
  p_version text,
  p_viewport text,
  p_browser text,
  p_game text default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Sent before, and the answer was lost on the way: it is stored.
  if exists (select 1 from public.feedback f where f.send_key = p_key) then
    return;
  end if;
  if not public.launch_take('feedback-hour', date_trunc('hour', now()), 40)
    or not public.launch_take('feedback-day', date_trunc('day', now()), 200) then
    raise sqlstate 'PT429' using message = 'busy';
  end if;
  insert into public.feedback (send_key, message, contact, screen, version, viewport, browser, game)
    values (p_key, btrim(p_message, E' \t\r\n'), nullif(btrim(p_contact, E' \t\r\n'), ''), p_screen, p_version, p_viewport, p_browser, p_game)
    on conflict (send_key) do nothing;
  delete from public.feedback f where f.created_at < now() - interval '12 months';
end;
$$;

revoke all on function public.send_feedback(uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.send_feedback(uuid, text, text, text, text, text, text, text) to anon;

-- The API looks at what functions there are when told to.
notify pgrst, 'reload schema';
