"""Fit an auditable small bidding model from the baseline search's own choices."""

import argparse
import json
from math import log
from pathlib import Path
import sys

from agents.inference import bid_features,sigmoid
from agents.search import SearchBot
from engine.game import Game,Action


def fit(records, prior_threshold):
    if not records:return prior_threshold,.65
    best=None
    for threshold_step in range(5,76):
        threshold=threshold_step/10
        for temperature in (.25,.4,.55,.7,1.0,1.5):
            loss=0.0
            for value,target,noise_probability in records:
                p=.75*sigmoid((value-threshold)/temperature)+.25*noise_probability
                loss-=log(max(1e-12,p if target else 1-p))
            if best is None or loss<best[0]:best=(loss,threshold,temperature)
    return best[1],best[2]


def calibrate(deals=256,samples=32,seed=100000):
    contexts={}
    for i in range(deals):
        g=Game.new(seed+i,dealer=i%4)
        bot=SearchBot(samples,seed+i+10000)
        # The baseline ignores previous bid likelihoods, so forcing legal passes
        # allows balanced coverage of all eight auction positions without changing
        # the hand-based policy being modeled. No evaluation seeds are used.
        for _ in range(8):
            obs=g.observe()
            suits,values=bid_features(obs.hand,obs.seat,obs.dealer,obs.upcard,obs.round)
            decision=bot.decide(obs)
            key=f"{obs.round}:{(obs.seat-obs.dealer)%4}"
            rows=contexts.setdefault(key,{"call":[],"alone":[]})
            forced=obs.round==2 and obs.seat==obs.dealer
            if not forced:
                noise=2*len(suits)/(2*len(suits)+1)
                rows["call"].append((max(values),decision.action.kind=="call",noise))
            if decision.action.kind=="call":
                value=values[suits.index(decision.action.suit)]
                rows["alone"].append((value,decision.action.alone,.5))
            if forced:break
            g.apply(Action("pass"))
        if (i+1)%32==0:print(f"Calibrated {i+1}/{deals} training deals",file=sys.stderr,flush=True)
    result={"method":"Maximum likelihood grid fit of noisy sigmoid call/loner propensity to SearchBot decisions; 25% unmodeled action mixture remains.",
            "training_deals":deals,"training_samples":samples,"seed":seed,"contexts":{},
            "limitations":"Approximate behavior model at score 0–0; not an equilibrium policy. Auction positions are sampled through forced legal passes. Suit preference temperature is not fitted."}
    for key,rows in contexts.items():
        ct,cp=fit(rows["call"],3.0)
        lt,lp=fit(rows["alone"],5.3)
        result["contexts"][key]={"call_threshold":ct,"call_temperature":cp,"lone_threshold":lt,"lone_temperature":lp,
                                 "call_examples":len(rows["call"]),"lone_examples":len(rows["alone"])}
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--deals",type=int,default=256)
    p.add_argument("--samples",type=int,default=32)
    p.add_argument("--seed",type=int,default=100000)
    p.add_argument("--output",type=Path,default=Path("agents/bid_model.json"))
    args=p.parse_args()
    if args.deals<1 or args.samples<1:p.error("Use positive deal and sample counts")
    model=calibrate(args.deals,args.samples,args.seed)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(model,indent=2)+"\n")
    print(f"Saved bidding model to {args.output}")


if __name__=="__main__":main()
