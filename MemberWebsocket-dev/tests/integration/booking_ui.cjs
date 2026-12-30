const { JSDOM } = require('jsdom');
const fs = require('node:fs'); const assert = require('node:assert/strict');
const root = require('node:path').join(__dirname, '../..');
(async()=>{
const dom = new JSDOM(fs.readFileSync(root+'/booking/index.html','utf8'), { runScripts:'outside-only', url:'https://example.test/booking/' });
const w=dom.window; const calls=[];
const serviceId='20000000-0000-4000-8000-000000000001';
const booking={bookingId:'30000000-0000-4000-8000-000000000001',updatedAt:'2026-09-11T00:00:00Z',status:'confirmed',bookingDate:'2099-01-15',startTime:'09:00',endTime:'10:00',memberNote:'Original note',items:[{serviceId,serviceTitle:'Fixture service',quantity:1}]};
const data={today:'2099-01-10',settings:{minAdvanceDays:1,maxAdvanceDays:14,workStartTime:'09:00',workEndTime:'18:00'},services:[{serviceId,title:'Fixture service',durationMinutes:60,priceAmount:100,isActive:true}],bookings:[booking,
 {...booking,bookingId:'pending',status:'pending'},...['rejected','cancelled','cancel_requested','completed','no_show'].map(status=>({...booking,bookingId:status,status,rejectionReason:'technician_leave',...(status==='no_show'?{adminNote:'internal synthetic no-show reason'}:{})})),
 {...booking,bookingId:'pending-cancel',cancellationRequestedAt:'2099-01-15T01:00:00Z'}]};
w.BookingSystem={loadConfig:async()=>({}),signIn:async()=>'fixture-token',subscribeRealtime:()=>()=>{},memberProfile:async()=>({}),addDays:(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),formatDate:x=>x,request:async(c,t,token,action,payload)=>{
 calls.push({action,payload});
 if(action==='user.booking.bootstrap')return structuredClone(data);
 if(action==='user.booking.slots')return {slots:[{startTime:'10:00',endTime:'11:10',startAt:'2099-01-15T10:00:00+08:00',endAt:'2099-01-15T11:10:00+08:00',available:true},
 {startTime:'01:00',endTime:'02:10',startAt:'2099-01-16T01:00:00+08:00',endAt:'2099-01-16T02:10:00+08:00',available:true},
 {startTime:'11:00',endTime:'12:10',startAt:'2099-01-15T11:00:00+08:00',endAt:'2099-01-15T12:10:00+08:00',available:false,unavailableReason:'occupied'}]};
 if(action==='user.booking.update')return {booking:{...booking,...payload,status:'pending'}};
 throw Error(action);
}};
w.eval(fs.readFileSync(root+'/booking/onsite-edit-policy.js','utf8'));
w.eval(fs.readFileSync(root+'/booking/app.js','utf8'));
const tick=()=>new Promise(r=>setTimeout(r,10)); await tick();await tick();
const dailyHours = w.document.getElementById('bookingDayAvailability');
assert.equal(dailyHours.hidden,true,'work hours are not shown before selecting a day');
assert.equal(dailyHours.closest('#bookingDayModal')?.id,'bookingDayModal');
assert.equal(w.document.getElementById('bookingDayAvailabilityDetails').textContent,'');
// The member's own confirmed no-show remains visible by explicit product requirement.
// Other inactive statuses remain excluded; confirmed no-show must not expose write controls.
assert.deepEqual([...w.document.querySelectorAll('#bookingList .booking-item')].map(item=>item.dataset.bookingId),[booking.bookingId,'pending','no_show']);
const noShowCard=w.document.querySelector('#bookingList [data-booking-id="no_show"]');
assert.ok(noShowCard,'confirmed no-show remains accessible to its member');
assert.equal(noShowCard.querySelector('.status-badge').textContent,'爽約');
assert.equal(noShowCard.querySelector('.booking-actions'),null,'confirmed no-show has no edit or cancellation controls');
assert.equal(noShowCard.querySelector('.admin-note'),null,'internal admin note remains hidden');
const clickText=(text)=>{const el=[...w.document.querySelectorAll('button')].find(x=>x.textContent===text);assert.ok(el,text);el.click();};
clickText('修改預約');await tick();
assert.equal(w.document.getElementById('appointmentModalTitle').textContent,'修改預約');
assert.equal(w.document.getElementById('memberNote').value,'Original note');
assert.equal(calls.filter(x=>x.action==='user.booking.slots').at(-1).payload.bookingId,booking.bookingId);
assert.deepEqual([...w.document.querySelectorAll('#slotGrid button')].map(button=>button.textContent),['10:00','隔日 01:00']);
assert.equal(w.document.querySelector('#slotGrid button:disabled'),null);
clickText('10:00');
w.document.getElementById('bookingForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
assert.equal(w.document.getElementById('bookingConfirmTitle').textContent,'確認修改預約');
assert.match(w.document.getElementById('bookingConfirmSummary').textContent,/2099-01-15 10:00–2099-01-15 11:10/);
clickText('下一步：選擇優惠');
assert.equal(w.document.getElementById('bookingConfirmModal').classList.contains('hidden'), true);
assert.equal(w.document.getElementById('bookingBenefitModal').classList.contains('hidden'), false);
clickText('不使用優惠送出預約');await tick();
const update=calls.find(x=>x.action==='user.booking.update');assert.ok(update);assert.equal(update.payload.expectedUpdatedAt,booking.updatedAt);assert.equal(JSON.stringify(update.payload.benefits),'[]','no discount intent is an empty serialized list');
assert.equal(calls.some(x=>x.action==='user.booking.create'),false);
assert.equal(w.document.getElementById('appointmentModalTitle').textContent,'預約');
assert.match(w.document.getElementById('bookingList').textContent,/等待管理端確認/);
console.log('PASS edit prefills, excludes own slot, sends original version, updates existing booking and resets edit mode');
clickText('修改預約');await tick();clickText('放棄修改／新增預約');
assert.equal(w.document.getElementById('memberNote').value,'');
assert.ok(w.document.getElementById('editingBookingNotice').classList.contains('hidden'));
console.log('PASS abandoning edit clears stale selections and edit identity');
w.history.replaceState(null,'','?bookingId=rejected');
const reopenDay=()=>w.dispatchEvent(new w.CustomEvent('booking:history-date-selected',{detail:{date:booking.bookingDate}}));
reopenDay();
assert.equal(w.document.querySelector('#bookingList [data-booking-id="rejected"]'),null);
assert.equal(w.document.querySelector('[data-booking-id="rejected"]'),null);
assert.equal(w.document.getElementById('bookingLinkedRecord'),null,'inactive notification history cannot appear');
w.history.replaceState(null,'','?bookingId=unrelated');
reopenDay();
assert.equal(w.document.querySelector('[data-booking-id="unrelated"]'),null);
w.close();
})().catch(e=>{console.error(e);process.exitCode=1});
