// Offline synthetic pixels only. All provenance, redaction regions and access
// snapshots here represent independent trusted inputs, never a client payload.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const storage=import('../../validation/952-private-frames.mjs');
const evidence=import('../../validation/952-dual-shot-prototype.mjs');
function frame(kind,id,seq,scope) {
  return {...scope,id,kind,sequence:seq,capturedAt:100+seq*2,captureAttested:true,
    raster:{width:4,height:2,rgb:new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24])},
    redaction:{verified:true,frameId:id,operationId:scope.operationId,kind,
      crop:{x:1,y:0,w:2,h:2},sensitive:[{x:2,y:1,w:2,h:1}]}};
}
async function fixture() {
  const {createPrivateFrameFixture,redactFrame}=await storage;
  const operation={id:'op',tenantId:'shop-a',roomKey:'room-a',deviceId:'device',leaseId:'lease',
    captureSource:'trusted-native-collector',roomVerified:true,authorizedAtCapture:true,
    authorizationVersion:'v1',leaseValidAtCapture:true};
  const {id:operationId,tenantId,roomKey,deviceId,leaseId,authorizationVersion}=operation;
  const scope={operationId,tenantId,roomKey,deviceId,leaseId};
  const first={...frame('incoming_quote','one',1,scope),incoming:true,nativeQuote:true,nativeQuoteKey:'question'};
  const second={...frame('jumped_original','two',2,scope),outgoing:true,nativeOriginalKey:'original'};
  second.raster.rgb[3]=99;
  for(const f of [first,second]) f.sha256=redactFrame(f).sha256;
  const nativeJump={...scope,kind:'native_quote',eventId:'tap',sourceQuoteKey:'question',targetMessageKey:'original',
    fromCaptureId:'one',toCaptureId:'two',independentlyVerified:true,usedSearch:false,roomStayedVerified:true,
    sourceDirection:'incoming',originalDirection:'outgoing',performedAt:103};
  const pair={operation,first,second,nativeJump};
  const server={time:110,access:{role:'root',active:true,tenantId,roomKey,authorizationVersion,enabled:true}};
  const store=createPrivateFrameFixture({retentionMs:100,now:()=>server.time,currentAccess:()=>server.access});
  return {server,store,pair};
}
test('AC952 privacy: crop to approved pixels, black out sensitive overlap and discard unrelated data',async()=>{
  const {pair,store}=await fixture();
  const {canReleaseDevice}=await evidence;
  const ack=store.save(pair);
  assert.notEqual(ack.first.id,ack.second.id);
  assert.equal(JSON.stringify(ack).includes('rgb'),false);
  const {first,second}=store.read('op');
  assert.deepEqual(Object.keys(first).sort(),['height','rgb','width']);
  assert.deepEqual([...first.rgb],[4,5,6,7,8,9,16,17,18,0,0,0]);
  assert.equal(second.rgb[0],99);
  first.rgb.fill(0);pair.first.raster.rgb.fill(0);
  assert.equal(store.read('op').first.rgb[0],4);
  const cycle={managed:true,leaseValid:true,deviceId:'device',leaseId:'lease',workRechecked:true,
    relayPending:0,otherPending:0,pairs:[pair]};
  assert.equal(canReleaseDevice(cycle),false);
  pair.first.receipt=ack.first;
  assert.equal(canReleaseDevice(cycle),false);
  pair.second.receipt=ack.second;
  assert.equal(canReleaseDevice(cycle),true);
});
test('AC952 privacy: incomplete, mismatched or unverified pairs leave no partial object',async()=>{
  const {pair,store}=await fixture();
  for(const change of [
    p=>delete p.first, p=>delete p.second.raster, p=>p.second.roomKey='other',
    p=>p.nativeJump.independentlyVerified=false, p=>p.first.redaction.verified=false,
    p=>p.second.redaction.frameId='one', p=>p.second.redaction.operationId='another',
    p=>p.second.redaction.crop={x:0,y:0,w:4,h:2},p=>p.first.redaction.crop.x=-1,
    p=>p.first.redaction.crop.h=2.1,p=>p.first.redaction.sensitive=null,
    p=>p.first.redaction.sensitive=[{x:0,y:0,w:4,h:2}],p=>p.second.raster.rgb[3]++,
    p=>p.second.raster.rgb=new Uint8Array(7),p=>p.second.raster.width=Infinity,
  ]){
    const p=structuredClone(pair);
    change(p);
    assert.equal(store.save(p),null);
    assert.equal(store.read('op'),null);
  }
});
test('AC952 privacy: authorization, shop, room and route revision rechecked on every read',async()=>{
  const {pair,server,store}=await fixture();
  const current=server.access;
  const ack=store.save(pair);
  for(const patch of [{role:'admin'},{active:false},{tenantId:'other'},{roomKey:'other'},
    {enabled:false},{authorizationVersion:'v2'}]){
    server.access={...current,...patch};
    assert.equal(store.read('op'),null);
  }
  server.access=current;
  assert.deepEqual(store.save(pair),ack);
  const altered=structuredClone(pair);altered.operation.tenantId='shop-b';
  assert.equal(store.save(altered),null);
  assert.equal(store.read('missing'),null);
  assert.equal(store.read('op').second.rgb[0],99);
});
test('AC952 privacy: replay cannot extend retention from acquisition, explicit cleanup removes expired pairs',async()=>{
  const {pair,server,store}=await fixture();
  const ack=store.save(pair);
  server.time=201;
  assert.deepEqual(store.save(pair),ack);
  const saved=store.read('op');
  assert.equal(saved.expiresAt,202);
  assert.equal(saved.capturedAt,pair.first.capturedAt);
  assert.equal(saved.operationId,'op');
  assert.equal(saved.roomKey,pair.operation.roomKey);
  assert.equal(saved.authorizationVersion,pair.operation.authorizationVersion);
  assert.equal(saved.tenantId,pair.operation.tenantId);
  server.time=202;
  assert.equal(store.purge(),1);
  assert.equal(store.purge(),0);
  assert.equal(store.read('op'),null);
  assert.equal(store.save(pair),null);
  const next=await fixture();next.store.save(next.pair);next.server.time=202;
  assert.equal(next.store.read('op'),null);
});
test('AC952 privacy: changes after capture block storage, and stale acknowledgements cannot be reused for another quote',async()=>{
  const {pair,store,server}=await fixture();
  const current=server.access;
  for(const patch of [{enabled:false},{tenantId:'other'},{roomKey:'other'},{authorizationVersion:'v2'}]){
    server.access={...current,...patch};
    assert.equal(store.save(pair),null);
  }
  server.access=current;
  assert.equal(store.read('op'),null);
  assert.ok(store.save(pair));
  pair.first.nativeQuoteKey=pair.nativeJump.sourceQuoteKey='otherQuote';
  assert.equal(store.save(pair),null);
});

