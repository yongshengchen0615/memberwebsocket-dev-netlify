const {test}=require('node:test'),assert=require('node:assert/strict');
const setup=require('./fixtures/booking-event-setup.cjs');
const owner='U'+'2'.repeat(32),memberLine='U'+'3'.repeat(32);
test('AC-188: commit routes create to admin, confirm/edit to member and suppresses no-op technician edits',async()=>{
 const h=await setup();try{
  const b=await h.make();let rows=await h.q('select * from S.notice_outbox where booking_id=$1',[b]);
  assert.equal(rows.length,1);assert.equal(rows[0].channel,'admin');assert.equal(rows[0].recipient,owner);assert.ok(rows[0].event_key.endsWith(':created'));
  await h.q("update S.bookings set status='confirmed' where id=$1",[b]);
  rows=await h.q('select * from S.notice_outbox where booking_id=$1',[b]);assert.equal(rows.length,2);assert.equal(rows.find(r=>r.channel==='member').recipient,memberLine);
  const edit=async tech=>h.q('select S.admin_update_booking_participant_technicians_request($1,$2,$3,$4)',[b,(await h.state(b)).updated_at,owner,[{position:1,technicianId:tech}]]);
  await edit(h.tech);
  rows=await h.q("select * from S.notice_outbox where booking_id=$1 and coalesce_key is not null",[b]);
  assert.equal(rows.length,1,'effective technician change must notify the member');assert.equal(rows[0].channel,'member');assert.ok(rows[0].message_text.includes('QA technician'));
  const version=(await h.state(b)).updated_at;
  await edit(h.tech);assert.equal(String((await h.state(b)).updated_at),String(version),'no-op must not change version or notify');
  await h.q('select S.admin_update_booking_participant_items_request($1,$2,$3,$4)',[b,version,owner,[{position:1,items:[{serviceId:h.svc,quantity:1}]}]]);
  assert.equal(String((await h.state(b)).updated_at),String(version),'no-op services preserve booking version');
  await h.q('select S.admin_update_booking_participant_items_request($1,$2,$3,$4)',[b,version,owner,[{position:1,items:[{serviceId:h.svc,quantity:2}]}]]);
  assert.equal((await h.q('select quantity from S.booking_participant_items where service_id=$1',[h.svc]))[0].quantity,2);
  await h.q("update S.bookings set status='cancelled',cancelled_by=$2 where id=$1",[b,owner]);
  assert.equal((await h.q("select count(*)::int n from S.notice_outbox where booking_id=$1 and channel='member' and message_text like '【預約取消】%'",[b]))[0].n,1);
 }finally{await h.db.close();}
});
test('AC-RECIPIENT-008/009: owner booking event fans out once to approved, bound tenant managers and revocation blocks delivery',async()=>{
 // Use the full coordinated merchant/qualification schema, not the
 // deliberately older event-only fixture used by legacy booking tests.
 const h=await setup({fullPlatform:true});
 try{
  const check=(await h.db.query("select count(*)::int n from pg_proc where proname='platform_notification_admin_fanout'")).rows[0].n;
  assert.equal(check,1,'full real migration must install the tenant-aware notification fanout');
  const manager='U'+'4'.repeat(32),notificationId='U'+'9'.repeat(32),channel='2010123456';
  // Use the actual production AES-GCM seal and a verified synthetic route:
  // custom notification routes require verified_at + a valid envelope.
  const {key}=require('./platform-fixture.cjs');
  const {sealCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const envelope=await sealCredentials(h.t.id+':booking:notify:admin',
    {channelAccessToken:'synthetic-booking-notify-token-123456'},key);
  await h.db.query("insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,verified_at,envelope) values($1,'booking','admin','custom',$2,clock_timestamp(),$3) on conflict(tenant_id,feature,purpose) do update set mode='custom',channel_id=excluded.channel_id,verified_at=excluded.verified_at,envelope=excluded.envelope",[h.t.id,channel,envelope]);
  await h.db.query("insert into platform_private.merchant_notification_login(tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)values($1,$2,'2099999999','2099999999-test',$3)",[h.t.id,channel,owner]);
  await h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,approved_at)values($1,$2,'通知管理員','notification_admin','active',clock_timestamp()-interval '1 minute')",[h.t.id,manager]);
  await h.db.query("insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id)values($1,$2,$3,$4)",[h.t.id,manager,channel,notificationId]);
  const bookingId=await h.make();
  assert.equal((await h.q("select count(*)::int n from S.notice_outbox where booking_id=$1 and channel='admin'",[bookingId]))[0].n,1);
  const first=(await h.db.query("select public.platform_notification_admin_fanout($1) n",[h.t.id])).rows[0].n;
  assert.equal(first,1,'one newly approved independently bound manager must get a unique work item');
  assert.equal((await h.db.query("select public.platform_notification_admin_fanout($1) n",[h.t.id])).rows[0].n,0,
   'concurrent or repeated wake never duplicates the manager notice');
  const jobs=await h.q("select recipient,channel,status from S.notice_outbox where booking_id=$1 and channel='admin' order by recipient",[bookingId]);
  assert.deepEqual(jobs.map(j=>j.recipient).sort(),[owner,manager].sort());
  assert.equal(jobs.find(j=>j.recipient===manager).status,'pending');
  const bound=(await h.db.query('select public.platform_notification_delivery_recipient($1,$2,$3) result',[h.t.id,manager,channel])).rows[0].result;
  assert.deepEqual(bound,{recipientId:notificationId},'real worker routes to independently LINE-verified OA UID');
  await h.db.query("update platform_private.merchant_admin_grants set state='suspended',revoked_before=clock_timestamp() where tenant_id=$1 and login_line_user_id=$2",[h.t.id,manager]);
  assert.equal((await h.db.query('select public.platform_notification_delivery_recipient($1,$2,$3) result',[h.t.id,manager,channel])).rows[0].result,null,
   'revoked manager cannot use queued work or previously verified recipient');
 }finally{await h.db.close();}
});

