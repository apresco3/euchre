# Public deployment

The production app is **https://euchre-room.vercel.app** in the Vercel project
`apresco3s-projects/euchre-room`. It was deployed from this local workspace using
the Vercel CLI; publishing did not require pushing the unfinished Git branch.

The public site and API work without a Vercel account. The deployment supports Play and Watch modes and all three search budgets,
with the established validated bot and explicitly selectable research strategies,
dealer/turn indicators and card animations. Production is served by a Python
3.12 function in `api/index.py` and static files from `web/`.

## Updating

Run the tests, then `npx vercel@latest deploy --prod` from this directory.
The ignored `.vercel/project.json` links this checkout to the correct project.
Source is tracked on the GitHub `feature/cards-and-deck` branch. CLI deployments
from this checkout publish the tested working tree; a Git push by itself is not
the release verification step. Keep production strategy labels and defaults in
sync with the recorded adoption decision before publishing.

`EUCHRE_SESSION_KEY` is configured as a Vercel Secret for Production and Preview.
A local backup is in the ignored `.vercel/session-key` file with owner-only
permissions. Do not commit or share that file. Keep the key unchanged to preserve
saved games. The CLI authentication and local environment files are also ignored.

## Verification

- Complete local suite: **278 tests** (rules, bots, observation boundary, local
  HTTP lifecycle, checkpoint round trips, fresh-instance games, HTTP validation).
- Public root returned HTTP 200 without cookies or authentication.
- Public Play match: **284 decisions / 11 hands**, including 77 human actions.
  Other hands stayed hidden. This smoke check selected the first legal human
  action; its result is not a bot-strength measurement.
- Public Standard Watch match: **322 decisions / 13 hands**, ending at 10–9.
- These two games made **629 successful anonymous API requests**, including 21
  explicit restore checks. Slowest measured request: **0.948 seconds**. These are
  observations from this run, not a worst-case latency guarantee.
- Computer verification covered the real Play setup, bot bidding, a human
  discard and legal card play, trick collection, and refresh recovery with the
  same hand restored paused. Deep Watch mode was also checked in the live UI.

Raw production smoke results: [`eval/results/vercel-smoke.json`](../eval/results/vercel-smoke.json).
The strategy lesson audit and its separate strength studies are in
[`ohio-strategy-audit.md`](ohio-strategy-audit.md). Deployment checks do not prove
optimal or expert-level Euchre play.
