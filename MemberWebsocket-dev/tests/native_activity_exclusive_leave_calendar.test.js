'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

const action='admin.booking.technician-leave.calendar',scope='activity-exclusive';
const business='fixture-shop',origin='https://fixture.test';
const tenantId='01234567-89ab-4def-8123-123456789abc';
const range={startDate:'2032-02-01',endDate:'2032-02-29'};
const a='10000000-0000-4000-8000-000000000010',b='10000000-0000-4000-8000-000000000037';
const first={technicianId:a,displayName:'10',startDate:range.startDate,endDate:range.startDate};
const second={technicianId:b,displayName:'37',startDate:range.endDate,endDate:range.endDate};
const data={scope,technicianIds:[b,a],technicianLeaves:[first,second]};
const session={business,tenantId,actor:'U'+'a'.repeat(32),features:{booking:true}};

async function fixture(write=false){
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const state={session,result:data,calls:[]};
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('ordinary identity not applicable'),
  db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session'){
    assert.equal(args.p_surface,'admin');
    return args.p_slug===business?{data:state.session}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   }
   if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,write);return {data:true};}
   assert.equal(name,'platform_root_native_booking_settings');
   state.calls.push(args);
   return {data:state.result};
  }}});
 state.send=async(fields={},status=200)=>{
  const response=await handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
   body:JSON.stringify({action,business,workbenchSession:'a'.repeat(64),surface:'admin',...range,scope,...fields})}));
  const json=await response.json();
  assert.equal(response.status,status,JSON.stringify(json));
  if(status!==200)assert.equal(json.data,undefined);
  return json.data;
 };
 return state;
}

test('AC505-CAL-EDGE: root forwards only the exclusive range with verified shop and session, preserving legacy reads',async()=>{
 const f=await fixture();
 assert.deepEqual(await f.send({primaryOnly:true,technicianIds:['caller'],p_tenant_id:'caller'}),data);
 const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(['workbench-session',origin,'a'.repeat(64)])).digest('hex');
 assert.deepEqual(f.calls,[{p_action:action,p_slug:business,p_session_hash:hash,p_input:{...range,primaryOnly:false,scope}}]);
 for(const result of [{scope,technicianIds:[],technicianLeaves:[]},{scope,technicianIds:[a,b],technicianLeaves:[second]}]){
  f.result=result;assert.deepEqual(await f.send(),result);
 }
 // Existing primary calendars can overlap the window and repeat one technician.
 f.result={scope:'primary',technicianLeaves:[{...first,startDate:'2032-01-31'},{...second,technicianId:a,displayName:'10'}]};
 assert.deepEqual(await f.send({scope:'primary'}),f.result);
 assert.deepEqual(f.calls.at(-1).p_input,{...range,primaryOnly:true});
 f.result={scope:'primary',technicianLeaves:[first,second]};
 await f.send({scope:'primary'},503);
 f.result={technicianLeaves:[first,second]};
 await f.send({scope:'primary'},503);
 assert.deepEqual(await f.send({scope:undefined}),f.result);
 assert.deepEqual(f.calls.at(-1).p_input,{...range,primaryOnly:false});
});

test('AC505-CAL-EDGE: root refuses invalid dates, stale scope, other shop, disabled booking or revoked technician access',async()=>{
 const f=await fixture();
 for(const patch of [{scope:'unknown'},{scope:null},{scope:[scope]},{endDate:'2032-02-30'},
   {startDate:[range.startDate]},{endDate:'2032-01-01'},{endDate:'2033-02-01'}])await f.send(patch,400);
 await f.send({workbenchSession:'invalid'},401);
 await f.send({business:'other-shop'},401);
 await f.send({surface:'frontdesk'},403);
 for(const patch of [{business:'other-shop'},{settingsOnly:true},{features:{booking:false}},{features:{booking:true,technician:false}}]){
  f.session={...session,...patch};await f.send({},403);
 }
 assert.equal(f.calls.length,0);
});

test('AC505-CAL-EDGE: root rejects legacy roster, inconsistent IDs, extra fields and out-of-window leave dates',async()=>{
 const f=await fixture();
 for(const result of [null,[first,second],{technicianLeaves:[first,second]},{...data,scope:'primary'},{...data,details:[]},
  {...data,technicianIds:[a,a,b]},{...data,technicianIds:[a,b,'not-an-id']},{...data,technicianIds:[b]},
  ...[{technicianId:tenantId},{displayName:' '},{reason:'private'},{startDate:'2032-01-31'},{endDate:'2032-02-30'},
    {endDate:'2032-03-01'},{startDate:'2032-02-18'}].map(field=>({...data,technicianLeaves:[{...first,...field}]}))]){
  f.result=result;await f.send({},503);
 }
});

test('AC505 native admin forwards all selected designations to the verified workbench write',async()=>{
 const f=await fixture(true);
 const save={action:'admin.booking.resources.settings.save',expectedUpdatedAt:'2026-12-26T10:00:00Z',
  maxPartySize:3,primaryTechnicianId:b,requirePrimaryTechnician:true,allowMemberOnsiteFemale:false,allowMemberOnsiteGeneral:true};
 f.result={settings:{primaryTechnicianIds:[b,a]}};
 await f.send({...save,primaryTechnicianIds:[b,a],p_tenant_id:'ignored'});
 const {action:write,...settings}=save;
 assert.equal(f.calls[0].p_slug,business);
 assert.equal(f.calls[0].p_action,write);
 assert.deepEqual(f.calls[0].p_input,{...settings,primaryTechnicianIds:[b,a]});
 await f.send({...save,primaryTechnicianId:'',primaryTechnicianIds:[],requirePrimaryTechnician:false});
 assert.deepEqual(f.calls[1].p_input.primaryTechnicianIds,[]);
 assert.equal(f.calls[1].p_input.requirePrimaryTechnician,false);
 await f.send(save);
 assert.deepEqual(f.calls[2].p_input,settings,'scalar clients must not clear other designations');
 for(const bad of [null,'',{},[a,b],[b,b],[b,'invalid'],[b,null],[],[b,tenantId,tenantId.toUpperCase()]])
  await f.send({...save,primaryTechnicianIds:bad},400);
 assert.equal(f.calls.length,3);
});
