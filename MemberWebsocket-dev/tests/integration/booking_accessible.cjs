const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const {PGlite} = require('@electric-sql/pglite');
const root = path.join(__dirname,'../..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve,25));

test('accessible mode is opt-in beside user name, exposes tickets and preserves booking DOM',async()=>{
  const dom = new JSDOM(read('booking/index.html'),{url:'https://example.test/booking/',runScripts:'outside-only'});
  const w = dom.window;
  try {
    let opens=0,refreshes=0;
    const entries=[];
    w.BookingReceipts={openAccessible:()=>opens++,refresh:()=>refreshes++,beginSnapshotMode:async({includeHistory}={})=>{entries.push(includeHistory);w.dispatchEvent(new w.CustomEvent('booking:snapshot-location-state',{detail:{status:'ready'}}));},endSnapshotMode:()=>{}};
    w.BookingBenefits={getItems:()=>[],syncNow:()=>{}};
    w.eval(read('ui-components.js'));w.eval(read('booking/booking-accessible.js'));
    await tick();
    w.dispatchEvent(new w.CustomEvent('booking:member-loaded',{detail:{profile:{lineUserId:'test:member'}}}));
    const toggle=w.document.getElementById('bookingAccessibleToggle');
    assert.equal(toggle.previousElementSibling.id,'memberName');
    assert.ok(toggle.closest('#bookingView .topbar'));
    assert.equal(toggle.getAttribute('aria-pressed'),'false');
    assert.ok(w.document.getElementById('calendarGrid'));
    toggle.click();
    assert.equal(toggle.getAttribute('aria-pressed'),'true');
    assert.equal(w.localStorage.getItem('booking-mode:v2:test:member'),null);
    assert.ok(w.document.getElementById('bookingForm'),'Existing form must survive mode switch');
    w.document.getElementById('bookingAccessibleUpload').click();
    assert.equal(opens,1); assert.deepEqual(entries,[true]);
    assert.equal(refreshes,0,'mode entry must not issue a second history read beside the policy read');
    w.dispatchEvent(new w.CustomEvent('booking:benefits-loaded',{detail:{items:[
      {kind:'event',selectionId:'EC-ISSUED',selectable:true,title:'<img src=x onerror=alert(1)>',claimRequired:false},
      {kind:'event',selectable:true,title:'未發放不可選',claimRequired:true},
      {kind:'points',selectionId:'PT-A',selectable:true,title:'點數券',conditionLabel:'需身體項目'},
      {kind:'event',selectable:false,title:'已使用'},
      {kind:'points',selectionId:'PT-B',selectable:true,title:'未來預約已保留但快照點數充足',reservedForBooking:true},
       {kind:'points',selectable:false,title:'未來預約已保留而點數不足',reservedForBooking:true},
      {kind:'calendar',selectable:true,title:'活動'},
    ]}}));
    const tickets=w.document.getElementById('bookingAccessibleTickets');
    assert.equal(tickets.children.length,3); assert.equal(tickets.querySelector('img'),null);
    assert.match(tickets.textContent,/可供登記/); assert.doesNotMatch(tickets.textContent,/未發放不可選/); assert.match(tickets.textContent,/需身體項目/);
     assert.match(tickets.textContent,/未來預約已保留但快照點數充足/);
     assert.doesNotMatch(tickets.textContent,/未來預約已保留而點數不足/);
    assert.equal(tickets.querySelector('input'),null,'Ticket display must not silently redeem or claim');
    w.dispatchEvent(new w.CustomEvent('booking:receipts-updated',{detail:{submissions:[{status:'bound',settlement:{service_minutes:60,reward_details:[{points:2}]}}]}}));
    assert.match(w.document.getElementById('bookingAccessibleStatus').textContent,/60 分鐘.*2 點/);
    toggle.click(); assert.equal(toggle.getAttribute('aria-pressed'),'false');
    assert.ok(w.document.getElementById('bookingForm'));
  } finally {w.dispatchEvent(new w.Event('pagehide')); w.close();}
});

test('calendar is default for every member regardless of old preferences and unavailable storage',async()=>{
  const create=async(initial={},unavailable=false)=>{
    const dom=new JSDOM(read('booking/index.html'),{url:'https://example.test/booking/',runScripts:'outside-only'});
    const w=dom.window;
    for(const [key,value] of Object.entries(initial)) w.localStorage.setItem(key,value);
    if(unavailable) Object.defineProperty(w,'localStorage',{get(){throw new Error('storage unavailable');}});
    w.BookingReceipts={refresh:()=>{}};w.BookingBenefits={getItems:()=>[]};
    w.eval(read('ui-components.js'));w.eval(read('booking/booking-accessible.js'));await tick();
    return dom;
  };
  const load=(w,id)=>w.dispatchEvent(new w.CustomEvent('booking:member-loaded',{detail:{profile:{lineUserId:id}}}));
  const dom=await create({'booking-accessible-mode':'1','booking-mode:v2:test:mode-a':'accessible'}),w=dom.window;
  try {
    const toggle=w.document.getElementById('bookingAccessibleToggle');
    load(w,'test:mode-a'); assert.equal(toggle.getAttribute('aria-pressed'),'false');
    assert.equal(w.localStorage.getItem('booking-mode:v2:test:mode-a'),'accessible');
    const note=w.document.getElementById('memberNote');note.value='unsent draft';
    toggle.click();assert.equal(toggle.getAttribute('aria-pressed'),'true');
    toggle.click();assert.equal(note.value,'unsent draft');
    toggle.click();load(w,'test:mode-b');assert.equal(toggle.getAttribute('aria-pressed'),'false');
    load(w,'test:mode-a');assert.equal(toggle.getAttribute('aria-pressed'),'false');
    assert.equal(w.localStorage.getItem('booking-mode:v2:test:mode-a'),'accessible');
  }finally{w.close();}
  for(const preference of ['accessible','general','invalid']) {
    const next=await create({'booking-mode:v2:test:mode-a':preference});
    try{
      load(next.window,'test:mode-a');
      assert.equal(next.window.document.getElementById('bookingAccessibleToggle').getAttribute('aria-pressed'),'false');
      assert.equal(next.window.localStorage.getItem('booking-mode:v2:test:mode-a'),preference);
    }finally{next.window.close();}
  }
  const blocked=await create({},true);
  try{
    const bw=blocked.window,toggle=bw.document.getElementById('bookingAccessibleToggle');
    load(bw,'test:mode-a');assert.equal(toggle.getAttribute('aria-pressed'),'false');
    toggle.click();assert.equal(toggle.getAttribute('aria-pressed'),'true');
    load(bw,'test:mode-b');assert.equal(toggle.getAttribute('aria-pressed'),'false');
  }finally{blocked.window.close();}
});

async function snapshotPractice(t) {
  const {window:w}=new JSDOM(read('booking/index.html'),{url:'https://example.test/booking/',runScripts:'outside-only'});
  t.after(()=>w.close());
  const emit=(name,detail)=>w.dispatchEvent(new w.CustomEvent(name,{detail}));
  const load=lineUserId=>emit('booking:member-loaded',{profile:{lineUserId}});
  const rows=[{receiptId:'a',status:'awaiting_review'},{receiptId:'b',status:'bound'}];
  const refresh=(submissions=rows)=>emit('booking:receipts-updated',{submissions});
  const toggle=w.document.getElementById('bookingAccessibleToggle');
  const tab=key=>w.document.getElementById('snapshotHistoryTab-'+key);
  const selected=key=>{
    assert.equal(w.document.querySelector('[data-snapshot-history-tab][aria-selected="true"]')?.dataset.snapshotHistoryTab,key);
    assert.equal(w.document.querySelector('#bookingSnapshotHistory [role="tabpanel"]:not([hidden])')?.id,'snapshotHistoryPanel-'+key);
    assert.equal(tab(key).tabIndex,0);
  };
  let serial=0,active=0;
  w.BusinessContext={slug:'shop-a',generation:1,allows:()=>true};
  w.NativeBookingPractice={generation:()=>active,active:()=>!!active,valid:()=>!!active};
  w.BookingReceipts={beginSnapshotMode:async()=>refresh(),endSnapshotMode:()=>refresh([])};
  w.eval(read('booking/booking-accessible.js'));
  await new Promise(resolve=>w.addEventListener('DOMContentLoaded',resolve,{once:true}));
  load('member-a');
  const enter=()=>{active=++serial;toggle.click();};
  // As in app.js, the practice is still active while its UI is being dismissed.
  const exit=()=>{w.BookingAccessibility.exitNativePractice();active=0;};
  return {w,emit,load,toggle,tab,selected,enter,exit,refresh,rows};
}

for(const original of ['pending','registered']) {
  test('AC497-009 snapshot practice isolates clicks and keyboard changes from '+original,async t=>{
    const {w,toggle,tab,selected,enter,exit,refresh,rows}=await snapshotPractice(t);
    toggle.click();
    if(original==='registered')tab(original).click();
    selected(original);
    toggle.click();
    enter();
    tab('withdrawn').click();
    refresh();
    selected('withdrawn');
    exit();
    toggle.click();
    selected(original);
    toggle.click();
    enter();
    selected(original);
    tab(original).dispatchEvent(new w.KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
    selected('withdrawn');
    assert.equal(w.document.activeElement,tab('withdrawn'));
    toggle.click(); // Return to calendar before ending practice.
    exit();
    toggle.click();
    selected(original);
    refresh([rows[original==='pending'?1:0]]);
    selected('registered'); // Auto-follow a nonempty tab, but preserve an explicit empty tab.
  });
}

for(const change of ['member','shop','access ended','features revoked']) {
  test('AC497-009 snapshot practice discards prior selections on '+change,async t=>{
    const {w,emit,load,toggle,tab,selected,enter,exit}=await snapshotPractice(t);
    toggle.click();
    tab('registered').click();
    toggle.click();
    enter();
    tab('withdrawn').click();
    selected('withdrawn');
    if(change==='member')load('member-b');
    if(change==='shop'){w.BusinessContext.slug='shop-b';w.BusinessContext.generation++;}
    if(change==='access ended')emit('member:access-ended');
    if(change==='features revoked'){
      w.BusinessContext.allows=()=>false;
      emit('business:features-changed');
      assert.equal(toggle.disabled,true);
    }
    exit();
    w.BusinessContext.allows=()=>true;
    emit('business:features-changed');
    toggle.click();
    selected('pending');
  });
}

test('admin receipt queue registers actual minutes with one locked submission and exposes missing reward rules',async()=>{
  const dom=new JSDOM('<section id="bookingAdminQueuePanel"></section>',{url:'https://example.test/admin/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window; const registrations=[]; let resolveRegister; let completedRecord=null;
  try {
    const receipt={receiptId:'BR-fixture',updatedAt:'2026-10-03T00:00:00Z',memberName:'Member',memberCode:'M',createdAt:'2026-10-03T00:00:00Z'};
    w.MemberSystem={getSession:()=>({config:{},idToken:'admin-fixture'}),request:async(c,t,token,action,payload)=>{
      if(action.endsWith('.url')) return {signedUrl:'https://example.test/receipt.jpg'};
      if(action.endsWith('.options')) return {
        services:[{id:'service',title:'Body',service_type:'body',duration_minutes:30}],
        bookings:[],primaryTechnicianConfigured:true,primaryTechnicianId:'tech-1',requirePrimaryTechnician:true,maxPartySize:1,technicians:[{technicianId:'tech-1',name:'主要技師'}],rewardRules:[],
        benefitCatalog:{
          eventTicketMaxPerDay:1,pointTicketMaxPerRedemption:3,
          items:[
            {kind:'points',selectionId:'point-ticket',selectable:true,title:'Body Ticket',subtitle:'消耗 3 點',pointCost:3,pointBalance:5,cardId:'card',cardTitle:'Body Card',requiredServiceIds:['service'],requiredServiceMatchMode:'any'},
            {kind:'points',selectionId:'point-ticket-2',selectable:true,title:'Body Ticket 2',subtitle:'消耗 3 點',pointCost:3,pointBalance:5,cardId:'card',cardTitle:'Body Card',requiredServiceIds:['service'],requiredServiceMatchMode:'any'},
            {kind:'event',selectionId:'',selectable:false,title:'Unclaimed Event',claimRequired:true,disabledReason:'會員尚未領取此活動票券；管理員不可代替會員領取。'}
          ]
        },
        currentBenefits:[],currentBookingServiceIds:[],currentBookingStatus:''
      };
      if(action.endsWith('.register')) {
        registrations.push(payload);
        return new Promise(resolve=>{resolveRegister=value=>{
          completedRecord={
            receiptId:'BR-fixture',bookingId:value.bookingId,status:'bound',reviewStatus:'completed',
            memberName:'Member',memberCode:'M',createdAt:'2026-10-03T00:00:00Z',updatedAt:'2026-10-03T01:00:00Z',completedAt:'2026-10-03T01:00:00Z',
            bookingDate:'2020-01-01',startTime:'10:03',serviceMinutes:60,points:2,
            services:[{title:'Body',minutes:60,quantity:1,serviceType:'body'}],
            benefits:[{kind:'points',title:'Body Ticket',status:'redeemed'}]
          };
          resolve(value);
        };});
      }
      if(action.endsWith('.list')) return {submissions:[],accessibleRecords:completedRecord?[completedRecord]:[]};
      return {submissions:[]};
    }};
    w.eval(read('booking/service-type-color.js')); w.eval(read('booking/service-category-picker.js')); w.eval(read('admin/booking-accessible-admin.js')); await tick();
    w.dispatchEvent(new w.CustomEvent('admin:accessible-receipts-updated',{detail:{submissions:[receipt]}}));
    w.document.querySelector('#accessibleAdminQueueList button').click(); await tick();
    assert.match(w.document.getElementById('accessibleAdminMessage').textContent,/未設定服務集點規則/);
    const row=w.document.querySelector('.accessible-admin-item');
    const check=row.querySelector('[data-service-check]'); check.checked=true; check.dispatchEvent(new w.Event('change'));
    row.querySelector('[data-minutes]').value='60';
    const benefitChecks=w.document.querySelectorAll('[data-benefit-check]');
    assert.equal(benefitChecks.length,3);
    assert.equal(benefitChecks[0].disabled,false);
    assert.equal(benefitChecks[1].disabled,false);
    assert.equal(benefitChecks[2].disabled,true);
    assert.match(w.document.getElementById('accessibleAdminBenefits').textContent,/Unclaimed Event/);
    benefitChecks[0].checked=true; benefitChecks[0].dispatchEvent(new w.Event('change'));
    const pointSummary=w.document.getElementById('accessibleAdminPointSummary').textContent;
    assert.match(pointSummary,/Body Card/); assert.match(pointSummary,/目前可用5 點/); assert.match(pointSummary,/本次扣除3 點/); assert.match(pointSummary,/審核後剩餘2 點/);
    assert.equal(benefitChecks[1].disabled,true,'A second 3-point ticket must be blocked when only 2 points remain');
    w.document.getElementById('accessibleAdminDate').value='2020-01-01';
    const timeInput=w.document.getElementById('accessibleAdminTime');
    assert.equal(timeInput.step,'60');
    timeInput.value='10:03';
    const form=w.document.getElementById('accessibleAdminForm');
    form.dispatchEvent(new w.Event('submit',{cancelable:true})); form.dispatchEvent(new w.Event('submit',{cancelable:true})); await tick();
    assert.equal(registrations.length,1); assert.equal(registrations[0].startTime,'10:03'); assert.equal(Object.hasOwn(registrations[0],'bookingId'),false);
    assert.deepEqual(JSON.parse(JSON.stringify(registrations[0].participants)),[{technicianId:'tech-1',memberNote:'',items:[{serviceId:'service',minutes:60,quantity:1}]}]);
    assert.deepEqual(JSON.parse(JSON.stringify(registrations[0].benefits)),[{kind:'points',id:'point-ticket'}]);
    assert.equal(w.document.getElementById('accessibleAdminClose').disabled,true);
    resolveRegister({bookingId:'booking',settlement:{serviceMinutes:60,rewards:[{points:2}]}}); await tick();
    assert.equal(w.document.getElementById('accessibleAdminModal').classList.contains('hidden'),true);
    assert.match(w.document.getElementById('accessibleAdminQueueList').textContent,/Body.*60 分鐘.*新增 2 點.*核銷 1 張票券/);
    assert.equal(w.document.querySelector('[data-accessible-filter="completed"]').classList.contains('active'),true);
    const recordButton=w.document.getElementById('accessibleAdminQueueList').querySelector('button');
    assert.equal(recordButton.textContent,'查看紀錄');
    recordButton.click(); await tick();
    assert.match(w.document.getElementById('accessibleAdminRecordStats').textContent,/60 分鐘.*2 點.*1 張/);
    assert.match(w.document.getElementById('accessibleAdminRecordServices').textContent,/Body/);
    const benefitRecord=w.document.getElementById('accessibleAdminRecordBenefits');
    const ticketCard=benefitRecord.querySelector('.booking-ticket-card.kind-points');
    assert.ok(ticketCard,'Completed accessible records should render a point-ticket card');
    assert.equal(ticketCard.querySelector('.booking-ticket-kind')?.textContent,'集點卡票券');
    assert.equal(ticketCard.querySelector('.booking-ticket-status')?.textContent,'已核銷');
    assert.equal(ticketCard.querySelector('.booking-ticket-field strong')?.textContent,'Body Ticket');
  } finally {w.dispatchEvent(new w.Event('pagehide')); w.close();}
});

test('accessible receipt camera sends a receipt without a booking and locks duplicate clicks',async()=>{
  const dom=new JSDOM('<div id="bookingView"></div>',{url:'https://example.test/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window; const calls=[];
  try {
    Object.defineProperty(w.navigator,'geolocation',{value:{getCurrentPosition:ok=>ok({coords:{latitude:25.03,longitude:121.56,accuracy:15},timestamp:Date.now()})}});
    Object.defineProperty(w.navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
    w.HTMLMediaElement.prototype.play=async()=>{};
    w.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){}});
    w.HTMLCanvasElement.prototype.toBlob=cb=>cb(new w.Blob(['image'],{type:'image/jpeg'}));
    let resolveFinalize;
    const finalize=new Promise(resolve=>{resolveFinalize=resolve;});
    w.BookingSystem={getSession:()=>({config:{},idToken:'fixture'}),request:async(c,t,token,action,payload)=>{
      calls.push({action,payload});
      if(action.endsWith('.prepare'))return {receiptId:'receipt',objectPath:'path',uploadToken:'token'};
      if(action.endsWith('.finalize'))return finalize;
      return {bookings:[],submissions:[],snapshotLocationRequired:false,snapshotLocations:[]};
    }};
    w.supabase={createClient:()=>({storage:{from:()=>({uploadToSignedUrl:async()=>({})})}})};
    w.eval(read('booking/booking-receipt.js'));
    // FileReader and camera authorization complete asynchronously. Await the
    // observable readiness transitions, not a fixed 25ms delay. The existing
    // visibility, exactly-once and disabled assertions still apply unchanged.
    const until=async(predicate,label)=>{
      const deadline=Date.now()+1500;
      while(!predicate()&&Date.now()<deadline)await tick();
      assert.ok(predicate(),label+': '+w.document.getElementById('bookingReceiptMessage')?.textContent);
    };
    w.BookingReceipts.openAccessible();
    const video=w.document.getElementById('bookingReceiptCamera');
    const capture=w.document.getElementById('bookingReceiptCapture');
    Object.defineProperty(video,'videoWidth',{value:100}); Object.defineProperty(video,'videoHeight',{value:100});
    await until(()=>!capture.disabled&&capture.textContent==='拍攝收據','camera ready');
    capture.click();
    await until(()=>video.hidden&&!w.document.getElementById('bookingReceiptPreviewWrap').classList.contains('hidden'),'photo accepted');
    assert.equal(video.hidden,true,'captured receipt hides camera while preserving receipt preview');
    assert.equal(w.document.getElementById('bookingReceiptPreviewWrap').classList.contains('hidden'),false);
    const submit=w.document.getElementById('bookingReceiptSubmit'); submit.click(); submit.dispatchEvent(new w.Event('click'));
    await until(()=>calls.some(c=>c.action.endsWith('.finalize')),'receipt finalize entered');
    const prepares=calls.filter(c=>c.action.endsWith('.prepare'));
    assert.equal(prepares.length,1); assert.equal(prepares[0].payload.accessible,true); assert.equal(prepares[0].payload.bookingId,undefined);
    assert.equal(submit.disabled,true);
    // Synchronize with the committed receipt event, rather than assuming a
    // fixed 25ms timer means async finalization and UI teardown have completed.
    const committed=new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error(
        'Receipt finalization event missing: '+w.document.getElementById('bookingReceiptMessage')?.textContent
      )),1500);
      w.addEventListener('booking:accessible-receipt-submitted',event=>{
        clearTimeout(timeout);resolve(event.detail);
      },{once:true});
    });
    resolveFinalize({receiptId:'receipt',status:'awaiting_review'});
    const result=await committed;
    assert.equal(result.status,'awaiting_review');
    assert.equal(w.document.getElementById('bookingReceiptModal').classList.contains('hidden'),true);
    assert.equal(submit.disabled,true);
  } finally {w.dispatchEvent(new w.Event('pagehide')); w.close();}
});

