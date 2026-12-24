'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');

const sourceFor = (api) => fs.readFileSync(path.join(__dirname, '../supabase/functions', api, 'index.ts'), 'utf8');
const bookingApi = sourceFor('booking-api');
const groupApi = sourceFor('booking-group-api');
const cancellationApi = sourceFor('booking-cancellation-api');
const date = '2026-12-04';

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function harness(source, start, end, globals = {}) {
  const startAt = source.indexOf(start), endAt = source.indexOf(end, startAt + 1);
  assert.ok(startAt >= 0 && endAt > startAt);
  const ctx = vm.createContext({ApiError, Date, mapDatabaseError: value => value, mapDbError: value => value,
    asText: (text, size) => String(text ?? '').trim().slice(0, size),
    hydrateBookings: (_db, rows) => rows, requireDate: value => value,
    dateValue: value => value, businessContext:()=>({features:{booking:true,frontdesk:false}}), directFrontdeskCancellationEnabled:require('../supabase/functions/_shared/frontdesk-cancellation-mode.mjs').directFrontdeskCancellationEnabled,
    activeMemberBookingQuery:require('../supabase/functions/_shared/member-active-bookings.mjs').activeMemberBookingQuery, ...globals});
  vm.runInContext(stripTypeScriptTypes(source.slice(startAt, endAt)), ctx);
  return ctx;
}

function dbWithRows(rows) {
  const calls = [];
  const db = {
    rpc(name,args){calls.push(['rpc',name,args.p_owner]);assert.equal(name,'booking_companion_friends');return Promise.resolve({data:[],error:null});},
    from(table) {
      calls.push(['from',table]);
      const q = { then(ok, fail) { return Promise.resolve({data: rows,error:null}).then(ok,fail); } };
      for (const method of ['select','eq','lt','order','limit','in','not','is','or']) {
        q[method] = (...args) => {calls.push([method,...args]); return q;};
      }
      return q;
    },
  };
  return {db,calls};
}

test('ordinary date-first bootstrap never reads or hydrates booking history, legacy and linked callers still do', async () => {
  const {displayStoreServiceName}=await import('../supabase/functions/_shared/store-service-name.mjs');
  let hydrated = 0;
  const ctx = harness(bookingApi, 'async function memberBookingRows(', '\nasync function userCreate(', {
    hydrateBookings: (_db, rows) => { hydrated += 1; return rows; },
    displayStoreServiceName, STORE_SERVICE_ID:'00000000-0000-4000-8000-000000000010',
    bookingSettings: () => ({}), activeServices: () => [{id:'service'}], serviceClient: s => s,
    bookingServiceTypeRewards: () => [], bookingServiceTypes: () => [],
    bookingTierPrivileges: () => ({maxOnlineBookingDays:7}), settingsClient: s => s,
    linkedBooking: (_db,id,member) => id ? ({id,member}) : null,
    currentBusinessDate: () => date, taipeiDate: () => date, taipeiMinutes: () => 0,
  });
  const {db,calls} = dbWithRows([{id:'own-history',status:'rejected',adminNote:'private',rejectionReason:'public'}]);
  const member = {id:'authenticated-member'};
  const initial = await ctx.userBootstrap(db, member, {view:'date-first'});
  assert.equal(initial.historyMode,'by-date');
  assert.equal(initial.services[0].id,'service');
  assert.equal(initial.settings.max_advance_days,7);
  assert.equal(initial.settings.storeServiceName,'店內服務');
  assert.equal(initial.bookings.length,0);
  assert.equal(calls.length,0);
  assert.equal(hydrated,0);
  const legacy = await ctx.userBootstrap(db, member, {view:'date-first',bookingId:'linked'});
  assert.equal(legacy.historyMode,undefined);
  assert.equal(legacy.bookings.find(row=>row.id==='linked').member,member.id);
  assert.equal(legacy.bookings.find(row=>row.id==='own-history').adminNote,'');
  assert.equal(hydrated,1);
  assert.equal(calls.filter(q=>q[0]==='from').length,2);
});

