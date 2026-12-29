import { businessHandler,businessContext,createClient } from './business-runtime.ts';
import { assertTenantIdentity } from './tenant-access.mjs';
import { businessEnv, businessFetch, scope } from './business-scope.ts';

const assert=(condition:unknown,message='assertion failed')=>{if(!condition)throw Error(message);};
const owner='U'+'a'.repeat(32),other='U'+'b'.repeat(32),member='U'+'c'.repeat(32);
// The unverified payload is deliberately newer than the provider's claim.
const token=(sub=owner,aud?:string)=>'e30.'+btoa(JSON.stringify({sub,aud,iat:Math.floor(Date.now()/1000)}))+'.untrusted';
const now=Math.floor(Date.now()/1000),tenantCutoff=new Date((now-60)*1000).toISOString(),adminCutoff=new Date((now-20)*1000).toISOString();
const tenant={id:'10000000-0000-4000-8000-000000000001',slug:'merchant-a',name:'A',status:'active',runtime_schema:'business_'+'a'.repeat(32),owner_line_user_id:owner,
 features:{membership:true,points:true,events:true,booking:true},line_config:{},credentials_configured:false,access_revoked_before:tenantCutoff,
 owner_qualification_status:'approved',admin_access_revoked_before:null};
type Fixture={calendar?:{result:unknown;adminStatus:string};context:any;issued:number;verifiedSub:string;verifiedAudience?:string;verifyStatus:number;rpcStatus:number;globalLoginStatus:number;current:boolean;operatorScope?:Record<string,unknown>|null;calls:{path:string;body:any;headers:Headers}[]};
async function transport(run:(f:Fixture)=>Promise<void>){
 const oldEnv=Deno.env.get,oldFetch=globalThis.fetch;
 const f:Fixture={context:structuredClone(tenant),issued:now-10,verifiedSub:owner,verifyStatus:200,rpcStatus:200,globalLoginStatus:200,current:true,calls:[]};
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const body=init?.body instanceof URLSearchParams?Object.fromEntries(init.body):typeof init?.body==='string'?JSON.parse(init.body):{};
  f.calls.push({path:url.pathname,body,headers:new Headers(init?.headers)});
  const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  // The global fallback is a server-owned record, not request input.
  if(url.pathname.endsWith('/platform_default_admin_login_get'))return f.globalLoginStatus===200
   ? reply({adminLiffId:'2010791619-TestAdmin',version:1})
   : reply({code:'PGRST202',message:'Global setting unavailable'},f.globalLoginStatus);
  if(url.pathname.endsWith('/platform_operator_authorization'))return reply(f.operatorScope||null);
  if(url.pathname.endsWith('/platform_business_context_v2'))return reply(f.rpcStatus===200?f.context:{code:'PGRST202',message:'RPC missing'},f.rpcStatus);
  if(url.pathname.endsWith('/platform_recheck_owner_admin_revision'))return reply(f.current?true:{message:'PLATFORM_QUALIFICATION_REQUIRED'},f.current?200:403);
  if(url.pathname==='/oauth2/v2.1/verify')return reply({sub:f.verifiedSub,aud:f.verifiedAudience||body.client_id,iss:'https://access.line.me',iat:f.issued,exp:now+300},f.verifyStatus);
  if(url.pathname.endsWith('/platform_admin_cancel_booking'))return reply('synthetic-booking');
  if(f.calendar){
   if(url.pathname.endsWith('/admins'))return reply([{role:'admin',status:f.calendar.adminStatus}]);
   if(/\/(member_login_sessions|test_mode_settings|member_removal_jobs)$/.test(url.pathname))return reply([]);
   if(url.pathname.endsWith('/consume_api_rate_limit'))return reply(true);
   if(url.pathname.endsWith('_leave_calendar'))return reply(f.calendar.result);
  }
  if(url.pathname.endsWith('/members')||url.pathname.endsWith('/rpc/admin_example'))return reply([]);
  if(url.pathname.startsWith('/storage/v1/')||url.pathname.startsWith('/v2/bot/message/'))return reply({Key:'synthetic'});
  throw Error('Unexpected transport '+url.pathname);
 }) as typeof fetch;
 try{await run(f);}finally{Deno.env.get=oldEnv;globalThis.fetch=oldFetch;}
}
const request=(body:Record<string,unknown>={})=>new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',idToken:token(),action:'admin.bootstrap',...body})});

