// A private review surface for redacted crops. The server must
// authorize the complete pair on every read. The parent must call clear() on
// navigation, loss of access or expiry, even if a request is still pending.
const entitled = s => s?.role === 'root' && s.active === true && s.enabled === true &&
  [s.tenantId,s.roomKey,s.authorizationVersion].every(x=>typeof x==='string' && x.length);
const matches = (s, row) => entitled(s) && row?.tenantId === s.tenantId &&
  row.roomKey === s.roomKey && row.authorizationVersion === s.authorizationVersion;
const valid = image => image && [image.width,image.height].every(n=>Number.isSafeInteger(n) && n>0 && n<=8192) &&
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

export function mountPrivatePair(container, currentScope, onExpiry=null) {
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
      if (remaining<=0 || !matches(currentScope(),scope)){clear();onExpiry?.();return;}
      // timer-policy: deadline; reason=Erase private canvases at the server expiry even while idle; cleanup=clear on close or revocation; test=MemberWebsocket-dev/tests/browser/mobilerun-private-pair.spec.cjs
      expiryTimer=setTimeout(checkExpiry,Math.min(remaining,2_147_483_647));
    }
    const time=document.createElement('time');
    time.dateTime=new Date(row.capturedAt).toISOString();
    time.textContent=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'medium',
      timeStyle:'medium',hour12:false}).format(row.capturedAt);
    const body=document.createElement('div');
    body.style.cssText='display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))';
    if(!valid(row.first)||!valid(row.second)){
      body.setAttribute('role','status');
      body.textContent=row.missing==='second'||valid(row.first)?'缺少原預約截圖，待確認':'缺少引用回覆截圖，待確認';
    }else{
      body.append(cropFigure('引用預約回覆',row.first),cropFigure('原預約資料',row.second));
    }
    container.replaceChildren(time,body);
    checkExpiry();
  }
  return {show,clear};
}

// Reads use the existing authenticated request and
// receive only redacted RGB, never a public link or an image access token.
function unpack(frame){
  if(!frame||typeof frame.rgb!=='string'||frame.rgb.length>2_000_000)return null;
  const rgb=Uint8Array.from(atob(frame.rgb),c=>c.charCodeAt(0));
  return {width:frame.width,height:frame.height,rgb};
}
export function createPrivateReview(){
  let active=null;
  function release(){
    const prior=active;
    active=null;
    if(!prior)return;
    prior.panel.removeEventListener('close',prior.close);
    document.removeEventListener('visibilitychange',prior.erase);
    window.removeEventListener('pagehide',prior.erase);
    prior.erase();
    prior.section.remove();
  }
  function open(panel,request,tenant){
    if(!panel||!tenant?.id||!tenant.name)return;
    if(!panel.open||!panel.querySelector('#rootMerchantRelayTitle'))return;
    release();
    const section=document.createElement('section');
    section.className='mobilerun-section';
    section.setAttribute('aria-label','預約引用紀錄');
    const action=document.createElement('button');
    action.type='button';
    action.textContent='檢視預約引用紀錄';
    const hint=document.createElement('p');
    hint.id='rootMerchantRelayReviewHint';
    hint.className='hint';
    hint.textContent='僅供人工核對。截圖無法證明 LINE 原生訊息已送達。檢視不會變更預約或發送通知。';
    action.setAttribute('aria-describedby',hint.id);
    const content=document.createElement('div');
    content.style.minWidth='0';
    section.append(hint,action,content);
    panel.insertBefore(section,panel.querySelector('.mobilerun-settings-footer'));
    const tenantId=tenant.id;
    let scope=null,version=0,viewer=null;
    const erase=()=>{
      version++;
      scope=null;
      viewer?.clear();
      viewer=null;
      action.disabled=false;
      content.replaceChildren();
    };
    const state={tenantId,panel,section,erase,close:()=>{if(!panel.open&&active===state)release();}};
    active=state;
    panel.addEventListener('close',state.close);
    document.addEventListener('visibilitychange',erase);
    window.addEventListener('pagehide',erase);
    action.onclick=async()=>{
      if(action.disabled||active!==state||!panel.open)return;
      erase();
      const started=version;
      const current=()=>version===started&&active===state&&panel.open&&section.isConnected;
      const unavailable=()=>{
        if(!current())return;
        erase();
        content.textContent='無法確認檢視權限或紀錄已到期，請重新讀取。';
      };
      action.disabled=true;
      try{
        const list=await request('platform.root.mobilerun.evidence',{tenantId},current);
        if(!current())return;
        if(list?.tenantId!==tenantId||!list.roomKey||!list.authorizationVersion||!Array.isArray(list.items)||list.items.length>20||
           new Set(list.items.map(item=>item.operationId)).size!==list.items.length)throw Error('invalid list');
        scope={role:'root',active:true,enabled:true,tenantId,roomKey:list.roomKey,authorizationVersion:list.authorizationVersion};
        if(!list.items.length){content.textContent='目前沒有可檢視的紀錄。';return;}
        // Fetch just the selected, bounded pair. Do not prefetch an image
        // for every operation in a busy room.
        const picker=document.createElement('select');
        picker.setAttribute('aria-label','選擇引用紀錄');
        picker.style.cssText='width:100%;min-width:0;max-width:100%';
        const article=document.createElement('article');
        article.style.cssText='min-width:0;margin:12px 0;padding:8px';
        content.append(picker,article);
        const display=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium',hour12:false});
        list.items.forEach((item,i)=>picker.add(new Option((i+1)+'　'+(item.roomNumber?'聊天室 '+item.roomNumber+'　':'')+display.format(item.capturedAt)+(item.missing?'　缺圖':''),String(i))));
        viewer=mountPrivatePair(article,()=>scope,unavailable);
        let selection=0;
        async function choose(){
          if(!current())return;
          const selected=++selection,entry=list.items[picker.selectedIndex];
          if(!entry)return unavailable();
          await viewer.show(entry.operationId,async operationId=>{
            const row=await request('platform.root.mobilerun.evidence',{tenantId,operationId},current);
            if(!current()||selected!==selection||row?.capturedAt!==entry.capturedAt||row?.expiresAt!==entry.expiresAt||
              row?.missing!==entry.missing||row?.roomNumber!==entry.roomNumber||!matches(scope,row))return null;
            return {...row,first:unpack(row.first),second:unpack(row.second)};
          });
          if(current()&&selected===selection&&!article.hasChildNodes())unavailable();
        }
        picker.onchange=()=>void choose();
        await choose();
      }catch{unavailable();}
      finally{if(current())action.disabled=false;}
    };
  }
  return {
    open,
    clear:release,
    sync(tenants,allowed){
      // Clear on any authorization refresh, even if this tenant is still
      // listed. Its contact grant may have changed without a tenant rename.
      if(active){
        if(!allowed||!tenants.some(t=>t.id===active.tenantId))release();
        else active.erase();
      }
    },
  };
}

// The isolated integration also mounts the reader around the original editor.
export function withPrivateEvidence(settings){
  const review=createPrivateReview();
  return {
    open(panel,request,tenant){
      if(!panel||!tenant?.id||!tenant.name)return;
      const previous=panel.querySelector('#rootMerchantRelayTitle');
      settings.open(panel,request,tenant);
      if(panel.querySelector('#rootMerchantRelayTitle')!==previous)review.open(panel,request,tenant);
    },
    clear(){review.clear();settings.clear();},
    sync(tenants,allowed){review.sync(tenants,allowed);settings.sync(tenants,allowed);},
  };
}
