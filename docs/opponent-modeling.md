# Probabilistic opponent modeling

The opponent-modeling implementation supports voluntary bids, passes and public
card choices as uncertain evidence about hypothetical hidden hands. The playable
experiment currently selects the learned bid-only candidate (`opponent-bids`),
following the recorded pilot selection; card-play variants remain CLI candidates. It does not
read other players' actual cards, share a partner's private information, or train
on live tables. A pass may lower the probability of a strong trump holding; it
never rules that holding out just because an opponent passed.

## Research and selected scope

[Bayes' Bluff](https://arxiv.org/abs/1207.1411) separates uncertainty about hidden
cards from uncertainty about opponent strategy. In related trick-taking research,
[Skat inference](https://ijcai.org/proceedings/2009/0236.pdf) biases hypothetical
deals using observed behavior and warns that deterministic action matching is
brittle. These motivate a soft behavior model rather than hard rules inferred
from bids.

[POMCP](https://papers.neurips.cc/paper_files/paper/2010/file/edfbe1afcf9246bb0d40eb4d8027d90f-Paper.pdf)
motivates sampled belief representations. This implementation regenerates a
root posterior for each decision; it is not full POMCP or a persistent particle
filter. [ISMCTS](https://eprints.whiterose.ac.uk/id/eprint/75048/1/CowlingPowleyWhitehouse2012.pdf)
addresses information-set search and strategy fusion, a separate limitation that
posterior weighting alone does not solve. An information-set search rewrite and
large self-play training were deferred to isolate this inference change.
[Real-time trick-taking adaptation](https://ijcai.org/proceedings/2011/110) is a
further direction; the shipped model is a population model, not an adaptive
profile of a particular human opponent.

The implementation plan was written before subagents started and is saved in
[opponent-modeling-plan.md](opponent-modeling-plan.md). Separate agents built the
posterior bot, learned behavior model, and independent evaluation harness.

## Implementation

- `agents/behavior.py`: sparse multinomial logistic probabilities over the
  actor's legal bids or plays. Features include hand control, suit lengths,
  bowers, position, scores, partner-winning context and card costs. Each
  prediction accepts only the actor's Observation. Probabilities include a
  positive contamination mixture for unusual behavior.
- `agents/opponent_model.json`: immutable fitted weights. Training used 1,000
  synthetic hands and 14,316 non-forced actor examples, with 80% SearchBot,
  15% heuristic and 5% random behavior. Search labels used 32 sampled deals.
  Another 100 hands / 1,471 actions selected calibration temperatures and
  contamination. These calibration metrics are selection diagnostics, not
  independent proof of generalization or stronger play.
- `agents/opponent.py`: sample exact-uniform legal proposals, reconstruct the
  public action history within each hypothetical allocation, calculate action
  likelihoods, temper weights and retain prior support. Effective sample size
  limits excessive concentration. Systematic resampling supplies the original
  fixed rollout budget (32/96/256) to the existing search. All candidates compare
  root choices on shared sampled worlds.
- Hypothetical historical actors receive their own hypothetical cards and public
  facts. The observer's own bids/plays are not counted again as opponent
  evidence. Singleton forced moves have likelihood one. Unknown dealer discards
  are marginalized over compatible buried cards; another seat's actual private
  discard metadata is never consulted. Terminal scores are restored to their
  pre-hand values when interpreting earlier bids.
- The bot keeps only its RNG between decisions. A temporary root sample iterator
  is cleared before a decision returns. This supports the existing encrypted
  hosted checkpoints and prevents cross-seat private-memory sharing.

Four candidates separate learned bids+play, learned bids only, noisy heuristic
bids+play, and a softer learned posterior. The implementation remains approximate:
latent discard priors are uniform, opponent behavior can be misspecified, and
ESS backoff/prior mixing are regularization rather than exact Bayesian inference.

## Validation design

The original SearchBot/rules source hashes are saved in
`eval/results/opponent-baseline.json`. Training (1200000–1200999), calibration
(1201000–1201099), independent belief diagnostics (1201100–1201199), pilot
(1210000–1210099), holdout (1220000–1220063), and robustness seeds are separate.

`eval/results/opponent-pilot-plan.json` records the exploratory selection before
pilot results: four variants at Quick depth, the top two at Standard depth, then
one frozen candidate. `eval/results/opponent-holdout-plan.json` records that
candidate's configuration/model/source before any holdout outcomes. The main
comparison is exactly 64 duplicate seed pairs / 128 full games to 10, Standard
96 samples on both sides. Partnerships swap for each seed pair. A 95% paired
interval strictly above 50% and an exact paired sign-test p < .05 are both
required, together with correctness, calibration, robustness and latency checks.
No pilot or secondary run can substitute for this holdout.

The independent belief test uses the exact same hypothetical deal pool for its
uniform-prior and posterior predictions. Private truth is used only after the
predictions, in the offline scoring function. Brier/log scores measure prediction
quality, not playing strength; multiple cards and positions from one hand are
correlated. The exact-uniform proposal control differs from the production
baseline's legacy constrained fallback, so any match gain would be a gain for the
combined candidate, not an isolated proof of the inference component's effect.

## Reproduction

```sh
.venv/bin/python -m pytest -q
node --test tests/cards.test.cjs
.venv/bin/python -m eval.train_behavior --train-deals 1000 --calibration-deals 100 --samples 32 --workers 2
.venv/bin/python -m eval.belief_quality --agents opponent opponent-bids opponent-heuristic opponent-soft --deals 64 --samples 192 --seed 1201100 --policy-samples 32 --population mixed --output eval/results/opponent-beliefs.json
.venv/bin/python -m eval.run_opponent_validation --workers 4
```

The validation runner writes evidence and never changes the default. Do not rerun
or tune against the same holdout to search for a favorable result.

## Main result and default decision

The recorded Standard-depth holdout completed **128 full matches / 1,408 hands**.
The frozen learned bid-only candidate won **61**, and the unchanged SearchBot
won **67**. Candidate win rate was **47.66%**, paired 95% interval
**41.71%–53.61%**, exact paired sign-test **p = 0.60724**. This is inconclusive
for a gain and does not pass the pre-recorded promotion gate. It does not prove
that every form of opponent inference is ineffective.

**The default remains Validated search.** The selected candidate is available in
Play and Watch as **Opponent inference beta**; the other three variants remain
explicit research candidates. No post-hoc replacement holdout was run.

The Quick pilot results were learned bids+play **14/32**, learned bids only
**17/32**, noisy heuristic bids+play **17/32**, softer learned posterior **15/32**.
The two preselected Standard finalists scored bid-only **18/32** and noisy
heuristic **16/32**. These are selection data, not additional confirmation runs,
and are not pooled with the holdout.

Independent hidden-card prediction diagnostics used **64 fresh hands / 276
positions** and 192 proposals per position. Same-pool prior multiclass Brier was
**0.72618**. Posterior Brier was **0.71668** for learned bids+play, **0.72462** for
bid-only, **0.71674** for the noisy heuristic model, and **0.72000** for the softer
posterior. Lower is better. All variants also improved average clipped log loss.
These mean prediction improvements did not establish stronger match play.

The complete Python suite passed **315 tests**; **7 JavaScript card-order tests**
also passed. After selecting the bid-only UI candidate, all **20 app/hosting
tests** passed again. Public Play and Watch matches completed with **592
successful API requests** and **24 checkpoint restore checks**, preserving Play
privacy. The slowest public request was **2.52 seconds** in that workload.
These smoke games use first-legal human moves and do not measure bot strength.

Reports are in `eval/results/opponent-*.json`, including separate training,
belief, pilot, fixed holdout, robustness, latency, and public lifecycle records.
The frozen model SHA256 is
`f056c2018aebd7a6d3805efc07e24833140d3538e0873d1b9dceea6058fb5b4d`.

Final secondary robustness checks: **22/32** wins against heuristic and
**27/32** against the fixed mixed population at Quick depth. These are separate
synthetic-opponent checks, not evidence for replacing the failed main holdout.

Single-process latency on **16 fixed heuristic-policy hands**:

| Samples | Decisions | Median seconds | p95 seconds | Maximum seconds |
|---|---:|---:|---:|---:|
| 32 | 263 | 0.055 | 0.106 | 0.161 |
| 96 | 263 | 0.164 | 0.315 | 0.367 |
| 256 | 263 | 0.440 | 0.846 | 0.991 |

Wall times reflect the Mac and concurrent user activity; this workload does not
bound worst-case latency. Full immutable evidence and final non-promotion
decision: `eval/results/opponent-adoption.json`.
