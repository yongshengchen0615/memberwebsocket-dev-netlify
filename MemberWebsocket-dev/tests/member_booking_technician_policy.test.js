const assert=require('node:assert/strict');
const {test}=require('node:test');
const modulePromise=import('../supabase/functions/_shared/member-booking-technician-policy.mjs');
const a='10000000-0000-4000-8000-000000000001';
const b='10000000-0000-4000-8000-000000000002';
const x='10000000-0000-4000-8000-000000000003';
test('member roster authorization defaults to prior behavior and fails closed for a configured restriction',async()=>{
 const {memberTechnicianIds,filterMemberTechnicians,memberTechnicianAllowed}=await modulePromise;
 const rows=[{id:a,name:'10'},{id:b,name:'50'},{id:x,name:'20'}];
 assert.equal(memberTechnicianIds({}),null);
 assert.equal(memberTechnicianIds({booking_allowed_technician_ids:null}),null);
 assert.deepEqual(filterMemberTechnicians(rows,null),rows);
 const allowed=memberTechnicianIds({booking_allowed_technician_ids:[a,b,a]});
 assert.deepEqual([...allowed],[a,b]);
 assert.deepEqual(filterMemberTechnicians(rows,allowed),rows.slice(0,2));
 assert.equal(memberTechnicianAllowed(allowed,x),false);
 assert.equal(memberTechnicianAllowed(allowed,null),false);
 assert.equal(memberTechnicianAllowed(null,null),true);
 for(const malformed of [[],[a,'not-a-uuid'],'untrusted']){
  const invalid=memberTechnicianIds({booking_allowed_technician_ids:malformed});
  assert.deepEqual(filterMemberTechnicians(rows,invalid),[]);
 }
});
test('calendar roster restrictions use ordered ids (duplicate names cannot reveal another technician)',async()=>{
 const {restrictTechnicianDateProjection}=await modulePromise;
 const date='2026-12-31',other='2027-01-01';
 const raw={leave:[],working:{[date]:['同名','同名','50'],[other]:['20']},
  workingIds:{[date]:[a,x,b],[other]:[x]},available:{[date]:['同名','同名'],[other]:['20']},
  selectable:{[date]:[a,x],[other]:[x]}};
 const allowed=new Set([b,a]);
 const projected=restrictTechnicianDateProjection(raw,allowed);
 assert.deepEqual(projected.workingIds,{[date]:[a,b],[other]:[]});
 assert.deepEqual(projected.working,{[date]:['同名','50'],[other]:[]});
 assert.deepEqual(projected.selectable,{[date]:[a],[other]:[]});
 assert.deepEqual(projected.available,{[date]:['同名'],[other]:[]});
 assert.equal(restrictTechnicianDateProjection(raw,null),raw);
 assert.deepEqual(restrictTechnicianDateProjection({...raw,workingIds:undefined},allowed).working,{});
});
test('management input requires explicit clear and optimistic concurrency, rejects forged IDs and duplicate IDs',async()=>{
 const {memberTechnicianPolicyInput}=await modulePromise;
 const base={lineUserId:'U-fixture',expectedUpdatedAt:'2026-12-23T00:00:00Z'};
 assert.equal(memberTechnicianPolicyInput(base,true),null);
 assert.equal(memberTechnicianPolicyInput({...base,allowedTechnicianIds:[a,a]},true),null);
 assert.equal(memberTechnicianPolicyInput({...base,allowedTechnicianIds:[a,'garbage']},true),null);
 assert.equal(memberTechnicianPolicyInput({...base,expectedUpdatedAt:'garbage',allowedTechnicianIds:null},true),null);
 assert.deepEqual(memberTechnicianPolicyInput({...base,allowedTechnicianIds:[]},true),{...base,allowedTechnicianIds:[]});
 assert.deepEqual(memberTechnicianPolicyInput({...base,allowedTechnicianIds:null},true),{...base,allowedTechnicianIds:null});
 assert.deepEqual(memberTechnicianPolicyInput({...base,allowedTechnicianIds:[a,b],tenantId:x},true),{...base,allowedTechnicianIds:[a,b]});
});
test('operator policy requires booking settings and member records access, not booking review or customer editing',async()=>{
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 for(const action of ['admin.booking.member-technicians.get','admin.booking.member-technicians.save']){
  assert.doesNotThrow(()=>assertOperatorAction(null,'booking-admin-api',action,{}));
  assert.doesNotThrow(()=>assertOperatorAction(['booking.settings'],'booking-admin-api',action,{}));
  for(const grants of [[],['booking.customer'],['membership.manage'],['booking.settings','membership.records-scoped']])
   assert.throws(()=>assertOperatorAction(grants,'booking-admin-api',action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 }
});

test('restricted named roster keeps only a merchant permitted unnamed companion with first required primary',async()=>{
 const {memberTechnicianAllowed,memberGuestOnsiteOptionsAllowed,memberGroupTechnicianAllowed}=await modulePromise;
 const allowed=new Set([a]);
 const cfg={primary_technician_id:a,require_primary_technician:true,max_party_size:3,allow_member_onsite_general:true,allow_member_onsite_female:false};
 const group=[{technicianId:a},{technicianId:null}];
 assert.equal(memberGuestOnsiteOptionsAllowed(allowed,cfg),true);
 assert.equal(memberGroupTechnicianAllowed(allowed,a,cfg,group,0),true);
 assert.equal(memberGroupTechnicianAllowed(allowed,null,cfg,group,1),true);
 assert.equal(memberGroupTechnicianAllowed(allowed,b,cfg,group,1),false);
 assert.equal(memberTechnicianAllowed(allowed,null),false,'single named policy stays restrictive');
 for(const changed of [{...cfg,allow_member_onsite_general:false},{...cfg,require_primary_technician:false},{...cfg,max_party_size:1},{...cfg,primary_technician_id:b}]){
  assert.equal(memberGuestOnsiteOptionsAllowed(allowed,changed),false);
  assert.equal(memberGroupTechnicianAllowed(allowed,null,changed,group,1),false);
 }
 assert.equal(memberGuestOnsiteOptionsAllowed(allowed,{...cfg,allow_member_onsite_general:false,allow_member_onsite_female:true}),true);
 assert.equal(memberGuestOnsiteOptionsAllowed(new Set(),cfg),false);
 assert.equal(memberGroupTechnicianAllowed(allowed,null,cfg,[{technicianId:null},{technicianId:a}],0),false);
 assert.equal(memberGroupTechnicianAllowed(allowed,null,cfg,[{technicianId:b},{technicianId:null}],1),false);
 assert.equal(memberGroupTechnicianAllowed(allowed,null,cfg,[{technicianId:a}],1),false);
 assert.equal(memberGroupTechnicianAllowed(null,null,cfg,group,0),true,'unrestricted legacy policy unchanged');
});

test('management optional-primary setting is explicit, typed, and omitted by legacy saves',async()=>{
 const {memberTechnicianPolicyInput}=await modulePromise;
 const base={lineUserId:'U-fixture',expectedUpdatedAt:'2026-12-23T00:00:00Z',allowedTechnicianIds:[a,b]};
 assert.deepEqual(memberTechnicianPolicyInput(base,true),base);
 assert.deepEqual(memberTechnicianPolicyInput({...base,requirePrimaryTechnician:false},true),{...base,requirePrimaryTechnician:false});
 assert.deepEqual(memberTechnicianPolicyInput({...base,requirePrimaryTechnician:true},true),{...base,requirePrimaryTechnician:true});
 for(const malformed of ['false',0,null,{},[]]) assert.equal(memberTechnicianPolicyInput({...base,requirePrimaryTechnician:malformed},true),null);
});

test('only a verified member row may relax the designated technician while retaining authorized companion rules',async()=>{
 const policy=await modulePromise;
 assert.equal(typeof policy.memberBookingPrimarySettings,'function');
 const cfg={primary_technician_id:a,require_primary_technician:true,max_party_size:3,allow_member_onsite_general:true,allow_member_onsite_female:false};
 const required=policy.memberBookingPrimarySettings(cfg,{booking_require_primary_technician:true});
 const optional=policy.memberBookingPrimarySettings(cfg,{booking_require_primary_technician:false});
 assert.equal(required.require_primary_technician,true);
 assert.equal(optional.primary_technician_id,a,'designation remains visible');
 assert.equal(optional.require_primary_technician,false);
 assert.equal(cfg.require_primary_technician,true,'never mutate merchant policy');
 for(const member of [{},{booking_require_primary_technician:null},{booking_require_primary_technician:'false'},{requirePrimaryTechnician:false}])
   assert.equal(policy.memberBookingPrimarySettings(cfg,member).require_primary_technician,true);
 assert.equal(policy.memberBookingPrimarySettings({...cfg,primary_technician_id:null},{booking_require_primary_technician:true}).require_primary_technician,false);
 const allowed=new Set([a,b]);const group=[{technicianId:a},{technicianId:null}];
 assert.equal(policy.memberGuestOnsiteOptionsAllowed(allowed,optional),true);
 assert.equal(policy.memberGroupTechnicianAllowed(allowed,null,optional,group,1),true);
 assert.equal(policy.memberGroupTechnicianAllowed(allowed,null,optional,[{technicianId:b},{technicianId:null}],1),false);
 assert.equal(policy.memberGroupTechnicianAllowed(allowed,null,optional,[{technicianId:null}],0),false);
 assert.equal(policy.memberGroupTechnicianAllowed(allowed,x,optional,group,1),false);
 assert.equal(policy.memberGuestOnsiteOptionsAllowed(new Set([b]),optional),false);
});
