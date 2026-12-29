const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {JSDOM}=require('jsdom');
const fixture=require('./business-platform-fixture.cjs');
const {key}=require('./platform-fixture.cjs');

const migrations=[
  '20261026050904_line_webhook.sql',
  '20261118122150_frontdesk_booking_access.sql',
  '20261118190000_frontdesk_safeupdate_projection.sql',
  '20261119150000_frontdesk_independent_feature_grant.sql',
  '20261119230000_frontdesk_staff_delete.sql',
  '20261126210000_frontdesk_notification_preferences.sql',
  '20261126224000_frontdesk_staff_batch_permissions.sql',
  '20261201203000_frontdesk_shared_outbound_oa.sql',
  '20261201215000_frontdesk_line_settings_edit.sql',
];

test('AC-FD-LINE-EDIT: owner changes LIFF and notification Channel, reuses token safely and revokes old staff access',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const owner='U'+'2'.repeat(32),staff='U'+'4'.repeat(32);
  const tenant=await h.approve(owner,'desk-line-edit');
  // The full production admin function references real configurable rejection
  // helpers. Install their canonical definitions without unrelated booking DDL
  // that this focused PGlite fixture intentionally does not provision.
  const rejection=fs.readFileSync(path.resolve(__dirname,
    '../../supabase/migrations/20261124120000_frontdesk_configurable_rejection.sql'),'utf8');
  const start=rejection.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()');
  const end=rejection.indexOf('-- Add nullable snapshots');
  assert.ok(start>=0&&end>start,'canonical rejection helpers found');
  for(const file of migrations) {
   if(file==='20261201203000_frontdesk_shared_outbound_oa.sql')
    await h.db.exec(rejection.slice(start,end));
   await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',file),'utf8'));
  }
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[tenant.id]);
  let channel='2010888888',providerCalls=0;
  const fetchImpl=async url=>{
   providerCalls++;
   const payload=url.endsWith('/verify')?{client_id:channel,expires_in:3600}:
    url.endsWith('/bot/info')?{basicId:'@frontdesk',userId:'U'+'b'.repeat(32)}:{userId:staff};
   return new Response(JSON.stringify(payload),{status:200});
  };
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const handler=createPlatformHandler({
   db:{rpc:h.rpc},allowedOrigins:new Set(['https://allowed.test']),
   encryptionKey:()=>key,fetchImpl,
   verifyApplicantIdentity:async()=>({lineUserId:owner,issuedAtMs:Date.now()}),
  });
  const call=async body=>{
   const response=await handler(new Request('https://api.test',{
    method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({business:tenant.slug,idToken:'owner-token',...body})
   }));
   return {status:response.status,body:await response.json()};
  };
  const original={loginChannelId:'2010999999',liffId:'2010999999-desk',messagingChannelId:channel,enabled:true,sharedNotificationOnly:false};
  const save=(settings,expectedVersion,token='')=>call({action:'platform.frontdesk.settings.save',requestId:randomUUID(),expectedVersion,settings,channelAccessToken:token});
  const originalToken='synthetic-frontdesk-valid-token-123456';
  let r=await save(original,1,originalToken);
  assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.data.version,2);
  const beforeCalls=providerCalls;
  r=await save({...original,liffId:'2010999999-new-desk'},2);
  let diagnostic='';
  if(r.status!==200) {
   try {
    await h.db.query('select public.platform_frontdesk_admin($1,$2,$3,$4,$5::jsonb) as result',
     [owner,tenant.id,new Date().toISOString(),'settings.save',JSON.stringify({
      requestId:randomUUID(),payloadHash:'a'.repeat(64),expectedVersion:2,
      loginChannelId:original.loginChannelId,liffId:'2010999999-new-desk',
      messagingChannelId:original.messagingChannelId,enabled:true,sharedNotificationOnly:false,envelope:null
     })]);
   }catch(error){diagnostic=error.message;}
  }
  assert.equal(r.status,200,JSON.stringify(r)+' RAW SQL: '+diagnostic);
  assert.equal(r.body.data.frontdesk.liffId,'2010999999-new-desk');
  assert.equal(providerCalls,beforeCalls,'unchanged Messaging Channel does not revalidate or leak encrypted token');
  const routeBefore=(await h.db.query("select channel_id,envelope from platform_private.module_notification_routes where tenant_id=$1 and feature='booking' and purpose='frontdesk'",[tenant.id])).rows[0];
  assert.equal(routeBefore.channel_id,channel);assert.ok(routeBefore.envelope);
  assert.equal(JSON.stringify(r).includes(originalToken),false);

  await h.db.query("insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,status,permission_mode,oa_verified_at) values($1,$2,$3,'Staff','approved','review',clock_timestamp())",[tenant.id,original.loginChannelId,staff]);
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[tenant.id,staff])).rows[0].result.allowed,true);

  const latest={...original,liffId:'2010999999-new-desk'};
  r=await save({...latest,messagingChannelId:'2010777777'},3);
  assert.notEqual(r.status,200,'cannot silently rebind encrypted token to a different Messaging Channel');
  assert.equal((await h.db.query("select channel_id from platform_private.module_notification_routes where tenant_id=$1 and purpose='frontdesk'",[tenant.id])).rows[0].channel_id,channel);
  channel='2010777777';
  r=await save({...latest,messagingChannelId:channel},3,'synthetic-new-channel-valid-token-234567');
  assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.data.version,4);
  let people=(await h.db.query('select status,oa_verified_at,access_revoked_before,version from platform_private.frontdesk_staff where tenant_id=$1',[tenant.id])).rows;
  assert.equal(people[0].status,'pending');assert.equal(people[0].oa_verified_at,null);
  let projected=(await h.db.query('select platform_private.frontdesk_staff_json(s) staff from platform_private.frontdesk_staff s where s.tenant_id=$1',[tenant.id])).rows[0].staff;
  assert.equal(projected.oaVerified,false,'pending users can see the safe OA re-verification state');
  assert.ok(people[0].access_revoked_before);
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[tenant.id,staff])).rows[0].result.allowed,false);
  const cfg=r.body.data.frontdesk;
  await h.db.query("select public.platform_frontdesk_request($1,$2,$3,clock_timestamp(),'apply',$4::jsonb) result",
   [tenant.id,staff,original.loginChannelId,JSON.stringify({oaVerified:true,verifiedMessagingChannelId:channel,verifiedConfigRevision:cfg.revision,displayName:'Staff again'})]);
  people=(await h.db.query('select status,oa_verified_at,version from platform_private.frontdesk_staff where tenant_id=$1',[tenant.id])).rows;
  assert.equal(people[0].status,'pending');assert.ok(people[0].oa_verified_at,'new OA verification recorded');
  projected=(await h.db.query('select platform_private.frontdesk_staff_json(s) staff from platform_private.frontdesk_staff s where s.tenant_id=$1',[tenant.id])).rows[0].staff;
  assert.equal(projected.oaVerified,true,'new OA proof hides the re-verification action while approval is pending');
  const staffRow=(await h.db.query('select id,version from platform_private.frontdesk_staff where tenant_id=$1',[tenant.id])).rows[0];
  r=await call({action:'platform.frontdesk.staff.save',staffId:staffRow.id,expectedVersion:staffRow.version,
    status:'approved',permissionMode:'review',requestId:randomUUID()});
  assert.equal(r.status,200,JSON.stringify(r));
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[tenant.id,staff])).rows[0].result.allowed,true);

  r=await save({...latest,messagingChannelId:channel,loginChannelId:'2010666666',liffId:'2010666666-desk'},4);
  assert.notEqual(r.status,200,'Login Channel changes require fresh provider token verification');
  r=await save({...latest,messagingChannelId:channel,loginChannelId:'2010666666',liffId:'2010666666-desk'},4,'synthetic-login-rotation-token-123456');
  assert.equal(r.status,200,JSON.stringify(r));
  const last=(await h.db.query('select status from platform_private.frontdesk_staff where tenant_id=$1',[tenant.id])).rows[0];
  assert.equal(last.status,'suspended','old login Channel staff cannot retain authorization');
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[tenant.id,staff])).rows[0].result.allowed,false);
  assert.equal(JSON.stringify(r).includes('synthetic-login-rotation-token'),false);
 }finally{await h.db.close();}
});

