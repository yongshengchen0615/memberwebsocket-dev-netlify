const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { setImmediate: nextTurn } = require('node:timers/promises');
const root = path.join(__dirname, '../..');

if (!process.argv.includes('--fixture')) {
  for (const mode of ['success', 'AC961-R4', 'group-error', 'unauthorized', 'membership-required', 'noshow-history', 'noshow-history-past', 'noshow-history-retry', 'noshow-history-link', 'noshow-history-link-older', 'noshow-history-link-rerender', 'noshow-history-link-no-frame', 'noshow-history-link-closed-frame', 'noshow-history-link-denied', 'noshow-history-link-normal']) {
    test(`booking entrypoint remains usable (${mode})`, () => {
      const result = spawnSync(process.execPath, [__filename, '--fixture', mode], { encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined, 'Booking observers must not starve the event loop');
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });
  }
} else {
  fixture(process.argv.at(-1)).catch(error => { console.error(error); process.exitCode = 1; });
}

async function fixture(mode) {
  const errors = [];
  const bookingRenderEvents = [];
  const practiceReady=[];
  const vc = new VirtualConsole();
  vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8'), {
    url: 'https://example.test/MemberWebsocket-dev/booking/' + (mode.startsWith('noshow-history-link') ? '?bookingId=30000000-0000-4000-8000-000000000002' : ''), runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc,
  });
  const w = dom.window;
  w.addEventListener('booking:bookings-rendered', (event) => bookingRenderEvents.push(event.detail));
  w.addEventListener('user-tour:ready',event=>practiceReady.push(event.detail.practiceCapabilities));
  const el = id => w.document.getElementById(id);
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
  let subscriptions = 0;
  let realtimeBenefitsUpdate;
  let bookingNotice = null;
  const calls = [], slotRequests = [];
  let returnEmptyGroupSlots = false;
  let delayNextGroupSlots = false;
  let groupSlotStarted = null;
  let releaseGroupSlot = null;
  const serviceId = '20000000-0000-4000-8000-000000000001';
  const bookingId = '30000000-0000-4000-8000-000000000001';
  const technicianId = '40000000-0000-4000-8000-000000000001';
  const item = { serviceId, serviceTitle: '腳底40', unitDurationMinutes: 40, unitPriceAmount: 800, quantity: 1 };
  const booking = { bookingId, bookingDate: '2099-01-02', startTime: '09:00', endTime: '09:50', status: 'confirmed', totalDurationMinutes: 50, totalAmount: 800, items: [item] };
  const base = { today: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }), settings: { minAdvanceDays: 0, workStartTime: '09:00', workEndTime: '18:00', bookingNotice: '測試商家預約說明\n請準時到場' }, services: [{ serviceId, title: '腳底40', durationMinutes: 40, priceAmount: 800, isActive: true }], bookings: [booking] };
  if (mode.startsWith('noshow-history')) {
    booking.bookingDate = '2026-12-24';
    booking.startAt = '2026-12-24T09:00:00+08:00';
    booking.endAt = '2026-12-24T09:50:00+08:00';
    base.today = booking.bookingDate;
    base.serverNow = '2026-12-24T09:16:00+08:00';
    base.bookingRestriction = { restricted:false, policy:{ enabled:true,graceMinutes:15,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks' } };
  }
  const historicalBooking={...booking,bookingId:'past-noshow',bookingDate:'2026-12-23',startAt:'2026-12-23T09:00:00+08:00',endAt:'2026-12-23T09:50:00+08:00',status:'no_show'};
  const crossingBooking={...historicalBooking,bookingId:'past-crossing',startTime:'01:00',endTime:'02:00',startAt:'2026-12-24T01:00:00+08:00',endAt:'2026-12-24T02:00:00+08:00'};
  const linkMode=mode.startsWith('noshow-history-link');
  const linkedBookingId='30000000-0000-4000-8000-000000000002';
  const olderLink=['noshow-history-link-older','noshow-history-link-rerender','noshow-history-link-no-frame','noshow-history-link-closed-frame'].includes(mode);
  const linkedDate=olderLink?'2025-01-02':historicalBooking.bookingDate;
  const linkedBooking={...historicalBooking,bookingId:linkedBookingId,bookingDate:linkedDate,startAt:linkedDate+'T09:00:00+08:00',endAt:linkedDate+'T09:50:00+08:00'};
  const dayQueries=[],linkedScrolls=[],linkedScrollNodes=[],frameLinkedScrolls=[];
  let replacedLinkedTarget=false,insideLinkedFrame=false,withheldLinkedFrame=null;
  if(linkMode){
    if(olderLink)base.bookingRestriction.policy.enabled=false;
    base.noShowHistory={records:[historicalBooking],more:olderLink,nextCursor:olderLink?{date:'2026-12-23',time:'09:00:00',id:bookingId}:null};
    if(mode==='noshow-history-link-normal'){
      base.bookings=[{...booking,bookingId:linkedBookingId}];
    } else if(mode!=='noshow-history-link-denied') base.bookings=[booking,linkedBooking];
  }
  let rejectNoShowPage, noShowPageCalls=0;
  if(mode==='noshow-history-retry'){base.noShowHistory={records:[historicalBooking],more:true,nextCursor:{date:'2026-12-23',time:'09:00:00',id:bookingId}};}
  if(mode==='noshow-history-past'){
    base.noShowHistory={records:[historicalBooking,crossingBooking],more:false,nextCursor:null};
    base.bookings=[booking,historicalBooking];
  }
  const config = { supabaseUrl: 'https://fixture.supabase.co', supabaseFunctionUrl: 'https://fixture.supabase.co/functions/v1/api', supabasePublishableKey: 'fixture-key', bookingLiffId: 'fixture-liff' };
  const serviceScrolls = [];
  let mobilePicker = false;
  w.matchMedia = query => ({ matches: mobilePicker && query === '(max-width: 768px)' });
  // Exercise replacement before paint and delayed/withheld linked frame.
  if(['noshow-history-link-rerender','noshow-history-link-no-frame','noshow-history-link-closed-frame'].includes(mode)){
    const nativeFrame=w.requestAnimationFrame.bind(w);
    w.requestAnimationFrame=callback=>{
      const linkedHandler=String(callback).includes('historyOnlyNoShow')&&String(callback).includes('scrollIntoView');
      // Control only the linked callback. jsdom may throttle native frames even
      // while the simulated browser is visible, which would make the forced
      // replacement test accidentally depend on host scheduling.
      if(linkedHandler||(mode!=='noshow-history-link-rerender'&&String(callback).includes('booking-detail-target')&&String(callback).includes('scrollIntoView'))){
        if(linkedHandler)withheldLinkedFrame=callback;return 0;
      }
      return nativeFrame(callback);
    };
  }
  w.HTMLElement.prototype.scrollIntoView = function (options) {
    if(this.matches('.booking-detail-target')){linkedScrolls.push(this.dataset.bookingId);linkedScrollNodes.push(this);if(insideLinkedFrame)frameLinkedScrolls.push(this.dataset.bookingId);}
    if (this.matches('.service-picker-fieldset > legend')) serviceScrolls.push({ target: this, options });
  };
  w.liff = { init: async () => {}, isLoggedIn: () => true, isInClient: () => true, getIDToken: () => 'fixture-token' };
  w.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.action || 'calendar');
    let data = {};
    if (body.action === 'member.list') data = { cancellationMode: 'approval', requests: [] };
    if (body.action === 'user.booking.calendar' && ['success','AC961-R4'].includes(mode)) data = {
      month: body.month, today: base.today, settings: base.settings, holidays: [], recordDates: [], occupiedDates: [],
    };
    if (body.action === 'user.member.bootstrap') data = { profile: { displayName: '測試', membershipRequired: mode === 'membership-required' } };
    if (body.action === 'user.booking.group.bootstrap') {
      if((mode==='noshow-history-past'||linkMode)&&body.view==='day-history')return new Response(JSON.stringify({ok:true,data:{historyDate:body.bookingDate,bookingGroups:{}}}));
      if (mode === 'group-error') return new Response(JSON.stringify({ ok: false, error: { code: 'API_ERROR', message: '多人預約讀取失敗' } }), { status: 503 });
      data = { settings: { maxPartySize: 3, primaryTechnicianId: technicianId }, technicians: [{ technicianId, name: '測試技師', isActive: true }], bookingGroups: { [bookingId]: { partySize: 1, participants: [{ technicianId, technicianName: '測試技師', items: [item] }] } } };
    }
    if (body.action === 'user.booking.group.slots') {
      slotRequests.push(body);
      const delayed = delayNextGroupSlots;
      if (delayed) {
        delayNextGroupSlots = false;
        const started = groupSlotStarted;
        await new Promise(resolve => {
          releaseGroupSlot = resolve;
          started?.();
        });
      }
      data = { slots: returnEmptyGroupSlots ? [] : [{ startTime: delayed ? '11:00' : '10:00', endTime: delayed ? '11:50' : '10:50', available: true }] };
    }
    return new Response(JSON.stringify({ ok: true, data }));
  };
  // Keep the entrypoint's real transport/guard extension contract. Only the
  // synthetic booking/group data below is replaced for this UI fixture.
  w.eval(fs.readFileSync(path.join(root, 'booking/common.js'), 'utf8'));
  const transportRequest = w.BookingSystem.request.bind(w.BookingSystem);
  Object.assign(w.BookingSystem, {
    loadConfig: async () => config, signIn: async () => 'fixture-token', completeSignIn: async (_config, _type, idToken) => idToken, memberProfile: async () => ({}),
    subscribeRealtime: (_config, _update, _clientType, benefitsUpdate) => {
      subscriptions++;
      realtimeBenefitsUpdate = benefitsUpdate;
      return () => {};
    },
    setBookingNotice: value => { bookingNotice = value; },
    addDays: (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10),
    formatDate: date => date, clientError: (code, message) => Object.assign(new Error(message), { code }),
    request: async (_config, _type, _token, action, payload) => {
      if(mode==='noshow-history-retry'&&action==='user.booking.no-show-history'){
        noShowPageCalls++;
        if(noShowPageCalls===1)return new Promise((_resolve,reject)=>{rejectNoShowPage=reject;});
        return {noShowHistory:{records:[{...historicalBooking,bookingDate:'2026-12-21',startAt:'2026-12-21T09:00:00+08:00',endAt:'2026-12-21T09:50:00+08:00'}],more:false,nextCursor:null}};
      }
      if (mode === 'unauthorized') throw Object.assign(new Error('登入已失效'), { code: 'AUTH_INVALID' });
      if(linkMode&&action==='user.booking.no-show-history')throw new Error('Link should not crawl history pages');
      if(linkMode&&action==='user.booking.bootstrap'&&payload?.view==='day-history'){
        dayQueries.push(payload);
        return {historyDate:payload.bookingDate,cancellationMode:'unavailable',bookings:payload.noShowHistoryOnly&&payload.bookingDate===linkedDate&&mode!=='noshow-history-link-denied'?[linkedBooking]:[]};
      }
      if(mode==='noshow-history-past'&&action==='user.booking.bootstrap'&&payload?.view==='day-history'&&payload.noShowHistoryOnly)return {historyDate:payload.bookingDate,cancellationMode:'unavailable',bookings:[historicalBooking]};
      if (action === 'member.list' || action === 'member.request') return transportRequest(_config, _type, _token, action, payload);
      if (action.startsWith('user.booking.group.')) {
        const response = await w.fetch('', { body: JSON.stringify({ ...payload, action }) });
        const result = await response.json();
        if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
        return result.data;
      }
      return structuredClone(base);
    },
  });
  try {
    // Evaluate the actual entrypoint order, including all runtime extensions.
    for (const script of w.document.querySelectorAll('script[src]')) {
      const src = script.getAttribute('src');
      if (!src.startsWith('.') || src.startsWith('./common.js')) continue;
      w.eval(fs.readFileSync(path.resolve(root, 'booking', src.split('?')[0]), 'utf8'));
    }
    await tick(600);
    assert.deepEqual(errors, []);
    if(mode==='AC961-R4'){
      const current=()=>w.document.querySelector('[data-practice-spotlight]');
      const day=()=>el('calendarGrid').querySelector('button[data-date]');
      const tier=w.document.querySelector('[data-member-monthly-tier-widget]');
      const practice=w.NativeBookingPractice;
      // jsdom has no layout. Only simulate the entries used for step placement.
      for(const node of [el('calendarGrid'),el('startDayBookingButton'),tier])node.getClientRects=()=>[{}];
      assert.equal(practice.start(()=>true),true);
      assert.ok(current());
      tier.querySelector('summary').click();
      assert.equal(tier.open,false,'a covered disclosure must not expand');
      day().click();
      await nextTurn();
      assert.equal(el('bookingDayModal').classList.contains('hidden'),false);
      assert.equal(w.BookingSystem.showNotice('測試提醒'),true);
      el('startDayBookingButton').click();
      assert.ok(el('appointmentPanel').classList.contains('hidden'),'nested alert owns input');
      el('confirmBookingNoticeButton').click();
      el('startDayBookingButton').click();
      await nextTurn();
      assert.equal(el('appointmentPanel').classList.contains('hidden'),false);
      w.BookingSystem.showNotice('另一個提醒');
      el('bookingNoticeModal').querySelector('[data-native-practice-exit]').click();
      assert.ok(el('bookingNoticeModal').classList.contains('hidden'),'exit closes the practice alert');
      assert.equal(el('confirmBookingNoticeButton').onclick,null);
      assert.equal(el('bookingDate').value,'');
      assert.ok(el('appointmentPanel').classList.contains('hidden'));
      assert.equal(current(),null);
      assert.equal(w.document.querySelectorAll('[data-booking-practice-path],[data-native-practice-exit]').length,0);
      tier.querySelector('summary').click();
      assert.equal(tier.open,true,'exit restores normal native disclosures');
      assert.equal(practice.start(()=>true),true);
      w.dispatchEvent(new w.Event('business:features-changed'));
      assert.equal(practice.active(),false);
      assert.equal(current(),null);
      assert.deepEqual(calls.filter(action=>/create|update|cancel|receipt.prepare|receipt.finalize/.test(action)),[]);
      assert.deepEqual(errors,[]);
      return;
    }
    if(linkMode){
      const modal=el('bookingDayModal');
      if(mode==='noshow-history-link-denied'){
        assert.ok(modal.classList.contains('hidden'),'unknown or unowned link must not open history');
        assert.equal(dayQueries.length,0);assert.equal(el('bookingList').querySelector('.booking-detail-target'),null);return;
      }
      assert.equal(modal.classList.contains('hidden'),false,'authorized linked booking opens the record modal');
      if(mode==='noshow-history-link-normal'){
        assert.equal(modal.hasAttribute('data-no-show-history-only'),false);
        assert.equal(el('bookingList').querySelector('.booking-detail-target')?.dataset.bookingId,linkedBookingId);return;
      }
      assert.equal(modal.hasAttribute('data-no-show-history-only'),true);
      assert.equal(dayQueries.length,1);assert.equal(dayQueries[0].bookingDate,linkedDate);assert.equal(dayQueries[0].noShowHistoryOnly,true);
      const target=el('bookingList').querySelector('.booking-detail-target');
      assert.equal(target?.dataset.bookingId,linkedBookingId);assert.match(target.textContent,/爽約/);
      assert.equal(target.querySelector('.booking-actions'),null);
      assert.ok(linkedScrolls.includes(linkedBookingId),'linked historical card is scrolled into view even after the date fetch');
      if(mode==='noshow-history-link-rerender'){
        assert.equal(typeof withheldLinkedFrame,'function','linked animation callback captured');
        assert.equal(target.isConnected,true,'authorised old target exists before replacement');
        const replacement=target.cloneNode(true);target.replaceWith(replacement);replacedLinkedTarget=true;
        assert.equal(target.isConnected,false);assert.equal(replacement.isConnected,true);
        insideLinkedFrame=true;try{withheldLinkedFrame(0);}finally{insideLinkedFrame=false;}
        assert.ok(linkedScrollNodes.includes(replacement),'actual replacement node scrolled by the linked callback');
      }
      const linkedNodes=linkedScrollNodes.filter(node=>node.dataset.bookingId===linkedBookingId);
      assert.equal(new Set(linkedNodes).size,linkedNodes.length,'the same linked DOM card is not scrolled twice');
      if(mode==='noshow-history-link-rerender'){assert.ok(linkedNodes.length>=2);assert.equal(replacedLinkedTarget,true);assert.ok(frameLinkedScrolls.includes(linkedBookingId));}
      if(mode==='noshow-history-link-no-frame'||mode==='noshow-history-link-closed-frame')assert.equal(typeof withheldLinkedFrame,'function','linked animation frame withheld');
      assert.equal(el('bookingList').querySelectorAll('.booking-item').length,1);
      const close=el('closeBookingDayButton');
      close.click();
      if(mode==='noshow-history-link-closed-frame'){const count=linkedScrolls.length;withheldLinkedFrame(0);assert.equal(linkedScrolls.length,count,'late frame must not scroll closed modal');}
      await tick(80);
      assert.ok(modal.classList.contains('hidden'));
      assert.equal(w.document.activeElement.dataset.noShowDate,linkedDate,'closing returns focus to the linked date even outside the first page');
      assert.ok(el('bookingNoShowHistory').querySelector('[data-no-show-date="'+linkedDate+'"]'),'linked older date remains reachable without paging');
      return;
    }
    if(mode==='noshow-history-retry'){
      const initial=el('bookingNoShowHistory').querySelector('[data-no-show-more]');initial.click();await tick(40);
      assert.ok(rejectNoShowPage);assert.equal(initial.disabled,true);
      w.document.dispatchEvent(new w.Event('visibilitychange'));await tick(40);
      const current=el('bookingNoShowHistory').querySelector('[data-no-show-more]');assert.notEqual(current,initial,'visibility recovery replaces the current button');assert.equal(current.disabled,true);
      rejectNoShowPage(new Error('synthetic network failure'));await tick(40);
      assert.match(el('bookingNoShowHistoryStatus').textContent,/請再試一次/);
      assert.equal(el('bookingNoShowHistory').querySelector('[data-no-show-more]').disabled,false,'Current visible button must reenable after failed in-flight request');
      el('bookingNoShowHistory').querySelector('[data-no-show-more]').click();await tick(80);
      assert.equal(noShowPageCalls,2);assert.ok(el('bookingNoShowHistory').querySelector('[data-no-show-date="2026-12-21"]'));return;
    }
    if(mode==='noshow-history-past'){
      const history=el('bookingNoShowHistory');
      assert.ok(history,'Past no-show record has dedicated section');
      assert.equal(history.previousElementSibling.id,'bookingNoShowPolicy');
      assert.equal(history.querySelectorAll('[data-no-show-date]').length,1);
      const times=[...history.querySelectorAll('[data-booking-time-status=no_show]')].map(row=>row.textContent);
      assert.deepEqual(times,['隔日 01:00–02:00（隔日結束） 爽約','09:00–09:50 爽約'],'Business date preserves actual cross-midnight start/end labels');
      history.querySelector('[data-no-show-date="2026-12-23"]').click();
      await tick(100);
      const modal=el('bookingDayModal');assert.equal(modal.classList.contains('hidden'),false);
      assert.ok(modal.hasAttribute('data-no-show-history-only'));
      const card=el('bookingList').querySelector('[data-booking-id="past-noshow"]');assert.ok(card,'past details retain no-show status through contact/group wrappers');
      assert.match(card.textContent,/爽約/);
      assert.equal(card.querySelector('.booking-actions'),null);assert.equal(el('startDayBookingButton').hidden,true);
      assert.equal(el('bookingList').querySelector('[data-booking-id="'+bookingId+'"]'),null);
      return;
    }
    if (mode === 'noshow-history') {
      assert.equal(el('bookingView').classList.contains('hidden'), false);
      const card = el('bookingList').querySelector('.booking-item[data-booking-id]');
      assert.ok(card, 'Member booking history should render');
      const status = card.querySelector(':scope > .booking-item-top .status-badge');
      assert.equal(status.textContent, '無法取消預約', 'Overdue not-yet-confirmed no-show is visible while collapsed');
      assert.ok(status.classList.contains('status-uncancellable'));
      assert.equal(card.querySelectorAll('.booking-note').length, 0, 'Do not place a duplicate warning in hidden details');
      assert.equal(card.querySelector('.booking-actions .text-danger-button'), null, 'Overdue appointment cannot be cancelled');
      assert.equal(card.classList.contains('status-no_show'), false, 'Pending admin review is not a confirmed no-show');
      return;
    }
    if (mode !== 'success') {
      assert.equal(el('errorView').classList.contains('hidden'), false);
      assert.equal(el('bookingView').classList.contains('hidden'), true);
      assert.equal(subscriptions, 0);
      assert.ok(el('errorMessage').textContent);
      return;
    }
    assert.equal(el('bookingView').classList.contains('hidden'), false);
    assert.equal(subscriptions, 1);
    assert.equal(practiceReady.at(-1)?.modifyBooking,true,'future synthetic edit follows actual policy even while cancellation is unavailable');
    assert.equal(practiceReady.at(-1)?.cancelBooking,false,'unavailable cancellation must not be taught');
    assert.equal(bookingNotice, '測試商家預約說明\n請準時到場', 'Member bootstrap must pass its scoped multiline notice to the renderer');
    assert.ok(bookingRenderEvents.length > 0, 'Bootstrap must publish the signed-in member booking times to calendar');
    assert.deepEqual(
      JSON.parse(JSON.stringify(bookingRenderEvents.at(-1).bookings)),
      [{ bookingDate: booking.bookingDate, startTime: booking.startTime, endTime: booking.endTime,
        status: booking.status }],
      'Only booking date/time/status should be published, not member identity or private notes'
    );
    const bookingCard = el('bookingList').querySelector('.booking-item[data-booking-id]');
    assert.ok(bookingCard, 'Booking history card should render');
    assert.equal(bookingCard.querySelector('details.member-booking-details'), null, 'Booking history should not contain a second details toggle');
    assert.match(bookingCard.querySelector('.booking-service-items, .group-history-summary')?.textContent || '', /腳底40/, 'Service details remain in individual or group booking cards');
    const bookingHeader = bookingCard.querySelector(':scope > .booking-item-top');
    const timeRow = [...bookingHeader.querySelectorAll('.member-booking-format-row')].find(row => row.textContent.startsWith('時間：'));
    assert.equal(timeRow?.textContent, '時間：09:00', 'History time row contains only start clock; date is separate');
    assert.equal([...bookingHeader.querySelectorAll('.member-booking-format-row')].find(row => row.textContent.startsWith('日期：'))?.textContent, '日期：2099/1/2（星期五）', 'Original date stays in its own row');
    const totalsSurface = bookingCard.querySelector(':scope > .member-booking-format-totals');
    const disclosure = bookingCard.querySelector(':scope > details.booking-history-native');
    const summary = disclosure?.querySelector(':scope > summary.booking-history-summary');
    assert.ok(summary && totalsSurface, 'Native details/summary disclosure must exist');
    assert.equal(disclosure.open, false);
    assert.equal(bookingCard.querySelector('button.booking-history-toggle'), null, 'No synthetic overlay toggle');
    assert.match(summary.textContent, /展開預約詳細資料/);
    assert.equal(summary.getAttribute('aria-label'), '展開預約詳細資料 2099/1/2（星期五） 09:00');
    bookingHeader.addEventListener('click', event => event.stopPropagation());
    summary.addEventListener('click', event => event.stopPropagation());
    summary.click();
    assert.equal(disclosure.open, true, 'Native summary expands even when propagation is stopped');
    assert.equal(summary.getAttribute('aria-expanded'), 'true');
    assert.match(summary.textContent, /收合預約詳細資料/);
    assert.equal(summary.getAttribute('aria-label'), '收合預約詳細資料 2099/1/2（星期五） 09:00');
    totalsSurface.addEventListener('click', event => event.stopPropagation());
    totalsSurface.click();
    assert.equal(disclosure.open, false, 'Totals click collapses native details');
    // AC456-AX-02: a reused card must not announce a stale time or unrelated booking data.
    const clock = timeRow.querySelector('.member-booking-format-value');
    clock.textContent = '';
    w.BookingMemberUI.organizeBookingHistory();
    assert.equal(summary.hasAttribute('aria-label'), false);
    assert.equal(summary.querySelector('.booking-history-summary-label').textContent, '展開預約詳細資料');
    clock.textContent = '09:00';
    w.BookingMemberUI.organizeBookingHistory();
    assert.equal(summary.getAttribute('aria-label'), '展開預約詳細資料 2099/1/2（星期五） 09:00');
    const action = w.document.createElement('button');
    disclosure.querySelector('.booking-history-body').appendChild(action);
    action.click();
    assert.equal(disclosure.open, false, 'Action button cannot toggle disclosure');
    action.remove();
    assert.equal(w.document.querySelectorAll('[data-group-history]').length, 1);
    const date = w.document.querySelector('.calendar-day.today');
    assert.ok(date);
    date.click();
    assert.equal(el('bookingDayModal')?.classList.contains('hidden'), false, 'Date opens records before booking');
    assert.equal(el('appointmentPanel').classList.contains('hidden'), true);
    assert.equal(el('bookingList').querySelectorAll('[data-booking-id]').length, 0, 'Other dates do not leak into the selected day');
    el('startDayBookingButton').click();
    assert.equal(el('appointmentPanel').classList.contains('hidden'), false);
    mobilePicker = true;
    const afterScrollFrame = () => new Promise(resolve => w.requestAnimationFrame(resolve));
    const mainLegend = el('servicePicker').closest('fieldset').querySelector('legend');
    mainLegend.getBoundingClientRect = () => ({ top: -40 });
    el('appointmentPanel').querySelector('.service-add-button').click();
    await afterScrollFrame();
    assert.equal(serviceScrolls.length, 1);
    assert.equal(serviceScrolls[0].target.parentElement.querySelector('#servicePicker'), el('servicePicker'));
    assert.equal(serviceScrolls[0].options.block, 'start');
    assert.match(el('selectedServiceList').textContent, /腳底40/);
    mobilePicker = false;
    // Only the time grid is pending. Observe that region's completion signal.
    const waitForSlotIdle = async () => {
      const grid = el('slotGrid');
      if (!grid.hasAttribute('data-loading')) return;
      await new Promise((resolve) => {
        const observer = new w.MutationObserver(() => {
          if (grid.hasAttribute('data-loading')) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(grid, { attributes: true, attributeFilter: ['data-loading'] });
      });
    };
    await waitForSlotIdle();
    assert.equal(w.document.querySelectorAll('[data-group-history]').length, 0, 'Other-day group cards stay out of the date dialog');

    // AC-001–004: group booking is a single-open accordion, without losing selections.
    assert.equal(w.document.getElementById('bookingPartySize'), null, 'Member UI no longer has a party-size dropdown');
    const cards = () => [...el('participantCardList').querySelectorAll('details.participant-card')];
    const assertOnlyExpanded = (active, message) => {
      assert.deepEqual(cards().map((card) => card.open), cards().map((_, index) => index === active), message);
    };
    const genderField = index => cards()[index].querySelector('.participant-gender-field select');
    const chooseGender = (index, gender) => {
      const select = genderField(index);
      assert.ok(select?.required && !select.disabled, 'A participant without a verified profile gender must choose');
      select.value = gender;
      select.dispatchEvent(new w.Event('change', { bubbles: true }));
      assert.equal(genderField(index).value, gender);
    };
    assert.equal(genderField(0).value, '');
    assert.equal(el('slotHint').textContent, '第一位預約尚未選擇性別。');
    assert.equal(el('slotGrid').querySelector('button'), null);
    assert.equal(slotRequests.length, 0, 'Selecting a service alone must not trigger availability');
    chooseGender(0, 'male');
    await waitForSlotIdle();
    assert.ok(calls.includes('user.booking.group.slots'), 'A valid first participant triggers the availability API');
    assert.deepEqual(slotRequests.at(-1).participants.map(p => p.gender), ['male']);
    assert.ok(el('slotGrid').querySelector('button'));
    const setPartySize = (size) => {
      const previous = cards().length;
      const step = Math.sign(size - previous);
      for (let index = 1; index <= Math.abs(size - previous); index += 1) {
        const button = el('participantCardList').querySelector(
          step > 0 ? '.participant-add-button' : '.participant-remove-button',
        );
        assert.ok(button, 'The participant control must enforce the configured limit');
        button.click();
        assert.equal(cards().length, previous + index * step, 'Each click must change exactly one participant');
      }
    };
    setPartySize(3);
    await waitForSlotIdle();
    cards()[0].querySelector('summary').click();
    const incompleteHint = '請先為所有預約者選擇預約項目，再查看可預約時間。';
    const slotCalls = () => calls.filter((action) => action === 'user.booking.group.slots').length;
    const callsBeforeIncomplete = slotCalls();
    assert.match(el('selectionSummary').textContent, /第一位/, 'Incomplete group keeps the first participant quote visible');
    assert.match(el('selectionSummary').textContent, /腳底40/, 'Primary selected service must not be erased by slot-hint rendering');
    assert.equal(el('selectionSummary').classList.contains('hidden'), false, 'The participant summary remains visible');
    assert.equal(el('slotHint').textContent, incompleteHint, 'An unfinished group is not a fully booked day');
    assert.equal(el('slotGrid').children.length, 0, 'Unfinished group must not show stale slots');
    assertOnlyExpanded(0, 'First participant opens by default');
    cards()[1].querySelector('summary').click();
    assertOnlyExpanded(1, 'Opening second participant closes first');
    if (typeof w.crypto.randomUUID !== 'function') {
      Object.defineProperty(w.crypto, 'randomUUID', { value: () => 'fixture-selection-id', configurable: true });
    }
    const secondAdd = cards()[1].querySelector('.service-add-button');
    assert.ok(secondAdd, 'Second participant must be able to choose a service');
    assert.equal(secondAdd.matches(':disabled'), true, 'Must select gender before service');
    secondAdd.click();
    assert.equal(cards()[1].querySelectorAll('.selected-service-item').length, 0, 'Disabled selection never changes the order');
    chooseGender(1, 'female');
    cards()[1].querySelector('.service-add-button').click();
    await waitForSlotIdle();
    assert.equal(el('slotHint').textContent, incompleteHint, 'Third participant still has no items');
    assert.equal(slotCalls(), callsBeforeIncomplete, 'Incomplete selection must not issue slot queries');
    assertOnlyExpanded(1, 'Adding an item preserves the active participant');
    assert.match(cards()[1].querySelector('.selected-service-list').textContent, /腳底40/);
    await waitForSlotIdle();
    assert.equal(slotCalls(), callsBeforeIncomplete, 'The third participant is still unfinished');
    cards()[2].querySelector('summary').click();
    assertOnlyExpanded(2, 'Opening third participant closes second');
    assert.equal(genderField(2).value, '', 'A companion does not inherit another participant’s gender');
    assert.equal(cards()[2].querySelector('.service-add-button').matches(':disabled'), true);
    cards()[2].querySelector('.service-add-button').click();
    await waitForSlotIdle();
    assert.equal(cards()[2].querySelectorAll('.selected-service-item').length, 0);
    assert.equal(slotCalls(), callsBeforeIncomplete, 'An unfinished gender must not trigger availability');
    chooseGender(2, 'male');
    cards()[2].querySelector('.service-add-button').click();
    await waitForSlotIdle();
    assert.ok(slotCalls() > callsBeforeIncomplete, 'All selected participants trigger real availability lookup');
    assert.deepEqual(slotRequests.at(-1).participants.map(p => p.gender), ['male', 'female', 'male']);
    assert.ok(el('slotGrid').querySelector('button'), 'A genuinely available time should be displayed');
    // A person who clears their gender after selecting items retains the
    // draft but cannot start a new quote or keep stale available slots.
    const callsBeforeClearingGender = slotCalls();
    chooseGender(2, '');
    await waitForSlotIdle();
    assert.match(cards()[2].querySelector('.selected-service-list').textContent, /腳底40/);
    assert.equal(el('slotHint').textContent, '第三位預約尚未選擇性別。');
    assert.equal(el('slotGrid').children.length, 0);
    assert.equal(slotCalls(), callsBeforeClearingGender, 'All services without all genders must not trigger availability');
    chooseGender(2, 'male');
    await waitForSlotIdle();
    assert.ok(el('slotGrid').querySelector('button'), 'Re-selecting gender must restore real availability');
    returnEmptyGroupSlots = true;
    el('bookingDate').dispatchEvent(new w.Event('change', { bubbles: true }));
    await waitForSlotIdle();
    assert.equal(el('slotHint').textContent, '這一天沒有可預約時段。',
      'An actual empty server response remains distinguishable after all participants select services');
    returnEmptyGroupSlots = false;
    el('bookingDate').dispatchEvent(new w.Event('change', { bubbles: true }));
    await waitForSlotIdle();
    assert.ok(el('slotGrid').querySelector('button'), 'Slots return when the server has availability');
    const callsAfterComplete = slotCalls();
    cards()[2].querySelector('.selected-service-remove').click();
    assert.equal(el('slotHint').textContent, incompleteHint, 'Removing the last item restores selection guidance');
    assert.equal(el('slotGrid').children.length, 0);
    assert.equal(slotCalls(), callsAfterComplete, 'No slot query for newly incomplete party');

    // An old response may arrive after an unfinished selection; it must not
    // replace the current participant guidance or re-enable old time buttons.
    cards()[2].querySelector('.service-add-button').click();
    await waitForSlotIdle();
    const requestStarted = new Promise(resolve => { groupSlotStarted = resolve; });
    delayNextGroupSlots = true;
    el('bookingDate').dispatchEvent(new w.Event('change', { bubbles: true }));
    await requestStarted;
    // A slot read must not lock participant controls. Removing the participant
    // starts a new read while the earlier three-person response is still held.
    assert.equal(cards().length, 3);
    assert.equal(el('slotGrid').hasAttribute('data-loading'), true);
    assert.equal(w.document.querySelector('.async-action-feedback')?.hidden, true, 'Slot reads do not display the global interaction guard');
    const removeDuringLoading = el('participantCardList').querySelector('.participant-remove-button');
    assert.ok(removeDuringLoading, 'The last person has a remove control');
    const callsBeforeRemove = slotCalls();
    removeDuringLoading.click();
    assert.equal(cards().length, 2, 'Changing participants is allowed while time data loads');
    await waitForSlotIdle();
    assert.ok(slotCalls() > callsBeforeRemove, 'A new party needs its own availability result');
    assert.match(el('slotGrid').textContent, /10:00/, 'Current party displays its own available slots before the old result completes');
    releaseGroupSlot();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(el('slotGrid').textContent, /10:00/);
    assert.doesNotMatch(el('slotGrid').textContent, /11:00/, 'A late response cannot overwrite the current party');
    // Adding a participant without services clears incompatible choices.
    setPartySize(3);
    assert.equal(el('slotHint').textContent, incompleteHint);
    assert.equal(el('slotGrid').children.length, 0, 'An unfinished party must not retain old slots');
    cards()[1].querySelector('summary').click();
    assertOnlyExpanded(1, 'Returning to second participant closes third');
    assert.match(cards()[1].querySelector('.selected-service-list').textContent, /腳底40/, 'Switching participants keeps previously selected services');
    cards()[1].querySelector('summary').click();
    assertOnlyExpanded(1, 'Clicking active participant does not collapse the last open card');
    cards()[1].querySelector('.participant-technician-field select').dispatchEvent(new w.Event('change', { bubbles: true }));
    assertOnlyExpanded(1, 'Changing a technician preserves the single expanded participant');
    cards()[2].querySelector('summary').click();
    setPartySize(2);
    assertOnlyExpanded(1, 'Reducing the number of participants clamps the active card');
    await waitForSlotIdle();
    setPartySize(1);
    assertOnlyExpanded(0, 'Returning to a single participant keeps that card expanded');
    await waitForSlotIdle();
    assert.ok(el('slotGrid').querySelector('button'), 'A valid single-person booking still shows real slots');
    const beforeEmptySingle = slotCalls();
    el('selectedServiceList').querySelector('.selected-service-remove').click();
    assert.equal(el('slotHint').textContent, '請先選擇至少一個預約項目。');
    assert.equal(el('slotGrid').children.length, 0);
    assert.equal(slotCalls(), beforeEmptySingle, 'Single-person incomplete selection must not call availability API');
    // Opening the ordinary booking page no longer starts benefits; a realtime
    // invalidation cannot accidentally turn that deferred read into startup work.
    let unopenedBenefitReads = 0;
    w.BookingSystem.bookingBenefits = () => { unopenedBenefitReads += 1; return Promise.resolve({items: []}); };
    realtimeBenefitsUpdate({ scope: 'points' });
    realtimeBenefitsUpdate({ scope: 'reconnect' });
    await nextTurn();
    assert.equal(unopenedBenefitReads, 0, 'Checkout benefits stay deferred before first use');
    // Exercise the entrypoint's real Realtime callback while inventory is pending.
    // A point change/reconnect requires new data; reopening the modal does not.
    for (const scope of ['points', 'reconnect']) {
      const pendingBenefits = [];
      w.BookingSystem.bookingBenefits = () => new Promise(resolve => pendingBenefits.push(resolve));
      w.BookingBenefits.syncNow(false); // Same initial request as opening the review panel.
      assert.equal(pendingBenefits.length, 1, `${scope} begins with one explicit inventory read`);
      realtimeBenefitsUpdate({ scope });
      pendingBenefits[0]({ items: [{ kind: 'points', id: 'old-points', selectionId: 'old-points', selectable: true,
        title: '原點數已用完', cardId: 'card', pointCost: 5, pointBalance: 5 }] });
      await nextTurn();
      assert.equal(el('bookingBenefitsList').querySelector('[data-booking-benefit-id="old-points"]'), null,
        `${scope} must not render an inventory read started before the signal`);
      assert.equal(pendingBenefits.length, 2, `${scope} must request the changed balance once`);
      pendingBenefits[1]({ items: [] });
      await nextTurn();
      assert.equal(el('bookingBenefits').dataset.state, 'empty');
    }
    await tick(100);
    const before = calls.length;
    await tick(500);
    assert.ok(calls.length - before <= 1, 'Idle UI must not repeatedly fetch');
  } finally { w.close(); }
}
