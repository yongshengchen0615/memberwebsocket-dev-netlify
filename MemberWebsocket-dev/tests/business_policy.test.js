const test=require('node:test'),assert=require('node:assert/strict');
const source=()=>import('../supabase/functions/_shared/business-policy.mjs');
const ctx={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{membership:true,points:true,events:true,calendar:true,integrations:true,booking:true,testing:true,usage:true}};
test('AC-001: point transfer actions use the points grant and fail closed after revocation',async()=>{
 const {actionFeatures,assertBusinessAction}=await source();
 for(const action of ['points.transfer.options','points.transfer.receiver','points.transfer.create']){
  assert.deepEqual(actionFeatures(action),['points'],action);
  assert.doesNotThrow(()=>assertBusinessAction(ctx,action));
  assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,points:false}},action),e=>e.code==='FEATURE_DISABLED');
  assert.throws(()=>assertBusinessAction({...ctx,status:'suspended'},action),e=>e.code==='TENANT_SUSPENDED');
  assert.throws(()=>assertBusinessAction({...ctx,expires_at:'2020-01-01T00:00:00Z'},action),e=>e.code==='TENANT_EXPIRED');
 }
 for(const action of ['points.transfer.admin','points.transfer','points.transfer.create.extra'])
  assert.throws(()=>assertBusinessAction(ctx,action),e=>e.code==='FEATURE_ACTION_UNMAPPED');
});
test('every endpoint using business data enters the request-scoped authorization adapter',()=>{
 const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'../supabase/functions');
 for(const name of fs.readdirSync(root)){
  const file=path.join(root,name,'index.ts');if(!fs.existsSync(file))continue;
  const text=fs.readFileSync(file,'utf8');
  if(!/import\s*\{[^}]*\bcreateClient\b[^}]*\}\s*from\s*['"]\.\.\/_shared\/business-runtime\.ts/.test(text))continue;
  assert.match(text,new RegExp('(?:serveBusiness|businessHandler)\\(\''+name+'\','),name+' must route before its handler reads or writes data');
 }
});
test('AC-202: every approved module accepts its real action and revocation rejects the next request',async()=>{
 const {assertBusinessAction}=await source();
 const actions={membership:'admin.member.update',points:'admin.pointcards.save',events:'admin.event-tickets.save',calendar:'admin.calendar-items.batch',integrations:'admin.integration-overview',booking:'admin.booking.service.save',testing:'admin.test-control.execute'};
 for(const [feature,action]of Object.entries(actions)){
  assert.doesNotThrow(()=>assertBusinessAction(ctx,action));
  assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,[feature]:false}},action),e=>e.code==='FEATURE_DISABLED',feature);
 }
 assert.throws(()=>assertBusinessAction({...ctx,status:'suspended'},'admin.bootstrap'),e=>e.code==='TENANT_SUSPENDED');
 assert.throws(()=>assertBusinessAction({...ctx,runtime_schema:null},'admin.bootstrap'));
 assert.throws(()=>assertBusinessAction(ctx,'admin.future-privileged-command'),e=>e.code==='FEATURE_ACTION_UNMAPPED');
});
test('AC-203: mixed grants check actual points and service-time payloads',async()=>{
 const {assertBusinessAction}=await source();
 assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,membership:false}},'admin.member-grants.add',{serviceTime:{minutes:30}}),e=>e.code==='FEATURE_DISABLED');
 assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,points:false}},'admin.member-grants.add',{points:[{cardId:'id',amount:1}]}),e=>e.code==='FEATURE_DISABLED');
});
test('AC-204: bootstrap does not return unapproved business records',async()=>{
 const {businessBootstrap}=await source();const filtered=businessBootstrap({members:[{phone:'private'}],cards:[{id:'card'}],tickets:[{}],calendarItems:[{}],eventTickets:[{}],stats:{memberCount:4}}, {...ctx,features:{points:true}});
 assert.deepEqual(filtered.members,[]);assert.deepEqual(filtered.calendarItems,[]);assert.deepEqual(filtered.eventTickets,[]);assert.equal(filtered.cards[0].id,'card');assert.doesNotMatch(JSON.stringify(filtered),/private/);
});

test('AC-012: first-join SMS works through membership foundation in booking and points merchants',async()=>{
 const {assertBusinessAction}=await source();
 for(const enabled of ['membership','booking','points','events','calendar']){
  const features={membership:false,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false,[enabled]:true};
  assert.doesNotThrow(()=>assertBusinessAction({...ctx,features},'user.member.phone.send'),enabled);
 }
 const none={membership:false,points:false,events:false,calendar:false,booking:false,integrations:false,testing:false,usage:false};
 assert.throws(()=>assertBusinessAction({...ctx,features:none},'user.member.phone.send'),e=>e.code==='FEATURE_DISABLED');
 assert.throws(()=>assertBusinessAction({...ctx,status:'suspended'},'user.member.phone.send'),e=>e.code==='TENANT_SUSPENDED');
});

test('AC-RET-004: retired audit action fails closed, while member history requires membership grant',async()=>{
 const {actionFeatures,assertBusinessAction}=await source();
 assert.equal(actionFeatures('admin.audit.query'),null);
 assert.deepEqual(actionFeatures('admin.member-records.list'),['membership']);
 assert.throws(()=>assertBusinessAction(ctx,'admin.audit.query'),e=>e.code==='FEATURE_ACTION_UNMAPPED');
 assert.doesNotThrow(()=>assertBusinessAction({...ctx,features:{...ctx.features,usage:false}},'admin.member-records.list'));
 assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,membership:false}},'admin.member-records.list'),e=>e.code==='FEATURE_DISABLED');
});

