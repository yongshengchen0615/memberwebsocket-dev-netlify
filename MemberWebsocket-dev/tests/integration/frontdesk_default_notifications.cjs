const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const {key}=require('./platform-fixture.cjs');
const ownerA='U'+'2'.repeat(32),ownerB='U'+'3'.repeat(32),staff='U'+'4'.repeat(32);
const userId=c=>'U'+c.repeat(32);
const loginA='2010999999',loginB='2010666666',custom='2010888888',preset='2010777777',rotated='2010555555';

test('default frontdesk: root-only, merchant opt-in, current OA proof, tenant fences, reversible custom selection',async()=>{
 const h=await fixture({beforeWebhookMigration:true});try{
  const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const a=await h.approve(ownerA,'desk-default-a'),b=await h.approve(ownerB,'desk-default-b');
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
   '20261119230000_frontdesk_staff_delete.sql','20261121180000_frontdesk_review_history.sql',
   '20261126210000_frontdesk_notification_preferences.sql'])await h.db.exec(migration(name));
  const rejection=migration('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(rejection.slice(rejection.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),rejection.indexOf('-- Add nullable snapshots')));
  for(const name of ['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
   '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql',
   '20261204184200_frontdesk_shared_legacy_fallback_guard.sql'])await h.db.exec(migration(name));
  await h.db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb where id in ($1,$2)`,[a.id,b.id]);
  const users={root:h.root,a:ownerA,b:ownerB},profile={userId:staff,displayName:'同一 LINE 人員'};
  let providerSubject=staff;
  const provider=[];
  const fetchImpl=async(url,params)=>{
   const header=new Headers(params?.headers).get('Authorization');
   const token=params?.body instanceof URLSearchParams?params.body.get('access_token'):String(header||'').slice(7);
   const ch=token.split(':').at(-1);
   provider.push({url,ch});
   const payload=url.endsWith('/verify')?{client_id:ch,expires_in:3600}:url.endsWith('/bot/info')
     ?{basicId:'@'+ch,userId:'U'+(ch===preset?'a':ch===rotated?'b':'c').repeat(32)}:{...profile,userId:providerSubject};
   return new Response(JSON.stringify(payload));
  };
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
  const shared={db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,fetchImpl};
  const identity=async token=>({lineUserId:users[token],issuedAtMs:Date.now()});
  const admin=createPlatformHandler({...shared,verifyIdentity:identity,verifyApplicantIdentity:identity});
  const desk=createFrontdeskHandler({...shared,verifyIdentity:async(_token,channel)=>({lineUserId:staff,displayName:'LINE 人員',issuedAtMs:Date.now(),channel})});
  const call=async(handler,token,business,action,body={})=>{
   const r=await handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({idToken:token,...(business?{business}:{}),action,...body})}));
   const payload=await r.json();return {status:r.status,payload};
  };
  const ok=r=>{assert.equal(r.status,200,JSON.stringify(r)+' '+h.rpc.lastError?.message);return r.payload.data;};
  const rootSave=(login,channel,version,enabled=true)=>call(admin,login,null,'platform.root.default-frontdesk.save',{
    enabled,messagingChannelId:channel,expectedVersion:version,requestId:crypto.randomUUID(),
    channelAccessToken:enabled?'synthetic-valid-token-root:'+channel:'',
  });
  const merchant=(login,t,action,body)=>call(admin,login,t.slug,action,body);
  const own=(login,t,channel,messaging,version,withToken)=>merchant(login,t,'platform.frontdesk.settings.save',{
   expectedVersion:version,requestId:crypto.randomUUID(),channelAccessToken:withToken?'synthetic-valid-token-own:'+messaging:'',
   settings:{enabled:true,loginChannelId:channel,liffId:channel+'-desk',messagingChannelId:messaging,notificationSource:'custom'},
  });
  const choose=(login,t,channel,version)=>merchant(login,t,'platform.frontdesk.settings.save',{
   expectedVersion:version,requestId:crypto.randomUUID(),channelAccessToken:'',
   settings:{enabled:true,loginChannelId:channel,liffId:channel+'-desk',notificationSource:'default'},
  });
  const fromDesk=(t,action)=>call(desk,'staff',t.slug,action);
  const sql=async(name,args)=>(await h.db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args)).rows[0].result;
  assert.equal((await rootSave('a',preset,1)).status,403);
  assert.equal(provider.length,0);
  assert.equal((await choose('a',a,loginA,1)).payload.error.code,'FRONTDESK_DEFAULT_NOT_CONFIGURED');
  const rootResult=ok(await rootSave('root',preset,1));assert.equal(rootResult.oaId,'@'+preset);
  assert.equal(Object.hasOwn(rootResult,'envelope'),false);
  const original=ok(await own('a',a,loginA,custom,1,true));
  const enroll=ok(await fromDesk(a,'frontdesk.apply'));
  const approved=ok(await merchant('a',a,'platform.frontdesk.staff.save',{
   requestId:crypto.randomUUID(),expectedVersion:enroll.staff.version,staffId:enroll.staff.id,
   status:'approved',permissionMode:'review',allowNotificationToggle:true,
  }));
  const oldEnvelope=(await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='frontdesk'",[a.id])).rows[0].envelope;
  assert.equal(approved.version,original.version);
  const selected=ok(await choose('a',a,loginA,approved.version));
  assert.equal(selected.notificationSource.mode,'default');
  assert.equal(selected.frontdesk.loginChannelId,loginA);
  assert.equal(selected.staff[0].permissionMode,'review');assert.equal(selected.staff[0].status,'approved');
  assert.deepEqual((await h.db.query("select envelope from platform_private.module_notification_routes where tenant_id=$1 and purpose='frontdesk'",[a.id])).rows[0].envelope,oldEnvelope);
  assert.equal((await sql('platform_notification_credentials',[a.id,'booking'])).frontdesk,undefined,
   'legacy dispatch cannot read stale own token while the default is selected');
  assert.equal((await sql('platform_frontdesk_delivery',[a.id,staff])).allowed,false,
   'legacy dispatch cannot authorize a token cached before the switch');
  assert.equal((await choose('a',b,loginB,1)).status,403);
  assert.equal(ok(await merchant('b',b,'platform.frontdesk.get')).notificationSource.mode,'custom');
  assert.equal(ok(await fromDesk(a,'frontdesk.bootstrap')).staff.notificationVerified,false);
  assert.equal(ok(await fromDesk(a,'frontdesk.public')).frontdesk.oaId,'@'+preset);
  providerSubject='U'+'5'.repeat(32);
  assert.equal((await fromDesk(a,'frontdesk.apply')).payload.error.code,'FRONTDESK_OA_REQUIRED');
  providerSubject=staff;
  assert.equal(ok(await fromDesk(a,'frontdesk.apply')).staff.notificationVerified,true);
  assert.equal(provider.at(-1).ch,preset);
  assert.equal(ok(await fromDesk(a,'frontdesk.bootstrap')).staff.notificationVerified,true);

  // An actual merchant-local booking creates outbox rows. For this test the
  // dispatcher lease is represented by the existing claimed-column contract.
  const s=a.runtime_schema,q=async(text,args=[])=>(await h.db.query(text.replaceAll('S.',s+'.'),args)).rows;
  await q("update S.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
  const m=(await q("insert into S.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)values($1,'FD-M','ABCD123456','active','active',true)returning id",['U'+'6'.repeat(32)]))[0].id;
  await q('update S.members set is_test_account=false where id=$1',[m]);
  await q("insert into S.booking_service_types(name)values('FD')");
  const svc=(await q("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)values('FD service',30,100,'FD',$1)returning id",[ownerA]))[0].id;
  const bid=(await q('select (S.create_group_booking_request_v2($1,$2,current_date+3,\'10:00\',$3,\'\')).id id',['FD-'+crypto.randomUUID(),m,[{technicianId:null,items:[{serviceId:svc,quantity:1}]}]]))[0].id;
  const job=(await q("update S.notice_outbox set status='sending',attempt_count=1 where booking_id=$1 and channel='frontdesk' returning id",[bid]))[0].id;
  const delivery=await sql('platform_frontdesk_notification_claim_route',[a.id,staff,job,1]);
  assert.equal(delivery.allowed,true);assert.equal(delivery.mode,'default');assert.ok(delivery.envelope);
  assert.equal((await sql('platform_frontdesk_notification_claim_route',[b.id,staff,job,1])).allowed,false);
  const rotate=ok(await rootSave('root',rotated,rootResult.version));
  assert.equal(rotate.oaId,'@'+rotated);
  assert.equal((await sql('platform_frontdesk_notification_claim_route',[a.id,staff,job,1])).allowed,false);
  assert.equal(ok(await fromDesk(a,'frontdesk.apply')).staff.notificationVerified,true);
  assert.equal((await sql('platform_frontdesk_notification_claim_route',[a.id,staff,job,1])).allowed,false,'old job never forwarded to new root OA');
  const returnCustom=ok(await own('a',a,loginA,custom,selected.version,false));
  assert.equal(returnCustom.notificationSource.mode,'custom');
  assert.deepEqual((await sql('platform_notification_credentials',[a.id,'booking'])).frontdesk.envelope,oldEnvelope,
   'explicit return to custom still uses a valid existing token');
  assert.equal(returnCustom.staff[0].permissionMode,'review');
  assert.equal(ok(await fromDesk(a,'frontdesk.bootstrap')).staff.notificationVerified,false);
  assert.equal(ok(await fromDesk(a,'frontdesk.apply')).staff.notificationVerified,true);
  assert.equal(provider.at(-1).ch,custom);
 }finally{await h.db.close();}
});
test('merchant notification selector hides and never submits a Token in default mode',async()=>{
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<main id="root"></main>',{url:'https://fixture.test/',runScripts:'outside-only'});
 const w=dom.window,root=w.document.querySelector('#root'),writes=[];
 const config={version:3,frontdesk:{enabled:true,loginChannelId:loginA,liffId:loginA+'-desk',messagingChannelId:custom},
  notificationSource:{mode:'custom',enabled:true,defaultAvailable:true,defaultOaId:'@'+preset},staff:[]};
 try{
  w.confirm=()=>true;
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-conflict-cadence.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
  w.FrontdeskSettings.mount({root,business:'desk-default-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.get')return config;
   assert.equal(action,'platform.frontdesk.settings.save');writes.push(body);
   return {...config,notificationSource:{...config.notificationSource,mode:body.settings.notificationSource}};
  }});
  const details=root.querySelector('details');details.open=true;details.dispatchEvent(new w.Event('toggle'));
  await new Promise(resolve=>setImmediate(resolve));
  const form=root.querySelector('.frontdesk-config-form');
  form.elements.channelAccessToken.value='never-send-this-custom-token';
  form.elements.notificationSource.value='default';
  form.elements.notificationSource.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(form.querySelector('.frontdesk-notification-card .business-line-fields').hidden,true);
  assert.equal(form.elements.channelAccessToken.value,'');
  assert.equal(form.elements.channelAccessToken.required,false);
  form.dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,1);
  assert.equal(writes[0].settings.notificationSource,'default');
  assert.equal(writes[0].channelAccessToken,'');assert.equal(writes[0].settings.liffId,loginA+'-desk');
  assert.doesNotMatch(root.textContent,/never-send-this-custom-token/);
 }finally{w.FrontdeskSettings?.clear(root);w.close();}
});
test('merchant OA grant: source owner only, target-only selection, no data or secret sharing, revoke or rotate fails closed',async()=>{
 const h=await fixture({beforeWebhookMigration:true});try{
  const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const ownerC='U'+'5'.repeat(32),owners={a:ownerA,b:ownerB,c:ownerC};
  const a=await h.approve(ownerA,'source-desk-oa'),b=await h.approve(ownerB,'receiver-desk-oa'),c=await h.approve(ownerC,'outside-desk-oa');
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
   '20261119230000_frontdesk_staff_delete.sql','20261121180000_frontdesk_review_history.sql','20261126210000_frontdesk_notification_preferences.sql'])
   await h.db.exec(migration(name));
  const rejection=migration('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(rejection.slice(rejection.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),rejection.indexOf('-- Add nullable snapshots')));
  for(const name of ['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
   '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql',
   '20261204184000_merchant_share_frontdesk_oa.sql','20261204184200_frontdesk_shared_legacy_fallback_guard.sql'])await h.db.exec(migration(name));
  await h.db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb where id in ($1,$2,$3)`,[a.id,b.id,c.id]);

  const provider=[];
  const fetchImpl=async(url,params)=>{
   const token=params?.body instanceof URLSearchParams?params.body.get('access_token'):String(new Headers(params.headers).get('Authorization')||'').slice(7);
   const ch=token.split(':').at(-1);provider.push({url,ch});
   const data=url.endsWith('/verify')?{client_id:ch,expires_in:3600}:url.endsWith('/bot/info')
    ?{basicId:'@'+ch,userId:'U'+'b'.repeat(32)}:{userId:staff,displayName:'合成測試櫃檯'};
   return new Response(JSON.stringify(data));
  };
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
  const common={db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,fetchImpl};
  const identity=async token=>({lineUserId:owners[token],issuedAtMs:Date.now()});
  const admin=createPlatformHandler({...common,verifyIdentity:identity,verifyApplicantIdentity:identity});
  const desk=createFrontdeskHandler({...common,verifyIdentity:async()=>({lineUserId:staff,displayName:'同店櫃檯',issuedAtMs:Date.now()})});
  const call=async(handler,idToken,t,action,body={})=>{
   const response=await handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({idToken,business:t.slug,action,...body})}));
   return{status:response.status,body:await response.json()};
  };
  const ok=r=>{assert.equal(r.status,200,JSON.stringify(r)+' '+h.rpc.lastError?.message);return r.body.data;};
  const own=(version,channel=custom)=>call(admin,'a',a,'platform.frontdesk.settings.save',{
   expectedVersion:version,requestId:crypto.randomUUID(),channelAccessToken:'merchant-specific-synthetic-token:'+channel,
   settings:{enabled:true,loginChannelId:loginA,liffId:loginA+'-desk',notificationSource:'custom',messagingChannelId:channel},
  });
  const grant=(actor,source,recipientSlug,active=true)=>call(admin,actor,source,'platform.frontdesk.notification-share.save',
   {recipientSlug,active,requestId:crypto.randomUUID()});
  const opt=(actor,t,source,version)=>call(admin,actor,t,'platform.frontdesk.settings.save',{
   expectedVersion:version,requestId:crypto.randomUUID(),channelAccessToken:'',
   settings:{enabled:true,loginChannelId:loginB,liffId:loginB+'-desk',notificationSource:'borrowed',sourceTenantId:source},
  });
  const get=(actor,t)=>call(admin,actor,t,'platform.frontdesk.get');
  const deskCall=(t,act)=>call(desk,'staff',t,act);
  const route=async t=>(await h.db.query('select public.platform_frontdesk_notification_route($1) result',[t.id])).rows[0].result;
  let aCfg=ok(await own(1));
  const ownRecipientChannel='2010444444';
  const priorB=ok(await call(admin,'b',b,'platform.frontdesk.settings.save',{
   expectedVersion:1,requestId:crypto.randomUUID(),channelAccessToken:'merchant-specific-synthetic-token:'+ownRecipientChannel,
   settings:{enabled:true,loginChannelId:loginB,liffId:loginB+'-desk',notificationSource:'custom',messagingChannelId:ownRecipientChannel},
  }));
  assert.ok((await h.db.query("select public.platform_notification_credentials($1,'booking') result",[b.id])).rows[0].result.frontdesk.envelope);
  assert.equal((await grant('b',a,b.slug)).status,403);
  assert.equal((await opt('b',b,a.id,priorB.version)).status,409);
  assert.equal((await grant('a',a,a.slug)).status,409);
  const offered=ok(await grant('a',a,b.slug));
  assert.equal(offered.notificationSource.outgoingShares.length,1);
  assert.equal((await opt('c',c,a.id,1)).status,409);
  assert.equal(ok(await get('c',c)).notificationSource.offeredShares.length,0);
  const offeredB=ok(await get('b',b));
  assert.deepEqual(offeredB.notificationSource.offeredShares,[{sourceTenantId:a.id,sourceName:a.name,oaId:'@'+custom}]);
  assert.doesNotMatch(JSON.stringify(offeredB),/envelope|merchant-specific-synthetic-token/);
  const bCfg=ok(await opt('b',b,a.id,offeredB.version));
  assert.equal(bCfg.frontdesk.loginChannelId,loginB);
  assert.equal(bCfg.notificationSource.mode,'borrowed');
  assert.equal((await h.db.query("select public.platform_notification_credentials($1,'booking') result",[b.id])).rows[0].result.frontdesk,undefined);
  assert.equal((await grant('b',b,c.slug)).status,409,'recipient cannot relay a borrowed OAuth credential');
  const joined=ok(await deskCall(b,'frontdesk.apply'));
  assert.equal(joined.staff.status,'pending');
  assert.equal(provider.at(-1).ch,custom,'provider proof decrypted source tenant credential, not recipient fallback');
  assert.equal(ok(await get('a',a)).staff.length,0,'recipient application never copied to source');
  const accepted=ok(await call(admin,'b',b,'platform.frontdesk.staff.save',{
   expectedVersion:joined.staff.version,requestId:crypto.randomUUID(),staffId:joined.staff.id,
   status:'approved',permissionMode:'notify_only',
  }));
  assert.equal(accepted.staff[0].status,'approved');
  const schema=b.runtime_schema,q=async(text,args=[])=>(await h.db.query(text.replaceAll('S.',schema+'.'),args)).rows;
  await q("update S.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
  const member=(await q("insert into S.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)values($1,'FDA-M','ABCD654321','active','active',true)returning id",['U'+'6'.repeat(32)]))[0].id;
  await q('update S.members set is_test_account=false where id=$1',[member]);
  await q("insert into S.booking_service_types(name)values('FDA')");
  const service=(await q("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)values('FDA service',30,100,'FDA',$1)returning id",[ownerB]))[0].id;
  const booking=(await q("select (S.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'')).id id",
   ['FDA-'+crypto.randomUUID(),member,[{technicianId:null,items:[{serviceId:service,quantity:1}]}]]))[0].id;
  const job=(await q("update S.notice_outbox set status='sending',attempt_count=1 where booking_id=$1 and channel='frontdesk' returning id",[booking]))[0].id;
  const claim=async t=>(await h.db.query('select public.platform_frontdesk_notification_claim_route($1,$2,$3,$4) result',[t.id,staff,job,1])).rows[0].result;
  const eligible=await claim(b);
  assert.equal(eligible.allowed,true);assert.equal(eligible.mode,'borrowed');assert.equal(eligible.credentialTenantId,a.id);
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[b.id,staff])).rows[0].result.allowed,false);
  assert.equal((await claim(a)).allowed,false,'source cannot take a recipient tenant outbox lease');
  const actual=await route(b);
  assert.equal(actual.credentialTenantId,a.id);
  assert.equal(actual.mode,'borrowed');
  const rotatedConfig=ok(await own(aCfg.version,rotated));aCfg=rotatedConfig;
  const newRoute=await route(b);
  assert.notEqual(actual.key,newRoute.key);
  assert.equal((await claim(b)).allowed,false,'source rotation stops old outbox eligibility');
  assert.equal(ok(await deskCall(b,'frontdesk.bootstrap')).staff.notificationVerified,false);
  assert.equal(ok(await deskCall(b,'frontdesk.apply')).staff.notificationVerified,true);
  assert.equal(provider.at(-1).ch,rotated);
  ok(await grant('a',a,b.slug,false));
  const revoked=await route(b);assert.equal(revoked.enabled,false);
  assert.equal(revoked.mode,'borrowed');assert.equal(Object.hasOwn(revoked,'envelope'),false);
  assert.equal(ok(await deskCall(b,'frontdesk.bootstrap')).staff.notificationVerified,false);
  assert.notEqual((await deskCall(b,'frontdesk.apply')).status,200);
  assert.equal(ok(await get('b',b)).notificationSource.offeredShares.length,0);
  ok(await grant('a',a,b.slug));
  assert.notEqual((await route(b)).key,newRoute.key,'revoked grant cannot reuse old proof even after re-granting');
  assert.equal(ok(await deskCall(b,'frontdesk.bootstrap')).staff.notificationVerified,false);
 }finally{await h.db.close();}
});

