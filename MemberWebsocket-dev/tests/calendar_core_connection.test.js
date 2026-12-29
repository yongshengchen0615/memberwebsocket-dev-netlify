const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{stripTypeScriptTypes}=require('node:module');
const source=name=>fs.readFileSync(path.resolve(__dirname,'../supabase/functions',name),'utf8');
const a='user.calendar.bootstrap', d='user.calendar.date.details';
const profile={lineUserId:'U'+'1'.repeat(32),tierKey:'gold',birthday:'1990-12-01'};
const row={calendar_item_id:'CAL-1',status:'active',item_type:'holiday',starts_on:'2026-12-03',title:'休假',allowed_tier_keys:['gold']};

function coreSlice({denied=false}={}){
 const s=source('api/index.ts');
 const begin=s.indexOf('  if (action.startsWith("user.calendar.")) {');
 const end=s.indexOf('  if (!action.startsWith("admin."))',begin);
 assert.ok(begin>=0&&end>begin);
 const calls=[],settings=Promise.resolve([]);
 const implementation=vm.runInNewContext(stripTypeScriptTypes('async function calendar(supabase,identity,action,body) {\n'+s.slice(begin,end)+'}\ncalendar'),{
  requireJoinedMember(_db,id){calls.push('authorize');assert.equal(id.lineUserId,profile.lineUserId);if(denied)throw Object.assign(Error('terms required'),{code:'TERMS_RECONSENT_REQUIRED'});return {id:'fixture-member'};},
  tierSettings(_db,view){calls.push('tiers');assert.equal(view,'profile');return settings;},
  profileFor(_db,_member,shared){calls.push('profile');assert.equal(shared,settings);return profile;},calendarItems(_db,activeOnly,_id,shared){calls.push('items');assert.equal(activeOnly,true);assert.equal(shared,settings);return [{itemType:'holiday',startsOn:'2026-12-03'}];},
  usableDatesEnabled:false,loadVisibilityPolicy(){calls.push('policy');return 'eligible_only';},tierVisibility:()=>({visible:true}),asText:v=>String(v||''),
 });
 return {calls,run:(action,body)=>implementation({},profile,action,body)};
}
async function edge({birthday=profile.birthday,tickets=[],ticketCount,datesEnabled=false,business=null,deny=false,holdCalendar=false,calRows=[row],services=[],catalogCount=services.length,idlePolicy=null,idleRequest=null,idleLive=true}={}){
 let run,release;const dbCalls=[],upstream=[],idleCalls=[],cols=new Map();
 const pending=new Promise(r=>{release=r;});
 const db={from(table){
  dbCalls.push(table);
  const filters=[];
  const api={select(x){cols.set(table,x);return api;},order(){return api;},
   in(key,values){filters.push(r=>values.includes(r[key]));return api;},
   eq(key,value){filters.push(r=>r[key]===value);return api;},
   is(key,value){filters.push(r=>(r[key]??null)===value);return api;},
   then(resolve,reject){return (async()=>{
    if(holdCalendar&&table==='calendar_items')await pending;
    const rows=table==='calendar_items'?calRows:table==='booking_services'?services:table==='event_tickets'?tickets:[];
    let data=rows.filter(r=>filters.every(f=>f(r)));
    if(table==='event_tickets')data=data.map(r=>Object.fromEntries(cols.get(table).split(',').map(k=>[k,r[k]])));
    const count=table==='booking_services'?catalogCount:table==='event_tickets'?ticketCount??data.length:null;
    return {data,count,error:null};
   })().then(resolve,reject);}};
  return api;
 }};
 const {AUTO_ACCENT,offerAccentMode,offerTierStyleKey,resolveOfferAccent}=await import('../supabase/functions/_shared/offer-accent.mjs');
 const {completeBookingServiceTypes,compactBookingConditionNames}=await import('../supabase/functions/_shared/booking-condition-category-labels.mjs');
 const {verifyPortalIdle}=await import('../supabase/functions/_shared/portal-idle-session.mjs');
 const ctx={...require('../supabase/functions/_shared/member-birthday.ts'),...require('../supabase/functions/_shared/offer-usable-dates.mjs'),usableDatesEnabled:datesEnabled,
  completeBookingServiceTypes,compactBookingConditionNames,URL,Date,Response,TextEncoder,console,AUTO_ACCENT,offerAccentMode,offerTierStyleKey,resolveOfferAccent,
  tierVisibility:vm.runInNewContext(stripTypeScriptTypes(source('_shared/tier-visibility.ts').replace(/^export /gm,''))+'\ntierVisibility'),businessContext:()=>idleRequest?{...business,portalIdleRequest:idleRequest}:business,
  businessEnv:key=>({SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic-server-only'})[key]||'',
  serveBusiness(_name,fn){run=fn;},createClient(){return db;},
  loadVisibilityPolicy(){dbCalls.push('policy');return 'eligible_only';},
  fetch:async(url,opts)=>{
   assert.equal(url,'https://fixture.supabase.co/functions/v1/api');
   const body=JSON.parse(opts.body);upstream.push(body);
   if(!deny){
    try{await verifyPortalIdle({rpc:async(_name,args)=>{idleCalls.push(args);return idleLive;},tenantId:'fixture-tenant',role:'member',identity:profile,channel:'fixture-channel',configuredMinutes:idlePolicy,input:body.portalIdle});}
    catch(error){return Response.json({ok:false,status:error.status,error:{code:error.code}},{status:error.status});}
   }
   return deny?Response.json({ok:false,status:403,error:{code:'TERMS_RECONSENT_REQUIRED'}},{status:403})
    :Response.json({ok:true,data:{profile:{...profile,birthday},items:[{title:'Old upstream list must be discarded'}]}});
  }};
 vm.runInNewContext(stripTypeScriptTypes(source('member-calendar-api/index.ts').replace(/^import .*\n/gm,'')),ctx);
 return {release,dbCalls,upstream,idleCalls,cols,call:(action=a,extra={})=>run(new Request('https://fixture.invalid',{
  method:'POST',body:JSON.stringify({action,clientType:'calendar',business:'fixture-shop',idToken:'synthetic',browserKey:'synthetic-key',date:'2026-12-03',...extra}),
 }))};
}
const flags={view:'member-profile-only'};
test('calendar core profile view keeps membership and terms gate but avoids duplicate item and policy lookups',async()=>{
 const optimized=coreSlice();
 const v=await optimized.run(a,flags);
 assert.deepEqual(optimized.calls,['authorize','tiers','profile']);
 assert.equal(v.profile,profile);
 assert.equal(v.items,undefined);
 const legacy=coreSlice();
 const full=await legacy.run(a,{});
 assert.equal(full.items.length,1);
 assert.deepEqual(legacy.calls,['authorize','tiers','profile','items','policy']);
 const denied=coreSlice({denied:true});
 await assert.rejects(denied.run(a,flags),{code:'TERMS_RECONSENT_REQUIRED'});
 assert.deepEqual(denied.calls,['authorize']);
});

test('calendar Edge asks the same authenticated core route only for its profile and fetches its own policy concurrently',async()=>{
 const e=await edge({holdCalendar:true}),pending=e.call(d,{view:'browser-supplied'});
 try{
  for(let i=0;i<20&&!e.dbCalls.includes('calendar_items');i++)await new Promise(r=>setImmediate(r));
  assert.deepEqual(e.upstream,[{action:d,clientType:'calendar',business:'fixture-shop',idToken:'synthetic',browserKey:'synthetic-key',view:'member-profile-only'}]);
  assert.ok(e.dbCalls.includes('policy'));
  assert.notEqual(e.cols.get('calendar_items'),'*');
 }finally{e.release();}
 const res=await pending,data=(await res.json()).data;
 assert.equal(res.status,200);
 assert.equal(data.items.length,1);
 assert.equal(data.items[0].title,row.title);
});

test('calendar Edge never opens its catalogue queries when the core member gate denies access',async()=>{
 const e=await edge({deny:true});
 const r=await e.call();
 assert.equal(r.status,403);
 assert.equal((await r.json()).error.code,'TERMS_RECONSENT_REQUIRED');
 assert.deepEqual(e.dbCalls,[]);
});

test('calendar Edge abbreviates complete types but retains individual titles if the catalogue was limited',async()=>{
 const calRows=[{...row,item_type:'event',title:'合成會員活動',required_service_ids:['s1','s2'],required_service_match_mode:'all'}];
 const services=[{id:'s1',title:'指壓60分',service_type:'身體指壓'},{id:'s2',title:'指壓90分',service_type:'身體指壓'}];
 const complete=await (await edge({calRows,services})).call();
 assert.equal(complete.status,200);
 assert.deepEqual((await complete.json()).data.items[0].usageConditionLabels,['需預約「身體指壓」類型的所有項目']);
 const incomplete=await (await edge({calRows,services,catalogCount:3})).call();
 assert.equal(incomplete.status,200);
 assert.deepEqual((await incomplete.json()).data.items[0].usageConditionLabels,['需預約所有指定項目：指壓60分、指壓90分']);
});

const offerRead = 'user.event.member-activities';
const shop449 = {slug:'fixture-shop',id:'11111111-1111-4111-8111-111111111111',status:'active',
 runtime_schema:'business_'+'1'.repeat(32),features:{events:true,calendar:true}};
test('AC449-read-01 both merchant grants are mandatory, the event channel stays primary',()=>{
 const {actionFeatures,assertBusinessAction}=require('../supabase/functions/_shared/business-policy.mjs');
 assert.deepEqual(actionFeatures(offerRead),['events','calendar']);
 for (const features of [{events:true},{calendar:true},{events:true,calendar:'true'},{}])
  assert.throws(()=>assertBusinessAction({...shop449,features},offerRead,{features:shop449.features}),{code:'FEATURE_DISABLED'});
 assert.doesNotThrow(()=>assertBusinessAction(shop449,offerRead));
});
test('AC449-read-02 activity tab uses one authorized event profile and omits ticket mirrors and history', async()=>{
 const event={...row,item_type:'event',starts_on:'2026-12-04',calendar_item_id:'real',title:'會員活動'};
 const marker={operation:'check',key:'a'.repeat(64)};
 const e=await edge({business:{...shop449,portalIdleRequest:{action:offerRead,input:marker}},calRows:[row,event,
  {...event,calendar_item_id:'mirror',source_event_ticket_id:'private'},
  {...event,calendar_item_id:'legacy',link_url:'?source=event-ticket-calendar'},
  {...event,calendar_item_id:'off',starts_on:row.starts_on},
  {...event,calendar_item_id:'higher',allowed_tier_keys:['platinum']},
  {...event,calendar_item_id:'preview',allowed_tier_keys:['platinum'],visibility_policy:'higher_preview'},
  {...event,calendar_item_id:'split',starts_on:'2026-12-01',ends_on:'2026-12-04'},
  {...event,calendar_item_id:'old-link',link_url:'https://example.test/event/?source=event-ticket-calendar&eventTicketId=t'},
  {...event,calendar_item_id:'not-birthday',status:'targeted',audience_type:'birthday_month',audience_month:2},
  {...event,calendar_item_id:'birthday',status:'targeted',audience_type:'birthday_month',audience_month:12}]});
 const r=await e.call(offerRead,{clientType:'event'});
 assert.equal(r.status,200);
 const {data}=await r.json();
 assert.deepEqual(data.items.map(x=>x.calendarItemId),['real','preview','split','split','birthday']);
 assert.equal(data.items[1].locked,true);
 assert.deepEqual(data.items.slice(2,4).map(x=>[x.startsOn,x.endsOn]),[['2026-12-01','2026-12-02'],['2026-12-04','']]);
 assert.deepEqual(Object.keys(data),['items']);
 assert.equal(e.upstream.length,1);
 assert.equal(e.upstream[0].clientType,'event');
 assert.equal(e.upstream[0].action,offerRead);
 assert.deepEqual(e.upstream[0].portalIdle,marker);
 assert.equal(e.upstream[0].view,'member-profile-only');
 assert.deepEqual(e.dbCalls.sort(),['booking_services','calendar_items','membership_tier_settings','policy']);
});
test('AC449-read-03 failed authorization, stale shops and disabled features never load activity data',async()=>{
 for (const business of [null,{...shop449,slug:'other'},...['events','calendar'].map(key=>({...shop449,features:{...shop449.features,[key]:false}}))]){
  const e=await edge({business});
  assert.equal((await e.call(offerRead,{clientType:'event',features:shop449.features})).status,403);
  assert.deepEqual(e.upstream,[]);
  assert.deepEqual(e.dbCalls,[]);
 }
 const e=await edge({business:shop449,deny:true});
 for(const clientType of ['calendar','event ','',null])
  assert.equal((await e.call(offerRead,{clientType})).status,400);
 assert.equal((await e.call(offerRead+' ',{clientType:'event'})).status,400);
 assert.equal((await e.call(a,{clientType:'event'})).status,400);
 assert.equal((await e.call(offerRead,{clientType:'event'})).status,403);
 assert.equal(e.upstream.length,1);
 assert.deepEqual(e.dbCalls,[]);
});

// The business router retains the original session marker in request-local
// context and removes it from the canonical body. Calendar delegates member
// authentication to core, which must receive the same original marker.
const marker={key:'a'.repeat(64),operation:'check'};
for(const action of [a,d]){
 test('AC-442-CALENDAR: a current authorized idle session reaches '+action,async()=>{
  const e=await edge({idlePolicy:15,idleRequest:{action,input:marker}});
  const r=await e.call(action);
  assert.equal(r.status,200);
  assert.deepEqual(e.upstream[0].portalIdle,marker);
  assert.equal(e.idleCalls.length,1);
  assert.equal(e.idleCalls[0].p_operation,'check');
  assert.ok(e.dbCalls.includes('calendar_items'));
 });
}
test('AC-442-CALENDAR: no configured policy preserves legacy reads but configured missing marker rejects before catalogue',async()=>{
 const legacy=await edge();
 assert.equal((await legacy.call()).status,200);
 assert.equal(Object.hasOwn(legacy.upstream[0],'portalIdle'),false);
 const liveWithoutPolicy=await edge({idleRequest:{action:a,input:marker}});
 assert.equal((await liveWithoutPolicy.call()).status,200);
 assert.deepEqual(liveWithoutPolicy.upstream[0].portalIdle,marker);
 assert.equal(liveWithoutPolicy.idleCalls[0].p_operation,'check');
 for(const idleRequest of [{action:a,input:undefined},{action:d,input:marker}]){
  const e=await edge({idlePolicy:15,idleRequest});
  const r=await e.call();
  assert.equal(r.status,401);
  assert.equal((await r.json()).error.code,'PORTAL_IDLE_REQUIRED');
  assert.deepEqual(e.dbCalls,[]);
  assert.deepEqual(e.idleCalls,[]);
 }
});
test('AC-442-CALENDAR: invalid, expired and state-changing idle markers remain rejected',async()=>{
 for(const [input,idleLive,status,code] of [
  [{key:'invalid',operation:'check'},true,400,'PORTAL_IDLE_INVALID'],
  [marker,false,401,'PORTAL_IDLE_EXPIRED'],
  [{...marker,operation:'touch'},true,400,'PORTAL_IDLE_INVALID'],
  [{...marker,operation:'end'},true,400,'PORTAL_IDLE_INVALID'],
  [{...marker,operation:'begin'},true,400,'PORTAL_IDLE_INVALID']
 ]){
  const e=await edge({idlePolicy:15,idleRequest:{action:a,input},idleLive});
  const r=await e.call();
  assert.equal(r.status,status);
  assert.equal((await r.json()).error.code,code);
  assert.deepEqual(e.dbCalls,[]);
  assert.equal(e.idleCalls.length,idleLive?0:1);
 }
});

test('AC-442-CALENDAR: a live idle marker never replaces the core authorization result',async()=>{
 const e=await edge({deny:true,idlePolicy:15,idleRequest:{action:a,input:marker}});
 const r=await e.call();
 assert.equal(r.status,403);
 assert.equal((await r.json()).error.code,'TERMS_RECONSENT_REQUIRED');
 assert.deepEqual(e.upstream[0].portalIdle,marker);
 assert.deepEqual(e.dbCalls,[]);
 assert.deepEqual(e.idleCalls,[]);
});

test('AC449-read-07 activity tab only forwards the original marker for its own action',async()=>{
 const stale=await edge({business:shop449,idleRequest:{action:a,input:marker},idlePolicy:15});
 const r=await stale.call(offerRead,{clientType:'event'});
 assert.equal(r.status,401);
 assert.equal((await r.json()).error.code,'PORTAL_IDLE_REQUIRED');
 assert.equal(Object.hasOwn(stale.upstream[0],'portalIdle'),false);
 assert.deepEqual(stale.idleCalls,[]);
 assert.deepEqual(stale.dbCalls,[]);
 const live=await edge({business:shop449,idleRequest:{action:offerRead,input:marker},idlePolicy:15});
 assert.equal((await live.call(offerRead,{clientType:'event'})).status,200);
 assert.equal(live.idleCalls.length,1);
 assert.deepEqual(live.upstream[0].portalIdle,marker);
});

test('AC449-read-08 selected dates narrow the member calendar and activity tab before holidays and detail filters',async()=>{
 const event={...row,calendar_item_id:'event',item_type:'event',starts_on:'2028-02-27',ends_on:'2028-03-07',
  usable_dates:['2028-02-28','2028-02-29','2028-03-01','2028-03-02','2028-03-05']};
 const holiday={...row,starts_on:'2028-03-01'};
 const preview={...event,calendar_item_id:'preview',allowed_tier_keys:['platinum'],visibility_policy:'higher_preview',usable_dates:['2028-02-29']};
 const hidden={...preview,calendar_item_id:'hidden',visibility_policy:'eligible_only'};
 const invalid={...event,calendar_item_id:'invalid',usable_dates:['2028-02-30']};
 const client={clientType:'event'};
 const read=async(e,action,extra)=>(await (await e.call(action,extra)).json()).data.items;
 const periods=items=>items.filter(i=>i.itemType==='event').map(i=>[i.calendarItemId,i.startsOn,i.endsOn]);
 const expected=[['event','2028-02-28','2028-02-29'],['event','2028-03-02',''],['event','2028-03-05',''],['preview','2028-02-29','']];
 for(const action of [a,offerRead]){
  const e=await edge({business:shop449,calRows:[event,holiday,preview,hidden,invalid],datesEnabled:true});
  const items=await read(e,action,action===a?{}:client);
  assert.deepEqual(periods(items),expected);
  assert.ok(items.find(i=>i.calendarItemId==='preview').locked);
  assert.ok(items.every(i=>!('usableDates' in i)&&!('usable_dates' in i)));
  assert.equal(items.some(i=>i.itemType==='holiday'),action===a);
  assert.match(e.cols.get('calendar_items'),/\busable_dates\b/);
  assert.equal(e.dbCalls.filter(t=>t==='calendar_items').length,1);
  assert.equal(e.dbCalls.includes('event_tickets'),action===a);
  assert.equal(e.upstream.length,1);
 }
 const details=await edge({calRows:[event,holiday],datesEnabled:true});
 assert.deepEqual(periods(await read(details,d,{date:'2028-03-03'})),[]);
 assert.deepEqual(periods(await read(details,d,{date:'2028-03-01'})),[]);
 assert.deepEqual(periods(await read(details,d,{date:'2028-02-29'})),[expected[0]]);
 const old=await edge({calRows:[event]});
 assert.deepEqual(periods(await read(old,a,{usableDatesEnabled:true})),[['event',event.starts_on,event.ends_on]]);
 assert.doesNotMatch(old.cols.get('calendar_items'),/\busable_dates\b/);
 assert.doesNotMatch(old.cols.get('event_tickets'),/\busable_dates\b/);
});

test('AC449-read-09 opted-in ticket dates never widen the saved calendar window, even for legacy ticket links',async()=>{
 const event={...row,item_type:'event',starts_on:'2028-02-27',ends_on:'2028-03-05'};
 const calRows=[{...event,calendar_item_id:'mirror',source_event_ticket_id:'uuid'},
  {...event,calendar_item_id:'legacy',link_url:'?source=event-ticket-calendar&eventTicketId=B'}];
 const tickets=[{id:'uuid',status:'active',event_ticket_id:'A',usable_dates:['2028-02-26','2028-03-01','2028-03-06']},
  {id:'other',status:'active',event_ticket_id:'B',usable_dates:['2028-02-29','2028-03-01']},
  {id:'not-listed',status:'active',event_ticket_id:'C',usable_dates:['2028-03-04']}];
 const e=await edge({datesEnabled:true,calRows,tickets});
 const {data}=await (await e.call()).json();
 assert.deepEqual(data.items.map(i=>[i.calendarItemId,i.startsOn,i.endsOn]),
  [['mirror','2028-03-01',''],['legacy','2028-02-29','2028-03-01']]);
 assert.match(e.cols.get('event_tickets'),/\busable_dates\b/);
 assert.equal(e.dbCalls.filter(t=>t==='event_tickets').length,1);
 const partial=await edge({datesEnabled:true,calRows,tickets:[tickets[0]],ticketCount:tickets.length});
 assert.equal((await partial.call()).status,500);
});

test('AC449-read-11 periods and holiday precedence survive day 370 on the grid, details and activity tab',async()=>{
 const dates=Array.from({length:372},(_,i)=>new Date(Date.UTC(2028,0,1+i)).toISOString().slice(0,10));
 const event={...row,calendar_item_id:'long',item_type:'event',starts_on:dates[0],ends_on:dates.at(-1),usable_dates:dates};
 const e=await edge({datesEnabled:true,business:shop449,calRows:[event,row]});
 const periods=async(handler,action,target={})=>(await (await handler.call(action,target)).json()).data.items
    .filter(i=>i.itemType==='event').map(i=>[i.startsOn,i.endsOn]);
 for(const [action,target] of [[a,{}],[d,{date:dates.at(-1)}],[offerRead,{clientType:'event'}]]){
  assert.deepEqual(await periods(e,action,target),[[dates[0],dates.at(-1)]]);
 }
 const last={...event,starts_on:dates.at(-1),usable_dates:[dates.at(-1)]};
 const overlap=await edge({datesEnabled:true,calRows:[event,{...row,starts_on:dates[368],ends_on:dates[370]},
   {...row,starts_on:dates[1],ends_on:dates[369]},row]});
 assert.deepEqual(await periods(overlap,a),[[dates[0],''],[dates.at(-1),'']]);
 const closed=await edge({datesEnabled:true,calRows:[last,{...row,starts_on:dates[0],ends_on:dates.at(-1)}]});
 assert.deepEqual(await periods(closed,d,{date:dates.at(-1)}),[]);
});

test('AC449-read-12 missing tickets never restore a full window or substitute another legacy link',async()=>{
 const event={...row,item_type:'event',starts_on:'2028-02-27',ends_on:'2028-03-05'};
 const calRows=[{...event,source_event_ticket_id:'missing'}, {...event,link_url:'?source=event-ticket-calendar&eventTicketId=absent'},
  {...event,source_event_ticket_id:'removed',link_url:'?source=event-ticket-calendar&eventTicketId=live'}];
 const e=await edge({datesEnabled:true,calRows,tickets:[{id:'other',status:'active',event_ticket_id:'live',usable_dates:['2028-03-02']}]});
 assert.deepEqual((await (await e.call()).json()).data.items,[]);
 assert.equal(e.dbCalls.filter(t=>t==='event_tickets').length,1);
});

test('AC449-read-13 date activation keeps explicitly published fixed and birthday tickets only for their audience',async()=>{
 const fixed='00000000-0000-4000-8000-000000000001';
 const make=(n,attrs={})=>({id:fixed.slice(0,-1)+n,event_ticket_id:'FIX-'+n,status:'active',
  fixed_ticket_template_id:fixed,allowed_tier_keys:['gold'],...attrs});
 const tickets=[make(1),make(2),make(3,{status:'inactive'}),make(4,{deleted_at:'2026-12-02'}),
  make(5,{referral_source_event_ticket_id:fixed}),make(6),make(7,{fixed_ticket_template_id:null,usable_dates:['2026-12-03']})];
 const mirror=(n,attrs={})=>({...row,item_type:'event',calendar_item_id:'CAL-'+n,
  source_event_ticket_id:tickets[n-1].id,link_url:'?source=event-ticket-calendar&eventTicketId=FIX-'+n,...attrs});
 const calRows=[mirror(1,{status:'targeted',audience_type:'birthday_month',audience_month:12}),mirror(2),
  mirror(3),mirror(4),mirror(5),mirror(6,{source_event_ticket_id:null}),mirror(7)];
 for(const [birthday,eligible] of [['12-25',true],['2000-12-25',true],['02-29',false],['',false],[null,false]]){
  const e=await edge({birthday,datesEnabled:true,calRows,tickets});
  for(const action of [a,d]){
   const {data}=await (await e.call(action)).json();
   assert.deepEqual(data.items.map(i=>i.calendarItemId),eligible?['CAL-1','CAL-2','CAL-7']:['CAL-2','CAL-7']);
   assert.ok(data.items.every(i=>!('fixed_ticket_template_id' in i)));
  }
  assert.equal(e.dbCalls.filter(t=>t==='event_tickets').length,2);
 }
 const old=await edge({calRows:calRows.slice(0,2),tickets});
 assert.deepEqual((await (await old.call()).json()).data.items.map(i=>i.calendarItemId),['CAL-1','CAL-2']);
});
