"""Compare public release metadata to the selected, locally installed wheels."""
from importlib.metadata import version
from urllib.request import urlopen
from pathlib import Path
from datetime import datetime, timezone
import json
import re
import hashlib
import os
import subprocess

print(datetime.now(timezone.utc).isoformat(),subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip())
root = Path("workers/line-reply")
for line in (root/"requirements.lock").read_text().splitlines():
    project, pin, checksum = re.fullmatch(r'([\w.-]+)==([\w.]+) --hash=sha256:([a-f0-9]{64})',line).groups()
    assert version(project) == pin
    url = f'https://pypi.org/pypi/{project}/{pin}/json'
    with urlopen(url,timeout=10) as r:
        release = json.load(r)
    selected, = [w for w in release['urls'] if w['digests']['sha256']==checksum and w['filename'].endswith('.whl')]
    assert not selected['yanked']
    print(url,selected['filename'],'pinned hash OK, not yanked',flush=True)
for name in ('config.json','inference.onnx'):
    file = Path(os.environ['LINE_OCR_MODEL'])/name
    value = hashlib.sha256(file.read_bytes()).hexdigest()
    assert value in (root/'line_vision.py').read_text()
    print(name,file.stat().st_size,value)
