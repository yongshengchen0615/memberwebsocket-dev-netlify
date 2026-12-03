const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const tenantId='00000000-0000-4000-8000-000000000111';
const requestId='00000000-0000-4000-8000-000000000222';
const actor='U'+'1'.repeat(32);
const merchant='demo-shop';
const row={
 id:tenantId,name:'Fixture shop',slug:merchant,owner_line_user_id:actor,
 status:'active',version:7,expires_at:null,isolation_verified_at:'2026-12-01T00:00:00Z',
 isolation_version:'business-v1-20261019',runtime_schema:'business_'+'a'.repeat(32),
 line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},
 features:{booking:true,membership:true,points:false,events:false,calendar:false,
  integrations:false,testing:false,usage:false,frontdesk:false},
 module_line:{booking:{line:{},notifications:{admin:{mode:'custom',channelId:'2999999999'}}}}
};
async function fixture({root=false,withoutRootAdmin=false}={}){
 const tenantRow=withoutRootAdmin?{...row,line_config:{}}:row;
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const db={rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='consume_api_rate_limit')return {data:true};
  if(name==='platform_is_super_admin')return {data:root};
  if(name==='platform_business_context')return {data:tenantRow};
  if(name==='platform_my_application'||name==='platform_my_merchant_context')
   return {data:{status:'approved',qualificationId:'00000000-0000-4000-8000-000000000333',slug:merchant,tenant:tenantRow}};
  if(name==='platform_save_module_line_for_merchant')return {
   data:{...tenantRow,version:8,module_line:{
    ...row.module_line,membership:{line:args.p_line,credentialsConfigured:false}
   }}
  };
  if(name==='platform_root_admin_line_assignments')return {data:[]};
  if(name==='platform_root_notification_recipient_logins')return {data:[]};
  if(name==='platform_list_tenants')return {data:[row]};
  if(name==='platform_root_confirm_admin_liff')return {data:{...row,version:8}};
  if(name==='platform_root_notification_recipient_login_save')return {data:{version:9,loginLiffId:args.p_login_liff_id}};
  return {error:{message:'unexpected RPC: '+name}};
 }};
 const handler=createPlatformHandler({db,
  verifyIdentity:async()=>({lineUserId:actor,displayName:'fixture',issuedAtMs:Date.now()-1000}),
  allowedOrigins:new Set(),encryptionKey:async()=>Buffer.alloc(32,42).toString('base64'),
  publicSupabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co'});
 const call=async(action,payload={})=>{
  const response=await handler(new Request('https://local.test',{method:'POST',
   headers:{'content-type':'application/json'},
   body:JSON.stringify({action,idToken:'synthetic',...payload})}));
  return {status:response.status,body:await response.json()};
 };
 return {call,calls};
}

test('AC-001: merchant cannot alter admin login, admin notice, recipient LIFF or staged LIFF via old API',async()=>{
 const f=await fixture();
 for(const action of [
  'platform.assigned-liff.confirm','platform.shared-login.save',
  'platform.shared-login-notification.save','platform.notifications.save',
  'platform.notification-recipient.config.save'
 ]){
  const payload={business:merchant,requestId,expectedVersion:7,
   adminLiffId:'2010791619-attacker',feature:'booking',purpose:'admin',
   mode:'custom'};
  const res=await f.call(action,payload);
  assert.equal(res.status,403,action+': '+JSON.stringify(res.body));
  assert.equal(res.body.error?.code,'PLATFORM_ROOT_LINE_MANAGED',action);
 }
 assert.ok(!f.calls.some(({name})=>/platform_save_shared_login|platform_save_notification_route|platform_notification_recipient_config_save|platform_confirm_assigned_admin_liff/.test(name)));
});

test('AC-002: non-root cannot use any privileged root configuration API',async()=>{
 const f=await fixture();
 for(const action of [
  'platform.root.admin-line.assignments','platform.root.admin-line.confirm',
  'platform.root.notification-recipient.save'
 ]){
  const res=await f.call(action,{tenantId,expectedVersion:7,requestId,
   adminLiffId:'2010791619-valid',loginChannelId:'2999999999',
   loginLiffId:'2999999999-valid'});
  assert.equal(res.status,403,action);
  assert.equal(res.body.error?.code,'PLATFORM_ADMIN_REQUIRED',action);
 }
 assert.ok(!f.calls.some(({name})=>name.startsWith('platform_root_')));
});

test('AC-003: root can finalize staged admin LIFF only using server-scoped tenant ID',async()=>{
 const f=await fixture({root:true});
 const res=await f.call('platform.root.admin-line.confirm',{
  tenantId,requestId,expectedVersion:7,adminLiffId:'2010791619-valid'});
 assert.equal(res.status,200,JSON.stringify(res.body));
 assert.equal(res.body.data.tenant.version,8);
 const writes=f.calls.filter(c=>c.name==='platform_root_confirm_admin_liff');
 assert.equal(writes.length,1);
 assert.equal(writes[0].args.p_actor,actor);
 assert.equal(writes[0].args.p_tenant_id,tenantId);
 assert.equal(writes[0].args.p_liff_id,'2010791619-valid');
 assert.match(writes[0].args.p_payload_hash,/^[0-9a-f]{64}$/);
});

test('AC-004: root notification LIFF must match its login Channel',async()=>{
 const f=await fixture({root:true});
 const wrong=await f.call('platform.root.notification-recipient.save',{
  tenantId,requestId,expectedVersion:8,loginChannelId:'2999999999',loginLiffId:'2010791619-invalid'});
 assert.equal(wrong.status,400);
 assert.ok(!f.calls.some(c=>c.name==='platform_root_notification_recipient_login_save'));
 const good=await f.call('platform.root.notification-recipient.save',{
  tenantId,requestId,expectedVersion:8,loginChannelId:'2999999999',loginLiffId:'2999999999-valid'});
 assert.equal(good.status,200,JSON.stringify(good.body));
 const write=f.calls.find(c=>c.name==='platform_root_notification_recipient_login_save');
 assert.equal(write.args.p_tenant_id,tenantId);
 assert.equal(write.args.p_login_liff_id,'2999999999-valid');
 assert.match(write.args.p_payload_hash,/^[0-9a-f]{64}$/);
});

test('AC-005: root reads sanitized recipient login assignments but no tokens',async()=>{
 const f=await fixture({root:true});
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,200,JSON.stringify(res.body));
 assert.deepEqual(res.body.data.recipientLogins,[]);
 assert.ok(!JSON.stringify(res).includes('channelAccessToken'));
 const reads=f.calls.filter(c=>c.name==='platform_root_notification_recipient_logins');
 assert.equal(reads.length,1);
});