test('borrowed selector submits only offered source ID and preserves own Login fields',async()=>{
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<main id="root"></main>',{url:'https://fixture.test/',runScripts:'outside-only'});
 const w=dom.window,root=w.document.querySelector('#root'),writes=[];
 const sourceId=crypto.randomUUID();
 const config={version:3,frontdesk:{enabled:true,loginChannelId:loginB,liffId:loginB+'-desk',messagingChannelId:custom},
  notificationSource:{mode:'custom',enabled:true,defaultAvailable:true,canShare:false,
   offeredShares:[{sourceTenantId:sourceId,sourceName:'已授權來源商家',oaId:'@source'}]},staff:[]};
 try{
  w.confirm=()=>true;
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-conflict-cadence.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
  w.FrontdeskSettings.mount({root,business:'receiver-desk-oa',request:async(action,body)=>{
   if(action==='platform.frontdesk.get')return config;
   assert.equal(action,'platform.frontdesk.settings.save');writes.push(body);
   return {...config,notificationSource:{...config.notificationSource,mode:'borrowed',borrowedSourceTenantId:sourceId,
     borrowedSourceName:'已授權來源商家',borrowedOaId:'@source'}};
  }});
  const details=root.querySelector('details');details.open=true;details.dispatchEvent(new w.Event('toggle'));
  await new Promise(resolve=>setImmediate(resolve));
  const form=root.querySelector('.frontdesk-config-form');
  assert.equal(root.querySelector('.frontdesk-share-form'),null,'recipient may not share an offered OA onward');
  form.elements.notificationSource.value='borrowed:'+sourceId;
  form.elements.notificationSource.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(form.querySelector('.frontdesk-notification-card .business-line-fields').hidden,true);
  form.dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,1);
  assert.equal(writes[0].settings.notificationSource,'borrowed');
  assert.equal(writes[0].settings.sourceTenantId,sourceId);
  assert.equal(writes[0].settings.loginChannelId,loginB);
  assert.equal(writes[0].channelAccessToken,'');
  assert.match(root.querySelector('.frontdesk-notification-card').textContent,/@source/);
 }finally{w.FrontdeskSettings?.clear(root);w.close();}
});

