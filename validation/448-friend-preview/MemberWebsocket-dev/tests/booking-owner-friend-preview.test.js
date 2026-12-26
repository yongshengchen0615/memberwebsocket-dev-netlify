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
  TextEncoder,ReadableStream,Response,cors:()=>({}),setTimeout,clearTimeout};
 vm.createContext(context);
 vm.runInContext(stripTypeScriptTypes(readFn('async function readOwnerFriendRewardPreview(','async function slots(')+'\n'+
    readFn('async function bookingSlotWithOwnerPreview(','serveBusiness(')),{mode:'strip'}),context);
 return {context,setContext:value=>{contextValue=value;}};
}
const plain=value=>JSON.parse(JSON.stringify(value));
const A='20000000-0000-4000-8000-000000000001',B='20000000-0000-4000-8000-000000000002';
const owner='30000000-0000-4000-8000-000000000001';
const group=()=>({
 settings:{primary_technician_id:A,primary_technician_ids:[A]},
 staffParticipants:[
  {technicianId:A,items:[{serviceId:'s1',quantity:2},{serviceId:'s2',quantity:1}],
   services:[{id:'s1',counts_toward_membership:true,is_active:true,duration_minutes:30},{id:'s2',counts_toward_membership:false,is_active:true,duration_minutes:50}]},
  {technicianId:B,friendMemberId:'private-companion',items:[{serviceId:'s3',quantity:1}],services:[{id:'s3',counts_toward_membership:true,is_active:true,duration_minutes:90}]}
 ]
});
test('AC448-FRIEND-READ-01 existing quote uses authenticated owner and actual counted items, never companion identity or unverified percentages',async()=>{
 const h=await setup(),calls=[];
 const client={rpc:async(name,args)=>{calls.push([name,plain(args)]);return {data:[{minutes:6,names:['QA inviter'],tierKey:'private',id:'private'},{minutes:0,names:['bad']},{minutes:5,names:[]}],error:null};}};
 const selected=group();selected.memberId='untrusted-owner';selected.staffParticipants[0].memberId='untrusted-owner';
 assert.deepEqual(plain(await h.context.readOwnerFriendRewardPreview(client,{id:owner},selected,'',true)),{friendRewards:[{minutes:6,names:['QA inviter']}]});
 assert.deepEqual(calls,[['booking_owner_friend_reward_preview',{p_owner:owner,p_technician:A,p_service_minutes:60,p_booking:null}]]);
 selected.staffParticipants[0].technicianId=B;
 assert.equal(await h.context.readOwnerFriendRewardPreview(client,{id:owner},selected,'',true),undefined);
 selected.staffParticipants[0].technicianId=A;
 h.setContext({features:{membership:false,booking:true},entitlements:{}});
 assert.equal(await h.context.readOwnerFriendRewardPreview(client,{id:owner},selected,'',true),undefined);
 h.setContext({features:{membership:true,booking:true},entitlements:{membershipTierEnabled:false}});
 assert.equal(await h.context.readOwnerFriendRewardPreview(client,{id:owner},selected,'',true),undefined);
 assert.equal(calls.length,1);
});
test('AC448-FRIEND-READ-02 optional failure or expired deadline returns no reward and never blocks the ordinary quote',async()=>{
 const h=await setup(),selected=group();
 const preview=await h.context.readOwnerFriendRewardPreview({rpc:async()=>{throw Error('synthetic');}},{id:owner},selected,'',true);
 assert.equal(preview,undefined);
 const result=await h.context.bookingSlotWithOwnerPreview({},undefined,{totalAmount:100},[{available:true}].values(),Promise.reject(Error('optional')));
 assert.deepEqual(plain(result),{totalAmount:100,slots:[{available:true}]});
 h.context.setTimeout=fn=>{fn();return 1;};
 h.context.clearTimeout=()=>{};
 const timed=await h.context.readOwnerFriendRewardPreview({rpc:()=>new Promise(()=>{})},{id:owner},selected,'',true);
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
