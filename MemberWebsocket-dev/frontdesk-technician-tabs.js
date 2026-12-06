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
     const title=document.createElement('span');
     title.textContent=(store.business!==home ? (store.storeName||store.business)+'｜' : '')+tech.name;
     const badge=document.createElement('span');badge.className='technician-tab-pending';
     const count=Math.max(0,Number(tech.pendingCount)||0);
     badge.textContent=count+' 筆預約待審核';
     badge.toggleAttribute('data-has-pending',count>0);
     button.append(title,badge);
     button.onclick=()=>onSelect({key,business:store.business,technicianId:tech.technicianId??null,storeName:store.storeName,name:tech.name});
     host.append(button);
    }
   }
   host.hidden=!host.childElementCount;
  },
 };
})();
