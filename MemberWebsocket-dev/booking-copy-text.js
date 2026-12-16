// One formatter shared by the management clipboard and LINE delivery.
(function (root) {
  'use strict';
  function genderLabel(gender) {
    return gender === 'male' ? '男' : gender === 'female' ? '女' : '未填';
  }
  function contactGenderLabel(salutation) {
    return genderLabel(salutation === 'mr' ? 'male' : salutation === 'ms' ? 'female' : '');
  }
  function bookingPersonSalutation(booking) {
    return String(booking?.bookingPersonSalutation ?? booking?.recordedContactSalutation ?? '');
  }
  function participantGender(participant, index, firstGender) {
    const recorded = participant?.gender;
    if (recorded === 'male' || recorded === 'female') return recorded;
    return Number(participant?.position || index + 1) === 1 && (firstGender === 'male' || firstGender === 'female') ? firstGender : '';
  }
  function cleanClipboardField(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  }
  function formatClipboardPhone(value) {
    const phone = cleanClipboardField(value);
    const compact = phone.replace(/[()\s.\-－—]/g, '');
    const taiwanMobile = /^(?:\+?8860?9|09)(\d{8})$/.exec(compact);
    return taiwanMobile ? `09${taiwanMobile[1]}` : phone || '—';
  }
  function format(b, clipboard = false, {includePhone = true} = {}) {
    const names = ['第一','第二','第三','第四','第五','第六','第七','第八','第九','第十'];
    const field = clipboard ? cleanClipboardField : value => String(value ?? '');
    const date = field(b.bookingDate) || '—';
    const startDate = String(b.startAt || '').slice(0,10) || date;
    const endDate = String(b.endAt || '').slice(0,10) || date;
    const phone = String(b.phone || '—').replace(/[\s()－—-]/g,'') || '—';
    const participants = Array.isArray(b.participants) ? b.participants : [];
    const lines = clipboard
      ? [`日期：${date}`, `時間：${(field(b.startTime) || '—').slice(0,5)}`,
        ...(b.omitContact === true ? ['預約來源：櫃檯人員'] :
          [`預約人：${field(b.name) || '未取得預約人資料'}`, ...(includePhone ? [`電話：${formatClipboardPhone(b.phone)}`] : [])]),
        `預約人數：${Math.max(1,Number(b.partySize || participants.length || 1))} 位`, ...(participants.length ? [''] : [])]
      : [`營業日 ${date}｜${(field(b.startTime) || '—').slice(0,5)}–${String(b.endTime || '—').slice(0,5)}${endDate > startDate ? '（隔日）' : ''}`,
        String(b.name || '未取得預約人資料'), `電話：${phone}`,
        `預約人數：${Math.max(1,Number(b.partySize || participants.length || 1))} 位`, ''];
    participants.forEach((p,i) => {
      const items = (Array.isArray(p.items) ? p.items : []).map(x => {
        const title = field(x.serviceTitle || '預約項目').trim();
        const quantity = Math.max(1,Number(x.quantity || 1));
        return quantity > 1 ? `${title} × ${quantity}` : title;
      }).join('、') || (clipboard ? field(p.missingItemsLabel) : '') || '—';
      const position = clipboard && Number.isSafeInteger(p.position) && p.position > 0 ? p.position : i + 1;
      lines.push(`${names[position-1] || `第 ${position} `}位預約`,...(clipboard ? [`性別：${genderLabel(participantGender(p,i,b.firstParticipantGender))}`] : []),`預約項目：${items}`,`預約技師：${field(p.technicianName || '現場安排').replace(/（主要技師）/g,'').trim() || '現場安排'}`);
      if (String(p.memberNote || '').trim()) lines.push(`個別備註：${field(p.memberNote).trim()}`);
      if(i < participants.length-1) lines.push('');
    });
    if (String(b.adminNote || '').trim()) lines.push('', `管理端說明：${field(b.adminNote).trim()}`);
    return lines.join('\n');
  }
  const withCancellationHeader = (text) => text ? '------取消預約-----\n'+text : '';
  const validBusiness = (value) => typeof value === 'string' &&
    value.length <= 40 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
  function frontdeskRouteForStore(projection, business) {
    const desk = projection?.frontdesk;
    if (!validBusiness(business) || projection?.business !== business || desk?.enabled !== true ||
        desk.sharedOutboundOnly === true || !/^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$/.test(desk.liffId || '') ||
        desk.liffId.split('-',1)[0] !== desk.loginChannelId) return '';
    return `https://liff.line.me/${desk.liffId}?business=${business}`;
  }
  // Supply only a route resolved for this booking by the authorized caller.
  // Never copy booking IDs, login markers or arbitrary redirect parameters.
  function withFrontdeskLink(text, route, business) {
    if (!text || typeof route !== 'string' || !/^https:\/\/liff\.line\.me\/\d{5,30}-[A-Za-z0-9_-]+\?/.test(route) ||
        !validBusiness(business)) return text;
    try {
      const url = new URL(route);
      const params = url.searchParams;
      const keys = [...params.keys()];
      const source = params.get('business');
      if (url.origin !== 'https://liff.line.me' || url.hash ||
          !/^\/[0-9]{5,30}-[A-Za-z0-9_-]+$/.test(url.pathname) ||
          keys.length !== new Set(keys).size || keys.some(key => !['business', 'targetBusiness'].includes(key)) ||
          !validBusiness(source) ||
          (params.has('targetBusiness') ? params.get('targetBusiness') : source) !== business) return text;
      return text+'\n\n櫃檯入口：\n'+url.href;
    } catch { return text; }
  }
  // Prepare the backend-projected public entrance before the clipboard gesture.
  // Entries are keyed by deployment and merchant, never by the current tab URL.
  const entrances = new Map();
  function entryKey(config, business) {
    if (!validBusiness(business) || (config?.business && config.business !== business)) return '';
    try {
      const url = new URL(config.supabaseUrl);
      return url.protocol === 'https:' && /^[a-z0-9]+[.]supabase[.]co$/.test(url.hostname) &&
        !url.username && !url.password && !url.port && url.pathname === '/' && !url.search && !url.hash
        ? url.origin + '/' + business : '';
    } catch { return ''; }
  }
  function prepareFrontdesk(config, business) {
    const key = entryKey(config,business);
    if (!key || typeof config.supabasePublishableKey !== 'string' || !config.supabasePublishableKey ||
        typeof root.fetch !== 'function') return;
    const old = entrances.get(key);
    if (old?.pending) return old.pending;
    if (old && old.expires > Date.now()) return;
    const current = {pending:null,expires:0,route:''};
    entrances.set(key,current);
    if (entrances.size > 32) entrances.delete(entrances.keys().next().value);
    current.pending = Promise.resolve().then(async () => {
      const response = await root.fetch(new URL('/functions/v1/frontdesk-api',config.supabaseUrl),{
        method:'POST',cache:'no-store',redirect:'error',
        signal:AbortSignal.timeout(2500),
        headers:{'Content-Type':'application/json',apikey:config.supabasePublishableKey},
        body:JSON.stringify({action:'frontdesk.public',business}),
      });
      if (response.ok) {
        const {ok,data} = await response.json();
        if (ok === true) current.route = frontdeskRouteForStore(data,business);
      }
    }).catch(() => {}).finally(() => {
      current.pending = null;
      current.expires = Date.now() + (current.route ? 60000 : 10000);
    });
    return current.pending;
  }
  const frontdeskChecking = '正在確認櫃檯入口…';
  const frontdeskReady = '請再按一次複製';
  function prepareClipboard(text,config,business) {
    const pending = prepareFrontdesk(config,business);
    if (pending) return {text:null,pending};
    const current = entrances.get(entryKey(config,business));
    return {text:withFrontdeskLink(text,current?.route,business),pending:null};
  }
  root.BookingCopyText = Object.freeze({format, withCancellationHeader, withFrontdeskLink, frontdeskRouteForStore, prepareFrontdesk, prepareClipboard, frontdeskChecking, frontdeskReady, genderLabel, contactGenderLabel, bookingPersonSalutation, participantGender, formatClipboard: (booking, options) => format(booking, true, options)});
})(globalThis);