test('AC-188: rollback and unauthorized changes leave booking and notification data unchanged',async()=>{
 const h=await setup();try{
  const b=await h.make(),version=(await h.state(b)).updated_at;
  await assert.rejects(h.q('select S.admin_update_booking_participant_technicians_request($1,$2,$3,$4)',[b,version,memberLine,[{position:1,technicianId:h.tech}]]),/ADMIN_REQUIRED/);
  await h.db.exec('begin');await h.q("update S.bookings set status='confirmed' where id=$1",[b]);await h.db.exec('rollback');
  assert.equal((await h.state(b)).status,'pending');assert.equal((await h.q('select count(*)::int n from S.notice_outbox where booking_id=$1',[b]))[0].n,1);
 }finally{await h.db.close();}
});
test('AC-188: post-commit wake uses tenant scope; durable claims, backoff and stale workers cannot duplicate effects',async()=>{
 const h=await setup();try{
  const b=await h.make();
  await h.db.exec(`create schema net;create table net.calls(body jsonb);create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)returns bigint language plpgsql as $$begin insert into net.calls values(body);return 1;end$$;insert into vault.decrypted_secrets(name,decrypted_secret,updated_at)values('project_url','https://synthetic.invalid',now()),('BOOKING_NOTIFICATION_DISPATCH_SECRET','synthetic-dispatch',now());`);
  const wake=async()=>(await h.db.query('select public.platform_dispatch_booking($1) sent',[h.t.id])).rows[0].sent;
  assert.equal(await wake(),false,'unconfigured route stays closed');
  await h.db.query("update platform_private.tenants set module_line='{\"booking\":{\"notifications\":{\"admin\":{\"mode\":\"custom\"}}}}' where id=$1",[h.t.id]);
  assert.equal(await wake(),true);assert.equal((await h.db.query('select * from net.calls')).rows[0].body.business,h.t.slug);
  const claim=async()=>h.q('select * from S.claim_booking_notifications(20)');const first=await claim();assert.equal(first.length,1);assert.equal((await claim()).length,0,'lease prevents immediate duplicate claiming');
  const job=first[0];await h.q('select S.finish_booking_notification($1,$2,false,true,429,\'synthetic-request\')',[job.id,job.attempt_count]);
  const retry=(await h.q('select * from S.notice_outbox where id=$1',[job.id]))[0];assert.equal(retry.status,'pending');assert.equal(retry.id,job.id);assert.ok(retry.next_attempt_at>retry.created_at);
  assert.equal((await h.q("select S.finish_booking_notification($1,$2,true,false,200,'stale') done",[job.id,job.attempt_count]))[0].done,false);
  await h.db.query("update platform_private.tenants set status='suspended' where id=$1",[h.t.id]);assert.equal(await wake(),false);
  for(const role of ['anon','authenticated']){await h.db.exec('set role '+role);await assert.rejects(wake(),/permission denied/);await h.db.exec('reset role');}
  assert.equal((await h.state(b)).status,'pending');
 }finally{await h.db.close();}
});
test('AC-188 upgrade: existing tenant row types and data survive migration outside its search path',async()=>{
 const fixture=require('./business-runtime-fixture.cjs'),fs=require('node:fs'),path=require('node:path');
 const h=await fixture({beforeEventRepair:true});try{
  const t=await h.approve(owner,'existing-upgrade'),s=t.runtime_schema;
  await h.db.query(`insert into ${s}.members(line_user_id,member_code,invite_code)values($1,'KEPT-MEMBER','ABCD999999')`,[memberLine]);
  const signature=`${s}.admin_update_booking_participant_items_request(uuid,timestamptz,text,jsonb)`;
  const before=(await h.db.query('select prorettype::oid result from pg_proc where oid=$1::regprocedure',[signature])).rows[0].result;
  await h.db.exec('set search_path=public,extensions');
  for(const name of ['20261021045559_booking_notification_event_repair.sql','20261021045611_booking_no_show_policy.sql'])await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  const after=(await h.db.query('select prorettype::oid result from pg_proc where oid=$1::regprocedure',[signature])).rows[0].result;
  assert.equal(after,before,'upgrade must keep the tenant-owned return type without dropping the function');
  assert.equal((await h.db.query(`select member_code from ${s}.members`)).rows[0].member_code,'KEPT-MEMBER');
  assert.equal((await h.db.query(`select enabled from ${s}.booking_no_show_policy`)).rows[0].enabled,false);
  assert.equal((await h.db.query(`select count(*)::int n from ${s}.booking_no_show_events`)).rows[0].n,0,'no historical backfill');
 }finally{await h.db.close();}
});


