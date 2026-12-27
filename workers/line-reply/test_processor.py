"""Pipe used only by the cross-language contract test. Synthetic device and ledger."""
import io
import os
import sys
import json
import hmac
import hashlib
import unittest
from datetime import datetime, UTC
from pathlib import Path
from unittest.mock import patch, Mock

import httpx
from processor import application, _process, BASE, RECEIPT, DEVICE, DENIED, origin_key
from line_reply import Reader
from test_line_reply import Synthetic, scope, reference_uuid


class LedgerTest(unittest.TestCase):
    def setUp(self):
        self.permit = dict(scope(), deviceId=DEVICE)
        self.base = {k: self.permit[k] for k in BASE}
        self.ledger = {k: self.permit[k] for k in BASE | RECEIPT}
        self.ledger.update(direction='outgoing', sentAt=datetime.now(UTC).isoformat(), messageSha256='a'*64)
        self.binding = ('normal-line-origin/v1\n{replyReference}\n{accountId}\n{roomId}\n{nativeId}\n{receiptId}'
                        .format(**self.ledger)).encode('utf-8')
        self.claim = {**self.base, 'operationId': self.permit['operationId'], 'expiresAt': self.permit['expiresAt'],
                      'originKey': hashlib.sha256(self.binding).hexdigest()}
        self.source = Synthetic(self.permit)
        self.source.lookup = Mock(return_value=self.ledger)
        self.source.begin = Mock(return_value=True)

    def test_unavailable_source_and_masking(self):
        self.assertEqual(_process('ready', {'deviceId': DEVICE}, None, 'offline', None), DENIED)
        self.source.masked = False
        self.assertEqual(_process('ready', {'deviceId': DEVICE}, self.source, 'offline', None),
                         {'deviceId': DEVICE, 'available': False})
        for action, query in (('observe', self.claim), ('receipt', self.base)):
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
            for action, query in (('receipt', self.base), ('observe', self.claim)):
                with self.subTest(issue=issue, action=action):
                    self.assertEqual(_process(action, query, self.source, 'offline', None), DENIED)
        self.source.begin.assert_not_called()

    def test_operation_reserved_once_at_source(self):
        self.source.begin.side_effect = [True, False]
        with patch('processor.cloud_device') as device, patch('processor.run', return_value=DENIED) as run:
            for _ in range(2):
                _process('observe', self.claim, self.source, 'offline', None)
            self.assertEqual(self.source.begin.call_count, 2)
            self.source.begin.assert_called_with(self.permit)
            device.assert_called_once_with('offline', DEVICE)
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0], self.permit)

    def test_observe_rejects_plaintext_even_with_valid_key(self):
        with patch('processor.cloud_device') as device:
            for body in [self.permit] + [dict(self.claim, **{k: self.permit[k]}) for k in RECEIPT]:
                self.assertEqual(_process('observe', body, self.source, 'offline', None), DENIED)
            self.source.lookup.assert_not_called()
            self.source.begin.assert_not_called()
            device.assert_not_called()

    def test_origin_comparator_requires_independent_matching_receipt(self):
        with patch('processor.cloud_device') as device:
            self.source.lookup.return_value = None
            self.assertEqual(_process('observe', self.claim, self.source, 'offline', None), DENIED)
            for k in RECEIPT:
                with self.subTest(field=k):
                    self.source.lookup.return_value = {**self.ledger, k: 'different'}
                    self.assertEqual(_process('observe', self.claim, self.source, 'offline', None), DENIED)
            self.source.begin.assert_not_called()
            device.assert_not_called()

    def test_invalid_origin_key_no_device(self):
        with patch('processor.cloud_device') as device:
            for key in (None, 'A'*64, 'a'*63, 'a'*65, '0'*64,
                        hashlib.sha256(self.binding+b'\n').hexdigest(),
                        hashlib.sha256(self.binding.replace(b'\n', b'\r\n')).hexdigest()):
                claim = dict(self.claim, originKey=key)
                self.assertEqual(_process('observe', claim, self.source, 'offline', None), DENIED)
            self.source.begin.assert_not_called()
            device.assert_not_called()

    def test_origin_key_wire_format(self):
        fixed = dict(replyReference='abc12345-67fa-4111-8222-012345678901', accountId='account-X',
                     roomId='room-Q', nativeId='outgoing-R', receiptId='receipt-Y')
        self.assertEqual(origin_key(fixed), 'd7e0b430a7d78a2770a20153f0088b5b492ac73132ff08e5fbb538dc642220e7')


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
