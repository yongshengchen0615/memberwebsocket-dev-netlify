import { businessHandler,createClient,withBusinessModule } from './business-runtime.ts';
import { businessEnv,businessFetch,scope } from './business-scope.ts';
import { sealCredentials } from './platform-crypto.mjs';
const assert=(condition:unknown,message='assertion failed')=>{if(!condition)throw Error(message);};
const ownerA='U'+'a'.repeat(32),ownerB='U'+'b'.repeat(32);
const token=(sub:string)=>'e30.'+btoa(JSON.stringify({sub}))+'.signature';
const a={id:'10000000-0000-4000-8000-000000000001',slug:'merchant-a',name:'A',status:'active',runtime_schema:'business_'+'a'.repeat(32),owner_line_user_id:ownerA,owner_qualification_status:'approved',admin_access_revoked_before:null,features:{membership:true,points:true,booking:true},line_config:{},credentials_configured:false};
const b={...a,id:'20000000-0000-4000-8000-000000000002',slug:'merchant-b',name:'B',runtime_schema:'business_'+'b'.repeat(32),owner_line_user_id:ownerB};
Deno.test('Connection AC-003: server database clients do not retain unused auth refresh intervals',async()=>{
 const db=createClient('https://runtime-fixture.supabase.co','synthetic-service');
 // Deno's resource sanitizer catches an auth refresh interval left alive.
 // This server client uses its service key and has no user refresh session.
 assert((await db.auth.getSession()).data.session===null);
});
// Only the LINE transport is stubbed; businessHandler uses the real verifier.
const verified=(init?:RequestInit)=>{
 const body=new URLSearchParams(init?.body as string),idToken=body.get('id_token')||'';
 const sub=JSON.parse(atob(idToken.split('.')[1])).sub;
 return {sub,aud:body.get('client_id'),iss:'https://access.line.me',iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+300};
};
Deno.test('AC-004: stored dependencies reject with 403 before the real settlement handler and re-enable without deleting selections',async()=>{
 const oldEnv=Deno.env.get,oldFetch=globalThis.fetch;let events=false,invoked=0;
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const reply=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(url.pathname.endsWith('/platform_operator_authorization'))return reply(null);
  if(url.pathname.endsWith('/platform_business_context_v2'))return reply({...a,features:{...a.features,events}});
  if(url.pathname==='/oauth2/v2.1/verify')return reply(verified(init));
  if(url.pathname.endsWith('/booking_items'))return reply([{service_type:'Massage',counts_toward_membership:true}]);
  if(url.pathname.endsWith('/booking_benefit_selections'))return reply([{benefit_kind:'event'}]);
  throw Error('unexpected path '+url.pathname);
 }) as typeof fetch;
 try{
  const handler=businessHandler('booking-admin-operations',()=>{invoked++;return new Response('{"ok":true,"data":{}}');});
  const request=()=>new Request('https://backend.test',{method:'POST',body:JSON.stringify({business:'merchant-a',idToken:token(ownerA),action:'admin.booking.status.complete',bookingId:'10000000-0000-4000-8000-000000000009'})});
  const blocked=await handler(request());assert(blocked.status===403);assert((await blocked.json()).error.code==='FEATURE_DISABLED');assert(invoked===0);
  events=true;assert((await handler(request())).status===200);assert(invoked===1);
 }finally{Deno.env.get=oldEnv;globalThis.fetch=oldFetch;}
});
Deno.test('AC-186: dispatch resolves each purpose and never falls back from disabled or corrupt notification routes',async()=>{
 const oldEnv=Deno.env.get,oldFetch=globalThis.fetch,key=btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
 const base=await sealCredentials(a.id+':booking',{channelAccessToken:'synthetic-base',channelSecret:'a'.repeat(32)},key);
 const pointBase=await sealCredentials(a.id+':points',{channelAccessToken:'synthetic-points',channelSecret:'a'.repeat(32)},key);
 const envelopes:Record<string,unknown>={};for(const purpose of ['admin','member'])envelopes[purpose]=await sealCredentials(a.id+':booking:notify:'+purpose,{channelAccessToken:'synthetic-'+purpose},key);
 let disabled=false,broken=false;
 Deno.env.get=(name:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',PLATFORM_CREDENTIAL_ENCRYPTION_KEY:key} as Record<string,string>)[name];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const p=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  const body=typeof init?.body==='string'?JSON.parse(init.body):{};
  const reply=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(p.endsWith('/platform_business_context_v2'))return reply({...a,module_line:{points:{credentialsConfigured:true,line:{}},booking:{credentialsConfigured:true,line:{},notifications:{admin:{mode:disabled?'disabled':'custom'},member:{mode:'custom'}}}}});
  if(p==='/oauth2/v2.1/verify')return reply(verified(init));
  if(p.endsWith('/platform_module_credentials'))return reply({scope:'module',envelope:body.p_feature==='points'?pointBase:base});
  if(p.endsWith('/platform_notification_credentials'))return reply({admin:{mode:'custom',envelope:broken?envelopes.member:envelopes.admin},member:{mode:'custom',envelope:envelopes.member}});
  if(p.endsWith('/booking_notification_config'))return reply({BOOKING_NOTIFICATION_DISPATCH_SECRET:'synthetic-dispatch'});
  throw Error('unexpected path '+p);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async()=>{
   const db=createClient('https://runtime-fixture.supabase.co','fixture',{auth:{autoRefreshToken:false,persistSession:false}});
   const config=await db.rpc('booking_notification_config');
   const nested=await withBusinessModule('points',async()=>await db.rpc('get_line_messaging_token'));
   assert(nested.data==='synthetic-points','a DB client created before withBusinessModule must read the active module token');
   return new Response(JSON.stringify(config.data));
  });
  const req=()=>new Request('https://backend.test',{method:'POST',body:JSON.stringify({business:'merchant-a',idToken:token(ownerA),action:'admin.booking.settings.save'})});
  const first=await(await handler(req())).json();assert(first.LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN==='synthetic-admin');assert(first.LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN==='synthetic-member');
  disabled=true;const second=await(await handler(req())).json();assert(second.LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN==='');assert(second.ADMIN_NOTIFICATIONS_DISABLED===true);assert(second.LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN==='synthetic-member');
  disabled=false;broken=true;const third=await(await handler(req())).json();assert(third.LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN==='','another purpose envelope must never decrypt or fall back');assert(third.LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN==='synthetic-member','an invalid admin channel must not block the member channel');
 }finally{Deno.env.get=oldEnv;globalThis.fetch=oldFetch;}
});
Deno.test('AC-210: production request adapter enforces fresh grants, private schemas, storage prefixes and concurrent isolation',async()=>{
 const previousEnv=Deno.env.get;
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'server-only-fixture'} as Record<string,string>)[key];
 const previous=globalThis.fetch,calls:any[]=[];let latestA=structuredClone(a);
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url),headers=new Headers(init?.headers);
  const body=typeof init?.body==='string'?JSON.parse(init.body):{};
  calls.push({path:url.pathname,headers,body});
  const reply=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(url.pathname.endsWith('/platform_admin_platinum_exchange')||url.pathname.endsWith('/platform_member_platinum_exchange'))return reply({enabled:false});
  if(url.pathname.endsWith('/platform_admin_member_join_technicians'))return reply({technicians:[],enabled:false,version:0,alreadyApplied:false});
  if(url.pathname.endsWith('/platform_admin_membership_reward_settings'))return reply({settings:[],alreadyApplied:false});
  if(url.pathname.endsWith('/platform_operator_authorization'))return reply(null);
  if(url.pathname.endsWith('/platform_business_context_v2'))return reply(body.p_slug==='merchant-b'||body.p_actor===ownerB?b:latestA);
  if(url.pathname.endsWith('/platform_recheck_owner_admin_revision'))return reply(body.p_tenant_id===latestA.id&&body.p_grant_version===null);
  if(url.pathname==='/oauth2/v2.1/verify')return reply(verified(init));
  if(url.pathname.endsWith('/members')){await new Promise(r=>setTimeout(r,2));return reply([{id:headers.get('accept-profile')}]);}
  if(url.pathname.includes('/storage/v1/object/sign/'))return reply({signedURL:'/object/sign/'+url.pathname.split('/sign/')[1]+'?token=fixture'});
  if(url.hostname==='api.line.me')return reply({ok:true});
  throw Error('Unexpected transport '+url.href);
 }) as typeof fetch;
 try{
  let invoked=0;
  const handler=businessHandler('api',async()=>{
   invoked++;
   await Promise.resolve();
   const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{autoRefreshToken:false,persistSession:false}});
   const result=await db.from('members').select('id');
   return new Response(JSON.stringify({ok:true,data:result.data}));
  });
  const request=(business='merchant-a',action='admin.pointcards.save',idToken=token(ownerA))=>new Request('https://api.test',{method:'POST',headers:{Origin:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app'},body:JSON.stringify({business,action,idToken})});
  const res=await handler(request());assert(res.status===200);assert((await res.json()).data[0].id===a.runtime_schema);
  // AC449: a control-schema RPC does not inherit PostgREST tenant headers.
  // Verify the adapter pins the scope even if the handler passes extra data.
  const rewards=businessHandler('api',async()=>{
   const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{autoRefreshToken:false,persistSession:false}});
   const mismatch=await db.rpc('platform_admin_membership_reward_settings',{p_actor:ownerB,p_input:{}});
   assert(mismatch.error?.message==='ADMIN_REQUIRED');
   const result=await db.rpc('platform_admin_membership_reward_settings',{
    p_actor:ownerA,p_tenant_id:b.id,p_grant_version:77,p_issued_at:'unverified',p_input:{},
   });
   assert(!result.error);
   return Response.json({ok:true,data:result.data});
  });
  assert((await rewards(request('merchant-a','admin.membership-rewards.get'))).status===200);
  const rewardCalls=calls.filter(call=>call.path.endsWith('/platform_admin_membership_reward_settings'));
  assert(rewardCalls.length===1);
  const rewardArgs=rewardCalls[0].body;
  assert(rewardArgs.p_tenant_id===a.id&&rewardArgs.p_actor===ownerA&&rewardArgs.p_grant_version===null);
  assert(Number.isFinite(Date.parse(rewardArgs.p_issued_at))&&Object.keys(rewardArgs.p_input).length===0);
  const joinSettings=businessHandler('api',async()=>{
   const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{autoRefreshToken:false,persistSession:false}});
   const denied=await db.rpc('platform_admin_member_join_technicians',{p_actor:ownerB,p_input:{}});
   assert(denied.error?.message==='ADMIN_REQUIRED');
   const result=await db.rpc('platform_admin_member_join_technicians',{
    p_actor:ownerA,p_tenant_id:b.id,p_grant_version:77,p_issued_at:'unverified',p_input:{},
   });
   assert(!result.error);
   return Response.json({ok:true,data:result.data});
  });
  assert((await joinSettings(request('merchant-a','admin.member-join-technicians.get'))).status===200);
  const joinCalls=calls.filter(call=>call.path.endsWith('/platform_admin_member_join_technicians'));
  assert(joinCalls.length===1&&joinCalls[0].body.p_tenant_id===a.id&&joinCalls[0].body.p_actor===ownerA);
  assert(joinCalls[0].body.p_grant_version===null&&Number.isFinite(Date.parse(joinCalls[0].body.p_issued_at)));
  // AC450 control RPCs use the current tenant even when extra fields are
  // provided by an internal caller. Only the verified admin can configure.
  const platinum=businessHandler('api',async()=>{
   const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
   const mismatch=await db.rpc('platform_admin_platinum_exchange',{p_actor:ownerB,p_input:{}});
   assert(mismatch.error?.message==='ADMIN_REQUIRED');
   const admin=await db.rpc('platform_admin_platinum_exchange',{
    p_actor:ownerA,p_tenant_id:b.id,p_grant_version:42,p_issued_at:'bad',p_input:{offset:50},
   });
   const member=await db.rpc('platform_member_platinum_exchange',{
    p_actor:ownerA,p_member_id:'fixture-member',p_tenant_id:b.id,p_input:{},
   });
   assert(!admin.error&&!member.error);
   return Response.json({ok:true,data:{}});
  });
  Object.assign(latestA,{entitlements:{membershipTiers:['platinum']}});
  assert((await platinum(request('merchant-a','admin.platinum.get'))).status===200);
  const exchanges=calls.filter(call=>call.path.endsWith('_platinum_exchange'));
  assert(exchanges.length===2);
  assert(exchanges.every(call=>call.body.p_tenant_id===a.id&&call.body.p_actor===ownerA));
  assert(exchanges[0].body.p_grant_version===null&&exchanges[0].body.p_input.offset===50);
  assert(Number.isFinite(Date.parse(exchanges[0].body.p_issued_at))&&exchanges[1].body.p_member_id==='fixture-member');
  const before=invoked;latestA.features.points=false;
  assert((await handler(request())).status===403);assert(invoked===before,'disabled action must not execute its handler');
  latestA=structuredClone(a);latestA.status='suspended';assert((await handler(request())).status===403);
  latestA=structuredClone(a);
  assert((await handler(request('merchant-b'))).status===403,'foreign admin cannot create pending rows in another business');
  const concurrent=await Promise.all(Array.from({length:16},(_,i)=>handler(i%2?request('merchant-b','admin.pointcards.save',token(ownerB)):request())));
  for(const [i,res]of concurrent.entries())assert((await res.json()).data[0].id===(i%2?b:a).runtime_schema,'async scopes crossed');
  const storage=businessHandler('api',async()=>{
   const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{autoRefreshToken:false,persistSession:false}});
   const url=await db.storage.from('booking-receipts').createSignedUrl('member/a.png',60);
   assert(url.data?.signedUrl.includes(a.id+'/member/a.png'));
   let rejected=false;try{await db.storage.from('booking-receipts').remove(['../other-business/a.png']);}catch{rejected=true;}assert(rejected);
   assert(businessEnv('LINE_MESSAGING_CHANNEL_ACCESS_TOKEN')==='','must never fall back to the legacy LINE token');
   await businessFetch('https://api.line.me/v2/bot/message/push',{method:'POST',body:JSON.stringify({messages:[{action:{uri:'https://liff.line.me/2010787602-example'}}]})});
   return new Response('{}');
  });
  assert((await storage(request('merchant-a','admin.bootstrap'))).ok);
  const pushed=calls.find(c=>c.path==='/v2/bot/message/push');assert(pushed.body.messages[0].action.uri.endsWith('?business=merchant-a'));
 }finally{globalThis.fetch=previous;Deno.env.get=previousEnv;}
});

