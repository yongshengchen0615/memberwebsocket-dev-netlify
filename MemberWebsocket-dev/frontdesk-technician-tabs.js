(() => {
 'use strict';
 window.FrontdeskTechnicianTabs = {
  key:(business,id)=>business+':'+(id||'unassigned'),
  render(host,stores,{home,selected,onSelect}){
   host.replaceChildren();
   for(const store of stores){
    if(!store?.business||!Array.isArray(store.technicians))continue;
    for(const tech of store.technicians){
     if(!tech||typeof tech.name!=='string')continue;
     const key=this.key(store.business,tech.technicianId);
     const button=document.createElement('button');
     button.type='button';button.dataset.technicianKey=key;
     button.setAttribute('aria-pressed',String(key===selected));
     button.setAttribute('aria-controls',host.dataset.controls||'bookings');
     const title=document.createElement('span');title.className='technician-tab-title';
     const deskName=store.business===home
      ? (typeof store.sourceStoreDisplayName==='string'?store.sourceStoreDisplayName:'')
      : (store.storeName||store.business);
     title.textContent=(deskName?deskName+'｜':'')+tech.name;
     const count=Math.max(0,Number(tech.pendingCount)||0);
     button.setAttribute('aria-label',title.textContent+' '+count+' 筆預約待審核');
     if(count>0){
      const badge=document.createElement('span');badge.className='technician-tab-pending';
      badge.setAttribute('aria-hidden','true');badge.textContent=String(count);
      button.append(badge);
     }
     button.append(title);
     button.onclick=()=>onSelect({key,business:store.business,technicianId:tech.technicianId??null,storeName:store.storeName,name:tech.name});
     host.append(button);
    }
   }
   host.hidden=!host.childElementCount;
  },
 };
})();
