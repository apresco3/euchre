# Euchre

Classic four-player euchre on a 3D table in the browser: you and a bot partner against two bots. Standard rules with stick the dealer, played to 10.

There are no hints or commentary during play. After the game, **Review game** grades each of your bids, discards and plays as Great move, Best, Good, Inaccuracy, Mistake or Blunder, much like a chess game review. Moves are judged only on what you could see at the time, never on cards revealed later, so a sound play that happened to lose still grades well.

**Watch replay** plays the whole game back on the table, with every hand face up (or just yours), and lets you step, scrub, skip between hands and change speed. **Play same cards** starts a new match with the same deals.

**Share** makes a link to the finished game (about 300 characters; the whole match is in the link's `#` fragment, so nothing is stored on a server). Whoever opens it can watch the replay, run the review, or play the same cards themselves.

Everything, bots and analysis included, runs in the browser, so the site is static.

## How the bots and the review work

- **Bots** see only their own seat's view. For each decision they deal the hidden cards many plausible ways (respecting suits players have shown they're out of, the picked-up card, and how players bid), play every option out on each deal with an exact face-up solver, and choose the option with the best average score. Bots use 32 deals per decision.
- **The review** replays each hand and repeats that search for each of your decisions with 160 deals. Grades come from the expected hand points a move gave up versus the best option: under 0.03 is Best (Great if every other option was at least 0.5 worse), under 0.12 Good, under 0.3 Inaccuracy, under 0.6 Mistake, otherwise Blunder. A move with only one legal option is Forced. Accuracy averages a per-move score of 100·e^(−1.2·loss).
- Known limits: the face-up solver makes estimates slightly optimistic (it assumes perfect guessing later in the hand), and future bids in a playout come from a simple rule-based bidder.

## Develop

Needs Node 20 or newer.

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run build    # type-check and build into dist/
npm run arena    # slow bot-vs-bot matches (a few minutes)
```

Dev URL options: `?autoplay` lets a bot play your seat and skips hand-result panels; `?speed=0.2` speeds up animations.

## Code map

- `src/engine/`: rules (cards, hand, match), seeded shuffles, and the per-seat view.
- `src/ai/`: rule-based bot, hidden-card sampler, face-up solver, search bot, bot worker.
- `src/analysis/`: post-game analysis and its worker.
- `src/table/`: three.js scene, card art and card layout.
- `src/ui/`: HTML overlay (scores, bids, results), the review screen and the replay viewer.
- `src/engine/record.ts`: packs a finished match into a short URL-safe string (one character per move) and checks every move when unpacking.
- `src/engine/timeline.ts`: rebuilds every moment of a match from its seed and actions, for replay and review.
- `src/game/`: the game loop.

## Deploy

`vercel.json` builds with `npm run build` and serves `dist/`. No environment variables or server functions are needed. Deploy with `vercel --prod`.