Deno.test('AC-181-002/AC-184-03: production verification rejects old provider-verified tokens after resume and expired requests never execute',async()=>{
 const {verifyLineIdTokenContract}=await import('./auth-contract.ts');
 const previousEnv=Deno.env.get,previous=globalThis.fetch;
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 let issued=Math.floor(Date.now()/1000)-30;const cutoff=new Date((issued+10)*1000).toISOString();
 let expired=false,executed=0,starts_at:string|null=null;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const path=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  const response=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(path.endsWith('/platform_business_context_v2'))return response({...a,access_revoked_before:cutoff,starts_at,expires_at:expired?'2000-01-01T00:00:00Z':null});
  if(path==='/oauth2/v2.1/verify')return response({sub:ownerA,aud:'2010791619',iss:'https://access.line.me',iat:issued,exp:Math.floor(Date.now()/1000)+300,name:'fixture'});
  if(path.endsWith('/admins'))return response({role:'admin',status:'active'});
  return response(null);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async()=>{
   try{await verifyLineIdTokenContract({idToken:'provider-verified',expectedChannelId:'2010791619',createError:(status,code,message)=>Object.assign(Error(message),{status,code})});executed++;return new Response('{}');}
   catch(e){return new Response(JSON.stringify({code:(e as any).code}),{status:(e as any).status||500});}
  });
  const req=()=>new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',action:'admin.bootstrap',idToken:token(ownerA)})});
  const old=await handler(req());assert(old.status===401);assert((await old.json()).error.code==='TENANT_REAUTH_REQUIRED');assert(executed===0);
  issued+=20;assert((await handler(req())).status===200);assert(executed===1);
  starts_at='2099-01-01T00:00:00Z';
  const blocked=await handler(req());assert(blocked.status===403);
  assert((await blocked.json()).error.code==='TENANT_NOT_STARTED');assert(executed===1);
  starts_at='2000-01-01T00:00:00Z';
  expired=true;assert((await handler(req())).status===403);assert(executed===1);
 }finally{Deno.env.get=previousEnv;globalThis.fetch=previous;}
});

