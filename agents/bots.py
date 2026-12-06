"""Bots consume Observation, never a live Game or its hidden hands."""

from dataclasses import dataclass
from random import Random

from engine.cards import Rank, Suit, effective_suit, make_deck
from engine.game import Action, card_power, trick_winner


DECK = tuple(make_deck())


@dataclass(frozen=True)
class Decision:
    action: Action
    explanation: str
    estimates: tuple[tuple[str, float], ...] = ()
    samples: int = 0
    elapsed: float = 0.0
    value_kind: str = "points"


def strength(hand, trump):
    """Approximate control of a five-card hand, including bower dependencies."""
    trumps = [c for c in hand if effective_suit(c, trump) == trump]
    values = {Rank.ACE: 1.05, Rank.KING: .65, Rank.QUEEN: .45, Rank.TEN: .25, Rank.NINE: .15}
    value = sum((1.65 if c.suit == trump else 1.35) if c.rank == Rank.JACK
                else values[c.rank] for c in trumps)
    value += max(0, len(trumps) - 2) * .35
    for suit in Suit:
        if suit == trump:
            continue
        cards = [c for c in hand if effective_suit(c, trump) == suit]
        if any(c.rank == Rank.ACE for c in cards):
            value += .85 if len(cards) <= 2 else .6
        if not cards and trumps:
            value += .2
    return value


def discard_card(hand, trump):
    return max(hand, key=lambda c: strength([x for x in hand if x != c], trump))


def heuristic_action(obs):
    legal = obs.legal
    if len(legal) == 1:
        return legal[0]
    if obs.phase == "discard":
        return Action("discard", card=discard_card(obs.hand, obs.trump))
    if obs.phase == "bid":
        candidates = []
        for a in legal:
            if a.kind != "call" or a.alone:
                continue
            hand = list(obs.hand)
            if obs.round == 1 and obs.seat == obs.dealer:
                hand.append(obs.upcard)
                hand.remove(discard_card(hand, a.suit))
            value = strength(hand, a.suit)
            if obs.round == 1 and obs.seat != obs.dealer:
                value += .35 if obs.seat % 2 == obs.dealer % 2 else -.4
            candidates.append((value, a))
        value, best = max(candidates, key=lambda x: x[0])
        threshold = 3.05 if obs.round == 1 else 2.95
        if Action("pass") in legal and value < threshold:
            return Action("pass")
        if value >= 5.3:
            return Action("call", suit=best.suit, alone=True)
        return best
    if obs.phase != "play":
        return legal[0]
    trump = obs.trump
    played = {c for t in obs.history for _, c in t.cards} | {c for _, c in obs.trick}
    def cost(c):
        if effective_suit(c, trump) == trump:
            return card_power(c, trump, trump) + 5
        # A singleton discard creates a void; preserve aces.
        count = sum(effective_suit(x, trump) == c.suit for x in obs.hand)
        return c.rank.value + (7 if c.rank == Rank.ACE else 0) + .4 * count
    if obs.trick:
        winner = trick_winner(obs.trick, trump)
        winners = [a for a in legal if trick_winner((*obs.trick, (obs.seat, a.card)), trump) == obs.seat]
        if winner % 2 == obs.seat % 2:
            return min(legal, key=lambda a: cost(a.card))
        if winners:
            return min(winners, key=lambda a: cost(a.card))
        return min(legal, key=lambda a: cost(a.card))
    unseen = [c for c in DECK if c not in played and c not in obs.hand]
    bosses = [a for a in legal if not any(
        effective_suit(c, trump) == effective_suit(a.card, trump)
        and card_power(c, trump, effective_suit(a.card, trump)) > card_power(a.card, trump, effective_suit(a.card, trump))
        for c in unseen)]
    trumps = [a for a in legal if effective_suit(a.card, trump) == trump]
    # Makers draw trump with control; otherwise cash side-suit winners.
    if obs.caller % 2 == obs.seat % 2 and len(trumps) >= 2:
        boss_trumps = [a for a in bosses if a in trumps]
        if boss_trumps:
            return max(boss_trumps, key=lambda a: cost(a.card))
    side_bosses = [a for a in bosses if effective_suit(a.card, trump) != trump]
    if side_bosses:
        return min(side_bosses, key=lambda a: sum(x.suit == a.card.suit for x in obs.hand))
    if bosses:
        return max(bosses, key=lambda a: cost(a.card))
    return min(legal, key=lambda a: cost(a.card))


class HeuristicBot:
    def decide(self, obs):
        action = heuristic_action(obs)
        return Decision(action, "Rule-based play: preserve control, follow suit, and avoid overtaking a winning partner.")


class RandomBot:
    def __init__(self, seed=None):
        self.rng = Random(seed)

    def decide(self, obs):
        return Decision(self.rng.choice(obs.legal), "Random legal action (benchmark baseline).")
