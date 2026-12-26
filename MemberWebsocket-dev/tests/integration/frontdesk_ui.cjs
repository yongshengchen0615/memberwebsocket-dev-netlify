const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const loadCadence=w=>w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-conflict-cadence.js'),'utf8'));
const loadPhone=w=>w.eval(fs.readFileSync(path.join(__dirname,'../../booking/contact-phone.js'),'utf8'));
const loadFrontdesk=w=>{
 loadCadence(w);loadPhone(w);
 w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk/app.js'),'utf8'));
};
for(const mode of ['notify_only','review'])test('frontdesk UI '+mode+' uses its tenant and only offers granted operations',async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status" role="status"></p><div id="account"></div><div id="bookings"></div><button id="refresh">重新整理</button>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window,calls=[];
 w.crypto.randomUUID=()=>crypto.randomUUID();w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified',logout:()=>{},login:()=>{}};
 w.fetch=async(url,init)=>{if(!init?.body)return {ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};const b=JSON.parse(init.body);calls.push(b);return{ok:true,json:async()=>({ok:true,data:b.action==='frontdesk.public'?{name:'Shop',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}}:b.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:mode}}:{bookings:[{id:'booking-a',status:'pending',updatedAt:'v1',name:'Test',services:[]}]}})};};
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
 assert.equal(calls.every(b=>b.business==='shop-a'),true);assert.equal(calls.filter(b=>b.action==='frontdesk.bookings').length,mode==='review'?1:0);
 assert.equal(w.document.querySelectorAll('[data-review-action]').length,mode==='review'?2:0);
 assert.equal(w.document.body.textContent.includes(mode==='review'?'可確認／拒絕預約':'僅接收預約訊息'),true);w.close();
});
test('authoritative revocation clears previously rendered booking details and actions',async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><div id="account"></div><div id="bookings"></div><button id="refresh">重新整理</button>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window;let revoked=false;
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};const b=JSON.parse(init.body);if(revoked&&b.action==='frontdesk.bootstrap')return{ok:false,status:403,json:async()=>({ok:false,error:{code:'FRONTDESK_UNAVAILABLE',message:'櫃檯已停用'}})};return{ok:true,json:async()=>({ok:true,data:b.action==='frontdesk.public'?{name:'Shop',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:b.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:{bookings:[{id:'a',status:'pending',name:'Private name',phone:'Private phone',updatedAt:'v1',services:[]}]}})};};
 const ready=new Promise(r=>w.addEventListener('frontdesk-ready',r,{once:true}));loadFrontdesk(w);await ready;assert.ok(w.document.getElementById('bookings').textContent.includes('Private phone'));
 revoked=true;const failed=new Promise(resolve=>{const observer=new w.MutationObserver(()=>{if(w.document.getElementById('status').textContent.includes('停用')){observer.disconnect();resolve();}});observer.observe(w.document.getElementById('status'),{childList:true,subtree:true});});w.document.getElementById('refresh').click();await failed;
 assert.equal(w.document.getElementById('bookings').textContent,'');assert.equal(w.document.querySelectorAll('[data-review-action]').length,0);w.close();
});

test('AC-004: a stale booking list from before background cannot repaint the resumed frontdesk',{timeout:10000},async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><div id="account"></div><div id="bookings"></div><button id="refresh">重新整理</button>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,timers=new Map();let timerId=0,visibility='visible',bookingReads=0,releaseBooking;
 Object.defineProperty(w.document,'visibilityState',{get:()=>visibility});
 w.setTimeout=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;};w.clearTimeout=id=>timers.delete(id);
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 let bookingStarted;const pendingBooking=new Promise(resolve=>{bookingStarted=resolve;});
 const response=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const {action}=JSON.parse(init.body);
  if(action==='frontdesk.public')return response({name:'Shop',frontdesk:{enabled:true,liffId:'2010999999-desk'}});
  if(action==='frontdesk.bootstrap')return response({staff:{status:'approved',permissionMode:'review'}});
  if(action==='frontdesk.sync.status')return response({revision:'1'});
  if(action==='frontdesk.bookings'&&++bookingReads>1)return new Promise(resolve=>{releaseBooking=()=>resolve(response({bookings:[{id:'old',status:'pending',name:'Stale private booking',services:[]}]}));bookingStarted();});
  return response({bookings:[]});
 };
 try{
  const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
  const [id,probe]=[...timers].find(([,timer])=>timer.delay===0);timers.delete(id);probe.fn();await pendingBooking;
  visibility='hidden';w.document.dispatchEvent(new w.Event('visibilitychange'));
  visibility='visible';w.document.dispatchEvent(new w.Event('visibilitychange'));
  releaseBooking();for(let i=0;i<80;i++)await Promise.resolve();
  assert.equal(w.document.getElementById('bookings').textContent.includes('Stale private booking'),false);
 }finally{w.close();}
});

test('merchant frontdesk settings reconcile server changes without overwriting drafts',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'https://desk.test/admin/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,root=w.document.getElementById('root'),calls=[];
 let current={version:1,frontdesk:{enabled:true,liffId:'2010999999-desk',loginChannelId:'2010999999',messagingChannelId:'2010888888'},staff:[]};
 const request=async action=>{
   calls.push(action);
   assert.equal(action,'platform.frontdesk.get');
   return structuredClone(current);
 };
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 loadCadence(w);loadPhone(w);w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
 w.FrontdeskSettings.mount({root,request,business:'shop-a'});
 const details=root.querySelector('details');
 details.open=true;
 details.dispatchEvent(new w.Event('toggle'));
 await settle();
 assert.ok(calls.length>=1);
 assert.match(root.textContent,/櫃檯已設定 LINE 入口/);
 const afterInitial=calls.length;
 current={...current,version:2,staff:[{id:'staff-1',version:1,status:'pending',displayName:'收件櫃檯',permissionMode:'notify_only'}]};
 w.dispatchEvent(new w.CustomEvent('frontdesk:refresh',{detail:{business:'other-shop'}}));
 await settle();
 assert.equal(calls.length,afterInitial,'other merchant cannot trigger an update');
 w.dispatchEvent(new w.CustomEvent('frontdesk:refresh',{detail:{business:'shop-a'}}));
 await settle();
 assert.ok(calls.length>afterInitial);
 assert.match(root.textContent,/收件櫃檯/);
 const field=root.querySelector('input[name="messagingChannelId"]');
 field.value='2010777777';
 field.dispatchEvent(new w.Event('input',{bubbles:true}));
 // The server returns the same version after an explicit discard, but the
 // abandoned form must still be rebuilt from authoritative saved values.
 w.confirm=()=>true;
 const beforeSameVersion=calls.length;
 root.querySelector('button.button-outline').click();
 await settle();
 assert.ok(calls.length>beforeSameVersion);
 assert.equal(root.querySelector('input[name="messagingChannelId"]').value,'2010888888',
   'force reload must discard same-version unsaved values');
 const secondDraft=root.querySelector('input[name="messagingChannelId"]');
 secondDraft.value='2010777777';
 secondDraft.dispatchEvent(new w.Event('input',{bubbles:true}));
 const beforeDirtyRefresh=calls.length;
 current={...current,version:3,staff:[]};
 w.dispatchEvent(new w.CustomEvent('frontdesk:refresh',{detail:{business:'shop-a'}}));
 await settle();
 assert.equal(calls.length,beforeDirtyRefresh,'the draft must survive background invalidation');
 assert.equal(secondDraft.value,'2010777777');
 w.confirm=()=>true;
 root.querySelector('button.button-outline').click();
 await settle();
 assert.ok(calls.length>beforeDirtyRefresh);
 assert.equal(root.textContent.includes('收件櫃檯'),false);
 w.FrontdeskSettings.clear(root);
 const beforeDispose=calls.length;
 w.dispatchEvent(new w.CustomEvent('frontdesk:refresh',{detail:{business:'shop-a'}}));
 await settle();
 assert.equal(calls.length,beforeDispose,'revoked root must not retain listeners');
 dom.window.close();
});

