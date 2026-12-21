# Euchre

Classic four-player euchre on a 3D table in the browser: you and a bot partner against two bots. Standard rules with stick the dealer, played to 10.

There are no hints or commentary during play. After the game, a review marks each of your bids, discards and plays as Best, Good, Inaccuracy, Mistake or Blunder, judged only on what you could see at the time.

Everything, bots and analysis included, runs in the browser, so the site is static.

## Develop

Needs Node 20 or newer.

```bash
npm install
npm run dev      # local dev server
npm test         # unit tests
npm run build    # type-check and build into dist/
```
