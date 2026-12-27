"""Internal handler for the existing TEST host only. No listener or scheduler.

Mount only behind the approved private TLS ingress. Supply a test-device SDK
key and the derived binary reader key, never a Supabase credential. One Reader
and a single execution slot per process. Cross-process exclusion and revocation
are the source's responsibility, including atomic begin and reserve operations.
"""
import hashlib
import hmac
import json
import re
import threading
import time
from datetime import UTC, datetime
from uuid import UUID

from line_reply import cloud_device, run, OPAQUE, valid_reference

DEVICE = 'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2'
BASE = {'tenantId', 'jobId', 'destinationId', 'routeEpoch', 'deviceId', 'taskId', 'replyReference', 'reference'}
RECEIPT = {'nativeId', 'accountId', 'receiptId', 'roomId'}
CLAIM = BASE | {'operationId', 'expiresAt', 'originKey'}
DENIED = {'status': 'blocked', 'reason': 'origin_unavailable'}


def origin_key(receipt):
    """Comparator for a validated ledger entry. Never a source or an authorization."""
    fields = ('normal-line-origin/v1', receipt['replyReference'], receipt['accountId'],
              receipt['roomId'], receipt['nativeId'], receipt['receiptId'])
    return hashlib.sha256('\n'.join(fields).encode('utf-8')).hexdigest()


def _process(action, scope, source, api_key, reader):
    if source is None or type(scope) is not dict or scope.get('deviceId') != DEVICE:
        return DENIED
    if action == 'ready' and set(scope) == {'deviceId'}:
        # The source checks its private capabilities without reading a phone.
        return {'deviceId': DEVICE, 'available': source.available(DEVICE) is True}
    if action == 'observe' and (set(scope) != CLAIM or type(scope['originKey']) is not str
                                or not re.fullmatch('[a-f0-9]{64}', scope['originKey'])
                                or type(scope['operationId']) is not str or not OPAQUE.fullmatch(scope['operationId'])):
        return DENIED
    if not all(type(scope.get(k)) is str and OPAQUE.fullmatch(scope[k]) for k in BASE):
        return DENIED
    if not valid_reference(scope) or source.available(DEVICE) is not True:
        return DENIED
    # Resolve from a pre-existing, immutable send-time source by task alone.
    # The caller cannot supply a receipt or direct navigation to a chat.
    entry = source.lookup(scope['taskId'])
    if type(entry) is not dict:
        return DENIED
    receipt = entry.copy()
    if (any(scope[k] != receipt.get(k) for k in BASE)
            or receipt.get('direction') != 'outgoing'
            or not all(type(receipt.get(k)) is str and OPAQUE.fullmatch(receipt[k]) for k in RECEIPT)
            or receipt['nativeId'] == receipt['receiptId']
            or not re.fullmatch('[a-f0-9]{64}', receipt.get('messageSha256', ''))
            or datetime.fromisoformat(receipt['sentAt']) > datetime.now(UTC)):
        return DENIED
    if action == 'receipt' and set(scope) == BASE:
        return {k: receipt[k] for k in BASE | RECEIPT | {'direction', 'messageSha256', 'sentAt'}}
    if (action != 'observe' or not hmac.compare_digest(origin_key(receipt), scope['originKey'])
            or not 0 < (datetime.fromisoformat(scope['expiresAt'])-datetime.now(UTC)).total_seconds() <= 18):
        return DENIED
    # Restore native identifiers only from the independently resolved receipt.
    permit = {k: v for k, v in scope.items() if k != 'originKey'}
    permit.update({k: receipt[k] for k in RECEIPT})
    if source.begin(permit.copy()) is not True:
        return DENIED
    with cloud_device(api_key, DEVICE) as device:
        return run(permit, device, source, reader)


def application(*, reader_key: bytes, api_key: str, reader, source=None):
    if type(reader_key) is not bytes or len(reader_key) != 32 or not api_key:
        raise ValueError('invalid_configuration')
    slot = threading.Lock()

    def handle(env, start_response):
        headers = [('Cache-Control', 'no-store'), ('Content-Type', 'application/json')]
        try:
            size = int(env.get('CONTENT_LENGTH', '0'))
            if (env.get('REQUEST_METHOD') != 'POST' or env.get('PATH_INFO') != '/internal/line-reply'
                    or env.get('CONTENT_TYPE') != 'application/json' or env.get('QUERY_STRING')
                    or not 0 < size <= 4096):
                raise ValueError
            raw = env['wsgi.input'].read(size)
            proof = hmac.digest(reader_key, b'request\n'+raw, 'sha256').hex()
            if len(raw) != size or not hmac.compare_digest(proof, env.get('HTTP_X_LINE_PROOF', '')):
                raise ValueError
            msg = json.loads(raw)
            if (set(msg) != {'id', 'issued', 'action', 'scope'} or UUID(msg['id']).version != 4
                    or str(UUID(msg['id'])) != msg['id'] or type(msg['issued']) is not int
                    or abs(time.time()*1000-msg['issued']) > 5000 or msg['action'] not in ('ready', 'receipt', 'observe')):
                raise ValueError
        except Exception:
            start_response('403 Forbidden', headers)
            return [b'{}']
        result = DENIED
        if slot.acquire(blocking=False):
            try:
                result = _process(msg['action'], msg['scope'], source, api_key, reader)
            except Exception:
                result = DENIED
            finally:
                slot.release()
        body = json.dumps(result, separators=(',', ':')).encode()
        proof = hmac.digest(reader_key, b'response\n'+msg['id'].encode()+b'\n'+body, 'sha256')
        start_response('200 OK', headers+[('X-Line-Proof', proof.hex())])
        return [body]
    return handle