Deno.test('#97 runtime: committed revocation before external dispatch prevents new LINE or storage mutation',()=>transport(async f=>{
 for(const operation of ['line','storage','bucket']){
  f.current=true;const before=f.calls.length;
  const handle=businessHandler('api',async()=>{
   f.current=false; // Revocation committed after entry checks, before dispatch.
   if(operation==='line')await businessFetch('https://api.line.me/v2/bot/message/push',{method:'POST',body:'{}'});
   else if(operation==='storage')await createClient('https://runtime-fixture.supabase.co','synthetic-service').storage.from('booking-receipts').remove(['owned.png']);
   else await createClient('https://runtime-fixture.supabase.co','synthetic-service').storage.emptyBucket('synthetic');
   return new Response('{}');
  });
  assert((await handle(request())).status===403,operation+' did not recheck current authority');
  assert(!f.calls.slice(before).some(c=>c.path.startsWith('/storage/v1/')||c.path.startsWith('/v2/bot/message/')),operation+' dispatched after committed revocation');
 }
}));

Deno.test('#97 runtime: scoped table and RPC transports overwrite caller markers with provider-verified admin authority',()=>transport(async f=>{
 const handle=businessHandler('api',async()=>{
  const db=createClient('https://runtime-fixture.supabase.co','synthetic-service',{global:{headers:{'x-platform-admin-actor':other,'x-platform-admin-tenant':'forged','x-platform-admin-issued-at':'2099-01-01'}}});
  await db.from('members').update({display_name:'A'}).eq('id','synthetic');
  await db.rpc('admin_example');return new Response('{}');
 });
 assert((await handle(request())).status===200);
 const calls=f.calls.filter(c=>c.path.endsWith('/members')||c.path.endsWith('/rpc/admin_example'));assert(calls.length===2);
 for(const call of calls){assert(call.headers.get('x-platform-admin-actor')===owner,'must not trust caller actor');assert(call.headers.get('x-platform-admin-tenant')===tenant.id,'must scope exact tenant');assert(call.headers.get('x-platform-admin-issued-at')===new Date(f.issued*1000).toISOString(),'must use verified, not decoded timestamp');}
}));

Deno.test('#97 runtime: member database transports strip reserved admin markers',()=>transport(async f=>{
 f.context={...tenant,owner_qualification_status:'suspended'};
 const handle=businessHandler('api',async()=>{
  const db=createClient('https://runtime-fixture.supabase.co','synthetic-service',{global:{headers:{'x-platform-admin-actor':other,'x-platform-admin-tenant':'forged','x-platform-admin-issued-at':'2099-01-01'}}});
  await db.from('members').select('id');return new Response('{}');
 });
 assert((await handle(request({action:'user.member.bootstrap',idToken:token(member)}))).status===200);
 const call=f.calls.find(c=>c.path.endsWith('/members'));assert(call,'member transport was not exercised');
 for(const name of ['x-platform-admin-actor','x-platform-admin-tenant','x-platform-admin-issued-at'])assert(!call!.headers.has(name),'member must not inherit admin marker');
}));


