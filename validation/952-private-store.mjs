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

export async function privateReviewStore({db,now,retentionMs,access}){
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
    create index review_scope on isolated_952.review(tenant,room,auth_version,captured desc);
    create index review_expiry on isolated_952.review(expires);
    alter table isolated_952.review enable row level security;
    revoke all on isolated_952.review from public,anon,authenticated,service_role;`);
  function time(){
    const value=now();
    if(!Number.isSafeInteger(value)||value<0)throw Error('CLOCK_UNAVAILABLE');
    return value;
  }
  const purge=async()=> (await db.query('delete from isolated_952.review where expires<=$1',[time()])).rowCount;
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
    return db.transaction(async tx=>{
      await tx.query(`insert into isolated_952.review
        (operation,tenant,room,auth_version,captured,expires,identity,receipts,missing,first_image,second_image)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(operation) do nothing`,
        [op.id,op.tenantId,op.roomKey,op.authorizationVersion,captured,expires,identity,receipts,
         incomplete?progress.record.slot:null,a?pack(a):null,b?pack(b):null]);
      const row=(await tx.query('select receipts from isolated_952.review where operation=$1 and identity=$2 and expires>$3',
        [op.id,identity,time()])).rows[0];
      return row?.receipts??null;
    });
  }
  async function read({actor,tenantId,operationId=null}){
    if(!actor||(operationId!==null&&!opaque(operationId)))return null;
    await purge();
    const principal=await access({actor,tenantId});
    if(principal?.role!=='root'||principal.active!==true||principal.enabled!==true||principal.tenantId!==tenantId||
      ![principal.roomKey,principal.authorizationVersion].every(opaque))return null;
    const args=[tenantId,principal.roomKey,principal.authorizationVersion,time()];
    if(operationId!==null)args.push(operationId);
    const rows=(await db.query(`select operation,captured,expires,missing
      ${operationId!==null?',first_image,second_image,receipts':''} from isolated_952.review
      where tenant=$1 and room=$2 and auth_version=$3 and expires>$4 and captured<=$4
      ${operationId!==null?'and operation=$5':''} order by captured desc,operation limit 20`,args)).rows;
    const fresh=await access({actor,tenantId});
    if(fresh?.role!=='root'||fresh.active!==true||!inScope(fresh,principal))return null;
    const scope={tenantId,roomKey:principal.roomKey,authorizationVersion:principal.authorizationVersion};
    const live=rows.filter(row=>Number(row.expires)>time()&&Number(row.captured)<=time());
    const info=row=>({operationId:row.operation,capturedAt:Number(row.captured),expiresAt:Number(row.expires),missing:row.missing});
    if(operationId===null)return {...scope,items:live.map(info)};
    if(live.length!==1)return null;
    if(!live[0].missing&&(!intactCrop(live[0].first_image,live[0].receipts.first)||
      !intactCrop(live[0].second_image,live[0].receipts.second)))return null;
    return {...scope,...info(live[0]),first:live[0].first_image,second:live[0].second_image};
  }
  return {save,read,purge};
}
