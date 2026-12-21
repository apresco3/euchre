-- Progress that follows the account: the game rating with the games behind it, the badges unlocked,
-- Puzzle Rush bests and puzzles solved by day (src/progress/store.ts, merged by src/progress/merge.ts).
--
-- One more column on the row each player already has in user_state. That table's row level security
-- (a player reads and writes only their own row) and its grants cover the new column; nothing here is
-- public, and no leaderboard reads it.

alter table public.user_state add column if not exists progress jsonb;
