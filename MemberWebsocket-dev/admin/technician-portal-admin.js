(() => {
  'use strict';

  const liffIdPattern = /^\d{5,30}-[A-Za-z0-9_-]{1,80}$/;
  const businessPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  const states = { pending:'待審核', approved:'已核准', rejected:'已拒絕', suspended:'已停用' };
  const accessErrors = new Set(['AUTH_REQUIRED','AUTH_INVALID','BUSINESS_FORBIDDEN','FEATURE_DISABLED',
    'MERCHANT_SETTING_FORBIDDEN','TENANT_REAUTH_REQUIRED','TENANT_NOT_STARTED','TENANT_EXPIRED','TENANT_SUSPENDED',
    'PLATFORM_APPLICATION_NOT_APPROVED','PLATFORM_QUALIFICATION_SUSPENDED','TECHNICIAN_MANAGE_FORBIDDEN']);
  const el = (tag,text='',cls='') => {
    const node = document.createElement(tag);
    if(text) node.textContent=text;
    if(cls) node.className=cls;
    return node;
  };
  const button = (text, primary=false) => {
    const node=el('button',text,'button '+(primary?'button-dark':'button-outline'));
    node.type='button'; return node;
  };
  function input(form, name, caption, type='text') {
    const label=el('label',caption), node=el('input');
    node.type=type; node.name=name;
    node.maxLength=type==='password'?4000:120;
    if(type==='password') { node.autocomplete='new-password'; node.spellcheck=false; }
    label.append(node); form.append(label); return node;
  }
  function liffId(value) {
    const compact=value.trim();
    if(liffIdPattern.test(compact))return compact;
    const id=/^https:\/\/liff\.line\.me\/(\d{5,30}-[A-Za-z0-9_-]{1,80})\/?$/.exec(compact)?.[1];
    return id || '';
  }
  function localError(error) {
    return (typeof error?.message==='string'&&error.message) || '無法取得技師資料，請稍後再試。';
  }
  function entryLinks(container, data, business, notify) {
    container.replaceChildren();
    if(!businessPattern.test(business))return;
    const endpoint=new URL('/technician/',location.origin);
    endpoint.searchParams.set('business',business);
    const id=liffId(data?.liffId||'');
    const invite=data?.enabled===true&&id ? new URL('https://liff.line.me/'+id) : null;
    const copy = (caption, value) => {
      const node=button(caption);
      node.onclick=async()=>{try{await navigator.clipboard.writeText(value);notify('已複製連結。');}
        catch{notify('請手動複製下方的連結。');}};
      const code=el('code',value);
      container.append(node,code);
    };
    copy('複製技師 Endpoint URL',endpoint.href);
    if(invite){
      // The merchant is part of the invitation even if one LIFF URL is shared by more than one merchant.
      invite.searchParams.set('business',business);
      const open=el('a','開啟技師申請入口','button button-outline');
      open.href=invite.href;open.target='_blank';open.rel='noopener noreferrer';
      container.append(open);
      copy('複製技師申請連結',invite.href);
    }
  }
  function reviewServicePicker(services) {
    const fieldset=el('fieldset','','technician-review-service-picker');
    fieldset.append(el('legend','可服務項目'));
    const total=el('p','','technician-review-service-total');
    total.setAttribute('aria-live','polite');
    fieldset.append(total);
    const tools=el('div','','technician-review-service-tools');
    const searchLabel=el('label','搜尋服務項目'), search=el('input');
    search.type='search';search.placeholder='輸入項目名稱';search.maxLength=120;search.autocomplete='off';
    searchLabel.append(search);
    const selectedOnly=button('只看已選');
    selectedOnly.setAttribute('aria-pressed','false');
    tools.append(searchLabel,selectedOnly);
    if(services.length>=5)fieldset.append(tools);
    const list=el('div','','technician-review-service-list');
    const empty=el('p','','technician-review-service-empty');
    empty.hidden=true;
    fieldset.append(list,empty);
    const normalize=text=>text.normalize('NFKC').trim().toLocaleLowerCase('zh-Hant');
    const rows=services.map(({id,name})=>{
      const label=el('label','','technician-review-service-choice'), checkbox=el('input');
      checkbox.type='checkbox';checkbox.name='technicianService';checkbox.value=id;
      label.append(checkbox,el('span',name));list.append(label);
      return {label,checkbox,match:normalize(name)};
    });
    function update() {
      const words=normalize(search.value).split(/\s+/);
      const only=selectedOnly.getAttribute('aria-pressed')==='true';
      let selected=0,visible=0;
      for(const {label,checkbox,match} of rows){
        if(checkbox.checked)selected++;
        const focusWasHere=checkbox===document.activeElement;
        label.hidden=!(words.every(word=>match.includes(word))&&(!only||checkbox.checked));
        if(!label.hidden)visible++;
        else if(focusWasHere)selectedOnly.focus();
      }
      const text=`已選 ${selected} / ${rows.length} 項`;
      if(total.textContent!==text)total.textContent=text;
      empty.hidden=visible!==0;
      empty.textContent=only&&!selected?'目前沒有已選項目。':'找不到符合的項目，請更換搜尋文字。';
    }
    search.addEventListener('input',event=>{event.stopPropagation();update();});
    search.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing)event.preventDefault();});
    selectedOnly.addEventListener('click',()=>{
      selectedOnly.setAttribute('aria-pressed',String(selectedOnly.getAttribute('aria-pressed')!=='true'));
      update();
    });
    list.addEventListener('change',update);
    return {fieldset,update,choices:rows.map(row=>row.checkbox),
      focusFirst:()=>(rows.find(row=>!row.label.hidden)?.checkbox||search).focus()};
  }
  function mount(root,{mode,business,request}) {
    const status=el('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const reload=button('重新載入技師資料'), content=el('div');
    root.append(status,reload,content);
    let version=null, busy=false, disposed=false, loaded=false, dirty=false, epoch=0;
    // Drafts are scoped to this mounted merchant, not to replaced DOM rows.
    const reviewDrafts=new Map(), reviewAttempts=new Map();
    const active = count=>!disposed&&root.isConnected&&epoch===count;
    const notify = message=>{if(!disposed)status.textContent=message;};
    function block(value) {
      busy=value;
      reload.disabled=value;
      for(const control of content.querySelectorAll('input,select,button'))control.disabled=value;
    }
    const emitReviewCount=(count,observedAt=Date.now())=>root.dispatchEvent(new CustomEvent('technician-review-count-updated',{
      bubbles:true,detail:{business,count,observedAt}
    }));
    function clear({revoke=false}={}) {
      if(revoke&&mode==='review')emitReviewCount(null);
      if(revoke&&mode==='review')root.dispatchEvent(new CustomEvent('technician-applications-updated',{bubbles:true,detail:{business,applicants:[],unavailable:true}}));
      for(const secret of content.querySelectorAll('input[type="password"]'))secret.value='';
      if(revoke){reviewDrafts.clear();reviewAttempts.clear();}
      content.replaceChildren();version=null;loaded=false;dirty=mode==='review'&&reviewDrafts.size>0;
    }
    function renderSettings(reply) {
      const cfg=reply?.technician || {};
      const safe=reply?.canEditSettings===true,pendingActivation=reply?.pendingActivation===true;
      if(pendingActivation)content.append(el('p','可預存技師 LINE 設定，開通預約與技師功能後才生效。'));
      const links=el('div','','business-client-links');
      links.append(el('p','在 LINE Developers 的技師 LIFF 設定貼上 Endpoint URL；將技師申請連結放到該商家技師官方帳號的圖文選單。'));
      const urls=el('div','','business-client-links');
      if(!pendingActivation)entryLinks(urls,cfg,business,notify);links.append(urls);
      if(!safe){
        content.append(el('p','只有商家負責人可以修改技師 LINE 入口與通知憑證。'));
        if(cfg.enabled&&!pendingActivation)content.append(links);
        return;
      }
      const form=el('form');
      const enabled=input(form,'enabled',pendingActivation?'開通後啟用技師申請入口':'啟用技師申請入口','checkbox');
      const liff=input(form,'liffId','技師 LIFF ID 或 LINE 入口網址');
      const login=input(form,'loginChannelId','技師 LINE Login Channel ID');
      const messaging=input(form,'messagingChannelId','通知 Messaging API Channel ID');
      const oa=input(form,'oaId','技師申請官方帳號 ID（例如 @example）');
      const token=input(form,'channelAccessToken','通知 Channel access token','password');
      enabled.checked=cfg.enabled===true;
      liff.value=cfg.liffId||'';login.value=cfg.loginChannelId||'';
      messaging.value=cfg.messagingChannelId||'';oa.value=cfg.oaId||'';
      login.inputMode=messaging.inputMode='numeric';
      login.pattern=messaging.pattern='[0-9]{5,30}';
      token.placeholder=cfg.hasChannelAccessToken?'留空沿用已儲存憑證':'輸入通知憑證';
      form.append(el('p','更換通知 Channel 時請填入新 Token；Token 儲存後不回填。','field-help'));
      const save=button(pendingActivation?'驗證並預存技師 LINE 設定':'驗證並儲存技師 LINE 設定',true);save.type='submit';form.append(save);
      liff.addEventListener('change',()=>{
        const id=liffId(liff.value);
        if(!id)return;
        liff.value=id;
        if(!login.value.trim())login.value=id.split('-')[0];
      });
      form.addEventListener('input',()=>{dirty=true; notify('技師 LINE 設定尚未儲存。');});
      form.addEventListener('submit',event=>{
        event.preventDefault();
        if(busy||!Number.isInteger(version))return;
        const cleanLiff=liffId(liff.value), loginId=login.value.trim(), messageId=messaging.value.trim();
        if(!cleanLiff||!loginId||!cleanLiff.startsWith(loginId+'-')){
          notify('請確認技師 LIFF ID 與 LINE Login Channel ID 相符。'); liff.focus();return;
        }
        const nextToken=token.value.trim();
        if(!messageId||loginId===messageId){
          notify('技師 LINE Login Channel 與通知 Messaging API Channel 必須分開。');messaging.focus();return;
        }
        if(nextToken&&(nextToken.length<20||/\s/.test(nextToken))){
          notify('請輸入完整的通知 Channel access token。');token.focus();return;
        }
        if(enabled.checked&&(!messageId||(!nextToken&&(!cfg.hasChannelAccessToken||messageId!==cfg.messagingChannelId)))){
          notify('啟用入口需要已驗證的通知 Channel 與 Token。');(messageId?token:messaging).focus();return;
        }
        const data={expectedVersion:version,settings:{enabled:enabled.checked,liffId:cleanLiff,loginChannelId:loginId,
          messagingChannelId:messageId,oaId:oa.value.trim()}};
        if(nextToken)data.channelAccessToken=nextToken;
        void mutate('platform.technician.settings.save',data,'已儲存技師 LINE 設定。');
      });
      content.append(form);if(!pendingActivation)content.append(links);
    }
    function renderReviews(reply,observedAt) {
      if(reply?.canReview===false||!Array.isArray(reply?.applications)||!Array.isArray(reply.technicians)){
        clear({revoke:true});
        content.append(el('p','目前沒有此商家的技師審核權限。'));return;
      }
      const editableReview=window.BusinessWorkspace?.canReviewTechnicians?.()!==false;
      if(editableReview)emitReviewCount(reply.applications.filter(row=>row?.status==='pending').length,observedAt);
      const editableRoster=window.BusinessWorkspace?.canManageTechnicianRoster?.()!==false;
      content.append(el('p',editableReview?'在申請審核填寫技師資料。核准時會直接建立技師並連結 LINE，不必另外新增或分配。':'目前只可查看技師申請，不能審核。'));
      const services=Array.isArray(reply.reviewServices) ? reply.reviewServices.filter(row=>typeof row?.id==='string'&&typeof row.name==='string') : [];
      const reviewStatusById=new Map(reply.applications.map(a=>[a.id,a.status]));
      root.dispatchEvent(new CustomEvent('technician-applications-updated',{bubbles:true,detail:{business,
        applicants:(Array.isArray(reply.rosterLineAccounts) ? reply.rosterLineAccounts :
          reply.applications.filter(a=>a?.technicianId))
          .filter(a=>typeof a?.id==='string')
          .map(({id,displayName,technicianId,assignable,entranceSuspended})=>({id,displayName,technicianId:technicianId||null,assignable:assignable===true,...((entranceSuspended===true||reviewStatusById.get(id)==='suspended')?{entranceSuspended:true}:{})}))}}));
      const editable=new Set(reply.applications.filter(row=>row&&!row.technicianId&&
        ['pending','approved','suspended'].includes(row.status)).map(row=>row.id));
      for(const id of reviewDrafts.keys())if(!editable.has(id))reviewDrafts.delete(id);
      for(const id of reviewAttempts.keys())if(!editable.has(id))reviewAttempts.delete(id);
      dirty=reviewDrafts.size>0;
      if(!reply.applications.length){content.append(el('p','目前沒有技師申請。'));return;}
      const list=el('div','','business-line-settings'); content.append(list);
      const sorted=[...reply.applications].sort((a,b)=>Number(b.status==='pending')-Number(a.status==='pending'));
      for(const row of sorted){
        if(!Object.hasOwn(states,row.status)||typeof row.id!=='string')continue;
        const article=el('article','','business-line-settings');
        article.dataset.technicianApplication=row.id;
        article.append(el('h3',row.displayName||'LINE 使用者'),el('p','審核狀態：'+states[row.status]));
        const bound=reply.technicians.find(t=>t.id===row.technicianId);
        if(bound)article.append(el('p','綁定技師：'+bound.name));
        else if(row.status==='approved')article.append(el('p','這是舊有申請，尚未建檔。可直接在此補齊資料並建立技師。'));
        if(!editableReview){list.append(article);continue;}
        const form=el('form');
        const run=(state,roster)=>{
          if(busy||!Number.isInteger(row.version))return;
          const payload={applicationId:row.id,expectedVersion:row.version,status:state,...(roster?{roster}:{})};
          const signature=JSON.stringify(payload);
          let attempt=reviewAttempts.get(row.id);
          if(attempt?.signature!==signature){
            attempt={signature,requestId:crypto.randomUUID()};reviewAttempts.set(row.id,attempt);
          }
          void mutate('platform.technician.review',{...payload,requestId:attempt.requestId},
            roster?'已建立技師並連結 LINE。':'已更新技師審核狀態。');
        };
        if(!row.technicianId && row.status!=='rejected'){
          if(!services.length){
            form.append(el('p','目前沒有可服務的預約項目，請先開放至少一項，再重新載入。'));
          }else{
            const name=input(form,'technicianName','技師名稱');
            name.maxLength=80;name.required=true;name.value=String(row.displayName||'').slice(0,80);
            const genderLabel=el('label','技師性別'), gender=el('select');
            gender.name='technicianGender';gender.required=true;
            const genderOptions=[['','請選擇性別'],['male','男性技師'],['female','女性技師']];
            for(const [value,text] of genderOptions)gender.add(new Option(text,value));
            gender.options[0].disabled=true;
            genderLabel.append(gender);form.append(genderLabel);
            const order=input(form,'technicianSortOrder','顯示排序','number');
            order.min='0';order.max='9999';order.step='1';order.value='0';order.required=true;
            const picker=reviewServicePicker(services);
            const allChoices=picker.choices;
            const draft=reviewDrafts.get(row.id);
            if(draft){
              name.value=draft.name;gender.value=['male','female'].includes(draft.gender)?draft.gender:'';order.value=draft.order;
              for(const checkbox of allChoices)checkbox.checked=draft.selected.includes(checkbox.value);
              if(draft.selected.some(id=>!services.some(item=>item.id===id)))
                form.append(el('p','有草稿項目已不再開放，請確認剩餘可服務項目再送出。'));
            }
            picker.update();
            form.append(picker.fieldset);
            const approve=button(row.status==='approved'?'建立並連結技師':'核准並建立技師',true);
            approve.type='submit';form.append(approve);
            const selected=()=>allChoices.filter(node=>node.checked).map(node=>node.value).sort();
            form.addEventListener('input',()=>{
              reviewDrafts.set(row.id,{name:name.value,gender:gender.value,order:order.value,selected:selected()});dirty=true;
            });
            form.addEventListener('submit',event=>{
              event.preventDefault();
              const allowedServiceIds=selected();
              if(!name.value.trim()){notify('請輸入技師名稱。');name.focus();return;}
              if(!['male','female'].includes(gender.value)){notify('請選擇技師性別。');gender.focus();return;}
              if(!allowedServiceIds.length){notify('請勾選至少一項可服務項目。');picker.focusFirst();return;}
              run('approved',{name:name.value.trim(),gender:gender.value,sortOrder:Number(order.value),allowedServiceIds});
            });
          }
        }else if(row.technicianId && ['pending','suspended'].includes(row.status)){
          const approve=button('核准',true);approve.onclick=()=>run('approved');form.append(approve);
        }
        if(row.status==='pending'){
          const reject=button('拒絕申請');reject.onclick=()=>run('rejected');form.append(reject);
        }else if(row.status==='approved'){
          const suspend=button('停用技師入口');
          suspend.onclick=()=>{if(window.confirm('確定停用這位技師的入口？此操作不會刪除既有預約或技師資料。'))run('suspended');};
          form.append(suspend);
        }
        if(row.status==='suspended'&&(!row.technicianId||(editableRoster&&typeof bound?.updatedAt==='string'))){
          const remove=button('移除');
          remove.classList.add('technician-review-remove');
          remove.setAttribute('aria-describedby','technician-review-remove-'+row.id);
          const feedback=el('p','','technician-review-remove-feedback');
          feedback.id='technician-review-remove-'+row.id;
          feedback.hidden=true;feedback.tabIndex=-1;feedback.setAttribute('role','alert');
          remove.onclick=()=>{
            if(busy||!Number.isInteger(row.version))return;
            const question=bound
              ? '確定移除這位已停用的技師？歷史預約會保留。'
              : '確定從申請審核移除這筆已停用的申請？LINE 入口仍維持停用。';
            if(!window.confirm(question))return;
            feedback.hidden=true;feedback.textContent='';
            if(!bound){
              void mutate('platform.technician.review',{applicationId:row.id,expectedVersion:row.version,status:'archived'},
                '已移除這筆申請。',feedback);
              return;
            }
            const payload={technicianId:row.technicianId,expectedUpdatedAt:bound.updatedAt,expectedApplicationId:row.id};
            const signature=JSON.stringify(payload);
            let attempt=reviewAttempts.get(row.id);
            if(attempt?.signature!==signature){
              attempt={signature,requestId:crypto.randomUUID()};reviewAttempts.set(row.id,attempt);
            }
            void mutate('platform.technician.roster.remove-review',{...payload,requestId:attempt.requestId},
              '已移除技師，歷史預約已保留。',feedback);
          };
          article.append(remove,feedback);
        }
        article.append(form);list.append(article);
      }
    }
    function render(reply,observedAt) {
      clear();version=Number.isInteger(reply?.version)?reply.version:null;
      if(mode==='line')renderSettings(reply);else renderReviews(reply,observedAt);
      loaded=true;
    }
    async function load({force=false,message=''}={}) {
      if(disposed||busy||(!force&&loaded))return;
      const stamp=++epoch,observedAt=Date.now();
      block(true);notify('正在載入技師資料…');
      try {
        const result=await request('platform.technician.get',mode==='review'?{includeReviewServices:true}:{});
        if(active(stamp)){render(result,observedAt);notify(message);}
      }catch(error){
        if(active(stamp)){if(accessErrors.has(error?.code))clear({revoke:true});notify(localError(error));}
      }finally{if(active(stamp))block(false);}
    }
    async function mutate(action,data,message,feedback=null) {
      if(disposed||busy)return;
      const stamp=++epoch;
      block(true);notify('正在儲存…');
      try{
        const result=await request(action,data);
        if(!active(stamp))return;
        if(data.roster && !result?.createdTechnicianId)throw Error('無法確認技師建立結果，請以相同資料再試。');
        if(data.status==='archived'&&result?.archived!==true)throw Error('無法確認申請移除結果，請再試一次。');
        const removedFromReview=action==='platform.technician.roster.remove-review';
        if(removedFromReview&&result?.removed!==true)throw Error('無法確認技師移除結果，請再試一次。');
        if(result?.createdTechnicianId||removedFromReview)window.dispatchEvent(new CustomEvent('booking-admin:technician-provisioned',{detail:{business}}));
        if(action==='platform.technician.settings.save'&&result?.pendingActivation===true)message='已預存技師 LINE 設定，開通後才生效。';
        const delivery=result?.notificationStatus;
        if(action==='platform.technician.review'&&delivery==='accepted')message+='LINE 已接受審核通知。';
        else if(action==='platform.technician.review'&&['not_sent','unconfirmed'].includes(delivery))
          message+='LINE 通知未確認送達，人員仍可從技師入口查看結果。';
        // Never trust the write response as an authorization or projection.
        // Drop the saved secret immediately even if the follow-up read fails.
        // A committed review consumes only that application's draft.
        if(mode==='review'&&data.applicationId){reviewDrafts.delete(data.applicationId);reviewAttempts.delete(data.applicationId);}
        clear();block(false);
        await load({force:true,message});
      }catch(error){
        if(active(stamp)){
          if(accessErrors.has(error?.code))clear({revoke:true});
          const errorMessage=error?.code==='TECHNICIAN_PAIRING_BOOKING_CONFLICT'&&feedback
            ? '這位技師有未完成或未結算的預約，請先到「預約處理」處理後再移除。'
            : localError(error);
          if(feedback?.isConnected){
            notify('');feedback.textContent=errorMessage;feedback.hidden=false;feedback.focus();
          }else notify(errorMessage);
        }
      }finally{if(active(stamp))block(false);}
    }
    reload.onclick=()=>{
      if(dirty&&loaded){
        if(!window.confirm('重新載入會捨棄未儲存的技師資料，確定繼續？'))return;
        reviewDrafts.clear();reviewAttempts.clear();dirty=false;
      }
      void load({force:true});
    };
    return {load,hasUnsaved:()=>dirty||busy,dispose:()=>{disposed=true;epoch++;clear({revoke:true});}};
  }
  function managerRequest(business) {
    return async (action,payload={})=>{
      const session=window.MemberAdminSession?.get();
      if(!session||session.config.business!==business||!businessPattern.test(business))
        throw Object.assign(Error('登入商家已變更，請重新開啟技師管理。'),{code:'AUTH_REQUIRED'});
      if(window.NativeAdminWorkbench)return window.NativeAdminWorkbench.request(action,payload);
      const {config,idToken}=session,url=new URL(config.supabaseFunctionUrl);
      if(!/\/api\/?$/.test(url.pathname))throw Error('無法識別商家管理 API。');
      url.pathname=url.pathname.replace(/\/api\/?$/,'/platform-api');
      const response=await fetch(url.href,{method:'POST',cache:'no-store',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json',apikey:config.supabasePublishableKey},
        body:JSON.stringify({action,...payload,business,idToken})});
      const result=await response.json();
      if(!response.ok||!result?.ok)throw Object.assign(Error(result?.error?.message||'無法取得技師資料。'),{code:result?.error?.code});
      if(window.MemberAdminSession?.get()?.config.business!==business)
        throw Object.assign(Error('登入商家已變更。'),{code:'AUTH_REQUIRED'});
      return result.data;
    };
  }
  let review=null;
  function disposeReview(){
    if(!review)return;
    review.instance.dispose();
    review.root.replaceChildren();
    review=null;
  }
  window.addEventListener('booking-admin:technicians-open',event=>{
    const {root,business}=event.detail||{};
    if(!root?.isConnected||!businessPattern.test(business||''))return;
    if(review?.root!==root||review?.business!==business){
      disposeReview();
      review={root,business,instance:mount(root,{mode:'review',business,request:managerRequest(business)})};
    }
    if(!review.instance.hasUnsaved())void review.instance.load({force:true});
  });
  window.addEventListener('booking-admin:technicians-revoke',event=>{
    if(review && (!event.detail?.root||event.detail.root===review.root))disposeReview();
  });
  window.TechnicianPortalAdmin=Object.freeze({mount,managerRequest});
})();
