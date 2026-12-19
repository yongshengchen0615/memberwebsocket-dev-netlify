(() => {
  'use strict';
  const prefix='platform.root.mobilerun.';
  const statusLabels={queued:'待傳送',submitting:'送出中',running:'傳送中',sent:'已送出',review:'待人工檢查',cancelled:'未傳送'};
  const reasonLabels={chat_not_found:'找不到聊天室',chat_ambiguous:'聊天室名稱重複',login_required:'LINE 需要重新登入',
    uncertain:'無法確認送出，不自動重送',route_revoked:'已移除或撤銷收件權限'};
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
    const introduction=node('p','僅測試站。每行輸入一個 LINE 聊天室的完整名稱，最多 20 個。清空後儲存會停止此商家的轉傳，不會補送既有預約。');
    const dispatchStatus=node('p');
    dispatchStatus.append(node('strong','轉傳狀態：'));
    const dispatchValue=node('span','讀取中');dispatchValue.id='rootMerchantRelayDispatch';
    dispatchValue.setAttribute('aria-live','polite');dispatchStatus.append(dispatchValue);
    const form=node('form');
    const names=input(form,'聊天室完整名稱（每行一個）','textarea',{rows:4,maxLength:2420,spellcheck:false});
    const listHint=node('p');listHint.className='hint';form.append(listHint);
    const approved=input(form,'確認這些聊天室的所有成員均可接收本商家的新預約及取消通知（含姓名與電話）','input',{type:'checkbox'});
    approved.closest('label').className='mobilerun-confirm';
    const info=live(form),actions=node('div');
    actions.className='form-actions';form.append(actions);
    const reload=button(actions,'重新讀取'),save=button(actions,'儲存轉傳設定','submit');
    const activationButton=button(actions,'開通轉傳');activationButton.hidden=true;
    const report=node('section');
    report.append(node('h3','最近轉傳紀錄'));
    const filter=input(report,'依聊天室完整名稱篩選','input',{maxLength:120});
    const search=button(report,'查詢轉傳紀錄'),reportMessage=live(report),records=node('ul');
    report.append(records);const more=button(report,'載入更早紀錄');
    panel.replaceChildren(header,introduction,dispatchStatus,form,report);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,reportSequence:0,busy:false,
      next:null,filterValue:''};
    view=state;
    const current=(seq)=>view===state&&seq===state.fetchSequence;

    function syncActivation() {
      const activation=state.current?.activation;
      activationButton.hidden=!activation||activation.state==='legacy'||activation.state==='unavailable'&&!activation.enabled;
      activationButton.textContent=activation?.enabled?'停止轉傳':'開通轉傳';
      const savedNames=(state.current?.names||[]).join('\n');
      activationButton.disabled=state.busy||names.value!==savedNames||
        (!activation?.enabled&&activation?.state!=='inactive'&&
          !(activation?.state==='authorization_required'&&approved.checked));
    }
    function lock(busy) {
      state.busy=busy;
      names.disabled=approved.disabled=save.disabled=busy||!state.current;
      reload.disabled=close.disabled=busy;
      syncActivation();
    }
    function apply(data) {
      state.current=data;
      names.value=(data.names||[]).join('\n');
      approved.checked=false;
      dispatchValue.textContent=data.testDispatchAvailable===false?'尚未開放'
        :data.testDispatchAvailable!==true?'目前無法確認'
          :data.configured===false?'沿用原轉傳設定'
            :data.mode==='off'?'已停用'
              :data.mode==='shared'?'沿用舊共用設定'
                :data.mode==='dedicated'?'已設定專用聊天室':'目前無法確認';
      const activationLabels={unavailable:'尚未開放',route_required:'尚未設定專用聊天室',
        authorization_required:data.activation?.enabled?'部分或全部聊天室的授權已失效':'等待收件授權',
        inactive:'已授權，尚未開通',active:'轉傳已開通'};
      if(data.activation?.state&&Object.hasOwn(activationLabels,data.activation.state))
        dispatchValue.textContent=activationLabels[data.activation.state];
      listHint.textContent=data.mode==='shared'
        ? '目前沿用舊共用設定。未儲存前不會更動收件人；欄位只顯示此商家專用名單。儲存名單後會改用此名單，空白則停用。'
        : data.configured===false
          ? '尚未儲存商家設定。未儲存前保留現有轉傳。'
          : data.mode==='off'
            ? '此商家目前設定為不轉傳。'
            : data.testDispatchAvailable?'目前使用此商家專用聊天室。':'可以預先設定；此商家目前未開放實際轉傳。';
      info.textContent='';
    }
    async function load() {
      const seq=++state.fetchSequence;
      state.current=null;
      names.value='';approved.checked=false;listHint.textContent='';
      dispatchValue.textContent='讀取中';
      lock(true);info.textContent='正在讀取聊天室設定…';
      try {
        const data=await request(prefix+'settings.read',{tenantId});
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
      const list=names.value.split(/\r?\n/u).map(name=>name.trim()).filter(Boolean);
      if(list.length>20||list.some(name=>name.length>120)||new Set(list).size!==list.length){
        info.textContent='每行一個完整名稱，最多 20 個且不可重複。';return;
      }
      const selectedMode=list.length?'dedicated':'off';
      if(list.length&&!approved.checked){
        info.textContent='先確認聊天室成員均獲授權接收通知。';approved.focus();return;
      }
      const seq=++state.fetchSequence;
      lock(true);info.textContent='正在儲存聊天室設定…';
      try{
        const data=await request(prefix+'settings.save',{tenantId,mode:selectedMode,
          epoch:state.current.epoch??null,revision:state.current.revision??null,names:list,
          confirmRecipients:approved.checked});
        if(current(seq)){
          const confirmed=approved.checked&&Array.isArray(data.names)
            &&data.names.length===list.length&&data.names.every((name,index)=>name===list[index]);
          apply(data);
          approved.checked=confirmed;
          syncActivation();
          const activation=data.activation;
          info.textContent=!list.length?'已儲存，這間商家不會轉傳新的預約通知。'
            : activation?.state==='authorization_required'&&activation.enabled
              ? '聊天室已儲存。名單變更後，請先停止轉傳，再確認授權並重新開通。'
              : !activationButton.hidden&&(activation?.state==='authorization_required'||activation?.state==='inactive')
                ? '聊天室已儲存。點「開通轉傳」後，才會開始轉傳新的預約與取消。'
                : data.testDispatchAvailable===false
                  ? '聊天室設定已儲存。此商家尚未開放轉傳，不會傳送預約通知。'
                  : '聊天室設定已儲存。不會補送既有預約。';
        }
      }catch(error){
        if(current(seq))info.textContent=errorText(error,'無法確認是否已儲存，請重新讀取再檢查。');
      }finally{if(current(seq))lock(false);}
    }
    async function toggleActivation() {
      if(activationButton.hidden||activationButton.disabled||state.busy||!state.current)return;
      const enabled=!state.current.activation.enabled,seq=++state.fetchSequence;
      lock(true);
      info.textContent=enabled?'正在檢查授權並開通轉傳…':'正在停止此商家的轉傳…';
      try{
        const data=await request(prefix+'settings.activation',{tenantId,enabled,
          epoch:enabled?state.current.epoch:null,revision:enabled?state.current.revision:null,
          ...(enabled&&approved.checked?{confirmRecipients:true}:{})});
        if(current(seq)){
          apply(data);
          info.textContent=enabled
            ? data.activation?.state==='active'?'已開通轉傳，不會補送既有預約。':'未確認開通，請確認目前的轉傳狀態。'
            : '已停止新的轉傳，聊天室名單仍保留。';
        }
      }catch(error){
        if(current(seq))info.textContent=errorText(error,'無法確認是否已變更，請重新讀取設定。');
      }finally{if(current(seq))lock(false);}
    }
    activationButton.addEventListener('click',()=>void toggleActivation());
    form.addEventListener('submit',submit);
    approved.addEventListener('change',syncActivation);
    names.addEventListener('input',()=>{approved.checked=false;syncActivation();});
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
