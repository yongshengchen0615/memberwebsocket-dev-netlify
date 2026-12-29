const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {pathToFileURL}=require('node:url');
const shared=name=>import(pathToFileURL(path.join(__dirname,'../../supabase/functions/_shared',name)));
const root='U'+'1'.repeat(32),manager='U'+'2'.repeat(32),key=Buffer.alloc(32,7).toString('base64');
const tenantId='10000000-0000-4000-8000-000000000001';
const migrationFiles=['20261017131559_product_platform_control_plane.sql','20261017140939_platform_line_identity.sql','20261017164510_platform_admin_applications.sql','20261018012500_platform_feature_grants_only.sql','20261018181500_platform_manual_super_admin_grant.sql','20261023224500_platform_access_registration_and_review.sql','20261023235000_platform_super_admins_supabase_managed.sql','20261203234500_platform_default_admin_login.sql','20261204200500_merchant_technician_feature_contract.sql'];
function initialSQL(loginSeed) {
 return migrationFiles.map(name=>loginSeed && name.endsWith('_platform_default_admin_login.sql')
   ? loginSeed : fs.readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8')).join('\n');
}
const migration=initialSQL();
async function fixture(adminCount=1,manualGrant=true,rateLimit=()=>({data:true,error:null}),loginEnvironment) {
 const loginSeed=loginEnvironment===undefined ? null : await require('./fixtures/login-seed.cjs')(loginEnvironment);
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema maintenance;
 create table public.admins(id uuid primary key default gen_random_uuid(),line_user_id text unique,display_name text,role text,status text);
 grant select on public.admins to service_role;
 create table public.legacy_member_data(id uuid primary key default gen_random_uuid());
 insert into public.admins(line_user_id,role,status)values('${root}','admin','active');`);
 if(adminCount===2)await db.query("insert into admins(line_user_id,role,status)values($1,'admin','active')",[manager]);
 await db.exec(loginSeed ? initialSQL(loginSeed) : migration);
  if(adminCount===1&&manualGrant)await db.exec('update platform_private.super_admins set enabled=true where singleton');
 if(adminCount===1)await db.query("insert into admins(line_user_id,role,status)values($1,'admin','active')",[manager]);
 const rpc=async(name,p)=>{
  if(name==='consume_api_rate_limit')return rateLimit(p); // Existing shared limiter has its own baseline tests.
  // This intentionally historical October PGlite fixture has no root-assigned
  // LINE channels. Model only the absence of that additive setting here;
  // business-platform-fixture runs the actual newer SQL in a physical DB.
  if(name==='platform_my_admin_line_assignment')return{data:null,error:null};
  if(name==='platform_root_admin_line_assignments'||name==='platform_root_notification_recipient_logins')return{data:[],error:null};
  const args={platform_default_admin_login_get:[],
    platform_root_default_admin_login_save:['p_actor','p_expected_version','p_request_id','p_payload_hash','p_admin_liff_id'],
    platform_is_super_admin:['p_actor'],platform_is_root_super_admin:['p_actor'],
    platform_root_portal_idle_policy:['p_actor','p_tenant_id','p_expected_version','p_policy','p_request_id'],
    platform_my_admin_qualification:['p_actor'],
    platform_submit_admin_qualification:['p_actor','p_name','p_request_id'],
    platform_list_admin_qualifications:['p_actor'],
    platform_review_admin_qualification:['p_actor','p_qualification_id','p_expected_version','p_decision','p_reason','p_request_id'],
    platform_record_access_request:['p_actor','p_display_name'],
    platform_list_access_requests:['p_actor'],
    platform_review_access_request:['p_actor','p_target','p_allow'],platform_list_tenants:['p_actor'],platform_save_tenant:['p_actor','p_request_id','p_payload_hash','p_tenant_id','p_expected_version','p_tenant','p_secrets'],platform_suspend_tenant:['p_actor','p_tenant_id','p_expected_version','p_request_id'],platform_my_application:['p_actor'],platform_submit_application:['p_actor','p_name','p_slug'],platform_list_applications:['p_actor'],platform_approve_application:['p_actor','p_application_id','p_features','p_request_id'],platform_save_my_line:['p_actor','p_expected_version','p_request_id','p_payload_hash','p_line','p_secrets'],platform_update_tenant_features:['p_actor','p_tenant_id','p_expected_version','p_features','p_request_id','p_payload_hash']}[name];
  assert.ok(args,'Unmodeled RPC '+name);
  try {const sql=`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`;
   const rows=await db.transaction(async tx=>{await tx.exec('set local role service_role');return (await tx.query(sql,args.map(k=>p[k]??null))).rows;});
   return {data:['platform_list_tenants','platform_list_applications','platform_list_access_requests','platform_list_admin_qualifications'].includes(name)?rows.map(r=>r.result):rows[0]?.result,error:null};
  }catch(error){return {data:null,error};}
 };
 const {createPlatformHandler}=await shared('platform-handler.mjs');
 const {verifyPlatformIdToken,verifyMerchantAdminIdToken,PLATFORM_CHANNEL_ID}=await shared('platform-auth.mjs');
 const allowedOrigins=new Set(['https://allowed.test']);
 const providerCalls=[];
 // Only the LINE HTTP provider is synthetic. The production verifier, handler,
 // encrypted writes, authorization RPCs and SQL are exercised together.
 const identity=loginSeed ? await require('./fixtures/login-seed.cjs').deployment(loginEnvironment,{
  rpc,root,manager,onVerify:(url,body)=>providerCalls.push({url,channel:body.get('client_id')})
 }) : {publicSupabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',
 verifyApplicantIdentity:idToken=>verifyMerchantAdminIdToken({idToken,fetchImpl:async(url,options)=>{
   providerCalls.push({url,channel:options.body.get('client_id')});
   const token=options.body.get('id_token');
   const sub=token==='root'||token==='legacy-root'?root:token==='manager'?manager:'';
   return new Response(JSON.stringify({sub,name:token==='manager'?'商家管理員':'總管理員',aud:'2010791619',iss:'https://access.line.me',iat:Math.floor(Date.now()/1000)-10,exp:Math.floor(Date.now()/1000)+300}),{status:sub?200:400});
 }}),verifyIdentity:idToken=>verifyPlatformIdToken({idToken,fetchImpl:async(url,options)=>{
   providerCalls.push({url,channel:options.body.get('client_id')});
   assert.equal(options.body.get('client_id'),PLATFORM_CHANNEL_ID);
   const token=options.body.get('id_token');
   const sub=token==='root'||token==='legacy-root'?root:token==='manager'?manager:token==='new-provider-root'?'U'+'3'.repeat(32):'';
   return new Response(JSON.stringify({sub,name:token==='manager'?'商家管理員':'總管理員',aud:token==='legacy-root'?'2010791619':PLATFORM_CHANNEL_ID,iss:'https://access.line.me',iat:Math.floor(Date.now()/1000)-10,exp:Math.floor(Date.now()/1000)+300}),{status:sub?200:400});
 }})};
 const handler=createPlatformHandler({db:{rpc},encryptionKey:()=>key,allowedOrigins,...identity});
 const call=async(body,token='root')=>{const res=await handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...body,idToken:token})}));return {status:res.status,body:await res.json()};};
 const {FEATURES}=await shared('platform-policy.mjs');
 const tenant={name:'商家 A',slug:'merchant-a',ownerLineUserId:manager,features:Object.fromEntries(Object.keys(FEATURES).filter(k=>k!=='frontdesk').map(k=>[k,true])),line:{adminChannelId:'2010791619',memberChannelId:'2010787602',messagingChannelId:'2010123456',adminLiffId:'2010791619-admin',memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',eventLiffId:'2010787602-event',calendarLiffId:'2010787602-calendar',bookingLiffId:'2010787602-booking'},credentials:{channelAccessToken:'synthetic-access-token-123456789',channelSecret:'a'.repeat(32)}};
 const save={action:'platform.tenant.save',tenantId,expectedVersion:0,requestId:crypto.randomUUID(),tenant};
 return {db,rpc,call,save,tenant,handler,allowedOrigins,providerCalls};
}


module.exports={fixture,shared,root,manager,key,tenantId,migration};
