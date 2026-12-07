"""Anonymous production lifecycle checks; never a playing-strength benchmark."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from time import perf_counter
from urllib.request import Request,urlopen


def play(url,mode,seed):
    requests=0;slowest=0.;restores=0
    def post(route,data):
        nonlocal requests,slowest
        started=perf_counter()
        request=Request(url+'/api/'+route,json.dumps(data).encode(),{'Content-Type':'application/json'})
        with urlopen(request,timeout=60) as response:
            assert response.status==200
            result=json.load(response)
        requests+=1;slowest=max(slowest,perf_counter()-started)
        return result
    result=post('new',{'mode':mode,'strength':'standard','strategy':'opponent','seed':seed})
    sid,state=result['session'],result['state']
    inference_explanations=0
    for step in range(1500):
        assert state['strategy']=='opponent'
        assert sum(state['seat_tricks'])==sum(state['tricks'])
        if mode=='play':
            assert all(c is None for p in (1,2,3) for c in state['hands'][p])
            if state['decision']:assert not state['decision']['estimates']
        if state.get('decision') and 'Opponent model uses' in state['decision']['text']:
            assert 'public bids' in state['decision']['text']
            inference_explanations+=1
        data={'session':sid,'checkpoint':state['checkpoint'],'revision':state['revision']}
        if step%25==0:
            restored=post('state',data);restores+=1
            assert {k:v for k,v in restored.items() if k!='checkpoint'}=={k:v for k,v in state.items() if k!='checkpoint'}
        if state['phase']=='game_over':break
        human=mode=='play' and (state['human_turn'] or state['phase']=='hand_over')
        if human:data['action']=state['actions'][0]['key']
        state=post('action' if human else 'step',data)
    else:raise AssertionError('Public game did not finish')
    assert max(state['scores'])>=10 and inference_explanations
    return {'mode':mode,'decisions':step,'hands':state['hand_number'],'scores':state['scores'],
        'requests':requests,'restore_checks':restores,'inference_explanations':inference_explanations,
        'slowest_request_seconds':slowest,'privacy_checked':mode=='play'}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url',default='https://euchre-room.vercel.app')
    parser.add_argument('--output',type=Path,default=Path('eval/results/opponent-public-smoke.json'))
    args=parser.parse_args();started=perf_counter()
    with urlopen(args.url,timeout=30) as response:assert response.status==200
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures=[pool.submit(play,args.url,mode,1240000+i) for i,mode in enumerate(('play','watch'))]
        results=[future.result() for future in futures]
    report={'purpose':__doc__,'url':args.url,'elapsed_seconds':perf_counter()-started,'matches':results,
        'limitations':'Lifecycle, privacy and recovery checks only. Human moves select the first legal action; results do not measure strength. No checkpoint tokens or hidden hands are saved in this report.'}
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2),flush=True)


if __name__=='__main__':main()
