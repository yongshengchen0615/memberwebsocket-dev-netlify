const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

test('R3 release pages declare native tutorial entry and preserve the original manual button',()=>{
 for(const surface of ['member','points','event','calendar','booking']){
  const html=read(surface+'/index.html');
  assert.match(html,/data-user-tour="[^"]+" data-native-tutorial/);
  assert.match(html,/user-tour\.js[^"]+native-entry=20261226-3/);
  assert.match(html,/user-tour\.css[^"]+native-entry-layout=20261226-1/);
 }
 const tour=read('user-tour.js');
 assert.match(read('user-tour.css'),/#nativePagePracticeNotice\.member-tour-dialog\.member-native-inline\s*\{\s*z-index: auto;/);
 assert.ok(tour.indexOf("if(trigger&&ui.surfaceView?.hasAttribute('data-native-tutorial'))")<tour.indexOf("const first=findStep(0,1),journey"));
 assert.match(tour,/window.NativeBookingPractice.start\(valid\)/);
 assert.match(tour,/return beginNativePage\(trigger,grant\)/);
});
test('R3 actual adapters remain guarded after closing their original modal',()=>{
 const tour=read('user-tour.js');
 assert.match(tour,/if\(nativePage!==session\|\|session.ending\)return/);
 assert.match(tour,/if\(!adapter.api.active\(\)\)adapter.api.start\(\(\)=>nativePageValid\(session\)\)/);
 for(const file of ['member/profile-unified-edit.js','member/member-friends.js','points/point-transfer.js','points/pointcard-ticket-overview.js','event/app.js']){
  const source=read(file);
  assert.match(source,/active:\(\)=>Boolean\(practice\),canEnter:/,file);
  assert.match(source,/window.NativePagePractice\?\.refresh\?\.\(\)/,file);
 }
 assert.match(tour,/session.refreshing\|\|event.type==='drop'/);
 assert.match(tour,/session.adapters.some\(adapter=>target.closest\(adapter.selector\)&&!adapter.api.active\(\)\)/);
});
test('R3 shared mutation gateways deny real writes but preserve reads during original tutorial',()=>{
 const member=read('member-system.js'),booking=read('booking/common.js'),point=read('points/pointcard-ticket-overview.js'),event=read('event/app.js');
 assert.match(member,/if \(isWrite && clientType !== 'admin' && \(window.MemberNativeSignupTutorial\?\.active\?\.\(\)\|\|window.NativePagePractice\?\.active\?\.\(\)\)\) return Promise.reject\(clientError\('PRACTICE_ONLY'/);
 assert.match(booking,/if \(options.write && body.clientType !== 'admin' && window.NativeBookingPractice\?\.active\?\.\(\)\) return Promise.reject\(clientError\('PRACTICE_ONLY'/);
 assert.match(point,/if\(\(practice\|\|window.NativePagePractice\?\.active\?\.\(\)\)&&operation!=='member.settings.get'\)throw/);
 for(const source of [point,event])assert.match(source,/async function refreshLiveLocation\(\) \{\n\s*if\(window.NativePagePractice\?\.active\?\.\(\)&&!practice\)return/);
});

test('R3 original monthly tier selection is captured before lazy or already-open practice and restored only on matching exit',()=>{
 const tour=read('user-tour.js'),booking=read('booking/app.js');
 assert.match(tour,/tierView:captureNativeTierView\(ui.view\)/);
 assert.match(tour,/if\(entry&&!entry.key\)entry.key=entry.node.querySelector/);
 assert.match(tour,/if\(tab&&tab.getAttribute\('aria-pressed'\)!=='true'\)tab.click\(\)/);
 assert.match(tour,/restoreNativeTierView\(session.tierView\)/);
 assert.match(booking,/tierView:window.NativePagePractice\?\.captureTierView\?\.\(els.bookingView\)/);
 assert.match(booking,/if\(sameScope\)\{window.NativePagePractice\?\.restoreTierView\?\.\(p.tierView\)/);
});
