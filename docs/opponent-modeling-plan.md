# Opponent modeling: research and implementation plan

Recorded before new implementation and candidate evaluation, 2026-12-06.

## Objective and current baseline

Infer plausible hidden hands from voluntary bids, passes and public card choices,
without reading the actual hands of other players. Improve match play within the
existing few-seconds-per-move interactive goal. Keep `SearchBot` and its default
unchanged until a frozen candidate passes a fresh-seed strength comparison.

The current search samples hidden deals conditioned on hard public facts. Earlier
bid-only importance weights did not reliably improve strength. The new work must
address behavioral-model error and particle-weight collapse, not merely rename
those experiments. No claim of optimal Euchre or of defeating every opponent.

## Research options

1. **Behavioral Bayesian inference / inverse planning.** Weight a hypothetical
   deal by the likelihood of public actions given that player's own hypothetical
   observation. Learn a small action-probability model from disjoint simulated
   games, with position, score, suit control and partnership context. Keep an
   unmodeled-behavior mixture and temper likelihoods to avoid brittle certainty.
   Bayes' Bluff separates hidden-card and strategy uncertainty:
   https://arxiv.org/abs/1207.1411 . Skat work demonstrates inference-biased PIMC,
   and explains why deterministic action matching is brittle:
   https://ijcai.org/proceedings/2009/0236.pdf . These are motivating results in
   other games, not evidence this Euchre implementation is stronger.
2. **Particle posterior sampling.** Generate a larger cheap proposal pool,
   combine bid and card-play evidence, normalize in log space, retain prior
   support, and systematically resample to a fixed expensive rollout budget.
   Track effective sample size and back off when evidence is uninformative or
   concentrates excessively. POMCP motivates sampled belief representations:
   https://papers.neurips.cc/paper_files/paper/2010/file/edfbe1afcf9246bb0d40eb4d8027d90f-Paper.pdf .
   This implementation will be a root posterior sampler, not full POMCP or a
   persistent particle filter unless explicitly implemented and evaluated.
3. **Public behavior adaptation.** A mixture of conservative, ordinary and
   aggressive behavior models can use public actions, with shrinkage when data
   are sparse. No learning from simulated private hands or team-shared memory.
   Real-time adaptation in trick-taking games is studied at
   https://ijcai.org/proceedings/2011/110 . This pass prioritizes a stateless
   robust population model; per-opponent persistent adaptation requires separate
   calibration and hosted-checkpoint work and will not be claimed implicitly.
4. **Information-set search / CFR / self-play.** ISMCTS can mitigate strategy
   fusion but does not automatically supply reliable inference:
   https://eprints.whiterose.ac.uk/id/eprint/75048/1/CowlingPowleyWhitehouse2012.pdf .
   These are larger search/training changes and are deferred from this bounded
   inference study so an inference gain can be isolated from a search rewrite.

## Selected implementation and delegation

- Agent A: `agents/opponent.py` plus its focused tests. Stateless reconstruction
  of pre-action observations from sampled worlds and public history; robust
  bid-only and bid+play posterior candidates. Same expensive rollout counts as
  baseline. Correct dealer pickup/discard marginalization, left bower handling,
  loners, score context and forced actions. Root observations exclude private
  information; each modeled actor receives only its hypothetical own cards.
- Agent B: `agents/behavior.py`, a compact learned action-probability model and
  `eval/train_behavior.py`. Fit observation/action features from SearchBot and
  heuristic/random behavior on training seeds 1200000–1200999. Separate
  calibration seeds 1201000–1201199. Store model provenance, held-out log loss
  and contamination/temperature choices. No training on pilot/holdout seeds.
- Agent C: `eval/opponent_study.py`, `eval/belief_quality.py` and focused tests.
  Register new candidates and evaluate card-ownership Brier/log scores using
  private truth only in the offline scoring harness, never passed to an agent.
  Include baseline and mixed opponent styles, seeded reproducibility and
  leakage/illegal-action checks.
- Root: integrate and review all boundaries, run training/pilots/holdout, profile
  interactive latency, decide promotion, document and publish the result.

## Evaluation and promotion rule

- First pass tests: legality, own-hand preservation, void/upcard constraints,
  impossible-history rejection, finite normalized probabilities, score/forced
  bid contexts, and identical decisions for identical observations regardless
  of actual external hidden hands. Repeated calls must not train on rollouts.
- Explore at most four named configurations on seeds 1210000–1210099, with
  paired full games to 10, candidate/baseline partnerships swapped. Pilot data
  choose one candidate; they never justify promotion. Low-depth pilots may
  eliminate failures, but the final candidate must be checked at Standard 96.
- Before the holdout, record the selected configuration, source/model hashes,
  fixed sample count, seeds and match count in a machine-readable manifest.
  Holdout: **64 duplicate pairs / 128 matches**, Standard **96 samples**, seeds
  **1220000–1220063**; baseline is unchanged SearchBot at 96 samples. No tuning
  or optional stopping based on holdout outcomes. Pair-level 95% interval must
  lie above 50% AND exact paired sign-test p < .05 to establish improvement.
  If inconclusive, keep default; do not search replacement holdouts for a win.
- Test the frozen candidate against heuristic/mixed behavior as robustness
  checks and check held-out belief prediction quality. These are separate
  diagnostics and do not erase a failed main comparison. If a follow-up run is
  needed, document it as a new study, not a replacement for the first result.
- Profile Standard decisions on one process, report p50/p95/max plus workload;
  target a few seconds per choice, with no worst-case guarantee inferred from
  a small test. Preserve the legal-observation boundary and hosted restore.
- Only promote if main comparison succeeds and correctness, calibration,
  robustness and practical latency checks do not show a material concern.
  Otherwise retain base, ship the experiment explicitly as research, and state
  that stronger inference remains unproven.

## Resource management and delivery

Initial account check: 9% of the shared five-hour allowance used. Poll usage at
milestones, reduce parallel model work as necessary, and reserve capacity for
integration, tests and reporting. CPU benchmarks do not themselves justify
spending additional model usage. Cap simultaneous CPU workers to leave the Mac
responsive. Do not promise completion before a limit without checking it.

Deliver code/tests, saved training/calibration and strength/latency reports,
source citations, an adoption decision and updated documentation. Deploy a
changed live default only if the promotion gate passes; otherwise preserve the
current default and explain how to reproduce the experiments. Commit and push
project changes to the existing GitHub feature branch, keeping credentials out.
