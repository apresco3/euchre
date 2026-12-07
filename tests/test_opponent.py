from dataclasses import replace
from math import isclose, log
from random import Random

import pytest

from agents.bots import HeuristicBot
from agents.opponent import (BidPosteriorBot, HeuristicPosteriorBot, OpponentModelBot,
                             SoftOpponentBot, hand_start_scores, historical_event_paths,
                             history_log_likelihood, heuristic_probabilities,
                             normalized_weights, systematic_indices)
from agents.search import sample_world
from engine.cards import effective_suit
from engine.game import Action, Game, Trick


def advance_to_play(game, alone=False, round_two=False):
    if round_two:
        for _ in range(4):
            game.apply(Action('pass'))
    call=next(a for a in game.legal_actions() if a.kind=='call' and a.alone==alone)
    game.apply(call)
    if game.phase=='discard':
        game.apply(HeuristicBot().decide(game.observe()).action)
    return game


@pytest.mark.parametrize('alone',[False,True])
@pytest.mark.parametrize('round_two',[False,True])
def test_replay_actor_observations_respect_legal_history_and_terminal_scores(alone,round_two):
    game=advance_to_play(Game.new(13),alone,round_two)
    game.scores=[6,4]
    start_scores=tuple(game.scores)
    policy=HeuristicBot()
    while True:
        obs=game.observe()
        world=sample_world(obs,Random(211),uniform=True)
        for weight,events in historical_event_paths(obs,world):
            assert 0<weight<=1
            for actor,action in events:
                assert actor.seat!=obs.seat
                assert not hasattr(actor,'hands') and not hasattr(actor,'kitty')
                assert action in actor.legal and len(actor.legal)>1
                assert actor.scores==start_scores
                assert len(actor.hand)==actor.counts[actor.seat]
        value, count=history_log_likelihood(obs,world,heuristic_probabilities)
        assert value<=1e-12 and count>=0
        assert hand_start_scores(obs)==start_scores
        if game.phase in ('hand_over','game_over'):
            break
        game.apply(policy.decide(obs).action)


def test_dealer_unknown_discard_is_marginalized_not_read_from_sample_discard_dict():
    game=Game.new(4)
    game.apply(next(a for a in game.legal_actions() if a.kind=='call' and not a.alone))
    discard=next(c for c in game.hands[game.dealer] if c!=game.upcard)
    game.apply(Action('discard',card=discard))
    obs=game.observe(2)
    paths=list(historical_event_paths(obs,game))
    assert len(paths)==4 and isclose(sum(p for p,_ in paths),1)
    before=history_log_likelihood(obs,game,heuristic_probabilities)
    game.discards[game.dealer]=game.upcard  # Contradicting private metadata must be irrelevant.
    assert history_log_likelihood(obs,game,heuristic_probabilities)==before
    # A dealer observer actually knows its discard, so its path is not guessed.
    dealer_obs=replace(game.observe(game.dealer),own_discard=discard)
    assert len(list(historical_event_paths(dealer_obs,game)))==1


def test_upcard_itself_can_be_the_dealers_hidden_discard():
    game=Game.new(3)
    game.apply(next(a for a in game.legal_actions() if a.kind=='call' and not a.alone))
    game.apply(Action('discard',card=game.upcard))
    obs=game.observe(2)
    assert len(list(historical_event_paths(obs,game)))==1
    value,_=history_log_likelihood(obs,game,heuristic_probabilities)
    assert value<=0


def test_bidding_evidence_is_unchanged_by_later_public_play():
    game=advance_to_play(Game.new(15))
    game.scores=[4,6]
    observer=3
    before=history_log_likelihood(game.observe(observer),game,heuristic_probabilities,include_play=False)[0]
    policy=HeuristicBot()
    while game.phase=='play':
        game.apply(policy.decide(game.observe()).action)
        after=history_log_likelihood(game.observe(observer),game,heuristic_probabilities,include_play=False)[0]
        assert abs(before-after)<1e-12


