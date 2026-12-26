const {test,expect}=require('playwright/test');
const path=require('node:path');
const {readFileSync}=require('node:fs');
const ui=path.resolve(__dirname,'../../platform/relay-evidence-review.js');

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

// Run the original root document and handler. Replace LIVE data sources only:
// requests are intercepted before leaving Chromium, including LIFF and assets.
test('AC952 root editor loads one private operation on demand only after the server grants review',async({page})=>{
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const {createPrivateRelayEvidenceReader}=await import('../../supabase/functions/_shared/relay-evidence-reader.mjs');
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 const origin='https://fixture.test',root=path.resolve(__dirname,'../..');
 const tenants=['甲','乙'].map((name,i)=>({id:'10000000-0000-4000-8000-00000000000'+(i+1),
  name,slug:'fixture-'+i,features:{booking:true},line_config:{},status:'active',version:1}));
 const actor='U'+'a'.repeat(32),reads=[],errors=[],loaded=[];
 const now=Date.now();
 const items=[crypto.randomUUID(),crypto.randomUUID()].map((operationId,i)=>({operationId,roomNumber:i+1,
  capturedAt:now-i*1000,expiresAt:now+120000,missing:i?'second':null}));
 const image=n=>({width:8,height:4,rgb:Buffer.alloc(8*4*3,n).toString('base64')});
 let rootAllowed=true,registered=false,enabled=true,hold,wrongTenant=false;
 const read=async({actor:who,tenantId,operationId})=>{
  reads.push([who,tenantId,operationId]);
  const scope={tenantId,roomKey:'private-room',authorizationVersion:'v1'};
  if(!operationId)return {...scope,items};
  if(hold)await hold;
  return {...scope,tenantId:wrongTenant?tenants[1].id:tenantId,...items.find(i=>i.operationId===operationId),
   first:image(80),second:image(180)};
 };
 const db={rpc:async (name,args)=>{
   if(name==='mobilerun_private_reply_evidence'){
    if(args.p_action!=='read')throw Error('only manual reads allowed');
    return {data:await read({actor:args.p_actor,tenantId:args.p_tenant,operationId:args.p_operation})};
   }
   if(['consume_api_rate_limit','platform_record_access_request','platform_is_super_admin','platform_sync_verified_admin_name'].includes(name))return {data:true};
   if(name==='platform_is_root_super_admin')return {data:rootAllowed};
   if(name==='platform_list_tenants')return {data:tenants};
   if(name==='platform_list_applications')return {data:[]};
   if(name==='platform_mobilerun_route_settings')return {data:{mode:enabled?'dedicated':'off',configured:true,
    names:['合成一','合成二'],epoch:'e1',revision:'r1',testDispatchAvailable:enabled,
    activation:{state:enabled?'active':'inactive',enabled}}};
   if(name==='platform_mobilerun_delivery_controls')return {data:{quota:{unlimited:true,reserved:0},
    forceAllRooms:{enabled:true,eligibleRooms:2,revision:'20000000-0000-4000-8000-000000000001'}}};
   if(name==='platform_mobilerun_quota_settings')return {data:{unlimited:true,reserved:0}};
   throw Error(name);
  }};
 const handler=()=>createPlatformHandler({
  db,publicSupabaseUrl:projectUrl,allowedOrigins:new Set([origin]),
  verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:now-1000,displayName:'合成總管'}),
  readPrivateRelayEvidence:createPrivateRelayEvidenceReader({db,projectUrl,publicSupabaseUrl:projectUrl,enabled:registered}),
 });
 await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.hostname==='static.line-scdn.net')return route.fulfill({contentType:'text/javascript',
   body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'root'};"});
  if(url.origin==='https://fixture.supabase.co'&&req.method()==='POST'){
   const body=req.postDataJSON();
   if(['platform.bootstrap','platform.root.mobilerun.settings.read','platform.root.mobilerun.evidence'].includes(body.action)){
    const response=await handler()(new Request(req.url(),{method:'POST',headers:{Origin:origin},body:JSON.stringify(body)}));
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),json:await response.json()});
   }
   if(body.action.includes('.mobilerun.'))errors.push(body.action);
   return route.fulfill({headers:{'Access-Control-Allow-Origin':origin},json:{ok:true,data:{qualifications:[],assignments:[],operators:[]}}});
  }
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/config/config.json')return route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
   memberLiffId:'2010787602-member',platformLiffId:'2012065297-root',merchantApprovalVersion:2
  }});
  const file=path.resolve(root,'.'+(url.pathname==='/platform/'?'/platform/index.html':url.pathname));
  if(!file.startsWith(root+path.sep)||!['.js','.css','.html'].includes(path.extname(file)))return route.abort();
  if(file===ui)loaded.push(url.pathname);
  return route.fulfill({path:file});
 });
 await page.goto(origin+'/platform/');
 const relay=page.getByRole('button',{name:'LINE 預約轉傳設定',exact:true});
 const panel=page.locator('#rootMerchantRelayDialog');
 const action=panel.getByRole('button',{name:'檢視預約引用紀錄'});
 const description='僅供人工核對。截圖無法證明 LINE 原生訊息已送達。檢視不會變更預約或發送通知。';
 const manual=panel.getByText(description,{exact:true});
 const force=panel.getByRole('checkbox',{name:'強制傳送所有聊天室',exact:true});
 const picker=panel.getByRole('combobox',{name:'選擇引用紀錄'});
 const pixels=panel.locator('canvas');
 const close=()=>panel.getByRole('button',{name:'關閉',exact:true}).click();
 await relay.first().click();
 await expect(panel.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 await expect(force).toBeChecked();
 await expect(action).toHaveCount(0);
 await expect(manual).toHaveCount(0);
 expect(loaded).toEqual([]);
 expect(reads).toEqual([]);
 await close();
 registered=true;
 await page.reload();
 enabled=false;
 await relay.first().click();
 await expect(panel.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
 await expect(action).toHaveCount(0);
 await close();
 enabled=true;
 await relay.first().click();
 await expect(action).toBeVisible();
 await expect(manual).toBeVisible();
 await expect(action).toHaveAccessibleDescription(description);
 expect(reads).toEqual([]);
 await action.click();
 await expect(pixels).toHaveCount(2);
 expect(reads).toEqual([[actor,tenants[0].id,null],[actor,tenants[0].id,items[0].operationId]]);
 await expect(picker.locator('option')).toHaveCount(2);
 await expect(panel.locator('figcaption')).toHaveText(['引用預約回覆','原預約資料']);
 await page.evaluate(()=>{window.oldCrop=document.querySelector('canvas');});
 await picker.selectOption('1');
 await expect(panel.getByText('缺少原預約截圖，待確認')).toBeVisible();
 await expect(pixels).toHaveCount(0);
 expect(await page.evaluate(()=>window.oldCrop.width)).toBe(0);
 wrongTenant=true;
 await picker.selectOption('0');
 await expect(panel.getByText(/無法確認檢視權限/)).toBeVisible();
 await expect(pixels).toHaveCount(0);
 wrongTenant=false;
 let release;
 hold=new Promise(resolve=>{release=resolve;});
 await action.click();
 await expect.poll(()=>reads.length).toBe(6);
 await close();
 await relay.nth(1).click();
 await expect(action).toBeVisible();
 release();
 await expect(pixels).toHaveCount(0);
 await action.click();
 await expect(pixels).toHaveCount(2);
 expect(reads.at(-1)).toEqual([actor,tenants[1].id,items[0].operationId]);
 await page.evaluate(()=>{window.oldCrop=document.querySelector('canvas');});
 registered=false;
 await page.locator('#rootSyncNow').evaluate(b=>b.click());
 await expect(action).toHaveCount(0);
 await expect(manual).toHaveCount(0);
 await expect(pixels).toHaveCount(0);
 expect(await page.evaluate(()=>window.oldCrop.width)).toBe(0);
 await expect(force).toBeEnabled();
 await expect(force).toBeChecked();
 await close();
 registered=true;
 await page.reload();
 await relay.nth(1).click();
 await action.click();
 await expect(pixels).toHaveCount(2);
 await page.evaluate(()=>{window.oldCrop=document.querySelector('canvas');});
 rootAllowed=false;
 await page.locator('#rootSyncNow').evaluate(b=>b.click());
 await expect(relay).toHaveCount(0);
 await expect(pixels).toHaveCount(0);
 expect(await page.evaluate(()=>window.oldCrop.width)).toBe(0);
 expect(errors).toEqual([]);
});
