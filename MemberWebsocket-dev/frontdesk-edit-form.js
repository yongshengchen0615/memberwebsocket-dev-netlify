(() => {
 'use strict';
 window.FrontdeskBookingEditForm = ({node,options,feedback,close}) => {
   const form=node('form'), readers=[];
   const fields=node('div');fields.className='frontdesk-edit-fields';
   const services=Array.isArray(options.services)?options.services:[];
   const serviceMap=new Map(services.map(item=>[item.id,item]));
   const option=(select,value,label)=>{const x=node('option',label);x.value=value;select.append(x);};
   const save=node('button','儲存修改');save.type='submit';save.className='frontdesk-primary';
   const cancel=node('button','取消');cancel.type='button';cancel.onclick=()=>close();
   for(const p of options.participants){
    const field=node('fieldset');field.className='frontdesk-edit-person';
    field.append(node('legend','第 '+p.position+' 位預約'));
    const techLabel=node('label','預約技師'),tech=node('select');
    option(tech,'','現場安排');
    for(const x of (options.technicians||[]))option(tech,x.id,x.name);
    if(p.technicianId&&!Array.from(tech.options).some(x=>x.value===p.technicianId))
     option(tech,p.technicianId,'原技師（請重新選擇）');
    tech.value=p.technicianId||'';techLabel.append(tech);field.append(techLabel);
    const items=node('div');items.className='frontdesk-edit-items';
    const serviceLabel=node('label','加入服務項目'),catalog=node('select');
    option(catalog,'','選擇項目');
    for(const item of services.filter(x=>x.active===true))
     option(catalog,item.id,[item.type,item.name,item.durationMinutes&&item.durationMinutes+' 分'].filter(Boolean).join('・'));
    serviceLabel.append(catalog);
    const add=node('button','加入');add.type='button';
    const addRow=node('div');addRow.className='frontdesk-edit-add';
    addRow.append(serviceLabel,add);field.append(items,addRow);
    const chosen=new Map();
    function addItem(id,count,title){
     if(chosen.has(id))return;
     const item=serviceMap.get(id),name=item?.name||title||'原服務項目';
     const row=node('div');row.className='frontdesk-edit-item';
     const label=node('label',name),quantity=node('select');
     quantity.setAttribute('aria-label',name+'數量');
     option(quantity,'1','1 份');option(quantity,'2','2 份');quantity.value=String(count);
     if(item?.active!==true)quantity.disabled=true;
     label.append(quantity);
     const remove=node('button','移除');remove.type='button';remove.setAttribute('aria-label','移除 '+name);
     remove.onclick=()=>{chosen.delete(id);row.remove();catalog.focus();};
     row.append(label,remove);items.append(row);chosen.set(id,{quantity});
    }
    for(const item of p.items||[])addItem(item.serviceId,item.quantity,item.title);
    add.onclick=()=>{if(catalog.value){addItem(catalog.value,1);catalog.value='';catalog.focus();}};
    readers.push(()=>({position:p.position,technicianId:tech.value||null,
     items:[...chosen].map(([serviceId,x])=>({serviceId,quantity:Number(x.quantity.value)}))}));
    fields.append(field);
   }
   const controls=node('div');controls.className='frontdesk-edit-actions';controls.append(cancel,save);
   const footer=node('footer');footer.className='frontdesk-edit-footer';footer.append(feedback,controls);
   form.append(fields,footer);
   return {form,readers,cancel,save};
 };
})();
