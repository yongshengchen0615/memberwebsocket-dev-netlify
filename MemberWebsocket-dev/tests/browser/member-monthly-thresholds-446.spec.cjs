'use strict';
const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.join(__dirname,'../..');
const fragment=fs.readFileSync(path.join(root,'member/index.html'),'utf8').match(/<details class="member-monthly-benefits" data-member-monthly-tier-widget[\s\S]*?<\/details>/)[0];
const perks={pointTicketsPerUse:2,eventTicketsPerDay:1,maxOnlineBookingDays:30,minOnlineBookingDays:0,activityBonusPercent:20,friendBookingBonusPercent:17,companionBookingBonusPercent:17,activityBonusPoints:1};
const row=(key,label,requiredServiceMinutes,styleKey)=>({key,label,requiredServiceMinutes,styleKey,privileges:perks,offers:[{kind:'ticket',title:'模擬優惠券'}]});
const tiers=[row('general','銅級會員（非常長的商家自訂階級名稱）',0,'forest'),row('silver','銀級會員（可跨行的完整階級名稱）',600,'ocean'),row('gold','金級會員（專屬服務會員）',1800,'gold'),row('platinum','白金會員（最高階完整名稱）',3600,'platinum')];
const profile={lineUserId:'synthetic-446',status:'active',tierKey:'general',tier:'銅級會員',profileComplete:true,membershipRequired:false,tierProgress:{serviceMinutesTotal:480,currentRequiredServiceMinutes:0,nextTierKey:'silver',nextTierLabel:tiers[1].label,nextRequiredServiceMinutes:600,remainingServiceMinutes:120,isHighestTier:false}};
const routes={'/month.css':'member/monthly-tier-benefits.css','/month.js':'member/monthly-tier-benefits.js','/theme.css':'theme.css'};
let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(routes[u.pathname]){
   const type=u.pathname.endsWith('.css')?'text/css':'application/javascript';
   res.writeHead(200,{'Content-Type':type});res.end(fs.readFileSync(path.join(root,routes[u.pathname])));return;
  }
  if(u.pathname!=='/fixture'){res.writeHead(404);res.end();return;}
  const theme=u.searchParams.get('theme')==='dark'?'dark':'light';
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  res.end(`<!doctype html><html lang="zh-Hant" data-theme="${theme}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/month.css"><style>body{margin:0} main{box-sizing:border-box;max-width:740px;padding:12px;margin:0 auto}</style></head><body><main>${fragment}</main><script src="/month.js"></script><script>
  const tiers=${JSON.stringify(tiers)}, profile=${JSON.stringify(profile)};
  const config={supabaseUrl:'https://fixture.invalid',business:'shop-a'};
  window.qaCalls=0;window.BusinessContext={slug:'shop-a'};
  window.MemberSystem={request:async()=>{window.qaCalls++;return {month:'2026-11',exclusiveTechnicianConfigured:true,tiers};}};
  const root=document.querySelector('[data-member-monthly-tier-widget]');
  window.fixtureReady=window.MemberMonthlyTierBenefits.bind(root,config,'synthetic-token',profile,'member');
  window.fixtureUpdate=remaining=>window.MemberMonthlyTierBenefits.bind(root,config,'synthetic-token',{...profile,tierProgress:{...profile.tierProgress,remainingServiceMinutes:remaining}},'member');
  </script></body></html>`);
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{if(server)await new Promise(resolve=>server.close(resolve));});
for(const [width,theme]of [[320,'light'],[320,'dark'],[390,'dark'],[1024,'light'],[1024,'dark']])test(`AC446-UI-001 actual monthly widget long labels, minutes and only own progress at ${width}px ${theme}`,async({page})=>{
 await page.setViewportSize({width,height:900});
 await page.goto(base+'/fixture?theme='+theme);
 await page.evaluate(()=>window.fixtureReady);
 const widget=page.locator('[data-member-monthly-tier-widget]');
 const summary=widget.locator('.member-monthly-benefits-heading');
 await expect(widget).not.toHaveAttribute('open','');
 expect(await page.evaluate(()=>window.qaCalls)).toBe(0);
 await summary.focus();await page.keyboard.press('Enter');
 const tabs=widget.locator('.member-monthly-tab');
 await expect(tabs).toHaveCount(4);
 await expect(widget.locator('.member-monthly-tab-threshold')).toHaveText(['門檻 0 分鐘','門檻 10 小時','門檻 30 小時','門檻 60 小時']);
 await expect(widget.locator('.member-monthly-tab-progress')).toHaveText(/還差 2 小時/);
 await expect(widget.locator('.member-monthly-tier-progress')).toHaveText(/還差 2 小時/);
 const privilegeItems=widget.locator('.member-monthly-privilege-item');
 await expect(privilegeItems).toHaveCount(8);
 await expect(widget.locator('.member-monthly-privilege-examples')).toHaveCount(8);
 await expect(widget.locator('.member-monthly-privilege-title')).toHaveText('會員專屬禮遇');
 await expect(widget.locator('.member-monthly-privilege-condition')).toHaveCount(8);
 await expect(widget.locator('.member-monthly-privilege-item').nth(5)).not.toContainText(/推薦人|邀請人的階級/);
 for(let index=0;index<8;index++){
  const item=privilegeItems.nth(index);
  const disclosure=item.locator('summary');
  await expect(disclosure).toHaveAccessibleName(await item.locator('dt').textContent()+'：查看說明');
  await disclosure.focus();await page.keyboard.press('Enter');
  await expect(disclosure).toBeFocused();
  const layout=await item.evaluate(node=>{
   const trigger=node.querySelector('summary');
   const button=trigger.getBoundingClientRect(),style=getComputedStyle(trigger);
   const gap=parseFloat(style.outlineOffset)+parseFloat(style.outlineWidth);
   const lines=Array.from(node.querySelectorAll('.member-monthly-privilege-rule'));
   return {
    focus:trigger.matches(':focus-visible')&&style.outlineStyle==='solid'&&parseFloat(style.outlineWidth)>=2,
    before:button.top-gap-node.querySelector('.member-monthly-privilege-condition').getBoundingClientRect().bottom,
    after:lines[0].getBoundingClientRect().top-button.bottom-gap,
    lines:lines.every((line,i)=>line.clientWidth+1>=line.scrollWidth&&
      (!i||line.getBoundingClientRect().top>lines[i-1].getBoundingClientRect().bottom))
   };
  });
  expect(layout.focus).toBe(true);
  expect(layout.before).toBeGreaterThanOrEqual(4);
  expect(layout.after).toBeGreaterThanOrEqual(4);
  expect(layout.lines).toBe(true);
  await expect(item.locator('.member-monthly-privilege-examples')).toBeVisible();
  await expect(item.locator('.member-monthly-privilege-condition')).toBeVisible();
  await expect(item.locator('.member-monthly-privilege-example-arrow').first()).toHaveAttribute('aria-hidden','true');
  const fitsExample=await item.locator('.member-monthly-privilege-examples').evaluate(node=>
   node.scrollWidth<=node.clientWidth+1&&Array.from(node.querySelectorAll('.member-monthly-privilege-example')).every(row=>row.scrollWidth<=row.clientWidth+1));
  expect(fitsExample).toBe(true);
 }
 await expect(privilegeItems.nth(4).locator('.member-monthly-privilege-example')).toHaveCount(3);
 await expect(privilegeItems.nth(4)).toContainText('階級累積 144 分鐘');
 await expect(privilegeItems.nth(5)).toContainText('此階好友額外累積 10 分鐘');
 await expect(privilegeItems.nth(6)).toContainText('本人額外累積 10 分鐘');
 await expect(privilegeItems.nth(7)).toContainText('未設定活動專屬技師時不發放');

 const fits=await tabs.evaluateAll(nodes=>nodes.every(node=>{
  const label=node.querySelector('.member-monthly-tab-label');
  const threshold=node.querySelector('.member-monthly-tab-threshold');
  return node.scrollWidth<=node.clientWidth+1&&label.scrollWidth<=label.clientWidth+1&&threshold.scrollWidth<=threshold.clientWidth+1&&label.getBoundingClientRect().right<=node.getBoundingClientRect().right+1;
 }));
 expect(fits).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await tabs.nth(2).focus();await page.keyboard.press('Enter');
 await expect(widget.locator('.member-monthly-tier-heading h4')).toHaveText(tiers[2].label);
 await expect(widget.locator('.member-monthly-tier-threshold')).toHaveText('門檻 30 小時');
 await expect(widget.locator('.member-monthly-tier-progress')).toHaveCount(0);
 await page.evaluate(()=>window.fixtureUpdate(90));
 await expect(widget.locator('.member-monthly-tab-progress')).toHaveText(/還差 1 小時 30 分鐘/);
 expect(await page.evaluate(()=>window.qaCalls)).toBe(1);
 await summary.focus();await page.keyboard.press('Enter');await expect(widget).not.toHaveAttribute('open','');
});

