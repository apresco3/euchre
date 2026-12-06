"""Information-constrained determinized search with exact late-hand solving.

This is an approximation to imperfect-information play, not an equilibrium solver.
Every candidate uses the same sampled deals to reduce comparison variance.
"""

from functools import lru_cache
from random import Random
from time import perf_counter

from agents.bots import Decision, heuristic_action
from engine.cards import make_deck, effective_suit
from engine.game import Game, hand_points, trick_winner, card_power

DECK = tuple(make_deck())
IDS = {c: i for i, c in enumerate(DECK)}


def action_context(obs, action):
    """Explain the chosen action's public consequence without leaking private cards."""
    if action.kind == "pass":
        return "Keep the auction open rather than commit the partnership to a trump suit."
    if action.kind == "call":
        who = "Play without a partner" if action.alone else "Commit the partnership"
        pickup = " The dealer must pick up the upcard." if obs.round == 1 else ""
        return f"{who} to win at least three tricks with {action.suit.value} as trump.{pickup}"
    if action.kind == "discard":
        return "This discard leaves the best estimated continuation among the six choices."
    if action.kind == "play":
        if not obs.trick:
            return f"Lead {effective_suit(action.card, obs.trump).value}; everyone else must follow that suit if able."
        before = trick_winner(obs.trick, obs.trump)
        after = trick_winner((*obs.trick, (obs.seat, action.card)), obs.trump)
        if after == obs.seat:
            return "This card takes the lead in the current trick so far."
        if before % 2 == obs.seat % 2:
            return "Leave the partner's card ahead in the current trick."
        return "This card does not overtake the current winner; search compares the rest of the hand."
    return "Advance to the next hand."


def sample_world(obs, rng, uniform=False):
    """Sample remaining cards subject to public voids, upcard and own discard.

    Uniform rejection samples are used when possible; randomized constrained
    assignment is a bounded fallback. With uniform=True, one rejection draw
    is followed, if necessary, by an exact completion-counting fallback. Both
    branches then have the uniform allocation prior. Bids are not treated as
    proof of strength.
    """
    played = {c for t in obs.history for _, c in t.cards} | {c for _, c in obs.trick}
    excluded = played | set(obs.hand)
    known_kitty = []
    if obs.own_discard is not None:
        known_kitty.append(obs.own_discard)
    if obs.round == 2 or (obs.phase == "bid" and obs.round == 1):
        if obs.upcard not in known_kitty:
            known_kitty.append(obs.upcard)
    excluded.update(known_kitty)
    unknown = [c for c in DECK if c not in excluded]
    voids = [set() for _ in range(4)]
    if obs.trump:
        for trick in [t.cards for t in obs.history] + [obs.trick]:
            if not trick:
                continue
            led = effective_suit(trick[0][1], obs.trump)
            for p, c in trick[1:]:
                if effective_suit(c, obs.trump) != led:
                    voids[p].add(led)
    seats = [s for s in range(4) if s != obs.seat]
    capacities = {s: obs.counts[s] for s in seats}
    capacities[4] = len(unknown) - sum(capacities.values())
    def allowed(c, seat):
        if seat == 4:
            return True
        if obs.trump and effective_suit(c, obs.trump) in voids[seat]:
            return False
        if c == obs.upcard and seat != obs.dealer:
            return False
        return True
    assigned = None
    for _ in range(1 if uniform else 80):
        rng.shuffle(unknown)
        proposal, offset = {}, 0
        for s, n in capacities.items():
            proposal[s] = unknown[offset:offset + n]
            offset += n
        if all(allowed(c, s) for s, cards in proposal.items() for c in cards):
            assigned = proposal
            break
    if assigned is None and uniform:
        from agents.sampling import uniform_destinations
        # Deterministic ordering lets repeated samples share the counting tree.
        destinations=tuple(capacities)
        cards=sorted(unknown,key=lambda c: (sum(allowed(c,s) for s in destinations),IDS[c]))
        masks=tuple(sum(1<<i for i,s in enumerate(destinations) if allowed(c,s)) for c in cards)
        slots=tuple(capacities[s] for s in destinations)
        assigned={s:[] for s in destinations}
        for card,index in zip(cards,uniform_destinations(masks,slots,rng)):
            assigned[destinations[index]].append(card)
    if assigned is None:
        assigned = {s: [] for s in capacities}
        remaining = dict(capacities)
        rng.shuffle(unknown)
        ordered = sorted(unknown, key=lambda c: sum(allowed(c, s) and capacities[s] > 0 for s in capacities))
        def fill(i):
            if i == len(ordered):
                return True
            c = ordered[i]
            options = [s for s in capacities if remaining[s] and allowed(c, s)]
            rng.shuffle(options)
            for s in options:
                assigned[s].append(c)
                remaining[s] -= 1
                if fill(i + 1):
                    return True
                remaining[s] += 1
                assigned[s].pop()
            return False
        if not fill(0):
            raise ValueError("Observation has no consistent hidden-card assignment")
    hands = [list(obs.hand) if s == obs.seat else list(assigned[s]) for s in range(4)]
    kitty = known_kitty + assigned[4]
    # The round-one upcard is face-up, outside the three-card kitty until picked up.
    if obs.phase == "bid" and obs.round == 1:
        kitty.remove(obs.upcard)
    return Game(
        rng=rng, dealer=obs.dealer, scores=list(obs.scores), hands=hands, kitty=kitty,
        phase=obs.phase, round=obs.round, turn=obs.turn, upcard=obs.upcard,
        trump=obs.trump, caller=obs.caller, alone=obs.alone, trick=list(obs.trick),
        history=list(obs.history), bids=list(obs.bids), tricks=list(obs.tricks),
        discards={obs.seat: obs.own_discard} if obs.own_discard else {},
    )