test('frontdesk removal requires confirmation, sends scoped delete, and clears staff UI',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{url:'https://desk.test/admin/frontdesk-settings/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,root=w.document.getElementById('root'),staffId='10000000-0000-4000-8000-000000000006';
 let data={version:2,frontdesk:{enabled:true,loginChannelId:'2010999999',liffId:'2010999999-desk',messagingChannelId:'2010888888'},staff:[{id:staffId,version:3,status:'approved',permissionMode:'review',displayName:'刪除測試人員'}]};
 const calls=[];let allowed=false,confirmations=0,attempts=0;w.confirm=()=>{confirmations++;return allowed;};w.crypto.randomUUID=()=>crypto.randomUUID();
 const request=async(action,body)=>{calls.push({action,body});if(action==='platform.frontdesk.get')return structuredClone(data);
  if(action==='platform.frontdesk.staff.delete'){assert.equal(body.staffId,staffId);assert.equal(body.expectedVersion,3);if(++attempts===1)throw Object.assign(Error('網路回應未知'),{uncertain:true});data={...data,staff:[]};return structuredClone(data);}
  throw Error('unexpected action '+action);};
 loadCadence(w);loadPhone(w);w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
 w.FrontdeskSettings.mount({root,request,business:'shop-a'});
 root.querySelector('details').open=true;root.querySelector('details').dispatchEvent(new w.Event('toggle'));await new Promise(r=>setImmediate(r));
 assert.equal(root.querySelectorAll('.frontdesk-remove-staff').length,1);
 root.querySelector('.frontdesk-remove-staff').click();await new Promise(r=>setImmediate(r));
 assert.equal(calls.filter(x=>x.action==='platform.frontdesk.staff.delete').length,0,'cancelled confirmation must be inert');
 allowed=true;root.querySelector('.frontdesk-remove-staff').click();await new Promise(r=>setImmediate(r));
 const retry=root.querySelector('.frontdesk-remove-staff');
 assert.equal(calls.filter(x=>x.action==='platform.frontdesk.staff.delete').length,1);
 assert.equal(retry.disabled,false,'an uncertain removal must offer an enabled retry');
 assert.equal(retry.textContent,'重試相同儲存操作');
 assert.equal(retry.getAttribute('aria-label'),'重試相同儲存操作','screen readers must identify the retry');
 assert.equal(root.querySelector('.frontdesk-person select').disabled,true,'different writes stay locked');
 retry.click();await new Promise(r=>setImmediate(r));
 const deletions=calls.filter(x=>x.action==='platform.frontdesk.staff.delete');
 assert.equal(deletions.length,2,'same deletion re-sent exactly once');
 assert.deepEqual(deletions[0].body,deletions[1].body,'retry must preserve requestId, version and person');
 assert.equal(confirmations,2,'only initial cancel and initial approval should prompt');
 assert.equal(root.querySelectorAll('.frontdesk-remove-staff').length,0);
 assert.match(root.textContent,/目前沒有申請/);
 assert.match(root.textContent,/須重新申請並審核/);
 w.FrontdeskSettings.clear(root);dom.window.close();
});


