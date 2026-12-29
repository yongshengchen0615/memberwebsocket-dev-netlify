(()=>{
'use strict';
const button=document.getElementById('submitMerchantAdminRequest'),status=document.getElementById('merchantAdminRequestStatus');
const params=new URLSearchParams(location.search);
const state=params.get('liff.state');
if(state){const q=state.indexOf('?');const nested=new URLSearchParams(q>=0?state.slice(q+1):state.replace(/^\/?/,''));for(const[k,v]of nested)if(!params.has(k))params.set(k,v);}
let applying=false;
function message(v){status.textContent=v;}
function link(text,href){
 const a=document.createElement('a');a.textContent=text;a.href=href;
 a.rel='noopener noreferrer';status.append(document.createTextNode(' '),a);
}
async function apply(){
 if(applying)return;
 applying=true;button.hidden=true;button.disabled=true;message('正在確認商家管理端 LINE 身分並送審…');
 try{
  const business=params.get('business')||'',liffId=params.get('liffId')||params.get('liffClientId')||'';
  if(!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business)||business.length>40||!/^\d{5,30}-[A-Za-z0-9_-]+$/.test(liffId))
   throw Error('申請連結的商家或 LIFF ID 無效，請向商家擁有者取得新連結。');
  if(!window.liff)throw Error('無法載入 LINE 登入元件。');
  await liff.init({liffId});
  if(!liff.isLoggedIn()){liff.login({redirectUri:location.href});return;}
  const idToken=liff.getIDToken();
  if(!idToken)throw Error('無法確認此商家的 LINE 登入身分，請聯絡總管理員確認登入設定。');
  const cfgResponse=await fetch('/config.json',{cache:'no-store'});
  if(!cfgResponse.ok)throw Error('無法載入系統設定。');
  const cfg=await cfgResponse.json(),url=cfg.supabaseFunctionUrl;
  if(typeof url!=='string'||!/^https:\/\/[^/]+\.supabase\.co\/functions\/v1\/api$/.test(url))throw Error('系統驗證環境設定不正確。');
  const response=await fetch(url.replace(/\/api$/,'/platform-api'),{
   method:'POST',headers:{'Content-Type':'application/json',apikey:cfg.supabasePublishableKey},
   cache:'no-store',signal:AbortSignal.timeout(15000),
   body:JSON.stringify({action:'platform.merchant-admin.request',business,idToken})});
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data?.ok)throw Error(data?.error?.message||'申請未成功。');
  const state=data.data?.status;
  if(state==='active'&&['operator_admin','owner'].includes(data.data?.role)){
   message('此 LINE 身分已有後台管理權限。請使用本商家管理端入口登入。');
   link('進入商家管理端','/admin/?business='+encodeURIComponent(business));
  }else if(state==='active'){
   message('目前僅核准通知收件者權限。若需操作後台，請總管理員在「商家管理員獨立授權」逐項核准功能。');
   link('綁定個人通知收件者','./merchant-notification-self.html?business='+encodeURIComponent(business)+'&liffId='+encodeURIComponent(liffId));
  }else if(state==='pending'){
   message('管理員申請已送出，等待總管理員審核。核准後重新整理此頁，即可進入商家管理端。');
   const refresh=document.createElement('button');refresh.type='button';refresh.textContent='重新整理審核狀態';
   refresh.addEventListener('click',()=>location.reload());status.append(document.createTextNode(' '),refresh);
  }else if(state==='suspended'){
   message('此商家的管理員權限已停用，請聯絡總管理員。');
  }else throw Error('無法確認申請狀態，請重試。');
 }catch(e){
  message(e.message||'申請失敗。');applying=false;button.hidden=false;button.disabled=false;
 }
}
button.addEventListener('click',()=>void apply());
void apply();
})();
