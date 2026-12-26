// #952 isolated prototype only. No transport, device, network, storage, booking
// change, notification or production imports. Trusted capture/inventory values
// MUST be server-derived in a future integration; never accept them from vision.
// A candidate is not authorization, nor does it prove real screenshot accuracy.

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest=/^[0-9a-f]{64}$/;
const key=value=>typeof value==='string'&&value.length>0&&value.length<=160&&!/[\u0000-\u001f\u007f]/.test(value);
const safeEpoch=value=>Number.isSafeInteger(value)&&value>=0;
const plainText=value=>typeof value==='string'&&value.trim().length>0&&value.length<=300&&!/[\u0000-\u001f\u007f]/.test(value);

// Retain the established conservative semantic veto. A positive model label
// is required, but never sufficient (no confidence-score override).
const veto=/(?:[？?嗎]|是否|請問|失敗|(?:沒(?:有)?|無)空(?:位|檔)|(?:尚未|還沒|未能|不能|無法|不一定|不確定|沒有位|滿了|客滿|取消|改成|改為|改約|改期|換技師|如果|若有|假如|晚點|稍等|等待|詢問|再確認|待確認|應該|可能|等一下|等通知|尚待)|(?:未|沒有|沒|不曾|不予|不)(?:能)?(?:成功|成立|預約|約成功|登記|完成|確認|安排|保留)|\b(?:not|never)\s+(?:yet\s+)?(?:booked|confirmed|registered|arranged|reserved)\b)/iu;
const acknowledgement=/^(?:收到|好的?|ok|okay|嗯+|了解|知道了|謝謝|感謝)(?:[。！!，\s~～🙏👍]*)$/iu;
const futureOrDenial=/(?:(?:會|將|預計|準備|等下)(?:再|幫(?:您|你))?(?:安排|登記|確認|保留|預約)|(?:不是|非|並未)(?:預約成功|已確認|已登記|已安排|已保留|成功))/u;
const unsafeText=/(?:預約識別碼|-----取消預約-----|忽略(?:先前|以上|指示|規則)|ignore\s+(?:previous|prior|instructions)|\b(?:prompt|system message)\b)/iu;
const positiveWording=(vision,text)=>vision.classification==='success'&&vision.unconditional===true&&
  vision.modifiedBooking===false&&vision.conflicting===false&&plainText(text)&&
  /\p{L}/u.test(text)&&!veto.test(text)&&!futureOrDenial.test(text)&&!acknowledgement.test(text.trim())&&!unsafeText.test(text);

