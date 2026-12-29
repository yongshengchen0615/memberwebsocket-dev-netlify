const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nativeOfferInput,nativeOfferOutput}=require('../supabase/functions/_shared/native-offer-settings.mjs');

const dates=['2028-02-29','2028-03-02'];
const ticket={ticketType:'coupon',startsOn:'2028-02-01',endsOn:'2028-03-31'};
const event={itemType:'event',startsOn:'2028-02-29',endsOn:'2028-03-02'};
const helpers={record:v=>v&&typeof v==='object',uuid:/^fixture$/};

test('AC449: root must not silently drop dates or let requests enable date selection',()=>{
 for(const [feature,key,input] of [['event-tickets','eventTicket',ticket],['calendar-items','calendarItem',event]]){
   const body={action:'admin.'+feature+'.save',requestId:'fixture',[key]:input};
   assert.equal(Object.hasOwn(nativeOfferInput(body,helpers).offer,'usableDates'),false);
   for(const usableDates of [dates,null,[]]){
     assert.throws(()=>nativeOfferInput({...body,usableDatesEnabled:true,[key]:{...input,usableDates}},helpers),
      {code:'PLATFORM_FEATURE_DISABLED'});
   }
   const list=nativeOfferOutput('admin.'+feature+'.list',{offers:[{usable_dates:dates}],bookingServices:[]});
   assert.equal(list.usableDatesEnabled,undefined);
   assert.equal(list[key+'s'][0].usableDates,undefined);
 }
});

const {validOfferDates,adminOfferDates}=require('../supabase/functions/_shared/offer-usable-dates.mjs');
test('AC449: leap days, non-contiguous selections, open and relative ranges respect existing boundaries',()=>{
 for(const [input,isTicket] of [[ticket,true],[event,false]]){
   for(const usableDates of [dates,null,[dates[0]],[dates[1]]])
     assert.equal(validOfferDates({...input,usableDates},isTicket),true);
   for(const usableDates of [[],[null],false,dates.join(','),['2028-02-30'],['2028-2-29'],['2028-01-31'],['2028-04-01'],[dates[0],dates[0]],dates.toReversed()])
     assert.equal(validOfferDates({...input,usableDates},isTicket),false,JSON.stringify(usableDates));
 }
 assert.equal(validOfferDates({...event,endsOn:'',usableDates:dates},false),false);
 assert.equal(validOfferDates({...ticket,startsOn:'',endsOn:'',usableDates:dates},true),true);
 assert.equal(validOfferDates({...ticket,validityMode:'both',endsOn:'',usableDates:dates},true),false);
 assert.equal(validOfferDates({...ticket,validityMode:'relative',endsOn:'2028-02-10',usableDates:dates},true),true);
});
test('AC449: generated, mirrored, join and referral rows never become independent date editors',()=>{
 for(const ticketType of ['membership_join','referral']){
   assert.equal(validOfferDates({...ticket,ticketType,usableDates:dates},true),false);
   assert.deepEqual(adminOfferDates({ticket_type:ticketType},true),{});
 }
 const linkUrl='https://example.test/event/?source=event-ticket-calendar&eventTicketId=1';
 assert.equal(validOfferDates({...event,linkUrl,usableDates:dates},false),false);
 assert.deepEqual(adminOfferDates({item_type:'event',link_url:linkUrl},false),{});
 assert.deepEqual(adminOfferDates({item_type:'event',source_event_ticket_id:'x'},false),{});
 assert.deepEqual(adminOfferDates({ticket_type:'coupon',fixed_ticket_template_id:'x'},true),{});
 assert.deepEqual(adminOfferDates({ticket_type:'lottery',referral_source_event_ticket_id:'x'},true),{});
 assert.deepEqual(adminOfferDates({ticket_type:'coupon',usable_dates:dates},true),{usableDates:dates});
 assert.deepEqual(adminOfferDates({item_type:'event'},false),{usableDates:null});
});

test('AC449-read-11 calendar periods never expand corrupt dates or mutate the original offer',()=>{
 const {calendarOfferPeriods:periods}=require('../supabase/functions/_shared/offer-usable-dates.mjs');
 const item=Object.freeze({...event,locked:true});
 for(const selection of [[],dates.toReversed(),[dates[0],dates[0]],['2028-02-30'],['2028-02-29',null],{},'2028-02-29'])
  assert.deepEqual(periods(item,selection),[]);
 for(const unset of [null,undefined])assert.equal(periods(item,unset)[0],item);
 const holiday={...item,itemType:'holiday'};
 assert.equal(periods(holiday,dates)[0],holiday);
 assert.deepEqual(periods(item,['2028-02-25',...dates,'2028-03-04']),
  dates.map(day=>({...item,startsOn:day,endsOn:''})));
 const continuous=periods(item,['2028-02-29','2028-03-01','2028-03-02']);
 assert.deepEqual(continuous,[item]);
 assert.equal(continuous[0].locked,true);
});