test('AC446-UI-002: same member rebinding after module changes discards stale examples and preserves direct tickets', async ({page}) => {
  const {loadCatalogue, database} = require('../helpers/monthly-catalogue.cjs');
  const api = await loadCatalogue();
  api.tenant = {features:{membership:true, points:true, events:true, booking:false, calendar:false}};
  const data = await api.monthlyTierBenefits(database({rows:{membership_tier_settings:[
    {tier_key:'general', required_service_minutes:0, point_tickets_per_use:2, event_tickets_per_day:1,
      activity_bonus_percent:20, friend_booking_bonus_percent:10, min_online_booking_days:0},
    {tier_key:'silver', required_service_minutes:600, tier_label:tiers[1].label},
  ]}}), {id:'synthetic-446'});
  await page.setViewportSize({width:320,height:900});
  await page.goto(base+'/fixture?theme=dark');
  await page.evaluate(()=>window.fixtureReady);
  await page.evaluate(()=>{
    config.grantedFeatures={membership:true, booking:true, points:true, events:true, calendar:true};
    return window.fixtureUpdate(120);
  });
  const items = page.locator('.member-monthly-privilege-item');
  await page.locator('.member-monthly-benefits-heading').click();
  await expect(items).toHaveCount(8);
  await page.evaluate(async ({features, data})=>{
    config.grantedFeatures = features;
    window.MemberSystem.request = async ()=>{window.qaCalls++;return data;};
    await window.MemberMonthlyTierBenefits.bind(root,config,'synthetic-token',profile,'member');
  }, {features:api.tenant.features, data});
  await expect(items.locator('dt')).toHaveText(['集點卡券每日最多使用','活動券每日最多使用']);
  await expect(page.locator('.member-monthly-tier-progress')).toHaveText(/還差 2 小時/);
  await items.first().locator('summary').click();
  await expect(items.first().locator('p')).toContainText('較低');
  await expect(items.first().locator('p')).not.toContainText('預約');
  await page.evaluate(()=>window.fixtureUpdate(90));
  await expect(page.locator('.member-monthly-tier-progress')).toHaveText(/還差 1 小時 30 分鐘/);
  expect(await page.evaluate(()=>window.qaCalls)).toBe(2);
  await page.locator('.member-monthly-benefits-heading').click();
  await page.evaluate(()=>{config.grantedFeatures.booking=true;return window.fixtureUpdate(80);});
  await expect(items).toHaveCount(0);
  await page.evaluate(()=>{config.grantedFeatures.membership=false;return window.fixtureUpdate(80);});
  await expect(page.locator('[data-member-monthly-tier-widget]')).toBeHidden();
  expect(await page.evaluate(()=>window.qaCalls)).toBe(2);
});

