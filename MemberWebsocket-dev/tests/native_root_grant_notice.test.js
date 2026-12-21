'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
test('native grant notices keep preset, recipient and dispatch proof scoped and never retry an award',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='same-merchant',tenantId='01234567-89ab-4def-8123-123456789abc';
 const actor='U'+'1'.repeat(32),lineUserId='U'+'2'.repeat(32),requestId='71000000-0000-4000-8000-00000000001d';
 const memberId='71000000-0000-4000-8000-00000000001e';
 const features={membership:true,points:true,booking:true};let live={business,tenantId,actor,features};
 let writes=[],sends=[],afterCommit=()=>{},presetReads=0,proofOverride={},mode='fresh';
 const proof={lineUserId,memberId,requestId,points:[{cardId:'PC-one',amount:2}],serviceMinutes:30,presetMessage:'純合成通知'};
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('ordinary identity is not the scope'),
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:live}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='consume_api_rate_limit')return {data:true};
   assert.ok(['platform_root_native_member_manual_grant','platform_root_native_service_grant_add'].includes(name));
   writes.push([name,args]);afterCommit();
   if(mode==='badPreset')return {error:{message:'MESSAGE_PRESET_NOT_AVAILABLE'}};
   return {data:mode==='replay'?{applied:false,alreadyApplied:true}:{applied:true,preview:{},notificationProof:{...proof,...proofOverride}}};
  }},
  readNativeGrantNoticePresets:async target=>{
   assert.deepEqual(target,{tenantId});presetReads++;
   return {presets:[{presetId:'PR-one',title:'清單',message:'合成文字',status:'active',secret:'not for browser'},
    {presetId:'PR-off',title:'停用',message:'不應讀取',status:'inactive'}]};
  },
  sendNativeGrantNotice:async(target,data,byService,authorize)=>{
   assert.deepEqual(target,{tenantId,business});assert.deepEqual(data,proof);
   await authorize();sends.push({byService});
   if(mode==='deliveryError')throw Error('mock failure');
   return {status:'sent',message:'已送出',secret:'not for browser'};
  },
 });
 const send=body=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({business,surface:'admin',workbenchSession:'a'.repeat(64),...body})}));
 const presets={action:'admin.member-grants.notice-presets'};
 const manual={action:'admin.member-grants.add',lineUserId,requestId,points:proof.points,serviceTime:{minutes:30},messagePresetId:'PR-one'};
 const service={action:'admin.service-grants.add',lineUserId,requestId,items:[{serviceId:memberId,quantity:1}],expectedPreview:{}};
 assert.equal((await send({...presets,tenantId})).status,400);
 assert.equal((await send({...presets,business:'other-shop'})).status,401);
 const list=await send(presets);assert.equal(list.status,200);assert.equal(list.headers.get('cache-control'),'no-store');
 assert.deepEqual((await list.json()).data,{presets:[{presetId:'PR-one',title:'清單',message:'合成文字',status:'active'}]});
 assert.equal(presetReads,1);
 assert.equal((await send({...manual,messagePresetId:'other shop!'})).status,400);assert.equal(writes.length,0);
 assert.deepEqual((await (await send(manual)).json()).data,{applied:true,alreadyApplied:false,notification:{status:'sent',message:'已送出'}});
 assert.equal(writes[0][1].p_message_preset_id,'PR-one');
 const serviceDone=(await (await send(service)).json()).data;
 assert.deepEqual(serviceDone,{grant:{applied:true,preview:{}},notification:{status:'sent',message:'已送出'}});
 assert.equal(writes[1][1].p_message_preset_id,null);assert.deepEqual(sends,[{byService:false},{byService:true}]);
 mode='replay';assert.equal((await (await send(manual)).json()).data.notification.status,'skipped');assert.equal(sends.length,2);
 mode='badPreset';assert.equal((await send(manual)).status,400);assert.equal(sends.length,2);
 mode='fresh';proofOverride={lineUserId:actor};
 const wrong=await send(manual);assert.equal(wrong.status,200);assert.equal((await wrong.json()).data.notification.status,'unknown');
 assert.equal(sends.length,2);
 proofOverride={};afterCommit=()=>{live={...live,features:{...features,membership:false}};};
 const revoked=await send(manual);assert.equal(revoked.status,200);
 assert.equal((await revoked.json()).data.notification.status,'unknown');assert.equal(sends.length,2);
 afterCommit=()=>{};live={...live,features};mode='deliveryError';
 assert.equal((await (await send(manual)).json()).data.notification.status,'unknown');
 assert.equal(sends.length,3);assert.equal(writes.length,7);
});