test('AC-FD-LINE-EDIT re-verification: pending staff can re-submit OA proof through existing guarded API',()=>{
 const src=fs.readFileSync(path.resolve(__dirname,'../../frontdesk/app.js'),'utf8');
 assert.match(src,/if\(person\.oaVerified===false\)/);
 assert.match(src,/重新驗證櫃檯官方帳號/);
 assert.match(src,/const result=await request\('frontdesk\.apply'\)/);
 assert.match(src,/await sendFrontdeskApplicationFromCurrentChat\(result\.staff\)/);
});

test('AC-FD-LINE-EDIT UI: saved LINE values remain editable, token stays blank for same Channel, rotation asks confirmation',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'https://admin.test/admin/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,root=w.document.getElementById('root');
 w.crypto.randomUUID=()=>randomUUID();
 let cfg={enabled:true,liffId:'2010999999-old',loginChannelId:'2010999999',
  messagingChannelId:'2010888888',sharedNotificationOnly:true};
 let version=3;const writes=[];const confirmations=[];
 w.confirm=question=>{confirmations.push(question);return true;};
 const request=async(action,body)=>{
  if(action==='platform.frontdesk.get')return {version,frontdesk:{...cfg},staff:[]};
  assert.equal(action,'platform.frontdesk.settings.save');
  writes.push(body);cfg={...cfg,...body.settings};version++;
  return {version,frontdesk:{...cfg},staff:[]};
 };
 try{
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-conflict-cadence.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
  w.FrontdeskSettings.mount({root,request,business:'shop-a'});
  const details=root.querySelector('details');details.open=true;
  details.dispatchEvent(new w.Event('toggle'));await new Promise(resolve=>setImmediate(resolve));
  const first=root.querySelector('form.frontdesk-config-form');
  assert.equal(first.elements.namedItem('liffId').readOnly,false);
  assert.equal(first.elements.namedItem('loginChannelId').readOnly,false);
  assert.equal(first.elements.namedItem('channelAccessToken').required,false);
  first.elements.namedItem('liffId').value='2010999999-new';
  first.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,1);
  assert.equal(writes[0].channelAccessToken,'');
  assert.equal(writes[0].settings.liffId,'2010999999-new');
  assert.ok(confirmations.length>0);
  const second=root.querySelector('form.frontdesk-config-form');
  assert.equal(second.elements.namedItem('liffId').value,'2010999999-new');
  second.elements.namedItem('messagingChannelId').value='2010777777';
  second.elements.namedItem('messagingChannelId').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(second.elements.namedItem('channelAccessToken').required,true);
  assert.equal(second.reportValidity(),false,'new Messaging Channel requires token');
  second.elements.namedItem('channelAccessToken').value='synthetic-new-channel-valid-token-123456';
  second.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,2);
  assert.equal(writes[1].settings.messagingChannelId,'2010777777');
  assert.match(confirmations[1],/重新.*驗證/);
  assert.equal(root.querySelector('input[name="channelAccessToken"]').value,'');
 }finally{w.FrontdeskSettings?.clear(root);w.close();}
});
