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
const completed = /^(?:幫(?:您|你|客人))?(?:預約成功|登記好了|安排好了)(?:囉)?[！!。~～]*$/u;
const explicitPast = /^(?:預約|時段)?已經?(?:幫(?:您|你|客人))?(?:登記|完成登記|安排|確認時段|確認|保留|預約成功)(?:完成|好了|了|囉)?[！!。~～]*$/u;
function positiveWording(reply) {
  const text = reply?.text;
  return reply?.classification === 'success' && reply.unconditional === true &&
    reply.modifiedBooking === false && reply.conflicting === false && typeof text === 'string' &&
    text.length <= 300 && !/[\u0000-\u001f\u007f]/.test(text) && (completed.test(text) || explicitPast.test(text));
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
function nativeCaptureFailure(pair) {
  const op = pair?.operation;
  if (!op || ![op.id, op.tenantId, op.deviceId, op.leaseId, op.roomKey, op.authorizationVersion].every(key) ||
      op.roomVerified !== true || op.authorizedAtCapture !== true || op.leaseValidAtCapture !== true ||
      op.captureSource !== 'trusted-native-collector') return reject('capture_scope_unverified');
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

// Pre-storage check for a synthetic redacted capture. No callback to a real
// device. The digests always refer to the redacted, privately stored bytes.
export function captureVerified(pair) {
  return nativeCaptureFailure(pair) === null;
}
function captureFailure(pair) {
  const failure = nativeCaptureFailure(pair);
  if (failure) return failure;
  const {first, second} = pair;
  if (!stored(first) || !stored(second) || first.receipt.id === second.receipt.id)
    return reject('storage_unverified');
  return null;
}

// Terminal storage and managed idle-work snapshot only. There is no dependency
// on an image model, current booking state or notification delivery here.
export function canReleaseDevice(cycle) {
  if (!key(cycle?.deviceId) || !key(cycle.leaseId) || cycle.managed !== true || cycle.leaseValid !== true ||
      cycle.workRechecked !== true || cycle.relayPending !== 0 || cycle.otherPending !== 0 ||
      !Array.isArray(cycle.pairs) || cycle.pairs.includes(undefined)) return false;
  const duplicates = duplicatePairs(cycle.pairs);
  return cycle.pairs.every(pair => !captureFailure(pair) && !duplicates.has(pair) &&
    pair.operation.deviceId === cycle.deviceId && pair.operation.leaseId === cycle.leaseId);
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
  if (processedBookingIds.includes(row.bookingId) || processedOperationIds.includes(op.id) ||
      processedCaptureDigests.includes(first.sha256) || processedCaptureDigests.includes(second.sha256))
    return ignore('already_processed');
  const rows = latest.bookings.filter(r => r?.bookingId === row.bookingId);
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
function evaluate(pair, vision, ledger, latest) {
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
  const mapped = trustedMap(ledger, pair, code);
  if (!mapped.row) return mapped;
  const current = currentEligible(latest, pair, mapped.row);
  if (!current.row) return current;
  const {bookingId, tenantId, deliveryId, version} = current.row;
  // Keep the booking identity internal on a non-success, so another success
  // for that same booking cannot overrule it in the batch.
  if (!positiveWording(vision.reply)) return {...reject('reply_not_clear_success'), bookingId};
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
      receipt:[first?.receipt?.id, second?.receipt?.id], digest:[first?.sha256, second?.sha256]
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
  const rooms = new Map(), observations = new Map(), messages = new Map();
  // A verified second quote may still be awaiting its model result. Its
  // existence must veto selection on the same original. Native message keys
  // are scoped to a room, including when multiple shops use that room.
  const messageKeys = pair => captureVerified(pair) ?
    [pair.first.nativeQuoteKey, pair.second.nativeOriginalKey].map(id => JSON.stringify([pair.operation.roomKey, id])) : [];
  const pairs = entries.map(entry => entry?.pair);
  const messageIds = pairs.map(messageKeys);
  const duplicates = duplicatePairs(pairs);
  for (const [index, pair] of pairs.entries()) {
    const room = pair?.operation?.roomKey;
    rooms.set(room, (rooms.get(room) || 0) + 1);
    for (const id of messageIds[index]) messages.set(id, (messages.get(id) || 0) + 1);
  }
  const outcomes = entries.map((entry, index) => {
    const pair = entry?.pair;
    if (rooms.get(pair?.operation?.roomKey) > 20) return reject('room_limit_exceeded');
    if (duplicates.has(pair)) return reject('duplicate_batch_capture');
    if (messageIds[index].some(id => messages.get(id) > 1)) return reject('multiple_observations');
    const result = evaluate(pair, entry?.vision, ledger, latest);
    if (result.bookingId) observations.set(result.bookingId, (observations.get(result.bookingId) || 0) + 1);
    return result;
  });
  const candidates = [], reviews = [], ignored = [];
  for (const result of outcomes) {
    if (observations.get(result.bookingId) > 1) reviews.push({reason:'multiple_observations'});
    else if (result.decision === 'candidate') candidates.push(result);
    else if (result.decision === 'ignore') ignored.push({reason:result.reason});
    else reviews.push({reason:result.reason});
  }
  return {candidates, reviews, ignored};
}
