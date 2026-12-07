const test=require('node:test'),assert=require('node:assert/strict');
const {AsyncLocalStorage}=require('node:async_hooks');
const {pathToFileURL}=require('node:url'),path=require('node:path');
const auth=()=>import(pathToFileURL(path.join(__dirname,'../supabase/functions/_shared/platform-auth.mjs')));
const time=1800000000000,root='U'+'1'.repeat(32);
const claims={sub:root,name:'總管理員',aud:'2012065297',iss:'https://access.line.me',iat:time/1000-30,exp:time/1000+300};
const verify=async(payload=claims,status=200)=>{const {verifyPlatformIdToken}=await auth();return verifyPlatformIdToken({idToken:'synthetic-token',now:()=>time,fetchImpl:async()=>new Response(JSON.stringify(payload),{status})});};

test('platform LINE verification sends token to LINE with the dedicated channel and a bounded timeout',async()=>{
 const {verifyPlatformIdToken,PLATFORM_CHANNEL_ID}=await auth();let calls=0;
 const result=await verifyPlatformIdToken({idToken:'synthetic-token',now:()=>time,fetchImpl:async(url,options)=>{
  calls++;assert.equal(url,'https://api.line.me/oauth2/v2.1/verify');assert.equal(options.method,'POST');
  assert.equal(options.body.get('client_id'),'2012065297');assert.equal(options.body.get('id_token'),'synthetic-token');assert.ok(options.signal instanceof AbortSignal);
  return new Response(JSON.stringify(claims));
 }});
 assert.equal(PLATFORM_CHANNEL_ID,'2012065297');assert.equal(calls,1);assert.deepEqual(result,{lineUserId:root,displayName:'總管理員',issuedAtMs:claims.iat*1000,expiresAtMs:claims.exp*1000});
});
test('platform rejects merchant admin/member audiences even when the LINE user is the root owner',async()=>{
 for(const aud of ['2010791619','2010787602',2012065297,['2012065297']])await assert.rejects(verify({...claims,aud}),e=>e.status===401&&e.code==='AUTH_INVALID');
});
test('platform rejects expired, future, malformed and unverified identity claims',async()=>{
 for(const patch of [{exp:time/1000},{iat:time/1000+61},{iat:0},{iat:'123'},{exp:'9999999999'},{exp:claims.iat},{iss:'https://attacker.test'},{sub:'not-a-line-user'}])await assert.rejects(verify({...claims,...patch}),e=>e.status===401);
 for(const payload of [null,[],{},'unexpected'])await assert.rejects(verify(payload),e=>e.status===401);
 await assert.rejects(verify(claims,400),e=>e.status===401);
});
test('platform fails closed on LINE service errors and never returns provider data',async()=>{
 const {verifyPlatformIdToken}=await auth();
 for(const fetchImpl of [async()=>{throw new Error('private-network-detail');},async()=>new Response('private-provider-detail'),async()=>new Response('private-provider-detail',{status:429}),async()=>new Response('private-provider-detail',{status:503})]) {
  await assert.rejects(verifyPlatformIdToken({idToken:'synthetic-token',fetchImpl}),e=>e.status===503&&e.code==='LINE_AUTH_UNAVAILABLE'&&!e.message.includes('private'));
 }
});
test('platform rejects missing or oversized tokens before contacting LINE',async()=>{
 const {verifyPlatformIdToken}=await auth();
 for(const idToken of ['',null,'x'.repeat(10001)])await assert.rejects(verifyPlatformIdToken({idToken,fetchImpl:async()=>{assert.fail('must not contact provider');}}),e=>e.status===401&&e.code==='AUTH_REQUIRED');
});

async function deploymentFixture(now=()=>time) {
 const {createDeploymentLineVerifiers}=await auth();
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co',calls=[];
 const verifier=createDeploymentLineVerifiers({projectUrl,now,fetchImpl:async(url,options)=>{
  if(url.endsWith('/config/config.json'))return Response.json({supabaseUrl:projectUrl,supabaseFunctionUrl:projectUrl+'/functions/v1/api',platformLiffId:'2012065297-Root',adminLiffId:'2010791619-Admin'});
  return new Promise((resolve,reject)=>calls.push({options,resolve:(status=200,patch={})=>resolve(Response.json({...claims,aud:options.body.get('client_id'),...patch},{status})),reject}));
 }});
 await verifier.adminChannelId();
 return {verifier,calls};
}
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};

