const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');

const fixtures = [
  { page: 'merchant-admin-request', status: '#merchantAdminRequestStatus', action: '#submitMerchantAdminRequest', hidden: ['#submitMerchantAdminRequest'] },
  { page: 'merchant-notification-self', status: '#bindingStatus', action: '#startBinding', hidden: ['#bindingLink','#bindingCountdown','#finishBinding'] },
  { page: 'notification-recipient-link', status: '#recipientLinkStatus', action: '#retryRecipientLink', hidden: ['#retryRecipientLink','#closeRecipientLink'] },
];
const sizes = [{width:320,height:720},{width:360,height:800},{width:390,height:844},{width:768,height:1024},{width:1280,height:900},{width:844,height:390}];

// No real LINE SDK, account, notification, application or external network.
// The unchanged application/authorization behavior has its own integration tests;
// this fixture exercises only actual HTML, style and theme preference code.
async function openFixture(page, fixture) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://standalone-theme.test') return route.abort();
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({status:404, body:''});
    if (file.endsWith('.js') && file !== path.join(root,'theme.js')) return route.fulfill({contentType:'application/javascript',body:''});
    return route.fulfill({contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8',body:fs.readFileSync(file)});
  });
  await page.emulateMedia({colorScheme:'light'});
  await page.goto(`https://standalone-theme.test/admin/${fixture.page}.html`);
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  for (const hidden of fixture.hidden) await expect(page.locator(hidden)).toBeHidden();
}

for (const fixture of fixtures) test(`UI-456 ${fixture.page}: real static layout, theme persistence, focus and reflow`, async ({page}, info) => {
  await openFixture(page, fixture);
  // Show the normal retry state only inside the isolated visual fixture.
  await page.locator(fixture.action).evaluate(el=>{el.hidden=false;});
  await page.locator(fixture.status).evaluate(el=>{el.textContent='目前無法完成驗證，請稍後再試。'+'這是一段很長但不應推擠操作按鈕的測試文字。'.repeat(7)+'A'.repeat(120);});
  const base = await page.locator('main').evaluate(el=>getComputedStyle(el).backgroundColor);
  for (const mode of ['light','dark']) {
    await page.evaluate(mode=>window.LumenTheme.set(mode),mode);
    await expect(page.locator('html')).toHaveAttribute('data-theme',mode);
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.locator(fixture.action).focus();
      const measurement = await page.evaluate(({action,status})=>{
        const color = value => {
          const nums = value.match(/[\d.]+/g).slice(0,4).map(Number);
          return nums.length === 3 ? nums.concat(1) : nums;
        };
        const ratio = (a,b) => {
          a=color(a);b=color(b);
          const composite=a.slice(0,3).map((c,i)=>c*a[3]+b[i]*(1-a[3]));
          const lum = x=>x.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
          const x=lum(composite), y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
        };
        const card=document.querySelector('main'), btn=document.querySelector(action), heading=card.querySelector('h1'), statusEl=document.querySelector(status);
        const cs=getComputedStyle(card), bs=getComputedStyle(btn), rect=btn.getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>innerWidth+1,cardOverflow:card.scrollWidth>card.clientWidth+1,
          actionVisible:rect.width>0&&rect.height>=44&&rect.left>=-1&&rect.right<=innerWidth+1,
          heading:ratio(getComputedStyle(heading).color,cs.backgroundColor),status:ratio(getComputedStyle(statusEl).color,cs.backgroundColor),
          button:ratio(bs.color,bs.backgroundColor),focus:ratio(bs.outlineColor,cs.backgroundColor),outline:bs.outlineStyle};
      },fixture);
      expect(measurement.overflow,`${mode} ${size.width} page overflow`).toBe(false);
      expect(measurement.cardOverflow,`${mode} ${size.width} card overflow`).toBe(false);
      expect(measurement.actionVisible).toBe(true);
      for(const key of ['heading','status','button']) expect(measurement[key],`${mode} ${size.width} ${key}`).toBeGreaterThanOrEqual(4.5);
      expect(measurement.outline).toBe('solid');
      expect(measurement.focus).toBeGreaterThanOrEqual(3);
      for(const hidden of fixture.hidden.filter(x=>x!==fixture.action)) await expect(page.locator(hidden)).toBeHidden();
      if(size.width===320||size.width===1280)await info.attach(`${fixture.page}-${mode}-${size.width}`,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
    }
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
    expect(await page.locator('body').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(32);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.evaluate(()=>{document.documentElement.style.fontSize='';});
  }
  expect(await page.locator('main').evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(base);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  for(const hidden of fixture.hidden) await expect(page.locator(hidden)).toBeHidden();
});
