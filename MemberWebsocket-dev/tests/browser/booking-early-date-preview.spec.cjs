const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),site='https://booking-fixture.test',api='https://fixture.supabase.co';
const line={memberLiffId:'2010787602-member',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const config={supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'fixture',...line};
const profile={lineUserId:'U'+'1'.repeat(32),profileComplete:true,displayName:'合成會員',status:'active'};
function gate(){let release;const wait=new Promise(r=>{release=r;});return{wait,release};}
async function fixture(page,{calendarDenied=false,bootstrapDenied=false}={}){
 const hold=gate(),calls=[];
 const currentMonth=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
 const today=currentMonth+'-01',closed=currentMonth+'-12',open=currentMonth+'-15';
 await page.route(site+'/**',route=>{
  const p=new URL(route.request().url()).pathname;
  if(p.endsWith('config.json'))return route.fulfill({json:config});
  const f=path.resolve(root,'.'+(p.endsWith('/')?p+'index.html':p));
  if(!f.startsWith(root+path.sep)||!fs.existsSync(f))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(f)});
 });
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'fixture-token',getDecodedIDToken:()=>({name:'合成會員'})}"}));
 await page.route('https://cdn.jsdelivr.net/**',r=>r.abort());
 await page.route(api+'/**',async r=>{
  if(r.request().method()!=='POST')return r.fulfill({status:204});
  const input=r.request().postDataJSON();calls.push(input.action);
  let data={};
  if(input.action==='platform.business.public')data={business:'fixture-shop',name:'測試店',features:{booking:true,membership:true},line};
  if(input.action==='user.booking.bootstrap'||input.action==='user.member.bootstrap')await hold.wait;
  if(input.action==='user.booking.bootstrap')data={today,settings:{minAdvanceDays:0,maxAdvanceDays:25},services:[],bookings:[]};
  if(input.action==='user.member.bootstrap')data={profile};
  if(input.action==='user.booking.calendar'){
   if(calendarDenied)return r.fulfill({status:403,json:{ok:false,error:{code:'TERMS_RECONSENT_REQUIRED'}}});
   data={month:input.month,today,settings:{minAdvanceDays:0,maxAdvanceDays:25},earliestBookingDate:today,latestBookingDate:currentMonth+'-26',
    occupiedDates:[],holidays:[{calendarItemId:'fixture-holiday',title:'測試店休',startsOn:closed,endsOn:closed}]};
  }
  if(bootstrapDenied&&input.action==='user.booking.bootstrap')return r.fulfill({status:403,json:{ok:false,error:{code:'MEMBERSHIP_REQUIRED'}}});
  return r.fulfill({json:{ok:true,data}});
 });
 await page.goto(site+'/booking/?business=fixture-shop',{waitUntil:'commit'});
 return {hold,calls,closed,open};
}
test('booking shows authenticated date choices before service/history bootstrap and upgrades in place',async({page})=>{
 await page.setViewportSize({width:390,height:840});
 const h=await fixture(page);
 try{
  await expect(page.locator('#bookingView')).toBeVisible({timeout:4400});
  await expect(page.locator('#bookingDatePreviewStatus')).toBeVisible();
  const holiday=page.locator('#calendarGrid [data-date="'+h.closed+'"]');
  await expect(holiday).toHaveAttribute('aria-label',/休假/);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#startDayBookingButton')).toBeDisabled();
  expect(h.calls).not.toContain('user.booking.slots');
  expect(h.calls.indexOf('user.booking.session.claim')).toBeLessThan(h.calls.indexOf('user.booking.calendar'));
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  expect(h.calls.filter(a=>a==='user.booking.calendar')).toHaveLength(1);
  expect(h.calls).not.toContain('user.booking.slots');
 }finally{h.hold.release();}
});
test('calendar refusal cannot reveal a preview and booking eligibility refusal remains blocking',async({page})=>{
 const h=await fixture(page,{calendarDenied:true,bootstrapDenied:true});
 try{
  await expect.poll(()=>h.calls.includes('user.booking.calendar'),{timeout:3500}).toBe(true);
  await expect(page.locator('#bookingView')).toBeHidden();
  h.hold.release();
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#bookingView')).toBeHidden();
  expect(h.calls).not.toContain('user.booking.slots');
 }finally{h.hold.release();}
});
