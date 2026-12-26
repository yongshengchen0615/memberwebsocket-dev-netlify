// #952 offline contract for ONE prospective delivery and its related events.
// Input is a synthetic server snapshot AFTER signature, scope and authorization
// checks. It is never a raw request or a model result. No application imports,
// persistence, device access, jump authorization, semantic verdict or action.
import {isDeepStrictEqual as equal} from 'node:util';
import {displayCode} from './952-dual-shot-prototype.mjs';

const review=reason=>({decision:'review',reason});
const key=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const version=value=>typeof value==='string' && /^[A-Za-z0-9_:.+ -]{1,160}$/.test(value) && value.trim()===value;
const user=value=>typeof value==='string' && /^U[0-9a-f]{32}$/.test(value);
const time=value=>Number.isSafeInteger(value) && value>=0;
const single=rows=>Array.isArray(rows) && rows.length===1 ? rows[0] : null;

function currentScope(input) {
  const scope=input?.scope;
  if(!scope || input.complete!==true || input.authorized!==true || input.consumed!==false ||
      ![input.now,input.validFrom,input.validUntil].every(time) ||
      input.now<input.validFrom || input.now>=input.validUntil)return false;
  return [scope.tenantId,scope.channelId,scope.destinationId,scope.routeEpoch].every(key) &&
    version(scope.authorizationVersion) &&
    user(scope.destination) && user(scope.senderId) && scope.destination!==scope.senderId &&
    typeof scope.roomId==='string' && (
      (scope.roomType==='group' && /^C[0-9a-f]{32}$/.test(scope.roomId)) ||
      (scope.roomType==='room' && /^R[0-9a-f]{32}$/.test(scope.roomId)));
}

// A shared channel, exact body and timing alone cannot rule out manual paste.
// This attestation is a fixture for an independently verified device-to-message
// binding. Neither the existing task result nor LINE webhooks supply it.
function boundDelivery(input,delivery) {
  const {attestation,scope}=input, target=delivery?.target;
  return target && [target.deliveryId,target.providerTaskId,target.deviceId,target.leaseId,
    target.bookingId].every(key) && version(target.bookingVersion) && displayCode(target.replyReference)!==null &&
    delivery.status==='sent' && delivery.eventKind==='created' && equal(delivery.scope,scope) &&
    time(delivery.submittedAt) && time(delivery.sentAt) &&
    input.validFrom<=delivery.submittedAt && delivery.submittedAt<=delivery.sentAt && delivery.sentAt<=input.now &&
    attestation?.source==='synthetic-device-send' && attestation.verified===true &&
    attestation.manualPasteExcluded===true && key(attestation.messageId) &&
    equal(attestation.scope,scope) && equal(attestation.target,target);
}

// Events must be the complete related history including withdrawals. Fail
// closed on any withdrawal, unrelated or conflicting event. Exact re-delivery
// may arrive first and only changes the transport's isRedelivery flag.
function relatedEvents(input) {
  const {scope,events}=input;
  if(!Array.isArray(events))return null;
  const byEvent=new Map();
  for(const envelope of events) {
    const event=envelope?.event, source=event?.source, message=event?.message;
    if(envelope?.signatureVerified!==true || !equal(envelope.scope,scope) ||
        envelope.destination!==scope.destination || event?.type!=='message' || event.mode!=='active' ||
        !key(event.webhookEventId) || !time(event.timestamp) || event.timestamp<input.validFrom ||
        event.timestamp>input.now || typeof event.deliveryContext?.isRedelivery!=='boolean' ||
        source?.type!==scope.roomType || source[scope.roomType+'Id']!==scope.roomId ||
        Object.hasOwn(source,scope.roomType==='group'?'roomId':'groupId') || !user(source.userId) ||
        message?.type!=='text' || !key(message.id) || typeof message.text!=='string' ||
        !message.text.trim())return null;
    const normalized={...event,deliveryContext:{...event.deliveryContext,isRedelivery:false}};
    if(byEvent.has(event.webhookEventId) && !equal(byEvent.get(event.webhookEventId),normalized))return null;
    byEvent.set(event.webhookEventId,normalized);
    if(byEvent.size>2)return null;
  }
  if(byEvent.size!==2)return null;
  const [original,reply]=[...byEvent.values()].sort((a,b)=>a.timestamp-b.timestamp);
  if(original.timestamp>=reply.timestamp || original.source.userId!==scope.senderId ||
      reply.source.userId===scope.senderId || reply.source.userId===scope.destination ||
      original.message.id===reply.message.id ||
      Object.hasOwn(original.message,'quotedMessageId') ||
      reply.message.quotedMessageId!==original.message.id)return null;
  return {original,reply};
}

// Compare the original webhook body before projecting just the observed code.
// Never regenerate a missing code from a UUID or from a later quoted reply.
function observedCode(text,delivery,lookup) {
  if(text!==delivery.expectedText || text.length>4200)return null;
  const lines=text.split('\n').filter(line=>/^預約識別碼[：:]/.test(line));
  const observed=single(lines)?.match(/^預約識別碼[：:] ?([0-9a-f-]+)$/)?.[1];
  const {bookingId,replyReference}=delivery.target;
  if(!observed || !(observed===replyReference ||
      (/^[0-9a-f]{6,10}$/.test(observed) && displayCode(replyReference).startsWith(observed))))return null;
  // The global event lookup must include cancelled and inactive merchants,
  // independent of the number of destination deliveries for that one event.
  if(lookup?.scope!=='global-created-events' || lookup.complete!==true || lookup.code!==observed)return null;
  const match=single(lookup.matches);
  return match?.replyReference===replyReference && match.bookingId===bookingId &&
    match.tenantId===delivery.scope.tenantId ? observed : null;
}

export function inspectSyntheticNativeSource(input) {
  if(!currentScope(input))return review('scope_unverified');
  const delivery=single(input.deliveries);
  if(!boundDelivery(input,delivery))return review('delivery_unverified');
  const events=relatedEvents(input);
  if(!events)return review('event_unverified');
  const {original,reply}=events;
  if(original.message.id!==input.attestation.messageId || original.timestamp<delivery.submittedAt ||
      original.timestamp>delivery.sentAt)return review('delivery_unverified');
  const sentCode=observedCode(original.message.text,delivery,input.lookup);
  if(!sentCode)return review('reference_unverified');
  // A quote relation cannot satisfy captureVerified(). Even a full match stays
  // pending and reveals no message, sender, room, credential, or merchant.
  return {...review('native_jump_unverified'),relation:{
    deliveryId:delivery.target.deliveryId,nativeOriginalKey:original.message.id,
    nativeQuoteKey:reply.message.id,sentCode
  }};
}
