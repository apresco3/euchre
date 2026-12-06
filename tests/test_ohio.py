from dataclasses import replace

import pytest

from agents.ohio import (GROUPS, OhioHeuristicBot, OhioSearchBot, ohio_action,
                         leadback_suit, loner_shape, public_voids)
from agents.public_profile import PublicProfile
from engine.cards import Card, Rank, Suit, make_deck, effective_suit
from engine.game import Game, Trick, Action

SUITS = dict(H=Suit.HEARTS,D=Suit.DIAMONDS,C=Suit.CLUBS,S=Suit.SPADES)
RANKS = {**{str(n):Rank(n) for n in (9,10)},'J':Rank.JACK,'Q':Rank.QUEEN,'K':Rank.KING,'A':Rank.ACE}


def card(text):
    return Card(SUITS[text[-1]],RANKS[text[:-1]])


def position(hand, *, phase='play', trump='H', seat=0, caller=0, dealer=3,
             upcard='9H', round=1, alone=False, scores=(0,0), tricks=(0,0),
             history=(), trick=()):
    g=Game.new(1,dealer=dealer)
    g.hands[seat]=[card(c) for c in hand.split()]
    g.phase,g.turn,g.round=phase,seat,round
    g.trump=SUITS[trump] if phase!='bid' else None
    g.caller,g.alone=caller,alone
    g.upcard=card(upcard)
    g.scores,g.tricks=list(scores),list(tricks)
    g.history=list(history)
    g.trick=[(p,card(c)) for p,c in trick]
    return g.observe()


def choose(obs,groups=GROUPS):
    action=ohio_action(obs,frozenset(groups))
    assert action in obs.legal
    return action


@pytest.mark.parametrize('hand,seat,dealer,upcard,suit',[
    ('9H 9C 10C QS KS',0,0,'JH','H'),  # dealer takes right + small trump
    ('9H 10H AC 9S 10D',0,0,'QH','H'), # two trump + green ace after pickup
    ('9D AC 9S 10S QC',0,3,'9H','D'), # first-seat next
    ('KS 9S AC 9D 10D',0,2,'9H','S'), # second-seat reverse next K9 + ace
])
def test_position_based_bidding(hand,seat,dealer,upcard,suit):
    obs=position(hand,phase='bid',seat=seat,dealer=dealer,upcard=upcard,round=2 if suit!='H' else 1)
    action=choose(obs,{'bidding'})
    assert action.kind=='call' and action.suit==SUITS[suit]


def test_do_not_order_partner_right_with_two_small_trump_or_third_seat_bare_bowers():
    obs=position('9H 10H AC AS 9D',phase='bid',dealer=2,upcard='JH')
    assert choose(obs,{'bidding'}).kind=='pass'
    obs=position('JH JD 9C 10C QS',phase='bid',dealer=1)
    assert choose(obs,{'bidding'}).kind=='pass'


def test_donation_uses_only_public_score_and_first_seat():
    obs=position('9H 10D 9C 10C 9S',phase='bid',scores=(9,6),upcard='JH')
    assert choose(obs,{'bidding'})==Action('call',suit=Suit.HEARTS)
    assert choose(replace(obs,scores=(9,8)),{'bidding'}).kind=='pass'
    assert choose(replace(obs,scores=(0,0)),{'bidding'}).kind=='pass'


def test_nine_nine_considers_call_instead_of_waiting_for_perfect_hand():
    obs=position('9H 10D 9C KC 9S',phase='bid',scores=(9,9))
    assert choose(obs,{'bidding'}).kind=='call'


@pytest.mark.parametrize('hand',['JH JD AH KC QC','AH KH QH AC KC','JD AH KH QH 10H','JH AC AD AS 9C'])
def test_loner_shapes_do_not_require_two_bowers(hand):
    assert loner_shape([card(c) for c in hand.split()],Suit.HEARTS)


def test_loner_at_eight_is_available_and_suggested():
    obs=position('JH JD AH KC QC',phase='bid',scores=(8,7))
    assert choose(obs).alone


@pytest.mark.parametrize('hand,alone,caller,dealer,expected',[
    ('JH 9H 10H KC QC KS',False,0,0,'KS'),
    ('JH 9H 10H AC KC AS',True,0,0,'AS'),
    ('JH 9D 9C 10C KS QS',True,3,0,'9D'),
    ('JH JD AH KH QH 9H',False,0,0,'9H'),
])
def test_discard_void_pairs_lone_and_next_defense(hand,alone,caller,dealer,expected):
    obs=position(hand,phase='discard',alone=alone,caller=caller,dealer=dealer)
    assert choose(obs).card==card(expected)


