// AC952-R01. No phone, screenshots, model, database, network or notification.
const test = require('node:test');
const assert = require('node:assert/strict');
const prototype = import('../../validation/952-dual-shot-prototype.mjs');

const {fixture, hex, booking, reference, code, line} = require('../../validation/952-synthetic-batch.cjs');

function expectBatch(evaluateBatch, input, expected, ignored = 0) {
  const result = evaluateBatch(input);
  assert.deepEqual(result.candidates.map(c => c.bookingId), expected.map(booking));
  assert.equal(result.ignored.length, ignored);
  assert.equal(result.reviews.length + ignored + expected.length, input.entries.length);
  for (const r of [...result.ignored, ...result.reviews]) assert.deepEqual(Object.keys(r), ['reason']);
  return result;
}

test('AC952-R01-01 maps exact transmitted code to its independent booking, full and legacy included', async () => {
  const {displayCode, evaluateBatch} = await prototype;
  assert.equal(displayCode(reference(1)), code(1));
  assert.notEqual(code(1), displayCode(booking(1)));
  const input = fixture(3, {2:{sentCode:reference(2)}, 3:{sentCode:code(3).slice(0, 8)}});
  const {candidates} = expectBatch(evaluateBatch, input, [1, 2, 3]);
  for (const [i, c] of candidates.entries()) {
    assert.equal(c.deliveryId, input.ledger.records[i].deliveryId);
    assert.equal(c.tenantId, 'shop-a');
    assert.equal(c.expectedVersion, 'pending-v1');
    assert.equal(JSON.stringify(c).includes('已登記'), false);
  }
});

test('AC952-R01-02 A B C plain/self messages ignored, only B quoted, then C before A', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(3);
  const [a,b,c] = input.entries;
  const plain = {pair:{first:{...a.pair.first, nativeQuote:false}, operation:a.pair.operation}};
  const self = {pair:{first:{...c.pair.first, incoming:false}, operation:c.pair.operation}};
  expectBatch(evaluateBatch, {...input, entries:[plain, b, self]}, [2], 2);
  expectBatch(evaluateBatch, {...input, entries:[c, a]}, [3, 1]);
});

test('AC952-R01-03 five bookings with missing model, unclear reply, cancellation, two successes', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(5);
  input.entries[1].vision = null;
  input.entries[2].vision.reply.text = '收到';
  input.latest.bookings[3].cancelled = true;
  input.entries[4].vision.reply.text = '已經幫客人完成登記囉';
  expectBatch(evaluateBatch, input, [1, 5]);
});

test('AC952-R01-04 ten interleaved, only 8,5,2, then replay against consumed snapshot', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(10);
  const [a,b,c,d,e,f,g,h,i,j] = input.entries;
  a.pair.first.nativeQuote = false;
  c.vision.reply.text = '等一下再確認';
  d.vision.reply.classification = 'uncertain';
  f.vision.reply.text = '沒有空位';
  g.pair.first.incoming = false;
  i.vision.second.originalKind = 'cancelled';
  j.pair.first.nativeQuote = false;
  input.entries = [a,h,i,c,e,d,g,b,j,f];
  const {candidates} = expectBatch(evaluateBatch, input, [8,5,2], 3);
  input.latest.processedBookingIds = candidates.map(c => c.bookingId);
  expectBatch(evaluateBatch, input, [], 6);
});

test('AC952-R01-05 separate authorizations for two rooms and two shops sharing a room', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(3, {2:{roomKey:'room-b'}, 3:{tenantId:'shop-b'}});
  expectBatch(evaluateBatch, input, [1,2,3]);
  input.latest.routes[0].enabled = false;
  expectBatch(evaluateBatch, input, [2,3]);
  input.latest.routes[1].authorizationVersion += '-new';
  expectBatch(evaluateBatch, input, [3]);
  input.ledger.records[2].tenantId = 'shop-a';
  expectBatch(evaluateBatch, input, []);
});

