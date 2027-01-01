(() => {
  'use strict';

  // Presentation state only. Authentication and permissions stay on the server.
  const TAIPEI_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });
  const SURFACES = {
    memberSetup: [
      { selector: '#profileForm', title: '先完成會員資料', description: '首次加入會員需要填寫基本資料並同意目前版本的會員條款。這些資料會用於會員識別、聯絡與預約。' },
      { selector: '#profileSurname', title: '填寫姓氏', description: '姓氏會和稱謂組合成預約稱呼，例如「王先生」。' },
      { selector: '#profileSalutation', title: '選擇稱謂', description: '請選擇先生或小姐；之後仍可在會員卡的個人資料中修改。' },
      { selector: '#profileBirthdayPickerButton', title: '生日（選填）', description: '生日選填。填寫月、日後，才可參加壽星活動或享生日優惠。' },
      { selector: '#profilePhone', title: '填寫聯絡電話', description: '電話會作為會員聯絡與預約資料，送出前請再次確認。' },
      { selector: '#profileSetupView .terms-box', title: '閱讀並同意會員條款', description: '請先閱讀管理員目前發佈的使用同意與免責聲明，再勾選同意。' },
      { selector: '#saveProfileButton', title: '完成加入會員', description: '資料確認無誤後送出。加入成功後會開啟會員卡。' },
    ],
    memberTerms: [
      { selector: '#renewTermsHeading', title: '確認新版條款', description: '店家更新條款時，請先確認新版內容，再繼續會員服務。' },
      { selector: '#renewTermsTitle', title: '閱讀完整條款', description: '展開查看使用同意與免責聲明。' },
      { selector: '#renewTermsAccepted', title: '自行確認同意', description: '閱讀完成後，請自行勾選並按同意與繼續。教學不會替你同意。' },
    ],
    member: [
      { selector: '#memberPass', title: '這是你的會員卡', description: '在這裡確認會員狀態、姓名與目前階級。' },
      { selector: '#membershipProgress', title: '查看升等進度', description: '服務時間會累積在這裡，下一個會員階級也會顯示在此。' },
      { selector: '.profile-details', title: '確認個人資料', description: '可以查看會員編號、聯絡資料，也能修改稱呼、生日和電話。' },
    ],
    points: [
      { selector: '[data-member-monthly-tier-widget] > summary', title: '查看本月階級優惠', description: '展開查看各階級本月優惠；票券領取與使用仍須符合會員資格及持券狀態。' },
      { selector: '#cardTabs button', title: '切換集點卡', description: '有多張卡片時，從這裡選擇要查看的集點卡。' },
      { selector: '#activeCardView:not(.hidden)', title: '查看集點進度', description: '這裡顯示目前點數、使用期限與優惠說明。' },
      { selector: '.tickets-panel', title: '查看可用票券', description: '集點卡票券在這裡查看；使用前請確認票券詳情。' },
      { selector: '#ticketHistoryDisclosure > summary', title: '查看使用紀錄', description: '需要查詢已使用的票券時，可以展開紀錄。' },
    ],
    event: [
      { selector: '[data-member-monthly-tier-widget] > summary', title: '查看本月階級優惠', description: '展開查看各階級活動與票券；實際使用仍依會員資格及活動條件判定。' },
      { selector: '.event-toolbar', title: '查看活動狀態', description: '這裡會顯示目前開放的票券及已使用紀錄數量。' },
      { selector: '#eventList .event-ticket button', title: '查看並使用票卷', description: '「查看並使用」先開啟詳情，不會自動領取或核銷。請確認期間、會員階級與預約項目；符合條件的票券由系統發放，選擇已確認且符合條件的預約，最後按確認使用才會核銷。' },
      { selector: '#usedTicketHistory:not(.hidden)', title: '查詢核銷紀錄', description: '已使用的票券與結果保留在這裡。' },
      { selector: '#emptyView:not(.hidden)', title: '尚無開放活動', description: '有新的票卷時，會顯示在這個區域。' },
    ],
    calendar: [
      { selector: '[data-member-monthly-tier-widget] > summary', title: '查看本月階級優惠', description: '展開查看本月各階級票券及會員活動，實際參加仍依資格判定。' },
      { selector: '.calendar-toolbar', title: '切換月份', description: '使用左右按鈕切換月份，也可以回到本月。' },
      { selector: '#calendarGrid', title: '查看休假日與活動', description: '點選有會員活動或票卷的日期查看內容；灰色日期不開放活動。' },
    ],
    booking: [
      { selector: '[data-member-monthly-tier-widget] > summary', title: '查看本月階級優惠', description: '預約前可展開查看各階級本月優惠；可使用資格仍在送出預約時確認。' },
      { selector: '#bookingAccessibleToggle', title: '選擇操作模式', description: '預設先看預約日曆；需要現場協助登記時，可點用戶名稱旁的快照按鈕拍收據。切換會保留未送出的草稿。' },
      { selector: '#bookingNotice', title: '閱讀預約說明', description: '請先確認店家公告與可預約時段規則。' },
      { selector: '#bookingDateList', title: '選擇預約日期', description: '點選可預約日期後，再選服務與時間；送出前會再次確認。' },
      { selector: '#bookingDateList', title: '查看我的預約', description: '點選有預約的日期，即可查看待確認、已確認與爽約等目前顯示的預約紀錄。' },
    ],
  };
  let practiceCleanup = null;
  let manualPractice = false;
  let previousInert = false;
  let currentCapabilities = {};
  let practiceDomState = '';
  let practiceSession = 0, manualSnapshotPolicy = null;
  let currentProfileVerification = false;
  let accessEnded = false;
  let surface = '';
  let activeSurface = '';
  let STEPS = [];
  let setupView = null;
  const ui = {};
  let active = false;
  let stepIndex = 0;
  let storageKey = '';
  let checkedKey = '';
  let opener = null;
  let identityGeneration = 0;
  let verifiedIdentity = '';
  let verifiedScope = '';
  const currentScope = () => `${window.BusinessContext?.slug || ''}\u0000${window.BusinessContext?.generation ?? 0}`;
  let autoOpenObserver = null;
  let activeObserver = null;
  let positionFrame = null;



  // Picking a tier rebuilds the entire panel. Only carry open/closed state
  // across the redraw, never old DOM or privilege data. A label must be unique
  // in both renders of the same tier, even when privileges have been reordered.
  function tierExplanations(node,key) {
    const byLabel=new Map();
    if(!key)return byLabel;
    for(const detail of node.querySelectorAll('[data-member-monthly-tier-overview] details.member-monthly-privilege-explanation')){
      if(detail.closest('[data-tier-key]')?.dataset.tierKey!==key)continue;
      const label=detail.querySelector(':scope > summary')?.getAttribute('aria-label')?.trim();
      if(label)byLabel.set(label,byLabel.has(label)?null:detail);
    }
    return byLabel;
  }
  function rememberTierSelection(entry) {
    if(entry&&!entry.key)entry.key=entry.node.querySelector('[data-member-monthly-tier-tabs] button[aria-pressed="true"]')?.dataset.tierKey||'';
    if(!entry?.key||entry.explanations)return;
    entry.explanations=new Map();
    for(const [label,detail] of tierExplanations(entry.node,entry.key)){
      if(detail)entry.explanations.set(label,detail.open);
    }
  }
  const currentTourGrant=()=>({member:'membership',memberSetup:'membership',memberTerms:'membership',points:'points',event:'events',calendar:'calendar',booking:'booking'}[activeSurface]);
  let tierViewGeneration=0;
  function captureNativeTierView(root) {
    tierViewGeneration++;
    return [...root.querySelectorAll('[data-member-monthly-tier-widget]')].map(node=>{
      const entry={node,open:node.open};
      rememberTierSelection(entry);
      return entry;
    });
  }
  function trackNativeTierView(entries,target) {
    // A collapsed lazy widget may not have had tabs at practice entry.
    const control=target?.closest?.('[data-member-monthly-tier-tabs] button, details.member-monthly-privilege-explanation > summary');
    if(!control)return;
    const entry=entries?.find(item=>item.node.contains(control));
    rememberTierSelection(entry);
  }
  function restoreTierSelection(entry) {
    const tab=[...entry.node.querySelectorAll('[data-member-monthly-tier-tabs] button')].find(button=>button.dataset.tierKey===entry.key);
    if(tab&&tab.getAttribute('aria-pressed')!=='true')tab.click();
    for(const [label,detail] of tierExplanations(entry.node,entry.key)){
      if(detail&&entry.explanations.has(label))detail.open=entry.explanations.get(label);
    }
  }
  // Keep only the selection key and this lifetime check for a manual retry.
  // Do not capture the practice session, member data or disclosure snapshots.
  function tierRestoreGuard(node) {
    const view=tierViewGeneration,identity=identityGeneration,scope=currentScope();
    return ()=>{
      if(view!==tierViewGeneration||identity!==identityGeneration||scope!==currentScope()||accessEnded)return false;
      if(!verifiedIdentity||verifiedScope!==scope||window.BusinessContext?.allows?.(currentTourGrant())===false)return false;
      return node.isConnected&&!node.hidden&&!ui.view?.classList.contains('hidden')&&!document.body?.hasAttribute('data-member-idle-locked');
    };
  }
  function restoreNativeTierView(entries) {
    for(const entry of entries||[]){
      if(!entry.node.isConnected||entry.node.hidden)continue;
      entry.node.open=entry.open;
      if(!entry.key)continue;
      restoreTierSelection(entry);
      // Refresh temporarily empties both tabs and explanations. Never wait to
      // close practice, steal focus or reopen a panel the user has since closed.
      const valid=tierRestoreGuard(entry.node);
      window.MemberMonthlyTierBenefits?.afterPendingRender?.(entry.node,()=>{
        if(valid())restoreTierSelection(entry);
      },{key:entry.key,valid});
    }
  }

  // Native practice is a set of original controls, never a whole card or form.
  // Keep the visual holes and the capture guard on the same live step.
  let spotlight=null;
  const svgNode=(tag,attributes={})=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [name,value] of Object.entries(attributes))node.setAttribute(name,String(value));
    return node;
  };
  function clearSpotlight(owner) {
    const s=spotlight;
    if(!s||s.owner!==owner)return;
    spotlight=null;
    s.events.abort();
    s.mutations.disconnect();
    s.resize?.disconnect();
    s.layer.remove();
  }
  function stepControls(s) {
    const state=s.read();
    if (!state || (state.valid && !state.valid())) return {controls:[],hints:[]};
    // A collapsed service group can hide an otherwise enabled button with
    // CSS on an ancestor. Exclude it from both Tab order and activation.
    const available=node=>visiblePracticeElement(node)&&!node.closest('[inert]')&&!node.matches(':disabled')&&
      (node.checkVisibility?.() ?? (!document.documentElement.getClientRects().length || node.getClientRects().length>0));
    const controls=[...new Set(state.controls || [])].filter(available);
    // Passing a length check midway through typing should not steal focus.
    // A covered input cannot acquire this exception by calling focus().
    if (s.typing && document.activeElement===s.typing && available(s.typing) &&
        !controls.includes(s.typing) && controls.some(n=>inDialog(n)===inDialog(s.typing))) controls.push(s.typing);
    return {
      controls,
      hints:[...new Set(state.hints || [])].filter(visiblePracticeElement),
      internalChanges:state.internalChanges
    };
  }
  // Clip every hole to the viewport AND all enclosing scrollers. An offscreen
  // field in a modal must never expose a control behind the edge of the modal.
  function holeBox(node,bounds,clips) {
    const box=node.getBoundingClientRect();
    if (!box.width || !box.height) return;
    let {left,top,right,bottom}=bounds;
    for(let p=node.parentElement;p&&p!==document.body;p=p.parentElement) {
      if (!clips.has(p)) {
        const css=getComputedStyle(p);
        const clipX=css.overflowX!=='visible',clipY=css.overflowY!=='visible';
        const r=(clipX||clipY)&&p.getBoundingClientRect();
        clips.set(p,r&&{clipX,clipY,x:r.left+p.clientLeft,y:r.top+p.clientTop,w:p.clientWidth,h:p.clientHeight});
      }
      const clip=clips.get(p);
      if(clip?.clipX){left=Math.max(left,clip.x);right=Math.min(right,clip.x+clip.w);}
      if(clip?.clipY){top=Math.max(top,clip.y);bottom=Math.min(bottom,clip.y+clip.h);}
    }
    if(box.right<=left||box.left>=right||box.bottom<=top||box.top>=bottom)return;
    const x=Math.max(left,box.left-3),y=Math.max(top,box.top-3);
    const width=Math.min(right,box.right+3)-x,height=Math.min(bottom,box.bottom+3)-y;
    if(width>0&&height>0)return {x,y,width,height,rx:4};
  }
  function allowedLabel(label,controls) {
    return label && controls.includes(label.control) &&
      [...label.querySelectorAll('button,input,select,textarea,summary,a[href],[tabindex],[contenteditable="true"]')]
        .every(node=>controls.includes(node));
  }
  function paintSpotlight(s) {
    if(s!==spotlight||!window.document?.body)return;
    const {controls,hints}=stepControls(s);
    const modal=controls.find(n=>n.closest('dialog[open]'))?.closest('dialog[open]');
    // A real showModal() dialog is above every document z-index. Use its own
    // top layer while it is open, and return to the document on close.
    const host=modal||document.body;
    if(s.layer.parentNode!==host)host.append(s.layer);
    // The browser forwards a label click to its control. Dim and block a
    // shared label if it would also reveal a field for a different step.
    const nodes=new Set([...controls,...hints]);
    for(const control of controls)for(const label of control.labels||[]) {
      if(allowedLabel(label,controls)&&visiblePracticeElement(label))nodes.add(label);
    }
    const targets=[...nodes];
    if(s.resize&&(targets.length!==s.observed.length||targets.some((n,i)=>n!==s.observed[i]))){
      s.resize.disconnect();
      for(const node of nodes)s.resize.observe(node);
      s.observed=targets;
    }
    const bounds=visibleViewportBounds(),clips=new Map(),holes=[];
    for (const node of nodes) {
      const box=holeBox(node,bounds,clips);
      if(box)holes.push({...box,'data-practice-hole':controls.includes(node)?'control':'hint'});
    }
    const key=JSON.stringify(holes);
    if (key!==s.geometry) {
      s.geometry=key;
      s.mask.replaceChildren(svgNode('rect',{width:'100%',height:'100%',fill:'white'}),
        ...holes.map(box=>svgNode('rect',{...box,fill:'black'})));
    }
    if(!controls.includes(document.activeElement)&&document.activeElement!==document.body&&
       document.activeElement!==s.returnedFocus&&!s.redirecting&&controls.length) {
      // Avoid invoking a phone keyboard just by opening a guide.
      const item=controls.find(n=>n.matches('button,summary'))||controls[0];
      item.focus({preventScroll:true});
    }
  }
  function setSpotlight(owner,read) {
    if (spotlight?.owner===owner) {
      spotlight.read=read;
      paintSpotlight(spotlight);
      return;
    }
    if(spotlight)clearSpotlight(spotlight.owner);
    const layer=svgNode('svg',{'data-practice-spotlight':'','aria-hidden':'true',focusable:'false'});
    const mask=svgNode('mask',{id:'nativePracticeWindow',maskUnits:'userSpaceOnUse',x:0,y:0,width:'100%',height:'100%'});
    layer.append(mask,svgNode('rect',{width:'100%',height:'100%',mask:'url(#nativePracticeWindow)','data-practice-shade':''}));
    const s={owner,read,layer,mask,events:new AbortController(),observed:[]};
    spotlight=s;
    const update=()=>paintSpotlight(s);
    s.mutations=new MutationObserver(changes=>{
      if(changes.some(m=>!layer.contains(m.target)))update();
    });
    s.mutations.observe(document.body,{attributes:true,childList:true,subtree:true,
      attributeFilter:['class','style','hidden','disabled','open','aria-hidden','data-member-allowed','data-member-idle-locked']});
    if(window.ResizeObserver)s.resize=new ResizeObserver(update);
    const listen=(root,type)=>root?.addEventListener(type,update,{capture:true,passive:true,signal:s.events.signal});
    for(const type of ['scroll','resize','transitionend','animationend'])listen(window,type);
    for(const type of ['scroll','resize'])listen(window.visualViewport,type);
    update();
  }
  function restrictPractice(event) {
    const s=spotlight;
    if(!s||!window.document?.body||event.target===window)return;
    const target=event.target;
    const {controls,internalChanges}=stepControls(s);
    const stop=()=>{
      if(event.cancelable)event.preventDefault();
      event.stopImmediatePropagation();
    };
    if(event.type==='keydown'&&event.key==='Escape')return; // existing exit/back handler
    if(event.type==='keydown'&&event.key==='Tab') {
      stop();
      const order=controls.filter(n=>n.tabIndex>=0);
      if(!order.length)return;
      const i=order.indexOf(document.activeElement);
      order[(i<0?(event.shiftKey?order.length-1:0):(i+(event.shiftKey?-1:1)+order.length)%order.length)].focus();
      return;
    }
    if(event.type==='submit'){
      const submits=controls.filter(n=>n.type==='submit'&&n.form===target);
      if(event.submitter?submits.includes(event.submitter):submits.length===1)return;
      return stop();
    }
    if(!(target instanceof Element))return stop();
    if(!event.isTrusted&&target.matches('input[type="hidden"]')&&
      ((event.type==='change'&&internalChanges?.includes(target))||
       (event.type==='input'&&s.owner.kind==='memberSetup'&&target.id==='profileBirthday')))return;
    const owner=target.closest('button,input,textarea,select,summary,a[href],[role="button"],[contenteditable="true"]');
    const label=target.closest('label');
    if(event.type==='blur'){
      if(s.returnedFocus===target)s.returnedFocus=null;
      if(s.typing===target){s.typing=null;queueMicrotask(()=>paintSpotlight(s));}
      return;
    }
    if(controls.includes(owner)||(!owner&&allowedLabel(label,controls))||
      (!owner&&controls.some(node=>node===target||node.contains(target)))){
      if(event.type==='input'&&target===document.activeElement&&target.matches('textarea,input:not([type="checkbox"]):not([type="radio"])'))s.typing=target;
      return;
    }
    if(event.type==='focus'||event.type==='focusin'){
      stop();
      // The date dialog may return focus to its exact trigger once. It is
      // still covered and absent from the activation list and Tab cycle.
      if(s.owner.returnFocus===target){s.returnedFocus=target;return;}
      if(!s.redirecting){
        s.redirecting=true;
        try{
          if(controls.length)controls[0].focus({preventScroll:true});
          else target.blur?.();
        }finally{s.redirecting=false;}
      }
      return;
    }
    // Preserve native scroll and pinch gestures. No covered element receives
    // touch handlers, synthesized clicks, text input or keyboard activation.
    if(event.type.startsWith('touch'))return event.stopImmediatePropagation();
    if(event.type==='keydown'&&['PageUp','PageDown','Home','End'].includes(event.key))return;
    stop();
  }
  // Install before DOMContentLoaded adapters and their application listeners.
  for(const type of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','touchmove',
    'click','dblclick','auxclick','contextmenu','dragstart','drop','focus','focusin','blur','keydown','keypress',
    'keyup','beforeinput','input','change','submit','paste','cut'])
    window.addEventListener(type,restrictPractice,{capture:true,passive:type.startsWith('touch')});
  window.addEventListener('pagehide',()=>{if(spotlight)clearSpotlight(spotlight.owner);});

  const findControls=selector=>[...document.querySelectorAll(selector)];
  const guideControl=id=>document.getElementById(id);
  const inDialog=node=>node?.closest('dialog[open],[role="dialog"][aria-modal="true"]');
  function formSpotlight(p) {
    const target=p.guideTarget;
    const controls=[target,guideControl('memberTourDismiss')];
    const hints=[guideControl('memberTourDialog')];
    const allow=selector=>controls.push(...findControls(selector));
    const show=selector=>hints.push(...findControls(selector));
    if(p.kind==='memberSetup'&&!p.completed) {
      if(inDialog(target)?.id==='profileBirthdayPickerModal') {
        allow('#profileBirthdayMonth,#profileBirthdayDay,#closeProfileBirthdayPicker,#cancelProfileBirthdayPicker,#confirmProfileBirthdayPicker');
        show('#profileBirthdayPickerMessage');
      } else if(target?.matches('#profileSurname,#profileSalutation')) {
        allow('#profileSurname,#profileSalutation,#profileBirthdayPickerButton');
      } else if(target?.matches('#profileCountryCode,#profilePhone,#profilePhoneSendCodeButton,#profilePhoneCode')) {
        allow('#profileCountryCode,#profilePhone');
        if(!p.otpSentTo)allow('#profileBirthdayPickerButton');
        show('#profilePhoneVerificationMessage');
      } else if(target?.matches('#joinTermsAccepted,#saveProfileButton')) {
        allow('#joinTermsTitle,#joinTermsAccepted');
        if(target.id==='joinTermsAccepted')allow('#profileCountryCode,#profilePhone');
        show('#joinTermsBody,#joinTermsSummary');
      }
      show('#profileInlineValidation');
    } else if(p.kind==='memberTerms'&&!p.completed) {
      allow('#renewTermsTitle,#renewTermsAccepted');
      show('#renewTermsBody,#renewTermsSummary');
    } else if(p.dialog) {
      // All available dates are equivalent choices in the date-selection step.
      if(p.step===3)allow('#calendarGrid [data-calendar-date]');
      if(p.step===4) {
        allow('#calendarDetailItems a');
        show('#calendarDetailDate,#calendarDetailTitle,#calendarDetailItems');
      }
    }
    return {controls,hints,valid:p.valid};
  }

  function pageSpotlight(p) {
    const target=p.guideTarget;
    const dialog=findControls('#memberFriendsModal[open],#allProfileEditModal,#pointTransferModal,#ticketBatchModal,#ticketModal')
      .find(visiblePracticeElement);
    const controls=[],hints=[p.step];
    const allow=selector=>controls.push(...findControls(selector));
    const show=selector=>hints.push(...findControls(selector));
    if(!dialog) {
      controls.push(p.hint.querySelector('button'),p.skip,p.back);
      hints.push(p.hint);
      if(target?.matches('[role="tabpanel"]'))hints.push(target);
      else controls.push(target);
      if(target?.closest('[data-member-monthly-tier-widget]')) {
        allow('[data-member-monthly-tier-tabs] button, [data-member-monthly-tier-reload], .member-monthly-privilege-explanation > summary');
        show('.member-monthly-privilege-explanation[open] > :not(summary)');
      } else if(p.surface==='points' && target?.matches('#pointTransferButton,[data-ticket-select],.ticket-reservation-summary,.ticket-reservation-cancel,.ticket-overview-use')) {
        if(target.matches('.ticket-overview-use'))allow('[data-ticket-select]');
        else if(!target.matches('.ticket-reservation-cancel'))allow('#pointTransferButton,[data-ticket-select],.ticket-reservation-disclosure > summary');
      } else if(p.surface==='event' && target?.matches('[data-ticket-action="use"],[data-ticket-action="bind-booking"],[data-ticket-action="transfer"]')) {
        allow('#eventList [data-ticket-action="use"],#eventList [data-ticket-action="bind-booking"],#eventList [data-ticket-action="transfer"]');
      } else if(p.surface==='member'&&p.done.has('friends')) {
        allow('#openMemberFriends');
      }
    } else {
      controls.push(p.exit);
      if(dialog.contains(target))controls.push(target);
      if(dialog.id==='allProfileEditModal') {
        allow('#closeAllProfileEditButton,#cancelAllProfileEditButton');
        show('#allProfileEditMessage,#allProfileOtpMessage,#allProfileBirthdayMessage');
        const field=window.MemberNativeProfilePractice?.practiceStep?.()?.[0];
        if(field)controls.push(guideControl(field));
        if(['allProfileSurname','allProfileSalutation','allProfileReason'].includes(field))
          allow('#allProfileSurname,#allProfileSalutation,#allProfileBirthdayMonth,#allProfileBirthdayDay,#allProfileCountryCode,#allProfilePhone');
        if(field==='allProfileBirthdayDay')allow('#allProfileBirthdayMonth');
        if(['allProfilePhone','allProfileOtpCode','allProfileSendCodeButton'].includes(field))allow('#allProfileCountryCode,#allProfilePhone');
      }
      if(dialog.id==='memberFriendsModal') {
        allow('#memberFriendsModal .member-referral-close');
        show('#friendStatus,#memberFriendListStatus');
        if(target?.matches('#friendLookupSubmit'))allow('#friendLookupCode');
        if(target?.matches('[data-operation]'))allow('#memberFriendList [data-operation]');
      }
      if(dialog.id==='pointTransferModal') {
        const picker=guideControl('pointTransferFriendPicker')?.closest('.qr-scan-dialog-overlay');
        if(picker) {
          allow('.qr-scan-dialog-close,#pointTransferFriendCancel,#pointTransferFriendSelect');
          if(picker.contains(target))controls.push(target);
          show('#pointTransferFriendStatus');
          return {controls,hints,valid:()=>nativePageValid(p)};
        }
        allow('#pointTransferClose');
        show('#pointTransferMessage,#pointTransferFriendStatus,#pointTransferReceiver,#pointTransferBalanceHint');
        if(target?.matches('#pointTransferMemberCode'))allow('#pointTransferChooseFriend');
        if(target?.matches('#pointTransferAmount,#pointTransferLookup,#pointTransferSubmit'))
          allow('#pointTransferAmount,#pointTransferManual');
      }
      if(dialog.id==='ticketBatchModal') {
        allow('.ticket-batch-cancel');
        show('[data-batch-message],[data-batch-title],[data-live-location-status]');
      }
      if(dialog.id==='ticketModal') {
        allow('#closeTicketModal');
        show('#ticketModalTitle,#ticketModalMessage,#ticketTransferStatus,#ticketModalLocationStatus,#ticketModalResult');
      }
    }
    return {controls,hints,valid:()=>nativePageValid(p)};
  }

  let nativePage = null;
  // One page-scoped practice lifetime. Closing an original sub-dialog does not
  // silently return that page to live operations. Existing upload/SMS/booking
  // handlers remain responsible for simulation; transports deny real mutations.
  function nativePageValid(session) {
    return nativePage===session&&!accessEnded&&session.identity===verifiedIdentity&&session.scope===verifiedScope&&session.scope===currentScope()&&session.surface===activeSurface&&!ui.view.classList.contains('hidden')&&!document.body.hasAttribute('data-member-idle-locked')&&window.BusinessContext?.allows?.(session.grant)!==false;
  }
  function stopNativePage(restore=true) {
    const session=nativePage;if(!session||session.ending)return;
    session.ending=true;
    clearSpotlight(session);
    const same=restore&&nativePageValid(session);
    session.observer?.disconnect();
    session.events.abort();
    clearNativeStep(session);
    for(const adapter of session.adapters) adapter.api.stop(same);
    session.hint.remove();
    nativePage=null;
    if(same){
      if(session.originalCard){const tab=[...ui.view.querySelectorAll('#cardTabs button')].find(b=>b.dataset.cardId===session.originalCard);if(tab?.getAttribute('aria-selected')!=='true')tab?.click();}
      for(const [node,open] of session.disclosures)if(node.isConnected)node.open=open;
      restoreNativeTierView(session.tierView);
      if(session.trigger?.isConnected)session.trigger.focus({preventScroll:true});
    }
  }
  function refreshNativePage() {
    const session=nativePage;
    if(!session||session.ending||session.refreshing)return;
    session.refreshing=true;
    queueMicrotask(()=>{
      if(nativePage!==session||session.ending)return;
      if(!nativePageValid(session)){stopNativePage(false);return;}
      for(const adapter of session.adapters)if(!adapter.api.active())adapter.api.start(()=>nativePageValid(session));
      session.refreshing=false;
      showNativeStep(session);
    });
  }
  // The existing controls and their adapters own progress. A hint never clicks,
  // fills a field or authorizes an action. Skip unavailable controls on redraw.
  function nativeStep(session) {
    const visible=selector=>Array.from(document.querySelectorAll(selector)).find(el=>
      !el.disabled && visiblePracticeElement(el) && el.checkVisibility?.()!==false);
    const first=(...choices)=>choices.find(([target])=>target);
    const {surface,adapters,done}=session;
    const [primary,secondary]=adapters.map(adapter=>adapter.api.active());
    const chooseBooking=()=>{
      const choice=visible('[data-ticket-booking-choice] select');
      return [choice && !choice.value && choice.options.length>1 && choice,'選擇這次要使用的已確認預約。'];
    };
    for (const {api} of adapters) {
      const step=api.active() && api.practiceStep?.();
      if (step) {
        const [id,copy]=step;
        if (id==='closeAllProfileEditButton'||id==='pointTransferClose') done.add(id);
        return [visible('#'+id),copy];
      }
    }
    if (surface==='member' && secondary && visible('#memberFriendsModal')) {
      const code=visible('#friendLookupCode');
      const invited=visible('#memberFriendList [data-member-code="PRACTICE-NEW"]');
      if (invited) done.add('friends');
      const manage=visible('#memberFriendList [data-operation]');
      return first(
        [visible('#confirmFriendRequest'),'第 3 步・核對練習好友後送出邀請。一般邀請需對方接受。'],
        [code?.value.trim().toUpperCase()==='PRACTICE-NEW' && visible('#friendLookupSubmit'),'第 2 步・按「查找好友」確認編號。'],
        [!code?.value && invited && manage,'查看好友與邀請。可練習接受、封鎖或移除，不影響真實好友。'],
        [code,'第 1 步・在好友編號輸入 PRACTICE-NEW，練習查找好友。']);
    }
    if (surface==='points' && secondary && visible('#ticketBatchModal')) {
      const confirm=visible('.ticket-batch-confirm');
      if (confirm?.dataset.mode==='close') {
        done.add('redeem');
        return [confirm,'模擬使用完成。關閉後查看原本的點數。'];
      }
      return first(chooseBooking(),[confirm,'核對票券、預約與點數，確認模擬使用。'],
        [visible('[data-live-location-button]'),'練習檢查指定地點，不會讀取實際位置。'],
        [visible('.ticket-batch-cancel'),'目前無法使用。請核對預約及使用條件，或取消返回。']);
    }
    if (surface==='event' && primary && visible('#ticketModal')) {
      const close=visible('#closeTicketModal');
      const friend=visible('#ticketTransferFriendSelect');
      if (visible('#ticketModalResult .ticket-success')) {
        done.add(close?.closest('#ticketModal')?.dataset.ticketMode);
        return [close,'模擬完成。請關閉票券詳情，原票券仍保留。'];
      }
      return first(
        [visible('#ticketTransferButton'),'第 2 步・核對好友和票券，按確認轉贈並完成模擬確認。'],
        [friend,'第 1 步・選擇練習好友，真實轉贈後無法撤銷。'],
        chooseBooking(),[visible('#ticketModalAction'),'核對票券與使用條件，再按下方按鈕完成模擬確認。'],
        [visible('#ticketModalLocationButton'),'按下按鈕模擬檢查使用地點，不會讀取實際位置。'],
        [close,'請查看使用條件。沒有符合條件的操作時，關閉後選擇其他票券。']);
    }
    // A selection the member just made takes priority over optional reading.
    if (surface==='points' && secondary) {
      const use=visible('.ticket-overview-use');
      if (use) return [use,'點選「使用已選票券」，再核對預約和點數。'];
    }
    const tickets=surface==='points'?secondary:surface==='event' && primary;
    const cancel=tickets && visible('.ticket-reservation-cancel');
    if (cancel) return [cancel,'按取消並核對這張票券。只模擬取消選用，不會取消預約。'];
    const reservation=[tickets && visible('.ticket-reservation-disclosure:not([open]) > summary'),
      '展開預約使用明細，查看這張票券的預約及快照狀態。'];
    const tier=window.MemberMonthlyTierBenefits && visible('[data-member-monthly-tier-widget] > summary');
    if(tier && tier.parentElement.open && done.has('tier')&&!done.has('tierDetails')){
      const detail=visible('.member-monthly-privilege-explanation > summary');
      if(detail)return [detail,'展開本月禮遇說明或重新載入。閱讀後按「繼續教學」。'];
    }
    if (tier && !done.has('tier')) {
      if (!tier.parentElement.open) return [tier,'展開本月階級優惠，查看本店目前提供的內容。'];
      const tab=visible('[data-member-monthly-tier-tabs] [data-tier-key][aria-pressed="false"]');
      if (tab) return [tab,'選擇其他階級，比較當月的票券和活動。'];
      if (visible('[data-member-monthly-tier-tabs] [aria-pressed="true"]')) done.add('tier');
      else return [visible('[data-member-monthly-tier-reload]')||tier,'等待本月階級優惠載入，或按「略過優惠」。'];
    }
    if (surface==='member') {
      const edit=[primary && visible('#editAllProfileButton'),'開啟修改會員資料，在原欄位練習修改示例。'];
      const friends=[secondary && visible('#openMemberFriends'),'開啟好友中心，練習查找好友及管理邀請。'];
      return first(!done.has('closeAllProfileEditButton')?edit:[],
        !done.has('friends')?friends:[],
        [visible('#memberReceivedBookingHistory:not([open]) > summary'),'展開過往受預約紀錄，核對日期和服務。']);
    }
    if (surface==='points') {
      return first(
        [primary && !done.has('pointTransferClose') && visible('#pointTransferButton'),'核對可用點數，按「點數轉贈」練習轉給好友。若有可用票券，也可選擇練習使用票券。'],
        [secondary && !done.has('redeem') && visible('[data-ticket-select]'),'勾選可使用的票券，查看所需點數。'],
        reservation,[visible('#ticketHistoryDisclosure:not([open]) > summary'),'展開票券使用紀錄，查看已經使用過的票券。']);
    }
    const panel=visible('#memberOfferTabs [role="tabpanel"]');
    if (panel && ui.view.dataset.offerMode==='calendar') {
      return [panel,'查看會員活動的日期、適用條件與所需階級。'];
    }
    if (!primary && panel && visible('#emptyView')) {
      return [visible('#memberOfferTabs [role="tab"][aria-selected="false"]'),'點選「會員活動」，查看活動內容與參加條件。'];
    }
    return first(
      [primary && !done.has('use') && visible('#eventList [data-ticket-action="use"], #eventList [data-ticket-action="bind-booking"]'),'選擇可用票券，依使用條件練習核對、綁定預約或轉贈。'],
      [primary && !done.has('transfer') && visible('#eventList [data-ticket-action="transfer"]'),'點選轉贈，練習選擇收件好友。'],
      reservation,[primary && visible('#usedTicketHistoryDisclosure:not([open]) > summary'),'展開使用紀錄，查看已使用票券的日期和內容。'],
      [primary && visible('.event-history-button, #eventList [data-ticket-action="details"]'),'開啟票券詳情，查看發放條件、使用期限與紀錄。']);
  }

  // Signup, calendar and the other native adapters keep their own lifetime.
  // Share only the marker. Leave pre-existing validation descriptions intact.
  function markPracticeTarget(session,target,descriptionId='memberTourDescription') {
    const previous=session.guideTarget;
    if(!target&&session!==nativePage)clearSpotlight(session);
    if (previous===target && target?.isConnected) return;
    if (previous) {
      previous.removeAttribute('data-native-practice-target');
      if (session.guideDescription) {
        const ids=(previous.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id && id!==session.guideDescription);
        if (ids.length) previous.setAttribute('aria-describedby',ids.join(' '));
        else previous.removeAttribute('aria-describedby');
      }
    }
    session.guideTarget=null;
    session.guideDescription=null;
    if (!target?.isConnected || target.disabled || !visiblePracticeElement(target)) return;
    session.guideTarget=target;
    if(session!==nativePage)setSpotlight(session,()=>formSpotlight(session));
    target.dataset.nativePracticeTarget='true';
    const existing=target.getAttribute('aria-describedby')||'';
    if (!existing.split(/\s+/).includes(descriptionId)) {
      session.guideDescription=descriptionId;
      target.setAttribute('aria-describedby',[existing,descriptionId].filter(Boolean).join(' '));
    }
  }

  function clearNativeStep(session) {
    markPracticeTarget(session,null);
    session.step.remove();
  }

  const practiceIntro='請操作亮起的原頁面控制項。所有結果皆為模擬，不會送出真實資料。';
  function showNativeStep(session) {
    if (nativePage!==session || session.ending || !nativePageValid(session)) return;
    if (session.surface==='event') {
      // Ticket practice locks the panel. An empty wallet has no such lock.
      const mode=ui.view.dataset.offerMode;
      let intro=practiceIntro;
      if (mode==='calendar' || mode==='events') {
        if (session.adapters[0].api.active()) {
          intro+=mode==='calendar'?'結束教學後可切換到「優惠券」。':'結束教學後可切換到「會員活動」。';
        } else if (ui.view.querySelector('#emptyView:not(.hidden)')) {
          intro+='目前沒有票券，可直接切換分頁查看會員活動。';
        }
      }
      const message=session.hint.querySelector('p');
      if (message.textContent!==intro) message.textContent=intro;
    }
    const [target,copy]=nativeStep(session)||[];
    const anchor=target?.closest('label,.profile-edit-modal-actions,.ticket-batch-actions,.point-transfer-heading,.ticket-modal-topline,.profile-edit-modal-heading,.event-ticket-action-buttons,.ticket-overview-toolbar,.member-ticket-footer,.member-friend-actions,[data-member-monthly-tier-tabs],.offer-entry-tabs') ||
      (target?.tagName==='SUMMARY'?target.parentElement:target);
    const {step,hint}=session;
    const text=copy || (session.done.size?'已練習目前可用的操作。可重看或結束教學，原資料不會變更。'
      :'目前沒有可練習的操作。請確認會員資格與本店開放的功能，或結束教學。');
    const place=anchor || hint.querySelector('button');
    const dialog=inDialog(target);
    const tier=target?.closest('[data-member-monthly-tier-widget]');
    if (session.guideTarget===(target||null) && step.firstChild?.nodeValue===text && step.nextElementSibling===place) return;
    clearNativeStep(session);
    step.textContent=text;
    if(dialog)step.append(session.exit);
    if(target?.matches('.ticket-reservation-cancel'))step.append(session.back);
    if(tier){
      session.skip.textContent=session.done.has('tier')?'繼續教學':'略過優惠';
      step.append(session.skip);
    }
    place.before(step);
    markPracticeTarget(session,target,step.id);
  }

  function beginNativePage(trigger,grant) {
    if(nativePage)return true;
    if(!verifiedIdentity||verifiedScope!==currentScope())return false;
    const surface=activeSurface;
    const definitions={
      member:[[window.MemberNativeProfilePractice,'#editAllProfileButton,#allProfileEditModal'],[window.MemberNativeFriendsPractice,'#openMemberFriends,#memberFriendsModal']],
      points:[[window.NativePointTransferPractice,'#pointTransferButton,#pointTransferModal'],[window.NativePointRedeemPractice,'.ticket-overview-use,.ticket-overview-check,.ticket-reservation-cancel,#ticketBatchModal']],
      event:[[window.NativeEventTicketPractice,'#eventList,#ticketModal,#usedTicketList']],
    };
    const adapters=(definitions[surface]||[]).map(([api,selector])=>({api,selector}));
    if(!adapters.length||adapters.some(({api})=>!api))return false;
    if(adapters.some(({api})=>api.canEnter?.()===false)){window.alert?.('請先完成或關閉目前操作，再開啟使用教學；原資料及草稿不會變更。');return false;}
    const hint=document.createElement('aside');hint.id='nativePagePracticeNotice';hint.className='member-native-inline member-tour-dialog';hint.setAttribute('role','region');hint.setAttribute('aria-label','使用教學');
    const title=document.createElement('h2');title.textContent='使用教學・練習模式';
    const copy=document.createElement('p');
    copy.textContent=practiceIntro;
    const step=document.createElement('p');
    step.id='nativePracticeStep';
    step.setAttribute('role','status');
    step.setAttribute('aria-atomic','true');
    const events=new AbortController();
    const exit=document.createElement('button');exit.type='button';exit.className='button button-light';exit.textContent='結束教學';exit.addEventListener('click',()=>stopNativePage());hint.append(title,copy,exit);
    const session={surface,grant,identity:verifiedIdentity,scope:verifiedScope,trigger,hint,step,events,done:new Set(),adapters,refreshing:false,ending:false,tierView:captureNativeTierView(ui.view),originalCard:ui.view.querySelector('#cardTabs button[aria-selected="true"]')?.dataset.cardId,disclosures:[...ui.view.querySelectorAll('details')].map(node=>[node,node.open])};nativePage=session;
    session.exit=exit.cloneNode(true);
    session.exit.addEventListener('click',()=>stopNativePage());
    session.back=exit.cloneNode(true);
    session.back.textContent='返回選券';
    session.back.addEventListener('click',()=>{
      const disclosure=session.guideTarget?.closest('.ticket-reservation-disclosure');
      if(disclosure)disclosure.open=false;
      for(const action of ['transfer','use','bind-booking','pointTransferClose'])session.done.delete(action);
      showNativeStep(session);
    });
    session.skip=exit.cloneNode(true);
    session.skip.dataset.skipPracticeTier='';
    session.skip.addEventListener('click',()=>{
      session.done.add('tier');session.done.add('tierDetails');showNativeStep(session);
    });
    ui.view.prepend(hint);
    for(const adapter of adapters)adapter.api.start(()=>nativePageValid(session));
    const update=()=>{
      if(!nativePageValid(session))stopNativePage(false);
      else showNativeStep(session);
    };
    // The original dialogs may live outside the page, and the friend picker
    // is mounted separately. Observe changes only during this practice.
    session.observer=new MutationObserver(records=>{
      if (records.some(record=>record.target!==step && (record.type==='attributes' ||
        [...record.addedNodes,...record.removedNodes].some(node=>node!==step)))) update();
    });
    session.observer.observe(document.body,{attributes:true,attributeFilter:['class','hidden','disabled','open','data-member-allowed'],childList:true,subtree:true});
    const follow=event=>{
      if (event.type==='click' && event.target.closest?.('[data-member-monthly-tier-tabs] button:not(:disabled)')) session.done.add('tier');
      queueMicrotask(()=>{ if (nativePage===session && !session.ending) update(); });
    };
    for (const type of ['click','input','change','submit','toggle'])
      document.addEventListener(type,follow,{capture:true,signal:events.signal});
    title.tabIndex=-1;title.focus({preventScroll:true});
    update();
    if(nativePage===session)setSpotlight(session,()=>pageSpotlight(session));
    return true;
  }
  function guardNativePage(event) {
    const session=nativePage;if(!session)return;
    const target=event.target instanceof Element?event.target:null;
    const block=()=>{if(event.cancelable)event.preventDefault();event.stopImmediatePropagation();};
    if(!nativePageValid(session)){block();stopNativePage(false);return;}
    if(session.hint.contains(target)||session.step.contains(target))return;
    if(target?.closest('#copyMemberIdentityCode,#pointTransferCopyOwnCode')){block();session.hint.querySelector('[data-native-copy-feedback]')?.remove();const result=document.createElement('p');result.dataset.nativeCopyFeedback='';result.setAttribute('role','status');result.textContent='模擬複製完成（沒有複製真實會員編號）';session.hint.append(result);return;}
    if(!target||session.refreshing||event.type==='drop'||event.type==='auxclick'||target.closest('a[href],#logoutButton,#retryButton,#joinMemberButton,[hidden],.hidden'))return block();
    // If eligibility changes between sub-dialogs, do not invoke its real handler.
    if(session.adapters.some(adapter=>target.closest(adapter.selector)&&!adapter.api.active()))return block();
    if(event.type==='submit'&&!target.closest('#allProfileEditModal,#memberFriendsModal,#pointTransferForm'))return block();
    if(event.type==='click')trackNativeTierView(session.tierView,target);
  }
  window.NativePagePractice=Object.freeze({
    active:()=>Boolean(nativePage),refresh:refreshNativePage,markPracticeTarget,setSpotlight,clearSpotlight,
    captureTierView:captureNativeTierView,trackTierView:trackNativeTierView,restoreTierView:restoreNativeTierView,
  });

  document.addEventListener('DOMContentLoaded', () => {
    ui.view = document.querySelector('main[data-user-tour]');
    surface = ui.view?.dataset.userTour || '';
    activeSurface = surface;
    STEPS = SURFACES[surface] || [];
    if (!STEPS.length) return;
    installControls();
    ui.surfaceView = ui.view;
    ui.app = document.getElementById('app') || document.querySelector('.app-shell');
    setupView = surface === 'member' ? document.getElementById('profileSetupView') : null;
    ui.memberTourMasks = Array.from(document.querySelectorAll('[data-member-tour-mask]'));
    for (const id of ['openMemberTour', 'memberTourOverlay', 'memberTourFocus', 'memberTourDialog', 'memberTourTitle', 'memberTourDescription', 'memberTourProgress', 'memberTourSkip', 'memberTourBack', 'memberTourNext']) {
      ui[id] = document.getElementById(id);
    }
    if (Object.values(ui).some((element) => !element)) return;
    ui.practice = document.createElement('div');
    ui.practice.id = 'memberPractice';
    ui.practice.hidden = true;
    ui.memberTourDescription.after(ui.practice);
    ui.memberTourDialog.setAttribute('aria-describedby','memberTourDescription');
    for(const type of ['click','change','input','submit'])ui.practice.addEventListener(type,event=>{if(type==='submit')event.preventDefault();event.stopPropagation();});
    ui.openMemberTour.addEventListener('click', () => open(ui.openMemberTour));
    for (const button of document.querySelectorAll('[data-user-tour-open]')) button.addEventListener('click', () => {
      if (ui.view.contains(button)) open(button);
    });
    ui.memberTourOverlay.addEventListener('click', (event) => {
      event.preventDefault();
      // A background tap is not consent to skip the tour for the day.
      ui.memberTourTitle.focus({ preventScroll: true });
    });
    ui.memberTourSkip.addEventListener('click', () => close('skip'));
    ui.memberTourBack.addEventListener('click', () => {if(!manualPractice)move(-1);});
    ui.memberTourNext.addEventListener('click', () => {
      if(manualPractice)return;
      if (stepIndex === STEPS.length - 1) close('complete');
      else move(1);
    });
    // Practice must never dispatch user actions to the real application.
    for (const type of ['click','pointerdown','touchstart','submit','change','input','keydown','keyup','dragover','drop']) {
      window.addEventListener(type, blockRealPracticeEvent, true);
    }
    window.addEventListener('focusin', event => {
      if (manualPractice && active && event.target instanceof Node && !ui.memberTourDialog.contains(event.target)) ui.memberTourTitle.focus({preventScroll:true});
    }, true);
    ui.memberTourDialog.addEventListener('keydown', (event) => {
      if (!active) return; // Native page adapters own their non-modal hint.
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close('dismiss'); }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(ui.memberTourDialog.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex="0"]')).filter(button=>!button.disabled&&!button.closest('[hidden],.hidden'));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ui.memberTourTitle)) {
        event.preventDefault(); last?.focus({preventScroll:true});
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus({preventScroll:true});
      }
    });
    for(const type of ['click','change','submit','auxclick','drop'])window.addEventListener(type,guardNativePage,true);
    window.addEventListener('keydown',event=>{if(nativePage&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();stopNativePage();}},true);
    for(const type of ['member:access-ended','business:features-changed','pagehide'])window.addEventListener(type,()=>stopNativePage(false));
    document.addEventListener('visibilitychange',()=>{if(nativePage&&document.visibilityState==='hidden')stopNativePage();});
    window.addEventListener('resize', queuePositionFocus);
    window.visualViewport?.addEventListener('resize',queuePositionFocus);
    window.visualViewport?.addEventListener('scroll',queuePositionFocus);
    window.addEventListener('scroll', queuePositionFocus, true);
    window.addEventListener('pagehide', () => { identityGeneration += 1; close('dismiss'); });
    window.addEventListener('business:features-changed', () => { tierViewGeneration++; if(active) close('switch'); });
    window.addEventListener('booking:settings-updated', event=>{
      if(surface!=='booking')return;
      const settings=event.detail?.settings;if(!settings)return;
      const policy=event.detail.practiceCapabilities;
      const next={...currentCapabilities,...policy,groupBooking:Number(settings.maxPartySize)>1,
        ...(policy?.primaryConfigured===undefined?window.MemberPractice?.bookingTechnicianCapabilities?.(settings):{})};
      if(manualPractice&&active&&['groupBooking','primaryConfigured','primarySingle','primaryRequired','modifyBooking','cancelBooking','reminder'].some(key=>currentCapabilities[key]!==next[key]))close('switch');
      currentCapabilities=next;
    });
    window.addEventListener('member:access-ended', () => {accessEnded=true;identityGeneration++;verifiedIdentity='';verifiedScope='';storageKey='';checkedKey='';currentCapabilities={};currentProfileVerification=false;if(active)close('switch');});

    window.addEventListener('pagehide', stopAutoOpenObserver, { once: true });
    window.addEventListener('beforeunload', stopAutoOpenObserver, { once: true });
    window.addEventListener('member-profile-ready', (event) => { void considerProfile(event.detail?.profile); });
    function applyPracticeCapabilities(detail){
      if(detail?.surface!==surface||accessEnded)return;
      const next=detail.practiceCapabilities||{};
      if(manualPractice&&active&&Object.keys({...currentCapabilities,...next}).some(key=>Boolean(currentCapabilities[key])!==Boolean(next[key])))close('switch');
      currentCapabilities=next;
    }
    window.addEventListener('user-tour:capabilities',event=>applyPracticeCapabilities(event.detail));
    window.addEventListener('user-tour:ready', (event) => { if (event.detail?.surface === surface) { applyPracticeCapabilities(event.detail); void considerProfile(event.detail.profile); } });
  });

  function installControls() {
    if (!document.getElementById('openMemberTour')) {
      const button = document.createElement('button');
      button.id = 'openMemberTour';
      button.type = 'button';
      button.className = 'text-button';
      button.textContent = '使用教學';
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', 'memberTourDialog');
      const menu = ui.view.querySelector('.account-menu');
      menu?.insertBefore(button, menu.querySelector('#logoutButton'));
    }
    const existingOverlay = document.getElementById('memberTourOverlay');
    if (existingOverlay) ensureTourMasks(existingOverlay);
    if (document.getElementById('memberTourDialog')) { installDismiss(); return; }
    const overlay = document.createElement('div');
    overlay.id = 'memberTourOverlay';
    overlay.className = 'member-tour-overlay hidden';
    overlay.setAttribute('aria-hidden', 'true');
    ensureTourMasks(overlay);
    const focus = document.createElement('div');
    focus.id = 'memberTourFocus';
    focus.className = 'member-tour-focus hidden';
    focus.setAttribute('aria-hidden', 'true');
    const dialog = document.createElement('section');
    dialog.id = 'memberTourDialog';
    dialog.className = 'member-tour-dialog hidden';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'memberTourTitle');
    dialog.setAttribute('aria-describedby', 'memberTourDescription');
    dialog.tabIndex = -1;
    dialog.innerHTML = '<p id="memberTourProgress" class="member-tour-progress" aria-live="polite"></p><h2 id="memberTourTitle" tabindex="-1"></h2><p id="memberTourDescription"></p><div class="member-tour-actions"><button id="memberTourSkip" type="button">不再顯示</button><button id="memberTourBack" type="button">上一步</button><button id="memberTourNext" type="button">下一步</button></div>';
    document.body.append(overlay, focus, dialog);
    installDismiss();
  }

  function installDismiss() {
    const dialog=document.getElementById('memberTourDialog');
    const skip=document.getElementById('memberTourSkip');
    if(skip) skip.textContent='不再顯示';
    if(!dialog || document.getElementById('memberTourDismiss')) return;
    const button=document.createElement('button');button.id='memberTourDismiss';button.type='button';button.className='member-tour-dismiss';button.textContent='關閉';button.setAttribute('aria-label','關閉使用教學');
    button.addEventListener('click',()=>close('dismiss'));dialog.prepend(button);
  }

  function ensureTourMasks(overlay) {
    if (!overlay) return;
    const existing = new Set(Array.from(overlay.querySelectorAll('[data-member-tour-mask]')).map((mask) => mask.dataset.memberTourMask));
    for (const region of ['top', 'right', 'bottom', 'left']) {
      if (existing.has(region)) continue;
      const mask = document.createElement('span');
      mask.className = 'member-tour-mask';
      mask.dataset.memberTourMask = region;
      overlay.append(mask);
    }
  }

  function resolveTourSurface(profile) {
    const termsView = document.getElementById('termsRenewView');
    if (surface === 'member' && termsView && !termsView.closest('.hidden,[hidden]')) return 'memberTerms';
    if (surface === 'member' && setupView && (!profile?.profileComplete || profile?.membershipRequired)) {
      return 'memberSetup';
    }
    return surface;
  }

  function resolveIdentitySeed(profile) {
    // Identity comes from the server-resolved profile. Do not derive tutorial persistence from client credentials or session tokens.
    return String(profile?.lineUserId || '').trim();
  }

  function activateTourSurface(nextSurface) {
    const nextSteps = SURFACES[nextSurface] || [];
    const nextView = nextSurface === 'memberSetup' ? setupView : nextSurface === 'memberTerms' ? document.getElementById('termsRenewView') : ui.surfaceView;
    if (!nextSteps.length || !nextView) return false;
    if(nativePage&&activeSurface!==nextSurface)stopNativePage(false);
    if (active && activeSurface !== nextSurface) close('switch');
    activeSurface = nextSurface;
    if (!active || activeSurface !== nextSurface) STEPS = nextSteps;
    ui.view = nextView;
    return true;
  }

  async function considerProfile(profile) {
    if(!window.document?.body||accessEnded||document.body.hasAttribute('data-member-idle-locked'))return;
    currentProfileVerification=profile?.phoneVerificationRequired===true;
    const nextSurface = resolveTourSurface(profile);
    const surfaceChanged = activeSurface !== nextSurface;
    if (!activateTourSurface(nextSurface)) return;

    const identitySeed = resolveIdentitySeed(profile);
    const scope = currentScope();
    if (!identitySeed) { if(nativePage)stopNativePage(false);if(active)close('switch'); verifiedIdentity='';verifiedScope='';storageKey='';return; }
    if (surfaceChanged || verifiedIdentity !== identitySeed || verifiedScope !== scope) {
      if(nativePage)stopNativePage(false);
      if (active) close('switch');
      storageKey = '';checkedKey='';delete ui.memberTourDialog.dataset.storageKey;
      stopAutoOpenObserver();
    }
    verifiedIdentity=identitySeed;verifiedScope=scope;
    const generation = ++identityGeneration;
    let key = '';
    try {
      const merchant = window.BusinessContext?.slug || '';
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(merchant ? `${merchant}\u0000${identitySeed}` : identitySeed));
      const identityHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      // Keep the published member key so today's earlier skip still applies; onboarding uses an independent key.
      key = nextSurface === 'memberSetup'
        ? `member-setup-tour:${identityHash}`
        : nextSurface === 'member'
          ? `member-tour:${identityHash}`
          : `user-tour:${nextSurface}:${identityHash}`;
    } catch (_) {
      // Web Crypto can be unavailable in some embedded browsers. Manual replay remains available after setup.
      return;
    }
    if (generation !== identityGeneration || scope !== currentScope() || !window.document?.body) return;
    if (storageKey && storageKey !== key && active) close('switch');
    storageKey = key;
    ui.memberTourDialog.dataset.storageKey = key;
    if (checkedKey === key) return;
    checkedKey = key;
    try { sessionStorage.removeItem('member-tour:feature-handoff'); } catch (_) { /* retire old cross-page handoff */ }
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { /* storage blocked */ }
    const skippedAt = saved?.skippedAt || (saved?.outcome === 'skip' ? saved.completedAt : null);
    const explicitSkip = saved?.outcome === 'skip' && saved?.source === 'explicit';
    if(saved?.version===2 && saved?.disabled===true && saved?.source==='explicit') return;
    const isPairedE2ERunner = new URLSearchParams(window.location?.search || '').has('qaPair');
    // Normal member visits stay quiet; only explicit paired QA sessions auto-open.
    if (!isPairedE2ERunner) return;
    if (!isPairedE2ERunner && explicitSkip && skippedAt && taipeiDay(new Date(skippedAt)) === taipeiDay(new Date())) return;
    // Test accounts follow the same tutorial rules as real members. Paired E2E explicitly validates and dismisses the tour.
    queueAutoOpen(generation, key);
  }

  function stopAutoOpenObserver() {
    if (autoOpenObserver) autoOpenObserver.disconnect();
    autoOpenObserver = null;
  }

  function queueAutoOpen(generation, key) {
    stopAutoOpenObserver();
    const doc = window.document;
    if (!doc?.body || generation !== identityGeneration) return;
    const attempt = () => {
      if (!window.document?.body || generation !== identityGeneration || storageKey !== key) {
        stopAutoOpenObserver();
        return;
      }
      if (ui.view.classList.contains('hidden') || otherDialogOpen()) return;
      if (open(null)) {
        stopAutoOpenObserver();
      }
    };
    autoOpenObserver = new MutationObserver(attempt);
    autoOpenObserver.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-hidden'] });
    // Hidden/background tabs may pause requestAnimationFrame. Auto-start is functional state,
    // so attempt synchronously and keep rAF only as a visual/lifecycle refinement.
    attempt();
    if (autoOpenObserver) requestAnimationFrame(attempt);
  }

  function available(index) { return availableStep(STEPS[index]); }

  function availableStep(step) {
    if (!step) return null;
    const doc = window.document;
    if (!doc || typeof doc.querySelector !== 'function') return null;
    for (const selector of [step.selector,step.fallbackSelector].filter(Boolean)) for (const element of doc.querySelectorAll(selector)) {
      if (visiblePracticeElement(element)) return element;
    }
    return null;
  }

  function visiblePracticeElement(element) {
    if(!element?.isConnected || element.closest('.hidden,[hidden],[aria-hidden="true"],[data-member-allowed="false"],dialog:not([open])'))return false;
    const closed=element.closest('details:not([open])');
    if(closed&&!closed.querySelector(':scope > summary')?.contains(element))return false;
    const computed=window.getComputedStyle(element);
    return computed.display!=='none'&&computed.visibility!=='hidden';
  }

  function taipeiDay(date) {
    return Number.isNaN(date.getTime()) ? '' : TAIPEI_DATE.format(date);
  }

  function otherDialogOpen() {
    const doc = window.document;
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    return Array.from(doc.querySelectorAll('[aria-modal="true"],dialog[open]')).some((dialog) =>
      dialog !== ui.memberTourDialog && !dialog.closest('.hidden,[hidden]')
    );
  }

  function findStep(from, direction) {
    for (let index = from; index >= 0 && index < STEPS.length; index += direction) {
      if (available(index)) return index;
    }
    return -1;
  }

  function blockRealPracticeEvent(event) {
    if(!active||!manualPractice)return;
    const target=event.target;
    if(target instanceof Node&&(ui.memberTourDialog.contains(target)||ui.memberTourOverlay.contains(target))){
      if(event.type==='submit')event.preventDefault();
      return;
    }
    if(event.cancelable)event.preventDefault();
    event.stopImmediatePropagation();
  }

  function practiceCapability(key) {
    const visible=selector=>Array.from(document.querySelectorAll(selector)).some(visiblePracticeElement);
    if(key==='snapshotLocation')return manualSnapshotPolicy===true;
    if(key==='snapshotLocationUnknown')return manualSnapshotPolicy===null;
    if(Object.hasOwn(currentCapabilities,key))return currentCapabilities[key]===true;
    switch(key){
      case 'tiers': return visible('[data-member-monthly-tier-widget] > summary');
      case 'tierProgress': return visible('#membershipProgress');
      case 'setupOtp': return visible('#profilePhoneVerification');
      case 'profileEdit': return visible('#editAllProfileButton:enabled');
      case 'receivedHistory': return visible('#memberReceivedBookingHistory > summary');
      case 'bookingBlocked': return visible('#bookingRestrictionNotice,#bookingPendingLimitNotice');
      case 'noShowPolicy': return visible('#bookingNoShowPolicy');
      case 'noShowHistory': return visible('#bookingNoShowHistory');
      case 'noShowRestricted': return visible('#bookingRestrictionNotice');
      case 'benefits': return window.BusinessContext?.allows ? ['points','events'].some(grant=>window.BusinessContext.allows(grant)===true):true;
      case 'editOtp': return currentProfileVerification;
      case 'bookingReceipt': return Boolean(document.querySelector('#bookingList [data-booking-receipt-control] button:enabled'));
      case 'friends': return visible('#openMemberFriends');
      case 'pointTransfer': return visible('#pointTransferButton:enabled');
      case 'snapshot': return visible('#bookingAccessibleToggle:enabled');
      case 'groupBooking': return Boolean(document.querySelector('#groupBookingFields [aria-label^="增加"]:enabled'));
      case 'modifyBooking': return Array.from(document.querySelectorAll('#bookingList .booking-actions button')).some(b=>b.textContent==='修改預約'&&!b.disabled);
      case 'reminder': return Boolean(document.querySelector('#bookingReminderLeadHours option:not([value="none"])'));
      case 'cancelBooking': return Array.from(document.querySelectorAll('#bookingList .booking-actions button')).some(b=>b.textContent==='取消預約'&&!b.disabled);
      default:return false;
    }
  }

  function domPracticeState(){
    const keys=activeSurface==='booking'?['bookingBlocked','noShowPolicy','noShowHistory','noShowRestricted']:activeSurface==='points'?['pointTransfer']:[];
    return keys.map(practiceCapability).join(':');
  }

  function open(trigger) {
    if(active||nativePage||window.NativeBookingPractice?.active?.()||window.MemberNativeSignupTutorial?.active?.())return true;
    if(!window.document?.body||accessEnded||document.body.hasAttribute('data-member-idle-locked'))return false;
    if(window.BusinessContext?.slug&&(!verifiedIdentity||verifiedScope!==currentScope()))return false;
    if(ui.view.classList.contains('hidden')||otherDialogOpen())return false;
    const grant=currentTourGrant();
    if(trigger&&window.BusinessContext?.allows&&grant&&window.BusinessContext.allows(grant)===false)return false;
    if(trigger&&activeSurface==='calendar'&&window.CalendarNativeTutorial)return window.CalendarNativeTutorial.open(trigger);
    if(trigger&&activeSurface==='booking'&&window.NativeBookingPractice){
      const identity=verifiedIdentity,scope=verifiedScope;
      const valid=()=>Boolean(identity)&&!accessEnded&&verifiedIdentity===identity&&verifiedScope===scope&&currentScope()===scope&&activeSurface==='booking'&&window.BusinessContext?.allows?.('booking')!==false;
      if(window.NativeBookingPractice.active())return true;
      if(window.NativeBookingPractice.start(valid))return true;
      // A live draft or an in-flight transaction must not be replaced by a practice.
      const message='目前無法開始教學。請先完成或關閉現有預約操作，再重新開啟使用教學。';
      if(typeof window.alert==='function')window.alert(message);
      return false;
    }
    if(trigger&&['memberSetup','memberTerms'].includes(activeSurface)&&window.MemberNativeSignupTutorial){
      const identity=verifiedIdentity,scope=verifiedScope,kind=activeSurface;
      return window.MemberNativeSignupTutorial.open(trigger,kind,()=>Boolean(identity)&&!accessEnded&&verifiedIdentity===identity&&verifiedScope===scope&&currentScope()===scope&&activeSurface===kind&&window.BusinessContext?.allows?.('membership')!==false);
    }
    if(trigger&&(['member','points','event'].includes(activeSurface))&&(
      (activeSurface==='member'&&window.MemberNativeProfilePractice&&window.MemberNativeFriendsPractice)||
      (activeSurface==='points'&&window.NativePointTransferPractice&&window.NativePointRedeemPractice)||
      (activeSurface==='event'&&window.NativeEventTicketPractice)
    ))return beginNativePage(trigger,grant);
    if(trigger&&activeSurface==='member'&&window.MemberNativeReadOnlyTour) {
      const identity=verifiedIdentity,scope=verifiedScope;
      return window.MemberNativeReadOnlyTour.open(trigger,()=>Boolean(identity)&&!accessEnded&&verifiedIdentity===identity&&verifiedScope===scope&&currentScope()===scope&&activeSurface==='member'&&window.BusinessContext?.allows?.('membership')!==false);
    }
    // Release pages require the original controls; a missing/slow adapter must
    // never silently open the retired imitation interface.
    if(trigger&&ui.surfaceView?.hasAttribute('data-native-tutorial')){
      window.alert?.('使用教學目前尚未載入完成，請稍後再試。原操作及資料不會變更。');
      return false;
    }
    STEPS=SURFACES[activeSurface];
    manualSnapshotPolicy=null;
    const first=findStep(0,1),journey=trigger&&window.MemberPractice?.buildPracticeJourney(activeSurface,practiceCapability);
    if(trigger?!journey?.length:first<0)return false;
    opener=trigger;stepIndex=Math.max(0,first);previousInert=Boolean(ui.app.inert);active=true;manualPractice=Boolean(trigger);
    practiceDomState=domPracticeState();
    ui.memberTourOverlay.classList.remove('hidden');ui.memberTourDialog.classList.remove('hidden');ui.app.inert=true;
    activeObserver=new MutationObserver(records=>{
      if(!active||!window.document?.body)return;
      if(records.every(record=>[ui.memberTourDialog,ui.memberTourOverlay,ui.memberTourFocus].some(node=>node.contains(record.target))))return;
      if(verifiedScope!==currentScope())close('switch');
      else if(ui.view.classList.contains('hidden')||(manualPractice&&(otherDialogOpen()||practiceDomState!==domPracticeState())))close('missing');
      else if(!manualPractice&&!available(stepIndex))renderStep();
    });
    activeObserver.observe(manualPractice?document.body:ui.view,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden','aria-hidden','data-member-allowed','open','aria-pressed','disabled']});
    if(manualPractice){
      ui.practice.hidden=false;ui.memberTourDialog.classList.add('member-tour-practice');ui.memberTourBack.hidden=true;ui.memberTourNext.hidden=true;ui.memberTourFocus.classList.add('hidden');positionMasks(null);
      const session=++practiceSession,scope=verifiedScope;
      const mountPractice=steps=>{
        if(!window.document?.body||!active||!manualPractice||practiceSession!==session||scope!==currentScope()||accessEnded)return;
        practiceCleanup=window.MemberPractice.mount(ui.practice,steps,()=>close('complete'),(step,index,count)=>{
          ui.memberTourTitle.textContent=step.title;ui.memberTourDescription.textContent='練習模式・不會送出真實資料。'+step.description;
          ui.memberTourProgress.textContent='使用教學 '+index+' / '+count;ui.memberTourDialog.style.setProperty('--member-tour-progress',Math.round(index/count*100)+'%');
          ui.memberTourDialog.scrollTop=0;ui.memberTourTitle.focus({preventScroll:true});queuePositionFocus();
        });
        positionFocus();
      };
      if(activeSurface==='booking'&&practiceCapability('snapshot')&&typeof window.BookingReceipts?.getPracticeSnapshotLocationPolicy==='function'){
        ui.memberTourTitle.textContent='正在確認快照定位設定';
        ui.memberTourDescription.textContent='只讀取店家的定位規則，不會啟用真實定位或相機。可以隨時關閉。';
        ui.memberTourProgress.textContent='使用教學';
        ui.memberTourTitle.focus({preventScroll:true});positionFocus();
        Promise.resolve().then(()=>active&&practiceSession===session&&scope===currentScope()&&!accessEnded?window.BookingReceipts.getPracticeSnapshotLocationPolicy():null).then(value=>typeof value==='boolean'?value:null,()=>null).then(value=>{
          if(!window.document?.body||!active||practiceSession!==session||scope!==currentScope()||accessEnded)return;
          manualSnapshotPolicy=value;
          mountPractice(window.MemberPractice.buildPracticeJourney(activeSurface,practiceCapability));
        });
      }else mountPractice(journey);
    }else renderStep();
    return true;
  }

  function move(direction) {
    const next = findStep(stepIndex + direction, direction);
    if (next < 0) {
      if (direction > 0) close('complete');
      return;
    }
    stepIndex = next;
    renderStep();
  }

  function renderStep() {
    if (!active || manualPractice) return;
    ui.memberTourBack.hidden=false;ui.memberTourNext.hidden=false;
    const target = available(stepIndex);
    if (!target) {
      const next = findStep(stepIndex + 1, 1);
      if (next < 0) { close('missing'); return; }
      stepIndex = next;
      renderStep();
      return;
    }
    const step = STEPS[stepIndex];
    ui.memberTourFocus.dataset.targetSelector=step.selector;
    const visibleSteps = STEPS.map((_, index) => index).filter((index) => available(index));
    const visiblePosition = visibleSteps.indexOf(stepIndex) + 1;
    ui.memberTourProgress.textContent = `使用教學 ${visiblePosition} / ${visibleSteps.length}`;
    ui.memberTourDialog.style.setProperty('--member-tour-progress', `${Math.round((visiblePosition / visibleSteps.length) * 100)}%`);
    ui.memberTourTitle.textContent = step.title;
    ui.memberTourDescription.textContent = step.description;
    ui.memberTourBack.disabled = findStep(stepIndex - 1, -1) < 0;
    ui.memberTourNext.textContent = findStep(stepIndex + 1, 1) < 0 ? '完成' : '下一步';
    // Preserve the member's current scroll position even while the live
    // feature is usable; they can scroll or open the actual control.
    // Geometry must exist even when the page is backgrounded and rAF is throttled.
    positionFocus();
    queuePositionFocus();
    ui.memberTourTitle.focus({ preventScroll: true });
  }

  function queuePositionFocus() {
    if (!active) return;
    if (typeof window.requestAnimationFrame!=='function') {positionFocus();return;}
    // Keep only the newest geometry request. Cancelling a stale frame also makes
    // resize/scroll recovery deterministic when the browser throttles rAF.
    if (positionFrame !== null) cancelAnimationFrame(positionFrame);
    positionFrame = requestAnimationFrame(() => {
      positionFrame = null;
      positionFocus();
    });
  }

  function visibleViewportBounds() {
    const vv=window.visualViewport;
    const left=Number.isFinite(vv?.offsetLeft)?vv.offsetLeft:0;
    const top=Number.isFinite(vv?.offsetTop)?vv.offsetTop:0;
    const width=vv?.width>0?vv.width:innerWidth;
    const height=vv?.height>0?vv.height:innerHeight;
    return {left,top,right:left+width,bottom:top+height,width,height};
  }

  function placeDialog(box,bounds) {
    const edge=bounds.width<=620?10:20;
    ui.memberTourDialog.style.setProperty('--member-tour-visible-width',Math.max(1,bounds.width-2*edge)+'px');
    ui.memberTourDialog.style.setProperty('--member-tour-visible-height',Math.max(1,bounds.height-2*edge)+'px');
    const dialog=ui.memberTourDialog.getBoundingClientRect();
    const width=dialog.width || Math.max(0,dialog.right-dialog.left),height=dialog.height;
    const left=bounds.left+edge,top=bounds.top+edge;
    const right=Math.max(left,bounds.right-edge-width),bottom=Math.max(top,bounds.bottom-edge-height);
    const candidates=[{left:right,top:bottom},{left:right,top},{left,top:bottom},{left,top}];
    if(box){
      const overlap=p=>Math.max(0,Math.min(box.right,p.left+width)-Math.max(box.left,p.left))*Math.max(0,Math.min(box.bottom,p.top+height)-Math.max(box.top,p.top));
      candidates.sort((a,b)=>overlap(a)-overlap(b));
    }
    const position=candidates[0];
    ui.memberTourDialog.classList.toggle('member-tour-dialog-top',position.top===top);
    Object.assign(ui.memberTourDialog.style,{left:position.left+'px',top:position.top+'px',right:'auto',bottom:'auto'});
  }

  function positionFocus() {
    if (!active) return;
    if (verifiedScope !== currentScope()) {close('switch');return;}
    const bounds=visibleViewportBounds();
    if (manualPractice) {placeDialog(null,bounds);return;}
    if (ui.view.classList.contains('hidden')) { close('missing'); return; }
    const target = available(stepIndex);
    if (!target) {renderStep();return;}
    const box=target.getBoundingClientRect();
    placeDialog(box,bounds);
    if (box.bottom <= bounds.top || box.top >= bounds.bottom || box.right <= bounds.left || box.left >= bounds.right) {
      ui.memberTourFocus.classList.add('hidden');
      positionMasks(null);
      return;
    }
    const focusBox = {
      left: Math.max(bounds.left+4, box.left - 5),
      top: Math.max(bounds.top+4, box.top - 5),
      right: Math.min(bounds.right-4, box.right + 5),
      bottom: Math.min(bounds.bottom-4, box.bottom + 5),
    };
    const frame = ui.memberTourFocus.style;
    frame.left = `${focusBox.left}px`;
    frame.top = `${focusBox.top}px`;
    frame.width = `${Math.max(0, focusBox.right - focusBox.left)}px`;
    frame.height = `${Math.max(0, focusBox.bottom - focusBox.top)}px`;
    positionMasks(focusBox);
    ui.memberTourFocus.classList.remove('hidden');
  }

  function positionMasks(focusBox) {
    const masks = Array.isArray(ui.memberTourMasks) ? ui.memberTourMasks : [];
    if (masks.length !== 4) return;
    const byRegion = Object.fromEntries(masks.map((mask) => [mask.dataset.memberTourMask, mask]));
    // Property-level CSSOM updates work with style-src 'self'. Assigning
    // cssText would be treated as an inline style and blocked by strict CSP.
    const setMask = (region, values) => {
      const style = byRegion[region].style;
      for (const property of ['display', 'left', 'top', 'right', 'bottom', 'width', 'height']) {
        style[property] = values[property] ?? '';
      }
    };
    if (!focusBox) {
      setMask('top', { display: 'block', left: '0', top: '0', right: '0', bottom: '0' });
      for (const region of ['right', 'bottom', 'left']) setMask(region, { display: 'none' });
      return;
    }
    const gap = innerWidth <= 620 ? 7 : 10;
    const left = Math.max(0, focusBox.left - gap);
    const top = Math.max(0, focusBox.top - gap);
    const right = Math.min(innerWidth, focusBox.right + gap);
    const bottom = Math.min(innerHeight, focusBox.bottom + gap);
    const height = Math.max(0, bottom - top);
    setMask('top', { display: 'block', left: '0', top: '0', right: '0', height: `${top}px` });
    setMask('bottom', { display: 'block', left: '0', top: `${bottom}px`, right: '0', bottom: '0' });
    setMask('left', { display: 'block', left: '0', top: `${top}px`, width: `${left}px`, height: `${height}px` });
    setMask('right', { display: 'block', left: `${right}px`, top: `${top}px`, right: '0', height: `${height}px` });
  }

  function close(outcome) {
    if (!active) return;
    active=false;manualPractice=false;practiceSession++;manualSnapshotPolicy=null;
    practiceCleanup?.();practiceCleanup=null;ui.practice.hidden=true;
    ui.memberTourDialog.classList.remove('member-tour-practice');ui.memberTourBack.hidden=false;ui.memberTourNext.hidden=false;
    activeObserver?.disconnect();
    activeObserver = null;
    if (positionFrame !== null) cancelAnimationFrame(positionFrame);
    positionFrame = null;
    ui.memberTourOverlay.classList.add('hidden');
    ui.memberTourFocus.classList.add('hidden');
    delete ui.memberTourFocus.dataset.targetSelector;
    positionMasks(null);
    ui.memberTourDialog.classList.add('hidden');
    ui.memberTourDialog.classList.remove('member-tour-dialog-top');
    ui.memberTourDialog.style.removeProperty('--member-tour-progress');
    ui.memberTourDialog.style.removeProperty('--member-tour-visible-width');
    ui.memberTourDialog.style.removeProperty('--member-tour-visible-height');
    for(const property of ['left','top','right','bottom']) ui.memberTourDialog.style.removeProperty(property);
    ui.app.inert = previousInert;
    if (storageKey && verifiedScope === currentScope()) {
      try {
        if (outcome === 'skip') localStorage.setItem(storageKey, JSON.stringify({ version:2,disabled:true,skippedAt: new Date().toISOString(), outcome, source: 'explicit' }));
        // Completing a manual replay preserves permanent opt-out. Legacy daily skips may expire.
        if (outcome === 'complete') { const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(saved?.disabled!==true) localStorage.removeItem(storageKey); }
      } catch (_) { /* optional UX state */ }
    }
    const focusTarget=opener?.isConnected?opener:activeSurface==='memberSetup'?ui.view.querySelector('input:not([type="hidden"]), select, button:not([disabled])'):ui.openMemberTour;
    opener = null;
    focusTarget?.focus({ preventScroll: true });
  }
})();
