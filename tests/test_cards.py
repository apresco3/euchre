from random import Random

import pytest

from engine.cards import Card, Rank, Suit, effective_suit, make_deck, shuffled_deck


def test_deck_has_six_distinct_cards_per_suit():
    deck = make_deck()

    assert len(deck) == len(set(deck)) == 24
    for suit in Suit:
        assert {card.rank.value for card in deck if card.suit == suit} == set(range(9, 15))


def test_shuffle_preserves_cards_and_is_reproducible():
    deck = shuffled_deck(Random(42))

    assert deck == shuffled_deck(Random(42))
    assert deck != make_deck()
    assert set(deck) == set(make_deck())


@pytest.mark.parametrize(
    ("trump", "left_bower_suit"),
    [
        (Suit.HEARTS, Suit.DIAMONDS),
        (Suit.DIAMONDS, Suit.HEARTS),
        (Suit.SPADES, Suit.CLUBS),
        (Suit.CLUBS, Suit.SPADES),
    ],
)
def test_only_the_left_bower_changes_suit(trump, left_bower_suit):
    deck = make_deck()

    assert [card for card in deck if effective_suit(card, trump) != card.suit] == [
        Card(left_bower_suit, Rank.JACK)
    ]
    assert effective_suit(Card(left_bower_suit, Rank.JACK), trump) == trump
