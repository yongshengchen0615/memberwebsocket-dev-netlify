'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
const {loadCatalogue,database}=require(path.join(root,'tests/helpers/monthly-catalogue.cjs'));
const source=fs.readFileSync(path.join(root,'member/monthly-tier-benefits.js'),'utf8');
const tierRows=[
 {tier_key:'general',tier_label:'銅級會員',required_service_minutes:0},
 {tier_key:'silver',tier_label:'銀級會員',required_service_minutes:600},
 {tier_key:'gold',tier_label:'金級會員',required_service_minutes:1800},
 {tier_key:'platinum',tier_label:'白金會員',required_service_minutes:3600}
];
const own=(extra={})=>({lineUserId:'synthetic-member-a',status:'active',tierKey:'general',tier:'銅級會員',profileComplete:true,membershipRequired:false,
 tierProgress:{serviceMinutesTotal:480,currentRequiredServiceMinutes:0,nextTierKey:'silver',nextTierLabel:'銀級會員',nextRequiredServiceMinutes:600,remainingServiceMinutes:120,isHighestTier:false},...extra});
const tiers=tierRows.map(r=>({key:r.tier_key,label:r.tier_label,requiredServiceMinutes:r.required_service_minutes,offers:[]}));
const allText=n=>n.textContent;

