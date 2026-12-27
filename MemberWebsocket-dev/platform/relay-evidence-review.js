// The root-only settings panel owns this short-lived view. Every read must
// independently pass server authorization. No public image URLs or storage.
const action='platform.root.mobilerun.evidence';
const resultText={confirmed:'已確認預約',review:'待確認',failed:'未能確認'};
const noticeText={accepted:'已送出',pending:'待送出',sending:'結果待確認',failed:'通知失敗',skipped:'未發送'};
const operation=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const week=7*24*60*60*1000;
function validItem(item,now,history=false){
  if(typeof item?.operationId!=='string'||!operation.test(item.operationId)||
     !Number.isSafeInteger(item.capturedAt)||item.capturedAt<=0||item.capturedAt>now||
     typeof item.result!=='string'||!Object.hasOwn(resultText,item.result))return false;
  if(history){
    if(item.capturedAt+week<=now||['expiresAt','missing','first','second'].some(k=>Object.hasOwn(item,k)))return false;
  }else if(!Number.isSafeInteger(item.expiresAt)||item.expiresAt<=now||item.expiresAt-item.capturedAt>120_000||
           ![null,'first','second'].includes(item.missing))return false;
  if(item.result!=='confirmed')return item.noticeStatus===null&&item.notifiedAt===null;
  if(item.missing||item.noticeStatus!==null&&(typeof item.noticeStatus!=='string'||!Object.hasOwn(noticeText,item.noticeStatus)))return false;
  if(item.noticeStatus!=='accepted')return item.notifiedAt===null;
  return typeof item.notifiedAt==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(item.notifiedAt)&&
    Date.parse(item.notifiedAt)>=item.capturedAt&&Date.parse(item.notifiedAt)<=now;
}
const sameEvent=(a,b)=>['operationId','capturedAt','expiresAt','missing','result','noticeStatus','notifiedAt']
  .every(field=>a[field]===b[field]);
const time=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium',hour12:false});

function outcome(row){
  const result=document.createElement('p');
  result.className='mobilerun-recognition-result';
  const sent=row.notifiedAt?'　'+time.format(new Date(row.notifiedAt)):'';
  const notice=row.noticeStatus===null?'無通知紀錄':noticeText[row.noticeStatus]+sent;
  result.textContent='辨識結果：'+resultText[row.result]+'　會員通知：'+notice;
  return result;
}

function stamp(row){
  const timestamp=document.createElement('time');
  timestamp.dateTime=new Date(row.capturedAt).toISOString();
  timestamp.textContent='檢查時間（臺灣） '+time.format(row.capturedAt);
  return timestamp;
}

function cropFigure(label,image){
  if(!image||![image.width,image.height].every(n=>Number.isInteger(n)&&n>0&&n<=2048)||
     typeof image.rgb!=='string'||image.rgb.length>640_000||image.rgb.length!==image.width*image.height*4||
     !/^[A-Za-z0-9+/]+$/.test(image.rgb))throw Error('Invalid crop');
  const rgb=atob(image.rgb);
  const figure=document.createElement('figure');
  const caption=document.createElement('figcaption');
  caption.textContent=label;
  const canvas=document.createElement('canvas');
  canvas.width=image.width;
  canvas.height=image.height;
  canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',label+'，已遮蔽');
  const context=canvas.getContext('2d');
  const pixels=context.createImageData(image.width,image.height);
  for(let i=0,j=0;i<rgb.length;i+=3,j+=4){
    pixels.data[j]=rgb.charCodeAt(i);
    pixels.data[j+1]=rgb.charCodeAt(i+1);
    pixels.data[j+2]=rgb.charCodeAt(i+2);
    pixels.data[j+3]=255;
  }
  context.putImageData(pixels,0,0);
  pixels.data.fill(0);
  const button=document.createElement('button');
  button.type='button';button.className='secondary';
  function zoom(enlarged){
    canvas.classList.toggle('enlarged',enlarged);
    button.textContent=(enlarged?'縮回':'放大')+label;
    button.setAttribute('aria-pressed',String(enlarged));
  }
  zoom(false);
  button.onclick=()=>zoom(button.getAttribute('aria-pressed')!=='true');
  const viewport=document.createElement('div');
  viewport.append(canvas);
  figure.append(caption,button,viewport);
  return figure;
}