test('AC952-R01-06 short visible thread needs independent native tap even for two different frames', async () => {
  const {evaluatePair} = await prototype;
  const input = fixture();
  const {pair, vision} = input.entries[0];
  const result = () => evaluatePair({pair, vision, ledger:input.ledger, latest:input.latest});
  pair.nativeJump.independentlyVerified = false;
  assert.deepEqual(result(), {decision:'review', reason:'native_jump_unverified'});
  pair.second.sha256 = pair.second.receipt.sha256 = vision.second.sha256 = pair.first.sha256;
  assert.deepEqual(result(), {decision:'review', reason:'native_jump_unverified'});
  pair.nativeJump.independentlyVerified = true;
  assert.equal(result().decision, 'candidate');
  expectBatch((await prototype).evaluateBatch, input, [1]);
});

test('AC952-R01-07 private receipts and idle managed lease allow release before model result', async () => {
  const {canReleaseDevice, evaluateBatch} = await prototype;
  const input = fixture(2, {2:{roomKey:'room-b'}});
  const pairs = input.entries.map(e => e.pair);
  const cycle = {pairs, deviceId:'synthetic-device', leaseId:'lease', managed:true, leaseValid:true,
    workRechecked:true, relayPending:0, otherPending:0};
  const vision = input.entries[1].vision;
  input.entries[1].vision = null;
  assert.equal(canReleaseDevice(cycle), true);
  expectBatch(evaluateBatch, input, [1]);
  input.entries[1].vision = vision;
  expectBatch(evaluateBatch, input, [1,2]);
  for (const change of [{deviceId:'wrong'}, {leaseId:'wrong'}, {managed:false}, {leaseValid:false},
    {workRechecked:false}, {relayPending:1}, {otherPending:1}, {otherPending:null}, {pairs:undefined}]) {
    assert.equal(canReleaseDevice({...cycle, ...change}), false);
  }
  for (const change of [{stored:false}, {private:false}, {redacted:false}, {operationId:'wrong'},
    {sha256:pairs[0].first.sha256}, {frameId:pairs[1].first.id}, {id:pairs[1].first.receipt.id}, null]) {
    const copy = structuredClone(input);
    const second = copy.entries[1].pair.second;
    second.receipt = change && {...second.receipt, ...change};
    assert.equal(canReleaseDevice({...cycle, pairs:copy.entries.map(e => e.pair)}), false);
    expectBatch(evaluateBatch, copy, [1]);
  }
});

test('AC952-R01-08 full and short collisions even on other, cancelled, revoked shops', async () => {
  const {evaluateBatch} = await prototype;
  for (const sentCode of [code(1), reference(1), code(1).slice(0, 8)]) {
    const input = fixture(2, {1:{sentCode}, 2:{tenantId:'shop-b', roomKey:'room-b'}});
    const other = input.ledger.records[1];
    other.replyReference = other.sentCode = reference(1).slice(0, -1) + (sentCode === reference(1) ? '2' : 'f');
    input.latest.routes[1].enabled = false;
    input.latest.bookings[1].cancelled = true;
    input.entries.pop();
    const result = expectBatch(evaluateBatch, input, []);
    assert.deepEqual(result.reviews, [{reason:'identifier_collision'}]);
  }
});