Deno.test('AC-634-011: root-reviewed operator is admitted only to explicitly granted business features',()=>transport(async f=>{
 f.context={...tenant};
 f.verifiedSub=other;
 f.operatorScope={booking:true};
 let reached=0;
 const handle=businessHandler('api',()=>{
  reached++;
  const current=businessContext();
  assert(current?.verifiedAdmin?.actor===other,'operator actor must be LINE verified');
  assert(current?.features?.booking===true,'booking grant missing');
  assert(current?.features?.membership===false,'owner feature leaked');
  return new Response('{}');
 });
 const booking=()=>request({action:'admin.booking.list'});
 assert((await handle(booking())).status===200,'reviewed booking operator was denied');
 assert(reached===1,'reviewed operator did not reach the business handler');
 const membership=await handle(request({action:'admin.member-records.list'}));
 assert(membership.status===403,'operator must not read membership records without grant');
 assert((await membership.json()).error.code==='FEATURE_DISABLED','deny with feature scope error');
 assert(reached===1,'denied membership operation must not reach handler');
 f.operatorScope=null;
 const denied=await handle(booking());
 assert(denied.status===403,'revoked operator must be denied (received '+denied.status+' with '+JSON.stringify(await denied.clone().json())+'; requests: '+f.calls.slice(-10).map(c=>c.path).join(',')+')');
 assert((await denied.json()).error.code==='BUSINESS_ADMIN_REQUIRED','notification-only request is not operator access');
 assert(reached===1,'revoked operator reached handler');
}));

Deno.test('AC-634-012: a verified operator cannot reuse another merchant tenant grant',()=>transport(async f=>{
 f.context={...tenant,slug:'merchant-b',owner_line_user_id:owner,features:{booking:true}};
 f.verifiedSub=other;
 // This fixture's control-plane RPC returns no scoped grant for merchant B.
 f.operatorScope=null;
 let reached=0;
 const h=businessHandler('api',()=>{reached++;return new Response('{}');});
 const denied=await h(request({business:'merchant-b',action:'admin.booking.list'}));
 assert(denied.status===403,'cross-tenant operator must be denied');
 assert(reached===0,'foreign tenant operator reached handler');
}));

Deno.test('#97 runtime: current qualification denies every non-approved state before handler or credential reads',()=>transport(async f=>{
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 for(const status of ['pending','rejected','suspended',null]){
  f.context={...tenant,owner_qualification_status:status,credentials_configured:true};
  const response=await handle(request());assert(response.status===403,'qualification '+status+' must deny, got '+response.status);
 }
 assert(invoked===0,'unqualified request reached handler');
 assert(f.calls.every(c=>!c.path.includes('credentials')),'unqualified request read credentials');
}));

Deno.test('#97 runtime: actionless admin wrappers require current qualification and verified ownership',()=>transport(async f=>{
 let invoked=0;
 for(const [name,body]of [
  ['pointcard-extension-api',{operation:'admin.settings.save',action:undefined}],
  ['event-ticket-extension-api',{operation:'admin.settings.get',action:undefined}],
  ['booking-cancellation-api',{action:undefined,clientType:'admin'}],
  ['pointcard-extension-api',{action:undefined,operation:'member.unknown'}],
 ] as [string,Record<string,unknown>][]){
  const handle=businessHandler(name,()=>{invoked++;return new Response('{}');});
  f.context={...tenant,owner_qualification_status:'suspended'};
  assert((await handle(request(body))).status===403,name+' skipped qualification');
  f.context={...tenant};f.verifiedSub=other;
  assert((await handle(request(body))).status===403,name+' trusted decoded owner over verified subject');
 }
 assert(invoked===0,'wrapper denial must happen before handler');
}));

Deno.test('#97 runtime: invalid provider token and wrong channel cannot pass an owner routing hint',()=>transport(async f=>{
 f.context={...tenant,credentials_configured:true};
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 f.verifyStatus=400;assert((await handle(request())).status===401,'forged token must fail LINE verification');
 f.verifyStatus=200;f.verifiedAudience='2099999999';assert((await handle(request({channel:'2099999999'}))).status===401,'request channel cannot select a verifier audience');
 f.verifiedAudience=undefined;f.verifiedSub=other;assert((await handle(request())).status===403,'verified owner must match selected merchant');
 f.verifyStatus=503;assert((await handle(request())).status===503,'LINE read error must fail closed');
 assert(invoked===0,'invalid identity reached handler');assert(f.calls.every(c=>!c.path.includes('credentials')),'invalid identity read credentials');
}));