test('AC-FD-UX-001: staff cards expose readable schedule, tappable phone, privacy-safe text and clear actions',async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status" role="status"></p><ol id="progress"></ol><section id="account"></section><div class="frontdesk-toolbar"><p class="frontdesk-kicker"></p><h2>待處理預約</h2><p id="bookingSummary"></p><button id="refresh">重新整理</button></div><section id="bookings"></section>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window;
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,options)=>{
  if(!options?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const {action}=JSON.parse(options.body);
  const data=action==='frontdesk.public'?{name:'店家',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:
   action==='frontdesk.bootstrap'?{staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review'}}:
   {bookings:[{id:'booking-a',name:'<img src=x onerror=alert(1)>',status:'pending',updatedAt:'v1',startAt:'2026-11-20T10:00:00',endAt:'2026-11-20T11:00:00',phone:'+886 900 123 456',partySize:2,services:[{title:'身體按摩',quantity:2}],note:'請留意需求'}]};
  return{ok:true,json:async()=>({ok:true,data})};
 };
 try {
  const html=fs.readFileSync(path.join(__dirname,'../../frontdesk/index.html'),'utf8');
  const phoneAsset=html.indexOf('../booking/contact-phone.js');
  assert.ok(phoneAsset>=0&&phoneAsset<html.indexOf('./app.js'),'entry loads the same phone helper before app');
  const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
  const card=w.document.querySelector('.frontdesk-card');
  assert.ok(card);assert.match(card.textContent,/預約日期：2026-11-20/);assert.match(card.textContent,/預約時間：10:00 – 11:00/);
  assert.equal(card.querySelector('.frontdesk-badge').textContent,'待確認');
  const dial=card.querySelector('a[href^="tel:"]');
  assert.ok(dial,'valid raw number remains tappable');
  assert.equal(dial.getAttribute('href'),'tel:+886900123456');
  assert.equal(dial.textContent,'0900123456');
  assert.match(card.querySelector('.frontdesk-participant').textContent,/第一位預約/);
  assert.match(card.querySelector('.frontdesk-participant').textContent,/身體按摩 × 2/);
  assert.match(card.querySelector('.frontdesk-participant').textContent,/預約技師：現場安排/);
  assert.equal(card.querySelectorAll('img').length,0,'server text must never be injected as markup');
  assert.equal(card.querySelectorAll('[data-review-action]').length,2);
  assert.equal(w.document.getElementById('progress').hidden,true,'approved staff do not need a completed application guide');
  assert.match(w.document.getElementById('bookingSummary').textContent,/1 筆/);
 } finally {w.close();}
});

test('AC-FD-LINE-001: distinct participants, technicians and individual notes follow LINE message ordering',async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><ol id="progress"></ol><section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p><button id="refresh"></button></div><section id="bookings"></section>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window;
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,opts)=>{
  if(!opts?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const {action}=JSON.parse(opts.body);
  const data=action==='frontdesk.public'?{name:'店家',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:
   action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:
   {bookings:[{id:'booking-a',status:'pending',updatedAt:'2026-11-20T00:00:00',bookingDate:'2026-11-20',startTime:'09:30',endTime:'10:30',name:'陳先生',phone:'+886900638213',partySize:2,adminNote:'請提前準備房間',services:[],participants:[
    {position:1,technician:'10技師',services:[{title:'身體60',quantity:1}],note:'力道較輕'},
    {position:2,technician:'11技師',services:[{title:'腳底30',quantity:1}],note:'<script>alert(1)</script>'}]}]};
  return{ok:true,json:async()=>({ok:true,data})};
 };
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
 const card=w.document.querySelector('.frontdesk-card'),blocks=card.querySelectorAll('.frontdesk-participant');
 assert.equal(blocks.length,2);
 assert.match(card.textContent,/預約日期：2026-11-20/);
 assert.match(card.textContent,/預約時間：09:30 – 10:30/);
 assert.match(card.textContent,/預約人：陳先生/);
 assert.match(card.textContent,/管理端說明：請提前準備房間/);
 assert.match(blocks[0].textContent,/第一位預約.*預約項目：身體60.*預約技師：10技師.*個別備註：力道較輕/s);
 assert.match(blocks[1].textContent,/第二位預約.*預約項目：腳底30.*預約技師：11技師/s);
 assert.equal(blocks[0].textContent.includes('腳底30'),false,'participants must not share items');
 assert.equal(card.querySelectorAll('script').length,0,'untrusted notes are text, not HTML');
 w.close();
});


test('AC-FR-MODAL-001..003: modal requires a reason; phone section appears only for walk-in and forwards original booking date indirectly',async()=>{
 const bookingId='10000000-0000-4000-8000-000000000008';
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><ol id="progress"></ol><section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p><button id="refresh">刷新</button></div><section id="bookings"></section>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window;
 const calls=[];w.crypto.randomUUID=()=>crypto.randomUUID();
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const body=JSON.parse(init.body);calls.push(body);
  const data=body.action==='frontdesk.public'?{name:'QA',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:
   body.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:
   body.action==='frontdesk.bookings'?{bookings:[{id:bookingId,name:'QA',status:'pending',updatedAt:'2026-11-20T10:00:00.000Z',bookingDate:'2026-12-12',startTime:'11:00',endTime:'12:00',totalDurationMinutes:60,services:[]}]}:
   body.action==='frontdesk.booking.reject-phone'?{booking:{status:'rejected'},phoneBookingStatus:'confirmed'}:{};
  return{ok:true,json:async()=>({ok:true,data})};
 };
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
 assert.equal(w.document.querySelector('[data-frontdesk-rejection-dialog]'),null);
 assert.equal(w.document.querySelector('#account [data-phone-registration]'),null);
 const reject=[...w.document.querySelectorAll('[data-review-action]')].find(b=>b.textContent==='拒絕預約');assert.ok(reject);reject.click();
 assert.ok(w.document.querySelector('[role=dialog]'));
 w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 assert.equal(w.document.querySelector('[role=dialog]'),null,'Escape closes without a rejection request');
 assert.equal(calls.filter(b=>b.action==='frontdesk.booking.update'||b.action==='frontdesk.booking.reject-phone').length,0);
 reject.click();
 const dialog=w.document.querySelector('[role=dialog]'),reason=dialog.querySelector('select[aria-label="選擇拒絕預約原因"]'),panel=dialog.querySelector('[data-phone-registration]');
 assert.ok(dialog);assert.equal(panel.hidden,true);assert.equal(dialog.querySelector('button[type=submit]').disabled,true);
 assert.equal(calls.filter(b=>b.action==='frontdesk.phone.catalog').length,0);
 reason.value='technician_leave';reason.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(panel.hidden,true);assert.equal(dialog.querySelector('button[type=submit]').disabled,false);
 assert.equal(calls.filter(b=>b.action==='frontdesk.phone.catalog').length,0);
 reason.value='unrecorded_phone_booking';reason.dispatchEvent(new w.Event('change',{bubbles:true}));await settle();
 assert.equal(panel.hidden,false);assert.match(panel.textContent,/2026-12-12/);
  assert.match(panel.textContent,/無須等待管理員審核/);
 assert.equal(dialog.querySelectorAll('.frontdesk-phone-service-option').length,0);
 const duration=dialog.querySelector('select[aria-label="衝突預約總時長"]');
 assert.ok(duration);assert.equal(duration.value,'60');
 assert.equal([...duration.options].some(o=>o.value==='0'),false,'invalid durations are not selectable');
 assert.equal([...duration.options].every(o=>Number(o.value)%10===0),true);
 duration.value='90';duration.dispatchEvent(new w.Event('change',{bubbles:true}));
 const time=dialog.querySelector('select[aria-label="衝突預約時間"]');
 assert.ok(time);assert.equal(time.value,'11:00');
 assert.equal([...time.options].every(o=>Number(o.value.slice(-2))%10===0),true);
 assert.match(dialog.querySelector('.frontdesk-original-booking').textContent,/原預約總時長：60 分鐘/);
 assert.equal(dialog.querySelector('button[type=submit]').disabled,false);
 w.confirm=message=>{assert.match(message,/拒絕預約/);return false;};
 dialog.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();
 assert.equal(calls.filter(b=>b.action==='frontdesk.booking.reject-phone').length,0,'canceling the second confirmation must not write');
 w.confirm=message=>{assert.match(message,/現場預約：11:00，90 分鐘/);return true;};
 dialog.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();await settle();
 const req=calls.find(b=>b.action==='frontdesk.booking.reject-phone');assert.ok(req);
 assert.equal(req.bookingId,bookingId);assert.equal(req.startTime,'11:00');
 assert.equal(req.rejectionReason,'unrecorded_phone_booking');
 assert.equal(req.totalDurationMinutes,90);assert.equal(Object.hasOwn(req,'items'),false);
 assert.equal(Object.hasOwn(req,'bookingDate'),false);
 assert.equal(Object.hasOwn(req,'contactSurname'),false);
 assert.match(req.requestId,/^[0-9a-f-]{36}$/i);assert.match(req.phoneRequestId,/^PHONE-[0-9a-f-]{36}$/i);
 assert.equal(calls.filter(x=>x.action==='frontdesk.phone.create').length,0);
  assert.match(w.document.getElementById('status').textContent,/電話／現場預約已登記並直接確認/);
  assert.doesNotMatch(w.document.getElementById('status').textContent,/等待管理員確認/);
 w.close();
});
test('AC-FR-MODAL-004: technician leave requires reason and never requests phone catalog or replacement',async()=>{
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><ol id="progress"></ol><section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p><button id="refresh">刷新</button></div><section id="bookings"></section>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'}),w=dom.window;
 const calls=[];w.crypto.randomUUID=()=>crypto.randomUUID();w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const body=JSON.parse(init.body);calls.push(body);
  const data=body.action==='frontdesk.public'?{name:'QA',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:
   body.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:
   body.action==='frontdesk.bookings'?{bookings:[{id:'10000000-0000-4000-8000-000000000008',status:'pending',updatedAt:'2026-11-20T10:00:00.000Z',services:[]}]}:{};
  return{ok:true,json:async()=>({ok:true,data})};
 };
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
 [...w.document.querySelectorAll('[data-review-action]')].find(b=>b.textContent==='拒絕預約').click();
 const dialog=w.document.querySelector('[role=dialog]'),reason=dialog.querySelector('select');
 assert.equal(dialog.querySelector('button[type=submit]').disabled,true);
 assert.equal(calls.filter(b=>b.action==='frontdesk.booking.update').length,0);
 reason.value='technician_leave';reason.dispatchEvent(new w.Event('change',{bubbles:true}));
 w.confirm=message=>{assert.match(message,/拒絕預約/);return true;};
 dialog.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await settle();await settle();
 const update=calls.find(b=>b.action==='frontdesk.booking.update');
 assert.ok(update);assert.equal(update.rejectionReason,'technician_leave');assert.equal(update.status,'rejected');
 assert.equal(calls.filter(b=>b.action==='frontdesk.phone.catalog'||b.action==='frontdesk.booking.reject-phone').length,0);
 w.close();
});

test('AC-FD-HIST-001~004: dedicated staff tab and scoped history tabs prevent HTML injection', async()=>{
 const dom=new JSDOM('<div id="root"></div>',{
  url:'https://desk.test/admin/frontdesk-settings/?business=shop-a',
  runScripts:'outside-only',pretendToBeVisual:true
 });
 const w=dom.window,root=w.document.getElementById('root'),calls=[];
 const current={version:1,frontdesk:{enabled:true,loginChannelId:'2010999999',
  liffId:'2010999999-desk',messagingChannelId:'2010888888'},staff:[]};
 const booked={bookingDate:'2026-11-20',startTime:'09:30',endTime:'10:30',
  name:'<img src=x onerror=alert(1)>',phone:'+886900000000',partySize:1,
  participants:[{position:1,technician:'10技師',note:'個別備註',
   services:[{title:'身體60',quantity:1}]}]};
 const request=async(action,body={})=>{
  calls.push({action,body});
  if(action==='platform.frontdesk.get')return structuredClone(current);
  if(action==='platform.frontdesk.history.list'){
   assert.ok(['confirmed','rejected'].includes(body.status));
   const rejected=body.status==='rejected';
   return {status:body.status,items:[{
    eventId:rejected?2:1,bookingId:'10000000-0000-4000-8000-000000000003',
    actionAt:'2026-11-20T01:30:00Z',actorName:'收件櫃檯',
    currentStatus:rejected?'cancelled':'confirmed',
    rejectionReason:rejected?'unrecorded_phone_booking':null,
    booking:booked,phoneBooking:rejected?{...booked,name:'櫃檯人員',startTime:'10:30'}:null
   }]};
  }
  throw Error('unexpected '+action);
 };
 loadCadence(w);loadPhone(w);w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
 w.FrontdeskSettings.mount({root,request,business:'shop-a'});
 const details=root.querySelector('details');
 details.open=true;details.dispatchEvent(new w.Event('toggle'));
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 await settle();await settle();
 const tabs=[...root.querySelectorAll('[role="tab"]')].filter(x=>!x.hidden);
 assert.deepEqual(tabs.map(x=>x.textContent),['LINE 設定','櫃檯人員申請與權限','確認預約','拒絕預約']);
 assert.equal(root.querySelector('#frontdesk-staff-panel').hidden,true,'people do not appear under LINE settings');
 tabs[1].click();
 assert.equal(root.querySelector('#frontdesk-staff-panel').hidden,false,'staff tab exposes own panel');
 assert.equal(root.querySelector('#frontdesk-history-panel').hidden,true);
 tabs[0].click();
 assert.equal(root.querySelector('#frontdesk-tab-rejectionSettings').hidden,true,
  'old backend contract must not expose a non-functional rejection settings tab');
 assert.equal(tabs[0].getAttribute('aria-selected'),'true');
 assert.equal(calls.filter(x=>x.action==='platform.frontdesk.history.list').length,0,'history fetch is lazy');
 tabs[2].click();await settle();await settle();
 assert.equal(tabs[2].getAttribute('aria-selected'),'true');
 assert.equal(root.querySelector('#frontdesk-line-panel').hidden,true);
 assert.equal(root.querySelector('#frontdesk-history-panel').hidden,false);
 assert.match(root.querySelector('#frontdesk-history-panel').textContent,/收件櫃檯/);
 assert.match(root.querySelector('#frontdesk-history-panel').textContent,/身體60/);
 assert.match(root.querySelector('#frontdesk-history-panel').textContent,/個別備註/);
 assert.equal(root.querySelectorAll('img').length,0,'user-provided text must not become HTML');
 tabs[3].click();await settle();await settle();
 const history=root.querySelector('#frontdesk-history-panel');
 assert.match(history.textContent,/該時段已被現場人員預約但未登記/);
 assert.match(history.textContent,/後續登記的現場／電話預約/);
 assert.match(history.textContent,/目前狀態：已取消/);
 assert.equal(calls.filter(x=>x.action==='platform.frontdesk.history.list').length,2);
 assert.deepEqual(calls.filter(x=>x.action==='platform.frontdesk.history.list').map(x=>x.body.status),['confirmed','rejected']);
 tabs[0].click();
 assert.equal(root.querySelector('#frontdesk-history-panel').hidden,true);
 assert.equal(root.querySelector('#frontdesk-line-panel').hidden,false);
 assert.match(root.textContent,/櫃檯人員申請與權限/);
 w.FrontdeskSettings.clear(root);
 assert.equal(root.querySelectorAll('.frontdesk-history-card').length,0);
 dom.window.close();
});

test('AC-FD-HIST-005: late history responses cannot overwrite another selected tab',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{
  url:'https://desk.test/admin/frontdesk-settings/?business=shop-a',
  runScripts:'outside-only',pretendToBeVisual:true
 });
 const w=dom.window,root=w.document.getElementById('root');
 let resolveFirst;
 const request=(action,body={})=>{
  if(action==='platform.frontdesk.get')return Promise.resolve({version:1,frontdesk:{enabled:true},staff:[]});
  if(action==='platform.frontdesk.history.list'&&body.status==='confirmed')
   return new Promise(resolve=>{resolveFirst=resolve;});
  if(action==='platform.frontdesk.history.list'&&body.status==='rejected')
   return Promise.resolve({items:[]});
  throw Error(action);
 };
 loadCadence(w);loadPhone(w);w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
 w.FrontdeskSettings.mount({root,request,business:'shop-a'});
 const details=root.querySelector('details');details.open=true;details.dispatchEvent(new w.Event('toggle'));
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 await settle();await settle();
 root.querySelector('#frontdesk-tab-confirmed').click();
 assert.equal(typeof resolveFirst,'function');
 root.querySelector('#frontdesk-tab-rejected').click();
 await settle();
 resolveFirst({items:[{bookingId:'stale-id',booking:{name:'不應顯示'}}]});
 await settle();
 assert.match(root.querySelector('#frontdesk-history-panel').textContent,/尚無櫃檯拒絕預約紀錄/);
 assert.doesNotMatch(root.textContent,/不應顯示/);
 w.FrontdeskSettings.clear(root);dom.window.close();
});

