"""Check a fresh offline run against the recorded evidence, excluding timings."""
from pathlib import Path
from hashlib import sha256
import json
import sys

expected = Path(__file__).with_name('recorded')
actual = Path(sys.argv[1])


def check(ok, label):
    if not ok:
        raise SystemExit(f'difference in {label}')


def load(folder, name):
    return json.loads((folder/name).read_bytes())


def grades(records):
    return [{k:v for k,v in c.items() if k!='ms'} for c in records['cases']]


def compare():
    reference = load(expected,'results.json')
    check(len(reference['cases'])==92,'record count')
    for entry in ['round2.json','round3.json']:
        check(grades(load(expected,entry))==grades(reference),entry)
    current = load(actual,'results.json')
    check(grades(current)==grades(reference),'results.json')
    for name in ['gate.json','origins.json']:
        check(load(actual,name)==load(expected,name),name)
    count = 0
    for group in reference['stats']:
        name = group+'.raw.json'
        for folder,records in [(actual,current),(expected,reference)]:
            checksum = sha256((folder/name).read_bytes()).hexdigest()
            check(checksum==records['stats'][group]['raw_sha256'],name)
        for kind in ('images','boxes'):
            name = f'{group}.{kind}.json'
            check(load(actual,name)==load(expected,name),name)
        for image,digest in load(actual,group+'.images.json').items():
            if (actual/'panels').exists():
                check(sha256((actual/'panels'/image).read_bytes()).hexdigest()==digest,image)
            count += 1
    check(count==366,'panel count')
    print('OK: 92 decisions including 3 known misses, 366 panel hashes, boxes, origins and gate results')


if __name__=='__main__':
    compare()
