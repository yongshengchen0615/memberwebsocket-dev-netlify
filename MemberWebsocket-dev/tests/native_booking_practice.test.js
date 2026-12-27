const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../'+file),'utf8');
test('R3 booking practice validates actual form and exits before any write or request id',()=>{
 const app=read('booking/app.js'),group=read('booking/group-booking.js'),confirm=app.slice(app.indexOf('async function confirmBooking('),app.indexOf('function formatMoney('));
 assert.match(confirm,/const practiceAtEntry=state\.nativePractice/);
 assert.ok(confirm.indexOf('if(practiceAtEntry){')>confirm.indexOf('if (!items.length || !bookingDate || !startTime)'));
 assert.ok(confirm.indexOf('finishNativePractice(items);return;')<confirm.indexOf('BOOK-${crypto.randomUUID()}'));
 assert.match(app,/window\.BookingGroupUI\.validatePracticeDraft\(items\)/);
 assert.match(group,/validatePracticeDraft:items=>buildParticipants\(items,true\)/);
 assert.match(group,/participants\.map\(\(\{memberNote,\.\.\.participant\}\)=>\(\{\.\.\.participant,memberNote:''\}\)\)/);
});
test('R3 booking practice leaves ordinary form dirty draft alone and blocks unrelated snapshot writes',()=>{
 const app=read('booking/app.js'),receipt=read('booking/booking-receipt.js'),access=read('booking/booking-accessible.js');
 assert.match(app,/state\.pendingBookingWrite\|\|state\.cancellationWrites\.size\|\|state\.editing\|\|state\.selectedSlot\|\|state\.selections\.length/);
 assert.match(app,/if\(practiceAtEntry!==state\.nativePractice/);
 assert.match(receipt,/function beginSnapshotMode[^\n]*\n\s*if\(window\.NativeBookingPractice\?\.active\?\.\(\)\)return beginNativeSnapshotMode\(includeHistory\)/);
 assert.match(receipt,/async function submitReceipt\(\) \{\n\s*if\(!receiptVisible\(\)\)return;\n\s*if\(window\.NativeBookingPractice\?\.active\?\.\(\)&&!validReceiptPractice\(\)\)return/);
 assert.match(access,/function setMode\(value\) \{\n\s*if\(value&&window\.NativeBookingPractice\?\.active\?\.\(\)&&!window\.NativeBookingPractice\?\.valid\?\.\(\)\)return/);
});
test('R3 restores the original category disclosure before rendering the ordinary form',()=>{
 const app=read('booking/app.js'),picker=read('booking/service-category-picker.js');
 assert.match(app,/categoryView:window\.BookingServiceCategoryPicker\?\.capturePracticeView\?\.\(\)\|\|\[\]/);
 assert.ok(app.indexOf('restorePracticeView?.(sameScope?p.categoryView:[])')<app.indexOf('restorePracticeDraft?.(p.group,sameScope)'));
 assert.match(picker,/restorePracticeView:\(entries=\[\]\)=>\{scrollSequence\+\+;openByParticipant\.clear\(\);for\(const \[key,value\] of entries\)openByParticipant\.set\(key,value\)/);
});
test('R3 practice history renders local cancellation only and revalidates the current scoped record',()=>{
 const app=read('booking/app.js'),group=read('booking/group-booking.js'),cancel=app.slice(app.indexOf('function simulateNativeCancellation('),app.indexOf('const STATUS_LABELS'));
 assert.match(cancel,/currentPracticeBooking\(practice,booking\)/);
 assert.match(cancel,/practice\.cancelled\.add\(String\(current\.bookingId\)\)/);
 assert.doesNotMatch(cancel,/BookingSystem\.request|booking:record-data-changed|cancellationWrites\.add/);
 assert.match(app,/const renderingPractice=state\.nativePractice/);
 assert.match(app,/if\(renderingPractice\)cancelButton\.addEventListener\('click',\(\)=>simulateNativeCancellation\(renderingPractice,booking\)\)/);
 assert.match(app,/if\(practice!==state\.nativePractice\|\|!practiceValid\(\)\|\|!currentPracticeBooking\(practice,booking\)\)return/);
 assert.match(app,/view:'day-history',bookingDate:editing\.originalDate/);
 assert.match(group,/preparePracticeEdit:bookingId=>\{if\(window\.NativeBookingPractice\?\.valid\?\.\(\)\)/);
});
test('R3 native receipt location and photo preparation contain no physical device access or write',()=>{
 const receipt=read('booking/booking-receipt.js');
 const mode=receipt.slice(receipt.indexOf('async function beginNativeSnapshotMode('),receipt.indexOf('function endSnapshotMode('));
 const camera=receipt.slice(receipt.indexOf('async function startCamera('),receipt.indexOf('function showAcceptedPhoto('));
 const capture=receipt.slice(receipt.indexOf('function capturePracticeReceipt('),receipt.indexOf('function captureFrame('));
 const submit=receipt.slice(receipt.indexOf('async function submitReceipt('),receipt.indexOf('function decorateCards('));
 assert.match(mode,/loadSnapshotPolicy\(includeHistory\)/);
 assert.doesNotMatch(mode,/getCurrentPosition|requestSnapshotGps|ensureBookingStorageSdk/);
 assert.ok(camera.indexOf('if(state.practiceGeneration)')<camera.indexOf('navigator.mediaDevices'));
 assert.match(capture,/教學範例收據\.png/);assert.doesNotMatch(capture,/getUserMedia|drawImage\(video|uploadSigned/);
 assert.ok(submit.indexOf('模擬送出審核完成')<submit.indexOf('user.booking.receipt.prepare'));
 assert.ok(submit.indexOf('模擬送出審核完成')<submit.indexOf('uploadSigned('));
 assert.ok(submit.indexOf('模擬送出審核完成')<submit.indexOf('user.booking.receipt.finalize'));
});
test('R3 practice edit uses the actual overnight slot date and rejects a stale review or elapsed time',()=>{
 const app=read('booking/app.js'),fn=(name,next)=>app.slice(app.indexOf('function '+name+'('),app.indexOf('function '+next+'('));
 const slot={startAt:'2031-03-02T00:30:00+08:00',startTime:'00:30'};
 const state={editing:{},selectedSlot:slot,slotRequestSequence:7},els={bookingDate:{value:'2031-03-01'}};
 const review={editing:state.editing,date:els.bookingDate.value,slot,sequence:7};
 let now=Date.parse(slot.startAt)-1;
 const current=require('node:vm').runInNewContext(
  fn('reminderStart','legacyReminderDue')+fn('currentPracticeEditSlot','finishNativePractice')+';currentPracticeEditSlot',
  {state,els,currentServerTimeMs:()=>now}
 );
 assert.equal(current(review),true);
 assert.equal(current({...review,slot:{...slot}}),false);
 assert.equal(current({...review,date:'2031-03-02'}),false);
 assert.equal(current({...review,sequence:6}),false);
 assert.equal(current({...review,editing:{}}),false);
 assert.equal(current(review,slot.startAt),false);
 now+=1;
 assert.equal(current(review,'2031-03-01T23:59:59+08:00'),false);
});
