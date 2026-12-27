// #952 isolated decision helpers only. No storage, worker, HTTP or device path.
// Trusted, synchronous, locked server projections and injected capabilities
// ONLY. No such authorized protected authenticator or native witness in TEST.
// IDs below are private server references, never a room title, LINE UID, raw
// provider identifier, display code, or anything accepted from the client.
import {timingSafeEqual} from 'node:crypto';
import {relayHeading} from './display-reference.mjs';

const ids=['tenantId','bookingId','destinationId','jobId','reference','routeEpoch','authorityVersion',
  'recipientVersion','settingsVersion','deviceId','senderId','accountId','roomId','nativeId','taskId','version'];
const limits=['confirmUntil','grantUntil','routeUntil','memberUntil','retainUntil','sourceUntil'];
const instant=n=>Number.isSafeInteger(n)&&n>0;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)&&
  s!=='00000000-0000-0000-0000-000000000000';
const deadline=s=>Math.min(...limits.map(k=>s[k]));
function exactVersion(v){
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(v))return false;
  const t=v.slice(0,23)+'Z';
  return Number.isFinite(Date.parse(t))&&new Date(t).toISOString()===t;
}

function current(s,at){
  return s?.mode==='normal'&&s.eventKind==='created'&&s.enabled===true&&s.tenantActive===true&&
    s.sourceCurrent===true&&s.authorityCurrent===true&&
    s.contactAllowed===true&&s.dedicated===true&&s.routeCurrent===true&&s.recipientCurrent===true&&
    s.uniqueReference===true&&s.bookingStatus==='pending'&&s.cancellationPending===false&&
    s.cancelled===false&&s.confirmed===false&&s.notice==='absent'&&instant(at)&&
    instant(s.submittedAt)&&s.submittedAt<=at&&instant(s.grantFrom)&&s.grantFrom<=s.submittedAt&&
    limits.every(k=>instant(s[k])&&s[k]>at)&&ids.every(k=>uuid(s[k]))&&
    s.reference[14]==='4'&&/[89ab]/.test(s.reference[19])&&exactVersion(s.bookingVersion);
}
function owned(s,at){
  return current(s,at)&&uuid(s.leaseId)&&instant(s.leaseUntil)&&s.leaseUntil>at&&s.attempt==='none';
}
function first(s,at){
  // firstSubmission also requires no previous task, receipt, attempt or
  // binding under the row lock. An erased value does not restore this fact.
  return owned(s,at)&&s.status==='submitting'&&s.firstSubmission===true&&s.pendingWake===null;
}
function scope(s){
  const meta={domain:'normal-created-v1',bookingVersion:s.bookingVersion,submittedAt:s.submittedAt,
    grantFrom:s.grantFrom,expiresAt:deadline(s)};
  for(const k of ids)meta[k]=s[k];
  for(const k of limits)meta[k]=s[k];
  return Object.freeze(meta);
}
function unchanged(s,original){
  const next=scope(s);
  return Object.keys(original).every(k=>original[k]===next[k]);
}
function projection({tenantId,destinationId,routeEpoch,jobId,bookingId,reference,bookingVersion,
  version,submittedAt,expiresAt}){
  return Object.freeze({kind:'normal',tenantId,destinationId,routeEpoch,jobId,bookingId,reference,
    bookingVersion,version,submittedAt,expiresAt});
}

// Never trim, normalize, log or retain the exact text. Independent adapters
// receive separate short-lived buffers. Strings remain the caller's concern.
function sync(value){
  // A promise is never permission. Consume an accidental late rejection
  // without letting its result escape, even if the adapter is misconfigured.
  if(typeof value?.then!=='function')return value;
  Promise.resolve(value).then(v=>{if(v instanceof Uint8Array)v.fill(0);}).catch(()=>{});
  return null;
}
function withBody(meta,text,operation){
  const heading=relayHeading({eventKind:'created',replyReference:meta.reference});
  if(typeof text!=='string'||!text.isWellFormed()||!heading||!text.startsWith(heading+'預約日期：'))return null;
  const bytes=new TextEncoder().encode(text);
  try{return sync(operation(bytes));}finally{bytes.fill(0);}
}
const opaque=value=>value instanceof Uint8Array&&value.length===32&&value.some(x=>x!==0);
function verified(auth,meta,proof){
  if(!opaque(proof))return false;
  const copy=new Uint8Array(proof);
  try{return sync(auth.valid(meta,copy))===true;}finally{copy.fill(0);}
}
function intact(s,b){
  return b!=null&&Reflect.ownKeys(b).length===4&&
    ['version','submittedAt','expiresAt','proof'].every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(b,k)??{},'value'))&&
    b.version===s.version&&b.submittedAt===s.submittedAt&&b.expiresAt===deadline(s)&&opaque(b.proof);
}

