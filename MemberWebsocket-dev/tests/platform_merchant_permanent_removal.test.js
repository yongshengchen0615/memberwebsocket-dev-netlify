const {test}=require('node:test');
const assert=require('node:assert/strict');

const rootLine='U'+'1'.repeat(32);
const merchantId='00000000-0000-4000-8000-000000000111';
const differentMerchantId='00000000-0000-4000-8000-000000000112';
const requestId='00000000-0000-4000-8000-000000000113';
const inputs={tenantId:merchantId,expectedVersion:5,confirmationSlug:'first-shop',requestId};
const prefix=merchantId+'/';

async function fixture({root=true,files=[],failure=false,finishStatus='removed'}={}){
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const db={
  async rpc(name,args){
   calls.push([name,args]);
   if(name==='consume_api_rate_limit'||name==='platform_is_super_admin')return {data:name==='consume_api_rate_limit'||root};
   if(name==='platform_root_purge_merchant_operator')return {data:{status:'removed'}};
   if(name==='platform_root_merchant_removal_start'){
    assert.deepEqual(args,{p_actor:rootLine,p_tenant_id:merchantId,p_expected_version:5,p_confirmation_slug:'first-shop',p_request_id:requestId});
    return {data:{status:'removing',files}};
   }
   if(name==='platform_root_merchant_removal_finish'){
    assert.deepEqual(args,{p_actor:rootLine,p_tenant_id:merchantId,p_request_id:requestId});
    return {data:{status:finishStatus}};
   }
   throw new Error('Unexpected RPC: '+name);
  },
  storage:{from(bucket){return {async remove(paths){
   calls.push(['storage.remove',{bucket,paths}]);
   return failure?{error:{message:'internal storage error'}}:{data:[]};
  }};}}
 };
 const handler=createPlatformHandler({
  db,verifyIdentity:async()=>({lineUserId:rootLine,displayName:'root',issuedAtMs:Date.now()}),
  allowedOrigins:new Set(),publicSupabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',
  encryptionKey:async()=>Buffer.alloc(32,42).toString('base64'),
 });
 return {calls,async remove(payload=inputs,action='platform.root.merchant.remove'){
  const response=await handler(new Request('https://test.example/',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({action,idToken:'synthetic',...payload})}));
  return {status:response.status,body:await response.json()};
 }};
}

test('permanent removal never starts for non-platform administrators',async()=>{
 const f=await fixture({root:false});
 assert.equal((await f.remove()).status,403);
 assert.equal(f.calls.some(([name])=>name.includes('merchant_removal')||name==='storage.remove'),false);
});

test('merchant removal requires explicit, well-formed confirmation and a current version',async()=>{
 const f=await fixture();
 for(const payload of [{...inputs,confirmationSlug:undefined},{...inputs,expectedVersion:0},{...inputs,confirmationSlug:'../first-shop'}]){
  assert.equal((await f.remove(payload)).status,400);
 }
 assert.equal(f.calls.some(([name])=>name.includes('merchant_removal')),false);
});

test('merchant removal deletes exact-scope Storage objects before finalizing',async()=>{
 const path=prefix+'synthetic/receipt.png';
 const f=await fixture({files:[{bucket:'booking-receipts',path}]});
 const res=await f.remove();
 assert.equal(res.status,200,JSON.stringify(res.body));
 assert.deepEqual(f.calls.slice(-3).map(x=>x[0]),['platform_root_merchant_removal_start','storage.remove','platform_root_merchant_removal_finish']);
 assert.deepEqual(f.calls.at(-2)[1],{bucket:'booking-receipts',paths:[path]});
});

test('a manifest from another tenant never reaches Storage or finalization',async()=>{
 const path=differentMerchantId+'/synthetic/receipt.png';
 const f=await fixture({files:[{bucket:'booking-receipts',path}]});
 const res=await f.remove();
 assert.equal(res.status,503,JSON.stringify(res.body));
 assert.deepEqual(f.calls.slice(-1).map(x=>x[0]),['platform_root_merchant_removal_start']);
});

test('Storage failure does not let the server report merchant removal complete',async()=>{
 const f=await fixture({files:[{bucket:'booking-receipts',path:prefix+'synthetic/receipt.png'}],failure:true});
 const res=await f.remove();
 assert.equal(res.status,503,JSON.stringify(res.body));
 assert.equal(f.calls.at(-1)[0],'storage.remove');
 assert.doesNotMatch(JSON.stringify(res.body),/internal storage error/);
});

test('an unexpected bucket blocks the full batch before any object is deleted',async()=>{
 const path=prefix+'synthetic/receipt.png';
 const f=await fixture({files:[{bucket:'booking-receipts',path},{bucket:'unrelated',path}]});
 const res=await f.remove();
 assert.equal(res.status,503);
 assert.equal(f.calls.some(([name])=>name==='storage.remove'||name.endsWith('_finish')),false);
});

test('a remaining batch is reported as in progress, not removed',async()=>{
 const f=await fixture({finishStatus:'removing'});
 const res=await f.remove();
 assert.equal(res.status,200);
 assert.equal(res.body.data.status,'removing');
});

test('operator removal forwards only the verified actor and single merchant scope',async()=>{
 const target='U'+'2'.repeat(32);
 const f=await fixture();
 const res=await f.remove({tenantId:merchantId,targetLineUserId:target,expectedVersion:4,requestId,actor:target},'platform.root.merchant-operator.purge');
 assert.equal(res.status,200,JSON.stringify(res.body));
 assert.deepEqual(f.calls.at(-1),['platform_root_purge_merchant_operator',{
  p_actor:rootLine,p_tenant_id:merchantId,p_target:target,p_expected_version:4,p_request_id:requestId,
 }]);
});
