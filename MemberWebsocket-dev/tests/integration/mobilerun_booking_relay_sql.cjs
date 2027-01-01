const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261217201700_mobilerun_booking_relay_queue.sql'),'utf8');
const cancelSql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261218001500_mobilerun_cancel_request_snapshot.sql'),'utf8');
const routingSql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261218030128_mobilerun_destination_routes.sql'),'utf8');
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002';
const first='20000000-0000-4000-8000-000000000001',second='20000000-0000-4000-8000-000000000002',third='20000000-0000-4000-8000-000000000003';
// A recorded category of provider disagreement, reproduced with synthetic
// native LINE rows and exact real SQL-backed authorization at every read.
async function inspectDirectionDisputedQuote(entry,reference,wording,authorize,timeline=null) {
 const {mobilerunPhone}=await import('../../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId=crypto.randomUUID(),PKG='jp.naver.line.android';
 const originalText='預約日期：2099-01-01\n預約時間：09:30\n預約識別碼：'+reference;
 const native=(id,text,[left,top,right,bottom],children=[])=>({packageName:PKG,resourceId:PKG+':id/'+id,text,className:'android.widget.TextView',
   boundsInScreen:{left,top,right,bottom},isVisibleToUser:true,isEnabled:true,isClickable:true,children});
 const original=native('chat_ui_row_text_message','',[460,185,1040,540],[native('chat_ui_message_text',originalText,[480,190,1020,535])]);
 const quoted=native('chat_ui_row_text_message','',[110,600,565,930],[
  native('chat_ui_replied_original','',[140,630,530,810],[native('chat_ui_content_text',originalText,[150,640,515,800])]),
  native('chat_ui_message_text',wording,[140,830,530,915])]);
 const nativeScreen={phone_state:{packageName:PKG,keyboardVisible:false,isEditable:false},device_context:{screen_bounds:{width:1080,height:2400}},
  a11y_tree:{children:[native('header_title',entry.chat,[100,75,900,170]),original,quoted]}};
 if(timeline){
  const content=ref=>originalText.replace(reference,ref);
  const rows=timeline.map(([kind,ref,reply],i)=>{
   const y=180+i*205;
   if(kind==='image')return native('chat_ui_row_image_message','',[110,y,530,y+185]);
   if(kind==='original')return native('chat_ui_row_text_message','',[460,y,1040,y+190],[
    native('chat_ui_message_text',content(ref),[480,y+5,1020,y+185])]);
   const quote=kind==='quote'?[native('chat_ui_replied_original','',[140,y+5,530,y+115],[
    native('chat_ui_content_text',content(ref),[150,y+10,515,y+110])])]:[];
   return native('chat_ui_row_text_message','',[110,y,565,y+190],[
    ...quote,native('chat_ui_message_text',reply,[140,y+120,530,y+185])]);
  });
  nativeScreen.a11y_tree.children.splice(1,2,...rows);
 }
 let reads=0,authorized=0;
 const phone=mobilerunPhone({key:'synthetic-only',deviceId,authorizeReplyScan:async candidate=>{
   authorized++;assert.equal(candidate.dispatchLease,entry.dispatchLease);return await authorize(candidate)===true;
  },fetchImpl:async(url,opts)=>{
   assert.equal(opts.method,'GET','direction dispute must never cause a native tap or send');
   if(url.endsWith('/tasks/'+entry.taskId))return Response.json({task:{id:entry.taskId,deviceId,status:'completed',terminal:true,output:{
      outcome:'observed',chat:entry.chat,chatUnique:true,observations:[{reference,quoteObserved:true,inbound:true,originalCreated:true,
      replyText:wording,classification:'success',anchor:{jumpAction:'native_quote',chatAfterJump:entry.chat,originalOutgoing:false,originalReferenceLine:'預約識別碼：'+reference}}]}}});
   if(url.endsWith('/ui-state')){reads++;return Response.json(nativeScreen);}
   return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
  }});
 const observed=await phone.inspectReplyScan(entry);
 assert.equal(reads,2);assert.ok(authorized>=5);
 assert.deepEqual(observed.candidates,[reference]);
 assert.deepEqual(observed.review,[]);
 assert.deepEqual(observed.nativeReview,{reference,decision:'success',text:wording});
 return observed;
}
test('relay SQL: queue does not lose an arrival or duplicate a claim around shutdown',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase,idle_since) values($1,true,'owned',now()-interval '2 minutes'),($2,false,'off',null)",[A,B]);
  const enqueue=(tenant,booking)=>get('select platform_private.mobilerun_relay_enqueue($1,$2,now()) v',[tenant,booking]);
  const claim=lease=>get('select platform_private.mobilerun_relay_claim($1,$2) v',[A,lease]);
  const stop=lease=>get('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,lease]);
  assert.equal(await enqueue(B,first),false);
  assert.equal(await enqueue(A,first),true);
  assert.equal(await enqueue(A,first),false);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  assert.ok(lease);
  assert.equal(await get('select platform_private.mobilerun_relay_acquire($1) v',[A]),null);
  assert.equal(await claim(B),null);
  const owned=await claim(lease);
  assert.ok(owned);
  assert.equal(await claim(lease),null);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await stop(lease),false,'sending counts as work');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[owned]);
  assert.equal(await stop(lease),true);
  assert.equal(await enqueue(A,second),true,'late arrival after stop reservation remains pending');
  assert.equal(await claim(lease),null,'do not send while the phone is stopping');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where status='queued'"),1);
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_relay_enqueue(uuid,uuid,timestamptz,text)','execute') v"),false);
 }finally{await db.close();}
});

test('relay SQL: only an empty idle lane may stop, and a late arrival waits for confirmed power-off',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1)',[A]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)",[A]);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  const laneCall=(fn,...args)=>get('select platform_private.mobilerun_relay_'+fn+'('+[A,lease,...args].map((_,i)=>'$'+(i+1)).join(',')+') v',[A,lease,...args]);
  const enqueue=booking=>get('select platform_private.mobilerun_relay_enqueue($1,$2,now()) v',[A,booking]);
  assert.equal(await laneCall('reserve_start'),false,'an empty queue must not boot the phone');
  assert.equal(await enqueue(first),true);
  assert.equal(await laneCall('reserve_start'),true);
  assert.equal(await laneCall('reserve_start'),false,'start reservation cannot be reused');
  assert.equal(await laneCall('claim'),null);
  assert.equal(await laneCall('reconcile_device','ready'),true);
  const job=await laneCall('claim');
  assert.ok(job);
  assert.equal(await laneCall('reserve_stop'),false);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[job]);
  assert.equal(await laneCall('mark_idle'),true);
  assert.equal(await laneCall('reserve_stop'),false,'initial idle grace is not skipped');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await laneCall('reserve_stop'),true);
  assert.equal(await enqueue(second),true);
  assert.equal(await laneCall('reconcile_device','ready'),false,'the phone cannot be reclaimed while shutdown is pending');
  assert.equal(await laneCall('reserve_start'),false);
  assert.equal(await laneCall('claim'),null);
  assert.equal(await laneCall('reconcile_device','stopped'),true);
  assert.equal(await laneCall('reserve_start'),true);
 }finally{await db.close();}
});

test('actual member audit → queued booking → scoped payload → one durable provider receipt',async()=>{
 const db=new PGlite();
 const schema='business_0870f970075f444dba5388374ffc2706';
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);
   create schema ${schema};
   create table ${schema}.bookings(id uuid primary key, updated_at timestamptz, contact_source text,
    status text,start_at timestamp,party_size int,technician_id uuid,member_id uuid,service_recipient_member_id uuid);
   create table ${schema}.booking_technicians(id uuid,name text);
   create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
   create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.members(id uuid,salutation text,phone text,surname text);
   create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
  await db.query("insert into platform_private.tenants values ($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61'),($3,null,'other')",[A,schema,B]);
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  const run=(action,lease=null,id=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[A,action,lease,id,value]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values ($1,true),($2,true)",[A,B]);
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 09:30',1,null,$2)`,[first,B]);
  await db.query(`insert into ${schema}.members values ($1,'mr','0912345678','合成王')`,[B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓60分',1)`,[first]);
  const audit=(role,action)=>db.query(`insert into ${schema}.booking_audit_events values($1,'success','booking',$2,$3)`,[role,action,first]);
  const count=()=>get('select count(*)::int v from platform_private.mobilerun_booking_relay_jobs');
  await audit('admin','BOOKING_REQUESTED');
  await audit('member','BOOKING_UPDATED');
  assert.equal(await count(),0);
  await audit('member','BOOKING_REQUESTED');
  await audit('member','BOOKING_REQUESTED');
  assert.equal(await count(),1);
  assert.equal(await get('select public.mobilerun_relay_test_tenant() v'),A);
  const lease=await run('acquire');
  assert.ok(lease);
  assert.equal(await run('resume',lease),true);
  assert.equal(await run('reconcile',lease,null,'ready'),true);
  const job=await run('claim',lease);
  const payload=await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,job.id]);
  assert.equal(payload.bookingDate,'2026-12-21');
  assert.equal(payload.participants[0].items[0].serviceTitle,'指壓60分');
  assert.equal(payload.participants[0].gender,'male');
  await db.query(`update ${schema}.members set salutation='ms' where id=$1`,[B]);
  assert.equal((await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,job.id])).participants[0].gender,'male','job facts are captured before later edits');
  assert.doesNotMatch(JSON.stringify(payload),/0912345678/);
  assert.equal(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[B,lease,job.id]),null);
  assert.equal(await run('record_task',lease,job.id,'provider-1'),true);
  assert.equal((await run('snapshot',lease)).active.checkDue,false);
  const receipt=(tenant)=>get("select public.mobilerun_relay_webhook_wake($1,'provider-1') v",[tenant]);
  assert.equal(await receipt(B),false);
  assert.equal(await receipt(A),true);
  assert.equal(await receipt(A),false);
  assert.equal((await run('snapshot',lease)).active.checkDue,true);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)','execute') v"),false);
  assert.equal(await run('finish',lease,job.id,'sent'),true);
  assert.equal((await run('snapshot',lease)).active,null);
  await audit('member','BOOKING_CANCELLATION_REQUESTED');
  assert.equal(await count(),2,'successful member cancellation request must queue immediately');
  assert.equal(await get(`select status v from ${schema}.bookings where id=$1`,[first]),'pending');
  await db.transaction(async tx=>{
   await tx.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_CANCELLED_DIRECT',$1)`,[first]);
   await tx.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[first]);
  });
  await audit('admin','BOOKING_CANCELLATION_APPROVED');
  assert.equal(await count(),2,'later approval must not duplicate the cancellation');
  await audit('member','BOOKING_CANCELLED_DIRECT');
  assert.equal(await count(),2,'one cancellation distinct from creation');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await run('reserve_stop',lease),false,'queued cancellation prevents shutdown');
  const cancelled=await run('claim',lease);
  assert.equal(cancelled.eventKind,'cancelled');
  assert.notEqual(cancelled.id,job.id);
  assert.ok(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,cancelled.id]));
  assert.equal(await run('reserve_stop',lease),false,'sending cancellation prevents shutdown');
  assert.equal(await run('record_task',lease,cancelled.id,'provider-2'),true);
  assert.equal(await run('finish',lease,cancelled.id,'sent'),true);
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 10:30',1,null,$2)`,[second,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'腳底60分',1)`,[second]);
  const auditSecond=(role,action)=>db.query(`insert into ${schema}.booking_audit_events values($1,'success','booking',$2,$3)`,[role,action,second]);
  await auditSecond('member','BOOKING_REQUESTED');
  await auditSecond('member','BOOKING_CANCELLATION_REQUESTED');
  await db.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[second]);
  await auditSecond('admin','BOOKING_CANCELLATION_APPROVED');
  assert.equal(await count(),4,'rapid cancellation must leave exactly two independent notifications');
  for(const kind of ['created','cancelled']){
   const pending=await run('claim',lease);
   assert.equal(pending.eventKind,kind,'send creation before cancellation');
   const facts=await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,pending.id]);
   assert.equal(facts?.participants[0]?.items[0]?.serviceTitle,'腳底60分','rapid state change must not erase event facts');
   assert.doesNotMatch(JSON.stringify(facts),/0912345678/);
   assert.equal(await run('record_task',lease,pending.id,'provider-'+kind),true);
   assert.equal(await run('finish',lease,pending.id,'sent'),true);
  }
  assert.equal(await get('select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where event_payload is not null'),0,'finished jobs no longer hold the event payload');
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 11:30',1,null,$2)`,[third,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓90分',1)`,[third]);
  await db.transaction(async tx=>{
   await tx.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_CANCELLED_DIRECT',$1)`,[third]);
   await tx.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[third]);
  });
  assert.equal(await count(),5,'legacy direct cancellation queues even when its audit is written before updating status');
  const direct=await run('claim',lease);
  assert.equal(direct.eventKind,'cancelled');
  assert.ok(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,direct.id]));
  assert.equal(await run('record_task',lease,direct.id,'provider-direct'),true);
  assert.equal(await run('finish',lease,direct.id,'sent'),true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  const approved='20000000-0000-4000-8000-000000000004';
  const other='20000000-0000-4000-8000-000000000005';
  await db.query("insert into platform_private.mobilerun_relay_acceptance(tenant_id,member_id,expires_at) values($1,$2,clock_timestamp()+interval '20 minutes')",[A,B]);
  for(const [id,owner] of [[other,A],[approved,B]]){
   await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 12:30',1,null,$2)`,[id,owner]);
   await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓90分',1)`,[id]);
   await db.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_REQUESTED',$1)`,[id]);
  }
  assert.equal(await count(),6,'the acceptance window must not queue another member');
  const acceptance=await run('claim',lease);
  const loadAcceptance=()=>get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,acceptance.id]);
  assert.equal((await loadAcceptance()).contact.name,'合成王小姐');
  assert.equal((await loadAcceptance()).contact.phone,'0912345678');
  assert.equal(await get("select has_table_privilege('authenticated','platform_private.mobilerun_relay_acceptance','update') v"),false);
  await db.query("update platform_private.mobilerun_relay_acceptance set expires_at=clock_timestamp()-interval '1 second' where tenant_id=$1",[A]);
  assert.equal(await loadAcceptance(),null,'expired scope does not fall back to sending');
  assert.equal(await run('finish',lease,acceptance.id,'review'),true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await run('reserve_stop',lease),true,'all new and cancelled notifications have finished');
  assert.equal(await run('release',lease),true);

  // Isolated test fixture only: close the expired single-contact grant.
  await db.query("delete from platform_private.mobilerun_relay_acceptance where tenant_id=$1",[A]);
  await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['甲櫃檯','乙櫃檯']]);
  await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  const sample='20000000-0000-4000-8000-000000000006';
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,member_id) values($1,now(),'member','cancelled','2026-12-21 13:30',1,$2)`,[sample,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'隔離測試',1)`,[sample]);
  await db.query(`insert into ${schema}.booking_audit_events values('admin','success','booking','BOOKING_CANCELLATION_APPROVED',$1)`,[sample]);
  assert.equal(await count(),6,'administrative approval alone never sends a member-origin notification');
  await db.query(`update ${schema}.bookings set status='pending' where id=$1`,[sample]);
  await db.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_REQUESTED',$1),('member','success','booking','BOOKING_CANCELLATION_REQUESTED',$1)`,[sample]);
  assert.equal(await count(),10,'two destinations for each member event');
  const fanout=(await db.query('select event_kind,chat_name,event_payload from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 order by event_kind,chat_name',[sample])).rows;
  assert.deepEqual(fanout.map(row=>[row.event_kind,row.chat_name]),[
   ['cancelled','乙櫃檯'],['cancelled','甲櫃檯'],['created','乙櫃檯'],['created','甲櫃檯'],
  ]);
  assert.ok(fanout.every(row=>row.event_payload?.participants?.[0]?.items?.[0]?.serviceTitle==='隔離測試'));
  assert.doesNotMatch(JSON.stringify(fanout),/0912345678|合成王/);
 }finally{await db.close();}
});

test('AC-885-004 route snapshots never share implicitly or reuse a revoked target',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  const list=(tenant,rev,names)=>get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',[tenant,rev,names]);
  const mode=(tenant,epoch,value)=>get('select platform_private.mobilerun_save_route_mode($1,$2,$3) v',[tenant,epoch,value]);
  const snapshot=async tenant=>(await db.query('select * from platform_private.mobilerun_destination_targets($1) order by chat_name',[tenant])).rows;
  async function allowed(tenant,target){
   return get('select platform_private.mobilerun_destination_is_current($1,$2,$3) v',[tenant,target.route_epoch,target.destination_id]);
  }
  const common=await list(null,null,['共用櫃檯']);
  const firstRev=await list(A,null,['甲櫃檯','乙櫃檯']);
  await list(B,null,['他店櫃檯']);
  assert.deepEqual(await snapshot(A),[],'no default shared list');
  const dedicated=await mode(A,null,'dedicated');
  const old=await snapshot(A);
  assert.equal(old.length,2);
  assert.equal(await allowed(A,old[0]),true);
  assert.equal(await allowed(B,old[0]),false);
  assert.deepEqual(await snapshot(B),[]);
  const nextRev=await list(A,firstRev,[old[0].chat_name,'新櫃檯']);
  assert.equal(await allowed(A,old[0]),true,'unchanged target does not needlessly lose queued work');
  assert.equal(await allowed(A,old[1]),false);
  const restored=await list(A,nextRev,old.map(d=>d.chat_name));
  assert.equal(await allowed(A,old[1]),false,'adding a removed name issues a fresh identity');
  assert.equal((await snapshot(A)).length,2);
  const shared=await mode(A,dedicated,'shared');
  const sharedTargets=await snapshot(A);
  assert.deepEqual(sharedTargets.map(t=>t.chat_name),['共用櫃檯']);
  await mode(A,shared,'dedicated');
  assert.equal(await allowed(A,old[0]),false,'a previous epoch is not resurrected');
  assert.equal(await allowed(A,sharedTargets[0]),false);
  await assert.rejects(list(null,null,['舊副本']),/RELAY_CONFIG_CONFLICT/);
  await assert.rejects(list(A,restored,['同名','同名']),/RELAY_DESTINATIONS_INVALID/);
  await assert.rejects(list(A,restored,['不安全\n名稱']),/RELAY_DESTINATIONS_INVALID/);
  await list(null,common,[]);
  await mode(B,null,'shared');
  assert.deepEqual(await snapshot(B),[],'empty shared list does not fall back to the dedicated list');
  for(const role of ['anon','authenticated','service_role']){
   assert.equal(await get("select has_function_privilege($1,'platform_private.mobilerun_save_destination_list(uuid,uuid,text[])','execute') v",[role]),false);
  }
 }finally{await db.close();}
});

test('AC-885-005 freezes both destinations per event, dedupes and never backfills after edits',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase,idle_since) values($1,true,'owned',now()-interval '2 minutes'),($2,false,'off',null)",[A,B]);
  const list=(rev,names)=>get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',[A,rev,names]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  const rev=await list(null,['甲櫃檯','乙櫃檯']);
  const enqueue=(booking,kind,scoped=false)=>get('select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),$3,$4,$5) v',
    [A,booking,kind,JSON.stringify({bookingDate:'2026-12-24',startTime:'08:30'}),scoped]);
  const rows=async(booking,kind)=>(await db.query(
    'select id,destination_id,chat_name,route_epoch from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind=$3 order by chat_name',
    [A,booking,kind])).rows;
  assert.equal(await enqueue(first,'created'),true);
  const issued=await rows(first,'created');
  assert.equal(issued.length,2);
  assert.ok(issued.every(entry=>entry.route_epoch===epoch&&entry.destination_id));
  assert.equal(await enqueue(first,'cancelled'),true);
  assert.equal((await rows(first,'cancelled')).length,2);
  assert.equal(await enqueue(first,'created'),false);
  const rev2=await list(rev,['乙櫃檯','丙櫃檯']);
  assert.equal(await enqueue(first,'created'),false);
  assert.deepEqual(await rows(first,'created'),issued);
  assert.equal(await enqueue(second,'created',true),false,'real contact grants cannot fan out');
  assert.equal((await rows(second,'created')).length,0);
  const rev3=await list(rev2,[]);
  assert.equal(await enqueue(third,'created'),false);
  await list(rev3,['新加櫃檯']);
  assert.equal(await enqueue(third,'created'),false,'old event that had no destination is never backfilled');
  assert.equal((await rows(third,'created')).length,0);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  assert.ok(lease);
  assert.equal(await get('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,lease]),false,'pending siblings fence the common device');
 }finally{await db.close();}
});

test('AC-885-006 dispatch requires live authorization and persists a scoped outcome',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql); await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants(id,runtime_schema,slug) values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61'),($2,'other','other')",[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[A]);
  const rev=await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['甲店','乙店']]);
  await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  await get("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created',$3::jsonb,false) v",[A,first,JSON.stringify({bookingDate:'2099-03-01'})]);
  const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[A]);
  const worker=(action,id=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[A,action,lease,id,value]);
  const one=await worker('claim');
  assert.ok(one.destination);
  const admit=(id,name,l=lease,tenant=A)=>get('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[tenant,l,id,name]);
  const payload=(id,l=lease)=>get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[A,l,id]);
  const outcome=(job,state,reason)=>get('select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[A,lease,job,state,reason]);
  assert.equal(await admit(one.id,one.destination),true);
  assert.equal(await admit(one.id,'第三間'),false);
  assert.equal(await admit(one.id,one.destination,B),false);
  assert.equal(await admit(one.id,one.destination,lease,B),false);
  assert.equal((await payload(one.id)).bookingDate,'2099-03-01');
  assert.equal(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,one.id]),null,'old worker cannot dispatch new jobs to the legacy room');

  await get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',
    [A,rev,['甲店','乙店'].filter(name=>name!==one.destination)]);
  assert.equal(await admit(one.id,one.destination),false,'a removed destination fails just before sending');
  assert.equal(await payload(one.id),null);
  assert.equal(await outcome(one.id,'cancelled','route_revoked'),true);
  const two=await worker('claim');
  assert.notEqual(two.destination,one.destination);
  assert.equal(await worker('record_task',two.id,'verified-task-id'),true);
  assert.equal((await worker('snapshot')).active.destination,two.destination);
  assert.equal(await outcome(two.id,'review','chat_not_found'),true);
  assert.equal(await outcome(two.id,'sent',null),false);
  assert.deepEqual((await db.query('select status,failure_reason,event_payload from platform_private.mobilerun_booking_relay_jobs order by status')).rows,[
   {status:'cancelled',failure_reason:'route_revoked',event_payload:null},
   {status:'review',failure_reason:'chat_not_found',event_payload:null},
  ]);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_authorize_destination(uuid,uuid,uuid,text)','execute') v"),false);
 }finally{await db.close();}
});

test('AC-885-007 only current platform root may read or atomically change route settings',async()=>{
 const db=new PGlite();
 const root='U'+ 'a'.repeat(32), merchant='U'+'b'.repeat(32);
 try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);`);
  await db.exec(sql);await db.exec(cancelSql);await db.exec(routingSql);
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into public.admins values($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,merchant]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[A,root]);
  const call=async (actor,tenant,action,m=null,epoch=null,rev=null,names=null)=>(await db.query(
   'select public.platform_mobilerun_route_settings($1,$2,$3,$4,$5,$6,$7) v',
   [actor,tenant,action,m,epoch,rev,names])).rows[0]?.v;
  await assert.rejects(call(merchant,A,'read'),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(call(merchant,null,'save',null,null,null,['未授權']),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(call(root,'10000000-0000-4000-8000-000000000003','read'),/PLATFORM_TENANT_NOT_FOUND/);
  const shared=await call(root,null,'save',null,null,null,['共同櫃檯']);
  assert.deepEqual(shared.names,['共同櫃檯']);
  const t=await call(root,A,'save','dedicated',null,null,['專用櫃檯']);
  assert.equal(t.mode,'dedicated');
  assert.deepEqual(t.names,['專用櫃檯']);
  assert.deepEqual((await call(root,B,'read')).names,[]);
  await assert.rejects(call(root,A,'save','shared',null,t.revision,['應回滾']),/RELAY_CONFIG_CONFLICT/);
  assert.deepEqual((await call(root,A,'read')).names,['專用櫃檯'],'stale mode rolls back list edit too');
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)',[A]);
  await db.query("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created',$3::jsonb,false)",[A,first,JSON.stringify({privateSecret:'must-not-return'})]);
  const reports=async(actor,tenant,chat=null)=>(await db.query(
   'select public.platform_mobilerun_route_reports($1,$2,$3,null,null) v',[actor,tenant,chat])).rows[0]?.v;
  await assert.rejects(reports(merchant,A),/PLATFORM_ADMIN_REQUIRED/);
  assert.deepEqual((await reports(root,B)).rows,[]);
  assert.deepEqual((await reports(root,A,'不匹配')).rows,[]);
  const results=(await reports(root,A,'專用櫃檯')).rows;
  assert.equal(results.length,1);
  assert.equal(results[0].bookingId,first);
  assert.equal(results[0].status,'queued');
  assert.equal(results[0].destination,'專用櫃檯');
  assert.deepEqual(results[0].eventProgress,{total:1,sent:0,pending:1,complete:false});
  assert.doesNotMatch(JSON.stringify(results),/privateSecret|must-not-return|event_payload|provider_task_id/);
  await db.query('update platform_private.super_admins set enabled=false where admin_id=$1',[A]);
  await assert.rejects(call(root,A,'read'),/PLATFORM_ADMIN_REQUIRED/);
  const signature='public.platform_mobilerun_route_settings(text,uuid,text,text,uuid,uuid,text[])';
  const [has]=(await db.query("select has_function_privilege('authenticated',$1,'execute') as member,has_function_privilege('service_role',$1,'execute') as edge",[signature])).rows;
  assert.deepEqual(has,{member:false,edge:true});
 }finally{await db.close();}
});

test('AC-900 contact data is scoped to the authorized booking and current destination',async()=>{
 const db=new PGlite();
 const schema='business_0870f970075f444dba5388374ffc2706';
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql); await db.exec(cancelSql); await db.exec(routingSql);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261218085800_mobilerun_contact_authorization.sql'),'utf8'));
  await db.exec(`create schema ${schema};
   create table ${schema}.bookings(id uuid primary key, member_id uuid, contact_source text,
    contact_surname text, contact_salutation text, contact_phone text);
   create table ${schema}.members(id uuid primary key, surname text, salutation text, phone text, display_name text);`);
  await db.exec('alter table platform_private.tenants add column name text');
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id,runtime_schema,slug) values($1,$2,$3),($4,$5,$6)',[A,schema,'m-ff3d6e0d817f4cb2adb813d01b798e61',B,'other','other']);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[A]);
  await db.query("update platform_private.tenants set name='合成商家' where id=$1",[A]);
  await db.query(`insert into ${schema}.members values($1,'不同會員','mr','0900000000','不同會員')`,[B]);
  await db.query(`insert into ${schema}.bookings values($1,$2,'member','合成林','ms','0912000000')`,[first,B]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['合成櫃檯一','合成櫃檯二']]);
  const destinations=(await db.query('select * from platform_private.mobilerun_destination_targets($1)',[A])).rows;
  const allowed=destinations.find(d=>d.chat_name==='合成櫃檯一');
  await db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,booking_id,granted_at,expires_at) values($1,$2,$3,$4,now()-interval '1 second',now()+interval '5 minutes')",[A,allowed.destination_id,epoch,first]);
  for(const kind of ['created','cancelled']){
   assert.equal(await get('select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),$3,$4,false) v',[A,first,kind,JSON.stringify({partySize:1})]),true);
   const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[A]);
   for(let i=0;i<2;i++){
    const job=await get("select public.mobilerun_relay_worker($1,'claim',$2) v",[A,lease]);
    const payload=await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[A,lease,job.id]);
    assert.equal(await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[B,lease,job.id]),null);
    if(job.destination==='合成櫃檯一'){
     assert.deepEqual(payload.contact,{name:'合成林小姐',phone:'0912000000'});
     assert.equal(payload.frontdeskBusiness,'合成商家');
    }
    else assert.equal(payload.contact,undefined);
    const authorized=()=>get('select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[A,lease,job.id,job.destination]);
    assert.equal(await authorized(),job.destination==='合成櫃檯一');
    if(job.destination==='合成櫃檯一'&&kind==='cancelled'){
     await db.query("update platform_private.mobilerun_contact_grants set granted_at=now()-interval '2 seconds',expires_at=now()-interval '1 second'");
     assert.equal(await authorized(),false,'an expired grant cannot submit previously loaded contact');
    }
    assert.equal(await get("select public.mobilerun_relay_worker($1,'finish',$2,$3,'review') v",[A,lease,job.id]),true);
   }
   await get("select public.mobilerun_relay_worker($1,'release',$2) v",[A,lease]);
  }
 }finally{await db.close();}
});

test('AC-RELAY-MULTI-001 new-shop scope requires its canonical schema, enabled lane and dedicated target',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,expires_at timestamptz);');
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  const candidate=resolve(__dirname,'../../supabase/migrations/20261219000500_mobilerun_multishop_event_scope.sql');
  await db.exec(readFileSync(candidate,'utf8'));
  const get=async(statement,args=[])=>(await db.query(statement,args)).rows[0]?.v;
  const canonical='business_'+B.replaceAll('-','');
  const original='business_0870f970075f444dba5388374ffc2706';
  await db.query("insert into platform_private.tenants values($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61','active'),($3,$4,'new-shop','active')",[A,original,B,canonical]);
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true),($2,false)',[A,B]);
  const scope=s=>get('select platform_private.mobilerun_relay_event_tenant($1::name) v',[s]);
  assert.equal(await scope(original),A);
  assert.equal(await scope(canonical),null);
  await db.query('update platform_private.mobilerun_booking_relay_lanes set enabled=true where tenant_id=$1',[B]);
  assert.equal(await scope(canonical),null);
  await db.query("select platform_private.mobilerun_save_destination_list($1,null,array['合成乙'])",[B]);
  await db.query("select platform_private.mobilerun_save_route_mode($1,null,'dedicated')",[B]);
  assert.equal(await scope(canonical),B);
  assert.equal(await scope('public'),null);
  await db.query('update platform_private.tenants set expires_at=clock_timestamp() where id=$1',[B]);
  assert.equal(await scope(canonical),null,'expired active merchant cannot enqueue');
  await db.query("update platform_private.tenants set expires_at=clock_timestamp()+interval '5 minutes' where id=$1",[B]);
  assert.equal(await scope(canonical),B);
  await db.query("update platform_private.tenants set status='suspended' where id=$1",[B]);
  assert.equal(await scope(canonical),null);
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_relay_event_tenant(name)','execute') v"),false);
 }finally{await db.close();}
});

test('AC-RELAY-MULTI-002 shared lease, pending shutdown, warm handoff and receipt wake',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261219001000_mobilerun_shared_device.sql','20261219001500_mobilerun_shared_dispatch.sql']){
   const p=resolve(__dirname,'../../supabase/migrations',file);
   await db.exec(readFileSync(p,'utf8'));
  }
  const get=async(statement,args=[])=>(await db.query(statement,args)).rows[0]?.v;
  const work=(tenant,act,lease,job=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[tenant,act,lease,job,value]);
  const acquire=tenant=>get('select platform_private.mobilerun_relay_acquire($1) v',[tenant]);
  const enqueue=(tenant,id)=>get('select platform_private.mobilerun_relay_enqueue($1,$2,now()) v',[tenant,id]);
  const next=()=>get('select public.mobilerun_relay_next_tenant() v');
  await db.query("insert into platform_private.tenants values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61'),($2,null,'new-shop')",[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase,idle_since) values($1,true,'owned',now()-interval '2 minutes'),($2,true,'off',null)",[A,B]);
  const a=await acquire(A);
  assert.ok(a);
  assert.equal(await enqueue(B,first),true);
  assert.equal(await acquire(B),null,'one live lease across all merchants');
  assert.equal(await work(A,'reserve_stop',a),false,'other shop blocks shutdown');
  assert.equal(await work(A,'release',a),true);
  assert.equal(await next(),B);
  const b=await acquire(B);
  assert.equal((await work(B,'snapshot',b)).phase,'owned','warm handoff');
  const job=await work(B,'claim',b);
  assert.ok(job?.id);
  assert.equal(await work(B,'record_task',b,job.id,'synthetic-task-b'),true);
  const wake=task=>get('select public.mobilerun_relay_webhook_wake_task($1) v',[task]);
  assert.equal(await wake('wrong-task'),false);
  assert.equal(await wake('synthetic-task-b'),true);
  assert.equal(await wake('synthetic-task-b'),false);
  assert.equal((await work(B,'snapshot',b)).active.state,'running','webhook is not receipt proof');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[B]);
  assert.equal(await work(B,'reserve_stop',b),false);
  assert.equal(await work(B,'finish',b,job.id,'sent'),true);
  assert.equal(await work(B,'reserve_stop',b),true);
  assert.equal(await enqueue(A,second),true);
  await work(B,'release',b);
  assert.equal(await next(),B,'in-progress stop reconciles before new work');
  assert.equal(await acquire(A),null);
  const stop=await acquire(B);
  assert.equal(await work(B,'reconcile',stop,null,'stopped'),true);
  await work(B,'release',stop);
  assert.equal(await next(),A);
 }finally{await db.close();}
});

test('AC-RELAY-MULTI-004 dispatch only uses the leased shop and exact authorized room',async()=>{
 const db=new PGlite();
 const schema='business_'+B.replaceAll('-','');
 const original='business_0870f970075f444dba5388374ffc2706';
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);');
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219002000_mobilerun_multishop_payload.sql','20261219050500_mobilerun_member_booking_contact.sql']){
   const p=resolve(__dirname,'../../supabase/migrations',file);
   await db.exec(readFileSync(p,'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants values($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61','active','舊店'),($3,$4,'new-shop','active','新店')",[A,original,B,schema]);
  for(const [name,surname] of [[original,'合成甲'],[schema,'合成乙']]){
   await db.exec(`create schema ${name}; create table ${name}.members(id uuid primary key,surname text,salutation text,phone text); create table ${name}.bookings(id uuid primary key,contact_source text,contact_surname text,contact_salutation text,contact_phone text,member_id uuid,service_recipient_member_id uuid)`);
   await db.query(`insert into ${name}.members values($1,$2,'ms','0912000000'),($3,'不是預約人','mr','0922000000')`,[second,surname,third]);
   await db.query(`insert into ${name}.bookings values($1,'member',null,null,null,$2,$3)`,[first,second,third]);
  }
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[B]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[B]);
  await db.query("select platform_private.mobilerun_save_destination_list($1,null,array['合成店乙'])",[B]);
  const binding=await get('select destination_id v from platform_private.mobilerun_destination_targets($1)',[B]);
  const enqueue=(kind,booking=first)=>get('select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),$3,$4,false) v',[B,booking,kind,JSON.stringify({partySize:1})]);
  const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[B]);
  const claim=()=>get("select public.mobilerun_relay_worker($1,'claim',$2) v",[B,lease]);
  const payload=(tenant,job)=>get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant,lease,job.id]);
  const submit=(job,chat,contact)=>get('select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,$5) v',[B,lease,job.id,chat,contact]);
  const finish=(job,why,status)=>get('select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[B,lease,job.id,status,why]);
  assert.equal(await enqueue('created'),true);
  let job=await claim();
  assert.equal(await submit(job,job.destination,false),false,'new shop must not send masked contact');
  assert.equal(await payload(B,job),null);
  assert.equal(await finish(job,'uncertain','review'),true);
  await db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,booking_id,expires_at) values($1,$2,$3,$4,now()+interval '5 minutes')",[B,binding,epoch,null]);
  await db.query(`insert into ${schema}.bookings values($1,'member',null,null,null,$1,$2)`,[second,third]);
  assert.equal(await enqueue('created',second),true);
  job=await claim();
  assert.deepEqual((await payload(B,job)).contact,{name:'合成乙小姐',phone:'0912000000'});
  assert.equal(await finish(job,'uncertain','review'),true);
  assert.equal(await enqueue('cancelled'),true);
  job=await claim();
  assert.equal(await payload(A,job),null);
  assert.deepEqual((await payload(B,job)).contact,{name:'合成乙小姐',phone:'0912000000'});
  await db.query(`update ${schema}.bookings set contact_surname='預約留存',contact_salutation='mr',contact_phone='0933000000' where id=$1`,[first]);
  assert.deepEqual((await payload(B,job)).contact,{name:'預約留存先生',phone:'0933000000'});
  await db.query(`update ${schema}.bookings set contact_source='custom',contact_surname=null,contact_phone=null where id=$1`,[first]);
  assert.equal(await payload(B,job),null,'non-member source must not fall back to member');
  await db.query(`update ${schema}.bookings set contact_source='member',contact_salutation=null where id=$1`,[first]);
  assert.equal(await submit(job,'另一間聊天室',true),false);
  assert.equal(await submit(job,job.destination,true),true);
  await db.query('update platform_private.tenants set expires_at=clock_timestamp() where id=$1',[B]);
  assert.equal(await payload(B,job),null,'expiry blocks access to contact');
  assert.equal(await submit(job,job.destination,true),false,'expiry blocks already prepared dispatch');
  await db.query('update platform_private.tenants set expires_at=null where id=$1',[B]);
  await db.query("update platform_private.mobilerun_contact_grants set granted_at=now()-interval '2 seconds',expires_at=now()-interval '1 second'");
  assert.equal(await submit(job,job.destination,true),false);
  await db.query("update platform_private.tenants set status='suspended' where id=$1",[B]);
  assert.equal(await payload(B,job),null);
  assert.equal(await finish(job,'route_revoked','cancelled'),true);
 }finally{await db.close();}
});

test('AC-RELAY-MULTI-006 activation requires root, every binding grant and current route without replay',async()=>{
 const db=new PGlite();
 const schema='business_'+B.replaceAll('-','');
 const root='U'+'a'.repeat(32), staff='U'+'b'.repeat(32);
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create schema ${schema};
   create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219003000_mobilerun_shop_activation.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql']){
   const p=resolve(__dirname,'../../supabase/migrations',file);
   await db.exec(readFileSync(p,'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants values($1,$2,'new-shop','active','新店')",[B,schema]);
  await db.query("insert into public.admins values ($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,staff]);
  await db.query("insert into platform_private.super_admins values ($1,$2,true,true)",[A,root]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[B]);
  await db.query("select platform_private.mobilerun_save_destination_list($1,null,array['合成店乙','合成店丙'])",[B]);
  const revision=await get('select revision v from platform_private.mobilerun_destination_lists where tenant_id=$1',[B]);
  const activate=(actor,on=true,version=epoch,rev=revision)=>get('select public.platform_mobilerun_activate_shop($1,$2,$3,$4,$5) v',[actor,B,on,version,rev]);
  const status=()=>get("select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null)->'activation' v",[root,B]);
  assert.deepEqual(await status(),{state:'authorization_required',enabled:false});
  await assert.rejects(activate(staff),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(activate(root),/RELAY_CONTACT_GRANTS_REQUIRED/);
  const bindings=(await db.query('select destination_id from platform_private.mobilerun_destination_targets($1)',[B])).rows;
  const grant=dest=>db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,expires_at) values($1,$2,$3,now()+interval '5 minutes')",[B,dest,epoch]);
  await grant(bindings[0].destination_id);
  await assert.rejects(activate(root),/RELAY_CONTACT_GRANTS_REQUIRED/);
  await grant(bindings[1].destination_id);
  assert.deepEqual(await status(),{state:'inactive',enabled:false});
  await db.query('update platform_private.tenants set expires_at=clock_timestamp() where id=$1',[B]);
  assert.deepEqual(await status(),{state:'unavailable',enabled:false});
  await assert.rejects(activate(root),/RELAY_UNSUPPORTED_SHOP/);
  await db.query('update platform_private.tenants set expires_at=null where id=$1',[B]);
  await assert.rejects(activate(root,true,first),/RELAY_ROUTE_CHANGED/);
  await assert.rejects(activate(root,true,epoch,first),/RELAY_ROUTE_CHANGED/);
  await db.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_REQUESTED',$1)`,[first]);
  assert.equal(await activate(root),true);
  assert.equal(await activate(root),true);
  assert.deepEqual(await status(),{state:'active',enabled:true});
  assert.equal(await get("select count(*)::int v from pg_trigger where tgrelid=$1::regclass and tgname='mobilerun_relay_member_creation'",[schema+'.booking_audit_events']),1);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs"),0,'no backfill');
  await db.query("insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version) values($1,$2,now())",[B,first]);
  await db.query("insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,status,provider_task_id) values($1,$2,now(),'running','synthetic-active')",[B,second]);
  assert.equal(await activate(root,false,null),false);
  assert.deepEqual(await status(),{state:'inactive',enabled:false});
  assert.equal(await get('select enabled v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[B]),false);
  assert.equal(await get('select status v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1',[first]),'cancelled');
  assert.equal(await get('select status v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1',[second]),'running');
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_activate_shop(text,uuid,boolean,uuid,uuid)','execute') v"),false);
  // Prove a freshly saved merchant can opt in without a manual DB grant.
  await db.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[B]);
  const stoppedRevision=await get('select revision v from platform_private.mobilerun_destination_lists where tenant_id=$1',[B]);
  assert.notEqual(stoppedRevision,revision);
  const consent=(actor,approved=true,rev=stoppedRevision)=>get(
   'select public.platform_mobilerun_activate_confirmed_shop($1,$2,$3,$4,$5) v',[actor,B,epoch,rev,approved]);
  await assert.rejects(consent(staff),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(consent(root,false),/RELAY_CONTACT_GRANTS_REQUIRED/);
  await assert.rejects(consent(root,true,revision),/RELAY_ROUTE_CHANGED/);
  assert.equal(await get('select count(*)::int v from platform_private.mobilerun_contact_grants where tenant_id=$1',[B]),0);
  assert.equal(await consent(root),true);
  assert.deepEqual(await status(),{state:'active',enabled:true});
  const granted=() => db.query('select destination_id,granted_at from platform_private.mobilerun_contact_grants where tenant_id=$1 order by destination_id',[B]);
  const initial=(await granted()).rows;
  assert.equal(initial.length,2);
  assert.equal(await consent(root),true);
  assert.deepEqual((await granted()).rows,initial,'retry must not move the consent cutoff');
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_activate_confirmed_shop(text,uuid,uuid,uuid,boolean)','execute') v"),false);

  const oneSave=(actor,ver,rev,names)=>get('select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5) v',[actor,B,ver,rev,names]);
  await assert.rejects(oneSave(staff,epoch,stoppedRevision,['不允許']),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(oneSave(root,epoch,revision,['舊版不能覆寫']),/RELAY_CONFIG_CONFLICT/);
  const savedEnabled=await oneSave(root,epoch,stoppedRevision,['合成新櫃檯','合成新主管']);
  assert.deepEqual(savedEnabled.activation,{state:'active',enabled:true});
  assert.deepEqual(savedEnabled.names,['合成新櫃檯','合成新主管']);
  assert.equal(await get('select count(*)::int v from platform_private.mobilerun_destination_targets($1) d join platform_private.mobilerun_contact_grants g on g.tenant_id=$1 and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch',[B]),2);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_contact_grants where tenant_id=$1",[A]),0);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs"),2,'never backfill');
  const removed=await oneSave(root,savedEnabled.epoch,savedEnabled.revision,[]);
  assert.equal(removed.mode,'off');
  assert.equal(removed.activation.enabled,false);
  await assert.rejects(oneSave(root,savedEnabled.epoch,savedEnabled.revision,['過時重送']),/RELAY_CONFIG_CONFLICT/);
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_save_enabled_route(text,uuid,uuid,uuid,text[])','execute') v"),false);

 }finally{await db.close();}
});

test('AC-RELAY-MULTI-007 stale rooms and expired grants cannot wake the phone or block drain',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,expires_at timestamptz);
   create schema vault; create table vault.decrypted_secrets(name text,decrypted_secret text);
   create schema net; create table net.calls(body jsonb);
   create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
   returns bigint language sql as $$ insert into net.calls values($2); select 1::bigint $$;
   insert into vault.decrypted_secrets values('mobilerun_relay_worker_secret','synthetic-worker-secret');`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  const files=['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219001500_mobilerun_shared_dispatch.sql','20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219103200_mobilerun_contact_failure_reason.sql'];
  for(const file of files){
   const p=resolve(__dirname,'../../supabase/migrations',file);
   await db.exec(readFileSync(p,'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  const state=tenant=>get('select status v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1',[tenant]);
  const next=()=>get('select public.mobilerun_relay_next_tenant() v');
  const tick=()=>db.query('select platform_private.mobilerun_relay_tick_when_needed()');
  await db.query("insert into platform_private.tenants select x,'business_'||replace(x::text,'-',''),x::text,'active' from unnest(array[$1::uuid,$2::uuid]) x",[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true),($2,true)",[A,B]);
  const epochs=new Map();
  for(const t of [A,B]){
   const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[t]);
   epochs.set(t,epoch);
   await db.query("select platform_private.mobilerun_save_destination_list($1,null,array['合成櫃檯'])",[t]);
   const target=await get('select destination_id v from platform_private.mobilerun_destination_targets($1)',[t]);
   await db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,granted_at,expires_at) values($1,$2,$3,now()-interval '1 min',now()+interval '5 min')",[t,target,epoch]);
   assert.equal(await get("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[t,first]),true);
  }
  await db.query("select platform_private.mobilerun_save_route_mode($1,$2,'off')",[A,epochs.get(A)]);
  assert.equal(await next(),B,'stale route does not take a valid queue turn');
  await db.query('update platform_private.tenants set expires_at=clock_timestamp() where id=$1',[B]);
  assert.equal(await next(),null,'expired merchant cannot boot a phone');
  await db.query('update platform_private.tenants set expires_at=null where id=$1',[B]);
  const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[A]);
  assert.ok(lease);
  assert.equal(await get("select public.mobilerun_relay_worker($1,'resume',$2) v",[A,lease]),false,'stale scheduler hint cannot boot device');
  await get("select public.mobilerun_relay_worker($1,'release',$2) v",[A,lease]);
  await db.query("update platform_private.mobilerun_contact_grants set granted_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute' where tenant_id=$1",[B]);
  assert.equal(await next(),null,'no phone wake for expired grant');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=now()-interval '2 minutes' where tenant_id=$1",[B]);
  const owner=await get("select public.mobilerun_relay_worker($1,'acquire') v",[B]);
  assert.equal((await get("select public.mobilerun_relay_worker($1,'snapshot',$2) v",[B,owner])).queued,0);
  assert.equal(await get("select public.mobilerun_relay_worker($1,'claim',$2) v",[B,owner]),null);
  assert.equal(await get("select public.mobilerun_relay_worker($1,'reserve_stop',$2) v",[B,owner]),true,'stale jobs never keep an owned device running');
  await get("select public.mobilerun_relay_worker($1,'reconcile',$2,null,'stopped') v",[B,owner]);
  await get("select public.mobilerun_relay_worker($1,'release',$2) v",[B,owner]);
  await tick();
  assert.equal(await state(A),'cancelled');
  assert.equal(await state(B),'review');
  assert.equal(await get('select failure_reason v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1',[A]),'route_revoked');
  const blocked=(await db.query('select failure_reason,provider_task_id,webhook_seen from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1',[B])).rows;
  assert.deepEqual(blocked,[{failure_reason:'contact_authorization_missing',provider_task_id:null,webhook_seen:false}]);
  assert.equal(await get('select count(*)::int v from net.calls'),0);
 }finally{await db.close();}
});

for(const agedQueue of [false,true])test('AC-RELAY-MULTI-009 new-shop audits, room affinity and FIFO fairness: '+(agedQueue?'aged':'fresh'),async()=>{
 const db=new PGlite();
 const root='U'+'a'.repeat(32);
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create schema vault; create table vault.decrypted_secrets(name text,decrypted_secret text);
   create schema net; create table net.calls(body jsonb);
   create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
   returns bigint language sql as $$ insert into net.calls values($2); select 1::bigint $$;
   insert into vault.decrypted_secrets values('mobilerun_relay_worker_secret','synthetic-worker-secret');`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219001500_mobilerun_shared_dispatch.sql','20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql','20261219003000_mobilerun_shop_activation.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql','20261219113200_mobilerun_recent_room_queue.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql','20261222084301_mobilerun_female_onsite_snapshot.sql','20261222122200_mobilerun_device_webhook_wake.sql']){
   await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations',file),'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into public.admins values($1,$2,'admin','active');",[A,root]);
  await db.query("insert into platform_private.super_admins values($1,$2,true,true)",[A,root]);
  for(const [tenant,surname,phone,rooms] of [[A,'合成甲','0912000001',['甲店櫃檯']],[B,'合成乙','0912000002',['乙店櫃檯','乙店主管']]]){
   const schema='business_'+tenant.replaceAll('-','');
   await db.query("insert into platform_private.tenants values($1,$2,$2,'active',$3)",[tenant,schema,surname]);
   await db.exec(`create schema ${schema};
    create table ${schema}.bookings(id uuid primary key,updated_at timestamptz,contact_source text,
     status text,start_at timestamp,party_size int,technician_id uuid,member_id uuid,service_recipient_member_id uuid,
     contact_surname text,contact_salutation text,contact_phone text);
    create table ${schema}.booking_technicians(id uuid,name text);
    create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
    create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
    create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
    create table ${schema}.booking_services(id uuid,female_requires_female_technician boolean);
    create table ${schema}.members(id uuid,salutation text,phone text,surname text);
    create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
   const audit=(actor,action,id=first)=>db.query(`insert into ${schema}.booking_audit_events values($1,'success','booking',$2,$3)`,[actor,action,id]);
   const add=(id,source)=>db.query(`insert into ${schema}.bookings values($1,now(),$2,'pending','2026-12-21 09:30',1,null,null,null,$3,'ms',$4)`,[id,source,surname,phone]);
   await add(second,'member');
   await audit('member','BOOKING_REQUESTED',second);
   const opened=await get("select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v",[root,tenant,rooms]);
   assert.deepEqual(opened.names,rooms);
   assert.deepEqual(opened.activation,{state:'active',enabled:true});
   if(tenant===A){
    // A previously recorded original never gains a new correlation ID.
    await db.query("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'created') on conflict do nothing",[A,second]);
    await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090100_mobilerun_booking_reply_reference.sql'),'utf8'));
    assert.equal(await get("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[A,second]),null);
    assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_claimed_payload(uuid,uuid,uuid)','execute') v"),false);
    assert.equal(await get("select has_function_privilege('service_role','platform_private.mobilerun_relay_claimed_payload(uuid,uuid,uuid)','execute') v"),false);
    assert.equal(await get("select has_table_privilege('service_role','platform_private.mobilerun_dispatch_events','select') v"),false);
   }
   await add(third,'admin');
   await audit('admin','BOOKING_REQUESTED',third);
   await add(first,'member');
   const svc=first, person=second;
   await db.query(`insert into ${schema}.booking_services values($1,true)`,[svc]);
   if(tenant===B){
    await db.query(`insert into ${schema}.booking_participants values($1,$2,1,'female',null)`,[person,first]);
    await db.query(`insert into ${schema}.booking_participant_items values(gen_random_uuid(),$1,now(),'腳底60分',1,$2)`,[person,svc]);
   }
   await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'腳底60分',1,$2)`,[first,svc]);
   await audit('member','BOOKING_REQUESTED');
   await audit('member','BOOKING_REQUESTED');
   await audit('member','BOOKING_CANCELLATION_REQUESTED');
   await audit('admin','BOOKING_CANCELLATION_APPROVED');
  }
  await db.query('select platform_private.mobilerun_relay_tick_when_needed()');
  assert.deepEqual((await db.query('select body from net.calls')).rows,[{body:{}}]);
  const worker=(tenant,action,lease=null,id=null,val=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[tenant,action,lease,id,val]);
  const next=()=>get('select public.mobilerun_relay_next_tenant() v');
  // Device callbacks never select a tenant, mark a task, or initiate a new boot.
  const hint=id=>get('select public.mobilerun_relay_webhook_wake_device($1) v',[id]);
  const allOff=crypto.randomUUID(),leaseHeld=crypto.randomUUID(),ready=crypto.randomUUID();
  assert.equal(await hint(allOff),false,'queued but all lanes off: do not boot from callback');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_device_webhook_receipts where event_id=$1",[allOff]),1);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_webhook_wake_device(uuid)','execute') v"),false);
  assert.equal(await get("select has_table_privilege('service_role','platform_private.mobilerun_device_webhook_receipts','select') v"),false);
  if(agedQueue)await db.query("update platform_private.mobilerun_contact_grants set granted_at=clock_timestamp()-interval '10 minutes' where tenant_id=$1",[B]);
  // Arrange a deterministic A/B/A/B sequence within merchant B, after each grant starts.
  await db.query(`with q as (
   select id,row_number() over(order by event_kind desc,chat_name,id) n
   from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1
  ) update platform_private.mobilerun_booking_relay_jobs j
   set created_at=clock_timestamp()-case when $2::boolean then interval '5 minutes' else interval '0' end+q.n*interval '1 microsecond'
   from q where j.id=q.id`,[B,agedQueue]);
  const completed=new Map(), references=new Map();
  const bRoomOrder=[];
  let lease=await worker(A,'acquire');
  assert.equal(await worker(A,'resume',lease),true);
  await worker(A,'release',lease);
  assert.equal(await hint(crypto.randomUUID()),true,'starting owner is eligible for readiness reconciliation');
  assert.equal(await next(),A,'starting owner outranks other queued merchants');
  lease=await worker(A,'acquire');
  assert.equal(await hint(leaseHeld),false,'live lease owns transitions');
  assert.equal(await worker(A,'reconcile',lease,null,'ready'),true);
  await worker(A,'release',lease);
  const originalPriority=await next();
  assert.equal(await hint(ready),true);
  assert.equal(await hint(ready),false,'duplicate receipt is durably suppressed');
  assert.equal(await hint(allOff),false,'previously ignored receipt cannot become a new wake');
  assert.equal(await next(),originalPriority,'callback cannot alter cross-shop scheduler priority');
  for(let n=0;n<6;n++){
   const tenant=await next();
   assert.ok(tenant);
   let key=await worker(tenant,'acquire');
   const job=await worker(tenant,'claim',key);
   assert.ok(job);
   assert.ok(Number.isSafeInteger(job.queueElapsedMs) && job.queueElapsedMs>=0,'claim returns a non-negative integer queue duration');
   if(tenant===B&&agedQueue) assert.ok(job.queueElapsedMs>=299000,'age includes time spent queued');
   assert.equal((await get('select floor(extract(epoch from updated_at-created_at)*1000)::bigint::text v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id])),String(job.queueElapsedMs));
   const payload=await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant,key,job.id]);
   assert.deepEqual(payload.contact,tenant===A?{name:'合成甲小姐',phone:'0912000001'}:{name:'合成乙小姐',phone:'0912000002'});
   assert.match(payload.replyReference,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
   if(references.has(tenant))assert.equal(payload.replyReference,references.get(tenant),'same booking in same shop, all rooms and cancellation share the reference');
   else references.set(tenant,payload.replyReference);
   // AC895: the claimed delivery stays bound to the full created-event UUID,
   // including cancellation and handoff to another room of this shop.
   const {formatRelayBooking}=await import('../../supabase/functions/mobilerun-booking-relay/queue.mjs');
   const display=formatRelayBooking({...payload,...payload.contact,reference:'TEST-00000000',eventKind:job.eventKind},
     {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
   const expectedCode=references.get(tenant).replaceAll('-','').slice(0,10);
   if(job.eventKind==='cancelled'){
    assert.ok(display.startsWith('-----取消預約-----\n預約日期：'));
    assert.ok(!display.includes('預約識別碼')&&!display.includes(expectedCode));
   }else assert.ok(display.startsWith('預約識別碼：'+expectedCode+'\n\n預約日期：'));
   assert.ok(!display.includes(payload.replyReference));
   assert.equal(await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant===A?B:A,key,job.id]),null,'reference cannot bypass existing lease and tenant authorization');
   assert.equal(await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant,crypto.randomUUID(),job.id]),null);
   assert.equal(payload.participants[0].items[0].serviceTitle,'腳底60分');
   assert.equal(payload.participants[0].technicianName,'現場安排女技師','legacy solo and modern groups retain the recorded female service restriction');
   assert.equal(payload.participants[0].gender,'female');
   if(tenant===B)bRoomOrder.push(job.destination);
   const dest=tenant+':'+job.destination;
   const prior=completed.get(dest)??[];
   assert.equal(job.eventKind,prior.length?'cancelled':'created');
   completed.set(dest,[...prior,job.eventKind]);
   assert.equal(await worker(tenant,'record_task',key,job.id,'synthetic-receipt-'+n),true);
   if(n===0){
    await worker(tenant,'release',key);
    const activeHint=crypto.randomUUID();
    assert.equal(await hint(activeHint),true,'active running task can be reconciled');
    assert.equal(await get('select webhook_seen v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id]),false,'device event cannot substitute task receipt');
    assert.equal(await next(),tenant,'active task takes precedence');
    key=await worker(tenant,'acquire');
   }
   assert.equal(await get('select public.mobilerun_relay_webhook_wake_task($1) v',['synthetic-receipt-'+n]),true);
   await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 min' where tenant_id=$1",[tenant]);
   assert.equal(await worker(tenant,'reserve_stop',key),false);
   assert.equal(await worker(tenant,'finish',key,job.id,'sent'),true);
   assert.equal(await worker(tenant,'reserve_stop',key),n===5);
   if(n===5){
    await worker(tenant,'release',key);
    assert.equal(await hint(crypto.randomUUID()),true,'stopping owner is eligible for stopped reconciliation');
    assert.equal(await next(),tenant);
    key=await worker(tenant,'acquire');
    assert.equal(await worker(tenant,'reconcile',key,null,'stopped'),true);
   }
   await worker(tenant,'release',key);
  }
  assert.notEqual(references.get(A),references.get(B),'same booking UUID across shops still has unique opaque correlation IDs');
  assert.deepEqual(bRoomOrder,agedQueue
   ? ['乙店主管','乙店櫃檯','乙店主管','乙店櫃檯']
   : ['乙店主管','乙店主管','乙店櫃檯','乙店櫃檯'],
  agedQueue?'aged waiting rooms keep FIFO priority':'finish queued work in the last confirmed room before moving');
  assert.deepEqual([...completed.keys()].sort(),[A+':甲店櫃檯',B+':乙店主管',B+':乙店櫃檯'].sort());
  assert.equal(await next(),null);
  assert.equal(await hint(crypto.randomUUID()),false,'no owned lane and no pending jobs');
  await db.query("insert into platform_private.mobilerun_device_webhook_receipts values($1,clock_timestamp()-interval '26 hours')",[first]);
  assert.equal(await hint(crypto.randomUUID()),false);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_device_webhook_receipts where event_id=$1",[first]),0,'bounded retention prunes old receipts without an extra timer');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_device_webhook_receipts where event_id=$1",[ready]),1);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where status='sent' and booking_id=$1",[first]),6);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs"),6);
  // Exercise opt-in and exact sent-original scope against the real routing and
  // receipt schema. Extra synthetic booking lifecycle fields model current stores.
  await db.exec(`alter table platform_private.tenants add column features jsonb default jsonb_build_object('booking',true)`);
  for(const tenant of [A,B]){
   const schema='business_'+tenant.replaceAll('-','');
   await db.exec(`alter table ${schema}.bookings add column request_id text, add column cancellation_requested_at timestamptz, add column cancellation_reviewed_at timestamptz`);
   await db.query(`update ${schema}.bookings b set request_id='BOOK-SYNTHETIC',status='pending',member_id=$1,start_at='2099-01-01 09:30',
      updated_at=(select j.booking_version from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=$2 and j.booking_id=b.id and j.event_kind='created' limit 1) where b.id=$3`,[second,tenant,first]);
  }
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090200_mobilerun_reply_scope.sql'),'utf8'));
  const oneRoom=await get("select destination_id v from platform_private.mobilerun_destination_targets($1) order by chat_name limit 1",[B]);
  const aRoom=await get("select destination_id v from platform_private.mobilerun_destination_targets($1) limit 1",[A]);
  const otherRoom=await get("select destination_id v from platform_private.mobilerun_destination_targets($1) where destination_id<>$2 limit 1",[B,oneRoom]);
  const targets=async(t,d)=>(await db.query('select reference,booking_id from platform_private.mobilerun_reply_candidates($1,$2,20)',[t,d])).rows;
  const save=(t,enabled,interval,rooms,version=null)=>get('select platform_private.mobilerun_reply_settings_write($1,$2,$3,$4::uuid[],$5) v',[t,enabled,interval,rooms,version]);
  const rootSettings=actor=>get("select public.platform_mobilerun_reply_settings($1,$2,null,true,'read') v",[actor,B]);
  assert.equal((await rootSettings(root)).intervalMinutes,60);
  assert.equal((await rootSettings(root)).enabled,false);
  assert.equal((await rootSettings(root)).rooms.length,2);
  await assert.rejects(rootSettings('U'+'f'.repeat(32)),/PLATFORM_ADMIN_REQUIRED/);
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_reply_settings(text,uuid,timestamptz,boolean,text,boolean,integer,uuid[],uuid)','execute') v"),false);
  assert.deepEqual(await targets(B,oneRoom),[],'default disabled');
  await assert.rejects(save(B,true,0,[oneRoom]),/RELAY_REPLY_INVALID/);
  await assert.rejects(save(B,true,60,[aRoom]),/RELAY_REPLY_INVALID/);
  const settings=await save(B,true,30,[oneRoom]);
  assert.equal(settings.intervalMinutes,30);
  assert.equal((await rootSettings(root)).enabled,true);
  assert.equal((await rootSettings(root)).rooms.filter(r=>r.selected).length,1);
  assert.deepEqual(await targets(B,oneRoom),[{reference:references.get(B),booking_id:first}]);
  assert.deepEqual(await targets(B,otherRoom),[]);
  assert.deepEqual(await targets(A,oneRoom),[]);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090300_mobilerun_reply_scan_queue.sql'),'utf8'));
  const plan=()=>get('select platform_private.mobilerun_reply_plan_due() v');
  assert.equal(await plan(),0,'not due yet');
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[B]);
  assert.equal(await plan(),1,'due and only the selected room has work');
  assert.equal(await plan(),0,'same round cannot be planned again');
  let scan=await get('select id v from platform_private.mobilerun_reply_scans where tenant_id=$1',[B]);
  assert.ok(scan);
  const scope=()=>get('select platform_private.mobilerun_reply_scan_scope($1) v',[scan]);
  assert.deepEqual((await scope()).references,[references.get(B)]);
  assert.equal(await get("select has_table_privilege('service_role','platform_private.mobilerun_reply_scans','select') v"),false);
  // A disabled last shop must never leave planned work eligible to wake
  // the phone, and a later enable cannot revive the old scheduled scope.
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090600_mobilerun_reply_wake_gate.sql'),'utf8'));
  const replyNext=()=>get('select platform_private.mobilerun_reply_next_due_tenant() v');
  assert.equal(await replyNext(),B);
  const disabled=await save(B,false,30,[oneRoom],settings.revision);
  assert.equal(await replyNext(),null,'last enabled shop off; no reply wake');
  assert.equal(await get("select status v from platform_private.mobilerun_reply_scans where id=$1",[scan]),'cancelled');
  const aSettings=await save(A,true,120,[aRoom]);
  assert.equal(await replyNext(),null,'other enabled shop is not due');
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[A]);
  assert.equal(await replyNext(),A,'only the due enabled shop can produce a wake candidate');
  await save(A,false,120,[aRoom],aSettings.revision);
  assert.equal(await replyNext(),null,'all shops off returns no wake candidate');
  const resumed=await save(B,true,30,[oneRoom],disabled.revision);
  assert.equal(await replyNext(),null,'restart waits for its configured interval');
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[B]);
  assert.equal(await replyNext(),B,'new due interval plans eligible work');
  const wakeBlockingJob=await get("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='sent' limit 1",[A]);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running' where id=$1",[wakeBlockingJob]);
  assert.equal(await replyNext(),null,'existing active normal send has precedence over reply scan');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[wakeBlockingJob]);
  assert.equal(await replyNext(),B);
  scan=await get("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[B]);
  assert.deepEqual((await scope()).references,[references.get(B)]);


  // The private receipt path stores only opaque references for manual review.
  // Unverified AI success must not trigger any booking/status or notice change.
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090400_mobilerun_reply_review_receipt.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090500_mobilerun_reply_scan_claim.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090700_mobilerun_reply_scope_fence.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090800_mobilerun_reply_worker.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090900_mobilerun_reply_review_summary.sql'),'utf8'));
  const scanLease=crypto.randomUUID();
  const replyWorker=(action,t=B,l=scanLease,scanId=null,task=null,outcome=null,chat=null,refs=null)=>get('select public.mobilerun_reply_worker($1,$2,$3,$4,$5,$6,$7,$8::uuid[]) v',[t,l,action,scanId,task,outcome,chat,refs]);
  const replyChoose=()=>get('select public.mobilerun_relay_next_tenant() v');
  assert.equal(await replyChoose(),null,'default-off native evidence capability never chooses reply wake');
  assert.equal(await get('select public.mobilerun_relay_next_work() v'),null);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B,scanLease]);
  assert.equal((await replyWorker('snapshot')).eligible,false);
  assert.equal(await replyWorker('resume'),false,'disabled capability cannot reserve boot');
  assert.equal(await get("select has_table_privilege('service_role','platform_private.mobilerun_reply_runtime','update') v"),false);
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  assert.equal((await replyWorker('snapshot')).eligible,true);
  assert.equal(await replyWorker('snapshot',A),null,'another merchant cannot use the lease');
  assert.equal(await replyWorker('resume'),true,'verified eligibility reserves one boot');
  assert.equal(await replyWorker('resume'),false,'cannot reserve boot twice');
  assert.equal(await replyWorker('ready'),true,'eligible scan reconciles managed ready phone');
  assert.equal(await replyWorker('ready'),false);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B,scanLease]);
  // Claim and bind the scan through the same live relay lease; no direct table
  // writes may substitute for authorization or cause a duplicate submission.
  const claim=(t=B,l=scanLease)=>get('select platform_private.mobilerun_reply_claim($1,$2) v',[t,l]);
  const bind=(t=B,l=scanLease,task='synthetic-read-task')=>get('select platform_private.mobilerun_reply_bind_task($1,$2,$3,$4) v',[t,l,scan,task]);
  assert.equal(await claim(A),null);
  assert.equal(await claim(B,crypto.randomUUID()),null);
  const otherJob=await get("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='sent' limit 1",[A]);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running' where id=$1",[otherJob]);
  assert.equal(await claim(),null,'a normal transfer on any merchant has priority');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[otherJob]);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[B]);
  assert.equal(await claim(),null,'expired lease cannot claim');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B]);
  const claimed=await claim();
  assert.ok(claimed);
  assert.equal(claimed.id,scan);
  assert.deepEqual(claimed.references,[references.get(B)]);
  assert.equal(await claim(),null,'one claim even on retry');
  const authorize=(t=B,l=scanLease,task=null,chat=claimed.chat,refs=claimed.references)=>get('select platform_private.mobilerun_reply_authorize_scope($1,$2,$3,$4,$5,$6::uuid[]) v',[t,l,scan,task,chat,refs]);
  assert.equal(await authorize(),true);
  assert.equal(await authorize(A),false);
  assert.equal(await authorize(B,crypto.randomUUID()),false);
  assert.equal(await authorize(B,scanLease,null,'另一合成群'),false);
  assert.equal(await authorize(B,scanLease,null,claimed.chat,[references.get(A)]),false);
  assert.equal(await authorize(B,scanLease,'unbound-read'),false);
  assert.equal(await authorize(B,scanLease,null,claimed.chat,[]),false);
  assert.equal(await authorize(B,scanLease,null,claimed.chat,[references.get(B),references.get(B)]),false);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running' where id=$1",[otherJob]);
  assert.equal(await authorize(),false,'normal transfer takes precedence before submission');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[otherJob]);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[B]);
  assert.equal(await authorize(),false,'expired lane cannot issue provider call');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B]);
  assert.equal(await authorize(),true);
  assert.equal(await get("select has_function_privilege('service_role','platform_private.mobilerun_reply_authorize_scope(uuid,uuid,uuid,text,text,uuid[])','execute') v"),false);
  assert.equal(await bind(A),false);
  assert.equal(await bind(B,crypto.randomUUID()),false);
  assert.equal(await bind(B,scanLease,'bad task'),false);
  const rotatedLease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$2 where tenant_id=$1",[B,rotatedLease]);
  assert.equal(await bind(B,rotatedLease),false,'only the claim lease may bind the submission');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$2 where tenant_id=$1",[B,scanLease]);
  assert.equal(await bind(),true);
  assert.equal((await replyWorker('snapshot')).active.checkDue,false);
  assert.equal(await get('select public.mobilerun_relay_webhook_wake_task($1) v',['not-bound']),false);
  assert.equal(await get('select public.mobilerun_relay_webhook_wake_task($1) v',['synthetic-read-task']),true);
  assert.equal(await get('select public.mobilerun_relay_webhook_wake_task($1) v',['synthetic-read-task']),false);
  assert.equal((await replyWorker('snapshot')).active.checkDue,true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[B]);
  assert.equal(await replyChoose(),B,'active reply scan retains device ownership despite stale normal selector');
  assert.equal(await get('select public.mobilerun_relay_acquire_work($1) v',[A]),null,'stale other-shop selector cannot acquire during reply scan');
  const acquired=await get('select public.mobilerun_relay_acquire_work($1) v',[B]);
  assert.ok(acquired.lease);
  assert.equal(acquired.replyRelevant,true,'fresh shared lease rechecks active reply scope');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B,scanLease]);
  assert.equal(await replyWorker('authorize',B,scanLease,scan,'synthetic-read-task',null,claimed.chat,claimed.references),true);
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
  assert.equal(await replyWorker('authorize',B,scanLease,scan,'synthetic-read-task',null,claimed.chat,claimed.references),false);
  assert.equal((await replyWorker('snapshot')).active.scope,null,'revoking capability leaves only opaque reconciliation metadata');
  assert.equal(await replyWorker('finish',B,scanLease,scan,'synthetic-read-task','observed',null,claimed.references),false,'revoked capability cannot record');
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  assert.equal(await authorize(),false,'running scan cannot be submitted again');
  assert.equal(await authorize(B,scanLease,'synthetic-read-task'),true);
  assert.equal(await authorize(B,scanLease,'different-task'),false);
  assert.equal(await bind(B,scanLease,'second-task'),false,'cannot substitute a provider task');
  assert.equal(await get("select has_function_privilege('service_role','platform_private.mobilerun_reply_claim(uuid,uuid)','execute') v"),false);
  const record=(tenant=B,lease=scanLease,task='synthetic-read-task',refs=[references.get(B)],outcome='observed')=>get('select platform_private.mobilerun_reply_record_review($1,$2,$3,$4,$5,$6::uuid[]) v',[tenant,lease,scan,task,outcome,refs]);
  assert.equal(await record(A),false,'cross-store cannot record');
  assert.equal(await record(B,crypto.randomUUID()),false,'wrong lease cannot record');
  assert.equal(await record(B,scanLease,'other-task'),false,'unbound provider task cannot record');
  assert.equal(await record(B,scanLease,'synthetic-read-task',[references.get(A)]),false,'out-of-scope reference cannot be recorded');
  assert.equal(await record(),true);
  const recorded=await get("select jsonb_build_object('status',status,'results',results) v from platform_private.mobilerun_reply_scans where id=$1",[scan]);
  assert.deepEqual(recorded,{status:'review',results:[{reference:references.get(B),decision:'review'}]});
  const summaries=(await rootSettings(root)).reviews;
  assert.equal(summaries.length,1);
  assert.deepEqual(Object.keys(summaries[0]).sort(),['checkedAt','count','reason']);
  assert.equal(summaries[0].reason,'source_unverified');
  assert.equal(summaries[0].count,1);
  assert.equal(JSON.stringify(summaries).includes(references.get(B)),false);
  const otherSummary=await get("select public.platform_mobilerun_reply_settings($1,$2,null,true,'read') v",[root,A]);
  assert.deepEqual(otherSummary.reviews,[]);

  assert.equal(await record(),false,'replayed receipt is not processed twice');
  assert.equal(await get("select status v from business_"+B.replaceAll('-','')+".bookings where id=$1",[first]),'pending','review is not a confirmation');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and destination_id=$2 and event_kind='created' and reply_last_checked_at is not null",[B,oneRoom]),1);
  assert.equal(await get("select has_function_privilege('service_role','platform_private.mobilerun_reply_record_review(uuid,uuid,uuid,text,text,uuid[])','execute') v"),false);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[B]);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[B]);
  assert.equal(await plan(),1,'next due check may reconsider a still-pending original');
  scan=await get("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[B]);
  assert.deepEqual((await scope()).references,[references.get(B)]);

  await assert.rejects(save(B,true,120,[oneRoom]),/RELAY_CONFIG_CONFLICT/);
  const bs='business_'+B.replaceAll('-','');
  await db.query(`update ${bs}.bookings set status='cancelled' where id=$1`,[first]);
  assert.deepEqual(await targets(B,oneRoom),[],'cancelled original is not a candidate');
  assert.equal(await scope(),null,'queued scan rechecks current booking before use');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[B,scanLease]);
  await db.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id='synthetic-read-task-next' where id=$1",[scan]);
  assert.equal(await record(B,scanLease,'synthetic-read-task-next'),false,'expired lease cannot record result');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B]);
  assert.equal(await authorize(B,scanLease,'synthetic-read-task-next'),false,'cancelled original cannot authorize a provider read');
  assert.equal(await record(B,scanLease,'synthetic-read-task-next'),true,'late receipt for cancelled original safely closes scan');
  assert.deepEqual(await get("select jsonb_build_object('status',status,'results',results) v from platform_private.mobilerun_reply_scans where id=$1",[scan]),{status:'cancelled',results:null});
  assert.equal(await get(`select status v from ${bs}.bookings where id=$1`,[first]),'cancelled','scan cannot revive a cancelled booking');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[B]);
  await db.query(`update ${bs}.bookings set status='pending',updated_at=clock_timestamp()+interval '1 hour' where id=$1`,[first]);
  assert.deepEqual(await targets(B,oneRoom),[],'changed version cannot confirm a stale quote');
  await save(B,false,30,[oneRoom],resumed.revision);
  assert.deepEqual(await targets(B,oneRoom),[]);
  assert.equal(await get("select has_function_privilege('service_role','platform_private.mobilerun_reply_candidates(uuid,uuid,integer)','execute') v"),false);

  // Isolated state fixtures, not live bookings; install the actual canonical
  // confirmation helper and the candidate migration, never a substitute writer.
  const canonical=readFileSync(resolve(__dirname,'../../supabase/migrations/20261213001500_root_native_booking_confirmation.sql'),'utf8');
  await db.exec(canonical.split('-- Keep the production owner')[0]);
  const confirmationMigration=resolve(__dirname,'../../supabase/migrations/20261224091000_mobilerun_reply_confirmation.sql');
  await db.exec(readFileSync(confirmationMigration,'utf8'));
  assert.ok(await get("select to_regprocedure('public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])')::text v"),
   'gated actual confirmation transaction is missing');
  for(const tenant of [A,B]){
   const schema='business_'+tenant.replaceAll('-','');
   await db.exec(`alter table ${schema}.bookings add column admin_note text default '保留既有備註',add column confirmed_by text,add column confirmed_at timestamptz;
    alter table ${schema}.booking_audit_events add column actor_line_user_id text,add column metadata jsonb`);
  }
  const freshScope=async()=>{
   const cfg=await get('select revision v from platform_private.mobilerun_reply_settings where tenant_id=$1',[B]);
   await save(B,true,30,[oneRoom],cfg);
   await db.query(`update ${bs}.bookings b set status='pending',confirmed_by=null,confirmed_at=null,
     updated_at=(select j.booking_version from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=$1 and j.booking_id=b.id and j.event_kind='created' and j.destination_id=$2) where b.id=$3`,[B,oneRoom,first]);
   await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[B]);
   assert.equal(await plan(),1);
   scan=await get("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[B]);
   const task=crypto.randomUUID();
   await db.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id=$2 where id=$1",[scan,task]);
   await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[B,scanLease]);
   return task;
  };
  const finish=(task,success=[references.get(B)],review=[],tenant=B,lease=scanLease)=>get('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],$6::uuid[]) v',[tenant,lease,scan,task,success,review]);
  const stateOf=()=>get(`select jsonb_build_object('status',status,'actor',confirmed_by,'note',admin_note,'confirmed',confirmed_at is not null) v from ${bs}.bookings where id=$1`,[first]);
  const confirmationAudit=()=>get(`select count(*)::int v from ${bs}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[first]);
  let task=await freshScope();
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
  assert.equal(await finish(task),false,'candidate cannot auto-confirm when native capability disabled');
  assert.equal(await confirmationAudit(),0);
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  assert.equal(await finish(task,[references.get(A)]),false,'cross-tenant ref must never confirm');
  assert.equal(await finish(task,[references.get(B)],[references.get(B)]),false,'contradictory evidence must not confirm');
  assert.equal(await finish(task,[references.get(B),references.get(B)]),false,'duplicate evidence rejected at transaction boundary');
  assert.equal(await finish('unbound-task'),false);
  assert.equal(await finish(task,[references.get(B)],[],A),false);
  assert.equal(await finish(task,[references.get(B)],[],B,crypto.randomUUID()),false);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])','execute') v"),false);
  assert.equal((await stateOf()).status,'pending');
  assert.equal(await finish(task),true);
  assert.deepEqual(await stateOf(),{status:'confirmed',actor:'system:line-quoted-reply',note:'保留既有備註',confirmed:true});
  assert.deepEqual((await db.query(`select actor_line_user_id,actor_role,metadata from ${bs}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[first])).rows,
   [{actor_line_user_id:'system:line-quoted-reply',actor_role:'system',metadata:{previousStatus:'pending',source:'line-quoted-reply'}}]);
  assert.equal(await get("select status v from platform_private.mobilerun_reply_scans where id=$1",[scan]),'done');
  assert.equal(await finish(task),false,'same provider receipt cannot repeat confirmation');
  assert.equal(await confirmationAudit(),1);
  assert.equal(await get("select status v from business_"+A.replaceAll('-','')+".bookings where id=$1",[first]),'pending','same booking UUID in the other tenant untouched');
  // Simulate a new independent scan fixture with the original version. A
  // cancellation occurring after submission must not resurrect a booking.
  task=await freshScope();
  await db.query(`update ${bs}.bookings set status='cancelled' where id=$1`,[first]);
  assert.equal(await finish(task),true,'late successful quote safely closes stale scan');
  assert.equal((await stateOf()).status,'cancelled');
  assert.equal(await confirmationAudit(),1);
  assert.equal(await get("select status v from platform_private.mobilerun_reply_scans where id=$1",[scan]),'cancelled');
 }finally{await db.close();}
});

test('legacy dedicated rooms can be explicitly authorized without touching dispatch or prior jobs',async()=>{
 const db=new PGlite();
 const root='U'+'a'.repeat(32),staff='U'+'b'.repeat(32);
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219002000_mobilerun_multishop_payload.sql','20261219003000_mobilerun_shop_activation.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql']){
   await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations',file),'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants(id,runtime_schema,slug,status) values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61','active'),($2,'business_outside','other','active')",[A,B]);
  await db.query("insert into public.admins values ($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,staff]);
  await db.query("insert into platform_private.super_admins values ($1,$2,true,true)",[A,root]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)",[A]);
  const settings=(actor=root,action='read',mode=null,epoch=null,revision=null,names=null)=>get('select public.platform_mobilerun_route_settings($1,$2,$3,$4,$5,$6,$7) v',[actor,A,action,mode,epoch,revision,names]);
  const saved=await settings(root,'save','dedicated',null,null,['合成房一','合成房二']);
  const consent=(actor=root,approved=true,epoch=saved.epoch,rev=saved.revision)=>get(
   'select public.platform_mobilerun_activate_confirmed_shop($1,$2,$3,$4,$5) v',[actor,A,epoch,rev,approved]);
  const rooms=(await db.query("select destination_id from platform_private.mobilerun_destination_targets($1) order by destination_id",[A])).rows;
  await db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,granted_at,expires_at) values($1,$2,$3,now()-interval '1 hour','infinity')",[A,rooms[0].destination_id,saved.epoch]);
  const availability=(dest,when)=>get('select platform_private.mobilerun_current_contact_grant($1,$2,$3,$4,$5) v',[A,dest,saved.epoch,first,when]);
  const jobTime=await get("select clock_timestamp()::text v");
  await db.query("insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,created_at) values($1,$2,now(),$3)",[A,first,jobTime]);
  assert.equal(await availability(rooms[1].destination_id,jobTime),false);
  await assert.rejects(consent(staff),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(consent(root,false),/RELAY_CONTACT_GRANTS_REQUIRED/);
  await assert.rejects(consent(root,true,saved.epoch,second),/RELAY_ROUTE_CHANGED/);
  assert.equal((await settings()).activation.contactAuthorizationRequired,true);
  const grants=async()=> (await db.query("select tenant_id,destination_id,granted_at::text,confirmed_revision from platform_private.mobilerun_contact_grants order by destination_id")).rows;
  const original=(await grants())[0];
  assert.equal(await consent(),true);
  assert.equal((await settings()).activation.contactAuthorizationRequired,false);
  assert.equal((await settings()).activation.state,'legacy');
  const issued=await grants();
  assert.equal(issued.length,2);
  assert.ok(issued.every(g=>g.tenant_id===A));
  assert.deepEqual(issued.find(g=>g.destination_id===original.destination_id),original);
  assert.equal(await consent(),true);
  assert.deepEqual(await grants(),issued,'retry must not move the authorization cutoff');
  assert.equal(await availability(rooms[1].destination_id,jobTime),false);
  assert.equal(await availability(rooms[1].destination_id,await get("select clock_timestamp()::text v")),true);
  assert.equal(await get("select enabled v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[A]),true);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs"),1);
  assert.equal(await get("select status v from platform_private.mobilerun_booking_relay_jobs"),'queued');
  await settings(root,'save','off',saved.epoch,saved.revision,[]);
  await assert.rejects(consent(),/RELAY_ROUTE_CHANGED/);
 }finally{await db.close();}
});

test('AC-RELAY-SWITCH-001 retains ordered rooms while disabled, fences queued and stale saves for legacy and native shops',async()=>{
 const db=new PGlite(),root='U'+'a'.repeat(32),staff='U'+'b'.repeat(32);
 const schema='business_'+B.replaceAll('-','');
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create schema ${schema};
   create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219003000_mobilerun_shop_activation.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261222073300_mobilerun_explicit_route_switch.sql'])
   await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations',file),'utf8'));
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61','active','既有店',null),($2,$3,'native-shop','active','新店',null)",[A,B,schema]);
  await db.query("insert into public.admins values($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,staff]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[A,root]);
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)',[A]);
  const old=(t,n)=>get('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,t,n]);
  const rooms=['合成甲','合成乙'];
  const a=await old(A,rooms),b=await old(B,rooms);
  const save=(actor,t,state,names,on)=>get('select public.platform_mobilerun_save_route_switch($1,$2,$3,$4,$5,$6) v',[actor,t,state.epoch,state.revision,names,on]);
  const enqueue=(t,id)=>get("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[t,id]);
  assert.equal(await enqueue(A,first),true);assert.equal(await enqueue(B,first),true);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id='synthetic-active' where tenant_id=$1 and chat_name='合成甲'",[A]);
  await assert.rejects(save(staff,A,a,rooms,false),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(save(root,A,a,rooms,null),/RELAY_ROUTE_INVALID/);
  const offA=await save(root,A,a,rooms,false);
  assert.equal(offA.mode,'off');assert.deepEqual(offA.names,rooms);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='cancelled'",[A]),1);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='running'",[A]),1);
  assert.equal(await enqueue(A,second),false,'legacy fallback must not enqueue while switched off');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='queued'",[B]),2,'other merchant untouched');
  await assert.rejects(save(root,A,a,rooms,true),/RELAY_CONFIG_CONFLICT/);
  const offB=await save(root,B,b,rooms,false);
  assert.deepEqual(offB.names,rooms);assert.equal(offB.activation.enabled,false);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='cancelled'",[B]),2);
  assert.equal(await enqueue(B,second),false);
  await assert.rejects(save(root,B,offB,[],true),/RELAY_ROUTE_INVALID/);
  const onA=await save(root,A,offA,rooms,true),onB=await save(root,B,offB,rooms,true);
  assert.equal(onA.mode,'dedicated');assert.equal(onB.activation.enabled,true);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1",[second]),0,'disabled events never backfill');
  assert.equal(await enqueue(A,third),true);assert.equal(await enqueue(B,third),true);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 and status='queued'",[third]),4);
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_save_route_switch(text,uuid,uuid,uuid,text[],boolean)','execute') v"),false);
 }finally{await db.close();}
});

test('AC-RELAY-QUOTA-001 finite merchant quota reserves ordered destinations and charges only confirmed sends',async()=>{
 const db=new PGlite(),root='U'+'a'.repeat(32),staff='U'+'b'.repeat(32),schema='business_'+B.replaceAll('-','');
 const next='20000000-0000-4000-8000-000000000004',later='20000000-0000-4000-8000-000000000005';
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create schema business_0870f970075f444dba5388374ffc2706;
   create table business_0870f970075f444dba5388374ffc2706.bookings(id uuid primary key,status text);
   create schema ${schema}; create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);
   create table ${schema}.bookings(id uuid primary key,updated_at timestamptz,contact_source text,status text,start_at timestamp,party_size int,technician_id uuid,member_id uuid,service_recipient_member_id uuid,contact_salutation text);
   create table ${schema}.booking_technicians(id uuid,name text);
   create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
   create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
   create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
   create table ${schema}.booking_services(id uuid,female_requires_female_technician boolean);
   create table ${schema}.members(id uuid,salutation text);`);
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219002000_mobilerun_multishop_payload.sql','20261219003000_mobilerun_shop_activation.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql','20261222073300_mobilerun_explicit_route_switch.sql','20261222074000_mobilerun_merchant_forwarding_quota.sql','20261222084301_mobilerun_female_onsite_snapshot.sql','20261222084302_mobilerun_start_empty_stop.sql','20261222084303_mobilerun_cancelled_live_guard.sql','20261222105300_mobilerun_cancel_per_delivered_room.sql','20261222122400_mobilerun_relay_phase_observation.sql']){
   if(file==='20261219103200_mobilerun_contact_failure_reason.sql')await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261219003500_mobilerun_queue_cleanup.sql'),'utf8'));
   await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations',file),'utf8'));
  }
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61','active','既有店',null),($2,$3,'native','active','新店',null)",[A,B,schema]);
  await db.query("insert into public.admins values($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,staff]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[A,root]);
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)',[A]);
  const rooms=['Z先設定','A後設定'];
  await get('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,B,rooms]);
  await get('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,A,rooms]);
  const quota=(actor,t,action='read',value=null,rev=null)=>get('select public.platform_mobilerun_quota_settings($1,$2,$3,$4,$5) v',[actor,t,action,value,rev]);
  const read=(t=B)=>quota(root,t);
  const enqueue=(t,id)=>get("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[t,id]);
  const jobs=async(t,id)=>(await db.query('select chat_name,status,failure_reason,quota_state from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 order by chat_name desc',[t,id])).rows;
  const balance=async(r,res,avail)=>{const q=await read();assert.deepEqual([q.remaining,q.reserved,q.available],[r,res,avail]);return q;};
  assert.equal((await read()).unlimited,true);
  await assert.rejects(quota(staff,B,'set',1),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(quota(root,B,'set',-1),/RELAY_QUOTA_INVALID/);
  const q1=await quota(root,B,'set',1);assert.equal(q1.unlimited,false);
  await enqueue(B,first);await balance(1,1,0);
  assert.deepEqual(await jobs(B,first),[
   {chat_name:rooms[0],status:'queued',failure_reason:null,quota_state:'reserved'},
   {chat_name:rooms[1],status:'cancelled',failure_reason:'quota_exhausted',quota_state:null}
  ]);
  assert.equal(await enqueue(B,first),false,'duplicate event cannot reserve again');
  await enqueue(B,second);await balance(1,1,0);
  assert.ok((await jobs(B,second)).every(j=>j.status==='cancelled'&&j.failure_reason==='quota_exhausted'));
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[second]);
  await enqueue(A,second);assert.ok((await jobs(A,second)).every(j=>j.status==='queued'&&j.quota_state===null));
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled',failure_reason='route_revoked' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,first,rooms[0]]);
  const released=await balance(1,0,1);
  await enqueue(B,third);await balance(1,1,0);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id='synthetic-sent' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,third,rooms[0]]);
  await balance(1,1,0);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,third,rooms[0]]);
  const depleted=await balance(0,0,0);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,third,rooms[0]]);
  await balance(0,0,0);
  await assert.rejects(quota(root,B,'topup',2,released.revision),/RELAY_CONFIG_CONFLICT/);
  await quota(root,B,'topup',2,depleted.revision);
  await balance(2,0,2);await enqueue(B,next);await balance(2,2,0);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='review',failure_reason='uncertain' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,next,rooms[0]]);
  await balance(2,2,0);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[B,next,rooms[1]]);
  const unknown=await balance(1,1,0);await enqueue(B,later);await balance(1,1,0);
  assert.ok((await jobs(B,later)).every(j=>j.status==='cancelled'));
  const unlimited=await quota(root,B,'set',0,(await read()).revision);assert.equal(unlimited.unlimited,true);assert.equal(unlimited.reserved,1);
  assert.equal((await read(A)).unlimited,true);
  // Existing queued messages admitted under unlimited, before a finite setting,
  // are fenced by the new balance without changing any already sent history.
  const finiteA=await quota(root,A,'set',1);
  assert.deepEqual([finiteA.remaining,finiteA.reserved,finiteA.available],[1,1,0]);
  assert.deepEqual((await jobs(A,second)).map(j=>[j.chat_name,j.status,j.failure_reason]),[
   [rooms[0],'queued',null],[rooms[1],'cancelled','quota_exhausted']
  ]);
  assert.equal((await read(B)).unlimited,true,'other merchant quota is intact');
  const backToFinite=await quota(root,B,'set',1,unlimited.revision);
  assert.deepEqual([backToFinite.remaining,backToFinite.reserved,backToFinite.available],[1,1,0]);
  const refill=await quota(root,B,'topup',1,backToFinite.revision);
  assert.deepEqual([refill.remaining,refill.reserved,refill.available],[2,1,1]);
  assert.ok((await jobs(B,later)).every(j=>j.status==='cancelled'),'manual credits cannot replay old events');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_merchant_quota_changes where tenant_id=$1 and action='topup'",[B]),2);
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_quota_settings(text,uuid,text,integer,uuid)','execute') v"),false);
  const usage=await get('select public.platform_mobilerun_merchant_usage($1) v',[B]);
  assert.deepEqual(usage,{expiresAt:null,forwardingQuota:{unlimited:false,available:1,reserved:1}});
  assert.equal(Object.hasOwn(usage.forwardingQuota,'revision'),false,'ordinary display must not return an editable revision');
  const empty='10000000-0000-4000-8000-000000000003';
  await db.query("insert into platform_private.tenants values($1,null,'empty','active','空商家',null)",[empty]);
  assert.deepEqual(await get('select public.platform_mobilerun_merchant_usage($1) v',[empty]),{expiresAt:null,forwardingQuota:null});
  assert.equal(await get("select has_function_privilege('authenticated','public.platform_mobilerun_merchant_usage(uuid)','execute') v"),false);
  const cancelled='20000000-0000-4000-8000-000000000006';
  // Exercise the deployed deferred audit trigger from the same transaction
  // sequence as direct cancellation: status update, then member audit.
  const audit=async(id,action)=>db.query(`insert into ${schema}.booking_audit_events values('member','success','booking',$2,$1)`,[id,action]);
  const record=async(id)=>{
   await db.query(`insert into ${schema}.bookings values($1,now(),'member','pending','2099-01-01 09:30',1,null,null,null,null)`,[id]);
   await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'合成腳底',1,null)`,[id]);
  };
  const cancelDirect=async(id)=>{
   await db.exec('begin');
   try{
    await db.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[id]);
    await audit(id,'BOOKING_CANCELLED_DIRECT');await db.exec('commit');
   }catch(error){await db.exec('rollback');throw error;}
  };
  await record(cancelled);await audit(cancelled,'BOOKING_REQUESTED');await balance(2,2,0);
  await cancelDirect(cancelled);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[B,cancelled]),1);
  await balance(2,1,1);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[B,cancelled]),0);
  assert.ok((await jobs(B,cancelled)).every(j=>j.status==='cancelled'));
  const claimedBooking='20000000-0000-4000-8000-000000000007',lease='30000000-0000-4000-8000-000000000001';
  await record(claimedBooking);await audit(claimedBooking,'BOOKING_REQUESTED');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '1 minute' where tenant_id=$1",[B,lease]);
  const claimed=await get('select platform_private.mobilerun_relay_claim($1,$2) v',[B,lease]);assert.ok(claimed);
  const authorize=()=>get('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[B,lease,claimed,rooms[0]]);
  assert.equal(await authorize(),true);
  await cancelDirect(claimedBooking);
  assert.equal(await authorize(),false,'final submit check must reject a booking cancelled after claim');
  assert.equal(await get("select public.mobilerun_relay_record_outcome($1,$2,$3,'cancelled','route_revoked') v",[B,lease,claimed]),true);
  assert.equal((await jobs(B,claimedBooking))[0].failure_reason,'booking_cancelled');
  await balance(2,1,1);
  // The audit trigger intentionally catches relay enqueue exceptions so a
  // user's cancellation can still commit; a missing tombstone must not
  // make the already-cancelled booking eligible for dispatch.
  const missedQueued='20000000-0000-4000-8000-000000000011',missedClaimed='20000000-0000-4000-8000-000000000012';
  const originalEnqueue=await get("select pg_get_functiondef('platform_private.mobilerun_relay_enqueue_snapshot(uuid,uuid,timestamptz,text,jsonb,boolean)'::regprocedure) v");
  const auditFailure=originalEnqueue.replace("if p_kind='cancelled' then","if p_kind='cancelled' then raise exception 'SYNTHETIC_CANCEL_ENQUEUE_FAILURE';");
  assert.notEqual(auditFailure,originalEnqueue);
  await db.exec(auditFailure);
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[missedQueued]);
  await record(missedQueued);await audit(missedQueued,'BOOKING_REQUESTED');await cancelDirect(missedQueued);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[B,missedQueued]),0);
  assert.ok((await jobs(B,missedQueued)).some(j=>j.status==='queued'),'cancellation itself succeeds despite unavailable audit relay');
  assert.equal(await get('select platform_private.mobilerun_relay_claim($1,$2) v',[B,lease]),null,'live cancelled booking blocks a claim even without tombstone');
  await db.exec('select platform_private.mobilerun_cleanup_queued()');
  assert.ok((await jobs(B,missedQueued)).every(j=>j.status==='cancelled'));
  assert.equal((await jobs(B,missedQueued))[0].failure_reason,'booking_cancelled');
  await balance(2,1,1);
  await record(missedClaimed);await audit(missedClaimed,'BOOKING_REQUESTED');
  const oldClaim=await get('select platform_private.mobilerun_relay_claim($1,$2) v',[B,lease]);assert.ok(oldClaim);
  await cancelDirect(missedClaimed);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[B,missedClaimed]),0);
  assert.equal(await get('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[B,lease,oldClaim,rooms[0]]),false,'last checkpoint rechecks live status despite missing tombstone');
  assert.equal(await get("select public.mobilerun_relay_record_outcome($1,$2,$3,'cancelled','route_revoked') v",[B,lease,oldClaim]),true);
  assert.equal((await jobs(B,missedClaimed))[0].failure_reason,'booking_cancelled');
  await balance(2,1,1);
  await db.exec(originalEnqueue);
  // Missing or invalid booking in B cannot borrow the same UUID in A.
  const missing='20000000-0000-4000-8000-000000000013';
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[missing]);
  assert.equal(await enqueue(B,missing),true);
  assert.equal(await get('select platform_private.mobilerun_relay_claim($1,$2) v',[B,lease]),null,'unknown booking state refuses dispatch instead of reading another business');
  await db.exec('select platform_private.mobilerun_cleanup_queued()');
  assert.equal((await jobs(B,missing))[0].failure_reason,'route_revoked');
  await balance(2,1,1);
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_booking_live_disposition(platform_private.mobilerun_booking_relay_jobs)','execute') v"),false);
  const legacyMissed='20000000-0000-4000-8000-000000000014';
  await quota(root,A,'topup',1,(await read(A)).revision);
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[legacyMissed]);
  assert.equal(await enqueue(A,legacyMissed),true);
  await db.query("update business_0870f970075f444dba5388374ffc2706.bookings set status='cancelled' where id=$1",[legacyMissed]);
  await db.exec('select platform_private.mobilerun_cleanup_queued()');
  assert.equal((await jobs(A,legacyMissed))[0].failure_reason,'booking_cancelled','legacy real booking lookup also fails closed before claiming');
  assert.equal((await read(A)).reserved,1,'legacy cancellation releases only its own held point');
  // A cancellation while the device is starting retracts the only B job.
  // A still queued in another merchant blocks stopping on the same lease.
  const worker=(action,value=null,key=lease)=>get('select public.mobilerun_relay_worker($1,$2,$3,null,$4) v',[B,action,key,value]);
  const beginBoot=async(id)=>{
   await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=$1",[B]);
   await record(id);await audit(id,'BOOKING_REQUESTED');
   assert.equal(await worker('resume'),true);
   await cancelDirect(id);
  };
  const bootOther='20000000-0000-4000-8000-000000000008';
  await beginBoot(bootOther);
  assert.equal(await worker('reconcile_start','ready','30000000-0000-4000-8000-000000000099'),null,'stale lease cannot reserve stop');
  assert.equal(await worker('reconcile_start','not-ready'),null);
  assert.equal(await worker('reconcile_start','ready'),'owned','another merchant still has work');
  assert.equal((await jobs(A,second))[0].status,'queued');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled',failure_reason='route_revoked' where tenant_id=$1 and status='queued'",[A]);
  const bootEmpty='20000000-0000-4000-8000-000000000009';
  await beginBoot(bootEmpty);
  const startupObserved=await worker('reconcile_start','ready_observed');
  assert.equal(startupObserved.phase,'stopping','empty global queue skips idle countdown');
  assert.ok(Number.isSafeInteger(startupObserved.phaseElapsedMs)&&startupObserved.phaseElapsedMs>=0);
  assert.equal(await worker('reconcile_start','ready'),null,'same startup cannot reserve a second stop');
  const laterJob='20000000-0000-4000-8000-000000000010';
  await record(laterJob);await audit(laterJob,'BOOKING_REQUESTED');
  assert.equal((await jobs(B,laterJob))[0].status,'queued','arrival during stop reservation remains queued');
  assert.equal((await worker('snapshot')).phase,'stopping');
  const stopObserved=await worker('reconcile','stopped_observed');
  assert.equal(stopObserved.changed,true);
  assert.ok(Number.isSafeInteger(stopObserved.phaseElapsedMs)&&stopObserved.phaseElapsedMs>=0);
  assert.deepEqual(await worker('reconcile','stopped_observed'),{changed:false});
  assert.equal(await worker('resume'),true,'new work can wake after the observed stop');
  // Latest acceptance: cancellation is independently decided by each room.
  await cancelDirect(laterJob);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned' where tenant_id=$1",[B]);
  await quota(root,B,'topup',20,(await read()).revision);
  const partial='20000000-0000-4000-8000-000000000015';
  const outcome=(job,state,reason=null)=>get('select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[B,lease,job,state,reason]);
  const roomsFor=async id=>(await db.query("select chat_name,event_kind,status,failure_reason,quota_state,id from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 order by chat_name desc,event_kind",[B,id])).rows;
  const claimSent=async(id,finish=true)=>{
   const jid=await get('select platform_private.mobilerun_relay_claim($1,$2) v',[B,lease]);
   const job=(await roomsFor(id)).find(j=>j.id===jid);
   assert.ok(job);assert.ok(rooms.includes(job.chat_name));
   assert.equal(await get('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[B,lease,jid,job.chat_name]),true);
   assert.equal(await get("select public.mobilerun_relay_worker($1,'record_task',$2,$3,$4) v",[B,lease,jid,"synthetic-"+jid]),true);
   if(finish)assert.equal(await outcome(jid,'sent'),true);
   return {id:jid,chat:job.chat_name};
  };
  await record(partial);await audit(partial,'BOOKING_REQUESTED');const sentOriginal=await claimSent(partial);
  const beforeCancel=await read();
  await cancelDirect(partial);
  const partialJobs=await roomsFor(partial),unsentRoom=rooms.find(r=>r!==sentOriginal.chat);
  assert.deepEqual(partialJobs.filter(j=>j.event_kind==='cancelled').map(j=>[j.chat_name,j.status]),[[sentOriginal.chat,'queued']], 'only the room with confirmed original delivery receives cancellation');
  assert.equal(partialJobs.find(j=>j.event_kind==='created'&&j.chat_name===sentOriginal.chat).status,'sent');
  assert.equal(partialJobs.find(j=>j.event_kind==='created'&&j.chat_name===unsentRoom).status,'cancelled');
  assert.equal((await read()).reserved,beforeCancel.reserved,'one released creation credit, one reserved cancel credit');
  await audit(partial,'BOOKING_CANCELLED_DIRECT');
  assert.equal((await roomsFor(partial)).filter(j=>j.event_kind==='cancelled').length,1,'same event not replayed');
  await claimSent(partial);
  assert.equal((await roomsFor(partial)).find(j=>j.event_kind==='cancelled').quota_state,'charged');
  // In-flight before the cancellation: defer until actual successful receipt.
  const delayed='20000000-0000-4000-8000-000000000016';
  await record(delayed);await audit(delayed,'BOOKING_REQUESTED');const inflight=await claimSent(delayed,false);
  await cancelDirect(delayed);
  assert.equal((await roomsFor(delayed)).filter(j=>j.event_kind==='cancelled').length,0);
  assert.equal(await outcome(inflight.id,'sent'),true);
  assert.deepEqual((await roomsFor(delayed)).filter(j=>j.event_kind==='cancelled').map(j=>[j.chat_name,j.status]),[[inflight.chat,'queued']]);
  assert.equal(await outcome(inflight.id,'sent'),false,'duplicate provider result cannot enqueue twice');
  await claimSent(delayed);
  // Uncertain original delivery is neither confirmed nor safe to retry.
  const uncertain='20000000-0000-4000-8000-000000000017';
  await record(uncertain);await audit(uncertain,'BOOKING_REQUESTED');const pending=await claimSent(uncertain,false);
  await cancelDirect(uncertain);assert.equal(await outcome(pending.id,'review','uncertain'),true);
  assert.equal((await roomsFor(uncertain)).filter(j=>j.event_kind==='cancelled').length,0);
  assert.equal((await roomsFor(uncertain)).find(j=>j.id===pending.id).quota_state,'reserved');
  const deferred= id=>get("select deferred_cancel v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[B,id]);
  assert.equal(await deferred(delayed),null,'confirmed late resolution clears transient snapshot');
  assert.equal(await deferred(uncertain),null,'uncertain terminal outcome does not replay or retain transient snapshot');
  const both='20000000-0000-4000-8000-000000000018';
  await record(both);await audit(both,'BOOKING_REQUESTED');
  await audit(both,'BOOKING_CANCELLATION_REQUESTED'); // obsolete application alone does not retract or send.
  assert.equal((await roomsFor(both)).filter(j=>j.event_kind==='cancelled').length,0);
  assert.ok((await roomsFor(both)).every(j=>j.status==='queued'));
  await claimSent(both);await claimSent(both);
  // A cancellation itself also costs one point per successfully delivered room.
  // Existing uncertain credits remain held; exactly one new available point.
  const prior=await read();await quota(root,B,'set',prior.reserved+1,prior.revision);
  await cancelDirect(both);
  assert.deepEqual((await roomsFor(both)).filter(j=>j.event_kind==='cancelled').map(j=>[j.chat_name,j.status,j.failure_reason]),[
    [rooms[0],'queued',null],[rooms[1],'cancelled','quota_exhausted']
  ],'quota reserves first configured room, not the currently open room');
  await claimSent(both);
  const final=await read();assert.equal(final.available,0);assert.ok(final.remaining>=final.reserved&&final.reserved>=0);
  await quota(root,B,'topup',8,final.revision);
  const allDelivered='20000000-0000-4000-8000-000000000019';
  await record(allDelivered);await audit(allDelivered,'BOOKING_REQUESTED');await claimSent(allDelivered);await claimSent(allDelivered);
  await cancelDirect(allDelivered);
  assert.deepEqual((await roomsFor(allDelivered)).filter(j=>j.event_kind==='cancelled').map(j=>[j.chat_name,j.status]),rooms.map(room=>[room,'queued']));
  await claimSent(allDelivered);await claimSent(allDelivered);
  assert.equal((await roomsFor(allDelivered)).filter(j=>j.event_kind==='cancelled'&&j.quota_state==='charged').length,2);
  // Another room is removed and a new name added after both original sends.
  // The surviving original room remains independent; never send historical facts
  // to the new room or to a revoked/re-added binding.
  const routeChanged='20000000-0000-4000-8000-000000000020';
  await record(routeChanged);await audit(routeChanged,'BOOKING_REQUESTED');await claimSent(routeChanged);await claimSent(routeChanged);
  const route=await get("select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,B]);
  await get('select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5) v',[root,B,route.epoch,route.revision,[rooms[0],'新聊天室']]);
  await cancelDirect(routeChanged);
  assert.deepEqual((await roomsFor(routeChanged)).filter(j=>j.event_kind==='cancelled').map(j=>[j.chat_name,j.status]),[[rooms[0],'queued']]);
  await claimSent(routeChanged);
  assert.equal((await roomsFor(routeChanged)).filter(j=>j.event_kind==='cancelled'&&j.quota_state==='charged').length,1);

  // AC-RELAY-QUOTA-DELTA: the legacy zero/unlimited switch discarded the
  // underlying balance. Upgrade with an outstanding reserved job.
  const legacyJob='20000000-0000-4000-8000-000000000022';
  await quota(root,A,'set',1,(await read(A)).revision);
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[legacyJob]);
  await enqueue(A,legacyJob);
  assert.equal((await read(A)).reserved,1);
  await quota(root,A,'set',0,(await read(A)).revision);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261222114000_mobilerun_quota_delta.sql'),'utf8'));
  const legacy=await read(A);
  assert.equal(legacy.unlimited,true);assert.equal(legacy.reserved,1);
  assert.equal(await get('select remaining v from platform_private.mobilerun_merchant_quotas where tenant_id=$1',[A]),1);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[A,legacyJob,rooms[0]]);
  assert.equal(await get('select remaining v from platform_private.mobilerun_merchant_quotas where tenant_id=$1',[A]),0);
  const finiteAgain=await quota(root,A,'unlimited-off',0,(await read(A)).revision);
  assert.deepEqual([finiteAgain.remaining,finiteAgain.reserved,finiteAgain.available],[0,0,0]);
  for(const [op,val] of [['set',5],['topup',5],['increase',0],['decrease',0],['increase',-1],['unlimited-on',1]]) {
   await assert.rejects(quota(root,B,op,val,(await read()).revision),/RELAY_QUOTA_INVALID/);
  }
  await assert.rejects(quota(staff,B,'increase',1,(await read()).revision),/PLATFORM_ADMIN_REQUIRED/);
  const start=await read();
  const increased=await quota(root,B,'increase',3,start.revision);
  assert.equal(increased.remaining,start.remaining+3);
  await assert.rejects(quota(root,B,'decrease',1,start.revision),/RELAY_CONFIG_CONFLICT/);
  await assert.rejects(quota(root,B,'decrease',increased.available+1,increased.revision),/RELAY_QUOTA_BELOW_RESERVED/);
  await assert.rejects(quota(root,B,'increase',2147483647,increased.revision),/RELAY_QUOTA_INVALID/);
  const decreased=await quota(root,B,'decrease',2,increased.revision);
  assert.equal(decreased.remaining,increased.remaining-2);
  const toggle=await quota(root,B,'unlimited-on',0,decreased.revision);
  assert.equal(toggle.unlimited,true);assert.equal(toggle.remaining,null);
  assert.equal(toggle.reserved,decreased.reserved);
  await assert.rejects(quota(root,B,'increase',1,toggle.revision),/RELAY_QUOTA_INVALID/);
  await assert.rejects(quota(root,B,'decrease',1,toggle.revision),/RELAY_QUOTA_INVALID/);
  // Previously reserved unknown outcome is still charged exactly once.
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',failure_reason=null where id=$1",[pending.id]);
  assert.equal(await get('select remaining v from platform_private.mobilerun_merchant_quotas where tenant_id=$1',[B]),decreased.remaining-1);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[pending.id]);
  assert.equal(await get('select remaining v from platform_private.mobilerun_merchant_quotas where tenant_id=$1',[B]),decreased.remaining-1);
  const unlimitedJob='20000000-0000-4000-8000-000000000021';
  await record(unlimitedJob);await audit(unlimitedJob,'BOOKING_REQUESTED');
  assert.ok((await roomsFor(unlimitedJob)).every(j=>j.quota_state===null));
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where tenant_id=$1 and booking_id=$2",[B,unlimitedJob]);
  assert.equal(await get('select remaining v from platform_private.mobilerun_merchant_quotas where tenant_id=$1',[B]),decreased.remaining-1);
  const restored=await quota(root,B,'unlimited-off',0,(await read()).revision);
  assert.equal(restored.remaining,decreased.remaining-1);
  assert.equal(restored.reserved,decreased.reserved-1);
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_merchant_quota_changes where tenant_id=$1 and action in ('increase','decrease','unlimited-on','unlimited-off')",[B]),4);
  assert.equal(await get('select count(*)::int v from platform_private.mobilerun_merchant_quotas where remaining<reserved or reserved<0'),0);
  const active='20000000-0000-4000-8000-000000000023';
  await quota(root,A,'unlimited-on',0,(await read(A)).revision);
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[active]);
  await enqueue(A,active);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id='synthetic-active' where tenant_id=$1 and booking_id=$2 and chat_name=$3",[A,active,rooms[0]]);
  const activeQuota=await read(A);
  await assert.rejects(quota(root,A,'unlimited-off',0,activeQuota.revision),/RELAY_QUOTA_BELOW_RESERVED/);
  assert.deepEqual(await read(A),activeQuota,'failed switch rolls back flag and revision');
  assert.ok((await jobs(A,active)).some(j=>j.status==='running'&&j.quota_state===null));
  // Warm claim after a true durable sent receipt must still follow the
  // global oldest eligible merchant, and retain current quota/route guards.
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261222122300_mobilerun_relay_warm_claim.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261222143000_mobilerun_immediate_stop_after_receipt.sql'),'utf8'));
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled',failure_reason='route_revoked' where status in ('queued','running','submitting')");
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null");
  const bRoute=await get("select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,B]);
  await get('select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5) v',[root,B,bRoute.epoch,bRoute.revision,[rooms[0]]]);
  const bQuota=await read(B);
  await quota(root,B,'increase',5,bQuota.revision);
  const warmFirst='20000000-0000-4000-8000-000000000024',warmOther='20000000-0000-4000-8000-000000000025',warmNext='20000000-0000-4000-8000-000000000026';
  await record(warmFirst);await audit(warmFirst,'BOOKING_REQUESTED');
  const warmLease=await worker('acquire');
  assert.ok(warmLease);
  assert.equal(await worker('resume',null,warmLease),true);
  assert.equal(await worker('reconcile_start','ready',warmLease),'owned');
  const warmJob=await worker('claim',null,warmLease);
  assert.equal(warmJob.bookingId,warmFirst);
  assert.equal(await get("select public.mobilerun_relay_worker($1,'record_task',$2,$3,'warm-first') v",[B,warmLease,warmJob.id]),true);
  const warm=(id=warmJob.id,token=warmLease,tenant=B)=>get('select public.mobilerun_relay_claim_warm($1,$2,$3) v',[tenant,token,id]);
  const immediateStop=(id=warmJob.id,token=warmLease,tenant=B)=>get('select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,token,id]);
  assert.equal(await immediateStop(),false,'running job is not a durable final receipt');
  assert.equal(await warm(),null,'active original cannot claim next');
  await db.query("insert into business_0870f970075f444dba5388374ffc2706.bookings values($1,'pending')",[warmOther]);
  await enqueue(A,warmOther);
  await record(warmNext);await audit(warmNext,'BOOKING_REQUESTED');
  assert.equal(await get("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[B,warmLease,warmJob.id]),true);
  assert.equal(await warm(warmJob.id,'30000000-0000-4000-8000-000000000099'),null,'stale lease');
  assert.equal(await warm(warmJob.id,warmLease,A),null,'other merchant cannot use this lease or previous receipt');
  assert.equal(await immediateStop(),false,'other merchant pending forbids stopping');
  assert.equal(await immediateStop(warmJob.id,'30000000-0000-4000-8000-000000000099'),false,'stale lease cannot reserve stop');
  assert.equal(await immediateStop(warmJob.id,warmLease,A),false,'other merchant cannot use this receipt or lease');
  assert.equal(await warm(),null,'older other shop must receive its normal turn');
  assert.equal((await jobs(B,warmNext))[0].status,'queued');
  // Simulate the other shop's cancellation, not as a production action.
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled',failure_reason='route_revoked' where tenant_id=$1 and booking_id=$2 and status='queued'",[A,warmOther]);
  assert.equal(await immediateStop(),false,'same tenant remaining work forbids stop');
  const after=await warm();
  assert.equal(after.bookingId,warmNext);
  assert.equal(after.destination,rooms[0]);
  assert.ok(Number.isSafeInteger(after.queueElapsedMs));
  assert.equal(await immediateStop(),false,'active newer work forbids stop');
  assert.equal(await warm(),null,'only one active entry; repeated claim blocked');
  assert.equal((await jobs(B,warmNext))[0].quota_state,'reserved','warm claim cannot spend reserved credit before confirmation');
  assert.equal(await get("select public.mobilerun_relay_worker($1,'record_task',$2,$3,'warm-next') v",[B,warmLease,after.id]),true);
  assert.equal(await get("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[B,warmLease,after.id]),true);
  assert.equal((await jobs(B,warmNext))[0].quota_state,'charged');
  assert.equal(await warm(after.id),null,'no eligible queue, no replay or charge');
  assert.equal(await worker('reserve_stop',null,warmLease),false,'ordinary fallback still requires idle grace');
  assert.equal(await immediateStop(after.id),true,'durably confirmed final receipt reserves stop immediately');
  assert.equal(await immediateStop(after.id),false,'repeat cannot reserve another stop');
  assert.equal(await get('select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[B]),'stopping');
  const late='20000000-0000-4000-8000-000000000027';
  await record(late);await audit(late,'BOOKING_REQUESTED');
  assert.equal((await jobs(B,late))[0].status,'queued','late arrival remains queued while stopping');
  assert.equal(await worker('claim',null,warmLease),null,'never send while stopping');
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)','execute') v"),false);
  assert.equal(await get("select has_function_privilege('anon','public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)','execute') v"),false);
  assert.equal(await get("select has_function_privilege('service_role','public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)','execute') v"),true);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_claim_warm(uuid,uuid,uuid)','execute') v"),false);



 }finally{await db.close();}
});

test('AC-RELAY-ROOT-ROOMS-001: only named confirmed sends by event, including inactive routes; unauthorized scopes clear',async()=>{
 const db=new PGlite();
 try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private;
   create table platform_private.mobilerun_booking_relay_lanes(tenant_id uuid primary key, enabled boolean not null);
   create table platform_private.mobilerun_route_modes(tenant_id uuid primary key,mode text,epoch uuid);
   create table platform_private.mobilerun_booking_relay_jobs(id uuid primary key default gen_random_uuid(),tenant_id uuid,booking_id uuid,
      event_kind text,status text,chat_name text,acceptance_only boolean default false,updated_at timestamptz default clock_timestamp());
   create function public.platform_root_merchant_workbench_session(p_slug text,p_surface text,p_session_hash text) returns jsonb
   language plpgsql as $fn$ begin
    if p_surface<>'admin' or p_session_hash<>'root' or p_slug not in ('alpha','beta','disabled','settings-only') then raise exception 'WORKBENCH_SESSION_INVALID';end if;
    return jsonb_build_object('tenantId',case when p_slug='beta' then '10000000-0000-4000-8000-000000000002' else '10000000-0000-4000-8000-000000000001' end,'business',p_slug,'settingsOnly',p_slug='settings-only','features',jsonb_build_object('booking',p_slug<>'disabled'));
   end $fn$;`);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261222114100_mobilerun_root_sent_room_history.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261223070500_mobilerun_root_sent_room_times.sql'),'utf8'));
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes values($1,true),($2,true)",[A,B]);
  await db.query("insert into platform_private.mobilerun_route_modes values($1,'dedicated',gen_random_uuid()),($2,'dedicated',gen_random_uuid())",[A,B]);
  const load=(slug='alpha',ids=[first],session='root')=>get("select public.platform_root_mobilerun_sent_rooms($1,$2,$3) v",[slug,session,ids]);
  const insert=(tenant,booking,event,status,name,acceptance=false)=>db.query('insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,event_kind,status,chat_name,acceptance_only) values($1,$2,$3,$4,$5,$6)',[tenant,booking,event,status,name,acceptance]);
  const marker=(await load('alpha',[])).revision;
  assert.equal(typeof marker,'string');
  await insert(A,first,'created','sent','A 已收到');
  await insert(A,first,'created','sent','A 已收到');
  await insert(A,first,'created','queued','B 待送');
  await insert(A,first,'created','review','未知結果');
  await insert(A,first,'created','cancelled','失敗');
  await insert(A,first,'created','sent','測試',true);
  await insert(A,first,'created','sent',null);
  await insert(A,first,'cancelled','sent','A 取消');
  await insert(A,second,'created','sent','非指定預約');
  await insert(B,first,'created','sent','其他商家');
  await db.query(`update platform_private.mobilerun_booking_relay_jobs set updated_at=case
    when event_kind='cancelled' then '2026-12-23T01:03:10Z'::timestamptz
    else '2026-12-23T01:02:15Z'::timestamptz end
    where tenant_id=$1 and booking_id=$2 and status='sent' and not acceptance_only`,[A,first]);
  const result=await load();
  assert.notEqual(result.revision,marker);
  assert.deepEqual(result.rooms,{[first]:{created:['A 已收到'],cancelled:['A 取消']}});
  assert.deepEqual(result.receipts,{[first]:{created:[{name:'A 已收到',sentAt:'2026-12-23T01:02:15+00:00'}],cancelled:[{name:'A 取消',sentAt:'2026-12-23T01:03:10+00:00'}]}});
  assert.equal((await load('beta')).receipts[first].created[0].name,'其他商家');
  assert.deepEqual((await load('alpha',[third])).receipts,{});
  assert.deepEqual((await load('alpha',[])).receipts,{});
  assert.deepEqual((await load('beta')).rooms,{[first]:{created:['其他商家']}});
  assert.deepEqual((await load('alpha',[third])).rooms,{});
  assert.deepEqual((await load('alpha',[])).rooms,{});
  await db.query("update platform_private.mobilerun_route_modes set mode='off' where tenant_id=$1",[A]);
  const offResult=await load();
  assert.equal(typeof offResult.revision,'string','forwarding disabled must retain the marker for successful history');
  assert.deepEqual(offResult.rooms,result.rooms);
  assert.deepEqual(offResult.receipts,result.receipts);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set enabled=false where tenant_id=$1",[A]);
  assert.deepEqual((await load()).receipts,result.receipts,'lane disabled retains actual delivery history');
  await db.query("delete from platform_private.mobilerun_route_modes where tenant_id=$1",[A]);
  assert.deepEqual((await load()).receipts,result.receipts,'retired route preserves successful receipts');
  assert.deepEqual((await load('alpha',[third])).rooms,{},'off and never-sent booking stays empty');
  assert.equal(typeof (await load('alpha',[])).revision,'string','historical sync remains available with no active route');
  assert.deepEqual((await load('beta')).rooms,{[first]:{created:['其他商家']}});
  assert.deepEqual(await load('settings-only'),{revision:null,rooms:{}});
  assert.deepEqual(await load('disabled'),{revision:null,rooms:{}});
  await db.query("delete from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1",[A]);
  assert.deepEqual(await load(),{revision:null,rooms:{}},'off and never-sent tenant avoids extra detail lookup');
  assert.deepEqual(await load('disabled'),{revision:null,rooms:{}});
  await assert.rejects(load('alpha',[first],'ordinary'),/WORKBENCH_SESSION_INVALID/);
  for(const role of ['anon','authenticated'])assert.equal(await get("select has_function_privilege($1,'public.platform_root_mobilerun_sent_rooms(text,text,uuid[])','execute') v",[role]),false);
  assert.equal(await get("select has_function_privilege('service_role','public.platform_root_mobilerun_sent_rooms(text,text,uuid[])','execute') v"),true);
 } finally {await db.close();}
});

test('AC-RELAY-PHASE-TIMING-002: phase stamps survive lease updates and measure only actual durable observations',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  for(const migration of [sql,cancelSql,routingSql])await db.exec(migration);
  const migration=name=>readFileSync(resolve(__dirname,'../../supabase/migrations',name),'utf8');
  await db.exec("create function platform_private.mobilerun_queue_disposition(platform_private.mobilerun_booking_relay_jobs) returns text language sql stable as $$select null::text$$");
  await db.exec(migration('20261220003000_mobilerun_relay_queue_wait_observation.sql'));
  await db.exec(migration('20261222084302_mobilerun_start_empty_stop.sql'));
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'starting'),($2,true,'off')",[A,B]);
  await db.exec(migration('20261222122400_mobilerun_relay_phase_observation.sql'));
  const get=async(q,args=[])=>(await db.query(q,args)).rows[0]?.v;
  const run=(tenant,action,lease=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,null,$4) v',[tenant,action,lease,value]);
  const stamp=t=>get('select phase_changed_at::text v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[t]);
  const oldLease=await run(A,'acquire');
  assert.equal(await stamp(A),null,'migration and lease renewal never invent a preexisting reservation time');
  assert.deepEqual(await run(A,'reconcile_start',oldLease,'ready_observed'),{phase:'stopping'},'old unknown boot duration omitted');
  const stopStamp=await stamp(A);assert.ok(stopStamp);
  assert.equal(await run(A,'reconcile','30000000-0000-4000-8000-000000000099','stopped_observed'),null,'wrong lease cannot reconcile');
  assert.equal(await stamp(A),stopStamp);
  assert.equal(await run(A,'release',oldLease),true);
  const lease=await run(A,'acquire');
  assert.equal(await stamp(A),stopStamp,'release and acquire do not change the stop timestamp');
  const observed=await run(A,'reconcile',lease,'stopped_observed');
  assert.equal(observed.changed,true);assert.ok(Number.isSafeInteger(observed.phaseElapsedMs)&&observed.phaseElapsedMs>=0);
  const offStamp=await stamp(A);assert.notEqual(offStamp,stopStamp);
  const expectedMs=async(before,after)=>Number(await get('select floor(extract(epoch from ($2::timestamptz-$1::timestamptz))*1000)::bigint v',[before,after]));
  assert.equal(observed.phaseElapsedMs,await expectedMs(stopStamp,offStamp),'measurement is exactly the durable database transition interval');
  assert.deepEqual(await run(A,'reconcile',lease,'stopped_observed'),{changed:false});
  assert.equal(await stamp(A),offStamp);
  // Known boot: repeated phase/idle writes cannot reset the reservation.
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='starting' where tenant_id=$1",[A]);
  const startStamp=await stamp(A);assert.ok(startStamp);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=clock_timestamp() where tenant_id=$1",[A]);
  assert.equal(await stamp(A),startStamp);
  const startObserved=await run(A,'reconcile_start',lease,'ready_observed');
  assert.equal(startObserved.phase,'stopping');
  assert.equal(startObserved.phaseElapsedMs,await expectedMs(startStamp,await stamp(A)));
  assert.equal(await run(A,'reconcile',lease,'stopped'),true);
  // Legacy return shapes remain the original primitives.
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='starting' where tenant_id=$1",[A]);
  assert.equal(await run(A,'reconcile_start',lease,'ready'),'stopping');
  assert.equal(await run(A,'reconcile',lease,'stopped'),true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned' where tenant_id=$1",[A]);
  assert.deepEqual(await run(A,'reconcile',lease,'stopped_observed'),{changed:true},'unexpected stop without reservation is unmeasured');
  // The trigger protects timestamps on repeated updates. Simulate an invalid
  // historic clock only through a deliberately disabled trigger in this fixture.
  for(const invalid of ['infinity','2099-01-01T00:00:00Z']){
   await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='starting' where tenant_id=$1",[A]);
   await db.exec('alter table platform_private.mobilerun_booking_relay_lanes disable trigger mobilerun_relay_stamp_phase');
   await db.query('update platform_private.mobilerun_booking_relay_lanes set phase_changed_at=$2 where tenant_id=$1',[A,invalid]);
   await db.exec('alter table platform_private.mobilerun_booking_relay_lanes enable trigger mobilerun_relay_stamp_phase');
   assert.deepEqual(await run(A,'reconcile_start',lease,'ready_observed'),{phase:'stopping'});
   assert.equal(await run(A,'reconcile',lease,'stopped'),true);
  }
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_relay_stamp_phase()','execute') v"),false);
 }finally{await db.close();}
});

test('AC-REPLY-CONFIRM: real quoted-reply transaction invokes the existing member outbox once in the selected merchant only',async()=>{
 const setup=require('./fixtures/booking-event-setup.cjs');
 const h=await setup({fullPlatform:true}),{db,t,s,q,make,root,owner,memberLine}=h;
 try{
  const migration=name=>readFileSync(resolve(__dirname,'../../supabase/migrations',name),'utf8');
  await db.exec(`create schema if not exists net;create table net.calls(body jsonb);
   create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
   returns bigint language sql as $$insert into net.calls values($2);select 1::bigint$$;`);
  // No provider/LINE credentials, and any network call would be a local row.
  for(const content of [sql,cancelSql,routingSql])await db.exec(content);
  for(const file of ['20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql',
   '20261219001000_mobilerun_shared_device.sql','20261219001500_mobilerun_shared_dispatch.sql',
   '20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql',
   '20261219003000_mobilerun_shop_activation.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219004000_mobilerun_shop_status.sql',
   '20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql',
   '20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql',
   '20261219113200_mobilerun_recent_room_queue.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql',
   '20261222084301_mobilerun_female_onsite_snapshot.sql','20261222122200_mobilerun_device_webhook_wake.sql',
   '20261224090100_mobilerun_booking_reply_reference.sql','20261224090200_mobilerun_reply_scope.sql',
   '20261224090300_mobilerun_reply_scan_queue.sql','20261224090400_mobilerun_reply_review_receipt.sql','20261224090500_mobilerun_reply_scan_claim.sql',
   '20261224090600_mobilerun_reply_wake_gate.sql','20261224090700_mobilerun_reply_scope_fence.sql',
   '20261224090800_mobilerun_reply_worker.sql','20261224090900_mobilerun_reply_review_summary.sql'])await db.exec(migration(file));
  await db.exec(migration('20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
  await db.exec(migration('20261224091000_mobilerun_reply_confirmation.sql'));
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
  const room='合成共用櫃檯';
  // A second isolated merchant has its own exact same chat name.
  const other=await h.approve(owner,'other-shared-quote'),os=other.runtime_schema;
  const otherMember='U'+'7'.repeat(32);
  const om=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
     values($1,'QA-OTHER','ABCD123457','active','active',true) returning id v`,[otherMember]);
  await db.query(`update ${os}.members set is_test_account=false where id=$1`,[om]);
  await db.exec(`update ${os}.booking_settings set require_primary_technician=false,primary_technician_id=null,work_start_time='08:00',work_end_time='22:00';
    insert into ${os}.booking_service_types(name) values('QA')`);
  const osvc=await one(`insert into ${os}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('QA service',30,100,'QA',$1) returning id v`,[owner]);
  // The October business-template fixture predates the December item
  // gender columns used by the actual current relay snapshot trigger.
  for(const schema of [s,os])await db.exec(`alter table ${schema}.booking_participants add column if not exists gender text;
   alter table ${schema}.booking_services add column if not exists female_requires_female_technician boolean`);
  for(const id of [t.id,other.id]){
   const cfg=await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,id,[room]]);
   assert.equal(cfg.activation.enabled,true);
  }
  const a=await make();
  const b=await one(`select (${os}.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'')).id v`,
   ['BOOK-'+crypto.randomUUID(),om,[{technicianId:null,items:[{serviceId:osvc,quantity:1}]}]]);
  // The low-level booking-event fixture creates the booking via its RPC,
  // while the real member API then writes BOOKING_REQUESTED. Emit exactly
  // that synthetic audit to exercise the actual deferred relay trigger.
  const emitMemberAudit=(schema,line,booking)=>db.query(`insert into ${schema}.booking_audit_events
   (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}'::jsonb)`,[line,booking]);
  await emitMemberAudit(s,memberLine,a);
  await emitMemberAudit(os,otherMember,b);
  // Seed only the *provider receipt* in this isolated DB, no real device/send.
  const aRoom=await one('select destination_id v from platform_private.mobilerun_destination_targets($1)',[t.id]);
  const bRoom=await one('select destination_id v from platform_private.mobilerun_destination_targets($1)',[other.id]);
  for(const [tenant,booking] of [[t.id,a],[other.id,b]]){
   const job=await one("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,booking]);
   assert.ok(job,'member created original must pass through real relay audit trigger');
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where id=$1",[job,crypto.randomUUID()]);
  }
  const refA=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[t.id,a]);
  const refB=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,b]);
  assert.ok(refA&&refB&&refA!==refB);
  const save=async id=>one('select platform_private.mobilerun_reply_settings_write($1,true,30,$2::uuid[],null) v',[id,id===t.id?[aRoom]:[bRoom]]);
  await save(t.id);await save(other.id);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[t.id]);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_due() v'),1);
  const scan=await one("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[t.id]);
  const task=crypto.randomUUID(),lease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[t.id,lease]);
  await db.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id=$2 where id=$1",[scan,task]);
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  const finish=(refs,review=[])=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],$6::uuid[]) v',[t.id,lease,scan,task,refs,review])).rows[0].v;
  });
  const notices=()=>q("select channel,recipient,status from S.notice_outbox where booking_id=$1 and channel='member'",[a]);
  assert.deepEqual(await notices(),[]);
  assert.equal(await finish([refB]),false,'shared chat does not authorize another merchant');
  assert.equal((await h.state(a)).status,'pending');
  assert.deepEqual(await notices(),[]);
  assert.equal(await finish([refA]),true);
  assert.equal((await h.state(a)).status,'confirmed');
  assert.equal((await h.state(a)).confirmed_by,'system:line-quoted-reply');
  assert.deepEqual(await notices(),[{channel:'member',recipient:memberLine,status:'pending'}]);
  // AC952-012: the real deferred notice and system-source audit must share
  // the exact transaction timestamp and actual event key, not just booking ID.
  const linkedNotice=await q(`select a.target_id, a.created_at::text audit_time,
      o.created_at::text notice_time, o.event_key, o.status
    from S.booking_audit_events a join S.notice_outbox o on
      o.booking_id::text=a.target_id and o.channel='member'
      and o.created_at=a.created_at
      and o.event_key=a.target_id||':confirmed:'||a.created_at::text
    where a.target_id=$1 and a.action='BOOKING_CONFIRMED' and a.result='success'
      and a.actor_role='system' and a.actor_line_user_id='system:line-quoted-reply'
      and a.metadata->>'source'='line-quoted-reply'`,[a]);
  assert.equal(linkedNotice.length,1);
  assert.equal(linkedNotice[0].audit_time,linkedNotice[0].notice_time);
  assert.equal(linkedNotice[0].status,'pending');
  assert.equal(await finish([refA]),false);
  assert.equal((await notices()).length,1,'one member confirmation notice only');
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[b]),'pending');
  assert.equal(await one(`select count(*)::int v from ${os}.notice_outbox where booking_id=$1 and channel='member'`,[b]),0);
  // Subsequent independent scan: non-success/unclear remains pending; three
  // actual ordinary lifecycle operations occur after the read was submitted.
  const otherBookings=[];
  for(const [i,time] of [[0,'11:00'],[1,'12:00'],[2,'13:00']]){
   const line='U'+String(i+4).repeat(32);
   const member=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
     values($1,$2,$3,'active','active',true) returning id v`,[line,'QA-STALE-'+i,'ABCD12345'+i]);
   await db.query(`update ${os}.members set is_test_account=false where id=$1`,[member]);
   const id=await one(`select (${os}.create_group_booking_request_v2($1,$2,current_date+3,$3,$4,'')).id v`,
    ['BOOK-'+crypto.randomUUID(),member,time,[{technicianId:null,items:[{serviceId:osvc,quantity:1}]}]]);
   await emitMemberAudit(os,line,id);
   const job=await one("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,id]);
   assert.ok(job);
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where id=$1",[job,crypto.randomUUID()]);
   const ref=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,id]);
   otherBookings.push({id,ref});
  }
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[t.id]);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[other.id]);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_due() v'),1);
  const staleScan=await one("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[other.id]);
  const staleTask=crypto.randomUUID(),staleLease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[other.id,staleLease]);
  await db.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id=$2 where id=$1",[staleScan,staleTask]);
  // Three same-store originals: only the middle one receives a legitimate
  // reply; the two untouched originals must remain pending with no notice.
  await db.exec('begin');try{
   const middle=otherBookings[1],scope=await one('select platform_private.mobilerun_reply_scan_scope($1) v',[staleScan]);
   assert.ok(otherBookings.every(row=>scope.references.includes(row.ref)));
   const states=async()=>Promise.all(otherBookings.map(row=>one(`select status v from ${os}.bookings where id=$1`,[row.id])));
   const counts=async()=>Promise.all(otherBookings.map(row=>one(`select count(*)::int v from ${os}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[row.id])));
   const finishMiddle=()=>one('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],array[]::uuid[]) v',[other.id,staleLease,staleScan,staleTask,[middle.ref]]);
   assert.deepEqual(await states(),['pending','pending','pending']);assert.deepEqual(await counts(),[0,0,0]);
   assert.equal(await finishMiddle(),true);await db.exec('set constraints all immediate'); // exercise deferred outbox before rolling back this scenario
   assert.deepEqual(await states(),['pending','confirmed','pending']);assert.deepEqual(await counts(),[0,1,0]);
   assert.equal(await finishMiddle(),false);assert.deepEqual(await counts(),[0,1,0]);
  }finally{await db.exec('rollback');}
  // Human confirmation before our result uses the original helper/provenance.
  const [cancel,reject,human]=otherBookings;
  await db.query(`update ${os}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=clock_timestamp() where id=$1`,[cancel.id,owner]);
  await db.query(`update ${os}.bookings set status='rejected',rejected_by=$2,rejected_at=clock_timestamp() where id=$1`,[reject.id,owner]);
  const humanVersion=await one(`select updated_at::text v from ${os}.bookings where id=$1`,[human.id]);
  await db.query("select platform_private.confirm_authorized_merchant_booking($1,$2,$3,$4,'',null)",[os,owner,human.id,humanVersion]);
  const otherNoticeSnapshot=async()=>(await db.query(`select booking_id,event_key,channel,recipient from ${os}.notice_outbox order by booking_id,event_key,channel,recipient`)).rows;
  const before=await otherNoticeSnapshot();
  assert.equal(before.filter(row=>row.booking_id===human.id&&row.channel==='member'&&row.event_key.includes(':confirmed:')).length,1);
  assert.equal(await db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],$6::uuid[]) v',
    [other.id,staleLease,staleScan,staleTask,otherBookings.map(row=>row.ref),[refB]])).rows[0].v;
  }),true,'mixed stale success and unclear reply closes without new notifications');
  assert.deepEqual(await otherNoticeSnapshot(),before);
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[b]),'pending');
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[cancel.id]),'cancelled');
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[reject.id]),'rejected');
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[human.id]),'confirmed');
  assert.deepEqual(await one("select results v from platform_private.mobilerun_reply_scans where id=$1",[staleScan]),[{reference:refB,decision:'review'}]);
  assert.equal(await one('select count(*)::int v from net.calls'),0,'no live outgoing HTTP');
  // Roll the existing deployment forward without rewriting historical room receipts.
  const inherit=resolve(__dirname,'../../supabase/migrations/20261224120000_mobilerun_reply_inherit_rooms.sql');
  await db.exec(readFileSync(inherit,'utf8'));
  const readSettings=()=>one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'read') v",[root,other.id]);
  const beforeInherit=await readSettings();
  const saved=await one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',true,25,null,$3) v",[root,other.id,beforeInherit.revision]);
  assert.equal(saved.enabled,true);assert.equal(saved.intervalMinutes,25);
  const changeRooms=async names=>{
    const cfg=await one("select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,other.id]);
    return one('select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5::text[]) v',[root,other.id,cfg.epoch,cfg.revision,names]);
  };
  const extraRoom='合成第二櫃檯';
  await changeRooms([room,extraRoom]);
  const afterAdd=await readSettings();
  assert.equal(afterAdd.revision,saved.revision,'forwarding edits do not replace reply settings revision');
  assert.equal(afterAdd.rooms.length,2);assert.ok(afterAdd.rooms.every(r=>r.selected),'all active forwarding rooms automatically included');
  const extraId=afterAdd.rooms.find(r=>r.name===extraRoom).id;
  const candidates=async id=>(await db.query('select reference from platform_private.mobilerun_reply_candidates($1,$2,20)',[other.id,id])).rows.map(r=>r.reference);
  assert.deepEqual(await candidates(extraId),[],'new room has never received old original');
  const newcomer='U'+'8'.repeat(32),newMember=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,'QA-INHERITED','ABCD123458','active','active',true) returning id v`,[newcomer]);
  await db.query(`update ${os}.members set is_test_account=false where id=$1`,[newMember]);
  const newBooking=await one(`select (${os}.create_group_booking_request_v2($1,$2,current_date+3,'14:00',$3,'')).id v`,
    ['BOOK-'+crypto.randomUUID(),newMember,[{technicianId:null,items:[{serviceId:osvc,quantity:1}]}]]);
  await emitMemberAudit(os,newcomer,newBooking);
  const newRef=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,newBooking]);
  assert.ok(newRef);assert.deepEqual(await candidates(extraId),[],'queued not sent');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$4 where tenant_id=$1 and booking_id=$2 and destination_id=$3",[other.id,newBooking,extraId,crypto.randomUUID()]);
  assert.deepEqual(await candidates(extraId),[newRef],'newly added room automatically yields only actually sent pending original');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[other.id]);
  await one('select platform_private.mobilerun_reply_plan_due() v');
  const newScan=await one("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and destination_id=$2 and status='queued'",[other.id,extraId]);
  assert.ok(newScan);const scanTask=crypto.randomUUID(),scanLease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id=$2 where id=$1",[newScan,scanTask]);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[other.id,scanLease]);
  assert.ok(await one('select platform_private.mobilerun_reply_scan_scope($1) v',[newScan]));
  await changeRooms([room]);
  assert.equal(await one('select platform_private.mobilerun_reply_scan_scope($1) v',[newScan]),null);
  assert.deepEqual(await candidates(extraId),[]);
  assert.equal(await one('select platform_private.mobilerun_reply_authorize_scope($1,$2,$3,$4,$5,$6::uuid[]) v',[other.id,scanLease,newScan,scanTask,extraRoom,[newRef]]),false,'removed room cannot be read even with prior active lease and reference');
  const lateResult=await one('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],array[]::uuid[]) v',[other.id,scanLease,newScan,scanTask,[newRef]]);
  if(lateResult)assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[newScan]),'cancelled','a stale result only closes the scan');
  assert.equal(await one(`select count(*)::int v from ${os}.notice_outbox where booking_id=$1 and channel='member'`,[newBooking]),0,'no member confirmation from delayed now-revoked native result');
  assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[newBooking]),'pending');
  await changeRooms([]);
  const empty=await readSettings();assert.equal(empty.enabled,true,'opt-in intent retained with zero rooms');assert.deepEqual(empty.rooms,[]);
  assert.deepEqual(await candidates(bRoom),[]);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=now()-interval '1 minute' where tenant_id=$1",[other.id]);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_due() v'),0,'no forwarding rooms creates no new scans');
  await changeRooms([room,extraRoom]);
  const restored=await readSettings();assert.equal(restored.enabled,true);assert.equal(restored.revision,saved.revision);
  const readded=restored.rooms.find(r=>r.name===extraRoom).id;assert.notEqual(readded,extraId);
  assert.deepEqual(await candidates(readded),[],'same name with new binding never inherits historical sends');
  await assert.rejects(one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',true,25,$3::uuid[],$4) v",[root,other.id,[aRoom],restored.revision]),/RELAY_REPLY_INVALID/);
  await assert.rejects(one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',true,25,$3::uuid[],$4) v",[root,other.id,[extraId],restored.revision]),/RELAY_REPLY_INVALID/);
  assert.equal((await readSettings()).revision,restored.revision,'rejected stale/foreign room never changes settings');
  await changeRooms([]);
  const disabled=await one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',false,25,null,$3) v",[root,other.id,restored.revision]);
  await assert.rejects(one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',true,25,null,$3) v",[root,other.id,disabled.revision]),/RELAY_REPLY_INVALID/);
  await changeRooms([room]);assert.equal((await readSettings()).enabled,false,'explicit opt-out never automatically enables recognition');
  // A fresh, actually sent pending booking is eligible long before the fixed interval.
  const on=await one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'save',true,60,null,$3) v",[root,other.id,disabled.revision]);
  const warmBooking=await one(`select (${os}.create_group_booking_request_v2($1,$2,current_date+3,'15:00',$3,'')).id v`,
    ['BOOK-'+crypto.randomUUID(),newMember,[{technicianId:null,items:[{serviceId:osvc,quantity:1}]}]]);
  await emitMemberAudit(os,newcomer,warmBooking);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where status='queued' and booking_id<>$1",[warmBooking]);
  const warmJob=await one("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2,updated_at=clock_timestamp() where tenant_id=$1 and booking_id=$3 and event_kind='created' returning id v",[other.id,crypto.randomUUID(),warmBooking]);
  assert.ok(warmJob);
  await db.query("update platform_private.mobilerun_reply_scans set status='cancelled' where status in ('queued','submitting','running')");
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
  await db.exec(migration('20261222143000_mobilerun_immediate_stop_after_receipt.sql'));
  const opportunistic=resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql');
  await db.exec(readFileSync(opportunistic,'utf8'));
  const warmLease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='starting',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[other.id,warmLease]);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned' where tenant_id=$1",[other.id]);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set updated_at=clock_timestamp() where id=$1",[warmJob]);
  await db.query("update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()+interval '1 hour'");
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  assert.equal(await one('select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[other.id,warmLease,warmJob]),false,'a warm phone checks eligible delivered replies before stopping even before fixed interval');
  assert.equal(await one("select count(*)::int v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[other.id]),1);
  const cycle=await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton');assert.ok(cycle);
  const replyScan=await one("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[other.id]);
  const bookingAt=async(schema,person,service,time,line)=>{
    const id=await one(`select (${schema}.create_group_booking_request_v2($1,$2,current_date+3,$3,$4,'')).id v`,['BOOK-'+crypto.randomUUID(),person,time,[{technicianId:null,items:[{serviceId:service,quantity:1}]}]]);
    await emitMemberAudit(schema,line,id);return id;
  };
  // AC-REPLY-MULTI-ROUND: a current room may contain multiple different
  // originals. Give every eligible reference its own bounded native task,
  // preserving the same phone cycle and never re-reading an already tried
  // reference in that cycle. Actual canonical confirmations, not model output.
  await db.exec('begin');try{
    const first=warmBooking, extra=[];
    for(const [i,time] of [[0,'17:00'],[1,'18:00']]){
      const line='U'+String(i+2).repeat(32);
      const person=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
        values($1,$2,$3,'active','active',true) returning id v`,[line,'QA-ROUND-'+i,'CDEF12345'+i]);
      await db.query(`update ${os}.members set is_test_account=false where id=$1`,[person]);
      await db.exec('set constraints all deferred');
      const id=await bookingAt(os,person,osvc,time,line);
      await db.exec('set constraints all immediate');
      await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where tenant_id=$1 and booking_id=$3 and event_kind='created'",[other.id,crypto.randomUUID(),id]);
      extra.push(id);
    }
    const ids=[first,...extra];
    // Isolated fixture: only these three originals are still eligible.
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where event_kind='created' and not (booking_id=any($1::uuid[]))",[ids]);
    await db.query("update platform_private.mobilerun_reply_scans set status='cancelled' where status in('queued','submitting','running')");
    const cycleId=crypto.randomUUID();
    await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=$1,cycle_started_at=clock_timestamp(),cycle_managed=true,cycle_tenant=$2 where singleton",[cycleId,other.id]);
    await db.query("update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()+interval '1 hour'");
    await db.query("update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1",[other.id]);
    for(const file of ['20261224120200_mobilerun_reply_semantic_review.sql','20261224120300_mobilerun_native_quote_diagnostic.sql',
      '20261225001000_mobilerun_native_covisible_proof.sql','20261225001700_mobilerun_scoped_reply_confirmation_trial.sql'])await db.exec(migration(file));
    await db.exec(migration('20261225002350_mobilerun_reply_single_reference_round.sql'));
    await db.exec(migration('20261225002400_mobilerun_reply_capture_budget.sql'));
    await db.exec(migration('20261226000100_mobilerun_reply_bind_claim_cycle.sql'));
    assert.equal(await one('select platform_private.mobilerun_reply_plan_due() v'),1);
    const queued=()=>one("select jsonb_build_object('id',id,'refs',refs,'cycle',phone_cycle,'destination',destination_id) v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[other.id]);
    const refs=await Promise.all(ids.map(id=>one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,id])));
    // AC-REPLY-STALE-HINT: two starting-phase hints can outlive ready.
    // The second worker acquires normally but does not reselect the tenant.
    await db.exec('savepoint stale_hint');
    {
      const scheduled=await queued();
      assert.equal(scheduled.refs.length,1);
      const onlyId=ids[refs.indexOf(scheduled.refs[0])];assert.ok(onlyId);
      await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where tenant_id=$1 and booking_id<>$2 and event_kind='created'",[other.id,onlyId]);
      await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
      const selectWork=()=>one('select public.mobilerun_relay_next_work() v');
      const acquire=async()=> (await one('select public.mobilerun_relay_acquire_work($1) v',[other.id])).lease;
      const release=lease=>one("select public.mobilerun_relay_worker($1,'release',$2) v",[other.id,lease]);
      const act=(lease,action)=>one('select public.mobilerun_reply_worker($1,$2,$3) v',[other.id,lease,action]);
      const start=await acquire();assert.equal(await act(start,'resume'),true);await release(start);
      const hintA=await selectWork(),hintB=await selectWork();
      assert.equal(hintA.tenantId,other.id);assert.equal(hintB.tenantId,other.id);
      const leaseA=await acquire();assert.equal(await act(leaseA,'ready'),true);await release(leaseA);
      const leaseB=await acquire();assert.equal((await act(leaseB,'snapshot')).eligible,true);
      const current=await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton');
      assert.ok(current);
      await db.exec('savepoint bad_cycle');
      await db.query("update platform_private.mobilerun_reply_scans set phone_cycle=gen_random_uuid() where id=$1",[scheduled.id]);
      assert.equal(await act(leaseB,'claim'),null,'a queued scan from another cycle cannot bypass the warm planner');
      await db.exec('rollback to bad_cycle');
      await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=null where singleton");
      assert.equal(await act(leaseB,'claim'),null,'a missing physical cycle cannot authorize submission');
      await db.exec('rollback to bad_cycle');
      await db.query("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,phone_cycle,status) select tenant_id,destination_id,revision,route_epoch,refs,$2,'review' from platform_private.mobilerun_reply_scans where id=$1",[scheduled.id,current]);
      assert.equal(await act(leaseB,'claim'),null,'late duplicate cannot claim a second task for an attempted reference');
      await db.exec('rollback to bad_cycle');
      await db.query("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,phone_cycle,status) select tenant_id,destination_id,revision,route_epoch,$3::uuid[],$2,'review' from platform_private.mobilerun_reply_scans where id=$1",[scheduled.id,current,Array.from({length:20},()=>crypto.randomUUID())]);
      assert.equal(await act(leaseB,'claim'),null,'delayed work cannot exceed the room cap');
      await db.exec('rollback to bad_cycle; release bad_cycle');
      const claim=await act(leaseB,'claim'),task=crypto.randomUUID();
      assert.equal(claim.id,scheduled.id);assert.deepEqual(claim.references,scheduled.refs);
      assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,leaseB,claim.id,task]),true);
      const actualCycle=await one("select phone_cycle v from platform_private.mobilerun_reply_scans where id=$1 and status='running'",[claim.id]);
      assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,'uncertain',null,array[]::uuid[]) v",[other.id,leaseB,claim.id,task]),true);
      const more=await one('select platform_private.mobilerun_reply_plan_warm() v');
      assert.deepEqual({cycleBound:actualCycle===current,capture:claim.allowCapture,more,queuedAgain:!!(await queued())},
        {cycleBound:true,capture:true,more:false,queuedAgain:false},'stale starting hint must not permit a second attempt in this phone cycle');
      await release(leaseB);
    }
    await db.exec('rollback to stale_hint; release stale_hint');
    // AC-REPLY-CAP-FAIRNESS: a lost provider receipt consumes this turn,
    // but 20 previously attempted references cannot starve an untouched 21st.
    await db.exec('savepoint abandoned_round');
    {
      const moreIds=[...ids],allRefs=[...refs];
      for(let i=0;i<18;i++){
        const line='U'+(i+171).toString(16).padStart(32,'a');
        const time=String(8+Math.floor(i/2)).padStart(2,'0')+':'+(i%2?'30':'00');
        const person=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
          values($1,$2,$3,'active','active',true) returning id v`,[line,'QA-CAP-'+i,'DDEF1234'+String(i).padStart(2,'0')]);
        await db.query(`update ${os}.members set is_test_account=false where id=$1`,[person]);
        await db.exec('set constraints all deferred');
        const id=await bookingAt(os,person,osvc,time,line);
        await db.exec('set constraints all immediate');
        await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where tenant_id=$1 and booking_id=$3 and event_kind='created'",[other.id,crypto.randomUUID(),id]);
        moreIds.push(id);
        allRefs.push(await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,id]));
      }
      assert.equal(new Set(allRefs).size,21);
      const tried=new Set();
      for(let i=0;i<20;i++){
        assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true);
        const claim=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
        assert.equal(claim.allowCapture,i===0);assert.equal(claim.references.length,1);
        const [ref]=claim.references,task=crypto.randomUUID();
        assert.ok(allRefs.includes(ref)&&!tried.has(ref));tried.add(ref);
        assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,warmLease,claim.id,task]),true);
        assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'abandon',$3) v",[other.id,warmLease,claim.id]),true);
      }
      assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false);
      const next=crypto.randomUUID();
      await db.query('update platform_private.mobilerun_reply_runtime set phone_cycle=$1 where singleton',[next]);
      assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true);
      const later=await queued();assert.equal(later.cycle,next);
      assert.deepEqual(later.refs,allRefs.filter(ref=>!tried.has(ref)),'next cycle must check the only untouched original first, even after lost receipts');
      assert.equal(await one(`select count(*)::int v from ${os}.bookings where id=any($1::uuid[]) and status='pending'`,[moreIds]),21);
      assert.equal(await one(`select count(*)::int v from ${os}.notice_outbox where booking_id=any($1::uuid[]) and channel='member' and event_key like '%:confirmed:%'`,[moreIds]),0);
    }
    await db.exec('rollback to abandoned_round; release abandoned_round');
    // Exercise the actual leased adapter → observed transaction → member
    // outbox with synthetic native trees, alongside the verified-only path.
    const [ra,rb,rc]=refs;
    const prefix=[['original',ra],['plain',null,'預約成功'],['original',rb],['image'],['original',rc]];
    const profiles=[
      {timeline:[...prefix,['quote',rb,'已確認時段']],counts:[0,1,0]},
      {timeline:[...prefix,['quote',rc,'已安排完成'],['plain',null,'收到'],['image'],['quote',ra,'已登記'],['plain',null,'好']],counts:[1,0,1]},
      {timeline:prefix,counts:[0,0,0]},
    ];
    for(const {timeline,counts} of profiles){
      await db.exec('savepoint separate_replies');
      const scanned=new Set();
      for(let i=0;i<3;i++){
        assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true);
        const claim=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
        assert.equal(claim.allowCapture,i===0);assert.equal(claim.references.length,1);
        const [ref]=claim.references,task=crypto.randomUUID();
        assert.ok(refs.includes(ref)&&!scanned.has(ref));scanned.add(ref);
        assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,warmLease,claim.id,task]),true);
        const reply=timeline.find(([kind,id])=>kind==='quote'&&id===ref);
        if(!reply){
          assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,'observed',null,array[]::uuid[]) v",[other.id,warmLease,claim.id,task]),true);
          continue;
        }
        const actual=await inspectDirectionDisputedQuote({...claim,taskId:task},ref,reply[2],entry=>
          one("select public.mobilerun_reply_worker($1,$2,'authorize',$3,$4,null,$5,$6::uuid[]) v",
            [other.id,entry.dispatchLease,entry.id,entry.taskId,entry.chat,entry.references]),timeline);
        const finish=()=>one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],$6::uuid[],$7::jsonb) v',
          [other.id,warmLease,claim.id,task,actual.candidates,actual.review,actual.nativeReview]);
        assert.equal(await finish(),true);assert.equal(await finish(),false,'never replay a successful observed scan');
      }
      assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false);
      await db.exec('set constraints all immediate');
      assert.deepEqual(await Promise.all(ids.map(id=>one(`select status v from ${os}.bookings where id=$1`,[id]))),counts.map(n=>n?'confirmed':'pending'));
      assert.deepEqual(await Promise.all(ids.map(id=>one(`select count(*)::int v from ${os}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[id]))),counts);
      await db.exec('rollback to separate_replies; release separate_replies');
    }
    // AC-REPLY-MULTI-SCALE: distinct synthetic members, one leased cycle per
    // profile. Only the provider receipt and LINE accessibility trees are fake.
    // The new handoff supplies no post-jump evidence. Only the native tap
    // can expose the full outgoing original behind the reference-only preview.
    for(const singleJump of [false,true])for(const size of [5,10]){
      await db.exec('savepoint scale_replies');
      const started=performance.now(),group=crypto.randomUUID(),batch=[];
      await db.query("update platform_private.mobilerun_reply_scans set status='cancelled' where status='queued'");
      await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where event_kind='created' and status='sent'");
      await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=$1,cycle_started_at=clock_timestamp() where singleton",[group]);
      for(let n=1;n<=size;n++){
        const memberKey=100*size+n+(singleJump?10000:0);
        const line='U'+String(memberKey).padStart(32,'0');
        const person=await one(`insert into ${os}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
          values($1,$2,$3,'active','active',true) returning id v`,[line,(singleJump?'QA-JUMP-':'QA-SCALE-')+size+'-'+n,'ABEF'+String(memberKey).padStart(6,'0')]);
        await db.query(`update ${os}.members set is_test_account=false where id=$1`,[person]);
        await db.exec('set constraints all deferred');
        const time=String(8+n).padStart(2,'0')+':30',id=await bookingAt(os,person,osvc,time,line);
        await db.exec('set constraints all immediate');
        const job=await one("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where tenant_id=$1 and booking_id=$3 and event_kind='created' returning id v",[other.id,crypto.randomUUID(),id]);
        assert.ok(job);
        const ref=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,id]);
        const day=await one(`select to_char(start_at,'YYYY-MM-DD') v from ${os}.bookings where id=$1`,[id]);
        batch.push({id,n,line,ref,body:'預約識別碼：'+ref+'\n預約日期：'+day+'\n預約時間：'+time});
      }
      // The latest ten bubbles contain all three replies, but none of their
      // quoted originals. Use a real independent native jump per reference.
      const responses=size===5?[[5,'時段已確認'],[4,'已安排完成'],[3,'待確認'],[1,'已登記']]:
        [[8,'已安排完成'],[5,'時段已確認'],[2,'已登記']];
      const timeline=batch.map(item=>({kind:'original',item}));
      timeline.push({kind:'image'},{kind:'plain',text:'預約成功'},{kind:'image'});
      for(const [n,text] of responses)timeline.push({kind:'quote',item:batch[n-1],text},{kind:'plain',text:'其他訊息'},{kind:'image'});
      timeline.splice(-2);
      const latest=timeline.slice(-10);
      assert.deepEqual(latest.filter(x=>x.kind==='quote').map(x=>x.item.n),responses.map(([n])=>n));
      assert.ok(latest.every(x=>x.kind!=='original'));
      const {mobilerunPhone}=await import('../../supabase/functions/mobilerun-booking-relay/phone.mjs');
      const deviceId=crypto.randomUUID(),seen=new Set(),results=[];
      const node=(id,text,left,top,right,bottom,children=[])=>({packageName:'jp.naver.line.android',resourceId:'jp.naver.line.android:id/'+id,
        text,children,boundsInScreen:{left,top,right,bottom},isVisibleToUser:true,isEnabled:true,isClickable:true});
      const screen=rows=>({phone_state:{packageName:'jp.naver.line.android',keyboardVisible:false,isEditable:false},
        device_context:{screen_bounds:{width:1080,height:2400}},a11y_tree:{children:[node('header_title',room,100,75,900,170),
          ...rows.map(({kind,item,text},i)=>{
            const y=180+i*205;
            if(kind==='image')return node('chat_ui_row_image_message','',110,y,530,y+185);
            if(kind==='original')return node('chat_ui_row_text_message','',460,y,1040,y+190,[node('chat_ui_message_text',item.body,480,y+5,1020,y+185)]);
            const anchor=kind==='quote'?[node('chat_ui_replied_original','',140,y+5,530,y+115,[node('chat_ui_content_text',singleJump?'預約識別碼：'+item.ref:item.body,150,y+10,515,y+110)])]:[];
            return node('chat_ui_row_text_message','',110,y,565,y+190,[...anchor,node('chat_ui_message_text',text,140,y+120,530,y+185)]);
          })]}});
      for(let i=0;i<size;i++){
        assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true);
        const sc=await queued(),claim=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
        assert.equal(sc.cycle,group);assert.equal(claim.id,sc.id);assert.equal(claim.chat,room);assert.equal(claim.dispatchLease,warmLease);
        assert.equal(claim.allowCapture,i===0);assert.equal(claim.references.length,1);
        const [ref]=claim.references,task=crypto.randomUUID(),row=batch.find(x=>x.ref===ref);
        assert.ok(row&&!seen.has(ref));seen.add(ref);
        assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,warmLease,claim.id,task]),true);
        const timeout=size===5&&row.n===2,unclear=size===5&&row.n===3,cancel=size===5&&row.n===4;
        const qIndex=latest.findIndex(x=>x.kind==='quote'&&x.item.ref===ref),quote=latest[qIndex];
        const observations=quote?[{reference:ref,quoteObserved:true,inbound:true,originalCreated:!singleJump,classification:unclear?'unclear':'success',
          replyText:quote.text,anchor:singleJump?
            {jumpAction:'native_quote_ready',chatAfterJump:'',originalOutgoing:false,originalReferenceLine:''}:
            {jumpAction:'native_quote',chatAfterJump:room,originalOutgoing:true,originalReferenceLine:'預約識別碼：'+ref}}]:[];
        let reads=0,taps=0;
        const phone=mobilerunPhone({key:'synthetic-only',deviceId,authorizeReplyScan:entry=>
          one("select public.mobilerun_reply_worker($1,$2,'authorize',$3,$4,null,$5,$6::uuid[]) v",
            [other.id,entry.dispatchLease,entry.id,entry.taskId,entry.chat,entry.references]),fetchImpl:async(url,opts)=>{
          if(url.endsWith('/tasks/'+task))return Response.json({task:{id:task,deviceId,terminal:true,...(timeout?
            {status:'failed',error:'Task execution timed out after 115 seconds'}:
            {status:'completed',output:{outcome:'observed',chat:room,chatUnique:true,observations}})}});
          if(url.endsWith('/tap')){
            assert.equal(opts.method,'POST');assert.deepEqual(JSON.parse(opts.body),{x:335,y:240+205*qIndex});
            taps++;return new Response(null,{status:204});
          }
          assert.equal(opts.method,'GET');
          if(url.endsWith('/ui-state')){reads++;return Response.json(screen(taps?timeline.slice(0,size):latest));}
          assert.ok(url.endsWith('/devices/'+deviceId));return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
        }});
        const actual=await phone.inspectReplyScan({...claim,taskId:task});
        assert.equal(actual.terminal,true);assert.equal(actual.outcome,timeout?'uncertain':'observed');
        assert.equal(reads,quote?2:0);assert.equal(taps,quote?1:0);
        assert.deepEqual(actual.candidates,quote&&!unclear?[ref]:[]);assert.deepEqual(actual.review,unclear?[ref]:[]);
        if(quote)assert.deepEqual(actual.nativeReview,{reference:ref,text:quote.text,decision:unclear?'unclear':'success'});
        // Cancellation wins after the physical read and before the writer.
        if(cancel)await db.query(`update ${os}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=clock_timestamp() where id=$1`,[row.id,owner]);
        const finish=()=>actual.nativeReview?one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],$6::uuid[],$7::jsonb) v',
          [other.id,warmLease,claim.id,task,actual.candidates,actual.review,actual.nativeReview]):
          one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,$5,null,$6::uuid[]) v",[other.id,warmLease,claim.id,task,actual.outcome,actual.review]);
        assert.equal(await finish(),true);assert.equal(await finish(),false);
        assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[claim.id]),cancel?'cancelled':timeout||unclear?'review':'done');
        assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'reserve_stop_after_reply',$3) v",[other.id,warmLease,claim.id]),i===size-1);
      }
      assert.equal(seen.size,size);
      assert.equal(await one("select count(*)::int v from platform_private.mobilerun_reply_scans where phone_cycle=$1",[group]),size);
      assert.equal(await one("select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[other.id]),'stopping');
      await db.exec('set constraints all immediate');
      for(const {id,n,line,ref} of batch){
        const ok=(size===5?[1,5]:[2,5,8]).includes(n);
        const status=await one(`select status v from ${os}.bookings where id=$1`,[id]);
        assert.equal(status,ok?'confirmed':size===5&&n===4?'cancelled':'pending');
        const notices=(await db.query(`select recipient,status from ${os}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[id])).rows;
        assert.deepEqual(notices,ok?[{recipient:line,status:'pending'}]:[]);
        assert.equal(await one(`select count(*)::int v from ${os}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED' and metadata->>'source'='line-quoted-reply'`,[id]),Number(ok));
        const semantic=await one("select ai_decision v from platform_private.mobilerun_reply_semantic_records where tenant_id=$1 and reference=$2",[other.id,ref]);
        assert.equal(semantic,ok?'success':size===5&&n===3?'unclear':undefined);
        results.push([n,status,notices.length]);
      }
      console.log('AC-REPLY-MULTI-SCALE',JSON.stringify({size,singleJump,milliseconds:Math.round(performance.now()-started),results}));
      await db.exec('rollback to scale_replies; release scale_replies');
    }

    const seen=new Set();
    for(let i=0;i<3;i++){
      assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true);
      const sc=await queued();
      assert.equal(sc.refs.length,1,'each provider task must have one independently confirmable original');
      assert.equal(sc.cycle,cycleId);assert.ok(refs.includes(sc.refs[0]));assert.ok(!seen.has(sc.refs[0]),'do not rescan a reference in this phone cycle');seen.add(sc.refs[0]);
      const taskId=crypto.randomUUID();
      const claimed=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
      assert.equal(claimed.id,sc.id);assert.deepEqual(claimed.references,sc.refs);
      assert.equal(claimed.allowCapture,i===0,'only one capture opportunity across independent claims in the same room and phone cycle');
      assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,warmLease,sc.id,taskId]),true);
      if(sc.refs[0]===refs[1]){
        assert.equal(await one("select platform_private.mobilerun_reply_record_review($1,$2,$3,$4,'observed',array[]::uuid[]) v",[other.id,warmLease,sc.id,taskId]),true);
      }else{
        const confirm=()=>one('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],array[]::uuid[]) v',[other.id,warmLease,sc.id,taskId,sc.refs]);
        assert.equal(await confirm(),true);assert.equal(await confirm(),false,'no repeat of same completed scan');
      }
    }
    assert.deepEqual([...seen].sort(),[...refs].sort());
    assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false,'no further scan when all three originals have been handled');
    assert.deepEqual(await Promise.all(ids.map(id=>one(`select status v from ${os}.bookings where id=$1`,[id]))),['confirmed','pending','confirmed']);
    assert.deepEqual(await Promise.all(ids.map(id=>one(`select count(*)::int v from ${os}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[id]))),[1,0,1]);
    // A room is not held open indefinitely just because many valid
    // originals remain. Add 17 distinct previously scanned references;
    // the 20-ref cap must defer a newly eligible fourth to the next cycle.
    await db.exec('set constraints all deferred');
    const fourth=await bookingAt(os,newMember,osvc,'19:00',newcomer);
    await db.exec('set constraints all immediate');
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where tenant_id=$1 and booking_id=$3 and event_kind='created'",[other.id,crypto.randomUUID(),fourth]);
    const fourthRef=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,fourth]);
    assert.ok(fourthRef);
    const anyScan=await one("select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and phone_cycle=$2 limit 1",[other.id,cycleId]);
    await db.query("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,phone_cycle,status) select tenant_id,destination_id,revision,route_epoch,$2::uuid[],phone_cycle,'review' from platform_private.mobilerun_reply_scans where id=$1",[anyScan,Array.from({length:17},()=>crypto.randomUUID())]);
    assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false,'20 distinct references caps the warm room round');
    assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[fourth]),'pending');
    const nextCycle=crypto.randomUUID();await db.query('update platform_private.mobilerun_reply_runtime set phone_cycle=$1 where singleton',[nextCycle]);
    assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true,'remaining reference may enter next legal cycle');
    const later=await queued();assert.equal(later.cycle,nextCycle);assert.equal(later.refs.length,1);
    assert.ok([refs[1],fourthRef].includes(later.refs[0]));
    const nextClaim=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
    assert.equal(nextClaim.allowCapture,true,'new phone cycle gets a fresh room budget');
  }finally{await db.exec('rollback');}
  // Race: A claims with no ordinary work; B's audited booking becomes queued
  // before provider authorization. An exception must never be invented after claim.
  await db.exec('begin');try{
    const unprioritized=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,warmLease]);
    assert.equal(unprioritized.id,replyScan);assert.equal(unprioritized.priorityRoom,false);
    const verifyLate=()=>one("select public.mobilerun_reply_worker($1,$2,'authorize',$3,null,null,$4,$5::uuid[]) v",[other.id,warmLease,replyScan,unprioritized.chat,unprioritized.references]);
    assert.equal(await verifyLate(),true,'ordinary-free claim initially valid');
    assert.equal(await one("select priority_room_at_claim v from platform_private.mobilerun_reply_scans where id=$1",[replyScan]),false);
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_late_normal',$3) v",[other.id,warmLease,replyScan]),false,'no ordinary arrival cannot defer a valid claim');
    const lateBooking=await bookingAt(s,h.m,h.svc,'16:00',memberLine);
    await db.exec('set constraints all immediate');
    const lateJob=await one("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and status='queued'",[t.id,lateBooking]);assert.ok(lateJob);
    assert.equal(await one('select platform_private.mobilerun_queue_disposition(j) v from platform_private.mobilerun_booking_relay_jobs j where id=$1',[lateJob]),null);
    assert.equal(await one('select platform_private.mobilerun_reply_priority_room($1,destination_id,route_epoch) v from platform_private.mobilerun_reply_scans where id=$2',[other.id,replyScan]),true,'warm affinity alone would allow false-at-claim priority');
    assert.equal(await verifyLate(),false,'new ordinary work cannot gain an unproved same-room exception after claim');
    const deferLate=(lease=warmLease)=>one("select public.mobilerun_reply_worker($1,$2,'defer_late_normal',$3) v",[other.id,lease,replyScan]);
    assert.notEqual(await deferLate(crypto.randomUUID()),true);
    await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
    assert.equal(await verifyLate(),false);assert.equal(await deferLate(),false,'disabled native capability cannot defer/requeue');
    await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
    await db.query("update platform_private.mobilerun_reply_settings set enabled=false where tenant_id=$1",[other.id]);
    assert.equal(await verifyLate(),false);assert.equal(await deferLate(),false,'revoked shop scope cannot requeue');
    await db.query("update platform_private.mobilerun_reply_settings set enabled=true where tenant_id=$1",[other.id]);
    assert.equal(await deferLate(),true,'known pre-submit refusal safely defers without provider task');
    assert.deepEqual(await one("select jsonb_build_object('status',status,'task',provider_task_id,'deferred',warm_priority_deferred) v from platform_private.mobilerun_reply_scans where id=$1",[replyScan]),{status:'queued',task:null,deferred:true});
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
    assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),t.id,'B dispatches before deferred A scan');
    const lateLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[t.id])).lease;
    assert.equal((await one("select public.mobilerun_relay_worker($1,'claim',$2,null,null) v",[t.id,lateLease])).id,lateJob);
  }finally{await db.exec('rollback');}
  const bNext=await bookingAt(s,h.m,h.svc,'16:00',memberLine);
  const bJob=await one("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and status='queued'",[t.id,bNext]);assert.ok(bJob);
  // Aging the synthetic receipt must preserve its original already-effective
  // contact grant; otherwise this is correctly a revoked job, not FIFO work.
  await db.query("update platform_private.mobilerun_contact_grants set granted_at=clock_timestamp()-interval '10 min' where tenant_id=$1",[t.id]);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set created_at=clock_timestamp()-interval '5 min' where id=$1",[bJob]);
  assert.equal(await one('select platform_private.mobilerun_queue_disposition(j) v from platform_private.mobilerun_booking_relay_jobs j where id=$1',[bJob]),null);

  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
  assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),t.id,'aged ordinary queue beats warm-room reply');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set created_at=clock_timestamp() where id=$1",[bJob]);
  assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),other.id,'recent exact prior room can check its reply before unrelated non-aged normal work');
  const newLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[other.id])).lease;
  const claimed=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,newLease]);
  assert.equal(claimed.id,replyScan);assert.equal(claimed.priorityRoom,true);
  assert.equal(await one("select priority_room_at_claim v from platform_private.mobilerun_reply_scans where id=$1",[replyScan]),true,'only actual priority claim persists the exception');
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_late_normal',$3) v",[other.id,newLease,replyScan]),false,'actual priority claim must use native-room proof path');
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'authorize',$3,null,null,$4,$5::uuid[]) v",[other.id,newLease,replyScan,claimed.chat,claimed.references]),true);
  // Exact live DB lease budget before provider POST. Simulate time passing,
  // never extend the original lease via the production path.
  await db.exec('begin');try{
    const budget=(scan=claimed,lease=newLease)=>one("select public.mobilerun_reply_worker($1,$2,'submit_budget',$3,null,null,$4,$5::uuid[]) v",[other.id,lease,scan.id,scan.chat,scan.references]);
    const plenty=await budget();assert.ok(Number.isInteger(plenty)&&plenty>=20000&&plenty<=45000,'fresh authorized lease reports remaining milliseconds');
    assert.equal(await budget(claimed,crypto.randomUUID()),null,'wrong lease never reports budget');
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[other.id,crypto.randomUUID(),replyScan]),null,'foreign lease cannot defer');
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[other.id]);
    assert.equal(await budget(),null,'expired lease cannot authorize submission');
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[other.id,newLease,replyScan]),null,'expired worker cannot requeue an uncertain claim');
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()+interval '9 seconds' where tenant_id=$1",[other.id]);
    const low=await budget();assert.ok(low>0&&low<10000,'DB budget reflects consumed time, no hidden renewal');
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[other.id,newLease,replyScan]),'queued');
    assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[replyScan]),'queued');
    assert.equal(await one('select provider_task_id v from platform_private.mobilerun_reply_scans where id=$1',[replyScan]),null);
    assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),null,'live original lease is not bypassed');
    await one("select public.mobilerun_relay_worker($1,'release',$2) v",[other.id,newLease]);
    assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),t.id,'ordinary arrival wins after safe pre-POST deferral');
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where id=$1",[bJob]);
    const retryLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[other.id])).lease;
    const retry=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,retryLease]);assert.equal(retry.id,replyScan);
    assert.equal(retry.priorityRoom,false,'retried scan no longer preempts normal work');
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()+interval '9 seconds' where tenant_id=$1",[other.id]);
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[other.id,retryLease,replyScan]),'review','maximum one requeue within physical cycle');
    assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[replyScan]),'review');
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[other.id,retryLease,replyScan]),false,'terminal scan cannot be requeued');
  }finally{await db.exec('rollback');}
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_room',$3) v",[other.id,newLease,replyScan]),true,'unverified native header is deferred, not scanned or counted as confirmation');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
  assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),t.id,'deferred room no longer preempts ordinary work');
  // Complete B's normal job; use the same actual shared lease across shops.
  const bLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[t.id])).lease;assert.ok(bLease);
  const bClaim=await one("select public.mobilerun_relay_worker($1,'claim',$2,null,null) v",[t.id,bLease]);assert.equal(bClaim.id,bJob);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2,updated_at=clock_timestamp() where id=$1",[bJob,crypto.randomUUID()]);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[t.id]);
  assert.equal(await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton'),cycle,'cross-shop handoff preserves physical round');
  const nextShop=await one('select public.mobilerun_relay_next_tenant() v');assert.equal(nextShop,t.id,'same newly sent room can now scan first');
  const bReplyLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[t.id])).lease;
  const bScan=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[t.id,bReplyLease]);assert.ok(bScan);
  const bindBudget=await one("select public.mobilerun_reply_worker($1,$2,'submit_budget',$3,null,null,$4,$5::uuid[]) v",[t.id,bReplyLease,bScan.id,bScan.chat,bScan.references]);assert.ok(bindBudget>=20000);
  const bTask=crypto.randomUUID();assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[t.id,bReplyLease,bScan.id,bTask]),true);
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'defer_budget',$3) v",[t.id,bReplyLease,bScan.id]),false,'accepted/bound provider task must never requeue');
  assert.equal(await one('select provider_task_id v from platform_private.mobilerun_reply_scans where id=$1',[bScan.id]),bTask);
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,'observed',null,array[]::uuid[]) v",[t.id,bReplyLease,bScan.id,bTask]),true,'no reply terminal read counts once in this round');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[t.id]);
  assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),other.id,'same round drains remaining lawful cross-shop reply');
  const aReplyLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[other.id])).lease;assert.ok(aReplyLease);
  const aScan=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,aReplyLease]);assert.equal(aScan.id,replyScan);assert.equal(aScan.priorityRoom,false);
  const aTask=crypto.randomUUID();assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,aReplyLease,aScan.id,aTask]),true);
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,'uncertain',null,array[]::uuid[]) v",[other.id,aReplyLease,aScan.id,aTask]),true);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false,'all previously attempted references stay excluded in this cycle, including uncertainty');
  await db.exec('begin');
  try{
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'reserve_stop_after_reply',$3) v",[other.id,aReplyLease,aScan.id]),true,'terminal reply may stop a managed phone immediately when global queues are drained');
    assert.equal(await one('select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[other.id]),'stopping');
  }finally{await db.exec('rollback');}
  // Model a new eligible receipt arriving before the stop reservation instead.

  const freshBooking=await bookingAt(os,newMember,osvc,'17:00',newcomer);
  const freshJob=await one("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2,updated_at=clock_timestamp() where tenant_id=$1 and booking_id=$3 and event_kind='created' returning id v",[other.id,crypto.randomUUID(),freshBooking]);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),true,'newly qualifying sent original joins same round');
  const freshRef=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[other.id,freshBooking]);
  assert.deepEqual(await one("select refs v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[other.id]),[freshRef]);
  await db.exec('begin');
  try{
    const verifiedScan=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,aReplyLease]);
    assert.deepEqual(verifiedScan.references,[freshRef]);const verifiedTask=crypto.randomUUID();
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,aReplyLease,verifiedScan.id,verifiedTask]),true);
    assert.equal(await one('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],array[]::uuid[]) v',[other.id,aReplyLease,verifiedScan.id,verifiedTask,[freshRef]]),true);
    assert.ok(await one('select room_verified_at::text v from platform_private.mobilerun_reply_scans where id=$1',[verifiedScan.id]));
    assert.equal(await one('select tenant_id v from platform_private.mobilerun_warm_room()'),other.id,'independently verified native reply preserves room affinity for subsequent normal events');
  }finally{await db.exec('rollback');}

  // A separately verified ambiguous reply supports semantic-only correction,
  // even when the member later cancels. No booking/outbox write follows the label.
  await db.exec('begin');
  try{
    // Load the actual production permission helper; this deliberately narrow
    // fixture predates the unrelated RPC patch section of that migration.
    await db.exec(migration('20261205162800_merchant_operator_action_platform_rpc.sql').split('do $patch$')[0]);
    const labelMigration=resolve(__dirname,'../../supabase/migrations/20261224120200_mobilerun_reply_semantic_review.sql');
    await db.exec(readFileSync(labelMigration,'utf8'));
    const labelScan=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,aReplyLease]);
    const labelTask=crypto.randomUUID();
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,aReplyLease,labelScan.id,labelTask]),true);
    const observation={reference:freshRef,decision:'unclear',text:'可能可以'};
    const finish=(tenant=other.id,lease=aReplyLease)=>one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[tenant,lease,labelScan.id,labelTask,[freshRef],observation]);
    assert.equal(await finish(t.id),false);assert.equal(await finish(other.id,crypto.randomUUID()),false);
    assert.equal(await finish(),true);assert.equal(await finish(),false,'duplicate terminal receipt cannot overwrite');
    const first=(await readSettings()).reviewRecords[0];
    assert.equal(first.aiDecision,'unclear');assert.equal(first.manualDecision,null);assert.equal(first.confirmed,false);assert.equal(first.text,'可能可以');
    assert.equal((await one("select public.platform_mobilerun_reply_settings($1,$2,null,true,'read') v",[root,t.id])).reviewRecords.length,0,'same chat across tenants cannot expose record');
    const asOwner=await one("select public.platform_mobilerun_reply_settings($1,$2,clock_timestamp(),false,'read') v",[owner,other.id]);
    assert.equal(asOwner.reviewRecords[0].text,'可能可以');assert.equal(Object.hasOwn(asOwner.reviewRecords[0],'id'),false);
    assert.ok(!(await readSettings()).reviews.some(r=>r.reason==='source_unverified'&&r.checkedAt===first.checkedAt));
    const edit=(actor,tenant,version,checked)=>one('select public.platform_mobilerun_reply_review_label($1,$2,$3,$4,$5) v',[actor,tenant,first.id,version,checked]);
    // A failed command inside this explicit test transaction needs a savepoint.
    const denied=async(fn,pattern)=>{await db.exec('savepoint expected_denial');try{await assert.rejects(fn(),pattern);}finally{await db.exec('rollback to savepoint expected_denial; release savepoint expected_denial');}};
    await denied(()=>edit(owner,other.id,first.revision,true),/PLATFORM_ADMIN_REQUIRED/);
    await denied(()=>edit(root,t.id,first.revision,true),/RELAY_REPLY_INVALID/);
    const manuallyFalse=(await edit(root,other.id,first.revision,false)).reviewRecords[0];assert.equal(manuallyFalse.manualDecision,false);
    const laterTask=crypto.randomUUID();
    const laterScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[labelScan.id,laterTask]);
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[other.id,aReplyLease,laterScan,laterTask,[freshRef],observation]),true);
    const reread=(await readSettings()).reviewRecords;assert.equal(reread.length,1);assert.equal(reread[0].manualDecision,false);assert.equal(reread[0].revision,manuallyFalse.revision);
    await db.query(`update ${os}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=clock_timestamp() where id=$1`,[freshBooking,owner]);
    await db.exec('set constraints all immediate'); // Flush the cancelled booking before measuring semantic-only edits.
    const before=await one('select count(*)::int v from net.calls'),noticeBefore=await otherNoticeSnapshot();
    const edited=(await edit(root,other.id,manuallyFalse.revision,true)).reviewRecords[0];
    assert.equal(edited.aiDecision,'unclear');assert.equal(edited.manualDecision,true);assert.equal(edited.confirmed,true);assert.ok(edited.manualAt);
    await denied(()=>edit(root,other.id,first.revision,false),/RELAY_CONFIG_CONFLICT/);
    const rejected=(await edit(root,other.id,edited.revision,false)).reviewRecords[0];
    assert.equal(rejected.aiDecision,'unclear');assert.equal(rejected.manualDecision,false);assert.equal(rejected.confirmed,false);
    assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[freshBooking]),'cancelled');
    assert.equal(await one('select count(*)::int v from net.calls'),before);assert.deepEqual(await otherNoticeSnapshot(),noticeBefore);
    assert.equal(await one('select jsonb_array_length(manual_audit) v from platform_private.mobilerun_reply_semantic_records where id=$1',[first.id]),3);
    assert.equal(await one("select has_function_privilege('authenticated','public.platform_mobilerun_reply_review_label(text,uuid,uuid,uuid,boolean)','execute') v"),false);
  }finally{await db.exec('rollback');}

  // Actual successful/non-successful semantic defaults and existing canonical
  // confirmation remain independent, not inferred from manual state.
  await db.exec('begin');
  try{
    await db.exec(migration('20261224120200_mobilerun_reply_semantic_review.sql'));
    const negativeScan=await one("select public.mobilerun_reply_worker($1,$2,'claim') v",[other.id,aReplyLease]);const negativeTask=crypto.randomUUID();
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'bind',$3,$4) v",[other.id,aReplyLease,negativeScan.id,negativeTask]),true);
    const before=await otherNoticeSnapshot();
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[other.id,aReplyLease,negativeScan.id,negativeTask,[freshRef],{reference:freshRef,decision:'not_success',text:'尚未登記'}]),true);
    const negative=(await readSettings()).reviewRecords[0];assert.equal(negative.confirmed,false);assert.equal(negative.aiDecision,'not_success');assert.equal(negative.manualDecision,null);
    assert.deepEqual(await otherNoticeSnapshot(),before);assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[freshBooking]),'pending');
    // The independently native-proven receipt may finish, but raw obvious
    // contact fragments must never reach stored records or administrator output.
    for(const fragment of ['line.me/ti/p/~example-contact','liff.line.me/example','wa.me/example','t.me/example-contact','contact.example.com/demo','0912.345.678','+886 (912).345.678','＋８８６．９１２．３４５．６７８','2026-02-29 19:00','2100-02-29 19:00','2026-04-31 19:00','2026-13-24 19:00','2026-12-24 25:00','2026-12-24 19:60','0912-345-678 19:00','0912 2026-12-24 19:00','2026-12-24 19:00 0912345678','已安排2026-12-24 19:00，0912.345.678','電話：2026-12-24 19:00','電話 2026-12-24 19:00','手機2026-12-24 19:00']){
      const task=crypto.randomUUID(),scan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[negativeScan.id,task]);
      assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[other.id,aReplyLease,scan,task,[freshRef],{reference:freshRef,decision:'not_success',text:fragment+'，尚未登記'}]),true);
      assert.equal((await readSettings()).reviewRecords.length,1,'raw contact must not create a semantic record');
      assert.equal(await one('select count(*)::int v from platform_private.mobilerun_reply_semantic_records where tenant_id=$1 and reply_text like $2',[other.id,'%'+fragment+'%']),0);
    }
    const maskedTask=crypto.randomUUID(),maskedScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[negativeScan.id,maskedTask]);
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[other.id,aReplyLease,maskedScan,maskedTask,[freshRef],{reference:freshRef,decision:'not_success',text:'［已隱藏］，尚未登記'}]),true);
    assert.ok((await readSettings()).reviewRecords.some(r=>r.text==='［已隱藏］，尚未登記'),'meaningful masked wording remains visible');
    for(const wording of ['已安排12/24 19:00','12月24日19:00已安排','已安排2026/12/24 19:00','已安排2026-12-24 19:00','已安排2028-02-29 09:30','已安排2026-12-24 19:00，另2028-02-29 09:30','已安排2026-12-24 19:00，［已隱藏］']){
    const dateTask=crypto.randomUUID(),dateScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[negativeScan.id,dateTask]);
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,array[]::uuid[],$5::uuid[],$6::jsonb) v',[other.id,aReplyLease,dateScan,dateTask,[freshRef],{reference:freshRef,decision:'unclear',text:wording}]),true);
    assert.ok((await readSettings()).reviewRecords.some(r=>r.text===wording),'ordinary date/time wording remains visible');
    }
    assert.deepEqual(await otherNoticeSnapshot(),before);
    const uncertainTask=crypto.randomUUID(),uncertainScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[negativeScan.id,uncertainTask]);
    assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'finish',$3,$4,'observed',null,$5::uuid[]) v",[other.id,aReplyLease,uncertainScan,uncertainTask,[freshRef]]),true);
    assert.ok((await readSettings()).reviews.some(r=>r.reason==='source_unverified'&&r.count===1),'later unverified quote remains in generic review despite prior native record');
    const positiveTask=crypto.randomUUID(),positiveScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,status,provider_task_id,phone_cycle) select tenant_id,destination_id,revision,route_epoch,refs,'running',$2,phone_cycle from platform_private.mobilerun_reply_scans where id=$1 returning id v",[negativeScan.id,positiveTask]);
    // Use the actual adapter output, not a hand-constructed success receipt.
    // The full merchant fixture installs the established confirmation notice
    // trigger and the adapter authorization is the real leased SQL scope.
    const connected=await inspectDirectionDisputedQuote({
      chat:negativeScan.chat,references:[freshRef],id:positiveScan,taskId:positiveTask,dispatchLease:aReplyLease
    },freshRef,'已幫您登記',entry=>one("select public.mobilerun_reply_worker($1,$2,'authorize',$3,$4,null,$5,$6::uuid[]) v",
      [other.id,entry.dispatchLease,entry.id,entry.taskId,entry.chat,entry.references]));
    assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[freshBooking]),'pending');
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],$6::uuid[],$7::jsonb) v',[other.id,aReplyLease,positiveScan,positiveTask,connected.candidates,connected.review,connected.nativeReview]),true);
    assert.equal(await one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],$6::uuid[],$7::jsonb) v',[other.id,aReplyLease,positiveScan,positiveTask,connected.candidates,connected.review,connected.nativeReview]),false,'repeat receipt cannot confirm or enqueue a second notice');
    const positive=(await readSettings()).reviewRecords.find(r=>r.aiDecision==='success');assert.ok(positive);assert.equal(positive.confirmed,true);assert.equal(positive.manualDecision,null);
    assert.equal(await one(`select status v from ${os}.bookings where id=$1`,[freshBooking]),'confirmed');
    await db.exec('set constraints all immediate'); // Observe real deferred outbox writes inside rollback fixture.
    assert.equal((await otherNoticeSnapshot()).filter(row=>row.booking_id===freshBooking&&row.channel==='member'&&row.event_key.includes(':confirmed:')).length,1);
  }finally{await db.exec('rollback');}

  assert.equal(await one('select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[other.id,aReplyLease,freshJob]),false);
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'reserve_stop_after_reply',$3) v",[other.id,aReplyLease,aScan.id]),false,'new sent reference defeats immediate shutdown after prior reply');
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
  assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false,'runtime gate remains authoritative');
  assert.equal(await one('select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[other.id,aReplyLease,freshJob]),true,'disabled native capability never blocks ordinary shutdown');
  assert.equal(await one("select platform_private.mobilerun_relay_reconcile_device($1,$2,'stopped') v",[other.id,aReplyLease]),true);
  assert.equal(await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton'),null);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=$1",[other.id]);
  assert.equal(await one('select public.mobilerun_relay_ready_hint_work(true) v'),null,'disabled capability cannot cause an external-ready read when no ordinary work');
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
  const manualSelect=await one('select public.mobilerun_relay_ready_hint_work(true) v');assert.ok(manualSelect);
  const manualLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[manualSelect.tenantId])).lease;
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'adopt_ready') v",[manualSelect.tenantId,manualLease]),true);
  const externalCycle=await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton');assert.notEqual(externalCycle,cycle);
  assert.equal(await one('select cycle_managed v from platform_private.mobilerun_reply_runtime where singleton'),false);
  assert.equal((await one("select public.mobilerun_relay_worker($1,'snapshot',$2,null,null) v",[manualSelect.tenantId,manualLease])).externalReadyOwner,true);
  // Disable capability while manually managed. Release ownership without
  // entering stopping or clearing the same physical cycle before an actual stop.
  await db.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'release_external_idle') v",[manualSelect.tenantId,manualLease]),true);
  assert.equal(await one('select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[manualSelect.tenantId]),'off');
  assert.equal(await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton'),externalCycle);
  assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'observe_external_stop') v",[manualSelect.tenantId,manualLease]),true);
  assert.equal(await one('select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton'),null);
  assert.equal(await one('select count(*)::int v from net.calls'),0,'no live outgoing HTTP');
 }finally{await db.close();}
});

// Both actual settings DOM implementations use the same inheritance contract.
test('AC-REPLY-INHERIT-UI: neither administrator route exposes the withdrawn feature',async()=>{
 const {JSDOM}=require('jsdom'),src=file=>readFileSync(resolve(__dirname,'../../',file),'utf8');
 const d=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'}),w=d.window,p=w.document.querySelector('dialog');
 p.showModal=()=>p.open=true;p.close=()=>p.open=false;
 const calls=[];
 try{
  w.eval(src('platform/mobilerun-settings.js'));
  w.RootMobilerunSettings.open(p,async(action,body)=>{
   calls.push({action,body});return {configured:true,mode:'dedicated',names:['甲'],revision:'r1',epoch:'e1',testDispatchAvailable:true,activation:{state:'active',enabled:true},
    reviewRecords:[{text:'<img onerror=bad>',confirmed:true}]};
  },{id:'shop',name:'甲商家'});
  await new Promise(r=>setImmediate(r));
  assert.equal(p.querySelector('.mobilerun-reply-section'),null);
  assert.equal(p.querySelector('.mobilerun-reply-record'),null);
  assert.equal(p.querySelector('img'),null);
  assert.equal(p.querySelector('.mobilerun-hourly-section'),null,'old responses cannot mount the retired controls');
  assert.doesNotMatch(p.textContent,/定時辨識|開機辨識|一次性後端確認|第二支手機|櫃檯批次確認/);
  assert.doesNotMatch(p.textContent,/回覆文字紀錄/);
  assert.deepEqual(calls.map(c=>c.action),['platform.root.mobilerun.settings.read']);
  assert.doesNotMatch(src('admin/booking-panel-core.js'),/bookingReplySettings|mobilerunReplySettingsPreview|reply\.label/);
  assert.deepEqual([...p.querySelectorAll('footer button')].map(b=>b.textContent),['重新讀取','儲存']);
  assert.equal(p.querySelector('.mobilerun-room-list input').value,'甲');
 }finally{w.close();}
});

test('AC-REPLY-PROOF-003: real private diagnostic permit is once-only, exact TEST binding and idle lease, with original bookings and capability gate unchanged',async()=>{
 const db=new PGlite(),root='U'+'a'.repeat(32),staff='U'+'b'.repeat(32),schema='business_0870f970075f444dba5388374ffc2706';
 const migration=name=>readFileSync(resolve(__dirname,'../../supabase/migrations',name),'utf8');
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema platform_private;create schema ${schema};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz,features jsonb default '{"booking":true}');
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create table ${schema}.booking_audit_events(actor_line_user_id text,actor_role text,result text,target_type text,action text,target_id text,metadata jsonb);
   create table ${schema}.bookings(id uuid primary key,updated_at timestamptz not null,contact_source text,status text,start_at timestamp not null,
     member_id uuid,request_id text,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,admin_note text,confirmed_by text,confirmed_at timestamptz);
   create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
   create schema net;create table net.calls(body jsonb,url text,headers jsonb,timeout_ms integer);
   create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into net.calls values($2,$1,$3,$4);select 1::bigint$$;
   insert into vault.decrypted_secrets values('mobilerun_relay_worker_secret','synthetic-test-worker-key');`);
  for(const file of ['20261217201700_mobilerun_booking_relay_queue.sql','20261218001500_mobilerun_cancel_request_snapshot.sql','20261218030128_mobilerun_destination_routes.sql',
   '20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql',
   '20261219001500_mobilerun_shared_dispatch.sql','20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql',
   '20261219003000_mobilerun_shop_activation.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql',
   '20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql',
   '20261219113200_mobilerun_recent_room_queue.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql','20261222122200_mobilerun_device_webhook_wake.sql',
   '20261224090100_mobilerun_booking_reply_reference.sql','20261224090200_mobilerun_reply_scope.sql','20261224090300_mobilerun_reply_scan_queue.sql',
   '20261224090400_mobilerun_reply_review_receipt.sql','20261224090500_mobilerun_reply_scan_claim.sql','20261224090600_mobilerun_reply_wake_gate.sql',
   '20261224090700_mobilerun_reply_scope_fence.sql','20261224090800_mobilerun_reply_worker.sql','20261224090900_mobilerun_reply_review_summary.sql'])await db.exec(migration(file));
  await db.exec(migration('20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
  for(const file of ['20261224091000_mobilerun_reply_confirmation.sql','20261224120000_mobilerun_reply_inherit_rooms.sql','20261224120100_mobilerun_reply_warm_cycle.sql',
   '20261224120200_mobilerun_reply_semantic_review.sql','20261224120300_mobilerun_native_quote_diagnostic.sql','20261225001000_mobilerun_native_covisible_proof.sql','20261225001700_mobilerun_scoped_reply_confirmation_trial.sql'])await db.exec(migration(file));
  assert.equal(await one('select count(*)::int v from platform_private.mobilerun_native_diagnostic_permits'),0,'migration never arms');
  assert.equal(await one('select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton'),false);
  await db.query("insert into platform_private.tenants(id,runtime_schema,slug,status,name) values($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61','active','合成指定測試店'),($3,'other','other','active','其他合成店')",[A,schema,B]);
  await db.query("insert into public.admins values($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,staff]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[A,root]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'off')",[A]);
  const route=await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,A,['櫃檯通知(測試)','其他合成群']]);
  const destination=await one("select destination_id v from platform_private.mobilerun_destination_targets($1) where chat_name='櫃檯通知(測試)'",[A]);
  const otherDest=await one("select destination_id v from platform_private.mobilerun_destination_targets($1) where chat_name='其他合成群'",[A]);
  await one('select platform_private.mobilerun_reply_settings_write($1,true,30,null,null) v',[A]);
  const prepare=async(booking,sent=true)=>{
   const version=await one(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,member_id,request_id,admin_note)
    values($1,clock_timestamp(),'member','pending','2099-01-01 09:30',$2,$3,'合成備註') returning updated_at::text v`,[booking,crypto.randomUUID(),'BOOK-'+crypto.randomUUID()]);
   assert.equal(await one("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created','{}',false) v",[A,booking,version]),true);
   if(sent)await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=gen_random_uuid()::text where tenant_id=$1 and booking_id=$2",[A,booking]);
   return await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[A,booking]);
  };
  const ref=await prepare(first),epoch=route.epoch;
  const arm=(actor=root,t=A,d=destination,e=epoch,r=ref)=>one('select public.platform_mobilerun_native_diagnostic_arm($1,$2,$3,$4,$5) v',[actor,t,d,e,r]);
  const dispatch=(p,actor=root,t=A)=>one('select public.platform_mobilerun_native_diagnostic_dispatch($1,$2,$3) v',[actor,t,p]);
  const claim=p=>one('select public.mobilerun_native_diagnostic_claim($1) v',[p]);
  const auth=(p,l)=>one('select public.mobilerun_native_diagnostic_authorize($1,$2) v',[p,l]);
  const proof={sameCredentialAccess:true,scopeOk:true,rawStructureOk:true,targetUnique:true,jumpVerified:true};
  const finish=(p,l,r=proof)=>one('select public.mobilerun_native_diagnostic_finish($1,$2,$3::jsonb) v',[p,l,r]);
  const gate=()=>one('select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton');
  await assert.rejects(arm(staff),/PLATFORM_ADMIN_REQUIRED/);
  assert.equal(await arm(root,B),null);assert.equal(await arm(root,A,otherDest),null);assert.equal(await arm(root,A,destination,crypto.randomUUID()),null);assert.equal(await arm(root,A,destination,epoch,crypto.randomUUID()),null);
  assert.equal(await one("select has_function_privilege('authenticated','public.platform_mobilerun_native_diagnostic_arm(text,uuid,uuid,uuid,uuid)','execute') v"),false);
  const p=await arm();assert.ok(p);assert.equal(await arm(),null,'another live unconsumed permit cannot be created');
  assert.equal(await claim(p),null,'arming alone cannot reach signed worker');
  assert.equal(await dispatch(p,staff),false);assert.equal(await dispatch(p,root,B),false);
  assert.equal(await dispatch(p),true);assert.equal(await dispatch(p),false);
  assert.equal(await one('select count(*)::int v from net.calls'),1);
  const internal=(await db.query('select * from net.calls')).rows[0];
  assert.deepEqual(internal.body,{});assert.equal(internal.url,'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay');
  assert.deepEqual(internal.headers,{'content-type':'application/json','x-relay-worker':'synthetic-test-worker-key','x-relay-native-proof':p});
  assert.equal(await one("select has_function_privilege('authenticated','public.platform_mobilerun_native_diagnostic_dispatch(text,uuid,uuid)','execute') v"),false);
  const scope=await claim(p);assert.deepEqual(Object.keys(scope).sort(),['chat','lease','reference']);assert.equal(scope.reference,ref);assert.equal(scope.chat,'櫃檯通知(測試)');
  assert.equal(await claim(p),null,'one signed claim consumes once');assert.equal(await auth(p,scope.lease),true);assert.equal(await auth(p,crypto.randomUUID()),false);
  assert.equal(await one('select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[A]),'off');
  assert.equal(await one('select public.mobilerun_relay_acquire_work($1) v',[A]),null,'existing worker cannot contend on borrowed lease');
  assert.deepEqual(await finish(p,scope.lease),proof);assert.equal(await auth(p,scope.lease),false);assert.equal(await claim(p),null);
  assert.equal(await one('select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[A]),null);
  assert.equal(await gate(),false,'positive five booleans never open gate');
  assert.equal(await one(`select status v from ${schema}.bookings where id=$1`,[first]),'pending');
  assert.equal(await one('select count(*)::int v from net.calls'),1);assert.equal(await one('select count(*)::int v from platform_private.mobilerun_reply_scans'),0);
  const expired=await arm();await db.query("update platform_private.mobilerun_native_diagnostic_permits set armed_at=statement_timestamp()-interval '11 minutes',expires_at=statement_timestamp()-interval '1 minute' where id=$1",[expired]);
  assert.equal(await dispatch(expired),false);assert.equal(await claim(expired),null);assert.equal(await claim(expired),null);assert.ok(await one('select consumed_at::text v from platform_private.mobilerun_native_diagnostic_permits where id=$1',[expired]));
  const revoked=await arm();await db.query('update platform_private.super_admins set enabled=false');assert.equal(await dispatch(revoked),false);assert.equal(await claim(revoked),null);await db.query('update platform_private.super_admins set enabled=true');assert.equal(await claim(revoked),null);
  const arrival=await arm();assert.equal(await dispatch(arrival),true);const borrowed=await claim(arrival);assert.ok(borrowed);await prepare(second,false);
  assert.equal(await auth(arrival,borrowed.lease),false,'new ordinary booking interrupts diagnostic before the next physical operation');
  const denied=await finish(arrival,borrowed.lease);assert.equal(denied.scopeOk,false);assert.equal(denied.jumpVerified,false);
  assert.equal((await one('select public.mobilerun_relay_next_work() v')).tenantId,A,'legitimate queue survives and can now proceed');
  const busy=await arm();assert.ok(busy);assert.equal(await dispatch(busy),false);assert.equal(await claim(busy),null);assert.equal(await claim(busy),null,'busy consumes, never retries');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where tenant_id=$1 and booking_id=$2",[A,second]);
  const managed=await arm();assert.ok(managed);await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_managed=true where singleton");
  assert.equal(await dispatch(managed),false);assert.equal(await claim(managed),null,'inconsistent managed physical cycle cannot be borrowed for diagnosis even when all lanes look off');
  await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_managed=false where singleton");
  const malformed=await arm();assert.equal(await dispatch(malformed),true);const malformedLease=await claim(malformed);assert.ok(malformedLease);
  const invalid=await finish(malformed,malformedLease.lease,{...proof,rawText:'synthetic must never persist'});
  assert.deepEqual(invalid,{sameCredentialAccess:false,scopeOk:false,rawStructureOk:false,targetUnique:false,jumpVerified:false});
  assert.deepEqual(await one('select result v from platform_private.mobilerun_native_diagnostic_permits where id=$1',[malformed]),invalid);
  const timed=await arm();assert.equal(await dispatch(timed),true);const timedLease=await claim(timed);assert.ok(timedLease);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[A]);
  assert.equal(await auth(timed,timedLease.lease),false);assert.equal((await finish(timed,timedLease.lease)).jumpVerified,false);assert.equal(await claim(timed),null);
  // The real active route changes while the diagnostic holds a valid lease.
  await db.exec('begin');try{
   const changed=await arm();assert.equal(await dispatch(changed),true);const changedLease=await claim(changed);assert.ok(changedLease);
   await one('select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5) v',[root,A,route.epoch,route.revision,['其他合成群']]);
   assert.equal(await auth(changed,changedLease.lease),false);assert.equal((await finish(changed,changedLease.lease)).jumpVerified,false);
  }finally{await db.exec('rollback');}
  const absentSecret=await arm();assert.ok(absentSecret);await db.query("delete from vault.decrypted_secrets where name='mobilerun_relay_worker_secret'");
  assert.equal(await dispatch(absentSecret),false);assert.equal(await claim(absentSecret),null);
  await db.query("insert into vault.decrypted_secrets values('mobilerun_relay_worker_secret','synthetic-test-worker-key')");
  assert.equal(await dispatch(absentSecret),false,'missing config cannot retry after secret is restored');
  await db.exec('begin');try{
   const transportFailure=await arm();assert.ok(transportFailure);
   await db.exec("create or replace function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int) returns bigint language sql as $$ select null::bigint $$");
   assert.equal(await dispatch(transportFailure),false);assert.equal(await dispatch(transportFailure),false);assert.equal(await claim(transportFailure),null);
  }finally{await db.exec('rollback');}
  const stale=await arm();assert.ok(stale);await db.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[first]);assert.equal(await dispatch(stale),false);assert.equal(await claim(stale),null);assert.equal(await claim(stale),null);
  assert.equal(await gate(),false);assert.equal(await one('select count(*)::int v from net.calls'),4,'only explicitly dispatched permits generate synthetic internal POST; no real service');
  const directReference=await prepare(third);
  const directProof={...proof,jumpVerified:false,directVerified:true};
  for(const sample of [directProof,{...directProof,jumpVerified:true},{...directProof,scopeOk:false},{...directProof,directVerified:'true'},{...directProof,rawText:'forbidden'}]){
   const permit=await arm(root,A,destination,epoch,directReference);assert.ok(permit);assert.equal(await dispatch(permit),true);
   const claimed=await claim(permit);assert.ok(claimed);
   const actual=await finish(permit,claimed.lease,sample);
   if(sample===directProof)assert.deepEqual(actual,directProof);
   else{assert.notEqual(actual.directVerified,true);assert.notEqual(actual.jumpVerified,true);}
   assert.equal(await gate(),false);assert.equal(await one(`select status v from ${schema}.bookings where id=$1`,[third]),'pending');
  }
  const revokedDirect=await arm(root,A,destination,epoch,directReference);assert.equal(await dispatch(revokedDirect),true);
  const revokedClaim=await claim(revokedDirect);await db.query('update platform_private.super_admins set enabled=false');
  const revokedResult=await finish(revokedDirect,revokedClaim.lease,directProof);
  assert.equal(revokedResult.scopeOk,false);assert.equal(revokedResult.directVerified,false);assert.equal(await gate(),false);
  // Scoped delivery trial: a verified existing TEST original alone does not
  // enable any other candidate. Its actual recipient must be this root actor.
  await db.query('update platform_private.super_admins set enabled=true');
  await db.exec(`create table ${schema}.members(id uuid primary key,line_user_id text not null)`);
  const trialProof=await arm(root,A,destination,epoch,directReference);assert.ok(trialProof);
  assert.equal(await dispatch(trialProof),true);const trialBorrow=await claim(trialProof);assert.ok(trialBorrow);
  assert.deepEqual(await finish(trialProof,trialBorrow.lease,directProof),directProof);
  assert.equal(await one("select to_regprocedure('public.platform_mobilerun_reply_trial_arm(text,uuid)') is not null v"),true,'RED: exact one-time trial arm is required');
  const armTrial=(actor=root,permit=trialProof)=>one('select public.platform_mobilerun_reply_trial_arm($1,$2) v',[actor,permit]);
  await assert.rejects(armTrial(staff),/PLATFORM_ADMIN_REQUIRED/);
  assert.equal(await armTrial(),null,'unverified recipient must be denied');
  await db.query(`insert into ${schema}.members select member_id,$2 from ${schema}.bookings where id=$1`,[third,root]);
  assert.equal(await one('select public.mobilerun_relay_next_work() v'),null,'previous native proof alone cannot start an actual delivery');
  const pilot=await armTrial();assert.ok(pilot);assert.equal(await armTrial(),null,'diagnostic proof single-use');
  const unscopedScan=await one("insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs) select tenant_id,$2,revision,$3,array[$4::uuid] from platform_private.mobilerun_reply_settings where tenant_id=$1 returning id v",[A,otherDest,epoch,directReference]);
  assert.equal(await one('select platform_private.mobilerun_reply_worker_scan_allowed($1) v',[unscopedScan]),false,'same merchant other configured room cannot become a trial candidate');
  assert.equal(await gate(),false,'never enable global confirmation');
  assert.deepEqual(await one('select public.mobilerun_relay_next_work() v'),{tenantId:A,replyRelevant:true});
  const acquired=await one('select public.mobilerun_relay_acquire_work($1) v',[A]);assert.ok(acquired.lease);assert.equal(acquired.replyRelevant,true);
  const pp=(a,scan=null,task=null,chat=null,refs=null)=>one('select public.mobilerun_reply_worker($1,$2,$3,$4,$5,null,$6,$7::uuid[]) v',[A,acquired.lease,a,scan,task,chat,refs]);
  assert.equal(await pp('resume'),true);assert.equal(await pp('ready'),true);
  const ps=await pp('claim');assert.equal(ps.id,pilot);assert.deepEqual(ps.references,[directReference]);assert.equal(ps.chat,'櫃檯通知(測試)');
  assert.equal(await pp('authorize',pilot,null,ps.chat,[ref]),false);
  assert.equal(await pp('authorize',pilot,null,ps.chat,[directReference]),true);
  const pt='synthetic-one-booking-task';assert.equal(await pp('bind',pilot,pt),true);
  const finishPilot=(refs)=>one('select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],array[]::uuid[]) v',[A,acquired.lease,pilot,pt,refs]);
  assert.equal(await finishPilot([ref]),false,'wrong reference cannot confirm');
  await db.exec('begin');try{
   await db.query("update platform_private.mobilerun_reply_scans set created_at=clock_timestamp()-interval '11 minutes',trial_expires_at=clock_timestamp()-interval '1 minute' where id=$1",[pilot]);
   assert.equal(await finishPilot([directReference]),false,'expired trial cannot confirm');
  }finally{await db.exec('rollback');}
  await db.query(`update ${schema}.members set line_user_id=$1`,[staff]);
  assert.equal(await finishPilot([directReference]),false,'recipient changes fail closed');
  await db.query(`update ${schema}.members set line_user_id=$1`,[root]);
  // AC-REPLY-SCOPED-DIRECTION-E2E: replay the direction disagreement
  // through the actual phone adapter, exact database-bound lease and native
  // dual screen proof, then pass the resulting receipt to the real SQL
  // transaction. All device responses are synthetic; no provider calls.
  const wording='已幫您保留';
  const observed=await inspectDirectionDisputedQuote({...ps,id:pilot,taskId:pt,dispatchLease:acquired.lease},directReference,wording,
    entry=>pp('authorize',entry.id,entry.taskId,entry.chat,entry.references));
  assert.deepEqual(observed.candidates,[directReference],'independent native evidence resolves semantic direction disagreement');
  assert.deepEqual(observed.review,[]);
  assert.deepEqual(observed.nativeReview,{reference:directReference,decision:'success',text:wording});
  assert.equal(await one(`select status v from ${schema}.bookings where id=$1`,[third]),'pending','adapter alone does not write bookings');
  const finishObserved=()=>one('select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],$6::uuid[],$7::jsonb) v',[A,acquired.lease,pilot,pt,observed.candidates,observed.review,observed.nativeReview]);
  assert.equal(await finishObserved(),true,'canonical observed confirmation used with one current exact reference');
  assert.equal(await finishObserved(),false,'duplicate provider observation cannot confirm again');
  assert.equal(await one('select count(*)::int v from platform_private.mobilerun_reply_semantic_records where tenant_id=$1 and reference=$2',[A,directReference]),1);
  assert.equal(await one(`select status v from ${schema}.bookings where id=$1`,[third]),'confirmed');
  assert.equal(await one(`select confirmed_by v from ${schema}.bookings where id=$1`,[third]),'system:line-quoted-reply');
  assert.equal(await finishPilot([directReference]),false,'no duplicate confirmation');
  assert.equal(await one(`select count(*)::int v from ${schema}.booking_audit_events where action='BOOKING_CONFIRMED' and target_id=$1`,[third]),1);
  assert.equal(await gate(),false);
  assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[unscopedScan]),'queued');
  assert.equal(await one('select platform_private.mobilerun_reply_worker_scan_allowed($1) v',[unscopedScan]),false);
  assert.equal(await pp('reserve_stop_after_reply',pilot),true,'after a finished trial the managed phone stops even with an unapproved pending reply scan');
  // AC952-WITHDRAW003: apply the later retirement to the already tested historical schema.
  const retired=migration('20261226010300_mobilerun_reply_retired.sql');
  const beforeRows=(await db.query('select id,status,provider_task_id from platform_private.mobilerun_booking_relay_jobs order by id')).rows;
  const beforeProof=(await db.query('select id,result from platform_private.mobilerun_native_diagnostic_permits order by id')).rows;
  const beforeSemantic=(await db.query('select * from platform_private.mobilerun_reply_semantic_records order by id')).rows;
  const beforeCalls=await one('select count(*)::int v from net.calls');
  const beforeBookings=(await db.query(`select * from ${schema}.bookings order by id`)).rows;
  await db.exec('begin');try{
   await db.query("update platform_private.mobilerun_reply_scans set status='running' where id=$1",[pilot]);
   await assert.rejects(db.exec(retired),/RELAY_REPLY_ACTIVE_RECONCILIATION_REQUIRED/);
  }finally{await db.exec('rollback');}
  await db.exec(retired);
  assert.equal(await one('select enabled v from platform_private.mobilerun_reply_settings where tenant_id=$1',[A]),false);
  assert.equal(await one('select status v from platform_private.mobilerun_reply_scans where id=$1',[unscopedScan]),'cancelled');
  assert.equal(await one('select platform_private.mobilerun_reply_verified() v'),false);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_due() v'),0);
  assert.equal(await one('select platform_private.mobilerun_reply_plan_warm() v'),false);
  assert.equal(await one('select platform_private.mobilerun_reply_next_due_tenant() v'),null);
  assert.equal(await one('select platform_private.mobilerun_reply_scan_scope($1) v',[unscopedScan]),null);
  assert.equal(await armTrial(),null);
  assert.equal(await arm(),null);
  assert.equal(await dispatch(trialProof),false);
  assert.equal(await claim(trialProof),null);
  assert.equal(await finishObserved(),false);
  assert.equal(await finishPilot([directReference]),false);
  assert.equal(await pp('resume'),null);
  await assert.rejects(db.query('update platform_private.mobilerun_reply_settings set enabled=true'),/check constraint/);
  assert.deepEqual((await db.query('select id,status,provider_task_id from platform_private.mobilerun_booking_relay_jobs order by id')).rows,beforeRows);
  assert.deepEqual((await db.query('select id,result from platform_private.mobilerun_native_diagnostic_permits order by id')).rows,beforeProof);
  assert.deepEqual((await db.query('select * from platform_private.mobilerun_reply_semantic_records order by id')).rows,beforeSemantic);
  assert.equal(await one('select count(*)::int v from net.calls'),beforeCalls);
  assert.equal(await one(`select status v from ${schema}.bookings where id=$1`,[third]),'confirmed');
  assert.deepEqual((await db.query(`select * from ${schema}.bookings order by id`)).rows,beforeBookings);
  // Existing normal forwarding can still acquire, claim and retain its original room.
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null where tenant_id=$1",[A]);
  const ordinary=crypto.randomUUID();await prepare(ordinary,false);
  assert.equal((await one('select public.mobilerun_relay_next_work() v')).tenantId,A);
  const normal=await one('select public.mobilerun_relay_acquire_work($1) v',[A]);assert.ok(normal.lease);
  const warm=(action)=>one('select public.mobilerun_reply_worker($1,$2,$3) v',[A,normal.lease,action]);
  assert.equal(await warm('adopt_ready'),true,'ordinary ready-device adoption is retained');
  const normalJob=await one("select public.mobilerun_relay_worker($1,'claim',$2,null,null) v",[A,normal.lease]);
  assert.ok(normalJob,'ordinary claim still works');


 }finally{await db.close();}
});

// The shared footer used to save independent reply settings. The scope
// has been explicitly withdrawn; the forwarding-only controls must retain
// the pre-existing readback, draft and revision guards.
test('AC-REPLY-SHARED-ACTIONS and ACTIVATION: forwarding only, explicit activation and unchanged no-op',async()=>{
 const {JSDOM}=require('jsdom'),wait=()=>new Promise(r=>setImmediate(r));
 const d=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'}),w=d.window,p=w.document.querySelector('dialog');
 p.showModal=()=>p.open=true;p.close=()=>p.open=false;
 let route={configured:true,mode:'dedicated',names:['甲'],revision:'r1',epoch:'e1',testDispatchAvailable:true,activation:{state:'legacy',enabled:true,contactAuthorizationRequired:true}};
 const calls=[];
 try{
  w.eval(readFileSync(resolve(__dirname,'../../platform/mobilerun-settings.js'),'utf8'));
  w.RootMobilerunSettings.open(p,async(action,body)=>{
   calls.push({action,body});
   if(action.endsWith('settings.saveEnabled'))route={...route,mode:body.enabled?'dedicated':'off',names:body.names,revision:'r2',testDispatchAvailable:body.enabled,activation:{state:body.enabled?'active':'route_required',enabled:body.enabled}};
   return structuredClone(route);
  },{id:'shop',name:'甲商家'});await wait();
  const submit=()=>p.querySelector('#rootMerchantRelayForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
  const writes=()=>calls.filter(c=>c.action.endsWith('saveEnabled'));
  const toggle=()=>p.querySelector('#rootMerchantRelayForm input[type=checkbox]');
  assert.equal(p.querySelector('.mobilerun-reply-section'),null);
  assert.equal(writes().length,0,'opening alone cannot activate forwarding');
  submit();await wait();assert.equal(writes().length,1);assert.equal(route.activation.state,'active');
  submit();await wait();assert.equal(writes().length,1,'unchanged active route cannot duplicate a save');
  [...p.querySelectorAll('button')].find(b=>b.textContent==='新增聊天室').click();
  submit();await wait();assert.equal(writes().length,1,'blank new room cannot activate');
  p.querySelectorAll('.mobilerun-room-list input')[1].value='甲';submit();await wait();assert.equal(writes().length,1,'duplicate room cannot activate');
  p.querySelectorAll('.mobilerun-room-list input')[1].value='乙';submit();await wait();assert.deepEqual(Array.from(route.names),['甲','乙']);
  toggle().checked=false;submit();await wait();assert.equal(route.mode,'off');assert.deepEqual(Array.from(route.names),['甲','乙']);
  assert.ok(calls.every(c=>c.body.tenantId==='shop'&&!c.action.includes('.reply.')));
 }finally{w.close();}
});

test('AC-REPLY-SHARED-UNKNOWN-ROUTE and RECEIPT: uncertain route cannot be changed until explicit valid readback',async()=>{
 const {JSDOM}=require('jsdom'),wait=()=>new Promise(r=>setImmediate(r));
 for(const malformed of ['lost',{mode:'off'},{configured:false},{revision:null},{epoch:null},{activation:{state:'active',enabled:false}},{activation:{state:'legacy',enabled:true}}]){
  const d=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'}),w=d.window,p=w.document.querySelector('dialog');
  p.showModal=()=>p.open=true;p.close=()=>p.open=false;
  let route={configured:true,mode:'dedicated',names:['甲'],revision:'r1',epoch:'e1',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
  let bad=true,failRead=false,hold=null;const calls=[];
  try{
   w.eval(readFileSync(resolve(__dirname,'../../platform/mobilerun-settings.js'),'utf8'));
   w.RootMobilerunSettings.open(p,async(action,body)=>{
    calls.push({action,body});
    if(action.endsWith('settings.saveEnabled')){
     if(hold)await hold;
     route={...route,names:body.names,revision:'r2',epoch:'e2'};
     if(bad&&malformed==='lost')throw Error('response lost');
     return structuredClone({...route,...(bad?malformed:{})});
    }
    if(failRead===true)throw Error('readback unavailable');
    if(failRead)return {...route,...failRead};
    return structuredClone(route);
   },{id:'shop',name:'甲商家'});await wait();
   const submit=()=>p.querySelector('#rootMerchantRelayForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
   const writes=()=>calls.filter(c=>c.action.endsWith('saveEnabled'));
   const room=()=>p.querySelector('.mobilerun-room-list input');
   const button=text=>[...p.querySelectorAll('button')].find(b=>b.textContent===text);
   button('修改').click();room().value='乙';submit();await wait();
   assert.equal(writes().length,1);assert.match(p.querySelector('footer').textContent,/重新讀取/);
   room().value='甲';submit();await wait();assert.equal(writes().length,1,'reverting visible draft cannot mask unknown commit');
   for(const broken of [true,{configured:undefined},{revision:null},{epoch:null}]){
    failRead=broken;button('重新讀取').click();await wait();submit();await wait();assert.equal(writes().length,1);
   }
   bad=false;failRead=false;button('重新讀取').click();await wait();assert.equal(room().value,'甲');
   submit();await wait();assert.equal(writes().length,2);assert.equal(route.names[0],'甲');
   assert.equal(writes()[1].body.revision,'r2');
   // A stale result from a save after access left the merchant must not reopen the dialog.
   let release;hold=new Promise(r=>release=r);
   button('修改').click();room().value='丙';submit();await wait();
   w.RootMobilerunSettings.sync([],false);release();await wait();assert.equal(p.children.length,0);
   assert.ok(calls.every(c=>c.body.tenantId==='shop'&&!c.action.includes('.reply.')));
  }finally{w.close();}
 }
});

// Isolate the new metadata-only contract from the existing independently
// tested route, source and lease functions. No live data or actual notifications.
test('AC513-SOURCE-FUTURE: only a new leased original may bind an existing configured route and observed submit digest',async t=>{
 const db=new PGlite();const shop='business_'+A.replaceAll('-','');
 const dest='30000000-0000-4000-8000-000000000001',epoch='40000000-0000-4000-8000-000000000001',device='50000000-0000-4000-8000-000000000001',lease='60000000-0000-4000-8000-000000000001',job='70000000-0000-4000-8000-000000000001',oldJob='70000000-0000-4000-8000-000000000002';
 const ref='80000000-0000-4000-8000-000000000001',oldRef='81000000-0000-4000-8000-000000000002',member='90000000-0000-4000-8000-000000000001';
 const digest='a'.repeat(64),account=null,room='合成櫃檯',taskId='synthetic-task',root='U'+'a'.repeat(32),revision='40000000-0000-4000-8000-000000000002';
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema platform_private;create schema ${shop};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,expires_at timestamptz,features jsonb);
   create table platform_private.mobilerun_booking_relay_lanes(tenant_id uuid primary key,lease_id uuid,lease_until timestamptz,enabled boolean,phase text,idle_since timestamptz);
   create table platform_private.mobilerun_booking_relay_jobs(id uuid primary key,tenant_id uuid,booking_id uuid,booking_version timestamptz,event_kind text,status text,provider_task_id text,destination_id uuid,route_epoch uuid,chat_name text,authorized boolean,created_at timestamptz,updated_at timestamptz,failure_reason text,pending_room_cancel uuid,stop_review_pending boolean not null default false);
   create table platform_private.mobilerun_reply_scans(provider_task_id text unique,status text);
   create table platform_private.mobilerun_reply_runtime(singleton boolean primary key,phone_cycle uuid,cycle_started_at timestamptz,cycle_managed boolean,cycle_tenant uuid);
   insert into platform_private.mobilerun_reply_runtime values(true,null,null,false,null);
   create function public.mobilerun_relay_next_tenant() returns uuid language sql as $$select null::uuid$$;
   create function public.mobilerun_relay_ready_hint_work(p_ready boolean) returns jsonb language sql as $$select null::jsonb$$;
   create function public.mobilerun_relay_webhook_wake_device(p_event uuid,p_ready boolean) returns boolean language plpgsql as $$begin return public.mobilerun_relay_ready_hint_work(p_ready) is not null;end$$;
   create function platform_private.mobilerun_relay_tick_when_needed() returns void language plpgsql as $$begin if public.mobilerun_relay_next_tenant() is null then return;end if;end$$;
   create table platform_private.mobilerun_destination_lists(id uuid primary key,tenant_id uuid,revision uuid);
   create table platform_private.mobilerun_destination_bindings(id uuid primary key,list_id uuid,chat_name text,active boolean);
   create table platform_private.mobilerun_route_modes(tenant_id uuid primary key,mode text,epoch uuid);
   create table platform_private.mobilerun_contact_grants(tenant_id uuid,destination_id uuid,route_epoch uuid,booking_id uuid,granted_at timestamptz,expires_at timestamptz,confirmed_by text);
   create function platform_private.mobilerun_require_platform_root(actor text) returns void language plpgsql as $$begin if actor is distinct from '${root}' then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;end$$;
   create table platform_private.mobilerun_dispatch_events(tenant_id uuid,booking_id uuid,event_kind text,reply_reference uuid);
   create function platform_private.mobilerun_pair_route_current(j platform_private.mobilerun_booking_relay_jobs) returns boolean language sql as $$select j.authorized$$;
   create function platform_private.mobilerun_quote_source_matches(r uuid,t uuid,b uuid,d uuid,e uuid,c text,v timestamptz) returns boolean language sql as $$select exists(select 1 from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=t and j.booking_id=b and j.destination_id=d and j.route_epoch=e and j.chat_name=c and j.booking_version=v and j.status='sent' and j.authorized)$$;
   create table ${shop}.members(id uuid primary key,status text,line_user_id text);
   create table ${shop}.bookings(id uuid primary key,status text,updated_at timestamptz,start_at timestamp,member_id uuid,request_id text,receipt_submission_id text,contact_source text,confirmed_at timestamptz,admin_note text,confirmed_by text,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,reminder_enabled boolean not null default false);
   create table ${shop}.booking_audit_events(actor_line_user_id text,actor_role text,action text,target_type text,target_id text,result text,metadata jsonb);
   create table ${shop}.notice_outbox(id uuid primary key default gen_random_uuid(),booking_id uuid,channel text,event_key text,recipient text,status text,attempt_count integer,accepted_at timestamptz);
   create table ${shop}.notice_fixture(enabled boolean);
   insert into ${shop}.notice_fixture values(true);
   create function ${shop}.fixture_enqueue() returns trigger language plpgsql as $body$begin
    if new.status='confirmed' and old.status='pending' and (select enabled from ${shop}.notice_fixture) then
      insert into ${shop}.notice_outbox(booking_id,channel,event_key,recipient,status,attempt_count)
       select new.id,'member',new.id::text||':confirmed:fixture',m.line_user_id,'pending',0 from ${shop}.members m where m.id=new.member_id;
      if new.reminder_enabled then insert into ${shop}.notice_outbox(booking_id,channel,event_key,recipient,status,attempt_count)
      select new.id,'member',new.id::text||':reminder:fixture',m.line_user_id,'pending',0 from ${shop}.members m where m.id=new.member_id;end if;
    end if; return new; end$body$;
   create constraint trigger bookings_enqueue_line_notification after update on ${shop}.bookings
     deferrable initially deferred for each row execute function ${shop}.fixture_enqueue();
   insert into platform_private.tenants values('${A}','${shop}','active',null,'{"booking":true}');
   insert into platform_private.mobilerun_booking_relay_lanes values('${A}','${lease}',now()+interval '1 hour',true,'owned',null);
   insert into platform_private.mobilerun_destination_lists values('${dest}','${A}','${revision}');
   insert into platform_private.mobilerun_destination_bindings values('${dest}','${dest}','${room}',true);
   insert into platform_private.mobilerun_route_modes values('${A}','dedicated','${epoch}');
   insert into platform_private.mobilerun_contact_grants values('${A}','${dest}','${epoch}',null,now()-interval '1 hour','infinity','${root}');
   insert into ${shop}.members values('${member}','active','U'||repeat('1',32));
   insert into ${shop}.bookings(id,status,updated_at,start_at,member_id,request_id,receipt_submission_id,contact_source,confirmed_at,admin_note,confirmed_by,cancellation_requested_at,cancellation_reviewed_at) values('${first}','pending','2029-12-31T23:00:00Z','2099-01-01','${member}','BOOK-test-new',null,'member',null,'',null,null,null),('${second}','pending','2029-12-31T23:00:00Z','2099-01-01','${member}','BOOK-test-old',null,'member',null,'',null,null,null);
   insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,booking_version,event_kind,status,provider_task_id,destination_id,route_epoch,chat_name,authorized,created_at,updated_at) values('${job}','${A}','${first}','2029-12-31T23:00:00Z','created','submitting',null,'${dest}','${epoch}','${room}',true,now(),now()),('${oldJob}','${A}','${second}','2029-12-31T23:00:00Z','created','sent','old-task','${dest}','${epoch}','${room}',true,now(),now());
   insert into platform_private.mobilerun_dispatch_events values('${A}','${first}','created','${ref}'),('${A}','${second}','created','${oldRef}');`);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228130407_line513_future_source_attestation.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228133548_line513_service_source_worker.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228134704_line513_approved_route_identity.sql'),'utf8'));
  // Use the real canonical transaction, including the actual audit patches.
  const canonical=readFileSync(resolve(__dirname,'../../supabase/migrations/20261213001500_root_native_booking_confirmation.sql'),'utf8');
  await db.exec(canonical.slice(0,canonical.indexOf('-- Keep the production')));
  const systemPatch=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224091000_mobilerun_reply_confirmation.sql'),'utf8');
  await db.exec(systemPatch.slice(0,systemPatch.indexOf('-- Only the leased')));
  const actorPatch=readFileSync(resolve(__dirname,'../../supabase/migrations/20261228122130_line513_backend_technician_notice_parity.sql'),'utf8');
  const oldActor=actorPatch.match(/actor_old constant text := \$old\$([\s\S]*?)\$old\$/)[1];
  const newActor=actorPatch.match(/actor_new constant text := \$new\$([\s\S]*?)\$new\$/)[1];
  const def=(await db.query("select pg_get_functiondef('platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)'::regprocedure) d")).rows[0].d;
  assert.ok(def.includes(oldActor));await db.exec(def.replace(oldActor,newActor));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228135815_line513_backend_confirmation_scan.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228141319_line513_leased_scan_worker.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228143043_line513_hourly_device_lifecycle.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228173344_line513_prepared_source_recovery.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228192731_line513_live_terminal_witness.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261228231034_line513_exhausted_task_diagnostic.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229001056_line513_diagnostic_activation_handoff.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229011750_line513_clock_recheck.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229030530_line513_recovery_navigation.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229083710_line513_screenshot_reader.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229115900_line513_managed_scan_cycle.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229121400_line513_direct_recheck.sql'),'utf8'));
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  const scheduleSql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261229141600_line516_scheduled_windows.sql'),'utf8');
  await t.test('AC516-WINDOWS-UPGRADE: an existing enabled policy is unchanged until an administrator saves',async()=>{
   await db.exec('begin');
   try{
    await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at=clock_timestamp()+interval '34 minutes'");
    const before=await q('select to_jsonb(p) v from platform_private.mobilerun_llm_hourly_policy p where singleton');
    await db.exec(scheduleSql);
    assert.equal(await q('select $1::jsonb <@ to_jsonb(p) and p.schedule_windows is null v from platform_private.mobilerun_llm_hourly_policy p where singleton',[JSON.stringify(before)]),true);
   }finally{await db.exec('rollback');}
  });
  await db.exec(scheduleSql);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229143000_line516_relay_cycle_recheck.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261229162000_line513_room_scan.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230031500_line513_bounded_room_recheck.sql'),'utf8'));
  const conversation='e'.repeat(64);
  const worker=(action,j=job,l=lease,t=null,r=null,h=null,c=null)=>q('select public.mobilerun_llm_source_worker($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,j,device,action,t,r,h,c]);
  const prepare=(j=job,r=ref,oa=account,l=lease,h=digest)=>q('select platform_private.mobilerun_llm_source_prepare($1,$2,$3,$4,$5,$6,$7) v',[A,l,j,device,r,oa,h]);
  const seal=(oa=account,h=digest,t=taskId,c=conversation)=>q('select platform_private.mobilerun_llm_source_seal($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,lease,job,device,ref,oa,h,t,c]);
  const verify=(j=job,r=ref,oa=account,h=digest,c=conversation)=>q('select platform_private.mobilerun_llm_source_verified($1,$2,$3,$4,$5,$6,$7) v',[A,j,device,r,oa,h,c]);
  assert.equal(await worker('scope',oldJob,lease,'old-task'),null);
  await db.exec('update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()');
  assert.equal(await prepare(),false,'expired existing configured recipient consent');
  await db.exec("update platform_private.mobilerun_contact_grants set expires_at='infinity',confirmed_by=null");
  assert.equal(await prepare(),false,'no previous root-approved recipient consent');
  await db.query("update platform_private.mobilerun_contact_grants set confirmed_by=$1",[root]);
  assert.equal(await prepare(job,oldRef),false,'wrong reference never creates an eligible receipt');
  async function visionTransaction(navigate){
   const dir='../../supabase/functions/mobilerun-booking-relay/';
   const {mobilerunPhone}=await import(dir+'phone.mjs');
   const {createLlmSourceCapture}=await import(dir+'source-worker.mjs');
   const {createLlmScanRunner}=await import(dir+'scan-worker.mjs');
   const {createLineVision}=await import(dir+'vision-worker.mjs');
   const {captureLineScreenshot}=await import(dir+'line-screenshot.mjs');
   const {readGptLineScreenshot}=await import(dir+'gpt-vision.mjs');
   const {relayTextSha256}=await import(dir+'display-reference.mjs');
   const reference='TEST-'+job.replaceAll('-','').slice(0,16).toUpperCase(),bookingCode=ref.replaceAll('-','').slice(0,10);
   const original='預約識別碼：'+bookingCode+'\n\n預約日期：2099-01-01\n預約時間：00:00\n預約人：合成會員\n電話：測試\n';
   const id=crypto.randomUUID(),ownerId='test-owner',key='fixture',snapshot={phase:'owned',enabled:true,queued:0,externalReadyOwner:false};
   // Different synthetic portrait PNGs; only the provider HTTP responses are mocked.
   const frames=[
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAgCAIAAACU62+bAAAAGUlEQVR4nGNgoD1gpIMdo2AUjIJRMAqoCwAL3AACxT4fSAAAAABJRU5ErkJggg==',
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAgCAIAAACU62+bAAAAGUlEQVR4nGNgoD1gooMdo2AUjIJRMAqoCwARmAAD9HIBvAAAAABJRU5ErkJggg=='
   ];
   const images=[],dispatches=[];
   const navId=crypto.randomUUID();
   let posted,nav,navReads=0,taskReads=0;
   const fetchImpl=async(url,options)=>{
    if(url.endsWith('/tasks')){
     if(navigate&&posted){
      assert.equal(nav,undefined);nav=JSON.parse(options.body);assert.match(nav.task,/Do not send messages/);
      return Response.json({id:navId});
     }
     assert.equal(posted,undefined);posted=JSON.parse(options.body);return Response.json({id});
    }
    if(url.endsWith('/tasks/'+navId)){
     navReads++;
     return Response.json({task:{id:navId,ownerId,deviceId:device,source:'api',task:nav.task,status:'completed',
      terminal:true,succeeded:true,output:null,message:'outcome: ready\nchat: '+room}});
    }
    if(url.endsWith('/tasks/'+id)){
     taskReads++;return Response.json({task:{id,ownerId,deviceId:device,source:'api',task:posted.task,status:'completed',
      terminal:true,succeeded:true,output:{outcome:'sent_observed',reference,chat:room}}});
    }
    if(url.endsWith('/devices/'+device))return Response.json({id:device,platform:'android',state:'ready',activeTaskId:null});
    if(url.endsWith('/ui-state?filter=true')){
     if(navigate&&images.length===1&&!nav)return Response.json({
      phone_state:{packageName:'com.android.launcher3',keyboardVisible:false,isEditable:false}});
     const {native,screen}=require('../fixtures/mobilerun-native-quote.cjs');
     const view=screen([native('chat_input','',[90,1320,900,1430],[],{className:'android.widget.EditText',isFocused:true})],room);
     Object.assign(view.phone_state,{keyboardVisible:true,isEditable:true});
     if(navigate){
      view.phone_state.focusedElement={resourceId:'jp.naver.line.android:id/chat_input',className:'android.widget.EditText'};
      if(nav)view.a11y_tree.children.shift(); // filtered header omitted after authenticated handoff
     }
     return Response.json(view);
    }
    if(url.endsWith('/screenshots?hideOverlay=true&save=false'))return new Response(Buffer.from(frames.shift(),'base64'),{headers:{'Content-Type':'image/png'}});
    assert.equal(url,'https://api.openai.com/v1/responses');
    const request=JSON.parse(options.body);assert.equal(request.store,false);
    images.push(request.input[0].content[0].image_url);
    const height=Buffer.from(images.at(-1).split(',')[1],'base64').readUInt32BE(20);
    assert.ok(height>0&&height<=17,'model receives only rows above the empty focused editor');
    const observation=images.length===1?{bookingCode,source:'outgoing_original',intent:'uncertain',replyText:''}:
     {bookingCode,source:'incoming_quote',intent:'confirmed',replyText:'已經幫您安排好了'};
    const text=JSON.stringify({screen:'chat',chatTitle:room,keyboardVisible:false,observations:[observation]});
    return Response.json({id:'resp_fixture_'+images.length,status:'completed',output:[{type:'message',
     role:'assistant',status:'completed',content:[{type:'output_text',text}]}]});
   };
   const phone=mobilerunPhone({key,deviceId:device,sourceOwnerId:ownerId,fetchImpl,authorizeDestination:async e=>e.destination===room});
   const vision=createLineVision({phone,deviceId:device,key,apiKey:'fixture',origin:(l,s)=>q('select public.mobilerun_llm_vision_source($1,$2,$3,$4) v',[A,l,device,s]),
    capture:o=>captureLineScreenshot({...o,fetchImpl}),read:o=>readGptLineScreenshot({...o,fetchImpl})});
   const capture=createLlmSourceCapture({phone,reader:vision,call:(action,l,j,...args)=>worker(action,j,l,...args),
    recordWitness:(l,j,...args)=>q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,j,device,...args])});
   const runner=createLlmScanRunner({phone,reader:vision,ownerId,
    call:(action,l,...args)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[A,l,device,action,...args]),
    dispatchNotice:async()=>dispatches.push(await q('select count(*)::int v from '+shop+'.notice_outbox'))});
   await db.exec('begin');
   try{
    assert.equal(await capture.prepareSource(lease,job,ref,await relayTextSha256(original)),true);
    assert.equal(await phone.submit({reference,destination:room,ordinaryFormat:true,frontdeskFormat:true,
     eventKind:'created',booking:{eventKind:'created',replyReference:ref}},original,true),id);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=$1,updated_at=clock_timestamp() where id=$2",[id,job]);
    assert.equal(await capture.sealSource(lease,job,id,(await phone.inspect(id)).terminalSource,snapshot),true);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
    const next=crypto.randomUUID();
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1 where tenant_id=$2",[next,A]);
    const tick={lease:next,snapshot,device:{state:'ready',busy:false}};
    if(navigate){
     assert.equal(await runner.tick(tick),'llm_navigation_submitted');
     assert.equal(images.length,1);assert.deepEqual(dispatches,[]);
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
     tick.lease=crypto.randomUUID();
     await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[tick.lease,A]);
    }
    assert.equal(await runner.tick(tick),'llm_scan_confirmed');
    assert.equal(await runner.tick(tick),null);
    assert.equal(navReads,navigate?1:0);assert.equal(taskReads,navigate?3:2);assert.equal(images.length,2);assert.notEqual(images[0],images[1]);
    assert.deepEqual(dispatches,[1]);
    assert.deepEqual((await db.query('select id,status from '+shop+'.bookings order by id')).rows,
     [{id:first,status:'confirmed'},{id:second,status:'pending'}]);
    assert.deepEqual((await db.query('select booking_id,channel,recipient,status,attempt_count from '+shop+'.notice_outbox')).rows,
     [{booking_id:first,channel:'member',recipient:'U'+'1'.repeat(32),status:'pending',attempt_count:0}]);
   }finally{await db.exec('rollback');}
  }
  await t.test('AC513-VISION-TRANSACTION: witnessed send and GPT screenshot reply commit one booking and one notice',()=>visionTransaction(false));
  await t.test('AC513-VISION-NAV: text-only navigation followed by a fresh GPT quote confirms once across leases',()=>visionTransaction(true));
  await t.test('AC513-DIRECT-TRANSACTION: a bound Mobilerun quote survives lease rotation and confirms only its matching booking once',async()=>{
   const dir='../../supabase/functions/mobilerun-booking-relay/';
   const {mobilerunPhone}=await import(dir+'phone.mjs');
   const {createLlmSourceCapture}=await import(dir+'source-worker.mjs');
   const {createLlmScanRunner}=await import(dir+'scan-worker.mjs');
   const {createDirectLineReader}=await import(dir+'direct-line.mjs');
   const {relayTextSha256}=await import(dir+'display-reference.mjs');
   const reference='TEST-'+job.replaceAll('-','').slice(0,16).toUpperCase(),code=r=>r.replaceAll('-','').slice(0,10);
   const original='預約識別碼：'+code(ref)+'\n\n預約日期：2099-01-01\n預約時間：00:00\n預約人：合成會員\n電話：測試\n';
   const ownerId='fixture-owner',snapshot={phase:'owned',enabled:true,queued:0,externalReadyOwner:false};
   const rotate=async()=>{
    const next=crypto.randomUUID();
    await db.query('update platform_private.mobilerun_booking_relay_lanes set lease_id=$1 where tenant_id=$2',[next,A]);
    return {lease:next,snapshot,device:{state:'ready',busy:false}};
   };
   for(const scenario of ['wrong-code','declined','confirmed']){
    const sent=crypto.randomUUID(),read=crypto.randomUUID(),posts=[],dispatches=[],unexpected=[];
    const reply={source:'visible_incoming_quote',bookingCode:code(scenario==='wrong-code'?oldRef:ref),
     replyText:scenario==='declined'?'這筆還沒確認':'已經幫您安排好了',intent:scenario==='declined'?'not_confirmed':'confirmed'};
    const fetchImpl=async(url,options)=>{
     const host='https://api.mobilerun.ai/v1';
     if(url===host+'/tasks'&&options.method==='POST'){
      posts.push(JSON.parse(options.body));return Response.json({id:posts.length===1?sent:read});
     }
     if(options.method==='GET'){
      if(url===host+'/devices/'+device)return Response.json({id:device,platform:'android',state:'ready',activeTaskId:null});
      const terminal={ownerId,deviceId:device,source:'api',status:'completed',terminal:true,succeeded:true};
      if(url===host+'/tasks/'+sent)return Response.json({task:{...terminal,id:sent,task:posts[0].task,
       output:{outcome:'sent_observed',reference,chat:room}}});
      if(url===host+'/tasks/'+read)return Response.json({task:{...terminal,id:read,task:posts[1].task,
       output:{outcome:'observed',chat:room,replies:[reply]}}});
     }
     unexpected.push(url);throw Error('unexpected external request');
    };
    const phone=mobilerunPhone({key:'fixture',deviceId:device,sourceOwnerId:ownerId,fetchImpl,authorizeDestination:async e=>e.destination===room});
    const reader=createDirectLineReader({phone,deviceId:device,origin:(l,s)=>q('select public.mobilerun_llm_vision_source($1,$2,$3,$4) v',[A,l,device,s])});
    const capture=createLlmSourceCapture({phone,reader,call:(action,l,j,...args)=>worker(action,j,l,...args),
     recordWitness:(l,j,...args)=>q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,j,device,...args])});
    const runner=createLlmScanRunner({phone,reader,ownerId,
     call:(action,l,...args)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[A,l,device,action,...args]),
     dispatchNotice:async()=>dispatches.push(await q("select count(*)::int v from "+shop+".notice_outbox n join platform_private.mobilerun_llm_backend_scans s on s.status='completed' where n.booking_id=$1 and s.navigation_task_id=$2",[first,read]))});
    await db.exec('begin');
    try{
     assert.equal(await capture.prepareSource(lease,job,ref,await relayTextSha256(original)),true);
     assert.equal(await phone.submit({reference,destination:room,ordinaryFormat:true,frontdeskFormat:true,
      eventKind:'created',booking:{eventKind:'created',replyReference:ref}},original,true),sent);
     await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=$1,updated_at=clock_timestamp() where id=$2",[sent,job]);
     assert.equal(await capture.sealSource(lease,job,sent,(await phone.inspect(sent)).terminalSource,snapshot),true);
     await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
     assert.equal(await runner.tick(await rotate()),'llm_navigation_submitted');
     assert.equal(await q("select navigation_task_id v from platform_private.mobilerun_llm_backend_scans where status='navigating'"),read);
     assert.equal(posts.length,2);assert.ok(!posts[1].task.includes(code(ref)));assert.ok(!posts[1].task.includes('合成會員'));
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);assert.deepEqual(dispatches,[]);
     const accepted=scenario==='confirmed',tick=await rotate();
     assert.equal(await runner.tick(tick),accepted?'llm_scan_confirmed':null,scenario);
     assert.equal(await runner.tick(tick),null,'replaying the tick cannot submit or confirm twice');
     assert.equal(posts.length,2);assert.deepEqual(unexpected,[]);
     assert.equal(await q('select status v from platform_private.mobilerun_llm_backend_scans where navigation_task_id=$1',[read]),accepted?'completed':'discarded');
     assert.deepEqual((await db.query('select id,status from '+shop+'.bookings order by id')).rows,
      [{id:first,status:accepted?'confirmed':'pending'},{id:second,status:'pending'}]);
     assert.deepEqual(dispatches,accepted?[1]:[]);
     assert.deepEqual((await db.query('select booking_id,channel,recipient,status,attempt_count from '+shop+'.notice_outbox')).rows,
      accepted?[{booking_id:first,channel:'member',recipient:'U'+'1'.repeat(32),status:'pending',attempt_count:0}]:[]);
    }finally{await db.exec('rollback');}
   }
  });
  await t.test('AC513-ROOM-TRANSACTION: one leased room, multiple bookings, independent original and outbox checks',async()=>{
   const dir='../../supabase/functions/mobilerun-booking-relay/';
   const {mobilerunPhone}=await import(dir+'phone.mjs');
   const {createLlmSourceCapture}=await import(dir+'source-worker.mjs');
   const {createLlmScanRunner}=await import(dir+'scan-worker.mjs');
   const {createDirectLineReader}=await import(dir+'direct-line.mjs');
   const {relayTextSha256}=await import(dir+'display-reference.mjs');
   const ownerId='fixture-owner',snapshot={phase:'owned',enabled:true,queued:0,externalReadyOwner:false};
   const code=r=>r.replaceAll('-','').slice(0,10);
   const jobs=[],originals=new Map(),other=crypto.randomUUID();
   const invoke=(action,l,batch=null,task=null,results=null,tenant=A,d=device)=>
    q('select public.mobilerun_llm_room_worker($1,$2,$3,$4,$5,$6,$7) v',
      [tenant,l,d,action,batch,task,results===null?null:JSON.stringify(results)]);
   const rotate=async()=>{
    const next=crypto.randomUUID();
    await db.query('update platform_private.mobilerun_booking_relay_lanes set lease_id=$1 where tenant_id=$2',[next,A]);
    return {lease:next,snapshot,device:{state:'ready',busy:false}};
   };
   const terminal={ownerId,deviceId:device,source:'api',status:'completed',terminal:true,succeeded:true};
   let sending,read,replies,posts,coverage='partial';
   const fetchImpl=async(url,options)=>{
    const host='https://api.mobilerun.ai/v1';
    if(url===host+'/devices/'+device+'/apps/jp.naver.line.android'&&options.method==='PUT'){
     assert.equal(sending,null);
     assert.equal(posts.length,0);
     assert.deepEqual(JSON.parse(options.body),{});
     return new Response(null,{status:204});
    }
    if(url===host+'/tasks'&&options.method==='POST'){
     const {task}=JSON.parse(options.body);
     if(!sending){posts.push(task);return Response.json({id:read});}
     const {id,reference,chat}=sending;
     originals.set(id,{...terminal,id,task,output:{outcome:'sent_observed',reference,chat}});
     return Response.json({id});
    }
    if(options.method==='GET'){
     if(url===host+'/devices/'+device)return Response.json({id:device,platform:'android',state:'ready',activeTaskId:null});
     if(url===host+'/tasks/'+read)return Response.json({task:{...terminal,id:read,task:posts.at(-1),
       ...(replies===null?{status:'failed',succeeded:false,message:'Task execution timed out after 115 seconds'}:
        {output:{outcome:'observed',chat:room,...(Array.isArray(replies)?{coverage,replies}:replies)}})}});
     const original=originals.get(url.split('/').at(-1));
     if(original)return Response.json({task:original});
    }
    throw Error('unexpected request');
   };
   const phone=mobilerunPhone({key:'fixture',deviceId:device,sourceOwnerId:ownerId,fetchImpl,authorizeDestination:async()=>true});
   const reader=createDirectLineReader({phone,deviceId:device,origin:()=>assert.fail('legacy origin')});
   const capture=createLlmSourceCapture({phone,reader,call:(action,l,j,...args)=>worker(action,j,l,...args),
    recordWitness:(l,j,...args)=>q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,j,device,...args])});
   await db.exec('begin');
   try{
    for(const role of ['anon','authenticated','service_role']){
     assert.equal(await q("select has_function_privilege($1,'public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)','execute') v",[role]),role==='service_role');
     assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_claim_room(uuid,uuid,uuid)','execute') v",[role]),false);
    }
    await db.query("insert into platform_private.mobilerun_destination_bindings values($1,$2,$3,true)",[other,dest,room+'二']);
    await db.query("insert into platform_private.mobilerun_contact_grants values($1,$2,$3,null,now()-interval '1 hour','infinity',$4)",[A,other,epoch,root]);
    for(let i=0;i<4;i++){
     const j=i?crypto.randomUUID():job,b=i?crypto.randomUUID():first,r=i?'80'+crypto.randomUUID().slice(2):ref;
     const m=i?crypto.randomUUID():member,recipient='U'+String(i+1).repeat(32),id=crypto.randomUUID();
     const chat=i===3?room+'二':room,reference='TEST-'+j.replaceAll('-','').slice(0,16).toUpperCase();
     if(i){
      await db.query('insert into '+shop+'.members values($1,\'active\',$2)',[m,recipient]);
      await db.query("insert into "+shop+".bookings(id,status,updated_at,start_at,member_id,request_id,contact_source,admin_note) values($1,'pending','2029-12-31T23:00:00Z','2099-01-01',$2,'BOOK-synthetic','member','')",[b,m]);
      await db.query("insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,booking_version,event_kind,status,destination_id,route_epoch,chat_name,authorized,created_at,updated_at) values($1,$2,$3,'2029-12-31T23:00:00Z','created','submitting',$4,$5,$6,true,now(),now())",[j,A,b,i===3?other:dest,epoch,chat]);
      await db.query("insert into platform_private.mobilerun_dispatch_events values($1,$2,'created',$3)",[A,b,r]);
     }
     const original='預約識別碼：'+code(r)+'\n\n預約日期：2099-01-01\n預約時間：00:00\n預約人：合成會員\n電話：測試\n';
     sending={id,reference,chat};
     assert.equal(await capture.prepareSource(lease,j,r,await relayTextSha256(original)),true);
     assert.equal(await phone.submit({reference,destination:chat,ordinaryFormat:true,frontdeskFormat:true,
      eventKind:'created',booking:{eventKind:'created',replyReference:r}},original,true),id);
     // Mixed provider encodings in the same room must be corroborated
     // independently at sealing and again before presenting a reply.
     if(i===1)Object.assign(originals.get(id),{output:null,message:'outcome: sent_observed\nreference: '+reference+'\nchat: '+chat});
     await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=$1,updated_at=clock_timestamp() where id=$2",[id,j]);
     assert.equal(await capture.sealSource(lease,j,id,(await phone.inspect(id)).terminalSource,snapshot),true);
     await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[j]);
     jobs.push({j,b,r,recipient,id});
    }
    sending=null;
    assert.equal(await invoke('take',lease),null,'external device');
    await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_managed=true,cycle_tenant=$1",[A]);
    assert.equal(await invoke('take',lease,null,null,null,crypto.randomUUID()),null,'cross tenant');
    assert.equal(await invoke('take',lease,null,null,null,A,crypto.randomUUID()),null,'cross device');
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='queued' where id=$1",[oldJob]);
    assert.equal(await invoke('take',lease),null,'ordinary delivery has priority');
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[oldJob]);
    await db.exec('savepoint originals');
    // AC519 — preserve the signed relay and original receipts, but only a
    // separately authenticated frontdesk transaction can confirm.
    await db.exec(`
     alter table platform_private.tenants add column name text default '合成商家', add column slug text default 'test-shop',
       add column module_line jsonb default '{"booking":{"frontdesk":{"enabled":true,"loginChannelId":"test"}}}';
     create table platform_private.frontdesk_staff(tenant_id uuid,login_channel_id text,permission_mode text,status text,oa_verified_at timestamptz);
     insert into platform_private.frontdesk_staff values('${A}','test','review','approved',now());
     create function platform_private.frontdesk_booking_json(p_schema text,p_id uuid) returns jsonb language plpgsql as $p$
     declare v jsonb;
     begin
      select jsonb_build_object('id',id,'updatedAt',updated_at,'status',status,'cancellationPending',cancellation_requested_at is not null,'reviewKind','new') into v
      from ${shop}.bookings where id=p_id;
      return v;
     end $p$;
     create function public.platform_frontdesk_request(t uuid,actor text,c text,at_time timestamptz,op text,body jsonb) returns jsonb language plpgsql as $p$
     declare bid uuid:=(body->>'bookingId')::uuid;
     begin
      if actor<>'approved' or t<>'${A}' then raise exception 'FRONTDESK_UNAVAILABLE';end if;
      if op='bookings' then return jsonb_build_object('bookings',jsonb_build_array(platform_private.frontdesk_booking_json('${shop}',bid)));end if;
      update ${shop}.bookings set status='confirmed',confirmed_at=now(),confirmed_by=actor
       where id=bid and updated_at=(body->>'expectedUpdatedAt')::timestamptz and status='pending' and body->>'status'='confirmed';
      if not found then raise exception 'BOOKING_CONFLICT';end if;
      return jsonb_build_object('booking',platform_private.frontdesk_booking_json('${shop}',bid),'alreadyApplied',false);
     end $p$;`);
    await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230061000_line519_frontdesk_handoff.sql'),'utf8')
     .replaceAll('aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',device));
    const phone2='5866182a-5645-41e3-b7c8-2f00391cfc25';
    const desk=(action,l=null,b=null,task=null,reason=null,d=phone2)=>q('select public.mobilerun_desk_worker($1,$2,$3,$4,$5,$6) v',[d,action,l,b,task,reason]);
    const lookup=(list,actor='approved',body=null,batch=null)=>q("select public.platform_frontdesk_code_request($1,$2,'test',now(),null,$3,$4,$5,$6) v",
     [A,actor,body?'booking.update':'bookings',list,batch,body]);
    const expectDenied=async(fn,pattern)=>{
     await db.exec('savepoint denied');
     await assert.rejects(fn,pattern);await db.exec('rollback to denied');
    };
    const setDesk=(actor,rev=null,n=3)=>q("select public.platform_mobilerun_desk_settings($1,$2,'合成入口','資格申請',$3,$4) v",[actor,A,rev,n]);
    for(const role of ['anon','authenticated','service_role']){
     assert.equal(await q("select has_function_privilege($1,'public.platform_frontdesk_code_request(uuid,text,text,timestamptz,text,text,text[],uuid,jsonb)','execute') v",[role]),role==='service_role');
     assert.equal(await q("select has_function_privilege($1,'public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text)','execute') v",[role]),role==='service_role');
     assert.equal(await q("select has_table_privilege($1,'platform_private.mobilerun_desk_items','select') v",[role]),false);
    }
    await expectDenied(()=>setDesk('invalid'),/PLATFORM_ADMIN_REQUIRED/);
    const saved=await setDesk(root);
    assert.equal(saved.menu,'資格申請');
    await db.exec('savepoint limit_tests');
    await setDesk(root,saved.revision,1);
    await expectDenied(()=>lookup(jobs.slice(0,3).map(x=>code(x.r))),/FRONTDESK_CODE_LIMIT/);
    await db.exec('rollback to limit_tests');
    await setDesk(root,saved.revision,7);
    assert.equal((await lookup(jobs.map(x=>code(x.r)))).bookings.length,4);
    await db.exec('rollback to limit_tests');
    await expectDenied(()=>setDesk(root),/CONFLICT/);
    assert.equal(await desk('acquire'),null);
    // Use the real ordering and stop guards in this isolated source fixture.
    const ordered=readFileSync(resolve(__dirname,'../../supabase/migrations/20261226203500_mobilerun_ordered_forwarding.sql'),'utf8');
    const replySql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224090800_mobilerun_reply_worker.sql'),'utf8');
    await db.exec(`
     alter table platform_private.mobilerun_booking_relay_jobs add column review_lease uuid;
     alter table platform_private.mobilerun_booking_relay_lanes add column phase_changed_at timestamptz default now();
     alter table platform_private.mobilerun_reply_scans add column tenant_id uuid;
     create function platform_private.mobilerun_queue_disposition(platform_private.mobilerun_booking_relay_jobs) returns text language sql as $$select null::text$$;
     create function platform_private.mobilerun_reply_verified() returns boolean language sql as $$select false$$;
    `);
    await db.exec(ordered.slice(ordered.indexOf('create function platform_private.mobilerun_relay_stop_blocked()'),ordered.indexOf('do $worker$',ordered.indexOf('create function platform_private.mobilerun_relay_stop_blocked()'))));
    await db.exec(ordered.slice(ordered.indexOf('create or replace function platform_private.mobilerun_relay_reserve_stop('),ordered.indexOf('create or replace function platform_private.mobilerun_relay_reconcile_start(')));
    await db.exec(replySql.slice(replySql.indexOf('create function public.mobilerun_relay_next_work()'),replySql.indexOf('-- A selector is only a hint')));
    await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230091500_line519_verified_handoff.sql'),'utf8'));
    // AC513-DUAL: run the actual signed reservation and both device leases.
    await db.exec('savepoint dual');
    {
     const cycle=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql'),'utf8');
     await db.exec(cycle.slice(cycle.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),cycle.indexOf('-- Only previously authorized exact tenant/room/epoch')));
     await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230105000_line513_skip_reviewed_replies.sql'),'utf8'));
     await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230125200_line513_scheduled_desk_start.sql'),'utf8')
      .replaceAll('aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',device));
     const token=lease;
     const timer=action=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,token,device,action]);
     const early=(l=token)=>desk('scheduled_acquire',null,l);
     const manual=await invoke('take',token),nav=crypto.randomUUID();
     assert.equal(await invoke('bind',token,manual.batchId,nav),true);
     assert.equal(await invoke('discard',token,manual.batchId,nav),true);
     await db.exec("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '8 minutes';update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null; update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_managed=false,cycle_started_at=null,cycle_tenant=null; update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at=clock_timestamp()+interval '41 minutes'");
     await db.exec('savepoint idle_timer');
     const claimReader=()=>db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[token,A]);
     assert.equal(await q('select platform_private.mobilerun_llm_request_room($1,$2) v',[A,manual.batchId]),true);
     await claimReader();assert.equal(await timer('reserve'),true);
     assert.equal(await early(),null,'manual request never starts the second device');
     await db.exec('rollback to idle_timer');
     await claimReader();
     await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='starting'");
     assert.equal(await early(),null,'new and cancelled forwarding start only the first device');
     await db.exec('rollback to idle_timer');
     await claimReader();await db.exec("update platform_private.mobilerun_llm_hourly_policy set next_due_at=clock_timestamp()");
     assert.equal(await timer('reserve'),true);
     assert.equal(await early(crypto.randomUUID()),null,'wrong reader lease');
     assert.equal(await desk('scheduled_acquire',null,token,null,null,device),null,'wrong desk phone');
     const slot=await early();
     assert.ok(slot?.lease,'timer warms the desk before any code is known');
     assert.equal(await early(),null,'a single warm lease');
     for(const change of [
      "update platform_private.frontdesk_staff set status='suspended'",
      "update platform_private.mobilerun_llm_hourly_policy set enabled=false",
      "update platform_private.mobilerun_desk_settings set revision=gen_random_uuid()",
      "update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid()",
      "update platform_private.mobilerun_booking_relay_lanes set lease_id=gen_random_uuid()",
      "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()"
     ]){
      await db.exec('savepoint stale_dual');await db.exec(change);
      assert.equal(await desk('scheduled_start',slot.lease,token),false,change);
      await db.exec('rollback to stale_dual');
     }
     assert.equal(await desk('scheduled_start',slot.lease,token),true);
     assert.equal(await desk('scheduled_start',slot.lease,token),false);
     assert.equal(await desk('release',slot.lease),true);
     assert.equal(await timer('ready'),true);
     const waiting=await desk('acquire',null,null,null,'parallel');
     assert.equal(await desk('ready',waiting.lease),true);
     assert.equal(await desk('next',waiting.lease),null);
     assert.equal(await desk('stop',waiting.lease),false,'no premature stop before reader ends');
     assert.equal(await q('select count(*)::int v from platform_private.mobilerun_desk_batches'),0,'no empty batch');
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
     await db.exec('savepoint no_match');
     await db.exec("update platform_private.mobilerun_llm_hourly_policy set cycle_until=clock_timestamp()-interval '1 second'");
     assert.equal(await desk('stop',waiting.lease),true,'bounded on lost reader');
     await db.exec('rollback to no_match');
     await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='stopping'");
     assert.equal(await desk('stop',waiting.lease),true,'no replies, both may stop');
     assert.equal(await desk('stopped',waiting.lease),true);
    }
    await db.exec('rollback to dual');
    // AC513-SIGNAL: signed message discovery, read-only standby, trace, and scoped desk queue.
    await db.exec('savepoint signals');
    {
     for(const name of ['20261230105000_line513_skip_reviewed_replies.sql','20261230125200_line513_scheduled_desk_start.sql','20261230141800_line513_message_backtracking.sql','20261231012300_line513_pending_notice.sql'])
      await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/'+name),'utf8')
       .replaceAll('aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',device));
     // AC513-SPLIT: apply the new migration over the actual dual-phone
     // baseline. Keep previous-version upgrade fixtures independent.
     await db.exec('savepoint separated');
     {
      const cycle=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql'),'utf8');
      await db.exec(cycle.slice(cycle.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),cycle.indexOf('-- Only previously authorized exact tenant/room/epoch')));
      await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261231034000_line513_relay_only.sql'),'utf8'));
      for(const role of ['anon','authenticated','service_role']){
       for(const fn of ['mobilerun_llm_reader_live(uuid,uuid)','mobilerun_llm_slot_end(jsonb,timestamptz)',
        'mobilerun_llm_note_busy_slot(timestamptz)','mobilerun_llm_waiting_slot(uuid,uuid,timestamptz)','mobilerun_desk_lookup_id(uuid,text)'])
        assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'platform_private.'+fn]),false);
      }
      const worker=(action,l=lease,d=device)=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,l,d,action]);
      const canRead=()=>q('select platform_private.mobilerun_llm_scan_lane_live($1,$2) v',[A,lease]);
      assert.equal(await canRead(),false,'ordinary forwarding lease cannot read other pending bookings');
      assert.equal(await invoke('take',lease,null,'signals-v1'),null,'stale phone callback cannot start a scan');
      assert.equal(await worker('authorized'),false);
      // No relay event for a legal non-LINE booking. Existing references
      // have priority over a booking UUID alias; collisions return no row.
      const manualIds=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
      for(const [i,id] of manualIds.entries()){
       await db.query("insert into "+shop+".bookings(id,status,updated_at,start_at,contact_source) values($1,$2,now(),'2099-01-01',$3)",
         [id,['pending','confirmed','cancelled'][i],['admin','frontdesk','member'][i]]);
      }
      const keys=manualIds.map(code);
      const found=(await lookup(keys)).bookings;
      assert.deepEqual(found.map(b=>b.id),manualIds);
      assert.deepEqual(found.map(b=>!!b.codeReadOnly),[false,true,true]);
      assert.equal((await lookup([code(jobs[0].r)])).bookings[0].id,jobs[0].b);
      assert.equal((await lookup([code(jobs[0].b)])).bookings.length,0,'no second code for a relayed booking');
      await expectDenied(()=>lookup(keys,'revoked'),/FRONTDESK_UNAVAILABLE/);
      const confirmCode=b=>lookup([b.bookingCode],'approved',{bookingId:b.id,expectedUpdatedAt:b.updatedAt,status:'confirmed'});
      await expectDenied(()=>confirmCode(found[1]),/BOOKING_CONFLICT/);
      await expectDenied(()=>confirmCode(found[2]),/BOOKING_CONFLICT/);
      assert.equal((await confirmCode(found[0])).booking.status,'confirmed');
      await expectDenied(()=>confirmCode(found[0]),/BOOKING_CONFLICT/);
      await db.query("insert into platform_private.mobilerun_dispatch_events values($1,$2,'created',$3)",[A,crypto.randomUUID(),keys[1]+'abcdef0123456789abcdef']);
      assert.equal((await lookup([keys[1]])).bookings.length,0,'cross-source collision fails closed');
      const ends=(w,at)=>q("select to_char(platform_private.mobilerun_llm_slot_end($1::jsonb,$2) at time zone 'Asia/Taipei','DD HH24:MI') v",[JSON.stringify(w),'2031-01-10 '+at+'+08']);
      const range=(start,end)=>[{start,end,intervalHours:1}];
      assert.equal(await ends(range('09:00','12:00'),'10:00'),'10 11:00');
      assert.equal(await ends(range('09:00','12:00'),'12:00'),null);
      assert.equal(await ends(range('22:00','02:00'),'23:00'),'11 00:00');
      assert.equal(await ends(range('22:00','02:00'),'01:00'),'10 02:00');
      const slot=await q("select quote_literal(date_trunc('minute',clock_timestamp())-interval '2 minutes')||'::timestamptz' v");
      await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at="+slot+",schedule_windows=jsonb_build_array(jsonb_build_object('start',to_char(("+slot+") at time zone 'Asia/Taipei','HH24:MI'),'end',to_char(("+slot+"+interval '2 hours') at time zone 'Asia/Taipei','HH24:MI'),'intervalHours',1))");
      const due=()=>q('select platform_private.mobilerun_llm_hourly_due($1,false) v',[device]);
      const remember=()=>db.exec('select platform_private.mobilerun_llm_note_busy_slot('+slot+')');
      const pending=()=>q('select deferred_slot is not null v from platform_private.mobilerun_llm_hourly_policy');
      assert.equal(await pending(),false);
      assert.equal(await q("select position('perform platform_private.mobilerun_llm_note_busy_slot(clock_timestamp())' in pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure))>0 v"),true);
      await db.exec('savepoint paused; update platform_private.mobilerun_llm_hourly_policy set enabled=false');
      await remember();assert.equal(await pending(),false,'disabled scheduler stays off');
      await db.exec('rollback to paused');
      await remember();await remember();
      assert.equal(await pending(),true);
      assert.equal(await due(),null,'busy phone cannot be seized');
      await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null;update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_managed=false,cycle_tenant=null");
      assert.equal(await q("select public.mobilerun_llm_hourly_next_work($1,true) v",[device]),null,'external callback is not a timer');
      assert.equal(await due(),A,'10:02 consumes a real 10:00 conflict, not a relay event');
      for(const change of ["enabled=false","revision=gen_random_uuid()","deferred_until=clock_timestamp()","deferred_slot=null"]){
       await db.exec('savepoint policy_edit;update platform_private.mobilerun_llm_hourly_policy set '+change);
       assert.equal(await due(),null,change);await db.exec('rollback to policy_edit');
      }
      await db.exec("savepoint cancelled;update "+shop+".bookings set status='cancelled'");
      assert.equal(await due(),null,'no eligible booking');await db.exec('rollback to cancelled');
      await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
      assert.equal(await worker('adopt'),false);
      await db.exec("savepoint changed;update platform_private.mobilerun_llm_hourly_policy set revision=gen_random_uuid()");
      assert.equal(await worker('reserve'),false,'changed after selection cannot reserve');
      await db.exec('rollback to changed');
      assert.equal(await worker('reserve'),true);
      assert.equal(await worker('reserve'),false);
      assert.equal(await pending(),false);
      assert.equal(await q('select last_slot_at='+slot+" and next_due_at=last_slot_at+interval '1 hour' v from platform_private.mobilerun_llm_hourly_policy"),true);
      assert.equal(await worker('ready'),true);
      assert.equal(await worker('authorized'),true);
      assert.equal(await canRead(),true);
      assert.equal(await worker('authorized',crypto.randomUUID()),false);
      assert.equal(await worker('authorized',lease,crypto.randomUUID()),false);
      await db.exec("savepoint changed;update platform_private.mobilerun_llm_hourly_policy set revision=gen_random_uuid()");
      assert.equal(await canRead(),false,'settings revoked after startup');
      await db.exec('rollback to changed');
      assert.ok((await invoke('take',lease,null,'signals-v1'))?.batchId,'independent scheduled cycle still scans');
      await db.exec("update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid()");
      assert.equal(await canRead(),false,'new forwarding cycle cannot inherit the last grant');
      assert.equal(await worker('authorized'),false);
      // AC513-OFF: upgrade from a previously configured account. The rest of
      // this suite continues to exercise older migrations at their own boundary.
      const retire=readFileSync(resolve(__dirname,'../../supabase/migrations/20261231053844_line513_forwarding_only.sql'),'utf8');
      await db.exec(`
       update platform_private.mobilerun_desk_runtime set phase='owned',active=null,lease_until=null;
       update platform_private.mobilerun_desk_batches set status='closed';
       update platform_private.mobilerun_llm_backend_scans set expires_at=now()-interval '1 hour';
       update platform_private.mobilerun_llm_hourly_policy set enabled=true,cycle_until=null;
       create function platform_private.mobilerun_relay_next_tenant_normal() returns uuid language sql as $$select null::uuid$$;
      `);
      await expectDenied(()=>db.exec(retire),/LINE513_WAIT_FOR_IDLE/);
      assert.equal(await q('select enabled v from platform_private.mobilerun_llm_hourly_policy'),true);
      await db.exec("update platform_private.mobilerun_desk_runtime set phase='off'");
      await db.exec(retire);
      assert.equal(await q('select public.mobilerun_relay_next_work() v'),null);
      await db.exec('select platform_private.mobilerun_relay_tick_when_needed()');
      await db.exec(`create or replace function platform_private.mobilerun_relay_next_tenant_normal() returns uuid language sql as $$select '${A}'::uuid$$`);
      assert.deepEqual(await q('select public.mobilerun_relay_next_work() v'),{tenantId:A,replyRelevant:false});
      assert.equal(await q("select not enabled and next_due_at is null and deferred_slot is null and reader_cycle is null v from platform_private.mobilerun_llm_hourly_policy"),true);
      for(const name of ['mobilerun_desk_worker','mobilerun_llm_hourly_worker','mobilerun_llm_room_worker','platform_mobilerun_llm_window_settings','platform_mobilerun_desk_settings']){
       assert.equal(await q("select bool_and(not has_function_privilege('service_role',p.oid,'execute')) v from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1",[name]),true,name);
      }
      for(const name of ['platform_private.mobilerun_relay_tick_when_needed()','public.mobilerun_relay_webhook_wake_device(uuid,boolean)','public.mobilerun_relay_next_work()','public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)','platform_private.mobilerun_relay_reserve_stop(uuid,uuid)']){
       const body=await q("select prosrc v from pg_proc where oid=$1::regprocedure",[name]);
       assert.doesNotMatch(body,/mobilerun_llm_|mobilerun_desk_|deskPending/);
      }
      assert.equal(await q("select has_function_privilege('service_role','public.mobilerun_relay_next_work()','execute') v"),true);
      assert.deepEqual((await lookup(keys)).bookings.map(b=>b.id),[manualIds[0],manualIds[2]],'manual lookup excludes the known collision');
      const fresh=crypto.randomUUID();
      await db.query("insert into "+shop+".bookings(id,status,updated_at,start_at,contact_source) values($1,'pending',now(),'2099-01-01','frontdesk')",[fresh]);
      const row=(await lookup([code(fresh)])).bookings[0];
      assert.equal(row.id,fresh);assert.equal(row.deskScan,undefined);
      await expectDenied(()=>confirmCode({...row,updatedAt:'2000-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
      assert.equal((await confirmCode(row)).booking.status,'confirmed');
      await expectDenied(()=>confirmCode(row),/BOOKING_CONFLICT/);
      await expectDenied(()=>lookup(keys,'revoked'),/FRONTDESK_UNAVAILABLE/);
      await expectDenied(()=>lookup([keys[0]],'approved',{bookingId:manualIds[0],expectedUpdatedAt:found[0].updatedAt,status:'confirmed'},crypto.randomUUID()),/PLATFORM_INVALID_INPUT/);
     }
     await db.exec('rollback to separated');
     for(const role of ['anon','authenticated','service_role']){
      for(const internal of ['mobilerun_desk_reopen_message()','mobilerun_desk_unfinished(timestamptz,text)','mobilerun_desk_close(uuid,text)'])
       assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'platform_private.'+internal]),false);
      assert.equal(await q("select has_table_privilege($1,'platform_private.mobilerun_line_messages','select') v",[role]),false);
      assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_room_base(uuid,uuid,uuid,text,uuid,text,jsonb)','execute') v",[role]),false);
     }
     let activated=0,grant,traceId,checked,failedCheck;
     // PGlite uses one connection. Never roll back a concurrent bind with
     // a negative fixture's transaction-local savepoint.
     const checksDone=new Promise(resolve=>{checked=resolve;});
     const observed=async(action,l,id,task,data)=>{
      if(action==='bind_trace'&&activated)await checksDone;
      const r=await invoke(action,l,id,action==='take'?'signals-v1':task,data);
      if(action==='detect'&&r?.targets?.length){
       assert.equal(await invoke(action,l,id,task,data),null,'single discovery reservation');
       assert.equal(await invoke(action,l,id,task,data,B),null);
       traceId=id;
      }
      return r;
     };
     const scan=createLlmScanRunner({phone,reader,ownerId,roomCall:observed,call:()=>assert.fail('legacy'),
      warmDesk:async(token)=>{
       activated++;try{
       assert.equal(await desk('signal_acquire',null,crypto.randomUUID()),null);
       grant=await desk('signal_acquire',null,token);
       assert.ok(grant?.lease);
       for(const change of ["update platform_private.frontdesk_staff set status='suspended'",
        "update platform_private.mobilerun_desk_settings set revision=gen_random_uuid()",
        "update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid()",
        "update platform_private.mobilerun_booking_relay_lanes set lease_id=gen_random_uuid()",
        "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()"]){
        await db.exec('savepoint changed_signal');await db.exec(change);
        assert.equal(await desk('signal_start',grant.lease,token),false,change);
        await db.exec('rollback to changed_signal');
       }
       assert.equal(await desk('signal_start',grant.lease,token),true);
       assert.equal(await desk('release',grant.lease),true);
       }catch(err){failedCheck=err;}finally{checked();}
      },dispatchNotice:()=>assert.fail('cannot dispatch directly')});
     const at=await q("select to_char(clock_timestamp() at time zone 'Asia/Taipei','YYYY-MM-DD HH24:MI') v");
     const incoming={at,kind:'plain',ordinal:1,replyText:'已登記',intent:'confirmed'};
     read=crypto.randomUUID();posts=[];
     assert.equal(await desk('scheduled_acquire',null,lease),null);
     assert.equal(await desk('signal_acquire',null,lease),null);
     assert.equal(await scan.tick(await rotate()),'llm_navigation_submitted');
     assert.match(posts[0],/一般訊息/);
     await db.exec('savepoint no_signal');
     replies={messages:[]};assert.equal(await scan.tick(await rotate()),null);
     assert.equal(activated,0);
     await db.exec('rollback to no_signal');
     const {parseSignals}=await import(dir+'line-signals.mjs');
     const marked=await parseSignals({output:{outcome:'observed',chat:room,messages:[incoming]}},room,{asOf:at,targets:[],limit:3});
     const seen=marked.signals[0].key;
     await db.exec('savepoint repeat_signal');
     const mark=async other=>db.query("insert into platform_private.mobilerun_line_messages(tenant_id,room_key,fingerprint,message_at,completed_at) select tenant_id,case when $1 then 'other-room' else room_key end,$2,$3::timestamp,clock_timestamp() from platform_private.mobilerun_line_windows",[other,seen,at]);
     await mark(false);
     replies={messages:[incoming]};
     assert.equal(await scan.tick(await rotate()),null,'seen message cannot wake a new desk');
     assert.equal(activated,0);
     await db.exec('rollback to repeat_signal');
     await mark(true);

     replies={messages:[incoming,{...incoming,ordinal:2,kind:'quote'}]};
     const detectId=read;
     const realSubmit=phone.submitDirectRead;
     phone.submitDirectRead=async(...args)=>{read=crypto.randomUUID();return realSubmit(...args);};
     assert.equal(await scan.tick(await rotate()),'llm_navigation_submitted');
     phone.submitDirectRead=realSubmit;
     if(failedCheck)throw failedCheck;
     assert.equal(activated,1);
     assert.ok(traceId&&grant?.lease);
     assert.match(posts[1],/回溯/);assert.notEqual(read,detectId);
     assert.equal(await q("select count(*)::int v from platform_private.mobilerun_line_messages where room_key<>'other-room'"),2,'same minute and independent rooms');
     assert.equal(await q('select count(*)::int v from platform_private.mobilerun_desk_batches'),0);
     const ready=await desk('acquire',null,null,null,'parallel');
     assert.equal(await desk('ready',ready.lease),true);
     const standby=await desk('standby',ready.lease);
     assert.equal(standby.menu,'資格申請');assert.equal(standby.codes,undefined);
     assert.equal(await desk('standby',ready.lease),null,'standby only once');
     assert.equal(await desk('stop',ready.lease),false,'keep warm while tracing');
     assert.equal(await desk('release',ready.lease),true);
     await db.exec('savepoint trace_bound');
     replies={messages:[{...incoming,codes:[]}]};
     assert.equal(await scan.tick(await rotate()),null);
     const drained=await desk('acquire',null,null,null,'parallel');
     assert.equal(await desk('stop',drained.lease),true,'zero codes do not keep the desk running');
     assert.equal(await q('select count(*)::int v from platform_private.mobilerun_desk_batches'),0);
     await db.exec('rollback to trace_bound');
     const group=jobs.slice(0,3).map(x=>code(x.r));
     replies={messages:[{...incoming,codes:[...group,group[1]]}]};
     const finalStep=await rotate();
     assert.equal(await invoke('finish',finalStep.lease,traceId,detectId,[]),null,'no replay or cross-phase finish');
     assert.equal(await scan.tick(finalStep),'desk_queued');
     assert.equal(await q("select count(*)::int v from platform_private.mobilerun_desk_items where status='pending'"),3);
     assert.equal(await q("select count(*)::int v from platform_private.mobilerun_line_messages where room_key<>'other-room' and completed_at is not null"),1);
     const handoff=await desk('acquire',null,null,null,'parallel');
     assert.equal(await desk('next',handoff.lease),null,'cannot overlap standby and a write');
     await db.exec("update platform_private.mobilerun_desk_runtime set standby_at=clock_timestamp()-interval '151 seconds'");
     assert.equal(await desk('clear_standby',handoff.lease),true);
     await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=clock_timestamp()-interval '1 minute' where tenant_id=$1",[A]);
     // AC513-NOTICE: a failed transfer with no task in an older boot cannot
     // keep today's verified codes from the desk. Keep every live stop fence.
     const orphan=crypto.randomUUID();
     await db.query("insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,booking_version,event_kind,status,created_at,updated_at,failure_reason,stop_review_pending) values($1,$2,gen_random_uuid(),now(),'created','review',now()-interval '2 days',now()-interval '1 day','uncertain',true)",[orphan,A]);
     const blocked=()=>q('select platform_private.mobilerun_relay_stop_blocked() v');
     assert.equal(await blocked(),false,'orphan from an earlier boot blocked desk sealing');
     for(const change of ["updated_at=clock_timestamp()","provider_task_id='live-task'","review_lease=gen_random_uuid()","tenant_id=gen_random_uuid()"]){
      await db.exec('savepoint keep_fence');
      await db.query("update platform_private.mobilerun_booking_relay_jobs set "+change+" where id=$1",[orphan]);
      assert.equal(await blocked(),true,change);
      await db.exec('rollback to keep_fence');
     }
     for(const change of ["mobilerun_reply_runtime set cycle_managed=false","mobilerun_booking_relay_lanes set lease_until=clock_timestamp()"]){
      await db.exec('savepoint keep_fence');
      await db.exec('update platform_private.'+change);
      assert.equal(await blocked(),true,change);
      await db.exec('rollback to keep_fence');
     }
     assert.equal(await q('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,finalStep.lease]),false);
     assert.equal(await q('select sealed_at is not null v from platform_private.mobilerun_desk_batches'),true);
     const countState=status=>q("select count(*)::int v from platform_private.mobilerun_desk_items where status=$1",[status]);
     const eligible=j=>q("select platform_private.mobilerun_llm_configured_source_matches(s.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version) v from platform_private.mobilerun_llm_backend_scans s join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id where j.id=$1",[j]);
     const delivered=()=>q("select cardinality(delivered) v from platform_private.mobilerun_line_messages where room_key<>'other-room' and fingerprint=$1",[seen]);
     assert.equal(await delivered(),3);
     // Replay only the upgrade's data repair with a mixture of old attempts.
     // Neither a cancellation nor an existing confirmation notice can be released.
     await db.exec('savepoint previous_version');
     await db.exec("update platform_private.mobilerun_desk_batches set status='closed',outcome='stopped';update platform_private.mobilerun_desk_items set status='skipped',reason='stopped'");
     await db.query("update "+shop+".bookings set cancellation_requested_at=clock_timestamp() where id=$1",[jobs[1].b]);
     await db.query("insert into "+shop+".notice_outbox(booking_id,channel,event_key,status,attempt_count) values($1,'member',$2,'accepted',1)",[jobs[2].b,jobs[2].b+':confirmed:synthetic']);
     const upgrade=readFileSync(resolve(__dirname,'../../supabase/migrations/20261231012300_line513_pending_notice.sql'),'utf8');
     await db.exec(upgrade.slice(upgrade.indexOf('do $repair$')));
     assert.equal(await countState('retry_pending'),1);
     assert.equal(await eligible(job),true);
     assert.equal(await delivered(),2);
     assert.equal(await q("select count(*)::int v from "+shop+".notice_outbox"),1);
     await db.exec('rollback to previous_version');
     // Technician confirmations use a route-specific key. An outstanding
     // member notice must never cause another frontdesk submission.
     await db.exec('savepoint technician_receipt');
     await db.query("insert into "+shop+".notice_outbox(booking_id,channel,event_key,status,attempt_count,accepted_at) values($1,'technician',$2,'accepted',1,clock_timestamp())",[jobs[0].b,'technician-v2:confirmed:1:'+digest.slice(0,32)]);
     assert.equal(await eligible(job),false,'an accepted technician confirmation prevents a repeat');
     await db.exec("update platform_private.mobilerun_desk_batches set status='closed',outcome='stopped';update platform_private.mobilerun_desk_items set status='skipped',reason='stopped'");
     await db.exec(upgrade.slice(upgrade.indexOf('do $repair$')));
     assert.equal(await countState('retry_pending'),2);
     assert.equal(await delivered(),1);
     await db.exec('rollback to technician_receipt');
     await db.exec('savepoint interrupted');
     assert.equal(await desk('cancel',handoff.lease,null,null,'stopped'),true);
     assert.equal(await countState('skipped'),0);
     assert.equal(await countState('retry_pending'),3);
     assert.equal(await delivered(),0);
     assert.equal(await q("select completed_at is null v from platform_private.mobilerun_line_messages where room_key<>'other-room' and fingerprint=$1",[seen]),true);
     assert.equal(await q("select completed_at is not null v from platform_private.mobilerun_line_messages where room_key='other-room'"),true);
     assert.equal(await eligible(job),true);
     assert.equal(await q('select platform_private.mobilerun_llm_scan_blocked($1,$2) v',[A,job]),true,'no same-cycle loop');
     await db.exec("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '8 minutes';update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp()");
     assert.equal(await q('select platform_private.mobilerun_llm_scan_blocked($1,$2) v',[A,job]),false,'later cycle can read again');
     assert.equal(await q('select platform_private.mobilerun_llm_scan_pending($1,$2,$3) v',[A,finalStep.lease,device]),true);
     await db.exec('rollback to interrupted');
     const packet=await desk('next',handoff.lease);
     assert.deepEqual(packet.codes.slice().sort(),group.slice().sort());
     assert.equal(await desk('submit',handoff.lease,packet.scanId,null,packet.codes.join(' ')),true);
     assert.equal(await desk('bind',handoff.lease,packet.scanId,'signal-frontdesk',digest),true);
     await db.exec('savepoint no_hits');
     assert.equal(await desk('finish',handoff.lease,packet.scanId,'signal-frontdesk','not_found'),true);
     assert.equal(await countState('retry_pending'),3);
     assert.equal(await delivered(),0);
     assert.equal(await eligible(job),true);
     await db.exec('rollback to no_hits');
     await db.exec('savepoint uncertain');
     assert.equal(await desk('finish',handoff.lease,packet.scanId,'signal-frontdesk','timeout'),true);
     assert.equal(await countState('needs_review'),3);
     assert.equal(await countState('skipped'),0);
     assert.equal(await eligible(job),false,'unknown result held without resubmitting');
     assert.equal(await delivered(),3);
     await db.exec('rollback to uncertain');
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
     assert.equal(await q("select count(*)::int v from "+shop+".bookings where status='confirmed'"),0);
     await db.query('update '+shop+'.bookings set cancellation_requested_at=now() where id=$1',[jobs[1].b]);
     const two=(await lookup(group)).bookings;
     assert.equal(two.length,2,'one cancelled after all three codes had been sent');
     for(const item of two)assert.equal((await lookup([item.bookingCode],'approved',
      {bookingId:item.id,requestId:crypto.randomUUID(),expectedUpdatedAt:item.updatedAt,status:'confirmed'},packet.scanId)).booking.status,'confirmed');
     assert.equal((await lookup(group)).bookings.length,0);
     assert.equal(await desk('finish',handoff.lease,packet.scanId,'signal-frontdesk','partial'),true);
     assert.equal(await countState('retry_pending'),1);
     assert.equal(await countState('confirmed'),2);
     assert.equal(await delivered(),2);
     assert.equal(await eligible(jobs[1].j),false,'cancel request remains ineligible');
     assert.equal(await eligible(job),false,'no repeated frontdesk confirmation');
     assert.equal(await desk('stop',handoff.lease),true);
     assert.equal(await desk('stopped',handoff.lease),true);
     assert.equal(await q("select count(*)::int v from "+shop+".bookings where status='confirmed'"),2);
    }
    await db.exec('rollback to signals');
    const runner519=createLlmScanRunner({phone,reader,ownerId,call:()=>assert.fail('legacy scan'),roomCall:invoke,dispatchNotice:()=>assert.fail('no direct notices')});
    await db.exec('savepoint before_first_room');
    read=crypto.randomUUID();posts=[];
    assert.equal(await runner519.tick(await rotate()),'llm_navigation_submitted');
    const codes=jobs.slice(0,3).map(x=>code(x.r));
    replies=codes.map(bookingCode=>({source:'visible_incoming_quote',bookingCode,replyText:'已登記',intent:'confirmed'}));
    assert.equal(await runner519.tick(await rotate()),'desk_queued');
    assert.equal(await q("select count(*)::int v from "+shop+".bookings where status='confirmed'"),0);
    assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
    assert.equal(await desk('acquire',null,null,null,null,device),null);
    assert.equal(await desk('acquire'),null,'Phone 1 is still collecting replies');
    const stop1=token=>q('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,token]);
    await db.exec('savepoint overlap');
    await db.exec(`create or replace function public.mobilerun_relay_next_tenant() returns uuid language sql as $$select '${A}'::uuid$$;`);
    assert.equal((await q('select public.mobilerun_relay_next_work() v')).deskPending,true);
    await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '1 minute',lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
    const warm2=await desk('acquire',null,null,null,'parallel');
    assert.equal(warm2?.phase,'off','Phone 2 can warm without stopping Phone 1');
    assert.equal(await desk('start',warm2.lease),true);
    assert.equal(await desk('ready',warm2.lease),true);
    assert.equal(await desk('next',warm2.lease),null,'do not split a group that is still accumulating');
    assert.equal(await desk('stop',warm2.lease),false,'do not close the warm phone while collecting');
    assert.equal(await stop1(crypto.randomUUID()),false);
    assert.equal(await desk('next',warm2.lease),null);
    await db.exec('savepoint fast_stop');
    const sent=await q("select id v from platform_private.mobilerun_booking_relay_jobs where status='sent' and provider_task_id is not null and tenant_id=$1 limit 1",[A]);
    await db.query('update platform_private.mobilerun_booking_relay_jobs set updated_at=clock_timestamp() where id=$1',[sent]);
    assert.equal(await q('select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[A,lease,sent]),false);
    assert.ok((await desk('next',warm2.lease))?.scanId,'fast stop seals the same set');
    await db.exec('rollback to fast_stop');
    assert.equal(await stop1(lease),false,'first stop attempt seals the batch, never stops before receipt');
    const packet=await desk('next',warm2.lease);
    assert.deepEqual(packet.codes.slice().sort(),codes.slice().sort());
    assert.equal(await desk('submit',warm2.lease,packet.scanId,null,packet.codes.slice(1).join(' ')),false,'missing code');
    assert.equal(await desk('submit',warm2.lease,packet.scanId,null,packet.codes.join(' ')),true);
    assert.equal(await desk('bind',warm2.lease,packet.scanId,'desk-task',digest),true);
    assert.equal(await stop1(lease),false,'provider task ID alone is not delivery evidence');
    await db.exec('savepoint expired_delivery');
    await db.exec("update platform_private.mobilerun_desk_batches set expires_at=clock_timestamp()-interval '1 second'");
    assert.equal(await desk('received',warm2.lease,packet.scanId,'desk-task',digest),false);
    assert.equal(await stop1(lease),true,'expired delivery never leaves Phone 1 powered indefinitely');
    await db.exec('rollback to expired_delivery');
    assert.equal(await desk('received',warm2.lease,packet.scanId,'wrong-task',digest),false);
    assert.equal(await desk('received',warm2.lease,packet.scanId,'desk-task','b'.repeat(64)),false);
    assert.equal(await stop1(lease),false);
    assert.equal(await desk('release',warm2.lease),true);
    const poll2=await desk('acquire',null,null,null,'parallel');
    assert.equal(poll2.active.receiptHash,digest);
    assert.equal(await desk('received',warm2.lease,packet.scanId,'desk-task',digest),null);
    assert.equal(await desk('received',poll2.lease,packet.scanId,'desk-task',digest),true);
    assert.equal(await stop1(lease),true,'Phone 1 stops while Phone 2 still processes its only submission');
    assert.equal(await desk('stop',poll2.lease),false);
    assert.equal(await q("select count(*)::int v from "+shop+".bookings where status='confirmed'"),0);
    assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
    await db.exec('rollback to overlap');
    await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
    await db.exec('savepoint revoke_before_open');
    await db.exec("update platform_private.frontdesk_staff set status='suspended'");
    assert.equal(await desk('acquire'),null,'no approved staff');
    await db.exec('rollback to revoke_before_open');
    const held=await desk('acquire');
    assert.equal(held.phase,'off');assert.equal(await desk('acquire'),null);
    assert.equal(await desk('start',held.lease),true);
    assert.equal(await desk('ready',held.lease),true);
    const handoff=await desk('next',held.lease),batch519=handoff.scanId;
    assert.deepEqual(handoff.codes.slice().sort(),codes.slice().sort());
    assert.equal(handoff.menu,'資格申請');
    assert.equal(await desk('submit',held.lease,batch519),true);
    assert.equal(await desk('submit',held.lease,batch519),false);
    assert.equal(await desk('bind',held.lease,batch519,'real-task'),true);
    await expectDenied(()=>lookup(codes,'revoked'),/FRONTDESK_UNAVAILABLE/);
    await expectDenied(()=>lookup(['123']),/INVALID_INPUT/);
    assert.equal((await lookup([codes[0],'0000000001'])).bookings.length,1);
    const items=(await lookup(codes)).bookings;
    assert.equal(items.length,3);
    assert.ok(items.every(b=>b.deskScan===batch519));
    const approve=(b,scan=batch519,actor='approved')=>lookup([b.bookingCode],actor,
     {bookingId:b.id,requestId:crypto.randomUUID(),expectedUpdatedAt:b.updatedAt,status:'confirmed'},scan);
    await expectDenied(()=>approve(items[0],crypto.randomUUID()),/CONFLICT/);
    await expectDenied(()=>approve(items[0],null),/CONFLICT/);
    await db.exec('savepoint duplicate_code');
    await db.query("insert into platform_private.mobilerun_dispatch_events values($1,$2,'created',$3)",
     [A,crypto.randomUUID(),codes[0]+'abcdef0123456789abcdef']);
    assert.equal((await lookup([codes[0]])).bookings.length,0);
    await db.exec('rollback to duplicate_code');
    await expectDenied(()=>approve(items[0],batch519,'revoked'),/FRONTDESK_UNAVAILABLE/);
    await db.exec('savepoint before_revoke');
    await setDesk(root,saved.revision);
    await expectDenied(()=>approve(items[0]),/CONFLICT/);
    await db.exec('rollback to before_revoke');
    await db.query('update '+shop+'.bookings set cancellation_requested_at=now() where id=$1',[items[1].id]);
    await expectDenied(()=>approve(items[1]),/CONFLICT/);
    assert.equal((await lookup(codes)).bookings.length,2);
    for(const b of [items[0],items[2]]){
     assert.equal((await approve(b)).booking.status,'confirmed');
     await expectDenied(()=>approve(b),/CONFLICT/);
    }
    assert.equal((await lookup(codes)).bookings.length,0);
    assert.equal(await desk('finish',held.lease,batch519,'wrong-task','confirmed'),false);
    assert.equal(await desk('finish',held.lease,batch519,'real-task','partial'),true);
    assert.equal(await desk('stop',held.lease),true);
    assert.equal(await desk('stopped',held.lease),true);
    assert.equal(await desk('release',held.lease),true);
    assert.equal(await desk('acquire'),null);
    assert.equal(await q("select count(*)::int v from platform_private.mobilerun_desk_items where status='confirmed'"),2);
    assert.equal(await q("select count(*)::int v from "+shop+".bookings where status='confirmed'"),2);
    // AC513-SKIP. A skipped desk row must not become another automatic
    // scan even if the pending booking becomes eligible again.
    const skippedMigration=()=>db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261230105000_line513_skip_reviewed_replies.sql'),'utf8'));
    const eligible=j=>q(`select platform_private.mobilerun_llm_configured_source_matches(
     r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version) v
     from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id where j.id=$1`,[j]);
    const sameBookingOtherRoom=async target=>{
     await db.query('update platform_private.mobilerun_booking_relay_jobs set booking_id=$1 where id=$2',[target.b,jobs[3].j]);
     await db.query('update platform_private.mobilerun_llm_backend_original_receipts set reference=$1 where job_id=$2',[target.r,jobs[3].j]);
    };
    const missed=jobs.find(x=>x.b===items[1].id);
    await db.query('update '+shop+'.bookings set cancellation_requested_at=null where id=$1',[items[1].id]);
    await sameBookingOtherRoom(missed);
    assert.equal(await eligible(jobs[3].j),true,'matching second room before skip guard');
    await skippedMigration();
    assert.equal(await eligible(missed.j),false,'desk skip survives next boot');
    assert.equal(await eligible(jobs[3].j),false,'desk skip follows same booking across rooms');
    await db.exec('rollback to before_first_room');
    for(const mode of ['upgrade-receipt-unavailable','upgrade-negative','mixed','negative','unmatched','no-quote','transport','receipt-unavailable']){
     await db.exec('savepoint skip_case');
     const upgrade=mode.startsWith('upgrade-');
     if(!upgrade)await skippedMigration();
     read=crypto.randomUUID();posts=[];
     assert.equal(await runner519.tick(await rotate()),'llm_navigation_submitted');
     const roomId=await q('select room_scan_id v from platform_private.mobilerun_llm_backend_scans where navigation_task_id=$1',[read]);
     replies=codes.slice(0,2).map(bookingCode=>({source:'visible_incoming_quote',bookingCode,replyText:'已登記',intent:'confirmed'}));
     if(mode.endsWith('negative'))replies.push({source:'visible_incoming_quote',bookingCode:codes[2],replyText:'先登記候補',intent:'not_confirmed'});
     const receipt=originals.get(jobs[2].id);
     if(mode.endsWith('receipt-unavailable')){
      replies.push({...replies[0],bookingCode:codes[2]});
      originals.delete(jobs[2].id);
     }
     if(mode==='unmatched'||mode==='no-quote')replies=[];
     coverage=mode==='no-quote'?'no_native_quote':'partial';
     if(mode==='transport')assert.equal(await invoke('discard',(await rotate()).lease,roomId,read),true);
     else await runner519.tick(await rotate());
     if(upgrade)await skippedMigration();
     if(mode.endsWith('receipt-unavailable'))originals.set(jobs[2].id,receipt);
     const skipped=mode.endsWith('negative');
     assert.equal(await eligible(jobs[2].j),!skipped,mode+' matched room skip');
     assert.equal(await eligible(jobs[3].j),true,'independent booking still eligible');
     await sameBookingOtherRoom(jobs[2]);
     assert.equal(await eligible(jobs[3].j),!skipped,mode+' second room for same booking');
     assert.equal(await q('select count(*)::int v from platform_private.mobilerun_desk_items'),replies.length&&mode!=='transport'?2:0);
     await db.exec("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '30 minutes';update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp()");
     if(mode==='no-quote'){
      // Apply one explicit operator skip to previously unreviewed rows.
      // A new leader in the same room cannot pull the third booking back in.
      await db.exec('savepoint skip_one');
      await db.query('update platform_private.mobilerun_llm_backend_scans set reply_skipped=true where job_id=$1',[jobs[2].j]);
      const group=await invoke('take',(await rotate()).lease);
      assert.deepEqual(group.items.map(s=>code(s.reference)).sort(),codes.slice(0,2).sort());
      await db.exec('rollback to skip_one');
     }
     // Keep just the third booking active, start a later cycle beyond cooldown.
     await db.query('update '+shop+'.bookings set cancellation_requested_at=now() where id<>$1',[jobs[2].b]);
     assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]),skipped?null:A,mode+' scheduled start');
     const warmLease=(await rotate()).lease;
     assert.equal(await q('select platform_private.mobilerun_llm_scan_pending($1,$2,$3) v',[A,warmLease,device]),!skipped,mode+' warm boot');
     assert.equal(Boolean(await invoke('take',warmLease)),!skipped,mode+' actual claim');
     assert.equal((await lookup([codes[2]])).bookings.length,1,'manual review remains available');
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
     await db.exec('rollback to skip_case');
    }
    await db.exec('rollback to originals');
    // The signed worker receives no replies from a failed provider task.
    // Only an explicit terminal timeout can release a bounded smaller group.
    const tick=async()=>invoke('take',lease);
    const expireRoom=async row=>{
     const task=crypto.randomUUID(),l=lease;
     assert.equal(await invoke('bind',l,row.batchId,task),true);
     assert.equal(await invoke('timeout',l,row.batchId,crypto.randomUUID()),null);
     assert.equal(await invoke('timeout',l,row.batchId,task),true);
     assert.equal(await invoke('timeout',l,row.batchId,task),null);
    };
    // Use the actual boot transition. A manual request may only wake the
    // signed worker, never supply its lease or a confirmation.
    const warm=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql'),'utf8');
    await db.exec(warm.slice(warm.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),warm.indexOf('-- Only previously authorized exact tenant/room/epoch')));
    const failed=await tick();
    assert.equal(failed.items.length,3);
    await expireRoom(failed);
    const two=await tick();
    assert.equal(two.items.length,2);
    await expireRoom(two);
    const single=await tick();
    assert.equal(single.items.length,1);
    assert.deepEqual([...two.items,...single.items].map(x=>x.reference).sort(),failed.items.map(x=>x.reference).sort());
    await expireRoom(single);
    const another=await tick();
    assert.deepEqual(another.items.map(x=>x.reference),[jobs[3].r]);
    await expireRoom(another);
    assert.equal(await tick(),null,'no third read or single timeout loop');
    assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
    await db.exec('rollback to originals');
    await db.exec(warm.slice(warm.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),warm.indexOf('-- Only previously authorized exact tenant/room/epoch')));
    const discard=await tick(),previous=crypto.randomUUID(),locked=lease;
    assert.equal(await invoke('bind',locked,discard.batchId,previous),true);
    assert.equal(await invoke('discard',locked,discard.batchId,previous),true);
    const arm=(tenant=A,batch=discard.batchId)=>q('select platform_private.mobilerun_llm_request_room($1,$2) v',[tenant,batch]);
    const next=()=>q('select public.mobilerun_llm_hourly_next_work($1,false) v',[device]);
    const life=(action,l=lease)=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,l,device,action]);
    for(const role of ['anon','authenticated','service_role']){
     assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_request_room(uuid,uuid)','execute') v",[role]),false);
    }
    assert.equal(await arm(),false,'in use');
    await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_until=null,lease_id=null; update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_managed=false,cycle_started_at=null,cycle_tenant=null");
    assert.equal(await arm(),false,'disabled');
    await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at=clock_timestamp()+interval '41 minutes'");
    assert.equal(await arm(),false,'cooldown');
    await db.exec("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '8 minutes'");
    const policy=()=>q('select jsonb_build_array(revision,enabled,schedule_windows,last_slot_at,next_due_at) v from platform_private.mobilerun_llm_hourly_policy');
    const before=await policy();
    assert.equal(await arm(crypto.randomUUID()),false,'foreign tenant');
    assert.equal(await arm(A,crypto.randomUUID()),false,'unknown batch');
    assert.equal(await next(),null);
    assert.equal(await arm(),true);
    assert.equal(await arm(),false,'already requested');
    assert.equal((await next()).tenantId,A);
    await db.exec('savepoint armed');
    await db.exec("update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()");
    assert.equal(await next(),null,'revoked after reservation');
    await db.exec('rollback to armed');
    await db.exec("update platform_private.mobilerun_llm_hourly_policy set revision=gen_random_uuid()");
    assert.equal(await next(),null,'settings changed');
    await db.exec('rollback to armed');
    await db.exec("update platform_private.mobilerun_llm_room_requests set requested_at=clock_timestamp()-interval '6 minutes'");
    assert.equal(await next(),null,'expired');
    await db.exec('rollback to armed');
    await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
    assert.equal(await life('reserve',crypto.randomUUID()),false);
    assert.equal(await life('reserve'),true);
    assert.equal(await life('reserve'),false);
    assert.equal(await life('ready'),true);
    assert.deepEqual(await policy(),before,'does not move the scheduled slot');
    // Real reserve, lease rotation, provider timeout and successful smaller
    // reads in one managed boot. No resubmission of the timed-out task.
    await db.exec('savepoint owned');
    const wakes=[];
    const retry=createLlmScanRunner({phone,reader,ownerId,call:()=>assert.fail('no single scan'),roomCall:invoke,
     dispatchNotice:async()=>wakes.push(await q('select count(*)::int v from '+shop+'.notice_outbox'))});
    const seen=new Set();
    for(const size of [3,2,1]){
     read=crypto.randomUUID();posts=[];
     const start=await rotate();
     assert.equal(await retry.tick(start),'llm_navigation_submitted');
     const batch=await q("select id v from platform_private.mobilerun_llm_backend_scans where navigation_task_id=$1",[read]);
     const group=await invoke('scope',start.lease,batch);
     assert.equal(group.items.length,size);
     replies=size===3?null:group.items.map(({reference})=>{
      assert.equal(seen.has(reference),false);seen.add(reference);
      return {source:'visible_incoming_quote',bookingCode:code(reference),
       replyText:reference===ref?'預約成功':'已登記',intent:'confirmed'};
     });
     const finish=await rotate();
     assert.equal(await retry.tick(finish),size===3?null:'llm_scan_confirmed');
     assert.equal(posts.length,1);
     assert.equal(await q('select platform_private.mobilerun_llm_scan_pending($1,$2,$3) v',[A,finish.lease,device]),size!==1);
    }
    assert.deepEqual([...seen].sort(),jobs.slice(0,3).map(x=>x.r).sort());
    assert.deepEqual(wakes,[2,3]);
    assert.deepEqual((await db.query('select booking_id,recipient from '+shop+'.notice_outbox order by recipient')).rows,
     jobs.slice(0,3).map(x=>({booking_id:x.b,recipient:x.recipient})));
    await db.exec('rollback to owned');
    const scoped=await invoke('take',lease);
    assert.deepEqual(scoped.items.map(x=>x.reference).sort(),discard.items.map(x=>x.reference).sort());
    assert.equal(await invoke('discard',lease,scoped.batchId),true);
    assert.equal(await invoke('take',lease),null,'another room stays out of the requested cycle');
    assert.equal(await life('handoff'),false);
    assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
    await db.exec('rollback to originals');
    for(const mode of ['mixed','conflict','leader-cancelled','revoked','outbox-conflict','wrong-binding','duplicate','registered','overconfident','all']){
     read=crypto.randomUUID();posts=[];
     let completed=null;
     const dispatches=[];
     const runner=createLlmScanRunner({phone,reader,ownerId,call:()=>assert.fail('no single scan'),
      roomCall:async(...args)=>{
       if(args[0]==='finish'){
        completed=args;
        const a=args[4].find(x=>x.scanId===scope.items.find(y=>y.reference===ref).scanId);
        if(mode==='wrong-binding')a.task='direct-'+'f'.repeat(64);
        if(mode==='duplicate')args[4].push({...a});
       }
       return invoke(...args);
      },dispatchNotice:async()=>dispatches.push(await q('select count(*)::int v from '+shop+'.notice_outbox'))});
     const start=await rotate();
     assert.equal(await runner.tick(start),'llm_navigation_submitted',mode);
     assert.equal(posts.length,1);
     assert.ok(jobs.every(x=>!posts[0].includes(code(x.r))));
     const batch=await q("select id v from platform_private.mobilerun_llm_backend_scans where navigation_task_id=$1",[read]);
     const scope=await invoke('scope',start.lease,batch);
     assert.equal(scope.chat,room);
     assert.deepEqual(scope.items.map(x=>x.reference).sort(),jobs.slice(0,3).map(x=>x.r).sort());
     assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',[read]),true);
     assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',[read]),false);
     const finish=await rotate();
     assert.equal(await invoke('scope',start.lease,batch),null);
     assert.equal(await invoke('finish',finish.lease,batch,crypto.randomUUID(),[]),null);
     const quote=i=>({source:'visible_incoming_quote',bookingCode:code(jobs[i].r),replyText:'確認預約',intent:'confirmed'});
     replies=[quote(2),quote(3),quote(0)];
     let accepted=['wrong-binding','duplicate'].includes(mode)?[2]:[0,2];
     if(mode==='registered'){
      replies=[{...quote(2),replyText:'已登記',intent:'uncertain'},
       {...quote(1),replyText:'已登記候補',intent:'confirmed'},
       {...quote(0),replyText:'有幫您保留時段',intent:'uncertain'}];
     }
     if(mode==='overconfident'){
      replies=[{...quote(0),replyText:'這筆沒排到'},{...quote(1),replyText:'已登記，改到明天'},{...quote(2),replyText:'預約成功'}];
      accepted=[2];
     }
     if(mode==='all'){
      replies=[{...quote(2),replyText:'已登記'},quote(3),{...quote(0),replyText:'預約成功'},{...quote(1),replyText:'已登記'}];
      accepted=[0,1,2];
     }
     if(mode==='conflict'){replies.push({...quote(0),replyText:'尚未確定',intent:'not_confirmed'});accepted=[2];}
     if(mode==='revoked'){await db.exec('update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()');accepted=[];}
     if(mode==='leader-cancelled'){
      const leader=jobs.findIndex(x=>x.r===scope.items.find(s=>s.scanId===batch).reference);
      await db.query("update "+shop+".bookings set status='cancelled' where id=$1",[jobs[leader].b]);
      accepted=accepted.filter(i=>i!==leader);
     }
     if(mode==='outbox-conflict'){
      await db.exec("create function "+shop+".drop_fixture() returns trigger language plpgsql as $$begin if new.booking_id='"+jobs[0].b+"' then return null;end if;return new;end$$;create trigger drop_fixture before insert on "+shop+".notice_outbox for each row execute function "+shop+".drop_fixture();");
      accepted=[2];
     }
     assert.equal(await runner.tick(finish),accepted.length?'llm_scan_confirmed':null,mode);
     if(completed)assert.equal(await invoke(...completed),null,'replay');
     assert.deepEqual(dispatches,accepted.length?[accepted.length]:[],mode);
     assert.equal(posts.length,1);
     assert.deepEqual((await db.query('select booking_id,recipient from '+shop+'.notice_outbox order by recipient')).rows,
      accepted.map(i=>({booking_id:jobs[i].b,recipient:jobs[i].recipient})),mode);
     assert.deepEqual((await db.query("select id from "+shop+".bookings where status='confirmed' order by id")).rows.map(x=>x.id),
      accepted.map(i=>jobs[i].b).sort(),mode);
     if(mode==='overconfident')assert.equal(await q("select count(*)::int v from "+shop+".bookings where id in ($1,$2) and status='pending' and confirmed_at is null",
      [jobs[0].b,jobs[1].b]),2);
     assert.equal(await q("select count(*)::int v from platform_private.mobilerun_llm_backend_scans where status not in ('discarded','completed')"),0);
     if(mode==='mixed'){
      const remaining=await invoke('take',finish.lease);
      assert.deepEqual(remaining.items.map(x=>x.reference),[jobs[3].r],'other room gets an independent task');
      assert.equal(await invoke('take',finish.lease),null,'lost POST cannot be resubmitted');
     }
     await db.exec('rollback to originals');
    }
   }finally{await db.exec('rollback');}
  });
  await t.test('AC513-SCAN-TRANSACTION: native reply through both worker ticks to one canonical member notice',async()=>{
   // Use the real adapter and SQL on both sides of the model boundary. Only
   // HTTP and the fixture outbox trigger above stand in for external services.
   const {native,screen,nativeBatch}=require('../fixtures/mobilerun-native-quote.cjs');
   const {mobilerunPhone}=await import('../../supabase/functions/mobilerun-booking-relay/phone.mjs');
   const {createLlmSourceCapture}=await import('../../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
   const {createLlmScanRunner}=await import('../../supabase/functions/mobilerun-booking-relay/scan-worker.mjs');
   const {relayTextSha256}=await import('../../supabase/functions/mobilerun-booking-relay/display-reference.mjs');
   const {sources,row}=await nativeBatch(2,room,[ref,oldRef]);
   const original=sources[0].original,code=ref.replaceAll('-','').slice(0,10);
   const preview=Array.from('回覆預約通知用的訊息。預約通知用的原始訊息：'+original).slice(0,119).join('')+'…';
   const ownerId='fixture-owner',modelId='fixture-classifier',reply='已經幫您留好位置了';
   const automatic='此官方帳號正在自動回覆訊息',staff='由專人回覆訊息',identity='@100synthetic';
   const unrelated='取消預約 傳送失敗 確認預約 預約識別碼：'+code;
   let details=false,hasReply=false,result,posted=[],reads=0,subtitle=automatic,detailReads=0;
   let detailId=identity,changeDetail=false;
   function page(){
    const state=screen([],room);
    const title=native('header_title',room,[120,100,440,157]);
    if(details)detailReads++;
    const label=details?(changeDetail&&detailReads===2?'@different':detailId):subtitle;
    const status=native('header_oa_chat_status_bar',label,[120,160,400,210]);
    const control=details
     ?native('header_up_button_bg','',[0,100,120,200],[],{className:'android.widget.LinearLayout',contentDescription:'返回'})
     :native('header_button_layout','',[950,100,1060,200],[],{className:'android.widget.FrameLayout',contentDescription:'Menu 按鍵'});
    const header=native('header_root','',[0,0,1080,225],[title,status,control],{className:'android.view.ViewGroup'});
    const rows=[];
    if(hasReply){
     // Original has scrolled away. The complete quoted child must still
     // match its seal even if a change falls beyond the 120-char preview.
     const incoming=row(0,4,reply),[quote,body]=incoming.children;
     quote.className='android.widget.LinearLayout';
     quote.contentDescription=body.contentDescription=preview;
     rows.push(row(1,3,'這一筆取消'),incoming);
    }else rows.push(native('chat_ui_row_text_message','',[380,350,1060,645],[
     native('chat_ui_message_text',original,[400,352,1040,640])]));
    state.a11y_tree.children=details?[header]:[native('chat_ui_main_header','',[0,0,1080,225],[header]),
     native('chat_ui_message_list','',[0,300,1080,2200],rows,{isScrollable:true})];
    return state;
   }
   const phone=mobilerunPhone({key:'fixture-key',deviceId:device,fetchImpl:async(url,options)=>{
    if(url.endsWith('/tap')){details=!details;return Response.json({success:true});}
    if(url.endsWith('/ui-state'))return Response.json(page());
    if(url.endsWith('/tasks')){posted.push(JSON.parse(options.body));return Response.json({id:modelId});}
    if(url.endsWith('/tasks/'+modelId)){
     reads++;
     return Response.json({task:{id:modelId,deviceId:device,ownerId,source:'api',task:posted[0].task,
      status:'completed',terminal:true,succeeded:true,output:{results:[result]}}});
    }
    return Response.json({id:device,platform:'android',state:'ready',activeTaskId:null});
   }});
   const capture=createLlmSourceCapture({phone,call:(action,l,j,...args)=>worker(action,j,l,...args)});
   const tick={snapshot:{phase:'owned',enabled:true,queued:0,active:null},device:{state:'ready',busy:false}};
   const notices=()=>q(`select count(*)::int v from ${shop}.notice_outbox`);
   const statusOf=id=>q(`select status v from ${shop}.bookings where id=$1`,[id]);
   await db.exec('begin');
   try{
    assert.equal(await capture.prepareSource(lease,job,ref,await relayTextSha256(original)),true);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=$1,updated_at=clock_timestamp() where id=$2",[taskId,job]);
    // Main-screen status is presentation. Even if it already shows a public
    // ID, the independent detail screen must be checked before sealing.
    for(const [label,valid] of [[staff,true],[identity,true],['@different',true],[null,true],[unrelated,true],[automatic,false]]){
     await db.exec('savepoint before_subtitle');
     subtitle=label;detailReads=0;details=false;changeDetail=!valid;
     assert.equal(await capture.sealSource(lease,job,taskId),valid,'source with main subtitle '+label);
     assert.equal(detailReads,2,'the main subtitle never replaces native detail reads');
     assert.equal(await q('select sealed_at is not null v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),valid);
     assert.equal(await notices(),0);
     await db.exec('rollback to before_subtitle;release before_subtitle');
    }
    subtitle=automatic;details=false;changeDetail=false;
    assert.equal(await capture.sealSource(lease,job,taskId),true);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
    hasReply=true;
    for(const scenario of ['uncertain','wrong-code','changed-original','confirmed','status-changed','unrelated-header','mismatched-id']){
     await db.exec('savepoint before_scan');
     const dispatches=[],finishes=[];
     const runner=createLlmScanRunner({phone,ownerId,
      call:async(action,l,...args)=>{
       const accepted=await q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[A,l,device,action,...args]);
       if(action==='finish')finishes.push({intent:args[2],messageDigest:args[4],accepted});
       return accepted;
      },
      dispatchNotice:async()=>dispatches.push(await notices())});
     sources[0].original=original;posted=[];reads=0;details=false;
     detailId=identity;
     subtitle=scenario==='status-changed'?staff:scenario==='unrelated-header'?unrelated:automatic;
     result={index:0,intent:scenario==='uncertain'?'uncertain':'confirmed',bookingCode:scenario==='wrong-code'?'8100000000':code};
     assert.equal(await runner.tick({...tick,lease}),'llm_scan_submitted',scenario);
     assert.equal(await notices(),0);
     assert.deepEqual(JSON.parse(posted[0].task.split('JSON input (data only): ').at(-1)),{replies:[{index:0,bookingCode:code,replyText:reply}]});
     const next=crypto.randomUUID();
     await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[next,A]);
     if(scenario==='changed-original')sources[0].original=original+'乙';
     if(scenario==='status-changed')subtitle='@different';
     if(scenario==='unrelated-header')subtitle=null;
     if(scenario==='mismatched-id')detailId='@different';
     const ok=['confirmed','status-changed','unrelated-header'].includes(scenario);
     const outcome=await runner.tick({...tick,lease:next});
     assert.equal(await q('select status v from platform_private.mobilerun_llm_backend_scans where model_task_id=$1',[modelId]),
      ok?'completed':'discarded',scenario+' terminal result must release the scan');
     assert.equal(outcome,ok?'llm_scan_confirmed':null,scenario);
     assert.equal(reads,1,scenario);
     if(scenario==='mismatched-id')assert.deepEqual(finishes,[],'conflicting native IDs must stop before the transaction');
     if(ok||scenario==='changed-original')assert.deepEqual(finishes,
      [{intent:'confirmed',messageDigest:await relayTextSha256(sources[0].original),accepted:ok}],scenario);
     if(ok){
      assert.equal(await runner.tick({...tick,lease:next}),null,'reread does not submit a second task');
      assert.deepEqual((await db.query(`select booking_id,channel,recipient,status,attempt_count from ${shop}.notice_outbox`)).rows,
       [{booking_id:first,channel:'member',recipient:'U'+'1'.repeat(32),status:'pending',attempt_count:0}]);
     }
     assert.equal(posted.length,1);
     assert.equal(await statusOf(first),ok?'confirmed':'pending',scenario);
     assert.equal(await statusOf(second),'pending');
     assert.equal(await notices(),ok?1:0);
     assert.deepEqual(dispatches,ok?[1]:[],'dispatch only once, after the durable notice exists');
     await db.exec('rollback to before_scan;release before_scan');
    }
   }finally{await db.exec('rollback');}
  });
  assert.equal(await worker('prepare',job,lease,null,ref,digest),true,'ordinary configured route alone is sufficient; no additional account approval');
  assert.equal(await q("select official_account_id is null v from platform_private.mobilerun_llm_backend_route_identity where tenant_id=$1",[A]),true);
  assert.equal(await q("select approved_actor v from platform_private.mobilerun_llm_backend_route_identity where tenant_id=$1",[A]),root);
  assert.equal(await prepare(oldJob,oldRef),false,'an already sent job is never backfilled');
  assert.equal(await prepare(job,ref,'@other'),false);
  assert.equal(await prepare(job,ref,account,B),false);
  assert.equal(await prepare(job,oldRef),false);
  assert.equal(await prepare(job,ref,account,lease,'malformed'),false);
  assert.equal(await worker('prepare',job,B,null,ref,digest),null);
  assert.equal(await worker('prepare',job,lease,null,oldRef,digest),false);
  assert.equal(await worker('prepare',job,lease,null,ref,digest),false);
  assert.equal(await prepare(),false,'one capture per exact original');
  assert.equal(await seal(),false,'cannot seal a not-yet submitted task');
  await db.query(`update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=$1,updated_at=clock_timestamp() where id=$2`,[taskId,job]);
  assert.equal(await seal('@other'),false);
  assert.equal(await seal(account,'b'.repeat(64)),false);
  assert.equal(await seal(account,digest,'wrong-task'),false);
  assert.equal(await worker('scope',job,lease,'wrong-task'),null);
  assert.equal(await worker('scope',job,B,taskId),null);
  const current=await worker('scope',job,lease,taskId);
  assert.deepEqual([current.chat,current.officialAccountId,current.reference],[room,account,ref]);
  assert.ok(current.remainingMs>0&&current.remainingMs<=45000);
  assert.equal(await worker('seal',job,lease,taskId,ref,'b'.repeat(64)),false);
  assert.equal(await worker('seal',job,lease,taskId,ref,digest),false,'an exact original without native conversation continuity never qualifies');
  assert.equal(await worker('seal',job,lease,taskId,ref,digest,'invalid'),false);
  // Future-only terminal witness: actual active job, current lease, original digest;
  // missing optional times are accepted only there, contradictory times never.
  await db.exec('begin');
  try{
   const witness=(j=job,l=lease,t=taskId,r=ref,h=digest,c=null,f=null,d=device)=>q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,j,d,t,r,h,c,f]);
   assert.equal(await witness(oldJob),false,'never backfill an already sent task');
   assert.equal(await witness(job,B),false,'wrong lease');
   assert.equal(await witness(job,lease,'wrong-task'),false,'wrong bound task');
   assert.equal(await witness(job,lease,taskId,oldRef),false,'wrong booking reference');
   assert.equal(await witness(job,lease,taskId,ref,'b'.repeat(64)),false,'wrong pre-send digest');
   assert.equal(await witness(job,lease,taskId,ref,digest,null,null,B),false,'wrong device');
   assert.equal(await witness(job,lease,taskId,ref,digest,'2000-01-01T00:00:00Z'),false,'contradictory provider creation time');
   assert.equal(await witness(job,lease,taskId,ref,digest,null,'2099-01-01T00:00:00Z'),false,'contradictory future finish time');
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1',[job]);
   assert.equal(await witness(),false,'revoked route');
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=true where id=$1',[job]);
   assert.equal(await witness(),true,'optional times omitted; service records only actual live terminal observation');
   assert.equal(await witness(),false,'witness immutable');
   assert.equal(await q('select (terminal_observed_at is not null and terminal_task_id=$2 and sealed_at is null) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job,taskId]),true);
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
   assert.equal(await witness(),false,'sent job cannot acquire a new witness');
   const recover=(action,l=lease,d=device,j=null,t=null,r=null,h=null,c=null)=>q('select public.mobilerun_llm_recovery_worker($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,d,action,j,t,r,h,c]);
   const recovered=await recover('claim');assert.equal(recovered.terminalWitness,true);assert.ok(Date.parse(recovered.terminalObservedAt)<=Date.parse(recovered.jobSentAt));
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,null),false,'witness does not substitute for native conversation');
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
   for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'public.mobilerun_llm_terminal_witness(uuid,uuid,uuid,uuid,text,uuid,text,timestamptz,timestamptz)']),role==='service_role');
  }finally{await db.exec('rollback');}
  const visionSource=(id,l=lease,d=device,tenant=A)=>q('select public.mobilerun_llm_vision_source($1,$2,$3,$4) v',[tenant,l,d,id]);
  const witnessOriginal=()=>q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7) v',[A,lease,job,device,taskId,ref,digest]);
  const visionCase=async fn=>{
   await db.exec('savepoint vision_case');
   try{await fn();}finally{await db.exec('rollback to vision_case;release vision_case');}
  };
  await t.test('AC513-DIRECT-CYCLE: long managed cycles do not pay to reread the same booking and later cycles remain eligible',async()=>{
   await db.exec('begin');
   try{
    assert.equal(await witnessOriginal(),true);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
    await q("select public.mobilerun_llm_recovery_worker($1,$2,$3,'claim') v",[A,lease,device]);
    assert.equal(await q("select public.mobilerun_llm_recovery_worker($1,$2,$3,'seal',$4,$5,$6,$7,$8) v",[A,lease,device,job,taskId,ref,digest,conversation]),true);
    const scan=(action,id=null)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5) v',[A,lease,device,action,id]);
    const candidate=()=>q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]);
    await db.query("update platform_private.mobilerun_reply_runtime set cycle_managed=true,cycle_tenant=$1,phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp()-interval '10 minutes'",[A]);
    assert.equal(await scan('pending'),true);
    const {scanId}=await scan('claim');
    assert.equal(await scan('discard',scanId),true);
    await db.query("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '6 minutes' where id=$1",[scanId]);
    assert.equal(await scan('pending'),false,'still on the same boot');
    assert.equal(await scan('claim'),null);assert.equal(await candidate(),null);
    await db.exec("update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp()");
    assert.equal(await scan('pending'),true);assert.equal(await candidate(),A);
    assert.ok((await scan('claim')).scanId);
   }finally{await db.exec('rollback');}
  });
  await t.test('AC513-VISION-SOURCE: an active scan can only corroborate its own witnessed original under the current lease',async()=>{
   await db.exec('begin');
   try{
    for(const role of ['anon','authenticated','service_role'])
     assert.equal(await q("select has_function_privilege($1,'public.mobilerun_llm_vision_source(uuid,uuid,uuid,uuid)','execute') v",[role]),role==='service_role');
    assert.equal(await witnessOriginal(),true);
    await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
    const recovery=await q("select public.mobilerun_llm_recovery_worker($1,$2,$3,'claim') v",[A,lease,device]);
    assert.equal(recovery.terminalWitness,true);
    assert.equal(await q("select public.mobilerun_llm_recovery_worker($1,$2,$3,'seal',$4,$5,$6,$7,$8) v",[A,lease,device,job,taskId,ref,digest,conversation]),true);
    const scan=(l,action,id=null,t=null,rh=null)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,null,$7) v',[A,l,device,action,id,t,rh]);
    const {scanId}=await scan(lease,'claim');
    const expected=await visionSource(scanId);
    const times=(await db.query(`select r.prepared_at,r.terminal_observed_at,j.updated_at from platform_private.mobilerun_llm_backend_original_receipts r
     join platform_private.mobilerun_booking_relay_jobs j on j.id=r.job_id where j.id=$1`,[job])).rows[0];
    for(const [key,column] of [['jobCreatedAt','prepared_at'],['jobSentAt','updated_at'],['terminalObservedAt','terminal_observed_at']])
     assert.equal(Date.parse(expected[key]),times[column].getTime(),key);
    assert.deepEqual(expected,{jobId:job,taskId,chat:room,reference:ref,transportReference:'TEST-'+job.replaceAll('-','').slice(0,16).toUpperCase(),
     bookingDate:'2099-01-01',startTime:'00:00',jobCreatedAt:recovery.jobCreatedAt,jobSentAt:recovery.jobSentAt,
     terminalWitness:true,terminalObservedAt:recovery.terminalObservedAt});
    for(const role of ['anon','authenticated'])await visionCase(async()=>{
     await db.exec('set local role '+role);
     await assert.rejects(visionSource(scanId),e=>e.code==='42501');
    });
    await visionCase(async()=>{
     await db.exec('set local role service_role');
     assert.deepEqual(await visionSource(scanId),expected);
    });
    assert.equal(await visionSource(oldJob),null);
    assert.equal(await visionSource(null),null);
    assert.equal(await visionSource(scanId,B),null);
    assert.equal(await visionSource(scanId,lease,B),null);
    assert.equal(await visionSource(scanId,lease,device,B),null);
    for(const change of [
     "update platform_private.mobilerun_llm_backend_original_receipts set terminal_task_id=null,terminal_observed_at=null",
     "update platform_private.mobilerun_llm_backend_original_receipts set terminal_task_id='other-task'",
     "update platform_private.mobilerun_llm_backend_original_receipts set terminal_observed_at=prepared_at-interval '1 second'",
     "update platform_private.mobilerun_llm_backend_original_receipts set terminal_observed_at=clock_timestamp()+interval '1 second'",
     "update platform_private.mobilerun_llm_backend_scans set expires_at=clock_timestamp()",
     "update platform_private.mobilerun_llm_backend_scans set claim_lease=gen_random_uuid()",
     "update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()",
     "update platform_private.tenants set status='inactive'",
     "update platform_private.tenants set expires_at=clock_timestamp()",
     "update platform_private.mobilerun_booking_relay_jobs set authorized=false",
     "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()",
     "update platform_private.mobilerun_booking_relay_jobs set status='queued' where provider_task_id='old-task'",
     `update ${shop}.bookings set updated_at=clock_timestamp()`,
     `update ${shop}.bookings set status='cancelled'`,
     `insert into platform_private.mobilerun_dispatch_events values('${B}','${second}','created','${ref.slice(0,-1)}f')`
    ])await visionCase(async()=>{await db.exec(change);assert.equal(await visionSource(scanId),null,change);});
    const nav='vision-nav',model='vision-model',next=crypto.randomUUID();
    assert.equal(await scan(lease,'bind_navigation',scanId,nav),true);
    await db.query('update platform_private.mobilerun_booking_relay_lanes set lease_id=$1',[next]);
    assert.equal(await visionSource(scanId),null,'previous lease');
    assert.deepEqual(await visionSource(scanId,next),expected,'bound navigation can resume');
    assert.equal((await scan(next,'complete_navigation',scanId,nav)).status,'claimed');
    assert.deepEqual(await visionSource(scanId,next),expected);
    assert.equal(await scan(next,'bind',scanId,model,'c'.repeat(64)),true);
    assert.deepEqual(await visionSource(scanId,next),expected,'running model is never the original submission');
    for(const change of [
     "update platform_private.mobilerun_llm_backend_scans set model_task_id=null,reply_fingerprint=null",
     "update platform_private.mobilerun_llm_backend_original_receipts set terminal_task_id='wrong-task'",
     "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()",
     "update platform_private.mobilerun_booking_relay_lanes set enabled=false",
     "update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()"
    ])await visionCase(async()=>{await db.exec(change);assert.equal(await visionSource(scanId,next),null,change);});
    await visionCase(async()=>{
     const fresh=crypto.randomUUID();
     await db.query('update platform_private.mobilerun_booking_relay_lanes set lease_id=$1',[fresh]);
     assert.equal(await visionSource(scanId,next),null);
     assert.deepEqual(await visionSource(scanId,fresh),expected,'bound model may resume on a fresh current lease');
    });
    assert.equal(await scan(next,'discard',scanId,model),true);
    assert.equal(await visionSource(scanId,next),null);
    assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox`),0);
    assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   }finally{await db.exec('rollback');}
  });
  // AC513-RECOVERY-NAVIGATION: the only new action is opening the configured
  // chat within this managed phone cycle. It is never a send or seal receipt.
  await db.exec('begin');
  try{
   const nav='recovery-navigation',cycle=crypto.randomUUID(),next=crypto.randomUUID(),last=crypto.randomUUID();
   const recover=(action,l=lease,j=null,t=null,tenant=A,d=device)=>q('select public.mobilerun_llm_recovery_worker($1,$2,$3,$4,$5,$6) v',[tenant,l,d,action,j,t]);
   const finish=(l,t=taskId,h=digest,c=conversation)=>q("select public.mobilerun_llm_recovery_worker($1,$2,$3,'seal',$4,$5,$6,$7,$8) v",[A,l,device,job,t,ref,h,c]);
   const rotate=l=>db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[l,A]);
   const attempt=()=>q('select jsonb_build_array(recovery_attempts,recovery_attempted_at) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]);
   const branch=async fn=>{await db.exec('savepoint nav_case');try{await fn();}finally{await db.exec('rollback to nav_case;release nav_case');}};
   const sent=()=>db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
   await db.query("update platform_private.mobilerun_reply_runtime set phone_cycle=$1,cycle_tenant=$2,cycle_started_at=clock_timestamp(),cycle_managed=true where singleton",[cycle,A]);
   await branch(async()=>{
    await sent();
    assert.equal((await recover('claim')).canNavigate,false,'without a live terminal witness recovery cannot navigate');
    assert.notEqual(await recover('reserve_navigation',lease,job),true);
    assert.notEqual(await recover('bind_navigation',lease,job,nav),true);
   });
   assert.equal(await q('select public.mobilerun_llm_terminal_witness($1,$2,$3,$4,$5,$6,$7) v',[A,lease,job,device,taskId,ref,digest]),true);
   await sent();
   await branch(async()=>{
    await db.exec('update platform_private.mobilerun_reply_runtime set cycle_managed=false');
    assert.equal((await recover('claim')).canNavigate,false,'do not navigate on an externally started phone');
    assert.notEqual(await recover('reserve_navigation',lease,job),true);
    assert.notEqual(await recover('bind_navigation',lease,job,nav),true);
   });
   await branch(async()=>{
    await db.query("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=2,recovery_attempted_at=clock_timestamp()-interval '10 minutes' where job_id=$1",[job]);
    assert.equal(await recover('claim'),null,'a past exhausted attempt cannot restart');
    assert.notEqual(await recover('reserve_navigation',lease,job),true);
    assert.notEqual(await recover('bind_navigation',lease,job,nav),true);
   });
   await t.test('AC513-DIRECT-RECHECK: only a nominated witnessed receipt may use the new reader on a scheduled lease after the legacy opt-in was consumed',async()=>{
    await branch(async()=>{
     const arm=(tenant=A,delta='0 seconds')=>q('select platform_private.mobilerun_llm_arm_direct_recheck($1,job_id,prepared_at+$2::interval) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$3',[tenant,delta,job]);
     for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_arm_direct_recheck(uuid,uuid,timestamptz)','execute') v",[role]),false);
     await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at=clock_timestamp()+interval '1 hour'");
     await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
     await db.query(`insert into platform_private.mobilerun_llm_backend_original_receipts
      (job_id,route_identity_id,reference,prepared_fingerprint,prepared_at,expires_at,recovery_attempts,recovery_attempted_at,terminal_observed_at,terminal_task_id,navigation_recheck_armed_at,navigation_recheck_claimed_at)
      select $1,route_identity_id,$2,prepared_fingerprint,prepared_at,expires_at,2,now(),now(),'old-task',now(),now()
      from platform_private.mobilerun_llm_backend_original_receipts where job_id=$3`,[oldJob,oldRef,job]);
     const historical=()=>q("select to_jsonb(r) v from platform_private.mobilerun_llm_backend_original_receipts r where job_id=$1",[oldJob]);
     const untouched=await historical();
     assert.equal(await arm(),false,'an ordinary source must not consume the handoff');
     await db.query("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=2,recovery_attempted_at=clock_timestamp() where job_id=$1",[job]);
     const before=await attempt();
     assert.equal(await q('select platform_private.mobilerun_llm_arm_navigation_recheck(job_id,prepared_at) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),false,'keep the original limit');
     assert.equal(await arm(B),false);assert.equal(await arm(A,'1 microsecond'),false);
     for(const change of [
      'update platform_private.mobilerun_llm_hourly_policy set enabled=false',
      "update platform_private.mobilerun_booking_relay_lanes set phase='owned'",
      "update platform_private.mobilerun_llm_backend_original_receipts set terminal_observed_at=null,terminal_task_id=null where navigation_recheck_armed_at is null",
      "update platform_private.mobilerun_llm_backend_original_receipts set navigation_recheck_claimed_at=null",
      'update platform_private.mobilerun_booking_relay_jobs set authorized=false',
      `update ${shop}.bookings set status='cancelled'`
     ])await branch(async()=>{await db.exec(change);assert.equal(await arm(),false,change);});
     assert.equal(await q('select next_due_at>clock_timestamp() v from platform_private.mobilerun_llm_hourly_policy where singleton'),true,'no action just from deployment or failed requests');
     assert.equal(await arm(),true);assert.equal(await arm(),false);
     const nextWork=()=>q('select public.mobilerun_llm_hourly_next_work($1,false) v',[device]);
     assert.equal(await q('select (enabled and next_due_at<=clock_timestamp()) v from platform_private.mobilerun_llm_hourly_policy where singleton'),true,'explicit request advances the next worker tick');
     assert.equal((await nextWork()).tenantId,A);
     const warm=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql'),'utf8');
     await db.exec(warm.slice(warm.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),warm.indexOf('-- Only previously authorized exact tenant/room/epoch')));
     await rotate(lease);
     const scheduled=action=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,lease,device,action]);
     assert.equal(await scheduled('reserve'),true);assert.equal(await scheduled('ready'),true);
     const once=await recover('claim');
     assert.equal(once.jobId,job);assert.equal(once.terminalWitness,true);
     assert.equal(await finish(lease),true);assert.deepEqual(await attempt(),before);
     await rotate(last);assert.equal(await recover('claim',last),null);
     const scan=await q("select public.mobilerun_llm_scan_worker($1,$2,$3,'claim') v",[A,last,device]);
     assert.equal(scan.reference,ref);
     assert.deepEqual(await historical(),untouched);
     assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
     assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox`),0);
    });
   });
   // Only an explicit, exact private opt-in can recheck one exhausted
   // witnessed job. Use the scheduled lifecycle, not an arbitrary warm lease.
   await branch(async()=>{
    const arm=(id=job,delta='0 seconds')=>q('select platform_private.mobilerun_llm_arm_navigation_recheck($1,prepared_at+$2::interval) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$3',[id,delta,job]);
    for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_arm_navigation_recheck(uuid,timestamptz)','execute') v",[role]),false);
    await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true,next_due_at=clock_timestamp()");
    assert.equal(await arm(),false,'ordinary work is not eligible');
    await db.query("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=2,recovery_attempted_at=clock_timestamp() where job_id=$1",[job]);
    const before=await attempt();
    assert.equal(await recover('pending'),false);
    assert.equal(await arm(oldJob),false);
    assert.equal(await arm(job,'1 microsecond'),false,'exact prepared-at required');
    for(const change of [
     'update platform_private.mobilerun_llm_hourly_policy set enabled=false',
     'update platform_private.mobilerun_llm_backend_original_receipts set terminal_observed_at=null,terminal_task_id=null',
     "update platform_private.mobilerun_booking_relay_jobs set updated_at=updated_at+interval '6 minutes'",
     'update platform_private.mobilerun_booking_relay_jobs set authorized=false',
     `update ${shop}.bookings set status='cancelled'`
    ])await branch(async()=>{await db.exec(change);assert.equal(await arm(),false,change);});
    assert.equal(await arm(),true);
    assert.equal(await arm(),false);
    assert.equal(await recover('claim'),null,'an unscheduled lease cannot consume the opt-in');
    await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
    const nextWork=()=>q('select public.mobilerun_llm_hourly_next_work($1,false) v',[device]);
    await branch(async()=>{
     await db.exec("update platform_private.mobilerun_llm_backend_original_receipts set navigation_recheck_armed_at=clock_timestamp()-interval '2 hours'");
     assert.equal(await nextWork(),null,'expired opt-in cannot boot');
    });
    assert.equal((await nextWork()).tenantId,A);
    await rotate(lease);
    const scheduled=action=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,lease,device,action]);
    // Exercise the actual starting transition and ownership trigger.
    const warm=readFileSync(resolve(__dirname,'../../supabase/migrations/20261224120100_mobilerun_reply_warm_cycle.sql'),'utf8');
    await db.exec(warm.slice(warm.indexOf('create function platform_private.mobilerun_reply_cycle_start()'),warm.indexOf('-- Only previously authorized exact tenant/room/epoch')));
    assert.equal(await scheduled('reserve'),true);
    assert.equal(await q("select (cycle_managed and cycle_tenant=$1 and phone_cycle<>$2) v from platform_private.mobilerun_reply_runtime where singleton",[A,cycle]),true);
    assert.equal(await scheduled('ready'),true);
    assert.equal(await recover('pending'),true);
    await branch(async()=>{await db.exec('update platform_private.mobilerun_reply_runtime set cycle_managed=false');assert.equal(await recover('claim'),null);});
    await branch(async()=>{
     await db.exec("update platform_private.mobilerun_llm_hourly_policy set cycle_until=clock_timestamp()+interval '10 seconds'");
     assert.equal(await recover('claim'),null,'a short remaining cycle cannot consume the opt-in');
     assert.equal(await q('select navigation_recheck_claimed_at is null v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),true);
    });
    const once=await recover('claim');
    await branch(async()=>{
     await db.exec("update platform_private.mobilerun_llm_hourly_policy set cycle_until=clock_timestamp()+interval '8 seconds'");
     assert.ok((await recover('scope',lease,job)).remainingMs<=8000);
    });
    assert.equal(once.canNavigate,true);assert.equal(once.terminalWitness,true);assert.equal(once.clockRecheck,false);
    assert.equal(await recover('reserve_navigation',lease,job),true);
    assert.equal(await recover('bind_navigation',lease,job,nav),true);
    await rotate(next);
    await branch(async()=>{await db.exec('update platform_private.mobilerun_llm_hourly_policy set enabled=false');assert.equal(await recover('claim',next),null);});
    assert.equal((await recover('claim',next)).navTaskId,nav);
    assert.equal(await recover('complete_navigation',next,job,nav),true);
    assert.equal(await recover('pending',next),false);
    await branch(async()=>{await rotate(last);assert.equal(await recover('claim',last),null);});
    assert.equal(await finish(next),true);
    assert.equal(await arm(),false);
    assert.deepEqual(await attempt(),before);
    assert.equal(await q('select (navigation_recheck_claimed_at is not null and terminal_task_id=$1 and provider_task_id=$1) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$2',[taskId,job]),true);
    assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox`),0);
    await rotate(last);
    const scan=(action,id=null,t=null,intent=null,rh=null,mh=null,c=null)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[A,last,device,action,id,t,intent,rh,mh,c]);
    const {scanId,reference}=await scan('claim');
    assert.equal(reference,ref);
    const model='fresh-semantic-task',replyHash='c'.repeat(64);
    const confirm=t=>scan('finish',scanId,t,'confirmed',replyHash,digest,conversation);
    assert.equal(await scan('bind',scanId,model,null,replyHash),true);
    assert.equal(await confirm(nav),false,'a navigation result cannot confirm a booking');
    assert.equal(await confirm(model),true);
    assert.equal(await confirm(model),false,'a repeated model result cannot send twice');
    assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'confirmed');
    assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[second]),'pending');
    assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[first]),1);
   });
   assert.notEqual(await recover('bind_navigation',lease,job,nav),true,'must claim first');
   const fresh=await recover('claim'),originalAttempt=await attempt();
   assert.equal(fresh.canNavigate,true);assert.equal(fresh.navTaskId,null);
   assert.equal((await recover('scope',lease,job)).canNavigate,true);
   await branch(async()=>{
    await db.exec('update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid()');
    assert.notEqual(await recover('reserve_navigation',lease,job),true,'must reserve within the originally claimed cycle');
   });
   assert.notEqual(await recover('bind_navigation',lease,job,nav),true,'reserve before POST is required');
   assert.equal(await recover('reserve_navigation',lease,job),true);
   assert.notEqual(await recover('reserve_navigation',lease,job),true,'only one POST can be reserved');
   assert.equal((await recover('scope',lease,job)).canNavigate,true);
   assert.notEqual(await finish(lease),true,'unbound reservations cannot supply a seal');
   await branch(async()=>{
    await rotate(next);
    await db.exec("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempted_at=clock_timestamp()-interval '6 minutes'");
    assert.equal((await recover('claim',next)).canNavigate,false,'lost POST response never triggers a second navigation');
    assert.notEqual(await recover('reserve_navigation',next,job),true);
    assert.notEqual(await recover('bind_navigation',next,job,nav),true);
   });
   await db.exec("insert into platform_private.mobilerun_reply_scans values('legacy-task','done')");
   await db.query(`insert into platform_private.mobilerun_llm_backend_scans(tenant_id,job_id,route_identity_id,reference,device_id,claim_lease,expires_at,status,navigation_task_id,model_task_id,reply_fingerprint)
     select $1,job_id,route_identity_id,reference,$2,$3,clock_timestamp()+interval '1 minute','discarded','scan-nav','scan-model',prepared_fingerprint
     from platform_private.mobilerun_llm_backend_original_receipts where job_id=$4`,[A,device,lease,job]);
   for(const t of [null,'bad id',taskId,'old-task','legacy-task','scan-nav','scan-model'])
    assert.notEqual(await recover('bind_navigation',lease,job,t),true,'a malformed or already used task never binds');
   assert.notEqual(await recover('bind_navigation',lease,job,nav,B),true);
   assert.notEqual(await recover('bind_navigation',lease,job,nav,A,B),true);
   assert.equal(await recover('bind_navigation',lease,job,nav),true);
   assert.notEqual(await recover('bind_navigation',lease,job,'different'),true);
   assert.equal(await recover('pending'),true,'a warm tick can continue without a fresh boot');
   assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]),null);
   assert.equal(await recover('claim'),null,'binding lease cannot reclaim');
   assert.notEqual(await recover('complete_navigation',lease,job,nav),true);
   assert.notEqual(await finish(lease),true,'even exact original proof cannot seal during navigation');
   await rotate(next);
   for(const change of [
    'update platform_private.mobilerun_reply_runtime set cycle_managed=false',
    'update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid()',
    'update platform_private.mobilerun_reply_runtime set cycle_tenant=gen_random_uuid()',
    'update platform_private.mobilerun_booking_relay_lanes set enabled=false',
    "update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()",
    "update platform_private.mobilerun_booking_relay_jobs set authorized=false",
    "update platform_private.mobilerun_booking_relay_jobs set provider_task_id='different' where provider_task_id='synthetic-task'",
    "update platform_private.mobilerun_booking_relay_jobs set status='queued' where provider_task_id='old-task'",
    "update platform_private.mobilerun_llm_backend_scans set status='running'",
    "update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempted_at=clock_timestamp()-interval '3 minutes',navigation_bound_at=clock_timestamp()-interval '2 minutes'",
    `update ${shop}.bookings set updated_at=clock_timestamp()`,
    `update ${shop}.bookings set status='cancelled'`
   ])await branch(async()=>{
    await db.exec(change);
    assert.notEqual(await recover('pending',next),true,change);
    assert.equal(await recover('claim',next),null,change);
    assert.notEqual(await recover('complete_navigation',next,job,nav),true,change);
   });
   assert.equal(await recover('scope',lease,job),null);
   assert.equal(await recover('claim',next,null,null,B),null);
   assert.equal(await recover('claim',next,null,null,A,B),null);
   assert.notEqual(await recover('complete_navigation',next,job,nav),true,'fresh lease must take over first');
   const continued=await recover('claim',next);
   assert.deepEqual([continued.jobId,continued.taskId,continued.navTaskId,continued.canNavigate],[job,taskId,nav,true]);
   assert.equal(await recover('claim',next),null);
   assert.notEqual(await finish(next),true);
   await rotate(last);
   assert.equal((await recover('claim',last)).navTaskId,nav,'running task can be inspected again without submitting it');
   assert.deepEqual(await attempt(),originalAttempt,'neither the count nor the cooldown moves');
   assert.notEqual(await recover('complete_navigation',next,job,nav),true,'previous lease is stale');
   assert.notEqual(await recover('complete_navigation',last,job,'wrong'),true);
   await branch(async()=>{
    assert.equal(await recover('discard_navigation',last,job,nav),true);
    assert.notEqual(await recover('discard_navigation',last,job,nav),true);
    assert.notEqual(await recover('complete_navigation',last,job,nav),true);
    assert.equal(await recover('scope',last,job),null);
    assert.notEqual(await finish(last),true);
    await rotate(lease);assert.equal(await recover('claim'),null);
    await db.exec("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempted_at=clock_timestamp()-interval '6 minutes',navigation_bound_at=clock_timestamp()-interval '6 minutes'");
    const retry=await recover('claim');
    assert.equal(retry.canNavigate,false);assert.equal(retry.navTaskId,null);
    assert.notEqual(await recover('bind_navigation',lease,job,'new-task'),true,'ordinary recovery cannot issue a second navigation');
   });
   assert.equal(await recover('complete_navigation',last,job,nav),true);
   assert.notEqual(await recover('complete_navigation',last,job,nav),true);
   assert.equal((await recover('scope',last,job)).navTaskId,nav);
   assert.equal(await recover('pending',last),false);
   await branch(async()=>{await rotate(next);assert.equal(await recover('claim',next),null);assert.notEqual(await finish(next),true);});
   await branch(async()=>{await db.exec('update platform_private.mobilerun_reply_runtime set cycle_managed=false');assert.equal(await recover('scope',last,job),null);assert.notEqual(await finish(last),true);});
   assert.notEqual(await finish(last,nav),true,'navigation ID is not proof');
   assert.notEqual(await finish(last,taskId,'b'.repeat(64)),true);
   assert.notEqual(await finish(last,taskId,digest,null),true);
   assert.equal(await finish(last),true);
   assert.equal(await verify(),true);
   assert.equal(await recover('scope',last,job),null);
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
  }finally{await db.exec('rollback');}
  // A new pre-send prepared receipt may safely recover with independent proof on a fresh idle lease.
  // Keep the isolated rollback independent of the normal running-job seal path.
  await db.exec('begin');
  try{
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[job]);
   const recover=(action,l=lease,d=device,j=null,t=null,r=null,h=null,c=null)=>q('select public.mobilerun_llm_recovery_worker($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,d,action,j,t,r,h,c]);
   assert.equal(await q('select platform_private.mobilerun_llm_recovery_candidate($1,$2) v',[device,A]),job);
   assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]),A,'prepared original can enter ordinary authorized scheduled cycle');
   assert.equal(await recover('pending'),true);
   assert.equal(await recover('claim',B),null);
   assert.equal(await recover('claim',lease,B),null);
   assert.equal(await recover('scope',lease,device,oldJob),null,'old sent job without prepared receipt never qualifies');
   const recovered=await recover('claim');assert.equal(recovered.jobId,job);assert.equal(recovered.taskId,taskId);assert.equal(recovered.terminalWitness,false,'old prepared receipt cannot be backfilled with live witness');assert.equal(recovered.terminalObservedAt,null);
   assert.equal(await recover('claim'),null,'cooldown prevents a second claim');
   assert.equal(await recover('seal',lease,device,job,'wrong-task',ref,digest,conversation),false);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,'b'.repeat(64),conversation),false);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,null),false);
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1',[job]);
   assert.equal(await recover('scope',lease,device,job),null,'revoked route loses live scope');
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=true where id=$1',[job]);
   await db.query(`update ${shop}.bookings set status='cancelled' where id=$1`,[first]);
   assert.equal(await recover('scope',lease,device,job),null,'cancelled booking never recovers');
   await db.query(`update ${shop}.bookings set status='pending' where id=$1`,[first]);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,conversation),true);
   assert.equal(await verify(),true);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,conversation),null,'sealed receipt cannot replay');
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending','recovery only seals source, never confirms');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
   for(const role of ['anon','authenticated'])assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'public.mobilerun_llm_recovery_worker(uuid,uuid,uuid,text,uuid,text,uuid,text,text)']),false);
  }finally{await db.exec('rollback');}
  // No further recovery attempt: diagnostic reads only the current exhausted
  // original task metadata, with its own once-only marker and fresh scope.
  await db.exec('begin');
  try{
   const diagnose=(action,d=device,j=null,c=null)=>q('select public.mobilerun_llm_diagnostic_worker($1,$2,$3,$4) v',[d,action,j,c]);
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=2,recovery_attempted_at=clock_timestamp() where job_id=$1",[job]);
   assert.equal(await diagnose('claim'),null,'hourly disabled');
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true where singleton");
   assert.equal(await diagnose('claim',B),null,'wrong device');
   assert.equal(await diagnose('claim',device,oldJob),null,'no caller selected task');
   assert.equal(await q('select platform_private.mobilerun_llm_recovery_candidate($1,$2) v',[device,A]),null,'recovery limit unchanged');
   assert.equal(await q('select platform_private.mobilerun_llm_diagnostic_candidate($1) v',[device]),job);
   assert.equal(await q('select platform_private.mobilerun_llm_diagnostic_dispatch_once($1) v',[device]),true,'one idle wake even if Edge gate is disabled');
   assert.equal(await q('select platform_private.mobilerun_llm_diagnostic_dispatch_once($1) v',[device]),false,'no repeated wake if disabled/failed before claim');
   const claimed=await diagnose('claim');assert.ok(claimed.claimId);
   assert.equal(claimed.jobId,job);assert.equal(claimed.taskId,taskId);assert.ok(Date.parse(claimed.jobCreatedAt)<=Date.parse(claimed.jobSentAt));
   assert.deepEqual(Object.keys(claimed).sort(),['claimId','jobCreatedAt','jobId','jobSentAt','taskId']);
   assert.deepEqual(await diagnose('scope',device,job,claimed.claimId),claimed);
   assert.equal(await diagnose('scope',device,oldJob,claimed.claimId),null);
   assert.equal(await diagnose('scope',device,job,B),null);
   assert.equal(await diagnose('claim'),null,'one diagnostic only');
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1',[job]);
   assert.equal(await diagnose('scope',device,job,claimed.claimId),null,'revoked authority fails closed');
   assert.equal(await q('select recovery_attempts v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),2);
   assert.equal(await q('select (sealed_at is null and terminal_observed_at is null) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),true);
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
   for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'public.mobilerun_llm_diagnostic_worker(uuid,text,uuid,uuid)']),role==='service_role');
  }finally{await db.exec('rollback');}
  // Rollout handoff is one HTTP wake only: an old Edge can acknowledge
  // SQL's one-time dispatch before the new handler has claimed any task.
  await db.exec('begin');
  try{
   const diagnose=(action,d=device,j=null,c=null)=>q('select public.mobilerun_llm_diagnostic_worker($1,$2,$3,$4) v',[d,action,j,c]);
   const window=(await db.query("select clock_timestamp()-interval '15 seconds' a,clock_timestamp()-interval '5 seconds' b")).rows[0];
   const {a,b}=window;
   const handoff=(d=device,start=a,end=b)=>q('select platform_private.mobilerun_llm_diagnostic_activation_handoff_once($1,$2,$3) v',[d,start,end]);
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1",[job]);
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=2,recovery_attempted_at=clock_timestamp()-interval '30 seconds' where job_id=$1",[job]);
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true where singleton");
   assert.equal(await handoff(),false,'no previous dispatch cannot handoff');
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set diagnostic_dispatched_at=$2::timestamptz+interval '1 second' where job_id=$1",[job,b]);
   assert.equal(await handoff(),false,'a dispatch after activation cannot handoff');
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set diagnostic_dispatched_at=$2::timestamptz-interval '1 second' where job_id=$1",[job,a]);
   assert.equal(await handoff(),false,'unrelated older dispatch cannot handoff');
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set diagnostic_dispatched_at=$2::timestamptz+interval '1 second' where job_id=$1",[job,a]);
   const original=await q('select diagnostic_dispatched_at v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]);
   assert.equal(await handoff(B),false,'wrong device never handoff');
   assert.equal(await handoff(device,new Date(a.getTime()-120000),b),false,'arbitrary wide activation window rejected');
   assert.equal(await handoff(device,a,new Date(Date.now()+60000)),false,'future activation rejected');
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=false where singleton");
   assert.equal(await handoff(),false,'disabled policy never handoff');
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true where singleton");
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1',[job]);
   assert.equal(await handoff(),false,'revoked route never handoff');
   await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=true where id=$1',[job]);
   assert.equal(await handoff(),true,'only the missed pre-activation wake may handoff once');
   assert.equal(await handoff(),false,'cannot handoff twice');
   assert.deepEqual(await q('select diagnostic_dispatched_at v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),original,'original wake marker is immutable');
   assert.equal(await q('select recovery_attempts v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),2);
   assert.equal(await q('select (diagnostic_claim_id is null and sealed_at is null and terminal_observed_at is null) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job]),true,'handoff does not claim or fabricate observed proof');
   const claim=await diagnose('claim');assert.equal(claim.jobId,job);assert.equal(await diagnose('claim'),null,'the distinct wake still allows at most one diagnostic claim');
   assert.equal(await handoff(),false,'claimed tasks never handoff');
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
   for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'platform_private.mobilerun_llm_diagnostic_activation_handoff_once(uuid,timestamptz,timestamptz)']),false);
   // The one post-rollout compatibility check is opt-in, tied to the
   // diagnostic receipt, and takes only a normal, live, idle worker lease.
   const arm=(id=claim.claimId)=>q('select platform_private.mobilerun_llm_arm_clock_recheck($1) v',[id]);
   const recover=(action,l=lease,d=device,j=null,t=null,r=null,h=null,c=null)=>q('select public.mobilerun_llm_recovery_worker($1,$2,$3,$4,$5,$6,$7,$8,$9) v',[A,l,d,action,j,t,r,h,c]);
   assert.equal(await recover('pending'),false,'deploy cannot silently opt into recheck');
   for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_arm_clock_recheck(uuid)','execute') v",[role]),false);
   assert.equal(await arm(B),false,'unrelated diagnostic');
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=false where singleton");
   assert.equal(await arm(),false,'disabled');
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true where singleton");
   await db.query("update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1",[job]);
   assert.equal(await arm(),false,'revoked');
   await db.query("update platform_private.mobilerun_booking_relay_jobs set authorized=true where id=$1",[job]);
   assert.equal(await arm(),true);
   assert.equal(await arm(),false,'one arm only');
   assert.equal(await recover('pending'),true);
   assert.equal(await recover('claim',lease,B),null);
   assert.equal(await recover('claim',B),null);
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=false where singleton");
   assert.equal(await recover('pending'),false);
   await db.exec("update platform_private.mobilerun_llm_hourly_policy set enabled=true where singleton");
   await db.exec('savepoint check_expired');
   await db.query("update platform_private.mobilerun_llm_backend_original_receipts set clock_recheck_armed_at=clock_timestamp()-interval '3 hours' where job_id=$1",[job]);
   assert.equal(await recover('pending'),false,'expired recheck');
   await db.exec('rollback to savepoint check_expired');
   const clock=await recover('claim');
   assert.equal(clock.jobId,job);assert.equal(clock.clockRecheck,true);
   assert.equal(clock.terminalWitness,false);assert.equal(clock.terminalObservedAt,null);
   assert.equal(await recover('pending'),false);assert.equal(await recover('claim'),null);
   assert.equal((await recover('scope',lease,device,job)).clockRecheck,true);
   assert.equal(await recover('scope',B,device,job),null);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,'b'.repeat(64),conversation),false);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,null),false);
   await db.query(`update ${shop}.bookings set status='cancelled' where id=$1`,[first]);
   assert.equal(await recover('scope',lease,device,job),null);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,conversation),null);
   await db.query(`update ${shop}.bookings set status='pending' where id=$1`,[first]);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,conversation),true);
   assert.equal(await recover('seal',lease,device,job,taskId,ref,digest,conversation),null);
   assert.equal(await arm(),false);
   assert.equal(await q('select (recovery_attempts=2 and diagnostic_claim_id=$2 and terminal_observed_at is null and clock_recheck_claimed_at is not null) v from platform_private.mobilerun_llm_backend_original_receipts where job_id=$1',[job,claim.claimId]),true);
   assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending');
   assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1`,[first]),0);
  }finally{await db.exec('rollback');}
  assert.equal(await worker('seal',job,lease,taskId,ref,digest,conversation),true);
  assert.equal(await seal(),false,'same receipt cannot be sealed again');
  assert.equal(await worker('scope',job,lease,taskId),null);
  assert.equal(await worker('confirm',job,lease,taskId,ref,digest),null);
  for(const role of ['anon','authenticated','service_role'])assert.equal(await q("select has_function_privilege($1,'public.mobilerun_llm_source_worker(uuid,uuid,uuid,uuid,text,text,uuid,text,text)','execute') v",[role]),role==='service_role');
  assert.equal(await verify(),false,'provider delivery must have been recorded');
  await db.query(`update platform_private.mobilerun_booking_relay_jobs set status='sent',updated_at=clock_timestamp() where id=$1`,[job]);
  assert.equal(await verify(),true);
  assert.equal(await verify(job,ref,account,digest,null),false,'missing continuity cannot qualify');
  assert.equal(await verify(job,ref,account,digest,'f'.repeat(64)),false,'different continuity cannot qualify');
  // Collision even in another tenant must not select either reference.
  await db.query("insert into platform_private.mobilerun_dispatch_events values($1,$2,'created',$3)",[B,second,ref.slice(0,-1)+'f']);
  assert.equal(await verify(),false);
  await db.query('delete from platform_private.mobilerun_dispatch_events where tenant_id=$1',[B]);
  await db.query(`update ${shop}.bookings set reminder_enabled=true where id=$1`,[first]);
  assert.equal(await verify(),true,'existing reminder configuration does not block backend confirmation');
  assert.equal(await verify(oldJob,oldRef),false);
  assert.equal(await verify(job,ref,account,'b'.repeat(64)),false);
  assert.equal(await verify(job,ref,'@other'),false);
  const hourly=(action,enabled=null,rev=null,actor=root)=>q('select public.platform_mobilerun_llm_hourly_settings($1,$2,$3,$4) v',[actor,action,enabled,rev]);
  const nextHourly=(external=false,d=device)=>q('select public.mobilerun_llm_hourly_next_work($1,$2) v',[d,external]);
  const lifecycle=(action,l=lease,d=device)=>q('select public.mobilerun_llm_hourly_worker($1,$2,$3,$4) v',[A,l,d,action]);
  const range=(start,end,intervalHours=1)=>({start,end,intervalHours});
  const saveWindows=(windows,rev,enabled=true,actor=root)=>q('select public.platform_mobilerun_llm_window_settings($1,$2,$3,$4::jsonb) v',[actor,enabled,rev,windows===null?null:JSON.stringify(windows)]);
  const timePolicy=()=>q('select to_jsonb(p) v from platform_private.mobilerun_llm_hourly_policy p where singleton');
  await t.test('AC516-RELAY-CYCLE: a later managed cancellation or creation can recheck another pending booking within five minutes',async()=>{
   for(const role of ['anon','authenticated','service_role'])
    assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_scan_blocked(uuid,uuid)','execute') v",[role]),false);
   await db.exec('begin');
   try{
    const scan=(action,id=null)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5) v',[A,lease,device,action,id]);
    const candidate=()=>q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]);
    const before=await timePolicy();
    const original=await scan('claim');
    assert.equal(original.reference,ref);
    assert.equal(await scan('discard',original.scanId),true);
    await db.query("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '207 seconds' where id=$1",[original.scanId]);
    await db.exec("update platform_private.mobilerun_booking_relay_jobs set updated_at=clock_timestamp()-interval '4 minutes'");
    assert.equal(await candidate(),null,'a recent scan alone must not wake the device');
    await db.query("update platform_private.mobilerun_reply_runtime set cycle_managed=true,cycle_tenant=$1,phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp()-interval '1 minute'",[A]);
    assert.equal(await scan('pending'),false,'no fresh relay in this managed cycle');
    assert.equal(await scan('claim'),null);
    for(const kind of ['cancelled','created'])await visionCase(async()=>{
     await db.query("update platform_private.mobilerun_booking_relay_jobs set event_kind=$1,updated_at=clock_timestamp(),status='sent' where id=$2",[kind,oldJob]);
     assert.equal(await candidate(),null,'a relay must not bypass the cold boot cooldown');
     for(const change of [
      "update platform_private.mobilerun_reply_runtime set cycle_managed=false",
      "update platform_private.mobilerun_reply_runtime set phone_cycle=null",
      "update platform_private.mobilerun_reply_runtime set cycle_tenant='"+B+"'",
      "update platform_private.mobilerun_booking_relay_jobs set tenant_id='"+B+"' where id='"+oldJob+"'",
      "update platform_private.mobilerun_booking_relay_jobs set status='review' where id='"+oldJob+"'",
      "update platform_private.mobilerun_booking_relay_jobs set status='queued' where id='"+oldJob+"'",
      "update platform_private.mobilerun_booking_relay_jobs set authorized=false where id='"+job+"'",
      "update "+shop+".bookings set status='cancelled' where id='"+first+"'"
     ])await visionCase(async()=>{
      await db.exec(change);
      assert.equal(await scan('pending'),change.includes("status='queued'")?null:false,change);
      assert.equal(await scan('claim'),null,change);
     });
     assert.equal(await scan('pending'),true,kind+' should keep the already running phone for the other booking');
     const retry=await scan('claim');
     assert.equal(retry.reference,ref,'only the original pending booking can be chosen');
     assert.equal(await scan('discard',retry.scanId),true);
     assert.equal(await scan('pending'),false,'a repeated callback in the same boot cannot trigger a second scan');
     assert.equal(await scan('claim'),null);
     assert.deepEqual(await timePolicy(),before,'no change to scheduled wake-ups');
     assert.equal(await q('select count(*)::int v from '+shop+'.notice_outbox'),0);
    });
   }finally{await db.exec('rollback');}
  });
  await t.test('AC516-WINDOWS-SETTINGS: only a root with the current revision can set a validated schedule',async()=>{
   const initial=await hourly('read'),day=range('09:00','19:00'),night=range('22:00','02:00',2);
   assert.equal(initial.windows,null,'legacy policy keeps the original hourly behavior');
   for(const role of ['anon','authenticated','service_role']){
    assert.equal(await q("select has_function_privilege($1,'public.platform_mobilerun_llm_window_settings(text,boolean,uuid,jsonb)','execute') v",[role]),role==='service_role');
    for(const sig of ['window_minutes(jsonb)','window_next(jsonb,timestamptz)','window_due(jsonb,timestamptz,timestamptz,timestamptz)','schedule_settings(text,text,boolean,uuid,boolean,jsonb)'])
     assert.equal(await q("select has_function_privilege($1,$2,'execute') v",[role,'platform_private.mobilerun_llm_'+sig]),false);
   }
   await assert.rejects(saveWindows([day],initial.revision,true,'not-root'),/PLATFORM_ADMIN_REQUIRED/);
   await db.exec('begin');
   try{
    const save=(windows,rev=initial.revision,enabled=true)=>saveWindows(windows,rev,enabled);
    const before=await timePolicy();
    assert.equal(await save([day],B),null);assert.equal(await save([day],null),null);
    assert.equal(await save([day],initial.revision,null),null);
    for(const bad of [[],{},day,[null],['bad'],[{}],[{...day,tenantId:B}],[day,day],
     [range('00:00','00:00')],[range('9:00','19:00')],[range('09:60','19:00')],[range('07:00','24:00')],
     [night,range('01:59','07:30')],[range('18:59','20:00'),day],[day,range('10:00','10:30')],[night,range('23:59','01:00')],
     ...[null,true,'2',0,-1,1.5,25].map(intervalHours=>[{...day,intervalHours}])])
     assert.equal(await save(bad),null,JSON.stringify(bad));
    assert.deepEqual(await timePolicy(),before,'invalid, stale or unauthorized input cannot change any policy fields');
    const valid=[night,range('02:00','09:00',24),day,range('19:00','22:00',3)];
    const saved=await save(valid);
    assert.deepEqual(saved.windows,valid);assert.equal(saved.enabled,true);
    assert.notEqual(saved.revision,initial.revision);assert.deepEqual(await hourly('read'),saved);
    const unchanged=await timePolicy();
    assert.equal(await save([day]),null,'a stale editor cannot overwrite this policy');
    assert.deepEqual(await save(valid,saved.revision),saved);
    assert.deepEqual(await timePolicy(),unchanged,'saving the same schedule cannot restart a cycle');
    const disabled=await hourly('save',false,saved.revision);
    assert.deepEqual(disabled.windows,valid,'old toggle requests preserve new settings');
    assert.equal((await timePolicy()).next_due_at,null);
    const resumed=await hourly('save',true,disabled.revision);
    assert.deepEqual(resumed.windows,valid);assert.ok((await timePolicy()).next_due_at);
    const legacy=await save(null,resumed.revision);
    assert.equal(legacy.windows,null);assert.equal(legacy.intervalMinutes,60);
   }finally{await db.exec('rollback');}
  });
  await t.test('AC516-WINDOWS-TIME: local boundaries, adjacent cadences and midnight use Taipei wall time',async()=>{
   const day=[range('09:00','19:00')],split=[range('09:00','13:00'),range('13:00','19:00',2)];
   const night=[range('21:30','04:00',2)];
   const next=(windows,at)=>q("select to_char(platform_private.mobilerun_llm_window_next($1::jsonb,$2) at time zone 'Asia/Taipei','DD HH24:MI:SS') v",[JSON.stringify(windows),'2031-01-10 '+at+'+08']);
   const due=(windows,at,last=null,planned='2031-01-09 09:00+08')=>q('select platform_private.mobilerun_llm_window_due($1::jsonb,$2,$3,$4) v',[JSON.stringify(windows),planned,last,'2031-01-10 '+at+'+08']);
   assert.equal(await next(day,'08:59:59'),'10 09:00:00');
   assert.equal(await next(day,'09:00:59'),'10 09:00:00');
   assert.equal(await next(day,'18:01'),'11 09:00:00');
   assert.equal(await next(split,'12:15'),'10 13:00:00');
   assert.equal(await next(split,'13:01'),'10 15:00:00');
   assert.equal(await next(split,'19:00'),'11 09:00:00');
   assert.equal(await next(night,'00:00'),'10 01:30:00','crossing midnight must not reset the interval');
   assert.equal(await next(night,'03:31'),'10 21:30:00');
   assert.equal(await next([range('23:30','00:00'),range('00:00','04:00',3)],'23:59'),'11 00:00:00');
   for(const [windows,expected] of [[day,[9,10,11,12,13,14,15,16,17,18]],[split,[9,10,11,12,13,15,17]]])
    assert.deepEqual(await q(`select array_agg(h order by h) v from generate_series(0,23) h
     where platform_private.mobilerun_llm_window_due($1::jsonb,'2031-01-09 00:00+08',null,'2031-01-10 00:00+08'::timestamptz+h*interval '1 hour')`,[JSON.stringify(windows)]),expected);
   assert.equal(await due(night,'01:30:59'),true);
   assert.equal(await due(night,'01:31'),false,'a missed slot does not launch a delayed boot');
   assert.equal(await due(day,'09:00:22','2031-01-10 09:00+08'),false,'a consumed slot cannot repeat');
   assert.equal(await due(day,'09:00:00',null,'2031-01-10 10:00+08'),false);
   assert.equal(await due(day,'09:00:00',null,null),false);
  });
  await t.test('AC516-WINDOWS-LIFECYCLE: cold starts require a slot, ordinary relay scans stay available',async()=>{
   const idle=()=>db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
   const acquire=()=>db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
   const overdue=()=>db.exec("update platform_private.mobilerun_llm_hourly_policy set next_due_at=clock_timestamp()-interval '1 day'");
   await db.exec('begin');
   try{
    // Keep the real PostgreSQL worker clock. Adjacent starts cover a minute rollover during this test.
    const minute=await q("select (extract(hour from t)*60+extract(minute from t))::int v from (select clock_timestamp() at time zone 'Asia/Taipei' t) x");
    const hm=m=>new Date(m*60000).toISOString().slice(11,16);
    const open=[0,1,2].map(n=>range(hm(minute+n),hm(minute+n+1)));
    const closed=[range(hm(minute+180),hm(minute+240))];
    const outside=await saveWindows(closed,(await hourly('read')).revision);
    await idle();await overdue();
    assert.equal(await nextHourly(),null,'no catch-up boot on a missed slot');
    assert.equal((await nextHourly(true)).tenantId,A,'a phone already open can still scan');
    await acquire();
    assert.equal(await lifecycle('reserve'),false,'a stale timestamp cannot authorize a cold boot');
    await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='owned'");
    assert.equal(await q("select public.mobilerun_llm_scan_worker($1,$2,$3,'pending') v",[A,lease,device]),true,'existing relay-owned phone may still check');
    assert.equal((await timePolicy()).last_slot_at,null);
    await idle();
    const inside=await saveWindows(open,outside.revision);
    await db.exec('savepoint sources');
    await db.query(`update ${shop}.bookings set status='cancelled' where id=$1`,[first]);
    assert.equal(await nextHourly(),null,'no eligible booking, no cold start');
    await db.exec('rollback to sources');
    for(const kind of ['created','cancelled']){
     await db.query("update platform_private.mobilerun_booking_relay_jobs set status='queued',event_kind=$1 where id=$2",[kind,oldJob]);
     assert.equal(await nextHourly(),null,'normal '+kind+' relay has priority');
     await db.exec('rollback to sources');
    }
    assert.equal((await nextHourly()).tenantId,A);
    await acquire();
    await db.exec('savepoint external_ready');
    assert.equal(await lifecycle('adopt'),true,'an external ready event can use the current slot');
    assert.ok((await timePolicy()).last_slot_at,'adopting a ready phone consumes the due slot');
    await db.exec('rollback to external_ready');
    const edited=await saveWindows(closed,inside.revision);
    await overdue();
    assert.equal(await lifecycle('reserve'),false,'policy rechecked after work selection');
    const enabled=await saveWindows(open,edited.revision);
    await overdue();
    assert.equal(await lifecycle('reserve'),true,'next valid slot remains available after downtime');
    assert.equal(await lifecycle('reserve'),false,'duplicate worker cannot reserve');
    assert.equal(await q("select next_due_at=platform_private.mobilerun_llm_window_next(schedule_windows,last_slot_at+interval '1 minute') v from platform_private.mobilerun_llm_hourly_policy"),true);
    const consumed=await q("select to_char(last_slot_at at time zone 'Asia/Taipei','HH24:MI') v from platform_private.mobilerun_llm_hourly_policy");
    const moved=await saveWindows(closed,enabled.revision);
    assert.equal(await lifecycle('ready'),true,'a started boot can finish outside its window');
    await idle();
    const paused=await saveWindows(open.filter(w=>w.start===consumed),moved.revision,false);
    await hourly('save',true,paused.revision);
    assert.equal(await q("select next_due_at=last_slot_at+interval '24 hours' v from platform_private.mobilerun_llm_hourly_policy"),true,'only tomorrow can serve the same minute');
    await overdue();
    assert.equal(await nextHourly(),null,'restart cannot replay a consumed minute');
    await acquire();
    assert.equal(await lifecycle('reserve'),false,'a newly leased worker cannot replay the slot');
    await db.exec('set constraints all immediate');
    assert.equal(await q(`select not exists(select 1 from ${shop}.notice_outbox) v`),true,'scheduling alone never issues a notification');
   }finally{await db.exec('rollback');}
  });
  const settings=await hourly('read');assert.equal(settings.enabled,false);assert.equal(settings.intervalMinutes,60);
  await assert.rejects(hourly('save',true,settings.revision,'not-root'),/PLATFORM_ADMIN_REQUIRED/);
  await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null");
  assert.equal(await nextHourly(),null,'disabled never schedules a cold boot');
  assert.ok(await nextHourly(true),'existing approved route may scan already-ready phone without hourly boot');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
  assert.equal(await lifecycle('reserve'),false,'disabled reserve fails');
  assert.equal(await lifecycle('adopt'),true);
  assert.equal(await q("select cycle_managed v from platform_private.mobilerun_reply_runtime where singleton"),false,'external phone never becomes managed');
  await db.exec("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null;update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_tenant=null");
  assert.equal(await hourly('save',true,B),null,'stale settings revision');
  const enabled=await hourly('save',true,settings.revision);assert.equal(enabled.enabled,true);
  assert.equal(await nextHourly(false,B),null,'wrong device cannot schedule');
  const planned=await nextHourly();assert.equal(planned.tenantId,A);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set lease_id=$1,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$2",[lease,A]);
  assert.equal(await lifecycle('reserve',B),false,'wrong lease cannot reserve');
  assert.equal(await lifecycle('reserve'),true);
  assert.equal(await lifecycle('reserve'),false,'cannot reserve twice');
  assert.equal(await q("select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[A]),'starting');
  assert.equal(await lifecycle('ready'),true);
  assert.equal(await q("select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[A]),'owned');
  assert.equal(await lifecycle('ready'),false,'one managed-ready transition');
  assert.equal(await q("select next_due_at>clock_timestamp()+interval '59 minutes' v from platform_private.mobilerun_llm_hourly_policy where singleton"),true);
  const scanWorker=(action,l=lease,d=device,id=null,t=null,intent=null,rh=null,mh=null,c=null)=>q('select public.mobilerun_llm_scan_worker($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[A,l,d,action,id,t,intent,rh,mh,c]);
  const claimScan=(l=lease,d=device)=>scanWorker('claim',l,d);
  assert.equal(await scanWorker('pending'),true);
  assert.equal(await scanWorker('confirm'),null,'no arbitrary confirmation action');
  assert.equal(await scanWorker('scope'),null);
  assert.equal(await claimScan(B),null);
  assert.equal(await claimScan(lease,B),null);
  const scan=await claimScan();assert.deepEqual([scan.chat,scan.reference,scan.officialAccountId,scan.conversationSha256],[room,ref,account,conversation]);
  assert.equal(await claimScan(),null,'one current scan owns this device');
  assert.equal((await scanWorker('scope',lease,device,scan.scanId)).status,'claimed');
  assert.equal(await scanWorker('scope'),null,'lost submission cannot resume a claimed scan');
  assert.equal(await scanWorker('scope',B,device,scan.scanId),null);
  const navTask='navigation-fixture';
  assert.equal(await scanWorker('bind_navigation',B,device,scan.scanId,navTask),null,'invalid lease cannot bind navigation');
  assert.equal(await scanWorker('bind_navigation',lease,device,scan.scanId,navTask),true,'bind exact scoped navigation task once');
  const navigating=await scanWorker('scope');assert.equal(navigating.status,'navigating');assert.equal(navigating.navTaskId,navTask);
  assert.equal(await claimScan(),null,'navigation occupies the same shared device');
  assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',['unknown-navigation']),false);
  assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',[navTask]),true,'bound navigation callback only wakes scan');
  assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',[navTask]),false,'duplicate callback ignored');
  assert.equal(await scanWorker('bind_navigation',lease,device,scan.scanId,'different-nav'),false,'no duplicate navigation');
  assert.equal(await scanWorker('complete_navigation',lease,device,scan.scanId,'wrong-nav'),null);
  assert.equal(await scanWorker('complete_navigation',B,device,scan.scanId,navTask),null);
  const resumed=await scanWorker('complete_navigation',lease,device,scan.scanId,navTask);
  assert.equal(resumed.status,'claimed');assert.equal(resumed.navTaskId,navTask);
  assert.equal(resumed.conversationSha256,conversation);
  assert.equal(await scanWorker('complete_navigation',lease,device,scan.scanId,navTask),null,'no replay');
  const replyHash='c'.repeat(64),modelTask='semantic-task';
  const bindModel=(l=lease,t=modelTask,h=replyHash)=>scanWorker('bind',l,device,scan.scanId,t,null,h);
  const finishScan=(l=lease,t=modelTask,intent='confirmed',rh=replyHash,mh=digest,c=conversation)=>scanWorker('finish',l,device,scan.scanId,t,intent,rh,mh,c);
  assert.equal(await finishScan(),false,'model submission receipt is mandatory');
  assert.equal(await bindModel(B),false);
  assert.equal(await bindModel(lease,navTask),false,'navigation task never substitutes for the model task');
  assert.equal(await bindModel(),true);
  assert.equal(await q('select public.mobilerun_llm_scan_wake_task($1) v',[modelTask]),true,'new model callback may wake independently');
  const running=await scanWorker('scope');assert.equal(running.taskId,modelTask);assert.equal(running.status,'running');
  assert.equal(await bindModel(),false,'no second task may bind');
  assert.equal(await finishScan(B),false);
  assert.equal(await finishScan(lease,'different-task'),false);
  assert.equal(await finishScan(lease,modelTask,'confirmed','d'.repeat(64)),false);
  assert.equal(await finishScan(lease,modelTask,'confirmed',replyHash,'b'.repeat(64)),false);
  assert.equal(await finishScan(lease,modelTask,'confirmed',replyHash,digest,null),false,'no native continuity no confirmation');
  assert.equal(await finishScan(lease,modelTask,'confirmed',replyHash,digest,'f'.repeat(64)),false,'changed native continuity no confirmation');
  await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=false where id=$1',[job]);
  assert.equal(await finishScan(),false,'revoked current route cannot confirm');
  await db.query('update platform_private.mobilerun_booking_relay_jobs set authorized=true where id=$1',[job]);
  await db.exec(`update ${shop}.notice_fixture set enabled=false`);
  await assert.rejects(finishScan(),/LINE513_NOTICE_CONFLICT/);
  assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'pending','missing notification rolls back confirmation');
  await db.exec(`update ${shop}.notice_fixture set enabled=true`);
  assert.equal(await finishScan(),true);
  assert.equal(await scanWorker('scope'),null);
  assert.equal(await scanWorker('pending'),false);
  assert.equal(await finishScan(),false,'duplicate scan cannot trigger confirmation again');
  assert.equal(await q(`select status v from ${shop}.bookings where id=$1`,[first]),'confirmed');
  assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[first]),1);
  assert.equal(await q(`select count(*)::int v from ${shop}.notice_outbox where booking_id=$1 and event_key like '%:reminder:%'`,[first]),1);
  assert.equal(await q(`select count(*)::int v from ${shop}.booking_audit_events where target_id=$1 and actor_role='system' and metadata->>'source'='line-backend-confirmation'`,[first]),1);
  for(const role of ['anon','authenticated','service_role']){
   assert.equal(await q("select has_function_privilege($1,'platform_private.mobilerun_llm_scan_finish(uuid,uuid,uuid,uuid,text,text,text,text,text)','execute') v",[role]),false);
   assert.equal(await q("select has_function_privilege($1,'public.mobilerun_llm_scan_worker(uuid,uuid,uuid,text,uuid,text,text,text,text,text)','execute') v",[role]),role==='service_role');
  }

  // A later eligible tenant joins the same already-ready managed hourly
  // cycle after the first tenant finishes. No live booking or phone data
  // is involved; the second sealed record is a synthetic fixture.
  await db.exec('begin');
  try{
   const otherShop='business_'+B.replaceAll('-',''),otherDest='30000000-0000-4000-8000-000000000002',otherEpoch='40000000-0000-4000-8000-000000000003',
   otherJob='70000000-0000-4000-8000-000000000003',otherRef='82000000-0000-4000-8000-000000000003',otherIdentity='91000000-0000-4000-8000-000000000001';
   await db.exec(`create schema ${otherShop};
    create table ${otherShop}.bookings (like ${shop}.bookings including all);
    create table ${otherShop}.booking_audit_events (like ${shop}.booking_audit_events including all);
    create table ${otherShop}.notice_outbox (like ${shop}.notice_outbox including all);
    insert into ${otherShop}.bookings select * from ${shop}.bookings where id='${second}';
    insert into platform_private.tenants values('${B}','${otherShop}','active',null,'{"booking":true}');
    insert into platform_private.mobilerun_booking_relay_lanes values('${B}',null,null,true,'off',null);
    insert into platform_private.mobilerun_destination_lists values('${otherDest}','${B}','${revision}');
    insert into platform_private.mobilerun_destination_bindings values('${otherDest}','${otherDest}','另一間合成櫃檯',true);
    insert into platform_private.mobilerun_contact_grants values('${B}','${otherDest}','${otherEpoch}',null,now()-interval '1 hour','infinity','${root}');
    insert into platform_private.mobilerun_dispatch_events values('${B}','${second}','created','${otherRef}');
    insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,booking_version,event_kind,status,provider_task_id,destination_id,route_epoch,chat_name,authorized,created_at,updated_at)
      values('${otherJob}','${B}','${second}','2029-12-31T23:00:00Z','created','sent','other-fixture-task','${otherDest}','${otherEpoch}','另一間合成櫃檯',true,clock_timestamp(),clock_timestamp());
    insert into platform_private.mobilerun_llm_backend_route_identity(id,tenant_id,destination_id,route_epoch,device_id,official_account_id,approved_actor,approved_at)
      values('${otherIdentity}','${B}','${otherDest}','${otherEpoch}','${device}',null,'${root}',now()-interval '1 hour');
    insert into platform_private.mobilerun_llm_backend_original_receipts(job_id,route_identity_id,reference,prepared_fingerprint,expires_at,provider_task_id,sealed_at,conversation_sha256)
      values('${otherJob}','${otherIdentity}','${otherRef}',decode(repeat('a',64),'hex'),clock_timestamp()+interval '1 day','other-fixture-task',clock_timestamp(),repeat('b',64));
    update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_managed=true,cycle_tenant='${A}' where singleton;
    update platform_private.mobilerun_llm_hourly_policy set cycle_until=clock_timestamp()+interval '3 minutes' where singleton;`);
   await db.exec('savepoint fairness');
   try{
    await db.query(`update ${shop}.bookings set status='pending',confirmed_at=null,updated_at='2029-12-31T23:00:00Z' where id=$1`,[first]);
    await db.query(`delete from ${shop}.booking_audit_events where target_id=$1`,[first]);
    await db.query(`delete from ${shop}.notice_outbox where booking_id=$1`,[first]);
    await db.query("update platform_private.mobilerun_llm_backend_scans set created_at=clock_timestamp()-interval '6 minutes' where job_id=$1",[job]);
    assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,$2) v',[device,A]),A,'older tenant still eligible');
    assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,null) v',[device]),B,'unvisited tenant gets next eligible cycle even if older booking remains');
   }finally{await db.exec('rollback to savepoint fairness; release savepoint fairness');}
   assert.equal(await q('select platform_private.mobilerun_llm_boot_candidate($1,null) v',[device]),B);
   assert.equal(await lifecycle('handoff',B),false,'wrong lease cannot yield a device');
   assert.equal(await lifecycle('handoff',lease,B),false,'wrong device cannot yield a device');
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='queued' where id=$1",[oldJob]);
   assert.equal(await lifecycle('handoff'),false,'ordinary forwarding takes precedence');
   await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[oldJob]);
   assert.equal(await lifecycle('handoff'),true,'same warm cycle advances to next authorized tenant');
   assert.equal(await q("select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[A]),'off');
   assert.equal(await q("select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1",[B]),'owned');
   assert.equal(await q("select cycle_tenant v from platform_private.mobilerun_llm_hourly_policy where singleton"),B);
   assert.equal(await lifecycle('handoff'),false,'old lease cannot hand off again');
  }finally{await db.exec('rollback');}

  await db.query(`update platform_private.mobilerun_llm_backend_route_identity set enabled=false where tenant_id=$1`,[A]);
  assert.equal(await verify(),false,'route identity revocation invalidates evidence');
  await assert.rejects(db.query(`update platform_private.mobilerun_llm_backend_route_identity set enabled=true where tenant_id=$1`,[A]),/LINE513_ROUTE_IDENTITY_IMMUTABLE/);
  await assert.rejects(db.query(`update platform_private.mobilerun_llm_backend_route_identity set official_account_id='@another' where tenant_id=$1`,[A]),/LINE513_ROUTE_IDENTITY_IMMUTABLE/);
  await db.query(`update platform_private.mobilerun_llm_backend_original_receipts set expires_at=clock_timestamp()-interval '1 second' where job_id=$1`,[job]);
  assert.equal(await q('select platform_private.mobilerun_llm_source_prune() v'),1);
  assert.equal(await q('select count(*)::int v from platform_private.mobilerun_llm_backend_original_receipts'),0);
  assert.equal(await verify(),false);
  assert.equal(await q(`select count(*)::int v from ${shop}.bookings where status='pending' and confirmed_at is null`),1);
  for(const role of ['anon','authenticated','service_role'])assert.equal(await q(`select has_function_privilege($1,'platform_private.mobilerun_llm_source_prepare(uuid,uuid,uuid,uuid,uuid,text,text)','execute') v`,[role]),false);
 }finally{await db.close();}
});

test('AC513-HOURLY-UI: retired settings are not rendered for old configured merchants',async()=>{
 const {JSDOM}=require('jsdom'),wait=()=>new Promise(r=>setImmediate(r));
 const d=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'}),w=d.window,p=w.document.querySelector('dialog');
 p.showModal=()=>p.open=true;p.close=()=>p.open=false;
 const calls=[];
 try{
  w.eval(readFileSync(resolve(__dirname,'../../platform/mobilerun-settings.js'),'utf8'));
  w.RootMobilerunSettings.open(p,async(action,body)=>{
   calls.push([action,body]);
   if(action.endsWith('settings.hourly'))return {enabled:body.enabled,revision:'next',intervalMinutes:60};
   return {configured:true,mode:'dedicated',names:['甲'],revision:'r',epoch:'e',testDispatchAvailable:true,activation:{state:'active',enabled:true},llmHourly:{enabled:false,revision:'initial',intervalMinutes:60}};
  },{id:'shop',name:'合成店',slug:'fixture'});await wait();
  assert.equal(p.querySelector('.mobilerun-hourly-section'),null);
  assert.doesNotMatch(p.textContent,/定時辨識|開機辨識|一次性後端確認|第二支手機|櫃檯批次確認/);
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'platform.root.mobilerun.settings.read');
 }finally{w.close();}
});

test('AC-005 TEST scheduling ticket checks ownership, revocation, version, duplicates and canonical rollback',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const tenant=crypto.randomUUID(),shop='business_'+tenant.replaceAll('-',''),destination=crypto.randomUUID();
  const round=crypto.randomUUID(),reader=crypto.randomUUID();
  const evidence={originalIndex:1,replyIndex:2,kind:'batch',phrase:'已登記'};
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
  // External delivery, existing route policy and canonical transaction are fixtures.
  // Actual new functions and privileges are installed verbatim.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema vault; create schema extensions; create schema net; create schema platform_private;
    create view vault.decrypted_secrets as select 'synthetic' as decrypted_secret,'mobilerun_relay_worker_secret' as name;
    create function extensions.hmac(text,text,text) returns bytea language sql as $$select 'fixture'::bytea$$;
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
     returns bigint language sql as $$select 1::bigint$$;
    set search_path=platform_private;
    create table tenants(id uuid,status text,expires_at timestamptz,runtime_schema text,starts_at timestamptz,features jsonb);
    create table mobilerun_llm_hourly_policy(singleton boolean,enabled boolean,cycle_until timestamptz);
    create table mobilerun_booking_relay_lanes(tenant_id uuid,enabled boolean,phase text,lease_id uuid,lease_until timestamptz);
    create table mobilerun_route_modes(tenant_id uuid,mode text,epoch uuid);
    create table mobilerun_destination_lists(tenant_id uuid,id uuid);
    create table mobilerun_destination_bindings(id uuid,list_id uuid,active boolean,chat_name text);
    create table mobilerun_contact_grants(tenant_id uuid,destination_id uuid,route_epoch uuid,expires_at timestamptz);
    create table mobilerun_desk_settings(tenant_id uuid,batch_limit int);
    create table mobilerun_dispatch_events(tenant_id uuid,booking_id uuid,event_kind text,reply_reference uuid);
    create table mobilerun_booking_relay_jobs(id uuid,tenant_id uuid,booking_id uuid,event_kind text,
     booking_version timestamptz,destination_id uuid,route_epoch uuid,chat_name text,provider_task_id text,status text,
     created_at timestamptz default now()-interval '6 minutes',updated_at timestamptz default now()-interval '5 minutes',
     stop_review_pending boolean default false,review_lease uuid,pending_room_cancel uuid);
    create function mobilerun_llm_configured_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
      returns boolean language sql as $$select true$$;
    create function mobilerun_desk_lookup_id(uuid,text) returns uuid language sql as $$
      select booking_id from platform_private.mobilerun_dispatch_events
      where tenant_id=$1 and left(replace(reply_reference::text,'-',''),10)=$2$$;
    insert into tenants values('${tenant}','active',null,'${shop}',null,'{"booking":true}');
    insert into mobilerun_llm_hourly_policy values(true,false,null);
    insert into mobilerun_booking_relay_lanes values('${tenant}',true,'off',null,null);
    insert into mobilerun_route_modes values('${tenant}','dedicated',gen_random_uuid());
    insert into mobilerun_destination_lists values('${tenant}',gen_random_uuid());
    insert into mobilerun_destination_bindings select '${destination}',id,true,'fixture' from mobilerun_destination_lists;
    insert into mobilerun_contact_grants select tenant_id,'${destination}',epoch,now()+interval '1 day' from mobilerun_route_modes;
    create schema ${shop};
    create table ${shop}.members(id uuid,line_user_id text,status text);
    insert into ${shop}.members values(gen_random_uuid(),'member','active');
    create table ${shop}.bookings(id uuid,status text,updated_at timestamptz,start_at timestamp,admin_note text,
     confirmed_at timestamptz,cancelled_at timestamptz,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,
     member_id uuid,contact_source text,request_id text,receipt_submission_id uuid,
     constraint bookings_enqueue_line_notification unique(id) deferrable initially deferred);
    create table ${shop}.notice_outbox(booking_id uuid,recipient text,channel text,event_key text,status text,
      attempt_count int,accepted_at timestamptz);
    create function confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)
    returns uuid language plpgsql as $$
    begin
      if $1<>'${shop}' or $2<>'system:line-backend-confirmation' or $5<>'preserved' or $6<=now() then raise exception 'scope';end if;
      update ${shop}.bookings set status='confirmed' where id=$3 and updated_at=$4;
      insert into ${shop}.notice_outbox values($3,'member','member',$3::text||':confirmed:1','pending',0,null);
      return $3;
    end $$;
    reset search_path;
  `);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20270101171500_test_scheduled_line_booking.sql'),'utf8'));
  const instruction=(r,d=destination)=>query('select public.test_line_booking_reader_instruction($1,$2,$3) v',[r,tenant,d]);
  const previous=await instruction(round);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20270101205000_test_line_booking_reader_v2.sql'),'utf8'));
  const v2=await instruction(round);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20270101223000_test_line_booking_reader_codes.sql'),'utf8'));
  const v3=await instruction(round);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20270101231500_test_line_booking_distinct_codes.sql'),'utf8'));
  evidence.readerStartedAt=await query("select to_jsonb(now()-interval '3 minutes') v");
  evidence.readerFinishedAt=await query("select to_jsonb(now()-interval '1 minute') v");
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(await query("select has_function_privilege($1,'public.test_line_booking_reader_instruction(uuid,uuid,uuid)','EXECUTE') v",[role]),false);
    assert.equal(await query("select has_function_privilege($1,'public.test_request_line_booking_confirmation(uuid,uuid,uuid,uuid,timestamptz,timestamp,text,uuid)','EXECUTE') v",[role]),false);
    assert.equal(await query("select has_function_privilege($1,'public.test_line_booking_review(uuid,jsonb)','EXECUTE') v",[role]),role==='service_role');
    assert.equal(await query("select has_table_privilege($1,'platform_private.test_line_booking_requests','INSERT') v",[role]),false);
  }
  async function fixture(){
    const id=crypto.randomUUID(),ref=crypto.randomUUID(),code=ref.replaceAll('-','').slice(0,10);
    await db.exec(`
      insert into ${shop}.bookings(id,status,updated_at,start_at,admin_note,member_id,contact_source,request_id)
        select '${id}','pending','2026-01-01T00:00Z','2099-01-01 09:30','preserved',id,'member','BOOK-test' from ${shop}.members;
      insert into platform_private.mobilerun_dispatch_events values('${tenant}','${id}','created','${ref}');
      insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,event_kind,booking_version,
        destination_id,route_epoch,chat_name,provider_task_id,status)
        select gen_random_uuid(),tenant_id,'${id}','created','2026-01-01T00:00Z','${destination}',epoch,'fixture',gen_random_uuid()::text,'sent'
        from platform_private.mobilerun_route_modes;
    `);
    return {id,code,request:(t=tenant,d=destination,c=code)=>query(`select public.test_request_line_booking_confirmation(
      $1,$2,$3,$4,'2026-01-01T00:00Z','2099-01-01 09:30',$5,$6) v`,[round,t,d,id,c,reader])};
  }
  const review=(ticket,proof=null)=>query('select public.test_line_booking_review($1,$2) v',[ticket,proof]);
  const a=await fixture();
  await assert.rejects(a.request(crypto.randomUUID()));
  await assert.rejects(a.request(tenant,crypto.randomUUID()));
  await assert.rejects(a.request(tenant,destination,'123'));
  const task=await instruction(round);
  assert.notEqual(task,previous);
  assert.equal(v2.split('。')[0],previous.split('。')[0].replace('v1','v2'));
  assert.match(v2,/^LINE 唯讀查驗 v2，範圍 [0-9a-f]{64}。/);
  assert.equal(v3.split('。')[0],previous.split('。')[0].replace('v1','v3'));
  assert.equal(task.split('。')[0],previous.split('。')[0].replace('v1','v4'));
  for(const token of ['codes、replies、excluded','兩句回覆','每碼一筆','未滿就繼續','position','targets','一句一列']){
    assert.ok(task.includes(token),token);
  }
  assert.match(task,/^LINE 唯讀查驗 v4，範圍 [0-9a-f]{64}。/);
  assert.match(task,/只擷取「預約識別碼」後完整十碼/);
  assert.doesNotMatch(task,/originalAt|replyAt|latestAt|\bstart\b|YYYY-MM-DD/);
  for(const rule of ['每屏一次','70%～80%','可辨識的重疊','不為整理報告回捲','跨日','不限時間',
    '十碼','分界前最近五筆','引用只涵蓋','取消','不補第六筆','禁止猜碼','不抄原單']){
    assert.ok(v2.includes(rule)&&v3.includes(rule)&&task.includes(rule),rule);
  }
  assert.equal(await instruction(round),task);
  await assert.rejects(instruction(null),/SCHEDULE_INVALID_ROUND/);
  assert.ok(task.includes('"fixture"')&&!task.includes(a.code));
  assert.notEqual(await instruction(crypto.randomUUID()),task);
  await assert.rejects(instruction(round,crypto.randomUUID()));
  const ticket=await a.request();
  assert.equal((await review(ticket)).instruction,task);
  assert.equal((await review(ticket)).code,a.code);
  assert.equal((await review(ticket)).start,'2099-01-01T09:30');
  await assert.rejects(a.request());
  await assert.rejects(review(ticket,{...evidence,replyIndex:1}));
  for(const change of [{originalAt:'2026-12-01T10:00'}, {readerStartedAt:null},
    {readerStartedAt:await query("select to_jsonb(now()-interval '7 minutes') v")},
    {readerFinishedAt:await query("select to_jsonb(now()+interval '1 day') v")},
    {readerFinishedAt:await query("select to_jsonb(now()-interval '4 minutes') v")}]){
    await assert.rejects(review(ticket,{...evidence,...change}),/SCHEDULE_BAD_EVIDENCE/);
  }
  for(const [table,off,on] of [
    ['platform_private.tenants',"starts_at=now()+interval '1 day'",'starts_at=null'],
    ['platform_private.test_line_booking_policy','enabled=false','enabled=true'],
    ['platform_private.mobilerun_booking_relay_lanes',"phase='owned'","phase='off'"],
    ['platform_private.mobilerun_destination_bindings','active=false','active=true'],
    ['platform_private.mobilerun_llm_hourly_policy','enabled=true','enabled=false'],
    [shop+'.bookings','cancellation_requested_at=now()','cancellation_requested_at=null'],
    [shop+'.bookings','updated_at=now()',"updated_at='2026-01-01T00:00Z'"],
    [shop+'.members',"status='blocked'","status='active'"]
  ]){
    await db.exec('update '+table+' set '+off);
    await assert.rejects(review(ticket,evidence),table);
    await db.exec('update '+table+' set '+on);
  }
  await db.exec(`insert into ${shop}.notice_outbox values('${a.id}','other','member','${a.id}:confirmed:2','pending',0,null)`);
  await assert.rejects(review(ticket,evidence),/NOTICE_CONFLICT/);
  assert.equal(await query('select status v from '+shop+'.bookings'),'pending');
  await db.exec('truncate '+shop+'.notice_outbox');
  assert.equal((await review(ticket,evidence)).confirmed,true);
  assert.deepEqual(await query('select evidence v from platform_private.test_line_booking_requests where id=$1',[ticket]),evidence);
  await assert.rejects(review(ticket,evidence));
  assert.equal(await query('select count(*)::int v from '+shop+'.notice_outbox'),1);
  const b=await fixture();
  await db.exec(`insert into platform_private.mobilerun_desk_settings values('${tenant}',1)`);
  await assert.rejects(b.request(),/SCHEDULE_LIMIT/);
  await db.exec('truncate platform_private.mobilerun_desk_settings');
  const rejected=await b.request();
  assert.equal((await review(rejected,{rejected:true})).confirmed,false);
  await assert.rejects(review(rejected,evidence));
  for(let i=0;i<3;i++)await (await fixture()).request();
  await assert.rejects((await fixture()).request(),/SCHEDULE_LIMIT/);
});
