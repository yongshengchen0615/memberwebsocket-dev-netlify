'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');const {performance}=require('node:perf_hooks');
const dbFactory=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const fixture=require('../MemberWebsocket-dev/tests/integration/fixtures/admin-roster-registration.cjs');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const one=async(c,q,a=[]) => (await c.query(q,a)).rows[0];
const pct=(xs,p)=>Number(xs.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(xs.length*p)-1)].toFixed(2));
const addDay=(d,n)=>{const v=new Date(d+'T00:00:00Z');v.setUTCDate(v.getUTCDate()+n);return v.toISOString().slice(0,10);};
const report={source:'da9b52fc3c48d0c6cd967c9b94318f3c85ce5a21',scope:'existing module-selected modern admin roster registration fixture, actual writer; not all current Edge/HTTP',status:'running',rounds:[]};
const save=()=>fs.writeFileSync('pressure-modern-roster.json',JSON.stringify(report,null,2));
async function measured(h,clients,stage,tasks){
 const samples=[],waitCounts={},latency=[],results=[],errors=[];
 let ended=false;
 const selected=clients.slice(0,tasks.length);
 const poll=(async()=>{while(!ended){
  const rows=(await h.db.query("select coalesce(wait_event_type,'on-CPU-or-runnable') category,count(*)::int n from pg_stat_activity where datname=current_database() and application_name='modern-roster-pressure' and state='active' group by 1")).rows;
  samples.push(rows.reduce((a,b)=>a+b.n,0));
  for(const {category,n} of rows)waitCounts[category]=(waitCounts[category]||0)+n;
  await pause(5);
 }})().catch(e=>errors.push('monitor:'+e.message));
 const started=performance.now();
 let unlock;const gate=new Promise(r=>unlock=r);
 const runners=selected.map(async(c,i)=>{await gate;const start=performance.now();try{results[i]={ok:true,data:await tasks[i](c)}}catch(e){results[i]={ok:false,code:e.code||null,message:String(e.message).slice(0,160)}}finally{latency[i]=performance.now()-start;}});
 unlock();await Promise.all(runners);ended=true;await poll;
 const row={stage,operations:tasks.length,physicalClients:selected.length,distinctBackendPids:new Set(selected.map(c=>c.pidMeasured)).size,issuedInFlightPeak:selected.length,sampledPgActivePeak:Math.max(0,...samples),waitCategoryObservations:waitCounts,activeSamples:samples.length,p50_ms:pct(latency,.5),p95_ms:pct(latency,.95),p99_ms:pct(latency,.99),elapsed_ms:Number((performance.now()-started).toFixed(2)),rawLatencyMs:latency,errors,successes:results.filter(x=>x.ok).length,rejections:results.filter(x=>!x.ok).map(x=>({code:x.code,message:x.message}))};
 report.rounds.push(row);save();console.log('MODERN_ROSTER_WAVE '+JSON.stringify(row));
 if(errors.length)throw Error('PRESSURE_MONITOR_ERROR');
 return results;
}

