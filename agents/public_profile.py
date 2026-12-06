"""Small per-table model of public behaviour, never stored private hands.

Only actual decision observations update this model. Hypothetical rollouts read
its frozen summary and cannot teach it facts from sampled or private cards.
"""

from dataclasses import dataclass,field
from engine.cards import effective_suit
from engine.game import hand_points


@dataclass
class PublicProfile:
    bids: list = field(default_factory=lambda:[[0,0] for _ in range(4)])
    leads: list = field(default_factory=lambda:[[0,0,0] for _ in range(4)])
    seen_bids: set = field(default_factory=set)
    seen_leads: set = field(default_factory=set)

    def update(self,obs):
        scores=obs.scores
        if obs.phase in ("hand_over","game_over"):
            points=hand_points(obs.caller,obs.alone,obs.tricks)
            scores=tuple(s-p for s,p in zip(scores,points))
        hand=(obs.dealer,obs.upcard,scores)
        for index,(seat,action) in enumerate(obs.bids):
            key=(hand,index)
            if key not in self.seen_bids:
                self.seen_bids.add(key)
                self.bids[seat][0]+=action!="pass"
                self.bids[seat][1]+=1
        trick=obs.history[0].cards if obs.history else obs.trick
        if obs.trump and trick and hand not in self.seen_leads:
            self.seen_leads.add(hand)
            seat,card=trick[0]
            suit=effective_suit(card,obs.trump)
            from agents.ohio import same_color
            category=0 if suit==obs.trump else 1 if same_color(suit,obs.trump) else 2
            self.leads[seat][category]+=1

    def snapshot(self):
        return tuple(tuple(row) for row in self.bids),tuple(tuple(row) for row in self.leads)
