// #952 isolated simulation. No I/O or application imports. The collector,
// storage receipts, delivery ledger and current state MUST be independently
// trusted server inputs. This module neither establishes trust nor takes action.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const epoch = value => Number.isSafeInteger(value) && value >= 0;
const isUuid = value => typeof value === 'string' && uuid.test(value);
const reject = reason => ({decision:'review', reason});
const ignore = reason => ({decision:'ignore', reason});

// A synthetic model's semantic verdict is necessary, never sufficient. Keep
// this small offline grammar conservative even for high-confidence output.
// Unrecognized phrasing, added qualifiers or instructions stay pending.
const subject = '(?:這一?筆(?:預約)?|(?:您的)?預約|(?:原|您要的)?(?:時段|時間)|我們)';
const beneficiary = '(?:(?:幫|替|為)(?:您|你|客人))';
const completed = new RegExp('^(?:' + [
  subject + '?' + beneficiary + '?(?:預約成功|登記好了|安排好了)',
  subject + beneficiary + '?(?:辦妥了|留好了|排好了)',
  subject + '?已經?' + beneficiary + '?(?:登記|完成登記|安排|確認時段|確認|保留|預約成功|完成預約|排進行程|排定)(?:完成|好了|了)?'
].join('|') + ')(?:囉)?(?:[，,](?:當天見|請準時到店))?[！!。~～]*$', 'u');
function positiveWording(reply) {
  const text = reply?.text;
  return reply?.classification === 'success' && reply.unconditional === true &&
    reply.modifiedBooking === false && reply.conflicting === false && typeof text === 'string' &&
    text.length <= 300 && !/[\u0000-\u001f\u007f]/.test(text) && (text==='確認預約'||completed.test(text));
}

// The created dispatch event has its own immutable UUID. Never derive the
// message's reference from booking_id, or reconstruct a missing sent code.
export function displayCode(replyReference) {
  return isUuid(replyReference) ? replyReference.replaceAll('-', '').slice(0, 10) : null;
}
function codeOnLine(value) {
  if (typeof value !== 'string' || value.length > 60) return null;
  const code = value.match(/^預約識別碼[：:] ?([0-9a-f-]+)$/)?.[1];
  return isUuid(code) || (code && /^[0-9a-f]{6,10}$/.test(code)) ? code : null;
}
function referenceMatches(reference, code) {
  return isUuid(code) ? code === reference : reference.replaceAll('-', '').startsWith(code);
}

function boundToOperation(value, op) {
  return value?.operationId === op.id && value.tenantId === op.tenantId && value.roomKey === op.roomKey &&
    value.deviceId === op.deviceId && value.leaseId === op.leaseId;
}
function validFrame(frame, op, kind, sequence) {
  return boundToOperation(frame, op) && frame.kind === kind && frame.sequence === sequence &&
    key(frame.id) && digest(frame.sha256) && frame.captureAttested === true && epoch(frame.capturedAt);
}
function stored(frame) {
  const ack = frame.receipt;
  return key(ack?.id) && ack.frameId === frame.id && ack.operationId === frame.operationId &&
    ack.sha256 === frame.sha256 && ack.private === true && ack.redacted === true && ack.stored === true;
}
function trustedOperation(op) {
  return op && [op.id, op.tenantId, op.deviceId, op.leaseId, op.roomKey, op.authorizationVersion].every(key) &&
    op.roomVerified === true && op.authorizedAtCapture === true && op.leaseValidAtCapture === true &&
    op.captureSource === 'trusted-native-collector';
}
function nativeCaptureFailure(pair) {
  const op = pair?.operation;
  if (!trustedOperation(op)) return reject('capture_scope_unverified');
  const {first, second, nativeJump:hop} = pair;
  if (first?.incoming === false || first?.nativeQuote === false) return ignore('not_incoming_native_quote');
  if (!first || !second) return reject('missing_frame');
  if (!validFrame(first, op, 'incoming_quote', 1) || !validFrame(second, op, 'jumped_original', 2) ||
      first.id === second.id || first.incoming !== true || first.nativeQuote !== true || second.outgoing !== true ||
      second.capturedAt <= first.capturedAt || second.capturedAt - first.capturedAt > 120_000)
    return reject('frame_pair_mismatch');

  // A short thread can render the very same pixels after a genuine jump.
  // Only the independently verified native event can link the two messages.
  if (!boundToOperation(hop, op) || hop.kind !== 'native_quote' ||
      ![hop.eventId, hop.sourceQuoteKey, hop.targetMessageKey].every(key) ||
      hop.fromCaptureId !== first.id || hop.toCaptureId !== second.id ||
      hop.sourceQuoteKey !== first.nativeQuoteKey || hop.targetMessageKey !== second.nativeOriginalKey ||
      hop.sourceQuoteKey === hop.targetMessageKey || hop.independentlyVerified !== true ||
      hop.usedSearch !== false || hop.roomStayedVerified !== true ||
      hop.sourceDirection !== 'incoming' || hop.originalDirection !== 'outgoing' ||
      !epoch(hop.performedAt) || hop.performedAt <= first.capturedAt || hop.performedAt >= second.capturedAt)
    return reject('native_jump_unverified');
  return null;
}

