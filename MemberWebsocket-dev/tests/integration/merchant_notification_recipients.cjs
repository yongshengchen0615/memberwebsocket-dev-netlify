const {test}=require('node:test'),assert=require('node:assert/strict');
const fixture=require('./business-platform-fixture.cjs'),{key}=require('./platform-fixture.cjs');
const owner='U'+'2'.repeat(32),manager='U'+'4'.repeat(32),recipient='U'+'9'.repeat(32);
const features=Object.fromEntries(['membership','points','events','calendar','booking','testing','integrations','usage'].map(k=>[k,true]));
async function setup(){
 const h=await fixture();
 // All root-owned migrations are loaded by the shared PostgreSQL test fixture.
 const t=await h.approve(owner,'recipient-shop',features);
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const urls=[],now=()=>Math.floor(Date.now()/1000);
 const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,
  verifyApplicantIdentity:async id=>{
   if(!['owner','manager'].includes(id))throw Error('SYNTHETIC_NOT_VERIFIED');
   return{lineUserId:id==='owner'?owner:manager,issuedAtMs:Date.now(),displayName:id==='owner'?'商家擁有者':'待核准管理員'};
  },verifyIdentity:()=>assert.fail('not platform root'),
  fetchImpl:async(url,opt)=>{
   urls.push(url);
   if(url==='https://api.line.me/oauth2/v2.1/verify')
    return Response.json({sub:recipient,aud:opt.body.get('client_id'),iss:'https://access.line.me',name:'通知帳號驗證者',
     iat:now()-10,exp:now()+300});
   if(url.startsWith('https://api.line.me/v2/bot/profile/'))
    return Response.json({userId:recipient,displayName:'通知帳號驗證者'});
   if(url==='https://api.line.me/v2/oauth/verify')
    return Response.json({client_id:'2010123456',expires_in:3600});
   if(url==='https://api.line.me/v2/bot/message/push')
    return new Response('',{status:200,headers:{'x-line-request-id':'test-recipient-accepted'}});
   throw Error('Unexpected LINE request: '+url);
  }});
 const call=async(actor,body)=>{
  const response=await handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},
   body:JSON.stringify({idToken:actor,business:t.slug,...body})}));
  return{status:response.status,body:await response.json()};
 };
 // The merchant may test and bind, but is not allowed to establish the
 // Messaging Channel or notification-recipient LIFF as an administrator.
 const oldNotice=await call('owner',{action:'platform.notifications.save',
  feature:'booking',purpose:'admin',mode:'custom',messagingChannelId:'2010123456',
  channelAccessToken:'synthetic-notification-token-123456789',
  expectedVersion:1,requestId:crypto.randomUUID()});
 assert.equal(oldNotice.status,403);
 assert.equal(oldNotice.body.error.code,'PLATFORM_ROOT_LINE_MANAGED');
 const oldConfig=await call('owner',{action:'platform.notification-recipient.config.save',
  expectedVersion:1,messagingChannelId:'2010123456',
  loginChannelId:'2099999999',loginLiffId:'2099999999-recipient'});
 assert.equal(oldConfig.status,403);
 // Root configures all three shared settings once. Afterward each manager
 // completes exactly the same self-service recipient proof as before.
 const notice=await h.call({action:'platform.root.admin-line.save',tenantId:t.id,
  adminChannelId:'2010791619',notificationMode:'custom',
  notificationChannelId:'2010123456',channelAccessToken:'synthetic-notification-token-123456789',
  expectedVersion:1,requestId:crypto.randomUUID()});
 assert.equal(notice.status,200,JSON.stringify(notice.body.error));
 const confirmed=await h.call({action:'platform.root.admin-line.confirm',tenantId:t.id,
  adminLiffId:'2010791619-admin',expectedVersion:2,requestId:crypto.randomUUID()});
 assert.equal(confirmed.status,200,JSON.stringify(confirmed.body.error));
 const config=await h.call({action:'platform.root.notification-recipient.save',tenantId:t.id,
  expectedVersion:3,requestId:crypto.randomUUID(),
  loginChannelId:'2099999999',loginLiffId:'2099999999-recipient'});
 assert.equal(config.status,200,JSON.stringify(config.body.error));
 return{h,t,call,urls};
}
test('AC-RECIPIENT-001/002/003: custom LINE Provider proof binds only verified receiver; no direct-login-ID fallback',async()=>{
 const x=await setup();
 try{
  const blocked=await x.call('owner',{action:'platform.notifications.test',feature:'booking',purpose:'admin',expectedVersion:4,requestId:crypto.randomUUID()});
  assert.equal(blocked.status,409);assert.equal(blocked.body.error.code,'ADMIN_RECIPIENT_NOT_BOUND');
  assert.equal(x.urls.some(u=>u.endsWith('/message/push')),false);
  const begin=await x.call('owner',{action:'platform.notification-recipient.begin'});
  assert.equal(begin.status,200,JSON.stringify(begin.body.error));
  const code=begin.body.data.challenge;
  const beforeState=await x.call('owner',{action:'platform.notification-recipient.progress',challenge:code});
  assert.equal(beforeState.status,200,JSON.stringify(beforeState.body.error));
  assert.deepEqual(beforeState.body.data,{state:'pending'},'unverified LINE recipient must never auto-bind');
  const beforeProof=await x.call('owner',{action:'platform.notification-recipient.finish',challenge:code});
  assert.equal(beforeProof.status,409);
  const proof=await x.call('owner',{action:'platform.notification-recipient.prove',challenge:code,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'});
  assert.equal(proof.status,200,JSON.stringify(proof.body.error));
  const verified=await x.call('owner',{action:'platform.notification-recipient.progress',challenge:code});
  assert.deepEqual(verified.body.data,{state:'verified'},'verification does not itself grant recipient binding');
  const beforeBinding=await x.call('owner',{action:'platform.notification-recipient.status'});
  assert.equal(beforeBinding.body.data.bound,false,'verified but unconfirmed proof must remain unbound');
  const finish=await x.call('owner',{action:'platform.notification-recipient.finish',challenge:code});
  assert.equal(finish.status,200);
  const consumed=await x.call('owner',{action:'platform.notification-recipient.progress',challenge:code});
  assert.deepEqual(consumed.body.data,{state:'expired'},'completed proof is single-use');
  const status=await x.call('owner',{action:'platform.notification-recipient.status'});
  assert.equal(status.body.data.bound,true);
  assert.equal(status.body.data.loginChannelId,'2099999999');
  assert.equal(JSON.stringify(status.body).includes(recipient),false,'recipient ID must not be exposed to browser');
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.finish',challenge:code})).status,409,
   'proof is single-use, concurrent replay cannot bind twice');
  const testResult=await x.call('owner',{action:'platform.notifications.test',feature:'booking',purpose:'admin',
   expectedVersion:4,requestId:crypto.randomUUID(),to:manager});
  assert.equal(testResult.status,200,JSON.stringify(testResult.body.error));
  const targets=(await x.h.db.query("select login_line_user_id,notification_line_user_id,messaging_channel_id from platform_private.merchant_notification_recipients")).rows;
  assert.deepEqual(targets.map(r=>r.notification_line_user_id),[recipient]);
  assert.deepEqual(targets.map(r=>r.login_line_user_id),[owner]);
  const delivery=(await x.h.db.query('select public.platform_notification_delivery_recipient($1,$2,$3) result',
   [x.t.id,owner,'2010123456'])).rows[0].result;
  assert.deepEqual(delivery,{recipientId:recipient},'actual booking worker must resolve the independent OA recipient');
  assert.equal((await x.h.db.query('select public.platform_notification_admin_fanout($1) count',[x.t.id])).rows[0].count,0,
   'no existing event creates no extra notification job');
  const fs=require('node:fs'),path=require('node:path');
  const apply=file=>x.h.db.exec(fs.readFileSync(path.join(__dirname,'../../supabase/migrations',file),'utf8'));
  for(const file of ['20261211092000_merchant_owner_operation_grants.sql',
    '20261212094300_admin_booking_notice_copy_scope.sql'])await apply(file);
  const resolve=async(tenant,actor,channel='2010123456')=>(await x.h.db.query(
    'select public.platform_notification_delivery_recipient($1,$2,$3) result',[tenant,actor,channel])).rows[0].result;
  const scoped=await resolve(x.t.id,owner);
  assert.deepEqual(scoped,{recipientId:recipient,adminLiffId:'2010791619-admin',bookingCopyAllowed:true});
  assert.equal(await resolve(x.t.id,owner,'2010123457'),null,'original wrong-OA denial is preserved');
  const other=await x.h.approve('U'+'5'.repeat(32),'other-copy-shop',features);
  assert.equal(await resolve(other.id,owner),null,'original cross-merchant denial is preserved');
  await x.h.db.query("insert into platform_private.merchant_owner_permissions(tenant_id,owner_line_user_id,feature_grants,version) values($1,$2,$3,1)",[x.t.id,owner,{membership:true}]);
  assert.equal((await resolve(x.t.id,owner)).bookingCopyAllowed,false,'notification must not bypass individual feature restriction');
  await x.h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,approved_at) values($1,$2,'通知專用','notification_admin','active',clock_timestamp())",[x.t.id,manager]);
  await x.h.db.query("insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id) values($1,$2,'2010123456',$3)",[x.t.id,manager,'U'+'7'.repeat(32)]);
  assert.equal((await resolve(x.t.id,manager)).bookingCopyAllowed,false,'notification-only account cannot receive full copy');
  const acl=(await x.h.db.query("select has_function_privilege('authenticated','public.platform_notification_delivery_recipient(uuid,text,text)','EXECUTE') allowed")).rows[0];
  assert.equal(acl.allowed,false);
  assert.equal(x.urls.filter(u=>u.endsWith('/message/push')).length,1);
 }finally{await x.h.db.close();}
});
test('AC-RECIPIENT-004/005: separate manager request remains pending until owner approval; suspension immediately revokes binding',async()=>{
 const x=await setup();
 try{
  const pending=await x.call('manager',{action:'platform.merchant-admin.request'});
  assert.equal(pending.status,200,JSON.stringify(pending.body.error));
  assert.equal(pending.body.data.status,'pending');
  const blocked=await x.call('manager',{action:'platform.notification-recipient.begin'});
  assert.equal(blocked.status,403,'pending manager cannot claim OA identity');
  assert.equal(blocked.body.error.code,'BUSINESS_FORBIDDEN','authorization rejection must not masquerade as 503 service downtime');
  const list=await x.call('owner',{action:'platform.merchant-admin.list'});
  assert.equal(list.status,200,JSON.stringify(list.body.error));
  assert.equal(list.body.data.admins.length,1);
  const repeated=await x.call('manager',{action:'platform.merchant-admin.request'});
  assert.deepEqual(repeated.body.data,pending.body.data);
  const repeatedList=await x.call('owner',{action:'platform.merchant-admin.list'});
  assert.deepEqual(repeatedList.body.data.admins,list.body.data.admins,'refresh must not duplicate or reset the existing request');
  assert.equal(list.body.data.admins[0].displayName,'待核准管理員');
  const approve=await x.call('owner',{action:'platform.merchant-admin.review',targetLineUserId:manager,decision:'active'});
  assert.equal(approve.status,200,JSON.stringify(approve.body.error));
  const start=await x.call('manager',{action:'platform.notification-recipient.begin'});
  assert.equal(start.status,200,JSON.stringify(start.body.error));
  const proof=await x.call('manager',{action:'platform.notification-recipient.prove',challenge:start.body.data.challenge,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'});
  assert.equal(proof.status,200);
  assert.equal((await x.call('manager',{action:'platform.notification-recipient.finish',challenge:start.body.data.challenge})).status,200);
  assert.equal((await x.call('manager',{action:'platform.notification-recipient.status'})).body.data.bound,true);
  const selfTest=await x.call('manager',{action:'platform.notification-recipient.test',
   expectedVersion:4,requestId:crypto.randomUUID(),to:owner});
  assert.equal(selfTest.status,200,
   'delegated manager must be able to test only their bound recipient: '+JSON.stringify(selfTest.body));
  assert.equal(selfTest.body.data.state,'accepted');
  const revoke=await x.call('owner',{action:'platform.merchant-admin.review',targetLineUserId:manager,decision:'suspended'});
  assert.equal(revoke.status,200,JSON.stringify(revoke.body.error));
  assert.equal((await x.call('manager',{action:'platform.notification-recipient.status'})).status,403);
  const rows=(await x.h.db.query("select status from platform_private.merchant_notification_recipients where login_line_user_id=$1",[manager])).rows;
  assert.deepEqual(rows.map(r=>r.status),['revoked']);
  const forbiddenReview=await x.call('manager',{action:'platform.merchant-admin.review',targetLineUserId:owner,decision:'active'});
  assert.equal(forbiddenReview.status,403,'manager cannot promote other users or impersonate owner');
  assert.equal(forbiddenReview.body.error.code,'PLATFORM_QUALIFICATION_REQUIRED',
   'notification-only managers do not acquire the owner qualification required by this action');
  const unchanged=(await x.h.db.query('select state,role from platform_private.merchant_admin_grants where tenant_id=$1 and login_line_user_id=$2',[x.t.id,manager])).rows;
  assert.deepEqual(unchanged,[{state:'suspended',role:'notification_admin'}],
   'the rejected elevation must leave the manager suspended');
 }finally{await x.h.db.close();}
});
test('AC-RECIPIENT-006/007: cross-tenant and credential-version controls reject foreign challenges without exposing secrets',async()=>{
 const x=await setup();
 try{
  const other='U'+'3'.repeat(32);const b=await x.h.approve(other,'second-recipient-shop',features);
  const started=await x.call('owner',{action:'platform.notification-recipient.begin'});
  assert.equal(started.status,200);
  const challenge=started.body.data.challenge;
  const cross=await x.call('owner',{action:'platform.notification-recipient.finish',business:b.slug,challenge});
  assert.notEqual(cross.status,200);
  await x.h.db.query("update platform_private.module_notification_routes set channel_id='2010123999' where tenant_id=$1 and feature='booking' and purpose='admin'",[x.t.id]);
  const proved=await x.call('owner',{action:'platform.notification-recipient.prove',challenge,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'});
  assert.equal(proved.status,410,'changing notification Channel invalidates a pending proof');
  assert.equal((await x.h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients')).rows[0].n,0);
  await x.h.db.exec('set role anon');
  await assert.rejects(x.h.db.query('select * from platform_private.merchant_notification_recipients'),/permission denied/);
  await assert.rejects(x.h.db.query("select public.platform_notification_recipient_for_push('"+owner+"','"+x.t.id+"',now(),'2010123456')"),/permission denied/);
  await x.h.db.exec('reset role');
 }finally{await x.h.db.close();}
});


test('AC-RECIPIENT-SIMPLE-008: repeated proof status polls use read budget and leave finish/write allowance intact',async()=>{
 const x=await setup();
 try{
  const begin=await x.call('owner',{action:'platform.notification-recipient.begin'});
  assert.equal(begin.status,200,JSON.stringify(begin.body.error));
  const code=begin.body.data.challenge;
  // Shared platform write allowance is 15/minute; this many status polls must
  // never consume the write budget needed to commit a verified recipient.
  for(let i=0;i<20;i++){
   const progress=await x.call('owner',{action:'platform.notification-recipient.progress',challenge:code});
   assert.equal(progress.status,200,'status poll '+i+' must not consume 15/min write allowance: '+JSON.stringify(progress.body.error));
   assert.deepEqual(progress.body.data,{state:'pending'});
  }
  const proof=await x.call('owner',{action:'platform.notification-recipient.prove',challenge:code,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'});
  assert.equal(proof.status,200,JSON.stringify(proof.body.error));
  const finish=await x.call('owner',{action:'platform.notification-recipient.finish',challenge:code});
  assert.equal(finish.status,200,'verified finish must remain available after 20 reads: '+JSON.stringify(finish.body.error));
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.status'})).body.data.bound,true);
 }finally{await x.h.db.close();}
});
test('AC-RECIPIENT-SIMPLE-009: active old recipient stays valid while a second proof is still pending',async()=>{
 const x=await setup();
 try{
  const first=await x.call('owner',{action:'platform.notification-recipient.begin'});
  assert.equal(first.status,200,JSON.stringify(first.body.error));
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.prove',challenge:first.body.data.challenge,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'})).status,200);
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.finish',challenge:first.body.data.challenge})).status,200);
  const next=await x.call('owner',{action:'platform.notification-recipient.begin'});
  assert.equal(next.status,200,JSON.stringify(next.body.error));
  const existing=await x.call('owner',{action:'platform.notification-recipient.status'});
  assert.equal(existing.body.data.bound,true,'old recipient remains active until replacement proof is committed');
  const pending=await x.call('owner',{action:'platform.notification-recipient.progress',challenge:next.body.data.challenge});
  assert.deepEqual(pending.body.data,{state:'pending'});
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.prove',challenge:next.body.data.challenge,
   recipientIdToken:'synthetic-notification-provider-id-token-123456789'})).status,200);
  assert.deepEqual((await x.call('owner',{action:'platform.notification-recipient.progress',challenge:next.body.data.challenge})).body.data,
   {state:'verified'});
  assert.equal((await x.call('owner',{action:'platform.notification-recipient.finish',challenge:next.body.data.challenge})).status,200);
  const audits=(await x.h.db.query("select count(*)::int n from platform_private.audit_events where action='ADMIN_RECIPIENT_BOUND'")).rows;
  assert.equal(audits[0].n,2,'replacement remains a second authenticated and audited transaction');
 }finally{await x.h.db.close();}
});