test('AC446-001: read-only actual catalogue exposes merchant thresholds without private totals or invented defaults',async()=>{
 const api=await loadCatalogue();
 const a=database({rows:{membership_tier_settings:tierRows},errorTable:'member_service_minute_totals'});
 const result=await api.monthlyTierBenefits(a,{id:'synthetic-a'});
 assert.deepEqual(Array.from(result.tiers,t=>t.requiredServiceMinutes),[0,600,1800,3600]);
 assert.deepEqual(a.calls.sort(),['calendar_items','event_tickets','membership_tier_settings']);
 const b=database({rows:{membership_tier_settings:[
  {tier_key:'gold',required_service_minutes:900},
  {tier_key:'general',required_service_minutes:null},
  {tier_key:'silver',required_service_minutes:-1},
  {tier_key:'platinum',required_service_minutes:1.25}
 ]}});
 assert.deepEqual(Array.from((await api.monthlyTierBenefits(b,{id:'synthetic-b'})).tiers,t=>t.requiredServiceMinutes),[null,null,900,null]);
});
function harness(data={month:'2026-11',tiers},Clock=Date){
 const nodes={},requests=[],listeners={};
 class Node {
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.textContent='';this.hidden=false;this.className='';this.classList={add:x=>this.className+=' '+x};}
  get textContent(){return this.text+this.children.map(allText).join('');}
  set textContent(value){this.text=String(value);this.children=[];}
  append(...xs){for(const x of xs){x.parentElement=this;this.children.push(x);}}
  replaceChildren(...xs){this.children=[];this.append(...xs);}
  setAttribute(k,v){this.attributes[k]=String(v);}
  removeAttribute(k){delete this.attributes[k];}
  querySelectorAll(q){const ownProgress=q==='[data-member-monthly-own-progress]';const match=n=>ownProgress?Object.hasOwn(n.dataset,'memberMonthlyOwnProgress'):q.startsWith('.')&&n.className.split(' ').includes(q.slice(1));const out=[];const walk=n=>{for(const child of n.children){if(match(child))out.push(child);walk(child);}};walk(this);return out;}
  querySelector(q){return this.querySelectorAll(q)[0]||null;}
 }
 const root=new Node('details');root.open=true;root.addEventListener=(name,fn)=>listeners[name]=fn;
 for(const [selector,tag]of Object.entries({'[data-member-monthly-tier-overview]':'div','[data-member-monthly-tier-tabs]':'div','[data-member-monthly-tier-status]':'p','[data-member-monthly-tier-month]':'span','[data-member-monthly-tier-teaser]':'small','[data-member-monthly-tier-reload]':'button'})){
  nodes[selector]=new Node(tag);root.append(nodes[selector]);
 }
 const badge=new Node('span'),label=new Node('span');label.className='member-monthly-heading-tier-name';badge.append(label);nodes['[data-member-monthly-current-tier]']=badge;root.append(badge);
 root.querySelector=selector=>nodes[selector]||Node.prototype.querySelector.call(root,selector);
 const window={BusinessContext:{slug:'shop-a'},MemberSystem:{request:(...args)=>{requests.push(args);return Promise.resolve(data);}},BookingSystem:{monthlyTierBenefits:(...args)=>{requests.push(args);return Promise.resolve(data);}}};
 window.addEventListener=(name,fn)=>listeners[name]=fn;
 window.dispatchEvent=event=>listeners[event.type]?.(event);
 vm.runInNewContext(source,{document:{createElement:tag=>new Node(tag),querySelectorAll:q=>q==='[data-member-monthly-tier-widget]'?[root]:[]},window,Date:Clock,Intl,Promise,JSON,Set,WeakMap,String,Number,Error,Object});
 const config={supabaseUrl:'https://fixture.supabase.co',business:'shop-a'};
 const bind=(profile,surface='member')=>window.MemberMonthlyTierBenefits.bind(root,config,'synthetic-token',profile,surface);
 const tabList=()=>nodes['[data-member-monthly-tier-tabs]'].children;
 const progress=()=>root.querySelectorAll('[data-member-monthly-own-progress]').filter(n=>!n.hidden).map(n=>n.textContent);
 const toggle=open=>{root.open=open;listeners.toggle();};
 return {root,nodes,window,bind,config,requests,tabList,progress,toggle,query:q=>root.querySelectorAll(q)};
}
test('AC446-002: each tier threshold and only own next difference are visible in exact hours and minutes; cache updates own progress without extra reads',async()=>{
 const h=harness();await h.bind(own());
 assert.deepEqual(h.query('.member-monthly-tab-threshold').map(n=>n.textContent),['門檻 0 分鐘','門檻 10 小時','門檻 30 小時','門檻 60 小時']);
 assert.deepEqual(h.progress(),['距 銀級會員 還差 2 小時','距 銀級會員 還差 2 小時']);
 assert.match(h.tabList()[0].attributes['aria-label'],/門檻 0 分鐘.*還差 2 小時/);
 h.tabList()[2].onclick();assert.deepEqual(h.progress(),['距 銀級會員 還差 2 小時']);
 await h.bind(own({tierProgress:{...own().tierProgress,serviceMinutesTotal:510,remainingServiceMinutes:90}}));
 assert.deepEqual(h.progress(),['距 銀級會員 還差 1 小時 30 分鐘']);
 assert.equal(h.requests.length,1,'same open catalogue must not refetch merely for own progress');
 assert.match(h.tabList()[0].attributes['aria-label'],/還差 1 小時 30 分鐘/);
});
test('AC446-003: highest, exact boundary, absent data and mismatched newer thresholds are safe',async()=>{
 const highest=harness();await highest.bind(own({tierKey:'platinum',tier:'白金會員',tierProgress:{isHighestTier:true}}));
 assert.deepEqual(highest.progress(),['已達最高階級','已達最高階級']);
 const exact=harness();await exact.bind(own({tierProgress:{...own().tierProgress,serviceMinutesTotal:600,remainingServiceMinutes:0}}));
 assert.deepEqual(exact.progress(),['已達 銀級會員 門檻，請重新整理確認','已達 銀級會員 門檻，請重新整理確認']);
 const absent=harness({month:'2026-11',tiers:tiers.map(t=>({...t,requiredServiceMinutes:null}))});
 await absent.bind(own({tierProgress:undefined}));assert.equal(absent.query('.member-monthly-tab-threshold').length,0);assert.deepEqual(absent.progress(),[]);
 const changed=harness({month:'2026-11',tiers:tiers.map(t=>t.key==='silver'?{...t,requiredServiceMinutes:900}:t)});
 await changed.bind(own());assert.deepEqual(changed.progress(),[],'do not mix older profile delta with newer merchant threshold');
 const missingNext=harness({month:'2026-11',tiers:tiers.map(t=>t.key==='silver'?{...t,requiredServiceMinutes:null}:t)});
 await missingNext.bind(own({tierProgress:{...own().tierProgress,nextRequiredServiceMinutes:0,remainingServiceMinutes:0}}));
 assert.deepEqual(missingNext.progress(),[],'legacy default zero is not an explicitly configured next threshold');
 const missingCurrent=harness({month:'2026-11',tiers:tiers.map(t=>t.key==='general'?{...t,requiredServiceMinutes:null}:t)});
 await missingCurrent.bind(own());assert.deepEqual(missingCurrent.progress(),[],'legacy default zero is not a configured current threshold');
 const missingHighest=harness({month:'2026-11',tiers:tiers.map(t=>t.key==='platinum'?{...t,requiredServiceMinutes:null}:t)});
 await missingHighest.bind(own({tierKey:'platinum',tier:'白金會員',tierProgress:{isHighestTier:true}}));
 assert.deepEqual(missingHighest.progress(),[],'an absent highest threshold cannot advertise completion');
 const explicitZero=harness({month:'2026-11',tiers:tiers.map(t=>t.key==='silver'?{...t,requiredServiceMinutes:0}:t)});
 await explicitZero.bind(own({tierProgress:{...own().tierProgress,nextRequiredServiceMinutes:0,remainingServiceMinutes:0}}));
 assert.deepEqual(explicitZero.progress(),['已達 銀級會員 門檻，請重新整理確認','已達 銀級會員 門檻，請重新整理確認'],'explicit configured zero remains valid');
});
test('AC446-004: keyboard-friendly current tab data and disabled member rules retain scope on all five portals',async()=>{
 for(const surface of ['member','points','event','calendar','booking']){
  const h=harness();h.root.open=false;await h.bind(own(),surface);assert.equal(h.requests.length,0);
  h.root.open=true;await h.bind(own(),surface);assert.equal(h.requests.length,1);assert.equal(h.tabList().length,4);
  await h.bind(own({membershipTierEnabled:false}),surface);assert.equal(h.root.hidden,true);assert.equal(h.tabList().length,0);assert.equal(h.requests.length,1);
 }
});

