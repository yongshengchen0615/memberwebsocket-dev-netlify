(() => {
  'use strict';
  const maxRooms=20,maxRoomNameLength=120;
  const prefix='platform.root.mobilerun.';
  const statusLabels={queued:'待傳送',submitting:'送出中',running:'傳送中',sent:'已送出',review:'待人工檢查',cancelled:'未傳送'};
  const reasonLabels={chat_not_found:'找不到聊天室',chat_ambiguous:'聊天室名稱重複',login_required:'LINE 需要重新登入',
    contact_authorization_missing:'未授權收件，未送出',uncertain:'無法確認送出，不自動重送',route_revoked:'已移除或撤銷收件權限',quota_exhausted:'點數不足，未轉傳',booking_cancelled:'預約已取消，未轉傳'};
  const modeLabels={legacy:'原測試聊天室',dedicated:'商家專用',shared:'共用'};
  const timezone=new Intl.DateTimeFormat('zh-TW',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Taipei'});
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
    const introduction=node('p','僅測試站。每間商家最多可儲存 20 個聊天室。啟用並儲存後會向這些聊天室轉傳符合條件的預約通知（含姓名與電話）。請只填可接收資料的聊天室；關閉後仍保留名單，刪除所有聊天室也可停用。不影響原 LINE 通知，不補送舊預約。');
    const dispatchStatus=node('p');
    dispatchStatus.append(node('strong','轉傳狀態：'));
    const dispatchValue=node('span','讀取中');dispatchValue.id='rootMerchantRelayDispatch';
    dispatchValue.setAttribute('aria-live','polite');dispatchStatus.append(dispatchValue);
    const form=node('form');
    const enabled=input(form,'啟用 LINE 預約轉傳','input',{type:'checkbox',disabled:true});
    enabled.parentElement.className='mobilerun-confirm';
    const listTitle=node('h3','聊天室完整名稱');listTitle.className='mobilerun-room-title';
    const rooms=node('ul');rooms.className='mobilerun-room-list';rooms.setAttribute('aria-label',listTitle.textContent);
    const empty=node('p','尚無專用聊天室。');empty.className='hint';
    form.append(listTitle,rooms,empty);
    const add=button(form,'新增聊天室');add.classList.add('mobilerun-room-add');
    const listHint=node('p');listHint.className='hint';form.append(listHint);
    const info=live(form),actions=node('div');
    actions.className='form-actions';form.append(actions);
    const reload=button(actions,'重新讀取'),save=button(actions,'儲存並啟用轉傳','submit');
    const quotaSection=node('section');quotaSection.append(node('h3','轉傳點數額度'));
    const quotaSummary=node('p','額度讀取中');quotaSummary.setAttribute('aria-live','polite');quotaSection.append(quotaSummary);
    quotaSection.append(node('p','此為商家轉傳點數，不是手機 Credits。每個聊天室確認送出扣 1 點；未確認先保留。'));
    const quotaLimit=input(quotaSection,'設定轉傳額度（0＝不限）','input',{type:'number',min:0,max:2147483647,step:1});
    const quotaSave=button(quotaSection,'儲存額度');
    const quotaTopup=input(quotaSection,'手動補點','input',{type:'number',min:1,max:2147483647,step:1});
    const quotaAdd=button(quotaSection,'補充點數'),quotaInfo=live(quotaSection);
    const report=node('section');
    report.append(node('h3','最近轉傳紀錄'));
    const filter=input(report,'依聊天室完整名稱篩選','input',{maxLength:120});
    const search=button(report,'查詢轉傳紀錄'),reportMessage=live(report),records=node('ul');
    report.append(records);const more=button(report,'載入更早紀錄');
    panel.replaceChildren(header,introduction,dispatchStatus,form,quotaSection,report);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,reportSequence:0,busy:false,
      next:null,filterValue:'',switchTouched:false,quota:null};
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
      syncSaveLabel();
    }
    let roomId=0;
    function addRoom(name='',editing=false) {
      const row=node('li');row.className='mobilerun-room';
      const label=node('label'),caption=node('span');
      caption.id='rootMerchantRelayRoom'+(++roomId);
      const field=Object.assign(node('input'),{type:'text',value:name,maxLength:maxRoomNameLength,spellcheck:false,readOnly:!editing});
      label.append(caption,field);row.append(label);
      const controls=node('div');controls.className='mobilerun-room-actions';row.append(controls);
      const edit=button(controls,editing?'完成修改':'修改'),remove=button(controls,'刪除');
      row.addEventListener('input',changed);
      edit.addEventListener('click',()=>{
        field.readOnly=!field.readOnly;
        edit.textContent=field.readOnly?'修改':'完成修改';
        if(!field.readOnly)field.focus();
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
    function syncSaveLabel() {
      save.textContent=enabled.checked&&draft().length?'儲存並啟用轉傳':'儲存聊天室設定';
    }
    function lock(busy) {
      state.busy=busy;
      save.disabled=enabled.disabled=busy||!state.current;
      updateRoomControls();
      reload.disabled=close.disabled=busy;
      syncSaveLabel();syncQuotaControls();
    }
    function syncQuotaControls() {
      const locked=state.busy||!state.quota;
      quotaLimit.disabled=quotaSave.disabled=locked;
      quotaTopup.disabled=quotaAdd.disabled=locked||state.quota?.unlimited!==false;
    }
    function applyQuota(value) {
      state.quota=value&&typeof value.unlimited==='boolean'&&(value.unlimited||Number.isSafeInteger(value.available)&&value.available>=0)
        &&Number.isSafeInteger(value.reserved)&&value.reserved>=0?value:null;
      const q=state.quota;
      quotaSummary.textContent=!q?'目前無法確認轉傳額度，請重新讀取。':q.unlimited?'可轉傳點數：不限':`可轉傳點數：剩 ${q.available} 點`;
      if(q?.reserved>0)quotaSummary.append(node('span',`（保留 ${q.reserved} 點）`));
      syncQuotaControls();
    }
    async function saveQuota(operation,field) {
      if(state.busy||!state.quota)return;
      const value=field.value.trim()===''?NaN:Number(field.value);
      if(!Number.isSafeInteger(value)||value<0||value>2147483647||(operation==='topup'&&value===0)){
        quotaInfo.textContent='請輸入有效的整數點數。';field.focus();return;
      }
      const revision=state.quota.revision??null,seq=++state.fetchSequence;
      lock(true);quotaInfo.textContent='正在儲存轉傳額度…';
      try{
        const data=await request(prefix+'quota',{tenantId,operation,value,revision});
        if(current(seq)){applyQuota(data);field.value='';quotaInfo.textContent=state.quota?'已儲存轉傳額度。':'無法確認額度，請重新讀取。';}
      }catch(error){if(current(seq)){applyQuota(null);quotaInfo.textContent=errorText(error,'無法確認是否已儲存，請重新讀取。');}}
      finally{if(current(seq))lock(false);}
    }
    quotaSave.addEventListener('click',()=>void saveQuota('set',quotaLimit));
    quotaAdd.addEventListener('click',()=>void saveQuota('topup',quotaTopup));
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
      syncSaveLabel();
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
      const seq=++state.fetchSequence;
      state.current=null;enabled.checked=false;state.switchTouched=false;state.quota=null;quotaSummary.textContent='額度讀取中';quotaInfo.textContent='';
      rooms.replaceChildren();listHint.textContent='';
      dispatchValue.textContent='讀取中';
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
    function card(row) {
      const item=node('li');
      const title=node('strong',row.destination);
      const when=new Date(row.createdAt);
      const meta=[Number.isFinite(+when)?timezone.format(when):'',row.eventKind==='cancelled'?'取消預約':'新預約',
        modeLabels[row.mode]||'',row.bookingId?'預約 '+row.bookingId:''].filter(Boolean).join(' · ');
      item.append(title,node('p',meta),node('span',statusLabels[row.status]||'未確認'));
      if(reasonLabels[row.reason])item.append(node('p',reasonLabels[row.reason]));
      const progress=row.eventProgress;
      if(Number.isInteger(progress?.total)&&Number.isInteger(progress.sent)){
        const summary=progress.complete?'全部聊天室已送出':progress.pending>0?'仍有聊天室待處理':'有聊天室未送出';
        item.append(node('p',`${summary}（${progress.sent}/${progress.total}）`));
      }
      return item;
    }
    async function readReport(append=false) {
      if(search.disabled)return;
      const seq=++state.reportSequence,query=append?state.filterValue:filter.value.trim();
      const cursor=append?state.next:null;
      if(append&&!cursor)return;
      if(!append){records.replaceChildren();state.next=null;state.filterValue=query;}
      more.hidden=true;reportMessage.textContent='正在讀取轉傳紀錄…';
      search.disabled=true;
      try{
        const response=await request(prefix+'reports',{tenantId,chat:query||null,
          before:cursor?.createdAt??null,beforeId:cursor?.id??null});
        if(view!==state||state.reportSequence!==seq)return;
        const rows=Array.isArray(response.rows)?response.rows:[];
        for(const row of rows)records.append(card(row));
        state.next=response.hasMore?rows.at(-1)||null:null;
        more.hidden=!state.next;
        reportMessage.textContent=records.children.length?'':'沒有符合的轉傳紀錄。';
      }catch(error){
        if(view===state&&state.reportSequence===seq){
          reportMessage.textContent=errorText(error,'暫時無法讀取轉傳紀錄。');more.hidden=!state.next;
        }
      }finally{if(view===state&&state.reportSequence===seq)search.disabled=false;}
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
    search.addEventListener('click',()=>void readReport());
    more.addEventListener('click',()=>void readReport(true));
    more.hidden=true;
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
