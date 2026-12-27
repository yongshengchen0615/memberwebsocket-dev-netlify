const {test,expect}=require('playwright/test');
const path=require('node:path');
const ui=path.resolve(__dirname,'../../platform/relay-evidence-review.js');

// Keep the real settings editor, styles and lazy viewer. Supply only local
// synthetic API responses, including deliberately inconsistent responses.
async function editor(page){
 const modules=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.clock.install({time:new Date('2026-12-26T13:00:20Z')});
 await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!=='https://fixture.test')return route.abort();
   if(url.pathname==='/platform/')return route.fulfill({contentType:'text/html',body:
    '<html lang="zh-Hant"><meta charset="utf-8"><link rel="stylesheet" href="platform.css"><dialog id="panel" class="root-mobilerun-settings"></dialog><script src="mobilerun-settings.js"></script></html>'});
   if(url.pathname==='/platform/relay-evidence-review.js')modules.push(url.pathname);
   if(!['/platform/platform.css','/platform/mobilerun-settings.js','/platform/relay-evidence-review.js'].includes(url.pathname))return route.abort();
   return route.fulfill({path:path.resolve(__dirname,'../..','.'+url.pathname)});
 });
 await page.goto('https://fixture.test/platform/');
 await page.evaluate(()=>{
   const image=n=>({width:480,height:120,rgb:btoa(String.fromCharCode(n).repeat(480*120*3))});
   const items=[null,'second',null,'first'].map((missing,i)=>({
     operationId:'op-'+i,roomNumber:1,missing,capturedAt:Date.UTC(2026,11,26,13,0)-1000*i,
     expiresAt:Date.now()+60000
   }));
   window.fixture={calls:[],items,list:{},detail:{},tenant:{id:'shop-A',name:'甲',status:'active',
     expired:false,features:{booking:true},version:1}};
   const f=window.fixture;
   const request=async(action,params)=>{
     f.calls.push({action,params});
     if(action==='platform.root.mobilerun.settings.read')return {mode:'dedicated',configured:true,names:['合成甲'],
       activation:{state:'active',enabled:true},testDispatchAvailable:true,epoch:'e1',revision:'r1',...f.route};
     if(action!=='platform.root.mobilerun.evidence')throw Error('Unexpected mutation');
     const scope={tenantId:params.tenantId,roomKey:'dedicated',authorizationVersion:'v1'};
     if(!params.operationId)return {...scope,items:f.items,...f.list};
     const row=items.find(item=>item.operationId===params.operationId);
     if(f.hold)await new Promise(resolve=>{f.release=resolve;});
     const n=row.operationId==='op-0'?80:120;
     return {...scope,...row,first:row.missing?null:image(n),second:row.missing?null:image(n+40),...f.detail};
   };
   f.open=(allowed=true)=>RootMobilerunSettings.open(document.querySelector('dialog'),request,f.tenant,allowed);
   f.open();
 });
 const panel=page.locator('dialog'),section=panel.getByRole('region',{name:'預約引用紀錄'});
 const action=section.getByRole('button',{name:'檢視預約引用紀錄'}),pixels=section.locator('canvas');
 await expect(panel.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 await expect(action).toBeVisible();
 return {panel,section,action,pixels,picker:section.getByRole('combobox',{name:'選擇引用紀錄'}),
   calls:()=>page.evaluate(()=>fixture.calls),modules,errors};
}

