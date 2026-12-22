(() => {
  'use strict';

  // This is only same-tab navigation state, never an authorization decision.
  // The caller's configured API must reverify the temporary scope for every
  // native request. The original platform LINE token stays in the root page.
  const introKey = 'platform-native-workbench-handoff-v1';
  const sessionKey = 'platform-native-workbench-session-v1';
  const marker = 'platformWorkbench';
  const tokenPattern = /^[a-f0-9]{64}$/;
  const businessPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  const paths = {admin:'/admin/',frontdesk:'/admin/frontdesk-settings/'};
  const valid = (business,surface) => typeof business==='string' && business.length>=3 && business.length<=40 &&
    businessPattern.test(business) && Object.hasOwn(paths,surface);
  const activeUntil = value => Number.isFinite(Date.parse(value||'')) && Date.parse(value)>Date.now();
  const mismatch = () => Object.assign(new Error('工作台登入已失效，請從總管理端重新開啟。'),{code:'WORKBENCH_SESSION_INVALID'});
  function read(key) {
    try { return JSON.parse(window.sessionStorage.getItem(key)||'null'); } catch { return null; }
  }
  function discard() {
    try { window.sessionStorage.removeItem(introKey); window.sessionStorage.removeItem(sessionKey); } catch {}
  }
  function selected(absoluteUrl = location.href) {
    const url=new URL(absoluteUrl,location.origin);
    if(url.origin!==location.origin||url.searchParams.get(marker)!=='1') return null;
    const surface=Object.keys(paths).find(key=>paths[key]===url.pathname);
    const business=url.searchParams.get('business');
    if(!valid(business,surface))return null;
    const preparation=url.searchParams.get('prepareTechnicians')==='1';
    const featurePreparation=url.searchParams.get('prepareFeatures')==='1';
    if((preparation&&featurePreparation)||((preparation||featurePreparation)&&surface!=='admin'))return null;
    return {business,surface,...(preparation?{prepareTechnicians:true}:{}),...(featurePreparation?{prepareFeatures:true}:{})};
  }
  async function prepare({business,surface,request,prepareTechnicians=false,prepareFeatures=false}) {
    if(!valid(business,surface)||typeof request!=='function'||(prepareTechnicians&&prepareFeatures)||((prepareTechnicians||prepareFeatures)&&surface!=='admin'))throw mismatch();
    const opened=await request('platform.root.merchant-workbench.open',{business,surface});
    if(opened?.business!==business||opened.surface!==surface||!tokenPattern.test(opened.handoff||'')||
       !activeUntil(opened.expiresAt))throw mismatch();
    discard();
    // Persist only this one-use capability. A failed storage write ends
    // navigation rather than falling through to a merchant sign-in.
    window.sessionStorage.setItem(introKey,JSON.stringify({business,surface,handoff:opened.handoff,expiresAt:opened.expiresAt,...(prepareTechnicians?{prepareTechnicians:true}:{}),...(prepareFeatures?{prepareFeatures:true}:{})}));
    return paths[surface]+'?'+new URLSearchParams({business,[marker]:'1',...(prepareTechnicians?{prepareTechnicians:'1',feature:'technician'}:{}),...(prepareFeatures?{prepareFeatures:'1'}:{})});
  }
  async function enter(exchange,{url=location.href}={}) {
    const target=selected(url);
    if(!target)return null;
    const matches=value=>value?.business===target.business&&value.surface===target.surface;
    const matchesView=value=>matches(value)&&Boolean(value.prepareTechnicians)===Boolean(target.prepareTechnicians)
      &&Boolean(value.prepareFeatures)===Boolean(target.prepareFeatures);
    const intro=read(introKey);
    if(intro){
      window.sessionStorage.removeItem(introKey);
      if(!matchesView(intro)||!tokenPattern.test(intro.handoff||'')||!activeUntil(intro.expiresAt)||typeof exchange!=='function'){
        discard();throw mismatch();
      }
      const status=await exchange('platform.root.merchant-workbench.exchange',{business:target.business,surface:target.surface,handoff:intro.handoff});
      if(!matches(status)||!tokenPattern.test(status.session||'')||!activeUntil(status.sessionExpiresAt)){
        discard();throw mismatch();
      }
      const session={...target,session:status.session,sessionExpiresAt:status.sessionExpiresAt};
      window.sessionStorage.setItem(sessionKey,JSON.stringify(session));
      return session;
    }
    const stored=read(sessionKey);
    if(!matchesView(stored)||!tokenPattern.test(stored.session||'')||!activeUntil(stored.sessionExpiresAt)){
      discard();throw mismatch();
    }
    return {...target,session:stored.session,sessionExpiresAt:stored.sessionExpiresAt};
  }
  function entry(business,surface,{prepareTechnicians=false,prepareFeatures=false}={}) {
    if(!valid(business,surface)||(prepareTechnicians&&prepareFeatures)||((prepareTechnicians||prepareFeatures)&&surface!=='admin'))throw mismatch();
    // A new tab or another workbench surface must get its own verified
    // platform handoff before entering; a URL never carries a capability.
    return '/platform/?'+new URLSearchParams({openWorkbench:surface,merchant:business,...(prepareTechnicians?{prepareTechnicians:'1'}:{}),...(prepareFeatures?{prepareFeatures:'1'}:{})});
  }
  window.NativeMerchantWorkbench=Object.freeze({selected,prepare,enter,discard,entry});
})();
