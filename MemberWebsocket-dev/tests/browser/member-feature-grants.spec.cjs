const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'../..');let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':'text/javascript');
  let content=fs.readFileSync(file);
  if(file.endsWith('.html'))content=content.toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  res.end(content);
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(r=>server.close(r)));
const notStarted={status:403,json:{ok:false,error:{code:'TENANT_NOT_STARTED',message:'此商家尚未到使用開始時間。'}}};
const items=[{kind:'points',id:'R',selectionId:'P',selectable:true,title:'合成集點券',cardId:'C',pointCost:1,pointBalance:10},
 {kind:'event',id:'E',selectionId:'E',selectable:true,title:'合成活動券'}];
for(const [width,scheduled] of [[390,false],[1280,false],[390,true]])test(`${scheduled?'AC-493-05 ':''}AC-MEMBER-001..004_${width}: real booking revision updates grants, open snapshot dialog and stale selections`,async({page},info)=>{
 let features={booking:true,membership:true,points:true,events:true,calendar:true},revision='1';const calls=[],errors=[];
 let syncProbes=0,releaseInitialProbe;
 const initialProbeGate=new Promise(resolve=>{releaseInitialProbe=resolve;});
 await page.setViewportSize({width,height:900});await page.clock.install({time:new Date('2026-11-07T00:00:00Z')});
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://fixture.supabase.co/**',async route=>{
  if(!route.request().url().startsWith('https://fixture.supabase.co/'))return route.abort();
  const body=route.request().postDataJSON();calls.push(body);
  if(scheduled&&!features.booking&&(body.action==='platform.business.public'||body.action.endsWith('.sync.status')))return route.fulfill(notStarted);
  if(body.action==='platform.business.public')return route.fulfill({json:{ok:true,data:{business:'merchant-a',name:'QA',features,line:{}}}});
  if(body.action.endsWith('.sync.status')&&++syncProbes===1)await initialProbeGate;
  if(body.action.endsWith('.sync.status')&&!features.booking)return route.fulfill({status:403,json:{ok:false,error:{code:'FEATURE_DISABLED',message:'未開通'}}});
  return route.fulfill({json:{ok:true,data:{revision,items,snapshotLocationRequired:false,snapshotLocations:[],bookings:[],submissions:[]}}});
 });
 await page.goto(base+'/booking/?business=merchant-a');
 for(const file of ['business-context.js','booking/common.js','ui-components.js','booking/booking-benefits.js','booking/booking-receipt.js','booking/booking-accessible.js'])await page.addScriptTag({url:base+'/'+file});
 await page.clock.pauseAt(new Date('2026-11-07T00:01:00Z'));
 await page.evaluate(async()=>{
  window.cfg={supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture',bookingLiffId:'booking'};
  await BusinessContext.configure(cfg);await BookingSystem.completeSignIn(cfg,'booking','synthetic-token');
  window.dispatchEvent(new Event('DOMContentLoaded'));
  document.getElementById('loadingView').classList.add('hidden');document.getElementById('bookingView').classList.remove('hidden');
  document.getElementById('appointmentPanel').classList.remove('hidden');
  BookingBenefits.start(cfg,'synthetic-token');
  window.completedBookingSyncs=0;
  window.stopSync=BookingSystem.subscribeRealtime(cfg,()=>{BookingBenefits.syncNow();},'member',()=>{window.completedBookingSyncs++;});
 });
 await page.clock.runFor(1);
 await expect(page.locator('#bookingBenefits')).toBeHidden();
 // The grant test inspects eligibility on the inline appointment form.
 await page.locator('#appointmentPanel #bookingBenefits').evaluate(el=>{el.hidden=false;});
 await expect(page.locator('.booking-benefit-group[data-benefit-kind="points"]')).toBeVisible();
 // Benefits load independently of the revision probe. A paused clock cannot
 // advance the next poll until this HTTP read and its reconciliation finish.
 await expect.poll(()=>syncProbes).toBe(1);
 await page.clock.runFor(3001);
 expect(syncProbes).toBe(1);
 expect(await page.evaluate(()=>window.completedBookingSyncs)).toBe(0);
 releaseInitialProbe();
 await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(1);
 await page.evaluate(()=>BookingBenefits.setSelection([{kind:'points',id:'P'},{kind:'event',id:'E'}]));
 await page.locator('#memberNote').fill('保留的預約草稿');
 features={booking:true,events:true};revision='2';await page.clock.runFor(30001);
 await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(2);
 await expect(page.locator('.booking-benefit-group[data-benefit-kind="points"]')).toHaveCount(0);
 await expect(page.locator('.booking-benefit-group[data-benefit-kind="event"]')).toBeVisible();
 await expect(page.locator('#membershipProgress')).toBeHidden();
 expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([{kind:'event',id:'E'}]);
 await page.evaluate(()=>BookingBenefits.clearSelection());
 await expect(page.locator('#bookingBenefitsStatus')).not.toContainText('集點卡');
 await expect(page.locator('#bookingBenefits')).not.toContainText(/點數仍在讀取/);
 await page.evaluate(()=>{document.getElementById('bookingBenefits').hidden=true;document.getElementById('appointmentPanel').classList.add('hidden');});
 await page.locator('#bookingAccessibleToggle').click();
 await page.locator('#bookingAccessibleUpload').click();
 await expect(page.locator('#snapshotTicketFields')).toBeVisible();
 await expect(page.locator('[data-snapshot-kind="points"]')).toHaveCount(0);
 await page.locator('[data-snapshot-kind="event"]').check();
 await expect(page.locator('#snapshotTicketSelectionSummary')).not.toContainText('集點卡');
 features={booking:true};revision='3';await page.clock.runFor(30001);
 await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(3);
 await expect(page.locator('#bookingAccessibleToggle')).toBeHidden();
 await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
 await expect(page.locator('#bookingReceiptModal')).toBeHidden();
 await expect(page.locator('#snapshotTicketFields')).toBeHidden();
 await expect(page.locator('#bookingAccessibleTicketHeading')).toBeHidden();
 expect(await page.locator('[data-snapshot-id]:checked').count()).toBe(0);
 features={booking:true,points:true};revision='4';await page.clock.runFor(30001);
 await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(4);
 await expect(page.locator('#bookingAccessibleToggle')).toBeVisible();
 await page.locator('#bookingAccessibleToggle').click();
 await page.locator('#bookingAccessibleUpload').click();
 await expect(page.locator('#snapshotTicketFields')).toBeVisible();
 await expect(page.locator('[data-snapshot-kind="points"]')).toHaveCount(1);
 await expect(page.locator('[data-snapshot-kind="event"]')).toHaveCount(0);
 await expect(page.locator('#snapshotTicketSelectionSummary')).not.toContainText('活動票券');
 await page.locator('#bookingReceiptClose').click();
 await page.locator('#bookingAccessibleToggle').click();
 features={booking:true,calendar:true};revision='5';await page.clock.runFor(30001);
 await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(5);
 await expect(page.locator('#bookingAccessibleToggle')).toBeVisible();
 await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','false');
 features={points:true};if(!scheduled)revision='6';await page.clock.runFor(30001);
 await expect(page.locator('#bookingView')).toBeHidden();await expect(page.locator('#bookingReceiptModal')).toBeHidden();
 expect(await page.locator('#memberNote').inputValue()).toBe('保留的預約草稿');
 if(scheduled){
  await expect(page.locator('#bookingView')).toHaveAttribute('inert','');
  await expect(page.locator('#businessWindowStatus')).toContainText('尚未到使用開始時間');
  features={booking:true,calendar:true};await page.clock.runFor(60001);
  await expect.poll(()=>page.evaluate(()=>window.completedBookingSyncs)).toBe(6);
  await expect(page.locator('#businessWindowStatus')).toHaveCount(0);
  await expect(page.locator('#bookingView')).toBeVisible();
 }
 await page.evaluate(()=>stopSync());
 expect(calls.filter(b=>b.action==='platform.business.public').every(b=>b.business==='merchant-a')).toBe(true);
 expect(calls.filter(b=>b.action==='platform.business.public').slice(1).every(b=>!b.feature)).toBe(true);
 expect(errors).toEqual([]);
 await info.attach('member-grants-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});

test('AC-MEMBER-003: MemberSystem updates member cross-module links on revision changes with no idle public reads',async({page})=>{
 let features={membership:true,points:true,events:true},revision='1';let reads=0;
 await page.clock.install({time:new Date('2026-11-07T00:00:00Z')});
 await page.route('https://fixture.supabase.co/**',route=>{
  if(!route.request().url().startsWith('https://fixture.supabase.co/'))return route.abort();
  const b=route.request().postDataJSON();
  if(b.action==='platform.business.public'){reads++;return route.fulfill({json:{ok:true,data:{business:'merchant-a',name:'QA',features,line:{memberChannelId:'2010787602',memberLiffId:'2010787602-Merchant'}}}});}
  return route.fulfill({json:{ok:true,data:{revision,state:'claimed'}}});
 });
 await page.goto(base+'/member/?business=merchant-a');
 for(const file of ['business-context.js','member-system.js'])await page.addScriptTag({url:base+'/'+file});
 await page.clock.pauseAt(new Date('2026-11-07T00:01:00Z'));
 await page.evaluate(async()=>{
  window.initializedLiffIds=[];
  window.liff={init:async({liffId})=>{window.initializedLiffIds.push(liffId);},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic'};
  const config={supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture',memberLiffId:'member'};
  await BusinessContext.configure(config);await MemberSystem.signIn(config,'member');
  window.syncMetrics=[];
  window.addEventListener('member-system:sync-metrics',event=>window.syncMetrics.push(event.detail));
  const view=document.getElementById('memberView');view.classList.remove('hidden');
  view.insertAdjacentHTML('beforeend','<a id="pointsLink" href="/points/?business=merchant-a">集點卡</a><a id="eventsLink" href="/event/?business=merchant-a">活動票券</a>');
  window.stopSync=MemberSystem.subscribeRealtime(config,'member',async()=>{});
 });
 await page.clock.runFor(1);
 await expect.poll(()=>page.evaluate(()=>window.syncMetrics.length)).toBeGreaterThan(0);
 await expect(page.locator('#pointsLink')).toBeVisible();
 const initialReads=reads,initialProbes=await page.evaluate(()=>window.syncMetrics.length);
 // Settle each authorized 30s revision read before advancing the next interval,
 // so the controlled clock cannot outrun an in-flight HTTP deadline.
 for(let i=0;i<3;i++){
  const completed=await page.evaluate(()=>window.syncMetrics.length);
  await page.clock.runFor(30000);
  await expect.poll(()=>page.evaluate(()=>window.syncMetrics.length)).toBeGreaterThan(completed);
 }
 expect(reads).toBe(initialReads);
 expect(await page.evaluate(n=>window.syncMetrics.slice(n).every(m=>m.changed===false),initialProbes)).toBe(true);
 features={membership:true,events:true};revision='2';await page.clock.runFor(30001);
 await expect(page.locator('#pointsLink')).toBeHidden();await expect(page.locator('#eventsLink')).toBeVisible();
 features={membership:true,points:true};revision='3';await page.clock.runFor(30001);
 await expect(page.locator('#pointsLink')).toBeVisible();await expect(page.locator('#eventsLink')).toBeHidden();
 await page.evaluate(()=>stopSync());
});

for(const [sameRevision,scheduled] of [[true,false],[false,false],[true,true]])test((scheduled?'AC-493-06 ':'')+'AC457-014: regrant restores real profile and native practice after authenticated reads, same revision '+sameRevision,async({page})=>{
 const calls=[],errors=[];
 const profile={lineUserId:'synthetic-member',status:'active',profileComplete:true,membershipRequired:false,
  surname:'陳',salutation:'mr',birthday:'05-12',phone:'+819012345678',phoneVerificationRequired:true,phoneVerificationCountryCodes:['+886']};
 let membership=true,revision='1',hold;
 const sync=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
 const reads=action=>calls.filter(c=>c.action===action).length;
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://**',route=>route.abort());
 await page.route(base+'/member/?*',route=>route.fulfill({path:path.join(root,'member/index.html')}));
 await page.route('**/config/config.json',route=>route.fulfill({json:{supabaseUrl:'https://fixture.supabase.co',
  supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'}}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic'};"}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const body=route.request().postDataJSON();calls.push(body);
  if(scheduled&&!membership&&['user.member.sync.status','platform.business.public'].includes(body.action))return route.fulfill(notStarted);
  if(body.action==='platform.business.public')return route.fulfill({json:{ok:true,data:{business:'merchant-a',name:'QA',
   features:{membership,points:true},line:{memberLiffId:'2010787602-Merchant'}}}});
  if(body.action==='user.member.sync.status'&&!membership)return route.fulfill({status:403,json:{ok:false,error:{code:'FEATURE_DISABLED',message:'未開通'}}});
  if(body.action==='user.member.bootstrap'&&hold)await hold.promise;
  return route.fulfill({json:{ok:true,data:{revision,state:'claimed',profile,phoneVerificationRequired:true}}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/member/?business=merchant-a');
 const edit=page.locator('#editAllProfileButton'),view=page.locator('#memberView'),reason=page.locator('#allProfileReason');
 await expect(view).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>window.MemberSystem.getRealtimeStatus('member'))).toBe('SUBSCRIBED');
 await expect(edit).toBeEnabled();
 // This merchant has tier benefits. The first step must block editing
 // until the user explicitly skips benefits or completes the tier tour.
 const reachProfile=async()=>{
  const skip=page.locator('[data-skip-practice-tier]');
  await expect(page.locator('[data-practice-spotlight]')).toBeVisible();
  await expect(skip).toHaveText('略過優惠');
  await edit.click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  await expect(edit).not.toBeFocused();
  await skip.click();
  await expect(edit).toHaveAttribute('data-native-practice-target','true');
 };
 if(!sameRevision){
  await page.locator('#openMemberTour').click();
  await reachProfile();
 }
 await edit.click();
 await expect(page.locator('#allProfileSurname')).toHaveValue(sameRevision?'陳':'示例');
 if(!sameRevision){
  await page.locator('#allProfileSurname').fill('林');
  await expect(reason).toHaveAttribute('data-native-practice-target','true');
 }
 await reason.fill('暫存的舊資料');
 await expect(reason).toHaveValue('暫存的舊資料');
 membership=false;
 await sync();
 await expect.poll(()=>page.evaluate(()=>window.MemberSystem.getRealtimeStatus('member'))).toBe('CHANNEL_ERROR');
 await expect(view).toBeHidden();
 if(scheduled)await expect(page.locator('#businessWindowStatus')).toContainText('尚未到使用開始時間');
 await expect(edit).toBeDisabled();
 await expect(reason).toHaveValue('');
 await expect(page.locator('#allProfileStoredPhone')).toHaveText('');
 await expect(page.locator('#nativePagePracticeNotice')).toHaveCount(0);
 await expect(page.locator('[data-practice-spotlight]')).toHaveCount(0);
 const previous=reads('user.member.bootstrap');
 membership=true;
 if(!sameRevision)revision='2';
 hold=Promise.withResolvers();
 try{
  await sync();
  await expect.poll(()=>reads('user.member.bootstrap')).toBe(previous+1);
  await expect(view).toBeHidden();
  await expect(edit).toBeDisabled();
 }finally{hold.resolve();hold=null;}
 await expect(view).toBeVisible();
 if(scheduled)await expect(page.locator('#businessWindowStatus')).toHaveCount(0);
 await expect(edit).toBeEnabled();
 await page.locator('#openMemberTour').click();
 await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await reachProfile();
 await edit.click();
 await expect(page.locator('#allProfileSurname')).toHaveAttribute('data-native-practice-target','true');
 await expect(page.locator('#allProfileSurname')).toHaveValue('示例');
 await expect(reason).toHaveValue('');
 await page.locator('#closeAllProfileEditButton').click();
 await page.locator('#nativePagePracticeNotice button').click();
 await expect(page.locator('[data-practice-spotlight]')).toHaveCount(0);
 expect(reads('user.member.bootstrap')).toBe(previous+1);
 await edit.click();
 await expect(page.locator('#allProfileStoredPhone')).toHaveText(profile.phone);
 await expect(reason).toHaveValue('');
 expect(reads('user.member.card.open')).toBe(1);
 expect(reads('user.member.profile.save')+reads('user.member.phone.send')).toBe(0);
 expect(calls.filter(c=>['user.member.bootstrap','user.member.sync.status'].includes(c.action))
  .every(c=>c.business==='merchant-a'&&c.idToken==='synthetic')).toBe(true);
 expect(errors).toEqual([]);
});
