const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');
const shell='<main id="merchant"><nav role="tablist" data-line-feature-nav></nav><div data-line-feature-content></div><p data-line-feature-status></p></main><div id="review"></div>';
const features={membership:true,points:true,events:true,calendar:true,booking:true};
const config={supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic',business:'shop-a'};
async function prepare(page){
 await page.route('https://fixture.test/',route=>route.fulfill({contentType:'text/html',body:shell}));
 await page.goto('https://fixture.test/');
 await page.addStyleTag({content:read('theme.css')});
 await page.addStyleTag({content:read('admin/business-line-settings.css')});
 await page.addScriptTag({content:read('admin/technician-portal-admin.js')});
 await page.addScriptTag({content:read('admin/business-line-settings.js')});
}
async function adapt(page,features){
 await page.evaluate(features=>{
  window.lineRequests=[];
  const state={version:8,canEditSettings:true,technician:{enabled:true,liffId:'2010999999-tech',
   loginChannelId:'2010999999',messagingChannelId:'2010888888',oaId:'@desktech',hasChannelAccessToken:true}};
  window.techSettingsState=state;
  window.BusinessLineSettings.mount({root:document.querySelector('#merchant'),centralizedSharedSettings:true,data:{tenant:{
   id:'merchant-a',slug:'shop-a',status:'active',version:1,line:{},features,settingsPermissions:{memberLineSettings:true}
  }},request:async(action,payload)=>{
   lineRequests.push({action,payload});
   if(action==='platform.technician.get')return state;
   if(action==='platform.technician.settings.save'){
    Object.assign(state.technician,payload.settings,{hasChannelAccessToken:true});state.version++;
   }
   return state;
  }});
 },features);
}
test('AC-TA-001 merchant LINE tab is independent, lazy, validates Channel, and never shows saved token',async({page})=>{
 await page.setViewportSize({width:390,height:850});await prepare(page);await adapt(page,features);
 await expect(page.getByRole('tab')).toHaveText(['會員卡','集點卡','活動票券','活動日曆','預約','技師']);
 expect(await page.evaluate(()=>lineRequests)).toEqual([]);
 await page.getByRole('tab',{name:'技師',exact:true}).click();
 const panel=page.getByRole('tabpanel',{name:'技師'});
 await expect(panel.getByRole('heading',{name:'技師｜LINE 設定'})).toBeVisible();
 await expect(panel.locator('input[name=channelAccessToken]')).toHaveValue('');
 await expect(panel.getByRole('link',{name:'開啟技師申請入口'})).toHaveAttribute('href','https://liff.line.me/2010999999-tech?business=shop-a');
 await expect(panel.locator('code').first()).toHaveText('https://fixture.test/technician/?business=shop-a');
 await panel.getByRole('textbox',{name:'通知 Messaging API Channel ID'}).fill('2010777777');
 await panel.getByRole('button',{name:'驗證並儲存技師 LINE 設定'}).click();
 await expect(panel.getByRole('status')).toContainText('需要已驗證');
 expect(await page.evaluate(()=>lineRequests.map(x=>x.action))).toEqual(['platform.technician.get']);
 await panel.locator('input[name=channelAccessToken]').fill('new-synthetic-credential');
 await panel.getByRole('button',{name:'驗證並儲存技師 LINE 設定'}).click();
 await expect(panel.getByRole('status')).toHaveText('已儲存技師 LINE 設定。');
 await expect(panel.locator('input[name=channelAccessToken]')).toHaveValue('');
 expect(await page.evaluate(()=>lineRequests[1])).toEqual({action:'platform.technician.settings.save',payload:{
  channelAccessToken:'new-synthetic-credential',expectedVersion:8,settings:{enabled:true,liffId:'2010999999-tech',
   loginChannelId:'2010999999',messagingChannelId:'2010777777',oaId:'@desktech'}
 }});
});
test('AC-TA-002 booking grant is needed and delegated LINE read does not expose owner controls',async({page})=>{
 await prepare(page);await adapt(page,{...features,booking:false});
 await expect(page.getByRole('tab',{name:'技師',exact:true})).toHaveCount(0);
 await page.evaluate(()=>window.BusinessLineSettings.clear({preserveAdminNotice:true}));
 await adapt(page,features);
 await page.evaluate(()=>{techSettingsState.canEditSettings=false;});
 await page.getByRole('tab',{name:'技師',exact:true}).click();
 await expect(page.getByText('只有商家負責人可以修改技師 LINE 入口與通知憑證。')).toBeVisible();
 await expect(page.locator('#merchant-businessLineSection-technician input')).toHaveCount(0);
});
test('AC-TA-003 one approval links the roster and preserves other drafts; revocation clears them',async({page})=>{
 await prepare(page);
 let status='pending';const requests=[];
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',route=>{
  const body=route.request().postDataJSON();requests.push(body);
  if(body.action==='platform.technician.review'){
   status=body.status;
   return route.fulfill({json:{ok:true,data:{createdTechnicianId:'tech-one'}}});
  }
  return route.fulfill({json:{ok:true,data:{version:2,canReview:true,technicians:status==='approved'?[{id:'tech-one',name:'小江技師'}]:[],
   reviewServices:[{id:'service-a',name:'腳底按摩'}],
   applications:[{id:'pending-row',displayName:'技師小江',status,version:1,technicianId:status==='approved'?'tech-one':null},
   {id:'second-row',displayName:'技師小安',status:'pending',version:2,technicianId:null}]}}});
 });
 await page.evaluate(config=>{
  window.MemberAdminSession={get:()=>({idToken:'synthetic',config})};
  window.applicantEvents=[];
  document.addEventListener('technician-applications-updated',e=>applicantEvents.push(e.detail));
  window.dispatchEvent(new CustomEvent('booking-admin:technicians-open',{detail:{root:document.getElementById('review'),business:'shop-a'}}));
 },config);
 const review=page.locator('#review');
 const first=review.locator('[data-technician-application="pending-row"]');
 const second=review.locator('[data-technician-application="second-row"]');
 await expect(first.getByText('審核狀態：待審核')).toBeVisible();
 await second.getByRole('textbox',{name:'技師名稱'}).fill('小安未儲存草稿');
 await second.getByRole('combobox',{name:'技師性別'}).selectOption('male');
 await second.getByRole('spinbutton',{name:'顯示排序'}).fill('12');
 await second.getByRole('checkbox',{name:'腳底按摩'}).check();
 await first.getByRole('textbox',{name:'技師名稱'}).fill('小江技師');
 await first.getByRole('combobox',{name:'技師性別'}).selectOption('female');
 await first.getByRole('button',{name:'核准並建立技師'}).click();
 await expect(review.getByRole('status')).toContainText('請勾選至少一項');
 expect(requests).toHaveLength(1);
 await first.getByRole('checkbox',{name:'腳底按摩'}).check();
 await first.getByRole('button',{name:'核准並建立技師'}).click();
 await expect(first.getByText('審核狀態：已核准')).toBeVisible();
 await expect(second.getByRole('textbox',{name:'技師名稱'})).toHaveValue('小安未儲存草稿');
 await expect(second.getByRole('combobox',{name:'技師性別'})).toHaveValue('male');
 await expect(second.getByRole('spinbutton',{name:'顯示排序'})).toHaveValue('12');
 await expect(second.getByRole('checkbox',{name:'腳底按摩'})).toBeChecked();
 expect(requests.map(r=>r.action)).toEqual(['platform.technician.get','platform.technician.review','platform.technician.get']);
 expect(requests[1]).toEqual({action:'platform.technician.review',idToken:'synthetic',business:'shop-a',
  applicationId:'pending-row',expectedVersion:1,status:'approved',requestId:expect.any(String),roster:{name:'小江技師',gender:'female',sortOrder:0,allowedServiceIds:['service-a']}});
 expect(await page.evaluate(()=>applicantEvents.at(-1))).toEqual({business:'shop-a',applicants:[{id:'pending-row',displayName:'技師小江',assignable:false,technicianId:'tech-one'}]});
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking-admin:technicians-revoke',{detail:{root:document.getElementById('review')}})));
 await expect(review).toBeEmpty();
 expect(await page.evaluate(()=>applicantEvents.at(-1))).toEqual({business:'shop-a',applicants:[],unavailable:true});
});
test('AC-TA-004 a late read cannot restore applicant names after booking access is revoked',async({page})=>{
 await prepare(page);
 let response;
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',route=>{
  return new Promise(resolve=>{response=()=>{resolve(route.fulfill({json:{ok:true,data:{version:1,canReview:true,
    applications:[{id:'old',displayName:'不可重現的人員',status:'approved',version:1}],technicians:[]}}}));};});
 });
 await page.evaluate(config=>{
  window.MemberAdminSession={get:()=>({idToken:'synthetic',config})};
  window.dispatchEvent(new CustomEvent('booking-admin:technicians-open',{detail:{root:document.getElementById('review'),business:'shop-a'}}));
 },config);
 await expect.poll(()=>typeof response).toBe('function');
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking-admin:technicians-revoke')));
 const done=page.waitForResponse('https://fixture.supabase.co/functions/v1/platform-api');
 response(); await done;
 await expect(page.locator('#review')).toBeEmpty();
});
test('AC-TA-005 root technician page is next to other admin tabs and closes/clears on scope change',async({page})=>{
 await prepare(page);
 await page.evaluate(({html,config})=>{
  const source=new DOMParser().parseFromString(html,'text/html');
  function copy(selector){return document.importNode(source.querySelector(selector),true);}
  const admin=document.createElement('main');admin.id='adminView';
  admin.append(copy('.surface-nav'),copy('#technicianPanel'),copy('#lineSettingsPanel'),copy('#clientPageTitleShortcut'));
  const members=document.createElement('section');members.id='membersPanel';members.className='panel';members.setAttribute('role','tabpanel');
  admin.append(members);document.body.replaceChildren(admin);
  window.MemberAdminSession={get:()=>({idToken:'synthetic',config})};
  window.techEvents=[];
  window.addEventListener('booking-admin:technicians-open',event=>techEvents.push(['open',event.detail.business,event.detail.root.id]));
  window.addEventListener('booking-admin:technicians-revoke',event=>techEvents.push(['revoke',event.detail.business,event.detail.root.id]));
  window.history.replaceState({},'', '/?feature=technician');
 },{html:read('admin/index.html'),config});
 let calls=0;
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',route=>{
  if(route.request().postDataJSON()?.action==='platform.technician.get')calls++;
  return route.fulfill({json:{ok:true,data:{version:2,canReview:true,technicians:[],
   applications:[{id:'pending-row',displayName:'技師甲',status:'pending',version:1,technicianId:null}]}}});
 });
 await page.addScriptTag({content:read('admin/business-workspace.js')});
 await expect(page.locator('#technicianTab')).toBeHidden();
 await page.evaluate(features=>{
  window.BusinessLineSettings=undefined;
  window.BusinessWorkspace.apply({features,business:{slug:'shop-a',name:'甲'}});
  window.dispatchEvent(new Event('member-admin-ready'));
 },features);
 const tab=page.getByRole('tab',{name:'技師',exact:true});
 await expect(tab).toHaveAttribute('aria-selected','true');
 await expect(page.getByRole('tabpanel',{name:'技師',exact:true})).toBeVisible();
 await expect(page.getByRole('tabpanel',{name:'技師',exact:true}).locator('#technicianRosterRoot')).toHaveCount(1);
 await expect(page.getByText('技師甲')).toBeVisible();
 expect(calls).toBe(1);
 await page.getByRole('tab',{name:'會員卡',exact:true}).click();
 await expect(page.locator('#technicianPanel')).toBeHidden();
 await page.evaluate(()=>window.dispatchEvent(new Event('booking-admin:technicians-refresh-requested')));
 expect(calls).toBe(1);
 await tab.click();await expect(page.locator('#technicianPanel')).toBeVisible();
 await page.evaluate(features=>window.BusinessWorkspace.apply({features:{...features,booking:false},business:{slug:'shop-a',name:'甲'}}),features);
 await expect(page.locator('#technicianTab')).toBeHidden();
 await expect(page.locator('#technicianPanel')).toBeHidden();
 await expect(page.locator('#technicianReviewRoot')).toBeEmpty();
 expect(await page.evaluate(()=>techEvents.at(-1))).toEqual(['revoke','shop-a','technicianReviewRoot']);
});
test('AC-TA-006 legacy admin keeps access to the technician roster without reading applicants',async({page})=>{
 await prepare(page);
 await page.evaluate(html=>{
  const source=new DOMParser().parseFromString(html,'text/html');
  const admin=document.createElement('main');admin.id='adminView';
  admin.append(document.importNode(source.querySelector('.surface-nav'),true),document.importNode(source.querySelector('#technicianPanel'),true));
  document.body.replaceChildren(admin);
  window.MemberAdminSession={get:()=>({idToken:'legacy',config:{}})};
  window.legacyReviewRequests=0;
  window.addEventListener('booking-admin:technicians-open',()=>legacyReviewRequests++);
 },read('admin/index.html'));
 await page.addScriptTag({content:read('admin/business-workspace.js')});
 await page.evaluate(()=>window.dispatchEvent(new Event('member-admin-ready')));
 await page.getByRole('tab',{name:'技師',exact:true}).click();
 const panel=page.getByRole('tabpanel',{name:'技師',exact:true});
 await expect(panel).toBeVisible();
 await expect(panel.getByText('切換至已核准商家後',{exact:false})).toBeVisible();
 await expect(panel.locator('#technicianRosterRoot')).toHaveCount(1);
 expect(await page.evaluate(()=>legacyReviewRequests)).toBe(0);
});

