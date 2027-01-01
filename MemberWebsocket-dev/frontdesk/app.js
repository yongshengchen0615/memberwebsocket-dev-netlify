(() => {
 'use strict';
 const params=new URLSearchParams(location.search),nested=new URLSearchParams((params.get('liff.state')||'').split('?').pop());
 const business=params.get('business')||nested.get('business'),bookingId=params.get('bookingId')||nested.get('bookingId');
 const targetBusiness=params.get('targetBusiness')||nested.get('targetBusiness')||null;
 const merchantNav=document.getElementById('frontdeskMerchantTabs');
 const clearWorkspaceTabs=()=>window.FrontdeskTechnicianTabs?.clear(merchantNav,techNav);
 const techNav=document.getElementById('frontdeskTechnicianTabs'),statusTabs=document.getElementById('frontdeskStatusTabs');
 const fromLink=params.get('technician')||nested.get('technician')||null;
 let technicianWorkspace=false,activeTech=null;
 const scopedActions=new Set(['frontdesk.booking.technicians','frontdesk.booking.technician.list',
  'frontdesk.bookings','frontdesk.history','frontdesk.sync.status','frontdesk.booking.update',
  'frontdesk.booking.reject-phone','frontdesk.booking.edit.list','frontdesk.booking.edit.options','frontdesk.booking.edit.slots','frontdesk.booking.edit.save']);
 const pages=document.getElementById('frontdeskBookingPages'),previousPage=document.getElementById('frontdeskPreviousBookings'),nextPage=document.getElementById('frontdeskNextBookings');
 let pageCursors=[null],nextCursor=null,bookingView='pending';
 let bookingViews={confirmed:true,modification:true,edit:true},scopeRefresh=null;
 const viewPicker=document.getElementById('frontdeskBookingView'),editor=document.getElementById('frontdeskEditBooking');
 let editAttempt=null,editEpoch=0;
 const status=document.getElementById('status'),account=document.getElementById('account'),list=document.getElementById('bookings'),refresh=document.getElementById('refresh');
 let config,idToken,busy=false,epoch=0,historyEpoch=0,historyLoaded=false,frontdeskPolicy={},bookingConflictCadence=null;const pending=new Map();
 const legacyRejectionReasons=[
  {id:'technician_leave',label:'預約中有休假技師',memberDescription:'預約中有休假技師',enabled:true,requiresConflictTime:false},
  {id:'unrecorded_phone_booking',label:'該時段已被現場人員預約但未登記',memberDescription:'該時段已被現場人員預約但未登記',enabled:true,requiresConflictTime:true}
 ];
 let rejectionSettings={dropdownTitle:'請選擇拒絕原因',reasons:legacyRejectionReasons};

 const bookingReviewKind=booking=>booking?.reviewKind==='modification'?'modification':'new';
 function markBookingTone(record,booking){
  if(booking.status==='no_show')record.dataset.bookingTone='no_show';
  else if(booking.status==='pending'&&!booking.cancellationPending&&bookingReviewKind(booking)==='new')
   record.dataset.bookingTone='pending';
 }
 const rejectionSettingsFor=booking=>bookingReviewKind(booking)==='modification'
  ?rejectionSettings.modification||{dropdownTitle:'請選擇拒絕修改原因',reasons:[]}
  :rejectionSettings;
 const rejectionReasonById=(id,booking)=>rejectionSettingsFor(booking).reasons.find(item=>item.id===id);
 let syncTimer=null,syncEnabled=false,syncInFlight=false,syncRevision=null,syncFailures=0,syncGeneration=0,syncPendingGeneration=0,syncQueued=false,syncRefreshing=false,syncSessionGeneration=0;
 const node=(tag,text)=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
 const progress=document.getElementById('progress'),toolbar=document.querySelector('.frontdesk-toolbar');

 // External entries must complete a new LINE Login callback. LIFF in-app
 // signs in automatically on init and does not support explicit login/logout.
 let idleSession=null,idleAlarm=null,idleTouch=null,idleExpired=false,idleReturnPending=false,cacheReturn=null,idleWasHidden=false,idleWasBlurred=false,lastIdleTouchAt=-Infinity,routedSelected=false;
 let closeRejectionDialog=null,verifiedStaffId=null,pendingAfterIdle=false;
 let idleMessage='櫃檯已閒置下線，返回此頁時將自動重新登入。';
 const isIdleDenial=code=>['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED'].includes(code);
 const tabAlert=window.FrontdeskTabAlertConnection?.mount({
  document,status:document.getElementById('frontdeskTabAlert'),
  open(scope,signal){
   const accessOnly=JSON.parse(scope)[4]===true;
   const idle=idleSession?.payload({interactive:false});
   if(!idToken||!idle||idle.operation!=='check')throw Object.assign(Error(idleMessage),{status:401,
    code:idToken&&idleSession&&!idle?'FRONTDESK_IDLE_EXPIRED':'FRONTDESK_AUTH_INVALID'});
   const endpoint=config.supabaseFunctionUrl.replace(/\/api\/?$/,'/frontdesk-api');
   return fetch(endpoint,{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
    signal:AbortSignal.any([signal,AbortSignal.timeout(105000)]),
    headers:{'Content-Type':'application/json',apikey:config.supabasePublishableKey},
    body:JSON.stringify({action:'frontdesk.sync.status',business,idToken,...(frontdeskPolicy.idlePolicyVersion>=2?{portalIdle:idle}:{frontdeskIdle:idle}),
     ...(!accessOnly&&targetBusiness?{targetBusiness}:{}),alertSnapshot:{listen:true,...(accessOnly?{accessOnly:true}:bookingId?{bookingId}:{})}})});
  },
  onSnapshot(scope,snapshot){
   if(!idToken||!verifiedStaffId||scope!==JSON.stringify([verifiedStaffId,business,targetBusiness,bookingId]))return;
   if(typeof snapshot?.complete==='boolean')acceptBookingViewFlags(snapshot.bookingViews);
  },
  onDenied(_scope,status,code){
   if(status===401&&(isIdleDenial(code)||(idleSession&&!idleSession.remainingMs()))){
    // Preserve revocation until failure() discards any previous staff draft.
    failure(authError(isIdleDenial(code)?code:'FRONTDESK_IDLE_EXPIRED',idleMessage));return;
   }
   if(status===401){
    void reconcileReviewDenial(authError('FRONTDESK_AUTH_INVALID','櫃檯登入已失效，請重新登入。'));return;
   }
   void reconcileReviewDenial(authError(code||'FRONTDESK_REVIEW_REQUIRED','目前沒有此商家的預約權限。'));
  }
 });
 const LOGIN_QUERY='frontdesk_line_reauth',LOGIN_KEY='frontdesk_line_reauth:'+business,LOGIN_AGE_MS=300000;
 const authError=(code,message)=>Object.assign(Error(message),{code,denied:true});
 function redirectToLineLogin(liffId){
  const target=new URL(location.href);
  target.searchParams.delete(LOGIN_QUERY);
  target.searchParams.delete('liff.state');
  target.searchParams.set('business',business);
  if(bookingId)target.searchParams.set('bookingId',bookingId);
  if(targetBusiness)target.searchParams.set('targetBusiness',targetBusiness);
  let nonce;
  try{
   const bytes=new Uint8Array(16);window.crypto.getRandomValues(bytes);
   nonce=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
   window.sessionStorage.setItem(LOGIN_KEY,JSON.stringify({
    nonce,pathname:target.pathname,business,liffId,targetBusiness,createdAt:Date.now()
   }));
  }catch{throw authError('AUTH_STORAGE_UNAVAILABLE','無法安全啟動 LINE 登入，請允許此網站使用工作階段儲存空間。');}
  target.searchParams.set(LOGIN_QUERY,nonce);
  window.liff.login({redirectUri:target.toString()});
 }
 function consumeLineLoginCallback(liffId){
  const current=new URL(location.href),marker=current.searchParams.get(LOGIN_QUERY);
  if(marker===null)return false;
  current.searchParams.delete(LOGIN_QUERY);
  window.history.replaceState({},document.title,current.pathname+current.search+current.hash);
  let record;
  try{
   const raw=window.sessionStorage.getItem(LOGIN_KEY);
   window.sessionStorage.removeItem(LOGIN_KEY);
   record=raw?JSON.parse(raw):null;
  }catch{throw authError('AUTH_REQUIRED','LINE 登入回跳無法確認，請重新開啟商家櫃檯入口。');}
  const age=Date.now()-Number(record?.createdAt);
  if(!record||!/^[a-f0-9]{32}$/.test(record.nonce)||marker!==record.nonce
   ||record.pathname!==current.pathname||record.business!==business||record.liffId!==liffId
   ||(record.targetBusiness??null)!==targetBusiness
   ||!Number.isFinite(age)||age<0||age>LOGIN_AGE_MS)
   throw authError('AUTH_REQUIRED','LINE 登入回跳已失效，請重新開啟商家櫃檯入口。');
  return true;
 }
 async function authenticateLineOnOpen(liffId){
  if(!window.liff||typeof window.liff.isInClient!=='function')
   throw authError('LIFF_SDK_MISSING','LINE 登入元件未載入，請重新開啟商家櫃檯入口。');
  try{await window.liff.init({liffId});}
  catch{throw authError('LIFF_INIT_ERROR','無法完成 LINE 登入初始化，請重新開啟商家櫃檯入口。');}
  const restored=idleSession?.restore();
  const inClient=window.liff.isInClient();
  let callback=false;
  if(inClient){
   if(!window.liff.isLoggedIn())
    throw authError('AUTH_REQUIRED','LINE 尚未完成登入，請從 LINE 再次開啟商家櫃檯入口。');
  }else if(!(callback=consumeLineLoginCallback(liffId))&&!(restored==='ready'&&window.liff.isLoggedIn())){
   if(window.liff.isLoggedIn()){
    try{window.liff.logout();}
    catch{throw authError('AUTH_LOGOUT_FAILED','無法清除先前的 LINE 登入，請重新開啟商家櫃檯入口。');}
    if(window.liff.isLoggedIn())
     throw authError('AUTH_LOGOUT_FAILED','先前的 LINE 登入仍有效，無法重新驗證身分。');
   }
   redirectToLineLogin(liffId);
   return null; // External browser is navigating to LINE Login.
  }else if(!window.liff.isLoggedIn()){
   throw authError('AUTH_REQUIRED','LINE 登入未完成，請重新開啟商家櫃檯入口。');
  }
  const token=window.liff.getIDToken();
  if(typeof token!=='string'||!token.trim())
   throw authError('LIFF_ID_TOKEN_MISSING','無法取得 LINE 身分憑證，請重新開啟商家櫃檯入口。');
  if(idleSession&&(callback||(inClient&&restored!=='ready')))idleSession.begin();
  return token;
 }

 function showProgress(stage){
  if(!progress)return;
  progress.replaceChildren();progress.hidden=stage>=3;
  for(const [index,title] of ['1. LINE 身分登入','2. 申請櫃檯資格','3. 管理員審核'].entries()){
   const step=node('li',title),state=index<stage?'done':index===stage?'current':'waiting';
   step.dataset.state=state;
   if(index===stage)step.setAttribute('aria-current','step');
   step.append(node('small',state==='done'?'已完成':state==='current'?'目前階段':'尚未完成'));
   progress.append(step);
  }
 }
 const codeForm=document.getElementById('frontdeskCodeSearch'),codeField=document.getElementById('frontdeskCodes');
 const codeDialog=document.getElementById('frontdeskCodeResults'),codeRows=document.getElementById('frontdeskCodeRows');
 const codeConfirm=document.getElementById('frontdeskCodeConfirm'),codeStatus=document.getElementById('frontdeskCodeStatus');
 const codeSubmit=codeForm?.querySelector('button[type="submit"]');
 let codeSelection=null,codeDone=false;
 function resetCodeSearch(){
  if(!codeForm)return;
  codeSelection=null;codeDone=false;codeField.value='';codeConfirm.hidden=true;
  if(codeDialog.open)codeDialog.close();
  codeRows.replaceChildren();codeStatus.textContent='';
  document.getElementById('frontdeskCodeTitle').textContent='搜尋結果';
  document.getElementById('frontdeskCodeHint').textContent='';
 }
 if(codeForm&&codeDialog){
  const hint=document.getElementById('frontdeskCodeHint');
  codeDialog.oncancel=event=>{if(busy)event.preventDefault();};
  codeDialog.onclose=()=>{
   // A programmatic reset already cleared the old selection. Its queued close
   // event must not erase a later authorized draft or a new result.
   if(codeDialog.open||(!codeSelection&&!codeDone))return;
   const updated=codeDone;
   resetCodeSearch();
   if(updated&&idToken&&!busy)refresh.click();
   // The request lock blurred the opener. Restore it only on manual dismissal.
   if(!updated&&!codeForm.hidden&&!bookingPickerBlocked()&&
      (document.activeElement===document.body||codeDialog.contains(document.activeElement)))
    codeSubmit.focus({preventScroll:true});
  };
  document.getElementById('frontdeskCodeClose').onclick=()=>{if(!busy)codeDialog.close();};
  codeForm.onsubmit=async event=>{
   event.preventDefault();
   if(codeForm.hidden||bookingPickerBlocked()||codeDialog.open)return;
   const codes=codeField.value.trim().toLowerCase().split(/[\s,，、]+/u);
   if(!codes.every(c=>/^[0-9a-f]{10}$/.test(c))||new Set(codes).size!==codes.length){
    hint.textContent='請輸入不重複的完整十碼識別碼。';return;
   }
   const generation=epoch;
   codeField.blur();codeField.disabled=true;lock(true);hint.textContent='正在查找預約…';
   try{
    const data=await request('frontdesk.bookings',{bookingCodes:codes});
    if(generation!==epoch)return;
    const rows=data?.bookings;
    const readLabels={confirmed:'已確認',cancelled:'已取消',completed:'已完成',rejected:'已拒絕',no_show:'爽約'};
    const readOnly=b=>b.codeReadOnly===true&&Object.hasOwn(readLabels,b.status);
    if(!Array.isArray(rows)||!Number.isInteger(data.limit)||data.limit<1||rows.length>data.limit||
       new Set(rows.map(b=>b.id)).size!==rows.length||new Set(rows.map(b=>b.bookingCode)).size!==rows.length||
       rows.some(b=>!b.id||!b.updatedAt||(b.codeReadOnly===true?!readOnly(b):
        (b.status!=='pending'||b.reviewKind!=='new'||b.cancellationPending!==false||['started','cancellation'].includes(b.editUnavailableReason)))||
        !codes.includes(b.bookingCode)||b.deskScan!==undefined))throw Error('無法核對預約，請重新搜尋。');
    hint.textContent='';
    const actionable=rows.filter(b=>!readOnly(b));
    document.getElementById('frontdeskCodeTitle').textContent=data.merchant+'｜搜尋結果';
    codeStatus.textContent=(rows.length?'待確認 '+actionable.length+' 筆，未命中 '+(codes.length-rows.length)+' 筆。':'找不到符合的待確認預約。');
    codeRows.replaceChildren();
    for(const b of rows){
     const item=node('article');
     markBookingTone(item,b);
     item.append(node('strong','預約識別碼 '+b.bookingCode),node('small',(readOnly(b)?readLabels[b.status]:'待確認')+' · '+String(b.bookingDate||b.startAt||'').slice(0,10)+' '+(b.startTime||'')));
     codeRows.append(item);
    }
    codeSelection={generation,rows:actionable,total:codes.length-(rows.length-actionable.length)};
    codeConfirm.hidden=!actionable.length;
    codeConfirm.textContent='一次確認 '+actionable.length+' 筆預約並通知';
    codeDialog.showModal();
   }catch(error){
    if(generation===epoch){hint.textContent=error.message;if(error.denied)failure(error);}
   }finally{codeField.disabled=false;lock(false);}
  };
  codeConfirm.onclick=async()=>{
   const picked=codeSelection;
   if(!picked||!picked.rows.length||picked.generation!==epoch||!codeDialog.open||bookingPickerBlocked())return;
   const {rows,generation,total}=picked;
   codeSelection=null;codeConfirm.hidden=true;lock(true);codeStatus.textContent='正在確認預約…';
   const accepted=[];let uncertain=0;
   try{
    // One deliberate click. Each booking keeps its own authorization,
    // request ID, version check, transaction and outbox dispatch.
    for(const b of rows){
     if(generation!==epoch)return;
     try{
      const result=await request('frontdesk.booking.update',{bookingId:b.id,status:'confirmed',bookingCodes:[b.bookingCode],
       expectedUpdatedAt:b.updatedAt,requestId:crypto.randomUUID()});
      if(result?.booking?.id===b.id&&result.booking.status==='confirmed'&&result.booking.bookingCode===b.bookingCode)
       accepted.push(b.bookingCode);
      else uncertain++;
     }catch(error){
      if(generation!==epoch)return;
      if(error.denied){failure(error);return;}
      if(error.uncertain)uncertain++;
     }
    }
    if(generation!==epoch)return;
    codeDone=true;codeRows.replaceChildren();
    for(const id of accepted)codeRows.append(node('p',id+' 已確認'));
    codeStatus.textContent='已確認 '+accepted.length+' 筆，未確認 '+(total-accepted.length-uncertain)+' 筆。'+(uncertain?'另有 '+uncertain+' 筆結果未明，請重新整理。':'');
   }finally{lock(false);}
  };
 }
 function showBookingToolbar(visible){
  if(codeForm){
   codeForm.hidden=!visible||!!bookingId||frontdeskPolicy.codeSearch!==true;
   if(!visible&&!codeDone)resetCodeSearch();
  }
  if(statusTabs)statusTabs.hidden=!visible||!technicianWorkspace||!!bookingId;if(viewPicker)viewPicker.hidden=!visible||technicianWorkspace||!!bookingId;if(!visible&&pages)pages.hidden=true;if(toolbar){toolbar.hidden=false;const heading=toolbar.querySelector('h2'),summary=toolbar.querySelector('#bookingSummary'),kicker=toolbar.querySelector('.frontdesk-kicker');for(const el of [heading,summary,kicker])if(el)el.hidden=!visible;}}
 function lockButton(button){
  if(button.dataset.frontdeskLockPrevious===undefined)button.dataset.frontdeskLockPrevious=button.disabled?'disabled':'enabled';
  button.disabled=true;
 }
 // A picker change is only actionable after the first authorized page.
 // Ordinary revision probes do not block selection, only actual page reloads do.
 let returnPickerFocus=false;
 function bookingPickerBlocked(){
  return Boolean(!idToken||!syncEnabled||busy||scopeRefresh||syncRefreshing||pending.size||editAttempt);
 }
 function syncBookingPicker(){
  const blocked=bookingPickerBlocked();
  for(const control of [codeField,codeSubmit,codeConfirm]){
   if(control&&control.disabled!==blocked)control.disabled=blocked;
  }
  for(const button of statusTabs?.querySelectorAll('[data-view]')||[]){
   if(button.disabled!==blocked)button.disabled=blocked;
  }
  if(!viewPicker)return;
  if(!idToken||!syncEnabled||scopeRefresh||pending.size||editAttempt)returnPickerFocus=false;
  else if(blocked&&document.activeElement===viewPicker)returnPickerFocus=true;
  if(viewPicker.disabled!==blocked)viewPicker.disabled=blocked;
  // Disabling the native control blurs it. Never move focus away from a new target.
  if(!blocked&&returnPickerFocus){
   returnPickerFocus=false;
   if(!viewPicker.hidden&&!document.hidden&&document.activeElement===document.body)
    viewPicker.focus({preventScroll:true});
  }
 }
 function lock(value){
  busy=value;
  for(const button of document.querySelectorAll('button')){
   if(value)lockButton(button);
   else if(button.dataset.frontdeskLockPrevious!==undefined){
    button.disabled=button.dataset.frontdeskLockPrevious==='disabled';
    delete button.dataset.frontdeskLockPrevious;
   }
  }
  syncBookingPicker();
 }
 // Coalesce only overlapping authorized reads, never a completed response or
 // a write. The key includes every credential, tenant and query input.
 const frontdeskReadActions=new Set(['frontdesk.booking.technicians','frontdesk.booking.technician.list','frontdesk.source.stores','frontdesk.public','frontdesk.bootstrap','frontdesk.bookings','frontdesk.history','frontdesk.sync.status','frontdesk.booking.edit.list','frontdesk.booking.edit.options','frontdesk.booking.edit.slots']);
 const pendingReads=new Map();
 async function request(action,body={},interactive=false){
  const endpoint=config.supabaseFunctionUrl.replace(/\/api\/?$/,'/frontdesk-api');
  const apiKey=config.supabasePublishableKey;
  const {targetBusiness:requestedTarget,idleSelect=false,...fields}=body;
  const target=(scopedActions.has(action)||action==='frontdesk.idle'&&frontdeskPolicy.idlePolicyVersion===3)?(requestedTarget===undefined?targetBusiness:requestedTarget):null;
  const session=idleSession,startedAt=Date.now();
  const idle=idToken&&session?session.payload({interactive:frontdeskPolicy.idlePolicyVersion>=2?action==='frontdesk.idle'&&interactive:interactive,select:idleSelect}):null;
  if(idToken&&session&&!idle)throw authError('FRONTDESK_IDLE_EXPIRED',idleMessage);
  const payload=JSON.stringify({...fields,action,business,idToken,...(target?{targetBusiness:target}:{}),...(idle?(frontdeskPolicy.idlePolicyVersion>=2?{portalIdle:idle}:{frontdeskIdle:idle}):{})});
  const read=frontdeskReadActions.has(action);
  const key=read?JSON.stringify([endpoint,apiKey,payload]):null;
  if(!read)pendingReads.clear();
  else if(pendingReads.has(key))return pendingReads.get(key);
  const operation=(async()=>{
   let response,data;
   try{
    response=await fetch(endpoint,{method:'POST',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json',apikey:apiKey},body:payload});
    data=await response.json();
   }catch{throw Object.assign(Error('無法確認操作結果，請重試相同操作。'),{uncertain:true});}
   if(!response.ok||!data?.ok)throw Object.assign(Error(data?.error?.message||'櫃檯服務暫時無法使用。'),{code:data?.error?.code,denied:response.status===401||(response.status===403&&data?.error?.code!=='FRONTDESK_BOOKING_VIEW_FORBIDDEN'),uncertain:response.status>=500});
   if(idle&&session===idleSession){session.acknowledge(idle.operation,data.data?.portalIdleState,startedAt);armFrontdeskIdle();}
   return data.data;
  })();
  if(read)pendingReads.set(key,operation);
  try{return await operation;}
  finally{
   if(read){if(pendingReads.get(key)===operation)pendingReads.delete(key);}
   else pendingReads.clear();
  }
 }
 function clearPrivateHistory(){
  historyEpoch++;
  const history=document.getElementById('frontdeskConflictHistory');
  if(history){history.hidden=true;history.querySelector('[data-frontdesk-history-items]')?.replaceChildren();}
 }
 function failure(error,keepAccount=false){
  status.textContent=error.message;
  if(!syncEnabled&&((viewPicker&&!viewPicker.hidden)||(statusTabs&&!statusTabs.hidden))&&!error.denied&&idToken)
   status.textContent+=' 請按「重新整理」再次載入預約清單。';
  if(error.code==='PORTAL_IDLE_REVOKED'){pending.clear();pendingAfterIdle=false;verifiedStaffId=null;}
  if(isIdleDenial(error.code))error.code='FRONTDESK_IDLE_EXPIRED';
  const invalidIdentity=['FRONTDESK_IDLE_EXPIRED','AUTH_INVALID','FRONTDESK_AUTH_INVALID','AUTH_REQUIRED',
   'LIFF_ID_TOKEN_MISSING','AUTH_LOGOUT_FAILED','AUTH_STORAGE_UNAVAILABLE','LIFF_INIT_ERROR','LIFF_SDK_MISSING'].includes(error.code);
  if(error.denied||invalidIdentity){
   epoch++;stopSync();closeBookingEditor(true);resetCodeSearch();closeRejectionDialog?.(true,false);list.replaceChildren();clearWorkspaceTabs();showBookingToolbar(false);pageCursors=[null];nextCursor=null;
   clearPrivateHistory();
   if(!keepAccount||invalidIdentity)account.replaceChildren();
  }
  if(invalidIdentity){
   stopIdleAlarm();
   if(error.code==='FRONTDESK_IDLE_EXPIRED'){
    idleExpired=true;idleWasHidden=document.hidden;pendingAfterIdle=pending.size>0;refresh.hidden=true;
    status.textContent=idleMessage;
    try{if(window.liff&&!window.liff.isInClient()&&window.liff.isLoggedIn())window.liff.logout();}catch{}
   }else{
    pending.clear();pendingAfterIdle=false;verifiedStaffId=null;
   }
   idleSession?.invalidate();
   idToken=null;
   if(['AUTH_INVALID','FRONTDESK_AUTH_INVALID'].includes(error.code))
    status.textContent='LINE 身分已失效，請重新開啟商家櫃檯入口完成身分驗證。';
  }
 }
 async function reconcileReviewDenial(error){
  // Hide private data immediately. The follow-up reads only the current
  // authenticated staff state, without renewing identity or resubmitting.
  const authInvalid=['FRONTDESK_AUTH_INVALID','AUTH_INVALID'].includes(error.code);
  // The database returns an invalid-session result for an older token after
  // staff revocation. Bootstrap may verify identity but never restore reads.
  failure(authInvalid?authError('FRONTDESK_REVIEW_REQUIRED',error.message):error);
  const token=idToken,generation=epoch;
  if(!token||(!authInvalid&&!['FRONTDESK_REVIEW_REQUIRED','FRONTDESK_ALERT_SCOPE_CHANGED'].includes(error.code)))return;
  pending.clear();pendingAfterIdle=false;activeTech=null;historyLoaded=false;
  pendingReads.clear(); // Never reuse a bootstrap that started before denial.
  const current=()=>generation===epoch&&token===idToken;
  try{
   const data=await request('frontdesk.bootstrap',{syncLineName:false});
   if(!current())return;
   if(!authInvalid&&data?.staff?.status==='approved'&&data.staff.permissionMode==='notify_only'){
    await load({verifiedNotifyState:data});
    return;
   }
   const redirect=data?.staff?.status==='approved'?null:pendingRedirectUrl(data?.pendingRedirectUrl);
   if(!redirect){if(authInvalid)failure(error);return;}
   status.textContent='正在開啟商家指定頁面…';
   location.replace(redirect);
  }catch(followup){
   if(!current())return;
   if(isIdleDenial(followup.code)||['FRONTDESK_AUTH_INVALID','AUTH_INVALID','AUTH_REQUIRED'].includes(followup.code))failure(followup);
   else if(authInvalid)failure(error);
  }
 }
 function confirmFrontdeskReview(booking,next,reason='',phoneBooking=null){
  const details=[`預約：${String(booking.name||booking.memberName||booking.customerName||booking.id)}`,`時間：${String(booking.startAt||booking.bookingDate||'')} ${String(booking.startTime||'')}`,`操作：${bookingReviewKind(booking)==='modification'?(next==='confirmed'?'確認修改預約':'拒絕修改預約'):(next==='confirmed'?'確認預約':'拒絕預約')}`];
  if(reason)details.push(`原因：${reason}`);
  if(phoneBooking)details.push(`現場預約：${phoneBooking.startTime}，${phoneBooking.totalDurationMinutes} 分鐘`);
  return window.confirm(`${details.join('\n')}\n\n請再次確認，此操作將更新預約狀態。`);
 }
 async function review(booking,next,button,rejectionReason,phoneBooking=null,onSuccess=null,vacationIds=null){
  if(busy)return;const key=booking.id,known=pending.get(key);
  if(known&&known.status!==next){status.textContent='前次操作結果尚未確認，請先重試相同操作。';return;}
  if(!known&&next==='rejected'&&!rejectionReasonById(rejectionReason,booking)){
   status.textContent='請先選擇拒絕原因。';return;
  }
  const body=known||{bookingId:key,status:next,expectedUpdatedAt:booking.updatedAt,requestId:crypto.randomUUID(),...(next==='rejected'?{rejectionReason,...(Array.isArray(vacationIds)?{vacationTechnicianIds:vacationIds}:{})}:{}),...(phoneBooking?{phoneRequestId:'PHONE-'+crypto.randomUUID(),startTime:phoneBooking.startTime,totalDurationMinutes:phoneBooking.totalDurationMinutes}:{})};pending.set(key,body);lock(true);const generation=epoch;const finishFeedback=window.AsyncActionFeedback?.begin(next==='confirmed'?'正在確認預約並同步最新資料…':'正在拒絕預約並同步最新資料…');
  try{await request(body.phoneRequestId?'frontdesk.booking.reject-phone':'frontdesk.booking.update',body);if(generation!==epoch)return;pending.delete(key);await load();if(onSuccess)onSuccess();if(bookingId&&body.phoneRequestId)void loadConflictHistory();status.textContent=body.phoneRequestId?'原預約已拒絕，電話／現場預約已登記並直接確認，時段已保留。':bookingReviewKind(booking)==='modification'?(next==='confirmed'?'修改預約已確認。':'修改預約已拒絕。'):next==='confirmed'?'預約已確認。':'預約已拒絕。';}
  catch(error){if(generation!==epoch)return;let refreshed=false;if(!error.uncertain){pending.delete(key);try{await load();refreshed=true;}catch{}}else button.textContent='重試相同操作';failure(error,refreshed);}
  finally{finishFeedback?.();lock(false);}
 }
 function readBookingPage(cursor){
  if(bookingId)return request('frontdesk.bookings',{bookingId});
  if(technicianWorkspace&&activeTech)return request('frontdesk.booking.technician.list',{technicianId:activeTech.technicianId,status:bookingView,...(cursor?{cursor}:{})});
  return request(bookingView==='confirmed'?'frontdesk.booking.edit.list':'frontdesk.bookings',cursor?{cursor}:{});
 }
 const canOpenBookingView=view=>view==='new'||view==='pending'||bookingViews[view]===true;
 function paintBookingView(){
  syncBookingPicker();
  if(viewPicker){
   const confirmedOption=viewPicker.querySelector('option[value="confirmed"]');
   if(confirmedOption)confirmedOption.hidden=!bookingViews.confirmed;
   viewPicker.value=bookingView==='confirmed'?'confirmed':'pending';
  }
  for(const button of statusTabs?.querySelectorAll('[data-view]')||[]){
   button.hidden=!canOpenBookingView(button.dataset.view);
   button.setAttribute('aria-pressed',String(!button.hidden&&button.dataset.view===bookingView));
  }
 }
 function setBookingViews(authority,store){
  const next={
   confirmed:authority?.allowConfirmedBookings!==false&&store?.allowConfirmedBookings!==false,
   modification:authority?.allowModificationReview!==false&&store?.allowModificationReview!==false,
   edit:authority?.allowBookingEdit!==false&&store?.allowBookingEdit!==false
  };
  const narrowed=(bookingViews.confirmed&&!next.confirmed)||(bookingViews.modification&&!next.modification);
  if(!narrowed&&!next.edit&&bookingViews.edit){
   closeBookingEditor(true);
   for(const control of list.querySelectorAll('[data-booking-edit]'))control.remove();
  }
  bookingViews=next;
  if(narrowed){
   closeBookingEditor(true);closeRejectionDialog?.(true,false);clearPrivateHistory();
   pending.clear();pendingAfterIdle=false;list.replaceChildren();pageCursors=[null];nextCursor=null;
   clearWorkspaceTabs();
   if(pages)pages.hidden=true;
   const summary=document.getElementById('bookingSummary');
   if(summary)summary.textContent='';
  }
  if(!canOpenBookingView(bookingView))bookingView=technicianWorkspace?'new':'pending';
  paintBookingView();
 }
 function acceptBookingViewFlags(flags){
  if(typeof flags?.allowConfirmedBookings!=='boolean'||typeof flags?.allowModificationReview!=='boolean')return false;
  if(bookingViews.confirmed===flags.allowConfirmedBookings&&bookingViews.modification===flags.allowModificationReview&&
     (typeof flags.allowBookingEdit!=='boolean'||bookingViews.edit===flags.allowBookingEdit))return false;
  void reconcileBookingViews(flags);
  return true;
 }
 async function reconcileBookingViews(flags){
  const own={},token=idToken;
  scopeRefresh=own;
  // Fence reads issued with the earlier authority before reusing the desk.
  // Keep the verified account; this signal changes views, not approval.
  suspendSync();
  pendingReads.clear();
  setBookingViews({...flags,allowBookingEdit:flags.allowBookingEdit??bookingViews.edit});
  const reloading=load();
  const generation=epoch;
  try{await reloading;}
  catch(error){
   if(scopeRefresh===own&&generation===epoch&&token===idToken){
    if(error.denied)void reconcileReviewDenial(error);
    else failure(error);
   }
  }finally{
   if(scopeRefresh===own){scopeRefresh=null;syncBookingPicker();resumeSync();}
  }
 }
 async function selectBookingView(nextView){
  if(bookingPickerBlocked()){paintBookingView();return;}
  const target=nextView||(viewPicker.value==='confirmed'?'confirmed':'pending');
  if(!canOpenBookingView(target)){paintBookingView();return;}
  const oldView=bookingView;bookingView=target;
  const generation=++epoch;lock(true);
  try{
   const result=await readBookingPage(null);
   if(generation!==epoch)return;
   pageCursors=[null];renderBookingPage(result);paintBookingView();
  }catch(error){if(generation===epoch){bookingView=oldView;paintBookingView();failure(error);}}
  finally{lock(false);}
 }
 viewPicker?.addEventListener('change',()=>void selectBookingView());
 statusTabs?.addEventListener('click',event=>{
  const button=event.target.closest('[data-view]');
  if(!button||button.hidden||button.dataset.view===bookingView)return;
  void selectBookingView(button.dataset.view);
 });
 function closeBookingEditor(force=false){
  if(!editor||(!force&&editAttempt))return;
  const opener=editor.opener;
  editEpoch++;editor.opener=null;editor.disposeRequiredGuidance?.();editor.disposeRequiredGuidance=null;editor.replaceChildren();
  if(editor.open)editor.close();
  editAttempt=null;
  if(!force)(opener?.isConnected?opener:refresh)?.focus({preventScroll:true});
 }
 editor?.addEventListener('cancel',event=>{event.preventDefault();closeBookingEditor();});
 async function openBookingEditor(booking,opener){
  if(!bookingViews.edit||!editor||busy||pending.size||editAttempt||!idToken)return;
  editor.replaceChildren();editor.opener=opener;
  const title=node('h2','修改預約');title.id='frontdeskEditBookingTitle';title.tabIndex=-1;
  const heading=node('header');heading.className='frontdesk-edit-heading';heading.append(title);
  const date=String(booking.bookingDate||booking.startAt||'').slice(0,10);
  const time=String(booking.startTime||String(booking.startAt||'').slice(11,16)).slice(0,5);
  if(/^\d{4}-\d{2}-\d{2}$/.test(date)&&/^\d{2}:\d{2}$/.test(time)){
   const context=node('p',date.replaceAll('-','/')+' '+time);
   context.className='frontdesk-edit-original-time';
   heading.append(context);
  }
  const feedback=node('p','正在載入可選項目…');feedback.className='frontdesk-edit-feedback';feedback.setAttribute('role','status');
  const close=node('button','關閉');close.type='button';close.onclick=()=>closeBookingEditor();
  editor.append(heading,feedback,close);editor.showModal();
  const token=idToken, editVersion=++editEpoch;
  // A permission may have changed before the private stream catches up.
  function lostEditAccess(error){
   if(error.code!=='FRONTDESK_EDIT_FORBIDDEN')return false;
   if(editEpoch===editVersion&&idToken===token){
    setBookingViews({allowConfirmedBookings:bookingViews.confirmed,allowModificationReview:bookingViews.modification,allowBookingEdit:false});
    status.textContent=error.message;
   }
   return true;
  }
  try{
   const options=await request('frontdesk.booking.edit.options',{bookingId:booking.id});
   if(!editor.open||token!==idToken||editVersion!==editEpoch)return;
   if(options?.bookingId!==booking.id||!options.updatedAt||!Array.isArray(options.participants)||!options.participants.length)
    throw Error('無法確認預約資料，請重新整理。');
   close.remove();feedback.textContent='儲存後會通知相關人員。';
   const hint=node('p','可調整人數、技師、服務及同日時間，原日期及預約狀態不變。');heading.append(hint);
   const {form,readSelection,cancel,save,dispose}=window.FrontdeskBookingEditForm({node,options,feedback,close:closeBookingEditor,
    onSlotError:error=>{if(lostEditAccess(error))return true;if(error.denied){failure(error);return true;}return false;},
    loadSlots:participants=>request('frontdesk.booking.edit.slots',{bookingId:booking.id,expectedUpdatedAt:options.updatedAt,participants})});
   editor.disposeRequiredGuidance=dispose;
   form.onsubmit=async event=>{
    event.preventDefault();
    if(!bookingViews.edit||busy||token!==idToken||editVersion!==editEpoch)return;
    const selection=readSelection();
    if(!editAttempt&&!selection){feedback.textContent='請選擇一個可預約時段。';return;}
    if(!editAttempt&&!window.confirm('確定儲存這筆預約的修改，並通知相關人員？'))return;
    editAttempt=editAttempt||{bookingId:booking.id,expectedUpdatedAt:options.updatedAt,requestId:crypto.randomUUID(),...selection};
    // While an outcome is unknown, only retry this same exact operation.
    for(const field of form.querySelectorAll('fieldset'))field.disabled=true;
    cancel.disabled=true;save.disabled=true;lock(true);feedback.textContent='正在儲存修改…';
    try{
     const data=await request('frontdesk.booking.edit.save',editAttempt);
     if(token!==idToken||editVersion!==editEpoch||!editor.open)return;
     if(data?.changed===true||data?.changed===false){
      editAttempt=null;closeBookingEditor();
      const resultText=data.changed?'預約已修改，通知已排程。':'預約內容未變更，不會發送通知。';
      try{
       const allowed=await load();
       if(allowed&&token===idToken)status.textContent=resultText;
      }catch(error){
       if(error.denied)failure(error);
       else if(token===idToken)status.textContent=resultText+' 清單暫時無法更新，可重新整理。';
      }
     }else throw Object.assign(Error('無法確認結果，請重試相同操作。'),{uncertain:true});
    }catch(error){
     if(token!==idToken||editVersion!==editEpoch||lostEditAccess(error))return;
     if(error.denied){failure(error);return;}
     if(!error.uncertain){
      editAttempt=null;
      for(const field of form.querySelectorAll('fieldset'))field.disabled=false;
      if(error.code==='BOOKING_CONFLICT'){
       feedback.textContent='預約已被更新，請關閉並重新整理後再修改。';
       save.dataset.frontdeskLockPrevious='disabled';
      }else feedback.textContent=error.message;
      cancel.dataset.frontdeskLockPrevious='enabled';
     }else{
      feedback.textContent='尚未確認儲存結果，請重試相同操作。';
      save.textContent='重試相同操作';
     }
    }finally{save.dataset.frontdeskLockPrevious=save.dataset.frontdeskLockPrevious==='disabled'&&
     feedback.textContent.includes('重新整理後再修改')?'disabled':'enabled';lock(false);}
   };
   editor.append(form);title.focus({preventScroll:true});
  }catch(error){
   if(!editor.open||editVersion!==editEpoch||lostEditAccess(error))return;
   if(error.denied){failure(error);return;}
   feedback.textContent=error.message;if(!close.isConnected)editor.append(close);close.focus();
  }
 }
 function renderBookingPage(result){
  bookingConflictCadence=Object.hasOwn(result,'conflictCadence')?result.conflictCadence:frontdeskPolicy.conflictCadence;
  if(result.rejectionSettings&&Array.isArray(result.rejectionSettings.reasons)){
   rejectionSettings=result.rejectionSettings;
  }else{
   rejectionSettings={dropdownTitle:'請選擇拒絕原因',reasons:legacyRejectionReasons};
  }
  nextCursor=bookingId?null:result.nextCursor||null;
  renderBookings(result.bookings||[]);
  if(pages){
   const visible=pageCursors.length>1||Boolean(nextCursor);
   pages.hidden=!visible;
   previousPage.hidden=pageCursors.length===1;
   nextPage.hidden=!nextCursor;
   document.getElementById('frontdeskBookingPageNumber').textContent='第 '+pageCursors.length+' 頁';
  }
 }
 async function moveBookingPage(forward){
  if(bookingId||!idToken||scopeRefresh||busy||pending.size||!syncEnabled)return;
  if(forward?!nextCursor:pageCursors.length<2)return;
  const next=forward?[...pageCursors,nextCursor]:pageCursors.slice(0,-1);
  const cursor=next.at(-1),generation=++epoch;
  lock(true);
  const finish=window.AsyncActionFeedback?.begin('正在載入待審核預約…');
  try{
   const result=await readBookingPage(cursor);
   if(generation!==epoch||!idToken||!syncEnabled)return;
   pageCursors=next;
   renderBookingPage(result);
  }catch(error){
   if(generation===epoch)failure(error);
  }finally{
   finish?.();lock(false);
  }
 }
 if(previousPage)previousPage.onclick=()=>void moveBookingPage(false);
 if(nextPage)nextPage.onclick=()=>void moveBookingPage(true);

 function renderBookings(bookings){
  list.replaceChildren();
  const summary=document.getElementById('bookingSummary');
  if(summary)summary.textContent=bookings.length?`${pageCursors.length>1||nextCursor?'本頁':'共'} ${bookings.length} 筆預約，請依狀態處理。`:'目前沒有需要處理的預約';
  if(!bookings.length){
   const empty=node('div');empty.className='frontdesk-empty';
   empty.append(node('h3',bookingView==='confirmed'?'目前沒有尚未開始的已確認預約':'目前沒有'+(window.FrontdeskTechnicianTabs?.emptyLabel(bookingView)||'待處理')+'的預約'),node('p',bookingView==='confirmed'?'完成預約確認後，可在這裡修改技師和服務項目。':bookingView==='modification'?'會員送出的待審核改單會顯示在這裡。':'新預約送達後會顯示在這裡。'));
   list.append(empty);return;
  }
  const labels={pending:'待確認',confirmed:'已確認',rejected:'已拒絕',cancelled:'已取消',completed:'已完成',no_show:'爽約'};
  for(const booking of bookings){
   const card=node('article');card.className='frontdesk-card';markBookingTone(card,booking);
   const heading=node('div');heading.className='frontdesk-card-heading';
   const times=node('div');
   const date=String(booking.bookingDate||booking.startAt||'').slice(0,10);
   const startTime=String(booking.startTime||String(booking.startAt||'').slice(11,16));
   const endTime=String(booking.endTime||String(booking.endAt||'').slice(11,16));
   const dateLabel=node('p','預約日期：'+(date||'待確認'));dateLabel.className='frontdesk-time';
   const timeLabel=node('p','預約時間：'+(startTime||'待確認')+(endTime?' – '+endTime:''));timeLabel.className='frontdesk-time';
   times.append(dateLabel,timeLabel);
   if(/^[0-9a-f]{10}$/.test(booking.bookingCode||'')){
    const code=node('p','預約識別碼：'+booking.bookingCode);code.className='frontdesk-code-label';times.append(code);
   }
   const badge=node('span',booking.cancellationPending?'取消待審核':labels[booking.status]||booking.status||'待確認');
   badge.className='frontdesk-badge';badge.dataset.status=booking.status||'pending';
   const kind=node('span',bookingReviewKind(booking)==='modification'?'修改預約':'新預約');
   kind.className='frontdesk-review-kind';kind.dataset.kind=bookingReviewKind(booking);
   heading.append(times,kind,badge);card.append(heading);
   card.append(node('h3','預約人：'+(booking.name||'未提供預約姓名')));
   const details=node('div');details.className='frontdesk-card-details';
   const phoneField=node('p'),phoneLabel=node('span','聯絡電話');
   const rawPhone=String(booking.phone||'').trim();
   const phone=window.BookingContactPhone?.format(rawPhone)??rawPhone;
   phoneLabel.className='frontdesk-field-label';phoneLabel.textContent='電話';phoneField.append(phoneLabel);
   const dial=window.BookingContactPhone?.dial?.(rawPhone);
   if(dial){
    const link=node('a',phone);link.href='tel:'+dial;link.setAttribute('aria-label','撥打 '+phone);phoneField.append(link);
   }else phoneField.append(node('span',phone||'未提供'));
   const peopleField=node('p'),peopleLabel=node('span','預約人數');peopleLabel.className='frontdesk-field-label';
   peopleField.append(peopleLabel,node('strong',String(booking.partySize||1)+' 位'));details.append(phoneField,peopleField);
   card.append(details);
   const serviceText=items=>(items||[]).map(item=>String(item.title||'未命名項目')+(Number(item.quantity)>1?' × '+String(item.quantity):'')).join('、')||'請至預約頁查看';
   const ordinal=n=>['第一','第二','第三','第四','第五','第六','第七','第八','第九','第十'][n-1]||'第 '+n;
   const participants=Array.isArray(booking.participants)?booking.participants:[];
   const people=participants.length?participants:[{position:1,services:booking.services||[],technician:booking.fallbackTechnician||'現場安排',note:''}];
   const participantGroup=node('div');participantGroup.className='frontdesk-participants';
   for(const [index,person] of people.entries()){
    const section=node('section');section.className='frontdesk-participant';
    const title=node('h4',ordinal(Number(person.position)||index+1)+'位預約'+(person.friendName?' · '+person.friendName:''));section.append(title);
    section.append(node('p','預約項目：'+serviceText(person.services)));
    section.append(node('p','預約技師：'+String(person.technician||'現場安排')));
    if(String(person.note||'').trim()){const note=node('p','個別備註：'+String(person.note).trim());note.className='frontdesk-note';section.append(note);}
    participantGroup.append(section);
   }
   card.append(participantGroup);
   if(booking.note&&!participants.some(p=>String(p.note||'').trim()===String(booking.note).trim())){
    const note=node('p','會員備註：'+booking.note);note.className='frontdesk-note';card.append(note);
   }
   if(String(booking.adminNote||'').trim()){
    const adminNote=node('p','管理端說明：'+String(booking.adminNote).trim());adminNote.className='frontdesk-note';card.append(adminNote);
   }
   const comparison=window.FrontdeskMemberEditComparison?.render(booking.memberEditComparison);
   if(comparison)card.append(comparison);
   if(booking.status==='pending'&&!booking.cancellationPending){
    const actions=node('div');actions.className='frontdesk-actions';
    for(const [next,label]of (bookingReviewKind(booking)==='modification'
     ?[['confirmed','確認修改預約'],['rejected','拒絕修改預約']]
     :[['confirmed','確認預約'],['rejected','拒絕預約']])){
     const retryConfirmation=next==='confirmed'&&pending.get(booking.id)?.status==='confirmed';
     const b=node('button',retryConfirmation?'重試相同操作':label);b.type='button';b.dataset.reviewAction=next;
     b.className=next==='confirmed'?'frontdesk-primary':'frontdesk-danger';
     b.onclick=()=>{if(next==='rejected'){const existing=pending.get(booking.id);if(existing&&existing.status!=='rejected'){status.textContent='前次操作結果尚未確認，請先重試相同操作。';return;}openRejectionDialog(booking,b);}else if(confirmFrontdeskReview(booking,'confirmed'))void review(booking,next,b);};actions.append(b);
    }
    card.append(actions);
   }else if(booking.cancellationPending){
    const hint=node('p','取消申請待審核，請交由商家管理員處理。');hint.className='frontdesk-cancellation';card.append(hint);
   }
   if(bookingViews.edit&&editor&&['pending','confirmed'].includes(booking.status)&&!booking.cancellationPending){
    if(booking.editUnavailableReason){
     const hint=node('p',window.FrontdeskBookingEditForm.unavailableMessage(booking.editUnavailableReason));
     hint.className='frontdesk-note';hint.dataset.bookingEdit='';card.append(hint);
    }else if((booking.participants||[]).length){
     const edit=node('button','修改預約');edit.type='button';edit.className='frontdesk-refresh';
     edit.dataset.bookingEdit='';
     edit.addEventListener('click',()=>void openBookingEditor(booking,edit));card.append(edit);
    }
   }
   list.append(card);
  }
 }


 function renderConflictHistory(records){
  const panel=document.getElementById('frontdeskConflictHistory'),items=panel?.querySelector('[data-frontdesk-history-items]');
  if(!items)return;
  items.replaceChildren();
  // A LINE booking deep link is single-order context, never a staff-wide history view.
  const visible=records.filter(record=>String(record?.booking?.id||'').toLowerCase()===bookingId.toLowerCase());
  if(!visible.length){items.append(node('p','這筆預約尚無衝突處理紀錄。'));return;}
  for(const record of visible){
   const original=record.booking,replacement=record.phoneBooking;
   const card=node('article');card.className='frontdesk-history-pair';
   const isAdminReview=record.actorRole==='admin';
   card.append(node('h3',isAdminReview?'管理端拒絕預約・衝突處理紀錄':'衝突預約處理紀錄'),node('p','處理時間：'+(record.actionAt?new Date(record.actionAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'—')));
   const details=(booking,label,isReplacement)=>{
    const group=node('section');group.className='frontdesk-history-booking';
    group.append(node('h4',label));
    if(!booking){group.append(node('p','預約資料已不存在，請聯絡管理員查看稽核紀錄。'));return group;}
    markBookingTone(group,booking);
    const date=String(booking.bookingDate||booking.startAt||'').slice(0,10);
    const time=String(booking.startTime||String(booking.startAt||'').slice(11,16)).slice(0,5);
    const end=String(booking.endTime||String(booking.endAt||'').slice(11,16)).slice(0,5);
    const mins=Number(booking.totalDurationMinutes);
    group.append(node('p','預約日期：'+(date||'—')),node('p','預約時間：'+(time||'—')+' – '+(end||'—')));
    if(Number.isInteger(mins)&&mins>0)group.append(node('p','總時長：'+mins+' 分鐘'));
    group.append(node('p','狀態：'+({pending:'待確認',confirmed:'已確認',rejected:'已拒絕',cancelled:'已取消',no_show:'爽約'}[booking.status]||booking.status||'—')));
    if(isReplacement){group.append(node('p','預約人：櫃檯人員預約'),node('p',isAdminReview?'預約來源：管理端（現場／電話預約）':'預約來源：櫃檯人員（現場／電話預約）'));}
    else{
     group.append(node('p','預約人：'+(booking.name||'—')),node('p','電話：'+((window.BookingContactPhone?.format(booking.phone) ?? booking.phone) || '—')),node('p','預約人數：'+(booking.partySize||1)+' 位'));
     for(const person of (Array.isArray(booking.participants)?booking.participants:[])){
      const services=(person.services||[]).map(i=>i.title+(Number(i.quantity)>1?' × '+i.quantity:'')).join('、');
      group.append(node('p','第 '+(Number(person.position)||1)+' 位：'+(services||'無服務項目')+'／'+(person.technician||'現場安排')));
     }
    }
    return group;
   };
   card.append(details(original,'原預約資料',false),details(replacement,isAdminReview?'管理端修改後的預約資料':'櫃檯新增的衝突預約',true));
   items.append(card);
  }
 }
 async function loadConflictHistory(manual=false){
  const panel=document.getElementById('frontdeskConflictHistory');
  if(!bookingId||!panel||panel.hidden||!idToken)return;
  const finishFeedback=manual?window.AsyncActionFeedback?.begin('正在載入衝突預約處理紀錄…'):null;
  const message=panel.querySelector('[data-frontdesk-history-status]'),generation=++historyEpoch;
  panel.querySelector('[data-frontdesk-history-items]')?.replaceChildren();
  if(message)message.textContent='正在取得衝突預約處理紀錄…';
  try{
   const result=await request('frontdesk.history',{bookingId});
   if(generation!==historyEpoch||panel.hidden)return;
   renderConflictHistory(Array.isArray(result.items)?result.items:[]);
   if(message)message.textContent='僅顯示本筆預約的衝突處理資料（預約資料為目前狀態）。';
  }catch(error){if(generation!==historyEpoch)return;if(error.denied){failure(error);return;}if(message)message.textContent=error.message||'無法載入衝突預約紀錄。';}finally{finishFeedback?.();}
 }
 document.getElementById('frontdeskHistoryRefresh')?.addEventListener('click',()=>void loadConflictHistory(true));

 // Reconcile through the existing LINE-authenticated API. No booking data is
 // ever read directly from a publicly subscribed Realtime channel.
 const canSync=()=>syncEnabled&&!scopeRefresh&&idToken&&document.visibilityState!=='hidden'&&navigator.onLine!==false;
 function stopSync(){
  tabAlert?.clear();
  scopeRefresh=null;
  syncEnabled=false;syncGeneration++;syncSessionGeneration++;syncRevision=null;syncQueued=false;
  syncBookingPicker();
  if(syncTimer!==null){clearTimeout(syncTimer);syncTimer=null;}
 }
 function suspendSync(){
  syncGeneration++;
  if(syncTimer!==null){clearTimeout(syncTimer);syncTimer=null;}
 }
 function resumeSync(){
  if(!canSync())return;
  if(syncInFlight){
   if(syncPendingGeneration!==syncGeneration||syncRefreshing)syncQueued=true;
   return;
  }
  scheduleSync(0);
 }
 function scheduleSync(delay=3000){
  if(syncTimer!==null){clearTimeout(syncTimer);syncTimer=null;}
  if(!canSync())return;
  // timer-policy: recovery; reason=private tenant authorization requires authenticated revision checks; cleanup=stopSync; test=frontdesk_live_sync.test.js
  syncTimer=setTimeout(()=>{syncTimer=null;void probeSync();},delay);
 }
 function startSync(){
  if(syncEnabled)return;
  syncEnabled=true;syncRevision=null;syncFailures=0;syncGeneration++;syncBookingPicker();scheduleSync(0);
 }
 async function probeSync(){
  if(!canSync())return;
  if(syncInFlight||busy||pending.size){scheduleSync(3000);return;}
  const generation=syncGeneration,sessionGeneration=syncSessionGeneration,token=idToken;
  syncInFlight=true;syncPendingGeneration=generation;syncQueued=false;
  try{
   const result=await request('frontdesk.sync.status');
   if(generation!==syncGeneration||!canSync()||busy||pending.size)return;
   if(acceptBookingViewFlags(result?.bookingViews))return;
   const revision=result?.revision;
   if(typeof revision!=='string'||!/^[0-9]+$/.test(revision))throw Error('無法確認預約資料版本。');
   if(syncRevision!==revision){
    // Only accept the revision after all authorized booking reads succeed.
    // Store and target are fixed for this document. Only the typed codes can
    // survive a same-session refresh, never the scan or a confirmed result.
    const reviewer=verifiedStaffId;
    const draft=reviewer&&codeForm&&!codeForm.hidden&&!codeDone&&(!codeSelection||codeDialog.open)
     ?codeField.value:'';
    syncRefreshing=true;syncBookingPicker();
    if(!codeDone)resetCodeSearch();
    const reloaded=await load({expectedSyncGeneration:generation});
    if(reloaded&&generation===syncGeneration&&canSync()){
     syncRevision=revision;
     if(draft&&token===idToken&&reviewer===verifiedStaffId&&!codeForm.hidden&&!codeField.value){
      codeField.value=draft;
      document.getElementById('frontdeskCodeHint').textContent='預約清單已更新，請重新搜尋識別碼。';
     }
    }
   }
   syncFailures=0;
  }catch(error){
   if(sessionGeneration!==syncSessionGeneration||token!==idToken||!syncEnabled)return;
   if(error.denied||['FRONTDESK_REVIEW_REQUIRED','FRONTDESK_AUTH_INVALID'].includes(error.code)){
    void reconcileReviewDenial(error);return;
   }
   if(generation!==syncGeneration)return;
   syncFailures++;
   status.textContent='同步暫時中斷，恢復連線後會自動更新；也可手動重新整理。';
  }finally{
   syncInFlight=false;
   if(syncRefreshing){syncRefreshing=false;syncBookingPicker();}
   if(canSync()){
    const recover=syncQueued||generation!==syncGeneration;syncQueued=false;
    scheduleSync(recover?0:syncFailures?Math.min(30000,3000*2**Math.min(syncFailures,3)):3000);
   }
  }
 }

 // The rejection dialog is scoped to a single booking. A walk-in replacement is
 // committed with the rejection in one server transaction, never in two writes.
 function openRejectionDialog(booking,trigger){
  if(document.querySelector('[data-frontdesk-rejection-dialog]'))return;
  const frozen=pending.get(booking.id);
  const policy=rejectionSettingsFor(booking);
  const rejectionReasonById=id=>policy.reasons.find(item=>item.id===id);
  const overlay=node('div');overlay.className='frontdesk-modal-backdrop';overlay.dataset.frontdeskRejectionDialog='true';
  const dialog=node('section');dialog.className='frontdesk-rejection-modal';
  dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
  const heading=node('h2',bookingReviewKind(booking)==='modification'?'拒絕修改預約':'拒絕預約');heading.id='frontdesk-rejection-heading';dialog.setAttribute('aria-labelledby',heading.id);
  const help=node('p','請先選擇拒絕原因，再確認送出。');
  const form=node('form');form.noValidate=true;form.className='frontdesk-rejection-form';
  const reasonField=node('label',String(policy.dropdownTitle||'請選擇拒絕原因')),reason=node('select');reason.required=true;
  reason.setAttribute('aria-label','選擇拒絕預約原因');
  const options=[{id:'',label:policy.reasons.length?'請選擇拒絕原因':'目前沒有可使用的拒絕原因'},...policy.reasons];
  if(frozen?.rejectionReason&&!options.some(item=>item.id===frozen.rejectionReason))options.push({id:frozen.rejectionReason,label:frozen.rejectionReasonLabel||'歷史拒絕原因'});
  for(const item of options){
   const option=node('option',item.label);option.value=item.id;reason.append(option);
  }
  reasonField.append(reason);
  const vacationPanel=node('fieldset');vacationPanel.className='frontdesk-vacation-technicians';vacationPanel.hidden=true;
  vacationPanel.append(node('legend','選擇休假的技師（可多選）'));
  const vacationHint=node('p','僅列出這筆預約實際指派的技師，活動專屬技師不列入；至少勾選一位。');
  const vacationList=node('div');vacationList.className='frontdesk-vacation-options';
  vacationPanel.append(vacationHint,vacationList);
  const bookedVacationTechnicians=Array.isArray(booking.vacationTechnicians)?booking.vacationTechnicians.filter(item=>item&&typeof item.id==='string'&&typeof item.name==='string'):[];
  const vacationBoxes=new Map();
  const selectedVacationIds=()=>[...vacationBoxes].filter(([,input])=>input.checked).map(([id])=>id);
  const memberPreview=node('section');memberPreview.className='frontdesk-rejection-member-preview';memberPreview.hidden=true;
  memberPreview.append(node('strong','會員端拒絕說明預覽'));
  const memberPreviewText=node('p');
  memberPreview.append(memberPreviewText);
  const phonePanel=node('section');phonePanel.className='frontdesk-phone-settings';phonePanel.dataset.phoneRegistration='true';phonePanel.hidden=true;
  const title=node('h3','登記電話／現場預約');
  const hint=node('p','同一筆操作會拒絕原預約、登記並直接確認現場預約，無須等待管理員審核。');
  const bookingDate=String(booking.bookingDate||booking.startAt||'').slice(0,10);
  const dateLabel=node('div');dateLabel.className='frontdesk-phone-date';
  dateLabel.append(node('span','預約日期（原訂單）'),node('strong',bookingDate||'無法取得原預約日期'));
  const originalTime=String(booking.startTime||String(booking.startAt||'').slice(11,16)).slice(0,5);
  const originalEnd=String(booking.endTime||String(booking.endAt||'').slice(11,16)).slice(0,5);
  const originalDuration=Number(booking.totalDurationMinutes)||Math.round((Date.parse(booking.endAt)-Date.parse(booking.startAt))/60000);
  const original=node('section');original.className='frontdesk-original-booking';markBookingTone(original,booking);
  original.append(node('h3','原預約資料'));
  if(original.dataset.bookingTone==='pending')original.append(node('strong','狀態：待確認'));
  original.append(node('p','預約日期：'+(bookingDate||'—')),
    node('p','原預約時間：'+(originalTime||'—')+' – '+(originalEnd||'—')),
    node('p','原預約總時長：'+(Number.isFinite(originalDuration)&&originalDuration>0?originalDuration+' 分鐘':'未提供')));
  const cadenceApi=window.FrontdeskConflictCadence;
  const cadence=cadenceApi.effective({conflictCadence:bookingConflictCadence});
  const timeLabel=node('label','衝突預約時間（每 '+cadence.startStep+' 分鐘）'),time=node('select');time.required=true;
  time.setAttribute('aria-label','衝突預約時間');
  const durationLabel=node('label','衝突預約總時長（每次加 '+cadence.durationStep+' 分鐘）'),duration=node('select');duration.required=true;
  duration.setAttribute('aria-label','衝突預約總時長');
  for(const m of cadenceApi.durations(cadence)){const opt=node('option',m+' 分鐘');opt.value=String(m);duration.append(opt);}
  const recommendedDuration=Number.isInteger(originalDuration)?originalDuration:60;
  duration.value=Array.from(duration.options).some(x=>Number(x.value)===recommendedDuration)?String(recommendedDuration):(duration.options[0]?.value||'');
  timeLabel.append(time);durationLabel.append(duration);
  const toMinutes=value=>/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3,5)):null;
  // Stored startAt carries the canonical calendar day for overnight shifts.
  // BookingDate is the merchant business day; they can differ after midnight.
  const dayNumber=value=>{
   if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))return null;
   const parsed=Date.parse(value+'T00:00:00Z');
   return Number.isFinite(parsed)?Math.floor(parsed/86400000):null;
  };
  const bookingDay=dayNumber(String(booking.bookingDate||'').slice(0,10));
  const startDay=dayNumber(String(booking.startAt||'').slice(0,10));
  const dayOffset=bookingDay!==null&&startDay!==null?Math.max(0,Math.min(1,startDay-bookingDay)):0;
  const startClockMin=toMinutes(originalTime),originalClockEnd=toMinutes(originalEnd);
  const originalStartMin=startClockMin===null?null:startClockMin+dayOffset*1440;
  const originalEndMin=Number.isFinite(originalDuration)&&originalDuration>0&&originalStartMin!==null
   ?originalStartMin+originalDuration
   :originalStartMin!==null&&originalClockEnd!==null
    ?dayOffset*1440+originalClockEnd+(originalClockEnd<=startClockMin?1440:0):null;
  // Only offer clock starts inside the original appointment, including its
  // exact ending minute. An adjacent on-site reservation counts as conflict.
  for(const value of cadenceApi.starts(originalStartMin,originalEndMin,cadence)){
   const opt=node('option',value);opt.value=value;time.append(opt);
  }
  time.value=time.options[0]?.value||'';
  // BookingDate is the merchant business day; try the next calendar-day
  // occurrence too when the original appointment crosses midnight.
  const hasConflict=()=>{
   const candidateClock=toMinutes(time.value),minutes=Number(duration.value);
   return originalStartMin!==null&&originalEndMin!==null&&originalEndMin>=originalStartMin
    &&candidateClock!==null&&Number.isInteger(minutes)&&minutes>0
    &&[candidateClock,candidateClock+1440].some(candidateStart=>
      candidateStart>=originalStartMin&&candidateStart<=originalEndMin);
  };
  const guidance=node('p','開始時間只顯示原預約區間內符合設定間隔的選項；原結束時間落在刻度上才可選；前後預約相接也算衝突。服務總時長另行選擇。');
  phonePanel.append(title,hint,dateLabel,guidance,timeLabel,durationLabel);
  const feedback=node('p');feedback.className='frontdesk-phone-message';feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
  const footer=node('div');footer.className='frontdesk-modal-actions';
  const cancel=node('button','取消');cancel.type='button';cancel.className='frontdesk-modal-cancel';
  const submit=node('button',bookingReviewKind(booking)==='modification'?'確認拒絕修改預約':'確認拒絕預約');submit.type='submit';submit.className='frontdesk-danger';submit.disabled=true;
  footer.append(cancel,submit);form.append(reasonField,vacationPanel,memberPreview,phonePanel,feedback,footer);
  dialog.append(heading,help,original,form);overlay.append(dialog);document.body.append(overlay);
  const close=(force=false,restoreFocus=true)=>{
   if(busy&&!force||!overlay.isConnected)return;
   document.removeEventListener('keydown',keyHandler);overlay.remove();closeRejectionDialog=null;
   if(restoreFocus)(trigger.isConnected?trigger:refresh).focus();
  };
  const keyHandler=event=>{
   if(!overlay.isConnected)return;
   if(event.key==='Escape'){event.preventDefault();close();return;}
   if(event.key!=='Tab')return;
   const enabled=Array.from(dialog.querySelectorAll('select,input,button')).filter(x=>!x.disabled&&!x.closest('[hidden]'));
   if(!enabled.length)return;
   if(event.shiftKey&&document.activeElement===enabled[0]){event.preventDefault();enabled[enabled.length-1].focus();}
   else if(!event.shiftKey&&document.activeElement===enabled[enabled.length-1]){event.preventDefault();enabled[0].focus();}
  };
  closeRejectionDialog=close;
  document.addEventListener('keydown',keyHandler);
  cancel.onclick=()=>close();overlay.onclick=event=>{if(event.target===overlay)close();};
  const validTime=()=>Array.from(time.options).some(option=>option.value===time.value);
  const validDuration=()=>Array.from(duration.options).some(option=>option.value===duration.value);
  const requiresConflictTime=()=>rejectionReasonById(reason.value)?.requiresConflictTime===true||
   (frozen?.rejectionReason===reason.value&&Boolean(frozen.phoneRequestId));
  const updateSubmit=()=>{
   const phone=requiresConflictTime();
   submit.textContent=frozen?'重試相同操作':phone?'確認拒絕並登記現場預約':bookingReviewKind(booking)==='modification'?'確認拒絕修改預約':'確認拒絕預約';
   const validPhone=bookingDate&&validTime()&&validDuration();
   const overlaps=phone&&validPhone&&hasConflict();
   const policy=rejectionReasonById(reason.value);
   const vacationRequired=policy?.hasVacationTechnicians===true;
   const hasVacation=selectedVacationIds().length>0;
   submit.disabled=!reason.value||(phone&&(!validPhone||!overlaps))||
     (!frozen&&vacationRequired&&!hasVacation);
   if(phone&&validPhone&&!overlaps){
    feedback.textContent='請選擇原預約時間區間內的開始時間（須符合櫃檯設定的時間間隔）。';
   }else if(!frozen)feedback.textContent='';
  };
  const updatePreview=()=>{
   const selected=rejectionReasonById(reason.value)||
    (reason.value===frozen?.rejectionReason?policy.reasons.find(item=>item.id===reason.value):null);
   memberPreview.hidden=!selected;
   const base=String(selected?.memberDescription||selected?.label||'').trim();
   const names=selectedVacationIds().map(id=>bookedVacationTechnicians.find(item=>item.id===id)?.name||'原選擇技師');
   const vacation=selected?.hasVacationTechnicians===true||
    (frozen?.rejectionReason===reason.value&&Array.isArray(frozen.vacationTechnicianIds)&&frozen.vacationTechnicianIds.length>0);
   // This is only a preview. The authorized rejection RPC reads booking
   // date/time and technician names from the database for the saved snapshot.
   const bookingTime=bookingDate&&originalTime?bookingDate.replace(/-/g,'/')+' '+originalTime:'';
   const message=vacation?(bookingTime&&names.length
    ?'目前預約時間：'+bookingTime+'，'+names.join('、')+' 技師休假。'
    :'請勾選休假技師並確認原預約時間。'):base;
   memberPreviewText.textContent=message;
   updateSubmit();
   if(vacation&&names.length&&(!bookingTime||Array.from(message).length>400)){
    submit.disabled=true;
    feedback.textContent=!bookingTime?'無法取得原預約時間，請重新整理預約資料。':'拒絕說明超過 400 字，請減少勾選技師。';
   }
  };
  const updateReason=()=>{
   const selected=rejectionReasonById(reason.value)||
    (reason.value===frozen?.rejectionReason?policy.reasons.find(item=>item.id===reason.value):null);
   const hasVacation=selected?.hasVacationTechnicians===true||
    (frozen?.rejectionReason===reason.value&&Array.isArray(frozen.vacationTechnicianIds)&&frozen.vacationTechnicianIds.length>0);
   vacationPanel.hidden=!hasVacation;
   vacationList.replaceChildren();
   vacationBoxes.clear();
   if(hasVacation){
    const known=bookedVacationTechnicians.slice();
    for(const id of frozen?.vacationTechnicianIds||[]){
     if(!known.some(item=>item.id===id))known.push({id,name:'原選擇技師（名單已更新）'});
    }
    if(!known.length)vacationList.append(node('p','本筆預約沒有可選擇的非活動專屬技師。請確認預約中的技師分配。'));
    for(const technician of known){
     const option=node('label');option.className='frontdesk-vacation-option';
     const input=node('input');input.type='checkbox';input.value=technician.id;input.name='vacationTechnicianIds';
     input.disabled=Boolean(frozen);
     input.checked=Boolean(frozen?.vacationTechnicianIds?.includes(technician.id));
     input.addEventListener('change',()=>{
      if(selectedVacationIds().length>10){input.checked=false;feedback.textContent='最多可勾選 10 位休假技師。';}
      else feedback.textContent='';
      updatePreview();
     });
     vacationBoxes.set(technician.id,input);
     option.append(input,node('span',String(technician.name||'未命名技師')));
     vacationList.append(option);
    }
   }
   phonePanel.hidden=!requiresConflictTime();
   if(phonePanel.hidden&&!frozen)feedback.textContent='';
   updatePreview();
  };
  reason.onchange=updateReason;time.onchange=updateSubmit;duration.onchange=updateSubmit;
  if(frozen?.status==='rejected'){
   reason.value=frozen.rejectionReason||'';reason.disabled=true;
   if(frozen.phoneRequestId){if(!Array.from(time.options).some(option=>option.value===frozen.startTime)){const opt=node('option',frozen.startTime);opt.value=frozen.startTime;time.append(opt);}time.value=frozen.startTime||time.value;time.disabled=true;const frozenMinutes=String(frozen.totalDurationMinutes||duration.value);if(!Array.from(duration.options).some(option=>option.value===frozenMinutes)){const opt=node('option',frozenMinutes+' 分鐘');opt.value=frozenMinutes;duration.append(opt);}duration.value=frozenMinutes;duration.disabled=true;}
   feedback.textContent='上次結果尚未確認，僅能重試相同內容。';
  }
  form.onsubmit=event=>{
   event.preventDefault();if(busy)return;
   if(!reason.value){feedback.textContent='請選擇拒絕原因。';reason.focus();return;}
   const phone=requiresConflictTime();
   const policy=rejectionReasonById(reason.value);
   const vacationIds=policy?.hasVacationTechnicians===true?selectedVacationIds():null;
   if(!frozen&&vacationIds&&!vacationIds.length){
    feedback.textContent='請至少勾選一位休假技師。';return;
   }
   if(phone&&(!validDuration()||!validTime()||!bookingDate)){
   feedback.textContent='請選擇原預約區間內的衝突開始時間與符合櫃檯設定的服務總時長。';return;
  }
  if(phone&&!hasConflict()){
   feedback.textContent='請選擇原預約時間區間內的開始時間（須符合櫃檯設定的時間間隔）。';return;
  }
  const detail=phone?{startTime:time.value,totalDurationMinutes:Number(duration.value)}:null;
   const names=vacationIds?.map(id=>bookedVacationTechnicians.find(item=>item.id===id)?.name||'技師').join('、');
   const label=reason.options[reason.selectedIndex]?.textContent||reason.value;
   if(!frozen&&!confirmFrontdeskReview(booking,'rejected',label+(names?'；休假技師：'+names:''),detail))return;
   void review(booking,'rejected',submit,reason.value,detail,()=>close(true),vacationIds);
  };
  updateReason();reason.focus();
 }
 // LIFF sends only to the current chat. Staff must open this entry in their
 // merchant OA one-on-one chat; the chat identifier is not exposed by LINE.
 function frontdeskApplicationText(){
  const store=String(document.getElementById('businessName')?.textContent||'商家')
   .replace(/[\r\n\t\u0000-\u001f]/g,' ').trim().slice(0,80);
  return ['【櫃檯人員權限申請】','商家：'+store,'狀態：等待商家管理員審核',
   '我已送出櫃檯使用權限申請，請協助審核。'].join('\n');
 }
 async function sendFrontdeskApplicationFromCurrentChat(person){
  if(['default','borrowed'].includes(frontdeskPolicy?.notificationSource))return 'default-notification-only';
  if(person?.status!=='pending'||!/^@[A-Za-z0-9._-]{3,40}$/.test(String(frontdeskPolicy?.oaId||'')))return 'unavailable';
  const sdk=window.liff;
  if(!sdk?.isInClient?.()||typeof sdk.getContext!=='function'||typeof sdk.sendMessages!=='function')return 'unavailable';
  let context;
  try{context=sdk.getContext();}catch{return 'unavailable';}
  if(context?.type!=='utou'||!Array.isArray(context.scope)||!context.scope.includes('chat_message.write'))return 'unavailable';
  try{
   const permission=await sdk.permission?.query?.('chat_message.write');
   if(permission?.state!=='granted')return 'permission_required';
   await sdk.sendMessages([{type:'text',text:frontdeskApplicationText()}]);
   return 'sent';
  }catch{return 'failed';}
 }
 const accountDisclosureKey='frontdesk.account.disclosure';
 function bindAccountDisclosure(details,staffId){
  if(!staffId)return;
  const scope=JSON.stringify([business,staffId]);
  let saved=null;
  try{saved=JSON.parse(sessionStorage.getItem(accountDisclosureKey));}catch{}
  details.open=saved?.scope!==scope||saved.open!==false;
  const remember=open=>{
   if(!details.isConnected)return;
   try{sessionStorage.setItem(accountDisclosureKey,JSON.stringify({scope,open}));}catch{}
  };
  remember(details.open);
  // Activation must save in the same task; a queued toggle can be lost on reload.
  // Native summary activation also dispatches click for Enter and Space.
  details.querySelector('summary').addEventListener('click',event=>{
   if(event.defaultPrevented)return;
   event.preventDefault();
   details.open=!details.open;
   remember(details.open);
  });
  details.addEventListener('toggle',()=>remember(details.open));
 }
 function renderNoticeVerificationHelp(){
  account.append(node('p','請加入目前的櫃檯通知官方帳號好友，再驗證通知。櫃檯 LINE Login 與官方帳號須位於同一個 LINE Provider。'));
  if(frontdeskPolicy?.notificationReady!==false&&/^@[A-Za-z0-9._-]{3,40}$/.test(String(frontdeskPolicy?.oaId||''))){
   const link=node('a','加入目前的通知官方帳號');
   link.href='https://line.me/R/ti/p/'+encodeURIComponent(frontdeskPolicy.oaId);
   link.rel='noopener noreferrer';link.target='_blank';account.append(link);
  }
 }
 function renderVerifyNoticeButton(){
  if(frontdeskPolicy?.notificationReady===false)return;
  const b=node('button','驗證預約通知帳號');b.type='button';b.className='frontdesk-primary';
  b.onclick=async()=>{
   if(busy)return;lock(true);
   const finishFeedback=window.AsyncActionFeedback?.begin('正在驗證通知官方帳號…');
   try{await request('frontdesk.apply');await load();status.textContent='已驗證通知官方帳號。';}
   catch(error){failure(error);}
   finally{finishFeedback?.();lock(false);}
  };
  account.append(b);
 }
 function openTechnicianStore(entry){
  const url=new URL(location.href);
  url.searchParams.delete('liff.state');url.searchParams.delete('bookingId');
  url.searchParams.set('business',business);
  if(entry.business!==business)url.searchParams.set('targetBusiness',entry.business);else url.searchParams.delete('targetBusiness');
  url.searchParams.set('technician',entry.technicianId||'unassigned');
  location.assign(url);
 }
 async function loadTechnicianWorkspace(stale,initialStores,authority){
  let shared=Array.isArray(initialStores)?initialStores:[];
  if(targetBusiness&&!Array.isArray(initialStores))shared=(await request('frontdesk.source.stores'))?.stores||[];
  if(stale())return {};
  const activeStore=targetBusiness||business;
  const currentStore=shared.find(x=>x.business===targetBusiness);
  if(targetBusiness&&!currentStore)throw Object.assign(Error('這個商家目前未開放給此共用櫃檯。'),{denied:true});
  if(!technicianWorkspace||!techNav){
   setBookingViews(authority,currentStore?.bookingViews);clearWorkspaceTabs();
   return {adoptedName:currentStore?.name};
  }
  const rosterResults=await Promise.allSettled([business,...shared.map(x=>x.business)].map(slug=>
   request('frontdesk.booking.technicians',{targetBusiness:slug===business?null:slug})));
  if(stale())return {};
  const rosters=rosterResults.filter(x=>x.status==='fulfilled').map(x=>x.value);
  const ownRoster=rosters.find(x=>x?.business===business);
  const label={adoptedName:currentStore?.name,sourceName:!targetBusiness&&typeof ownRoster?.sourceStoreDisplayName==='string'?ownRoster.sourceStoreDisplayName:''};
  const activeRoster=rosters.find(x=>x?.business===activeStore);
  if(!activeRoster)throw Object.assign(Error('目前無法確認此商家的技師分頁。'),{denied:true});
  setBookingViews(authority,activeRoster.bookingViews);
  const tabs=window.FrontdeskTechnicianTabs;
  const selected=activeRoster.technicians.find(x=>x.technicianId===activeTech?.technicianId)||
   activeRoster.technicians.find(x=>(x.technicianId||'unassigned')===fromLink)||
   tabs.ordered(activeRoster)[0];
  if(!selected)return label;
  const last=activeTech?.technicianId;
  activeTech={...selected,business:activeStore,key:window.FrontdeskTechnicianTabs.key(activeStore,selected.technicianId)};
  const firstAllowedView=entry=>{
   const preferred=tabs.firstView(entry);
   return canOpenBookingView(preferred)?preferred:'new';
  };
  if(last!==activeTech.technicianId){pageCursors=[null];nextCursor=null;bookingView=firstAllowedView(activeTech);paintBookingView();}
  const onSelect=async entry=>{
   if(scopeRefresh||busy||pending.size||editAttempt)return;
   if(bookingId||entry.business!==activeStore){openTechnicianStore(entry);return;}
   if(entry.key===activeTech?.key)return;
   activeTech=entry;closeBookingEditor(true);clearPrivateHistory();list.replaceChildren();
   pageCursors=[null];nextCursor=null;bookingView=firstAllowedView(entry);paintBookingView();
   lock(true);
   try{await load();techNav.querySelector('[data-technician-key="'+entry.key+'"]')?.focus({preventScroll:true});}
   catch(error){failure(error);}
   finally{lock(false);}
  };
  tabs.render(techNav,rosters,{merchantHost:merchantNav,home:business,activeBusiness:activeStore,
   selected:bookingId?null:activeTech.key,onSelect,onStore:store=>{
    if(scopeRefresh||busy||pending.size||editAttempt||(!bookingId&&store.business===activeStore))return;
    const first=tabs.ordered(store)[0];
    if(first)openTechnicianStore({...first,business:store.business});
   }});
  const heading=toolbar?.querySelector('h2');
  if(heading)heading.textContent=bookingId?'本筆預約':activeTech.name+'｜預約';
  return label;
 }
 function pendingRedirectUrl(value){
  if(typeof value!=='string'||value.length>2048||!/^https:\/\//i.test(value)||/[\s\\]/u.test(value))return null;
  try{
   const url=new URL(value);
   if(url.protocol!=='https:'||!url.hostname.includes('.')||url.username||url.password||
      (url.origin===location.origin&&/^\/frontdesk(?:-shared)?(?:\/|$)/i.test(url.pathname))||
      ((url.hostname==='liff.line.me'||url.hostname==='line.me')&&
       url.pathname.split('/').includes(frontdeskPolicy?.liffId)))return null;
   return url.href;
  }catch{return null;}
 }
 async function load({expectedSyncGeneration,syncLineName=false,applyOnEntry=false,verifiedNotifyState=null}={}){
  const generation=++epoch;
  const stale=()=>generation!==epoch||(expectedSyncGeneration!==undefined&&expectedSyncGeneration!==syncGeneration);
  let data=verifiedNotifyState??await request('frontdesk.bootstrap',{syncLineName,includeSharedStores:true});if(stale())return false;
  let applicationError=null;
  if(applyOnEntry&&!data.staff&&!data.deskVisit&&frontdeskPolicy?.notificationReady!==false){
   status.textContent='正在送出櫃檯資格申請…';
   try{
    await request('frontdesk.apply',{},true);
    if(stale())return false;
    // Reread the confirmed state and redirect setting; the application commits separately.
    data=await request('frontdesk.bootstrap',{syncLineName:false,includeSharedStores:true});
    if(stale())return false;
    if(!data.staff)applicationError=Error('尚未確認送審結果，請重新整理再試。');
   }catch(error){
    if(stale())return false;
    if(error.denied)throw error;
    applicationError=error;
   }
  }
  if(data.notificationRoute)frontdeskPolicy={...frontdeskPolicy,...data.notificationRoute};
  account.replaceChildren();list.replaceChildren();showBookingToolbar(false);
  const history=document.getElementById('frontdeskConflictHistory');
  const person=data.staff;
  if(!person||person.status!=='approved'||person.permissionMode!=='review'||person.id!==verifiedStaffId)resetCodeSearch();
  if(frontdeskPolicy.idlePolicyVersion===3&&!routedSelected&&person?.status==='approved'&&person.permissionMode==='review'){
   await request('frontdesk.idle',{idleSelect:true});if(stale())return false;routedSelected=true;
  }
  const staffId=person?.id||null;
  if(pendingAfterIdle&&(!staffId||staffId!==verifiedStaffId||person.status!=='approved'||person.permissionMode!=='review')){
   pending.clear();pendingAfterIdle=false;
  }
  verifiedStaffId=staffId;
  if(person?.status!=='approved'||!staffId){
   try{sessionStorage.removeItem(accountDisclosureKey);}catch{}
  }
  // Authorized booking sync is not a logout: keep already loaded history visible.
  // Permission downgrade is a privacy boundary and always purges history.
  if(!person||person.status!=='approved'||person.permissionMode!=='review'){
   closeBookingEditor(true);closeRejectionDialog?.(true,false);clearPrivateHistory();pageCursors=[null];nextCursor=null;
   clearWorkspaceTabs();
  }
   if(!person||person.status!=='approved'||person.permissionMode!=='review')stopSync();
  if(person?.status!=='approved'){
   const redirect=pendingRedirectUrl(data.pendingRedirectUrl);
   if(redirect){
    pending.clear();pendingAfterIdle=false;
    status.textContent='正在開啟商家指定頁面…';
    location.replace(redirect);
    return false;
   }
  }
  if(!person){
   showProgress(1);
   account.append(node('h2','申請櫃檯人員資格'));
   renderNoticeVerificationHelp();
   account.append(node('p','完成 LINE 身分與官方帳號驗證後，系統會自動送審。核准前無法查看或處理預約。'));
   status.textContent=applicationError?.message||(frontdeskPolicy?.notificationReady===false
    ?'通知官方帳號目前不可用，請聯絡此商家管理員。':'尚未確認櫃檯資格。');
   return false;
  }
  const state={pending:'等待商家管理員審核',approved:person.permissionMode==='review'?'可確認／拒絕預約':'僅接收預約訊息',rejected:'申請未通過，請聯絡商家管理員',suspended:'櫃檯權限已停用，請聯絡商家管理員'}[person.status];
  const identity=node('div');identity.className='frontdesk-identity';
  identity.append(node('h2',person.displayName||'櫃檯人員'));
  if(person.status==='approved'){const chip=node('span','已核准');chip.className='frontdesk-permission';identity.append(chip);}
  account.append(identity,node('p','審核狀態：'+(state||'尚未取得使用資格')));
  if(person.status==='pending'){
   showProgress(2);
   if(person.notificationVerified===false){renderNoticeVerificationHelp();renderVerifyNoticeButton();return;}
   if(person.oaVerified===false){
    account.append(node('p','櫃檯通知官方帳號已更新，或尚未完成官方帳號驗證。請從目前櫃檯官方帳號的一對一聊天室重新驗證，通過後再請管理員審核。'));
    const b=node('button','重新驗證櫃檯官方帳號');b.type='button';b.className='frontdesk-primary';
    b.onclick=async()=>{
     if(busy)return;
     lock(true);
     const finishFeedback=window.AsyncActionFeedback?.begin('正在重新驗證櫃檯官方帳號…');
     try{
      const result=await request('frontdesk.apply');
      const delivery=await sendFrontdeskApplicationFromCurrentChat(result.staff);
      await load();
      status.textContent=delivery==='sent'?'已完成官方帳號驗證並送出訊息，請等待管理員重新審核。':
       '已完成官方帳號驗證，請聯絡管理員確認新的申請狀態。';
     }catch(error){failure(error);}
     finally{finishFeedback?.();lock(false);}
    };
    account.append(b);
    status.textContent='請重新驗證櫃檯官方帳號。';
    return;
   }
   account.append(node('p','申請已送出。請商家管理員前往「LINE 設定 → 預約 → 櫃檯官方帳號與人員權限」核准資格。核准前無法收通知或操作預約。'));
   status.textContent='資格審核中，可以按「重新整理」查看結果。';return false;
  }
  if(person.status!=='approved'){
   showProgress(2);
   account.append(node('p','此身分目前無法使用櫃檯功能。請聯絡商家管理員。'));
   status.textContent='尚未取得櫃檯使用資格。';return;
  }
  showProgress(3);
  const noticeEnabled = person.receiveNotifications !== false;
  const noticeStatus = node('span', noticeEnabled ? 'LINE 預約通知：接收中' : 'LINE 預約通知：已暫停（不影響櫃檯預約操作）');
  noticeStatus.className = 'frontdesk-notification-state';
  if(person.notificationVerified===false){
   noticeStatus.textContent='LINE 預約通知：尚未驗證新的官方帳號（不影響櫃檯預約操作）';
   renderNoticeVerificationHelp();renderVerifyNoticeButton();
  }
  if(person.allowNotificationToggle===true){
   const form=node('form');form.className='frontdesk-notification-preference';
   const label=node('label');
   const toggle=node('input');toggle.type='checkbox';toggle.checked=noticeEnabled;toggle.name='receiveNotifications';
   label.append(toggle,node('span','接收 LINE 預約通知'));
   const help=node('p','下班時可取消勾選並儲存；暫停後不會補發期間的訊息，預約資料仍可在有權限時查看。');
   const saveButton=node('button','儲存通知設定');saveButton.type='submit';saveButton.className='frontdesk-primary';
   // The account can render before a manual refresh or save finishes reading bookings.
   if(busy)lockButton(saveButton);
   form.append(label,help,saveButton);
   form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||toggle.disabled)return;
    lock(true);const finish=window.AsyncActionFeedback?.begin('正在更新 LINE 預約通知設定…');
    try{await request('frontdesk.notifications.set',{enabled:toggle.checked});await load();status.textContent=toggle.checked?'已啟用 LINE 預約通知。':'已暫停 LINE 預約通知，下班後不再推播。';}
    catch(error){failure(error);toggle.checked=noticeEnabled;}
    finally{finish?.();lock(false);}
   });
   account.append(form);
  }else{
   account.append(node('p','通知接收設定由商家管理員管理。'));
  }
  if(person.permissionMode!=='review')
   account.append(node('p','管理員已核准「僅接收預約訊息」，不會顯示會員資料與預約操作。'));
  const details=node('details'),summary=node('summary'),body=node('div');
  details.className='frontdesk-account-disclosure';
  details.open=true;
  const title=node('span','櫃檯身分');title.className='frontdesk-account-summary-title';
  const name=node('span',person.displayName||'櫃檯人員');name.className='frontdesk-account-summary-name';
  const badge=identity.querySelector('.frontdesk-permission');
  summary.append(title,name,badge,noticeStatus);
  identity.remove();
  body.append(...account.childNodes);
  details.append(summary,body);
  account.append(details);
  bindAccountDisclosure(details,staffId);
  if(person.permissionMode==='review'){
   technicianWorkspace=data.technicianWorkspace===true;
   const workspaceLabel=await loadTechnicianWorkspace(stale,data.sharedStores,person);if(stale())return false;
   showBookingToolbar(true);
   if(bookingId&&history)history.hidden=false;
   const cursor=pageCursors.at(-1);
   const result=await readBookingPage(cursor);if(stale())return false;
   // Only keep an uncertain retry for the same verified staff member and a
   // currently actionable booking. The reread never resubmits a write.
   if(pendingAfterIdle){
    const retryable=new Set((result.bookings||[]).filter(b=>b.status==='pending'&&!b.cancellationPending).map(b=>b.id));
    for(const key of pending.keys())if(!retryable.has(key))pending.delete(key);
    pendingAfterIdle=false;
   }
   renderBookingPage(result);
   if(bookingId&&!historyLoaded){historyLoaded=true;void loadConflictHistory();}
    startSync();
   if(staffId&&idleSession?.payload({interactive:false})?.operation==='check')
    tabAlert?.setScope(JSON.stringify([staffId,business,targetBusiness,bookingId]));
   status.textContent=workspaceLabel.sourceName?'共用櫃檯｜'+workspaceLabel.sourceName
    : workspaceLabel.adoptedName?'共用櫃檯｜正在處理 '+workspaceLabel.adoptedName+' 的預約。'
    :'審核已通過，可處理目前商家的預約。';
  }else{
   if(staffId&&idleSession?.payload({interactive:false})?.operation==='check')
    tabAlert?.setScope(JSON.stringify([staffId,business,null,null,true]));
   status.textContent=noticeEnabled?'審核已通過，已開通 LINE 預約通知權限。':'已核准櫃檯資格，目前暫停 LINE 預約通知。';
  }
  return person.permissionMode==='review';
 }
 function stopIdleAlarm(){if(idleAlarm!==null){window.clearTimeout(idleAlarm);idleAlarm=null;}}
 function armFrontdeskIdle(){
  stopIdleAlarm();
  if(!idToken||!idleSession)return;
  // timer-policy: deadline; reason=clear protected desk data when staff idle deadline expires; cleanup=stopIdleAlarm on pagehide or auth failure; test=frontdesk_fresh_login.cjs
  idleAlarm=window.setTimeout(()=>{idleAlarm=null;if(idleSession?.remainingMs())armFrontdeskIdle();else failure(authError('FRONTDESK_IDLE_EXPIRED',idleMessage));},Math.min(2147483647,idleSession.remainingMs()));
 }
 function touchFrontdeskIdle(event){
  if(!event.isTrusted||document.hidden)return;
  // The WebView may resume without visibility events or a timer tick.
  // Request fresh authorization before attempting any activity update.
  // A tap can deliver click after its pointerdown login was already denied.
  const standaloneClick=event.type==='click'&&(!window.PointerEvent||!(event.detail>0));
  const gesture=event.type==='pointerdown'||standaloneClick||(event.type==='keydown'&&!event.repeat);
  if(frontdeskPolicy.idlePolicyVersion>=2&&gesture&&(cacheReturn==='waiting'||idleExpired||(idToken&&idleSession&&!idleSession.remainingMs()))){
    resumeIdleAfterReturn(true);return;
  }
  if(navigator.onLine===false||!idToken||idleTouch||idleSession?.payload({interactive:true})?.operation!=='touch')return;
  if(frontdeskPolicy.idlePolicyVersion>=2&&event.target&&(merchantNav?.contains(event.target)||techNav?.contains(event.target)))return;
  if(frontdeskPolicy.idlePolicyVersion===3&&targetBusiness&&!routedSelected)return;
  if(frontdeskPolicy.idlePolicyVersion>=2&&Date.now()-lastIdleTouchAt<Math.min(15000,(frontdeskPolicy.portalIdleMinutes??30)*15000))return;
  lastIdleTouchAt=Date.now();
  idleTouch=request('frontdesk.idle',{},true).catch(error=>{if(error.denied)failure(error);}).finally(()=>{idleTouch=null;});
 }
 async function start(){
  lock(true);const finishFeedback=window.AsyncActionFeedback?.begin('正在載入櫃檯身分與預約資料…');try{
   stopIdleAlarm();idleExpired=false;idleReturnPending=false;idleWasHidden=false;idleWasBlurred=false;lastIdleTouchAt=-Infinity;routedSelected=false;refresh.hidden=false;refresh.textContent='重新整理';idleSession=null;stopSync();epoch++;closeBookingEditor(true);closeRejectionDialog?.(true,false);idToken=null;activeTech=null;clearWorkspaceTabs();historyLoaded=false;clearPrivateHistory();pageCursors=[null];nextCursor=null;
   account.replaceChildren();list.replaceChildren();
   showProgress(0);showBookingToolbar(false);status.textContent='正在確認 LINE 身分…';
   if(!business)throw Error('請使用商家提供的完整櫃檯入口。');
   const r=await fetch('/config/config.json',{cache:'no-store'});if(!r.ok)throw Error('無法取得本環境設定。');config=await r.json();
   const data=await request('frontdesk.public');frontdeskPolicy=data.frontdesk||{};
   const configuredTitle=String(frontdeskPolicy.pageTitle||'').trim();
   document.getElementById('businessName').textContent=configuredTitle||data.name+'｜櫃檯';
   document.title=configuredTitle?configuredTitle+'｜櫃檯工作台':'';
   if(!data.frontdesk?.enabled||!data.frontdesk.liffId)throw Error('商家尚未啟用櫃檯入口，請聯絡管理員完成 LINE 設定後再申請。');
   if([1,2,3].includes(frontdeskPolicy.idlePolicyVersion)&&window.FrontdeskBrowserIdle){
    const modern=frontdeskPolicy.idlePolicyVersion>=2;
    idleSession=window.FrontdeskBrowserIdle.create({liffId:data.frontdesk.liffId,...(modern?{minutes:frontdeskPolicy.portalIdleMinutes??30,scope:config.supabaseUrl+':'+business+':frontdesk',routed:frontdeskPolicy.idlePolicyVersion===3}:{})});
   }
   idToken=await authenticateLineOnOpen(data.frontdesk.liffId);
   if(!idToken)return;
   await load({syncLineName:true,applyOnEntry:true});
  }catch(error){failure(error);}finally{finishFeedback?.();lock(false);window.dispatchEvent(new CustomEvent('frontdesk-ready'));}
 }
 refresh.onclick=async()=>{
  if(scopeRefresh||busy)return;
  if(!idToken){if(!idleExpired)status.textContent='請重新開啟商家櫃檯入口完成 LINE 身分驗證。';return;}
  if((pending.size&&!pendingAfterIdle)||editAttempt){status.textContent='請先完成目前操作或重試相同操作。';return;}
  lock(true);const finishFeedback=window.AsyncActionFeedback?.begin('正在更新櫃檯資格與預約清單…');
  try{if(await load({syncLineName:true,applyOnEntry:true})!==false)status.textContent='已更新櫃檯人員資格與預約權限。';}
  catch(e){failure(e);}finally{finishFeedback?.();lock(false);}
 };
 document.addEventListener('click',touchFrontdeskIdle,true);
 document.addEventListener('change',touchFrontdeskIdle,true);
 for(const type of ['pointerdown','keydown','input','wheel','touchmove'])document.addEventListener(type,event=>{if(frontdeskPolicy.idlePolicyVersion>=2)touchFrontdeskIdle(event);},{capture:true,passive:true});
 function resumeIdleAfterReturn(returning=false){
  // Never use a visibility change before pageshow to start a second login.
  if(cacheReturn==='suspended')return true;
  if(idToken&&idleSession&&!idleSession.remainingMs())failure(authError('FRONTDESK_IDLE_EXPIRED',idleMessage));
  if(!cacheReturn&&!idleExpired){resumeSync();return;}
  if(returning&&!document.hidden)idleReturnPending=true;
  if(idleReturnPending&&!document.hidden&&navigator.onLine!==false){
   cacheReturn=null;idleReturnPending=false;void start();
  }
 }
 document.addEventListener('visibilitychange',event=>{if(document.visibilityState==='hidden'){idleWasHidden=true;idleReturnPending=false;suspendSync();}else{const returning=idleWasHidden||event?.isTrusted;idleWasHidden=false;resumeIdleAfterReturn(returning);}});
 window.addEventListener('offline',suspendSync);
 window.addEventListener('online',()=>resumeIdleAfterReturn());
 window.addEventListener('blur',()=>{idleWasBlurred=true;idleReturnPending=false;});
 window.addEventListener('focus',event=>{const returning=idleWasBlurred||event?.isTrusted;idleWasBlurred=false;resumeIdleAfterReturn(returning);});
 window.addEventListener('pageshow',event=>{
  if(!event.persisted||cacheReturn!=='suspended')return;
  cacheReturn='waiting';idleWasHidden=document.hidden;
  resumeIdleAfterReturn(true);
 });
 window.addEventListener('pagehide',()=>{resetCodeSearch();cacheReturn='suspended';idleReturnPending=false;stopIdleAlarm();stopSync();epoch++;closeBookingEditor(true);closeRejectionDialog?.(true,false);idToken=null;account.replaceChildren();list.replaceChildren();clearWorkspaceTabs();showBookingToolbar(false);pageCursors=[null];nextCursor=null;clearPrivateHistory();});
 void start();
})();
