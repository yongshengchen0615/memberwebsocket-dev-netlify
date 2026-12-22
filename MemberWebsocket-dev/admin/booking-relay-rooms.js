(() => {
  'use strict';
  if (!window.NativeAdminWorkbench) return;
  const selector = '#bookingAdminQueue, #bookingCancellationReviewList';
  const labelClass = 'booking-relay-sent-rooms';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
  function paint(cards, rooms) {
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
        summary.append(label);
      }
      label.textContent='已轉傳：'+valid.join('、');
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
    if(cached?.scope===snapshot&&cached.key===key) { paint(cards,cached.rooms); return; }
    if(inFlight)return;
    const read={scope:snapshot,key};
    inFlight=read;
    try {
      const rooms=Object.create(null);
      for(let start=0;start<ids.length;start+=200) {
        const data=await window.NativeAdminWorkbench.request('admin.booking.relay.sent-rooms',{bookingIds:ids.slice(start,start+200)});
        if(inFlight!==read||!current(snapshot))return;
        if(!data?.revision) {
          // The route was turned off between the marker and the actual lookup.
          clear(); return;
        }
        if(data.revision!==snapshot.revision) {
          // Do not show data from mismatched snapshots; a fresh marker from
          // the next existing sync check will reconcile.
          clearLabels(); return;
        }
        if(!data.rooms||typeof data.rooms!=='object'||Array.isArray(data.rooms))return;
        Object.assign(rooms,data.rooms);
      }
      cached={scope:snapshot,key,rooms};
      const latest=visibleCards();
      if([...new Set(latest.map(card=>card.dataset.bookingId))].sort().join(',')===key)paint(latest,rooms);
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