for(const width of [320,768,1280])test('AC952-UI-01 paired review is private, responsive and read only at '+width,async({page})=>{
 await page.setViewportSize({width,height:820});
 await page.emulateMedia({colorScheme:width===768?'light':'dark'});
 const {panel,section,action,pixels,picker,calls,modules,errors}=await editor(page);
 expect(modules).toEqual([]);
 expect((await calls()).map(c=>c.action)).toEqual(['platform.root.mobilerun.settings.read']);
 await action.focus();
 await page.keyboard.press('Enter');
 await expect(pixels).toHaveCount(2);
 await expect(pixels.first()).toBeInViewport();
 expect(modules).toEqual(['/platform/relay-evidence-review.js']);
 expect((await calls()).slice(1)).toEqual([{}, {operationId:'op-0'}].map(extra=>({
   action:'platform.root.mobilerun.evidence',params:{tenantId:'shop-A',...extra}
 })));
 await expect(section.locator('figcaption')).toHaveText(['引用預約回覆','原預約資料']);
 await expect(section.getByRole('img')).toHaveCount(2);
 await expect(section.locator('time')).toHaveText(/21:00/);
 await expect(section.locator('input,textarea,img,a,form')).toHaveCount(0);
 const values=()=>pixels.evaluateAll(nodes=>nodes.map(c=>c.getContext('2d').getImageData(0,0,1,1).data[0]));
 expect(await values()).toEqual([80,120]);
 const cards=section.locator('figure');
 const [a,b]=await Promise.all([cards.nth(0).boundingBox(),cards.nth(1).boundingBox()]);
 if(width<600)expect(b.y).toBeGreaterThanOrEqual(a.y+a.height);
 else {expect(b.x).toBeGreaterThanOrEqual(a.x+a.width);expect(b.y).toBe(a.y);}
 const fits=()=>panel.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth);
 expect(await fits()).toBe(true);
 await section.getByRole('button',{name:'放大引用預約回覆'}).click();
 expect(await pixels.first().evaluate(c=>c.clientWidth)).toBe(480);
 expect(await fits()).toBe(true);
 await pixels.first().evaluate(c=>{window.oldCrop=c;});
 await picker.selectOption('1');
 await expect(section.getByText('缺少原預約截圖，待確認')).toBeVisible();
 await expect(pixels).toHaveCount(0);
 expect(await page.evaluate(()=>oldCrop.width)).toBe(0);
 await picker.selectOption('3');
 await expect(section.getByText('缺少引用回覆截圖，待確認')).toBeVisible();
 await picker.selectOption('2');
 await expect(pixels).toHaveCount(2);
 expect(await values()).toEqual([120,160]);
 expect((await calls()).slice(1).map(c=>c.params.operationId)).toEqual([undefined,'op-0','op-1','op-3','op-2']);
 expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
 await pixels.first().evaluate(c=>{window.oldCrop=c;});
 await page.clock.fastForward(61000);
 await expect(pixels).toHaveCount(0);
 await expect(picker).toHaveCount(0);
 expect(await page.evaluate(()=>oldCrop.width)).toBe(0);
 expect(errors).toEqual([]);
});

test('AC952-UI-02 fail closed for another room, tenant, authorization or mismatched operation',async({page})=>{
 const {section,action,pixels,calls,errors}=await editor(page);
 const denied=section.getByText(/無法確認檢視權限/);
 for(const roomNumber of [undefined,2,'1']){
   await page.evaluate(n=>{fixture.list={items:[{...fixture.items[0],roomNumber:n}]};},roomNumber);
   const before=(await calls()).length;
   await action.click();
   await expect(denied).toBeVisible();
   expect((await calls()).length).toBe(before+1);
   await expect(pixels).toHaveCount(0);
 }
 await page.evaluate(()=>{fixture.list={};});
 for(const change of [{tenantId:'shop-B'},{roomNumber:2},{roomNumber:null},{roomKey:'other'},
   {operationId:'op-2'},{authorizationVersion:'v2'},{capturedAt:12},{expiresAt:12},{missing:'second'}]){
   await page.evaluate(patch=>{fixture.detail=patch;},change);
   const before=(await calls()).length;
   await action.click();
   await expect(denied).toBeVisible();
   expect((await calls()).length).toBe(before+2);
   await expect(pixels).toHaveCount(0);
 }
 await page.evaluate(()=>{fixture.detail={};fixture.list={items:[]};});
 await action.click();
 await expect(section.getByText('目前沒有可檢視的紀錄。')).toBeVisible();
 expect(errors).toEqual([]);
});

