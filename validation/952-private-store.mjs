// Offline PG17 adapter. No project client, storage credentials or public URLs.
// Only the trusted collector calls save. Browser input can request a read only.
import {createHash,randomUUID} from 'node:crypto';
import {redactFrame} from './952-private-frames.mjs';
import {captureProgress,captureVerified} from './952-dual-shot-prototype.mjs';

const opaque=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const receipt=(frame,op)=>({id:randomUUID(),frameId:frame.id,operationId:op.id,sha256:frame.sha256,
  private:true,redacted:true,stored:true});
const image=frame=>{
  const result=redactFrame(frame);
  if(!result || result.sha256!==frame.sha256 || result.image.rgb.length>1_500_000)return null;
  const {width,height,rgb}=result.image;
  return {width,height,bytes:Buffer.from(rgb)};
};
const pack=({width,height,bytes})=>({width,height,rgb:bytes.toString('base64')});

export function intactCrop(image,receipt){
  if(!image||!receipt?.private||!receipt?.stored||!receipt?.redacted||
      ![image.width,image.height].every(n=>Number.isInteger(n)&&n>0&&n<=8192)||
      typeof image.rgb!=='string'||image.rgb.length>2_000_000||
      image.rgb.length!==image.width*image.height*4)return false;
  const bytes=Buffer.from(image.rgb,'base64');
  return bytes.toString('base64')===image.rgb&&
    createHash('sha256').update('rgb:'+image.width+'x'+image.height+':').update(bytes).digest('hex')===receipt.sha256;
}

export function privatePairIdentity(pair){
  const {operation:op,first,second,nativeJump}=pair;
  const progress=captureProgress(pair);
  return digest([op.id,op.tenantId,op.roomKey,op.authorizationVersion,op.deviceId,op.leaseId,
      nativeJump?.eventId,nativeJump?.performedAt,first?.nativeQuoteKey,second?.nativeOriginalKey,
      first?.id,first?.capturedAt??pair.failures?.[0]?.at,first?.sha256,second?.id,second?.capturedAt,second?.sha256,progress.record]);
}

