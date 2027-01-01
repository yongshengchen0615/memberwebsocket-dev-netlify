'use strict';
const {test,expect}=require('playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../member/monthly-tier-benefits.js'),'utf8');
const html=`<!doctype html><html lang="zh-Hant"><body>
<details class="member-monthly-benefits" data-member-monthly-tier-widget>
  <summary class="member-monthly-benefits-heading"><strong>本月階級優惠</strong><small data-member-monthly-tier-teaser>展開查看</small></summary>
  <div class="member-monthly-benefits-body">
    <span data-member-monthly-tier-month></span>
    <button data-member-monthly-tier-reload type="button">更新</button>
    <p data-member-monthly-tier-status role="status"></p>
    <div data-member-monthly-tier-tabs class="member-monthly-benefits-tabs"></div>
    <div data-member-monthly-tier-overview></div>
  </div>
</details></body></html>`;
test('AC-024: large authorized monthly catalogue displays every row and exact tab counts without a UI limit',async({page})=>{
  await page.setContent(html);
  await page.evaluate(()=>{
    const offers=Array.from({length:1205},(_,i)=>({
      kind:i%2?'activity':'ticket',title:'優惠-'+String(i).padStart(4,'0'),
      startsOn:'2026-11-01',endsOn:'2026-11-30'
    }));
    const tiers=[
      {key:'general',label:'一般會員',styleKey:'forest',offers},
      {key:'silver',label:'銀級會員',styleKey:'ocean',offers:offers.concat([{kind:'activity',title:'銀級額外活動'}])},
      {key:'gold',label:'金級會員',styleKey:'gold',offers:[]},
      {key:'platinum',label:'白金會員',styleKey:'platinum',offers:[]}
    ];
    window.__requests=0;
    window.MemberSystem={request:async()=>{window.__requests++;return {month:'2026-11',tiers};}};
  });
  await page.addScriptTag({content:source});
  await page.evaluate(()=>window.MemberMonthlyTierBenefits.bind(
    document.querySelector('[data-member-monthly-tier-widget]'),
    {supabaseUrl:'https://example.supabase.co',business:'test-merchant'},'test-token',
    {lineUserId:'qa-member',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'member'));
  expect(await page.evaluate(()=>window.__requests)).toBe(0);
  await page.locator('summary').click();
  await expect(page.locator('[data-member-monthly-tier-tabs] button')).toHaveCount(4);
  await expect(page.locator('.member-monthly-offer')).toHaveCount(1205);
  await expect(page.locator('[data-tier-key="general"] .member-monthly-tab-count')).toHaveText('1205');
  await expect(page.locator('[data-monthly-offer-kind="ticket"] .member-monthly-offer')).toHaveCount(603);
  await expect(page.locator('[data-monthly-offer-kind="activity"] .member-monthly-offer')).toHaveCount(602);
  await expect(page.locator('.member-monthly-offer-group-title')).toHaveText(['票卷','會員活動']);
  await expect(page.locator('.member-monthly-offer-group-count')).toHaveText(['603 項','602 項']);
  await expect(page.locator('[data-monthly-offer-kind="ticket"] .member-monthly-offer').last()).toContainText('優惠-1204');
  await expect(page.locator('[data-monthly-offer-kind="activity"] .member-monthly-offer').last()).toContainText('優惠-1203');
  await page.locator('[data-tier-key="silver"].member-monthly-tab').click();
  await expect(page.locator('[data-tier-key="silver"] .member-monthly-tab-count')).toHaveText('1206');
  await expect(page.locator('.member-monthly-offer')).toHaveCount(1206);
  await expect(page.locator('[data-monthly-offer-kind="ticket"] .member-monthly-offer')).toHaveCount(603);
  await expect(page.locator('[data-monthly-offer-kind="activity"] .member-monthly-offer')).toHaveCount(603);
  await expect(page.locator('.member-monthly-offer-group-count')).toHaveText(['603 項','603 項']);
  await expect(page.locator('[data-monthly-offer-kind="activity"] .member-monthly-offer').last()).toContainText('銀級額外活動');
  await page.locator('[data-tier-key="gold"].member-monthly-tab').click();
  await expect(page.locator('.member-monthly-offer-group-title')).toHaveText(['票卷','會員活動']);
  await expect(page.locator('.member-monthly-offer-group-count')).toHaveText(['0 項','0 項']);
  await expect(page.locator('.member-monthly-tier-empty')).toHaveText(['本月尚無票卷','本月尚無會員活動']);
  await expect(page.locator('.member-monthly-offer')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__requests)).toBe(1,'tier switching should not issue another API request');
  await page.locator('summary').click();
  await expect(page.locator('[data-member-monthly-tier-widget]')).not.toHaveAttribute('open');
});

