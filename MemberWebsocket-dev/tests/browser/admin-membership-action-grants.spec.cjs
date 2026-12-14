const {test, expect} = require('playwright/test');
const {startFixture, fixture, version} = require('./admin-fixture.cjs');

let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('Without usage history, delegated status and removal are reachable from the member roster only', async({page}, info)=>{
 const data=fixture();
 data.features={membership:true};
 data.operatorCapabilities={memberRecords:false,memberActions:{
   status:true,remove:false,forceLogout:false,grantPresets:false,
 }};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.setViewportSize({width:390,height:844});
 const url=host.base+'/admin/?run='+encodeURIComponent(info.testId);
 await page.goto(url);
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#memberDirectoryTab').click();
 const row=page.locator('#memberTableBody tr').filter({hasText:'TEST1'});
 await expect(page.locator('#memberUsageTab')).toBeHidden();
 await expect(row.getByRole('button',{name:'會員 360'})).toHaveCount(0);
 await row.getByRole('button',{name:'修改狀態'}).click({timeout:4000});
 await expect(row.getByRole('button',{name:'移除會員全部資料'})).toHaveCount(0);
 await expect(row.getByRole('button',{name:'強制下線'})).toHaveCount(0);
 await expect(page.locator('#manageGrantMessagesButton')).toBeHidden();
 await page.locator('#memberStatus').selectOption('disabled');
 await page.locator('#saveMemberButton').click();
 await expect(row).toContainText('已停用');
 expect(data.calls.filter(x=>x.action==='admin.member.update').map(x=>x.payload)).toEqual([
  {lineUserId:'test:member-1',status:'disabled',expectedUpdatedAt:version},
 ]);
 expect(data.calls.some(x=>x.action==='admin.member-records.list')).toBe(false);

 data.operatorCapabilities.memberActions={status:false,remove:true,forceLogout:false,grantPresets:false};
 await page.reload();
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#memberDirectoryTab').click();
 await expect(row.getByRole('button',{name:'修改狀態'})).toHaveCount(0);
 page.on('dialog',dialog=>dialog.type()==='prompt'?dialog.accept('TEST1'):dialog.accept());
 await row.getByRole('button',{name:'移除會員全部資料'}).click();
 await expect(row).toHaveCount(0);
 expect(data.calls.filter(x=>x.action==='admin.member.remove').map(x=>x.payload)).toEqual([
  {lineUserId:'test:member-1',confirmMemberCode:'TEST1'},
 ]);
 expect(data.calls.some(x=>x.action==='admin.member-records.list')).toBe(false);
});

test('Downline and preset permissions stay separate, and a refreshed grant closes the preset editor', async({page},info)=>{
 const data=fixture();
 data.features={membership:true};
 data.operatorCapabilities={memberRecords:true,memberActions:{
   status:false,remove:false,forceLogout:true,grantPresets:true,
 }};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#memberDirectoryTab').click();
 const row=page.locator('#memberTableBody tr').filter({hasText:'TEST1'});
 await expect(row.getByRole('button',{name:'會員 360'})).toBeVisible();
 await row.getByRole('button',{name:'會員 360'}).click();
 const records=page.locator('#memberRecordsModal');
 await expect(records).toBeVisible();
 await expect(records.getByRole('button',{name:'狀態',exact:true})).toHaveCount(0);
 await expect(records.getByRole('button',{name:'移除會員全部資料'})).toHaveCount(0);
 await page.locator('#closeMemberRecordsModal').click();
 page.once('dialog',dialog=>dialog.accept());
 await row.getByRole('button',{name:'強制下線'}).click();
 await expect(row).toContainText('下線');
 await expect.poll(()=>data.members[0].isOnline).toBe(false);
 expect(data.members[0].status).toBe('active');

 const presets=page.locator('#manageGrantMessagesButton');
 await presets.click();
 await page.locator('#messagePresetTitle').fill('偽資料：服務時數');
 await page.locator('#messagePresetBody').fill('本次已補登服務時數。');
 await page.locator('#saveMessagePresetButton').click();
 await expect.poll(()=>data.messagePresets.length).toBe(1);
 const payload={features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
   operatorCapabilities:{...data.operatorCapabilities,memberActions:{...data.operatorCapabilities.memberActions,grantPresets:false}}};
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),payload);
 await expect(page.locator('#messagePresetModal')).toBeHidden();
 await expect(presets).toBeHidden();
 expect(data.calls.filter(x=>x.action==='admin.grant-message-presets.save')).toHaveLength(1);
 expect(data.calls.filter(x=>x.action==='admin.member.force-logout')).toHaveLength(1);
});