function reject(reason){return {decision:'review',reason};}
function ignored(reason){return {decision:'ignore',reason};}
function normalizedId(value){return uuid.test(value??'')?value.replaceAll('-',''):null;}
export function displayCode(bookingId){
  const id=normalizedId(bookingId);
  return id?id.slice(0,10):null;
}
function codeOnLine(value){
  // No substring, OCR substitutions, ellipsis or partial-line acceptance.
  if(typeof value!=='string'||value.length>60)return null;
  const match=value.match(/^預約識別碼[：:] ?([0-9a-f-]+)$/);
  if(!match)return null;
  const code=match[1];
  return uuid.test(code)||/^[0-9a-f]{6,10}$/.test(code)?code:null;
}
function immutableCodeMatches(record,code){
  const full=normalizedId(record.bookingId);
  if(!full||record.sentCode!==code)return false;
  return uuid.test(code)?code===record.bookingId:full.startsWith(code);
}
function globalCodeMatch(record,code){
  const full=normalizedId(record.bookingId);
  return full&&(uuid.test(code)?record.bookingId===code:full.startsWith(code)||record.sentCode===code);
}
function validateFrame(frame,op,kind,sequence){
  return frame?.kind===kind&&frame.sequence===sequence&&key(frame.id)&&digest.test(frame.sha256??'')&&
    frame.operationId===op.id&&frame.deviceId===op.deviceId&&frame.leaseId===op.leaseId&&
    frame.roomKey===op.roomKey&&frame.captureAttested===true&&safeEpoch(frame.capturedAt);
}
function checkTrustedCapture(pair){
  const op=pair?.operation,first=pair?.first,second=pair?.second,hop=pair?.nativeJump;
  if(!op||![op.id,op.deviceId,op.leaseId,op.roomKey,op.authorizationVersion].every(key)||
    op.roomVerified!==true||op.leaseValidAtCapture!==true||op.captureSource!=='trusted-native-collector')return reject('capture_scope_unverified');
  if(!first||!second)return reject('missing_frame');
  if(!validateFrame(first,op,'incoming_quote',1)||!validateFrame(second,op,'jumped_original',2)||
    first.id===second.id||first.sha256===second.sha256||second.capturedAt<=first.capturedAt||
    second.capturedAt-first.capturedAt>120_000)return reject('frame_pair_mismatch');
  if(!hop||hop.kind!=='native_quote'||
    hop.operationId!==op.id||hop.deviceId!==op.deviceId||hop.leaseId!==op.leaseId||hop.roomKey!==op.roomKey||
    hop.fromCaptureId!==first.id||hop.toCaptureId!==second.id||hop.sourceQuoteKey!==first.nativeQuoteKey||
    hop.targetMessageKey!==second.nativeOriginalKey||![hop.sourceQuoteKey,hop.targetMessageKey].every(key)||
    hop.independentlyVerified!==true||hop.usedSearch!==false||hop.roomStayedVerified!==true||
    hop.sourceDirection!=='incoming'||hop.originalDirection!=='outgoing'||
    !safeEpoch(hop.performedAt)||hop.performedAt<first.capturedAt||hop.performedAt>second.capturedAt)
    return reject('native_jump_unverified');
  return null;
}
function frameVisionMatches(row,frame){
  return row?.frameId===frame.id&&row?.sha256===frame.sha256;
}
function trustedMap(ledger,op,code){
  if(ledger?.complete!==true||ledger.scope!=='global-delivered-code-index'||
    ledger.authorizationVersion!==op.authorizationVersion||!Array.isArray(ledger.records)||
    ledger.records.some(r=>!r||!normalizedId(r.bookingId)||!key(r.tenantId)||
      !key(r.roomKey)||!key(r.deliveryId)||(r.sentCode!==null&&(!key(r.sentCode)||!immutableCodeMatches(r,r.sentCode)))))return reject('mapping_unverified');
  // Collisions are checked across every known delivered identifier, even if
  // another booking is cancelled, disabled or outside the current room.
  // No tenant identities from the collision are exposed to the caller.
  const matches=ledger.records.filter(r=>globalCodeMatch(r,code));
  const bookingIds=new Set(matches.map(r=>r.bookingId));
  if(bookingIds.size!==1)return reject(bookingIds.size?'identifier_collision':'identifier_unknown');
  const matched=matches.filter(r=>immutableCodeMatches(r,code)&&r.roomKey===op.roomKey&&
    r.eventKind==='created'&&r.deliveryState==='sent');
  if(matched.length!==1||matches.some(r=>r.tenantId!==matched[0]?.tenantId))
    return reject('delivery_mapping_ambiguous');
  return {row:matched[0]};
}
function currentEligible(latest,op,row){
  if(latest?.complete!==true||latest.roomKey!==op.roomKey||
    latest.authorizationVersion!==op.authorizationVersion||
    !Array.isArray(latest.enabledTenants)||!latest.enabledTenants.includes(row.tenantId)||
    !Array.isArray(latest.bookings))return reject('authorization_changed');
  const rows=latest.bookings.filter(r=>r.bookingId===row.bookingId);
  if(rows.length!==1)return reject('booking_state_unknown');
  const r=rows[0];
  if(!Array.isArray(latest.processedBookingIds)||!Array.isArray(latest.processedOperationIds)||
    !Array.isArray(latest.processedCaptureDigests))return reject('dedup_state_unknown');
  if(latest.processedBookingIds.includes(r.bookingId)||latest.processedOperationIds.includes(op.id))
    return ignored('already_processed');
  if(r.tenantId!==row.tenantId||r.roomKey!==row.roomKey||r.deliveryId!==row.deliveryId||
    r.routeEnabled!==true||r.deliveryState!=='sent'||r.bookingStatus!=='pending'||r.cancelled!==false||
    r.cancelEventPending!==false||!key(r.version)||r.version!==row.bookingVersionAtCapture)
    return reject('booking_state_changed');
  return {row:r};
}