// A pending value belongs solely to recording the very first provider task.
// A record alone never makes that task sent. Never retry the dispatch to get it.
export function prepareNormalSubmission(s,text,auth,at){
  try{
    if(!first(s,at))return null;
    const meta=scope(s);
    if(withBody(meta,text,b=>auth.sent(meta,b))!==true)return null;
    const proof=withBody(meta,text,b=>auth.seal(meta,b));
    try{
      if(!opaque(proof))return null;
      return submissionProposal(s,meta,auth,new Uint8Array(proof),at);
    }finally{if(proof instanceof Uint8Array)proof.fill(0);}
  }catch{return null;}
}
function submissionProposal(s,meta,auth,proof,at){
  const lease=s.leaseId,until=s.leaseUntil;
  let spent=false;
  function dispose(){spent=true;proof.fill(0);}
  function take(locked,t){
    if(spent)return null;
    spent=true;
    try{
      if(t<at||t>=until||s===locked||!first(locked,t)||lease!==locked.leaseId||!unchanged(locked,meta)||
        !verified(auth,meta,proof))return null;
      const {version,submittedAt,expiresAt}=meta;
      return Object.freeze({version,submittedAt,expiresAt,proof:new Uint8Array(proof)});
    }catch{return null;}finally{proof.fill(0);}
  }
  return Object.freeze({take,dispose});
}

function readable(s,b,auth,at){
  if(!owned(s,at)||s.status!=='sent'||s.firstSubmission!==false||!intact(s,b))return null;
  const meta=scope(s);
  return verified(auth,meta,b.proof)?meta:null;
}
// For scheduling only. Never returns the private proof or a confirmation.
export function normalProjection(s,b,auth,at){
  try{
    const meta=readable(s,b,auth,at);
    return meta?projection(meta):null;
  }catch{return null;}
}
export function planNormalWake(s,b,auth,at){
  try{
    if(!instant(at)||!instant(s.dueAt)||s.dueAt>at||s.pendingWake!==null||!instant(s.checkBudgetMs))return null;
    const origin=normalProjection(s,b,auth,at);
    return origin&&s.checkBudgetMs<origin.expiresAt-at?origin:null;
  }catch{return null;}
}

// Gate the exact quoted original separately from the native jump proof.
// Matching the original does not validate the reply's meaning, images,
// authority to write the booking, or the result of notifying its member.
export function prepareNormalQuote(s,b,replyId,text,auth,at){
  try{
    const meta=readable(s,b,auth,at);
    if(!meta||!uuid(replyId)||replyId===meta.nativeId||
       withBody(meta,text,data=>auth.quoted(meta,replyId,data))!==true)return null;
    const copy=new Uint8Array(b.proof);
    try{
      if(withBody(meta,text,data=>auth.matches(meta,copy,data))!==true)return null;
    }finally{copy.fill(0);}
    return quoteProposal(s,b,meta,replyId,auth,at);
  }catch{return null;}
}
function quoteProposal(s,b,meta,replyId,auth,at){
  const proof=new Uint8Array(b.proof);
  const lease=s.leaseId,until=s.leaseUntil;
  let spent=false;
  function dispose(){spent=true;proof.fill(0);}
  function take(locked,fresh,t){
    if(spent)return null;
    spent=true;
    try{
      if(locked===s||fresh===b||t<at||t>=until||!readable(locked,fresh,auth,t)||
        lease!==locked.leaseId||!unchanged(locked,meta)||!timingSafeEqual(proof,fresh.proof)||
        sync(auth.currentQuote(meta,replyId,t))!==true)return null;
      return projection(meta);
    }catch{return null;}finally{proof.fill(0);}
  }
  return Object.freeze({take,dispose});
}

// Called by the state change in the same transaction for its own row,
// independently of leases. Not an authorization check. The database owns
// disposal and the booking-wide attempt fence, including uncertain results.
export function normalRetention(s,b,at,auth){
  try{
    if(current(s,at)&&intact(s,b)&&s.firstSubmission===false&&
      ['running','sent'].includes(s.status)&&['none','in_flight'].includes(s.attempt)&&
      verified(auth,scope(s),b.proof))return 'keep';
  }catch{}
  return s?.attempt==='none'?'erase-and-release-unstarted':'erase-keep-fence';
}
