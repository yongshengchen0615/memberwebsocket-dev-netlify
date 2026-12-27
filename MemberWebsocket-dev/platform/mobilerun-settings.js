(() => {
  'use strict';
  const maxRooms=20,maxRoomNameLength=120;
  const prefix='platform.root.mobilerun.';
  let view=null;
  function node(tag,text) {
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    return el;
  }
  function input(parent,label,tag,attrs={}) {
    const wrapper=node('label',label),control=Object.assign(node(tag),attrs);
    if(attrs.type==='checkbox')wrapper.prepend(control);
    else wrapper.append(control);
    parent.append(wrapper);
    return control;
  }
  function button(parent,title,type='button') {
    const el=node('button',title);el.type=type;
    if(type==='button')el.className='secondary';
    parent.append(el);return el;
  }
  function live(parent) {
    const el=node('p');el.setAttribute('role','status');el.setAttribute('aria-live','polite');parent.append(el);return el;
  }
  const errorText=(error,fallback)=>typeof error?.message==='string'&&error.message.trim()?error.message:fallback;
  function clear() {
    if(!view)return;
    const {panel}=view;
    view.clearReview();
    view=null;
    panel.oncancel=null;
    if(panel.open)panel.close();
    panel.replaceChildren();
  }
  const mayReadRecognition=tenant=>tenant.status==='active'&&tenant.expired===false&&tenant.features?.booking===true;
  const revisionId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
  function open(panel,request,tenant) {
    if(!panel||!tenant?.id||!tenant.name||view?.busy)return;
    clear();
    const tenantId=tenant.id;
    const heading=node('h2','LINE 預約轉傳設定｜'+tenant.name);
    heading.id='rootMerchantRelayTitle';
    const header=node('div');header.className='dialog-heading';
    header.append(heading);
    const close=button(header,'關閉');
    const introduction=node('p','僅測試站。儲存後會向這些聊天室轉傳符合條件的預約通知（含姓名與電話）。請只填可接收資料的聊天室；不影響原 LINE 通知，不補送舊預約。');
    introduction.className='mobilerun-introduction hint';
    const dispatchStatus=node('p');dispatchStatus.className='mobilerun-dispatch-status';
    dispatchStatus.append(node('strong','轉傳狀態：'));
    const dispatchValue=node('span','讀取中');dispatchValue.id='rootMerchantRelayDispatch';
    dispatchValue.setAttribute('aria-live','polite');dispatchStatus.append(dispatchValue);
    const form=node('form');form.className='mobilerun-section';form.id='rootMerchantRelayForm';
    form.append(node('h3','轉傳設定'),dispatchStatus);
    const enabled=input(form,'啟用 LINE 預約轉傳','input',{type:'checkbox',disabled:true});
    enabled.parentElement.className='mobilerun-confirm';
    const switchHint=node('p','關閉轉傳會保留聊天室名單；刪除所有聊天室也會停用。');switchHint.className='hint';form.append(switchHint);
    const listTitle=node('h3','聊天室完整名稱');listTitle.className='mobilerun-room-title';
    const rooms=node('ul');rooms.className='mobilerun-room-list';rooms.setAttribute('aria-label',listTitle.textContent);
    const empty=node('p','尚無專用聊天室。');empty.className='hint';
    const roomHint=node('p','最多 20 個；點數不足時依下列順序優先轉傳。');roomHint.className='hint';
    form.append(listTitle,roomHint,rooms,empty);
    const add=button(form,'新增聊天室');add.classList.add('mobilerun-room-add');
    const listHint=node('p');listHint.className='hint';form.append(listHint);
    const footer=node('footer'),info=live(footer),actions=node('div');
    footer.className='mobilerun-settings-footer';actions.className='form-actions';footer.append(actions);
    const reload=button(actions,'重新讀取'),save=button(actions,'儲存','submit');
    save.setAttribute('form',form.id);
    const quotaSection=node('section');quotaSection.className='mobilerun-section mobilerun-quota-section';
    quotaSection.append(node('h3','轉傳點數額度'));
    const quotaSummary=node('p','額度讀取中');quotaSummary.className='mobilerun-quota-summary';
    quotaSummary.setAttribute('aria-live','polite');quotaSection.append(quotaSummary);
    const unlimited=input(quotaSection,'不限轉傳','input',{type:'checkbox',disabled:true});
    unlimited.parentElement.className='mobilerun-confirm';
    const quotaAdjust=node('div');quotaAdjust.className='mobilerun-quota-adjust';
    const amount=input(quotaAdjust,'調整點數','input',{type:'number',min:1,max:2147483647,step:1,inputMode:'numeric',placeholder:'輸入點數'});
    const quotaButtons=node('div');quotaButtons.className='mobilerun-quota-actions';quotaAdjust.append(quotaButtons);
    const quotaAdd=button(quotaButtons,'增加'),quotaSubtract=button(quotaButtons,'扣除');
    quotaAdd.classList.remove('secondary');
    const quotaHint=node('p','每個聊天室確認送達扣 1 點；尚未確認先保留點數。有限額剩 0 點時停止轉傳。');quotaHint.className='hint';
    quotaSection.append(quotaAdjust,quotaHint);
    const quotaInfo=live(quotaSection);
    const forceSection=node('section');forceSection.className='mobilerun-section';
    const force=input(forceSection,'強制傳送所有聊天室','input',{type:'checkbox',disabled:true});
    force.parentElement.className='mobilerun-confirm';
    const forceHint=node('p');forceHint.className='hint';forceHint.id='rootMerchantRelayForceHint';
    force.setAttribute('aria-describedby',forceHint.id);
    forceSection.append(forceHint);
    const forceInfo=live(forceSection);
    panel.replaceChildren(header,introduction,form,forceSection,quotaSection,footer);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,busy:false,switchTouched:false,quota:null,routeUnconfirmed:false,pendingDraft:null};
    state.force=null;state.forceUnconfirmed=false;
    state.tenantVersion=tenant.version;
    state.recognitionAllowed=mayReadRecognition(tenant);
    state.accessVersion=tenant.accessRevokedBefore;
    state.recognition=null;state.pendingRecognition=null;
    state.clearReview=()=>{};
    const recognitionSection=node('section');
    recognitionSection.className='mobilerun-section mobilerun-recognition';
    const recognitionTitle=node('h3','LINE 預約回覆辨識');
    recognitionTitle.id='rootMerchantRecognitionTitle';
    recognitionSection.setAttribute('aria-labelledby',recognitionTitle.id);
    recognitionSection.append(recognitionTitle);
    const recognize=input(recognitionSection,'啟用回覆辨識','input',{type:'checkbox',disabled:true});
    recognize.parentElement.className='mobilerun-confirm';
    const interval=input(recognitionSection,'檢查間隔（分鐘）','input',{type:'number',min:1,max:1440,step:1,
      inputMode:'numeric',required:true,disabled:true});
    const recognitionHint=node('p');recognitionHint.className='hint';
    recognitionHint.id='rootMerchantRecognitionHint';
    recognize.setAttribute('aria-describedby',recognitionHint.id);
    interval.setAttribute('aria-describedby',recognitionHint.id);
    recognitionSection.append(recognitionHint);
    recognitionSection.addEventListener('input',changed);
    function validRecognition(value){
      return value?.tenantId===tenantId&&typeof value.enabled==='boolean'&&typeof value.ready==='boolean'&&
        Number.isInteger(value.intervalMinutes)&&value.intervalMinutes>=1&&value.intervalMinutes<=1440&&
        (revisionId(value.revision)||value.revision===null&&value.enabled===false&&value.intervalMinutes===60);
    }
    function recognitionStatus(value){
      const data=state.current;
      const reason=!value.enabled?'本店辨識已關閉':
        data?.activation?.state==='authorization_required'||data?.activation?.contactAuthorizationRequired?'本店聊天室授權不足':
        !hasRouteVersion(data)||data.mode!=='dedicated'||!data.testDispatchAvailable||
          !data.activation.enabled||!data.names.length?'本店未開通專用聊天室轉傳':
        !value.ready?'平台辨識時段尚未開放':'';
      return reason?reason+'，尚未啟用自動確認。':'平台辨識時段已開放，仍須逐次核對本店的執行條件。';
    }
    function showRecognitionHint(){
      const value=state.recognition;
      if(!value)return;
      recognitionHint.textContent=(value.enabled?'已儲存啟用偏好。':'')+recognitionStatus(value)+
        '檢查間隔為 1 至 1440 分鐘。商家、專用聊天室、裝置與原送件來源的授權都須在有效期內。'+
        '辨識關閉、授權不足、未設定執行位置或服務不可用時，不會因辨識定時開機或通知會員。'+
        '只處理明確成功且可核對原預約的 LINE 引用回覆。';
    }
    function applyRecognition(value){
      state.clearReview();
      state.recognition=validRecognition(value)?value:null;
      recognize.indeterminate=!state.recognition;
      recognize.checked=state.recognition?.enabled===true;
      interval.value=state.recognition?String(value.intervalMinutes):'';
      if(value===undefined&&!state.pendingRecognition){recognitionSection.remove();return;}
      panel.insertBefore(recognitionSection,forceSection);
      if(!state.recognition){
        recognitionHint.textContent='無法確認辨識設定，請重新讀取。原轉傳設定仍可使用。';
        return;
      }
      showRecognitionHint();
      if(state.pendingRecognition){
        recognize.checked=state.pendingRecognition.enabled;
        interval.value=String(state.pendingRecognition.intervalMinutes);
        state.pendingRecognition=null;
        info.textContent='已重新讀取，保留未確認的辨識輸入。請核對後再儲存。';
      }
      prepareReview();
    }
    function prepareReview(){
      const data=state.current;
      if(!state.recognition||!hasRouteVersion(data)||data.mode!=='dedicated'||!data.testDispatchAvailable||
         !data.activation.enabled||data.activation.contactAuthorizationRequired===true||!data.names.length)return;
      const section=node('section');section.className='mobilerun-section mobilerun-evidence';
      const title=node('h3','辨識紀錄');title.id='rootMerchantRelayReviewTitle';
      section.setAttribute('aria-labelledby',title.id);
      const hint=node('p','可查看本店近 7 天的辨識與通知結果。遮蔽截圖僅供 2 分鐘內檢視，查看不會變更預約或發送通知。');
      hint.className='hint';hint.id='rootMerchantRelayReviewHint';section.append(title,hint);
      const action=button(section,'檢視辨識紀錄');
      action.setAttribute('aria-describedby',hint.id);
      const content=node('div');content.setAttribute('aria-live','polite');
      section.append(content);
      panel.insertBefore(section,footer);
      const events=new AbortController();
      let viewer,generation=0;
      function erase(){
        generation++;
        viewer?.clear();viewer=null;
        content.replaceChildren();action.disabled=false;
      }
      state.clearReview=()=>{
        events.abort();erase();section.remove();state.clearReview=()=>{};
      };
      panel.addEventListener('close',()=>{if(!panel.open)state.clearReview();},{signal:events.signal});
      window.addEventListener('pagehide',erase,{signal:events.signal});
      window.addEventListener('offline',erase,{signal:events.signal});
      document.addEventListener('visibilitychange',erase,{signal:events.signal});
      action.addEventListener('click',async()=>{
        if(action.disabled||state.busy||!panel.open||document.hidden)return;
        erase();
        const started=generation;
        const active=()=>started===generation&&view===state&&panel.open&&section.isConnected&&!document.hidden;
        const unavailable=()=>{
          if(!active())return;
          erase();
          content.textContent='無法確認檢視權限或紀錄已到期，請重新讀取。';
        };
        action.disabled=true;
        content.textContent='正在讀取辨識紀錄…';
        try{
          const {createPrivateReview}=await import('./relay-evidence-review.js?v=20261227-4');
          if(!active())return;
          viewer=createPrivateReview(content,request,tenantId,active,unavailable);
          await viewer.show();
        }catch{unavailable();}
        finally{if(active())action.disabled=false;}
      },{signal:events.signal});
    }
    view=state;
    const current=(seq)=>view===state&&seq===state.fetchSequence;

    const names=()=>Array.from(rooms.querySelectorAll('input'));
    const draft=()=>names().map(field=>field.value);
    function updateRoomControls() {
      const locked=state.busy||!state.current;
      empty.hidden=rooms.children.length!==0||locked;
      add.disabled=locked||rooms.children.length>=maxRooms;
      for(const control of rooms.querySelectorAll('input,button'))control.disabled=locked;
      Array.from(rooms.children).forEach((row,index)=>{
        row.querySelector('label span').textContent=`聊天室 ${index+1}`;
        for(const action of row.querySelectorAll('button'))
          action.setAttribute('aria-describedby',row.querySelector('label span').id);
      });
    }
    function changed() {
      state.clearReview();
      info.textContent='';
    }
    let roomId=0;
    function addRoom(name='',editing=false) {
      const row=node('li');row.className='mobilerun-room';
      const label=node('label'),caption=node('span');
      caption.id='rootMerchantRelayRoom'+(++roomId);
      const field=Object.assign(node('input'),{type:'text',value:name,maxLength:maxRoomNameLength,spellcheck:false,readOnly:!editing});
      label.append(caption,field);row.append(label);
      const controls=node('div');controls.className='mobilerun-room-actions';row.append(controls);
      const edit=button(controls,editing?'完成修改':'修改'),cancel=button(controls,'取消修改'),remove=button(controls,'刪除');
      let original=name,newRow=editing&&name==='';
      cancel.hidden=!editing;
      function setEditing(value){
        field.readOnly=!value;edit.textContent=value?'完成修改':'修改';cancel.hidden=!value;
      }
      row.addEventListener('input',changed);
      edit.addEventListener('click',()=>{
        if(field.readOnly){original=field.value;setEditing(true);field.focus();}
        else{newRow=false;setEditing(false);edit.focus();changed();}
      });
      cancel.addEventListener('click',()=>{
        if(newRow){remove.click();return;}
        field.value=original;setEditing(false);changed();edit.focus();
      });
      remove.addEventListener('click',()=>{
        const sibling=row.nextElementSibling||row.previousElementSibling;
        row.remove();
        if(!rooms.children.length){enabled.checked=false;state.switchTouched=true;}
        updateRoomControls();changed();
        (sibling?.querySelector('button')||add).focus();
      });
      rooms.append(row);
      return field;
    }
    add.addEventListener('click',()=>{
      if(add.disabled)return;
      if(!rooms.children.length&&!state.switchTouched&&state.current?.configured===false)enabled.checked=true;
      const field=addRoom('',true);
      updateRoomControls();changed();field.focus();
    });

    enabled.addEventListener('change',()=>{state.switchTouched=true;changed();});
    function lock(busy) {
      state.busy=busy;
      recognize.disabled=interval.disabled=busy||!state.recognition||Boolean(state.pendingRecognition);
      save.disabled=enabled.disabled=busy||!state.current;
      updateRoomControls();
      reload.disabled=close.disabled=busy;
      syncQuotaControls();
      syncForce();
    }
    function syncForce(){
      force.disabled=state.busy||!state.force;
      force.indeterminate=!state.force;
      force.checked=state.force?.enabled===true;
    }
    function forceValue(value){
      if(typeof value?.enabled!=='boolean'||!Number.isInteger(value.eligibleRooms)||value.eligibleRooms<0||value.eligibleRooms>maxRooms)return null;
      if(value.revision===null)return value.enabled?null:value;
      return typeof value.revision==='string'&&value.revision.trim()?value:null;
    }
    function applyForce(value){
      state.force=forceValue(value);
      forceHint.textContent=!state.force?'無法確認強制傳送設定，請重新讀取。':
        (state.force.eligibleRooms<2?'設定兩個以上聊天室才適用。':'')+
        '切換後立即儲存，只影響之後的新預約。開啟時，即使提早取消，各有效聊天室仍會先收到新預約，再收到取消。';
      forceInfo.textContent='';
      syncForce();
    }
    force.addEventListener('change',async()=>{
      if(state.busy||!state.force){syncForce();return;}
      const enabled=force.checked,revision=state.force.revision,seq=++state.fetchSequence;
      lock(true);forceInfo.textContent='正在儲存強制傳送設定…';
      try{
        const value=await request(prefix+'settings.forceAllRooms',{tenantId,enabled,revision});
        if(!current(seq))return;
        const saved=forceValue(value);
        if(!saved||saved.enabled!==enabled||!saved.revision||saved.revision===revision)
          throw Error('無法確認強制傳送設定，請重新讀取。');
        applyForce(saved);
        forceInfo.textContent=enabled?'已開啟強制傳送設定。':'已關閉強制傳送設定。';
      }catch(error){
        if(current(seq)){
          state.forceUnconfirmed=true;
          applyForce(null);forceInfo.textContent=errorText(error,'儲存結果不明，請重新讀取。');
        }
      }finally{if(current(seq))lock(false);}
    });
    function syncQuotaControls() {
      const locked=state.busy||!state.quota;
      const isUnlimited=state.quota?.unlimited===true;
      unlimited.disabled=locked;
      unlimited.indeterminate=!state.quota;
      unlimited.checked=isUnlimited;
      quotaAdjust.hidden=isUnlimited;
      amount.disabled=quotaAdd.disabled=locked||isUnlimited;
      quotaSubtract.disabled=locked||isUnlimited||state.quota?.available===0;
    }
    function applyQuota(value) {
      state.quota=value&&typeof value.unlimited==='boolean'&&(value.unlimited||Number.isSafeInteger(value.available)&&value.available>=0)
        &&Number.isSafeInteger(value.reserved)&&value.reserved>=0?value:null;
      const q=state.quota;
      quotaSummary.textContent=!q?'目前無法確認轉傳額度，請重新讀取。':q.unlimited?'可轉傳點數：不限':`可轉傳點數：剩 ${q.available} 點`;
      quotaSummary.dataset.exhausted=String(q?.unlimited===false&&q.available===0);
      if(q?.reserved>0)quotaSummary.append(node('span',`（保留 ${q.reserved} 點）`));
      syncQuotaControls();
    }
    async function saveQuota(operation) {
      if(state.busy||!state.quota){syncQuotaControls();return;}
      const adjusting=operation==='increase'||operation==='decrease';
      if(adjusting&&state.quota.unlimited)return;
      const value=adjusting&&/^\d+$/.test(amount.value.trim())?Number(amount.value):adjusting?NaN:0;
      if(adjusting&&(!Number.isSafeInteger(value)||value<=0||value>2147483647)){
        quotaInfo.textContent='請輸入有效的整數點數。';amount.focus();return;
      }
      if(operation==='decrease'&&value>state.quota.available){
        quotaInfo.textContent='扣除點數不能超過可用點數。';amount.focus();return;
      }
      const revision=state.quota.revision??null,seq=++state.fetchSequence;
      lock(true);quotaInfo.textContent='正在儲存轉傳額度…';
      try{
        const data=await request(prefix+'quota',{tenantId,operation,value,revision});
        if(current(seq)){
          applyQuota(data);amount.value='';
          quotaInfo.textContent=!state.quota?'無法確認額度，請重新讀取。':
            operation==='increase'?'已增加點數。':operation==='decrease'?'已扣除點數。':
              operation==='unlimited-on'?'已開啟不限轉傳。':'已關閉不限轉傳。';
        }
      }catch(error){if(current(seq)){applyQuota(null);quotaInfo.textContent=errorText(error,'無法確認是否已儲存，請重新讀取。');}}
      finally{if(current(seq))lock(false);}
    }
    quotaAdd.addEventListener('click',()=>void saveQuota('increase'));
    quotaSubtract.addEventListener('click',()=>void saveQuota('decrease'));
    unlimited.addEventListener('change',()=>void saveQuota(unlimited.checked?'unlimited-on':'unlimited-off'));
    amount.addEventListener('input',()=>{quotaInfo.textContent='';});
    // The merchant SQL returns a route/list version atomically. A legacy
    // unsaved route has no epoch (and may have no list revision), but a
    // configured merchant route cannot be reconciled from missing versions.
    function hasRouteVersion(data){
      if(!data||typeof data.configured!=='boolean'||!['off','dedicated','shared'].includes(data.mode)||
        !Array.isArray(data.names)||data.names.length>maxRooms||new Set(data.names).size!==data.names.length||
        data.names.some(name=>typeof name!=='string'||!name.trim()||name.length>maxRoomNameLength))return false;
      const version=value=>typeof value==='string'&&value.length>0;
      if(data.configured?!version(data.epoch)||!version(data.revision):
        data.epoch!==null||data.mode!=='off'||!(data.revision===null&&!data.names.length||version(data.revision)))return false;
      const a=data.activation;
      return typeof data.testDispatchAvailable==='boolean'&&typeof a?.enabled==='boolean'&&
        ['legacy','active','inactive','route_required','authorization_required','unavailable'].includes(a.state)&&
        (a.state!=='legacy'||typeof a.contactAuthorizationRequired==='boolean')&&
        (a.state!=='active'||a.enabled&&data.configured&&data.mode==='dedicated'&&data.names.length>0)&&
        data.testDispatchAvailable===['legacy','active'].includes(a.state);
    }
    function routeEnabled(data){
      return !(data.configured===true&&data.mode==='off')&&
        (typeof data.activation?.enabled==='boolean'?data.activation.enabled:data.mode==='dedicated'&&!!data.names?.length);
    }
    function needsActivation(data){
      return ['authorization_required','inactive','route_required'].includes(data.activation?.state)||
        (data.activation?.state==='legacy'&&data.activation.contactAuthorizationRequired===true);
    }
    function apply(data) {
      state.current=data;state.switchTouched=false;applyQuota(data.quota);applyForce(data.forceAllRooms);state.forceUnconfirmed=false;
      enabled.checked=!(data.configured===true&&data.mode==='off')&&
        (typeof data.activation?.enabled==='boolean'?data.activation.enabled:data.mode==='dedicated'&&!!data.names?.length);
      rooms.replaceChildren();
      for(const name of data.names||[])addRoom(name);
      dispatchValue.textContent=data.testDispatchAvailable===false?'尚未開放'
        :data.testDispatchAvailable!==true?'目前無法確認'
          :data.configured===false?'沿用原轉傳設定'
            :data.mode==='off'?'已停用'
              :data.mode==='shared'?'沿用舊共用設定'
                :data.mode==='dedicated'?'已設定專用聊天室':'目前無法確認';
      const activationLabels={unavailable:'尚未開放',route_required:'尚未設定專用聊天室',
        authorization_required:data.activation?.enabled?'部分或全部聊天室的授權已失效':'等待收件授權',
        inactive:'已授權，尚未開通',active:'轉傳已開通'};
      if(data.configured===true&&data.mode==='off')dispatchValue.textContent='已停用';
      else if(data.activation?.state==='legacy'){
        if(data.activation.contactAuthorizationRequired)dispatchValue.textContent='部分聊天室尚未獲准接收姓名與電話';
        else if(data.configured===true&&data.mode==='dedicated'&&data.activation.enabled===true)
          dispatchValue.textContent=activationLabels.active;
      }else if(data.activation?.state&&Object.hasOwn(activationLabels,data.activation.state)){
        dispatchValue.textContent=activationLabels[data.activation.state];
      }
      dispatchValue.dataset.state=data.mode==='off'?'off':dispatchValue.textContent===activationLabels.active?'active':'pending';
      listHint.textContent=data.mode==='shared'
        ? '目前沿用舊共用設定。未儲存前不會更動收件人；此處只顯示該商家的專用名單。儲存後會改用此名單；沒有聊天室或關閉轉傳則停用。'
        : data.configured===false
          ? '尚未儲存商家設定。未儲存前保留現有轉傳。'
          : data.mode==='off'
            ? '此商家目前設定為不轉傳。'
            : data.testDispatchAvailable?'目前使用此商家專用聊天室。':'可以預先設定；此商家目前未開放實際轉傳。';
      info.textContent='';
    }
    async function load() {
      state.clearReview();
      const seq=++state.fetchSequence;
      state.recognition=null;recognitionSection.remove();
      if((state.routeUnconfirmed||state.forceUnconfirmed)&&state.current)state.pendingDraft={names:draft(),enabled:enabled.checked};
      const preserve=state.pendingDraft;
      state.current=null;state.routeUnconfirmed=Boolean(preserve);enabled.checked=false;state.switchTouched=false;state.quota=null;quotaSummary.textContent='額度讀取中';delete quotaSummary.dataset.exhausted;quotaInfo.textContent='';amount.value='';
      state.force=null;forceInfo.textContent='';forceHint.textContent='讀取中';
      rooms.replaceChildren();listHint.textContent='';
      dispatchValue.textContent='讀取中';delete dispatchValue.dataset.state;
      lock(true);info.textContent='正在讀取聊天室設定…';
      try {
        const data=await request(prefix+'settings.read',{tenantId,includeQuota:true});
        if(current(seq)){
          if(preserve&&!hasRouteVersion(data))throw Error('無法確認目前轉傳設定，已保留輸入；請重新讀取。');
          apply(data);
          if(state.recognitionAllowed)applyRecognition(data.recognition);
          if(preserve){
            rooms.replaceChildren();for(const name of preserve.names)addRoom(name);
            enabled.checked=preserve.enabled;state.switchTouched=true;updateRoomControls();
            state.pendingDraft=null;state.routeUnconfirmed=false;
            info.textContent='已重新讀取目前設定，保留未確認的輸入；請確認後再儲存。';
          }
        }
      } catch(error) {
        if(current(seq)){
          dispatchValue.textContent='目前無法確認';
          info.textContent=errorText(error,'暫時無法讀取聊天室設定。');
        }
      } finally {if(current(seq))lock(false);}
    }
    async function submit(event) {
      event.preventDefault();if(state.busy||!state.current)return;
      if(state.routeUnconfirmed){info.textContent='轉傳設定尚未確認，已保留輸入；請重新讀取再儲存。';return;}
      if(state.pendingRecognition&&state.recognition){
        info.textContent='辨識設定尚未確認，請重新讀取再儲存。';return;
      }
      const preference=state.recognition;
      const minutes=Number(interval.value);
      if(preference&&(!/^[1-9][0-9]{0,3}$/.test(interval.value)||minutes>1440)){
        info.textContent='檢查間隔請輸入 1 至 1440 的整數。';interval.focus();return;
      }
      const recognitionEdited=preference&&(recognize.checked!==preference.enabled||minutes!==preference.intervalMinutes);
      const list=draft().map(name=>name.trim());
      const blank=list.indexOf('');
      if(blank!==-1){
        info.textContent='請填寫每個聊天室的完整名稱，或刪除空白的聊天室。';
        const field=names()[blank];
        if(field.readOnly)field.closest('li').querySelector('button').click();
        field.focus();return;
      }
      if(new Set(list).size!==list.length){
        info.textContent='聊天室名稱不可重複。';return;
      }
      if(list.length>maxRooms||list.some(name=>name.length>maxRoomNameLength)){
        info.textContent='最多 20 個聊天室，每個名稱最多 120 字。';return;
      }
      const forwarding=enabled.checked;
      if(forwarding&&!list.length){info.textContent='啟用轉傳前，請至少新增一個聊天室，或關閉轉傳。';add.focus();return;}
      const routeEdited=forwarding!==routeEnabled(state.current)||JSON.stringify(list)!==JSON.stringify(state.current.names||[]);
      // A settings-only update must not activate or rewrite an existing route.
      const saveRoute=routeEdited||(!recognitionEdited&&forwarding&&list.length>0&&needsActivation(state.current));
      if(!saveRoute&&!recognitionEdited){info.textContent='沒有需要儲存的變更。';return;}
      const seq=++state.fetchSequence;
      const update=recognitionEdited?{tenantId,revision:preference.revision,enabled:recognize.checked,intervalMinutes:minutes}:null;
      state.clearReview();
      lock(true);
      try{
        if(saveRoute){
          info.textContent='正在儲存聊天室設定…';
          try{
            const data=await request(prefix+'settings.saveEnabled',{tenantId,
              epoch:state.current.epoch??null,revision:state.current.revision??null,names:list,enabled:forwarding,includeQuota:true});
            if(!current(seq))return;
            if(!hasRouteVersion(data)||!data.configured||data.mode!==(forwarding?'dedicated':'off')||
              JSON.stringify(data.names)!==JSON.stringify(list))
                throw Error('無法確認轉傳設定，已保留輸入；請重新讀取。');
            apply(data);
            // A route-only save returns a fresh preference. A mixed save must
            // keep the operator's draft and the revision they actually edited.
            if(update){
              recognitionHint.textContent='辨識設定尚未確認，請核對儲存結果。';
            }else if(state.recognitionAllowed&&!state.pendingRecognition){
              const latest=data.recognition;
              applyRecognition(latest===undefined&&recognitionSection.isConnected?null:latest);
            }
            const activation=data.activation;
            const ready=activation?.state==='active'||
              (activation?.state==='legacy'&&activation.enabled===true&&activation.contactAuthorizationRequired===false);
            state.routeUnconfirmed=forwarding&&!ready;
            info.textContent=!forwarding?'已儲存，這間商家不會轉傳新的預約通知。'
              :ready?'已儲存並啟用轉傳；不會補送既有預約。':'無法確認轉傳已啟用，請重新讀取設定。';
          }catch(error){
            if(!current(seq))return;
            const refused=error?.status===400&&error?.code==='RELAY_ROUTE_INVALID';
            if(!refused){
              state.routeUnconfirmed=true;
              if(update)recognitionHint.textContent='辨識設定尚未確認，請重新讀取。';
              else if(recognitionSection.isConnected)applyRecognition(null);
            }
            info.textContent=errorText(error,'無法確認是否已儲存，請重新讀取再檢查。')+(refused?'':' 已保留輸入，請重新讀取。');
            if(update&&!refused)state.pendingRecognition=update;
            if(update)info.textContent+=' 辨識設定尚未儲存。';
            return;
          }
          if(state.routeUnconfirmed){
            if(update){state.pendingRecognition=update;info.textContent+=' 辨識設定尚未儲存。';}
            return;
          }
        }
        if(!update)return;
        const routeStatus=saveRoute?'轉傳設定已儲存。':'';
        info.textContent=routeStatus+'正在儲存辨識設定…';
        try{
          const saved=await request(prefix+'recognition.save',update,()=>current(seq));
          if(!current(seq))return;
          if(!validRecognition(saved)||!saved.revision||saved.revision===update.revision||
             saved.enabled!==update.enabled||saved.intervalMinutes!==update.intervalMinutes)
            throw Error('Unconfirmed recognition revision');
          applyRecognition(saved);
          info.textContent=routeStatus+'辨識設定已儲存。'+recognitionStatus(saved);
        }catch{
          if(!current(seq))return;
          state.pendingRecognition=update;
          info.textContent=routeStatus+'無法確認辨識設定是否儲存，已保留輸入。請重新讀取再核對。';
        }
      }finally{if(current(seq))lock(false);}
    }
    form.addEventListener('submit',submit);

    close.addEventListener('click',clear);
    panel.oncancel=event=>{event.preventDefault();if(!state.busy)clear();};
    reload.addEventListener('click',()=>void load());
    panel.showModal();
    void load();
  }
  window.RootMobilerunSettings={
    sync(tenants,allowed){
      if(!view)return;
      const tenant=allowed&&tenants.find(item=>item.id===view.tenantId);
      if(!tenant||view.tenantVersion!==tenant.version||view.accessVersion!==tenant.accessRevokedBefore||
         (view.recognitionAllowed&&!mayReadRecognition(tenant))){
        clear();return;
      }
      const title='LINE 預約轉傳設定｜'+tenant.name;
      if(view.heading.textContent!==title)view.heading.textContent=title;
    },
    open,
    clear,
  };
})();