test('AC-FD-CONFLICT-SEC: revocation during a scoped LINE link history refresh purges member details immediately',async()=>{
 const bookingId='10000000-0000-4000-8000-000000000022';
 const html='<h1 id="businessName"></h1><p id="status" role="status"></p><ol id="progress"></ol><section id="account"></section>'+
  '<div class="frontdesk-toolbar"><p class="frontdesk-kicker"></p><h2></h2><p id="bookingSummary"></p><button id="refresh"></button></div>'+
  '<section id="bookings"></section><section id="frontdeskConflictHistory" hidden><button id="frontdeskHistoryRefresh">查看／更新紀錄</button>'+
  '<p data-frontdesk-history-status></p><div data-frontdesk-history-items></div></section>';
 const dom=new JSDOM(html,{url:'https://desk.test/frontdesk/?business=shop-a&bookingId='+bookingId,runScripts:'outside-only'}),w=dom.window;
 let allow=true;
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const b=JSON.parse(init.body);
  if(b.action==='frontdesk.history'&&!allow)
   return{ok:false,status:403,json:async()=>({ok:false,error:{code:'FRONTDESK_REVIEW_REQUIRED',message:'你沒有預約審核權限。'}})};
  const data=b.action==='frontdesk.public'?{name:'店',frontdesk:{enabled:true,liffId:'2010999999-desk'}}:
   b.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:
   b.action==='frontdesk.bookings'?{bookings:[]}:
   b.action==='frontdesk.history'?{items:[{actionAt:'2026-11-21T09:00:00Z',booking:{id:bookingId,status:'rejected',bookingDate:'2026-11-21',
    startTime:'11:00',endTime:'12:00',totalDurationMinutes:60,name:'私密會員資料',phone:'0900888777'},phoneBooking:{status:'confirmed',
    bookingDate:'2026-11-21',startTime:'11:00',endTime:'12:30',totalDurationMinutes:90}}]}:{revision:'1'};
  return{ok:true,json:async()=>({ok:true,data})};
 };
 try {
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));loadFrontdesk(w);await ready;
 const button=w.document.getElementById('frontdeskHistoryRefresh'),items=w.document.querySelector('[data-frontdesk-history-items]');
 button.click();await new Promise(resolve=>setImmediate(resolve));
 assert.match(items.textContent,/私密會員資料/);
 w.document.getElementById('refresh').click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(items.textContent,/私密會員資料/,'authorized booking refresh must retain paired history');
 allow=false;button.click();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(items.textContent,'');
 assert.equal(w.document.getElementById('frontdeskConflictHistory').hidden,true);
 assert.match(w.document.getElementById('status').textContent,/沒有預約審核權限/);
 } finally {w.close();}
});

