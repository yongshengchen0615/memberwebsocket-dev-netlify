const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const owner='U'+'2'.repeat(32),staff='U'+'4'.repeat(32),other='U'+'5'.repeat(32),channel='2010999999';
const migration=()=>fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261118122150_frontdesk_booking_access.sql'),'utf8');
test('frontdesk: tenant-scoped applications, modes, revocation, outbox, transitions, idempotency and RLS',async()=>{
 const h=await fixture({beforeWebhookMigration:true});try{
  const t=await h.approve(owner,'desk-shop');
  // The historical base fixture predates the per-person notes migration.
  // Production tenants already carry this column; model it in isolated PGlite.
  await h.db.exec('alter table '+t.runtime_schema+".booking_participants add column if not exists member_note text not null default ''");
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261026050904_line_webhook.sql'),'utf8'));
  await h.db.exec(migration());
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261118190000_frontdesk_safeupdate_projection.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261119150000_frontdesk_independent_feature_grant.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261120114500_frontdesk_line_booking_details.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261120143000_frontdesk_sync_admin_confirmation.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261120170000_frontdesk_confirm_line_individual_totals.sql'),'utf8'));
  const sourceDir=path.join(__dirname,'../../supabase/migrations');
  const labelMigration=fs.readdirSync(sourceDir).find(name=>name.endsWith('_booking_store_service_notice_name.sql'));
  if (labelMigration) {
   const settingsSource=fs.readFileSync(path.join(sourceDir,'20261210222057_booking_store_service_name.sql'),'utf8');
   const noticeSource=fs.readFileSync(path.join(sourceDir,labelMigration),'utf8');
   await h.db.exec(settingsSource.slice(0,settingsSource.indexOf('CREATE FUNCTION public.save_booking_shared_settings_v13')));
   await h.db.exec(noticeSource.slice(0,noticeSource.indexOf('-- Install the verified functions')));
   await h.db.exec(`select platform_private.patch_store_service_notice('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
      select platform_private.patch_store_service_notice('${t.runtime_schema}.notice_enqueue()'::regprocedure);`);
  }
  await assert.rejects(h.db.query('select public.platform_frontdesk_context($1)',['desk-shop']),/FRONTDESK_UNAVAILABLE/);
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const call=async(name,args)=>(await h.db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).rows[0].result;
  const now=()=>new Date().toISOString();
  const admin=(action,body={})=>call('platform_frontdesk_admin',[owner,t.id,now(),action,{requestId:crypto.randomUUID(),payloadHash:'a'.repeat(64),...body}]);
  const req=(action,body={},actor=staff,tid=t.id,aud=channel)=>call('platform_frontdesk_request',[tid,actor,aud,now(),action,action==='apply'?{verifiedMessagingChannelId:'2010888888',verifiedConfigRevision:2,...body}:body]);
  const config={loginChannelId:channel,liffId:channel+'-desk',messagingChannelId:'2010888888',oaId:'@desk',enabled:true,expectedVersion:1,envelope:{version:1,iv:'a'.repeat(16),data:'b'.repeat(48)}};
  await admin('settings.save',config);
  assert.equal((await call('platform_frontdesk_context',['desk-shop'])).frontdesk.loginChannelId,channel);
  await assert.rejects(req('apply',{},staff,t.id,'2010000000'),/FRONTDESK_AUTH_INVALID/);
  await req('apply',{displayName:'櫃檯 A',oaVerified:true});await req('apply',{displayName:'重複',oaVerified:true});
  let people=(await admin('get')).staff;assert.equal(people.length,1);assert.equal(people[0].status,'pending');
  await assert.rejects(req('bookings'),/FRONTDESK_REVIEW_REQUIRED/);
  await admin('staff.save',{staffId:people[0].id,expectedVersion:people[0].version,status:'approved',permissionMode:'notify_only'});
  assert.equal((await req('bootstrap')).staff.permissionMode,'notify_only');
  await assert.rejects(req('bookings'),/FRONTDESK_REVIEW_REQUIRED/);
  await assert.rejects(req('sync.status'),/FRONTDESK_REVIEW_REQUIRED/,'notify-only staff cannot request private revision');
  people=(await admin('get')).staff;await admin('staff.save',{staffId:people[0].id,expectedVersion:people[0].version,status:'approved',permissionMode:'review'});
  const s=t.runtime_schema,q=async(sql,args=[])=>(await h.db.query(sql.replaceAll('S.',s+'.'),args)).rows;
  await q("update S.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
  const m=(await q("insert into S.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)values($1,'FD-M','ABCD123456','active','active',true)returning id",['U'+'3'.repeat(32)]))[0].id;
  await q("update S.members set is_test_account=false,surname='王',salutation='ms',display_name='不是預約名' where id=$1",[m]);
  await q("insert into S.booking_service_types(name)values('FD')");
  const svc=(await q("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)values('FD service',30,100,'FD',$1)returning id",[owner]))[0].id;
  const make=async(time='10:00')=>(await q('select (S.create_group_booking_request_v2($1,$2,current_date+3,$4::time,$3,\'\')).id id',['FD-'+crypto.randomUUID(),m,[{technicianId:null,items:[{serviceId:svc,quantity:1}]}],time]))[0].id;
  const revision=Number((await req('sync.status')).revision);
  const b=await make(),rows=await q('select * from S.notice_outbox where booking_id=$1',[b]);
  const afterRevision=Number((await req('sync.status')).revision);
  assert.ok(afterRevision>revision,'new bookings must advance the private revision');
  assert.equal(rows.filter(x=>x.channel==='frontdesk').length,1);assert.equal(rows.find(x=>x.channel==='frontdesk').message_text,rows.find(x=>x.channel==='admin').message_text);
  await h.db.exec('begin');await q("update S.bookings set member_note='會員變更測試' where id=$1",[b]);
  await q("insert into S.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)values($1,'member','BOOKING_UPDATED','booking',$2,'success','{}')",['U'+'3'.repeat(32),b]);await h.db.exec('commit');
  const modified=await q("select * from S.notice_outbox where booking_id=$1 and coalesce_key is not null",[b]);assert.equal(modified.filter(x=>x.channel==='frontdesk').length,1);assert.equal(modified.find(x=>x.channel==='frontdesk').message_text,modified.find(x=>x.channel==='admin').message_text);
  const bookings=await req('bookings');assert.equal(bookings.bookings.length,1);assert.equal(bookings.bookings[0].id,b);
  assert.equal(bookings.bookings[0].startTime,'10:00','project the LINE booking start clock');
  assert.equal(bookings.bookings[0].participants.length,1,'include the same person entries as LINE');
  assert.equal(bookings.bookings[0].participants[0].services[0].title,'FD service');
  assert.equal(bookings.bookings[0].participants[0].technician,'現場安排');
  assert.equal(bookings.bookings[0].participants[0].position,1);
  await q("update S.booking_participants set member_note='第一位測試備註' where booking_id=$1 and position=1",[b]);
  const noted=await req('bookings');
  assert.equal(noted.bookings[0].participants[0].note,'第一位測試備註','show the same per-person note as LINE');
  // Changing the catalogue after booking must not change historical quote snapshots.
  await q('update S.booking_services set duration_minutes=120,price_amount=900 where id=$1',[svc]);
  const body={bookingId:b,expectedUpdatedAt:bookings.bookings[0].updatedAt,status:'confirmed',requestId:crypto.randomUUID()};
  const applied=await req('booking.update',body);assert.equal(applied.booking.status,'confirmed');assert.equal((await req('booking.update',body)).alreadyApplied,true);
  const confirmationNotices=await q("select * from S.notice_outbox where booking_id=$1 and event_key=$2 and channel='admin'",[b,'frontdesk.confirmed:'+body.requestId]);
  assert.equal(confirmationNotices.length,1,'confirmed frontdesk reservation creates one administrator notification');
  assert.match(confirmationNotices[0].message_text,/^【櫃檯確認預約】/);
  assert.match(confirmationNotices[0].message_text,/預約人：王小姐\n/);
  assert.doesNotMatch(confirmationNotices[0].message_text,/不是預約名/);
  assert.match(confirmationNotices[0].message_text,/預約日期：/);
  assert.match(confirmationNotices[0].message_text,/預約項目：FD service/);
  // The original LINE notification includes an additional 10-minute store-service item.
  // Match the original confirmed booking duration contract rather than omitting it.
  assert.match(rows.find(x=>x.channel==='admin').message_text,/個別時間：40 分鐘（含店內服務 10 分鐘）/);
  assert.match(confirmationNotices[0].message_text,/個別時間：40 分鐘（含店內服務 10 分鐘）/);
  assert.match(confirmationNotices[0].message_text,/個別金額：NT\$100/);
  assert.doesNotMatch(confirmationNotices[0].message_text,/個別(?:時間|金額)：\s*-/,'known item snapshot must not render dash placeholders');
  assert.match(confirmationNotices[0].message_text,/個別備註：第一位測試備註/);
  // New names are captured on booking; a later rename never rewrites its LINE details.
  const storeId='00000000-0000-4000-8000-000000000010';
  await q("update S.booking_services set title='到店暖身' where id=$1",[storeId]);
  const renamed=await make('12:00');
  assert.equal((await q('select service_title from S.booking_items where booking_id=$1 and service_id=$2',[renamed,storeId]))[0].service_title,'到店暖身');
  const pendingName=(await q("select message_text from S.notice_outbox where booking_id=$1 and channel='admin'",[renamed]))[0].message_text;
  assert.match(pendingName,/含到店暖身 10 分鐘/);
  await q("update S.booking_services set title='下次使用的名字' where id=$1",[storeId]);
  const picked=(await req('bookings')).bookings.find(row=>row.id===renamed);
  const renameCheck={bookingId:renamed,expectedUpdatedAt:picked.updatedAt,status:'confirmed',requestId:crypto.randomUUID()};
  await req('booking.update',renameCheck);
  const savedName=(await q("select message_text from S.notice_outbox where booking_id=$1 and event_key=$2 and channel='admin'",[renamed,'frontdesk.confirmed:'+renameCheck.requestId]))[0].message_text;
  assert.match(savedName,/含到店暖身 10 分鐘/);
  assert.doesNotMatch(savedName,/下次使用的名字/);
  await assert.rejects(req('booking.update',{...body,status:'rejected'}),/FRONTDESK_REQUEST_CONFLICT/);
  await assert.rejects(req('booking.update',{...body,requestId:crypto.randomUUID(),expectedUpdatedAt:applied.booking.updatedAt,status:'rejected'}),/BOOKING_CONFLICT/);
  assert.equal((await q('select confirmed_by from S.bookings where id=$1',[b]))[0].confirmed_by,staff);
  const cancellation=await make();await q('update S.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1',[cancellation,'U'+'3'.repeat(32)]);
  const cancellationBefore=(await q('select * from S.bookings where id=$1',[cancellation]))[0];
  const notices=await q("select * from S.notice_outbox where booking_id=$1 and event_key like '%:cancellation_requested:%'",[cancellation]);assert.equal(notices.filter(x=>x.channel==='frontdesk').length,1);assert.equal(notices.find(x=>x.channel==='frontdesk').message_text,notices.find(x=>x.channel==='admin').message_text);
  await assert.rejects(req('booking.update',{bookingId:cancellation,status:'rejected',expectedUpdatedAt:cancellationBefore.updated_at,requestId:crypto.randomUUID()}),/BOOKING_CANCELLATION_PENDING/);assert.deepEqual((await q('select * from S.bookings where id=$1',[cancellation]))[0],cancellationBefore);
  assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and channel='member'",[b]))[0].n,1);
  await q("insert into S.admins(line_user_id,display_name,role,status) values($1,'second admin','admin','active')",[other]);
  const multiple=await make();assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and channel='frontdesk'",[multiple]))[0].n,1);
  await q("update S.admins set status='pending'");
  const noAdmin=await make(),solo=await q('select * from S.notice_outbox where booking_id=$1',[noAdmin]);assert.equal(solo.length,1);assert.equal(solo[0].channel,'frontdesk');
  const before=(await q('select updated_at from S.bookings where id=$1',[noAdmin]))[0].updated_at;
  const rejected=await req('booking.update',{bookingId:noAdmin,status:'rejected',expectedUpdatedAt:before,requestId:crypto.randomUUID()});assert.equal(rejected.booking.status,'rejected');
  const rejectedMember=await q("select message_text from S.notice_outbox where booking_id=$1 and channel='member'",[noAdmin]);
  assert.equal(rejectedMember.length,1);
  assert.match(rejectedMember[0].message_text,/預約人：王小姐\n/);
  assert.doesNotMatch(rejectedMember[0].message_text,/不是預約名/);
  const foreign=await h.approve(other,'foreign-desk');await assert.rejects(req('bookings',{},staff,foreign.id),/FRONTDESK_/);
  await assert.rejects(call('platform_frontdesk_admin',[other,t.id,now(),'get',{}]),/PLATFORM_/);
  people=(await admin('get')).staff;await admin('staff.save',{staffId:people[0].id,expectedVersion:people[0].version,status:'approved',permissionMode:'notify_only'});
  await assert.rejects(req('booking.update',{...body,requestId:crypto.randomUUID()}),/FRONTDESK_REVIEW_REQUIRED/);
  const queued=(await q("select id from S.notice_outbox where channel='frontdesk' and status in ('pending','sending')")).map(x=>x.id);assert.ok(queued.length>0);
  people=(await admin('get')).staff;await admin('staff.save',{staffId:people[0].id,expectedVersion:people[0].version,status:'suspended',permissionMode:'notify_only'});
  assert.equal((await call('platform_frontdesk_delivery',[t.id,staff])).allowed,false);
  people=(await admin('get')).staff;await admin('staff.save',{staffId:people[0].id,expectedVersion:people[0].version,status:'approved',permissionMode:'notify_only'});
  assert.equal((await call('platform_frontdesk_delivery',[t.id,staff])).allowed,true);
  for(const id of queued)assert.equal((await q('select status from S.notice_outbox where id=$1',[id]))[0].status,'skipped','revocation is terminal even if reapproved before claim');
  const newBooking=await make();assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and channel='frontdesk' and status='pending'",[newBooking]))[0].n,1);
  const beforeTenant=(await h.db.query('select * from platform_private.tenants where id=$1',[t.id])).rows[0];
  for(const [change,restore] of [
   ["update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1","update platform_private.tenants set features=jsonb_set(features,'{booking}','true') where id=$1"],
   ["update platform_private.tenants set status='suspended' where id=$1","update platform_private.tenants set status='active' where id=$1"],
   ["update platform_private.tenants set expires_at=now()-interval '1 day' where id=$1",null],
  ]){await h.db.query(change,[t.id]);await assert.rejects(req('bootstrap'),/FRONTDESK_UNAVAILABLE/);assert.equal((await call('platform_frontdesk_delivery',[t.id,staff])).allowed,false);if(restore)await h.db.query(restore,[t.id]);else await h.db.query('update platform_private.tenants set expires_at=$2 where id=$1',[t.id,beforeTenant.expires_at]);}
  // The super-admin revokes frontdesk independently of booking, atomically
  // draining old notifications while keeping unrelated booking access.
  const oldIssued=now(),beforeGrant=(await h.db.query('select version,features from platform_private.tenants where id=$1',[t.id])).rows[0];
  await call('platform_update_tenant_features',[h.root,t.id,beforeGrant.version,{...beforeGrant.features,frontdesk:false},crypto.randomUUID(),'a'.repeat(64)]);
  await assert.rejects(req('bootstrap'),/FRONTDESK_UNAVAILABLE/);
  assert.equal((await call('platform_frontdesk_delivery',[t.id,staff])).allowed,false);
  assert.equal((await q("select count(*)::int n from S.frontdesk_notice_recipients"))[0].n,0);
  assert.equal((await q("select count(*)::int n from S.notice_outbox where channel='frontdesk' and status in ('pending','sending')"))[0].n,0);
  const disabledGrant=(await h.db.query('select version,features from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(disabledGrant.features.booking,true);
  await call('platform_update_tenant_features',[h.root,t.id,disabledGrant.version,{...disabledGrant.features,frontdesk:true},crypto.randomUUID(),'b'.repeat(64)]);
  await assert.rejects(call('platform_frontdesk_request',[t.id,staff,channel,oldIssued,'bootstrap',{}]),/FRONTDESK_AUTH_INVALID/);
  assert.equal((await call('platform_frontdesk_delivery',[t.id,staff])).allowed,true);
    for(const role of ['anon','authenticated']){await h.db.exec('set role '+role);await assert.rejects(call('platform_frontdesk_request',[t.id,staff,channel,now(),'bootstrap',{}]),/permission denied/);await h.db.exec('reset role');}
  assert.equal(JSON.stringify(await admin('get')).includes('envelope'),false);
 }finally{await h.db.close();}
});

test('AC-FD-IDLE: server expiry is absolute at 30 minutes of inactivity, not polling, and bound to LINE identity and channel',async()=>{
 const {PGlite}=require('@electric-sql/pglite');
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private;');
  await db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261205164485_frontdesk_browser_idle_sessions.sql'),'utf8'));
  const call=async(action,actor=staff,loginChannel=channel,key='a'.repeat(64))=>
    (await db.query('select public.platform_frontdesk_browser_idle_session($1,$2,$3,$4) value',[key,actor,loginChannel,action])).rows[0].value;
  assert.equal(await call('begin'),true);
  assert.equal(await call('check'),true);
  assert.equal(await call('check',other),false);
  assert.equal(await call('check',staff,'2010123456'),false);
  assert.equal(await call('touch',other),false);
  await db.query("update platform_private.frontdesk_browser_idle_sessions set last_activity_at=clock_timestamp()-interval '29 minutes 57 seconds'");
  assert.equal(await call('check'),true);
  assert.equal(await call('begin'),true,'same active identity can retry a lost bootstrap response');
  assert.equal(await call('begin',other),false);
  assert.equal(await call('begin',staff,'2010123456'),false);
  assert.ok((await db.query("select last_activity_at < clock_timestamp()-interval '29 minutes' unchanged from platform_private.frontdesk_browser_idle_sessions")).rows[0].unchanged);
  assert.equal(await call('touch'),true);
  assert.ok((await db.query("select last_activity_at > clock_timestamp()-interval '30 seconds' advanced from platform_private.frontdesk_browser_idle_sessions")).rows[0].advanced);
  await db.query("update platform_private.frontdesk_browser_idle_sessions set last_activity_at=clock_timestamp()-interval '30 minutes'");
  assert.equal(await call('check'),false);
  assert.equal(await call('touch'),false);
  assert.equal(await call('begin'),false,'elapsed session cannot be restarted with the same key');
  assert.equal(await call('begin',staff,channel,'b'.repeat(64)),true);
  assert.equal(await call('end',staff,channel,'b'.repeat(64)),true);
  assert.equal(await call('check',staff,channel,'b'.repeat(64)),false);
  assert.equal(await call('begin',staff,channel,'b'.repeat(64)),false,'logged-out session cannot be restored');
  for(const role of ['anon','authenticated']){
   await db.exec('set role '+role);
   await assert.rejects(call('check'),/permission denied/);
   await db.exec('reset role');
  }
 }finally{await db.close();}
});