test('AC952-UI-06 reject overlong and oversized crops even if one image is valid',async({page})=>{
 const {action,section,pixels}=await editor(page);
 for(const [width,height] of [[2049,1],[400,401]]){
   await page.evaluate(([width,height])=>{
     fixture.detail={second:{width,height,rgb:'A'.repeat(width*height*4)}};
   },[width,height]);
   await action.click();
   await expect(section.getByText(/無法確認檢視權限/)).toBeVisible();
   await expect(pixels).toHaveCount(0);
 }
});

test('AC952-UI-03 erase on page hide, permission loss, close and a pending shop change',async({page})=>{
 const {panel,action,pixels,errors}=await editor(page);
 for(const reason of ['pagehide','visibilitychange','version','role','close']){
   await action.click();
   await expect(pixels).toHaveCount(2);
   await pixels.first().evaluate(c=>{window.oldCrop=c;});
   await page.evaluate(reason=>{
     if(reason==='pagehide')window.dispatchEvent(new Event('pagehide'));
     if(reason==='visibilitychange')document.dispatchEvent(new Event('visibilitychange'));
     if(reason==='version')RootMobilerunSettings.sync([{...fixture.tenant,version:2}],true,true);
     if(reason==='role')RootMobilerunSettings.sync([fixture.tenant],true,false);
   },reason);
   if(reason==='close')await page.keyboard.press('Escape');
   await expect(pixels).toHaveCount(0);
   expect(await page.evaluate(()=>oldCrop.width)).toBe(0);
   if(['version','role','close'].includes(reason)){
     await expect(action).toHaveCount(0);
     await page.evaluate(()=>fixture.open());
   }
 }
 await page.evaluate(()=>{fixture.hold=true;});
 await action.click();
 await page.waitForFunction(()=>!!fixture.release);
 await page.evaluate(()=>{
   fixture.tenant={...fixture.tenant,id:'shop-B',name:'乙'};fixture.open();fixture.release();
 });
 await expect(panel.locator('h2')).toContainText('乙');
 await expect(action).toBeVisible();
 await expect(pixels).toHaveCount(0);
 await page.evaluate(()=>fixture.open(false));
 await expect(panel.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 await expect(action).toHaveCount(0);
 expect(errors).toEqual([]);
});
test('AC952-UI-04 stale selections cannot restore an old pair or outlive the list',async({page})=>{
 const {action,pixels,picker,section,errors}=await editor(page);
 await action.click();
 await expect(pixels).toHaveCount(2);
 await page.evaluate(()=>{fixture.hold=true;});
 await picker.selectOption('2');
 await expect(pixels).toHaveCount(0);
 await page.evaluate(()=>{fixture.hold=false;});
 await picker.selectOption('0');
 await expect(pixels).toHaveCount(2);
 await page.evaluate(()=>fixture.release());
 expect(await pixels.first().evaluate(c=>c.getContext('2d').getImageData(0,0,1,1).data[0])).toBe(80);
 await page.evaluate(()=>{fixture.hold=true;});
 await picker.selectOption('2');
 await expect(pixels).toHaveCount(0);
 await page.clock.fastForward(61000);
 await page.evaluate(()=>fixture.release());
 await expect(picker).toHaveCount(0);
 await expect(pixels).toHaveCount(0);
 await expect(section.getByText(/無法確認檢視權限/)).toBeVisible();
 expect(errors).toEqual([]);
});

// Run the original root document and handler. Replace LIVE data sources only:
// requests are intercepted before leaving Chromium, including LIFF and assets.
test('AC952-UI-05 root editor loads one private operation on demand only after the server grants review',async({page})=>{
 const {PlatformError}=await import('../../supabase/functions/_shared/platform-policy.mjs');
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const {createPrivateRelayEvidenceReader}=await import('../../supabase/functions/_shared/relay-evidence-reader.mjs');
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 const origin='https://fixture.test',root=path.resolve(__dirname,'../..');
 const tenants=['甲','乙'].map((name,i)=>({id:'10000000-0000-4000-8000-00000000000'+(i+1),
  name,slug:'fixture-'+i,features:{booking:true},line_config:{},status:'active',version:1}));
 const actor='U'+'a'.repeat(32),reads=[],errors=[],loaded=[];
 const now=Date.now();
 const items=[crypto.randomUUID(),crypto.randomUUID()].map((operationId,i)=>({operationId,roomNumber:1,
  capturedAt:now-i*1000,expiresAt:now+110000,missing:i?'second':null}));
 const image=n=>({width:8,height:4,rgb:Buffer.alloc(8*4*3,n).toString('base64')});
 let singleRoom=false,rootAllowed=true,registered=false,enabled=true,hold,detailStarted,expired=false,wrongTenant=false;
 const read=async({actor:who,tenantId,operationId})=>{
  reads.push([who,tenantId,operationId]);
  const scope={tenantId,roomKey:'private-room',authorizationVersion:'v1'};
  if(!operationId)return {...scope,items};
  if(hold){detailStarted();await hold;}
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
    names:singleRoom?['合成一']:['合成一','合成二'],epoch:'e1',revision:'r1',testDispatchAvailable:enabled,
    activation:{state:enabled?'active':'inactive',enabled}}};
   if(name==='platform_mobilerun_delivery_controls')return {data:{quota:{unlimited:true,reserved:0},
    forceAllRooms:{enabled:true,eligibleRooms:singleRoom?1:2,revision:'20000000-0000-4000-8000-000000000001'}}};
   if(name==='platform_mobilerun_quota_settings')return {data:{unlimited:true,reserved:0}};
   throw Error(name);
  }};
 const handler=()=>createPlatformHandler({
  db,publicSupabaseUrl:projectUrl,allowedOrigins:new Set([origin]),
  verifyIdentity:async()=>{
   if(expired)throw new PlatformError(401,'AUTH_INVALID','登入已失效');
   return {lineUserId:actor,issuedAtMs:now-1000,displayName:'合成總管'};
  },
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
    if(body.action==='platform.root.mobilerun.evidence'&&response.headers.get('Cache-Control')!=='no-store')errors.push('cacheable');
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
 const description='僅供短期人工核對。截圖無法證明 LINE 訊息已送達或確認回覆者身分。檢視不會變更預約或發送通知。';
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
 await expect(panel.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 await expect(force).toBeChecked();
 await expect(action).toHaveCount(0);
 await close();
 singleRoom=true;
 await relay.first().click();
 await expect(action).toBeVisible();
 await expect(manual).toBeVisible();
 await expect(action).toHaveAccessibleDescription(description);
 expect(reads).toEqual([]);
 expect(loaded).toEqual([]);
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
 const started=new Promise(resolve=>{detailStarted=resolve;});
 hold=new Promise(resolve=>{release=resolve;});
 await action.click();
 await started;
 expect(reads).toHaveLength(6);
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
 const count=reads.length;
 await page.reload();
 await expect(page.locator('#platformWorkspace')).toBeVisible();
 await expect(relay).toHaveCount(0);
 expect(reads).toHaveLength(count);
 rootAllowed=true;
 await page.reload();
 await relay.first().click();
 await action.click();
 await expect(pixels).toHaveCount(2);
 await page.evaluate(()=>{window.oldCrop=document.querySelector('canvas');});
 expired=true;
 await page.locator('#rootSyncNow').evaluate(b=>b.click());
 await expect(page.locator('#platformWorkspace')).toBeHidden();
 await expect(panel).toBeHidden();
 expect(await page.evaluate(()=>window.oldCrop.width)).toBe(0);
 expect(errors).toEqual([]);
});