test('AC952-R02-02 root evidence responses project the selected crop only, never raw metadata or images into the index',async()=>{
  const {relayEvidenceResponse}=await import('../supabase/functions/_shared/relay-evidence-response.mjs');
  const scope={tenantId:'test-shop',roomKey:'room-1',authorizationVersion:'v1'};
  const header={operationId:'op-a',capturedAt:10,expiresAt:50,missing:null};
  const crop={width:1,height:1,rgb:'AQID'};
  const sample={...scope,...header,first:{...crop,original:'discard'},second:{...crop,url:'discard'},
    receipt:'discard',fullFrame:'discard'};
  const read=(row,selected='op-a',time=20)=>relayEvidenceResponse(row,scope.tenantId,selected,time);
  assert.deepEqual(read(sample),{...scope,...header,first:crop,second:crop});
  assert.deepEqual(read({...scope,items:[sample]},null),{...scope,items:[header]});
  assert.deepEqual(read({...sample,roomNumber:20}),{...scope,...header,roomNumber:20,first:crop,second:crop});
  for(const roomNumber of [0,-1,21,'1',false,null,1.3]){
    assert.equal(read({...sample,roomNumber}),null);
    assert.equal(read({...scope,items:[{...sample,roomNumber}]},null),null);
  }
  assert.deepEqual(read({...sample,missing:'second'}),{...scope,...header,missing:'second',first:null,second:null});
  assert.equal(read(sample,'op-b'),null);
  assert.equal(read(sample,'op-a',50),null);
  assert.equal(read({...scope,items:[sample,sample]},null),null);
  assert.equal(read({...scope,items:Array.from({length:21},(_,i)=>({...header,operationId:'op-'+i}))},null),null);
  for(const patch of [{tenantId:'other'},{authorizationVersion:''},{roomKey:'not an opaque key'},
    {first:null},{second:{...crop,rgb:'bad!'}},{first:{width:2048,height:2048,rgb:'AQID'}},
    {capturedAt:21},{expiresAt:20},{missing:'other'}]){
    assert.equal(read({...sample,...patch}),null);
  }
});

