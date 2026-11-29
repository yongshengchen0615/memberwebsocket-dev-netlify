const {test,expect}=require('playwright/test');
const http=require('node:http');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'../..');let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/booking/') {
   const html=fs.readFileSync(path.join(root,'booking/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
   res.writeHead(200,{'Content-Type':'text/html'});res.end(html.replace('</body>','<script src="./booking-accessible.js" defer></script><script src="/mode-fixture.js" defer></script></body>'));return;
  }
  if(url.pathname==='/mode-fixture.js') {
   res.writeHead(200,{'Content-Type':'text/javascript'});res.end(`
    window.BookingReceipts={refresh:async()=>{},openAccessible(){}};
    window.BookingBenefits={getItems:()=>[],syncNow(){}};
    window.addEventListener('DOMContentLoaded',()=>{
      window.dispatchEvent(new CustomEvent('booking:member-loaded',{detail:{profile:{lineUserId:new URL(location.href).searchParams.get('member')||'test:mode-a'}}}));
      // The calendar controller is deliberately excluded from this mode fixture.
      // Give its grid a real day so visibility assertions measure ancestor display,
      // not Playwright's zero-area empty-grid behavior.
      const day=document.createElement('button');day.type='button';day.textContent='15';
      document.getElementById('calendarGrid').append(day);
      document.getElementById('memberTier').textContent='黃金會員';
      document.getElementById('loadingView').classList.add('hidden');document.getElementById('bookingView').classList.remove('hidden');
    });`);return;
  }
  const file=path.resolve(root,'.'+url.pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream'});fs.createReadStream(file).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{await new Promise(resolve=>server.close(resolve));});
test.beforeEach(async({page})=>{await page.route('https://**',route=>route.abort());});
for(const variant of [
 {name:'desktop light',width:1280,theme:'light'},
 {name:'desktop dark',width:1280,theme:'dark'},
 {name:'mobile light',width:320,theme:'light'},
 {name:'mobile dark',width:390,theme:'dark'},
])test('booking preference survives refresh and isolates accounts '+variant.name,async({page},info)=>{
 await page.setViewportSize({width:variant.width,height:844});
 await page.addInitScript(theme=>{window.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.theme=theme;});},variant.theme);
 await page.goto(base+'/booking/?member=test:mode-a');
 const toggle=page.locator('#bookingAccessibleToggle');
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(page.locator('#bookingModeTitle')).toHaveText('一般預約模式');
 const calendar=page.locator('[data-booking-standard]');
 await expect(calendar).toBeVisible();
 await expect(page.locator('#calendarGrid')).toBeVisible();
 await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
 const switcher=page.locator('.booking-accessible-switch');
 async function checkModeLayout() {
  const bounds=await switcher.evaluate(el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,viewport:innerWidth,overflow:el.scrollWidth-el.clientWidth}));
  expect(bounds.left).toBeGreaterThanOrEqual(0);expect(bounds.right).toBeLessThanOrEqual(bounds.viewport+1);expect(bounds.overflow).toBeLessThanOrEqual(1);
  expect((await toggle.boundingBox()).height).toBeGreaterThanOrEqual(48);
 }
 async function checkTierPlacement(mode) {
  const tier=page.locator('#membershipProgress');
  await expect(tier).toBeHidden();
  await expect(page.locator('[data-membership-current-tier]')).toHaveText('黃金會員');
  await expect(tier.locator('[data-membership-progress-track]')).toBeHidden();
  expect(await tier.evaluate(el=>el.previousElementSibling?.classList.contains('topbar'))).toBe(true);
  const offers=page.locator('[data-member-monthly-tier-widget]');
  await expect(offers).toBeVisible();
  expect(await tier.evaluate(el=>el.nextElementSibling?.matches('[data-member-monthly-tier-widget]'))).toBe(true);
  expect(await offers.evaluate(el=>el.nextElementSibling?.classList.contains('booking-accessible-switch'))).toBe(true);
  expect(await offers.count()).toBe(1);
  expect(await switcher.evaluate(el=>el.nextElementSibling?.id)).toBe('bookingAccessiblePanel');
  expect(await tier.count()).toBe(1);
  const headerBox=await page.locator('#bookingView .topbar').boundingBox();
  const offersBox=await offers.boundingBox();
  const switchBox=await switcher.boundingBox();
  const nextBox=await (mode==='snapshot' ? page.locator('#bookingAccessiblePanel') : calendar).boundingBox();
  expect(offersBox.y).toBeGreaterThanOrEqual(headerBox.y+headerBox.height-1);
  expect(switchBox.y).toBeGreaterThanOrEqual(offersBox.y+offersBox.height-1);
  expect(nextBox.y).toBeGreaterThanOrEqual(switchBox.y+switchBox.height-1);
  expect(offersBox.x).toBeGreaterThanOrEqual(-1);
  expect(offersBox.x+offersBox.width).toBeLessThanOrEqual(variant.width+1);
 }
 await checkModeLayout();
 await checkTierPlacement('general');
 const generalImage=info.outputPath('booking-general-mode.png');
 await switcher.screenshot({path:generalImage});await info.attach('booking-general-mode',{path:generalImage,contentType:'image/png'});
 await page.locator('#memberNote').evaluate(el=>el.value='unsent draft');
 await toggle.click();await expect(toggle).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('#bookingModeTitle')).toHaveText('快照模式');
 await expect(calendar).toBeHidden();
 await expect(page.locator('#calendarGrid')).toBeHidden();
 await expect(page.locator('#bookingAccessiblePanel')).toBeVisible();
 await checkModeLayout();
 await checkTierPlacement('snapshot');
 expect(await page.evaluate(()=>localStorage.getItem('booking-mode:v2:test:mode-a'))).toBe('accessible');
 await toggle.click();
 await expect(calendar).toBeVisible();
 await expect(page.locator('#calendarGrid')).toBeVisible();
 await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
 await checkTierPlacement('general');
 expect(await page.locator('#memberNote').inputValue()).toBe('unsent draft');
 await toggle.click();await page.reload();await expect(toggle).toHaveAttribute('aria-pressed','true');
 await expect(calendar).toBeHidden();
 await expect(page.locator('#bookingAccessiblePanel')).toBeVisible();
 await checkTierPlacement('snapshot');
 const restoredImage=info.outputPath('booking-mode-restored.png');
 await page.screenshot({fullPage:true,path:restoredImage});await info.attach('booking-mode-restored',{path:restoredImage,contentType:'image/png'});
 await page.goto(base+'/booking/?member=test:mode-b');await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
 await page.goto(base+'/booking/?member=test:mode-a');await expect(toggle).toHaveAttribute('aria-pressed','true');
 await expect(calendar).toBeHidden();
 await toggle.click();await page.reload();await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
 expect(await page.evaluate(()=>localStorage.getItem('booking-mode:v2:test:mode-b'))).toBe(null);
});
test('legacy or corrupt preference and unavailable storage fall back to general mode',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('booking-accessible-mode','1');localStorage.setItem('booking-mode:v2:test:mode-a','invalid');});
 await page.goto(base+'/booking/');await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','false');
 await page.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new Error('storage unavailable');}});});
 await page.reload();const toggle=page.locator('#bookingAccessibleToggle');await expect(toggle).toHaveAttribute('aria-pressed','false');
 await toggle.click();await expect(toggle).toHaveAttribute('aria-pressed','true');await page.reload();await expect(toggle).toHaveAttribute('aria-pressed','false');
});
