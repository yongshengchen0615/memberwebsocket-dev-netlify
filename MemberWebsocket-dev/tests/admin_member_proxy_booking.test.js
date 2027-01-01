const {test}=require('node:test');
const assert=require('node:assert/strict');
test('AC429-01 membership records and booking edits are both required before every proxy action',async()=>{
  const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
  const {actionFeatures}=await import('../supabase/functions/_shared/business-policy.mjs');
  for(const operation of ['members','slots','create']){
    const action='admin.booking.proxy.'+operation;
    assert.deepEqual(actionFeatures(action,{}),['booking','membership']);
    for(const grants of [[],['membership.records'],['booking.customer'],['booking.edit','membership.records-scoped']])
      assert.throws(()=>assertOperatorAction(grants,'booking-api',action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
    for(const grants of [['booking.edit'],['booking.edit','membership.records-scoped','membership.records']])
      assert.doesNotThrow(()=>assertOperatorAction(grants,'booking-api',action,{}));
  }
});

const memberId='10000000-0000-4000-8000-000000000001';
const tech='20000000-0000-4000-8000-000000000001';
const service='30000000-0000-4000-8000-000000000001';
const booking='40000000-0000-4000-8000-000000000001';
const member={id:memberId,salutation:'ms',booking_allowed_technician_ids:[tech]};
const participants=[{technicianId:tech,gender:'female',items:[{serviceId:service,quantity:1}]}];
const proposal={memberId,bookingDate:'2099-03-18',participants};
const write={...proposal,action:'admin.booking.proxy.create',startTime:'10:00',requestId:'PROXY-'+booking,adminNote:'合成資料'};
class Failure extends Error {constructor(status,code,message){super(message);Object.assign(this,{status,code});}}
async function harness(overrides={}){
  const {adminMemberBooking}=await import('../supabase/functions/_shared/admin-member-booking.mjs');
  const calls=[];
  const invoke=body=>adminMemberBooking({body,ErrorType:Failure,native:false,
    rpc:async data=>{
      calls.push(data);
      if(data.operation==='create')return {bookingId:booking,status:'pending',replayed:false};
      if(data.operation==='members')return {members:[]};
      return {member};
    },
    readSlots:async (verified,input)=>{
      assert.deepEqual(verified,member);
      assert.deepEqual(input,{participants,bookingDate:proposal.bookingDate});
      calls.push('slots');
      return {slots:[{startTime:'10:00',available:true}],ownerRewardPreview:{points:100},storeServiceMinutes:10,totalDurationMinutes:40};
    },...overrides});
  return {calls,invoke};
}
test('AC429-01 isolate all transport fields, use verified profile and fresh slots before write',async()=>{
  for(const native of [true,false]){
    const {invoke,calls}=await harness({native});
    const identity=native?{business:'shop',surface:'admin',workbenchSession:'a'.repeat(64)}:{business:'shop',idToken:'synthetic',clientType:'admin'};
    await invoke({...identity,action:'admin.booking.proxy.members',query:' 陳 '});
    assert.deepEqual(calls,[{operation:'members',query:'陳'}]);
    const quote=await invoke({...identity,...proposal,action:'admin.booking.proxy.slots'});
    assert.ok(!Object.hasOwn(quote,'ownerRewardPreview'));
    assert.equal(quote.storeServiceMinutes,10);
    assert.equal(quote.totalDurationMinutes,40);
    assert.deepEqual(calls.slice(1),[{operation:'profile',memberId},'slots']);
    const result=await invoke({...identity,...write});
    assert.deepEqual(result,{bookingId:booking,status:'pending',replayed:false});
    const {action,...data}=write;
    assert.deepEqual(calls.slice(3),[{operation:'inspect',...data},'slots',{operation:'create',...data}]);
  }
  const {bookingPriceOptions}=await import('../supabase/functions/_shared/booking-price-publishing.mjs');
  assert.equal(bookingPriceOptions(write).global.headers['x-booking-price-check'],'1');
});
test('AC429-01 price publishing uses the admin transport for search, slots and creation on both surfaces',async()=>{
  const context={window:{}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../booking-price-publishing.js'),'utf8'),context);
  const catalog=[{serviceId:service,priceAmount:100,priceVersion:tech}];
  for(const native of [false,true]){
    const {invoke,calls}=await harness({native});
    const identity=native?{business:'shop',surface:'admin',workbenchSession:'a'.repeat(64)}:{business:'shop',idToken:'synthetic',clientType:'admin'};
    const request=body=>JSON.parse(JSON.stringify({...context.window.BookingPricePublishing.payload({pricePublishing:true},body,catalog),...identity}));
    const search=request({action:'admin.booking.proxy.members',query:' 陳 '});
    assert.equal(search.pricePublishing,true);
    assert.deepEqual(search.expectedPrices,[]);
    await invoke(search);
    const slots=request({...proposal,action:'admin.booking.proxy.slots'});
    assert.deepEqual(slots.expectedPrices,catalog);
    await invoke(slots);
    const result=await invoke(request(write));
    assert.equal(result.bookingId,booking);
    const {action,...data}=write;
    assert.deepEqual(calls,[{operation:'members',query:'陳'},{operation:'profile',memberId},'slots',
      {operation:'inspect',...data},'slots',{operation:'create',...data}]);
    for(const value of [false,'true',1,null]){
      await assert.rejects(invoke({...search,pricePublishing:value}),{code:'INVALID_PROXY_BOOKING'});
    }
    await assert.rejects(invoke({...slots,expectedPrices:[{...catalog[0],priceAmount:-1}]}),{code:'INVALID_BOOKING_PRICE_QUOTE'});
    assert.equal(calls.length,6);
  }
});
test('AC429-R1 page and revalidate one member on either surface without accepting mixed requests',async()=>{
  for (const native of [false,true]) {
    const {invoke,calls}=await harness({native});
    const base={action:'admin.booking.proxy.members',business:'shop',pricePublishing:true,expectedPrices:[],
      ...native?{surface:'admin',workbenchSession:'a'.repeat(64)}:{clientType:'admin',idToken:'synthetic'}};
    for (const args of [{page:true},{page:true,after:'AB00020'},{memberId}]) {
      await invoke({...base,...args});
      assert.deepEqual(calls.pop(),{operation:'members',...args});
    }
    for (const args of [{},{page:'true'},{page:false},{page:true,limit:100},{page:true,query:''},
      {page:true,memberId},{memberId,query:'陳'},{memberId:'not-an-id'},{memberId,after:'AB00001'},
      {after:'AB00010'},{page:true,tenantId:memberId},{page:true,actor:'other'},
      ...[null,[],{},false,'','  ','AB\0','A'.repeat(4097)].map(after=>({page:true,after}))]) {
      await assert.rejects(invoke({...base,...args}),{code:'INVALID_PROXY_BOOKING'});
    }
    assert.deepEqual(calls,[]);
  }
});
test('AC429-01 no member impersonation, editing, forbidden benefits or policy fields on either surface',async()=>{
  for(const native of [true,false]){
    const {invoke,calls}=await harness({native});
    for(const extra of [
      {actor:'U123'}, {idToken:native?'forged':undefined,tenantId:memberId}, {lineUserId:'U456'},
      {bookingId:booking}, {serviceRecipientMemberCode:'AC429'}, {salutation:'mr'}, {contactSource:'custom'},
      {benefits:[]}, {reminderEnabled:true}, {booking_allowed_technician_ids:[tech]}, {memberId:'bad'},
      {action:'user.booking.group.create'}, {requestId:'BOOK-'+booking},{startTime:'24:00'},
      {participants:[{...participants[0],friendMemberId:memberId}]},
      {participants:[{...participants[0],items:[{serviceId:service,quantity:1,priceAmount:0}]}]},
      {participants:[{...participants[0],items:[{serviceId:'00000000-0000-4000-8000-000000000010',quantity:1}]}]},
    ])await assert.rejects(invoke({...write,...extra}),{code:'INVALID_PROXY_BOOKING'});
    await assert.rejects(invoke({...write,expectedPrices:[{}]}),{code:'INVALID_BOOKING_PRICE_QUOTE'});
    await assert.rejects(invoke({action:'admin.booking.proxy.members',query:'  '}),{code:'INVALID_PROXY_BOOKING'});
    assert.deepEqual(calls,[]);
  }
});
test('AC429-02 no second create on retry, lost eligibility or taken slot',async()=>{
  const replay={bookingId:booking,status:'pending',replayed:true};
  for(const [receipt,result] of [[replay,replay],[{member:{id:tech}},'PROXY_MEMBER_UNAVAILABLE'],[{member},'BOOKING_SLOT_TAKEN']]){
    const {invoke}=await harness({
      rpc:async input=>{assert.equal(input.operation,'inspect');return receipt;},
      readSlots:async()=>{assert.equal(receipt.member,member);return {slots:[{startTime:write.startTime,available:false}]};},
    });
    if(result===replay)assert.equal(await invoke(write),replay);
    else await assert.rejects(invoke(write),{code:result});
  }
});
test('AC429-ROOT rechecks a verified merchant session after reading and rejects wrong scope',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const origin='https://fixture.test',business='proxy-shop',workbenchSession='a'.repeat(64),tenantId=memberId;
  let granted=true,active=true,expire=false;
  const calls=[];
  const handler=createPlatformHandler({
    allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('never log in as a customer'),
    db:{async rpc(name,args){
      if(name==='consume_api_rate_limit')return {data:true};
      assert.equal(name,'platform_root_merchant_workbench_session');
      if(!active||args.p_slug!==business)return {error:{message:'WORKBENCH_SESSION_INVALID'}};
      return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true,membership:granted}}};
    }},
    nativeMemberProxy:async(tenant,body,digest)=>{
      assert.equal(tenant.tenantId,tenantId);
      assert.match(digest,/^[a-f0-9]{64}$/);
      calls.push(body.action);
      if(expire)active=false;
      return {members:[]};
    },
  });
  const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
    body:JSON.stringify({action:'admin.booking.proxy.members',business,surface:'admin',workbenchSession,query:'AC429',...extra})}));
  assert.equal((await send()).status,200);
  assert.equal((await send({business:'other-shop'})).status,401);
  assert.equal((await send({surface:'frontdesk'})).status,403);
  granted=false;
  assert.equal((await send()).status,403);
  granted=true;expire=true;
  const stale=await send();
  assert.equal(stale.status,401);
  assert.equal((await stale.json()).data,undefined);
  assert.deepEqual(calls,['admin.booking.proxy.members','admin.booking.proxy.members']);
});