test('AC-MOD-SQL-001: audited member edits enqueue one scoped pending LINE notice; rollback and replay are safe', async () => {
 const fs=require('node:fs'),path=require('node:path');
 const migration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261124210000_member_booking_modification_pending_line.sql'),'utf8');
 const h=await setup();
 try {
  await h.db.exec(migration);
  // A test project may already have the management-API migration record
  // before the CI release ledger catches up: the second application is a no-op.
  await h.db.exec(migration);
  const b=await h.make();
  const noteRows=()=>h.q("select * from S.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:member-pending'",[b]);
  assert.equal((await noteRows()).length,0,'new booking is not a modified booking');

  await h.db.exec('begin');
  await h.q("update S.bookings set member_note='rolled-back proposal' where id=$1",[b]);
  await h.q("insert into S.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata,created_at) select $1,'member','BOOKING_UPDATED','booking',id::text,'success','{}'::jsonb,updated_at from S.bookings where id=$2",[memberLine,b]);
  await h.db.exec('rollback');
  assert.equal((await noteRows()).length,0,'transaction rollback must not enqueue LINE');

  // notice_enqueue correlates an audit row to the exact updated_at value.
  // Mirror the canonical mutation's shared timestamp, not a separate now().
  const edit=async message=>{
   await h.db.exec('begin');
   try{
    await h.q('update S.bookings set member_note=$2 where id=$1',[b,message]);
    await h.q("insert into S.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata,created_at) select $1,'member','BOOKING_UPDATED','booking',id::text,'success','{}'::jsonb,updated_at from S.bookings where id=$2",[memberLine,b]);
    await h.db.exec('commit');
   }catch(error){await h.db.exec('rollback');throw error;}
  };
  await edit('first proposal');
  let notices=await noteRows();
  assert.equal(notices.length,1,'member edit should create exactly one pending notice');
  assert.equal(notices[0].recipient,memberLine,'recipient must be the owning member');
  assert.equal(notices[0].status,'pending','LINE must remain in durable outbox');
  assert.match(notices[0].message_text,/^【修改預約】\n狀態：等待櫃檯或管理端確認修改預約/);
  await edit('later proposal');
  notices=await noteRows();
  assert.equal(notices.length,1,'unclaimed edits to same booking must coalesce');
  assert.equal((await h.state(b)).status,'pending','member edits cannot approve their own booking');
  const template=(await h.db.query(
   "select f->>'definition' as source from platform_private.business_templates t cross join lateral jsonb_array_elements(t.snapshot->'functions') f where t.version='business-v1-20261019' and f->>'name'='notice_enqueue'"
  )).rows[0].source;
  assert.match(template,/member-modification-pending/,'new tenant provisioning must include the notification');
 }finally{await h.db.close();}
});


