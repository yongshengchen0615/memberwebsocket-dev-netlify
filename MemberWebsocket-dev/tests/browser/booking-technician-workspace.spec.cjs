const {test,expect}=require('playwright/test');
const {startFixture,version}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>host.close());

test('TECH-ROSTER-001: one top-level technician workspace can save a service and assign or reassign approved personnel',async({page},info)=>{
  await page.setViewportSize({width:390,height:844});
  const run=String(info.testId);
  const writes=[];
  let assignments=[
    {id:'app-approved',displayName:'已核准一號',status:'approved',technicianId:null},
    {id:'app-replacement',displayName:'已核准二號',status:'approved',technicianId:null},
    {id:'app-pending',displayName:'待審核人員',status:'pending',technicianId:null},
    {id:'app-bound',displayName:'他人已分配',status:'approved',technicianId:'tech-2'},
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
    if(action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:assignments}}});
    const f=host.sessions.get(run), id=payload.technicianId||'new-line-tech';
    writes.push({action,...payload});
    if(action.endsWith('.update')&&writes.filter(w=>w.action===action).length===1)
      return route.fulfill({status:409,json:{ok:false,error:{message:'此技師尚有未完成的預約，暫時不能更換分配。',code:'TECHNICIAN_BOOKING_CONFLICT'}}});
    if(action.endsWith('.unlink')) {
      assignments=assignments.map(a=>a.technicianId===id?{...a,technicianId:null}:a);
      return route.fulfill({json:{ok:true,data:{technicianId:id,unlinked:true,updatedAt:version}}});
    }
    if(action.endsWith('.remove')) {
      f.technicians=f.technicians.filter(row=>row.technicianId!==id);
      return route.fulfill({json:{ok:true,data:{technicianId:id,removed:true,unlinked:false}}});
    }
    if(action.endsWith('.create'))f.technicians.push({technicianId:id,...payload,updatedAt:version});
    assignments=assignments.map(a=>a.id===payload.applicantId?{...a,technicianId:id}:a.technicianId===id?{...a,technicianId:null}:a);
    return route.fulfill({json:{ok:true,data:action.endsWith('.create')?{createdTechnicianId:id}:{updatedTechnicianId:id}}});
  });
  await page.goto(host.base+'/admin/?run='+run);
  await expect(page.locator('#adminView')).toBeVisible();
  // The server transport is synthetic; render the real authorization projection
  // that a scoped merchant bootstraps before unlocking the technician tab.
  await page.evaluate(()=>window.BusinessWorkspace.apply({
    business:{slug:'shop-a',name:'QA 商家'},
    features:{membership:true,points:true,events:true,calendar:true,booking:true},
  }));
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
  await page.locator('#bookingAdminNewTechnicianButton').click();
  const chooser=page.locator('#bookingAdminTechnicianApplicant');
  await expect(chooser.locator('option')).toHaveText(['不分配，手動新增技師','已核准一號','已核准二號']);
  await chooser.selectOption('app-approved');
  await page.locator('#bookingAdminTechnicianName').fill('新技師');
  await page.locator('#bookingAdminTechnicianServices input[value="service-1"]').check();
  await page.locator('#bookingAdminSaveTechnicianButton').click();
  await expect(page.locator('#bookingAdminTechnicianModal')).toBeHidden();
  expect(writes[0]).toMatchObject({action:'platform.technician.roster.create',applicantId:'app-approved',allowedServiceIds:['service-1'],name:'新技師',isActive:true});
  await page.locator('.booking-admin-technician-row').filter({hasText:'新技師'}).locator('[data-booking-admin-action="edit-technician"]').click();
  await expect(chooser.locator('option')).toHaveText(['維持目前分配（已核准一號）','已核准二號']);
  await expect(chooser).toHaveValue('');
  await chooser.selectOption('app-replacement');
  await page.locator('#bookingAdminSaveTechnicianButton').click();
  await expect(page.locator('#bookingAdminTechnicianModalMessage')).toContainText('暫時不能更換分配');
  await expect(chooser).toHaveValue('app-replacement');
  await expect(page.locator('#bookingAdminTechnicianServices input[value="service-1"]')).toBeChecked();
  await page.locator('#bookingAdminSaveTechnicianButton').click();
  await expect(page.locator('#bookingAdminTechnicianModal')).toBeHidden();
  expect(writes[1]).toMatchObject({action:'platform.technician.roster.update',technicianId:'new-line-tech',expectedUpdatedAt:version,applicantId:'app-replacement',allowedServiceIds:['service-1']});
  expect(writes[2]).toEqual(writes[1]);
  expect(host.sessions.get(run).calls.filter(c=>c.action==='admin.booking.resources.technician.save')).toHaveLength(0);
  const rosterRow=page.locator('.booking-admin-technician-row').filter({hasText:'新技師'});
  await expect(rosterRow.getByRole('button',{name:'移除',exact:true})).toHaveCount(0);
  await rosterRow.locator('[data-booking-admin-action="edit-technician"]').click();
  const modal=page.locator('#bookingAdminTechnicianModal');
  const unlink=modal.getByRole('button',{name:'取消分配',exact:true});
  await unlink.click();
  await expect(modal.getByText('原本設定的上班時間與休假會移除',{exact:false})).toBeVisible();
  await modal.getByRole('button',{name:'返回',exact:true}).click();
  expect(writes).toHaveLength(3);
  await unlink.click();
  await modal.getByRole('button',{name:'確定取消分配',exact:true}).click();
  await expect(modal.getByText('已取消分配並移除原上班時間與休假。')).toBeVisible();
  expect(writes[3]).toMatchObject({action:'platform.technician.roster.unlink',technicianId:'new-line-tech',
    expectedApplicationId:'app-replacement',expectedUpdatedAt:version});
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await rosterRow.getByRole('button',{name:'停用',exact:true}).click();
  await page.locator('#bookingAdminTechnicianDisabledTab').click();
  await rosterRow.getByRole('button',{name:'移除',exact:true}).click();
  await expect(rosterRow.getByText('歷史預約會保留',{exact:false})).toBeVisible();
  await rosterRow.getByRole('button',{name:'確定移除',exact:true}).click();
  await expect(rosterRow).toHaveCount(0);
  expect(writes[4]).toMatchObject({action:'platform.technician.roster.remove',technicianId:'new-line-tech'});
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
