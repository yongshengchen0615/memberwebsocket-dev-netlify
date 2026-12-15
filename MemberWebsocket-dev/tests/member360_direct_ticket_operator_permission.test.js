const test=require('node:test'),assert=require('node:assert/strict');
const p=()=>import('../supabase/functions/_shared/merchant-operator-policy.mjs');
const b=()=>import('../supabase/functions/_shared/business-policy.mjs');
const grant='events.member360-direct-award';
const actions=['admin.member-event-tickets.catalog','admin.member-event-tickets.issue'];
test('member360 direct coupons require an explicit separate permission even on legacy owners',async()=>{
 const {assertOperatorAction,validOperatorActionGrants}=await p();
 for(const action of actions){
  for(const old of [null,undefined,[],['events.grant'],['events.manage'],['membership.manage'],[grant,'membership.records-scoped']])
   assert.throws(()=>assertOperatorAction(old,'api',action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
  assert.doesNotThrow(()=>assertOperatorAction([grant],'api',action,{}));
  assert.doesNotThrow(()=>assertOperatorAction([grant,'membership.records-scoped','membership.records'],'api',action,{}));
 }
 assert.equal(validOperatorActionGrants([grant],{membership:true,events:true}),true);
 assert.equal(validOperatorActionGrants([grant],{events:true}),false);
});
test('merchant member360 coupon availability follows both capabilities and cannot fall back',async()=>{
 const {actionFeatures,businessBootstrap}=await b();
 for(const action of actions)assert.deepEqual(actionFeatures(action),['membership','events']);
 const capability=(features,operatorActionGrants)=>businessBootstrap({stats:{}},{features,operatorActionGrants}).operatorCapabilities.directEventAward;
 assert.equal(capability({membership:true,events:true},[grant]),true);
 assert.equal(capability({membership:true,events:true},null),false);
 assert.equal(capability({membership:true,events:false},[grant]),false);
 assert.equal(capability({membership:true,events:true},[grant,'membership.records-scoped']),false);
});
test('the general admin capability is consumed by the Member 360 UI and selectable in root details',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 assert.match(read('admin/app.js'),/canDirectlyAwardMemberEventTicket\?\.\(\)/);
 assert.match(read('admin/business-workspace.js'),/canDirectlyAwardMemberEventTicket:.*directEventAward===true/);
 assert.match(read('platform/app.js'),/'events\.member360-direct-award':'會員 360：直接發放活動票券'/);
});
test('merchant issue routes use trusted tenant context and require an explicit SQL grant',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 assert.match(read('supabase/functions/_shared/business-runtime.ts'),/if\(name==='platform_merchant_member_event_ticket_catalog'\|\|name==='platform_merchant_member_direct_event_ticket'\)/);
 const sql=read('supabase/migrations/20261213111500_merchant_member360_direct_awards.sql');
 assert.match(sql,/admin_scope_member_event_award[\s\S]+FOR UPDATE[\s\S]+grants \? 'events\.member360-direct-award'/);
 assert.match(sql,/FROM PUBLIC,anon,authenticated;\s+GRANT EXECUTE ON FUNCTION public\.platform_merchant_member_event_ticket_catalog/);
});
test('LINE is explicitly opt-in and only a same-claim queued notice may be sent',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 const html=read('admin/index.html'),sql=read('supabase/migrations/20261213111500_merchant_member360_direct_awards.sql');
 assert.match(html,/<input type="checkbox" id="directEventAwardNotifyLine">/);
 assert.match(sql,/IF p_notify_line THEN[\s\S]+scheduled_grant_messages[\s\S]+ON CONFLICT \(request_id\) DO NOTHING/);
 const worker=read('supabase/functions/scheduled-grant-messages/index.ts');
 assert.match(worker,/directEventAwardForDelivery[\s\S]+administrator_issued === true/);
 assert.match(worker,/isDirectEventAward && !directAward[\s\S]+buildDirectEventAwardFlex\(directAward.ticket_title, directAward.expires_at, memberSystemFooter\(\)\)/);
 assert.match(worker,/directEventAward \|\| isFixedTicketNotification\(row\) \? "events"/);
});