test('AC446-005: every configured tier privilege has a short example computed from its actual configured number',async()=>{
 const perks={pointTicketsPerUse:2,eventTicketsPerDay:1,maxOnlineBookingDays:30,minOnlineBookingDays:0,
  activityBonusPercent:20,friendBookingBonusPercent:17,companionBookingBonusPercent:17,activityBonusPoints:1};
 const data={month:'2026-11',exclusiveTechnicianConfigured:true,tiers:tiers.map(t=>({...t,privileges:perks}))};const h=harness(data);await h.bind(own());
 const rows=h.query('.member-monthly-privilege-item');
 assert.equal(rows.length,8);assert.equal(h.query('.member-monthly-privilege-examples').length,8);
 const text=rows.map(allText);
 assert.match(text[0],/當日已預留 1 張.*當日最多再使用 1 張/);
 assert.match(text[1],/今天已使用 1 張.*今天不能再使用/);
 assert.match(text[2],/最遠 30 天後/);assert.match(text[3],/最早今天/);
 assert.match(text[4],/\+20%.*60 分鐘服務.*階級累積 72 分鐘.*90 分鐘服務.*階級累積 108 分鐘.*120 分鐘服務.*階級累積 144 分鐘/);
 assert.match(text[5],/^回饋好友時數.*\+17%.*此階好友額外累積 10 分鐘/);
 assert.match(text[6],/^好友同行加贈時數.*\+17%.*本人額外累積 10 分鐘/);
 assert.match(text[7],/^會員活動額外獎勵點數.*\+1 點.*符合資格的集點卡 \+1 點/);
 for(const x of text.slice(4))assert.match(x,/未設定活動專屬技師時不發放/);
 assert.match(text[4],/階級累積分鐘/);
 assert.match(text[5],/不論誰邀請誰.*會員本人預約活動專屬技師.*同店所有有效好友/);
 assert.match(text[6],/第一位.*本人預約活動專屬技師.*非好友、爽約和取消不計/);
 assert.equal(h.requests.length,1,'no additional read is made for examples');
});
test('AC446-006: absent setup is not presented as current entitlement; zero and hidden tier rules are unchanged',async()=>{
 const perks={pointTicketsPerUse:0,eventTicketsPerDay:0,maxOnlineBookingDays:0,minOnlineBookingDays:0,
  activityBonusPercent:0,friendBookingBonusPercent:10,companionBookingBonusPercent:10,activityBonusPoints:0};
 const data={month:'2026-11',exclusiveTechnicianConfigured:true,tiers:tiers.map(t=>({...t,privileges:perks}))};const h=harness(data);await h.bind(own());
 assert.equal(h.query('.member-monthly-privilege-item').length,3);
 assert.deepEqual(h.query('.member-monthly-privilege-value').map(n=>n.textContent),['0 天','+10%','+10%']);
 const descriptions=h.query('.member-monthly-privilege-description');
 assert.equal(descriptions.length,3);
 assert.ok(descriptions.slice(1).every(n=>n.querySelector('.member-monthly-privilege-explanation').children[1].textContent.includes('未設定活動專屬技師時不發放')));
 assert.ok(descriptions.slice(1).every(n=>!n.querySelector('.member-monthly-privilege-explanation').children[1].textContent.includes('目前已符合')));
 const hidden=harness({month:'2026-11',tiers:tiers.map(t=>({...t,privileges:null}))});await hidden.bind(own());
 assert.equal(hidden.query('.member-monthly-privilege-group').length,0);
});

test('AC446-007: actual monthly catalogue only describes granted modules, keeping standalone ticket limits and old tenants', async () => {
  const api = await loadCatalogue();
  const settings = {...tierRows[0], point_tickets_per_use:2, event_tickets_per_day:1,
    max_online_booking_days:30, min_online_booking_days:0, activity_bonus_percent:20,
    friend_booking_bonus_percent:10, companion_booking_bonus_percent:10, activity_bonus_points:1};
  const rows = {
    booking_settings:[{id:1,primary_technician_id:"test-designated"}],
    membership_tier_settings: [settings, {...tierRows[1], show_monthly_privileges:false}],
    event_tickets: [{id:'ticket', title:'會員券', status:'active', ticket_type:'coupon', allowed_tier_keys:['general']}],
    calendar_items: [{id:'activity', title:'活動', status:'active', item_type:'event', starts_on:'2026-11-01'}],
  };
  const labels = ['集點卡券每日最多使用','活動券每日最多使用','最遠線上預約','最少提前預約',
    '會員活動服務時數加成','回饋好友時數','好友同行加贈時數','會員活動額外獎勵點數'];
  const all = {membership:true, booking:true, points:true, calendar:true, events:true};
  for (const [features, visible, offers] of [
    [{membership:true, booking:false, points:false, calendar:false, events:false}, [], []],
    [{membership:true, points:true, events:true, booking:false}, [0,1], ['ticket']],
    [{...all, calendar:false}, [0,1,2,3,5,6], ['ticket']],
    [{...all, events:false}, [0,2,3,4,5,6,7], ['activity']],
    [{...all, points:false}, [1,2,3,4,5,6], ['ticket','activity']],
    [{membership:true, booking:true}, [2,3,5,6], []],
    [all, [0,1,2,3,4,5,6,7], ['ticket','activity']],
    [undefined, [0,1,2,3,4,5,6,7], ['ticket','activity']],
  ]) {
    api.tenant = {features};
    const db = database({rows});
    const result = await api.monthlyTierBenefits(db, {id:'synthetic-member-a'});
    const h = harness(result);
    await h.bind(own());
    assert.deepEqual(h.query('.member-monthly-privilege-item').map(item=>item.children[0].textContent),
      visible.map(i=>labels[i]), JSON.stringify(features));
    assert.equal(h.query('.member-monthly-privilege-examples').length,visible.length);
    if (features?.booking === false) {
      for (const note of h.query('.member-monthly-privilege-explanation')) assert.doesNotMatch(note.children[1].textContent,/預約/);
    }
    assert.deepEqual(Array.from(result.tiers[0].offers, x=>x.kind), offers);
    assert.equal(result.tiers[1].privileges, null);
    assert.deepEqual(h.progress(), ['距 銀級會員 還差 2 小時','距 銀級會員 還差 2 小時']);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(db.calls.sort(),['membership_tier_settings',
      ...(features?.booking===false?[]:['booking_settings']),
      ...offers.map(kind=>kind === 'ticket' ? 'event_tickets' : 'calendar_items')].sort());
  }
});

