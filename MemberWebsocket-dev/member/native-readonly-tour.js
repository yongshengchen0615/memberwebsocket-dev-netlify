(() => {
  'use strict';
  let current = null;
  // This read-only module is an incremental native journey, not the complete
  // member tutorial. Sensitive member operations require their own actual-flow
  // simulation before this is wired into a release's member page.
  function open(trigger, scopeValid) {
    if(current)return true;
    if(typeof scopeValid!=='function'||!scopeValid())return false;
    const get=id=>document.getElementById(id);
    const view=get('memberView'),hint=get('memberTourDialog'),next=get('memberTourNext'),back=get('memberTourBack'),skip=get('memberTourSkip'),dismiss=get('memberTourDismiss');
    if(![view,hint,next,back,skip,dismiss].every(Boolean)||view.classList.contains('hidden')||!hint.classList.contains('hidden'))return false;
    const definitions=[
      ['#memberPass','會員卡','查看原本的會員名稱、狀態及階級。'],
      ['#membershipProgress','升等進度','查看實際累積時間和下一階級門檻。'],
      ['.profile-details','個人資料','先了解原本資料顯示位置，不修改真資料。'],
      ['[data-member-monthly-tier-widget] > summary','本月階級優惠','請自行展開原本的優惠說明。',true],
      ['#memberReceivedBookingHistory > summary','過往受預約紀錄','請自行展開原本的紀錄，可查看日期和狀態。',true],
    ];
    const visible=el=>el?.isConnected&&!el.closest('.hidden,[hidden],[aria-hidden="true"],[data-member-allowed="false"]')&&getComputedStyle(el).display!=='none'&&getComputedStyle(el).visibility!=='hidden';
    const steps=definitions.map(([selector,title,description,interactive])=>({target:view.querySelector(selector),title,description,interactive})).filter(step=>visible(step.target));
    if(!steps.length)return false;
    const originalParent=hint.parentNode,originalNext=hint.nextSibling;
    const disclosures=new Map(steps.filter(s=>s.interactive).map(s=>[s.target.parentElement,s.target.parentElement.open]));
    let originalTier=view.querySelector('[data-member-monthly-tier-tabs] button[aria-pressed="true"]')?.dataset.tierKey;
    const session={position:0,steps,cleanup:[]};current=session;
    const valid=()=>current===session&&scopeValid()&&visible(view)&&!document.body.hasAttribute('data-member-idle-locked');
    const listen=(element,type,fn,options)=>{element.addEventListener(type,fn,options);session.cleanup.push(()=>element.removeEventListener(type,fn,options));};
    const stop=restore=>{
      if(current!==session)return;
      current=null;session.cleanup.forEach(fn=>fn());
      if(hint.parentNode!==originalParent)originalParent.insertBefore(hint,originalNext?.parentNode===originalParent?originalNext:null);
      hint.classList.add('hidden');hint.classList.remove('member-native-inline');hint.setAttribute('role','dialog');hint.setAttribute('aria-modal','true');
      hint.style.removeProperty('--member-tour-progress');next.hidden=false;back.hidden=false;skip.hidden=false;
      if(restore&&scopeValid()&&visible(view)){
        if(originalTier){const original=[...view.querySelectorAll('[data-member-monthly-tier-tabs] button')].find(b=>b.dataset.tierKey===originalTier);if(original?.getAttribute('aria-pressed')!=='true')original?.click();}
        for(const [details,wasOpen] of disclosures)if(details.isConnected)details.open=wasOpen;trigger?.focus({preventScroll:true});
      }
    };
    const render=()=>{
      if(!valid()){stop(false);return;}
      const step=steps[session.position];
      if(!step){ // This slice cannot claim full member tutorial completion.
        get('memberTourTitle').textContent='原會員卡查閱步驟已練習';get('memberTourDescription').textContent='沒有變更會員資料。其他會員操作尚待接續練習。';next.hidden=true;back.hidden=false;return;
      }
      if(!visible(step.target)){stop(true);return;}
      const anchor=step.interactive?step.target.parentElement:step.target;
      anchor.before(hint);hint.classList.add('member-native-inline');hint.classList.remove('hidden');
      get('memberTourTitle').textContent=step.title;get('memberTourDescription').textContent='教學模式・'+step.description;
      get('memberTourProgress').textContent='使用教學 '+(session.position+1)+' / '+steps.length;
      next.hidden=Boolean(step.interactive);next.textContent='下一步';back.hidden=false;back.disabled=session.position===0;
      hint.style.setProperty('--member-tour-progress',Math.round((session.position+1)/steps.length*100)+'%');
    };
    const advance=()=>{session.position++;render();};
    const block=e=>{if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();};
    const guard=e=>{
      if(!valid()){block(e);stop(false);return;}
      const target=e.target instanceof Element?e.target:null;if(!target||e.type==='submit'||e.type==='auxclick'||e.type==='drop'){block(e);return;}
      if(hint.contains(target))return;
      const step=steps[session.position];
      if(step?.interactive&&step.target.contains(target))return;
      // Tier tabs remain the native, read-only display controls after expanding.
      if(target.closest('[data-member-monthly-tier-tabs] button')&&disclosures.has(target.closest('details'))&&target.closest('details').open){
        if(!originalTier)originalTier=view.querySelector('[data-member-monthly-tier-tabs] button[aria-pressed="true"]')?.dataset.tierKey;
        return;
      }
      block(e);
    };
    for(const type of ['click','submit','auxclick','drop'])listen(window,type,guard,true);
    listen(next,'click',()=>{if(!steps[session.position]?.interactive)advance();});
    listen(back,'click',()=>{if(session.position>0){session.position--;render();}});
    listen(dismiss,'click',()=>stop(true));listen(skip,'click',()=>stop(true));
    listen(window,'keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();stop(true);}},true);
    for(const [details] of disclosures)listen(details,'toggle',()=>{const step=steps[session.position];if(valid()&&step?.interactive&&step.target.parentElement===details&&details.open)advance();});
    for(const event of ['member:access-ended','business:features-changed','pagehide'])listen(window,event,()=>stop(false));
    listen(window,'member-profile-ready',()=>{if(!valid())stop(false);});
    const observer=new MutationObserver(()=>{if(!valid())stop(false);});observer.observe(view,{attributes:true,subtree:true,attributeFilter:['class','hidden','data-member-allowed']});session.cleanup.push(()=>observer.disconnect());
    hint.setAttribute('role','region');hint.removeAttribute('aria-modal');skip.hidden=true;
    render();return true;
  }
  window.MemberNativeReadOnlyTour=Object.freeze({open});
})();