test('AC-PT-001: transfer lookup and debit require active points grant',async()=>{
 const {actionFeatures,assertBusinessAction}=await source();
 for(const action of ['points.transfer.options','points.transfer.receiver','points.transfer.create']){
  assert.deepEqual(actionFeatures(action),['points'],action+' must be mapped');
  assert.doesNotThrow(()=>assertBusinessAction({...ctx,features:{...ctx.features,membership:false}},action),action);
  assert.throws(()=>assertBusinessAction({...ctx,features:{...ctx.features,points:false}},action),e=>e.code==='FEATURE_DISABLED',action);
  assert.throws(()=>assertBusinessAction({...ctx,status:'suspended'},action),e=>e.code==='TENANT_SUSPENDED',action);
 }
 assert.equal(actionFeatures('points.transfer.adminDebit'),null);
 assert.throws(()=>assertBusinessAction(ctx,'points.transfer.adminDebit'),e=>e.code==='FEATURE_ACTION_UNMAPPED');
});

test('disabled booking offers cannot be attached or redeemed, while ordinary bookings still work', async()=>{
 const {assertBusinessAction,assertBusinessRpc}=await source();
 const features={...ctx.features,points:false,events:false,calendar:false};
 const disabledContext={...ctx,features};
 for(const action of ['user.booking.create','user.booking.update','user.booking.group.create','user.booking.group.update']){
  assert.doesNotThrow(()=>assertBusinessAction(disabledContext,action,{benefits:[]}));
  for(const kind of ['points','event','calendar']){
   const benefits=[{kind,id:'fixture'}];
   assert.throws(()=>assertBusinessAction(disabledContext,action,{benefits}),{code:'FEATURE_DISABLED'});
   assert.throws(()=>assertBusinessAction(disabledContext,action,{participants:[{benefits}]}),{code:'FEATURE_DISABLED'});
  }
 }
 const query={select(){return this;},eq(){return this;},then(resolve){return resolve({data:[{benefit_kind:'event'}]});}};
 await assert.rejects(assertBusinessRpc(disabledContext,'complete_booking_with_benefits_request',
  {p_booking_id:'fixture'},{from:()=>query}),{code:'FEATURE_DISABLED'});
 const eventsOnly={...ctx,features:{...features,events:true}};
 assert.doesNotThrow(()=>assertBusinessAction(eventsOnly,'user.booking.group.create',{benefits:[{kind:'event',id:'fixture'}]}));
 assert.throws(()=>assertBusinessAction(eventsOnly,'user.booking.group.create',{benefits:[{kind:'points',id:'fixture'}]}),
  {code:'FEATURE_DISABLED'});
});

test('technician pending badge follows the exact review action grants and merchant activation',async()=>{
 const {adminCanReviewTechnicians,businessBootstrap}=await source();
 for(const [features,operatorActionGrants,expected] of [
  [{booking:true},undefined,true],
  [{booking:true,technician:true},['booking.technician-review'],true],
  [{booking:true,technician:true},['booking.roster'],true],
  [{booking:true,technician:true},['booking.customer'],false],
  [{booking:true,technician:true},[],false],
  [{booking:true,technician:false},undefined,false],
  [{booking:false,technician:true},['booking.technician-review'],false],
 ]){
  const context={features,operatorActionGrants};
  assert.equal(adminCanReviewTechnicians(context),expected);
  assert.equal(businessBootstrap({},context).operatorCapabilities.technicianReview,expected);
 }
});

test('member 360 preserves booking settlement time but withholds point details when points is off',async()=>{
 const {businessResponse}=await source();
 const settlement={serviceMinutes:60,rewardDetails:[{pointCardId:'internal-card',pointCardTitle:'不應顯示的集點卡',points:1}],createdAt:'2026-01-01'};
 const data={records:{bookings:[{bookingId:'one',settlement},{bookingId:'two',settlement:null}],pointCards:[{id:'secret'}],eventTickets:[{id:'still-visible'}]},counts:{bookings:2,pointCards:1,eventTickets:1}};
 const action='admin.member-records.list';
 assert.deepEqual(businessResponse(data,ctx,action),data,'all-enabled operator uses unchanged member history');
 const hidden=businessResponse(data,{...ctx,features:{...ctx.features,points:false}},action);
 assert.deepEqual(hidden.records.bookings,[{bookingId:'one',settlement:{...settlement,rewardDetails:null}},{bookingId:'two',settlement:null}]);
 assert.equal(hidden.counts.bookings,2);assert.equal(hidden.counts.pointCards,0);
 assert.deepEqual(hidden.records.pointCards,[]);assert.deepEqual(hidden.records.eventTickets,data.records.eventTickets);
 assert.doesNotMatch(JSON.stringify(hidden),/internal-card|不應顯示/);
 assert.equal(data.records.bookings[0].settlement.rewardDetails[0].points,1);
});

test('AC509-002: pending cancellation mirrors booking.edit enforced by the management RPC',async()=>{
 const {businessBootstrap}=await source();
 const canCancel=(operatorActionGrants,booking=true)=>businessBootstrap({},{features:{booking},operatorActionGrants}).operatorCapabilities.bookingCancel;
 assert.equal(canCancel(null),true);
 assert.equal(canCancel(['booking.edit']),true);
 assert.equal(canCancel(['booking.edit'],false),false);
 for(const denied of [[],['booking.review'],['booking.customer'],['booking.settings'],['booking.roster']])
   assert.equal(canCancel(denied),false);
});