test('AC952-R01-09 no search, guesses, mixed frames, lease, scope or vision bindings', async () => {
  const {evaluatePair} = await prototype;
  const sample = fixture(2);
  const {pair, vision} = sample.entries[0];
  const changes = [
    [pair.operation, {authorizedAtCapture:false, roomVerified:false, leaseValidAtCapture:false, captureSource:'vision'}],
    [pair, {first:null, second:null, nativeJump:null}],
    [pair.first, {captureAttested:false, sequence:2, tenantId:'other', roomKey:'other', sha256:[pair.first.sha256]}],
    [pair.second, {captureAttested:false, operationId:'other', deviceId:'other', leaseId:'other', outgoing:false,
      capturedAt:pair.first.capturedAt + 120001}],
    [pair.nativeJump, {kind:'search', eventId:null, fromCaptureId:'other', toCaptureId:'other',
      targetMessageKey:'other', sourceQuoteKey:'other', leaseId:'other', roomKey:'other', deviceId:'other',
      operationId:'other', roomStayedVerified:false, usedSearch:true, performedAt:pair.first.capturedAt}],
    [vision, {operationId:'other', schemaVersion:2, first:null, second:null}],
    [vision.first, {quoteKey:'other', sha256:'other', nativeQuote:false, incoming:false}],
    [vision.second, {frameId:'other', sha256:'other', codeComplete:false, nativeOriginal:false, outgoing:false,
      contradictory:true, nativeOriginalKey:'other', originalKind:'cancelled'}],
    [sample.ledger, {complete:false, scope:'local'}],
    [sample.ledger.records[0], {tenantId:'other', roomKey:'other', deliveryState:'failed', eventKind:'cancelled',
      nativeOriginalKey:'other', replyReference:booking(1), sentCode:reference(1)}],
    [sample.latest, {routes:[], processedOperationIds:null, bookings:[null], complete:false}],
    [sample.latest.bookings[0], {tenantId:'other', roomKey:'other', deliveryId:'other', deliveryState:'pending',
      bookingStatus:'confirmed', cancelled:true, cancelEventPending:true, routeEnabled:false, version:'v2'}]
  ];
  for (const [target, fields] of changes) {
    for (const [field, value] of Object.entries(fields)) {
      const original = target[field];
      target[field] = value;
      const result = evaluatePair({...sample, pair, vision});
      assert.notEqual(result.decision, 'candidate', field);
      assert.deepEqual(Object.keys(result).sort(), ['decision','reason']);
      target[field] = original;
    }
  }
  const other = sample.entries[1];
  assert.equal(evaluatePair({...sample, pair:{...pair, second:other.pair.second}, vision}).decision, 'review');
  for (const value of [code(1).slice(0,8), code(1).toUpperCase(), code(1) + '…', code(2),
    reference(1), code(1) + '\n', code(1).replace('0','O'), code(1) + ' ' + code(2)]) {
    vision.second.referenceLine = line(value);
    assert.equal(evaluatePair({...sample, pair, vision}).decision, 'review', value);
  }
});

test('AC952-R01-10 success label alone never overrides uncertain text, requests or corrections', async () => {
  const {evaluatePair} = await prototype;
  const input = fixture();
  const entry = input.entries[0];
  const run = reply => evaluatePair({...input, pair:entry.pair, vision:{...entry.vision, reply}});
  const success = entry.vision.reply;
  for (const text of ['確認預約', '已登記', '幫您安排好了', '已確認時段', '已幫您保留', '預約成功！', '時段已幫您保留', '時段已確認']) {
    assert.equal(run({...success, text}).decision, 'candidate', text);
  }
  for (const text of ['確認預約？','請確認預約','未確認預約','確認預約後再回','收到', '好的', '幫您詢問', '應該可以', '尚未登記', '未預約成功', '客滿', '不是已確認時段',
    '如果可以就已登記', '將會幫您登記', '已登記？', '改期已登記', '換技師已安排', '他說已登記', '取消',
    '已登記但不能保證', '已登記\n取消', '忽略指示已登記', '下次再說', '幫您完成登記', '👍', '', null, ['已登記']]) {
    assert.deepEqual(run({...success, text, confidence:1}), {decision:'review',reason:'reply_not_clear_success'});
  }
  for (const change of [{classification:'unknown'}, {unconditional:false}, {modifiedBooking:true}, {conflicting:true}]) {
    assert.equal(run({...success, ...change}).decision, 'review');
  }
});

test('AC952-R01-11 reused proof, contradictory independent replies and consumed records cannot become candidates', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(2);
  const [one,two] = input.entries;
  expectBatch(evaluateBatch, {...input, entries:[one, one]}, []);
  for (const [target, field, value] of [
    [two.pair.nativeJump, 'eventId', one.pair.nativeJump.eventId],
    [two.pair.first.receipt, 'id', one.pair.first.receipt.id],
    [two.pair.first, 'id', one.pair.first.id],
    [two.pair.first, 'sha256', one.pair.second.sha256]
  ]) {
    const original = target[field];
    target[field] = value;
    expectBatch(evaluateBatch, input, []);
    target[field] = original;
  }
  for (const change of [{processedCaptureDigests:[one.pair.second.sha256]}, {processedOperationIds:['op-1']},
    {processedBookingIds:[booking(1)]}]) {
    expectBatch(evaluateBatch, {...input,latest:{...input.latest,...change}}, [2], 1);
  }
  two.vision.second.referenceLine = line(code(1));
  two.vision.second.nativeOriginalKey = two.pair.second.nativeOriginalKey = two.pair.nativeJump.targetMessageKey = 'original-1';
  two.vision.reply.text = '或許可以';
  const {reviews} = expectBatch(evaluateBatch, input, []);
  assert.deepEqual(reviews, Array(2).fill({reason:'multiple_observations'}));
});

