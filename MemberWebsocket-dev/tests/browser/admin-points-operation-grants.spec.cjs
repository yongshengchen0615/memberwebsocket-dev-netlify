const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('a read-only points workspace preserves lists but hides creation, editing, sorting and policy settings',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,points:true};
 data.operatorCapabilities={pointsActions:{manage:false,grant:true}};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await expect(page.locator('#adminView')).toBeVisible();
 await page.locator('#cardsTab').click();
 const createCard=page.locator('#newCardButton'),cardList=page.locator('#cardListItems');
 await expect(createCard).toBeHidden();
 await expect(cardList.getByRole('button')).toHaveCount(0);
 await expect(cardList.locator('[data-card-id]')).toHaveCount(2);
 await expect(page.locator('#pointCardGlobalTicketSettings')).toBeHidden();
 await page.locator('#ticketSettingsTab').click();
 await expect(page.locator('#newTicketButton')).toBeHidden();
 await expect(page.locator('#ticketListItems').getByRole('button')).toHaveCount(0);
 const apply=manage=>page.evaluate(allowed=>window.BusinessWorkspace.apply({
  features:{membership:true,points:true},business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{pointsActions:{manage:allowed,grant:true}}
 }),manage);
 await apply(true);
 await page.locator('#cardSettingsTab').click();
 await createCard.click();
 await expect(page.locator('#cardForm')).toBeVisible();
 await apply(false);
 await expect(page.locator('#cardForm')).toBeHidden();
 await expect(createCard).toBeHidden();
});
