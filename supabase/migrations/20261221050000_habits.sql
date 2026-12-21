-- The day streak and the skill profile follow the account: which days counted and for what, the best
-- run, and a small tally by kind of decision for each reviewed game (src/progress/habits.ts and
-- skills.ts; merged by mergeHabits, a plain union, so syncing twice counts nothing twice).
--
-- A column of its own on the row each player already has in user_state, because a site deployed
-- before this one reads the other columns, keeps only the fields it knows and writes them back whole:
-- anything new put inside `progress` would be dropped by it. The row's existing row level security
-- (a player reads and writes only their own row) and grants cover the new column. Until this has been
-- run the site notices at its first sync and goes on syncing everything else.
alter table public.user_state add column if not exists habits jsonb;
