const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { runInNewContext } = require('node:vm');
const { setImmediate: nextTurn } = require('node:timers/promises');

const source = readFileSync(join(__dirname, '../supabase/functions/booking-group-slots-api/index.ts'), 'utf8');
const storeId = '00000000-0000-4000-8000-000000000010';
const serviceId = '20000000-0000-4000-8000-000000000001';
const technicianId = '40000000-0000-4000-8000-000000000001';
const settings = { max_party_size: 2, primary_technician_id: technicianId, require_primary_technician: true };
const technicians = [{ id: technicianId, is_active: true }];
const services = [
  { id: storeId, is_active: true, duration_minutes: 10, price_amount: 0 },
  { id: serviceId, is_active: true, duration_minutes: 40, price_amount: 800 },
];
const body = { participants: [{ technicianId, items: [{ serviceId, quantity: 1 }] }] };
class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function normalize(db, useMemberRoster = false, memberOnsiteViolation = () => null, requestBody=body, allowed=null) {
  const context = { STORE_SERVICE_ID: storeId, ApiError, uuid: String, optionalUuid: value => String(value || ''), bookingTechnicianViolation: () => null, memberOnsiteViolation, ...require('../supabase/functions/_shared/member-booking-technician-policy.mjs') };
  const code = source.slice(source.indexOf('async function normalizeGroup('), source.indexOf('async function slots('));
  return runInNewContext(stripTypeScriptTypes(code) + '\nnormalizeGroup', context)(db, requestBody, 'mr', useMemberRoster, allowed);
}

test('slot normalization overlaps settings and active technician reads without changing its quote', async () => {
  const calls = [];
  const settingsRead = deferred(), techniciansRead = deferred();
  const responses = {
    booking_settings: settingsRead.promise, booking_technicians: techniciansRead.promise,
    booking_services: Promise.resolve({ data: services }), booking_service_types: Promise.resolve({ data: [] }),
  };
  const db = { from(table) {
    const query = { select: () => query, eq: () => query, in: () => query, single: () => query,
      then(resolve, reject) { calls.push(table); return responses[table].then(resolve, reject); } };
    return query;
  } };
  const pending = normalize(db);
  try {
    await nextTurn();
    assert.deepEqual(calls, ['booking_settings', 'booking_technicians'], 'independent queries must start before settings responds');
  } finally {
    settingsRead.resolve({ data: settings });
    techniciansRead.resolve({ data: technicians });
    const result = await pending;
    assert.equal(result.totalDurationMinutes, 50);
    assert.equal(result.totalAmount, 800);
    assert.equal(result.participants[0].gender, 'male');
    assert.equal(result.assignments[0].technicianId, technicianId);
  }
});

test('slot tier lookup starts while normalization is pending and keeps authoritative date limits', async () => {
  const calls = [], groupRead = deferred();
  const context = {
    bookingHorizonEnd: require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,
    normalizeGroup: () => { calls.push('normalize'); return groupRead.promise; }, ApiError,
    dateValue: String, taipeiDate: () => '2026-12-03', taipeiMinutes: () => 0,
    currentBusinessDate: () => '2026-12-03', addDays: (_date, days) => days === 0 ? '2026-12-03' : '2026-12-10',
  };
  const start = source.indexOf('async function slots(');
  const end = source.indexOf('async function handleRequest(', start);
  assert.ok(start >= 0 && end > start);
  const code = source.slice(start, end);
  const slots = runInNewContext(stripTypeScriptTypes(code) + '\nslots', context);
  const db = { rpc: async (name, args) => {
    assert.equal(name, 'member_booking_tier_privileges'); assert.equal(args.p_member_id, 'member-1');
    calls.push('tier'); return { data: { maxOnlineBookingDays: 7 } };
  } };
  const pending = slots(db, { id: 'member-1' }, { bookingDate: '2026-12-20' });
  try {
    await nextTurn();
    assert.deepEqual(calls, ['normalize', 'tier'], 'tier RPC must not wait for service normalization');
  } finally {
    groupRead.resolve({ settings, totalDurationMinutes: 50, totalAmount: 800 });
    const result = await pending;
    assert.equal(result.latestBookingDate, '2026-12-10');
    assert.equal(result.slots.length, 0);
  }
});


test('the business slot read rejects a stale suspended technician using one scoped roster projection', async () => {
  const calls = [];
  const db = {
    rpc(name) { calls.push(name); return Promise.resolve({ data: [] }); },
    from(table) {
      assert.equal(table, 'booking_settings');
      return { select: () => ({ eq: () => ({ single: () => {
        calls.push(table);
        return Promise.resolve({ data: settings });
      } }) }) };
    },
  };
  await assert.rejects(normalize(db, true), { code: 'BOOKING_PRIMARY_TECHNICIAN_DISABLED' });
  assert.deepEqual(calls, ['booking_settings','platform_member_booking_active_technicians']);
});

