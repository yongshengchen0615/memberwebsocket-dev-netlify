(() => {
  'use strict';

  const system = window.BookingSystem;
  if (!system || typeof system.request !== 'function') return;

  let requiredScroll;
  const originalRequest = system.request.bind(system);
  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';
  const TYPE_PREFIX = '__TYPE__:';
  const DEFAULT_STORE_SERVICE_MINUTES = 10;
  const state = {
    config: null,
    idToken: '',
    maxPartySize: 1,
    partySize: 1,
    primaryTechnicianId: '',
    primaryTechnicianIds: null,
    memberPrimaryOptional: false,
    requirePrimaryTechnician: true,
    memberTechnicianRestricted: false,
    allowMemberOnsiteFemale: undefined,
    allowMemberOnsiteGeneral: undefined,
    participantOnsite: [],
    firstTechnicianManuallySelected: false,
    firstTechnicianDefaultId: '',
    technicians: [],
    datedTechnicians: null,
    catalogReady: false,
    primaryServiceFilterKey: '',
    participantTechnicians: [],
    participantGenders: [],
    memberProfileGender: '',
    profileGenderApplied: false,
    participantNotes: [],
    companionFriends: new Map(),
    companionShop: '',
    companionRequest: null,
    participantFriends: [],
    serviceTypeRules: new Map(),
    services: [],
    serviceTypeRewards: [],
    rewardPreviewValid: false,
    ownerRewardPreview: null,
    rewardQuoteSequence: 0,
    serviceTypeOrder: [],
    primaryItems: [],
    extras: [],
    storeServiceMinutes: DEFAULT_STORE_SERVICE_MINUTES,
    storeServicePrice: null,
    storeServiceName: '店內服務',
    bookingGroups: new Map(),
    editingBookingId: '',
    historyMemberId: '',
    primaryPicker: null,
    primarySelected: null,
    openCardIndex: 0,
  };

  system.request = async function groupBookingRequest(config, clientType, idToken, action, payload = {}, options) {
    if(window.NativeBookingPractice?.active?.()&&['user.booking.group.create','user.booking.group.update','user.booking.receipt.prepare','user.booking.receipt.finalize','user.booking.receipt.cancel'].includes(action))throw clientError('PRACTICE_WRITE_DISABLED','教學模式不會送出真實資料。');
    if (clientType !== 'member') return originalRequest(config, clientType, idToken, action, payload, options);
    const tokenChanged = state.idToken && state.idToken !== idToken;
    if (state.historyMemberId && tokenChanged) {
      // The page emits member-loaded after the new token's bootstrap. Drop
      // the old member here, so that event won't erase the new catalog.
      state.historyMemberId = '';
      state.bookingGroups.clear();
      invalidateDatedTechnicianScope();
    } else if (state.companionShop && (tokenChanged || state.companionShop !== companionShop(config))) {
      clearCompanionScope();
    }
    state.config = config;
    state.idToken = idToken;

    if (action === 'user.booking.bootstrap') {
      const assertScope = system.requestGuard?.(config);
      const groupView = payload.view === 'day-history'
        ? { view: payload.view, bookingDate: payload.bookingDate }
        : payload.view === 'date-first' ? { view: payload.view } : {};
      // Day-history reads are independent. Only the latest full catalog
      // may supply names, including when the legacy fallback finishes late.
      const read = payload.view === 'day-history' ? null : Symbol();
      if (read) {
        state.companionShop = companionShop(config);
        state.companionRequest = read;
        clearCompanionNames();
      }
      const checkRead = () => {
        assertScope?.();
        if (read && (state.companionRequest !== read || state.companionShop !== companionShop(config))) {
          throw clientError('REQUEST_SCOPE_CHANGED', '預約資料已變更，請重新整理。');
        }
      };
      let base, group, legacyGroup;
      try {
        [base, group] = await Promise.all([
          originalRequest(config, clientType, idToken, action, payload),
          groupRequest('user.booking.group.bootstrap', payload.activeHistory === true ? {...groupView,activeHistory:true} : groupView),
        ]);
        checkRead();
        if (base.historyMode !== 'by-date' && payload.view === 'date-first' && group.historyMode === 'settings-only') {
          legacyGroup = await groupRequest('user.booking.group.bootstrap');
          checkRead();
        }
      } catch (error) {
        if (read && state.companionRequest === read) {
          state.companionRequest = null;
          if (state.partySize > 1) renderParticipantCards();
        }
        throw error;
      }
      if (payload.view === 'day-history') {
        if (base?.historyDate !== payload.bookingDate || group?.historyDate !== payload.bookingDate) {
          throw new Error('無法確認當日多人預約紀錄。');
        }
        const groups = group.bookingGroups || {};
        return {
          ...base,
          bookingGroups: groups,
          bookings: (base.bookings || []).map(booking => normalizeBookingForMember(booking,
            Object.prototype.hasOwnProperty.call(groups, booking.bookingId) ? groups[booking.bookingId] : null)),
        };
      }
      state.companionRequest = null;
      state.companionFriends = companionChoices((legacyGroup || group).companionFriends);
      state.maxPartySize = clamp(Number(group.settings?.maxPartySize || 1), 1, 10);
      state.primaryTechnicianIds = Array.isArray(group.settings?.primaryTechnicianIds)
        ? [...new Set(group.settings.primaryTechnicianIds.filter(id=>typeof id==='string'&&id))] : null;
      state.primaryTechnicianId = state.primaryTechnicianIds ? (state.primaryTechnicianIds[0] || '') : String(group.settings?.primaryTechnicianId || '');
      state.requirePrimaryTechnician = group.settings?.requirePrimaryTechnician !== false &&
        (state.primaryTechnicianIds===null || state.primaryTechnicianIds.length>0);
      state.memberPrimaryOptional = group.settings?.memberPrimaryOptional === true;
      state.memberTechnicianRestricted = group.settings?.memberTechnicianRestricted === true;
      state.allowMemberOnsiteFemale = group.settings?.allowMemberOnsiteFemale;
      state.allowMemberOnsiteGeneral = group.settings?.allowMemberOnsiteGeneral;
      state.technicians = Array.isArray(group.technicians) ? group.technicians.filter((item) => item.isActive) : [];
      state.serviceTypeRules = new Map((Array.isArray(group.serviceTypeRules) ? group.serviceTypeRules : []).map((type) => [serviceTypeKey(type.serviceType), type.femaleRequiresFemaleTechnician === true]));
      const storeService = Array.isArray(base.services)
        ? base.services.find((item) => item.serviceId === STORE_SERVICE_ID)
        : null;
      state.storeServicePrice = storeService && storeService.isActive !== false
        ? Number(storeService.priceAmount ?? 0) : null;
      state.storeServiceName = String(base.settings?.storeServiceName || '店內服務');
      const configuredStoreMinutes = Number(storeService?.durationMinutes ?? DEFAULT_STORE_SERVICE_MINUTES);
      state.storeServiceMinutes = Number.isInteger(configuredStoreMinutes) && configuredStoreMinutes >= 0
        ? configuredStoreMinutes
        : DEFAULT_STORE_SERVICE_MINUTES;
      state.services = Array.isArray(base.services) ? base.services.filter((item) => item.serviceId !== STORE_SERVICE_ID) : [];
      state.serviceTypeRewards = Array.isArray(base.settings?.serviceTypeRewards) ? base.settings.serviceTypeRewards : [];
      state.rewardPreviewValid = true;
      state.ownerRewardPreview = null;
      state.rewardQuoteSequence++;
      state.serviceTypeOrder = Array.isArray(base.settings?.serviceTypes) ? base.settings.serviceTypes : [];
      // The open day (or active edit) owns group records in staged mode.
      if (base.historyMode !== 'by-date') {
        state.bookingGroups = new Map(Object.entries((legacyGroup || group).bookingGroups || {}));
      }
      ensureParticipantCount(!state.catalogReady);
      state.catalogReady = true;
      const companionGenderChanged=syncSelectedCompanionGenders();
      if(companionGenderChanged)reconcileParticipantTechnicians();
      refreshConfirmationCompanions();
      base.settings = {
        ...(base.settings || {}),
        maxPartySize: state.maxPartySize,
        primaryTechnicianId: state.primaryTechnicianId,
        primaryTechnicianName: group.settings?.primaryTechnicianName || '',
        memberPrimaryOptional: state.memberPrimaryOptional,
        requirePrimaryTechnician: state.requirePrimaryTechnician,
        memberTechnicianRestricted: group.settings?.memberTechnicianRestricted === true,
        allowMemberOnsiteFemale: state.allowMemberOnsiteFemale,
        allowMemberOnsiteGeneral: state.allowMemberOnsiteGeneral,
      };
      // The group bootstrap is the member-scoped roster authority. Do not
      // carry over a stale designation array from the independent base read.
      if (state.primaryTechnicianIds!==null) {
        base.settings.primaryTechnicianIds = [...state.primaryTechnicianIds];
      } else delete base.settings.primaryTechnicianIds;
      base.technicians = state.technicians;
      base.bookings = (base.bookings || []).map((booking) => normalizeBookingForMember(booking, state.bookingGroups.get(booking.bookingId)));
      renderGroupControls();
      if(companionGenderChanged){updateSelectionSummary();reloadSlots();}
      return base;
    }

    if (action === 'user.booking.slots') {
      ensureEditingGroup(payload.bookingId);
      const sequence=++state.rewardQuoteSequence;
      state.ownerRewardPreview=null;
      const participants = buildParticipants(payload.items);
      updateCardSummaries();
      updateSelectionSummary();
      if (!participants) {
        return {
          settings: { maxPartySize: state.maxPartySize, primaryTechnicianId: state.primaryTechnicianId },
          totalDurationMinutes: 0,
          totalAmount: 0,
          slots: [],
        };
      }
      const quoteKey=ownerRewardQuoteKey();
      const result = await groupRequest('user.booking.group.slots', {
        bookingId: payload.bookingId,
        bookingDate: payload.bookingDate,
        participants,
        ...(window.NativeBookingPractice?.active?.()?{participants:participants.map(({memberNote,...participant})=>({...participant,memberNote:''}))}:{}),
      }, options);
      if(sequence===state.rewardQuoteSequence&&state.rewardPreviewValid&&quoteKey===ownerRewardQuoteKey()){
        const preview=result?.ownerRewardPreview;
        if(preview&&typeof preview==='object')state.ownerRewardPreview={quoteKey,friendRewards:Array.isArray(preview.friendRewards)?preview.friendRewards:[],
          activityMinutes:preview.activityMinutes,activityPoints:Array.isArray(preview.activityPoints)?preview.activityPoints:[],
          companionRate:preview.companionRate,companionMinutesByPosition:preview.companionMinutesByPosition};
      }
      updateSelectionSummary();
      return result;
    }

    if (action === 'user.booking.create' || action === 'user.booking.update') {
      if(window.NativeBookingPractice?.active?.())throw clientError('PRACTICE_WRITE_DISABLED','教學模式不會送出真實預約。');
      ensureEditingGroup(payload.bookingId);
      const participants = buildParticipants(payload.items, true);
      const roster = state.companionFriends;
      const result = await groupRequest(action === 'user.booking.create' ? 'user.booking.group.create' : 'user.booking.group.update', {
        ...payload,
        items: undefined,
        participants,
        ...contactPayload(),
      }).catch(error => {
        if (error?.code === 'INVALID_BOOKING_COMPANION' && state.companionFriends === roster) {
          state.companionRequest = null;
          clearCompanionNames();
        }
        throw error;
      });
      if (result?.booking) {
        result.booking.contactPhone = window.BookingContactPhone.format(result.booking.contactPhone || '');
        const groupMeta = {
          serviceRecipientMemberCode:result.booking.serviceRecipientMemberCode,
          serviceRecipientName:result.booking.serviceRecipientName,
          technicianId: result.booking.technicianId,
          technicianName: result.booking.technicianName,
          partySize: result.booking.partySize,
          participants: result.booking.participants || participants,
        };
        state.bookingGroups.set(result.booking.bookingId, groupMeta);
        result.booking = normalizeBookingForMember(result.booking, groupMeta);
        resetGroupSelection();
      }
      return result;
    }

    if (action === 'user.booking.cancel') {
      if(window.NativeBookingPractice?.active?.())throw clientError('PRACTICE_WRITE_DISABLED','教學模式不會取消真實預約。');
      const result = await originalRequest(config, clientType, idToken, action, payload);
      if (result?.booking) result.booking = normalizeBookingForMember(result.booking, state.bookingGroups.get(result.booking.bookingId));
      return result;
    }

    return originalRequest(config, clientType, idToken, action, payload);
  };

  window.addEventListener('booking:selection-changed', (event) => {
    syncPrimaryItems(event?.detail?.items);
    notifyGenderRuleNeeded(0);
    reconcileParticipantTechnicians();
    // A restriction can change even when no technician was previously chosen.
    // Rebuild candidate options after every primary-item update.
    renderParticipantCards();
    updateCardSummaries();
    updateSelectionSummary();
    requiredScroll?.refresh();
  });

  window.addEventListener('booking:member-loaded', (event) => {
    const memberId = String(event?.detail?.profile?.lineUserId || '');
    if (state.historyMemberId && memberId !== state.historyMemberId) {
      state.bookingGroups.clear();
      invalidateDatedTechnicianScope();
    }
    state.historyMemberId = memberId;
    const salutation = String(event?.detail?.profile?.salutation || '').toLowerCase();
    state.memberProfileGender = salutation === 'mr' ? 'male' : salutation === 'ms' ? 'female' : '';
    syncSelfParticipantGender();
    reconcileParticipantTechnicians();
    renderParticipantCards();
    updateSelectionSummary();
  });

  window.addEventListener('member:access-ended', invalidateDatedTechnicianScope);
  window.addEventListener('booking:startup-failed', invalidateDatedTechnicianScope);

  function invalidateDatedTechnicianScope() {
    clearCompanionScope();
    const rewardSummary=document.getElementById('bookingRewardSummary');
    if(rewardSummary){rewardSummary.replaceChildren();rewardSummary.classList.add('hidden');}
    document.querySelectorAll?.('.booking-item-reward')?.forEach(badge=>badge.remove());
    state.rewardPreviewValid=false;
    state.ownerRewardPreview=null;
    state.rewardQuoteSequence++;
    state.datedTechnicians = null;
    if(state.primaryTechnicianIds!==null){
      // A modern roster belongs to one verified member. A subsequent dated
      // response cannot revive named assignments until the new bootstrap.
      state.participantTechnicians=state.participantTechnicians.map(()=>'');
      state.participantOnsite=state.participantOnsite.map(()=>false);
      state.technicians=[];
      state.catalogReady=false;
      const rule = document.getElementById('primaryTechnicianRule');
      if (rule) rule.textContent = '';
      state.firstTechnicianManuallySelected=false;
    }
    if (state.firstTechnicianDefaultId && state.participantTechnicians[0] === state.firstTechnicianDefaultId) {
      state.participantTechnicians[0] = '';
    }
    state.firstTechnicianDefaultId = '';
  }

  window.addEventListener('booking:day-history-loaded', event => {
    const editing = state.editingBookingId ? state.bookingGroups.get(state.editingBookingId) : null;
    state.bookingGroups = new Map(Object.entries(event.detail?.bookingGroups || {}));
    if (editing && !state.bookingGroups.has(state.editingBookingId)) state.bookingGroups.set(state.editingBookingId, editing);
  });

  window.addEventListener('booking:date-technicians-updated', event => {
    const {date,technicianIds,selectedTechnicianIds,primaryOnlyDefault}=event.detail || {};
    if (date !== document.getElementById('bookingDate')?.value) return;
    const wasPending=currentDatedRoster()?.ids===null;
    const selectedIds=new Set(Array.isArray(selectedTechnicianIds)?selectedTechnicianIds:[]);
    // Only the configured primary alone can represent the locked default.
    // Extra explicitly selected staff retain the prior all-named filter.
    const fixedOnly=requiresPrimaryForSelf()&&multiplePrimary()
      ? selectedIds.size===0 || (selectedIds.size===1 && [...selectedIds].every(isDesignatedTechnician))
      : primaryOnlyDefault===true&&selectedIds.size===1&&selectedIds.has(state.primaryTechnicianId);
    state.datedTechnicians=Array.isArray(technicianIds)
      ? {date,ids:new Set(technicianIds),selectedIds,fixedOnly} : technicianIds===null || selectedIds.size ? {date,ids:null,selectedIds,fixedOnly} : null;
    const changed=reconcileParticipantTechnicians();
    const beforeDefault=state.participantTechnicians[0];
    renderParticipantCards();
    updateSelectionSummary();
    if(changed || beforeDefault!==state.participantTechnicians[0] || (wasPending && technicianIds!==null))reloadSlots();
  });

  window.addEventListener('booking:date-selected', () => {
    if (!state.editingBookingId) return;
    state.editingBookingId = '';
    resetGroupSelection();
  });

  window.addEventListener('DOMContentLoaded', () => {
    injectGroupControls();
    document.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!button) return;
      if (button.id === 'cancelEditBookingButton') {
        state.editingBookingId = '';
        resetGroupSelection();
        return;
      }
      if (button.textContent?.trim() !== '修改預約') return;
      if(window.NativeBookingPractice?.active?.())return;
      const bookingId = String(button.closest('.booking-item')?.dataset.bookingId || '');
      if (!bookingId) return;
      state.editingBookingId = bookingId;
      applyBookingGroup(bookingId);
    }, true);
    window.addEventListener('booking:edit-online-blocked', () => {
      state.editingBookingId = '';
      resetGroupSelection();
    });
    window.addEventListener('booking:created', () => {
      state.editingBookingId = '';
      resetGroupSelection();
    });
  });

  async function groupRequest(action, payload = {}, options) {
    // The group form displays all participants; its quote supersedes the
    // single-person base form quote forwarded by app.js.
    const { expectedPrices: baseQuote, ...groupPayload } = payload;
    const pricePayload = state.config?.pricePublishing === true ? window.BookingPricePublishing.payload(state.config,groupPayload,state.services) : payload;
    const isWrite = action === 'user.booking.group.create' || action === 'user.booking.group.update';
    if (isWrite && state.config?.pricePublishing === true) pricePayload.expectedPrices = state.confirmationPrices || [];
    // One transport owns scoped read sharing, write invalidation, uncertain
    // responses and revoked sessions for both single and group bookings.
    return originalRequest(state.config, 'member', state.idToken, action, pricePayload, options);
  }

  function injectGroupControls() {
    const picker = document.querySelector('.service-picker-fieldset');
    const selected = document.querySelector('.selected-service-fieldset');
    if (!picker || !selected || document.getElementById('groupBookingFields')) return;
    state.primaryPicker = picker;
    state.primarySelected = selected;

    const section = document.createElement('fieldset');
    section.id = 'groupBookingFields';
    section.className = 'group-booking-fieldset';
    section.innerHTML = `
      <legend>多人預約</legend>
      <div id="primaryTechnicianRule" class="group-booking-rule" role="note"></div>
      <div id="participantCardList" class="participant-card-list"></div>`;
    picker.insertAdjacentElement('beforebegin', section);
    // The original whole-booking note stays in the DOM only for legacy fallback.
    const legacyNote = document.getElementById('memberNote');
    if (legacyNote?.closest('label')) legacyNote.closest('label').hidden = true;
    renderGroupControls();
    const scroller=section.closest('.booking-selection-modal-body');
    if(scroller)requiredScroll=window.BookingRequiredScroll?.installBookingDialog(scroller,missingScrollFields);
  }

  function missingParticipantFields(card) {
    const index=Number(card.dataset.participantIndex);
    const fields=[];
    const add=(selector,label)=>{
      const element=card.querySelector(selector);
      if(element)fields.push({element,message:`${participantLabel(index)}：${label}`});
    };
    if(!['male','female'].includes(state.participantGenders[index]))
      add('.participant-gender-field','請選擇性別');
    const primary=technicianById(state.primaryTechnicianId);
    if(index===0&&requiresPrimaryForSelf()&&multiplePrimary()&&!hasChosenPrimary()&&hasSelectableTechnician(0)){
      add('.participant-technician-field','請選擇活動專屬技師');
    }else if(!multiplePrimary()&&state.requirePrimaryTechnician&&primary&&technicianEligibleForParticipant(index,primary)&&
       state.participantTechnicians[0] !== state.primaryTechnicianId && index === 0){
      add('.participant-technician-field','請選擇活動專屬技師');
    }else if(hasOnsitePolicy()&&!state.participantTechnicians[index]&&!state.participantOnsite[index]&&
       (hasSelectableTechnician(index)||onsiteOptionAllowed(index))){
      add('.participant-technician-field','請選擇技師');
    }
    const items=index===0?state.primaryItems:extraSelectionsToItems(state.extras[index-1]);
    if(items.length===0&&state.services.some(service=>technicianOffersService(technicianById(state.participantTechnicians[index]),service.serviceId))){
      add('.service-picker-fieldset','請選擇服務項目');
    }
    return fields;
  }

  function activateParticipant(card) {
    const index=Number(card.dataset.participantIndex);
    state.openCardIndex=index;
    for(const sibling of card.parentElement.querySelectorAll('.participant-card'))sibling.open=sibling===card;
  }

  function missingScrollFields() {
    if(!state.catalogReady||!state.services.length) return [];
    const missing=[...document.querySelectorAll('#participantCardList .participant-card')].flatMap(card=>{
      const fields=missingParticipantFields(card);
      if(card.open||!fields.length)return fields;
      const summary=card.querySelector('summary');
      if(!summary)return [];
      return [{
        element:summary,
        reveal:()=>{
          const missing=missingParticipantFields(card)[0];
          if(!missing)return null;
          activateParticipant(card);
          return missing;
        },
      }];
    });
    if (missing.length) return missing;
    // Date is already chosen outside this form. A time is only actionable
    // when at least one actually available slot has been rendered.
    const slots=document.getElementById('slotGrid');
    const field=slots?.closest('.slot-fieldset');
    if (field && slots.querySelector('.slot-button:not([disabled])') &&
        !slots.querySelector('.slot-button[aria-pressed="true"]')) {
      missing.push({element:field,message:'請選擇預約時間'});
    }
    return missing;
  }

  function renderGroupControls() {
    if (!document.getElementById('participantCardList')) return;
    state.partySize = clamp(state.partySize, 1, state.maxPartySize);
    ensureParticipantCount(false);
    reconcileOnsiteChoices();
    renderParticipantCards();
    syncBenefitServiceContext();
  }

  function renderPrimaryRule(eligible, taken) {
    const rule = document.getElementById('primaryTechnicianRule');
    if (!rule) return;
    const primary = technicianById(state.primaryTechnicianId);
    if (state.primaryTechnicianIds!==null) {
      // Use the same options as the first participant, including dated staff,
      // gender, service restrictions and names already assigned to companions.
      const permitted=state.requirePrimaryTechnician ? eligible.filter(tech=>!taken.has(tech.technicianId)) : [];
      rule.className='group-booking-rule';
      if(!state.requirePrimaryTechnician){
        rule.textContent=state.primaryTechnicianIds.length
          ? '你可以選擇其他開放技師。本人須預約活動專屬技師才能使用限定優惠，完成服務且符合活動條件後才計算獎勵。'
          : '請選擇符合資格的技師，依所選服務確認可預約時段。';
      }else if(currentDatedRoster()?.ids===null){
        rule.textContent='正在確認當天的活動專屬技師名單。';
      }else if(!currentDatedRoster() && (multiplePrimary() || hasOnsitePolicy())){
        rule.textContent='請先選擇日期，再確認第一位本人可預約的活動專屬技師。';
      }else if(!permitted.length){
        rule.className='group-booking-rule error';
        rule.textContent='目前沒有符合本次條件的活動專屬技師，請調整日期、技師篩選或服務項目。';
      }else{
        rule.textContent='第一位本人須選擇一位符合本次服務條件的活動專屬技師：'+permitted.map(t=>t.name).join('、')+
          '。其他預約人可以選擇已開放的技師，或依店家設定選擇現場安排。';
      }
      return;
    }
    if (!state.requirePrimaryTechnician) {
      rule.className = 'group-booking-rule';
      const excluded=[window.BusinessContext?.allows?.('points')!==false?'活動專屬技師集點':'',window.BusinessContext?.allows?.('membership')!==false?'會員服務時間':''].filter(Boolean);
      rule.textContent = '目前不必預約活動專屬技師也能成立預約，可選其他開放技師。'+(excluded.length?'未預約活動專屬技師的服務不計入'+excluded.join('與')+'。':'');
      return;
    }
    if (!primary) {
      rule.className = 'group-booking-rule error';
      rule.textContent = '管理端尚未設定可用的活動專屬技師，目前無法送出預約。';
      return;
    }
    rule.className = 'group-booking-rule';
    rule.textContent = `預約成立條件：不論預約幾位，第一位本人必須預約活動專屬技師「${primary.name}」才能成立預約；其他服務對象可選其他技師，或依店家設定選擇現場安排。`;
  }

  function changePartySize(nextSize) {
    // Only add/remove the final participant; never discard another person's selections.
    if (!Number.isInteger(nextSize) || Math.abs(nextSize - state.partySize) !== 1
      || nextSize < 1 || nextSize > state.maxPartySize) return;
    const removedPrimary = nextSize < state.partySize && state.requirePrimaryTechnician && !multiplePrimary() &&
      state.participantTechnicians[nextSize] === state.primaryTechnicianId;
    state.partySize = nextSize;
    ensureParticipantCount(false);
    state.primaryReassignmentNotice = '';
    if (removedPrimary && !state.participantTechnicians.includes(state.primaryTechnicianId)) {
      const primary = technicianById(state.primaryTechnicianId);
      const available = primaryAvailableForDate(primary);
      state.openCardIndex = 0;
      state.participantTechnicians[0] = available ? primary.technicianId : '';
      state.participantOnsite[0] = false;
      const originalCount = countItems(state.primaryItems);
      if (available) {
        const allowed = state.services.filter(service => technicianOffersService(primary, service.serviceId) &&
          !(state.participantGenders[0] === 'female' && primary.gender !== 'female' && requiresFemaleTechnician(service)));
        window.dispatchEvent(new CustomEvent('booking:primary-reassignment', {
          detail: { allowedServiceIds: allowed.map(service => service.serviceId) },
        }));
      }
      state.primaryReassignmentNotice = available
        ? '第一位已改為活動專屬技師。' + (countItems(state.primaryItems) < originalCount
          ? '已移除不符合的服務，請重新選擇。' : '請重新選擇預約時段。')
        : '活動專屬技師目前不可預約，請重新選擇日期。';
      renderParticipantCards();
      reloadSlots();
      const notice = document.querySelector('[data-primary-reassignment-notice]');
      notice?.scrollIntoView({ block: 'center', behavior: 'instant' });
      notice?.focus({ preventScroll: true });
      return;
    }
    state.openCardIndex = nextSize - 1;
    renderParticipantCards();
    scrollToParticipantStart(state.openCardIndex);
    reloadSlots();
  }

  function ensureParticipantCount(initial) {
    const previous = state.participantTechnicians.slice();
    while (state.participantTechnicians.length < state.partySize) state.participantTechnicians.push('');
    if (state.participantTechnicians.length > state.partySize) state.participantTechnicians.length = state.partySize;
    while (state.participantOnsite.length < state.partySize) state.participantOnsite.push(false);
    if (state.participantOnsite.length > state.partySize) state.participantOnsite.length = state.partySize;
    while (state.extras.length < Math.max(0, state.partySize - 1)) state.extras.push([]);
    if (state.extras.length > Math.max(0, state.partySize - 1)) state.extras.length = Math.max(0, state.partySize - 1);
    while (state.participantFriends.length < state.partySize) state.participantFriends.push('');
    if (state.participantFriends.length > state.partySize) state.participantFriends.length = state.partySize;
    if (state.participantFriends.length) state.participantFriends[0]='';
    while (state.participantNotes.length < state.partySize) state.participantNotes.push('');
    if (state.participantNotes.length > state.partySize) state.participantNotes.length = state.partySize;
    while (state.participantGenders.length < state.partySize) state.participantGenders.push('');
    if (state.participantGenders.length > state.partySize) state.participantGenders.length = state.partySize;

    if (initial || !previous.length) state.participantTechnicians[0] = initialTechnicianId();
  }

  function mustSelectParticipantGender(index) {
    return state.partySize > 1 && !['male', 'female'].includes(state.participantGenders[index]);
  }

  function renderParticipantCards() {
    reconcileFixedPrimaryDraftItems();
    applyFirstTechnicianDefault();
    if (requiresPrimaryForSelf() && multiplePrimary()) {
      state.participantOnsite[0]=false;
      const selected=technicianById(state.participantTechnicians[0]);
      if (state.participantTechnicians[0] && currentDatedRoster()?.ids!==null &&
          !technicianEligibleForParticipant(0,selected)) state.participantTechnicians[0]='';
    }else if (requiresPrimaryForSelf()) {
      state.participantOnsite[0] = false;
      const primary = technicianById(state.primaryTechnicianId);
      state.participantTechnicians[0] = primaryAvailableForDate(primary) ? primary.technicianId : '';
      // A previously valid group could have placed the primary on a guest.
      // Only clear that conflicting draft assignment, never another service or
      // the saved booking. The guest must explicitly choose a new option.
      let clearedGuest = false;
      for (let index = 1; index < state.partySize; index++) {
        if (state.participantTechnicians[index] !== state.primaryTechnicianId) continue;
        state.participantTechnicians[index] = '';
        state.participantOnsite[index] = false;
        clearedGuest = true;
      }
      if (clearedGuest) system.showNotice('活動專屬技師已固定給第一位本人，請為原本選擇活動專屬技師的同行人重新選擇技師。', {title:'預約技師條件提醒'});
    }
    reconcileOnsiteChoices();
    const root = document.getElementById('participantCardList');
    if (!root) return;
    state.openCardIndex = clamp(state.openCardIndex, 0, state.partySize - 1);
    requiredScroll?.clear();
    root.replaceChildren();
    for (let index = 0; index < state.partySize; index += 1) {
      const details = document.createElement('details');
      details.className = 'participant-card';
      details.dataset.participantIndex = String(index);
      details.open = state.openCardIndex === index;

      const summary = document.createElement('summary');
      const heading = document.createElement('span');
      heading.className = 'participant-heading';
      const title = document.createElement('strong');
      title.textContent = participantTitle(index);
      const missingItems = document.createElement('small');
      missingItems.className = 'participant-item-warning';
      missingItems.textContent = '還未選擇預約項目';
      missingItems.hidden = true;
      title.appendChild(missingItems);
      const meta = document.createElement('span');
      meta.dataset.participantSummary = String(index);
      heading.append(title, meta);
      const chevron = document.createElement('span');
      chevron.className = 'participant-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = '⌄';
      summary.append(heading, chevron);
      summary.addEventListener('click', (event) => {
        // Keep the active participant open and collapse the others in one synchronous update.
        event.preventDefault();
        if (state.openCardIndex === index) return;
        requiredScroll?.clear();
        activateParticipant(details);
        scrollToParticipantStart(index);
      });
      details.appendChild(summary);

      const body = document.createElement('div');
      body.className = 'participant-card-body';
      if (index > 0) body.appendChild(createCompanionField(index));
      body.appendChild(createParticipantGenderField(index));
      const genderPending = mustSelectParticipantGender(index);
      if (genderPending) {
        const hint = document.createElement('p');
        hint.className = 'slot-hint';
        hint.textContent = '請先選擇此位預約人性別，再選擇技師及服務項目。';
        body.appendChild(hint);
      }
      const technicianField = createTechnicianField(index);
      if (index === 0 && state.primaryReassignmentNotice) {
        const notice = document.createElement('p');
        notice.dataset.primaryReassignmentNotice = '';
        notice.className = 'booking-required-scroll-notice';
        notice.setAttribute('role', 'status');
        notice.tabIndex = -1;
        notice.textContent = state.primaryReassignmentNotice;
        technicianField.classList.add('booking-required-field-outline');
        body.appendChild(notice);
      }
      body.appendChild(technicianField);

      if (index === 0) {
        if (state.primaryPicker) body.appendChild(state.primaryPicker);
        if (state.primarySelected) body.appendChild(state.primarySelected);
      } else {
        body.appendChild(createExtraServicePicker(index));
      }
      for (const fieldset of body.querySelectorAll('.service-picker-fieldset, .selected-service-fieldset')) {
        fieldset.disabled = genderPending;
      }
      body.appendChild(createParticipantNoteField(index));
      details.appendChild(body);
      root.appendChild(details);

      // Show the controls below the last card only, not in each collapsed card.
      if (index === state.partySize - 1) {
        const actions = document.createElement('div');
        actions.className = 'participant-count-actions';
        if (state.partySize < state.maxPartySize) {
          const addButton = document.createElement('button');
          addButton.type = 'button';
          addButton.className = 'button button-outline participant-add-button';
          addButton.textContent = '增加預約人';
          addButton.setAttribute('aria-label', `增加${ordinal(state.partySize + 1)}位預約人`);
          addButton.addEventListener('click', () => changePartySize(state.partySize + 1));
          actions.appendChild(addButton);
        }
        if (state.partySize > 1) {
          const removeButton = document.createElement('button');
          removeButton.type = 'button';
          removeButton.className = 'button button-outline participant-remove-button';
          removeButton.textContent = '移除預約人';
          removeButton.setAttribute('aria-label', `移除${ordinal(state.partySize)}位預約人`);
          removeButton.addEventListener('click', () => changePartySize(state.partySize - 1));
          actions.appendChild(removeButton);
        }
        if (actions.childElementCount) root.appendChild(actions);
      }
    }
    updateCardSummaries();
    updateSelectionSummary();
    const primary = technicianById(state.participantTechnicians[0]);
    const filterKey = JSON.stringify([primary?.technicianId || '', primary?.allowedServiceIds ?? null,
      requiresPrimaryForSelf(), requiresPrimaryForSelf() ? state.participantGenders[0] : null,
      window.BusinessContext?.allows?.('points') === true, isDesignatedTechnician(primary?.technicianId),
      [...(currentDatedRoster()?.ids || [])], currentDatedRoster()?.ids === null,
      ...(multiplePrimary() ? [state.technicians.filter(t=>technicianEligibleForParticipant(0,t)).map(t=>[t.technicianId,t.allowedServiceIds,t.gender])] : [])]);
    if (filterKey !== state.primaryServiceFilterKey) {
      state.primaryServiceFilterKey = filterKey;
      window.dispatchEvent(new Event('booking:primary-service-filter-changed'));
    }
  }

  function scrollToParticipantStart(index) {
    const card = document.querySelector(`#participantCardList .participant-card[data-participant-index="${index}"]`);
    const summary = card?.querySelector('summary');
    if (!card?.open || !summary) return;
    window.requestAnimationFrame(() => {
      if (!card.isConnected || !card.open || state.openCardIndex !== index) return;
      summary.scrollIntoView?.({
        block: 'start',
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth',
      });
    });
  }

  function createParticipantNoteField(index) {
    const label = document.createElement('label');
    label.className = 'participant-note-field';
    const title = document.createElement('span');
    title.textContent = '個別備註（選填）';
    const textarea = document.createElement('textarea');
    textarea.rows = 3;
    textarea.maxLength = 500;
    textarea.dataset.participantNote = String(index);
    textarea.setAttribute('aria-label', `${participantLabel(index)}個別備註`);
    textarea.placeholder = '例如：這位預約人的個別服務需求';
    textarea.value = state.participantNotes[index] || '';
    textarea.addEventListener('input', () => {
      state.participantNotes[index] = textarea.value;
    });
    label.append(title, textarea);
    return label;
  }

  function syncSelfParticipantGender() {
    if (state.memberProfileGender) {
      state.participantGenders[0] = state.memberProfileGender;
      state.profileGenderApplied = true;
    } else {
      if (state.profileGenderApplied) state.participantGenders[0] = '';
      state.profileGenderApplied = false;
    }
  }

  function companionShop(config) {
    return JSON.stringify([config?.business, window.BusinessContext?.slug, window.BusinessContext?.generation]);
  }

  function companionChoices(rows) {
    const choices = new Map(), counts = new Map();
    const context = window.BusinessContext;
    if (context?.slug && (context.allows?.('membership') === false || context.allows?.('booking') === false)) return choices;
    for (const row of Array.isArray(rows) ? rows : []) {
      const name = typeof row?.name === 'string' ? row.name.trim() : '';
      if (!name || typeof row.id !== 'string' || !row.id.trim() || choices.has(row.id)) continue;
      const order = (counts.get(name) || 0) + 1;
      counts.set(name, order);
      const gender = ['female', 'male'].includes(row.gender) ? row.gender : '';
      choices.set(row.id, { name, gender, order });
    }
    // Number collisions in the full authorized list, not the remaining
    // choices for one guest. Never disambiguate with a phone or member code.
    const labels = new Set(['一般同行者']);
    for (const friend of choices.values()) {
      const name = friend.name;
      if (counts.get(name) > 1 || labels.has(name)) {
        do {
          friend.name = name + '（同名 ' + friend.order++ + '）';
        } while (labels.has(friend.name) || counts.has(friend.name));
      }
      labels.add(friend.name);
    }
    return choices;
  }

  function friendFor(index) {
    return state.companionFriends.get(state.participantFriends[index]);
  }

  function participantTitle(index) {
    const friend = friendFor(index);
    return participantLabel(index) + (index === 0 ? '（本人）' : friend ? ' · ' + friend.name : '');
  }

  function unavailableCompanion(index) {
    return Boolean(index > 0 && state.participantFriends[index] && !friendFor(index));
  }

  function participantGenderLabel(index) {
    const gender = unavailableCompanion(index) ? '' : state.participantGenders[index];
    return '預約人性別：' + (gender === 'female' ? '女性' : gender === 'male' ? '男性' : '未設定');
  }

  function refreshConfirmationCompanions() {
    // Only update identity-dependent fields. The confirmed price snapshot
    // must not be recalculated by a background roster read.
    document.getElementById('bookingConfirmSummary')?.querySelectorAll('[data-companion-index]').forEach(card => {
      const index = Number(card.dataset.companionIndex);
      card.querySelector('strong').textContent = participantTitle(index);
      card.querySelector('[data-companion-gender]').textContent = participantGenderLabel(index);
      card.querySelector('[data-companion-technician]').textContent = '預約技師：' + technicianLabel(state.participantTechnicians[index], index);
    });
  }

  function clearCompanionNames(reset = false) {
    if (!state.companionFriends.size && !state.participantFriends.some(Boolean)) return;
    if (reset) {
      state.participantFriends.forEach((id, index) => {
        if (id) state.participantGenders[index] = '';
      });
      state.participantFriends.fill('');
    }
    state.companionFriends.clear();
    state.ownerRewardPreview = null;
    state.rewardQuoteSequence++;
    refreshConfirmationCompanions();
    if (state.partySize > 1) renderParticipantCards();
  }

  function clearCompanionScope() {
    state.companionShop = '';
    state.companionRequest = null;
    clearCompanionNames(true);
  }

  function companionHint() {
    const index = state.participantFriends.findIndex((id, i, ids) => id && (!friendFor(i) || ids.indexOf(id) !== i));
    if (index < 0) return '';
    return state.companionRequest ? '正在更新同行者名單，請稍候。' : participantLabel(index) + '的同行好友已不可選，請重新選擇。';
  }

  function syncSelectedCompanionGenders() {
    let changed=false;
    for(let index=1;index<state.partySize;index++){
      const gender=friendFor(index)?.gender;
      // Unknown/removed friends remain an explicit unavailable selection;
      // a current verified profile supersedes only its own participant draft.
      if(['male','female'].includes(gender) && state.participantGenders[index]!==gender){
        state.participantGenders[index]=gender;
        changed=true;
      }
    }
    return changed;
  }

  function createCompanionField(index) {
    const label = document.createElement('label');
    // This optional identity picker must never be a required gender target.
    label.className = 'participant-friend-field';
    const title = document.createElement('span');
    title.textContent = '同行者';
    const select = document.createElement('select');
    select.dataset.participantFriend = String(index);
    select.setAttribute('aria-label', participantLabel(index) + '同行者');
    const ordinary = document.createElement('option');
    ordinary.value = '';
    ordinary.textContent = '一般同行者';
    select.append(ordinary);
    for (const [id, friend] of state.companionFriends) {
      if (state.participantFriends.some((selected, i) => i !== index && selected === id)) continue;
      const option = document.createElement('option');
      option.value = id;
      option.textContent = friend.name;
      select.append(option);
    }
    if (unavailableCompanion(index)) {
      // A lost link must never become an ordinary guest without confirmation.
      const unavailable = document.createElement('option');
      unavailable.textContent = state.companionRequest ? '正在更新同行者名單…' : '此好友目前不可選，請重新選擇';
      unavailable.hidden = true;
      unavailable.disabled = true;
      unavailable.selected = true;
      select.append(unavailable);
      select.disabled = Boolean(state.companionRequest);
    } else select.value = state.participantFriends[index] || '';
    select.addEventListener('change', () => {
      if (!select.isConnected || select.disabled || !select.selectedOptions.length || select.selectedOptions[0].disabled) return;
      if (state.companionShop && state.companionShop !== companionShop(state.config)) return clearCompanionScope();
      if (select.value && (!state.companionFriends.has(select.value) || state.participantFriends.includes(select.value))) {
        select.value = state.participantFriends[index] || '';
        return;
      }
      const focused = document.activeElement === select;
      state.participantFriends[index] = select.value;
      state.ownerRewardPreview=null;
      state.rewardQuoteSequence++;
      const friend = friendFor(index);
      state.participantGenders[index] = friend?.gender || '';
      reconcileParticipantTechnicians();
      state.openCardIndex = index;
      renderParticipantCards();
      if (focused) document.querySelector(`[data-participant-friend="${index}"]`)?.focus({ preventScroll: true });
      reloadSlots();
    });
    label.append(title, select);
    if (!state.companionFriends.size || select.options.length === 1) return label;
    const hint = document.createElement('small');
    hint.textContent = state.primaryTechnicianId
      ? '本人完成活動專屬技師服務後，才依本人的會員階級與同行好友實際完成的合格服務，計算好友同行加贈時數。'
      : '本店未設定活動專屬技師，本次不提供好友同行加贈時數。';
    label.append(hint);
    return label;
  }

  function createParticipantGenderField(index) {
    const profileLocked = index === 0 && Boolean(state.memberProfileGender) || index > 0 && Boolean(friendFor(index)?.gender);
    const unavailable = unavailableCompanion(index);
    const wrap = document.createElement('label');
    wrap.className = 'participant-gender-field';
    const title = document.createElement('span');
    title.textContent = '此位預約人性別（必選）';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${participantLabel(index)}性別`);
    select.required = true;
    select.disabled = profileLocked || unavailable;
    for (const [value, label] of [['','請選擇性別'], ['male','男性'], ['female','女性']]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }
    select.value = unavailable ? '' : state.participantGenders[index] || '';
    select.addEventListener('change', () => {
      state.participantGenders[index] = select.value;
      const cleared = reconcileParticipantTechnicians();
      state.openCardIndex = index;
      renderParticipantCards();
      if (cleared) updateSelectionSummary();
      reloadSlots();
    });
    wrap.append(title,select);
    if (profileLocked) {
      const note = document.createElement('small');
      note.className = 'participant-gender-profile-notice';
      note.textContent = index === 0 ? '依會員稱謂帶入，如需更改請先更新會員資料。' : '依好友會員資料帶入。';
      wrap.append(note);
    }
    return wrap;
  }

  function participantServices(index) {
    const items = index === 0 ? state.primaryItems : extraSelectionsToItems(state.extras[index - 1]);
    return items.map((item) => state.services.find((svc) => svc.serviceId === item.serviceId)).filter(Boolean);
  }

  function requiresFemaleTechnician(service) {
    if (!service) return false;
    if (typeof service.femaleRequiresFemaleTechnician === 'boolean') return service.femaleRequiresFemaleTechnician;
    // A cached client may be using an older API during deployment. An explicit
    // item false must never inherit a former category policy.
    return state.serviceTypeRules.get(serviceTypeKey(serviceTypeOf(service))) === true;
  }

  function hasFemaleGenderRule(index) {
    return participantServices(index).some(requiresFemaleTechnician);
  }

  function onsiteFemaleForParticipant(index) {
    return state.participantGenders[index] === 'female' && hasFemaleGenderRule(index);
  }

  const requiresPrimaryForSelf = () => state.requirePrimaryTechnician && Boolean(state.primaryTechnicianId);
  const multiplePrimary = () => Array.isArray(state.primaryTechnicianIds)&&state.primaryTechnicianIds.length>1;
  const isDesignatedTechnician = id => state.primaryTechnicianIds!==null
    ? state.primaryTechnicianIds.includes(id) : Boolean(id)&&id===state.primaryTechnicianId;
  function primaryAvailableForDate(technician) {
    if (!technician?.isActive) return false;
    const roster = currentDatedRoster();
    if(multiplePrimary())return roster?.ids?.has(technician.technicianId)===true;
    return roster ? roster.ids?.has(technician.technicianId) === true : !hasOnsitePolicy();
  }
  function primaryTechnicianOffers(serviceId) {
    if(requiresPrimaryForSelf()&&multiplePrimary()){
      const selected=state.participantTechnicians[0];
      const service=state.services.find(item=>item.serviceId===serviceId);
      return state.technicians.some(t=>(!selected||t.technicianId===selected)&&
        technicianEligibleForParticipant(0,t)&&technicianOffersService(t,serviceId)&&
        !(state.participantGenders[0]==='female'&&t.gender!=='female'&&requiresFemaleTechnician(service)));
    }
    const technician = technicianById(requiresPrimaryForSelf()
      ? state.primaryTechnicianId : state.participantTechnicians[0]);
    if (requiresPrimaryForSelf()) {
      if (!technician) return false;
      const service = state.services.find(item => item.serviceId === serviceId);
      if (state.participantGenders[0] === 'female' && technician.gender !== 'female' &&
          requiresFemaleTechnician(service)) return false;
    }
    return technicianOffersService(technician, serviceId);
  }
  function incompatibleFixedPrimaryItem(items) {
    if (!requiresPrimaryForSelf() || multiplePrimary() || !technicianById(state.primaryTechnicianId) ||
        !['male','female'].includes(state.participantGenders[0])) return false;
    return items.some(item => state.services.some(service => service.serviceId === item.serviceId) &&
      !primaryTechnicianOffers(item.serviceId));
  }

  // Keep the first person's technician fixed when a verified gender or an
  // allowed-service list changes. Use the existing draft-only reconciliation
  // event; never alter an existing persisted reservation or another guest.
  function reconcileFixedPrimaryDraftItems() {
    if (!state.catalogReady || !incompatibleFixedPrimaryItem(state.primaryItems)) return;
    const allowed = state.services.filter(service => service.isActive !== false && primaryTechnicianOffers(service.serviceId));
    const ids = new Set(allowed.map(service => service.serviceId));
    let remaining = state.primaryItems.filter(item => ids.has(item.serviceId));
    if (!remaining.some(item => allowed.some(service => service.serviceId === item.serviceId && !service.requiresCompanionService))) remaining = [];
    state.primaryItems = remaining;
    window.dispatchEvent(new CustomEvent('booking:primary-reassignment', {detail:{allowedServiceIds:[...ids]}}));
    system.showNotice('本人已固定活動專屬技師，已移除不符合資格的服務項目，請重新確認預約內容與時段。', {title:'預約項目條件提醒'});
  }

  const activeDateStaffFilter = () => !state.editingBookingId && Boolean(currentDatedRoster()?.selectedIds?.size);
  const allNamedDateStaffFilter = () => activeDateStaffFilter()&&!currentDatedRoster()?.fixedOnly;
  const hasOnsitePolicy = () => activeDateStaffFilter() || typeof state.allowMemberOnsiteFemale === 'boolean' ||
    typeof state.allowMemberOnsiteGeneral === 'boolean';
  const onsiteMode = index => onsiteFemaleForParticipant(index) ? 'female' : 'general';
  // Cached legacy transports without onsite policy retain their existing default.
  const initialTechnicianId = () => !multiplePrimary() && !hasOnsitePolicy() && state.requirePrimaryTechnician &&
    technicianById(state.primaryTechnicianId) ? state.primaryTechnicianId : '';
  function applyFirstTechnicianDefault() {
    if (multiplePrimary() || state.editingBookingId || !state.requirePrimaryTechnician || state.firstTechnicianManuallySelected ||
        state.participantTechnicians[0] || state.participantOnsite[0] || !currentDatedRoster()?.ids) return;
    const primary=technicianById(state.primaryTechnicianId);
    if (!primary || state.participantTechnicians.includes(primary.technicianId) ||
        !technicianEligibleForParticipant(0,primary)) return;
    // An explicit service allowlist must offer at least one active item
    // before automatically committing a technician to the empty first card.
    if (Array.isArray(primary.allowedServiceIds) &&
        !state.services.some(service=>service.isActive!==false && technicianOffersService(primary,service.serviceId))) return;
    state.firstTechnicianDefaultId = primary.technicianId;
    state.participantTechnicians[0] = primary.technicianId;
  }
  const hasChosenPrimary = () => {
    if(multiplePrimary()){
      const chosen=technicianById(state.participantTechnicians[0]);
      return Boolean(chosen)&&isDesignatedTechnician(chosen.technicianId)&&technicianEligibleForParticipant(0,chosen);
    }
    const primary = technicianById(state.primaryTechnicianId);
    return Boolean(primary) && state.participantTechnicians[0]===primary.technicianId &&
      (currentDatedRoster()?.ids===null || technicianEligibleForParticipant(0,primary));
  };
  const needsPrimaryBeforeOnsite = () => state.requirePrimaryTechnician && !hasChosenPrimary();
  const restrictedGuestOnsiteAllowed = index => !state.memberTechnicianRestricted ||
    (index>0 && state.partySize>1 && (state.requirePrimaryTechnician||state.memberPrimaryOptional) &&
      isDesignatedTechnician(state.participantTechnicians[0]) && hasChosenPrimary());
  // An explicit male companion selection may become incompatible when a
  // female-only item is added. Permit only that narrower, merchant-enabled
  // onsite mode even with multiple checked names; never add unchecked names.
  function filteredFemaleGuestFallback(index, switching = false) {
    return index > 0 && requiresPrimaryForSelf() && hasChosenPrimary() &&
      (multiplePrimary()?activeDateStaffFilter():currentDatedRoster()?.selectedIds?.has(state.primaryTechnicianId) === true) &&
      state.allowMemberOnsiteFemale === true && onsiteFemaleForParticipant(index) &&
      (switching || state.participantOnsite[index] === 'female');
  }
  function onsiteOptionAllowed(index, switching = false) {
    if ((index === 0 && requiresPrimaryForSelf()) ||
        (allNamedDateStaffFilter() && !filteredFemaleGuestFallback(index,switching)) ||
        !restrictedGuestOnsiteAllowed(index)) return false;
    if (!hasOnsitePolicy()) return !multiplePrimary();
    if (needsPrimaryBeforeOnsite() || (!multiplePrimary() && state.requirePrimaryTechnician && state.participantTechnicians[index]===state.primaryTechnicianId)) return false;
    const gender = state.participantGenders[index];
    if (gender !== 'male' && gender !== 'female') return false;
    const selectedServices = participantServices(index);
    if (!selectedServices.length) {
      // The guards above already protect the primary assignment. Let other
      // guests choose general onsite early when a compatible item exists.
      // buildParticipants still requires all items before any slot or write.
      return state.allowMemberOnsiteGeneral === true &&
        state.services.some(service => service.isActive !== false &&
          (gender !== 'female' || !requiresFemaleTechnician(service)));
    }
    return (onsiteMode(index) === 'female' ? state.allowMemberOnsiteFemale : state.allowMemberOnsiteGeneral) === true;
  }
  function onsiteChoicePending(index) {
    if (allNamedDateStaffFilter() || !restrictedGuestOnsiteAllowed(index)) return false;
    const gender = state.participantGenders[index];
    const selectedServices = participantServices(index);
    const services = selectedServices.length ? selectedServices : state.services;
    const femaleEligible = state.allowMemberOnsiteFemale === true && gender !== 'male' &&
      services.some(requiresFemaleTechnician);
    const generalEligible = state.allowMemberOnsiteGeneral === true &&
      (gender !== 'female' ? services.length > 0 :
        (selectedServices.length ? !selectedServices.some(requiresFemaleTechnician)
          : services.some(service => !requiresFemaleTechnician(service))));
    return (femaleEligible || generalEligible) &&
      ((gender !== 'male' && gender !== 'female') || !selectedServices.length);
  }
  const otherAssignments = index => new Set(state.participantTechnicians.filter((id,i) => id && i !== index));
  function hasSelectableTechnician(index) {
    const taken = otherAssignments(index);
    return state.technicians.some(tech => !taken.has(tech.technicianId) && technicianEligibleForParticipant(index, tech));
  }
  function reconcileOnsiteChoices() {
    if (!hasOnsitePolicy()) return;
    for (let index=0;index<state.partySize;index++) {
      const selected = state.participantOnsite[index];
      if (!selected) continue;
      const mode = onsiteMode(index);
      if (!onsiteOptionAllowed(index) || state.participantTechnicians[index]) {
        state.participantOnsite[index] = false;
      } else if (selected === 'general' && mode === 'female') {
        // An explicit general choice can narrow to female only. Do not
        // broaden a female-only choice back to general without consent.
        state.participantOnsite[index] = 'female';
      } else if (selected !== mode) {
        state.participantOnsite[index] = false;
      }
    }
  }
  function missingTechnicianHint() {
    if (currentDatedRoster()?.ids===null) return '正在確認當天的技師名單，請稍候或重新整理。';
    if (!hasOnsitePolicy()&&!multiplePrimary()) return '';
    reconcileOnsiteChoices();
    for (let index=0;index<state.partySize;index++) {
      if (state.participantTechnicians[index] || state.participantOnsite[index]) continue;
      if (!onsiteOptionAllowed(index) && !hasSelectableTechnician(index)) return onsiteFemaleForParticipant(index)
        ? `${participantLabel(index)}沒有可服務的女性技師，無法預約。`
        : `${participantLabel(index)}沒有可服務的技師，無法預約。`;
      return `請選擇${participantLabel(index)}的技師。`;
    }
    return '';
  }

  function technicianOffersService(technician, serviceId) {
    // Null/missing means unrestricted; an explicit empty list means none.
    return !Array.isArray(technician?.allowedServiceIds) || technician.allowedServiceIds.includes(serviceId);
  }

  function currentDatedRoster() {
    if (!state.datedTechnicians) return null;
    const date=document.getElementById('bookingDate')?.value;
    return date && state.datedTechnicians?.date===date ? state.datedTechnicians : null;
  }

  function technicianEligibleForParticipant(index, technician) {
    if (!technician?.isActive) return false;
    if(state.primaryTechnicianIds!==null&&!technicianById(technician.technicianId))return false;
    if (index === 0 && requiresPrimaryForSelf() && (!isDesignatedTechnician(technician.technicianId) ||
        !primaryAvailableForDate(technician))) return false;
    const roster=currentDatedRoster();
    if (roster && !roster.ids?.has(technician.technicianId)) return false;
    const implicitSelf=index===0&&requiresPrimaryForSelf()&&multiplePrimary()&&
      ![...(roster?.selectedIds||[])].some(isDesignatedTechnician);
    if (activeDateStaffFilter() && !roster.selectedIds.has(technician.technicianId) && !implicitSelf) return false;
    if(index>0&&requiresPrimaryForSelf()&&multiplePrimary()){
      // Only the first participant receives implicit alternatives. Guests
      // choose explicitly checked staff or an independently allowed onsite mode.
      if(!state.editingBookingId&&!roster?.selectedIds?.has(technician.technicianId)) return false;
      if(isDesignatedTechnician(technician.technicianId)&&!hasChosenPrimary())return false;
    }
    const services = participantServices(index);
    if (services.some((svc) => !technicianOffersService(technician, svc.serviceId))) return false;
    if (hasFemaleGenderRule(index) && state.participantGenders[index] === 'female' && technician.gender !== 'female') return false;
    return true;
  }

  function notifyGenderRuleNeeded(index) {
    if (!hasFemaleGenderRule(index) || state.participantGenders[index]) return;
    system.showNotice('此預約項目有限制：女性預約人必須由女性技師服務。請先選擇這位預約人的性別，系統就會顯示符合資格的技師。', {title:'預約項目性別限制'});
  }

  function reconcileParticipantTechnicians(onsiteFallbackIndex = -1) {
    reconcileFixedPrimaryDraftItems();
    let changed = false;
    let genderRestricted = false;
    let switchedOnsite = false;
    for (let index = 0; index < state.partySize; index += 1) {
      const selected = state.participantTechnicians[index];
      if (!selected) continue;
      const technician = technicianById(selected);
      if ((!technician&&!multiplePrimary()) || currentDatedRoster()?.ids===null || technicianEligibleForParticipant(index, technician)) continue;
      const femaleMismatch = Boolean(technician) && hasFemaleGenderRule(index) && state.participantGenders[index] === 'female' && technician.gender !== 'female';
      genderRestricted ||= femaleMismatch;
      state.participantTechnicians[index] = '';
      // Only the affected companion may switch to the narrower, explicitly enabled mode.
      // The normal slot/submit validation still checks legitimate female staff capacity.
      if (index > 0 && index === onsiteFallbackIndex && femaleMismatch && state.allowMemberOnsiteFemale === true && onsiteOptionAllowed(index,true)) {
        state.participantOnsite[index] = 'female';
        switchedOnsite = true;
      }
      changed = true;
    }
    if (changed) system.showNotice(switchedOnsite
      ? '此位預約人已改為現場安排女技師，仍須確認可預約時段。'
      : genderRestricted
      ? '此預約項目限制女性顧客須由女性技師服務，原先選擇的技師已移除。以下僅顯示符合性別及項目資格的技師，請重新選擇。'
      : '原選擇的技師無法服務目前的預約項目，已移除不符合資格的技師。請改選清單中的技師。',
      {title:'預約技師條件提醒'});
    return changed;
  }

  function createTechnicianField(index) {
    const wrap = document.createElement('label');
    wrap.className = 'participant-technician-field';
    const text = document.createElement('span');
    text.textContent = '預約技師';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${participantLabel(index)}預約技師`);

    const locked = index === 0 && requiresPrimaryForSelf() && !multiplePrimary();
    select.disabled = locked || mustSelectParticipantGender(index);
    const canOnsite=onsiteOptionAllowed(index);
    if (hasOnsitePolicy() || locked || (index===0&&requiresPrimaryForSelf()&&multiplePrimary())) {
      const placeholder=document.createElement('option');
      placeholder.value='';placeholder.disabled=!state.participantTechnicians[index] && !state.participantOnsite[index];
      // Keep eligible choices visible; a missing party member gender locks the control.
      if (currentDatedRoster()?.ids === null) placeholder.textContent = '正在確認當天技師名單';
      else if (locked) placeholder.textContent = '活動專屬技師目前無法預約';
      else if (canOnsite || hasSelectableTechnician(index)) placeholder.textContent = '請選擇技師';
      else if (needsPrimaryBeforeOnsite()) placeholder.textContent = '請先選擇活動專屬技師';
      else if (onsiteChoicePending(index)) placeholder.textContent = '現場安排選項待確認';
      else placeholder.textContent = '無法預約';
      select.append(placeholder);
    }
    if (canOnsite) {
      const onsite=document.createElement('option');
      onsite.value=hasOnsitePolicy()?'onsite':'';
      onsite.textContent=onsiteFemaleForParticipant(index)?'現場安排女技師':'現場安排';
      select.append(onsite);
    }

    const selectedElsewhere = otherAssignments(index);
    const eligible = state.technicians.filter((technician) => technicianEligibleForParticipant(index, technician));
    if (index === 0) renderPrimaryRule(eligible, selectedElsewhere);
    // Only promote available choices for the member, after the normal
    // date/assignment, primary, gender and service checks. Never auto-assign.
    const favorites = new Set(index === 0 && !locked && !state.editingBookingId && currentDatedRoster()?.ids
      ? eligible.filter(t => t.preferred === true && !selectedElsewhere.has(t.technicianId))
      : []);
    let preferredGroup, otherGroup;
    if (favorites.size) {
      preferredGroup = document.createElement('optgroup');
      preferredGroup.label = '常預約技師';
      select.append(preferredGroup);
      if (favorites.size < eligible.length) {
        otherGroup = document.createElement('optgroup');
        otherGroup.label = '其他技師';
        select.append(otherGroup);
      }
    }
    eligible.forEach((technician) => {
      const option = document.createElement('option');
      option.value = technician.technicianId;
      option.textContent = namedTechnicianLabel(technician);
      option.disabled = selectedElsewhere.has(technician.technicianId) || (index > 0 && requiresPrimaryForSelf() && !multiplePrimary() && technician.technicianId === state.primaryTechnicianId);
      const target = favorites.has(technician) ? preferredGroup : otherGroup || select;
      target.appendChild(option);
    });
    select.value = state.participantTechnicians[index] ||
      (hasOnsitePolicy() && state.participantOnsite[index] && canOnsite ? 'onsite' : '');
    if (!select.value && currentDatedRoster()?.ids!==null) state.participantTechnicians[index] = '';
    if (onsiteFemaleForParticipant(index)) {
      const note = document.createElement('small');
      note.textContent = canOnsite
        ? '可指定符合資格的女技師，或選擇「現場安排女技師」由店家於現場確認服務人員。'
        : hasSelectableTechnician(index) ? '請指定有空的女性技師。' : '目前沒有可服務的女性技師，無法預約。';
      wrap.appendChild(note);
    }
    select.addEventListener('change', () => {
      if (locked || mustSelectParticipantGender(index)) return;
      if (index === 0) {
        state.primaryReassignmentNotice = '';
        state.firstTechnicianManuallySelected = true;
        state.firstTechnicianDefaultId = '';
      }
      state.participantOnsite[index]=select.value==='onsite' && canOnsite ? onsiteMode(index) : false;
      state.participantTechnicians[index] = state.participantOnsite[index]?'':String(select.value || '');
      // An edit can restore the old ticket before the target inventory is ready.
      if (index === 0 && !isDesignatedTechnician(state.participantTechnicians[0])) window.BookingBenefits?.clearSelection?.(true);
      state.openCardIndex = index;
      renderParticipantCards();
      reloadSlots();
    });
    wrap.prepend(text);
    if (select.parentElement !== wrap) wrap.insertBefore(select, wrap.children[1] || null);
    return wrap;
  }

  function createExtraServicePicker(index) {
    const extraIndex = index - 1;
    const selections = Array.isArray(state.extras[extraIndex]) ? state.extras[extraIndex] : [];
    const fragment = document.createDocumentFragment();

    const picker = document.createElement('fieldset');
    picker.className = 'service-picker-fieldset';
    const pickerLegend = document.createElement('legend');
    pickerLegend.textContent = '可選預約項目';
    const choices = document.createElement('div');
    choices.className = 'service-picker';

    const technician = technicianById(state.participantTechnicians[index]);
    const eligibleServices = state.services.filter((service) => technicianOffersService(technician, service.serviceId));
    const selectedIds = new Set(selections.map((selection) => selection.serviceId));
    const availableServices = eligibleServices.filter((service) => !selectedIds.has(service.serviceId));
    if (availableServices.length) {
      appendServiceCategoryGroups(
        choices,
        availableServices,
        (service) => service,
        (service) => createExtraServiceChoiceRow(index, extraIndex, selections, service),
        'service-picker',
        true,
      );
    } else if (eligibleServices.length) {
      choices.appendChild(createCompactEmptyState('可選項目已全部加入目前選擇'));
    }

    window.BookingServiceCategoryPicker?.enhance(choices, index);

    const pickerEmpty = document.createElement('div');
    pickerEmpty.className = `empty-state compact${eligibleServices.length ? ' hidden' : ''}`;
    const pickerEmptyText = document.createElement('strong');
    pickerEmptyText.textContent = technician && state.services.length
      ? '此技師目前沒有可預約的項目' : '目前沒有開放的預約項目';
    pickerEmpty.appendChild(pickerEmptyText);
    picker.append(pickerLegend, choices, pickerEmpty);

    const selectedFieldset = document.createElement('fieldset');
    selectedFieldset.className = 'selected-service-fieldset';
    const selectedLegend = document.createElement('legend');
    selectedLegend.textContent = '目前選擇';
    const selectedList = document.createElement('div');
    selectedList.className = 'selected-service-list';

    const selectedEntries = selections
      .map((selection) => ({
        selection,
        service: state.services.find((item) => item.serviceId === selection.serviceId) || null,
      }))
      .filter((entry) => entry.service);
    if (selectedEntries.length) {
      appendServiceCategoryGroups(
        selectedList,
        selectedEntries,
        (entry) => entry.service,
        (entry) => createExtraSelectedServiceRow(index, extraIndex, selections, entry),
        'selected-service-list',
      );
    }

    const selectedEmpty = document.createElement('div');
    selectedEmpty.className = `empty-state compact${selectedEntries.length ? ' hidden' : ''}`;
    const selectedEmptyTitle = document.createElement('strong');
    selectedEmptyTitle.textContent = '尚未選擇預約項目';
    const selectedEmptyHint = document.createElement('span');
    selectedEmptyHint.textContent = '請從上方可選項目加入。';
    selectedEmpty.append(selectedEmptyTitle, selectedEmptyHint);
    selectedFieldset.append(selectedLegend, selectedList, selectedEmpty);

    fragment.append(picker, selectedFieldset);
    return fragment;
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

    const configuredTypeOrder = typeof state === 'object' ? state.serviceTypeOrder : [];
    const sortTypes = window.BookingServicePriceSort?.sortGroupsByType;
    const visibleGroups = typeof sortTypes === 'function'
      ? sortTypes(Array.from(groups.values()), configuredTypeOrder)
      : Array.from(groups.values());
    for (const group of visibleGroups) {
      const section = document.createElement('section');
      const colorSlot = window.BookingServiceTypeColor.slot(group.label);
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

  function createExtraServiceChoiceRow(index, extraIndex, selections, service) {
    const row = document.createElement('article');
    row.className = 'service-choice';

    const main = document.createElement('div');
    main.className = 'service-choice-main';
    const text = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = service.title;
    const meta = document.createElement('small');
    meta.textContent = `服務 ${Number(service.durationMinutes || 0)} 分鐘 · ${formatServiceMoney(service.priceAmount)}${service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
    text.append(title, meta);
    const rewardBadge = participantBookingItemReward(index,service);
    if (rewardBadge) text.append(rewardBadge);
    main.appendChild(text);

    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'service-add-button';
    addButton.textContent = '增加';
    addButton.setAttribute('aria-label', `${participantLabel(index)}增加 ${service.title}`);
    addButton.addEventListener('click', (event) => {
      if (mustSelectParticipantGender(index) || !technicianOffersService(technicianById(state.participantTechnicians[index]), service.serviceId)) return;
      if (!confirmExtraServiceSelection(service, selections)) return;
      const restoreFocus = event.detail === 0 && document.activeElement === addButton;
      clearParticipantFormMessage();
      selections.push({ selectionId: crypto.randomUUID(), serviceId: service.serviceId });
      state.extras[extraIndex] = selections;
      state.openCardIndex = index;
      notifyGenderRuleNeeded(index);
      reconcileParticipantTechnicians(index);
      renderParticipantCards();
      updateSelectionSummary();
      const picker = document.querySelector(`#participantCardList > .participant-card[data-participant-index="${index}"] .service-picker-fieldset`);
      window.BookingServiceCategoryPicker?.scrollToStart?.(picker, restoreFocus);
      reloadSlots();
    });

    row.append(main, addButton);
    return row;
  }

  function createExtraSelectedServiceRow(index, extraIndex, selections, entry) {
    const { selection, service } = entry;
    const row = document.createElement('article');
    row.className = 'selected-service-item';

    const text = document.createElement('div');
    text.className = 'selected-service-main';
    const title = document.createElement('strong');
    title.textContent = service.title;
    const meta = document.createElement('small');
    meta.textContent = `服務 ${Number(service.durationMinutes || 0)} 分鐘 · ${formatServiceMoney(service.priceAmount)}${service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
    text.append(title, meta);
    const rewardBadge = participantBookingItemReward(index,service);
    if (rewardBadge) text.append(rewardBadge);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'selected-service-remove';
    removeButton.textContent = '移除';
    removeButton.setAttribute('aria-label', `${participantLabel(index)}移除 ${service.title}`);
    removeButton.addEventListener('click', () => {
      const selectionIndex = selections.findIndex((item) => item.selectionId === selection.selectionId);
      if (selectionIndex < 0) return;
      const remainingServices = selections
        .filter((_, currentIndex) => currentIndex !== selectionIndex)
        .map((item) => state.services.find((candidate) => candidate.serviceId === item.serviceId))
        .filter(Boolean);
      if (remainingServices.some((item) => item.requiresCompanionService)
          && !remainingServices.some((item) => !item.requiresCompanionService)) {
        system.showNotice('加購項目不能單獨保留，請先移除加購項目再移除最後一個一般項目。', { title: '加購項目提醒' });
        return;
      }
      selections.splice(selectionIndex, 1);
      clearParticipantFormMessage();
      state.extras[extraIndex] = selections;
      state.openCardIndex = index;
      notifyGenderRuleNeeded(index);
      reconcileParticipantTechnicians();
      renderParticipantCards();
      updateSelectionSummary();
      reloadSlots();
    });

    row.append(text, removeButton);
    return row;
  }

  function createCompactEmptyState(titleText) {
    const empty = document.createElement('div');
    empty.className = 'empty-state compact';
    const title = document.createElement('strong');
    title.textContent = titleText;
    empty.appendChild(title);
    return empty;
  }

  function confirmExtraServiceSelection(service, selections) {
    const existingServices = selections
      .map((selection) => state.services.find((item) => item.serviceId === selection.serviceId))
      .filter(Boolean);
    if (service.requiresCompanionService && !existingServices.some((item) => !item.requiresCompanionService)) {
      system.showNotice(`${service.title} 是加購項目，請先選擇一個一般項目後再加入。`, { title: '加購項目提醒' });
      return false;
    }
    const duplicateCount = selections.filter((selection) => selection.serviceId === service.serviceId).length;
    if (duplicateCount >= 2) {
      showParticipantFormMessage(`${service.title} 已加入兩次，無法再重複加入。`, 'error');
      return false;
    }

    const warnings = [];
    if (duplicateCount > 0) warnings.push(`${service.title} 已有選擇。`);
    const serviceType = serviceTypeOf(service);
    if (serviceType) {
      const sameTypeRows = selections
        .map((selection) => state.services.find((item) => item.serviceId === selection.serviceId))
        .filter((item) => item && serviceTypeKey(serviceTypeOf(item)) === serviceTypeKey(serviceType));
      if (sameTypeRows.length) {
        const names = [...new Set(sameTypeRows.map((item) => item.title))].join('、');
        warnings.push(`目前已選擇相同類型「${serviceType}」的項目：${names}。`);
      }
    }
    if (warnings.length && !window.confirm(`${warnings.join('\n')}\n\n仍要加入這個預約項目嗎？`)) return false;
    return true;
  }

  function showParticipantFormMessage(message, type) {
    const node = document.getElementById('formMessage');
    if (!node) return;
    node.textContent = message;
    node.className = `form-message ${type || ''}`;
  }

  function clearParticipantFormMessage() {
    const node = document.getElementById('formMessage');
    if (!node) return;
    node.textContent = '';
    node.className = 'form-message hidden';
  }

  function extraSelectionsToItems(selections) {
    const counts = new Map();
    for (const selection of Array.isArray(selections) ? selections : []) {
      const serviceId = String(selection?.serviceId || '');
      if (!serviceId) continue;
      counts.set(serviceId, (counts.get(serviceId) || 0) + 1);
    }
    return [...counts.entries()].map(([serviceId, quantity]) => ({ serviceId, quantity }));
  }

  function participantSelections(participant) {
    return (Array.isArray(participant?.items) ? participant.items : []).flatMap((item) => {
      const serviceId = String(item?.serviceId || '');
      if (!serviceId) return [];
      const quantity = Math.max(1, Math.min(2, Math.trunc(Number(item?.quantity || 1))));
      return Array.from({ length: quantity }, () => ({ selectionId: crypto.randomUUID(), serviceId }));
    });
  }

  function updateCardSummaries() {
    const hasSelectedItems = state.primaryItems.length > 0
      || state.extras.some((selections) => Array.isArray(selections) && selections.length > 0);
    document.querySelectorAll('[data-participant-summary]').forEach((node) => {
      const index = Number(node.dataset.participantSummary || 0);
      const tech = technicianLabel(state.participantTechnicians[index], index);
      const count = index === 0 ? countItems(state.primaryItems) : (state.extras[index - 1]?.length || 0);
      const amount = participantMetrics(index).amount;
      node.textContent = `${count ? `已選 ${count} 項` : '尚未選項目'} · 金額 ${formatMoney(amount)} · ${tech}`;
      const warning = node.parentElement?.querySelector('.participant-item-warning');
      if (warning) warning.hidden = !(state.partySize > 1 && hasSelectedItems && count === 0);
    });
  }

  function syncPrimaryItems(items) {
    state.primaryItems = (Array.isArray(items) ? items : [])
      .filter((item) => item.serviceId !== STORE_SERVICE_ID)
      .map((item) => ({ serviceId: item.serviceId, quantity: Number(item.quantity || 1) }));
  }

  function validateCompanionItems(items, label, strict) {
    const services = (Array.isArray(items) ? items : [])
      .map((item) => state.services.find((service) => service.serviceId === item.serviceId))
      .filter(Boolean);
    if (services.some((service) => service.requiresCompanionService)
        && !services.some((service) => !service.requiresCompanionService)) {
      const message = `${label}只有加購項目；加購項目必須搭配至少一個一般項目。`;
      if (strict) throw clientError('BOOKING_ADD_ON_REQUIRES_COMPANION', message);
      system.showNotice(message, { title: '加購項目提醒' });
      return false;
    }
    return true;
  }

  function missingGenderEligibilityHint() {
    for (let index = 0; index < state.partySize; index += 1) {
      if (!['male','female'].includes(state.participantGenders[index])) {
        return `${participantLabel(index)}尚未選擇性別。`;
      }
    }
    return '';
  }

  function missingItemsHint() {
    const invalid = companionHint();
    if (invalid) return invalid;
    if (state.partySize === 1 && !state.primaryItems.length) return '請先選擇至少一個預約項目。';
    const missingExtra = state.extras.slice(0, state.partySize - 1)
      .some((selections) => extraSelectionsToItems(selections).length === 0);
    if (state.partySize > 1 && (!state.primaryItems.length || missingExtra)) {
      return '請先為所有預約者選擇預約項目，再查看可預約時間。';
    }
    const missingGender = missingGenderEligibilityHint();
    if (missingGender) return missingGender;
    if (incompatibleFixedPrimaryItem(state.primaryItems)) return '這項服務與目前選擇的活動專屬技師不適用，請改選其他服務項目。';
    if (state.requirePrimaryTechnician && multiplePrimary()) {
      if (!hasSelectableTechnician(0) && !hasChosenPrimary()) return '目前沒有符合本次條件的活動專屬技師。';
      if (!hasChosenPrimary()) return '請先選擇活動專屬技師，再查看可預約時間。';
    }else if (state.requirePrimaryTechnician) {
      if (!state.primaryTechnicianId || !technicianById(state.primaryTechnicianId)) {
        return '管理端尚未設定可用的活動專屬技師，請聯繫店家。';
      }
      if (state.participantTechnicians[0] !== state.primaryTechnicianId) {
        return '請先選擇活動專屬技師，再查看可預約時間。';
      }
    }
    return missingTechnicianHint();
  }

  function buildParticipants(primaryItems, strict = false) {
    syncPrimaryItems(primaryItems);
    const invalid = companionHint();
    if (invalid) {
      if (strict) throw clientError('INVALID_BOOKING_COMPANION', invalid);
      return null;
    }

    if (!state.primaryItems.length) {
      if (strict) throw clientError('INVALID_BOOKING_ITEMS', '第一位預約尚未選擇預約項目。');
      return null;
    }
    if (!validateCompanionItems(state.primaryItems, participantLabel(0), strict)) return null;
    const missingGender = missingGenderEligibilityHint();
    if (missingGender) {
      if (strict) throw clientError('BOOKING_GENDER_SELECTION_REQUIRED',missingGender);
      return null;
    }
    ensureParticipantCount(false);
    syncSelfParticipantGender();
    if (incompatibleFixedPrimaryItem(state.primaryItems)) {
      if (strict) throw clientError('BOOKING_TECHNICIAN_UNAVAILABLE','這項服務與目前選擇的活動專屬技師不適用，請改選其他服務項目。');
      return null;
    }
    if (state.requirePrimaryTechnician && (multiplePrimary()? !hasChosenPrimary() : (!state.primaryTechnicianId || state.participantTechnicians[0] !== state.primaryTechnicianId))) {
      if (strict) throw clientError('BOOKING_PRIMARY_TECHNICIAN_REQUIRED', '第一位本人須預約活動專屬技師，才能成立預約。');
      return null;
    }
    const missingTechnician=missingTechnicianHint();
    if (missingTechnician) {
      if (strict) throw clientError('BOOKING_ONSITE_UNAVAILABLE',missingTechnician);
      return null;
    }
    const selectedTechs = state.participantTechnicians.filter(Boolean);
    if(multiplePrimary() && state.participantTechnicians.some((id,index)=>id&&!technicianEligibleForParticipant(index,technicianById(id)))) {
      if(strict)throw clientError('BOOKING_TECHNICIAN_UNAVAILABLE','請重新選擇符合資格的技師。');
      return null;
    }
    if (activeDateStaffFilter() && ((allNamedDateStaffFilter() && state.participantTechnicians.some((id,index) => !id && !(filteredFemaleGuestFallback(index) && onsiteOptionAllowed(index)))) ||
        state.participantTechnicians.some((id,index) => id&&!technicianEligibleForParticipant(index, technicianById(id))))) {
      if (strict) throw clientError('BOOKING_TECHNICIAN_UNAVAILABLE','請重新選擇符合篩選條件的技師。');
      return null;
    }
    if (new Set(selectedTechs).size !== selectedTechs.length) {
      if (strict) throw clientError('DUPLICATE_PARTICIPANT_TECHNICIAN', '同一位技師不能同時安排給兩位預約人。');
      return null;
    }

    const participants = [{
      technicianId: state.participantTechnicians[0] || null,
      gender: state.participantGenders[0] || '',
      items: state.primaryItems,
      memberNote: String(state.participantNotes[0] || '').trim(),
      ...(strict ? {friendMemberId:null} : {}),
    }];
    for (let index = 0; index < state.extras.length; index += 1) {
      const items = extraSelectionsToItems(state.extras[index]);
      if (!items.length) {
        if (strict) throw clientError('INVALID_BOOKING_ITEMS', `${participantLabel(index + 1)}尚未選擇預約項目。`);
        return null;
      }
      if (!validateCompanionItems(items, participantLabel(index + 1), strict)) return null;
      const friendId = state.participantFriends[index + 1] || null;
      participants.push({
        // Slot queries need service/gender/technician only; a member identity
        // belongs to the actual write, not the availability payload/cache key.
        ...(strict ? {friendMemberId:friendId} : {}),
        technicianId: state.participantTechnicians[index + 1] || null,
        gender: state.participantGenders[index + 1] || '',
        items,
        memberNote: String(state.participantNotes[index + 1] || '').trim(),
      });
    }
    return participants;
  }

  function ensureEditingGroup(bookingId) {
    const id = String(bookingId || state.editingBookingId || '');
    if (!id || id === state.editingBookingId) return;
    state.editingBookingId = id;
    applyBookingGroup(id);
  }

  function applyBookingGroup(bookingId) {
    const group = state.bookingGroups.get(bookingId);
    if (!group) return;
    state.partySize = clamp(Number(group.partySize || 1), 1, state.maxPartySize);
    const participants = Array.isArray(group.participants) ? group.participants : [];
    state.participantTechnicians = participants.map((participant) => String(participant.technicianId || ''));
    state.participantGenders = participants.map((participant) => String(participant.gender || ''));
    state.participantFriends = participants.map(participant => String(participant.friendMemberId || ''));
    state.participantNotes = participants.map((participant) => String(participant.memberNote || ''));
    state.primaryItems = Array.isArray(participants[0]?.items)
      ? participants[0].items.map((item) => ({ serviceId: item.serviceId, quantity: Number(item.quantity || 1) }))
      : [];
    state.extras = participants.slice(1).map((participant) => participantSelections(participant));
    state.participantOnsite = participants.map(() => false);
    ensureParticipantCount(false);
    syncSelfParticipantGender();
    const companionGenderChanged=syncSelectedCompanionGenders();
    state.participantOnsite = participants.map((participant,index) =>
      participant.technicianId ? false : onsiteMode(index));
    if(companionGenderChanged)reconcileParticipantTechnicians();
    state.openCardIndex = 0;
    renderGroupControls();
  }

  function resetGroupSelection() {
    state.firstTechnicianManuallySelected = false;
    state.firstTechnicianDefaultId = '';
    state.partySize = 1;
    state.primaryReassignmentNotice = '';
    state.primaryItems = [];
    state.extras = [];
    state.participantTechnicians = [initialTechnicianId()];
    state.participantOnsite = [false];
    state.participantNotes = [''];
    state.participantFriends = [''];
    state.participantGenders = [''];
    syncSelfParticipantGender();
    state.openCardIndex = 0;
    renderGroupControls();
  }

  function normalizeBookingForMember(booking, group) {
    if (!booking || !group) return booking;
    const store = Array.isArray(booking.items) ? booking.items.find((item) => item.serviceId === STORE_SERVICE_ID) : null;
    const participantOneItems = Array.isArray(group.participants?.[0]?.items) ? group.participants[0].items : [];
    return {
      ...booking,
      contactPhone: window.BookingContactPhone.format(booking.contactPhone || ''),
      isDelegatedBooking:group.isDelegatedBooking===true || booking.isDelegatedBooking===true,
      serviceRecipientMemberCode:group.serviceRecipientMemberCode||booking.serviceRecipientMemberCode||'',
      serviceRecipientName:group.serviceRecipientName||booking.serviceRecipientName||'',
      partySize: Number(group.partySize || 1),
      technicianId: group.technicianId || '',
      technicianName: group.technicianName || '',
      participants: group.participants || [],
      items: [...participantOneItems, ...(store ? [store] : [])],
    };
  }

  function contactPayload() {
    // Member contact is sourced only from the authenticated profile.
    return { contactSource: 'member' };
  }

  function updateSelectionSummary() {
    // Called after primary and each additional participant edit: keep
    // ticket amount eligibility in sync with the entire current reservation.
    syncBenefitServiceContext();
    const root = document.getElementById('selectionSummary');
    if (!root) return;
    renderBookingRewardSummary();
    if (!state.primaryItems.length) {
      root.replaceChildren();
      root.classList.add('hidden');
      root.classList.remove('group-selection-summary');
      return;
    }
    const metrics = [];
    for (let index = 0; index < state.partySize; index += 1) metrics.push(participantMetrics(index));
    const overallMinutes = metrics.reduce((max, item) => Math.max(max, item.totalMinutes), 0);
    const overallAmount = metrics.reduce((sum, item) => sum + item.amount, 0);
    const minimumDate = String(document.getElementById('bookingDate')?.min || '');
    const maximumDate = String(document.getElementById('bookingDate')?.max || '');

    root.replaceChildren();
    root.classList.remove('hidden');
    root.classList.add('group-selection-summary');
    metrics.forEach((metric, index) => {
      const block = document.createElement('div');
      block.className = 'group-selection-participant';
      const heading = document.createElement('strong');
      heading.textContent = participantLabel(index);
      const services = document.createElement('p');
      services.textContent = `服務項目：${metric.labels.join('、') || '尚未選擇'}`;
      const duration = document.createElement('p');
      duration.textContent = metric.totalMinutes
        ? `總時間：${metric.totalMinutes}分鐘（含${state.storeServiceName} ${state.storeServiceMinutes} 分鐘）`
        : '總時間：尚未計算';
      const amount = document.createElement('p');
      amount.textContent = `金額：${formatMoney(metric.amount)}`;
      const technician = document.createElement('p');
      technician.textContent = `預約技師：${technicianLabel(state.participantTechnicians[index], index)}`;
      const gender = document.createElement('p');
      gender.textContent = participantGenderLabel(index);
      block.append(heading, gender, services, duration, amount, technician);
      root.appendChild(block);
    });

    const totals = document.createElement('div');
    totals.className = 'group-selection-totals';
    const duration = document.createElement('strong');
    duration.textContent = `總服務時間：${overallMinutes}分鐘`;
    const durationNote = document.createElement('span');
    durationNote.textContent = '（以各預約人最長總時間計）';
    duration.appendChild(durationNote);
    const amount = document.createElement('p');
    amount.dataset.bookingTotal = formatMoney(overallAmount);
    amount.textContent = `總金額：${amount.dataset.bookingTotal}`;
    totals.append(duration, amount);
    if (minimumDate) {
      const earliest = document.createElement('p');
      earliest.textContent = `最早可預約 ${system.formatDate(minimumDate)}`;
      totals.appendChild(earliest);
    }
    if (maximumDate) {
      const latest = document.createElement('p');
      latest.textContent = `最遠可預約 ${system.formatDate(maximumDate)}`;
      totals.appendChild(latest);
    }
    root.appendChild(totals);
    window.BookingBenefits?.renderSummary?.(root);
  }

  function participantMetrics(index) {
    const items = participantItems(index);
    let serviceMinutes = 0;
    let amount = 0;
    const labels = [];
    items.forEach((item) => {
      const service = state.services.find((candidate) => candidate.serviceId === item.serviceId);
      if (!service) return;
      const quantity = Math.max(1, Number(item.quantity || 1));
      const duration = Number(service.durationMinutes || 0);
      serviceMinutes += duration * quantity;
      amount += Number(service.priceAmount || 0) * quantity;
      labels.push(`${service.title}（${duration}分鐘）${quantity > 1 ? `×${quantity}` : ''}`);
    });
    return {
      labels,
      amount,
      totalMinutes: items.length ? serviceMinutes + state.storeServiceMinutes : 0,
    };
  }

  function participantItems(index) {
    if (index === 0) return state.primaryItems;
    return extraSelectionsToItems(state.extras[index - 1]);
  }

  function storedParticipantAmount(participant) {
    return (Array.isArray(participant?.items) ? participant.items : []).reduce((sum, item) => {
      const subtotal = Number(item?.subtotalAmount);
      if (Number.isFinite(subtotal)) return sum + subtotal;
      return sum + (Number(item?.unitPriceAmount || 0) * Math.max(1, Number(item?.quantity || 1)));
    }, 0);
  }

  function renderConfirmation() {
    if (state.config?.pricePublishing === true) state.confirmationPrices = window.BookingPricePublishing.payload(state.config,{items:[...state.primaryItems,...state.extras.flatMap(extraSelectionsToItems)]},state.services).expectedPrices;
    const root = document.getElementById('bookingConfirmSummary');
    if (!root) return false;

    const metrics = [];
    for (let index = 0; index < state.partySize; index += 1) metrics.push(participantMetrics(index));
    if (!metrics.length || metrics.some((metric) => !metric.labels.length)) return false;

    const box = document.createElement('div');
    box.className = 'group-confirm-summary booking-detailed-confirmation';
    box.dataset.groupConfirm = 'true';

    const heading = document.createElement('strong');
    heading.textContent = `本次預約 ${state.partySize} 位`;
    box.appendChild(heading);

    const bookingDate = String(document.getElementById('bookingDate')?.value || '');
    const selectedButton = document.querySelector('#slotGrid .slot-button.selected');
    const selectedSlot = selectedButton?.dataset.confirmTime || selectedButton?.textContent?.trim() || '';
    if (bookingDate || selectedSlot) {
      const time = document.createElement('p');
      time.className = 'booking-confirm-time';
      time.textContent = [bookingDate ? system.formatDate(bookingDate) : '', selectedSlot].filter(Boolean).join(' ');
      box.appendChild(time);
    }

    metrics.forEach((metric, index) => {
      const card = document.createElement('div');
      card.className = 'group-confirm-participant';

      const title = document.createElement('strong');
      title.textContent = participantTitle(index);
      const items = document.createElement('p');
      items.textContent = `預約項目：${metric.labels.join('、')}`;
      const technician = document.createElement('p');
      technician.textContent = `預約技師：${technicianLabel(state.participantTechnicians[index], index)}`;
      const gender = document.createElement('p');
      gender.textContent = participantGenderLabel(index);
      if (index > 0) {
        card.dataset.companionIndex = String(index);
        gender.dataset.companionGender = '';
        technician.dataset.companionTechnician = '';
      }
      const duration = document.createElement('p');
      duration.textContent = `個別總時間：${metric.totalMinutes} 分鐘${state.storeServiceMinutes > 0 ? `（含${state.storeServiceName} ${state.storeServiceMinutes} 分鐘）` : ''}`;
      const amount = document.createElement('p');
      amount.textContent = `個別金額：${formatMoney(metric.amount)}`;

      const note = document.createElement('p');
      note.textContent = `個別備註：${String(state.participantNotes[index] || '').trim() || '未填寫'}`;
      card.append(title, items, gender, technician, duration, amount, note);
      box.appendChild(card);
    });

    const overallMinutes = metrics.reduce((max, item) => Math.max(max, item.totalMinutes), 0);
    const overallAmount = metrics.reduce((sum, item) => sum + item.amount, 0);
    const totals = document.createElement('div');
    totals.className = 'group-confirm-participant booking-confirm-overall';
    const duration = document.createElement('strong');
    duration.textContent = `整體總服務時間：${overallMinutes} 分鐘`;
    const durationNote = document.createElement('p');
    durationNote.textContent = '以所有預約人中最長的個別總時間計算。';
    const amount = document.createElement('p');
    amount.textContent = `預約總金額：${formatMoney(overallAmount)}`;
    totals.append(duration, durationNote, amount);
    box.appendChild(totals);

    root.replaceChildren(box);
    return true;
  }

  function renderBookingHistoryCard(node, booking) {
    if (!node || !booking) return;
    const group = state.bookingGroups.get(String(booking.bookingId || ''));
    const participants = Array.isArray(booking.participants) && booking.participants.length
      ? booking.participants
      : Array.isArray(group?.participants) ? group.participants : [];
    if (!participants.length) return;
    const storeItem = Array.isArray(booking.items) ? booking.items.find((item) => item?.serviceId === STORE_SERVICE_ID) : null;
    const historicalStoreName = String(storeItem?.storeServiceName || '店內服務');
    const historicalStoreMinutes = storeItem
      ? Number(storeItem.unitDurationMinutes || DEFAULT_STORE_SERVICE_MINUTES) * Math.max(1, Number(storeItem.quantity || 1))
      : 0;

    const box = document.createElement('div');
    box.dataset.groupHistory = 'true';
    box.className = 'group-history-summary';
    const head = document.createElement('strong');
    head.textContent = `${participants.length} 位預約`;
    box.appendChild(head);

    participants.forEach((participant, index) => {
      const card = document.createElement('div');
      card.className = 'group-history-participant';
      const title = document.createElement('strong');
      title.textContent = participantLabel(index) + (index>0 && participant.friendName ? ' · ' + participant.friendName : '');

      const items = Array.isArray(participant?.items) ? participant.items : [];
      const itemLine = document.createElement('p');
      itemLine.textContent = `項目：${items.map((item) => {
        const name = String(item?.serviceTitle || '預約項目');
        const minutes = Number(item?.unitDurationMinutes || 0);
        const quantity = Math.max(1, Number(item?.quantity || 1));
        return `${name}${minutes > 0 ? `（${minutes}分鐘）` : ''}${quantity > 1 ? `×${quantity}` : ''}`;
      }).join('、') || '—'}`;

      const serviceMinutes = items.reduce((sum, item) => (
        sum + Number(item?.unitDurationMinutes || 0) * Math.max(1, Number(item?.quantity || 1))
      ), 0);
      const duration = document.createElement('p');
      duration.textContent = `總時間：${serviceMinutes + historicalStoreMinutes} 分鐘${historicalStoreMinutes > 0 ? `（含${historicalStoreName} ${historicalStoreMinutes} 分鐘）` : ''}`;

      const amount = document.createElement('p');
      amount.textContent = `金額：${formatMoney(storedParticipantAmount(participant))}`;
      const tech = document.createElement('p');
      tech.textContent = `技師：${participant.technicianName || (onsiteFemaleForItems(participant.gender, items) ? '現場安排女技師' : '現場安排')}`;
      const note = document.createElement('p');
      note.textContent = `個別備註：${String(participant.memberNote || '').trim() || '未填寫'}`;
      card.append(title, itemLine, duration, amount, tech, note);
      box.appendChild(card);
    });

    const top = node.querySelector(':scope > .booking-item-top');
    if (top) top.insertAdjacentElement('afterend', box);
    else node.prepend(box);
  }

  const practiceDraftKeys=['partySize','primaryItems','extras','participantTechnicians','participantGenders','participantFriends','participantNotes','participantOnsite','firstTechnicianManuallySelected','firstTechnicianDefaultId','primaryReassignmentNotice','profileGenderApplied','openCardIndex','editingBookingId','confirmationPrices'];
  window.BookingGroupUI = Object.freeze({
    capturePracticeDraft:()=>state.editingBookingId||state.partySize!==1||state.primaryItems.length||state.extras.some(items=>items.length)||state.participantNotes.some(Boolean)||state.participantFriends.some(Boolean)||state.firstTechnicianManuallySelected?null:Object.fromEntries(practiceDraftKeys.map(key=>[key,state[key]===undefined?undefined:JSON.parse(JSON.stringify(state[key]))])),
    restorePracticeDraft:(draft,restore)=>{if(restore&&draft){Object.assign(state,draft);renderGroupControls();}else resetGroupSelection();},
    validatePracticeDraft:items=>buildParticipants(items,true),
    // Read-only guidance; the existing controls remain the only way to change a draft.
    practiceGuide:()=>{
      for(let index=0;index<state.partySize;index++){
        const technicianRequired=hasOnsitePolicy()||multiplePrimary()||(index===0&&requiresPrimaryForSelf());
        if(!['male','female'].includes(state.participantGenders[index]))return {index,field:'gender'};
        if(technicianRequired&&!state.participantTechnicians[index]&&!state.participantOnsite[index]){
          const field='technician';
          if(currentDatedRoster()?.ids===null)return {index,field,status:'loading',reason:'正在確認當天的技師名單，請稍候或重新整理。'};
          const namedAvailable=hasSelectableTechnician(index),onsiteAvailable=onsiteOptionAllowed(index);
          if(namedAvailable||onsiteAvailable)return {index,field,status:'available',namedAvailable,onsiteAvailable};
          if(onsiteChoicePending(index)&&!needsPrimaryBeforeOnsite())return {index,field,status:'pending',reason:'現場安排選項待確認。若原畫面可選擇服務，請先選擇適用服務，再確認技師。'};
          return {index,field,status:'unavailable',reason:onsiteFemaleForParticipant(index)?'沒有可服務的女性技師，無法預約。':'沒有可服務的技師，無法預約。'};
        }
        if(!(index===0?state.primaryItems.length:state.extras[index-1]?.length))return {index,field:'service'};
      }
      return null;
    },
    preparePracticeEdit:bookingId=>{if(window.NativeBookingPractice?.valid?.()){state.editingBookingId=String(bookingId);applyBookingGroup(state.editingBookingId);}},
    missingItemsHint,
    refreshRequiredFields: () => requiredScroll?.refresh(),
    unavailableFemaleHint: () => state.allowMemberOnsiteFemale===false &&
      state.participantTechnicians.some((id,index)=>id && onsiteFemaleForParticipant(index))
      ? '這一天沒有符合本次預約條件的可用時段，無法預約。' : '',
    renderSelectionSummary: updateSelectionSummary,
    renderConfirmation,
    renderBookingHistoryCard,
    renderControls: renderGroupControls,
    partySize: () => state.partySize,
    primaryTechnicianSelected: () => Boolean(state.participantTechnicians[0]),
    // Only the owner's verified designation qualifies for booking offers.
    skipsBenefitReview: () => currentDatedRoster()?.ids === null || !hasChosenPrimary(),
    benefitReviewPending: () => currentDatedRoster()?.ids === null && isDesignatedTechnician(state.participantTechnicians[0]),
    primaryTechnicianOffers,
    bookingItemRewardEligible,
    notesSnapshot: () => state.participantNotes.slice(0, state.partySize),
    friendsSnapshot: () => state.participantFriends.slice(0, state.partySize),
    gendersSnapshot: () => state.participantGenders.slice(0, state.partySize),
    primaryMemberNote: () => String(state.participantNotes[0] || '').trim(),
  });
  window.addEventListener('business:features-changed', () => {
    if (state.companionShop && state.companionShop !== companionShop(state.config)) {
      clearCompanionScope();
    } else if (window.BusinessContext?.allows?.('membership') === false || window.BusinessContext?.allows?.('booking') === false) {
      state.companionRequest = null;
      clearCompanionNames();
    }
    // Only the legacy text includes feature-dependent exclusions.
    if (state.primaryTechnicianIds === null) renderPrimaryRule();
    state.ownerRewardPreview=null;
    state.rewardQuoteSequence++;
    if(state.catalogReady) renderParticipantCards();
  });

  function syncBenefitServiceContext() {
    // A refreshed catalog may drop a guest item while the draft still retains its id.
    const amounts = new Map();
    for (const service of state.services) {
      if (service.isActive !== false) amounts.set(String(service.serviceId), Number(service.priceAmount || 0));
    }
    const quantities = new Map();
    const include = (serviceId, quantity) => {
      const id = String(serviceId || '').trim();
      const count = Number(quantity);
      if (!id || id === STORE_SERVICE_ID || !amounts.has(id) || !Number.isSafeInteger(count) || count < 1) return;
      quantities.set(id, (quantities.get(id) || 0) + count);
    };
    // Keep the unscoped total for pricing. A guest can never substitute for the owner.
    const scope = benefitTechnicianId();
    if (!scope || state.participantTechnicians[0] === scope) {
      for (const item of state.primaryItems) include(item?.serviceId, item?.quantity || 1);
    }
    for (let index = 1; !scope && index < state.partySize; index += 1) {
      for (const selection of state.extras[index - 1] || []) include(selection?.serviceId, 1);
    }
    const context = [...quantities].map(([serviceId, quantity]) => ({
      serviceId,
      amount: Math.max(0, amounts.get(serviceId) || 0) * quantity,
    }));
    // The fixed service belongs to the whole booking, outside the participant picker.
    if (!scope && context.length && Number.isSafeInteger(state.storeServicePrice) && state.storeServicePrice >= 0)
      context.push({serviceId: STORE_SERVICE_ID, amount: state.storeServicePrice});
    window.BookingBenefits?.setServiceContext?.(context, state.partySize);
  }

  // A second designated participant must not expand the ticket subtotal.
  function benefitTechnicianId() {
    const owner = state.participantTechnicians[0];
    return state.primaryTechnicianIds?.includes(owner) ? owner : state.primaryTechnicianId;
  }

  function participantServiceNames(index) {
    return participantMetrics(index).labels;
  }

  function serviceTypeOf(service) {
    const configuredType = String(service?.serviceType || service?.service_type || '').trim();
    if (configuredType) return configuredType;
    const description = String(service?.description || '');
    return description.startsWith(TYPE_PREFIX) ? description.slice(TYPE_PREFIX.length).trim() : '';
  }

  function serviceTypeKey(value) {
    return String(value || '').trim().toLocaleLowerCase('zh-Hant-TW');
  }

  function bookingItemRewardEligible(index, serviceId) {
    if (!state.catalogReady || !state.rewardPreviewValid || state.participantOnsite[index] || !document.getElementById('bookingDate')?.value ||
        currentDatedRoster()?.ids === null || (index > 0 && !friendFor(index))) return false;
    const id = state.participantTechnicians[index];
    const technician = technicianById(id);
    const service = state.services.find(item => item.serviceId === serviceId);
    if (!service || !isDesignatedTechnician(id) || !technicianEligibleForParticipant(index,technician) ||
        !technicianOffersService(technician,serviceId)) return false;
    // A restricted item with unknown gender is not yet a confirmed match.
    if (requiresFemaleTechnician(service) &&
        (!['male','female'].includes(state.participantGenders[index]) ||
         (state.participantGenders[index] === 'female' && technician.gender !== 'female'))) return false;
    return true;
  }

  function participantBookingItemReward(index, service) {
    return window.BookingSystem?.createBookingItemReward?.(service,state.serviceTypeRewards,
      bookingItemRewardEligible(index,service.serviceId),document.getElementById('bookingDate')?.value);
  }

  // This draft identity contains no companion member identifiers. It only
  // scopes the owner's verified quote to the current date and service selection.
  function ownerRewardQuoteKey() {
    return JSON.stringify([document.getElementById('bookingDate')?.value||'',state.editingBookingId||'',
      Array.from({length:state.partySize},(_,index)=>[
        state.participantTechnicians[index]||'',state.participantGenders[index]||'',state.participantOnsite[index]||false,
        participantItems(index).map(item=>[item.serviceId,Number(item.quantity||1)]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))
      ])]);
  }

  function eligibleOwnerRewardPreview(){
    if(!state.rewardPreviewValid || !state.ownerRewardPreview || state.ownerRewardPreview.quoteKey!==ownerRewardQuoteKey() ||
       window.BusinessContext?.allows?.('membership')!==true || window.BusinessContext?.allows?.('booking')!==true ||
       !state.primaryItems.some(item=>bookingItemRewardEligible(0,item.serviceId)))return null;
    return state.ownerRewardPreview;
  }
  function eligibleOwnerFriendRewardGroups(){
    return (eligibleOwnerRewardPreview()?.friendRewards||[])
      .filter(row=>Number.isSafeInteger(row?.minutes)&&row.minutes>0&&Array.isArray(row.names)&&row.names.length&&
        row.names.every(name=>typeof name==='string'&&name.trim()!==''))
      .map(row=>({minutes:row.minutes,names:[...row.names]}));
  }

  function eligibleCompanionRewardMinutes(){
    const preview=eligibleOwnerRewardPreview(),rate=preview?.companionRate,quoted=preview?.companionMinutesByPosition;
    if(!Number.isSafeInteger(rate)||rate<=0||rate>100||!Array.isArray(quoted)||quoted.length!==state.partySize-1)return 0;
    let total=0;const used=new Set();
    for(let index=1;index<state.partySize;index++){
      const id=state.participantFriends[index],friend=friendFor(index);
      if(!id)continue;
      if(!friend||used.has(id))return 0;
      used.add(id);
      const minutes=quoted[index-1];
      if(!Number.isSafeInteger(minutes)||minutes<0)return 0;
      total+=minutes;
    }
    return Math.floor(total*rate/100);
  }

  function renderBookingRewardSummary() {
    const summary = document.getElementById('bookingRewardSummary');
    if (!summary) return;
    const date = document.getElementById('bookingDate')?.value;
    const rows = [];
    for(let index=0;state.primaryItems.length && index<state.partySize;index++){
      const items=participantItems(index).filter(item=>bookingItemRewardEligible(index,item.serviceId)).map(item=>({
        service:state.services.find(service=>service.serviceId===item.serviceId),quantity:Number(item.quantity || 1)
      }));
      const points=window.BookingSystem?.bookingPointsPreview?.(items,state.serviceTypeRewards,true,date) || [];
      if(!points.length)continue;
      const name=index===0?'本人':friendFor(index)?.name;
      if(!name)continue;
      rows.push({name,points});
    }
    const friendGroups=eligibleOwnerFriendRewardGroups();
    const companionMinutes=eligibleCompanionRewardMinutes();
    const ownerPreview=window.BusinessContext?.allows?.('calendar')===true?eligibleOwnerRewardPreview():null;
    const activityMinutes=Number.isSafeInteger(ownerPreview?.activityMinutes)&&ownerPreview.activityMinutes>0?ownerPreview.activityMinutes:0;
    const activityPoints=window.BusinessContext?.allows?.('points')===true?(ownerPreview?.activityPoints||[]).filter(row=>
      Number.isSafeInteger(row?.points)&&row.points>0&&typeof row.pointCardTitle==='string'&&row.pointCardTitle.trim()):[];
    summary.replaceChildren();
    const hasRewards=rows.length||friendGroups.length||activityMinutes||activityPoints.length||companionMinutes;
    summary.classList.toggle('hidden',!hasRewards);
    if(!hasRewards)return;
    const title=document.createElement('strong');
    title.textContent='本次預約可獲得獎勵';
    const content=document.createElement('div');
    content.className='booking-reward-recipients';
    for(const row of rows){
      const block=document.createElement('div');
      block.className='booking-reward-recipient';
      const name=document.createElement('b');
      name.textContent=row.name;
      block.append(name);
      for(const reward of row.points){
        const line=document.createElement('span');
        line.className='booking-item-reward';
        line.textContent=`${reward.pointCardTitle} +${reward.points} 點`;
        block.append(line);
      }
      content.append(block);
    }
    const note=document.createElement('small');
    note.textContent=rows.length?'同類服務合併計點。預計獲得，依完成服務當時資格發放。':'預計獲得，依完成服務當時資格發放。';
    summary.append(title);
    if(rows.length)summary.append(content);
    if(activityMinutes||activityPoints.length){
      const box=document.createElement('div');
      box.className='booking-reward-friends booking-reward-activity';
      if(activityMinutes){
        const line=document.createElement('strong');
        line.textContent=`會員活動服務時數 +${activityMinutes} 分鐘`;
        box.append(line);
      }
      for(const reward of activityPoints){
        const line=document.createElement('strong');
        line.textContent=`會員活動額外獎勵：${reward.pointCardTitle} +${reward.points} 點`;
        box.append(line);
      }
      summary.append(box);
    }
    if(friendGroups.length){
      const box=document.createElement('div');
      box.className='booking-reward-friends';
      const heading=document.createElement('b');
      heading.textContent='回饋好友時數';
      box.append(heading);
      for(const group of friendGroups){
        const line=document.createElement('strong');
        line.textContent=`每人 +${group.minutes} 分鐘`;
        const names=document.createElement('span');
        names.textContent=`（${group.names.join('、')}）`;
        box.append(line,names);
      }
      summary.append(box);
    }
    if(companionMinutes>0){
      const box=document.createElement('div');
      box.className='booking-reward-friends';
      const line=document.createElement('strong');
      line.textContent=`好友同行加贈時數 +${companionMinutes} 分鐘（本人）`;
      box.append(line);summary.append(box);
    }
    summary.append(note);
  }

  function formatServiceMoney(value) {
    const amount = Number(value || 0);
    return `NT$${Number.isFinite(amount) ? Math.max(0, Math.trunc(amount)).toLocaleString('zh-Hant-TW') : '0'}`;
  }

  function formatMoney(value) {
    return `NT ${Number(value || 0).toLocaleString('zh-Hant-TW')}`;
  }

  function participantLabel(index) {
    return `${ordinal(index + 1)}位預約`;
  }

  function ordinal(value) {
    const names = ['第一', '第二', '第三', '第四', '第五', '第六', '第七', '第八', '第九', '第十'];
    return names[value - 1] || `第 ${value} `;
  }

  function onsiteFemaleForItems(gender, items) {
    return gender === 'female' && (Array.isArray(items) ? items : []).some((item) => {
      const service = state.services.find((entry) => entry.serviceId === item.serviceId);
      return requiresFemaleTechnician(service);
    });
  }

  function technicianLabel(id, participantIndex = -1) {
    if (!id) {
      if (participantIndex >= 0 && hasOnsitePolicy() && !state.participantOnsite[participantIndex]) return '尚未選擇技師';
      return participantIndex >= 0 && onsiteFemaleForParticipant(participantIndex) ? '現場安排女技師' : '現場安排';
    }
    const tech = technicianById(id);
    if (!tech) return '現場安排';
    return namedTechnicianLabel(tech);
  }

  function namedTechnicianLabel(technician) {
    const gender = technician.gender === 'male' ? '（男）' : technician.gender === 'female' ? '（女）' : '';
    const primary = isDesignatedTechnician(technician.technicianId)
      ? '（活動專屬技師）' : '';
    return `${technician.name}${gender}${primary}`;
  }

  function technicianById(id) {
    return state.technicians.find((item) => item.technicianId === id) || null;
  }

  function countItems(items) {
    return (Array.isArray(items) ? items : []).reduce((sum, item) => sum + Math.max(1, Number(item.quantity || 1)), 0);
  }

  function reloadSlots() {
    const date = document.getElementById('bookingDate');
    if (date?.value) date.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function clientError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
  }
})();
