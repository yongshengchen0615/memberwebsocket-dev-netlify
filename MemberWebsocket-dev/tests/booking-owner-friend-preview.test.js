const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {stripTypeScriptTypes}=require('node:module');
const {pathToFileURL}=require('node:url');
const root=path.join(__dirname,'..');

async function setup(){
 const api=fs.readFileSync(path.join(root,'supabase/functions/booking-group-slots-api/index.ts'),'utf8');
 const readFn=(start,end)=>{const pos=api.indexOf(start),last=api.indexOf(end,pos);assert.ok(pos>=0&&last>pos);return api.slice(pos,last);};
 const {activityExclusiveTechnicianIds}=await import(pathToFileURL(path.join(root,'supabase/functions/_shared/member-booking-technician-policy.mjs')));
 let contextValue={features:{membership:true,booking:true},entitlements:{}};
 const context={activityExclusiveTechnicianIds,businessContext:()=>contextValue,
  AbortController,TextEncoder,ReadableStream,Response,cors:()=>({}),setTimeout,clearTimeout};
 vm.createContext(context);
 vm.runInContext(stripTypeScriptTypes(readFn('async function readOwnerRewardPreview(','async function handleRequest('),{mode:'strip'}),context);
 return {context,setContext:value=>{contextValue=value;}};
}
const plain=value=>JSON.parse(JSON.stringify(value));
const A='20000000-0000-4000-8000-000000000001',B='20000000-0000-4000-8000-000000000002';
const owner='30000000-0000-4000-8000-000000000001';
const group=()=>({
 settings:{primary_technician_id:A,primary_technician_ids:[A]},
 participants:[{},{}],
 staffParticipants:[
  {technicianId:A,items:[{serviceId:'s1',quantity:2},{serviceId:'s2',quantity:1}],
   services:[{id:'s1',counts_toward_membership:true,is_active:true,duration_minutes:30,price_amount:100,service_type:'QA'},{id:'s2',counts_toward_membership:false,is_active:true,duration_minutes:50,price_amount:150,service_type:'Other'}]},
  {technicianId:B,friendMemberId:'private-companion',items:[{serviceId:'s3',quantity:1}],services:[{id:'s3',counts_toward_membership:true,is_active:true,duration_minutes:90}]}
 ]
});
test('AC448-FRIEND-READ-01 existing quote uses authenticated owner and actual counted items, never companion identity or unverified percentages',async()=>{
 const h=await setup(),calls=[];
 const client={rpc:(name,args)=>({abortSignal:async signal=>{assert.equal(signal.aborted,false);calls.push([name,plain(args)]);return {data:{friendRewards:[{minutes:6,names:['QA inviter'],tierKey:'private',id:'private'},{minutes:0,names:['bad']},{minutes:5,names:[]}],activityMinutes:12,activityPoints:[{pointCardTitle:'QA card',points:2,id:'private'},{pointCardTitle:'bad',points:0}],companionRate:11},error:null};}})};
 const selected=group();selected.memberId='untrusted-owner';selected.staffParticipants[0].memberId='untrusted-owner';
 assert.deepEqual(plain(await h.context.readOwnerRewardPreview(client,{id:owner},selected,'2026-12-28','',true)),{friendRewards:[{minutes:6,names:['QA inviter']}],activityMinutes:12,activityPoints:[{pointCardTitle:'QA card',points:2}],companionRate:11,companionMinutesByPosition:[90]});
 assert.deepEqual(calls,[['booking_owner_rewards_preview',{p_owner:owner,p_technician:A,p_date:'2026-12-28',p_party:2,p_items:[{service_id:'s1',quantity:2,unit_price:100,duration_minutes:30,service_type:'QA',counts_toward_membership:true},{service_id:'s2',quantity:1,unit_price:150,duration_minutes:50,service_type:'Other',counts_toward_membership:false}],p_service_minutes:60,p_booking:null}]]);
 selected.staffParticipants[0].technicianId=B;
 assert.equal(await h.context.readOwnerRewardPreview(client,{id:owner},selected,'2026-12-28','',true),undefined);
 selected.staffParticipants[0].technicianId=A;
 h.setContext({features:{membership:false,booking:true},entitlements:{}});
 assert.equal(await h.context.readOwnerRewardPreview(client,{id:owner},selected,'2026-12-28','',true),undefined);
 h.setContext({features:{membership:true,booking:true},entitlements:{membershipTierEnabled:false}});
 assert.equal(await h.context.readOwnerRewardPreview(client,{id:owner},selected,'2026-12-28','',true),undefined);
 assert.equal(calls.length,1);
});
test('AC448-FRIEND-READ-02 optional failure or expired deadline returns no reward and never blocks the ordinary quote',async()=>{
 const h=await setup(),selected=group();
 const preview=await h.context.readOwnerRewardPreview({rpc:()=>({abortSignal:async()=>{throw Error('synthetic');}})},{id:owner},selected,'2026-12-28','',true);
 assert.equal(preview,undefined);
 const result=await h.context.bookingSlotWithOwnerPreview({},undefined,{totalAmount:100},[{available:true}].values(),Promise.reject(Error('optional')));
 assert.deepEqual(plain(result),{totalAmount:100,slots:[{available:true}]});
 h.context.setTimeout=fn=>{fn();return 1;};
 h.context.clearTimeout=()=>{};
 const timed=await h.context.readOwnerRewardPreview({rpc:()=>({abortSignal:()=>new Promise(()=>{})})},{id:owner},selected,'2026-12-28','',true);
 assert.equal(timed,undefined);
});
test('AC448-FRIEND-READ-03 actual slot stream publishes early batches before unresolved preview and final metadata only after it',async()=>{
 const h=await setup();let resolvePreview;
 const preview=new Promise(resolve=>{resolvePreview=resolve;});
 const source=Array.from({length:10},(_,i)=>({available:true,i}));
 const response=await h.context.bookingSlotWithOwnerPreview({slotStream:1},'https://fixture.test',{totalAmount:100},source.values(),preview);
 const reader=response.body.getReader(),decoder=new TextDecoder();
 const first=JSON.parse(decoder.decode((await reader.read()).value));
 assert.equal(first.type,'batch');assert.equal(first.slots.length,8);
 const second=JSON.parse(decoder.decode((await reader.read()).value));
 assert.equal(second.type,'batch');assert.equal(second.slots.length,2);
 resolvePreview({friendRewards:[{minutes:6,names:['QA inviter']}]});
 const final=JSON.parse(decoder.decode((await reader.read()).value));
 assert.deepEqual(final,{type:'done',data:{totalAmount:100,ownerRewardPreview:{friendRewards:[{minutes:6,names:['QA inviter']}]}}});
 assert.equal((await reader.read()).done,true);
});
test('AC448-FRIEND-READ-04 second activity technician gets one bounded read and slow preview releases its request',async()=>{
 const h=await setup(),selected=group();
 selected.settings.primary_technician_ids=[A,B];
 selected.staffParticipants[0].technicianId=B;
 let expire,aborted=false,cleared=0,reads=0;
 h.context.setTimeout=(fn,ms)=>{assert.equal(ms,700);expire=fn;return 17;};
 h.context.clearTimeout=id=>{assert.equal(id,17);cleared++;};
 const client={rpc:(name,args)=>{
  assert.equal(name,'booking_owner_rewards_preview');
  assert.equal(args.p_technician,B);
  assert.equal(args.p_owner,owner);
  reads++;
  return {abortSignal:signal=>new Promise(resolve=>{
   signal.addEventListener('abort',()=>{aborted=true;resolve({error:'cancelled'});},{once:true});
  })};
 }};
 const result=h.context.readOwnerRewardPreview(client,{id:owner},selected,'2026-12-28','',true);
 assert.equal(reads,1);
 expire();
 assert.equal(await result,undefined);
 assert.equal(aborted,true);
 assert.equal(cleared,1);
});
