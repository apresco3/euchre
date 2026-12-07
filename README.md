# Euchre AI — The Euchre Room

[Play online at The Euchre Room](https://euchre-room.vercel.app).

A complete local Euchre app: play with a bot partner against two bots, or watch four bots play with their hands and estimated choices on view.

The default bot is a practical sampled-search agent. It has no access to opponents’ actual cards. Its decisions are approximate, not a proof of optimal Euchre strategy.

## Run the app

Python **3.11 or newer** is required. The app has **no runtime dependencies**, accounts, model downloads, or API keys.

From this folder:

```bash
python3 app.py
```

Open [The Euchre Room](http://127.0.0.1:8000). Stop with Ctrl+C. Use `python3 app.py --port 8001` if port 8000 is occupied. On macOS, double-click `Start Euchre.command` to select a free port and open the app in your browser automatically. This also works when an older server is still running. The terminal prints the new address; each server keeps its own in-memory tables.

- **Play:** you sit South; North is your bot partner. Click highlighted cards to play or discard. Other hands, secret discards, and alternative card choices stay private.
- **Watch:** four bots play. Reveal or hide their cards, pause, step one decision at a time, and adjust the pace. The decision panel compares estimated values of alternatives.
- **Screen layout:** Play fills the window with a felt table, a fanned hand at the bottom, compact player/trick markers, and scores and decisions in a right sidebar. Starting Play requests browser fullscreen; the Fullscreen button enters/exits it, and Escape exits it. Browsers that decline fullscreen still use the full-window game layout. On phones and short landscape screens, Decisions opens a side drawer. Your hand and action controls remain together without page scrolling. Watch retains the study layout. New tables retain the current mode, strategy, and depth after a refresh; game recovery is optional when browser storage is disabled.
- **Hand order:** trump is always at the left, strongest first: right bower, left bower, A, K, Q, 10, 9. Suit groups alternate colors: trump, an opposite-color suit, the same-color next suit, then the remaining opposite-color suit; each suit runs high to low. If only one opposite-color suit is held, it separates trump from next. Before trump is called, natural suits are grouped in spades/hearts/clubs/diamonds order, high to low. The left bower moves into trump as soon as trump is called, including during the dealer's six-card discard.
- **Trump and points:** a wooden-style marker on the felt shows a trump dial and each partnership's current match points. Before a call it says Not called. Trump cards in hands and tricks have a gold face and a TRUMP ribbon, including the left bower; its tooltip and accessible label identify it explicitly. Scores update with the game and remain visible when the phone's decisions drawer is closed.
- **Bidding on the table:** your Pass, suit choices and Go alone toggle appear in a central picker. Every player's completed pass or trump call appears as a central announcement for at least 1.4 seconds before another decision can advance. Calls name the suit and indicate lone attempts. This remains readable with animations disabled; the forced dealer gets only legal suits, without a Pass button.
- **Table cues and motion:** the dealer has a full DEALER badge and a persistent status label. Turn markers, public bid bubbles, and the trump/caller status remain visible. Cards animate from hands into tricks; completed tricks move to their winner and can be reviewed. Dealing is animated. Turn animations off with the checkbox; that choice persists across refreshes, and system reduced-motion preferences take priority.
- **Bot strategy:** Validated search is the established default. **Score-aware beta** instead values actions by estimated chance of eventually winning the match, using scores and the rotating dealer. It is available in Play and Watch; its action comparisons show percentages. It has not demonstrated a consistent strength gain over Validated search at UI budgets. Restart an already-running server after updating to enable this option.
- **Opponent inference beta:** the optional playable candidate uses public bids and passes as probabilistic evidence about hidden hands. Separate research variants also model public card choices. It retains support for unusual play, never sees real opponents’ cards, and does not learn across seats or during a live game. The established default stays selected unless the separate fresh-seed promotion gate succeeds. [Research plan](docs/opponent-modeling-plan.md), [implementation and results](docs/opponent-modeling.md).
- **Search depth:** Quick uses 32 shared sampled deals per decision, Standard 96, and Deep 256. All bots at a table use the same depth. More samples reduce noise, but do not guarantee better decisions on every hand.
- **Replay:** set a deal seed when creating a table. With the same depth and player actions, bot choices are reproducible. Refresh restores the current table, paused, while the server remains running. Sessions are in memory; restarting clears them.

### Vercel hosting

The same Play/Watch UI can run on Vercel. `vercel.json` serves `web/` and routes
API calls to `api/index.py`; Python 3.12 and `requirements.txt` supply the hosted
runtime. The hosted adapter adds `cryptography`; local `python3 app.py` remains
dependency-free. Install `requirements.txt` to run hosting tests.

Configure a secret **EUCHRE_SESSION_KEY** environment variable before deploying.
Generate it with `python3 -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'`
after installing the hosted requirements. Keep the same value across instances
and deployments. Never commit it or put it in client code. Deploy with the
Vercel CLI (`vercel --prod`) or import this repository using the Other preset.
The output directory is `web`; no frontend build command is needed.

Hosted games use authenticated encrypted checkpoints in browser session storage,
so a function restart does not lose a table or expose another player's cards.
Checkpoints expire after seven days of inactivity; changing the key invalidates
saved games. Refresh restores the table paused. Each tab has its own single-player
table; there are no accounts, shared multiplayer tables, or ranked leaderboards.
The stateless adapter permits replaying/forking a saved checkpoint and does not
claim a global history lock. The browser serializes moves. Play-mode responses
omit the shuffle seed so random hidden deals cannot be reconstructed from it.

## Development

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt -r requirements.txt
python -m pytest
node --test tests/cards.test.cjs
```

```text
euchre/
  engine/     # card identities, rules, state, trick resolution; no AI
  agents/     # random, heuristic, observation-constrained search
  eval/       # duplicate-hand benchmark and recorded results
  tests/      # rules, agents, information boundary, full HTTP games
  web/        # browser UI; no build step or external assets
  app.py      # local HTTP server and session API
```

## Rules Supported

### Overview
- 4 players in 2 partnerships. Partners sit across from each other.
- 24-card deck: 9, 10, J, Q, K, A in each of the four suits.
- First team to **10 points** wins.

### Deal
- The dealer rotates clockwise each hand.
- Each player is dealt 5 cards. The next card is turned face up (the **upcard**) and the rest of the deck is set aside.

### Calling Trump
Starting with the player to the dealer's left:

1. **Round 1:** Each player may "order up" the upcard's suit as trump or pass. If someone orders it up, the dealer picks up the upcard and discards one card.
2. **Round 2:** If everyone passes, the upcard is turned down. Each player in turn may name any suit *other than* the turned-down suit, or pass.
3. **Stick the dealer:** If everyone passes through to the dealer in round 2, the dealer *must* name a suit.

The team that calls trump are the **makers**; the other team are the **defenders**.

### Going Alone
The player who calls trump may choose to play **alone**. Their partner sits out the hand, and the loner plays against both opponents.

### Card Ranking
**Trump suit (high to low):**
1. **Right bower:** the jack of the trump suit
2. **Left bower:** the jack of the *same color* as trump (it counts as a trump card, not as its printed suit)
3. Ace, King, Queen, 10, 9

**Non-trump suits (high to low):** Ace, King, Queen, Jack, 10, 9

*Example: if hearts are trump, the left bower is the jack of diamonds, and it counts as a heart for following suit.*

### Play
- The player to the dealer's left leads the first trick. The winner of each trick leads the next.
- Players **must follow the suit led** if they can (the left bower counts as trump, not its printed suit).
- If a player cannot follow suit, they may play any card.
- The highest trump wins the trick; if no trump is played, the highest card of the led suit wins.
- A hand is 5 tricks.

### Scoring
| Outcome | Points |
|---|---|
| Makers win 3 or 4 tricks | 1 point to makers |
| Makers win all 5 tricks (a "march") | 2 points to makers |
| Loner wins all 5 tricks | 4 points to makers |
| Loner wins 3 or 4 tricks | 1 point to makers |
| Makers fail to win 3 tricks (euchred) | 2 points to defenders |

## Design decisions

- **Cards:** frozen `Card` dataclasses with `Suit` and `Rank` enums are readable, immutable, and hashable. `effective_suit` handles the left bower without changing its printed suit.
- **State:** a mutable `Game` owns dealing, bidding, legality, trick resolution, scoring, dealer rotation, and completion. Search clones lists cheaply while sharing immutable cards and historical tricks. Every action is validated before mutation.
- **Information boundary:** frozen `Observation` contains only a player’s hand and private discard, public cards, bids, hand counts, score, history, and legal actions. Bots receive this object, never the live game. Search constructs separate hypothetical games. Watch mode’s revealed hands are never passed to bots.
- **Local delivery:** Python’s standard-library HTTP server binds only to `127.0.0.1`. The browser handles presentation and timing; the server validates moves and computes choices. Session locks and revision numbers prevent duplicate or stale moves. This is a local app, not a production multi-user service.

## Agents

| Agent | Description | Status |
|---|---|---|
| Random | Chooses a uniformly random legal action | Implemented |
| Heuristic | Hand-control bidding, void-aware discarding, rule-based card play | Implemented |
| Search | Common-sample determinized rollouts, exact partnership minimax for the last two tricks | Default UI bot |
| Score-aware | Uses estimated eventual match-winning probability in the same search | Selectable UI beta |
| Score-aware research variants | Three-trick horizon, exact uniform allocation, policy-only rollout control | CLI experiments |
| ISMCTS / RL | Alternative research approaches | Future research; not needed to run the app |

### Ohio Euchre lesson policies

All **14 lesson pages**, including the advanced examples, have been reviewed. Six opt-in policy groups implement the bidding, loner, discard, lead, follow-play and signalling ideas. Existing rules and exact sampled-world endgame search are retained. A new public-only profile can adapt to observed bidding and opening leads; simulated deals never train it.

These are conditional strategy candidates, not automatic overrides. Search still evaluates every legal choice. The established UI bot is retained unless a fresh comparison at the UI budget demonstrates a gain. The [lesson-by-lesson coverage audit](docs/ohio-strategy-audit.md) records implementation, deliberate exclusions, tactical tests, sources and the evaluation plan. Candidates can be studied with:

```bash
python3 -m eval.ohio_study --pairs 16 --samples 16 --seed 904000 --workers 4
python3 -m eval.matches --agent ohio-follow --pairs 64 --samples 96 --seed 905000 --workers 4
python3 -m eval.latency --strategy ohio-follow --hands 16 --samples 32 96 256
```

In the exploratory 16-sample pilot, the whole guide policy tied **16–16**; follow-play was the best group at **17–15**. A secondary full-guide test at Standard depth scored **28–36**, which did not demonstrate a gain. The preselected follow-only candidate scored **66–62** in a fresh **128-match Standard-depth holdout**, paired 95% interval **44.7–58.5%**, exact p = **0.824**. This did not meet the [recorded promotion criteria](eval/results/ohio-holdout-plan.json), so the established UI bot remains unchanged. [Holdout](eval/results/ohio-follow-standard-holdout.json), [adoption decision](eval/results/ohio-adoption-decision.json). [Pilot](eval/results/ohio-component-pilot.json), [full-guide Standard control](eval/results/ohio-full-standard-control.json).

`ohio` enables all groups. Individual candidates are `ohio-bidding`, `ohio-loner`, `ohio-discard`, `ohio-lead`, `ohio-follow` and `ohio-signals`. No web access, account or runtime training is needed to use them.

### Search method

For every decision the bot samples unseen cards subject to own cards, played cards, revealed voids (including bower rules), the face-up/turned-down upcard, and a known private discard. It compares **every legal action**, including pass, all trump calls, lone calls, and discards, on the same sampled worlds to reduce variance between choices.

Early rollouts use the heuristic policy, with each simulated player seeing only its own observation. With at most two tricks of cards left, a cached minimax solver computes the exact partnership value of that sampled world. Candidate values are expected team point differences; a game-winning outcome is valued at +12 and a game-losing outcome at −12 so late-game calls account for the score. The highest mean wins, with heuristic tie-breaking. A forced action skips search. Shared trump/rank tables avoid repeated setup across worlds; the exact solver also stops when the final hand score is already fixed, even if cards remain. Independent exhaustive-engine tests verify that these shortcuts preserve values.

### Limits

Euchre is an imperfect-information game. Exact play within a sampled deal does **not** mean an action is optimal across information sets. Determinization can assume different future actions for indistinguishable hands (strategy fusion); rollout policy errors and sampling noise also affect choices. The sampler conditions on hard public constraints, but does not infer opponents’ hand strength from bids or likelihoods of earlier plays. It uses uniform rejection sampling where practical, with randomized constrained assignment as a bounded fallback for heavily constrained positions; that fallback is not guaranteed uniform. Stronger opponents may exploit these limitations.

The UI explains the method and estimates, not a generated narrative claiming certainty. The default bot has no learned model. Experimental bidding models and a three-trick sampled-world solver are available for research; see the results below. Information-set search and self-play policy training remain future research directions. More samples or deeper perfect-information search do not establish optimal imperfect-information play.

## Evaluation

```bash
python3 -m eval.benchmark --deals 500 --samples 96 --baseline heuristic --output eval/results/standard-heuristic.json
python3 -m eval.benchmark --deals 300 --samples 96 --baseline random --seed 12026 --output eval/results/standard-random.json
```

Each deal is played twice, swapping the search partnership with the baseline on the same cards and dealer. A 95% normal confidence interval uses deal-pair mean point differences as independent units, rather than incorrectly treating both copies as independent. Results measure isolated-hand performance against the specified baseline, not full-match win rates or optimality. Mean and 95th-percentile decision times depend on the machine and concurrent load. Checked-in reports under `eval/results/` record actual runs.

### Recorded results

Default search depth: **96 sampled deals per decision**. These are isolated hands, with the search team swapped on each duplicate deal.

| Opponent | Hands | Search / opponent points | Search hand wins | Mean point advantage per hand (95% paired CI) | Mean / p95 decision time |
|---|---:|---:|---:|---|---|
| Heuristic | 1,000 | 852 / 577 | 593 / 1,000 | +0.275 (+0.209 to +0.341) | 0.092s / 0.228s |
| Random | 600 | 900 / 158 | 473 / 600 | +1.237 (+1.144 to +1.329) | 0.079s / 0.183s |

Both runs show a positive paired point advantage against their baseline. They do not establish optimal play or expert-level performance. Raw reports: [heuristic](eval/results/standard-heuristic.json) and [random](eval/results/standard-random.json). Runs used Python 3.14 on this Mac with concurrent development workloads; latency is descriptive, not a hardware-independent guarantee.

### Bot research and validation

The established default remains available. **Score-aware beta** showed a positive low-budget pilot, but larger tests at UI budgets did not establish a consistent gain. It remains selectable as an experiment in the UI. Other research variants remain CLI experiments. No bot is named “optimal” or promoted merely because its raw win count is higher.

| Candidate vs previous SearchBot | Duplicate hands | Mean point difference (95% paired CI) | Separate full matches | Interpretation |
|---|---:|---|---|---|
| Unfitted bid inference | 200 | −0.215 (−0.360 to −0.070) | Not pursued | Rejected |
| Three-trick sampled-world solving | 200 | −0.015 (−0.153 to +0.123) | 27 / 48 wins; CI 45.5–67.0% | Inconclusive |
| Fitted bid inference | 300 | +0.007 (−0.113 to +0.126) | 34 / 64 wins; CI 41.5–64.7% | Inconclusive |
| Fitted bidding policy, pilot | 300 | +0.073 (−0.037 to +0.183) | 37 / 64 wins; exact paired sign-test p = 0.125 | Inconclusive |
| Fitted bidding policy, fresh validation | 1,000 | −0.053 (−0.115 to +0.009) | Same separate match report | Not promoted |
| Fitted bidding policy, standard 96-sample setting | 200 | −0.030 (−0.156 to +0.096) | Not measured separately at 96 samples | Not promoted |

The bidding model was fitted to **2,048 decisions on 256 synthetic training deals**, using training seeds 100000–100255. Evaluation seeds are disjoint. It models call/loner propensity separately for each auction position, leaves a 25% mixture for unmodeled behavior, and uses only the simulated player's observation. Inference integrates over the dealer's possible private discard rather than reading the actual discard. Score-zero calibration is disabled at scores of 6 or more, where four-point loners can end a match. The fixed fitted parameters ship in `agents/bid_model.json`; there is no runtime training or external model service.

The bid-model and deeper-search experiments did not demonstrate a reliable gain over the default. The later score-aware candidate showed an improvement at 16 samples, but the larger UI-budget tests below did not reproduce a reliable gain. The established default is retained. These results do not establish expert-level or globally optimal play. Further work should address the game-winning objective and imperfect-information strategy, then validate on new seeds, tactical positions, and stronger opponents.

Raw experiment reports are in `eval/results/`, including [fresh validation](eval/results/policy-validation.json), [standard-depth comparison](eval/results/policy-standard.json), and [full matches with exact paired test](eval/results/policy-matches.json). To reproduce or extend them:

```bash
python3 -m eval.calibrate --deals 256 --samples 32 --seed 100000 --output agents/bid_model.json
python3 -m eval.benchmark --agent calibrated --baseline search --deals 150 --samples 32 --seed 34000
python3 -m eval.benchmark --agent policy --baseline search --deals 500 --samples 32 --seed 46000
python3 -m eval.matches --agent policy --pairs 32 --samples 16 --seed 45000
```

`eval.matches` plays complete games to ten, swapping partnerships for each seed/dealer pair. Its approximate normal confidence interval uses paired seed means. New reports also retain seed-level outcomes and an exact paired sign test. With few decisive seed pairs, the normal interval can be misleading; a paired sign-test p-value of 0.05 or more is inconclusive even if that interval barely excludes 50%. Match outcomes are measured separately from isolated-hand points. The recorded strength comparisons use equal sample counts for each candidate and baseline within each run. The CLI also supports explicit unequal budgets with `--baseline-samples`; both budgets are recorded so those runs can be distinguished. `--workers 4` evaluates independent pairs concurrently while preserving seeded outcomes and report ordering; decision wall times can include CPU contention. New runs record a hash of bot/rules source and fitted models, plus Python/platform details. Small-sample pilot results do not establish strength at every UI search depth or against human experts. The variant comparisons are exploratory, and their individual p-values are not adjusted for the number of experiments; fresh, fixed-size replication is stronger evidence than selecting the best pilot.

### Score-aware beta: match-winning objective

The old objective values hand points and assigns ±12 to game-ending outcomes. That can disagree with maximizing eventual match-winning probability. A regression test gives a concrete counterexample under an explicitly specified future-hand model.

`EquitySearchBot` uses an approximate model of the six possible future hand scores, conditional on which partnership deals. The model was fitted from **1,000 observation-only self-play hands** at four samples per decision, on independent training seeds 200000–200999, with one smoothing count per outcome. A small dynamic program then computes the exact probability of reaching ten first **under that fitted, stationary outcome model**, rotating the dealer each hand. Current-hand rollouts and exact late-hand solving maximize that continuation value. Actual score-dependent play violates the stationary-model assumption, so the resulting probability is approximate for real Euchre.

In a separate comparison on seeds 60000–60063, the score-aware bot won **75 of 128 full matches (58.6%)** against the previous bot. Both used **16 samples per decision**. The paired normal 95% interval was **52.6–64.6%**, and the exact paired sign-test p-value was **0.0127**. There were **1,327 hands** in those matches. Candidate decision time averaged **0.015s**, with **0.036s** at the 95th percentile. [Raw report with paired outcomes](eval/results/equity-matches.json).

That was evidence against one opponent at one small budget. Fresh tests at actual UI budgets did not clearly reproduce it: Quick (32 samples) scored **61–67**, with a paired 95% interval of **40.0–55.4%** and exact p = **0.690**; Standard (96 samples) scored **70–58**, interval **49.0–60.3%**, exact p = **0.180**. Both are inconclusive. Reports: [Quick](eval/results/equity-fast-validation.json), [Standard](eval/results/equity-standard-validation.json). The larger, fixed-size Standard replication on entirely new seeds finished **128–128** over **256 matches and 2,729 hands**, paired 95% interval **45.4–54.6%**, exact p = **1.0**. [Recorded plan](eval/results/equity-standard-replication-plan.json), [replication report](eval/results/equity-standard-replication.json). This does not reproduce a reliable strength gain at the Standard UI budget. The UI therefore labels the strategy **beta** and retains the established default. Values shown in beta's decision panel are approximate match-winning percentages, not hand-point differences. Both strategies retain the same legal player-observation boundary.

```bash
python3 -m eval.calibrate_equity --deals 1000 --samples 4 --seed 200000 --output agents/equity_model.json
python3 -m eval.matches --agent equity --pairs 64 --samples 16 --seed 60000 --output eval/results/equity-matches.json
```

At Standard depth against the heuristic bot, score-aware search won **86–42** over 128 full matches (1,348 hands), with a paired 95% interval of **59.9–74.5%** and exact p = **0.0000595**. This establishes an advantage against that baseline, not an advantage over the established search bot or human experts. [Full-match heuristic report](eval/results/equity-standard-heuristic-matches.json).

Additional controlled variants remain experimental. At 32 samples each, a three-trick score-aware solver scored **58–70** against the two-trick score-aware bot (exact p = **0.210**), and the exact uniform sampler scored **59–69** (p = **0.267**). Neither demonstrated a strength gain. A public-information-policy rollout control, with exact search only for the forced last trick, scored **64–64** (p = **1.0**), also inconclusive. [Policy rollout report](eval/results/equity-policy-pilot.json). [Deeper report](eval/results/equity-deeper-pilot.json), [uniform allocation report](eval/results/equity-uniform-pilot.json).

The uniform allocation variant uses a cached dynamic program to count legal completions of a card assignment. It chooses each destination with probability proportional to its exact integer count of completions, eliminating the legacy fallback's allocation bias under the specified uniform deal prior. Independent enumeration tests verify the counts and draws. This fixes that sampling approximation; it does not model the information in voluntary bids or prove optimal decisions. It remains separate from the UI bot while strength is evaluated.

```bash
python3 -m eval.matches --agent equity --baseline search --pairs 128 --samples 96 --seed 76000 --workers 4 --output eval/results/equity-standard-replication.json
python3 -m eval.matches --agent equity-deeper --baseline equity --pairs 64 --samples 32 --seed 72000 --workers 2
python3 -m eval.matches --agent equity-uniform --baseline equity --pairs 64 --samples 32 --seed 74000 --workers 2
```

The fitted file ships with the project, so beta requires no runtime training or external service. Tests verify terminal probabilities, symmetry, score monotonicity, dealer rotation, observation-only decisions, correct probability units in both HTTP modes, and exact sampled-world solving against an independent exhaustive engine oracle under the new objective.

This continuation recorded **1,024 additional full matches** across depth validation, fresh replication, rollout/sampler controls, and the heuristic opponent comparison. Negative and tied results are retained alongside positive pilots.

### Latency at UI settings

A separate deterministic workload profiles **255 non-forced decisions from 16 heuristic-play hands**, with varying scores and dealer positions. Every depth sees the same positions, including bidding, discard and partial tricks. It checks legality and measures latency; it does not measure playing strength or bound worst-case runtime. Results on this Mac under concurrent research workloads:

| Score-aware depth | Mean | 95th percentile | Slowest measured |
|---|---:|---:|---:|
| Quick · 32 | 0.026s | 0.064s | 0.079s |
| Standard · 96 | 0.079s | 0.192s | 0.222s |
| Deep · 256 | 0.213s | 0.524s | 0.599s |

[Raw profile](eval/results/equity-ui-latency.json). Reproduce with `python3 -m eval.latency --hands 16 --samples 32 96 256 --output eval/results/equity-ui-latency.json`. Wall and CPU times are reported separately so scheduling delays remain visible.

Exact minimax within sampled deals still has hidden-information strategy-fusion bias. An information-set search or self-play policy is a research direction for addressing that limitation, not an optimality certificate; see [Cowling, Powley and Whitehouse, Information Set Monte Carlo Tree Search](https://eprints.whiterose.ac.uk/id/eprint/75048/1/CowlingPowleyWhitehouse2012.pdf). A globally optimal bot would need a precisely specified game-winning objective and an appropriate imperfect-information solution/verification method. The current point-value heuristic and benchmarks do not prove that.

Tests cover card identities, all scoring cases, bowers and follow-suit legality, bidding rounds, forced dealer calls, pickup/discard, every dealer/caller loner combination, hundreds of seeded full games with card conservation, sampled-world constraints, exact solver comparison with independent exhaustive engine play, and complete Play/Watch HTTP lifecycles with hidden-information checks.

## Delivered

- Complete four-player games to 10, including stick-the-dealer and going alone.
- Player observations that exclude hidden hands and other players’ discards.
- Random and heuristic baselines plus a sampled-search bot with exact endgame solving.
- Duplicate-deal evaluation with paired intervals and latency measurements.
- Local browser UI with play, watch, explicit dealer and turn cues, bid bubbles, card/deal/trick animations, reduced-motion support, trick review, hidden/revealed hands, pace, pause, step, decision estimates, rules, table notes, and seeded replay.

## License

TBD (retained from the original project).


## Opponent-modeling study

Four new probabilistic-inference candidates model public bids and/or card choices
without reading live hidden hands. A small behavior model was fitted on 1,000
training hands and calibrated on 100 separate hands. Independent same-pool belief
diagnostics improved average hidden-card prediction scores, but the frozen
bid-only candidate won **61–67** in the **128-match Standard-depth holdout**
(paired 95% interval **41.7–53.6%**, exact paired p **0.607**). This did not
establish a strength gain, so **Validated search remains the default**.

You can select **Opponent inference beta** to try the bid-only candidate in Play
or Watch. The learned bid+play, heuristic bid+play and softer posterior variants
remain research CLI candidates. See the [research and implementation report](docs/opponent-modeling.md)
and [pre-recorded plan](docs/opponent-modeling-plan.md). The results do not
establish optimal play or rule out better future opponent models.
