const {test}=require('node:test');
const assert=require('node:assert/strict');
test('AC952-R02-02 root evidence responses project the selected crop only, never raw metadata or images into the index',async()=>{
  const {relayEvidenceResponse}=await import('../supabase/functions/_shared/relay-evidence-response.mjs');
  const scope={tenantId:'test-shop',roomKey:'room-1',authorizationVersion:'v1'};
  const header={operationId:'op-a',roomNumber:1,capturedAt:10,expiresAt:50,missing:null};
  const crop={width:1,height:1,rgb:'AQID'};
  const sample={...scope,...header,first:{...crop,original:'discard'},second:{...crop,url:'discard'},
    receipt:'discard',fullFrame:'discard'};
  const read=(row,selected='op-a',time=20)=>relayEvidenceResponse(row,scope.tenantId,selected,time);
  assert.deepEqual(read(sample),{...scope,...header,first:crop,second:crop});
  assert.deepEqual(read({...scope,items:[sample]},null),{...scope,items:[header]});
  for(const roomNumber of [undefined,0,-1,2,20,21,'1',false,null,1.3]){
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
    {capturedAt:21},{expiresAt:20},{expiresAt:120011},{missing:'other'}]){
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
  assert.ok(entry.includes("enabled:Deno.env.get('MOBILERUN_OA_PAIR_REVIEW_ENABLED')==='true'"));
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
  const item={operationId,capturedAt:Date.now()-500,expiresAt:Date.now()+60_000,missing:null,roomNumber:1};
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