// Offline policy only: one initial attempt and two retries for the entire
// operation. Switching frame or stage cannot reset the budget.
const attemptLimit = 3;
function failureHistory(pair) {
  const op = pair?.operation;
  if (pair?.failures === undefined) return [];
  const rows = pair.failures;
  if (!trustedOperation(op) || !Array.isArray(rows) || rows.length > attemptLimit) return null;
  const seen = new Set();
  for (const [i, row] of rows.entries()) {
    if (!boundToOperation(row, op) || row.authorizationVersion !== op.authorizationVersion ||
        !key(row.id) || seen.has(row.id) || row.number !== i + 1 || !epoch(row.at) ||
        (i > 0 && row.at <= rows[i-1].at) || row.outcome !== 'failed' || row.verified !== true ||
        !['first','second'].includes(row.slot) || !['capture','storage'].includes(row.stage)) return null;
    if (row.stage === 'storage') {
      const frame = pair[row.slot];
      if (!key(row.frameId) || row.frameId !== frame?.id || !digest(row.sha256) ||
          row.sha256 !== frame.sha256 || row.at < frame.capturedAt) return null;
    }
    seen.add(row.id);
  }
  return rows;
}
function stillOpen(pair) {
  const failures = failureHistory(pair);
  return failures !== null && failures.length < attemptLimit && pair?.incompleteReceipt === undefined;
}

// Pre-storage check for a synthetic redacted capture. The digests always refer
// to the redacted bytes. A late callback may never reopen a closed operation.
export function captureVerified(pair) {
  return stillOpen(pair) && nativeCaptureFailure(pair) === null;
}
function captureFailure(pair) {
  if (!stillOpen(pair)) return reject('capture_incomplete');
  const failure = nativeCaptureFailure(pair);
  if (failure) return failure;
  const {first, second} = pair;
  if (!stored(first) || !stored(second) || first.receipt.id === second.receipt.id)
    return reject('storage_unverified');
  return null;
}

function consistentFailure(pair, last) {
  if (last.stage === 'storage') {
    return !nativeCaptureFailure(pair) && last.at >= pair.second.capturedAt &&
      pair[last.slot].receipt?.stored !== true;
  }
  if (pair.second != null) return false;
  if (last.slot === 'first') return pair.first == null;
  return validFrame(pair.first, pair.operation, 'incoming_quote', 1) && pair.first.incoming === true &&
    pair.first.nativeQuote === true && last.at >= pair.first.capturedAt;
}

