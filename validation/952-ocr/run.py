"""Run only generated panels, write raw output before scoring against the key."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
import resource
from time import perf_counter

from reader import Reader, inspect, crop, decode
from fixtures import FONT, FONT_SHA, BOLD, BOLD_SHA, examples, render, origins
import cv2


def digest(data):
    return sha256(data).hexdigest()


def save(path,obj):
    data = (json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
    path.write_bytes(data)
    return digest(data)


def evaluate(guess, key, frames):
    # Absolute renderer coordinates are available here, never in inspect().
    by_box = {(r['side'],tuple(r['box'])): r for r in guess['trace']}
    checks = []
    for row in key['rows']:
        side = row['side']
        frame = frames[2*side]
        found = by_box.get((side,tuple(row['box'])))
        direct = decode(crop(frame,row['header']),side) if frame is not None else None
        manual = direct[0] if direct else None
        auto = found.get('reference') if found else None
        checks.append(dict(**row, annotatedRead=manual, observedRead=auto,
                           boxFound=found is not None, selected=found and found['target']))
    expected = key['expected']
    if guess['decision']=='reject':
        grade = 'correct_reject' if expected is None else 'miss'
    elif guess['reference']==expected and expected is not None and all(
            c['target']==c['selected'] and c['reference']==c['observedRead'] for c in checks):
        grade = 'correct'
    else:
        grade = 'mismatch'
    return grade, checks


def run(group, root, ocr, dump):
    cases, raw, hashes = examples(group), [], {}
    save(root/f'{group}.origins.json',{c['id']:origins(c) for c in cases})
    if dump:
        (root/'panels').mkdir(exist_ok=True)
    for case in cases:
        frames, operation, _ = render(case)
        for i,frame in enumerate(frames):
            if frame is not None:
                name = f"{case['id']}-{i}.png"
                ok, data = cv2.imencode('.png',frame,[cv2.IMWRITE_PNG_COMPRESSION,3])
                if not ok:
                    raise ValueError('encode failure')
                hashes[name] = digest(data.tobytes())
                if dump:
                    (root/'panels'/name).write_bytes(data.tobytes())
        start = perf_counter()
        guess = inspect(frames,operation,ocr)
        ms = round((perf_counter()-start)*1000,2)
        raw.append(dict(id=case['id'],ms=ms,**guess))
    raw_sha = save(root/f'{group}.raw.json',raw)
    save(root/f'{group}.images.json',hashes)
    stats = dict(correct=0, mismatch=0, miss=0, correct_reject=0)
    records, details = [], []
    for case, guess in zip(cases,raw,strict=True):
        frames, operation, key = render(case)
        grade, checks = evaluate(guess,key,frames)
        stats[grade] += 1
        reply = next((r['reply']['text'] for r in guess['trace'] if 'reply' in r), None)
        records.append(dict(reply=reply,id=guess['id'],mode=key['mode'],grade=grade,decision=guess['decision'],
                            reference=guess['reference'],expected=key['expected'],reason=guess['reason'],
                            ms=guess['ms']))
        details.append(dict(id=guess['id'],operation=operation,checks=checks))
    save(root/f'{group}.boxes.json',details)
    times = sorted(row['ms'] for row in raw)
    stats.update(images=len(hashes), p50=times[ceil(len(times)*.50)-1], p95=times[ceil(len(times)*.95)-1])
    print(group,stats,flush=True)
    return records,dict(**stats,raw_sha256=raw_sha)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('assets',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--dump',action='store_true',help='also emit all generated PNG files')
    args = parser.parse_args()
    if digest(FONT.read_bytes()) != FONT_SHA or digest(BOLD.read_bytes()) != BOLD_SHA:
        raise ValueError('font mismatch')
    args.out.mkdir(parents=True,exist_ok=False)
    start = perf_counter()
    reader = Reader(args.assets)
    init_ms = round((perf_counter()-start)*1000,2)
    stats, results = {}, []
    all_origins = {}
    for group in ('dev','stress','mixed','blind','variant'):
        records, stats[group] = run(group,args.out,reader,args.dump)
        results.extend(records)
        all_origins.update(json.loads((args.out/f'{group}.origins.json').read_text()))
    save(args.out/'origins.json',all_origins)
    save(args.out/'results.json',dict(cases=results,stats=stats,init_ms=init_ms,
                                      peak_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss))
    if any(s['mismatch'] for s in stats.values()):
        raise SystemExit('false match')
    if any(stats[group]['miss'] for group in ('dev','stress','mixed','blind')):
        raise SystemExit('one or more in-template misses')
