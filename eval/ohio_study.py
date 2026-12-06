"""Exploratory component study; promotion requires a separate fresh-seed run."""

import argparse
from concurrent.futures import ProcessPoolExecutor,as_completed
import json
from pathlib import Path

from agents.ohio import OHIO_AGENTS
from eval.matches import benchmark_matches


def run_variant(agent,pairs,samples,seed):
    return benchmark_matches(pairs=pairs,samples=samples,seed=seed,agent=agent)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--pairs',type=int,default=16)
    p.add_argument('--samples',type=int,default=16)
    p.add_argument('--seed',type=int,default=904000)
    p.add_argument('--workers',type=int,default=4)
    p.add_argument('--output',type=Path,default=Path('eval/results/ohio-component-pilot.json'))
    args=p.parse_args()
    if args.pairs<2 or args.samples<1 or args.workers<1:p.error('Use positive samples/workers and at least two pairs')
    results=[]
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        jobs={pool.submit(run_variant,a,args.pairs,args.samples,args.seed):a for a in OHIO_AGENTS}
        for future in as_completed(jobs):
            result=future.result();results.append(result)
            print(f"{result['candidate']}: {result['candidate_wins']}/{result['matches']} full matches",flush=True)
    results.sort(key=lambda r:r['candidate'])
    report={'purpose':__doc__,'results':results,
            'limitations':'Exploratory selection among correlated variants, not seven independent confirmations. Do not promote a pilot winner without a separate fixed-size, fresh-seed comparison at the UI search budget. Decisions run on public/own observations only.'}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(f'Saved {args.output}',flush=True)


if __name__=='__main__':main()
