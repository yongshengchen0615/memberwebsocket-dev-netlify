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
  const dayMinutes=24*60;
  function schedulePreview(windows){
    if(windows===null)return {times:null};
    if(!Array.isArray(windows)||!windows.length||windows.length>dayMinutes)return {error:'請新增至少一個有效時段。'};
    const occupied=new Uint16Array(dayMinutes),times=[];
    const minute=time=>typeof time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
      ?Number(time.slice(0,2))*60+Number(time.slice(3)):null;
    for(const [index,row] of windows.entries()){
      const start=minute(row?.start),end=minute(row?.end),hours=row?.intervalHours,label='時段 '+(index+1);
      if(start===null||end===null)return {error:label+' 請填寫開始和結束時間。'};
      if(start===end)return {error:label+' 的開始和結束時間不可相同。'};
      if(!Number.isInteger(hours)||hours<1||hours>24)return {error:label+' 請輸入 1 至 24 的整數小時。'};
      // Mark each minute once, wrapping past midnight without restarting the interval.
      const duration=(end-start+dayMinutes)%dayMinutes;
      for(let offset=0;offset<duration;offset++){
        const t=(start+offset)%dayMinutes;
        if(occupied[t])return {error:label+' 與時段 '+occupied[t]+' 重疊，請調整時間。'};
        occupied[t]=index+1;
        if(offset%(hours*60)===0)times.push(t);
      }
    }
    const pad=value=>String(value).padStart(2,'0');
    return {times:times.sort((a,b)=>a-b).map(t=>pad(Math.floor(t/60))+':'+pad(t%60))};
  }
  function sameWindows(a,b){
    return a===b||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&
      a.every(({start,end,intervalHours},i)=>b[i].start===start&&b[i].end===end&&b[i].intervalHours===intervalHours);
  }
  function scheduleEditor(toggle,info,onSave){
    const fields=node('fieldset');fields.className='mobilerun-schedule';
    fields.setAttribute('aria-label','定時辨識時段');info.before(fields);
    const modes=node('div');modes.className='mobilerun-schedule-modes';
    function mode(title){
      const radio=input(modes,title,'input',{type:'radio',name:'rootRelaySchedule'});
      radio.parentElement.prepend(radio);
      return radio;
    }
    const allDay=mode('全天每小時'),custom=mode('自訂時段');
    const details=node('div');details.className='mobilerun-windows';
    const help=node('p','從開始時間起算，不含結束時間。結束時間較早代表跨日，時段可以相接。');
    help.className='hint';
    const list=node('ul');list.setAttribute('aria-label','辨識時段');
    details.append(help,list);
    const add=button(details,'新增時段');
    const preview=node('div');preview.className='mobilerun-schedule-preview';
    const caption=node('strong'),times=node('output');
    caption.setAttribute('aria-live','polite');times.setAttribute('aria-label','每日查驗時間');
    preview.append(caption,times);
    fields.append(modes,details,preview);
    const save=button(fields,'儲存辨識設定');save.classList.remove('secondary');
    const entries=[];
    let baseline,dirty=false;
    function draft(){
      return !custom.checked?null:entries.map(({start,end,hours})=>({
        start:start.value,end:end.value,intervalHours:hours.valueAsNumber
      }));
    }
    function refresh(){
      details.hidden=!custom.checked;
      add.disabled=entries.length>=dayMinutes;
      const windows=draft(),result=schedulePreview(windows);
      dirty=toggle.checked!==baseline.enabled||!sameWindows(windows,baseline.windows);
      save.disabled=!dirty||Boolean(result.error);
      info.textContent=dirty?'尚未儲存，變更將套用至全站。':'';
      preview.dataset.invalid=String(Boolean(result.error));
      caption.textContent=result.error||(toggle.checked?'查驗預覽':'啟用後查驗')+' · 台灣時間';
      if(result.times)caption.append(node('span','每日 '+result.times.length+' 次'));
      times.hidden=Boolean(result.error);
      times.textContent=result.error?'':result.times?result.times.join('、'):'全天每小時查驗，從上次定時查驗起算。';
    }
    function numberEntry(entry,index){
      const label='時段 '+(index+1);
      entry.title.textContent=label;
      entry.start.setAttribute('aria-label',label+' 開始時間');
      entry.end.setAttribute('aria-label',label+' 結束時間');
      entry.hours.setAttribute('aria-label',label+' 間隔小時');
      entry.remove.setAttribute('aria-label','刪除'+label);
    }
    function appendWindow(value){
      const row=node('li'),header=node('div'),title=node('strong'),controls=node('div');
      row.className='mobilerun-window';
      header.append(title);
      const remove=button(header,'刪除');
      const start=input(controls,'開始時間','input',{type:'time',value:value.start});
      const end=input(controls,'結束時間','input',{type:'time',value:value.end});
      const hours=input(controls,'間隔小時','input',{type:'number',min:1,max:24,step:1,inputMode:'numeric',value:value.intervalHours});
      const entry={title,start,end,hours,remove};
      numberEntry(entry,entries.length);entries.push(entry);
      row.append(header,controls);list.append(row);
      remove.addEventListener('click',()=>{
        const i=entries.indexOf(entry);
        entries.splice(i,1);row.remove();entries.forEach(numberEntry);
        refresh();(entries[i]?.start||add).focus();
      });
      return start;
    }
    add.addEventListener('click',()=>{
      const start=appendWindow({start:entries.at(-1)?.end.value||'',end:'',intervalHours:1});
      refresh();start.focus();
    });
    modes.addEventListener('change',()=>{
      if(custom.checked&&!entries.length)appendWindow({start:'09:00',end:'19:00',intervalHours:1});
      refresh();
    });
    list.addEventListener('input',refresh);
    save.addEventListener('click',()=>{
      if(save.disabled||fields.disabled)return;
      const windows=draft();
      if(!schedulePreview(windows).error)onSave(windows);
    });
    return {
      refresh,
      get dirty(){return dirty;},
      lock(disabled){fields.disabled=disabled;},
      load(value){
        baseline=value;toggle.checked=value.enabled;
        custom.checked=value.windows!==null;allDay.checked=!custom.checked;
        list.replaceChildren();entries.length=0;
        value.windows?.forEach(appendWindow);
        refresh();
      }
    };
  }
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
    const forceSection=node('section');forceSection.className='mobilerun-section';
    const force=input(forceSection,'強制傳送所有聊天室','input',{type:'checkbox',disabled:true});
    force.parentElement.className='mobilerun-confirm';
    const forceHint=node('p');forceHint.className='hint';forceHint.id='rootMerchantRelayForceHint';
    force.setAttribute('aria-describedby',forceHint.id);
    forceSection.append(forceHint);
    const forceInfo=live(forceSection);
    const hourlySection=node('section');hourlySection.className='mobilerun-section mobilerun-hourly-section';hourlySection.hidden=true;
    const hourlyContent=document.createDocumentFragment();
    hourlyContent.append(node('h3','LINE 預約回覆辨識'));
    const hourly=input(hourlyContent,'每小時開機辨識（全站）','input',{type:'checkbox',disabled:true});
    hourly.parentElement.className='mobilerun-confirm';
    const hourlyHint=node('p','沿用各商家已設定的聊天室與預約識別碼，不必逐筆授權；啟用後僅有仍待確認的有效轉傳預約時開機，轉傳時也會順便辨識。');
    hourlyHint.className='hint';hourlyContent.append(hourlyHint);
    const hourlyInfo=live(hourlyContent);
    const deskSection=node('section');deskSection.className='mobilerun-section';deskSection.hidden=true;
    const deskContent=document.createDocumentFragment();
    deskContent.append(node('h3','櫃檯批次確認預約'),node('p','僅套用到本商家。第一支手機查找 LINE 引用回覆，第二支手機從指定的圖文選單進入櫃檯，略過找不到的預約。'));
    const deskChat=input(deskContent,'櫃檯官方帳號聊天室完整名稱','input',{type:'text',maxLength:120,autocomplete:'off'});
    const deskMenu=input(deskContent,'圖文選單按鈕名稱','input',{type:'text',maxLength:120,autocomplete:'off'});
    const deskLimit=input(deskContent,'每次最多確認幾筆預約','input',{type:'number',min:1,step:1,inputMode:'numeric',value:'3'});
    const deskSave=button(deskContent,'儲存櫃檯設定'),deskRemove=button(deskContent,'停用櫃檯自動確認');
    const deskInfo=live(deskContent);
    function applyDesk(value){
      state.desk=null;
      if(!value){deskSection.hidden=true;return;}
      if(deskContent.hasChildNodes())deskSection.append(deskContent);
      deskSection.hidden=false;
      if(!Number.isInteger(value.limit)||value.limit<1||!(value.revision===null||typeof value.revision==='string')||
         !(value.chat===null&&value.menu===null||typeof value.chat==='string'&&typeof value.menu==='string'&&value.chat&&value.menu)){
        deskInfo.textContent='無法核對櫃檯設定，請重新讀取。';return;
      }
      state.desk=value;state.deskDirty=false;
      deskChat.value=value.chat??'';deskMenu.value=value.menu??'';deskLimit.value=String(value.limit);
      deskInfo.textContent=value.chat?'已設定每次最多確認 '+value.limit+' 筆。':'尚未啟用，第二支手機不會開機。';
    }
    for(const field of [deskChat,deskMenu,deskLimit])field.addEventListener('input',()=>{state.deskDirty=true;});
    deskSave.addEventListener('click',()=>saveDesk(false));
    deskRemove.addEventListener('click',()=>saveDesk(true));
    async function saveDesk(clearEntry){
      if(view!==state||state.busy||!state.desk)return;
      const limit=clearEntry?state.desk.limit:Number(deskLimit.value);
      const chat=clearEntry?null:deskChat.value.trim(),menu=clearEntry?null:deskMenu.value.trim();
      if(!Number.isInteger(limit)||limit<1||limit>2147483647||(!clearEntry&&(!chat||!menu))){
        deskInfo.textContent='請填入聊天室完整名稱、圖文選單按鈕名稱和正整數筆數。';return;
      }
      const revision=state.desk.revision,seq=++state.fetchSequence;
      lock(true);deskInfo.textContent='正在儲存櫃檯設定…';
      try{
        const saved=await request(prefix+'settings.desk',{tenantId,chat,menu,limit,revision});
        if(!current(seq))return;
        if(!saved?.revision||saved.revision===revision||saved.chat!==chat||saved.menu!==menu||saved.limit!==limit)
          throw Error('無法核對儲存結果。');
        applyDesk(saved);
      }catch(error){
        if(current(seq)){state.desk=null;deskInfo.textContent=errorText(error,'儲存失敗。')+' 請重新讀取。';}
      }finally{if(current(seq))lock(false);}
    }
    // One-time scoped TEST approval and explicit supervised backend batch.
    // The client never confirms individual bookings or sends notices. The backend validates the exact
    // merchant, room and already-forwarded pending references.
    const supervised=node('section');supervised.className='mobilerun-section';
    supervised.append(node('h3','一次性後端確認授權（TEST）'),
      node('p','限已核對原生回覆、已轉傳的待確認預約。僅授權所列識別碼，最多 10 筆，10 分鐘內有效；僅建立授權的操作不會確認或發送通知；另可明確授權後交由後端執行本批次。'));
    const supervisedRoom=input(supervised,'已授權聊天室完整名稱','input',{type:'text',maxLength:120});
    const supervisedCodes=input(supervised,'已核對的 10 碼預約識別碼（空格分隔）','input',{type:'text',maxLength:120,autocomplete:'off',spellcheck:false});
    const grantButton=button(supervised,'建立一次性授權');
    const executeButton=button(supervised,'授權並由後端確認與通知');
    const grantInfo=live(supervised);
    const grantOutput=node('code');grantOutput.hidden=true;supervised.append(grantOutput);
    panel.replaceChildren(header,introduction,form,forceSection,quotaSection,hourlySection,deskSection,supervised,footer);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,busy:false,switchTouched:false,quota:null,routeUnconfirmed:false,pendingDraft:null};
    state.force=null;state.forceUnconfirmed=false;state.hourly=null;state.hourlyAvailable=false;
    view=state;
    const current=(seq)=>view===state&&seq===state.fetchSequence;
    const approvedScope=()=>{
      const room=supervisedRoom.value.trim();
      const codes=supervisedCodes.value.trim().split(/\s+/u).map(code=>code.toLowerCase()).filter(Boolean);
      const business=tenant.slug;
      grantOutput.hidden=true;grantOutput.textContent='';
      if(!business||!room||!codes.length||codes.length>10||
        new Set(codes).size!==codes.length||codes.some(code=>!(/^[0-9a-f]{10}$/).test(code))){
        grantInfo.textContent='請填入聊天室及不重複的完整識別碼。';return null;
      }
      return {tenantId,business,room,codes};
    };
    grantButton.addEventListener('click',async()=>{
      if(view!==state||grantButton.disabled)return;
      const scope=approvedScope();if(!scope)return;
      const {business,room,codes}=scope;
      grantButton.disabled=true;executeButton.disabled=true;grantInfo.textContent='正在驗證原轉傳紀錄及授權…';
      try{
        const result=await request(prefix+'llm-supervised.authorize',{tenantId,business,room,codes});
        if(view!==state)return;
        if(typeof result?.grantId!=='string'||result.count!==codes.length||typeof result.expiresAt!=='string')
          throw Error('未能確認授權結果。');
        grantOutput.textContent=result.grantId;grantOutput.hidden=false;
        grantInfo.textContent='後端授權已建立；尚未確認預約或發送通知。有效至 '+new Date(result.expiresAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'});
      }catch(error){if(view===state)grantInfo.textContent=errorText(error,'無法建立授權，預約狀態不變。');}
      finally{if(view===state){grantButton.disabled=false;executeButton.disabled=false;}}
    });
    executeButton.addEventListener('click',async()=>{
      if(view!==state||executeButton.disabled)return;
      const scope=approvedScope();if(!scope)return;
      // One explicit execution per open panel. Never automatically replay,
      // including after an ambiguous response or navigation.
      executeButton.disabled=true;grantButton.disabled=true;
      grantInfo.textContent='後端正在驗證並執行本批次…';
      try{
        const result=await request(prefix+'llm-supervised.execute',scope);
        if(view!==state)return;
        const rows=result?.results;
        if(!Array.isArray(rows)||rows.length!==scope.codes.length||rows.some((row,i)=>
          row?.code!==scope.codes[i]||!['confirmed','not_confirmed','unknown','not_attempted'].includes(row.status)||
          (row.status==='confirmed'&&row.noticeQueued!==true)))throw Error('結果不明');
        const confirmed=rows.filter(row=>row.status==='confirmed').length;
        const details=rows.map(row=>row.code+'：'+({confirmed:'已確認，通知已排入',not_confirmed:'未確認',unknown:'結果不明',not_attempted:'未執行'}[row.status])).join('；');
        grantInfo.textContent='已確認且通知已排入：'+confirmed+' 筆。'+details+'。先核對實際預約與通知紀錄；不要直接重試。';
      }catch{
        if(view===state)grantInfo.textContent='無法確認批次結果。先核對實際預約與通知紀錄；不要直接重試。';
      }
    });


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
      for(const control of [deskChat,deskMenu,deskLimit,deskSave,deskRemove])control.disabled=busy||!state.desk||!state.current;
      if(!state.desk?.chat)deskRemove.disabled=true;
      save.disabled=enabled.disabled=busy||!state.current;
      updateRoomControls();
      reload.disabled=close.disabled=busy;
      syncQuotaControls();
      syncForce();syncHourly();
    }
    function syncHourly(){
      hourly.disabled=state.busy||!state.hourly;hourly.indeterminate=!state.hourly;
      if(state.schedule)state.schedule.lock(hourly.disabled);
      else hourly.checked=state.hourly?.enabled===true;
      // Keep the existing hidden section contract; mount no controls for historical responses.
      if(state.hourlyAvailable&&hourlyContent.hasChildNodes())hourlySection.append(hourlyContent);
      hourlySection.hidden=!state.hourlyAvailable;supervised.hidden=state.hourlyAvailable;
    }
    function hourlyValue(value){
      if(typeof value?.enabled!=='boolean'||typeof value.revision!=='string'||!value.revision.trim()||value.intervalMinutes!==60)return null;
      if(Object.hasOwn(value,'windows'))return schedulePreview(value.windows).error?null:value;
      return state.schedule?null:value;
    }
    function applyHourly(value){
      state.hourly=hourlyValue(value);
      if(state.hourly)state.hourlyAvailable=true;
      if(state.hourly&&Object.hasOwn(state.hourly,'windows')){
        if(!state.schedule){
          hourly.parentElement.replaceChildren(hourly,'定時開機辨識（全站）');
          hourlyHint.textContent='沒有已轉傳且仍待確認的有效預約，就不會定時開機。即使關閉定時辨識或在時段外，新預約和取消預約仍依原設定轉傳，並順便查驗回覆。';
          save.textContent='儲存轉傳設定';
          state.schedule=scheduleEditor(hourly,hourlyInfo,saveHourly);
        }
        state.schedule.load(state.hourly);
      }
      syncHourly();
    }
    hourly.addEventListener('change',()=>{
      if(state.schedule)state.schedule.refresh();
      else void saveHourly();
    });
    async function saveHourly(windows){
      if(view!==state||state.busy||!state.hourly)return;
      const enabled=hourly.checked,revision=state.hourly.revision,seq=++state.fetchSequence;
      const body={tenantId,enabled,revision};
      if(state.schedule)body.windows=windows;
      lock(true);hourlyInfo.textContent='正在儲存辨識設定…';
      try{
        const saved=hourlyValue(await request(prefix+'settings.hourly',body));
        if(!current(seq))return;
        if(!saved||saved.enabled!==enabled||state.schedule&&(!sameWindows(saved.windows,windows)||saved.revision===revision))
          throw Error('無法確認辨識設定，請重新讀取。');
        applyHourly(saved);
        hourlyInfo.textContent=state.schedule?'已儲存全站辨識設定，定時開機已'+(enabled?'啟用。':'停用。')
          :enabled?'已啟用每小時開機辨識。':'已停用定時開機辨識。';
      }catch(error){
        if(current(seq)){
          applyHourly(null);
          const message=errorText(error,'無法確認辨識設定。');
          hourlyInfo.textContent=message.includes('請重新讀取')?message:message+' 請重新讀取。';
        }
      }
      finally{if(current(seq))lock(false);}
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
    function apply(data,keepDraft=false) {
      state.current=data;state.switchTouched=false;applyQuota(data.quota);applyForce(data.forceAllRooms);state.forceUnconfirmed=false;
      if(!keepDraft||!state.deskDirty)applyDesk(data.desk);
      else if(state.desk?.revision!==data.desk?.revision){state.desk=null;deskInfo.textContent='櫃檯設定已變更，請重新讀取。';}
      if(!keepDraft||!state.schedule?.dirty)applyHourly(data.llmHourly);
      else if(state.hourly&&data.llmHourly?.revision!==state.hourly.revision){
        applyHourly(null);hourlyInfo.textContent='全站辨識設定可能已變更，請重新讀取。';
      }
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
      const seq=++state.fetchSequence;
      if((state.routeUnconfirmed||state.forceUnconfirmed)&&state.current)state.pendingDraft={names:draft(),enabled:enabled.checked};
      const preserve=state.pendingDraft;
      state.current=null;state.routeUnconfirmed=Boolean(preserve);enabled.checked=false;state.switchTouched=false;state.quota=null;quotaSummary.textContent='額度讀取中';delete quotaSummary.dataset.exhausted;quotaInfo.textContent='';amount.value='';
      state.force=null;forceInfo.textContent='';forceHint.textContent='讀取中';state.hourly=null;hourlyInfo.textContent='';
      rooms.replaceChildren();listHint.textContent='';
      dispatchValue.textContent='讀取中';delete dispatchValue.dataset.state;
      lock(true);info.textContent='正在讀取聊天室設定…';
      try {
        const data=await request(prefix+'settings.read',{tenantId,includeQuota:true});
        if(current(seq)){
          if(preserve&&!hasRouteVersion(data))throw Error('無法確認目前轉傳設定，已保留輸入；請重新讀取。');
          apply(data);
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
      if(!routeEdited&&!(forwarding&&list.length>0&&needsActivation(state.current))){
        info.textContent='沒有需要儲存的變更。';return;
      }
      const seq=++state.fetchSequence;
      lock(true);info.textContent='正在儲存聊天室設定…';
      try{
        const data=await request(prefix+'settings.saveEnabled',{tenantId,
          epoch:state.current.epoch??null,revision:state.current.revision??null,names:list,enabled:forwarding,includeQuota:true});
        if(current(seq)){
          if(!hasRouteVersion(data)||!data.configured||data.mode!==(forwarding?'dedicated':'off')||
            JSON.stringify(data.names)!==JSON.stringify(list))
              throw Error('無法確認轉傳設定，已保留輸入；請重新讀取。');
          apply(data,true);
          const activation=data.activation;
          const ready=activation?.state==='active'||
            (activation?.state==='legacy'&&activation.enabled===true&&activation.contactAuthorizationRequired===false);
          state.routeUnconfirmed=forwarding&&!ready;
          info.textContent=!forwarding?'已儲存，這間商家不會轉傳新的預約通知。'
            :ready?'已儲存並啟用轉傳；不會補送既有預約。':'無法確認轉傳已啟用，請重新讀取設定。';
        }
      }catch(error){
        if(current(seq)){
          const refused=error?.status===400&&error?.code==='RELAY_ROUTE_INVALID';
          if(!refused)state.routeUnconfirmed=true;
          info.textContent=errorText(error,'無法確認是否已儲存，請重新讀取再檢查。')+(refused?'':' 已保留輸入，請重新讀取。');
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
      if(!tenant){clear();return;}
      const title='LINE 預約轉傳設定｜'+tenant.name;
      if(view.heading.textContent!==title)view.heading.textContent=title;
    },
    open,
    clear,
  };
})();
