const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const modulePath='../supabase/functions/mobilerun-booking-relay/private-pair.mjs';

function example(){
  const [tenantId,destinationId,routeEpoch,operationId,deviceId,leaseId,jobId]=
    Array.from({length:7},(_,i)=>'10000000-0000-1000-8000-00000000000'+i);
  const scope={tenantId,destinationId,routeEpoch,operationId,deviceId,leaseId,jobId,expiresAt:Date.now()+60000};
  const crop=(kind,value)=>({kind,operationId,width:4,height:3,rgb:new Uint8Array(36).fill(value)});
  return {scope,images:{reply:crop('reply',17),original:crop('original',29)}};
}
const cleared=pair=>[pair.reply.rgb,pair.original.rgb].every(buf=>buf.every(v=>v===0));

test('AC-952-MEM-01: revalidate one immutable scope and erase both crops before the final check',async()=>{
  const {withPrivatePair}=await import(modulePath);
  const {scope,images}=example(),expected={...scope};
  images.reply.rgb=runInNewContext('new Uint8Array(36).fill(17)');
  const checks=[];
  let view,received;
  const ok=withPrivatePair(scope,images,async s=>{
    checks.push([s,view?cleared(view):cleared(images)]);
    return true;
  },(pair,s)=>{
    view=pair;
    received=[s,pair.reply.rgb[0],pair.original.rgb[0],Object.isFrozen(s),Object.isFrozen(pair)];
  });
  scope.tenantId=crypto.randomUUID();
  images.reply.operationId=crypto.randomUUID();
  assert.equal(await ok,true);
  assert.deepEqual(received,[expected,17,29,true,true]);
  assert.deepEqual(checks,[[expected,true],[expected,true]]);
  assert.ok(cleared(images)&&cleared(view));
  assert.equal(await withPrivatePair(expected,view,async()=>true,()=>true),false);
});

test('AC-952-MEM-02: missing, swapped, aliased, oversized or mixed-operation evidence never reaches a reader',async()=>{
  const {withPrivatePair}=await import(modulePath);
  for(const change of [
    (s,p)=>delete p.reply,(s,p)=>[p.original,p.reply]=[p.reply,p.original],
    (s,p)=>p.original.operationId=crypto.randomUUID(),(s,p)=>p.reply.tenantId=crypto.randomUUID(),
    (s,p)=>p.original.rgb=p.reply.rgb,(s,p)=>p.original.rgb=p.reply.rgb.slice(),
    (s,p)=>p.reply.rgb=new Uint8Array(39).fill(9).subarray(3),
    (s,p)=>p.reply.rgb=new Uint8Array(new SharedArrayBuffer(36)),
    (s,p)=>p.reply.width=1.5,(s,p)=>p.original.rgb=new Uint8Array(35),
    (s,p)=>Object.assign(p.original,{width:401,height:400,rgb:new Uint8Array(401*400*3).fill(1)}),
    (s,p)=>Object.assign(p.original,{width:2049,height:1,rgb:new Uint8Array(2049*3).fill(1)}),
    s=>s.expiresAt=Date.now(),s=>s.jobId=s.tenantId,s=>delete s.leaseId,s=>s.deviceId='unknown',
    s=>s.operationId='00000000-0000-0000-0000-000000000000',
  ]){
    const {scope,images}=example();
    change(scope,images);
    let read=false;
    assert.equal(await withPrivatePair(scope,images,async()=>true,()=>{read=true;}),false);
    assert.equal(read,false);
    for(const frame of Object.values(images))assert.ok(frame.rgb.every(v=>v===0));
  }
});

test('AC-952-MEM-03: authorize on both sides and never export an async reader result or exception',async()=>{
  const {withPrivatePair}=await import(modulePath);
  for(const authorize of [true,null,()=>1,()=>({ok:true}),async()=>false,async()=>{throw Error('unavailable');}]){
    const {scope,images}=example();
    let read=false;
    assert.equal(await withPrivatePair(scope,images,authorize,()=>{read=true;}),false);
    assert.equal(read,false);
    assert.ok(cleared(images));
  }
  for(const inspect of [()=>false,()=>({}),()=>{throw Error('private');},async()=>true,async()=>{throw Error('private');},()=>true]){
    const {scope,images}=example();
    let view,n=0;
    const ok=await withPrivatePair(scope,images,async()=>++n===1,pair=>{view=pair;return inspect();});
    assert.equal(ok,false);
    assert.ok(cleared(images)&&cleared(view));
  }
});

test('AC-952-MEM-04: expiry during authorization or inspection closes access, even with a longer lease',async t=>{
  const {withPrivatePair}=await import(modulePath);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  for(const stage of ['grant','read','final']){
    const {scope,images}=example();
    let view,calls=0;
    if(stage==='read')scope.expiresAt=Date.now()+1000;
    const ok=await withPrivatePair(scope,images,async()=>{
      if(++calls===(stage==='grant'?1:2))t.mock.timers.tick(30000);
      return true;
    },pair=>{view=pair;if(stage==='read')t.mock.timers.tick(1000);});
    assert.equal(ok,false);
    assert.ok(cleared(images));
    if(stage==='grant')assert.equal(view,undefined);else assert.ok(cleared(view));
  }
});

test('AC-952-MEM-05: an asynchronous or detached view cannot count as a private inspection',async()=>{
  const {withPrivatePair}=await import(modulePath);
  const first=example();
  let afterYield;
  const asyncInspect=async pair=>{
    await Promise.resolve();
    afterYield=cleared(pair);
    return true;
  };
  assert.equal(await withPrivatePair(first.scope,first.images,async()=>true,asyncInspect),false);
  assert.equal(afterYield,true);
  const second=example();
  let other;
  const transfer=pair=>{
    other=pair.original.rgb;
    structuredClone(pair.reply.rgb,{transfer:[pair.reply.rgb.buffer]}).fill(0);
  };
  assert.equal(await withPrivatePair(second.scope,second.images,async()=>true,transfer),false);
  assert.ok(other.every(v=>v===0));
  assert.ok(cleared(second.images));
});
