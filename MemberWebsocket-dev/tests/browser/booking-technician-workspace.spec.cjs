const {test,expect}=require('playwright/test');
const {startFixture,fixture,version}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>host.close());

test('TECH-ROSTER-001: one top-level technician workspace can approve and provision in one form and preserve legacy unlink/remove safeguards',async({page},info)=>{
  test.setTimeout(45000); // This whole-workspace journey now also saves and reopens a two-month calendar selection.
  await page.setViewportSize({width:390,height:844});
  const run=String(info.testId);
  const fullTechnicianGrants={technicianReview:true,technicianRoster:true,technicianProfile:true,technicianServices:true};
  host.sessions.set(run,{...fixture(),operatorCapabilities:fullTechnicianGrants});
  const writes=[],availabilityWrites=[];
  let avail={version:'a'.repeat(64),schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],noLeaveMonths:[]};
  let simulatePreviousLoginChannel=false,appliedAvailabilityRequest=null;
  let assignments=[
    {id:'app-approved',displayName:'已核准一號',status:'approved',technicianId:null},
    {id:'app-replacement',displayName:'已核准二號',status:'approved',technicianId:null},
    {id:'app-pending',displayName:'待審核人員',status:'pending',technicianId:null,version:1},
    {id:'app-bound',displayName:'他人已分配',status:'approved',technicianId:'tech-2',version:1},
  ];
  await page.route('https://**',route=>route.abort());
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
    await route.fulfill({response,body});
  });
  await page.route(host.base+'/functions/v1/platform-api',async route=>{
    const {action,business,idToken,...payload}=route.request().postDataJSON();
    expect(business).toBe('shop-a');
    expect(idToken).toBe('local-fixture');
    if(action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:assignments.filter(a=>!simulatePreviousLoginChannel||a.id!=='app-bound'),
      rosterLineAccounts:assignments.filter(a=>a.technicianId||a.status==='approved').map(a=>({...a,assignable:!a.technicianId,...(a.status==='suspended'&&a.technicianId?{entranceSuspended:true}:{})})),reviewServices:[{id:'service-1',name:'QA service'}]}}});
    if(action.startsWith('platform.technician.availability.')){
      const manual=host.sessions.get(run)?.technicians.find(x=>x.name.startsWith('手動技師'));
      if(action.endsWith('.get')&&manual?.technicianId===payload.technicianId)
        return route.fulfill({json:{ok:true,data:{version:'b'.repeat(64),schedule:{workStartTime:'18:00',workEndTime:'02:00'},
          vacations:(manual.availability?.vacationDates||[]).map(day=>({id:'initial-leave-'+day,startDate:day,endDate:day,source:'admin'})),
          profileSetup:{hoursConfigured:true,leaveConfigured:true}}}});
      if(action.endsWith('.get')&&payload.technicianId==='new-line-tech')
        return route.fulfill({json:{ok:true,data:{version:'b'.repeat(64),schedule:null,vacations:[]}}});
      expect(payload.technicianId).toBe('tech-1');
      const savedProfile=host.sessions.get(run)?.technicians.find(x=>x.technicianId==='tech-1');
      const patch=savedProfile?.availability;
      if(patch&&savedProfile.requestId!==appliedAvailabilityRequest){
        expect(patch.expectedVersion).toBe(avail.version);
        appliedAvailabilityRequest=savedProfile.requestId;
        avail={version:'b'.repeat(64),schedule:{workStartTime:patch.workStartTime,workEndTime:patch.workEndTime},
          noLeaveMonths:avail.noLeaveMonths,
          vacations:avail.vacations.filter(v=>!(patch.removeVacationDates||[]).includes(v.startDate))
            .concat(patch.vacationDates.map(d=>({id:'avail-'+d,startDate:d,endDate:d,source:'admin',canRemove:false})))};
      }
      if(!action.endsWith('.get')){
        expect(payload.expectedVersion).toBe(avail.version);
        availabilityWrites.push({action,...payload});
        if(action.endsWith('schedule.save')) avail.schedule={workStartTime:payload.workStartTime,workEndTime:payload.workEndTime};
        if(action.endsWith('vacation.save')){
          avail.vacations=avail.vacations.filter(row=>!payload.removeDates.includes(row.startDate));
          avail.vacations.push(...payload.addDates.map(day=>({id:'avail-'+day,startDate:day,endDate:day,source:'admin',canRemove:false})));
        }
        if(action.endsWith('vacation.month-confirm')){
          avail.noLeaveMonths=payload.confirmed?[...avail.noLeaveMonths,payload.month]:avail.noLeaveMonths.filter(m=>m!==payload.month);
        }
        avail.version=(avail.version[0]==='a'?'b':'a').repeat(64);
      }
      return route.fulfill({json:{ok:true,data:avail}});
    }
    const f=host.sessions.get(run), id=payload.technicianId||'new-line-tech';
    writes.push({action,...payload});
    if(action==='platform.technician.review'){
      if(writes.filter(w=>w.action===action).length===1)
        return route.fulfill({status:503,json:{ok:false,error:{message:'暫未確認，請重試。'}}});
      if(payload.status==='suspended'){
        simulatePreviousLoginChannel=true;
        assignments=assignments.map(a=>a.id===payload.applicationId?{...a,status:'suspended',version:a.version+1}:a);
        return route.fulfill({json:{ok:true,data:{}}});
      }
      f.technicians.push({technicianId:id,...payload.roster,isActive:true,updatedAt:version});
      assignments=assignments.map(a=>a.id===payload.applicationId?{...a,technicianId:id,status:'approved'}:a);
      return route.fulfill({json:{ok:true,data:{createdTechnicianId:id}}});
    }
    if(action.endsWith('.unlink')) {
      assignments=assignments.map(a=>a.technicianId===id?{...a,technicianId:null}:a);
      return route.fulfill({json:{ok:true,data:{technicianId:id,unlinked:true,updatedAt:version}}});
    }
    if(action.endsWith('.remove')) {
      if(writes.filter(w=>w.action===action).length===1)
        return route.fulfill({status:409,json:{ok:false,error:{code:'TECHNICIAN_PAIRING_BOOKING_CONFLICT',message:'這位技師已有未完成的預約，請先處理，再取消分配、移除或更換配對。'}}});
      f.technicians=f.technicians.filter(row=>row.technicianId!==id);
      return route.fulfill({json:{ok:true,data:{technicianId:id,removed:true,unlinked:false}}});
    }
    if(action.endsWith('.update')) {
      if(writes.filter(w=>w.action===action).length===1)
        return route.fulfill({status:503,json:{ok:false,error:{message:'暫未確認分配，請重試。'}}});
      const row=f.technicians.find(t=>t.technicianId===id);
      Object.assign(row,{name:payload.name,updatedAt:version});
      assignments=assignments.map(a=>a.id===payload.applicantId?{...a,technicianId:id}:a.technicianId===id?{...a,technicianId:null}:a);
      return route.fulfill({json:{ok:true,data:{updatedTechnicianId:id,technician:row}}});
    }
    if(action.endsWith('.create'))f.technicians.push({technicianId:id,...payload,updatedAt:version});
    assignments=assignments.map(a=>a.id===payload.applicantId?{...a,technicianId:id}:a.technicianId===id?{...a,technicianId:null}:a);
    return route.fulfill({json:{ok:true,data:action.endsWith('.create')?{createdTechnicianId:id}:{updatedTechnicianId:id}}});
  });
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  // The server transport is synthetic; render the real authorization projection
  // that a scoped merchant bootstraps before unlocking the technician tab.
  await page.evaluate(operatorCapabilities=>window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'QA 商家'},
    features:{membership:true,points:true,events:true,calendar:true,booking:true},operatorCapabilities,
  }),fullTechnicianGrants);
  const technicianNav=page.locator('#adminView > .surface-nav > #technicianTab');
  await expect(technicianNav).toHaveText('技師');
  // The independent legacy cancellation extension prefetches once at startup.
  const queueReads=()=>host.sessions.get(run).calls.filter(call=>call.action==='admin.booking.bootstrap').length;
  await expect.poll(queueReads).toBe(1);
  await technicianNav.click();
  await expect(page.locator('#technicianPanel #bookingAdminTechniciansPanel')).toBeVisible();
  await expect(page.locator('#technicianReviewRoot')).toContainText('待審核人員');
  await expect(page.locator('#bookingPanel')).toBeHidden();
  expect(queueReads()).toBe(1);
  await expect(page.locator('#bookingAdminSubtabs').getByRole('tab',{name:/^技師$|預約項目/})).toHaveCount(0);
  await page.locator('#bookingAdminServicesSubtab').click();
  await expect(page.locator('#technicianPanel #bookingAdminServiceList')).toContainText('QA service');
  await page.locator('#bookingAdminTechniciansSubtab').click();
  await expect(page.getByRole('button',{name:'手動新增未綁 LINE 技師'})).toBeVisible();
  const manual=page.locator('.booking-admin-technician-row').filter({hasText:'QA primary'});
  const originalManualEdit=manual.locator('[data-booking-admin-action="edit-technician"]');
  await originalManualEdit.scrollIntoViewIfNeeded();
  const rosterScroll=await page.evaluate(()=>window.scrollY);
  await originalManualEdit.click();
  const editor=page.locator('#bookingAdminTechnicianModal');
  const opener=page.locator('[data-booking-admin-action="edit-technician"]').first();
  const name=editor.getByLabel('技師名稱');
  await expect(editor.getByLabel('顯示排序')).toHaveCount(0);
  const gender=editor.getByLabel('技師性別');
  const close=editor.getByRole('button',{name:'關閉'});
  const save=editor.getByRole('button',{name:'儲存修改'});
  await expect(close).toBeFocused();
  expect(await editor.locator('.booking-admin-technician-identity-fields').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
  expect(await editor.getByRole('button',{name:'全選'}).evaluate(el=>el.offsetHeight)).toBeGreaterThanOrEqual(44);
  expect(await editor.locator('.booking-admin-technician-modal-actions').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
  if(process.env.DOT_VISUAL_OUT) await page.screenshot({path:process.env.DOT_VISUAL_OUT+'/03-admin-technician.png'});
  await page.keyboard.press('Shift+Tab');
  await expect(save).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await name.fill(' ');
  await save.click();
  await expect(editor.locator('#bookingAdminTechnicianModalMessage')).toHaveText('請輸入技師名稱。');
  await name.focus();
  await name.fill('測試名稱');
  await expect(name).toHaveValue('測試名稱');
  await page.keyboard.press('Tab');
  await expect(editor.getByLabel('分配已核准的 LINE 帳號')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(gender).toBeFocused();
  await expect(gender).toHaveValue('');
  await save.click();
  await expect(editor.locator('#bookingAdminTechnicianModalMessage')).toHaveText('請選擇技師性別。');
  await expect(gender).toBeFocused();
  // iPhone/LINE may pan the visible viewport while the keyboard animates,
  // without resizing the document. Focusing the name must not rebuild or
  // move the form based on those viewport events.
  await name.click();
  await expect(name).toBeFocused();
  const documentTop=()=>editor.evaluate(el=>Math.round(window.scrollY+el.getBoundingClientRect().top));
  const beforeKeyboardTop=await documentTop();
  await page.evaluate(async()=>{
    const vv=window.visualViewport;
    Object.defineProperties(vv,{
      offsetTop:{configurable:true,value:64},
      height:{configurable:true,value:208},
    });
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  expect(await documentTop()).toBe(beforeKeyboardTop);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('測試名稱');
  await expect(page.locator('#app')).toBeHidden();
  expect(await name.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.setViewportSize({width:320,height:360});
  await expect(name).toHaveValue('測試名稱');
  await expect(name).toBeInViewport();
  expect(await editor.evaluate(el=>({
    position:getComputedStyle(el).position,
    nestedOverflow:getComputedStyle(el.querySelector('.booking-admin-technician-editor-scroll')).overflowY,
    overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
  }))).toEqual({position:'static',nestedOverflow:'visible',overflow:false});
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(0);
  await page.setViewportSize({width:390,height:844});
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(page.locator('#app')).toBeVisible();
  await expect(opener).toBeFocused();
  await expect.poll(()=>page.evaluate(()=>Math.round(window.scrollY))).toBe(Math.round(rosterScroll));
  await page.evaluate(()=>{
    delete window.visualViewport.height;
    delete window.visualViewport.offsetTop;
  });
  await opener.click();
  const availability=page.locator('#bookingAdminTechnicianAvailability');
  const availabilityToggle=availability.getByText('上班時段與休假',{exact:true});
  await availabilityToggle.click();
  await expect(availability.locator('[data-discard-vacations]')).toBeHidden();
  await expect(availability.getByLabel('上班開始')).toHaveValue('09:00');
  const calendar=availability.getByRole('group',{name:'技師休假月曆'});
  const today=await calendar.locator('button:not([disabled])').first().getAttribute('data-vacation-date');
  await page.keyboard.press('Escape');
  avail.vacations.push({id:'original-leave',startDate:today,endDate:today,source:'admin',canRemove:false});
  await opener.click();
  await availabilityToggle.click();
  await expect(availability.getByRole('button',{name:'儲存上班時段',exact:true})).toHaveCount(0);
  await expect(availability.getByRole('button',{name:'儲存技師休假',exact:true})).toHaveCount(0);
  const saves=()=>host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save'&&c.payload.technicianId==='tech-1');
  const before=saves().length;
  await availability.getByLabel('上班開始').fill('19:00');
  await availability.getByLabel('上班結束').fill('02:00');
  await calendar.getByRole('button',{name:today+'（已儲存休假）'}).click();
  await expect(calendar.getByRole('button',{name:today+'（待取消休假）'})).toHaveAttribute('aria-pressed','false');
  await availability.getByRole('button',{name:'下一個月'}).click();
  const nextButton=calendar.locator('button:not([disabled])').last();
  const nextDay=await nextButton.getAttribute('data-vacation-date');
  await nextButton.click();
  await expect(availability.getByText('待新增 1 天，待取消 1 天（含其他月份）')).toBeVisible();
  await name.fill('QA primary renewed');
  await gender.selectOption('male');
  await editor.locator('#bookingAdminTechnicianServices input[value="service-1"]').check();
  expect(saves()).toHaveLength(before);
  expect(availabilityWrites).toHaveLength(0);
  await save.click();
  await expect(editor).toBeHidden();
  expect(saves()).toHaveLength(before+1);
  expect(saves().at(-1).payload).toMatchObject({name:'QA primary renewed',sortOrder:0,availability:{
    workStartTime:'19:00',workEndTime:'02:00',vacationDates:[nextDay],removeVacationDates:[today],expectedVersion:'a'.repeat(64)
  }});
  await page.getByRole('button',{name:'修改技師 QA primary renewed',exact:true}).click();
  await availabilityToggle.click();
  await expect(availability.getByLabel('上班開始')).toHaveValue('19:00');
  await expect(calendar.getByRole('button',{name:today+'（已儲存休假）'})).toHaveCount(0);
  await availability.getByRole('button',{name:'下一個月'}).click();
  await expect(calendar.getByRole('button',{name:nextDay+'（已儲存休假）'})).toBeEnabled();
  const confirmMonth=availability.getByRole('button',{name:'確認本月沒有休假日',exact:true});
  await expect(confirmMonth).toBeDisabled();
  await availability.getByRole('button',{name:'下一個月'}).click();
  await expect(confirmMonth).toBeEnabled();
  const displayedMonth=(await calendar.locator('button[data-vacation-date]').last().getAttribute('data-vacation-date')).slice(0,7);
  await confirmMonth.click();
  const revokeMonth=availability.getByRole('button',{name:'撤回本月無休假確認',exact:true});
  await expect(revokeMonth).toBeEnabled();
  expect(availabilityWrites.at(-1)).toMatchObject({action:'platform.technician.availability.vacation.month-confirm',month:displayedMonth,confirmed:true});
  await revokeMonth.click();
  await expect(confirmMonth).toBeEnabled();
  expect(availabilityWrites.at(-1)).toMatchObject({month:displayedMonth,confirmed:false});

  await page.keyboard.press('Escape');
  await expect(availability).toBeHidden();
  await expect(availability.locator('form')).toHaveCount(0);
  const review=page.locator('[data-technician-application="app-pending"]');
  await review.getByLabel('技師名稱').fill('新技師');
  await review.getByRole('checkbox',{name:'QA service'}).check();
  await expect(review.getByLabel('技師性別')).toHaveValue('');
  await review.getByRole('button',{name:'核准並建立技師'}).click();
  await expect(review.getByLabel('技師性別')).toBeFocused();
  expect(writes).toHaveLength(0);
  await review.getByLabel('技師性別').selectOption('female');
  await review.getByRole('button',{name:'核准並建立技師'}).click();
  await expect(page.locator('#technicianReviewRoot').getByRole('status')).toContainText('暫未確認');
  await expect(review.getByLabel('技師名稱')).toHaveValue('新技師');
  await review.getByRole('button',{name:'核准並建立技師'}).click();
  await expect(review.getByText('審核狀態：已核准')).toBeVisible();
  expect(writes[0]).toMatchObject({action:'platform.technician.review',applicationId:'app-pending',
    expectedVersion:1,status:'approved',roster:{name:'新技師',gender:'female',allowedServiceIds:['service-1']}});
  expect(writes[1]).toEqual(writes[0]);
  expect(host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save'&&c.payload.technicianId!=='tech-1')).toHaveLength(0);
  const rosterRow=page.locator('.booking-admin-technician-row').filter({hasText:'新技師'});
  const activeRemove = rosterRow.getByRole('button',{name:'移除',exact:true});
  await expect(activeRemove).toHaveCount(0);
  await rosterRow.locator('[data-booking-admin-action="edit-technician"]').click();
  const modal=page.locator('#bookingAdminTechnicianModal');
  const lineCaption=modal.locator('#bookingAdminTechnicianLineName');
  await expect(lineCaption).toHaveText('LINE：待審核人員');
  const applicant=modal.getByLabel('分配已核准的 LINE 帳號');
  await expect(applicant.locator('option')).toHaveText(['不變更 LINE 分配','已核准一號','已核准二號']);
  await applicant.selectOption('app-replacement');
  const saveAssignment=modal.getByRole('button',{name:'儲存修改'});
  await saveAssignment.click();
  await expect(modal.getByText('請先確認更換 LINE 帳號會移除原上班時間與休假。')).toBeVisible();
  expect(writes).toHaveLength(2);
  await modal.getByRole('checkbox',{name:/我確認要更換/}).check();
  await saveAssignment.click();
  await expect(modal.getByText('暫未確認分配，請重試。')).toBeVisible();
  await expect(lineCaption).toHaveText('LINE：待審核人員');
  await saveAssignment.click();
  await expect(modal).toBeHidden();
  expect(writes[2]).toMatchObject({action:'platform.technician.roster.update',applicantId:'app-replacement',technicianId:'new-line-tech',expectedUpdatedAt:version});
  expect(writes[3]).toEqual(writes[2]);
  await rosterRow.locator('[data-booking-admin-action="edit-technician"]').click();
  await expect(lineCaption).toHaveText('LINE：已核准二號');
  const unlink=modal.getByRole('button',{name:'取消分配',exact:true});
  await unlink.click();
  await expect(modal.getByText('原本設定的上班時間與休假會移除',{exact:false})).toBeVisible();
  await modal.getByRole('button',{name:'返回',exact:true}).click();
  expect(writes).toHaveLength(4);
  await unlink.click();
  await modal.getByRole('button',{name:'確定取消分配',exact:true}).click();
  await expect(modal.getByText('已取消分配並移除原上班時間與休假。')).toBeVisible();
  await expect(lineCaption).toHaveText('尚未綁定 LINE');
  await expect(applicant.getByRole('option',{name:'已核准二號'})).toBeAttached();
  expect(writes[4]).toMatchObject({action:'platform.technician.roster.unlink',technicianId:'new-line-tech',
    expectedApplicationId:'app-replacement',expectedUpdatedAt:version});
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await rosterRow.getByRole('button',{name:'停用',exact:true}).click();
  await page.locator('#bookingAdminTechnicianDisabledTab').click();
  await rosterRow.locator('[data-booking-admin-action="remove-technician"]').click();
  const maintenanceCall=host.sessions.get(run).calls.find(c=>c.action==='admin.booking.resources.technician.save'&&c.payload.lifecycleOnly);
  expect(maintenanceCall.payload).toMatchObject({lifecycleOnly:true,isActive:false});
  expect(maintenanceCall.payload).not.toHaveProperty('gender');
  expect(maintenanceCall.payload).not.toHaveProperty('name');
  await expect(rosterRow.getByText('歷史預約會保留',{exact:false})).toBeVisible();
  const confirmRemoval=rosterRow.getByRole('button',{name:'確定移除',exact:true});
  await confirmRemoval.click();
  const removalAlert=rosterRow.getByRole('alert');
  await expect(removalAlert).toContainText('這位技師仍有未完成或未結算的預約，暫時無法移除。');
  await expect(removalAlert).toContainText('請先到「預約處理」處理這些預約，再返回移除。');
  await expect(removalAlert).toBeFocused();
  await expect(rosterRow).toBeVisible();
  expect(host.sessions.get(run).technicians.some(row=>row.technicianId==='new-line-tech')).toBe(true);
  await rosterRow.getByRole('button',{name:'返回',exact:true}).click();
  await expect(removalAlert).toBeHidden();
  await rosterRow.locator('[data-booking-admin-action="remove-technician"]').click();
  await expect(removalAlert).toBeHidden();
  await confirmRemoval.click();
  await expect(rosterRow).toHaveCount(0);
  expect(writes[5]).toMatchObject({action:'platform.technician.roster.remove',technicianId:'new-line-tech'});
  expect(writes[6]).toEqual(writes[5]);
  await page.locator('#bookingAdminTechnicianActiveTab').click();
  await page.getByRole('button',{name:'手動新增未綁 LINE 技師'}).click();
  await page.locator('#bookingAdminTechnicianName').fill('手動技師');
  await page.locator('#bookingAdminTechnicianServices input[value="service-1"]').check();
  await page.locator('#bookingAdminSaveTechnicianButton').click();
  await expect(editor.locator('#bookingAdminTechnicianModalMessage')).toHaveText('請選擇技師性別。');
  await gender.selectOption('male');
  const manualWritesBefore = host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save').length;
  await page.locator('#bookingAdminSaveTechnicianButton').click();
  await expect(editor.locator('#bookingAdminTechnicianModalMessage')).toContainText('請設定上班時間');
  expect(host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save')).toHaveLength(manualWritesBefore);
  await expect(editor.locator('#bookingAdminSaveTechnicianButton')).toHaveText('儲存修改');
  const setup = editor.locator('#bookingAdminInitialAvailability');
  await expect(setup.getByLabel('上班開始')).toBeFocused();
  await setup.getByLabel('上班開始').fill('18:00');
  await setup.getByLabel('上班結束').fill('02:00');
  await editor.getByRole('button',{name:'儲存修改',exact:true}).click();
  await expect(editor.locator('#bookingAdminTechnicianModalMessage')).toContainText('請設定休假日');
  expect(host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save')).toHaveLength(manualWritesBefore);
  const initialCalendar=setup.getByRole('group',{name:'技師休假月曆'});
  await expect(initialCalendar).toBeVisible();
  await expect(setup.locator('[type="date"]')).toHaveCount(0);
  const prev=setup.getByRole('button',{name:'上一個月'});
  const next=setup.getByRole('button',{name:'下一個月'});
  await expect(prev).toBeDisabled();
  const initialToday=initialCalendar.locator('button[aria-current="date"]');
  const firstDay=await initialToday.getAttribute('data-vacation-date');
  await initialToday.click();
  await expect(initialToday).toHaveAttribute('aria-pressed','true');
  await expect(initialToday).toBeFocused();
  await next.click();
  const nextMonthDay=initialCalendar.locator('button[data-vacation-date]:enabled').first();
  const secondDay=await nextMonthDay.getAttribute('data-vacation-date');
  expect(secondDay).not.toBe(firstDay);
  await nextMonthDay.click();
  await expect(setup.locator('[data-initial-leave-selection]')).toContainText('2 天');
  await prev.click();
  await expect(initialToday).toHaveAttribute('aria-pressed','true');
  await initialToday.click();
  await expect(initialToday).toHaveAttribute('aria-pressed','false');
  await initialToday.click();
  await setup.getByLabel('休假設定').selectOption('none');
  await expect(initialCalendar).toBeHidden();
  await setup.getByLabel('休假設定').selectOption('dates');
  await expect(initialCalendar).toBeVisible();
  await expect(setup.locator('[data-initial-leave-selection]')).toContainText('2 天');
  expect(host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save')).toHaveLength(manualWritesBefore);
  await editor.getByRole('button',{name:'儲存修改',exact:true}).click();
  const newManual=page.locator('.booking-admin-technician-row').filter({hasText:'手動技師'});
  const manualEdit=newManual.locator('[data-booking-admin-action="edit-technician"]');
  await expect(newManual).toBeVisible();
  await expect(newManual.getByText('要移除這位技師，請先停用，再到「停用」清單。')).toBeVisible();
  const manualWrites=host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save');
  expect(manualWrites).toHaveLength(manualWritesBefore+1);
  expect(manualWrites.at(-1).payload).not.toHaveProperty('sortOrder');
  expect(manualWrites.at(-1).payload.availability).toEqual({workStartTime:'18:00',workEndTime:'02:00',vacationDates:[firstDay,secondDay]});
  await expect(page.getByRole('button',{name:'手動新增未綁 LINE 技師'})).toBeFocused();
  await manualEdit.click();
  await expect(availabilityToggle).toBeVisible();
  await availabilityToggle.click();
  await expect(page.locator('#bookingAdminTechnicianAvailability')).toHaveJSProperty('open',true);
  const reopenedCalendar=page.locator('#bookingAdminTechnicianAvailability [data-calendar]');
  await expect(reopenedCalendar.locator('button[data-vacation-date="'+firstDay+'"]')).toHaveAttribute('data-saved','true');
  await page.locator('#bookingAdminTechnicianAvailability [data-next]').click();
  await expect(reopenedCalendar.locator('button[data-vacation-date="'+secondDay+'"]')).toHaveAttribute('data-saved','true');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await manualEdit.click();
  await name.fill('手動技師已改名');
  await save.click();
  await expect(editor).toBeHidden({timeout:10000});
  await expect(page.getByRole('button',{name:'修改技師 手動技師已改名',exact:true})).toBeFocused();
  const secondaryRow=page.locator('.booking-admin-technician-row').filter({hasText:'QA secondary'});
  const secondaryRemove=secondaryRow.getByRole('button',{name:'移除',exact:true});
  const approvedEntrance=page.locator('[data-technician-application="app-bound"]');
  await expect(secondaryRemove).toHaveCount(0);
  page.once('dialog',dialog=>dialog.accept());
  await approvedEntrance.getByRole('button',{name:'停用技師入口',exact:true}).click();
  await expect(approvedEntrance).toHaveCount(0);
  await expect(secondaryRemove).toBeEnabled();
  await secondaryRemove.click();
  await expect(secondaryRow.getByText(/歷史預約會保留/)).toBeVisible();
  await secondaryRow.getByRole('button',{name:'確定移除',exact:true}).click();
  await expect(secondaryRow).toHaveCount(0);
  expect(writes.at(-1)).toMatchObject({action:'platform.technician.roster.remove',technicianId:'tech-2',expectedApplicationId:'app-bound'});
  const manualId=host.sessions.get(run).technicians.find(row=>row.name==='手動技師已改名').technicianId;
  await newManual.getByRole('button',{name:'停用',exact:true}).click();
  await page.locator('#bookingAdminTechnicianDisabledTab').click();
  const manualRemove=newManual.getByRole('button',{name:'移除技師',exact:true});
  await expect(manualRemove).toBeVisible();
  const manualDisabledVersion=host.sessions.get(run).technicians.find(row=>row.technicianId===manualId).updatedAt;
  expect(manualDisabledVersion).toBeTruthy();
  await manualRemove.click();
  const manualConfirm=newManual.getByRole('button',{name:'確定移除',exact:true});
  await expect(newManual.getByText('移除「手動技師已改名」？')).toBeVisible();
  await expect(newManual.getByText('會移除技師資料、上班時間與休假。歷史預約會保留。')).toBeVisible();
  const countBeforeConfirm=writes.length;
  const cancel=newManual.getByRole('button',{name:'返回',exact:true});
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(manualRemove).toBeFocused();
  expect(writes).toHaveLength(countBeforeConfirm);
  await manualRemove.click();
  await manualConfirm.click();
  await expect(newManual).toHaveCount(0);
  expect(writes.at(-1)).toMatchObject({action:'platform.technician.roster.remove',technicianId:manualId,expectedUpdatedAt:manualDisabledVersion});
  expect(writes.at(-1)).not.toHaveProperty('expectedApplicationId');

  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingAdminQueuePanel')).toBeVisible();
  await expect(page.locator('#technicianPanel')).toBeHidden();
  await expect(technicianNav).toHaveAttribute('aria-selected','false');
});


test('TECH-GRANT-001: revoked technician grant keeps catalog and booking reachable',async({page},info)=>{
  const run=String(info.testId), requests=[];
  await page.route('https://**',route=>route.abort());
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:")});
  });
  await page.route(host.base+'/functions/v1/platform-api',async route=>{
    requests.push(route.request().postDataJSON().action);
    await route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:[]}}});
  });
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  const apply=technician=>page.evaluate(technician=>window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'QA 商家'},
    features:{membership:true,points:true,events:true,calendar:true,booking:true,technician},
  }),technician);
  const tab=page.locator('#technicianTab');
  await apply(false);
  await expect(tab).toHaveText('預約項目');
  await tab.click();
  await expect(page.locator('#bookingAdminServiceList')).toContainText('QA service');
  await expect(page.locator('#bookingAdminTechniciansSubtab')).toBeHidden();
  await expect(page.locator('#technicianReviewRoot')).toBeHidden();
  expect(requests).not.toContain('platform.technician.get');
  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingAdminQueuePanel')).toBeVisible();
  await apply(true);
  await expect(tab).toHaveText('技師');
  await tab.click();
  await expect(page.locator('#bookingAdminTechniciansSubtab')).toBeVisible();
  await page.locator('#bookingAdminTechniciansSubtab').click();
  await expect(page.locator('#bookingAdminTechniciansPanel')).toBeVisible();
  expect(requests).toContain('platform.technician.get');
  await apply(false);
  await expect(tab).toHaveText('預約項目');
  await expect(page.locator('#bookingAdminTechniciansPanel')).toBeHidden();
  await expect(page.locator('#bookingAdminServicesPanel')).toBeVisible();
});

