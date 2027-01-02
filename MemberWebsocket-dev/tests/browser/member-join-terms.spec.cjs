const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');let server,base;
const terms={id:'terms-join-1',version:'7',title:'會員申請條款',summary:'QA 會員申請測試條款',body:'完整條款內容：會員申請前必須閱讀並同意目前有效版本。',required:true};
const incomplete={memberId:'member-join-qa',memberCode:'',displayName:'QA Join Member',surname:'',salutation:'',birthday:'',phone:'',tier:'一般會員',status:'active',profileComplete:false,membershipRequired:true};
function html(){return fs.readFileSync(path.join(root,'member/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/href="\.\.\//g,'href="/').replace(/href="\.\//g,'href="/member/').replace('</body>','<script src="/fixture.js"></script><script src="/booking/contact-phone.js"></script><script src="/member/member-phone.js"></script><script src="/member/profile-extension.js"></script><script src="/member/profile-birthday-edit.js"></script><script src="/member/profile-unified-edit.js"></script><script src="/member/app.js"></script><script src="/vendor/friend-qrcode.js"></script><script src="/qr-scan-dialog.js"></script><script src="/member/member-growth.js"></script></body>');}
test.beforeAll(async()=>{server=http.createServer((req,res)=>{try{const u=new URL(req.url,'http://localhost');if(u.pathname==='/member-join'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html());return;}if(u.pathname==='/fixture.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(`
const terms=${JSON.stringify(terms)},incomplete=${JSON.stringify(incomplete)};
const active={...incomplete,memberCode:'QA-VERIFIED-1',surname:'林',salutation:'ms',birthday:'1991-01-01',phone:'+886912345678',phoneVerified:true,membershipRequired:false,profileComplete:true,joinedAt:'2026-10-05T00:00:00Z'};
let activeProfile=structuredClone(active);
if(location.search.includes('regions=1')){
  const codes=['+886','+86','+852','+853','+65','+60'];
  if(location.search.includes('withoutMacau=1'))codes.splice(codes.indexOf('+853'),1);
  incomplete.phoneVerificationCountryCodes=codes;
  activeProfile.phoneVerificationCountryCodes=codes;
}
window.qaJoinCalls=[];window.TestModeClient={getSessionToken:()=> 'qa-test-session'};
if(location.search.includes('slow-line=1')){
 window.TestModeClient=null;
 window.liff={getDecodedIDToken:()=>({name:'LINE 初始名稱'}),getProfile:()=>new Promise(resolve=>{window.qaReleaseLine=()=>resolve({displayName:'LINE 最新名稱'});})};
 activeProfile.displayName='';
}
window.MemberPhone={compose:(country,phone)=>{const digits=String(phone||'').replace(/\\D/g,'');return country==='+886'&&/^09\\d{8}$/.test(digits)?'+886'+digits.slice(1):'';},normalizeStored:v=>String(v||''),split:v=>({countryCode:'+886',localNumber:String(v||'').startsWith('+886')?'0'+String(v).slice(4):String(v||'')})};
window.MembershipProgress={render(){}};
window.MemberSystem={bindDialogKeyboard(){},getSession:()=>({config:{brandName:'QA Lumen Club'},idToken:'fixture-id-token'}),loadConfig:async()=>({brandName:'QA Lumen Club'}),signIn:async()=> 'fixture-id-token',
request:async(_c,_t,_token,action,payload={})=>{window.qaJoinCalls.push({action,payload:structuredClone(payload)});
if(window.qaProfile && ['user.member.bootstrap','user.member.profile.save'].includes(action))return window.qaProfile(action,payload);
if(action==='user.member.bootstrap')return {profile:location.search.includes('active=1')?{...structuredClone(activeProfile),phoneVerificationRequired:location.search.includes('otp=1')}:structuredClone(incomplete),terms:structuredClone(terms),consentRequired:false,phoneVerificationRequired:location.search.includes('otp=1')};
if(action==='user.member.phone.send')return {sent:true,retryAfterSeconds:120};
if(action==='user.member.profile.save'){if(location.search.includes('active=1')){if(location.search.includes('otp=1')&&payload.phone!==activeProfile.phone&&payload.otpCode!=='123456')throw Object.assign(new Error('新電話簡訊驗證碼不正確'),{code:'PHONE_OTP_INVALID'});activeProfile={...activeProfile,phone:payload.phone,phoneVerified:true};return {profile:{...structuredClone(activeProfile),phoneVerificationRequired:location.search.includes('otp=1')}};}if(location.search.includes('otp=1')&&payload.otpCode!=='123456')throw Object.assign(new Error('手機號碼尚未驗證'),{code:'PHONE_OTP_INVALID'});if(payload.accepted!==true)throw Object.assign(new Error('必須同意條款'),{code:'TERMS_CONSENT_REQUIRED'});if(payload.termsId!==terms.id||payload.termsVersion!==terms.version)throw Object.assign(new Error('條款版本已更新'),{code:'TERMS_VERSION_STALE'});return {profile:{...structuredClone(incomplete),memberCode:'QA-JOIN-1',surname:payload.surname,salutation:payload.salutation,birthday:payload.birthday,phone:payload.phone,joinedAt:'2026-10-05T00:00:00.000Z',profileComplete:true,membershipRequired:false}};}throw Object.assign(new Error('Unknown action: '+action),{code:'UNKNOWN_ACTION'});},
subscribeRealtime:()=>()=>{},formatDate:v=>String(v||''),initials:()=> 'QA'};`);return;}
const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});fs.createReadStream(file).pipe(res);}catch(e){res.writeHead(500);res.end(e.message);}});await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
test.beforeEach(async({page})=>{await page.route('https://**',r=>r.abort());});
const birthdayHint = '生日選填。填寫月、日後，才可參加壽星活動或享生日優惠。';
async function fillRequiredJoinFields(page) {
  await page.locator('#profileSurname').fill('林');
  await page.locator('#profileSalutation').selectOption('ms');
  await page.locator('#profilePhone').fill('0912345678');
  await page.locator('#joinTermsAccepted').check();
}
test('AC467-001 optional birthday survives join, returning to the card and a surname-only edit', async ({page}) => {
  const writes = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let profile = {...incomplete};
  await page.exposeFunction('qaProfile', (action, payload) => {
    if (action === 'user.member.profile.save') {
      writes.push(payload);
      const {birthday, phone, surname, salutation} = payload;
      profile = {...profile, birthday, phone, surname, salutation, memberCode:'QA-467',
        profileComplete:true, membershipRequired:false, joinedAt:'2026-10-05T00:00:00Z'};
    }
    return {profile, terms, consentRequired:false};
  });
  await page.setViewportSize({width:320,height:650});
  await page.goto(base + '/member-join');
  await fillRequiredJoinFields(page);
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page.locator('#memberBirthday')).toHaveText('未填寫');
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({birthday:'', termsVersion:'7', accepted:true});
  await page.reload();
  await expect(page.locator('#profileSetupView')).toBeHidden();
  await expect(page.locator('#memberBirthday')).toHaveText('未填寫');
  await expect(page.locator('#copyMemberIdentityCode')).toBeEnabled();
  await page.locator('#editAllProfileButton').click();
  await expect(page.locator('#allProfileBirthdayMonth')).toHaveValue('');
  await expect(page.locator('#allProfileBirthdayDay')).toBeDisabled();
  await expect(page.locator('#allProfileBirthdayHint')).toHaveText(birthdayHint);
  await page.locator('#allProfileSurname').fill('陳');
  await page.locator('#allProfileReason').fill('更正登記的姓氏');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#memberHonorificName')).toHaveText('陳小姐');
  await expect(page.locator('#memberBirthday')).toHaveText('未填寫');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({surname:'陳', birthday:'', phone:'+886912345678'});
  expect(errors).toEqual([]);
});
for (const [width, theme] of [[320,'dark'],[1280,'light']]) {
  test('AC467-002 month then day, no year, invalid days clear, leap day saves at '+width, async ({page}) => {
    await page.setViewportSize({width,height:780});
    await page.goto(base + '/member-join');
    await page.evaluate(mode=>document.documentElement.dataset.theme=mode,theme);
    await expect(page.locator('#profileBirthdayHint')).toHaveText(birthdayHint);
    await expect(page.locator('#profileBirthdayYear, #birthdayEditYear, input[type=date][name=birthday]')).toHaveCount(0);
    await fillRequiredJoinFields(page);
    const button=page.locator('#profileBirthdayPickerButton');
    const month=page.locator('#profileBirthdayMonth'),day=page.locator('#profileBirthdayDay');
    const confirm=page.locator('#confirmProfileBirthdayPicker');
    await button.click();
    await expect(month).toBeFocused();
    await expect(day).toBeDisabled();
    await expect(day.locator('option')).toHaveCount(1);
    await month.selectOption('01');
    await expect(confirm).toBeDisabled();
    await expect(page.locator('#profileBirthdayPickerMessage')).toContainText(/清空|不填/);
    await day.selectOption('31');
    await month.selectOption('04');
    await expect(day).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await expect(page.locator('#profileBirthdayPickerMessage')).toContainText('重新選擇');
    for (const [i,max] of [31,29,31,30,31,30,31,31,30,31,30,31].entries()) {
      await month.selectOption(String(i+1).padStart(2,'0'));
      expect(await day.evaluate(el=>[...el.options].slice(1).map(o=>Number(o.value))))
        .toEqual(Array.from({length:max},(_,i)=>i+1));
    }
    await day.selectOption('29');
    await month.selectOption('02');
    await expect(day).toHaveValue('29');
    await confirm.click();
    await expect(button).toBeFocused();
    await expect(page.locator('#profileBirthday')).toHaveValue('02-29');
    await button.click();
    await month.selectOption('');
    await expect(day).toBeDisabled();
    await expect(day).toHaveValue('');
    await confirm.click();
    await expect(page.locator('#profileBirthday')).toHaveValue('');
    await button.click();
    await month.selectOption('02');
    await day.selectOption('29');
    await confirm.click();
    await button.click();
    await month.selectOption('12');
    await page.locator('#cancelProfileBirthdayPicker').click();
    await expect(page.locator('#profileBirthdayDisplay')).toHaveText('2月29日');
    await page.locator('#saveProfileButton').click();
    await expect(page.locator('#memberBirthday')).toHaveText('2月29日');
    const saves=await page.evaluate(()=>qaJoinCalls.filter(c=>c.action==='user.member.profile.save'));
    expect(saves.map(x=>x.payload.birthday)).toEqual(['02-29']);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
}
test('AC467-003 reject incomplete and impossible month/day values before writing', async ({page}) => {
  await page.goto(base+'/member-join');
  await fillRequiredJoinFields(page);
  for (const value of ['02', '02-30', '02-00', '04-31', '13-12', '1991-02-29']) {
    await page.locator('#profileBirthday').evaluate((el,value)=>{el.value=value},value);
    await page.locator('#saveProfileButton').click();
    await expect(page.locator('#profileBirthdayPickerButton')).toBeFocused();
    await expect(page.locator('#profileInlineValidation')).toContainText('生日');
  }
  expect(await page.evaluate(()=>qaJoinCalls.some(c=>c.action==='user.member.profile.save'))).toBe(false);
});
test('membership application terms block unchecked submit and persist current consent on join',async({page})=>{
await page.goto(base+'/member-join');await expect(page.locator('#profileSetupView')).toBeVisible();await expect(page.locator('#joinTermsSummary')).toContainText('版本 7');await expect(page.locator('#joinTermsTitle')).toContainText('v7');await expect(page.locator('#joinTermsBody')).toContainText('會員申請前必須閱讀並同意');
await page.locator('#profileSurname').fill('測');await page.locator('#profileSalutation').selectOption('mr');await page.evaluate(()=>{const e=document.getElementById('profileBirthday');e.value='1990-01-15';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));});await page.locator('#profileCountryCode').selectOption('+886');await page.locator('#profilePhone').fill('0912345678');
await page.locator('#saveProfileButton').click();await expect(page.locator('#profileFormMessage')).toContainText('請閱讀並勾選同意會員條款');expect(await page.evaluate(()=>qaJoinCalls.filter(x=>x.action==='user.member.profile.save').length)).toBe(0);
await page.locator('#joinTermsAccepted').check();await expect.poll(()=>page.evaluate(()=>qaJoinCalls.filter(x=>x.action==='user.member.bootstrap').length)).toBeGreaterThanOrEqual(2);await expect(page.locator('#joinTermsAccepted')).toBeChecked();
await page.locator('#saveProfileButton').click();await expect(page.locator('#memberView')).toBeVisible();await expect(page.locator('#profileSetupView')).toBeHidden();
await expect(page.locator('#copyMemberCodeButton')).toHaveCount(0);
await expect(page.locator('#showMemberIdentityQr')).toHaveCount(0);
await expect(page.locator('#copyMemberIdentityCode')).toBeEnabled();
await page.locator('#copyMemberIdentityCode').click();
await expect(page.locator('#memberCodeCopyStatus')).toContainText('會員編號已複製');
expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('QA-JOIN-1');
await expect(page.locator('#qrDisplayPanel')).toHaveCount(0);
await page.evaluate(()=>history.replaceState(null,'','/MemberWebsocket-dev/member/'));
await page.evaluate(fs.readFileSync(path.join(root,'user-test-control.js'),'utf8').replace('  window.MemberUserTestControl =','  window.qaNodes={memberCodeCopyCase};\n  window.MemberUserTestControl ='));
expect((await page.evaluate(()=>qaNodes.memberCodeCopyCase())).status).toBe('passed');
const saves=await page.evaluate(()=>qaJoinCalls.filter(x=>x.action==='user.member.profile.save'));expect(saves).toHaveLength(1);expect(saves[0].payload).toMatchObject({surname:'測',salutation:'mr',birthday:'01-15',phone:'+886912345678',termsId:'terms-join-1',termsVersion:'7',accepted:true});
});
test('member phone OTP appears beneath number input and must be entered before joining', async ({page}) => {
  // Freeze the clock so the real 2-minute resend policy is tested without
  // sleeping or bypassing the user's cooldown restriction.
  await page.clock.install({time:new Date('2026-11-30T12:00:00Z')});
  await page.goto(base + '/member-join?otp=1');
  await expect(page.locator('#profilePhoneVerification')).toBeVisible();
  await page.locator('#profileSurname').fill('林');
  await page.locator('#profileSalutation').selectOption('ms');
  await page.evaluate(() => {
    const input = document.querySelector('#profileBirthday');
    input.value = '1991-01-01';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#profilePhone').fill('0912345678');
  await page.locator('#joinTermsAccepted').check();
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#profileFormMessage')).toContainText('請先發送此手機號碼');
  expect(await page.evaluate(() => qaJoinCalls.some(x => x.action === 'user.member.profile.save'))).toBe(false);
  await page.locator('#profilePhoneSendCodeButton').click();
  await expect(page.locator('#profilePhoneVerificationMessage')).toContainText('驗證碼已發送');
  await page.locator('#profilePhoneCode').fill('123456');
  await page.locator('#profilePhone').fill('0912345679');
  await expect(page.locator('#profilePhoneCode')).toHaveValue('');
  await expect(page.locator('#profilePhoneVerificationMessage')).toContainText('手機號碼已變更');
  // A different destination must not bypass the same member's SMS cooldown.
  await expect(page.locator('#profilePhoneSendCodeButton')).toBeDisabled();
  await expect(page.locator('#profilePhoneSendCodeButton')).toContainText('重新發送（');
  expect(await page.evaluate(() => qaJoinCalls.filter(x => x.action === 'user.member.phone.send'))).toHaveLength(1);
  await page.clock.fastForward(120_000);
  await expect(page.locator('#profilePhoneSendCodeButton')).toBeEnabled();
  await page.locator('#profilePhoneSendCodeButton').click();
  expect(await page.evaluate(() => qaJoinCalls.filter(x => x.action === 'user.member.phone.send'))).toHaveLength(2);
  await page.locator('#profilePhoneCode').fill('123456');
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#memberView')).toBeVisible();
  const calls = await page.evaluate(() => qaJoinCalls.filter(x => x.action === 'user.member.profile.save'));
  expect(calls).toHaveLength(1);
  expect(calls[0].payload.otpCode).toBe('123456');
  expect(calls[0].payload.phone).toBe('+886912345679');
});
test('verified phone uses the unified 14-day editor; changed phone requires OTP and preserves old value on error', async ({page}) => {
  await page.goto(base + '/member-join?active=1&otp=1');
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page.locator('#memberPhone')).toHaveText('0912345678');
  const editButton = page.locator('#editAllProfileButton');
  await expect(editButton).toBeEnabled();
  await editButton.click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.locator('#allProfileReason').fill('已確認資料無需變動');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('資料沒有變更');
  await page.locator('#cancelAllProfileEditButton').click();
  expect(await page.evaluate(() => qaJoinCalls.filter(x => x.action === 'user.member.phone.send' || x.action === 'user.member.profile.save'))).toHaveLength(0);

  await editButton.click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await page.locator('#allProfilePhone').fill('0923456789');
  await expect(page.locator('#allProfileVerification')).toBeVisible();
  await page.locator('#allProfileReason').fill('更換電話需要再次確認');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('更換電話必須先完成新號碼');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('簡訊已發送');
  await page.locator('#allProfileOtpCode').fill('987654');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('驗證碼不正確');
  await expect(page.locator('#memberPhone')).toHaveText('0912345678');

  await page.locator('#allProfileOtpCode').fill('123456');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  await expect(page.locator('#memberPhone')).toHaveText('0923456789');
  const calls = await page.evaluate(() => qaJoinCalls.filter(x => x.action === 'user.member.phone.send' || x.action === 'user.member.profile.save'));
  const sent = calls.filter(x => x.action === 'user.member.phone.send');
  expect(sent).toHaveLength(1);
  expect(sent[0].payload.phone).toBe('+886923456789');
  expect(calls.filter(x => x.action === 'user.member.profile.save' && x.payload.otpCode === '123456' && x.payload.reason)).toHaveLength(1);
});

test('phone viewport shows member card while the LINE display profile is still pending', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto(base + '/member-join?active=1&slow-line=1');
  await expect.poll(() => page.evaluate(() => typeof window.qaReleaseLine)).toBe('function');
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page.locator('#displayName')).toHaveText('LINE 初始名稱');
  await page.evaluate(() => window.qaReleaseLine());
  await expect(page.locator('#displayName')).toHaveText('LINE 最新名稱');
  const actions = await page.evaluate(() => window.qaJoinCalls.map(call => call.action));
  expect(actions.filter(action => action === 'user.member.bootstrap')).toHaveLength(1);
  expect(actions.filter(action => action === 'user.member.card.open')).toHaveLength(1);
});

test('a confirmed enrollment resumes the fixed entry carried by the native LIFF callback',async({page})=>{
  await page.route(base+'/calendar/',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<h1>原活動入口</h1>'}));
  const query=new URLSearchParams({'active':'1','liff.state':'/?joinFrom=calendar'});
  await page.goto(base+'/member-join?'+query);
  await expect(page).toHaveURL(base+'/calendar/');
  await expect(page.getByRole('heading',{name:'原活動入口'})).toBeVisible();
});

for(const input of [
  {joinFrom:'https://invalid.test/'},
  {'liff.state':'https://invalid.test/?joinFrom=booking'},
  {joinFrom:'booking','liff.state':'/?joinFrom=event'},
  {joinFrom:'booking',business:'different-shop'},
]) test('registration return refuses an untrusted, conflicting or unscoped hint: '+JSON.stringify(input),async({page})=>{
  const url=base+'/member-join?'+new URLSearchParams({active:'1',...input});
  await page.goto(url);
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page).toHaveURL(url);
});

test('AC898-006: new member chooses an enabled region on a narrow screen and cannot reuse another phone code', async ({page}) => {
  await page.setViewportSize({width:320,height:720});
  await page.clock.install({time:new Date('2026-11-30T12:00:00Z')});
  await page.goto(base+'/member-join?otp=1&regions=1&withoutMacau=1');
  await expect(page.locator('#profileSetupView')).toBeVisible();
  const select=page.locator('#profileCountryCode');
  await expect(select.locator('option[value="+60"]')).toHaveText('馬來西亞 +60');
  expect(await select.locator('option').evaluateAll(options=>options.map(x=>x.value))).toEqual(['+886','+86','+852','+853','+65','+60']);
  await expect(select.locator('option[value="+853"]')).toContainText('未開放簡訊');
  for(const [code,number] of [['+853','61234567'],['+886','+819012345678']]){
    await select.selectOption(code);
    await page.locator('#profilePhone').fill(number);
    await page.locator('#profilePhoneSendCodeButton').click();
    await expect(page.locator('#profilePhoneVerificationMessage')).toContainText('尚未開放');
  }
  expect(await page.evaluate(()=>qaJoinCalls.filter(x=>x.action==='user.member.phone.send'))).toHaveLength(0);
  await select.selectOption('+60');
  await page.locator('#profilePhone').fill('01112345678');
  await page.locator('#profilePhoneSendCodeButton').click();
  await expect(page.locator('#profilePhoneVerificationMessage')).toContainText('驗證碼已發送');
  await page.locator('#profilePhoneCode').fill('123456');
  await select.selectOption('+65');
  await page.locator('#profilePhone').fill('81234567');
  await expect(page.locator('#profilePhoneCode')).toHaveValue('');
  await expect(page.locator('#profilePhoneSendCodeButton')).toBeDisabled();
  await page.clock.fastForward(120000);
  await expect(page.locator('#profilePhoneSendCodeButton')).toBeEnabled();
  await page.locator('#profilePhoneSendCodeButton').click();
  await expect(page.locator('#profilePhoneVerificationMessage')).toContainText('驗證碼已發送');
  await page.locator('#profileSurname').fill('林');
  await page.locator('#profileSalutation').selectOption('mr');
  await page.evaluate(()=>{const e=document.getElementById('profileBirthday');e.value='1990-01-15';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.locator('#profilePhoneCode').fill('123456');
  await page.locator('#joinTermsAccepted').check();
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#memberView')).toBeVisible();
  const calls=await page.evaluate(()=>qaJoinCalls);
  expect(calls.filter(x=>x.action==='user.member.phone.send').map(x=>x.payload.phone)).toEqual(['+601112345678','+6581234567']);
  expect(calls.filter(x=>x.action==='user.member.profile.save').map(x=>x.payload.phone)).toEqual(['+6581234567']);
});

for(const scenario of [{width:320,height:720,theme:'light'},{width:390,height:844,theme:'dark'},{width:1280,height:800,theme:'light'}]){
 test(`AC444-001 first missing join field visible and focused on ${scenario.width}px ${scenario.theme}`,async({page})=>{
  await page.setViewportSize({width:scenario.width,height:scenario.height});
  await page.emulateMedia({colorScheme:scenario.theme,reducedMotion:'reduce'});
  await page.goto(base+'/member-join');
  await page.evaluate(theme=>{document.documentElement.dataset.theme=theme},scenario.theme);
  await expect(page.locator('#profileSetupView')).toBeVisible();
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#profileSurname')).toBeFocused();
  await expect(page.locator('#profileSurname')).toHaveAttribute('aria-invalid','true');
  const group=page.locator('.profile-field.join-field-invalid');
  await expect(group).toHaveCount(1);
  await expect(group.locator('#profileInlineValidation')).toContainText('姓氏');
  expect(await group.evaluate(el=>{
   const b=el.getBoundingClientRect();return b.left>=0&&b.right<=window.innerWidth&&b.top>=0&&b.bottom<=window.innerHeight
  })).toBe(true);
  await expect(group).toHaveCSS('animation-name','none');
  expect(await page.evaluate(()=>qaJoinCalls.filter(x=>x.action==='user.member.profile.save').length)).toBe(0);
  await page.locator('#profileSurname').fill('王');
  await expect(page.locator('#profileSurname')).not.toHaveAttribute('aria-invalid','true');
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#profileSalutation')).toBeFocused();
  await page.locator('#profileSalutation').selectOption('mr');
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#profilePhone')).toBeFocused();
  await page.locator('#profileBirthday').evaluate(el=>{ el.value='04-31'; });
  await page.locator('#saveProfileButton').click();
  await expect(page.locator('#profileBirthdayPickerButton')).toBeFocused();
  await expect(page.locator('#profileBirthdayPickerButton')).toHaveAttribute('aria-describedby',/profileBirthdayHint.*profileInlineValidation/);
 });
}

for (const [width,theme] of [[320,'dark'],[320,'light'],[1280,'dark'],[1280,'light']]) {
 test('AC518: optional multi-select preserves consent and editable preferences at '+width+' '+theme,async({page})=>{
   const choices=[
     {technicianId:'10000000-0000-4000-8000-000000000010',name:'10 號',exclusive:true},
     {technicianId:'10000000-0000-4000-8000-000000000037',name:'37 號',exclusive:false}
   ];
   let profile={...incomplete,lineUserId:'U-qa-518'};
   const writes=[];
   await page.exposeFunction('qaProfile',(action,payload)=>{
     if(action==='user.member.profile.save'){
       writes.push(payload);
       profile={...profile,surname:payload.surname,salutation:payload.salutation,phone:payload.phone,
          membershipRequired:false,profileComplete:true,joinedAt:'2025-01-01T00:00:00Z',memberCode:'QA-518'};
       for(const choice of choices)choice.preferred=payload.preferredTechnicianIds.includes(choice.technicianId);
     }
     return {profile,terms,consentRequired:false,technicianChoices:payload.view?choices:undefined};
   });
   await page.setViewportSize({width,height:720});
   await page.goto(base+'/member-join');
   await page.evaluate(mode=>document.documentElement.dataset.theme=mode,theme);
   const selection=page.locator('#joinPreferredTechnicians');
   await expect(selection).toBeVisible();
   await expect(selection.locator('label').first()).toContainText('會員專屬技師');
   await expect(selection.locator('label').last()).not.toContainText('會員專屬技師');
   expect(await selection.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   await selection.getByLabel(/10 號/).check();
   await selection.getByLabel(/37 號/).check();
   await fillRequiredJoinFields(page);
   await page.locator('#saveProfileButton').click();
   await expect(page.locator('#memberView')).toBeVisible();
   expect(writes[0]).toMatchObject({accepted:true,termsVersion:'7',preferredTechnicianIds:choices.map(t=>t.technicianId)});
   await page.locator('#editAllProfileButton').click();
   const edit=page.locator('#editPreferredTechnicians');
   await expect(edit.locator('input:checked')).toHaveCount(2);
   await edit.getByLabel(/10 號/).uncheck();
   await edit.getByLabel(/37 號/).uncheck();
   await page.locator('#allProfileReason').fill('調整常預約技師');
   await page.locator('#saveAllProfileEditButton').click();
   await expect(page.locator('#allProfileEditModal')).toBeHidden();
   expect(writes).toHaveLength(2);
   expect(writes[1].preferredTechnicianIds).toEqual([]);
 });
}

for (const mode of ['revocation', 'skipping an optional list', 'all hidden', 'failed read']) {
 test('AC518: join without choices after '+mode,async({page})=>{
   const choice={technicianId:'10000000-0000-4000-8000-000000000010',name:'10 號',exclusive:false};
   const writes=[];
   await page.exposeFunction('qaProfile',(action,payload)=>{
     const profile={...incomplete,lineUserId:'U-qa-518'};
     if(action==='user.member.profile.save'){
       writes.push(payload);
       Object.assign(profile,{surname:payload.surname,salutation:payload.salutation,phone:payload.phone,
         membershipRequired:false,profileComplete:true,joinedAt:'2025-01-01T00:00:00Z',memberCode:'QA-518'});
     }
     return {profile,terms,consentRequired:false,technicianChoices:mode==='failed read'?undefined:mode==='all hidden'?[]:[choice]};
   });
   await page.goto(base+'/member-join');
   const choices=page.locator('#joinPreferredTechnicians');
   if(mode==='all hidden'||mode==='failed read'){
     await expect(choices).toBeHidden();
     await expect(choices.locator('input')).toHaveCount(0);
   }else await expect(choices).toBeVisible();
   if(mode==='revocation'){
     await choices.getByLabel('10 號').check();
     await page.evaluate(()=>window.dispatchEvent(new CustomEvent('business:features-changed',{detail:{features:{booking:false}}})));
     await expect(choices).toBeHidden();
     await expect(choices.locator('input')).toHaveCount(0);
   }
   await fillRequiredJoinFields(page);
   await page.locator('#saveProfileButton').click();
   await expect(page.locator('#memberView')).toBeVisible();
   expect(writes).toHaveLength(1);
   expect(writes[0]).not.toHaveProperty('preferredTechnicianIds');
 });
}

for(const returning of [false,true])test('AC518: acknowledge unavailable preferences without another join, return='+returning,async({page})=>{
 const choices=[{technicianId:'10000000-0000-4000-8000-000000000037',name:'37 號'}];
 const writes=[];
 await page.exposeFunction('qaProfile',(action,payload)=>{
   const profile={...incomplete,lineUserId:'U-qa-518'};
   if(action==='user.member.profile.save'){
     writes.push(payload);
     Object.assign(profile,{surname:payload.surname,salutation:payload.salutation,phone:payload.phone,
       membershipRequired:false,profileComplete:true,joinedAt:'2025-01-01T00:00:00Z',memberCode:'QA-518'});
     return {profile,joinTechniciansAdjusted:true};
   }
   return {profile,terms,consentRequired:false,technicianChoices:choices};
 });
 await page.route(base+'/calendar/',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:'<h1>原活動入口</h1>'}));
 await page.goto(base+'/member-join'+(returning?'?joinFrom=calendar':''));
 // The production feedback controller blocks all clicks during a write.
 await page.addScriptTag({url:base+'/async-action-feedback.js'});
 await page.locator('#joinPreferredTechnicians').getByLabel('37 號').check();
 await fillRequiredJoinFields(page);
 await page.locator('#saveProfileButton').click();
 const dialog=page.getByRole('dialog',{name:'已加入會員'});
 await expect(page.locator('.async-action-feedback')).toBeHidden();
 await expect(dialog).toContainText('已略過不再開放的常預約技師');
 await dialog.getByRole('button',{name:'我知道了'}).click();
 if(returning)await expect(page).toHaveURL(base+'/calendar/');
 else await expect(page.locator('#memberView')).toBeVisible();
 expect(writes).toHaveLength(1);
});
