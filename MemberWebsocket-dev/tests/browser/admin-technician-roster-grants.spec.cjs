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