test('admin roster hours show as read-only and saving other settings does not submit manual times',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 const run=String(info.testId),scenario=fixture();
 Object.assign(scenario.settings,{technicianHoursEnabled:true,rosterHours:{source:'roster',startTime:'01:00',endTime:'05:00',endsNextDay:false}});
 host.sessions.set(run,scenario);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+run);
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#bookingTab').click();
 await page.locator('#bookingAdminSettingsSubtab').click();
 await expect(page.locator('#bookingAdminHoursPreview')).toContainText('所有可服務技師班表：01:00～05:00');
 await expect(page.locator('#bookingAdminStartTime')).toBeHidden();
 await expect(page.locator('#bookingAdminEndTime')).toBeDisabled();
 await expect(page.locator('#bookingAdminSlotBufferMinutes,#bookingAdminMaxEndOverrunMinutes')).toHaveCount(0);
 await page.locator('#bookingAdminSlotInterval').fill('15');
 await page.locator('#bookingAdminSaveSettingsButton').click();
 await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('儲存');
 const saves=host.sessions.get(run).calls.filter(x=>x.action==='admin.booking.settings.save');
 expect(saves).toHaveLength(1);
 expect(saves[0].payload).toMatchObject({slotIntervalMinutes:15});
 expect(Object.keys(saves[0].payload)).not.toContain('workStartTime');
 expect(Object.keys(saves[0].payload)).not.toContain('workEndTime');
 expect(Object.keys(saves[0].payload)).not.toContain('slotBufferMinutes');
 expect(Object.keys(saves[0].payload)).not.toContain('maxEndOverrunMinutes');
});