for (const scenario of [
 {name:'daytime-inclusive-end',start:'09:00',end:'10:10',startAt:'2026-12-12T09:00:00',endAt:'2026-12-12T10:10:00',duration:70,expected:['09:00','09:10','09:20','09:30','09:40','09:50','10:00','10:10']},
 {name:'overnight-inclusive-end',start:'23:50',end:'00:10',startAt:'2026-12-12T23:50:00',endAt:'2026-12-13T00:10:00',duration:20,expected:['23:50','00:00','00:10']}
]) test('AC-WALKIN-WINDOW-001/003/005: frontdesk '+scenario.name+' includes original closing time despite legacy merchant policy',async()=>{
 const bookingId='10000000-0000-4000-8000-000000000022';
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><ol id="progress"></ol><section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p><button id="refresh">刷新</button></div><section id="bookings"></section>',{url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'});
 const w=dom.window,calls=[];let rejected=false;
 w.crypto.randomUUID=()=>crypto.randomUUID();
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const body=JSON.parse(init.body);calls.push(body);
  const data=body.action==='frontdesk.public'?{
   name:'QA',frontdesk:{enabled:true,liffId:'2010999999-desk',conflictStartMin:720,conflictStartMax:730,conflictDurationMin:700,conflictDurationMax:710}
  }:body.action==='frontdesk.bootstrap'?{staff:{status:'approved',permissionMode:'review'}}:
   body.action==='frontdesk.bookings'?{bookings:rejected?[]:[{id:bookingId,name:'測試',status:'pending',updatedAt:'2026-11-20T10:00:00.000Z',bookingDate:'2026-12-12',startTime:scenario.start,endTime:scenario.end,startAt:scenario.startAt,endAt:scenario.endAt,totalDurationMinutes:scenario.duration,services:[]}]}:{};
  if(body.action==='frontdesk.booking.reject-phone')rejected=true;
  return{ok:true,json:async()=>({ok:true,data})};
 };
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));
 loadFrontdesk(w);await ready;
 const reject=[...w.document.querySelectorAll('[data-review-action]')].find(b=>b.textContent==='拒絕預約');
 assert.ok(reject);reject.click();
 const dialog=w.document.querySelector('[role=dialog]');
 const reason=dialog.querySelector('select[aria-label="選擇拒絕預約原因"]');
 reason.value='unrecorded_phone_booking';reason.dispatchEvent(new w.Event('change',{bubbles:true}));
 const time=dialog.querySelector('select[aria-label="衝突預約時間"]');
 const duration=dialog.querySelector('select[aria-label="衝突預約總時長"]');
 const submit=dialog.querySelector('button[type="submit"]');
 assert.deepEqual([...time.options].map(o=>o.value),scenario.expected,'options must be inside original window, including closing boundary');
 assert.equal(duration.options[0].value,'10');
 assert.equal(duration.options[duration.options.length-1].value,'1430');
 assert.equal(duration.value,String(scenario.duration),'default duration follows original when valid');
 time.value=scenario.end;time.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(submit.disabled,false,'adjacent start time must be accepted by UI');
 time.value='11:50';time.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(submit.disabled,true,'forged out-of-window time must not be sent');
 time.value=scenario.end;time.dispatchEvent(new w.Event('change',{bubbles:true}));
 w.confirm=message=>{assert.match(message,/拒絕預約/);return true;};
 dialog.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
 await new Promise(resolve=>setImmediate(resolve));
 const committed=calls.filter(c=>c.action==='frontdesk.booking.reject-phone');
 assert.equal(committed.length,1,'only one paired rejection must be sent');
 assert.equal(committed[0].startTime,scenario.end);
 assert.equal(committed[0].totalDurationMinutes,scenario.duration);
 assert.equal(committed[0].bookingDate,undefined,'booking date remains server-derived');
 w.close();
});

