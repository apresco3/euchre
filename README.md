# Euchre

Classic four-player euchre on a 3D table in the browser: you and a bot partner against two bots. Standard rules with stick the dealer, played to 10.

There are no hints or commentary during play. After the game, **Review game** grades each of your bids, discards and plays as Great move, Best, Good, Inaccuracy, Mistake or Blunder, much like a chess game review. Moves are judged only on what you could see at the time, never on cards revealed later, so a sound play that happened to lose still grades well.

In the Moves tab, **You · Partner · West · East** switch whose moves are listed, so the bots' bids and plays can be gone through the same way, each judged on what that seat could see; the table turns so that you sit in that player's chair: their hand is the face-up one in front of you, their left-hand opponent is on your left and their partner across, and the name tags, bid bubbles, trick piles and kitty turn with it (every hand is face up with **Show all hands**; **You** turns it back). The other seats are analyzed after your own moves and fill in hand by hand, your place in the list kept as they arrive.

Beside each move the review also shows what one of the table's bots would have done in your seat (the bots' own search, run again on that position), how the hand really went (which the grade never uses), and, after a pass, the odds split by which side ends up naming trump. **How to read this review** on the summary spells out what expected points are and where the grade lines fall.

**Retry mistakes** on the review's summary (or **Retry this move** beside any Inaccuracy, Mistake or Blunder of yours) puts that spot back on the table as you saw it: your hand, the bids and the cards played so far. You bid or play again with the game's own buttons and cards and are told at once how the new move rates ("Best move!", "Good: 0.05 below the best", "Not the best: 0.34 below it"; a move tried afresh is not given a grade name), from the values the review already has for every option, so nothing is analyzed again. **Try again**, **Show best** and **Next mistake** go from there; the best move and every option's numbers are only shown once you have found it or asked for it. With the seat switcher on Partner, West or East, **Retry this move** is offered on that player's Inaccuracies, Mistakes and Blunders too: the table is already turned to their chair, the move is made from there (a bid prompt reads "As West: order the Q♣ up to East (partner)?") and the walk goes on through that seat's mistakes. **Retry mistakes** on the summary is always your own.