test('day details validate the calendar date, use only the authenticated member and redact rejected notes', async () => {
  const ctx = harness(bookingApi,'async function memberBookingRows(','\nasync function userCreate(');
  const {db,calls} = dbWithRows([{status:'rejected',adminNote:'private',rejectionReason:'public'}]);
  const data = await ctx.userDayHistory(db, {id:'real'}, {bookingDate:date,memberId:'wrong'});
  assert.equal(data.historyDate,date);
  assert.equal(data.bookings[0].adminNote,'');
  assert.equal(data.bookings[0].rejectionReason,'public');
  assert.deepEqual(calls.filter(c=>c[0]==='eq'),[['eq','member_id','real'],['eq','booking_date',date]]);
  await assert.rejects(ctx.userDayHistory(db,{id:'real'},{bookingDate:'2026-02-30'}),{code:'INVALID_DATE'});
  const over = dbWithRows(Array(101).fill({}));
  await assert.rejects(ctx.userDayHistory(over.db,{id:'real'},{bookingDate:date}),{code:'BOOKING_HISTORY_RESULT_LIMIT'});
});

test('group and cancellation details stay in the same day/member scope; staged group settings do not query bookings', async () => {
  const {db,calls} = dbWithRows([{id:'scoped-id'}]);
  const groupCtx = harness(groupApi,'async function memberDayHistory(','\nasync function slots(', {
    groupData: (_db,ids) => new Map(Array.from(ids,id=>[id,{partySize:2}])),
    settings: ()=>({}),activeTechs:()=>[],techClient:x=>x,
    ...require('../supabase/functions/_shared/member-booking-technician-policy.mjs'),
  });
  const settings = await groupCtx.memberBootstrap(db,{id:'real'},{view:'date-first'});
  assert.equal(settings.historyMode,'settings-only');
  assert.ok(!calls.some(c=>c[0]==='from'&&c[1]==='bookings'));
  assert.deepEqual(calls.filter(c=>c[0]==='rpc'),[['rpc','booking_companion_friends','real']]);
  calls.length=0;
  const group = await groupCtx.memberDayHistory(db,{id:'real'},{bookingDate:date,memberId:'wrong'});
  assert.equal(group.bookingGroups['scoped-id'].partySize,2);
  assert.deepEqual(calls.filter(c=>c[0]==='rpc'),[['rpc','booking_companion_friends','real']]);
  assert.deepEqual(calls.filter(c=>c[0]==='eq'),[['eq','member_id','real'],['eq','booking_date',date]]);
  calls.length=0;
  await groupCtx.memberDayHistory(db,{id:'real'},{bookingDate:date,activeHistory:true});
  assert.deepEqual(calls.filter(([op])=>['in','or'].includes(op)),[
    ['in','status',['pending','confirmed','no_show']],['or','cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null'],
  ]);
  await assert.rejects(groupCtx.memberDayHistory(db,{id:'real'},{bookingDate:'2026-98-98'}),{code:'INVALID_DATE'});

  const cancelCtx = harness(cancellationApi,'async function memberList(','\nfunction canonicalCancellationError(', {
    cancellationClient:x=>x,businessContext:()=>null,directFrontdeskCancellationEnabled:()=>true,
  });
  calls.length=0;
  const cancellation=await cancelCtx.memberList(db,{id:'real'},{view:'day-history',bookingDate:date,memberId:'wrong'});
  assert.equal(cancellation.cancellationMode,'direct');
  assert.deepEqual(calls.filter(c=>c[0]==='eq'),[['eq','member_id','real'],['eq','booking_date',date]]);
});

test('AC-ACTIVE-001: browser history query limits the authenticated day to pending, confirmed and no-show without open cancellation', async () => {
  const ctx = harness(bookingApi,'async function memberBookingRows(','\nasync function userCreate(');
  const {db,calls}=dbWithRows([{status:'pending'},{status:'confirmed'}]);
  const data=await ctx.userDayHistory(db,{id:'real'},{bookingDate:date,activeHistory:true,memberId:'wrong'});
  assert.equal(data.cancellationMode,'direct');
  assert.deepEqual(calls.filter(([op])=>['eq','in','or'].includes(op)),[
    ['eq','member_id','real'],['eq','booking_date',date],['in','status',['pending','confirmed','no_show']],
    ['or','cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null'],
  ]);
});

