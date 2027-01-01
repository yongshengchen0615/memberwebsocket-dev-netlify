const test=require('node:test'),assert=require('node:assert/strict');
const source=()=>import('../supabase/functions/_shared/merchant-forwarding-usage.mjs');
const tenantId='10000000-0000-4000-8000-000000000001',projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
test('AC-RELAY-QUOTA-004 read-only usage uses verified current tenant, no write revision or room names',async()=>{
 const {readMerchantForwardingUsage}=await source();const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{expiresAt:'2027-01-01T04:00:00Z',forwardingQuota:{unlimited:false,available:0,reserved:2,revision:'secret-write-revision',names:['合成聊天室']}}};}};
 assert.equal(await readMerchantForwardingUsage({db,verified:false,tenantId,projectUrl}),null);
 assert.deepEqual(calls,[]);
 const view=await readMerchantForwardingUsage({db,verified:true,tenantId,projectUrl,expiresAt:null});
 assert.deepEqual(view,{expiresAt:'2027-01-01T04:00:00Z',forwardingQuota:{unlimited:false,available:0,reserved:2}});
 assert.deepEqual(calls,[{name:'platform_mobilerun_merchant_usage',args:{p_tenant:tenantId}}]);
 const production=await readMerchantForwardingUsage({db,verified:true,tenantId,projectUrl:'https://production.fixture.test',expiresAt:null});
 assert.deepEqual(production,{expiresAt:null,forwardingQuota:null});assert.equal(calls.length,1);
 assert.deepEqual(await readMerchantForwardingUsage({db:{rpc:async()=>({error:{message:'unavailable'}})},verified:true,tenantId,projectUrl,expiresAt:null}),{expiresAt:null,forwardingQuota:null});
});
test('AC-493-05: current business start travels with the existing usage projection, no extra RPC',async()=>{
 const {readMerchantForwardingUsage}=await source();
 let reads=0;
 const startsAt='2027-01-01T04:00:00Z';
 const db={rpc:async()=>{reads++;return {data:{expiresAt:null,forwardingQuota:null}};}};
 const view=await readMerchantForwardingUsage({db,verified:true,tenantId,projectUrl,startsAt,expiresAt:null});
 assert.equal(reads,1);assert.deepEqual(view,{startsAt,expiresAt:null,forwardingQuota:null});
});