test('OPT AC-001: overlapping identical LINE verifications share only the provider call and return independent identities',async()=>{
 const {verifier,calls}=await deploymentFixture();
 const reads=Array.from({length:20},()=>verifier.verifyApplicantIdentity('synthetic-token'));
 await settle();const count=calls.length;calls.forEach(call=>call.resolve());
 const results=await Promise.all(reads);
 assert.equal(count,1,'parallel reads must not repeat the same LINE verification');
 assert.equal(results[0].lineUserId,root);assert.notEqual(results[0],results[1]);
 results[0].displayName='changed by caller';assert.equal(results[1].displayName,'總管理員');
 const next=verifier.verifyApplicantIdentity('synthetic-token');await settle();
 assert.equal(calls.length,2,'settled identities must never be cached');calls[1].resolve();await next;
});

test('OPT AC-002: LINE verification sharing isolates tokens, audiences and verifier instances',async()=>{
 const a=await deploymentFixture(),b=await deploymentFixture();
 const pending=[a.verifier.verifyIdentity('token-a'),a.verifier.verifyApplicantIdentity('token-a'),
  a.verifier.verifyApplicantIdentity('token-b'),a.verifier.verifyApplicantIdentity('token-a','2012905119'),b.verifier.verifyApplicantIdentity('token-a')];
 await settle();assert.equal(a.calls.length,4);assert.equal(b.calls.length,1);
 [...a.calls,...b.calls].forEach(call=>call.resolve());await Promise.all(pending);
});

for(const failure of ['network','429','503','invalid-claims'])test(`OPT AC-003: shared ${failure} rejects every waiter and permits a fresh provider check`,async()=>{
 const {verifier,calls}=await deploymentFixture();
 const results=Promise.allSettled(Array.from({length:5},()=>verifier.verifyApplicantIdentity('synthetic-token')));
 await settle();const count=calls.length;
 for(const call of calls)if(failure==='network')call.reject(Error('private-network-detail'));
 else call.resolve(failure==='429'?429:failure==='503'?503:200,failure==='invalid-claims'?{exp:time/1000}:{});
 const rejected=await results;
 assert.equal(count,1);assert.ok(rejected.every(result=>result.status==='rejected'&&result.reason.code===(failure==='invalid-claims'?'AUTH_INVALID':'LINE_AUTH_UNAVAILABLE')));
 const retry=verifier.verifyApplicantIdentity('synthetic-token');await settle();assert.equal(calls.length,2);calls[1].resolve();await retry;
});

test('OPT AC-004: credential-bearing LINE verification refuses redirects',async()=>{
 const {verifier,calls}=await deploymentFixture();const pending=verifier.verifyIdentity('synthetic-token');
 await settle();const redirect=calls[0].options.redirect;calls[0].resolve();await pending;
 assert.equal(redirect,'error');
});

test('OPT AC-002: each shared waiter validates expiry at its own completion time',async()=>{
 const times=[];const {verifier,calls}=await deploymentFixture(()=>times.length?times.shift():time);
 const pending=Promise.allSettled([verifier.verifyApplicantIdentity('same-token','2010791619'),verifier.verifyApplicantIdentity('same-token','2010791619')]);
 await settle();times.push(time,time+300_000);calls.forEach(call=>call.resolve());
 const results=await pending;assert.equal(calls.length,1);assert.equal(results[0].status,'fulfilled');
 assert.equal(results[1].reason.code,'AUTH_INVALID');
});

test('OPT AC-003: timeout releases all shared waiters and the next check can recover',async t=>{
 const original=AbortSignal.timeout,controllers=[];
 t.mock.method(AbortSignal,'timeout',()=>{const controller=new AbortController();controllers.push(controller);return controller.signal;});
 try {
  const {createDeploymentLineVerifiers}=await auth();let calls=0;
  const verifier=createDeploymentLineVerifiers({projectUrl:'https://bmwhojszsnxliekkhrka.supabase.co',now:()=>time,fetchImpl:async(_url,options)=>{
   calls++;if(calls>1)return Response.json({...claims,aud:'2010791619'});
   return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
  }});
  const results=Promise.allSettled([verifier.verifyApplicantIdentity('same-token','2010791619'),verifier.verifyApplicantIdentity('same-token','2010791619')]);
  await settle();controllers[0].abort();assert.ok((await results).every(result=>result.reason.code==='LINE_AUTH_UNAVAILABLE'));
  await verifier.verifyApplicantIdentity('same-token','2010791619');assert.equal(calls,2);
 }finally{t.mock.restoreAll();assert.equal(AbortSignal.timeout,original);}
});