test('AC-OP-AUTO-001: explicit merchant application page submits once and displays confirmed waiting status',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
 const src=name=>fs.readFileSync(path.join(__dirname,'../../admin',name),'utf8');
 const dom=new JSDOM(src('merchant-admin-request.html'),{url:'https://allowed.test/admin/merchant-admin-request.html?business=recipient-shop&liffId=2010791619-admin',runScripts:'outside-only'});
 const calls=[];
 try{
  const w=dom.window;
  w.liff={init:async()=>{},isLoggedIn:()=>true,getIDToken:()=> 'synthetic-token'};
  w.fetch=async (url,options)=>{
   if(url==='/config.json')return Response.json({supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'});
   calls.push(JSON.parse(options.body));return Response.json({ok:true,data:{role:'notification_admin',status:'pending'}});
  };
  w.eval(src('merchant-admin-request.js'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[{action:'platform.merchant-admin.request',business:'recipient-shop',idToken:'synthetic-token'}]);
  assert.match(w.document.getElementById('merchantAdminRequestStatus').textContent,/等待總管理員審核/);
  assert.equal(w.document.getElementById('submitMerchantAdminRequest').hidden,true);
 }finally{dom.window.close();}
});

test('AC-OP-AUTO-002: refresh result stays scoped; active operator can enter, suspended and failed requests cannot',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
 const src=name=>fs.readFileSync(path.join(__dirname,'../../admin',name),'utf8');
 for(const [result,expected,retry,href] of [
  [{ok:true,data:{role:'operator_admin',status:'active'}},/已有後台管理權限/,false,'/admin/?business=recipient-shop'],
  [{ok:true,data:{role:'notification_admin',status:'active'}},/目前僅核准通知/,false,'./merchant-notification-self.html?business=recipient-shop&liffId=2010791619-admin'],
  [{ok:true,data:{role:'operator_admin',status:'suspended'}},/權限已停用/,false,null],
  [{ok:false,error:{message:'暫時無法送審'}},/暫時無法送審/,true,null],
 ]){
  const dom=new JSDOM(src('merchant-admin-request.html'),{url:'https://allowed.test/admin/merchant-admin-request.html?business=recipient-shop&liffId=2010791619-admin',runScripts:'outside-only'});
  try {
   const w=dom.window;
   w.liff={init:async()=>{},isLoggedIn:()=>true,getIDToken:()=> 'synthetic-token'};
   w.fetch=async url=>url==='/config.json'
    ?Response.json({supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'})
    :Response.json(result,{status:result.ok?200:503});
   w.eval(src('merchant-admin-request.js'));
   await new Promise(resolve=>setImmediate(resolve));
   const status=w.document.getElementById('merchantAdminRequestStatus');
   assert.match(status.textContent,expected);
   assert.equal(status.querySelector('a')?.getAttribute('href')??null,href);
   assert.equal(w.document.getElementById('submitMerchantAdminRequest').hidden,!retry);
  } finally {dom.window.close();}
 }
});