// Pure replay of the trusted attempt journal. An exhausted group emits a
// minimal record to persist, then waits for a distinct durable acknowledgement.
// Neither a counter nor a failed upload alone is a terminal acknowledgement.
export function captureProgress(pair) {
  const failures = failureHistory(pair);
  if (!failures || !trustedOperation(pair?.operation)) return {state:'blocked'};
  const {operation:op, incompleteReceipt:ack} = pair;
  if (failures.length < attemptLimit) {
    if (ack !== undefined) return {state:'blocked'};
    if (!captureFailure(pair)) return {state:'stored'};
    if (!failures.length) return {state:'pending'};
    return consistentFailure(pair, failures.at(-1)) ?
      {state:'retry', nextAttempt:failures.length + 1} : {state:'blocked'};
  }
  const last = failures.at(-1);
  if (!consistentFailure(pair, last)) return {state:'blocked'};
  const record = {operationId:op.id, state:'incomplete', stage:last.stage, slot:last.slot,
    attempts:failures.length, lastFailureId:last.id};
  if (ack === undefined) return {state:'awaiting_record', record};
  if (!boundToOperation(ack, op) || ack.authorizationVersion !== op.authorizationVersion ||
      !key(ack.id) || failures.some(row => row.id === ack.id) ||
      ack.id === pair.first?.receipt?.id || ack.id === pair.second?.receipt?.id ||
      ack.source !== 'trusted-server-journal' || ack.recorded !== true ||
      ack.retryPending !== false || !epoch(ack.recordedAt) || ack.recordedAt < last.at ||
      Object.entries(record).some(([name,value]) => ack[name] !== value)) return {state:'blocked'};
  return {state:'incomplete', record};
}

// Both terminal paths still require the existing managed, idle lease. No
// model result, booking confirmation or notification is needed for release.
export function canReleaseDevice(cycle) {
  if (!key(cycle?.deviceId) || !key(cycle.leaseId) || cycle.managed !== true || cycle.leaseValid !== true ||
      cycle.workRechecked !== true || cycle.relayPending !== 0 || cycle.otherPending !== 0 ||
      !Array.isArray(cycle.pairs) || cycle.pairs.includes(undefined)) return false;
  const duplicates = duplicatePairs(cycle.pairs);
  return cycle.pairs.every(pair => !duplicates.has(pair) &&
    pair?.operation?.deviceId === cycle.deviceId && pair.operation.leaseId === cycle.leaseId &&
    ['stored','incomplete'].includes(captureProgress(pair).state));
}

function validRecord(row) {
  if (!isUuid(row?.bookingId) || ![row.tenantId, row.roomKey, row.deliveryId].every(key)) return false;
  if (row.replyReference === null) return row.sentCode === null;
  return isUuid(row.replyReference) && (row.sentCode === null ||
    (key(row.sentCode) && codeOnLine('預約識別碼：' + row.sentCode) === row.sentCode &&
      referenceMatches(row.replyReference, row.sentCode)));
}
function trustedMap(ledger, pair, code) {
  if (ledger?.complete !== true || ledger.scope !== 'global-delivered-code-index' ||
      !Array.isArray(ledger.records) || !ledger.records.every(validRecord)) return reject('mapping_unverified');
  // Check all deliveries, including historical codes and disabled shops. Do
  // not narrow to the present tenant or pending status until after uniqueness.
  const matches = ledger.records.filter(r => r.replyReference && referenceMatches(r.replyReference, code));
  if (!matches.length) return reject('identifier_unknown');
  const {operation:op, second} = pair;
  if (matches.some(r => r.bookingId !== matches[0].bookingId || r.tenantId !== matches[0].tenantId))
    return reject('identifier_collision');
  const originals = ledger.records.filter(r => r.roomKey === op.roomKey && r.nativeOriginalKey === second.nativeOriginalKey);
  const row = originals[0];
  if (originals.length !== 1 || row.sentCode !== code || row.tenantId !== op.tenantId ||
      row.eventKind !== 'created' || row.deliveryState !== 'sent') return reject('delivery_mapping_ambiguous');
  return {row};
}

