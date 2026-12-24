const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
test('AC-RISK-UX-004: failed release preserves reason and retries; reasonless revoke stays guarded while pending',async()=>{
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window;w.confirm=()=>true;
 try{
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/booking-risk.js'),'utf8'));
  let rejectRequest;const calls=[],data={policy:{enabled:false,version:1},events:[{booking_id:'synthetic-id',booking_updated_at:'2026-01-01T00:00:00Z',member_code:'SYNTHETIC',occurred_at:'2026-01-01T00:00:00Z'}],restrictions:[{id:'synthetic-restriction',starts_at:'2026-01-01T00:00:00Z',ends_at:'2099-01-01T00:00:00Z'}]};
  w.BookingRiskSettings.mount(w.document.querySelector('main'),{data,request:(action,body)=>{calls.push({action,body});return new Promise((_resolve,reject)=>{rejectRequest=reject;});}});
  const reason=[...w.document.querySelectorAll('label')].find(label=>label.textContent.includes('人工解除限制原因')).querySelector('input');reason.value='核對後人工解除';
  const revoke=[...w.document.querySelectorAll('button')].find(b=>b.textContent==='撤銷誤判'),release=[...w.document.querySelectorAll('button')].find(b=>b.textContent==='人工解除');
  release.click();assert.equal(revoke.disabled,true,'other actions must lock during request');revoke.click();assert.equal(calls.length,1);
  assert.equal(calls[0].action,'release');assert.equal(calls[0].body.restrictionId,'synthetic-restriction');
  rejectRequest(Error('暫時失敗'));await new Promise(r=>setImmediate(r));
  assert.equal(release.disabled,false,'failed release must become retryable');assert.equal(reason.value,'核對後人工解除');assert.match(w.document.querySelector('[role=status]').textContent,/暫時失敗/);
  release.click();assert.equal(calls.length,2);assert.equal(calls[1].body.reason,calls[0].body.reason);
  rejectRequest(Error('第二次失敗'));await new Promise(r=>setImmediate(r));
  reason.value='';revoke.click();assert.equal(calls.length,3);assert.equal(release.disabled,true);
  assert.equal(calls[2].action,'revoke');assert.equal(Object.hasOwn(calls[2].body,'reason'),false);assert.equal(calls[2].body.expectedUpdatedAt,'2026-01-01T00:00:00Z');
  rejectRequest(Error('撤銷失敗'));await new Promise(r=>setImmediate(r));
  assert.equal(revoke.disabled,false);assert.match(w.document.querySelector('[role=status]').textContent,/撤銷失敗/);
  revoke.click();assert.equal(calls.length,4);assert.equal(calls[3].body.expectedUpdatedAt,calls[2].body.expectedUpdatedAt);assert.equal(Object.hasOwn(calls[3].body,'reason'),false);
  rejectRequest(Error('撤銷重試失敗'));await new Promise(r=>setImmediate(r));
 }finally{w.close();}
});
test('AC-173 UI: blank policy remains off; enabling requires chosen values, release alone requires a reason',async()=>{
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window;w.confirm=()=>true;
 try{
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/booking-risk.js'),'utf8'));
  const calls=[],data={policy:{enabled:false,appeal_enabled:true,version:1},events:[{booking_id:'synthetic-id',booking_updated_at:'2026-01-01T00:00:00Z',member_code:'SYNTHETIC',occurred_at:'2026-01-01T00:00:00Z'}],restrictions:[{id:'synthetic-restriction',starts_at:'2026-01-01T00:00:00Z',ends_at:'2099-01-01T00:00:00Z'}]};
  w.BookingRiskSettings.mount(w.document.querySelector('main'),{data,request:async(action,body)=>{calls.push({action,body});return data;}});
  assert.equal(w.document.querySelector('[name=enabled]').checked,false);
  assert.equal(w.document.querySelector('[name=threshold_count]').value,'');
  w.document.querySelector('[name=enabled]').checked=true;
  w.document.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));assert.equal(calls.length,0);
  assert.ok(w.document.querySelector('[role=status]').textContent.includes('完整設定'));
  assert.equal(w.document.querySelector('[name=contact_text]'),null);
 assert.doesNotMatch(w.document.querySelector('main').textContent,/客服聯絡方式/);
 const values={threshold_count:'3',lookback_days:'90',duration_count:'2',duration_unit:'weeks',grace_minutes:'15'};
  for(const [key,value]of Object.entries(values))w.document.querySelector(`[name=${key}]`).value=value;
  w.document.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setImmediate(r));
  assert.equal(calls[0].action,'save');assert.equal(calls[0].body.policy.duration_unit,'weeks');assert.equal(calls[0].body.policy.enabled,true);assert.equal(Object.hasOwn(calls[0].body.policy,'contact_text'),false);
  [...w.document.querySelectorAll('button')].find(b=>b.textContent==='人工解除').click();assert.equal(calls.length,1);
  assert.ok(w.document.querySelector('[role=status]').textContent.includes('原因'));
  [...w.document.querySelectorAll('button')].find(b=>b.textContent==='撤銷誤判').click();await new Promise(r=>setImmediate(r));
  assert.equal(calls.length,2);assert.equal(calls[1].action,'revoke');assert.equal(calls[1].body.bookingId,'synthetic-id');
  assert.equal(Object.hasOwn(calls[1].body,'reason'),false);assert.equal(calls[1].body.expectedUpdatedAt,'2026-01-01T00:00:00Z');
 }finally{w.close();}
});
test('AC-173 member UI: exact expiry, permitted existing edits, retired contact text and configured policy and retired appeal controls',async()=>{
 const dom=new JSDOM('<div id="bookingNotice"></div><p id="afterNotice"></p><form id="bookingForm"></form>',{runScripts:'outside-only'}),w=dom.window;
 try{
  const source=fs.readFileSync(path.resolve(__dirname,'../../booking/app.js'),'utf8');
  const from=source.indexOf('  function bookingRestricted() {');
  const to=source.indexOf('  function renderMemberProfile(',from);
  assert.ok(from >= 0 && to > from,'Find the complete restriction UI without assuming the profile renderer signature');
  const chunk=source.slice(from,to);
  const now=Date.parse('2026-10-21T00:00:00Z');const calls=[];
  w.BookingSystem={request:async(config,client,idToken,action,body)=>{calls.push({config,client,idToken,action,body});return{restricted:true,expiresAt:'2026-10-22T00:00:00Z',appealEnabled:true,appealSubmitted:true};}};
  w.eval(`const state={config:{business:'synthetic'},idToken:'verified-fixture',editing:null,data:{bookingRestriction:{restricted:true,expiresAt:'2026-10-22T00:00:00Z',appealEnabled:true,contactText:'<img src=x onerror=alert(1)>電話客服'}}};const els={bookingForm:document.getElementById('bookingForm')};function currentServerTimeMs(){return ${now};}${chunk};window.riskState=state;window.riskRestricted=bookingRestricted;window.riskRender=renderBookingRestriction;`);
  assert.equal(w.riskRestricted(),true);w.riskRender();assert.match(w.document.getElementById('bookingRestrictionNotice').textContent,/爽約次數已達限制/);assert.equal(w.document.querySelectorAll('img').length,0);assert.doesNotMatch(w.document.getElementById('bookingRestrictionNotice').textContent,/電話客服/);
  w.riskState.data.bookingRestriction.policy={enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15};w.riskRender();
  assert.match(w.document.getElementById('bookingNoShowPolicy').textContent,/90 天內.*3 次.*2 週/);
  assert.equal(w.document.getElementById('bookingNotice').nextElementSibling.id,'bookingNoShowPolicy');
  assert.match(w.document.getElementById('bookingNoShowPolicy').textContent,/預約寬限時間：15 分鐘。/);
  assert.doesNotMatch(w.document.getElementById('bookingNoShowPolicy').textContent,/可能被店家記為爽約/);
  w.riskState.data.bookingRestriction.policy.graceMinutes=5;w.riskRender();
  assert.match(w.document.getElementById('bookingNoShowPolicy').textContent,/預約寬限時間：5 分鐘。/);
  assert.doesNotMatch(w.document.getElementById('bookingNoShowPolicy').textContent,/15 分鐘|可能被店家記為爽約/);
  assert.equal(w.document.querySelectorAll('#bookingRestrictionNotice button,#bookingRestrictionNotice textarea').length,0);
  assert.equal(calls.length,0);assert.doesNotMatch(w.document.getElementById('bookingRestrictionNotice').textContent,/申覆/);
  w.riskState.editing={bookingId:'existing'};assert.equal(w.riskRestricted(),false);
  w.riskState.editing=null;w.riskState.data.bookingRestriction.expiresAt=new Date(now).toISOString();assert.equal(w.riskRestricted(),false);w.riskRender();assert.equal(w.document.getElementById('bookingRestrictionNotice'),null);
  assert.ok(w.document.getElementById('bookingNoShowPolicy'),'unrestricted members see the policy too');
  w.riskState.data.bookingRestriction.policy.enabled=false;w.riskRender();assert.equal(w.document.getElementById('bookingNoShowPolicy'),null);
  w.riskState.data.bookingRestriction.expiresAt='2026-10-22T00:00:00Z';w.riskRender();assert.ok(w.document.getElementById('bookingRestrictionNotice'),'existing restriction survives disabled policy');
 }finally{w.close();}
});

