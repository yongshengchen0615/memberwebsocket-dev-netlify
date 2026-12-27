"""Optional setup. Download three immutable model files. No image input."""
from hashlib import sha256
from pathlib import Path
import sys
from urllib.request import urlopen

from reader import FILES, MODEL

root = Path(sys.argv[1])
root.mkdir(exist_ok=True,parents=True)
for name,expected in FILES.items():
    path = root / name
    if path.exists():
        data = path.read_bytes()
    else:
        url = f'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec/resolve/{MODEL}/{name}'
        with urlopen(url,timeout=90) as response:
            data = response.read(17_000_000)
    if sha256(data).hexdigest() != expected:
        raise ValueError('wrong model digest: '+name)
    if not path.exists():
        with path.open('xb') as f:
            f.write(data)
    print(name,expected)