function currentEligible(latest, pair, row) {
  const {operation:op, first, second} = pair;
  if (latest?.complete !== true || !Array.isArray(latest.routes) || !Array.isArray(latest.bookings))
    return reject('authorization_changed');
  const routes = latest.routes.filter(r => r?.tenantId === op.tenantId && r.roomKey === op.roomKey);
  if (routes.length !== 1 || routes[0].enabled !== true || routes[0].authorizationVersion !== op.authorizationVersion)
    return reject('authorization_changed');
  const {processedBookingIds, processedOperationIds, processedCaptureDigests} = latest;
  if (![processedBookingIds, processedOperationIds, processedCaptureDigests].every(Array.isArray) ||
      !processedBookingIds.every(isUuid) || !processedOperationIds.every(key) || !processedCaptureDigests.every(digest))
    return reject('dedup_state_unknown');
  const processed=latest.processedBookings===undefined?[]:latest.processedBookings;
  if(!Array.isArray(processed)||!processed.every(r=>key(r?.tenantId)&&isUuid(r?.bookingId)))return reject('dedup_state_unknown');
  if (processed.some(r=>r.tenantId===row.tenantId&&r.bookingId===row.bookingId)||
      processedBookingIds.includes(row.bookingId) || processedOperationIds.includes(op.id) ||
      processedCaptureDigests.includes(first.sha256) || processedCaptureDigests.includes(second.sha256))
    return ignore('already_processed');
  const rows = latest.bookings.filter(r => r?.tenantId===row.tenantId && r.bookingId===row.bookingId);
  if (rows.length !== 1) return reject('booking_state_unknown');
  const current = rows[0];
  if (current.tenantId !== row.tenantId || current.roomKey !== row.roomKey || current.deliveryId !== row.deliveryId ||
      current.routeEnabled !== true || current.deliveryState !== 'sent' || current.bookingStatus !== 'pending' ||
      current.cancelled !== false || current.cancelEventPending !== false ||
      !key(current.version) || current.version !== row.bookingVersionAtCapture)
    return reject('booking_state_changed');
  return {row:current};
}

function frameMatches(result, frame) {
  return result?.frameId === frame.id && result.sha256 === frame.sha256;
}
function inspectFrames(pair, vision) {
  const failure = captureFailure(pair);
  if (failure) return failure;
  const {operation:op, first, second} = pair;
  if (vision?.schemaVersion !== 1 || vision.operationId !== op.id ||
      !frameMatches(vision.first, first) || !frameMatches(vision.second, second))
    return reject('vision_binding_mismatch');
  if (vision.first.nativeQuote !== true || vision.first.incoming !== true) return ignore('not_incoming_native_quote');
  if (vision.first.quoteKey !== first.nativeQuoteKey || vision.second.nativeOriginalKey !== second.nativeOriginalKey ||
      vision.second.nativeOriginal !== true || vision.second.outgoing !== true || vision.second.codeComplete !== true ||
      vision.second.originalKind !== 'created' || vision.second.contradictory !== false)
    return reject('original_unverified');
  const code = codeOnLine(vision.second.referenceLine);
  if (!code) return reject('identifier_incomplete');
  return {code};
}

// Evidence-only validation does not construct a booking candidate or
// substitute a made-up pending state for a previously confirmed booking.
export function verifiedFollowupFrames(entry, expectedCode) {
  const {pair,vision}=entry??{};
  return pair?.first?.withdrawn===false && !!expectedCode &&
    inspectFrames(pair,vision).code===expectedCode && positiveWording(vision.reply);
}

function evaluate(pair, vision, ledger, latest) {
  const proof=inspectFrames(pair,vision);
  if(!proof.code)return proof;
  const {operation:op, first, second} = pair;
  const mapped = trustedMap(ledger, pair, proof.code);
  if (!mapped.row) return mapped;
  const current = currentEligible(latest, pair, mapped.row);
  if (!current.row) return current;
  const {bookingId, tenantId, deliveryId, version} = current.row;
  // Keep the booking identity internal on a non-success, so another success
  // for that same booking cannot overrule it in the batch.
  if (!positiveWording(vision.reply)) return {...reject('reply_not_clear_success'), bookingId, tenantId};
  return {decision:'candidate', bookingId, tenantId, deliveryId, roomKey:op.roomKey,
    expectedVersion:version, authorizationVersion:op.authorizationVersion,
    operationId:op.id, firstDigest:first.sha256, secondDigest:second.sha256};
}

export function evaluatePair(input) {
  const {pair, vision, ledger, latest} = input ?? {};
  const result = evaluate(pair, vision, ledger, latest);
  return result.decision === 'candidate' ? result : {decision:result.decision, reason:result.reason};
}

