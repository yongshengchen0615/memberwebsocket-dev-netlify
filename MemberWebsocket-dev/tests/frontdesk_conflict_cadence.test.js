const {test}=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../frontdesk-conflict-cadence.js');

test('default grid remains 10-minute and historical preferences never activate a new policy',()=>{
 const legacy=policy.effective({conflictDurationMin:700,conflictDurationMax:710});
 assert.deepEqual(legacy,{startStep:10,durationMin:10,durationMax:1430,durationStep:10});
 assert.deepEqual(policy.starts(601,630,legacy),['10:10','10:20','10:30']);
 assert.equal(policy.durations(legacy).length,143);
});

test('duration options are independently based on the minimum, not the clock step or the maximum',()=>{
 const exact={startStep:7,durationMin:30,durationMax:90,durationStep:2};
 assert.deepEqual(policy.durations(exact),Array.from({length:31},(_,i)=>30+2*i));
 assert.deepEqual(policy.durations({...exact,durationMin:31,durationMax:38}),[31,33,35,37]);
 assert.equal(policy.acceptsDuration(38,{...exact,durationMin:31,durationMax:38}),false);
 assert.equal(policy.acceptsDuration(38.5,exact),false);
});

test('start choices are minute-accurate, inclusive on-grid, and restart the clock cadence at midnight',()=>{
 const custom={...policy.effective(),startStep:7};
 assert.deepEqual(policy.starts(1433,1447,custom),['23:55','00:00','00:07']);
 assert.deepEqual(policy.starts(601,601,custom),[]);
 assert.deepEqual(policy.starts(602,602,custom),['10:02']);
 assert.deepEqual(policy.starts(null,610,custom),[]);
});

test('policy integers are strict; invalid, partial, reversed or unbounded policies do not affect legacy behavior',()=>{
 const base=policy.effective();
 for(const value of [null,{},[],{...base,startStep:0},{...base,startStep:'2'},
  {...base,durationStep:2.5},{...base,durationMin:40,durationMax:39},{...base,durationMax:1440}]){
  assert.equal(policy.valid(value),false);
  assert.deepEqual(policy.effective({conflictCadence:value}),base);
 }
});

test('settings Edge carries a strict cadence through the existing versioned preferences save',async()=>{
 const {frontdeskAdmin}=await import('../supabase/functions/_shared/frontdesk-admin.mjs');
 const calls=[];
 const actor='U'+'2'.repeat(32), tenant={id:'10000000-0000-4000-8000-000000000001',features:{booking:true,frontdesk:true}};
 const args={actor,tenant,issuedAt:new Date('2026-12-06T01:00:00Z'),db:{rpc:async(name,body)=>{
  calls.push([name,body]); return {data:{version:7},error:null};
 }}};
 const cadence={startStep:7,durationMin:30,durationMax:90,durationStep:2};
 const body={action:'platform.frontdesk.preferences.save',requestId:'10000000-0000-4000-8000-000000000008',
  expectedVersion:6,preferences:{pageTitle:' 櫃檯 ',conflictCadence:{...cadence,extra:'ignored'}}};
 await frontdeskAdmin({...args,body});
 assert.equal(calls[0][0],'platform_frontdesk_admin');
 assert.deepEqual(calls[0][1].p_body.preferences,{pageTitle:'櫃檯',conflictCadence:cadence});
 assert.equal(calls[0][1].p_body.expectedVersion,6);
 await assert.rejects(()=>frontdeskAdmin({...args,body:{...body,preferences:{pageTitle:'櫃檯',
  conflictCadence:{...cadence,durationStep:'2'}}}}),/衝突預約/);
 assert.equal(calls.length,1);
});
