(()=>{
'use strict';
// AC-RECIPIENT-001..009: each merchant, management login and OA recipient
// have independently verified LINE identities. No client-provided recipient ID.
let current=null,generation=0;
const create=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
const safeLiff=v=>/^\d{5,30}-[A-Za-z0-9_-]+$/.test(v||'');
const KEY='merchant-admin-recipient-challenge:';
function clear(){
 generation++;
 if(current){stopWatch(current);current.detach?.();current.panel.remove();current=null;}
}
function panelFor({root,tenant,request}){
 const route=tenant?.moduleLine?.booking?.notifications?.admin;
 if(!root||!tenant?.id||tenant.features?.booking!==true||route?.mode!=='custom'){clear();return;}
 if(current&&(current.tenantId!==tenant.id||current.root!==root))clear();
 if(current){
  current.tenant=tenant;current.request=request;
  if(current.channelId!==route.channelId){current.channelId=route.channelId;current.loaded=false;current.channel.textContent=route.channelId;void refresh();}
  return;
 }
 const panel=create('section','','business-line-recipient-settings');
 panel.dataset.merchantRecipientBinding='true';
 const heading=create('div','','business-shared-section-heading');
 heading.append(create('span','03','business-shared-step'),create('div','管理員身分授權與通知收件者綁定','business-shared-section-title'));
 const intro=create('p','管理端登入、通知 Channel 與通知驗證 LIFF 都由總管理員設定。每位一般管理員只需綁定自己的 LINE 收件者，完成後即可傳送測試通知。','business-shared-description');
 const channel=create('strong',route.channelId);
 const accountInfo=create('p','目前通知 Messaging API Channel：','business-line-summary');accountInfo.append(channel);
 const configForm=create('form');configForm.noValidate=true;configForm.dataset.recipientLoginConfig='true';
 const configLabel=create('p','通知驗證 LIFF 須與通知官方帳號位於相同 Provider，並啟用 openid。可沿用此商家的管理端 LIFF，沿用時保留原管理端 Endpoint；另建通知專用 LIFF 時，才使用通知驗證 Endpoint。','business-shared-description');
 const loginCh=create('input');loginCh.type='text';loginCh.name='recipientLoginChannelId';loginCh.placeholder='通知 Provider 的 Login Channel ID';loginCh.pattern='[0-9]{5,30}';loginCh.maxLength=30;loginCh.required=true;
 const loginId=create('input');loginId.type='text';loginId.name='recipientLoginLiffId';loginId.placeholder='相同 Channel 的 LIFF ID';loginId.maxLength=100;loginId.required=true;
 loginId.pattern='[0-9]{5,30}-(?:[A-Za-z0-9_]|-)+';
 const labelA=create('label','通知專用 Login Channel ID');labelA.append(loginCh);
 const labelB=create('label','通知專用 LIFF ID');labelB.append(loginId);
 const endpoint=create('p','','business-line-summary');
 const endpointLabel=create('span','通知專用 LIFF Endpoint URL：');
 const endpointCode=create('code',new URL('/admin/notification-recipient-link.html',location.href).href);
 endpoint.append(endpointLabel,endpointCode);
 const copyEndpoint=create('button','複製 Endpoint URL','button button-outline');copyEndpoint.type='button';
 copyEndpoint.addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(endpointCode.textContent);
   configStatus.textContent='Endpoint URL 已複製，請貼到 LINE Developers 的 LIFF Endpoint URL。';
  }catch{configStatus.textContent='請長按上方 Endpoint URL 選取並複製。';}
 });
 const save=create('button','儲存通知身分驗證入口','button button-outline');save.type='submit';
 const configStatus=create('p','','business-shared-feedback');configStatus.setAttribute('role','status');
 configForm.append(configLabel,labelA,labelB,endpoint,copyEndpoint,save,configStatus);
 const advanced=create('details');advanced.dataset.recipientAdvanced='true';advanced.open=true;
 const advancedSummary=create('summary','通知 LINE 通道與 LIFF（首次設定／進階操作）');
 advanced.append(advancedSummary,configForm);
 const status=create('p','正在查詢目前登入管理員的收件者綁定狀態…','business-shared-feedback');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 const actions=create('div','','business-shared-actions');actions.dataset.recipientActions='true';
 const start=create('button','開始綁定通知 LINE','button button-dark');start.type='button';
 const finish=create('button','重新檢查驗證進度','button button-outline');finish.type='button';finish.hidden=true;
 const revoke=create('button','解除我的通知綁定','button button-outline');revoke.type='button';
 const reload=create('button','重新載入綁定狀態','button button-outline');reload.type='button';
 const link=create('a','前往通知官方帳號完成 LINE 驗證','button button-outline');link.target='_blank';link.rel='noopener noreferrer';link.hidden=true;
 const countdown=create('p','','business-shared-feedback');countdown.hidden=true;countdown.dataset.recipientCountdown='true';
 actions.append(start,link,finish);
 advanced.append(reload,revoke);
 const inviteSection=create('section','','business-line-recipient-invites');
 inviteSection.dataset.merchantAdmins='true';
 inviteSection.append(create('h3','商家通知管理員授權'));
 const adminDescription=create('p','商家擁有者核准後，受邀管理員只能管理自己的通知收件者；其他預約、會員與票券操作仍依原有管理權限開放。','business-shared-description');
 const requestLink=create('a','取得管理員權限申請入口');
 requestLink.target='_blank';requestLink.rel='noopener noreferrer';
 requestLink.href=new URL('./merchant-admin-request.html?business='+encodeURIComponent(tenant.slug)+'&liffId='+encodeURIComponent(tenant.line?.adminLiffId||''),location.href).href;
 const adminList=create('div');adminList.dataset.merchantAdminList='true';
 const grantStatus=create('p','','business-shared-feedback');grantStatus.setAttribute('role','status');
 inviteSection.append(adminDescription,requestLink,adminList,grantStatus);
 // Administrator configuration and other users' grants are root-owned. Keep
 // the existing form objects detached for state compatibility, but never expose
 // their editable controls or invitation actions in the merchant UI.
 panel.append(heading,intro,accountInfo,status,countdown,actions);
 const footer=root.querySelector('[data-shared-actions]');root.insertBefore(panel,footer||null);
 current={root,tenant,tenantId:tenant.id,channelId:route.channelId,request,panel,channel,loginCh,loginId,save,configStatus,
  status,start,finish,revoke,reload,link,countdown,advanced,advancedAutoSet:false,grantStatus,adminList,endpointLabel,endpointCode,copyEndpoint,loaded:false,config:null,busy:false,
  watchTimer:null,countdownTimer:null,pollFailures:0,epoch:0,detach:null};
 const epoch=++generation;current.epoch=epoch;
 const onReturn=()=>{if(!document.hidden)void finishBinding(epoch,true);};
 window.addEventListener('focus',onReturn);
 document.addEventListener('visibilitychange',onReturn);
 current.detach=()=>{window.removeEventListener('focus',onReturn);document.removeEventListener('visibilitychange',onReturn);};
 // timer-policy: animation; reason=show local five-minute challenge countdown without server polling; cleanup=stopWatch on tenant change or panel teardown; test=merchant-recipient-simple-binding.spec.cjs
 current.countdownTimer=setInterval(()=>updateCountdown(active(epoch)),1000);
 configForm.addEventListener('submit',e=>{e.preventDefault();void saveConfig(epoch);});
 loginId.addEventListener('input',()=>{const s=active(epoch);if(s)updateEndpoint(s);});
 start.addEventListener('click',()=>{
  const s=active(epoch);if(!s||s.busy)return;
  if(window.BusinessLineSettings?.hasUnsaved?.()){
   s.status.textContent='請先儲存目前商家的通知 Channel，再開始綁定。';return;
  }
  // Reserve the tab in the click gesture to avoid popup blocking after
  // the async challenge request; clear opener before navigating to LINE.
  let tab=null;
  try{tab=window.open('about:blank','_blank');if(tab)tab.opener=null;}catch{}
  void startBinding(epoch,tab);
 });
 finish.addEventListener('click',()=>void finishBinding(epoch));
 revoke.addEventListener('click',()=>void revokeBinding(epoch));
 reload.addEventListener('click',()=>void refresh(true,epoch));
 void refresh(false,epoch);
}
function active(epoch){return current&&generation===epoch?current:null;}
function updateEndpoint(s){
 const shared=s.loginId.value.trim()===s.tenant.line?.adminLiffId;
 s.endpointLabel.textContent=shared?'沿用管理端 LIFF：請保留 LINE Developers 目前的 Endpoint URL，無須修改。':'通知專用 LIFF Endpoint URL：';
 s.endpointCode.textContent=shared?'':new URL('/admin/notification-recipient-link.html',location.href).href;
 s.endpointCode.hidden=shared;s.copyEndpoint.hidden=shared;
}
function challengeKey(s){return KEY+s.tenantId;}
function readChallenge(s){try{return sessionStorage.getItem(challengeKey(s))||'';}catch{return '';}}
function deadlineKey(s){return challengeKey(s)+':expiresAt';}
function deadline(s){try{return Number(sessionStorage.getItem(deadlineKey(s)))||0;}catch{return 0;}}
function storeChallenge(s,v,expiresInSeconds){
 try{
  if(v){
   sessionStorage.setItem(challengeKey(s),v);
   sessionStorage.setItem(deadlineKey(s),String(Date.now()+(expiresInSeconds||300)*1000));
  }else{
   sessionStorage.removeItem(challengeKey(s));sessionStorage.removeItem(deadlineKey(s));
  }
 }catch{}
}
function stopWatch(s){
 if(s.watchTimer){clearTimeout(s.watchTimer);s.watchTimer=null;}
 if(s.countdownTimer){clearInterval(s.countdownTimer);s.countdownTimer=null;}
}
function updateCountdown(s){
 if(!s||!readChallenge(s)){if(s)s.countdown.hidden=true;return;}
 const end=deadline(s),left=end?Math.max(0,Math.ceil((end-Date.now())/1000)):null;
 s.countdown.hidden=false;
 s.countdown.textContent=left===null?'驗證連結有效 5 分鐘':left===0?'驗證可能已過期，請重新開始'
  :'驗證剩餘時間 '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
}
function scheduleCheck(epoch,delay=8000){
 const s=active(epoch);
 if(!s||!readChallenge(s)||s.watchTimer)return;
 // timer-policy: heartbeat; reason=bounded server-side proof status check after user opens LINE; cleanup=stopWatch on tenant change and cleared before rechecks; test=merchant-recipient-simple-binding.spec.cjs
 s.watchTimer=setTimeout(()=>{
  s.watchTimer=null;
  // When hidden, wait for the focus/visibilitychange handler rather than
  // repeatedly scheduling background timers or contacting the backend.
  if(!document.hidden)void finishBinding(epoch,true);
 },delay);
}
function locked(s,on){s.busy=on;for(const el of [s.start,s.finish,s.revoke,s.reload,s.save])el.disabled=on;if(!on)s.start.disabled=!s.config?.configured;}
function errorText(e){return (e&&e.message)||'無法完成操作，請重新確認 LINE 設定。';}
async function refresh(force=false,epoch=generation){
 const s=active(epoch);if(!s||s.busy||s.loaded&&!force)return;
 locked(s,true);
 try{
  const result=await s.request('platform.notification-recipient.status',{business:s.tenant.slug});
  if(!active(epoch))return;
  s.loaded=true;s.config=result;s.loginCh.value=result.loginChannelId||'';s.loginId.value=result.loginLiffId||'';
  updateEndpoint(s);
  if(!s.advancedAutoSet){s.advanced.open=false;s.advancedAutoSet=true;}
  if(result.bound && !readChallenge(s)){s.status.textContent='通知 LINE 已綁定，可直接傳送測試通知。';}
  else if(result.bound && readChallenge(s)){s.status.textContent='原通知 LINE 仍有效；新通知帳號驗證完成後，返回此頁會自動取代舊綁定。';}
  else if(readChallenge(s)){s.status.textContent='LINE 驗證進行中。完成 LINE 頁面驗證後，回到管理端會自動完成綁定。';}
  else if(!result.configured){s.status.textContent='總管理員尚未完成通知驗證 LIFF 設定；請聯絡總管理員。';}
  else{s.status.textContent='尚未綁定通知 LINE。按「開始綁定通知 LINE」，完成驗證後會自動綁定。';}
  s.configStatus.textContent=result.configured?'通知用 LIFF 已儲存在商家獨立設定。':'尚未設定此商家的通知專用 LIFF。';
   s.finish.hidden=!readChallenge(s);
  if(!readChallenge(s))s.link.hidden=true;
  updateCountdown(s);
  // No merchant-side administrator grant editor or recipient LIFF settings.
 }catch(e){if(active(epoch))s.status.textContent='無法查詢收件者狀態：'+errorText(e);}
 finally{if(active(epoch)){locked(s,false);if(readChallenge(s))scheduleCheck(epoch,1200);}}
}
async function saveConfig(epoch){
 const s=active(epoch);if(!s||s.busy)return;
 const ch=s.loginCh.value.trim(),id=s.loginId.value.trim();
 if(!/^\d{5,30}$/.test(ch)||!safeLiff(id)||!id.startsWith(ch+'-')){
  s.configStatus.textContent='通知驗證 LIFF ID 必須與 Login Channel ID 相符。';return;
 }
 if(window.BusinessLineSettings?.hasUnsaved?.()){
  s.configStatus.textContent='請先儲存管理端登入與通知 Channel 設定，再設定通知驗證入口。';return;
 }
 locked(s,true);
 try{
  const result=await s.request('platform.notification-recipient.config.save',{
   business:s.tenant.slug,expectedVersion:s.tenant.version,
   messagingChannelId:s.channelId,loginChannelId:ch,loginLiffId:id});
  if(!Number.isSafeInteger(result?.version)||result.version<=s.tenant.version)
   throw Error('伺服器未回報更新後的商家版本，請重新載入設定。');
  s.tenant.version=result.version;
  if(!active(epoch))return;
  storeChallenge(s,'');s.configStatus.textContent='通知用 LINE LIFF 設定已儲存；更換 Provider 將撤銷舊綁定。';
  s.status.textContent='通知入口設定完成。現在按「開始綁定通知 LINE」即可完成身分驗證。';s.advanced.open=false;
  s.loaded=false;
 }catch(e){if(active(epoch))s.configStatus.textContent=errorText(e);}
 finally{if(active(epoch)){locked(s,false);void refresh(true,epoch);}}
}
async function startBinding(epoch,tab=null){
 const s=active(epoch);if(!s||s.busy){try{tab?.close();}catch{}return;}
 locked(s,true);
 try{
  const result=await s.request('platform.notification-recipient.begin',{business:s.tenant.slug});
  if(!active(epoch)){try{tab?.close();}catch{}return;}
  storeChallenge(s,result.challenge,result.expiresInSeconds);
  s.pollFailures=0;
  s.link.href=result.loginUrl;
  s.link.textContent=tab?'再次開啟 LINE 驗證':'開啟 LINE 驗證';
  s.link.hidden=false;s.finish.hidden=false;
  s.status.textContent='請在 LINE 頁面完成收件者身分驗證。驗證成功後，返回管理端即可自動綁定，不需要再按「完成綁定」。';
  updateCountdown(s);
  if(tab){try{tab.location.replace(result.loginUrl);}catch{s.status.textContent+=' 如無法開啟，請點「開啟 LINE 驗證」。';}}
 }catch(e){
  try{tab?.close();}catch{}
  if(active(epoch))s.status.textContent=errorText(e);
 }finally{
  if(active(epoch)){locked(s,false);if(readChallenge(s))scheduleCheck(epoch);}
 }
}
async function finishBinding(epoch,automatic=false){
 const s=active(epoch);if(!s||s.busy)return;
 const code=readChallenge(s);
 if(!code)return;
 if(automatic&&s.pollFailures>=3)return;
 if(s.watchTimer){clearTimeout(s.watchTimer);s.watchTimer=null;}
 locked(s,true);
 try{
  const progress=await s.request('platform.notification-recipient.progress',{
   business:s.tenant.slug,challenge:code});
  if(!active(epoch))return;
  s.pollFailures=0;
  if(progress?.state==='pending'){
   s.status.textContent='正在等待 LINE 完成驗證。請在已開啟的 LINE 頁面登入並驗證通知官方帳號；返回管理端後會自動完成。';
   return;
  }
  if(progress?.state==='expired'||progress?.state==='stale'){
   storeChallenge(s,'');s.finish.hidden=true;s.link.hidden=true;
   s.status.textContent=progress.state==='expired'
    ?'驗證已過期或已使用，請重新按「開始綁定通知 LINE」取得連結。'
    :'通知 Channel 或 LIFF 設定已變更，請重新開始驗證。';
   return;
  }
  if(progress?.state!=='verified')throw Error('通知 LINE 驗證狀態無法確認，請稍後重新檢查。');
  const result=await s.request('platform.notification-recipient.finish',{
   business:s.tenant.slug,challenge:code});
  if(!active(epoch))return;
  if(result.bound){
   storeChallenge(s,'');s.finish.hidden=true;s.link.hidden=true;
   s.status.textContent='通知 LINE 已自動綁定成功，現在可以傳送測試通知。';
   s.loaded=false;
  }
 }catch(e){
  if(active(epoch)){
   s.pollFailures++;
   s.status.textContent='驗證進度查詢暫時失敗：'+errorText(e)+(s.pollFailures>=3?' 請按「重新檢查驗證進度」重試。':'');
  }
 }finally{
  if(active(epoch)){
   locked(s,false);updateCountdown(s);
   if(!readChallenge(s)&&!s.loaded)void refresh(true,epoch);
   else if(readChallenge(s)&&s.pollFailures<3)scheduleCheck(epoch);
  }
 }
}
async function revokeBinding(epoch){
 const s=active(epoch);if(!s||s.busy||!window.confirm('確定解除目前管理員的通知收件者綁定？解除後不會再對此收件者發送測試通知。'))return;
 locked(s,true);
 try{
  await s.request('platform.notification-recipient.revoke',{business:s.tenant.slug});
  if(!active(epoch))return;
  storeChallenge(s,'');s.status.textContent='已解除通知收件者綁定。';s.loaded=false;
 }catch(e){if(active(epoch))s.status.textContent=errorText(e);}
 finally{if(active(epoch)){locked(s,false);if(!s.loaded)void refresh(true,epoch);}}
}
async function loadAdmins(epoch){
 const s=active(epoch);if(!s)return;
 try{
  const result=await s.request('platform.merchant-admin.list',{business:s.tenant.slug});
  if(!active(epoch))return;
  s.adminList.replaceChildren();
  const rows=Array.isArray(result.admins)?result.admins:[];
  if(!rows.length){s.adminList.append(create('p','目前沒有待審核的通知管理員。'));return;}
  for(const row of rows){
   const cell=create('div','','business-line-summary');
   cell.append(create('span',(row.displayName||'LINE 使用者')+' · '+row.status+' · '+row.role+' '));
   if(['pending','active','suspended'].includes(row.status)){
    const change=create('button',row.status==='active'?'停用通知授權':'核准通知授權','button button-outline');
    change.type='button';
    change.addEventListener('click',()=>void reviewAdmin(epoch,row,change));
    cell.append(change);
   }
   s.adminList.append(cell);
  }
 }catch(e){if(active(epoch))s.grantStatus.textContent='僅商家擁有者可審核管理員。';}
}
async function reviewAdmin(epoch,row,button){
 const s=active(epoch);if(!s||s.busy)return;
 if(!window.confirm('確定變更此管理員的通知權限？'))return;
 locked(s,true);button.disabled=true;
 try{
  await s.request('platform.merchant-admin.review',{business:s.tenant.slug,
   targetLineUserId:row.lineUserId,decision:row.status==='active'?'suspended':'active'});
  if(!active(epoch))return;
  s.grantStatus.textContent='管理員授權已更新。';void loadAdmins(epoch);
 }catch(e){if(active(epoch))s.grantStatus.textContent=errorText(e);}
 finally{if(active(epoch))locked(s,false);}
}
window.MerchantNotificationRecipients=Object.freeze({mount:panelFor,clear,refresh:()=>refresh(true)});
})();
