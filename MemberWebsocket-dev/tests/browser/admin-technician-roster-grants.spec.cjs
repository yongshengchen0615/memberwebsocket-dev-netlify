const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('technician review permission does not expose technician roster management controls',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:false};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const list=page.locator('#bookingAdminTechnicianList');
 await expect(list.locator('.booking-admin-technician-row').first()).toBeVisible();
 await expect(page.locator('#bookingAdminNewTechnicianButton')).toBeHidden();
 await expect(list.locator('[data-booking-admin-action="disable-technician"]')).toHaveCount(0);
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeHidden();
});

test('roster grant keeps the existing editor and revocation closes it in place',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:true};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const add=page.locator('#bookingAdminNewTechnicianButton');
 const list=page.locator('#bookingAdminTechnicianList');
 await expect(list.locator('[data-booking-admin-action="edit-technician"]').first()).toBeVisible();
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeVisible();
 await add.click();
 const modal=page.locator('#bookingAdminTechnicianModal');
 await expect(modal).toBeVisible();
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
   features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
   operatorCapabilities:{technicianReview:true,technicianRoster:false}
 });
 await expect(modal).toBeHidden();
 await expect(add).toBeHidden();
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeHidden();
 await expect(list.locator('[data-booking-admin-action="edit-technician"]')).toHaveCount(0);
 await expect(list.locator('.booking-admin-technician-row').first()).toBeVisible();
});

test('revoking roster permission removes leave policy and its unsaved settings',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:true};
 host.sessions.set(info.testId,data);
 const calls=[];
 await page.route('https://**',route=>route.abort());
 await page.route(host.base+'/fixture.js',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace("const config={supabaseUrl:",
   "const config={business:'fixture-merchant',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
  await route.fulfill({response,body});
 });
 await page.route(host.base+'/functions/v1/platform-api',async route=>{
  const {action}=route.request().postDataJSON();
  if(action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:[]}}});
  calls.push(action);
  expect(action).toBe('platform.technician.leave-policy.get');
  await route.fulfill({json:{ok:true,data:{version:1,canSave:true,
   policy:{enabled:true,restrictWindows:false,windows:[],maxMonths:2,quotas:[]}}}});
 });
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const panel=page.locator('[data-technician-leave-policy]');
 await expect(panel).toBeVisible();
 const horizon=panel.getByLabel('最多可排幾個月');
 const apply=technicianRoster=>page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
  features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianReview:true,technicianRoster}
 });
 await panel.locator('summary').click();
 await expect(horizon).toHaveValue('2');
 await horizon.fill('7');
 await apply(false);
 await expect(panel).toBeHidden({timeout:2000});
 await expect(panel.locator('form')).toBeHidden();
 await expect(horizon).toHaveValue('');
 await apply(true);
 await expect(panel).toBeVisible();
 await panel.locator('summary').click();
 await expect(horizon).toHaveValue('2');
 expect(calls).toEqual(['platform.technician.leave-policy.get','platform.technician.leave-policy.get']);
 await expect(page.locator('#bookingAdminTechnicianList .booking-admin-technician-row').first()).toBeVisible();
});
