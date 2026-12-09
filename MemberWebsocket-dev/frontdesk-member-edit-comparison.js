(() => {
  'use strict';
  const el=(tag,text)=>{
    const element=document.createElement(tag);
    if(typeof text==='string')element.textContent=text;
    return element;
  };
  const value=(item,limit=500)=>typeof item==='string'?item.trim().slice(0,limit):'';
  const startPattern=/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
  const valid=side=>side&&startPattern.test(side.startAt||'')&&Array.isArray(side.participants)&&side.participants.length>0;
  function render(comparison) {
    if(!comparison||typeof comparison!=='object')return null;
    const root=el('section');
    root.className='member-edit-comparison';
    root.append(el('h4','會員最近一次修改預約'));
    if(comparison.available!==true||!valid(comparison.before)||!valid(comparison.after)){
      root.append(el('p','這筆改單未保留原預約資料，無法顯示前後對照。'));
      return root;
    }
    const grid=el('div');
    grid.className='member-edit-comparison-grid';
    for(const [key,label] of [['before','原預約'],['after','修改後預約']]){
      const side=comparison[key];
      const section=el('section');
      section.dataset.comparisonSide=key;
      const start=side.startAt.slice(0,16).replace('T',' ');
      const end=startPattern.test(side.endAt||'')?side.endAt.slice(0,16).replace('T',' '):'';
      const endLabel=end.slice(0,10)===start.slice(0,10)?end.slice(11):end;
      section.append(el('h5',label),el('p','預約時間：'+start+(endLabel?' – '+endLabel:'')),
        el('p','預約人數：'+side.participants.length+' 位'));
      const groupNote=value(side.note);
      if(groupNote)section.append(el('p','會員備註：'+groupNote));
      const people=el('ol');
      for(const [index,detail] of side.participants.entries()){
        const person=detail||{},row=el('li');
        row.append(el('strong','第 '+(Number(person.position)||index+1)+' 位預約'));
        const gender={male:'男性',female:'女性'}[person.gender];
        if(gender)row.append(el('p','性別：'+gender));
        const items=Array.isArray(person.items)?person.items.filter(item=>value(item?.title)).map(item=>
          value(item.title)+(Number(item.quantity)>1?' × '+Number(item.quantity):'')):[];
        row.append(el('p','預約項目：'+(items.join('、')||'未提供')),
          el('p','預約技師：'+(value(person.technician,64)||'未指定技師')));
        const note=value(person.note);
        if(note&&note!==groupNote)row.append(el('p','個別備註：'+note));
        people.append(row);
      }
      section.append(people);
      grid.append(section);
    }
    root.append(grid);
    return root;
  }
  window.FrontdeskMemberEditComparison=Object.freeze({render});
})();
