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
    view.disposeCheck?.();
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
    panel.replaceChildren(header,introduction,form,forceSection,quotaSection,footer);
    panel.setAttribute('aria-labelledby',heading.id);
    const state={panel,tenantId,heading,current:null,fetchSequence:0,busy:false,switchTouched:false,quota:null,routeUnconfirmed:false,pendingDraft:null};
    state.force=null;state.forceUnconfirmed=false;
    view=state;
    const current=(seq)=>view===state&&seq===state.fetchSequence;

    const names=()=>Array.from(rooms.querySelectorAll('input'));
    const draft=()=>names().map(field=>field.value);
    // The existing read API supplies route/list revisions, not a deployment
    // version or an OA trial permit. Never apply this second read to the form.
    if(window.location?.origin==='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app'){
      const box=node('details'),summary=node('summary','單筆預約測試前核對');
      box.className='mobilerun-section';
      box.append(summary,node('p','核對只會讀取已儲存的設定與點數，無法驗證部署版本，不會啟動測試。'));
      const check=button(box,'核對轉傳設定'),result=live(box);
      const trial=node('section');
      trial.append(node('h3','單筆測試｜僅限原總管'),node('p','取得本人逐筆授權並核對 TEST 版本後，請等本人在會員頁準備完成。無須傳送編號。關閉視窗不會撤銷授權。'));
      const read=button(trial,'讀取本人準備編號');
      const arm=button(trial,'啟動單筆測試'),observe=button(trial,'只觀察引用');
      const confirm=button(trial,'確認並通知會員'),revoke=button(trial,'撤銷單筆測試');
      box.append(trial);
      panel.insertBefore(box,form);
      let generation=0,reading=false,scopeChanged=false;
      const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
      const scope=t=>JSON.stringify([t.id,t.version,t.accessRevokedBefore,t.expiresAt]);
      const originalScope=scope(tenant);
      const validShop=t=>uuid(t.id)&&Number.isSafeInteger(t.version)&&t.version>0&&t.status==='active'&&
        t.expired===false&&(t.expiresAt===null||Date.parse(t.expiresAt)>Date.now())&&t.features?.booking===true&&
        t.capabilities?.dataPlaneVerified===true&&scope(t)===originalScope;
      const dirty=()=>state.pendingDraft||state.switchTouched||amount.value!==''||amount.validity.badInput||
        names().some(field=>!field.readOnly)||enabled.checked!==routeEnabled(state.current)||
        JSON.stringify(draft())!==JSON.stringify(state.current.names);
      const stop=reason=>{result.textContent='停止核對。'+reason;};
      // This dialog never receives a device permit. Bind the first attempt
      // to one request; only a fresh positive response advances the sequence.
      let next='',prepared='',attempted=false,pending=false;
      const validCode=value=>typeof value==='string'&&/^BOOK-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
      const refresh=()=>{
        const busy=reading||state.busy||pending;
        check.disabled=busy||!state.current||scopeChanged||attempted;
        read.disabled=busy||scopeChanged||attempted||!!prepared;
        const blocked=busy||scopeChanged||!prepared||!state.current;
        arm.disabled=blocked||next!=='arm';
        observe.disabled=blocked||next!=='observe';
        confirm.disabled=blocked||next!=='confirm';
        revoke.disabled=busy||!prepared;
      };
      const halted='已停止。請先核對預約及通知紀錄，勿重送。';
      const invalidate=()=>{
        generation++;
        next='';
        if(prepared)attempted=true;
        refresh();
        if(scopeChanged)stop('商家版本或授權已改變，請關閉後重新選擇商家。');
        else result.textContent=prepared&&box.open?halted:'';
      };
      const navigation=new AbortController();
      for(const event of ['pagehide','popstate','hashchange'])
        window.addEventListener(event,clear,{signal:navigation.signal});
      state.disposeCheck=()=>{navigation.abort();prepared='';};
      state.syncCheck=t=>{
        if(!validShop(t)){scopeChanged=true;invalidate();}
      };
      state.resetCheck=invalidate;
      state.refreshCheck=refresh;
      amount.addEventListener('input',invalidate);
      box.addEventListener('toggle',()=>{if(!box.open)invalidate();});
      function snapshot(data){
        const a=data?.activation,q=data?.quota,f=forceValue(data?.forceAllRooms);
        if(!hasRouteVersion(data)||!data.configured||data.mode!=='dedicated'||
           !uuid(data.epoch)||!uuid(data.revision)||('tenantId' in data&&data.tenantId!==tenantId)||
           data.names.length!==1||data.names[0]!==data.names[0].trim()||
           /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(data.names[0])||
           a.state!=='active'||!a.enabled||('contactAuthorizationRequired' in a&&a.contactAuthorizationRequired!==false)||
           f?.eligibleRooms!==1||(f.revision!==null&&!uuid(f.revision)))return null;
        if(q?.reserved!==0||!(q.unlimited===true&&q.available===null&&q.remaining===null&&(q.revision===null||uuid(q.revision))||
           q.unlimited===false&&uuid(q.revision)&&Number.isSafeInteger(q.available)&&q.available>=1&&q.available<=2147483647&&q.remaining===q.available))return null;
        return JSON.stringify([data.epoch,data.revision,data.names[0],f.enabled,f.revision,q.revision,q.unlimited,q.available]);
      }
      check.addEventListener('click',async()=>{
        if(check.disabled||!box.open)return;
        next='';refresh();
        if(!validShop(tenant)||state.routeUnconfirmed||state.forceUnconfirmed)
          return stop('無法確認商家或設定版本，請重新讀取。');
        if(dirty())return stop('仍有未儲存的輸入，已保留草稿。');
        const seq=state.fetchSequence,turn=++generation;
        const liveRead=()=>current(seq)&&panel.open&&box.open&&turn===generation;
        const before=snapshot({...state.current,quota:state.quota,forceAllRooms:state.force});
        reading=true;refresh();result.textContent='正在核對已儲存的設定…';
        try{
          const data=await request(prefix+'settings.read',{tenantId,includeQuota:true},liveRead);
          if(!liveRead())return;
          if(!validShop(tenant)||dirty()||!before||snapshot(data)!==before)
            return stop('請重新讀取，確認設定版本、單一專用聊天室及授權，且有可用點數、無保留點數。');
          next='arm';
          const balance=data.quota.unlimited?'不限點數':'可用 '+data.quota.available+' 點';
          result.textContent='設定版本一致。1 個專用聊天室已獲授權，'+balance+'，保留 0 點。尚未核准，仍須逐筆許可並核對原件。';
        }catch{if(liveRead())stop('無法確認最新設定或授權，已保留原有輸入。');}
        finally{reading=false;refresh();}
      });

      const stepScope=(seq=state.fetchSequence,turn=generation)=>()=>
        current(seq)&&panel.open&&box.open&&turn===generation;
      read.onclick=async()=>{
        const active=stepScope();
        if(read.disabled||!active())return;
        pending=true;refresh();result.textContent='正在讀取本次準備…';
        try{
          const data=await request('platform.mobilerun.oa.step',{tenantId,step:'pending'},active);
          if(!active())return;
          if(!validCode(data?.requestId)||Object.keys(data).length!==2||
             !['approved','armed','bound','observe','confirm'].includes(data.stage))throw Error();
          prepared=data.requestId;
          if(data.stage!=='approved'||!validShop(tenant)){
            attempted=true;next='';result.textContent='僅可撤銷。'+halted;return;
          }
          result.textContent='已讀取本人唯一準備編號。'+(next==='arm'?'尚未啟動。':'啟動前須先核對轉傳設定。');
        }catch{
          if(active()){
            attempted=true;next='';
            result.textContent='無法核實本人準備，已停止。請由核准者查核及撤銷，勿重送。';
          }
        }finally{pending=false;refresh();}
      };
      async function runStep(step,control,question,expected,following,message){
        const requestId=prepared,active=stepScope();
        const ready=()=>active()&&!control.disabled&&requestId&&requestId===prepared&&
          (step==='revoke'||(next===step&&validShop(tenant)&&!dirty()));
        if(!ready()||!window.confirm(question)||!ready())return;
        attempted=true;pending=true;next='';refresh();
        result.textContent='正在處理，請勿重送。';
        try{
          const data=await request('platform.mobilerun.oa.step',{tenantId,requestId,step},active);
          if(!active())return;
          if(!data||Object.keys(data).length!==Object.keys(expected).length||
             !Object.entries(expected).every(([key,value])=>data[key]===value)||
             (step!=='revoke'&&(!validShop(tenant)||dirty()))){
            result.textContent=halted;return;
          }
          next=following;
          if(step==='revoke')prepared='';
          result.textContent=message;
        }catch{if(active())result.textContent=halted;}
        finally{pending=false;refresh();}
      }
      arm.onclick=()=>runStep('arm',arm,
        '已核對同一商家、指定會員、裝置、官方帳號與本次準備，且已取得單筆授權？只在會員送出前啟動。',
        {stage:'armed'},'observe','已啟動。請等會員送出這一筆，親自核對原件與櫃檯的原生引用回覆。');
      observe.onclick=()=>runStep('observe',observe,
        '已在指定裝置和官方帳號全程核對同一筆預約原件及原生引用，沒有其他人介入？此次只觀察，不確認或通知。',
        {stage:'observe',matched:1,confirmed:0},'confirm','觀察配對 1 筆，確認 0 筆。先核對仍待確認且沒有新增通知。');
      confirm.onclick=()=>runStep('confirm',confirm,
        '已複核同一原件、仍待確認且未新增通知，並已另行取得本人同意確認此筆預約及通知指定會員？此操作無法撤回。',
        {stage:'confirm',matched:1,confirmed:1},'','已確認 1 筆。請另查通知受理紀錄及會員實收，再撤銷測試。');
      revoke.onclick=()=>runStep('revoke',revoke,
        '撤銷本次測試授權？已完成的預約操作或已送出的通知無法撤回。',
        {stage:'revoked'},'','已撤銷本次測試授權，請核對紀錄。');
    }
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
      state.resetCheck?.();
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
        if(field.readOnly){state.resetCheck?.();original=field.value;setEditing(true);field.focus();}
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
      if(busy)state.resetCheck?.();else state.refreshCheck?.();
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
      const seq=++state.fetchSequence;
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
          apply(data);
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
      view.syncCheck?.(tenant);
      const title='LINE 預約轉傳設定｜'+tenant.name;
      if(view.heading.textContent!==title)view.heading.textContent=title;
    },
    open,
    clear,
  };
})();