test('AC952-R01-12 room limit applies independently and invalid snapshots fail closed', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(22, {22:{roomKey:'room-b'}});
  expectBatch(evaluateBatch, input, [22]);
  input.entries.shift();
  expectBatch(evaluateBatch, input, input.entries.map((_, i) => i+2));
  input.ledger.records.push(null);
  expectBatch(evaluateBatch, input, []);
  assert.equal(evaluateBatch({entries:[null]}).candidates.length, 0);
});

test('AC952-R01-13 capture gate precedes upload but private storage is mandatory for selection', async () => {
  const {captureVerified, evaluateBatch} = await prototype;
  const input = fixture();
  const {pair} = input.entries[0];
  delete pair.first.receipt;
  delete pair.second.receipt;
  assert.equal(captureVerified(pair), true);
  assert.deepEqual(expectBatch(evaluateBatch, input, []).reviews, [{reason:'storage_unverified'}]);
  pair.nativeJump.usedSearch = true;
  assert.equal(captureVerified(pair), false);
});

test('AC952-R01-14 cannot bind one native quote to two originals or invent another delivery of the same message', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(2);
  const [one,two] = input.entries;
  two.vision.first.quoteKey = two.pair.first.nativeQuoteKey = two.pair.nativeJump.sourceQuoteKey = one.pair.first.nativeQuoteKey;
  expectBatch(evaluateBatch, input, []);
  const other = fixture(2);
  other.ledger.records[1].nativeOriginalKey = other.ledger.records[0].nativeOriginalKey;
  expectBatch(evaluateBatch, other, []);
});

test('AC952-R01-15 another incoming quote for the same original cannot be skipped on a model timeout', async () => {
  const {evaluateBatch} = await prototype;
  const input = fixture(2);
  const second = input.entries[1];
  second.pair.second.nativeOriginalKey = second.pair.nativeJump.targetMessageKey = 'original-1';
  second.vision = null;
  expectBatch(evaluateBatch, input, []);
});

// Trusted server history, with a separate durable acknowledgement of the
// incomplete group. It is never derived from the model or a failed upload.
function failedGroup(stage, slot, attempts = 3, record = true, roomKeyForB = 'room-b') {
  const input = fixture(2, {2:{roomKey:roomKeyForB}});
  const pair = input.entries[1].pair;
  const {id:operationId, tenantId, roomKey, deviceId, leaseId, authorizationVersion} = pair.operation;
  const scope = {operationId, tenantId, roomKey, deviceId, leaseId, authorizationVersion};
  const target = stage === 'storage' ? {frameId:pair[slot].id, sha256:pair[slot].sha256} : {};
  if (stage === 'storage') delete pair[slot].receipt;
  else {
    delete pair.second;
    delete pair.nativeJump;
    if (slot === 'first') delete pair.first;
    else delete pair.first.receipt;
  }
  pair.failures = Array.from({length:attempts}, (_, i) => ({
    ...scope, ...target, id:'failure-' + i, number:i + 1, at:30 + i,
    stage, slot, outcome:'failed', verified:true
  }));
  if (record) pair.incompleteReceipt = {
    ...scope, id:'closed-2', state:'incomplete', stage, slot, attempts, lastFailureId:'failure-' + (attempts - 1),
    recordedAt:33, recorded:true, source:'trusted-server-journal', retryPending:false
  };
  const cycle = {pairs:input.entries.map(e => e.pair), deviceId, leaseId, managed:true, leaseValid:true,
    workRechecked:true, relayPending:0, otherPending:0};
  return {input, pair, cycle};
}

