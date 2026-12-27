const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const project='https://bmwhojszsnxliekkhrka.supabase.co';
const origin='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app';
const other='https://memberwebsocket-dev-netlify.netlify.app';
const action='platform.mobilerun.oa.step',actor='U'+'6'.repeat(32),idToken='synthetic-login';
const tenantId=randomUUID(),requestId='BOOK-'+randomUUID(),permit=randomUUID();
const worker='synthetic-worker',rpc='platform_mobilerun_oa_step',pending='platform_mobilerun_oa_pending';

async function invoke(step,options={}){
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const {PlatformError}=await import('../supabase/functions/_shared/platform-policy.mjs');
  const env={SUPABASE_URL:project,MOBILERUN_OA_SINGLE_ENABLED:'true',MOBILERUN_RELAY_ENABLED:'true',
    MOBILERUN_OA_TRIAL_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:worker,
    MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:step==='confirm'?'true':undefined,...options.env};
  const calls=[],posts=[],logins=[];
  const handler=createPlatformHandler({
    publicSupabaseUrl:options.project??project,allowedOrigins:new Set([origin,other]),
    ...(options.noConfig?{}:{readOaEnv:key=>env[key]}),
    verifyIdentity:async token=>{
      logins.push(token);
      if(token!==idToken)throw new PlatformError(401,'AUTH_INVALID','失效');
      return {lineUserId:actor,issuedAtMs:Date.now()-1000,expiresAtMs:Date.now()+30000};
    },
    verifyApplicantIdentity:async()=>{throw Error('wrong login audience');},
    db:{rpc:async(name,args)=>{
      calls.push({name,args});
      if(name==='consume_api_rate_limit')return {data:options.rate??true};
      if(name==='platform_is_super_admin')return {data:options.admin??true};
      if(name==='platform_is_root_super_admin')return {data:options.root??true};
      if(name===pending)return options.result||{data:{requestId,stage:'approved'}};
      if(name!==rpc)throw Error('unexpected RPC');
      if(options.result)return options.result;
      const single={arm:{stage:'armed'},revoke:{stage:'revoked'},observe:{stage:'observe',permit},confirm:{stage:'confirm',permit}};
      return {data:single[step]};
    }},
    fetchImpl:async (url,input)=>{
      posts.push({url,input});
      if(options.reply)return options.reply();
      return Response.json({matched:1,confirmed:step==='confirm'?1:0});
    },
  });
  const response=await handler(new Request(project+'/functions/v1/platform-api',{
    method:'POST',headers:options.noOrigin?{}:{Origin:options.origin??origin},
    body:JSON.stringify({action,idToken,tenantId,...(step==='pending'?{}:{requestId}),step,...options.body}),
  }));
  const raw=await response.text();
  assert.equal(response.headers.get('cache-control'),'no-store');
  for(const secret of [worker,permit,actor,idToken,tenantId])assert.equal(raw.includes(secret),false);
  if(step!=='pending'||response.status!==200)assert.equal(raw.includes(requestId),false);
  return {calls,posts,logins,status:response.status,body:JSON.parse(raw)};
}

test('AC-952-STEP-01 only verified platform root and exact request reach the one-step RPC, only server permits reach relay',async()=>{
  for(const step of ['arm','observe','confirm','revoke']){
    const {calls,posts,logins,status,body}=await invoke(step);
    assert.equal(status,200);
    assert.deepEqual(logins,[idToken]);
    assert.deepEqual(calls.map(x=>x.name),['consume_api_rate_limit','platform_is_super_admin','platform_is_root_super_admin',rpc]);
    assert.equal(calls[0].args.p_is_write,true);
    assert.deepEqual(calls[2].args,{p_actor:actor});
    assert.deepEqual(calls[3].args,{p_actor:actor,p_tenant:tenantId,p_request:requestId,p_step:step});
    const dispatch=['observe','confirm'].includes(step);
    assert.deepEqual(body,{ok:true,data:dispatch?{stage:step,matched:1,confirmed:step==='confirm'?1:0}
      :{stage:step==='arm'?'armed':'revoked'}});
    assert.equal(posts.length,dispatch?1:0);
    if(dispatch){
      const [{url,input}]=posts;
      assert.equal(url,project+'/functions/v1/mobilerun-booking-relay');
      assert.equal(input.method,'POST');
      assert.equal(input.redirect,'error');
      assert.ok(input.signal instanceof AbortSignal);
      assert.equal(input.body,undefined);
      assert.deepEqual(Object.fromEntries(new Headers(input.headers)),{'x-oa-trial-permit':permit,'x-relay-worker':worker});
    }
  }
});

test('AC-952-STEP-02 no deployment fallback, merchant login, stale grant, alternate scope or server controls from client',async()=>{
  for(const options of [{noOrigin:true},{origin:other},{project:other},{env:{SUPABASE_URL:other}},
    {noConfig:true},{body:{idToken:null}},{body:{idToken:'expired'}},{admin:false},{root:false},{root:'true'},{rate:false},
    ...[{business:'altered'},{tenantId:null},{tenantId:[tenantId]},{requestId:randomUUID()},{requestId:requestId+' '},
      {requestId:[requestId]},{step:'jump'},{step:['arm']},{step:'constructor'},{actor},{permit},{deviceId:randomUUID()},
      {confirmed:1},{message:'確認預約'},{chat:'mock'},{worker},{allowJump:true}].map(body=>({body}))]){
    const {status,calls,posts}=await invoke('observe',options);
    assert.ok(status>=400&&status<500);
    assert.equal(calls.some(c=>c.name===rpc),false);
    assert.deepEqual(posts,[]);
  }
});

