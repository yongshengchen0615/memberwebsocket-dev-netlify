const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const source=path=>readFileSync(join(__dirname,'..',path),'utf8');
const action='admin.booking.resources.technician.reorder';

test('AC499-01 no individual sort inputs on technician creation, approval or edit',()=>{
 for(const path of ['admin/booking-resources.js','admin/technician-portal-admin.js','platform/index.html']){
  assert.equal(/technicianSortOrder|顯示排序\s*<input|技師排序\s*<input/i.test(source(path)),false,path);
 }
});

test('AC499-05 action detail labels separate roster ordering from individual profile fields',()=>{
 const app=source('platform/app.js');
 assert.ok(app.includes("'booking.technician-profile':'編輯技師基本資料（名稱、性別）'"));
 assert.ok(app.includes("'booking.roster':'管理技師、清單排序、班表與排休'"));
});

test('AC499-05 roster sorting is a separate write guarded by the existing roster permission',async()=>{
 const {operatorActionRequirements,assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const endpoint='booking-group-api';
 assert.deepEqual(operatorActionRequirements(endpoint,action),['booking.roster']);
 assert.throws(()=>assertOperatorAction(['booking.technician-profile','booking.technician-services'],endpoint,action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.doesNotThrow(()=>assertOperatorAction(['booking.roster'],endpoint,action,{}));
 for(const [path,rpc] of [['booking-group-api/index.ts','platform_admin_reorder_technicians'],['_shared/platform-handler.mjs','platform_root_reorder_technicians']]){
  const src=source('supabase/functions/'+path);
  assert.ok(src.includes(action)&&src.includes(rpc),path);
 }
 assert.ok(source('supabase/functions/_shared/business-runtime.ts').includes('platform_admin_reorder_technicians'));
});
