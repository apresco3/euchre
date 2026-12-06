"""Ohio Euchre lesson-policy candidates, evaluated before changing the default.

Original implementation of strategic ideas from lessons 1–10 (all five advanced
examples). Advice is conditional, not knowledge of another player's cards.
See docs/ohio-strategy-audit.md for sources, coverage and promotion criteria.
"""

from dataclasses import replace
from functools import partial

from agents.bots import DECK, Decision, heuristic_action, strength
from agents.search import SearchBot, rollout
from agents.public_profile import PublicProfile
from engine.cards import Card, Rank, Suit, effective_suit
from engine.game import Action, card_power, trick_winner

GROUPS = frozenset(("bidding", "loner", "discard", "lead", "follow", "signals"))
COLORS = (frozenset((Suit.CLUBS, Suit.SPADES)), frozenset((Suit.DIAMONDS, Suit.HEARTS)))


def same_color(a, b):
    return any(a in color and b in color for color in COLORS)


def next_suit(suit):
    return next(other for other in Suit if other != suit and same_color(suit, other))


def public_voids(obs):
    voids = [set() for _ in range(4)]
    if obs.trump:
        for trick in [t.cards for t in obs.history] + [obs.trick]:
            if not trick:
                continue
            led = effective_suit(trick[0][1], obs.trump)
            for seat, card in trick[1:]:
                if effective_suit(card, obs.trump) != led:
                    voids[seat].add(led)
    return voids


def known_out(obs):
    cards = {c for t in obs.history for _, c in t.cards} | {c for _, c in obs.trick}
    if obs.round == 2:
        cards.add(obs.upcard)
    if obs.own_discard:
        cards.add(obs.own_discard)
    return cards


def suit_cards(hand, suit, trump):
    return [c for c in hand if effective_suit(c, trump) == suit]


def side_aces(hand, trump):
    return [c for c in hand if c.rank == Rank.ACE and effective_suit(c, trump) != trump]


def has(hand, suit, rank):
    return Card(suit, rank) in hand


def loner_shape(hand, trump):
    """Broader potential lone shapes; the search still compares partner play."""
    trumps = suit_cards(hand, trump, trump)
    sides = [c for c in hand if effective_suit(c, trump) != trump]
    bowers = [c for c in trumps if c.rank == Rank.JACK]
    aces = side_aces(hand, trump)
    side_suits = {c.suit for c in sides}
    ak = any(has(sides, s, Rank.ACE) and has(sides, s, Rank.KING) for s in side_suits)
    if len(trumps) >= 4:
        return True
    if len(trumps) == 3:
        return (bool(bowers) and (len(side_suits) == 1 or len(aces) == 2)
                or all(has(trumps, trump, r) for r in (Rank.ACE, Rank.KING, Rank.QUEEN)) and ak)
    if len(bowers) == 2 and ak:
        return True
    right = has(trumps, trump, Rank.JACK)
    return right and (len(trumps) == 2 and len(aces) == 2 and ak
                     or len(trumps) == 1 and len(aces) == 3)


def guided_discard(obs, profile=None):
    hand, trump = obs.hand, obs.trump
    trumps = suit_cards(hand, trump, trump)
    # On a dealer lone, three trumps + AK in one side suit is preferred to
    # three trumps + two singleton aces. Do not apply this to partner calls.
    if obs.alone and obs.caller == obs.seat and len(trumps) == 3:
        for suit in Suit:
            if suit != trump and has(hand, suit, Rank.ACE) and has(hand, suit, Rank.KING):
                other = [c for c in side_aces(hand, trump) if c.suit != suit]
                if other:
                    return Action("discard", card=other[0])
    # When third seat calls alone, first lead is from dealer's partner;
    # creating a next void lets dealer trump that conventional opening.
    if obs.alone and obs.caller % 2 != obs.seat % 2 and (obs.caller - obs.dealer) % 4 == 3 and trumps:
        cards = suit_cards(hand, next_suit(trump), trump)
        if len(cards) == 1:
            return Action("discard", card=cards[0])
    def retained_value(discard):
        remaining = [c for c in hand if c != discard]
        suits = {effective_suit(c, trump) for c in remaining}
        pairs = sum(has(remaining, s, Rank.KING) and has(remaining, s, Rank.QUEEN) for s in Suit if s != trump)
        # Control protects aces/trump; voids and connected side cards break ties.
        adaptation = 0
        if profile and any(effective_suit(c, trump) == trump for c in remaining):
            first=(obs.dealer+1)%4
            if obs.alone and first==(obs.caller+2)%4:first=(first+1)%4
            leads=profile[1][first]
            if sum(leads)>=4:
                discarded_suit=effective_suit(discard,trump)
                if discarded_suit!=trump and discarded_suit not in suits:
                    category=1 if same_color(discarded_suit,trump) else 2
                    adaptation=.3*leads[category]/sum(leads)
        return strength(remaining, trump) + .45 * (4 - len(suits)) + .4 * pairs + adaptation
    return max(obs.legal, key=lambda a: retained_value(a.card))


