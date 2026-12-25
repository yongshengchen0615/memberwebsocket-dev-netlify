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

for(const mode of ['light','dark'])test('UI-456 member profile input boundaries and focus '+mode,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.emulateMedia({colorScheme:mode});
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!==origin)return route.abort();
  const file=path.resolve(root,'.'+u.pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404,body:''});
  if(file.endsWith('.js')&&file!==path.join(root,'theme.js'))return route.fulfill({contentType:'application/javascript',body:''});
  return route.fulfill({contentType:file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'application/octet-stream',body:fs.readFileSync(file)});
 });
 await page.goto(origin+'/member/index.html');
 await expect(page.locator('html')).toHaveAttribute('data-theme',mode);
 // Show only the genuine profile setup state, not logged-in data.
 await page.evaluate(()=>{
  document.querySelector('#loadingView')?.classList.add('hidden');
  document.querySelector('#profileSetupView').classList.remove('hidden');
 });
 const contrast=async(selector)=>page.locator(selector).evaluate(e=>{
  const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
  const s=getComputedStyle(e),a=lum(s.borderTopColor),b=lum(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 });
 for(const field of ['#profileSurname','#profileSalutation','.date-input-shell']){
  await expect(page.locator(field)).toBeVisible();
  expect(await contrast(field),field).toBeGreaterThanOrEqual(3);
 }
 await page.locator('#profileSurname').focus();
 expect(await contrast('#profileSurname')).toBeGreaterThanOrEqual(3);
 await page.evaluate(()=>{
  document.querySelector('#profileSetupView').classList.add('hidden');
  document.querySelector('#memberView').classList.remove('hidden');
  document.querySelector('#birthdayEditModal').classList.remove('hidden');
 });
 await expect(page.locator('#birthdayEditInput')).toBeVisible();
 expect(await contrast('#birthdayEditInput')).toBeGreaterThanOrEqual(3);
 await page.locator('#birthdayEditInput').focus();
 expect(await contrast('#birthdayEditInput')).toBeGreaterThanOrEqual(3);
 // No actual account, mutation, data, or authentication involved.
});

test('UI-456 root existing vacation dates remain readable after changing theme',async({page})=>{
 await page.setViewportSize({width:320,height:720});
 await page.emulateMedia({colorScheme:'light'});
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!==origin)return route.abort();
  const file=path.resolve(root,'.'+u.pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404,body:''});
  if(file.endsWith('.js')&&file!==path.join(root,'theme.js'))return route.fulfill({contentType:'application/javascript',body:''});
  return route.fulfill({contentType:file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css':file.endsWith('.js')?'application/javascript':'application/octet-stream',body:fs.readFileSync(file)});
 });
 await page.goto(origin+'/platform/index.html');
 // No sign-in or writes: expose only the existing layout to synthetic state
 // matching paintRootTechnicianVacationDays's actual button markup.
 await page.evaluate(()=>{
  for(const id of ['rootMerchantEntry','rootMerchantTechnicianSchedule','rootMerchantTechnicianVacationForm'])document.getElementById(id).hidden=false;
  const rows=document.getElementById('rootMerchantTechnicianVacationDays');
  for(const [day,off] of [[1,true],[2,false]]){
   const button=document.createElement('button');button.type='button';button.className='secondary';
   button.textContent=day;button.setAttribute('aria-label','2027-01-0'+day+' 休假');button.setAttribute('aria-pressed',String(off));
   if(off)button.dataset.changed='true';
   rows.append(button);
  }
 });
 const rows=page.locator('#rootMerchantTechnicianVacationDays');
 for(const mode of ['light','dark']){
  await page.evaluate(mode=>window.LumenTheme.set(mode),mode);
  await expect(page.locator('html')).toHaveAttribute('data-theme',mode);
  await expect(rows.getByRole('button',{name:'2027-01-01 休假'})).toBeVisible();
  const m=await rows.evaluate(el=>{
   const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const ratio=(a,b)=>{a=lum(a);b=lum(b);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
   const selected=getComputedStyle(el.querySelector('[aria-pressed="true"]'));
   const unselected=getComputedStyle(el.querySelector('[aria-pressed="false"]'));
   return {selected:ratio(selected.color,selected.backgroundColor),unselected:ratio(unselected.color,unselected.backgroundColor),distinct:ratio(selected.backgroundColor,unselected.backgroundColor),changed:selected.outlineStyle};
  });
  expect(m.selected,mode+' selected').toBeGreaterThanOrEqual(4.5);
  expect(m.unselected,mode+' unselected').toBeGreaterThanOrEqual(4.5);
  expect(m.distinct,mode+' states').toBeGreaterThanOrEqual(3);
  expect(m.changed).toBe('dashed');
 }
});
