const test=require('node:test');
const assert=require('node:assert/strict');
test('settings, messages and no-show risk visibility mirrors existing booking authority',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const permissionCases=[
  [null,{shared:true,messages:true,risk:true}],
  [['booking.settings'],{shared:true,messages:true,risk:true}],
  [['booking.messages'],{shared:false,messages:true,risk:false}],
  [['booking.risk'],{shared:false,messages:false,risk:true}],
  [['booking.review'],{shared:false,messages:false,risk:false}],
  [[],{shared:false,messages:false,risk:false}],
 ];
 for(const [operatorActionGrants,expected]of permissionCases){
  const cap=booking=>businessBootstrap({},{features:{booking},operatorActionGrants}).operatorCapabilities.bookingSettings;
  assert.deepEqual(cap(true),expected);
  assert.deepEqual(cap(false),{shared:false,messages:false,risk:false});
  for(const [key,action] of Object.entries({shared:'admin.booking.settings.save',messages:'admin.booking.messages.save',risk:'admin.booking.risk.save'})){
   const attempt=()=>assertOperatorAction(operatorActionGrants,'api',action,{});
   if(expected[key])assert.doesNotThrow(attempt);
   else assert.throws(attempt,{code:'OPERATOR_ACTION_FORBIDDEN'});
  }
 }
});