Deno.test('#97 runtime: only provider-issued freshness passes resume and combined cutoff stays in downstream admin scope',()=>transport(async f=>{
 f.context={...tenant,admin_access_revoked_before:adminCutoff};f.issued=now-30;
 let invoked=0;const handle=businessHandler('api',()=>{
  invoked++;assert(businessContext()?.access_revoked_before===adminCutoff,'downstream admin scope lost qualification cutoff');
  assertTenantIdentity(businessContext(),{issuedAtMs:(now-10)*1000});return new Response('{}');
 });
 const stale=await handle(request());assert(stale.status===401,'decoded fresh iat cannot replace stale provider claim');
 assert((await stale.json()).error.code==='TENANT_REAUTH_REQUIRED');assert(invoked===0,'stale token reached handler');
 f.issued=now-10;assert((await handle(request())).status===200);assert(invoked===1);
 f.context={...tenant,access_revoked_before:adminCutoff,admin_access_revoked_before:tenantCutoff};f.issued=now-30;
 assert((await handle(request())).status===401,'tenant cutoff must also remain authoritative');assert(invoked===1);
}));

Deno.test('#97 runtime: Owner verification uses approved account Channel despite tenant Provider change',()=>transport(async f=>{
 f.context={...tenant,line_config:{adminChannelId:'2010999999',adminLiffId:'2010999999-admin'}};
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 const original=token();assert((await handle(request({idToken:original,channel:'2012000000'}))).status===200);assert(invoked===1);
 const verify=f.calls.find(c=>c.path==='/oauth2/v2.1/verify');
 assert(verify?.body.client_id==='2010791619','account Owner must verify against approved Channel');assert(verify?.body.id_token===original,'verifier did not receive original token');
 assert(f.calls[0].path.endsWith('/platform_business_context_v2'),'qualification metadata must come from mandatory v2 RPC');
 f.verifiedAudience='2010999999';
 const forbidden=await handle(request({idToken:original}));
 assert(forbidden.status===401,'tenant Provider token must not act as Owner');
 assert(invoked===1,'wrong-audience token must not reach admin handler');
}));

Deno.test('AC-GLOBAL-LIFF-010: independently configured merchants do not depend on the global fallback',()=>transport(async f=>{
 const configured='2010999999';
 f.context={...tenant,line_config:{adminChannelId:configured,adminLiffId:configured+'-admin'}};
 f.globalLoginStatus=503;
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 const merchant=await handle(request({idToken:token(owner,configured)}));
 assert(merchant.status===200,'a valid merchant-specific login must still load if the shared setting is unavailable');
 assert(f.calls.some(c=>c.path==='/oauth2/v2.1/verify'&&c.body.client_id===configured),'merchant token still requires provider verification against its trusted channel');
 assert(!f.calls.some(c=>c.path.endsWith('/platform_default_admin_login_get')),'merchant authentication must not read the shared setting');
 const legacy=await handle(request({idToken:token(owner,'2010791619')}));
 assert(legacy.status===503,'an account-level login still needs the current shared setting');
 f.context={...tenant,line_config:{}};
 const unconfigured=await handle(request({idToken:token(owner,configured)}));
 assert(unconfigured.status===503,'missing merchant pairing must not silently use an unverified or stale channel');
 assert(invoked===1,'only the provider-verified merchant login may reach the handler');
}));

Deno.test('#97 runtime: missing or invalid qualification metadata and unavailable v2 RPC fail closed',()=>transport(async f=>{
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 const missingStatus={...tenant} as any;delete missingStatus.owner_qualification_status;
 const missingCutoff={...tenant} as any;delete missingCutoff.admin_access_revoked_before;
 for(const context of [missingStatus,missingCutoff,{...tenant,owner_qualification_status:'invalid'},{...tenant,admin_access_revoked_before:'invalid'}]){
  f.context=context;const response=await handle(request());assert(response.status===503,'incomplete or invalid v2 metadata must fail closed');
 }
 f.rpcStatus=404;assert((await handle(request())).status===503);assert(invoked===0,'unavailable metadata reached handler');
}));