test('snapshot settings and review appear only if there is a booking benefit grant',async({page},info)=>{
  const run=String(info.testId);
  const coordinates=[{name:'既存地點',latitude:25.03,longitude:121.56,radiusMeters:120}];
  await page.route('https://**',route=>route.abort());
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  const fixture=host.sessions.get(run);
  fixture.settings.snapshotLocationRequired=true;
  fixture.settings.snapshotLocations=coordinates;
  const apply=features=>page.evaluate(features=>window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'QA 商家'},features:{booking:true,membership:true,...features},
  }),features);
  const settings=page.locator('#bookingAdminSnapshotSettings');
  const mode=page.locator('#bookingAdminAccessibleMode');
  const stat=page.locator('#bookingAdminAccessibleStat');
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminQueueSubtab').click();
  // The unscoped legacy entry retains default behavior.
  await expect(mode).toBeVisible();
  await mode.click();
  await expect(page.locator('#accessibleAdminQueue')).toBeVisible();
  await apply({});
  await expect(mode).toBeHidden();
  await expect(stat).toBeHidden();
  await expect(page.locator('#accessibleAdminQueue')).toBeHidden();
  await expect(page.locator('#bookingAdminStandardQueueView')).toBeVisible();
  await page.locator('#bookingAdminSettingsSubtab').click();
  await expect(settings).toBeHidden();
  await page.locator('#bookingAdminPhoneNumber').fill('061234567');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  const saves=fixture.calls.filter(call=>call.action==='admin.booking.settings.save');
  expect(saves).toHaveLength(1);
  expect(saves[0].payload).toMatchObject({snapshotLocationRequired:true,snapshotLocations:coordinates});
  for(const grant of ['points','events','calendar']){
    await apply({[grant]:true});
    await expect(settings).toBeVisible();
    await expect(page.locator('#bookingAdminSnapshotLocationRequired')).toBeChecked();
    await page.locator('#bookingAdminQueueSubtab').click();
    await expect(mode).toBeVisible();
    await apply({});
    await expect(mode).toBeHidden();
    await page.locator('#bookingAdminSettingsSubtab').click();
    await expect(settings).toBeHidden();
  }
});

