const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('booking message and risk grants do not reopen the shared settings editor',async({page},info)=>{
 const data=fixture();
 const originalNotice=data.settings.bookingNotice;
 data.features={membership:true,booking:true};
 data.operatorCapabilities={bookingSettings:{shared:false,messages:true,risk:false}};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#bookingTab').click();
 const shared=page.locator('#bookingAdminSettingsSubtab');
 const messages=page.locator('#bookingAdminMessagesSubtab');
 const risk=page.locator('#bookingAdminRiskSubtab');
 const queue=page.locator('#bookingAdminQueueSubtab');
 await expect(shared).toBeHidden();
 await expect(risk).toBeHidden();
 await expect(messages).toBeVisible();
 await expect(queue).toBeVisible();
 await messages.click();
 await expect(page.locator('#bookingAdminMessagesForm')).toBeVisible();
 await page.locator('#bookingAdminNotice').fill('尚未儲存的測試字串');
 data.operatorCapabilities.bookingSettings={shared:false,messages:false,risk:true};
 await page.evaluate(d=>window.BusinessWorkspace.apply(d),{features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 await expect(messages).toBeHidden();
 await expect(page.locator('#bookingAdminMessagesForm')).toBeHidden();
 await expect(queue).toHaveAttribute('aria-selected','true');
 await risk.click();
 await expect(page.locator('#bookingAdminRiskPanel')).toBeVisible();
 await expect(page.locator('#bookingAdminRiskOpenAdvanceSettings')).toBeHidden();
 data.operatorCapabilities.bookingSettings.messages=true;
 await page.evaluate(d=>window.BusinessWorkspace.apply(d),{features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 await messages.click();
 await expect(page.locator('#bookingAdminNotice')).toHaveValue(originalNotice);
 expect(data.calls.some(x=>x.action==='admin.booking.messages.save')).toBe(false);
});

test('revoking no-show settings discards the draft and restores the current saved policy',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 data.operatorCapabilities={bookingSettings:{shared:false,messages:false,risk:true}};
 data.noShowRisk={policy:{enabled:false,lookback_days:90,threshold_count:3,grace_minutes:0,duration_count:1,duration_unit:'weeks',contact_text:'舊聯絡方式',version:'old'},events:[],restrictions:[]};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#bookingTab').click();
 const risk=page.locator('#bookingAdminRiskSubtab'),threshold=page.locator('#bookingRisk-threshold_count');
 await risk.click();
 await expect(page.locator('#bookingRisk-contact_text')).toHaveCount(0);
 await expect(threshold).toHaveValue('3');
 await threshold.fill('9');
 const grant=async risk=>{
  data.operatorCapabilities.bookingSettings.risk=risk;
  await page.evaluate(d=>window.BusinessWorkspace.apply(d),{features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 };
 await grant(false);
 await expect(risk).toBeHidden();
 await expect(page.locator('#bookingRiskSettings')).toHaveCount(0,{timeout:2500});
 await expect(page.locator('#bookingAdminQueueSubtab')).toHaveAttribute('aria-selected','true');
 data.noShowRisk.policy={...data.noShowRisk.policy,threshold_count:5,contact_text:'最新已儲存的聯絡方式',version:'new'};
 await grant(true);
 await risk.click();
 await expect(threshold).toHaveValue('5');
 await expect(page.locator('#bookingRisk-contact_text')).toHaveCount(0);
 expect(data.calls.filter(x=>x.action==='admin.booking.risk.get')).toHaveLength(1);
 expect(data.calls.some(x=>x.action==='admin.booking.risk.save')).toBe(false);
});

test('booking load timeout gives a usable error and the next refresh recovers',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 host.sessions.set(info.testId,data);
 await page.addInitScript(()=>{
  const realFetch=window.fetch.bind(window);
  const schedule=window.setTimeout.bind(window);
  window.fixtureBookingReadUnavailable=true;
  window.setTimeout=(fn,ms,...args)=>schedule(fn,ms===15000&&String(fn).includes('controller.abort()')?250:ms,...args);
  window.fetch=(input,init)=>{
   const action=typeof init?.body==='string'?JSON.parse(init.body).action:'';
   if(action!=='admin.booking.bootstrap'||!window.fixtureBookingReadUnavailable||!init.signal)return realFetch(input,init);
   return new Promise((resolve,reject)=>{
    if(init.signal.aborted)reject(init.signal.reason);
    else init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
   });
  };
 });
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#bookingTab').click();
 const status=page.locator('#bookingAdminSyncStatus');
 await expect(status).toHaveText('預約資料讀取逾時，請重新整理後再試。');
 await expect(page.locator('#bookingAdminQueueMessage')).toHaveText('預約資料讀取逾時，請重新整理後再試。');
 await page.evaluate(()=>{
  window.fixtureBookingReadUnavailable=false;
  window.dispatchEvent(new Event('member-admin:frontdesk-rejection-settings-updated'));
 });
 await expect(status).toHaveText(/^已同步/);
 await expect(status).not.toHaveClass(/error/);
 await expect(page.locator('#bookingAdminQueueMessage')).not.toContainText('讀取逾時');
 expect(data.calls.filter(x=>x.action==='admin.booking.bootstrap')).toHaveLength(1);
});


test('merchant reply settings use one verified shop and clear stale response after a grant revoke',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 data.operatorCapabilities={bookingSettings:{shared:true,messages:false,risk:false}};
 const id='20000000-0000-4000-8000-000000000001';
 data.replySettings={enabled:false,intervalMinutes:60,revision:null,rooms:[{id,name:'合成櫃檯群',selected:false}],reviews:[{checkedAt:'2026-12-23T10:00:00Z',reason:'source_unverified',count:1}]};
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:780});
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?replySettingsScope=1&run='+encodeURIComponent(info.testId));
 await page.locator('#bookingTab').click();
 await page.locator('#bookingAdminSettingsSubtab').click();
 const section=page.locator('#bookingReplySettings');
 await expect(section).toBeVisible();
 expect(data.calls.some(c=>c.action==='platform.mobilerun.reply.read')).toBe(false);
 await section.locator('summary').click();
 const enabled=section.getByRole('checkbox',{name:'啟用 LINE 預約回覆辨識'});
 await expect(enabled).toBeEnabled();await expect(enabled).not.toBeChecked();
 await expect(section).toContainText('回覆來源待人工確認');
 await expect(section).toContainText('目前儲存設定不會啟動手機或通知會員');
 await enabled.check();await section.getByRole('spinbutton',{name:'檢查間隔（分鐘）'}).fill('25');
 await expect(section.getByRole('checkbox',{name:'合成櫃檯群'})).toHaveCount(0);
 await expect(section).toContainText('自動沿用此商家已設定的所有預約轉傳聊天室（1 個）');
 await section.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(section).toContainText('已儲存辨識設定');
 const saved=data.calls.find(c=>c.action==='platform.mobilerun.reply.save');
 expect(saved.payload).toEqual({business:'fixture-merchant',idToken:'local-fixture',enabled:true,intervalMinutes:25,revision:null});
 expect(await section.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 let release;data.hold={action:'platform.mobilerun.reply.read',wait:new Promise(r=>release=r)};
 await section.getByRole('button',{name:'重新讀取',exact:true}).click();
 await expect.poll(()=>data.calls.filter(x=>x.action==='platform.mobilerun.reply.read').length).toBe(2);
 data.operatorCapabilities.bookingSettings.shared=false;
 await page.evaluate(d=>window.BusinessWorkspace.apply(d),{features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:data.operatorCapabilities});
 await expect(section).toBeHidden();release();
 await expect(section).toBeHidden();
 expect(data.calls.filter(x=>x.action==='platform.mobilerun.reply.save')).toHaveLength(1);
});