export function createPrivateReview(container,request,tenantId,current,unavailable){
  let selection=0,expiryTimer;
  function eraseImages(){
    for(const canvas of container.querySelectorAll('canvas'))canvas.width=0;
  }
  function clear(){
    selection++;
    clearTimeout(expiryTimer);
    eraseImages();
    container.replaceChildren();
  }
  async function show(){
    const list=await request(action,{tenantId},current);
    if(!current())return;
    const now=Date.now();
    const history=list?.history;
    if(list?.tenantId!==tenantId||
       !Array.isArray(history)||history.length>20||!history.every(item=>validItem(item,now,true))||
       !Array.isArray(list.items)||list.items.length+history.length>20||!list.items.every(item=>validItem(item,now)&&!item.first&&!item.second)||
       new Set([...list.items,...history].map(item=>item.operationId)).size!==list.items.length+history.length)return unavailable();
    if(!list.items.length&&!history.length){container.textContent='目前沒有可檢視的紀錄。';return;}
    // Clear everything together at the first deadline, even during a detail
    // read. Text-only history never grants access to expired crops.
    const deadline=Math.min(now+120_000,...list.items.map(item=>item.expiresAt),...history.map(item=>item.capturedAt+week));
    // timer-policy: deadline; reason=Erase private records even while idle; cleanup=clear on close or revocation; test=MemberWebsocket-dev/tests/browser/mobilerun-private-pair.spec.cjs
    expiryTimer=setTimeout(unavailable,deadline-now);
    if(history.length){
      const title=document.createElement('h4');
      title.textContent='近期紀錄（無可檢視截圖）';
      const records=document.createElement('ul');
      records.setAttribute('aria-label','近期辨識與通知結果');
      for(const item of history){
        const record=document.createElement('li');
        record.append(stamp(item),outcome(item));
        records.append(record);
      }
      container.replaceChildren(title,records);
    }
    if(!list.items.length)return;
    const picker=document.createElement('select');
    picker.setAttribute('aria-label','選擇引用紀錄');
    const article=document.createElement('article');
    container.prepend(picker,article);
    list.items.forEach((item,i)=>picker.add(new Option((i+1)+'　'+time.format(item.capturedAt)+'　'+resultText[item.result]+(item.missing?'　缺圖':''),String(i))));
    async function choose(){
      if(!current())return;
      const selected=++selection,entry=list.items[picker.selectedIndex];
      const active=()=>current()&&selected===selection;
      eraseImages();
      article.textContent='正在讀取截圖…';
      if(!entry||Date.now()>=deadline)return unavailable();
      try{
        const row=await request(action,{tenantId,operationId:entry.operationId},active);
        if(!active())return;
        if(Date.now()>=deadline||!validItem(row,Date.now())||row.tenantId!==tenantId||
           !sameEvent(row,entry))return unavailable();
        const body=document.createElement('div');
        if(row.missing){
          if(row.first||row.second)return unavailable();
          body.setAttribute('role','status');
          body.textContent=row.missing==='second'?'缺少原預約截圖，待確認':'缺少引用回覆截圖，待確認';
        }else{
          body.className='mobilerun-pair';
          body.append(cropFigure('引用預約回覆',row.first),cropFigure('原預約資料',row.second));
        }
        if(Date.now()>=deadline)return unavailable();
        article.replaceChildren(stamp(row),outcome(row),body);
        // The opener sits near the end of a long settings dialog. Reveal
        // the selected pair without moving keyboard focus to the images.
        article.scrollIntoView({block:'nearest'});
      }catch{if(active())unavailable();}
    }
    picker.onchange=()=>void choose();
    await choose();
  }
  return {show,clear};
}