test('technician review searches locally and submits checked services even when they are filtered out',async({page})=>{
 await page.setViewportSize({width:320,height:850});
 await prepare(page);
 await page.evaluate(()=>{
  document.documentElement.dataset.theme='dark';
  const reviewServices=[
   {id:'foot',name:'腳底按摩'},
   {id:'body',name:'身體指壓'},
   {id:'neck',name:'肩頸放鬆'},
   {id:'care',name:'足部修護'},
   {id:'long',name:'手技保養與預約'.repeat(8)},
  ];
  const row={id:'app-local',displayName:'測試技師',status:'pending',version:4};
  window.serviceReviewCalls=[];
  const review=window.TechnicianPortalAdmin.mount(document.getElementById('review'),{
   mode:'review',business:'shop-a',request:async(action,payload)=>{
    window.serviceReviewCalls.push({action,payload});
    if(action==='platform.technician.review'){
      row.status='approved';row.technicianId='new-tech';return {createdTechnicianId:'new-tech'};
    }
    return {canReview:true,reviewServices,applications:[row],technicians:row.technicianId?[{id:'new-tech',name:'測試技師'}]:[]};
   },
  });
  window.serviceReviewUi=review;
  void review.load();
 });
 const picker=page.getByRole('group',{name:'可服務項目'});
 const search=picker.getByRole('searchbox',{name:'搜尋服務項目'});
 const filter=picker.getByRole('button',{name:'只看已選'});
 await expect(picker.getByText('已選 0 / 5 項')).toBeVisible();
 await search.fill('足部');
 await expect(picker.getByRole('checkbox')).toHaveCount(1);
 expect(await page.evaluate(()=>window.serviceReviewUi.hasUnsaved())).toBe(false);
 await picker.getByRole('checkbox',{name:'足部修護'}).check();
 await expect(picker.getByText('已選 1 / 5 項')).toBeVisible();
 await search.fill('腳底');
 await expect(picker.getByRole('checkbox',{name:'足部修護'})).toHaveCount(0);
 await picker.getByRole('checkbox',{name:'腳底按摩'}).check();
 await expect(picker.getByText('已選 2 / 5 項')).toBeVisible();
 await search.fill('沒有的項目');
 await expect(picker.getByText('找不到符合的項目，請更換搜尋文字。')).toBeVisible();
 await search.fill('');
 await filter.click();
 await expect(filter).toHaveAttribute('aria-pressed','true');
 await expect(picker.getByRole('checkbox')).toHaveCount(2);
 const foot=picker.getByRole('checkbox',{name:'腳底按摩'});
 expect((await foot.locator('..').boundingBox()).height).toBeGreaterThanOrEqual(44);
 await foot.focus();
 await page.keyboard.press('Space');
 await expect(filter).toBeFocused();
 await expect(picker.getByText('已選 1 / 5 項')).toBeVisible();
 await filter.click();
 await foot.check();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.setViewportSize({width:1280,height:900});
 await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
 await search.fill('肩頸');
 await page.getByRole('combobox',{name:'技師性別'}).selectOption('female');
 await search.press('Enter');
 expect(await page.evaluate(()=>window.serviceReviewCalls.map(x=>x.action))).toEqual(['platform.technician.get']);
 await page.getByRole('button',{name:'核准並建立技師'}).click();
 await expect(page.getByText('審核狀態：已核准')).toBeVisible();
 const calls=await page.evaluate(()=>window.serviceReviewCalls);
 expect(calls.map(x=>x.action)).toEqual(['platform.technician.get','platform.technician.review','platform.technician.get']);
 expect(calls[1].payload.roster).toMatchObject({gender:'female',allowedServiceIds:['care','foot']});
});

