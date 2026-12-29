const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const tenantA='10000000-0000-4000-8000-000000000001',tenantB='10000000-0000-4000-8000-000000000002';
const tech='20000000-0000-4000-8000-000000000001',tech2='20000000-0000-4000-8000-000000000002';
const app='30000000-0000-4000-8000-000000000001',app2='30000000-0000-4000-8000-000000000002';
const booking='40000000-0000-4000-8000-000000000001',booking2='40000000-0000-4000-8000-000000000002',booking3='40000000-0000-4000-8000-000000000003';
const staffA='U'+'b'.repeat(32),staffB='U'+'c'.repeat(32),owner='U'+'a'.repeat(32);
const schemaA='business_'+tenantA.replaceAll('-',''),schemaB='business_'+tenantB.replaceAll('-','');
const migrations=['20261204162000_technician_booking_notices.sql','20261204192800_technician_notices_without_expiration.sql'].map(name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
async function setup(db){
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema platform_private;
 create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,expires_at timestamptz,
   owner_line_user_id text,features jsonb);
 create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
 create table platform_private.technician_routes(tenant_id uuid,messaging_channel_id text,envelope jsonb,config jsonb);
 create table platform_private.technician_applications(id uuid,tenant_id uuid,technician_id uuid,login_channel_id text,
  line_user_id text,status text,version int,proof_revision int,proof_channel_id text);
 create function public.platform_technician_credentials(p_tenant_id uuid,p_messaging_channel_id text,p_revision int)
 returns jsonb language sql as $$select jsonb_build_object('envelope',envelope)
  from platform_private.technician_routes where tenant_id=p_tenant_id and messaging_channel_id=p_messaging_channel_id
  and config->>'enabled'='true' and to_jsonb(p_revision)=config->'revision'$$;
 insert into platform_private.admin_qualifications values('${owner}','approved');
 insert into platform_private.tenants values('${tenantA}','${schemaA}','active',null,'${owner}','{"booking":true}'),
 ('${tenantB}',null,'active','2099-12-31','${owner}','{"booking":true}');`);
 for(const s of [schemaA,schemaB])await db.exec(`create schema ${s};
  create table ${s}.booking_technicians(id uuid primary key,is_active boolean);
  create table ${s}.members(id uuid primary key,is_test_account boolean);
  create table ${s}.bookings(id uuid primary key,technician_id uuid,party_size int,start_at timestamp,end_at timestamp,
   status text,member_id uuid,service_recipient_member_id uuid,contact_name text,phone text);
  create table ${s}.booking_participant_reservations(id uuid default gen_random_uuid() primary key,booking_id uuid,technician_id uuid,
   is_active boolean,start_at timestamp,end_at timestamp);
  create table ${s}.notice_outbox(id uuid primary key default gen_random_uuid(),booking_id uuid,event_key text,channel text,recipient text,
   message_text text,status text default 'pending',attempt_count integer default 0,next_attempt_at timestamptz default now(),unique(event_key,channel,recipient),
   constraint notice_outbox_channel_check check(channel in ('admin','member','frontdesk')));
  insert into ${s}.booking_technicians values('${tech}',true),('${tech2}',true);`);
 for(const sql of migrations)await db.exec(sql);
 // Parent installer must also run for a merchant provisioned after this migration.
 await db.query('update platform_private.tenants set runtime_schema=$1 where id=$2',[schemaB,tenantB]);
 await db.exec(`insert into platform_private.technician_routes values
  ('${tenantA}','123456','{"scope":"A"}','{"enabled":true,"loginChannelId":"123455","revision":1,"identityRevision":1}'),
  ('${tenantB}','123466','{"scope":"B"}','{"enabled":true,"loginChannelId":"123465","revision":1,"identityRevision":1}');
 insert into platform_private.technician_applications values
  ('${app}','${tenantA}','${tech}','123455','${staffA}','approved',1,1,'123456'),
  ('${app2}','${tenantB}','${tech}','123465','${staffB}','approved',1,1,'123466');`);
}
async function insert(db,s,id,party=1,status='pending',memberId=null){
 await db.query(`insert into ${s}.bookings(id,technician_id,party_size, start_at,end_at,status,member_id,contact_name,phone)
   values($1,$2,$3,'2099-04-01 23:30','2099-04-02 01:30',$4,$5,'絕密會員名字','0900000000')`,
   [id,tech,party,status,memberId]);
}
async function queue(db,s){return (await db.query(`select id,booking_id,channel,recipient,message_text,status from ${s}.notice_outbox order by booking_id`)).rows;}
async function claim(db,s,id,attempt=1){await db.query(`update ${s}.notice_outbox set status='sending',attempt_count=$2,next_attempt_at=now()+interval '2 minutes' where id=$1`,[id,attempt]);}
async function delivery(db,tenant,id,attempt=1){
 return (await db.query('select public.platform_technician_booking_delivery($1,$2,$3) result',[tenant,id,attempt])).rows[0].result;
}
test('confirmed future assignment atomically queues one private notice, with no tenant or customer disclosure',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await insert(db,schemaA,booking);assert.equal((await queue(db,schemaA)).length,0);
  await db.query(`update ${schemaA}.bookings set status='confirmed' where id=$1`,[booking]);
  await db.query(`update ${schemaA}.bookings set phone='0912345678' where id=$1`,[booking]);
  const [job]=await queue(db,schemaA);
  assert.ok(job,'confirmed bookings with no merchant expiry do not silently lose notifications');
  assert.deepEqual({...job,id:null},{id:null,booking_id:booking,channel:'technician',recipient:staffA,
   message_text:'技師預約已確認',status:'pending'});
  assert.equal((await queue(db,schemaA)).length,1,'unrelated edits must not replay');
  await claim(db,schemaA,job.id);
  assert.equal(await delivery(db,tenantB,job.id),null);
  assert.equal(await delivery(db,tenantA,job.id,2),null);
  assert.deepEqual(await delivery(db,tenantA,job.id),{recipientId:staffA,startAt:'2099-04-01 23:30',endAt:'2099-04-02 01:30',envelope:{scope:'A'}});
  await db.query('update platform_private.technician_applications set version=version+1,line_user_id=$1 where id=$2',[staffB,app]);
  assert.equal(await delivery(db,tenantA,job.id),null,'old job cannot follow a reassigned LINE identity');
  await db.query('update platform_private.technician_applications set version=1,line_user_id=$1 where id=$2',[staffA,app]);
  await db.query(`update ${schemaA}.bookings set status='cancelled' where id=$1`,[booking]);
  assert.equal(await delivery(db,tenantA,job.id),null,'cancelled booking is not dispatched');
  await db.query("update platform_private.tenants set expires_at='2000-01-01' where id=$1",[tenantA]);
  await insert(db,schemaA,booking2,1,'confirmed');
  assert.equal((await queue(db,schemaA)).length,1,'expired tenants do not enqueue');
  const acl=(await db.query("select has_function_privilege('anon','public.platform_technician_booking_delivery(uuid,uuid,integer)','execute') AS anon,has_function_privilege('service_role','public.platform_technician_booking_delivery(uuid,uuid,integer)','execute') AS service")).rows[0];
  assert.deepEqual(acl,{anon:false,service:true});
 }finally{await db.close();}
});
test('group reservations project only assigned dates, stale route and test-member bookings do not send',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await insert(db,schemaB,booking2,2,'confirmed');
  assert.equal((await queue(db,schemaB)).length,0,'a group without explicit assignments cannot infer fallback tech');
  await db.query(`insert into ${schemaB}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,'2099-04-02 00:10','2099-04-02 01:30'),($1,$3,true,'2099-04-02 00:10','2099-04-02 00:40')`,[booking2,tech,tech2]);
  const jobs=await queue(db,schemaB);
  assert.equal(jobs.length,1,'unpaired coworker must not receive another person’s notice');
  await claim(db,schemaB,jobs[0].id);
  assert.deepEqual(await delivery(db,tenantB,jobs[0].id),{recipientId:staffB,startAt:'2099-04-02 00:10',endAt:'2099-04-02 01:30',envelope:{scope:'B'}});
  await db.query("update platform_private.technician_routes set config=jsonb_set(config,'{revision}','2') where tenant_id=$1",[tenantB]);
  assert.equal(await delivery(db,tenantB,jobs[0].id),null);
  await db.query(`insert into ${schemaB}.members values($1,true)`,[booking3]);
  await insert(db,schemaB,booking3,1,'confirmed',booking3);
  assert.equal((await queue(db,schemaB)).length,1,'synthetic test booking excluded');
 }finally{await db.close();}
});
test('roster-held capacity does not notify before the desk confirms and stale allocations drop after reassignment',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await db.query(`insert into platform_private.technician_applications
    values(gen_random_uuid(),$1,$2,'123455',$3,'approved',1,1,'123456')`,[tenantA,tech2,staffB]);
  await insert(db,schemaA,booking);
  await db.exec(`alter table ${schemaA}.bookings add column roster_civil_date boolean not null default false;`);
  await db.query(`update ${schemaA}.bookings set roster_civil_date=true,technician_id=null where id=$1`,[booking]);
  const hold=(worker)=>db.query(`insert into ${schemaA}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,'2099-04-01 23:30','2099-04-02 00:30')`,[booking,worker]);
  await hold(tech);
  assert.deepEqual(await queue(db,schemaA),[],'a private capacity hold is not company confirmation');
  await db.query(`update ${schemaA}.bookings set status='confirmed' where id=$1`,[booking]);
  const [first]=await queue(db,schemaA);
  await claim(db,schemaA,first.id);
  assert.equal((await delivery(db,tenantA,first.id)).recipientId,staffA);
  await db.transaction(async tx=>{
   await tx.query(`delete from ${schemaA}.booking_participant_reservations where booking_id=$1`,[booking]);
   await tx.query(`insert into ${schemaA}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
     values($1,$2,true,'2099-04-01 23:30','2099-04-02 00:30')`,[booking,tech2]);
  });
  assert.equal(await delivery(db,tenantA,first.id),null,'previous recipients cannot get the superseded assignment');
  const second=(await queue(db,schemaA)).find(job=>job.recipient===staffB);
  await claim(db,schemaA,second.id);
  assert.equal((await delivery(db,tenantA,second.id)).recipientId,staffB);
  await db.query(`update ${schemaA}.bookings set status='cancelled' where id=$1`,[booking]);
  assert.equal(await delivery(db,tenantA,second.id),null);
 }finally{await db.close();}
});

test('verified desk and admin confirmations, and member cancellations, deliver scoped per-assignment cards',async()=>{
 const db=new PGlite();
 try {
  await setup(db);
  const alias=schemaA;
  for(const schema of [schemaA,schemaB]){
   await db.exec(`alter table ${schema}.booking_technicians add column name text default '待確認';
    alter table ${schema}.members add column display_name text,add column line_user_id text,add column surname text,add column salutation text;
    alter table ${schema}.bookings add column contact_surname text,add column contact_salutation text,add column contact_source text,
     add column member_note text,add column cancelled_at timestamptz,add column confirmed_by text,
     add column cancellation_decision text,add column cancellation_requested_at timestamptz,
     add column cancellation_source_status text,add column cancellation_requested_by text,
     add column booking_date date default '2099-04-01',add column request_id text,add column rejected_by text,add column admin_note text,
     add column rejection_reason text,add column rejected_at timestamptz;
    alter table ${schema}.booking_participant_reservations add column participant_id uuid;
    create table ${schema}.booking_audit_events(id bigserial primary key,target_type text,target_id text,actor_role text,actor_line_user_id text,action text,result text,metadata jsonb,created_at timestamptz default now());
    create table ${schema}.booking_participants(id uuid primary key,booking_id uuid,position int,member_note text);
    create table ${schema}.booking_participant_items(id uuid default gen_random_uuid() primary key,participant_id uuid,service_id uuid,service_title text,quantity int,created_at timestamptz default now());
    create table ${schema}.booking_items(id uuid default gen_random_uuid() primary key,booking_id uuid,service_id uuid,service_title text,quantity int,created_at timestamptz default now());`);
  }
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205110000_technician_scoped_booking_cards.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205152000_technician_notice_live_lease.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205153000_technician_booking_contact_name.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205161400_technician_member_cancellation_notice.sql'),'utf8'));
  const identityMigration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205162500_frontdesk_conflict_identity.sql'),'utf8');
  const projectionMigration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205162600_technician_conflict_display_name.sql'),'utf8');
  // This fixture loads notice tables but not the unrelated desk/workspace RPCs.
  await db.exec(identityMigration.slice(0,identityMigration.indexOf('do $desk$')));
  await db.exec(projectionMigration.slice(projectionMigration.indexOf('do $notice$')));
  const appC='30000000-0000-4000-8000-000000000003',staffC='U'+'d'.repeat(32),tester='U'+'e'.repeat(32);
  const p1='50000000-0000-4000-8000-000000000001',p2='50000000-0000-4000-8000-000000000002';
  const service1='60000000-0000-4000-8000-000000000001',service2='60000000-0000-4000-8000-000000000002';
  const person='70000000-0000-4000-8000-000000000001';
  const friend='70000000-0000-4000-8000-000000000002';
  const start='2099-04-01 23:30',end='2099-04-02 01:30',end2='2099-04-02 00:15';
  await db.query("insert into platform_private.technician_applications values($1,$2,$3,'123455',$4,'approved',1,1,'123456')",
    [appC,tenantA,tech2,staffC]);
  await db.query(`update ${alias}.booking_technicians set name=case when id=$1 then '阿青' else '阿梅' end`,[tech]);
  await db.query(`insert into ${alias}.members values($1,false,'不可顯示的LINE暱稱',$2,' 陳 ','mr'),($3,false,'好友LINE暱稱',null,' 林 ','ms')`,[person,tester,friend]);
  const deskConfirm=async(bid,actorRole='frontdesk')=>{
   await db.transaction(async tx=>{
    await tx.query(`update ${alias}.bookings set status='confirmed',confirmed_by=$1 where id=$2`,[owner,bid]);
    await tx.query(`insert into ${alias}.booking_audit_events(target_type,target_id,actor_role,actor_line_user_id,action,result)
     values('booking',$1,$2,$3,'BOOKING_CONFIRMED','success')`,[bid,actorRole,owner]);
   });
  };
  await insert(db,alias,booking2,1,'pending',person);
  await deskConfirm(booking2,'admin');
  assert.equal((await queue(db,alias)).length,0,'ordinary administrator confirmations excluded');
  await db.query(`update ${alias}.bookings set status='cancelled',cancelled_at=clock_timestamp() where id=$1`,[booking2]);
  assert.equal((await queue(db,alias)).length,0,'admin cancellation without a member request is excluded');
  await insert(db,alias,booking,2,'pending',person);
  await db.query(`update ${alias}.bookings set member_note='總備註不可送給第二位' where id=$1`,[booking]);
  await db.query(`insert into ${alias}.booking_participants values($1,$3,1,'第一位備註'),($2,$3,2,'第二位備註')`,[p1,p2,booking]);
  await db.query(`insert into ${alias}.booking_participant_items(participant_id,service_id,service_title,quantity)
   values($1,$3,'腳底服務',1),($2,$4,'身體服務',2),($1,'00000000-0000-4000-8000-000000000010','到店準備',1)`,[p1,p2,service1,service2]);
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,participant_id,technician_id,is_active,start_at,end_at)
   values($1,$2,$4,true,$6,$7),($1,$3,$5,true,$6,$8)`,[booking,p1,p2,tech,tech2,start,end,end2]);
  assert.equal((await queue(db,alias)).length,0,'pending hold sends no notice');
  await deskConfirm(booking);
  const jobs=await queue(db,alias);
  assert.equal(jobs.length,2);
  assert.ok(jobs.every(job=>job.message_text==='技師預約狀態通知'));
  const first=jobs.find(x=>x.recipient===staffA), second=jobs.find(x=>x.recipient===staffC);
  assert.ok(first&&second);
  await claim(db,alias,first.id);await claim(db,alias,second.id);
  assert.equal(await delivery(db,tenantB,first.id),null);
  const {leaseUntil,...firstView}=await delivery(db,tenantA,first.id);
  assert.ok(Date.parse(leaseUntil)>Date.now());
  assert.deepEqual(firstView,{recipientId:staffA,envelope:{scope:'A'},card:{
   kind:'confirmed',startAt:start,endAt:end,bookingName:'陳先生',items:['腳底服務'],note:'第一位備註',
   coworkers:[{name:'阿梅',items:['身體服務 ×2'],startAt:start,endAt:end2}],
  }});
  const secondView=await delivery(db,tenantA,second.id);
  assert.equal(secondView.card.note,'第二位備註');
  assert.deepEqual(secondView.card.items,['身體服務 ×2']);
  assert.doesNotMatch(JSON.stringify(secondView),/第一位備註|總備註|電話|0900000000/);
  await db.query(`update ${alias}.notice_outbox set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1`,[second.id]);
  assert.deepEqual(await delivery(db,tenantA,second.id),{leaseExpired:true},'expired leases expose neither card nor envelope');
  assert.equal((await queue(db,alias)).find(row=>row.id===second.id).status,'sending','expiry is a transient state, not skipped');
  await claim(db,alias,second.id,2);
  assert.equal(await delivery(db,tenantA,second.id),null,'old attempt remains fenced after the normal re-claim');
  assert.equal((await delivery(db,tenantA,second.id,2)).card.note,'第二位備註','fresh lease may deliver normal scoped data');
  assert.doesNotMatch(JSON.stringify(secondView),/不可顯示的LINE暱稱|好友LINE暱稱/);
  await db.query(`update ${alias}.bookings set contact_source='member',contact_surname='陳',contact_salutation='mr',
    service_recipient_member_id=$2 where id=$1`,[booking,friend]);
  assert.equal((await delivery(db,tenantA,first.id)).card.bookingName,'林小姐','delegate notice identifies the booked recipient, not the organizer');
  await db.query(`update ${alias}.members set surname=' ' where id=$1`,[friend]);
  assert.equal((await delivery(db,tenantA,first.id)).card.bookingName,'會員','missing recipient profile never exposes a nickname or wrong person');
  await db.query(`update ${alias}.bookings set contact_source='custom',contact_surname=' 王 ',contact_salutation='ms'
    where id=$1`,[booking]);
  assert.equal((await delivery(db,tenantA,first.id)).card.bookingName,'王小姐','explicit booking contact is respected');
  await db.query(`update ${alias}.bookings set cancellation_requested_by=$1,cancellation_requested_at=clock_timestamp(),
    cancellation_source_status='confirmed' where id=$2`,[tester,booking]);
  assert.equal((await queue(db,alias)).length,2,'request pending review is not yet a cancellation');
  await db.transaction(async tx=>{
   await tx.query(`update ${alias}.bookings set status='cancelled',cancelled_at=clock_timestamp(),cancellation_decision='approved'
    where id=$1`,[booking]);
   await tx.query(`update ${alias}.booking_participant_reservations set is_active=false where booking_id=$1`,[booking]);
  });
  assert.equal(await delivery(db,tenantA,first.id),null,'a stale confirmation cannot be delivered after cancellation');
  const cancelled=(await queue(db,alias)).filter(x=>x.status==='pending');
  assert.equal(cancelled.length,2);
  const c=cancelled.find(x=>x.recipient===staffA);await claim(db,alias,c.id);
  const cancellation=await delivery(db,tenantA,c.id);
  assert.equal(cancellation.card.kind,'cancelled');assert.equal(cancellation.card.note,'第一位備註');
  assert.equal(cancellation.card.coworkers[0].name,'阿梅');
  // A real member-origin pending cancellation still releases the already
  // assigned technician, but a stale inactive reservation must not deliver.
  const pendingId='40000000-0000-4000-8000-000000000004';
  await insert(db,alias,pendingId,1,'pending',person);
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
   values($1,$2,true,$4,$5),($1,$3,false,$4::timestamp-interval '3 hours',$5::timestamp-interval '3 hours')`,
   [pendingId,tech,tech2,start,end]);
  await db.query(`update ${alias}.bookings set cancellation_requested_by=$1,cancellation_requested_at=clock_timestamp(),
    cancellation_source_status='pending' where id=$2`,[tester,pendingId]);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===pendingId).length,0);
  await db.transaction(async tx=>{
   await tx.query(`update ${alias}.bookings set status='cancelled',cancelled_at=clock_timestamp(),cancellation_decision='approved'
     where id=$1`,[pendingId]);
   await tx.query(`update ${alias}.booking_participant_reservations set is_active=false where booking_id=$1`,[pendingId]);
  });
  const pendingJobs=(await queue(db,alias)).filter(x=>x.booking_id===pendingId);
  assert.deepEqual(pendingJobs.map(x=>x.recipient),[staffA]);
  await claim(db,alias,pendingJobs[0].id);
  const pendingNotice=await delivery(db,tenantA,pendingJobs[0].id);
  assert.equal(pendingNotice.card.kind,'cancelled');
  assert.doesNotMatch(JSON.stringify(pendingNotice),/0900000000|阿梅/);
  await db.query(`update ${alias}.bookings set status='cancelled' where id=$1`,[pendingId]);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===pendingId).length,1,'same cancellation never duplicates the job');
  // Synthetic historical audit pair: presentation uses neither a mutable
  // surname nor the rejected original's name or phone.
  const conflictId='40000000-0000-4000-8000-000000000005';
  await insert(db,alias,conflictId);
  await db.query(`update ${alias}.bookings set request_id=$2,contact_surname='不應引用原會員',contact_salutation='ms'
    where id=$1`,[conflictId,'PHONE-'+conflictId]);
  await insert(db,alias,booking3,1,'rejected',person);
  await db.query(`update ${alias}.bookings set rejection_reason='unrecorded_phone_booking',rejected_by=$2,rejected_at=now()
    where id=$1`,[booking3,owner]);
  await db.query(`insert into ${alias}.booking_audit_events
    (target_type,target_id,actor_role,actor_line_user_id,action,result,metadata) values
    ('booking',$1,'frontdesk',$3,'BOOKING_PHONE_CREATED','success','{"source":"phone","durationMinutes":32}'),
    ('booking',$2,'frontdesk',$3,'BOOKING_REJECTED','success','{"rejectionReason":"unrecorded_phone_booking"}')`,
   [conflictId,booking3,owner]);
  await deskConfirm(conflictId);
  const conflictNotice=(await queue(db,alias)).find(row=>row.booking_id===conflictId);
  assert.equal(conflictNotice.recipient,staffA);
  await claim(db,alias,conflictNotice.id);
  const conflictCard=(await delivery(db,tenantA,conflictNotice.id)).card;
  assert.equal(conflictCard.bookingName,'櫃檯人員預約');
  assert.doesNotMatch(JSON.stringify(conflictCard),/不應引用原會員|0900000000|陳先生/);
  await db.query('update platform_private.technician_applications set status=$1 where id=$2',['suspended',app]);
  assert.equal(await delivery(db,tenantA,c.id),null,'do not send after unlink/revocation');
  // Apply the release after exercising unchanged existing paths. The PGlite
  // fixture binds fake control-plane authorization; the applied notification,
  // transition and assignment/recipient checks below are the real procedures.
  await db.exec(`alter table platform_private.tenants add column access_revoked_before timestamptz;
    create function platform_private.require_merchant_access(a text,t uuid,issued timestamptz)
      returns platform_private.tenants language sql as $$select x from platform_private.tenants x where x.id=t and x.owner_line_user_id=a$$;
    create table platform_private.fixture_confirmation_grants(tenant_id uuid,actor text,grants jsonb);
    create function public.platform_operator_authorization(a text,t uuid,issued timestamptz)
      returns jsonb language sql as $$select jsonb_build_object('booking',true,'_actionGrants',g.grants)
        from platform_private.fixture_confirmation_grants g where g.actor=a and g.tenant_id=t$$;
    create function platform_private.require_operator_action(a text,t uuid,i timestamptz,p text)
      returns void language plpgsql as $$begin if not coalesce(public.platform_operator_authorization(a,t,i)->'_actionGrants' ? p,false)
        then raise exception 'BUSINESS_FORBIDDEN'; end if; end$$;
    update platform_private.technician_applications set status='approved' where id='${app}';
    create table ${schemaB}.admins(line_user_id text,status text,role text);
    create table ${alias}.admins(line_user_id text,status text,role text);
    insert into ${alias}.admins values('${owner}','active','admin');
    alter table ${alias}.bookings add column updated_at timestamptz default now(),
      add column confirmed_at timestamptz,add column cancellation_reviewed_at timestamptz,add column receipt_submission_id text;`);
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205164205_admin_confirmation_both_notices.sql'),'utf8'));
  const delegatedMigration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261210142116_individual_operator_listed_permissions.sql'),'utf8');
  await db.exec(delegatedMigration.match(/DO \$confirmation\$[\s\S]*?END \$confirmation\$;/)[0]);
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261213001500_root_native_booking_confirmation.sql'),'utf8'));
  const newBooking='40000000-0000-4000-8000-000000000006';
  await insert(db,alias,newBooking,2,'pending',person);
  const req='BOOK-'+newBooking;
  const [{updated_at:version}]=(await db.query(`update ${alias}.bookings set request_id=$2 where id=$1 returning updated_at`,[newBooking,req])).rows;
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$4,$5),($1,$3,true,$4,$5)`,[newBooking,tech,tech2,start,end]);
  const adminConfirm=(bid=newBooking,expected=version,actor=owner,tenant=tenantA)=>
    db.query('select public.platform_admin_confirm_booking($1,$2,clock_timestamp(),$3,$4,$5) id',[tenant,actor,bid,expected,'管理端內部備註']);
  await assert.rejects(adminConfirm(newBooking,'2026-01-01T00:00:00Z'),/BOOKING_CONFLICT/);
  await assert.rejects(adminConfirm(newBooking,version,staffB),/BUSINESS_FORBIDDEN/);
  await assert.rejects(adminConfirm(newBooking,version,owner,tenantB),/BOOKING_NOT_FOUND|ADMIN_REQUIRED/);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===newBooking).length,0);
  assert.equal((await adminConfirm()).rows[0].id,newBooking);
  await assert.rejects(adminConfirm(),/BOOKING_CONFLICT/);
  const adminJobs=(await queue(db,alias)).filter(x=>x.booking_id===newBooking);
  assert.deepEqual(adminJobs.map(x=>x.recipient).sort(),[staffA,staffC].sort());
  for(const job of adminJobs){
    await claim(db,alias,job.id);
    const view=await delivery(db,tenantA,job.id);
    assert.equal(view.card.kind,'admin-confirmed');
    assert.equal(view.card.bookingName,'陳先生');
    assert.doesNotMatch(JSON.stringify(view),/0900000000|管理端內部備註/);
  }
  const customerOperator='U'+'f'.repeat(32), riskOperator='U'+'e'.repeat(32);
  await db.query(`insert into ${alias}.admins values($1,'active','admin'),($2,'active','admin')`,[customerOperator,riskOperator]);
  await db.query(`insert into platform_private.fixture_confirmation_grants values
    ($1,$2,'["booking.customer"]'),($1,$3,'["booking.risk"]')`,[tenantA,customerOperator,riskOperator]);
  const delegated='40000000-0000-4000-8000-000000000008';
  await insert(db,alias,delegated,1,'pending',person);
  const [{updated_at:delegatedVersion}]=(await db.query(`update ${alias}.bookings set request_id='BOOK-'||id
     where id=$1 returning updated_at`,[delegated])).rows;
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$3,$4)`,[delegated,tech,start,end]);
  await assert.rejects(adminConfirm(delegated,delegatedVersion,riskOperator),/BUSINESS_FORBIDDEN/);
  await assert.rejects(adminConfirm(delegated,delegatedVersion,customerOperator,tenantB),/BUSINESS_FORBIDDEN|ADMIN_REQUIRED/);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===delegated).length,0);
  assert.equal((await adminConfirm(delegated,delegatedVersion,customerOperator)).rows[0].id,delegated);
  await assert.rejects(adminConfirm(delegated,delegatedVersion,customerOperator),/BOOKING_CONFLICT/);
  const delegatedJobs=(await queue(db,alias)).filter(x=>x.booking_id===delegated);
  assert.deepEqual(delegatedJobs.map(x=>x.recipient),[staffA]);
  const delegatedAudit=(await db.query(`select actor_line_user_id,metadata->>'source' source
    from ${alias}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[delegated])).rows;
  assert.deepEqual(delegatedAudit,[{actor_line_user_id:customerOperator,source:'management-confirmation'}]);
  const phoneOnly='40000000-0000-4000-8000-000000000007';
  await insert(db,alias,phoneOnly,1,'pending',person);
  const [{updated_at:phoneVersion}]=(await db.query(`update ${alias}.bookings set request_id='PHONE-'||id where id=$1 returning updated_at`,[phoneOnly])).rows;
  await adminConfirm(phoneOnly,phoneVersion);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===phoneOnly).length,0);

  // Workbench session/tenant verification is exercised with the actual
  // authority functions in platform-access. Here, isolate that boundary to run
  // the root write against the real, already-installed notification triggers.
  const rootActor='U'+'d'.repeat(32), rootBooking='40000000-0000-4000-8000-000000000009';
  await db.exec(`create function public.platform_root_merchant_workbench_session(slug text,surface text,key text)
    returns jsonb language plpgsql as $$begin
    if slug<>'fixture-shop' or surface<>'admin' or key<>'fixture-session' then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
    return jsonb_build_object('tenantId','${tenantA}','actor','${rootActor}','sessionExpiresAt',now()+interval '1 minute');
    end$$;
   create function platform_private.lock_root_native_workbench_session_target(slug text,surface text,key text,tenant uuid,profile text)
    returns jsonb language sql as $$select public.platform_root_merchant_workbench_session(slug,surface,key)$$;`);
  await insert(db,alias,rootBooking,1,'pending',person);
  const [{updated_at:rootVersion}]=(await db.query(`update ${alias}.bookings set request_id='BOOK-'||id where id=$1 returning updated_at`,[rootBooking])).rows;
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$3,$4)`,[rootBooking,tech,start,end]);
  const rootConfirm=()=>db.query("select public.platform_root_native_booking_confirm('fixture-shop','fixture-session',$1,$2,'總管理端備註') as response",[rootBooking,rootVersion]);
  assert.deepEqual((await rootConfirm()).rows[0].response,{booking:{bookingId:rootBooking,status:'confirmed'}});
  await assert.rejects(rootConfirm(),/BOOKING_CONFLICT/);
  const rootJobs=(await queue(db,alias)).filter(x=>x.booking_id===rootBooking);
  assert.deepEqual(rootJobs.map(x=>x.recipient),[staffA]);
  await claim(db,alias,rootJobs[0].id);
  const rootCard=(await delivery(db,tenantA,rootJobs[0].id)).card;
  assert.equal(rootCard.kind,'admin-confirmed');
  assert.doesNotMatch(JSON.stringify(rootCard),/0900000000|總管理端備註/);
  const rootAudit=(await db.query(`select actor_line_user_id,metadata->>'source' source
     from ${alias}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[rootBooking])).rows;
  assert.deepEqual(rootAudit,[{actor_line_user_id:rootActor,source:'management-confirmation'}]);

  // #513: exercise the real internal canonical writer only in this disposable
  // fixture. An actual backend scan must separately authorize its source.
  const systemPatch=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261224091000_mobilerun_reply_confirmation.sql'),'utf8');
  await db.exec(systemPatch.slice(0,systemPatch.indexOf('-- Only the leased')));
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261228122130_line513_backend_technician_notice_parity.sql'),'utf8'));
  const systemBooking='40000000-0000-4000-8000-000000000091';
  await insert(db,alias,systemBooking,1,'pending',person);
  const [{updated_at:systemVersion}]=(await db.query(`update ${alias}.bookings set request_id='BOOK-'||id where id=$1 returning updated_at`,[systemBooking])).rows;
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$3,$4)`,[systemBooking,tech,start,end]);
  const systemConfirm=()=>db.query('select platform_private.confirm_authorized_merchant_booking($1,$2,$3,$4,$5,null) id',
    [alias,'system:line-backend-confirmation',systemBooking,systemVersion,'']);
  assert.equal((await systemConfirm()).rows[0].id,systemBooking);
  const systemAudit=(await db.query(`select actor_role,actor_line_user_id,metadata->>'source' source
    from ${alias}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[systemBooking])).rows;
  assert.deepEqual(systemAudit,[{actor_role:'system',actor_line_user_id:'system:line-backend-confirmation',source:'line-backend-confirmation'}]);
  await assert.rejects(systemConfirm(),/BOOKING_CONFLICT/);
  const systemJobs=(await queue(db,alias)).filter(x=>x.booking_id===systemBooking);
  assert.deepEqual(systemJobs.map(x=>x.recipient),[staffA],'#513 verified backend confirmation must notify the eligible assigned technician once');
  assert.equal((await db.query("select has_function_privilege('service_role','platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)','execute') as permitted")).rows[0].permitted,false,'private writer remains inaccessible from service_role RPC');
  await claim(db,alias,systemJobs[0].id);
  const backendCard=(await delivery(db,tenantA,systemJobs[0].id)).card;
  assert.equal(backendCard.kind,'confirmed');
  assert.doesNotMatch(JSON.stringify(backendCard),/0900000000|line-backend-confirmation/);
  // The historical member-only trial must not acquire a new technician side effect.
  const legacyBooking='40000000-0000-4000-8000-000000000092';
  await insert(db,alias,legacyBooking,1,'pending',person);
  const [{updated_at:legacyVersion}]=(await db.query(`update ${alias}.bookings set request_id='BOOK-'||id where id=$1 returning updated_at`,[legacyBooking])).rows;
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$3,$4)`,[legacyBooking,tech,start,end]);
  assert.equal((await db.query('select platform_private.confirm_authorized_merchant_booking($1,$2,$3,$4,$5,null) id',
    [alias,'system:line-quoted-reply',legacyBooking,legacyVersion,''])).rows[0].id,legacyBooking);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===legacyBooking).length,0);
  // Synthetic mismatches in the audit fixture are not matching canonical facts.
  const mismatchedBooking='40000000-0000-4000-8000-000000000093';
  await insert(db,alias,mismatchedBooking,1,'confirmed',person);
  await db.query(`update ${alias}.bookings set request_id='BOOK-'||id,confirmed_by=$1 where id=$2`,[owner,mismatchedBooking]);
  await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,$3,$4)`,[mismatchedBooking,tech,start,end]);
  await db.query(`insert into ${alias}.booking_audit_events(target_type,target_id,actor_role,actor_line_user_id,action,result,metadata)
   values('booking',$1,'system','system:line-backend-confirmation','BOOKING_CONFIRMED','success','{"source":"line-backend-confirmation"}')`,[mismatchedBooking]);
  assert.equal((await queue(db,alias)).filter(x=>x.booking_id===mismatchedBooking).length,0,'no technician notice on inconsistent booking provenance');

  await db.exec(`alter table ${alias}.bookings add column if not exists cancelled_by text;
    create function platform_private.merchant_owner_permission_allows(text,uuid,text[],text[])
    returns boolean language sql as $$ select true $$;
    create table platform_private.merchant_owner_permissions(tenant_id uuid,owner_line_user_id text,version integer);
    alter table platform_private.fixture_confirmation_grants add column version integer default 1;
    create or replace function public.platform_operator_authorization(a text,t uuid,issued timestamptz)
      returns jsonb language sql as $$select jsonb_build_object('booking',true,'_actionGrants',g.grants,'_grantVersion',g.version)
        from platform_private.fixture_confirmation_grants g where g.actor=a and g.tenant_id=t$$;`);
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261215103000_admin_booking_cancellation_technician_notices.sql'),'utf8'));
  const readMigration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  await db.exec(`create table if not exists platform_private.audit_events(actor text,tenant_id uuid,action text,detail jsonb)`);
  await db.exec(readMigration('20261221010000_root_native_booking_cancel.sql'));
  const template=JSON.parse(readMigration('20261019024033_business_runtime.sql').split('$business_template$')[1]);
  const v1=template.functions.find(f=>f.name==='claim_booking_notifications').definition
    .replaceAll('public.',alias+'.')
    // Existing TEST tenants also include the frontdesk skip added by 20261118122150.
    .replace('  return query\n', () =>
      `  update ${alias}.notice_outbox q set status='skipped',last_error='Frontdesk access revoked' where q.channel='frontdesk' and q.status in ('pending','sending') and not exists(select 1 from ${alias}.frontdesk_notice_recipients s where s.line_user_id=q.recipient);\n  return query\n`)
    .replace("and q.event_key not like (b.id::text || ':cancelled:%'))",
      ()=>"and q.event_key not like (b.id::text || ':cancelled:%') and not (q.channel = 'technician' and q.event_key ~ '^technician-v2:cancelled:[0-9]{1,18}:[a-f0-9]{32}$'))");
  await db.exec(`create table ${alias}.frontdesk_notice_recipients (line_user_id text);
    create table ${alias}.notice_config (id boolean,enabled boolean);
    insert into ${alias}.notice_config values(true,true);
    alter table ${alias}.notice_outbox add column first_attempt_at timestamptz,
      add column last_error text,add column created_at timestamptz default clock_timestamp();`);
  await db.exec(v1);
  const editClaims=readMigration('20261212031855_admin_booking_edit_technician_notices.sql');
  await db.exec(editClaims.slice(editClaims.indexOf('create function platform_private.install_admin_tech_claim_compat'),
    editClaims.indexOf('-- Install after the existing hardened provisioner')));
  await db.query('select platform_private.install_admin_tech_claim_compat($1)',[alias]);
  const cancelClaims=readMigration('20261215103001_admin_booking_cancel_claim_compat.sql');
  await db.exec(cancelClaims.slice(0,cancelClaims.indexOf('do $install$')));
  await db.query('select platform_private.install_admin_cancel_claim_compat($1)',[tenantA]);
  const adminCancelId='40000000-0000-4000-8000-000000000010';
  const unattributedId='40000000-0000-4000-8000-000000000011';
  const versions={};
  for(const id of [adminCancelId,unattributedId]){
    await insert(db,alias,id,1,'confirmed',person);
    versions[id]=(await db.query(`update ${alias}.bookings set request_id='BOOK-'||id where id=$1 returning updated_at::text`,[id])).rows[0].updated_at;
    await db.query(`insert into ${alias}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
      values($1,$2,true,$3,$4)`,[id,tech,start,end]);
  }
  await db.query(`insert into ${alias}.booking_participant_reservations
    (booking_id,technician_id,is_active,start_at,end_at) values($1,$2,false,$3,$4)`,
    [adminCancelId,tech2,start,end]);
  await db.query(`insert into ${alias}.booking_items(booking_id,service_id,service_title,quantity)
    values($1,$2,'取消的原服務',1)`,[adminCancelId,service1]);
  const adminCancel=(id=adminCancelId,version=versions[id],actor=owner,tenant=tenantA,grantVersion=null)=>
    db.query('select public.platform_admin_cancel_booking($1,$2,clock_timestamp(),$3,$4,$5,$6) id',
      [tenant,actor,id,version,'管理端內部備註',grantVersion]);
  const jobsFor=async id=>(await queue(db,alias)).filter(j=>j.booking_id===id);
  await assert.rejects(adminCancel(adminCancelId,'2026-01-01T00:00:00Z'),/BOOKING_CONFLICT/);
  await assert.rejects(adminCancel(adminCancelId,versions[adminCancelId],customerOperator),/BUSINESS_FORBIDDEN/);
  await assert.rejects(adminCancel(adminCancelId,versions[adminCancelId],owner,tenantB),/BOOKING_NOT_FOUND|ADMIN_REQUIRED/);
  // Simulate a management request accepted at revision 8, then revoke
  // and re-grant the same permission at revision 9 before cancellation runs.
  await db.query('insert into platform_private.merchant_owner_permissions values($1,$2,8)',[tenantA,owner]);
  await db.query('update platform_private.merchant_owner_permissions set version=9 where tenant_id=$1',[tenantA]);
  await assert.rejects(adminCancel(adminCancelId,versions[adminCancelId],owner,tenantA,8),
    /BUSINESS_FORBIDDEN/,'old owner grant revision cannot cancel after regrant');
  await assert.rejects(adminCancel(),/BUSINESS_FORBIDDEN/,'a configured owner revision cannot be omitted');
  assert.equal((await db.query(`select status from ${alias}.bookings where id=$1`,[adminCancelId])).rows[0].status,'confirmed');
  assert.equal((await jobsFor(adminCancelId)).length,0,'stale owner request produced no job');
  await db.query(`update platform_private.fixture_confirmation_grants set version=4,grants='["booking.edit"]'
    where tenant_id=$1 and actor=$2`,[tenantA,customerOperator]);
  await assert.rejects(adminCancel(adminCancelId,versions[adminCancelId],customerOperator,tenantA,3),
    /BUSINESS_FORBIDDEN/,'an operator regrant also invalidates the old write');
  assert.equal((await jobsFor(adminCancelId)).length,0,'no notice for stale operator writes');
  // The same LINE identity may act as admin and member. Row fields alone are
  // not sufficient proof that cancellation came through the management action.
  await db.query(`update ${alias}.bookings set status='cancelled',cancelled_at=clock_timestamp(),cancelled_by=$2
    where id=$1`,[unattributedId,owner]);
  assert.equal((await jobsFor(unattributedId)).length,0,'status transition without management proof cannot enqueue');
  const acceptedRequest=()=>adminCancel(adminCancelId,versions[adminCancelId],owner,tenantA,9);
  assert.equal((await acceptedRequest()).rows[0].id,adminCancelId);
  await assert.rejects(acceptedRequest(),/INVALID_BOOKING_TRANSITION|BOOKING_CONFLICT/);
  const audit=(await db.query(`select actor_line_user_id,metadata->>'source' source,metadata->>'previousStatus' previous
    from ${alias}.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLED'`,[adminCancelId])).rows;
  assert.deepEqual(audit,[{actor_line_user_id:owner,source:'management-cancellation',previous:'confirmed'}]);
  assert.deepEqual((await jobsFor(adminCancelId)).map(j=>j.recipient),[staffA],'same-merchant admin cancellation notifies only assigned technician');
  const [adminCancelJob]=await jobsFor(adminCancelId);
  await db.query(`update ${alias}.notice_outbox set next_attempt_at='2001-01-01' where id=$1`,[adminCancelJob.id]);
  const deskNotice=(await db.query(`insert into ${alias}.notice_outbox
    (booking_id,event_key,channel,recipient,message_text) values($1,$1::uuid::text||':cancelled:fixture','frontdesk',$2,'redacted')
    returning id`,[adminCancelId,staffA])).rows[0];
  for(const old of ['claim_booking_notifications','claim_booking_notifications_v2']){
    const oldClaims=(await db.query(`select id from ${alias}.${old}(20)`)).rows;
    assert.ok(!oldClaims.some(j=>j.id===adminCancelJob.id),'older workers must not reserve a cancellation job');
  }
  const skippedDesk=(await db.query(`select status,last_error from ${alias}.notice_outbox where id=$1`,[deskNotice.id])).rows[0];
  assert.deepEqual(skippedDesk,{status:'skipped',last_error:'Frontdesk access revoked'},'existing frontdesk revocation check remains intact');
  const parked=(await db.query(`select attempt_count,first_attempt_at,status from ${alias}.notice_outbox where id=$1`,[adminCancelJob.id])).rows[0];
  assert.deepEqual(parked,{attempt_count:0,first_attempt_at:null,status:'pending'});
  const newClaims=(await db.query(`select id,attempt_count from ${alias}.claim_booking_notifications_v3(20)`)).rows;
  assert.ok(newClaims.some(j=>j.id===adminCancelJob.id&&j.attempt_count===1),'v3 owns the first cancellation claim');
  const deliverAdminCancel=async tenant=>(await db.query('select public.platform_admin_technician_cancel_delivery($1,$2,$3) result',
    [tenant,adminCancelJob.id,1])).rows[0].result;
  const adminCancelledCard=await deliverAdminCancel(tenantA);
  assert.equal(adminCancelledCard?.card?.kind,'admin-cancelled');
  assert.deepEqual(adminCancelledCard?.card?.items,['取消的原服務'],'the assigned technician only sees the cancelled service');
  assert.equal(adminCancelledCard?.card?.note,undefined);
  assert.equal(adminCancelledCard?.card?.coworkers,undefined);
  assert.equal(await deliverAdminCancel(tenantB),null,'cross-merchant recipient cannot resolve the card');
  assert.doesNotMatch(JSON.stringify(adminCancelledCard),/0900000000|管理端內部備註/);
  await db.query('update platform_private.technician_applications set version=version+1 where id=$1',[app]);
  assert.equal(await deliverAdminCancel(tenantA),null,'the newly bound identity cannot inherit an older cancellation notice');
  await db.query('update platform_private.technician_applications set version=version-1 where id=$1',[app]);
  await db.query(`update ${alias}.notice_outbox set next_attempt_at='2001-01-01' where id=$1`,[adminCancelJob.id]);
  assert.deepEqual(await deliverAdminCancel(tenantA),{leaseExpired:true},'an expired worker lease cannot deliver');

  const rootCancelVersion=(await db.query(`select updated_at::text from ${alias}.bookings where id=$1`,[rootBooking])).rows[0].updated_at;
  const rootCancel=(slug='fixture-shop',key='fixture-session',version=rootCancelVersion)=>
    db.query('select public.platform_root_native_booking_cancel($1,$2,$3,$4,$5) result',[slug,key,rootBooking,version,'root note']);
  await assert.rejects(rootCancel('another-shop'),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(rootCancel('fixture-shop','expired'),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(rootCancel('fixture-shop','fixture-session','2001-02-03T00:00:00Z'),/BOOKING_CONFLICT/);
  assert.deepEqual((await rootCancel()).rows[0].result,{booking:{bookingId:rootBooking,status:'cancelled'}});
  await assert.rejects(rootCancel(),/BOOKING_CONFLICT|INVALID_BOOKING_TRANSITION/);
  const rootCancelAudit=(await db.query(`select id,actor_role,actor_line_user_id,metadata->>'source' source
    from ${alias}.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLED'`,[rootBooking])).rows[0];
  assert.equal(rootCancelAudit.actor_role,'system');
  assert.equal(rootCancelAudit.actor_line_user_id,rootActor);
  assert.equal(rootCancelAudit.source,'root-management-cancellation');
  const rootCancelJobs=(await db.query(`select id,recipient from ${alias}.notice_outbox
     where booking_id=$1 and event_key like 'admin-cancel:%'`,[rootBooking])).rows;
  assert.deepEqual(rootCancelJobs.map(j=>j.recipient),[staffA]);
  await claim(db,alias,rootCancelJobs[0].id);
  const rootDeliver=async(tenant=tenantA)=>(await db.query('select public.platform_admin_technician_cancel_delivery($1,$2,$3) result',
    [tenant,rootCancelJobs[0].id,1])).rows[0].result;
  assert.equal((await rootDeliver())?.card?.kind,'admin-cancelled');
  await db.exec("set timezone='America/Los_Angeles'");
  assert.equal((await rootDeliver())?.card?.kind,'admin-cancelled','the worker resolves a root job even in a different database TimeZone');
  await db.exec("set timezone='UTC'");
  assert.doesNotMatch(JSON.stringify(await rootDeliver()),/root note|0900000000/);
  assert.equal(await rootDeliver(tenantB),null);
  const projected=async()=>(await db.query('select recipient from platform_private.admin_technician_cancel_projection($1,$2,$3)',[tenantA,rootBooking,rootCancelAudit.id])).rows;
  assert.deepEqual(await projected(),[{recipient:staffA}]);
  await db.query("delete from platform_private.audit_events where action='ROOT_BOOKING_CANCELLED' and detail->>'bookingId'=$1",[rootBooking]);
  assert.deepEqual(await projected(),[],'a booking audit row without the matching root proof cannot deliver');
  assert.equal(await rootDeliver(),null,'worker rechecks missing platform proof instead of releasing the payload');
 } finally {await db.close();}
});
