const {test}=require('node:test'),assert=require('node:assert/strict');
const fixture=require('./business-platform-fixture.cjs'),{key}=require('./platform-fixture.cjs');
const owner='U'+'2'.repeat(32),features=Object.fromEntries(['membership','points','events','calendar','booking','testing','integrations','usage'].map(k=>[k,true]));
const token='synthetic-notification-token-with-no-real-provider-access';
async function setup(options={}){
 const h=await fixture(options),t=await h.approve(owner,'notification-shop',features);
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
 const save=async(body={})=>call({action:'platform.notifications.save',feature:'booking',purpose:'member',mode:'custom',messagingChannelId:'2010123456',channelAccessToken:token,requestId:crypto.randomUUID(),expectedVersion:(await h.db.query('select version from platform_private.tenants where id=$1',[t.id])).rows[0].version,...body});
 return{...h,t,call,save,provider,rootCall:h.call,setValid:v=>valid=v};
}
test('AC-186: root-owned admin notification encryption is isolated from member notices',async()=>{
 const h=await setup();try{
  const member=await h.save({feature:'booking',purpose:'member'});assert.equal(member.status,200,JSON.stringify(member.body));
  const invalidOwner=await h.call({action:'platform.notifications.save',
   feature:'booking',purpose:'admin',mode:'custom',messagingChannelId:'2010123456',channelAccessToken:token,
   expectedVersion:2,requestId:crypto.randomUUID()});
  assert.equal(invalidOwner.status,403);
  assert.equal(invalidOwner.body.error.code,'PLATFORM_ROOT_LINE_MANAGED');
  const stage=await h.rootCall({action:'platform.root.admin-line.save',tenantId:h.t.id,
   expectedVersion:2,requestId:crypto.randomUUID(),adminChannelId:'2010791619',
   notificationMode:'custom',notificationChannelId:'2010123456',channelAccessToken:token});
  assert.equal(stage.status,200,JSON.stringify(stage.body));
  const rows=(await h.db.query('select feature,purpose,envelope from platform_private.module_notification_routes where tenant_id=$1 order by purpose',[h.t.id])).rows;
  const admin=rows.find(x=>x.purpose==='admin'),user=rows.find(x=>x.purpose==='member');
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  assert.equal((await openCredentials(h.t.id+':booking:notify:admin',admin.envelope,key)).channelAccessToken,token);
  assert.equal((await openCredentials(h.t.id+':booking:notify:member',user.envelope,key)).channelAccessToken,token);
  await assert.rejects(openCredentials(h.t.id+':booking:notify:member',admin.envelope,key));
  const publicResult=JSON.stringify([stage.body,member.body,(await h.db.query('select detail from platform_private.audit_events')).rows]);
  assert.equal(publicResult.includes(token),false);
  assert.equal(publicResult.includes('"envelope"'),false);
  await h.db.exec('set role anon');
  await assert.rejects(h.db.query('select * from platform_private.module_notification_routes'),/permission denied/);
  await h.db.exec('reset role');
 }finally{await h.db.close();}
});

