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
    view=null;
    panel.oncancel=null;
    if(panel.open)panel.close();
    panel.replaceChildren();
  }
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
    const replySection=node('details');replySection.className='mobilerun-section mobilerun-reply-section';replySection.hidden=true;
    replySection.append(node('summary','LINE 預約回覆辨識'));
    const replyHint=node('p','只辨識引用原始預約的回覆；只有明確確認的回覆才能通知會員，其他已核實文字僅供查看。已確認 LINE 引用可找到原始預約；自動辨識仍待安全驗證，目前儲存設定不會啟動手機或通知會員。');
    replyHint.className='hint';replySection.append(replyHint);
    const replyForm=node('form');replyForm.className='mobilerun-reply-form';replySection.append(replyForm);
    const replyEnabled=input(replyForm,'啟用 LINE 預約回覆辨識','input',{type:'checkbox',disabled:true});
    replyEnabled.parentElement.className='mobilerun-confirm';
    const replyMinutes=input(replyForm,'檢查間隔（分鐘）','input',{type:'number',min:1,max:1440,step:1,inputMode:'numeric',disabled:true});
    const replyRooms=node('p');replyRooms.className='hint';replyForm.append(replyRooms);
    const replyReviews=node('div');replyForm.append(replyReviews);
    const replyRecords=node('div');replyRecords.className='mobilerun-reply-records';replyForm.append(replyRecords);
    const replyStatus=live(replyForm);
    const replyActions=node('div');replyActions.className='form-actions';replyForm.append(replyActions);
    const replyReload=button(replyActions,'重新讀取辨識設定'),replySave=button(replyActions,'儲存辨識設定','submit');
    replyReload.disabled=replySave.disabled=true;
    let replyData=null,replyBusy=false,replySequence=0;
    function syncReply(){
      const unavailable=state.busy||replyBusy||!replyData;
      replyEnabled.disabled=unavailable;
      replyMinutes.disabled=unavailable||!replyEnabled.checked;
      replySave.disabled=unavailable;
      replyReload.disabled=state.busy||replyBusy;
      for(const control of replyRecords.querySelectorAll('input,button'))control.disabled=unavailable;
    }
    function renderReplyRecords(records){
      replyRecords.replaceChildren();
      replyRecords.append(node('h4','回覆文字紀錄（最近 20 筆）'),node('p','標記僅校正文字是否確認預約，不會變更預約或發送通知。'));
      if(!Array.isArray(records)||!records.length){replyRecords.append(node('p','目前沒有已核實引用的回覆文字。'));return;}
      for(const record of records.slice(0,20)){
        if(typeof record?.text!=='string'||record.text.length>300||!record.id||!record.revision||
          !['success','not_success','unclear'].includes(record.aiDecision)||![null,true,false].includes(record.manualDecision)||typeof record.confirmed!=='boolean')continue;
        const row=node('section');row.className='mobilerun-reply-record';
        row.append(node('p',record.text));
        const original={success:'原辨識：確認預約',not_success:'原辨識：非確認預約',unclear:'原辨識：不確定'}[record.aiDecision];
        const status=record.manualDecision===true?'總管理員已標記為確認預約':record.manualDecision===false?'總管理員已標記為非確認預約':record.aiDecision==='unclear'?'待總管理員判斷':record.aiDecision==='success'?'自動勾選':'自動未勾選';
        row.append(node('p',original+' · '+status));
        const date=new Date(record.checkedAt),manual=new Date(record.manualAt??'');
        if(Number.isFinite(date.getTime()))row.append(node('small','辨識時間：'+date.toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})));
        if(record.manualDecision!==null&&Number.isFinite(manual.getTime()))row.append(node('small','標記時間：'+manual.toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})));
        const check=input(row,'屬於確認預約文字','input',{type:'checkbox',checked:record.confirmed});check.parentElement.className='mobilerun-confirm';
        const apply=button(row,'儲存標記');apply.addEventListener('click',()=>void labelReply(record,check.checked));
        replyRecords.append(row);
      }
      syncReply();
    }
    async function labelReply(record,confirmed){
      if(view!==state||state.busy||replyBusy||!replyData||!replyData.reviewRecords?.some(r=>r.id===record.id&&r.revision===record.revision))return;
      const seq=++replySequence;replyBusy=true;lock(true);replyStatus.textContent='正在儲存標記…';
      try{
        const value=await request(prefix+'reply.label',{tenantId,recordId:record.id,revision:record.revision,confirmed});
        if(view===state&&seq===replySequence){
          if(!Array.isArray(value?.reviewRecords))throw Error('Invalid review records');
          replyData={...replyData,reviewRecords:value.reviewRecords};renderReplyRecords(value.reviewRecords);replyStatus.textContent='已儲存文字標記。';
        }
      }catch{if(view===state&&seq===replySequence){replyData=null;replyRecords.replaceChildren();replyStatus.textContent='無法確認標記，請重新讀取後再操作。';}}
      finally{if(view===state&&seq===replySequence){replyBusy=false;lock(false);}}
    }
    function readReply(value){
      if(typeof value?.enabled!=='boolean'||!Number.isInteger(value.intervalMinutes)||value.intervalMinutes<1||value.intervalMinutes>1440||!Array.isArray(value.rooms))
        throw Error('目前無法讀取辨識設定。');
      replyData=value;replyEnabled.checked=value.enabled;replyMinutes.value=String(value.intervalMinutes);
      replyRooms.textContent=value.rooms.length?'自動沿用此商家已設定的所有預約轉傳聊天室（'+value.rooms.length+' 個）。':'目前沒有已設定的預約轉傳聊天室；新增後自動沿用。';
      replyReviews.replaceChildren();
      for(const review of (Array.isArray(value.reviews)?value.reviews.slice(0,20):[])){
        const reason={source_unverified:'回覆來源待人工確認',read_uncertain:'讀取結果不明'}[review.reason];
        if(!reason||!Number.isInteger(review.count)||review.count<0)continue;
        const date=new Date(review.checkedAt);if(!Number.isFinite(date.getTime()))continue;
        replyReviews.append(node('p',reason+(review.count?' · '+review.count+' 筆':'')+' · '+date.toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})));
      }
      renderReplyRecords(value.reviewRecords);syncReply();
    }
    async function loadReply(){
      if(state.busy||replyBusy||view!==state)return;
      const seq=++replySequence;replyBusy=true;replyData=null;replyRecords.replaceChildren();lock(true);replyStatus.textContent='讀取中…';
      try{
        const value=await request(prefix+'reply.read',{tenantId});
        if(view===state&&seq===replySequence){readReply(value);replyStatus.textContent='';}
      }catch{if(view===state&&seq===replySequence)replyStatus.textContent='暫時無法讀取辨識設定。';}
      finally{if(view===state&&seq===replySequence){replyBusy=false;lock(false);}}
    }
    replySection.addEventListener('toggle',()=>{if(replySection.open&&!replyData)void loadReply();});
    replyReload.addEventListener('click',()=>void loadReply());
    replyEnabled.addEventListener('change',syncReply);
    replyForm.addEventListener('submit',async event=>{
      event.preventDefault();if(state.busy||replyBusy||!replyData||view!==state)return;
      const intervalMinutes=Number(replyMinutes.value);
      if(!Number.isInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>1440||
          (replyEnabled.checked&&!replyData.enabled&&!replyData.rooms.length)){
        replyStatus.textContent='請設定 1–1440 分鐘，首次啟用須先儲存預約轉傳聊天室。';return;
      }
      const seq=++replySequence;replyBusy=true;lock(true);replyStatus.textContent='正在儲存…';
      try{
        const value=await request(prefix+'reply.save',{tenantId,enabled:replyEnabled.checked,intervalMinutes,
          revision:replyData.revision??null});
        if(view===state&&seq===replySequence){readReply(value);replyStatus.textContent='已儲存辨識設定。';}
      }catch{if(view===state&&seq===replySequence){replyData=null;replyRecords.replaceChildren();replyStatus.textContent='無法確認是否儲存，請重新讀取後再操作。';}}
      finally{if(view===state&&seq===replySequence){replyBusy=false;lock(false);}}
    });
    panel.replaceChildren(header,introduction,form,quotaSection,replySection,footer);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,busy:false,switchTouched:false,quota:null};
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
      save.disabled=enabled.disabled=busy||!state.current;
      updateRoomControls();
      reload.disabled=close.disabled=busy;
      syncQuotaControls();syncReply();
    }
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
    function apply(data) {
      state.current=data;state.switchTouched=false;applyQuota(data.quota);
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
      replyData=null;replySection.open=false;replySection.hidden=data.testDispatchAvailable!==true;replyRooms.textContent='';replyReviews.replaceChildren();syncReply();
    }
    async function load() {
      const seq=++state.fetchSequence;
      state.current=null;replySection.hidden=true;replySection.open=false;replyReviews.replaceChildren();enabled.checked=false;state.switchTouched=false;state.quota=null;quotaSummary.textContent='額度讀取中';delete quotaSummary.dataset.exhausted;quotaInfo.textContent='';amount.value='';
      rooms.replaceChildren();listHint.textContent='';
      dispatchValue.textContent='讀取中';delete dispatchValue.dataset.state;
      lock(true);info.textContent='正在讀取聊天室設定…';
      try {
        const data=await request(prefix+'settings.read',{tenantId,includeQuota:true});
        if(current(seq))apply(data);
      } catch(error) {
        if(current(seq)){
          dispatchValue.textContent='目前無法確認';
          info.textContent=errorText(error,'暫時無法讀取聊天室設定。');
        }
      } finally {if(current(seq))lock(false);}
    }
    async function submit(event) {
      event.preventDefault();if(state.busy||!state.current)return;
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
      const seq=++state.fetchSequence;
      lock(true);info.textContent='正在儲存聊天室設定…';
      try{
        const data=await request(prefix+'settings.saveEnabled',{tenantId,
          epoch:state.current.epoch??null,revision:state.current.revision??null,names:list,enabled:forwarding,includeQuota:true});
        if(current(seq)){
          apply(data);
          const activation=data.activation;
          const ready=activation?.state==='active'||
            (activation?.state==='legacy'&&activation.enabled===true&&activation.contactAuthorizationRequired===false);
          info.textContent=!forwarding?'已儲存，這間商家不會轉傳新的預約通知。'
            :ready?'已儲存並啟用轉傳；不會補送既有預約。':'無法確認轉傳已啟用，請重新讀取設定。';
        }
      }catch(error){
        if(current(seq))info.textContent=errorText(error,'無法確認是否已儲存，請重新讀取再檢查。');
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
      if(!tenant){clear();return;}
      const title='LINE 預約轉傳設定｜'+tenant.name;
      if(view.heading.textContent!==title)view.heading.textContent=title;
    },
    open,
    clear,
  };
})();
