"""Soft Bayesian bidding inference on top of the information-constrained search.

The likelihood is an explicit approximate behavioral model, not a claim that
passes or calls prove ownership of any card. A contamination mixture leaves
support for unexpected, mistaken, or adversarial bids.
"""

from math import exp, log
import json
from pathlib import Path

from agents.bots import strength, discard_card, heuristic_action
from agents.search import SearchBot,rollout
from engine.cards import Suit


def sigmoid(value):
    return 1.0 / (1.0 + exp(-max(-40.0, min(40.0, value))))


def bid_features(hand, seat, dealer, upcard, round_number):
    """Hand-control values for each eligible trump suit before a call."""
    suits = [upcard.suit] if round_number == 1 else [s for s in Suit if s != upcard.suit]
    values = []
    for suit in suits:
        cards = list(hand)
        if round_number == 1 and seat == dealer:
            cards.append(upcard)
            cards.remove(discard_card(cards, suit))
        value = strength(cards, suit)
        if round_number == 1 and seat != dealer:
            value += .35 if seat % 2 == dealer % 2 else -.4
        values.append(value)
    return suits,values


def bid_probability(hand, seat, dealer, upcard, round_number, key, model=None):
    """Probability of an observed bid under a noisy hand-control policy."""
    suits,values=bid_features(hand,seat,dealer,upcard,round_number)
    params=(model or {}).get("contexts",{}).get(f"{round_number}:{(seat-dealer)%4}",{})
    threshold=params.get("call_threshold",3.05 if round_number==1 else 2.95)
    temperature=params.get("call_temperature",.65)
    forced = round_number == 2 and seat == dealer
    pass_probability = 0.0 if forced else sigmoid((threshold - max(values)) / temperature)
    if key == "pass":
        probability = pass_probability
    else:
        _, suit, alone = key.split(":")
        index = [s.value for s in suits].index(suit)
        weights = [exp((v-max(values))/.65) for v in values]
        suit_probability = weights[index]/sum(weights)
        lone_probability = sigmoid((values[index]-params.get("lone_threshold",5.3))/params.get("lone_temperature",.55))
        probability = (1-pass_probability) * suit_probability * (lone_probability if alone=="1" else 1-lone_probability)
    legal_count = 2*len(suits) + (not forced)
    # 25% unmodeled behavior protects against a misspecified opponent policy.
    return .75*probability + .25/legal_count


def bidding_log_likelihood(obs, world, probability_fn=bid_probability):
    """Reconstruct pre-bid hands from sampled cards and public play history.

    In a round-one hand, the dealer's hidden discard is integrated out, rather
    than selected using the actual game's private discard. Reconstructing it
    must also allow the dealer to have thrown away the upcard itself.
    """
    if not obs.bids:
        return 0.0
    original = [list(h) for h in world.hands]
    for plays in [t.cards for t in obs.history] + [obs.trick]:
        for seat, card in plays:
            original[seat].append(card)
    dealer_options = [(original[obs.dealer], 1.0)]
    if obs.trump and obs.round == 1:
        dealer_hand = original[obs.dealer]
        if obs.phase == "discard":
            dealer_options = [([c for c in dealer_hand if c != obs.upcard], 1.0)]
        elif obs.upcard in dealer_hand:
            discarded = [obs.own_discard] if obs.seat == obs.dealer else world.kitty
            dealer_options = [([c for c in dealer_hand if c != obs.upcard] + [d], 1/len(discarded)) for d in discarded]
        # If the upcard is in the kitty, the dealer's original hand is unchanged.
    round_number = 1
    log_weight = 0.0
    for seat, key in obs.bids:
        if seat != obs.seat:
            if seat == obs.dealer:
                probability = sum(weight*probability_fn(hand,seat,obs.dealer,obs.upcard,round_number,key)
                                  for hand,weight in dealer_options)
            else:
                probability = probability_fn(original[seat],seat,obs.dealer,obs.upcard,round_number,key)
            log_weight += log(probability)
        if seat == obs.dealer and key == "pass":
            round_number = 2
    return log_weight


class InferenceBot(SearchBot):
    def belief_active(self, obs):
        return any(seat!=obs.seat for seat,_ in obs.bids)

    def world_weight(self, obs, world):
        # Temper the posterior to avoid overconfidence about another search bot's
        # behavior under this deliberately simple bidding model.
        return exp(.7 * bidding_log_likelihood(obs, world))


class CalibratedInferenceBot(SearchBot):
    def __init__(self, samples=80, seed=None):
        super().__init__(samples,seed)
        path=Path(__file__).with_name("bid_model.json")
        self.model=json.loads(path.read_text())

    def belief_active(self, obs):
        return max(obs.scores)<6 and any(seat!=obs.seat for seat,_ in obs.bids)

    def world_weight(self, obs, world):
        if max(obs.scores)>=6:
            # Four-point loners can end a game from this score onward. The
            # score-zero fitted model must not pretend to model that behavior.
            return 1.0
        def probability(*args):return bid_probability(*args,model=self.model)
        return exp(.7 * bidding_log_likelihood(obs,world,probability))


class PolicySearchBot(SearchBot):
    """Use the fitted behavior policy in future auctions, without noisy reweighting."""
    def __init__(self, samples=80, seed=None):
        super().__init__(samples,seed)
        self.model=json.loads(Path(__file__).with_name("bid_model.json").read_text())

    def predict_bid(self, obs):
        if max(obs.scores)>=6:
            return heuristic_action(obs)
        return max(obs.legal,key=lambda a:bid_probability(obs.hand,obs.seat,obs.dealer,obs.upcard,obs.round,a.key,self.model))

    def evaluate_world(self, world, team):
        return rollout(world,team,self.exact_tricks,self.predict_bid)