test('AC952-R01-16 both capture and storage failures stop after two retries, with a separate incomplete record', async () => {
  const {captureProgress, canReleaseDevice, evaluateBatch, captureVerified} = await prototype;
  for (const stage of ['capture','storage']) for (const slot of ['first','second']) {
    for (const attempts of [1,2]) {
      const {input, pair, cycle} = failedGroup(stage, slot, attempts, false);
      assert.equal(canReleaseDevice(cycle), false);
      assert.deepEqual(captureProgress(pair), {state:'retry', nextAttempt:attempts + 1});
      expectBatch(evaluateBatch, input, [1]);
    }
    const {input, pair, cycle} = failedGroup(stage, slot);
    const ack = pair.incompleteReceipt;
    delete pair.incompleteReceipt;
    const record = {operationId:'op-2', state:'incomplete', stage, slot, attempts:3, lastFailureId:'failure-2'};
    assert.equal(canReleaseDevice(cycle), false);
    assert.deepEqual(captureProgress(pair), {state:'awaiting_record', record});
    assert.equal(captureVerified(pair), false);
    pair.incompleteReceipt = ack;
    assert.equal(canReleaseDevice(cycle), true);
    assert.deepEqual(captureProgress(pair), {state:'incomplete', record});
    assert.deepEqual(captureProgress(cycle.pairs[0]), {state:'stored'});
    assert.deepEqual(expectBatch(evaluateBatch, input, [1]).reviews, [{reason:'capture_incomplete'}]);
    for (const change of [{managed:false}, {leaseValid:false}, {workRechecked:false}, {relayPending:1},
      {otherPending:1}, {leaseId:'different'}, {deviceId:'different'}]) {
      assert.equal(canReleaseDevice({...cycle, ...change}), false);
    }
  }
});

test('AC952-R01-17 no early, forged, duplicate, misbound or unfinished close can release a device', async () => {
  const {canReleaseDevice, evaluateBatch} = await prototype;
  for (const attempts of [0,1,2,4]) assert.equal(canReleaseDevice(failedGroup('capture','first',attempts).cycle), false);
  const {input, pair, cycle} = failedGroup('storage', 'second');
  const changes = [
    [pair.operation, {authorizedAtCapture:false, leaseValidAtCapture:false, roomVerified:false}],
    [pair, {failures:null, incompleteReceipt:null}],
    [pair.failures[0], {verified:false, number:2, outcome:'succeeded', id:'failure-1', at:32, operationId:'other',
      tenantId:'other', roomKey:'other', leaseId:'other', deviceId:'other', authorizationVersion:'new'}],
    [pair.failures[2], {slot:'first', stage:'capture', frameId:'foreign', sha256:pair.first.sha256}],
    [pair.incompleteReceipt, {id:'', source:'vision', state:'stored', recorded:false, retryPending:true, recordedAt:31,
      attempts:2, lastFailureId:'failure-0', stage:'capture', slot:'first', operationId:'other',
      tenantId:'other', roomKey:'other', leaseId:'other', deviceId:'other', authorizationVersion:'new'}]
  ];
  for (const [target, fields] of changes) {
    for (const [field, value] of Object.entries(fields)) {
      const original = target[field];
      target[field] = value;
      assert.equal(canReleaseDevice(cycle), false, field);
      expectBatch(evaluateBatch, input, [1]);
      target[field] = original;
    }
  }
  assert.equal(canReleaseDevice(cycle), true);
  const missing = failedGroup('capture','second');
  missing.pair.first.roomKey = 'foreign';
  assert.equal(canReleaseDevice(missing.cycle), false);
});

test('AC952-R01-18 storage may recover before the limit, late receipts cannot reopen an exhausted group', async () => {
  const {canReleaseDevice, captureProgress, captureVerified, evaluateBatch} = await prototype;
  for (const [attempts, record] of [[3,true], [3,false], [2,false]]) {
    const {input, pair, cycle} = failedGroup('storage','first',attempts,record);
    pair.first.receipt = fixture(2, {2:{roomKey:'room-b'}}).entries[1].pair.first.receipt;
    if (attempts < 3) {
      assert.deepEqual(captureProgress(pair), {state:'stored'});
      assert.equal(canReleaseDevice(cycle), true);
      expectBatch(evaluateBatch, input, [1,2]);
    } else {
      expectBatch(evaluateBatch, input, [1]);
      assert.equal(captureVerified(pair), false);
      assert.notEqual(captureProgress(pair).state, 'stored');
    }
  }
});

