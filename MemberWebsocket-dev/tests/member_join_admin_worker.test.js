const {test}=require('node:test'),assert=require('node:assert/strict');
const ID='30000000-0000-4000-8000-000000000003';
const TENANT='40000000-0000-4000-8000-000000000004';
const TARGET='U'+'9'.repeat(32);
const CHANNEL='2010123456';
const NOW=Date.parse('2026-12-25T00:00:00Z');
const TOKEN='synthetic-admin-token';
const baseContext={id:TENANT,features:{membership:true,booking:true},module_line:{booking:{notifications:{admin:{mode:'custom',channelId:CHANNEL}}}}};
async function fixture(opts={}){
 const {dispatchMemberJoinAdminNotices}=await import('../supabase/functions/scheduled-grant-messages/member-join-admin-notices.mjs');
 const calls=[],receipts=[],requests=[],modules=[];
 const ctx=opts.context===undefined?baseContext:opts.context;
 const db={async rpc(name,args){
  calls.push({name,args});
  assert.ok(!Object.hasOwn(args,'p_tenant_id'),'tenant comes only from verified adapter');
  if(name==='platform_queue_member_join_admin_notices')return {data:1,error:opts.queueError||null};
  if(name==='platform_claim_member_join_admin_notices')return {data:opts.jobs??[{id:ID,attempt:1}],error:null};
  if(name==='platform_read_member_join_admin_notice')return {data:opts.proof===undefined?{recipientId:TARGET,channelId:CHANNEL,leaseUntil:new Date(NOW+90_000).toISOString()}:opts.proof,error:opts.readError||null};
  if(name==='platform_finish_member_join_admin_notice'){receipts.push(args);return {data:opts.finishOk!==false,error:null};}
  throw Error('unexpected RPC '+name);
 }};
 const run=()=>dispatchMemberJoinAdminNotices(db,{
  context:()=>ctx,
  withAdminScope:async fn=>{modules.push('booking');if(opts.scopeError)throw Error('not allowed');return fn();},
  adminToken:()=>opts.token===undefined?TOKEN:opts.token,
  fetchImpl:async(url,init)=>{
   requests.push({url,headers:new Headers(init.headers),body:JSON.parse(init.body)});
   if(opts.networkError)throw Error('unknown network result');
   return new Response('',{status:opts.status??200,headers:opts.acceptedId?{'x-line-accepted-request-id':opts.acceptedId}:{}});
  },now:()=>NOW
 });
 return {run,calls,receipts,requests,modules};
}
test('AC444-004 verified tenant worker sends only a minimal new-member notice through its explicit admin OA and stable job key',async()=>{
 const f=await fixture(),result=await f.run();
 assert.equal(result.sent,1);assert.equal(result.queued,1);assert.deepEqual(f.modules,['booking']);
 assert.equal(f.requests.length,1);
 const req=f.requests[0];
 assert.equal(req.url,'https://api.line.me/v2/bot/message/push');
 assert.equal(req.headers.get('Authorization'),'Bearer '+TOKEN);
 assert.equal(req.headers.get('X-Line-Retry-Key'),ID);
 assert.deepEqual(req.body,{to:TARGET,messages:[{type:'text',text:'有新會員成功加入，請至會員管理查看。'}]});
 assert.deepEqual(f.receipts,[{p_id:ID,p_attempt:1,p_result:'sent'}]);
});
test('AC444-005 revoked, wrong-channel, expired, missing admin token and non-tenant cases send nothing',async()=>{
 for(const opts of [
  {context:null},{context:{...baseContext,features:{membership:false,booking:true}}},
  {context:{...baseContext,module_line:{booking:{notifications:{admin:{mode:'inherit',channelId:CHANNEL}}}}}},
  {proof:null},{proof:{recipientId:TARGET,channelId:'2010123457',leaseUntil:new Date(NOW+90_000).toISOString()}},
  {proof:{recipientId:TARGET,channelId:CHANNEL,leaseUntil:new Date(NOW+100).toISOString()}},
  {proof:{recipientId:'invalid',channelId:CHANNEL,leaseUntil:new Date(NOW+90_000).toISOString()}},
  {readError:true},{token:''},{scopeError:true},{queueError:true}
 ]){
  const f=await fixture(opts),result=await f.run();
  assert.equal(result.sent,0);assert.equal(f.requests.length,0,JSON.stringify(opts));
  if(opts.context===null)assert.equal(f.calls.length,0);
 }
});
test('AC444-006 LINE outcomes: accepted retry key is sent, only explicit refusal retries, uncertain transport never automatically retries',async()=>{
 for(const [opts,outcome] of [
  [{status:409,acceptedId:'accepted-original'},'sent'],
  [{status:409},'uncertain'],[{status:429},'retry'],[{status:503},'uncertain'],
  [{status:403},'failed'],[{networkError:true},'uncertain'],[{finishOk:false},'sent']
 ]){
  const f=await fixture(opts),result=await f.run();
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].headers.get('X-Line-Retry-Key'),ID);
  assert.equal(f.receipts[0].p_result,outcome);
  assert.equal(result.sent,outcome==='sent'&&opts.finishOk!==false?1:0);
 }
});
