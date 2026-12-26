'use strict';
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module'),{createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict');
const sha=b=>createHash('sha256').update(b).digest('hex');
const settings=['general','silver','gold','platinum'].map((tier_key,i)=>({
 tier_key,tier_label:['銅級會員','銀級會員','金級會員','白金會員'][i],
 required_service_minutes:[0,180,600,1200][i],style_key:['ocean','rose','mint','gold'][i],
 point_tickets_per_use:2,event_tickets_per_day:1,max_online_booking_days:20,min_online_booking_days:0,
 activity_bonus_percent:0,friend_booking_bonus_percent:0,companion_booking_bonus_percent:0,activity_bonus_points:0,
 show_monthly_privileges:true,updated_at:'2026-12-26T10:00:00Z'
}));
const make=(n,f)=>Array.from({length:n},(_,i)=>f(i));
function data({member,event},kind){
 const ticket=i=>({...event,id:'id-'+i,event_ticket_id:'event-'+i,title:'合成活動'+i,ticket_type:'coupon',allowed_tier_keys:['general']});
 const owned=kind==='mixed'||kind==='detail',used=owned||kind==='used',transferred=owned||kind==='sent';
 const events=owned?make(100,ticket):[];
 const active=events.map((r,i)=>({member_id:member.id,event_ticket_id:r.id,claim_id:'claim-'+i,status:'available',ticket_type:'coupon',ticket_title:r.title}));
 const history=used?make(80,i=>({member_id:member.id,event_ticket_id:'archived-'+i,claim_id:'old-'+i,status:'used',ticket_title:'合成歷史'+i,ticket_type:'coupon',used_at:'2026-12-26T12:00:00Z',event_tickets:ticket(200+i)})):[];
 const transfers=transferred?make(20,i=>({sender_member_id:member.id,event_ticket_id:'sent-'+i,claim_id:'sent-'+i,created_at:'2026-12-24T12:00:00Z',event_tickets:ticket(300+i),receiver:{display_name:'合成'}})):[];
 return {membership_tier_settings:settings,event_tickets:events,event_ticket_claims:[...active,...history],event_ticket_transfers:transfers};
}
function harness(root){
 // One synthetic fixture for both handlers, resolving each API under its own root.
 const spec=path.resolve(root,'MemberWebsocket-dev/tests/api_performance.test.js');
 const src=fs.readFileSync(path.resolve('MemberWebsocket-dev/tests/api_performance.test.js'),'utf8');
 const boundary=src.indexOf("for (const mode of ['create'");
 assert.ok(boundary>0,'fixture boundary changed');
 const env=Function('require','__dirname',src.slice(0,boundary)+'\nreturn {api,database,member,identity,event}')(createRequire(spec),path.dirname(spec));
 const impl=env.api({entitlements:{membershipTierEnabled:true}});
 const sourceSha=sha(fs.readFileSync(path.resolve(root,'MemberWebsocket-dev/supabase/functions/api/index.ts')));
 return {sourceSha,run:async(kind,lag)=>{
   const db=env.database({rows:data(env,kind)});
   const from=db.from.bind(db),rpc=db.rpc.bind(db),received=[],called=[];
   const step=async(table,result)=>{
    called.push(table);
    if(lag)await delay(lag);
    const value=await result;
    received.push({table,bytes:Buffer.byteLength(JSON.stringify(value.data??null))});
    return value;
   };
   db.from=(table)=>{
    const q=from(table),original=q.then.bind(q);
    q.then=(ok,fail)=>step(table,new Promise(original)).then(ok,fail);
    return q;
   };
   db.rpc=(op,args)=>step(op,rpc(op,args));
   const action=kind==='detail'?'user.event.ticket.detail':'user.event.bootstrap';
   const start=performance.now();
   const result=await impl.handleAction(db,env.identity,action,{eventTicketId:'event-30',compact:false});
   const ms=performance.now()-start;
   if(kind==='detail')assert.equal(result.offer.ticket.eventTicketId,'event-30');
   if(kind==='mixed'){assert.equal(result.offers.length,100);assert.equal(result.usedTickets.length,100);}
   assert.equal(called.length,received.length);
   assert.equal(db.calls.length,called.length);
   const tier=received.filter(x=>x.table==='membership_tier_settings');
   const response=JSON.stringify(result),sum=rows=>rows.reduce((n,r)=>n+r.bytes,0);
   return {ms,tierReads:tier.length,tierBytes:sum(tier),dbCalls:called.length,dbBytes:sum(received),responseBytes:Buffer.byteLength(response),responseSha:sha(response),calls:called,writes:db.writes};
 }};
}
assert.ok(process.argv[2],'Pass the extracted TEST source root as described in 455-event-wallet.md');
const inputs={base:harness(process.argv[2]),after:harness(process.cwd())};
assert.equal(inputs.base.sourceSha,'fff81ad245e70319de00805b673321422d6a351559a9b416e7691e5e6f832b84');
const summary={node:process.version,sourceSha:Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.sourceSha])),scenarios:{}};
const percentile=(samples,p)=>Number(samples.slice().sort((a,b)=>a-b)[Math.ceil(p*samples.length)-1].toFixed(3));
(async()=>{
 for(const kind of ['mixed','used','sent','empty','detail']){
  const n=kind==='mixed'?32:8,lag=kind==='mixed'?10:0;
  const runs={};
  let responseSha;
  for(let i=-3;i<n;i++){
   const order=Object.keys(inputs);if(i%2)order.reverse();
   for(const key of order){
    const r=await inputs[key].run(kind,lag);
    responseSha??=r.responseSha;
    assert.equal(responseSha,r.responseSha,'different response in '+kind);
    if(i>=0)(runs[key]??=[]).push(r);
   }
  }
  summary.scenarios[kind]={n,lag};
  for(const [key,entries] of Object.entries(runs)){
   const {ms,...metrics}=entries[0];
   for(const {ms,...current} of entries)assert.deepEqual(current,metrics);
   const samples=entries.map(row=>Number(row.ms.toFixed(3)));
   summary.scenarios[kind][key]={...metrics,p50:percentile(samples,0.50),p95:percentile(samples,0.95),samples};
  }
 }
 process.stdout.write(JSON.stringify(summary,null,2)+'\n');
})().catch(e=>{console.error(e);process.exitCode=1;});
