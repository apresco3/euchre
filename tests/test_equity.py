from random import Random

import pytest

from agents.bots import RandomBot
from agents.equity import MatchEquity,EquitySearchBot,EquityDeeperSearchBot,UniformEquitySearchBot,EquityPolicyRolloutBot
from agents.search import clone_world,solve_endgame,utility
from engine.game import Game


def test_equity_has_exact_terminal_and_simple_race_probabilities():
    fair=MatchEquity(((1,0,.5),(0,1,.5)))
    assert fair.probability(10,9,0)==1
    assert fair.probability(9,10,1)==0
    assert fair.probability(9,9,0)==.5
    assert fair.probability(8,9,0)==.25
    assert fair.probability(9,8,0)==.75
    dealer=MatchEquity(((1,0,.75),(0,1,.25)))
    assert dealer.probability(9,9,0)==.75
    assert dealer.probability(9,9,1)==.25
    assert dealer.probability(8,9,0)==.1875


def test_equity_is_symmetric_and_monotone_in_scores():
    model=MatchEquity(((1,0,.3),(2,0,.2),(4,0,.1),(0,1,.2),(0,2,.15),(0,4,.05)))
    for a in range(10):
        for b in range(10):
            for dealer in (0,1):
                p=model.probability(a,b,dealer)
                assert 0<=p<=1
                assert p==pytest.approx(1-model.probability(b,a,1-dealer))
                assert model.probability(a+1,b,dealer)>=p-1e-12
                assert model.probability(a,b+1,dealer)<=p+1e-12


def test_arbitrary_game_bonus_can_choose_lower_match_winning_probability():
    model=MatchEquity(((1,0,.5),(0,1,.5)))
    scores=(9,0)
    old_a=.95*utility((1,0),scores,0)+.05*utility((0,4),scores,0)
    old_b=.93*utility((1,0),scores,0)+.07*utility((0,1),scores,0)
    chance_a=.95+.05*model.probability(9,4,0)
    chance_b=.93+.07*model.probability(9,1,0)
    assert old_a>old_b
    assert chance_a<chance_b


@pytest.mark.parametrize("bot_type",[EquitySearchBot,EquityDeeperSearchBot,UniformEquitySearchBot,EquityPolicyRolloutBot])
def test_fitted_equity_bot_is_observation_only_and_explains_match_units(bot_type):
    game=Game.new(62000)
    obs=game.observe()
    first=bot_type(8,123).decide(obs)
    game.hands[0],game.hands[2]=game.hands[2],game.hands[0]
    assert game.observe()==obs
    second=bot_type(8,123).decide(game.observe())
    assert first.action==second.action and first.estimates==second.estimates
    assert first.action in obs.legal
    assert all(-1<=value<=1 for _,value in first.estimates)
    assert first.value_kind=="match_equity"
    assert "chance to win the match" in first.explanation


@pytest.mark.parametrize("seed",range(10))
def test_custom_match_objective_solver_matches_exhaustive_engine(seed):
    game=Game.new(seed)
    random=RandomBot(seed)
    while game.phase!="play" or len(game.history)<3:
        game.apply(random.decide(game.observe()).action)
    game.scores=[seed%10,(seed*3)%10]
    scores=tuple(game.scores)
    next_dealer=(game.dealer+1)%2
    model=MatchEquity(((1,0,.3),(2,0,.2),(4,0,.05),(0,1,.25),(0,2,.15),(0,4,.05)))
    def value(points,before,team):
        p=model.probability(before[0]+points[0],before[1]+points[1],next_dealer)
        return 2*(p if team==0 else 1-p)-1
    def exhaustive(g,team):
        if g.phase in ("hand_over","game_over"):
            return value(g.last_points,scores,team)
        values=[]
        for action in g.legal_actions():
            child=clone_world(g);child.apply(action)
            values.append(exhaustive(child,team))
        return (max if g.turn%2==team else min)(values)
    for team in (0,1):
        assert solve_endgame(game,team,value,(-1,1))==pytest.approx(exhaustive(game,team))


@pytest.mark.parametrize("bot_type",[EquitySearchBot,EquityDeeperSearchBot,UniformEquitySearchBot,EquityPolicyRolloutBot])
def test_score_aware_variants_finish_legal_full_matches(bot_type):
    game=Game.new(84000)
    bot=bot_type(2,84001)
    for _ in range(1000):
        if game.phase=="game_over":break
        obs=game.observe()
        decision=bot.decide(obs)
        assert decision.action in obs.legal
        game.apply(decision.action)
    else:pytest.fail("Score-aware match did not terminate")
    assert max(game.scores)>=10
