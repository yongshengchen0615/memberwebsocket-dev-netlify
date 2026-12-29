const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('../integration/fixtures/line-webhook-http.cjs');
let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  if(req.url==='/settings.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js')));}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px}input{max-width:100%;box-sizing:border-box}label{display:grid}form{display:grid;gap:8px}code{overflow-wrap:anywhere}button{margin:4px}</style><section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(r=>server.close(r)));
for(const width of [390,1280])test('AC-603 LINE settings omit Webhook diagnostic UI at '+width+'px while preserving login and notifications',async({page},info)=>{
 const h=await setup();h.allowedOrigins.add(base);const errors=[],actions=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:900});
  await page.route('https://fixture.supabase.co/**',async route=>{
   const body=route.request().postData();actions.push(JSON.parse(body).action);
   const response=await h.handler(new Request('http://fixture.supabase.co/platform-api',{method:'POST',headers:{Origin:base},body}));
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto(base);await page.evaluate(tenant=>{
   window.MemberAdminSession={get:()=>({idToken:'manager',config:{business:tenant.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'}})};
   window.grants={membership:true,points:true,events:true,calendar:true,booking:true};
  },h.tenant);
  await page.addScriptTag({url:base+'/settings.js'});await page.evaluate(()=>window.BusinessLineSettings.apply({features:window.grants}));
  await page.locator('#businessLineFeatureTab-booking').click();
  await expect(page.locator('[data-line-webhook]')).toHaveCount(0);
  for(const label of ['Webhook 連線診斷','讀取 Webhook 狀態','檢查 LINE 連線','複製 Webhook URL']){
   await expect(page.getByText(label,{exact:true})).toHaveCount(0);
  }
  await expect(page.locator('#businessLine-booking [name=bookingLiffId]')).toBeVisible();
  await expect(page.locator('#notification-booking-member')).toHaveCount(1);
  await expect(page.locator('#businessLineSharedForm')).toHaveCount(0);
  await expect(page.locator('#notification-booking-admin')).toHaveCount(0);
  await page.locator('#businessLine-booking [name=bookingLiffId]').fill('2010787602-unsaved');
  await expect(page.locator('[data-business-line-feature=booking] > [role=status]')).toContainText('尚未儲存');
  await page.locator('#businessLineFeatureTab-points').click();
  await expect(page.locator('#businessLine-points')).toBeVisible();
  await expect(page.locator('[data-line-webhook]')).toHaveCount(0);
  expect(actions.filter(action=>action.startsWith('platform.webhook.'))).toEqual([]);
  expect(h.provider).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
  await info.attach('line-settings-no-webhook-diagnostics-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});
