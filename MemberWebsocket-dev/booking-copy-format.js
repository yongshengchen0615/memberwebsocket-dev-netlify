(() => {
  'use strict';

  // An older cached admin loader can still request this script dynamically.
  if (window.bookingCopyFormatInstalled) return;
  window.bookingCopyFormatInstalled = true;

  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const participantNames = ['第一', '第二', '第三', '第四', '第五', '第六', '第七', '第八', '第九', '第十'];
  let configPromise = null;
  const workbenchCopies = new WeakMap();
  let onDemandEpoch=0;
  for(const event of ['member-admin:booking-queue-mode-changed','member-admin:native-cancellation-opened','native-admin:access-ended','pagehide'])
    window.addEventListener(event,()=>{onDemandEpoch++;});

  function completeRecord(record) {
    return Number.isInteger(record?.partySize) && record.partySize>0 &&
      Array.isArray(record.participants) && record.participants.length===record.partySize &&
      record.participants.every((person,index)=>Number(person?.position)===index+1 &&
        Array.isArray(person.items) && person.items.length &&
        person.items.every(item=>typeof item?.serviceTitle==='string'&&item.serviceTitle.trim()));
  }

  // Only rendered workbench records that passed the same-shop read bind here.
  // Nothing is cached in a DOM attribute, URL, clipboard preflight or storage.
  window.BookingCopyFormat = Object.freeze({
    bindWorkbenchRead(button, load, isCurrent) {
      const config=window.NativeAdminWorkbench?.getSession()?.config;
      if(!config?.business||typeof load!=='function'||typeof isCurrent!=='function')return false;
      const current=()=>button.isConnected&&isCurrent()&&window.NativeAdminWorkbench?.getSession()?.config===config;
      workbenchCopies.set(button,{load,config,current,repeat:null});
      return true;
    },
    bindWorkbenchRecord(button, record, isCurrent) {
      const config=window.NativeAdminWorkbench?.getSession()?.config;
      if (!config?.business || typeof isCurrent!=='function' || !isCurrent() ||
          !completeRecord(record)) return false;
      const current=()=>button.isConnected && isCurrent() &&
        window.NativeAdminWorkbench?.getSession()?.config===config;
      workbenchCopies.set(button,{record,config,current});
      void window.BookingCopyText?.prepareFrontdesk?.(config,config.business);
      return true;
    },
  });

  document.addEventListener('click', (event) => {
    const button = event.target?.closest?.('.booking-copy-button');
    if (!button) return;

    const card = button.closest('.booking-admin-booking, #bookingQueue > .booking-card');
    if (!card) return;

    // booking-summary.js also owns this button. Capture the click here so only the
    // participant-aware formatter writes to the clipboard.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (window.NativeAdminWorkbench) {
      const binding=workbenchCopies.get(button);
      if (binding) void (binding.load?copyWorkbenchOnDemand(button,binding):copyWorkbenchRecord(button,binding));
      return;
    }
    copyBooking(button, card).catch(() => setTemporaryLabel(button, '複製失敗'));
  }, true);

  document.addEventListener('click', (event) => {
    const button = event.target?.closest?.('.booking-id-copy-button');
    if (!button || button.disabled) return;
    const card = button.closest('.booking-admin-booking');
    const bookingId = String(card?.dataset.bookingId || '').trim();
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!bookingId) return setTemporaryLabel(button, '編號無法使用');
    button.disabled = true;
    copyText(bookingId)
      .then(() => setTemporaryLabel(button, '已複製'))
      .catch(() => setTemporaryLabel(button, '複製失敗'))
      .finally(() => { button.disabled = false; });
  }, true);

  async function copyWorkbenchOnDemand(button,binding) {
    const {load,config}=binding;
    const epoch=onDemandEpoch;
    const current=()=>binding.current()&&epoch===onDemandEpoch;
    if(button.disabled||!current())return;
    button.disabled=true;
    const label='複製預約內容';
    const show=(state)=>{if(current())button.textContent=state;};
    const forget=()=>{binding.repeat=null;};
    const routeRevision=()=>window.BookingCopyText?.frontdeskCopyRevision?.();
    try {
      if(binding.repeat&&binding.repeat.epoch===epoch&&binding.repeat.routeRevision===routeRevision()&&Date.now()<binding.repeat.until){
        const {text}=binding.repeat;
        forget();
        show(label);
        await copyText(text,current);
        if(current())setTemporaryLabel(button,'已複製');
        return;
      }
      forget();
      show('正在讀取預約資料…');
      // Start the clipboard operation during the explicit click. Browsers
      // without promise clipboard support get a short-lived, second gesture.
      let ready='',checkedRouteRevision;
      const textPromise=(async()=>{
        const record=await load();
        if(!current()||!completeRecord(record))throw clientError('BOOKING_NOT_READY','請重新讀取預約。');
        const format=window.BookingCopyText;
        const text=format.formatClipboard(record);
        const output=record.cancelled===true ? format.withCancellationHeader(text) : text;
        let plan=format.prepareClipboard(output,config,config.business);
        if(plan.pending){await plan.pending;plan=format.prepareClipboard(output,config,config.business);}
        if(!current()||plan.pending||!plan.text)throw clientError('BOOKING_NOT_READY','請重新讀取預約。');
        ready=plan.text;
        checkedRouteRevision=routeRevision();
        return ready;
      })();
      // A blocked clipboard write may reject before the authorized read finishes.
      if(window.isSecureContext&&typeof window.ClipboardItem==='function'&&typeof navigator.clipboard?.write==='function'){
        try {
          const data=textPromise.then(text=>{
            if(!current()||checkedRouteRevision!==routeRevision())throw clientError('BOOKING_NOT_READY','請重新讀取預約。');
            return new Blob([text],{type:'text/plain'});
          });
          void data.catch(()=>{});
          await navigator.clipboard.write([new window.ClipboardItem({'text/plain':data})]);
          if(current()){show(label);setTemporaryLabel(button,'已複製');}
          return;
        }catch(_){/* Defer to a new user gesture if clipboard promises are rejected. */}
      }
      await textPromise;
      if(!current()||!ready||checkedRouteRevision!==routeRevision())return;
      const prepared={text:ready,until:Date.now()+8000,epoch,routeRevision:checkedRouteRevision};
      binding.repeat=prepared;
      show('再點一次複製');
      // timer-policy: deadline; reason=discard prepared clipboard data after a short explicit copy window; cleanup=one shot clears only its own binding and never writes after scope change; test=tests/browser/platform-access.spec.cjs
      window.setTimeout(()=>{
        if(binding.repeat!==prepared)return;
        forget();show(label);
      },8000);
    }catch(_){
      forget();
      if(current()){show(label);setTemporaryLabel(button,'無法複製，請更新預約');}
    }finally{
      if(button.isConnected){
        button.disabled=false;
        if(epoch!==onDemandEpoch)button.textContent=label;
      }
    }
  }

  async function copyWorkbenchRecord(button,{record,config,current}) {
    if (button.disabled || !current()) return;
    button.disabled=true;
    try {
      const format=window.BookingCopyText;
      const text=format.formatClipboard(record);
      const output=record.cancelled===true ? format.withCancellationHeader(text) : text;
      const plan=format.prepareClipboard(output,config,config.business);
      if (plan.pending) {
        button.textContent=format.frontdeskChecking;
        await plan.pending;
        if (current()) {
          button.textContent=format.frontdeskReady;
          button.setAttribute('title',format.frontdeskReady);
        }
        return;
      }
      if (!current()) return;
      button.removeAttribute('title');
      button.textContent='複製預約內容';
      await copyText(plan.text,current);
      if (current()) setTemporaryLabel(button,'已複製');
    } catch (_) {
      if (current()) setTemporaryLabel(button,'複製失敗');
    } finally {
      if (current()) button.disabled=false;
    }
  }

  async function copyBooking(button, card) {
    if (button.dataset.copyBusy === 'true') return;
    button.dataset.copyBusy = 'true';
    button.disabled = true;
    const originalLabel = button.textContent || '複製預約內容';

    const session = window.MemberAdminSession?.get?.();
    const copyBusiness = card.dataset.bookingCopyBusiness || '';
    try {
      if (copyBusiness && session?.config?.business && session.config.business !== copyBusiness)
        throw clientError('BOOKING_NOT_READY', '商家已切換，請重新開啟這筆預約。');
      const bookingId = String(card.dataset.bookingId || '').trim();
      if (!bookingId) throw clientError('BOOKING_NOT_READY', '預約資料尚未載入完成。');
      let group = groupFromCardData(card);
      if (!group) {
        try {
          group = await fetchGroupDetails(bookingId);
        } catch (error) {
          group = groupFromRenderedDetails(card);
          if (!group) throw error;
        }
      }
      if (!group?.participants?.length) group = groupFromRenderedDetails(card);
      const content=buildCopyText(card, group);
      const output = card.dataset.bookingCopyCancellation==='true'
        ? window.BookingCopyText.withCancellationHeader(content) : content;
      const captured = session?.config;
      if (session && window.MemberAdminSession?.get?.()?.config?.business !== captured?.business)
        throw clientError('BOOKING_NOT_READY', '商家已切換，請重新開啟這筆預約。');
      const plan = window.BookingCopyText.prepareClipboard?.(output,captured,copyBusiness) ?? {text:output};
      if (plan.pending) {
        button.textContent = window.BookingCopyText.frontdeskChecking;
        await plan.pending;
        button.textContent = window.BookingCopyText.frontdeskReady;
        button.setAttribute('title', window.BookingCopyText.frontdeskReady);
        return;
      }
      button.removeAttribute('title');
      await copyText(plan.text);
      button.textContent = '已複製';
    } catch (error) {
      console.warn('booking copy failed', error?.code || error?.message || 'COPY_FAILED');
      button.textContent = '複製失敗';
    } finally {
      window.setTimeout(() => {
        button.dataset.copyBusy = 'false';
        button.disabled = false;
        button.textContent = originalLabel;
      }, 1500);
    }
  }

  async function fetchGroupDetails(bookingId) {
    const system = window.MemberSystem || window.BookingSystem;
    if (!system?.loadConfig) throw clientError('CONFIG_ERROR', '預約管理設定尚未載入。');
    if (!configPromise) configPromise = Promise.resolve(system.loadConfig()).catch((error) => {
      configPromise = null;
      throw error;
    });
    const config = await configPromise;
    const idToken = String(window.MemberAdminSession?.get?.()?.idToken || window.liff?.getIDToken?.() || '');
    if (!idToken) throw clientError('AUTH_REQUIRED', '管理端登入尚未完成。');

    const endpoint = `${String(config?.supabaseUrl || '').replace(/\/$/, '')}/functions/v1/booking-group-details-api`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          apikey: String(config?.supabasePublishableKey || ''),
        },
        body: JSON.stringify({
          action: 'admin.booking.group.details',
          clientType: 'admin',
          idToken,
          bookingIds: [bookingId],
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.ok !== true) {
        throw clientError(String(data?.error?.code || 'API_ERROR'), String(data?.error?.message || '無法取得逐位預約資料。'));
      }
      const group = data?.data?.bookingGroups?.[bookingId];
      if (!group || !Array.isArray(group.participants)) throw clientError('BOOKING_NOT_READY', '預約明細尚未載入完成。');
      if (Number(group.partySize || 1) > Math.max(1, group.participants.length)) throw clientError('BOOKING_INCOMPLETE', '逐位預約明細尚未完整。');
      return group;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function buildCopyText(card, group) {
    return window.BookingCopyText.formatClipboard({
      bookingDate:card.dataset.bookingDate,startAt:card.dataset.bookingStartAt,endAt:card.dataset.bookingEndAt,
      startTime:startTime(card),endTime:card.dataset.bookingEndTime,name:contactName(card),phone:contactPhone(card),
      bookingPersonSalutation:card.dataset.bookingCopyContactSalutation
        ?? card.querySelector('.booking-received-contact-gender')?.dataset.recordedContactSalutation,
      firstParticipantGender:card.dataset.bookingCopyFirstParticipantGender
        ?? card.querySelector('.booking-received-contact-gender')?.dataset.firstParticipantGender,
      partySize:group?.partySize,participants:normalizedParticipants(card,group),
      adminNote:card.dataset.bookingCopyAdminNote || '',
      omitContact:card.dataset.bookingFrontdeskReplacement === 'true',
    });
  }

  function normalizedParticipants(card, group) {
    if (Array.isArray(group?.participants) && group.participants.length) {
      return group.participants.map((participant, index) => ({
        gender: participant?.gender,
        position: participant?.position,
        memberNote: String(participant?.memberNote || (index === 0 ? card.dataset.bookingCopyMemberNote || '' : '')).trim(),
        technicianName: String(participant?.technicianName || '現場安排'),
        items: Array.isArray(participant?.items) ? participant.items : [],
      }));
    }

    const storedItems = copyItemsFromCard(card);
    if (storedItems.length) {
      return [{ technicianName: '現場安排', memberNote:card.dataset.bookingCopyMemberNote||'', items: storedItems }];
    }

    const serviceTitles = [...card.querySelectorAll('.booking-received-services span')]
      .map((node) => String(node.textContent || '').trim())
      .filter(Boolean);
    return [{
      technicianName: '現場安排', memberNote:card.dataset.bookingCopyMemberNote||'',
      items: serviceTitles.map((serviceTitle) => ({ serviceTitle, quantity: 1 })),
    }];
  }

  function copyItemsFromCard(card) {
    try {
      const parsed = JSON.parse(String(card.dataset.bookingCopyItems || '[]'));
      if (!Array.isArray(parsed)) return [];
      return parsed.map((item) => ({
        serviceTitle: String(item?.serviceTitle || '').trim(),
        quantity: Math.max(1, Number(item?.quantity || 1)),
      })).filter((item) => item.serviceTitle);
    } catch (_) {
      return [];
    }
  }

  function groupFromCardData(card) {
    try {
      const parsed = JSON.parse(String(card.dataset.bookingCopyGroup || ''));
      if (!parsed || !Array.isArray(parsed.participants) || !parsed.participants.length) return null;
      const participants = parsed.participants.map((participant) => ({
        position: participant?.position,
        gender: participant?.gender,
        memberNote: String(participant?.memberNote || ''),
        technicianName: String(participant?.technicianName || '現場安排'),
        items: Array.isArray(participant?.items) ? participant.items.map((item) => ({
          serviceTitle: String(item?.serviceTitle || '').trim(),
          quantity: Math.max(1, Number(item?.quantity || 1)),
        })).filter((item) => item.serviceTitle) : [],
      }));
      if (!participants.length) return null;
      const partySize = Math.max(1, Number(parsed.partySize || participants.length));
      if (partySize > participants.length) return null;
      return { partySize, participants };
    } catch (_) {
      return null;
    }
  }

  function groupFromRenderedDetails(card) {
    const blocks = [...card.querySelectorAll('.booking-group-admin-details .booking-group-admin-participant')];
    if (!blocks.length) return null;
    const participants = blocks.map((block) => {
      const rows = [...block.querySelectorAll('p')].map((node) => String(node.textContent || '').trim());
      const itemText = rows.find((text) => text.startsWith('預約項目：'))?.slice('預約項目：'.length) || '';
      const technicianName = rows.find((text) => text.startsWith('預約技師：'))?.slice('預約技師：'.length) || '現場安排';
      const memberNote = rows.find((text) => text.startsWith('個別備註：'))?.slice('個別備註：'.length) || '';
      return {
        gender: block.querySelector('.booking-participant-gender')?.dataset.gender,
        technicianName, // BookingCopyText removes both legacy and current designation badges.
        memberNote,
        items: itemText.split('、').map((text) => ({
          serviceTitle: text.replace(/（\d+分鐘）/g, '').replace(/\s*×\s*\d+\s*$/g, '').trim(),
          quantity: Number(/×\s*(\d+)\s*$/.exec(text)?.[1] || 1),
        })).filter((item) => item.serviceTitle),
      };
    });
    return { partySize: participants.length, participants };
  }

  function participantItems(items) {
    const rows = Array.isArray(items) ? items : [];
    if (!rows.length) return '—';
    return rows.map((item) => {
      const title = String(item?.serviceTitle || '預約項目').trim();
      const quantity = Math.max(1, Number(item?.quantity || 1));
      return quantity > 1 ? `${title} × ${quantity}` : title;
    }).join('、');
  }

  function participantLabel(index) {
    return `${participantNames[index] || `第 ${index + 1} `}位預約`;
  }

  function contactName(card) {
    const stored = String(card.dataset.bookingCopyContactName || '').trim();
    if (stored) return stored;
    return String(card.querySelector('.booking-received-name')?.textContent || '會員').trim() || '會員';
  }

  function contactPhone(card) {
    const stored = String(card.dataset.bookingCopyPhone || '').trim();
    const text = stored || String(card.querySelector('.booking-received-phone')?.textContent || '').trim().replace(/^電話：/, '').trim();
    if (!text || text === '—') return '—';
    return text.replace(/[\s()－—-]/g, '');
  }

  function startTime(card) {
    const stored = String(card.dataset.bookingStartTime || '').slice(0, 5);
    if (/^\d{2}:\d{2}$/.test(stored)) return stored;
    const text = String(card.querySelector('.booking-received-datetime')?.textContent || '');
    return /(\d{2}:\d{2})/.exec(text)?.[1] || '—';
  }

  function formatShortDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return String(value || '—');
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const weekday = WEEKDAYS[new Date(year, month - 1, day).getDay()] || '';
    return `${month}/${day}（${weekday}）`;
  }

  async function copyText(text, current=()=>true) {
    if (!current()) throw clientError('BOOKING_NOT_READY', '請重新開啟這筆預約。');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return; } catch (_) { /* Try the browser's copy fallback. */ }
    }
    if (!current()) throw clientError('BOOKING_NOT_READY', '請重新開啟這筆預約。');
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.className = 'booking-cancellation-copy-buffer';
    document.body.appendChild(textarea);
    textarea.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } finally { textarea.remove(); }
    if (!copied) throw clientError('COPY_FAILED', '無法複製預約內容。');
  }

  function setTemporaryLabel(button, label) {
    const originalLabel = button.textContent || '複製預約內容';
    button.textContent = label;
    window.setTimeout(() => { button.textContent = originalLabel; }, 1500);
  }

  function clientError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }
})();
