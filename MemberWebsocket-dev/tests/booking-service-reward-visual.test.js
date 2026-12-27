const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'booking', name), 'utf8');

function setup(enabled = true) {
  const document = { createElement(tagName) {
    return { tagName, children: [], textContent: '', append(...children) { this.children.push(...children); } };
  }};
  const window = { BusinessContext: { allows: name => name === 'points' && enabled } };
  vm.runInNewContext(read('common.js'), { window, document, location: { href: 'https://fixture.test/booking/' } });
  return window.BookingSystem;
}
const reward=(name,minutesPerPoint,extra={})=>({pointCardId:name,serviceType:name,pointCardTitle:name+'集點卡',minutesPerPoint,rewardAvailable:true,rewardExpiresOn:null,...extra});
const service=(type,minutes,extra={})=>({serviceId:type+'-'+minutes,serviceType:type,durationMinutes:minutes,countsTowardMembership:true,...extra});
const date='2027-01-03';
const plain=x=>JSON.parse(JSON.stringify(x));
test('AC448-POINT-01 per-service points use actual eligible service and card, not a conversion-ratio heading',()=>{
  const system=setup();
  const rewards=[reward('腳底',60)];
  const badge=system.createBookingItemReward(service('腳底',60),rewards,true,date);
  assert.equal(badge.textContent,'腳底集點卡 +1 點');
  assert.equal(badge.className,'booking-item-reward');
  assert.equal(system.createBookingItemReward(service('腳底',40),rewards,true,date),null);
  assert.equal(system.createBookingItemReward(service('腳底',60),rewards,false,date),null);
  assert.equal(system.createBookingItemReward(service('腳底',60,{countsTowardMembership:undefined}),rewards,true,date),null);
  assert.equal(system.createBookingItemReward(service('腳底',60),[reward('腳底',60,{rewardAvailable:false})],true,date),null);
  assert.equal(setup(false).createBookingItemReward(service('腳底',60),rewards,true,date),null);
  const literal=system.createBookingItemReward(service('身體',60),[reward('身體',60,{pointCardTitle:'<img src=x>'})],true,date);
  assert.equal(literal.textContent,'<img src=x> +1 點');
});
test('AC448-POINT-02 same-type minutes are summed before floor, never badge addition; point cards then aggregate per person',()=>{
  const system=setup();
  const rows=[{service:service('腳底',40),quantity:2},{service:service('身體',50),quantity:1}];
  const rewards=[reward('腳底',60,{pointCardId:'same',pointCardTitle:'共用卡'}),reward('身體',50,{pointCardId:'same',pointCardTitle:'共用卡'})];
  assert.equal(system.createBookingItemReward(rows[0].service,rewards,true,date),null);
  assert.deepEqual(plain(system.bookingPointsPreview(rows,rewards,true,date)),[{pointCardId:'same',pointCardTitle:'共用卡',points:2}]);
  assert.deepEqual(plain(system.bookingPointsPreview(rows,rewards,false,date)),[]);
  assert.deepEqual(plain(system.bookingPointsPreview(rows,[reward('腳底',0),reward('腳底',2.5),reward('身體',50,{rewardExpiresOn:'2027-01-02'})],true,date)),[]);
  assert.deepEqual(plain(system.bookingPointsPreview([{service:service('身體',50),quantity:1}],[reward('身體',50,{rewardExpiresOn:date})],true,date)),[{pointCardId:'身體',pointCardTitle:'身體集點卡',points:1}]);
  assert.deepEqual(plain(system.bookingPointsPreview(rows,rewards,true,'')),[]);
});
test('AC448-POINT-03 single and group service rows use the same qualified item reward helper, not a type conversion heading',()=>{
  for(const name of ['app.js','group-booking.js']){
    assert.match(read(name), /createBookingItemReward/);
    assert.doesNotMatch(read(name),/createServiceTypeReward\?\.\(serviceTypeRewardOf\(group\.label\)\)/);
  }
  assert.match(read('group-booking.js'), /bookingRewardSummary/);
});

test('AC448-POINT-04 existing booking catalogue returns eligibility facts from the same reads, no extra query',async()=>{
  const {stripTypeScriptTypes}=require('node:module');
  const api=fs.readFileSync(path.join(__dirname,'..','supabase','functions','booking-api','index.ts'),'utf8');
  const readFn=(name,next)=>{
    const start=api.indexOf(name),end=api.indexOf(next,start);
    assert.ok(start>=0&&end>start);
    return stripTypeScriptTypes(api.slice(start,end));
  };
  const context={taipeiDate:()=> '2027-01-01',mapDatabaseError:e=>e};
  vm.createContext(context);
  vm.runInContext(readFn('async function bookingServiceTypeRewards(','async function normalizeRequestedItems(')+'\n'+readFn('function serviceClient(','function itemClient('),context);
  const calls=[];
  const data={
    booking_service_types:[{id:'t',name:'腳底'}],
    booking_service_type_rewards:['active','expired','disabled','future'].map(point_card_id=>({service_type_id:'t',point_card_id,minutes_per_point:60})),
    point_cards:[{id:'active',title:'A',status:'active',expiry_mode:'unlimited',expires_on:null},
      {id:'expired',title:'B',status:'active',expiry_mode:'date',expires_on:'2026-12-31'},
      {id:'disabled',title:'C',status:'draft',expiry_mode:'unlimited'},{id:'future',title:'D',status:'active',expiry_mode:'date',expires_on:'2027-01-03'}]
  };
  const db={from(name){return {select(columns){calls.push({name,columns});return Promise.resolve({data:data[name]});}};}};
  const result=plain(await context.bookingServiceTypeRewards(db));
  assert.equal(calls.length,3,'same existing catalogue reads only');
  assert.deepEqual(result.map(r=>[r.pointCardId,r.rewardAvailable,r.rewardExpiresOn]),[
    ['active',true,null],['expired',false,'2026-12-31'],['disabled',false,null],['future',true,'2027-01-03']]);
  assert.equal(context.serviceClient({counts_toward_membership:true}).countsTowardMembership,true);
  assert.equal(context.serviceClient({counts_toward_membership:false}).countsTowardMembership,false);
  assert.equal('countsTowardMembership' in context.serviceClient({}),false,'unknown may not be assumed eligible');
});