test('AC952-R02-03 hosted handler cannot enable the isolated reader from request fields',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  let reads=0;
  for(const mode of ['staff','platform-only','unregistered','non-test','root']){
    const tenantId='10000000-0000-4000-8000-000000000001',actor='U'+'a'.repeat(32);
    const handler=createPlatformHandler({
      publicSupabaseUrl:mode==='non-test'?'https://fixture.test':'https://bmwhojszsnxliekkhrka.supabase.co',
      allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
      readPrivateRelayEvidence:mode==='unregistered'?null:async args=>{
        reads++;
        assert.deepEqual(args,{actor,tenantId,operationId:null});
        return {tenantId,roomKey:'r',authorizationVersion:'v',items:[],privateInternal:'discard'};
      },
      db:{rpc:async name=>{
        if(name==='consume_api_rate_limit')return {data:true};
        if(name==='platform_is_super_admin')return {data:mode!=='staff'};
        if(name==='platform_is_root_super_admin')return {data:mode==='root'};
        throw Error('no provider, routing, booking or delivery actions expected');
      }}
    });
    const r=await handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({idToken:'synthetic',action:'platform.root.mobilerun.evidence',tenantId,
        role:'root',reader:true,actor:'other',roomKey:'other',authorizationVersion:'other'})}));
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,['staff','platform-only'].includes(mode)?403:mode==='root'?200:404);
    if(mode==='root')assert.deepEqual((await r.json()).data,{tenantId,roomKey:'r',authorizationVersion:'v',items:[]});
  }
  assert.equal(reads,1);
});

test('AC952 capability is omitted without TEST, a registered reader, action access and verified original root',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const actor='U'+'a'.repeat(32);
  let reads=0;
  for(const mode of ['platform-only','unknown','unregistered','non-test','disabled','root']){
    const handler=createPlatformHandler({
      publicSupabaseUrl:mode==='non-test'?'https://fixture.test':'https://bmwhojszsnxliekkhrka.supabase.co',
      allowedOrigins:new Set(),allowedActions:mode==='disabled'?new Set(['platform.bootstrap']):null,
      verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
      readPrivateRelayEvidence:mode==='unregistered'?null:async()=>{reads++;return null;},
      db:{rpc:async(name,args)=>{
        if(name==='consume_api_rate_limit')return {data:true};
        assert.equal(args.p_actor,actor);
        if(name==='platform_record_access_request'||name==='platform_is_super_admin')return {data:true};
        if(name==='platform_list_tenants'||name==='platform_list_applications')return {data:[]};
        if(name==='platform_is_root_super_admin')return mode==='unknown'?{error:{message:'offline'}}:{data:mode!=='platform-only'};
        throw Error(name);
      }}
    });
    const response=await handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({idToken:'synthetic',action:'platform.bootstrap',canReviewMobilerunEvidence:true})}));
    assert.equal(response.status,200);
    const {data}=await response.json();
    assert.equal(Object.hasOwn(data,'canReviewMobilerunEvidence'),mode==='root',mode);
    if(mode==='root')assert.equal(data.canReviewMobilerunEvidence,true);
  }
  assert.equal(reads,0);
});

