from math import exp
import pytest

from agents.bots import HeuristicBot, RandomBot
from agents.inference import InferenceBot, CalibratedInferenceBot, PolicySearchBot, bid_probability, bidding_log_likelihood
from agents.search import SearchBot, sample_world
from engine.cards import Card, Rank, Suit
from engine.game import Game, Action
from random import Random


def test_strong_hands_are_more_likely_to_call_and_weak_hands_to_pass():
    upcard=Card(Suit.HEARTS,Rank.NINE)
    strong=[Card(Suit.HEARTS,r) for r in (Rank.JACK,Rank.ACE,Rank.KING,Rank.QUEEN,Rank.TEN)]
    weak=[Card(Suit.CLUBS,r) for r in (Rank.NINE,Rank.TEN,Rank.QUEEN)]+[Card(Suit.SPADES,Rank.NINE),Card(Suit.DIAMONDS,Rank.TEN)]
    args=(1,0,upcard,1)
    assert bid_probability(strong,*args,"call:hearts:0")+bid_probability(strong,*args,"call:hearts:1")>bid_probability(weak,*args,"call:hearts:0")+bid_probability(weak,*args,"call:hearts:1")
    assert bid_probability(weak,*args,"pass")>bid_probability(strong,*args,"pass")
    assert bid_probability(weak,*args,"call:hearts:1")>0
    assert bid_probability(strong,*args,"pass")>0


def test_bid_distribution_sums_to_one_in_both_rounds_and_forced_dealer():
    for seed in range(10):
        g=Game.new(seed)
        for round_number in (1,2):
            for seat in range(4):
                g.round,g.turn=round_number,seat
                assert abs(sum(bid_probability(g.hands[seat],seat,g.dealer,g.upcard,round_number,a.key) for a in g.legal_actions())-1)<1e-12


def test_bidding_reconstruction_unchanged_as_public_cards_are_played():
    for seed in range(12):
        g=Game.new(seed)
        bot=HeuristicBot()
        while g.phase!="play":g.apply(bot.decide(g.observe()).action)
        # Fix an observer. The private-information boundary and reconstructed
        # original hands must yield the same bid likelihood throughout play.
        observer=1
        before=bidding_log_likelihood(g.observe(observer),g)
        random_bot=RandomBot(seed)
        for _ in range(12):
            if g.phase!="play":break
            g.apply(random_bot.decide(g.observe()).action)
            after=bidding_log_likelihood(g.observe(observer),g)
            assert abs(before-after)<1e-10


def test_inference_does_not_use_live_hidden_hands():
    g=Game.new(7)
    g.apply(Action("pass"))
    obs=g.observe()
    first=InferenceBot(12,99).decide(obs)
    other_seats=[p for p in range(4) if p!=obs.seat]
    g.hands[other_seats[0]],g.hands[other_seats[1]]=g.hands[other_seats[1]],g.hands[other_seats[0]]
    second=InferenceBot(12,99).decide(g.observe())
    assert first.action==second.action and first.estimates==second.estimates


@pytest.mark.parametrize("bot_type",[InferenceBot,CalibratedInferenceBot,PolicySearchBot])
def test_inference_full_games_terminate_with_legal_actions(bot_type):
    for seed in range(2):
        g=Game.new(seed)
        bot=bot_type(3,seed)
        for _ in range(1500):
            if g.phase=="game_over":break
            obs=g.observe()
            decision=bot.decide(obs)
            assert decision.action in obs.legal
            g.apply(decision.action)
        else:raise AssertionError("Inference game did not finish")


def test_fitted_model_is_a_distribution_and_ignores_out_of_domain_scores():
    bot=CalibratedInferenceBot(4,42)
    assert bot.model["seed"]==100000 and bot.model["training_deals"]==256
    for seed in range(4):
        g=Game.new(seed)
        for round_number in (1,2):
            for seat in range(4):
                g.round,g.turn=round_number,seat
                probabilities=[bid_probability(g.hands[seat],seat,g.dealer,g.upcard,round_number,a.key,bot.model) for a in g.legal_actions()]
                assert all(0<p<1 for p in probabilities)
                assert abs(sum(probabilities)-1)<1e-12
        g.scores=[6,0]
        obs=g.observe()
        assert bot.world_weight(obs,sample_world(obs,Random(seed)))==1.0


def test_fitted_bot_is_reproducible_and_has_only_legal_choices():
    g=Game.new(44)
    g.apply(Action("pass"))
    obs=g.observe()
    a=CalibratedInferenceBot(12,44).decide(obs)
    b=CalibratedInferenceBot(12,44).decide(obs)
    assert a.action in obs.legal
    assert a.action==b.action and a.estimates==b.estimates
    assert "effective sample size" in a.explanation
