const test=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs'),root=path.resolve(__dirname,'../..');
const owner='U'+'2'.repeat(32),features={membership:true,points:false,events:false,calendar:false,booking:true,integrations:false,testing:false,usage:false};
const until=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,15));}assert.ok(check(),'UI did not reach expected state');};
const fill=(w,form,name,value)=>{const actual=['adminChannelId','adminLiffId'].includes(name)?w.document.querySelector('#businessLineSharedForm'):form;const input=actual?.elements.namedItem(name);assert.ok(input,name+' should be present in its correct form');input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));};
async function setup(){
 const h=await fixture(),tenant=await h.approve(owner,'simple-line',features),calls=[];
 const dom=new JSDOM('<section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{url:'https://allowed.test/admin/?business='+tenant.slug,runScripts:'outside-only'}),w=dom.window;
 w.AbortSignal=AbortSignal;w.MemberAdminSession={get:()=>({idToken:'manager',config:{business:tenant.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'}})};
 w.fetch=(url,options)=>{calls.push(JSON.parse(options.body));return h.handler(new Request(url,{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));};
 w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));await w.BusinessLineSettings.apply({features});
 return{h,tenant,w,d:w.document,calls,close:async()=>{w.close();await h.db.close();}};
}

test('simple entry saves exact LIFF URL using real handler/SQL without separately entering Login Channel or Messaging credentials',async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership');
  assert.equal(form.closest('section').querySelector('.business-client-line-link'),null,'unsaved LINE entry must not render a link');
  fill(t.w,form,'adminLiffId','2010791619-admin');fill(t.w,form,'memberLiffId','https://liff.line.me/2010787602-member');
  assert.equal(form.checkValidity(),true,'LIFF input derives matching Login IDs; Messaging is optional');
  form.dispatchEvent(new t.w.Event('submit',{cancelable:true}));await until(()=>t.d.querySelector('[data-business-line-feature=membership] > [role=status]').textContent.includes('已儲存'));
  const save=t.calls.find(c=>c.action==='platform.line.save');assert.equal(save.feature,'membership');assert.equal(save.line.memberLiffId,'2010787602-member');assert.equal(save.line.memberChannelId,'2010787602');assert.equal(save.line.adminChannelId,'2010791619');assert.deepEqual(save.credentials,{channelAccessToken:'',channelSecret:''});
  const entry=await t.h.call({action:'platform.business.public',business:t.tenant.slug,feature:'membership'});assert.equal(entry.status,200);assert.equal(entry.body.data.line.memberLiffId,'2010787602-member');
  const shared=t.d.querySelector('#businessLineSharedForm');assert.ok(shared);
  assert.equal(shared.parentElement.hidden,false,'shared identity must stay visible after save');
  assert.equal(shared.elements.adminLiffId.value,'2010791619-admin');
  assert.equal(shared.elements.adminChannelId.value,'2010791619');
  assert.equal(shared.elements.adminLiffId.readOnly,false);
  assert.equal((await t.h.db.query('select count(*)::int n from platform_private.module_secrets')).rows[0].n,0);
  assert.equal(t.d.querySelector('[data-feature-client=membership]').search,'?business=simple-line');
  const links=t.d.querySelector('[data-business-line-feature=membership] .business-client-links');
  const actions=links.querySelector('.business-client-actions');
  assert.ok(actions,'client and saved LINE entry controls must share one action row');
  assert.equal(actions.getAttribute('role'),'group');
  assert.deepEqual([...actions.children].map(el=>el.textContent),[
    '開啟會員卡用戶端','複製用戶端連結','開啟已儲存的 LINE 入口'
  ]);
  assert.equal(links.querySelector(':scope > p').textContent,'LIFF Endpoint URL（含商家代碼）','endpoint description stays below action row');
  const lineButton=actions.querySelector('.business-client-line-link');
  assert.ok(lineButton.classList.contains('button'),'saved LINE entry must use button styling');
  assert.equal(lineButton.href,'https://liff.line.me/2010787602-member/?business='+t.tenant.slug);
  assert.equal(lineButton.target,'_blank');
  assert.equal(lineButton.rel,'noopener noreferrer');
  assert.equal(actions.querySelector('[data-feature-client=membership]').href,'https://allowed.test/member/?business=simple-line');
  assert.equal(actions.querySelector('button[type=button]').textContent,'複製用戶端連結');
 }finally{await t.close();}
});

test('misleading LIFF URLs and mismatched visible Login Channel cannot be saved; invalid input receives focus',async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership');fill(t.w,form,'adminLiffId','2010791619-admin');
  for(const value of ['https://liff.line.me.evil.test/2010787602-member','https://liff.line.me/path/../2010787602-member','https://liff.line.me/2010787602-member?','https://liff.line.me/2010787602-member#','https://liff.line.me/2010787602-member?x=1','https://liff.line.me/2010787602-member#x','http://liff.line.me/2010787602-member']){
   fill(t.w,form,'memberLiffId',value);assert.equal(form.checkValidity(),false);form.dispatchEvent(new t.w.Event('submit',{cancelable:true}));
  }
  fill(t.w,form,'memberLiffId','2010787602-member');fill(t.w,form,'memberChannelId','2099999999');
  assert.equal(form.elements.memberChannelId.closest('details'),null,'Login Channel is visible without expanding details');
  form.querySelector('button[type=submit]').click();assert.equal(t.d.activeElement,form.elements.memberChannelId);assert.equal(t.calls.filter(c=>c.action==='platform.line.save').length,0);
 }finally{await t.close();}
});