test('OPT AC-003: unique-token bursts bound the registry without denying authentication',async()=>{
 const {verifier,calls}=await deploymentFixture();
 const pending=Array.from({length:129},(_,i)=>verifier.verifyApplicantIdentity('token-'+i,'2010791619'));
 pending.push(verifier.verifyApplicantIdentity('token-0','2010791619'),verifier.verifyApplicantIdentity('token-128','2010791619'));
 await settle();assert.equal(calls.length,130,'tracked requests share while overflow still verifies normally');
 calls.forEach(call=>call.resolve());await Promise.all(pending);
 const next=verifier.verifyApplicantIdentity('token-0','2010791619');await settle();assert.equal(calls.length,131);calls.at(-1).resolve();await next;
});

test('OPT AC-007: shared LINE identity still performs per-request database authorization after revocation',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {verifier,calls}=await deploymentFixture();
 const requestOrder=new AsyncLocalStorage(),verifying=new Set();
 let permissions=0,lists=0,rates=0,granted=true,firstResponse,bothInvoked;
 const bothVerifying=new Promise(resolve=>{bothInvoked=resolve;});
 const handler=createPlatformHandler({
  allowedOrigins:new Set(['https://fixture.test']),
  verifyIdentity(token){
   const pending=verifier.verifyIdentity(token);
   verifying.add(requestOrder.getStore());
   if(verifying.size===2)bothInvoked();
   return pending;
  },
  db:{async rpc(name){
   if(name==='consume_api_rate_limit'){rates++;return {data:true};}
   if(name==='platform_is_super_admin'){
    permissions++;
    // This request already joined verification, but cannot reach its DB
    // authorization until the first request completed and access was revoked.
    if(requestOrder.getStore()==='after')await firstResponse;
    return {data:granted};
   }
   if(name==='platform_list_admin_qualifications'){lists++;return {data:[]};}
   assert.fail('unexpected RPC '+name);
  }},
 });
 const send=order=>requestOrder.run(order,()=>handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',{
  method:'POST',headers:{Origin:'https://fixture.test'},
  body:JSON.stringify({action:'platform.qualification.list',idToken:'same-token'}),
 })));
 firstResponse=send('before').then(response=>{granted=false;return response;});
 const secondResponse=send('after');
 await Promise.race([bothVerifying,firstResponse,secondResponse]);
 assert.deepEqual([...verifying].sort(),['after','before'],'both requests enter verification before releasing LINE');
 // Both verifier calls already queued their continuation on the resolved
 // channel lookup. A subsequent lookup lets those continuations enter the
 // shared pending provider call before the fixture releases it.
 await verifier.platformChannelId();
 assert.equal(calls.length,1);
 calls[0].resolve();
 const [before,after]=await Promise.all([firstResponse,secondResponse]);
 assert.equal(before.status,200);assert.equal(after.status,403);
 assert.equal((await after.json()).error.code,'PLATFORM_ADMIN_REQUIRED');
 assert.equal(calls.length,1);assert.equal(permissions,2);assert.equal(rates,2);assert.equal(lists,1);
});


test('AC-GLOBAL-LIFF-003: account admin audience rotates with trusted DB, Platform root remains pinned',async()=>{
 const {createDeploymentLineVerifiers}=await auth();
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co',audiences=[];
 let global='2010791619-vhevCvvD';
 const v=createDeploymentLineVerifiers({projectUrl,now:()=>time,resolveAdminLiffId:async()=>global,
  fetchImpl:async(url,options)=>{
   if(url.endsWith('/config/config.json'))return Response.json({supabaseUrl:projectUrl,supabaseFunctionUrl:projectUrl+'/functions/v1/api',platformLiffId:'2012065297-Root',adminLiffId:'2010791619-Old'});
   audiences.push(options.body.get('client_id'));
   return Response.json({...claims,aud:options.body.get('client_id')});
  }
 });
 assert.equal(await v.adminChannelId(),'2010791619');
 global='2012905119-globalNew';
 assert.equal(await v.adminChannelId(),'2012905119');
 await v.verifyApplicantIdentity('test-token');
 await v.verifyIdentity('root-token');
 assert.deepEqual(audiences,['2012905119','2012065297']);
});
test('AC-GLOBAL-LIFF-004: corrupt or missing global setting never authorizes old Channel',async()=>{
 const {createDeploymentLineVerifiers}=await auth();
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 for(const global of ['bad','2012065297-sharingRoot',null]){
  const v=createDeploymentLineVerifiers({projectUrl,resolveAdminLiffId:async()=>global,
   fetchImpl:async url=>{
    if(url.endsWith('/config/config.json'))return Response.json({supabaseUrl:projectUrl,supabaseFunctionUrl:projectUrl+'/functions/v1/api',platformLiffId:'2012065297-Root',adminLiffId:'2010791619-Old'});
    assert.fail('must not contact LINE when DB config is invalid');
   }});
  await assert.rejects(v.adminChannelId(),error=>error.code==='LINE_CONFIG_UNAVAILABLE');
 }
});