test('ordinary merchant administrator needs direct award permission and can opt into LINE once',async({page},info)=>{
 const data=fixture(),member=data.members[0],eventId='70000000-0000-4000-8000-000000000011';
 Object.assign(member,{lineUserId:'U'+'4'.repeat(32),isTestAccount:false});
 data.features={membership:true,events:true};
 data.operatorCapabilities={memberRecords:true,directEventAward:false};
 data.directAwardFixture={tickets:[{eventId,title:'合成發放票券',type:'coupon',endsOn:null,minimumTierLabel:'最低：合成銀級'}]};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.setViewportSize({width:320,height:740});
 await page.goto(host.base+'/admin/?directAwardScope=1&run='+encodeURIComponent(info.testId));
 await page.evaluate(()=>document.documentElement.style.fontSize='125%');
 await page.locator('#memberDirectoryTab').click();
 await page.locator('#memberTableBody tr').filter({hasText:'TEST1'}).getByRole('button',{name:'會員 360',exact:true}).click();
 const modal=page.locator('#memberRecordsModal'), award=modal.getByRole('button',{name:'發放活動票券',exact:true});
 const snapshot=enabled=>({features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{...data.operatorCapabilities,directEventAward:enabled}});
 await expect(modal).toBeVisible();
 await expect(award).toHaveCount(0);
 expect(data.calls.filter(c=>c.action.startsWith('admin.member-event-tickets.'))).toHaveLength(0);
 await page.evaluate(v=>window.BusinessWorkspace.apply(v),snapshot(true));
 await expect(award).toBeVisible();
 const form=modal.locator('#directEventAwardForm');
 const opt=form.getByRole('checkbox',{name:'發送 LINE 通知給這位會員'});
 for(const notify of [false,true]){
  await award.click();
  await expect(opt).not.toBeChecked();
  await expect(form.getByRole('option',{name:'合成發放票券（最低：合成銀級）'})).toHaveCount(1);
  await form.getByLabel('活動票券').selectOption(eventId);
  if(notify)await opt.check();
  await form.getByRole('button',{name:'確認發放'}).click();
  await expect(form).toBeHidden();
  await expect(modal.locator('#memberRecordsModalMessage')).toContainText(notify?'LINE 通知已排入':'已發放');
 }
 const writes=data.calls.filter(c=>c.action==='admin.member-event-tickets.issue').map(c=>c.payload);
 expect(writes).toHaveLength(2);
 expect(writes[0]).not.toHaveProperty('notifyLine');
 expect(writes[1]).toMatchObject({lineUserId:member.lineUserId,eventId,notifyLine:true});
 expect(writes[0].requestId).not.toBe(writes[1].requestId);
 await award.click();
 await expect(form).toBeVisible();
 await page.evaluate(v=>window.BusinessWorkspace.apply(v),snapshot(false));
 await expect(award).toHaveCount(0);
 await expect(form).toBeHidden();
});

test('Member 360 only offers the delegated points and service-time grant operations',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,points:true,booking:true};
 data.operatorCapabilities={memberRecords:true,memberGrantOptions:{points:false,serviceTime:false,byService:false}};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#memberDirectoryTab').click();
 await page.locator('#memberTableBody tr').filter({hasText:'TEST1'}).getByRole('button',{name:'會員 360',exact:true}).click();
 const open=page.locator('#memberRecordsModal').getByRole('button',{name:'＋ 發放',exact:true});
 const modal=page.locator('#grantModal');
 const stamps=modal.getByRole('checkbox',{name:'發放集點'});
 const time=modal.getByRole('checkbox',{name:'發放消費服務時間'});
 const mode=modal.locator('#grantMode');
 await expect(open).toHaveCount(0);
 const sync=async (points,serviceTime,byService=false)=>{
  data.operatorCapabilities.memberGrantOptions={points,serviceTime,byService};
  await page.evaluate(d=>window.BusinessWorkspace.apply(d),{features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 };
 await sync(true,false);
 await open.click();
 await expect(stamps).toBeVisible();
 await expect(time).toBeHidden();
 await expect(mode).toBeHidden();
 await stamps.check();
 await modal.locator('[data-grant-point-field="cardId"]').selectOption('card-1');
 await modal.locator('[data-grant-point-field="amount"]').fill('2');
 await sync(false,true);
 await expect(modal).toBeHidden();
 expect(data.calls.filter(x=>x.action==='admin.member-grants.add')).toHaveLength(0);
 await open.click();
 await expect(stamps).toBeHidden();
 await expect(time).toBeVisible();
 await expect(mode).toBeHidden();
 await sync(true,true,true);
 await expect(modal).toBeHidden();
 await open.click();
 await expect(mode).toBeVisible();
 await expect(stamps).toBeVisible();
 await expect(time).toBeVisible();
});

test('membership tier and terms settings follow independent grants and disappear after revoke',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,points:true};
 data.operatorCapabilities={memberRecords:true,membershipSettings:{tiers:false,terms:false}};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#membersTab').click();
 const tier=page.locator('#memberTierSettingsTab'),terms=page.locator('#memberTermsTab');
 const directory=page.locator('#memberDirectoryTab'),termsPanel=page.locator('#memberTermsPanel');
 await expect(tier).toBeHidden();
 await expect(terms).toBeHidden();
 await expect(directory).toBeVisible();
 expect(data.calls.filter(c=>c.action==='admin.terms.list')).toHaveLength(0);
 const apply=async(settings,features=data.features)=>{
  data.features=features;
  data.operatorCapabilities.membershipSettings=settings;
  await page.evaluate(payload=>window.BusinessWorkspace.apply(payload),{features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 };
 await apply({tiers:true,terms:false});
 await expect(tier).toBeVisible();
 await expect(terms).toBeHidden();
 await tier.click();
 await expect(page.locator('#tierSettingsForm')).toBeVisible();
 await apply({tiers:false,terms:true});
 await expect(tier).toBeHidden();
 await expect(page.locator('#tierSettingsForm')).toBeHidden();
 await expect(directory).toHaveAttribute('aria-selected','true');
 await terms.click();
 await expect(termsPanel).toBeVisible();
 await expect.poll(()=>data.calls.filter(c=>c.action==='admin.terms.list').length).toBeGreaterThan(0);
 await apply({tiers:true,terms:false});
 await expect(terms).toBeHidden();
 await expect(termsPanel).toBeHidden();
 await expect(directory).toHaveAttribute('aria-selected','true');
 await apply({tiers:false,terms:false},{membership:false,points:true});
 await expect(termsPanel).toBeHidden();
 await expect(page.locator('#sharedMemberTermsShortcut')).toHaveCount(0);
 await page.reload();
 await expect(page.locator('#adminView')).toBeVisible();
 await expect(page.locator('#sharedMemberTermsShortcut')).toHaveCount(0);
});