test('AC446-008: tier examples distinguish merchant caps, booking eligibility, month limits and credited minutes', async () => {
  const {effectiveTicketCap} = await import('../supabase/functions/_shared/tier-ticket-category-limits.mjs');
  const {latestBookingDate} = await import('../supabase/functions/_shared/booking-date-horizon.mjs');
  assert.equal(effectiveTicketCap(1, 3), 1);
  assert.equal(latestBookingDate('2026-11-29', 90, 1), '2026-12-31');
  const privileges = {pointTicketsPerUse:3, eventTicketsPerDay:3, maxOnlineBookingDays:90, activityBonusPercent:20};
  const h = harness({month:'2026-11',exclusiveTechnicianConfigured:true, tiers:tiers.map(t=>({...t, privileges}))});
  await h.bind(own());
  const rules = h.query('.member-monthly-privilege-explanation').map(n=>n.children[1].textContent);
  for (const rule of rules.slice(0,2)) {
    assert.match(rule,/商家.*較低/);
    assert.match(rule,/預約.*活動專屬技師/);
  }
  assert.match(rules[2],/月份.*較早/);
  assert.match(rules[3],/不延長服務時間/);
});

test('AC446-009: real catalogue with no designation labels suspended bonuses and keeps standalone tickets available', async () => {
  const api = await loadCatalogue();
  api.tenant = {features:{booking:true, membership:true, events:true, points:true, calendar:true}};
  const rows = {membership_tier_settings:[{...tierRows[0], friend_booking_bonus_percent:10,
    companion_booking_bonus_percent:12, activity_bonus_percent:20, activity_bonus_points:1, event_tickets_per_day:3}]};
  for (const [id, fail, expected] of [[null,false,false],['private-roster-id',false,true],[null,true,null]]) {
    const db = database({rows:{...rows,booking_settings:[{id:1,primary_technician_id:id}]},
      errorTable: fail ? 'booking_settings' : undefined});
    const result = await api.monthlyTierBenefits(db, {id:'member-a'});
    assert.equal(result.exclusiveTechnicianConfigured,expected);
    assert.doesNotMatch(JSON.stringify(result),/private-roster-id/);
    assert.equal(db.calls.filter(x=>x==='booking_settings').length,1);
    const ui=harness(result);await ui.bind(own());
    const cards=ui.query('.member-monthly-privilege-item');
    assert.equal(cards.length,5);
    assert.equal(ui.query('.member-monthly-privilege-examples').length,expected===true?5:1);
    if(expected===true) continue;
    for(const card of cards.slice(1)) {
      assert.match(card.children[1].textContent,fail?/設定確認中/:/暫不提供/);
      assert.doesNotMatch(card.children[1].textContent,/\+/);
      assert.match(card.querySelector('.member-monthly-privilege-explanation').children[1].textContent,fail?/尚未確認/:/尚未設定活動專屬技師/);
    }
  }
  const hidden=database({rows:{membership_tier_settings:[{...rows.membership_tier_settings[0],show_monthly_privileges:false}]}});
  await api.monthlyTierBenefits(hidden,{});
  assert.equal(hidden.calls.includes('booking_settings'),false);
});

