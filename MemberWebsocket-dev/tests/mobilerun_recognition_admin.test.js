'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const project='https://bmwhojszsnxliekkhrka.supabase.co',other='https://production.fixture.test';
const tenantId=crypto.randomUUID(),revision=crypto.randomUUID(),operationId=crypto.randomUUID();
const actor='U'+'e'.repeat(32),prefix='platform.root.mobilerun.';
const enabled={tenantId,enabled:true,intervalMinutes:120,revision,ready:false};
const item={operationId,result:'confirmed',capturedAt:Date.now()-5000,
 expiresAt:Date.now()+100000,missing:null,noticeStatus:'pending',notifiedAt:null};
const first={width:1,height:2,rgb:'AQIDBAUG'},second={width:2,height:1,rgb:'BwQDBAUH'};
const historical={operationId:crypto.randomUUID(),capturedAt:Date.now()-300000,result:'confirmed',
 noticeStatus:'accepted',notifiedAt:new Date(Date.now()-270000).toISOString()};

async function send(action,params={},options={}){
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const handler=createPlatformHandler({
  recognitionProjectUrl:options.actual??project,publicSupabaseUrl:options.publicUrl??project,allowedOrigins:new Set(),
  verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
  db:{rpc:async(name,args)=>{
   calls.push({name,args});
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_is_super_admin')return {data:options.admin??true};
   if(name==='platform_is_root_super_admin')return {data:options.root??true};
   if(name==='platform_mobilerun_route_settings')return {data:{mode:'dedicated',names:['甲']}};
   if(name==='platform_mobilerun_delivery_controls')return {data:options.controls};
   if(name==='platform_mobilerun_recognition'||name==='platform_mobilerun_recognition_evidence')
     return {data:options.result,error:options.error};
   throw Error('unmatched rpc');
  }}
 });
 const res=await handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({action:prefix+action,idToken:'synthetic',tenantId,...params})}));
 assert.equal(res.headers.get('cache-control'),'no-store');
 return {status:res.status,payload:await res.json(),calls};
}

test('AC952-SETTINGS-01 only the current TEST root can save a versioned preference or inspect evidence',async()=>{
 const data={enabled:true,intervalMinutes:120,revision:null};
 for(const [action,params] of [['recognition.save',data],['recognition.read',{}],['evidence',{}],['evidence',{operationId}]]){
  for(const opts of [{publicUrl:other},{actual:other},{root:false},{admin:false}]){
   const res=await send(action,params,opts);
   assert.equal(res.status,opts.publicUrl||opts.actual?404:403);
   assert.ok(res.calls.every(c=>!c.name.startsWith('platform_mobilerun')));
  }
 }
 for(const patch of [{enabled:'true'},{intervalMinutes:0},{intervalMinutes:1.5},{intervalMinutes:'30'},
  {intervalMinutes:1441},{revision:'old'},{revision:undefined},{tenantId:null},{ready:true},{room:'unauthorized'}]){
  const res=await send('recognition.save',{...data,...patch});
  assert.equal(res.status,400);
  assert.ok(res.calls.every(c=>c.name!=='platform_mobilerun_recognition'));
 }
 const save=await send('recognition.save',data,{result:{...enabled,internal:'discard'}});
 assert.deepEqual(save.payload,{ok:true,data:enabled});
 assert.deepEqual(save.calls.at(-1),{name:'platform_mobilerun_recognition',args:{
  p_actor:actor,p_tenant:tenantId,p_enabled:true,p_interval:120,p_revision:null,p_action:'save'
 }});
 for(const result of [null,{...enabled,enabled:false},{...enabled,tenantId:crypto.randomUUID()},enabled]){
  const conflict=await send('recognition.save',{...data,revision},{result});
  assert.equal(conflict.status,409);
  assert.equal(conflict.calls.filter(c=>c.name==='platform_mobilerun_recognition').length,1);
 }
 const controls={quota:{available:2},forceAllRooms:{enabled:false,revision:null,eligibleRooms:1},recognition:enabled};
 const read=await send('settings.read',{includeQuota:true},{controls});
 assert.deepEqual(read.payload.data.recognition,enabled);
 assert.equal(read.calls.at(-1).name,'platform_mobilerun_delivery_controls');
 assert.ok(!read.calls.some(c=>c.name==='platform_mobilerun_recognition'));
 const partial=await send('settings.read',{includeQuota:true},{controls:{...controls,recognition:{enabled:false}}});
 assert.equal(partial.payload.data.recognition,null);
 assert.deepEqual(partial.payload.data.quota,controls.quota);
});

test('AC952-SETTINGS-02 never mix images, expose private metadata or serve stale, foreign or ambiguous evidence',async()=>{
 const detail={tenantId,...item,first,second};
 const list=await send('evidence',{},{
   result:{tenantId,items:[{...detail,private:'hide'}],history:[{...historical,first}],room:'hide'}
 });
 assert.deepEqual(list.payload,{ok:true,data:{tenantId,items:[item],history:[historical]}});
 const read=await send('evidence',{operationId},{result:{...detail,native:'hide',first:{...first,url:'hide'}}});
 assert.deepEqual(read.payload,{ok:true,data:detail});
 assert.deepEqual(read.calls.at(-1),{name:'platform_mobilerun_recognition_evidence',args:{
   p_actor:actor,p_tenant:tenantId,p_operation:operationId
 }});
 for(const patch of [{operationId:crypto.randomUUID()},{tenantId:crypto.randomUUID()},
   {expiresAt:Date.now()-1},{expiresAt:Date.now()+9999999},{first:null},{second:null},
   {second:{...second,rgb:'https://'}},{first:{...first,width:2049}},{result:'review'},
   {noticeStatus:'accepted'},{noticeStatus:'unknown'},{missing:'second'}]){
  const res=await send('evidence',{operationId},{result:{...detail,...patch}});
  assert.equal(res.status,404);
  assert.doesNotMatch(JSON.stringify(res.payload),/AQID|BwQD|rgb/);
 }
 for(const [result,missing] of [['failed','first'],['review','second']]){
  const marker={tenantId,...item,result,missing,noticeStatus:null,first:null,second:null};
  const response=await send('evidence',{operationId},{result:{...marker,first,second}});
  assert.deepEqual(response.payload,{ok:true,data:marker});
 }
 for(const result of [{tenantId,items:[item,item],history:[]},{tenantId,items:[item],history:[item]},
   {tenantId,items:[],history:[{...historical,capturedAt:Date.now()-8*86400000}]}]){
  assert.equal((await send('evidence',{},{result})).status,404);
 }
 assert.equal((await send('evidence',{operationId,merchantId:tenantId})).status,400);
 assert.equal((await send('evidence',{operationId:'invalid'})).status,400);
 const denied=await send('evidence',{operationId},{error:{message:'sensitive'},result:detail});
 assert.equal(denied.status,404);
 assert.doesNotMatch(JSON.stringify(denied.payload),/sensitive|AQID|BwQD/);
});
