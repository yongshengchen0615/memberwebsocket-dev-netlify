// Synthetic inputs shared by the evidence and disposable transaction tests.
const hex = (n, width) => n.toString(16).padStart(width, '0');
const booking = n => hex(n, 8) + '-aaaa-4000-8000-000000000001';
const reference = n => hex(0xabc00000 + n, 8) + '-bbee-4000-8000-000000000002';
const code = n => reference(n).replaceAll('-', '').slice(0, 10);
const line = value => '預約識別碼：' + value;

// The immutable reference is generated separately from booking_id. This ledger
// models the actual characters delivered, never an OCR guess at the format.
function fixture(count = 1, plans = {}) {
  const records = [], entries = [], bookings = [], routes = [];
  for (let i = 1; i <= count; i++) {
    const {tenantId = 'shop-a', roomKey = 'room-a', sentCode = code(i)} = plans[i] || {};
    const route = {tenantId, roomKey, authorizationVersion:'auth-' + tenantId + roomKey, enabled:true};
    if (!routes.some(r => r.tenantId === tenantId && r.roomKey === roomKey)) routes.push(route);
    const delivery = {tenantId, roomKey, bookingId:booking(i), deliveryId:'delivery-' + i, deliveryState:'sent'};
    const nativeOriginalKey = 'original-' + i;
    records.push({...delivery, eventKind:'created', replyReference:reference(i), sentCode, nativeOriginalKey,
      bookingVersionAtCapture:'pending-v1'});
    bookings.push({...delivery, version:'pending-v1', routeEnabled:true, bookingStatus:'pending',
      cancelled:false, cancelEventPending:false});

    const id = 'op-' + i, nativeQuoteKey = 'quote-' + i;
    const scope = {tenantId, roomKey, deviceId:'synthetic-device', leaseId:'lease'};
    const operation = {...scope, id, captureSource:'trusted-native-collector', roomVerified:true,
      authorizedAtCapture:true, authorizationVersion:route.authorizationVersion, leaseValidAtCapture:true};
    function capture(sequence, kind) {
      const frameId = id + '-frame-' + sequence;
      const sha256 = hex(i * 10 + sequence, 64);
      return {...scope, id:frameId, operationId:id, sequence, kind, capturedAt:i * 10 + sequence * 2,
        captureAttested:true, sha256, receipt:{id:'ack-' + frameId, frameId, operationId:id, sha256,
          private:true, redacted:true, stored:true}};
    }
    const first = {...capture(1, 'incoming_quote'), incoming:true, nativeQuote:true, nativeQuoteKey};
    const second = {...capture(2, 'jumped_original'), outgoing:true, nativeOriginalKey};
    const nativeJump = {...scope, operationId:id, eventId:'tap-' + i, kind:'native_quote',
      fromCaptureId:first.id, toCaptureId:second.id, sourceQuoteKey:nativeQuoteKey, targetMessageKey:nativeOriginalKey,
      independentlyVerified:true, roomStayedVerified:true, usedSearch:false, performedAt:first.capturedAt + 1,
      sourceDirection:'incoming', originalDirection:'outgoing'};
    const vision = {schemaVersion:1, operationId:id,
      first:{frameId:first.id, sha256:first.sha256, nativeQuote:true, incoming:true, quoteKey:nativeQuoteKey},
      second:{frameId:second.id, sha256:second.sha256, nativeOriginalKey, nativeOriginal:true, outgoing:true,
        originalKind:'created', codeComplete:true, contradictory:false, referenceLine:line(sentCode)},
      reply:{classification:'success', text:'已登記', unconditional:true, modifiedBooking:false, conflicting:false}};
    entries.push({pair:{operation, first, second, nativeJump}, vision});
  }
  return {entries, ledger:{scope:'global-delivered-code-index', complete:true, records},
    latest:{complete:true, routes, bookings, processedBookingIds:[], processedOperationIds:[], processedCaptureDigests:[]}};
}

module.exports = {fixture, hex, booking, reference, code, line};
