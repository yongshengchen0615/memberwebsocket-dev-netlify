// Non-deployed TEST operator adapter. No CLI, ambient credentials, raw
// result reporting, automatic retry, scheduling, device or switch controls.
// The host must supply an authenticated private owner connection (autocommit,
// no query/parameter logging), an independent approval for EACH stage and
// a pinned worker transport which adds its own authorization without logging.
// Without that protected host do not run a trial. See docs/mobilerun-952-operator.md.
const worker='https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay';
const release='00db782b7d51683f6566b221d36e4719baf478bb';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const user=x=>typeof x==='string'&&/^U[0-9a-f]{32}$/.test(x);
const stopped=()=>({state:'stopped'});

export function oneTrial({client,authorize,post,actor,tenantId,destination,epoch,deviceId,recipient,oa,requestId}){
 if(![tenantId,destination,epoch,deviceId].every(uuid)||!user(actor)||!user(recipient)||
    typeof oa!=='string'||!/^@[a-z0-9._-]{4,18}$/.test(oa)||typeof requestId!=='string'||
    !/^BOOK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)||
    ![client?.query,authorize,post].every(f=>typeof f==='function'))throw Error('TRIAL_UNAVAILABLE');

 // Only the canonical UUID-derived schema can become an identifier.
 const shop='business_'+tenantId.replaceAll('-','');
 let state='initial',busy=false,capture,armed,permit,attempted=false;
 async function query(text,values){
  const r=await client.query(text,values);
  if(r?.rows?.length!==1)throw Error('UNAVAILABLE');
  return r.rows[0];
 }
 async function allowed(stage){
  if(await authorize(stage)!==true)return false;
  const r=await query(`/* baseline */ select count(*)=508 and max(version)='20261227123300'
    and count(*) filter(where version='20261227123300' and source_sha=$1)=1
    and exists(select 1 from platform_private.tenants t where t.id=$2 and t.runtime_schema=$3)
    as ok from deployment_private.schema_releases`,[release,tenantId,shop]);
  return r.ok===true;
 }
 async function transition(from,stage,next,action){
  if(busy||state!==from)return stopped();
  busy=true;state='stopped';
  try{
   if(!await allowed(stage)||!await action())return stopped();
   state=next;
   return {state};
  }catch{
   state='unknown';return {state};
  }finally{busy=false;}
 }
 // Correlate only the original request and recipient. A provider acceptance
 // is deliberately separate from the member actually seeing a message.
 async function audit(){
  return query(`/* audit */ select
   b.status='pending' and b.confirmed_at is null and a.n=0 and o.n=0 as pending,
   b.status='confirmed' and b.confirmed_at is not null and a.n=1 and a.canonical
    and o.n=1 and o.correct as confirmed,
   o.n=1 and o.correct and o.accepted as accepted
   from ${shop}.bookings b join ${shop}.members m on m.id=b.member_id
   cross join lateral (select count(*) n,bool_and(actor_role='system' and result='success'
    and metadata->>'source'='line-quoted-reply') canonical from ${shop}.booking_audit_events
    where target_id=b.id::text and action='BOOKING_CONFIRMED') a
   cross join lateral (select count(*) n,bool_and(recipient=$2) correct,bool_and(accepted_at is not null) accepted
    from ${shop}.notice_outbox where booking_id=b.id and channel='member'
     and event_key like b.id::text||':confirmed:%') o
   where b.request_id=$1 and m.line_user_id=$2 and m.status='active' and not m.is_test_account`,
   [requestId,recipient]);
 }
 async function submit(expected){
  const response=await post(worker,{method:'POST',redirect:'error',cache:'no-store',
   headers:{'x-oa-trial-permit':permit},signal:AbortSignal.timeout(45000)});
  if(response?.status!==200||response.redirected)throw Error('NO_RESULT');
  const result=await response.json();
  if(!result||Object.keys(result).length!==2||result.matched!==1||result.confirmed!==expected)
   throw Error('RECONCILE');
  const evidence=await audit();
  if((expected?evidence.confirmed:evidence.pending)!==true)throw Error('RECONCILE');
  return true;
 }
 return Object.freeze({
  prepare:()=>transition('initial','prepare','prepared',async()=>{
   attempted=true;
   const row=await query(`/* prepare */ select platform_private.mobilerun_oa_prepare_capture($1,$2,$3,$4,$5,$6) handle`,
    [actor,tenantId,destination,epoch,requestId,recipient]);
   capture=row.handle;
   return uuid(capture);
  }),
  // Last local pre-submit check; this does not pause the clock or submit.
  check:()=>transition('prepared','check','ready-to-submit',async()=>{
   // Recheck the same live permissions at the last decision. A valid
   // capture alone outlives a paused lane or a changed membership.
   const r=await query(`/* valid */ select max(c.armed_at)::text armed
    from platform_private.mobilerun_oa_capture c
    join platform_private.tenants t on t.id=c.tenant_id
    join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
    where c.permit=$1 and c.tenant_id=$2 and c.destination_id=$3 and c.epoch=$4
     and c.expires_at>clock_timestamp() and c.request_binding=sha256(convert_to(c.salt::text||$5,'UTF8'))
     and c.recipient=sha256(convert_to(c.salt::text||$6,'UTF8'))
     and c.principal=sha256(convert_to(c.salt::text||$7,'UTF8'))
     and t.runtime_schema=$8 and t.status='active' and t.features->'booking'='true'::jsonb and l.enabled
     and (t.access_revoked_before is null or t.access_revoked_before<c.armed_at)
     and (t.expires_at is null or t.expires_at>clock_timestamp())
     and (select count(*) from platform_private.mobilerun_destination_targets(t.id))=1
     and exists(select 1 from platform_private.mobilerun_destination_targets(t.id) d
       where d.destination_id=c.destination_id and d.route_epoch=c.epoch and d.route_mode='dedicated'
       and not exists(select 1 from platform_private.mobilerun_destination_bindings other
         where other.active and other.id<>d.destination_id and other.chat_name=d.chat_name))
     and platform_private.mobilerun_current_contact_grant(t.id,c.destination_id,c.epoch,null,clock_timestamp())
     and exists(select 1 from ${shop}.members where line_user_id=$6 and status='active' and is_test_account is false)
     and not exists(select 1 from ${shop}.bookings where request_id=$5)`,
    [capture,tenantId,destination,epoch,requestId,recipient,actor,shop]);
   armed=r.armed;
   return typeof armed==='string'&&armed.length>0;
  }),
  observe:()=>transition('ready-to-submit','observe','observed',async()=>{
   // The owner authorizes only after directly witnessing the original and
   // the manual quote in the dedicated 1:1. No lookup by name or short code.
   const r=await query(`/* observe */ select case when count(*)=1 then
    platform_private.mobilerun_oa_witness($1,$2,$3,$4,$5,$6,array_agg(j.id),$7) end handle
    from platform_private.mobilerun_booking_relay_jobs j
    join ${shop}.bookings b on b.id=j.booking_id
    join ${shop}.members m on m.id=b.member_id
    where j.tenant_id=$3 and j.destination_id=$4 and j.route_epoch=$5
     and j.status='sent' and j.event_kind='created' and j.route_mode='dedicated'
     and j.submission_binding is not null and b.request_id=$8 and b.created_at>=$9::timestamptz
     and b.status='pending' and b.reminder_enabled is false
     and m.line_user_id=$7 and m.status='active' and m.is_test_account is false`,
    [actor,deviceId,tenantId,destination,epoch,oa,recipient,requestId,armed]);
   if(!uuid(r.handle))return false;
   permit=r.handle;
   return submit(0);
  }),
  confirm:()=>transition('observed','confirm','confirmed',async()=>{
   const r=await query('/* confirm */ select platform_private.mobilerun_oa_approve($1,$2,$3,$4) handle',
    [actor,permit,oa,recipient]);
   if(!uuid(r.handle)||r.handle===permit)return false;
   permit=r.handle;
   return submit(1);
  }),
  async reconcile(){
   if(busy||!attempted||state==='closed')return stopped();
   busy=true;
   try{
    if(!await allowed('reconcile'))return stopped();
    const r=await audit();
    if(r.confirmed===true)return {state:'confirmed',accepted:r.accepted===true};
    return r.pending===true?{state:'pending'}:{state:'unknown'};
   }catch{return {state:'unknown'};}finally{busy=false;}
  },
  async close(){
   if(busy||state==='closed')return stopped();
   busy=true;state='stopped';
   try{
    if(!await allowed('close'))return stopped();
    // Never guess or claim a successor permit. A bound capture may have
    // rotated during enqueue. Check the same owner, request and clock.
    if(uuid(capture))await query(`/* disarm */ select coalesce((select
     platform_private.mobilerun_oa_disarm_capture($1,c.permit)
     from platform_private.mobilerun_oa_capture c
     where c.tenant_id=$2 and c.destination_id=$3 and c.epoch=$4
      and c.principal=sha256(convert_to(c.salt::text||$1,'UTF8'))
      and c.recipient=sha256(convert_to(c.salt::text||$5,'UTF8'))
      and (c.permit=$6 or (c.armed_at=$7::timestamptz and exists(
       select 1 from ${shop}.bookings b where b.id=c.booking_id and b.request_id=$8)))),false) ok`,
     [actor,tenantId,destination,epoch,recipient,capture,armed??null,requestId]);
    if(uuid(permit))await query('/* revoke */ select platform_private.mobilerun_oa_revoke($1,$2,$3) ok',
     [actor,permit,deviceId]);
    const result=await query(`/* closed */ select
     not exists(select 1 from platform_private.mobilerun_oa_capture c where c.tenant_id=$1 and
      (c.request_binding=sha256(convert_to(c.salt::text||$2,'UTF8')) or
       exists(select 1 from ${shop}.bookings b where b.id=c.booking_id and b.request_id=$2)))
     and not exists(select 1 from platform_private.mobilerun_oa_trials where device=$3) ok`,
     [tenantId,requestId,deviceId]);
    if(result.ok!==true)throw Error('RECONCILE');
    state='closed';return {state};
   }catch{return {state:'unknown'};}
   finally{busy=false;}
  }
 });
}
