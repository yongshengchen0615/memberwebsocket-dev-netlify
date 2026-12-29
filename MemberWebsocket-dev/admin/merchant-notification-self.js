(()=>{
'use strict';
const by=id=>document.getElementById(id),status=by('bindingStatus'),countdown=by('bindingCountdown'),link=by('bindingLink'),start=by('startBinding'),finish=by('finishBinding'),revoke=by('revokeBinding');
const params=new URLSearchParams(location.search),nested=params.get('liff.state');
if(nested){const i=nested.indexOf('?'),values=new URLSearchParams(i>=0?nested.slice(i+1):nested.replace(/^\/?/,''));for(const [k,v]of values)if(!params.has(k))params.set(k,v);}
const business=params.get('business')||'',liffId=params.get('liffId')||params.get('liffClientId')||'';
let cfg,token,busy=false,watchTimer=null,tickTimer=null,errors=0;
const challengeKey='merchant-admin-recipient-challenge:self:'+business,deadlineKey=challengeKey+':expiresAt';
const getCode=()=>{try{return sessionStorage.getItem(challengeKey)||'';}catch{return'';}};
const setCode=(v,seconds=300)=>{try{
 if(v){sessionStorage.setItem(challengeKey,v);sessionStorage.setItem(deadlineKey,String(Date.now()+seconds*1000));}
 else{sessionStorage.removeItem(challengeKey);sessionStorage.removeItem(deadlineKey);}
}catch{}};
const expiry=()=>{try{return Number(sessionStorage.getItem(deadlineKey))||0;}catch{return 0;}};
function scheduleCheck(delay=8000){
 if(!getCode()||watchTimer||errors>=3)return;
 // timer-policy: heartbeat; reason=periodically check verified LINE proof without requiring extra clicks; cleanup=pagehide and stop on completion or expiry; test=merchant-notification-self-simple.spec.cjs
 watchTimer=setTimeout(()=>{
  watchTimer=null;
  if(!document.hidden)void confirm(true);
 },delay);
}
const update=(text)=>{status.textContent=text;finish.hidden=!getCode();};
function tick(){
 if(!getCode()){countdown.hidden=true;return;}
 const end=expiry(),left=end?Math.max(0,Math.ceil((end-Date.now())/1000)):null;
 countdown.hidden=false;
 countdown.textContent=left===null?'驗證連結有效 5 分鐘':left===0?'驗證可能已過期，請重新開始'
  :'驗證剩餘時間 '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
}
const locked=v=>{busy=v;for(const b of[start,finish,revoke])b.disabled=v;};
async function request(action,extra={}){
 if(!token||!cfg)throw Error('請先完成 LINE 身分驗證。');
 const url=cfg.supabaseFunctionUrl;
 if(typeof url!=='string'||!/^https:\/\/[^/]+\.supabase\.co\/functions\/v1\/api$/.test(url))throw Error('系統環境不正確。');
 const result=await fetch(url.replace(/\/api$/,'/platform-api'),{method:'POST',cache:'no-store',
  headers:{'Content-Type':'application/json',apikey:cfg.supabasePublishableKey},
  signal:AbortSignal.timeout(15000),body:JSON.stringify({action,idToken:token,business,...extra})});
 const body=await result.json().catch(()=>null);
 if(!result.ok||!body?.ok)throw Error(body?.error?.message||'通知管理操作失敗。');
 return body.data;
}
async function init(){
 if(!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business)||business.length>40||!/^\d{5,30}-[A-Za-z0-9_-]+$/.test(liffId))throw Error('商家驗證入口無效。');
 if(!window.liff)throw Error('LINE 登入元件無法載入。');
 await liff.init({liffId});
 if(!liff.isLoggedIn()){liff.login({redirectUri:location.href});return false;}
 token=liff.getIDToken();if(!token)throw Error('無法確認管理員 LINE 登入身分，請重新開啟管理端入口；若仍無法登入，請聯絡總管理員確認 LINE 登入設定。');
 const config=await fetch('/config.json',{cache:'no-store'});
 if(!config.ok)throw Error('無法取得系統環境設定。');
 cfg=await config.json();return true;
}
async function refresh(){
 if(busy)return;locked(true);
 try{
  const v=await request('platform.notification-recipient.status');
  if(v.bound && !getCode()){link.hidden=true;update('通知收件者已驗證並生效。');tick();}
  else if(v.bound && getCode()){update('舊通知 LINE 仍有效。新通知帳號驗證完成後會自動取代，請繼續完成驗證。');scheduleCheck(1000);}
  else if(getCode()){update('等待通知 LINE 頁面完成驗證，返回這裡會自動綁定。');scheduleCheck(1000);}
  else update('尚未綁定。點「開始綁定通知 LINE」即可驗證。');
 }
 catch(e){update('無法確認通知授權：'+e.message);}
 finally{locked(false);}
}
async function begin(tab=null){
 if(busy){try{tab?.close();}catch{}return;}
 locked(true);
 try{
  const v=await request('platform.notification-recipient.begin');
  setCode(v.challenge,v.expiresInSeconds||300);errors=0;tick();
  link.href=v.loginUrl;link.hidden=false;
  link.textContent=tab?'重新開啟 LINE 驗證':'開啟 LINE 驗證';
  update('請在 LINE 驗證頁完成通知收件者驗證；返回管理端即可自動綁定。');
  if(tab){try{tab.location.replace(v.loginUrl);}catch{update('自動開啟失敗，請點「開啟 LINE 驗證」。');}}
 }catch(e){try{tab?.close();}catch{}update(e.message);}
 finally{locked(false);if(getCode())scheduleCheck();}
}
async function confirm(automatic=false){
 if(busy||(!getCode()))return;
 if(automatic&&errors>=3)return;
 if(watchTimer){clearTimeout(watchTimer);watchTimer=null;}
 const challenge=getCode();locked(true);
 try{
  const progress=await request('platform.notification-recipient.progress',{challenge});
  errors=0;
  if(progress?.state==='pending'){
   update('正在等待 LINE 身分驗證。請在通知 LINE 頁面登入並完成官方帳號驗證，回來後會自動綁定。');
   return;
  }
  if(progress?.state==='expired'||progress?.state==='stale'){
   setCode('');link.hidden=true;tick();
   update(progress.state==='expired'?'驗證已過期或已使用，請重新開始。':'通知設定已變更，請重新開始驗證。');
   return;
  }
  if(progress?.state!=='verified')throw Error('無法確認 LINE 驗證狀態，請重試。');
  const v=await request('platform.notification-recipient.finish',{challenge});
  if(v.bound){setCode('');link.hidden=true;update('通知 LINE 已自動綁定成功，可以開始接收通知。');tick();}
 }catch(e){
  errors++;update('查詢驗證進度失敗：'+e.message+(errors>=3?' 請按「重新檢查進度」。':''));
 }finally{locked(false);if(getCode())scheduleCheck();}
}
async function unbind(){
 if(busy||!window.confirm('確定解除你在此商家的通知綁定？'))return;
 locked(true);
 try{await request('platform.notification-recipient.revoke');setCode('');link.hidden=true;update('已解除通知收件者。');tick();}
 catch(e){update(e.message);}
 finally{locked(false);}
}
start.addEventListener('click',()=>{
 if(busy)return;
 let tab=null;
 try{tab=window.open('about:blank','_blank');if(tab)tab.opener=null;}catch{}
 void begin(tab);
});
finish.addEventListener('click',()=>void confirm());
revoke.addEventListener('click',()=>void unbind());
window.addEventListener('focus',()=>{if(!document.hidden)void confirm(true);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void confirm(true);});
// timer-policy: animation; reason=local countdown for the five-minute LINE verification proof; cleanup=pagehide clears interval and BFCache pageshow re-arms; test=merchant-notification-self-simple.spec.cjs
tickTimer=setInterval(tick,1000);
window.addEventListener('pagehide',()=>{
 if(watchTimer){clearTimeout(watchTimer);watchTimer=null;}
 if(tickTimer){clearInterval(tickTimer);tickTimer=null;}
});
window.addEventListener('pageshow',()=>{
 if(!tickTimer){
  // timer-policy: animation; reason=resume local expiration countdown when page returns from BFCache; cleanup=pagehide clears active interval; test=merchant-notification-self-simple.spec.cjs
  tickTimer=setInterval(tick,1000);
  if(getCode())scheduleCheck(1000);
 }
});
(async()=>{try{if(await init())await refresh();}catch(e){update(e.message);}})();
})();