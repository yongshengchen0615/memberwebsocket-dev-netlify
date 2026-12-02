const test=require('node:test');
const assert=require('node:assert/strict');

async function makeFixture({root=false,applicant=false}={}){
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_is_super_admin')return {data:root};
   if(name==='platform_root_admin_line_assignments')return {data:[]};
   return {error:{message:'unexpected RPC: '+name}};
 }};
 const identity={lineUserId:'U'+'1'.repeat(32),displayName:'fixture',issuedAtMs:Date.now()-1000};
 const handler=createPlatformHandler({db,verifyIdentity:async()=>identity,
   verifyApplicantIdentity:async()=>identity,allowedOrigins:new Set(),encryptionKey:async()=>new Uint8Array(32)});
 const call=async(action,payload={})=>{
   const response=await handler(new Request('https://local.test',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,idToken:'synthetic',...payload})
   }));
   return {status:response.status,body:await response.json()};
 };
 return {call,calls};
}

test('AC-001: anonymous/non-root cannot list root-managed LINE assignments',async()=>{
 const f=await makeFixture();
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,403);
 assert.equal(res.body.error?.code,'PLATFORM_ADMIN_REQUIRED');
 assert.ok(!f.calls.some(item=>item.name==='platform_root_admin_line_assignments'));
});
test('AC-003: root can read sanitized assignment summary',async()=>{
 const f=await makeFixture({root:true});
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,200);
 assert.deepEqual(res.body.data.assignments,[]);
 assert.ok(!JSON.stringify(res).includes('channelAccessToken'));
});
test('AC-004: malformed root setup rejected before credential or data access',async()=>{
 const f=await makeFixture({root:true});
 for(const input of [
  {adminChannelId:'invalid',notificationMode:'disabled'},
  {adminChannelId:'2011234567',notificationMode:'custom',notificationChannelId:'oops'},
  {adminChannelId:'2011234567',notificationMode:'disabled',notificationChannelId:'2019876543'},
 ]){
  const res=await f.call('platform.root.admin-line.save',{
   tenantId:'00000000-0000-4000-8000-000000000001',
   requestId:'00000000-0000-4000-8000-000000000002',
   expectedVersion:1,...input
  });
  assert.equal(res.status,400);
 }
 assert.ok(!f.calls.some(c=>c.name==='platform_list_tenants'));
});
test('AC-005: merchant cannot submit invalid LIFF IDs for a staged Login Channel',async()=>{
 const f=await makeFixture();
 for(const adminLiffId of ['invalid','https://example.org','2012345678-no valid']) {
  const res=await f.call('platform.assigned-liff.confirm',{
   requestId:'00000000-0000-4000-8000-000000000002',
   expectedVersion:1,adminLiffId
  });
  assert.equal(res.status,400);
 }
 assert.ok(!f.calls.some(c=>c.name==='platform_confirm_assigned_admin_liff'));
});
test('AC-006: root management does not require or change merchant LINE identity at bootstrap',async()=>{
 const f=await makeFixture({root:false});
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,403);
 assert.ok(f.calls.every(c=>!['platform_save_my_line','platform_save_shared_login_for_merchant'].includes(c.name)));
});