@pytest.mark.parametrize('hand,caller,dealer,round,upcard,expected',[
    ('JD 9H AC KS 9S',2,3,1,'10H','JD'), # first seat supports third-seat maker
    ('JH 9H AC KS 9S',0,3,1,'10H','JH'), # maker draws trump before side ace
    ('JH 9S 10S KC 9D',1,3,1,'10H','9D'), # preserve bare right on defense
    ('AD AC 9C KS 9S',1,3,1,'10H','AC'), # green ace before next ace
    ('KC QC 9S 10S 9H',1,3,1,'10H','KC'), # KQ shows highest to partner
    ('AC KC 9S 10S 9H',1,3,1,'10H','AC'),
    ('KD 9C 10C 9S 10S',1,3,2,'AD','KD'), # turned-down ace makes king boss
    ('JH 9H AC KC 9S',0,3,2,'9D','9H'), # next Rx + green ace leads low trump
])
def test_leading_conventions(hand,caller,dealer,round,upcard,expected):
    obs=position(hand,caller=caller,dealer=dealer,round=round,upcard=upcard)
    assert choose(obs,{'lead'}).card==card(expected)


def test_lead_next_to_defend_third_seat_lone():
    obs=position('9D AC 9C 9S 10S',seat=2,dealer=0,caller=3,alone=True)
    assert choose(obs).card==card('9D')


def test_second_hand_low_has_contract_saving_exception():
    obs=position('JH 9H AC 9D 9S',caller=1,trick=((3,'10H'),))
    assert choose(obs,{'follow'}).card==card('9H')
    assert choose(replace(obs,tricks=(1,2)),{'follow'}).card==card('JH')


def test_keep_protected_left_and_discard_loser_instead_of_automatic_cut():
    obs=position('JD 9H 9D 10D KS',caller=1,trick=((3,'AC'),))
    assert choose(obs,{'follow'}).card==card('9D')
    assert choose(replace(obs,tricks=(1,2)),{'follow'}).card==card('9H')


def test_trump_partner_ace_only_when_public_trump_void_makes_secure_euchre():
    history=(Trick(tuple((p,card(c)) for p,c in ((2,'AH'),(3,'QH'),(0,'KH'),(1,'9C'))),2),)
    obs=position('JH 10H 9S 10C',caller=3,dealer=1,round=2,upcard='9D',
                 history=history,tricks=(1,0),trick=((2,'AD'),(3,'QD')))
    assert Suit.HEARTS in public_voids(obs)[1]
    assert choose(obs,{'follow'}).card==card('10H')
    assert choose(replace(obs,history=()),{'follow'}).card!=card('10H')


def test_signal_ace_from_ak_and_return_partner_signal():
    obs=position('AC KC 9S 10S 9H',trick=((2,'AD'),(3,'QD')))
    assert choose(obs,{'signals'}).card==card('AC')
    history=(Trick(tuple((p,card(c)) for p,c in ((0,'JH'),(1,'9H'),(2,'AC'),(3,'KH'))),0),)
    obs=position('9C 10C AS KS',history=history,tricks=(1,0))
    assert leadback_suit(obs)==Suit.CLUBS
    assert choose(obs,{'signals'}).card==card('9C')


def test_do_not_treat_ordered_dealer_first_throwoff_as_a_guaranteed_signal():
    history=(Trick(tuple((p,card(c)) for p,c in ((3,'QH'),(0,'JH'),(1,'KH'),(2,'AC'))),0),)
    obs=position('9C 10C AS KS',history=history,dealer=2,caller=0,upcard='10H',tricks=(1,0))
    assert leadback_suit(obs) is None
    assert choose(obs,{'signals'}).card==card('AS')


@pytest.mark.parametrize('groups',[GROUPS,*[frozenset((g,)) for g in sorted(GROUPS)]])
def test_all_strategy_groups_complete_legal_games(groups):
    for seed in range(3):
        game=Game.new(900000+seed)
        bot=OhioHeuristicBot(groups)
        for _ in range(1500):
            if game.phase=='game_over':break
            decision=bot.decide(game.observe())
            assert decision.action in game.legal_actions()
            game.apply(decision.action)
        else:pytest.fail('Lesson-policy game did not terminate')
        assert max(game.scores)>=10


def test_search_remains_observation_only_and_rollouts_do_not_train_profile():
    game=Game.new(901000)
    obs=game.observe()
    first=OhioSearchBot(4,123)
    result=first.decide(obs)
    assert first.profile.snapshot()==PublicProfile().snapshot()
    game.hands[0],game.hands[2]=game.hands[2],game.hands[0]
    assert game.observe()==obs
    second=OhioSearchBot(4,123).decide(game.observe())
    assert result.action==second.action and result.estimates==second.estimates
    assert len(result.estimates)==len(obs.legal)
    assert 'conventions' in result.explanation