test('the group slot settings projection keeps the merchant toggle optional for legacy schemas', async () => {
  for (const merchant of [false, true]) {
    const selections = [];
    const policyInputs = [];
    const db = {
      ...(merchant ? { businessFeatures: { booking: true } } : {}),
      from(table) {
        const result = { data: {
          booking_settings: merchant ? { ...settings, allow_member_onsite_female: false } : settings,
          booking_technicians: technicians,
          booking_services: services,
          booking_service_types: [],
        }[table] };
        const query = { select(fields) {
          if (table === 'booking_settings') selections.push(fields.split(','));
          return query;
        }, eq: () => query, in: () => query, single: () => query,
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
        return query;
      },
    };
    const result = await normalize(db, false, (_participant, _services, allowOnsite) => {
      policyInputs.push(allowOnsite);
      return null;
    });
    assert.equal(selections.length, 1);
    assert.equal(selections[0].includes('allow_member_onsite_female'), merchant);
    assert.ok(selections[0].includes('technician_hours_enabled'));
    assert.deepEqual(policyInputs, [merchant ? false : undefined]);
    assert.equal(result.assignments[0].technicianId, technicianId);
  }
});


test('group slot normalization accepts enabled anonymous guest but not forged named technician or disabled mode',async()=>{
 const other='40000000-0000-4000-8000-000000000002';
 const policy=require('../supabase/functions/_shared/booking-technician-eligibility.mjs').memberOnsiteViolation;
 let cfg={...settings,allow_member_onsite_general:true,allow_member_onsite_female:false};
 const db={businessFeatures:{booking:true},from(table){
  const result={data:{booking_settings:cfg,booking_technicians:[...technicians,{id:other,is_active:true}],booking_services:services}[table]};
  const query={select:()=>query,eq:()=>query,in:()=>query,single:()=>query,then:(resolve,reject)=>Promise.resolve(result).then(resolve,reject)};
  return query;
 }};
 const guest={technicianId:null,gender:'male',items:[{serviceId,quantity:1}]};
 const pending=second=>normalize(db,false,policy,{participants:[{...body.participants[0],gender:'male'},second]},new Set([technicianId]));
 const result=await pending(guest);
 assert.equal(result.participants[0].technicianId,technicianId);
 assert.equal(result.participants[1].technicianId,null);
 assert.equal(result.assignments.length,1);
 assert.equal(result.activeTechnicians.length,1);
 await assert.rejects(pending({...guest,technicianId:other}),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
 cfg={...cfg,allow_member_onsite_general:false};
 await assert.rejects(pending(guest),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
});

test('member group write normalization applies the same anonymous guest scope as slot normalization',async()=>{
 const groupSource=readFileSync(join(__dirname,'../supabase/functions/booking-group-api/index.ts'),'utf8');
 const code=groupSource.slice(groupSource.indexOf('async function normalizeGroup('),groupSource.indexOf('function assertOriginalBookingOnlineEditable('));
 const other='40000000-0000-4000-8000-000000000002';
 let cfg={...settings,allow_member_onsite_general:true,allow_member_onsite_female:false};
 const context={STORE_SERVICE_ID:storeId,ApiError,uuid:String,optionalUuid:v=>String(v||''),
  memberBookingConfig:()=>cfg,activeTechs:()=>[...technicians,{id:other,is_active:true}],mapDbError:e=>e,
  ...require('../supabase/functions/_shared/member-booking-technician-policy.mjs'),
  ...require('../supabase/functions/_shared/booking-technician-eligibility.mjs')};
 const normalizeWrite=runInNewContext(stripTypeScriptTypes(code)+'\nnormalizeGroup',context);
 const db={from(table){assert.equal(table,'booking_services');const query={select:()=>query,in:()=>query,then:(resolve,reject)=>Promise.resolve({data:services}).then(resolve,reject)};return query;}};
 const first={...body.participants[0],gender:'male'},guest={technicianId:null,gender:'female',items:[{serviceId,quantity:1}]};
 const member={booking_allowed_technician_ids:[technicianId]};
 const submit=participants=>normalizeWrite(db,member,{participants},'mr',true);
 const result=await submit([first,guest]);
 assert.equal(result.participants[1].technicianId,null);
 assert.equal(result.assignments.length,1);
 await assert.rejects(submit([first,{...guest,technicianId:other}]),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
 await assert.rejects(submit([{...first,technicianId:null},{...guest,technicianId:technicianId}]),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
 cfg={...cfg,allow_member_onsite_general:false};
 await assert.rejects(submit([first,guest]),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
});
