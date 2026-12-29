const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'admin/booking-panel-core.js'), 'utf8');
const cancellation = fs.readFileSync(path.join(root, 'admin/booking-cancellation-sync.js'), 'utf8');
const loader = fs.readFileSync(path.join(root, 'admin/booking-panel.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8');

test('admin general bookings are rendered in scheduled date and time order', () => {
  assert.match(core, /function compareBookingSchedule\(a, b\)/);
  assert.match(core, /date\(a\)\.localeCompare\(date\(b\)\) \|\| time\(a\)\.localeCompare\(time\(b\)\)/);
  assert.match(core, /\.sort\(compareBookingSchedule\)/);
  assert.match(adminHtml, /general-booking-collapse=20261210-1/);
});

test('cancelled history is newest first', () => {
  assert.match(cancellation, /compareCancelledNewestFirst/);
  assert.match(cancellation, /cancelledRows\.slice\(\)\.sort\(compareCancelledNewestFirst\)/);
});

test('AC-439-CANCEL-SORT: only actual cancellation timestamps determine newest first; missing last and stable ties',()=>{
  const vm=require('node:vm');
  const start=cancellation.indexOf('  function timestampValue(');
  const end=cancellation.indexOf('  function renderActiveMode(',start);
  assert.ok(start>=0&&end>start);
  const context={};
  vm.runInNewContext(cancellation.slice(start,end)+'\nthis.compare=compareCancelledNewestFirst;',context);
  const row=(bookingId,bookingDate,cancelledAt,updatedAt='2026-12-26T23:59:00Z')=>({bookingId,bookingDate,cancelledAt,updatedAt,createdAt:updatedAt});
  const rows=[
    row('a','2026-12-30','2026-12-24T11:00:00Z'),
    row('b','2026-12-27','2026-12-24T12:00:00Z'),
    row('c','2026-12-27','2026-12-24T20:00:00+08:00'),
    row('unknown','2026-12-31',null),
    row('invalid','2026-12-29','not-a-time'),
  ];
  assert.deepEqual(rows.sort(context.compare).map(x=>x.bookingId),['c','b','a','unknown','invalid']);
});

test('AC-439-CANCEL-BOUND: ordinary history selects and orders cancellation rows before the bounded read',async()=>{
  const vm=require('node:vm');
  const api=fs.readFileSync(path.join(root,'supabase/functions/booking-api/index.ts'),'utf8');
  const start=api.indexOf('async function adminCancelledBookings(');
  const end=api.indexOf('\nasync function ',start+1);
  assert.ok(start>=0&&end>start,'a scoped cancellation history reader is required');
  const source=api.slice(start,end).replace('supabase: SupabaseClient','supabase').replace(': Promise<Json[]>','');
  const calls=[];
  // Model a recent cancellation buried after more than 400 other bookings.
  const data=Array.from({length:401},(_,i)=>({id:'confirmed-'+i,status:'confirmed',booking_date:'2026-12-19',cancelled_at:null}));
  data.push({id:'older-cancel',status:'cancelled',booking_date:'2026-12-20',cancelled_at:'2026-12-24T08:00:00Z'},
    {id:'most-recent-cancel',status:'cancelled',booking_date:'2026-12-30',cancelled_at:'2026-12-25T08:00:00Z'},
    {id:'too-old',status:'cancelled',booking_date:'2026-12-18',cancelled_at:'2026-12-26T08:00:00Z'});
  let selected=data.slice(), orders=[];
  const query={
    select(fields){calls.push(['select',fields]);return this;},
    eq(key,value){calls.push(['eq',key,value]);selected=selected.filter(row=>row[key]===value);return this;},
    gte(key,value){calls.push(['gte',key,value]);selected=selected.filter(row=>row[key]>=value);return this;},
    order(key,options){calls.push(['order',key,options.ascending,options.nullsFirst??null]);orders.push(key);return this;},
    limit(value){calls.push(['limit',value]);selected.sort((a,b)=>{for(const key of orders){const diff=String(b[key]||'').localeCompare(String(a[key]||''));if(diff)return diff;}return 0;});selected=selected.slice(0,value);return this;},
    then(resolve){resolve({data:selected,error:null});},
  };
  const context={taipeiDate:()=> '2026-12-26',addDays:(_d,n)=>{assert.equal(n,-7);return '2026-12-19';},mapDatabaseError:e=>e,hydrateBookings:async(_db,rows)=>rows};
  vm.runInNewContext(source+'\nthis.read=adminCancelledBookings;',context);
  const result=await context.read({from(table){assert.equal(table,'bookings');return query;}});
  assert.deepEqual(result.map(row=>row.id),['most-recent-cancel','older-cancel']);
  assert.deepEqual(calls.slice(1),[['eq','status','cancelled'],['gte','booking_date','2026-12-19'],
    ['order','cancelled_at',false,false],['order','booking_date',false,null],['order','id',false,null],['limit',400]]);
  assert.match(api,/if\s*\(body\.historyView\s*===\s*["']cancelled["']\)\s*return\s+\{\s*bookings:\s*await adminCancelledBookings\(supabase\)\s*\}/);
});

test('admin loader versions force clients to receive the latest sorting code', () => {
  assert.match(loader, /layout-stability-20261001-1/);
  assert.match(adminHtml, /booking-panel\.js\?v=[^"']+/);
});


test('AC-001: admin booking details display the full canonical booking ID for member and phone reservations', () => {
  const vm = require('node:vm');
  const start = core.indexOf('  function renderBookingSummary(');
  const end = core.indexOf('  function renderParticipantDetails(', start);
  assert.ok(start >= 0 && end > start, 'booking summary renderer must be available');
  const document = {
    createElement(tagName) {
      return {
        tagName: tagName.toUpperCase(), className: '', textContent: '', dataset: {}, attributes: {}, children: [],
        append(...nodes) { this.children.push(...nodes); },
        appendChild(node) { this.children.push(node); return node; },
        setAttribute(name, value) { this.attributes[name] = value; },
      };
    },
  };
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(root,'booking/contact-phone.js'),'utf8'),{window});
  const context = {
    document,
    window,
    isPhoneBooking: (booking) => booking.contactSource === 'phone',
    isFrontdeskReplacement: () => false,
    bookingContactName: (booking) => booking.contactName || '測試預約人',
    formatBookingDateSummary: (date) => date,
    formatMoney: (amount) => String(amount),
    renderParticipantDetails: () => document.createElement('section'),
  };
  const reminderStart = core.indexOf('  function bookingReminderSummary(');
  assert.ok(reminderStart >= 0 && reminderStart < start, 'booking reminder helper must load with the production renderer');
  vm.runInNewContext(core.slice(reminderStart, end) + '\nthis.renderBookingSummary = renderBookingSummary;', context);
  const descendants = (node) => [node, ...(node.children || []).flatMap(descendants)];
  const bookingId = '123e4567-e89b-42d3-a456-426614174000';
  for (const contactSource of ['member', 'phone']) {
    const booking = {
      bookingId, contactSource, bookingDate: '2026-11-25', startTime: '10:00', endTime: '11:00',
      memberDisplayName: '會員甲', memberCode: 'M001', contactName: '王先生', contactPhone: '+886912345678',
    };
    const summary = context.renderBookingSummary(booking, {}, false);
    assert.ok(descendants(summary).some(node=>node.textContent==='電話：0912345678'));
    assert.equal(booking.contactPhone,'+886912345678');
    const idField = descendants(summary).find((node) => node.className.split(' ').includes('booking-id-meta'));
    assert.ok(idField, `missing booking number for ${contactSource}`);
    assert.equal(descendants(idField).find((node) => node.tagName === 'STRONG')?.textContent, bookingId);
    const copy = descendants(idField).find((node) => node.className === 'booking-id-copy-button');
    assert.ok(copy, 'booking number should have a dedicated copy action');
    assert.equal(copy.type, 'button');
  }
});

test('AC-002: copy booking ID uses only canonical booking ID and provides feedback', () => {
  const copySource = fs.readFileSync(path.join(root, 'booking-copy-format.js'), 'utf8');
  assert.match(copySource, /\.booking-id-copy-button/);
  assert.match(copySource, /copyText\(bookingId\)/);
  assert.match(copySource, /已複製/);
  assert.match(copySource, /複製失敗/);
});
