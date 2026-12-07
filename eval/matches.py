"""Full matches to ten, pairing seeds and swapping candidate/baseline teams."""

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import math
import statistics
import sys
from pathlib import Path
from time import perf_counter

from agents.search import SearchBot, DeeperSearchBot
from agents.bots import HeuristicBot,RandomBot
from agents.inference import CalibratedInferenceBot,PolicySearchBot
from agents.equity import EquitySearchBot,EquityDeeperSearchBot,UniformEquitySearchBot,EquityPolicyRolloutBot
from engine.game import Game
from eval.provenance import provenance
from agents.ohio import OHIO_AGENTS
from agents.opponent import OPPONENT_AGENTS

CANDIDATES = {
    "deeper": DeeperSearchBot, "calibrated": CalibratedInferenceBot,
    "policy": PolicySearchBot, "equity": EquitySearchBot,
    "equity-deeper": EquityDeeperSearchBot, "equity-uniform": UniformEquitySearchBot,
    "equity-policy": EquityPolicyRolloutBot, **OHIO_AGENTS, **OPPONENT_AGENTS,
}


def paired_sign_pvalue(pair_wins):
    """Exact two-sided test among non-tied seed pairs, avoiding a sparse normal approximation."""
    wins=sum(value==1 for value in pair_wins)
    losses=sum(value==0 for value in pair_wins)
    n=wins+losses
    if not n:return 1.0
    tail=sum(math.comb(n,k) for k in range(min(wins,losses)+1))/(2**n)
    return min(1.0,2*tail)


def play_pair(index, samples, seed, agent, baseline_name="search", baseline_samples=None):
    """A process-safe, independently seeded duplicate pair; no shared bot RNGs."""
    wins=[]
    latencies=[]
    hands=0
    for candidate_team in (0,1):
        game=Game.new(seed+index,dealer=index%4)
        candidate=CANDIDATES[agent](samples,seed+index*2+candidate_team)
        baseline_seed=seed+index*2+candidate_team+100000
        if baseline_name=="heuristic":baseline=HeuristicBot()
        elif baseline_name=="random":baseline=RandomBot(baseline_seed)
        elif baseline_name=="mixed":baseline=None
        else:baseline=({"search":SearchBot,"equity":EquitySearchBot}[baseline_name])(baseline_samples or samples,baseline_seed)
        mixed_bots={}
        if baseline_name=="mixed":
            # Fixed observable-policy population, not a learner with access to hands.
            # The two opposing seats receive adjacent styles and swap consistently
            # when candidate teams swap; index rotates styles across deal pairs.
            for seat in range(4):
                style=(index+seat//2)%3
                mixed_bots[seat]=(SearchBot(baseline_samples or samples,baseline_seed+seat)
                                  if style==0 else HeuristicBot() if style==1
                                  else RandomBot(baseline_seed+seat))
        while game.phase!="game_over":
            bot=candidate if game.turn%2==candidate_team else mixed_bots.get(game.turn,baseline)
            decision=bot.decide(game.observe())
            if bot is candidate and decision.samples:latencies.append(decision.elapsed)
            game.apply(decision.action)
        wins.append(int(game.scores[candidate_team]>=10))
        hands+=game.hand_number
    return {"index":index,"wins":wins,"hands":hands,"latencies":latencies}


def benchmark_matches(pairs=24, samples=32, seed=43000, progress=None, agent="deeper", workers=1, baseline="search", baseline_samples=None):
    if pairs<2 or samples<1 or workers<1 or (baseline_samples is not None and baseline_samples<1):
        raise ValueError("Use at least 2 pairs, 1 sample, and 1 worker")
    if agent not in CANDIDATES or baseline not in ("search","equity","heuristic","random","mixed"):
        raise ValueError("Unknown candidate or baseline")
    source=provenance()
    started=perf_counter()
    results=[]
    if workers==1:
        for i in range(pairs):
            results.append(play_pair(i,samples,seed,agent,baseline,baseline_samples))
            if progress:progress(len(results),pairs,perf_counter()-started)
    else:
        # Completion order affects progress only, never seeds or report ordering.
        with ProcessPoolExecutor(max_workers=workers) as pool:
            pending=[pool.submit(play_pair,i,samples,seed,agent,baseline,baseline_samples) for i in range(pairs)]
            for future in as_completed(pending):
                results.append(future.result())
                if progress:progress(len(results),pairs,perf_counter()-started)
    results.sort(key=lambda result:result["index"])
    pair_wins=[statistics.mean(result["wins"]) for result in results]
    candidate_wins=sum(sum(result["wins"]) for result in results)
    latencies=[latency for result in results for latency in result["latencies"]]
    hands=sum(result["hands"] for result in results)
    mean=statistics.mean(pair_wins)
    margin=1.96*statistics.stdev(pair_wins)/math.sqrt(pairs) if pairs>1 else None
    return {
        "method":"Full games to 10. Each seed/dealer pair is played with candidate and baseline partnerships swapped. 95% normal CI uses paired seed means.",
        "provenance":source,
        "candidate":agent,"baseline":baseline,
        "baseline_population":"Fixed rotation of SearchBot, HeuristicBot and RandomBot by pair index and opposing seat" if baseline=="mixed" else baseline,"baseline_samples":(baseline_samples or samples) if baseline in ("search","equity","mixed") else None,
        "pairs":pairs,"matches":pairs*2,"hands":hands,"samples":samples,"seed":seed,"workers":workers,
        "candidate_wins":candidate_wins,"baseline_wins":pairs*2-candidate_wins,
        "candidate_match_win_rate":mean,"paired_95_ci":[max(0,mean-margin),min(1,mean+margin)] if margin is not None else None,
        "pair_win_rates":pair_wins,"paired_sign_test_pvalue":paired_sign_pvalue(pair_wins),
        "latency_note":"Wall-clock decision times include contention from concurrent benchmark workers; profile with workers=1 for interactive latency.",
        "candidate_decision_seconds_mean":statistics.mean(latencies) if latencies else 0,
        "candidate_decision_seconds_p95":sorted(latencies)[min(len(latencies)-1,int(len(latencies)*.95))] if latencies else 0,
        "elapsed_seconds":perf_counter()-started,
        "limitations":"Performance against the named baseline only, not an optimality certificate. Exact sampled-world play still has determinization bias. The normal CI can be inaccurate with few decisive seed pairs; consult the exact paired sign test as well. A CI overlapping 0.5 or sign-test p >= 0.05 is inconclusive for improvement.",
    }


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pairs",type=int,default=24)
    parser.add_argument("--samples",type=int,default=32)
    parser.add_argument("--seed",type=int,default=43000)
    parser.add_argument("--agent",choices=list(CANDIDATES),default="deeper")
    parser.add_argument("--baseline",choices=["search","equity","heuristic","random","mixed"],default="search")
    parser.add_argument("--baseline-samples",type=int,help="Defaults to the candidate sample count")
    parser.add_argument("--workers",type=int,default=1,help="Independent worker processes; seeded outcomes are unchanged")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    if args.pairs<2 or args.samples<1 or args.workers<1 or (args.baseline_samples is not None and args.baseline_samples<1):parser.error("Use at least 2 pairs, 1 sample, and 1 worker")
    def progress(done,total,elapsed):
        if done%5==0 or done==total:print(f"{done}/{total} match pairs · {elapsed:.1f}s",file=sys.stderr,flush=True)
    result=benchmark_matches(args.pairs,args.samples,args.seed,progress,args.agent,args.workers,args.baseline,args.baseline_samples)
    rendered=json.dumps(result,indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(rendered+"\n")
    print(rendered)


if __name__=="__main__":main()
