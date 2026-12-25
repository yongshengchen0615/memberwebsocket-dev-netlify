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
])test('calendar-first entry and header snapshot switch '+variant.name,async({page},info)=>{
 await page.setViewportSize({width:variant.width,height:844});
 await page.addInitScript(theme=>{
   localStorage.setItem('booking-mode:v2:test:mode-a','accessible');
   window.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.theme=theme;});
 },variant.theme);
 await page.goto(base+'/booking/?member=test:mode-a');
 const toggle=page.locator('#bookingAccessibleToggle');
 const name=page.locator('#memberName');
 const calendar=page.locator('[data-booking-standard]');
 const panel=page.locator('#bookingAccessiblePanel');
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(toggle).toHaveText('開啟快照模式');
 await expect(name).toBeVisible();
 await expect(toggle).toBeVisible();
 await expect(page.locator('#calendarGrid')).toBeVisible();
 await expect(panel).toBeHidden();
 const tier=page.locator('#membershipProgress');
 const offers=page.locator('[data-member-monthly-tier-widget]');
 await expect(tier).toBeHidden();
 await expect(page.locator('[data-membership-current-tier]')).toHaveText('黃金會員');
 await expect(tier.locator('[data-membership-progress-track]')).toBeHidden();
 await expect(offers).toBeVisible();
 expect(await tier.evaluate(el=>el.previousElementSibling?.classList.contains('topbar'))).toBe(true);
 expect(await tier.evaluate(el=>el.nextElementSibling?.matches('[data-member-monthly-tier-widget]'))).toBe(true);
 expect(await offers.count()).toBe(1);
 await expect(page.locator('[data-booking-flow], .booking-flow-step')).toHaveCount(0);
 await expect(page.locator('script[src*="booking-flow.js"]')).toHaveCount(0);
 expect(await toggle.evaluate(el=>el.previousElementSibling?.id)).toBe('memberName');
 expect(await toggle.evaluate(el=>Boolean(el.closest('#bookingView .topbar .account-menu')))).toBe(true);
 const layout=await page.evaluate(()=>{
   const button=document.getElementById('bookingAccessibleToggle').getBoundingClientRect();
   const member=document.getElementById('memberName').getBoundingClientRect();
   const header=document.querySelector('#bookingView .topbar').getBoundingClientRect();
   const calendar=document.querySelector('#calendarGrid').getBoundingClientRect();
   return {buttonLeft:button.left,buttonRight:button.right,buttonTop:button.top,buttonHeight:button.height,
     memberRight:member.right,memberHeight:member.height,headerBottom:header.bottom,calendarTop:calendar.top,
     pageWidth:document.documentElement.scrollWidth,viewport:innerWidth};
 });
 expect(layout.memberHeight).toBeGreaterThan(0);
 expect(layout.memberRight).toBeLessThanOrEqual(layout.buttonLeft+1);
 expect(layout.buttonHeight).toBeGreaterThanOrEqual(44);
 expect(layout.buttonTop).toBeGreaterThanOrEqual(0);
 expect(layout.buttonRight).toBeLessThanOrEqual(layout.viewport+1);
 expect(layout.pageWidth).toBeLessThanOrEqual(layout.viewport+1);
 expect(layout.calendarTop).toBeGreaterThan(layout.headerBottom);
 // The initial calendar month label uses the same readable foreground
 // as the actual populated calendar, including the dark loading state.
 const monthContrast=await page.locator('#calendarMonthLabel').evaluate(el=>{
   let current=el,background;
   while(current){background=getComputedStyle(current).backgroundColor;if(background!=='rgba(0, 0, 0, 0)')break;current=current.parentElement;}
   const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const a=lum(getComputedStyle(el).color),b=lum(background);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 });
 expect(monthContrast,'booking month '+variant.name).toBeGreaterThanOrEqual(4.5);
 const image=info.outputPath('booking-calendar-first.png');
 await page.screenshot({path:image});await info.attach('booking-calendar-first',{path:image,contentType:'image/png'});
 await page.locator('#memberNote').evaluate(el=>el.value='unsent draft');
 await toggle.click();
 await expect(toggle).toHaveAttribute('aria-pressed','true');
 await expect(toggle).toHaveText('返回一般預約模式');
 await expect(calendar).toBeHidden();
 await expect(panel).toBeVisible();
 await expect(offers).toBeVisible();
 const offersBounds=await offers.boundingBox();
 const panelBounds=await panel.boundingBox();
 expect(panelBounds.y).toBeGreaterThanOrEqual(offersBounds.y+offersBounds.height-1);
 await toggle.click();
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
 await expect(panel).toBeHidden();
 expect(await page.locator('#memberNote').inputValue()).toBe('unsent draft');
 await toggle.click();await page.reload();
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
 await expect(panel).toBeHidden();
 expect(await page.evaluate(()=>localStorage.getItem('booking-mode:v2:test:mode-a'))).toBe('accessible');
 await page.goto(base+'/booking/?member=test:mode-b');
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
 await page.goto(base+'/booking/?member=test:mode-a');
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await expect(calendar).toBeVisible();
});
test('storage errors or legacy preferences cannot bypass calendar-first entry',async({page})=>{
 await page.addInitScript(()=>{
   localStorage.setItem('booking-accessible-mode','1');
   localStorage.setItem('booking-mode:v2:test:mode-a','accessible');
 });
 await page.goto(base+'/booking/');
 await expect(page.locator('#bookingAccessibleToggle')).toHaveAttribute('aria-pressed','false');
 await expect(page.locator('#calendarGrid')).toBeVisible();
 await page.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new Error('storage unavailable');}});});
 await page.reload();
 const toggle=page.locator('#bookingAccessibleToggle');
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await toggle.click();
 await expect(toggle).toHaveAttribute('aria-pressed','true');
 await page.reload();
 await expect(toggle).toHaveAttribute('aria-pressed','false');
});