test('AC-LEAVE-POLICY-003: merchant can save multiple Taiwan windows, a month horizon, and a shift quota',async({page},info)=>{
 await page.setViewportSize({width:320,height:844});
 const run=String(info.testId),calls=[];
 const shifts=[{startTime:'09:00',endTime:'12:00'},{startTime:'19:00',endTime:'02:00'}];
 const legacy=[{date:'2027-02-03',startTime:'09:00',endTime:'12:00',maxPeople:3}];
 let data={version:0,canSave:true,shifts,policy:{enabled:false,restrictWindows:false,windows:[],maxMonths:null,quotas:legacy,shiftQuotas:[]}};
 await page.route('https://**',r=>r.abort());
 await page.route(host.base+'/fixture.js',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace("const config={supabaseUrl:","const config={business:'shop-a',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
  await route.fulfill({response,body});
 });
 await page.route(host.base+'/functions/v1/platform-api',async route=>{
  const p=route.request().postDataJSON();
  expect(p.business).toBe('shop-a');expect(p.idToken).toBe('local-fixture');
  if(p.action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:[]}}});
  if(!p.action.startsWith('platform.technician.leave-policy.'))throw Error('unexpected '+p.action);
  calls.push(p);
  if(p.action.endsWith('.save')){expect(p.version).toBe(data.version);data={version:data.version+1,canSave:true,shifts,policy:p.policy};}
  await route.fulfill({json:{ok:true,data}});
 });
 await page.goto(host.base+'/admin/?run='+run);
 await expect(page.locator('#adminView')).toBeVisible();
 // Match the authenticated merchant bootstrap: leave-policy editing needs the roster grant.
 await page.evaluate(()=>window.BusinessWorkspace.apply({business:{slug:'shop-a',name:'QA 商家'},features:{booking:true},operatorCapabilities:{technicianRoster:true}}));
 await page.locator('#adminView > .surface-nav > #technicianTab').click();
 const panel=page.locator('[data-technician-leave-policy]');
 await expect(panel).toBeVisible();
 expect(calls).toHaveLength(0); // closed panel adds no initial requests
 await panel.locator('summary').click();
 await expect(panel.getByLabel('啟用技師排休限制')).toBeVisible();
 await expect(panel.locator('[data-leave-summary]')).toHaveText('未啟用');
 await expect(panel.getByRole('heading',{name:'1. 什麼時候可以自行排休'})).toBeVisible();
 await expect(panel.getByRole('heading',{name:'2. 最多能排到多久以後'})).toBeVisible();
 await expect(panel.getByRole('heading',{name:'3. 各上班時段最多幾位休假'})).toBeVisible();
 await panel.evaluate(el=>{el.style.fontSize='175%';});
 const overflow=await panel.evaluate(el=>[...el.querySelectorAll('*')]
  .filter(node=>node.getClientRects().length&&node.scrollWidth>node.clientWidth+2&&node.clientWidth>0)
  .map(node=>[node.tagName,node.className,node.scrollWidth,node.clientWidth]));
 expect(overflow).toEqual([]);
 await panel.getByLabel('啟用技師排休限制').check();
 await panel.getByLabel('只在下列開放時段可排休').check();
 for(const day of ['2027-01-03','2027-01-12']){
  await panel.getByRole('button',{name:'新增排休開放時段'}).click();
  await panel.getByLabel('開放開始',{exact:true}).last().fill(day+'T09:00');
  await panel.getByLabel('開放截止',{exact:true}).last().fill(day+'T11:00');
 }
 await panel.getByLabel('最多可排幾個月').fill('2');
 await panel.getByRole('button',{name:'新增時段人數限制'}).click();
 await expect(panel.locator('[data-leave-legacy]')).toContainText('2027-02-03 09:00–12:00 最多 3 人');
 await expect(panel.locator('[data-leave-quotas] input[type=date], [data-leave-quotas] input[type=time]')).toHaveCount(0);
 await expect(panel.getByRole('combobox',{name:'上班時段',exact:true}).locator('option')).toHaveText(['09:00–12:00','19:00–隔日 02:00']);
 await panel.getByRole('combobox',{name:'上班時段',exact:true}).selectOption('09:00|12:00');
 await panel.getByLabel('最多可休假人數').fill('3');
 expect(await panel.evaluate(el=>{
  const right=el.getBoundingClientRect().right;
  return [...el.querySelectorAll('input, button, fieldset')].filter(node=>node.getClientRects().length)
   .every(node=>node.getBoundingClientRect().right<=right+2);
 })).toBe(true);
 const end=panel.getByLabel('開放截止',{exact:true}).last();
 await end.fill('2027-01-12T08:00');
 await panel.getByRole('button',{name:'儲存排休設定'}).click();
 await expect(end).toBeFocused();
 await expect(end).toHaveAttribute('aria-invalid','true');
 await expect(panel.getByText('截止時間必須晚於開始時間。')).toBeVisible();
 expect(calls).toHaveLength(1);
 await end.fill('2027-01-12T11:00');
 await expect(end).not.toHaveAttribute('aria-invalid');
 await panel.getByRole('button',{name:'新增時段人數限制'}).click();
 const second=panel.getByRole('combobox',{name:'上班時段',exact:true}).last();
 await expect(second).toHaveValue('19:00|02:00');
 // A collapsed native select truncates the end of a shift at 320px. Keep the complete selection visible.
 const titles=panel.locator('[data-leave-quotas] legend');
 await expect(titles.first()).toContainText('09:00–12:00');
 await expect(titles.last()).toContainText('19:00–隔日 02:00');
 await expect(titles.last()).toBeVisible();
 expect(await titles.evaluateAll(nodes=>nodes.every(node=>node.scrollWidth<=node.clientWidth+1&&
   node.getBoundingClientRect().right<=node.parentElement.getBoundingClientRect().right+1))).toBe(true);
 await second.selectOption('09:00|12:00');
 await expect(titles.last()).toContainText('09:00–12:00');
 await expect(titles.last()).not.toContainText('隔日');
 await panel.getByLabel('最多可休假人數').last().fill('0');
 await panel.getByRole('button',{name:'儲存排休設定'}).click();
 await expect(panel.locator('[data-leave-quotas] [aria-invalid="true"]').first()).toBeFocused();
 expect(calls).toHaveLength(1);
 await panel.getByRole('button',{name:'移除這個人數限制：人數限制 2'}).press('Enter');
 await expect(panel.getByRole('button',{name:'新增時段人數限制'})).toBeFocused();
 await panel.locator('summary').press('Enter');
 await expect(panel.getByLabel('最多可排幾個月')).toBeHidden();
 await panel.locator('summary').press('Enter');
 await expect(panel.getByLabel('最多可排幾個月')).toHaveValue('2');
 await expect(end).toHaveValue('2027-01-12T11:00');
 expect(calls).toHaveLength(1);
 const reloadDraft=panel.getByRole('button',{name:'放棄未儲存修改並重新載入'});
 await reloadDraft.click();
 const discardPrompt=panel.getByRole('group',{name:/排休設定尚未儲存/});
 await expect(discardPrompt).toBeVisible();
 await expect(discardPrompt.getByRole('button',{name:'保留修改'})).toBeFocused();
 await discardPrompt.getByRole('button',{name:'保留修改'}).press('Escape');
 await expect(discardPrompt).toBeHidden();
 await expect(reloadDraft).toBeFocused();
 await expect(panel.getByLabel('最多可排幾個月')).toHaveValue('2');
 expect(calls).toHaveLength(1);
 await panel.getByRole('button',{name:'儲存排休設定'}).click();
 await expect(panel.getByRole('status')).toContainText('已儲存排休設定');
 await expect(panel.locator('[data-leave-summary]')).toHaveText('已啟用');
 const overview=panel.locator('[data-leave-overview]');
 await panel.locator('summary').press('Enter');
 await expect(overview).toBeVisible();
 await expect(overview).toHaveText('開放時段 2 組・最多 2 個月・人數限制 2 筆');
 for(const width of [320,390]){
  await page.setViewportSize({width,height:844});
  expect(await overview.evaluate(el=>el.scrollWidth<=el.clientWidth+2)).toBe(true);
 }
 await panel.locator('summary').press('Enter');
 expect(calls).toHaveLength(2);
 expect(calls[1]).toMatchObject({version:0,policy:{enabled:true,restrictWindows:true,maxMonths:2,
  windows:['2027-01-03','2027-01-12'].map(day=>({opensAt:day+'T09:00',closesAt:day+'T11:00'})),
  quotas:[{date:'2027-02-03',startTime:'09:00',endTime:'12:00',maxPeople:3}],
  shiftQuotas:[{startTime:'09:00',endTime:'12:00',maxPeople:3}]}});
 expect(calls[1].policy.shiftQuotas[0]).not.toHaveProperty('date');
 await panel.getByLabel('啟用技師排休限制').uncheck();
 await panel.getByRole('button',{name:'儲存排休設定'}).click();
 await expect.poll(()=>data.version).toBe(2);
 expect(data.policy.enabled).toBe(false);
 expect(data.policy.windows).toHaveLength(2);
 expect(data.policy.quotas).toHaveLength(1);
 expect(data.policy.quotas).toEqual(legacy);
 expect(data.policy.shiftQuotas).toEqual([{startTime:'09:00',endTime:'12:00',maxPeople:3}]);
 await expect(overview).toBeHidden();
 await panel.getByLabel('最多可排幾個月').fill('4');
 await reloadDraft.click();
 await discardPrompt.getByRole('button',{name:'放棄修改並載入',exact:true}).click();
 await expect(discardPrompt).toBeHidden();
 await expect(panel.getByLabel('最多可排幾個月')).toHaveValue('2');
 expect(calls.map(call=>call.action.split('.').at(-1))).toEqual(['get','save','save','get']);

});

