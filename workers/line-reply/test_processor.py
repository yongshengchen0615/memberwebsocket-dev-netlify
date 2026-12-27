"""Pipe used only by the cross-language contract test. Synthetic device and ledger."""
import io
import os
import sys
import json
import hmac
from datetime import datetime, UTC
from pathlib import Path
from unittest.mock import patch

import httpx
from processor import application
from line_reply import Reader
from test_line_reply import Synthetic


def main():
    payload = json.load(sys.stdin)
    args = payload['input']
    ledger = payload['ledger']
    source = Synthetic(payload['permit'])
    source.available = lambda device: device == ledger['deviceId']
    source.lookup = lambda task: ledger if task == ledger['taskId'] else None
    source.begin = lambda permit: permit == source.scope
    reader = Reader(Path(os.environ['LINE_OCR_MODEL']))
    app = application(reader_key=hmac.digest(b'fixture-'*5, b'bmwhojszsnxliekkhrka/952/v1', 'sha256'),
                      api_key='offline', reader=reader, source=source)
    response = {}

    def start(status, headers):
        response.update(status=int(status[:3]), headers=dict(headers))

    raw = args['body'].encode()
    with patch.object(httpx.Client, 'send', autospec=True, side_effect=source.send):
        data = app({'REQUEST_METHOD': 'POST', 'PATH_INFO': '/internal/line-reply',
                    'CONTENT_LENGTH': str(len(raw)), 'CONTENT_TYPE': 'application/json',
                    'wsgi.input': io.BytesIO(raw), 'HTTP_X_LINE_PROOF': args['proof']}, start)
    response.update(body=data[0].decode(), taps=source.taps)
    print(json.dumps(response))


if __name__ == '__main__':
    main()
