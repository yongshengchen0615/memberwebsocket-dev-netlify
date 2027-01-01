(() => {
  'use strict';
  // Read-only: never grant, claim, transfer or redeem tickets from this widget.
  const states = new WeakMap();
  const surfaces = new Map([
    ['member', 'membership'], ['points', 'points'], ['event', 'events'],
    ['calendar', 'calendar'], ['booking', 'booking'],
  ]);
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

  function configuredMinutes(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function duration(minutes) {
    if (minutes < 60) return minutes + ' 分鐘';
    const rest = minutes % 60;
    return Math.floor(minutes / 60) + ' 小時' + (rest ? ' ' + rest + ' 分鐘' : '');
  }

  function thresholdLabel(tier) {
    const minutes = configuredMinutes(tier?.requiredServiceMinutes);
    return minutes === null ? '' : '門檻 ' + duration(minutes);
  }

  // Use the member's existing, authoritative progress. Never infer a rank
  // or recompute a member's difference from the public catalogue.
  function ownProgressLabel(profile, tiers) {
    const raw = profile?.tierProgress;
    if (!raw || typeof raw !== 'object') return '';
    const currentKey = String(profile?.tierKey || '');
    const current = tiers.find(tier => tier?.key === currentKey);
    const currentThreshold = configuredMinutes(current?.requiredServiceMinutes);
    const knownCurrent = configuredMinutes(raw.currentRequiredServiceMinutes);
    // Missing catalogue settings cannot be confused with the legacy profile's
    // default of zero. Only a real configured threshold, including explicit 0,
    // makes the member's old progress eligible to be displayed.
    if (currentThreshold === null || (knownCurrent !== null && currentThreshold !== knownCurrent)) return '';
    if (raw.isHighestTier === true) {
      const newerTier = tiers.some(tier => configuredMinutes(tier?.requiredServiceMinutes) > currentThreshold);
      return !newerTier && !raw.nextTierKey && !raw.nextTierLabel ? '已達最高階級' : '';
    }
    const next = tiers.find(tier => tier?.key === raw.nextTierKey);
    const nextThreshold = configuredMinutes(next?.requiredServiceMinutes);
    const knownNext = configuredMinutes(raw.nextRequiredServiceMinutes);
    const remaining = configuredMinutes(raw.remainingServiceMinutes);
    const nextName = String(raw.nextTierLabel || '').trim();
    // A refreshed merchant catalogue can be newer than the member profile.
    // Hide a contradictory estimate until the profile itself is refreshed.
    if (!nextName || knownCurrent === null || nextThreshold === null ||
        knownNext === null || remaining === null || remaining > knownNext ||
        nextThreshold !== knownNext || String(next.label || '').trim() !== nextName) return '';
    return remaining === 0 ? '已達 ' + nextName + ' 門檻，請重新整理確認'
      : '距 ' + nextName + ' 還差 ' + duration(remaining);
  }

  function updateProgressNode(node, label) {
    node.textContent = label;
    node.hidden = !label;
    const button = node.parentElement;
    if (button?.tagName === 'BUTTON' && button.dataset.monthlyAriaBase) {
      button.setAttribute('aria-label', button.dataset.monthlyAriaBase + (label ? '，' + label : ''));
    }
  }

  function ownProgressNode(className, label) {
    const node = element('span', className);
    node.dataset.memberMonthlyOwnProgress = '';
    updateProgressNode(node, label);
    return node;
  }

  function updateOwnProgress(root, state) {
    const tiers = Array.isArray(state.data?.tiers) ? state.data.tiers : [];
    const label = ownProgressLabel(state.profile, tiers);
    for (const node of Array.from(root.querySelectorAll?.('[data-member-monthly-own-progress]') || [])) {
      updateProgressNode(node, label);
    }
  }

  function privilegeRows(perks, bookingEnabled, configured) {
    const rows = [];
    function add(label, value, unit, condition, rule, examples, display) {
      // An explicit same-day policy is meaningful. Zero caps and rates are not.
      if (value >= 0 && Number.isInteger(value) && (value > 0 || label === '最少提前預約')) {
        rows.push({label, display:display || value + unit, condition, rule, examples});
      }
    }

    const point = Number(perks.pointTicketsPerUse);
    const ticket = Number(perks.eventTicketsPerDay);
    const bookingTicket = bookingEnabled && configured === true;
    const ticketRule = '須符合持券及使用條件。商家另設上限時取較低值。單次也不能超過當日剩餘額度。'
      + (!bookingEnabled ? '' : '同一天的預約與核銷共用額度。預約用券須選活動專屬技師。若商家及個人設定允許選一般技師，仍保留券，本次不能用。');
    const ticketCondition = bookingTicket ? '預約用券須選活動專屬技師' : '依當日額度與持券條件使用';
    add('集點卡券每日最多使用', point, ' 張', ticketCondition, ticketRule,
      [[bookingTicket ? '當日已預留 1 張' : '當日已使用 1 張', '當日最多再使用 ' + (point - 1) + ' 張']]);
    add('活動券每日最多使用', ticket, ' 張', ticketCondition, ticketRule,
      [['今天已使用 ' + ticket + ' 張', '今天不能再使用']]);

    const last = Number(perks.maxOnlineBookingDays);
    add('最遠線上預約', last, ' 天', '仍受開放月份與班表限制',
      '商家另設月份上限時，取較早的截止日。實際可約時段依營業日、技師班表與名額為準。',
      [['未受月份限制時', '最遠 ' + last + ' 天後']]);
    if (perks.minOnlineBookingDays != null) {
      const first = Number(perks.minOnlineBookingDays);
      add('最少提前預約', first, ' 天', '以商家營業日及名額為準',
        '達到提前天數後，仍須選擇有空位的時段。',
        [['今天預約', first === 0 ? '最早今天' : '最早 ' + first + ' 天後']]);
    }

    function reward(label, value, unit, condition, rule, examples) {
      // A failed read (null) is different from a merchant with no designation.
      // Older catalogues omit this field. State the prerequisite in all cases.
      if (configured === false || configured === null) {
        const unavailable = unit === ' 點' ? '暫不提供此點數獎勵' : '暫不提供此時數獎勵';
        const reason = configured === null ? '尚未確認活動專屬技師設定，請更新後再查看。'
          : '尚未設定活動專屬技師，' + unavailable + '。';
        add(label, value, unit, configured === null ? '請更新後再查看' : '尚未設定活動專屬技師',
          reason, [], configured === null ? '設定確認中' : unavailable);
        return;
      }
      add(label, value, unit, condition, rule + '未設定活動專屬技師時不發放。', examples, '+' + value + unit);
    }
    const activity = Number(perks.activityBonusPercent);
    reward('會員活動服務時數加成', activity, '%', '須完成活動專屬技師的合格服務',
      '須符合會員活動條件。依結算服務分鐘計算，四捨五入到整分鐘。同一筆不重複加成。只增加階級累積分鐘，不延長服務時間。',
      [60,90,120].map(minutes => [minutes + ' 分鐘服務', '階級累積 ' + (minutes + Math.round(minutes * activity / 100)) + ' 分鐘']));
    const friend = Number(perks.friendBookingBonusPercent);
    const friendMinutes = Math.floor(60 * friend / 100);
    reward('回饋好友時數', friend, '%', '本人完成活動專屬技師服務，回饋同店有效好友',
      '不論誰邀請誰，會員本人預約活動專屬技師並完成合格服務後才結算。同店所有有效好友按各自的階級比例獲得時數。不足 1 分鐘不計。'
      + '好友關係須在預約前成立，結算時仍有效。一般技師、取消、爽約或未完成都不計。',
      [['本人完成 60 分鐘服務，好友回饋 ' + friend + '%', '此階好友額外累積 ' + friendMinutes + ' 分鐘']]);
    const companion = Number(perks.companionBookingBonusPercent);
    reward('好友同行加贈時數', companion, '%', '第一位本人完成活動專屬技師服務，同行好友也須完成',
      '你須是第一位預約人，本人預約活動專屬技師並完成合格服務。第二位起只計有效好友實際完成服務的分鐘數。時數依你的階級比例加贈給你。'
      + '非好友、爽約和取消不計。本人選一般技師時，好友選專屬技師也無法替代。',
      [['本人及好友皆符合，好友完成 60 分鐘', '本人額外累積 ' + Math.floor(60 * companion / 100) + ' 分鐘']]);
    const extra = Number(perks.activityBonusPoints);
    reward('會員活動額外獎勵點數', extra, ' 點', '限符合活動與集點卡資格的服務',
      '預約活動專屬技師並完成合格服務後才結算。每張適用的集點卡各計一次。',
      [['完成合格服務', '符合資格的集點卡 +' + extra + ' 點']]);
    return rows;
  }

  function privilegeExample(pairs) {
    const examples = element('span', 'member-monthly-privilege-examples');
    examples.append(element('strong', 'member-monthly-privilege-example-label', '情境範例'));
    for (const [from, to] of pairs) {
      const row = element('span', 'member-monthly-privilege-example');
      const arrow = element('span', 'member-monthly-privilege-example-arrow', '→');
      arrow.setAttribute('aria-hidden', 'true');
      row.append(element('span', '', from), arrow, element('strong', '', to));
      examples.append(row);
    }
    return examples;
  }

  function privilegeItem({label, display, condition, rule, examples}) {
    const item = element('div', 'member-monthly-privilege-item');
    const description = element('dd', 'member-monthly-privilege-description');
    const details = element('details', 'member-monthly-privilege-explanation');
    const disclosure = element('summary', '', '查看說明');
    disclosure.setAttribute('aria-label', label + '：查看說明');
    const explanation = element('p');
    for (const sentence of rule.match(/[^。]+。?/g)) {
      explanation.append(element('span', 'member-monthly-privilege-rule', sentence));
    }
    details.append(disclosure, explanation);
    if (examples.length) explanation.append(privilegeExample(examples));
    description.append(element('span', 'member-monthly-privilege-condition', condition), details);
    item.append(element('dt', '', label), element('dd', 'member-monthly-privilege-value', display), description);
    return item;
  }

  function tierSection(tier, currentTier, ownProgress, data) {
    const section = element('section', 'member-monthly-tier');
    section.dataset.tierKey = String(tier.key || '');
    section.dataset.membershipTierStyle = cardStyle(tier.styleKey);
    if (tier.key === currentTier) section.classList.add('is-current');
    const heading = element('div', 'member-monthly-tier-heading');
    heading.append(element('h4', '', tier.label || '會員階級'));
    if (tier.key === currentTier) heading.append(element('span', 'member-monthly-current-tag', '目前階級'));
    else {
      const current = data.tiers.findIndex(item => item.key === currentTier);
      const higher = current >= 0 && data.tiers.indexOf(tier) > current;
      heading.append(element('span', 'member-monthly-preview-tag', higher ? '升階後仍須符合條件' : '其他階級預覽'));
    }
    const threshold = thresholdLabel(tier);
    if (threshold) heading.append(element('span', 'member-monthly-tier-threshold', threshold));
    if (tier.key === currentTier) heading.append(ownProgressNode('member-monthly-tier-progress', ownProgress));
    section.append(heading);
    if (tier.privileges && typeof tier.privileges === 'object') {
      const rows = privilegeRows(tier.privileges, data.bookingEnabled !== false, data.exclusiveTechnicianConfigured);
      if (rows.length > 0) {
        const group = element('section', 'member-monthly-privilege-group');
        group.append(element('h5', 'member-monthly-privilege-title', '會員專屬禮遇'));
        const list = element('dl', 'member-monthly-privilege-grid');
        for (const row of rows) list.append(privilegeItem(row));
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
    const ownProgress = ownProgressLabel(state.profile, tiers);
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
        const threshold = thresholdLabel(tier);
        button.dataset.monthlyAriaBase = fullLabel + '，' + count + ' 項優惠' + (tier.key === currentTier ? '，目前會員階級' : '') + (threshold ? '，' + threshold : '');
        button.setAttribute('aria-label', button.dataset.monthlyAriaBase);
        if (tier.key === currentTier) button.classList.add('is-current');
        button.append(element('span', 'member-monthly-tab-label', shortLabel), element('span', 'member-monthly-tab-count', count));
        if (threshold) button.append(element('span', 'member-monthly-tab-threshold', threshold));
        if (tier.key === currentTier) {
          const progress = ownProgressNode('member-monthly-tab-progress', ownProgress);
          button.append(progress);
          updateProgressNode(progress, ownProgress);
        }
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
    if (target) target.replaceChildren(...(selected ? [tierSection(selected, currentTier, ownProgress, data)] : []));
    const status = root.querySelector('[data-member-monthly-tier-status]');
    if (status) status.textContent = tiers.length ? '本月優惠不受加入活動日曆設定影響。各階僅供預覽，領取或使用仍須核對持券狀態與資格。' : '本月尚無階級優惠資料';
  }

  function grantScope(features) {
    return features && JSON.stringify([features.membership, features.points, features.events, features.calendar, features.booking]);
  }

  function taipeiMonth() {
    return new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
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
          if (root.open && state.ready) {
            if (state.month !== taipeiMonth()) {
              // Rebind before reading so a pending prior-month response becomes stale.
              const business = String(window.BusinessContext?.slug || state.config.business || '');
              if (business !== state.business) context(root, null, null, null, state.clientType);
              else void bind(root, state.config, state.idToken, state.profile, state.clientType);
            } else if (state.loadedKey !== state.key || Date.now() - state.loadedAt > STALE_MS) {
              void load(root, state);
            }
          }
        });
      }
      const button = root.querySelector('[data-member-monthly-tier-reload]');
      if (button) button.onclick = () => { if (state.ready) void load(root, state, true); };
    }
    const clientType = String(surface || 'member');
    const features = config?.grantedFeatures;
    const permitted = surfaces.has(clientType) && features?.membership !== false
      && features?.[surfaces.get(clientType)] !== false && Boolean(config && idToken && profile && profile.lineUserId)
      && String(profile?.status || '').toLowerCase() === 'active'
      && profile?.membershipRequired !== true && profile?.profileComplete !== false
      && config?.membershipTierEnabled !== false && profile?.membershipTierEnabled !== false;
    const business = String(window.BusinessContext?.slug || config?.business || '');
    const currentMonth = taipeiMonth();
    // Invalidate in-flight and cached offers when their feature grants change.
    const scope = grantScope(features);
    const key = permitted ? JSON.stringify([config.supabaseUrl, business, idToken, profile.lineUserId, profile.tierKey, clientType, currentMonth, scope]) : '';
    if (state.key !== key || !permitted) {
      state.generation += 1;
      state.tourRetry = null;
      state.failedRefresh = false;
      state.key = key;
      if (state.month && state.month !== currentMonth) {
        const month = root.querySelector('[data-member-monthly-tier-month]');
        if (month) month.textContent = '本月';
      }
      state.month = currentMonth;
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
      if (target) {
        target.replaceChildren();
        target.setAttribute('aria-busy', 'false');
      }
      if (tabs) tabs.replaceChildren();
      if (status) status.textContent = permitted ? '展開後載入當月優惠' : '會員資格啟用後可查看當月優惠';
      if (teaser) teaser.textContent = root.open ? '收合內容' : '展開查看';
      const button = root.querySelector('[data-member-monthly-tier-reload]');
      if (button) button.disabled = false;
    }
    state.ready = permitted;
    state.scope = scope;
    state.config = permitted ? config : null;
    state.idToken = permitted ? idToken : null;
    state.profile = permitted ? profile : null;
    if (permitted && state.data) updateOwnProgress(root, state);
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

  // BusinessContext updates bound configs before announcing grant changes.
  // Never authorize from event data or restore a previously revoked binding.
  window.addEventListener?.('business:features-changed', () => {
    for (const root of document.querySelectorAll('[data-member-monthly-tier-widget]')) {
      const state = states.get(root);
      if (!state?.ready) continue;
      if (window.BusinessContext?.slug && window.BusinessContext.slug !== state.business) {
        context(root, null, null, null, state.clientType);
      } else if (state.scope !== grantScope(state.config.grantedFeatures)) {
        void bind(root, state.config, state.idToken, state.profile, state.clientType);
      }
    }
  });

  window.MemberMonthlyTierBenefits = Object.freeze({bind, refresh, afterPendingRender});
})();
