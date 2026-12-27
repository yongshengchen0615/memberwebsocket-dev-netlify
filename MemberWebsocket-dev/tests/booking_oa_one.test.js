const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {stripTypeScriptTypes}=require('node:module');
const source=require('node:fs').readFileSync(require.resolve('../supabase/functions/booking-group-api/index.ts'),'utf8');
const {bookingPriceOptions}=require('../supabase/functions/_shared/booking-price-publishing.mjs');
const {normalizeBookingReminder}=require('../supabase/functions/_shared/booking-reminder-preference.mjs');
const {formatBookingPhone}=require('../supabase/functions/_shared/booking-contact-phone.ts');
const pick=(from,to)=>{
  const start=source.indexOf(from),end=source.indexOf(to,start+1);
  assert.ok(start>=0 && end>start);
  return source.slice(start,end);
};
const code=stripTypeScriptTypes([
  pick('class ApiError','const env ='),pick('function asText','function channelId'),
  pick('function assertSelfBookingRequest','async function updateBooking'),
  'createBooking',
].join('\n'));
const prepare='user.booking.group.prepareOne',create='user.booking.group.createPrepared';
const tenant=randomUUID(),owner='U'+'7'.repeat(32),member=randomUUID(),technician=randomUUID();
const participant={technicianId:technician,gender:'male',items:[{serviceId:randomUUID(),quantity:1}],friendMemberId:null,memberNote:''};
const requestId='BOOK-'+randomUUID(),bookingId=randomUUID();
const settings={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',MOBILERUN_OA_SINGLE_ENABLED:'true',
  MOBILERUN_OA_SINGLE_ACCOUNT:'@synthetic',MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_OA_TRIAL_ENABLED:'true'};
function fixture({env={},scope={},user={},result,booking={}}={}){
  const calls=[];
  const run=require('node:vm').runInNewContext(code,{
    bookingPriceOptions,normalizeBookingReminder,formatBookingPhone,
    env:k=>({...settings,...env})[k],
    businessContext:()=>({id:tenant,runtime_schema:'business_'+tenant.replaceAll('-',''),
      features:{booking:true},isolation_verified_at:'2026-12-01T00:00:00Z',...scope}),
    normalizeGroup:async(_s,_m,p)=>({cfg:{},primaryId:technician,participants:p.participants}),
    assertBookingDateWindow:()=>{},
    createControlClient:(_url,_key,options)=>({rpc:async(name,args)=>{
      calls.push({name,args,headers:options.global.headers});
      return result||{data:name.endsWith('_prepare')?{stage:'prepared'}:{id:bookingId}};
    }}),
    fullBooking:async(_s,id)=>({id,requestId,memberId:member,...booking}),
  });
  const invoke=(action,body={})=>run({rpc:()=>assert.fail('ordinary write'),from:()=>assert.fail('split audit')},
    {lineUserId:owner},{id:member,line_user_id:owner,is_test_account:false,...user},
    {action,requestId,bookingDate:'2027-02-12',startTime:'19:00',reminderEnabled:false,
      participants:[participant],benefits:[],...body});
  return {calls,invoke};
}

test('AC-952-MEMBER-01 verified member and shop bind the same normalized draft at both steps, prices checked on write',async()=>{
  const {calls,invoke}=fixture();
  const input={tenantId:randomUUID(),actor:'not-used',optionsHash:'not-used',permit:'not-used',
    memberNote:'  測試  ',expectedPrices:[{serviceId:participant.items[0].serviceId,priceAmount:30,priceVersion:randomUUID()}]};
  assert.equal((await invoke(prepare,input)).stage,'prepared');
  assert.equal((await invoke(create,input)).booking.id,bookingId);
  assert.deepEqual(calls.map(c=>c.name),['platform_mobilerun_oa_prepare','platform_mobilerun_oa_create']);
  assert.equal(calls[0].args.p_options,calls[1].args.p_options);
  for(const {args} of calls){
    assert.equal(args.p_tenant,tenant);assert.equal(args.p_actor,owner);assert.equal(args.p_member,member);
    assert.doesNotMatch(JSON.stringify(args),/not-used/);
    assert.equal(JSON.parse(args.p_options).memberNote,'測試');
  }
  assert.equal(calls[0].args.p_oa,'@synthetic');
  assert.equal(calls[1].headers['x-booking-price-check'],'1');
  assert.deepEqual(JSON.parse(calls[1].headers['x-booking-price-quote']),input.expectedPrices);
});

test('AC-952-MEMBER-02 no fallback on disabled scope, cross-member, reminder, additional participants or alternate assignment',async()=>{
  for(const action of [prepare,create]){
    for(const options of [{env:{SUPABASE_URL:'https://invalid.example'}},{env:{SUPABASE_PUBLIC_URL:'https://invalid.example'}},
      ...Object.keys(settings).map(key=>({env:{[key]:''}})),{env:{MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:'true'}},
      {scope:{runtime_schema:'other'}},{scope:{features:{booking:false}}},{scope:{isolation_verified_at:null}},
      {user:{is_test_account:true}},{user:{line_user_id:'U'+'6'.repeat(32)}}]){
      const {calls,invoke}=fixture(options);
      await assert.rejects(invoke(action),{code:'OA_BOOKING_NOT_BOUND'});assert.equal(calls.length,0);
    }
    for(const body of [{testSessionToken:'synthetic'},{reminderEnabled:true},{participants:[participant,participant]},
      {participants:[{...participant,friendMemberId:randomUUID()}]},{participants:[{...participant,technicianId:null}]},
      {contactSource:'guest'},{bookingId}]){
      const {calls,invoke}=fixture();
      await assert.rejects(invoke(action,body),{code:'OA_BOOKING_NOT_BOUND'});assert.equal(calls.length,0);
    }
  }
});

test('AC-952-MEMBER-03 stop on ambiguous RPC or wrong hydration, no second request or split audit',async()=>{
  for(const [action,options] of [[prepare,{result:{data:null}}],[create,{result:{error:{message:'ambiguous'}}}],
    [create,{booking:{memberId:randomUUID()}}],[create,{booking:{requestId:'BOOK-'+randomUUID()}}]]){
    const {calls,invoke}=fixture(options);
    await assert.rejects(invoke(action),{code:'OA_BOOKING_NOT_BOUND'});assert.equal(calls.length,1);
  }
});