test('AC-ADM-FD-003/004: LINE deep link auto-displays admin original/replacement, excludes other orders and protects contact details',async()=>{
 const bookingId='10000000-0000-4000-8000-000000000022';
 const otherId='10000000-0000-4000-8000-000000000023';
 const html='<h1 id="businessName"></h1><p id="status"></p><ol id="progress"></ol>'+
  '<section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p>'+
  '<button id="refresh">刷新</button></div><section id="bookings"></section>'+
  '<section id="frontdeskConflictHistory" hidden><h2 id="frontdeskHistoryHeading"></h2>'+
  '<button id="frontdeskHistoryRefresh">查看／更新紀錄</button><p data-frontdesk-history-status></p>'+
  '<div data-frontdesk-history-items></div></section>';
 const dom=new JSDOM(html,{url:'https://desk.test/frontdesk/?business=shop-a&bookingId='+bookingId,runScripts:'outside-only'});
 const w=dom.window,calls=[];
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const body=JSON.parse(init.body);calls.push(body);
  let data;
  if(body.action==='frontdesk.public')data={name:'店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(body.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review'}};
  else if(body.action==='frontdesk.bookings')data={bookings:[]};
  else if(body.action==='frontdesk.sync.status')data={revision:'1'};
  else if(body.action==='frontdesk.history')data={items:[
   {actionAt:'2026-11-22T09:00:00Z',actorRole:'admin',
    booking:{id:bookingId,status:'rejected',bookingDate:'2026-12-12',startTime:'09:00',endTime:'10:10',totalDurationMinutes:70,name:'甲先生',phone:'0900111222',partySize:1},
    phoneBooking:{id:'10000000-0000-4000-8000-000000000024',status:'confirmed',bookingDate:'2026-12-12',startTime:'10:10',endTime:'11:40',totalDurationMinutes:90}},
   {actionAt:'2026-11-22T09:01:00Z',actorRole:'admin',
    booking:{id:otherId,status:'rejected',name:'不相關會員',phone:'0900999888'},
    phoneBooking:{id:'10000000-0000-4000-8000-000000000025',status:'confirmed',totalDurationMinutes:60}}
  ]};
  else throw Error('Unexpected action: '+body.action);
  return{ok:true,json:async()=>({ok:true,data})};
 };
 try{
  const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));
  loadFrontdesk(w);await ready;await new Promise(resolve=>setImmediate(resolve));
  const historyCalls=calls.filter(x=>x.action==='frontdesk.history');
  assert.equal(historyCalls.length,1,'scoped link must load once without a refresh tap');
  assert.equal(historyCalls[0].bookingId,bookingId,'query must remain scoped in SQL request');
  const panel=w.document.getElementById('frontdeskConflictHistory');
  assert.equal(panel.hidden,false);
  assert.equal(panel.querySelectorAll('.frontdesk-history-pair').length,1);
  const visible=panel.textContent;
  assert.match(visible,/管理端拒絕預約/);
  assert.match(visible,/原預約資料/);
  assert.match(visible,/管理端修改後的預約資料/);
  assert.match(visible,/預約來源：管理端/);
  assert.match(visible,/預約人：櫃檯人員預約/);
  assert.match(visible,/09:00 – 10:10/);
  assert.match(visible,/10:10 – 11:40/);
  assert.match(visible,/總時長：90 分鐘/);
  assert.match(visible,/0900111222/);
  assert.doesNotMatch(visible,/不相關會員|0900999888/);
  assert.doesNotMatch(visible,/預約來源：櫃檯人員/);
 }finally{w.close();}
});


test('AC-FD-REJ-TABS-003/004: separate reason categories preserve drafts and save together',async()=>{
 const dom=new JSDOM('<div id="root"></div>',{
  url:'https://desk.test/admin/frontdesk-settings/?business=shop-a',
  runScripts:'outside-only',pretendToBeVisual:true
 });
 const w=dom.window,root=w.document.getElementById('root'),calls=[];
 w.crypto.randomUUID=()=> '00000000-0000-4000-8000-000000000111';
 const current={version:7,frontdesk:{enabled:true,rejectionSettings:{
  dropdownTitle:'請選擇拒絕原因',reasons:[
   {id:'technician_leave',label:'休假技師',memberDescription:'休假無法接待，請改期',enabled:true,requiresConflictTime:false},
   {id:'unrecorded_phone_booking',label:'現場預約衝突',memberDescription:'時段已滿',enabled:true,requiresConflictTime:true}
  ],modification:{dropdownTitle:'拒絕修改原因',reasons:[
   {id:'custom_00000000-0000-4000-8000-000000000001',label:'修改後時段無法安排',memberDescription:'修改時間無法安排，請改期',enabled:true,requiresConflictTime:false,hasVacationTechnicians:false}
  ]}
 }},staff:[]};
 const request=async(action,body)=>{
  calls.push({action,body});
  if(action==='platform.frontdesk.get')return structuredClone(current);
  if(action==='platform.frontdesk.history.list')return{items:[]};
  if(action==='platform.frontdesk.rejection-settings.save'){
   current.version+=1;
   current.frontdesk.rejectionSettings=structuredClone(body.rejectionSettings);
   return structuredClone(current);
  }
  throw Error('Unexpected action '+action);
 };
 loadCadence(w);loadPhone(w);w.eval(fs.readFileSync(path.join(__dirname,'../../admin/frontdesk-settings.js'),'utf8'));
 w.FrontdeskSettings.mount({root,request,business:'shop-a'});
 const details=root.querySelector('details');
 details.open=true;details.dispatchEvent(new w.Event('toggle'));
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 await settle();await settle();
 const readsAtOpen=calls.filter(c=>c.action==='platform.frontdesk.get').length;
 const tab=root.querySelector('#frontdesk-tab-rejectionSettings'),editor=root.querySelector('[data-frontdesk-rejection-settings]');
 assert.equal(tab.hidden,false);
 assert.equal(root.querySelector('#frontdesk-rejection-panel').hidden,true);
 tab.click();
 assert.equal(tab.getAttribute('aria-selected'),'true');
 assert.equal(root.querySelector('#frontdesk-line-panel').hidden,true);
 assert.equal(root.querySelector('#frontdesk-rejection-panel').hidden,false);
 const ordinaryTab=editor.querySelector('#frontdesk-reason-tab-ordinary');
 const modificationTab=editor.querySelector('#frontdesk-reason-tab-modification');
 const ordinaryPanel=editor.querySelector('[data-frontdesk-reason-category="ordinary"]');
 const modificationPanel=editor.querySelector('[data-frontdesk-reason-category="modification"]');
 assert.ok(ordinaryTab && modificationTab,'separate keyboard-accessible rejection categories');
 assert.equal(ordinaryTab.getAttribute('aria-selected'),'true');
 assert.equal(ordinaryPanel.hidden,false);
 assert.equal(modificationPanel.hidden,true);
 const description=ordinaryPanel.querySelector('textarea');
 description.value='更新後會員看到的說明';
 description.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.match(ordinaryPanel.querySelector('.frontdesk-rejection-preview').textContent,/更新後會員看到的說明/);
 ordinaryTab.focus();
 ordinaryTab.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
 assert.equal(modificationPanel.hidden,false);
 assert.equal(ordinaryPanel.hidden,true);
 assert.equal(modificationTab.getAttribute('aria-selected'),'true');
 const modificationLabel=modificationPanel.querySelector('[name^="modification-label-"]');
 modificationLabel.value='修改預約時間已滿';
 modificationLabel.dispatchEvent(new w.Event('input',{bubbles:true}));
 ordinaryTab.click();
 assert.equal(description.value,'更新後會員看到的說明','switching categories must preserve new-booking draft');
 assert.equal(modificationLabel.value,'修改預約時間已滿','switching categories must preserve modification draft');
 modificationLabel.dispatchEvent(new w.Event('invalid',{bubbles:false,cancelable:true}));
 assert.equal(modificationPanel.hidden,false,'an invalid hidden category must become visible for correction');
 ordinaryTab.click();
 root.querySelector('#frontdesk-tab-confirmed').click();await settle();
 assert.equal(root.querySelector('#frontdesk-rejection-panel').hidden,true);
 assert.equal(root.querySelector('#frontdesk-history-panel').hidden,false);
 tab.click();
 assert.equal(root.querySelector('#frontdesk-rejection-panel').hidden,false);
 assert.equal(description.value,'更新後會員看到的說明');
 assert.equal(modificationLabel.value,'修改預約時間已滿');
 assert.equal(calls.filter(c=>c.action==='platform.frontdesk.get').length,readsAtOpen,
  'tab switches must not trigger extra read or wipe unsaved drafts');
 editor.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
 await settle();await settle();
 const writes=calls.filter(c=>c.action==='platform.frontdesk.rejection-settings.save');
 assert.equal(writes.length,1,'both categories use one version-guarded request');
 assert.equal(writes[0].body.expectedVersion,7);
 assert.equal(writes[0].body.rejectionSettings.reasons[0].memberDescription,'更新後會員看到的說明');
 assert.equal(writes[0].body.rejectionSettings.modification.reasons[0].label,'修改預約時間已滿');
 assert.match(root.querySelector('.frontdesk-settings-body > [role="status"]').textContent,/拒絕預約與拒絕修改原因已一起儲存/);
 w.FrontdeskSettings.clear(root);dom.window.close();
});