Deno.test('AC-ENV-002/003: request adapter reads only the action module credentials and never falls back on a configured-module failure',async()=>{
 const {sealCredentials}=await import('./platform-crypto.mjs');
 const previousEnv=Deno.env.get,previous=globalThis.fetch,key=btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
 const envelopes:Record<string,unknown>={};for(const f of ['membership','points'])envelopes[f]=await sealCredentials(a.id+':'+f,{channelAccessToken:'synthetic-'+f,channelSecret:'a'.repeat(32)},key);
 Deno.env.get=(name:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',PLATFORM_CREDENTIAL_ENCRYPTION_KEY:key} as Record<string,string>)[name];
 let broken=false;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const path=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  const body=typeof init?.body==='string'?JSON.parse(init.body):{};
  const response=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(path.endsWith('/platform_business_context_v2'))return response({...a,module_line:Object.fromEntries(['membership','points'].map(f=>[f,{credentialsConfigured:true,line:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin',memberChannelId:f==='membership'?'2010787602':'2010789999',messagingChannelId:'2010123456',[f==='membership'?'memberLiffId':'pointsLiffId']:(f==='membership'?'2010787602':'2010789999')+'-fixture'}}]))});
  if(path==='/oauth2/v2.1/verify')return response(verified(init));
  if(path.endsWith('/platform_module_credentials'))return response(broken?null:{scope:'module',envelope:envelopes[body.p_feature]});
  throw Error('unexpected request '+path);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async()=>{const db=createClient('https://runtime-fixture.supabase.co','fixture',{auth:{autoRefreshToken:false,persistSession:false}});const result=await db.rpc('get_line_messaging_token');return new Response(JSON.stringify({token:result.data,channel:businessEnv('LINE_MEMBER_CHANNEL_ID')}));});
  for(const f of ['membership','points']){
   const req=()=>new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',action:f==='membership'?'admin.member.update':'admin.pointcards.save',idToken:token(ownerA)})});
   const data=await(await handler(req())).json();assert(data.token==='synthetic-'+f);assert(data.channel===(f==='membership'?'2010787602':'2010789999'));
   broken=true;assert((await handler(req())).status===503);broken=false;
  }
 }finally{Deno.env.get=previousEnv;globalThis.fetch=previous;}
});

Deno.test('AC-187-003: real Storage SDK keeps signed upload paths scoped and rejects token/path substitution',async()=>{
 const {scope}=await import('./business-scope.ts');
 const previous=globalThis.fetch,grants=new Map<string,string>(),objects=new Map<string,unknown>();
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const prefix='/storage/v1/object/upload/sign/booking-receipts/';
  assert(u.pathname.startsWith(prefix),'unexpected Storage operation');
  const path=u.pathname.slice(prefix.length);
  const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  if(init?.method==='POST'){
   assert(new Headers(init.headers).get('x-upsert')!=='true','receipt upload cannot overwrite existing objects');
   const token='synthetic-'+grants.size;grants.set(token,path);
   return reply({url:'/object/upload/sign/booking-receipts/'+path+'?token='+token});
  }
  if(grants.get(u.searchParams.get('token')||'')!==path)return reply({statusCode:'403',error:'Invalid upload signature',message:'Invalid upload signature'},403);
  if(objects.has(path))return reply({statusCode:'409',error:'Duplicate',message:'Asset Already Exists'},409);
  objects.set(path,init?.body);return reply({Key:'booking-receipts/'+path});
 }) as typeof fetch;
 try{
  // The browser uses an unscoped publishable client; the API signs via its
  // scoped service client. A token is usable only with the SDK-returned path.
  const browser=createClient('https://runtime-fixture.supabase.co','sb_publishable_synthetic',{auth:{autoRefreshToken:false,persistSession:false}});
  for(const tenant of [null,a,b]){
   const sign=()=>createClient('https://runtime-fixture.supabase.co','server-only-fixture',{auth:{autoRefreshToken:false,persistSession:false}}).storage.from('booking-receipts').createSignedUploadUrl('member/receipt.png',{upsert:false});
   const result=tenant?await scope.run(tenant,sign):await sign();
   assert(!result.error&&result.data);
   const data=result.data!;assert(data.path===(tenant?tenant.id+'/':'')+'member/receipt.png');
   const bad=await browser.storage.from('booking-receipts').uploadToSignedUrl('foreign/receipt.png',data.token,new Uint8Array([1]));
   assert(bad.error,'signed token cannot authorize another tenant/path');
   const uploaded=await browser.storage.from('booking-receipts').uploadToSignedUrl(data.path,data.token,new Uint8Array([1]));
   assert(!uploaded.error,uploaded.error?.message);
   const repeat=await browser.storage.from('booking-receipts').uploadToSignedUrl(data.path,data.token,new Uint8Array([2]));
   assert(repeat.error,'replay cannot overwrite a receipt');
  }
  assert(objects.size===3,'legacy and the two tenants have distinct stored objects');
 }finally{globalThis.fetch=previous;}
});

Deno.test('#124 LIFF-only runtime uses the module Login/LIFF without loading any Messaging secret',async()=>{
 const previousEnv=Deno.env.get,previous=globalThis.fetch;
 Deno.env.get=(name:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',LINE_CALENDAR_CHANNEL_ID:'2099999999'} as Record<string,string>)[name];
 globalThis.fetch=(async(input:RequestInfo|URL)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const path=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  if(path.endsWith('/platform_business_context_v2'))return new Response(JSON.stringify({...a,features:{...a.features,calendar:true},credentials_configured:false,line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin'},module_line:{calendar:{credentialsConfigured:false,line:{memberChannelId:'2010787602',calendarLiffId:'2010787602-calendar',messagingChannelId:''}}}}));
  throw Error('LIFF-only runtime must not load Messaging credentials: '+path);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async()=>{
   const db=createClient('https://runtime-fixture.supabase.co','fixture',{auth:{autoRefreshToken:false,persistSession:false}}),liff=await db.rpc('get_line_setting',{p_key:'LINE_CALENDAR_LIFF_ID'}),token=await db.rpc('get_line_messaging_token');
   return new Response(JSON.stringify({channel:businessEnv('LINE_CALENDAR_CHANNEL_ID'),liff:liff.data,token:token.data}));
  });
  const response=await handler(new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',action:'user.calendar.bootstrap',idToken:token(ownerA)})}));
  assert(response.status===200);const result=await response.json();
  assert(result.channel==='2010787602','LIFF-only requests must verify against their module Login channel');
  assert(result.liff==='2010787602-calendar');assert(result.token===null);
 }finally{Deno.env.get=previousEnv;globalThis.fetch=previous;}
});

// The LINE provider remains the identity authority; JWT payloads below only
// model the same routing hints present in real signed tokens. Registry lookup
// makes changed-payload/forged tokens fail at the provider boundary.
async function liffIdentityFixture(run:(fixture:any)=>Promise<void>){
 const {verifyLineIdTokenContract}=await import('./auth-contract.ts');
 const previousEnv=Deno.env.get,previous=globalThis.fetch,providerCalls:string[]=[],idleCalls:any[]=[],identityCalls:any[]=[];
 let idleAllowed=true,idleIdentityChanged=false;
 const definition=[['member','membership','memberLiffId','LINE_MEMBER_CHANNEL_ID','2020000001'],['points','points','pointsLiffId','LINE_POINTS_CHANNEL_ID','2020000002'],['event','events','eventLiffId','LINE_EVENT_CHANNEL_ID','2020000003'],['calendar','calendar','calendarLiffId','LINE_CALENDAR_CHANNEL_ID','2020000004'],['booking','booking','bookingLiffId','LINE_MEMBER_CHANNEL_ID','2020000005']];
 const claims=new Map<string,string>();
 const issue=(channel:string,suffix='valid')=>{const value='e30.'+btoa(JSON.stringify({sub:ownerA,aud:channel,jti:suffix}))+'.signature';claims.set(value,channel);return value;};
 const context={...a,features:Object.fromEntries(definition.map(([,feature])=>[feature,true])),credentials_configured:false,line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin'},module_line:Object.fromEntries(definition.map(([,feature,liff,,channel])=>[feature,{credentialsConfigured:false,line:{memberChannelId:channel,[liff]:channel+'-'+feature,messagingChannelId:''}}]))};
 Deno.env.get=(name:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',LINE_MEMBER_CHANNEL_ID:'2010787602',LINE_POINTS_CHANNEL_ID:'2010787602',LINE_EVENT_CHANNEL_ID:'2010787602',LINE_CALENDAR_CHANNEL_ID:'2010787602'} as Record<string,string>)[name];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  // Exercise the real server-pinned config resolver without a network call.
  // The synthetic environment is this test project's LIFF, not caller input.
  const pinnedUrl=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  // Root-owned global unscoped LIFF; the fake private DB returns the same
  // authoritative value to every production business API test scenario.
  if(pinnedUrl.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(pinnedUrl.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  const path=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  if(path.endsWith('/platform_business_context_v2'))return reply(context);
  if(path.endsWith('/platform_portal_idle_session')){idleCalls.push(JSON.parse(init?.body as string));return reply(idleAllowed);}
  if(path.endsWith('/platform_portal_idle_identity_changed')){identityCalls.push(JSON.parse(init?.body as string));return reply(idleIdentityChanged);}
  if(path==='/oauth2/v2.1/verify'){
   const body=new URLSearchParams(init?.body as string),expected=body.get('client_id')||'',channel=claims.get(body.get('id_token')||'');providerCalls.push(expected);
   return reply({sub:ownerA,aud:channel,iss:'https://access.line.me',iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+300},channel===expected?200:400);
  }
  if(['/test_mode_settings','/admins','/members','/member_removal_jobs','/member_login_sessions'].some(table=>path.endsWith(table)))return reply(null);
  throw Error('LIFF-only identity must not load Messaging secrets or other data: '+path);
 }) as typeof fetch;
 const call=async(action:string,idToken:string,envName:string,name='api',extra={})=>{
  const handler=businessHandler(name,async request=>{
   const body=await request.json();
   try{
    assert(!Object.hasOwn(body,'portalIdle'),'idle transport must never change the business mutation hash');
    const identity=await verifyLineIdTokenContract({idToken:body.idToken,expectedChannelId:businessEnv(envName)||'2010787602',allowLoginClaim:action.endsWith('.session.claim'),createError:(status,code,message)=>Object.assign(Error(message),{status,code})});
    return new Response(JSON.stringify({actor:identity.lineUserId,channel:businessEnv(envName)}));
   }catch(error){const e=error as any;return new Response(JSON.stringify({error:{code:e.code}}),{status:e.status||500});}
  });
  const response=await handler(new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',action,idToken,...extra})}));
  return {status:response.status,body:await response.json()};
 };
 try{await run({definition,context,issue,call,providerCalls,idleCalls,identityCalls,setIdleAllowed:(v:boolean)=>idleAllowed=v,setIdentityChanged:(v:boolean)=>idleIdentityChanged=v});}finally{Deno.env.get=previousEnv;globalThis.fetch=previous;}
}
for(const surface of ['member','points','event','calendar','booking'])Deno.test('#124 LIFF-only '+surface+' session claim/status/logout verify the feature Channel before bootstrap',async()=>{
 await liffIdentityFixture(async({definition,issue,call}:any)=>{
  const [,feature,,,channel]=definition.find((item:string[])=>item[0]===surface),envName=definition.find((item:string[])=>item[0]===surface)[3],idToken=issue(channel);
  for(const operation of ['claim','status','logout']){
   const result=await call('user.'+surface+'.session.'+operation,idToken,envName,'api',{clientType:surface});
   assert(result.status===200,feature+' '+operation+' must verify its own Channel: '+JSON.stringify(result));assert(result.body.channel===channel);
  }
 });
});
Deno.test('#124 shared booking member-profile bootstrap uses the verified booking Channel while ordinary membership keeps its own',async()=>{
 await liffIdentityFixture(async({definition,issue,call}:any)=>{
  for(const surface of ['booking','member']){
   const channel=definition.find((item:string[])=>item[0]===surface)[4],idToken=issue(channel);
   for(const action of ['user.member.bootstrap','user.member.profile.save','user.member.terms.accept']){
    const result=await call(action,idToken,'LINE_MEMBER_CHANNEL_ID','member-profile-api',{clientType:'member'});
    assert(result.status===200,surface+' '+action+' must accept its verified Channel: '+JSON.stringify(result));assert(result.body.channel===channel);
   }
  }
 });
});
Deno.test('#124 identity routing preserves revoked-feature session cleanup without allowing feature reads or forged identity',async()=>{
 await liffIdentityFixture(async({context,issue,call,providerCalls}:any)=>{
  const channel='2020000005',idToken=issue(channel);context.features.booking=false;
  const logout=await call('user.booking.session.logout',idToken,'LINE_MEMBER_CHANNEL_ID');assert(logout.status===200,'session cleanup remains a workspace operation');
  const read=await call('user.booking.bootstrap',idToken,'LINE_MEMBER_CHANNEL_ID');assert(read.status===403&&read.body.error.code==='FEATURE_DISABLED');
  const revokedProfile=await call('user.member.bootstrap',idToken,'LINE_MEMBER_CHANNEL_ID','member-profile-api',{clientType:'member'});assert(revokedProfile.status===401&&revokedProfile.body.error.code==='AUTH_INVALID','a revoked module Channel must not become a shared profile identity');
  context.features.booking=true;
  const forged='e30.'+btoa(JSON.stringify({sub:ownerA,aud:channel,jti:'forged'}))+'.forged-signature';
  const rejected=await call('user.member.bootstrap',forged,'LINE_MEMBER_CHANNEL_ID','member-profile-api',{clientType:'member'});assert(rejected.status===401&&rejected.body.error.code==='AUTH_INVALID');assert(providerCalls.at(-1)===channel,'the provider verifies any routing hint against the stored Channel');
 });
});
Deno.test('#124 session identity does not depend on readable optional Messaging credentials',async()=>{
 await liffIdentityFixture(async({context,issue,call}:any)=>{
  context.module_line.calendar.credentialsConfigured=true;
  const result=await call('user.calendar.session.claim',issue('2020000004'),'LINE_CALENDAR_CHANNEL_ID');
  assert(result.status===200,'an unused Messaging secret must not block session verification: '+JSON.stringify(result));
 });
});

Deno.test('Connection AC-001/002: read-only monthly catalogue verifies identity without loading unused Messaging credentials',async()=>{
 await liffIdentityFixture(async({context,issue,call}:any)=>{
  context.module_line.membership.credentialsConfigured=true;
  context.module_line.membership.notifications={member:{mode:'custom'}};
  const result=await call('user.member.monthly-tier-benefits',issue('2020000001'),'LINE_MEMBER_CHANNEL_ID','member-profile-api',{clientType:'member'});
  assert(result.status===200,'unused Messaging credentials must not block the read-only catalogue: '+JSON.stringify(result));
  assert(result.body.actor===ownerA);assert(result.body.channel==='2020000001');
  // The optimization is an endpoint/action pair, not a global secret bypass.
  const bootstrap=await call('user.member.bootstrap',issue('2020000001'),'LINE_MEMBER_CHANNEL_ID','member-profile-api',{clientType:'member'});
  assert(bootstrap.status===503,'membership bootstrap retains the existing credential path');
  const other=await call('user.member.monthly-tier-benefits',issue('2020000001'),'LINE_MEMBER_CHANNEL_ID','api',{clientType:'member'});
  assert(other.status===503,'other endpoints retain their existing credential path');
 });
});

Deno.test('Connection AC-002/003: monthly optimization retains forged-token, revoked-feature and suspended-tenant denial',async()=>{
 await liffIdentityFixture(async({context,issue,call}:any)=>{
  const valid=issue('2020000001');
  const forged=valid.replace('signature','forged');
  assert((await call('user.member.monthly-tier-benefits',forged,'LINE_MEMBER_CHANNEL_ID','member-profile-api')).status===401);
  context.features.membership=false;
  assert((await call('user.member.monthly-tier-benefits',valid,'LINE_MEMBER_CHANNEL_ID','member-profile-api')).status===403);
  context.features.membership=true;context.status='suspended';
  assert((await call('user.member.monthly-tier-benefits',valid,'LINE_MEMBER_CHANNEL_ID','member-profile-api')).status===403);
 });
});
Deno.test('#124 shared foundation leaves requests without a LINE audience to the endpoint authentication contract',async()=>{
 await liffIdentityFixture(async({context}:any)=>{
  context.features={booking:true};
  // Endpoint authentication chooses and validates a test-session token when no
  // LINE ID token is provided. The outer routing layer must not preempt it.
  const handler=businessHandler('member-profile-api',async request=>{
   const body=await request.json();
   return new Response(JSON.stringify({authenticationInput:body.testSessionToken}));
  });
  const response=await handler(new Request('https://api.test',{method:'POST',body:JSON.stringify({business:'merchant-a',action:'user.member.bootstrap',clientType:'member',testSessionToken:'synthetic-test-session-input'})}));
  assert(response.status===200,'the endpoint must receive its existing authentication input');assert((await response.json()).authenticationInput==='synthetic-test-session-input');
 });
});

Deno.test('Explicit owner permissions fence writes without changing public modules or another owner',async()=>{
 const oldEnv=Deno.env.get,previous=globalThis.fetch,calls:any[]=[];
 let grant:any={version:1,featureGrants:{membership:true},actionGrants:['membership.member-status','membership.records-scoped']};
 let raced=false;
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const data=typeof init?.body==='string'?JSON.parse(init.body):{};
  if(url.pathname.endsWith('/platform_default_admin_login_get'))
   return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(url.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')
   return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  if(url.pathname.endsWith('/platform_business_context_v2'))return Response.json(
   data.p_slug==='merchant-b'?b:{...a,owner_admin_permissions:grant});
  if(url.pathname==='/oauth2/v2.1/verify')return Response.json(verified(init));
  if(url.pathname.endsWith('/platform_recheck_owner_admin_revision')){
   calls.push({kind:'auth',data});
   return Response.json(!raced);
  }
  if(url.pathname.endsWith('/members')){
   calls.push({kind:'members',headers:new Headers(init?.headers)});
   return Response.json([]);
  }
  if(url.pathname.includes('/storage/v1/object/')){
   calls.push({kind:'storage'});
   return Response.json([]);
  }
  throw Error('unexpected fixture path '+url.pathname);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async req=>{
   const body=await req.json();
   const db=createClient('https://runtime-fixture.supabase.co','fixture');
   await db.from('members').select('member_code');
   if(body.exerciseStorage)try{await db.storage.from('booking-receipts').remove(['fixture/receipt.png']);}
    catch(e){return Response.json({error:{code:(e as any).code}},{status:403});}
   return Response.json({ok:true,data:{}});
  });
  const request=(action:string,slug='merchant-a',sub=ownerA,extra={})=>new Request('https://api.test',{
   method:'POST',body:JSON.stringify({business:slug,action,idToken:token(sub),...extra})
  });
  assert((await handler(request('admin.member.update'))).ok);
  assert(calls[0]?.headers.get('x-platform-admin-grant-version')==='1','owner write did not carry the verified grant revision');
  assert(calls[0]?.headers.get('content-profile')===a.runtime_schema||calls[0]?.headers.get('accept-profile')===a.runtime_schema);
  for(const denied of ['admin.member.remove','admin.member-records.list','admin.pointcards.save']){
   const response=await handler(request(denied));
   assert(response.status===403,denied+' did not fail closed');
  }
  assert(calls.filter(x=>x.kind==='members').length===1);
  assert((await handler(request('admin.member.remove','merchant-b',ownerB))).ok);
  assert(calls.at(-1)?.headers.get('x-platform-admin-grant-version')===null);
  raced=true;
  const refused=await handler(request('admin.member.update','merchant-a',ownerA,{exerciseStorage:true}));
  assert(refused.status===403);
  assert(calls.at(-1)?.kind==='auth'&&calls.at(-1)?.data.p_grant_version===1);
  assert(!calls.some(x=>x.kind==='storage'));
  grant={version:2,featureGrants:null,actionGrants:null};
  assert((await handler(request('admin.member.remove'))).ok);
  assert(calls.at(-1)?.headers.get('x-platform-admin-grant-version')==='2');
 }finally{Deno.env.get=oldEnv;globalThis.fetch=previous;}
});

Deno.test('AC-IDLE-FLP-MEMBER-SERVER: verified module channel precedes tenant canonical idle group, missing and expired markers fail closed',async()=>{
 await liffIdentityFixture(async({definition,context,issue,call,idleCalls,identityCalls,setIdleAllowed,setIdentityChanged}:any)=>{
  context.portal_idle_policy={member:3,admin:null};
  const key='a'.repeat(64),member=definition[0],booking=definition[4];
  const marker=(operation:string)=>({portalIdle:{key,operation}});
  const missing=await call('user.member.session.status',issue(member[4]),member[3]);assert(missing.status===401&&missing.body.error.code==='PORTAL_IDLE_REQUIRED');
  const begin=await call('user.member.session.claim',issue(member[4]),member[3],'api',marker('begin'));assert(begin.status===200);
  const other=await call('user.booking.session.status',issue(booking[4]),booking[3],'api',marker('check'));assert(other.status===200);
  assert(idleCalls.length===2&&idleCalls.every((b:any)=>b.p_channel===member[4]&&b.p_tenant_id===context.id&&b.p_role==='member'));
  const wrong=await call('user.booking.session.status',issue(member[4]),booking[3],'api',marker('touch'));assert(wrong.status===401&&wrong.body.error.code==='AUTH_INVALID');assert(idleCalls.length===2);
  const forged=await call('user.booking.bootstrap',issue(booking[4]),booking[3],'api',marker('touch'));assert(forged.status===400&&forged.body.error.code==='PORTAL_IDLE_INVALID');assert(idleCalls.length===2);
  setIdleAllowed(false);const expired=await call('user.booking.session.status',issue(booking[4]),booking[3],'api',marker('check'));assert(expired.status===401&&expired.body.error.code==='PORTAL_IDLE_EXPIRED');
  assert(identityCalls.length===0,'ordinary check never negotiates new identity');
  setIdentityChanged(true);
  const changed=await call('user.booking.session.claim',issue(booking[4]),booking[3],'api',marker('begin'));assert(changed.status===409&&changed.body.error.code==='IDLE_IDENTITY_CHANGED');
  assert(identityCalls.length===1&&identityCalls[0].p_actor===ownerA&&identityCalls[0].p_channel===member[4]&&identityCalls[0].p_tenant_id===context.id);
  const forgedIdentity=await call('user.booking.session.claim',issue(member[4]),booking[3],'api',marker('begin'));assert(forgedIdentity.status===401&&identityCalls.length===1);
  setIdentityChanged(false);const terminal=await call('user.booking.session.claim',issue(booking[4]),booking[3],'api',marker('begin'));assert(terminal.status===401&&terminal.body.error.code==='PORTAL_IDLE_EXPIRED');
 });
});

Deno.test('AC-IDLE-FLP-ADMIN-IDENTITY: approved role activity avoids unavailable Messaging without opening member/cross-tenant bypass',async()=>{
 const oldEnv=Deno.env.get,previous=globalThis.fetch;let qualification='approved',idleActive=true,idleIdentityChanged=false,secretReads=0,idleCalls=0,identityCalls=0;
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url),body=typeof init?.body==='string'?JSON.parse(init.body.startsWith('{')?init.body:'{}'):{};
  if(url.pathname.endsWith('/platform_default_admin_login_get'))return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(url.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  if(url.pathname.endsWith('/platform_business_context_v2'))return Response.json({...((body.p_slug==='merchant-b')?b:a),owner_qualification_status:qualification,credentials_configured:true,portal_idle_policy:{member:null,admin:3}});
  if(url.pathname==='/oauth2/v2.1/verify')return Response.json(verified(init));
  if(url.pathname.endsWith('/platform_operator_authorization'))return Response.json(null);
  if(url.pathname.endsWith('/platform_portal_idle_session')){idleCalls++;assert(body.p_role==='admin'&&body.p_tenant_id===a.id&&body.p_actor===ownerA);return Response.json(idleActive);}
  if(url.pathname.endsWith('/platform_portal_idle_identity_changed')){identityCalls++;assert(body.p_role==='admin'&&body.p_tenant_id===a.id&&body.p_actor===ownerA);return Response.json(idleIdentityChanged);}
  if(url.pathname.endsWith('/platform_business_credentials')){secretReads++;return Response.json({message:'Messaging unavailable'},{status:503});}
  throw Error('unexpected '+url.pathname);
 }) as typeof fetch;
 try{
  const handler=businessHandler('api',async request=>{const body=await request.json();assert(!Object.hasOwn(body,'portalIdle'));return Response.json({ok:true,data:{state:'active'}});});
  const call=(action='admin.session.status',business='merchant-a',idToken:string|undefined=token(ownerA),operation='check')=>handler(new Request('https://fixture.test',{method:'POST',body:JSON.stringify({action,business,idToken,portalIdle:{key:'b'.repeat(64),operation}})}));
  assert((await call()).status===200);assert(secretReads===0&&idleCalls===1);
  assert((await call('admin.session.status','merchant-b')).status===403);assert(idleCalls===1);
  const missing=await handler(new Request('https://fixture.test',{method:'POST',body:JSON.stringify({action:'admin.session.status',business:'merchant-a',portalIdle:{key:'b'.repeat(64),operation:'check'}})}));assert(missing.status===401);assert(idleCalls===1);
  qualification='suspended';assert((await call()).status===403);assert(idleCalls===1);qualification='approved';
  idleActive=false;assert((await call()).status===401);assert(identityCalls===0);idleIdentityChanged=true;
  const changed=await call('admin.session.claim','merchant-a',token(ownerA),'begin');assert(changed.status===409&&identityCalls===1);assert((await changed.json()).error.code==='IDLE_IDENTITY_CHANGED');
  qualification='suspended';assert((await call('admin.session.claim','merchant-a',token(ownerA),'begin')).status===403);assert(identityCalls===1);qualification='approved';
  idleActive=true;assert((await call('admin.session.claim','merchant-a',token(ownerA),'begin')).status===200);assert(secretReads===0);
  const mutation=await call('admin.booking.settings.save');assert(mutation.status===503);assert(secretReads===1,'other authorized operations retain their original Messaging credential path');
 }finally{Deno.env.get=oldEnv;globalThis.fetch=previous;}
});

Deno.test('AC-IDLE-FLP-ADMIN-SCOPED: explicit owner/operator status is authorized before renewal; denied roles/actions do not touch idle RPC',async()=>{
 const oldEnv=Deno.env.get,previous=globalThis.fetch;const operator='U'+'c'.repeat(32),outsider='U'+'d'.repeat(32);
 let status='active',expiresAt:null|string=null,qualification='approved',operatorActive=true,invoked=0;const idleCalls:any[]=[];
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url),body=typeof init?.body==='string'?JSON.parse(init.body.startsWith('{')?init.body:'{}'):{};
  if(url.pathname.endsWith('/platform_default_admin_login_get'))return Response.json({adminLiffId:'2010791619-TestAdmin',version:1});
  if(url.href==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/config/config.json')return Response.json({supabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',supabaseFunctionUrl:'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api',adminLiffId:'2010791619-TestAdmin',platformLiffId:'2012065297-TestRoot'});
  if(url.pathname.endsWith('/platform_business_context_v2'))return Response.json({...(body.p_slug==='merchant-b'?b:a),status,expires_at:expiresAt,owner_qualification_status:qualification,portal_idle_policy:{member:null,admin:3},owner_admin_permissions:{version:2,featureGrants:{membership:true},actionGrants:[]}});
  if(url.pathname==='/oauth2/v2.1/verify')return Response.json(verified(init));
  if(url.pathname.endsWith('/platform_operator_authorization'))return Response.json(operatorActive&&body.p_tenant_id===a.id&&body.p_actor===operator?{membership:true,_grantVersion:3,_actionGrants:[]}:null);
  if(url.pathname.endsWith('/platform_portal_idle_session')){idleCalls.push(body);return Response.json(true);}
  throw Error('unexpected '+url.pathname);
 }) as typeof fetch;
 try{
  const invoke=async(request:Request)=>{invoked++;const body=await request.json();assert(!Object.hasOwn(body,'portalIdle'));return Response.json({ok:true,data:{state:'active'}});};
  const handler=businessHandler('api',invoke),wrongEndpoint=businessHandler('booking-admin-api',invoke);
  const call=(actor=ownerA,action='admin.session.status',operation='touch',business='merchant-a',route=handler)=>route(new Request('https://fixture.test',{method:'POST',body:JSON.stringify({action,business,idToken:token(actor),portalIdle:{key:'a'.repeat(64),operation}})}));
  for(const actor of [ownerA,operator]){
   for(const [action,operation] of [['admin.session.claim','begin'],['admin.session.status','touch'],['admin.session.logout','end']]){
    const result=await call(actor,action,operation);assert(result.status===200,actor+' '+action+' denied');
    assert(idleCalls.at(-1)?.p_actor===actor&&idleCalls.at(-1)?.p_tenant_id===a.id&&idleCalls.at(-1)?.p_role==='admin'&&idleCalls.at(-1)?.p_operation===operation);
   }
  }
  const count=idleCalls.length,success=invoked;
  for(const actor of [ownerA,operator]){
   assert((await call(actor,'admin.member.remove','check')).status===403);
   assert((await call(actor,'admin.session.status','touch','merchant-a',wrongEndpoint)).status===400);
   assert((await call(actor,'admin.session.status','touch','merchant-b')).status===403);
  }
  assert((await call(outsider)).status===403);
  operatorActive=false;assert((await call(operator)).status===403);
  operatorActive=true;qualification='suspended';assert((await call()).status===403);qualification='approved';
  status='suspended';assert((await call()).status===403);status='active';
  expiresAt='2000-01-01T00:00:00Z';assert((await call()).status===403);expiresAt=null;
  assert(idleCalls.length===count&&invoked===success,'denied request checked, created or renewed an idle marker');
 }finally{Deno.env.get=oldEnv;globalThis.fetch=previous;}
});

Deno.test('AC444-008 admission notice RPCs take tenant only from the current worker scope, not caller arguments',async()=>{
 const previousEnv=Deno.env.get,previousFetch=globalThis.fetch,calls:{name:string;body:Record<string,unknown>}[]=[];
 const err=(message:string)=>{throw Error(message);};
 Deno.env.get=(key:string)=>({SUPABASE_URL:'https://runtime-fixture.supabase.co',SUPABASE_PUBLIC_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture'} as Record<string,string>)[key];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  const body=typeof init?.body==='string'?JSON.parse(init.body):{};
  const reply=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  if(url.pathname.endsWith('/platform_default_admin_login_get'))return reply({adminLiffId:'2010791619-TestAdmin',version:1});
  if(url.pathname.endsWith('/platform_business_context_v2'))return reply(body.p_slug===b.slug?b:a);
  if(url.pathname.includes('/rpc/platform_')&&url.pathname.includes('member_join_admin_notice')){
    calls.push({name:url.pathname.split('/').at(-1)!,body});
    return reply(null);
  }
  return err('unexpected path '+url.pathname);
 }) as typeof fetch;
 try{
  const handler=businessHandler('scheduled-grant-messages',async()=>{
   const db=createClient('https://runtime-fixture.supabase.co','fixture',{auth:{autoRefreshToken:false,persistSession:false}});
   const otherTenant='99999999-9999-4999-8999-999999999999',id='30000000-0000-4000-8000-000000000003';
   await db.rpc('platform_queue_member_join_admin_notices',{p_tenant_id:otherTenant,p_limit:20});
   await db.rpc('platform_claim_member_join_admin_notices',{p_tenant_id:otherTenant,p_limit:10});
   await db.rpc('platform_read_member_join_admin_notice',{p_tenant_id:otherTenant,p_id:id,p_attempt:1});
   await db.rpc('platform_finish_member_join_admin_notice',{p_tenant_id:otherTenant,p_id:id,p_attempt:1,p_result:'cancelled'});
   return Response.json({ok:true});
  });
  const request=(business:string)=>new Request('https://backend.test',{method:'POST',body:JSON.stringify({business})});
  const responses=await Promise.all([handler(request(a.slug)),handler(request(b.slug))]);
  assert(responses.every(r=>r.status===200));assert(calls.length===8);
  for(const tenant of [a.id,b.id])assert(calls.filter(c=>c.body.p_tenant_id===tenant).length===4);
  assert(calls.every(c=>Object.hasOwn(c.body,'p_tenant_id')&&!Object.hasOwn(c.body,'recipient')&&!Object.hasOwn(c.body,'message')));
 }finally{Deno.env.get=previousEnv;globalThis.fetch=previousFetch;}
});

Deno.test('AC449-WORKER private reward RPCs bind the verified tenant and project only control arguments', async () => {
  const { scope } = await import('./business-scope.ts');
  const previousEnv = Deno.env.get, previousFetch = globalThis.fetch;
  const fixtureUrl = 'https://runtime-fixture.supabase.co';
  const calls: { name: string; body: Record<string, unknown>; profile: string | null }[] = [];
  Deno.env.get = (name: string) => ({ SUPABASE_URL: fixtureUrl, SUPABASE_SERVICE_ROLE_KEY: 'fixture' } as Record<string, string>)[name];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert(url.origin === fixtureUrl && url.pathname.startsWith('/rest/v1/rpc/platform_'));
    const name = url.pathname.split('/').at(-1)!;
    const body = JSON.parse(String(init?.body));
    calls.push({ name, body, profile: new Headers(init?.headers).get('Content-Profile') });
    if (name.includes('finish')) {
      const remaining = body.p_tenant_id === a.id ? 60_000 : 120_000;
      if (body.p_result !== 'retry' || body.p_attempt !== 2) return Response.json(null);
      return Response.json(remaining <= 72_000 ? 'uncertain' : 'retry');
    }
    return Response.json(name.includes('claim') ? [] : null);
  }) as typeof fetch;
  try {
    const claim = 'platform_claim_membership_reward_notices';
    const read = 'platform_read_membership_reward_notice';
    const finish = 'platform_finish_membership_reward_notice';
    const receipt = '30000000-0000-4000-8000-000000000003';
    await Promise.all([a, b].map(tenant => scope.run(tenant, async () => {
      const db = createClient(fixtureUrl, 'fixture');
      const other = tenant === a ? b : a;
      const input = { p_tenant_id: other.id, p_receipt: receipt, p_attempt: 2, p_result: 'retry',
        p_limit: 4, channelId: '2010123456', lineUserId: ownerA, message: 'ignored' };
      const claimed = await db.rpc(claim, input);
      assert(!claimed.error && Array.isArray(claimed.data));
      const proof = await withBusinessModule('membership', async () => await db.rpc(read, input));
      assert(!proof.error && proof.data === null);
      const recorded = await db.rpc(finish, input);
      assert(!recorded.error && recorded.data === (tenant === a ? 'uncertain' : 'retry'));
      let blocked = false;
      try {
        await scope.run(other, async () => await db.rpc(read, input));
      } catch (error) {
        blocked = error instanceof Error && error.message === 'CROSS_BUSINESS_SCHEMA';
      }
      assert(blocked, 'a retained client must not follow another tenant');
    })));
    assert(calls.length === 6, 'only the three scoped RPCs per merchant are permitted');
    for (const tenant of [a, b]) {
      const submitted = calls.filter(call => call.body.p_tenant_id === tenant.id);
      const expected = [
        [claim, { p_tenant_id: tenant.id, p_limit: 4 }],
        [read, { p_tenant_id: tenant.id, p_receipt: receipt, p_attempt: 2 }],
        [finish, { p_tenant_id: tenant.id, p_receipt: receipt, p_attempt: 2, p_result: 'retry' }],
      ];
      assert(submitted.every(call => call.profile === 'public'), 'must use the control schema');
      assert(JSON.stringify(submitted.map(({ name, body }) => [name, body])) === JSON.stringify(expected),
        'do not forward tenant overrides, recipient, message or unrelated arguments');
    }
  } finally {
    Deno.env.get = previousEnv;
    globalThis.fetch = previousFetch;
  }
});

Deno.test('AC449-WORKER private batches use the live membership route and never borrow another purpose credential', async () => {
  const { dispatchMembershipRewardNotices } = await import('./membership-reward-worker.ts');
  const { businessContext, scope } = await import('./business-scope.ts');
  const oldEnv = Deno.env.get, oldFetch = globalThis.fetch;
  const url = 'https://runtime-fixture.supabase.co';
  const now = Date.UTC(2030, 0, 1), iso = (offset: number) => new Date(now + offset).toISOString();
  const channelId = '2010123456', memberId = '30000000-0000-4000-8000-000000000003';
  const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(11)));
  const memberToken = 'synthetic-member-channel-token';
  const member = await sealCredentials(a.id + ':membership:notify:member', { channelAccessToken: memberToken }, key);
  const admin = await sealCredentials(a.id + ':membership:notify:admin', { channelAccessToken: 'synthetic-other-channel-token' }, key);
  const source = {
    ...a, credentials: { channelAccessToken: 'synthetic-unscoped-channel-token' },
    module_line: { membership: { credentialsConfigured: false, line: {},
      notifications: { member: { mode: 'custom', channelId, verifiedAt: iso(-10_000) } } } },
  };
  let wrongPurpose = false, retryWindow = 23 * 60 * 60 * 1000;
  const operations: string[] = [], results: string[] = [], requests: Headers[] = [];
  Deno.env.get = (name: string) => ({
    SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'fixture', PLATFORM_CREDENTIAL_ENCRYPTION_KEY: key,
  } as Record<string, string>)[name];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const endpoint = new URL(input instanceof Request ? input.url : input);
    assert(endpoint.origin === url && endpoint.pathname.startsWith('/rest/v1/rpc/platform_'));
    const rpc = endpoint.pathname.split('/').at(-1)!;
    operations.push(rpc);
    const body = JSON.parse(String(init?.body));
    assert(body.p_tenant_id === a.id);
    const receipt = retryWindow === 60_000 ? '70000000-0000-4000-8000-000000000007'
      : wrongPurpose ? '40000000-0000-4000-8000-000000000004' : '50000000-0000-4000-8000-000000000005';
    const requestId = 'MEMBERSHIP-REWARD-' + receipt;
    if (rpc === 'platform_claim_membership_reward_notices') {
      assert(body.p_limit === 4);
      return Response.json([{ tenantId: a.id, receipt, memberId, channelId, lineUserId: ownerB, attempt: 1 }]);
    }
    if (rpc === 'platform_notification_credentials') {
      assert(body.p_feature === 'membership');
      return Response.json({ member: { mode: 'custom', envelope: wrongPurpose ? admin : member } });
    }
    assert(body.p_receipt === receipt && body.p_attempt === 1);
    if (rpc === 'platform_read_membership_reward_notice') return Response.json({
      member: { id: memberId, tenant_id: a.id, line_user_id: ownerB, status: 'active', membership_status: 'active', is_test_account: false },
      job: { id: receipt, receipt, member_id: memberId, line_user_id: ownerB, tenant_id: a.id, request_id: requestId,
        schedule_id: requestId, created_by: 'membership-reward-automation', status: 'sending', attempt_count: 1 },
      grant: { tenant_id: a.id, member_id: memberId, request_id: requestId, source: 'membership_join',
        points: 2, service_minutes: null, card_title: '合成卡' },
      channelId, leaseUntil: iso(90_000), retryUntil: iso(retryWindow),
    });
    if (rpc === 'platform_finish_membership_reward_notice') {
      results.push(body.p_result);
      const stored = body.p_result === 'retry' && retryWindow <= 72_000 ? 'uncertain' : body.p_result;
      return Response.json(stored);
    }
    throw Error('unexpected RPC');
  }) as typeof fetch;
  try {
    const run = () => scope.run(source, () => dispatchMembershipRewardNotices(createClient(url, 'fixture'), {
      context: businessContext, withBusinessModule, now: () => now,
      fetchImpl: async (_url, init) => {
        requests.push(new Headers(init.headers));
        return new Response(null, { headers: { 'x-line-request-id': '60000000-0000-4000-8000-000000000006' } });
      },
    }));
    assert((await run()).sent === 1);
    wrongPurpose = true;
    assert((await run()).retry === 1);
    retryWindow = 60_000;
    const short = await run();
    assert(short.uncertain === 1 && short.retry === 0 && short.finishErrors === 0);
    assert(requests.length === 1 && requests[0].get('authorization') === 'Bearer ' + memberToken);
    assert(results.join(',') === 'sent,retry,retry');
    const batch = ['platform_claim_membership_reward_notices', 'platform_notification_credentials',
      'platform_read_membership_reward_notice', 'platform_finish_membership_reward_notice'];
    assert(operations.join(',') === [...batch, ...batch, ...batch].join(','));
    assert(!businessContext(), 'a private module scope must not outlive its batch');
  } finally {
    Deno.env.get = oldEnv;
    globalThis.fetch = oldFetch;
  }
});

