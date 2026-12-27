"""Offline, fixed-commit #952 CPU/RSS benchmark. See --help. No network or device."""
import time
ENTER = time.perf_counter_ns()
import argparse
from datetime import datetime, UTC
from pathlib import Path
import hashlib
import hmac
import io
import json
import math
import os
import platform
import resource
import subprocess
import sys
import tempfile
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
FILES = ['processor.py','line_reply.py','line_vision.py','test_line_reply.py','requirements.lock']
MS = 1e6

def clock():
    return time.perf_counter_ns(), time.process_time_ns()


def elapsed(t):
    end = clock()
    return {k: round((b-a)/MS, 3) for k,a,b in zip(('wall','cpu'),t,end)}


def rss():
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024, 3)


def quantiles(values):
    ordered=sorted(values)
    return {k:round(ordered[math.ceil(len(ordered)*p)-1],3) for k,p in
            [('min',1/len(ordered)),('p50',.50),('p95',.95),('max',1)]} if ordered else None


def child(args):
    sys.path.insert(0,args.child)
    t=clock()
    from unittest.mock import patch
    from importlib.metadata import version
    import httpx
    import cv2
    import numpy as np
    from processor import application, BASE, RECEIPT, DEVICE, origin_key
    from line_reply import Reader
    from line_vision import FILES as MODEL
    from test_line_reply import Synthetic, scope
    imports=elapsed(t)
    t=clock()
    reader=Reader(Path(args.model))
    model=elapsed(t)
    cold_ready=(time.perf_counter_ns()-args.started)/MS
    data={'count':args.n, 'round':args.repeat,'cold_to_ready_wall':round(cold_ready,3),
          'ready_process_cpu': round(time.process_time_ns()/MS,3), 'imports':imports,'load_model':model,
          'interpreter_start_wall': round((ENTER-args.started)/MS,3),'ready_rss_MiB':rss(),
          'versions':{k:version(k) for k in ('numpy','opencv-python-headless','mobilerun-core','mobilerun-sdk')},
          'cv_threads':cv2.getNumThreads(),
          'model_bytes':{name:(Path(args.model)/name).stat().st_size for name in MODEL},
          'assets':MODEL}
    lines=[]
    captured=[]
    render=[]
    key=b'test-only-metrics-key'.ljust(32,b'x')
    original_read=reader.read
    def timed_read(rgb):
        t=clock()
        value=original_read(rgb)
        lines.append(elapsed(t))
        return value
    reader.read=timed_read

    # The sensor and ledger are synthetic. Charge ImageMagick separately and
    # exclude only time inside the fixture producer from worker net times.
    def fixture(permit):
        synthetic=Synthetic(permit)
        receipt={k:permit[k] for k in BASE|RECEIPT}
        receipt.update(direction='outgoing',sentAt=datetime.now(UTC).isoformat(),messageSha256='5'*64)
        synthetic.lookup=lambda task: receipt if task==receipt['taskId'] else None
        synthetic.begin=lambda p:p==permit
        original=synthetic.capture
        def capture(*params):
            start=clock()
            frame=original(*params)
            render.append(elapsed(start))
            if len(captured)<3:
                captured.extend([frame.rgb[:75].copy()])
                if frame.side=='quote':
                    captured.append(frame.rgb[75:].copy())
            return frame
        synthetic.capture=capture
        return synthetic

    items=[]
    shared=scope()
    for j in range(args.n):
        permit=scope('abc1234567' if j==0 else f'123456789{j}')
        for k in ('tenantId','accountId','roomId','destinationId','routeEpoch'):
            permit[k]=shared[k]
        permit.update(deviceId=DEVICE)
        fixture_obj=fixture(permit)
        app=application(reader_key=key, api_key='offline',reader=reader,source=fixture_obj)
        uid=str(uuid4())
        claim={k:permit[k] for k in BASE|{'operationId','expiresAt'}}
        claim['originKey']=origin_key(permit)
        raw=json.dumps({'id':uid,'action':'observe','scope':claim,
                        'issued':int(time.time()*1000)},separators=(',',':')).encode()
        env={'REQUEST_METHOD':'POST','PATH_INFO':'/internal/line-reply',
             'CONTENT_LENGTH':str(len(raw)),'CONTENT_TYPE':'application/json',
             'wsgi.input':io.BytesIO(raw),'HTTP_X_LINE_PROOF':hmac.digest(key,b'request\n'+raw,'sha256').hex()}
        response={}
        def accept(status,headers):
            response.update(status=status,headers=dict(headers))
        lines.clear()
        render.clear()
        with patch.object(httpx.Client,'send',autospec=True,side_effect=fixture_obj.send):
            start=clock()
            payload=app(env,accept)[0]
            total=elapsed(start)
        assert response['status'].startswith('200 ')
        assert hmac.compare_digest(response['headers']['X-Line-Proof'],
               hmac.digest(key,b'response\n'+uid.encode()+b'\n'+payload,'sha256').hex())
        out=json.loads(payload)
        observed=out['status']=='observed'
        if observed:
            assert out['replyText']==fixture_obj.reply and out['reference']==permit['reference']
            assert out['replyReference']==permit['replyReference']
            assert 'originKey' not in out and all(out[k]==permit[k] for k in RECEIPT)
            assert all(out[k]==proof for k,proof in fixture_obj.proofs.items()) and len(fixture_obj.proofs)==2
            assert out['operationId']==permit['operationId'] and out['replyId']==fixture_obj.reply_id
            assert fixture_obj.taps==1 and fixture_obj.reads==4 and len(lines)==3
        assert all(not x.rgb.any() for x in fixture_obj.frames)
        portion=lambda chunks:{k:round(sum(x[k] for x in chunks),3) for k in ('wall','cpu')}
        setup=portion(render)
        net={k:round(total[k]-setup[k],3) for k in ('wall','cpu')}
        items.append({'index':j+1,'result':out.get('reason',out['status']),'requests':fixture_obj.calls,
                      'tap':fixture_obj.taps,'ui':fixture_obj.reads,'response_bytes':len(payload),
                      'lines':lines.copy(),'inference':portion(lines),'fixture':setup,
                      'integration':net,'inclusive':total,'peak_rss_MiB':rss()})
        del payload, out, app, fixture_obj
    data['items']=items
    data['totals']={k:{u:round(sum(row[k][u] for row in items),3) for u in ('wall','cpu')}
                    for k in ('integration','inference','fixture','inclusive')}
    data['integration_peak_rss_MiB']=rss()
    data['observed']=sum(row['result']=='observed' for row in items)
    data['first_forward']=items[0]['lines'][0] if items[0]['lines'] else None
    # Repeat one three-line item after startup. No SDK calls or fixture producer.
    start=clock()
    texts=[original_read(img) for img in captured]
    data['warm_inference']=elapsed(start)
    assert texts==['預約識別碼：abc1234567','已幫你訂好','預約識別碼：abc1234567']
    data['peak_rss_MiB']=rss()
    print(json.dumps(data))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo',default=str(ROOT))
    parser.add_argument('--revision',required=True)
    parser.add_argument('--model',default=os.environ.get('LINE_OCR_MODEL','weights'))
    parser.add_argument('--output',default='measure952.json')
    parser.add_argument('--child',help=argparse.SUPPRESS)
    for k in ('started','n','repeat'):
        parser.add_argument('--'+k,type=int,help=argparse.SUPPRESS)
    args=parser.parse_args()
    if args.child:
        child(args)
        return
    if not (len(args.revision)==40 and all(c in 'abcdef0123456789' for c in args.revision)):
        raise ValueError('use an exact commit')
    started=datetime.now(UTC)
    report={'revision':args.revision,'utc':started.isoformat(),'python':platform.python_version(),
            'machine':platform.machine(),'cpu_model':next(l.split(':',1)[1].strip() for l in
            Path('/proc/cpuinfo').read_text().splitlines() if l.startswith('model name')),
            'cpu_quota':Path('/sys/fs/cgroup/cpu.max').read_text().strip(),
            'units':'wall/cpu in ms, RSS in MiB. CPU and RSS exclude ImageMagick children.',
            'method':'12 fresh serial processes, OS page cache retained. Nearest-rank quantiles. Integration spans one signed WSGI operation to signed result with SDK HTTP transport mocked; fixture capture generation subtracted. No network or real DATA. Each item is one isolated claim in the same simulated room. No true phone navigation, DB, Edge or notification.',
            'script_sha':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'files':{},'runs':[]}
    with tempfile.TemporaryDirectory(dir=Path(args.output).resolve().parent) as temp:
        for f in FILES:
            b=subprocess.check_output(['git','-C',args.repo,'show',args.revision+':workers/line-reply/'+f])
            report['files'][f]=hashlib.sha256(b).hexdigest()
            (Path(temp)/f).write_bytes(b)
        for i in range(3):
            for n in (1,3,5,10):
                env=dict(os.environ,OPENBLAS_NUM_THREADS='1',OMP_NUM_THREADS='1',PYTHONDONTWRITEBYTECODE='1')
                cmd=[sys.executable,'-B',str(Path(__file__).resolve()),'--revision',args.revision,'--child',temp,'--n',str(n),
                     '--repeat',str(i+1),'--model',str(Path(args.model).resolve()),'--started']
                row=json.loads(subprocess.check_output(cmd+[str(time.perf_counter_ns())],env=env))
                report['runs'].append(row)
                print('round',i+1,'items',n,'observed',row['observed'],'net',row['totals']['integration'],
                      'RSS',row['peak_rss_MiB'],flush=True)
    rows=report['runs']
    entries=[e for r in rows for e in r['items']]
    s=report['summary']={'n':len(entries),'observed':sum(r['observed'] for r in rows),
        'calls':sum(e['requests'] for e in entries),'lines':sum(len(e['lines']) for e in entries)}
    for key in ('cold_to_ready_wall','ready_process_cpu','integration_peak_rss_MiB','peak_rss_MiB'):
        s[key]=quantiles([r[key] for r in rows])
    for key in ('load_model','imports','first_forward','warm_inference'):
        s[key]={u:quantiles([r[key][u] for r in rows if r[key]]) for u in ('wall','cpu')}
    for key in ('inference','integration','fixture','inclusive'):
        s[key]={u:quantiles([r[key][u] for r in entries]) for u in ('wall','cpu')}
    s['line']={u:quantiles([l[u] for r in entries for l in r['lines']]) for u in ('wall','cpu')}
    s['batches']={}
    for n in (1,3,5,10):
        group=[r for r in rows if r['count']==n]
        tab={k:{u:[r['totals'][k][u] for r in group] for u in ('wall','cpu')} for k in ('inference','integration')}
        tab['rss']=[r['integration_peak_rss_MiB'] for r in group]
        s['batches'][str(n)]=tab
    report['finished']=datetime.now(UTC).isoformat()
    Path(args.output).write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(s,indent=2))
if __name__=='__main__':
    main()
