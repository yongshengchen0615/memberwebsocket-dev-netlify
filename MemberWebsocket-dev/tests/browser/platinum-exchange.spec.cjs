const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});
const cards=[{cardId:'CARD-A',title:'腳底'},{cardId:'CARD-B',title:'足部深層放鬆與手足保養集點卡'}];
const cardIds=cards.map(c=>c.cardId);
const terms={enabled:true,minutes:60,points:2,weeklyLimit:4};
const wallet={...terms,cards,version:2,count:0,availableMinutes:120,missingMinutes:0,adjustmentMinutes:0,remainingPoints:4};
const content=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');
const visible=async(page,width,theme)=>{
 await page.setViewportSize({width,height:844});
 await page.emulateMedia({colorScheme:theme});
 await page.route('https://**',route=>route.abort());
};
async function pointPage(page,initial=wallet,uncertain=false){
 const scripts=content('points/index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
 await page.route('**/points/',route=>route.fulfill({contentType:'text/html',body:scripts.replace('</body>',
   '<script src="/theme.js"></script><script src="/local.js"></script><script src="/points/platinum-exchange.js"></script><script src="/points/app.js"></script></body>')}));
 await page.route('**/local.js',route=>route.fulfill({contentType:'text/javascript',body:`
  window.state450={calls:[],receipts:{},uncertain:${uncertain},wallet:${JSON.stringify(initial)},memberCode:'TEST1'};
  const config={business:'fixture-merchant'};
  window.BusinessContext={generation:0,slug:config.business};
  window.MemberSystem={getSession:()=>({config,idToken:'fixture'}),loadConfig:async()=>config,signIn:async()=>'fixture',bindDialogKeyboard(){},subscribeRealtime(c,t,refresh){window.resync450=refresh;},
   async request(c,t,k,action,input){
    if(c!==config||t!=='points'||k!=='fixture')throw Error('unexpected identity');
    state450.calls.push({action,input});
    const w=state450.wallet,cards=${JSON.stringify(cards)};
    if(action==='user.pointcard.bootstrap')return {
      profile:{tierKey:'platinum',membershipTierEnabled:true,memberCode:state450.memberCode},
      platinumExchange:w&&structuredClone(w),cards,cardDetails:Object.fromEntries(cards.map(card=>[card.cardId,{card,tickets:[]}]))};
    if(action!=='user.pointcard.platinum.exchange')throw Error(action);
    if(state450.receipts[input.requestId])return {...state450.receipts[input.requestId],alreadyApplied:true};
    if(input.expectedVersion!==w.version||input.expectedCount!==w.count||w.availableMinutes<60||w.remainingPoints<2)throw Error('stale');
    w.availableMinutes-=60;w.remainingPoints-=2;w.count++;w.missingMinutes=Math.max(0,60-w.availableMinutes);
    const r={requestId:input.requestId,minutes:60,points:2,cardId:input.cardId,alreadyApplied:false};
    state450.receipts[input.requestId]=r;
    if(state450.uncertain){state450.uncertain=false;throw Object.assign(Error('lost'),{status:503,code:'API_RESPONSE_UNCERTAIN'});}
    return r;
   }};
  window.MembershipProgress={render(){}};
  window.PointCardTicketOverview={async initialize(){},renderSnapshot(){},async refreshSettings(){}};
 `}));
 await page.goto(host.base+'/points/');
 await expect(page.locator('#pointsView')).toBeVisible();
}
const narrow=async(panel)=>expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
for(const [width,theme] of [[320,'light'],[390,'dark'],[1280,'light']]){
 test('AC450 member exchange and weekly allowance '+width,async({page})=>{
  await visible(page,width,theme);
  await pointPage(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  const panel=page.locator('#platinumWallet');
  await expect(panel).toBeVisible();
  await panel.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(panel).toContainText('120 分鐘');
  await expect(panel).toContainText('每週');
  await expect(panel).toContainText('階級');
  const target=page.locator('#platinumTarget');
  await expect(target.locator('option')).toHaveCount(2);
  await target.selectOption('CARD-B');
  await expect(target).toHaveCSS('white-space','nowrap');
  await expect(page.locator('#platinumSelection')).toContainText(cards[1].title);
  const submit=page.locator('#platinumSubmit');
  page.once('dialog',d=>d.dismiss());
  await submit.click();
  expect(await page.evaluate(()=>state450.calls.length)).toBe(1);
  page.on('dialog',d=>d.accept());
  await submit.click();
  await expect(page.locator('#platinumMessage')).toContainText('已兌換');
  await expect(panel).toContainText('剩餘 2 點');
  const first=await page.evaluate(()=>state450.calls.find(c=>c.action.endsWith('.exchange')).input);
  expect(first).toEqual({requestId:expect.any(String),cardId:'CARD-B',expectedCount:0,expectedVersion:2});
  await target.selectOption('CARD-A');
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(panel).toContainText('本週額度');
  expect(await page.evaluate(()=>state450.wallet.count)).toBe(2);
  await narrow(panel);
  await page.evaluate(async()=>{state450.wallet=null;await resync450();});
  await expect(panel).toBeHidden();
  await expect(panel).not.toContainText('已兌換');
 });
}
test('AC450 long card title stays readable at twice the font size',async({page})=>{
 await visible(page,320,'light');
 await pointPage(page);
 await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 const panel=page.locator('#platinumWallet'),target=page.locator('#platinumTarget');
 await panel.locator('summary').click();
 await target.selectOption('CARD-B');
 await expect(target).toHaveCSS('white-space','nowrap');
 await expect(page.locator('#platinumSelection')).toContainText(cards[1].title);
 await narrow(panel);
 await target.focus();
 await page.keyboard.press('Tab');
 await expect(page.locator('#platinumSubmit')).toBeFocused();
});
test('AC450 missing minutes, receipt retry, reversal and refresh',async({page})=>{
 await visible(page,320,'dark');
 await pointPage(page,{...wallet,availableMinutes:45,missingMinutes:15},true);
 const panel=page.locator('#platinumWallet'),submit=page.locator('#platinumSubmit');
 await panel.locator('summary').click();
 await expect(panel).toContainText('還差 15 分鐘');
 await expect(submit).toBeDisabled();
 await page.evaluate(async()=>{Object.assign(state450.wallet,{availableMinutes:60,missingMinutes:0});await resync450()});
 page.on('dialog',d=>d.accept());
 await submit.click();
 await expect(page.locator('#platinumMessage')).toContainText('尚未確認');
 await expect(page.locator('#platinumTarget')).toBeDisabled();
 await page.evaluate(async()=>{
  const w=state450.wallet;
  Object.assign(w,{minutes:300,points:1,weeklyLimit:2,cards:w.cards.slice(1),version:3});
  await resync450();
 });
 const options=panel.locator('option');
 await expect(options).toHaveText(['腳底']);
 await expect(panel).toContainText('60 分鐘');
 await expect(panel).toContainText('2 點');
 await expect(panel).not.toContainText('300 分鐘');
 await submit.click();
 await expect(page.locator('#platinumMessage')).toContainText('已兌換');
 await expect(page.locator('#platinumMessage')).toContainText('腳底');
 await expect(panel).toContainText('300 分鐘');
 await expect(options).toHaveText([cards[1].title]);
 const inputs=await page.evaluate(()=>state450.calls.filter(c=>c.action.endsWith('.exchange')).map(c=>c.input));
 expect(inputs).toHaveLength(2);expect(inputs[0]).toEqual(inputs[1]);
 await page.evaluate(async()=>{Object.assign(state450.wallet,{adjustmentMinutes:15,missingMinutes:315});await resync450()});
 await expect(panel).toContainText('抵扣 15 分鐘');
 await expect(panel).toContainText('還差 315 分鐘');
 await expect(submit).toBeDisabled();
});
test('AC450 changed business clears a stale exchange without submitting',async({page})=>{
 await visible(page,390,'light');
 await pointPage(page);
 const panel=page.locator('#platinumWallet');
 await panel.locator('summary').click();
 await page.evaluate(()=>{BusinessContext.slug='other-shop'; BusinessContext.generation++;});
 page.on('dialog',d=>d.accept());
 await page.locator('#platinumSubmit').click();
 await expect(panel).toBeHidden();
 expect(await page.evaluate(()=>state450.calls.filter(c=>c.action.endsWith('.exchange')))).toEqual([]);
});
test('AC450 pending confirmations, settings, pagination, pause and revoked role',async({page},info)=>{
 await visible(page,360,'dark');
 const data=fixture();
 data.features={membership:true,booking:true,points:true};
 data.operatorCapabilities={platinumExchange:true,membershipSettings:{tiers:true},memberRecords:true};
 data.entitlements={membershipTiers:['general','silver','gold','platinum'],membershipTierEnabled:true};
 host.sessions.set(info.testId,data);
 const payment={bookingId:crypto.randomUUID(),participantId:crypto.randomUUID(),revision:crypto.randomUUID(),minutes:60};
 const first={...payment,memberCode:'TEST1',date:'2026-12-22',time:'08:00',services:'肩頸保養 × 2'};
 let result={enabled:false,cards,cardIds:[],version:0,pending:[],hasMore:false,offset:0};
 const sent=[];
 await page.route('**/functions/v1/api',async route=>{
  const body=route.request().postDataJSON();
  if(!body.action?.startsWith('admin.platinum.'))return route.continue();
  sent.push(body);
  if(body.action==='admin.platinum.save'){
   result={...result,...body.setting,version:result.version+1,offset:0,pending:body.setting.enabled?[first]:[],hasMore:body.setting.enabled};
  }else if(body.action==='admin.platinum.confirm'){
   result={...result,pending:[],hasMore:false};
  }else if(body.offset===50){
   result={...result,offset:50,pending:[{...first,memberCode:'TEST51'}],hasMore:false};
  }else if(result.enabled){
   result={...result,offset:0,pending:[first],hasMore:true};
  }
  return route.fulfill({json:{ok:true,data:{...result,alreadyApplied:false,requestId:body.requestId??null}}});
 });
 await page.goto(host.base+'/admin/?directAwardScope=1&run='+encodeURIComponent(info.testId));
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#memberTierSettingsTab').click();
 const panel=page.locator('#platinumSettings');
 await expect(panel).toBeVisible();
 expect(sent).toHaveLength(0);
 await panel.locator('summary').click();
 await expect(panel.locator('[name=cardId]')).toHaveCount(2);
 await panel.locator('summary').focus();
 await page.keyboard.press('Tab');
 const reload=page.locator('#platinumReload');
 await expect(reload).toBeFocused();
 await expect(reload).toBeInViewport({ratio:1});
 await page.keyboard.press('Tab');
 await expect(page.locator('#platinumMinutes')).toBeFocused();
 await page.locator('#platinumMinutes').fill('60');
 await page.locator('#platinumPoints').fill('2');
 await page.locator('#platinumLimit').fill('4');
 await page.locator('#platinumSave').click();
 await expect(panel).toContainText('請選擇');
 for(const id of cardIds)await panel.locator('[value="'+id+'"]').check();
 page.once('dialog',d=>d.accept());
 await page.locator('#platinumSave').click();
 await expect(panel).toContainText('TEST1');
 expect(sent.at(-1).setting).toEqual({...terms,cardIds});
 expect(sent.at(-1).expectedVersion).toBe(0);
 await page.locator('#platinumNext').click();
 await expect(panel).toContainText('TEST51');
 await page.locator('#platinumPrevious').click();
 await expect(panel).toContainText('TEST1');
 await narrow(panel);
 const confirm=panel.getByRole('button',{name:'確認已收款'});
 await page.locator('#platinumLimit').fill('8');
 let prompt='';
 page.once('dialog',d=>{prompt=d.message();return d.dismiss();});
 await page.locator('#platinumPause').focus();
 await page.keyboard.press('Tab');
 await expect(confirm).toBeFocused();
 await expect(confirm).toBeInViewport({ratio:1});
 await confirm.click();
 expect(prompt).toContain('捨棄尚未儲存的規則');
 expect(sent.filter(row=>row.action==='admin.platinum.confirm')).toHaveLength(0);
 await expect(page.locator('#platinumLimit')).toHaveValue('8');
 page.on('dialog',d=>d.accept());
 await confirm.click();
 await expect(panel).toContainText('已確認收款');
 await expect(page.locator('#platinumLimit')).toHaveValue('4');
 expect(sent.at(-1).payment).toEqual({...payment,paid:true});
 await page.locator('#platinumPause').click();
 await expect(panel).toContainText('已停用');
 expect(sent.at(-1).setting).toEqual({enabled:false});
 await page.evaluate(data=>window.BusinessWorkspace.apply(data),{business:{slug:'fixture-merchant'},features:data.features,operatorCapabilities:{}});
 await expect(panel).toBeHidden();
 await expect(panel.locator('[name=cardId]')).toHaveCount(0);
});
