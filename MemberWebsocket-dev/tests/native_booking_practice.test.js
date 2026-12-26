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
 assert.match(receipt,/function beginSnapshotMode[^\n]*\n\s*if\(window\.NativeBookingPractice\?\.active\?\.\(\)\)return Promise\.resolve\(null\)/);
 assert.match(receipt,/async function submitReceipt\(\) \{\n\s*if\(window\.NativeBookingPractice\?\.active\?\.\(\)\)return/);
 assert.match(access,/function setMode\(value\) \{\n\s*if\(value&&window\.NativeBookingPractice\?\.active\?\.\(\)\)return/);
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
