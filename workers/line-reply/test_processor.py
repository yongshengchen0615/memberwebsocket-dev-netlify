"""Pipe used only by the cross-language contract test. Synthetic device and ledger."""
import io
import os
import sys
import json
import hmac
import unittest
from datetime import datetime, UTC
from pathlib import Path
from unittest.mock import patch, Mock

import httpx
from processor import application, _process, BASE, RECEIPT, DEVICE, DENIED
from line_reply import Reader
from test_line_reply import Synthetic, scope, reference_uuid


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.permit = dict(scope(), deviceId=DEVICE)
        self.base = {k: self.permit[k] for k in BASE}
        self.ledger = {k: self.permit[k] for k in BASE | RECEIPT}
        self.ledger.update(direction='outgoing', sentAt=datetime.now(UTC).isoformat(), messageSha256='a'*64)
        self.source = Synthetic(self.permit)
        self.source.lookup = Mock(return_value=self.ledger)
        self.source.begin = Mock(return_value=True)

    def test_unavailable_source_and_masking(self):
        self.assertEqual(_process('ready', {'deviceId': DEVICE}, None, 'offline', None), DENIED)
        self.source.masked = False
        self.assertEqual(_process('ready', {'deviceId': DEVICE}, self.source, 'offline', None),
                         {'deviceId': DEVICE, 'available': False})
        for action, query in (('observe', self.permit), ('receipt', self.base)):
            self.assertEqual(_process(action, query, self.source, 'offline', None), DENIED)
        self.source.lookup.assert_not_called()
        self.source.begin.assert_not_called()

    def test_same_prefix_different_ledger_uuid(self):
        self.assertEqual(_process('receipt', self.base, self.source, 'offline', None), self.ledger)
        self.source.lookup.assert_called_once_with(self.permit['taskId'])
        del self.ledger['replyReference']
        for issue in ('missing', 'other_event'):
            if issue == 'other_event':
                self.ledger['replyReference'] = reference_uuid(self.permit['reference'])
            for action, query in (('receipt', self.base), ('observe', self.permit)):
                with self.subTest(issue=issue, action=action):
                    self.assertEqual(_process(action, query, self.source, 'offline', None), DENIED)
        self.source.begin.assert_not_called()

    def test_operation_reserved_once_at_source(self):
        self.source.begin.side_effect = [True, False]
        with patch('processor.cloud_device') as device, patch('processor.run', return_value=DENIED) as run:
            for _ in range(2):
                _process('observe', self.permit, self.source, 'offline', None)
            self.assertEqual(self.source.begin.call_count, 2)
            device.assert_called_once_with('offline', DEVICE)
            run.assert_called_once()


def main():
    payload = json.load(sys.stdin)
    args = payload['input']
    ledger = payload['ledger']
    source = Synthetic(payload['permit'])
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
