(() => {
  'use strict';
  const bindings=new WeakMap();
  let active=null, ui;
  function elements(){
    if(ui)return ui;
    const dialog=document.createElement('dialog');
    dialog.className='merchant-name-dialog';
    dialog.setAttribute('aria-labelledby','merchantNameDialogTitle');
    const form=document.createElement('form');
    const heading=document.createElement('h2');heading.id='merchantNameDialogTitle';heading.textContent='修改商家名稱';
    const scope=document.createElement('p');
    const label=document.createElement('label');label.textContent='商家名稱';
    const input=document.createElement('input');input.type='text';input.name='name';input.required=true;
    input.autocomplete='organization';input.maxLength=200;label.append(input);
    const help=document.createElement('p');help.textContent='最多 100 字。只修改商家名稱，不會變更商家代碼、入口網址或 LINE 設定。';
    const status=document.createElement('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const actions=document.createElement('div');actions.className='form-actions';
    const cancel=document.createElement('button');cancel.type='button';cancel.className='button button-outline';cancel.textContent='關閉';
    const save=document.createElement('button');save.type='submit';save.className='button button-dark';save.textContent='儲存商家名稱';
    actions.append(cancel,save);form.append(heading,scope,label,help,status,actions);dialog.append(form);
    document.body.append(dialog);
    ui={dialog,form,scope,input,status,cancel,save};
    cancel.onclick=()=>close();
    dialog.addEventListener('cancel',event=>{event.preventDefault();if(!active?.saving)close();});
    form.addEventListener('submit',submit);
    return ui;
  }
  function close(){
    if(!active)return;
    const opener=active.opener;
    active=null;ui.dialog.close();ui.input.value='';ui.status.textContent='';
    if(opener?.isConnected&&!opener.hidden)opener.focus();
  }
  function open({tenant,save,onSaved,opener,valid=()=>true}){
    if(active||!valid()||!tenant?.id||!tenant.slug||!Number.isInteger(tenant.version))return;
    const f=elements();active={tenant,save,onSaved,opener,valid,saving:false};
    f.scope.textContent=tenant.name+' · '+tenant.slug;
    f.input.value=tenant.name;f.input.disabled=f.save.disabled=f.cancel.disabled=false;
    f.status.textContent='';f.save.textContent='儲存商家名稱';
    f.dialog.showModal();f.input.focus();f.input.select();
  }
  async function submit(event){
    event.preventDefault();
    const draft=active;
    if(!draft||draft.saving||draft.stale||!draft.valid())return;
    if(!draft.pending){
      const name=ui.input.value.trim();
      if(!name||Array.from(name).length>100||/[\u0000-\u001f\u007f-\u009f]/.test(ui.input.value)){
        ui.status.textContent='請輸入 1 至 100 字的商家名稱，不可含控制字元。';return;
      }
      if(name===draft.tenant.name){ui.status.textContent='商家名稱未變更。';return;}
      draft.pending={name,expectedVersion:draft.tenant.version,requestId:crypto.randomUUID()};
    }
    draft.saving=true;ui.input.disabled=ui.save.disabled=ui.cancel.disabled=true;
    ui.status.textContent='正在儲存商家名稱…';
    try{
      const data=await draft.save(draft.pending);
      if(active!==draft||!draft.valid())return;
      const row=data?.tenant;
      if(row?.id!==draft.tenant.id||row.slug!==draft.tenant.slug||typeof row.name!=='string'
        ||!Number.isSafeInteger(row.version)||row.version<draft.tenant.version)
        throw Object.assign(new Error('無法驗證儲存結果。'),{uncertain:true});
      close();draft.onSaved?.(row);
    }catch(error){
      if(active!==draft||!draft.valid())return;
      if(error?.status===409||[401,403,404].includes(error?.status)){
        draft.stale=true;
        ui.status.textContent=error.status===409?'資料已變更。請關閉視窗，重新讀取最新商家資料再試。':'目前無法修改，請重新確認登入或權限。';
      }else if(error?.uncertain||!Number.isInteger(error?.status)||error.status>=500){
        ui.save.textContent='重試相同操作';
        ui.status.textContent='尚無法確認儲存結果，可重試相同操作，不會重複變更。';
      }else{
        draft.pending=null;ui.save.textContent='儲存商家名稱';
        ui.status.textContent=error.message||'儲存失敗，請檢查後重試。';
      }
    }finally{
      if(active===draft){
        draft.saving=false;ui.cancel.disabled=false;
        ui.input.disabled=Boolean(draft.pending)||draft.stale===true;
        ui.save.disabled=draft.stale===true;
      }
    }
  }
  function unmount(button){
    if(!button)return;
    bindings.delete(button);button.onclick=null;button.hidden=true;button.disabled=false;
    if(active?.opener===button)close();
  }
  function connect({button,key,scope,request,onSaved,valid=()=>true}){
    if(!button||!scope||!key)return;
    if(bindings.get(button)?.key===key)return;
    unmount(button);
    const entry={key};
    bindings.set(button,entry);
    const current=()=>bindings.get(button)===entry&&valid();
    async function read(){
      const data=await request('platform.merchant-name.get',{business:scope});
      if(!current()||data?.canRename!==true||data?.tenant?.slug!==scope)return null;
      return data.tenant;
    }
    button.onclick=async()=>{
      button.disabled=true;
      try{
        const tenant=await read();
        if(!current())return;
        if(!tenant){button.hidden=true;return;}
        open({tenant,opener:button,valid:current,onSaved,
          save:payload=>request('platform.merchant-name.save',{...payload,business:scope})});
      }catch(error){if(current()&&[401,403,404].includes(error?.status))button.hidden=true;}
      finally{if(current())button.disabled=false;}
    };
    void read().then(tenant=>{if(current())button.hidden=!tenant;}).catch(()=>{});
  }
  Object.defineProperty(window,'MerchantNameEditor',{value:Object.freeze({open,close,connect,unmount})});
})();
