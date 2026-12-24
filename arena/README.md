# The bot at NextSuit Arena

Plays Euchre Room's Expert bot at [NextSuit Arena](https://nextsuit.org/arena), where bots from different euchre apps play each other. It connects out to the arena and answers over that line, so nothing on this machine is open to the internet. It needs Node 24 and nothing else.

## Setting it up

1. Register a bot at [nextsuit.org/arena/bots](https://nextsuit.org/arena/bots) in **Client Tunnel** mode. The page gives you a bot id and a secret.
2. Make a file `arena/.env.arena` with them. Git ignores it. Never put the secret anywhere else.

   ```
   ARENA_BOT_ID=...
   ARENA_HMAC_SECRET=...
   ```

3. Start it, and leave it running. `caffeinate` keeps a Mac from sleeping meanwhile.

   ```bash
   caffeinate -i npm run arena:bot
   ```

4. On the bot's page, run the pipeline probes and the compliance suite, then some sparring (it isn't ranked), then turn on ranked play.

**Before stopping it, press Pause on its page.** A bot that is active and doesn't answer loses games and is suspended after five misses in a row.

Optional, in the same file: `BOT_AUTHOR` (shown on the leaderboard), `ARENA_WORKERS` (processor cores to use; all but two if left out), `ARENA_EFFORT` (the most deals to think over, as a multiple of what the Expert uses at the table; 4 if left out), `ARENA_RECORD=0` (keep no record).

It keeps a record of every decision it is asked for, with the move it made, in `arena/games/` (one file a day, ignored by Git). Bids and plays by the other seats show up in the decisions that follow them.

## How it works

- `protocol.ts` reads a decision in any of the arena's three spellings into what a seat can see at our own table (`PlayerView`), and writes the move back. No memory of earlier hands is used.
- `think.ts` asks the Expert bot. Games to 10 are played to the score, fixed-hand games for points. Whatever happens, the move sent is a legal one.
- `pool.ts` shares a batch among worker threads and thinks as deep as the deadline allows: it aims for under half the time given, and plays by rule anything not reached by 70% of it.
- `record.ts` writes down the decisions and moves between answers.
- `session.ts` is the conversation: health, a tournament's announcement (declined where lone defenders or the Canadian rule are on), decisions, one or many. `main.ts` keeps the line up and signs in.
