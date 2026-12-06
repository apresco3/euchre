from dataclasses import fields
from random import Random

import pytest

from agents.bots import HeuristicBot, RandomBot
from agents.search import SearchBot, DeeperSearchBot, sample_world, solve_endgame, clone_world, utility
from engine.cards import make_deck, effective_suit
from engine.game import Game, Observation, hand_points


def test_observation_excludes_hidden_hands_kitty_and_other_discards():
    names={f.name for f in fields(Observation)}
    assert not names & {"hands","kitty","rng","discards"}
    g=Game.new(10)
    obs=g.observe()
    g.hands[0],g.hands[2]=g.hands[2],g.hands[0]
    assert g.observe()==obs
    assert SearchBot(8,44).decide(g.observe()).action == SearchBot(8,44).decide(obs).action


def test_samples_preserve_cards_counts_own_hand_public_history_and_voids():
    bot=HeuristicBot()
    rng=Random(321)
    seen_phases=set()
    for seed in range(20):
        g=Game.new(seed)
        while g.phase not in ("hand_over","game_over"):
            obs=g.observe()
            seen_phases.add(obs.phase)
            for _ in range(3):
                world=sample_world(obs,rng)
                assert world.observe()==obs
                cards=[c for h in world.hands for c in h]+world.kitty
                cards += [c for t in world.history for _,c in t.cards]+[c for _,c in world.trick]
                if world.phase=="bid" and world.round==1:cards.append(world.upcard)
                assert len(cards)==24 and set(cards)==set(make_deck())
                if obs.round==2:assert obs.upcard in world.kitty
                if obs.trump:
                    for plays in [t.cards for t in obs.history]+[obs.trick]:
                        if not plays:continue
                        led=effective_suit(plays[0][1],obs.trump)
                        for p,c in plays[1:]:
                            if effective_suit(c,obs.trump)!=led:
                                assert all(effective_suit(x,obs.trump)!=led for x in world.hands[p])
            g.apply(bot.decide(obs).action)
    assert seen_phases=={"bid","discard","play"}


def exhaustive(g,team):
    if g.phase in ("hand_over","game_over"):
        return utility(g.last_points,[s-p for s,p in zip(g.scores,g.last_points)],team)
    values=[]
    for a in g.legal_actions():
        copy=clone_world(g)
        copy.apply(a)
        values.append(exhaustive(copy,team))
    return (max if g.turn%2==team else min)(values)


@pytest.mark.parametrize("seed",range(20))
@pytest.mark.parametrize("late_scores",[False,True])
@pytest.mark.parametrize("remaining_tricks",[2,3])
def test_exact_solver_matches_independent_exhaustive_engine_play(seed,late_scores,remaining_tricks):
    g=Game.new(seed)
    bot=RandomBot(seed)
    while g.phase!="play" or len(g.history)<5-remaining_tricks:
        g.apply(bot.decide(g.observe()).action)
    # Exercise partial tricks as well as full two-trick endings.
    for _ in range(seed%3):
        g.apply(bot.decide(g.observe()).action)
    if late_scores:
        g.scores=[9,9]
    for team in (0,1):
        assert solve_endgame(g,team)==exhaustive(g,team)


@pytest.mark.parametrize("bot_type",[SearchBot,DeeperSearchBot])
def test_search_full_games_legal_and_reproducible(bot_type):
    for seed in range(3):
        g=Game.new(seed)
        bot=bot_type(4,seed)
        while g.phase!="game_over":
            decision=bot.decide(g.observe())
            assert decision.action in g.legal_actions()
            g.apply(decision.action)
        assert max(g.scores)>=10
