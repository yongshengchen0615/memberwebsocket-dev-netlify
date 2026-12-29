(()=>{
'use strict';
const status=document.getElementById('recipientLinkStatus'),retry=document.getElementById('retryRecipientLink'),close=document.getElementById('closeRecipientLink');
function parameters(){
 const main=new URLSearchParams(location.search);
 const raw=main.get('liff.state')||'';
 if(raw){
  const q=raw.indexOf('?');const state=new URLSearchParams(q>=0?raw.slice(q+1):raw.replace(/^\/?/,''));
  for(const [k,v] of state)if(!main.has(k))main.set(k,v);
 }
 return main;
}
function text(s){status.textContent=s;}
async function run(){
 retry.hidden=true;close.hidden=true;
 try{
  // LINE can restore deep-link parameters only after liff.init redirects
  // from its primary URL. Read the challenge before and after initialization.
  const initial=parameters();
  const liffId=initial.get('liffId')||initial.get('liffClientId')||'';
  if(!/^\d{5,30}-[A-Za-z0-9_-]+$/.test(liffId))
   throw Error('通知驗證連結缺少 LIFF ID；請從商家管理端重新開始。');
  if(!window.liff)throw Error('LINE LIFF SDK 尚未載入，請使用支援 LINE 的瀏覽器開啟。');
  text('正在驗證通知 LINE 身分…');
  await window.liff.init({liffId});
  const restored=parameters();
  const challenge=restored.get('challenge')||initial.get('challenge')||'';
  if(!/^[a-f0-9-]{36}$/i.test(challenge))
   throw Error('驗證碼遺失或格式錯誤，請返回商家管理端重新取得驗證連結。');
  if(!window.liff.isLoggedIn()){window.liff.login({redirectUri:location.href});return;}
  const recipientIdToken=window.liff.getIDToken();
  if(typeof recipientIdToken!=='string'||recipientIdToken.length<30)
   throw Error('無法確認 LINE 通知收件者身分，請重新開啟通知驗證入口；若仍無法驗證，請聯絡商家管理員。');
  const configResponse=await fetch('/config.json',{cache:'no-store'});
  if(!configResponse.ok)throw Error('無法載入系統設定。');
  const cfg=await configResponse.json();
  const base=cfg.supabaseFunctionUrl;
  if(typeof base!=='string'||!/^https:\/\/[^/]+\.supabase\.co\/functions\/v1\/api$/.test(base))
   throw Error('系統驗證環境設定不正確。');
  const result=await fetch(base.replace(/\/api$/,'/platform-api'),{method:'POST',cache:'no-store',
   headers:{'Content-Type':'application/json',apikey:cfg.supabasePublishableKey},
   signal:AbortSignal.timeout(15000),
   body:JSON.stringify({action:'platform.notification-recipient.prove',challenge,recipientIdToken})});
  const body=await result.json().catch(()=>null);
  if(!result.ok||!body?.ok)throw Error(body?.error?.message||'通知身份驗證失敗，請重新操作。');
  text('通知 LINE 已通過驗證！請返回原商家管理端，系統會自動完成綁定。此頁不會自行開通管理權限。');
  close.hidden=false;
 }catch(e){
  text(e?.message||'驗證未完成，請重試。');
  retry.hidden=false;
 }
}
retry.addEventListener('click',()=>void run());
close.addEventListener('click',()=>{
 window.close();
 text('通知 LINE 已驗證。若無法自動關閉本頁，請切回原管理端，系統會自動完成綁定。');
});
void run();
})();