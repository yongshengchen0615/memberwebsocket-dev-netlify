const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../booking/group-booking.js'), 'utf8');
const start = source.indexOf('  function syncBenefitServiceContext() {');
const end = source.indexOf('\n  function participantServiceNames(', start);
assert.ok(start >= 0 && end > start, 'group-booking actual context must be extractable');

function generalBookingAmountContext(state) {
  const collected = [];
  const window = { BookingBenefits: { setServiceContext(rows) { collected.push(rows); } } };
  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';
  // Evaluate the actual application function with isolated synthetic inputs.
  const actual = new Function('window','state','STORE_SERVICE_ID',
    source.slice(start,end) + '\nreturn syncBenefitServiceContext;')(window,state,STORE_SERVICE_ID);
  actual();
  assert.equal(collected.length,1,'exactly one new context per group update');
  return Object.fromEntries(collected[0].map(({serviceId,amount})=>[serviceId,amount]));
}

const state = (primaryItems,extras) => ({
  primaryItems,
  extras,
  partySize: extras.length+1,
  primaryTechnicianId: '',
  participantTechnicians: [],
  // The bootstrap keeps the fixed price outside the selectable services.
  storeServicePrice: 50,
  services: [
    {serviceId:'A',priceAmount:100},
    {serviceId:'B',priceAmount:200},
  ],
});

test('AC-010: group booking amount gate sums both participants, quantity, and store once',()=>{
  const amounts = generalBookingAmountContext(state([{serviceId:'A',quantity:2}],[
    [{serviceId:'B'},{serviceId:'B'}],
  ]));
  assert.deepEqual(amounts,{'A':200,'B':400,'00000000-0000-4000-8000-000000000010':50});
  assert.equal(Object.values(amounts).reduce((a,b)=>a+b,0),650);
});

test('AC-011: group booking repeated service across members aggregates rather than replacing',()=>{
  const amounts = generalBookingAmountContext(state([{serviceId:'A',quantity:1}],[
    [{serviceId:'A'},{serviceId:'A'}],
  ]));
  assert.equal(amounts.A,300);
  assert.equal(amounts['00000000-0000-4000-8000-000000000010'],50);
});

test('AC-012: empty booking has no store charge or eligible event amount',()=>{
  assert.deepEqual(generalBookingAmountContext(state([],[])),{});
});

test('AC505-045: participant rows cannot duplicate the fixed service, even at a zero price', () => {
  const storeId = '00000000-0000-4000-8000-000000000010';
  const fixed = {serviceId:storeId, quantity:2};
  const draft = state([fixed], [[fixed]]);
  assert.deepEqual(generalBookingAmountContext(draft), {});
  draft.primaryItems.push({serviceId:'A', quantity:1});
  assert.deepEqual(generalBookingAmountContext(draft), {A:100, [storeId]:50});
  draft.storeServicePrice = 0;
  assert.deepEqual(generalBookingAmountContext(draft), {A:100, [storeId]:0});
  draft.storeServicePrice = null;
  assert.deepEqual(generalBookingAmountContext(draft), {A:100});
});

test('AC-013: adding and removing another participant immediately updates amount eligibility',()=>{
  const summaryStart = source.indexOf('  function updateSelectionSummary() {');
  const summaryEnd = source.indexOf('\n  function participantMetrics(',summaryStart);
  assert.ok(summaryStart>=0 && summaryEnd>summaryStart);
  const stateValue = state([{serviceId:'A',quantity:1}],[]);
  const emissions=[];
  const window={BookingBenefits:{setServiceContext(rows){emissions.push(rows)}}};
  const document={getElementById(){return null}};
  const STORE_SERVICE_ID='00000000-0000-4000-8000-000000000010';
  const update = new Function('state','window','document','STORE_SERVICE_ID',
    source.slice(start,end)+'\n'+source.slice(summaryStart,summaryEnd)+'\nreturn updateSelectionSummary;')(
      stateValue,window,document,STORE_SERVICE_ID);
  const total = () => emissions.at(-1).reduce((sum,row)=>sum+row.amount,0);
  update();
  assert.equal(total(),150);
  stateValue.extras=[[{serviceId:'B'},{serviceId:'B'}]];
  stateValue.partySize=2;
  update();
  assert.equal(total(),550);
  stateValue.extras=[];
  stateValue.partySize=1;
  update();
  assert.equal(total(),150);
  assert.equal(emissions.length,3);
});

test('AC448-012: a legacy scalar designation on a guest gives the owner no eligible amount',()=>{
  const mixed=state([{serviceId:'A',quantity:2}],[[{serviceId:'B'},{serviceId:'B'}]]);
  mixed.primaryTechnicianId='MAIN';
  mixed.participantTechnicians=['OTHER','MAIN'];
  assert.deepEqual(generalBookingAmountContext(mixed),{});
  mixed.participantTechnicians=['MAIN','OTHER'];
  assert.deepEqual(generalBookingAmountContext(mixed),{A:200});
  mixed.participantTechnicians=['OTHER',''];
  assert.deepEqual(generalBookingAmountContext(mixed),{});
});

test('AC505-043: offer amounts follow the owner’s chosen designation, never both configured technicians', () => {
  const mixed = state([{serviceId:'A', quantity:2}], [[{serviceId:'B'}]]);
  mixed.primaryTechnicianId = 'MAIN';
  mixed.primaryTechnicianIds = ['MAIN', 'ALT'];
  mixed.participantTechnicians = ['ALT', 'MAIN'];
  assert.deepEqual(generalBookingAmountContext(mixed), {A:200});
  mixed.participantTechnicians = ['MAIN', 'ALT'];
  assert.deepEqual(generalBookingAmountContext(mixed), {A:200});
  mixed.participantTechnicians = ['OTHER', 'ALT'];
  assert.deepEqual(generalBookingAmountContext(mixed), {}, 'a new guest designation cannot enable the owner’s ticket');
  mixed.participantTechnicians = ['OTHER', 'MAIN'];
  // #448 (12/24) supersedes the former AC505-067 first-designation fallback for owner offers.
  assert.deepEqual(generalBookingAmountContext(mixed), {}, 'the first designation on a guest cannot enable the owner’s ticket');
  mixed.participantTechnicians = ['ALT', ''];
  mixed.primaryTechnicianIds = ['MAIN'];
  assert.deepEqual(generalBookingAmountContext(mixed), {}, 'removed designation cannot retain a stale eligible subtotal');
});

test('AC505-047: only current bookable services can satisfy an offer, including legitimate free items', () => {
  const draft = state([{serviceId:'removed',quantity:1}],[[{serviceId:'paused'}]]);
  draft.services.push({serviceId:'paused', isActive:false, priceAmount:200});
  assert.deepEqual(generalBookingAmountContext(draft), {});
  draft.services.push({serviceId:'free', isActive:true, priceAmount:0});
  draft.extras[0].push({serviceId:'free'});
  assert.deepEqual(generalBookingAmountContext(draft), {free:0, '00000000-0000-4000-8000-000000000010':50});
});
