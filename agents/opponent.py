"""Robust root-posterior search from public bids and card choices.

The posterior is an approximate behavioral model, not knowledge of hidden cards.
Each decision starts from its own Observation. Historical hypothetical actors see
only their own hypothetical hand and public information. No live hidden Game is
accepted, no private cross-seat memory is retained, and no online learning occurs.
"""

from dataclasses import replace
from math import exp, isfinite, log
from time import perf_counter

from agents.bots import heuristic_action
from agents.search import SearchBot, sample_world
from engine.cards import make_deck
from engine.game import Action, Game, hand_points


def hand_start_scores(obs):
    """Terminal observations contain the just-awarded points; earlier bids did not."""
    if obs.phase in ("hand_over", "game_over"):
        points = hand_points(obs.caller, obs.alone, obs.tricks)
        return tuple(s - p for s, p in zip(obs.scores, points))
    return obs.scores


def historical_event_paths(obs, world, include_play=True):
    """Yield (prior weight, ((actor observation, observed action), ...)) paths.

    Only ``world``'s hypothetical allocation and ``obs``'s public history are
    used. The unobserved dealer discard is marginalized uniformly over compatible
    kitty cards, as a deliberately approximate latent-discard model. It is never
    taken from another player's private discard dictionary. Dealer-observers use
    their own known discard. Hidden discards are not treated as observed actions.
    """
    post = [list(hand) for hand in world.hands]
    for plays in [t.cards for t in obs.history] + [obs.trick]:
        for seat, card in plays:
            post[seat].append(card)
    options = [(post[obs.dealer], None)]
    if obs.trump is not None and obs.round == 1:
        dealer = post[obs.dealer]
        if obs.phase == "discard":
            options = [([c for c in dealer if c != obs.upcard], None)]
        elif obs.upcard in dealer:
            discards = [obs.own_discard] if obs.seat == obs.dealer else list(world.kitty)
            if not discards or any(d is None for d in discards):
                raise ValueError("No compatible dealer discard")
            options = [([c for c in dealer if c != obs.upcard] + [d], d) for d in discards]
        else:
            if obs.upcard not in world.kitty:
                raise ValueError("Picked-up card must be held by dealer or discarded")
            if obs.seat == obs.dealer and obs.own_discard != obs.upcard:
                raise ValueError("Known dealer discard contradicts sampled allocation")
            options = [(dealer, obs.upcard)]
    scores = hand_start_scores(obs)
    weight = 1.0 / len(options)
    for original_dealer, discard in options:
        original = [list(h) for h in post]
        original[obs.dealer] = list(original_dealer)
        if any(len(h) != 5 for h in original):
            raise ValueError("Historical allocation does not reconstruct five-card hands")
        used = {c for h in original for c in h}
        if sum(map(len, original)) != len(used) or obs.upcard in used:
            raise ValueError("Historical allocation has duplicated or misplaced cards")
        game = Game(dealer=obs.dealer, scores=list(scores), hands=original,
                    kitty=[c for c in make_deck() if c not in used and c != obs.upcard],
                    upcard=obs.upcard, turn=(obs.dealer + 1) % 4)
        events = []
        for seat, key in obs.bids:
            if seat != game.turn or game.phase != "bid":
                raise ValueError("Public bids are inconsistent with turn order")
            action = next((a for a in game.legal_actions() if a.key == key), None)
            if action is None:
                raise ValueError("Public bid is illegal in reconstructed history")
            actor = game.observe()
            if seat != obs.seat and len(actor.legal) > 1:
                events.append((actor, action))
            game.apply(action)
        if obs.phase == "bid":
            if game.phase != "bid" or game.round != obs.round or game.turn != obs.turn:
                raise ValueError("Public bids do not reach current auction")
        elif obs.phase == "discard":
            if game.phase != "discard":
                raise ValueError("Public bids do not reach current discard")
        elif include_play:
            if game.phase == "discard":
                if discard is None:
                    raise ValueError("Missing latent dealer discard")
                game.apply(Action("discard", card=discard))
            for plays in [t.cards for t in obs.history] + [obs.trick]:
                for seat, card in plays:
                    action = Action("play", card=card)
                    if game.phase != "play" or seat != game.turn or action not in game.legal_actions():
                        raise ValueError("Sample contradicts public card-play history")
                    actor = game.observe()
                    if seat != obs.seat and len(actor.legal) > 1:
                        events.append((actor, action))
                    game.apply(action)
            if tuple(game.history) != obs.history or tuple(game.trick) != obs.trick:
                raise ValueError("Reconstructed winners contradict public history")
            if game.turn != obs.turn or game.phase != obs.phase:
                raise ValueError("Reconstructed play does not reach current position")
        yield weight, tuple(events)


def heuristic_probabilities(obs):
    """A noisy heuristic opponent control, intentionally retaining every action."""
    preferred = heuristic_action(obs)
    count = len(obs.legal)
    return {a.key: .45 / count + (.55 if a == preferred else 0.0) for a in obs.legal}