test('AC446-010 single-person shops hide companion examples without hiding bidirectional friend rewards or daily ticket limits',async()=>{
  const api=await loadCatalogue();
  api.tenant={features:{membership:true,booking:true,points:true,events:true,calendar:true}};
  for(const size of [1,3]){
    const db=database({rows:{
      membership_tier_settings:[{...tierRows[0],point_tickets_per_use:2,event_tickets_per_day:3,
        friend_booking_bonus_percent:10,companion_booking_bonus_percent:10,activity_bonus_percent:25}],
      booking_settings:[{id:1,max_party_size:size,primary_technician_id:'private-id'}],
    }});
    const result=await api.monthlyTierBenefits(db,{id:'synthetic'});
    assert.equal(result.tiers[0].privileges.companionBookingBonusPercent,size===1?0:10);
    assert.doesNotMatch(JSON.stringify(result),/private-id|max_party_size/);
    assert.equal(db.calls.filter(x=>x==='booking_settings').length,1);
    const ui=harness(result);await ui.bind(own());
    const cards=ui.query('.member-monthly-privilege-item').map(allText);
    assert.match(cards[0],/集點卡券每日最多使用.*同一天的預約與核銷共用額度/);
    assert.match(cards[1],/活動券每日最多使用/);
    assert.match(cards[2],/90 分鐘服務.*階級累積 113 分鐘/);
    assert.match(cards[3],/回饋好友時數.*此階好友額外累積 6 分鐘/);
    if(size===1)assert.equal(cards.length,4);
    else assert.match(cards[4],/好友同行加贈時數.*本人選一般技師.*好友.*無法替代/);
  }
});

test('AC446-011: each eligible friend uses their own tier, while the first guest receives a separate companion bonus', async () => {
  const api=await loadCatalogue();
  const settings=tierRows.map((tier,i)=>({...tier,friend_booking_bonus_percent:[0,10,15,1][i],companion_booking_bonus_percent:i===1?25:0}));
  const db=database({rows:{membership_tier_settings:settings,booking_settings:[{primary_technician_id:'synthetic',max_party_size:3}]}});
  const data=await api.monthlyTierBenefits(db,{id:'member-a'});
  const h=harness(data);
  await h.bind(own());
  assert.equal(h.query('.member-monthly-privilege-group').length,0,'zero rates must not offer a bonus');
  for (const [i,rate,extra] of [[1,10,6],[2,15,9],[3,1,0]]) {
    h.tabList()[i].onclick();
    const [friend,companion]=h.query('.member-monthly-privilege-item').map(allText);
    assert.match(friend,/不論誰邀請誰.*同店所有有效好友.*各自的階級比例/);
    assert.match(friend,/預約前成立.*結算時仍有效/);
    assert.match(friend,/一般技師.*取消.*爽約.*未完成/);
    assert.doesNotMatch(friend,/推薦人|邀請人的階級/);
    assert.ok(friend.includes('+'+rate+'%') && friend.includes('此階好友額外累積 '+extra+' 分鐘'));
    if(i===1)assert.match(companion,/第一位.*活動專屬技師.*第二位起.*有效好友.*本人額外累積 15 分鐘/);
    else assert.equal(companion,undefined);
    assert.equal(h.query('.member-monthly-tier-progress').length,0,'no other tier inherits the personal difference');
    assert.match(allText(h.root),/預覽.*資格/);
  }
  assert.equal(h.requests.length,1);
  assert.doesNotMatch(JSON.stringify(data),/member-a|synthetic|service_minutes|nextTierKey/);
});

test('AC446-012: all 32 feature and privilege combinations respect shop grants without inventing saved benefits', async () => {
  const api=await loadCatalogue();
  for (let mask=0;mask<32;mask++) {
    const [points,events,booking,calendar,show]=[1,2,4,8,16].map(bit=>Boolean(mask&bit));
    api.tenant={features:{membership:true,points,events,booking,calendar}};
    const settings={...tierRows[0],show_monthly_privileges:show,point_tickets_per_use:3,event_tickets_per_day:4,
      max_online_booking_days:20,min_online_booking_days:2,activity_bonus_percent:20,friend_booking_bonus_percent:15,
      companion_booking_bonus_percent:5,activity_bonus_points:2};
    const db=database({rows:{membership_tier_settings:[settings],booking_settings:[{primary_technician_id:'secret-roster',max_party_size:3}]}});
    const result=await api.monthlyTierBenefits(db,{id:'synthetic-a'});
    const h=harness(result);
    await h.bind(own());
    const count=show?[points,events,booking,booking,booking&&calendar,booking,booking,booking&&calendar&&points].filter(Boolean).length:0;
    assert.equal(h.query('.member-monthly-privilege-examples').length,count,'mask '+mask);
    assert.equal(h.query('.member-monthly-privilege-condition').length,count);
    assert.equal(db.calls.filter(k=>k==='booking_settings').length,Number(booking&&show));
    assert.doesNotMatch(JSON.stringify(result),/secret-roster/);
    if(show&&booking) assert.match(allText(h.root),/最早 2 天後/);
    if(!booking)assert.doesNotMatch(allText(h.root),/專屬技師/);
    assert.doesNotMatch(allText(h.root),/固定.*分鐘|已領取|已入帳/);
  }
});

test('AC446-013: revoke membership or change shop during a pending read, then regrant without restoring stale examples',async()=>{
  const h=harness(), pending=[];
  h.window.MemberSystem.request=()=>new Promise(resolve=>pending.push(resolve));
  h.config.grantedFeatures={membership:true,booking:true};
  const old=h.bind(own());
  h.config.grantedFeatures.membership=false;
  const revoked=h.bind(own());
  assert.equal(h.root.hidden,true);
  await revoked;
  pending[0]({tiers});await old;
  assert.equal(h.tabList().length,0);
  h.config.grantedFeatures.membership=true;
  h.root.open=true;
  const other=h.bind(own());
  h.window.BusinessContext.slug='shop-b';
  const current=h.bind(own({lineUserId:'synthetic-b'}));
  pending[2]({tiers:tiers.map(t=>({...t,label:'商家 B'}))});
  await current;
  pending[1]({tiers});await other;
  assert.equal(h.tabList().length,4);
  assert.match(allText(h.root),/商家 B/);
  assert.doesNotMatch(allText(h.root),/銀級會員|還差/);
  assert.equal(pending.length,3);
});

