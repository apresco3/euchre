"""Fit a small observation/action model on disjoint synthetic actor decisions.

Data generation observes each acting seat through Game.observe(); private cards
are never passed into features. Training and calibration seed ranges are separate
from the opponent-inference pilot and match holdout. No online fitting occurs.
"""

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
from hashlib import sha256
import json
from math import log, sqrt
from pathlib import Path
from random import Random
from time import perf_counter

from agents.behavior import MODEL_VERSION, feature_rows, row_probabilities
from agents.bots import HeuristicBot, RandomBot, heuristic_action
from agents.search import SearchBot
from engine.game import Game


def generate_hand(seed, samples):
    rng=Random(seed+32001)
    game=Game.new(seed,dealer=seed%4)
    # Bid meanings change near game point and near the four-point loner threshold.
    game.scores=[rng.randrange(10),rng.randrange(10)]
    search=SearchBot(samples,seed+700001)
    heuristic=HeuristicBot()
    random=RandomBot(seed+900001)
    examples=[];counts={'search':0,'heuristic':0,'random':0}
    while game.phase not in ('hand_over','game_over'):
        observation=game.observe()
        draw=rng.random()
        style='search' if draw<.80 else 'heuristic' if draw<.95 else 'random'
        bot={'search':search,'heuristic':heuristic,'random':random}[style]
        decision=bot.decide(observation)
        if len(observation.legal)>1 and observation.phase in ('bid','play'):
            rows=feature_rows(observation)
            label=observation.legal.index(decision.action)
            preferred=observation.legal.index(heuristic_action(observation))
            examples.append({'phase':observation.phase,'rows':rows,'label':label,
                             'heuristic':preferred,'style':style})
            counts[style]+=1
        game.apply(decision.action)
    return seed,examples,counts


def generate_data(seeds,samples,workers,progress=None):
    collected=[]
    if workers==1:
        for index,seed in enumerate(seeds):
            collected.append(generate_hand(seed,samples))
            if progress:progress(index+1,len(seeds))
    else:
        with ProcessPoolExecutor(max_workers=workers) as pool:
            jobs=[pool.submit(generate_hand,seed,samples) for seed in seeds]
            for job in as_completed(jobs):
                collected.append(job.result())
                if progress:progress(len(collected),len(seeds))
    collected.sort(key=lambda x:x[0])
    examples=[example for _,rows,_ in collected for example in rows]
    counts={style:sum(c[style] for _,_,c in collected) for style in ('search','heuristic','random')}
    return examples,counts


def fit_weights(examples,epochs=50,seed=478021):
    """Sparse multinomial logistic regression trained with deterministic AdaGrad."""
    rng=Random(seed);weights={};squares={}
    for phase in ('bid','play'):
        rows=[e for e in examples if e['phase']==phase]
        phase_weights={};accumulator={}
        for _ in range(epochs):
            rng.shuffle(rows)
            for example in rows:
                probabilities=row_probabilities(example['rows'],phase_weights)
                gradient={}
                for index,(row,p) in enumerate(zip(example['rows'],probabilities)):
                    error=p-(index==example['label'])
                    for name,value in row.items():gradient[name]=gradient.get(name,0.)+error*value
                for name,value in gradient.items():
                    value+=.001*phase_weights.get(name,0.)
                    accumulator[name]=accumulator.get(name,0.)+value*value
                    phase_weights[name]=phase_weights.get(name,0.)-.18*value/sqrt(accumulator[name]+1e-8)
        weights[phase]=phase_weights;squares[phase]=accumulator
    return weights


def metrics(examples,weights,calibration=None):
    calibration=calibration or {}
    results={}
    for phase in ('bid','play'):
        selected=[e for e in examples if e['phase']==phase]
        if not selected:continue
        params=calibration.get(phase,{})
        losses=[];uniform=[];heuristic=[];correct=0;search_loss=[]
        for example in selected:
            probabilities=row_probabilities(example['rows'],weights.get(phase,{}),
                params.get('temperature',1.),params.get('contamination',0.))
            label=example['label'];n=len(probabilities)
            loss=-log(max(1e-300,probabilities[label]))
            losses.append(loss);uniform.append(log(n))
            heuristic.append(-log(.85+.15/n if example['heuristic']==label else .15/n))
            correct+=max(range(n),key=probabilities.__getitem__)==label
            if example['style']=='search':search_loss.append(loss)
        results[phase]={'examples':len(selected),'cross_entropy':sum(losses)/len(losses),
                        'uniform_cross_entropy':sum(uniform)/len(uniform),
                        'noisy_heuristic_cross_entropy':sum(heuristic)/len(heuristic),
                        'top1_accuracy':correct/len(selected),
                        'search_only_cross_entropy':sum(search_loss)/len(search_loss) if search_loss else None}
    return results


