const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const source=path.resolve(__dirname,'../..');
const identity='U'+'1'.repeat(32);
const tenantId=['00000000-0000-4000-8000-000000000111','00000000-0000-4000-8000-000000000112'];
const features={membership:'會員卡',booking:'預約'};
async function setup(page){
 const calls=[];
 let shops=tenantId.map((id,i)=>({id,name:i?'另一家商家':'第一家商家',slug:i?'another-shop':'first-shop',
  status:'active',version:1,ownerLineUserId:identity,features:{membership:true},onboarding:{adminReady:true}}));
 let operators=tenantId.map((id,i)=>({tenantId:id,business:shops[i].slug,businessName:shops[i].name,lineUserId:'U'+'2'.repeat(32),
  displayName:'同一位管理員',role:'operator_admin',status:'active',tenantFeatures:{membership:true},featureGrants:{membership:true},version:2}));
 await page.route('https://fixture.test/**',route=>{
  const url=new URL(route.request().url());
  if(url.pathname.endsWith('config.json'))return route.fulfill({json:{merchantApprovalVersion:2,platformLiffId:'2012065297-root',
   adminLiffId:'2010791619-admin',supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture'}});
  const f=path.resolve(source,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
  if(!f.startsWith(source+path.sep)||!fs.existsSync(f))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(f)});
 });
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'synthetic-identity'}"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();calls.push(input);let data={};
  if(input.action==='platform.bootstrap')data={tenants:shops,applications:[],features,profile:{displayName:'Root'}};
  if(input.action==='platform.qualification.list')data={qualifications:[]};
  if(input.action==='platform.root.merchant-operator.list')data={operators:operators.map(o=>({...o}))};
  if(input.action==='platform.root.merchant.remove'){
   if(calls.filter(c=>c.action===input.action).length===1)data={status:'removing'};
   else {shops=shops.filter(x=>x.id!==input.tenantId);data={status:'removed'};}
  }
  if(input.action==='platform.root.merchant-operator.purge'){
   operators=operators.filter(x=>x.tenantId!==input.tenantId);data={status:'removed'};
  }
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto('https://fixture.test/platform/?line_initial=1');
 await expect(page.locator('#platformWorkspace')).toBeVisible();
 return calls;
}
for(const width of [390,1280])test(`merchant permanent removal at ${width}px demands exact slug and keeps the same operation for all batches`,async({page})=>{
 await page.setViewportSize({width,height:800});
 const calls=await setup(page);
 await page.locator(`[data-remove-merchant="${tenantId[0]}"]`).click();
 const dialog=page.getByRole('dialog',{name:'永久移除商家'});
 await expect(dialog).toBeVisible();
 await expect(dialog.getByText('商家：第一家商家')).toBeVisible();
 await dialog.locator('input').fill('another-shop');
 await expect(dialog.getByRole('button',{name:'永久移除',exact:true})).toBeDisabled();
 await dialog.locator('input').fill('first-shop');
 await dialog.getByRole('button',{name:'永久移除',exact:true}).click();
 await expect(dialog.getByText('尚有資料待清除。')).toBeVisible();
 await dialog.getByRole('button',{name:'繼續移除'}).click();
 await expect(dialog).not.toBeVisible();
 await expect(page.locator(`[data-remove-merchant="${tenantId[0]}"]`)).toHaveCount(0);
 await expect(page.locator(`[data-remove-merchant="${tenantId[1]}"]`)).toBeVisible();
 const writes=calls.filter(c=>c.action==='platform.root.merchant.remove');
 expect(writes).toHaveLength(2);
 expect(writes[0].tenantId).toBe(tenantId[0]);
 expect(writes[0].requestId).toBe(writes[1].requestId);
});
test('purging one merchant operator leaves the same person in the other merchant',async({page})=>{
 const calls=await setup(page);
 await page.locator(`[data-merchant-operator-open="${tenantId[0]}"]`).click();
 const panel=page.locator('#merchantOperatorReview');
 await panel.getByText('同一位管理員').click();
 page.once('dialog',dialog=>dialog.accept());
 await panel.getByRole('button',{name:'永久移除管理員'}).click();
 await expect(panel.getByText('已永久移除此商家的管理員資料。')).toBeVisible();
 await panel.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
 await page.locator(`[data-merchant-operator-open="${tenantId[1]}"]`).click();
 await expect(panel.getByText('同一位管理員')).toBeVisible();
 expect(calls.filter(c=>c.action==='platform.root.merchant-operator.purge').map(c=>c.tenantId)).toEqual([tenantId[0]]);
});

for(const width of [320,390,1280])test(`merchant card actions reflow at ${width}px with doubled text and preserve the removal guard`,async({page})=>{
 await page.setViewportSize({width,height:720});
 const calls=await setup(page);
 const card=page.locator('#tenantList .tenant-card').first();
 await card.evaluate(el=>{
  const pending=el.querySelector('[data-merchant-operator-pending]');
  pending.hidden=false;pending.textContent='待審核 12';
  for(const node of el.querySelectorAll('h3,p,button,span,strong'))node.dataset.normalSize=getComputedStyle(node).fontSize;
  for(const node of el.querySelectorAll('[data-normal-size]'))node.style.fontSize=(2*parseFloat(node.dataset.normalSize))+'px';
 });
 const routine=card.getByRole('group',{name:'商家設定'});
 const lifecycle=card.getByRole('group',{name:'商家狀態與移除'});
 await expect(routine.getByRole('button')).toHaveCount(5);
 for(const label of ['設定閒置下線','一般管理員審核與權限','設定 LINE 登入與通知','調整開放功能','設定使用期限'])
  await expect(routine.getByRole('button',{name:label,exact:label!=='一般管理員審核與權限'})).toBeVisible();
 await expect(lifecycle.getByRole('button',{name:'停用商家'})).toBeVisible();
 await expect(lifecycle.getByRole('button',{name:'永久移除商家'})).toBeVisible();
 expect(await card.evaluate(el=>{
  const outer=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect();
  return document.documentElement.scrollWidth<=innerWidth&&footer.right<=outer.right&&[...el.querySelectorAll('footer button')].every(b=>{
   const box=b.getBoundingClientRect();
   return box.left>=footer.left-.5&&box.right<=footer.right+.5&&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1&&box.height>=44;
  });
 })).toBe(true);
 await lifecycle.getByRole('button',{name:'永久移除商家'}).click();
 const dialog=page.getByRole('dialog',{name:'永久移除商家'});
 await expect(dialog.getByRole('button',{name:'永久移除',exact:true})).toBeDisabled();
 expect(calls.filter(x=>x.action==='platform.root.merchant.remove')).toHaveLength(0);
});