test('AC-007: admin reassignment and changed services cannot bypass member gender/capability rules',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const migrationRoot=path.resolve(__dirname,'../../supabase/migrations');
 const h=await setup();
 try{
  // This fixture intentionally starts from the pre-price-context business
  // blueprint. The full V2 migration has a strict current-function anchor,
  // already dry-run twice on the live test database. For this older fixture,
  // install the EXACT policy validator text from that migration (not a mock),
  // then exercise the new admin migration with real SQL transactions.
  const baseMigration=fs.readFileSync(path.join(migrationRoot,
    '20261201103000_booking_service_type_gender_and_technician_eligibility.sql'),'utf8');
  const marker='    EXECUTE format($fn$\n      CREATE OR REPLACE FUNCTION %1$I.validate_group_booking_eligibility(';
  const from=baseMigration.indexOf(marker);
  assert.ok(from>=0,'The live eligibility function must exist in its migration');
  const section=baseMigration.slice(from);
  const match=/^    EXECUTE format\(\$fn\$\n([\s\S]*?)\n    \$fn\$,v_schema\);/.exec(section);
  assert.ok(match && match[1].includes('BOOKING_FEMALE_TECHNICIAN_REQUIRED'),'Must reuse the actual policy');
  for(const schema of ['public',h.s]){
   const qSchema='"'+schema.replaceAll('"','""')+'"';
   await h.db.exec(`alter table ${qSchema}.booking_service_types add column if not exists female_requires_female_technician boolean not null default false;`);
   await h.db.exec(`alter table ${qSchema}.booking_technicians add column if not exists gender text not null default 'unspecified';`);
   await h.db.exec(`alter table ${qSchema}.booking_technicians add column if not exists allowed_service_ids uuid[];`);
   await h.db.exec(`alter table ${qSchema}.booking_participants add column if not exists gender text;`);
   await h.db.exec(match[1].replaceAll('%1$I',qSchema).replaceAll('%%rowtype','%rowtype'));
  }
  await h.db.exec(fs.readFileSync(path.join(migrationRoot,
    '20261201114500_booking_admin_gender_eligibility_reassignment.sql'),'utf8'));
  const bookingId=await h.make();
  const version=async()=>(await h.state(bookingId)).updated_at;
  const participant=(await h.q('select id from S.booking_participants where booking_id=$1',[bookingId]))[0].id;
  await h.q("update S.booking_participants set gender='female' where id=$1",[participant]);
  await h.q("update S.booking_service_types set female_requires_female_technician=true where name='QA'");
  await h.q("update S.booking_technicians set gender='female',allowed_service_ids=array[$2::uuid] where id=$1",[h.tech,h.svc]);
  const male=(await h.q("insert into S.booking_technicians(name,gender,allowed_service_ids,created_by)values('QA male technician','male',array[$1::uuid],$2)returning id",[h.svc,owner]))[0].id;
  const reassign=async tech=>h.q('select S.admin_update_booking_participant_technicians_request($1,$2,$3,$4)',[bookingId,await version(),owner,[{position:1,technicianId:tech}]]);
  const originalVersion=String(await version());
  await assert.rejects(reassign(male),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  assert.equal(String(await version()),originalVersion,'denied admin reassignment must leave booking version unchanged');
  assert.equal((await h.q('select technician_id from S.booking_participants where id=$1',[participant]))[0].technician_id,null);
  await reassign(h.tech);
  assert.equal((await h.q('select technician_id from S.booking_participants where id=$1',[participant]))[0].technician_id,h.tech);

  const svc2=(await h.q("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)values('QA unsupported service',30,200,'QA',$1)returning id",[owner]))[0].id;
  const edit=async serviceId=>h.q('select S.admin_update_booking_participant_items_request($1,$2,$3,$4)',[
    bookingId,await version(),owner,[{position:1,items:[{serviceId,quantity:1}]}],
  ]);
  const before=String(await version());
  await assert.rejects(edit(svc2),/BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED/);
  assert.equal(String(await version()),before,'denied admin item change must roll back');
  assert.deepEqual((await h.q('select service_id from S.booking_participant_items where participant_id=$1',[participant])).map(x=>x.service_id),[h.svc]);

  const fn=(await h.db.query("select count(*)::int n from platform_private.business_templates b cross join lateral jsonb_array_elements(b.snapshot->'functions') f where b.version='business-v1-20261019' and f->>'name'='validate_stored_booking_eligibility'")).rows[0];
  assert.equal(fn.n,1,'new merchants inherit the admin policy validator');
  for(const name of ['admin_update_booking_participant_items_request','admin_update_booking_participant_technicians_request']){
   const result=(await h.db.query("select f->>'definition' as definition from platform_private.business_templates b cross join lateral jsonb_array_elements(b.snapshot->'functions') f where b.version='business-v1-20261019' and f->>'name'=$1",[name])).rows[0];
   assert.match(result.definition,/validate_stored_booking_eligibility/);
  }
 }finally{await h.db.close();}
});

