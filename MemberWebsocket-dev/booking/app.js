(() => {
  'use strict';

  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';
  const TYPE_PREFIX = '__TYPE__:';
  const DEFAULT_STORE_SERVICE_MINUTES = 10;
  const REJECTED_BENEFIT_CODES = new Set([
    'BOOKING_BENEFIT_NOT_AVAILABLE', 'BOOKING_BENEFIT_LOCATION_REQUIRED', 'BOOKING_BENEFIT_SERVICE_REQUIRED',
    'BOOKING_BENEFIT_ALREADY_RESERVED', 'BOOKING_BENEFIT_RESERVED', 'EVENT_TICKET_ALREADY_REGISTERED',
    'POINT_TICKET_DAILY_LIMIT_REACHED', 'EVENT_TICKET_DAILY_LIMIT_REACHED',
    'POINT_TICKET_SELECTION_LIMIT_EXCEEDED', 'EVENT_TICKET_SELECTION_LIMIT_EXCEEDED',
    'POINT_TICKET_INSUFFICIENT_POINTS',
  ]);
  const state = {
    hideMemberEdit: document.documentElement?.dataset?.hideMemberEdit === 'true',
    config: null,
    idToken: '',
    data: { today: '', settings: {}, services: [], bookings: [] },
    profile: {},
    selections: [],
    selectedSlot: null,
    slotRestoration: null,
    slotRefreshPromise: null,
    loadingSlots: false,
    slotReadController: null,
    slotRequestSequence: 0,
    submitting: false,
    pendingBookingWrite: null,
    cancellationWrites: new Set(),
    editing: null,
    legacyReminderTime: null,
    reminderWanted: 'none',
    reminderReviewedPreference: null,
    reminderBoundaryTimer: 0,
    realtimeUnsubscribe: null,
    bookingRenderCount: 0,
    startupTiming: null,
    historyDate: '',
    historyMemberId: '',
    historyOpen: false,
    historyOnlyNoShow:false,
    historyNoShowBookings:[],
    noShowHistoryRequest:null,
    noShowHistoryAllowed:false,
    noShowHistoryTimer:0,
    historyRequest: null,
    historyLoadedDate: '',
    historyFailure: '',
    startupHistory: null,
    refreshSequence: 0,
    serverClockEpochMs: 0,
    serverClockMonotonicMs: 0,
    serverClockOffsetMs: 0,
    restrictionExpiryTimer: 0,
    nativePractice: null,
  };
  const practiceActions = state.hideMemberEdit ? '新增或取消' : '新增、修改或取消';
  const els = {};
  // Native practice owns a clean draft and never enters the write pipeline.
  // Enabled only after the complete original-page practice journey is wired.
  let nativePracticeSerial=0;
  const practiceScope=()=>JSON.stringify([state.idToken,window.BookingSystem?.getSession?.()?.idToken||'',state.config?.business||'',window.BusinessContext?.slug||'',window.BusinessContext?.generation||0,state.profile?.lineUserId||'']);
  const practiceValid=()=>Boolean(state.nativePractice&&!state.nativePractice.ending&&state.nativePractice.scope===practiceScope()&&state.nativePractice.scopeValid()&&state.idToken&&window.BusinessContext?.allows?.('booking')!==false&&!document.body.hasAttribute('data-member-idle-locked')&&!els.bookingView?.classList.contains('hidden'));
  function clearPracticeGuideTarget(p){
    const target=p.guideTarget;
    if(!target)return;
    target.removeAttribute('data-booking-practice-target');
    const descriptions=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id&&id!==p.guide.id);
    if(descriptions.length)target.setAttribute('aria-describedby',descriptions.join(' '));
    else target.removeAttribute('aria-describedby');
    p.guideTarget=null;
  }
  // Read from the live originals. Calendar, participant, slot and ticket lists
  // replace their children between steps, including during background refresh.
  function practiceStep(p){
    const find=selector=>document.querySelector(selector);
    const active=selector=>{const node=find(selector);return node&&!node.hidden&&!node.classList.contains('hidden')?node:null;};
    const visible=selector=>{const node=active(selector);return node?.getClientRects().length?node:null;};
    const controls=[],hints=[];
    const allow=(selector,root=document)=>controls.push(...root.querySelectorAll(selector));
    const show=(selector,root=document)=>hints.push(...root.querySelectorAll(selector));
    // Never expose the page or the previous dialog through a nested dialog.
    const modal=active('#bookingNoticeModal')||active('#bookingHolidayModal')||active('#bookingReceiptModal')||
      active('#bookingConfirmModal')||active('#appointmentPanel')||active('#bookingDayModal');
    let target,anchor,text;
    if(modal?.id==='bookingNoticeModal'){
      target=find('#confirmBookingNoticeButton');anchor=target.closest('.booking-modal-actions');
      text='請閱讀這次操作的提醒，按「確認」回到原步驟。';
      controls.push(target);show('#bookingNoticeTitle,#bookingNoticeMessage');
    }else if(modal?.id==='bookingHolidayModal'){
      target=find('#closeBookingHolidayButton');anchor=target.closest('.booking-modal-heading');
      text='當天無法預約，請關閉提示後重新選日期。';
      controls.push(target);show('#bookingHolidayDate,#bookingHolidayWarning');
    }else if(p.completed){
      target=els.bookingConfirmMessage;
      hints.push(target);
      text='教學完成：已模擬送出，沒有變更任何真實資料。可結束教學。';
    }else if(active('#bookingConfirmModal')){
      target=els.confirmBookingButton;anchor=target.closest('.booking-modal-actions');
      controls.push(target,els.closeBookingConfirmButton,els.cancelBookingConfirmButton);
      hints.push(els.bookingConfirmSummary,els.bookingReminderConfirmSummary,els.bookingConfirmMessage);
      text='第7步：核對日期、服務、技師、時間及提醒，再按「確認預約送出」。僅模擬送出。';
    }else if(active('#bookingReceiptModal')){
      const receiptStep=window.BookingReceipts?.practiceGuideState?.();
      const capture=visible('#bookingReceiptCapture'),submit=visible('#bookingReceiptSubmit');
      allow('#bookingReceiptClose,#bookingReceiptCancel');
      show('#bookingReceiptMessage,#bookingReceiptPreviewWrap,#snapshotTicketSelectionSummary');
      if(receiptStep!=='complete'){
        allow('#bookingReceiptCapture,#bookingReceiptFile,#bookingReceiptRetake,#bookingReceiptRestore,#bookingReceiptDiscard,#bookingReceiptSubmit,#snapshotTicketChoices input');
        show('.snapshot-ticket-copy,.booking-receipt-file-label',modal);
      }
      if(receiptStep==='complete'){
        target=visible('#bookingReceiptMessage');text='教學完成：已模擬送出收據，沒有上傳資料、使用票券或發送通知。可結束教學。';
      }else if(submit&&!submit.disabled){
        target=submit;anchor=target.closest('.booking-receipt-actions');text='快照教學：核對收據及適用票券，按原本的送出審核按鈕。僅模擬送出。';
      }else if(capture&&!capture.disabled){
        target=capture;anchor=target.closest('.booking-receipt-camera-actions');text='快照教學：按拍攝收據或選擇圖片，使用教學範例收據，不會開啟相機。';
      }else{
        target=visible('#bookingReceiptMessage')||find('#bookingReceiptModal .booking-receipt-heading');text='快照教學：請等待目前的模擬操作，依原畫面提示完成或重試。';
      }
    }else if(active('#bookingAccessiblePanel')){
      target=visible('#bookingSnapshotLocationRetry')||find('#bookingAccessibleUpload');
      controls.push(target,find('#bookingAccessibleToggle'));
      allow('#bookingAccessibleStatus button,#bookingAccessibleRefresh,#bookingSnapshotHistory button');
      show('#bookingSnapshotLocationStatus,#bookingAccessibleStatus,#bookingSnapshotHistory [role="tabpanel"]');
      text='快照教學：依原畫面完成需要的模擬定位，再使用原按鈕拍攝收據；不讀取實際位置。';
    }else if(active('#appointmentPanel')){
      allow('#closeAppointmentButton,#cancelEditBookingButton');
      hints.push(els.formMessage,find('#selectedDateSummary'));
      const missing=window.BookingGroupUI?.practiceGuide?.();
      const services='.service-category-trigger,.service-add-button,.selected-service-remove';
      if(missing){
        const card=find(`#participantCardList .participant-card[data-participant-index="${missing.index}"]`);
        const label=`第 ${missing.index+1} 位預約人`;
        if(missing.index>0)allow('.participant-remove-button',modal);
        if(card&&!card.open)allow('summary',card);
        if(card?.open){
          if(missing.field==='gender')allow('.participant-friend-field select,.participant-gender-field select',card);
          if(missing.field==='technician'){
            allow('.participant-technician-field select',card);
            show('.participant-technician-field small',card);
            if(missing.status==='unavailable')allow('.participant-friend-field select,.participant-gender-field select,.selected-service-remove',card);
          }
          if(missing.field==='service'||missing.status==='pending'){
            allow(services+',.participant-technician-field select',card);
            show('.service-choice-main,#serviceEmpty',card);
          }
        }
        if(missing.field==='technician'&&missing.reason){
          target=card?.open?card.querySelector('.participant-technician-field'):card;
          if(missing.status==='unavailable')text=`第3步：${label}${missing.reason}目前無法繼續此筆預約教學，可調整日期或預約條件。`;
          else if(missing.status==='pending'&&!card?.open)text=`第3步：${label}：請先展開預約人卡片。${missing.reason}`;
          else text=`第3步：${label}：${missing.reason}`;
        }else if(!card?.open){
          target=card;
          text=`請先展開${label}，完成尚未選擇的必要資料。`;
        }else if(missing.field==='gender'){
          target=card.querySelector('.participant-gender-field');text=`第2步：選擇${label}性別，才能依資格選擇技師與服務。`;
        }else if(missing.field==='technician'){
          target=card.querySelector('.participant-technician-field');
          if(missing.namedAvailable&&missing.onsiteAvailable)text=`第3步：選擇${label}可預約的技師，或依店家規則選擇現場安排。`;
          else if(missing.onsiteAvailable)text=`第3步：依店家規則為${label}選擇現場安排。`;
          else text=`第3步：選擇${label}可預約的技師。`;
        }else{
          const field=card.querySelector('.service-picker-fieldset');
          const mobileCategories=field?.querySelector('.service-category-trigger')?.getClientRects().length;
          const openOptions=mobileCategories?field.querySelector('[data-service-category-open="true"] > .service-picker'):null;
          target=openOptions?.getClientRects().length?openOptions:field;
          text=mobileCategories&&target===field?`第4步：選擇服務，先點選${label}的項目類型展開，再按「增加」。`:`第4步：選擇服務，確認${label}的技師後，從原本項目按「增加」。`;
        }
      }else if(p.adjustServices){
        const card=find('#participantCardList .participant-card[open]');
        target=card?.querySelector('.service-picker-fieldset')||find('#participantCardList');
        allow('.participant-card summary,.participant-remove-button',modal);
        if(card){
          allow(services+',.participant-technician-field select,.participant-friend-field select,.participant-gender-field select',card);
          show('.service-choice-main,.selected-service-main',card);
        }
        text='調整這位預約人的技師或服務。完成後回到時段選擇。';
      }else if(p.chooseSlot||!state.selectedSlot||els.submitBookingButton.disabled){
        target=els.slotGrid;
        allow('#slotGrid .slot-button,#retryBookingSlotsButton,.participant-card[open] textarea,.participant-add-button,.participant-remove-button',modal);
        hints.push(els.slotHint);
        text='第5步：選擇時段。可先填寫個別備註或增加預約人。若沒有合適時段，請調整服務或日期。';
      }else{
        target=els.submitBookingButton;
        controls.push(target,els.bookingReminderLeadHours);
        hints.push(els.bookingReminderUnavailable);
        const offers=active('#bookingBenefits');
        if(offers){
          allow('#bookingBenefitsList input,#bookingBenefitsRetry,#bookingBenefitConditions summary,#clearBookingBenefitsButton',offers);
          show('.booking-benefits-title,#bookingBenefitsStatus,#bookingBenefitLimits,.booking-benefit-group-title,.booking-benefit-copy,#bookingBenefitConditionsList,#bookingBenefitSelectionStatus',offers);
        }
        text=offers&&active('#bookingBenefits .booking-benefits-title')?'第6步：在同頁勾選適用優惠（選填），選擇提醒後按「確認預約內容」。':'第6步：選擇需要的提醒（選填），確認服務與時間後按「確認預約內容」。';
      }
    }else if(active('#bookingDayModal')){
      allow('#closeBookingDayButton,#startDayBookingButton,#retryBookingHistoryButton,#bookingList .booking-actions button,#bookingList summary',modal);
      show('#bookingDayTitle,#bookingDayHint,#bookingHistoryStatus,#bookingManagementStatus,#bookingEmpty,.booking-item-top,#bookingDayHolidayNotice,#bookingDayOutOfRangeNotice',modal);
      const currentCancellation=p.cancelResultDate===state.historyDate&&visible('#bookingManagementStatus');
      const recordActions=els.bookingList.querySelector('button:not([disabled])');
      target=currentCancellation?els.bookingManagementStatus:recordActions?els.bookingList:(visible('#startDayBookingButton')||els.bookingList);
      text=currentCancellation?'教學完成：已模擬取消，真實預約未變更。可結束教學或繼續練習。':'第1步：從當天紀錄選擇' + practiceActions + '預約；只操作畫面上可用的按鈕。';
    }else if(p.path==='tier'){
      target=find('[data-member-monthly-tier-widget]');
      allow('summary,button[data-tier-key],[data-member-monthly-tier-reload]',target);
      show('[data-member-monthly-tier-status],[data-member-monthly-tier-overview]',target);
      text='展開本月優惠，選擇階級查看內容。完成後可返回選擇日期。';
    }else if(p.path==='snapshot'){
      target=find('#bookingAccessibleToggle');anchor=target.closest('.topbar');
      controls.push(target);
      text='請按原本的「開啟快照模式」，練習用範例收據登記。';
    }else if(p.path==='filter'){
      target=visible('#bookingDateTechnicianFilter')||find('.booking-date-pagination');
      allow('#bookingDateTechnicianChoices input,#bookingDateTechnicianClear,#previousMonthButton,#nextMonthButton,#retryBookingDateListButton');
      show('#bookingDateTechnicianChoices label,#bookingDateTechnicianLimit,#calendarMonthLabel,#bookingDateListStatus');
      text='依上班技師或日期範圍篩選。完成後返回選擇日期。';
    }else{
      target=visible('#calendarGrid')||visible('#bookingDateList')||visible('#bookingPendingLimitNotice')||visible('#bookingRestrictionNotice');
      allow('#calendarGrid button[data-date],#bookingPendingLimitRecords button[data-booking-record-date],#retryBookingDateListButton');
      show('#bookingDateListStatus,#bookingPendingLimitTitle,#bookingRestrictionNotice');
      text='第1步：選擇日期。點選可預約日期，開啟當天紀錄；再選擇要練習的功能。';
    }
    if(modal)allow('[data-native-practice-exit]',modal);
    else{
      controls.push(p.notice.querySelector('button'));
      hints.push(p.notice);
    }
    if(!modal||modal.contains(p.guide)){
      hints.push(p.guide);
      allow('[data-booking-practice-path]',p.guide);
    }
    const selecting=!modal&&!active('#bookingAccessiblePanel');
    if(selecting&&!p.path)controls.push(...p.paths);
    // A label activates its own input too. Reveal the matching caption only.
    for(const control of controls){
      if(control?.matches('input:enabled,select:enabled,textarea:enabled'))hints.push(...control.labels);
    }
    return {target,anchor:anchor||target,text,controls,hints,selecting,modal,valid:practiceValid,internalChanges:[els.bookingDate]};
  }

  function practicePath(p,path,label){
    const button=document.createElement('button');
    button.type='button';button.className='button button-light';button.dataset.bookingPracticePath=path;
    button.textContent=label;
    button.addEventListener('click',()=>{
      if(p!==state.nativePractice||!practiceValid()||!button.isConnected)return;
      if(path==='time')p.chooseSlot=true;
      else if(path==='services'||path==='slots')p.adjustServices=path==='services';
      else p.path=path==='dates'?'':path;
      refreshPracticeGuide();
    });
    return button;
  }

  function refreshPracticeGuide(){
    const p=state.nativePractice;
    if(!p||!practiceValid())return;
    if(p.path==='snapshot'&&!document.getElementById('bookingAccessiblePanel').classList.contains('hidden'))p.path='';
    const {target,anchor,text,selecting,modal}=practiceStep(p);
    for(const button of p.paths){
      const hidden=!selecting||Boolean(p.path);
      if(button.hidden!==hidden)button.hidden=hidden;
    }
    if(p.adjustServices&&(modal?.id!=='appointmentPanel'||window.BookingGroupUI?.practiceGuide?.()))p.adjustServices=false;
    if(!target?.parentElement||!anchor?.parentElement){
      clearPracticeGuideTarget(p);p.guide.remove();return;
    }
    const newStep=p.guideText!==text||!p.guide.isConnected||p.guideTarget!==target;
    if(p.guideTarget===target&&!newStep&&p.guide.nextElementSibling===anchor)return;
    clearPracticeGuideTarget(p);
    target.setAttribute('data-booking-practice-target','true');
    const descriptions=new Set((target.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean));
    descriptions.add(p.guide.id);
    target.setAttribute('aria-describedby',[...descriptions].join(' '));
    p.guide.textContent=p.guideText=text;
    if(selecting&&p.path)p.guide.append(practicePath(p,'dates','返回選日期'));
    if(p.adjustServices)p.guide.append(practicePath(p,'slots','完成調整'));
    else if(target===els.slotGrid)p.guide.append(practicePath(p,'services','調整服務'));
    else if(target===els.submitBookingButton)p.guide.append(practicePath(p,'time','返回時段'));
    anchor.before(p.guide);
    p.guideTarget=target;
    // Navigate once when the actual step changes, not on every input or refresh.
    // The notice stays in normal flow, so it never covers the real control.
    if(newStep)p.guide.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
  }
  function startPracticeGuide(p){
    p.guide=document.createElement('p');p.guide.id='bookingPracticeGuide';p.guide.className='booking-practice-guide';p.guide.setAttribute('data-booking-practice-step','');p.guide.setAttribute('role','status');p.guide.setAttribute('aria-atomic','true');
    p.guideEvents=new AbortController();
    p.paths=[];
    // The default step is the calendar. Offer optional help beside its own
    // original control only when that feature is available to this member.
    for(const [selector,key,label] of [
      ['#bookingAccessibleToggle:enabled','snapshot','改用快照'],
      ['[data-member-monthly-tier-widget]','tier','查看本月優惠'],
      ['#bookingDateTechnicianFilter,#previousMonthButton,#nextMonthButton','filter','調整可選日期']
    ]){
      const control=[...document.querySelectorAll(selector)].find(node=>node.getClientRects().length);
      if(!control)continue;
      const button=practicePath(p,key,label);
      (control.closest('.topbar,.booking-date-pagination')||control).before(button);
      p.paths.push(button);
    }
    const follow=()=>queueMicrotask(()=>{if(state.nativePractice===p)refreshPracticeGuide();});
    document.getElementById('confirmBookingNoticeButton')?.addEventListener('focus',follow,{signal:p.guideEvents.signal});
    for(const name of ['click','change','submit','toggle'])
      document.addEventListener(name,follow,{signal:p.guideEvents.signal});
    for(const name of ['booking:date-selected','booking:history-date-selected','booking:history-closed','booking:selection-changed','booking:date-technicians-updated','booking:settings-updated','booking:edit','booking:benefits-loaded','booking:benefits-changed','booking:bookings-rendered','booking:receipt-practice-changed','booking:snapshot-location-state','booking:dates-ready','resize'])
      window.addEventListener(name,follow,{signal:p.guideEvents.signal});
    if(state.nativePractice){
      refreshPracticeGuide();
      window.NativePagePractice.setSpotlight(p,()=>practiceStep(p));
    }
  }
  function startNativePractice(scopeValid){
    if(!window.NativePagePractice?.setSpotlight||!window.NativePagePractice?.clearSpotlight)return false;
    if(document.querySelector('#bookingNoticeModal:not(.hidden),#bookingHolidayModal:not(.hidden)'))return false;
    if(state.nativePractice||typeof scopeValid!=='function'||!scopeValid()||!state.idToken||!state.data.today||state.submitting||state.pendingBookingWrite||state.cancellationWrites.size||state.editing||state.selectedSlot||state.selections.length||state.historyOpen||els.bookingDate.value||els.memberNote.value||state.reminderWanted!=='none'||(window.BookingBenefits?.selectionPayload?.()||[]).length||document.body.classList.contains('booking-accessible-mode')||document.body.hasAttribute('data-member-idle-locked')||els.bookingView.classList.contains('hidden')||window.BusinessContext?.allows?.('booking')===false||document.querySelector('#appointmentPanel:not(.hidden),#bookingDayModal:not(.hidden),#bookingReceiptModal:not(.hidden),#bookingConfirmModal:not(.hidden)'))return false;
    const group=window.BookingGroupUI?.capturePracticeDraft?.(),calendar=window.BookingCalendarPractice?.capture?.();
    if(!group||!calendar)return false;
    const notice=document.createElement('aside');notice.id='nativeBookingPracticeNotice';notice.className='service-info';notice.setAttribute('role','status');
    const label=document.createElement('span');label.textContent='使用教學・可以在原頁面練習' + practiceActions + '符合條件的預約，不會建立真實預約或變更已有資料。';
    const exit=document.createElement('button');exit.type='button';exit.className='button button-light';exit.textContent='結束教學';exit.addEventListener('click',()=>stopNativePractice());notice.append(label,exit);
    // Keep the exit visible in both original booking modes.
    els.bookingView.prepend(notice);
    const exits=[];
    for(const id of ['appointmentPanel','bookingDayModal','bookingConfirmModal','bookingReceiptModal','bookingHolidayModal','bookingNoticeModal']){
      const modal=document.getElementById(id);if(!modal)continue;
      const button=exit.cloneNode(true);button.addEventListener('click',()=>stopNativePractice());button.setAttribute('data-native-practice-exit','');
      const container=modal.querySelector('.booking-selection-modal-heading,.booking-modal-heading,.booking-modal-header,.booking-receipt-heading')||modal.firstElementChild;
      container?.append(button);exits.push(button);
    }
    state.nativePractice={serial:++nativePracticeSerial,scope:practiceScope(),scopeValid,group,calendar,cancelled:new Set(),categoryView:window.BookingServiceCategoryPicker?.capturePracticeView?.()||[],tierView:window.NativePagePractice?.captureTierView?.(els.bookingView)||[],notice,exits,opener:document.activeElement,completed:false,ending:false,formMessage:{text:els.formMessage.textContent,className:els.formMessage.className},managementStatus:els.bookingManagementStatus?{text:els.bookingManagementStatus.textContent,className:els.bookingManagementStatus.className,hidden:els.bookingManagementStatus.hidden}:null};
    document.body.setAttribute('data-native-booking-practice','true');
    startPracticeGuide(state.nativePractice);
    return true;
  }
  function stopNativePractice(restore=true){
    if(!state.nativePractice||state.nativePractice.ending)return;
    const p=state.nativePractice;p.ending=true;
    window.NativePagePractice.clearSpotlight(p);
    // An alert opened inside practice owns a return-focus callback into that draft.
    const alert=document.querySelector('#bookingNoticeModal:not(.hidden)');
    if(alert){
      alert.classList.add('hidden');
      alert.querySelector('#confirmBookingNoticeButton').onclick=null;
    }
    for(const button of p.paths)button.remove();
    p.guideEvents?.abort();clearPracticeGuideTarget(p);p.guide?.remove();
    const sameScope=restore&&p.scope===practiceScope()&&window.BusinessContext?.allows?.('booking')!==false&&!document.body.hasAttribute('data-member-idle-locked');
    window.BookingReceipts?.stopNativePractice?.();window.BookingAccessibility?.exitNativePractice?.();
    invalidateSlotRead();els.bookingConfirmModal.classList.add('hidden');clearConfirmMessage();
    state.selections=[];state.selectedSlot=null;state.editing=null;state.slotRestoration=null;state.confirmationPrices=[];state.reminderReviewedPreference=null;els.memberNote.value='';
    window.BookingCalendarPractice?.restore?.(p.calendar,sameScope);
    resetReminderPreference();window.BookingBenefits?.setBookingContext?.('');window.BookingBenefits?.clearSelection?.();
    window.BookingServiceCategoryPicker?.restorePracticeView?.(sameScope?p.categoryView:[]);
    window.BookingGroupUI?.restorePracticeDraft?.(p.group,sameScope);
    if(sameScope){els.confirmBookingButton.disabled=false;updateBenefitControls();updateEditingLabel();renderServices();applySelectionConstraints(false);els.formMessage.textContent=p.formMessage.text;els.formMessage.className=p.formMessage.className;if(els.bookingManagementStatus&&p.managementStatus){els.bookingManagementStatus.textContent=p.managementStatus.text;els.bookingManagementStatus.className=p.managementStatus.className;els.bookingManagementStatus.hidden=p.managementStatus.hidden;}}
    for(const button of p.exits)button.remove();p.notice.remove();document.body.removeAttribute('data-native-booking-practice');state.nativePractice=null;
    if(sameScope){window.NativePagePractice?.restoreTierView?.(p.tierView);if(p.opener?.isConnected)p.opener.focus({preventScroll:true});}
  }
  // A refreshed slot with the same clock time still needs a new review.
  function currentPracticeEditSlot(review,serverNow){
    const now=Date.parse(serverNow);
    return review?.slot && review.editing===state.editing && review.date===els.bookingDate.value &&
      review.sequence===state.slotRequestSequence && review.slot===state.selectedSlot &&
      reminderStart()>Math.max(currentServerTimeMs(),Number.isFinite(now)?now:0);
  }
  function finishNativePractice(items){
    if(!practiceValid()||state.nativePractice.completed)return;
    try{
      if(state.editing)items=selectedItems();
      const participants=window.BookingGroupUI.validatePracticeDraft(items);
      if(state.editing && JSON.stringify(participants)!==state.nativePractice.editReview?.participants)
        return showConfirmMessage('預約內容已變更，請返回重新確認。','error');
    }catch(error){showConfirmMessage(error?.message||'請完整選擇必要資料。','error');return;}
    state.nativePractice.completed=true;
    showConfirmMessage(state.editing?'模擬修改預約完成。原預約、時段、優惠與通知都沒有變更。':'模擬預約送出完成。沒有建立預約、保留時段、使用優惠或發送通知。','success');
    els.confirmBookingButton.disabled=true;refreshPracticeGuide();
  }


  // History actions use only the current member's latest loaded row.
  // Practice-rendered controls never fall through to the ordinary write path.
  function currentPracticeBooking(practice,booking){
    if(!practice||practice!==state.nativePractice||!practiceValid()||!state.historyOpen||state.historyDate!==booking.bookingDate||practice.cancelled.has(String(booking.bookingId)))return null;
    const rows=(state.startupHistory?.bookings||state.data.bookings)||[];
    const current=rows.find(row=>row.bookingId===booking.bookingId&&row.bookingDate===booking.bookingDate&&row.status===booking.status&&String(row.updatedAt||'')===String(booking.updatedAt||'')&&row.startTime===booking.startTime);
    return current&&canCancel(current)?current:null;
  }
  function simulateNativeCancellation(practice,booking){
    let current=currentPracticeBooking(practice,booking);
    if(!current||state.data.cancellationMode!=='direct')return;
    const text=`教學模式・確定取消 ${bookingDisplayTitle(current)} ${current.bookingDate} ${current.startTime}–${current.endTime} 的預約嗎？這不會取消真實預約。`;
    if(!window.confirm(text))return;
    current=currentPracticeBooking(practice,booking);
    if(!current||state.data.cancellationMode!=='direct')return;
    practice.cancelled.add(String(current.bookingId));practice.cancelResultDate=state.historyDate;renderBookings({recordsOnly:true});
    const status=els.bookingManagementStatus;
    if(status){status.className='form-message success';status.textContent='模擬取消預約完成，真實預約時段及票券均保留。';status.hidden=false;}
    if(state.nativePractice)refreshPracticeGuide();
  }

  const STATUS_LABELS = {
    pending: '等待管理端確認',
    confirmed: '已確認',
    completed: '服務已完成',
    rejected: '未通過',
    cancelled: '已取消',
    no_show: '爽約',
  };

  window.addEventListener('DOMContentLoaded', () => {
    [
      'loadingView', 'errorView', 'errorTitle', 'errorMessage', 'joinMemberButton', 'retryButton', 'bookingView',
      'memberName', 'memberProfileName', 'memberCode', 'memberTier',
      'bookingForm', 'servicePicker', 'serviceEmpty', 'selectedServiceList', 'selectedServiceEmpty', 'selectionSummary',
      'bookingDate', 'slotHint', 'slotGrid', 'retryBookingSlotsButton', 'memberNote', 'bookingReminderLeadHours', 'bookingReminderUnavailable', 'bookingReminderConfirmSummary', 'formMessage', 'submitBookingButton',
      'bookingList', 'bookingEmpty', 'bookingManagementStatus', 'bookingHistoryState', 'bookingHistoryStatus', 'retryBookingHistoryButton', 'bookingConfirmModal', 'closeBookingConfirmButton', 'cancelBookingConfirmButton',
      'bookingConfirmSummary', 'bookingConfirmMessage', 'confirmBookingButton',
      'bookingBenefits', 'bookingBenefitSelectionStatus', 'clearBookingBenefitsButton'
    ].forEach((id) => { els[id] = document.getElementById(id); });

    els.retryButton.addEventListener('click', () => window.location.reload());
    els.joinMemberButton.addEventListener('click', () => window.BookingSystem.openMemberJoin(state.config));
    els.bookingDate.addEventListener('change', dateChanged);
    window.addEventListener('booking:primary-service-filter-changed', renderServices);
    window.addEventListener('booking:primary-reassignment', discardIncompatiblePrimarySelections);
    els.retryBookingSlotsButton?.addEventListener('click', () => void loadSlots());
    window.addEventListener('member:access-ended', invalidateSlotRead);
    {
      window.NativeBookingPractice=Object.freeze({start:startNativePractice,stop:stopNativePractice,active:()=>Boolean(state.nativePractice),valid:practiceValid,generation:()=>state.nativePractice?.serial||0});
      for(const name of ['member:access-ended','pagehide'])window.addEventListener(name,()=>stopNativePractice(false));
      window.addEventListener('business:features-changed',()=>stopNativePractice());
      window.addEventListener('booking:pending-limit-blocked',()=>stopNativePractice());
      window.addEventListener('booking:restriction-changed',event=>{if(event.detail?.restricted)stopNativePractice();});
      window.addEventListener('keydown',event=>{if(state.nativePractice&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();stopNativePractice();}},true);
      document.addEventListener('click',event=>{if(!state.nativePractice)return;if(!practiceValid()){event.preventDefault();event.stopImmediatePropagation();stopNativePractice(false);return;}if(event.target.closest?.('a[href]')){event.preventDefault();event.stopImmediatePropagation();return;}window.NativePagePractice?.trackTierView?.(state.nativePractice.tierView,event.target);},true);
    }
    window.addEventListener('pagehide', invalidateSlotRead);
    els.bookingForm.addEventListener('submit', openConfirmation);
    refreshReminderOptions();
    els.bookingReminderLeadHours.addEventListener('change', () => {
      state.reminderWanted = els.bookingReminderLeadHours.value;
      state.pendingBookingWrite = null;
      refreshReminderOptions(state.reminderWanted);
    });
    els.bookingReminderLeadHours.addEventListener('focus', () => refreshReminderOptions());
    window.addEventListener('pagehide', () => clearTimeout(state.reminderBoundaryTimer));
    document.getElementById('cancelEditBookingButton').addEventListener('click', endEditing);
    window.addEventListener('booking:date-selected', beginNewBookingFromDateSelection);
    window.addEventListener('booking:restriction-changed',event=>{
      if(!event.detail?.restricted||state.editing||state.submitting)return;
      els.bookingConfirmModal?.classList.add('hidden');
      state.selectedSlot=null;refreshReminderOptions();state.slotRestoration=null;invalidateSlotRead();
      els.bookingBenefits.hidden=true;
    });
    window.addEventListener('booking:pending-limit-blocked', () => {
      if (state.editing) return;
      els.bookingConfirmModal.classList.add('hidden');
      state.selectedSlot = null;
      els.bookingBenefits.hidden = true;
      refreshReminderOptions();
      state.slotRestoration = null;
      invalidateSlotRead();
    });
    window.addEventListener('booking:history-date-selected', (event) => {
      const date = String(event.detail?.date || '');
      const noShowHistoryOnly=event.detail?.noShowHistoryOnly===true;
      if (!state.historyOpen || date !== state.historyDate || noShowHistoryOnly !== state.historyOnlyNoShow) resetDayHistory();
      state.historyDate = date;
      state.historyOnlyNoShow=noShowHistoryOnly;
      state.historyOpen = true;
      if (!loadDayHistory()) renderBookings({ recordsOnly: true });
    });
    window.addEventListener('booking:history-closed', () => {
      state.historyOpen = false;
      state.historyOnlyNoShow=false;
      resetDayHistory();
    });
    window.addEventListener('booking:grace-expired', () => { if (state.historyOpen) renderBookings({recordsOnly:true}); });
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state.data.today)renderNoShowHistory();});
    window.addEventListener('member:access-ended',clearNoShowHistory);
    window.addEventListener('booking:startup-failed',clearNoShowHistory);
    window.addEventListener('booking:settings-updated', event => {
      updateBookingActionsHint(event.detail?.settings);
      stopDisabledEdit();
    });
    els.retryBookingHistoryButton?.addEventListener('click', loadDayHistory);
    window.addEventListener('booking:member-loaded', event => {
      const memberId = String(event.detail?.profile?.lineUserId || '');
      const initialPreview = !state.historyMemberId && Boolean(memberId) &&
        els.bookingView?.hasAttribute?.('data-booking-date-preview');
      if (memberId !== state.historyMemberId && !initialPreview) {
        state.historyDate = '';
        state.historyOpen = false;
        state.historyOnlyNoShow=false;
        if(state.historyMemberId) clearNoShowHistory();
        resetDayHistory();
      }
      state.historyMemberId = memberId;
    });
    els.closeBookingConfirmButton.addEventListener('click', closeConfirmation);
    els.cancelBookingConfirmButton.addEventListener('click', closeConfirmation);
    els.confirmBookingButton.addEventListener('click', confirmBooking);
    els.clearBookingBenefitsButton.addEventListener('click', () => {
      if (state.submitting || !els.bookingConfirmModal.classList.contains('hidden')) return;
      window.BookingBenefits?.clearSelection?.();
      document.getElementById('bookingBenefitsStatus')?.focus();
    });
    els.bookingConfirmModal.addEventListener('click', (event) => {
      if (event.target === els.bookingConfirmModal && window.matchMedia('(max-width: 768px)').matches) closeConfirmation();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.bookingConfirmModal.classList.contains('hidden')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeConfirmation();
        return;
      }
      if (event.key !== 'Tab') return;
      const modal = [document.getElementById('bookingNoticeModal'), els.bookingConfirmModal, document.getElementById('bookingHolidayModal'), document.getElementById('appointmentPanel')]
        .find((node) => node && !node.classList.contains('hidden'));
      if (!modal) return;
      const focusable = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]')]
        .filter((node) => node.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    });
    window.addEventListener('beforeunload', () => { if (state.realtimeUnsubscribe) state.realtimeUnsubscribe(); });
    boot();
  });

  function createStartupTiming() {
    if (window.location.hostname !== 'integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app') return null;
    const query = new URLSearchParams(window.location.search);
    let enabled = query.get('startupDiagnostics') === '1';
    try {
      const lineState = query.get('liff.state');
      if (lineState) enabled ||= new URL(lineState, window.location.origin).searchParams.get('startupDiagnostics') === '1';
    } catch (_) {}
    if (!enabled || typeof window.performance?.now !== 'function') return null;

    // Only durations and static stage names are shown, never dates, tokens or records.
    const samples = new Map();
    const panel = document.createElement('details');
    panel.id = 'booking-startup-diagnostics';
    panel.open = true;
    const heading = document.createElement('summary');
    heading.textContent = '預約載入量測（從開頁起算）';
    const results = document.createElement('pre');
    panel.append(heading, results);
    document.body.append(panel);
    return (stage) => {
      if (samples.has(stage)) return;
      samples.set(stage, Math.round(window.performance.now()));
      results.textContent = [...samples].map(([label, ms]) => `${label} ${ms} ms`).join('\n');
    };
  }

  async function boot() {
    showView('loading');
    state.startupTiming = createStartupTiming();
    state.startupTiming?.('程式已開始');
    let awaitingDetails = false;
    const showDates = () => {
      if (awaitingDetails) {
        showView('date-preview');
        state.startupTiming?.('日期日曆可操作');
      }
    };
    window.addEventListener('booking:dates-ready', showDates);
    try {
      state.config = await window.BookingSystem.loadConfig();
      state.startupTiming?.('商家設定就緒');
      state.idToken = await window.BookingSystem.signIn(state.config, 'booking', { deferPresence: true });
      state.startupTiming?.('LINE 登入就緒');
      const hasTestSession = window.TestModeClient && typeof window.TestModeClient.getSessionToken === 'function' && window.TestModeClient.getSessionToken();
      const decoded = !hasTestSession && typeof window.liff?.getDecodedIDToken === 'function' ? window.liff.getDecodedIDToken() : null;
      const fallbackName = String(decoded?.name || 'LINE 會員');
      els.memberName.textContent = fallbackName;
      els.memberProfileName.textContent = fallbackName;
      const startupQuery = new URLSearchParams(window.location.search);
      if (!startupQuery.has('bookingId') && !startupQuery.has('receiptId')) {
        awaitingDetails = true;
        window.dispatchEvent(new Event('booking:prime-calendar'));
      }
      await refresh(false);
      awaitingDetails = false;
      showView('booking');
      state.startupTiming?.('預約資料就緒');
      window.requestAnimationFrame?.(() => {
        // Linked no-show history is revealed by the date-specific calendar handler.
        if(!document.getElementById('bookingDayModal')?.hasAttribute('data-no-show-history-only'))document.querySelector('.booking-detail-target')?.scrollIntoView?.({block:'center'});
      });
      window.dispatchEvent(new CustomEvent('user-tour:ready', { detail: { surface: 'booking', profile: state.profile, practiceCapabilities: bookingPracticeCapabilities() } }));
      window.BookingBenefits?.setServiceContext?.(
        bookingBenefitServiceContext(), window.BookingGroupUI?.partySize?.() || 1
      );
      window.BookingSystem.startBookingPresence?.(state.config, state.idToken);
      window.BookingBenefits?.start(state.config, state.idToken, {
        defer: !startupQuery.has('eventTicketId') && !startupQuery.has('bookingId'),
      });
      state.realtimeUnsubscribe = window.BookingSystem.subscribeRealtime(state.config, () => refresh(false), 'member', (signal = {}) => {
        const scope = String(signal?.scope || '');
        const eventType = String(signal?.eventType || '');
        const pointChanged = scope === 'points'
          || eventType === 'admin.stamps.add'
          || eventType === 'admin.member-grants.add'
          || eventType.startsWith('data.db.point_');
        if (pointChanged || scope === 'reconnect') window.BookingBenefits?.syncNow?.();
        else window.BookingBenefits?.invalidate?.();
      });
    } catch (error) {
      showError(error);
    } finally {
      awaitingDetails = false;
      window.removeEventListener('booking:dates-ready', showDates);
    }
  }

  function schedulePriceRefresh() {
    window.clearTimeout(state.priceRefreshTimer);
    if (state.config?.pricePublishing !== true) return;
    const times = (state.data.services || []).map(s => Date.parse(s.nextPriceAt || '')).filter(Number.isFinite);
    if (!times.length) return;
    const serverNow = Date.parse(state.data.serverNow || '') || Date.now();
    const delay = Math.max(1000, Math.min(2147483647, Math.min(...times) - serverNow + 150));
    state.priceRefreshTimer = window.setTimeout(() => refresh(false), delay);
  }

  function bootstrapView() {
    const query = new URLSearchParams(window.location.search);
    const bookingId = query.get('bookingId') || '';
    // Existing QA probes observe a booking by ID without opening the day; preserve their test-session contract.
    const qa = window.TestModeClient?.getSessionToken?.();
    return !query.has('bookingId') && !query.has('receiptId') && !qa
      ? { bookingId, view: 'date-first', activeHistory: true }
      : { bookingId, activeHistory: true };
  }

  function resetDayHistory() {
    if(state.nativePractice)state.nativePractice.cancelResultDate='';
    state.historyRequest = null;
    state.historyLoadedDate = '';
    state.historyFailure = '';
    state.startupHistory = null;
    state.historyNoShowBookings=[];
    if (els.bookingManagementStatus) {
      els.bookingManagementStatus.textContent = '';
      els.bookingManagementStatus.hidden = true;
    }
  }

  function usesDayHistory() {
    return state.data?.historyMode === 'by-date' || (!state.data.today &&
      els.bookingView?.hasAttribute?.('data-booking-date-preview') &&
      Boolean(state.config?.business) && bootstrapView().view === 'date-first');
  }

  // Fetch a single date after the member opens its record dialog. A fast date switch
  // or a successful write invalidates older responses without blocking booking actions.
  function loadDayHistory() {
    const date = state.historyDate;
    if ((!usesDayHistory()&&!state.historyOnlyNoShow) || !state.historyOpen || !date) return false;
    if (state.historyRequest?.date === date && state.historyRequest?.noShowHistoryOnly===state.historyOnlyNoShow) return true;
    const request = {date, noShowHistoryOnly:state.historyOnlyNoShow, idToken: state.idToken, generation: window.BusinessContext?.generation || 0};
    const isCurrent = () => state.historyRequest === request && state.historyOpen &&
      state.historyDate === date && state.idToken === request.idToken &&
      (window.BusinessContext?.generation || 0) === request.generation && state.historyOnlyNoShow===request.noShowHistoryOnly && (usesDayHistory()||state.historyOnlyNoShow);
    state.historyRequest = request;
    state.startupTiming?.('首次讀取當日紀錄');
    state.historyFailure = '';
    renderBookings({recordsOnly: true});
    Promise.resolve()
      .then(() => window.BookingSystem.request(state.config, 'member', request.idToken,
        'user.booking.bootstrap', {view: 'day-history', bookingDate: date, activeHistory: true,...(request.noShowHistoryOnly?{noShowHistoryOnly:true}:{})}))
      .then(result => {
        if (!isCurrent()) return;
        if (result?.historyDate !== date || !Array.isArray(result.bookings) ||
          result.bookings.some(booking => booking?.bookingDate !== date)) {
          throw new Error('回傳的預約紀錄與選取日期不符。');
        }
        const bookings = result.bookings.filter(booking=>isActiveBooking(booking)&&(!request.noShowHistoryOnly||booking.status==='no_show'));
        const cancellationMode = result.cancellationMode || 'unavailable';
        if(request.noShowHistoryOnly){
          state.historyNoShowBookings=bookings;
        } else if (state.data.today) {
          state.data.bookings = bookings;
          state.data.cancellationMode = cancellationMode;
        } else {
          state.startupHistory = {bookings, cancellationMode};
        }
        state.historyLoadedDate = date;
        state.startupTiming?.('首筆當日紀錄回應');
        window.dispatchEvent(new CustomEvent('booking:day-history-loaded', {
          detail: {bookings, bookingGroups: result.bookingGroups},
        }));
      })
      .catch(() => {
        if (isCurrent()) state.historyFailure = '當日預約紀錄暫時無法載入，請再試一次。';
      })
      .finally(() => {
        if (!isCurrent()) return;
        state.historyRequest = null;
        renderBookings({recordsOnly: true});
      });
    return true;
  }

  function bookingPracticeCapabilities(){
    const settings=state.data.settings;
    return {groupBooking:Number(settings?.maxPartySize)>1,cancelBooking:state.data.cancellationMode==='direct',
      modifyBooking:!state.hideMemberEdit && window.MemberPractice?.canPracticeOnlineEdit?.({settings,today:state.data.today,now:currentServerTimeMs(),canModifyOnline:window.BookingOnsiteEditPolicy?.canModifyOnline})===true,
      ...(window.MemberPractice?.bookingTechnicianCapabilities?.(settings)??{
        primaryRequired:Boolean(settings?.primaryTechnicianId&&settings?.requirePrimaryTechnician!==false&&settings?.memberPrimaryOptional!==true)
      }),
      reminder:Boolean(els.bookingReminderLeadHours)};
  }

  async function refresh(showMessage = true) {
    const refreshSequence = ++state.refreshSequence;
    if(state.noShowHistoryRequest){state.noShowHistoryRequest=null;const more=document.querySelector('#bookingNoShowHistory button[data-no-show-more]');if(more)more.disabled=false;}
    try {
      const [bookingData, profile] = await Promise.all([
        window.BookingSystem.request(state.config, 'member', state.idToken, 'user.booking.bootstrap', bootstrapView())
          .then(data => { state.startupTiming?.('服務與預約規則回應'); return data; }),
        window.BookingSystem.memberProfile(state.config, state.idToken)
          .then(profile => {
            state.startupTiming?.('會員資料回應');
            if (!state.data.today && refreshSequence === state.refreshSequence) renderMemberProfile(profile);
            return profile;
          }),
      ]);
      // Realtime、手動刷新與 QA refresh 可能同時進行；只允許最後發出的 refresh
      // 寫回畫面，避免較舊的 Bootstrap 回應覆蓋較新的預約狀態。
      if (refreshSequence !== state.refreshSequence) return false;
      // A background bootstrap must not discard the selected time merely
      // because the slots grid is rebuilt before it can be revalidated.
      const priorSlot = state.selectedSlot;
      const priorDate = els.bookingDate.value;
      const priorItemsKey = JSON.stringify(selectedItems());
      const startupDay = !state.data.today && usesDayHistory() && Boolean(profile?.lineUserId);
      const reuseOpenDay = bookingData?.historyMode === 'by-date' && state.historyOpen && (startupDay ||
        (state.data?.historyMode === 'by-date' && String(profile?.lineUserId || '') === state.historyMemberId));
      const openDayRows = reuseOpenDay ? (state.startupHistory?.bookings || state.data.bookings) : null;
      const openDayCancellationMode = state.startupHistory?.cancellationMode || state.data.cancellationMode;
      if (!reuseOpenDay && usesDayHistory()) resetDayHistory();
      state.noShowHistoryRequest=null;
      state.data = bookingData || state.data;
      if (Array.isArray(state.data.bookings)) state.data.bookings = state.data.bookings.filter(isActiveBooking);
      if (openDayRows) {
        state.data.bookings = openDayRows;
        state.data.cancellationMode = openDayCancellationMode;
      }
      schedulePriceRefresh();
      syncServerClock(state.data.serverNow);
      state.profile = profile || {};
      if(state.nativePractice&&!practiceValid())stopNativePractice(false);
      window.MemberMonthlyTierBenefits?.bind(document.querySelector('[data-member-monthly-tier-widget]'), state.config, state.idToken, state.profile, 'booking');
      window.dispatchEvent(new CustomEvent('booking:member-loaded', { detail: { profile: state.profile } }));
      // Older booking-api versions omit the notice; the scoped calendar API supplies it.
      // Never clear a valid calendar notice merely because this field is absent.
      if (Object.prototype.hasOwnProperty.call(state.data?.settings || {}, 'bookingNotice')) {
        window.BookingSystem.setBookingNotice(state.data.settings.bookingNotice);
      }
      pruneSelections();
      if (priorDate !== els.bookingDate.value || priorItemsKey !== JSON.stringify(selectedItems())) {
        state.slotRestoration = null;
      } else if (priorSlot?.startTime) {
        state.slotRestoration = { bookingDate: priorDate, itemsKey: priorItemsKey, startTime: priorSlot.startTime };
      }
      renderMemberProfile();
      renderBookingRestriction();
      state.noShowHistoryAllowed=true;
      renderNoShowHistory();
      renderServices();
      // Read-only catalog for dates requiring a telephone reservation.
      window.dispatchEvent(new CustomEvent('booking:services-updated', {
        detail: { services: userServices().map((service) => ({
          serviceId: service.serviceId, title: service.title, description: service.description,
          durationMinutes: service.durationMinutes, priceAmount: service.priceAmount,
          requiresCompanionService: service.requiresCompanionService,
        })) },
      }));
      const reusedStartupResult = reuseOpenDay && startupDay && (state.historyLoadedDate === state.historyDate || state.historyFailure);
      state.startupHistory = null;
      if (reusedStartupResult || !loadDayHistory()) renderBookings();
      applySelectionConstraints(false);
      window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: { settings: state.data.settings, today: state.data.today, technicians: state.data.technicians, practiceCapabilities: bookingPracticeCapabilities() } }));
      let pendingGateRefresh = null;
      window.dispatchEvent(new CustomEvent('booking:record-data-changed', { detail: { waitUntil: promise => { pendingGateRefresh = promise; } } }));
      if (pendingGateRefresh && await pendingGateRefresh === false) return false;
      if (refreshSequence !== state.refreshSequence) return false;
      if (selectedItems().length && els.bookingDate.value) {
        const slotRefresh = loadSlots();
        state.slotRefreshPromise = slotRefresh;
        try { await slotRefresh; }
        finally { if (state.slotRefreshPromise === slotRefresh) state.slotRefreshPromise = null; }
      } else state.slotRestoration = null;
      if (refreshSequence !== state.refreshSequence) return false;
      window.BookingBenefits?.invalidate();
      if (showMessage) showFormMessage('資料已更新。', 'success');
      return true;
    } catch (error) {
      if (refreshSequence !== state.refreshSequence) return false;
      // Let boot own initial failures; otherwise it would reveal an empty booking
      // view and subscribe to realtime immediately after showError returned.
      if (!state.data.today) throw error;
      showFormMessage(error?.message || '資料暫時無法更新。', 'error');
      return false;
    }
  }

  function pruneSelections() {
    const valid = new Set(userServices().map((service) => service.serviceId));
    state.selections = state.selections.filter((selection) => valid.has(selection.serviceId));
  }

  function userServices() {
    return (state.data.services || []).filter((service) => service.serviceId !== STORE_SERVICE_ID);
  }

  function pendingBookingLimitReached() {
    return !state.editing && (els.bookingView?.hasAttribute?.('data-booking-pending-limit') ||
      els.bookingView?.hasAttribute?.('data-booking-cap-unverified'));
  }
  function pendingBookingLimitMessage() {
    return els.bookingView?.hasAttribute?.('data-booking-cap-unverified')
      ? '目前無法確認預約名額，請稍後再試。' : '待確認預約已達上限，暫時無法新增預約。';
  }
  function bookingRestricted() {
    const r=state.data.bookingRestriction;
    return !state.editing && r?.restricted===true && Date.parse(r.expiresAt)>currentServerTimeMs();
  }
  function renderBookingRestriction() {
    document.getElementById('bookingRestrictionNotice')?.remove();
    document.getElementById('bookingNoShowPolicy')?.remove();
    const r=state.data.bookingRestriction,p=r?.policy;
    window.clearTimeout(state.restrictionExpiryTimer);
    const now=currentServerTimeMs(),expires=Date.parse(r?.expiresAt || '');
    const restricted=r?.restricted===true && Number.isFinite(expires) && expires>now;
    const wasRestricted=els.bookingView?.hasAttribute?.('data-booking-restricted')===true;
    els.bookingView?.toggleAttribute?.('data-booking-restricted',restricted);
    const validActive=p?.enabled===true && Number.isInteger(p.thresholdCount) && p.thresholdCount>0 &&
      Number.isInteger(p.lookbackDays) && p.lookbackDays>0 && Number.isInteger(p.durationCount) && p.durationCount>0 &&
      Number.isInteger(p.graceMinutes) && p.graceMinutes>=0 && ['weeks','months'].includes(p.durationUnit);
    if(validActive){
      const policy=document.createElement('section');policy.id='bookingNoShowPolicy';policy.className='booking-no-show-policy';
      const heading=document.createElement('h3');heading.textContent='爽約制度';
      const details=document.createElement('p');
      details.textContent='預約寬限時間：'+p.graceMinutes+' 分鐘。最近 '+p.lookbackDays+' 天內累計達 '+p.thresholdCount+' 次爽約，將限制線上預約 '+p.durationCount+' '+(p.durationUnit==='weeks'?'週':'個月')+'。';
      policy.append(heading,details);document.getElementById('bookingNotice')?.after(policy);
    }
    if(!restricted){
      if(wasRestricted)window.dispatchEvent(new CustomEvent('booking:restriction-changed',{detail:{restricted:false}}));
      return;
    }
    const notice=document.createElement('section');notice.id='bookingRestrictionNotice';notice.className='booking-restriction-notice';notice.setAttribute('role','status');
    const title=document.createElement('h3');title.textContent='因爽約次數已達限制，暫時無法線上預約';title.tabIndex=-1;
    const text=document.createElement('p');text.textContent='到期時間：'+new Date(r.expiresAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+'。既有預約與會員權益仍可查詢。';notice.append(title,text);
    const anchor=document.getElementById('bookingNotice');
    if(anchor)anchor.before(notice);else els.bookingForm.before(notice);
    if(!wasRestricted)window.dispatchEvent(new CustomEvent('booking:restriction-changed',{detail:{restricted:true,editing:Boolean(state.editing)}}));
    // timer-policy: deadline; reason=restore normal booking view at the existing restriction expiry without polling; cleanup=next restriction read or pagehide; test=booking-calendar-day-records.spec.cjs
    state.restrictionExpiryTimer=window.setTimeout(renderBookingRestriction,Math.min(2147483647,Math.max(1,Math.ceil(expires-now))));

  }
  function taipeiCivilDate() {
    return new Date(currentServerTimeMs()+8*3600000).toISOString().slice(0,10);
  }

  function clearNoShowHistory() {
    state.noShowHistoryAllowed=false;
    state.noShowHistoryRequest=null;
    window.clearTimeout(state.noShowHistoryTimer);
    document.getElementById('bookingNoShowHistory')?.remove();
  }

  function validNoShowHistoryRecord(row) {
    return row?.status==='no_show' && /^\d{4}-\d{2}-\d{2}$/.test(row.bookingDate||'') &&
      /^\d{2}:\d{2}$/.test(row.startTime||'') && /^\d{2}:\d{2}$/.test(row.endTime||'');
  }

  // The authenticated bootstrap already resolves an exact notification booking,
  // even when it is older than the first history page. Never infer its date from
  // the link itself or page through unrelated records to find it.
  function linkedPastNoShow(bookings = state.data.bookings || []) {
    const id = new URLSearchParams(window.location.search).get('bookingId');
    if (!id) return null;
    const today = taipeiCivilDate();
    return bookings.find(row => String(row.bookingId) === id && isActiveBooking(row) &&
      validNoShowHistoryRecord(row) && row.bookingDate < today) || null;
  }

  function renderNoShowHistory() {
    window.clearTimeout(state.noShowHistoryTimer);
    if(!state.data.today||!state.noShowHistoryAllowed) return;
    const today=taipeiCivilDate(), projection=state.data.noShowHistory;
    const linked=linkedPastNoShow();
    const source=Array.isArray(projection?.records)?[...projection.records,...(linked?[linked]:[])]:state.data.bookings||[];
    const grouped=new Map();
    for(const row of source.filter(validNoShowHistoryRecord)){
      if(row.bookingDate>=today)continue;
      const rows=grouped.get(row.bookingDate)||[];
      if(!rows.some(x=>x.startTime===row.startTime&&x.endTime===row.endTime&&String(x.startAt||'').slice(0,10)===String(row.startAt||'').slice(0,10)&&String(x.endAt||'').slice(0,10)===String(row.endAt||'').slice(0,10)))rows.push(row);
      grouped.set(row.bookingDate,rows);
    }
    if(source.some(row=>validNoShowHistoryRecord(row)&&row.bookingDate===today)){
      const next=Date.parse(today+'T00:00:00+08:00')+86400000;
      // timer-policy: deadline; reason=move confirmed no-show records to history at Taipei civil midnight without polling; cleanup=refresh or pagehide or member access ended; test=booking-calendar-day-records.spec.cjs
      state.noShowHistoryTimer=window.setTimeout(()=>{renderNoShowHistory();window.dispatchEvent(new Event('booking:no-show-history-rollover'));},Math.max(1,Math.ceil(next-currentServerTimeMs())));
    }
    let section=document.getElementById('bookingNoShowHistory');
    if(!grouped.size&&!projection?.more&&!projection?.unavailable){section?.remove();return;}
    if(!section){
      section=document.createElement('section');section.id='bookingNoShowHistory';section.className='booking-no-show-history';section.setAttribute('aria-labelledby','bookingNoShowHistoryTitle');
    }
    const activeDate=section.contains(document.activeElement)?document.activeElement.dataset.noShowDate:'';
    const heading=document.createElement('h3');heading.id='bookingNoShowHistoryTitle';heading.textContent='爽約紀錄';
    const list=document.createElement('div');list.className='booking-no-show-history-list';
    for(const [date,rows] of [...grouped.entries()].sort(([a],[b])=>b.localeCompare(a))){
      const button=document.createElement('button');button.type='button';button.className='calendar-day booking-date-item has-booking';button.dataset.noShowDate=date;
      const label=document.createElement('strong');label.className='booking-date-label';label.textContent=date.replaceAll('-','/');
      const times=document.createElement('span');times.className='calendar-booking-times';
      rows.sort((a,b)=>a.startTime.localeCompare(b.startTime)).forEach(row=>{
        const item=document.createElement('small');item.dataset.bookingTimeStatus='no_show';
        const startDate=String(row.startAt||'').slice(0,10),endDate=String(row.endAt||'').slice(0,10);
        item.textContent=(startDate&&startDate!==date?'隔日 ':'')+row.startTime+'–'+row.endTime+(endDate&&endDate!==date?'（隔日結束）':'')+' 爽約';item.title=item.textContent;times.append(item);
      });
      button.append(label,times);button.addEventListener('click',()=>window.dispatchEvent(new CustomEvent('booking:no-show-history-open',{detail:{date,trigger:button}})));
      list.append(button);
    }
    section.replaceChildren(heading,list);
    if(projection?.unavailable){const msg=document.createElement('p');msg.setAttribute('role','status');msg.textContent='爽約紀錄暫時無法載入。';const retry=document.createElement('button');retry.type='button';retry.className='button button-light';retry.textContent='重新載入爽約紀錄';retry.addEventListener('click',()=>refresh(false));section.append(msg,retry);}
    if(projection?.more&&projection.nextCursor){
      const more=document.createElement('button');more.type='button';more.className='button button-light';more.dataset.noShowMore='true';more.textContent='載入更多爽約紀錄';more.disabled=Boolean(state.noShowHistoryRequest);
      more.addEventListener('click',()=>loadMoreNoShowHistory(more));section.append(more);
      const info=document.createElement('p');info.id='bookingNoShowHistoryStatus';info.setAttribute('role','status');section.append(info);
    }
    const anchor=document.getElementById('bookingNoShowPolicy')||document.getElementById('bookingNotice');
    anchor?.after(section);
    if(activeDate)list.querySelector('[data-no-show-date="'+activeDate+'"]')?.focus({preventScroll:true});
  }

  async function loadMoreNoShowHistory(button) {
    const projection=state.data.noShowHistory;
    if(state.noShowHistoryRequest||!projection?.more||!projection.nextCursor)return;
    const request={token:state.idToken,generation:window.BusinessContext?.generation||0,sequence:state.refreshSequence,projection};
    state.noShowHistoryRequest=request;button.disabled=true;
    const current=()=>state.noShowHistoryRequest===request&&state.idToken===request.token&&state.refreshSequence===request.sequence&&
      (window.BusinessContext?.generation||0)===request.generation&&state.data.noShowHistory===projection;
    try{
      const next=await window.BookingSystem.request(state.config,'member',request.token,'user.booking.no-show-history',{cursor:projection.nextCursor});
      if(!current())return;
      const result=next?.noShowHistory||next;
      if(!Array.isArray(result?.records)||result.records.some(row=>!validNoShowHistoryRecord(row))||typeof result.more!=='boolean'||
        (result.more&&(!result.nextCursor||JSON.stringify(result.nextCursor)===JSON.stringify(projection.nextCursor))))throw new Error('紀錄暫時無法載入');
      state.data.noShowHistory={records:[...projection.records,...result.records],more:result.more,nextCursor:result.nextCursor};
      state.noShowHistoryRequest=null;renderNoShowHistory();
      (document.querySelector('#bookingNoShowHistory [data-no-show-more]')||Array.from(document.querySelectorAll('#bookingNoShowHistory [data-no-show-date]')).at(-1))?.focus({preventScroll:true});
    }catch{
      if(current()){
        state.noShowHistoryRequest=null;
        const visibleButton=document.querySelector('#bookingNoShowHistory [data-no-show-more]');
        if(visibleButton)visibleButton.disabled=false;
        const msg=document.getElementById('bookingNoShowHistoryStatus');if(msg)msg.textContent='爽約紀錄暫時無法載入，請再試一次。';
      }
    }
  }

  function renderMemberProfile(profile = state.profile || {}) {
    const name = String(profile.displayName || els.memberName.textContent || 'LINE 會員');
    els.memberName.textContent = name;
    els.memberProfileName.textContent = name;
    els.memberCode.textContent = String(profile.memberCode || '—');
    els.memberTier.textContent = String(profile.tier || '銅級會員');
  }

  function primaryTechnicianOffers(serviceId) {
    return window.BookingGroupUI?.primaryTechnicianOffers?.(serviceId) !== false;
  }

  function renderServices() {
    const catalog = userServices();
    const services = catalog.filter((service) => primaryTechnicianOffers(service.serviceId));
    const selectedIds = new Set(state.selections.map((selection) => selection.serviceId));
    const available = services.filter((service) => !selectedIds.has(service.serviceId));
    els.servicePicker.replaceChildren();

    if (available.length) {
      appendServiceCategoryGroups(
        els.servicePicker,
        available,
        (service) => service,
        (service) => createServiceChoiceRow(service),
        'service-picker',
        true,
      );
    }

    window.BookingServiceCategoryPicker?.enhance(els.servicePicker, 0);

    const noServices = services.length === 0;
    const allSelected = services.length > 0 && available.length === 0;
    els.serviceEmpty.classList.toggle('hidden', !noServices && !allSelected);
    const emptyTitle = els.serviceEmpty.querySelector('strong');
    if (emptyTitle) emptyTitle.textContent = allSelected ? '可選項目已全部加入目前選擇'
      : catalog.length && window.BookingGroupUI?.primaryTechnicianSelected?.()
        ? '此技師目前沒有可預約的項目' : '目前沒有開放的預約項目';

    renderSelectedServices();
    // A group already publishes its scoped amounts and party size. Replacing them
    // with the first participant alone can revoke a valid ticket during a repaint.
    if ((window.BookingGroupUI?.partySize?.() ?? 1) === 1) {
      window.BookingBenefits?.setServiceContext?.(bookingBenefitServiceContext());
    }
  }

  function createServiceChoiceRow(service) {
    const row = document.createElement('article');
    row.className = 'service-choice';
    row.dataset.serviceId = String(service.serviceId || '');

    const main = document.createElement('div');
    main.className = 'service-choice-main';
    const text = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = service.title;
    const meta = document.createElement('small');
    meta.textContent = `服務 ${Number(service.durationMinutes || 0)} 分鐘 · ${formatMoney(service.priceAmount)}${service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
    text.append(title, meta);
    const rewardBadge = primaryBookingItemReward(service);
    if (rewardBadge) text.append(rewardBadge);
    main.appendChild(text);

    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'service-add-button';
    addButton.textContent = '增加';
    addButton.setAttribute('aria-label', `增加 ${service.title}`);
    addButton.addEventListener('click', (event) => addSelection(service,
      event.detail === 0 && document.activeElement === addButton));

    row.append(main, addButton);
    return row;
  }

  function renderSelectedServices() {
    const rows = selectedServiceRows();
    els.selectedServiceList.replaceChildren();
    els.selectedServiceEmpty.classList.toggle('hidden', rows.length > 0);

    if (!rows.length) return;
    appendServiceCategoryGroups(
      els.selectedServiceList,
      rows,
      (entry) => entry.service,
      (entry) => createSelectedServiceRow(entry),
      'selected-service-list',
    );
  }

  function createSelectedServiceRow(item) {
    const row = document.createElement('article');
    row.className = 'selected-service-item';

    const text = document.createElement('div');
    text.className = 'selected-service-main';
    const title = document.createElement('strong');
    title.textContent = item.service.title;
    const meta = document.createElement('small');
    meta.textContent = `服務 ${Number(item.service.durationMinutes || 0)} 分鐘 · ${formatMoney(item.service.priceAmount)}${item.service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
    text.append(title, meta);
    const rewardBadge = primaryBookingItemReward(item.service);
    if (rewardBadge) text.append(rewardBadge);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'selected-service-remove';
    removeButton.textContent = '移除';
    removeButton.setAttribute('aria-label', `移除 ${item.service.title}`);
    removeButton.addEventListener('click', () => removeSelection(item.selectionId));

    row.append(text, removeButton);
    return row;
  }

  function appendServiceCategoryGroups(container, entries, getService, createRow, listClass, sortByPrice = false) {
    const groups = new Map();
    for (const entry of entries) {
      const service = getService(entry);
      if (!service) continue;
      const label = serviceTypeOf(service) || '其他';
      const key = serviceTypeKey(label) || '其他';
      let group = groups.get(key);
      if (!group) {
        group = { label, entries: [] };
        groups.set(key, group);
      }
      group.entries.push(entry);
    }

    const configuredTypeOrder = typeof state === 'object' ? state.data?.settings?.serviceTypes : [];
    const sortTypes = window.BookingServicePriceSort?.sortGroupsByType;
    const visibleGroups = typeof sortTypes === 'function'
      ? sortTypes(Array.from(groups.values()), configuredTypeOrder)
      : Array.from(groups.values());
    for (const group of visibleGroups) {
      const section = document.createElement('section');
      const colorSlot = window.BookingServiceTypeColor?.slot?.(group.label) ?? 0;
      section.className = `service-info service-type-group service-type-color-${colorSlot}`;
      if (listClass === 'service-picker') {
        section.className += ' booking-service-category';
        section.dataset.serviceCategory = serviceTypeKey(group.label);
      }
      section.dataset.serviceTypeColor = String(colorSlot);
      section.setAttribute('aria-label', `${group.label}服務`);

      const heading = document.createElement('strong');
      heading.textContent = `${group.label}（${group.entries.length}）`;
      const list = document.createElement('div');
      list.className = listClass;
      const priceSorter = window.BookingServicePriceSort?.sortEntriesByPrice;
      const visibleEntries = sortByPrice && typeof priceSorter === 'function'
        ? priceSorter(group.entries, getService)
        : group.entries;
      visibleEntries.forEach((entry) => list.appendChild(createRow(entry)));
      section.append(heading);
      section.append(list);
      container.appendChild(section);
    }
  }

  function addSelection(service, restoreFocus) {
    if (!primaryTechnicianOffers(service.serviceId)) return;
    const existingServices = selectedServiceRows().map((item) => item.service);
    if (service.requiresCompanionService && !existingServices.some((item) => !item.requiresCompanionService)) {
      window.BookingSystem.showNotice(`${service.title} 是加購項目，請先選擇一個一般項目後再加入。`, { title: '加購項目提醒' });
      return;
    }
    const duplicateCount = state.selections.filter((selection) => selection.serviceId === service.serviceId).length;
    if (duplicateCount >= 2) {
      showFormMessage(`${service.title} 已加入兩次，無法再重複加入。`, 'error');
      return;
    }

    const warnings = [];
    if (duplicateCount > 0) warnings.push(`${service.title} 已有選擇。`);
    const serviceType = serviceTypeOf(service);
    if (serviceType) {
      const sameTypeRows = selectedServiceRows().filter((item) => serviceTypeKey(serviceTypeOf(item.service)) === serviceTypeKey(serviceType));
      if (sameTypeRows.length) {
        const names = [...new Set(sameTypeRows.map((item) => item.service.title))].join('、');
        warnings.push(`目前已選擇相同類型「${serviceType}」的項目：${names}。`);
      }
    }
    if (warnings.length && !window.confirm(`${warnings.join('\n')}\n\n仍要加入這個預約項目嗎？`)) return;

    state.selections.push({
      selectionId: crypto.randomUUID(),
      serviceId: service.serviceId,
    });
    selectionChanged();
    window.BookingServiceCategoryPicker?.scrollToStart?.(els.servicePicker.closest('fieldset'), restoreFocus);
  }

  function discardIncompatiblePrimarySelections(event) {
    const ids = new Set(event.detail?.allowedServiceIds ?? []);
    const catalog = new Map(userServices().map(service => [service.serviceId, service]));
    let remaining = state.selections.filter(selection => ids.has(selection.serviceId) && catalog.has(selection.serviceId));
    if (!remaining.some(selection => !catalog.get(selection.serviceId).requiresCompanionService)) remaining = [];
    if (remaining.length === state.selections.length) return;
    state.selections = remaining;
    selectionChanged();
  }

  function removeSelection(selectionId) {
    const index = state.selections.findIndex((selection) => selection.selectionId === selectionId);
    if (index < 0) return;
    const serviceMap = new Map(userServices().map((service) => [service.serviceId, service]));
    const remainingServices = state.selections
      .filter((_, selectionIndex) => selectionIndex !== index)
      .map((selection) => serviceMap.get(selection.serviceId))
      .filter(Boolean);
    if (remainingServices.some((service) => service.requiresCompanionService)
        && !remainingServices.some((service) => !service.requiresCompanionService)) {
      window.BookingSystem.showNotice('加購項目不能單獨保留，請先移除加購項目再移除最後一個一般項目。', { title: '加購項目提醒' });
      return;
    }
    state.selections.splice(index, 1);
    selectionChanged();
  }

  function selectedItems() {
    const counts = new Map();
    for (const selection of state.selections) {
      counts.set(selection.serviceId, (counts.get(selection.serviceId) || 0) + 1);
    }
    const items = [...counts.entries()]
      .filter(([, count]) => count >= 1 && count <= 2)
      .map(([serviceId, count]) => ({ serviceId, quantity: count }));
    if (items.length) items.push({ serviceId: STORE_SERVICE_ID, quantity: 1 });
    return items;
  }

  function selectedServiceRows() {
    const byId = new Map(userServices().map((service) => [service.serviceId, service]));
    return state.selections
      .map((selection) => ({ ...selection, service: byId.get(selection.serviceId) }))
      .filter((item) => item.service);
  }

  // Match the server's canonical booking_items unit-price × quantity rule,
  // including the automatically inserted in-store service when priced.
  function bookingBenefitServiceContext() {
    const selectedServiceIds = new Set(selectedServiceRows()
      .map((item) => String(item.service?.serviceId || item.serviceId || '').trim())
      .filter(Boolean));
    const priceById = new Map((state.data.services || []).map((service) => [String(service.serviceId), Number(service.priceAmount || 0)]));
    return selectedItems()
      .filter((item) => selectedServiceIds.has(String(item.serviceId)) || item.serviceId === STORE_SERVICE_ID)
      .map((item) => ({
        serviceId: String(item.serviceId),
        amount: Math.max(0, priceById.get(String(item.serviceId)) || 0) * Number(item.quantity || 1),
      }));
  }

  function serviceDurationMinutes() {
    return selectedServiceRows().reduce((sum, item) => sum + Number(item.service.durationMinutes || 0), 0);
  }

  function storeServiceMinutes() {
    const service = (state.data.services || []).find((item) => item.serviceId === STORE_SERVICE_ID);
    const value = Number(service?.durationMinutes ?? DEFAULT_STORE_SERVICE_MINUTES);
    return Number.isInteger(value) && value >= 0 ? value : DEFAULT_STORE_SERVICE_MINUTES;
  }

  function totalDurationMinutes() {
    return serviceDurationMinutes() + storeServiceMinutes();
  }

  function totalAmount() {
    const services = new Map((state.data.services || []).map((service) => [service.serviceId, service]));
    return selectedItems().reduce((sum, item) => {
      const service = services.get(item.serviceId);
      return sum + (Number(service?.priceAmount || 0) * Number(item.quantity || 0));
    }, 0);
  }

  function serviceTypeOf(service) {
    const description = String(service?.description || '');
    return description.startsWith(TYPE_PREFIX) ? description.slice(TYPE_PREFIX.length).trim() : '';
  }

  function serviceTypeKey(value) {
    return String(value || '').trim().toLocaleLowerCase('zh-Hant-TW');
  }

  function primaryBookingItemReward(service) {
    const eligible = window.BookingGroupUI?.bookingItemRewardEligible?.(0,service.serviceId) === true;
    return window.BookingSystem?.createBookingItemReward?.(service,state.data?.settings?.serviceTypeRewards,eligible,els.bookingDate?.value);
  }

  function duplicateTypeGroups(rows = selectedServiceRows()) {
    const groups = new Map();
    for (const item of rows) {
      const label = serviceTypeOf(item.service);
      const key = serviceTypeKey(label);
      if (!key) continue;
      const group = groups.get(key) || { label, titles: [], count: 0 };
      group.count += 1;
      group.titles.push(item.service.title);
      groups.set(key, group);
    }
    return [...groups.values()].filter((group) => group.count > 1);
  }

  function globalMinimumDate() {
    return window.BookingSystem.addDays(state.data.today, Number(state.data.settings?.minAdvanceDays || 0));
  }

  function globalMaximumDate() {
    const settings = state.data.settings || {};
    if (typeof settings.latestBookingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(settings.latestBookingDate)) return settings.latestBookingDate;
    if (settings.maxAdvanceMonths != null) return window.BookingSystem.addDays(state.data.today, -1);
    const maxAdvanceDays = Number(settings.maxAdvanceDays || 0);
    return maxAdvanceDays > 0 ? window.BookingSystem.addDays(state.data.today, maxAdvanceDays) : '';
  }

  function selectionChanged() {
    state.slotRestoration = null;
    clearFormMessage();
    state.selectedSlot = null;
    refreshReminderOptions();
    renderServices();
    applySelectionConstraints(true);
  }

  function applySelectionConstraints(loadAfter) {
    const rows = selectedServiceRows();
    // Invalidate any in-flight result when an item is added or removed.
    if (loadAfter) state.benefitSlot = null;
    invalidateSlotRead();
    els.slotGrid.replaceChildren();
    state.selectedSlot = null;
    if (els.bookingBenefits) els.bookingBenefits.hidden = true;
    refreshReminderOptions();
    els.submitBookingButton.disabled = true;
    const minimumDate = globalMinimumDate();
    const maximumDate = globalMaximumDate();
    els.bookingDate.min = minimumDate;
    els.bookingDate.max = maximumDate;

    if (!rows.length) {
      els.bookingDate.disabled = !els.bookingDate.value;
      els.selectionSummary.classList.add('hidden');
      notifySelectionChanged();
      const missingItemsHint = window.BookingGroupUI?.missingItemsHint?.() || '';
      els.slotHint.textContent = missingItemsHint || '請先選擇至少一個預約項目。';
      return;
    }

    const serviceMinutes = serviceDurationMinutes();
    const includedMinutes = storeServiceMinutes();
    const totalMinutes = serviceMinutes + includedMinutes;
    els.bookingDate.disabled = false;
    if (!els.bookingDate.value || els.bookingDate.value < minimumDate || (maximumDate && els.bookingDate.value > maximumDate)) els.bookingDate.value = minimumDate;
    els.selectionSummary.classList.remove('hidden');
    // Clear the previous quote before the synchronous group listener rebuilds it.
    els.selectionSummary.replaceChildren();
    notifySelectionChanged();
    const missingItemsHint = window.BookingGroupUI?.missingItemsHint?.() || '';
    els.slotHint.textContent = missingItemsHint || '正在計算整段服務時間可使用的時段…';
    if (!missingItemsHint && loadAfter && els.bookingDate.value) loadSlots();
  }

  function notifySelectionChanged() {
    window.dispatchEvent(new CustomEvent('booking:selection-changed', {
      detail: { items: selectedItems() },
    }));
  }

  async function dateChanged() {
    state.slotRestoration = null;
    state.benefitSlot = null;
    // A participant edit can remove a ticket and dispatch this same-date reload in one action.
    if (!state.benefitRemovalDate || state.benefitRemovalDate !== els.bookingDate.value) clearFormMessage();
    state.benefitRemovalDate = null;
    state.selectedSlot = null;
    if (els.bookingBenefits) els.bookingBenefits.hidden = true;
    refreshReminderOptions();
    await loadSlots();
  }

  function invalidateSlotRead() {
    const sequence = ++state.slotRequestSequence;
    state.slotReadController?.abort();
    state.slotReadController = null;
    state.loadingSlots = false;
    els.slotGrid?.removeAttribute('data-loading');
    if (els.retryBookingSlotsButton) els.retryBookingSlotsButton.hidden = true;
    return sequence;
  }

  async function loadSlots() {
    const sequence = invalidateSlotRead();
    const items = selectedItems();
    const bookingDate = els.bookingDate.value;
    const missingItemsHint = window.BookingGroupUI?.missingItemsHint?.() || '';
    const restore = state.slotRestoration;
    const previouslySelected = state.selectedSlot?.startTime || (
      restore?.bookingDate === bookingDate && restore.itemsKey === JSON.stringify(items)
        ? restore.startTime : ''
    );
    state.selectedSlot = null;
    if (els.bookingBenefits) els.bookingBenefits.hidden = true;
    refreshReminderOptions();
    els.submitBookingButton.disabled = true;
    els.slotGrid.replaceChildren();
    window.BookingGroupUI?.refreshRequiredFields?.();
    if (missingItemsHint || !items.length) {
      els.slotHint.textContent = missingItemsHint || '請先選擇至少一個預約項目。';
      return;
    }
    if (pendingBookingLimitReached()) {
      els.slotHint.textContent = pendingBookingLimitMessage();
      return;
    }
    if (!state.data.today || !bookingDate) {
      els.slotHint.textContent = '請先選擇日期。';
      return;
    }
    const maximumDate = globalMaximumDate();
    if (maximumDate && bookingDate > maximumDate) {
      els.slotHint.textContent = `此日期超過可預約範圍，最遠可預約 ${window.BookingSystem.formatDate(maximumDate)}。`;
      return;
    }
    const controller = new AbortController();
    state.slotReadController = controller;
    state.loadingSlots = true;
    els.slotGrid.setAttribute('data-loading','true');
    els.slotHint.textContent = '正在取得可預約時段…';
    const current = () => sequence === state.slotRequestSequence;
    let availableCount = 0, candidateCount = 0, earlierEditOccupied = false;
    const seen = new Set();
    const append = (slots) => {
      if (!current()) return;
      const fragment = document.createDocumentFragment();
      let restoreButton = null;
      for (const slot of slots) {
        const key = slot.startAt || slot.startTime;
        if (seen.has(key)) continue;
        seen.add(key);
        ++candidateCount;
        if (slot.startTime === state.editing?.originalStartTime && slot.unavailableReason === 'occupied') {
          earlierEditOccupied = true;
        }
        if (slot.available !== true) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'slot-button';
        button.textContent = `${slot.startAt?.slice(0, 10) !== bookingDate ? '隔日 ' : ''}${slot.startTime}–${slot.endTime}${slot.endAt?.slice(0, 10) !== bookingDate ? '（隔日結束）' : ''}`;
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('click', () => {
          if (!current()) return;
          // A stream may restore the old time before the member makes a choice.
          if (state.nativePractice) state.nativePractice.chooseSlot = false;
          selectSlot(button, slot);
        });
        fragment.append(button);
        ++availableCount;
        if (!state.selectedSlot && slot.startTime === previouslySelected) restoreButton = [button, slot];
      }
      els.slotGrid.append(fragment);
      if (restoreButton) selectSlot(...restoreButton);
      if (availableCount > 0) {
        els.slotHint.textContent = `已載入 ${availableCount} 個可選時段，可先選擇；其他時段載入中…`;
        state.startupTiming?.('首批時段已顯示');
      }
    };
    state.startupTiming?.('首次查詢時段');
    try {
      const result = await window.BookingSystem.request(state.config, 'member', state.idToken, 'user.booking.slots', {
        items,
        bookingDate,
        bookingId: state.editing?.bookingId,
      }, {onSlotBatch: append, signal: controller.signal});
      if (!current()) return;
      syncServerClock(result.serverNow);
      if (result.settings) {
        const editEnabled = state.data.settings?.allowMemberBookingEdit !== false;
        state.data.settings = { ...state.data.settings, ...result.settings };
        if (editEnabled !== (state.data.settings.allowMemberBookingEdit !== false)) renderBookings({recordsOnly:true});
        window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: { settings: state.data.settings, today: state.data.today, technicians: state.data.technicians, practiceCapabilities: bookingPracticeCapabilities() } }));
      }
      // Settings received with the result can close an out-of-policy date.
      if (!current()) return;
      if (result.slots?.length) append(result.slots); // Compatibility with the existing JSON endpoint.
      const totalDuration = Number(result.totalDurationMinutes || totalDurationMinutes());
      const original = state.editing;
      els.slotHint.textContent = original && original.originalDate === bookingDate &&
        totalDuration > original.originalDurationMinutes && earlierEditOccupied
        ? '服務總時長會影響後面預約，請修改為不會影響後面預約的時間。'
        : availableCount
          ? `預約共 ${totalDuration} 分鐘（已含${state.data.settings?.storeServiceName || '店內服務'} ${storeServiceMinutes()} 分鐘），共有 ${availableCount} 個可開始時段。`
          : ((result.holidayBlocked!==true && window.BookingGroupUI?.unavailableFemaleHint?.()) ||
            (candidateCount ? '這一天目前沒有可容納完整服務時間的時段。' : '這一天沒有可預約時段。'));
    } catch (error) {
      if (!current()) return;
      els.slotHint.textContent = availableCount
        ? '部分時段暫時未能載入；仍可選取已顯示的時段。'
        : error?.message || '目前無法取得可預約時段。';
      if (els.retryBookingSlotsButton) els.retryBookingSlotsButton.hidden = false;
    } finally {
      if (current()) {
        state.slotReadController = null;
        state.loadingSlots = false;
        state.slotRestoration = null;
        els.slotGrid.removeAttribute('data-loading');
      }
    }
  }

  function selectSlot(button, slot) {
    state.slotRestoration = null;
    state.selectedSlot = { startTime: slot.startTime, endTime: slot.endTime, startAt: slot.startAt, endAt: slot.endAt };
    syncInlineBenefits();
    refreshReminderOptions();
    els.slotGrid.querySelectorAll('.slot-button').forEach((item) => {
      const selected = item === button;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    els.submitBookingButton.disabled = state.submitting || !state.selectedSlot || bookingRestricted();
    clearFormMessage();
    window.BookingGroupUI?.refreshRequiredFields?.();
    // Stream restoration may select a slot without a click event. Keep the
    // adjacent hint geometry coherent in that same render before user input.
    if(state.nativePractice)refreshPracticeGuide();
  }

  function validReminderHours(value) {
    return Number.isInteger(value) && value >= 1 && value <= 24;
  }

  function reminderPreference() {
    const raw = els.bookingReminderLeadHours.value;
    if (raw === 'none') return { reminderEnabled: false };
    return raw === 'legacy' && state.legacyReminderTime
      ? { reminderEnabled: true, reminderTime: state.legacyReminderTime }
      : { reminderEnabled: true, reminderLeadHours: Number(raw) };
  }

  function reminderStart() {
    if (!state.selectedSlot) return NaN;
    const date = String(state.selectedSlot.startAt || els.bookingDate?.value || '').slice(0, 10);
    const clock = String(state.selectedSlot.startTime || '').slice(0, 5);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) return NaN;
    return Date.parse(`${date}T${clock}:00+08:00`);
  }

  function legacyReminderDue(start) {
    if (!state.legacyReminderTime || !Number.isFinite(start)) return NaN;
    const date = String(state.selectedSlot?.startAt || els.bookingDate.value).slice(0, 10);
    const previous = new Date(`${date}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    return Date.parse(`${previous.toISOString().slice(0, 10)}T${state.legacyReminderTime}:00+08:00`);
  }

  function refreshReminderOptions(wanted) {
    const select = els.bookingReminderLeadHours;
    if (!select) return;
    clearTimeout(state.reminderBoundaryTimer);
    state.reminderBoundaryTimer = 0;
    const prior = select.value;
    if (wanted !== undefined) state.reminderWanted = wanted;
    else if (prior) state.reminderWanted = prior;
    let desired = state.reminderWanted;
    const start = reminderStart();
    const options = [['none', '不提醒']];
    const boundaries = [];
    const add = (value, label, due) => {
      if (due > currentServerTimeMs()) { options.push([value, label]); boundaries.push(due); }
    };
    if (Number.isFinite(start)) {
      if (state.legacyReminderTime) add('legacy', `保留原設定：前一天 ${state.legacyReminderTime}`, legacyReminderDue(start));
      for (let hours = 1; hours <= 24; hours += 1) add(String(hours), `預約前 ${hours} 小時`, start - hours * 3600000);
    }
    // With a selected time but no usable advance reminder, the only lawful
    // preference is off. Do not require the member to select a no-op menu.
    const unavailable = Number.isFinite(start) && options.length === 1;
    if (unavailable) desired = state.reminderWanted = 'none';
    const clock = select.closest?.('.booking-reminder-clock');
    // Keep the initial opt-out accessible. A time cleared after review
    // (e.g. a rejected price quote) must be reselected before another choice.
    const needsSlot = !Number.isFinite(start);
    const awaitingReselection = needsSlot && state.reminderReviewedPreference != null;
    if (clock) clock.hidden = awaitingReselection || unavailable;
    if (els.bookingReminderUnavailable) {
      const hint = els.bookingReminderUnavailable;
      hint.hidden = !needsSlot && !unavailable;
      const message = needsSlot ? '請先選擇預約時段，再設定 LINE 提醒。' : '本次預約無可用的提醒時間。';
      if (hint.textContent !== message) hint.textContent = message;
    }
    if (!options.some(([value]) => value === desired)) {
      // When another usable reminder exists, require an explicit replacement or opt-out.
      options.unshift(['', Number.isFinite(start) ? '提醒時間已過，請重新選擇' : '選擇預約時段後確認提醒']);
    }
    const value = options.some(([v]) => v === desired) ? desired : '';
    if (JSON.stringify([...select.options].map(x=>[x.value,x.textContent])) !== JSON.stringify(options)) {
      select.replaceChildren(...options.map(([v,label])=>{
        const option=document.createElement('option');option.value=v;option.textContent=label;
        if(!v)option.disabled=true;
        return option;
      }));
    }
    if (select.value !== value) select.value=value;
    // timer-policy: deadline; reason=remove the next elapsed reminder option without polling; cleanup=refresh or pagehide; test=booking-benefit-review.spec.cjs
    if (boundaries.length) state.reminderBoundaryTimer=setTimeout(()=>refreshReminderOptions(),
      Math.min(2147483647, Math.max(1, Math.min(...boundaries)-currentServerTimeMs()+10)));
  }

  function resetReminderPreference() {
    state.reminderReviewedPreference = null;
    state.legacyReminderTime = null;
    refreshReminderOptions('none');
  }

  function restoreReminderPreference(booking) {
    resetReminderPreference();
    if (booking.reminderEnabled !== true) return;
    const hours = Number(booking.reminderLeadHours);
    if (validReminderHours(hours)) refreshReminderOptions(String(hours));
    else {
      const time = String(booking.reminderTime || '18:00').slice(0, 5);
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
        state.legacyReminderTime = time;
        refreshReminderOptions('legacy');
      }
    }
  }

  function reminderError() {
    if (els.bookingReminderLeadHours.value === '') return '這個提醒時間已過，請選擇更接近預約的提醒時間，或關閉提醒。';
    const { reminderEnabled, reminderLeadHours, reminderTime } = reminderPreference();
    if (!reminderEnabled) return '';
    if (!reminderTime && !validReminderHours(reminderLeadHours)) return '請選擇預約前 1–24 小時提醒。';
    const actualStartDate = String(state.selectedSlot?.startAt || els.bookingDate.value).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(actualStartDate)) return '請重新選擇預約時段。';
    const startClock = String(state.selectedSlot?.startTime || '').slice(0, 5);
    const start = Date.parse(`${actualStartDate}T${startClock}:00+08:00`);
    if (!Number.isFinite(start)) return '請重新選擇預約時段。';
    let due = start - reminderLeadHours * 3600000;
    if (reminderTime) {
      const previous = new Date(`${actualStartDate}T00:00:00Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      due = Date.parse(`${previous.toISOString().slice(0, 10)}T${reminderTime}:00+08:00`);
    }
    return due <= currentServerTimeMs()
      ? '這個提醒時間已過，請選擇更接近預約的提醒時間，或關閉提醒。'
      : '';
  }

  function reminderReviewChanged() {
    return state.reminderReviewedPreference != null &&
      state.reminderReviewedPreference !== JSON.stringify(reminderPreference());
  }

  function openConfirmation(event) {
    event.preventDefault();
    if (state.submitting) return;
    if(state.nativePractice&&(!practiceValid()||state.nativePractice.completed))return;
    if (pendingBookingLimitReached()) return showFormMessage(pendingBookingLimitMessage(), 'error');
    if (bookingRestricted()) return showFormMessage('目前暫停新的線上預約，請查看到期時間或聯絡店家。','error');
    const items = selectedServiceRows();
    if (!items.length || !els.bookingDate.value || !state.selectedSlot) {
      return showFormMessage('請完整選擇預約項目、日期與時間。', 'error');
    }
    refreshReminderOptions();
    const reminderValidation = reminderError();
    if (reminderValidation) return showFormMessage(reminderValidation, 'error');
    const { reminderEnabled, reminderLeadHours, reminderTime } = reminderPreference();
    state.reminderReviewedPreference = JSON.stringify(reminderPreference());
    els.bookingReminderConfirmSummary.textContent = !reminderEnabled ? 'LINE 提醒：不提醒'
      : reminderTime ? `LINE 提醒：前一天 ${reminderTime}（台北時間）`
      : `LINE 提醒：預約前 ${reminderLeadHours} 小時`;
    if(state.nativePractice)state.nativePractice.editReview=null;
    if(state.nativePractice && state.editing){
      try{
        state.nativePractice.editReview={
          editing:state.editing, date:els.bookingDate.value, slot:state.selectedSlot, sequence:state.slotRequestSequence,
          participants:JSON.stringify(window.BookingGroupUI.validatePracticeDraft(selectedItems())),
        };
      }catch(error){return showFormMessage(error?.message||'請完整選擇必要資料。','error');}
    }
    renderConfirmation(items);
    clearConfirmMessage();
    els.bookingConfirmModal.classList.remove('hidden');
    updateConfirmationAction();
    (els.confirmBookingButton.disabled ? els.cancelBookingConfirmButton : els.confirmBookingButton).focus();
    if(state.nativePractice)refreshPracticeGuide();
  }

  function skipsBenefitReview() {
    const noBenefitFeature = ['points', 'event', 'calendar'].every(
      kind => window.BusinessContext?.allowsBenefit?.(kind) === false
    );
    return noBenefitFeature || window.BookingGroupUI?.skipsBenefitReview?.() === true;
  }

  function currentBenefits() {
    return skipsBenefitReview() ? [] : (window.BookingBenefits?.selectionPayload?.() || []);
  }

  function updateInlineBenefitVisibility() {
    if (!els.bookingBenefits) return false;
    const enabled = Boolean(state.selectedSlot && els.bookingDate.value && !skipsBenefitReview());
    const tickets = ['points','event'].some(kind => window.BusinessContext?.allowsBenefit?.(kind) !== false);
    // Calendar entries are information only. Wait for real content before exposing a calendar-only section.
    els.bookingBenefits.hidden = !enabled || (!tickets &&
      !window.BookingBenefits?.getItems?.().some(item => item.kind === 'calendar'));
    const heading = els.bookingBenefits.querySelector?.('.booking-benefits-title');
    if (heading) {
      heading.hidden = !tickets;
      els.bookingBenefits.setAttribute('aria-label', tickets ? '優惠選項' : '活動資訊');
    }
    return enabled;
  }

  function syncInlineBenefits() {
    if (!els.bookingBenefits) return;
    els.bookingBenefits.inert = !els.bookingConfirmModal.classList.contains('hidden');
    if (updateInlineBenefitVisibility()) {
      const slot = [state.editing?.bookingId, els.bookingDate.value, state.selectedSlot.startTime].join('|');
      // A background slot repaint must not request the same inventory again.
      if (slot !== state.benefitSlot) {
        state.benefitSlot = slot;
        window.BookingBenefits?.setBookingDate?.(els.bookingDate.value);
        window.BookingBenefits?.syncNow?.(false);
      }
    }
    updateBenefitControls();
  }

  function updateConfirmationAction() {
    // Returning to the draft revokes an earlier click, even if the new review looks identical.
    state.confirmationRevision = (state.confirmationRevision || 0) + 1;
    state.confirmationDirect = skipsBenefitReview();
    state.confirmationBenefits = JSON.stringify(currentBenefits());
    window.BookingBenefits?.renderSummary?.(els.bookingConfirmSummary);
    els.bookingBenefits.inert = true;
    updateBenefitControls();
  }

  function benefitsReviewChanged() {
    return state.confirmationDirect !== skipsBenefitReview() ||
      state.confirmationBenefits !== JSON.stringify(currentBenefits());
  }

  function updateBenefitControls() {
    if (!els.bookingBenefits) return;
    const selectedCount = currentBenefits().length;
    const dayReady = !selectedCount || window.BookingBenefits?.isBookingDateReady?.() !== false;
    const locked = state.submitting || Boolean(state.nativePractice?.completed || state.nativePractice?.checkingEdit);
    const total = els.selectionSummary?.querySelector('[data-booking-total]')?.dataset.bookingTotal;
    els.bookingBenefitSelectionStatus.textContent = selectedCount
      ? `已選 ${selectedCount} 張優惠票券` + (total ? ` · 預約金額 ${total}` : '') : '';
    els.clearBookingBenefitsButton.hidden = !selectedCount;
    els.clearBookingBenefitsButton.disabled = locked;
    const reviewing = !els.bookingConfirmModal.classList.contains('hidden');
    const changed = reviewing && benefitsReviewChanged();
    els.confirmBookingButton.disabled = locked || changed || !dayReady;
    if (locked || !reviewing) return;
    if (changed) els.bookingConfirmSummary.querySelector('.booking-selected-offers')?.remove();
    // An independent slot, reminder or write error takes priority over background inventory reads.
    if (els.bookingConfirmMessage.textContent && !state.benefitNotice) return;
    if (changed) {
      showConfirmMessage('優惠資格已變更，請返回重新確認預約內容。', 'error', true);
    } else if (!dayReady) {
      showConfirmMessage('尚未確認此預約日期的票卷張數，請返回重新載入或取消勾選。', 'error', true);
    } else if (state.benefitNotice) {
      clearConfirmMessage();
    }
  }

  function renderConfirmation(items) {
    state.confirmationPrices = state.config?.pricePublishing === true ? window.BookingPricePublishing.payload(state.config,{items:selectedItems()},state.data.services).expectedPrices : null;
    if (window.BookingGroupUI?.renderConfirmation?.()) return;

    const box = document.createElement('div');
    box.className = 'group-confirm-summary booking-detailed-confirmation';
    const heading = document.createElement('strong');
    heading.textContent = '本次預約 1 位';
    box.appendChild(heading);

    const time = document.createElement('p');
    time.className = 'booking-confirm-time';
    time.textContent = `${window.BookingSystem.formatDate(els.bookingDate.value)} 營業班次：${state.selectedSlot.startAt?.slice(0, 10) || els.bookingDate.value} ${state.selectedSlot.startTime}–${state.selectedSlot.endAt?.slice(0, 10) || els.bookingDate.value} ${state.selectedSlot.endTime}`;
    box.appendChild(time);

    const card = document.createElement('div');
    card.className = 'group-confirm-participant';
    const title = document.createElement('strong');
    title.textContent = '第一位預約';
    const serviceLine = document.createElement('p');
    serviceLine.textContent = `預約項目：${items.map((item) => `${item.service.title}（${item.service.durationMinutes}分鐘）`).join('、')}`;
    const duration = document.createElement('p');
    duration.textContent = `個別總時間：${totalDurationMinutes()} 分鐘（含${state.data.settings?.storeServiceName || '店內服務'} ${storeServiceMinutes()} 分鐘）`;
    const amount = document.createElement('p');
    amount.textContent = `個別金額：${formatMoney(totalAmount())}`;
    card.append(title, serviceLine, duration, amount);
    box.appendChild(card);

    const noteBox = document.createElement('div');
    noteBox.className = 'group-confirm-participant booking-confirm-note';
    const noteTitle = document.createElement('strong');
    noteTitle.textContent = '預約備註';
    const note = document.createElement('p');
    note.textContent = els.memberNote.value.trim() || '未填寫';
    noteBox.append(noteTitle, note);
    box.appendChild(noteBox);

    els.bookingConfirmSummary.replaceChildren(box);
  }

  function closeConfirmation() {
    if (state.submitting || els.bookingConfirmModal.classList.contains('hidden')) return;
    els.bookingConfirmModal.classList.add('hidden');
    els.bookingBenefits.inert = false;
    clearConfirmMessage();
    els.submitBookingButton.focus();
    if(state.nativePractice)refreshPracticeGuide();
  }

  // Read the entry flag before LIFF cleans the URL. It never supplies an ID or permission.
  const prepareOaCapture = (() => {
    const origin = window.location?.origin;
    if (origin !== 'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app') return false;
    const params = new URLSearchParams(window.location.search);
    const optIn = query => query.getAll('oaCapturePreparation').length === 1 && query.get('oaCapturePreparation') === '1';
    if (params.has('oaCapturePreparation')) return optIn(params);
    if (params.getAll('liff.state').length !== 1) return false;
    try {
      const nested = new URL(params.get('liff.state'), origin);
      return nested.origin === origin && optIn(nested.searchParams);
    } catch (_) { return false; }
  })();

  function confirmPreparedBooking(pending) {
    const member = state.profile?.lineUserId;
    const system = window.BookingSystem;
    const unavailable = () => showConfirmMessage('TEST 無法核對登入狀態或編號，本次未送出。', 'error');
    // The first action only reveals this member's local idempotency key. No
    // network request or credential is needed to wait for the operator.
    try {
      if (!member || !state.idToken || system.getSession()?.idToken !== state.idToken) return unavailable();
      pending.preparation ??= {member, checkScope: system.requestGuard(state.config)};
      const preparation = pending.preparation;
      preparation.checkScope();
      if (preparation.member !== member) return unavailable();
      if (preparation.requestId !== pending.requestId) {
        const copied = window.prompt('僅供 TEST 測試會員使用。請複製本次編號，保留原值按確定，私下交給核准者。這一步不會送出預約。', pending.requestId);
        if (copied !== pending.requestId) return showConfirmMessage('TEST 尚未完成準備，本次未送出。請保留原編號再確認。', '');
        preparation.requestId = pending.requestId;
        return showConfirmMessage('TEST 已準備，尚未送出。請等候同一編號核准後，再按送出確認。', '');
      }
      // This acknowledgement does not grant capture. The server independently
      // checks the one-time approval and expiry against the created booking.
      const answer = window.prompt(`TEST 本次編號\n${pending.requestId}\n請核對編號。未核准或已過期請取消。確認核准仍有效，請輸入「已核准送出」才會送出預約。`, '');
      preparation.checkScope();
      if (state.pendingBookingWrite !== pending || preparation.requestId !== pending.requestId ||
          state.profile?.lineUserId !== member) return unavailable();
      if (answer !== '已核准送出') return showConfirmMessage('TEST 本次未送出。請確認核准仍有效。', '');
      return true;
    } catch (_) { return unavailable(); }
  }

  function bookingWriteFingerprint(items, bookingDate, startTime, benefits) {
    return JSON.stringify({
      bookingId: state.editing?.bookingId || '',
      expectedUpdatedAt: state.editing?.updatedAt || '',
      items: items.map((item) => ({ serviceId: item.serviceId, quantity: item.quantity })),
      bookingDate,
      startTime,
      memberNote: window.BookingGroupUI?.primaryMemberNote?.() ?? String(els.memberNote.value || ''),
      participantNotes: window.BookingGroupUI?.notesSnapshot?.() || [],
      participantFriends: window.BookingGroupUI?.friendsSnapshot?.() || [],
      participantGenders: window.BookingGroupUI?.gendersSnapshot?.() || [],
      ...reminderPreference(),
      benefits,
    });
  }

  async function recoverUncertainBookingWrite(requestId) {
    try {
      const fresh = await window.BookingSystem.request(state.config, 'member', state.idToken, 'user.booking.bootstrap');
      resetDayHistory();
      state.data = fresh;
      syncServerClock(state.data.serverNow);
      renderBookings();
      return (fresh.bookings || []).find((item) => item.requestId === requestId) || null;
    } catch (_) {
      return null;
    }
  }

  async function confirmBooking() {
    const practiceAtEntry=state.nativePractice;
    if(practiceAtEntry&&(!practiceValid()||practiceAtEntry.completed))return;
    const editReview=practiceAtEntry?.editReview;
    const modal = els.bookingConfirmModal;
    const revision = state.confirmationRevision;
    if (state.submitting || modal.classList.contains('hidden')) return;
    if (!state.selectedSlot && state.loadingSlots && state.slotRefreshPromise) await state.slotRefreshPromise;
    if (revision !== state.confirmationRevision || state.submitting || modal.classList.contains('hidden')) return;
    if(practiceAtEntry!==state.nativePractice||(practiceAtEntry&&!practiceValid()))return;
    if(editReview!==practiceAtEntry?.editReview || (editReview && editReview.editing!==state.editing))return;
    if(editReview && !currentPracticeEditSlot(editReview))
      return showConfirmMessage('原預約時段已變更，請返回重新選擇時間。','error');
    if (!state.selectedSlot && state.loadingSlots)
      return showConfirmMessage('正在重新確認可預約時段，請稍後再繼續。', 'error');
    if (!state.selectedSlot)
      return showConfirmMessage('原預約時段已無法使用，請返回重新選擇時間。', 'error');
    if (benefitsReviewChanged())
      return showConfirmMessage('優惠資格已變更，請返回重新確認預約內容。', 'error');
    const benefits = currentBenefits();
    if (benefits.length && window.BookingBenefits?.isBookingDateReady?.() === false)
      return showConfirmMessage('尚未確認此預約日期的票卷張數，請返回重新載入或取消勾選。', 'error', true);
    if (state.editing && !canEditOnline({
      status: state.editing.originalStatus,
      bookingDate: state.editing.originalDate,
      startTime: state.editing.originalStartTime,
      startAt: state.editing.originalStartAt,
    })) {
      showConfirmMessage(onsiteEditMessage(), 'error');
      return;
    }
    if (pendingBookingLimitReached()) return showConfirmMessage(pendingBookingLimitMessage(), 'error');
    if (bookingRestricted()) return showConfirmMessage('目前暫停新的線上預約，請聯絡店家。','error');
    const items = selectedItems();
    const bookingDate = els.bookingDate.value;
    const startTime = state.selectedSlot?.startTime || '';
    if (state.reminderReviewedPreference != null) refreshReminderOptions();
    if (reminderReviewChanged()) return showConfirmMessage('提醒時間已更新，請返回重新確認預約內容。', 'error');
    const reminderValidation = reminderError();
    if (reminderValidation) return showConfirmMessage(reminderValidation, 'error');
    if (!items.length || !bookingDate || !startTime) {
      showConfirmMessage('預約內容已變更，請返回重新選擇。', 'error');
      return;
    }

    return submitReviewedBooking({ practiceAtEntry, editReview, modal, benefits, items, bookingDate, startTime });
  }

  async function submitReviewedBooking({ practiceAtEntry, editReview, modal, benefits, items, bookingDate, startTime }) {
    if(practiceAtEntry){
      if(state.editing){
        if(practiceAtEntry.checkingEdit || practiceAtEntry.completed)return;
        const editing=state.editing;
        practiceAtEntry.checkingEdit=true;
        updateBenefitControls();
        try{
          const latest=await window.BookingSystem.request(state.config,'member',state.idToken,'user.booking.bootstrap',{view:'day-history',bookingDate:editing.originalDate});
          if(practiceAtEntry!==state.nativePractice||!practiceValid()||state.editing!==editing||practiceAtEntry.editReview!==editReview||modal.classList.contains('hidden'))return;
          if(!currentPracticeEditSlot(editReview,latest?.serverNow))
            return showConfirmMessage('原預約時段已變更，請返回重新選擇時間。','error');
          if(reminderReviewChanged()||reminderError()||pendingBookingLimitReached()||bookingRestricted())
            return showConfirmMessage('預約內容已變更，請返回重新確認。','error');
          const row=(latest?.bookings||[]).find(booking=>booking.bookingId===editing.bookingId&&String(booking.updatedAt||'')===String(editing.updatedAt||'')&&booking.status===editing.originalStatus&&booking.bookingDate===editing.originalDate&&booking.startTime===editing.originalStartTime);
          if(!row||!canEditOnline(row))return showConfirmMessage('原預約資料已變更，請返回重新確認。','error');
          // A quota or eligibility refresh can remove the selected tickets during the history read.
          if(benefitsReviewChanged() || (benefits.length && !window.BookingBenefits?.isBookingDateReady?.()))
            return showConfirmMessage('優惠已變更，請返回重新選擇或取消勾選。','error');
        }catch(_){
          if(practiceAtEntry===state.nativePractice&&practiceValid()&&state.editing===editing&&practiceAtEntry.editReview===editReview&&!modal.classList.contains('hidden'))
            showConfirmMessage('目前無法確認原預約，請返回重新查看。','error');
          return;
        }finally{
          practiceAtEntry.checkingEdit=false;
          if(practiceAtEntry===state.nativePractice && practiceValid())updateBenefitControls();
        }
      }
      finishNativePractice(items);return;
    }
    const modifying = Boolean(state.editing);
    const fingerprint = bookingWriteFingerprint(items, bookingDate, startTime, benefits);
    if (!state.pendingBookingWrite || state.pendingBookingWrite.fingerprint !== fingerprint) {
      state.pendingBookingWrite = { fingerprint, requestId: `BOOK-${crypto.randomUUID()}` };
    }
    const requestId = state.pendingBookingWrite.requestId;
    if (!modifying && prepareOaCapture && confirmPreparedBooking(state.pendingBookingWrite) !== true) return;
    state.submitting = true;
    const finishFeedback = window.AsyncActionFeedback?.begin(modifying ? '正在送出修改預約申請…' : '正在送出預約並更新資料…');
    els.confirmBookingButton.disabled = true;
    els.confirmBookingButton.textContent = '送出中…';
    updateBenefitControls();
    els.submitBookingButton.disabled = true;
    clearConfirmMessage();
    try {
      const result = await window.BookingSystem.request(state.config, 'member', state.idToken, state.editing ? 'user.booking.update' : 'user.booking.create', {
        bookingId: state.editing?.bookingId,
        expectedUpdatedAt: state.editing?.updatedAt,
        requestId,
        items,
        ...(state.config.pricePublishing === true ? {pricePublishing:true,expectedPrices:state.confirmationPrices || []} : {}),
        bookingDate,
        startTime,
        memberNote: window.BookingGroupUI?.primaryMemberNote?.() ?? els.memberNote.value,
        ...reminderPreference(),
        benefits,
      });
      state.pendingBookingWrite = null;
      if (state.data?.historyMode === 'by-date') state.historyRequest = null;
      state.data.bookings = [result.booking, ...(state.data.bookings || []).filter((item) => item.bookingId !== result.booking.bookingId)];
      els.bookingConfirmModal.classList.add('hidden');
      state.editing = null;
      updateEditingLabel();
      els.memberNote.value = '';
      resetReminderPreference();
      window.BookingBenefits?.setBookingContext?.('');
      window.BookingBenefits?.clearSelection?.();
      state.selections = [];
      state.selectedSlot = null;
      refreshReminderOptions();
      renderServices();
      applySelectionConstraints(false);
      renderBookings();
      showFormMessage(modifying ? '修改預約已送出，整段服務時間暫時保留，等待櫃檯或管理端確認。' : '預約已送出，整段服務時間已保留，等待管理端確認。', 'success');
      // The existing LINE outbox pushes the pending notice from the official account.
      window.dispatchEvent(new CustomEvent('booking:created', { detail: { booking: result.booking } }));
    } catch (error) {
      if (error?.code === 'API_RESPONSE_UNCERTAIN' || error?.code === 'API_TIMEOUT') {
        const recovered = await recoverUncertainBookingWrite(requestId);
        if (recovered) {
          state.pendingBookingWrite = null;
          els.bookingConfirmModal.classList.add('hidden');
          state.editing = null;
          resetReminderPreference();
          updateEditingLabel();
          window.BookingBenefits?.setBookingContext?.('');
          window.BookingBenefits?.clearSelection?.();
          state.selections = [];
          state.selectedSlot = null;
          refreshReminderOptions();
          renderServices();
          applySelectionConstraints(false);
          showFormMessage(modifying ? '修改預約已成功送出，整段時間暫時保留，等待櫃檯或管理端確認。' : '預約已成功送出，整段時間已保留，等待管理端確認。', 'success');
          // Recovery must not send a second client-originated LINE message.
          window.dispatchEvent(new CustomEvent('booking:created', { detail: { booking: recovered } }));
          return;
        }
        showConfirmMessage('目前無法確認送出結果。請先重新整理確認；若保持相同內容再次按確認，系統會沿用同一操作識別，不會重複建立預約。', 'error');
        return;
      }

      state.pendingBookingWrite = null;
      if (benefits.length && REJECTED_BENEFIT_CODES.has(error?.code)) {
        // The server rejects the selection as a whole without identifying the invalid ticket.
        // Keep the reviewed payload unchanged so the cleared draft requires a new confirmation.
        window.BookingBenefits?.clearSelection?.();
        window.BookingBenefits?.syncNow?.(true);
        showConfirmMessage(`${error.message || '優惠已失效。'} 已取消本次勾選，請返回重新確認優惠。`, 'error');
        return;
      }
      if (!modifying && error?.code === 'BOOKING_PENDING_LIMIT_REACHED') {
        // The transaction can see a concurrent submission before the calendar
        // refresh. Hide date entry now; reconcile the authoritative state next.
        window.dispatchEvent(new Event('booking:pending-limit-reached'));
        return;
      }
      if (error?.code === 'MEMBER_BOOKING_EDIT_DISABLED' && modifying) {
        state.data.settings.allowMemberBookingEdit = false;
        renderBookings({recordsOnly:true});
        return;
      }
      if (error?.code === 'BOOKING_ONSITE_EDIT_REQUIRED') {
        showConfirmMessage(error.message || onsiteEditMessage(), 'error');
        return;
      }
      if (error?.code === 'BOOKING_PRICE_CHANGED') {
        // A changed price invalidates the reviewed quote. Unlike a routine
        // realtime refresh, this requires a fresh slot and explicit review.
        state.selectedSlot = null;
        refreshReminderOptions();
        state.slotRestoration = null;
        await refresh(false);
        if (state.selectedSlot) {
          renderConfirmation(selectedServiceRows());
          updateConfirmationAction();
          els.bookingConfirmModal.classList.remove('hidden');
          els.confirmBookingButton.focus();
        } else els.bookingConfirmModal.classList.add('hidden');
        showFormMessage('價格已更新，請重新確認項目、時間與總價。', 'error');
        showConfirmMessage('價格已更新，請返回確認最新項目與總價後再送出。', 'error');
        return;
      }
      showConfirmMessage(error?.message || '預約送出失敗，請返回重新選擇時間。', 'error');
      if (error?.code === 'BOOKING_SLOT_TAKEN') {
        await loadSlots();
        showConfirmMessage(modifying ? '服務總時長會影響後面預約，請修改為不會影響後面預約的時間。' : '這段時間剛被其他會員預約，請返回選擇其他時間。', 'error');
      }
    } finally {
      finishFeedback?.();
      state.submitting = false;
      stopDisabledEdit();
      els.confirmBookingButton.disabled = false;
      els.confirmBookingButton.textContent = '確認預約送出';
      updateBenefitControls();
      els.submitBookingButton.disabled = !state.selectedSlot || bookingRestricted();
    }
  }

  function bookingVisibleItems(booking) {
    return Array.isArray(booking?.items) ? booking.items.filter((service) => service.serviceId !== STORE_SERVICE_ID) : [];
  }

  function bookingStoreItem(booking) {
    return Array.isArray(booking?.items) ? booking.items.find((service) => service.serviceId === STORE_SERVICE_ID) : null;
  }

  function bookingDisplayTitle(booking) {
    const titles = bookingVisibleItems(booking).map((service) => service.serviceTitle).filter(Boolean);
    return titles.length ? titles.join(' + ') : booking.serviceTitle || '預約項目';
  }

  function bookingBenefitPresentation(benefit) {
    const kind = String(benefit?.kind || '');
    const kindLabel = kind === 'points' ? '集點卡票券' : kind === 'event' ? '票卷' : '預約票券';
    let sourceTitle = String(benefit?.cardTitle || '').trim();
    let ticketTitle = String(benefit?.title || '可用權益').trim() || '可用權益';

    if (kind === 'points') {
      const separator = ticketTitle.indexOf('｜');
      if (!sourceTitle && separator > 0) {
        sourceTitle = ticketTitle.slice(0, separator).trim();
        ticketTitle = ticketTitle.slice(separator + 1).trim() || '集點卡票券';
      } else if (sourceTitle && ticketTitle.startsWith(`${sourceTitle}｜`)) {
        ticketTitle = ticketTitle.slice(sourceTitle.length + 1).trim() || '集點卡票券';
      }
    }

    const status = String(benefit?.status || 'pending');
    let statusLabel = ({ pending: '待核銷', redeemed: '已核銷', applied: '已核銷', cancelled: '已取消' })[status] || status;
    if (status === 'cancelled' && benefit?.cancellationReason === 'booking_services_changed') statusLabel = '項目變更，已解除綁定';
    return { kind, kindLabel, sourceTitle, ticketTitle, status, statusLabel };
  }

  function renderBookingBenefitCards(benefits, options = {}) {
    const rows = (Array.isArray(benefits) ? benefits : [])
      .filter((benefit) => (benefit?.kind === 'points' || benefit?.kind === 'event') && window.BusinessContext?.allowsBenefit?.(benefit.kind)!==false);
    if (!rows.length) return null;

    const section = document.createElement('section');
    section.className = 'booking-ticket-summary';
    section.setAttribute('aria-label', options.heading || '本次使用票券');

    const heading = document.createElement('div');
    heading.className = 'booking-ticket-summary-heading';
    const headingTitle = document.createElement('strong');
    headingTitle.textContent = options.heading || '本次使用票券';
    const count = document.createElement('span');
    count.className = 'booking-ticket-count';
    count.textContent = `${rows.length} 張`;
    heading.append(headingTitle, count);

    const grid = document.createElement('div');
    grid.className = 'booking-ticket-grid';

    rows.forEach((benefit) => {
      const view = bookingBenefitPresentation(benefit);
      const card = document.createElement('article');
      card.className = `booking-ticket-card kind-${view.kind || 'other'}`;

      const top = document.createElement('div');
      top.className = 'booking-ticket-card-top';
      const kind = document.createElement('span');
      kind.className = 'booking-ticket-kind';
      kind.textContent = view.kindLabel;
      top.appendChild(kind);

      if (options.showStatus !== false) {
        const status = document.createElement('span');
        status.className = `booking-ticket-status status-${view.status || 'pending'}`;
        status.textContent = view.statusLabel;
        top.appendChild(status);
      }

      const body = document.createElement('div');
      body.className = 'booking-ticket-body';

      if (view.kind === 'points' && view.sourceTitle) {
        const sourceField = document.createElement('div');
        sourceField.className = 'booking-ticket-field booking-ticket-source';
        const sourceLabel = document.createElement('small');
        sourceLabel.textContent = '來源集點卡';
        const sourceValue = document.createElement('strong');
        sourceValue.textContent = view.sourceTitle;
        sourceField.append(sourceLabel, sourceValue);
        body.appendChild(sourceField);
      }

      const titleField = document.createElement('div');
      titleField.className = 'booking-ticket-field';
      const titleLabel = document.createElement('small');
      titleLabel.textContent = '票券名稱';
      const titleValue = document.createElement('strong');
      titleValue.textContent = view.ticketTitle;
      titleField.append(titleLabel, titleValue);
      body.appendChild(titleField);

      card.append(top, body);
      grid.appendChild(card);
    });

    section.append(heading, grid);
    return section;
  }

  function updateBookingActionsHint(settings = state.data.settings) {
    const hint = document.getElementById('bookingActionsHint');
    // The history response can arrive before the shop's initial settings.
    if (hint) hint.hidden = state.hideMemberEdit || !state.data.today ||
      settings?.allowMemberBookingEdit !== true || settings?.bookingReceiptReviewEnabled !== true;
  }

  function renderBookings({ recordsOnly = false } = {}) {
    updateBookingActionsHint();
    const ordinaryBookings = (state.startupHistory?.bookings || state.data.bookings) || [];
    const allBookings=state.historyOnlyNoShow?state.historyNoShowBookings:ordinaryBookings;
    const awaitingHistory = state.historyOpen && (
      ((!state.data?.today && els.bookingView?.hasAttribute?.('data-booking-date-preview')) || usesDayHistory() || state.historyOnlyNoShow) &&
      state.historyLoadedDate !== state.historyDate
    );
    const failed = Boolean(state.historyOpen && state.historyFailure);
    const busy = !failed && (awaitingHistory || Boolean(state.historyRequest));
    const dayRecords = awaitingHistory ? [] : state.historyDate
      ? allBookings.filter(booking => booking.bookingDate === state.historyDate) : allBookings;
    const bookings = dayRecords.filter(isActiveBooking).filter(booking=>state.historyOnlyNoShow || booking.status!=='no_show' || booking.bookingDate>=taipeiCivilDate()).filter(booking=>!state.nativePractice?.cancelled.has(String(booking.bookingId)));
    const requestedBooking = new URLSearchParams(window.location.search).get('bookingId');
    els.bookingList.replaceChildren();
    els.bookingList.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.bookingEmpty.classList.toggle('hidden', bookings.length > 0 || failed || busy);
    if (els.bookingHistoryState) els.bookingHistoryState.hidden = !busy && !failed;
    if (els.bookingHistoryStatus) els.bookingHistoryStatus.textContent = failed ? state.historyFailure : busy ? '正在載入當日預約紀錄…' : '';
    if (els.retryBookingHistoryButton) els.retryBookingHistoryButton.hidden = !failed;

    const renderingPractice=state.nativePractice;
    for (const booking of bookings) {
      const item = document.createElement('article');
      const statusKey = bookingDisplayStatus(booking);
      item.className = `booking-item member-booking-format-card status-${statusKey}`;
      item.dataset.bookingId = String(booking.bookingId || '');
      item.dataset.bookingDate = String(booking.bookingDate || '');
      const hasParticipantDetails = Array.isArray(booking.participants) && booking.participants.length > 0;
      item.dataset.participantDetails = hasParticipantDetails ? '1' : '0';

      const top = document.createElement('div');
      top.className = 'booking-item-top';
      const titleBox = document.createElement('div');
      titleBox.append(
        summaryRow('日期', window.BookingSystem.formatDate(booking.bookingDate)),
        summaryRow('時間', String(booking.startTime || '').slice(0, 5)),
      );

      const status = document.createElement('span');
      // Keep booking.status authoritative for grouping, but put the visible
      // cancellation state on the always-visible summary, not hidden details.
      const summaryStatus = state.data.today && noShowGraceExpired(booking) ? 'uncancellable' : statusKey;
      status.className = `status-badge status-${summaryStatus}`;
      status.dataset.bookingTimeStatus = summaryStatus;
      if (summaryStatus === 'pending' || summaryStatus === 'no_show') item.dataset.bookingTone = summaryStatus;
      status.textContent = summaryStatus === 'uncancellable' ? '無法取消預約' : STATUS_LABELS[statusKey] || statusKey;
      top.append(titleBox, status);
      item.appendChild(top);
      if(booking.serviceRecipientMemberCode){const recipient=document.createElement('p');recipient.className='service-info';recipient.textContent='代好友預約 · 受服務者：'+booking.serviceRecipientName+' · '+booking.serviceRecipientMemberCode;item.append(recipient);}

      if (hasParticipantDetails) {
        window.BookingGroupUI?.renderBookingHistoryCard?.(item, booking);
      } else {
        const visibleItems = bookingVisibleItems(booking);
        if (visibleItems.length) {
          const servicesLabel = document.createElement('p');
          servicesLabel.className = 'member-booking-format-services-label';
          servicesLabel.textContent = '服務項目';
          const serviceList = document.createElement('ul');
          serviceList.className = 'booking-service-items';
          visibleItems.forEach((service) => {
            const repeat = Math.max(1, Number(service.quantity || 1));
            for (let index = 0; index < repeat; index += 1) {
              const li = document.createElement('li');
              li.textContent = `${service.serviceTitle}（${Number(service.unitDurationMinutes || 0)}分鐘） · ${formatMoney(service.unitPriceAmount)}`;
              serviceList.appendChild(li);
            }
          });
          item.append(servicesLabel, serviceList);
        }
      }

      const totals = document.createElement('div');
      totals.className = 'member-booking-format-totals';
      const scheduledMinutes = Math.max(0, Number(booking.totalDurationMinutes || 0));
      totals.append(
        summaryRow('總服務時間', `${scheduledMinutes} 分鐘`),
        summaryRow('總金額', formatMoney(booking.totalAmount)),
      );
      item.appendChild(totals);

      const benefitCards = renderBookingBenefitCards(booking.benefits, { heading: '本次使用票券', showStatus: true });
      if (benefitCards) item.appendChild(benefitCards);
      if (booking.memberNote && !hasParticipantDetails) {
        const note = document.createElement('p');
        note.className = 'booking-note';
        note.textContent = `備註：${booking.memberNote}`;
        item.appendChild(note);
      }
      if (booking.status === 'rejected') {
        // Only display the member-facing reason snapshot, not internal remarks.
        const description = String(booking.rejectionMemberDescription ||
          ({technician_leave:'預約中有休假技師',unrecorded_phone_booking:'該時段已被現場人員預約但未登記'}[booking.rejectionReason] || '')).trim();
        if (description) {
          const disclosure = document.createElement('p');
          disclosure.className = 'booking-note booking-rejection-description';
          disclosure.textContent = '拒絕原因說明：' + description;
          item.appendChild(disclosure);
        }
      }
      if (booking.adminNote && !booking.noShowAt && !['rejected','no_show'].includes(booking.status)) {
        const adminNote = document.createElement('p');
        adminNote.className = 'booking-note admin-note';
        adminNote.textContent = `管理端說明：${booking.adminNote}`;
        item.appendChild(adminNote);
      }

      if (requestedBooking === String(booking.bookingId)) item.classList.add('booking-detail-target');

      if (state.data.today && canCancel(booking)) {
        const actions = document.createElement('div');
        actions.className = 'booking-actions';
        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'text-danger-button';
        cancelButton.textContent = '取消預約';
        if (state.data.cancellationMode !== 'direct' || state.cancellationWrites.has(booking.bookingId)) {
          cancelButton.disabled = true;
          cancelButton.title = '目前無法確認取消狀態，請重新整理確認後重試。';
        }
        if(renderingPractice)cancelButton.addEventListener('click',()=>simulateNativeCancellation(renderingPractice,booking));
        else cancelButton.addEventListener('click', () => cancelBooking(booking, cancelButton));
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'button button-light';
        const onlineEditAllowed = canEditOnline(booking);
        editButton.textContent = onlineEditAllowed ? '修改預約' : '現場修改';
        if(renderingPractice)editButton.addEventListener('click',()=>{const current=currentPracticeBooking(renderingPractice,booking);if(!current)return;if(canEditOnline(current))editBookingWithContext(current,renderingPractice);else window.BookingSystem.showNotice(onsiteEditMessage(),{title:'現場修改預約'});});
        else editButton.addEventListener('click', () => {
          if (onlineEditAllowed) editBooking(booking);
          else window.BookingSystem.showNotice(onsiteEditMessage(), { title: '現場修改預約' });
        });
        const startsAt = Date.parse(booking.startAt || `${booking.bookingDate}T${booking.startTime}:00+08:00`);
        const mayOfferEdit = state.data.settings?.allowMemberBookingEdit !== false && Number.isFinite(startsAt) && startsAt > currentServerTimeMs();
        if (mayOfferEdit && (!onlineEditAllowed || !state.hideMemberEdit)) actions.append(editButton);
        actions.append(cancelButton);
        item.appendChild(actions);
        if (mayOfferEdit && !onlineEditAllowed) {
          const reminder = document.createElement('p');
          reminder.className = 'booking-note booking-onsite-edit-reminder';
          reminder.setAttribute('role', 'status');
          reminder.textContent = onsiteEditMessage();
          item.appendChild(reminder);
        }
      }

      els.bookingList.appendChild(item);
    }

    if (!awaitingHistory && (!state.historyOpen || state.data?.historyMode !== 'by-date' || bookings.length > 0)) {
      window.BookingMemberUI?.organizeBookingHistory?.();
    }
    state.bookingRenderCount += 1;
    window.dispatchEvent(new CustomEvent('booking:bookings-rendered', { detail: {
      renderCount: state.bookingRenderCount,
      recordsOnly,
      // An exact authenticated linked row may be filtered out of normal cards.
      // Pass only its date so the separate history view can fetch it safely.
      linkedNoShowDate: recordsOnly ? '' : linkedPastNoShow(ordinaryBookings)?.bookingDate || '',
      // Only the authenticated member's already-loaded booking times; do not expose profile or tokens.
      bookings: ordinaryBookings.map(({ bookingDate, startTime, endTime, startAt, endAt, status, cancellationRequestedAt, cancellationReviewedAt, noShowAt }) => ({
        bookingDate, startTime, endTime, startAt, endAt, status, cancellationRequestedAt, cancellationReviewedAt, ...(status==='confirmed'&&noShowAt?{noShowRestored:true}:{}),
      })),
    } }));
  }

  function summaryRow(label, value) {
    const row = document.createElement('p');
    row.className = 'member-booking-format-row';
    const key = document.createElement('span');
    key.className = 'member-booking-format-label';
    key.textContent = `${label}：`;
    const content = document.createElement('strong');
    content.className = 'member-booking-format-value';
    content.textContent = String(value ?? '');
    row.append(key, content);
    return row;
  }

  function syncServerClock(value) {
    const epochMs = Date.parse(String(value || ''));
    if (!Number.isFinite(epochMs)) return;
    state.serverClockEpochMs = epochMs;
    state.serverClockOffsetMs = epochMs - Date.now();
    state.serverClockMonotonicMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;
    refreshReminderOptions();
  }

  function currentServerTimeMs() {
    if (state.serverClockEpochMs > 0 && typeof performance !== 'undefined' && typeof performance.now === 'function') {
      const elapsed = performance.now() - state.serverClockMonotonicMs;
      if (Number.isFinite(elapsed) && elapsed >= 0) return state.serverClockEpochMs + elapsed;
    }
    return Date.now() + Number(state.serverClockOffsetMs || 0);
  }

  function bookingDisplayStatus(booking) {
    const cancellationPending = Boolean(booking?.cancellationRequestedAt && !booking?.cancellationReviewedAt);
    return cancellationPending && booking.status !== 'cancelled' ? '' : String(booking?.status || '');
  }

  function isActiveBooking(booking) {
    const status = bookingDisplayStatus(booking);
    return status === 'pending' || status === 'confirmed' || status === 'no_show';
  }

  function onsiteEditMessage() {
    return String(state.data.settings?.onsiteEditMessage || window.BookingOnsiteEditPolicy.DEFAULT_MESSAGE).trim();
  }

  function canEditOnline(booking) {
    if (booking?.isDelegatedBooking || booking?.serviceRecipientMemberCode) return false;
    return window.BookingOnsiteEditPolicy.canModifyOnline(
      booking, state.data.settings, state.data.today, currentServerTimeMs()
    );
  }

  function noShowDeadline(booking) {
    const policy = state.data?.bookingRestriction?.policy;
    if (policy?.enabled !== true || !Number.isInteger(policy.graceMinutes) || policy.graceMinutes < 0
      || !['pending','confirmed'].includes(booking?.status)
      || (booking.cancellationRequestedAt && !booking.cancellationReviewedAt)) return null;
    const raw = String(booking.startAt || '');
    const civilDate = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : booking.bookingDate;
    const startsAt = Date.parse(raw.length > 10
      ? (/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : raw + '+08:00')
      : `${civilDate}T${booking.startTime}:00+08:00`);
    return Number.isFinite(startsAt) ? startsAt + policy.graceMinutes * 60000 : null;
  }

  function noShowGraceExpired(booking) {
    const deadline = noShowDeadline(booking);
    return deadline !== null && currentServerTimeMs() > deadline;
  }

  function canCancel(booking) {
    const cancellationPending = Boolean(booking?.cancellationRequestedAt && !booking?.cancellationReviewedAt);
    const startsAt = Date.parse(booking.startAt || `${booking.bookingDate}T${booking.startTime}:00+08:00`);
    if (!['pending', 'confirmed'].includes(booking.status) || cancellationPending || !Number.isFinite(startsAt)) return false;
    const policy = state.data.bookingRestriction?.policy;
    const now = currentServerTimeMs();
    if (policy?.enabled === true) {
      return Number.isInteger(policy.graceMinutes) && policy.graceMinutes >= 0
        && now <= startsAt + policy.graceMinutes * 60000;
    }
    return startsAt > now;
  }

  function updateEditingLabel() {
    const editing = Boolean(state.editing);
    document.getElementById('editingBookingNotice').classList.toggle('hidden', !editing);
    document.getElementById('appointmentModalTitle').textContent = editing ? '修改預約' : '預約';
    document.getElementById('bookingConfirmTitle').textContent = editing ? '確認修改預約' : '確認預約';
    els.submitBookingButton.textContent = editing ? '確認修改內容' : '確認預約內容';
  }

  function beginNewBookingFromDateSelection() {
    if(state.nativePractice?.completed){state.nativePractice.completed=false;els.confirmBookingButton.disabled=false;updateBenefitControls();endEditing();window.BookingGroupUI?.restorePracticeDraft?.(state.nativePractice.group,true);}
    if (state.editing) endEditing();
    else updateEditingLabel();
  }

  function stopDisabledEdit() {
    if (!state.editing || state.submitting || state.data.settings?.allowMemberBookingEdit !== false) return;
    closeConfirmation();
    window.dispatchEvent(new Event('booking:edit-online-blocked'));
    endEditing();
    showFormMessage('商家未開放線上修改預約，原預約仍保留。', 'error');
  }

  function endEditing() {
    if (state.submitting) return;
    state.editing = null;
    state.selections = [];
    state.benefitSlot = null;
    state.selectedSlot = null;
    if (els.bookingBenefits) els.bookingBenefits.hidden = true;
    refreshReminderOptions();
    invalidateSlotRead();
    els.memberNote.value = '';
    resetReminderPreference();
    window.BookingBenefits?.setBookingContext?.('');
    window.BookingBenefits?.clearSelection?.();
    updateEditingLabel();
    renderServices();
    applySelectionConstraints(false);
  }

  function editBooking(booking) { return editBookingWithContext(booking,null); }

  function editBookingWithContext(booking,practice) {
    if(practice){if(practice!==state.nativePractice||!practiceValid()||!currentPracticeBooking(practice,booking))return;}
    else if(state.nativePractice)return;
    if (state.submitting || !canCancel(booking)) return;
    if (!canEditOnline(booking)) {
      window.dispatchEvent(new Event('booking:edit-online-blocked'));
      window.BookingSystem.showNotice(onsiteEditMessage(), { title: '現場修改預約' });
      return;
    }
    if(practice){practice.completed=false;practice.chooseSlot=true;els.confirmBookingButton.disabled=false;window.BookingGroupUI?.preparePracticeEdit?.(booking.bookingId);}
    state.editing = { bookingId: booking.bookingId, updatedAt: booking.updatedAt,
      originalDate: booking.bookingDate, originalStartTime: String(booking.startTime || ''),
      originalStartAt: booking.startAt, originalStatus: booking.status,
      originalDurationMinutes: Number(booking.totalDurationMinutes || 0) };
    const activeIds = new Set(userServices().map((service) => service.serviceId));
    state.selections = bookingVisibleItems(booking).filter((item) => activeIds.has(item.serviceId))
      .flatMap((item) => Array.from({ length: Number(item.quantity || 1) }, () => ({ serviceId: item.serviceId, selectionId: crypto.randomUUID() })));
    els.memberNote.value = booking.memberNote || '';
    window.BookingBenefits?.setBookingDate?.(booking.bookingDate);
    window.BookingBenefits?.setBookingContext?.(booking.bookingId);
    window.BookingBenefits?.setSelection?.(booking.benefits || []);
    els.bookingDate.value = booking.bookingDate;
    renderServices();
    applySelectionConstraints(false);
    state.selectedSlot = booking.startTime
      ? { startTime: String(booking.startTime), endTime: String(booking.endTime || ''), startAt: booking.startAt, endAt: booking.endAt }
      : null;
    restoreReminderPreference(booking);
    updateEditingLabel();
    window.dispatchEvent(new CustomEvent('booking:edit', { detail: { date: els.bookingDate.value } }));
    showFormMessage(practice?'教學模式・練習修改這筆預約，不會變更真實時段。':'修改送出後將以新內容暫時保留時段，重新等待櫃檯或管理端確認；原預約時間可能釋出。請確認服務總時長不影響後續預約。', 'success');
    loadSlots();
  }

  async function cancelBooking(booking, button) {
    if(state.nativePractice)return;
    if (state.data.cancellationMode !== 'direct' || state.cancellationWrites.has(booking.bookingId)) return;
    if (!window.confirm(`確定取消 ${bookingDisplayTitle(booking)} ${booking.startAt?.slice(0, 10) || booking.bookingDate} ${booking.startTime}–${booking.endAt?.slice(0, 10) || booking.bookingDate} ${booking.endTime} 的預約嗎？`)) return;
    const managementStatus = els.bookingManagementStatus;
    if (managementStatus) { managementStatus.textContent = ''; managementStatus.hidden = true; }
    state.cancellationWrites.add(booking.bookingId);
    button.disabled = true;
    const originalLabel = button.textContent;
    button.textContent = '取消預約中…';
    const finishFeedback = window.AsyncActionFeedback?.begin('正在取消預約並更新時段…');
    try {
      const result = await window.BookingSystem.request(state.config, 'member', state.idToken, 'user.booking.cancel', {
        bookingId: booking.bookingId, expectedUpdatedAt: booking.updatedAt, activeHistory: true,
      });
      if (result?.directCancelled !== true) {
        const error = new Error('無法確認預約是否已取消；請先重新整理確認，請勿重複送出。');
        error.code = 'API_RESPONSE_UNCERTAIN';
        throw error;
      }
      // Ignore a bootstrap issued before this confirmed write.
      state.refreshSequence += 1;
      if (state.data?.historyMode === 'by-date') state.historyRequest = null;
      state.data.bookings = (state.data.bookings || []).filter(item => item.bookingId !== booking.bookingId);
      renderBookings();
      window.dispatchEvent(new CustomEvent('booking:record-data-changed'));
      const message = '預約已取消，原時段已釋出；系統將通知管理員。';
      showFormMessage(message, 'success');
      if (managementStatus && state.historyDate === booking.bookingDate) {
        managementStatus.className = 'form-message success';
        managementStatus.textContent = message;
        managementStatus.hidden = false;
      }
      if (selectedItems().length && els.bookingDate.value === booking.bookingDate) await loadSlots();
    } catch (error) {
      const uncertain = ['API_RESPONSE_UNCERTAIN', 'API_TIMEOUT', 'REQUEST_SCOPE_CHANGED',
        'SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE'].includes(error?.code);
      if (!uncertain) state.cancellationWrites.delete(booking.bookingId);
      button.disabled = uncertain;
      button.textContent = originalLabel;
      const message = uncertain
        ? '目前無法確認取消結果，請先重新整理確認，請勿重複送出。'
        : error?.message || '目前無法取消預約。';
      showFormMessage(message, 'error');
      if (managementStatus && state.historyDate === booking.bookingDate) {
        managementStatus.className = 'form-message error';
        managementStatus.textContent = message;
        managementStatus.hidden = false;
      }
    } finally { finishFeedback?.(); }
  }

  function formatMoney(value) {
    const amount = Number(value || 0);
    return `NT$${Number.isFinite(amount) ? Math.max(0, Math.trunc(amount)).toLocaleString('zh-Hant-TW') : '0'}`;
  }

  function showFormMessage(message, type, benefitRemoved = false) {
    state.benefitRemovalDate = benefitRemoved ? els.bookingDate.value : null;
    els.formMessage.textContent = message;
    els.formMessage.className = `form-message ${type || ''}`;
  }

  function clearFormMessage() {
    state.benefitRemovalDate = null;
    els.formMessage.textContent = '';
    els.formMessage.className = 'form-message hidden';
  }

  function showConfirmMessage(message, type, benefitNotice = false) {
    state.benefitNotice = benefitNotice;
    const target = els.bookingConfirmMessage;
    target.textContent = message;
    target.className = `form-message ${type || ''}`;
  }

  function clearConfirmMessage() {
    state.benefitNotice = false;
    els.bookingConfirmMessage.textContent = '';
    els.bookingConfirmMessage.className = 'form-message hidden';
  }

  function showView(view) {
    els.loadingView.classList.toggle('hidden', view !== 'loading');
    els.errorView.classList.toggle('hidden', view !== 'error');
    els.bookingView.toggleAttribute?.('data-booking-date-preview', view === 'date-preview');
    els.bookingView.classList.toggle('hidden', view !== 'booking' && view !== 'date-preview');
    if (view === 'booking') window.dispatchEvent(new CustomEvent('booking:view-shown'));
  }

  function showError(error) {
    const membershipRequired = error && error.code === 'MEMBERSHIP_REQUIRED';
    const maintenance = error && error.code === 'SYSTEM_MAINTENANCE';
    els.errorTitle.textContent = maintenance ? '系統維護中' : membershipRequired ? '請先加入會員' : '預約功能暫時無法使用';
    els.errorMessage.textContent = membershipRequired
      ? '加入會員並完成會員資料後，才能使用預約功能。'
      : error?.message || '無法連線預約服務，請稍後再試。';
    els.joinMemberButton.classList.toggle('hidden', !membershipRequired);
    els.retryButton.classList.toggle('hidden', membershipRequired);
    window.dispatchEvent(new Event('booking:startup-failed'));
    showView('error');
  }
  function qaBookingSnapshot(bookingId) {
    const id = String(bookingId || '');
    const booking = (Array.isArray(state.data?.bookings) ? state.data.bookings : [])
      .find((row) => String(row?.bookingId || '') === id);
    if (!booking) return null;
    try { return JSON.parse(JSON.stringify(booking)); }
    catch { return null; }
  }

  window.addEventListener('pagehide', () => {window.clearTimeout(state.priceRefreshTimer);window.clearTimeout(state.restrictionExpiryTimer);window.clearTimeout(state.noShowHistoryTimer);});
  window.addEventListener('business:features-changed', syncInlineBenefits);
  window.addEventListener('booking:date-technicians-updated', syncInlineBenefits);
  window.addEventListener('booking:benefits-loaded', updateInlineBenefitVisibility);
  window.addEventListener('booking:benefits-readiness', updateBenefitControls);
  window.addEventListener('booking:benefits-changed',event=>{
    if(!state.submitting&&!event.detail?.readinessOnly)state.pendingBookingWrite=null;
    if (!els.bookingBenefits) return;
    if (event.detail?.removed && !state.submitting)
      showFormMessage('優惠資格或可用張數已變更，已取消不適用的票券。', 'error', true);
    window.BookingBenefits?.renderSummary?.(els.selectionSummary);
    updateBenefitControls();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) {schedulePriceRefresh();if(state.data?.today)renderBookingRestriction();} });
  window.MemberBookingGrace = Object.freeze({deadline:noShowDeadline, now:currentServerTimeMs});
  window.MemberClientQaHooks = Object.freeze({
    surface: 'booking',
    refresh: () => refresh(false),
    getRenderCount: () => Number(state.bookingRenderCount || 0),
    getBookingSnapshot: (bookingId) => qaBookingSnapshot(bookingId)
  });
})();
