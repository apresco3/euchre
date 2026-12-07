"""Offline-fitted, observation-only probabilities for public Euchre actions.

This predicts behavior, not card ownership or optimal actions. Positive uniform
contamination preserves support for unusual players. No game state, opponent
hand, training or per-table mutable memory is accessed at inference time.
"""

from functools import lru_cache
from math import exp, isfinite
import json
from pathlib import Path

from agents.bots import heuristic_action, strength, discard_card
from engine.cards import Rank, Suit, effective_suit
from engine.game import card_power, trick_winner

MODEL_PATH = Path(__file__).with_name('opponent_model.json')
MODEL_VERSION = 1
SAME_COLOR = {Suit.SPADES: Suit.CLUBS, Suit.CLUBS: Suit.SPADES,
              Suit.HEARTS: Suit.DIAMONDS, Suit.DIAMONDS: Suit.HEARTS}


def feature_rows(obs):
    """Return sparse action features using only the supplied Observation."""
    if not obs.legal:
        return []
    preferred=heuristic_action(obs)
    relative=(obs.seat-obs.dealer)%4
    own_score=obs.scores[obs.seat%2]/10
    other_score=obs.scores[1-obs.seat%2]/10
    bid_values={}
    if obs.phase=='bid':
        for action in obs.legal:
            if action.kind!='call' or action.suit in bid_values:continue
            hand=list(obs.hand)
            if obs.round==1 and obs.seat==obs.dealer:
                hand.append(obs.upcard)
                hand.remove(discard_card(hand,action.suit))
            trumps=[c for c in hand if effective_suit(c,action.suit)==action.suit]
            side=[c for c in hand if effective_suit(c,action.suit)!=action.suit]
            bid_values[action.suit]=(hand,trumps,side,strength(hand,action.suit))
        maximum=max((v[3] for v in bid_values.values()),default=0)/6
    led=effective_suit(obs.trick[0][1],obs.trump) if obs.trick and obs.trump else None
    winner=trick_winner(obs.trick,obs.trump) if obs.trick and obs.trump else None
    partner_ahead=winner is not None and winner%2==obs.seat%2
    winners=[]
    if obs.phase=='play' and obs.trick:
        winners=[a.card for a in obs.legal if trick_winner((*obs.trick,(obs.seat,a.card)),obs.trump)==obs.seat]
    cheapest_win=min((card_power(c,obs.trump,led) for c in winners),default=-1)
    rows=[]
    for action in obs.legal:
        f={'bias':1., 'heuristic':float(action==preferred)}
        if obs.phase=='bid':
            call=action.kind=='call';alone=call and action.alone
            for name,value in [('call',call),('pass',not call),('alone',alone)]:
                if value:
                    f[name]=1.
                    f[f'{name}:position:{relative}']=1.
                    f[f'{name}:round:{obs.round}']=1.
                    f[f'{name}:own_score']=own_score
                    f[f'{name}:other_score']=other_score
                    f[f'{name}:four_wins']=float(obs.scores[obs.seat%2]>=6)
                    f[f'{name}:near_loss']=float(obs.scores[1-obs.seat%2]>=8)
            if not call:
                f['pass:max_strength']=maximum
                f['pass:max_strength2']=maximum*maximum
            else:
                hand,trumps,side,value=bid_values[action.suit]
                control=value/6
                counts={s:sum(effective_suit(c,action.suit)==s for c in hand) for s in Suit}
                facts={'strength':control,'strength2':control*control,'trumps':len(trumps)/5,
                       'right':float(any(c.rank==Rank.JACK and c.suit==action.suit for c in hand)),
                       'left':float(any(c.rank==Rank.JACK and c.suit==SAME_COLOR[action.suit] for c in hand)),
                       'trump_ace':float(any(c.rank==Rank.ACE for c in trumps)),
                       'side_aces':sum(c.rank==Rank.ACE for c in side)/3,
                       'voids':sum(v==0 for v in counts.values())/3,
                       'two_suited':float(sum(v>0 for v in counts.values())<=2),
                       'next':float(action.suit==SAME_COLOR[obs.upcard.suit]),
                       'dealer_partner':float(obs.seat%2==obs.dealer%2)}
                for name,v in facts.items():
                    f['call:'+name]=v
                    if alone:f['alone:'+name]=v
                f[f'call:strength:position:{relative}']=control
                f['call:relative_strength']=control-maximum
                f['alone:own_score_strength']=own_score*control if alone else 0.
        elif action.card is not None and obs.trump:
            c=action.card;suit=effective_suit(c,obs.trump)
            trump=suit==obs.trump
            count=sum(effective_suit(x,obs.trump)==suit for x in obs.hand)
            rank=c.rank.value/14
            power=card_power(c,obs.trump,led or suit)/40
            wins=c in winners
            f.update({'rank':rank,'power':power,'trump':float(trump),'ace':float(c.rank==Rank.ACE),
                      'bower':float(trump and c.rank==Rank.JACK),'suit_length':count/5,
                      'singleton':float(count==1),'lead':float(not obs.trick),
                      'following':float(suit==led),'wins':float(wins),
                      'cheapest_win':float(wins and card_power(c,obs.trump,led)==cheapest_win),
                      'partner_ahead:rank':rank*partner_ahead,
                      'partner_ahead:trump':float(partner_ahead and trump),
                      'partner_ahead:wins':float(partner_ahead and wins),
                      'opponent_ahead:wins':float(not partner_ahead and wins),
                      'last_seat:wins':float(wins and len(obs.trick)==(2 if obs.alone else 3)),
                      'maker:trump':float(obs.caller%2==obs.seat%2 and trump) if obs.caller is not None else 0.,
                      'lead:trump':float(not obs.trick and trump),'lead:ace':float(not obs.trick and c.rank==Rank.ACE),
                      'lead:length':count/5 if not obs.trick else 0.,
                      'next_color':float(suit==SAME_COLOR[obs.trump]),
                      'hand_remaining:rank':len(obs.hand)/5*rank,
                      'late:trump':len(obs.history)/5*trump,
                      'own_score:trump':own_score*trump,'other_score:trump':other_score*trump,
                      'solo:trump':float(obs.alone and trump)})
            # The cost of an ace depends on whether another card of its suit remains.
            f['ace:length']=float(c.rank==Rank.ACE)*count/5
        rows.append({k:float(v) for k,v in f.items() if v})
    return rows


