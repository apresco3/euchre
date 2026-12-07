from dataclasses import replace
from math import isfinite
from random import Random

import pytest

from agents.behavior import action_probabilities, feature_rows, row_probabilities
from agents.bots import HeuristicBot
from engine.cards import Card, Rank, Suit
from engine.game import Action, Game
from eval.train_behavior import calibrate, fit_weights, metrics, train


def test_distributions_remain_positive_and_normalized_at_every_bidding_position():
    for score in ((0,0),(6,9),(9,9)):
        for round_number in (1,2):
            for seat in range(4):
                game=Game.new(42);game.scores=list(score);game.round=round_number;game.turn=seat
                obs=game.observe()
                probabilities=action_probabilities(obs,{'weights':{},'calibration':{}})
                assert set(probabilities)=={a.key for a in obs.legal}
                assert all(isfinite(p) and p>0 for p in probabilities.values())
                assert sum(probabilities.values())==pytest.approx(1.)
                if round_number==2 and seat==game.dealer:assert 'pass' not in probabilities


def test_action_features_use_only_actor_observation_and_public_information():
    game=Game.new(13);game.apply(Action('pass'));obs=game.observe()
    before=feature_rows(obs)
    others=[p for p in range(4) if p!=obs.seat]
    game.hands[others[0]],game.hands[others[1]]=game.hands[others[1]],game.hands[others[0]]
    game.kitty.reverse()
    assert feature_rows(game.observe())==before
    assert action_probabilities(obs,{'weights':{}})==action_probabilities(game.observe(),{'weights':{}})


def test_bid_features_include_score_position_and_effective_bowers():
    game=Game.new(3);game.turn=1;game.upcard=Card(Suit.HEARTS,Rank.NINE)
    game.hands[1]=[Card(Suit.HEARTS,Rank.JACK),Card(Suit.DIAMONDS,Rank.JACK),
                   Card(Suit.HEARTS,Rank.ACE),Card(Suit.CLUBS,Rank.ACE),Card(Suit.SPADES,Rank.NINE)]
    game.scores=[9,6]
    obs=game.observe();rows={a.key:f for a,f in zip(obs.legal,feature_rows(obs))}
    call=rows['call:hearts:1']
    assert call['call:right']==1 and call['call:left']==1
    assert call['call:trumps']==pytest.approx(3/5)
    assert call['alone:four_wins']==1 and call['alone:near_loss']==1
    assert call['call:position:1']==1


def test_play_distributions_and_forced_actions_through_complete_loner_hand():
    game=Game.new(29);game.apply(next(a for a in game.legal_actions() if a.kind=='call' and a.alone))
    heuristic=HeuristicBot()
    while game.phase not in ('hand_over','game_over'):
        obs=game.observe();probabilities=action_probabilities(obs,{'weights':{}})
        assert sum(probabilities.values())==pytest.approx(1.)
        assert set(probabilities)=={a.key for a in obs.legal}
        assert all(p>0 for p in probabilities.values())
        if len(obs.legal)==1:assert next(iter(probabilities.values()))==1.
        game.apply(heuristic.decide(obs).action)
    assert action_probabilities(replace(game.observe(),legal=()),{'weights':{}})=={}


def test_sparse_softmax_fits_behavior_and_has_safe_extreme_logit_support():
    examples=[{'phase':'bid','rows':[{'quality':1.},{'quality':0.}],
               'label':0,'heuristic':1,'style':'search'} for _ in range(24)]
    weights=fit_weights(examples,epochs=12)
    result=metrics(examples,weights)['bid']
    assert result['cross_entropy']<result['uniform_cross_entropy']
    params=calibrate(examples,weights)
    assert .05<=params['bid']['contamination']<=.5
    values=row_probabilities([{'x':1.},{'x':-1.}],{'x':1e300},contamination=.1)
    assert all(isfinite(p) and p>0 for p in values)
    assert sum(values)==pytest.approx(1.)
    assert row_probabilities([{'x':1.},{'x':-1.}],{'x':float('inf')})==[.5,.5]


def test_training_rejects_seed_overlap_before_generation():
    with pytest.raises(ValueError,match='overlap'):
        train(train_deals=3,calibration_deals=2,train_seed=1,calibration_seed=2)


def test_shipped_behavior_model_recognizes_extreme_trump_control():
    game=Game.new(3);game.turn=1;game.upcard=Card(Suit.HEARTS,Rank.NINE)
    game.hands[1]=[Card(Suit.HEARTS,r) for r in (Rank.JACK,Rank.ACE,Rank.KING,Rank.QUEEN,Rank.TEN)]
    strong=action_probabilities(game.observe())
    game.hands[1]=[Card(Suit.CLUBS,r) for r in (Rank.NINE,Rank.TEN,Rank.QUEEN)]+[
        Card(Suit.SPADES,Rank.NINE),Card(Suit.DIAMONDS,Rank.TEN)]
    weak=action_probabilities(game.observe())
    assert strong['pass']<weak['pass']
    assert strong['call:hearts:1']>weak['call:hearts:1']
    assert strong['pass']>0 and weak['call:hearts:1']>0