test('native Save focuses the always-visible invalid Login Channel without sending a request',async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership');fill(t.w,form,'adminLiffId','2010791619-admin');fill(t.w,form,'memberLiffId','2010787602-member');fill(t.w,form,'memberChannelId','2099999999');
  assert.equal(form.elements.memberChannelId.closest('details'),null);
  form.querySelector('button[type=submit]').click();assert.equal(t.d.activeElement,form.elements.memberChannelId);assert.equal(t.calls.some(c=>c.action==='platform.line.save'),false);
 }finally{await t.close();}
});

test('reload discards a mismatch and restores a valid saved pair that can be saved with the actual button',async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership'),section=form.closest('section');fill(t.w,form,'adminLiffId','2010791619-admin');fill(t.w,form,'memberLiffId','2010787602-member');
  form.querySelector('button[type=submit]').click();await until(()=>t.calls.filter(c=>c.action==='platform.line.save').length===1 && section.querySelector(':scope > [role=status]').textContent.includes('已儲存'));
  fill(t.w,form,'memberChannelId','2099999999');assert.equal(form.elements.memberChannelId.validity.customError,true);
  [...section.querySelectorAll('button')].find(b=>b.textContent==='載入最新 LINE 設定').click();await until(()=>form.elements.memberChannelId.value==='2010787602');
  assert.equal(form.elements.memberChannelId.validity.customError,false);assert.equal(form.checkValidity(),true);
  form.querySelector('button[type=submit]').click();await until(()=>t.calls.filter(c=>c.action==='platform.line.save').length===2 && section.querySelector(':scope > [role=status]').textContent.includes('已儲存'));
 }finally{await t.close();}
});

for(const operation of ['reload','notification-test'])test('retained business transport clears secret drafts and controls on revoked access during '+operation,async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership'),notify=t.d.querySelector(operation==='notification-test'?'#notification-booking-member':'#notification-booking-admin'),secret=notify.elements.channelAccessToken;fill(t.w,notify,'channelAccessToken','synthetic-unsaved-secret-token');
  await t.h.db.query("update platform_private.admin_qualifications set status='suspended' where applicant_line_user_id=$1",[owner]);
  if(operation==='reload')[...form.closest('section').querySelectorAll('button')].find(b=>b.textContent==='載入最新 LINE 設定').click();
  else [...t.d.querySelectorAll('#notification-booking-admin button')].find(b=>b.textContent==='傳送測試給我').click();
  await until(()=>t.d.querySelectorAll('[data-business-line-feature] form').length===0);
  assert.equal(t.d.querySelectorAll('[data-business-line-feature] form').length,0);assert.equal(secret.value,'');assert.ok(t.d.querySelector('[role=alert]'));
 }finally{await t.close();}
});

test('an authoritative suspended bootstrap clears the retained renderer instead of leaving editable drafts',async()=>{
 const t=await setup();try{
  const form=t.d.querySelector('#businessLine-membership'),notify=t.d.querySelector('#notification-booking-admin'),secret=notify.elements.channelAccessToken;fill(t.w,notify,'channelAccessToken','synthetic-unsaved-secret-token');
  const bootstrap=(await t.h.call({action:'platform.application.bootstrap',business:t.tenant.slug},'manager')).body.data;
  t.w.fetch=async()=>Response.json({ok:true,data:{...bootstrap,tenant:{...bootstrap.tenant,status:'suspended'}}});
  [...form.closest('section').querySelectorAll('button')].find(b=>b.textContent==='載入最新 LINE 設定').click();
  await until(()=>t.d.querySelectorAll('[data-business-line-feature] form').length===0);assert.equal(t.d.querySelectorAll('[data-business-line-feature] form').length,0);assert.equal(secret.value,'');
 }finally{await t.close();}
});

