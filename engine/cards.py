"""Card identities and deck construction for euchre."""

from dataclasses import dataclass
from enum import Enum, IntEnum
from random import Random


class Suit(Enum):
    CLUBS = "clubs"
    DIAMONDS = "diamonds"
    HEARTS = "hearts"
    SPADES = "spades"


class Rank(IntEnum):
    NINE = 9
    TEN = 10
    JACK = 11
    QUEEN = 12
    KING = 13
    ACE = 14


@dataclass(frozen=True)
class Card:
    suit: Suit
    rank: Rank


_SAME_COLOR_SUIT = {
    Suit.CLUBS: Suit.SPADES,
    Suit.SPADES: Suit.CLUBS,
    Suit.DIAMONDS: Suit.HEARTS,
    Suit.HEARTS: Suit.DIAMONDS,
}


def effective_suit(card: Card, trump: Suit) -> Suit:
    """Return the suit the card counts as when following suit."""
    if card.rank == Rank.JACK and card.suit == _SAME_COLOR_SUIT[trump]:
        return trump
    return card.suit


def make_deck() -> list[Card]:
    """Return a fresh 24-card deck in suit and rank order."""
    return [Card(suit, rank) for suit in Suit for rank in Rank]


def shuffled_deck(rng: Random) -> list[Card]:
    """Return a fresh deck shuffled using the caller's random generator."""
    deck = make_deck()
    rng.shuffle(deck)
    return deck
