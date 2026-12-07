"""Offline hidden-card prediction diagnostics, separate from playing strength.

Truth is used only after predictions have been computed. Agents receive an
Observation and their own RNG, never the game or the truth-owner mapping.
Prior and posterior scores use the identical proposal pool to isolate evidence
weighting from sampling variance. Lower multiclass Brier/log loss is better.
"""

import argparse
from dataclasses import dataclass
import json
import math
from pathlib import Path
from time import perf_counter

from agents.bots import HeuristicBot, RandomBot
from agents.search import SearchBot, DECK
from engine.game import Game
from eval.provenance import provenance


@dataclass(frozen=True)
class BeliefPosition:
    observation: object
    truth: dict
    stage: str


def unknown_cards(obs):
    """Cards whose current location is not already known to the observer."""
    known=set(obs.hand)
    known.update(c for trick in obs.history for _,c in trick.cards)
    known.update(c for _,c in obs.trick)
    if obs.own_discard is not None:known.add(obs.own_discard)
    if obs.round==2 or (obs.phase=='bid' and obs.round==1):known.add(obs.upcard)
    return tuple(c for c in DECK if c not in known)


def ownership_marginals(worlds,weights,cards):
    """Return five-way owner probabilities (four seats plus buried cards)."""
    worlds=list(worlds);weights=list(weights);cards=tuple(cards)
    if not worlds or len(worlds)!=len(weights):
        raise ValueError('Need one nonnegative finite weight per world')
    if any(not math.isfinite(w) or w<0 for w in weights) or sum(weights)<=0:
        raise ValueError('Need nonnegative finite weights with positive total')
    if len(set(cards))!=len(cards):raise ValueError('Scored cards must be distinct')
    total=sum(weights)
    values={card:[0.0]*5 for card in cards}
    for world,weight in zip(worlds,weights):
        owners={}
        for seat,hand in enumerate(world.hands):
            for card in hand:
                if card in owners:raise ValueError('A sampled card has multiple owners')
                owners[card]=seat
        for card in world.kitty:
            if card in owners:raise ValueError('A sampled card has multiple owners')
            owners[card]=4
        for card in cards:
            if card not in owners:raise ValueError('A scored card is missing from a world')
            values[card][owners[card]]+=weight/total
    return {card:tuple(probs) for card,probs in values.items()}


def score_marginals(marginals,truth,epsilon=1e-12):
    """Independent multiclass Brier and clipped categorical log-loss scoring."""
    if not 0<epsilon<1:raise ValueError('epsilon must be in (0,1)')
    if not marginals:return {'cards':0,'brier_sum':0.0,'log_loss_sum':0.0,'zero_truth_support':0}
    brier=log_loss=0.0;zeros=0
    for card,probs in marginals.items():
        if len(probs)!=5 or any(not math.isfinite(p) or p<0 or p>1+1e-10 for p in probs) or abs(sum(probs)-1)>1e-9:
            raise ValueError('Each card needs a normalized five-way distribution')
        owner=truth[card]
        if owner not in range(5):raise ValueError('Invalid truth owner')
        brier+=sum((p-(i==owner))**2 for i,p in enumerate(probs))
        actual=probs[owner]
        zeros+=actual==0
        log_loss-=math.log(max(epsilon,actual))
    return {'cards':len(marginals),'brier_sum':brier,'log_loss_sum':log_loss,'zero_truth_support':zeros}


def evaluate_position(bot,position,proposals):
    """The only bot input is position.observation, not its hidden truth."""
    worlds,weights,diagnostics=bot.posterior_worlds(position.observation,samples=proposals)
    cards=unknown_cards(position.observation)
    prior=ownership_marginals(worlds,[1.0]*len(worlds),cards)
    posterior=ownership_marginals(worlds,weights,cards)
    # Truth is first consulted after both probability predictions are complete.
    return {'stage':position.stage,'prior':score_marginals(prior,position.truth),
            'posterior':score_marginals(posterior,position.truth),'diagnostics':diagnostics}


def _position(game,stage):
    truth={card:seat for seat,hand in enumerate(game.hands) for card in hand}
    truth.update({card:4 for card in game.kitty})
    return BeliefPosition(game.observe(),truth,stage)


def collect_positions(deals=16,seed=1201100,policy_samples=8,population='mixed'):
    if deals<1 or policy_samples<1 or population not in ('mixed','search','heuristic','random'):
        raise ValueError('Use positive deal/sample counts and a known population')
    if not (1201100<=seed and seed+deals<=1201200):
        raise ValueError('Belief diagnostics reserve seeds 1201100–1201199')
    positions=[]
    for index in range(deals):
        game=Game.new(seed+index,dealer=index%4)
        # Include score contexts where call/loner incentives differ.
        game.scores=[index%10,(index*3+2)%10]
        policies=[]
        for seat in range(4):
            style=(index+seat)%3 if population=='mixed' else {'search':0,'heuristic':1,'random':2}[population]
            policies.append(SearchBot(policy_samples,seed+index*17+seat+30000) if style==0
                            else HeuristicBot() if style==1 else RandomBot(seed+index*17+seat+30000))
        seen=set()
        for _ in range(60):
            if game.phase in ('hand_over','game_over'):break
            obs=game.observe()
            stage=None
            if game.phase=='bid' and len(game.bids)==2:stage='bid'
            elif game.phase=='play' and not game.trick and len(game.history)<4:
                stage=f'play-after-{len(game.history)}-tricks'
            if stage is not None and stage not in seen and len(obs.legal)>1:
                positions.append(_position(game,stage));seen.add(stage)
            decision=policies[game.turn].decide(obs)
            if decision.action not in obs.legal:raise AssertionError('Trace policy produced an illegal action')
            game.apply(decision.action)
        else:raise AssertionError('Trace hand did not terminate')
    return positions