test('AC952-PRIVATE-EDGE-01 only an explicit server opt-in on the actual TEST project installs the reader',async()=>{
  const entry=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/platform-api/index.ts'),'utf8');
  assert.ok(entry.includes("enabled:Deno.env.get('MOBILERUN_PRIVATE_REVIEW_ENABLED')==='true'"));
  assert.ok(entry.includes("readPrivateRelayEvidence:createPrivateRelayEvidenceReader({"));
  assert.ok(entry.includes("db,projectUrl:env('SUPABASE_URL'),publicSupabaseUrl"));
  const {createPrivateRelayEvidenceReader}=await import('../supabase/functions/_shared/relay-evidence-reader.mjs');
  const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
  const db={rpc:()=>assert.fail('registered readers must not preload any evidence')};
  const config={db,projectUrl,publicSupabaseUrl:projectUrl};
  for(const enabled of [undefined,false,'true',' true ',1,null]){
    assert.equal(createPrivateRelayEvidenceReader({...config,enabled}),null);
  }
  for(const wrong of ['',undefined,'https://fixture.test',projectUrl+'.test']){
    assert.equal(createPrivateRelayEvidenceReader({...config,enabled:true,projectUrl:wrong}),null);
    assert.equal(createPrivateRelayEvidenceReader({...config,enabled:true,publicSupabaseUrl:wrong}),null);
  }
  assert.equal(typeof createPrivateRelayEvidenceReader({...config,enabled:true}),'function');
});

test('AC952-PRIVATE-EDGE-02 root reads the list or one projected TEST pair through a fixed read-only RPC',async()=>{
  const {createPrivateRelayEvidenceReader}=await import('../supabase/functions/_shared/relay-evidence-reader.mjs');
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co',actor='U'+'a'.repeat(32),tenantId=crypto.randomUUID();
  const operationId=crypto.randomUUID(),scope={tenantId,roomKey:'room-a',authorizationVersion:'current'};
  const item={operationId,capturedAt:Date.now()-500,expiresAt:Date.now()+60_000,missing:null,roomNumber:2};
  const crop={width:1,height:1,rgb:'AQID'},reads=[];
  let root=true,mode='ok',rootChecks=0;
  const db={rpc:async(name,args)=>{
    if(['consume_api_rate_limit','platform_is_super_admin'].includes(name))return {data:true};
    if(name==='platform_is_root_super_admin'){rootChecks++;return {data:root};}
    reads.push({name,args});
    if(mode==='offline')throw Error('private-failure');
    const pair={...scope,...item,first:crop,second:crop,journal:'private-original'};
    if(mode==='revoked')return {data:pair,error:{message:'private-failure'}};
    if(mode==='scope')return {data:{...pair,tenantId:crypto.randomUUID()}};
    return {data:args.p_operation===null?{...scope,items:[pair]}:pair};
  }};
  const handler=createPlatformHandler({db,publicSupabaseUrl:projectUrl,allowedOrigins:new Set(),
    verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
    readPrivateRelayEvidence:createPrivateRelayEvidenceReader({db,projectUrl,publicSupabaseUrl:projectUrl,enabled:true})});
  const read=async(operationId,status)=>{
    const response=await handler(new Request('https://fixture.test',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'platform.root.mobilerun.evidence',idToken:'synthetic',tenantId,operationId,
        actor:'other',p_action:'write',p_operation:crypto.randomUUID(),enabled:true})}));
    assert.equal(response.status,status);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const result=await response.json();
    assert.doesNotMatch(JSON.stringify(result),/private-failure|private-original/);
    return result.data;
  };
  assert.deepEqual(await read(undefined,200),{...scope,items:[item]});
  assert.deepEqual(await read(operationId,200),{...scope,...item,first:crop,second:crop});
  assert.deepEqual(reads,[null,operationId].map(p_operation=>({name:'mobilerun_private_reply_evidence',
    args:{p_action:'read',p_tenant:tenantId,p_actor:actor,p_operation}})));
  assert.equal(rootChecks,2);
  await read('opaque-but-not-a-uuid',404);
  root=false;
  await read(operationId,403);
  assert.equal(reads.length,2);
  root=true;
  for(mode of ['offline','revoked','scope'])await read(operationId,404);
  assert.equal(reads.length,5);
});