test('AC446-014: five entry points load the reviewed CSS and JS together, retaining heading and tutorial versions',()=>{
  for (const surface of ['member','points','event','calendar','booking']) {
    const html=fs.readFileSync(path.join(root,surface,'index.html'),'utf8');
    const assets=html.match(/monthly-tier-benefits\.(?:js|css)\?[^"]+/g);
    assert.equal(assets.length,2);
    for(const asset of assets)assert.match(asset,/&amp;tier-examples=20261230-1/);
    if (surface !== 'booking') assert.match(html,/member-system\.js\?[^"]+&amp;tier-read=20270101-1/);
    assert.match(assets.find(x=>x.includes('.js?')),/tier-exit-refresh=20261227-2.*member-perks-title=20261230-1/);
  }
});

test('AC446-015: merchant-specific non-hour thresholds, highest tier and missing enrollment cannot invent remaining minutes',async()=>{
  const h=harness({tiers:tiers.map(t=>({...t,requiredServiceMinutes:t.key==='silver'?601:t.requiredServiceMinutes}))});
  await h.bind(own({tierProgress:{...own().tierProgress,nextRequiredServiceMinutes:601,remainingServiceMinutes:121}}));
  assert.equal(h.query('.member-monthly-tab-threshold')[1].textContent,'門檻 10 小時 1 分鐘');
  assert.deepEqual(h.progress(),['距 銀級會員 還差 2 小時 1 分鐘','距 銀級會員 還差 2 小時 1 分鐘']);
  await h.bind(own({tierProgress:{...own().tierProgress,nextRequiredServiceMinutes:601,remainingServiceMinutes:602}}));
  assert.deepEqual(h.progress(),[]);
  await h.bind(own({profileComplete:false}));
  assert.equal(h.root.hidden,true);
  assert.equal(h.tabList().length,0);
  assert.equal(h.requests.length,1);
});

test('AC446-016: revoking the entry grant on each portal clears the open view and all cached personal minutes',async()=>{
  for(const [surface,grant] of Object.entries({member:'membership',points:'points',calendar:'calendar',event:'events',booking:'booking'})){
    const h=harness();
    h.config.grantedFeatures={membership:true,[grant]:true};
    await h.bind(own(),surface);
    assert.equal(h.progress().length,2);
    h.config.grantedFeatures[grant]=false;
    await h.bind(own(),surface);
    assert.equal(h.root.hidden,true,surface);
    assert.equal(h.root.open,false);
    assert.equal(h.progress().length,0);
    assert.equal(h.requests.length,1);
  }
});

test('AC446-017: an unavailable booking policy keeps existing offers and hides estimated rewards',async()=>{
  const api=await loadCatalogue();
  const db=database({rows:{membership_tier_settings:[{...tierRows[0],friend_booking_bonus_percent:10}],
    event_tickets:[{id:'a',title:'保留已公告票卷',ticket_type:'coupon',status:'active',allowed_tier_keys:['general']}]}});
  const original=db.from;
  db.from=table=>{
    const query=original(table);
    if(table==='booking_settings')query.maybeSingle=()=>Promise.reject(Error('temporary failure'));
    return query;
  };
  const result=await api.monthlyTierBenefits(db,{});
  assert.equal(result.exclusiveTechnicianConfigured,null);
  const h=harness(result);
  await h.bind(own());
  assert.match(allText(h.root),/保留已公告票卷/);
  assert.match(allText(h.root),/設定確認中/);
  assert.doesNotMatch(allText(h.root),/10%|暫不提供|額外累積/);
});

test('AC446-018: a ticket-only shop promises no booking allocation, and a tier preview never implies possession', async()=>{
  const h=harness({month:'2026-11',tiers:tiers.map(t=>({...t,privileges:{pointTicketsPerUse:2}}))});
  await h.bind(own());
  const item=allText(h.query('.member-monthly-privilege-item')[0]);
  assert.match(item,/單次.*當日剩餘額度/);
  assert.match(item,/當日已使用 1 張/);
  assert.doesNotMatch(item,/當日已預留/);
  assert.match(allText(h.root),/預覽.*持券狀態.*資格/);
  h.tabList()[2].onclick();
  assert.match(allText(h.root),/升階後.*條件/);
  assert.doesNotMatch(allText(h.root),/已取得本階|可立即使用/);
});

test('AC446-019: narrow layouts keep each rule in short separate lines and one named disclosure per benefit',async()=>{
  const privileges={pointTicketsPerUse:2,eventTicketsPerDay:1,maxOnlineBookingDays:30,minOnlineBookingDays:0,
    activityBonusPercent:20,friendBookingBonusPercent:17,companionBookingBonusPercent:17,activityBonusPoints:1};
  const h=harness({tiers:tiers.map(t=>({...t,privileges})),exclusiveTechnicianConfigured:true});
  await h.bind(own());
  const labels=new Set();
  for(const item of h.query('.member-monthly-privilege-item')){
    const disclosure=item.querySelector('.member-monthly-privilege-explanation');
    const [summary,body]=disclosure.children;
    assert.equal(summary.tagName,'SUMMARY');
    assert.equal(summary.attributes['aria-label'],item.children[0].textContent+'：查看說明');
    labels.add(summary.attributes['aria-label']);
    assert.equal(body.tagName,'P');
    const lines=body.querySelectorAll('.member-monthly-privilege-rule');
    assert.ok(lines.length>0,item.children[0].textContent);
    for(const line of lines)assert.match(line.textContent,/^[^。]{1,32}。$/);
    assert.equal(body.children.at(-1).className,'member-monthly-privilege-examples');
  }
  assert.equal(labels.size,8);
  const friend=h.query('.member-monthly-privilege-description')[5].querySelectorAll('.member-monthly-privilege-rule');
  assert.match(friend.map(allText).join(''),/不論誰邀請誰.*會員本人預約活動專屬技師.*完成合格服務.*同店所有有效好友.*各自的階級比例.*不足 1 分鐘不計/);
});

test('AC446-020: a grant notification invalidates the open catalogue immediately, without relying on a separate page rebind',async()=>{
  const h=harness({tiers:tiers.map(t=>({...t,privileges:{friendBookingBonusPercent:10}})),exclusiveTechnicianConfigured:true});
  h.config.grantedFeatures={membership:true,booking:true};
  await h.bind(own());
  assert.equal(h.query('.member-monthly-privilege-examples').length,1);
  const dispatch=()=>h.window.dispatchEvent({type:'business:features-changed',detail:{features:{membership:true,booking:true}}});
  dispatch();
  assert.equal(h.requests.length,1);
  const pending=[];
  h.window.MemberSystem.request=()=>new Promise(resolve=>pending.push(resolve));
  h.config.grantedFeatures={membership:true,booking:false};
  dispatch();
  assert.equal(h.query('.member-monthly-privilege-examples').length,0);
  assert.equal(pending.length,1);
  const refresh=h.bind(own());
  assert.equal(pending.length,1);
  h.config.grantedFeatures={membership:false,booking:false};
  dispatch();
  assert.equal(h.root.hidden,true);
  pending[0]({tiers});await refresh;
  assert.equal(h.tabList().length,0);
  h.config.grantedFeatures={membership:true,booking:true};
  dispatch();
  assert.equal(h.root.hidden,true,'regrant alone cannot restore the previous identity');
  assert.equal(pending.length,1);
  await h.bind(own());
  assert.equal(h.root.hidden,false);
  h.config.grantedFeatures={membership:true,booking:false};
  dispatch();
  assert.equal(pending.length,1,'closed panels do not initiate requests');
});

function yearEndClock(){
  let time=Date.parse('2026-12-31T15:59:59.999Z');
  return class extends Date {
    constructor(...args){super(...(args.length?args:[time]));}
    static now(){return time;}
    static advance(ms){time+=ms;}
  };
}

test('AC446-021: reopening across Taipei midnight refreshes once on all five portals, even within the cache lifetime',async()=>{
  for(const surface of ['member','points','event','calendar','booking']){
    const clock=yearEndClock(),h=harness({month:'2026-12',tiers},clock);
    const month=h.nodes['[data-member-monthly-tier-month]'];
    await h.bind(own(),surface);
    h.tabList()[1].onclick();
    h.toggle(false);h.toggle(true);
    assert.equal(h.requests.length,1);
    assert.equal(h.tabList()[1].attributes['aria-pressed'],'true');
    assert.equal(month.textContent,'2026 年 12 月');
    h.toggle(false);
    clock.advance(1);
    assert.equal(h.requests.length,1,'closed views make no request on rollover');
    const data={month:'2027-01',tiers};
    h.window.MemberSystem.request=h.window.BookingSystem.monthlyTierBenefits=(...args)=>{
      h.requests.push(args);
      return Promise.resolve(data);
    };
    h.toggle(true);
    assert.equal(h.requests.length,2,surface);
    assert.equal(month.textContent,'本月');
    assert.equal(h.tabList().length,0);
    await h.bind(own(),surface);
    assert.equal(h.requests.length,2,'a concurrent page bind shares the new read');
    assert.equal(month.textContent,'2027 年 1 月');
    h.toggle(false);h.toggle(true);
    assert.equal(h.requests.length,2);
    clock.advance(120001);
    h.toggle(false);h.toggle(true);
    assert.equal(h.requests.length,3,'same-month expiry still applies');
    await h.bind(own(),surface);
  }
});

test('AC446-022: a delayed December response cannot replace January after reopening',async()=>{
  const clock=yearEndClock(),h=harness(undefined,clock),pending=[];
  h.window.MemberSystem.request=()=>new Promise(resolve=>pending.push(resolve));
  const first=h.bind(own());
  h.toggle(false);clock.advance(1);h.toggle(true);
  assert.equal(pending.length,2);
  const second=h.bind(own());
  pending[1]({month:'2027-01',tiers});await second;
  pending[0]({month:'2026-12',tiers:tiers.map(t=>({...t,label:'舊月份'}))});await first;
  assert.equal(h.nodes['[data-member-monthly-tier-month]'].textContent,'2027 年 1 月');
  assert.doesNotMatch(h.root.textContent,/舊月份/);
  assert.equal(h.progress().length,2);
});

test('AC446-023: a month change cannot initiate a read for another shop or a revoked portal',async()=>{
  for(const changed of ['shop','grant']){
    const clock=yearEndClock(),h=harness({month:'2026-12',tiers},clock);
    h.config.grantedFeatures={membership:true,points:true};
    await h.bind(own(),'points');
    h.toggle(false);clock.advance(1);
    if(changed==='shop')h.window.BusinessContext.slug='shop-b';
    else h.config.grantedFeatures.points=false;
    h.toggle(true);
    assert.equal(h.requests.length,1);
    assert.equal(h.root.hidden,true);
    assert.equal(h.tabList().length,0);
  }
});

// Keep the production request and its pending-read map. Only the HTTP response
// is controlled, so these tests distinguish widget reuse from transport reuse.
function liveCatalogue(clock){
  const h=harness(undefined,clock),reads=[];
  Object.assign(h.config,{
    supabaseFunctionUrl:h.config.supabaseUrl+'/functions/v1/api',supabasePublishableKey:'synthetic',
    memberLiffId:'member',pointsLiffId:'points',calendarLiffId:'calendar',eventLiffId:'event',
    grantedFeatures:{membership:true,points:true,events:true,calendar:true,booking:true}
  });
  const window={BusinessContext:h.window.BusinessContext,setTimeout,clearTimeout,addEventListener(){},removeEventListener(){}};
  const document={addEventListener(){},removeEventListener(){},querySelector:()=>null,getElementById:()=>null};
  function fetch(url,options){
    return new Promise(resolve=>reads.push({
      url,body:JSON.parse(options.body),
      finish(data){resolve(Response.json({ok:true,data}));}
    }));
  }
  vm.runInNewContext(fs.readFileSync(path.join(root,'member-system.js'),'utf8'),{
    window,document,navigator:{},fetch,Date:clock,AbortController,URL,URLSearchParams
  });
  h.window.MemberSystem=window.MemberSystem;
  return {...h,reads};
}

for(const surface of ['member','points','event','calendar']){
  test('AC446-024: '+surface+' shares the same open read but does not join a pending December fetch in January',async()=>{
    const clock=yearEndClock(),h=liveCatalogue(clock);
    const old=h.bind(own(),surface);
    h.toggle(false);h.toggle(true);
    assert.equal(h.bind(own(),surface),old);
    assert.equal(h.reads.length,1);
    h.toggle(false);clock.advance(1);h.toggle(true);
    const current=h.bind(own(),surface);
    try{
      assert.equal(h.reads.length,2);
      assert.equal(h.reads[1].url,h.config.supabaseUrl+'/functions/v1/member-profile-api');
      assert.deepEqual(h.reads[1].body,h.reads[0].body);
      assert.equal(h.reads[1].body.action,'user.member.monthly-tier-benefits');
      assert.equal(h.reads[1].body.clientType,surface);
      h.reads[1].finish({month:'2027-01',tiers});
      await current;
      assert.equal(h.nodes['[data-member-monthly-tier-month]'].textContent,'2027 年 1 月');
    }finally{
      h.reads[0].finish({month:'2026-12',tiers:tiers.map(t=>({...t,label:'舊月份'}))});
      await old;
    }
    assert.doesNotMatch(h.root.textContent,/舊月份/);
    assert.equal(h.nodes['[data-member-monthly-tier-month]'].textContent,'2027 年 1 月');
    h.toggle(false);h.toggle(true);
    assert.equal(h.reads.length,2);
  });

  test('AC446-025: '+surface+' discards a pre-revocation fetch when only the booking grant changes',async()=>{
    const h=liveCatalogue(yearEndClock());
    const old=h.bind(own(),surface);
    h.config.grantedFeatures={...h.config.grantedFeatures,booking:false};
    h.window.dispatchEvent({type:'business:features-changed'});
    const current=h.bind(own(),surface);
    h.reads[0].finish({month:'2026-12',exclusiveTechnicianConfigured:true,
      tiers:tiers.map(t=>({...t,privileges:{friendBookingBonusPercent:10}}))});
    await old;
    assert.equal(h.reads.length,2);
    assert.equal(h.tabList().length,0);
    assert.equal(h.nodes['[data-member-monthly-tier-overview]'].attributes['aria-busy'],'true');
    h.reads[1].finish({month:'2026-12',bookingEnabled:false,
      tiers:tiers.map(t=>({...t,privileges:{pointTicketsPerUse:2}}))});
    await current;
    assert.match(h.root.textContent,/集點卡券每日最多使用/);
    assert.doesNotMatch(h.root.textContent,/回饋好友時數/);
    assert.equal(h.reads.length,2);
  });
}