def bidding_hand(obs, suit, groups, alone=False):
    hand = list(obs.hand)
    if obs.round == 1 and obs.seat == obs.dealer:
        hand.append(obs.upcard)
        discard_obs = replace(obs, hand=tuple(hand), phase="discard", trump=suit,
                              caller=obs.seat, alone=alone,
                              legal=tuple(Action("discard", card=c) for c in hand))
        hand.remove((guided_discard(discard_obs) if "discard" in groups else heuristic_action(discard_obs)).card)
    return hand


def guided_bid(obs, groups, profile=None):
    baseline = heuristic_action(obs)
    normal = [a for a in obs.legal if a.kind == "call" and not a.alone]
    relative = (obs.seat - obs.dealer) % 4
    team = obs.seat % 2
    ranked = []
    for action in normal:
        hand = bidding_hand(obs, action.suit, groups)
        trumps = suit_cards(hand, action.suit, action.suit)
        aces = side_aces(hand, action.suit)
        green_aces = [c for c in aces if not same_color(c.suit, action.suit)]
        two_suited = len({effective_suit(c, action.suit) for c in hand}) <= 2
        value = strength(hand, action.suit)
        if obs.round == 1:
            value += .35 if relative == 2 else -.4 if relative in (1, 3) else 0
        preferred_color = (action.suit == next_suit(obs.upcard.suit) if relative in (1, 3)
                           else not same_color(action.suit, obs.upcard.suit))
        if obs.round == 2 and preferred_color:
            value += .5
        threshold = (3.05 if obs.round == 1 else 2.95) + (.45 if relative == 3 else 0)
        if profile and relative==2 and obs.round==1:
            calls,auctions=profile[0][obs.dealer]
            if auctions>=12:
                threshold += .2 if calls/auctions>.5 else -.2 if calls/auctions<.15 else 0
        if obs.scores[1-team] >= 8 and obs.scores[team] < 9:
            threshold += .3
        shape = len(trumps) >= 3 and two_suited
        if relative == 0 and obs.round == 1:
            shape |= len(trumps) >= 2 and bool(green_aces)
            shape |= obs.upcard.rank == Rank.JACK and len(trumps) >= 2
        if relative == 2 and obs.round == 1:
            shape |= len(trumps) >= 2 and bool(aces)
        if obs.round == 2 and preferred_color:
            if relative in (1, 3):
                shape |= bool(green_aces) and (len(trumps) >= 1 or len(aces) >= 2)
            else:
                shape |= len(trumps) >= 2 and has(trumps, action.suit, Rank.KING) and bool(aces)
        # Preserve partner's potential dealer lone when the right is up.
        if relative == 2 and obs.round == 1 and obs.upcard.rank == Rank.JACK and len(trumps) < 3:
            shape = False
            threshold = float("inf")
        if relative == 3 and len(trumps) <= 2 and not aces:
            shape = False
            threshold = float("inf")
        lone_hand = bidding_hand(obs, action.suit, groups, alone=True) if "loner" in groups else hand
        lone = "loner" in groups and loner_shape(lone_hand, action.suit)
        if relative == 3:
            lone &= len(trumps) >= 4 or strength(hand, action.suit) >= 5.0
        if obs.scores[team] >= 9 and len(trumps) < 4:
            lone = False
        ranked.append((value, action, shape or value >= threshold, lone))
    eligible = [row for row in ranked if row[2] or row[3]]
    value, action, acceptable, alone = max(eligible or ranked, key=lambda row: row[0])
    if "bidding" not in groups:
        if baseline.kind != "call":
            # A recognisable lone can be worth considering even when the old
            # scalar threshold passes. This remains a tested policy assumption.
            choices = [row for row in ranked if row[3]]
            return Action("call", suit=max(choices, key=lambda r: r[0])[1].suit, alone=True) if choices else baseline
        row = next(row for row in ranked if row[1].suit == baseline.suit)
        return Action("call", suit=baseline.suit, alone=row[3]) if "loner" in groups else baseline
    # A first-seat donation limits a possible four-point opposing lone to two.
    # It is a score-dependent rollout hypothesis, never a forced search action.
    if obs.round == 1 and relative == 1 and obs.scores[team] >= 6 and obs.scores[team] - obs.scores[1-team] >= 3 and obs.scores[1-team] < 8:
        trumps = suit_cards(obs.hand, obs.upcard.suit, obs.upcard.suit)
        stopper = (has(trumps, obs.upcard.suit, Rank.JACK) or len(trumps) >= 3
                   or has(trumps, next_suit(obs.upcard.suit), Rank.JACK) and len(trumps) >= 2)
        if not stopper:
            return Action("call", suit=obs.upcard.suit)
    if obs.scores == (9, 9) and any(c.rank > Rank.TEN for c in obs.hand):
        acceptable = True
    if Action("pass") in obs.legal and not acceptable and not alone:
        return Action("pass")
    # With the loner group disabled, keep the old lone threshold, rather than
    # silently treating every guide-style normal bid as a solo experiment.
    if "loner" not in groups:
        alone = baseline.kind == "call" and baseline.suit == action.suit and baseline.alone
    return Action("call", suit=action.suit, alone=alone)