Deno.test('#97 runtime: member wrapper operations keep tenant freshness without inheriting owner qualification',()=>transport(async f=>{
 f.context={...tenant,owner_qualification_status:'suspended',admin_access_revoked_before:adminCutoff};
 let invoked=0;
 for(const [name,body]of [
  ['api',{action:'user.member.bootstrap'}],
  ['pointcard-extension-api',{action:undefined,operation:'member.settings.get'}],
  ['pointcard-extension-api',{action:undefined,operation:'member.redeem'}],
  ['event-ticket-extension-api',{action:undefined,operation:'member.settings.get'}],
  ['event-ticket-extension-api',{action:undefined,operation:'member.today-usable'}],
  ['event-ticket-extension-api',{action:undefined,operation:'member.redeem'}],
  ['booking-cancellation-api',{action:'member.list',clientType:'member'}],
  ['booking-cancellation-api',{action:'member.request',clientType:'member'}],
 ] as [string,Record<string,unknown>][]){
  const handle=businessHandler(name,()=>{
   invoked++;assert(businessContext()?.access_revoked_before===tenantCutoff,'owner cutoff leaked into member scope');
   assertTenantIdentity(businessContext(),{issuedAtMs:(now-30)*1000});return new Response('{}');
  });
  assert((await handle(request({...body,idToken:token(member)}))).status===200,name+' member must retain endpoint authentication');
 }
 assert(invoked===8);assert(!f.calls.some(c=>c.path==='/oauth2/v2.1/verify'),'runtime must leave member token verification to existing endpoint contract');
}));

Deno.test('#97 runtime: each merchant uses its own current qualification and jobs retain dispatch-secret routing',()=>transport(async f=>{
 let invoked=0;const handle=businessHandler('api',()=>{invoked++;return new Response('{}');});
 assert((await handle(request())).status===200);
 f.context={...tenant,id:'20000000-0000-4000-8000-000000000002',slug:'merchant-b',owner_line_user_id:other,owner_qualification_status:'suspended'};
 f.verifiedSub=other;assert((await handle(request({business:'merchant-b',idToken:token(other)}))).status===403);assert(invoked===1);
 f.context={...tenant,owner_qualification_status:'suspended',admin_access_revoked_before:adminCutoff};
 const job=businessHandler('booking-line-notifications',()=>{invoked++;return new Response('{}');});
 const before=f.calls.filter(c=>c.path==='/oauth2/v2.1/verify').length;
 assert((await job(request({action:undefined,idToken:undefined,dispatchSecret:'synthetic-secret'}))).status===200);
 assert(invoked===2);assert(f.calls.filter(c=>c.path==='/oauth2/v2.1/verify').length===before,'job must retain its dispatch-secret verifier');
}));

Deno.test('AC-LOGIN-001: tenant LINE configuration cannot replace the approved Owner authentication Channel',()=>{
 const originalEnv=Deno.env.get;
 try{
  // Reuse the isolated environment fixture; no --allow-env privilege needed.
  for(const approved of ['2010791619','2011356226']){
   Deno.env.get=(name:string)=>name==='LINE_ADMIN_CHANNEL_ID'?approved:undefined;
   for(const flags of [
    {adminCustomLineReady:false,customLineReady:false},
    {adminCustomLineReady:true,customLineReady:true},
    {adminCustomLineReady:false,customLineReady:true},
    {adminCustomLineReady:true,customLineReady:false},
   ]){
    scope.run({...flags,line_config:{
      adminChannelId:'2099887766',adminLiffId:'2099887766-OtherProvider',
      memberChannelId:'2099887700',memberLiffId:'2099887700-Member',
      messagingChannelId:'2099887799',
     },credentials:{channelAccessToken:'synthetic'},features:{frontdesk:true}},()=>{
     assert(businessEnv('LINE_ADMIN_CHANNEL_ID')===approved,
      'merchant LINE settings must not change the approved Owner login Channel');
     if(flags.customLineReady)assert(businessEnv('LINE_MEMBER_CHANNEL_ID')==='2099887700',
      'member LINE settings remain scoped by tenant');
    });
   }
  }
 }finally{Deno.env.get=originalEnv;}
});

