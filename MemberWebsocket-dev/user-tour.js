(() => {
  'use strict';

  // Presentation state only. Authentication and permissions stay on the server.
  const TAIPEI_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });
  const SURFACES = {
    memberSetup: [
      { selector: '#profileForm', title: '先完成會員資料', description: '首次加入會員需要填寫基本資料並同意目前版本的會員條款。這些資料會用於會員識別、聯絡與預約。' },
      { selector: '#profileSurname', title: '填寫姓氏', description: '姓氏會和稱謂組合成預約稱呼，例如「王先生」。' },
      { selector: '#profileSalutation', title: '選擇稱謂', description: '請選擇先生或小姐；之後仍可在會員卡的個人資料中修改。' },
      { selector: '#profileBirthdayPickerButton', title: '設定生日', description: '點擊生日欄位後，在同一個視窗選擇完整的年月日。' },
      { selector: '#profilePhone', title: '填寫聯絡電話', description: '電話會作為會員聯絡與預約資料，送出前請再次確認。' },
      { selector: '#profileSetupView .terms-box', title: '閱讀並同意會員條款', description: '請先閱讀管理員目前發佈的使用同意與免責聲明，再勾選同意。' },
      { selector: '#saveProfileButton', title: '完成加入會員', description: '資料確認無誤後送出。加入成功後會開啟會員卡，並接續會員卡功能教學。' },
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
      { selector: '#eventList .event-ticket button', title: '查看並使用票卷', description: '「查看並使用」先開啟詳情，不會自動領取或核銷。請確認期間、會員階級與預約項目；領取後選擇已確認且符合條件的預約，最後按確認使用才會核銷。預約頁勾選未領取票券時，會先提醒勾選等於領取。' },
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
  // The topic list is local to the authenticated page; absent features are
  // excluded by the same visible-anchor test as individual teaching steps.
  const tip=(selector,title,description,example,interaction)=>({selector,title,description,example,...interaction});
  const tierAnchor='[data-member-monthly-tier-widget] > summary';
  const monthlyTopic=['本月階級優惠',[
    tip(tierAnchor,'查看本月階級優惠','請實際展開會員階級優惠。',null,{advanceWhen:'[data-member-monthly-tier-widget][open]',tryAction:true}),
    tip('[data-member-monthly-tier-widget][open] [data-member-monthly-tier-overview]','看懂優惠條件','服務時數加成、點數及票券的規則各自不同，依展開後的實際說明。','例：某活動在合格的60分鐘服務上加贈12分鐘。'),
    tip('[data-member-monthly-tier-widget][open] .member-monthly-benefits-notice','符合資格再使用','查看活動期間、限定服務及使用方式；顯示優惠不代表已領取或已核銷。'),
  ]];
  const TOPICS = {
    memberSetup: [
      ['加入會員',[0,1,2,tip('#profileBirthdayPickerButton','設定生日','請點日期欄位，開啟真正的生日選擇視窗。',null,{advanceWhen:'#profileBirthdayPickerModal:not(.hidden)',tryAction:true}),tip('#profileBirthdayPickerModal .date-picker-fields','選擇生日','請自行選擇年月日；教學不會替你儲存。')]],
      ['電話與會員條款',[4,tip('#profilePhoneVerification','簡訊驗證','若這裡有簡訊驗證欄位，請自行取得驗證碼並輸入；教學不會發送簡訊。'),5,6]],
    ],
    memberTerms: [['閱讀新版條款',[0,1,2]]],
    member: [
      ['會員卡與個人資料',[0,2,tip('.profile-details','修改會員資料','點選現有修改入口，可實際查看欄位；教學不會儲存資料。',null,{advanceWhen:'#allProfileEditModal:not(.hidden),#honorificEditModal:not(.hidden),#birthdayEditModal:not(.hidden),#phoneEditModal:not(.hidden)',tryAction:true}),tip('#allProfileEditModal:not(.hidden) .profile-unified-grid,#honorificEditModal:not(.hidden),#birthdayEditModal:not(.hidden),#phoneEditModal:not(.hidden)','查看修改欄位','確認原有欄位及驗證提示，正式儲存前請核對。')]],
      ['會員階級與升等',[1,tip('#membershipProgress','累積服務時數','依店家會員階級規則，符合資格的服務時數會累積至會員卡。'),tip('#membershipProgress','查看下一個階級','依目前進度查看差多少時數、下一級特權與限制。','例：距下一級差120分鐘，以頁面進度為準。')]],
      ['好友中心',[tip('#openMemberFriends','開啟好友中心','請點選好友中心，查看真正的好友清單。',null,{advanceWhen:'#memberFriendsModal[open]',tryAction:true}),tip('#memberFriendsModal #friendAddForm','查找好友','你可以輸入好友的會員編號，查看對方資料；教學不會送出邀請。'),tip('#memberFriendsModal .member-friend-list-section','查看好友權益','好友回饋與同行加贈依目前階級、主要技師及店家規則；不是加入好友就會固定增加時數。')]],
      monthlyTopic,
    ],
    points: [
      ['集點卡與點數',[tip('#cardTabs button','切換集點卡','請選擇實際集點卡，查看它的點數及使用條件。',null,{advanceOn:'#cardTabs button:not(:disabled)',tryAction:true}),2,tip('#activeCardView','使用點數','先確認點數餘額、優惠和使用期限。實際折抵需符合店家規則，教學不扣點。','例：先確認是否已達某張卡的5點折抵門檻。'),tip('#cardGuidancePanel','查看優惠說明','展開使用與優惠說明，了解該張卡的集點和兌換規則。')]],
      ['票券與使用紀錄',[3,tip('.tickets-panel','查看票券條件','依各張票券說明確認期限、適用服務及使用限制，不因查看就扣點。'),tip('#ticketHistoryDisclosure > summary','查看使用紀錄','請展開真正的票券使用紀錄。',null,{advanceWhen:'#ticketHistoryDisclosure[open]',tryAction:true}),tip('#ticketHistoryDisclosure[open]','核對紀錄','查看已使用票券及其結果。')]],
      ['點數轉贈',[tip('#pointTransferButton:enabled','查看點數轉贈','請點選點數轉贈，開啟真正的操作視窗。',null,{advanceWhen:'#pointTransferModal:not(.hidden)',tryAction:true}),tip('#pointTransferModal #pointTransferMemberCode','確認好友','可自行查看或選擇好友，核對收件人。'),tip('#pointTransferModal #pointTransferAmount','確認點數','可以試著輸入點數，教學不會轉贈。'),tip('#pointTransferModal #pointTransferBalanceHint','避免轉錯','正式轉贈前請退出教學並核對好友與點數。')]],
      monthlyTopic,
    ],
    event: [
      ['活動與票券',[1,tip('#eventList .event-ticket button','查看票券詳情','請點選查看票券的按鈕，閱讀原有使用條件。',null,{advanceWhen:'#ticketModal:not(.hidden)',tryAction:true,fallbackSelector:'#eventList'}),tip('#ticketModal #ticketModalDescription','票券詳情與使用條件','閱讀現在的票券、期限及適用服務；查看不會領取或核銷。',null,{fallbackSelector:'#eventList'}),tip('#ticketModal .instructions','領取與使用不同','先確認資格與可用預約，結束教學後再選擇是否使用。',null,{fallbackSelector:'#eventList'}),4]],
      ['票券使用紀錄',[3,tip('#usedTicketHistoryDisclosure > summary','展開票券紀錄','查看已使用與已轉贈票券。'),tip('#usedTicketHistoryDisclosure > summary','核對結果','點選紀錄查看使用時間、票券內容及實際結果。')]],
      monthlyTopic,
    ],
    calendar: [
      ['行事曆與活動',[tip('.calendar-toolbar','切換月份','請試著用左右按鈕切換月份。',null,{advanceOn:'#previousMonthButton:not(:disabled),#nextMonthButton:not(:disabled),#todayButton:not(:disabled)',tryAction:true}),2,tip('#calendarGrid','點選日期','選擇有活動或休假的日期，查看真實內容與日期狀態。',null,{advanceWhen:'#calendarDetailModal:not(.hidden)',tryAction:true}),tip('#calendarDetailModal #calendarDetailItems','實際活動內容','查看當日活動、休假與票券使用條件。'),tip('#calendarOngoingTickets','常態票券','沒有完整活動日期的票券會列在常態票券區，以實際票券期限為準。')]],
      monthlyTopic,
    ],
    booking: [
      ['我要預約',[2,tip('#bookingDateList','選擇日期與技師','請試著點選可預約的日期；接著會開啟真正的預約表單。',null,{advanceWhen:'#appointmentPanel:not(.hidden)',tryAction:true}),tip('#appointmentPanel #servicePicker','選擇預約人及項目','依畫面順序選性別、服務與技師；多人時逐位填寫。','例：第一位選腳底40分鐘，再新增第二位。',{advanceWhen:'#appointmentPanel #selectionSummary:not(.hidden)',tryAction:true}),tip('#appointmentPanel #slotGrid','選擇可預約時間','請選擇可用的時間，再查看正式預約內容。',null,{advanceWhen:'#slotGrid .slot-button.selected,#slotGrid .slot-button[aria-pressed="true"]',tryAction:true}),tip('#appointmentPanel #submitBookingButton:enabled','確認預約內容','點擊確認預約內容可檢查資料，這一步不會送出預約。',null,{advanceWhen:'#bookingConfirmModal:not(.hidden)',tryAction:true}),tip('#bookingConfirmModal #bookingConfirmSummary','檢查預約資料','再次核對每位預約人、服務、時間及金額；結束教學後再自行決定是否正式送出。')]],
      ['快照預約',[tip('#bookingAccessibleToggle:enabled','切換快照預約','請點選快照模式，實際切換畫面。',null,{advanceWhen:'#bookingAccessiblePanel:not(.hidden)',tryAction:true}),tip('#bookingAccessiblePanel','查看收據送審','查看現場登記及收據送審流程。教學不開啟相機或上傳。'),tip('#bookingAccessibleTickets','查看可用票券','可自行查看實際可用票券；教學不核銷。')]],
      ['我的預約',[tip('#bookingDateList','查看我的預約','請點選有預約的日期，開啟實際預約紀錄。',null,{advanceWhen:'#bookingDayModal:not(.hidden)',tryAction:true}),tip('#bookingDayModal','辨識預約狀態','依時間及狀態確認；展開可查看詳情。',null,{fallbackSelector:'#bookingDateList'}),tip('#bookingDayModal','修改或取消','僅在該筆預約允許時才會出現操作；教學不會修改或取消。',null,{fallbackSelector:'#bookingDateList'}),tip('#bookingDayModal','拍攝收據','符合收據送審條件才會顯示；教學不會拍照或送審。',null,{fallbackSelector:'#bookingDateList'})]],
      monthlyTopic,
    ],
  };
  // Purpose-specific teaching links only; use established member routes and
  // the current merchant grants, not a new general feature navigation menu.
  const handoffKey='member-tour:feature-handoff';
  const featureTopics={member:{grant:'membership',label:'會員卡教學',topic:'會員卡與個人資料'},booking:{grant:'booking',label:'預約教學',topic:'我要預約'},points:{grant:'points',label:'集點卡教學',topic:'集點卡與點數'},event:{grant:'events',label:'活動與票券教學',topic:'活動與票券'},calendar:{grant:'calendar',label:'行事曆教學',topic:'行事曆與活動'}};
  let choosingTopic = false;
  let manualTopicFlow = false;
  let interactiveTopic = false;
  let lastInteractiveHost = null;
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
    ui.topics = document.createElement('div'); ui.topics.id = 'memberTourTopics'; ui.topics.className = 'member-tour-topics'; ui.topics.hidden = true;
    ui.topicsBack = document.createElement('button'); ui.topicsBack.id = 'memberTourTopicsBack'; ui.topicsBack.type = 'button'; ui.topicsBack.className = 'member-tour-topics-back'; ui.topicsBack.textContent = '返回主題'; ui.topicsBack.hidden = true;
    ui.example=document.createElement('p');ui.example.id='memberTourExample';ui.example.className='member-tour-example';ui.example.hidden=true;
    ui.memberTourDescription.after(ui.example,ui.topics,ui.topicsBack);
    ui.memberTourDialog.setAttribute('aria-describedby','memberTourDescription memberTourExample');
    ui.topicsBack.addEventListener('click', showTopics);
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
    ui.memberTourBack.addEventListener('click', () => move(-1));
    ui.memberTourNext.addEventListener('click', () => {
      if (stepIndex === STEPS.length - 1) close('complete');
      else move(1);
    });
    document.addEventListener('click', onPracticeEvent, true);
    document.addEventListener('change', onPracticeEvent, true);
    ui.memberTourDialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close('dismiss'); }
      if (event.key !== 'Tab' || interactiveTopic) return;
      const focusable = Array.from(ui.memberTourDialog.querySelectorAll('button,a[href]')).filter(button=>!button.disabled&&!button.closest('[hidden],.hidden'));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === ui.memberTourTitle)) {
        event.preventDefault(); last?.focus({preventScroll:true});
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus({preventScroll:true});
      }
    });
    window.addEventListener('resize', queuePositionFocus);
    window.visualViewport?.addEventListener('resize',queuePositionFocus);
    window.visualViewport?.addEventListener('scroll',queuePositionFocus);
    window.addEventListener('scroll', queuePositionFocus, true);
    window.addEventListener('pagehide', () => { identityGeneration += 1; close('dismiss'); });
    window.addEventListener('business:features-changed', () => { if(active) close('switch'); });
    window.addEventListener('pagehide', stopAutoOpenObserver, { once: true });
    window.addEventListener('beforeunload', stopAutoOpenObserver, { once: true });
    window.addEventListener('member-profile-ready', (event) => { void considerProfile(event.detail?.profile); });
    window.addEventListener('user-tour:ready', (event) => { if (event.detail?.surface === surface) void considerProfile(event.detail.profile); });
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
    if (active && activeSurface !== nextSurface) close('switch');
    activeSurface = nextSurface;
    if (!active || activeSurface !== nextSurface) STEPS = nextSteps;
    ui.view = nextView;
    return true;
  }

  async function considerProfile(profile) {
    const nextSurface = resolveTourSurface(profile);
    const surfaceChanged = activeSurface !== nextSurface;
    if (!activateTourSurface(nextSurface)) return;

    const identitySeed = resolveIdentitySeed(profile);
    const scope = currentScope();
    if (!identitySeed) { if(active)close('switch'); verifiedIdentity='';verifiedScope='';storageKey='';return; }
    if (surfaceChanged || verifiedIdentity !== identitySeed || verifiedScope !== scope) {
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
    const handoff=consumeHandoff(nextSurface,key);
    if(handoff){queueAutoOpen(generation,key,handoff);return;}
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

  function queueAutoOpen(generation, key, topicLabel = '') {
    stopAutoOpenObserver();
    const doc = window.document;
    if (!doc?.body || generation !== identityGeneration) return;
    const attempt = () => {
      if (generation !== identityGeneration || storageKey !== key) {
        stopAutoOpenObserver();
        return;
      }
      if (ui.view.classList.contains('hidden') || otherDialogOpen()) return;
      if (open(topicLabel?ui.openMemberTour:null)) {
        if(topicLabel){const topic=visibleTopics().find(item=>item.label===topicLabel&&!item.destination); if(topic) selectTopic(topic); else close('missing');}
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

  function open(trigger) {
    if (active) return true;
    if (window.BusinessContext?.slug && (!verifiedIdentity || verifiedScope !== currentScope())) return false;
    if (ui.view.classList.contains('hidden') || otherDialogOpen()) return false;
    STEPS = SURFACES[activeSurface];
    manualTopicFlow = Boolean(trigger); choosingTopic = false; interactiveTopic=false;
    const first = findStep(0, 1);
    if (manualTopicFlow ? !visibleTopics().length : first < 0) return false; // DOM may still be loading: wait for the next mutation.
    opener = trigger;
    stepIndex = Math.max(0,first);
    active = true;
    ui.memberTourOverlay.classList.remove('hidden');
    ui.memberTourDialog.classList.remove('hidden');
    ui.app.inert = true;
    activeObserver = new MutationObserver(records => {
      if (!active || !window.document?.body) return;
      if (records.every(record => [ui.memberTourDialog,ui.memberTourOverlay,ui.memberTourFocus].some(node=>node.contains(record.target)))) return;
      if (verifiedScope !== currentScope()) close('switch');
      else if (ui.view.classList.contains('hidden')) close('missing');
      else if (choosingTopic) {
        const labels=visibleTopics().map(topic=>topic.label);
        const previous=Array.from(ui.topics.children).map(button=>button.textContent);
        if (JSON.stringify(labels)!==JSON.stringify(previous)) showTopics(true);
      } else if (interactiveTopic) syncInteractiveStep();
      else if (!available(stepIndex)) renderStep();
    });
    activeObserver.observe(manualTopicFlow ? document.body : ui.view, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden','aria-hidden','data-member-allowed','open','aria-pressed','disabled'] });
    if (manualTopicFlow) showTopics(); else renderStep();
    return true;
  }

  function identityHash(key=storageKey){return key.split(':').at(-1);}

  function consumeHandoff(nextSurface,key) {
    try {
      const raw=sessionStorage.getItem(handoffKey);
      if(!raw)return '';
      sessionStorage.removeItem(handoffKey); // single-use, including rejection
      const pending=JSON.parse(raw), feature=featureTopics[nextSurface];
      const age=Date.now()-pending.at;
      if(!feature||!window.BusinessContext?.slug||pending.destination!==nextSurface||pending.business!==window.BusinessContext.slug||pending.hash!==identityHash(key)||!Number.isFinite(age)||age<0||age>600000||window.BusinessContext.allows?.(feature.grant)!==true)return '';
      return feature.topic;
    } catch{return '';}
  }

  function visibleTopics() {
    const local=(TOPICS[activeSurface] || []).map(([label,indices])=>({label,steps:indices.map(index=>typeof index==='number'?SURFACES[activeSurface][index]:index).filter(Boolean)})).filter(topic=>topic.steps.some(availableStep));
    if(!featureTopics[activeSurface]||!storageKey||!verifiedIdentity||verifiedScope!==currentScope()||!window.BusinessContext?.slug)return local;
    for(const [destination,feature] of Object.entries(featureTopics)){
      if(destination===activeSurface||window.BusinessContext.allows?.(feature.grant)!==true)continue;
      local.push({label:feature.label,destination});
    }
    return local;
  }

  function selectTopic({steps}) {
    STEPS=steps;
    const first=findStep(0,1);if(first<0){showTopics();return;}
    choosingTopic=false;stepIndex=first;setPracticeMode(true);renderStep();
  }

  function teachingLink({destination,label}) {
    const link=document.createElement('a');
    link.dataset.tourDestination=destination;
    const url=new URL('/'+destination+'/',location.origin);url.searchParams.set('business',window.BusinessContext.slug);
    link.href=url.href;link.textContent=label;
    link.addEventListener('click',event=>{
      if(verifiedScope!==currentScope()||!verifiedIdentity||!storageKey||window.BusinessContext.allows?.(featureTopics[destination].grant)!==true){event.preventDefault();close('switch');return;}
      try{sessionStorage.setItem(handoffKey,JSON.stringify({destination,business:window.BusinessContext.slug,hash:identityHash(),at:Date.now()}));}catch{ /* normal navigation remains available */ }
      // Navigation is the user's explicit activation of the link, never a
      // synthetic click or an arbitrary redirect target.
    });
    return link;
  }

  function showTopics(preserveFocus = false) {
    if (!active) return;
    const lastFocus = preserveFocus===true && ui.topics.contains(document.activeElement) ? document.activeElement.textContent : '';
    choosingTopic = true;
    setPracticeMode(false);
    ui.topics.replaceChildren();
    for (const topic of visibleTopics()) {
      if(topic.destination){ui.topics.append(teachingLink(topic));continue;}
      const button = document.createElement('button'); button.type='button'; button.textContent=topic.label;
      button.addEventListener('click',()=>selectTopic(topic));
      ui.topics.append(button);
    }
    if (!ui.topics.children.length) {close('missing');return;}
    ui.example.hidden=true;ui.example.textContent='';
    ui.topics.hidden=false;ui.topicsBack.hidden=true;ui.memberTourBack.hidden=true;ui.memberTourNext.hidden=true;
    ui.memberTourProgress.textContent='選擇主題';ui.memberTourDialog.style.setProperty('--member-tour-progress','0%');
    ui.memberTourTitle.textContent='你想學什麼？';ui.memberTourDescription.textContent='挑選現在需要的功能，直接跟著實際畫面操作，隨時都能關閉。';
    ui.memberTourFocus.classList.add('hidden');positionMasks(null);
    for(const property of ['left','top','right','bottom'])ui.memberTourDialog.style.removeProperty(property);
    ui.memberTourDialog.classList.remove('member-tour-dialog-top');
    positionFocus();
    const restore=lastFocus && Array.from(ui.topics.children).find(button=>button.textContent===lastFocus);
    (restore||ui.memberTourTitle).focus({ preventScroll: true });
  }

  function setPracticeMode(enabled) {
    interactiveTopic = enabled;
    // The active guide is a named region, not a second dialog. Native feature
    // Escape guards must continue to recognize only the real dialog.
    ui.memberTourDialog.setAttribute('role', enabled?'region':'dialog');
    if(enabled)ui.memberTourDialog.removeAttribute('aria-modal');
    else ui.memberTourDialog.setAttribute('aria-modal','true');
    ui.memberTourDialog.classList.toggle('member-tour-interactive', enabled);
    ui.memberTourOverlay.classList.toggle('member-tour-interactive-mask', enabled);
    // A tutorial must release only its own lock; tenant gates still apply.
    ui.app.inert = !enabled;
    if (!enabled) { suspendPractice(false);restorePracticeHost(); }
  }

  function suspendPractice(value) {
    for(const element of [ui.memberTourOverlay,ui.memberTourFocus,ui.memberTourDialog]) element.classList.toggle('member-tour-practice-suspended',value);
    // The booking calendar checks the native hidden property before handing
    // Escape to its real dialog; CSS alone does not convey this state.
    ui.memberTourDialog.hidden=value;
  }

  function restorePracticeHost() {
    if (lastInteractiveHost) {
      document.body.append(ui.memberTourOverlay,ui.memberTourFocus,ui.memberTourDialog);
      lastInteractiveHost=null;
    }
  }

  function placePracticeHost(target) {
    if (!interactiveTopic) return;
    const host=target?.closest('dialog[open],[role="dialog"][aria-modal="true"]');
    if (host && host!==ui.memberTourDialog && !host.closest('.hidden,[hidden]')) {
      if (host!==lastInteractiveHost) {
        host.append(ui.memberTourOverlay,ui.memberTourFocus,ui.memberTourDialog);
        lastInteractiveHost=host;
      }
    } else restorePracticeHost();
  }

  function activeFeatureModal() {
    return Array.from(document.querySelectorAll('dialog[open],[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]')).filter(modal=>modal!==ui.memberTourDialog&&!modal.closest('.hidden,[hidden],[aria-hidden="true"],[data-member-allowed="false"]')).sort((a,b)=>(a.matches('dialog[open]')?100000:Number.parseInt(getComputedStyle(a).zIndex,10)||0)-(b.matches('dialog[open]')?100000:Number.parseInt(getComputedStyle(b).zIndex,10)||0)).at(-1)||null;
  }

  function syncInteractiveStep() {
    if (!active || !interactiveTopic || choosingTopic || !window.document?.body) return;
    if(verifiedScope!==currentScope()){close('switch');return;}
    const modal=activeFeatureModal();
    if(modal && !modal.contains(available(stepIndex))){
      const nextIndex=STEPS.findIndex((_,index)=>index>stepIndex&&modal.contains(available(index)));
      if(nextIndex>=0){suspendPractice(false);stepIndex=nextIndex;renderStep();return;}
      // An unrelated real feature dialog must own the viewport and keyboard.
      suspendPractice(true);return;
    }
    suspendPractice(false);
    const step=STEPS[stepIndex];
    const next=step?.advanceWhen && availableStep({selector:step.advanceWhen});
    if (next) {
      const index=findStep(stepIndex+1,1);
      if(index>=0){stepIndex=index;renderStep();return;}
    }
    if(!available(stepIndex)) {
      const previous=findStep(stepIndex-1,-1);
      if(previous>=0){stepIndex=previous;renderStep();} else close('missing');
      return;
    }
    placePracticeHost(available(stepIndex));
    queuePositionFocus();
  }

  function onPracticeEvent(event) {
    if(!active || !interactiveTopic || choosingTopic || ui.memberTourDialog.contains(event.target)) return;
    const step=STEPS[stepIndex],target=event.target;
    if(!step || ui.memberTourDialog.hidden) return;
    const userAction=event.type==='click'&&step.advanceOn&&target.closest?.(step.advanceOn);
    // Each matching real button is eligible, not just the first highlighted
    // item. Exclude disabled, hidden and permission-gated controls.
    const acceptedAction=Boolean(userAction&&visiblePracticeElement(userAction)&&!userAction.closest('[inert],:disabled'));
    if(!acceptedAction&&!available(stepIndex)?.contains(target)) return;
    const position=stepIndex,steps=STEPS;
    // The user's real action is handled normally by the feature. Only inspect
    // the resulting visible DOM; never synthesize a submit, click or request.
    queueMicrotask(()=>{
      if(active&&interactiveTopic&&!choosingTopic&&position===stepIndex&&steps===STEPS&&acceptedAction){
        const next=findStep(stepIndex+1,1);if(next>=0){stepIndex=next;renderStep();return;}
      }
      syncInteractiveStep();
    });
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
    if (!active || choosingTopic) return;
    ui.topics.hidden=true;ui.topicsBack.hidden=!manualTopicFlow;ui.memberTourBack.hidden=false;ui.memberTourNext.hidden=false;
    const target = available(stepIndex);
    if (!target) {
      const next = findStep(stepIndex + 1, 1);
      if (next < 0) { close('missing'); return; }
      stepIndex = next;
      renderStep();
      return;
    }
    const step = STEPS[stepIndex];
    placePracticeHost(target);
    ui.memberTourFocus.dataset.targetSelector=step.selector;
    ui.topicsBack.hidden=!manualTopicFlow||Boolean(lastInteractiveHost);
    const visibleSteps = STEPS.map((_, index) => index).filter((index) => available(index));
    const visiblePosition = visibleSteps.indexOf(stepIndex) + 1;
    ui.memberTourProgress.textContent = `使用教學 ${visiblePosition} / ${visibleSteps.length}`;
    ui.memberTourDialog.style.setProperty('--member-tour-progress', `${Math.round((visiblePosition / visibleSteps.length) * 100)}%`);
    ui.memberTourTitle.textContent = step.title;
    ui.memberTourDescription.textContent = step.description;
    ui.example.textContent=step.example||'';ui.example.hidden=!step.example;
    ui.memberTourBack.disabled = findStep(stepIndex - 1, -1) < 0;
    ui.memberTourNext.textContent = interactiveTopic && step.tryAction ? '略過' : findStep(stepIndex + 1, 1) < 0 ? '完成' : '下一步';
    // Preserve the member's current scroll position even while the live
    // feature is usable; they can scroll or open the actual control.
    // Geometry must exist even when the page is backgrounded and rAF is throttled.
    positionFocus();
    queuePositionFocus();
    if(!interactiveTopic)ui.memberTourTitle.focus({ preventScroll: true });
  }

  function queuePositionFocus() {
    if (!active) return;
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
    if (!active || ui.memberTourDialog.classList.contains('member-tour-practice-suspended')) return;
    if (verifiedScope !== currentScope()) {close('switch');return;}
    const bounds=visibleViewportBounds();
    if (choosingTopic) {placeDialog(null,bounds);return;}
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
    // Remember the actual feature dialog before relocating the teaching panel.
    const featureModal=interactiveTopic&&outcome!=='switch'&&outcome!=='missing'?activeFeatureModal():null;
    const priorFocus=document.activeElement;
    active = false;choosingTopic=false;manualTopicFlow=false;interactiveTopic=false;
    ui.memberTourDialog.setAttribute('role','dialog');
    ui.memberTourDialog.setAttribute('aria-modal','true');
    ui.memberTourDialog.classList.remove('member-tour-interactive');
    ui.memberTourOverlay.classList.remove('member-tour-interactive-mask');
    suspendPractice(false);
    restorePracticeHost();
    ui.example.textContent='';ui.example.hidden=true;
    ui.topics.hidden=true;ui.topics.replaceChildren();ui.topicsBack.hidden=true;ui.memberTourBack.hidden=false;ui.memberTourNext.hidden=false;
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
    ui.app.inert = false;
    if (storageKey && verifiedScope === currentScope()) {
      try {
        if (outcome === 'skip') localStorage.setItem(storageKey, JSON.stringify({ version:2,disabled:true,skippedAt: new Date().toISOString(), outcome, source: 'explicit' }));
        // Completing a manual replay preserves permanent opt-out. Legacy daily skips may expire.
        if (outcome === 'complete') { const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(saved?.disabled!==true) localStorage.removeItem(storageKey); }
      } catch (_) { /* optional UX state */ }
    }
    let modalTarget=featureModal && visiblePracticeElement(featureModal)
      ? (featureModal.contains(priorFocus)&&!ui.memberTourDialog.contains(priorFocus)&&visiblePracticeElement(priorFocus)?priorFocus:Array.from(featureModal.querySelectorAll('button:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])')).find(element=>visiblePracticeElement(element)&&!element.closest('[inert]')))
      : null;
    if(!modalTarget&&featureModal&&visiblePracticeElement(featureModal)){
      if(!featureModal.hasAttribute('tabindex'))featureModal.tabIndex=-1;
      modalTarget=featureModal;
    }
    const focusTarget = modalTarget || (opener?.isConnected
      ? opener
      : activeSurface === 'memberSetup'
        ? ui.view.querySelector('input:not([type="hidden"]), select, button:not([disabled])')
        : ui.openMemberTour);
    opener = null;
    focusTarget?.focus({ preventScroll: true });
  }
})();
