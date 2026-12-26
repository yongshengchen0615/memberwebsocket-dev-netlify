// A disconnected review surface for synthetic crops only. The server must
// authorize the complete pair on every read. The parent must call clear() on
// navigation, loss of access or expiry, even if a request is still pending.
const entitled = s => s?.role === 'root' && s.active === true && s.enabled === true &&
  [s.tenantId,s.roomKey,s.authorizationVersion].every(x=>typeof x==='string' && x.length);
const matches = (s, row) => entitled(s) && row?.tenantId === s.tenantId &&
  row.roomKey === s.roomKey && row.authorizationVersion === s.authorizationVersion;
const valid = image => image && [image.width,image.height].every(n=>Number.isSafeInteger(n) && n>0) &&
  image.width * image.height <= 16_777_216 && image.rgb instanceof Uint8Array &&
  image.rgb.length === image.width * image.height * 3;

function cropFigure(label,image){
  const figure=document.createElement('figure');
  figure.style.cssText='margin:0;min-width:0;overflow:auto';
  const caption=document.createElement('figcaption');
  caption.textContent=label;
  const canvas=document.createElement('canvas');
  canvas.width=image.width;
  canvas.height=image.height;
  canvas.style.cssText='display:block;max-width:100%;margin-top:8px';
  canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',label+'，已遮蔽');
  const context=canvas.getContext('2d');
  const pixels=context.createImageData(image.width,image.height);
  for(let i=0,j=0;i<image.rgb.length;i+=3,j+=4){
    pixels.data[j]=image.rgb[i];
    pixels.data[j+1]=image.rgb[i+1];
    pixels.data[j+2]=image.rgb[i+2];
    pixels.data[j+3]=255;
  }
  context.putImageData(pixels,0,0);
  const button=document.createElement('button');
  button.type='button';
  button.style.cssText='min-height:44px;margin-block:6px;font:inherit';
  const zoom = enlarged => {
    canvas.style.maxWidth=enlarged?'none':'100%';
    button.textContent=(enlarged?'縮回':'放大')+label;
    button.setAttribute('aria-pressed',String(enlarged));
  };
  zoom(false);
  button.onclick=()=>zoom(button.getAttribute('aria-pressed')!=='true');
  figure.append(caption,button,canvas);
  return figure;
}

export function mountPrivatePair(container, currentScope) {
  let generation=0, expiryTimer;
  function clear() {
    generation++;
    clearTimeout(expiryTimer);
    for (const canvas of container.querySelectorAll('canvas')) canvas.width=0;
    container.replaceChildren();
  }
  async function show(operationId,load) {
    clear();
    const current=generation, scope={...currentScope()};
    if(!entitled(scope) || typeof operationId!=='string' || !operationId) return;
    let row;
    try {row=await load(operationId);} catch {return;}
    if(current!==generation || !matches(currentScope(),scope) || !matches(scope,row) ||
       row.operationId!==operationId || !Number.isSafeInteger(row.capturedAt) ||
       !Number.isSafeInteger(row.expiresAt) || row.capturedAt > Date.now() ||
       row.expiresAt <= Date.now() || !Number.isFinite(new Date(row.capturedAt).valueOf()))return;
    function checkExpiry() {
      if (generation!==current) return;
      const remaining=row.expiresAt-Date.now();
      if (remaining<=0 || !matches(currentScope(),scope)) return clear();
      expiryTimer=setTimeout(checkExpiry,Math.min(remaining,2_147_483_647));
    }
    const time=document.createElement('time');
    time.dateTime=new Date(row.capturedAt).toISOString();
    time.textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'medium',
      timeStyle:'medium',hour12:false}).format(row.capturedAt);
    const body=document.createElement('div');
    body.style.cssText='display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr))';
    if(!valid(row.first)||!valid(row.second)){
      body.setAttribute('role','status');
      body.textContent=valid(row.first)?'缺少原預約截圖，待確認':'缺少引用回覆截圖，待確認';
    }else{
      body.append(cropFigure('引用預約回覆',row.first),cropFigure('原預約資料',row.second));
    }
    container.replaceChildren(time,body);
    checkExpiry();
  }
  return {show,clear};
}
