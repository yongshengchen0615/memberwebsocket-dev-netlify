const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const owner='U'+'2'.repeat(32);
const fakeRecipient='U'+'8'.repeat(32);
const migration=path.join(__dirname,'../../supabase/migrations/20261203130000_root_owned_admin_liff_recipient_login.sql');

async function setup(slug){
 const h=await fixture();
 await h.db.exec(fs.readFileSync(migration,'utf8'));
 const tenant=await h.approve(owner,slug);
 return {...h,tenant};
}
const request=(action,tenant,expectedVersion,more={})=>({
 action,tenantId:tenant.id,expectedVersion,requestId:crypto.randomUUID(),...more
});
async function rootStage(h,mode='custom',expectedVersion=1){
 return h.call(request('platform.root.admin-line.save',h.tenant,expectedVersion,{
  adminChannelId:'2010791619',notificationMode:mode,
  notificationChannelId:mode==='custom'?'2010123456':null,
  ...(mode==='custom'?{channelAccessToken:'synthetic-root-notice-token-123456789'}:{})
 }));
}
test('AC-DB-001: only root can stage and confirm admin LIFF; old login remains until confirmation',async()=>{
 const h=await setup('root-config-shop');
 try{
  const denied=await h.call(request('platform.root.admin-line.save',h.tenant,1,{
   adminChannelId:'2010791619',notificationMode:'disabled'}),'manager');
  assert.equal(denied.status,403,JSON.stringify(denied.body));
  const stage=await rootStage(h,'disabled');
  assert.equal(stage.status,200,JSON.stringify(stage.body));
  const staged=h.tenant.id;
  const before=(await h.db.query('select line_config,version from platform_private.tenants where id=$1',[staged])).rows[0];
  assert.equal(before.version,2);
  assert.notEqual(before.line_config.adminLiffId,'2010791619-live');
  const invalid=await h.call(request('platform.root.admin-line.confirm',h.tenant,2,{adminLiffId:'2999999999-bad'}));
  assert.notEqual(invalid.status,200,'wrong Channel may not switch login');
  assert.equal((await h.db.query('select version from platform_private.tenants where id=$1',[staged])).rows[0].version,2);
  const deniedRpc=await h.rpc('platform_root_confirm_admin_liff',{
   p_actor:owner,p_tenant_id:staged,p_expected_version:2,
   p_request_id:crypto.randomUUID(),p_payload_hash:'a'.repeat(64),p_liff_id:'2010791619-live'});
  assert.ok(deniedRpc.error,'non-root cannot call root-only SQL using an authenticated actor');
  assert.match(deniedRpc.error.message,/PLATFORM_ADMIN_REQUIRED/);
  const confirmed=await h.call(request('platform.root.admin-line.confirm',h.tenant,2,{adminLiffId:'2010791619-live'}));
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  const after=(await h.db.query('select line_config,version from platform_private.tenants where id=$1',[staged])).rows[0];
  assert.equal(after.version,3);
  assert.equal(after.line_config.adminLiffId,'2010791619-live');
  assert.equal(after.line_config.adminChannelId,'2010791619');
  const audit=(await h.db.query("select count(*)::int n from platform_private.audit_events where action='ROOT_ADMIN_LIFF_CONFIRMED' and tenant_id=$1",[staged])).rows[0].n;
  assert.equal(audit,1);
 }finally{await h.db.close();}
});