function duplicatePairs(pairs) {
  const seen = new Map(), duplicates = new Set();
  for (const pair of pairs) {
    const {operation, first, second, nativeJump} = pair || {};
    const proof = {
      operation:[operation?.id], jump:[nativeJump?.eventId], frame:[first?.id, second?.id],
      receipt:[first?.receipt?.id, second?.receipt?.id, pair?.incompleteReceipt?.id],
      failure:Array.isArray(pair?.failures) ? pair.failures.slice(0, attemptLimit).map(row => row?.id) : [],
      digest:[first?.sha256, second?.sha256]
    };
    // Repeated pixels within the same pair are not proof of a second use.
    for (const [type, values] of Object.entries(proof)) {
      for (const value of new Set(values.filter(key))) {
        const token = type + ':' + value;
        if (seen.has(token)) {
          duplicates.add(seen.get(token));
          duplicates.add(pair);
        } else seen.set(token, pair);
      }
    }
  }
  return duplicates;
}

export function evaluateBatch(input) {
  const {entries, ledger, latest} = input ?? {};
  if (!Array.isArray(entries) || entries.includes(undefined)) return {candidates:[], reviews:[], ignored:[], reason:'batch_unverified'};
  const rooms = new Map(), observations = new Map(), messages = new Map(), originals = new Map();
  // Index even an incomplete observation by its claimed original so it can
  // veto a sibling. Indexing alone cannot establish a native relationship.
  const pairs = entries.map(entry => entry?.pair);
  const duplicates = duplicatePairs(pairs);
  const keys = pairs.map((pair,index) => {
    const room=pair?.operation?.roomKey;
    rooms.set(room,(rooms.get(room)||0)+1);
    const id=value=>key(room)&&key(value)?JSON.stringify([room,value]):null;
    const source=id(pair?.first?.nativeQuoteKey),target=id(pair?.second?.nativeOriginalKey);
    const claims=new Set([source,target,id(pair?.nativeJump?.sourceQuoteKey),id(pair?.nativeJump?.targetMessageKey)]);
    for(const k of claims)if(k)messages.set(k,(messages.get(k)||0)+1);
    if(target){
      if(!originals.has(target))originals.set(target,[]);
      originals.get(target).push(index);
    }
    return {source,target};
  });
  const bookingKey=result=>JSON.stringify([result.tenantId,result.bookingId]);
  const outcomes = entries.map((entry, index) => {
    const pair = entry?.pair;
    if (rooms.get(pair?.operation?.roomKey) > 20) return reject('room_limit_exceeded');
    if (duplicates.has(pair)) return reject('duplicate_batch_capture');
    const {source,target}=keys[index];
    if(messages.get(source)>1 || (target&&messages.get(target)!==originals.get(target).length))
      return reject('multiple_observations');
    const result = evaluate(pair, entry?.vision, ledger, latest);
    if (result.bookingId) observations.set(bookingKey(result), (observations.get(bookingKey(result)) || 0) + 1);
    return result;
  });
  // Only the original key may repeat. Every independent inbound quote,
  // operation, jump, image and storage receipt must have passed on its own.
  // Retain opaque evidence for every reply and issue one booking candidate.
  for(const indices of originals.values()){
    if(indices.length<2)continue;
    const group=indices.map(i=>outcomes[i]),first=group[0];
    if(group.every(r=>r.decision==='ignore'&&r.reason==='already_processed'))continue;
    if(observations.get(bookingKey(first))!==indices.length ||
      !group.every(r=>r.decision==='candidate'&&r.tenantId===first.tenantId&&r.bookingId===first.bookingId&&
        r.deliveryId===first.deliveryId&&r.expectedVersion===first.expectedVersion&&r.authorizationVersion===first.authorizationVersion)){
      for(const i of indices)outcomes[i]=reject('multiple_observations');
      continue;
    }
    group.sort((a,b)=>a.operationId===b.operationId?0:a.operationId<b.operationId?-1:1);
    const evidence=group.map(({operationId,firstDigest,secondDigest})=>({operationId,firstDigest,secondDigest}));
    outcomes[indices[0]]={...group[0],evidence};
    for(const i of indices.slice(1))outcomes[i]=ignore('supporting_evidence');
  }
  const candidates = [], reviews = [], ignored = [];
  for (const result of outcomes) {
    if (observations.get(bookingKey(result)) > 1 && !result.evidence) reviews.push({reason:'multiple_observations'});
    else if (result.decision === 'candidate') candidates.push(result);
    else if (result.decision === 'ignore') ignored.push({reason:result.reason});
    else reviews.push({reason:result.reason});
  }
  return {candidates, reviews, ignored};
}
