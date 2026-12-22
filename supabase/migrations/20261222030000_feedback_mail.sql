-- An email to the owner when somebody writes in: that there is a message and from which screen, never what
-- it says or how to reach whoever wrote it. Sent by Resend (https://resend.com) from inside the database.
--
-- Nothing is sent until two secrets are in the Vault (dashboard: Integrations, Vault), and none are in
-- this file: `resend_key`, a Resend API key that may only send, and `alert_email`, where to send it.
-- Taking either one out turns it off.

create extension if not exists pg_net with schema extensions;

-- At most 20 a day: past that one more message is no more news.
alter table public.launch_brake drop constraint launch_brake_kind_check;
alter table public.launch_brake add constraint launch_brake_kind_check
  check (kind in ('feedback-hour', 'feedback-day', 'visit-hour', 'mail-day'));

create function public.feedback_mail() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  mail_key text;
  mail_to text;
begin
  -- Whatever goes wrong here, the message itself is kept.
  begin
    select btrim(s.decrypted_secret) into mail_key from vault.decrypted_secrets s where s.name = 'resend_key';
    select btrim(s.decrypted_secret) into mail_to from vault.decrypted_secrets s where s.name = 'alert_email';
    if coalesce(mail_key, '') = '' or coalesce(mail_to, '') = '' then
      return null;
    end if;
    if not public.launch_take('mail-day', date_trunc('day', now()), 20) then
      return null;
    end if;
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || mail_key),
      body := jsonb_build_object(
        'from', 'Euchre Room <onboarding@resend.dev>',
        'to', jsonb_build_array(mail_to),
        'subject', 'New feedback on Euchre Room',
        -- The table only takes a to z, 0 to 9, ":" and "-" for the screen.
        'text', 'Somebody wrote in, from: ' || new.screen || E'\n\nRead it in Supabase (Table Editor, feedback) or ask Claude for it.'
      )
    );
  exception when others then
    raise warning 'feedback mail not sent: %', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.feedback_mail() from public, anon, authenticated;

create trigger feedback_mail after insert on public.feedback
  for each row execute function public.feedback_mail();

-- pg_net's queue holds the key for the moment before it is sent. Any database role may read it, but no
-- visitor has a way in: the API only offers the public schema. Keep `net` out of the exposed schemas.