def calibrate(examples,weights):
    choices={}
    for phase in ('bid','play'):
        best=None
        for temperature in (.6,.8,1.,1.25,1.6,2.):
            for contamination in (.05,.10,.20,.35,.50):
                params={phase:{'temperature':temperature,'contamination':contamination}}
                score=metrics([e for e in examples if e['phase']==phase],weights,params).get(phase,{}).get('cross_entropy',float('inf'))
                key=(score,-contamination,temperature)
                if best is None or key<best[0]:best=(key,params[phase])
        choices[phase]=best[1]
    return choices


def source_digest():
    root=Path(__file__).resolve().parent.parent
    files=('agents/behavior.py','agents/bots.py','agents/search.py','engine/cards.py','engine/game.py','eval/train_behavior.py')
    digest=sha256()
    for name in files:digest.update(name.encode()+b'\0'+(root/name).read_bytes()+b'\0')
    return digest.hexdigest()


def train(train_deals=128,calibration_deals=32,samples=16,workers=2,epochs=50,
          train_seed=1200000,calibration_seed=1201000,progress=None):
    if min(train_deals,calibration_deals,samples,workers,epochs)<1:raise ValueError('Counts must be positive')
    train_seeds=range(train_seed,train_seed+train_deals)
    calibration_seeds=range(calibration_seed,calibration_seed+calibration_deals)
    if set(train_seeds)&set(calibration_seeds):raise ValueError('Training and calibration seeds overlap')
    started=perf_counter()
    def report(label):
        return lambda done,total:progress(label,done,total,perf_counter()-started) if progress else None
    training,train_counts=generate_data(train_seeds,samples,workers,report('train'))
    validation,validation_counts=generate_data(calibration_seeds,samples,workers,report('calibration'))
    weights=fit_weights(training,epochs)
    calibration=calibrate(validation,weights)
    meta={'training_seed_start':train_seed,'training_deals':train_deals,
          'calibration_seed_start':calibration_seed,'calibration_deals':calibration_deals,
          'search_samples':samples,'behavior_mix':{'search':.8,'heuristic':.15,'random':.05},
          'score_sampling':'Independent uniform integer scores 0..9; dealer rotates with seed%4.',
          'training_actor_examples':train_counts,'calibration_actor_examples':validation_counts,
          'epochs':epochs,'generator_sha256':source_digest(),
          'training_examples':len(training),'calibration_examples':len(validation)}
    model={'version':MODEL_VERSION,'description':'Observation-only fitted action probabilities; no hidden live hands or runtime training.',
           'weights':weights,'calibration':calibration,'training':meta}
    report={'purpose':__doc__,'training':meta,'calibration':calibration,
            'feature_count':{phase:len(values) for phase,values in weights.items()},
            'train_metrics':metrics(training,weights,calibration),
            'calibration_metrics':metrics(validation,weights,calibration),
            'elapsed_seconds':perf_counter()-started,
            'limitations':'Calibration data select temperature/contamination; metrics there are selection diagnostics, not a final generalization test or strength proof. Pooled behavior model is not personalized opponent learning. Features receive only actor Observation. No inference-pilot or match-holdout seeds are used.'}
    return model,report


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--train-deals',type=int,default=128)
    parser.add_argument('--calibration-deals',type=int,default=32)
    parser.add_argument('--samples',type=int,default=16)
    parser.add_argument('--workers',type=int,default=2)
    parser.add_argument('--epochs',type=int,default=50)
    parser.add_argument('--train-seed',type=int,default=1200000)
    parser.add_argument('--calibration-seed',type=int,default=1201000)
    parser.add_argument('--model',type=Path,default=Path('agents/opponent_model.json'))
    parser.add_argument('--report',type=Path,default=Path('eval/results/opponent-training.json'))
    args=parser.parse_args()
    def progress(label,done,total,elapsed):
        if done%16==0 or done==total:print(f'{label}: {done}/{total} hands, {elapsed:.1f}s',flush=True)
    model,report=train(args.train_deals,args.calibration_deals,args.samples,args.workers,args.epochs,
                       args.train_seed,args.calibration_seed,progress)
    args.model.parent.mkdir(parents=True,exist_ok=True);args.report.parent.mkdir(parents=True,exist_ok=True)
    args.model.write_text(json.dumps(model,indent=2,sort_keys=True)+'\n')
    model_hash=sha256(args.model.read_bytes()).hexdigest();report['model_sha256']=model_hash
    args.report.write_text(json.dumps(report,indent=2,sort_keys=True)+'\n')
    print(json.dumps({'model':str(args.model),'report':str(args.report),'metrics':report['calibration_metrics'],
                      'calibration':report['calibration'],'elapsed_seconds':report['elapsed_seconds']},indent=2),flush=True)


if __name__=='__main__':main()
