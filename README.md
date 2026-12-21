# Euchre

Classic four-player euchre on a 3D table in the browser: you and a bot partner against two bots. Standard rules with stick the dealer, played to 10.

There are no hints or commentary during play. After the game, **Review game** grades each of your bids, discards and plays as Great move, Best, Good, Inaccuracy, Mistake or Blunder, much like a chess game review. Moves are judged only on what you could see at the time, never on cards revealed later, so a sound play that happened to lose still grades well.

In the Moves tab, **You · Partner · West · East** switch whose moves are listed, so the bots' bids and plays can be gone through the same way, each judged on what that seat could see; the table then shows that seat's hand face up and turns yours away (or every hand with **Show all hands**). The other seats are analyzed after your own moves and fill in a little later.

Beside each move the review also shows what one of the table's bots would have done in your seat (the bots' own search, run again on that position), how the hand really went (which the grade never uses), and, after a pass, the odds split by which side ends up naming trump. **How to read this review** on the summary spells out what expected points are and where the grade lines fall.

**Retry mistakes** on the review's summary (or **Retry this move** beside any Inaccuracy, Mistake or Blunder of yours) puts that spot back on the table as you saw it: your hand, the bids and the cards played so far. You bid or play again with the game's own buttons and cards and are told at once how the new move rates ("Best move!", "Good: 0.05 below the best", "Still a mistake: 0.34 below the best"), from the values the review already has for every option, so nothing is analyzed again. **Try again**, **Show best** and **Next mistake** go from there; the best move and every option's numbers are only shown once you have found it or asked for it.

**Watch replay** plays the whole game back on the table, with every hand face up (or just yours), and lets you step, scrub, skip between hands and change speed. Face-up hands are laid out upright and overlapped so every card's corner reads. **Why?** beside the grade of one of your moves opens that move in the review. **Play same cards** starts a new match with the same deals.

**Share** makes a link to the finished game (about 300 characters; the whole match is in the link's `#` fragment, so nothing is stored on a server). Whoever opens it can watch the replay, run the review, or play the same cards themselves.

**Settings** has the bot difficulty (Casual, Strong, Expert; a game under way keeps the level it started with), animation speed, pausing after each trick, a four-color deck and sounds. **Stats** keeps your last 100 finished games on this device: win rate, average review accuracy and its trend, how often your calls make it, euchres and loners, and every game with its replay and review. **How to play** has the rules this table uses and the controls; it opens by itself on a first visit.

A card clicked (or a number or bid key pressed) while the bots are still playing waits, lifted out of your hand, and is played when your turn comes if it is legal then; clicking it again takes it back. The result panel after each hand has a box per trick: click one to see the cards played to it. While you sit out your partner's lone hand the bots play at about twice the usual speed. On a large monitor the scores, dialogs, review and replay bar are drawn larger (`--ui-scale`, set from the window's size; 1 up to about 1536×864).

Keyboard: `1`–`5` play the card in that place in your hand (`6` too when discarding), `P` passes, `O` orders up or picks up, `S` `H` `C` `D` name a suit, `A` ticks Go alone, hold `L` for the last trick, `Esc` closes dialogs. In the review `←` `→` step through moves, `↑` `↓` through hands, `M` goes to the next mistake, `H` turns every hand face up and `R` retries your mistakes (in a retry the card and bid keys work as in the game, `R` tries again, `B` shows the best move, `N` or `→` goes to the next mistake and `Esc` goes back to the review); in the replay `Space` plays or pauses.

Everything, bots and analysis included, runs in the browser, so the site is static. After the first visit it also opens offline: a small service worker (`public/sw.js`) keeps the built files, fetching the page itself from the network first so new releases show up on the next visit.

## How the bots and the review work

- **Bots** see only their own seat's view. For each decision they deal the hidden cards many plausible ways (respecting suits players have shown they're out of, the picked-up card, and how players bid), play every option out on each deal with an exact face-up solver, and choose the option with the best average score. Bots use 96 deals per decision. Two things keep that honest:
  - The face-up solver flatters whoever names trump, so a bot only bids when calling beats passing by at least 0.25 expected points. Without that margin the bots' first-seat order-ups were euchred 37% of the time; now it is about 21%, and the bots win 56% of duplicate games against their old selves (240 games, +0.06 points a hand).
  - When several cards are worth the same, a bot plays the natural one, then the cheapest: it no longer throws an ace or overtakes its partner when a nine does as well.