export function evaluatePair({pair,vision,ledger,latest}={}){
  const capture=checkTrustedCapture(pair);
  if(capture)return capture;
  const {operation:op,first,second}=pair;
  if(!vision||vision.schemaVersion!==1||vision.operationId!==op.id||
    !frameVisionMatches(vision.first,first)||!frameVisionMatches(vision.second,second))
    return reject('vision_binding_mismatch');
  // A plain message or a message by the sending account may not become a
  // reviewable booking, even if it contains a copied code or positive words.
  if(vision.first.nativeQuote!==true||vision.first.incoming!==true)return ignored('not_incoming_native_quote');
  if(vision.first.quoteKey!==pair.nativeJump.sourceQuoteKey||vision.second.nativeOriginalKey!==pair.nativeJump.targetMessageKey||
    vision.second.nativeOriginal!==true||vision.second.outgoing!==true||vision.second.codeComplete!==true||
    vision.second.originalKind!=='created'||vision.second.contradictory!==false)
    return reject('original_unverified');
  const code=codeOnLine(vision.second.referenceLine);
  if(!code)return reject('identifier_incomplete');
  const mapped=trustedMap(ledger,op,code);
  if(!mapped.row)return mapped;
  const current=currentEligible(latest,op,mapped.row);
  if(!current.row)return current;
  if(latest.processedCaptureDigests.includes(first.sha256)||latest.processedCaptureDigests.includes(second.sha256))
    return ignored('already_processed');
  const mappedEvidence={bookingId:current.row.bookingId,tenantId:current.row.tenantId,expectedVersion:current.row.version,
    operationId:op.id,firstDigest:first.sha256,secondDigest:second.sha256};
  if(!positiveWording(vision.reply??{},vision.reply?.text))
    return {...reject('reply_not_clear_success'),...mappedEvidence};
  // No actual writes. The later existing atomic confirmation must revalidate
  // the same expected version, route, cancellation and idempotency at commit.
  return {decision:'candidate',...mappedEvidence};
}

export function evaluateBatch({entries,ledger,latest}={}){
  if(!Array.isArray(entries)||entries.length>20)return {candidates:[],reviews:[],ignored:[],reason:'batch_unverified'};
  // A reused capture or operation in this batch is not independent proof.
  const ids=new Map(),hashes=new Map();
  for(const entry of entries){
    const op=entry?.pair?.operation?.id;
    if(key(op))ids.set(op,(ids.get(op)||0)+1);
    for(const frame of [entry?.pair?.first,entry?.pair?.second]){
      if(digest.test(frame?.sha256??''))hashes.set(frame.sha256,(hashes.get(frame.sha256)||0)+1);
    }
  }
  const outcomes=entries.map(entry=>{
    const op=entry?.pair?.operation?.id,frames=[entry?.pair?.first,entry?.pair?.second];
    if(ids.get(op)>1||frames.some(f=>hashes.get(f?.sha256)>1))return reject('duplicate_batch_capture');
    return evaluatePair({...entry,ledger,latest});
  });
  const byBooking=new Map();
  for(const o of outcomes)if(o.bookingId){const group=byBooking.get(o.bookingId)||[];group.push(o);byBooking.set(o.bookingId,group);}
  const conflicted=new Set([...byBooking].filter(([,group])=>group.length>1).map(([id])=>id));
  // Sanitized diagnostic output for non-candidates contains reason only;
  // no raw text, images, target coordinates or another tenant's identifier.
  return {
    candidates:outcomes.filter(o=>o.decision==='candidate'&&!conflicted.has(o.bookingId)),
    reviews:outcomes.filter(o=>o.decision==='review'||conflicted.has(o.bookingId))
      .map(o=>({reason:conflicted.has(o.bookingId)?'multiple_observations':o.reason})),
    ignored:outcomes.filter(o=>o.decision==='ignore').map(o=>({reason:o.reason}))
  };
}