test('AC446-UI-003: suspended rewards show no projected amounts, reloading after designation restores examples',async({page})=>{
  await page.setViewportSize({width:320,height:900});
  await page.goto(base+'/fixture?theme=dark');
  await page.evaluate(()=>window.fixtureReady);
  await page.evaluate(()=>{
    window.fixtureDesignated=false;
    window.MemberSystem.request=async()=>({month:'2026-11',tiers,exclusiveTechnicianConfigured:window.fixtureDesignated});
  });
  await page.locator('.member-monthly-benefits-heading').click();
  const friend=page.locator('.member-monthly-privilege-item').filter({hasText:'回饋好友時數'});
  await expect(friend.locator('dd').first()).toHaveText('暫不提供此時數獎勵');
  await friend.locator('summary').click();
  await expect(friend.locator('p')).toContainText('尚未設定活動專屬技師');
  await expect(friend).not.toContainText('17%');
  await expect(friend.locator('.member-monthly-privilege-examples')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.evaluate(()=>{window.fixtureDesignated=true;});
  await page.locator('[data-member-monthly-tier-reload]').click();
  await expect(friend.locator('dd').first()).toHaveText('+17%');
  await friend.locator('summary').click();
  await expect(friend.locator('.member-monthly-privilege-examples')).toContainText('此階好友額外累積 10 分鐘');
});

test('AC446-UI-004: single-person booking only removes the companion incentive, refresh rechecks the shop policy',async({page})=>{
  const {loadCatalogue,database}=require('../helpers/monthly-catalogue.cjs');
  const api=await loadCatalogue();
  api.tenant={features:{membership:true,booking:true,points:true,events:true,calendar:true}};
  const data=async size=>api.monthlyTierBenefits(database({rows:{
    membership_tier_settings:[{tier_key:'general',required_service_minutes:0,
      point_tickets_per_use:2,friend_booking_bonus_percent:10,companion_booking_bonus_percent:10}],
    booking_settings:[{id:1,primary_technician_id:'fixture-designation',max_party_size:size}],
  }}),{id:'synthetic-member'});
  await page.setViewportSize({width:320,height:740});
  await page.goto(base+'/fixture?theme=dark');
  await page.evaluate(()=>window.fixtureReady);
  await page.evaluate(rows=>{
    window.MemberSystem.request=async()=>rows.shift();
  },[await data(1),await data(3),await data(1)]);
  await page.locator('.member-monthly-benefits-heading').click();
  const labels=page.locator('.member-monthly-privilege-item dt');
  const retained=['集點卡券每日最多使用','回饋好友時數'];
  await expect(labels).toHaveText(retained);
  const reload=page.locator('[data-member-monthly-tier-reload]');
  await reload.click();
  await expect(labels).toHaveText([...retained,'好友同行加贈時數']);
  const companion=page.locator('.member-monthly-privilege-item').filter({hasText:'好友同行加贈時數'});
  await companion.locator('summary').click();
  await expect(companion.locator('p')).toContainText('本人選一般技師時，好友選專屬技師也無法替代');
  await expect(companion).toContainText('本人額外累積 6 分鐘');
  await reload.click();
  await expect(labels).toHaveText(retained);
  await expect(companion).toHaveCount(0);
});

test('AC446-UI-005: a live grant change clears current rewards and an in-flight response cannot restore them', async({page})=>{
  await page.goto(base+'/fixture?theme=dark');
  await page.evaluate(()=>{
    config.grantedFeatures={membership:true,booking:true};
    return window.fixtureUpdate(120);
  });
  const rootNode=page.locator('[data-member-monthly-tier-widget]');
  const items=rootNode.locator('.member-monthly-privilege-item');
  await rootNode.locator(':scope > summary').click();
  await expect(items).toHaveCount(8);
  await page.evaluate(()=>{
    window.applyGrants=features=>{
      config.grantedFeatures=features;
      window.dispatchEvent(new CustomEvent('business:features-changed',{detail:{features}}));
    };
    window.MemberSystem.request=()=>new Promise(resolve=>{
      window.qaCalls++;
      window.completeRefresh=()=>resolve({month:'2026-11',tiers});
    });
    window.applyGrants({membership:true,booking:false});
  });
  await expect(items).toHaveCount(0);
  const overview=rootNode.locator('[data-member-monthly-tier-overview]');
  await expect(overview).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>{
    window.applyGrants({membership:false,booking:false});
    window.completeRefresh();
    window.applyGrants({membership:true,booking:true});
  });
  await expect(overview).toHaveAttribute('aria-busy','false');
  await expect(rootNode).toBeHidden();
  await expect(items).toHaveCount(0);
  expect(await page.evaluate(()=>window.qaCalls)).toBe(2);
});