test('shared operations notices: same-subject proof, route rotation, current lease, local dedupe and merchant consent',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const a=await h.approve(ownerA,'shared-desk-notice-a'),b=await h.approve(ownerB,'shared-desk-notice-b'),s=a.runtime_schema;
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
   '20261119230000_frontdesk_staff_delete.sql','20261121180000_frontdesk_review_history.sql',
   '20261126210000_frontdesk_notification_preferences.sql'])await h.db.exec(migration(name));
  const defaults=migration('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(defaults.slice(defaults.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),defaults.indexOf('-- Add nullable snapshots')));
  for(const name of ['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
   '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql',
   '20261204184000_merchant_share_frontdesk_oa.sql','20261204184200_frontdesk_shared_legacy_fallback_guard.sql',
   '20261204190000_shared_frontdesk_operations_foundation.sql','20261204192000_shared_frontdesk_notice_routing.sql','20261205103000_merchant_shared_frontdesk_source.sql','20261205152700_frontdesk_operator_shared_source_choice.sql'])await h.db.exec(migration(name));
  // The same previously-deployed edit lease patch selects the exact event key.
  // Only the pending path is exercised by this fixture.
  const claimSource=(await h.db.query(`select pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure) def`)).rows[0].def;
  await h.db.exec(claimSource.replace(';j record;v record;',';j record;v record;v_edit boolean;')
   .replace('select booking_id,recipient,created_at,message_text from','select booking_id,recipient,created_at,message_text,event_key from')
   .replace(' if j.booking_id is null',' if j.event_key is null or j.booking_id is null'));
  await h.db.exec(migration('20261205161200_shared_frontdesk_review_notice_parity.sql'));
  await h.db.exec(migration('20261205162200_shared_frontdesk_display_name.sql'));
  for(const [t,channel] of [[a,loginA],[b,loginB]]){
   await h.db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb,
    module_line=jsonb_build_object('booking',jsonb_build_object('frontdesk',
    jsonb_build_object('enabled',true,'loginChannelId',$2::text,'liffId',$2::text||'-local','oaId','@local','revision',1))) where id=$1`,[t.id,channel]);
  }
  const envelope={version:1,iv:'a'.repeat(16),data:'b'.repeat(48)};
  await h.db.query(`insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
   values($1,'booking','frontdesk','custom',$2,$3,now())`,[a.id,custom,envelope]);
  const sharedLogin='2010123456';
  await h.db.query("update platform_private.shared_frontdesk_portal set enabled=true,login_channel_id=$1,liff_id=$1||'-shared' where singleton",[sharedLogin]);
  const staffRow=(await h.db.query(`insert into platform_private.shared_frontdesk_staff(login_channel_id,identity_generation,line_user_id,display_name,status)
    values($1,1,$2,'Shared staff','approved') returning id`,[sharedLogin,staff])).rows[0].id;
  await h.db.query("insert into platform_private.shared_frontdesk_stores(tenant_id,enabled,allow_notify) values($1,true,true)",[a.id]);
  await h.db.query("insert into platform_private.shared_frontdesk_merchant_consents(tenant_id,enabled) values($1,true)",[a.id]);
  await h.db.query("insert into platform_private.shared_frontdesk_grants(tenant_id,staff_id,can_notify) values($1,$2,true)",[a.id,staffRow]);
  const args=(slug=a.slug)=>({p_slug:slug,p_actor:staff,p_channel_id:sharedLogin,p_issuer:'https://access.line.me',p_issued_at:new Date().toISOString()});
  const route=(slug)=>h.rpc('platform_shared_frontdesk_notification_route',args(slug));
  const verify=(source,actor=staff)=>h.rpc('platform_shared_frontdesk_notification_verify',{...args(),p_source_key:source,p_profile_user_id:actor});
  const claim=(id,tenant=a,attempt=1)=>h.rpc('platform_shared_frontdesk_notice_delivery',{p_tenant_id:tenant.id,p_id:id,p_attempt:attempt});
  const r=await route();
  assert.equal(r.error,null);assert.equal(r.data.mode,'custom');assert.equal(r.data.recipientId,staff);
  assert.match((await route(b.slug)).error.message,/STORE_FORBIDDEN/);
  assert.match((await verify(r.data.key,ownerA)).error.message,/OA_REQUIRED/);
  await h.db.exec(`update ${s}.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00';
    insert into ${s}.booking_service_types(name) values('FD')`);
  const member=(await h.db.query(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,'FD-N','ABCD123456','active','active',true) returning id`,['U'+'9'.repeat(32)])).rows[0].id;
  await h.db.query(`update ${s}.members set is_test_account=false where id=$1`,[member]);
  const service=(await h.db.query(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('private-service',30,100,'FD',$1) returning id`,[ownerA])).rows[0].id;
  const make=async()=>(await h.db.query(`select (${s}.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'PRIVATE_NOTE')).id id`,
    ['FD-SHARED-'+crypto.randomUUID(),member,[{technicianId:null,items:[{serviceId:service,quantity:1}]}]])).rows[0].id;
  const outbox=async id=>(await h.db.query(`select * from ${s}.notice_outbox where booking_id=$1 and channel='shared_frontdesk'`,[id])).rows;
  assert.deepEqual(await outbox(await make()),[],'an assignment alone must not send notifications');
  assert.deepEqual((await verify(r.data.key)).data,{verified:true});
  const booking=await make(),jobs=await outbox(booking);
  assert.equal(jobs.length,1);assert.equal(jobs[0].recipient,staff);assert.equal(jobs[0].message_text,'櫃檯預約通知');
  const id=jobs[0].id;
  assert.equal((await claim(id)).data,null,'not claimed yet');
  await h.db.query(`update ${s}.notice_config set enabled=true`);
  const claimed=(await h.db.query(`select * from ${s}.claim_booking_notifications(20)`)).rows.find(row=>row.id===id);
  assert.equal(claimed?.channel,'shared_frontdesk','existing durable claim accepts the distinct purpose');
  assert.equal(claimed?.attempt_count,1);
  const result=await claim(id);
  assert.equal(result.error,null);
  assert.deepEqual(result.data,{recipientId:staff,liffId:sharedLogin+'-shared',business:a.slug,mode:'custom',envelope,credentialTenantId:null,reviewMessage:null});
  assert.equal((await claim(id,b)).data,null);
  assert.equal((await claim(id,a,2)).data,null);
  await h.db.query(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status)
    values($1,$2,$3,'Local staff',now(),'approved')`,[a.id,loginA,staff]);
  assert.equal((await claim(id)).data,null,'current independently authorized local delivery suppresses a second message');
  assert.deepEqual(await outbox(await make()),[],'local staff must not create both recipient jobs');
  await h.db.query('delete from platform_private.frontdesk_staff where tenant_id=$1 and line_user_id=$2',[a.id,staff]);
  await h.db.query("update platform_private.shared_frontdesk_merchant_consents set enabled=false,access_revoked_before=clock_timestamp() where tenant_id=$1",[a.id]);
  assert.equal((await claim(id)).data,null);
  assert.match((await verify(r.data.key)).error.message,/STORE_FORBIDDEN/);
  await h.db.query("update platform_private.shared_frontdesk_merchant_consents set enabled=true where tenant_id=$1",[a.id]);
  assert.equal((await claim(id)).data,null,'re-enable must not backfill an old notice');
  await h.db.query('update platform_private.module_notification_routes set envelope=$2 where tenant_id=$1 and purpose=\'frontdesk\'',[a.id,{...envelope,data:'c'.repeat(48)}]);
  assert.match((await verify(r.data.key)).error.message,/OA_STALE/);
  assert.equal((await claim(id)).data,null,'old proof cannot route to a rotated OA');
  const nextRoute=(await route()).data;
  assert.notEqual(nextRoute.key,r.data.key);
  assert.deepEqual((await verify(nextRoute.key)).data,{verified:true});
  assert.equal((await claim(id)).data,null,'new proof only applies to future queue events');
  // Tenant-owned custom, root default, and allowed borrowed sources all route
  // through the same explicit proof contract, with original credential scope.
  await h.db.query(`update platform_private.default_frontdesk_notification set enabled=true,channel_id=$1,
    oa_id='@default',bot_user_id=$2,envelope=$3 where singleton`,[preset,ownerA,envelope]);
  await h.db.query(`insert into platform_private.frontdesk_notification_source(tenant_id,mode,version) values($1,'default',1)`,[a.id]);
  const rootRoute=(await route()).data;
  assert.equal(rootRoute.mode,'default');assert.notEqual(rootRoute.key,nextRoute.key);
  await h.db.query(`insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
   values($1,'booking','frontdesk','custom',$2,$3,now())`,[b.id,rotated,envelope]);
  await h.db.query(`insert into platform_private.frontdesk_notification_shares(source_tenant_id,recipient_tenant_id) values($1,$2)`,[b.id,a.id]);
  await h.db.query("update platform_private.frontdesk_notification_source set mode='borrowed',source_tenant_id=$2 where tenant_id=$1",[a.id,b.id]);
  const borrowed=(await route()).data;
  assert.equal(borrowed.mode,'borrowed');assert.equal(borrowed.credentialTenantId,b.id);
  await h.db.query('update platform_private.frontdesk_notification_shares set active=false where source_tenant_id=$1 and recipient_tenant_id=$2',[b.id,a.id]);
  assert.deepEqual((await route()).data,{enabled:false});

  // A different, opt-in flow shares A's existing entrance and verified A
  // recipients, but tests the actual B booking trigger and B delivery lease.
  await h.db.query("update platform_private.frontdesk_notification_source set mode='custom',source_tenant_id=null where tenant_id=$1",[a.id]);
  const source=(action,body={},actor=h.root)=>h.rpc('platform_root_merchant_frontdesk_shared_source',{
   p_actor:actor,p_action:action,p_body:body,
  });
  const choice=(tenant,actor,enabled=null,version=null)=>h.rpc('platform_merchant_frontdesk_shared_choice',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:new Date(Date.now()+300).toISOString(),
   p_action:enabled===null?'get':'save',p_enabled:enabled,p_source_version:version,
  });
  assert.match((await source('get',{},ownerA)).error.message,/ROOT_REQUIRED/);
  const setup={tenantId:a.id,expectedVersion:(await source('get')).data.version,requestId:crypto.randomUUID()};
  const selected=(await source('save',setup)).data;
  assert.ok(selected.version);
  assert.deepEqual((await source('save',setup)).data,selected,'root retry is idempotent');
  assert.doesNotMatch(JSON.stringify((await source('get')).data),/envelope|loginChannelId/,'management response contains no credentials');
  assert.equal((await choice(a,ownerA)).data.isSource,true);
  assert.match((await choice(a,ownerA,true,selected.version)).error.message,/SHARED_FRONTDESK_SELF/);
  await assert.rejects(h.db.query("update platform_private.frontdesk_notification_source set mode='default' where tenant_id=$1",[a.id]),/SHARED_FRONTDESK_SELF/);
  assert.match((await choice(b,ownerA,true,selected.version)).error.message,/BUSINESS_FORBIDDEN/);
  assert.match((await choice(b,ownerB,true,selected.version)).error.message,/SOURCE_NOT_READY/);
  assert.equal((await choice(b,ownerB)).data.active,false);
  const providerStaff=userId('7');
  const localStaff=(await h.db.query(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status)
    values($1,$2,$3,'Source approved staff',clock_timestamp(),'approved') returning id`,[a.id,loginA,providerStaff])).rows[0].id;
  const localKey=(await h.db.query("select platform_private.frontdesk_effective_notification(t)->>'key' key from platform_private.tenants t where id=$1",[a.id])).rows[0].key;
  await h.db.query('insert into platform_private.frontdesk_notification_proofs(staff_id,source_key) values($1,$2)',[localStaff,localKey]);
  const z=b.runtime_schema;
  const retainedB=userId('6');
  await h.db.query(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status)
    values($1,$2,$3,'B local staff',clock_timestamp(),'approved')`,[b.id,loginB,retainedB]);
  await h.db.query(`insert into ${z}.frontdesk_notice_recipients(line_user_id) values($1)`,[retainedB]);
  await h.db.exec(`update ${z}.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00';
    insert into ${z}.booking_service_types(name) values('FD')`);
  const bMember=(await h.db.query(`insert into ${z}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,'FD-B','ABCD543216','active','active',true) returning id`,[userId('8')])).rows[0].id;
  await h.db.query(`update ${z}.members set is_test_account=false where id=$1`,[bMember]);
  const bService=(await h.db.query(`insert into ${z}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('private B service',30,100,'FD',$1) returning id`,[ownerB])).rows[0].id;
  const bookB=async(days)=>(await h.db.query(`select (${z}.create_group_booking_request_v2($1,$2,current_date+$3::int,'10:00',$4,'Private B note')).id id`,
    ['MERCHANT-SHARED-'+crypto.randomUUID(),bMember,days,[{technicianId:null,items:[{serviceId:bService,quantity:1}]}]])).rows[0].id;
  const queuedB=async id=>(await h.db.query(`select * from ${z}.notice_outbox where booking_id=$1 and channel='shared_frontdesk'`,[id])).rows;
  const beforeOpt=await bookB(4);
  assert.deepEqual(await queuedB(beforeOpt),[],'root selection alone does not forward B notices');
  const localQueue=async id=>(await h.db.query(`select recipient,status,last_error from ${z}.notice_outbox
    where booking_id=$1 and channel='frontdesk'`,[id])).rows;
  assert.deepEqual(await localQueue(beforeOpt),[{recipient:retainedB,status:'pending',last_error:null}]);
  assert.match((await choice(b,ownerB,true,selected.version-1)).error.message,/PLATFORM_CONFLICT/);
  const delegate=userId('5');
  const grant=async (tenant,features,state='active')=>h.db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,display_name,role,state,feature_grants)
    values($1,$2,'櫃檯設定操作員','operator_admin',$3,$4)
    on conflict(tenant_id,login_line_user_id) do update set state=excluded.state,feature_grants=excluded.feature_grants`,
    [tenant.id,delegate,state,features]);
  for(const [flags,state] of [[{booking:true},'active'],[{frontdesk:true},'active'],[{booking:true,frontdesk:true},'pending']]){
   await grant(b,flags,state);
   assert.ok((await choice(b,delegate)).error,'partial or inactive grant must not read a choice');
   assert.ok((await choice(b,delegate,true,selected.version)).error,'partial or inactive grant must not write a choice');
  }
  await grant(b,{booking:true,frontdesk:true});
  assert.match((await source('get',{},delegate)).error.message,/ROOT_REQUIRED/);
  assert.ok((await choice(a,delegate)).error,'grant is scoped to the receiving shop');
  assert.deepEqual((await choice(b,delegate)).data,(await choice(b,ownerB)).data);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const platform=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,
   verifyApplicantIdentity:async()=>({lineUserId:delegate,issuedAtMs:Date.now()}),
   fetchImpl:()=>assert.fail('selecting an existing source does not send LINE'),
   encryptionKey:()=>assert.fail('selecting an existing source does not reveal credentials')});
  const viaEdge=async(business,operation,extra={})=>{
   const response=await platform(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({business,idToken:'delegated',action:'platform.frontdesk.shared-ops.source.'+operation,...extra})}));
   return {status:response.status,...await response.json()};
  };
  assert.equal((await viaEdge(a.slug,'get')).status,403);
  assert.equal((await viaEdge(b.slug,'save',{enabled:true,sourceVersion:selected.version,displayNameVersion:0})).status,400);
  const accepted=await viaEdge(b.slug,'save',{enabled:true,sourceVersion:selected.version,displayNameVersion:0,displayName:'分店顯示名稱',tenantId:a.id});
  assert.equal(accepted.status,200,JSON.stringify(accepted));
  const opted=accepted.data;
  assert.equal(opted.active,true);
  assert.equal(opted.liffId,loginA+'-local');
  assert.equal(opted.business,a.slug);
  assert.equal(opted.envelope,undefined);
  assert.equal(opted.displayName,'分店顯示名稱');
  assert.ok(opted.displayNameVersion>0);
  assert.equal((await viaEdge(b.slug,'save',{enabled:true,sourceVersion:selected.version,displayNameVersion:0,displayName:'過期名稱'})).status,409);
  const official=(await h.db.query('select name from platform_private.tenants where id=$1',[b.id])).rows[0].name;
  assert.equal(official,b.name);
  const bId=await bookB(5);
  const bJobs=await queuedB(bId);
  assert.equal(bJobs.length,1);assert.equal(bJobs[0].recipient,providerStaff);
  await h.db.query(`update ${z}.notice_outbox set status='sending',attempt_count=1 where id=$1`,[bJobs[0].id]);
  const bDelivery=await claim(bJobs[0].id,b);
  assert.equal(bDelivery.error,null);
  assert.equal(bDelivery.data.credentialTenantId,a.id);
  assert.equal(bDelivery.data.bookingBusinessName,'分店顯示名稱');
  assert.equal(bDelivery.data.business,a.slug);
  assert.doesNotMatch(JSON.stringify(bDelivery.data),/Private B|bookingId|memberId/);
  assert.equal(bDelivery.data.reviewTargetBusiness,null,'notify-only source staff do not receive B booking data');
  await h.db.query("update platform_private.frontdesk_staff set permission_mode='review',updated_at=clock_timestamp(),reviewed_at=clock_timestamp() where id=$1",[localStaff]);
  const richId=await bookB(9),richJob=(await queuedB(richId))[0];
  await h.db.query(`update ${z}.notice_outbox set status='sending',attempt_count=1 where id=$1`,[richJob.id]);
  const rich=await claim(richJob.id,b);
  assert.equal(rich.error,null);
  assert.equal(rich.data.reviewTargetBusiness,b.slug);
  const original=(await h.db.query(`select message_text from ${z}.notice_outbox where booking_id=$1 and channel='frontdesk'`,[richId])).rows[0].message_text;
  assert.equal(rich.data.reviewMessage,original,'same booking, same event, identical local LINE content');
  await h.db.query("update platform_private.frontdesk_staff set permission_mode='notify_only',updated_at=clock_timestamp() where id=$1",[localStaff]);
  assert.equal((await claim(richJob.id,b)).data,null,'review downgrade invalidates a queued rich card');
  assert.equal((await claim(bJobs[0].id,a)).data,null,'B booking never belongs to A');
  const skipped=[{recipient:retainedB,status:'skipped',last_error:'MERCHANT_SHARED_FRONTDESK_ROUTED'}];
  assert.deepEqual(await localQueue(bId),skipped,'the original local outbox is permanently suppressed at enqueue');
  await grant(b,{booking:true,frontdesk:true},'suspended');
  assert.match((await choice(b,delegate,false)).error.message,/BUSINESS_FORBIDDEN/);
  assert.equal((await viaEdge(b.slug,'save',{enabled:false,displayNameVersion:opted.displayNameVersion})).status,403);
  assert.equal((await choice(b,ownerB)).data.active,true,'operator revocation does not reset a saved merchant selection');
  await grant(b,{booking:true,frontdesk:true});
  assert.equal((await choice(b,delegate,false)).data.selected,false);
  assert.deepEqual(await localQueue(bId),skipped,'opt-out cannot revive a job originally routed to A');
  assert.equal((await claim(bJobs[0].id,b)).data,null);
  const afterOptOut=await bookB(6);
  assert.deepEqual(await queuedB(afterOptOut),[]);
  assert.deepEqual(await localQueue(afterOptOut),[{recipient:retainedB,status:'pending',last_error:null}]);
  await choice(b,ownerB,true,selected.version);
  await h.db.query('update platform_private.frontdesk_staff set receive_notifications=false,updated_at=clock_timestamp() where id=$1',[localStaff]);
  assert.equal((await claim(bJobs[0].id,b)).data,null);
  await h.db.query('update platform_private.frontdesk_staff set receive_notifications=true,updated_at=clock_timestamp() where id=$1',[localStaff]);
  assert.equal((await claim(bJobs[0].id,b)).data,null,'paused jobs are not revived');
  await h.db.query("update platform_private.frontdesk_staff set status='suspended',access_revoked_before=clock_timestamp(),updated_at=clock_timestamp() where id=$1",[localStaff]);
  assert.equal((await choice(b,ownerB)).data.active,false);
  await h.db.query("update platform_private.frontdesk_staff set status='approved',reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1",[localStaff]);
  assert.equal((await choice(b,ownerB)).data.active,true,'reapproval restores eligibility for future jobs using the current OA proof');
  assert.equal((await claim(bJobs[0].id,b)).data,null,'reapproval never restores old jobs');
  const afterReapproval=await queuedB(await bookB(7));
  assert.equal(afterReapproval.length,1);assert.equal(afterReapproval[0].recipient,providerStaff);
  // Reproduce the reported legacy feature toggle before applying the repair.
  await h.db.exec(migration('20261201224000_platform_tenant_feature_entitlements.sql'));
  const setFeature=async(tenant,key,enabled,entitlements=false)=>{
   const snapshot=(await h.db.query('select features,version,entitlements from platform_private.tenants where id=$1',[tenant.id])).rows[0];
   const args={p_actor:h.root,p_tenant_id:tenant.id,p_expected_version:snapshot.version,
    p_features:{...snapshot.features,[key]:enabled},p_request_id:crypto.randomUUID(),p_payload_hash:'a'.repeat(64)};
   if(entitlements)args.p_entitlements=snapshot.entitlements;
   const result=await h.rpc(entitlements?'platform_update_tenant_feature_entitlements':'platform_update_tenant_features',args);
   assert.equal(result.error,null,JSON.stringify(result.error));
  };
  const beforeDisable=afterReapproval[0];
  await h.db.query(`update ${z}.notice_outbox set status='sending',attempt_count=1 where id=$1`,[beforeDisable.id]);
  assert.ok((await claim(beforeDisable.id,b)).data);
  const oldToken=(await h.db.query('select clock_timestamp()::text issued')).rows[0].issued;
  await setFeature(a,'frontdesk',false);
  assert.equal((await choice(b,ownerB)).data.active,false);
  assert.equal((await claim(beforeDisable.id,b)).data,null,'in-flight leases cannot deliver while the source feature is off');
  assert.deepEqual(await queuedB(await bookB(13)),[],'no borrowed delivery enqueued while A is disabled');
  await setFeature(a,'frontdesk',true);
  assert.equal((await choice(b,ownerB)).data.active,false,'old implementation cannot use previously approved recipients after reopening');

  const paused=userId('4'),personallyRevoked=userId('3');
  await h.db.query(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,
   oa_verified_at,status,permission_mode,receive_notifications,access_revoked_before)
   values($1,$2,$3,'Paused',clock_timestamp()-interval '1 day','approved','notify_only',false,null),
         ($1,$2,$4,'Personal cutoff',clock_timestamp()-interval '1 day','approved','review',true,clock_timestamp())`,
  [a.id,loginA,paused,personallyRevoked]);
  await h.db.query(`insert into platform_private.frontdesk_notification_proofs(staff_id,source_key)
   select id,$2 from platform_private.frontdesk_staff where tenant_id=$1 and line_user_id in ($3,$4)`,[a.id,localKey,paused,personallyRevoked]);
  await h.db.exec(migration('20261205161600_shared_frontdesk_feature_resume.sql'));
  const staffCutoff=async()=>(await h.db.query('select access_revoked_before,feature_only_legacy_cutoff from platform_private.frontdesk_staff where id=$1',[localStaff])).rows[0];
  const legacyFence=await staffCutoff();
  assert.ok(legacyFence.feature_only_legacy_cutoff);
  assert.deepEqual(legacyFence.feature_only_legacy_cutoff,legacyFence.access_revoked_before,'preserve old token cutoff; mark only the proven feature event');
  assert.equal((await choice(b,ownerB)).data.active,true,'legacy compatible repair restores the same saved choice');
  assert.equal((await claim(beforeDisable.id,b)).data,null,'deploying the fix must not send an older borrowed notice');
  const ownDesk=token=>h.rpc('platform_frontdesk_request',{p_tenant_id:a.id,p_actor:providerStaff,
   p_channel_id:loginA,p_issued_at:token,p_action:'bootstrap',p_body:{}});
  assert.match((await ownDesk(oldToken)).error.message,/AUTH_INVALID/);
  assert.equal((await ownDesk(new Date(Date.now()+300).toISOString())).error,null);
  const afterRepair=await queuedB(await bookB(14));
  assert.deepEqual(afterRepair.map(j=>j.recipient),[providerStaff],'neither paused nor individually fenced staff regain notices');
  const claimReady=async job=>{
   await h.db.query(`update ${z}.notice_outbox set status='sending',attempt_count=1 where id=$1`,[job.id]);
   return claim(job.id,b);
  };
  assert.equal((await claimReady(afterRepair[0])).data.recipientId,providerStaff);

  await setFeature(a,'booking',false,true);
  assert.equal((await choice(b,ownerB)).data.active,false);
  await setFeature(a,'booking',true,true);
  assert.deepEqual(await staffCutoff(),legacyFence,'new feature toggles must not overwrite the personal staff fence');
  assert.equal((await choice(b,ownerB)).data.active,true);
  assert.equal((await claim(afterRepair[0].id,b)).data,null,'source re-open cannot revive the previous lease');
  const beforeTargetPause=(await queuedB(await bookB(15)))[0];
  assert.equal((await claimReady(beforeTargetPause)).data.recipientId,providerStaff);
  await setFeature(b,'frontdesk',false);
  assert.match((await choice(b,ownerB)).error.message,/UNAVAILABLE|FORBIDDEN/);
  await setFeature(b,'frontdesk',true);
  assert.equal((await choice(b,ownerB)).data.active,true);
  assert.equal((await claim(beforeTargetPause.id,b)).data,null,'receiving shop re-open cannot revive the previous lease');
  const newJob=(await queuedB(await bookB(16)))[0];
  assert.equal((await claimReady(newJob)).data.recipientId,providerStaff);
  await h.db.query("update platform_private.frontdesk_staff set status='suspended',access_revoked_before=clock_timestamp() where id=$1",[localStaff]);
  assert.equal((await choice(b,ownerB)).data.active,false,'personal suspension still stops borrowed routing after the repair');
  await h.db.query("update platform_private.frontdesk_staff set status='approved',reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1",[localStaff]);
  const switched=(await source('save',{tenantId:b.id,expectedVersion:selected.version,requestId:crypto.randomUUID()})).data;
  assert.equal((await choice(b,ownerB)).data.isSource,true);
  assert.equal((await choice(b,ownerB)).data.active,false);
  assert.equal((await choice(a,ownerA)).data.active,false,'A is not opted in implicitly when source changes');
  assert.equal((await claim(bJobs[0].id,b)).data,null);
  assert.match((await choice(b,ownerB,true,switched.version)).error.message,/SHARED_FRONTDESK_SELF/);
  assert.match((await choice(b,delegate,true,switched.version)).error.message,/SHARED_FRONTDESK_SELF/);
  assert.equal((await h.db.query("select actor from platform_private.audit_events where tenant_id=$1 and action='MERCHANT_SHARED_FRONTDESK_SOURCE_CHOICE' and actor=$2 limit 1",[b.id,delegate])).rows[0]?.actor,delegate);
 }finally{await h.db.close();}
});