test('AC-952-STEP-03 exact server switches and worker required before arm or dispatch, authenticated revocation stays available',async()=>{
  for(const step of ['arm','observe','confirm']){
    for(const env of [{MOBILERUN_OA_SINGLE_ENABLED:undefined},{MOBILERUN_OA_SINGLE_ENABLED:'true '},
      {MOBILERUN_RELAY_ENABLED:'1'},{MOBILERUN_OA_TRIAL_ENABLED:'false'},
      {MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:step==='confirm'?'false':'true'},
      {MOBILERUN_RELAY_WORKER_SECRET:undefined},{MOBILERUN_RELAY_WORKER_SECRET:'\n'},
      {MOBILERUN_RELAY_WORKER_SECRET:'x'.repeat(257)}]){
      const {status,calls,posts}=await invoke(step,{env});
      assert.equal(status,404);
      assert.equal(calls.some(c=>c.name===rpc),false);
      assert.deepEqual(posts,[]);
    }
  }
  const env={MOBILERUN_OA_SINGLE_ENABLED:'false',MOBILERUN_RELAY_ENABLED:'false',
    MOBILERUN_OA_TRIAL_ENABLED:'false',MOBILERUN_RELAY_WORKER_SECRET:''};
  const revoked=await invoke('revoke',{env});
  assert.deepEqual(revoked.body,{ok:true,data:{stage:'revoked'}});
  assert.equal((await invoke('revoke',{env,root:false})).status,403);
  assert.equal((await invoke('revoke',{env,origin:other})).status,404);
});

test('AC-952-STEP-04 stale, wrong-scope or ambiguous DB result never starts relay and never leaks or reissues permit',async()=>{
  for(const [step,result] of [['arm',{data:{stage:'armed',permit}}],['revoke',{data:{stage:'revoked',permit}}],
    ['confirm',{data:{stage:'observe',permit}}],['observe',{data:{stage:'observe',permit,deviceId:'bad'}}],
    ['observe',{data:null}],['observe',{data:{stage:'observe'}}],['confirm',{data:{stage:'confirm',permit:[permit]}}],
    ['observe',{data:{stage:'observe',permit:'malformed'}}],['observe',{data:{stage:'observe',permit},error:{message:worker}}]]){
    const {calls,status,posts,body}=await invoke(step,{result});
    assert.equal(calls.filter(c=>c.name===rpc).length,1);
    assert.equal(status,409);
    assert.equal(body.ok,false);
    assert.deepEqual(posts,[]);
  }
});

test('AC-952-STEP-05 unmatched, oversized, contradictory and lost replies always stop without retry',async()=>{
  for(const [step,reply] of [['observe',()=>Response.json({matched:1,confirmed:1})],
    ['confirm',()=>Response.json({matched:1,confirmed:0})],
    ...[()=>Response.json({matched:1,confirmed:1},{status:202}),()=>Response.json({matched:0,confirmed:0}),
      ()=>Response.json({matched:2,confirmed:1}),()=>Response.json({matched:1,confirmed:true}),
      ()=>Response.json({matched:1,confirmed:1,permit}),()=>new Response(' '.repeat(1024)+'{"matched":1,"confirmed":1}'),
      ()=>new Response('{"matched":1,"confirmed":1}'),
      ()=>new Response(worker,{status:409}),()=>new Response('broken'),()=>{throw Error(permit);}]
      .map(fn=>['confirm',fn])]){
    const {calls,status,posts,body}=await invoke(step,{reply});
    assert.equal(calls.filter(c=>c.name===rpc).length,1);
    assert.equal(posts.length,1);
    assert.equal(status,409);
    assert.equal(body.ok,false);
  }
});

test('AC-952-STEP-06 pending reads only the independently scoped request, never a client choice, permit or worker call',async()=>{
  for(const stage of ['approved','armed','bound','observe','confirm']){
    const {calls,status,posts,body}=await invoke('pending',{result:{data:{requestId,stage}}});
    assert.equal(status,200);
    assert.deepEqual(body,{ok:true,data:{requestId,stage}});
    assert.deepEqual(calls.map(c=>c.name),['consume_api_rate_limit','platform_is_super_admin','platform_is_root_super_admin',pending]);
    assert.deepEqual(calls.at(-1).args,{p_actor:actor,p_tenant:tenantId});
    assert.deepEqual(posts,[]);
  }
  for(const options of [{root:false},{admin:false},{root:'true'},{rate:false},{origin:other},{project:other},{noConfig:true},
    {env:{SUPABASE_URL:other}},{env:{MOBILERUN_OA_SINGLE_ENABLED:'false'}},
    {env:{MOBILERUN_RELAY_ENABLED:'false'}},{env:{MOBILERUN_OA_TRIAL_ENABLED:'false'}},
    ...[{requestId},{requestId:null},{idToken:null},{tenantId:null},{actor},{permit},{memberId:actor},{stage:'approved'}].map(body=>({body}))]){
    const {status,calls,posts}=await invoke('pending',options);
    assert.ok(status>=400&&status<500);
    assert.equal(calls.some(c=>c.name===pending||c.name===rpc),false);
    assert.deepEqual(posts,[]);
  }
  const valid={requestId,stage:'approved'};
  for(const result of [{data:valid,error:{message:worker}},...[null,[valid],{}, {...valid,permit},{...valid,actor},
    {...valid,stage:'revoked'},{...valid,stage:['approved']},{...valid,requestId:requestId+' '},
    {...valid,requestId:[requestId]},{...valid,requestId:requestId.replace(/^BOOK-./,'BOOK-A')}].map(data=>({data}))]){
    const {status,calls,posts}=await invoke('pending',{result});
    assert.equal(status,409);
    assert.equal(calls.filter(c=>c.name===pending).length,1);
    assert.equal(calls.some(c=>c.name===rpc),false);
    assert.deepEqual(posts,[]);
  }
});