test('AC-006: member UI no longer renders root-owned credential or LIFF configuration forms',()=>{
 const dir=path.resolve(__dirname,'../');
 const portal=fs.readFileSync(path.join(dir,'admin/merchant-notification-recipients.js'),'utf8');
 const body=fs.readFileSync(path.join(dir,'admin/business-line-settings.js'),'utf8');
 const html=fs.readFileSync(path.join(dir,'platform/index.html'),'utf8');
 assert.match(portal,/panel\.append\(heading,intro,accountInfo,status,countdown,actions\)/);
 assert.match(body,/dataset\.merchantAdminSelfNotice/);
 assert.doesNotMatch(body,/shortcut\.querySelector\('a'\)\.href=.*settings=shared/);
 assert.doesNotMatch(html,/id="assignedAdminLiffSave"/);
 assert.doesNotMatch(html,/id="assignedAdminLiffForm"/);
});

test('AC-007: notification-recipient configuration SQL checks root actor and keeps tenant isolation',()=>{
 const sql=fs.readFileSync(path.join(__dirname,
  '../supabase/migrations/20261203130000_root_owned_admin_liff_recipient_login.sql'),'utf8');
 assert.match(sql,/function public\.platform_root_notification_recipient_login_save/);
 assert.match(sql,/if not public\.platform_is_super_admin\(p_actor\)/);
 assert.match(sql,/where id=p_tenant_id for update/);
 assert.match(sql,/where tenant_id=t\.id and status='active'/);
 assert.match(sql,/revoke all on function public\.platform_root_notification_recipient_login_save/);
});

test('AC-008: feature-only LINE updates reject forged admin identity and permit omitted root fields',async()=>{
 const f=await fixture();
 const base={
  business:merchant,feature:'membership',expectedVersion:7,
  line:{memberChannelId:'2010787602',messagingChannelId:'',
   memberLiffId:'2010787602-member'},
  credentials:{channelAccessToken:'',channelSecret:''}
 };
 const forged=await f.call('platform.line.save',{
  ...base,requestId, line:{...base.line,adminChannelId:'2999999999',
   adminLiffId:'2999999999-forged'}
 });
 assert.equal(forged.status,400,JSON.stringify(forged.body));
 assert.equal(forged.body.error.code,'LINE_ADMIN_IDENTITY_IMMUTABLE');
 assert.ok(!f.calls.some(x=>x.name==='platform_save_module_line_for_merchant'));
 const allowed=await f.call('platform.line.save',{...base,requestId:crypto.randomUUID()});
 assert.equal(allowed.status,200,JSON.stringify(allowed.body));
 const rpc=f.calls.find(x=>x.name==='platform_save_module_line_for_merchant');
 assert.ok(rpc,'a member-only update must still reach the scoped SQL writer');
 assert.equal(rpc.args.p_tenant_id,tenantId);
 assert.equal(rpc.args.p_line.adminChannelId,'2010791619');
 assert.equal(rpc.args.p_line.adminLiffId,'2010791619-original');
 assert.equal(rpc.args.p_line.memberLiffId,'2010787602-member');
});

