// Only for the repository's disposable PostgreSQL fixture. No live capability,
// provider or public API. The caller supplies an operation locator, never a
// booking, merchant, delivery index, model verdict, schema or receipt content.
import {isDeepStrictEqual} from 'node:util';
import {evaluateBatch} from './952-dual-shot-prototype.mjs';
import {privatePairIdentity,intactCrop} from './952-private-store.mjs';

const canonicalReference=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function syntheticReferenceQuery(code,reference) {
  if(typeof code!=='string'||typeof reference!=='string'||!canonicalReference.test(reference))return null;
  const full=canonicalReference.test(code);
  if(!full&&!/^[0-9a-f]{6,10}$/.test(code))return null;
  // PostgreSQL orders UUIDs bytewise and accepts the 32 hex digits without
  // separators. Inclusive bounds also cover an all-f prefix, with no carry.
  // The complete canonical form has identical endpoints. A second hit proves
  // ambiguity, irrespective of merchant, room, current grants or booking state.
  const lower=full?code:code.padEnd(32,'0');
  const upper=full?code:code.padEnd(32,'f');
  return {text:`
    select count(*)=1 and bool_and(reply_reference=$3::uuid) as unique_target
    from (
      select reply_reference from platform_private.mobilerun_dispatch_events
      where event_kind='created' and reply_reference is not null
        and reply_reference between $1::uuid and $2::uuid
      order by reply_reference limit 2
    ) matches`,args:[lower,upper,reference]};
}