test('same already-authorized operations serve all new views', () => {
  assert.match(bookingApi,/const member = await requireJoinedMember\(supabase, identity\);[\s\S]{0,260}body\.view === "day-history"/);
  assert.match(groupApi,/const m=await member\(s,i\);[\s\S]{0,160}body\.view === "day-history"/);
  assert.match(cancellationApi,/const member = await requireMember\(supabase, identity\);[\s\S]{0,140}memberList\(supabase, member, body\)/);
});


test('AC-DIRECT-003: legacy member.request transport only calls the canonical direct cancellation RPC for a verified booking merchant',async()=>{
  const id='authenticated-member',bookingId='selected-booking',expectedUpdatedAt='2026-12-04T00:00:00Z',identity={lineUserId:'actor'};
  let tenant={features:{booking:true,frontdesk:false},module_line:{booking:{frontdesk:{enabled:false}}}};
  const ctx=harness(cancellationApi,'async function memberRequest(','\nasync function route(',{
    businessContext:()=>tenant,requireUuid:value=>value,cancellationClient:x=>x,
    canonicalCancellationError:e=>e,
    audit:()=>assert.fail('canonical transaction owns audit'),
  });
  const writes=[],eq=[];
  let row={id:bookingId,member_id:id,status:'cancelled'};
  const db={rpc(name,args){writes.push({name,args});return Promise.resolve({data:{alreadyCancelled:true},error:null});},
    from(table){assert.equal(table,'bookings');const q={select:()=>q,eq(key,value){eq.push([key,value]);return q;},maybeSingle:async()=>({data:row,error:null})};return q;}};
  const body={bookingId,expectedUpdatedAt,memberId:'different-member',cancellationMode:'approval'};
  for(const frontdesk of [false,true]){
    tenant={features:{booking:true,frontdesk},module_line:{booking:{frontdesk:{enabled:frontdesk}}}};
    const result=await ctx.memberRequest(db,identity,{id},body);
    assert.equal(result.directCancelled,true);
    assert.equal(result.alreadyCancelled,true);
    assert.equal(writes.at(-1).name,'platform_member_direct_cancel_booking');
    assert.equal(writes.at(-1).args.p_member_id,id);
    assert.equal(writes.at(-1).args.p_expected_updated_at,expectedUpdatedAt);
    assert.deepEqual(eq.slice(-2),[['id',bookingId],['member_id',id]]);
  }
  tenant={features:{booking:false}};
  await assert.rejects(ctx.memberRequest(db,identity,{id},body),{code:'FEATURE_DISABLED'});
  assert.equal(writes.length,2);
  tenant={features:{booking:true}};
  row={...row,status:'confirmed'};
  await assert.rejects(ctx.memberRequest(db,identity,{id},body),{code:'API_RESPONSE_UNCERTAIN'});
  assert.equal(writes.length,3);
});


test('restricted member bootstrap exposes only the permitted primary and valid guest onsite mode',async()=>{
  const id='40000000-0000-4000-8000-000000000001', other='40000000-0000-4000-8000-000000000002';
  const {db,calls}=dbWithRows([]);
  let cfg={max_party_size:2,primary_technician_id:id,require_primary_technician:true,allow_member_onsite_general:true,allow_member_onsite_female:false};
  let active=[{id},{id:other}];
  const ctx=harness(groupApi,'async function memberDayHistory(','\nasync function slots(',{
    ...require('../supabase/functions/_shared/member-booking-technician-policy.mjs'),groupData:()=>new Map(),settings:()=>cfg,activeTechs:()=>active,techClient:x=>x,
  });
  const member={id:'real',booking_allowed_technician_ids:[id]};
  let result=await ctx.memberBootstrap(db,member,{view:'date-first'});
  assert.deepEqual(result.technicians,[{id}]);
  assert.equal(result.settings.allowMemberOnsiteGeneral,true);
  assert.equal(result.settings.allowMemberOnsiteFemale,false);
  active=[{id:other}];
  result=await ctx.memberBootstrap(db,member,{view:'date-first'});
  assert.equal(result.settings.allowMemberOnsiteGeneral,false);
  active=[{id},{id:other}];cfg={...cfg,require_primary_technician:false};
  result=await ctx.memberBootstrap(db,member,{view:'date-first'});
  assert.equal(result.settings.allowMemberOnsiteGeneral,false);
  assert.ok(calls.every(c=>c[0]==='rpc'&&c[1]==='booking_companion_friends'&&c[2]==='real'),'staged bootstrap only reads authenticated companion options, not bookings');
  assert.equal(calls.length,3,'one companion read per bootstrap');
});