test('AC-009: tenant without root Login setup still allows member-only LIFF configuration',async()=>{
 const f=await fixture({withoutRootAdmin:true});
 const res=await f.call('platform.line.save',{
  business:merchant,feature:'membership',expectedVersion:7,requestId:crypto.randomUUID(),
  line:{memberChannelId:'2010787602',messagingChannelId:'',memberLiffId:'2010787602-member'},
  credentials:{channelAccessToken:'',channelSecret:''}
 });
 assert.equal(res.status,200,JSON.stringify(res.body));
 const write=f.calls.find(x=>x.name==='platform_save_module_line_for_merchant');
 assert.ok(write);
 assert.equal(write.args.p_tenant_id,tenantId);
 assert.equal(write.args.p_line.adminChannelId,'');
 assert.equal(write.args.p_line.adminLiffId,'');
 assert.equal(write.args.p_line.memberLiffId,'2010787602-member');
});


test('AC-LIFF-001: root can replace only the confirmed tenant LIFF without staging or rewriting notification credentials',async()=>{
 const f=await fixture({root:true});
 const response=await f.call('platform.root.admin-line.confirm',{
  tenantId,expectedVersion:7,requestId,adminLiffId:'2010791619-replacement'
 });
 assert.equal(response.status,200,JSON.stringify(response));
 const writes=f.calls.filter(item=>item.name.startsWith('platform_root_')&&!item.name.endsWith('_assignments'));
 assert.deepEqual(writes.map(item=>item.name),['platform_root_confirm_admin_liff']);
 assert.equal(writes[0].args.p_tenant_id,tenantId);
 assert.equal(writes[0].args.p_liff_id,'2010791619-replacement');
 assert.equal(writes[0].args.p_expected_version,7);
});

test('AC-LIFF-002: root-only LIFF replacement is refused for delegated merchant managers',async()=>{
 const f=await fixture();
 const response=await f.call('platform.root.admin-line.confirm',{
  tenantId,expectedVersion:7,requestId,adminLiffId:'2010791619-replacement'
 });
 assert.equal(response.status,403);
 assert.equal(response.body.error?.code,'PLATFORM_ADMIN_REQUIRED');
 assert.equal(f.calls.filter(item=>item.name==='platform_root_confirm_admin_liff').length,0);
});

test('AC-LIFF-003: Platform offers a LIFF-only update independent of notification form submission',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../platform/index.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
 assert.match(html,/id="rootLiffOnlySave"/);
 assert.match(html,/只更換管理端 LIFF/);
 assert.match(js,/el\('rootLiffOnlySave'\)\?\.addEventListener\('click'/);
 assert.match(js,/request\('platform\.root\.admin-line\.confirm'/);
 assert.match(js,/rootLiffOnlyPending/);
 assert.match(js,/assigned.*login_channel_id/);
 assert.match(js,/rootLineTenant\.version/);
 const action=js.split("  el('rootLiffOnlySave')?.addEventListener('click',async()=>{")[1]
  ?.split("  el('rootLineCancel')?.addEventListener")[0];
 assert.ok(action,'LIFF-only click handler must exist');
 assert.match(action,/assignedRootLogin\(rootLineTenant\)!==active/,'only active Login Channel is accepted');
 assert.match(action,/request\('platform\.root\.admin-line\.confirm',rootLiffOnlyPending\)/);
 assert.doesNotMatch(action,/platform\.root\.admin-line\.save|platform\.root\.notification-recipient\.save/,'the dedicated action must not alter notification settings');
 assert.match(action,/if\(!error\.uncertain\)rootLiffOnlyPending=null/,'uncertain writes must reuse request ID');
});

test('AC-LIFF-004: scoped admin entry keeps tenant LIFF while unscoped admin retains recovery fallback',()=>{
 const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../config/testing/config.json'),'utf8'));
 const business=fs.readFileSync(path.join(__dirname,'../business-context.js'),'utf8');
 assert.equal(config.adminLiffId,'2010791619-vhevCvvD');
 assert.match(business,/config\.adminLiffId=!legacy&&/);
 assert.match(business,/\? selectedLiff : originalAdminLiff\.get\(config\)/);
});

test('AC-LIFF-005: existing SQL root LIFF update preserves notification routes and binds the merchant',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261203130000_root_owned_admin_liff_recipient_login.sql'),'utf8');
 const section=sql.split('create or replace function public.platform_root_notification_recipient_login_save')[0];
 assert.match(section,/platform_is_super_admin\(p_actor\)/);
 assert.match(section,/where tenant_id=t\.id for update/);
 assert.match(section,/line_config=coalesce\(line_config/);
 assert.doesNotMatch(section,/delete from platform_private\.module_notification_routes/);
 assert.doesNotMatch(section,/update platform_private\.module_notification_routes/);
});
