'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const physical=require('./database.cjs');
const fixture=require('../business-platform-fixture.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const id=n=>'U'+BigInt(n).toString(16).padStart(32,'0');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const percentile=(rows,p)=>rows.length?Number(rows.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(rows.length*p)-1)].toFixed(2)):null;
const stats=rows=>({n:rows.length,p50_ms:percentile(rows,.5),p95_ms:percentile(rows,.95),p99_ms:percentile(rows,.99),max_ms:percentile(rows,1)});
const metrics={source:'da9b52fc3c48d0c6cd967c9b94318f3c85ce5a21',fixture:'existing synthetic business-platform fixture; module-selective migrations (not complete live schema)',stages:[],status:'running'};
const artifact=path.resolve(process.cwd(),'pressure-pg17.json');
function checkpoint(){fs.writeFileSync(artifact,JSON.stringify(metrics,null,2));}
const one=async(client,sql,args=[]) => (await client.query(sql,args)).rows[0];
async function expectedReject(action,regex){
 try{await action();}catch(e){if(regex.test(e.message)||regex.test(e.code||''))return 'expected_rejected';throw e;}
 throw Error('EXPECTED_PERMISSION_OR_CONFLICT_REJECTION_NOT_OBSERVED');
}
async function stageWave(h,sessions,stage,phase,tasks,offered){
 const started=performance.now(),samples=[],durations=[],wall=[],errors=[],waitCategoryObservations={};
 let active=0,maxInFlight=0,completed=0,expectedRejected=0,attempts=0,cursor=0,stop=false,monitorDone=false;
 const physicalCount=Math.min(tasks.length,sessions.length,offered);
 const controls=sessions.slice(0,physicalCount);
 const enqueued=performance.now();
 const monitor=async()=>{
  while(!monitorDone){
   if(phase==='booking-create'){
    // Aggregate only wait categories for the disposable pressure sessions.
    // A null wait event means on-CPU or runnable, not measured CPU utilization.
    const rows=(await h.db.query("select coalesce(wait_event_type,'on-CPU-or-runnable') category,count(*)::int n from pg_stat_activity where datname=current_database() and application_name='pressure-pg17-synthetic' and state='active' group by 1")).rows;
    samples.push(rows.reduce((n,r)=>n+r.n,0));
    for(const {category,n} of rows)waitCategoryObservations[category]=(waitCategoryObservations[category]||0)+n;
   }else{
    const row=await one(h.db,"select count(*)::int n from pg_stat_activity where datname=current_database() and application_name='pressure-pg17-synthetic' and state='active'");
    samples.push(row.n);
   }
   await wait(10);
  }
 };
 const polling=monitor().catch(e=>{stop=true;errors.push('monitor:'+String(e.message).slice(0,200));});
 // The barrier opens all independent physical PostgreSQL clients together;
 // when offered identities exceed the physical connection cap, they queue.
 let release;const gate=new Promise(resolve=>{release=resolve;});
 const workers=controls.map(async(session)=>{await gate;while(!stop){
  const i=cursor++;if(i>=tasks.length)return;
  const task=tasks[i];const begin=performance.now();active++;attempts++;maxInFlight=Math.max(maxInFlight,active);
  try{const result=await task.run(session);if(result==='expected_rejected')expectedRejected++;completed++;}
  catch(e){stop=true;errors.push(phase+': '+String(e.code||'')+' '+String(e.message).slice(0,260));}
  finally{active--;durations.push(performance.now()-begin);wall.push(performance.now()-enqueued);}
 }});
 release();await Promise.allSettled(workers);monitorDone=true;await polling;
 const result={phase,offered_identity_limit:offered,distinct_task_identities:new Set(tasks.map(t=>t.who)).size,offered_tasks:tasks.length,attempted:attempts,completed,expectedRejected,unexpected:errors.length,physical_clients:physicalCount,distinct_backend_pids:new Set(controls.map(c=>c.pressurePid)).size,issued_in_flight_peak:maxInFlight,sampled_pg_active_peak:Math.max(0,...samples),active_samples:samples.length,waitCategoryObservations,request_latency:stats(durations),completion_from_enqueue_latency:stats(wall),elapsed_ms:Number((performance.now()-started).toFixed(2)),errors};
 const bucket=stage.phaseSamples[phase]??={requestMs:[],completionMs:[]};
 bucket.requestMs.push(...durations);bucket.completionMs.push(...wall);
 const phaseWaves=stage.waves.filter(w=>w.phase===phase).concat(result);
 const waits={};for(const wave of phaseWaves)for(const [k,v] of Object.entries(wave.waitCategoryObservations||{}))waits[k]=(waits[k]||0)+v;
 stage.phaseSummary[phase]={waitCategoryObservations:waits,waves:phaseWaves.length,attempted:phaseWaves.reduce((n,w)=>n+w.attempted,0),completed:phaseWaves.reduce((n,w)=>n+w.completed,0),expectedRejected:phaseWaves.reduce((n,w)=>n+w.expectedRejected,0),unexpected:phaseWaves.reduce((n,w)=>n+w.unexpected,0),physicalClientsPeak:Math.max(...phaseWaves.map(w=>w.physical_clients)),issuedInFlightPeak:Math.max(...phaseWaves.map(w=>w.issued_in_flight_peak)),sampledPgActivePeak:Math.max(...phaseWaves.map(w=>w.sampled_pg_active_peak)),latency:stats(bucket.requestMs),completionLatency:stats(bucket.completionMs)};
 stage.waves.push(result);checkpoint();console.log('PRESSURE_WAVE '+JSON.stringify(result));
 if(errors.length)throw Error('PRESSURE_STOP '+errors[0]);
 assert.equal(completed,tasks.length);return result;
}
const asTask=(who,run)=>({who,run});
async function groups(h,sessions,stage,phase,tasks,offered){
 // Do not mix rolling windows into the reported per-wave measurements.
 for(let offset=0;offset<tasks.length;offset+=offered){
  await stageWave(h,sessions,stage,phase,tasks.slice(offset,offset+offered),offered);
 }
}

test('isolated PG17 staged membership, booking, cancellation, notification queue and reward pressure', {timeout:25*60*1000},async()=>{
 checkpoint();let h;let phase='setup';
 try{
  h=await fixture(await physical());const db=h.db;
  assert.match(db.name,/^ci_booking_[a-f0-9]{32}$/);
  const connection=await one(db,"select current_setting('max_connections')::int max,current_setting('superuser_reserved_connections')::int reserved,(select count(*)::int from pg_stat_activity) used");
  const cap=Math.min(70,Math.max(1,connection.max-connection.reserved-connection.used-8));
  metrics.connection={server_max:connection.max,reserved:connection.reserved,initial_used:connection.used,planned_physical_cap:cap};
  // Keep the original harness' strict loopback-only CI container contract.
  const sessions=[];
  for(let n=0;n<cap;n+=5){
   const batch=await Promise.all(Array.from({length:Math.min(5,cap-n)},()=>db.connect()));
   for(const client of batch){
    await client.query("set application_name='pressure-pg17-synthetic'");
    await client.query('set role service_role');
    client.pressurePid=(await one(client,'select pg_backend_pid() pid')).pid;
    sessions.push(client);
   }
  }
  assert.equal(new Set(sessions.map(c=>c.pressurePid)).size,cap);
  metrics.connection.physical_opened=sessions.length;checkpoint();
  // Latest #444 three migration sources. Worker providers are never called.
  // DB queue/claim/read/finish are the exact product transaction functions.
  for(const name of ['20261226010400_member_join_admin_notice_queue.sql','20261226010500_member_join_admin_notice_dispatch.sql'])await db.exec(migration(name));
  // Install only the real direct-cancellation RPC and its current grace patch,
  // on the established event fixture template. This does not represent every
  // later roster/LINE trigger or any Edge HTTP timing.
  const cancellation=migration('20261222084300_member_direct_cancellation_admin_only.sql');
  const cutoff=cancellation.indexOf('-- Keep old management and frontdesk-era');
  assert.ok(cutoff>0);
  await db.exec(cancellation.slice(0,cutoff));
  await db.exec(migration('20261223070300_member_cancel_no_show_grace.sql'));
  metrics.cancellationCoverage='exact direct member cancellation RPC + grace patch; base fixture trigger set only; no relay or notification transport measured';
  const shops=[],members=[];
  let memberSeq=100000;
  async function seedShop(index){
   phase='provision-shop-'+index;
   const owner=id(50000+index*10),admins=[owner,id(50001+index*10),id(50002+index*10)];
   const t=await h.approve(owner,'pressure-synthetic-'+index);
   const s=t.runtime_schema;assert.match(s,/^business_[a-f0-9]{32}$/);
   // Three distinct admin identities per shop: a real approved owner plus two
   // notification-only managers, not a claim that 30 can edit all features.
   await db.query("update platform_private.tenants set status='active',expires_at=now()+interval '30 days' where id=$1",[t.id]);
   const channel=String(2010123000+index),login=String(2099999000+index);
   await db.query("insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at) values($1,'booking','admin','custom',$2,$3,clock_timestamp()) on conflict(tenant_id,feature,purpose) do update set mode=excluded.mode,channel_id=excluded.channel_id,envelope=excluded.envelope,verified_at=excluded.verified_at",[t.id,channel,{version:1,iv:'a'.repeat(16),data:'b'.repeat(64)}]);
   await db.query("insert into platform_private.merchant_notification_login(tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by) values($1,$2,$3,$4,$5)",[t.id,channel,login,login+'-pressure',owner]);
   for(let a=0;a<admins.length;a++){
    if(a)await db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,approved_at) values($1,$2,'Synthetic pressure','notification_admin','active',clock_timestamp()-interval '1 hour')",[t.id,admins[a]]);
    await db.query("insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id,verified_at) values($1,$2,$3,$4,clock_timestamp()-interval '1 hour')",[t.id,admins[a],channel,id(70000+index*10+a)]);
   }
   const terms=(await one(db,"insert into "+s+".membership_terms(version,title,body,status,required,effective_at,activated_at,created_by,updated_by) values('pressure-v1','Synthetic','Synthetic','active',true,now()-interval '1 day',now(),$1,$1) returning id",[owner])).id;
   await db.query("update "+s+".booking_settings set require_primary_technician=false,primary_technician_id=null,work_start_time='08:00',work_end_time='22:00',slot_interval_minutes=30,min_advance_days=0,max_advance_days=30");
   await db.query("insert into "+s+".booking_service_types(name) values('Pressure service')");
   const svc=(await one(db,"insert into "+s+".booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Pressure service',30,100,'Pressure service',$1) returning id",[owner])).id;
   const tech=(await one(db,"insert into "+s+".booking_technicians(name,created_by) values('Synthetic technician',$1) returning id",[owner])).id;
   const shop={...t,s,owner,admins,channel,terms,svc,tech,people:[]};shops.push(shop);
   // Fixture-only synthetic source with 50 rewards, actual legacy referral
   // transaction exercised by existing PG17 member-activation tests.
   await db.query("update "+s+".event_tickets set status='draft' where ticket_type='referral' and referral_source_event_ticket_id is null");
   shop.reward=(await one(db,"insert into "+s+".event_tickets(event_ticket_id,title,ticket_type,status,quota,allowed_tier_keys,ends_on,created_by,updated_by) values($1,'Pressure synthetic reward','referral','active',50,array['general','silver','gold','platinum'],current_date+30,'fixture','fixture') returning id",['PRESSURE-REFERRAL-'+index])).id;
   for(let p=0;p<100;p++){
    const n=memberSeq++,line=id(n);
    const member=(await one(db,"insert into "+s+".members(line_user_id,member_code,status,membership_status,is_test_account) values($1,$2,'active','pending',false) returning id",[line,'P-'+n])).id;
    const payload={lineUserId:line,termsId:terms,termsVersion:'pressure-v1',accepted:true,birthday:'1990-01-01',phone:'+8869'+String(n).padStart(8,'0'),surname:'QA',salutation:'mr'};
    const invite='A'+n.toString(16).toUpperCase().padStart(9,'0');
    const person={shop,member,line,payload,invite,request:'PRESSURE-BOOK-'+n,p,booking:null};
    shop.people.push(person);members.push(person);
   }
   return shop;
  }
  const join=async(client,m,replay)=>assert.equal((await one(client,"select "+m.shop.s+".accept_membership_terms_api($1::jsonb) joined",[JSON.stringify(m.payload)])).joined,!replay);
  const bookingArgs=m=>[m.request,m.member,5+Math.floor(m.p/12),String(8+m.p%12).padStart(2,'0')+':00',JSON.stringify([{technicianId:m.shop.tech,items:[{serviceId:m.shop.svc,quantity:1}]}])];
  const booking=async(client,m)=>one(client,"select ("+m.shop.s+".create_group_booking_request_v2($1,$2,(now() at time zone 'Asia/Taipei')::date+$3::int,$4::time,$5::jsonb,'')).id id",bookingArgs(m));
  const cancel=async(client,m,repeat=false)=>{
   const v=(await one(client,'select public.platform_member_direct_cancel_booking($1,$2,$3,$4,null) result',[m.shop.id,m.booking,m.member,m.line])).result;
   assert.equal(v.status,'cancelled');assert.equal(v.alreadyCancelled,repeat);
  };
  // The real legacy occupancy read component (named one-person parent) used
  // by booking-roster-slots.ts. Not a full slot-calculation/Edge benchmark.
  const occupancy=async(client,m,expected)=>{
   const args=bookingArgs(m);
   const row=await one(client,"select count(*)::int n from "+m.shop.s+".bookings where booking_date=(now() at time zone 'Asia/Taipei')::date+$1::int and technician_id=$2 and party_size=1 and status in ('pending','confirmed') and start_time=$3::time",[args[2],m.shop.tech,args[3]]);
   assert.equal(row.n,expected,'occupancy must reflect booking/cancel commit');
  };
  for(const [count,offered] of [[2,50],[5,100],[10,200]]){
   phase='seed-stage-'+count;const stage={shops:count,members:count*100,admins:count*3,ownerAdmins:count,notificationOnlyAdmins:count*2,root:1,waves:[],phaseSamples:{},phaseSummary:{},invariants:[]};metrics.stages.push(stage);checkpoint();
   const prior=shops.length;
   for(let i=prior;i<count;i++)await seedShop(i);
   const newShops=shops.slice(prior),fresh=newShops.flatMap(s=>s.people);
   // Exercise real distinct first joins then deterministic replay; staged
   // offered counts 10/30/50/100/200 with physical cap separately recorded.
   phase='join';
   const joins=fresh.map(m=>asTask(m.line,c=>join(c,m,false)));
   if(count===2){
    let offset=0;
    for(const n of [10,30,50]){await stageWave(h,sessions,stage,'join',joins.slice(offset,offset+n),n);offset+=n;}
    await groups(h,sessions,stage,'join',joins.slice(offset),50);
   }else await groups(h,sessions,stage,'join',joins,offered);
   phase='membership-replay';
   await groups(h,sessions,stage,'membership-replay',fresh.map(m=>asTask(m.line,c=>join(c,m,true))),offered);
   for(const shop of newShops){
    const rows=await one(db,"select count(*)::int n,count(*) filter(where membership_status='active' and joined_at is not null)::int active,(select count(*)::int from "+shop.s+".membership_consents) consents,(select count(*)::int from "+shop.s+".audit_logs where action='MEMBERSHIP_JOIN_CONSENT') joins from "+shop.s+".members");
    assert.deepEqual(rows,{n:100,active:100,consents:100,joins:100});
   }
   stage.invariants.push('one membership/consent/join audit per distinct member and replay no duplication');
   phase='queue';
   // Each tenant has 100 new join events. Drain bounded real queue RPC
   // using independently concurrent calls; retries may claim the same
   // candidate but unique constraints must keep one event/recipient.
   for(let round=0;round<8;round++)await groups(h,sessions,stage,'join-notice-queue',newShops.flatMap(shop=>[0,1].map(i=>asTask(shop.id+':Q'+i,c=>one(c,'select public.platform_queue_member_join_admin_notices($1,20) n',[shop.id])))),offered);
   const jobs=[];
   for(const shop of newShops){
    const row=await one(db,"select count(*)::int n,count(distinct member_id)::int members,count(distinct login_line_user_id)::int admins from platform_private.member_join_admin_notices where tenant_id=$1",[shop.id]);
    assert.deepEqual(row,{n:300,members:100,admins:3});
    const result=await db.query("select id,tenant_id,member_id,login_line_user_id from platform_private.member_join_admin_notices where tenant_id=$1",[shop.id]);
    assert.ok(result.rows.every(j=>shop.admins.includes(j.login_line_user_id)&&shop.people.some(m=>m.member===j.member_id)));
    shop.noticeIds=new Set(result.rows.map(x=>x.id));
    jobs.push(...result.rows.map(x=>({...x,shop})));
   }
   phase='claim';
   const claimed=new Map();
   for(let round=0;round<9;round++)await groups(h,sessions,stage,'join-notice-claim',newShops.flatMap(shop=>[0,1].map(i=>asTask(shop.id+':C'+i,async c=>{
    const v=(await one(c,'select public.platform_claim_member_join_admin_notices($1,20) jobs',[shop.id])).jobs;
    for(const job of v){assert.ok(shop.noticeIds.has(job.id)&&job.attempt===1);assert.ok(!claimed.has(job.id),'duplicate claim');claimed.set(job.id,shop);}
   }))),offered);
   assert.equal(claimed.size,jobs.length);
   phase='fake-receipt';
   await groups(h,sessions,stage,'join-notice-read-finish',jobs.map(j=>asTask(j.login_line_user_id,async c=>{
    const proof=(await one(c,'select public.platform_read_member_join_admin_notice($1,$2,1) job',[j.tenant_id,j.id])).job;
    assert.ok(proof&&proof.channelId===j.shop.channel&&typeof proof.recipientId==='string');
    // SQL-only synthetic acceptance receipt; no configured network provider.
    assert.equal((await one(c,"select public.platform_finish_member_join_admin_notice($1,$2,1,'sent') ok",[j.tenant_id,j.id])).ok,true);
    assert.equal((await one(c,"select public.platform_finish_member_join_admin_notice($1,$2,1,'sent') ok",[j.tenant_id,j.id])).ok,false);
   })),offered);
   for(const shop of newShops){
    const row=await one(db,"select count(*)::int n from platform_private.member_join_admin_notices where tenant_id=$1 and status='sent' and attempt_count=1",[shop.id]);assert.equal(row.n,300);
   }
   stage.invariants.push('exactly three synthetic eligible receivers per join, bounded concurrent claims once, and fake successful receipt once (no real delivery)');
   phase='book';
   await groups(h,sessions,stage,'booking-create',fresh.map(m=>asTask(m.line,async c=>{m.booking=(await booking(c,m)).id;assert.ok(m.booking);})),offered);
   phase='availability';
   await groups(h,sessions,stage,'booking-occupancy-read',fresh.map(m=>asTask(m.line,c=>occupancy(c,m,1))),offered);
   phase='cancel';
   const half=fresh.filter(m=>m.p%2===0);
   await groups(h,sessions,stage,'direct-cancel',half.map(m=>asTask(m.line,c=>cancel(c,m))),offered);
   await groups(h,sessions,stage,'direct-cancel-replay',half.map(m=>asTask(m.line,c=>cancel(c,m,true))),offered);
   await groups(h,sessions,stage,'post-cancel-occupancy',fresh.map(m=>asTask(m.line,c=>occupancy(c,m,m.p%2===0?0:1))),offered);
   for(const shop of newShops){
    const row=await one(db,"select count(*)::int n,count(*) filter(where status='cancelled')::int cancelled,count(*) filter(where status in ('pending','confirmed'))::int active,(select count(*)::int from "+shop.s+".booking_audit_events where action='BOOKING_CANCELLED_DIRECT') direct_audits from "+shop.s+".bookings");
    assert.deepEqual(row,{n:100,cancelled:50,active:50,direct_audits:50});
   }
   stage.invariants.push('one booking per member, no active occupancy after cancellation, no duplicate cancellation audit');
   phase='booking-contention';
   const winners=new Map();
   await groups(h,sessions,stage,'same-slot-contention',newShops.flatMap(shop=>shop.people.filter(m=>m.p%2===0).slice(0,10).map(m=>asTask(m.line,async c=>{
    const input={...m,request:m.request+'-RACE',p:0};
    try{
     const v=await booking(c,input);assert.ok(v.id);
     assert.ok(!winners.has(shop.id),'more than one booking committed for one same-tenant slot');
     winners.set(shop.id,{...input,booking:v.id});return 'ok';
    }catch(e){if(/BOOKING_SLOT_TAKEN|BOOKING_CONFLICT|23P01/.test(String(e.message)+' '+String(e.code||'')))return 'expected_rejected';throw e;}
   }))),offered);
   assert.equal(winners.size,newShops.length);
   for(const value of winners.values())await occupancy(db,value,1);
   // Cancel the winners through the same real RPC, preserving separate history.
   await groups(h,sessions,stage,'contention-winner-cancel',[...winners.values()].map(m=>asTask(m.line,c=>cancel(c,m))),offered);
   for(const value of winners.values())await occupancy(db,value,0);
   stage.invariants.push('ten competing distinct members per shop for one free slot produce exactly one committed booking');
   phase='permission';
   await groups(h,sessions,stage,'cross-shop-permission',newShops.flatMap(shop=>{
    const other=shops.find(t=>t.id!==shop.id),target=shop.people[1],otherMember=other.people[1];
    return [
     ...shop.admins.map(actor=>asTask(actor,async c=>{
      assert.equal((await one(c,'select platform_private.notification_admin_allowed($1,$2,clock_timestamp()) ok',[actor,shop.id])).ok,true);
      assert.equal((await one(c,'select platform_private.notification_admin_allowed($1,$2,clock_timestamp()) ok',[actor,other.id])).ok,false);
     })),
     asTask(otherMember.line,c=>expectedReject(()=>one(c,'select public.platform_member_direct_cancel_booking($1,$2,$3,$4,null)',[shop.id,target.booking,otherMember.member,otherMember.line]),/MEMBERSHIP_REQUIRED|BOOKING_NOT_FOUND/))
    ];
   }),offered);
   stage.invariants.push('notification and member cancellation scope rejects foreign shop identities');
   phase='reward';
   for(const shop of newShops)for(const m of shop.people)await db.query("update "+shop.s+".members set invite_code=$1 where id=$2",[m.invite,m.member]);
   const pairs=newShops.flatMap(shop=>Array.from({length:50},(_,i)=>({shop,a:shop.people[i*2],b:shop.people[i*2+1],key:'PRESSURE-REF-'+shop.id+'-'+i,first:null})));
   const bind=async(c,p)=>(await one(c,"select "+p.shop.s+".bind_member_referral($1,$2,$3) result",[p.a.line,p.b.invite,p.key])).result;
   await groups(h,sessions,stage,'referral-reward',pairs.map(p=>asTask(p.a.line,async c=>{p.first=await bind(c,p);assert.equal(p.first.alreadyApplied,false);})),offered);
   await groups(h,sessions,stage,'referral-reward-replay',pairs.map(p=>asTask(p.a.line,async c=>{const v=await bind(c,p);assert.equal(v.alreadyApplied,true);assert.equal(v.referralId,p.first.referralId);assert.equal(v.rewardEventTicketId,p.first.rewardEventTicketId);})),offered);
   for(const shop of newShops){
    const row=await one(db,"select (select count(*)::int from "+shop.s+".member_referrals r join "+shop.s+".event_tickets e on e.id=r.reward_event_ticket_id where e.referral_source_event_ticket_id=$1) relations,(select count(*)::int from "+shop.s+".event_tickets where referral_source_event_ticket_id=$1) children,(select count(*)::int from "+shop.s+".event_ticket_claims c join "+shop.s+".event_tickets e on e.id=c.event_ticket_id where e.referral_source_event_ticket_id=$1) claims",[shop.reward]);assert.deepEqual(row,{relations:50,children:50,claims:50});
   }
   stage.invariants.push('existing fixture referral reward transaction grants one ticket per unique pair; replay does not consume second quota');
   // Whole population consistency instead of counting only newly added shops.
   assert.equal(new Set(members.map(m=>m.line)).size,count*100);
   assert.equal(new Set(shops.flatMap(s=>s.admins)).size,count*3);
   stage.status='passed';checkpoint();console.log('PRESSURE_STAGE '+JSON.stringify({shops:count,members:count*100,admins:count*3,root:1,invariants:stage.invariants,phaseSummary:stage.phaseSummary}));
  }
  metrics.status='passed';checkpoint();
 }catch(e){metrics.status='stopped';metrics.failure={phase,message:String(e.message).slice(0,500),code:e.code||null};checkpoint();console.log('PRESSURE_STOP '+JSON.stringify(metrics.failure));throw e;}
 finally{if(h)await h.db.close();}
});