test('AC-FMR-001/002: frontdesk separates new and member-modified bookings with scoped rejection choices',async()=>{
 const {defaultRejectionSettings}=await import('../../supabase/functions/_shared/frontdesk-rejection-settings.mjs');
 const dom=new JSDOM('<h1 id="businessName"></h1><p id="status"></p><div id="account"></div><div id="bookings"></div><button id="refresh">重新整理</button>',{
   url:'https://desk.test/frontdesk/?business=shop-a',runScripts:'outside-only'
 });
 const w=dom.window;
 w.crypto.randomUUID=()=>crypto.randomUUID();
 w.liff={isInClient:()=>true,init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'verified'};
 const bookings=[
  {id:'11111111-1111-4111-8111-111111111111',reviewKind:'new',status:'pending',updatedAt:'2026-11-24T13:00:00Z',name:'新預約會員',services:[]},
  {id:'22222222-2222-4222-8222-222222222222',reviewKind:'modification',status:'pending',updatedAt:'2026-11-24T13:01:00Z',name:'修改預約會員',services:[]}
 ];
 const response=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(_url,init)=>{
  if(!init?.body)return {ok:true,status:200,json:async()=>({supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'})};
  const {action}=JSON.parse(init.body);
  if(action==='frontdesk.public')return response({name:'Shop',frontdesk:{enabled:true,liffId:'2010999999-desk'}});
  if(action==='frontdesk.bootstrap')return response({staff:{status:'approved',permissionMode:'review'}});
  if(action==='frontdesk.bookings')return response({bookings,rejectionSettings:defaultRejectionSettings()});
  return response({revision:'1'});
 };
 try{
  const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));
  const rendered=new Promise(resolve=>{
    const list=w.document.getElementById('bookings');
    const observer=new w.MutationObserver(()=>{
      if(list.querySelectorAll('[data-kind]').length!==2)return;
      observer.disconnect();resolve();
    });
    observer.observe(list,{subtree:true,childList:true});
  });
  loadFrontdesk(w);await ready;await rendered;
  const newCard=w.document.querySelector('[data-kind="new"]').closest('article');
  const modCard=w.document.querySelector('[data-kind="modification"]').closest('article');
  assert.match(newCard.textContent,/新預約會員.*確認預約.*拒絕預約/s);
  assert.match(modCard.textContent,/修改預約會員.*確認修改預約.*拒絕修改預約/s);
  modCard.querySelector('[data-review-action="rejected"]').click();
  let dialog=w.document.querySelector('[data-frontdesk-rejection-dialog]');
  assert.ok(dialog,'modification rejection dialog must open');
  assert.match(dialog.textContent,/拒絕修改預約/);
  let options=[...dialog.querySelectorAll('select[aria-label] option')].map(option=>option.textContent);
  assert(options.includes('修改後時段無法安排'),'only modification reasons are offered');
  assert(!options.includes('該時段已被現場人員預約但未登記'),'ordinary reasons must not leak');
  dialog.querySelector('.frontdesk-modal-cancel').click();
  newCard.querySelector('[data-review-action="rejected"]').click();
  dialog=w.document.querySelector('[data-frontdesk-rejection-dialog]');
  assert.match(dialog.textContent,/拒絕預約/);
  options=[...dialog.querySelectorAll('select[aria-label] option')].map(option=>option.textContent);
  assert(options.includes('該時段已被現場人員預約但未登記'),'new bookings retain ordinary reasons');
  assert(!options.includes('修改後時段無法安排'),'modification reason must not leak');
 }finally{w.close();}
});

test('AC-FRONTDESK-COMPANION-OWNER: protect first booking member only for linked companion bookings',()=>{
 const dom=new JSDOM('<body></body>',{url:'https://desk.test/',runScripts:'outside-only'}),w=dom.window;
 try{
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-edit-form.js'),'utf8'));
  const node=(tag,txt)=>{const e=w.document.createElement(tag);if(txt!=null)e.textContent=txt;return e};
  const options={bookingDate:'2099-01-02',maxPartySize:2,technicians:[{id:'a',name:'技師甲'},{id:'b',name:'技師乙'}],
    services:[{id:'foot',name:'腳底',type:'腳底',active:true}],participants:[
     {position:1,technicianId:'a',items:[{serviceId:'foot',quantity:1}]},
     {position:2,friendName:'合成同行好友',technicianId:'b',items:[{serviceId:'foot',quantity:1}]}]};
  const mount=locked=>{const {form}=w.FrontdeskBookingEditForm({node,options:{...options,companionOwnerLocked:locked},feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected slot lookup')}});w.document.body.append(form);return form;};
  const remove=(form,index)=>[...form.querySelectorAll('[data-edit-person="'+index+'"] button')].find(button=>button.textContent.includes('移除第'));
  const locked=mount(true);
  assert.equal(remove(locked,0).disabled,true,'first person is protected before submission');
  assert.match(locked.textContent,/第一位.*預約會員本人.*不可移除/);
  remove(locked,0).onclick();
  assert.equal(locked.querySelectorAll('[data-edit-person]').length,2,'direct invocation cannot remove protected owner');
  assert.equal(remove(locked,1).disabled,false);
  remove(locked,1).click();
  assert.equal(locked.querySelectorAll('[data-edit-person]').length,1,'ordinary companion removal remains available');
  const ordinary=mount(false);
  assert.equal(remove(ordinary,0).disabled,false);
  remove(ordinary,0).click();
  assert.equal(ordinary.querySelectorAll('[data-edit-person]').length,1,'legacy unlinked reservation can remove original first');
 }finally{w.close();}
});

test('AC-FRONTDESK-GENDER-GATE-ROUND2: new guest needs gender before technician and service; original legacy sex stays read-only',()=>{
 const dom=new JSDOM('<body></body>',{url:'https://desk.test/',runScripts:'outside-only'}),w=dom.window;
 try{
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-edit-form.js'),'utf8'));
  const node=(tag,txt)=>{const e=w.document.createElement(tag);if(txt!=null)e.textContent=txt;return e};
  const {form}=w.FrontdeskBookingEditForm({node,options:{bookingDate:'2099-01-02',maxPartySize:2,technicians:[{id:'a',name:'技師甲'},{id:'b',name:'技師乙'}],services:[{id:'foot',name:'腳底',type:'腳底',active:true}],participants:[{position:1,technicianId:'a',items:[{serviceId:'foot',quantity:1}]}]},feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected slot lookup')}});
  w.document.body.append(form);
  const card=i=>form.querySelector('[data-edit-person="'+i+'"]');
  assert.equal(card(0).querySelector('[data-edit-input="gender"]').disabled,true);
  assert.equal(card(0).querySelector('[data-edit-input="technician"]').disabled,false);
  form.querySelector('[data-edit-add-person]').click();
  const gender=()=>card(1).querySelector('[data-edit-input="gender"]');
  const staff=()=>card(1).querySelector('[data-edit-input="technician"]');
  const service=()=>card(1).querySelector('[data-edit-service="foot"]');
  assert.equal(gender().value,'');
  assert.equal(staff().disabled,true);
  assert.equal(service().matches(':disabled'),true);
  gender().value='female';gender().dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(staff().disabled,false);
  assert.equal(service().matches(':disabled'),false);
  assert.equal(card(0).querySelector('[data-edit-input="technician"]').value,'a');
 }finally{w.close()}
});

test('AC-FRONTDESK-CATEGORY-ROUND2: category presentation opens one group per guest and survives an item selection',()=>{
 const dom=new JSDOM('<body></body>',{url:'https://desk.test/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 try{
  w.matchMedia=()=>({matches:true});w.HTMLElement.prototype.scrollIntoView=function(){};
  for(const file of ['booking/service-category-picker.js','frontdesk-edit-form.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../'+file),'utf8'));
  const node=(tag,txt)=>{const e=w.document.createElement(tag);if(txt!=null)e.textContent=txt;return e};
  const {form}=w.FrontdeskBookingEditForm({node,options:{bookingDate:'2099-01-02',maxPartySize:2,technicians:[{id:'a',name:'技師甲'}],services:[{id:'foot',name:'腳底',type:'腳底',active:true},{id:'foot2',name:'深層腳底',type:'腳底',active:true},{id:'body',name:'指壓',type:'身體',active:true}],participants:[{position:1,gender:'female',technicianId:'a',items:[{serviceId:'body',quantity:1}]}]},feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected slot lookup')}});
  w.document.body.append(form);
  const card=()=>form.querySelector('[data-edit-person="0"]');
  const category=()=>card().querySelector('.frontdesk-service-listing .service-category-trigger');
  assert.ok(category(),'available services must use category triggers');
  assert.equal(category().getAttribute('aria-expanded'),'false');assert.match(category().textContent,/腳底（2）/);
  category().click();assert.equal(category().getAttribute('aria-expanded'),'true');
  card().querySelector('[data-edit-service="foot"]').click();
  assert.equal(category().getAttribute('aria-expanded'),'true');assert.match(category().textContent,/腳底（1）/);
  assert.equal(card().querySelector('[data-edit-service="foot"]').getAttribute('aria-pressed'),'true');
  form.querySelector('[data-edit-add-person]').click();
  const guest=form.querySelector('[data-edit-person="1"]');
  assert.equal(guest.querySelector('.service-category-trigger').getAttribute('aria-expanded'),'false');
 }finally{w.close()}
});

test('AC-FRONTDESK-SORT-ROUND3: service groups follow the merchant and available items follow member price order without changing selected order',()=>{
 const dom=new JSDOM('<body></body>',{url:'https://desk.test/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 try{
  w.matchMedia=()=>({matches:true});w.HTMLElement.prototype.scrollIntoView=function(){};
  for(const file of ['booking/service-price-sort.js','booking/service-category-picker.js','frontdesk-edit-form.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../'+file),'utf8'));
  const node=(tag,txt)=>{const e=w.document.createElement(tag);if(txt!=null)e.textContent=txt;return e};
  const services=[
   {id:'foot-high',name:'A 高價腳底',type:'腳底',priceAmount:1600,active:true},
   {id:'body',name:'身體',type:'身體',priceAmount:1100,active:true},
   {id:'foot-low',name:'Z 低價腳底',type:'腳底',priceAmount:800,active:true},
   {id:'extra',name:'其他',type:'其他',priceAmount:100,active:true},
  ];
  const {form}=w.FrontdeskBookingEditForm({node,options:{bookingDate:'2099-01-02',maxPartySize:2,serviceTypes:['身體','腳底','其他'],technicians:[{id:'a',name:'技師甲'}],services,participants:[{position:1,gender:'female',technicianId:'a',items:[{serviceId:'extra',quantity:1}]}]},feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected slot lookup')}});
  w.document.body.append(form);
  const available=()=>form.querySelector('[data-edit-person="0"] .frontdesk-service-listing');
  const groups=()=>[...available().querySelectorAll('[data-service-category]')].map(e=>e.dataset.serviceCategory);
  const foot=()=>available().querySelector('[data-service-category="腳底"]');
  const ids=()=>[...foot().querySelectorAll('[data-edit-service]')].map(e=>e.dataset.editService);
  assert.deepEqual(groups(),['身體','腳底']);
  assert.deepEqual(ids(),['foot-low','foot-high']);
  foot().querySelector('.service-category-trigger').click();
  foot().querySelector('[data-edit-service="foot-low"]').click();
  assert.deepEqual(groups(),['身體','腳底']);
  assert.deepEqual(ids(),['foot-high']);
  const selected=()=>form.querySelectorAll('[data-edit-person="0"] .frontdesk-service-listing')[1];
  assert.deepEqual([...selected().querySelectorAll('[data-edit-service]')].map(e=>e.dataset.editService),['foot-low','extra']);
  selected().querySelector('[data-edit-service="foot-low"]').click();
  assert.deepEqual(ids(),['foot-low','foot-high']);
  assert.equal(foot().querySelector('.service-category-trigger').getAttribute('aria-expanded'),'true');
 }finally{w.close()}
});


test('AC505-084 frontdesk alternate designation B satisfies required group and removing last designation does not silently choose A',()=>{
 const dom=new JSDOM('<body></body>',{url:'https://desk.test/',runScripts:'outside-only'}),w=dom.window;
 try{
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-edit-form.js'),'utf8'));
  const node=(tag,txt)=>{const e=w.document.createElement(tag);if(txt!=null)e.textContent=txt;return e};
  const {form}=w.FrontdeskBookingEditForm({node,options:{bookingDate:'2099-01-02',maxPartySize:2,primaryRequired:true,primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],
   technicians:[{id:'a',name:'A',gender:'male'},{id:'b',name:'B',gender:'female'},{id:'c',name:'C',gender:'female'}],
   services:[{id:'ordinary',name:'一般服務',type:'腳底',active:true},{id:'restricted',name:'女客限定服務',type:'指壓',active:true,femaleRequiresFemaleTechnician:true}],
   participants:[{position:1,gender:'female',technicianId:'c',items:[{serviceId:'ordinary',quantity:1},{serviceId:'restricted',quantity:1}]},
    {position:2,gender:'female',technicianId:'b',items:[{serviceId:'ordinary',quantity:1}]}]},feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected slot lookup')}});
  w.document.body.append(form);
  const lookup=()=>[...form.querySelectorAll('button')].find(e=>e.textContent==='查看可預約時段');
  const choice=()=>form.querySelector('[data-edit-person="0"] [data-edit-input="technician"]');
  assert.equal(lookup().disabled,false,'B is a valid designation despite scalar A');
  [...form.querySelectorAll('[data-edit-person="1"] button')].find(e=>e.textContent.includes('移除第')).click();
  assert.equal(choice().value,'c','multi must not silently assign A');
  assert.equal(choice().querySelector('option[value="a"]'),null,'incompatible male A not offered for female restricted service');
  assert.match(choice().querySelector('option[value="b"]').textContent,/活動專屬技師/);
  assert.equal(lookup().disabled,true);
  choice().value='b';choice().dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(lookup().disabled,false);
 }finally{w.close();}
});
