const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const entries=['index.html','member/index.html','points/index.html','event/index.html','calendar/index.html','booking/index.html','admin/index.html','admin/workspace.html','admin/frontdesk-settings/index.html','admin/merchant-admin-request.html','admin/merchant-notification-self.html','admin/notification-recipient-link.html','platform/index.html','frontdesk/index.html','frontdesk-shared/index.html','technician/index.html'];
const origin='https://theme-startup.test';
// Load actual markup and theme implementation, but no sign-in/booking/LINE or
// other business scripts. Probe runs at the first body parser milestone rather
// than after load, when a deferred initializer could hide an incorrect theme.
for(const entry of entries)test('UI-456 early stored theme and reload '+entry,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.emulateMedia({colorScheme:'light'});
 await page.addInitScript(()=>{if(!sessionStorage.getItem('seeded')){localStorage.setItem('lumen-color-theme-v1','dark');sessionStorage.setItem('seeded','1');}});
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!==origin)return route.abort();
  if(u.pathname==='/theme-startup-probe.js')return route.fulfill({contentType:'application/javascript',body:'window.themeAtBodyStart=document.documentElement.dataset.theme'});
  const file=path.resolve(root,'.'+u.pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404,body:''});
  if(file.endsWith('.js')&&file!==path.join(root,'theme.js'))return route.fulfill({contentType:'application/javascript',body:''});
  const body=fs.readFileSync(file);
  if(file.endsWith('.html')){
   const html=body.toString().replace(/<body\b[^>]*>/i,m=>m+'<script src="/theme-startup-probe.js"></script>');
   return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  }
  return route.fulfill({contentType:file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'application/octet-stream',body});
 });
 await page.goto(origin+'/'+entry);
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 expect(await page.evaluate(()=>window.themeAtBodyStart)).toBe('dark');
 await page.evaluate(()=>window.LumenTheme.set('light'));
 await page.reload();
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 expect(await page.evaluate(()=>window.themeAtBodyStart)).toBe('light');
 expect(await page.evaluate(()=>localStorage.getItem('lumen-color-theme-v1'))).toBe('light');
});
