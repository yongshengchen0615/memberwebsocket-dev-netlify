(function(host){
 'use strict';
 const activity=['pointerdown','click','keydown','input','wheel','touchmove'];
 const capture={capture:true,passive:true};
 const keyPattern=/^[a-f0-9]{64}$/;
 function create({scope,minutes,onExpire,onReturn,onActivity}){
  if(typeof scope!=='string'||!scope||!Number.isSafeInteger(minutes)||minutes<1||minutes>2147483647)throw Error('無法確認閒置設定。');
  const limit=minutes*60000,storeKey='portal-browser-idle-v1:'+encodeURIComponent(scope);
  let current=null,pendingBegin=false,expired=false,alarm=null,watching=false,touchPending=false,lastTouch=-Infinity,epoch=0,hiddenSeen=false,blurred=false,returned=false,returnPending=false;
  function read(){try{return JSON.parse(host.sessionStorage.getItem(storeKey)||'null');}catch{return null;}}
  function save(value){try{host.sessionStorage.setItem(storeKey,JSON.stringify(value));}catch{/* no persistent session in restricted browser */}}
  function remaining(record=current){const now=Date.now();return keyPattern.test(record?.key||'')&&Number.isFinite(record.lastActive)&&now>=record.lastActive?Math.max(0,record.lastActive+limit-now):0;}
  function clear(){if(alarm!==null)host.clearTimeout(alarm);alarm=null;}
  function expire(){
   if(expired)return;expired=true;epoch++;current=null;pendingBegin=false;touchPending=false;clear();save({expired:true});
   hiddenSeen ||= host.document.hidden;onExpire?.();
  }
  function active(){if(!current||expired)return false;if(!remaining()){expire();return false;}return true;}
  function arm(){clear();if(!active())return;
   // timer-policy: deadline; reason=expire this verified portal session at its configured inactivity deadline; cleanup=stop/expire clear deadline and listeners; test=tests/portal_browser_idle.test.js
   alarm=host.setTimeout(()=>{alarm=null;if(active())arm();},Math.min(2147483647,remaining()));
  }
  function resume(isReturn=false){
   if(!expired||returned||!watching)return;
   if(isReturn&&!host.document.hidden){returnPending=true;blurred=false;}
   if(!returnPending||blurred||host.document.hidden||host.navigator.onLine===false)return;
   returned=true;returnPending=false;onReturn?.();
  }
  function visibility(event){if(host.document.hidden){hiddenSeen=true;returnPending=false;return;}const returning=hiddenSeen||event?.isTrusted;hiddenSeen=false;active();if(returning)resume(true);}
  function blur(){blurred=true;returnPending=false;}
  function focus(event){const returning=blurred||event?.isTrusted;blurred=false;active();if(returning)resume(true);}
  function pageshow(event){active();if(event.persisted)resume(true);}
  function online(){resume();}
  function record(event){
   if(!event.isTrusted||host.document.hidden)return;
   // A frozen webview can miss both the deadline and foreground events.
   // Recheck first, even offline. Never send a touch for an expired key.
   if(!active()){
    // A fast rejection can put a new watcher in place before the same
    // tap's click. Standalone keyboard/assistive clicks have detail zero.
    const click=event.type==='click'&&(!host.PointerEvent||!event.detail);
    if(event.type==='pointerdown'||click||(event.type==='keydown'&&!event.repeat))resume(true);
    return;
   }
   if(host.navigator.onLine===false||pendingBegin||touchPending)return;
   const started=Date.now();if(started-lastTouch<Math.min(15000,limit/4))return;
   lastTouch=started;touchPending=true;const marker=epoch,key=current.key;
   Promise.resolve(onActivity?.({key,operation:'touch'})).then(ok=>{
    if(ok===true&&marker===epoch&&current?.key===key&&active()){current={key,lastActive:started};save(current);arm();}
   }).catch(()=>{}).finally(()=>{if(marker===epoch)touchPending=false;});
  }
  function watch(){if(watching)return;watching=true;for(const event of activity)host.addEventListener(event,record,capture);
   host.addEventListener('visibilitychange',visibility,capture);host.addEventListener('blur',blur);host.addEventListener('focus',focus);host.addEventListener('pageshow',pageshow);host.addEventListener('online',online);
   arm();
  }
  function stop(){epoch++;clear();touchPending=false;if(!watching)return;watching=false;
   for(const event of activity)host.removeEventListener(event,record,capture);
   host.removeEventListener('visibilitychange',visibility,capture);host.removeEventListener('blur',blur);host.removeEventListener('focus',focus);host.removeEventListener('pageshow',pageshow);host.removeEventListener('online',online);
  }
  function begin(){epoch++;expired=false;returned=false;returnPending=false;lastTouch=-Infinity;const bytes=host.crypto.getRandomValues(new Uint8Array(32));current={key:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''),lastActive:Date.now()};pendingBegin=true;}
  return Object.freeze({
   restore(){const saved=read();current=null;pendingBegin=false;expired=false;returned=false;returnPending=false;if(!saved)return 'missing';
    if(!remaining(saved)){expired=true;save({expired:true});return 'expired';}current=saved;return 'ready';},
   begin,
   // Only the verified fresh-login conflict may request rotation. Recheck the
   // restored marker and original deadline before creating a different key.
   rotate(expectedKey){const saved=read();if(pendingBegin||current?.key!==expectedKey||saved?.key!==expectedKey||!remaining(saved)||!active())return false;begin();if(watching)arm();return true;},
   payload(operation='check'){return active()?{key:current.key,operation:pendingBegin?'begin':operation}:null;},
   acknowledge(operation){if(operation==='begin'&&pendingBegin&&active()){pendingBegin=false;save(current);if(watching)arm();}},
   watch,stop,expire,remainingMs:()=>remaining(),
  });
 }
 host.PortalBrowserIdle=Object.freeze({create});
})(window);