async function lockOperation(tx, operationId) {
  // Existing #895 enqueue, outcome and configuration writers take this mutex.
  // Use NOWAIT for merchant and booking rows so a cancellation writer wins.
  const fence=await tx.query('select pg_try_advisory_xact_lock(1936588913,1) as acquired');
  if (!fence.rows[0].acquired) return null;
  // No projected phone, chat name, message text or rendered booking payload.
  // A successful relay records neither a native LINE message key nor the exact
  // displayed code. Both must be present in an independent dispatch receipt.
  const proof=await tx.query(`
    select j.tenant_id, j.booking_id, j.id as delivery_id, j.booking_version::text as version,
      e.reply_reference, r.sent_code, r.native_room, r.original_key,
      c.observations, ev.first_image, ev.second_image, ev.receipts, ev.captured, ev.identity, c.authorization_version, c.device_id, c.lease_id, shop.runtime_schema
    from synthetic_952.captures c
    join isolated_952.review ev on ev.operation=c.operation_id and ev.tenant=c.tenant_id
      and ev.room=c.native_room and ev.auth_version=c.authorization_version and ev.missing is null
      and ev.expires>extract(epoch from clock_timestamp())*1000
    join synthetic_952.dispatch_receipts r
      on r.native_room=c.native_room and r.original_key=c.original_key
      and r.tenant_id=c.tenant_id and r.destination_id=c.destination_id
      and r.route_epoch=c.route_epoch and r.device_id=c.device_id
    join platform_private.mobilerun_booking_relay_jobs j
      on j.id=r.job_id and j.provider_task_id=r.provider_task_id
      and j.tenant_id=r.tenant_id and j.destination_id=r.destination_id
      and j.route_epoch=r.route_epoch and j.booking_id=r.booking_id and j.booking_version=r.booking_version
    join platform_private.mobilerun_dispatch_events e
      on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
      and e.reply_reference=r.reply_reference
    join platform_private.tenants shop on shop.id=j.tenant_id
    join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=shop.id and l.enabled
    join platform_private.mobilerun_route_modes m
      on m.tenant_id=shop.id and m.mode='dedicated' and m.epoch=j.route_epoch
    join platform_private.mobilerun_destination_lists d on d.tenant_id=shop.id
    join platform_private.mobilerun_destination_bindings b
      on b.id=j.destination_id and b.list_id=d.id and b.active and b.chat_name=j.chat_name
    join platform_private.mobilerun_contact_grants g
      on g.tenant_id=shop.id and g.route_epoch=m.epoch and g.destination_id=b.id
      and g.granted_at=c.granted_at and g.expires_at=c.grant_expires_at
    where c.operation_id=$1 and c.verified and r.verified and r.sent_code is not null
      and ev.captured>=extract(epoch from j.updated_at)*1000
      and c.captured_at>=j.updated_at and c.captured_at<=clock_timestamp() and c.expires_at>clock_timestamp()
      and j.event_kind='created' and j.route_mode='dedicated' and j.status='sent'
      and j.failure_reason is null and not j.acceptance_only
      and shop.status='active' and (shop.expires_at is null or shop.expires_at>clock_timestamp())
      and shop.runtime_schema='business_'||replace(shop.id::text,'-','')
      and platform_private.mobilerun_current_contact_grant(shop.id,b.id,m.epoch,j.booking_id,j.created_at)
      and not exists (select 1 from platform_private.mobilerun_dispatch_events cancel
        where cancel.tenant_id=j.tenant_id and cancel.booking_id=j.booking_id and cancel.event_kind='cancelled')
      and not exists (select 1 from synthetic_952.consumed k
        where k.operation_id=c.operation_id or (k.tenant_id=j.tenant_id and k.booking_id=j.booking_id))
    for share of c,ev,r,j,e,shop,l,m,d,b,g nowait`,[operationId]);
  if (proof.rowCount!==1) return null;
  const row=proof.rows[0];
  const {observations,tenant_id:tenantId,booking_id:bookingId,delivery_id:deliveryId,version,
    runtime_schema:schema,native_room:roomKey,authorization_version:authorizationVersion,sent_code:code}=row;
  if (!/^business_[a-f0-9]{32}$/.test(schema)||!Array.isArray(observations))return null;
  const selected=observations.filter(o=>o?.pair?.operation?.id===operationId);
  if (selected.length!==1) return null;
  const pair=selected[0].pair;
  if (!intactCrop(row.first_image,row.receipts.first)||!intactCrop(row.second_image,row.receipts.second))return null;
  if (pair.first?.capturedAt!==Number(row.captured)||privatePairIdentity(pair)!==row.identity||
      !isDeepStrictEqual({first:pair.first?.receipt,second:pair.second?.receipt},row.receipts))return null;
  if (pair.operation.deviceId!==row.device_id||pair.operation.leaseId!==row.lease_id||
    pair.second?.nativeOriginalKey!==row.original_key||pair.operation.tenantId!==tenantId||
    pair.operation.roomKey!==roomKey||pair.operation.authorizationVersion!==authorizationVersion)return null;

  // Resolve this code globally in the original event table *before*
  // applying eligibility. A cancelled, inactive or other-merchant collision
  // still blocks the match. No other tenant's identifiers leave PostgreSQL.
  const query=syntheticReferenceQuery(code,row.reply_reference);
  if (!query) return null;
  const mapping=await tx.query(query.text,query.args);
  if (!mapping.rows[0].unique_target) return null;
  const booking=await tx.query(`
    select admin_note from ${schema}.bookings where id=$1 and updated_at=$2::timestamptz
      and status='pending' and contact_source='member' and member_id is not null
      and receipt_submission_id is null and left(request_id,5)='BOOK-'
      and start_at>timezone('Asia/Taipei',clock_timestamp())
      and (cancellation_requested_at is null or cancellation_reviewed_at is not null)
    for update nowait`,[bookingId,version]);
  if (booking.rowCount!==1)return null;
  const delivery={tenantId,bookingId,deliveryId,roomKey,deliveryState:'sent'};
  // The SQL anti-collision check and UNIQUE(native_room,original_key) prove the
  // scope for this operation only. Never evaluate other codes from this projection.
  const {candidates}=evaluateBatch({
    entries:observations,
    ledger:{complete:true,scope:'global-delivered-code-index',records:[{...delivery,eventKind:'created',
      replyReference:row.reply_reference,sentCode:code,nativeOriginalKey:row.original_key,bookingVersionAtCapture:version}]},
    latest:{complete:true,routes:[{tenantId,roomKey,authorizationVersion,enabled:true}],
      bookings:[{...delivery,routeEnabled:true,version,bookingStatus:'pending',cancelled:false,cancelEventPending:false}],
      processedOperationIds:[],processedBookingIds:[],processedCaptureDigests:[]}
  });
  const candidate=candidates.find(c=>c.operationId===operationId);
  if (!candidate)return null;
  const used=await tx.query('select 1 from synthetic_952.consumed where digests && array[$1,$2]::text[] limit 1',
    [candidate.firstDigest,candidate.secondDigest]);
  return used.rowCount?null:{candidate,schema,note:booking.rows[0].admin_note};
}

// In this isolated test, expected is the previously resolved candidate.
// The same transaction reloads every proof, checks its current version and
// consumes the operation with the original booking writer + its notice trigger.
export async function resolveSyntheticDelivery(db, operationId, expected=null) {
  if (!/^ci_booking_[0-9a-f]{32}$/.test(db?.name)||typeof operationId!=='string'||!operationId)return null;
  try{
    return await db.transaction(async tx=>{
      if ((await tx.query('select current_database() as name')).rows[0].name!==db.name)return null;
      const checked=await lockOperation(tx,operationId);
      if (!checked)return null;
      const {candidate,schema,note}=checked;
      if (expected===null)return candidate;
      if (!isDeepStrictEqual(candidate,expected))return null;
      await tx.query(`insert into synthetic_952.consumed(operation_id,tenant_id,booking_id,digests)
        values($1,$2,$3,array[$4,$5]::text[])`,
        [operationId,candidate.tenantId,candidate.bookingId,candidate.firstDigest,candidate.secondDigest]);
      await tx.query("select platform_private.confirm_authorized_merchant_booking($1,'system:line-quoted-reply',$2,$3,$4,null)",
        [schema,candidate.bookingId,candidate.expectedVersion,note??'']);
      return candidate;
    });
  }catch(error){
    if(error.code==='55P03')return null;
    throw error;
  }
}
