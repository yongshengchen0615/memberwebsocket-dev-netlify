const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=(name)=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const tenant='10000000-0000-4000-8000-000000000010',s='business_'+tenant.replaceAll('-','');
const staff='10000000-0000-4000-8000-000000000020',svc='10000000-0000-4000-8000-000000000030';

test('parallel roster reservations and cross-midnight telephone occupancy share authoritative locks',async()=>{
 const {db}=await database();
 try{
  await db.exec(`
   create schema platform_private; create schema ${s};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings(id int,slot_interval_minutes int,require_primary_technician bool,primary_technician_id uuid,max_party_size int,slot_buffer_minutes int);
   create table ${s}.booking_services(id uuid,duration_minutes int,is_active bool,female_requires_female_technician bool);
   create table ${s}.booking_technicians(id uuid,gender text,allowed_service_ids uuid[],is_active bool);
   create table ${s}.bookings(id uuid,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,request_id text);
   create table ${s}.booking_participant_reservations(booking_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);
   insert into platform_private.tenants values ('${tenant}','${s}','active','{"booking":true}',null);
   insert into ${s}.booking_settings values(1,30,false,null,4,0);
   insert into ${s}.booking_services values('${svc}',60,true,false);
   insert into ${s}.booking_technicians values('${staff}','male',null,true);
   insert into platform_private.technician_schedules values('${tenant}','${staff}','19:00','02:00',null);
  `);
  await db.exec(migration('20261204161000_technician_line_portal.sql').match(
    /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for(const name of ['20261204204000_booking_roster_matching_primitives.sql','20261204204100_booking_roster_candidate_plan.sql',
    '20261204204500_booking_roster_phone_clock.sql','20261204204300_booking_roster_lock_plan.sql'])await db.exec(migration(name));
  // Lightweight writer around the real locking/candidate SQL. The tenant's
  // complete create, replay, admin and reminder contracts run in the SQL fixture.
  await db.exec(`
   create function ${s}.reserve(p_booking uuid,p_start timestamp,p_people jsonb) returns uuid language plpgsql as $$
   declare picked uuid[];
   begin
     picked:=platform_private.booking_roster_lock_plan('${tenant}',p_start,p_people,null);
     insert into ${s}.booking_participant_reservations values(p_booking,picked[1],true,p_start,p_start+interval '1 hour');
     return p_booking;
   end
   $$;`);
  const one=await db.connect(),two=await db.connect(),phone=await db.connect();
  const people=JSON.stringify([{items:[{serviceId:svc,quantity:1}]}]);
  const reserve=(session,instant)=>session.query(`select ${s}.reserve($1,$2,$3)`,[crypto.randomUUID(),instant,people]);
  await one.query("set statement_timeout='5s'");
  await two.query("set statement_timeout='5s'");
  const claims=await Promise.allSettled([reserve(one,'2099-01-08 20:00'),reserve(two,'2099-01-08 20:00')]);
  assert.equal(claims.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(claims.filter(x=>x.status==='rejected'&&/BOOKING_TECHNICIAN_UNAVAILABLE/.test(x.reason?.message)).length,1);
  const rows=(await db.query(`select count(*)::int n from ${s}.booking_participant_reservations`)).rows;
  assert.equal(rows[0].n,1);

  await phone.query('begin');
  let overnight;
  try{
   await phone.query("select platform_private.booking_roster_lock_local_dates($1,'2099-01-08 23:45','2099-01-09 00:45',0)",[tenant]);
   await phone.query(`insert into ${s}.bookings values(gen_random_uuid(),null,1,'confirmed',
     '2099-01-08 23:45','2099-01-09 00:45','PHONE-overnight')`);
   overnight=assert.rejects(reserve(two,'2099-01-09 00:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
   await phone.query('commit');
  }finally{await phone.query('rollback');if(overnight) await overnight;}
  assert.ok((await reserve(two,'2099-01-09 01:00')).rows.length,'non-overlapping overnight capacity remains usable');
 }finally{await db.close();}
});

test('PG17 concurrent technician completion revalidates assignment and settles at most once',async()=>{
 const {db}=await database();
 const actor='U'+'a'.repeat(32),owner='U'+'b'.repeat(32),booking='10000000-0000-4000-8000-000000000040';
 try {
  await db.exec('create schema platform_private; create schema '+s+';');
  await db.exec("create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz,owner_line_user_id text,access_revoked_before timestamptz);"+
   "create table platform_private.admin_qualifications(applicant_line_user_id text,status text);"+
   "create table platform_private.technician_routes(tenant_id uuid,messaging_channel_id text,config jsonb);"+
   "create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,login_channel_id text,line_user_id text,status text,proof_channel_id text,proof_revision int,access_revoked_before timestamptz);"+
   "create table platform_private.audit_events(actor text,tenant_id uuid,action text,detail jsonb);");
  await db.query('insert into platform_private.tenants values($1,$2,$3,$4,null,$5,null)',[tenant,s,'active',{booking:true,membership:true,points:true,events:true,calendar:true},owner]);
  await db.query("insert into platform_private.admin_qualifications values($1,'approved')",[owner]);
  await db.query('insert into platform_private.technician_routes values($1,$2,$3)',[tenant,'12346',{enabled:true,loginChannelId:'12345',messagingChannelId:'12346',identityRevision:1}]);
  await db.query("insert into platform_private.technician_applications values($1,$2,'12345',$3,'approved','12346',1,null)",[tenant,staff,actor]);
  await db.exec('create table '+s+'.booking_settings(id int,primary_technician_id uuid);'+
   'create table '+s+'.booking_technicians(id uuid,is_active bool);'+
   'create table '+s+'.bookings(id uuid primary key,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,updated_at timestamptz,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz);'+
   'create table '+s+'.booking_participants(id uuid,booking_id uuid,technician_id uuid);'+
   'create table '+s+'.booking_participant_reservations(booking_id uuid,participant_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);'+
   'create table '+s+'.booking_receipts(booking_id uuid,status text);'+
   'create table '+s+'.completion_calls(booking_id uuid);');
  await db.query('insert into '+s+'.booking_settings values(1,$1);',[staff]);
  await db.query('insert into '+s+'.booking_technicians values($1,true);',[staff]);
  await db.query("insert into "+s+".bookings values($1,$2,1,'confirmed','2020-01-01 10:00','2020-01-01 11:00','2020-01-01 01:00Z',null,null)",[booking,staff]);
  await db.exec("create function "+s+".complete_booking_with_benefits_request(uuid,timestamptz,text,text) returns jsonb language plpgsql as $$"+
   "begin insert into "+s+".completion_calls values($1); update "+s+".bookings set status='completed',updated_at=clock_timestamp() where id=$1; return '{}'::jsonb; end $$;");
  await db.exec(migration('20261204201000_merchant_technician_feature_grant.sql').match(
   /create or replace function platform_private\.technician_tenant[\s\S]+?\$fn\$;/)[0]);
  await db.exec(migration('20261205161900_technician_booking_completion.sql'));
  const a=await db.connect(),b=await db.connect();
  const apply=(client)=>client.query("select public.platform_technician_booking_workspace($1,$2,'12345',clock_timestamp(),'booking.complete',$3) result",
   [tenant,actor,{bookingId:booking,expectedUpdatedAt:'2020-01-01T01:00:00Z'}]);
  const results=await Promise.allSettled([apply(a),apply(b)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='fulfilled').value.rows[0].result.completed,true);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/BOOKING_CONFLICT/);
  assert.deepEqual((await db.query('select * from '+s+'.completion_calls')).rows,[{booking_id:booking}]);
  assert.equal((await db.query("select count(*)::int n from platform_private.audit_events where action='TECHNICIAN_BOOKING_COMPLETED'")).rows[0].n,1);
 } finally {await db.close();}
});

test('AC-LEAVE-POLICY-004: two physical technicians cannot exceed one on-shift leave place',async()=>{
 const {db}=await database();
 const secondTech='10000000-0000-4000-8000-000000000021';
 try{
  await db.exec(`
   create schema platform_private; create schema ${s};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,features jsonb,owner_line_user_id text);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings(id int,work_start_time time,work_end_time time,technician_hours_enabled boolean);
   create table ${s}.booking_technicians(id uuid,is_active boolean,removed_at timestamptz);
   insert into platform_private.tenants values('${tenant}','${s}','{"booking":true}',null);
   insert into ${s}.booking_technicians values('${staff}',true,null),('${secondTech}',true,null);
   insert into ${s}.booking_settings values(1,'08:00','12:00',true);
   insert into platform_private.technician_schedules values
    ('${tenant}','${staff}','09:00','12:00',null),('${tenant}','${secondTech}','10:00','13:00',null);
  `);
  const sql=migration('20261205163000_technician_self_leave_policy.sql');
  assert.ok(sql.includes('-- Fence all existing entry points'));
  await db.exec(sql.slice(0,sql.indexOf('-- Fence all existing entry points')));
  await db.query('insert into platform_private.technician_self_leave_policies values($1,1,$2)',[tenant,
   {enabled:true,restrictWindows:false,windows:[],maxMonths:null,quotas:[{date:null,startTime:'10:00',endTime:'11:00',maxPeople:1}]}]);
  await db.exec(`create function ${s}.save_fixture(p_tech uuid,p_day date) returns void language plpgsql as $fn$
   declare t platform_private.tenants;
   begin
    select * into strict t from platform_private.tenants where id='${tenant}';
    perform platform_private.technician_leave_policy_lock(t.id);
    perform platform_private.technician_leave_policy_check(t,p_tech,p_day,p_day);
    insert into platform_private.technician_vacations values(t.id,p_tech,p_day,p_day,null);
   end $fn$;`);
  const one=await db.connect(),two=await db.connect();
  const date=(await db.query("select (timezone('Asia/Taipei',now())::date+7)::text d")).rows[0].d;
  const twoPid=(await two.query('select pg_backend_pid() id')).rows[0].id;
  await one.query('begin');
  try{
   await one.query(`select ${s}.save_fixture($1,$2)`,[staff,date]);
   const competitor=assert.rejects(two.query(`select ${s}.save_fixture($1,$2)`,[secondTech,date]),/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
   competitor.catch(()=>{});
   let blocked=false;
   for(let i=0;i<100;i++){
    const a=await db.query('select wait_event_type from pg_stat_activity where pid=$1',[twoPid]);
    if(a.rows[0]?.wait_event_type==='Lock'){blocked=true;break;}
   }
   assert.equal(blocked,true,'second technician must wait on the merchant quota lock');
   await one.query('commit');
   await competitor;
  }finally{await one.query('rollback');}
  const onLeave=await db.query('select technician_id from platform_private.technician_vacations');
  assert.deepEqual(onLeave.rows,[{technician_id:staff}]);
 }finally{await db.close();}
});

test('PG17 two simultaneous pending requests for one member cannot exceed the cap',async()=>{
 const {db}=await database();
 const member='10000000-0000-4000-8000-000000000052';
 const different='10000000-0000-4000-8000-000000000053';
 try {
  await db.exec(`create schema platform_private;
    create table platform_private.tenants(id uuid primary key,runtime_schema text);
    create table public.booking_settings(id integer primary key);
    insert into public.booking_settings values(1);
    create table public.bookings(request_id text primary key,member_id uuid,status text);
    create function public.platform_provision_business(uuid) returns void language plpgsql as $$begin end;$$;`);
  await db.exec(migration('20261205163220_member_pending_booking_cap.sql'));
  await db.query('update public.booking_settings set pending_booking_limit=1 where id=1');
  const a=await db.connect(),b=await db.connect();
  const insert=(session,request,owner=member)=>session.query(
    "insert into public.bookings values($1,$2,'pending')",[request,owner]);
  await a.query("set statement_timeout='5s'");
  await b.query("set statement_timeout='5s'");
  const bPid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
  let result;
  await a.query('begin');
  try {
   await insert(a,'first');
   result=insert(b,'second').then(()=>null,error=>error);
   let blocked=false;
   for(let n=0;n<100;n++){
    const activity=await db.query("select wait_event from pg_stat_activity where pid=$1",[bPid]);
    if(activity.rows[0]?.wait_event==='advisory'){blocked=true;break;}
   }
   assert.equal(blocked,true,'same member must wait for the first transaction');
   await insert(db,'separate-member',different);
   await a.query('commit');
   const rejection=await result;
   assert.equal(rejection?.message,'BOOKING_PENDING_LIMIT_REACHED');
   assert.equal(rejection?.detail,'1');
  } finally {
   await a.query('rollback');
   if(result) await result;
  }
  assert.deepEqual((await db.query('select request_id from public.bookings order by request_id')).rows,
    [{request_id:'first'},{request_id:'separate-member'}]);
 } finally {await db.close();}
});

test('PG17 individual suspension and member assignment serialize without blocking another technician',async()=>{
 const {db}=await database();
 const member='10000000-0000-4000-8000-000000000040',coworker='10000000-0000-4000-8000-000000000041';
 try {
  await db.exec(`
   create schema platform_private;create schema ${s};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
   create table ${s}.booking_settings(id int,require_primary_technician boolean,primary_technician_id uuid);
   create table ${s}.bookings(id uuid primary key,member_id uuid,technician_id uuid,start_at timestamp,end_at timestamp);
   create table ${s}.booking_participant_reservations(booking_id uuid,technician_id uuid,start_at timestamp,end_at timestamp,is_active boolean);
   create function ${s}.emit_realtime_invalidation(text[],text) returns void language sql as $$select null::void$$;
   insert into platform_private.tenants values('${tenant}','${s}','active','{"booking":true}',null);
   insert into platform_private.technician_applications values('${tenant}','${staff}','approved',false);
  `);
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql'));
  await db.exec(migration('20261205164420_member_suspended_technician_writes.sql').split('-- The four member-only reminder contracts')[0]);
  await db.exec(`create function ${s}.member_submit(k uuid,t uuid) returns void language plpgsql as $$
   begin
    insert into ${s}.bookings values(k,'${member}',t,'2099-01-08 09:00','2099-01-08 09:30');
    perform platform_private.assert_member_booking_technicians_available('${tenant}','${s}',k,'${member}');
   end$$;`);
  const control=await db.connect(),writer=await db.connect();
  const wpid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;
  const cpid=(await control.query('select pg_backend_pid() pid')).rows[0].pid;
  const waitForLock=async pid=>{
   for(let n=0;n<150;n++){
    if((await db.query('select wait_event from pg_stat_activity where pid=$1',[pid])).rows[0]?.wait_event==='advisory')return;
   }
   assert.fail('same technician must wait for the other transaction');
  };
  const submit=(c,k,t=staff)=>c.query(`select ${s}.member_submit($1,$2)`,[k,t]);
  const suspend=c=>c.query("update platform_private.technician_applications set status='suspended' where technician_id=$1",[staff]);
  const resume=c=>c.query("update platform_private.technician_applications set status='approved' where technician_id=$1",[staff]);
  const [rejected,other,existing]=Array.from({length:3},()=>crypto.randomUUID());
  let pending;
  await control.query("set statement_timeout='5s'"); await writer.query("set statement_timeout='5s'");
  try {
   await control.query('begin');
   await suspend(control);
   pending=submit(writer,rejected).then(()=>null,error=>error);
   await waitForLock(wpid);
   await submit(db,other,coworker);
   await control.query('commit');
   assert.equal((await pending)?.message,'BOOKING_TECHNICIAN_UNAVAILABLE');
   await resume(control);
   await writer.query('begin');
   await submit(writer,existing);
   pending=suspend(control).then(()=>null,error=>error);
   await waitForLock(cpid);
   await writer.query('commit');
   assert.equal(await pending,null);
  } finally {
   await Promise.all([control.query('rollback'),writer.query('rollback')]);
   if(pending)await pending;
  }
  assert.deepEqual((await db.query(`select id from ${s}.bookings`)).rows.map(x=>x.id).sort(),[other,existing].sort());
 }finally{await db.close();}
});

test('PG17 admin roster registration serializes named occupancy and retries without creating partial bookings',async()=>{
 const fixture=require('../fixtures/admin-roster-registration.cjs');
 const h=await fixture(await database());
 try {
  const [first,second]=await Promise.all([h.db.connect(),h.db.connect()]);
  const call=(client,nonce,people,at)=>client.query(
   `select ${h.s}.admin_create_roster_phone_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) v`,
   [nonce,h.owner,h.day,at,'','mr',null,JSON.stringify(people),'']).then(result=>result.rows[0].v);
  const people=h.people;
  const [a,b]=await Promise.all([call(first,h.base,people,'18:00'),call(second,h.base,people,'18:00')]);
  assert.equal(a.id,b.id,'parallel replay is one booking');
  const same=await Promise.allSettled([call(first,h.nonce(),people,'20:00'),call(second,h.nonce(),people,'20:00')]);
  assert.equal(same.filter(result=>result.status==='fulfilled').length,1);
  assert.match(same.find(result=>result.status==='rejected').reason.message,/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  await h.q('update S.booking_settings set require_primary_technician=false where id=1');
  const another=await call(first,h.nonce(),[h.part('male',h.b)],'20:00');
  assert.equal(another.status,'confirmed','another named technician owns a separate capacity claim');
  const [count]=await h.q(`select
    (select count(*)::int from S.bookings where request_id like 'PHONE-%') as bookings,
    (select count(*)::int from S.booking_participants) as people,
    (select count(*)::int from S.booking_participant_reservations) as claims,
    (select count(*)::int from S.booking_audit_events where action='BOOKING_PHONE_CREATED') as audits,
    (select count(*)::int from S.notice_outbox) as notices`);
  assert.deepEqual(count,{bookings:3,people:5,claims:3,audits:3,notices:0});
 }finally{await h.db.close();}
});
