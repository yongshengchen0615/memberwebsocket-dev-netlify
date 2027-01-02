const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'booking/group-booking.js'), 'utf8');

async function setup(initialPartySize = 2, maxPartySize = 3, companionFriends = [], options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="appointmentPanel"><div class="booking-selection-modal-body">
      <fieldset class="service-picker-fieldset"><legend>可選預約項目</legend><div id="servicePicker"></div></fieldset>
      <fieldset class="selected-service-fieldset"><legend>目前選擇</legend><div id="selectedServiceList"></div></fieldset>
      <div id="selectionSummary" class="hidden"></div>
      <section id="bookingRewardSummary" class="hidden"></section>
      <div id="formMessage" class="hidden"></div>
      <input id="bookingDate" value="">
    </div></div>
  </body></html>`, {
    url: 'https://booking.example.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const scrolls = [];
  const notices=[];
  const calls=[];
  const technicians=options.technicians||[{technicianId:'tech-1',name:'主要技師',isActive:true}];
  const services=options.services||[{serviceId:'20000000-0000-4000-8000-000000000001',title:'測試服務',durationMinutes:40,priceAmount:800,isActive:true}];
  let getMissingFields=()=>[];
  w.BookingRequiredScroll={installBookingDialog(_scroller,missingFields){
    getMissingFields=missingFields;return {clear(){},refresh(){}};
  }};
  w.HTMLElement.prototype.scrollIntoView = function (options) {
    scrolls.push({ element: this, options });
  };
  w.matchMedia = () => ({ matches: false });
  w.BookingServiceTypeColor = { slot: () => 0 };
  w.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
  if(options.rewardPreview){
    w.BusinessContext={allows:feature=>(options.rewardPreview.features||['points']).includes(feature) && options.rewardPreview.enabled!==false};
    w.eval(fs.readFileSync(path.join(root,'booking/common.js'),'utf8'));
  }
  w.BookingSystem = {
    ...(options.rewardPreview?w.BookingSystem:{}),
    request: async (_config, _type, _token, action, payload) => {
      calls.push({action,payload});
      if(action==='user.booking.group.bootstrap' && options.groupResponse) return options.groupResponse();
      if(action==='user.booking.group.update' && options.updateError) throw options.updateError;
      if(action==='user.booking.group.slots')return options.slotResponse?options.slotResponse(payload):{slots:[],settings:{}};
      return action === 'user.booking.group.bootstrap'
      ? {
          settings: { maxPartySize, primaryTechnicianId: 'tech-1', ...options.settings },
          technicians,serviceTypeRules:options.serviceTypeRules||[],
          bookingGroups: options.bookingGroups || {}, companionFriends,
        }
      : {
          settings: {serviceTypeRewards:options.rewards||[]}, bookings: [],
          services,
        };
    },
    clientError: (code, message) => Object.assign(new Error(message), { code }),
    showNotice: (message)=>notices.push(message),
  };
  w.fetch = async () => new Response(JSON.stringify({
    ok: true,
    data: {
      settings: { maxPartySize, primaryTechnicianId: 'tech-1', ...options.settings },
      technicians,serviceTypeRules:options.serviceTypeRules||[],
      bookingGroups: options.bookingGroups || {}, companionFriends,
    },
  }), { status: 200 });

  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  const bootstrap=()=>w.BookingSystem.request(
    { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
    'member', 'fixture-token', 'user.booking.bootstrap',
  );
  await bootstrap();
  assert.equal(w.document.getElementById('bookingPartySize'), null, 'The dropdown must not return');
  for (let index = 1; index < initialPartySize; index += 1) {
    const add = w.document.querySelector('.participant-add-button');
    assert.ok(add, `Add button available before participant ${index + 1}`);
    add.click();
  }
  if (initialPartySize !== 1) {
    // Restore the fixture's original starting accordion state after inline additions.
    w.document.querySelector('.participant-card[data-participant-index="0"] summary')?.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    scrolls.length = 0;
  }
  return {
    dom, w, scrolls, bootstrap, notices, calls, getMissingFields:()=>getMissingFields(),
    card: (index) => w.document.querySelector(`.participant-card[data-participant-index="${index}"]`),
    warning: (index) => w.document.querySelector(`.participant-card[data-participant-index="${index}"] .participant-item-warning`),
  };
}

test('AC471-001: even without eligible friends each guest can remain an ordinary companion', async () => {
  const f = await setup(3);
  try {
    assert.equal(f.card(0).querySelector('.participant-friend-field'), null);
    for (const index of [1, 2]) {
      const picker = f.card(index).querySelector('[data-participant-friend]');
      assert.ok(picker, 'the single guest picker is present without friends');
      assert.deepEqual([...picker.options].map(o => o.textContent), ['一般同行者']);
      assert.equal(picker.value, '');
      assert.equal(picker.required, false);
      assert.equal(f.card(index).querySelector('.participant-friend-field small'), null);
    }
    assert.deepEqual([...f.w.BookingGroupUI.friendsSnapshot()], ['', '', '']);
    assert.equal(f.calls.length, 2, 'only the existing base and group bootstrap reads');
  } finally { f.dom.window.close(); }
});

test('AC471-002: equal names stay distinct, used friends disappear and removed guests become selectable again', async () => {
  const b = '20000000-0000-4000-8000-000000000002', c = '20000000-0000-4000-8000-000000000003';
  const f = await setup(3, 3, [
    { id: b, name: '小明', gender: 'male', phone: '0912345678', memberCode: 'DEMO-B' },
    { id: c, name: '小明', gender: 'female' }, { id: b, name: '重複回應' }, { id: 'empty', name: ' ' },
  ]);
  try {
    const pick = index => f.card(index).querySelector('[data-participant-friend]');
    const choose = (picker, id) => { picker.value = id; picker.dispatchEvent(new f.w.Event('change', { bubbles: true })); };
    const labels = index => [...pick(index).options].map(o => o.textContent);
    assert.deepEqual(labels(1), ['一般同行者', '小明（同名 1）', '小明（同名 2）']);
    const stale = pick(2);
    choose(pick(1), c);
    assert.deepEqual(labels(2), ['一般同行者', '小明（同名 1）']);
    choose(stale, c);
    assert.deepEqual([...f.w.BookingGroupUI.friendsSnapshot()], ['', c, '']);
    choose(pick(2), b);
    assert.deepEqual([...f.w.BookingGroupUI.friendsSnapshot()], ['', c, b]);
    assert.equal(f.card(1).querySelector('.participant-gender-field select').value, 'female');
    assert.equal(f.card(2).querySelector('.participant-gender-field select').value, 'male');
    f.w.document.querySelector('.participant-remove-button').click();
    assert.deepEqual(labels(1), ['一般同行者', '小明（同名 1）', '小明（同名 2）']);
    choose(pick(1), b);
    assert.deepEqual([...f.w.BookingGroupUI.friendsSnapshot()], ['', b]);
    assert.doesNotMatch(f.w.document.body.textContent, /0912345678|DEMO-B|20000000-|重複回應/);
    assert.equal(f.calls.length, 2);
  } finally { f.dom.window.close(); }
});

test('AC471-003: refresh hides stale names, late reads never revive them and invalid selections block writes', async () => {
  const id = '20000000-0000-4000-8000-000000000002';
  const items = [{ serviceId: '20000000-0000-4000-8000-000000000001', quantity: 1 }];
  const friends = [{ id, name: '小美', gender: 'female' }];
  const options = {};
  const f = await setup(2, 2, friends, options);
  try {
    const { w } = f;
    const picker = () => f.card(1).querySelector('[data-participant-friend]');
    const select = (el, value) => { el.value = value; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
    select(f.card(0).querySelector('.participant-gender-field select'), 'male');
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed', { detail: { items } }));
    select(picker(), id);
    f.card(1).querySelector('.service-add-button').click();
    const confirm = w.document.createElement('div');
    confirm.id = 'bookingConfirmSummary';
    w.document.body.append(confirm);
    assert.ok(w.BookingGroupUI.renderConfirmation());
    assert.match(confirm.textContent, /小美/);
    const guestSummary = () => w.document.querySelectorAll('.group-selection-participant')[1].textContent;
    const guestConfirm = () => confirm.querySelectorAll('.group-confirm-participant')[1].textContent;
    assert.match(guestConfirm(), /預約人性別：女性/);
    friends[0] = { id, name: '更新姓名', gender: 'male' };
    await f.bootstrap();
    assert.match(guestConfirm(), /更新姓名.*預約人性別：男性/);
    assert.match(guestSummary(), /預約人性別：男性/);
    const request = action => w.BookingSystem.request({ supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
      'member', 'fixture-token', action, { items });
    await request('user.booking.slots');
    assert.ok(f.calls.at(-1).payload.participants.every(p => !('friendMemberId' in p)));
    await request('user.booking.create');
    assert.equal(f.calls.at(-1).action, 'user.booking.group.create');
    assert.deepEqual(Array.from(f.calls.at(-1).payload.participants, p => p.friendMemberId), [null, id]);
    assert.equal(f.calls.at(-1).payload.participants[1].gender, 'male');
    let release;
    options.groupResponse = () => new Promise(resolve => { release = resolve; });
    const old = f.bootstrap();
    assert.doesNotMatch(w.document.body.textContent, /小美|更新姓名/);
    assert.doesNotMatch(guestSummary() + guestConfirm(), /預約人性別：[男女]性/);
    const gender = () => f.card(1).querySelector('.participant-gender-field select');
    assert.equal(gender().value, '');
    assert.equal(gender().disabled, true);
    await assert.rejects(request('user.booking.update'), { code: 'INVALID_BOOKING_COMPANION' });
    friends.length = 0;
    delete options.groupResponse;
    await f.bootstrap();
    release({ settings: { maxPartySize: 2 }, companionFriends: [{ id, name: '舊名單' }] });
    await assert.rejects(old, { code: 'REQUEST_SCOPE_CHANGED' });
    assert.doesNotMatch(w.document.body.textContent, /小美|更新姓名|舊名單/);
    assert.doesNotMatch(guestSummary() + guestConfirm(), /預約人性別：[男女]性/);
    assert.equal(gender().value, '');
    assert.deepEqual([...picker().options].filter(o => !o.hidden).map(o => o.textContent), ['一般同行者']);
    assert.match(w.BookingGroupUI.missingItemsHint(), /重新選擇/);
    await assert.rejects(request('user.booking.create'), { code: 'INVALID_BOOKING_COMPANION' });
    assert.equal(f.calls.filter(c => /group\.(create|update)/.test(c.action)).length, 1);
    select(picker(), '');
    assert.equal(gender().disabled, false);
    assert.deepEqual([...w.BookingGroupUI.friendsSnapshot()], ['', '']);
    assert.equal(f.card(1).querySelectorAll('.selected-service-item').length, 1);
    select(f.card(1).querySelector('.participant-gender-field select'), 'male');
    await request('user.booking.update');
    assert.equal(f.calls.at(-1).action, 'user.booking.group.update');
    assert.deepEqual(Array.from(f.calls.at(-1).payload.participants, p => p.friendMemberId), [null, null]);
    friends.push({ id, name: '小美', gender: 'female' });
    await f.bootstrap();
    select(picker(), id);
    options.updateError = Object.assign(Error('relationship changed'), { code: 'INVALID_BOOKING_COMPANION' });
    await assert.rejects(request('user.booking.update'), /relationship changed/);
    assert.doesNotMatch(w.document.body.textContent, /小美/);
    assert.doesNotMatch(guestSummary() + guestConfirm(), /預約人性別：[男女]性/);
    await assert.rejects(request('user.booking.update'), { code: 'INVALID_BOOKING_COMPANION' });
    assert.equal(f.calls.filter(c => c.action === 'user.booking.group.update').length, 2, 'no stale resubmission');
  } finally { f.dom.window.close(); }
});

test('AC471-006: a member change keeps only the new authorized choices, distinct even from generated labels', async () => {
  const friends = [{ id: 'old-id', name: '舊會員的好友', gender: 'female' }];
  const f = await setup(2, 2, friends);
  try {
    const { w } = f;
    const loaded = lineUserId => w.dispatchEvent(new w.CustomEvent('booking:member-loaded', { detail: { profile: { lineUserId } } }));
    const picker = () => f.card(1).querySelector('[data-participant-friend]');
    loaded('member-a');
    picker().value = 'old-id';
    picker().dispatchEvent(new w.Event('change'));
    friends.splice(0, 1, ...['一般同行者', '小明', '小明', '小明（同名 1）'].map((name, index) => ({ id: 'new-' + index, name })));
    await w.BookingSystem.request({ supabaseUrl: 'https://fixture.supabase.co' }, 'member', 'new-token', 'user.booking.bootstrap');
    const labels = [...picker().options].map(option => option.textContent);
    assert.equal(new Set(labels).size, 5);
    assert.equal(labels[0], '一般同行者');
    assert.equal(labels[4], '小明（同名 1）');
    loaded('member-b');
    assert.deepEqual([...picker().options].map(option => option.textContent), labels);
    assert.deepEqual([...w.BookingGroupUI.friendsSnapshot()], ['', '']);
    assert.doesNotMatch(w.document.body.textContent, /舊會員的好友/);
    loaded('member-c');
    assert.deepEqual([...picker().options].map(option => option.textContent), ['一般同行者']);
  } finally { f.dom.window.close(); }
});

test('AC471-004: failed rechecks, feature loss, changed shops and session end never retain a prior roster', async () => {
  const id = '20000000-0000-4000-8000-000000000002';
  const options = {};
  const f = await setup(2, 2, [{ id, name: '甲店友人', gender: 'female' }], options);
  try {
    const { w } = f;
    const picker = () => f.card(1).querySelector('[data-participant-friend]');
    const noNames = () => assert.doesNotMatch(w.document.body.textContent, /甲店友人/);
    w.BusinessContext = { slug: 'shop-a', generation: 1, allows: () => true };
    await f.bootstrap();
    options.groupResponse = async () => { throw Error('offline'); };
    await assert.rejects(f.bootstrap(), /offline/);
    noNames();
    delete options.groupResponse;
    await f.bootstrap();
    assert.match(picker().textContent, /甲店友人/);
    w.BusinessContext.allows = feature => feature !== 'membership';
    w.dispatchEvent(new w.Event('business:features-changed'));
    noNames();
    await f.bootstrap();
    noNames();
    w.BusinessContext.allows = () => true;
    w.dispatchEvent(new w.Event('business:features-changed'));
    noNames();
    await f.bootstrap();
    picker().value = id;
    picker().dispatchEvent(new w.Event('change'));
    w.BusinessContext.slug = 'shop-b';
    w.BusinessContext.generation++;
    w.dispatchEvent(new w.Event('business:features-changed'));
    noNames();
    assert.ok(!w.BookingGroupUI.friendsSnapshot().includes(id));
    w.BusinessContext.slug = 'shop-a';
    w.BusinessContext.generation++;
    await f.bootstrap();
    assert.match(picker().textContent, /甲店友人/);
    w.dispatchEvent(new w.Event('member:access-ended'));
    noNames();
  } finally { f.dom.window.close(); }
});

test('AC-COMPANION-GENDER: optional friends never intercept the mandatory gender scroll target',async()=>{
  const friend='20000000-0000-4000-8000-000000000002';
  const f=await setup(2,3,[{id:friend,name:'合成同行好友',gender:'female'}]);
  try {
    f.card(1).querySelector('summary').click();
    const card=f.card(1),optional=card.querySelector('.participant-friend-field');
    assert.ok(optional);
    assert.match(optional.querySelector('small').textContent,/本人完成活動專屬技師服務/);
    assert.equal(optional.querySelector('select').required,false);
    const required=f.getMissingFields().find(row=>row.message?.includes('第二位')&&row.message?.includes('請選擇性別'));
    assert.ok(required,'ordinary companion must still supply gender');
    assert.equal(required.element.querySelector('select').required,true,'required scroll targets the actual gender, never optional friend');
    assert.notEqual(required.element,optional);
    const select=optional.querySelector('select');select.value=friend;
    select.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    assert.equal(f.getMissingFields().some(row=>row.message?.includes('第二位')&&row.message?.includes('請選擇性別')),false,
      'a valid linked friend with verified gender satisfies the same required field');
  } finally{f.dom.window.close();}
});

test('AC-COMPANION-GENDER-REFRESH: accepted friend gender refresh invalidates only incompatible technician',async()=>{
  const friend='20000000-0000-4000-8000-000000000002',serviceId='20000000-0000-4000-8000-000000000001';
  const companions=[{id:friend,name:'合成同行好友',gender:'male'}];
  const f=await setup(2,3,companions,{technicians:[
    {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
    {technicianId:'tech-2',name:'同行男技師',gender:'male',allowedServiceIds:[serviceId],isActive:true},
    {technicianId:'tech-3',name:'同行女技師',gender:'female',allowedServiceIds:[serviceId],isActive:true}],
    services:[{serviceId,title:'測試限性別服務',durationMinutes:60,priceAmount:800,isActive:true,femaleRequiresFemaleTechnician:true}]});
  try{
    f.card(1).querySelector('summary').click();
    const select=(selector,value)=>{const el=f.card(1).querySelector(selector);el.value=value;el.dispatchEvent(new f.w.Event('change',{bubbles:true}));};
    select('[data-participant-friend="1"]',friend);
    f.card(1).querySelector('.service-add-button').click();
    select('.participant-technician-field select','tech-2');
    assert.equal(f.card(1).querySelector('.participant-gender-field select').value,'male');
    assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'tech-2');
    assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1);
    companions[0]={...companions[0],gender:'female'};
    await f.bootstrap();
    const gender=f.card(1).querySelector('.participant-gender-field select');
    const staff=f.card(1).querySelector('.participant-technician-field select');
    assert.equal(gender.value,'female','fresh verified profile replaces the stale locked gender');
    assert.equal(gender.disabled,true);
    assert.equal(staff.value,'');
    assert.ok(![...staff.options].some(o=>o.value==='tech-2'));
    assert.ok([...staff.options].some(o=>o.value==='tech-3'));
    assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1,'service stays selected');
    assert.ok(f.notices.some(message=>message.includes('原先選擇的技師已移除')));
    select('.participant-technician-field select','tech-3');
    await f.bootstrap();
    assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'tech-3','same-gender refresh preserves eligible draft');
  }finally{f.dom.window.close();}
});

test('AC-001: other participants with no selected services show a small warning in their heading', async () => {
  const f = await setup();
  try {
    assert.equal(f.warning(0)?.hidden, true, 'No warning before any service is chosen');
    assert.equal(f.warning(1)?.hidden, true);
    f.w.dispatchEvent(new f.w.CustomEvent('booking:selection-changed', {
      detail: { items: [{ serviceId: '20000000-0000-4000-8000-000000000001', quantity: 1 }] },
    }));
    assert.equal(f.warning(0)?.hidden, true, 'Selected participant must not show warning');
    assert.equal(f.warning(1)?.hidden, false, 'Unselected second participant needs a warning');
    assert.equal(f.warning(1)?.textContent, '還未選擇預約項目');
    assert.ok(f.warning(1)?.closest('summary strong'), 'Warning must be beside the participant title');

    const secondGender = f.card(1).querySelector('.participant-gender-field select');
    secondGender.value = 'female';
    secondGender.dispatchEvent(new f.w.Event('change', { bubbles: true }));
    f.card(1).querySelector('.service-add-button').click();
    assert.equal(f.warning(1)?.hidden, true, 'Warning clears as soon as services are selected');
    f.card(1).querySelector('.selected-service-remove').click();
    assert.equal(f.warning(1)?.hidden, false, 'Warning returns when the last service is removed');

    f.w.dispatchEvent(new f.w.CustomEvent('booking:selection-changed', { detail: { items: [] } }));
    assert.equal(f.warning(0)?.hidden, true);
    assert.equal(f.warning(1)?.hidden, true, 'No warnings when no participant has started selecting');
  } finally {
    f.dom.window.close();
  }
});

test('AC-002: expanding another participant moves the beginning of its technician selection into view', async () => {
  const f = await setup();
  try {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(f.scrolls.length, 0, 'Render itself does not scroll unless user selects another participant');
    const card = f.card(1);
    assert.equal(card.open, false);
    const summary = card.querySelector('summary');
    summary.click();
    assert.equal(card.open, true);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(f.scrolls.length > 0, 'Expanding a participant must scroll to that participant');
    const last = f.scrolls.at(-1);
    assert.equal(last.element, summary, 'Keep the participant heading visible immediately above technician selection');
    assert.equal(last.options.block, 'start');
    assert.equal(f.card(0).open, false, 'The old participant collapses in single-open accordion');
    const beforeClose = f.scrolls.length;
    summary.click();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(f.scrolls.length, beforeClose, 'Clicking the already open participant must not scroll');
  } finally {
    f.dom.window.close();
  }
});

test('AC-003: a replaced participant card must not cause delayed scrolling', async () => {
  const f = await setup();
  try {
    const staleCard = f.card(1);
    staleCard.querySelector('summary').click();
    f.w.document.querySelector('.participant-add-button').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(staleCard.isConnected, false);
    assert.equal(f.scrolls.length, 1, 'Only the newly added participant may scroll');
    assert.equal(f.scrolls[0].element, f.card(2).querySelector('summary'), 'A replaced card cannot scroll');
  } finally {
    f.dom.window.close();
  }
});

test('AC-004: adding a person opens the new card and scrolls to its technician selector', async () => {
  const f = await setup(1);
  try {
    assert.equal(f.scrolls.length, 0, 'One-person bootstrap must not scroll');
    f.w.document.querySelector('.participant-add-button').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.card(1).open, true);
    assert.equal(f.card(0).open, false);
    assert.equal(f.scrolls.at(-1)?.element, f.card(1).querySelector('summary'));
    assert.equal(f.scrolls.at(-1)?.options?.block, 'start');
    assert.ok(f.card(1).querySelector('.participant-technician-field'));
  } finally {
    f.dom.window.close();
  }
});

test('AC-005: rapid accordion switching only scrolls the currently active participant', async () => {
  const f = await setup();
  try {
    const firstSummary = f.card(0).querySelector('summary');
    const secondSummary = f.card(1).querySelector('summary');
    secondSummary.click();
    firstSummary.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.card(0).open, true);
    assert.equal(f.card(1).open, false);
    assert.equal(f.scrolls.length, 1, 'Only the final active card may scroll');
    assert.equal(f.scrolls[0].element, firstSummary);
    assert.equal(f.scrolls[0].options.block, 'start');
  } finally {
    f.dom.window.close();
  }
});

test('AC-006: actions move beneath the last participant and respect the admin maximum', async () => {
  const f = await setup(1, 3);
  try {
    const root = f.w.document.getElementById('participantCardList');
    const actions = () => root.querySelector('.participant-count-actions');
    assert.equal(root.querySelectorAll('.participant-card').length, 1);
    assert.equal(root.querySelectorAll('.participant-add-button').length, 1);
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 0);
    assert.equal(actions().previousElementSibling, f.card(0));
    root.querySelector('.participant-add-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 2);
    assert.equal(actions().previousElementSibling, f.card(1));
    assert.equal(root.querySelectorAll('.participant-add-button').length, 1);
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 1);
    root.querySelector('.participant-add-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 3);
    assert.equal(actions().previousElementSibling, f.card(2));
    assert.equal(root.querySelector('.participant-add-button'), null, 'Never exceed configured maximum');
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 1);
    root.querySelector('.participant-remove-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 2);
    assert.ok(root.querySelector('.participant-add-button'), 'Add returns below the new final card');
  } finally {
    f.dom.window.close();
  }
});

test('AC-007: max one person shows no add/remove controls', async () => {
  const f = await setup(1, 1);
  try {
    assert.equal(f.w.document.querySelectorAll('.participant-card').length, 1);
    assert.equal(f.w.document.querySelector('.participant-add-button'), null);
    assert.equal(f.w.document.querySelector('.participant-remove-button'), null);
  } finally {
    f.dom.window.close();
  }
});


test('AC-571: selecting a restricted service after a male therapist prompts and filters to eligible female therapists', async () => {
  const serviceId = '20000000-0000-4000-8000-000000000071';
  const otherServiceId = '20000000-0000-4000-8000-000000000072';
  const maleId = '40000000-0000-4000-8000-000000000071';
  const femaleId = '40000000-0000-4000-8000-000000000072';
  const unqualifiedFemaleId = '40000000-0000-4000-8000-000000000073';
  const notices = [];
  const slotCalls = [];
  const dom = new JSDOM(`<!doctype html><html><body>
    <fieldset class="service-picker-fieldset"><legend>項目</legend></fieldset>
    <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset>
    <div id="selectionSummary" class="hidden"></div>
    <div id="formMessage" class="hidden"></div>
    <input id="bookingDate" value="">
  </body></html>`, {url:'https://booking.example.test/', runScripts:'outside-only'});
  const w = dom.window;
  const config = {supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'};
  w.matchMedia = () => ({matches:false});
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.BookingServiceTypeColor = {slot: () => 0};
  w.BookingSystem = {
    request: async (_cfg,_client,_token,action,payload) => {
      if (action === 'user.booking.group.bootstrap') {
        return {settings:{maxPartySize:2,requirePrimaryTechnician:false},serviceTypeRules:[
          {serviceType:'舒壓保養',femaleRequiresFemaleTechnician:true},
        ],technicians:[
          {technicianId:maleId,name:'男技師',gender:'male',allowedServiceIds:[serviceId],isActive:true},
          {technicianId:femaleId,name:'女技師',gender:'female',allowedServiceIds:[serviceId],isActive:true},
          {technicianId:unqualifiedFemaleId,name:'不能做此項目的女技師',gender:'female',allowedServiceIds:[otherServiceId],isActive:true},
        ],bookingGroups:{}};
      }
      if (action === 'user.booking.bootstrap') return {settings:{},bookings:[],services:[
        {serviceId,title:'測試舒緩課程',description:'__TYPE__:舒壓保養',serviceType:'舒壓保養',durationMinutes:60,priceAmount:800,isActive:true},
      ]};
      if (action === 'user.booking.group.slots') {
        slotCalls.push(payload);
        return {settings:{},slots:[],totalDurationMinutes:60,totalAmount:800};
      }
      throw Error('Unexpected action '+action);
    },
    clientError: (code,message) => Object.assign(new Error(message),{code}),
    showNotice: (message,meta) => notices.push({message,meta}),
    formatDate: date => date,
  };
  try {
    w.eval(source);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await w.BookingSystem.request(config,'member','token','user.booking.bootstrap');
    const card = () => w.document.querySelector('.participant-card[data-participant-index="0"]');
    const gender = () => card().querySelector('.participant-gender-field select');
    const technician = () => card().querySelector('.participant-technician-field select');
    const options = () => [...technician().options].map(option => option.value);

    // Without a restricted item, the member can choose the male therapist.
    gender().value = 'female';
    gender().dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.ok(options().includes(maleId));
    technician().value = maleId;
    technician().dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(technician().value,maleId);

    // When a restricted type is selected, clear the invalid assignment and
    // show only female therapists who can actually provide the service.
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{
      detail:{items:[{serviceId,quantity:1}]},
    }));
    assert.ok(notices.some(item => item.message.includes('原先選擇的技師已移除')));
    assert.equal(technician().value,'');
    assert.equal(technician().querySelector('option[value=""]')?.disabled, false);
    assert.equal(technician().querySelector('option[value=""]')?.textContent, '現場安排女技師');
    await w.BookingSystem.request(config,'member','token','user.booking.slots',{
      bookingDate:'2099-12-01',items:[{serviceId,quantity:1}],
    });
    assert.equal(slotCalls.length,1);
    assert.equal(slotCalls[0].participants[0].technicianId,null);
    assert.equal(slotCalls[0].participants[0].gender,'female');
    assert.ok(!options().includes(maleId),'Restricted female client must not see male therapist');
    assert.ok(!options().includes(unqualifiedFemaleId),'Female therapist lacking this service must be filtered');
    assert.ok(options().includes(femaleId),'Eligible female therapist must be available');

    technician().value = femaleId;
    technician().dispatchEvent(new w.Event('change',{bubbles:true}));
    await w.BookingSystem.request(config,'member','token','user.booking.slots',{
      bookingDate:'2099-12-01',items:[{serviceId,quantity:1}],
    });
    assert.equal(slotCalls.length,2);
    assert.equal(slotCalls[1].participants[0].technicianId,femaleId);
    assert.equal(slotCalls[1].participants[0].gender,'female');

    // The type setting is female-client-specific; male clients retain male
    // and qualified female therapist options.
    gender().value='male';
    gender().dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.ok(options().includes(maleId));
    assert.ok(options().includes(femaleId));
    assert.ok(!options().includes(unqualifiedFemaleId));

    // A previously empty technician choice must also be filtered immediately
    // when the member changes from an unrestricted to a restricted item.
    technician().value = '';
    technician().dispatchEvent(new w.Event('change',{bubbles:true}));
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[]}}));
    gender().value = 'female';
    gender().dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.ok(options().includes(maleId),'Unrestricted service selection shows male therapist');
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{
      detail:{items:[{serviceId,quantity:1}]},
    }));
    assert.ok(!options().includes(maleId),'Even without a previously selected therapist, the restricted type must immediately filter male options');
    assert.ok(options().includes(femaleId));
  } finally {
    w.close();
  }
});

test('AC-BOOKING-GENDER-GATE-ROUND2: a newly added participant cannot select technician or service before gender', async () => {
  const f = await setup();
  try {
    const person = () => f.card(1);
    const gender = () => person().querySelector('.participant-gender-field select');
    const technician = () => person().querySelector('.participant-technician-field select');
    const catalog = () => person().querySelector('.service-picker-fieldset');
    assert.equal(gender().value, '');
    assert.equal(technician().disabled, true, 'Technician is locked until sex is selected');
    assert.equal(catalog().disabled, true, 'Service picker must be locked too');
    gender().value = 'female';
    gender().dispatchEvent(new f.w.Event('change', { bubbles: true }));
    assert.equal(technician().disabled, false);
    assert.equal(catalog().disabled, false);
    assert.equal(f.card(0).querySelector('.participant-gender-field select').value, '', 'Other participants are unchanged');
  } finally { f.dom.window.close(); }
});

test('AC894-601: required primary belongs to the member in a group, not a companion',async()=>{
 const f=await setup(2,3,[],{technicians:[
  {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
  {technicianId:'tech-2',name:'其他技師',gender:'female',isActive:true}
 ]});
 try{
  const gender=f.card(0).querySelector('.participant-gender-field select');
  gender.value='female';gender.dispatchEvent(new f.w.Event('change',{bubbles:true}));
  const staff=f.card(0).querySelector('.participant-technician-field select');
  assert.equal(staff.value,'tech-1');assert.equal(staff.disabled,true);
  assert.ok(![...staff.options].some(o=>o.value==='tech-2'));
  assert.match(f.card(0).querySelector('summary strong').textContent,/本人/);
  assert.doesNotMatch(f.card(1).querySelector('summary strong').textContent,/本人/);
 }finally{f.dom.window.close();}
});

for(const allow of [true,false])test('AC894-602: female companion selecting restricted item switches to onsite only if allowed='+allow,async()=>{
 const normal='20000000-0000-4000-8000-000000000011',restricted='20000000-0000-4000-8000-000000000012';
 const f=await setup(2,3,[],{settings:{allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:allow},technicians:[
  {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
  {technicianId:'tech-2',name:'同行男技師',gender:'male',isActive:true},
  {technicianId:'tech-3',name:'同行女技師',gender:'female',isActive:true}
 ],services:[
  {serviceId:normal,title:'一般服務',durationMinutes:40,priceAmount:800,isActive:true},
  {serviceId:restricted,title:'限定服務',durationMinutes:60,priceAmount:900,isActive:true,femaleRequiresFemaleTechnician:true}
 ]});
 try{
  const w=f.w,date='2099-12-01';
  w.document.getElementById('bookingDate').value=date;
  w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-1','tech-2','tech-3'],selectedTechnicianIds:[]}}));
  const change=(i,selector,value)=>{const e=f.card(i).querySelector(selector);e.value=value;e.dispatchEvent(new w.Event('change',{bubbles:true}));};
  change(0,'.participant-gender-field select','female');
  change(1,'.participant-gender-field select','female');
  change(1,'.participant-technician-field select','tech-2');
  assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'tech-2');
  const button=[...f.card(1).querySelectorAll('.service-add-button')].find(b=>b.getAttribute('aria-label').includes('限定服務'));
  assert.ok(button);button.click();
  const staff=f.card(1).querySelector('.participant-technician-field select');
  assert.equal(staff.value,allow?'onsite':'');
  if(allow)assert.equal(staff.selectedOptions[0].textContent,'現場安排女技師');
  else assert.ok(![...staff.options].some(o=>o.value==='onsite'));
  assert.ok(![...staff.options].some(o=>o.value==='tech-2'));
  assert.equal(f.card(0).querySelector('.participant-technician-field select').value,'tech-1');
  assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1);
 }finally{f.dom.window.close();}
});

test('AC894-605: the female member sees only compatible items with a fixed male primary; individual exception remains selectable',async()=>{
 const normal='20000000-0000-4000-8000-000000000021',restricted='20000000-0000-4000-8000-000000000022';
 const options={technicians:[
  {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
  {technicianId:'tech-2',name:'其他女技師',gender:'female',isActive:true}
 ],services:[
  {serviceId:normal,title:'一般服務',durationMinutes:40,priceAmount:800,isActive:true},
  {serviceId:restricted,title:'限定服務',durationMinutes:60,priceAmount:900,isActive:true,femaleRequiresFemaleTechnician:true}
 ]};
 for(const required of [true,false]){
  const f=await setup(2,3,[],{...options,settings:{requirePrimaryTechnician:required,memberPrimaryOptional:!required}});
  try{
   const gender=f.card(0).querySelector('.participant-gender-field select');
   gender.value='female';gender.dispatchEvent(new f.w.Event('change',{bubbles:true}));
   const staff=f.card(0).querySelector('.participant-technician-field select');
   assert.equal(staff.disabled,required);
   assert.equal(f.w.BookingGroupUI.primaryTechnicianOffers(normal),true);
   if(required){
    assert.equal(staff.value,'tech-1');
    assert.equal(f.w.BookingGroupUI.primaryTechnicianOffers(restricted),false);
   }else{
    assert.ok([...staff.options].some(o=>o.value==='tech-2'));
    staff.value='tech-2';staff.dispatchEvent(new f.w.Event('change',{bubbles:true}));
    assert.equal(f.w.BookingGroupUI.primaryTechnicianOffers(restricted),true);
   }
  }finally{f.dom.window.close();}
 }
});

test('AC894-606: editing a legacy companion-primary booking changes only the draft and clears the duplicate assignment',async()=>{
 const serviceId='20000000-0000-4000-8000-000000000001';
 const group={partySize:2,participants:[{technicianId:'tech-2',gender:'male',items:[{serviceId,quantity:1}]},{technicianId:'tech-1',gender:'female',items:[{serviceId,quantity:1}]}]};
 const f=await setup(1,3,[],{bookingGroups:{'old-booking':group},technicians:[
  {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
  {technicianId:'tech-2',name:'其他技師',gender:'female',isActive:true}
 ]});
 try{
  const old=f.w.document.createElement('div');old.className='booking-item';old.dataset.bookingId='old-booking';
  old.innerHTML='<button>修改預約</button>';f.w.document.body.append(old);old.querySelector('button').click();
  assert.equal(f.card(0).querySelector('.participant-technician-field select').value,'tech-1');
  assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'');
  assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1,'companion services remain in the draft');
  assert.equal(group.participants[0].technicianId,'tech-2');assert.equal(group.participants[1].technicianId,'tech-1');
  assert.ok(f.notices.some(n=>String(n).includes('重新選擇')));
 }finally{f.dom.window.close();}
});

test('AC894-607: changing the member gender removes only incompatible fixed-primary draft items and retains the required primary',async()=>{
 const ordinary='20000000-0000-4000-8000-000000000031',restricted='20000000-0000-4000-8000-000000000032';
 const f=await setup(2,3,[],{technicians:[{technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},{technicianId:'tech-2',name:'同行女技師',gender:'female',isActive:true}],services:[
 {serviceId:ordinary,title:'一般服務',durationMinutes:30,priceAmount:100,isActive:true},
 {serviceId:restricted,title:'限定服務',durationMinutes:30,priceAmount:100,isActive:true,femaleRequiresFemaleTechnician:true}
 ]});
 try{
  const change=(i,sel,val)=>{const x=f.card(i).querySelector(sel);x.value=val;x.dispatchEvent(new f.w.Event('change',{bubbles:true}));};
  change(0,'.participant-gender-field select','male');
  change(1,'.participant-gender-field select','female');
  change(1,'.participant-technician-field select','tech-2');
  [...f.card(1).querySelectorAll('.service-add-button')].find(x=>x.getAttribute('aria-label').includes('一般服務')).click();
  let selected=[{serviceId:ordinary,quantity:1},{serviceId:restricted,quantity:1}];
  const changeItems=()=>f.w.dispatchEvent(new f.w.CustomEvent('booking:selection-changed',{detail:{items:selected}}));
  // The actual app consumes this existing event to reconcile its draft.
  const received=[];
  f.w.addEventListener('booking:primary-reassignment',e=>{
    received.push([...e.detail.allowedServiceIds]);selected=selected.filter(i=>e.detail.allowedServiceIds.includes(i.serviceId));changeItems();
  });
  changeItems();
  change(0,'.participant-gender-field select','female');
  assert.deepEqual(received,[[ordinary]]);
  assert.deepEqual(selected,[{serviceId:ordinary,quantity:1}]);
  assert.equal(f.card(0).querySelector('.participant-technician-field select').value,'tech-1');
  assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'tech-2');
  assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1);
  assert.ok(f.notices.some(n=>String(n).includes('服務')));
  // A stale external draft cannot request a slot or create with the
  // removed item. The production server still independently checks eligibility.
  const payload={items:[{serviceId:restricted,quantity:1}],bookingDate:'2099-03-01',startTime:'13:30'};
  const slots=await f.w.BookingSystem.request({},'member','fixture','user.booking.slots',payload);
  assert.equal(slots.slots.length,0);
  await assert.rejects(f.w.BookingSystem.request({},'member','fixture','user.booking.create',payload),{code:'BOOKING_TECHNICIAN_UNAVAILABLE'});
 }finally{f.dom.window.close();}
});

for(const allow of [true,false])test('AC894-608: explicitly checked male guest switches to legal female onsite without revealing unchecked staff; allow='+allow,async()=>{
 const normal='20000000-0000-4000-8000-000000000011',restricted='20000000-0000-4000-8000-000000000012';
 const f=await setup(2,3,[],{settings:{allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:allow},technicians:[
  {technicianId:'tech-1',name:'主要技師',gender:'male',isActive:true},
  {technicianId:'tech-2',name:'同行男技師',gender:'male',isActive:true},
  {technicianId:'tech-3',name:'同行女技師',gender:'female',isActive:true}
 ],services:[
  {serviceId:normal,title:'一般服務',durationMinutes:40,priceAmount:800,isActive:true},
  {serviceId:restricted,title:'限定服務',durationMinutes:60,priceAmount:900,isActive:true,femaleRequiresFemaleTechnician:true}
 ]});
 try{
  const w=f.w,date='2099-12-01';
  w.document.getElementById('bookingDate').value=date;
  w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-1','tech-2','tech-3'],selectedTechnicianIds:['tech-1','tech-2']}}));
  const change=(i,selector,value)=>{const e=f.card(i).querySelector(selector);e.value=value;e.dispatchEvent(new w.Event('change',{bubbles:true}));};
  change(0,'.participant-gender-field select','female');
  change(1,'.participant-gender-field select','female');
  change(1,'.participant-technician-field select','tech-2');
  assert.equal(f.card(1).querySelector('.participant-technician-field select').value,'tech-2');
  const button=[...f.card(1).querySelectorAll('.service-add-button')].find(b=>b.getAttribute('aria-label').includes('限定服務'));
  assert.ok(button);button.click();
  const staff=f.card(1).querySelector('.participant-technician-field select');
  assert.equal(staff.value,allow?'onsite':'');
  if(allow)assert.equal(staff.selectedOptions[0].textContent,'現場安排女技師');
  else assert.ok(![...staff.options].some(o=>o.value==='onsite'));
  assert.ok(![...staff.options].some(o=>o.value==='tech-2'));
  assert.ok(![...staff.options].some(o=>o.value==='tech-3'),'unchecked female name must not appear');
  assert.equal(f.card(0).querySelector('.participant-technician-field select').value,'tech-1');
  assert.equal(f.card(1).querySelectorAll('.selected-service-item').length,1);
  const before=f.calls.filter(c=>c.action==='user.booking.group.slots').length;
  await w.BookingSystem.request({},'member','fixture','user.booking.slots',{items:[{serviceId:normal,quantity:1}],bookingDate:date});
  const queries=f.calls.filter(c=>c.action==='user.booking.group.slots');
  assert.equal(queries.length,before+(allow?1:0));
  if(allow) {
   const sent=queries.at(-1).payload.participants;
   assert.equal(sent[0].technicianId,'tech-1');
   assert.equal(sent[1].technicianId,null);
   assert.equal(sent[1].gender,'female');
   assert.equal(sent[1].items[0].serviceId,restricted);
  }

 }finally{f.dom.window.close();}
});

test('AC505-041: actual group form keeps the second activity designation and limits named guest choices to the checked roster',async()=>{
 const normal='20000000-0000-4000-8000-000000000071',restricted='20000000-0000-4000-8000-000000000072';
 const f=await setup(2,3,[],{
  settings:{primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1','tech-2'],requirePrimaryTechnician:true,
   memberTechnicianRestricted:true,allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true},
  technicians:[
    {technicianId:'tech-1',name:'10號',gender:'male',isActive:true},
    {technicianId:'tech-2',name:'37號',gender:'female',isActive:true},
    {technicianId:'tech-3',name:'50號',gender:'female',isActive:true}
  ],
  services:[
    {serviceId:normal,title:'一般服務',durationMinutes:40,priceAmount:800,isActive:true},
    {serviceId:restricted,title:'限定服務',durationMinutes:60,priceAmount:900,isActive:true,femaleRequiresFemaleTechnician:true}
  ]
 });
 try{
  const w=f.w,date='2099-12-01';
  w.document.getElementById('bookingDate').value=date;
  w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-1','tech-2','tech-3'],selectedTechnicianIds:['tech-3']}}));
  const change=(i,selector,value)=>{const e=f.card(i).querySelector(selector);e.value=value;e.dispatchEvent(new w.Event('change',{bubbles:true}));};
  const staff=i=>f.card(i).querySelector('.participant-technician-field select');
  change(0,'.participant-gender-field select','female');
  assert.equal(staff(0).disabled,false);assert.equal(staff(0).value,'');
  assert.deepEqual([...staff(0).options].map(o=>o.value).filter(Boolean),['tech-1','tech-2']);
  w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:restricted,quantity:1}]}}));
  assert.deepEqual([...staff(0).options].map(o=>o.value).filter(Boolean),['tech-2']);
  change(0,'.participant-technician-field select','tech-2');
  change(1,'.participant-gender-field select','female');
  assert.deepEqual([...staff(1).options].map(o=>o.value).filter(Boolean),['tech-3']);
  change(1,'.participant-technician-field select','tech-3');
  [...f.card(1).querySelectorAll('.service-add-button')].find(b=>b.getAttribute('aria-label').includes('一般服務')).click();
  assert.equal(staff(0).value,'tech-2');
  await w.BookingSystem.request({},'member','fixture','user.booking.slots',{items:[{serviceId:restricted,quantity:1}],bookingDate:date});
  const query=f.calls.filter(c=>c.action==='user.booking.group.slots').at(-1);
  assert.ok(query);
  assert.deepEqual(Array.from(query.payload.participants,p=>p.technicianId),['tech-2','tech-3']);
 }finally{f.dom.window.close();}
});

test('AC505-044: optional first participant can review offers for the alternate designation and loses them on switching away', async () => {
  const f = await setup(1, 2, [], {
    settings: {primaryTechnicianIds:['tech-1','tech-2'], requirePrimaryTechnician:false, memberPrimaryOptional:true,
      allowMemberOnsiteGeneral:true, allowMemberOnsiteFemale:true},
    technicians: ['tech-1','tech-2','tech-3'].map((technicianId, index) => ({
      technicianId, name:['10號','37號','50號'][index], gender:'female', isActive:true,
    })),
  });
  try {
    const { w } = f;
    const date = '2099-12-01';
    const serviceId = '20000000-0000-4000-8000-000000000001';
    const ids = ['tech-1','tech-2','tech-3'];
    let offers;
    w.BookingBenefits = {setServiceContext(rows, size) {
      offers = {rows:Array.from(rows, row => ({...row})), size};
    }};
    w.document.getElementById('bookingDate').value = date;
    w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated', {
      detail:{date, technicianIds:ids, selectedTechnicianIds:ids},
    }));
    const change = (field, value) => {
      const el = f.card(0).querySelector('.participant-' + field + '-field select');
      el.value = value;
      assert.equal(el.value, value);
      el.dispatchEvent(new w.Event('change', {bubbles:true}));
    };
    change('gender','female');
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId, quantity:1}]}}));
    const before = f.calls.length;
    const rule = w.document.getElementById('primaryTechnicianRule');
    assert.match(rule.textContent, /其他開放技師/);
    assert.match(rule.textContent, /本人.*活動專屬技師.*優惠/);
    for (const [tech, eligible] of [['tech-2',true], ['tech-3',false], ['tech-1',true], ['tech-2',true]]) {
      change('technician', tech);
      assert.equal(w.BookingGroupUI.skipsBenefitReview(), !eligible, tech);
      assert.deepEqual(offers, {rows:eligible ? [{serviceId,amount:800}] : [], size:1}, tech);
    }
    assert.equal(f.calls.length, before, 'the client-side scope calculation needs no extra request');
  } finally { f.dom.window.close(); }
});

test('AC505-045: the unscoped total counts the fixed store service once but cannot enable a booking offer', async () => {
  const serviceId = '20000000-0000-4000-8000-000000000001';
  const storeId = '00000000-0000-4000-8000-000000000010';
  const services = [
    {serviceId, title:'一般服務', durationMinutes:40, priceAmount:800, isActive:true},
    {serviceId:storeId, title:'固定店內服務', durationMinutes:10, priceAmount:50, isActive:true},
  ];
  const settings = {primaryTechnicianId:'', primaryTechnicianIds:[], requirePrimaryTechnician:false};
  const f = await setup(1, 2, [], {services, settings});
  try {
    const { w } = f;
    let context;
    w.BookingBenefits = {setServiceContext(rows, size) {
      context = {rows:Array.from(rows, row => ({...row})), size};
    }};
    const select = items => w.dispatchEvent(new w.CustomEvent('booking:selection-changed', {detail:{items}}));
    const fixed = {serviceId:storeId, quantity:1};
    select([fixed]);
    assert.deepEqual(context, {rows:[], size:1}, 'no service selected');
    const calls = f.calls.length;
    select([{serviceId, quantity:2}, fixed]);
    assert.deepEqual(context, {rows:[{serviceId, amount:1600}, {serviceId:storeId, amount:50}], size:1});
    w.document.querySelector('.participant-add-button').click();
    const gender = f.card(1).querySelector('.participant-gender-field select');
    gender.value = 'female';
    gender.dispatchEvent(new w.Event('change', {bubbles:true}));
    const choices = f.card(1).querySelectorAll('.service-add-button');
    assert.equal(choices.length, 1);
    assert.match(choices[0].getAttribute('aria-label'), /一般服務/);
    choices[0].click();
    const combined = {serviceId, amount:2400};
    assert.deepEqual(context, {rows:[combined, {serviceId:storeId, amount:50}], size:2});
    assert.equal(w.BookingGroupUI.skipsBenefitReview(), true, 'AC448-012: price alone cannot establish eligibility');
    assert.equal(f.calls.length, calls, 'no extra lookup for the fixed price');

    services[1] = {...services[1], priceAmount:75};
    await f.bootstrap();
    assert.deepEqual(context, {rows:[combined, {serviceId:storeId, amount:75}], size:2});
    services.pop();
    await f.bootstrap();
    assert.deepEqual(context, {rows:[combined], size:2}, 'a missing store service clears the old price');
    services.push({serviceId:storeId, title:'固定店內服務', durationMinutes:10, priceAmount:50, isActive:true});
    settings.primaryTechnicianIds = ['tech-1'];
    settings.requirePrimaryTechnician = true;
    await f.bootstrap();
    assert.deepEqual(context, {rows:[{serviceId, amount:1600}], size:2}, 'an assigned scope excludes store and guest services');
  } finally { f.dom.window.close(); }
});

test('AC505-member-rule: first-person guidance follows current roster, service, selection and access', async () => {
  const serviceId = '20000000-0000-4000-8000-000000000001';
  const settings = {primaryTechnicianIds:['tech-1','tech-2'],requirePrimaryTechnician:true,
    allowMemberOnsiteGeneral:true,allowMemberOnsiteFemale:true};
  const f = await setup(1,2,[],{
    settings,
    technicians:[
      {technicianId:'tech-1',name:'10號',gender:'male',isActive:true},
      {technicianId:'tech-2',name:'37號',gender:'female',isActive:true},
      {technicianId:'tech-3',name:'50號',gender:'female',isActive:true},
    ],
    services:[{serviceId,title:'限定服務',durationMinutes:40,priceAmount:800,isActive:true,femaleRequiresFemaleTechnician:true}],
  });
  try {
    const { w } = f;
    const before = f.calls.length;
    const rule = w.document.getElementById('primaryTechnicianRule');
    const date = '2099-12-01';
    w.document.getElementById('bookingDate').value = date;
    const roster = (technicianIds, selectedTechnicianIds = []) =>
      w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds,selectedTechnicianIds}}));
    const both = ['tech-1','tech-2','tech-3'];
    const names = () => rule.textContent.match(/\d+號/g) || [];
    roster(both);
    assert.deepEqual(names(),['10號','37號']);
    roster(both,['tech-2']);
    assert.deepEqual(names(),['37號']);
    roster(null);
    assert.match(rule.textContent,/正在確認/);
    assert.deepEqual(names(),[]);
    assert.equal(rule.classList.contains('error'),false);
    roster(both);
    w.dispatchEvent(new w.CustomEvent('booking:member-loaded',{detail:{profile:{salutation:'ms'}}}));
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId,quantity:1}]}}));
    assert.deepEqual(names(),['37號']);
    roster(['tech-1','tech-3']);
    assert.match(rule.textContent,/沒有符合/);
    assert.equal(rule.classList.contains('error'),true);
    assert.deepEqual(names(),[]);
    roster(both);
    assert.deepEqual(names(),['37號']);
    assert.equal(rule.classList.contains('error'),false);
    assert.equal(f.calls.length,before,'guidance reuses the loaded roster');
    w.dispatchEvent(new w.Event('member:access-ended'));
    assert.deepEqual(names(),[]);
  } finally { f.dom.window.close(); }
});

test('AC505-member-empty: clearing designations removes stale badges and companion bonus guidance', async () => {
  const settings = {primaryTechnicianIds:['tech-1'], requirePrimaryTechnician:true};
  const friend = {id:'20000000-0000-4000-8000-000000000004',name:'同行好友',gender:'female'};
  const f = await setup(2,2,[friend],{settings,technicians:[{technicianId:'tech-1',name:'10號',isActive:true}]});
  try {
    const technician = () => f.card(0).querySelector('.participant-technician-field select');
    const friendHint = () => f.card(1).querySelector('.participant-friend-field small').textContent;
    assert.equal(technician().disabled,true);
    assert.equal(technician().value,'tech-1');
    assert.equal(technician().selectedOptions[0].textContent,'10號（活動專屬技師）');
    assert.match(friendHint(),/本人完成活動專屬技師服務/);
    settings.primaryTechnicianIds=[];
    await f.bootstrap();
    assert.equal(technician().querySelector('option[value="tech-1"]').textContent,'10號');
    assert.doesNotMatch(f.w.document.getElementById('primaryTechnicianRule').textContent,/10號|專屬技師/);
    assert.match(friendHint(),/未設定活動專屬技師.*不提供好友同行加贈時數/);
  } finally { f.dom.window.close(); }
});

test('AC448-POINT-05 qualified owner and selected friend get separately named summary; ordinary or revoked states clear it',async()=>{
 const svc='20000000-0000-4000-8000-000000000001',friend='20000000-0000-4000-8000-000000000009';
 const preview={enabled:true};
 const f=await setup(2,3,[{id:friend,name:'合成好友B',gender:'male'}],{
  rewardPreview:preview,
  settings:{primaryTechnicianIds:['tech-1','tech-2'],requirePrimaryTechnician:false},
  technicians:['tech-1','tech-2','tech-3'].map(technicianId=>({technicianId,name:technicianId,isActive:true,gender:'male'})),
  services:[{serviceId:svc,title:'足部服務',serviceType:'腳底',durationMinutes:60,priceAmount:800,isActive:true,countsTowardMembership:true}],
  rewards:[{serviceType:'腳底',pointCardId:'foot',pointCardTitle:'腳底集點卡',minutesPerPoint:60,rewardAvailable:true,rewardExpiresOn:null}]
 });
 try{
  const w=f.w,date='2099-12-01',summary=w.document.getElementById('bookingRewardSummary');
  w.document.getElementById('bookingDate').value=date;
  w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-1','tech-2','tech-3'],selectedTechnicianIds:['tech-1','tech-2','tech-3']}}));
  const change=(index,selector,value)=>{const select=f.card(index).querySelector(selector);assert.ok(select);select.value=value;select.dispatchEvent(new w.Event('change',{bubbles:true}));};
  change(0,'.participant-gender-field select','male');
  change(0,'.participant-technician-field select','tech-1');
  w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:svc,quantity:1}]}}));
  assert.ok(!summary.classList.contains('hidden'));assert.match(summary.textContent,/本人腳底集點卡 \+1 點/);
  change(1,'.participant-friend-field select',friend);
  change(1,'.participant-technician-field select','tech-2');
  f.card(1).querySelector('.service-add-button').click();
  assert.match(summary.textContent,/合成好友B腳底集點卡 \+1 點/);
  assert.equal(f.card(1).querySelector('.selected-service-item .booking-item-reward')?.textContent,'腳底集點卡 +1 點');
  await w.BookingSystem.request({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'},'member','fixture-token','user.booking.slots',{bookingDate:date,items:[{serviceId:svc,quantity:1}]});
  const scoped=f.calls.filter(call=>call.action==='user.booking.group.slots').at(-1);
  assert.equal(scoped.payload.participants.length,2);
  assert.ok(scoped.payload.participants.every(part=>!('friendMemberId'in part)),'even a linked guest never enters slot availability identity');
  change(1,'.participant-technician-field select','tech-3');
  assert.doesNotMatch(summary.textContent,/合成好友B/);
  change(0,'.participant-technician-field select','tech-2');
  assert.match(summary.textContent,/本人腳底集點卡 \+1 點/);
  preview.enabled=false;
  w.dispatchEvent(new w.Event('business:features-changed'));
  assert.ok(summary.classList.contains('hidden'));
  assert.equal(w.document.querySelectorAll('.booking-item-reward').length,0);
 }finally{f.dom.window.close();}
});

test('AC448-FRIEND-UI-01 actual owner quote names are grouped without companion identity and stale/date/revoked responses do not display',async()=>{
 const svc='20000000-0000-4000-8000-000000000001';
 const features={enabled:true,features:['points','membership','booking','calendar']};
 const queued=[];
 const f=await setup(1,3,[],{rewardPreview:features,slotResponse:payload=>new Promise((resolve,reject)=>queued.push({payload,resolve,reject})),
  settings:{primaryTechnicianIds:['tech-1'],requirePrimaryTechnician:false},
  technicians:[{technicianId:'tech-1',name:'專屬',isActive:true,gender:'male'},{technicianId:'tech-2',name:'普通',isActive:true,gender:'male'}],
  services:[{serviceId:svc,title:'服務',serviceType:'腳底',durationMinutes:60,isActive:true,priceAmount:800,countsTowardMembership:true}]
 });
 try{
  const w=f.w,summary=w.document.getElementById('bookingRewardSummary');
  const choose=(selector,value)=>{const e=f.card(0).querySelector(selector);assert.ok(e);e.value=value;e.dispatchEvent(new w.Event('change',{bubbles:true}));};
  const date=value=>{w.document.getElementById('bookingDate').value=value;w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date:value,technicianIds:['tech-1','tech-2'],selectedTechnicianIds:[]}}));};
  const quote=()=>w.BookingSystem.request({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'},'member','fixture-token','user.booking.slots',{bookingDate:w.document.getElementById('bookingDate').value,items:[{serviceId:svc,quantity:1}]});
  date('2099-12-01');choose('.participant-gender-field select','male');choose('.participant-technician-field select','tech-1');
  w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:svc,quantity:1}]}}));
  const first=quote();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.ok(queued.length>=1);
  const old=queued.at(-1);
  choose('.participant-technician-field select','tech-2');
  const fresh=quote();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.notEqual(queued.at(-1),old,'new actual quote must have a distinct pending reply');
  queued.at(-1).reject(Error('synthetic offline'));
  await assert.rejects(fresh,/offline/);
  old.resolve({slots:[],settings:{},ownerRewardPreview:{friendRewards:[{minutes:6,names:['舊回覆']}],activityMinutes:99}});await first;
  assert.ok(summary.classList.contains('hidden'));assert.doesNotMatch(summary.textContent,/舊回覆/);
  choose('.participant-technician-field select','tech-1');
  const current=quote();await new Promise(resolve=>setTimeout(resolve,0));
  const last=queued.at(-1);
  assert.notEqual(last,old);
  assert.ok(last.payload.participants.every(part=>!('friendMemberId'in part)),'availability never receives companion identities');
  last.resolve({slots:[],settings:{},ownerRewardPreview:{friendRewards:[{minutes:3,names:['好友甲','好友乙']},{minutes:6,names:['<img src=x>']},{minutes:0,names:['無獎勵']}],activityMinutes:12,activityPoints:[{pointCardTitle:'腳底卡',points:2},{pointCardTitle:'不顯示',points:0}]}});await current;
  assert.ok(!summary.classList.contains('hidden'));
  assert.match(summary.textContent,/回饋好友時數每人 \+3 分鐘（好友甲、好友乙）每人 \+6 分鐘（<img src=x>）/);
  assert.equal(summary.querySelector('img'),null);
  assert.match(summary.textContent,/會員活動服務時數 \+12 分鐘/);
  assert.match(summary.textContent,/會員活動額外獎勵：腳底卡 \+2 點/);
  assert.doesNotMatch(summary.textContent,/不顯示|99 分鐘/);
  assert.doesNotMatch(summary.textContent,/無獎勵/);
  features.enabled=false;w.dispatchEvent(new w.Event('business:features-changed'));
  assert.ok(summary.classList.contains('hidden'));
  features.enabled=true;w.dispatchEvent(new w.Event('business:features-changed'));
  assert.ok(summary.classList.contains('hidden'),'regrant cannot revive a previous preview');
  date('2099-12-02');
  assert.ok(summary.classList.contains('hidden'),'date change must remove previous preview');
  const next=quote();await new Promise(resolve=>setTimeout(resolve,0));
  const pending=queued.at(-1);
  assert.notEqual(pending,last);
  w.dispatchEvent(new w.Event('member:access-ended'));
  pending.resolve({slots:[],settings:{},ownerRewardPreview:{friendRewards:[{minutes:6,names:['撤權後舊回覆']}]}});await next;
  assert.ok(summary.classList.contains('hidden'));assert.doesNotMatch(summary.textContent,/撤權後舊回覆/);
 }finally{f.dom.window.close();}
});

test('AC448-COMPANION-UI-01 only selected accepted companions contribute once to owner aggregate; stale and unknown values disappear',async()=>{
 const svc='20000000-0000-4000-8000-000000000001';
 const b='20000000-0000-4000-8000-000000000006',c='20000000-0000-4000-8000-000000000007';
 const features={enabled:true,features:['membership','booking','points','calendar']};
 let companionMinutesByPosition=[5,5];
 const f=await setup(3,3,[{id:b,name:'合成甲',gender:'male'},{id:c,name:'合成乙',gender:'male'}],{
  rewardPreview:features,slotResponse:()=>({slots:[],settings:{},ownerRewardPreview:{companionRate:11,companionMinutesByPosition}}),
  settings:{primaryTechnicianIds:['tech-1'],requirePrimaryTechnician:false},
  technicians:['tech-1','tech-2','tech-3'].map(technicianId=>({technicianId,name:technicianId,isActive:true,gender:'male'})),
  services:[{serviceId:svc,title:'服務',serviceType:'腳底',durationMinutes:5,isActive:true,priceAmount:800,countsTowardMembership:true}]
 });
 try{
  const w=f.w,date='2099-12-01',summary=w.document.getElementById('bookingRewardSummary');
  w.document.getElementById('bookingDate').value=date;
  w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-1','tech-2','tech-3'],selectedTechnicianIds:['tech-1','tech-2','tech-3']}}));
  const change=(index,selector,value)=>{const select=f.card(index).querySelector(selector);assert.ok(select,selector);select.value=value;select.dispatchEvent(new w.Event('change',{bubbles:true}));};
  change(0,'.participant-gender-field select','male');
  change(0,'.participant-technician-field select','tech-1');
  w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId:svc,quantity:1}]}}));
  for(const [index,id,tech] of [[1,b,'tech-2'],[2,c,'tech-3']]){
    change(index,'.participant-friend-field select',id);
    change(index,'.participant-technician-field select',tech);
    f.card(index).querySelector('.service-add-button').click();
  }
  const quote=()=>w.BookingSystem.request({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'},'member','fixture-token','user.booking.slots',{bookingDate:date,items:[{serviceId:svc,quantity:1}]});
  await quote();
  assert.match(summary.textContent,/好友同行加贈時數 \+1 分鐘（本人）/,'aggregate floor, not per friend floor');
  const scoped=f.calls.filter(call=>call.action==='user.booking.group.slots').at(-1);
  assert.ok(scoped.payload.participants.every(part=>!('friendMemberId'in part)));
  change(2,'.participant-friend-field select','');
  assert.doesNotMatch(summary.textContent,/好友同行加贈時數/);
  change(2,'.participant-gender-field select','male');
  change(2,'.participant-technician-field select','tech-3');
  await quote();
  assert.doesNotMatch(summary.textContent,/好友同行加贈時數/,'guest does not earn owner bonus');
  change(2,'.participant-friend-field select',c);
  change(2,'.participant-technician-field select','tech-3');
  companionMinutesByPosition=[5,null];await quote();
  assert.doesNotMatch(summary.textContent,/好友同行加贈時數/,'unknown selected friend total cannot be promised');
  companionMinutesByPosition=[5,5];await quote();
  assert.match(summary.textContent,/好友同行加贈時數 \+1 分鐘（本人）/);
  features.enabled=false;w.dispatchEvent(new w.Event('business:features-changed'));
  assert.ok(summary.classList.contains('hidden'));
 }finally{f.dom.window.close();}
});

test('AC518: preferred choices follow date, service, gender and manual selection without restricting the roster',async()=>{
  const serviceId='20000000-0000-4000-8000-000000000001';
  const f=await setup(1,3,[],{
    settings:{requirePrimaryTechnician:false,primaryTechnicianIds:[],allowMemberOnsiteGeneral:true},
    technicians:[
      {technicianId:'a',name:'50',isActive:true,gender:'female'},
      {technicianId:'b',name:'10',isActive:true,gender:'female',preferred:true},
      {technicianId:'c',name:'37',isActive:true,gender:'male',preferred:true},
      {technicianId:'d',name:'99',isActive:true,gender:'female',preferred:true,allowedServiceIds:['other']},
      {technicianId:'x',name:'88',isActive:false,gender:'male',preferred:true}],
    services:[{serviceId,title:'指定項目',durationMinutes:30,isActive:true,serviceType:'restricted'},
      {serviceId:'other',title:'一般項目',durationMinutes:30,isActive:true,serviceType:'ordinary'}],
    serviceTypeRules:[{serviceType:'restricted',femaleRequiresFemaleTechnician:true}],
  });
  try {
    const {w}=f,date='2099-05-03';
    const field=()=>f.card(0).querySelector('.participant-technician-field select');
    const preferred=()=>[...field().querySelectorAll('optgroup[label="常預約技師"] option')].map(o=>o.value);
    assert.deepEqual(preferred(),[],'do not promote until the date roster confirms availability');
    const roster=ids=>w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:ids}}));
    w.document.getElementById('bookingDate').value=date;
    const gender=f.card(0).querySelector('.participant-gender-field select');
    gender.value='female';
    gender.dispatchEvent(new w.Event('change',{bubbles:true}));
    roster(['a','b','c']);
    assert.deepEqual(preferred(),['b','c']);
    assert.equal(field().value,'','preference must not assign an appointment');
    assert.ok(field().querySelector('option[value="onsite"]'));
    field().value='a';
    field().dispatchEvent(new w.Event('change',{bubbles:true}));
    roster(['a','b','d']);
    assert.equal(field().value,'a');
    w.dispatchEvent(new w.CustomEvent('booking:selection-changed',{detail:{items:[{serviceId,quantity:1}]}}));
    roster(['a','b','c','d']);
    assert.deepEqual(preferred(),['b']);
    assert.equal(field().value,'a');
    roster(['a','c','d']);
    assert.deepEqual(preferred(),[]);
    assert.equal(field().querySelector('optgroup'),null);
    assert.equal(field().value,'a');
    roster(null);
    assert.equal(field().querySelector('option[value="b"]'),null);
  } finally { f.dom.window.close(); }
});
