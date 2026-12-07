"""Profile bot decisions on reproducible public-information game positions.

Positions follow a heuristic policy, not the measured bot, so each search depth
sees exactly the same hands, scores, auctions and partial tricks. This measures
latency and legality; it is not a playing-strength or probability-calibration test.
"""

import argparse
from collections import defaultdict
import json
from pathlib import Path
import statistics
from time import process_time, perf_counter

from agents.bots import heuristic_action
from agents.equity import EquitySearchBot
from agents.search import SearchBot
from engine.game import Game
from eval.provenance import provenance
from agents.ohio import OHIO_AGENTS
from agents.opponent import OPPONENT_AGENTS

CANDIDATES={"search":SearchBot,"equity":EquitySearchBot,**OHIO_AGENTS,**OPPONENT_AGENTS}


def summarize(rows):
    wall=sorted(row[0] for row in rows)
    return {"decisions":len(rows),"wall_seconds_mean":statistics.mean(wall),
            "wall_seconds_median":statistics.median(wall),
            "wall_seconds_p95":wall[min(len(wall)-1,int(.95*len(wall)))],
            "wall_seconds_max":max(wall),
            "cpu_seconds_mean":statistics.mean(row[1] for row in rows)}


def profile(hands=16,samples=(32,96,256),seed=81000,strategy="equity"):
    if hands<1 or not samples or any(n<1 for n in samples):
        raise ValueError("Use positive hand and sample counts")
    if strategy not in CANDIDATES:raise ValueError("Unknown strategy")
    source=provenance()
    positions=[]
    for index in range(hands):
        game=Game.new(seed+index,dealer=index%4)
        game.scores=[index%10,(index*3)%10]
        while game.phase not in ("hand_over","game_over"):
            obs=game.observe()
            if len(obs.legal)>1:positions.append(obs)
            game.apply(heuristic_action(obs))
    results=[]
    start=perf_counter()
    for count in samples:
        bot=CANDIDATES[strategy](count,seed+100000)
        phases=defaultdict(list)
        for obs in positions:
            cpu=process_time()
            decision=bot.decide(obs)
            cpu=process_time()-cpu
            if decision.action not in obs.legal:raise AssertionError("Bot returned an illegal action")
            phases[obs.phase].append((decision.elapsed,cpu))
        rows=[row for group in phases.values() for row in group]
        results.append({"samples":count,"all":summarize(rows),
                        "by_phase":{phase:summarize(group) for phase,group in sorted(phases.items())}})
    return {"method":__doc__.strip(),"strategy":strategy,"hands":hands,"seed":seed,
            "provenance":source,
            "results":results,"elapsed_seconds":perf_counter()-start,
            "limitations":"Hardware and other machine workloads affect latency. CPU times exclude time waiting for CPU; wall times include it. These heuristic-policy positions are a reproducible workload, not a worst-case bound or strength benchmark."}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hands",type=int,default=16)
    parser.add_argument("--samples",nargs="+",type=int,default=[32,96,256])
    parser.add_argument("--seed",type=int,default=81000)
    parser.add_argument("--strategy",choices=list(CANDIDATES),default="equity")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    if args.hands<1 or any(n<1 for n in args.samples):parser.error("Use positive hand and sample counts")
    report=profile(args.hands,args.samples,args.seed,args.strategy)
    rendered=json.dumps(report,indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(rendered+"\n")
    print(rendered)


if __name__=="__main__":main()
