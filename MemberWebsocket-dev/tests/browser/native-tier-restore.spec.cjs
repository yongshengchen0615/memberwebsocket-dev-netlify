'use strict';
const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');

// Exercise the shared practice API against the widget in each shipped page.
// The optional #446 explanations may arrive with a later release. Model its
// labelled details at the render boundary without loading a second app version.
async function widget(page,surface){
 await page.setContent('<main></main>');
 await page.evaluate(html=>{
  const doc=new DOMParser().parseFromString(html,'text/html');
  document.querySelector('main').append(doc.querySelector('[data-member-monthly-tier-widget]'));
 },read(surface+'/index.html'));
 await page.addScriptTag({content:read('user-tour.js')});
 await page.addScriptTag({content:read('member/monthly-tier-benefits.js')});
 await page.evaluate(()=>{
  const root=document.querySelector('[data-member-monthly-tier-widget]');
  const tiers=['general','silver'].map(key=>({key,label:key,offers:[]}));
  window.calls=[];
  window.MemberSystem={request:async(...args)=>{calls.push(args[3]);return {month:'2026-12',tiers};}};
  MemberMonthlyTierBenefits.bind(root,{supabaseUrl:'https://fixture.test',business:'demo'},'fixture',
    {lineUserId:'fixture',tierKey:'general',status:'active',membershipRequired:false,profileComplete:true},'member');
  window.addExplanations=labels=>{
   const panel=root.querySelector('[data-member-monthly-tier-overview] [data-tier-key]');
   for(const label of labels){
    const item=document.createElement('details'),title=document.createElement('summary');
    item.className='member-monthly-privilege-explanation';
    title.setAttribute('aria-label',label+'：查看說明');title.textContent='查看說明';
    item.append(title,'目前資料 '+label);panel.append(item);
   }
  };
  window.startPractice=()=>{
   window.snapshot=NativePagePractice.captureTierView(document);
   root.addEventListener('click',e=>NativePagePractice.trackTierView(snapshot,e.target),true);
  };
  window.restore=()=>NativePagePractice.restoreTierView(snapshot);
 });
 return page.locator('[data-member-monthly-tier-widget]');
}

for(const surface of ['booking','event','member','points','calendar']){
 test('AC-961-TIER restores the original privilege after a tab redraw on '+surface,async({page})=>{
  const root=await widget(page,surface);
  await root.locator(':scope > summary').click();
  const silver=root.locator('button[data-tier-key="silver"]');
  await silver.click();
  await page.evaluate(()=>addExplanations(['會員活動服務時數加成','每日票券']));
  const first=root.getByRole('group').filter({has:page.locator('summary[aria-label="會員活動服務時數加成：查看說明"]')});
  await root.locator('summary[aria-label="會員活動服務時數加成：查看說明"]').click();
  await expect(first).toHaveJSProperty('open',true);
  await page.evaluate(()=>{
   startPractice();
   document.querySelector('[data-member-monthly-tier-tabs]').addEventListener('click',()=>{
    // Reordering or adding a privilege must not open a different explanation.
    addExplanations(['每日票券','新優惠','會員活動服務時數加成']);
   });
  });
  await root.locator('button[data-tier-key="general"]').click();
  await root.locator('summary[aria-label="每日票券：查看說明"]').click();
  await root.locator(':scope > summary').click();
  await page.evaluate(()=>restore());
  await expect(root).toHaveJSProperty('open',true);
  await expect(silver).toHaveAttribute('aria-pressed','true');
  expect(await root.locator('details').evaluateAll(items=>items.map(item=>item.open))).toEqual([false,false,true]);
  await expect(first).toContainText('目前資料 會員活動服務時數加成');
  expect(await page.evaluate(()=>calls)).toEqual(['user.member.monthly-tier-benefits']);
 });
}

test('AC-961-TIER lazy entry restores collapsed details and does not guess ambiguous or removed labels',async({page})=>{
 const root=await widget(page,'event');
 await page.evaluate(()=>startPractice());
 await root.locator(':scope > summary').click();
 await expect(root.locator('button[data-tier-key="general"]')).toHaveAttribute('aria-pressed','true');
 await page.evaluate(()=>addExplanations(['項目一','項目二','項目三']));
 await root.locator('summary[aria-label="項目一：查看說明"]').click();
 await page.evaluate(()=>{
  document.querySelectorAll('details details').forEach(node=>node.remove());
  addExplanations(['項目二','項目二','項目一']);
  document.querySelectorAll('details details').forEach(node=>{node.open=true;});
  restore();
 });
 await expect(root).toHaveJSProperty('open',false);
 expect(await root.locator('details').evaluateAll(items=>items.map(item=>item.open))).toEqual([true,true,false]);
 expect(await page.evaluate(()=>calls)).toEqual(['user.member.monthly-tier-benefits']);
});
