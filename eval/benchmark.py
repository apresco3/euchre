"""Duplicate-deal benchmark. Run: python -m eval.benchmark --deals 200."""

import argparse
import json
import math
import statistics
import sys
from pathlib import Path
from time import perf_counter

from agents.bots import HeuristicBot, RandomBot
from agents.search import SearchBot, DeeperSearchBot
from agents.inference import InferenceBot,CalibratedInferenceBot,PolicySearchBot
from engine.game import Game
from agents.ohio import OHIO_AGENTS

CANDIDATES = {
    "search": SearchBot, "inference": InferenceBot,
    "calibrated": CalibratedInferenceBot, "policy": PolicySearchBot,
    "deeper": DeeperSearchBot, **OHIO_AGENTS,
}


def benchmark(deals=200, samples=80, seed=2026, baseline="heuristic", progress=None, agent="search"):
    if agent not in CANDIDATES or baseline not in ("heuristic","search","random"):
        raise ValueError("Unknown candidate or baseline")
    started=perf_counter()
    differences=[]
    outcomes={"wins":0,"losses":0,"ties":0}
    seconds=[]
    total_points=[0,0]
    for i in range(deals):
        pair=[]
        for search_team in (0,1):
            g=Game.new(seed+i,dealer=i%4)
            strong=CANDIDATES[agent](samples,seed+i*2+search_team)
            other=(HeuristicBot() if baseline=="heuristic" else SearchBot(samples,seed+i*2+search_team+100000) if baseline=="search" else RandomBot(seed+i))
            while g.phase not in ("hand_over","game_over"):
                bot=strong if g.turn%2==search_team else other
                d=bot.decide(g.observe())
                if bot is strong and d.samples:seconds.append(d.elapsed)
                g.apply(d.action)
            ours,theirs=g.last_points[search_team],g.last_points[1-search_team]
            total_points[0]+=ours
            total_points[1]+=theirs
            pair.append(ours-theirs)
            outcomes["wins" if ours>theirs else "losses" if ours<theirs else "ties"]+=1
        differences.append(statistics.mean(pair))
        if progress:
            progress(i+1,deals,perf_counter()-started)
    mean=statistics.mean(differences)
    margin=1.96*statistics.stdev(differences)/math.sqrt(deals) if deals>1 else None
    return {
        "method":"Paired duplicate hands; search partnership swaps with baseline on the same deal. 95% normal CI uses deal-pair means.",
        "deals":deals,"hands":deals*2,"samples":samples,"seed":seed,"baseline":baseline,"agent":agent,
        "point_difference_per_hand":mean,"paired_95_ci":[mean-margin,mean+margin] if margin is not None else None,
        "hand_outcomes":outcomes,"points":{"search":total_points[0],"baseline":total_points[1]},
        "decision_seconds_mean":statistics.mean(seconds) if seconds else 0,
        "decision_seconds_p95":sorted(seconds)[min(len(seconds)-1,int(len(seconds)*.95))] if seconds else 0,
        "elapsed_seconds":perf_counter()-started,
        "limitations":"This measures performance against one baseline, not optimality or general strength. Inference uses an approximate bidding model; rollout and determinization biases remain.",
    }


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--deals",type=int,default=200)
    p.add_argument("--samples",type=int,default=80)
    p.add_argument("--seed",type=int,default=2026)
    p.add_argument("--baseline",choices=["heuristic","random","search"],default="heuristic")
    p.add_argument("--agent",choices=list(CANDIDATES),default="search")
    p.add_argument("--output",type=Path)
    args=p.parse_args()
    if args.deals<2 or args.samples<1:p.error("Use at least 2 deals and 1 sample")
    def progress(done,total,elapsed):
        if done%25==0 or done==total:
            print(f"{done}/{total} duplicate deals · {elapsed:.1f}s",file=sys.stderr,flush=True)
    result=benchmark(args.deals,args.samples,args.seed,args.baseline,progress,args.agent)
    rendered=json.dumps(result,indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(rendered+"\n")
    print(rendered)


if __name__=="__main__":main()