def test_public_profile_is_idempotent_and_ignores_private_hand():
    history=(Trick(tuple((p,card(c)) for p,c in ((0,'JH'),(1,'9H'),(2,'AC'),(3,'KH'))),0),)
    obs=replace(position('9C 10C AS KS',history=history,tricks=(1,0)),bids=((0,'call:hearts:0'),))
    a,b=PublicProfile(),PublicProfile()
    a.update(obs);a.update(obs)
    b.update(replace(obs,hand=(card('9D'),),own_discard=card('10D')))
    assert a.snapshot()==b.snapshot()
    assert sum(row[1] for row in a.bids)==1
    assert sum(sum(row) for row in a.leads)==1


def past_tricks(hand, count=3):
    """Distinct public cards for isolating late-hand policy branches."""
    available=[c for c in make_deck() if c not in hand]
    return tuple(Trick(tuple((p,c) for p,c in enumerate(available[i*4:i*4+4])),0) for i in range(count))


def test_fourth_lead_preserves_partner_trump_with_exception_for_returning_to_maker():
    hand=[card('JH'),card('9C')]
    obs=position('JH 9C',history=past_tricks(hand),tricks=(3,0))
    assert choose(obs,{'lead'}).card==card('9C')
    obs=replace(obs,caller=2,tricks=(1,2))
    assert choose(obs,{'lead'}).card==card('JH')


def test_end_play_retains_boss_plus_second_trump_after_first_cut():
    history=(Trick(tuple((p,card(c)) for p,c in ((1,'AC'),(2,'9C'),(3,'JC'),(0,'9H'))),0),)
    obs=position('JH AH 9D 10D',dealer=0,caller=0,history=history,tricks=(1,0))
    assert choose(obs,{'lead'}).card==card('9D')


def test_discard_ace_in_makers_known_void_instead_of_last_live_ace():
    history=(Trick(tuple((p,card(c)) for p,c in ((0,'9C'),(1,'9H'),(2,'10C'),(3,'JC'))),1),)
    obs=position('AC AD',caller=1,history=history,tricks=(0,1),trick=((1,'AH'),))
    assert choose(obs,{'follow'}).card==card('AC')


@pytest.mark.parametrize('groups',[GROUPS,*[frozenset((g,)) for g in sorted(GROUPS)]])
def test_search_variants_finish_matches_and_never_skip_legal_alternatives(groups):
    game=Game.new(902000)
    bot=OhioSearchBot(2,902001,groups)
    for _ in range(1500):
        if game.phase=='game_over':break
        obs=game.observe()
        decision=bot.decide(obs)
        assert decision.action in obs.legal
        if len(obs.legal)>1:assert len(decision.estimates)==len(obs.legal)
        game.apply(decision.action)
    else:pytest.fail('Ohio search match did not terminate')
    assert max(game.scores)>=10


def test_first_seat_draws_ordered_right_with_second_highest_trump():
    obs=position('JD AH 9H AC KC',caller=0,dealer=3,upcard='JH')
    assert choose(obs,{'lead'}).card==card('AH')


def test_equivalent_trump_follow_shows_partner_retained_pickup_ace():
    obs=position('JD AH 9C 10C KS',seat=0,dealer=0,caller=2,upcard='AH',trick=((1,'JH'),(2,'9H'),(3,'KH')))
    assert choose(obs,{'signals'}).card==card('JD')


def test_next_ace_is_deferred_when_green_king_low_can_be_led():
    obs=position('AD KC 9C 9H 10H',caller=1)
    assert choose(obs,{'lead'}).card==card('9C')


def test_donation_leads_small_trump_even_without_an_opening_boss():
    obs=position('9H 10D 9C 10C 9S',scores=(9,6),upcard='JH')
    assert choose(obs,{'lead'}).card==card('9H')


def test_dealer_lone_evaluates_its_own_ak_discard_not_the_partner_hand_discard():
    obs=position('AH KH AC KC AS',phase='bid',dealer=0,upcard='QH')
    assert choose(obs).alone


def test_disabling_all_groups_preserves_established_search_decisions_and_values():
    from agents.bots import HeuristicBot
    from agents.search import SearchBot
    game=Game.new(903333)
    policy=HeuristicBot()
    seen=set()
    while game.phase not in ('hand_over','game_over'):
        obs=game.observe()
        seen.add(obs.phase)
        expected=SearchBot(3,321).decide(obs)
        actual=OhioSearchBot(3,321,groups=frozenset()).decide(obs)
        assert actual.action==expected.action
        assert actual.estimates==expected.estimates
        game.apply(policy.decide(obs).action)
    assert {'bid','play'}<=seen


def test_public_profile_does_not_count_terminal_score_update_as_another_hand():
    from agents.bots import HeuristicBot
    game=Game.new(903334)
    profile=PublicProfile()
    while game.phase not in ('hand_over','game_over'):
        profile.update(game.observe())
        game.apply(HeuristicBot().decide(game.observe()).action)
    before=profile.snapshot()
    profile.update(game.observe())
    assert profile.snapshot()==before
