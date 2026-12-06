from random import Random

import pytest

from agents.bots import RandomBot
from engine.cards import Card, Rank, Suit, make_deck, effective_suit
from engine.game import Action, Game, hand_points, trick_winner


def card(s, r):
    return Card(Suit(s), Rank(r))


@pytest.mark.parametrize("trump,left", [(Suit.HEARTS,Suit.DIAMONDS),(Suit.DIAMONDS,Suit.HEARTS),(Suit.SPADES,Suit.CLUBS),(Suit.CLUBS,Suit.SPADES)])
def test_bowers_and_follow_suit(trump, left):
    right, bower = Card(trump, Rank.JACK), Card(left, Rank.JACK)
    ace = Card(trump, Rank.ACE)
    assert trick_winner([(0, ace),(1,bower),(2,right)],trump)==2
    g=Game.new(1)
    g.trump, g.caller, g.phase, g.turn = trump, 0, "play", 1
    g.hands[1]=[bower, Card(left,Rank.ACE)]
    g.trick=[(0,ace)]
    assert g.legal_actions()==[Action("play",card=bower)]
    g.trick=[(0,Card(left,Rank.NINE))]
    assert g.legal_actions()==[Action("play",card=Card(left,Rank.ACE))]


def test_off_suit_ace_cannot_win_and_trump_always_beats_led_ace():
    assert trick_winner([(0,card("clubs",9)),(1,card("hearts",14))],Suit.SPADES)==0
    assert trick_winner([(0,card("clubs",14)),(1,card("spades",9))],Suit.SPADES)==1


def test_passes_second_round_and_stick_dealer():
    g=Game.new(3)
    for _ in range(4):g.apply(Action("pass"))
    assert g.round==2 and g.turn==1 and len(g.kitty)==4
    assert all(a.suit!=g.upcard.suit for a in g.legal_actions() if a.kind=="call")
    for _ in range(3):g.apply(Action("pass"))
    assert g.turn==g.dealer
    assert Action("pass") not in g.legal_actions()
    with pytest.raises(ValueError):g.apply(Action("pass"))


def test_pickup_discard_and_dealer_rotation():
    g=Game.new(4)
    g.apply(Action("call",suit=g.upcard.suit))
    assert g.turn==0 and g.phase=="discard" and g.upcard in g.hands[0]
    assert len(g.hands[0])==6
    discard=g.hands[0][0]
    g.apply(Action("discard",card=discard))
    assert len(g.hands[0])==5 and len(g.kitty)==4 and g.turn==1
    assert g.observe(0).own_discard==discard
    assert g.observe(1).own_discard is None
    bot=RandomBot(3)
    while g.phase=="play":g.apply(bot.decide(g.observe()).action)
    assert sum(g.tricks)==5 and len(g.history)==5
    g.apply(Action("next"))
    assert g.dealer==1 and g.turn==2 and g.hand_number==2


@pytest.mark.parametrize("dealer,caller", [(d,c) for d in range(4) for c in range(4)])
def test_loner_skips_partner_even_if_partner_is_dealer(dealer,caller):
    g=Game.new(55,dealer=dealer)
    while g.turn!=caller:g.apply(Action("pass"))
    g.apply(Action("call",suit=g.upcard.suit,alone=True))
    assert g.phase=="discard" and g.turn==dealer
    g.apply(g.legal_actions()[0])
    inactive=(caller+2)%4
    assert g.turn!=inactive
    bot=RandomBot(8)
    while g.phase=="play":
        assert g.turn!=inactive
        g.apply(bot.decide(g.observe()).action)
    assert len(g.hands[inactive])==5
    assert len(g.history)==5 and all(len(t.cards)==3 for t in g.history)


@pytest.mark.parametrize("alone", [False,True])
@pytest.mark.parametrize("caller",range(4))
@pytest.mark.parametrize("won",range(6))
def test_scoring_table(caller,alone,won):
    team=caller%2
    tricks=[0,0]
    tricks[team],tricks[1-team]=won,5-won
    result=hand_points(caller,alone,tricks)
    if won<3:assert result[1-team]==2 and result[team]==0
    elif won<5:assert result[team]==1 and result[1-team]==0
    else:assert result[team]==(4 if alone else 2) and result[1-team]==0


def test_illegal_action_does_not_mutate_game():
    g=Game.new(5)
    before=g.observe()
    with pytest.raises(ValueError):g.apply(Action("play",card=g.hands[1][0]))
    assert g.observe()==before


def test_hundreds_of_seeded_games_conserve_cards_and_terminate():
    bot=RandomBot(123)
    for seed in range(200):
        g=Game.new(seed,dealer=seed%4)
        for _ in range(2000):
            # Upcard is separate only during round-one bidding.
            cards=[c for h in g.hands for c in h]+g.kitty
            cards += [c for t in g.history for _,c in t.cards]+[c for _,c in g.trick]
            if g.phase=="bid" and g.round==1:cards.append(g.upcard)
            assert len(cards)==24 and set(cards)==set(make_deck())
            if g.phase=="game_over":break
            assert g.legal_actions()
            g.apply(bot.decide(g.observe()).action)
        else:pytest.fail("Game failed to terminate")
        assert max(g.scores)>=10 and sum(g.tricks)==5