test('no-show history projection is bounded, scoped, and returns only dates/time with stable pagination',async()=>{
 const ctx=harness(bookingApi,'async function memberBookingRows(','\nasync function userCreate(',{
  taipeiDate:()=>date,requireUuid:value=>{if(!/^[a-f0-9-]{36}$/.test(value)) throw Object.assign(new Error('invalid'),{code:'INVALID_ID'});return value;},localTimestamp:value=>value
 });
 const rows=Array.from({length:51},(_,i)=>({id:'10000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),booking_date:'2026-12-01',start_time:'09:00:00',end_time:'10:00:00',start_at:'2026-12-01T09:00:00',end_at:'2026-12-01T10:00:00',status:'no_show',admin_note:'PRIVATE',member_id:'private'}));
 const {db,calls}=dbWithRows(rows);
 const first=await ctx.userNoShowHistory(db,{id:'own'},{cursor:{date:'2026-12-02',time:'11:00:00',id:'10000000-0000-4000-8000-000000000099'},memberId:'wrong'});
 assert.equal(first.records.length,50);assert.equal(first.more,true);
 assert.deepEqual(JSON.parse(JSON.stringify(first.nextCursor)),{date:'2026-12-01',time:'09:00:00',id:'10000000-0000-4000-8000-000000000050'});
 assert.deepEqual(Object.keys(first.records[0]).sort(),['bookingDate','endAt','endTime','startAt','startTime','status']);
 assert.ok(!JSON.stringify(first).includes('PRIVATE'));
 assert.deepEqual(calls.filter(c=>c[0]==='eq'),[['eq','member_id','own'],['eq','status','no_show']]);
 assert.deepEqual(calls.filter(c=>c[0]==='lt'),[['lt','booking_date',date]]);
 assert.ok(calls.some(c=>c[0]==='or'&&c[1].includes('id.lt.10000000-0000-4000-8000-000000000099')));
 assert.deepEqual(calls.filter(c=>c[0]==='limit'),[['limit',51]]);
 await assert.rejects(ctx.userNoShowHistory(db,{id:'own'},{cursor:{date:'2026-12-01',time:'09:00:00),id.eq.attack',id:'10000000-0000-4000-8000-000000000099'}}),{code:'INVALID_DATE'});
});

test('past no-show day details only fetch confirmed no-show bookings under actual member scope',async()=>{
 const ctx=harness(bookingApi,'async function memberBookingRows(','\nasync function userCreate(',{taipeiDate:()=>date});
 const {db,calls}=dbWithRows([{status:'no_show',adminNote:'private'}]);
 const result=await ctx.userDayHistory(db,{id:'own'},{bookingDate:'2026-12-03',noShowHistoryOnly:true,activeHistory:true,memberId:'wrong'});
 assert.equal(result.bookings[0].adminNote,'');
 assert.ok(calls.some(c=>c[0]==='eq'&&c[1]==='status'&&c[2]==='no_show'));
 assert.ok(calls.some(c=>c[0]==='eq'&&c[1]==='member_id'&&c[2]==='own'));
 await assert.rejects(ctx.userDayHistory(db,{id:'own'},{bookingDate:date,noShowHistoryOnly:true}),{code:'INVALID_DATE'});
});