test('accessible E2E screen snapshot hook is test-session gated and skips the physical camera',async()=>{
  const dom=new JSDOM('<div id="bookingView"></div>',{url:'https://example.test/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window; let cameraCalls=0;
  try {
    Object.defineProperty(w.navigator,'geolocation',{value:{getCurrentPosition:ok=>ok({coords:{latitude:25.03,longitude:121.56,accuracy:15},timestamp:Date.now()})}});
    Object.defineProperty(w.navigator,'mediaDevices',{value:{getUserMedia:async()=>{cameraCalls+=1;throw new Error('camera must not run');}}});
    w.BookingSystem={getSession:()=>({config:{},idToken:'fixture'}),request:async()=>({bookings:[],submissions:[],snapshotLocationRequired:false,snapshotLocations:[]})};
    w.supabase={createClient:()=>({storage:{from:()=>({uploadToSignedUrl:async()=>({})})}})};
    w.eval(read('booking/booking-receipt.js'));

    await assert.rejects(
      ()=>w.BookingReceipts.openAccessibleE2ESnapshot(new w.Blob(['snapshot'],{type:'image/webp'})),
      error=>error?.code==='TEST_SESSION_REQUIRED'
    );

    w.TestModeClient={getSessionToken:()=> 'qa-test-session'};
    const meta=await w.BookingReceipts.openAccessibleE2ESnapshot(new w.Blob(['snapshot'],{type:'image/webp'}));
    assert.equal(meta.mimeType,'image/webp');
    assert.ok(meta.sizeBytes>0);
    await tick();
    assert.equal(cameraCalls,0,'E2E screenshot injection must not request a physical camera');
    assert.equal(w.document.getElementById('bookingReceiptModal').classList.contains('hidden'),false);
    assert.equal(w.document.getElementById('bookingReceiptSubmit').disabled,false);
    assert.match(w.document.getElementById('bookingReceiptPreview').getAttribute('src')||'',/^data:image\/webp/);
    assert.equal(w.document.getElementById('bookingReceiptCamera').hidden,true,'E2E snapshot hides empty video');
  } finally {w.dispatchEvent(new w.Event('pagehide'));w.close();}
});

test('receipt registration is owner scoped, atomic, replay safe, records real points/minutes and retains online time guards',async()=>{
  const db=new PGlite();
  const member='10000000-0000-4000-8000-000000000001';
  const other='10000000-0000-4000-8000-000000000002';
  const service='20000000-0000-4000-8000-000000000001';
  const technician='30000000-0000-4000-8000-000000000001';
  const card='40000000-0000-4000-8000-000000000001';
  const type='50000000-0000-4000-8000-000000000001';
  try {
    await db.exec('create role anon;create role authenticated;create role service_role;');
    await db.exec(read('tests/integration/booking_accessible_schema.sql'));
    await db.exec(read('supabase/migrations/20260919114412_primary_technician_only_completion_rewards.sql'));
    const confirmation=read('supabase/migrations/20261001125500_booking_receipt_admin_confirmation.sql');
    await db.exec(confirmation.slice(confirmation.indexOf('create or replace function public.admin_confirm_booking_receipt_request'),confirmation.indexOf('create or replace function public.fail_booking_receipt_request')));
    await db.exec(read('supabase/migrations/20261003104741_booking_accessible_receipt_registration.sql'));
    await db.exec(`insert into members(id,line_user_id,member_code,membership_status) values('${member}','fixture','A','active'),('${other}','other','B','active');
      insert into admins(line_user_id,role,status) values('admin','admin','active');
      insert into booking_technicians(id,name) values('${technician}','primary');
      insert into booking_settings(primary_technician_id) values('${technician}');
      insert into booking_services(id,title,created_by,duration_minutes,service_type) values('${service}','body','fixture',30,'body'),('00000000-0000-4000-8000-000000000010','store','fixture',5,'store');
      insert into booking_service_types(id,name) values('${type}','body');
      insert into point_cards(id,card_id,title,status,expiry_mode,created_by,updated_by) values('${card}','CARD','card','active','unlimited','fixture','fixture');
      insert into booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) values('${type}','${card}',30);
    `);
    const prepare=async(id,owner=member,size=100)=>(await db.query('select prepare_accessible_receipt_request($1,$2,$3,$4,$5) result',[owner,id,`${owner}/accessible/${id}.jpg`,'image/jpeg',size])).rows[0].result;
    const finalize=async(id,owner=member,size=100)=>(await db.query('select finalize_accessible_receipt_request($1,$2,$3,$4,$5,$6) result',[id,owner,owner===member?'fixture':'other','image/jpeg',size,'a'.repeat(64)])).rows[0].result;
    const items=[{serviceId:service,minutes:60,quantity:1}];
    const register=async(id,actor='admin',chosen=items,date='2020-01-01',existing=null)=>{
      const r=(await db.query('select updated_at from booking_receipts where receipt_id=$1',[id])).rows[0];
      return (await db.query('select register_accessible_receipt_request($1,$2,$3,$4,$5,$6,$7,$8) result',[id,r.updated_at,actor,existing,date,'10:00',JSON.stringify(chosen),'checked'])).rows[0].result;
    };
    const first=await prepare('accessible-first');
    await assert.rejects(finalize(first.receiptId,other),/RECEIPT_NOT_OWNED/);
    await finalize(first.receiptId);
    const second=await prepare('accessible-second');
    await assert.rejects(finalize(second.receiptId,member,101),/RECEIPT_SIZE_MISMATCH/);
    assert.equal((await db.query("select count(*)::int n from booking_receipts where status='awaiting_review'")).rows[0].n,1);
    await finalize(second.receiptId); await assert.rejects(finalize(first.receiptId),/RECEIPT_NOT_PENDING/);
    await assert.rejects(register(second.receiptId,'not-admin'),/ADMIN_REQUIRED/);
    await assert.rejects(register(second.receiptId,'admin',[{serviceId:service,minutes:0,quantity:1}]),/INVALID_BOOKING_ITEMS/);
    await assert.rejects(register(second.receiptId,'admin',items,'2099-01-01'),/BOOKING_NOT_FINISHED_YET/);
    assert.equal((await db.query('select count(*)::int n from bookings')).rows[0].n,0);
    const result=await register(second.receiptId);
    assert.equal(result.settlement.serviceMinutes,60); assert.equal(result.settlement.rewards[0].points,2);
    assert.equal((await register(second.receiptId)).alreadyApplied,true);
    assert.equal((await db.query('select count(*)::int n from bookings')).rows[0].n,1);
    assert.equal((await db.query('select sum(minutes)::int n from service_time_entries')).rows[0].n,60);
    assert.equal((await db.query('select sum(amount)::int n from point_entries')).rows[0].n,2);
    const third=await prepare('accessible-third'); await finalize(third.receiptId);
    await assert.rejects(register(third.receiptId,'admin',items,'2020-01-01',result.bookingId),/BOOKING_ALREADY_COMPLETED_WITH_RECEIPT/);
    // Regular reservations still obey advance/live-clock rules.
    await assert.rejects(db.exec(`insert into bookings(request_id,service_id,member_id,booking_date,start_time,end_time) values('online-request','${service}','${member}','2020-01-01','10:00','10:30')`),/BOOKING_TOO_EARLY|BOOKING_TIME_PASSED/);
    for(const role of ['anon','authenticated']) {
      await db.exec(`set role ${role};`);
      await assert.rejects(prepare('accessible-denied'),/permission denied/);
      await assert.rejects(db.query('select register_accessible_receipt_request($1,null,$2,null,null,null,$3,$4)',[third.receiptId,'admin','[]','']),/permission denied/);
      await db.exec('reset role;');
    }
  } finally {await db.close();}
});

test('AC-SNAPSHOT-FIFTH-004: only a linked completed booking offers correction, preserving receipt history',async()=>{
  const dom=new JSDOM('<section id="bookingAdminQueuePanel" data-queue-mode="accessible"></section>',{url:'https://example.test/admin/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;
  try {
    const updatedAt='2026-12-25T03:00:00Z';
    const bookingId='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    w.MemberSystem={getSession:()=>({config:{},idToken:'fixture'}),request:async()=>({})};
    w.eval(read('admin/booking-accessible-admin.js'));await tick();
    const records=[
      {receiptId:'receipt-valid',status:'bound',reviewStatus:'completed',bookingId,bookingStatus:'completed',bookingUpdatedAt:updatedAt,bookingPartySize:1},
      {receiptId:'receipt-missing',status:'bound',reviewStatus:'completed',bookingId:'',bookingStatus:'completed',bookingUpdatedAt:updatedAt,bookingPartySize:1},
      {receiptId:'receipt-stale',status:'bound',reviewStatus:'completed',bookingId,bookingStatus:'cancelled',bookingUpdatedAt:updatedAt,bookingPartySize:1},
      {receiptId:'receipt-pending',status:'awaiting_review',reviewStatus:'pending',bookingId,bookingStatus:'pending',bookingUpdatedAt:updatedAt}
    ];
    w.dispatchEvent(new w.CustomEvent('admin:accessible-receipts-updated',{detail:{records,submissions:[records[3]]}}));
    w.document.querySelector('[data-accessible-filter="all"]').click();
    const buttons=id=>[...w.document.querySelectorAll(`[data-receipt-id="${id}"] button`)].map(button=>button.textContent);
    assert.deepEqual(buttons('receipt-valid'),['查看紀錄','更正已完成訂單']);
    assert.deepEqual(buttons('receipt-missing'),['查看紀錄']);
    assert.deepEqual(buttons('receipt-stale'),['查看紀錄']);
    assert.deepEqual(buttons('receipt-pending'),['開始審核']);
    let captured;
    w.BookingCompletedCorrection={openFromReceipt:async(_target,origin)=>{captured=origin;}};
    w.document.querySelector('[data-receipt-id="receipt-valid"] button:last-child').click();
    assert.equal(captured.current(),true);
    w.document.querySelector('[data-accessible-filter="pending"]').click();
    assert.equal(captured.current(),false,'switching filter invalidates the delayed correction');
    w.document.querySelector('[data-accessible-filter="all"]').click();
    assert.equal(captured.current(),false,'switching back must not reactivate the previous intent');
  }finally{w.dispatchEvent(new w.Event('pagehide'));w.close();}
});

async function reviewDailyTicketRequest(t, limits, currentBenefits = []) {
  const {window:w} = new JSDOM('<section id="bookingAdminQueuePanel"></section>', {
    url:'https://example.test/admin/',runScripts:'outside-only',pretendToBeVisual:true,
  });
  t.after(() => {w.dispatchEvent(new w.Event('pagehide')); w.close();});
  const d = w.document;
  const receipt = {receiptId:'BR-daily',updatedAt:'2026-12-03T00:00:00Z',createdAt:'2026-12-03T00:00:00Z'};
  const registrations = [];
  const requestedBenefits = [{kind:'points',id:'P1'},{kind:'points',id:'P2'},{kind:'event',id:'E1'}];
  w.MemberSystem = {getSession:()=>({config:{},idToken:'admin-fixture'}),request:async(c,t,token,action,payload)=>{
    if(action.endsWith('.url')) return {signedUrl:'https://example.test/receipt.jpg'};
    if(action.endsWith('.options')) return {
      services:[{id:'service',title:'Body',service_type:'body',duration_minutes:30}],
      bookings:[],requirePrimaryTechnician:false,technicians:[],rewardRules:[],
      requestedBenefits,currentBenefits,currentBookingStatus:currentBenefits.length?'confirmed':'',
      benefitCatalog:{...limits,items:[...requestedBenefits,...currentBenefits].map(({kind,id})=>({
        kind,selectionId:id,title:id,selectable:true,pointCost:1,pointBalance:10,cardId:'card',
        requiredServiceIds:['service'],
      }))},
    };
    if(action.endsWith('.register')) { registrations.push(payload); return {bookingId:'fixture',settlement:{}}; }
    return {submissions:[],accessibleRecords:[]};
  }};
  for(const script of ['booking/service-type-color.js','booking/service-category-picker.js','admin/booking-accessible-admin.js']) w.eval(read(script));
  await tick();
  w.dispatchEvent(new w.CustomEvent('admin:accessible-receipts-updated',{detail:{submissions:[receipt]}}));
  d.querySelector('#accessibleAdminQueueList button').click();
  await tick();
  d.querySelector('[data-service-check]').click();
  d.getElementById('accessibleAdminTime').value='10:03';
  return {
    registrations,
    check:id=>d.querySelector('[data-selection-id="'+id+'"]'),
    selected:()=>[...d.querySelectorAll('[data-benefit-check]:checked')].map(input=>input.dataset.selectionId),
    message:()=>d.getElementById('accessibleAdminMessage').textContent,
    hint:()=>d.getElementById('accessibleAdminBenefitHint').textContent,
    submit:async()=>{d.getElementById('accessibleAdminForm').dispatchEvent(new w.Event('submit',{cancelable:true}));await tick();},
  };
}

test('AC447 snapshot review caps preselection by each remaining daily allowance',async t=>{
  const review=await reviewDailyTicketRequest(t,{
    pointTicketMaxPerRedemption:3,pointTicketRemaining:1,eventTicketMaxPerDay:1,eventTicketRemaining:0,
  });
  assert.deepEqual(review.selected(),['P1']);
  assert.match(review.hint(),/未自動勾選/);
  review.check('P1').click();
  review.check('P2').click();
  assert.deepEqual(review.selected(),['P2']);
});

test('AC447 snapshot review rechecks daily allowances on submit without a change event',async t=>{
  const review=await reviewDailyTicketRequest(t,{
    pointTicketMaxPerRedemption:3,pointTicketRemaining:1,eventTicketMaxPerDay:1,eventTicketRemaining:0,
  });
  review.check('P1').checked=false;
  review.check('P2').checked=true;
  review.check('E1').checked=false;
  for (const [id,label] of [['P1',/集點卡票券/],['E1',/活動票券/]]) {
    // A restored form state need not emit a change event.
    review.check(id).checked=true;
    await review.submit();
    assert.equal(review.registrations.length,0);
    assert.match(review.message(),label);
    review.check(id).checked=false;
  }
  await review.submit();
  assert.equal(review.registrations.length,1);
  assert.deepEqual(Array.from(review.registrations[0].benefits,item=>item.id),['P2']);
});

test('AC447 snapshot review preserves true pending booking reservations when the limit falls',async t=>{
  const review=await reviewDailyTicketRequest(t,{
    pointTicketMaxPerRedemption:1,pointTicketRemaining:0,eventTicketMaxPerDay:0,eventTicketRemaining:null,
  },['P3','P4'].map(id=>({kind:'points',id,status:'pending'})));
  assert.deepEqual(review.selected(),['E1','P3','P4']);
  review.check('P1').click();
  assert.deepEqual(review.selected(),['E1','P3','P4']);
  review.check('P4').click();
  review.check('P4').click();
  await review.submit();
  assert.deepEqual(Array.from(review.registrations[0].benefits,item=>item.id),['E1','P3','P4']);
});

test('AC447 snapshot review treats a zero maximum with null remaining as unlimited',async t=>{
  const review=await reviewDailyTicketRequest(t,{
    pointTicketMaxPerRedemption:0,pointTicketRemaining:null,eventTicketMaxPerDay:0,eventTicketRemaining:null,
  });
  assert.deepEqual(review.selected(),['P1','P2','E1']);
  await review.submit();
  assert.equal(review.registrations[0].benefits.length,3);
});

test('AC505-075 snapshot manual review selects an explicit alternate activity-exclusive technician without defaulting to the first',async()=>{
  const dom=new JSDOM('<section id="bookingAdminQueuePanel"></section>',{url:'https://example.test/admin/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;const registrations=[];
  try{
    w.HTMLElement.prototype.scrollIntoView=function(){};
    const receipt={receiptId:'BR-multi',updatedAt:'2026-12-03T00:00:00Z',memberName:'Fixture',memberCode:'M',createdAt:'2026-12-03T00:00:00Z'};
    w.MemberSystem={getSession:()=>({config:{},idToken:'admin-fixture'}),request:async(c,t,token,action,payload)=>{
      if(action.endsWith('.url'))return {signedUrl:'https://example.test/receipt.jpg'};
      if(action.endsWith('.options'))return {
        services:[{id:'service',title:'Body',service_type:'body',duration_minutes:30}],
        bookings:[],primaryTechnicianConfigured:true,primaryTechnicianId:'tech-a',primaryTechnicianIds:['tech-a','tech-b'],
        requirePrimaryTechnician:true,maxPartySize:2,technicians:[
          {technicianId:'tech-a',name:'A'},{technicianId:'tech-b',name:'B'},{technicianId:'tech-c',name:'C'}
        ],
        rewardRules:[],benefitCatalog:{items:[]},currentBenefits:[],currentBookingServiceIds:[],currentBookingStatus:''
      };
      if(action.endsWith('.register')){registrations.push(payload);return {bookingId:'fixture',settlement:{serviceMinutes:0,rewards:[]}};}
      return {submissions:[],accessibleRecords:[]};
    }};
    w.eval(read('booking/service-type-color.js'));w.eval(read('booking/service-category-picker.js'));w.eval(read('admin/booking-accessible-admin.js'));await tick();
    w.dispatchEvent(new w.CustomEvent('admin:accessible-receipts-updated',{detail:{submissions:[receipt]}}));
    w.document.querySelector('#accessibleAdminQueueList button').click();await tick();
    const d=w.document, form=d.getElementById('accessibleAdminForm');
    const cards=()=>[...d.querySelectorAll('[data-snapshot-participant]')];
    const tech=card=>card.querySelector('[data-technician-select]');
    const chooseService=card=>{const node=card.querySelector('[data-service-check]');node.checked=true;node.dispatchEvent(new w.Event('change'));};
    const submit=async()=>{form.dispatchEvent(new w.Event('submit',{cancelable:true}));await tick();};
    assert.equal(tech(cards()[0]).value,'','required multi configuration must not silently choose A');
    assert.match(tech(cards()[0]).querySelector('option[value="tech-b"]').textContent,/活動專屬技師/);
    chooseService(cards()[0]);
    d.getElementById('accessibleAdminDate').value='2020-01-01';
    d.getElementById('accessibleAdminTime').value='10:03';
    await submit();
    assert.equal(registrations.length,0,'no explicitly selected designation must not submit');
    d.querySelector('.participant-add-button').click();
    assert.equal(cards().length,2);
    tech(cards()[0]).value='tech-c';
    tech(cards()[1]).value='tech-b';
    chooseService(cards()[1]);
    await submit();
    assert.equal(registrations.length,1,'manual C first, explicitly designated B second is eligible');
    assert.deepEqual(JSON.parse(JSON.stringify(registrations[0].participants)),[
      {technicianId:'tech-c',memberNote:'',items:[{serviceId:'service',minutes:30,quantity:1}]},
      {technicianId:'tech-b',memberNote:'',items:[{serviceId:'service',minutes:30,quantity:1}]}
    ]);
  }finally{w.dispatchEvent(new w.Event('pagehide'));w.close();}
});