export async function privateReviewStore({db,now,retentionMs,access,retiredGrant=null}){
  if(!Number.isSafeInteger(retentionMs)||retentionMs<=0||!/^ci_booking_[a-f0-9]{32}$/.test(db.name)||
      (await db.query('select current_database() as name')).rows[0].name!==db.name)throw Error('DISPOSABLE_DB_REQUIRED');
  await db.exec(`create schema isolated_952;
    revoke all on schema isolated_952 from public,anon,authenticated,service_role;
    create table isolated_952.review (
      operation text primary key, tenant uuid not null, room text not null, auth_version text not null,
      captured bigint not null, expires bigint not null check (expires>captured),
      identity text not null, receipts jsonb not null, missing text check(missing in ('first','second')),
      first_image jsonb, second_image jsonb,
      check((missing is null and first_image is not null and second_image is not null)
        or (missing is not null and first_image is null and second_image is null))
    );
    create index review_scope on isolated_952.review(tenant,room,auth_version,captured desc,operation) include(expires,missing);
    create index review_expiry on isolated_952.review(expires);
    alter table isolated_952.review enable row level security;
    revoke all on isolated_952.review from public,anon,authenticated,service_role;`);
  function time(){
    const value=now();
    if(!Number.isSafeInteger(value)||value<0)throw Error('CLOCK_UNAVAILABLE');
    return value;
  }
  // Only an independent maintenance caller can delete. Reads synchronously
  // exclude expired rows even while the cleanup queue has a backlog.
  const purge=async()=> (await db.query(`delete from isolated_952.review where operation in
    (select operation from isolated_952.review where expires<=$1 order by expires,operation
      limit 100 for update skip locked)`,[time()])).rowCount;
  const inScope=(s,row)=>s?.enabled===true && s.tenantId===row.tenantId && s.roomKey===row.roomKey &&
    s.authorizationVersion===row.authorizationVersion;
  async function save(pair){
    const op=pair?.operation;
    if(!op||![op.id,op.roomKey,op.authorizationVersion].every(opaque))return null;
    const progress=captureProgress(pair);
    const incomplete=progress.state==='awaiting_record';
    if(!incomplete&&!captureVerified(pair))return null;
    const {first,second}=pair;
    const captured=first?.capturedAt??pair.failures?.[0]?.at,expires=captured+retentionMs;
    const last=incomplete?pair.failures.at(-1).at:second.capturedAt;
    if(!Number.isSafeInteger(captured)||!Number.isSafeInteger(expires)||time()<last||time()>=expires)return null;
    const a=!incomplete&&image(first),b=!incomplete&&image(second);
    if(!incomplete&&(!a||!b))return null;
    const identity=privatePairIdentity(pair);
    const receipts=incomplete?{incompleteReceipt:{id:randomUUID(),...progress.record,
      tenantId:op.tenantId,roomKey:op.roomKey,authorizationVersion:op.authorizationVersion,
      deviceId:op.deviceId,leaseId:op.leaseId,recordedAt:time(),source:'trusted-server-journal',recorded:true,retryPending:false}}
      :{first:receipt(first,op),second:receipt(second,op)};
    if(incomplete&&captureProgress({...pair,...receipts}).state!=='incomplete')return null;
    // Only permit the independently scoped collector to persist cropped pixels.
    const principal=await access({tenantId:op.tenantId,roomKey:op.roomKey});
    if(!inScope(principal,op)||principal.role!=='collector'||principal.active!==true||time()>=expires)return null;
    const revoked=new Error('COLLECTOR_SCOPE_CHANGED');
    return db.transaction(async tx=>{
      await tx.query(`insert into isolated_952.review
        (operation,tenant,room,auth_version,captured,expires,identity,receipts,missing,first_image,second_image)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(operation) do nothing`,
        [op.id,op.tenantId,op.roomKey,op.authorizationVersion,captured,expires,identity,receipts,
         incomplete?progress.record.slot:null,a?pack(a):null,b?pack(b):null]);
      const row=(await tx.query('select receipts from isolated_952.review where operation=$1 and identity=$2 and expires>$3',
        [op.id,identity,time()])).rows[0];
      const latest=await access({tenantId:op.tenantId,roomKey:op.roomKey});
      if(!inScope(latest,op)||latest.role!=='collector'||latest.active!==true||time()>=expires)throw revoked;
      return row?.receipts??null;
    }).catch(error=>{
      if(error===revoked)return null;
      throw error;
    });
  }
  // The adapter receives a trusted server-side snapshot. The browser can
  // choose one operation, never the room list or a grant revision.
  async function readableRooms(actor,tenantId){
    const principal=await access({actor,tenantId});
    if(principal?.role!=='root'||principal.active!==true||principal.enabled!==true||
      principal.tenantId!==tenantId)return null;
    const rooms=principal.rooms===undefined?[principal]:principal.rooms;
    if(!Array.isArray(rooms)||!rooms.length||rooms.length>20||
      !rooms.every(g=>g?.enabled===true&&g.active===true&&g.tenantId===tenantId&&
        opaque(g.roomKey)&&opaque(g.authorizationVersion))||
      new Set(rooms.map(g=>g.roomKey)).size!==rooms.length)return null;
    return rooms.map((g,i)=>({room:g.roomKey,version:g.authorizationVersion,ordinal:i+1}));
  }
  async function read({actor,tenantId,operationId=null}){
    if(!actor||(operationId!==null&&!opaque(operationId)))return null;
    const rooms=await readableRooms(actor,tenantId);
    if(!rooms)return null;
    // No native keys or actual grant versions in browser responses. Bind
    // both calls to the same ordered set. Any grant change invalidates it.
    const scope={tenantId,roomKey:digest([tenantId,rooms.map(g=>g.room)]),
      authorizationVersion:digest([tenantId,rooms])};
    const readAt=time();
    const args=[tenantId,JSON.stringify(rooms),readAt,readAt-retentionMs];
    if(operationId!==null)args.push(operationId);
    const grants='jsonb_to_recordset($2::jsonb) as g(room text,version text,ordinal integer)';
    const eligible='r.tenant=$1 and r.room=g.room and r.auth_version=g.version and r.expires>$3 and r.captured<=$3 and r.captured>$4';
    // Per-room top 20 is sufficient for the global top 20. Read at most
    // 20 x 20 matching metadata rows, never a fan-out of image requests.
    const sql=operationId===null?
      `select g.ordinal,x.operation,x.captured,x.expires,x.missing from ${grants}
        cross join lateral (select r.operation,r.captured,r.expires,r.missing
          from isolated_952.review r where ${eligible}
          order by r.captured desc,r.operation limit 20) x
        order by x.captured desc,x.operation limit 20`:
      `select g.ordinal,r.operation,r.captured,r.expires,r.missing,r.first_image,r.second_image,r.receipts
        from ${grants} join isolated_952.review r on ${eligible} where r.operation=$5`;
    const {rows}=await db.query(sql,args);
    const fresh=await readableRooms(actor,tenantId);
    if(!fresh||digest([tenantId,fresh])!==scope.authorizationVersion)return null;
    const live=rows.filter(row=>Number(row.expires)>time()&&Number(row.captured)<=time());
    const info=row=>({operationId:row.operation,roomNumber:row.ordinal,capturedAt:Number(row.captured),
      expiresAt:Number(row.expires),missing:row.missing});
    if(operationId===null)return {...scope,items:live.map(info)};
    if(live.length!==1)return null;
    if(!live[0].missing&&(!intactCrop(live[0].first_image,live[0].receipts.first)||
      !intactCrop(live[0].second_image,live[0].receipts.second)))return null;
    return {...scope,...info(live[0]),first:live[0].first_image,second:live[0].second_image};
  }
  // A retired grant can be erased without waiting for normal expiration.
  // Only the trusted maintenance boundary holds this callback. Keep its
  // tenant, room and *old* revision pinned when a replacement grant exists.
  async function purgeRetired({tenantId,roomKey,authorizationVersion}){
    if(![tenantId,roomKey,authorizationVersion].every(opaque))return 0;
    if(!retiredGrant)return 0;
    const retired=await retiredGrant({tenantId,roomKey,authorizationVersion});
    if(retired?.revoked!==true||retired.tenantId!==tenantId||retired.roomKey!==roomKey||
      retired.authorizationVersion!==authorizationVersion)return 0;
    return (await db.query(`delete from isolated_952.review where operation in
      (select operation from isolated_952.review where tenant=$1 and room=$2 and auth_version=$3
        order by captured desc,operation limit 100 for update skip locked)`,
      [tenantId,roomKey,authorizationVersion])).rowCount;
  }
  return {save,read,purge,purgeRetired};
}