test('AC-TECH-BADGE-001 scoped pending count keeps the existing tab and hides zero or revoked counts',async({page})=>{
 await page.setViewportSize({width:390,height:850});await prepare(page);
 await page.evaluate(html=>{
  const source=new DOMParser().parseFromString(html,'text/html');
  const admin=document.importNode(source.querySelector('#adminView'),true);
  admin.classList.remove("hidden");
  document.body.replaceChildren(admin);
  document.documentElement.style.fontSize='28px';
  window.badgeSession={idToken:'synthetic',config:{business:'shop-a'}};
  window.MemberAdminSession={get:()=>window.badgeSession};
  window.applyReviewScope=(business,technicianReview,count,native=true)=>window.BusinessWorkspace.apply({
    authorization:native?'platform-root':'merchant',features:{membership:true,booking:true,technician:true},business:{slug:business,name:business},
    operatorCapabilities:{technicianReview},pendingTechnicianReviewCount:count
  });
 },read('admin/index.html'));
 await page.addStyleTag({content:read('admin/styles.css')});
 await page.addStyleTag({content:read('admin/booking-panel.css')});
 await page.addScriptTag({content:read('admin/business-workspace.js')});
 const tab=page.locator('#technicianTab');
 const badge=tab.locator('.booking-nav-count');
 await page.evaluate(()=>applyReviewScope('shop-a',true,128));
 await expect(tab).toHaveAccessibleName('技師，128 筆技師申請待審核');
 await expect(badge).toBeVisible();
 await expect(badge).toHaveText('128');
 expect(await badge.evaluate(el=>el.clientWidth>=el.scrollWidth)).toBe(true);
 await page.evaluate(()=>applyReviewScope('shop-a',true,0));
 await expect(badge).toBeHidden();
 await expect(tab).toHaveAccessibleName('技師');
 await page.evaluate(()=>applyReviewScope('shop-a',false,9));
 await expect(badge).toBeHidden();
 await page.evaluate(()=>applyReviewScope('shop-b',true,53));
 await expect(badge).toBeHidden();
 await page.evaluate(()=>{
  const session=window.badgeSession;
  window.badgeSession=null;
  applyReviewScope('shop-a',true,4);
  window.badgeSession=session;
  window.dispatchEvent(new Event('member-admin-session-ready'));
  window.dispatchEvent(new Event('member-admin-data-refreshed'));
 });
 await expect(badge).toHaveText('4');
 await page.evaluate(()=>{
  applyReviewScope('shop-a',true,null,false);
  const now=Date.now();
  const report=(business,count,observedAt)=>window.dispatchEvent(new CustomEvent('member-system:technician-review-count',{detail:{business,count,observedAt}}));
  const reviewRoot=document.querySelector('#technicianReviewRoot');
  report('shop-a',3,now);
  reviewRoot.dispatchEvent(new CustomEvent('technician-review-count-updated',{bubbles:true,detail:{business:'shop-a',count:1,observedAt:now+1}}));
  report('shop-a',9,now);
  report('shop-b',7,now+2);
 });
 await expect(badge).toHaveText('1');
 await page.evaluate(()=>{
  window.badgeSession=null;
  window.dispatchEvent(new Event('member-admin-session-cleared'));
 });
 await expect(badge).toBeHidden();
});