Deno.test('AC-LOGIN-002: approved management landing stays accessible when LINE notification credentials are unreadable',()=>transport(async f=>{
 f.context={...tenant,credentials_configured:true,line_config:{
  adminChannelId:'2099887766',adminLiffId:'2099887766-OtherProvider',
  messagingChannelId:'2099887799',memberChannelId:'2099887700',memberLiffId:'2099887700-Member',
 }};
 let loaded=0;
 const handler=businessHandler('api',()=>{
  loaded++;
  assert(businessContext()?.verifiedAdmin?.actor===owner,'must retain provider-verified Owner identity');
  assert(!businessContext()?.credentials,'login must not load optional Messaging secrets');
  return Response.json({ok:true});
 });
 for(const action of ['admin.bootstrap','admin.summary','admin.sync.status']){
  const result=await handler(request({action}));
  assert(result.status===200,'unreadable merchant notification credentials cannot block '+action);
 }
 assert(loaded===3,'all protected landing actions should reach the verified handler');
 assert(f.calls.every(c=>!c.path.includes('credentials')),'sign-in unexpectedly loaded configured Messaging credentials');
 f.context={...f.context,owner_qualification_status:'suspended'};
 assert((await handler(request({action:'admin.bootstrap'}))).status===403,
  'skipping optional Messaging credentials must never skip Owner suspension');
 assert(loaded===3,'suspended admin reached the protected handler');
}));


Deno.test('admin cancellation RPC uses the verified owner or operator grant revision, never caller input',()=>transport(async f=>{
 const action={action:'admin.booking.status.update',status:'cancelled',p_grant_version:999};
 for(const role of ['owner','legacy','operator']){
  f.context={...tenant,owner_admin_permissions:role==='owner'?{
   version:9,featureGrants:{booking:true},actionGrants:['booking.edit'],
  }:null};
  f.verifiedSub=role==='operator'?other:owner;
  f.operatorScope=role==='operator'?{booking:true,_grantVersion:4,_actionGrants:['booking.edit']}:null;
  const handle=businessHandler('api',async()=>{
   const db=createClient('https://runtime-fixture.supabase.co','synthetic-service');
   const result=await db.rpc('platform_admin_cancel_booking',{
    p_actor:f.verifiedSub,p_tenant_id:'caller-tenant',p_issued_at:'2099-01-01',p_grant_version:999,
    p_booking:'synthetic-booking',p_expected:'2099-01-01',p_note:'',
   });
   assert(result.data==='synthetic-booking'&&!result.error,'RPC should reach control channel');
   return new Response('{}');
  });
  assert((await handle(request(action))).status===200,role+' request failed');
  const call=f.calls.filter(c=>c.path.endsWith('/platform_admin_cancel_booking')).at(-1)!;
  assert(call.body.p_grant_version===(role==='owner'?9:role==='operator'?4:null),role+' revision mismatch');
  assert(call.body.p_actor===f.verifiedSub&&call.body.p_tenant_id===tenant.id,'command is scoped at server');
  assert(call.body.p_issued_at===new Date(f.issued*1000).toISOString(),'provider proof is not caller-controlled');
 }
}));

