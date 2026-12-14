const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('technician reviewer does not inherit booking service-catalog editing',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:false,serviceCatalog:false};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminServicesSubtab').click();
 await expect(page.locator('#bookingAdminServiceList')).toBeVisible();
 await expect(page.locator('#bookingAdminNewServiceButton')).toBeHidden();
 await expect(page.locator('#bookingAdminNewTypeButton')).toBeHidden();
 await expect(page.locator('#bookingAdminBatchAddButton')).toBeHidden();
 await expect(page.locator('#bookingAdminServiceList').getByRole('button')).toHaveCount(0);
 await expect(page.locator('#bookingAdminTypeList').getByRole('button')).toHaveCount(0);
 const grant=allowed=>page.evaluate(serviceCatalog=>window.BusinessWorkspace.apply({
  features:{membership:true,booking:true},business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianReview:true,technicianRoster:false,serviceCatalog},
 }),allowed);
 await grant(true);
 await page.locator('#bookingAdminNewTypeButton').click();
 await expect(page.locator('#bookingAdminCrudModal')).toBeVisible();
 await page.locator('[data-type-name]').fill('未儲存的測試類型');
 await grant(false);
 await expect(page.locator('#bookingAdminCrudModal')).toBeHidden();
 await expect(page.locator('[data-type-name]')).toHaveCount(0);
 await expect(page.locator('#bookingAdminNewTypeButton')).toBeHidden();
 expect(data.calls.some(x=>x.action==='admin.booking.type.create')).toBe(false);
});

test('turning off booking discards the catalog form before re-enabling access',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:false,serviceCatalog:true};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminServicesSubtab').click();
 await page.locator('#bookingAdminNewTypeButton').click();
 const modal=page.locator('#bookingAdminCrudModal');
 const input=modal.locator('[data-type-name]');
 await input.fill('不應留在畫面中的測試草稿');
 const grant=booking=>page.evaluate(enabled=>window.BusinessWorkspace.apply({
  features:{membership:true,booking:enabled},business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianReview:enabled,technicianRoster:false,serviceCatalog:enabled},
 }),booking);
 await grant(false);
 await expect(modal).toBeHidden();
 await expect(modal.locator('form')).toHaveCount(0);
 await grant(true);
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminServicesSubtab').click();
 await page.locator('#bookingAdminNewTypeButton').click();
 await expect(input).toHaveValue('');
 expect(data.calls.some(x=>x.action==='admin.booking.type.create')).toBe(false);
});