test('AC-DB-002: root configures recipient login per tenant; change revokes old recipient and pending proof',async()=>{
 const h=await setup('root-recipient-shop');
 try{
  const staged=await rootStage(h,'custom');assert.equal(staged.status,200,JSON.stringify(staged.body));
  const version=staged.body.data.tenant.version;
  const confirmed=await h.call(request('platform.root.admin-line.confirm',h.tenant,version,{adminLiffId:'2010791619-live'}));
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  const configured=await h.call(request('platform.root.notification-recipient.save',h.tenant,version+1,{
   loginChannelId:'2099999999',loginLiffId:'2099999999-binding'}));
  assert.equal(configured.status,200,JSON.stringify(configured.body));
  const current=(await h.db.query('select * from platform_private.merchant_notification_login where tenant_id=$1',[h.tenant.id])).rows[0];
  assert.equal(current.messaging_channel_id,'2010123456');
  assert.equal(current.login_channel_id,'2099999999');
  assert.equal(current.login_liff_id,'2099999999-binding');
  const recipient=await h.db.query(
   "insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id)values($1,$2,$3,$4)",
   [h.tenant.id,owner,'2010123456',fakeRecipient]);
  assert.ok(recipient);
  const invalid=await h.call(request('platform.root.notification-recipient.save',h.tenant,version+2,{
   loginChannelId:'2099999999',loginLiffId:'2010791619-foreign'}));
  assert.equal(invalid.status,400);
  const rotated=await h.call(request('platform.root.notification-recipient.save',h.tenant,version+2,{
   loginChannelId:'2099999999',loginLiffId:'2099999999-rotated'}));
  assert.equal(rotated.status,200,JSON.stringify(rotated.body));
  const row=(await h.db.query('select status,revoked_at from platform_private.merchant_notification_recipients where tenant_id=$1',[h.tenant.id])).rows[0];
  assert.equal(row.status,'revoked');
  assert.ok(row.revoked_at);
  const audit=(await h.db.query("select count(*)::int n from platform_private.audit_events where action='ROOT_NOTIFICATION_RECIPIENT_LOGIN_CONFIGURED' and tenant_id=$1",[h.tenant.id])).rows[0].n;
  assert.equal(audit,2);
  const granted=(await h.db.query('select * from public.platform_root_notification_recipient_logins($1)',[h.root])).rows;
  assert.ok(granted.some(x=>x.tenant_id===h.tenant.id&&x.login_liff_id==='2099999999-rotated'));
  const other=await h.db.query('select * from public.platform_root_notification_recipient_logins($1)',[owner])
   .then(()=>null,e=>e);
  assert.ok(other,'non-root cannot enumerate other tenant login details');
  assert.match(other.message,/PLATFORM_ADMIN_REQUIRED/);
 }finally{await h.db.close();}
});

test('AC-DB-003: new merchant can save member LIFF before root Login; cannot seed root identity',async()=>{
 const h=await setup('root-not-yet-assigned-shop');
 try{
  const line={memberChannelId:'2010787602',messagingChannelId:'',
   memberLiffId:'2010787602-member'};
  const saved=await h.call({action:'platform.line.save',business:h.tenant.slug,
   feature:'membership',line,credentials:{channelAccessToken:'',channelSecret:''},
   expectedVersion:1,requestId:crypto.randomUUID()},'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const current=(await h.db.query('select line_config,version from platform_private.tenants where id=$1',[h.tenant.id])).rows[0];
  assert.equal(current.version,2);
  assert.equal(current.line_config.adminChannelId||'','');
  assert.equal(current.line_config.adminLiffId||'','');
  const forged=await h.rpc('platform_save_module_line_for_merchant',{
   p_actor:owner,p_tenant_id:h.tenant.id,p_issued_at:new Date().toISOString(),
   p_feature:'membership',p_expected_version:2,p_request_id:crypto.randomUUID(),
   p_payload_hash:'b'.repeat(64),
   p_line:{...line,adminChannelId:'2099999999',adminLiffId:'2099999999-forged'},
   p_secrets:null
  });
  assert.ok(forged.error,'direct service_role RPC cannot assign root login through a module write');
  assert.match(forged.error.message,/PLATFORM_INVALID_INPUT/);
  const after=(await h.db.query('select line_config,version from platform_private.tenants where id=$1',[h.tenant.id])).rows[0];
  assert.deepEqual(after,current,'forged write must leave tenant identity and version unchanged');
 }finally{await h.db.close();}
});
