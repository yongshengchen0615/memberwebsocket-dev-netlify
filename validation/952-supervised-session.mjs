// Non-deployed TEST proposal. A protected launcher must independently pin
// the environment verifier and the operator's registered approval key.
// Never provision keys, DB clients, worker transports or identity from HTTP.
import { createHash, KeyObject, randomUUID, verify } from 'node:crypto';
import { oneTrial } from './952-one-trial.mjs';

const target = Object.freeze({
  project: 'bmwhojszsnxliekkhrka',
  release: '00db782b7d51683f6566b221d36e4719baf478bb',
  ledger: 508, relayVersion: 35,
});
const steps = {
  prepare: ['one-member-one-request', 'verified-entry', 'notification-eligible', 'reminders-off'],
  check: ['unchanged-member-and-draft', 'capture-window-open'],
  observe: ['continuous-witness', 'dedicated-oa', 'same-screen-original-and-native-quote', 'read-only'],
  confirm: ['same-witness-and-reply', 'one-observed-zero-confirmed', 'allow-one-confirmation-notice'],
  reconcile: ['read-only', 'same-request-and-recipient'],
  close: ['revoke-this-trial', 'verify-expiry-cleanup-scheduled'],
};
const publicPin = key => key instanceof KeyObject && key.type==='public' && key.asymmetricKeyType==='ed25519';

async function decision(key, request, record) {
  const bytes=Buffer.from(JSON.stringify(record));
  // Keep the verified bytes private. The adapter cannot rewrite the request
  // in place, approve a different scope, or return a blanket boolean.
  const signature=await request(Buffer.from(bytes));
  return Buffer.isBuffer(signature) && signature.length===64 && verify(null,bytes,key,signature);
}

export function supervisedSession({client,post,scope,hostKey,operatorKey,attest,decide}) {
  if (!publicPin(hostKey) || !publicPin(operatorKey) || hostKey.equals(operatorKey) ||
      !scope || ![client?.query,post,attest,decide].every(fn=>typeof fn==='function')) {
    throw Error('TRIAL_UNAVAILABLE');
  }
  const {actor,tenantId,destination,epoch,deviceId,recipient,oa,requestId}=scope;
  const locked=Object.freeze({actor,tenantId,destination,epoch,deviceId,recipient,oa,requestId});
  const sessionId=randomUUID();
  const query=client.query.bind(client);
  // The signer proves a deliberate decision. The existing DB remains
  // authoritative for active root membership and all booking permissions.
  async function authority() {
    const result=await query(`/* authority */ select
      current_user=session_user and current_user=pg_catalog.pg_get_userbyid(p.proowner)
      and exists(select 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
        where s.singleton and s.enabled and s.line_user_id=$1 and a.line_user_id=$1
        and a.role='admin' and a.status='active') as ok
      from pg_catalog.pg_proc p where p.oid=
        'platform_private.mobilerun_oa_prepare_capture(text,uuid,uuid,uuid,text,text)'::regprocedure`,[actor]);
    return result?.rows?.length===1 && result.rows[0].ok===true;
  }
  let fresh=()=>false, preSubmit=false;
  async function authorize(stage) {
    fresh=()=>false;
    if (!Object.hasOwn(steps,stage)) return false;
    try {
      const issuedAt=Date.now(), started=performance.now(), expiresAt=issuedAt+30_000;
      const valid=()=>Date.now()>=issuedAt && Date.now()<expiresAt && performance.now()-started<30_000;
      const challengeId=randomUUID();
      const scopeBinding=createHash('sha256')
        .update(JSON.stringify([sessionId,challengeId,...Object.values(locked)])).digest('hex');
      const common={...target,stage,sessionId,challengeId,issuedAt,expiresAt,scopeBinding};
      const requirements=['verified-test-host','private-owner-channel','pinned-worker','no-recording',
        'no-jump','cleanup-available',stage==='confirm'?'confirm-only-with-permit':'confirm-disabled'];
      if (!await decision(hostKey,attest,{purpose:'host',...common,requirements}) ||
          !valid() || !await authority() || !valid()) return false;
      if (!await decision(operatorKey,decide,{purpose:'operator',...common,scope:locked,requirements:steps[stage]}) ||
          !valid() || !await authority() || !valid()) return false;
      fresh=valid;
      preSubmit=stage==='check';
      return true;
    } catch {
      return false;
    }
  }
  // A delayed query cannot release a stale permit. If a write or transport
  // may already have started, oneTrial returns unknown and never retries.
  const requireFresh=()=>{ if (!fresh()) throw Error('TRIAL_UNAVAILABLE'); };
  return oneTrial({
    ...locked, authorize,
    client: {async query(text,values) {
      requireFresh();
      const result=await query(text,values);
      // Even a read-only reply can arrive too late to release the booking.
      // Preserve handles from mutating calls for explicit cleanup.
      if (preSubmit) requireFresh();
      return result;
    }},
    post(url,options) { requireFresh(); return post(url,options); },
  });
}
