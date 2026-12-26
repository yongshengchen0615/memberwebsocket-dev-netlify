'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
// This file lives under validation for the baseline red check, then is copied
// unchanged into the repository's normal regression tests (root detection is path-based).
const root=fs.existsSync(path.join(__dirname,'../member/monthly-tier-benefits.js'))?path.join(__dirname,'..'):path.join(__dirname,'../MemberWebsocket-dev');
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
function harness(data={month:'2026-11',tiers}){
 const nodes={},requests=[],listeners={};
 class Node {
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.textContent='';this.hidden=false;this.className='';this.classList={add:x=>this.className+=' '+x};}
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
 vm.runInNewContext(source,{document:{createElement:tag=>new Node(tag)},window,Date,Intl,Promise,JSON,Set,WeakMap,String,Number,Error,Object});
 const config={supabaseUrl:'https://fixture.supabase.co',business:'shop-a'};
 const bind=(profile,surface='member')=>window.MemberMonthlyTierBenefits.bind(root,config,'synthetic-token',profile,surface);
 const tabList=()=>nodes['[data-member-monthly-tier-tabs]'].children;
 const progress=()=>root.querySelectorAll('[data-member-monthly-own-progress]').filter(n=>!n.hidden).map(n=>n.textContent);
 return {root,nodes,window,bind,requests,tabList,progress,query:q=>root.querySelectorAll(q)};
}
test('AC446-002: each tier threshold and only own next difference are visible in minutes; cache updates own progress without extra reads',async()=>{
 const h=harness();await h.bind(own());
 assert.deepEqual(h.query('.member-monthly-tab-threshold').map(n=>n.textContent),['門檻 0 分鐘','門檻 600 分鐘','門檻 1800 分鐘','門檻 3600 分鐘']);
 assert.deepEqual(h.progress(),['距 銀級會員 還差 120 分鐘','距 銀級會員 還差 120 分鐘']);
 assert.match(h.tabList()[0].attributes['aria-label'],/門檻 0 分鐘.*還差 120 分鐘/);
 h.tabList()[2].onclick();assert.deepEqual(h.progress(),['距 銀級會員 還差 120 分鐘']);
 await h.bind(own({tierProgress:{...own().tierProgress,serviceMinutesTotal:510,remainingServiceMinutes:90}}));
 assert.deepEqual(h.progress(),['距 銀級會員 還差 90 分鐘']);
 assert.equal(h.requests.length,1,'same open catalogue must not refetch merely for own progress');
 assert.match(h.tabList()[0].attributes['aria-label'],/還差 90 分鐘/);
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
