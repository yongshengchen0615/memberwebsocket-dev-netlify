// The root-only settings panel owns this short-lived view. Every read must
// independently pass server authorization. No public image URLs or storage.
const action='platform.root.mobilerun.evidence';
const opaque=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(value);
const validItem=(item,now)=>item?.roomNumber===1&&opaque(item.operationId)&&
  Number.isSafeInteger(item.capturedAt)&&item.capturedAt>=0&&item.capturedAt<=now&&
  Number.isSafeInteger(item.expiresAt)&&item.expiresAt>now&&item.expiresAt-item.capturedAt<=120_000&&
  [null,'first','second'].includes(item.missing);
const time=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium',hour12:false});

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
    if(list?.tenantId!==tenantId||!opaque(list.roomKey)||!opaque(list.authorizationVersion)||
       !Array.isArray(list.items)||list.items.length>20||!list.items.every(item=>validItem(item,now))||
       new Set(list.items.map(item=>item.operationId)).size!==list.items.length)return unavailable();
    if(!list.items.length){container.textContent='目前沒有可檢視的紀錄。';return;}
    // Clear the picker as well as the pair at the first expiry, even while
    // a different detail is still loading. Never refresh automatically.
    const deadline=Math.min(...list.items.map(item=>item.expiresAt));
    // timer-policy: deadline; reason=Erase private records even while idle; cleanup=clear on close or revocation; test=MemberWebsocket-dev/tests/browser/mobilerun-private-pair.spec.cjs
    expiryTimer=setTimeout(unavailable,deadline-now);
    const picker=document.createElement('select');
    picker.setAttribute('aria-label','選擇引用紀錄');
    const article=document.createElement('article');
    container.replaceChildren(picker,article);
    list.items.forEach((item,i)=>picker.add(new Option((i+1)+'　'+time.format(item.capturedAt)+(item.missing?'　缺圖':''),String(i))));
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
           row.roomKey!==list.roomKey||row.authorizationVersion!==list.authorizationVersion||
           row.operationId!==entry.operationId||row.capturedAt!==entry.capturedAt||
           row.expiresAt!==entry.expiresAt||row.missing!==entry.missing)return unavailable();
        const timestamp=document.createElement('time');
        timestamp.dateTime=new Date(row.capturedAt).toISOString();
        timestamp.textContent='擷取時間（臺灣） '+time.format(row.capturedAt);
        const body=document.createElement('div');
        if(row.missing){
          body.setAttribute('role','status');
          body.textContent=row.missing==='second'?'缺少原預約截圖，待確認':'缺少引用回覆截圖，待確認';
        }else{
          body.className='mobilerun-pair';
          body.append(cropFigure('引用預約回覆',row.first),cropFigure('原預約資料',row.second));
        }
        if(Date.now()>=deadline)return unavailable();
        article.replaceChildren(timestamp,body);
        // The opener sits near the end of a long settings dialog. Reveal
        // the selected pair without moving keyboard focus to the images.
        container.scrollIntoView({block:'nearest'});
      }catch{if(active())unavailable();}
    }
    picker.onchange=()=>void choose();
    await choose();
  }
  return {show,clear};
}
