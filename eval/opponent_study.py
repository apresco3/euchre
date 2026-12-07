"""Exploratory opponent-model comparisons; a pilot can never promote a default."""

import argparse
import json
from pathlib import Path
from time import perf_counter

from eval.matches import CANDIDATES, benchmark_matches
from eval.provenance import provenance

DEFAULT_AGENTS=("opponent", "opponent-bids", "opponent-heuristic", "opponent-soft")


def passes_match_gate(report):
    """Only the statistical match gate, not correctness/calibration/latency approval.

    This deliberately does not consider exploratory reports or tune a threshold
    after seeing results. The recorded holdout is 64 pairs at Standard depth.
    """
    interval=report.get("paired_95_ci") or [0,1]
    return (report.get("pairs")==64 and report.get("samples")==96
            and report.get("baseline")=="search" and report.get("baseline_samples")==96
            and report.get("seed")==1220000
            and interval[0]>.5 and report.get("paired_sign_test_pvalue",1)<.05)


def run_study(agents=DEFAULT_AGENTS,pairs=8,samples=16,seed=1210000,workers=1,
              baseline="search",baseline_samples=None,progress=None):
    agents=tuple(agents)
    if not agents or len(set(agents))!=len(agents) or any(a not in CANDIDATES for a in agents):
        raise ValueError("Use distinct registered candidate names")
    if len(agents)>4:
        raise ValueError("The plan permits at most four exploratory configurations")
    if not (1210000<=seed and seed+pairs<=1210100):
        raise ValueError("Pilot seeds must stay within 1210000–1210099")
    started=perf_counter()
    results=[]
    for agent in agents:
        result=benchmark_matches(pairs=pairs,samples=samples,seed=seed,agent=agent,
                                 workers=workers,baseline=baseline,baseline_samples=baseline_samples)
        results.append(result)
        if progress:progress(result)
    return {
        "purpose":__doc__,"exploratory":True,"provenance":provenance(),
        "selection_only":True,"default_changed":False,
        "ranking":sorted(agents,key=lambda a:(-next(r["candidate_match_win_rate"] for r in results if r["candidate"]==a),a)),
        "results":results,"elapsed_seconds":perf_counter()-started,
        "promotion_rule":"Select and freeze one candidate before the separate fixed 64-pair, 96-sample holdout at seed 1220000. A pilot does not establish improvement. Main paired interval must be above 50% and exact paired sign-test p < .05, followed by correctness, belief-quality, robustness and latency checks.",
        "limitations":"Candidates share pilot deal seeds, so exploratory results are correlated. Selecting the maximum introduces selection bias. No pilot p-value or rank authorizes promotion. Mixed population is a fixed synthetic robustness check, not a claim about human players.",
    }


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--agents',nargs='+',default=list(DEFAULT_AGENTS),choices=list(CANDIDATES))
    parser.add_argument('--pairs',type=int,default=8)
    parser.add_argument('--samples',type=int,default=16)
    parser.add_argument('--seed',type=int,default=1210000)
    parser.add_argument('--workers',type=int,default=1)
    parser.add_argument('--baseline',choices=['search','equity','heuristic','random','mixed'],default='search')
    parser.add_argument('--baseline-samples',type=int)
    parser.add_argument('--output',type=Path,default=Path('eval/results/opponent-pilot.json'))
    args=parser.parse_args()
    def progress(r):
        print(f"{r['candidate']}: {r['candidate_wins']}/{r['matches']} matches; paired CI {r['paired_95_ci']}; sign p={r['paired_sign_test_pvalue']:.4g}",flush=True)
    try:
        result=run_study(args.agents,args.pairs,args.samples,args.seed,args.workers,
                         args.baseline,args.baseline_samples,progress)
    except ValueError as exc:
        parser.error(str(exc))
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2)+'\n')
    print(f'Saved {args.output}',flush=True)


if __name__=='__main__':main()
