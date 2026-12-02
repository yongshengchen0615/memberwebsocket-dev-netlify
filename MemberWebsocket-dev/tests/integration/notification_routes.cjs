const {test}=require('node:test'),assert=require('node:assert/strict');
const fixture=require('./business-platform-fixture.cjs'),{key}=require('./platform-fixture.cjs');
const owner='U'+'2'.repeat(32),features=Object.fromEntries(['membership','points','events','calendar','booking','testing','integrations','usage'].map(k=>[k,true]));
const token='synthetic-notification-token-with-no-real-provider-access';
async function setup(){
 const h=await fixture(),t=await h.approve(owner,'notification-shop',features);
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 let valid=true;const provider=[];
 const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,
   verifyApplicantIdentity:async id=>{if(id!=='manager')throw Error('UNVERIFIED');return{lineUserId:owner,issuedAtMs:Date.now()};},verifyIdentity:()=>assert.fail('must use applicant authentication'),
   fetchImpl:async(url,options)=>{
    provider.push({url,options});
    if(url==='https://api.line.me/oauth2/v2.1/verify'){
     const channel=options.body.get('client_id'),now=Math.floor(Date.now()/1000);
     return Response.json({sub:'U'+'9'.repeat(32),aud:channel,iss:'https://access.line.me',iat:now-10,exp:now+300,name:'收件管理員'});
    }
    if(url.startsWith('https://api.line.me/v2/bot/profile/'))
     return Response.json({userId:'U'+'9'.repeat(32),displayName:'收件管理員'});
    if(url.endsWith('/v2/bot/message/push'))return new Response('',{status:200,headers:{'x-line-request-id':'synthetic-accepted'}});
    return new Response(JSON.stringify({client_id:valid?'2010123456':'different-channel',expires_in:1000}),{status:200});
   }});
 const call=async body=>{const r=await handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({idToken:'manager',business:t.slug,...body})}));return{status:r.status,body:await r.json()};};
 const save=async(body={})=>call({action:'platform.notifications.save',feature:'booking',purpose:'admin',mode:'custom',messagingChannelId:'2010123456',channelAccessToken:token,requestId:crypto.randomUUID(),expectedVersion:(await h.db.query('select version from platform_private.tenants where id=$1',[t.id])).rows[0].version,...body});
 return{...h,t,call,save,provider,setValid:v=>valid=v};
}
test('AC-186: real SQL encrypts scoped routes; masked responses, idempotency and LIFF edits preserve other purposes',async()=>{
 const h=await setup();try{
  const requestId=crypto.randomUUID(),first=await h.save({requestId,expectedVersion:1});assert.equal(first.status,200,JSON.stringify(first));
  const retry=await h.save({requestId,expectedVersion:1});assert.equal(retry.status,200);assert.equal(retry.body.data.tenant.version,2);
  assert.equal(h.provider[0].url,'https://api.line.me/v2/oauth/verify');assert.equal(h.provider[0].options.body.get('access_token'),token);
  assert.equal(h.provider[0].url.includes(token),false);
  assert.equal((await h.save({purpose:'member'})).status,200);
  const testId=crypto.randomUUID(),testBody={action:'platform.notifications.test',feature:'booking',purpose:'admin',expectedVersion:3,requestId:testId,to:'U'+'f'.repeat(32),message:'FORGED'};
  const unbound=await h.call(testBody);
  assert.equal(unbound.status,409,'unverified admin recipient is rejected before LINE push');
  assert.equal(unbound.body.error.code,'ADMIN_RECIPIENT_NOT_BOUND');
  const configured=await h.call({action:'platform.notification-recipient.config.save',expectedVersion:3,
   messagingChannelId:'2010123456',loginChannelId:'2099999999',loginLiffId:'2099999999-recipient'});
  assert.equal(configured.status,200,JSON.stringify(configured.body.error));
  assert.equal(configured.body.data.version,4,'notification identity config must advance tenant CAS version');
  testBody.expectedVersion=configured.body.data.version;
  const start=await h.call({action:'platform.notification-recipient.begin'});
  assert.equal(start.status,200,JSON.stringify(start.body.error));
  assert.match(start.body.data.loginUrl,/2099999999-recipient/);
  const challenge=start.body.data.challenge;
  const prove=await h.call({action:'platform.notification-recipient.prove',challenge,
   recipientIdToken:'synthetic-recipient-id-token-123456789'});
  assert.equal(prove.status,200,JSON.stringify(prove.body.error));
  const finish=await h.call({action:'platform.notification-recipient.finish',challenge});
  assert.equal(finish.status,200,JSON.stringify(finish.body.error));
  assert.equal(finish.body.data.bound,true);
  assert.equal((await h.call(testBody)).status,200);assert.equal((await h.call(testBody)).status,200);
  const pushes=h.provider.filter(c=>c.url.endsWith('/message/push'));assert.equal(pushes.length,1,'accepted test retries must use cached provider result');
  assert.equal(JSON.parse(pushes[0].options.body).to,'U'+'9'.repeat(32),'cross-Provider recipient is independently verified');assert.equal(pushes[0].options.body.includes('FORGED'),false);assert.equal(pushes[0].options.headers['X-Line-Retry-Key'],testId);
  assert.equal((await h.save({feature:'points',purpose:'member',mode:'disabled'})).status,200);
  const current=(await h.db.query('select * from platform_private.tenants where id=$1',[h.t.id])).rows[0];
  const line={adminChannelId:'2010791619',adminLiffId:'2010791619-admin',memberChannelId:'2010787602',messagingChannelId:'2010123456',bookingLiffId:'2010787602-booking'};
  const edit=await h.call({action:'platform.line.save',feature:'booking',line,credentials:{channelAccessToken:'synthetic-legacy-token-123456',channelSecret:'a'.repeat(32)},requestId:crypto.randomUUID(),expectedVersion:current.version});assert.equal(edit.status,200,JSON.stringify(edit));
  assert.equal(edit.body.data.tenant.moduleLine.booking.notifications.admin.mode,'custom');assert.equal(edit.body.data.tenant.moduleLine.booking.notifications.member.mode,'custom');
  const rows=(await h.db.query('select * from platform_private.module_notification_routes order by feature,purpose')).rows;
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const admin=rows.find(r=>r.purpose==='admin');assert.equal((await openCredentials(h.t.id+':booking:notify:admin',admin.envelope,key)).channelAccessToken,token);
  await assert.rejects(openCredentials(h.t.id+':booking:notify:member',admin.envelope,key));
  const publicState=JSON.stringify([first.body,edit.body,(await h.db.query('select * from platform_private.audit_events')).rows,(await h.db.query('select result from platform_private.requests')).rows]);
  assert.equal(publicState.includes(token),false);assert.equal(publicState.includes('"envelope"'),false);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='NOTIFICATION_ROUTE_UPDATED'")).rows[0].n,3);
  await h.db.exec('set role anon');await assert.rejects(h.db.query('select * from platform_private.module_notification_routes'),/permission denied/);await h.db.exec('reset role');
 }finally{await h.db.close();}
});
test('AC-186: provider rejection, foreign business, stale version, revoked grant and suspended tenant fail closed',async()=>{
 const h=await setup();try{
  h.setValid(false);assert.equal((await h.save()).body.error.code,'LINE_NOTIFICATION_INVALID');assert.equal((await h.db.query('select count(*)::int n from platform_private.module_notification_routes')).rows[0].n,0);
  h.setValid(true);await h.approve('U'+'3'.repeat(32),'other-shop',features);
  const foreign=await h.save({business:'other-shop'});assert.equal(foreign.status,404);assert.equal(foreign.body.error.code,'PLATFORM_APPLICATION_NOT_FOUND');
  assert.equal((await h.save({feature:'points',purpose:'admin'})).status,400);
  assert.equal((await h.save()).status,200);assert.equal((await h.save({expectedVersion:1})).body.error.code,'PLATFORM_CONFLICT');
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1",[h.t.id]);assert.equal((await h.save()).body.error.code,'FEATURE_DISABLED');
  await h.db.query("update platform_private.tenants set status='suspended' where id=$1",[h.t.id]);assert.equal((await h.save()).status,403);
 }finally{await h.db.close();}
});
test('AC-185: opaque revisions use private PostgreSQL schemas, authorized identities and no idle writes',async()=>{
 const h=await setup();try{
  const {syncRevision}=await import('../../supabase/functions/_shared/sync-revision.mjs');
  const error=(status,code,message)=>Object.assign(Error(message),{status,code});
  const db=schema=>({from(table){let columns,conditions=[],args=[],limit='';const q={select(value){columns=value;return q;},eq(k,v){args.push(v);conditions.push(`${k}=$${args.length}`);return q;},in(k,values){args.push(values);conditions.push(`${k}=any($${args.length})`);return q;} ,not(k,operator,v){args.push(v);conditions.push(`${k} not ${operator} $${args.length}`);return q;},order(){limit=' order by id desc';return q;},limit(n){limit+=' limit '+n;return q;},async maybeSingle(){try{return{data:(await h.db.query(`select ${columns} from ${schema}.${table} where ${conditions.join(' and ')}${limit}`,args)).rows[0]||null,error:null};}catch(e){return{data:null,error:e};}}};return q;}});
  const scoped=db(h.t.runtime_schema),before=await syncRevision(scoped,'admin',owner,error);
  await h.db.query(`insert into ${h.t.runtime_schema}.realtime_events(scope,event_type)values('admin','booking.fixture')`);
  const after=await syncRevision(scoped,'admin',owner,error);assert.notEqual(before.revision,after.revision);
  assert.deepEqual(await syncRevision(scoped,'admin',owner,error),after);
  // Presence-only events must not bump admin's full-panel revision.
  await h.db.query(`insert into ${h.t.runtime_schema}.realtime_events(scope,event_type) values('admin','member.presence.changed')`);
  assert.deepEqual(await syncRevision(scoped,'admin',owner,error),after);
  await assert.rejects(syncRevision(scoped,'admin','U'+'f'.repeat(32),error),e=>e.status===403);
  const other=await h.approve('U'+'3'.repeat(32),'sync-other',features);
  await assert.rejects(syncRevision(db(other.runtime_schema),'admin',owner,error),e=>e.status===403);
  assert.deepEqual(Object.keys(after),['revision']);
  const events=(await h.db.query(`select count(*)::int n from ${h.t.runtime_schema}.realtime_events`)).rows[0].n;
  const readGrants=async()=>scoped.businessFeatures=(await h.db.query('select features from platform_private.tenants where id=$1',[h.t.id])).rows[0].features;
  await readGrants();const granted=await syncRevision(scoped,'admin',owner,error);
  for(const feature of ['membership','points','events','calendar','booking']){
   await h.db.query('update platform_private.tenants set features=$2 where id=$1',[h.t.id,{...features,[feature]:false}]);await readGrants();
   assert.notEqual((await syncRevision(scoped,'admin',owner,error)).revision,granted.revision,feature);
  }
  await h.db.query('update platform_private.tenants set features=$2 where id=$1',[h.t.id,features]);await readGrants();
  assert.deepEqual(await syncRevision(scoped,'admin',owner,error),granted);
  assert.equal((await h.db.query(`select count(*)::int n from ${h.t.runtime_schema}.realtime_events`)).rows[0].n,events,'control-plane grants invalidate without private event writes');
 }finally{await h.db.close();}
});
test('AC-186: existing cron dispatches a custom-only notification module without requiring Login/LIFF credentials',async()=>{
 const h=await setup();try{
  assert.equal((await h.save({feature:'membership',purpose:'member'})).status,200);
  await h.db.query('update platform_private.tenants set features=$2 where id=$1',[h.t.id,{...features,points:false,events:false,calendar:false,booking:false}]);
  await h.db.exec(`create schema net;create table net.calls(body jsonb);
   create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)returns bigint language plpgsql as $$begin insert into net.calls values(body);return 1;end$$;
   insert into vault.decrypted_secrets(name,decrypted_secret,updated_at)values('project_url','https://fixture.supabase.co',now()),('GRANT_MESSAGE_DISPATCH_SECRET','synthetic-dispatch',now());`);
  const member=(await h.db.query(`insert into ${h.t.runtime_schema}.members(line_user_id,member_code,invite_code,status,membership_status,display_name,is_test_account)
   values($1,'AAAA','AAAA000000','active','pending','Synthetic',false)returning id`,['U'+'d'.repeat(32)])).rows[0].id;
  await h.db.query(`insert into ${h.t.runtime_schema}.scheduled_grant_messages(schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,created_by)
   values('QA-schedule','QA-request',$1,$2,now()-interval '1 minute','Synthetic','system')`,[member,'U'+'d'.repeat(32)]);
  await h.db.query('select public.platform_tick_businesses()');
  assert.equal((await h.db.query('select * from net.calls')).rows[0].body.business,h.t.slug);
  assert.equal((await h.db.query('select credentials_configured from platform_private.tenants where id=$1',[h.t.id])).rows[0].credentials_configured,false);
 }finally{await h.db.close();}
});
test('AC-186: configuring notifications before a newly granted module preserves legacy Login/LIFF and credential scope',async()=>{
 const h=await setup();try{
  const {sealCredentials,openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const line={adminChannelId:'2010791619',adminLiffId:'2010791619-admin',memberChannelId:'2010787602',messagingChannelId:'2010123456',bookingLiffId:'2010787602-booking'};
  const envelope=await sealCredentials(h.t.id,{channelAccessToken:'synthetic-inherited-token-123456',channelSecret:'a'.repeat(32)},key);
  await h.db.query('insert into platform_private.tenant_secrets(tenant_id,envelope)values($1,$2)',[h.t.id,envelope]);
  await h.db.query('update platform_private.tenants set credentials_configured=true,line_config=$2 where id=$1',[h.t.id,line]);
  const saved=await h.save();assert.equal(saved.status,200,JSON.stringify(saved));
  assert.deepEqual(saved.body.data.tenant.moduleLine.booking.line,line);assert.equal(saved.body.data.tenant.moduleLine.booking.credentialsConfigured,true);
  const inherited=(await h.rpc('platform_module_credentials',{p_tenant_id:h.t.id,p_feature:'booking'})).data;
  assert.equal(inherited.scope,'tenant');assert.equal((await openCredentials(h.t.id,inherited.envelope,key)).channelAccessToken,'synthetic-inherited-token-123456');
  assert.equal((await h.db.query('select line_config from platform_private.tenants where id=$1',[h.t.id])).rows[0].line_config.adminChannelId,line.adminChannelId);
 }finally{await h.db.close();}
});


test('AC-SHARED-LOGIN-009: admin notification edits reuse encrypted Token only for same Channel; re-enable requires fresh secret',async()=>{
 const h=await setup();
 try{
  const first=await h.save();assert.equal(first.status,200,JSON.stringify(first.body.error));
  const before=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='admin'",[h.t.id])).rows[0].envelope;
  const countBefore=h.provider.filter(x=>x.url==='https://api.line.me/v2/oauth/verify').length;
  const reused=await h.save({channelAccessToken:''});
  assert.equal(reused.status,200,JSON.stringify(reused.body.error));
  assert.equal(reused.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  const after=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='admin'",[h.t.id])).rows[0].envelope;
  assert.deepEqual(after,before,'an unchanged verified Channel must preserve original encrypted envelope');
  assert.equal(h.provider.filter(x=>x.url==='https://api.line.me/v2/oauth/verify').length,countBefore+1);
  assert.equal(JSON.stringify(reused.body).includes(token),false,'Token must never appear in API response');
  const other=await h.save({messagingChannelId:'2010123457',channelAccessToken:''});
  assert.equal(other.status,400,'changing Channel with blank Token must fail');
  assert.equal(other.body.error.code,'INVALID_NOTIFICATION_CREDENTIALS');
  assert.equal((await h.db.query("select channel_id from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='admin'",[h.t.id])).rows[0].channel_id,'2010123456');
  const disabled=await h.save({mode:'disabled',channelAccessToken:''});
  assert.equal(disabled.status,200,JSON.stringify(disabled.body.error));
  const disabledRow=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='admin'",[h.t.id])).rows[0];
  assert.equal(disabledRow.envelope,null,'disabling clears encrypted notification credential for this purpose');
  const reenable=await h.save({channelAccessToken:''});
  assert.equal(reenable.status,400,'disabled notification cannot be re-enabled with an empty Token');
  const newSecret='synthetic-reenabled-admin-notification-token-20261201';
  const fresh=await h.save({channelAccessToken:newSecret});
  assert.equal(fresh.status,200,JSON.stringify(fresh.body.error));
  const encrypted=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='admin'",[h.t.id])).rows[0].envelope;
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  assert.equal((await openCredentials(h.t.id+':booking:notify:admin',encrypted,key)).channelAccessToken,newSecret);
  assert.equal(JSON.stringify(fresh.body).includes(newSecret),false);
 }finally{await h.db.close();}
});


// AC-LINE-406..409: the stored admin destination is the sole sending
// authority. Cross-merchant reuse never grants webhook ownership, while
// login/member routes remain exclusive. Provider calls are synthetic; SQL,
// authorization, encryption and the real platform handler are exercised.
test('AC-LINE-406..409: merchant B may select merchant A official account for outbound admin notices only',async()=>{
 const h=await setup();
 try {
  // Shared fixture intentionally predates inbound webhook setup. Apply the
  // historical webhook migration first, then the additive outbound-only rule.
  // Never install post-webhook functions globally before older frontdesk tests.
  const fs=require('node:fs'),path=require('node:path');
  const migrations=path.resolve(__dirname,'../../supabase/migrations');
  await h.db.exec(fs.readFileSync(path.join(migrations,'20261026050904_line_webhook.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(migrations,'20261202110000_admin_notification_outbound_shared.sql'),'utf8'));
  const member=await h.save({purpose:'member'});
  assert.equal(member.status,200,JSON.stringify(member.body.error));
  const owned=await h.db.query("select tenant_id from platform_private.line_channel_owners where channel_id='2010123456'");
  assert.equal(owned.rows[0]?.tenant_id,h.t.id,'member notification still owns inbound channel');
  const adminA=await h.save({purpose:'admin'});
  assert.equal(adminA.status,200,JSON.stringify(adminA.body.error));
  const otherActor='U'+'3'.repeat(32);
  const other=await h.approve(otherActor,'admin-notice-shared-b',features);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const sent=[],channelBToken='synthetic-merchant-b-channel-token-20261202';
  const handlerB=createPlatformHandler({db:{rpc:h.rpc},encryptionKey:()=>key,allowedOrigins:h.allowedOrigins,
   trustedAdminChannelId:async()=> '2010791619',
   verifyApplicantIdentity:async input=>{if(input!=='merchant-b')throw Error('AUTH_INVALID');return{lineUserId:otherActor,issuedAtMs:Date.now()};},
   verifyIdentity:()=>assert.fail('applicant auth required'),
   fetchImpl:async(url,options)=>{
    if(url==='https://api.line.me/oauth2/v2.1/verify'){
     const now=Math.floor(Date.now()/1000);
     return Response.json({sub:'U'+'8'.repeat(32),aud:options.body.get('client_id'),
      iss:'https://access.line.me',iat:now-10,exp:now+300,name:'其他商家收件人'});
    }
    if(url.startsWith('https://api.line.me/v2/bot/profile/'))
     return Response.json({userId:'U'+'8'.repeat(32),displayName:'其他商家收件人'});
    if(url.endsWith('/v2/oauth/verify'))return new Response(JSON.stringify({client_id:'2010123456',expires_in:3600}),{status:200});
    if(url.endsWith('/v2/bot/message/push')){sent.push({url,options});return new Response('',{status:200,headers:{'x-line-request-id':'synthetic-accepted'}});}
    throw Error('UNEXPECTED_LINE_PROVIDER_CALL');
   }});
  const callB=async body=>{const response=await handlerB(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({idToken:'merchant-b',business:other.slug,...body})}));return{status:response.status,body:await response.json()};};
  const originalB=(await h.db.query('select version from platform_private.tenants where id=$1',[other.id])).rows[0].version;
  const saveB=await callB({action:'platform.notifications.save',feature:'booking',purpose:'admin',mode:'custom',
   messagingChannelId:'2010123456',channelAccessToken:channelBToken,expectedVersion:originalB,requestId:crypto.randomUUID()});
  assert.equal(saveB.status,200,JSON.stringify(saveB.body.error));
  assert.equal(saveB.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  assert.equal(JSON.stringify(saveB.body).includes(channelBToken),false);
  const rows=(await h.db.query("select tenant_id,purpose,outbound_only_shared,envelope from platform_private.module_notification_routes where channel_id='2010123456'")).rows;
  assert.equal(rows.find(x=>x.tenant_id===h.t.id&&x.purpose==='member')?.outbound_only_shared,false);
  assert.equal(rows.find(x=>x.tenant_id===h.t.id&&x.purpose==='admin')?.outbound_only_shared,true);
  assert.equal(rows.find(x=>x.tenant_id===other.id&&x.purpose==='admin')?.outbound_only_shared,true);
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const bEnvelope=rows.find(x=>x.tenant_id===other.id&&x.purpose==='admin').envelope;
  assert.equal((await openCredentials(other.id+':booking:notify:admin',bEnvelope,key)).channelAccessToken,channelBToken);
  await assert.rejects(openCredentials(h.t.id+':booking:notify:admin',bEnvelope,key));
  const currentVersion=saveB.body.data.tenant.version;
  const forbidden=await callB({action:'platform.notifications.save',feature:'booking',purpose:'member',mode:'custom',
   messagingChannelId:'2010123456',channelAccessToken:channelBToken,expectedVersion:currentVersion,requestId:crypto.randomUUID()});
  assert.equal(forbidden.status,409,JSON.stringify(forbidden));
  assert.equal(forbidden.body.error.code,'LINE_CHANNEL_IN_USE','member/inbound channel cannot be shared');
  const storedVersion=(await h.db.query('select version from platform_private.tenants where id=$1',[other.id])).rows[0].version;
  assert.equal(storedVersion,currentVersion,'failed ownership claim rolls back the entire write');
  const unbound=await callB({action:'platform.notifications.test',feature:'booking',purpose:'admin',
   expectedVersion:currentVersion,requestId:crypto.randomUUID(),to:'U'+'f'.repeat(32)});
  assert.equal(unbound.status,409,'merchant B cannot push to a guessed login UID');
  const configB=await callB({action:'platform.notification-recipient.config.save',expectedVersion:currentVersion,
   messagingChannelId:'2010123456',loginChannelId:'2099999998',loginLiffId:'2099999998-b-recipient'});
  assert.equal(configB.status,200,JSON.stringify(configB.body.error));
  assert.equal(configB.body.data.version,currentVersion+1);
  const beginB=await callB({action:'platform.notification-recipient.begin'});
  assert.equal(beginB.status,200,JSON.stringify(beginB.body.error));
  const challenge=beginB.body.data.challenge;
  const proofB=await callB({action:'platform.notification-recipient.prove',challenge,
   recipientIdToken:'synthetic-merchant-b-recipient-token-12345'});
  assert.equal(proofB.status,200,JSON.stringify(proofB.body.error));
  const finishB=await callB({action:'platform.notification-recipient.finish',challenge});
  assert.equal(finishB.status,200,JSON.stringify(finishB.body.error));
  const testResult=await callB({action:'platform.notifications.test',feature:'booking',purpose:'admin',
   expectedVersion:configB.body.data.version,requestId:crypto.randomUUID(),to:'U'+'f'.repeat(32)});
  assert.equal(testResult.status,200,JSON.stringify(testResult.body.error));
  assert.equal(sent.length,1);
  assert.equal(JSON.parse(sent[0].options.body).to,'U'+'8'.repeat(32),
   'merchant B uses its own LINE-verified recipient, not actor or client-supplied target');
  assert.equal(sent[0].options.headers.Authorization,'Bearer '+channelBToken,'selected OA Token performs push');
  assert.equal((await h.db.query("select tenant_id from platform_private.line_channel_owners where channel_id='2010123456'")).rows[0]?.tenant_id,h.t.id,
   'webhook ownership stays with A even after B configures and tests');
  await h.db.exec('set role anon');
  await assert.rejects(h.db.query('select * from platform_private.module_notification_routes'),/permission denied/);
  await h.db.exec('reset role');
 }finally{await h.db.close();}
});