test('AC-186: provider rejection and tenant/feature revocation cannot configure admin notice',async()=>{
 const h=await setup();try{
  h.setValid(false);
  const bad=await h.save();
  assert.equal(bad.body.error.code,'LINE_NOTIFICATION_INVALID');
  assert.equal((await h.db.query("select count(*)::int n from platform_private.module_notification_routes")).rows[0].n,0);
  h.setValid(true);
  const other=await h.approve('U'+'3'.repeat(32),'foreign-notice',features);
  const denied=await h.call({action:'platform.notifications.save',business:other.slug,feature:'booking',
   purpose:'admin',mode:'custom',messagingChannelId:'2010123456',channelAccessToken:token,
   expectedVersion:1,requestId:crypto.randomUUID()});
  assert.equal(denied.status,403,'merchant cannot install any admin Channel, even on another tenant');
  const version=await h.db.query('select version from platform_private.tenants where id=$1',[h.t.id]);
  assert.equal(version.rows[0].version,1);
  const stage=await h.rootCall({action:'platform.root.admin-line.save',tenantId:h.t.id,
   expectedVersion:1,requestId:crypto.randomUUID(),adminChannelId:'2010791619',notificationMode:'disabled',notificationChannelId:null});
  assert.equal(stage.status,200,JSON.stringify(stage.body));
  const stale=await h.rootCall({action:'platform.root.admin-line.save',tenantId:h.t.id,
   expectedVersion:1,requestId:crypto.randomUUID(),adminChannelId:'2010791619',notificationMode:'disabled',notificationChannelId:null});
  assert.equal(stale.status,409);
  assert.equal((await h.db.query('select version from platform_private.tenants where id=$1',[other.id])).rows[0].version,1);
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
test('AC-186: root-admin notification setup preserves independently encrypted legacy member credentials',async()=>{
 const h=await setup();try{
  const {sealCredentials,openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const legacy=await sealCredentials(h.t.id,{channelAccessToken:'synthetic-member-legacy-token-123456',channelSecret:'a'.repeat(32)},key);
  await h.db.query('insert into platform_private.tenant_secrets(tenant_id,envelope) values($1,$2)',[h.t.id,legacy]);
  await h.db.query("update platform_private.tenants set credentials_configured=true,line_config=jsonb_build_object('memberChannelId','2010787602','messagingChannelId','2010123456') where id=$1",[h.t.id]);
  const root=await h.rootCall({action:'platform.root.admin-line.save',tenantId:h.t.id,
   expectedVersion:1,requestId:crypto.randomUUID(),adminChannelId:'2010791619',
   notificationMode:'custom',notificationChannelId:'2010123456',channelAccessToken:token});
  assert.equal(root.status,200,JSON.stringify(root.body));
  const envelope=(await h.db.query('select envelope from platform_private.tenant_secrets where tenant_id=$1',[h.t.id])).rows[0].envelope;
  assert.equal((await openCredentials(h.t.id,envelope,key)).channelAccessToken,'synthetic-member-legacy-token-123456');
  const route=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='admin'",[h.t.id])).rows[0];
  assert.equal((await openCredentials(h.t.id+':booking:notify:admin',route.envelope,key)).channelAccessToken,token);
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTIFICATION-REUSE: root may reuse encrypted admin token only for unchanged verified Channel',async()=>{
 const h=await setup();try{
  const rootSave=async(version,extras={})=>h.rootCall({action:'platform.root.admin-line.save',
   tenantId:h.t.id,expectedVersion:version,requestId:crypto.randomUUID(),
   adminChannelId:'2010791619',notificationMode:'custom',notificationChannelId:'2010123456',
   channelAccessToken:token,...extras});
  const first=await rootSave(1);assert.equal(first.status,200,JSON.stringify(first.body));
  const before=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='admin'",[h.t.id])).rows[0].envelope;
  const reused=await rootSave(2,{channelAccessToken:''});assert.equal(reused.status,200,JSON.stringify(reused.body));
  const after=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='admin'",[h.t.id])).rows[0].envelope;
  assert.deepEqual(after,before);
  assert.equal(JSON.stringify(reused.body).includes(token),false);
  const foreign=await rootSave(3,{notificationChannelId:'2010123457',channelAccessToken:''});
  assert.equal(foreign.status,400);
  assert.equal(foreign.body.error.code,'INVALID_NOTIFICATION_CREDENTIALS');
  const disabled=await rootSave(3,{notificationMode:'disabled',notificationChannelId:null,channelAccessToken:''});
  assert.equal(disabled.status,200,JSON.stringify(disabled.body));
  assert.equal((await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='admin'",[h.t.id])).rows[0].envelope,null);
  const missing=await rootSave(4,{channelAccessToken:''});assert.equal(missing.status,400);
  const fresh=await rootSave(4,{channelAccessToken:'synthetic-reenabled-admin-token-123456789'});
  assert.equal(fresh.status,200,JSON.stringify(fresh.body));
 }finally{await h.db.close();}
});

test('AC-LINE-406..409: root grants outbound-only shared admin Channel without assigning member/webhook ownership',async()=>{
 const h=await setup({beforeWebhookMigration:true});try{
  const fs=require('node:fs'),path=require('node:path');
  const dir=path.resolve(__dirname,'../../supabase/migrations');
  await h.db.exec(fs.readFileSync(path.join(dir,'20261026050904_line_webhook.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(dir,'20261202110000_admin_notification_outbound_shared.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.join(dir,'20261203134000_root_admin_notification_outbound_only.sql'),'utf8'));
  const member=await h.save({feature:'booking',purpose:'member'});
  assert.equal(member.status,200,JSON.stringify(member.body));
  const ownerRow=(await h.db.query("select tenant_id from platform_private.line_channel_owners where channel_id='2010123456'")).rows[0];
  assert.equal(ownerRow.tenant_id,h.t.id);
  const rootConfig=(tenant,version,secret,loginChannelId='2010791619')=>h.rootCall({action:'platform.root.admin-line.save',
   tenantId:tenant.id,expectedVersion:version,requestId:crypto.randomUUID(),
   adminChannelId:loginChannelId,notificationMode:'custom',notificationChannelId:'2010123456',
   channelAccessToken:secret});
  const configuredA=await rootConfig(h.t,2,token);
  assert.equal(configuredA.status,200,JSON.stringify(configuredA.body));
  const b=await h.approve('U'+'3'.repeat(32),'root-shared-notify-b',features);
  const bSecret='synthetic-separate-merchant-admin-token-123456789';
  const configuredB=await rootConfig(b,1,bSecret,'2010791620');
  assert.equal(configuredB.status,200,JSON.stringify(configuredB.body));
  const rows=(await h.db.query("select tenant_id,purpose,outbound_only_shared,envelope from platform_private.module_notification_routes where channel_id='2010123456'")).rows;
  assert.equal(rows.find(x=>x.tenant_id===h.t.id&&x.purpose==='member')?.outbound_only_shared,false);
  assert.equal(rows.find(x=>x.tenant_id===h.t.id&&x.purpose==='admin')?.outbound_only_shared,true);
  assert.equal(rows.find(x=>x.tenant_id===b.id&&x.purpose==='admin')?.outbound_only_shared,true);
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const sealed=rows.find(x=>x.tenant_id===b.id&&x.purpose==='admin').envelope;
  assert.equal((await openCredentials(b.id+':booking:notify:admin',sealed,key)).channelAccessToken,bSecret);
  await assert.rejects(openCredentials(h.t.id+':booking:notify:admin',sealed,key));
  assert.equal((await h.db.query("select tenant_id from platform_private.line_channel_owners where channel_id='2010123456'")).rows[0].tenant_id,h.t.id);
  const denied=await h.call({action:'platform.notifications.save',business:h.t.slug,
   feature:'booking',purpose:'admin',mode:'custom',messagingChannelId:'2010123456',
   channelAccessToken:token,expectedVersion:3,requestId:crypto.randomUUID()});
  assert.equal(denied.status,403);
 }finally{await h.db.close();}
});
