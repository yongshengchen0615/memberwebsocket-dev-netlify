const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const script=path.resolve(__dirname,'../../admin/merchant-notification-self.js');
let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  if(req.url==='/self.js'){
   res.setHeader('Content-Type','text/javascript; charset=utf-8');
   return res.end(fs.readFileSync(script));
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-Hant"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>通知 LINE 驗證</h1><p id="bindingStatus"></p><p id="bindingCountdown" hidden></p><button id="startBinding">開始綁定通知 LINE</button><a id="bindingLink" hidden>開啟 LINE 驗證</a><button id="finishBinding" hidden>重新檢查進度</button><button id="revokeBinding">解除綁定</button></body></html>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
test('AC-RECIPIENT-SIMPLE-STANDALONE: verified delegated admin returns and auto-completes exactly once',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/?business=demo-merchant&liffId=2010791619-test');
 await page.evaluate(()=>{
  window.liff={init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'synthetic-id-token'};
  window.__proof='pending';window.__done=0;window.__opened='';
  window.open=()=>({opener:null,location:{replace(url){window.__opened=url;}},close(){}});
  window.fetch=async(url,opt)=>{
   if(url==='/config.json')return Response.json({
    supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'
   });
   const body=JSON.parse(opt.body||'{}');
   switch(body.action){
    case 'platform.notification-recipient.status':return Response.json({ok:true,data:{bound:window.__done>0}});
    case 'platform.notification-recipient.begin':return Response.json({ok:true,data:{
     challenge:'12345678-1234-4234-8234-123456789abc',expiresInSeconds:300,
     loginUrl:'https://liff.line.me/2099999999-test/?challenge=12345678-1234-4234-8234-123456789abc'
    }});
    case 'platform.notification-recipient.progress':return Response.json({ok:true,data:{state:window.__proof}});
    case 'platform.notification-recipient.finish':window.__done++;return Response.json({ok:true,data:{bound:true}});
    default:throw Error('unexpected '+body.action);
   }
  };
 });
 await page.addScriptTag({url:base+'/self.js'});
 await expect(page.locator('#bindingStatus')).toContainText('尚未綁定');
 await page.getByRole('button',{name:'開始綁定通知 LINE'}).click();
 await expect(page.locator('#bindingCountdown')).toContainText('驗證剩餘時間');
 expect(await page.evaluate(()=>window.__opened)).toContain('https://liff.line.me/');
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.locator('#bindingStatus')).toContainText('正在等待 LINE');
 expect(await page.evaluate(()=>window.__done)).toBe(0);
 await page.evaluate(()=>{window.__proof='verified';window.dispatchEvent(new Event('focus'));});
 await expect(page.locator('#bindingStatus')).toContainText('自動綁定成功');
 expect(await page.evaluate(()=>window.__done)).toBe(1);
 await expect(page.locator('#bindingCountdown')).toBeHidden();
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 expect(await page.evaluate(()=>window.__done)).toBe(1);
 expect(errors).toEqual([]);
});


test('AC-RECIPIENT-SIMPLE-011: standalone admin reload retains unfinished recipient replacement proof',async({page})=>{
 await page.addInitScript(()=>{
  window.liff={init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>'synthetic-id-token'};
  window.__opened='';
  window.open=()=>({opener:null,location:{replace(url){window.__opened=url;}},close(){}});
  window.__done=Number(sessionStorage.getItem('replacement-completed')||'0');
  window.__proof=sessionStorage.getItem('replacement-proof')||'pending';
  window.fetch=async(url,opt)=>{
   if(url==='/config.json')return Response.json({
    supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'
   });
   const body=JSON.parse(opt.body||'{}');
   switch(body.action){
    case 'platform.notification-recipient.status':return Response.json({ok:true,data:{bound:true}});
    case 'platform.notification-recipient.begin':return Response.json({ok:true,data:{
     challenge:'12345678-1234-4234-8234-123456789abc',expiresInSeconds:300,
     loginUrl:'https://liff.line.me/2099999999-test/?challenge=12345678-1234-4234-8234-123456789abc'
    }});
    case 'platform.notification-recipient.progress':return Response.json({ok:true,data:{state:window.__proof}});
    case 'platform.notification-recipient.finish':{
     window.__done++;sessionStorage.setItem('replacement-completed',String(window.__done));
     return Response.json({ok:true,data:{bound:true}});
    }
    default:throw Error('Unexpected '+body.action);
   }
  };
 });
 await page.goto(base+'/?business=demo-merchant&liffId=2010791619-test');
 await page.addScriptTag({url:base+'/self.js'});
 await expect(page.locator('#bindingStatus')).toContainText('已驗證並生效');
 await page.getByRole('button',{name:'開始綁定通知 LINE'}).click();
 await expect(page.locator('#bindingCountdown')).toBeVisible();
 await page.reload();
 await page.addScriptTag({url:base+'/self.js'});
 await expect(page.locator('#bindingStatus')).toContainText('舊通知 LINE 仍有效');
 expect(await page.evaluate(()=>sessionStorage.getItem('merchant-admin-recipient-challenge:self:demo-merchant'))).toMatch(/^[a-f0-9-]{36}$/);
 await page.evaluate(()=>{
  window.__proof='verified';
  sessionStorage.setItem('replacement-proof','verified');
  window.dispatchEvent(new Event('focus'));
 });
 await expect(page.locator('#bindingStatus')).toContainText('自動綁定成功');
 expect(await page.evaluate(()=>window.__done)).toBe(1);
});