def leadback_suit(obs):
    partner = (obs.seat + 2) % 4
    discarded = []
    for trick in obs.history:
        led = effective_suit(trick.cards[0][1], obs.trump)
        for seat, card in trick.cards[1:]:
            suit = effective_suit(card, obs.trump)
            if seat == partner and suit != led and suit != obs.trump:
                discarded.append(suit)
    if not discarded:
        return None
    # An ordered dealer's first throw-off can come from a double suit rather
    # than a lead-back invitation. Do not treat it as reliable signalling.
    if partner == obs.dealer and obs.round == 1 and obs.caller != partner:
        return discarded[1] if len(discarded) > 1 else None
    return discarded[0]


def guided_play(obs, groups):
    baseline = heuristic_action(obs)
    trump, team = obs.trump, obs.seat % 2
    partner = (obs.seat + 2) % 4
    trumps = [a for a in obs.legal if effective_suit(a.card, trump) == trump]
    sides = [a for a in obs.legal if effective_suit(a.card, trump) != trump]
    removed = known_out(obs)
    unseen = [c for c in DECK if c not in removed and c not in obs.hand]
    voids = public_voids(obs)
    def power(a):
        return card_power(a.card, trump, effective_suit(a.card, trump))
    def boss(a):
        suit = effective_suit(a.card, trump)
        return not any(effective_suit(c, trump) == suit and card_power(c, trump, suit) > power(a) for c in unseen + list(obs.hand))
    def cost(a):
        c = a.card
        if effective_suit(c, trump) == trump:
            return power(a) + 20
        value = c.rank.value + (8 if c.rank == Rank.ACE else 0)
        if obs.caller % 2 != team and c.suit in voids[obs.caller] and any(effective_suit(x, trump) == trump for x in unseen):
            value -= 9
        return value
    must_win = obs.tricks[team] < 3 and obs.tricks[1-team] >= 2
    if obs.trick:
        led = effective_suit(obs.trick[0][1], trump)
        void = not suit_cards(obs.hand, led, trump)
        winner = trick_winner(obs.trick, trump)
        winners = [a for a in obs.legal if trick_winner((*obs.trick, (obs.seat, a.card)), trump) == obs.seat]
        losers = [a for a in obs.legal if a not in winners]
        if "signals" in groups and obs.seat == obs.dealer and obs.round == 1 and obs.caller == partner:
            # Under the right, left and ace become equivalent future winners.
            # Spending the left shows partner the known pickup ace is retained.
            if led == trump and obs.upcard == Card(trump, Rank.ACE) and Card(trump, Rank.JACK) in [c for _, c in obs.trick] and has(obs.hand, next_suit(trump), Rank.JACK) and has(obs.hand, trump, Rank.ACE):
                return Action("play", card=Card(next_suit(trump), Rank.JACK))
        if "follow" in groups:
            # With a certain right in reserve, an inexpensive trump can take
            # over partner's ace when every remaining opponent is trump-void.
            inactive = (obs.caller + 2) % 4 if obs.alone else None
            remaining = [p for p in range(4) if p not in [s for s, _ in obs.trick] and p not in (obs.seat, inactive)]
            small_winners = [a for a in winners if a.card != Card(trump, Rank.JACK) and effective_suit(a.card, trump) == trump]
            if winner == partner and obs.caller % 2 != team and obs.tricks[team] >= 1 and has(obs.hand, trump, Rank.JACK) and small_winners and all(trump in voids[p] for p in remaining):
                return min(small_winners, key=cost)
            if not must_win and winner % 2 != team and losers:
                if len(obs.trick) == 1 and not obs.alone:
                    return min(losers, key=cost)  # second hand low, partner still plays
                held_trumps = suit_cards(obs.hand, trump, trump)
                protected = len(held_trumps) == 2 and any(c.rank == Rank.JACK for c in held_trumps)
                if void and protected and winners and len(obs.history) < 3:
                    return min(losers, key=cost)  # save a two-trump holding; shed a loser
                if void and obs.alone and obs.caller == obs.seat and obs.tricks[1-team] and winners:
                    return min(losers, key=cost)  # lone failed: recover the contract
        if "signals" in groups and void and winner % 2 == team and not must_win:
            for suit in Suit:
                if suit == trump or suit == led:
                    continue
                cards = suit_cards(obs.hand, suit, trump)
                if has(cards, suit, Rank.ACE) and len(cards) >= 2:
                    chosen = Card(suit, Rank.ACE) if has(cards, suit, Rank.KING) else min(cards, key=lambda c: c.rank)
                    action = Action("play", card=chosen)
                    if action in obs.legal:
                        return action
        if "follow" in groups:
            if winner % 2 == team:
                return min(obs.legal, key=cost)
            return min(winners or list(obs.legal), key=cost)
        return baseline
    if "signals" in groups and not obs.alone:
        signal = leadback_suit(obs)
        choices = [a for a in sides if a.card.suit == signal]
        if choices:
            return max(choices, key=power) if any(boss(a) for a in choices) else min(choices, key=power)
    if "lead" not in groups:
        return baseline
    # Defend a third-seat lone by leading next into dealer partner's void.
    if obs.alone and obs.caller % 2 != team and (obs.caller - obs.dealer) % 4 == 3 and not obs.history:
        choices = [a for a in sides if a.card.suit == next_suit(trump)]
        if choices:
            return min(choices, key=power)
    makers = obs.caller % 2 == team
    aces = [a for a in sides if a.card.rank == Rank.ACE]
    def ace_order(a):
        # Known unavailable cards make an upturned/turned-down ace matter.
        risky = same_color(a.card.suit, trump) or obs.round == 2 and a.card.suit == obs.upcard.suit
        return risky, len(suit_cards(obs.hand, a.card.suit, trump))
    if makers and len(obs.history) == 3 and trumps:
        if obs.caller == partner and obs.tricks[team] == 1:
            return min(trumps, key=power)
        if sides and not any(boss(a) for a in sides):
            return min(sides, key=cost)
    if makers and not obs.alone and trumps:
        own_leads = [t for t in obs.history if t.cards[0][0] == obs.seat and effective_suit(t.cards[0][1], trump) == trump]
        if obs.caller == partner and not own_leads:
            if not obs.history and (obs.caller - obs.dealer) % 4 == 3:
                return max(trumps, key=power)
            bowers = [a for a in trumps if a.card.rank == Rank.JACK]
            if bowers:
                return max(bowers, key=power)
            if len(trumps) >= 2:
                return max(trumps, key=power)
        if obs.caller == obs.seat:
            if not obs.history and obs.round == 1 and (obs.seat-obs.dealer)%4 == 1 and obs.scores[team]>=6 and obs.scores[team]-obs.scores[1-team]>=3 and obs.scores[1-team]<8:
                stopper = (has(obs.hand,trump,Rank.JACK) or len(trumps)>=3
                           or has(obs.hand,next_suit(trump),Rank.JACK) and len(trumps)>=2)
                if not stopper:
                    return min(trumps,key=power)  # lead trump on a donation
            if obs.round == 1 and (obs.seat-obs.dealer)%4 == 1 and obs.upcard.rank == Rank.JACK and not obs.history and len(trumps) >= 2:
                return sorted(trumps,key=power)[-2]  # draw ordered right, retain own top trump
            # A next call with two trump and a side ace: lead low to partner.
            if obs.round == 2 and trump == next_suit(obs.upcard.suit) and len(trumps) == 2 and not own_leads:
                if aces:
                    return min(trumps, key=power)
                if sides:
                    return min(sides, key=cost)
            # End-play / partner entry: retain boss + one trump after a cut.
            if obs.history and obs.history[-1].winner == obs.seat and len(trumps) == 2 and any(boss(a) for a in trumps) and sides and not aces:
                return min(sides, key=cost)
            if own_leads and trumps and aces:
                if trump in voids[partner] and any(effective_suit(c, trump) == trump for c in unseen):
                    return max(trumps, key=power)
                return min(aces, key=ace_order)
    if not makers and trumps and len(aces) >= 2 and (obs.caller - obs.dealer) % 4 == 2 and obs.round == 1 and not obs.history:
        return min(trumps, key=power)  # remove an ordered dealer's possible lone trump
    if makers and trumps and not obs.history:
        boss_trumps = [a for a in trumps if boss(a)]
        if boss_trumps and len(trumps) >= 2:
            return max(boss_trumps, key=power)
    if aces:
        trump_led = any(effective_suit(t.cards[0][1],trump)==trump for t in obs.history)
        safe = [a for a in aces if not ace_order(a)[0] and ace_order(a)[1] <= 2]
        if makers or trump_led or safe or not any(effective_suit(c,trump)==trump for c in unseen):
            return min(safe or aces, key=ace_order)
        # With a different side suit available, defer exposed next/turned-down
        # or long aces until after trump. Do not lead the king from our own AK.
        alternatives = [a for a in sides if not any(a.card.suit==ace.card.suit for ace in aces)]
        if alternatives:
            sides = alternatives
        else:
            return min(aces,key=ace_order)
    side_bosses = [a for a in sides if boss(a)]
    if side_bosses:
        return min(side_bosses, key=lambda a: (same_color(a.card.suit, trump), len(suit_cards(obs.hand, a.card.suit, trump))))
    if sides:
        for suit in Suit:
            cards = [a for a in sides if a.card.suit == suit]
            if len(cards) >= 2 and any(a.card.rank == Rank.KING for a in cards):
                if any(a.card.rank == Rank.QUEEN for a in cards):
                    return next(a for a in cards if a.card.rank == Rank.KING)
                return min(cards, key=power)
        return min(sides, key=lambda a: (len(suit_cards(obs.hand, a.card.suit, trump)), cost(a)))
    return baseline


