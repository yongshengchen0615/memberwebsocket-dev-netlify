const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const sql=name=>readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8');
const user=c=>'U'+c.repeat(32);
const iat=()=>new Date(Date.now()+300).toISOString();
const issuer='https://access.line.me';
const channel='2010900000';
const storeService='00000000-0000-4000-8000-000000000010';

async function install(h){
 for(const migration of [
  '20261026050904_line_webhook.sql',
  '20261118122150_frontdesk_booking_access.sql',
  '20261118190000_frontdesk_safeupdate_projection.sql',
  '20261119150000_frontdesk_independent_feature_grant.sql',
  '20261120114500_frontdesk_line_booking_details.sql',
  '20261120143000_frontdesk_sync_admin_confirmation.sql',
  '20261120170000_frontdesk_confirm_line_individual_totals.sql',
  '20261120223000_booking_rejection_reason_notices.sql',
  '20261121120000_frontdesk_rejection_line_details.sql',
  '20261121134000_frontdesk_paired_immediate_confirmation.sql',
  '20261121134500_frontdesk_paired_audit_timestamp.sql',
  '20261121151000_frontdesk_rejection_notice_repair.sql',
  '20261121221000_frontdesk_direct_duration.sql',
  '20261121221500_frontdesk_direct_duration_bundle_guard.sql',
  '20261121222000_frontdesk_direct_duration_provisioning_template.sql',
  '20261121224500_frontdesk_conflict_history_policy.sql',
  '20261122133000_frontdesk_history_booking_scope.sql',
  '20261122150000_frontdesk_overlap_guard.sql',
  '20261122160000_admin_walkin_conflict_reject.sql',
  '20261122163500_walkin_original_window_inclusive.sql',
  '20261122170000_admin_walkin_duration_bundle_provenance.sql',
  '20261122183000_admin_rejection_frontdesk_line_scope.sql',
  '20261124120000_frontdesk_configurable_rejection.sql',
  '20261124134500_frontdesk_vacation_technicians.sql',
  '20261124162000_frontdesk_booking_only_vacation_candidates.sql',
  '20261124163000_rejection_reason_removal.sql',
  '20261124163500_rejection_reasons_saved_or_removed.sql',
  '20261124171000_frontdesk_vacation_member_booking_time.sql',
  '20261124233000_frontdesk_modification_review_and_rejection_reasons.sql',
  '20261204185000_frontdesk_pending_queue_pagination.sql',
  '20261204190000_shared_frontdesk_operations_foundation.sql',
  '20261204191000_shared_frontdesk_booking_operations.sql',
 ]){
  try {
   const source=sql(migration);
   if(migration==='20261120223000_booking_rejection_reason_notices.sql'){
    // Existing synthetic tenants don't run the unrelated reminder/cron
    // provisioner. Install the exact rejection hooks it would have used.
    await h.db.exec(source.slice(0,source.indexOf('-- Every newly provisioned tenant')));
    await h.db.exec('select platform_private.install_booking_rejection(runtime_schema) from platform_private.tenants where runtime_schema is not null');
   } else if(migration==='20261121134000_frontdesk_paired_immediate_confirmation.sql'){
    await h.db.exec(source.slice(source.indexOf('do $helper$')));
   } else if(migration==='20261121221000_frontdesk_direct_duration.sql'){
    // Use the canonical writer. The next bootstrap migration installs a
    // later complete booking entrypoint rather than intermediate patches.
    await h.db.exec(source.slice(0,source.indexOf('do $patch$')));
   } else await h.db.exec(source);
  }
  catch(error){ throw Error(`${migration}: ${error.message}`,{cause:error}); }
 }
}

