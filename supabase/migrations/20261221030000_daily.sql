-- The daily puzzle's log (which days were answered, and how) follows the account, so a second device
-- doesn't offer today's puzzle again and the day streak is the same everywhere. It has a column of its
-- own so that a site deployed before this one, which writes the other columns whole, can't drop it.
-- The row's existing policies and grants cover it.
alter table public.user_state add column if not exists daily jsonb;
