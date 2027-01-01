const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {stripTypeScriptTypes}=require('node:module');
const action='admin.member-records.list',lineUserId='U'+'2'.repeat(32);
const page={filter:'all',subfilter:'all'};
const key=['2027-01-01T00:00:00.123456+00:00',1,'01000000-0000-4000-8000-000000000001','M-A'];
async function setup(){
 const {PlatformError}=await import('../supabase/functions/_shared/platform-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const src=fs.readFileSync(path.join(__dirname,'../supabase/functions/api/index.ts'),'utf8')
   .replace(/^import .*\n/gm,'').replace('export default { fetch:','globalThis.memberApi = { fetch:');
 const calls=[],features={membership:true,points:false,events:false,calendar:true,booking:false};
 let grants=['membership.records-scoped','membership.records'];
 const context=vm.createContext({businessHandler:(_,fn)=>fn,businessContext:()=>({features}),PlatformError,console,
   requireActiveAdminContract:async()=>{assertOperatorAction(grants,'api',action,{});return {status:'active'};}});
 vm.runInContext(stripTypeScriptTypes(src),context);
 const db={rpc:async(name,args)=>{
   calls.push({name,args});
   return {data:{items:[{recordId:'presence:a',recordCategory:'presence',displayName:'王小姐',memberCode:'M-A'}],next:key}};
 }};
 return {calls,features,revoke:()=>{grants=['membership.records-scoped'];},
  ordinary:body=>context.handleAction(db,{lineUserId},action,body),
  native:body=>context.memberApi.readNativeAdminMemberWorkspace(db,action,body,features)};
}
test('AC489-01 real ordinary and native handlers use one bounded RPC and preserve cursor precision',async()=>{
 const h=await setup();
 for(const send of [h.ordinary,h.native]){
  const result=await send({usagePage:page,features:{points:true}});
  assert.equal(result.records.presence[0].displayName,'王小姐');
  assert.equal(result.nextCursor,JSON.stringify(key));
  assert.equal(h.calls.at(-1).args.p_line_user_id,null);
  await send({usagePage:{...page,cursor:result.nextCursor},lineUserId});
  const {name,args}=h.calls.at(-1);
  assert.equal(name,'member_usage_page');
  assert.equal(args.p_line_user_id,lineUserId);
  assert.equal(args.p_features.points,false);
  assert.deepEqual([...args.p_before],key);
 }
 assert.equal(h.calls.length,4);
 h.revoke();
 await assert.rejects(h.ordinary({usagePage:page}),{status:403});
 assert.equal(h.calls.length,4);
});
test('AC489-03 malformed usage filters, member and cursor never widen a read',async()=>{
 const h=await setup();
 for(const send of [h.ordinary,h.native]){
  for(const input of [
   {lineUserId:''},{lineUserId:null},{lineUserId:'U'},{usagePage:null},{usagePage:[]},
   {usagePage:{...page,limit:999}},{usagePage:{filter:'audit',subfilter:'all'}},
   {usagePage:{filter:'presence',subfilter:'completed'}},
   ...['',123,'{}','null','bad',JSON.stringify(['invalid',...key.slice(1)]),JSON.stringify(['2027-02-31T00:00:00Z',...key.slice(1)]),JSON.stringify([...key,'more'])].map(cursor=>({usagePage:{...page,cursor}}))
  ])await assert.rejects(send({usagePage:page,...input}),{status:400});
 }
 assert.equal(h.calls.length,0);
});

test('AC489-03 root workbench denies another merchant, changed grants or revocation before releasing a page',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const h=await setup(),origin='https://fixture.test',business='usage-merchant',tenantId='01234567-89ab-4def-8123-123456789abc';
 const session={business,actor:lineUserId,tenantId,features:{...h.features}};
 let update=null;
 const handler=createPlatformHandler({
  allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('unexpected merchant login'),
  db:{async rpc(name,args){
   if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,false);return {data:true};}
   assert.equal(name,'platform_root_merchant_workbench_session');
   assert.equal(args.p_surface,'admin');
   if(args.p_slug!==business)return {error:{message:'WORKBENCH_SESSION_INVALID'}};
   return {data:structuredClone(session)};
  }},
  readNativeMemberWorkspace:async(tenant,operation,input)=>{
   assert.equal(tenant.tenantId,tenantId);
   assert.equal(operation,action);
   const data=await h.native(input);
   update?.();
   return data;
  },
 });
 const send=(input={})=>handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',{
  method:'POST',headers:{Origin:origin},body:JSON.stringify({business,action,surface:'admin',workbenchSession:'a'.repeat(64),usagePage:page,...input})}));
 const complete=await send();
 assert.equal(complete.status,200);
 assert.equal((await complete.json()).data.records.presence[0].displayName,'王小姐');
 for(const [body,status] of [[{surface:'frontdesk'},403],[{business:'other-merchant'},401],[{runtimeSchema:'public'},400],
    [{lineUserId:''},400],[{usagePage:{...page,offset:40}},400]])assert.equal((await send(body)).status,status);
 assert.equal(h.calls.length,1);
 for(const change of [()=>{session.features.calendar=false;},()=>{session.features.membership=false;}]){
  update=change;
  const rejected=await send({usagePage:{...page,cursor:JSON.stringify(key)},lineUserId});
  assert.equal(rejected.status,403);
  assert.doesNotMatch(await rejected.text(),/王小姐/);
 }
 assert.equal((await send()).status,403);
 assert.equal(h.calls.length,3);
});
