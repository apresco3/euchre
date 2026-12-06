# Euchre AI

A euchre game engine and a set of AI agents (heuristic, Monte Carlo, and optionally reinforcement learning), plus an evaluation harness for benchmarking them against each other.

> **Status:** Early development. See the [Roadmap](#roadmap).

## Goals

- Build a correct, well-tested euchre engine with no AI logic inside it.
- Build agents that only see what a real player could see (no cheating through hidden information).
- Compare agents rigorously: thousands of games, duplicate deals, confidence intervals.
- Ship a playable demo where a human can sit in with a bot partner.

## Project Structure

```
euchre/
  engine/     # rules, state, trick resolution (no AI)
  agents/     # random bot, heuristic bot, Monte Carlo bot
  eval/       # tournament runner and statistics
  tests/      # unit tests for rules and agents
README.md
```

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install pytest
pytest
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

## Design Decisions

*Fill these in as you make them. They make good interview talking points.*

- **Card representation:** _TBD (int 0-23 vs. enum/dataclass, and why)_
- **Game state:** _TBD (mutable vs. immutable, and the impact on search performance)_
- **Left bower handling:** _TBD (e.g., an `effective_suit(card, trump)` helper)_
- **Observation boundary:** _TBD (how agents are prevented from seeing hidden information)_

## Agents

| Agent | Description | Status |
|---|---|---|
| Random | Plays a random legal move | Planned |
| Heuristic | Rule-based trump calling and card play | Planned |
| Determinized Monte Carlo | Samples hidden hands consistent with observations, simulates, picks the best move | Planned |
| ISMCTS | Information Set Monte Carlo Tree Search | Stretch |
| RL (self-play) | Learned policy trained via self-play | Stretch |

## Evaluation

- Seeded RNG so every result is reproducible.
- **Duplicate deals:** each deal is played multiple times with seats swapped, so card luck cancels out.
- Win rates reported with confidence intervals over tens of thousands of games.
- Throughput tracked (simulations per second) to measure optimization work.

Results will be added here as they are produced.

## Roadmap

- [ ] Rules documented
- [ ] Deck, shuffle, deal (seeded RNG)
- [ ] Trick resolution, including bowers
- [ ] Full hand loop: trump calling, play, scoring
- [ ] Going alone and stick the dealer
- [ ] Agent interface and observation boundary
- [ ] Random and heuristic baselines
- [ ] Evaluation harness with duplicate deals
- [ ] Determinized Monte Carlo agent
- [ ] Performance profiling and optimization
- [ ] Web demo (play against the bots)
- [ ] Stretch: ISMCTS and/or reinforcement learning agent

## License

TBD