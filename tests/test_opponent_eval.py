"""Independent scoring and study-boundary checks for opponent-model research."""

from math import log
from types import SimpleNamespace
from dataclasses import replace

import pytest

from agents.bots import HeuristicBot
from agents.search import sample_world
from engine.game import Game
from eval.belief_quality import (BeliefPosition, unknown_cards, ownership_marginals,
                                score_marginals, evaluate_position, collect_positions)
from eval.opponent_study import passes_match_gate, run_study
from eval.matches import CANDIDATES, benchmark_matches
from random import Random


def test_ownership_scoring_matches_independent_hand_calculation():
    game=Game.new(88)
    card=game.hands[1][0]
    one=SimpleNamespace(hands=[[],[card],[],[]],kitty=[])
    two=SimpleNamespace(hands=[[],[],[card],[]],kitty=[])
    probabilities=ownership_marginals([one,two],[3,1],[card])
    assert probabilities[card]==(0,.75,.25,0,0)
    scored=score_marginals(probabilities,{card:1})
    assert scored['cards']==1 and scored['brier_sum']==pytest.approx(.125)
    assert scored['log_loss_sum']==pytest.approx(-log(.75))
    assert scored['zero_truth_support']==0
    assert score_marginals({card:(0,1,0,0,0)},{card:1})['brier_sum']==0
    zero=score_marginals({card:(0,0,1,0,0)},{card:1})
    assert zero['zero_truth_support']==1 and zero['log_loss_sum']==pytest.approx(-log(1e-12))


def test_marginal_scoring_rejects_invalid_or_inconsistent_samples():
    game=Game.new(8);card=game.hands[0][0]
    one=SimpleNamespace(hands=[[card],[],[],[]],kitty=[])
    with pytest.raises(ValueError):ownership_marginals([one],[-1],[card])
    with pytest.raises(ValueError):ownership_marginals([one],[0],[card])
    with pytest.raises(ValueError):ownership_marginals([one],[float('nan')],[card])
    with pytest.raises(ValueError):score_marginals({card:(.1,.1,.1,.1,.1)},{card:0})
    with pytest.raises(ValueError):ownership_marginals([one],[1],[game.hands[1][0]])
    duplicate=SimpleNamespace(hands=[[card],[card],[],[]],kitty=[])
    with pytest.raises(ValueError):ownership_marginals([duplicate],[1],[card])


def test_belief_scoring_excludes_all_already_known_cards():
    game=Game.new(12)
    obs=game.observe()
    unknown=set(unknown_cards(obs))
    assert len(unknown)==18
    assert not unknown.intersection(obs.hand) and obs.upcard not in unknown
    policy=HeuristicBot()
    while game.phase!='play':game.apply(policy.decide(game.observe()).action)
    for _ in range(5):game.apply(policy.decide(game.observe()).action)
    obs=game.observe()
    known=set(obs.hand)|{c for t in obs.history for _,c in t.cards}|{c for _,c in obs.trick}
    if obs.own_discard is not None:known.add(obs.own_discard)
    assert not set(unknown_cards(obs)).intersection(known)


def test_truth_is_not_passed_to_posterior_and_prior_uses_same_worlds():
    game=Game.new(8);obs=game.observe()
    worlds=[sample_world(obs,Random(22)),sample_world(obs,Random(23))]
    truth={c:p for p,h in enumerate(game.hands) for c in h}
    truth.update({c:4 for c in game.kitty})
    calls=[]
    class Stub:
        def posterior_worlds(self,received,samples=None):
            assert received is obs
            calls.append(samples)
            return worlds,[.5,.5],{'ess':2,'evidence_events':0}
    row=evaluate_position(Stub(),BeliefPosition(obs,truth,'test'),2)
    assert calls==[2] and row['prior']==row['posterior']
    # Scoring truth changes scores, not what is passed to the predictor.
    changed=dict(truth)
    card=unknown_cards(obs)[0];changed[card]=(changed[card]+1)%5
    evaluate_position(Stub(),BeliefPosition(obs,changed,'test'),2)
    assert calls==[2,2]


def test_diagnostic_positions_are_reproducible_and_reserved_from_strength_seeds():
    a=collect_positions(deals=1,seed=1201100,policy_samples=1,population='heuristic')
    b=collect_positions(deals=1,seed=1201100,policy_samples=1,population='heuristic')
    assert a==b and len(a)>=2
    for position in a:
        assert len(position.observation.legal)>1
        assert set(unknown_cards(position.observation))<=set(position.truth)
    with pytest.raises(ValueError,match='reserve'):collect_positions(deals=1,seed=1220000)
    with pytest.raises(ValueError,match='Pilot'):run_study(agents=['opponent'],pairs=2,samples=1,seed=1220000)


def test_match_gate_requires_frozen_standard_holdout_and_both_statistics():
    good={'pairs':64,'samples':96,'baseline':'search','baseline_samples':96,
          'seed':1220000,'paired_95_ci':[.51,.68],'paired_sign_test_pvalue':.03}
    assert passes_match_gate(good)
    for change in ({'pairs':8},{'samples':16},{'seed':1210000},
                   {'paired_95_ci':[.49,.68]},{'paired_sign_test_pvalue':.05}):
        assert not passes_match_gate({**good,**change})


def test_opponent_candidates_are_registered_and_mixed_baseline_finishes():
    assert {'opponent','opponent-bids','opponent-heuristic','opponent-soft'}<=set(CANDIDATES)
    report=benchmark_matches(pairs=2,samples=1,seed=1210090,agent='opponent-heuristic',baseline='mixed')
    assert report['matches']==4
    assert report['candidate_wins']+report['baseline_wins']==4
    assert report['baseline_samples']==1
