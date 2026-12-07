(() => {
 'use strict';
 const statuses=[
  ['new','newCount','待確認'],
  ['confirmed','confirmedCount','已確認'],
  ['modification','modificationCount','待審核修改'],
 ];
 const count=(row,field)=>Math.max(0,Math.trunc(Number(row[field]??(field==='newCount'?row.pendingCount:0))||0));
 const workload=row=>count(row,'newCount')+count(row,'modificationCount');
 const ordered=store=>(store?.technicians||[]).filter(x=>x&&typeof x.name==='string').sort((a,b)=>
  Number(!a.technicianId)-Number(!b.technicianId)||workload(b)-workload(a)||
  (Number(a.sortOrder)||0)-(Number(b.sortOrder)||0)||
  String(a.technicianId??'').localeCompare(String(b.technicianId??'')));
 const storeTitle=store=>store.sourceStoreDisplayName||store.storeName||store.business;
 const key=(business,id)=>business+':'+(id||'unassigned');
 const firstView=row=>count(row,'newCount')===0&&count(row,'modificationCount')>0?'modification':'new';
 const emptyLabel=view=>statuses.find(([id])=>id===view)?.[2]||'待處理';
 function reconcile(host,entries,attribute,selected,onSelect){
  if(!host)return;
  const focused=document.activeElement;
  const existing=new Map(Array.from(host.children).map(el=>[el.getAttribute(attribute),el]));
  const keep=new Set();
  entries.forEach(({id,title,row,value},index)=>{
   let button=existing.get(id);
   if(!button){button=document.createElement('button');button.type='button';button.setAttribute(attribute,id);}
   button.setAttribute('aria-controls',host.dataset.controls||'bookings');
   button.setAttribute('aria-pressed',String(id===selected));
   const amounts=statuses.map(([state,field,label])=>({state,label,value:count(row,field)}));
   button.setAttribute('aria-label',title+'，'+amounts.map(x=>x.label+' '+x.value+' 筆').join('，'));
   const badges=document.createElement('span');badges.className='technician-tab-counts';badges.setAttribute('aria-hidden','true');
   for(const {state,value} of amounts){
    if(!value)continue;
    const badge=document.createElement('span');badge.className='technician-tab-count'+(state==='new'?' technician-tab-pending':'');
    badge.dataset.status=state;badge.textContent=String(value);badges.append(badge);
   }
   const label=document.createElement('span');label.className='technician-tab-title';label.textContent=title;
   button.replaceChildren(...(badges.childElementCount?[badges,label]:[label]));
   button.onclick=()=>onSelect(value);
   if(host.children[index]!==button)host.insertBefore(button,host.children[index]||null);
   keep.add(button);
  });
  for(const child of Array.from(host.children))if(!keep.has(child))child.remove();
  host.hidden=entries.length===0;
  if(keep.has(focused)&&document.activeElement!==focused)focused.focus({preventScroll:true});
 }
 window.FrontdeskTechnicianTabs={
  key,ordered,firstView,emptyLabel,
  render(host,stores,{merchantHost,home,activeBusiness,selected,onSelect,onStore}){
   const valid=stores.filter(x=>x?.business&&Array.isArray(x.technicians));
   reconcile(merchantHost,valid.map(store=>{
    const techs=ordered(store).filter(x=>x.technicianId);
    const row=Object.fromEntries(statuses.map(([,field])=>[field,techs.reduce((sum,x)=>sum+count(x,field),0)]));
    return {id:store.business,title:storeTitle(store),row,value:store};
   }),'data-merchant-key',activeBusiness,onStore);
   const store=valid.find(x=>x.business===activeBusiness);
   reconcile(host,ordered(store).map(tech=>{
    const id=key(store.business,tech.technicianId);
    const prefix=store.business===home?store.sourceStoreDisplayName:(home?storeTitle(store):'');
    const title=(prefix?prefix+'｜':'')+tech.name;
    return {id,title,row:tech,value:{...tech,key:id,business:store.business,storeName:store.storeName}};
   }),'data-technician-key',selected,onSelect);
  },
  clear(...hosts){for(const host of hosts)if(host){host.replaceChildren();host.hidden=true;}},
 };
})();
