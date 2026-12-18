(() => {
  'use strict';
  const prefix='platform.root.mobilerun.';
  const modes={off:'不轉傳',dedicated:'此商家專用聊天室',shared:'使用共用聊天室'};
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
  function option(select,value,label) {
    const item=node('option',label); item.value=value; select.append(item);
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
    view.panel.hidden=true;view.panel.replaceChildren();view=null;
  }
  function mount(panel,request) {
    clear();
    const details=node('details'),summary=node('summary','LINE 預約轉傳設定');
    details.append(summary,node('p','僅測試站。設定不會補送既有預約；空清單不轉傳。請輸入 LINE 聊天室的完整名稱，最多 20 個。'));
    const scope=input(details,'設定對象','select');
    const form=node('form');
    details.append(form);
    const mode=input(form,'轉傳方式','select');
    for(const [value,name] of Object.entries(modes))option(mode,value,name);
    const names=input(form,'聊天室完整名稱（每行一個）','textarea',{rows:4,maxLength:2420,spellcheck:false});
    const listHint=node('p');listHint.className='hint';form.append(listHint);
    const approved=input(form,'確認聊天室成員均獲授權接收此設定所涵蓋的預約通知','input',{type:'checkbox'});
    approved.closest('label').className='mobilerun-confirm';
    const info=live(form),actions=node('div');
    actions.className='form-actions';form.append(actions);
    const reload=button(actions,'重新讀取'),save=button(actions,'儲存轉傳設定','submit');
    const report=node('section');
    report.append(node('h4','最近轉傳紀錄'));
    const filter=input(report,'依聊天室完整名稱篩選','input',{maxLength:120});
    const search=button(report,'查詢轉傳紀錄'),reportMessage=live(report),records=node('ul');
    report.append(records);const more=button(report,'載入更早紀錄');
    details.append(report);panel.replaceChildren(details);panel.hidden=false;
    const state={panel,scope,current:null,fetchSequence:0,reportSequence:0,busy:false,dirty:false,
      target:'',next:null,filterValue:'',signature:''};
    view=state;
    const current=(seq)=>view===state&&seq===state.fetchSequence;
    const scopeValue=()=>scope.value||null;

    function lock(busy) {
      state.busy=busy;
      scope.disabled=busy;mode.disabled=busy;names.disabled=busy;approved.disabled=busy;
      save.disabled=busy||!state.current;reload.disabled=busy;
    }
    function showListScope() {
      listHint.textContent=scopeValue()
        ? (mode.value==='dedicated'?'這裡編輯此商家專用清單。':'這裡只預存商家專用清單。要改共用名單，請在上方選「全站共用聊天室」。')
        : '這裡編輯全站共用清單，只影響明確選擇使用共用聊天室的商家。';
    }
    function apply(data) {
      state.current=data;state.dirty=false;
      mode.closest('label').hidden=!scopeValue();
      mode.value=data.mode||'off';showListScope();
      names.value=(data.names||[]).join('\n');
      approved.checked=false;
      info.textContent=scopeValue()
        ? (!data.configured ? '尚未儲存商家模式。既有測試轉傳仍依原設定。' : (data.testDispatchAvailable?'商家模式已設定。實際轉傳仍需測試站啟用。':'可預先設定；此商家目前未開放實際轉傳。'))
        : '共用清單只套用到明確選擇「使用共用聊天室」的商家。';
    }
    function resetReport() {
      state.reportSequence++;state.next=null;filter.value='';state.filterValue='';
      records.replaceChildren();reportMessage.textContent='';more.hidden=true;search.disabled=false;
      report.hidden=!scopeValue();
    }
    async function load() {
      const seq=++state.fetchSequence;
      state.current=null;state.target=scope.value;state.dirty=false;
      lock(true);info.textContent='正在讀取聊天室設定…';
      resetReport();
      try {
        const data=await request(prefix+'settings.read',{tenantId:scopeValue()});
        if(!current(seq))return;
        apply(data);
        if(scopeValue()) void readReport();
      } catch(error) {
        if(current(seq))info.textContent=errorText(error,'暫時無法讀取聊天室設定。');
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
      const tenantId=scopeValue();if(!tenantId)return;
      const seq=++state.reportSequence,query=append?state.filterValue:filter.value.trim();
      const cursor=append?state.next:null;
      if(append&&!cursor)return;
      if(!append){records.replaceChildren();state.next=null;state.filterValue=query;}
      more.hidden=true;reportMessage.textContent='正在讀取轉傳紀錄…';
      search.disabled=true;
      try{
        const response=await request(prefix+'reports',{tenantId,chat:query||null,
          before:cursor?.createdAt??null,beforeId:cursor?.id??null});
        if(view!==state||state.reportSequence!==seq||scopeValue()!==tenantId)return;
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
      const selectedMode=scopeValue()?mode.value:null;
      if((selectedMode==='shared'||(selectedMode!=='off'&&list.length>0))&&!approved.checked){
        info.textContent='先確認聊天室成員均獲授權接收通知。';approved.focus();return;
      }
      const seq=++state.fetchSequence;
      lock(true);info.textContent='正在儲存聊天室設定…';
      try{
        const data=await request(prefix+'settings.save',{tenantId:scopeValue(),mode:selectedMode,
          epoch:state.current.epoch??null,revision:state.current.revision??null,names:list,
          confirmRecipients:approved.checked});
        if(current(seq)){
          apply(data);info.textContent='聊天室設定已儲存。不會補送既有預約。';
        }
      }catch(error){
        if(current(seq))info.textContent=errorText(error,'無法確認是否已儲存，請重新讀取再檢查。');
      }finally{if(current(seq))lock(false);}
    }
    form.addEventListener('submit',submit);
    report.hidden=true;more.hidden=true;lock(false);
    names.addEventListener('input',()=>{state.dirty=true;approved.checked=false;});
    mode.addEventListener('change',()=>{state.dirty=true;approved.checked=false;showListScope();});
    scope.addEventListener('change',()=>{
      if(state.dirty){scope.value=state.target;info.textContent='先儲存或重新讀取目前設定，再切換商家。';return;}
      void load();
    });
    details.addEventListener('toggle',()=>{if(details.open&&!state.current&&!state.busy)void load();});
    reload.addEventListener('click',()=>void load());
    search.addEventListener('click',()=>void readReport());
    more.addEventListener('click',()=>void readReport(true));
    state.update=tenants=>{
      const choices=tenants.filter(t=>t?.id&&t?.name).map(t=>[String(t.id),String(t.name)]);
      const signature=JSON.stringify(choices);
      if(signature===state.signature)return;
      state.signature=signature;
      const previous=scope.value;
      scope.replaceChildren();option(scope,'','全站共用聊天室');
      for(const [key,label] of choices)option(scope,key,label);
      if(choices.some(([key])=>key===previous))scope.value=previous;
      else if(previous){
        state.dirty=false;void load();
      }
    };
  }
  window.RootMobilerunSettings={
    sync(panel,request,tenants,allowed){
      if(!allowed||!panel){clear();return;}
      if(view?.panel!==panel)mount(panel,request);
      view.update(Array.isArray(tenants)?tenants:[]);
    },
    clear,
  };
})();
