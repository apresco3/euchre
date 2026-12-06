from collections import Counter
from itertools import product
from random import Random

import pytest

from agents.sampling import allocation_plan,uniform_destinations
from agents.search import sample_world
from agents.bots import HeuristicBot
from engine.cards import make_deck,effective_suit
from engine.game import Game


def feasible(masks,capacities):
    return [assignment for assignment in product(range(len(capacities)),repeat=len(masks))
            if all(mask&(1<<destination) for mask,destination in zip(masks,assignment))
            and all(assignment.count(i)==n for i,n in enumerate(capacities))]


@pytest.mark.parametrize("masks,capacities",[
    ((3,3,3,3),(2,2)),((3,7,7,6,6),(2,1,2)),
    ((1,3,6,12,15,15),(2,1,1,2)),((1,2,4),(1,1,1)),
])
def test_exact_counts_equal_independently_enumerated_allocations(masks,capacities):
    valid=feasible(masks,capacities)
    assert allocation_plan(masks,capacities)(capacities)==len(valid)
    rng=Random(654)
    counts=Counter(tuple(uniform_destinations(masks,capacities,rng)) for _ in range(len(valid)*1500))
    assert set(counts)==set(valid)
    assert all(abs(n-1500)<180 for n in counts.values())


def test_impossible_allocations_fail_without_recursion_or_rejection_loop():
    with pytest.raises(ValueError):uniform_destinations((1,1),(1,1),Random(1))
    with pytest.raises(ValueError):uniform_destinations((3,),(1,1),Random(1))


def test_uniform_worlds_preserve_public_observations_and_card_conservation():
    rng=Random(1654)
    bot=HeuristicBot()
    for seed in range(12):
        game=Game.new(seed)
        while game.phase not in ("hand_over","game_over"):
            obs=game.observe()
            for _ in range(4):
                world=sample_world(obs,rng,uniform=True)
                assert world.observe()==obs
                cards=[c for h in world.hands for c in h]+world.kitty
                cards += [c for t in world.history for _,c in t.cards]+[c for _,c in world.trick]
                if world.phase=="bid" and world.round==1:cards.append(world.upcard)
                assert len(cards)==24 and set(cards)==set(make_deck())
                if obs.trump:
                    for trick in [t.cards for t in obs.history]+[obs.trick]:
                        if not trick:continue
                        led=effective_suit(trick[0][1],obs.trump)
                        for seat,card in trick[1:]:
                            if effective_suit(card,obs.trump)!=led:
                                assert all(effective_suit(c,obs.trump)!=led for c in world.hands[seat])
            game.apply(bot.decide(obs).action)