def _aggregate(rows):
    result={}
    for key in ('prior','posterior'):
        cards=sum(row[key]['cards'] for row in rows)
        result[key]={
            'cards':cards,
            'mean_multiclass_brier':sum(row[key]['brier_sum'] for row in rows)/cards if cards else None,
            'mean_clipped_log_loss':sum(row[key]['log_loss_sum'] for row in rows)/cards if cards else None,
            'zero_truth_support':sum(row[key]['zero_truth_support'] for row in rows),
        }
    result['positions']=len(rows)
    if rows:
        result['posterior_minus_prior_brier']=result['posterior']['mean_multiclass_brier']-result['prior']['mean_multiclass_brier']
        result['posterior_minus_prior_log_loss']=result['posterior']['mean_clipped_log_loss']-result['prior']['mean_clipped_log_loss']
    return result


def benchmark_beliefs(agents=('opponent',),deals=16,samples=96,seed=1201100,policy_samples=8,population='mixed',progress=None):
    from agents.opponent import OPPONENT_AGENTS
    agents=tuple(agents)
    if not agents or len(set(agents))!=len(agents) or any(a not in OPPONENT_AGENTS for a in agents):
        raise ValueError('Use distinct registered opponent-model candidates')
    if samples<1:raise ValueError('Use a positive proposal count')
    started=perf_counter()
    positions=collect_positions(deals,seed,policy_samples,population)
    results=[]
    for agent in agents:
        # Same initial seed per candidate; posterior generation is deterministic
        # and all candidates use the exact same fixed observed positions.
        bot=OPPONENT_AGENTS[agent](samples,seed+500000)
        rows=[evaluate_position(bot,position,samples) for position in positions]
        summary=_aggregate(rows)
        summary.update({'candidate':agent,'by_stage':{stage:_aggregate([r for r in rows if r['stage']==stage]) for stage in sorted({r['stage'] for r in rows})}})
        values=[r['diagnostics'] for r in rows]
        summary['diagnostics']={
            'mean_ess':sum(d.get('ess',samples) for d in values)/len(values) if values else None,
            'proposals_per_position':samples,
            'positions_with_evidence':sum(d.get('evidence_events',0)>0 for d in values),
        }
        results.append(summary)
        if progress:progress(summary)
    return {'purpose':__doc__,'provenance':provenance(),'seed':seed,'deals':deals,
            'positions':len(positions),'proposals':samples,'trace_population':population,'trace_search_samples':policy_samples,
            'results':results,'elapsed_seconds':perf_counter()-started,
            'prior_description':'Uniform weights on the exact-uniform proposal pool returned by the candidate. This isolates evidence weighting; it is not a separate run of the current SearchBot allocation fallback.',
            'scoring':'Card-weighted five-category multiclass Brier (sum over owner categories) and log probability of actual owner; lower is better. Log loss clips probabilities at 1e-12 and separately counts zero truth support. Known own/played/upcard/own-discard cards are excluded.',
            'limitations':'Offline private truth is confined to scoring. These are synthetic held-out traces, not human calibration data. Positions/cards in one hand are correlated; raw card count is not an independent sample count. Finite-particle log loss is sensitive to zero support. Better belief scores alone do not prove stronger play or authorize promotion.'}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--agents',nargs='+',default=['opponent'])
    parser.add_argument('--deals',type=int,default=16)
    parser.add_argument('--samples',type=int,default=96,help='Proposal particles per position; no action rollouts')
    parser.add_argument('--seed',type=int,default=1201100)
    parser.add_argument('--policy-samples',type=int,default=8)
    parser.add_argument('--population',choices=['mixed','search','heuristic','random'],default='mixed')
    parser.add_argument('--output',type=Path,default=Path('eval/results/opponent-beliefs.json'))
    args=parser.parse_args()
    def progress(r):print(f"{r['candidate']}: Brier delta {r['posterior_minus_prior_brier']:+.5f}; log-loss delta {r['posterior_minus_prior_log_loss']:+.5f}",flush=True)
    try:result=benchmark_beliefs(args.agents,args.deals,args.samples,args.seed,args.policy_samples,args.population,progress)
    except ValueError as exc:parser.error(str(exc))
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2)+'\n')
    print(f'Saved {args.output}',flush=True)


if __name__=='__main__':main()
