const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../..');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(getValue, timeoutMs = 1600) {
  const deadline = Date.now() + timeoutMs;
  let value;
  while (Date.now() < deadline) {
    value = getValue();
    if (value) return value;
    await tick(25);
  }
  return getValue();
}
const bookingId = '30000000-0000-4000-8000-000000000001';
const booking = { bookingId, bookingDate: '2026-09-17', startTime: '09:00:00', endTime: '10:00:00', memberDisplayName: '測試會員', memberCode: 'M001', contactSurname: '王', contactSalutation: 'mr', recordedContactSalutation: 'mr', contactPhone: '0912-345-678', items: [{ serviceId: '10000000-0000-4000-8000-000000000001', serviceTitle: '腳底40', quantity: 1, unitDurationMinutes: 40, subtotalAmount: 800 }], totalDurationMinutes: 40, totalAmount: 800, status: 'pending', memberNote:'舊整筆備註', adminNote:'已確認加強服務', updatedAt: '2026-09-17T00:00:00.000Z' };
const group = { partySize: 2, participants: [
  { gender:'female', technicianName: '甲（主要技師）', memberNote:'第一位偏好安靜', items: [{ serviceTitle: '腳底40', quantity: 1 }] },
  { technicianName: '乙', memberNote:'第二位請減輕力道', items: [{ serviceTitle: '肩頸', quantity: 2 }] },
] };
const expected = '日期：2026-09-17\n時間：09:00\n預約人：王先生\n電話：0912345678\n預約人數：2 位\n\n第一位預約\n性別：女\n預約項目：腳底40\n預約技師：甲\n個別備註：第一位偏好安靜\n\n第二位預約\n性別：未填\n預約項目：肩頸 × 2\n預約技師：乙\n個別備註：第二位請減輕力道\n\n管理端說明：已確認加強服務';

