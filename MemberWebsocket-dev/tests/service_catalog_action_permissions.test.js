const test=require('node:test');
const assert=require('node:assert/strict');
test('read-only service catalog capability mirrors existing booking.settings scope',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const cap=(operatorActionGrants,booking=true)=>businessBootstrap({},{features:{booking},operatorActionGrants}).operatorCapabilities.serviceCatalog;
 for(const [grants,enabled] of [[null,true],[['booking.settings'],true],[['booking.technician-review'],false],[['booking.roster'],false],[['booking.messages'],false],[[],false]]){
  assert.equal(cap(grants),enabled);
  for(const action of ['admin.booking.type.create','admin.booking.type.reorder','admin.booking.service.save','admin.booking.services.batch','admin.booking.price.publish']){
   const check=()=>assertOperatorAction(grants,'booking-admin-api',action,{});
   if(enabled)assert.doesNotThrow(check);
   else assert.throws(check,{code:'OPERATOR_ACTION_FORBIDDEN'});
  }
 }
 assert.equal(cap(['booking.settings'],false),false);
});
