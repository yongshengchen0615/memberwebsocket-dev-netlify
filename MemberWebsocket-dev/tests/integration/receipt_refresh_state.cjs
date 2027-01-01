const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const pendingRows = [{ receiptId: 'receipt-a', status: 'awaiting_review', requestedBenefits: [{ title: '票券 A' }] }];

function fixture(request = async () => ({ submissions: pendingRows })) {
  const dom = new JSDOM(read('booking/index.html'), {
    url: 'https://example.test/booking/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const add = w.addEventListener.bind(w);
  w.addEventListener = (name, ...args) => {
    if (!['DOMContentLoaded', 'pageshow'].includes(name)) add(name, ...args);
  };
  let currentSession = { config: {}, idToken: 'fixture-a' };
  w.BookingSystem = { getSession: () => currentSession, request };
  w.BookingBenefits = { getItems: () => [] };
  w.eval(read('booking/booking-receipt.js'));
  w.eval(read('booking/booking-accessible.js'));
  const emit = (name, detail) => w.dispatchEvent(new w.CustomEvent(name, { detail }));
  const render = rows => emit('booking:receipts-updated', { submissions: rows });
  const member = id => emit('booking:member-loaded', { profile: { lineUserId: id } });
  member('member-a');
  return { dom, w, emit, render, member, setSession: value => { currentSession = value; } };
}

test('snapshot refresh preserves expanded receipts while updating their contents', () => {
  const f = fixture();
  try {
    f.render(pendingRows);
    f.w.document.querySelector('[data-receipt-id="receipt-a"]').open = true;
    f.render([{ ...pendingRows[0], requestedBenefits: [{ title: '最新票券' }] }]);
    const row = f.w.document.querySelector('[data-receipt-id="receipt-a"]');
    assert.equal(row.open, true);
    assert.match(row.textContent, /最新票券/);
    f.render([]);
    f.render(pendingRows);
    assert.equal(f.w.document.querySelector('[data-receipt-id="receipt-a"]').open, false);
  } finally { f.dom.window.close(); }
});

test('snapshot refresh retains keyboard focus on the selected tab and receipt summary', () => {
  const f = fixture();
  try {
    f.render(pendingRows);
    const doc = f.w.document;
    doc.querySelector('#snapshotHistoryTab-pending').focus();
    f.render(pendingRows);
    assert.equal(doc.activeElement.id, 'snapshotHistoryTab-pending');
    doc.querySelector('[data-receipt-id="receipt-a"] summary').focus();
    f.render(pendingRows);
    assert.equal(doc.activeElement, doc.querySelector('[data-receipt-id="receipt-a"] summary'));
    doc.querySelector('#bookingAccessibleToggle').focus();
    f.render(pendingRows);
    assert.equal(doc.activeElement.id, 'bookingAccessibleToggle', 'refresh must not steal outside focus');
  } finally { f.dom.window.close(); }
});

test('switching identity discards an old receipt response and permits a new read immediately', async () => {
  const deferred = [];
  const f = fixture((_config, _surface, token) => new Promise(resolve => deferred.push({ token, resolve })));
  const published = [];
  f.w.addEventListener('booking:receipts-updated', event => published.push(event.detail.submissions));
  try {
    const first = f.w.BookingReceipts.beginSnapshotMode({includeHistory:true});
    f.setSession({ config: {}, idToken: 'fixture-b' });
    f.member('member-b');
    const second = f.w.BookingReceipts.beginSnapshotMode({includeHistory:true});
    assert.equal(deferred.length, 2, 'old pending request must not block the new identity');
    deferred[0].resolve({ submissions: pendingRows });
    await first;
    assert.ok(published.every(rows => rows.length === 0), 'old member receipts must never be published');
    const active = f.w.BookingReceipts.refresh();
    assert.equal(deferred.length, 2, 'old finally must not release the new request lock');
    deferred[1].resolve({ snapshotLocationRequired:false, submissions: [{ receiptId: 'receipt-b', status: 'bound' }] });
    await Promise.all([second,active]);
    assert.equal(f.w.document.querySelectorAll('#bookingSnapshotHistory details').length, 1);
    assert.equal(f.w.document.querySelector('#bookingSnapshotHistory details').dataset.receiptId, 'receipt-b');
  } finally { f.dom.window.close(); }
});

test('access termination clears receipt controls and rejects late responses', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const published = [];
  f.w.addEventListener('booking:receipts-updated', event => published.push(event.detail.submissions));
  try {
    f.render(pendingRows);
    published.length = 0;
    const control = f.w.document.createElement('button');
    control.dataset.bookingReceiptControl = '1';
    f.w.document.getElementById('bookingList').append(control);
    const read = f.w.BookingReceipts.beginSnapshotMode({includeHistory:true});
    f.setSession(null);
    f.emit('member:access-ended', { code: 'SESSION_REVOKED' });
    assert.equal(f.w.document.querySelectorAll('[data-booking-receipt-control]').length, 0);
    assert.equal(f.w.document.getElementById('bookingSnapshotHistory').hidden, true);
    resolve({ submissions: pendingRows });
    await read;
    assert.ok(published.every(rows => rows.length === 0));
  } finally { f.dom.window.close(); }
});

test('an obsolete receipt failure does not replace the new identity status', async () => {
  let reject;
  const f = fixture(() => new Promise((_resolve, fail) => { reject = fail; }));
  let errors = 0;
  f.w.addEventListener('booking:receipt-load-error', () => { errors += 1; });
  try {
    const read = f.w.BookingReceipts.beginSnapshotMode({includeHistory:true});
    f.setSession({ config: {}, idToken: 'fixture-b' });
    f.member('member-b');
    reject(new Error('old request failed'));
    await read;
    assert.equal(errors, 0);
  } finally { f.dom.window.close(); }
});

test('refreshing the same member does not clear current receipts or duplicate an active read', async () => {
  let resolve;
  let calls = 0;
  const f = fixture(() => { calls += 1; return new Promise(done => { resolve = done; }); });
  try {
    f.render(pendingRows);
    const read = f.w.BookingReceipts.refresh();
    f.member('member-a');
    const duplicate = f.w.BookingReceipts.refresh();
    assert.equal(duplicate, read, 'an overlapping request reuses the existing promise');
    assert.equal(calls, 1);
    assert.equal(f.w.document.querySelectorAll('#bookingSnapshotHistory details').length, 1);
    resolve({ submissions: pendingRows });
    await read;
    f.w.document.querySelector('#bookingSnapshotHistory details').open = true;
    f.member('member-b');
    f.render(pendingRows);
    assert.equal(f.w.document.querySelector('#bookingSnapshotHistory details').open, false);
  } finally { f.dom.window.close(); }
});

test('collapsed history keeps existing actions outside the disclosure and preserves handlers', () => {
  const f = fixture();
  try {
    const { w } = f;
    w.BookingSystem.memberProfile = async () => ({});
    w.MembershipProgress = { render() {} };
    w.eval(read('booking/member-ui.js'));
    const card = w.document.createElement('article');
    card.className = 'booking-item status-confirmed';
    card.dataset.bookingId = 'booking-a';
    card.innerHTML = '<div class="booking-item-top">時間</div><p>明細</p><div class="member-booking-format-totals">總計</div><div class="booking-actions"><button type="button">取消預約</button></div>';
    let clicks = 0;
    card.querySelector('button').addEventListener('click', () => clicks++);
    w.document.getElementById('bookingList').append(card);
    w.BookingMemberUI.organizeBookingHistory();
    assert.equal(card.querySelector(':scope > details').open, false);
    const button = card.querySelector(':scope > .booking-actions button');
    assert.ok(button, 'existing action must remain outside the collapsed details');
    button.click();
    assert.equal(clicks, 1);
    assert.equal(card.querySelector(':scope > details').open, false);
    w.BookingMemberUI.organizeBookingHistory();
    assert.equal(card.querySelectorAll('.booking-actions button').length, 1);
    assert.ok(card.querySelector('details .booking-history-body p'));
  } finally { f.dom.window.close(); }
});

test('receipt shortcuts are removed when latest card status or receipt metadata no longer permits them', async () => {
  let rows = [{ bookingId: 'booking-a', updatedAt:'2026-12-24T00:00:00Z', canSubmitReceipt: true }];
  const f = fixture(async () => ({ bookings: rows }));
  try {
    const card = f.w.document.createElement('article');
    card.className = 'booking-item status-confirmed';
    card.dataset.bookingId = 'booking-a';
    f.w.document.getElementById('bookingList').append(card);
    await f.w.BookingReceipts.refresh();
    assert.equal(card.querySelectorAll(':scope > .booking-receipt-card-actions button').length, 1);
    await f.w.BookingReceipts.refresh();
    assert.equal(card.querySelectorAll(':scope > .booking-receipt-card-actions button').length, 1);
    const shortcut = card.querySelector(':scope > .booking-receipt-card-actions button');
    shortcut.click();
    assert.equal(f.w.document.getElementById('bookingReceiptModal').classList.contains('hidden'), false);
    assert.equal(f.w.document.getElementById('bookingReceiptSubmit').disabled, true, 'opening receipt control must not submit a write');
    f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown', {key:'Escape'}));
    assert.equal(f.w.document.getElementById('bookingReceiptModal').classList.contains('hidden'), true);
    card.className = 'booking-item status-no_show';
    shortcut.click();
    assert.equal(f.w.document.getElementById('bookingReceiptModal').classList.contains('hidden'), true, 'stale status cannot open camera');
    f.emit('booking:bookings-rendered', { recordsOnly: true });
    assert.equal(card.querySelectorAll('.booking-receipt-card-actions button').length, 0, 'cached positive metadata must not reintroduce a revoked operation');
    card.className = 'booking-item status-confirmed';
    f.emit('booking:bookings-rendered', { recordsOnly: true });
    assert.equal(card.querySelectorAll('.booking-receipt-card-actions button').length, 1);
    rows = [];
    await f.w.BookingReceipts.refresh();
    assert.equal(card.querySelectorAll('[data-booking-receipt-control]').length, 0, 'missing latest metadata must clear existing controls');
  } finally { f.dom.window.close(); }
});


test('my bookings: asynchronously refreshed receipt actions stay above complete details without disturbing summary focus or other actions', async () => {
  let rows = [
    { bookingId:'eligible', updatedAt:'2026-12-24T00:00:00Z', canSubmitReceipt:true, receipt:{status:'awaiting_review'} },
    { bookingId:'bound', updatedAt:'2026-12-24T00:00:00Z', canSubmitReceipt:false, receipt:{status:'bound'} },
    { bookingId:'no-show', updatedAt:'2026-12-24T00:00:00Z', canSubmitReceipt:true },
    { bookingId:'receipt-only', updatedAt:'2026-12-24T00:00:00Z', canSubmitReceipt:true },
  ];
  const f=fixture(async()=>({bookings:rows}));
  try {
    const {w}=f,doc=w.document;w.BookingSystem.memberProfile=async()=>({});w.MembershipProgress={render(){}};
    w.eval(read('booking/member-ui.js'));
    const list=doc.getElementById('bookingList');
    const card=(id,status,actions=false,visibleStatus=status)=>{
      const el=doc.createElement('article');el.className='booking-item status-'+status;el.dataset.bookingId=id;
      el.innerHTML='<div class="booking-item-top"><span>2026/12/24 09:00</span><span class="status-badge status-'+visibleStatus+'">'+(visibleStatus==='uncancellable'?'無法取消預約':status==='no_show'?'爽約':'已確認')+'</span></div><p>服務與票券明細 '+id+'</p><div class="member-booking-format-totals">60 分鐘</div>'+(actions?'<div class="booking-actions"><button type="button">修改預約</button><button type="button">取消預約</button></div>':'');
      list.append(el);return el;
    };
    const eligible=card('eligible','confirmed',true),bound=card('bound','confirmed'),noShow=card('no-show','no_show'),receiptOnly=card('receipt-only','confirmed',false,'uncancellable'),empty=card('empty','pending');
    let edit=0,cancel=0;const editButton=eligible.querySelector('.booking-actions button'),cancelButton=eligible.querySelector('.booking-actions button:last-child');
    editButton.addEventListener('click',()=>edit++);cancelButton.addEventListener('click',()=>cancel++);
    const organize=()=>w.BookingMemberUI.organizeBookingHistory();
    organize();const detail=el=>el.querySelector(':scope > details.booking-history-native');const body=el=>detail(el).querySelector('.booking-history-body');
    const order=el=>{
      assert.equal(el.lastElementChild,detail(el),'full native disclosure is after ALL shortcut rows');
      for(const row of el.querySelectorAll(':scope > .booking-actions'))assert.ok(row.compareDocumentPosition(detail(el)) & w.Node.DOCUMENT_POSITION_FOLLOWING,'each action precedes details');
      assert.equal(body(el).querySelectorAll('.booking-actions').length,0);
    };
    const summary=detail(eligible).querySelector('summary');summary.click();summary.focus();
    await w.BookingReceipts.refresh();
    order(eligible);order(bound);order(noShow);order(receiptOnly);order(empty);
    assert.equal(detail(eligible).open,true);assert.equal(doc.activeElement,summary);
    assert.equal(eligible.querySelectorAll(':scope > .booking-actions button').length,3);
    assert.ok(eligible.querySelector(':scope > .booking-receipt-card-actions button'));
    assert.match(body(eligible).textContent,/收據已送出/);assert.match(body(bound).textContent,/收據已確認/);
    assert.equal(noShow.querySelectorAll('button').length,0);assert.equal(noShow.querySelector('.status-badge').textContent,'爽約');
    assert.equal(empty.querySelectorAll('button').length,0);assert.equal(receiptOnly.querySelector('.status-badge').textContent,'無法取消預約');
    summary.click();assert.equal(detail(eligible).open,false);editButton.click();cancelButton.click();assert.equal(edit,1);assert.equal(cancel,1);assert.equal(detail(eligible).open,false);
    await w.BookingReceipts.refresh();order(eligible);assert.equal(eligible.querySelectorAll(':scope > .booking-receipt-card-actions button').length,1);
    const receiptButton=eligible.querySelector(':scope > .booking-receipt-card-actions button');receiptButton.click();
    assert.equal(doc.getElementById('bookingReceiptModal').classList.contains('hidden'),false);assert.equal(doc.getElementById('bookingReceiptSubmit').disabled,true);
    doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));assert.equal(detail(eligible).open,false);
    // Receipt metadata can also arrive before the accordion is created. Reusing the same render path must preserve order.
    const early=card('early','confirmed',true);rows.push({bookingId:'early',updatedAt:'2026-12-24T00:00:00Z',canSubmitReceipt:true});
    await w.BookingReceipts.refresh();organize();order(early);assert.equal(early.querySelectorAll(':scope > .booking-actions button').length,3);
    rows=[];await w.BookingReceipts.refresh();order(eligible);assert.equal(eligible.querySelectorAll(':scope > .booking-actions button').length,2);assert.equal(body(eligible).querySelectorAll('[data-booking-receipt-control]').length,0);
    f.emit('booking:member-loaded',{profile:{lineUserId:'member-b'}});f.emit('booking:bookings-rendered',{recordsOnly:true});
    assert.equal(doc.querySelectorAll('[data-booking-receipt-control]').length,0,'member change cannot retain a shortcut for the prior identity');
  } finally {f.dom.window.close();}
});