def test_public_pass_softly_favors_weaker_trump_without_eliminating_strong_hands():
    game=Game.new(3)
    game.apply(Action('pass'))  # West passed; observer is North.
    obs=game.observe()
    worlds=[sample_world(obs,Random(i),uniform=True) for i in range(100)]
    def behavior(actor):
        count=sum(effective_suit(c,actor.upcard.suit)==actor.upcard.suit for c in actor.hand)
        passed=.85 if count<=1 else .15
        others=[a for a in actor.legal if a.kind!='pass']
        return {a.key:passed if a.kind=='pass' else (1-passed)/len(others) for a in actor.legal}
    scores=[history_log_likelihood(obs,w,behavior)[0] for w in worlds]
    weights,_=normalized_weights(scores)
    counts=[sum(effective_suit(c,obs.upcard.suit)==obs.upcard.suit for c in w.hands[1]) for w in worlds]
    assert sum(p*c for p,c in zip(weights,counts))<sum(counts)/len(counts)
    assert all(p>0 for p in weights)


def test_only_public_actor_information_reaches_probability_callback():
    game=advance_to_play(Game.new(26),alone=True)
    policy=HeuristicBot()
    for _ in range(8):game.apply(policy.decide(game.observe()).action)
    obs=game.observe()
    seen=[]
    def inspect(actor):
        seen.append(actor)
        assert actor.seat!=obs.seat and len(actor.legal)>1
        assert not hasattr(actor,'rng') and not hasattr(actor,'discards')
        return {a.key:1/len(actor.legal) for a in actor.legal}
    history_log_likelihood(obs,sample_world(obs,Random(7),uniform=True),inspect)
    assert seen


def test_normalization_preserves_support_and_effective_sample_floor():
    weights,d=normalized_weights([0,-1000,-1000,-1000],temperature=1,prior_mix=.2,ess_floor=.8)
    assert isclose(sum(weights),1)
    assert all(0<w<=1 for w in weights)
    assert d['ess']>=3.2 and d['temperature']<1
    assert normalized_weights([log(.25)]*4)[0]==[.25]*4
    with pytest.raises(ValueError):normalized_weights([float('nan')])
    with pytest.raises(ValueError):normalized_weights([])


def test_systematic_resampling_is_reproducible_and_budget_fixed():
    a=list(systematic_indices([.1,.2,.3,.4],20,Random(9)))
    assert a==list(systematic_indices([.1,.2,.3,.4],20,Random(9)))
    assert len(a)==20 and [a.count(i) for i in range(4)]==[2,4,6,8]


@pytest.mark.parametrize('bot_type',[OpponentModelBot,BidPosteriorBot,HeuristicPosteriorBot,SoftOpponentBot])
def test_same_observation_same_decision_regardless_of_real_hidden_hands(bot_type):
    game=advance_to_play(Game.new(11))
    observer=game.turn
    obs=game.observe()
    first=bot_type(5,71).decide(obs)
    other=[p for p in range(4) if p!=observer]
    game.hands[other[0]],game.hands[other[1]]=game.hands[other[1]],game.hands[other[0]]
    assert game.observe()==obs
    second=bot_type(5,71).decide(game.observe())
    assert first.action==second.action and first.estimates==second.estimates
    assert first.action in obs.legal


def test_posterior_proposals_preserve_own_cards_and_cheap_diagnostics():
    game=advance_to_play(Game.new(34))
    game.apply(HeuristicBot().decide(game.observe()).action)
    obs=game.observe()
    bot=HeuristicPosteriorBot(5,17)
    worlds,weights,d=bot.posterior_worlds(obs,samples=12)
    assert len(worlds)==len(weights)==d['proposals']==12
    assert d['uniform_prior'] and d['ess']>=6
    assert all(tuple(w.hands[obs.seat])==obs.hand for w in worlds)
    assert bot._pending_worlds is None
    with pytest.raises(ValueError):bot.posterior_worlds(obs,samples=0)


def test_inconsistent_public_history_is_rejected():
    game=advance_to_play(Game.new(9))
    game.apply(HeuristicBot().decide(game.observe()).action)
    obs=game.observe()
    wrong=replace(obs,trick=((obs.turn,obs.trick[0][1]),))
    with pytest.raises(ValueError):
        history_log_likelihood(wrong,sample_world(obs,Random(3),uniform=True),heuristic_probabilities)


def test_forced_action_does_not_sample_or_keep_other_seat_state():
    game=Game.new(5)
    while game.phase=='bid':game.apply(HeuristicBot().decide(game.observe()).action)
    while game.phase=='discard':game.apply(HeuristicBot().decide(game.observe()).action)
    while len(game.legal_actions())!=1:
        game.apply(HeuristicBot().decide(game.observe()).action)
    bot=HeuristicPosteriorBot(5,13)
    before=bot.rng.getstate()
    decision=bot.decide(game.observe())
    assert decision.samples==0 and bot.rng.getstate()==before
    assert bot._pending_worlds is None