test('shared switched store: validated consent, own pending queue, independently scoped review and atomic paired rejection',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const owner=user('2'),ownerB=user('3'),memberId=user('5'),staff=user('7'),merchantAdmin=user('8');
  const a=await h.approve(owner,'shared-book-a'),b=await h.approve(ownerB,'shared-book-b');
  for(const tenant of [a,b]){
   await h.db.exec(`alter table ${tenant.runtime_schema}.booking_participants add column if not exists member_note text not null default ''`);
   await h.db.exec(`create or replace function ${tenant.runtime_schema}.booking_price_context_time() returns void language sql as $$select null::void$$`);
  }
  await install(h);
  const nameSettings=sql('20261210222057_booking_store_service_name.sql');
  const nameNotices=sql('20261210222547_booking_store_service_notice_name.sql');
  await h.db.exec(nameSettings.slice(0,nameSettings.indexOf('CREATE FUNCTION public.save_booking_shared_settings_v13')));
  await h.db.exec(nameNotices.slice(0,nameNotices.indexOf('-- Install the verified functions')));
  await h.db.exec("select platform_private.patch_store_service_notice('platform_private.execute_shared_frontdesk_booking(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);");
  await h.db.query('update platform_private.tenants set features=features||\'{"frontdesk":true}\'::jsonb where id=any($1::uuid[])',[[a.id,b.id]]);
  const rpc=async(name,args,error)=>{
   const r=await h.rpc(name,args);
   if(error){assert.match(r.error?.message||JSON.stringify(r.data),new RegExp(error));return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const toTenant=(tenant,query,args=[])=>h.db.query(query.replaceAll('SHOP.',tenant.runtime_schema+'.'),args);
  const root=(p_action,p_body={})=>rpc('platform_root_shared_frontdesk',{p_actor:h.root,p_action,p_body});
  const mutate=async(action,body={})=>root(action,{...body,expectedVersion:(await root('get')).version,requestId:crypto.randomUUID()});
  const consent=(tenant,actor,enabled)=>rpc('platform_shared_frontdesk_merchant_consent',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:iat(),p_action:'save',p_enabled:enabled
  });
  const identity={p_actor:staff,p_channel_id:channel,p_issuer:issuer};
  const bootstrap=(error)=>rpc('platform_shared_frontdesk_bootstrap',{...identity,p_issued_at:iat()},error);
  const call=(tenant,p_action,p_body={},error,p_issued_at=iat())=>rpc('platform_shared_frontdesk_request',{
   p_actor:staff,p_channel_id:channel,p_issued_at,p_slug:tenant.slug,p_action,p_body
  },error);
  await mutate('portal.save',{enabled:true,loginChannelId:channel,liffId:channel+'-shared'});
  assert.deepEqual(await bootstrap(),{staff:null,stores:[]});
  await rpc('platform_shared_frontdesk_apply',{...identity,p_issued_at:iat(),p_display_name:'共用同仁'});
  assert.deepEqual(await bootstrap(),{staff:{status:'pending',displayName:'共用同仁'},stores:[]});
  const person=(await root('get')).staff[0];
  await mutate('staff.review',{staffId:person.id,staffVersion:person.version,status:'approved'});
  const aPolicy={tenantId:a.id,enabled:true,shareStaffRoster:true,shareRejectionPolicy:true,allowConfirm:true,allowReject:false,allowNotify:false};
  await mutate('store.save',aPolicy);
  await mutate('store.save',{...aPolicy,tenantId:b.id});
  await mutate('grant.save',{tenantId:a.id,staffId:person.id,canReview:true,canNotify:false});
  await call(a,'bookings',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await consent(a,owner,true);await consent(b,ownerB,true);
  assert.deepEqual((await bootstrap()).stores,[{business:a.slug,name:a.name,canConfirm:true,canReject:false,canNotify:false}]);
  await call(b,'bookings',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await call(a,'phone.create',{},'PLATFORM_INVALID_INPUT');

  const plus=(n)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  const day=plus(7),another=plus(8);
  const service=new Map();
  for(const tenant of [a,b]){
   const actor=tenant===a?owner:ownerB;
   const query=(q,args)=>toTenant(tenant,q,args);
   await query("update SHOP.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
   await query("insert into SHOP.booking_service_types(name) values('測試服務')");
   const serviceId=(await query("insert into SHOP.booking_services(title,duration_minutes,price_amount,is_active,created_by,service_type) values ('測試',30,500,true,$1,'測試服務') returning id",[actor])).rows[0].id;
   const member=(await query("insert into SHOP.members(line_user_id,member_code,display_name) values($1,'TMP-SHARED','僅供測試') returning id",[memberId])).rows[0].id;
   await query("insert into SHOP.admins(line_user_id,display_name,role,status) values($1,'測試管理員','admin','active')",[merchantAdmin]);
   service.set(tenant.id,{serviceId,member});
  }
  const booking=(tenant,date,start,end)=>h.db.transaction(async tx=>{
   const q=(s,args)=>tx.query(s.replaceAll('SHOP.',tenant.runtime_schema+'.'),args);
   const {serviceId,member}=service.get(tenant.id);
   const row=(await q(`insert into SHOP.bookings
    (request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
    values($1,$2,$3,$4,$5,$6,30,'pending',null) returning id,updated_at::text as version`,
   [crypto.randomUUID(),serviceId,member,date,start,end])).rows[0];
   await q(`insert into SHOP.booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
    values($1,$2,'測試',30,500,1)`,[row.id,serviceId]);
   await q(`insert into SHOP.booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
    select $1,id,title,duration_minutes,price_amount,1 from SHOP.booking_services where id=$2`,[row.id,storeService]);
   return {id:row.id,version:row.version};
  });
  await toTenant(a,"update SHOP.booking_services set title='商家 A 暖身' where id=$1",[storeService]);
  const x=await booking(a,day,'13:00','13:30'),y=await booking(a,day,'14:00','14:30');
  await toTenant(a,"update SHOP.booking_services set title='商家 A 之後改名' where id=$1",[storeService]);
  const z=await booking(a,another,'13:00','13:30'),foreign=await booking(b,day,'13:00','13:30');
  const queue=await call(a,'bookings',{date:day});
  assert.deepEqual(queue.bookings.map(x=>x.id),[x.id,y.id]);assert.equal(queue.rejectionSettings,undefined);
  assert.deepEqual((await call(a,'bookings',{date:day,bookingId:foreign.id})).bookings,[]);
  assert.deepEqual((await call(a,'bookings',{date:day,bookingId:z.id})).bookings,[]);
  const pageDay=plus(9);
  for(let i=0;i<51;i++)await booking(a,pageDay,'13:00','13:30');
  const firstPage=await call(a,'bookings',{date:pageDay});
  assert.equal(firstPage.bookings.length,50);
  assert.equal(firstPage.nextCursor.id,firstPage.bookings[49].id);
  const lastPage=await call(a,'bookings',{date:pageDay,cursor:firstPage.nextCursor});
  assert.equal(lastPage.bookings.length,1);assert.equal(lastPage.nextCursor,null);
  assert.ok(!firstPage.bookings.some(r=>r.id===lastPage.bookings[0].id));
  await call(a,'bookings',{bookingId:x.id,cursor:firstPage.nextCursor},'PLATFORM_INVALID_INPUT');
  const body=(row,status)=>({bookingId:row.id,expectedUpdatedAt:row.version,requestId:crypto.randomUUID(),status});
  const confirm=body(x,'confirmed');
  await call(a,'booking.update',{...body(y,'rejected'),rejectionReason:'technician_leave'},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await call(b,'booking.update',body(foreign,'confirmed'),'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await call(a,'booking.update',body(foreign,'confirmed'),'FRONTDESK_NOT_FOUND');
  await call(a,'booking.update',{...confirm,dispatchTenantId:b.id},'PLATFORM_INVALID_INPUT');
  const done=await call(a,'booking.update',confirm);
  assert.equal(done.booking.status,'confirmed');assert.equal(done.dispatchTenantId,a.id);
  assert.equal((await call(a,'booking.update',confirm)).alreadyApplied,true);
  assert.deepEqual((await call(a,'bookings',{bookingId:x.id})).bookings,[],'shared pending queue cannot be repurposed to read handled rows');
  const confirmation=(await toTenant(a,"select metadata from SHOP.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[x.id])).rows;
  assert.equal(confirmation.length,1);assert.equal(confirmation[0].metadata.authority,'shared');
  const sent=(await toTenant(a,"select channel,count(*)::int n from SHOP.notice_outbox where booking_id=$1 and event_key like 'frontdesk.confirmed:%' and recipient=$2 group by channel",[x.id,merchantAdmin])).rows;
  assert.ok(sent.some(row=>row.channel==='admin'&&row.n===1),JSON.stringify(sent));
  const sentText=(await toTenant(a,"select message_text from SHOP.notice_outbox where booking_id=$1 and event_key like 'frontdesk.confirmed:%' and channel='admin' and recipient=$2",[x.id,merchantAdmin])).rows[0].message_text;
  assert.match(sentText,/含商家 A 暖身 10 分鐘/);
  assert.doesNotMatch(sentText,/商家 A 之後改名/);

  // Exercise the adopted-source wrapper against the same real pending data and
  // reviewed transaction. Only the separate edit engine and the already-tested
  // merchant-source selection persistence are fixture seams in this scenario.
  await h.db.exec(`
   create table platform_private.merchant_frontdesk_shared_source(singleton boolean primary key,tenant_id uuid,version int);
   create table platform_private.merchant_frontdesk_shared_choices(tenant_id uuid primary key,source_version int);
   create function platform_private.merchant_frontdesk_shared_active(t platform_private.tenants)
    returns jsonb language sql as $$select jsonb_build_object('sourceVersion',source_version)
     from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id$$;
   create function public.platform_frontdesk_booking_edit(
    p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
   ) returns jsonb language plpgsql as $$begin
    perform public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
    return jsonb_build_object('changed',false);
   end$$;
  `);
  for(const name of ['20261205161000_shared_frontdesk_booking_edit_parity.sql','20261205161100_merchant_source_frontdesk_operations.sql','20261205161500_frontdesk_technician_workspace.sql'])await h.db.exec(sql(name));
  const sourceStaff=user('a'),sourceLogin='2010900010';
  await h.db.query(`update platform_private.tenants set module_line=jsonb_build_object('booking',jsonb_build_object('frontdesk',jsonb_build_object('enabled',true,'loginChannelId',$2::text))) where id=$1`,[a.id,sourceLogin]);
  await h.db.query(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status,permission_mode)
   values($1,$2,$3,'Source reviewer',clock_timestamp(),'approved','review')`,[a.id,sourceLogin,sourceStaff]);
  await h.db.query('insert into platform_private.merchant_frontdesk_shared_source values (true,$1,1)',[a.id]);
  const adopted=(p_action,p_body={},error,p_slug=b.slug)=>rpc('platform_merchant_source_frontdesk_request',{
   p_source:a.id,p_actor:sourceStaff,p_channel_id:sourceLogin,p_issued_at:iat(),p_slug,p_action,p_body
  },error);
  await adopted('bookings',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await h.db.query('insert into platform_private.merchant_frontdesk_shared_choices values($1,1)',[b.id]);
  // FLPItg5K: exercise the new session state against the already-installed
  // real shared and adopted-source authorization functions, not just stubs.
  for(const name of ['20261225001800_portal_idle_policy.sql','20261225002100_frontdesk_portal_idle_context.sql','20261225002300_routed_frontdesk_idle.sql'])await h.db.exec(sql(name));
  const idlePolicy={member:null,technician:null,admin:null,frontdesk:4,sharedFrontdesk:5};
  for(const [tenant,policy] of [[a,idlePolicy],[b,{...idlePolicy,sharedFrontdesk:60}]])await h.db.query('select public.platform_root_portal_idle_policy($1,$2,0,$3,$4)',[h.root,tenant.id,JSON.stringify(policy),crypto.randomUUID()]);
  const routedIdle=async(source,actor,audience,key,operation,target=null)=>h.db.transaction(async tx=>{await tx.exec('set local role service_role');return(await tx.query("select public.platform_routed_frontdesk_idle($1,$2,$3,$4,$5,'any',$6,$7) result",[source,actor,audience,iat(),target,key,operation])).rows[0].result;});
  const globalIdleKey='d'.repeat(64),sourceIdleKey='e'.repeat(64);
  assert.equal((await routedIdle(null,staff,channel,globalIdleKey,'begin')).minutes,30);
  assert.equal((await routedIdle(null,staff,channel,globalIdleKey,'select',a.slug)).minutes,5);
  await assert.rejects(routedIdle(null,staff,channel,globalIdleKey,'select',b.slug),/SHARED_FRONTDESK_STORE_FORBIDDEN/);
  assert.equal((await routedIdle(a.id,sourceStaff,sourceLogin,sourceIdleKey,'begin')).minutes,4);
  const adoptedIdle=await routedIdle(a.id,sourceStaff,sourceLogin,sourceIdleKey,'select',b.slug);assert.equal(adoptedIdle.minutes,60);assert.ok(adoptedIdle.remainingMs<=4*60000);
  assert.ok((await routedIdle(a.id,sourceStaff,sourceLogin,sourceIdleKey,'touch',b.slug)).remainingMs>=59*60000);
  await h.db.query('delete from platform_private.merchant_frontdesk_shared_choices where tenant_id=$1',[b.id]);
  assert.deepEqual(await routedIdle(a.id,sourceStaff,sourceLogin,sourceIdleKey,'check',b.slug),{active:false,revoked:true});
  await h.db.query('insert into platform_private.merchant_frontdesk_shared_choices values($1,1)',[b.id]);
  assert.equal((await routedIdle(a.id,sourceStaff,sourceLogin,sourceIdleKey,'begin')).active,false,'restored destination grant cannot revive old idle marker');

  const worker=(await toTenant(b,"insert into SHOP.booking_technicians(name) values('10號') returning id")).rows[0].id;
  await toTenant(b,'update SHOP.bookings set technician_id=$1 where id=$2',[worker,foreign.id]);
  const workTabs=await adopted('booking.technicians');
  assert.equal(workTabs.storeName,b.name);
  // Exact projection migration after the actual source wrapper; the storage
  // and choice writer are independently covered in frontdesk_default_notifications.
  await h.db.exec('alter table platform_private.merchant_frontdesk_shared_choices add column display_name text');
  const labelMigration=sql('20261205162200_shared_frontdesk_display_name.sql');
  await h.db.exec(labelMigration.slice(labelMigration.indexOf('CREATE FUNCTION platform_private.source_frontdesk_shop_label('),labelMigration.indexOf('DO $patch$')));
  await h.db.exec(sql('20261205162300_shared_frontdesk_label_workspace.sql'));
  await h.db.exec(sql('20261205162400_frontdesk_conflict_cadence.sql'));
  const policy={startStep:7,durationMin:30,durationMax:89,durationStep:2};
  const settings=(p_action,p_body={},error,actor=ownerB)=>rpc('platform_frontdesk_admin',{
   p_tenant_id:b.id,p_actor:actor,p_issued_at:iat(),p_action,p_body
  },error);
  const version=(await settings('get')).version;
  const prefs={pageTitle:'測試櫃檯',conflictCadence:policy};
  const request=preferences=>({requestId:crypto.randomUUID(),expectedVersion:version,payloadHash:'c'.repeat(64),preferences});
  await settings('preferences.save',request(prefs),'BUSINESS_FORBIDDEN|PLATFORM',sourceStaff);
  await settings('preferences.save',request({...prefs,conflictCadence:{...policy,durationStep:0}}),'PLATFORM_INVALID_INPUT');
  const saved=await settings('preferences.save',request(prefs));
  assert.deepEqual(saved.frontdesk.conflictCadence,policy);
  await settings('preferences.save',request({...prefs,conflictCadence:{...policy,durationStep:3}}),'PLATFORM_CONFLICT');
  const titleOnly=await settings('preferences.save',{...request({pageTitle:'調整抬頭'}),expectedVersion:saved.version});
  assert.deepEqual(titleOnly.frontdesk.conflictCadence,policy,'title-only update keeps the saved cadence');
  const hard=await h.db.query(`select
   platform_private.frontdesk_conflict_cadence_allows($1,791,32) as accepted,
   platform_private.frontdesk_conflict_cadence_allows($1,790,32) as wrong_clock,
   platform_private.frontdesk_conflict_cadence_allows($1,791,89) as off_grid_max,
   platform_private.frontdesk_conflict_within_hours('2027-01-01','2027-01-02 00:07',32,
    '{"work_start_time":"20:00","work_end_time":"00:30","max_end_overrun_minutes":10}') as overnight,
   platform_private.frontdesk_conflict_within_hours('2027-01-01','2027-01-02 00:07',34,
    '{"work_start_time":"20:00","work_end_time":"00:30","max_end_overrun_minutes":10}') as past_cap`,[policy]);
  assert.deepEqual(hard.rows[0],{accepted:true,wrong_clock:false,off_grid_max:false,overnight:true,past_cap:false});
  const candidate=await booking(b,plus(16),'13:00','13:30');
  const targetBody={...body(candidate,'rejected'),rejectionReason:'unrecorded_phone_booking',
   phoneRequestId:'PHONE-'+crypto.randomUUID(),startTime:'13:11',totalDurationMinutes:32};
  await adopted('booking.reject_phone',{...targetBody,startTime:'13:10'},'FRONTDESK_CONFLICT_POLICY');
  await adopted('booking.reject_phone',{...targetBody,totalDurationMinutes:89},'FRONTDESK_CONFLICT_POLICY');
  assert.equal((await toTenant(b,'select status from SHOP.bookings where id=$1',[candidate.id])).rows[0].status,'pending');
  const created=await adopted('booking.reject_phone',targetBody);
  assert.equal(created.phoneBookingStatus,'confirmed');
  assert.deepEqual((await toTenant(b,"select start_time::text as start,total_duration_minutes as duration from SHOP.bookings where id=$1",[created.phoneBookingId])).rows[0],{start:'13:11:00',duration:32});
  await settings('preferences.save',{...request({...prefs,conflictCadence:{...policy,durationStep:3}}),expectedVersion:titleOnly.version});
  assert.equal((await adopted('booking.reject_phone',targetBody)).phoneBookingId,created.phoneBookingId,'exact replay survives a policy change');
  const managerCandidate=await booking(b,plus(17),'13:00','13:30');
  const managerBody={...body(managerCandidate,'rejected'),rejectionReason:'unrecorded_phone_booking',
   startTime:'13:11',totalDurationMinutes:33};
  managerBody.phoneRequestId='PHONE-'+managerBody.requestId;
  await toTenant(b,"insert into SHOP.admins(line_user_id,display_name,role,status) values($1,'商家所有人','admin','active') on conflict(line_user_id) do nothing",[ownerB]);
  const manager=(p_body,error)=>rpc('platform_admin_reject_walkin',{
   p_tenant_id:b.id,p_actor:ownerB,p_issued_at:iat(),p_body
  },error);
  await manager({...managerBody,totalDurationMinutes:32},'FRONTDESK_CONFLICT_POLICY');
  const managerCreated=await manager(managerBody);
  assert.equal(managerCreated.phoneBookingStatus,'confirmed');
  assert.equal((await manager(managerBody)).phoneBookingId,managerCreated.phoneBookingId);

  // Only the two actual, atomically paired conflict rows receive the canonical
  // label. The original rejected member still retains their identity.
  await h.db.exec(sql('20261205162500_frontdesk_conflict_identity.sql'));
  const deskDetails=async id=>(await h.db.query(
   'select platform_private.frontdesk_booking_json($1,$2) as data',[b.runtime_schema,id])).rows[0].data;
  assert.equal((await deskDetails(candidate.id)).status,'rejected');
  assert.notEqual((await deskDetails(candidate.id)).name,'櫃檯人員預約');
  for(const id of [created.phoneBookingId,managerCreated.phoneBookingId]){
   const details=await deskDetails(id);
   assert.equal(details.name,'櫃檯人員預約');
   assert.equal(details.phone,'');
  }



  assert.equal((await adopted('booking.technicians')).storeName,b.name,'legacy choices still show the official name');
  await h.db.query('update platform_private.merchant_frontdesk_shared_choices set display_name=$2 where tenant_id=$1',[b.id,'共用櫃檯 B 分店']);
  const stores=await rpc('platform_merchant_source_frontdesk_stores',{
   p_source:a.id,p_actor:sourceStaff,p_channel_id:sourceLogin,p_issued_at:iat()
  });
  assert.deepEqual(stores.stores,[{business:b.slug,name:'共用櫃檯 B 分店'}]);
  assert.equal((await adopted('booking.technicians')).storeName,'共用櫃檯 B 分店');
  const own=await rpc('platform_frontdesk_technician_workspace',{
   p_tenant_id:a.id,p_actor:sourceStaff,p_channel_id:sourceLogin,p_issued_at:iat(),p_action:'booking.technicians',p_body:{}
  });
  assert.equal(own.storeName,a.name,'source shop is not renamed');
  assert.deepEqual(workTabs.technicians.map(x=>[x.technicianId,x.pendingCount]),[[worker,1],[null,0]]);
  const pendingForTech=await adopted('booking.technician.list',{technicianId:worker,status:'pending'});
  assert.deepEqual(pendingForTech.bookings.map(x=>x.id),[foreign.id]);
  assert.deepEqual((await adopted('booking.technician.list',{technicianId:null,status:'pending'})).bookings,[]);
  const onsite=await booking(b,plus(18),'16:00','16:30');
  await toTenant(b,`with person as (
    insert into SHOP.booking_participants(booking_id,position,technician_id)
     values($1,1,null) on conflict(booking_id,position) do update set technician_id=null returning id)
    insert into SHOP.booking_participant_reservations(participant_id,booking_id,technician_id,booking_date,start_time,end_time,is_active)
    select person.id,bk.id,$2,bk.booking_date,bk.start_time,bk.end_time,true
    from person cross join SHOP.bookings bk where bk.id=$1`,[onsite.id,worker]);
  assert.ok((await adopted('booking.technician.list',{technicianId:worker,status:'pending'})).bookings.some(x=>x.id===onsite.id),
    'baseline groups an onsite booking under the temporary roster hold');
  await h.db.exec(sql('20261205163172_frontdesk_onsite_booking_workspace.sql'));
  assert.ok((await adopted('booking.technician.list',{technicianId:null,status:'pending'})).bookings.some(x=>x.id===onsite.id));
  assert.ok(!(await adopted('booking.technician.list',{technicianId:worker,status:'pending'})).bookings.some(x=>x.id===onsite.id));
  assert.deepEqual((await adopted('booking.technicians')).technicians.map(x=>[x.technicianId,x.pendingCount]),[[worker,1],[null,1]]);
  await toTenant(b,'delete from SHOP.bookings where id=$1',[onsite.id]);
  assert.deepEqual((await adopted('booking.technician.list',{technicianId:worker,status:'confirmed'})).bookings,[]);
  await adopted('booking.technician.list',{status:'pending'},'PLATFORM_INVALID_INPUT');
  await adopted('booking.technician.list',{technicianId:null,status:'rejected'},'PLATFORM_INVALID_INPUT');
  await adopted('booking.technicians',{},'SHARED_FRONTDESK_STORE_FORBIDDEN',a.slug);
  const worker2=(await toTenant(b,"insert into SHOP.booking_technicians(name) values('12號') returning id")).rows[0].id;
  await toTenant(b,'update SHOP.booking_settings set max_party_size=2');
  await toTenant(b,"update SHOP.members set status='active',membership_status='active',is_test_account=true where id=$1",[service.get(b.id).member]);
  const group=(await toTenant(b,"select (SHOP.create_group_booking_request_v2($1,$2,$3,'15:00',$4,'')).id id",[
   'TEAM-'+crypto.randomUUID(),service.get(b.id).member,plus(12),
   [{technicianId:worker,items:[{serviceId:service.get(b.id).serviceId,quantity:1}]},
    {technicianId:worker2,items:[{serviceId:service.get(b.id).serviceId,quantity:1}]}],
  ])).rows[0].id;
  await h.db.exec(sql('20261205164440_frontdesk_status_tabs.sql'));
  await toTenant(b,`insert into SHOP.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result)
    values('synthetic','member','BOOKING_UPDATED','booking',$1,'success')`,[group]);
  const statusRoster=(await adopted('booking.technicians')).technicians;
  assert.deepEqual(statusRoster.map(k=>[k.technicianId,k.newCount,k.modificationCount,k.confirmedCount])
    .filter(k=>k[0]),[[worker,1,1,0],[worker2,0,1,0]]);
  const listStatus=async(tech,status)=>(await adopted('booking.technician.list',{technicianId:tech,status})).bookings.map(x=>x.id);
  assert.deepEqual(await listStatus(worker,'new'),[foreign.id]);
  assert.deepEqual(await listStatus(worker,'modification'),[group]);
  assert.deepEqual(await listStatus(worker2,'new'),[]);
  assert.deepEqual(await listStatus(worker2,'modification'),[group]);
  const unassigned=statusRoster.find(k=>k.technicianId===null);
  assert.equal((await listStatus(null,'confirmed')).length,unassigned.confirmedCount);
  const distribution=new Map((await adopted('booking.technicians')).technicians.map(x=>[x.technicianId,x.pendingCount]));
  assert.deepEqual([distribution.get(worker),distribution.get(worker2)],[2,1],'a team appointment counts once for each assigned technician');
  assert.deepEqual((await adopted('booking.technician.list',{technicianId:worker2,status:'pending'})).bookings.map(x=>x.id),[group]);
  assert.deepEqual((await adopted('booking.technician.list',{technicianId:worker,status:'pending',bookingId:group})).bookings.map(x=>x.id),[group]);

  // AC-FD-VIEW-GRANTS-003: an approved source reviewer keeps new bookings
  // across adopted stores, but delegated visibility follows that same reviewer.
  // Install just the actual storage contract here: the unrelated admin-writer
  // migration dependencies are exercised by frontdesk_api.cjs.
  const fields=sql('20261215134500_frontdesk_booking_view_grants.sql');
  await h.db.exec(fields.slice(0,fields.indexOf('do $install_staff_views$')));
  await h.db.exec(sql('20261215142500_frontdesk_booking_view_workspace.sql'));
  await h.db.exec(sql('20261215144500_frontdesk_booking_view_legacy.sql'));
  await h.db.exec(sql('20261215145000_frontdesk_booking_view_confirm.sql'));
  await h.db.exec(sql('20261215151500_frontdesk_booking_view_history.sql'));
  await h.db.exec(sql('20261215155700_frontdesk_booking_view_sync.sql'));
  const editGrant=sql('20270101153400_frontdesk_booking_edit_grant.sql');
  await h.db.exec(editGrant.split('do $staff_edit$')[0]);
  await h.db.exec(editGrant.split('end $staff_edit$;')[1].split('create or replace function platform_private.frontdesk_booking_edit_for_reviewer')[0]);
  await h.db.exec('do $local_probe$'+editGrant.split('do $local_probe$')[1].split('do $edit_hint$')[0]);
  const setModificationGrant=allowed=>h.db.query(
   'update platform_private.frontdesk_staff set allow_modification_review=$1 where tenant_id=$2 and login_channel_id=$3 and line_user_id=$4',
   [allowed,a.id,sourceLogin,sourceStaff]);
  await setModificationGrant(false);
  try{
   const restricted=await adopted('booking.technicians');
   assert.equal(restricted.bookingViews?.allowModificationReview,false);
   assert.deepEqual(restricted.technicians.filter(k=>k.technicianId).map(k=>[k.technicianId,k.pendingCount,k.modificationCount]),[[worker,1,0],[worker2,0,0]]);
   assert.deepEqual(await listStatus(worker,'new'),[foreign.id]);
   assert.deepEqual(await listStatus(worker,'pending'),[foreign.id]);
   assert.deepEqual((await adopted('booking.technician.list',{technicianId:worker,status:'pending',bookingId:group})).bookings,[]);
   assert.deepEqual(await listStatus(worker,'modification'),[]);
  }finally{
   await setModificationGrant(true);
  }
  assert.deepEqual(await listStatus(worker,'modification'),[group]);

  // AC-FD-VIEW-GRANTS-004: the existing queue and direct-link entry points
  // use the same capabilities as technician tabs for this approved reviewer.
  const ownLegacy=(p_action,p_body={})=>rpc('platform_frontdesk_request',{
   p_tenant_id:a.id,p_actor:sourceStaff,p_channel_id:sourceLogin,p_issued_at:iat(),p_action,p_body
  });
  const track=(rows,id)=>rows.some(row=>row.id===id);
  const legacyAudit=(await toTenant(a,`insert into SHOP.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result)
    values('synthetic','member','BOOKING_UPDATED','booking',$1,'success') returning id`,[z.id])).rows[0].id;
  assert.ok(track((await ownLegacy('bookings')).bookings,z.id));
  assert.ok(track((await adopted('bookings')).bookings,group));
  assert.ok(track((await ownLegacy('bookings',{bookingId:x.id})).bookings,x.id));
  await setModificationGrant(false);
  try{
   const expectedScope={allowConfirmedBookings:true,allowModificationReview:false,allowBookingEdit:true};
   await h.db.query('update platform_private.frontdesk_staff set allow_booking_edit=false where tenant_id=$1 and line_user_id=$2',[a.id,sourceStaff]);
   for(const read of [ownLegacy,adopted])assert.deepEqual((await read('sync.status')).bookingViews,{...expectedScope,allowBookingEdit:false});
   assert.equal((await adopted('booking.technicians')).bookingViews.allowBookingEdit,false);
   await h.db.query('update platform_private.frontdesk_staff set allow_booking_edit=true where tenant_id=$1 and line_user_id=$2',[a.id,sourceStaff]);
   assert.deepEqual((await ownLegacy('sync.status')).bookingViews,expectedScope);
   assert.deepEqual((await adopted('sync.status')).bookingViews,expectedScope);
   assert.ok(!track((await ownLegacy('bookings')).bookings,z.id));
   assert.deepEqual((await ownLegacy('bookings',{bookingId:z.id})).bookings,[]);
   assert.ok(track((await ownLegacy('bookings')).bookings,y.id),'normal pending is still authorized');
   assert.ok(track((await ownLegacy('bookings',{bookingId:x.id})).bookings,x.id),'confirmed access is independent');
   assert.ok(!track((await adopted('bookings')).bookings,group));
   assert.deepEqual((await adopted('bookings',{bookingId:group})).bookings,[]);
   assert.ok(track((await adopted('bookings')).bookings,foreign.id));
  }finally{
   await setModificationGrant(true);
  }
  const setConfirmedGrant=allowed=>h.db.query(
   'update platform_private.frontdesk_staff set allow_confirmed_bookings=$1 where tenant_id=$2 and login_channel_id=$3 and line_user_id=$4',
   [allowed,a.id,sourceLogin,sourceStaff]);
  await setConfirmedGrant(false);
  try{
   assert.deepEqual((await ownLegacy('bookings',{bookingId:x.id})).bookings,[]);
   assert.ok(track((await ownLegacy('bookings',{bookingId:z.id})).bookings,z.id),'modification access is independent');
  }finally{
   await setConfirmedGrant(true);
   await toTenant(a,'delete from SHOP.booking_audit_events where id=$1',[legacyAudit]);
  }

  // AC-FD-VIEW-GRANTS-006: existing conflict history keeps its original
  // rejection but does not disclose the paired confirmed booking after revoke.
  const ownConflict=await booking(a,plus(21),'13:00','13:30');
  const ownConflictBody={...body(ownConflict,'rejected'),rejectionReason:'unrecorded_phone_booking',
   phoneRequestId:'PHONE-'+crypto.randomUUID(),startTime:'13:10',totalDurationMinutes:30};
  const ownPaired=await ownLegacy('booking.reject_phone',ownConflictBody);
  const historyFor=async(read,id)=>(await read('history',{bookingId:id})).items.find(x=>x.booking?.id===id);
  assert.equal((await historyFor(ownLegacy,ownConflict.id)).phoneBooking.id,ownPaired.phoneBookingId);
  assert.equal((await historyFor(adopted,candidate.id)).phoneBooking.id,created.phoneBookingId);
  await setConfirmedGrant(false);
  try{
   assert.equal((await historyFor(ownLegacy,ownConflict.id)).phoneBooking,null);
   assert.equal((await historyFor(adopted,candidate.id)).phoneBooking,null);
  }finally{
   await setConfirmedGrant(true);
  }
  assert.equal((await historyFor(adopted,candidate.id)).phoneBooking.id,created.phoneBookingId);

  // AC-FD-VIEW-GRANTS-005: denying the modification queue fences review
  // transactions and the stored result of a review made before revocation.
  const markModification=(tenant,id)=>toTenant(tenant,`insert into SHOP.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result)
    values('synthetic','member','BOOKING_UPDATED','booking',$1,'success') returning id`,[id]);
  const sameStoreReplay=await booking(a,plus(19),'12:00','12:30');
  const adoptedReplay=await booking(b,plus(19),'12:00','12:30');
  await markModification(a,sameStoreReplay.id);
  await markModification(b,adoptedReplay.id);
  const ownReplayBody=body(sameStoreReplay,'confirmed'),adoptedReplayBody=body(adoptedReplay,'confirmed');
  assert.equal((await ownLegacy('booking.update',ownReplayBody)).booking.reviewKind,'modification');
  assert.equal((await adopted('booking.update',adoptedReplayBody)).booking.reviewKind,'modification');
  await markModification(a,z.id).then(async r=>{
   await setModificationGrant(false);
   try{
    const refreshVersion=async(tenant,id)=>(await toTenant(tenant,
     'select id,updated_at::text version from SHOP.bookings where id=$1',[id])).rows[0];
    await assert.rejects(ownLegacy('booking.update',body(await refreshVersion(a,z.id),'confirmed')),/FRONTDESK_BOOKING_VIEW_FORBIDDEN/);
    await adopted('booking.update',body(await refreshVersion(b,group),'confirmed'),'FRONTDESK_BOOKING_VIEW_FORBIDDEN');
    await assert.rejects(ownLegacy('booking.update',ownReplayBody),/FRONTDESK_BOOKING_VIEW_FORBIDDEN/);
    await adopted('booking.update',adoptedReplayBody,'FRONTDESK_BOOKING_VIEW_FORBIDDEN');
    const rejectBody=row=>({...body(row,'rejected'),rejectionReason:'custom_00000000-0000-4000-8000-000000000001'});
    await rpc('platform_frontdesk_rejection_request',{
     p_tenant_id:a.id,p_actor:sourceStaff,p_channel_id:sourceLogin,p_issued_at:iat(),p_action:'booking.update',
     p_body:rejectBody(await refreshVersion(a,z.id))
    },'FRONTDESK_BOOKING_VIEW_FORBIDDEN');
    await adopted('booking.update',rejectBody(await refreshVersion(b,group)),'FRONTDESK_BOOKING_VIEW_FORBIDDEN');
    assert.equal((await toTenant(a,'select status from SHOP.bookings where id=$1',[z.id])).rows[0].status,'pending');
    assert.equal((await toTenant(b,'select status from SHOP.bookings where id=$1',[group])).rows[0].status,'pending');
   }finally{
    await setModificationGrant(true);
    await toTenant(a,'delete from SHOP.booking_audit_events where id=$1',[r.rows[0].id]);
   }
  });

  assert.deepEqual((await adopted('bookings',{date:day})).bookings.map(x=>x.id),[foreign.id]);
  assert.deepEqual((await adopted('bookings',{bookingId:x.id})).bookings,[]);
  assert.equal((await adopted('booking.edit.options',{bookingId:foreign.id})).changed,false);
  await h.db.exec("select platform_private.patch_store_service_notice('platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure);");
  await toTenant(b,'update SHOP.members set is_test_account=false where id=$1',[service.get(b.id).member]);
  await toTenant(b,"update SHOP.booking_services set title='商家 B 暖身' where id=$1",[storeService]);
  const confirmedFromSource=await booking(b,plus(10),'13:00','13:30');
  await toTenant(b,"update SHOP.booking_services set title='商家 B 之後改名' where id=$1",[storeService]);
  const sourceDone=await adopted('booking.update',body(confirmedFromSource,'confirmed'));
  assert.equal(sourceDone.booking.status,'confirmed');
  assert.equal(sourceDone.dispatchTenantId,b.id);
  const sourceNotice=(await toTenant(b,"select message_text from SHOP.notice_outbox where booking_id=$1 and event_key like 'frontdesk.confirmed:%' and channel='admin' and recipient=$2",[confirmedFromSource.id,merchantAdmin])).rows[0].message_text;
  assert.match(sourceNotice,/含商家 B 暖身 10 分鐘/);
  assert.doesNotMatch(sourceNotice,/商家 A|商家 B 之後改名/);
  const refusedFromSource=await booking(b,plus(11),'14:00','14:30');
  const sourceRejected=await adopted('booking.update',{...body(refusedFromSource,'rejected'),rejectionReason:'technician_leave'});
  assert.equal(sourceRejected.booking.status,'rejected');
  const rejection=(await h.db.query('select platform_private.frontdesk_rejection_store_filtered_json($1,$2) as details',
   [b.runtime_schema,refusedFromSource.id])).rows[0].details;
  assert.equal(rejection.status,'rejected');
  assert.deepEqual(rejection.services,[{title:'測試',quantity:1}]);
  assert.doesNotMatch(JSON.stringify(rejection),/商家 B 之後改名/);
  await toTenant(b,'update SHOP.members set is_test_account=true where id=$1',[service.get(b.id).member]);
  await h.db.query("update platform_private.frontdesk_staff set permission_mode='notify_only' where tenant_id=$1 and line_user_id=$2",[a.id,sourceStaff]);
  await adopted('bookings',{},'FRONTDESK_REVIEW_REQUIRED');
  await h.db.query("update platform_private.frontdesk_staff set permission_mode='review' where tenant_id=$1 and line_user_id=$2",[a.id,sourceStaff]);
  await h.db.query('delete from platform_private.merchant_frontdesk_shared_choices where tenant_id=$1',[b.id]);
  await adopted('bookings',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');

  const preset=(await root('get')).rejectionPolicy;
  preset.reasons.find(r=>r.id==='technician_leave').label='共用櫃檯的普通拒絕';
  await mutate('rejection-policy.save',{rejectionPolicy:preset});
  await mutate('store.save',{...aPolicy,allowConfirm:false,allowReject:true});
  const deny=body(y,'rejected');
  await call(a,'booking.update',{...deny,rejectionReason:'technician_leave',rejectionReasonLabel:'forged'},'PLATFORM_INVALID_INPUT');
  assert.equal((await call(a,'bookings',{date:day})).rejectionSettings.reasons[0].label,'共用櫃檯的普通拒絕');
  const reject=await call(a,'booking.update',{...deny,rejectionReason:'technician_leave'});
  assert.equal(reject.booking.rejectionReasonLabel,'共用櫃檯的普通拒絕');
  const pair={...body(z,'rejected'),rejectionReason:'unrecorded_phone_booking',
   phoneRequestId:'PHONE-'+crypto.randomUUID(),startTime:'13:10',totalDurationMinutes:30};
  await call(a,'booking.reject_phone',pair,'SHARED_FRONTDESK_STORE_FORBIDDEN');
  assert.equal((await toTenant(a,'select status from SHOP.bookings where id=$1',[z.id])).rows[0].status,'pending');
  await mutate('store.save',{...aPolicy,allowReject:true});
  const prior=new Date().toISOString();
  await call(a,'booking.reject_phone',{...pair,startTime:'12:00'},'FRONTDESK_NOT_OVERLAPPING');
  assert.equal((await toTenant(a,'select status from SHOP.bookings where id=$1',[z.id])).rows[0].status,'pending');
  const paired=await call(a,'booking.reject_phone',pair);
  assert.equal(paired.booking.status,'rejected');assert.equal(paired.phoneBookingStatus,'confirmed');
  assert.equal((await call(a,'booking.reject_phone',pair)).phoneBookingId,paired.phoneBookingId);
  assert.equal((await call(a,'history',{bookingId:z.id})).items[0].booking.id,z.id);
  await consent(a,owner,false);
  await call(a,'booking.reject_phone',pair,'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await consent(a,owner,true);
  await call(a,'booking.reject_phone',pair,'SHARED_FRONTDESK_AUTH_INVALID',prior);
  assert.equal((await toTenant(b,'select status from SHOP.bookings where id=$1',[foreign.id])).rows[0].status,'pending');
  const ordinary=await booking(b,plus(18),'13:00','13:30');
  await assert.rejects(toTenant(b,"update SHOP.bookings set start_time='13:11',end_time='13:41' where id=$1",[ordinary.id]),/bookings_start_boundary_check/);
 }finally{await h.db.close();}
});
