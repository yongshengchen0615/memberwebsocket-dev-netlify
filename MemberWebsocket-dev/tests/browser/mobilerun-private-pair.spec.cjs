const {test,expect}=require('playwright/test');
const path=require('node:path');
const {readFileSync}=require('node:fs');
const ui=path.resolve(__dirname,'../../../validation/952-private-pair-view.mjs');

for(const width of [320,768,1280]) test('AC952 paired review is private, responsive and clears on scope change at '+width,async({page})=>{
  const requests=[];
  page.on('request',r=>requests.push(r.url()));
  await page.setViewportSize({width,height:820});
  await page.emulateMedia({colorScheme:width===768?'light':'dark'});
  await page.clock.install({time:new Date('2026-12-26T13:01:00Z')});
  await page.setContent('<main lang="zh-Hant"></main>');
  await page.addScriptTag({type:'module',content:readFileSync(ui,'utf8')+'\nwindow.pairView=mountPrivatePair;'});
  await page.waitForFunction(()=>typeof window.pairView==='function');
  await page.evaluate(()=>{
    const scope={role:'root',active:true,tenantId:'A',roomKey:'chat',authorizationVersion:'7',enabled:true};
    window.scope=scope;
    const frame=n=>({width:480,height:80,rgb:new Uint8Array(480*80*3).fill(n)});
    window.row={operationId:'verified',tenantId:'A',roomKey:'chat',authorizationVersion:'7',
      capturedAt:Date.UTC(2026,11,26,13,0),expiresAt:Date.UTC(2026,11,26,13,10),first:frame(81),second:frame(193)};
    window.panel=window.pairView(document.querySelector('main'),()=>window.scope);
    window.panel.show('verified',async()=>window.row);
  });
  const cards=page.locator('figure'),pixels=page.locator('canvas');
  await expect(cards).toHaveCount(2);
  await expect(page.locator('figcaption')).toHaveText(['引用預約回覆','原預約資料']);
  expect(await pixels.evaluateAll(nodes=>nodes.map(c=>c.getContext('2d').getImageData(0,0,1,1).data[0]))).toEqual([81,193]);
  await expect(page.locator('time')).toHaveText(/21:00/);
  const [a,b]=await Promise.all([cards.nth(0).boundingBox(),cards.nth(1).boundingBox()]);
  if(width<600) expect(b.y).toBeGreaterThanOrEqual(a.y+a.height);
  else {expect(b.x).toBeGreaterThanOrEqual(a.x+a.width);expect(b.y).toBe(a.y);}
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(page.locator('input,textarea,img,a')).toHaveCount(0);
  const zoom=page.getByRole('button',{name:'放大引用預約回覆'});
  await zoom.click();
  expect(await pixels.first().evaluate(c=>c.clientWidth)).toBe(480);
  await page.evaluate(async()=>{
    await window.panel.show('missing',async()=>({...window.row,operationId:'missing',second:null}));
  });
  await expect(page.getByText('缺少原預約截圖，待確認')).toBeVisible();
  await expect(pixels).toHaveCount(0);
  await page.evaluate(()=>window.panel.show('other',async()=>window.row));
  await expect(cards).toHaveCount(0);
  await page.evaluate(()=>window.panel.show('verified',async()=>({...window.row,tenantId:'B'})));
  await expect(cards).toHaveCount(0);
  await page.evaluate(()=>window.panel.show('verified',async()=>({...window.row,authorizationVersion:'6'})));
  await expect(cards).toHaveCount(0);
  await page.evaluate(()=>window.panel.show('verified',async()=>window.row));
  await expect(pixels).toHaveCount(2);
  await page.evaluate(()=>{window.oldCanvas=document.querySelector('canvas');});
  await page.clock.fastForward(10*60*1000);
  await expect(pixels).toHaveCount(0);
  expect(await page.evaluate(()=>window.oldCanvas.width)).toBe(0);
  await page.evaluate(()=>window.panel.show('verified',async()=>window.row));
  await expect(cards).toHaveCount(0);
  await page.evaluate(async()=>{
    window.row.expiresAt=Date.now()+60000;
    let resolve;
    const wait=new Promise(done=>{resolve=done;});
    const pending=window.panel.show('verified',()=>wait);
    window.scope={...window.scope,tenantId:'B'};
    window.panel.clear();
    resolve(window.row);
    await pending;
  });
  await expect(pixels).toHaveCount(0);
  await page.evaluate(async()=>{
    window.scope={...window.scope,tenantId:'A',role:'admin'};
    window.reads=0;
    await window.panel.show('verified',async()=>{window.reads++;return window.row;});
  });
  expect(await page.evaluate(()=>window.reads)).toBe(0);
  await expect(pixels).toHaveCount(0);
  expect(requests).toEqual([]);
});