def clone_world(g):
    # Cards and historical Trick objects are immutable, so no deep copy is needed.
    return Game(
        rng=g.rng, dealer=g.dealer, scores=list(g.scores), hands=[h[:] for h in g.hands],
        kitty=g.kitty[:], phase=g.phase, round=g.round, turn=g.turn, upcard=g.upcard,
        trump=g.trump, caller=g.caller, alone=g.alone, trick=g.trick[:],
        history=g.history[:], bids=g.bids[:], tricks=g.tricks[:], discards=dict(g.discards),
    )


def utility(points, scores, team):
    value = points[team] - points[1 - team]
    if scores[team] + points[team] >= 10:
        return 12.0
    if scores[1 - team] + points[1 - team] >= 10:
        return -12.0
    return float(value)


@lru_cache(maxsize=4)
def trump_tables(trump):
    """Rank lookups shared by all sampled worlds of the same trump."""
    effective=tuple(effective_suit(c,trump) for c in DECK)
    powers={s:tuple(card_power(c,trump,s) for c in DECK) for s in set(effective)}
    return effective,powers


def solve_endgame(g, team, value_fn=None, value_bounds=(-12,12)):
    """Exact partnership minimax within ONE sampled world, not omniscient live play."""
    trump = g.trump
    value_fn = value_fn or utility
    active = tuple(p for p in range(4) if p != g.inactive)
    effective,powers = trump_tables(trump)
    def nxt(p):
        return active[(active.index(p) + 1) % len(active)]
    @lru_cache(maxsize=30000)
    def search(hands, turn, trick, won):
        if not any(hands[p] for p in active):
            points = hand_points(g.caller, g.alone, (won, 5 - won))
            return value_fn(points, g.scores, team)
        # Once both the contract and failed sweep are settled, later cards
        # cannot change hand points. This is exact for score-only utilities.
        remaining=(sum(len(hands[p]) for p in active)+len(trick))//len(active)
        tricks=(won,5-remaining-won)
        makers=g.caller%2
        if tricks[1-makers]>=3 or (tricks[makers]>=3 and tricks[1-makers]>=1):
            return value_fn(hand_points(g.caller,g.alone,tricks),g.scores,team)
        cards = hands[turn]
        led = effective[trick[0][1]] if trick else None
        follow = tuple(c for c in cards if effective[c] == led)
        values = []
        for c in follow or cards:
            new_hands = list(hands)
            new_hands[turn] = tuple(x for x in cards if x != c)
            new_trick = trick + ((turn, c),)
            if len(new_trick) == len(active):
                ranking = powers[effective[new_trick[0][1]]]
                winner = max(new_trick, key=lambda play: ranking[play[1]])[0]
                value = search(tuple(new_hands), winner, (), won + (winner % 2 == 0))
            else:
                value = search(tuple(new_hands), nxt(turn), new_trick, won)
            values.append(value)
            if (turn % 2 == team and value == value_bounds[1]) or (turn % 2 != team and value == value_bounds[0]):
                break
        return (max if turn % 2 == team else min)(values)
    hands = tuple(tuple(sorted(IDS[c] for c in h)) for h in g.hands)
    return search(hands, g.turn, tuple((p, IDS[c]) for p, c in g.trick), g.tricks[0])


