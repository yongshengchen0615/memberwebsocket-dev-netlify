const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const {key}=require('./platform-fixture.cjs');
const ownerA='U'+'2'.repeat(32),ownerB='U'+'3'.repeat(32),staff='U'+'4'.repeat(32);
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
   '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql'])await h.db.exec(migration(name));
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
