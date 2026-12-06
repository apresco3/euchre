"""Standard four-player partnership Euchre. No agent logic lives here."""

from dataclasses import dataclass, field
from random import Random

from engine.cards import Card, Rank, Suit, effective_suit, shuffled_deck


@dataclass(frozen=True)
class Action:
    kind: str
    card: Card | None = None
    suit: Suit | None = None
    alone: bool = False

    @property
    def key(self):
        if self.card:
            return f"{self.kind}:{self.card.suit.value}:{self.card.rank.value}"
        if self.suit:
            return f"call:{self.suit.value}:{int(self.alone)}"
        return self.kind


@dataclass(frozen=True)
class Trick:
    cards: tuple[tuple[int, Card], ...]
    winner: int


@dataclass(frozen=True)
class Observation:
    """The complete agent boundary: own cards plus public information only."""

    seat: int
    hand: tuple[Card, ...]
    counts: tuple[int, ...]
    dealer: int
    turn: int
    phase: str
    round: int
    upcard: Card
    trump: Suit | None
    caller: int | None
    alone: bool
    scores: tuple[int, int]
    tricks: tuple[int, int]
    history: tuple[Trick, ...]
    trick: tuple[tuple[int, Card], ...]
    bids: tuple[tuple[int, str], ...]
    own_discard: Card | None
    legal: tuple[Action, ...]


def card_power(card: Card, trump: Suit, led: Suit) -> int:
    suit = effective_suit(card, trump)
    if suit == trump:
        if card.rank == Rank.JACK:
            return 40 if card.suit == trump else 39
        return 20 + card.rank.value
    return card.rank.value if suit == led else 0


def trick_winner(cards, trump):
    led = effective_suit(cards[0][1], trump)
    return max(cards, key=lambda play: card_power(play[1], trump, led))[0]


def hand_points(caller: int, alone: bool, tricks) -> tuple[int, int]:
    makers = caller % 2
    result = [0, 0]
    won = tricks[makers]
    result[makers if won >= 3 else 1 - makers] = (
        (4 if alone else 2) if won == 5 else (1 if won >= 3 else 2)
    )
    return tuple(result)


@dataclass
class Game:
    rng: Random = field(default_factory=Random, repr=False)
    dealer: int = 0
    scores: list[int] = field(default_factory=lambda: [0, 0])
    hands: list[list[Card]] = field(default_factory=lambda: [[], [], [], []])
    kitty: list[Card] = field(default_factory=list)
    phase: str = "bid"
    round: int = 1
    turn: int = 1
    upcard: Card | None = None
    trump: Suit | None = None
    caller: int | None = None
    alone: bool = False
    trick: list[tuple[int, Card]] = field(default_factory=list)
    history: list[Trick] = field(default_factory=list)
    bids: list[tuple[int, str]] = field(default_factory=list)
    tricks: list[int] = field(default_factory=lambda: [0, 0])
    discards: dict[int, Card] = field(default_factory=dict)
    hand_number: int = 0
    last_points: tuple[int, int] = (0, 0)

    @classmethod
    def new(cls, seed=None, dealer=0):
        game = cls(rng=Random(seed), dealer=dealer)
        game.deal()
        return game

    def deal(self):
        deck = shuffled_deck(self.rng)
        self.hands = [deck[i * 5:(i + 1) * 5] for i in range(4)]
        self.upcard, self.kitty = deck[20], deck[21:]
        self.phase, self.round, self.turn = "bid", 1, (self.dealer + 1) % 4
        self.trump, self.caller, self.alone = None, None, False
        self.trick, self.history, self.bids, self.discards = [], [], [], {}
        self.tricks, self.last_points = [0, 0], (0, 0)
        self.hand_number += 1

    @property
    def inactive(self):
        return (self.caller + 2) % 4 if self.alone else None

    def next_seat(self, seat):
        nxt = (seat + 1) % 4
        return (nxt + 1) % 4 if nxt == self.inactive else nxt

    def legal_actions(self):
        if self.phase == "bid":
            suits = [self.upcard.suit] if self.round == 1 else [s for s in Suit if s != self.upcard.suit]
            actions = [Action("call", suit=s, alone=a) for s in suits for a in (False, True)]
            if not (self.round == 2 and self.turn == self.dealer):
                actions.insert(0, Action("pass"))
            return actions
        if self.phase == "discard":
            return [Action("discard", card=c) for c in self.hands[self.turn]]
        if self.phase == "play":
            hand = self.hands[self.turn]
            led = effective_suit(self.trick[0][1], self.trump) if self.trick else None
            follow = [c for c in hand if effective_suit(c, self.trump) == led]
            return [Action("play", card=c) for c in follow or hand]
        if self.phase == "hand_over":
            return [Action("next")]
        return []

    def observe(self, seat=None):
        seat = self.turn if seat is None else seat
        return Observation(
            seat, tuple(self.hands[seat]), tuple(map(len, self.hands)), self.dealer,
            self.turn, self.phase, self.round, self.upcard, self.trump, self.caller,
            self.alone, tuple(self.scores), tuple(self.tricks), tuple(self.history),
            tuple(self.trick), tuple(self.bids), self.discards.get(seat),
            tuple(self.legal_actions()) if seat == self.turn else (),
        )

    def apply(self, action):
        if action not in self.legal_actions():
            raise ValueError("Illegal action for the current turn")
        seat = self.turn
        if action.kind == "next":
            self.dealer = (self.dealer + 1) % 4
            self.deal()
        elif action.kind == "pass":
            self.bids.append((seat, "pass"))
            if seat == self.dealer:
                self.round = 2
                self.kitty.append(self.upcard)
            self.turn = (seat + 1) % 4
        elif action.kind == "call":
            self.bids.append((seat, action.key))
            self.caller, self.trump, self.alone = seat, action.suit, action.alone
            if self.round == 1:
                self.hands[self.dealer].append(self.upcard)
                self.phase, self.turn = "discard", self.dealer
            else:
                self.start_play()
        elif action.kind == "discard":
            self.hands[seat].remove(action.card)
            self.kitty.append(action.card)
            self.discards[seat] = action.card
            self.start_play()
        elif action.kind == "play":
            self.hands[seat].remove(action.card)
            self.trick.append((seat, action.card))
            if len(self.trick) == (3 if self.alone else 4):
                winner = trick_winner(self.trick, self.trump)
                self.tricks[winner % 2] += 1
                self.history.append(Trick(tuple(self.trick), winner))
                self.trick = []
                self.turn = winner
                if len(self.history) == 5:
                    self.last_points = hand_points(self.caller, self.alone, self.tricks)
                    self.scores = [a + b for a, b in zip(self.scores, self.last_points)]
                    self.phase = "game_over" if max(self.scores) >= 10 else "hand_over"
            else:
                self.turn = self.next_seat(seat)

    def start_play(self):
        self.phase = "play"
        self.turn = self.next_seat(self.dealer)