test('AC429-04: turning off booking receipt review removes only booking actions, including after late metadata',async()=>{
  let resolve;
  const rows=[{bookingId:'a',updatedAt:'v1',canSubmitReceipt:true,receipt:{status:'awaiting_review'}}];
  const f=fixture(()=>new Promise(done=>{resolve=done;}));
  try {
    const doc=f.w.document;
    const card=doc.createElement('article');
    card.className='booking-item status-confirmed';
    card.dataset.bookingId='a';
    doc.getElementById('bookingList').appendChild(card);
    const toggle=(enabled,edit=true)=>f.emit('booking:settings-updated',{settings:{bookingReceiptReviewEnabled:enabled,allowMemberBookingEdit:edit}});
    toggle(true,false);
    const pending=f.w.BookingReceipts.refresh();
    toggle(false);
    resolve({bookings:rows});
    await pending;
    assert.equal(card.querySelector('button'),null);
    assert.match(card.textContent,/等待管理端確認/);
    assert.doesNotMatch(card.textContent,/重新拍攝/);
    toggle(true,false);
    const action=card.querySelector('button');
    assert.match(action.textContent,/重新拍攝/);
    toggle(false);
    action.click();
    assert.equal(card.querySelector('button'),null);
    assert.equal(doc.querySelector('#bookingReceiptModal:not(.hidden)'),null);
    f.render(pendingRows);
    assert.ok(doc.querySelector('[data-receipt-id="receipt-a"]'),'independent snapshot history remains visible');
  }finally{f.dom.window.close();}
});