test('AC-DETAILS-004 — central duty RPCs and tenant request fencing honor the current operator action grant',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const sql=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const apply=async names=>{for(const name of names)await h.db.exec(sql(name));};
  const a=await h.approve(ownerA,'action-scope-a'),b=await h.approve(ownerB,'action-scope-b');
  await apply(['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
   '20261119230000_frontdesk_staff_delete.sql','20261121180000_frontdesk_review_history.sql',
   '20261126210000_frontdesk_notification_preferences.sql']);
  const defaults=sql('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(defaults.slice(defaults.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),defaults.indexOf('-- Add nullable snapshots')));
  await apply(['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
   '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql',
   '20261204184000_merchant_share_frontdesk_oa.sql','20261204184200_frontdesk_shared_legacy_fallback_guard.sql',
   '20261204190000_shared_frontdesk_operations_foundation.sql','20261204192000_shared_frontdesk_notice_routing.sql',
   '20261205103000_merchant_shared_frontdesk_source.sql','20261205152700_frontdesk_operator_shared_source_choice.sql']);
  for(const tenant of [a,b])await h.db.exec(`alter table ${tenant.runtime_schema}.booking_technicians
   add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  await apply(['20261204161000_technician_line_portal.sql','20261204163000_technician_leave_calendar.sql',
   '20261204193000_admin_technician_leave_calendar.sql','20261204200000_technician_roster_lifecycle.sql',
   '20261204204000_booking_roster_matching_primitives.sql',
   '20261204201000_merchant_technician_feature_grant.sql','20261205090000_technician_review_provisioning.sql',
   '20261205091000_admin_technician_availability.sql','20261205104000_admin_technician_leave_calendar.sql',
   '20261205145000_technician_admin_leave_lock.sql','20261205162700_merchant_operator_action_grants.sql',
   '20261205162800_merchant_operator_action_platform_rpc.sql']);
  const labels=sql('20261205162200_shared_frontdesk_display_name.sql');
  await h.db.exec(labels.slice(0,labels.indexOf('DO $patch$')));
  const workspace=sql('20261205161500_frontdesk_technician_workspace.sql');
  await h.db.exec(workspace.slice(0,workspace.indexOf('do $change$')));
  await h.db.exec(sql('20261205163250_frontdesk_source_own_display_name.sql'));
  await h.db.query("update platform_private.merchant_frontdesk_shared_source set tenant_id=$1,version=3 where singleton",[a.id]);
  const grants={booking:true,frontdesk:true};
  await h.db.query(`update platform_private.tenants set features=features||$3::jsonb where id in ($1,$2)`,[a.id,b.id,grants]);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'測試共同管理員','operator_admin','active',3,$3),($4,$2,'測試共同管理員','operator_admin','active',7,$3)`,[a.id,staff,grants,b.id]);
  const token=()=>new Date(Date.now()+1000).toISOString();
  const rpc=async(name,params,error)=>{
   const r=await h.rpc(name,params);
   if(error){assert.match(r.error?.message||'missing expected error',error);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const review=(version,scope,decision='active')=>rpc('platform_root_review_merchant_operator',{
   p_actor:h.root,p_tenant_id:a.id,p_target:staff,p_expected_version:version,p_decision:decision,
   p_features:scope===undefined?grants:{...grants,_actionGrants:scope},
  });
  const args=(actor=staff,tenant=a,issued=token())=>({p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issued});
  const desk=(p_action,p_body={},who=args(),error)=>rpc('platform_frontdesk_admin',{...who,p_action,p_body},error);
  const tech=(p_action,p_body={},who=args(),error)=>rpc('platform_technician_admin',{...who,p_action,p_body},error);
  const technician=(await h.db.query(`insert into ${a.runtime_schema}.booking_technicians(name)
    values('測試技師') returning id`)).rows[0].id;
  const availability=(p_action,p_body={},error)=>rpc('platform_admin_technician_availability',
   {...args(),p_technician_id:technician,p_action,p_body},error);
  const schedule={workStartTime:'09:00',workEndTime:'18:00',expectedVersion:(await availability('get')).version};
  const envelope={version:1,iv:'a'.repeat(16),data:'b'.repeat(48)};
  const settings={enabled:true,liffId:loginA+'-desk',loginChannelId:loginA,messagingChannelId:custom,oaId:'@desk',
   expectedVersion:1,envelope,requestId:crypto.randomUUID(),payloadHash:'a'.repeat(64)};
  const before=new Date(Date.now()-1000).toISOString();
  await desk('get');
  await tech('get');
  await review(3,[]);
  await desk('get');
  await tech('get');
  await desk('settings.save',settings,args(),/BUSINESS_FORBIDDEN/);
  await availability('schedule.save',schedule,/BUSINESS_FORBIDDEN/);
  await rpc('platform_merchant_frontdesk_shared_choice',{...args(),p_action:'save',p_enabled:false,p_source_version:null},/BUSINESS_FORBIDDEN/);
  const sourceLabel=(p_action,{name='本店櫃檯',version=0,source=3,who=args()}={},error)=>rpc('platform_merchant_frontdesk_labeled_choice',{
    ...who,p_action,p_enabled:null,p_source_version:source,p_display_name:name,p_display_name_version:version,
  },error);
  assert.equal((await sourceLabel('get')).isSource,true);
  assert.equal((await sourceLabel('get')).displayName,null);
  await sourceLabel('label.save',{},/BUSINESS_FORBIDDEN/);
  await sourceLabel('label.save',{who:args(ownerB,b)},/PLATFORM_CONFLICT/);
  await sourceLabel('label.save',{who:args(ownerA),source:2},/PLATFORM_CONFLICT/);
  await sourceLabel('label.save',{who:args(ownerA),name:'  '},/DISPLAY_NAME_INVALID/);
  const ownLabel=await sourceLabel('label.save',{who:args(ownerA),name:'  來源商家的共用櫃檯  '});
  assert.equal(ownLabel.displayName,'來源商家的共用櫃檯');
  assert.equal(ownLabel.active,false,'the source cannot adopt its own route');
  await sourceLabel('label.save',{who:args(ownerA)},/PLATFORM_CONFLICT/);
  assert.equal((await sourceLabel('get',{who:args(ownerB,b)})).displayName,null);
  await desk('get',{},args(staff,a,before),/BUSINESS_FORBIDDEN/);
  await desk('settings.save',settings,args(ownerA)); // Existing owner authority is unchanged.
  await desk('settings.save',{...settings,liffId:loginB+'-desk',loginChannelId:loginB,messagingChannelId:rotated,requestId:crypto.randomUUID()},args(staff,b)); // Precise same-person/other-merchant legacy grant.
  const v=await review(4,['frontdesk.manage']);
  const scopedLabel=await sourceLabel('label.save',{version:ownLabel.displayNameVersion,name:'更新來源櫃檯'});
  assert.equal((await sourceLabel('get')).displayName,scopedLabel.displayName);
  const beforeAssignment=(await h.db.query('select tenant_id,version from platform_private.merchant_frontdesk_shared_source where singleton')).rows[0];
  assert.deepEqual(beforeAssignment,{tenant_id:a.id,version:3},'renaming does not affect the shared entrance or route version');
  await h.db.query('update platform_private.merchant_frontdesk_shared_source set tenant_id=$1,version=4 where singleton',[b.id]);
  assert.equal((await sourceLabel('get')).displayName,null,'former source label is not shown when the source changes');
  await sourceLabel('label.save',{version:scopedLabel.displayNameVersion},/PLATFORM_CONFLICT/);
  assert.equal((await sourceLabel('get',{who:args(ownerB,b)})).displayName,null,'a new source cannot read the previous source label');
  await h.db.query('update platform_private.merchant_frontdesk_shared_source set tenant_id=$1,version=5 where singleton',[a.id]);
  assert.equal((await sourceLabel('get')).displayName,scopedLabel.displayName,'same shop restores its own display label when reassigned');
  const scopedSettings={...settings,requestId:crypto.randomUUID(),expectedVersion:2,oaId:'@updated',payloadHash:'b'.repeat(64)};
  await desk('settings.save',scopedSettings);
  const replay=error=>rpc('platform_frontdesk_replay',{...args(),p_request_id:scopedSettings.requestId,
   p_hash:scopedSettings.payloadHash,p_action:'settings.save'},error);
  assert.ok(await replay());
  await availability('schedule.save',schedule,/BUSINESS_FORBIDDEN/);
  const headers={'x-platform-admin-actor':staff,'x-platform-admin-tenant':a.id,
   'x-platform-admin-issued-at':token(),'x-platform-admin-grant-version':String(v.version),'content-profile':a.runtime_schema};
  const fence=async(hdr,error)=>{
   const run=h.db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return tx.query('select platform_private.require_runtime_admin_request($1::jsonb)',[hdr]);
   });
   if(error){await assert.rejects(run,error);return;}
   await run;
  };
  await fence(headers);
  const {version}=await review(v.version,undefined); // Older clients must preserve the explicit scope.
  const auth=await rpc('platform_operator_authorization',args());
  assert.deepEqual(auth._actionGrants,['frontdesk.manage']);
  await fence(headers,/BUSINESS_ADMIN_REQUIRED/);
  await fence({...headers,'x-platform-admin-grant-version':String(version)});
  await review(version,[]);
  await desk('settings.save',scopedSettings,args(),/BUSINESS_FORBIDDEN/); // No mutation or idempotent replay.
  await replay(/BUSINESS_FORBIDDEN/);
  assert.ok(await desk('get'));
  const roster=await review(version+1,['booking.roster']);
  const techSettings={enabled:true,liffId:'2010111111-tech',loginChannelId:'2010111111',messagingChannelId:'2010222222',oaId:'@tech'};
  await tech('settings.save',{expectedVersion:1,settings:techSettings,envelope,botUserId:userId('b')},args(),/BUSINESS_FORBIDDEN/);
  assert.deepEqual((await availability('schedule.save',schedule)).schedule,{workStartTime:'09:00',workEndTime:'18:00'});
  await desk('settings.save',scopedSettings,args(),/BUSINESS_FORBIDDEN/);
  await review(roster.version,undefined,'suspended');
  await desk('get',{},args(),/BUSINESS_FORBIDDEN/);
  await desk('get',{},args(staff,b));
  const price=migrationPrice=>sql(migrationPrice).match(/create or replace function platform_private\.booking_price_authority_lock\(\)[\s\S]*?end \$locks\$;/i)[0];
  await h.db.exec(price('20261105044538_booking_item_price_publishing.sql'));
  await apply(['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql','20261205164020_root_merchant_frontdesk_line.sql',
   '20261205164030_root_merchant_technician_line.sql','20261205164210_root_native_workbench_authority.sql',
   '20261205164220_root_native_workbench_handoff.sql','20261205164230_root_native_frontdesk_workspace.sql']);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  let checks=0;
  const verifiedIdentity=async code=>({lineUserId:code==='root'?h.root:ownerB,issuedAtMs:Date.now(),expiresAtMs:Date.now()+300000});
  const rootHandler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,
   verifyIdentity:verifiedIdentity,verifyApplicantIdentity:verifiedIdentity,fetchImpl:async(url,params)=>{
    checks++;
    const credential=params?.body?.get?.('access_token')??new Headers(params?.headers).get('authorization')??'';
    const channel=String(credential).includes('default-preset')?preset:String(credential).includes('tech-token')?'2010123456':rotated;
    if(url.endsWith('/verify'))return new Response(JSON.stringify({client_id:channel,expires_in:3600}));
    if(url.endsWith('/bot/info'))return new Response(JSON.stringify({basicId:'@fixture-'+channel,userId:userId('9')}));
    throw Error('Unexpected third-party request');
   }});
  const rootCall=async(action,body={},idToken='root')=>{
   const r=await rootHandler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({action,idToken,business:b.slug,...body})}));
   return {status:r.status,...await r.json()};
  };
  const get='platform.root.merchant-entry.frontdesk-line.get',save='platform.root.merchant-entry.frontdesk-line.save';
  const initial=await rootCall(get);
  assert.equal(initial.status,200,JSON.stringify(initial)+' '+h.rpc.lastError?.message);
  assert.equal(initial.data.business,b.slug);
  assert.equal(initial.data.frontdesk.loginChannelId,loginB);
  assert.equal(Object.hasOwn(initial.data,'staff'),false);
  assert.equal(Object.hasOwn(initial.data,'tenantId'),false);
  const edit={requestId:crypto.randomUUID(),expectedVersion:initial.data.version,channelAccessToken:'synthetic-unique-frontdesk-test-token',
   settings:{notificationSource:'custom',loginChannelId:loginB,liffId:loginB+'-desk',messagingChannelId:rotated,enabled:true}};
  assert.equal((await rootCall(save,edit,'merchant')).status,403);
  assert.equal(checks,0);
  const changed=await rootCall(save,edit);
  assert.equal(changed.status,200,JSON.stringify(changed)+' '+h.rpc.lastError?.message);
  assert.equal(checks,2);assert.equal(changed.data.version,initial.data.version+1);
  assert.equal(changed.data.frontdesk.messagingChannelId,rotated);
  assert.equal(Object.hasOwn(changed.data,'staff'),false);
  assert.doesNotMatch(JSON.stringify(changed),/synthetic-unique-frontdesk-test-token|envelope/);
  assert.equal((await rootCall(save,edit)).status,200);
  assert.equal(checks,2,'successful idempotent replay must not call LINE again');
  assert.equal((await rootCall(save,{...edit,requestId:crypto.randomUUID()})).status,409);
  assert.equal((await rootCall(save,{...edit,settings:{...edit.settings,loginChannelId:loginA,liffId:loginA+'-desk'}})).status,409);
  assert.equal((await h.db.query("select updated_by from platform_private.tenants where id=$1",[b.id])).rows[0].updated_by,h.root);
  assert.equal((await h.db.query("select module_line#>>'{booking,frontdesk,messagingChannelId}' val from platform_private.tenants where id=$1",[a.id])).rows[0].val,custom);
  const next=(source,version,sourceTenantId)=>({requestId:crypto.randomUUID(),expectedVersion:version,settings:{
   notificationSource:source,loginChannelId:loginB,liffId:loginB+'-desk',enabled:true,...(sourceTenantId?{sourceTenantId}:{})}});
  const absentShare=await rootCall(save,next('borrowed',changed.data.version,a.id));
  assert.equal(absentShare.status,409,'root may not opt in to another merchant without the existing share grant');
  const presetResult=await rootCall('platform.root.default-frontdesk.save',{enabled:true,messagingChannelId:preset,
   expectedVersion:1,requestId:crypto.randomUUID(),channelAccessToken:'synthetic-default-preset-token-012345',business:undefined});
  assert.equal(presetResult.status,200,JSON.stringify(presetResult)+' '+h.rpc.lastError?.message);
  const selectedDefault=await rootCall(save,next('default',changed.data.version));
  assert.equal(selectedDefault.status,200,JSON.stringify(selectedDefault)+' '+h.rpc.lastError?.message);
  assert.equal(selectedDefault.data.notificationSource.mode,'default');
  await rpc('platform_frontdesk_share_save',{...args(ownerA,a),p_recipient_slug:b.slug,p_active:true,
   p_request_id:crypto.randomUUID(),p_payload_hash:'d'.repeat(64)});
  const borrowed=await rootCall(save,next('borrowed',selectedDefault.data.version,a.id));
  assert.equal(borrowed.status,200,JSON.stringify(borrowed)+' '+h.rpc.lastError?.message);
  assert.equal(borrowed.data.notificationSource.mode,'borrowed');
  assert.equal(borrowed.data.notificationSource.borrowedSourceTenantId,a.id);
  assert.equal(checkedNoStaff(borrowed.data),true);
  // The merchant owner can be limited while the verified platform root
  // keeps authority over this same shop through the native workspace.
  await apply(['20261211092000_merchant_owner_operation_grants.sql']);
  await h.db.exec(sql('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
  await apply(['20261211094600_merchant_owner_central_permissions.sql']);
  await apply(['20261205164518_root_preconfigure_frontdesk_preferences.sql','20261211165001_frontdesk_pending_redirect.sql']);
  const pairedHistory=sql('20261121134500_frontdesk_paired_audit_timestamp.sql');
  await h.db.exec(pairedHistory.slice(0,pairedHistory.indexOf('-- This helper runs as a trusted private function')));
  // The compact fixture omits the existing rejection-notice migration.
  await h.db.exec(`alter table ${b.runtime_schema}.bookings add column if not exists rejection_reason text`);
  await apply(['20261212075300_root_native_frontdesk_history.sql']);
  const ownerLimit=await h.rpc('platform_root_save_merchant_owner_permissions',{
    p_actor:h.root,p_tenant_id:b.id,p_target:ownerB,p_expected_version:0,
    p_features:{booking:true},p_actions:[],
  });
  assert.equal(ownerLimit.error,null);
  await desk('get',{},args(ownerB,b),/BUSINESS_FORBIDDEN/);
  const scoped={surface:'frontdesk'};
  const opened=await rootCall('platform.root.merchant-workbench.open',scoped);
  assert.equal(opened.status,200,JSON.stringify(opened)+' '+h.rpc.lastError?.message);
  const openedSession=await rootCall('platform.root.merchant-workbench.exchange',{...scoped,handoff:opened.data.handoff});
  assert.equal(openedSession.status,200,JSON.stringify(openedSession)+' '+h.rpc.lastError?.message);
  const native=(action,input={})=>rootCall('platform.frontdesk.'+action,{...scoped,workbenchSession:openedSession.data.session,...input});
  const nativeSettings=await native('get');
  assert.equal(nativeSettings.status,200,JSON.stringify(nativeSettings)+' '+h.rpc.lastError?.message);
  assert.equal(nativeSettings.data.notificationSource.mode,'borrowed');
  assert.ok(Array.isArray(nativeSettings.data.staff));
  assert.doesNotMatch(JSON.stringify(nativeSettings),/envelope|channelAccessToken|lineUserId/);
  const prefs={requestId:crypto.randomUUID(),expectedVersion:nativeSettings.data.version,
   preferences:{pageTitle:'原生櫃檯測試',pendingRedirectUrl:'https://help.example.test/wait'}};
  assert.equal((await native('preferences.save',{...prefs,business:a.slug})).status,401);
  const nativeSaved=await native('preferences.save',prefs);
  assert.equal(nativeSaved.status,200,JSON.stringify(nativeSaved)+' '+h.rpc.lastError?.message);
  assert.equal(nativeSaved.data.frontdesk.pageTitle,prefs.preferences.pageTitle);
  assert.equal((await native('get')).data.frontdesk.pageTitle,prefs.preferences.pageTitle);
  assert.equal(nativeSaved.data.frontdesk.pendingRedirectUrl,prefs.preferences.pendingRedirectUrl);
  assert.equal((await native('get')).data.frontdesk.pendingRedirectUrl,prefs.preferences.pendingRedirectUrl);
  assert.equal((await h.db.query("select module_line#>>'{booking,frontdesk,pendingRedirectUrl}' val from platform_private.tenants where id=$1",[a.id])).rows[0].val,null);
  for(const url of ['http://help.example.test','https://user:pass@help.example.test/','https://127.0.0.1/','https://liff.line.me/'+loginB+'-desk','https://allowed.test/frontdesk/']){
   const invalid=await native('preferences.save',{...prefs,expectedVersion:nativeSaved.data.version,requestId:crypto.randomUUID(),
    preferences:{...prefs.preferences,pendingRedirectUrl:url}});
   assert.equal(invalid.status,400,JSON.stringify(invalid));
  }

  assert.equal((await native('preferences.save',{...prefs,requestId:crypto.randomUUID()})).status,409);
  const audit=(await h.db.query("select actor from platform_private.audit_events where tenant_id=$1 and action='FRONTDESK_PREFERENCES_SAVE' order by created_at desc limit 1",[b.id])).rows[0];
  assert.equal(audit?.actor,h.root);
  const sourceView=await native('shared-ops.source.get');
  assert.equal(sourceView.status,200,JSON.stringify(sourceView)+' '+h.rpc.lastError?.message);
  assert.equal(sourceView.data.version,5);
  assert.equal(sourceView.data.canManage,true);
  assert.equal((await native('shared-ops.save',{enabled:true})).status,200);
  assert.equal((await native('shared-ops.get')).data.enabled,true);
  const shares=await native('notification-share.save',{recipientSlug:a.slug,active:true,requestId:crypto.randomUUID()});
  assert.equal(shares.status,409,'a borrower cannot reshare the source merchant token');
  const fromSource=await rootCall('platform.root.merchant-workbench.open',{...scoped,business:a.slug});
  assert.equal(fromSource.status,200);
  const sourceSession=await rootCall('platform.root.merchant-workbench.exchange',{...scoped,business:a.slug,handoff:fromSource.data.handoff});
  assert.equal(sourceSession.status,200);
  const revokeShare=await native('notification-share.save',{business:a.slug,workbenchSession:sourceSession.data.session,
   recipientSlug:b.slug,active:false,requestId:crypto.randomUUID()});
  assert.equal(revokeShare.status,200,JSON.stringify(revokeShare)+' '+h.rpc.lastError?.message);
  assert.equal(revokeShare.data.shareChange.active,false);
  assert.equal((await native('get')).data.notificationSource.enabled,false);
  assert.equal((await native('staff.delete',{staffId:crypto.randomUUID(),expectedVersion:1,requestId:crypto.randomUUID()})).status,404);
  const nativeHistory=await native('history.list',{status:'confirmed'});
  assert.equal(nativeHistory.status,200,JSON.stringify(nativeHistory)+' '+h.rpc.lastError?.message);
  assert.deepEqual(nativeHistory.data,{status:'confirmed',limit:50,items:[]});
  assert.equal((await native('history.list',{status:'confirmed',business:a.slug})).status,401);
  await rpc('platform_frontdesk_history',{...args(ownerB,b),p_status:'confirmed'},/BUSINESS_FORBIDDEN/);
  const rootPrefs=await native('get');
  const legacyPreference=await native('preferences.save',{expectedVersion:rootPrefs.data.version,requestId:crypto.randomUUID(),
   preferences:{pageTitle:'保留原導向網址'}});
  assert.equal(legacyPreference.status,200,JSON.stringify(legacyPreference)+' '+h.rpc.lastError?.message);
  assert.equal(legacyPreference.data.frontdesk.pendingRedirectUrl,prefs.preferences.pendingRedirectUrl);
  const cleared=await native('preferences.save',{expectedVersion:legacyPreference.data.version,requestId:crypto.randomUUID(),
   preferences:{pageTitle:'清空導向網址',pendingRedirectUrl:''}});
  assert.equal(cleared.status,200,JSON.stringify(cleared)+' '+h.rpc.lastError?.message);
  assert.equal(cleared.data.frontdesk.pendingRedirectUrl,'');

  const techRead='platform.root.merchant-entry.technician-line.get',techWrite='platform.root.merchant-entry.technician-line.save';
  const techBefore=await rootCall(techRead);
  assert.equal(techBefore.status,200,JSON.stringify(techBefore)+' '+h.rpc.lastError?.message);
  const techEdit={expectedVersion:techBefore.data.version,channelAccessToken:'synthetic-root-tech-token-fixture',
   settings:{enabled:true,loginChannelId:'2010111111',liffId:'2010111111-fixture',messagingChannelId:'2010123456',oaId:''}};
  assert.equal((await rootCall(techWrite,techEdit,'merchant')).status,403);
  const techConfigured=await rootCall(techWrite,techEdit);
  assert.equal(techConfigured.status,200,JSON.stringify(techConfigured)+' '+h.rpc.lastError?.message);
  assert.equal(techConfigured.data.technician.hasChannelAccessToken,true);
  assert.equal(techConfigured.data.technician.messagingChannelId,'2010123456');
  assert.equal(Object.hasOwn(techConfigured.data,'applications'),false);
  assert.equal(Object.hasOwn(techConfigured.data,'technicians'),false);
  assert.doesNotMatch(JSON.stringify(techConfigured),/synthetic-root-tech-token|envelope|botUserId/);
  assert.equal((await rootCall(techWrite,techEdit)).status,409);
  function checkedNoStaff(data){return !Object.hasOwn(data,'staff')&&!JSON.stringify(data).includes('envelope');}

 }finally{await h.db.close();}
});
