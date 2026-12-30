const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../..');
const bookingId = '30000000-0000-4000-8000-000000000071';

test('two member notes remain isolated when collapsing, resizing, editing and cancelling', async () => {
  const dom = new JSDOM(`
    <main>
      <label>舊版整筆備註<textarea id="memberNote"></textarea></label>
      <fieldset class="service-picker-fieldset"><legend>項目</legend></fieldset>
      <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset>
    </main>
  `, { url: 'https://booking.example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  let bookingGroups = {};
  w.BookingSystem = {
    request: async (_config, _type, _token, action) => action === 'user.booking.group.bootstrap'
      ? { settings:{maxPartySize:2,requirePrimaryTechnician:false}, technicians:[],bookingGroups }
      : { bookings:[], settings:{}, services:[] },
    formatDate: date => date,
    clientError: (code, message) => Object.assign(new Error(message), { code }),
  };

  try {
    w.eval(fs.readFileSync(path.join(root, 'booking/group-booking.js'), 'utf8'));
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    await w.BookingSystem.request({supabaseUrl:'https://fixture.test',supabasePublishableKey:'test'},'member','fake-test-token','user.booking.bootstrap');

    assert.equal(w.document.getElementById('bookingPartySize'),null);
    assert.equal(w.document.getElementById('memberNote').closest('label').hidden, true);
    const addPerson = () => w.document.querySelector('.participant-add-button')?.click();
    const removePerson = () => w.document.querySelector('.participant-remove-button')?.click();
    addPerson();

    const notes = () => [...w.document.querySelectorAll('[data-participant-note]')];
    assert.equal(notes().length,2);
    notes()[0].value = '第一位需要安靜';
    notes()[0].dispatchEvent(new w.Event('input', { bubbles:true }));
    notes()[1].value = '第二位力道較輕';
    notes()[1].dispatchEvent(new w.Event('input', { bubbles:true }));
    assert.deepEqual([...w.BookingGroupUI.notesSnapshot()],['第一位需要安靜','第二位力道較輕']);

    w.document.querySelector('[data-participant-index="1"] summary').click();
    assert.equal(w.document.querySelector('[data-participant-index="0"]').open, false);
    assert.equal(w.document.querySelector('[data-participant-index="1"]').open, true);
    assert.equal(notes()[0].value,'第一位需要安靜');
    assert.equal(notes()[1].value,'第二位力道較輕');

    removePerson();
    assert.deepEqual([...w.BookingGroupUI.notesSnapshot()],['第一位需要安靜']);
    addPerson();
    assert.deepEqual([...w.BookingGroupUI.notesSnapshot()],['第一位需要安靜','']);

    bookingGroups = { [bookingId]: {partySize:2,participants:[
      {technicianId:'',memberNote:'已儲存的第一位',items:[]},
      {technicianId:'',memberNote:'已儲存的第二位',items:[]},
    ]}};
    await w.BookingSystem.request({supabaseUrl:'https://fixture.test',supabasePublishableKey:'test'},'member','fake-test-token','user.booking.bootstrap');
    const card = w.document.createElement('article');
    card.className='booking-item';
    card.dataset.bookingId=bookingId;
    const edit = w.document.createElement('button');
    edit.textContent='修改預約';
    card.append(edit);
    w.document.body.appendChild(card);
    edit.click();
    assert.deepEqual([...w.BookingGroupUI.notesSnapshot()],['已儲存的第一位','已儲存的第二位']);
    assert.equal(notes()[1].value,'已儲存的第二位');
    w.dispatchEvent(new w.Event('booking:created'));
    assert.deepEqual([...w.BookingGroupUI.notesSnapshot()],['']);
  } finally {
    w.close();
  }
});

test('accepted companion names are shown only for guest rows; duplicate selection and stale friend are handled', async () => {
  const dom = new JSDOM(`
    <main><label>舊版整筆備註<textarea id="memberNote"></textarea></label>
      <fieldset class="service-picker-fieldset"><legend>項目</legend></fieldset>
      <fieldset class="selected-service-fieldset"><legend>已選項目</legend></fieldset></main>`,
    { url:'https://booking.example.test/', runScripts:'outside-only',pretendToBeVisual:true });
  const w=dom.window;
  const f1='20000000-0000-4000-8000-000000000001',f2='20000000-0000-4000-8000-000000000002';
  let companions=[{id:f1,name:'測試朋友甲',gender:'female'},{id:f2,name:'測試朋友乙',gender:'male'}],groups={};
  w.BookingSystem={request:async(_config,_type,_token,action)=> action==='user.booking.group.bootstrap'
    ? {settings:{maxPartySize:3,requirePrimaryTechnician:false},technicians:[],companionFriends:companions,bookingGroups:groups}
    : {bookings:[],settings:{},services:[]},
    formatDate:date=>date,clientError:(code,message)=>Object.assign(new Error(message),{code})};
  try {
    w.eval(fs.readFileSync(path.join(root,'booking/group-booking.js'),'utf8'));
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    const bootstrap=()=>w.BookingSystem.request({supabaseUrl:'https://fixture.test',supabasePublishableKey:'test'},'member','fake-test-token','user.booking.bootstrap');
    await bootstrap();
    assert.equal(w.document.querySelector('[data-participant-friend="0"]'),null);
    w.document.querySelector('.participant-add-button').click();
    const pick=index=>w.document.querySelector('[data-participant-friend="'+index+'"]');
    assert.deepEqual([...pick(1).options].map(o=>o.textContent),['一般同行者','測試朋友甲','測試朋友乙']);
    pick(1).value=f1;pick(1).dispatchEvent(new w.Event('change',{bubbles:true}));
    w.document.querySelector('.participant-add-button').click();
    assert.deepEqual([...pick(2).options].map(o=>o.value),['',f2], 'an already assigned friend is absent, even as a disabled option');
    assert.equal(w.document.querySelector('[data-participant-index="1"] .participant-gender-field:not(.participant-friend-field) select').value,'female');
    assert.equal(w.document.querySelector('[data-participant-index="1"] .participant-gender-field:not(.participant-friend-field) select').disabled,true);
    assert.deepEqual([...w.BookingGroupUI.friendsSnapshot()],['',f1,'']);
    companions=[companions[1]];
    await bootstrap();
    assert.equal(pick(1).selectedOptions[0].textContent,'此好友目前不可選，請重新選擇');
    assert.equal(pick(1).selectedOptions[0].disabled,true);
    w.dispatchEvent(new w.Event('booking:created'));
    assert.deepEqual([...w.BookingGroupUI.friendsSnapshot()],['']);
  } finally {w.close();}
});