def ohio_action(obs, groups=GROUPS, profile=None):
    """A legal recommendation from own cards and public history only."""
    if len(obs.legal) == 1:
        return obs.legal[0]
    if obs.phase == "bid" and groups & {"bidding", "loner"}:
        return guided_bid(obs, groups, profile)
    if obs.phase == "discard" and "discard" in groups:
        return guided_discard(obs, profile)
    if obs.phase == "play":
        return guided_play(obs, groups)
    return heuristic_action(obs)


class OhioHeuristicBot:
    def __init__(self, groups=GROUPS):
        self.groups = frozenset(groups)
        self.profile = PublicProfile()
        if self.groups - GROUPS:
            raise ValueError("Unknown Ohio lesson strategy group")

    def decide(self, obs):
        self.profile.update(obs)
        return Decision(ohio_action(obs, self.groups, self.profile.snapshot()), "Lesson-policy recommendation from own cards and public history; no optimality claim.")


class OhioSearchBot(SearchBot):
    def __init__(self, samples=80, seed=None, groups=GROUPS):
        super().__init__(samples, seed)
        self.groups = frozenset(groups)
        self.profile = PublicProfile()
        if self.groups - GROUPS:
            raise ValueError("Unknown Ohio lesson strategy group")
        self.policy = partial(ohio_action, groups=self.groups, profile=self.profile.snapshot())

    def preferred_action(self, obs):
        return self.policy(obs)

    def evaluate_world(self, world, team):
        return rollout(world, team, self.exact_tricks, action_policy=self.policy)

    def decide(self, obs):
        self.profile.update(obs)
        self.policy = partial(ohio_action, groups=self.groups, profile=self.profile.snapshot())
        decision = super().decide(obs)
        if decision.samples:
            return replace(decision, explanation=decision.explanation + " Ohio lesson conventions guide early simulated play; search can override them.")
        return decision


# Explicit factories support ablation without editing the production policy.
OHIO_AGENTS = {"ohio": OhioSearchBot, **{
    "ohio-" + group: partial(OhioSearchBot, groups=frozenset((group,)))
    for group in sorted(GROUPS)
}}