for (const [width,theme] of [[320,'light'],[390,'dark'],[1280,'light'],[1280,'dark']]) {
  test('AC-025: tier ticket and activity sections readable at '+width+'px '+theme,async({page})=>{
    await page.setViewportSize({width,height:820});
    await page.setContent(html);
    await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
    await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'../../member/monthly-tier-benefits.css'),'utf8')});
    await page.evaluate(()=>{
      window.MemberSystem={request:async()=>({month:'2026-11',tiers:[
        {key:'general',label:'一般會員',styleKey:'forest',offers:[
          {kind:'activity',title:'活動 A',startsOn:'2026-11-10'},
          {kind:'ticket',title:'票券 B',startsOn:'2026-11-20'},
          {kind:'ticket',title:'票券 C',startsOn:'2026-11-28'}
        ]},
        {key:'silver',label:'銀級會員',styleKey:'ocean',offers:[]}
      ]})};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.MemberMonthlyTierBenefits.bind(
      document.querySelector('[data-member-monthly-tier-widget]'),
      {supabaseUrl:'https://example.supabase.co',business:'qa'},'test-token',
      {lineUserId:'qa-member',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'member'));
    await page.locator('summary').click();
    await expect(page.locator('.member-monthly-offer-group')).toHaveCount(2);
    await expect(page.locator('.member-monthly-offer-group-title')).toHaveText(['票卷','會員活動']);
    await expect(page.locator('.member-monthly-offer-group-count')).toHaveText(['2 項','1 項']);
    await expect(page.locator('[data-monthly-offer-kind="ticket"] .member-monthly-offer-title')).toHaveText(['票券 B','票券 C']);
    await expect(page.locator('[data-monthly-offer-kind="activity"] .member-monthly-offer-title')).toHaveText(['活動 A']);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const styles=await page.locator('.member-monthly-offer-group').evaluateAll(nodes=>nodes.map(node=>({
      border:getComputedStyle(node).borderTopStyle,radius:getComputedStyle(node).borderTopLeftRadius
    })));
    expect(styles.every(x=>x.border==='solid'&&x.radius==='10px')).toBe(true);
  });
}