- **The review** replays each hand and scores every option you had at each decision. It deals the hidden cards from your point of view and, after each option, has the rest of the hand bid and played by the same bots you sat with, each knowing only what it has seen (a smaller version of their own search; the last two tricks are solved exactly). So "what if I had passed" is answered by what this partner and these opponents would really have done next. If the bidding would come back round to you, the review assumes you then make your best bid. On seventeen bidding positions checked against full playouts by the table bots, the review's call-versus-pass value is off by 0.14 points on average: 0.11 on the fourteen early in the auction, about what the playouts themselves are good to (with the rule-based bidder it used before it was off by 0.40 there), and 0.30 on three late in a passed-out auction (0.37 before round 2 was read by suit), where the answer leans hardest on reading the passes (`RUN=review-bidding npm run arena`).
- **The hidden cards are dealt from what the bidding says**, as a card counter would: a hand that would have ordered up is an unlikely fit for a player who passed. Three things keep that honest. Round-2 bids are read by seat and suit, because the bots bid "next" the way good players do: against the dealer they name the suit of the turned-down card's colour on little, while the dealer's partner passes with it far more often. Enough candidate deals are drawn that the deals scored are all different hands (after six passes few random deals fit, and the review used to score the same handful over and over, which is where a "makes it 98%" could come from). And no bid is taken as proof: a fiftieth of every bid is treated as saying nothing about the cards, so a hand the model calls impossible is only made unlikely.
- **Sampling is adaptive.** A decision starts with 40 deals and keeps adding 40 at a time until the points given up are clearly on one side of the nearest grade line, up to 160 deals for a play or discard and 400 for a bid. A Mistake or Blunder is never final on fewer than 160 deals. The grade comes straight from the number the review shows ("gave up about 0.21"): nothing is forgiven as noise behind the scenes.
- **Grades** come from the expected hand points a move gave up versus the best option: under 0.03 is Best, under 0.12 Good, under 0.3 Inaccuracy, under 0.6 Mistake, otherwise Blunder. A move with only one legal option is Forced. **Great move** is rare: the move has to be the only good one (every other option at least 0.5 worse) and not the routine one (the simple rule-based player would have done something else).
- **Accuracy** is 100·e^−(L/0.24)^1.5, where L is the expected points you gave up per decision that had a real choice. On that scale random legal play scores about 35, the simple rule-based bot in the high 80s and the table's bots 98 to 99 (single games vary: 18 to 50, 73 to 98 and 97 to 100 in the calibration runs). It never shows 100 if any move was an Inaccuracy or worse. The review also reports points given up in total, split between bidding (with the dealer's discard) and play, and per hand, and the same accuracy for your partner and both opponents.
- **Each option also shows how the hand tends to end** (euchred, one point, march, loner, for either side) and a few facts you knew at the time: who passed, what trump is still out, who showed out of a suit.
- Hands are analyzed in the background while you play the next one, a decision per worker on up to six workers (eight while you wait for the review, never more than the cores less one). Cards that are interchangeable, like K♠ and Q♠ held together, are played out once and share a value.
- The review arrives in stages. Every one of your decisions first gets 40 deals and the review opens at once (about 6 seconds for an 11-hand game analyzed from scratch); grades still too close to call are ringed as "still being checked" and settle in place a few seconds later, and the other seats' accuracy rows fill in last.
- Known limits: the bots' own choices still rest on the face-up solver, which assumes perfect guessing later in the hand; the review's playouts use the bots at reduced strength (12 to 48 deals per decision) to stay fast, and on the checked positions they rate calling about 0.07 points lower than full-strength playouts do. The review reads the bidding as the Expert bots bid whatever level you played, and a figure that settled on its first 40 deals is good to about a quarter of a point and seven or so percentage points.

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

`npm run arena` runs the bot matchups in `scripts/arena.arena.ts` (`ARENA=legacy,margin` picks matchups, `SEEDS` and `FIRST_SEED` size and shard them). The other measurement scripts run by name:

```bash
RUN=review-bidding npm run arena   # review's bidding values against playouts by the table bots
RUN=accuracy npm run arena         # accuracy of random, rule-based and search play; review time per hand
RUN=bid-model npm run arena        # refit the summary of how the bots bid (BOT_BIDDING, BOT_BIDDING_BY_SUIT)
RUN=review-scan npm run arena      # review the bids of a few games and flag numbers that look too sure
RUN=review-audit npm run arena     # one bidding spot: the review against playouts under different readings of the passes
```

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
- `src/ui/share.ts` reads a game link (every visit needs that); `src/ui/shareSheet.ts` is the Share dialog.
- `public/sw.js` with the `offlineManifest` plugin in `vite.config.ts`: offline play. The build writes `sw-manifest.js`, the list of built files the worker keeps. The worker is only registered in production builds.

## Loading and battery

- **What the first deal needs is all that loads first**: the page, the table (`three.js`, in a built file of its own, so a new release of the game doesn't make returning players fetch it again) and the game itself. The analysis, the review and replay screens, Stats and the Share dialog are separate built files, imported in `src/main.ts` (`loadAnalysis`, `loadReviewUi`, `loadStats`, `loadShareSheet`). They are fetched in the background a second or two after the table is up, so the analysis is there when the first hand ends and the screens open without a wait. The service worker's list (`sw-manifest.js`) takes in every file under `assets/`, these and the workers included.
- **The table is only drawn when something on it changes** (`Table3D.invalidate` in `src/table/scene.ts`): while cards move, lift or shake, a frame follows each frame; with everything at rest nothing runs. Anything new that changes what the table shows has to call `invalidate()`.
- **On a phone or tablet the hands are reviewed during play by two workers at most** (`liveWorkers` in `src/main.ts`), not the cores less one: that keeps up with play easily and leaves the fast cores to the table and the bots. A review started from scratch (a shared game, a game from Stats) uses the full pool.
- `index.html` carries its own few lines of CSS for the "Setting the table" notice shown until the first frame. An address that isn't the game gets `public/404.html`.

## Deploy

`vercel.json` builds with `npm run build` and serves `dist/`. No environment variables or server functions are needed. Deploy with `vercel --prod`.
