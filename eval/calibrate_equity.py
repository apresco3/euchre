"""Fit dealer-relative future hand outcomes from seeded, observation-only self-play."""

import argparse
from collections import Counter
import json
from pathlib import Path
import sys

from agents.search import SearchBot
from engine.game import Game


def calibrate(deals=1000,samples=4,seed=200000):
    counts=Counter({pair:1 for pair in ((1,0),(2,0),(4,0),(0,1),(0,2),(0,4))})
    for i in range(deals):
        game=Game.new(seed+i,dealer=i%4)
        bot=SearchBot(samples,seed+i+100000)
        while game.phase not in ("hand_over","game_over"):
            game.apply(bot.decide(game.observe()).action)
        points=game.last_points
        counts[(points[game.dealer%2],points[1-game.dealer%2])]+=1
        if (i+1)%100==0:print(f"{i+1}/{deals} self-play training hands",file=sys.stderr,flush=True)
    total=sum(counts.values())
    return {"training_deals":deals,"training_samples":samples,"seed":seed,"smoothing_count":1,
            "outcomes":[{"dealer_points":a,"other_points":b,"count":count,"probability":count/total} for (a,b),count in counts.items()],
            "limitations":"IID future hand outcomes conditional only on dealer team, fitted at score zero using low-budget search self-play. Actual bidding/play depends on score, opponent, and history. This is an approximate match-equity objective, not optimal Euchre play."}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--deals",type=int,default=1000)
    p.add_argument("--samples",type=int,default=4)
    p.add_argument("--seed",type=int,default=200000)
    p.add_argument("--output",type=Path,default=Path("agents/equity_model.json"))
    args=p.parse_args()
    if args.deals<1 or args.samples<1:p.error("Use positive deal and sample counts")
    model=calibrate(args.deals,args.samples,args.seed)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(model,indent=2)+"\n")
    print(f"Saved equity model to {args.output}")


if __name__=="__main__":main()