test('member cancellation cut-off: configured grace includes the exact boundary, disabled policy keeps the original rule',()=>{
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window;
 try{
  const source=fs.readFileSync(path.resolve(__dirname,'../../booking/app.js'),'utf8');
  const start=source.indexOf('  function canCancel(booking)'),end=source.indexOf('  function updateEditingLabel()',start);
  assert.ok(start>=0&&end>start);
  w.eval(`const state={data:{bookingRestriction:{policy:{enabled:true,graceMinutes:15}}}};function currentServerTimeMs(){return window.clock;} ${source.slice(start,end)};window.canCancel=canCancel;window.policy=state.data.bookingRestriction.policy;`);
  const startAt='2026-12-23T09:00:00+08:00',b={startAt,status:'confirmed'};
  w.clock=Date.parse(startAt)+15*60000;assert.equal(w.canCancel(b),true,'09:15 exactly');
  w.clock++;assert.equal(w.canCancel(b),false,'strictly after grace');
  w.policy.graceMinutes=0;w.clock=Date.parse(startAt);assert.equal(w.canCancel(b),true);
  w.clock++;assert.equal(w.canCancel(b),false);
  w.policy.enabled=false;w.clock=Date.parse(startAt);assert.equal(w.canCancel(b),false);
  w.clock--;assert.equal(w.canCancel(b),true);
  assert.equal(w.canCancel({...b,status:'no_show'}),false);
  assert.equal(w.canCancel({...b,cancellationRequestedAt:'now'}),false);
  w.policy.enabled=true;w.policy.graceMinutes=null;assert.equal(w.canCancel(b),false,'invalid enabled configuration cannot silently open cancellation');
 }finally{w.close();}
});
