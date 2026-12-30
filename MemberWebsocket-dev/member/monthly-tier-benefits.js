(() => {
  'use strict';
  // Read-only: never grant, claim, transfer or redeem tickets from this widget.
  const states = new WeakMap();
  const surfaces = new Set(['member', 'points', 'event', 'calendar', 'booking']);
  const STALE_MS = 120000;
  const CARD_STYLE_KEYS = new Set(['forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry']);
  function cardStyle(value) {
    const key = String(value || '');
    return CARD_STYLE_KEYS.has(key) ? key : 'forest';
  }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = String(value);
    return node;
  }

  function shortDate(value) {
    const date = String(value || '');
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(5, 7) + '/' + date.slice(8, 10) : '';
  }

  function dateLabel(item) {
    const start = shortDate(item.startsOn);
    const end = shortDate(item.endsOn);
    if (start && end) return start === end ? start : start + '–' + end;
    if (start) return start + ' 起';
    if (end) return '至 ' + end;
    return '依活動公告';
  }

  function tierSection(tier, currentTier) {
    const section = element('section', 'member-monthly-tier');
    section.dataset.tierKey = String(tier.key || '');
    section.dataset.membershipTierStyle = cardStyle(tier.styleKey);
    if (tier.key === currentTier) section.classList.add('is-current');
    const heading = element('div', 'member-monthly-tier-heading');
    heading.append(element('h4', '', tier.label || '會員階級'));
    if (tier.key === currentTier) heading.append(element('span', 'member-monthly-current-tag', '目前階級'));
    section.append(heading);
    if (tier.privileges && typeof tier.privileges === 'object') {
      // An unset (0) privilege is not a benefit to advertise.
      const perks = tier.privileges;
      const friendRate = Number(perks.friendBookingBonusPercent);
      const rows = [
        ['集點卡券每日最多使用', Number(perks.pointTicketsPerUse), ' 張', ''],
        ['活動券每日最多使用', Number(perks.eventTicketsPerDay), ' 張', ''],
        ['最遠線上預約', Number(perks.maxOnlineBookingDays), ' 天', ''],
        ...(perks.minOnlineBookingDays == null ? [] : [['最少提前預約', Number(perks.minOnlineBookingDays), ' 天', '']]),
        ['會員活動服務時數加成', Number(perks.activityBonusPercent), '%', '+',
          '完成符合會員活動條件的預約後，依你的階級比例加贈服務時數。以結算時計入的服務分鐘數乘上比例，四捨五入到整分鐘；同一筆預約不因符合多個活動而重複加成。'],
        ['回饋好友時數', friendRate, '%', '+',
          `不論誰邀請誰，會員本人預約活動專屬技師並完成合格服務後，同店所有有效好友都按各自的階級比例獲得時數，不足 1 分鐘不計。好友關係須在預約前成立，結算時仍有效。例如好友完成 60 分鐘的合格服務，按本階級的 ${friendRate}% 可得 ${Math.floor(60 * friendRate / 100)} 分鐘。`],
        ['好友同行加贈時數', Number(perks.companionBookingBonusPercent), '%', '+',
          '你須是第一位預約人，本人預約活動專屬技師並完成合格服務。第二位起只計有效好友實際完成服務的分鐘數，依你的階級比例加贈給你。'],
        ['會員活動額外獎勵點數', Number(perks.activityBonusPoints), ' 點', '+']
      ].filter(([label, value]) => Number.isInteger(value) && (value > 0 || label === '最少提前預約'));
      if (rows.length > 0) {
        const group = element('section', 'member-monthly-privilege-group');
        group.append(element('h5', 'member-monthly-privilege-title', '會員專屬禮遇'));
        const list = element('dl', 'member-monthly-privilege-grid');
        for (const [label, value, unit, prefix, explanation] of rows) {
          const item = element('div', 'member-monthly-privilege-item');
          item.append(element('dt', '', label), element('dd', 'member-monthly-privilege-value', prefix + value + unit));
          if (explanation) {
            const description = element('dd', 'member-monthly-privilege-description');
            const details = element('details', 'member-monthly-privilege-explanation');
            const disclosure = element('summary', '', '查看說明');
            disclosure.setAttribute('aria-label', label + '：查看說明');
            details.append(disclosure, element('p', '', explanation));
            description.append(details);
            item.append(description);
          }
          list.append(item);
        }
        group.append(list);
        section.append(group);
      }
    }
    const offers = Array.isArray(tier.offers) ? tier.offers : [];
    // Render two compact sections without hiding or truncating any offer.
    const categories = [
      { kind: 'ticket', label: '票卷', empty: '本月尚無票卷' },
      { kind: 'activity', label: '會員活動', empty: '本月尚無會員活動' }
    ];
    for (const category of categories) {
      const entries = offers.filter(offer => offer && offer.kind === category.kind);
      const group = element('section', 'member-monthly-offer-group');
      group.dataset.monthlyOfferKind = category.kind;
      const header = element('div', 'member-monthly-offer-group-heading');
      header.append(
        element('h5', 'member-monthly-offer-group-title', category.label),
        element('span', 'member-monthly-offer-group-count', entries.length + ' 項')
      );
      group.append(header);
      if (!entries.length) {
        group.append(element('p', 'member-monthly-tier-empty', category.empty));
      } else {
        const list = element('ul', 'member-monthly-tier-list');
        for (const offer of entries) {
          const item = element('li', 'member-monthly-offer');
          item.append(
            element('strong', 'member-monthly-offer-title', offer.title || '未命名活動'),
            element('small', 'member-monthly-offer-date', dateLabel(offer))
          );
          list.append(item);
        }
        group.append(list);
      }
      section.append(group);
    }
    return section;
  }

  function updateHeadingTier(root, profile, tiers) {
    const badge = root.querySelector('[data-member-monthly-current-tier]');
    if (!badge) return;
    const currentKey = String(profile?.tierKey || '');
    const fromCatalogue = Array.isArray(tiers) ? tiers.find(tier => String(tier?.key || '') === currentKey) : null;
    // The server profile drives the member card and this heading alike. The
    // catalogue is only a fallback for clients missing the optional tier fields.
    const name = String(profile?.tier || fromCatalogue?.label || '').trim();
    const text = badge.querySelector('.member-monthly-heading-tier-name');
    if (text) text.textContent = name;
    badge.hidden = !name;
    if (!name) {
      badge.removeAttribute('data-membership-tier-style');
      badge.removeAttribute('aria-label');
      return;
    }
    const profileStyle = String(profile?.tierStyleKey || '');
    const style = CARD_STYLE_KEYS.has(profileStyle) ? profileStyle : fromCatalogue?.styleKey;
    badge.dataset.membershipTierStyle = cardStyle(style);
    badge.setAttribute('aria-label', '目前會員階級：' + name);
  }

  function render(root, state) {
    const data = state.data;
    const tiers = Array.isArray(data && data.tiers) ? data.tiers : [];
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(data && data.month || '')) ? data.month : '';
    const monthNode = root.querySelector('[data-member-monthly-tier-month]');
    if (monthNode) monthNode.textContent = month ? month.slice(0,4) + ' 年 ' + Number(month.slice(5)) + ' 月' : '本月';
    const teaser = root.querySelector('[data-member-monthly-tier-teaser]');
    if (teaser) teaser.textContent = root.open ? '收合內容' : '展開查看';
    const currentTier = String(state.profile.tierKey || 'general');
    updateHeadingTier(root, state.profile, tiers);
    if (!tiers.some(tier => tier.key === state.selected)) state.selected = currentTier;
    if (!tiers.some(tier => tier.key === state.selected)) state.selected = tiers[0] && tiers[0].key || 'general';
    const tabTarget = root.querySelector('[data-member-monthly-tier-tabs]');
    if (tabTarget) {
      const buttons = tiers.map(tier => {
        const count = Array.isArray(tier.offers) ? tier.offers.length : 0;
        const fullLabel = String(tier.label || '階級');
        const shortLabel = fullLabel.replace(/會員$/, '');
        const button = element('button', 'member-monthly-tab');
        button.type = 'button';
        button.dataset.tierKey = String(tier.key || '');
        button.dataset.membershipTierStyle = cardStyle(tier.styleKey);
        button.setAttribute('aria-pressed', String(tier.key === state.selected));
        button.setAttribute('aria-label', fullLabel + '，' + count + ' 項優惠' + (tier.key === currentTier ? '，目前會員階級' : ''));
        if (tier.key === currentTier) button.classList.add('is-current');
        button.append(element('span', 'member-monthly-tab-label', shortLabel), element('span', 'member-monthly-tab-count', count));
        button.onclick = () => {
          state.tourRetry = null;
          state.selected = String(tier.key || '');
          render(root, state);
        };
        return button;
      });
      tabTarget.replaceChildren(...buttons);
    }
    const target = root.querySelector('[data-member-monthly-tier-overview]');
    const selected = tiers.find(tier => tier.key === state.selected);
    if (target) target.replaceChildren(...(selected ? [tierSection(selected, currentTier)] : []));
    const status = root.querySelector('[data-member-monthly-tier-status]');
    if (status) status.textContent = tiers.length ? '本月優惠不受加入活動日曆設定影響；各階級內容僅供預覽，領取或使用仍須符合資格；選擇階級切換' : '本月尚無階級優惠資料';
  }

  function context(root, config, idToken, profile, surface) {
    if (!root || typeof root.querySelector !== 'function') return null;
    let state = states.get(root);
    if (!state) {
      state = {generation:0, key:'', ready:false, loadedKey:'', loadedAt:0, pendingKey:'', pendingPromise:null, selected:'', data:null};
      states.set(root, state);
      if (typeof root.addEventListener === 'function') {
        root.addEventListener('toggle', () => {
          const teaser = root.querySelector('[data-member-monthly-tier-teaser]');
          if (teaser) teaser.textContent = root.open ? '收合內容' : '展開查看';
          if (root.open && state.ready && (state.loadedKey !== state.key || Date.now() - state.loadedAt > STALE_MS)) {
            void load(root, state);
          }
        });
      }
      const button = root.querySelector('[data-member-monthly-tier-reload]');
      if (button) button.onclick = () => { if (state.ready) void load(root, state, true); };
    }
    const clientType = String(surface || 'member');
    const permitted = surfaces.has(clientType) && Boolean(config && idToken && profile && profile.lineUserId)
      && String(profile?.status || '').toLowerCase() === 'active'
      && profile?.membershipRequired !== true && profile?.profileComplete !== false
      && config?.membershipTierEnabled !== false && profile?.membershipTierEnabled !== false;
    const business = String(window.BusinessContext?.slug || config?.business || '');
    const currentMonth = new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
    const key = permitted ? JSON.stringify([config.supabaseUrl, business, idToken, profile.lineUserId, profile.tierKey, clientType, currentMonth]) : '';
    if (state.key !== key || !permitted) {
      state.generation += 1;
      state.tourRetry = null;
      state.failedRefresh = false;
      state.key = key;
      state.data = null;
      state.loadedKey = '';
      state.pendingKey = '';
      state.pendingPromise = null;
      state.loadedAt = 0;
      state.selected = String(profile?.tierKey || 'general');
      const target = root.querySelector('[data-member-monthly-tier-overview]');
      const tabs = root.querySelector('[data-member-monthly-tier-tabs]');
      const status = root.querySelector('[data-member-monthly-tier-status]');
      const teaser = root.querySelector('[data-member-monthly-tier-teaser]');
      if (target) target.replaceChildren();
      if (tabs) tabs.replaceChildren();
      if (status) status.textContent = permitted ? '展開後載入當月優惠' : '會員資格啟用後可查看當月優惠';
      if (teaser) teaser.textContent = root.open ? '收合內容' : '展開查看';
      const button = root.querySelector('[data-member-monthly-tier-reload]');
      if (button) button.disabled = false;
    }
    state.ready = permitted;
    state.config = config;
    state.idToken = idToken;
    state.profile = profile;
    updateHeadingTier(root, permitted ? profile : null, permitted ? state.data?.tiers : null);
    state.clientType = clientType;
    state.business = business;
    root.hidden = !permitted;
    if (!permitted && root.open) root.open = false;
    return state;
  }

  function load(root, state, manual = false) {
    if (!state || !state.ready) return Promise.resolve();
    if (state.pendingKey === state.key && state.pendingPromise) return state.pendingPromise;
    // Only the next explicit update may restore the pre-practice tab. A second
    // failure, an automatic refresh or a different binding consumes the intent.
    const retry = manual && state.tourRetry?.valid() ? state.tourRetry : null;
    state.tourRetry = null;
    state.failedRefresh = false;
    const request = ++state.generation;
    const status = root.querySelector('[data-member-monthly-tier-status]');
    const target = root.querySelector('[data-member-monthly-tier-overview]');
    const tabs = root.querySelector('[data-member-monthly-tier-tabs]');
    const button = root.querySelector('[data-member-monthly-tier-reload]');
    if (target) target.replaceChildren();
    if (tabs) tabs.replaceChildren();
    if (status) status.textContent = '正在載入本月優惠…';
    if (target) target.setAttribute('aria-busy', 'true');
    if (button) button.disabled = true;
    let response;
    try {
      response = state.clientType === 'booking'
        ? window.BookingSystem.monthlyTierBenefits(state.config, state.idToken)
        : window.MemberSystem.request(state.config, state.clientType, state.idToken, 'user.member.monthly-tier-benefits');
    } catch (error) { response = Promise.reject(error); }
    const key = state.key;
    const business = state.business;
    const promise = Promise.resolve(response).then(data => {
      if (request !== state.generation || window.BusinessContext?.slug && window.BusinessContext.slug !== business) return;
      if (!data || !Array.isArray(data.tiers)) throw Error('優惠清單格式不正確');
      state.data = data;
      state.loadedKey = key;
      state.loadedAt = Date.now();
      if (retry?.valid() && data.tiers.some(tier => tier.key === retry.key)) state.selected = retry.key;
      render(root, state);
    }).catch(error => {
      if (request !== state.generation) return;
      // Booking reports the API code without the HTTP status. Do not retain
      // intent on a denied read or when the widget never had a valid tier list.
      state.failedRefresh = state.loadedKey === key && (error?.status === 503 ||
        ['API_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'NETWORK_ERROR', 'API_TIMEOUT', 'SERVICE_TIMEOUT'].includes(error?.code));
      state.data = null;
      state.loadedKey = '';
      if (status) status.textContent = error?.code === 'FEATURE_DISABLED'
        ? '商家尚未開放階級優惠預覽'
        : '當月優惠載入失敗，請點擊「更新」重試。';
    }).finally(() => {
      if (request === state.generation) {
        if (target) target.setAttribute('aria-busy', 'false');
        if (button) button.disabled = false;
      }
      if (state.pendingPromise === promise) { state.pendingPromise = null; state.pendingKey = ''; }
    });
    state.pendingKey = key;
    state.pendingPromise = promise;
    return promise;
  }

  function bind(root, config, idToken, profile, surface = 'member') {
    const state = context(root, config, idToken, profile, surface);
    if (state?.ready && root.open && (state.loadedKey !== state.key || Date.now() - state.loadedAt > STALE_MS)) {
      return load(root, state);
    }
    return Promise.resolve();
  }

  // Explicit refresh stays callable by QA and the refresh button; portal boot
  // calls bind() instead, so closed widgets cost no extra API request.
  function refresh(root, config, idToken, profile, surface = 'member') {
    return load(root, context(root, config, idToken, profile, surface));
  }

  // Never retain the full view callback (including expanded details) for a retry.
  function afterPendingRender(root, callback, retry) {
    const state = states.get(root);
    if (!state?.ready) return;
    const generation = state.generation;
    const rememberRetry = () => {
      if (state.failedRefresh && retry?.valid()) state.tourRetry = retry;
    };
    if (!state.pendingPromise) return rememberRetry();
    state.pendingPromise.then(() => {
      if (state.generation !== generation || !state.ready) return;
      if (state.loadedKey === state.key) callback();
      else rememberRetry();
    });
  }

  window.MemberMonthlyTierBenefits = Object.freeze({bind, refresh, afterPendingRender});
})();