def history_log_likelihood(obs, world, probability_fn, include_play=True):
    """Log marginal likelihood, with positive support for misspecified behavior."""
    logs = []
    cache = {}
    count = 0
    for prior, events in historical_event_paths(obs, world, include_play):
        value = log(prior)
        count = max(count, len(events))
        for actor, action in events:
            key = (actor, action)
            if key not in cache:
                probabilities = probability_fn(actor)
                probability = probabilities.get(action.key, 0.0)
                if not isfinite(probability) or not 0 < probability <= 1:
                    raise ValueError("Behavior model must assign positive finite action probabilities")
                # Additional contamination protects against an incorrect learned model.
                cache[key] = log(.9 * probability + .1 / len(actor.legal))
            value += cache[key]
        logs.append(value)
    peak = max(logs)
    return peak + log(sum(exp(v - peak) for v in logs)), count


def normalized_weights(log_weights, temperature=.65, prior_mix=.2, ess_floor=.5):
    """Temper evidence until enough proposals remain effective, then mix the prior."""
    if not log_weights or any(not isfinite(w) for w in log_weights):
        raise ValueError("Finite proposal log likelihoods required")
    if not 0 <= temperature <= 1 or not 0 <= prior_mix <= 1 or not 0 < ess_floor <= 1:
        raise ValueError("Invalid posterior tempering configuration")
    n = len(log_weights)
    used = temperature
    while True:
        peak = max(log_weights)
        raw = [exp(used * (w - peak)) for w in log_weights]
        total = sum(raw)
        weights = [(1 - prior_mix) * w / total + prior_mix / n for w in raw]
        ess = 1 / sum(w * w for w in weights)
        if ess >= ess_floor * n or used <= 1e-4:
            return weights, {"ess": ess, "temperature": used, "prior_mix": prior_mix}
        used *= .5


def systematic_indices(weights, count, rng):
    """Fixed-budget resampling. A single offset avoids unnecessary multinomial noise."""
    offset = rng.random() / count
    index = 0
    cumulative = weights[0]
    for i in range(count):
        target = offset + i / count
        while target > cumulative and index < len(weights) - 1:
            index += 1
            cumulative += weights[index]
        yield index


class OpponentModelBot(SearchBot):
    """Learned bids + play likelihoods, robust resampling, unchanged rollout policy."""

    include_play = True
    learned = True
    proposal_factor = 3
    temperature = .65
    prior_mix = .2
    ess_floor = .5

    def __init__(self, samples=80, seed=None, model=None):
        super().__init__(samples, seed)
        if self.learned:
            from agents.behavior import load_model
            self.model = load_model() if model is None else model
        else:
            self.model = None
        self._pending_worlds = None

    def action_probabilities(self, obs):
        if not self.learned:
            return heuristic_probabilities(obs)
        from agents.behavior import action_probabilities
        return action_probabilities(obs, self.model)

    def posterior_worlds(self, obs, samples=None):
        """Cheap proposals and normalized weights for offline diagnostics or search.

        ``samples`` means proposal count here. This method performs no expensive
        rollout and accepts an Observation, never an actual live Game object.
        """
        count = self.samples * self.proposal_factor if samples is None else int(samples)
        if count < 1:
            raise ValueError("At least one posterior proposal is required")
        worlds, log_weights = [], []
        evidence = 0
        for _ in range(count):
            world = sample_world(obs, self.rng, uniform=True)
            likelihood, events = history_log_likelihood(obs, world, self.action_probabilities, self.include_play)
            worlds.append(world)
            log_weights.append(likelihood)
            evidence = max(evidence, events)
        weights, diagnostics = normalized_weights(log_weights, self.temperature, self.prior_mix, self.ess_floor)
        diagnostics.update(proposals=count, evidence_events=evidence, uniform_prior=True)
        return worlds, weights, diagnostics

    def sample_hidden_world(self, obs):
        if self._pending_worlds is not None:
            return next(self._pending_worlds)
        return sample_world(obs, self.rng, uniform=True)

    def decide(self, obs):
        if len(obs.legal) <= 1:
            return super().decide(obs)
        start = perf_counter()
        worlds, weights, diagnostics = self.posterior_worlds(obs)
        indices = systematic_indices(weights, self.samples, self.rng)
        self._pending_worlds = iter([worlds[i] for i in indices])
        try:
            decision = super().decide(obs)
        finally:
            self._pending_worlds = None
        method = "bids and public card choices" if self.include_play else "public bids"
        text = (decision.explanation + f" Opponent model uses {method} as uncertain evidence, "
                f"with {diagnostics['ess']:.0f}/{diagnostics['proposals']} effective proposals "
                f"and {self.samples} resampled rollout deals. No actual hidden hands are read; "
                "behavioral inference may be wrong.")
        return replace(decision, explanation=text, elapsed=perf_counter() - start)


class BidPosteriorBot(OpponentModelBot):
    include_play = False


class HeuristicPosteriorBot(OpponentModelBot):
    learned = False


class SoftOpponentBot(OpponentModelBot):
    temperature = .3
    prior_mix = .4
    proposal_factor = 2


OPPONENT_AGENTS = {
    "opponent": OpponentModelBot,
    "opponent-bids": BidPosteriorBot,
    "opponent-heuristic": HeuristicPosteriorBot,
    "opponent-soft": SoftOpponentBot,
}
