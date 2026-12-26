(() => {
  'use strict';
  if (!window.NativeAdminWorkbench) return;
  const selector = '#bookingAdminQueue, #bookingCancellationReviewList';
  const labelClass = 'booking-relay-sent-rooms';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const taipeiTime = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  let scope = null, cached = null, inFlight = null;
  const clearLabels = () => document.querySelectorAll('.'+labelClass).forEach(node => node.remove());
  const clear = () => { scope = null; cached = null; inFlight = null; clearLabels(); };
  const current = candidate => candidate===scope &&
    candidate?.business===window.NativeAdminWorkbench.getSession()?.config?.business &&
    candidate?.generation===window.BusinessContext?.generation &&
    window.BusinessWorkspace?.allows('booking')===true;
  function visibleCards() {
    return [...document.querySelectorAll(selector)]
      .filter(container => !container.closest('.hidden,[hidden]'))
      .flatMap(container => [...container.querySelectorAll('details[data-relay-event-kind][data-booking-id]')])
      .filter(card => uuid.test(card.dataset.bookingId));
  }
  function paint(cards, rooms, receipts) {
    for (const card of cards) {
      const summary=card.querySelector(':scope > summary');
      if (!summary) continue;
      const names=rooms[card.dataset.bookingId]?.[card.dataset.relayEventKind];
      const valid=Array.isArray(names)?names.filter(name=>typeof name==='string'&&name.trim()&&name.length<=120):[];
      let label=summary.querySelector('.'+labelClass);
      if (!valid.length) { label?.remove(); continue; }
      if (!label) {
        label=document.createElement('span');
        label.className=labelClass;
        summary.insertBefore(label,summary.querySelector('.booking-line-reply-times'));
      }
      const entries=receipts[card.dataset.bookingId]?.[card.dataset.relayEventKind];
      if (!Array.isArray(entries)) {
        // Older servers supply the original names-only contract.
        label.textContent='已轉傳：'+valid.join('、');
        continue;
      }
      const times=new Map(entries.filter(entry=>entry&&typeof entry.name==='string').map(entry=>[entry.name,entry.sentAt]));
      label.replaceChildren(document.createTextNode('已轉傳：'));
      for(const name of valid) {
        const row=document.createElement('span');
        row.className='booking-relay-room-receipt';
        const room=document.createElement('span');
        room.textContent=name;
        const value=times.get(name);
        const parsed=typeof value==='string'&&/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(value)?Date.parse(value):NaN;
        const time=document.createElement(Number.isFinite(parsed)?'time':'span');
        if(Number.isFinite(parsed)) {
          time.dateTime=new Date(parsed).toISOString();
          time.textContent=taipeiTime.format(new Date(parsed));
        } else time.textContent='時間未記錄';
        row.append(room,time);
        label.append(row);
      }
    }
  }
  async function refresh() {
    const snapshot=scope;
    if (!current(snapshot)||!snapshot.revision) { clearLabels(); return; }
    if(document.visibilityState==='hidden')return;
    const cards=visibleCards();
    const ids=[...new Set(cards.map(card=>card.dataset.bookingId))].sort();
    if(!ids.length)return;
    const key=ids.join(',');
    if(cached?.scope===snapshot&&cached.key===key) { paint(cards,cached.rooms,cached.receipts); return; }
    if(inFlight)return;
    const read={scope:snapshot,key};
    inFlight=read;
    try {
      const rooms=Object.create(null),receipts=Object.create(null);
      for(let start=0;start<ids.length;start+=200) {
        const data=await window.NativeAdminWorkbench.request('admin.booking.relay.sent-rooms',{bookingIds:ids.slice(start,start+200)});
        if(inFlight!==read||!current(snapshot))return;
        if(!data?.revision) {
          // History or authorization is no longer available for this scope.
          clear(); return;
        }
        if(data.revision!==snapshot.revision) {
          // Do not show data from mismatched snapshots; a fresh marker from
          // the next existing sync check will reconcile.
          clearLabels(); return;
        }
        if(!data.rooms||typeof data.rooms!=='object'||Array.isArray(data.rooms))return;
        Object.assign(rooms,data.rooms);
        if(data.receipts&&typeof data.receipts==='object'&&!Array.isArray(data.receipts))Object.assign(receipts,data.receipts);
      }
      cached={scope:snapshot,key,rooms,receipts};
      const latest=visibleCards();
      if([...new Set(latest.map(card=>card.dataset.bookingId))].sort().join(',')===key)paint(latest,rooms,receipts);
    } catch { if(inFlight===read&&current(snapshot))clearLabels(); }
    finally {
      if(inFlight===read) {
        inFlight=null;
        const latestKey=[...new Set(visibleCards().map(card=>card.dataset.bookingId))].sort().join(',');
        if(current(scope)&&latestKey&&latestKey!==key)void refresh();
        else if(current(scope)&&scope!==snapshot)void refresh();
      }
    }
  }
  function setRevision(business,generation,revision) {
    const next={business,generation,revision:typeof revision==='string'&&revision?revision:null};
    if(!scope||scope.business!==business||scope.generation!==generation||scope.revision!==next.revision) {
      scope=next; cached=null; clearLabels();
    }
    if(!current(scope)||!scope.revision){clear();return;}
    void refresh();
  }
  window.addEventListener('native-admin:access-ended',clear);
  window.addEventListener('member-admin:native-cancellation-closed',()=>void refresh());
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='hidden')void refresh();});
  window.NativeBookingRelayRooms=Object.freeze({setRevision,refresh,clear});
})();
