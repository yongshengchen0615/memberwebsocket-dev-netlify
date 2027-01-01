const path=require('node:path'),fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {setup:database,root,owner,other,features}=require('./merchant-applications.cjs');
const shared=name=>import(pathToFileURL(path.resolve(__dirname,'../../../supabase/functions/_shared',name)));
async function setup({origins=[],context=true,rate=()=>({data:true,error:null}),physical}={}){
 const h=await database({database:physical});
 try{
  if(context){
   const dir=path.resolve(__dirname,'../../../supabase/migrations');
   const names=fs.readdirSync(dir).filter(n=>n.endsWith('_merchant_explicit_context.sql'));
   if(names.length!==1)throw Error('ONE_MERCHANT_CONTEXT_MIGRATION_REQUIRED');
   await h.db.exec(fs.readFileSync(path.join(dir,names[0]),'utf8'));
   const capability=fs.readdirSync(dir).filter(n=>n.endsWith('_line_capabilities.sql'));
   if(capability.length!==1)throw Error('ONE_LINE_CAPABILITY_MIGRATION_REQUIRED');
   await h.db.exec(fs.readFileSync(path.join(dir,capability[0]),'utf8'));
   // This fixture now exercises central shared Login writes and must install
   // the same three SQL revisions as the real platform and integration harness.
   for(const file of [
    '20261201233000_merchant_shared_login_edit.sql',
    '20261202013000_atomic_shared_login_admin_notification.sql',
    '20261202044500_scoped_atomic_shared_login_admin_notification.sql',
    '20261202220000_merchant_admin_recipient_binding.sql',
    '20261202233000_notification_recipient_proof_progress.sql',
    '20261202234001_platform_root_admin_line_assignment.sql',
    '20261202234002_platform_root_login_channel_ownership.sql',
    '20261202234003_platform_root_admin_assignment_service_grants.sql',
    '20261202235251_merchant_owned_admin_line_settings.sql',
    '20261203130000_root_owned_admin_liff_recipient_login.sql',
    '20261203132000_merchant_self_notification_test.sql',
    '20261203133000_preserve_root_admin_identity_in_module_writes.sql'
   ])await h.db.exec(fs.readFileSync(path.join(dir,file),'utf8'));
   // Real isolated PostgreSQL bootstrap for the shared unscoped admin LIFF.
   await h.db.exec(fs.readFileSync(path.join(dir,'20261203234500_platform_default_admin_login.sql'),'utf8'));
   await require('./merchant-setting-permissions.cjs')(h.db);
   await h.db.exec(fs.readFileSync(path.join(dir,'20261212001953_merchant_name_rename.sql'),'utf8'));
   await h.db.exec(fs.readFileSync(path.join(dir,'20261204200500_merchant_technician_feature_contract.sql'),'utf8'));
  }
  const {createPlatformHandler}=await shared('platform-handler.mjs');
  const {verifyMerchantAdminIdToken,verifyPlatformIdToken}=await shared('platform-auth.mjs');
  const key=Buffer.alloc(32,7).toString('base64');
  h.allowedOrigins=new Set(['https://allowed.test',...origins]);h.providerCalls=[];h.rpcCalls=[];
  h.issuedAtMs=()=>Math.floor(Date.now()/1000)*1000;
  const transport=async(input,options={})=>{
   const url=String(input);h.providerCalls.push({url,body:options.body});
   if(url.endsWith('/oauth2/v2.1/verify')){
    const token=options.body.get('id_token'),channel=options.body.get('client_id');
    const sub=token==='manager'?owner:token==='other'?other:token==='root'?root:'';
    const iat=h.issuedAtMs(token)/1000;
    return new Response(JSON.stringify({sub,name:token==='manager'?'商家管理員':'總管理員',aud:channel,iss:'https://access.line.me',iat,exp:Date.now()/1000+300}),{status:sub?200:400});
   }
   if(url.endsWith('/v2/bot/info'))return new Response(JSON.stringify({userId:'U'+'e'.repeat(32),basicId:'@synthetic'}));
   if(url.endsWith('/oauth2/v2.1/verify'))throw Error('UNEXPECTED_VERIFY');
   if(url.includes('/oauth/verify'))return new Response(JSON.stringify({client_id:'2010123456',expires_in:3600}));
   if(url.endsWith('/v2/bot/message/push'))return new Response('{}',{headers:{'x-line-request-id':'synthetic-only'}});
   throw Error('UNEXPECTED_EXTERNAL_TRANSPORT '+url);
  };
  const rpc=async(name,p={})=>{
   // A public read-only login singleton is a no-argument PostgreSQL RPC;
   // preserve strict argument-name matching for every other RPC call.
   if(name==='consume_api_rate_limit')return rate(p);
   h.rpcCalls.push({name,p});
   if(!/^platform_[a-z0-9_]+$/.test(name))throw Error('INVALID_FIXTURE_RPC');
   const candidates=(await h.db.query(`select proargnames,proretset from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=$1`,[name])).rows;
   const candidate=candidates.find(c=>Object.keys(p).every(k=>c.proargnames?.includes(k)));
   if(!candidate)return{data:null,error:{message:'FIXTURE_RPC_NOT_FOUND'}};
   try{const rows=await h.rows(name,(candidate.proargnames||[]).map(k=>p[k]??null));return{data:candidate.proretset?rows.map(r=>r.result):rows[0]?.result,error:null};}
   catch(error){return{data:null,error};}
  };
  h.rpc=rpc;h.features=features;h.root=root;h.owner=owner;h.other=other;
  h.handler=createPlatformHandler({db:{rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,fetchImpl:transport,
   verifyApplicantIdentity:(idToken,channel)=>verifyMerchantAdminIdToken({idToken,fetchImpl:transport},channel),
   verifyIdentity:idToken=>verifyPlatformIdToken({idToken,fetchImpl:transport}),
   // Mirror the deployment-pinned Login verifier: never infer trust from editable tenant data.
   trustedAdminChannelId:async()=> '2010791619'});
  h.platformCall=async(body,token='manager')=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...body,idToken:token})}));
   return{status:response.status,body:await response.json()};
  };
  return h;
 }catch(error){await h.db.close();throw error;}
}
module.exports={setup,root,owner,other,features};

// Real authority triggers and removal RPCs on the smaller browser/API history.
// The PostgreSQL lane also replays the complete release plan.
module.exports.installQualificationTakeover=async h=>{
 const dir=path.resolve(__dirname,'../../../supabase/migrations');
 const read=file=>fs.readFileSync(path.join(dir,file),'utf8');
 for(const name of ['20261205162700_merchant_operator_action_grants.sql',
  '20261211092000_merchant_owner_operation_grants.sql','20261212104700_admin_qualification_remove.sql'])
  await h.db.exec(read(name));
 await require('./merchant-applications.cjs').installApplicationRemoval(h);
 const pricing=read('20261105044538_booking_item_price_publishing.sql');
 const begin=pricing.indexOf('create or replace function platform_private.cancel_future_booking_prices()');
 const end=pricing.indexOf('-- PostgREST authorization',begin);
 if(begin<0||end<=begin)throw Error('BOOKING_AUTHORITY_TRIGGER_MISSING');
 await h.db.exec(pricing.slice(begin,end));
 const takeover=fs.readdirSync(dir).filter(name=>name.endsWith('_admin_qualification_takeover.sql'));
 if(takeover.length!==1)throw Error('ONE_QUALIFICATION_TAKEOVER_REQUIRED');
 await h.db.exec(read(takeover[0]));
};
