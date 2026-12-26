(() => {
 'use strict';
 // Local and shared portals both render the member booking order: people,
 // individual technician/services, available time, then review. The date is
 // supplied by the protected options response and never editable here.
 window.FrontdeskBookingEditForm=({node,options,feedback,close,loadSlots,onSlotError})=>{
  const form=node('form'),fields=node('div');fields.className='frontdesk-edit-fields';
  const serviceMap=new Map((options.services||[]).map(x=>[x.id,x]));
  const technicians=options.technicians||[],primary=options.primaryTechnicianId||null;
  const primaryIds=new Set(Array.isArray(options.primaryTechnicianIds)?options.primaryTechnicianIds:primary?[primary]:[]);
  const multiplePrimary=primaryIds.size>1;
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
   position:p.position,gender:p.gender??'',existing:!!p.position,technicianId:p.technicianId||null,friendName:String(p.friendName||''),
   categoryState:{openCategory:''},
   originalItems:new Map((p.items||[]).map(item=>[item.serviceId,item])),
   items:new Map((p.items||[]).map(item=>[item.serviceId,{...item}])),
  });
  const people=options.participants.map(makeSelection), expanded=new Set([0]), max=Math.min(10,Math.max(1,Math.trunc(Number(options.maxPartySize)||1)));
  const ownerRemovalLocked=options.companionOwnerLocked===true;
  const ownerRemovalHint='這是好友同行預約，第一位為預約會員本人，不可移除。若本人無法到場，請取消原預約，由同行者自行預約。';
  const primarySelected=()=>people.some(p=>primaryIds.has(p.technicianId));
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
  const slotGrid=node('div');slotGrid.className='frontdesk-edit-time-grid';
  slotGrid.setAttribute('role','group');slotGrid.setAttribute('aria-label','可預約時間');
  let chosenTime=null,chosenTimeLabel='',slotEpoch=0,loadedKey=null;
  const slotButton=button('查看可預約時段',()=>void requestSlots());
  slotField.append(slotButton,slotStatus,slotGrid);
  const summary=node('fieldset');summary.className='frontdesk-edit-person';summary.append(node('legend','確認修改'));
  const summaryText=node('dl'),summaryPeople=node('div');
  summaryText.className='frontdesk-edit-confirm-meta';summaryText.setAttribute('aria-live','polite');
  summaryPeople.className='frontdesk-edit-review-people';summary.append(summaryText,summaryPeople);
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
    return ['technician','技師',multiplePrimary?'這筆預約至少需要一位安排活動專屬技師。':'這筆預約至少需要一位安排活動專屬技師。'];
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
     focusNotice:true,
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
   const fields=[
    ['預約日期',options.bookingDate||'—'],['預約時間',chosenTimeLabel||'尚未選擇時段'],['預約人數',people.length+' 位'],
   ];
   summaryText.replaceChildren(...fields.map(([label,value])=>{
    const field=node('div');field.append(node('dt',label),node('dd',value));return field;
   }));
   summaryPeople.replaceChildren();
   for(const [index,p] of people.entries()){
    const row=node('div');
    row.append(node('strong','第 '+(index+1)+' 位'+(p.friendName?' · '+p.friendName:'')+'：'+(technicians.find(t=>t.id===p.technicianId)?.name||'現場安排')));
    row.append(node('p',[...p.items.values()].map(item=>
     (serviceMap.get(item.serviceId)?.name||item.title||'原服務項目')+(item.quantity>1?' × '+item.quantity:'')).join('、')||'尚未選擇服務'));
    summaryPeople.append(row);
   }
  }
  function invalidate(){
   guidance?.refresh();
   slotEpoch++;chosenTime=null;chosenTimeLabel='';loadedKey=null;save.disabled=true;
   slotGrid.replaceChildren();slotButton.disabled=!complete();
   slotStatus.textContent=complete()?'選好人數、技師與服務後，查看同一天可預約時段。':'請先完成每位預約人的選擇。';
   updateSummary();
  }
  async function requestSlots(){
   if(!complete())return;
   const seq=++slotEpoch,participants=readPeople(),key=JSON.stringify(participants);
   slotButton.disabled=true;save.disabled=true;chosenTime=null;chosenTimeLabel='';loadedKey=null;
   slotStatus.textContent='正在查詢可預約時段…';slotGrid.replaceChildren();updateSummary();
   try{
    const data=await loadSlots(participants);
    if(seq!==slotEpoch||!form.isConnected)return;
    if(data?.bookingId!==options.bookingId||data.bookingDate!==options.bookingDate)throw Error('無法確認原預約日期。');
    const times=(data.slots||[]).filter(x=>x.available===true&&/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(x.startTime));
    slotStatus.textContent=times.length?'請選擇一個可預約時段。':'同一天目前沒有符合條件的時段。';
    for(const row of times){
     const label=[row.startTime,row.endTime].filter(Boolean).join(' ～ ');
     const control=choice(label,false,()=>{
      if(seq!==slotEpoch||key!==JSON.stringify(readPeople()))return;
      for(const sibling of slotGrid.children)sibling.setAttribute('aria-pressed','false');
      control.setAttribute('aria-pressed','true');chosenTime=row.startTime;chosenTimeLabel=label;loadedKey=key;save.disabled=false;updateSummary();
     });
     control.classList.add('frontdesk-edit-time-button');slotGrid.append(control);
    }
   }catch(error){
    if(seq===slotEpoch&&form.isConnected){
     if(onSlotError?.(error))return;
     slotStatus.textContent=error.message||'無法查詢時段，請稍後重試。';
    }
   }finally{if(seq===slotEpoch&&form.isConnected)slotButton.disabled=!complete();}
  }
  function removePerson(index){
   if(people.length<=1||(index===0&&ownerRemovalLocked))return;
   const removed=people.splice(index,1)[0];
   reassignmentNotice='';
   const previous=[...expanded];expanded.clear();
   for(const i of previous)if(i!==index)expanded.add(i>index?i-1:i);
   if(options.primaryRequired&&primaryIds.has(removed?.technicianId)&&!primarySelected()){
    if(multiplePrimary){
     reassignmentNotice='請選擇一位符合服務的活動專屬技師，再重新選擇預約時段。';
     expanded.clear();expanded.add(0);renderPeople();invalidate();
     const notice=peopleFields.querySelector('[data-primary-reassignment-notice]');
     notice?.scrollIntoView({block:'center',behavior:'instant'});notice?.focus({preventScroll:true});
     return;
    }
    const first=people[0],tech=technicians.find(t=>primaryIds.has(t.id));
    const before=first.items.size;
    if(tech){
     first.technicianId=primary;
     for(const [id] of first.items){
      const service=serviceMap.get(id);
      if(!service||!fitsTechnician(service,tech,first))first.items.delete(id);
     }
     if(first.items.size<before&&!selectedServices(first).some(item=>!isAddon(item)))first.items.clear();
    }
    reassignmentNotice=tech?'第一位已改為活動專屬技師。'+(first.items.size<before?'已移除不符合的服務，請重新選擇。':'請重新選擇預約時段。')
     :'活動專屬技師目前不可預約，無法查詢時段。';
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
  plus.dataset.editAddPerson='';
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
    const title='第 '+(index+1)+' 位預約'+(p.friendName?' · '+p.friendName:'');
    const card=node('details');card.className='frontdesk-edit-participant-card';
    card.dataset.editPerson=String(index);card.open=expanded.has(index);
    card.ontoggle=()=>{if(card.isConnected){if(card.open)expanded.add(index);else expanded.delete(index);}};
    const cardLabel=node('summary'),heading=node('span');
    heading.className='frontdesk-participant-heading';heading.append(node('strong',title));
    const chosenName=technicians.find(t=>t.id===p.technicianId)?.name||'現場安排';
    heading.append(node('span',chosenName+' ・ '+p.items.size+' 項服務'));
    if(!p.items.size){
     const warning=node('small','還未選擇預約項目');
     warning.className='frontdesk-participant-warning';heading.append(warning);
    }
    const chevron=node('span','⌄');chevron.className='frontdesk-participant-chevron';
    chevron.setAttribute('aria-hidden','true');cardLabel.append(heading,chevron);
    const person=node('fieldset');person.className='frontdesk-edit-person';
    person.setAttribute('aria-label',title);card.append(cardLabel,person);
    function refresh(revealFocus=false){
     const active=document.activeElement;
     const serviceFocus=active?.dataset.editService,fieldFocus=active?.dataset.editInput;
     renderPeople();invalidate();
     const current=peopleFields.querySelector('[data-edit-person="'+index+'"]');
     const next=[...(current?.querySelectorAll('button[data-edit-service],select[data-edit-input]')||[])].find(b=>
      serviceFocus?b.dataset.editService===serviceFocus:fieldFocus&&b.dataset.editInput===fieldFocus);
     const category=next?.closest('.booking-service-category[data-service-category-open="false"]');
     const focus=category&&window.matchMedia?.('(max-width: 768px)')?.matches
      ?category.querySelector('.service-category-trigger'):next;
     focus?.focus({preventScroll:true});
     if(revealFocus)focus?.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    }
    function appendSelect(kind,label,heading,choices,value,disabled,onChange){
     const row=node('div');row.className='frontdesk-edit-select-field';
     row.dataset.editRequired=kind;
     row.setAttribute('role','group');row.setAttribute('aria-label',label);
     const caption=node('label');caption.append(node('span',heading));
     const input=node('select');input.setAttribute('aria-label',label);input.dataset.editInput=kind;
     for(const [id,text] of choices){
      const option=node('option',text);option.value=id;input.append(option);
     }
     input.value=value;input.disabled=disabled;
     if(!disabled)input.onchange=()=>onChange(input.value);
     caption.append(input);row.append(caption);person.append(row);
     return row;
    }
    appendSelect('gender','預約人性別',p.existing?'此位預約人性別':'此位預約人性別（必選）',[
     ['',p.existing?'原預約未提供':'請選擇性別'],['male','男性'],['female','女性'],
    ],['male','female'].includes(p.gender)?p.gender:'',p.existing,gender=>{p.gender=gender;refresh();});
    const genderPending=!p.existing&&!['male','female'].includes(p.gender);
    if(genderPending){
     const hint=node('p','請先選擇此位預約人性別，再選擇技師及服務項目。');
     hint.className='frontdesk-service-empty';person.append(hint);
    }
    const requiringPrimary=soloPrimary();
    if(index===0&&reassignmentNotice){
     const notice=node('p',reassignmentNotice);notice.dataset.primaryReassignmentNotice='';
     notice.className='booking-required-scroll-notice';notice.setAttribute('role','status');notice.tabIndex=-1;
     person.append(notice);
    }
    const techChoices=technicians.filter(tech=>(!requiringPrimary||primaryIds.has(tech.id))&&
     (!multiplePrimary||!primaryIds.has(tech.id)||selectedServices(p).every(service=>fitsTechnician(service,tech,p)))&&
     !people.some(other=>other!==p&&other.technicianId===tech.id)).map(tech=>[tech.id,
      multiplePrimary&&primaryIds.has(tech.id)?tech.name+'（活動專屬技師）':tech.name]);
    const choiceRows=requiringPrimary?[['',multiplePrimary?
      (techChoices.length?'請選擇活動專屬技師':'活動專屬技師目前無法預約'):
      (techChoices.length?'請選擇活動專屬技師':'活動專屬技師目前無法預約')],...techChoices]:
     [['','現場安排'],...techChoices];
    // Keep the original assignment visible even when it no longer appears among eligible choices.
    // It must not become a selectable alternative or silently reset to onsite.
    if(p.technicianId&&!choiceRows.some(([id])=>id===p.technicianId)){
     choiceRows.unshift([p.technicianId,'原預約技師（目前不在可選名單）']);
    }
    const technicianField=appendSelect('technician','預約技師','預約技師',choiceRows,p.technicianId||'',
     genderPending||(requiringPrimary&&!techChoices.length),value=>{
      if(value&&!techChoices.some(([id])=>id===value))return;
      if(!value&&requiringPrimary)return;
      if(index===0)reassignmentNotice='';
      p.technicianId=value||null;refresh();
     });
    if(requiringPrimary||p.technicianId&&!techChoices.some(([id])=>id===p.technicianId)){
     for(const option of technicianField.querySelectorAll('option')){
      if(!techChoices.some(([id])=>id===option.value)&&(requiringPrimary||option.value))option.disabled=true;
     }
    }
    if(index===0&&reassignmentNotice)technicianField.classList.add('booking-required-field-outline');
    const chosen=technicians.find(t=>t.id===p.technicianId);
    const serviceHint=node('p');serviceHint.className='frontdesk-edit-service-hint';serviceHint.setAttribute('role','status');
    serviceHint.textContent=serviceIssue(selectedServices(p));
    const serviceArea=node('div');
    serviceArea.dataset.editRequired='service';
    serviceArea.setAttribute('role','group');
    serviceArea.setAttribute('aria-label','選擇服務項目');
    serviceArea.append(node('strong','選擇服務項目'),serviceHint);
    person.append(serviceArea);
    const sorter=window.BookingServicePriceSort;
    const buildGroups=selected=>{
     const groups=new Map();
     const source=selected?selectedServices(p):[...serviceMap.values()];
     for(const item of source){
      if(!selected&&(p.items.has(item.id)||item.active!==true||
        (Array.isArray(chosen?.allowedServiceIds)&&!chosen.allowedServiceIds.includes(item.id))||
        (item.femaleRequiresFemaleTechnician&&p.gender==='female'&&chosen&&chosen.gender!=='female')))continue;
      const label=categoryOf(item)||'其他',key=categoryKey(label);
      const group=groups.get(key)||{label,services:[]};
      group.services.push(item);groups.set(key,group);
     }
     const entries=[...groups.values()];
     return sorter?.sortGroupsByType(entries,options.serviceTypes)||entries;
    };
    for(const selected of [false,true]){
     const listing=node('fieldset');listing.className='frontdesk-service-listing';listing.disabled=genderPending;
     const listingName=selected?'目前選擇':'可選項目';
     listing.append(node('legend',listingName));
     const catalog=selected?listing:node('div');
     if(!selected){catalog.className='service-picker';listing.append(catalog);}
     let hasItems=false;
     for(const {label:category,services:allServices} of buildGroups(selected)){
      const services=!selected&&sorter?sorter.sortEntriesByPrice(allServices,item=>({priceAmount:item.priceAmount,title:item.name,serviceId:item.id})):allServices;
      if(!services.length)continue;
      hasItems=true;
      const section=node('section'), items=node('div');items.className='frontdesk-service-rows';
      const color=window.BookingServiceTypeColor?.slot(category);
      section.className='frontdesk-edit-service-group'+(Number.isInteger(color)?' service-type-color-'+color:'');
      if(!selected){
       section.classList.add('service-type-group','booking-service-category');
       section.dataset.serviceCategory=categoryKey(category);
       items.classList.add('service-picker');
      }
      section.setAttribute('aria-label',category+'服務');
      section.append(node('strong',category+'（'+services.length+'）'),items);
      for(const service of services){
       const entry=p.items.get(service.id), card=node('article');
       card.className='frontdesk-edit-option frontdesk-service-row';
       const content=node('div');content.className='frontdesk-service-text';
       content.append(node('strong',service.name));
       const meta=[service.durationMinutes&&'服務 '+service.durationMinutes+' 分鐘',isAddon(service)&&'加購／需搭配一般項目',entry?.quantity>1&&'原預約 '+entry.quantity+' 份'].filter(Boolean).join(' · ');
       if(meta)content.append(node('small',meta));
       const action=choice(selected?'移除':'增加',selected,event=>{
        if(genderPending)return;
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
        refresh(event.detail===0);
       });
       action.classList.add(selected?'frontdesk-service-remove':'frontdesk-service-add');
       action.dataset.editService=service.id;
       action.setAttribute('aria-label',(selected?'移除 ':'增加 ')+service.name);
       card.append(content,action);
       items.append(card);
      }
      catalog.append(section);
     }
     if(!selected)window.BookingServiceCategoryPicker?.enhance(catalog,index,{localState:true,selectionState:p.categoryState});
     if(!hasItems){
      const empty=node('p',selected?'尚未選擇預約項目':'目前沒有其他可加入的項目');
      empty.className='frontdesk-service-empty';listing.append(empty);
     }
     serviceArea.append(listing);
    }
    if(people.length>1){
     const actions=node('div');actions.className='frontdesk-edit-actions';
     const remove=button('移除第 '+(index+1)+' 位預約人',()=>removePerson(index));
     if(index===0&&ownerRemovalLocked){
      remove.disabled=true;
      const hint=node('p',ownerRemovalHint);hint.className='frontdesk-service-empty';hint.setAttribute('role','note');
      person.append(hint);
     }
     actions.append(remove);
     person.append(actions);
    }
    peopleFields.append(card);
   }
   peopleFields.append(addPerson);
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
 // The server provides the reason from the same booking card projection
 // used by both desks. Never infer eligibility from a browser clock.
 window.FrontdeskBookingEditForm.unavailableMessage=reason=>({
  started:'已超過預約時間，請由管理端處理修改。',
  phone:'電話／現場登記的預約，請由管理端處理修改。',
  incomplete:'預約資料不完整，請由管理端處理修改。',
  status:'目前預約狀態無法修改，請由管理端處理。',
  cancellation:'取消申請待審核，請交由商家管理員處理。'
 })[reason]||'這筆預約目前無法在櫃檯修改，請交由管理端處理。';
})();