def rollout(g, team, exact_tricks=2, bid_policy=None, value_fn=None, value_bounds=(-12,12), action_policy=None):
    value_fn = value_fn or utility
    policy = action_policy or heuristic_action
    while g.phase not in ("hand_over", "game_over"):
        # Solve the configured late-hand horizon; earlier play uses a public-info policy.
        active_cards = sum(len(h) for p, h in enumerate(g.hands) if p != g.inactive)
        if g.phase == "play" and active_cards <= (3 if g.alone else 4)*exact_tricks:
            return solve_endgame(g, team, value_fn, value_bounds)
        observation=g.observe()
        g.apply(bid_policy(observation) if bid_policy and g.phase=="bid" else policy(observation))
    return value_fn(g.last_points, [s - p for s, p in zip(g.scores, g.last_points)], team)


class SearchBot:
    def __init__(self, samples=80, seed=None, exact_tricks=2):
        self.samples = max(1, int(samples))
        self.rng = Random(seed)
        self.exact_tricks = exact_tricks

    def preferred_action(self, obs):
        return heuristic_action(obs)

    def sample_hidden_world(self,obs):
        return sample_world(obs,self.rng)

    def world_weight(self, obs, world):
        return 1.0

    def belief_active(self, obs):
        return False

    def evaluate_world(self, world, team):
        return rollout(world,team,self.exact_tricks)

    def decide(self, obs):
        start = perf_counter()
        legal = obs.legal
        if len(legal) == 1:
            return Decision(legal[0], "Only one legal action is available.", elapsed=perf_counter() - start)
        totals = [0.0 for _ in legal]
        weight_sum = 0.0
        weight_squares = 0.0
        for _ in range(self.samples):
            world = self.sample_hidden_world(obs)
            weight = self.world_weight(obs, world)
            weight_sum += weight
            weight_squares += weight * weight
            for i, action in enumerate(legal):
                sim = clone_world(world)
                sim.apply(action)
                totals[i] += weight * self.evaluate_world(sim, obs.seat % 2)
        estimates = [v / weight_sum for v in totals]
        # Stable, policy-based tie-breaking avoids arbitrary aggressive lone bids.
        preferred = self.preferred_action(obs)
        best = max(range(len(legal)), key=lambda i: (round(estimates[i], 10), legal[i] == preferred, not legal[i].alone))
        ranked = tuple(sorted(zip((a.key for a in legal), estimates), key=lambda x: x[1], reverse=True))
        margin = estimates[best] - sorted(estimates, reverse=True)[1]
        comparison = (f"The closest alternative is {margin:.2f} lower. " if margin > .00001
                      else "Another choice ties on sampled value; policy tie-breaking applies. ")
        description = (
            f"{action_context(obs, legal[best])} "
            f"Best sampled team value: {estimates[best]:+.2f}. {comparison}"
            f"Compared {len(legal)} legal actions on {self.samples} shared hidden deals "
            "consistent with known cards and revealed voids, with exact search for the "
            f"last {self.exact_tricks} tricks. Estimates are approximate."
        )
        if self.belief_active(obs):
            effective = weight_sum * weight_sum / weight_squares
            description += f" Public bids softly weight the deals (effective sample size {effective:.0f}/{self.samples}); this is an opponent-model assumption, not knowledge of their cards."
        return Decision(legal[best], description, ranked, self.samples, perf_counter() - start)


class DeeperSearchBot(SearchBot):
    def __init__(self, samples=80, seed=None):
        super().__init__(samples, seed, exact_tricks=3)
