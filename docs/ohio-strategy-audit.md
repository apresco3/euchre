# Ohio Euchre lesson integration

This audit covers all **14 lesson pages** in the [Ohio Euchre lesson series](https://ohio-euchre.vercel.app/lessons), including lessons 8–9 and all five lesson-10 examples linked from the [home page](https://ohio-euchre.vercel.app/). The original lessons are by Don Bunn; the restored site is maintained by Garrett Smith. The repository contains original code and brief factual summaries, not copies of the lessons.

The user requested conditional adoption: implement the ideas, test them, and retain the existing setup when a replacement is not demonstrably better. Lesson advice is treated as a strategy hypothesis, not as an instruction to change game rules or access private information.

## Implementation and safeguards

`agents/ohio.py` supplies six independently selectable groups and their combined policy. `OhioSearchBot` uses that policy for early simulated decisions and ties. It retains the existing shared-world sampling and exact two-trick endgame solver. **Every legal root action is still evaluated.** Guide advice never filters out legal alternatives, forces the actual decision, or grants the bot knowledge of another hand.

| Group | Implemented ideas |
|---|---|
| `bidding` | Table position, pickup advantage, two-suited shapes, next/reverse-next, weak third-seat caution, preserving a dealer's potential lone, score-sensitive risk, first-seat donations, 9–9 initiative |
| `loner` | Five/four trump; two-suited three-trump shapes; AK side control; missing-bower possibilities; thin right/aces shapes; stronger third-seat requirements; lone attempts at eight |
| `discard` | Voids, preserving side combinations, lone AK versus separate aces, discarding the pickup, next void against a third-seat lone, adaptation to observed opening-lead tendencies |
| `lead` | Green/singleton ace priorities; deferring exposed aces; leading the highest from AK/KQ; low from K-x; maker/support trump leads; low-trump next calls; limited double draws; donation leads; loner defense; end plays; fourth-trick exceptions |
| `follow` | Second-hand low with a must-win exception; preserving protected trump; avoiding unnecessary overtrumps; a conditional partner-ace overtrump; shedding ineffective aces; recovery after a lone fails |
| `signals` | Ace from AK or low from A-x; returning a public lead-back indication; ordered-dealer first-throw caution; equivalent trump play that shows a retained pickup |

The groups interact. For example, a donation is a bidding idea with a corresponding trump lead. Component studies are ablations, not proof that each tactic is independent or always beneficial.

`agents/public_profile.py` learns only from **public bids and opening leads** on actual observed hands. It stores no private hand or discard. Repeated observations are counted once, and terminal scores are normalized to avoid double-counting a hand. Rollouts receive a frozen summary; simulated actions cannot train the live profile. Sparse histories do not activate the style adjustments.

## Coverage by lesson

| Source | Coverage and interpretation |
|---|---|
| [1: Introduction](https://ohio-euchre.vercel.app/lessons/lesson-1-introduction) | Highest-card leads from touching honors and public discard conventions are implemented. Blocking and end-play ideas are covered by the later groups. No assumption that a written convention is obeyed by every opponent. |
| [2: Basics](https://ohio-euchre.vercel.app/lessons/lesson-2-the-basics) | Deck, bowers, next/green suits, pickup, partnership scoring, lone hands and follow-suit are already enforced by the engine. The chosen stick-the-dealer variant is preserved. Digital legal-action validation prevents reneges. Physical shuffling, sorting tells and score-marker cards do not change bot decisions. |
| [3: Bidding](https://ohio-euchre.vercel.app/lessons/lesson-3-bidding) | Adds positional and score-sensitive hypotheses, pickup/green-ace opportunities, next/reverse-next, third-seat caution, dealer-lone preservation, two-suit control and score-dependent blocking. Public bidding frequency can modify partner-support thresholds. The root search still compares pass, every suit and both partner/lone choices, rather than using a fixed hand-score cutoff as its final decision. |
| [4: Discard](https://ohio-euchre.vercel.app/lessons/lesson-4-discard) | Implements void/combination retention, lone AK preference, pickup discard, next void against a third-seat lone, lead-back signalling and ordered-dealer caution. Observed public opening leads can affect otherwise close void preferences. |
| [5: Leads](https://ohio-euchre.vercel.app/lessons/lesson-5-what-to-lead) | Covers ace exposure and suit length, K-x/KQ/AK leads, support for a third-seat maker, bower disclosure, stopping needless double draws, next-call low trump, retaining boss-plus-trump after a cut, drawing an ordered right, and fourth-trick exceptions. The exact endgame solver remains available to override these recommendations. |
| [6: Alone](https://ohio-euchre.vercel.app/lessons/lesson-6-when-to-call-alone) | Implements broader lone shapes, missing-bower possibilities, position/score distinctions and the eight-point exception. All legal lone calls were already searched; this changes the model of subsequent play and auction continuations. |
| [7: Review](https://ohio-euchre.vercel.app/lessons/lesson-7-review-of-previous-lessons) | Consolidates the preceding groups; no duplicate rule layer. Includes partner support, next/reverse-next, voids/sets, discard signals, lone defense and fourth-trick considerations. |
| [8: Partnership](https://ohio-euchre.vercel.app/lessons/lesson-8-be-a-good-partner) | Uses public card/void memory, observed bid/lead tendencies, lead-back conventions and avoidance of unnecessary partner-trump draws. Existing search maximizes partnership value. It does not inspect a partner's private hand or infer cards from UI timing. |
| [9: End play](https://ohio-euchre.vercel.app/lessons/lesson-9-end-play) | Adds the early-play proposal to yield the lead while retaining a boss plus another trump. The existing exact last-two-trick solver considers all continuations in each sampled world, including end-play and counter-end-play choices. This remains an imperfect-information approximation. |
| [10.1: Exceptions](https://ohio-euchre.vercel.app/lessons/lesson-10-advanced-play-example-1) | Adds a conditional inexpensive overtrump of partner's ace when public voids and a reserved right support the plan; also retains live side-suit control instead of an ace in the maker's revealed void. No blanket prohibition on overtaking partner. |
| [10.2: Defense/block](https://ohio-euchre.vercel.app/lessons/lesson-10-advanced-play-example-2) | Adds trump-drawing defense when multiple side aces may benefit against an ordered dealer, a public-equivalence pickup signal, and score-dependent first-seat blocking followed by a trump lead. Does not label intuition as card knowledge. |
| [10.3: Recovery](https://ohio-euchre.vercel.app/lessons/lesson-10-advanced-play-example-3) | Adds protected-trump preservation, loser shedding, avoiding premature overtrumps, and switching from a failed sweep attempt to saving the contract. Endgame search can find ducking/counter-end-play alternatives. |
| [10.4: Match examples](https://ohio-euchre.vercel.app/lessons/lesson-10-advanced-play-example-4) | Adds weak dealer pickup shapes with side control, protected-left retention, giving partner entries, and bower-aware hand evaluation. The left's effective suit is engine-enforced. |
| [10.5: Match examples](https://ohio-euchre.vercel.app/lessons/lesson-10-advanced-play-example-5) | Covers boss-plus-trump retention, no-trump next proposals with side aces, legal defensive trump leads, public void/card tracking and the hidden-left possibility. No hidden card is treated as located merely because the narrative example shows it. |

## Advice deliberately not used as a decision rule

- **Hot cards / luck streaks:** each hand uses a fresh independent shuffle. Previous luck supplies no evidence about the next deal. No streak bonus is added.
- **Physical tells, bid confidence or pauses:** these are absent from the bot's observation boundary. UI animation and compute timing are not used as signals.
- **Redealing after everyone passes:** the user's selected rules require stick-the-dealer; the guide also discusses other variants. Those do not override the chosen rules.
- **Absolute slogans:** advice such as avoiding trump on defense or never overtaking partner is conditional, as the advanced lessons themselves illustrate. Search alternatives remain unrestricted.
- **Guaranteed partner conventions:** public signals and bidding color preferences are policy assumptions, not hard constraints on sampled deals. Previous bid-inference experiments did not establish a reliable gain, so these rules do not silently replace the sampler with a hand-strength oracle.

## Validation plan

1. Tactical checks cover guide motifs and counterconditions; all six groups and the combined policy complete legal full games. Observation tests check private-hand invariance, legal-alternative coverage and the separation of real public learning from simulated play.
2. An exploratory study compares seven variants against the unchanged SearchBot on 16 duplicate seed pairs at 16 samples per decision, starting at seed 904000. Each seed is played with the candidate on both partnerships. Pilots select a candidate; their results are not promotion evidence.
3. Select one candidate by pilot match wins, preferring a simpler single group on ties. Freeze it, then run 64 fresh duplicate pairs at the UI Standard depth of 96 samples, seeds 905000–905063. Record the selection before running this holdout. Require a positive paired interval and exact paired sign-test p < 0.05 before replacing the established default. An inconclusive or negative result retains the default.
4. All reports, including losses, remain under `eval/results/`. No win-rate claim is pooled across different strategies, budgets or opponents. Neither tactical agreement nor a benchmark advantage proves optimal Euchre play.

## Exploratory pilot results

The pilot played 32 matches per candidate, with both sides using 16 samples. These outcomes are **selection data**, not evidence for changing the UI default.

| Candidate | Wins–losses against current search |
|---|---:|
| All groups | 16–16 |
| Bidding | 13–19 |
| Loner shapes | 15–17 |
| Discards | 16–16 |
| Leads | 15–17 |
| Follow play | 17–15 |
| Signals | 13–19 |

[Raw pilot](../eval/results/ohio-component-pilot.json). The follow-play group was selected for the fixed-size Standard-budget holdout under a [recorded plan](../eval/results/ohio-holdout-plan.json). A dealer-lone pickup projection received a regression fix after the pilot; it affects the combined policy when both loner and discard groups are enabled, not the selected follow-only candidate or the single-group variants. Source hashes distinguish the runs. An additional 32-pair full-guide control at 96 samples, seeds 906000–906031, evaluates the combined policy at the UI budget; it is a secondary exploratory comparison and cannot independently promote a different pilot candidate.

## Reproduce

```bash
python3 -m pytest tests/test_ohio.py
python3 -m eval.ohio_study --pairs 16 --samples 16 --seed 904000 --workers 4
python3 -m eval.matches --agent ohio --pairs 64 --samples 96 --seed 905000 --workers 4
```

Use `ohio-bidding`, `ohio-loner`, `ohio-discard`, `ohio-lead`, `ohio-follow` or `ohio-signals` to isolate one group. `ohio` enables the entire guide policy. Runtime training, accounts and external model services are not required.

## Standard-depth combined control and latency

The current combined guide policy scored **28–36** in its secondary 64-match control at 96 samples, over 719 hands. Its paired 95% interval was **33.2–54.3%**, exact paired p = **0.388**. This did not demonstrate an advantage, so the whole bundle is not promoted. [Raw control](../eval/results/ohio-full-standard-control.json).

The follow-only candidate was separately profiled on the same 255 non-forced positions at every UI depth. On this Mac, under concurrent benchmark workloads:

| Samples | Mean | p95 | Slowest measured |
|---|---:|---:|---:|
| 32 | 0.042s | 0.107s | 0.131s |
| 96 | 0.123s | 0.319s | 0.378s |
| 256 | 0.329s | 0.857s | 1.067s |

These are workload measurements, not worst-case bounds. [Raw latency](../eval/results/ohio-follow-ui-latency.json). All **269 tests** passed at this checkpoint, including the existing rule/HTTP suite, guide tactics, private-information boundaries, public-profile isolation, empty-group baseline equivalence and serial/parallel reproducibility.

## Final adoption decision

The preselected follow-only candidate scored **66–62** over **128 fresh Standard-depth matches** (1,386 hands). The paired 95% interval was **44.7–58.5%**, and exact paired sign-test p = **0.824**. It did **not** meet the pre-recorded promotion criteria. [Raw holdout](../eval/results/ohio-follow-standard-holdout.json).

**The current UI/default SearchBot is retained.** The full guide bundle and the six individual groups remain explicit CLI research candidates. This preserves the existing setup as requested; it does not assert that the guide is generally inferior or that no individual tactic could help in a different model. Many of the guide's tactical choices are already among the unrestricted actions evaluated by current search, and its late-hand maneuvers are already considered by exact sampled-world solving.

The study recorded **416 full benchmark matches**, including exploratory pilots, the combined Standard control and the preselected holdout. Win rates are not pooled across these conditions. All **269 tests** passed, and runtime agent/rule/model hashes match the frozen holdout plan. [Machine-readable decision](../eval/results/ohio-adoption-decision.json).