test('merchant can set both member onsite policies independently without changing other booking rules',async({page},info)=>{
 const run=String(info.testId),scenario=fixture();
 scenario.settings.allowMemberOnsiteFemale=true;
 scenario.settings.allowMemberOnsiteGeneral=false;
 host.sessions.set(run,scenario);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+run);
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#technicianTab').click();
 const checkbox=page.locator('#bookingAdminAllowMemberOnsiteFemale');
 const general=page.locator('#bookingAdminAllowMemberOnsiteGeneral');
 const primary=page.locator('#bookingAdminPrimaryTechnician');
 await expect(page.locator('#bookingAdminRequirePrimaryTechnician')).toHaveCount(0);
 await expect(primary.locator('option[value=""]')).toHaveText('不指定活動專屬技師');
 await primary.selectOption('tech-2');
 await expect(page.locator('#bookingAdminPrimaryRequirementHint')).toContainText('至少一位');
 await expect(checkbox).toBeChecked();
 await expect(checkbox).toBeEnabled();
 await expect(general).toBeEnabled();
 await expect(general).not.toBeChecked();
 await general.check();
 await page.locator('#bookingAdminSavePartySizeButton').click();
 await expect.poll(()=>scenario.calls.filter(x=>x.action==='admin.booking.resources.settings.save').length).toBe(1);
 const [write]=scenario.calls.filter(x=>x.action==='admin.booking.resources.settings.save');
 expect(write.payload).toMatchObject({primaryTechnicianId:'tech-2',requirePrimaryTechnician:true,allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:true});
 await page.reload();
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#technicianTab').click();
 await expect(checkbox).toBeEnabled();
 await expect(checkbox).toBeChecked();
 await expect(general).toBeChecked();
 await primary.selectOption('');
 await expect(page.locator('#bookingAdminPrimaryRequirementHint')).toContainText('不必');
 await checkbox.uncheck();
 await page.locator('#bookingAdminSavePartySizeButton').click();
 await expect.poll(()=>scenario.calls.filter(x=>x.action==='admin.booking.resources.settings.save').length).toBe(2);
 expect(scenario.settings).toMatchObject({primaryTechnicianId:'',requirePrimaryTechnician:false,allowMemberOnsiteFemale:false,allowMemberOnsiteGeneral:true});
});