**Practice** (the target in the menu; in Settings on a phone held upright; also from Stats and the end-of-game panel) is a set of puzzles in the manner of chess puzzles. Each is one decision of yours as South (a bid, the dealer's discard, a lead, a card to follow with) where one move is clearly best and the routine move is not it. The spot is put on the table as you would have seen it and you make the move with the game's own buttons and cards; you are told at once whether it was the best ("Correct!", or for a move short of the best "Close: right idea, but there's a stronger bid", "Not quite: that works, but there's a stronger card", "Not the best lead here", with how many expected points short it is and a pointer that doesn't give the answer away; a wrong answer is never graded Mistake or Blunder), and once you have found it or asked for it, why, with every option's expected points and odds. **Try again**, **Show answer** and **Next puzzle** go from there. **Daily puzzle**, at the top of the Practice sheet, is one puzzle of the pack for each calendar day (your own local date), the same one for everybody with no server: the days are counted from 1 January 2026 and each run of as many days as the pack has puzzles goes through the whole pack once, in an order shuffled from the run's number, so none comes back before every other has had its day (`src/puzzles/daily.ts`; a new pack changes the order from then on). The first answer of the day is the day's result (solved first try, or missed); the sheet shows it with the days solved in a row, and **Share result** copies a line such as "Euchre Room daily · Dec 21 · solved first try 🔥 3" with the game's address (the system share sheet on a phone). The days are kept in `localStorage` (`euchre.daily`) and are not touched by Reset practice progress. The puzzles come from two places: a pack found in games between the bots, in six kinds (Bidding, Loners, Discards, Leads, Defence, Making it) and three levels, and your own Mistakes and Blunders from finished games (kept when a game is reviewed; games never reviewed are looked through in the background when Practice opens). While a puzzle from the pack is up the box in the corner is titled Tricks and counts the tricks each side has taken (such a puzzle has no match score); one of your own mistakes shows the match score it was played at, as the game did. The facts beside it say when your side needs every trick that is left. **Puzzle Rush**, under Today on the Practice sheet, runs the pack as a score game: puzzles come easy first and harder as you go (by level, then by how far the usual move is behind, in small shuffled bands), each answer is judged at once (a green flash, or a strike), and three strikes end the run. **Rush · 3 minutes** has a clock; **Survival** has none. The end screen has your score, your best on this device (`euchre.rush`), the puzzles you missed with **Review** (the Practice answer view, nothing counted), **Play again** and **Share** ("Euchre Room Puzzle Rush: 14 🔥"). A Rush never touches the practice rating or streak (`src/puzzles/rush.ts`, `rushStore.ts`, `src/ui/rush.ts`). With online features on, the daily puzzle posts its first result (with the time taken) once you are signed in, and today's board shows under the result and in the Practice sheet's Today row. **Reset practice progress** on the Practice sheet puts the rating back to 1200 and forgets every result, keeping the puzzles from your own games. Only your first move at a puzzle counts: it moves your rating (1200 to start; an Easy puzzle is rated 1000, Medium 1250, Hard 1500) and your streak, and Stats shows the share solved at the first move for each kind.

**Watch replay** plays the whole game back on the table, with every hand face up (or just yours), and lets you step, scrub, skip between hands and change speed. Face-up hands are laid out to be read: upright, larger than the face-down fans (larger still on a phone, where the table is small), partner's in a row and West's and East's in columns that show every card's rank and suit, with their name tags and bid bubbles moved to the columns' ends. **Why?** beside the grade of one of your moves opens that move in the review. **Play same cards** starts a new match with the same deals.

**Share** makes a link to the finished game (about 300 characters; the whole match is in the link's `#` fragment, so nothing is stored on a server). The link also says which bots the game was played against (`&l=c`, `s` or `e`), so the review of a shared game reads the table as it was and the panel says "Casual bots"; a link made before that was added has none and its bots are taken for Experts. Whoever opens it can watch the replay, run the review, or play the same cards themselves.

**Settings** has the bot difficulty (Casual, Strong, Expert; a game under way keeps the level it started with), animation speed, pausing after each trick, playing your last card for you, a four-color deck and sounds. **Stats** keeps your last 100 finished games on this device: win rate, average review accuracy and its trend, how often your calls make it, euchres and loners, how Practice is going (rating, puzzles solved, and the share solved at the first move for each kind of decision), and every game with its replay and review. **How to play** has the rules this table uses and the controls; it opens by itself on a first visit.

A card clicked (or a number or bid key pressed) while the bots are still playing waits, lifted out of your hand, and is played when your turn comes if it is legal then; clicking it again takes it back. The result panel after each hand has a box per trick: click one to see the cards played to it. While you sit out your partner's lone hand the bots play at about twice the usual speed. On a large monitor the scores, dialogs, review and replay bar are drawn larger (`--ui-scale`, set from the window's size; 1 up to about 1536×864).

Keyboard: `1`–`5` play the card in that place in your hand (`6` too when discarding), `P` passes, `O` orders up or picks up, `S` `H` `C` `D` name a suit, `A` ticks Go alone, hold `L` for the last trick, `Esc` closes dialogs. In the review `←` `→` step through moves, `↑` `↓` through hands, `M` goes to the next mistake, `H` turns every hand face up and `R` retries your mistakes (in a retry the card and bid keys work as in the game, `R` tries again, `B` shows the best move, `N` or `→` goes to the next mistake and `Esc` goes back to the review); in the replay `Space` plays or pauses. A practice puzzle takes the same keys as a retry: the card and bid keys, `R` to try again, `B` for the answer, `N` or `→` for the next puzzle (skipping one not yet answered, which isn't counted) and `Esc` to leave.

Everything, bots and analysis included, runs in the browser, so the site is static. After the first visit it also opens offline: a small service worker (`public/sw.js`) keeps the built files, fetching the page itself from the network first so new releases show up on the next visit.

## How the bots and the review work

- **Bots** see only their own seat's view. For each decision they deal the hidden cards many plausible ways (respecting suits players have shown they're out of, the picked-up card, and how players bid), play every option out on each deal with an exact face-up solver, and choose the option with the best average score. The Expert bots use 96 deals per decision. Three things keep that honest:
  - The face-up solver flatters whoever names trump, so a bot only bids when calling beats passing by at least 0.25 expected points. Without that margin the bots' first-seat order-ups were euchred 37% of the time; now it is about 21%, and the bots win 56% of duplicate games against their old selves (240 games, +0.06 points a hand).
  - When several cards are worth the same, a bot plays the natural one, then the cheapest: it no longer throws an ace or overtakes its partner when a nine does as well.
  - The Expert bots deal the hidden cards as a card counter would. Round-2 bids are read by seat and suit (the same reading the review uses), and the cards the others have played count too, not only the suits they have shown out of: a defender who threw off rather than trump the makers' winner is probably out of trump, one who followed with a king and lost had nothing lower, a leader who did not lead an ace probably holds none. How often the bots make each kind of play in each situation is counted from their own games (`PLAY_MODEL` in `src/ai/playmodel.ts`, 4,500 hands; trumping in when last to play and able: 99.5%; leading an off-suit ace when a defender holds one and no trump: 82 to 93%), and a tenth of every play is taken to say nothing. On duplicate hands (each deal played both ways round) this Expert scores +0.012 ± 0.007 points a hand against the Expert before it (6,300 deals), and wins 50.4% ± 1.3% of 540 duplicate games: a small edge at best, about a tenth more time per card. Reading round 2 by suit alone measured +0.016 ± 0.010 (3,600 deals) and the cards played another +0.009 ± 0.008 (5,400).
  - The 0.25 margin was checked seat by seat against playouts (`RUN=margin-fit`, 580 close bids, 24 deals each played out by the bots after the call and after the pass): calling breaks even at a search edge of 0.26 first to speak and 0.16 for the dealer's partner (each good to about 0.05), and going alone is, if anything, slightly underrated by the search (by 0.09 ± 0.05). Nothing there was worth changing; `callMargins` in the search options takes a margin per seat should that be tried.
- **The three levels are three kinds of player**, not one bot at three depths (`BOT_LEVELS` in `src/ai/search.ts`). Expert is the bot above. Strong is a sound club player: it reads the bidding the plain way (a pass means a weak hand, whatever the suit), notices who is out of what but draws nothing more from the cards played, bids on 32 deals and never on a hopeless hand, plays on 16 and now and then misjudges a close card. Casual plays by feel: its hand count overrates side aces and kings and forgets who gets the turned-up card, so it calls on thin trump, and half its cards are played by habit (ace first, else lowest; win cheaply, never over partner). Slips are always small ones: a card that looks a tenth of a point worse than the best is played now and then, one a point worse practically never, which is how people err. In 640 duplicate games each, Expert beats Strong 60% ± 1.4 and Casual 77% ± 1.4, Strong beats Casual 61% ± 1.6, and Casual beats the rule-based player 61% ± 1.6. Casual is euchred on about 20% of its calls, Strong 14–21%, Expert 10–15%. The review reads Strong's and Casual's card play from tables counted from their own play (`STRONG_PLAY_MODEL`, `CASUAL_PLAY_MODEL`).
- **The review** replays each hand and scores every option you had at each decision. It deals the hidden cards from your point of view and, after each option, has the rest of the hand bid and played by the same bots you sat with, each knowing only what it has seen (a smaller version of their own search; the last two tricks are solved exactly). So "what if I had passed" is answered by what this partner and these opponents would really have done next. If the bidding would come back round to you, the review assumes you then make your best bid. On seventeen bidding positions checked against full playouts by the table bots, the review's call-versus-pass value is off by 0.14 points on average: 0.11 on the fourteen early in the auction, about what the playouts themselves are good to (with the rule-based bidder it used before it was off by 0.40 there), and 0.30 on three late in a passed-out auction (0.37 before round 2 was read by suit), where the answer leans hardest on reading the passes (`RUN=review-bidding npm run arena`).
- **The hidden cards are dealt from what the bidding says**, as a card counter would: a hand that would have ordered up is an unlikely fit for a player who passed. Three things keep that honest. Round-2 bids are read by seat and suit, because the bots bid "next" the way good players do: against the dealer they name the suit of the turned-down card's colour on little, while the dealer's partner passes with it far more often. Enough candidate deals are drawn that the deals scored are all different hands (after six passes few random deals fit, and the review used to score the same handful over and over, which is where a "makes it 98%" could come from). And no bid is taken as proof: a fiftieth of every bid is treated as saying nothing about the cards, so a hand the model calls impossible is only made unlikely. Once cards are on the table they are read the same way, as the Expert bots read them (see above), so a play an Expert makes on such a reading is not marked down by a review that knew less than the bot did.
- **Sampling is adaptive.** A decision starts with 40 deals and keeps adding 40 at a time until the points given up are clearly on one side of the nearest grade line, up to 160 deals for a play or discard and 400 for a bid. A Mistake or Blunder is never final on fewer than 160 deals. The grade comes straight from the number the review shows ("gave up about 0.21"): nothing is forgiven as noise behind the scenes.
- **Grades** come from the expected hand points a move gave up versus the best option: under 0.03 is Best, under 0.12 Good, under 0.3 Inaccuracy, under 0.6 Mistake, otherwise Blunder. A move with only one legal option is Forced. **Great move** is rare: the move has to be the only good one (every other option at least 0.5 worse) and not the routine one (the simple rule-based player would have done something else).
- **Accuracy** is 100·e^−(L/0.24)^1.5, where L is the expected points you gave up per decision that had a real choice. On that scale random legal play scores about 35, the simple rule-based bot in the high 80s and the table's bots 98 to 99 (single games vary: 18 to 50, 73 to 98 and 97 to 100 in the calibration runs). It never shows 100 if any move was an Inaccuracy or worse. The review also reports points given up in total, split between bidding (with the dealer's discard) and play, and per hand, and the same accuracy for your partner and both opponents.
- **Each option also shows how the hand tends to end** (euchred, one point, march, loner, for either side) and a few facts you knew at the time: who passed, what trump is still out, who showed out of a suit.
- Hands are analyzed in the background while you play the next one, a decision per worker on up to six workers (eight while you wait for the review, never more than the cores less one). Cards that are interchangeable, like K♠ and Q♠ held together, are played out once and share a value.
- The review arrives in stages. Every one of your decisions first gets 40 deals and the review opens at once (about 3 seconds on eight workers for an 11-hand game analyzed from scratch); grades still too close to call are ringed as "still being checked" and settle in place a few seconds later. The other seats then get a quick first look (24 deals) hand by hand, so their moves appear in the Moves tab a hand at a time, the close ones settling after; their accuracy rows show once every hand has had its first look (about 15 seconds in all for that game).
- Known limits: the bots' own choices still rest on the face-up solver, which assumes perfect guessing later in the hand; the review's playouts use the bots at reduced strength (12 to 48 deals per decision) to stay fast, and on the checked positions they rate calling about 0.07 points lower than full-strength playouts do. Told the level of the bots (`AnalysisOptions.level`, `MatchAnalysis.setLevel`), the review reads their bids and plays as that level makes them and plays the rest of each hand out with those bots; not told, it takes everyone for an Expert. A figure that settled on its first 40 deals is good to about a quarter of a point and seven or so percentage points.

## How the practice puzzles are made

- **The pack** (`src/puzzles/pack.json`) is built once, by hand, with `node src/puzzles/generate.mjs` (below); the app only reads it. Expert bots play a hand in every seat. At each decision where the bot's own search rates its move clearly above what the simple rule-based player would do, and at bids the search found close, that routine move is reviewed with the review's honest playouts (the spot is turned round the table so that the player to move sits South): first on 32 deals, then, if it looks at least 0.22 expected points behind the best option, again on fresh deals (so a spot isn't kept for the luck that got it through the first look), 120 at a time up to 480 for a card and 360 for a bid.
- **A spot becomes a puzzle** when, on at least 240 of those fresh deals, the best move beats the routine one by 0.3 expected points or more, by at least 0.2 even two standard errors down, and no other option sits in the grey zone between "as good as the best" (within 0.03, which counts as right) and clearly worse (0.12 or more behind). So there is one answer, or a few that are the same move in all but name.
- **Level** is a rule of thumb: the smaller the gap, the less wrong the routine move looks. Easy when the routine move is 0.7 or more behind, Medium from 0.45, Hard below that or whenever the Expert bot's own search missed the best move too. **Kind**: Loners is any decision about going alone and any card in a lone hand; Leads is being on lead; Defence and Making it are following to a trick when the opponents or your side called.
- **Choosing the pack**: from everything found, the clearest answers first, taken in turn from each kind and level so that no one kind crowds out the rest (no kind is more than a quarter of the pack), and one puzzle a deal. The pack has 154: Bidding 30, Loners 33, Leads 28, Making it 32, Defence 21, Discards 10; 50 Easy, 53 Medium, 51 Hard. It is in order of level, the kinds taking turns, and "All puzzles" goes through it in that order: first the ones not yet answered, then the ones last got wrong, then round again.
- **Your own mistakes** are the decisions the review graded Mistake or Blunder (0.3 or more given up, which it only calls on 160 deals or more). The puzzle carries the review's values, so nothing is analyzed again when it is played, and the match score when its hand was dealt (`PuzzleData.score`; mistakes kept before that was added have none and show the trick count alone). Sixty are kept, newest first.
- A puzzle is stored small: the seed of its deal, the moves up to the decision, and each option's value and outcome odds (`src/puzzles/puzzle.ts`). Its position is rebuilt by replaying those moves, and it is shown and judged by the same code as the review's Retry (`src/ui/spot.ts`).
- Known limits: the values are the review's, with its limits (below); the level is a rule of thumb, not measured on players; the other three players are taken to be Expert bots whatever difficulty you play at; the best move is the one worth most points in that hand, whatever the match score (one of your own mistakes shows the score, but is judged the same way).

`src/ai/search.ts` exports `BOT_LEVELS` (casual, strong, expert), which the difficulty setting picks from; expert is the default. The level is saved with a match in progress and shown with the final score.

## Develop

Needs Node 20 or newer.

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run build    # type-check and build into dist/
npm run arena    # slow bot-vs-bot matches (a few minutes)
```

The practice pack is rebuilt with a plain Node script (it loads the TypeScript through Vite; no test runner):

```bash
node src/puzzles/generate.mjs scan 60000 400 found-a.jsonl   # play hands 60000..60399, one JSON line per puzzle found; slow
node src/puzzles/generate.mjs pack found-*.jsonl --size 54    # choose the pack and write src/puzzles/pack.json
```

`scan` takes a first seed and a count, so several can run side by side over different seeds, and an optional last word: `cards` looks only at discards and plays and `discards` only at the dealer's discard (bids take most of the time and turn up most of the puzzles, so a scan of the cards alone fills in the other kinds). The first pack (56 puzzles) was chosen from 134 found in about 1,400 hands: 770 decisions were reviewed, 260 of them got the full check, and half of those passed; a second round of scans over fresh seeds (general scans plus discard-only ones) brought the candidates to 319, the 160 chosen were all checked again on fresh deals with the current engine, and the 6 whose margin fell below 0.2 there were dropped, leaving the 154 that ship. A full scan finds a puzzle every two or three hands at around a minute of one core a hand; dealer's discards the rule-based player gets clearly wrong are rare (two in 500 hands).

`npm run arena` runs the bot matchups in `scripts/arena.arena.ts` (`ARENA=legacy,margin` picks matchups, `SEEDS` and `FIRST_SEED` size and shard them). The other measurement scripts run by name:

```bash
RUN=review-bidding npm run arena   # review's bidding values against playouts by the table bots
RUN=accuracy npm run arena         # accuracy of random, rule-based and search play; review time per hand (TABLE=casual|strong for those tables)
RUN=play-floor npm run arena       # how well a play model fits a bot (WHO=casual MODEL=casual)
RUN=bid-calibration npm run arena  # bid reading calibration by level (LEVEL=casual|strong)
RUN=bid-model npm run arena        # refit the summary of how the bots bid (BOT_BIDDING, BOT_BIDDING_BY_SUIT)
RUN=review-scan npm run arena      # review the bids of a few games and flag numbers that look too sure
RUN=review-audit npm run arena     # one bidding spot: the review against playouts under different readings of the passes
RUN=duel A=expert B=strong npm run arena    # two bots on the same deals, each played both ways: points per hand with an error bar
RUN=matches A=expert B=strong npm run arena # whole duplicate matches: win rate with an error bar
RUN=play-model npm run arena       # recount how the bots play their cards (PLAY_MODEL)
RUN=margin-fit npm run arena       # how much the face-up search flatters a call, seat by seat
```

`A` and `B` are a level, `rules`, `random`, `plain` (the Expert before it read round 2 by suit and the cards played) or search options as JSON laid over the Expert's. `SHARDS=9 SEEDS=500 RUN=duel A=expert B=plain sh scripts/shards.sh` runs a script in parallel processes and adds up their results (keep a shard under the half-hour test limit); `node scripts/margin-fit.mjs` reads the rows `RUN=margin-fit` prints.

Dev URL options: `?autoplay` lets a bot play your seat and skips hand-result panels; `?speed=0.2` speeds up animations.

## Code map

- `src/engine/`: rules (cards, hand, match), seeded shuffles (the first dealer comes from the seed too), and the per-seat view.
- `src/ai/`: rule-based bot, hidden-card sampler, face-up solver, search bot, bot worker, and the honest playouts the review uses (`rollout.ts`).
- `src/analysis/`: post-game analysis (`analyze.ts`), the facts shown with each decision (`reasons.ts`), and the worker pool that runs it (`client.ts`, `analysis.worker.ts`).
- `scripts/`: bot matchups and the measurements behind the numbers above.
- `src/table/`: three.js scene, card art and card layout.
- `src/ui/`: HTML overlay (scores, bids, results), settings, the Stats and How to play sheets, the review screen and the replay viewer.
- `src/engine/record.ts`: packs a finished match into a short URL-safe string (one character per move) and checks every move when unpacking.
- `src/engine/timeline.ts`: rebuilds every moment of a match from its seed and actions, for replay and review.
- `src/game/`: the game loop (`controller.ts`), the saved match in progress (`save.ts`) and the history of finished games behind Stats (`history.ts`).
- The review's Retry lives in `src/ui/review.ts` (`startRetry` and what follows): it borrows the table and the HUD's bid prompt, and `src/main.ts` passes clicks on cards to the screen that is open (`Overlay.cardClicked`).
- `src/ui/spot.ts`: a decision put back on the table to be made again (`SpotTable`: the position as the player saw it, the bid prompt or the playable cards, the move laid out) and how a move compares with the best (`verdictOf`). The review's Retry and Practice both use it.
- `src/puzzles/`: the practice pack (`pack.json`), how a puzzle is stored and rebuilt (`puzzle.ts`, `types.ts`), what Practice remembers in `localStorage` (`store.ts`: rating, streak, results, your own mistakes), the daily puzzle (`daily.ts`), the look through your finished games (`mine.ts`), and the pack's generator (`generate.ts`, run by `generate.mjs`). `src/ui/practice.ts` is the sheet where a set is picked and the puzzle screen.
- `src/ui/share.ts` reads a game link (every visit needs that); `src/ui/shareSheet.ts` is the Share dialog.
- `src/online/` and `supabase/`: accounts and sync, friend tables, watching a game live and the daily leaderboard's calls; built in only when Supabase is connected (see Online features below). `scripts/secretGuard.ts` keeps server secrets out of the build.
- `public/sw.js` with the `offlineManifest` plugin in `vite.config.ts`: offline play. The build writes `sw-manifest.js`, the list of built files the worker keeps. The worker is only registered in production builds.

## Loading and battery

- **What the first deal needs is all that loads first**: the page, the table (`three.js`, in a built file of its own, so a new release of the game doesn't make returning players fetch it again) and the game itself. The analysis, the review and replay screens, Stats, Practice (with its pack) and the Share dialog are separate built files, imported in `src/main.ts` (`loadAnalysis`, `loadReviewUi`, `loadStats`, `loadPractice`, `loadShareSheet`). They are fetched in the background a second or two after the table is up, so the analysis is there when the first hand ends and the screens open without a wait. The service worker's list (`sw-manifest.js`) takes in every file under `assets/`, these and the workers included.
- **The table is only drawn when something on it changes** (`Table3D.invalidate` in `src/table/scene.ts`): while cards move, lift or shake, a frame follows each frame; with everything at rest nothing runs. Anything new that changes what the table shows has to call `invalidate()`.
- **On a phone or tablet the hands are reviewed during play by two workers at most** (`liveWorkers` in `src/main.ts`), not the cores less one: that keeps up with play easily and leaves the fast cores to the table and the bots. A review started from scratch (a shared game, a game from Stats) uses the full pool.
- `index.html` carries its own few lines of CSS for the "Setting the table" notice shown until the first frame. An address that isn't the game gets `public/404.html`.

## Deploy

`vercel.json` builds with `npm run build` and serves `dist/`. The game itself needs no environment variables or server functions. Deploy with `vercel --prod`.

The online features below are built in only when the build's environment has the public Supabase address and key (`NEXT_PUBLIC_SUPABASE_URL` with `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or `NEXT_PUBLIC_SUPABASE_ANON_KEY`; the same names with `VITE_` in place of `NEXT_PUBLIC_` also work). Without them the site is exactly the offline, single-player game: no Online button, and none of the online code or the Supabase client is in the build.

## Online features

With Supabase connected, the header gets an **Online** button (it is in Settings on a phone held upright):

- **Accounts.** Sign in with an emailed link or with Google. Your finished games, practice progress and settings then follow you to every device you sign in on. The device's own copy stays the one the game reads and writes, so nothing changes offline; a sync folds the two sides together whenever there is a connection (when you sign in, when the tab comes back into view, and shortly after anything is stored). Stats shows the merged history.
- **Play with friends.** **Create a table** gives a six-character code and a link. Up to four people sit down (no account needed: a friend who isn't signed in joins as a guest); bots of the level the host picks take the empty chairs, and cover for anyone who drops out. After the match everyone gets the usual result screen, with the review and replay of their own play, and the game goes into their history.
- **Share live.** A switch in the Online sheet (and a button at a friend table) gives a link that lets people watch your game from your seat, with a delay of your choosing (none, 15 s, 30 s, 1 min). Watchers can't act.
- **Daily puzzle leaderboard.** `src/online/api.ts` has `submitDaily(dateKey, solvedFirstTry, ms)`, `dailyBoard(dateKey)` and `mountDailyBoard(element, dateKey)` for the daily puzzle to use. They answer "not available" at once when the online features are off, and fetch the online code only when called.

### Setting it up (once)

1. **Connect Supabase to the Vercel project.** Vercel dashboard → the project → Storage → Supabase (Vercel Marketplace) → create or link a project, for Production, Preview and Development. That sets the environment variables; nothing has to be copied by hand.
2. **Create the tables.** Either paste the whole of `supabase/migrations/20261221000000_online.sql` into the Supabase dashboard's SQL editor and run it once, or from this folder:
   ```bash
   npx supabase login
   npx supabase link --project-ref <the project ref, SUPABASE_PROJECT_REF in Vercel>
   npx supabase db push
   ```
3. **Set where sign-ins come back to.** Supabase dashboard → Authentication → URL Configuration: Site URL `https://euchre-room.vercel.app`, and under Redirect URLs add `https://euchre-room.vercel.app/**` and `http://localhost:5173/**` (add `https://*-<your-vercel-team>.vercel.app/**` if sign-in should work on preview deployments).
4. **Let friends join without an account (recommended).** Authentication → Sign In / Providers → turn on **Allow anonymous sign-ins**. With it off, everyone at a table has to sign in first. Supabase suggests turning on CAPTCHA (Authentication → Attack Protection) for sites that allow anonymous sign-ins; the built-in rate limit is 30 new guests an hour per address.
5. **Google sign-in (optional).** In Google Cloud Console → APIs & Services → Credentials, create an OAuth client ID of type *Web application* with the authorized redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`. Then Supabase dashboard → Authentication → Sign In / Providers → Google: turn it on and paste the client ID and secret. Until this is done the "Continue with Google" button answers that the provider isn't enabled; the emailed link works without it.
6. **Email.** Magic links work out of the box through Supabase's built-in mail sender, which is limited to a few emails an hour and meant for trying things out. For real use, add your own SMTP sender under Authentication → Emails. The Online sheet hides the email box for now (`EMAIL_SIGN_IN` in `src/online/config.ts`), so sign-in is Google only; set it to `true` once a sender such as Resend on your own domain is connected.
7. **Redeploy** so a build runs with the new environment variables.

Realtime needs no setup: the migration adds the tables to the `supabase_realtime` publication, and watching uses Realtime's public broadcast channels, which are on by default (Realtime → Settings → "Allow public access").

There are no Edge Functions and no server code: the browser talks to Supabase with the publishable key and the signed-in user's token, and the row level security policies in the migration are the whole access model.

### Which keys reach the browser

Only the public address and the publishable (anon) key. Vercel's Supabase integration also puts server secrets in the build's environment (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `POSTGRES_*`), so the build (`vite.config.ts` with `scripts/secretGuard.ts`):

- reads the two public values by name and nothing else (no `envPrefix` is widened; `SUPABASE_URL` and `SUPABASE_ANON_KEY` without a public prefix are ignored);
- refuses to build if the "public" key is in fact a secret one (an `sb_secret_` key or a JWT with the `service_role` role);
- fails the build if the value of any of those secrets appears in any built file.

`src/online/secretGuard.test.ts` covers all three.

### How a friend table keeps cards hidden

Every deal comes from the match's seed, so whoever knows the seed can work out every hand. The seed therefore stays in one place: **the host's browser runs the game** (the real match, the bots, and the check of every move against `legalActions`), and keeps the seed and the moves in a row only the host can read (`table_secrets`), so the host can reload and carry on. Everyone else receives:

- the **public state** (`tables.state`): the upcard, bids, cards played, tricks and scores, which is what a person standing at the table could see. A dealer's discard is not in it;
- **their own five cards** (`table_hands`), in a row that row level security lets only that player read (and the host, who dealt it).

A player asks for a move by adding a row to `table_intents`; the database stamps it with who asked, so nobody can move for someone else, and the host ignores anything out of turn, stale or illegal. A player's browser never holds another player's cards, so there is nothing in its memory or its network traffic to peek at. Its table draws the face-down cards with made-up identities and swaps them invisibly as cards are shown (`imagine` in `src/online/protocol.ts`). When the match ends the host publishes the seed, which is what lets everyone replay and review the game.

What this does not protect against, said plainly:

- **The host can cheat.** The host's browser holds every hand; a host who opens the developer tools can read them. Play with a host you trust. Removing this would need the dealing and the bots to run on a server (a Supabase Edge Function holding the seed), which this version doesn't have.
- **The host has to stay.** If the host closes the tab the table waits for them; nobody else can take over, because nobody else may know the cards. A bot makes the moves of any other player who has been away for 20 seconds (or who runs past the host's time limit for a move), and they pick their seat back up when they return.
- **Anyone with the table's code can sit in an empty seat**, also mid-game (they take over from the bot at its next turn). Codes are six characters from 31, drawn by the database.
- **Share live shows your hand** to whoever has your link. If a watcher is in touch with the other players at your table, your cards are out. The delay is applied by the sharer's browser before anything is sent, so a watcher's browser doesn't hold the present position.
- **The daily leaderboard takes the browser's word** for the result. It is a friendly board, not a tamper-proof one. A player's first result for a day stands.

### How sync merges

`src/online/merge.ts` (tested in `merge.test.ts`): the history is the union of both sides (a game is told apart by its record; the better review accuracy is kept; clearing the history clears it on every device). Practice progress and settings are merged three ways against the copy both sides agreed on at the last sync, so two devices' puzzle counts and rating changes add up rather than one overwriting the other, and a setting changed on one device doesn't undo a different setting changed on another. Guests aren't synced.

### Developing the online part

```bash
npx supabase start                 # a local Supabase stack in Docker
npx supabase db reset              # applies supabase/migrations
npx supabase status -o env         # prints API_URL and ANON_KEY
# .env.local (never committed):
#   VITE_SUPABASE_URL=http://127.0.0.1:54321
#   VITE_SUPABASE_ANON_KEY=<ANON_KEY from the line above>
npm run dev
node scripts/online-rls-check.mjs  # three guests try what they should and shouldn't be able to do
npx supabase stop
```

Two players on one machine: open `http://localhost:5173` in one tab and `http://127.0.0.1:5173` in another (different origins, so different sign-ins). Emails from the local stack land in Mailpit at `http://127.0.0.1:54324`. `?autoplay` also plays your seat at a friend table (random legal moves) and skips the result panels.

Code: `src/online/config.ts` (the on/off switch, in the first download), `protocol.ts` (the table's rules and messages, no network), `host.ts` (the host's loop), `session.ts` and `tables.ts` (a player's place at a table, and its rows), `live.ts` (watching), `auth.ts`, `sync.ts` and `merge.ts`, `daily.ts`, and the screens in `src/online/ui/` (`liveTable.ts` draws a game from what one seat may see). `src/main.ts` fetches all of it as one separate file, only when it is first needed.
