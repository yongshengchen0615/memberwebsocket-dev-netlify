(()=>{
'use strict';
const by=id=>document.getElementById(id),status=by('bindingStatus'),link=by('bindingLink'),start=by('startBinding'),finish=by('finishBinding'),revoke=by('revokeBinding');
const params=new URLSearchParams(location.search),nested=params.get('liff.state');
if(nested){const i=nested.indexOf('?'),values=new URLSearchParams(i>=0?nested.slice(i+1):nested.replace(/^\/?/,''));for(const [k,v]of values)if(!params.has(k))params.set(k,v);}
const business=params.get('business')||'',liffId=params.get('liffId')||params.get('liffClientId')||'';
let cfg,token,busy=false;
const challengeKey='merchant-admin-recipient-challenge:self:'+business;
const getCode=()=>{try{return sessionStorage.getItem(challengeKey)||'';}catch{return'';}};
const setCode=v=>{try{if(v)sessionStorage.setItem(challengeKey,v);else sessionStorage.removeItem(challengeKey);}catch{}};
const update=(text)=>{status.textContent=text;finish.hidden=!getCode();};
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
 token=liff.getIDToken();if(!token)throw Error('管理端 LIFF 必須啟用 openid scope。');
 const config=await fetch('/config.json',{cache:'no-store'});
 if(!config.ok)throw Error('無法取得系統環境設定。');
 cfg=await config.json();return true;
}
async function refresh(){
 if(busy)return;locked(true);
 try{const v=await request('platform.notification-recipient.status');update(v.bound?'通知收件者已驗證並生效。':'通知收件者尚未驗證。');}
 catch(e){update('無法確認通知授權：'+e.message);}
 finally{locked(false);}
}
async function begin(){
 if(busy)return;locked(true);
 try{
  const v=await request('platform.notification-recipient.begin');
  setCode(v.challenge);link.href=v.loginUrl;link.hidden=false;
  update('請使用通知專用 LINE LIFF 驗證，並加入通知官方帳號好友。驗證後回這裡點「完成綁定」。驗證碼五分鐘內有效。請確認 LIFF 驗證頁顯示「已通過驗證」，再按「完成綁定」。');
 }catch(e){update(e.message);}
 finally{locked(false);}
}
async function confirm(){
 if(busy)return;const challenge=getCode();if(!challenge){update('驗證已過期，請重新開始。');return;}
 locked(true);
 try{
  const progress=await request('platform.notification-recipient.progress',{challenge});
  if(progress?.state==='pending'){
   update('通知 LINE 驗證尚未完成。請先點「開啟通知用 LINE LIFF」，等驗證頁顯示「已通過驗證」後，再回來完成綁定。');
   return;
  }
  if(progress?.state==='expired'||progress?.state==='stale'){
   setCode('');link.hidden=true;
   update(progress.state==='expired'?'驗證已過期或已使用，請重新開始。':'通知 LINE 設定已變更，請重新開始。');
   return;
  }
  if(progress?.state!=='verified')throw Error('無法確認通知 LINE 驗證結果，請重新載入。');
  const v=await request('platform.notification-recipient.finish',{challenge});
  if(v.bound){setCode('');link.hidden=true;update('通知收件者已完成綁定。');}
 }catch(e){update(e.message);}
 finally{locked(false);}
}
async function unbind(){
 if(busy||!window.confirm('確定解除你在此商家的通知綁定？'))return;
 locked(true);
 try{await request('platform.notification-recipient.revoke');setCode('');link.hidden=true;update('已解除通知收件者。');}
 catch(e){update(e.message);}
 finally{locked(false);}
}
start.addEventListener('click',()=>void begin());finish.addEventListener('click',()=>void confirm());revoke.addEventListener('click',()=>void unbind());
(async()=>{try{if(await init())await refresh();}catch(e){update(e.message);}})();
})();