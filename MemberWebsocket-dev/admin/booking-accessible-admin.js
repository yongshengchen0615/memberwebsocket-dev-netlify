(() => {
  'use strict';
  const state = { submissions: [], records: [], filter: 'pending', selected: null, busy: false, generation: 0, options: null };
  let recordsGeneration = 0, queueGeneration = 0, modeEpoch = 0, verifyBeforeWrite = false;
  let requiredScroll = null;
  const el = id => document.getElementById(id);
  async function request(action, payload = {}) {
    const session = window.MemberSystem?.getSession?.('admin');
    if (!session) throw new Error('管理端登入已失效，請重新登入。');
    const quote = session.config?.pricePublishing === true &&
      (!window.NativeAdminWorkbench || action === 'admin.booking.receipt.register');
    return window.MemberSystem.request(session.config, 'admin', session.idToken, action, quote
      ? window.BookingPricePublishing.payload(session.config,payload,(state.options?.services || []).map(s=>({serviceId:s.id,priceAmount:s.price_amount,priceVersion:s.price_version}))) : payload);
  }
  function message(text, error = false) {
    const target = el('accessibleAdminMessage');
    if (!target) return;
    target.textContent = text;
    target.classList.toggle('error', error);
  }
  function syncQueueMode() {
    const panel = el('bookingAdminQueuePanel');
    const queue = el('accessibleAdminQueue');
    if (!panel || !queue) return;
    queue.classList.toggle('hidden', panel.getAttribute('data-queue-mode') !== 'accessible');
  }
  function ensureQueue() {
    const panel = el('bookingAdminQueuePanel');
    if (!panel || el('accessibleAdminQueue')) { syncQueueMode(); return; }
    const section = document.createElement('section');
    section.id = 'accessibleAdminQueue';
    section.className = 'accessible-admin-queue hidden';
    section.setAttribute('role','tabpanel');
    section.setAttribute('aria-labelledby','bookingAdminAccessibleMode');
    section.innerHTML = `
      <div class="accessible-admin-queue-heading">
        <div><span class="accessible-admin-eyebrow">Accessible review</span><h3 id="accessibleAdminQueueTitle">快照審核</h3><p>待確認、已完成與歷史紀錄集中管理；完成後仍可回查收據、服務、票券與點數。</p></div>
        <span id="accessibleAdminQueueCount" class="accessible-admin-count-pill">0 筆待確認</span>
      </div>
      <nav class="accessible-admin-history-tabs" role="tablist" aria-label="快照預約審核狀態">
        <button class="accessible-admin-history-tab active" type="button" role="tab" aria-selected="true" data-accessible-filter="pending">待確認 <b id="accessibleAdminPendingFilterCount">0</b></button>
        <button class="accessible-admin-history-tab" type="button" role="tab" aria-selected="false" data-accessible-filter="completed">已完成 <b id="accessibleAdminCompletedFilterCount">0</b></button>
        <button class="accessible-admin-history-tab" type="button" role="tab" aria-selected="false" data-accessible-filter="all">全部 <b id="accessibleAdminAllFilterCount">0</b></button>
      </nav>
      <p id="accessibleAdminQueueStatus" role="status" hidden></p>
      <button id="accessibleAdminQueueReload" type="button" class="text-button" hidden>重新讀取快照</button>
      <div id="accessibleAdminQueueList" class="accessible-admin-queue-list"></div>`;
    panel.append(section);
    el('accessibleAdminQueueReload').addEventListener('click', () => void refresh());
    section.querySelectorAll('[data-accessible-filter]').forEach(button => button.addEventListener('click', () => {
      const next = ['pending','completed','all'].includes(button.dataset.accessibleFilter) ? button.dataset.accessibleFilter : 'pending';
      if (state.filter !== next) modeEpoch++;
      state.filter = next;
      renderQueue();
    }));
    syncQueueMode();
    renderQueue();
  }
  function normalizedRecords() {
    if (state.records.length) return state.records;
    return state.submissions.map(receipt => ({...receipt,status:'awaiting_review',reviewStatus:'pending',services:[],benefits:[],serviceMinutes:0,points:0}));
  }
  function recordStatus(record) {
    if (record.reviewStatus === 'completed') return {label:'已完成',className:'completed'};
    if (record.reviewStatus === 'dismissed') return {label:'已退回',className:'dismissed'};
    if (record.reviewStatus === 'failed') return {label:'處理失敗',className:'failed'};
    return {label:'待確認',className:'pending'};
  }
  function benefitKindLabel(benefit) {
    return benefit?.kind === 'points' ? '集點卡票券' : benefit?.kind === 'event' ? '活動票券' : '預約票券';
  }
  function benefitPresentation(benefit) {
    const kind=String(benefit?.kind||'');
    let sourceTitle=String(benefit?.cardTitle||'').trim();
    let ticketTitle=String(benefit?.title||'預約票券').trim()||'預約票券';

    if(kind==='points'){
      const separator=ticketTitle.indexOf('｜');
      if(!sourceTitle&&separator>0){
        sourceTitle=ticketTitle.slice(0,separator).trim();
        ticketTitle=ticketTitle.slice(separator+1).trim()||'集點卡票券';
      }else if(sourceTitle&&ticketTitle.startsWith(`${sourceTitle}｜`)){
        ticketTitle=ticketTitle.slice(sourceTitle.length+1).trim()||'集點卡票券';
      }
    }

    const status=String(benefit?.status||'pending');
    let statusLabel=({pending:'待核銷',redeemed:'已核銷',applied:'已核銷',cancelled:'已取消'})[status]||status;
    if (status === 'cancelled' && benefit?.cancellationReason === 'booking_services_changed') statusLabel = '項目變更，已解除綁定';
    return {kind,sourceTitle,ticketTitle,status,statusLabel};
  }
  function benefitRecordTitle(benefit) {
    const view=benefitPresentation(benefit);
    return view.sourceTitle?`${view.sourceTitle}｜${view.ticketTitle}`:view.ticketTitle;
  }
  function createBenefitRecordCard(benefit) {
    const view=benefitPresentation(benefit);
    const card=document.createElement('article');
    card.className=`booking-ticket-card kind-${view.kind||'other'}`;
    card.dataset.businessRequires='booking '+(view.kind==='points'?'points':'events');

    const top=document.createElement('div');
    top.className='booking-ticket-card-top';
    const kind=document.createElement('span');
    kind.className='booking-ticket-kind';
    kind.textContent=benefitKindLabel(benefit);
    const status=document.createElement('span');
    status.className=`booking-ticket-status status-${view.status||'pending'}`;
    status.textContent=view.statusLabel;
    top.append(kind,status);

    const body=document.createElement('div');
    body.className='booking-ticket-body';

    if(view.kind==='points'&&view.sourceTitle){
      const source=document.createElement('div');
      source.className='booking-ticket-field booking-ticket-source';
      const label=document.createElement('small');
      label.textContent='來源集點卡';
      const value=document.createElement('strong');
      value.textContent=view.sourceTitle;
      source.append(label,value);
      body.append(source);
    }

    const title=document.createElement('div');
    title.className='booking-ticket-field';
    const titleLabel=document.createElement('small');
    titleLabel.textContent='票券名稱';
    const titleValue=document.createElement('strong');
    titleValue.textContent=view.ticketTitle;
    title.append(titleLabel,titleValue);
    body.append(title);

    card.append(top,body);
    return card;
  }
  function formatTaipei(value, options = {}) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',...options});
  }
  function correctionEligible(record) {
    return record.reviewStatus === 'completed' && record.bookingStatus === 'completed' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.bookingId || '') &&
      typeof record.bookingUpdatedAt === 'string' && Number.isFinite(Date.parse(record.bookingUpdatedAt)) &&
      Number.isInteger(record.bookingPartySize) && record.bookingPartySize >= 1 && record.bookingPartySize <= 10;
  }
  function renderQueue() {
    ensureQueue();
    const list = el('accessibleAdminQueueList');
    if (!list) return;
    const records = normalizedRecords();
    const pendingCount = records.filter(record => record.reviewStatus === 'pending').length;
    const completedCount = records.filter(record => record.reviewStatus === 'completed').length;
    const count = el('accessibleAdminQueueCount');
    if (count) count.textContent = `${pendingCount} 筆待確認 · ${completedCount} 筆已完成`;
    if (el('accessibleAdminPendingFilterCount')) el('accessibleAdminPendingFilterCount').textContent = String(pendingCount);
    if (el('accessibleAdminCompletedFilterCount')) el('accessibleAdminCompletedFilterCount').textContent = String(completedCount);
    if (el('accessibleAdminAllFilterCount')) el('accessibleAdminAllFilterCount').textContent = String(records.length);
    document.querySelectorAll('#accessibleAdminQueue [data-accessible-filter]').forEach(button => {
      const active = button.dataset.accessibleFilter === state.filter;
      button.classList.toggle('active',active);
      button.setAttribute('aria-selected',String(active));
    });

    const filtered = records.filter(record => state.filter === 'all'
      || (state.filter === 'completed' ? record.reviewStatus === 'completed' : record.reviewStatus === 'pending'));
    list.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('div'); empty.className = 'accessible-admin-empty';
      const strong = document.createElement('strong');
      strong.textContent = state.filter === 'completed' ? '目前沒有已完成的快照審核紀錄'
        : state.filter === 'all' ? '目前沒有快照預約紀錄'
        : '目前沒有等待確認的快照收據';
      const small = document.createElement('small');
      small.textContent = state.filter === 'pending'
        ? '會員上傳新收據後會自動出現在這裡。'
        : '完成審核後，紀錄會保留在這裡供管理端回查。';
      empty.append(strong,small); list.append(empty); return;
    }

    filtered.forEach(receipt => {
      const statusInfo = recordStatus(receipt);
      const card = document.createElement('article');
      card.className = `accessible-admin-queue-card accessible-admin-record-card status-${statusInfo.className}`;
      card.dataset.receiptId = String(receipt.receiptId || '');
      card.dataset.memberCode = String(receipt.memberCode || '');
      card.dataset.reviewStatus = String(receipt.reviewStatus || 'pending');
      const info = document.createElement('div'); info.className = 'accessible-admin-queue-info';
      const heading = document.createElement('div'); heading.className = 'accessible-admin-queue-member';
      const name = document.createElement('strong'); name.textContent = receipt.memberName || '會員';
      const status = document.createElement('span'); status.className = `accessible-admin-status-pill status-${statusInfo.className}`; status.textContent = statusInfo.label;
      heading.append(name,status);

      const meta = document.createElement('div'); meta.className = 'accessible-admin-queue-meta';
      const code = document.createElement('span'); code.textContent = receipt.memberCode || '無會員編號';
      const time = document.createElement('time');
      time.textContent = receipt.reviewStatus === 'completed'
        ? `完成 ${formatTaipei(receipt.completedAt || receipt.updatedAt)}`
        : `上傳 ${formatTaipei(receipt.createdAt)}`;
      meta.append(code,time);

      info.append(heading,meta);
      if (receipt.requestedBenefits?.length) {
        const requested = document.createElement('small'); requested.dataset.businessRequires='booking points events'; requested.textContent = `會員登記票券：${receipt.requestedBenefits.map(item => item.title || item.id).join('、')}`; info.append(requested);
      }
      if (receipt.reviewStatus === 'completed') {
        const summary = document.createElement('div'); summary.className = 'accessible-admin-record-summary';
        const service = document.createElement('span');
        const serviceTitles = (receipt.services || []).map(item => item.title).filter(Boolean);
        service.textContent = serviceTitles.length ? serviceTitles.join('、') : '已完成服務';
        const settlement = document.createElement('small');
        settlement.dataset.businessRequires='booking membership points events';
        settlement.textContent = `${Number(receipt.serviceMinutes || 0)} 分鐘 · 新增 ${Number(receipt.points || 0)} 點 · 核銷 ${(receipt.benefits || []).length} 張票券`;
        summary.append(service,settlement);
        info.append(summary);
      } else if (receipt.reviewStatus === 'dismissed' || receipt.reviewStatus === 'failed') {
        const note = document.createElement('small'); note.className = 'accessible-admin-record-note';
        note.textContent = receipt.reviewStatus === 'dismissed' ? '此收據已由管理員退回重拍。' : '此收據處理失敗，請確認後續狀態。';
        info.append(note);
      }

      const button = document.createElement('button'); button.type = 'button';
      button.className = receipt.reviewStatus === 'pending' ? 'button button-dark accessible-admin-review-button' : 'button button-outline accessible-admin-review-button';
      button.textContent = receipt.reviewStatus === 'pending' ? '開始審核' : '查看紀錄';
      button.addEventListener('click', () => {
        if (receipt.reviewStatus === 'pending') void open(receipt);
        else void openRecord(receipt);
      });
      card.append(info,button);
      if (correctionEligible(receipt)) {
        const correct = document.createElement('button');
        correct.type = 'button'; correct.className = 'button button-outline accessible-admin-review-button';
        correct.textContent = '更正已完成訂單';
        const feedback = document.createElement('small'); feedback.setAttribute('role','status');
        const scope = window.BusinessContext?.generation;
        correct.addEventListener('click',async () => {
          const epoch=modeEpoch;
          const selected = () => epoch===modeEpoch && scope === window.BusinessContext?.generation &&
            el('bookingAdminQueuePanel')?.getAttribute('data-queue-mode') === 'accessible';
          const current = () => selected() && state.records.some(row => correctionEligible(row) &&
            row.receiptId === receipt.receiptId && row.bookingId === receipt.bookingId &&
            row.bookingUpdatedAt === receipt.bookingUpdatedAt && row.bookingPartySize === receipt.bookingPartySize);
          if (correct.disabled || !current()) return;
          correct.disabled=true; feedback.textContent='';
          try {
            if (!window.BookingCompletedCorrection?.openFromReceipt) throw Error('目前無法開啟更正，請重新讀取。');
            await window.BookingCompletedCorrection.openFromReceipt({bookingId:receipt.bookingId,
              updatedAt:receipt.bookingUpdatedAt,partySize:receipt.bookingPartySize}, {
              current,selected,refresh:()=>refresh(),invalidate:()=>{if(selected())void refresh();}
            });
          } catch (error) { if (current()) feedback.textContent=error?.message || '無法開啟更正，請重新讀取。'; }
          finally { if(correct.isConnected) correct.disabled=false; }
        });
        card.append(correct); info.append(feedback);
      }
      list.append(card);
    });
  }
  function ensureRecordModal() {
    if (el('accessibleAdminRecordModal')) return el('accessibleAdminRecordModal');
    const modal = document.createElement('section');
    modal.id = 'accessibleAdminRecordModal';
    modal.className = 'booking-admin-modal hidden';
    modal.setAttribute('role','dialog');
    modal.setAttribute('aria-modal','true');
    modal.setAttribute('aria-labelledby','accessibleAdminRecordTitle');
    modal.innerHTML = `<div class="booking-admin-modal-card accessible-admin-card accessible-admin-record-modal-card">
      <div class="booking-admin-modal-heading accessible-admin-modal-heading">
        <div><span class="accessible-admin-eyebrow">Review history</span><h2 id="accessibleAdminRecordTitle">快照審核紀錄</h2><p>此頁為唯讀紀錄，不會重新核銷票券或異動點數。</p></div>
        <button id="accessibleAdminRecordClose" class="booking-admin-modal-close" type="button" aria-label="關閉">×</button>
      </div>
      <div class="accessible-admin-record-detail">
        <aside class="accessible-admin-receipt-pane">
          <div class="accessible-admin-member-card"><span class="accessible-admin-eyebrow">Member</span><strong id="accessibleAdminRecordMember"></strong><small id="accessibleAdminRecordMeta"></small></div>
          <div class="accessible-admin-receipt-frame"><div id="accessibleAdminRecordImageLoading" class="accessible-admin-image-loading">正在載入收據…</div><img id="accessibleAdminRecordImage" class="hidden" alt="快照審核收據快照"></div>
        </aside>
        <div class="accessible-admin-record-content">
          <div id="accessibleAdminRecordStats" class="accessible-admin-record-stats"></div>
          <section class="accessible-admin-review-section"><div class="accessible-admin-record-section-heading"><strong>實際服務</strong><small id="accessibleAdminRecordBookingTime"></small></div><div id="accessibleAdminRecordServices" class="accessible-admin-record-list"></div></section>
          <section class="accessible-admin-review-section"><div class="accessible-admin-record-section-heading"><strong>票券核銷</strong><small>完成時的票券紀錄</small></div><div id="accessibleAdminRecordBenefits" class="accessible-admin-record-list"></div></section>
        </div>
      </div>
    </div>`;
    document.body.append(modal);
    el('accessibleAdminRecordClose').addEventListener('click',closeRecord);
    modal.addEventListener('click',event => { if (event.target === modal) closeRecord(); });
    return modal;
  }
  function closeRecord() {
    recordsGeneration++;
    el('accessibleAdminRecordModal')?.classList.add('hidden');
    el('accessibleAdminRecordImage')?.removeAttribute('src');
  }
  function appendRecordStat(root,label,value,required) {
    const item = document.createElement('div');
    item.dataset.businessRequires=required;
    const small = document.createElement('small'); small.textContent = label;
    const strong = document.createElement('strong'); strong.textContent = value;
    item.append(small,strong); root.append(item);
  }
  async function openRecord(record) {
    const generation = ++recordsGeneration;
    const modal = ensureRecordModal();
    const statusInfo = recordStatus(record);
    el('accessibleAdminRecordMember').textContent = `${record.memberName || '會員'} · ${record.memberCode || '無會員編號'}`;
    el('accessibleAdminRecordMeta').textContent = `${statusInfo.label} · ${formatTaipei(record.completedAt || record.updatedAt)}`;
    el('accessibleAdminRecordBookingTime').textContent = record.bookingDate
      ? `${record.bookingDate} ${record.startTime || ''}`
      : '未建立完成預約';
    const stats = el('accessibleAdminRecordStats'); stats.replaceChildren();
    appendRecordStat(stats,'服務時間',`${Number(record.serviceMinutes || 0)} 分鐘`,'booking membership');
    appendRecordStat(stats,'新增點數',`${Number(record.points || 0)} 點`,'booking points');
    appendRecordStat(stats,'核銷票券',`${(record.benefits || []).length} 張`,'booking points events');

    const services = el('accessibleAdminRecordServices'); services.replaceChildren();
    if (!(record.services || []).length) {
      const empty = document.createElement('p'); empty.className = 'accessible-admin-section-note'; empty.textContent = '沒有可顯示的服務項目。'; services.append(empty);
    } else (record.services || []).forEach(service => {
      const row = document.createElement('div'); row.className = 'accessible-admin-record-list-row';
      const strong = document.createElement('strong'); strong.textContent = service.title || '服務項目';
      const small = document.createElement('small'); small.textContent = `${Number(service.minutes || 0)} 分鐘 × ${Number(service.quantity || 1)}${service.serviceType ? ` · ${service.serviceType}` : ''}`;
      row.append(strong,small); services.append(row);
    });

    const benefits = el('accessibleAdminRecordBenefits'); benefits.replaceChildren();
    if (!(record.benefits || []).length) {
      const empty = document.createElement('p');
      empty.className = 'accessible-admin-section-note';
      empty.textContent = '本次沒有核銷票券。';
      benefits.append(empty);
    } else {
      const grid = document.createElement('div');
      grid.className = 'booking-ticket-grid';
      (record.benefits || []).forEach(benefit => grid.append(createBenefitRecordCard(benefit)));
      benefits.append(grid);
    }

    el('accessibleAdminRecordImageLoading').classList.remove('hidden');
    el('accessibleAdminRecordImage').classList.add('hidden');
    el('accessibleAdminRecordImage').removeAttribute('src');
    modal.classList.remove('hidden');
    try {
      const image = await request('admin.booking.receipt.url',{receiptId:record.receiptId});
      if (generation !== recordsGeneration || modal.classList.contains('hidden')) return;
      el('accessibleAdminRecordImage').src = image.signedUrl;
      el('accessibleAdminRecordImage').classList.remove('hidden');
      el('accessibleAdminRecordImageLoading').classList.add('hidden');
    } catch {
      if (generation === recordsGeneration) el('accessibleAdminRecordImageLoading').textContent = '目前無法載入收據快照。';
    }
  }
  function ensureModal() {
    if (el('accessibleAdminModal')) return el('accessibleAdminModal');
    const modal = document.createElement('section');
    modal.id = 'accessibleAdminModal'; modal.className = 'booking-admin-modal hidden';
    modal.setAttribute('role','dialog'); modal.setAttribute('aria-modal','true'); modal.setAttribute('aria-labelledby','accessibleAdminTitle');
    modal.innerHTML = `<div class="booking-admin-modal-card accessible-admin-card">
      <div class="booking-admin-modal-heading accessible-admin-modal-heading">
        <div><span class="accessible-admin-eyebrow">Receipt review</span><h2 id="accessibleAdminTitle">快照預約審核</h2><p>核對收據、服務、票券與點數後一次完成結算。</p></div>
        <button id="accessibleAdminClose" class="booking-admin-modal-close" type="button" aria-label="關閉">×</button>
      </div>
      <div class="accessible-admin-review-layout">
        <aside class="accessible-admin-receipt-pane" aria-label="收據預覽">
          <div class="accessible-admin-member-card">
            <span class="accessible-admin-eyebrow">Member</span>
            <strong id="accessibleAdminMember"></strong>
            <small id="accessibleAdminReceiptMeta"></small>
          </div>
          <div class="accessible-admin-receipt-frame">
            <div id="accessibleAdminImageLoading" class="accessible-admin-image-loading">正在載入收據…</div>
            <img id="accessibleAdminImage" class="hidden" alt="等待補登的收據快照">
          </div>
          <p class="accessible-admin-receipt-help">請先確認收據內容與本次服務一致，再進行右側審核。</p>
        </aside>
        <form id="accessibleAdminForm" class="accessible-admin-review-form">
          <fieldset id="accessibleAdminNewFields" class="accessible-admin-review-section"><legend class="sr-only">本次實際完成的服務</legend>
            <div class="accessible-admin-step-heading"><span>1</span><div><strong>核對實際服務</strong><small>依序設定每位預約人的技師、項目與實際分鐘數。</small></div></div>
            <div class="accessible-admin-date-grid">
              <label class="accessible-admin-field">服務日期（營業日）<input id="accessibleAdminDate" type="date" required></label>
              <label class="accessible-admin-field">開始時間<input id="accessibleAdminTime" type="time" step="60" required></label>
            </div>
            <div id="accessibleAdminParticipants" class="accessible-admin-participants"></div>
            <div id="accessibleAdminPartyActions" class="participant-count-actions accessible-admin-party-actions"></div>
          </fieldset>

          <fieldset id="accessibleAdminBenefitFields" class="accessible-admin-review-section"><legend class="sr-only">本次票券審核</legend>
            <div class="accessible-admin-step-heading"><span>2</span><div><strong>審核票券與點數</strong><small>只允許仍可用且符合本次服務項目的票券。</small></div></div>
            <div id="accessibleAdminBenefits" class="accessible-admin-benefit-list"></div>
            <div id="accessibleAdminPointSummary" class="accessible-admin-point-summary" aria-live="polite"></div>
            <p id="accessibleAdminBenefitHint" class="accessible-admin-section-note"></p>
          </fieldset>

          <section class="accessible-admin-review-section accessible-admin-final-section">
            <div class="accessible-admin-step-heading"><span>3</span><div><strong>確認並完成</strong><small>可加入管理端備註，再送出完整結算。</small></div></div>
            <label class="accessible-admin-field">核對備註<textarea id="accessibleAdminNote" maxlength="500" rows="2" placeholder="例如：收據已核對、現場補登原因…"></textarea></label>
            <p id="accessibleAdminMessage" class="accessible-admin-message" role="status" aria-live="polite"></p>
          </section>

          <div class="booking-admin-actions accessible-admin-sticky-actions">
            <button id="accessibleAdminSubmit" class="button button-dark" type="submit" disabled>確認並完成審核</button>
            <button id="accessibleAdminDismiss" class="button button-outline" type="button" disabled>退回重拍</button>
          </div>
        </form>
      </div>
    </div>`
    document.body.append(modal);
    el('accessibleAdminClose').addEventListener('click', close);
    modal.addEventListener('click', event => { if (event.target === modal) close(); });
    el('accessibleAdminForm').addEventListener('submit', submit);
    el('accessibleAdminForm').addEventListener('input',refreshSnapshotRequired);
    el('accessibleAdminForm').addEventListener('change',refreshSnapshotRequired);
    el('accessibleAdminForm').addEventListener('invalid',event=>{
      // Preserve the browser's ordinary date/time inputs and validation.
      if(!event.target.closest('[data-snapshot-participant]') ||
          !el('accessibleAdminDate').validity.valid || !el('accessibleAdminTime').validity.valid)return;
      if(requiredScroll?.focusFirst())event.preventDefault();
    },true);
    el('accessibleAdminDismiss').addEventListener('click', dismiss);
    return modal;
  }

  function snapshotDesignationIds(options) {
    return [...new Set((Array.isArray(options.primaryTechnicianIds) ? options.primaryTechnicianIds : [options.primaryTechnicianId]).map(value=>String(value||'')).filter(Boolean))];
  }
  function snapshotDesignationLabel(options) { return Array.isArray(options.primaryTechnicianIds) ? '活動專屬技師' : '主要技師'; }

  const snapshotParticipantLabels = ['第一','第二','第三','第四','第五','第六','第七','第八','第九','第十'];
  function collectSnapshotParticipants() {
    const root = el('accessibleAdminParticipants');
    if (!root) return [];
    return [...root.querySelectorAll('[data-snapshot-participant]')].map(card => ({
      technicianId: String(card.querySelector('[data-technician-select]')?.value || ''),
      memberNote: String(card.querySelector('[data-member-note]')?.value || '').trim(),
      items: [...card.querySelectorAll('[data-snapshot-service]')]
        .filter(row => row.querySelector('[data-service-check]')?.checked)
        .sort((a,b)=>Number(a.querySelector('[data-service-check]').dataset.editableOrder)-Number(b.querySelector('[data-service-check]').dataset.editableOrder))
        .map(row => ({
          serviceId: String(row.dataset.serviceId || ''),
          minutes: Number(row.querySelector('[data-minutes]')?.value),
          quantity: Number(row.querySelector('[data-quantity]')?.value),
        })),
    }));
  }
  function renderSnapshotParticipants(count = 1) {
    const root = el('accessibleAdminParticipants');
    if (!root) return;
    const options = state.options || {};
    const limit = snapshotPartyLimit();
    if (!Number.isInteger(count) || count < 1 || count > limit) return;
    const designations = snapshotDesignationIds(options);
    const designationLabel = snapshotDesignationLabel(options);
    // Only add/remove the final card; existing editor DOM, drafts and controls
    // remain untouched, including partially entered numeric values.
    while (root.children.length > count) root.lastElementChild.remove();
    for (let index = root.children.length; index < count; index++) {
      const card = document.createElement('details');
      card.className = 'accessible-admin-participant participant-card';
      card.dataset.snapshotParticipant = String(index+1);
      card.dataset.participantIndex = String(index);
      const summary = document.createElement('summary');
      const heading = document.createElement('span');
      heading.className='participant-heading';
      const title = document.createElement('strong'); title.textContent=snapshotParticipantLabels[index]+'位預約';
      const meta = document.createElement('span'); meta.dataset.snapshotSummary='';
      heading.append(title,meta);
      const chevron = document.createElement('span'); chevron.className='participant-chevron'; chevron.textContent='⌄'; chevron.setAttribute('aria-hidden','true');
      summary.append(heading,chevron);
      summary.addEventListener('click',event=>{event.preventDefault();requiredScroll?.clear();activateSnapshotCard(card);});
      const body = document.createElement('div'); body.className='participant-card-body';
      const techField = document.createElement('label');
      techField.className = 'accessible-admin-field';
      techField.textContent = '預約技師';
      const tech = document.createElement('select');
      tech.dataset.technicianSelect = '';
      tech.append(new Option('現場安排', ''));
      (options.technicians || []).forEach(item => {
        const id = String(item.technicianId || '');
        if (id) tech.append(new Option(String(item.name || '技師') + (designations.includes(id) ? '（'+designationLabel+'）' : ''), id));
      });
      // Legacy single selection is unchanged; multiple designations require an
      // explicit choice and manual review may designate any participant.
      const desired = index === 0 && designations.length === 1 ? designations[0] : '';
      tech.value = [...tech.options].some(option => option.value === desired) ? desired : '';
      if (index === 0) tech.addEventListener('change', renderBenefits);
      techField.append(tech);
      const itemsRoot = document.createElement('div');
      itemsRoot.className = 'accessible-admin-service-list booking-participant-items-form';
      const editableRows = [];
      (options.services || []).forEach(service => {
        const row = document.createElement('div'); row.className = 'accessible-admin-item'; row.dataset.snapshotService = ''; row.dataset.serviceId = service.id;
        const choice = document.createElement('div'); choice.className = 'accessible-admin-service-choice';
        const check = document.createElement('input'); check.type = 'checkbox'; check.dataset.serviceCheck = ''; check.checked = false;
        const rule = (options.rewardRules || []).find(rule => String(rule.serviceType).trim().toLowerCase() === String(service.service_type || '').trim().toLowerCase());
        const copy = document.createElement('span'); copy.className = 'accessible-admin-service-copy';
        const title = document.createElement('strong'); title.textContent = service.title || '服務項目';
        const meta = document.createElement('small');
        meta.dataset.businessRequires='booking membership points';
        meta.textContent = `${service.service_type || '未分類'} · ${service.counts_toward_membership === false ? '不累計會員時間與點數' : rule ? `每 ${rule.minutesPerPoint} 分鐘集 1 點 · ${rule.cardTitle}` : '未設定集點規則，只記錄服務時間'}`;
        copy.append(title,meta); choice.append(copy);
        const minutesLabel = document.createElement('label'); minutesLabel.textContent = '每次實際分鐘';
        const minutes = document.createElement('input'); minutes.type='number'; minutes.min='1'; minutes.max='720'; minutes.step='1'; minutes.value=String(service.duration_minutes ?? 30); minutes.dataset.minutes=''; minutes.disabled=!check.checked; minutesLabel.append(minutes);
        const quantityLabel = document.createElement('label'); quantityLabel.textContent = '次數';
        const quantity = document.createElement('input'); quantity.type='number'; quantity.min='1'; quantity.max='2'; quantity.step='1'; quantity.value='1'; quantity.dataset.quantity=''; quantity.disabled=!check.checked; quantityLabel.append(quantity);
        check.addEventListener('change', () => {
          minutes.disabled=!check.checked; quantity.disabled=!check.checked; minutes.required=check.checked; quantity.required=check.checked;
          renderBenefits();
        });
        row.append(check,choice,minutesLabel,quantityLabel);
        editableRows.push({category:service.service_type,title:title.textContent,service:{title:service.title,serviceId:service.id,priceAmount:service.price_amount},row,check});
      });

      window.BookingServiceCategoryPicker.mountEditableRows(itemsRoot,editableRows,index,options.serviceTypes);

      const noteField = document.createElement('label');
      noteField.className = 'accessible-admin-field';
      noteField.textContent = '個別備註（選填）';
      const note = document.createElement('textarea');
      note.rows = 2; note.maxLength = 500; note.dataset.memberNote = '';
      noteField.append(note);
      body.append(techField,itemsRoot,noteField);card.append(summary,body);
      root.append(card);
    }
    const actions=el('accessibleAdminPartyActions');
    actions.replaceChildren();
    const addAction=(delta,label,aria,kind)=>{
      const button=document.createElement('button');button.type='button';
      button.className='button button-outline participant-'+kind+'-button';
      button.textContent=label;button.setAttribute('aria-label',aria);
      button.addEventListener('click',()=>{
        if(state.busy||!state.selected||!state.options)return;
        requiredScroll?.clear();renderSnapshotParticipants(root.children.length+delta);
        const target=root.lastElementChild?.querySelector('summary');
        target?.scrollIntoView({block:'nearest',behavior:'instant'});
        target?.focus({preventScroll:true});
      });actions.append(button);
    };
    if(count<limit)addAction(1,'增加預約人','增加'+snapshotParticipantLabels[count]+'位預約人','add');
    if(count>1)addAction(-1,'移除預約人','移除'+snapshotParticipantLabels[count-1]+'位預約人','remove');
    activateSnapshotCard(root.lastElementChild);
    updateSnapshotSummaries();
    renderBenefits();
  }
  function snapshotPartyLimit() {
    return Math.max(1,Math.min(10,Number(state.options?.maxPartySize||1)));
  }
  function activateSnapshotCard(active) {
    for(const card of el('accessibleAdminParticipants')?.querySelectorAll('[data-snapshot-participant]')||[])
      card.open=card===active;
  }
  function updateSnapshotSummaries() {
    for(const card of el('accessibleAdminParticipants')?.querySelectorAll('[data-snapshot-participant]')||[]){
      const target=card.querySelector('[data-snapshot-summary]');
      const technician=card.querySelector('[data-technician-select]');
      const count=card.querySelectorAll('[data-service-check]:checked').length;
      if(target)target.textContent=(technician?.selectedOptions[0]?.textContent||'現場安排')+' · '+(count?count+' 項服務':'還未選擇預約項目');
    }
  }
  function missingSnapshotFields() {
    if (!state.selected || !state.options || state.busy) return [];
    const root = el('accessibleAdminParticipants');
    if (!root) return [];
    const missing = [];
    for (const card of root.querySelectorAll('[data-snapshot-participant]')) {
      const number = card.dataset.snapshotParticipant;
      const addMissing=field=>{
        if(card.open){missing.push(field);return;}
        const summary=card.querySelector('summary');
        if(summary)missing.push({element:summary,reveal:()=>{activateSnapshotCard(card);return field;}});
      };
      const services = card.querySelector('.accessible-admin-service-list');
      const selected = [...card.querySelectorAll('[data-snapshot-service]')]
        .filter(row => row.querySelector('[data-service-check]')?.checked);
      if (!selected.length && services) {
        addMissing({element:services,message:'請選擇第 '+number+' 位預約人的服務項目',focusNotice:true});
      } else {
        for (const row of selected) {
          const invalid = [...row.querySelectorAll('[data-minutes],[data-quantity]')]
            .find(input => !input.value || !input.validity.valid);
          if (invalid) {
            addMissing({element:invalid.closest('label') || row,message:'請填寫第 '+number+' 位預約人的有效分鐘與次數',focusNotice:true});
            break;
          }
        }
      }
    }
    return missing;
  }
  function refreshSnapshotRequired() { updateSnapshotSummaries(); requiredScroll?.refresh(); }
  function disposeRequiredScroll() {
    requiredScroll?.dispose();
    requiredScroll = null;
  }
  // Any participant may meet the registration requirement. Only the owner's
  // actual designation and services can qualify tickets on this receipt.
  function selectedServiceIds(participants) {
    const owner = participants[0];
    if (!owner || !snapshotDesignationIds(state.options).includes(owner.technicianId)) return null;
    return new Set(owner.items.map(item => item.serviceId)
      .filter(id => id && id !== '00000000-0000-4000-8000-000000000010'));
  }
  function matchesOwnerServices(item, services) {
    if (!services) return false;
    const groups = item.requiredServiceGroups;
    if (Array.isArray(groups) && groups.length) {
      return groups.some(group => Array.isArray(group) && group.length && group.every(id => services.has(String(id))));
    }
    const required = Array.isArray(item.requiredServiceIds) ? item.requiredServiceIds.map(String) : [];
    return !required.length || (item.requiredServiceMatchMode === 'all'
      ? required.every(id => services.has(id)) : required.some(id => services.has(id)));
  }
  function benefitLimit(kind) {
    const catalog = state.options?.benefitCatalog || {};
    const raw = kind === 'event' ? catalog.eventTicketMaxPerDay : catalog.pointTicketMaxPerRedemption;
    const value = Number(raw ?? 0);
    return Number.isInteger(value) && value >= 0 ? value : 1;
  }
  function benefitAllowed(kind) {
    const feature=kind==='points'?'points':kind==='event'?'events':null;
    return feature&&window.BusinessWorkspace?.allows('booking',feature)!==false;
  }
  function collectBenefits(participants) {
    const services = selectedServiceIds(participants);
    if (!services?.size || state.options.currentBookingStatus === 'completed') return [];
    const items = state.options.benefitCatalog?.items || [];
    return [...el('accessibleAdminBenefits').querySelectorAll('[data-benefit-check]:checked')]
      .map(input => ({kind:String(input.dataset.kind || ''),id:String(input.dataset.selectionId || '')}))
      .filter(item => item.id && benefitAllowed(item.kind) && items.some(option =>
        option.kind === item.kind && option.selectionId === item.id && option.selectable === true &&
        matchesOwnerServices(option, services)));
  }
  function pointBudgetSnapshot() {
    const root = el('accessibleAdminBenefits');
    const budgets = new Map();
    if (!root || !benefitAllowed('points')) return budgets;
    [...root.querySelectorAll('[data-benefit-check][data-kind="points"]')].forEach(input => {
      const cardKey = String(input.dataset.pointCard || input.dataset.pointCardTitle || '未分類集點卡');
      const cardTitle = String(input.dataset.pointCardTitle || cardKey || '集點卡');
      const cost = Math.max(0, Number(input.dataset.pointCost || 0));
      const balance = Math.max(0, Number(input.dataset.pointBalance || 0));
      const current = budgets.get(cardKey) || {cardTitle, required:0, available:balance};
      current.available = Math.min(current.available, balance);
      if (input.checked) current.required += cost;
      budgets.set(cardKey, current);
    });
    return budgets;
  }
  function pointBudgetExceeded() {
    return [...pointBudgetSnapshot().values()].some(budget => budget.required > budget.available);
  }
  function updatePointBudgetSummary() {
    const root = el('accessibleAdminBenefits');
    const summary = el('accessibleAdminPointSummary');
    if (!root || !summary) return;
    const budgets = pointBudgetSnapshot();
    summary.replaceChildren();

    const selectedPointInputs = [...root.querySelectorAll('[data-benefit-check][data-kind="points"]:checked')];
    if (!selectedPointInputs.length) {
      const p = document.createElement('p');
      p.textContent = '目前未選擇集點卡票券；勾選後會即時計算本次扣點與剩餘點數。';
      summary.append(p);
    } else {
      [...budgets.values()].filter(budget => budget.required > 0).forEach(budget => {
        const remaining = Math.max(0, budget.available - budget.required);
        const card = document.createElement('div'); card.className = 'accessible-admin-point-card';
        const title = document.createElement('strong'); title.textContent = budget.cardTitle;
        const values = document.createElement('div'); values.className = 'accessible-admin-point-values';
        [['目前可用',budget.available],['本次扣除',budget.required],['審核後剩餘',remaining]].forEach(([label,value]) => {
          const item = document.createElement('span');
          const small = document.createElement('small'); small.textContent = label;
          const number = document.createElement('b'); number.textContent = `${value} 點`;
          item.append(small,number); values.append(item);
        });
        card.append(title,values);
        if (budget.required > budget.available) card.classList.add('error');
        summary.append(card);
      });
    }

    [...root.querySelectorAll('[data-benefit-check][data-kind="points"]')].forEach(input => {
      const baseDisabled = input.dataset.baseDisabled === 'true';
      if (baseDisabled || input.checked) {
        input.disabled = baseDisabled;
        return;
      }
      const cardKey = String(input.dataset.pointCard || input.dataset.pointCardTitle || '未分類集點卡');
      const budget = budgets.get(cardKey);
      const remaining = budget ? Math.max(0, budget.available - budget.required) : Math.max(0, Number(input.dataset.pointBalance || 0));
      const cost = Math.max(0, Number(input.dataset.pointCost || 0));
      input.disabled = cost > remaining;
      input.dataset.pointBudgetBlocked = input.disabled ? 'true' : 'false';
    });
  }
  function renderBenefits() {
    const root = el('accessibleAdminBenefits');
    const hint = el('accessibleAdminBenefitHint');
    if (!root || !hint) return;
    root.replaceChildren();
    hint.textContent = '';

    const currentBenefits = [...(Array.isArray(state.options?.currentBenefits) ? state.options.currentBenefits : []), ...(Array.isArray(state.options?.requestedBenefits) ? state.options.requestedBenefits.map(item => ({...item,status:'pending'})) : [])];
    const currentStatus = String(state.options?.currentBookingStatus || '');
    if (currentStatus === 'completed') {
      if (!currentBenefits.length) {
        const p = document.createElement('p'); p.textContent = '這筆既有預約沒有使用票券。'; root.append(p);
      } else {
        currentBenefits.forEach(benefit => {
          const row = document.createElement('div'); row.className = 'accessible-admin-benefit';
          row.dataset.businessRequires='booking '+(benefit.kind==='points'?'points':'events');
          const strong = document.createElement('strong'); strong.textContent = benefitRecordTitle(benefit);
          const small = document.createElement('small');
          small.textContent = `${benefitKindLabel(benefit)} · ${benefit.status === 'redeemed' || benefit.status === 'applied' ? '已完成核銷' : `狀態：${benefit.status || '已記錄'}`}`;
          row.append(strong,small); root.append(row);
        });
      }
      hint.textContent = '已完成的既有預約只補綁收據，不會再次變更或核銷票券。';
      updatePointBudgetSummary();
      return;
    }

    const catalogItems = (state.options?.benefitCatalog?.items || []).filter(item => item.kind === 'points' || item.kind === 'event');
    const pendingKeys = new Set(currentBenefits.filter(item => item.status === 'pending').map(item => `${item.kind}:${item.id}`));
    const selectedServices = selectedServiceIds(collectSnapshotParticipants());
    const hasDesignations = snapshotDesignationIds(state.options).length > 0;
    const shownKeys = new Set();

    if (!catalogItems.length && !pendingKeys.size) {
      const p = document.createElement('p'); p.textContent = '目前沒有可審核的票券。'; root.append(p);
      updatePointBudgetSummary();
      return;
    }

    catalogItems.forEach(item => {
      const key = `${item.kind}:${item.selectionId || ''}`;
      if (item.selectionId) shownKeys.add(key);
      const serviceEligible = matchesOwnerServices(item, selectedServices);
      const row = document.createElement('div'); row.className = 'accessible-admin-benefit';
      row.dataset.businessRequires='booking '+(item.kind==='points'?'points':'events');
      const label = document.createElement('label');
      const check = document.createElement('input'); check.type = 'checkbox'; check.dataset.benefitCheck = ''; check.dataset.kind = item.kind; check.dataset.selectionId = item.selectionId;
      check.disabled = !item.selectionId || item.selectable !== true || !serviceEligible || !selectedServices?.size;
      if (check.disabled && state.benefitChoices.has(key)) state.benefitChoices.set(key, false);
      check.checked = Boolean(item.selectionId) && item.selectable === true && serviceEligible &&
        (state.benefitChoices.get(key) ?? pendingKeys.has(key));
      check.dataset.baseDisabled = check.disabled ? 'true' : 'false';
      if (item.kind === 'points') {
        check.dataset.pointCard = String(item.cardId || item.cardTitle || '');
        check.dataset.pointCardTitle = String(item.cardTitle || '集點卡');
        check.dataset.pointCost = String(Math.max(0, Number(item.pointCost || 0)));
        check.dataset.pointBalance = String(Math.max(0, Number(item.pointBalance || 0)));
      }
      const copy = document.createElement('span'); copy.className = 'accessible-admin-benefit-copy';
      const top = document.createElement('span'); top.className = 'accessible-admin-benefit-title';
      const kind = document.createElement('em'); kind.className = `accessible-admin-benefit-kind kind-${item.kind}`; kind.textContent = item.kind === 'points' ? '集點卡' : '活動票券';
      const strong = document.createElement('strong'); strong.textContent = item.title || '預約票券';
      top.append(kind,strong);
      const small = document.createElement('small');
      const reason = !hasDesignations
        ? '本店尚未設定活動專屬技師，本次無法使用預約票券。'
        : !selectedServices ? '第一位預約人指定' + snapshotDesignationLabel(state.options) + '後才能使用票券。'
        : !selectedServices.size ? '請先選擇第一位預約人的服務項目。'
        : !serviceEligible
        ? (item.requiredServiceRequirementLabel || '本次實際服務項目不符合票券限制')
        : (item.disabledReason || item.conditionLabel || item.subtitle || '');
      small.textContent = [item.subtitle, reason].filter(Boolean).filter((value,index,list)=>list.indexOf(value)===index).join(' · ');
      copy.append(top,small);
      if (item.kind === 'points') {
        const facts = document.createElement('span'); facts.className = 'accessible-admin-benefit-facts';
        const cost = Math.max(0,Number(item.pointCost || 0));
        const balance = Math.max(0,Number(item.pointBalance || 0));
        facts.textContent = `需 ${cost} 點 · 可用 ${balance} 點`;
        copy.append(facts);
      }
      label.append(check,copy); row.append(label); root.append(row);
      check.addEventListener('change', () => {
        if (check.checked) {
          const limit = benefitLimit(item.kind);
          const selected = [...root.querySelectorAll(`[data-benefit-check][data-kind="${item.kind}"]:checked`)].length;
          if (limit > 0 && selected > limit) {
            check.checked = false;
            message(item.kind === 'event' ? `活動票券本次最多可審核 ${limit} 張。` : `集點卡票券本次最多可審核 ${limit} 張。`, true);
          } else if (item.kind === 'points' && pointBudgetExceeded()) {
            const cardKey = String(check.dataset.pointCard || check.dataset.pointCardTitle || '未分類集點卡');
            const cost = Math.max(0, Number(check.dataset.pointCost || 0));
            const overBudget = pointBudgetSnapshot().get(cardKey);
            const remainingBeforeThisTicket = Math.max(0, Number(overBudget?.available || 0) - Math.max(0, Number(overBudget?.required || 0) - cost));
            check.checked = false;
            message(`會員目前可用點數不足：此票券需 ${cost} 點，目前這張集點卡只剩 ${remainingBeforeThisTicket} 點可再使用；請取消其他集點卡票券後再選擇。`, true);
          }
        }
        state.benefitChoices.set(key, check.checked);
        updatePointBudgetSummary();
      });
    });

    currentBenefits.filter(item => item.status === 'pending').forEach(item => {
      const key = `${item.kind}:${item.id}`;
      if (shownKeys.has(key)) return;
      const row = document.createElement('div'); row.className = 'accessible-admin-benefit accessible-admin-benefit-warning';
      row.dataset.businessRequires='booking '+(item.kind==='points'?'points':'events');
      const strong = document.createElement('strong'); strong.textContent = item.title || '原預約票券';
      const small = document.createElement('small'); small.textContent = '此票券目前已不可使用；送出審核時會取消這筆預約的票券保留。';
      row.append(strong,small); root.append(row);
    });

    const eventLimit = benefitLimit('event');
    const pointLimit = benefitLimit('points');
    hint.dataset.businessRequires='booking points events';
    hint.textContent = `活動票券：${eventLimit === 0 ? '張數不限' : `最多 ${eventLimit} 張`}；集點卡票券：${pointLimit === 0 ? '張數不限' : `最多 ${pointLimit} 張`}。管理員不可代替會員領取尚未領取的活動票券。`;
    updatePointBudgetSummary();
  }
  function close(force = false) {
    if (state.busy && force !== true) return;
    state.generation++;
    disposeRequiredScroll();
    const modal = el('accessibleAdminModal');
    modal?.classList.add('hidden');
    if (modal) {
      delete modal.dataset.receiptId;
      delete modal.dataset.memberCode;
    }
    el('accessibleAdminImage')?.removeAttribute('src');
    state.selected = null;
    if (!force && verifyBeforeWrite) void refresh();
  }
  async function open(receipt) {
    if (state.busy || verifyBeforeWrite) return;
    const modal = ensureModal();
    el('accessibleAdminForm').reset(); el('accessibleAdminNewFields').disabled = false;
    state.selected = receipt; state.options = null;
    state.benefitChoices = new Map();
    modal.dataset.receiptId = String(receipt.receiptId || '');
    modal.dataset.memberCode = String(receipt.memberCode || '');
    const generation = ++state.generation;
    disposeRequiredScroll();
    modal.classList.remove('hidden');
    el('accessibleAdminMember').textContent = `${receipt.memberName || '會員'} · ${receipt.memberCode || '無會員編號'}`;
    el('accessibleAdminReceiptMeta').textContent = `上傳時間：${new Date(receipt.createdAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}`;
    el('accessibleAdminImageLoading').classList.remove('hidden');
    el('accessibleAdminImage').removeAttribute('src'); el('accessibleAdminImage').classList.add('hidden');
    el('accessibleAdminSubmit').disabled = true; el('accessibleAdminDismiss').disabled = true;
    el('accessibleAdminParticipants').replaceChildren();
    el('accessibleAdminBenefits').replaceChildren();
    el('accessibleAdminPointSummary').replaceChildren();
    el('accessibleAdminBenefitHint').textContent = '';
    el('accessibleAdminPartyActions').replaceChildren();
    message('正在載入收據與登記選項…');
    try {
      const [image, options] = await Promise.all([
        request('admin.booking.receipt.url',{receiptId:receipt.receiptId}),
        request('admin.booking.receipt.options',{receiptId:receipt.receiptId}),
      ]);
      if (generation !== state.generation) return;
      state.options = options;
      el('accessibleAdminImage').src = image.signedUrl; el('accessibleAdminImage').classList.remove('hidden'); el('accessibleAdminImageLoading').classList.add('hidden');
      if (options.requestedBenefits?.length) {
        const requested=document.createElement('span');requested.dataset.businessRequires='booking points events';
        requested.textContent=` · 會員登記：${options.requestedBenefits.map(item => item.title || item.id).join('、')}`;el('accessibleAdminReceiptMeta').append(requested);
      }
      renderSnapshotParticipants();
      requiredScroll = window.BookingRequiredScroll?.install(modal.querySelector('.accessible-admin-review-layout'),missingSnapshotFields,()=>!modal.classList.contains('hidden') && Boolean(state.selected&&state.options) && !state.busy);

      if (!state.selected || state.selected.receiptId !== receipt.receiptId) return;
      renderBenefits();
      el('accessibleAdminDate').value = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      el('accessibleAdminSubmit').disabled = false; el('accessibleAdminDismiss').disabled = false;
      if(options.requirePrimaryTechnician !== false && !options.primaryTechnicianConfigured)message('尚未設定'+snapshotDesignationLabel(options)+'；請先至一般預約設定新增'+snapshotDesignationLabel(options)+'。',true);
      else {
        message(options.requirePrimaryTechnician !== false && snapshotDesignationIds(options).length > 1 ? '請至少選擇一位活動專屬技師，並核對收據與實際服務。' : '請核對收據與實際服務後完成審核。');
        const help=document.createElement('span');help.dataset.businessRequires='booking membership points';
        help.textContent=options.requirePrimaryTechnician === false && !options.primaryTechnicianConfigured ? '目前不必預約'+snapshotDesignationLabel(options)+'也能成立預約；此收據可登記為現場安排，依現有規則不新增'+snapshotDesignationLabel(options)+'集點與會員服務時間。' : options.rewardRules?.length ? '請依序核對收據、實際服務、票券與點數後完成審核。' : '目前未設定服務集點規則，這次只記錄服務時間；請先在服務類型設定集點卡與每點分鐘數，才會自動發點。';
        el('accessibleAdminMessage').append(help);
      }
    } catch (error) { if (generation === state.generation) message(error.message || '目前無法載入登記選項。',true); }
  }
  function lock(value) {
    state.busy = value;
    el('accessibleAdminClose').disabled = value;
    el('accessibleAdminSubmit').disabled = value;
    el('accessibleAdminDismiss').disabled = value;
    for(const button of el('accessibleAdminPartyActions')?.querySelectorAll('button')||[])button.disabled=value;
    el('accessibleAdminForm').setAttribute('aria-busy',String(value));
  }
  async function refresh() {
    const native = Boolean(window.NativeAdminWorkbench);
    const generation = ++queueGeneration;
    const current = () => generation === queueGeneration &&
      (!native || el('bookingAdminQueuePanel')?.getAttribute('data-queue-mode') === 'accessible');
    const status = el('accessibleAdminQueueStatus'), reload = el('accessibleAdminQueueReload');
    if (native && status && reload) {
      status.hidden = false; status.textContent = '正在讀取快照審核…'; reload.hidden = true;
    }
    try {
      const data = await request('admin.booking.receipt.list');
      if (!current()) return;
      if (native && status && reload) { status.hidden = true; reload.hidden = true; }
      verifyBeforeWrite = false;
      state.submissions = Array.isArray(data.submissions) ? data.submissions : [];
      state.records = Array.isArray(data.accessibleRecords) ? data.accessibleRecords : state.submissions.map(receipt => ({...receipt,status:'awaiting_review',reviewStatus:'pending'}));
      if (native) window.dispatchEvent(new CustomEvent('admin:accessible-receipts-updated',{
        detail:{submissions:state.submissions,records:state.records},
      }));
      else renderQueue();
      return true;
    } catch {
      if (native && current() && status && reload) {
        status.textContent = '目前無法讀取快照審核。'; reload.hidden = false;
      }
    }
  }
  async function submit(event) {
    event.preventDefault();
    if (state.busy || !state.selected || !state.options) return;
    const receipt = state.selected;
    const participants = collectSnapshotParticipants();
    if (!participants.length || participants.some(person => !person.items.length ||
      person.items.some(item => !item.serviceId || !Number.isInteger(item.minutes) ||
        item.minutes < 1 || item.minutes > 720 || !Number.isInteger(item.quantity) ||
        item.quantity < 1 || item.quantity > 2))) {
      message('每位預約人都須選擇有效服務，分鐘數為 1～720、次數為 1～2。', true);
      requiredScroll?.focusFirst(); return;
    }
    const minutesByService = new Map();
    for (const person of participants) for (const item of person.items) {
      if (minutesByService.has(item.serviceId) && minutesByService.get(item.serviceId) !== item.minutes) {
        message('同一預約項目如由多人使用，實際分鐘數須一致，才能正確計算結算明細。', true); return;
      }
      minutesByService.set(item.serviceId,item.minutes);
    }
    if (participants.length > Math.max(1,Math.min(10,Number(state.options.maxPartySize||1)))) {
      message('超過商家一般預約設定的預約人數上限。',true); return;
    }
    const techIds = participants.map(person => person.technicianId).filter(Boolean);
    if (new Set(techIds).size !== techIds.length) {
      message('同一筆多人預約不能重複指定同一位技師。', true); return;
    }
    if (state.options.requirePrimaryTechnician !== false &&
        !snapshotDesignationIds(state.options).some(id=>techIds.includes(id))) {
      message('每筆預約至少需要一位指定'+snapshotDesignationLabel(state.options)+'。', true); return;
    }
    const benefits = collectBenefits(participants);
    if (pointBudgetExceeded()) { message('會員目前可用點數不足，請取消部分集點卡票券後再完成審核。',true); updatePointBudgetSummary(); return; }
    const generation = state.generation;
    let uncertainWrite = false;
    lock(true); const finishPending = window.AdminBookingUX?.begin?.(); message('正在審核票券、登記服務並結算，請稍候…');
    try {
      const result = await request('admin.booking.receipt.register',{
        receiptId:receipt.receiptId,expectedUpdatedAt:receipt.updatedAt,
        bookingDate:el('accessibleAdminDate').value,startTime:el('accessibleAdminTime').value,participants,benefits,adminNote:el('accessibleAdminNote').value,
      });
      if (generation !== state.generation) return;
      const settlement = result.settlement || {};
      const points = (settlement.rewards || []).reduce((sum,reward) => sum+Math.max(0,Number(reward.points || 0)),0);
      const redemptions = Array.isArray(settlement.redemptions) ? settlement.redemptions.length : 0;
      message(`已登記完成：會員服務 ${Number(settlement.serviceMinutes || 0)} 分鐘，獲得 ${points} 點，核銷 ${redemptions} 張票券${result.alreadyApplied ? '（原登記已完成，未重複結算）' : ''}。`);
      if (window.NativeAdminWorkbench) window.dispatchEvent(new Event('native-admin:booking-committed'));
      state.selected = null;
      state.filter = 'completed';
      await refresh();
      if (generation !== state.generation) return;
      disposeRequiredScroll();
      el('accessibleAdminModal')?.classList.add('hidden');
      el('accessibleAdminImage')?.removeAttribute('src');
      window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot-request'));
      window.dispatchEvent(new CustomEvent('member-admin:booking-registration-completed',{detail:{bookingId:result.bookingId}}));
    } catch (error) {
      if (generation !== state.generation) return;
      uncertainWrite = Boolean(window.NativeAdminWorkbench && error.code === 'API_RESPONSE_UNCERTAIN');
      message(uncertainWrite ? '結果尚未確認，請關閉視窗並回快照清單核對，不要直接重送。' :
        error.code === 'FEATURE_DISABLED' ? '這筆預約含有目前未開通的功能，請聯絡總管理員確認開通後再結算。' :
        error.code === 'API_RESPONSE_UNCERTAIN' ? '結果尚未確認。請用同一張收據重試；系統不會重複集點。' :
        error.message || '登記未完成。',true);
    } finally { finishPending?.(); finishWrite(generation,uncertainWrite); }
  }
  function finishWrite(generation,uncertainWrite) {
    if (generation !== state.generation) return;
    lock(false);
    if (uncertainWrite || !state.selected) {
      el('accessibleAdminSubmit').disabled=true; el('accessibleAdminDismiss').disabled=true;
    }
    if (uncertainWrite) { state.options=null; verifyBeforeWrite=true; }
  }
  async function dismiss() {
    if (state.busy || !state.selected || !state.options || !window.confirm('退回這張收據，請會員重新拍攝？本次不會新增點數與服務時間。')) return;
    const generation = state.generation;
    let uncertainWrite = false;
    lock(true);
    const finishPending = window.AdminBookingUX?.begin?.();
    try {
      await request('admin.booking.receipt.dismiss',{receiptId:state.selected.receiptId,expectedUpdatedAt:state.selected.updatedAt});
      if (generation !== state.generation) return;
      if (window.NativeAdminWorkbench) window.dispatchEvent(new Event('native-admin:booking-committed'));
      state.selected=null; state.filter='all'; await refresh();
      if (generation !== state.generation) return;
      disposeRequiredScroll();
      el('accessibleAdminModal')?.classList.add('hidden'); el('accessibleAdminImage')?.removeAttribute('src');
    } catch(error) {
      if (generation !== state.generation) return;
      uncertainWrite = Boolean(window.NativeAdminWorkbench && error.code === 'API_RESPONSE_UNCERTAIN');
      message(uncertainWrite ? '結果尚未確認，請關閉視窗並回快照清單核對，不要直接重送。' :
        error.message || '目前無法退回收據。',true);
    } finally { finishPending?.(); finishWrite(generation,uncertainWrite); }
  }
  function clearNativeQueue() {
    if (!window.NativeAdminWorkbench) return;
    queueGeneration++; verifyBeforeWrite=false;
    close(true); closeRecord();
    if (el('accessibleAdminForm')) lock(false);
    state.options=null; state.submissions=[]; state.records=[]; state.filter='pending';
    // Remove private record text, not only image sources or visible rows.
    el('accessibleAdminModal')?.remove(); el('accessibleAdminRecordModal')?.remove();
    renderQueue();
    if (el('accessibleAdminQueueStatus')) el('accessibleAdminQueueStatus').hidden=true;
    if (el('accessibleAdminQueueReload')) el('accessibleAdminQueueReload').hidden=true;
  }
  document.addEventListener('business-access-revoked',event=>{
    if(event.target.id==='accessibleAdminModal')close(true);
    if(event.target.id==='accessibleAdminRecordModal')closeRecord();
  });
  window.addEventListener('admin:accessible-receipts-updated', event => {
    state.submissions = Array.isArray(event.detail?.submissions) ? event.detail.submissions : [];
    state.records = Array.isArray(event.detail?.records) ? event.detail.records : state.submissions.map(receipt => ({...receipt,status:'awaiting_review',reviewStatus:'pending'}));
    renderQueue();
  });
  window.addEventListener('member-admin:booking-queue-mode-changed', event => {
    if(event.detail?.mode!== 'accessible')modeEpoch++;
    syncQueueMode();
    if (!window.NativeAdminWorkbench) return;
    if (event.detail?.mode === 'accessible') void refresh();
    else clearNativeQueue();
  });
  for (const name of ['native-admin:access-ended','member-admin-session-cleared','pagehide'])
    window.addEventListener(name,clearNativeQueue);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!el('accessibleAdminRecordModal')?.classList.contains('hidden')) closeRecord();
    else if (!el('accessibleAdminModal')?.classList.contains('hidden')) close();
  });
  const observer = new MutationObserver(ensureQueue);
  window.addEventListener('DOMContentLoaded', () => { ensureQueue(); observer.observe(document.body,{childList:true,subtree:true}); });
  window.addEventListener('pagehide', () => observer.disconnect());
  window.addEventListener('pageshow', () => observer.observe(document.body,{childList:true,subtree:true}));
})();