test('AC-ITEM-GENDER: rollout backfills each item once and isolates explicit overrides',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const read=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
 const h=await setup();
 try{
  const old=read('20261201103000_booking_service_type_gender_and_technician_eligibility.sql');
  const source=/EXECUTE format\(\$fn\$\s+(CREATE OR REPLACE FUNCTION %1\$I\.validate_group_booking_eligibility[\s\S]*?)\s+\$fn\$,v_schema\);/.exec(old)?.[1];
  assert.ok(source);
  // Install the actual policy body; this fixture predates the original V2 guard insertion.
  for(const schema of ['public',h.s]){
   await h.db.exec(`alter table ${schema}.booking_service_types add column female_requires_female_technician boolean not null default false;
    alter table ${schema}.booking_technicians add column gender text not null default 'unspecified';
    alter table ${schema}.booking_technicians add column allowed_service_ids uuid[];
    alter table ${schema}.booking_participants add column gender text;`);
   await h.db.exec(source.replaceAll('%1$I',schema).replaceAll('%%rowtype','%rowtype')
     .replace('v_tech_id IS NULL OR v_tech.gender','v_tech_id IS NOT NULL AND v_tech.gender'));
  }
  await h.db.exec(read('20261201114500_booking_admin_gender_eligibility_reassignment.sql'));
  await h.db.exec(read('20261029194400_admin_phone_overlapping_booking.sql'));
  await h.db.exec(read('20261118122150_frontdesk_booking_access.sql').split('-- Keep credentials')[0]);
  await h.db.exec(read('20261120224500_frontdesk_phone_pending.sql').split('create or replace function platform_private.frontdesk_phone_catalog')[0]);
  await h.db.query('select platform_private.install_frontdesk_phone($1)',[h.s]);
  await h.db.exec(`update platform_private.business_templates set snapshot=jsonb_set(snapshot,'{functions}',
    snapshot->'functions'||jsonb_build_array(jsonb_build_object('name','validate_group_booking_eligibility',
    'identityArgs','p_participants jsonb','definition',pg_get_functiondef('public.validate_group_booking_eligibility(jsonb)'::regprocedure))))
    where version='business-v1-20261019'`);
  await h.q("update S.booking_service_types set female_requires_female_technician=true where name='QA'");
  const other=(await h.q("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('QA Same category',30,100,'QA',$1) returning id",[owner]))[0].id;
  const booking=await h.make(),before=await h.state(booking);
  await h.db.exec(read('20261204180000_booking_item_female_technician_policy.sql'));
  assert.equal(String((await h.state(booking)).updated_at),String(before.updated_at),'migration does not rewrite bookings');
  const flag=async id=>(await h.q('select female_requires_female_technician from S.booking_services where id=$1',[id]))[0].female_requires_female_technician;
  assert.equal(await flag(h.svc),true);
  assert.equal(await flag(other),true);
  const male=(await h.q("insert into S.booking_technicians(name,gender,created_by)values('male','male',$1)returning id",[owner]))[0].id;
  const check=(serviceId,technicianId=male,gender='female')=>h.q('select S.validate_group_booking_eligibility($1)',[[{gender,technicianId,items:[{serviceId}]}]]);
  await assert.rejects(check(h.svc),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  await assert.rejects(check(other),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  await check(h.svc,null);
  await check(h.svc,male,'male');
  const edit={op:'update',serviceId:other,title:'QA Same category',serviceType:'QA',durationMinutes:30,priceAmount:100,isActive:true};
  await h.q('select S.apply_booking_service_batch($1,$2)',[[edit],owner]);
  assert.equal(await flag(other),true,'old edit leaves the migrated rule intact');
  await h.q('select S.apply_booking_service_batch($1,$2)',[[{...edit,femaleRequiresFemaleTechnician:false}],owner]);
  await check(other);
  await assert.rejects(check(h.svc),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  await h.q("update S.booking_service_types set female_requires_female_technician=false where name='QA'");
  await assert.rejects(check(h.svc),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  const fs=require('node:fs'),path=require('node:path');
  const phoneRule=fs.readFileSync(path.join(__dirname,'../../supabase/migrations/20261205164490_admin_phone_booking_service_type_parity.sql'),'utf8');
  const register=(requestId,clock,items)=>h.q("select (S.admin_create_phone_booking_request($1,$2,current_date+4,$4,'陳','ms','0912345678',$3,'')).id",[requestId,owner,items,clock]);
  const twoTypeMatches=[{serviceId:h.svc,quantity:1},{serviceId:other,quantity:1}];
  const legacyId='PHONE-'+crypto.randomUUID();
  const legacy=(await register(legacyId,'15:00',[{serviceId:h.svc,quantity:2}]))[0].id;
  await h.db.exec(phoneRule);
  const phoneDefinition=async schema=>(await h.db.query('select pg_get_functiondef($1::regprocedure) body',[
    schema+'.admin_create_phone_booking_request(text,text,date,time without time zone,text,text,text,jsonb,text)'])).rows[0].body;
  const installed=await phoneDefinition(h.s);
  await h.db.query('select platform_private.install_admin_phone_booking_service_type_parity($1)',[h.s]);
  assert.equal((await phoneDefinition(h.s)).match(/PHONE_BOOKING_DUPLICATE_SERVICE_TYPE/g)?.length,1,'reapplying the installer must not insert duplicate policy checks');
  assert.equal(await phoneDefinition(h.s),installed,'reapplying the installer preserves the exact definition');
  assert.equal((await register(legacyId,'15:00',[{serviceId:h.svc,quantity:2}]))[0].id,legacy,'the new rule preserves exact replay of an existing booking');
  await assert.rejects(register('PHONE-'+crypto.randomUUID(),'13:00',[{serviceId:h.svc,quantity:2}]),/PHONE_BOOKING_SINGLE_SERVICE_QUANTITY/);
  await assert.rejects(register('PHONE-'+crypto.randomUUID(),'13:00',twoTypeMatches),/PHONE_BOOKING_DUPLICATE_SERVICE_TYPE/);
  const newPhone=(await h.q("select (S.admin_create_phone_booking_request($1,$2,current_date+4,'10:00','陳','ms','0912345678',$3,'')).id",
    ['PHONE-'+crypto.randomUUID(),owner,[{serviceId:h.svc,quantity:1}]]))[0].id;
  assert.equal((await h.q('select gender from S.booking_participants where booking_id=$1',[newPhone]))[0].gender,'female');
  const assignment=()=>h.q('select S.validate_stored_booking_eligibility($1,$2)',[newPhone,[{position:1,technicianId:male}]]);
  await assert.rejects(assignment(),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
  await h.q('update S.booking_participants set gender=null where booking_id=$1',[newPhone]);
  await assert.rejects(assignment(),/BOOKING_FEMALE_TECHNICIAN_REQUIRED/,'older phone uses recorded salutation');
  const fresh=await h.approve('U'+'8'.repeat(32),'new-catalog-policy');
  const columns=(await h.db.query("select is_nullable,column_default from information_schema.columns where table_schema=$1 and table_name='booking_services' and column_name='female_requires_female_technician'",[fresh.runtime_schema])).rows;
  assert.deepEqual(columns,[{is_nullable:'NO',column_default:'false'}]);
  const definition=(await h.db.query('select pg_get_functiondef($1::regprocedure) body',[fresh.runtime_schema+'.validate_group_booking_eligibility(jsonb)'])).rows[0].body;
  assert.match(definition,/v_service\.female_requires_female_technician/);
  assert.match(await phoneDefinition(fresh.runtime_schema),/PHONE_BOOKING_DUPLICATE_SERVICE_TYPE/,
    'a newly provisioned tenant receives the same phone policy');
  // AC-ADMIN-REGISTER-001/002: only standalone admin registration now
  // accepts empty surnames and multiple distinct services of the same type.
  await h.db.exec(read('20261211221719_admin_phone_optional_surname_and_service_types.sql'));
  const create=(schema, request, time, person, items, actor=owner)=>h.db.query(
    `select (${schema}.admin_create_phone_booking_request($1,$2,current_date+5,$3,$4,'ms','0912345678',$5,'')).id`,
    [request,actor,time,person,JSON.stringify(items)]);
  const emptyId='PHONE-'+crypto.randomUUID(), twiceId='PHONE-'+crypto.randomUUID();
  const cases=await Promise.allSettled([
    create(h.s,emptyId,'13:00','',[{serviceId:h.svc,quantity:1}]),
    create(h.s,twiceId,'15:00','陳',twoTypeMatches),
  ]);
  // Both cases must reach (and succeed in) the real tenant writer.
  assert.deepEqual(cases.map(x=>x.status==='fulfilled'?'committed':x.reason?.message),['committed','committed']);
  const blank=cases[0].value.rows[0].id, repeated=cases[1].value.rows[0].id;
  assert.equal((await h.state(blank)).contact_surname,'');
  assert.equal((await h.state(blank)).member_id,null);
  assert.equal((await create(h.s,emptyId,'13:00','',[{serviceId:h.svc,quantity:1}])).rows[0].id,blank);
  const items=await h.q('select service_id from S.booking_items where booking_id=$1',[repeated]);
  assert.deepEqual(items.map(item=>item.service_id).filter(id=>id===h.svc||id===other).sort(),[h.svc,other].sort());
  await assert.rejects(create(h.s,'PHONE-'+crypto.randomUUID(),'18:00','',twoTypeMatches,memberLine),/ADMIN_REQUIRED/);
  await assert.rejects(create(h.s,'PHONE-'+crypto.randomUUID(),'18:00','',[{serviceId:h.svc,quantity:2}]),/PHONE_BOOKING_SINGLE_SERVICE_QUANTITY/);
  assert.equal((await h.q('select count(*)::int n from S.notice_outbox where booking_id=$1 or booking_id=$2',[blank,repeated]))[0].n,0);
  const newest=await h.approve('U'+'7'.repeat(32),'new-admin-register-policy');
  const nextDefinition=await phoneDefinition(newest.runtime_schema);
  assert.match(nextDefinition,/char_length\(v_surname\) > 40/);
  assert.doesNotMatch(nextDefinition,/PHONE_BOOKING_DUPLICATE_SERVICE_TYPE/);
  assert.match(nextDefinition,/PHONE_BOOKING_SINGLE_SERVICE_QUANTITY/);
  const updated=await phoneDefinition(h.s);
  await h.db.query('select platform_private.install_admin_phone_booking_service_type_parity($1)',[h.s]);
  await h.db.query('select platform_private.install_admin_phone_registration_contact_items($1)',[h.s]);
  assert.equal(await phoneDefinition(h.s),updated,'provisioning retries must preserve relaxed rules and single quantity guard');

 }finally{await h.db.close();}
});

test('AC-ADMIN-CONFIRM: canonical member notice survives the atomic management transition and cannot duplicate',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const h=await setup({fullPlatform:true});
 try{
  const migration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205164205_admin_confirmation_both_notices.sql'),'utf8');
  // This fixture focuses on the pre-existing membership outbox. Technician
  // procedure and trigger acquisition are exercised in technician_booking_notices.
  await h.db.exec(migration.split('-- Retain existing event keys')[0]);
  await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261213001500_root_native_booking_confirmation.sql'),'utf8'));
  const b=await h.make(),version=(await h.state(b)).updated_at;
  const call=(actor=owner,expected=version,transaction=h.db)=>
    transaction.query('select public.platform_admin_confirm_booking($1,$2,clock_timestamp(),$3,$4,$5) result',
      [h.t.id,actor,b,expected,'請提早 5 分鐘抵達']);
  await assert.rejects(call(memberLine),/BUSINESS_FORBIDDEN|ADMIN_REQUIRED/);
  await assert.rejects(call(owner,'2000-01-01T00:00:00Z'),/BOOKING_CONFLICT/);
  await assert.rejects(h.db.transaction(async tx=>{
    await call(owner,version,tx);throw Error('ROLLBACK_ADMIN_CONFIRMED');
  }),/ROLLBACK_ADMIN_CONFIRMED/);
  const rows=()=>h.q("select recipient,event_key,message_text from S.notice_outbox where booking_id=$1 and channel='member'",[b]);
  assert.equal((await h.state(b)).status,'pending');assert.equal((await rows()).length,0);
  assert.equal((await call()).rows[0].result,b);
  await assert.rejects(call(),/BOOKING_CONFLICT/);
  const confirm=(await rows()).filter(row=>row.event_key.includes(':confirmed:'));
  assert.equal(confirm.length,1,'the canonical member trigger enqueues exactly one confirmation');
  assert.equal(confirm[0].recipient,memberLine);
  assert.match(confirm[0].message_text,/^【預約確認】/);
  assert.equal((await h.q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED' and actor_role='admin'",[b]))[0].n,1);
 }finally{await h.db.close();}
});

test('coadmin new booking routes independently to owner and two approved booking operators; revoked/no-booking operators cannot deliver',async()=>{
 const h=await setup({fullPlatform:true});
 try{
  const b='U'+'5'.repeat(32),c='U'+'6'.repeat(32),d='U'+'7'.repeat(32),channel='2010123456';
  const {key}=require('./platform-fixture.cjs');
  const {sealCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const envelope=await sealCredentials(h.t.id+':booking:notify:admin',
    {channelAccessToken:'synthetic-booking-notify-token-123456789'},key);
  await h.db.query("insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,verified_at,envelope) values($1,'booking','admin','custom',$2,clock_timestamp(),$3) on conflict(tenant_id,feature,purpose) do update set mode='custom',channel_id=excluded.channel_id,verified_at=excluded.verified_at,envelope=excluded.envelope",[h.t.id,channel,envelope]);
  await h.db.query("insert into platform_private.merchant_notification_login(tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by) values($1,$2,'2099999999','2099999999-test',$3)",[h.t.id,channel,owner]);
  for(const [actor,grant] of [[b,{booking:true}],[c,{booking:true}],[d,{membership:true}]]){
   await h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state) values($1,$2,'Synthetic coadmin','notification_admin','pending')",[h.t.id,actor]);
   await h.db.query("select public.platform_root_review_merchant_operator($1,$2,$3,1,'active',$4)",[h.root,h.t.id,actor,grant]);
  }
  const bookingId=await h.make();
  const rows=await h.q("select recipient,event_key from S.notice_outbox where booking_id=$1 and channel='admin'",[bookingId]);
  for(const actor of [owner,b,c])assert.equal(rows.filter(r=>r.recipient===actor).length,1,'new booking queued once per operator');
  const resolve=async(actor)=>(await h.db.query('select public.platform_notification_delivery_recipient($1,$2,$3) result',[h.t.id,actor,channel])).rows[0].result;
  assert.equal(await resolve(b),null,'an unbound operator must not receive a notification');
  for(const [actor,recipient] of [[owner,'U'+'a'.repeat(32)],[b,'U'+'b'.repeat(32)],[c,'U'+'c'.repeat(32)],[d,'U'+'d'.repeat(32)]]){
   await h.db.query('insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id) values($1,$2,$3,$4)',[h.t.id,actor,channel,recipient]);
   const delivered=await resolve(actor);
   if(actor===d)assert.equal(delivered,null,'binding alone cannot grant booking notice access');
   else assert.equal(delivered?.recipientId,recipient,'maps to that operator’s own verified recipient');
  }
  assert.equal((await h.db.query('select public.platform_notification_admin_fanout($1) n',[h.t.id])).rows[0].n,0,'operator new booking must not be duplicated by notification-only fanout');
  await h.db.query("update platform_private.merchant_admin_grants set state='suspended',revoked_before=clock_timestamp() where tenant_id=$1 and login_line_user_id=$2",[h.t.id,c]);
  assert.equal(await resolve(c),null,'revoked operator queued notice fails closed at delivery');
  assert.ok(await resolve(b),'other operator remains independently eligible');
 }finally{await h.db.close();}
});
