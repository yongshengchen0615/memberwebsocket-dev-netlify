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
 const calls=[];
 const implementation=vm.runInNewContext(stripTypeScriptTypes('async function calendar(supabase,identity,action,body) {\n'+s.slice(begin,end)+'}\ncalendar'),{
  requireJoinedMember(_db,id){calls.push('authorize');assert.equal(id.lineUserId,profile.lineUserId);if(denied)throw Object.assign(Error('terms required'),{code:'TERMS_RECONSENT_REQUIRED'});return {id:'fixture-member'};},
  profileFor(){calls.push('profile');return profile;},calendarItems(){calls.push('items');return [{itemType:'holiday',startsOn:'2026-12-03'}];},
  loadVisibilityPolicy(){calls.push('policy');return 'eligible_only';},tierVisibility:()=>({visible:true}),asText:v=>String(v||''),
 });
 return {calls,run:(action,body)=>implementation({},profile,action,body)};
}
async function edge({deny=false,holdCalendar=false}={}){
 let run,release;const dbCalls=[],upstream=[],cols=new Map();
 const pending=new Promise(r=>{release=r;});
 const db={from(table){
  dbCalls.push(table);
  const api={select(x){cols.set(table,x);return api;},in(){return api;},eq(){return api;},order(){return api;},is(){return api;},
   then(resolve,reject){return (async()=>{if(holdCalendar&&table==='calendar_items')await pending;return {data:table==='calendar_items'?[row]:[],error:null};})().then(resolve,reject);}};
  return api;
 }};
 const {AUTO_ACCENT,offerAccentMode,offerTierStyleKey,resolveOfferAccent}=await import('../supabase/functions/_shared/offer-accent.mjs');
 const ctx={URL,Date,Response,TextEncoder,console,AUTO_ACCENT,offerAccentMode,offerTierStyleKey,resolveOfferAccent,
  tierVisibility:()=>({visible:true,tierEligible:true}),businessContext:()=>null,
  businessEnv:key=>({SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic-server-only'})[key]||'',
  serveBusiness(_name,fn){run=fn;},createClient(){return db;},
  loadVisibilityPolicy(){dbCalls.push('policy');return 'eligible_only';},
  fetch:async(url,opts)=>{
   assert.equal(url,'https://fixture.supabase.co/functions/v1/api');
   upstream.push(JSON.parse(opts.body));
   return deny?Response.json({ok:false,status:403,error:{code:'TERMS_RECONSENT_REQUIRED'}},{status:403})
    :Response.json({ok:true,data:{profile,items:[{title:'Old upstream list must be discarded'}]}});
  }};
 vm.runInNewContext(stripTypeScriptTypes(source('member-calendar-api/index.ts').replace(/^import .*\n/gm,'')),ctx);
 return {release,dbCalls,upstream,cols,call:(action=a,extra={})=>run(new Request('https://fixture.invalid',{
  method:'POST',body:JSON.stringify({action,clientType:'calendar',business:'fixture-shop',idToken:'synthetic',browserKey:'synthetic-key',date:'2026-12-03',...extra}),
 }))};
}
const flags={view:'member-profile-only'};
test('calendar core profile view keeps membership and terms gate but avoids duplicate item and policy lookups',async()=>{
 const optimized=coreSlice();
 const v=await optimized.run(a,flags);
 assert.deepEqual(optimized.calls,['authorize','profile']);
 assert.equal(v.profile,profile);
 assert.equal(v.items,undefined);
 const legacy=coreSlice();
 const full=await legacy.run(a,{});
 assert.equal(full.items.length,1);
 assert.deepEqual(legacy.calls,['authorize','profile','items','policy']);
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
