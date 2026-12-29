const test=require('node:test');
const assert=require('node:assert/strict');
test('points management and issuance visibility independently mirror existing grants',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const caps=(operatorActionGrants,points=true)=>businessBootstrap({},{operatorActionGrants,features:{points}}).operatorCapabilities.pointsActions;
 assert.deepEqual(caps(['points.manage']),{manage:true,grant:false});
 assert.deepEqual(caps(['points.grant']),{manage:false,grant:true});
 assert.deepEqual(caps([]),{manage:false,grant:false});
 assert.deepEqual(caps(null),{manage:true,grant:true});
 assert.deepEqual(caps(null,false),{manage:false,grant:false});
 assert.throws(()=>assertOperatorAction(['points.grant'],'api','admin.pointcards.save',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertOperatorAction(['points.manage'],'api','admin.stamps.add',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
});
