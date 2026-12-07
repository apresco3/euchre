"""Run the recorded opponent-model study once, without tuning on the holdout.

See docs/opponent-modeling-plan.md and eval/results/opponent-pilot-plan.json.
This writes evidence; it never edits the UI default or promotes a strategy.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from time import perf_counter

from eval.matches import benchmark_matches
from eval.provenance import provenance
from eval.latency import profile
from agents.opponent import OPPONENT_AGENTS

ROOT=Path(__file__).resolve().parent.parent
RESULTS=ROOT/'eval/results'


def save(name,value):
    (RESULTS/name).write_text(json.dumps(value,indent=2)+'\n')


def ranked(results):
    return sorted(results,key=lambda r:(-r['candidate_wins'],r['candidate_decision_seconds_mean'],r['candidate']))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workers',type=int,default=4)
    args=parser.parse_args()
    if args.workers<1:parser.error('Use positive workers')
    plan=json.loads((RESULTS/'opponent-pilot-plan.json').read_text())
    baseline=json.loads((RESULTS/'opponent-baseline.json').read_text())
    training=json.loads((RESULTS/'opponent-training.json').read_text())
    if training['training']['training_deals']!=1000 or training['training']['calibration_deals']!=100:
        raise ValueError('Wait for the final 1000/100-hand model before starting')
    for name,digest in baseline['files'].items():
        if sha256((ROOT/name).read_bytes()).hexdigest()!=digest:
            raise ValueError('Frozen baseline source changed: '+name)
    source=provenance()
    def unchanged():
        if provenance()!=source:raise ValueError('Bot/rules/model source changed during validation')
    started=perf_counter()
    def run(agent,config,label,baseline_name='search'):
        unchanged()
        print(f'START {label}: {agent}, {config["pairs"]} pairs, {config["samples"]} samples',flush=True)
        def progress(done,total,elapsed):
            if done%4==0 or done==total:print(f'{label}/{agent}: {done}/{total} pairs, {elapsed:.1f}s',flush=True)
        report=benchmark_matches(pairs=config['pairs'],samples=config['samples'],seed=config['seed'],agent=agent,
            baseline=baseline_name,baseline_samples=config.get('baseline_samples',config['samples']),
            workers=args.workers,progress=progress)
        unchanged()
        print(f'RESULT {label}/{agent}: {report["candidate_wins"]}/{report["matches"]}, CI={report["paired_95_ci"]}, p={report["paired_sign_test_pvalue"]:.5f}',flush=True)
        return report
    def pilot(agents,key,name):
        config=dict(plan[key]);config['pairs']=config.pop('pairs_per_candidate')
        report={'purpose':'Exploratory selection only; no default promotion','complete':False,'provenance':source,'results':[]}
        for agent in agents:
            report['results'].append(run(agent,config,key))
            save(name,report)
        report['complete']=True
        report['ranking']=[r['candidate'] for r in ranked(report['results'])]
        save(name,report)
        return report
    first=pilot(plan['candidates'],'stage_one','opponent-pilot-quick.json')
    second=pilot(first['ranking'][:2],'stage_two','opponent-pilot-standard.json')
    selected=second['ranking'][0]
    cls=OPPONENT_AGENTS[selected]
    frozen={'purpose':'Frozen before any match holdout outcomes were observed','candidate':selected,
        'provenance':source,'model_sha256':sha256((ROOT/'agents/opponent_model.json').read_bytes()).hexdigest(),
        'configuration':{k:getattr(cls,k) for k in ('include_play','learned','proposal_factor','temperature','prior_mix','ess_floor')},
        'holdout':plan['holdout'],'promotion':plan['promotion'],'pilot_selection':plan['selection']}
    save('opponent-holdout-plan.json',frozen)
    print(f'FROZEN {selected} for the pre-recorded holdout',flush=True)
    save('opponent-holdout.json',run(selected,plan['holdout'],'HOLDOUT'))
    robustness={'purpose':'Secondary diagnostics, never replacement holdouts','candidate':selected,'results':[]}
    for offset,name in enumerate(('heuristic','mixed')):
        config={'pairs':16,'samples':32,'baseline_samples':32,'seed':1230000+offset*1000}
        robustness['results'].append(run(selected,config,'robustness',name))
        save('opponent-robustness.json',robustness)
    unchanged()
    print('START single-process latency profile',flush=True)
    save('opponent-latency.json',profile(hands=16,samples=(32,96,256),seed=1201180,strategy=selected))
    unchanged()
    print(f'COMPLETE validation, {perf_counter()-started:.1f}s; candidate={selected}; no default changed',flush=True)


if __name__=='__main__':main()
