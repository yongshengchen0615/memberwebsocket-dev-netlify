'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const database=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const fixture=require('../MemberWebsocket-dev/tests/integration/fixtures/admin-roster-registration.cjs');
const report={source:'da9b52fc3c48d0c6cd967c9b94318f3c85ce5a21',scope:'test-only actual planner comparison; no product mutation or shared test environment',cases:[],measurements:[]};
const save=()=>fs.writeFileSync('pressure-roster-plan.json',JSON.stringify(report,null,2));
const one=async(c,q,a=[]) => (await c.query(q,a)).rows[0];
const addDay=(d,n)=>{const v=new Date(d+'T00:00:00Z');v.setUTCDate(v.getUTCDate()+n);return v.toISOString().slice(0,10);};
const pct=(xs,p)=>Number(xs.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(xs.length*p)-1)].toFixed(4));
const anchor=`     -- With no assigned staff there is no technician buffer, but an
     -- active shopwide phone booking still owns its actual time range.
     and not exists (
       select 1 from %1$I.bookings b
       where b.request_id like 'PHONE-%%' and not b.roster_civil_date and b.status in ('pending','confirmed')
         and b.id is distinct from $4
         and b.start_at<$2+make_interval(mins=>
           (select max(duration) from requested_services)+coalesce($8,(
             select duration_minutes from %1$I.booking_services
             where id='00000000-0000-4000-8000-000000000010'::uuid),0))
         and b.end_at>$2
     )
`;
const sig='platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)';
function inspectPlan(plan){
 const nodes=[];
 const walk=x=>{if(x['Relation Name']==='bookings')nodes.push({alias:x.Alias,type:x['Node Type'],loops:x['Actual Loops'],hits:x['Shared Hit Blocks']||0,reads:x['Shared Read Blocks']||0,rows:x['Actual Rows'],filter:!!x.Filter});for(const p of x.Plans||[])walk(p);};
 walk(plan.Plan);
 return {bookingsNodes:nodes,planningMs:plan['Planning Time'],executionMs:plan['Execution Time'],hits:plan.Plan['Shared Hit Blocks'],reads:plan.Plan['Shared Read Blocks']};
}
test('actual final planner duplicate legacy-phone scan: bounded plan evidence and equality', {timeout:8*60*1000}, async()=>{
 let h;let phase='fixture';
 try{
  h=await fixture(await database());const {db,s,owner,tech,svc,day}=h;
  assert.match(db.name,/^ci_booking_[a-f0-9]{32}$/);
  const [source]=(await db.query('select pg_get_functiondef($1::regprocedure) source',[sig])).rows.map(x=>x.source);
  assert.equal(source.split(anchor).length,2,'exact legacy zero-buffer predicate must occur once');
  assert.ok(source.includes("b.request_id like 'PHONE-%%' and not b.roster_civil_date and b.status in ('pending','confirmed')"));
  assert.ok(source.includes("b.end_at>$2-make_interval(mins=>$5)"),'wider legacy-phone check must remain');
  assert.ok(source.includes("b.start_at<$2+make_interval(mins=>total.total_minutes+$5)"),'wider upper bound must remain');
  const candidate=source.replace(anchor,'');
  const types=['uuid','timestamp','jsonb','uuid','integer','uuid[]','boolean','integer'];
  const extract=src=>src.match(/execute format\(\$sql\$([\s\S]*?)\$sql\$,s\)/i)[1]
    .replaceAll('%1$I','"'+s+'"').replaceAll('%%','%')
    .replace(/\$([1-8])\b/g,(m,n)=>'('+m+'::'+types[Number(n)-1]+')');
  const queries=[extract(source),extract(candidate)];
  assert.equal(source.length-candidate.length,anchor.length);
  phase='legacy synthetic occupancy';
  await db.query("update "+s+".booking_settings set technician_hours_enabled=false,require_primary_technician=false,primary_technician_id=null,work_start_time='18:00',work_end_time='02:00'");
  await db.query("update "+s+".booking_services set duration_minutes=60 where id=$1",[svc]);
  await db.query("update platform_private.technician_schedules set work_start_time='18:00',work_end_time='02:00' where tenant_id=$1",[h.t.id]);
  // Existing fixture adds tenant-only roster columns after the legacy writer
  // was provisioned (its composite return has 40 vs 42 columns). Seed only
  // a synthetic legacy header, with the real existing occupancy trigger on.
  const legacyMinutes=(await one(db,"select sum(duration_minutes)::int n from "+s+".booking_services where id in ($1,'00000000-0000-4000-8000-000000000010')",[svc])).n;
  const legacy=await db.transaction(async tx=>{
const id=(await one(tx,"insert into "+s+".bookings(request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,member_note,admin_note,contact_source,contact_surname,contact_salutation,contact_phone,technician_id,confirmed_by,confirmed_at,party_size,roster_civil_date) values($1,$2,null,$3,'23:30',('23:30'::time+make_interval(mins=>$4))::time,$4,'confirmed','','','custom','Synthetic','mr','0000000000',null,$5,clock_timestamp(),1,false) returning id",[h.nonce(),svc,day,legacyMinutes,owner])).id;
    const participant=(await one(tx,"insert into "+s+".booking_participants(booking_id,position,technician_id) values($1,1,null) returning id",[id])).id;
    await tx.query("insert into "+s+".booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity,service_type,counts_toward_membership) select $1,k.id,k.title,k.duration_minutes,k.price_amount,1,k.service_type,k.counts_toward_membership from "+s+".booking_services k where id in ($2,'00000000-0000-4000-8000-000000000010')",[id,svc]);
    await tx.query("insert into "+s+".booking_participant_items(participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity) select $1,k.id,k.title,k.duration_minutes,k.price_amount,1 from "+s+".booking_services k where id in ($2,'00000000-0000-4000-8000-000000000010')",[participant,svc]);
    await tx.query("insert into "+s+".booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata) values($1,'admin','BOOKING_PHONE_CREATED','booking',$2,'success','{\"source\":\"phone\",\"partySize\":1}')",[owner,id]);
    return id;
  });
  const occupied=await one(db,"select start_at::text starts,end_at::text ends,roster_civil_date roster from "+s+".bookings where id=$1",[legacy]);
  assert.equal(occupied.roster,false);
  await db.query("update "+s+".booking_settings set technician_hours_enabled=true,slot_buffer_minutes=0");
  report.legacyOccupancy={starts:occupied.starts,ends:occupied.ends,roster:occupied.roster};
  const people=which=>JSON.stringify([{gender:'male',technicianId:which,items:[{serviceId:svc,quantity:1}]}]);
  const store=(await one(db,"select duration_minutes minutes from "+s+".booking_services where id='00000000-0000-4000-8000-000000000010'")).minutes;
  const args=(stamp,who,buf,exclude=null,storeMinutes=store)=>[h.t.id,stamp,people(who),exclude,buf,'{'+tech+','+h.b+'}',false,storeMinutes];
  const scenarios=[
   ['nonoverlap named',day+' 21:00',tech,null],['overlap named',day+' 23:30',tech,null],
   ['cross-midnight named',addDay(day,1)+' 00:00',tech,null],['near-boundary named',addDay(day,1)+' 00:30',tech,null],
   ['later named',addDay(day,1)+' 01:00',tech,null],['overlap onsite',day+' 23:30',null,null],
   ['cross-midnight onsite',addDay(day,1)+' 00:00',null,null],['exclude exact booking',day+' 23:30',tech,legacy]
  ];
  phase='actual query equality';
  for(const [label,stamp,who,exclude] of scenarios)for(const buf of [0,15,60])for(const useStore of [store,null]){
   const a=args(stamp,who,buf,exclude,useStore);
   const before=(await db.query(queries[0],a)).rows;
   const after=(await db.query(queries[1],a)).rows;
   assert.deepEqual(after,before,label+' buffer '+buf);
   const fn=(await one(db,'select '+sig.slice(0,sig.indexOf('('))+'($1,$2,$3,$4,$5,$6,$7,$8) v',a)).v;
   const raw=before[0]?Object.values(before[0])[0]:null;
   assert.deepEqual(fn,raw,'raw query equals actual unmodified function');
   if(/overlap|cross-midnight/.test(label)&&label!=='nonoverlap named')assert.equal(raw,null,label);
   if(label==='nonoverlap named'||label==='exclude exact booking')assert.ok(raw,label);
   report.cases.push({label,buf,storeOverride:useStore!==null,available:raw!==null});
  }
  phase='paired EXPLAIN ANALYZE bounded';
  for(const [label,stamp,who,exclude] of [scenarios[0],scenarios[1],scenarios[2],scenarios[3]])for(const buf of [0,15,60]){
   const a=args(stamp,who,buf,exclude);
   for(let i=0;i<6;i++)for(const variant of (i%2===0?[0,1]:[1,0])){
    const e=await one(db,'explain (analyze,buffers,format json) '+queries[variant],a);
    report.measurements.push({label,buf,variant,round:i,...inspectPlan(Object.values(e)[0][0])});
   }
  }
  for(const variant of [0,1]){
   const v=report.measurements.filter(x=>x.variant===variant);
   const exec=v.map(x=>x.executionMs),hits=v.map(x=>x.hits||0),loops=v.map(x=>x.bookingsNodes.reduce((a,n)=>a+n.loops,0));
   const summary={variant,observations:v.length,executionP50Ms:pct(exec,.5),executionP95Ms:pct(exec,.95),executionP99Ms:pct(exec,.99),medianHits:pct(hits,.5),scanLoopsSum:loops.reduce((a,b)=>a+b,0),staticBookingNodesMin:Math.min(...v.map(x=>x.bookingsNodes.length)),staticBookingNodesMax:Math.max(...v.map(x=>x.bookingsNodes.length))};
   console.log('ROSTER_PLAN_EXPLAIN '+JSON.stringify(summary));
  }
  // Apply candidate only to this disposable fixture and repeat exact real
  // writer rejection/rollback, owner check and nonoverlap acceptance.
  phase='candidate actual writer smoke';
  await db.exec(candidate);
  const c=await db.connect();await c.query('set role service_role');
  const write=(nonce,actor,stamp,time,person=tech)=>one(c,"select "+s+".admin_create_roster_phone_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) v",[nonce,actor,stamp,time,'','mr',null,people(person),'']);
  const bad=h.nonce();await assert.rejects(write(bad,owner,addDay(day,1),'00:00'),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  assert.equal((await one(db,"select count(*)::int n from "+s+".bookings where request_id=$1",[bad])).n,0);
  const unauthorized=h.nonce();await assert.rejects(write(unauthorized,'U'+'9'.repeat(32),addDay(day,2),'20:00'),/ADMIN_REQUIRED/);
  const good=h.nonce(),first=await write(good,owner,addDay(day,2),'20:00'),again=await write(good,owner,addDay(day,2),'20:00');
  assert.equal(first.v.status,'confirmed');assert.equal(first.v.id,again.v.id);
  const overlap=h.nonce();await assert.rejects(write(overlap,owner,addDay(day,2),'20:00'),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  const count=await one(db,"select count(*)::int n from "+s+".bookings where request_id=any($1::text[])",['{'+[bad,unauthorized,good,overlap].join(',')+'}']);
  assert.equal(count.n,1);
  report.status='passed';report.caseCount=report.cases.length;report.actualWriter={crossMidnightDenied:true,overlapDenied:true,wrongActorDenied:true,idempotentReplay:true,noPartialRows:true};save();console.log('ROSTER_PLAN_COMPLETE '+JSON.stringify({cases:report.caseCount,occupancy:report.legacyOccupancy,actualWriter:report.actualWriter,source:report.source}));
 }catch(e){report.status='stopped';report.failure={phase,code:e.code||null,message:String(e.message).slice(0,700)};save();console.log('ROSTER_PLAN_STOP '+JSON.stringify(report.failure));throw e;}
 finally{if(h)await h.db.close();}
});
