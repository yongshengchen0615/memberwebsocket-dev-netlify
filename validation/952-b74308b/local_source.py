"""External test only. A single warmed model serves local signed requests via stdio."""
import io
import json
import os
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path.cwd()/'workers/line-reply'))
import hmac
import httpx
from processor import application
from line_reply import Reader
from test_line_reply import Synthetic, node, scope

reader = Reader(Path(os.environ['LINE_OCR_MODEL']))
seen = set()
secret = hmac.digest(b'fixture-'*5,b'bmwhojszsnxliekkhrka/952/v1','sha256')


def request(data):
    ledger = data.get('ledger')
    permit = data['permit'].copy()
    if 'operationId' in permit:
        permit.pop('originKey')
        permit.update({k:ledger[k] for k in ('accountId','roomId','nativeId','receiptId')})
    src = Synthetic(permit if 'reference' in permit else {**scope(),**permit})
    if data.get('awaiting'):
        # The authorized source cannot position the target until replies arrive.
        src.position = lambda p: False
    def nearby(ui, count):
        rows = ui['a11y_tree']['children'][1]['children']
        rows.insert(0,node('chat_ui_message_text',[20,110,300,198],'其他聊天'))
        rows.append(node('chat_ui_message_text',[20,800,450,890],'已幫你訂好'))
    src.edit = nearby
    targets=[]
    if data.get('room') and 'operationId' in permit:
        from room import install
        targets=install(src,data['room'])
    if data.get('negative') and 'operationId' in permit:
        if permit['reference'].endswith('0'):
            src.reply = '尚未預約成功'
        elif permit['reference'].endswith('1'):
            capture = src.capture
            def mismatched(p, side, obs, target):
                if side == 'original':
                    src.header = '預約識別碼：1234567890'
                return capture(p, side, obs, target)
            src.capture = mismatched
    src.lookup = lambda task: ledger if task == ledger['taskId'] else None
    src.begin = lambda p: p['operationId'] not in seen and seen.add(p['operationId']) is None
    app = application(reader_key=secret,api_key='offline',reader=reader,source=src)
    response = {}
    def start(status,headers):
        response.update(status=int(status[:3]),headers=dict(headers))
    raw = data['body'].encode()
    with patch.object(httpx.Client,'send',autospec=True,side_effect=src.send):
        output = app({'REQUEST_METHOD':'POST','PATH_INFO':'/internal/line-reply',
            'CONTENT_LENGTH':str(len(raw)),'CONTENT_TYPE':'application/json',
            'wsgi.input':io.BytesIO(raw),'HTTP_X_LINE_PROOF':data['proof']},start)
    response.update(body=output[0].decode(),taps=src.taps,targets=targets)
    return response


print('ready',flush=True)
for line in sys.stdin:
    print(json.dumps(request(json.loads(line))),flush=True)