test('bounded actual modern admin roster writer: nonoverlap same tenant/day vs across tenants', {timeout:8*60*1000}, async()=>{
 save();let h;let phase='setup';
 try{
  h=await fixture({...await dbFactory(),secondShop:'modern-roster-pressure-second'});
  const db=h.db,owner=h.owner,first={id:h.t.id,s:h.s,svc:h.svc,tech:h.tech},second=h.secondShop;
  assert.match(db.name,/^ci_booking_[a-f0-9]{32}$/);
  assert.ok(second&&second.id!==first.id);const s=second.runtime_schema;
  assert.match(s,/^business_[a-f0-9]{32}$/);
  // Extend only the established synthetic second-shop fixture schema to
  // match the first fixture; no product DDL or actual target used.
  await db.exec("alter table "+s+".bookings add column if not exists rejection_reason text;alter table "+s+".booking_participants add column if not exists gender text;alter table "+s+".booking_services add column if not exists female_requires_female_technician boolean not null default false;alter table "+s+".booking_technicians add column if not exists gender text not null default 'unspecified';alter table "+s+".booking_technicians add column if not exists allowed_service_ids uuid[];alter table "+s+".booking_settings add column if not exists allow_member_onsite_female boolean not null default true;alter table "+s+".booking_settings add column if not exists allow_member_onsite_general boolean not null default true;");
  await db.query("insert into "+s+".booking_service_types(name) values('Pressure modern')");
  const svc=(await one(db,"insert into "+s+".booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Pressure modern',30,100,'Pressure modern',$1) returning id",[owner])).id;
  const tech=(await one(db,"insert into "+s+".booking_technicians(name,gender,created_by) values('Synthetic alternate owner shop','male',$1) returning id",[owner])).id;
  await db.query("update "+s+".booking_settings set technician_hours_enabled=true,max_party_size=3,max_advance_days=30,require_primary_technician=true,primary_technician_id=$1,slot_interval_minutes=30",[tech]);
  await db.query("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time) values($1,$2,'18:00','23:00')",[second.id,tech]);
  const other={id:second.id,s,svc,tech};
  assert.ok((await one(db,"select to_regprocedure($1) fn",[s+'.admin_create_roster_phone_booking(text,text,date,time without time zone,text,text,text,jsonb,text)'])).fn,'second shop requires the actual writer');
  const clients=await Promise.all(Array.from({length:4},()=>db.connect()));
  for(const c of clients){await c.query("set application_name='modern-roster-pressure'");await c.query('set role service_role');c.pidMeasured=(await one(c,'select pg_backend_pid() pid')).pid;}
  assert.equal(new Set(clients.map(c=>c.pidMeasured)).size,4);
  const people=shop=>JSON.stringify([{gender:'male',technicianId:shop.tech,items:[{serviceId:shop.svc,quantity:1}]}]);
  const write=(shop,day,time)=>async c=>(await one(c,"select "+shop.s+".admin_create_roster_phone_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) v",['PHONE-'+crypto.randomUUID(),owner,day,time,'','mr',null,people(shop),''])).v;
  const windows=['18:00','19:00','20:00','21:00'];
  // Alternate phase order over three independent dates. Every round performs
  // the same number of 30-minute non-overlapping, named bookings.
  for(let i=0;i<3;i++){
   const day1=addDay(h.day,2*i),day2=addDay(h.day,2*i+1);
   const same=async()=>{phase='same-shop-'+i;const results=await measured(h,clients,phase,windows.map(t=>write(first,day1,t)));assert.equal(results.filter(x=>x.ok).length,4);};
   const cross=async()=>{phase='across-shops-'+i;const results=await measured(h,clients,phase,[write(first,day2,windows[0]),write(other,day2,windows[0]),write(first,day2,windows[1]),write(other,day2,windows[1])]);assert.equal(results.filter(x=>x.ok).length,4);};
   if(i%2===0){await same();await cross();}else{await cross();await same();}
   const a=(await one(db,"select count(*)::int n from "+first.s+".bookings where request_id like 'PHONE-%' and booking_date=$1 and status='confirmed'",[day1])).n;
   const x=(await one(db,"select count(*)::int n from "+first.s+".bookings where request_id like 'PHONE-%' and booking_date=$1 and status='confirmed'",[day2])).n;
   const y=(await one(db,"select count(*)::int n from "+other.s+".bookings where request_id like 'PHONE-%' and booking_date=$1 and status='confirmed'",[day2])).n;
   assert.deepEqual([a,x,y],[4,2,2],'both shops retain distinct nonoverlapping records');
  }
  phase='same-slot-contender';
  const raceDay=addDay(h.day,6);
  const results=await measured(h,clients,phase,[write(first,raceDay,'18:00'),write(first,raceDay,'18:00')]);
  assert.equal(results.filter(x=>x.ok).length,1);
  assert.match(results.find(x=>!x.ok).message,/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  const n=(await one(db,"select count(*)::int n from "+first.s+".bookings where request_id like 'PHONE-%' and booking_date=$1 and start_time='18:00' and status='confirmed'",[raceDay])).n;
  assert.equal(n,1);
  report.status='passed';save();console.log('MODERN_ROSTER_COMPLETE '+JSON.stringify({status:report.status,rounds:report.rounds.length,physicalPids:4,nonOverlapBookings:24,expectedRejected:1,source:report.source}));
 }catch(e){report.status='stopped';report.failure={phase,code:e.code||null,message:String(e.message).slice(0,500)};save();console.log('MODERN_ROSTER_STOP '+JSON.stringify(report.failure));throw e;}
 finally{if(h)await h.db.close();}
});