Deno.test('AC505-CAL-EDGE: verified merchant owner and booking operator read only the requested exclusive leave projection',()=>transport(async f=>{
 // Capture the real Edge handler without opening a listener. Authentication,
 // merchant resolution, grant checks and both Supabase clients run normally.
 const original=Deno.serve;
 let handle!:(request:Request)=>Promise<Response>;
 try{
  Deno.serve=((fn:typeof handle)=>{handle=fn;}) as unknown as typeof Deno.serve;
  await import('../booking-admin-api/index.ts');
 }finally{Deno.serve=original;}
 const action='admin.booking.technician-leave.calendar',scope='activity-exclusive';
 const startDate='2032-02-01',endDate='2032-02-29';
 const a='10000000-0000-4000-8000-000000000010',b='10000000-0000-4000-8000-000000000037';
 const leaves=[{technicianId:a,displayName:'10',startDate,endDate:startDate},{technicianId:b,displayName:'37',startDate:endDate,endDate}];
 const data={scope,technicianIds:[b,a],technicianLeaves:leaves};
 f.context={...tenant,runtime_schema:'business_'+tenant.id.replaceAll('-','')};
 f.calendar={result:data,adminStatus:'active'};
 const calls=()=>f.calls.filter(c=>c.path.endsWith('_leave_calendar'));
 const send=async(fields:Record<string,unknown>={},status=200)=>{
  const response=await handle(request({action,scope,startDate,endDate,...fields}));
  const payload=await response.json();
  assert(response.status===status,'expected '+status+' got '+response.status+' '+JSON.stringify(payload));
  if(status!==200)assert(!payload.data,'failed requests cannot include calendar data');
  return payload.data;
 };
 const authorized=await send({technicianIds:['caller'],p_tenant_id:'caller',primaryOnly:true});
 assert(JSON.stringify(authorized)===JSON.stringify(data),'must preserve both days and configured order');
 const entry=calls()[0];
 assert(entry.path.endsWith('/rpc/platform_admin_booking_activity_exclusive_leave_calendar'));
 assert(entry.headers.get('Content-Profile')==='public','must target the public projection');
 assert(JSON.stringify(entry.body)===JSON.stringify({p_tenant_id:tenant.id,p_start_date:startDate,p_end_date:endDate}));
 assert(f.calls.some(c=>c.path.endsWith('/consume_api_rate_limit')&&c.body.p_is_write===false));
 f.verifiedSub=other;f.operatorScope={booking:true,_actionGrants:[]};
 await send();
 assert(calls().length===2);
 f.operatorScope={membership:true};
 await send({},403);
 f.operatorScope=null;
 await send({},403);
 f.verifiedSub=owner;
 f.calendar.adminStatus='pending';
 await send({},403);
 f.calendar.adminStatus='active';
 f.verifyStatus=401;
 await send({},401);
 f.verifyStatus=200;
 f.issued=now-90;await send({},401);f.issued=now-10;
 const active=f.context;
 for(const patch of [{slug:'merchant-b'},{runtime_schema:'business_'+'b'.repeat(32)},{status:'suspended'},
    {owner_qualification_status:'suspended'},{expires_at:'2000-01-01T00:00:00Z'},
    {features:{booking:false}},{features:{booking:true,technician:false}}]){
  f.context={...active,...patch};await send({},403);
 }
 f.context=active;
 await send({business:undefined},403);
 for(const fields of [{scope:'unexpected'},{scope:['activity-exclusive']},{startDate:[startDate]},
   {endDate:'2032-02-30'},{endDate:'2032-01-01'},{endDate:'2033-02-01'}])await send(fields,400);
 assert(calls().length===2,'invalid requests reached the calendar');
 for(const invalid of [leaves,{technicianLeaves:leaves},{...data,scope:'primary'},
   {...data,technicianIds:[a]},{...data,technicianIds:[a,b,a]},{...data,technicianLeaves:[{...leaves[0],startDate:'2032-01-31'}]}]){
  f.calendar.result=invalid;await send({},503);
 }
 f.calendar.result=[leaves[0]];
 assert((await send({scope:'primary'})).scope==='primary');
 assert(calls().at(-1)?.path.endsWith('/rpc/platform_admin_booking_primary_technician_leave_calendar'));
 f.calendar.result=leaves;
 await send({scope:'primary'},503);
 const full=await send({scope:undefined});
 assert(full.scope===undefined&&full.technicianLeaves.length===2);
 assert(calls().at(-1)?.path.endsWith('/rpc/platform_admin_booking_technician_leave_calendar'));
}));
