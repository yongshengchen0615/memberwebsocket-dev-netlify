"""Check the archived Python, SQL and Edge observation contract without reading any real data."""
import ast, json, re
from pathlib import Path
src = Path('workers/line-reply')
supabase = Path('MemberWebsocket-dev/supabase')
sql = next((supabase / 'migrations').glob('*mobilerun_recognition_worker.sql')).read_text()
edge = (supabase / 'functions/mobilerun-booking-relay/recognition.mjs').read_text()
py = {node.targets[0].id: node.value for path in ['processor.py','line_reply.py']
      for node in ast.parse((src/path).read_text()).body if isinstance(node, ast.Assign)}
fields = re.findall(r"identity_fields:=(?:identity_fields\|\|)?jsonb_build_object\((.*?)\);", sql, re.S)
assert len(fields) == 2
identity, extras = [set(re.findall(r"'([A-Za-z]+)',", field)) for field in fields]
assert identity == ast.literal_eval(py['BASE']) and len(identity)==8
assert extras == {'operationId', 'originKey'} and "jsonb_build_object('expiresAt',o.deadline)" in sql
assert isinstance(py["CLAIM"].op, ast.BitOr) and py["CLAIM"].left.id == 'BASE'
claim = identity | extras | {'expiresAt'}
assert claim == identity | ast.literal_eval(py['CLAIM'].right) and len(claim)==11
receipt = ast.literal_eval(py['RECEIPT'])
assert receipt == {'accountId','roomId','nativeId','receiptId'} and not (receipt & claim)
permit = (claim - {'originKey'}) | receipt
assert permit == set(ast.literal_eval(py['IDS'].func.value).split()) | {'reference','expiresAt'} and len(permit)==14
print('MATCH base fields',sorted(identity))
print('MATCH observation claim fields',sorted(claim))
print('MATCH hydrated permit fields',sorted(permit))
assert not re.search(r'\b(account_id|room_id|native_id|receipt_id)\b',sql)
assert "concat_ws(chr(10),'normal-line-origin/v1',ref::text,d->>'accountId',d->>'roomId',d->>'nativeId',d->>'receiptId')" in ''.join(sql.split())
assert r"['normal-line-origin/v1',ids.replyReference,accountId,roomId,nativeId,receiptId].join('\n')" in ''.join(edge.split())
print('MATCH SQL comparator and Edge comparator order, no raw source ID columns in the recognition worker migration')
ids=dict.fromkeys("tenantId jobId deviceId destinationId routeEpoch replyReference operationId".split(),"a"*36)
ids.update(dict.fromkeys('accountId roomId nativeId receiptId replyId'.split(),'a'*128))
ids.update(taskId='b'*100,reference='0'*10,status='observed',replyText='字'*48)
ids.update(dict.fromkeys('firstAt jumpAt secondAt'.split(),'2000-01-01T00:00:00.000Z'))
for role in ('quote','original'):
    ids[role+'Image']=dict(width=1250,height=128,rgb='A'*640000)
    ids[role+'Proof']=dict(operationId=ids['operationId'],replyReference=ids['replyReference'],replyId=ids['replyId'],role=role,frameId='a'*128,sha256='b'*64)
n=len(json.dumps(ids,separators=(',',':')).encode())
assert n <= 1284096
print('Size estimate for SQL identifier limits + 2 x 160000 pixels:',n,'bytes. Headroom:',1284096-n,'bytes.')