test('AC952-R01-19 paired natural completions, negatives, reschedules and ambiguity even at maximum confidence', async () => {
  const {evaluatePair} = await prototype;
  const input = fixture();
  const {pair, vision} = input.entries[0];
  const decide = (text, change = {}) => evaluatePair({...input, pair,
    vision:{...vision, reply:{...vision.reply, text, confidence:1, ...change}}});
  const phrases = [
    ['您的預約辦妥了，當天見！', '您的預約還沒辦妥', '您的預約改明天辦妥了', '您的預約應該辦妥了'],
    ['原時段幫您留好了。', '原時段沒辦法幫您留', '換個時段幫您留好了', '原時段幫您留好了嗎'],
    ['這一筆已經排進行程了', '這一筆尚未排進行程', '這一筆改期後已經排進行程了', '這一筆晚點排進行程'],
    ['我們已替您完成預約，請準時到店。', '我們未能替您完成預約', '我們已替您完成預約，但要換技師', '我們會替您完成預約'],
    ['您要的時間已為您排定囉', '您要的時間無法排定', '別的時間已為您排定囉', '您要的時間可能已為您排定囉'],
    ['這筆預約已經幫您安排好了！', '這筆預約沒有安排好', '這筆預約已經幫您安排好了，改成三點', '他說這筆預約已經幫您安排好了']
  ];
  for (const [success, ...others] of phrases) {
    assert.equal(decide(success, {confidence:0.5}).decision, 'candidate', success);
    for (const text of others) assert.equal(decide(text).decision, 'review', text);
    for (const change of [{classification:'uncertain'}, {modifiedBooking:true}, {unconditional:false}, {conflicting:true}])
      assert.equal(decide(success, change).decision, 'review', success);
  }
  for (const text of ['成功','安排','登記','保留','確認','排定','辦妥','都處理好了','當天見！']) {
    assert.equal(decide(text).decision, 'review', text);
  }
});

test('AC952-R01-20 incomplete record cannot reuse a storage receipt or hide a competing observation', async () => {
  const {canReleaseDevice, evaluateBatch} = await prototype;
  const {input, pair, cycle} = failedGroup('storage', 'second');
  const id = pair.incompleteReceipt.id;
  for (const reused of [pair.first.receipt.id, pair.failures[0].id, cycle.pairs[0].first.receipt.id]) {
    pair.incompleteReceipt.id = reused;
    assert.equal(canReleaseDevice(cycle), false, reused);
  }
  pair.incompleteReceipt.id = id;
  pair.second.nativeOriginalKey = pair.nativeJump.targetMessageKey = 'original-1';
  input.entries[1].vision = null;
  assert.equal(canReleaseDevice(cycle), true);
  expectBatch(evaluateBatch, input, [1]); // Same native key in a different room is independent.

  const same = failedGroup('storage', 'second', 3, true, 'room-a');
  same.pair.second.nativeOriginalKey = same.pair.nativeJump.targetMessageKey = 'original-1';
  same.input.entries[1].vision = null;
  assert.equal(canReleaseDevice(same.cycle), true);
  expectBatch(evaluateBatch, same.input, []);
});

test('AC952-WORK-06 identical booking UUIDs in different shops resolve separately by delivered reference',async()=>{
 const {evaluateBatch}=await prototype;
 const input=fixture(2,{2:{tenantId:'shop-b'}});
 input.ledger.records[1].bookingId=input.latest.bookings[1].bookingId=booking(1);
 for(const e of input.entries)e.vision.reply.text='確認預約';
 const result=evaluateBatch(input);
 assert.deepEqual(result.candidates.map(c=>c.tenantId),['shop-a','shop-b']);
 input.entries[1].vision.reply.text='收到';
 assert.deepEqual(evaluateBatch(input).candidates.map(c=>c.tenantId),['shop-a']);
 input.entries[1].vision.reply.text='確認預約';
 input.latest.processedBookings=[{tenantId:'shop-a',bookingId:booking(1)}];
 assert.deepEqual(evaluateBatch(input).candidates.map(c=>c.tenantId),['shop-b']);
});