Deno.test('AC513-RETRY-BIND: a retry cannot follow an admin to a replacement OA recipient',async()=>{
 const oldEnv=Deno.env.get,oldFetch=globalThis.fetch;
 const first='2026-12-30T10:00:00.000000Z',channelId='2010123456';
 let verifiedAt='2026-12-30T09:59:59.123456Z',bound=true,channel=channelId,checks=0;
 const notices={admin:{mode:'custom',channelId}};
 const tenant={...a,module_line:{booking:{notifications:notices}}};
 Deno.env.get=(k:string)=>k==='SUPABASE_URL'?'https://runtime-fixture.supabase.co':k==='SUPABASE_SERVICE_ROLE_KEY'?'fixture':undefined;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  assert(url.hostname==='runtime-fixture.supabase.co');
  const params=JSON.parse(String(init?.body||'{}'));
  assert(params.p_tenant_id===a.id&&params.p_actor===ownerA,'original actor and tenant only');
  if(url.pathname.endsWith('/platform_notification_delivery_recipient')){
   assert(params.p_messaging_channel_id===channelId,'custom route only');
   return Response.json({recipientId:ownerB,bookingCopyAllowed:false});
  }
  assert(url.pathname.endsWith('/platform_notification_recipient_status')&&params.p_issued_at===first,'original lease time only');
  checks++;
  return Response.json({verifiedAt,bound,messagingChannelId:channel});
 }) as typeof fetch;
 try{
  await scope.run(tenant,async()=>{
   const db=createClient('https://runtime-fixture.supabase.co','fixture');
   const resolve=async(extra:Record<string,string>)=>db.rpc('platform_notification_delivery_recipient',
    {p_actor:ownerA,p_tenant_id:b.id,p_messaging_channel_id:'2099999999',...extra});
   assert((await resolve({})).data?.recipientId===ownerB&&Number(checks)===0,'no extra lookup for normal delivery');
   const retry=()=>resolve({p_first_attempt_at:first});
   assert((await retry()).data?.recipientId===ownerB&&Number(checks)===1,'check original binding before retry');
   verifiedAt='2026-12-30T10:00:00.000001Z';
   assert(!(await retry()).data,'same millisecond rebind must not receive prior message');
   verifiedAt='2026-12-30T10:00:01Z';
   assert(!(await retry()).data,'later rebind denied');
   verifiedAt='2026-12-30T09:59:00Z';bound=false;
   assert(!(await retry()).data,'revoked binding denied');
   bound=true;channel='2099999999';
   assert(!(await retry()).data,'wrong OA denied');
   channel=channelId;
   assert(!(await resolve({p_first_attempt_at:''})).data,'missing original time denied');
  });
 }finally{Deno.env.get=oldEnv;globalThis.fetch=oldFetch;}
});