test('application review removes a stopped entry in place without changing open entries',async({page},info)=>{
  await page.setViewportSize({width:390,height:844});
  const run=String(info.testId), writes=[];
  const boundVersion='2026-12-08T10:00:00.123456+00:00';
  let applications=[
    {id:'stopped-entry',displayName:'停用且未分配',status:'suspended',technicianId:null,version:4},
    {id:'stopped-bound',displayName:'停用且已分配',status:'suspended',technicianId:'tech-2',version:5},
    {id:'active-bound',displayName:'尚未停用',status:'approved',technicianId:'tech-1',version:3},
  ];
  await page.route('https://**',route=>route.abort());
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace("const config={supabaseUrl:", "const config={business:'shop-a',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
    await route.fulfill({response,body});
  });
  await page.route(host.base+'/functions/v1/platform-api',async route=>{
    const {action,business,idToken,...payload}=route.request().postDataJSON();
    expect(business).toBe('shop-a'); expect(idToken).toBe('local-fixture');
    if(action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{applications,
      technicians:[{id:'tech-2',name:'QA secondary',active:true,updatedAt:boundVersion}],reviewServices:[]}}});
    writes.push({action,...payload});
    if(action==='platform.technician.review'){
      expect(payload).toMatchObject({applicationId:'stopped-entry',expectedVersion:4,status:'archived'});
      applications=applications.filter(a=>a.id!==payload.applicationId);
      return route.fulfill({json:{ok:true,data:{applicationId:payload.applicationId,archived:true}}});
    }
    expect(action).toBe('platform.technician.roster.remove-review');
    expect(payload).toMatchObject({technicianId:'tech-2',expectedUpdatedAt:boundVersion,expectedApplicationId:'stopped-bound'});
    if(writes.filter(w=>w.action===action).length===1)
      return route.fulfill({status:409,json:{ok:false,error:{code:'TECHNICIAN_PAIRING_BOOKING_CONFLICT',
        message:'這位技師有未完成的預約，請先到預約處理。'}}});
    applications=applications.filter(a=>a.id!==payload.expectedApplicationId);
    return route.fulfill({json:{ok:true,data:{technicianId:'tech-2',removed:true,unlinked:true}}});
  });
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  await page.evaluate(()=>window.BusinessWorkspace.apply({business:{slug:'shop-a',name:'QA 商家'},
    features:{membership:true,points:true,events:true,calendar:true,booking:true},
    operatorCapabilities:{technicianReview:true,technicianRoster:true}}));
  await page.locator('#technicianTab').click();
  const unbound=page.locator('[data-technician-application="stopped-entry"]');
  const bound=page.locator('[data-technician-application="stopped-bound"]');
  const live=page.locator('[data-technician-application="active-bound"]');
  await expect(unbound).toContainText('審核狀態：已停用');
  await expect(live.getByRole('button',{name:'移除',exact:true})).toHaveCount(0);
  const removeHere=unbound.locator(':scope > button').getByText('移除',{exact:true});
  await expect(removeHere).toBeVisible();
  expect(await removeHere.evaluate(node=>node.offsetHeight)).toBeGreaterThanOrEqual(44);
  page.once('dialog',dialog=>dialog.dismiss());
  await unbound.getByRole('button',{name:'移除',exact:true}).click();
  expect(writes).toHaveLength(0);
  page.once('dialog',dialog=>dialog.accept());
  await unbound.getByRole('button',{name:'移除',exact:true}).click();
  await expect(unbound).toHaveCount(0);
  page.once('dialog',dialog=>dialog.accept());
  await bound.getByRole('button',{name:'移除',exact:true}).click();
  await expect(bound.getByRole('alert')).toContainText('未完成或未結算的預約');
  await expect(bound.getByRole('alert')).toBeFocused();
  page.once('dialog',dialog=>dialog.accept());
  await bound.getByRole('button',{name:'移除',exact:true}).click();
  await expect(bound).toHaveCount(0);
  await expect(live).toBeVisible();
});

