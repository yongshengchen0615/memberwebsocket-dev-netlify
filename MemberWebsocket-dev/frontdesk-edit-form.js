(() => {
 'use strict';
 // Local and shared portals both render the member booking order: people,
 // individual technician/services, available time, then review. The date is
 // supplied by the protected options response and never editable here.
 window.FrontdeskBookingEditForm=({node,options,feedback,close,loadSlots,onSlotError})=>{
  const form=node('form'),fields=node('div');fields.className='frontdesk-edit-fields';
  const serviceMap=new Map((options.services||[]).map(x=>[x.id,x]));
  const technicians=options.technicians||[],primary=options.primaryTechnicianId||null;
  const categoryOf=service=>String(service?.type||'').trim();
  const categoryKey=value=>String(value||'').trim().toLocaleLowerCase('zh-Hant-TW');
  const isAddon=service=>service?.requiresCompanionService===true;
  const selectedServices=p=>[...p.items.keys()].map(id=>serviceMap.get(id)).filter(Boolean);
  const serviceIssue=services=>{
   const seen=new Set();
   for(const service of services){
    const category=categoryOf(service),key=categoryKey(category);
    if(key&&seen.has(key))return '已選擇相同類型「'+category+'」的服務，請每個類型只保留一項。';
    if(key)seen.add(key);
   }
   return services.some(isAddon)&&!services.some(service=>!isAddon(service))?'加購項目不能單獨保留，請搭配一般項目。':'';
  };
  const makeSelection=(p={})=>({
   position:p.position,gender:p.gender??'',existing:!!p.position,technicianId:p.technicianId||null,
   originalItems:new Map((p.items||[]).map(item=>[item.serviceId,item])),
   items:new Map((p.items||[]).map(item=>[item.serviceId,{...item}])),
  });
  const people=options.participants.map(makeSelection), expanded=new Set([0]), max=Math.min(10,Math.max(1,Math.trunc(Number(options.maxPartySize)||1)));
  const primarySelected=()=>Boolean(primary&&people.some(p=>p.technicianId===primary));
  const soloPrimary=()=>options.primaryRequired===true&&people.length===1;
  const fitsTechnician=(service,tech,person)=>tech&&
   (!Array.isArray(tech.allowedServiceIds)||tech.allowedServiceIds.includes(service.id))&&
   !(service.femaleRequiresFemaleTechnician&&person.gender==='female'&&tech.gender!=='female');
  let reassignmentNotice='';
  const button=(label,handler,style='secondary')=>{
   const b=node('button',label);b.className=style;b.type='button';b.onclick=handler;return b;
  };
  const count=node('fieldset');count.className='frontdesk-edit-person';
  count.append(node('legend','預約人數'));
  const countActions=node('div');countActions.className='frontdesk-edit-actions';
  const readCount=node('strong');readCount.setAttribute('aria-live','polite');
  const peopleFields=node('div');peopleFields.className='frontdesk-edit-people';
  const slotField=node('fieldset');slotField.className='frontdesk-edit-person';
  slotField.append(node('legend','選擇時段'));
  const slotStatus=node('p');slotStatus.setAttribute('role','status');
  const slotGrid=node('div');slotGrid.className='frontdesk-edit-choices';
  let chosenTime=null,slotEpoch=0,loadedKey=null;
  const slotButton=button('查看可預約時段',()=>void requestSlots());
  slotField.append(slotButton,slotStatus,slotGrid);
  const summary=node('fieldset');summary.className='frontdesk-edit-person';summary.append(node('legend','確認修改'));
  const summaryText=node('p'),summaryPeople=node('div');summaryPeople.className='frontdesk-edit-review-people';summary.append(summaryText,summaryPeople);
  const save=node('button','儲存修改');save.type='submit';save.className='frontdesk-primary';save.disabled=true;
  const cancel=button('取消',close);
  const readPeople=()=>{
   const mapped=people.length<options.participants.length||people.some((p,i)=>p.existing?p.position!==i+1:i<options.participants.length);
   return people.map((p,i)=>({position:i+1,technicianId:p.technicianId,
    ...(mapped?{sourcePosition:p.existing?p.position:null}:{}),
    ...(!p.existing?{gender:p.gender}:{}),
    items:[...p.items.values()].map(({serviceId,quantity})=>({serviceId,quantity})),
   }));
  };
  function missingField(p,index){
   if(!p.existing&&!p.gender)return ['gender','性別'];
   if(index===0&&options.primaryRequired&&!primarySelected())
    return ['technician','技師','這筆預約至少需要一位安排主要技師。'];
   if(!p.items.size)return ['service','服務項目'];
   const issue=serviceIssue(selectedServices(p));
   return issue?['service','服務項目',issue]:null;
  }
  const complete=()=>people.length<=max&&people.every((p,i)=>!missingField(p,i));
  function missingFields(){
   return people.flatMap((p,index)=>{
    const issue=missingField(p,index);
    if(!issue)return [];
    const card=peopleFields.querySelector('[data-edit-person="'+index+'"]');
    if(!card)return [];
    const [kind,label,issueText]=issue;
    const target=()=>({
     element:card.querySelector('[data-edit-required="'+kind+'"]'),
     message:issueText||'請選擇第 '+(index+1)+' 位預約人的'+label+'。',
    });
    if(card.open)return [target()];
    return [{element:card.querySelector('summary'),reveal:()=>{
     expanded.add(index);
     card.open=true;
     return target();
    }}];
   }).filter(({element})=>element);
  }
  const guidance=window.BookingRequiredScroll?.install(fields,missingFields,()=>
   form.isConnected&&!count.disabled&&form.closest('dialog')?.open===true);
  const choice=(label,active,handler)=>{
   const b=button(label,handler,'frontdesk-edit-choice');
   b.setAttribute('aria-pressed',String(active));return b;
  };
  function updateSummary(){
   summaryText.textContent=[options.bookingDate||'',chosenTime||'尚未選擇時段',people.length+' 位'].filter(Boolean).join(' ・ ');
   summaryPeople.replaceChildren();
   for(const [index,p] of people.entries()){
    const row=node('div');
    row.append(node('strong','第 '+(index+1)+' 位：'+(technicians.find(t=>t.id===p.technicianId)?.name||'現場安排')));
    row.append(node('p',[...p.items.values()].map(item=>
     (serviceMap.get(item.serviceId)?.name||item.title||'原服務項目')+(item.quantity>1?' × '+item.quantity:'')).join('、')||'尚未選擇服務'));
    summaryPeople.append(row);
   }
  }
  function invalidate(){
   guidance?.refresh();
   slotEpoch++;chosenTime=null;loadedKey=null;save.disabled=true;
   slotGrid.replaceChildren();slotButton.disabled=!complete();
   slotStatus.textContent=complete()?'選好人數、技師與服務後，查看同一天可預約時段。':'請先完成每位預約人的選擇。';
   updateSummary();
  }
  async function requestSlots(){
   if(!complete())return;
   const seq=++slotEpoch,participants=readPeople(),key=JSON.stringify(participants);
   slotButton.disabled=true;save.disabled=true;chosenTime=null;loadedKey=null;
   slotStatus.textContent='正在查詢可預約時段…';slotGrid.replaceChildren();updateSummary();
   try{
    const data=await loadSlots(participants);
    if(seq!==slotEpoch||!form.isConnected)return;
    if(data?.bookingId!==options.bookingId||data.bookingDate!==options.bookingDate)throw Error('無法確認原預約日期。');
    const times=(data.slots||[]).filter(x=>x.available===true&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(x.startTime));
    slotStatus.textContent=times.length?'請選擇一個可預約時段。':'同一天目前沒有符合條件的時段。';
    for(const row of times){
     const control=choice([row.startTime,row.endTime].filter(Boolean).join(' ～ '),false,()=>{
      if(seq!==slotEpoch||key!==JSON.stringify(readPeople()))return;
      for(const sibling of slotGrid.children)sibling.setAttribute('aria-pressed','false');
      control.setAttribute('aria-pressed','true');chosenTime=row.startTime;loadedKey=key;save.disabled=false;updateSummary();
     });
     slotGrid.append(control);
    }
   }catch(error){
    if(seq===slotEpoch&&form.isConnected){
     if(onSlotError?.(error))return;
     slotStatus.textContent=error.message||'無法查詢時段，請稍後重試。';
    }
   }finally{if(seq===slotEpoch&&form.isConnected)slotButton.disabled=!complete();}
  }
  function removePerson(index){
   if(people.length<=1)return;
   const removed=people.splice(index,1)[0];
   reassignmentNotice='';
   const previous=[...expanded];expanded.clear();
   for(const i of previous)if(i!==index)expanded.add(i>index?i-1:i);
   if(options.primaryRequired&&primary&&removed?.technicianId===primary&&!primarySelected()){
    const first=people[0],tech=technicians.find(t=>t.id===primary);
    const before=first.items.size;
    if(tech){
     first.technicianId=primary;
     for(const [id] of first.items){
      const service=serviceMap.get(id);
      if(!service||!fitsTechnician(service,tech,first))first.items.delete(id);
     }
     if(first.items.size<before&&!selectedServices(first).some(item=>!isAddon(item)))first.items.clear();
    }
    reassignmentNotice=tech?'第一位已改為主要技師。'+(first.items.size<before?'已移除不符合的服務，請重新選擇。':'請重新選擇預約時段。')
     :'主要技師目前不可預約，無法查詢時段。';
    expanded.clear();expanded.add(0);
    renderPeople();invalidate();
    const notice=peopleFields.querySelector('[data-primary-reassignment-notice]');
    notice?.scrollIntoView({block:'center',behavior:'instant'});notice?.focus({preventScroll:true});
    return;
   }
   const remaining=Math.min(index,people.length-1);
   expanded.add(remaining);
   renderPeople();invalidate();
   peopleFields.querySelector('[data-edit-person="'+remaining+'"] summary')?.focus();
  }
  const plus=button('增加預約人',()=>{
   if(people.length<max){people.push({...makeSelection(),position:people.length+1});expanded.add(people.length-1);renderPeople();invalidate();
    peopleFields.querySelector('[data-edit-person="'+(people.length-1)+'"]')?.scrollIntoView({block:'start',behavior:'smooth'});}
  });
  const addPerson=node('fieldset');addPerson.className='frontdesk-edit-add-person';addPerson.append(plus);
  const countHint=node('p');countHint.setAttribute('aria-live','polite');
  countActions.append(readCount);count.append(countActions,countHint);
  function renderPeople(){
   readCount.textContent=people.length+' 位';plus.hidden=people.length>=max;
   countHint.textContent=people.length>max
    ? '此商家每筆最多 '+max+' 位，請先移除 '+(people.length-max)+' 位預約人。'
    : '此商家每筆最多 '+max+' 位。';
   peopleFields.replaceChildren();
   for(const [index,p] of people.entries()){
    const title='第 '+(index+1)+' 位預約';
    const card=node('details');card.className='frontdesk-edit-participant-card';
    card.dataset.editPerson=String(index);card.open=expanded.has(index);
    card.ontoggle=()=>{if(card.isConnected){if(card.open)expanded.add(index);else expanded.delete(index);}};
    const cardLabel=node('summary');cardLabel.append(node('strong',title));
    const chosenName=technicians.find(t=>t.id===p.technicianId)?.name||'現場安排';
    cardLabel.append(node('span',chosenName+' ・ '+p.items.size+' 項服務'));
    const person=node('fieldset');person.className='frontdesk-edit-person';
    person.setAttribute('aria-label',title);card.append(cardLabel,person);
    function refresh(){
     const focused=document.activeElement?.textContent?.trim();
     renderPeople();invalidate();
     const current=peopleFields.querySelector('[data-edit-person="'+index+'"]');
     [...(current?.querySelectorAll('button')||[])].find(b=>b.textContent.trim()===focused)?.focus({preventScroll:true});
    }
    if(!p.existing){
     const genders=node('div');genders.className='frontdesk-edit-choices';
     genders.dataset.editRequired='gender';
     genders.setAttribute('role','group');genders.setAttribute('aria-label','預約人性別');
     for(const [label,id] of [['男性','male'],['女性','female']])
      genders.append(choice(label,p.gender===id,()=>{p.gender=id;refresh();}));
     person.append(node('strong','預約人性別'),genders);
    }
    const technicianChoices=node('div');technicianChoices.className='frontdesk-edit-choices';
    technicianChoices.dataset.editRequired='technician';
    technicianChoices.setAttribute('role','group');technicianChoices.setAttribute('aria-label','預約技師');
    const requiringPrimary=soloPrimary();
    if(index===0&&reassignmentNotice){
     const notice=node('p',reassignmentNotice);notice.dataset.primaryReassignmentNotice='';
     notice.className='booking-required-scroll-notice';notice.setAttribute('role','status');notice.tabIndex=-1;
     technicianChoices.classList.add('booking-required-field-outline');person.append(notice);
    }
    if(!requiringPrimary)technicianChoices.append(choice('現場安排',!p.technicianId,()=>{if(index===0)reassignmentNotice='';p.technicianId=null;refresh();}));
    for(const tech of technicians.filter(x=>!requiringPrimary||x.id===primary)){
     if(people.some(other=>other!==p&&other.technicianId===tech.id))continue;
     const t=choice(tech.name,p.technicianId===tech.id,()=>{if(index===0)reassignmentNotice='';p.technicianId=tech.id;refresh();});
     technicianChoices.append(t);
    }
    person.append(node('strong','選擇技師'),technicianChoices);
    const chosen=technicians.find(t=>t.id===p.technicianId);
    const groups=new Map();
    const serviceHint=node('p');serviceHint.className='frontdesk-edit-service-hint';serviceHint.setAttribute('role','status');
    serviceHint.textContent=serviceIssue(selectedServices(p));
    const serviceArea=node('div');
    serviceArea.dataset.editRequired='service';
    serviceArea.setAttribute('role','group');
    serviceArea.setAttribute('aria-label','選擇服務項目');
    serviceArea.append(node('strong','選擇服務項目'),serviceHint);
    person.append(serviceArea);
    for(const item of serviceMap.values()){
     if(!p.items.has(item.id)&&(item.active!==true||
       (Array.isArray(chosen?.allowedServiceIds)&&!chosen.allowedServiceIds.includes(item.id))||
       (item.femaleRequiresFemaleTechnician&&p.gender==='female'&&chosen&&chosen.gender!=='female')))continue;
     const title=categoryOf(item)||'其他',key=categoryKey(categoryOf(item));
     const group=groups.get(key)||{title,services:[]};
     group.services.push(item);groups.set(key,group);
    }
    for(const {title:category,services} of groups.values()){
     const section=node('section'), items=node('div');items.className='frontdesk-edit-choices';
     const color=window.BookingServiceTypeColor?.slot(category);
     section.className='frontdesk-edit-service-group'+(Number.isInteger(color)?' service-type-color-'+color:'');
     section.setAttribute('aria-label',category+'服務');
     section.append(node('strong',category),items);
     for(const service of services){
      const entry=p.items.get(service.id), card=node('div');card.className='frontdesk-edit-option';
      const label=[service.name,service.durationMinutes&&service.durationMinutes+' 分',isAddon(service)&&'加購'].filter(Boolean).join('・');
      card.append(choice(label,!!entry,()=>{
       const existing=selectedServices(p);
       if(p.items.has(service.id)){
        const remaining=existing.filter(item=>item.id!==service.id);
        if(!isAddon(service)&&remaining.some(isAddon)&&!remaining.some(item=>!isAddon(item))){
         serviceHint.textContent='請先移除加購項目，再移除最後一項一般服務。';return;
        }
        p.items.delete(service.id);
       }else{
        const key=categoryKey(categoryOf(service));
        const replaced=key?existing.filter(item=>categoryKey(categoryOf(item))===key):[];
        const replacedIds=new Set(replaced.map(item=>item.id));
        if(isAddon(service)&&!existing.some(item=>!replacedIds.has(item.id)&&!isAddon(item))){
         serviceHint.textContent='這是加購項目，請先選擇一項一般服務。';return;
        }
        for(const id of replacedIds)p.items.delete(id);
        p.items.set(service.id,{...(p.originalItems.get(service.id)||{serviceId:service.id,quantity:1})});
       }
       refresh();
      }));
      if(entry?.quantity>1)card.append(node('small','原預約 '+entry.quantity+' 份'));
      items.append(card);
     }
     serviceArea.append(section);
    }
    if(people.length>1){
     const actions=node('div');actions.className='frontdesk-edit-actions';
     actions.append(button('移除第 '+(index+1)+' 位預約人',()=>removePerson(index)));
     person.append(actions);
    }
    peopleFields.append(card);
    if(index===0)peopleFields.append(addPerson);
   }
  }
  const controls=node('div');controls.className='frontdesk-edit-actions';controls.append(cancel,save);
  const footer=node('footer');footer.className='frontdesk-edit-footer';footer.append(feedback,controls);
  fields.append(count,peopleFields,slotField,summary);form.append(fields,footer);
  renderPeople();invalidate();
  return {form,cancel,save,dispose:()=>guidance?.dispose(),readSelection:()=>{
   const participants=readPeople();
   return chosenTime&&loadedKey===JSON.stringify(participants)?{participants,startTime:chosenTime}:null;
  }};
 };
})();