for (const width of [320,1280]) {
  test('AC-027: tier privileges render or hide per tier without changing monthly offers at '+width+'px',async({page})=>{
    await page.setViewportSize({width,height:820});
    await page.setContent(html);
    await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'../../member/monthly-tier-benefits.css'),'utf8')});
    await page.evaluate(()=>{
      window.__monthlyRequests=0;
      window.MemberSystem={request:async()=>{
        window.__monthlyRequests++;
        return {month:'2026-11',tiers:[
          {key:'general',label:'銅級會員',styleKey:'forest',
            privileges:{usableTicketsPerBooking:0,maxOnlineBookingDays:45,activityBonusPercent:25,friendBookingBonusPercent:20,companionBookingBonusPercent:5,activityBonusPoints:2},
            offers:[{kind:'ticket',title:'銅級券',startsOn:'2026-11-01'}]},
          {key:'silver',label:'銀級會員',styleKey:'ocean',privileges:null,
            offers:[{kind:'activity',title:'銀級活動',startsOn:'2026-11-10'}]},
          {key:'gold',label:'金級會員',styleKey:'gold',
            privileges:{usableTicketsPerBooking:0,maxOnlineBookingDays:0,activityBonusPercent:0,friendBookingBonusPercent:0,companionBookingBonusPercent:0,activityBonusPoints:0},
            offers:[{kind:'ticket',title:'金級券',startsOn:'2026-11-12'}]}
        ]};
      }};
    });
    await page.addScriptTag({content:source});
    await page.evaluate(()=>window.MemberMonthlyTierBenefits.bind(
      document.querySelector('[data-member-monthly-tier-widget]'),
      {supabaseUrl:'https://example.supabase.co',business:'qa'},'test-token',
      {lineUserId:'qa-member',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'member'));
    await page.locator('summary').click();
    await expect(page.locator('.member-monthly-privilege-title')).toHaveText('會員專屬禮遇');
    await expect(page.locator('.member-monthly-privilege-item dt')).toHaveText([
      '最遠線上預約','會員活動服務時數加成','回饋好友時數','好友同行加贈時數','會員活動額外獎勵點數'
    ]);
    const activity = page.locator('.member-monthly-privilege-item').filter({hasText:'會員活動服務時數加成'});
    const friend = page.locator('.member-monthly-privilege-item').filter({hasText:'回饋好友時數'});
    const companion = page.locator('.member-monthly-privilege-item').filter({hasText:'好友同行加贈時數'});
    await expect(activity.locator('details')).toHaveCount(1);
    await expect(friend.locator('details')).toHaveCount(1);
    await expect(page.locator('.member-monthly-privilege-value')).toHaveText([
      '45 天','+25%','+20%','+5%','+2 點'
    ]);
    await expect(activity.locator('details')).not.toHaveAttribute('open');
    await expect(friend.locator('details')).not.toHaveAttribute('open');
    await activity.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(activity.locator('details p')).toBeVisible();
    await expect(activity.locator('details p')).toContainText('符合會員活動條件');
    await expect(friend.locator('details')).not.toHaveAttribute('open');
    await friend.locator('summary').click();
    await expect(friend.locator('details p')).toBeVisible();
    // AC448-BOTH-UI: either friend may earn a reward. The shown rate belongs to the recipient's tier.
    await expect(friend.locator('details p')).toContainText(/不論誰邀請誰.*本人預約活動專屬技師.*完成合格服務.*同店所有有效好友.*各自的階級比例.*不足 1 分鐘不計/);
    await expect(friend.locator('details p')).toContainText(/60 分鐘.*20%.*12 分鐘/);
    await expect(friend.locator('details p')).not.toContainText(/推薦人|邀請人/);
    await expect(companion.locator('details')).not.toHaveAttribute('open');
    await companion.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(companion.locator('details p')).toBeVisible();
    await expect(companion.locator('details p')).toContainText(/本人.*活動專屬技師.*第二位起.*完成服務.*你的階級比例/);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await activity.locator('summary').click();
    await expect(activity.locator('details p')).toBeHidden();
    await expect(friend.locator('details p')).toBeVisible();
    await expect(page.locator('.member-monthly-offer-title')).toHaveText('銅級券');
    await page.locator('[data-tier-key="silver"].member-monthly-tab').click();
    await expect(page.locator('.member-monthly-privilege-group')).toHaveCount(0);
    await expect(page.locator('.member-monthly-offer-title')).toHaveText('銀級活動');
    await page.locator('[data-tier-key="gold"].member-monthly-tab').click();
    await expect(page.locator('.member-monthly-privilege-group')).toHaveCount(0);
    await expect(page.locator('.member-monthly-offer-title')).toHaveText('金級券');
    expect(await page.evaluate(()=>window.__monthlyRequests)).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  });
}