async function orderFixture(page,info){
  const run=String(info.testId),data=fixture(),writes=[];
  const operatorCapabilities={technicianRoster:true,technicianProfile:true,technicianServices:true};
  data.operatorCapabilities=operatorCapabilities;
  data.technicians=['10','停用','37','50'].map((name,i)=>({
    name,technicianId:'tech-'+(i+1),isActive:name!=='停用',gender:'female',sortOrder:i,updatedAt:version,
  }));
  Object.assign(data.settings,{primaryTechnicianId:'tech-1',primaryTechnicianIds:['tech-1']});
  host.sessions.set(run,data);
  await page.route('https://**',route=>route.abort());
  await page.route(host.base+'/fixture.js',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace("const config={supabaseUrl:","const config={business:'shop-a',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
    await route.fulfill({response,body});
  });
  await page.route(host.base+'/functions/v1/platform-api',route=>route.fulfill({json:{ok:true,data:{technicians:[],applications:[]}}}));
  await page.route(host.base+'/functions/v1/booking-group-api',async route=>{
    const body=route.request().postDataJSON();
    if(body.action!=='admin.booking.resources.technician.reorder')return route.continue();
    writes.push(body);
    if(data.fail)return route.fulfill({status:data.fail==='CONFLICT'?409:503,json:{ok:false,error:{code:data.fail,message:'暫時無法儲存'}}});
    const rows=body.rows.map(([technicianId],sortOrder)=>({technicianId,sortOrder,updatedAt:'2027-01-01T08:00:00.123456Z'}));
    data.technicians=rows.map(row=>({...data.technicians.find(t=>t.technicianId===row.technicianId),...row}));
    return route.fulfill({json:{ok:true,data:{rows}}});
  });
  const load=async()=>{
    await page.goto(host.base+'/admin/?run='+run);
    await expect(page.locator('#adminView')).toBeVisible();
    await page.evaluate(operatorCapabilities=>window.BusinessWorkspace.apply({
      business:{slug:'shop-a',name:'合成測試商家'},features:{booking:true},operatorCapabilities,
    }),operatorCapabilities);
    await page.locator('#technicianTab').click();
    await expect(page.locator('#bookingAdminTechnicianList .booking-admin-technician-row')).toHaveCount(3);
    await expect(page.locator('#bookingAdminResourceRefreshButton')).toBeEnabled();
  };
  await load();
  return {data,writes,load,names:page.locator('#bookingAdminTechnicianList .booking-admin-technician-row-main strong'),
    handles:page.locator('[data-technician-order-handle]'),
    save:page.getByRole('button',{name:'儲存排序',exact:true}),reset:page.getByRole('button',{name:'恢復排序',exact:true})};
}