test('native notice formats the canonical Flex with bound merchant sender and a stable retry key',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{stripTypeScriptTypes}=require('node:module');
 const file=path.resolve(__dirname,'../supabase/functions/api/index.ts');
 const {buildLineFlexNotice}=await import('../supabase/functions/_shared/line-flex.ts');
 const src=fs.readFileSync(file,'utf8').replace(/^import .*\n/gm,'').replace('export default { fetch:','globalThis.memberApi = { fetch:');
 const target={tenantId:'fixture-tenant',business:'same-merchant'},filtered=[],requests=[],rpcCalls=[];
 const proof={memberId:'member-fixture',lineUserId:'U'+'8'.repeat(32),requestId:'71000000-0000-4000-8000-00000000001d',
  points:[{cardId:'PC-one',amount:2}],serviceMinutes:30,presetMessage:'範本訊息'};
 let active=true,responseMode='ok',token='fixture-merchant-token',auth=0,depth=0;
 const db={from(table){
  const q={select(){return q;},order(){return q;},in(){return q;},eq(...args){filtered.push([table,...args]);return q;},
   async maybeSingle(){return {data:active?{id:proof.memberId,display_name:'測試會員'}:null,error:null};},
   async insert(){return {data:null,error:null};},
   then(ok,err){
    return Promise.resolve({error:null,data:table==='point_cards'?[{id:'card-row',card_id:'PC-one',title:'腳底集點卡'}]
      :table==='point_balances'?[{point_card_id:'card-row',stamps:5}]:[]}).then(ok,err);
   },
  };
  return q;
 },async rpc(name){
  rpcCalls.push(name);
  if(name==='get_line_messaging_token')return {data:token,error:null};
  assert.equal(name,'member_service_minute_totals');return {data:[{member_id:proof.memberId,total_minutes:60}],error:null};
 }};
 const fixture=vm.createContext({businessHandler:(_n,f)=>f,businessEnv:()=>'fixture',businessContext:()=>({features:{points:true,events:false}}),AbortSignal,crypto,Intl,Date,console,
  memberSystemFooter:()=>depth?'商家 會員系統':assert.fail('missing scoped footer'),buildLineFlexNotice, isExpiredCard:()=>false,
  createClient:()=>depth?db:assert.fail('missing verified scope'),
  async withNativeGrantNotice(t,feature,required,authorize,run){
   assert.deepEqual(t,target);assert.equal(feature,'points');assert.deepEqual(Array.from(required),['membership','points']);
   await authorize();depth++;try{return await run();}finally{depth--;}
  },
  async fetch(url,opts){
   assert.ok(depth);assert.equal(url,'https://api.line.me/v2/bot/message/push');assert.ok(opts.signal);
   assert.equal(opts.headers.Authorization,'Bearer fixture-merchant-token');assert.equal(opts.headers['X-Line-Retry-Key'],proof.requestId);
   requests.push(JSON.parse(opts.body));
   if(responseMode==='timeout')throw Error('mock timeout');
   return new Response(null,{status:200});
  },
 });
 vm.runInContext(stripTypeScriptTypes(src),fixture);
 const run=()=>fixture.memberApi.sendNativeGrantNotice(target,proof,false,async()=>{auth++;});
 assert.equal((await run()).status,'sent');
 assert.equal(requests[0].to,proof.lineUserId);
 assert.equal(requests[0].messages[0].type,'flex');
 assert.match(JSON.stringify(requests[0]),/範本訊息.*腳底集點卡.*目前點數.*5.*會員系統/);
 assert.ok(filtered.some(row=>row.join(':')==='members:is_test_account:false'));
 assert.ok(!rpcCalls.includes('issue_eligible_point_tickets'));
 assert.ok(!filtered.some(([table])=>table==='event_tickets'));
 token='';assert.equal((await run()).status,'failed');assert.equal(requests.length,1);
 token='fixture-merchant-token';active=false;assert.equal((await run()).status,'skipped');assert.equal(requests.length,1);
 active=true;responseMode='timeout';assert.equal((await run()).status,'unknown');assert.equal(requests.length,2);assert.equal(auth,4);
});