test('scoped adapter clears all secret drafts/pending state and rejects late responses after mounting another merchant',async()=>{
 const dom=new JSDOM('<main id="mount"><nav data-line-feature-nav></nav><div data-line-feature-content></div></main>',{url:'https://allowed.test/admin/workspace.html?business=a-shop',runScripts:'outside-only'}),w=dom.window;
 try{
  w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));
  assert.equal(typeof w.BusinessLineSettings.mount,'function','the real merchant shell can provide an authenticated scoped adapter');
  const tenant=slug=>({id:slug,slug,version:1,status:'active',features:{booking:true},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin'},moduleLine:{}});
  let release;const delayed=new Promise(resolve=>release=resolve),mount=w.document.querySelector('#mount');
  w.BusinessLineSettings.mount({root:mount,data:{tenant:tenant('a-shop')},request:async()=>delayed});
  const old=mount.querySelector('form'),secret=mount.querySelector('#merchant-notification-booking-member').elements.channelAccessToken;fill(w,secret.form,'channelAccessToken','synthetic-unsaved-secret-token');
  const route=mount.querySelector('#merchant-notification-booking-admin');assert.ok(route);fill(w,route,'channelAccessToken','unsaved-private-token');
  const reloadButton=[...mount.querySelectorAll('button')].find(b=>b.textContent==='載入最新 LINE 設定');assert.ok(reloadButton,'authorized merchant reload remains available');reloadButton.click();
  w.BusinessLineSettings.clear();assert.equal(secret.value,'');assert.equal(route.elements.channelAccessToken.value,'');
  w.BusinessLineSettings.mount({root:mount,data:{tenant:tenant('b-shop')},request:async()=>({})});
  release({tenant:tenant('a-shop'),application:{status:'approved'}});
  await new Promise(r=>setImmediate(r));assert.equal(mount.textContent.includes('a-shop.example.test'),false);assert.equal(mount.querySelector('[data-line-webhook]'),null,'retired diagnostic controls must not reappear after switching merchants');assert.equal(mount.querySelector('[data-feature-client]').search,'?business=b-shop');assert.equal(mount.querySelector('#merchant-businessLine-booking button[type=submit]').disabled,false,'feature form remains interactive after switching merchants');
 }finally{w.close();}
});

test('saving another feature preserves the draft LIFF and its automatically derived Login Channel together',async()=>{
 const t=await setup();try{
  const member=t.d.querySelector('#businessLine-membership'),booking=t.d.querySelector('#businessLine-booking');
  fill(t.w,member,'adminLiffId','2010791619-admin');fill(t.w,member,'memberLiffId','2010787602-member');
  fill(t.w,booking,'bookingLiffId','2099999999-booking');
  member.dispatchEvent(new t.w.Event('submit',{cancelable:true}));await until(()=>t.d.querySelector('[data-business-line-feature=membership] > [role=status]').textContent.includes('已儲存'));
  assert.equal(booking.elements.bookingLiffId.value,'2099999999-booking');assert.equal(booking.elements.memberChannelId.value,'2099999999');
  assert.equal(booking.checkValidity(),true);booking.dispatchEvent(new t.w.Event('submit',{cancelable:true}));await until(()=>t.d.querySelector('[data-business-line-feature=booking] > [role=status]').textContent.includes('已儲存'));
  const saved=(await t.h.db.query('select module_line from platform_private.tenants')).rows[0].module_line;
  assert.equal(saved.membership.line.memberChannelId,'2010787602');assert.equal(saved.booking.line.memberChannelId,'2099999999');
 }finally{await t.close();}
});

test('AC-309: notification purpose directly accepts official account info without channel dropdown',async()=>{
  const t=await setup();try{
    const form=t.d.querySelector('#notification-booking-admin');
    assert.ok(form,'booking administrator notification purpose exists');
    assert.equal(form.querySelector('select'),null,'remove old notification channel selector');
    assert.equal(form.elements.notificationDisabled.checked,false);
    assert.equal(form.elements.messagingChannelId.required,true);
    assert.equal(form.elements.channelAccessToken.required,true);
    assert.equal(form.elements.channelAccessToken.value,'','never prefill private credentials');
    assert.equal(form.querySelector('button[type=submit]'),null,'admin notice has no separate save');
    const shared=t.d.querySelector('#businessLineSharedForm');
    t.w.confirm=()=>true;
    fill(t.w,shared,'adminLiffId','2010791619-admin');
    fill(t.w,form,'messagingChannelId','2010123456');
    fill(t.w,form,'channelAccessToken','synthetic-token-abcdefghijklmnop');
    shared.dispatchEvent(new t.w.Event('submit',{cancelable:true}));
    await until(()=>t.calls.some(c=>c.action==='platform.shared-login-notification.save'));
    const payload=t.calls.find(c=>c.action==='platform.shared-login-notification.save');
    assert.equal(payload.line.adminChannelId,'2010791619');
    assert.equal(payload.line.adminLiffId,'2010791619-admin');
    assert.equal(payload.notification.mode,'custom');
    assert.equal(payload.notification.messagingChannelId,'2010123456');
    assert.equal(payload.notification.channelAccessToken,'synthetic-token-abcdefghijklmnop');
    await until(()=>shared.textContent.includes('伺服器核對'));
    const readback=(await t.h.call({action:'platform.application.bootstrap',business:t.tenant.slug},'manager')).body.data.tenant;
    assert.equal(readback.line.adminLiffId,'2010791619-admin');
    assert.equal(readback.moduleLine.booking.notifications.admin.channelId,'2010123456');
  }finally{await t.close();}
});
