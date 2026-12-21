# Euchre

Classic four-player euchre on a 3D table in the browser: you and a bot partner against two bots. Standard rules with stick the dealer, played to 10.

There are no hints or commentary during play. After the game, **Review game** grades each of your bids, discards and plays as Great move, Best, Good, Inaccuracy, Mistake or Blunder, much like a chess game review. Moves are judged only on what you could see at the time, never on cards revealed later, so a sound play that happened to lose still grades well.

**Watch replay** plays the whole game back on the table, with every hand face up (or just yours), and lets you step, scrub, skip between hands and change speed. **Play same cards** starts a new match with the same deals.

**Share** makes a link to the finished game (about 300 characters; the whole match is in the link's `#` fragment, so nothing is stored on a server). Whoever opens it can watch the replay, run the review, or play the same cards themselves.

Everything, bots and analysis included, runs in the browser, so the site is static.

## How the bots and the review work

- **Bots** see only their own seat's view. For each decision they deal the hidden cards many plausible ways (respecting suits players have shown they're out of, the picked-up card, and how players bid), play every option out on each deal with an exact face-up solver, and choose the option with the best average score. Bots use 96 deals per decision. Two things keep that honest:
  - The face-up solver flatters whoever names trump, so a bot only bids when calling beats passing by at least 0.25 expected points. Without that margin the bots' first-seat order-ups were euchred 37% of the time; now it is about 21%, and the bots win 56% of duplicate games against their old selves (240 games, +0.06 points a hand).
  - When several cards are worth the same, a bot plays the natural one, then the cheapest: it no longer throws an ace or overtakes its partner when a nine does as well.
- **The review** replays each hand and scores every option you had at each decision. It deals the hidden cards from your point of view and, after each option, has the rest of the hand bid and played by the same bots you sat with, each knowing only what it has seen (a smaller version of their own search; the last two tricks are solved exactly). So "what if I had passed" is answered by what this partner and these opponents would really have done next. If the bidding would come back round to you, the review assumes you then make your best bid. On fourteen bidding positions checked against full playouts by the table bots, the review's call-versus-pass value is off by 0.10 points on average, about what the playouts themselves are good to; with the rule-based bidder it used before it was off by 0.40 (`RUN=review-bidding npm run arena`).
- **Sampling is adaptive.** A decision starts with 40 deals and keeps adding 40 at a time until the points given up are clearly on one side of the nearest grade line, up to 160 deals for a play or discard and 400 for a bid. The grade comes straight from the number the review shows ("gave up about 0.21"): nothing is forgiven as noise behind the scenes.
- **Grades** come from the expected hand points a move gave up versus the best option: under 0.03 is Best, under 0.12 Good, under 0.3 Inaccuracy, under 0.6 Mistake, otherwise Blunder. A move with only one legal option is Forced. **Great move** is rare: the move has to be the only good one (every other option at least 0.5 worse) and not the routine one (the simple rule-based player would have done something else).
- **Accuracy** is 100·e^−(L/0.24)^1.5, where L is the expected points you gave up per decision that had a real choice. On that scale random legal play scores about 30, the simple rule-based bot in the mid 80s and the table's bots 98 to 99 (single games vary: 17 to 43, 75 to 97 and 97 to 100 in the calibration runs). It never shows 100 if any move was an Inaccuracy or worse. The review also reports points given up in total, split between bidding (with the dealer's discard) and play, and per hand, and the same accuracy for your partner and both opponents.
- **Each option also shows how the hand tends to end** (euchred, one point, march, loner, for either side) and a few facts you knew at the time: who passed, what trump is still out, who showed out of a suit.
- Hands are analyzed in the background while you play the next one, a decision per worker on up to six workers. One hand's worth of your own decisions takes about 10 seconds of one core (a close bid alone can take 20); with every seat reviewed on six workers, a whole eight-hand game took 29 seconds from scratch on a 10-core laptop.
- Known limits: the bots' own choices still rest on the face-up solver, which assumes perfect guessing later in the hand; the review's playouts use the bots at reduced strength (12 to 48 deals per decision) to stay fast, and on the checked positions they rate calling about 0.07 points lower than full-strength playouts do.

`src/ai/search.ts` exports `BOT_LEVELS` (casual, strong, expert) for a difficulty setting; the table plays expert.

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
RUN=bid-model npm run arena        # refit the summary of how the bots bid (BOT_BIDDING)
```

Dev URL options: `?autoplay` lets a bot play your seat and skips hand-result panels; `?speed=0.2` speeds up animations.

## Code map

- `src/engine/`: rules (cards, hand, match), seeded shuffles (the first dealer comes from the seed too), and the per-seat view.
- `src/ai/`: rule-based bot, hidden-card sampler, face-up solver, search bot, bot worker, and the honest playouts the review uses (`rollout.ts`).
- `src/analysis/`: post-game analysis (`analyze.ts`), the facts shown with each decision (`reasons.ts`), and the worker pool that runs it (`client.ts`, `analysis.worker.ts`).
- `scripts/`: bot matchups and the measurements behind the numbers above.
- `src/table/`: three.js scene, card art and card layout.
- `src/ui/`: HTML overlay (scores, bids, results), the review screen and the replay viewer.
- `src/engine/record.ts`: packs a finished match into a short URL-safe string (one character per move) and checks every move when unpacking.
- `src/engine/timeline.ts`: rebuilds every moment of a match from its seed and actions, for replay and review.
- `src/game/`: the game loop.

## Deploy

`vercel.json` builds with `npm run build` and serves `dist/`. No environment variables or server functions are needed. Deploy with `vercel --prod`.
