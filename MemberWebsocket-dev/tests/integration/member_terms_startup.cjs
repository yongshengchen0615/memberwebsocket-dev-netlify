const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'member/index.html'), 'utf8');
const memberPhone = fs.readFileSync(path.join(root, 'member/member-phone.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'member/app.js'), 'utf8');
const profileExtension = fs.readFileSync(path.join(root, 'member/profile-extension.js'), 'utf8');
const terms = { id: 'terms-2', version: '2026-10-v2', title: '新版條款', summary: '請閱讀', body: '完整條款內容' };
const profile = { profileComplete: true, membershipRequired: false, joinedAt: '2026-01-01' };

// The 10/28 client OA/recommendation UI is intentionally rolled back to 10/27.
// Server-side friendship authorization remains covered by member_oa*.test.js.
test('RB-001: October 27 signup renders its original form without calling the newer OA endpoint',async()=>{
 const pending={lineUserId:'new-member',profileComplete:false,membershipRequired:true};
 const {dom,w,calls}=await start(false,{config:{memberFriendshipFlowEnabled:true},profile:pending,
  bootstrapResult:()=>({profile:pending,terms,memberOa:{required:true,configured:true,addFriendUrl:'https://line.me/R/ti/p/%40safe-oa'}}),
  oaCheck:()=>{throw new Error('The rolled-back client must not call the newer OA check');}
 });
 try {
  assert.equal(w.document.getElementById('profileForm').hidden,false);
  assert.equal(w.document.getElementById('memberOaJoin'),null);
  assert.equal(calls.filter(c=>c.action==='user.member.oa.check').length,0);
  assert.equal(calls.filter(c=>c.action==='user.member.profile.save').length,0);
  assert.match(w.document.getElementById('joinTermsBody').textContent,/完整條款/);
 }finally{dom.window.close();}
});

test('RB-002: rolled-back member page does not mount native OA or new invitation controls',async()=>{
 let requested=0;
 const pending={profileComplete:false,membershipRequired:true};
 const {dom,w}=await start(false,{config:{memberFriendshipFlowEnabled:true,memberInvitationsEnabled:true},profile:pending,
  liff:{isInClient:()=>true,getContext:()=>({viewType:'full'}),requestFriendship:async()=>requested++},
  bootstrapResult:()=>({profile:pending,terms,memberOa:{required:true,configured:false}})
 });
 try {
  assert.equal(w.document.getElementById('memberOaJoin'),null);
  assert.equal(requested,0);
  assert.equal(w.document.querySelector('script[src*="member-invitations.js"]'),null);
  assert.equal(w.document.getElementById('profileForm').hidden,false);
 }finally{dom.window.close();}
});

async function start(consentRequired, options = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.test/member/' });
  const currentProfile = options.profile || profile;
  const w = dom.window;
  await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }));
  const calls = [];
  let realtimeUpdate;
  w.MemberSystem = {
    bindDialogKeyboard() {},
    getSession:()=>({config:{business:'fixture-shop',...options.config},idToken:'fixture-token'}),
    loadConfig: async () => ({ brandName: 'Lumen Club', ...options.config }),
    signIn: options.signIn || (async () => 'fixture-token'),
    initials: () => '會',
    formatDate: (value) => value || '',
    subscribeRealtime: (_config,_surface,update) => { realtimeUpdate=update; return () => {}; },
    request: async (_config, _surface, _token, action, payload) => {
      calls.push({ action, payload });
      if (action === 'user.member.bootstrap') {
        const bootstrapCount = calls.filter((call) => call.action === 'user.member.bootstrap').length;
        if (typeof options.bootstrapResult === 'function') return options.bootstrapResult(bootstrapCount);
        return { profile: currentProfile, terms, consentRequired };
      }
      if (action === 'user.member.card.open' && options.cardOpenResult) return options.cardOpenResult();
      if (action === 'user.member.terms.accept') {
        if (typeof options.termsAcceptResult === 'function') return options.termsAcceptResult(payload);
        return { profile: currentProfile, terms };
      }
      if (action === 'user.member.profile.save') {
        if (typeof options.profileSaveResult === 'function') return options.profileSaveResult(payload);
        return { profile: { ...currentProfile, profileComplete: true, membershipRequired: false } };
      }
      if (action === 'user.member.card.open' && options.recordCardOpen) return { recorded: true };
      if (action === 'user.member.phone.send' && options.phoneSendResult) return options.phoneSendResult(payload);
      if (action === 'user.member.oa.check' && options.oaCheck) return options.oaCheck();
      throw new Error(`Unexpected action: ${action}`);
    },
  };
  w.MembershipProgress = { render() {} };
  if (options.asyncFeedback) w.AsyncActionFeedback = options.asyncFeedback;
  if (options.liff) w.liff = options.liff;
  w.eval(memberPhone);
  w.eval(fs.readFileSync(path.join(root,'member/profile-birthday-edit.js'),'utf8'));
  if (options.loadProfileExtension) w.eval(profileExtension);
  if(options.loadTour){
    Object.defineProperty(w.crypto,'subtle',{value:require('node:crypto').webcrypto.subtle});
    w.TextEncoder=TextEncoder;
    if(options.loadNativeMember){
      w.eval(fs.readFileSync(path.join(root,'member/profile-unified-edit.js'),'utf8'));
      w.eval(fs.readFileSync(path.join(root,'member/member-friends.js'),'utf8'));
    }
    w.eval(fs.readFileSync(path.join(root,'user-practice.js'),'utf8'));
    w.eval(fs.readFileSync(path.join(root,'user-tour.js'),'utf8'));
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  }
  if(options.loadNativeSignup)w.MemberNativeSignupTutorialEnabled=true;
  w.eval(app);
  w.dispatchEvent(new w.Event('DOMContentLoaded'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { dom, w, calls, update: () => realtimeUpdate() };
}

for (const first of ['LINE 簡介', '會員資料']) {
  test(`AC-001: member startup overlaps both reads but waits only for membership, with ${first} arriving first`, async () => {
    const lineProfile = Promise.withResolvers();
    const membership = Promise.withResolvers();
    const resolveLineProfile = () => lineProfile.resolve({ displayName: 'LINE 測試會員' });
    const resolveMembership = () => membership.resolve({ profile, terms });
    let lineRequests = 0;
    const { dom, w, calls } = await start(false, {
      liff: { getDecodedIDToken: () => ({ name: 'LINE 備援名稱' }), getProfile: () => { lineRequests++; return lineProfile.promise; } },
      bootstrapResult: () => membership.promise,
    });
    const get = (id) => w.document.getElementById(id);
    try {
      assert.equal(lineRequests, 1);
      assert.equal(calls.filter((call) => call.action === 'user.member.bootstrap').length, 1);
      assert.equal(get('loadingView').classList.contains('hidden'), false);
      assert.equal(get('memberView').classList.contains('hidden'), true);

      if (first === 'LINE 簡介') resolveLineProfile();
      else resolveMembership();
      await new Promise(setImmediate);
      if (first === 'LINE 簡介') {
        assert.equal(get('loadingView').classList.contains('hidden'), false);
        assert.equal(get('memberView').classList.contains('hidden'), true);
        assert.equal(calls.filter((call) => call.action === 'user.member.card.open').length, 0);
      } else {
        assert.equal(get('loadingView').classList.contains('hidden'), true);
        assert.equal(get('memberView').classList.contains('hidden'), false);
        assert.equal(get('memberName').textContent, 'LINE 備援名稱');
        assert.equal(calls.filter((call) => call.action === 'user.member.card.open').length, 1);
      }

      resolveLineProfile();
      resolveMembership();
      await new Promise(setImmediate);
      assert.equal(get('memberView').classList.contains('hidden'), false);
      assert.equal(get('memberName').textContent, 'LINE 測試會員');
      assert.equal(calls.filter((call) => call.action === 'user.member.card.open').length, 1);
    } finally { dom.window.close(); }
  });
}

test('AC-002: failed LINE profile read uses the decoded token name and opens the member card', async () => {
  const { dom, w, calls } = await start(false, { liff: {
    getDecodedIDToken: () => ({ name: 'LINE 備援名稱' }),
    getProfile: async () => { throw new Error('LINE profile unavailable'); },
  } });
  try {
    assert.equal(w.document.getElementById('memberView').classList.contains('hidden'), false);
    assert.equal(w.document.getElementById('memberName').textContent, 'LINE 備援名稱');
    assert.equal(calls.filter((call) => call.action === 'user.member.bootstrap').length, 1);
  } finally { dom.window.close(); }
});

test('AC-003: failed sign-in cannot start either member startup read', async () => {
  let lineRequests = 0;
  const { dom, w, calls } = await start(false, {
    signIn: async () => { throw new Error('登入遭拒'); },
    liff: { getProfile: async () => { lineRequests++; } },
  });
  try {
    assert.equal(w.document.getElementById('errorMessage').textContent, '登入遭拒');
    assert.equal(w.document.getElementById('memberView').classList.contains('hidden'), true);
    assert.equal(lineRequests, 0);
    assert.deepEqual(calls, []);
  } finally { dom.window.close(); }
});

test('AC-003: member authorization denial remains hidden even if the LINE profile later succeeds', async () => {
  const lineProfile = Promise.withResolvers();
  const { dom, w, calls } = await start(false, {
    liff: { getProfile: () => lineProfile.promise },
    bootstrapResult: () => { throw new Error('會員資料存取遭拒'); },
  });
  const get = (id) => w.document.getElementById(id);
  try {
    assert.equal(get('errorMessage').textContent, '會員資料存取遭拒');
    assert.equal(get('memberView').classList.contains('hidden'), true);
    lineProfile.resolve({ displayName: '不得顯示的 LINE 名稱' });
    await new Promise(setImmediate);
    assert.equal(get('memberView').classList.contains('hidden'), true);
    assert.equal(get('errorView').classList.contains('hidden'), false);
    assert.deepEqual(calls.map((call) => call.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('member page initializes and shows the latest terms to members who must reconsent', async () => {
  const { dom, w, calls } = await start(true);
  try {
    const get = (id) => w.document.getElementById(id);
    assert.equal(get('termsRenewView').classList.contains('hidden'), false);
    assert.equal(get('memberView').classList.contains('hidden'), true);
    assert.equal(calls.filter(call=>call.action==='user.member.card.open').length,0);
    assert.match(get('renewTermsSummary').textContent, /2026-10-v2/);
    assert.equal(get('renewTermsBody').textContent, '完整條款內容');

    get('renewTermsForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    assert.match(get('renewTermsMessage').textContent, /請閱讀並同意/);
    assert.equal(calls.filter((call) => call.action === 'user.member.terms.accept').length, 0);

    get('renewTermsAccepted').checked = true;
    get('renewTermsForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call=>call.action==='user.member.terms.accept'))), {
      action: 'user.member.terms.accept',
      payload: { termsId: 'terms-2', termsVersion: '2026-10-v2', accepted: true },
    });
    assert.equal(get('memberView').classList.contains('hidden'), false);
    assert.equal(calls.filter(call=>call.action==='user.member.card.open').length,1);
  } finally { dom.window.close(); }
});

test('reconsent preflight refreshes changed terms without silently accepting them', async () => {
  const latestTerms = {
    id: 'terms-3',
    version: '2026-11-v3',
    title: '最新條款',
    summary: '條款再次更新',
    body: '最新完整條款內容',
  };
  const { dom, w, calls } = await start(true, {
    bootstrapResult: (count) => count === 1
      ? { profile, terms, consentRequired: true }
      : { profile, terms: latestTerms, consentRequired: true },
    termsAcceptResult: () => ({ profile, terms: latestTerms, consentRequired: false }),
  });
  try {
    const get = (id) => w.document.getElementById(id);
    get('renewTermsAccepted').checked = true;
    get('renewTermsForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(calls.filter((call) => call.action === 'user.member.terms.accept').length, 0);
    assert.match(get('renewTermsSummary').textContent, /2026-11-v3/);
    assert.equal(get('renewTermsAccepted').checked, false);
    assert.match(get('renewTermsMessage').textContent, /已載入最新版本/);

    get('renewTermsAccepted').checked = true;
    get('renewTermsForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    const accepts = calls.filter((call) => call.action === 'user.member.terms.accept');
    assert.equal(accepts.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(accepts[0].payload)), {
      termsId: 'terms-3',
      termsVersion: '2026-11-v3',
      accepted: true,
    });
    assert.equal(get('memberView').classList.contains('hidden'), false);
  } finally { dom.window.close(); }
});

test('pending member verifies the latest terms when checking consent before registration', async () => {
  const pendingProfile = { profileComplete: false, membershipRequired: true, joinedAt: '' };
  const latestTerms = {
    id: 'terms-3',
    version: '2026-11-v3',
    title: '最新條款',
    summary: '最新摘要',
    body: '最新完整條款',
  };
  const { dom, w, calls } = await start(true, {
    profile: pendingProfile,
    bootstrapResult: (count) => count === 1
      ? { profile: pendingProfile, terms, consentRequired: true }
      : { profile: pendingProfile, terms: latestTerms, consentRequired: true },
  });
  try {
    const get = (id) => w.document.getElementById(id);
    get('joinTermsAccepted').checked = true;
    get('joinTermsAccepted').dispatchEvent(new w.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.match(get('joinTermsSummary').textContent, /2026-11-v3/);
    assert.equal(get('joinTermsAccepted').checked, false);
    assert.match(get('profileFormMessage').textContent, /重新閱讀後再次勾選/);
    assert.equal(calls.filter((call) => call.action === 'user.member.profile.save').length, 0);
  } finally { dom.window.close(); }
});

test('pending member submits terms through canonical app flow even with profile extension loaded', async () => {
  const pendingProfile = { profileComplete: false, membershipRequired: true, joinedAt: '' };
  const joinedProfile = { profileComplete: true, membershipRequired: false, joinedAt: '2026-09-29' };
  const { dom, w, calls } = await start(true, {
    profile: pendingProfile,
    loadProfileExtension: true,
    bootstrapResult: () => ({ profile: pendingProfile, terms, consentRequired: true }),
    profileSaveResult: () => ({ profile: joinedProfile }),
  });
  try {
    const get = (id) => w.document.getElementById(id);
    get('profileSurname').value = '林';
    get('profileSalutation').value = 'mr';
    get('profileBirthday').value = '1990-01-01';
    get('profilePhone').value = '0912-345-678';

    get('joinTermsAccepted').checked = true;
    get('joinTermsAccepted').dispatchEvent(new w.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(get('joinTermsAccepted').checked, true);

    get('profileForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));

    const saves = calls.filter((call) => call.action === 'user.member.profile.save');
    assert.equal(saves.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(saves[0].payload)), {
      birthday: '01-01',
      phone: '+886912345678',
      surname: '林',
      salutation: 'mr',
      termsId: 'terms-2',
      termsVersion: '2026-10-v2',
      accepted: true,
    });
    assert.equal(get('memberView').classList.contains('hidden'), false);
    assert.equal(get('profileSetupView').classList.contains('hidden'), true);
  } finally { dom.window.close(); }
});

test('member page initializes without showing the reconsent view when consent is current', async () => {
  const { dom, w } = await start(false);
  try {
    assert.equal(w.document.getElementById('memberView').classList.contains('hidden'), false);
    assert.equal(w.document.getElementById('termsRenewView').classList.contains('hidden'), true);
  } finally { dom.window.close(); }
});

test('realtime member view transitions keep the actual manual tutorial reachable without reload',async()=>{
 const current={...profile,lineUserId:'tour-member'};
 let next={profile:current,terms,consentRequired:false};
 const {dom,w,calls,update}=await start(false,{profile:current,bootstrapResult:()=>next,loadTour:true,loadNativeMember:true});
 const doc=w.document;const get=id=>doc.getElementById(id);
 const open=(view)=>{
  const launcher=get(view).querySelector('[data-user-tour-open]')||get('openMemberTour');
  launcher.click();
  assert.equal(Boolean(get('app').inert),false,view+' original page remains usable');
  assert.equal(get('memberPractice').hidden,true,view+' no replacement form');
  assert.equal(doc.querySelector('#memberTourTopics'),null);
  if(view==='memberView'){
   const notice=get('nativePagePracticeNotice');assert.ok(notice,view+' native entry');
   assert.equal(get('memberTourDialog').classList.contains('hidden'),true);
   assert.ok(!get('editAllProfileButton').disabled);
   get('editAllProfileButton').click();
   assert.equal(get('allProfileEditModal').classList.contains('hidden'),false);
   assert.match(get('allProfileEditMessage').textContent,/教學模式/);
   get('closeAllProfileEditButton').click();
   notice.querySelector('button').click();
   assert.equal(get('nativePagePracticeNotice'),null);
  }else{
   assert.equal(get('memberTourDialog').classList.contains('hidden'),false,view);
   assert.equal(get('memberTourDialog').getAttribute('role'),'region');
   const accepted=view==='termsRenewView'?get('renewTermsAccepted'):get('joinTermsAccepted');
   assert.ok(accepted,view+' original confirmation control');
   assert.equal(accepted.checked,false);
   get('memberTourDismiss').click();
   assert.equal(get('memberTourDialog').classList.contains('hidden'),true);
  }
 };
 try{
  open('memberView');
  next={profile:current,terms,consentRequired:true};await update();
  open('termsRenewView');
  next={profile:current,terms,consentRequired:false};await update();
  open('memberView');
  next={profile:{...current,profileComplete:false,membershipRequired:true},terms,consentRequired:false};await update();
  open('profileSetupView');
  assert.equal(calls.filter(c=>c.action==='user.member.terms.accept'||c.action==='user.member.profile.save').length,0);
 }finally{dom.window.close()}
});

for (const moveHint of [false,true]) test('AC961 signup invalid practice exit preserves only original descriptions, move hint='+moveHint,async()=>{
 const profile={lineUserId:'DEMO-SIGNUP-GUIDE-CLEANUP',profileComplete:false,membershipRequired:true};
 const {dom,w,calls}=await start(false,{profile,loadTour:true,loadNativeSignup:true,bootstrapResult:()=>({profile,terms,phoneVerificationRequired:true})});
 try {
  const d=w.document,el=id=>d.getElementById(id),surname=el('profileSurname');
  await new Promise(resolve=>setTimeout(resolve,25));
  surname.setAttribute('aria-describedby','profileFormMessage');
  surname.value='草稿';
  el('profileSetupView').querySelector('[data-user-tour-open]').click();
  // A premature form submit cannot reach the underlying handler. The active
  // surname field still reports its own guided validation on Enter.
  const premature=new w.Event('submit',{bubbles:true,cancelable:true});
  el('profileForm').dispatchEvent(premature);
  assert.equal(premature.defaultPrevented,true);
  assert.equal(el('profileInlineValidation'),null);
  surname.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  assert.equal(surname.getAttribute('aria-describedby'),'profileFormMessage memberTourDescription profileInlineValidation');
  assert.equal(surname.getAttribute('aria-invalid'),'true');
  if (moveHint) {
   el('profileBirthdayPickerButton').click();
   assert.equal(el('profileBirthdayMonth').dataset.nativePracticeTarget,'true');
   assert.equal(surname.getAttribute('aria-describedby'),'profileFormMessage profileInlineValidation');
  }
  el('memberTourDismiss').click();
  assert.equal(surname.getAttribute('aria-describedby'),'profileFormMessage');
  assert.equal(surname.hasAttribute('aria-invalid'),false);
  assert.equal(surname.value,'草稿');
  assert.equal(d.querySelector('[aria-describedby~="memberTourDescription"]:not(#memberTourDialog),[data-native-practice-target],#profileInlineValidation'),null);
  assert.deepEqual(calls.filter(call=>call.action!=='user.member.bootstrap'),[]);
 } finally {dom.window.close();}
});

test('R3 native signup practice uses original birthday, phone, terms and submit without real SMS or profile save', async()=>{
 const pending={lineUserId:'DEMO-NATIVE-SIGNUP',profileComplete:false,membershipRequired:true};
 const {dom,w,calls}=await start(false,{profile:pending,loadTour:true,loadNativeSignup:true,bootstrapResult:()=>({profile:pending,terms,phoneVerificationRequired:true})});
 const d=w.document,get=id=>d.getElementById(id),tick=()=>new Promise(resolve=>setTimeout(resolve,25));
 const target=()=>Array.from(d.querySelectorAll('[data-native-practice-target]'),el=>el.id);
 try{
  await tick();get('profileSurname').value='未送草稿';get('profileSalutation').value='ms';get('profilePhone').value='0912-345-678';get('profileBirthday').value='1990-01-01';
  const original=['profileSurname','profileSalutation','profileBirthday','profileCountryCode','profilePhone','profilePhoneCode'].map(id=>get(id).value);
  const beforeWrites=calls.filter(c=>c.action!=='user.member.bootstrap').length;
  get('profileSetupView').querySelector('[data-user-tour-open]').click();
  assert.deepEqual(target(),['profileSurname']);
  assert.equal(Boolean(get('app').inert),false,'native form remains usable');assert.equal(get('memberPractice').hidden,true,'no replacement form');assert.equal(get('memberTourDialog').getAttribute('role'),'region');assert.equal(get('memberTourDialog').classList.contains('hidden'),false);
  get('profileForm').requestSubmit();await tick();assert.equal(get('profileSetupView').classList.contains('hidden'),false,'incomplete fields may not finish practice');
  get('profileSurname').value='練習';get('profileSurname').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.deepEqual(target(),['profileSalutation']);
  get('profileSalutation').value='mr';get('profileSalutation').dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.deepEqual(target(),['profilePhone']);
  assert.match(get('memberTourDescription').textContent,/生日可留白/);
  get('profileBirthdayPickerButton').click();assert.equal(get('profileBirthdayPickerModal').classList.contains('hidden'),false,'original picker opened');
  assert.deepEqual(target(),['profileBirthdayMonth']);
  assert.equal(get('profileBirthdayDay').disabled,true);
  assert.equal(get('confirmProfileBirthdayPicker').disabled,false,'empty birthday allowed');
  for(const [id,value,next] of [['profileBirthdayMonth','02','profileBirthdayDay'],['profileBirthdayDay','03','confirmProfileBirthdayPicker']]){
    get(id).value=value;
    get(id).dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.deepEqual(target(),[next]);
    assert.equal(get('confirmProfileBirthdayPicker').disabled,id==='profileBirthdayMonth');
  }
  get('confirmProfileBirthdayPicker').click();assert.equal(get('profileBirthday').value,'02-03');
  assert.deepEqual(target(),['profilePhone']);
  get('profileCountryCode').value='+886';get('profilePhone').value='0912000000';get('profilePhone').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.deepEqual(target(),['profilePhoneSendCodeButton']);
  get('profilePhoneSendCodeButton').click();await tick();assert.match(get('profilePhoneVerificationMessage').textContent,/模擬/);
  assert.deepEqual(target(),['profilePhoneCode']);
  get('profilePhoneCode').value='000000';get('profilePhoneCode').dispatchEvent(new w.Event('input',{bubbles:true}));
  get('joinTermsAccepted').checked=true;get('joinTermsAccepted').dispatchEvent(new w.Event('change',{bubbles:true}));await tick();
  get('profileForm').requestSubmit();await tick();assert.doesNotMatch(get('memberTourTitle').textContent,/模擬加入完成/,'wrong practice OTP must not finish');
  get('profilePhoneCode').value='123456';get('profilePhoneCode').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.deepEqual(target(),['saveProfileButton']);get('profileForm').requestSubmit();await tick();
  assert.match(get('memberTourTitle').textContent,/模擬加入完成/);get('profileForm').requestSubmit();await tick();
  assert.equal(calls.filter(c=>c.action!=='user.member.bootstrap').length,beforeWrites,'no real SMS, profile or notification calls');
  assert.equal(get('memberView').classList.contains('hidden'),true,'no real join or navigation');
  assert.deepEqual(target(),['memberTourDismiss']);
  get('memberTourDismiss').click();assert.deepEqual(target(),[]);
  assert.deepEqual(['profileSurname','profileSalutation','profileBirthday','profileCountryCode','profilePhone','profilePhoneCode'].map(id=>get(id).value),original);
  assert.equal(get('profileSetupView').classList.contains('hidden'),false);assert.equal(get('memberTourDialog').classList.contains('hidden'),true);
 }finally{dom.window.close();}
});

test('R3 native renewed terms practice exercises original checkbox and confirmation without recording consent',async()=>{
 const member={lineUserId:'DEMO-NATIVE-TERMS',profileComplete:true,membershipRequired:false};
 const {dom,w,calls}=await start(true,{profile:member,loadTour:true,loadNativeSignup:true,bootstrapResult:()=>({profile:member,terms,consentRequired:true})});
 const d=w.document,get=id=>d.getElementById(id),tick=()=>new Promise(resolve=>setTimeout(resolve,25));
 const target=()=>Array.from(d.querySelectorAll('[data-native-practice-target]'),el=>el.id);
 try{
  await tick();const original=get('renewTermsAccepted').checked;get('termsRenewView').querySelector('[data-user-tour-open]').click();
  assert.deepEqual(target(),['renewTermsAccepted']);
  assert.equal(Boolean(get('app').inert),false);assert.equal(get('memberPractice').hidden,true);assert.equal(get('memberTourDialog').getAttribute('role'),'region');assert.equal(get('memberTourDialog').classList.contains('hidden'),false);
  get('renewTermsForm').requestSubmit();await tick();assert.doesNotMatch(get('memberTourTitle').textContent,/模擬同意完成/);
  get('renewTermsAccepted').checked=true;get('renewTermsAccepted').dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.deepEqual(target(),['renewTermsButton']);get('renewTermsForm').requestSubmit();await tick();
  assert.match(get('memberTourTitle').textContent,/模擬同意完成/);assert.equal(calls.filter(c=>c.action==='user.member.terms.accept').length,0);assert.equal(get('memberView').classList.contains('hidden'),true);
  assert.deepEqual(target(),['memberTourDismiss']);
  get('memberTourDismiss').click();assert.deepEqual(target(),[]);
  assert.equal(get('renewTermsAccepted').checked,original);assert.equal(get('termsRenewView').classList.contains('hidden'),false);
 }finally{dom.window.close();}
});

test('AC898-008: actual enrollment page prevents an unavailable SMS region, normalizes a legal phone, and preserves cooldown',{timeout:5000},async()=>{
 const completed=Promise.withResolvers();
 const asyncFeedback={begin(label){if(label==='正在發送手機驗證碼…')return ()=>completed.resolve();return ()=>{};}};
 const pending={profileComplete:false,membershipRequired:true,phoneVerificationCountryCodes:['+886','+86','+852','+65','+60']};
 const {dom,w,calls}=await start(false,{profile:pending,loadProfileExtension:true,
  bootstrapResult:()=>({profile:pending,terms,phoneVerificationRequired:true}),
  phoneSendResult:()=>({sent:true,retryAfterSeconds:120}),asyncFeedback});
 const get=id=>w.document.getElementById(id);
 const send=get('profilePhoneSendCodeButton');
 const choose=(code,value)=>{get('profileCountryCode').value=code;get('profileCountryCode').dispatchEvent(new w.Event('change',{bubbles:true}));
  get('profilePhone').value=value;get('profilePhone').dispatchEvent(new w.Event('input',{bubbles:true}));};
 try{
  assert.deepEqual(Array.from(get('profileCountryCode').options,o=>o.value),['+886','+86','+852','+853','+65','+60']);
  assert.match(get('profileCountryCode').querySelector('option[value="+853"]').textContent,/未開放簡訊/);
  choose('+853','61234567');send.click();
  assert.match(get('profilePhoneVerificationMessage').textContent,/尚未開放/);
  choose('+886','+819012345678');send.click();
  assert.match(get('profilePhoneVerificationMessage').textContent,/尚未開放/);
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,0);
  choose('+60','011-12345678');send.click();
  await completed.promise;
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').at(-1).payload.phone,'+601112345678');
  assert.match(get('profilePhoneVerificationMessage').textContent,/驗證碼已發送/);
  get('profilePhoneCode').value='123456';choose('+65','81234567');
  assert.equal(get('profilePhoneCode').value,'');
  assert.equal(send.disabled,true);
  send.click();
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,1);
 }finally{dom.window.close();}
});

test('AC444-001 first missing signup field returns focus and highlights its entire group without a write',async()=>{
 const pending={profileComplete:false,membershipRequired:true};
 const {dom,w,calls}=await start(false,{profile:pending});
 try{
  const el=id=>w.document.getElementById(id);
  const form=el('profileForm'),scrolls=[];
  w.HTMLElement.prototype.scrollIntoView=function(){scrolls.push(this)};
  const submit=()=>form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const change=(id,value)=>{const f=el(id);f.value=value;f.dispatchEvent(new w.Event('input',{bubbles:true}));f.dispatchEvent(new w.Event('change',{bubbles:true}));};
  const expectError=(id,groupClass,pattern)=>{
   const field=el(id);
   assert.equal(w.document.activeElement,field);
   assert.equal(field.getAttribute('aria-invalid'),'true');
   assert.ok(field.closest(groupClass).classList.contains('join-field-invalid'));
   const message=el('profileInlineValidation');
   assert.ok(field.closest(groupClass).contains(message));
   assert.match(message.textContent,pattern);
   assert.ok(field.getAttribute('aria-describedby').split(/\s+/).includes(message.id));
   assert.equal(calls.filter(c=>c.action==='user.member.profile.save').length,0);
   assert.equal(scrolls.at(-1),field.closest(groupClass));
  };
  submit();expectError('profileSurname','.profile-field',/姓氏/);
  change('profileSurname','王');assert.notEqual(el('profileSurname').getAttribute('aria-invalid'),'true');
  submit();expectError('profileSalutation','.profile-field',/稱謂/);
  change('profileSalutation','mr');submit();expectError('profilePhone','.profile-field',/電話號碼/);
  change('profileBirthday','02-30');submit();expectError('profileBirthdayPickerButton','.profile-field',/生日/);
  assert.ok(el('profileBirthdayPickerButton').getAttribute('aria-describedby').includes('profileBirthdayHint'));
  change('profileBirthday','1990-01-15');submit();expectError('profilePhone','.profile-field',/電話號碼/);
  change('profilePhone','0912345678');submit();expectError('joinTermsAccepted','.terms-box',/同意會員條款/);
  assert.equal(form.querySelectorAll('.join-field-invalid').length,1);
 }finally{dom.window.close();}
});

test('AC444-002 OTP signup focuses the usable action or phone when cooldown disables it',async()=>{
 const pending={profileComplete:false,membershipRequired:true};
 const {dom,w,calls}=await start(false,{profile:pending,bootstrapResult:()=>({profile:pending,terms,phoneVerificationRequired:true})});
 try{
  const el=id=>w.document.getElementById(id);
  el('profileSurname').value='王';el('profileSalutation').value='mr';el('profileBirthday').value='1990-01-15';el('profilePhone').value='0912345678';
  const submit=()=>el('profileForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  submit();
  assert.equal(w.document.activeElement,el('profilePhoneSendCodeButton'));
  assert.match(el('profileInlineValidation').textContent,/先發送/);
  el('profilePhoneSendCodeButton').disabled=true;
  submit();
  assert.equal(w.document.activeElement,el('profilePhone'));
  assert.equal(el('profilePhone').getAttribute('aria-invalid'),'true');
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send'||c.action==='user.member.profile.save').length,0);
 }finally{dom.window.close();}
});

const legacyMember = { ...profile, lineUserId:'first-member', phone:'+819012345678', phoneVerified:true,
  phoneVerificationRequired:true, surname:'陳', salutation:'mr', birthday:'05-12' };
const otherMember = { ...profile, lineUserId:'next-member', phone:'+886912345678', surname:'李', salutation:'ms' };
async function startProfileEdit(t, options = {}) {
  const fixture = await start(false, { profile:legacyMember, loadTour:true, loadNativeMember:true, loadProfileExtension:true, recordCardOpen:true, ...options });
  const {w, dom} = fixture, get = id => w.document.getElementById(id);
  t.after(() => dom.window.close());
  const open = async () => { get('editAllProfileButton').click(); await new Promise(setImmediate); };
  const submit = () => get('allProfileEditForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  const ready = profile => w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile}}));
  return {...fixture,get,open,submit,ready};
}

function assertProfileCleared(get) {
  assert.equal(get('allProfileStoredPhone').textContent,'');
  assert.ok(get('allProfileLegacyContact').classList.contains('hidden'));
  for (const id of ['Surname','Salutation','BirthdayMonth','BirthdayDay','Phone','Reason','OtpCode']) {
    assert.equal(get('allProfile'+id).value,'',id);
  }
  assert.ok(get('saveAllProfileEditButton').disabled);
}

for (const mode of ['realtime','no phone','timeout']) test('AC457-009: switching member clears the previous draft before bootstrap, '+mode,async t=>{
  const next = {...otherMember,phone:mode==='no phone'?'':otherMember.phone};
  const pending = Promise.withResolvers();
  const {w,get,open,calls,update,submit} = await startProfileEdit(t,{
    bootstrapResult:n=>n<3?{profile:legacyMember,terms}:mode==='realtime'&&n===3?{profile:next,terms}:pending.promise
  });
  await open();
  assert.equal(get('allProfileStoredPhone').textContent,legacyMember.phone);
  get('allProfileReason').value='舊會員的修改草稿';
  get('cancelAllProfileEditButton').click();
  if (mode==='realtime') await update();
  else w.dispatchEvent(new w.CustomEvent('member-profile-updated',{detail:{profile:next}}));
  assert.equal(get('phoneEditInput').value,next.phone?'0912345678':'');
  get('editAllProfileButton').click();
  assert.ok(!get('allProfileEditModal').classList.contains('hidden'));
  assertProfileCleared(get);
  submit();
  if(mode==='timeout') pending.reject(new Error('讀取逾時'));
  else pending.resolve({profile:next,terms});
  await new Promise(setImmediate);
  if(mode==='timeout') assertProfileCleared(get);
  else {
    assert.equal(get('allProfileSurname').value,next.surname);
    assert.equal(get('allProfilePhone').value,next.phone?'0912345678':'');
    assert.equal(get('allProfileStoredPhone').textContent,'');
  }
  assert.ok(calls.every(c=>['user.member.bootstrap','user.member.card.open'].includes(c.action)));
});

for (const otp of [false,true]) test('AC457-013: same member keeps the latest contact after realtime refresh, SMS '+otp, async t=>{
  let latest = {...legacyMember,phoneVerificationRequired:otp};
  const {get,open,update,calls,submit} = await startProfileEdit(t,{
    bootstrapResult:()=>({profile:latest,terms,phoneVerificationRequired:otp})
  });
  await open();
  get('allProfileSurname').value='王';
  get('allProfileReason').value='僅更新本人姓氏';
  latest = {...latest,phone:'+447700900123'};
  await update();
  assert.equal(get('memberPhone').textContent,latest.phone);
  assert.equal(get('allProfileStoredPhone').textContent,latest.phone);
  assert.equal(get('allProfileSurname').value,'王');
  submit();
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,0);
  assert.equal(calls.find(c=>c.action==='user.member.profile.save')?.payload.phone,latest.phone);
});

for (const mode of ['member','access ended','shop','revoked']) test('AC457-010: invalidate an open draft on '+mode, async t=>{
  const {w,get,open,ready,submit,calls} = await startProfileEdit(t);
  await open();
  get('allProfileSurname').value='王';
  get('allProfileReason').value='僅更新本人姓氏';
  ready({...legacyMember});
  assert.equal(get('allProfileSurname').value,'王');
  assert.equal(get('allProfileStoredPhone').textContent,legacyMember.phone);
  if(mode==='member') ready(otherMember);
  if(mode==='access ended') w.dispatchEvent(new w.Event('member:access-ended'));
  if(mode==='shop') w.BusinessContext={slug:'new-shop',generation:1};
  if(mode==='revoked') w.dispatchEvent(new w.CustomEvent('business:features-changed',{detail:{features:{membership:false}}}));
  submit();
  assert.ok(calls.every(c=>['user.member.bootstrap','user.member.card.open'].includes(c.action)));
  assertProfileCleared(get);
  assert.ok(get('allProfileEditModal').classList.contains('hidden'));
});

test('AC457-011: an earlier bootstrap cannot restore or unlock a later editor',async t=>{
  const old = Promise.withResolvers(), fresh = Promise.withResolvers();
  const {get,open,ready} = await startProfileEdit(t,{
    bootstrapResult:n=>n===1?{profile:legacyMember,terms}:n===2?old.promise:fresh.promise
  });
  await open();
  ready(otherMember);
  await open();
  old.resolve({profile:legacyMember});
  await new Promise(setImmediate);
  assertProfileCleared(get);
  fresh.resolve({profile:otherMember});
  await new Promise(setImmediate);
  assert.equal(get('allProfileSurname').value,otherMember.surname);
  assert.equal(get('saveAllProfileEditButton').disabled,false);
});

for (const mode of ['retain','reopen','failure']) test('AC457-012: cancelled OTP cannot reactivate on same number after '+mode,async t=>{
  const pending = Promise.withResolvers();
  const {w,get,open,calls,submit} = await startProfileEdit(t,{phoneSendResult:()=>pending.promise});
  const enter = () => {
    get('allProfileChangePhone').click();
    get('allProfilePhone').value='0912234567';
    get('allProfilePhone').dispatchEvent(new w.Event('input',{bubbles:true}));
  };
  await open();
  enter();
  get('allProfileSendCodeButton').click();
  if(mode==='reopen'){get('cancelAllProfileEditButton').click();await open();}
  else get('allProfileChangePhone').click();
  enter();
  if(mode==='failure') pending.reject(Object.assign(new Error('過時的失敗'),{code:'PHONE_VERIFY_COOLDOWN',details:{retryAfterSeconds:120}}));
  else pending.resolve({sent:true,retryAfterSeconds:120});
  await new Promise(setImmediate);
  assert.equal(get('allProfileOtpMessage').textContent,'');
  assert.equal(get('allProfileEditMessage').textContent,'');
  assert.ok(w.MemberPhone.smsCooldownRemaining()>0);
  get('allProfileOtpCode').value='123456';
  get('allProfileReason').value='修改本人聯絡電話';
  submit();
  assert.match(get('allProfileEditMessage').textContent,/簡訊驗證/);
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,1);
  assert.equal(calls.filter(c=>c.action==='user.member.profile.save').length,0);
});

async function startRegionalPractice(required = true, codes = ['+886', '+86', '+852', '+853', '+65', '+60']) {
  const pending = { lineUserId: 'DEMO-NATIVE-REGIONS', profileComplete: false, membershipRequired: true, phoneVerificationCountryCodes: codes };
  const fixture = await start(false, {
    profile: pending, loadProfileExtension: true, loadTour: true, loadNativeSignup: true,
    bootstrapResult: () => ({ profile: pending, terms, phoneVerificationRequired: required }),
  });
  const { w } = fixture, get = id => w.document.getElementById(id);
  const enter = (id, value) => {
    const field = get(id);
    field.value = value;
    field.dispatchEvent(new w.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const open = (withBirthday = true) => {
    get('profileSetupView').querySelector('[data-user-tour-open]').click();
    assert.equal(get('memberTourDialog').getAttribute('role'), 'region');
    assert.equal(get('memberPractice').hidden, true);
    enter('profileSurname', '練習');
    enter('profileSalutation', 'mr');
    if (!withBirthday) return;
    get('profileBirthdayPickerButton').click();
    enter('profileBirthdayMonth', '02');
    enter('profileBirthdayDay', '03');
    get('confirmProfileBirthdayPicker').click();
    assert.equal(get('profileBirthday').value, '02-03');
  };
  return { ...fixture, get, enter, open };
}

test('AC467-007: native signup practice can skip a birthday without bypassing terms or sending real requests', async () => {
  const { dom, calls, get, enter, open } = await startRegionalPractice(false);
  try {
    open(false);
    assert.equal(get('profileBirthday').value, '');
    assert.equal(get('profilePhone').dataset.nativePracticeTarget, 'true');
    enter('profilePhone', '0912000000');
    get('profileForm').requestSubmit();
    assert.doesNotMatch(get('memberTourTitle').textContent, /模擬加入完成/);
    get('joinTermsAccepted').click();
    get('profileForm').requestSubmit();
    assert.match(get('memberTourTitle').textContent, /模擬加入完成/);
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-REGION-001: signup practice only simulates enabled mobile regions and clears codes on a number change', async () => {
  const { dom, w, calls, get, enter, open } = await startRegionalPractice();
  try {
    enter('profileCountryCode', '+852');
    enter('profilePhone', '65671234');
    enter('profilePhoneCode', '678901');
    open();
    const send = get('profilePhoneSendCodeButton'), hint = get('profilePhoneVerificationMessage');
    assert.deepEqual(Array.from(get('profileCountryCode').options, o=>o.value), ['+886','+86','+852','+853','+65','+60']);
    assert.doesNotMatch(get('profileCountryCode').textContent, /未開放簡訊/);
    for (const [code, number, error] of [['+886', '+819012345678', /尚未開放/], ['+886', '0223456789', /手機號碼/]]) {
      enter('profileCountryCode', code);
      enter('profilePhone', number);
      send.click();
      assert.match(hint.textContent, error);
      assert.doesNotMatch(hint.textContent, /模擬簡訊已發送|123456/);
      assert.doesNotMatch(get('memberTourTitle').textContent, /輸入練習驗證碼/);
      get('profileForm').requestSubmit();
      assert.doesNotMatch(get('memberTourTitle').textContent, /模擬加入完成/);
    }
    for (const [code, number] of [['+886', '0912000000'], ['+86', '13812345678'], ['+852', '61234567'], ['+853', '61234567'], ['+60', '011-12345678'], ['+65', '81234567']]) {
      enter('profileCountryCode', code);
      enter('profilePhone', number);
      assert.equal(get('profilePhoneCode').value, '');
      send.click();
      assert.match(hint.textContent, /模擬簡訊已發送/);
      enter('profilePhoneCode', '123456');
    }
    get('joinTermsAccepted').click();
    get('profileForm').requestSubmit();
    assert.match(get('memberTourTitle').textContent, /模擬加入完成/);
    get('memberTourDismiss').click();
    assert.equal(get('profileCountryCode').value, '+852');
    assert.equal(get('profilePhone').value, '65671234');
    assert.equal(get('profilePhoneCode').value, '678901');
    assert.equal(w.MemberPhone.smsCooldownRemaining(), 0);
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-REGION-002: signup practice offers a local example and uses a separate button state during the real countdown', async () => {
  const { dom, w, calls, get, enter, open } = await startRegionalPractice(true, ['+60']);
  try {
    const send = get('profilePhoneSendCodeButton');
    let now = 100000;
    w.Date.now = () => now;
    w.MemberPhone.rememberSmsCooldown(120);
    enter('profileCountryCode', '+60');
    assert.equal(send.disabled, true);
    open();
    assert.match(get('memberTourDescription').textContent, /01[0-9]{8,9}/);
    assert.equal(send.disabled, false);
    enter('profilePhone', '01112345678');
    send.click();
    assert.match(get('profilePhoneVerificationMessage').textContent, /模擬簡訊已發送/);
    now += 30000;
    get('memberTourDismiss').click();
    assert.equal(w.MemberPhone.smsCooldownRemaining(), 90);
    assert.equal(send.disabled, true);
    assert.match(send.textContent, /01:30/);
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-REGION-003: enrollment without SMS still accepts existing valid contact formats in practice', async () => {
  const { dom, calls, get, enter, open } = await startRegionalPractice(false, []);
  try {
    open();
    enter('profileCountryCode', '+886');
    enter('profilePhone', '0223456789');
    get('joinTermsAccepted').click();
    get('profileForm').requestSubmit();
    assert.match(get('memberTourTitle').textContent, /模擬加入完成/);
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-REGION-005: a merchant without any SMS region cannot finish required verification even after a direct submit', async () => {
  const { dom, calls, get, enter, open } = await startRegionalPractice(true, []);
  try {
    open();
    assert.match(get('memberTourDescription').textContent, /沒有開放簡訊/);
    enter('profileCountryCode', '+886');
    enter('profilePhone', '0912000000');
    get('profilePhoneSendCodeButton').click();
    assert.match(get('profilePhoneVerificationMessage').textContent, /尚未開放/);
    enter('profilePhoneCode', '123456');
    get('joinTermsAccepted').click();
    get('profileForm').requestSubmit();
    assert.doesNotMatch(get('memberTourTitle').textContent, /模擬加入完成/);
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

for (const required of [true, false]) test('R3-SCOPE-001: switching merchants discards signup practice and stops stale writes; SMS=' + required, async () => {
  const { dom, w, calls, get, enter, open } = await startRegionalPractice(required);
  try {
    open();
    enter('profilePhone', '0912000000');
    if (required) get('profilePhoneSendCodeButton').click();
    enter('profilePhoneCode', '123456');
    get('joinTermsAccepted').click();
    w.BusinessContext = {slug: 'demo-b', generation: 2, allows: () => true};
    w.dispatchEvent(new w.Event('business:features-changed'));
    get('profilePhoneSendCodeButton').click();
    get('profileForm').requestSubmit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
    assert.equal(get('memberTourDialog').classList.contains('hidden'), true);
    assert.equal(get('errorView').classList.contains('hidden'), false);
    for (const id of ['profileSurname','profileBirthday','profilePhone','profilePhoneCode']) assert.equal(get(id).value, '', id);
    assert.equal(get('joinTermsAccepted').checked, false);
    assert.doesNotMatch(get('profilePhoneSendCodeButton').textContent, /模擬/);
    enter('profilePhone', '0912000000');
    get('profilePhoneSendCodeButton').dispatchEvent(new w.Event('click'));
    get('joinTermsAccepted').click();
    get('profileForm').requestSubmit();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

for (const renewal of [false, true]) test('R3-SCOPE-002: realtime terms change cannot reuse pre-practice acceptance; renewal=' + renewal, async () => {
  let current = terms;
  const member = {lineUserId:'DEMO-NATIVE-TERMS', profileComplete:renewal, membershipRequired:!renewal};
  const { dom, w, calls, update } = await start(renewal, {
    profile:member, loadTour:true, loadNativeSignup:true,
    bootstrapResult:()=>({profile:member,terms:current,consentRequired:renewal}),
  });
  const get = id => w.document.getElementById(id);
  try {
    const checkbox = get(renewal ? 'renewTermsAccepted' : 'joinTermsAccepted');
    get('profileSurname').value='草稿';
    checkbox.checked=true;
    get(renewal ? 'termsRenewView' : 'profileSetupView').querySelector('[data-user-tour-open]').click();
    assert.equal(get('memberTourDialog').getAttribute('role'), 'region');
    current = {...terms, id:'terms-3', version:'v3'};
    await update();
    if (!get('memberTourDialog').classList.contains('hidden')) get('memberTourDismiss').click();
    assert.equal(checkbox.checked,false,'must read and accept the new terms');
    assert.match(get(renewal ? 'renewTermsSummary' : 'joinTermsSummary').textContent,/v3/);
    if (!renewal) assert.equal(get('profileSurname').value,'草稿');
    get(renewal ? 'renewTermsForm' : 'profileForm').requestSubmit();
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap','user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-SCOPE-003: a verified switch of member within the same merchant ends practice even if the same signup view stays visible', async () => {
  const { dom, w, calls, get, enter, open } = await startRegionalPractice();
  try {
    open();
    enter('profilePhone', '0912000000');
    w.dispatchEvent(new w.CustomEvent('member-profile-updated',{detail:{
      profile:{lineUserId:'DEMO-NEW-IDENTITY', profileComplete:false, membershipRequired:true},
    }}));
    assert.equal(get('memberTourDialog').classList.contains('hidden'), true);
    assert.equal(get('profilePhone').value, '');
    get('profilePhoneSendCodeButton').click();
    assert.deepEqual(calls.map(c=>c.action), ['user.member.bootstrap']);
  } finally { dom.window.close(); }
});

test('R3-SCOPE-004: hiding signup during practice cannot leak example credentials into a reopened form', async () => {
  const { dom, get, enter, open } = await startRegionalPractice();
  try {
    open();
    enter('profilePhone', '0912000000');
    get('profilePhoneSendCodeButton').click();
    enter('profilePhoneCode','123456');
    get('joinTermsAccepted').click();
    get('profileSetupView').classList.add('hidden');
    await new Promise(resolve=>setImmediate(resolve));
    get('profileSetupView').classList.remove('hidden');
    assert.equal(get('profilePhone').value,'');
    assert.equal(get('profilePhoneCode').value,'');
    assert.equal(get('joinTermsAccepted').checked,false);
    assert.doesNotMatch(get('profilePhoneSendCodeButton').textContent,/模擬/);
    assert.doesNotMatch(get('profilePhoneVerificationMessage').textContent,/模擬|練習/);
  } finally { dom.window.close(); }
});

test('R3-SCOPE-005: a new SMS policy during signup ends simulation, clears stale OTP and restores the real draft', async () => {
  const pending={lineUserId:'DEMO-LIVE-POLICY',profileComplete:false,membershipRequired:true};
  let regions=['+886'];
  const {dom,w,calls,update}=await start(false,{profile:pending,loadTour:true,loadNativeSignup:true,
    bootstrapResult:()=>({profile:{...pending,phoneVerificationCountryCodes:regions},terms,phoneVerificationRequired:true})});
  const get=id=>w.document.getElementById(id);
  try {
    get('profilePhone').value='0912111111';
    get('profileSetupView').querySelector('[data-user-tour-open]').click();
    get('profilePhone').value='0912000000';
    get('profilePhoneSendCodeButton').click();
    get('profilePhoneCode').value='123456';
    await update();
    assert.equal(get('memberTourDialog').getAttribute('role'),'region');
    regions=['+60'];
    await update();
    assert.equal(get('memberTourDialog').classList.contains('hidden'),true);
    assert.equal(get('profilePhone').value,'0912111111');
    assert.equal(get('profilePhoneCode').value,'');
    assert.match(get('profileCountryCode').selectedOptions[0].textContent,/未開放/);
    assert.deepEqual(calls.map(c=>c.action),Array(3).fill('user.member.bootstrap'));
  } finally {dom.window.close();}
});

test('AC457-007: an open edit tracks the live SMS list without losing the draft or sending a code', async () => {
  const current = { ...profile, lineUserId: 'region-test', phone: '+886912345678', surname: '林',
    salutation: 'mr', phoneVerificationRequired: true, phoneVerificationCountryCodes: ['+886', '+852'] };
  let latest = current;
  const { dom, w, calls, update } = await start(false, {
    profile: current, loadTour: true, loadNativeMember: true, loadProfileExtension: true, recordCardOpen: true,
    bootstrapResult: () => ({ profile: latest, terms, phoneVerificationRequired: latest.phoneVerificationRequired }),
  });
  const get = id => w.document.getElementById(id);
  try {
    get('editAllProfileButton').click();
    await new Promise(resolve => setImmediate(resolve));
    const country = get('allProfileCountryCode'), phone = get('allProfilePhone');
    const label = () => country.querySelector('option[value="+852"]').textContent;
    assert.equal(label(), '香港 +852');
    get('allProfileSurname').value = '王';
    country.value = '+852';
    country.dispatchEvent(new w.Event('change'));
    phone.value = '61234567';
    phone.dispatchEvent(new w.Event('input'));
    latest = { ...current, phoneVerificationCountryCodes: ['+886'] };
    await update();
    assert.equal(label(), '香港 +852（未開放簡訊）');
    get('allProfileSendCodeButton').click();
    assert.match(get('allProfileEditMessage').textContent, /未開放/);
    latest = current;
    await update();
    assert.equal(label(), '香港 +852');
    assert.equal(country.value, '+852');
    assert.equal(phone.value, '61234567');
    assert.equal(get('allProfileSurname').value, '王');
    assert.deepEqual(calls.map(c => c.action), ['user.member.bootstrap', 'user.member.card.open',
      'user.member.bootstrap', 'user.member.bootstrap', 'user.member.bootstrap']);
  } finally { dom.window.close(); }
});

const legacyTourProfile={...profile,lineUserId:'sample-legacy',phone:'+819012345678',surname:'陳',salutation:'mr',phoneVerified:true,
  phoneVerificationRequired:true,phoneVerificationCountryCodes:['+886']};

test('AC961-457: a member with a legacy phone practices with an example and keeps the original number',async()=>{
  const current={...legacyTourProfile};
  const {dom,w,calls}=await start(false,{profile:current,loadTour:true,loadNativeMember:true,cardOpenResult:()=>({})});
  const get=id=>w.document.getElementById(id);
  try {
    get('editAllProfileButton').click();
    await new Promise(setImmediate);
    assert.equal(get('allProfileStoredPhone').textContent,current.phone);
    get('closeAllProfileEditButton').click();
    get('openMemberTour').click();
    assert.ok(get('nativePagePracticeNotice'));
    const count=calls.length;
    get('editAllProfileButton').click();
    assert.equal(get('allProfileLegacyContact').classList.contains('hidden'),true);
    assert.equal(get('allProfileStoredPhone').textContent,'');
    assert.equal(get('allProfileCountryCode').value,'+886');
    assert.equal(get('allProfilePhone').value,'0912000000');
    get('allProfilePhone').value='0923000000';
    get('allProfilePhone').dispatchEvent(new w.Event('input',{bubbles:true}));
    get('allProfileSendCodeButton').click();
    assert.match(get('allProfileOtpMessage').textContent,/123456/);
    assert.equal(calls.length,count);
    get('closeAllProfileEditButton').click();
    get('nativePagePracticeNotice').querySelector('button').click();
    get('editAllProfileButton').click();
    await new Promise(setImmediate);
    assert.equal(get('allProfileStoredPhone').textContent,current.phone);
    assert.equal(get('allProfilePhoneFields').classList.contains('hidden'),true);
    assert.equal(get('allProfileOtpCode').value,'');
    assert.equal(calls.length,count+1);
    assert.equal(calls.at(-1).action,'user.member.bootstrap');
  }finally{dom.window.close();}
});

for (const source of ['profile','realtime']) test('AC961-457: the next member never sees the previous number after a '+source+' change during practice',async()=>{
  const current={...legacyTourProfile};
  const replacement={...profile,lineUserId:'other-member',phone:'+886912345678',surname:'李',salutation:'mr'};
  const wait=Promise.withResolvers();
  let data={profile:current,terms};
  const {dom,w,calls,update}=await start(false,{profile:current,loadTour:true,loadNativeMember:true,
    cardOpenResult:()=>({}),bootstrapResult:()=>data});
  const get=id=>w.document.getElementById(id);
  try {
    get('editAllProfileButton').click();
    await new Promise(setImmediate);
    assert.equal(get('allProfileStoredPhone').textContent,current.phone);
    get('closeAllProfileEditButton').click();
    get('openMemberTour').click();
    assert.ok(get('nativePagePracticeNotice'));
    data={profile:replacement,terms};
    if(source==='realtime') await update();
    else w.dispatchEvent(new w.CustomEvent('member-profile-updated',{detail:{profile:replacement}}));
    assert.equal(get('nativePagePracticeNotice'),null);
    // The newly authorized member must be able to open the form safely even on a slow connection.
    data=wait.promise;
    get('editAllProfileButton').click();
    assert.equal(get('allProfileEditModal').classList.contains('hidden'),false);
    assert.equal(get('allProfileSurname').disabled,true);
    assert.equal(get('allProfileStoredPhone').textContent,'');
    assert.equal(get('allProfileLegacyContact').classList.contains('hidden'),true);
    assert.deepEqual(calls.map(c=>c.action),['user.member.bootstrap','user.member.card.open',
      ...Array(source==='realtime'?3:2).fill('user.member.bootstrap')]);
    wait.resolve({profile:replacement,terms});
    await new Promise(setImmediate);
    assert.equal(get('allProfileSurname').value,'李');
    assert.equal(get('allProfileStoredPhone').textContent,'');
  }finally{w.dispatchEvent(new w.Event('pagehide'));wait.resolve({profile:replacement,terms});await new Promise(setImmediate);dom.window.close();}
});

for (const change of ['member switch','missing identity','access revocation']) test('AC961-008: same-view practice ends on '+change,async()=>{
  const current={...profile,lineUserId:'first-member',phone:'+886912345678',surname:'陳',salutation:'mr',
    phoneVerificationRequired:true,phoneVerificationCountryCodes:['+886']};
  let active=current;
  const {dom,w,calls,update}=await start(false,{profile:current,loadTour:true,loadNativeMember:true,
    cardOpenResult:()=>({}),bootstrapResult:()=>({profile:active,terms})});
  const get=id=>w.document.getElementById(id);
  try {
    get('openMemberTour').click();
    get('editAllProfileButton').click();
    get('allProfilePhone').value='0923000000';
    get('allProfilePhone').dispatchEvent(new w.Event('input',{bubbles:true}));
    get('allProfileSendCodeButton').click();
    assert.match(get('allProfileOtpMessage').textContent,/123456/);
    await update();
    assert.ok(get('nativePagePracticeNotice'));
    assert.equal(get('allProfilePhone').value,'0923000000');
    if(change==='access revocation') w.dispatchEvent(new w.CustomEvent('member:access-ended'));
    else {
      active={...current,lineUserId:change==='member switch'?'next-member':'',surname:'李'};
      await update();
    }
    assert.equal(get('nativePagePracticeNotice'),null);
    assert.equal(get('allProfileEditModal').classList.contains('hidden'),true);
    assert.equal(w.MemberNativeProfilePractice.active(),false);
    assert.equal(get('allProfileOtpMessage').textContent,'');
    assert.notEqual(get('allProfilePhone').value,'0923000000');
    get('allProfileSendCodeButton').click();
    get('allProfileEditForm').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    assert.deepEqual(calls.map(call=>call.action),['user.member.bootstrap','user.member.card.open','user.member.bootstrap',
      ...(change==='access revocation'?[]:['user.member.bootstrap'])]);
    get('openMemberTour').click();
    assert.equal(Boolean(get('nativePagePracticeNotice')),change==='member switch');
  }finally{w.dispatchEvent(new w.Event('pagehide'));dom.window.close();}
});

for (const mode of ['failed read','missing identity','same member','session ended','new session','other shop']) test('AC457-015: regrant rejects stale reads and requires a fresh profile, '+mode,async t=>{
  const old = Promise.withResolvers(), fresh = Promise.withResolvers();
  const active = {...legacyMember,status:'active'};
  const {w,get,open,update,calls} = await startProfileEdit(t,{
    config:{business:'fixture-shop',grantedFeatures:{membership:true}},
    bootstrapResult:n=>n===2?old.promise:n===3?fresh.promise:{profile:active,terms}
  });
  const grant = membership=>w.dispatchEvent(new w.CustomEvent('business:features-changed',{detail:{features:{membership}}}));
  const closed = () => {
    assert.ok(get('editAllProfileButton').disabled);
    assert.ok(get('allProfileEditModal').classList.contains('hidden'));
    assertProfileCleared(get);
  };
  const late = update();
  grant(false);
  closed();
  await assert.rejects(update(),/會員功能尚未開放/);
  assert.equal(calls.filter(c=>c.action==='user.member.bootstrap').length,2);
  grant(true);
  closed();
  old.resolve({profile:otherMember,terms});
  await late;
  closed();
  const pending = update();
  closed();
  if(mode==='failed read'){
    fresh.reject(Error('fixture unavailable'));
    await assert.rejects(pending,/fixture unavailable/);
  }else if(['missing identity','new session','other shop'].includes(mode)){
    const previous = w.MemberSystem.getSession;
    if(mode==='new session')w.MemberSystem.getSession=()=>({...previous(),idToken:'other-session'});
    if(mode==='other shop')w.MemberSystem.getSession=()=>({...previous(),config:{business:'other-shop'}});
    fresh.resolve({profile:mode==='missing identity'?{...active,lineUserId:''}:active,terms});
    await assert.rejects(pending,/無法確認目前的會員資料/);
    w.MemberSystem.getSession=previous;
  }else{
    if(mode==='session ended')w.dispatchEvent(new w.Event('member:access-ended'));
    fresh.resolve({profile:active,terms});
    await pending;
  }
  if(mode!=='same member'){
    closed();
    if(mode==='session ended')return;
    await update();
  }
  assert.equal(get('editAllProfileButton').disabled,false);
  await open();
  assert.equal(get('allProfileStoredPhone').textContent,legacyMember.phone);
  assert.equal(get('allProfileReason').value,'');
  assert.ok(calls.every(c=>['user.member.bootstrap','user.member.card.open'].includes(c.action)));
});

const signupRegions = ['+886','+86','+852','+853','+65','+60'];
async function signupPolicy(t, options={}) {
  let regions=options.regions||['+886'],required=options.required!==false;
  const pending={lineUserId:'policy-member',profileComplete:false,membershipRequired:true};
  const {dom,w,calls}=await start(true,{profile:pending,loadProfileExtension:true,
    bootstrapResult:()=>({profile:{...pending,phoneVerificationCountryCodes:regions,phoneVerificationRequired:required},
      phoneVerificationRequired:required,terms,consentRequired:true}),
    phoneSendResult:options.send||(()=>({sent:true})),profileSaveResult:options.save});
  t.after(()=>dom.window.close());
  const get=id=>w.document.getElementById(id);
  const blocked=()=>Array.from(get('profileCountryCode').options).filter(o=>o.textContent.includes('未開放簡訊')).map(o=>o.value);
  const accept=async()=>{get('joinTermsAccepted').click();await new Promise(setImmediate);};
  const submit=async()=>{
    get('profileForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
    await new Promise(setImmediate);
  };
  const fill=async(country,number)=>{
    get('profileSurname').value='陳';get('profileSalutation').value='mr';get('profileBirthday').value='02-29';
    get('profileCountryCode').value=country;get('profilePhone').value=number;
    if(required){
      get('profilePhoneSendCodeButton').click();await new Promise(setImmediate);
      get('profilePhoneCode').value='123456';
    }
  };
  return {get,calls,accept,submit,blocked,fill,setPolicy:(next,on=true)=>{regions=next;required=on;}};
}

test('AC457-017: checking consent before filling the form refreshes both opening and closing regions',async t=>{
  const {get,calls,blocked,accept,setPolicy}=await signupPolicy(t);
  assert.deepEqual(blocked(),signupRegions.slice(1));
  setPolicy(signupRegions);await accept();
  assert.deepEqual(blocked(),[]);
  assert.ok(get('joinTermsAccepted').checked);
  get('profileCountryCode').value='+852';get('profilePhone').value='61234567';
  await accept();setPolicy(['+886']);await accept();
  assert.deepEqual(blocked(),signupRegions.slice(1));
  assert.equal(get('profileCountryCode').value,'+852');assert.equal(get('profilePhone').value,'61234567');
  assert.deepEqual(calls.map(c=>c.action),Array(3).fill('user.member.bootstrap'));
});

for(const mode of ['expand','restrict','require SMS','recover stale terms'])test('AC457-018: signup preflight applies current SMS rules and preserves the draft, '+mode,async t=>{
  const restrict=mode==='restrict',requireSms=mode==='require SMS',stale=mode==='recover stale terms';
  let firstSave=true;
  const {get,calls,blocked,accept,submit,fill,setPolicy}=await signupPolicy(t,{
    regions:restrict?signupRegions:['+886'],required:!requireSms,
    save:()=>{
      if(stale&&firstSave){firstSave=false;setPolicy(signupRegions);throw Object.assign(Error('fixture stale terms'),{code:'TERMS_VERSION_STALE'});}
      return {profile:{...profile,lineUserId:'policy-member'}};
    }
  });
  await accept();
  await fill(restrict?'+852':'+886',restrict?'61234567':'0912345678');
  if(!stale)setPolicy(restrict?['+886']:signupRegions);
  await submit();
  const saves=calls.filter(c=>c.action==='user.member.profile.save');
  assert.deepEqual(blocked(),restrict?signupRegions.slice(1):[]);
  assert.equal(saves.length,restrict||requireSms?0:1);
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,requireSms?0:1);
  assert.equal(calls.filter(c=>c.action==='user.member.bootstrap').length,stale?4:3);
  if(saves.length){
    assert.equal(saves[0].payload.otpCode,'123456');
    assert.equal(saves[0].payload.birthday,'02-29');
  }
  if(mode!=='expand'){
    assert.equal(get('profileSurname').value,'陳');
    assert.equal(get('profileBirthday').value,'02-29');
    assert.equal(get('profilePhone').value,restrict?'61234567':'0912345678');
    assert.equal(get('profilePhoneCode').value,stale?'123456':'');
    assert.equal(get('profilePhoneVerification').classList.contains('hidden'),false);
    assert.match(get('profileFormMessage').textContent,stale?/條款已更新/:restrict?/尚未開放/:/先發送/);
  }
  if(stale){
    assert.equal(get('joinTermsAccepted').checked,false);
    await accept();await submit();
    assert.equal(calls.filter(c=>c.action==='user.member.profile.save').length,2);
    assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,1);
    const retry=calls.findLast(c=>c.action==='user.member.profile.save');
    assert.equal(retry.payload.otpCode,'123456');
    assert.equal(retry.payload.birthday,'02-29');
  }
});

test('AC457-019: incomplete terms refresh cannot silently drop a known SMS restriction',async t=>{
  const {get,calls,blocked,accept,setPolicy}=await signupPolicy(t);
  setPolicy(undefined);await accept();
  assert.deepEqual(blocked(),signupRegions.slice(1));
  assert.equal(get('joinTermsAccepted').checked,false);
  setPolicy(signupRegions);await accept();
  assert.deepEqual(blocked(),[]);
  assert.equal(get('joinTermsAccepted').checked,true);
  assert.deepEqual(calls.map(c=>c.action),Array(3).fill('user.member.bootstrap'));
});

test('AC457-020: delayed SMS confirmation cannot arm an ineligible number after the terms refresh',async t=>{
  const pending=Promise.withResolvers();
  const {get,calls,fill,accept,setPolicy}=await signupPolicy(t,{regions:signupRegions,send:()=>pending.promise});
  await fill('+852','61234567');
  setPolicy(['+886']);await accept();
  pending.resolve({sent:true});await new Promise(setImmediate);
  assert.equal(get('profilePhoneCode').value,'');
  assert.doesNotMatch(get('profilePhoneVerificationMessage').textContent,/驗證碼已發送/);
  assert.match(get('profilePhoneVerificationMessage').textContent,/設定已更新/);
  assert.equal(calls.filter(c=>c.action==='user.member.phone.send').length,1);
});