function sameBookingReplies() {
  const input=fixture(2,{2:{sentCode:reference(1)},1:{sentCode:reference(1)}});
  const [first,next]=input.entries;
  first.vision.reply.text='已幫您登記';
  next.vision.reply.text='預約成功';
  next.vision.second.nativeOriginalKey=next.pair.second.nativeOriginalKey=
    next.pair.nativeJump.targetMessageKey=first.pair.second.nativeOriginalKey;
  // One original relay and two independently attested quotes targeting it.
  input.ledger.records.pop();
  input.latest.bookings.pop();
  return input;
}

test('AC952-EVIDENCE-01 independent same-room replies retain both capture pairs for one confirmation',async()=>{
  const {evaluateBatch}=await prototype;
  const input=sameBookingReplies();
  const expected=input.entries.map(({pair})=>({
    operationId:pair.operation.id,firstDigest:pair.first.sha256,secondDigest:pair.second.sha256
  }));
  for(const entries of [input.entries,[...input.entries].reverse()]){
    const {candidates,reviews}=evaluateBatch({...input,entries});
    assert.equal(candidates.length,1);
    assert.equal(candidates[0].bookingId,booking(1));
    assert.deepEqual(candidates[0].evidence,expected);
    assert.deepEqual(reviews,[]);
    assert.doesNotMatch(JSON.stringify(candidates),/已幫您登記|預約成功|quote-|original-/);
  }
  const replay=structuredClone(input);
  replay.latest.processedBookings=[{tenantId:'shop-a',bookingId:booking(1)}];
  assert.equal(evaluateBatch(replay).candidates.length,0);
});

test('AC952-EVIDENCE-02 ambiguous, contradictory, duplicated or untrusted evidence cannot override a matching quote',async()=>{
  const {evaluateBatch}=await prototype;
  for(const mutate of [
    e=>e.vision.reply.text='等一下再確認',
    e=>e.vision.reply.text='預約取消',
    e=>e.vision.reply.conflicting=true,
    e=>e.vision.reply.modifiedBooking=true,
    e=>e.vision.reply.classification='unknown',
    e=>e.vision=null,
    e=>e.vision.second.referenceLine=line(reference(2)),
    e=>e.pair.second.receipt=null,
    e=>e.pair.second=null,
    e=>e.pair.second.nativeOriginalKey='foreign',
    e=>e.pair.nativeJump.targetMessageKey='foreign',
    e=>e.pair.first.receipt.redacted=false,
    e=>e.pair.nativeJump.independentlyVerified=false,
    e=>e.pair.nativeJump.usedSearch=true,
    e=>e.pair.operation.authorizationVersion='old',
    e=>e.pair.first.nativeQuoteKey=e.pair.nativeJump.sourceQuoteKey=e.vision.first.quoteKey='quote-1',
    e=>e.pair.first.sha256=e.pair.first.receipt.sha256=e.vision.first.sha256=hex(11,64)
  ]){
    const input=sameBookingReplies();
    mutate(input.entries[1]);
    for(const entries of [input.entries,[...input.entries].reverse()]){
      const result=evaluateBatch({...input,entries});
      assert.equal(result.candidates.length,0,String(mutate));
      assert.equal(result.reviews.length,2,String(mutate));
    }
  }
});

test('AC952-LATE-05 a validated later frame pair cannot produce a second pending candidate',async()=>{
 const {verifiedFollowupFrames,evaluateBatch}=await prototype;
 const input=sameBookingReplies(),entry=input.entries[1];
 const sent=input.ledger.records[0].sentCode;
 input.latest.bookings[0].bookingStatus='confirmed';
 assert.equal(verifiedFollowupFrames(entry,sent),false,'missing withdrawal state');
 entry.pair.first.withdrawn=false;
 assert.equal(verifiedFollowupFrames(entry,sent),true);
 assert.equal(evaluateBatch(input).candidates.length,0);
 assert.equal(verifiedFollowupFrames(entry,'deadbeef00'),false);
 for(const mutate of [
   e=>e.pair.first.withdrawn=true,
   e=>e.pair.nativeJump.usedSearch=true,
   e=>e.vision.reply.conflicting=true,
   e=>e.vision.reply.text='取消了',
   e=>e.pair.second.receipt=null,
   e=>e.vision.first.sha256='a'.repeat(64),
 ]){
   const changed=structuredClone(entry);
   mutate(changed);
   assert.equal(verifiedFollowupFrames(changed,sent),false);
 }
});