@lru_cache(maxsize=1)
def load_model():
    """Read the shipped immutable model, or safely use a uniform cold start."""
    if not MODEL_PATH.exists():
        return {'version':MODEL_VERSION,'weights':{},'calibration':{}}
    model=json.loads(MODEL_PATH.read_text())
    if model.get('version')!=MODEL_VERSION:
        raise ValueError('Unsupported opponent behavior model version')
    return model


def row_probabilities(rows, weights, temperature=1., contamination=0.):
    if not rows:return []
    temperature=max(.05,float(temperature))
    contamination=max(0.,min(1.,float(contamination)))
    logits=[sum(weights.get(k,0.)*v for k,v in row.items())/temperature for row in rows]
    if not all(isfinite(v) for v in logits):
        return [1/len(rows)]*len(rows)
    maximum=max(logits)
    values=[exp(max(-700.,v-maximum)) for v in logits]
    total=sum(values)
    return [(1-contamination)*v/total+contamination/len(rows) for v in values]


def action_probabilities(obs, model=None):
    """A normalized distribution over legal action keys; forced moves have p=1."""
    if not obs.legal:return {}
    if len(obs.legal)==1:return {obs.legal[0].key:1.}
    model=load_model() if model is None else model
    weights=model.get('weights',{}).get(obs.phase,{})
    calibration=model.get('calibration',{}).get(obs.phase,{})
    # Unusual behavior always retains support, even if a supplied model omits it.
    contamination=max(.05,calibration.get('contamination',.15))
    probabilities=row_probabilities(feature_rows(obs),weights,calibration.get('temperature',1.),contamination)
    return {a.key:p for a,p in zip(obs.legal,probabilities)}