test('AC499-02/03: drag, keyboard, restore and inactive slots',async({page},info)=>{
  await page.setViewportSize({width:1280,height:960});
  const {writes,names,handles,save,reset}=await orderFixture(page,info);
  await expect(names).toHaveText(['10','37','50']);
  await expect(handles).toHaveCount(3);
  await expect(save).toBeHidden();
  await expect(reset).toBeHidden();
  await handles.last().dragTo(handles.first());
  await expect(names).toHaveText(['50','10','37']);
  await expect(save).toBeVisible();
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(names).toHaveText(['10','37','50']);
  await expect(save).toBeHidden();
  await handles.last().press('Home');
  await expect(handles.first()).toBeFocused();
  await handles.first().press('End');
  await expect(names).toHaveText(['10','37','50']);
  await expect(reset).toBeHidden();
  await handles.last().press('ArrowUp');
  await expect(names).toHaveText(['10','50','37']);
  await handles.nth(1).press('ArrowUp');
  await expect(names).toHaveText(['50','10','37']);
  await page.locator('#bookingAdminTechnicianDisabledTab').click();
  await expect(names).toHaveText(['停用']);
  await expect(handles).toHaveCount(0);
  await expect(save).toBeVisible();
  await page.locator('#bookingAdminTechnicianActiveTab').click();
  await expect(names).toHaveText(['50','10','37']);
  expect(writes).toHaveLength(0);
  await handles.first().dragTo(handles.last());
  await expect(names).toHaveText(['10','37','50']);
  await expect(save).toBeHidden();
  await expect(reset).toBeHidden();
  expect(writes).toHaveLength(0);
});

test('AC499-03: full roster retry, selection and reload',async({page},info)=>{
  const {data,writes,load,names,handles,save,reset}=await orderFixture(page,info);
  await handles.last().press('Home');
  await expect(names).toHaveText(['50','10','37']);
  const exclusive=page.locator('[data-activity-exclusive-choices] input');
  await expect(exclusive.first()).toBeChecked();
  await exclusive.nth(1).check();
  data.fail='SERVICE_ERROR';
  await save.click();
  await expect(page.locator('#bookingAdminTechnicianOrderStatus')).toContainText('重試');
  await expect(save).toBeEnabled();
  await expect(names).toHaveText(['50','10','37']);
  expect(writes).toHaveLength(1);
  data.fail=null;
  await save.click();
  await expect(save).toBeHidden();
  await expect(reset).toBeHidden();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[1]).toMatchObject({business:'shop-a',requestId:expect.any(String),
    rows:['tech-4','tech-2','tech-1','tech-3'].map(id=>[id,version])});
  await expect(exclusive.first()).not.toBeChecked();
  await expect(exclusive.nth(1)).toBeChecked();
  await expect(exclusive.last()).toBeChecked();
  await load();
  await expect(names).toHaveText(['50','10','37']);
  await expect(exclusive.nth(1)).toBeChecked();
  await expect(exclusive.last()).not.toBeChecked();
  await expect(page.locator('.booking-admin-technician-row').filter({hasText:'10'}).locator('[data-booking-admin-action="disable-technician"]')).toBeDisabled();
});

test('AC499-04: 320px tap alternative, changed roster, version conflict and revocation',async({page},info)=>{
  await page.setViewportSize({width:320,height:844});
  const {data,writes,names,handles,save,reset}=await orderFixture(page,info);
  await expect(handles).toHaveCount(3);
  expect(await handles.first().evaluate(el=>Math.min(el.offsetHeight,el.offsetWidth))).toBeGreaterThanOrEqual(44);
  await handles.last().click();
  await page.getByRole('button',{name:'上移',exact:true}).click();
  await expect(names).toHaveText(['10','50','37']);
  expect(await page.locator('#bookingAdminTechnicianList').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  data.technicians.push({technicianId:'tech-5',name:'68',isActive:true,gender:'male',sortOrder:68,updatedAt:version});
  await page.locator('#bookingAdminResourceRefreshButton').click();
  await expect(names).toHaveText(['10','37','50','68']);
  await expect(save).toBeHidden();
  await handles.last().press('Home');
  data.fail='CONFLICT';
  await save.click();
  await expect(names).toHaveText(['10','37','50','68']);
  await expect(reset).toBeHidden();
  await handles.last().press('ArrowUp');
  await expect(save).toBeVisible();
  await page.evaluate(()=>window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'合成測試商家'},features:{booking:true},
    operatorCapabilities:{technicianRoster:false,technicianProfile:true},
  }));
  await expect(handles).toHaveCount(0);
  await expect(save).toBeHidden();
  await expect(reset).toBeHidden();
  expect(writes).toHaveLength(1);
});

test.describe('AC499-02 touch reorder',()=>{
  test.use({hasTouch:true,viewport:{width:768,height:1024},colorScheme:'dark'});
  test('horizontal and cancelled gestures keep order, vertical touch drag moves only a row',async({page},info)=>{
    const {names,handles,writes,save}=await orderFixture(page,info);
    await expect(handles).toHaveCount(3);
    await page.locator('#bookingAdminTechnicianList').evaluate(el=>el.scrollIntoView({block:'center'}));
    const client=await page.context().newCDPSession(page);
    const gesture=async(mode)=>{
      const start=await handles.last().boundingBox();
      const end=await handles.first().boundingBox();
      const x=start.x+start.width/2,y=start.y+start.height/2;
      const dx=mode==='horizontal'?80:0,dy=mode==='horizontal'?0:end.y+end.height/2-y;
      for(let step=0;step<=6;step++){
        await client.send('Input.dispatchTouchEvent',{type:step?'touchMove':'touchStart',
          touchPoints:[{x:x+dx*step/6,y:y+dy*step/6,id:1}]});
      }
      await client.send('Input.dispatchTouchEvent',{type:mode==='cancel'?'touchCancel':'touchEnd',touchPoints:[]});
    };
    try{
      for(const mode of ['horizontal','cancel']){
        await gesture(mode);
        await expect(names).toHaveText(['10','37','50']);
        await expect(save).toBeHidden();
        await expect(handles.last()).toHaveAttribute('aria-expanded','false');
      }
      await gesture('reorder');
      await expect(names).toHaveText(['50','10','37']);
      await expect(save).toBeVisible();
      await expect(page.locator('#bookingAdminTechnicianModal')).toBeHidden();
      expect(writes).toHaveLength(0);
    }finally{await client.detach();}
  });
});
