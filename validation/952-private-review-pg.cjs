// Local Chromium, isolated PG17, the actual root editor and platform handler.
// No requests leave the process. The caller supplies a synthetic authenticated
// identity and scope; neither is accepted from a browser payload.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const {fixture}=require('./952-synthetic-batch.cjs');
const source=file=>fs.readFileSync(path.resolve(__dirname,'../MemberWebsocket-dev/platform',file),'utf8');
const tenantId='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
const root='U'+'a'.repeat(32),staff='U'+'b'.repeat(32);
const action='platform.root.mobilerun.evidence';
const testUrl='https://bmwhojszsnxliekkhrka.supabase.co';

test('AC952-R02 private redacted pairs in the existing merchant dialog',async t=>{
 const {db}=await disposable();t.after(()=>db.close());
 const {privateReviewStore}=await import('./952-private-store.mjs');
 const {saveSyntheticPair,syntheticFrames}=await import('./952-redacted-sample.mjs');
 const {captureProgress}=await import('./952-dual-shot-prototype.mjs');
 const {createPlatformHandler}=await import('../MemberWebsocket-dev/supabase/functions/_shared/platform-handler.mjs');
 const scope={tenantId,roomKey:'private-room',authorizationVersion:'v1',enabled:true,active:true};
 let time=Date.now(),rootAllowed=true;
 const store=await privateReviewStore({db,now:()=>time,retentionMs:300_000,
  access:async({actor})=>({...scope,role:actor===undefined?'collector':actor===root&&rootAllowed?'root':'denied'})});
 const plans=Object.fromEntries(Array.from({length:10},(_,i)=>[i+1,scope]));
 const {entries}=fixture(10,plans);
 entries.forEach(({pair},index)=>{
  pair.operation.authorizationVersion=scope.authorizationVersion;
  pair.first.capturedAt=time-60_000+index*1000;
  pair.nativeJump.performedAt=pair.first.capturedAt+1;
  pair.second.capturedAt=pair.first.capturedAt+2;
 });
 await t.test('ten operations retain only masked crops, distinct receipts and safe missing-image state',async()=>{
  for(const role of ['anon','authenticated','service_role']){
   const acl=await db.query("select has_schema_privilege($1,'isolated_952','usage') allowed",[role]);
   assert.equal(acl.rows[0].allowed,false);
  }
  for(let i=0;i<9;i++){
   const entry=entries[i];
   const first=await saveSyntheticPair(store,entry,i+1);
   assert.deepEqual(await saveSyntheticPair(store,structuredClone(entry),i+1),first);
   assert.equal(captureProgress(entry.pair).state,'stored');
  }
  const edited=syntheticFrames(structuredClone(entries[0]),9);
  assert.equal(await store.save(edited.pair),null,'operation cannot be replaced by another crop');
  const missing=entries[9].pair,op=missing.operation;
  delete missing.second;delete missing.nativeJump;delete missing.first.receipt;
  missing.failures=[1,2,3].map(n=>({id:'fail-'+n,number:n,slot:'second',stage:'capture',
   operationId:op.id,tenantId,roomKey:op.roomKey,deviceId:op.deviceId,leaseId:op.leaseId,
   authorizationVersion:op.authorizationVersion,at:missing.first.capturedAt+n,verified:true,outcome:'failed'}));
  const saved=await store.save(missing);
  assert.equal(captureProgress({...missing,...saved}).state,'incomplete');
  const rows=(await db.query('select first_image,second_image from isolated_952.review order by captured')).rows;
  assert.equal(rows.length,10);
  for(const [index,row] of rows.entries()){
   if(index===9){assert.deepEqual(row,{first_image:null,second_image:null});continue;}
   for(const image of [row.first_image,row.second_image]){
    const bytes=Buffer.from(image.rgb,'base64');
    assert.equal(bytes.length,12);assert.equal(bytes.includes(249),false);
    assert.deepEqual([...bytes.subarray(9)],[0,0,0]);
   }
  }
 });
 let reads=0;
 function makeHandler(url=testUrl,withReader=true){
  return createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),
   verifyIdentity:async token=>({lineUserId:token==='root'?root:staff,issuedAtMs:Date.now()-1000}),
   readPrivateRelayEvidence:withReader?async args=>{reads++;return store.read(args);}:null,
   db:{rpc:async(name,args)=>{
    if(name==='consume_api_rate_limit')return {data:true};
    if(name==='platform_is_super_admin')return {data:rootAllowed&&args.p_actor===root};
    if(name==='platform_mobilerun_route_settings')return {data:{mode:'dedicated',names:['合成櫃檯'],configured:true,revision:'r',epoch:'e'}};
    if(name==='platform_mobilerun_quota_settings')return {data:{unlimited:true,reserved:0}};
    throw Error('Unexpected side effect');
   }}});
 }
 const handler=makeHandler();
 async function call(body,idToken='root',request=handler){
  const r=await request(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,tenantId,...body,idToken})}));
  assert.equal(r.headers.get('cache-control'),'no-store');
  return {status:r.status,...await r.json()};
 }
 await t.test('denies staff, old deployments, other shops, changed room, retired grant and ordinary browser input',async()=>{
  assert.equal((await call({role:'root'},'staff')).status,403);
  assert.equal((await call({},'root',makeHandler('https://other.fixture.test'))).status,404);
  assert.equal((await call({},'root',makeHandler(testUrl,false))).status,404);
  assert.equal((await call({operationId:123})).status,400);
  assert.equal(reads,0);
  assert.equal((await call({tenantId:other,operationId:'op-1'})).status,404);
  scope.roomKey='other-room';
  assert.equal((await call({operationId:'op-1',roomKey:'private-room'})).status,404);
  scope.roomKey='private-room';scope.authorizationVersion='v2';
  assert.equal((await call({operationId:'op-1',authorizationVersion:'v1'})).status,404);
  scope.authorizationVersion='v1';
  const result=await call({});
  assert.equal(result.status,200);assert.equal(result.data.items.length,10);
  assert.doesNotMatch(JSON.stringify(result),/rgb|receipts|deviceId|nativeOriginalKey|https?:/);
 });
 const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
 await t.test('current editor reads one pair on demand, protects late responses and erases pixels when the scope changes',async()=>{
  const page=await browser.newPage({viewport:{width:320,height:780},serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const requests=[];
  await page.route('**/*',route=>{requests.push(route.request().resourceType());return route.abort();});
  await page.setContent(source('index.html').match(/<dialog id="rootMerchantRelayDialog"[^>]*><\/dialog>/)[0]);
  await page.addStyleTag({content:source('platform.css')});
  await page.addScriptTag({content:source('mobilerun-settings.js')});
  await page.addScriptTag({type:'module',content:source('relay-evidence-review.mjs')+'\nwindow.review=withPrivateEvidence(window.RootMobilerunSettings);'});
  await page.waitForFunction(()=>!!window.review);
  await page.exposeFunction('serverRead',call);
  await page.evaluate(tenantId=>{
   const request=async(action,payload)=>{
    const r=await window.serverRead({action,...payload});
    if(!r.ok)throw Error('讀取未完成');
    if(window.defer&&payload.operationId)await new Promise(resolve=>{window.completeRead=resolve;});
    return r.data;
   };
   window.openEditor=id=>window.review.open(document.querySelector('dialog'),request,{id,name:'合成商家'});
   window.openEditor(tenantId);
  },tenantId);
  const button=page.getByRole('button',{name:'檢視預約引用紀錄'}),picker=page.getByRole('combobox',{name:'選擇引用紀錄'});
  await page.getByRole('button',{name:'新增聊天室'}).waitFor();
  const previous=reads;
  await button.click();await page.getByText('缺少原預約截圖，待確認',{exact:true}).waitFor();
  assert.equal(await page.locator('canvas').count(),0);
  assert.equal(await picker.locator('option').count(),10);assert.equal(reads-previous,2);
  await picker.selectOption('1');
  const frames=page.locator('canvas');await frames.nth(1).waitFor();
  assert.deepEqual(await page.locator('figcaption').allTextContents(),['引用預約回覆','原預約資料']);
  assert.deepEqual(await frames.evaluateAll(c=>c.map(el=>el.getContext('2d').getImageData(0,0,1,1).data[0])),[91,92]);
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:780});
   const [a,b]=await page.locator('figure').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().top));
   assert.equal(a===b,width>=768,'layout at '+width);
   assert.equal(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  }
  await page.evaluate(()=>{window.old=document.querySelector('canvas');window.defer=true;});
  await picker.selectOption('2');await page.waitForFunction(()=>!!window.completeRead);
  await page.evaluate(tenantId=>{window.review.sync([{id:tenantId,name:'合成商家'}],true);window.completeRead();window.defer=false;},tenantId);
  assert.equal(await page.evaluate(()=>window.old.width),0);
  await page.waitForFunction(()=>!document.querySelector('canvas')&&!document.querySelector('select'));
  await button.click();await picker.selectOption('1');await frames.nth(1).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  assert.equal(await frames.count(),0);
  await button.click();await picker.selectOption('1');await frames.nth(1).waitFor();
  await page.evaluate(other=>window.openEditor(other),other);
  assert.equal(await frames.count(),0);
  rootAllowed=false;
  await button.click();await page.getByText(/無法確認檢視權限/).waitFor();
  await page.evaluate(()=>window.review.sync([],false));
  assert.equal(await page.locator('dialog').innerHTML(),'');
  assert.deepEqual(requests,[]);
  rootAllowed=true;
  await page.close();
 });
 await t.test('expiry purges both pixels and incomplete rows without publishing a URL',async()=>{
  time+=300_000;
  assert.equal(await store.purge(),10);
  assert.equal((await call({operationId:'op-1'})).status,404);
  assert.equal((await call({})).data.items.length,0);
 });
});