for (const entry of ['admin']) {
  test(`${entry}: real copy button uses participant format exactly once`, async () => {
    const dom = new JSDOM(fs.readFileSync(path.join(root, entry, 'index.html'), 'utf8'), { url: `https://example.test/MemberWebsocket-dev/${entry}/`, runScripts: 'outside-only' });
    const w = dom.window;
    const observers = [];
    const NativeObserver = w.MutationObserver;
    w.MutationObserver = class extends NativeObserver {
      constructor(callback) { super(callback); observers.push(this); }
    };
    const copied = [];
    const actions = [];
    let mode = 'group';
    const system = { loadConfig: async () => ({ supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' }), request: async () => ({ bookings: [structuredClone(booking)], services: [] }) };
    w.MemberSystem = system;
    w.BookingSystem = system;
    w.isSecureContext = true;
    w.navigator.clipboard = { writeText: async text => copied.push(text) };
    w.fetch = async (url, init) => {
      const { action, clientType, idToken, bookingIds } = JSON.parse(init.body);
      actions.push(action);
      assert.equal(clientType, 'admin');
      assert.equal(idToken, 'fixture-token');
      let data;
      if (action === 'admin.booking.bootstrap') data = { bookings: [booking], settings: {} };
      else if (action === 'admin.booking.manage.bootstrap') data = { settings: {}, services: [], serviceTypes: [] };
      else if (action === 'admin.booking.resources.bootstrap') data = {
        settings: { maxPartySize: 2, primaryTechnicianId: '20000000-0000-4000-8000-000000000001' },
        technicians: [
          { technicianId: '20000000-0000-4000-8000-000000000001', name: '甲', isActive: true, sortOrder: 0 },
          { technicianId: '20000000-0000-4000-8000-000000000002', name: '乙', isActive: true, sortOrder: 1 },
        ],
      };
      else if (action === 'admin.booking.contacts') data = { contacts: [booking] };
      else if (action === 'admin.booking.summary') data = { pendingCount: 1, unreadCount: 1, latestNotificationId: 1 };
      else if (action === 'admin.booking.notifications.read') data = { unreadCount: 0, latestNotificationId: 1 };
      else {
        assert.equal(action, 'admin.booking.group.details');
        assert.deepEqual(bookingIds, [bookingId]);
        if (mode === 'failure') return new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_INVALID' } }), { status: 401 });
        data = { bookingGroups: { [bookingId]: mode === 'single' ? { partySize: 1, participants: [] } : group } };
      }
      return new Response(JSON.stringify({ ok: true, data }));
    };
    const load = file => w.eval(fs.readFileSync(path.join(root, file), 'utf8'));
    try {
      // Verify real entrypoint URLs resolve to committed files, not a missing path.
      const formatScript = [...w.document.querySelectorAll('script[src]')].find(s => s.src.includes('booking-copy-format.js'));
      assert.ok(formatScript);
      for (const node of w.document.querySelectorAll('[src], link[href]')) {
        const src = node.getAttribute('src') || node.getAttribute('href');
        if (!src.includes('booking-admin-group-details.') && !src.includes('booking-copy-format.js')) continue;
        assert.ok(fs.existsSync(path.resolve(root, entry, src.split('?')[0])), src);
      }
      load('admin/admin-session.js');
      w.MemberAdminSession.establish(
        { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
        'fixture-token'
      );
      let queue;
      load('admin/booking-panel-core.js');
      if (!w.document.getElementById('bookingTab')) {
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await tick(20);
      }
      const bookingTab = w.document.getElementById('bookingTab');
      assert.ok(bookingTab);
      bookingTab.click();
      queue = w.document.getElementById('bookingAdminQueue');
      load('booking-copy-text.js');
      load('booking-copy-format.js');
      load('booking-copy-format.js'); // Cached dynamic loader must not install twice.
      const button = await waitFor(() => queue.querySelector('.booking-copy-button'));
      assert.ok(button, [
        'booking copy control should render after the authoritative booking bootstrap',
        'actions=' + actions.join(','),
        'sync=' + (w.document.getElementById('bookingAdminSyncStatus')?.textContent || ''),
        'message=' + (w.document.getElementById('bookingAdminServiceMessage')?.textContent || ''),
        'queue=' + String(queue.innerHTML || '').slice(0, 500),
      ].join(' | '));
      const compact=queue.querySelector('summary.booking-general-compact-summary');
      assert.match(compact.textContent,/預約項目：腳底40、肩頸 × 2/);
      button.click();
      button.click();
      await tick(20);
      assert.deepEqual(copied, [expected]);
      assert.equal(button.textContent, '已複製');
      await tick(1550);
      mode = 'failure';
      button.click();
      await tick(20);
      assert.deepEqual(copied, [expected, expected], 'Main admin should copy from canonical rendered data without a second details request');
      assert.equal(button.textContent, '已複製');
      await tick(1550);
      mode = 'single';
      button.click();
      await tick(20);
      assert.equal(copied[2], expected, 'Main admin copy stays pinned to the single-renderer data model');
    } finally { observers.forEach(observer => observer.disconnect()); w.close(); }
  });
}


test('legacy booking admin entry redirects to current admin booking workspace', () => {
  const html = fs.readFileSync(path.join(root, 'booking/admin/index.html'), 'utf8');
  assert.match(html, /http-equiv="refresh" content="0; url=\.\.\/\.\.\/admin\/#booking"/);
  assert.match(html, /href="\.\.\/\.\.\/admin\/#booking"/);
  assert.equal(fs.existsSync(path.join(root, 'booking/admin/app.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'booking/admin/contact-details.js')), false);
});

for (const fromFrontdesk of [true, false]) {
  test('AC-FR-010 DOM: ' + (fromFrontdesk ? 'audited counter booking has no phantom contact' : 'ordinary phone booking keeps contact') , async () => {
    const id='30000000-0000-4000-8000-000000000010';
    const sourceBooking={...booking,bookingId:id,status:'confirmed',requestId:'PHONE-30000000-0000-4000-8000-000000000010',
      memberId:null,memberDisplayName:'',memberCode:'',bookingSource:'phone',
      frontdeskReplacement:fromFrontdesk,
      contactSurname:fromFrontdesk?'櫃檯人員':'李',contactSalutation:fromFrontdesk?null:'ms',
      contactPhone:fromFrontdesk?null:'0912345678',adminNote:''};
    const dom=new JSDOM(fs.readFileSync(path.join(root,'admin/index.html'),'utf8'),{
      url:'https://example.test/admin/?bookingId='+id,runScripts:'outside-only'
    }),w=dom.window;
    const system={loadConfig:async()=>({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'})};
    w.MemberSystem=system;w.BookingSystem=system;
    w.fetch=async(_url,init)=>{
      const {action,bookingIds}=JSON.parse(init.body);
      let data;
      if(action==='admin.booking.bootstrap')data={bookings:[sourceBooking],settings:{}};
      else if(action==='admin.booking.manage.bootstrap')data={settings:{},services:[],serviceTypes:[]};
      else if(action==='admin.booking.resources.bootstrap')data={settings:{maxPartySize:1},technicians:[]};
      else if(action==='admin.booking.summary')data={pendingCount:0,unreadCount:0,latestNotificationId:0};
      else if(action==='admin.booking.notifications.read')data={unreadCount:0,latestNotificationId:0};
      else if(action==='admin.booking.group.details'){assert.deepEqual(bookingIds,[id]);data={bookingGroups:{[id]:{partySize:1,participants:group.participants.slice(0,1)}}};}
      else if(action==='admin.booking.contacts')data={contacts:[]};
      else throw Error('unexpected test route '+action);
      return new Response(JSON.stringify({ok:true,data}));
    };
    const load=file=>w.eval(fs.readFileSync(path.join(root,file),'utf8'));
    const observers=[],NativeObserver=w.MutationObserver;
    w.MutationObserver=class extends NativeObserver{constructor(cb){super(cb);observers.push(this);}};
    try {
      load('admin/admin-session.js');
      w.MemberAdminSession.establish({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'},'fixture-token');
      load('admin/booking-panel-core.js');
      if(!w.document.getElementById('bookingTab')){
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));await tick(20);
      }
      w.document.getElementById('bookingTab').click();
      const card=await waitFor(()=>w.document.querySelector('.booking-admin-booking[data-booking-id="'+id+'"]'));
      assert.ok(card,'booking card must be visible in bookingId deep link');
      const source=card.querySelector('.booking-member-meta');
      assert.ok(source);
      const disclosure=card.querySelector(':scope > summary');
      assert.ok(disclosure);
      assert.equal(card.open,true,'bookingId deep link opens the target');
      const compactCopy=disclosure.querySelector(':scope > .booking-compact-copy-button');
      assert.equal(compactCopy?.textContent,'複製預約內容');
      assert.equal(compactCopy?.type,'button');
      assert.ok(card.querySelector('.booking-received-summary .booking-copy-button'),'expanded copy remains');
      const summaryFields=[...disclosure.children].filter(field=>field.matches('span,strong')).map(field=>field.textContent);
      if(fromFrontdesk){
        assert.match(source.textContent,/預約來源櫃檯人員預約/);
        assert.equal(card.dataset.bookingFrontdeskReplacement,'true');
        assert.equal(card.querySelector('.booking-received-name'),null);
        assert.equal(card.querySelector('.booking-received-phone'),null);
        assert.doesNotMatch(card.textContent,/管理端登記 · 非會員|未取得預約人資料|電話：—/);
        assert.deepEqual(summaryFields,['日期：2026-09-17','預約時間：09:00','預約人：櫃檯人員預約','預約項目：腳底40']);
      } else {
        assert.match(source.textContent,/管理端登記 · 非會員/);
        assert.equal(card.dataset.bookingFrontdeskReplacement,'false');
        assert.match(card.querySelector('.booking-received-name').textContent,/李小姐/);
        assert.match(card.querySelector('.booking-received-phone').textContent,/0912345678/);
        assert.deepEqual(summaryFields,['日期：2026-09-17','預約時間：09:00','預約人：李小姐','電話：0912345678','預約項目：腳底40']);
      }
    } finally {observers.forEach(observer=>observer.disconnect());w.close();}
  });
}

test('technician editor retains draft choices when the catalog updates before an older resource response', async () => {
  const dom = new JSDOM('<div id="bookingAdminTechnicianMount"></div>', { url: 'https://example.test/admin/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  try {
    w.MemberAdminSession = { wait: async () => ({
      config: { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
      idToken: 'fixture-token',
    }) };
    const old = { serviceId: 'service-1', title: '既有項目', serviceType: '足底', isActive: true };
    const newService = { serviceId: 'service-2', title: '新項目', serviceType: '足底', isActive: true };
    let allow = true;
    let returnResources;
    let reads = 0;
    w.BusinessWorkspace = { allows: () => allow };
    w.fetch = async () => {
      reads += 1;
      await new Promise(resolve => { returnResources = resolve; });
      return new Response(JSON.stringify({ ok: true, data: { settings: {}, technicians: [], services: [old] } }));
    };
    w.eval(fs.readFileSync(path.join(root, 'admin/booking-resources.js'), 'utf8'));
    assert.ok(await waitFor(() => returnResources));
    const d = w.document;
    const broadcast = services => w.dispatchEvent(new w.CustomEvent('member-admin:booking-services-updated', { detail: { services } }));
    const choice = id => d.querySelector('#bookingAdminTechnicianServices input[value="' + id + '"]');
    broadcast([old]);
    d.getElementById('bookingAdminNewTechnicianButton').click();
    assert.ok(await waitFor(() => d.activeElement.id === 'bookingAdminTechnicianModalClose'));
    const name = d.getElementById('bookingAdminTechnicianName');
    name.focus();
    assert.equal(d.activeElement, name);
    name.value = '編輯中的技師';
    choice(old.serviceId).checked = true;
    choice(old.serviceId).focus();
    broadcast([old, newService, { serviceId: 'inactive', title: '已停用', isActive: false },
      { serviceId: '00000000-0000-4000-8000-000000000010', title: '系統項目', isActive: true }]);
    assert.ok(choice(old.serviceId).checked);
    assert.equal(d.activeElement, choice(old.serviceId));
    assert.equal(d.getElementById('bookingAdminTechnicianName').value, '編輯中的技師');
    assert.equal(choice(newService.serviceId).checked, false);
    assert.equal(choice('inactive'), null);
    assert.equal(choice('00000000-0000-4000-8000-000000000010'), null);
    returnResources();
    assert.ok(await waitFor(() => !d.getElementById('bookingAdminResourceRefreshButton').disabled));
    assert.ok(choice(newService.serviceId), 'stale resource read must not remove the newly published choice');
    assert.equal(reads, 1, 'catalog updates do not trigger a duplicate resource request');
    allow = false;
    w.dispatchEvent(new w.Event('member-admin:features-updated'));
    broadcast([old, newService]);
    assert.equal(choice(newService.serviceId), null);
    assert.equal(choice(old.serviceId), null, 'revoked editors must not retain stale private options even while hidden');
    assert.equal(d.getElementById('bookingAdminTechnicianName').value, '');
    assert.ok(d.getElementById('bookingAdminTechnicianModal').classList.contains('hidden'));
  } finally { w.close(); }
});

test('reservation shared settings show the copy URL option only for an enabled frontdesk and round-trip it',async()=>{
  const dom=new JSDOM(fs.readFileSync(path.join(root,'admin/index.html'),'utf8'),{url:'https://example.test/admin/',runScripts:'outside-only'}),w=dom.window;
  const config={supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'};
  const system={loadConfig:async()=>config};w.MemberSystem=system;w.BookingSystem=system;
  const observers=[],NativeObserver=w.MutationObserver;w.MutationObserver=class extends NativeObserver{constructor(cb){super(cb);observers.push(this)}};
  const requests=[];
  let settings={workStartTime:'09:00',workEndTime:'18:00',slotIntervalMinutes:30,minAdvanceDays:0,maxAdvanceDays:30,pendingBookingLimit:0,storeServiceMinutes:10,frontdeskCopySettingAvailable:true,appendFrontdeskCopyLink:true,updatedAt:'2026-12-23T00:00:00Z'};
  w.fetch=async(_url,init)=>{
    const body=JSON.parse(init.body),{action}=body;
    let data;
    if(action==='admin.booking.bootstrap')data={bookings:[],settings:{}};
    else if(action==='admin.booking.manage.bootstrap')data={settings,services:[],serviceTypes:[]};
    else if(action==='admin.booking.resources.bootstrap')data={settings:{maxPartySize:1},technicians:[]};
    else if(action==='admin.booking.summary')data={pendingCount:0,unreadCount:0,latestNotificationId:0};
    else if(action==='admin.booking.notifications.read')data={unreadCount:0,latestNotificationId:0};
    else if(action==='admin.booking.settings.save'){
      requests.push(body);settings={...settings,...(Object.hasOwn(body,'appendFrontdeskCopyLink')?{appendFrontdeskCopyLink:body.appendFrontdeskCopyLink}:{}),updatedAt:'2026-12-23T01:00:00Z'};
      data={settings};
    }else throw Error('unexpected test route '+action);
    return new Response(JSON.stringify({ok:true,data}));
  };
  const load=file=>w.eval(fs.readFileSync(path.join(root,file),'utf8'));
  try {
    load('admin/admin-session.js');w.MemberAdminSession.establish(config,'fixture-token');
    load('admin/booking-panel-core.js');
    if(!w.document.getElementById('bookingTab')){w.document.dispatchEvent(new w.Event('DOMContentLoaded'));await tick(20)}
    w.document.getElementById('bookingTab').click();
    w.document.getElementById('bookingAdminSettingsSubtab').click();
    const input=await waitFor(()=>{const i=w.document.getElementById('bookingAdminAppendFrontdeskCopyLink');return i&&!i.disabled&&i.checked?i:null});
    assert.ok(input,'enabled merchant should see checked default');
    input.checked=false;input.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(w.document.getElementById('bookingAdminDiscardSettingsButton').disabled,false);
    w.document.getElementById('bookingAdminSettingsForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    assert.ok(await waitFor(()=>requests.length===1));
    assert.equal(requests[0].appendFrontdeskCopyLink,false);
    assert.ok(await waitFor(()=>w.document.getElementById('bookingAdminSettingsMessage').textContent.includes('已儲存')));
    assert.equal(input.checked,false);
    settings={...settings,frontdeskCopySettingAvailable:false};
    w.dispatchEvent(new w.Event('member-admin:frontdesk-rejection-settings-updated'));
    assert.ok(await waitFor(()=>input.disabled&&input.closest('section').hidden));
    w.document.getElementById('bookingAdminSettingsForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    assert.ok(await waitFor(()=>requests.length===2));
    assert.equal(Object.hasOwn(requests[1],'appendFrontdeskCopyLink'),false);
  }finally{observers.forEach(x=>x.disconnect());w.close()}
});

test('management summary: LINE confirmation uses only the confirmed record flag and keeps copy/forwarding disclosures untouched',()=>{
 const source=fs.readFileSync(path.join(root,'admin/booking-panel-core.js'),'utf8');
 const dom=new JSDOM('<!doctype html><div id="bookingAdminQueue"></div>',{runScripts:'outside-only'});
 const w=dom.window;
 try {
  w.isFrontdeskReplacement=()=>false;
  w.bookingContactName=()=> '合成會員';
  w.participantItemsLabel=()=> '合成服務';
  w.bookingVisibleItems=()=>[];
  w.STORE_SERVICE_ID='store';
  w.createBookingCopyButton=()=>w.document.createElement('button');
  w.eval(source.slice(source.indexOf('  function renderBookingQueueSummary('),source.indexOf('  function linkedCancellationCopy('))+
   '\nwindow.renderQueueSummaryForFixture=renderBookingQueueSummary;');
  for(const native of [false,true]){
   w.NativeAdminWorkbench=native?{}:undefined;
   for(const [status,flag,expected] of [['confirmed',true,false],['confirmed',false,false],['confirmed',undefined,false],
    ['confirmed','true',false],['pending',true,false],['cancelled',true,false],['no_show',true,false],['completed',true,false]]){
    const row={...booking,status,lineReplyConfirmed:flag,memberDisplayName:'合成會員',adminNote:'LINE 聊天室回覆確認'};
    const summary=w.renderQueueSummaryForFixture(row,{allowCopy:!native,historyPreview:native,group:null});
    const badge=summary.querySelector('.booking-line-reply-confirmed');
    assert.equal(Boolean(badge),expected,JSON.stringify({native,status,flag}));
    if(expected){assert.equal(badge.textContent,'LINE 聊天室回覆確認');assert.equal(summary.lastElementChild,badge);}
    if(!native)assert.ok(summary.querySelector('.booking-compact-copy-button'));
    assert.equal(summary.querySelector('.booking-relay-sent-rooms'),null);
   }
  }
 } finally {w.close();}
});

test('management summary sync: same-scope revision coalesces a held read, discards stale flags, and defers hidden views',async()=>{
 const source=fs.readFileSync(path.join(root,'admin/booking-panel-core.js'),'utf8');
 const dom=new JSDOM('<div id="bookingAdminQueue"></div>',{runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window;
 let visibility='visible';
 Object.defineProperty(w.document,'visibilityState',{get:()=>visibility});
 const deferred=[];
 const session={config:{business:'fixture-shop'}};
 const state={filter:'confirmed',rootStatusRead:null,rootStatusResult:null,rootStatusSyncSignal:null,rootStatusSyncQueued:false};
 Object.assign(w,{state,els:{bookingAdminQueueMessage:{}},BusinessContext:{generation:1},
  NativeAdminWorkbench:{getSession:()=>session,request:async()=>new Promise(resolve=>deferred.push(resolve))},
  rootStatusVisible:()=>state.filter==='confirmed'||state.filter==='all',
  STATUS_LABELS:{confirmed:'已確認',no_show:'爽約',cancelled:'取消'},
  renderBookingPendingBadge(){},renderBookings(){},showMessage(){},clearMessage(){},rootQueueDenied:()=>false,
  clientError:()=>new Error('invalid response')});
 try {
  w.eval(source.slice(source.indexOf('  function rootStatusSyncVisible('),source.indexOf('  function clearRootEditDay('))+
   '\nwindow.signal=onRootStatusSync;window.resume=refreshRootStatusFromSync;');
  const signal=(revision,business='fixture-shop',generation=1)=>w.signal({detail:{revision,business,generation}});
  signal('a','another-shop');signal('a','fixture-shop',2);assert.equal(deferred.length,0);
  signal('a');assert.equal(deferred.length,1);
  signal('b');signal('c');signal('c');assert.equal(deferred.length,1);
  deferred[0]({bookings:[{bookingId:'stale',status:'confirmed',lineReplyConfirmed:true}]});
  await tick(0);assert.equal(state.rootStatusResult,null);assert.equal(deferred.length,2);
  deferred[1]({bookings:[{bookingId:'current',status:'confirmed'}]});
  await tick(0);assert.equal(state.rootStatusResult.bookings[0].bookingId,'current');
  signal('c');assert.equal(deferred.length,2);
  visibility='hidden';signal('d');assert.equal(deferred.length,2);assert.equal(state.rootStatusSyncQueued,true);
  visibility='visible';w.resume();assert.equal(deferred.length,3);
  state.filter='pending';deferred[2]({bookings:[{bookingId:'late',status:'confirmed',lineReplyConfirmed:true}]});
  await tick(0);assert.equal(state.rootStatusResult,null);
  signal('e');assert.equal(deferred.length,3);
 } finally {w.close();}
});

test('AC952-012 expanded booking tail only displays source-bound member notice history, not normal notices',()=>{
 const source=fs.readFileSync(path.join(root,'admin/booking-line-reply-notice.js'),'utf8');
 const dom=new JSDOM('<details><summary>預約</summary><p>原始明細</p></details>',{runScripts:'outside-only'});
 const w=dom.window,card=w.document.querySelector('details');
 try{
  w.eval(source);
  assert.equal(w.BookingLineReplyNotice.append(card,{lineReplyConfirmed:true,notifications:[{status:'accepted',time:'2026-12-25T09:00:00Z'}]}),false);
  assert.equal(card.lastElementChild.textContent,'原始明細');
  assert.equal(w.BookingLineReplyNotice.append(card,{lineReplyMemberNotices:[{status:'accepted',time:'2026-12-25T09:00:00Z'},
    {status:'sending',time:'2026-12-25T09:01:00Z'},{status:'pending',time:'bad timestamp'},{status:'<img>',time:'2026-12-25T09:00:00Z'}]}),true);
  assert.equal(card.querySelector('summary').textContent,'預約');
  assert.match(card.lastElementChild.textContent,/LINE 回覆確認通知/);
  assert.match(card.lastElementChild.textContent,/2026\/12\/25 17:00/);
  assert.match(card.lastElementChild.textContent,/已送出/);
  assert.match(card.lastElementChild.textContent,/待確認送出結果/);
  assert.doesNotMatch(card.lastElementChild.textContent,/已收到|bad timestamp|<img>/);
  assert.equal(card.querySelector('.booking-line-reply-member-notice img'),null);
 }finally{w.close();}
});

// Keep the relay UI checks in the established booking DOM test lane.
{
  const source=fs.readFileSync(path.resolve(__dirname,'../../platform/mobilerun-settings.js'),'utf8');
  const project={id:'shop-a',name:'甲',status:'active',expired:false,version:1,features:{booking:true}};
  const initial={tenantId:project.id,revision:null,enabled:false,intervalMinutes:60,ready:false};
  const version='90000000-0000-4000-8000-000000000009';
  const advance=()=>new Promise(resolve=>setImmediate(resolve));
  async function editor(t,changes={}){
    const {window:w}=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'});
    t.after(()=>w.close());
    const panel=w.document.querySelector('dialog');
    panel.showModal=()=>{panel.open=true;};
    panel.close=()=>{panel.open=false;};
    const route={configured:true,mode:'dedicated',names:['甲櫃檯'],revision:'v1',epoch:'e1',testDispatchAvailable:true,
      activation:{state:'active',enabled:true},recognition:initial,...changes};
    const calls=[], responses=new Map();
    const request=async(action,body)=>{
      const name=action.replace('platform.root.mobilerun.','');
      calls.push([name,structuredClone(body)]);
      if(responses.has(name))return responses.get(name)(body);
      if(name==='settings.read')return structuredClone(route);
      if(name==='recognition.save')return {...body,revision:version,ready:false};
      if(name==='settings.saveEnabled'){
        Object.assign(route,{names:body.names,revision:'v2'});
        return structuredClone(route);
      }
      throw Error('Unexpected request');
    };
    w.eval(source);
    w.RootMobilerunSettings.open(panel,request,project);
    await advance();
    const find=s=>panel.querySelector(s);
    return {w,route,panel,calls,responses,find,
      save:()=>find('footer [type=submit]').click(),reload:()=>find('footer .secondary').click(),
      status:()=>find('footer [role=status]').textContent,
      enabled:find('.mobilerun-recognition input[type=checkbox]'),interval:find('.mobilerun-recognition input[type=number]')};
  }
  test('AC952-NEW-01 root recognition uses the existing footer, validates integers and never rewrites forwarding for a recognition change',async t=>{
    const {panel,enabled,interval,save,calls,status}=await editor(t);
    assert.ok(enabled && interval);
    assert.match(panel.textContent,/尚未啟用自動確認/);
    assert.match(panel.textContent,/本店辨識已關閉/);
    assert.equal(enabled.checked,false);
    assert.equal(interval.value,'60');
    save();await advance();
    assert.equal(calls.length,1);
    for(const value of ['0','-1','1.5','1441','1e2','']){
      interval.value=value;save();await advance();
      assert.equal(calls.length,1);
    }
    interval.value='120';enabled.checked=true;
    save();save();await advance();
    assert.deepEqual(calls.slice(1),[['recognition.save',{tenantId:'shop-a',revision:null,enabled:true,intervalMinutes:120}]]);
    assert.match(status(),/已儲存/);
    assert.match(panel.textContent,/已儲存啟用偏好。平台辨識時段尚未開放/);
    assert.match(panel.textContent,/尚未啟用自動確認/);
    save();await advance();
    assert.equal(calls.length,2);
  });
  test('AC952-NEW-04 a platform window is not evidence that a shop can run recognition',async t=>{
    const {find,route,reload}=await editor(t,{recognition:{...initial,enabled:true,revision:version,ready:true}});
    const hint=()=>find('#rootMerchantRecognitionHint').textContent;
    assert.match(hint(),/已儲存啟用偏好。平台辨識時段已開放，仍須逐次核對本店的執行條件/);
    assert.match(hint(),/裝置.*原送件來源.*有效期.*未設定執行位置.*服務不可用.*不會因辨識定時開機或通知會員/);
    route.activation={state:'authorization_required',enabled:true};
    route.testDispatchAvailable=false;
    reload();await advance();
    assert.match(hint(),/聊天室授權不足.*尚未啟用自動確認/);
    route.activation={state:'inactive',enabled:false};
    route.mode='off';
    reload();await advance();
    assert.match(hint(),/未開通專用聊天室轉傳.*尚未啟用自動確認/);
    route.recognition.enabled=false;
    reload();await advance();
    assert.match(hint(),/本店辨識已關閉/);
  });
  test('AC952-NEW-05 a route-only save refreshes the shop preference, readiness and revision without a second request',async t=>{
    const {enabled,interval,route,save,find,calls,panel}=await editor(t,{recognition:{...initial,enabled:true,revision:version,ready:true}});
    const next={...initial,enabled:true,revision:'90000000-0000-4000-8000-000000000010',intervalMinutes:90};
    route.recognition=next;
    find('.mobilerun-room input').value='乙櫃檯';
    save();await advance();
    assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled']);
    assert.match(find('#rootMerchantRecognitionHint').textContent,/平台辨識時段尚未開放/);
    assert.equal(enabled.checked,true);
    assert.equal(interval.value,'90');
    assert.equal(panel.querySelectorAll('.mobilerun-evidence').length,1);
    interval.value='120';
    save();await advance();
    assert.deepEqual(calls.slice(2),[['recognition.save',{tenantId:project.id,revision:next.revision,enabled:true,intervalMinutes:120}]]);
  });
  test('AC952-NEW-06 missing or foreign route readback invalidates the previous private view until a reread',async t=>{
    for(const bad of [undefined,null,{...initial,tenantId:'shop-b'},{...initial,ready:'yes'}]){
      const {enabled,interval,route,save,reload,find,calls}=await editor(t,{recognition:{...initial,enabled:true,revision:version,ready:true}});
      route.recognition=bad;
      find('.mobilerun-room input').value='乙櫃檯';
      save();await advance();
      assert.match(find('#rootMerchantRecognitionHint').textContent,/無法確認辨識設定.*重新讀取/);
      assert.equal(enabled.disabled,true);
      assert.equal(interval.value,'');
      assert.equal(find('.mobilerun-evidence'),null);
      save();await advance();
      assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled']);
      route.recognition=initial;
      reload();await advance();
      assert.equal(enabled.disabled,false);
      assert.equal(enabled.checked,false);
      assert.equal(interval.value,'60');
    }
    const {enabled,find,responses,save,status}=await editor(t,{recognition:{...initial,enabled:true,revision:version,ready:true}});
    responses.set('settings.saveEnabled',()=>{throw Error('lost response');});
    find('.mobilerun-room input').value='乙櫃檯';
    save();await advance();
    assert.match(status(),/重新讀取/);
    assert.match(find('#rootMerchantRecognitionHint').textContent,/無法確認辨識設定.*重新讀取/);
    assert.equal(enabled.disabled,true);
    assert.equal(find('.mobilerun-evidence'),null);
  });
  test('AC952-NEW-02 a mixed save retains the unsuccessful draft and reads back before a retry, without a second route write',async t=>{
    const {enabled,interval,save,reload,calls,status,find,responses,route}=await editor(t);
    assert.ok(enabled && interval);
    enabled.checked=true;interval.value='30';
    find('.mobilerun-room input').value='乙櫃檯';
    route.recognition={...initial,revision:'90000000-0000-4000-8000-000000000010',intervalMinutes:90};
    responses.set('recognition.save',()=>{throw Error('private context');});
    save();await advance();
    assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled','recognition.save']);
    assert.equal(calls[2][1].revision,null);
    assert.equal(enabled.checked,true);
    assert.equal(interval.value,'30');
    assert.match(status(),/轉傳.*已儲存.*辨識.*重新讀取/);
    assert.doesNotMatch(status(),/private context/);
    save();await advance();
    assert.equal(calls.length,3);
    reload();await advance();
    assert.equal(find('.mobilerun-recognition input[type=checkbox]').checked,true);
    assert.equal(find('.mobilerun-recognition input[type=number]').value,'30');
    responses.delete('recognition.save');
    save();await advance();
    assert.deepEqual(calls.slice(3).map(c=>c[0]),['settings.read','recognition.save']);
    assert.equal(calls[4][1].revision,route.recognition.revision);
  });
  test('AC952-NEW-03 disabled, missing or wrong-shop recognition cannot mutate or expose a private record',async t=>{
    for(const recognition of [null,{...initial,tenantId:'shop-b'},{...initial,enabled:true},{...initial,intervalMinutes:0}]){
      const {panel,calls,enabled,find,save}=await editor(t,{recognition});
      assert.ok(!enabled||enabled.disabled);
      assert.equal(panel.querySelector('.mobilerun-evidence'),null);
      find('.mobilerun-room input').value='改名';
      save();await advance();
      assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled']);
    }
  });
}
