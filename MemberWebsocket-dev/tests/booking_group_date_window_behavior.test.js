const { test } = require('node:test');
const assert = require('node:assert/strict');
const { stripTypeScriptTypes } = require('node:module');
const { setImmediate: nextTurn } = require('node:timers/promises');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const hours = require('../supabase/functions/_shared/booking-hours.ts');
const { buildTechnicianAvailability } = require('../supabase/functions/_shared/technician-availability.mjs');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/booking-group-slots-api/index.ts'), 'utf8');
const slotSource = stripTypeScriptTypes(source.slice(
  source.indexOf('async function slots('), source.indexOf('\nDeno.serve(', source.indexOf('async function slots('))
));
const today = '2026-09-24';
const group = {
  settings: {
    min_advance_days: 4, max_advance_days: 33, max_party_size: 2,
    work_start_time: '09:00:00', work_end_time: '10:00:00'
  },
  primaryId: 'primary-technician', assignments: [], totalDurationMinutes: 30, totalAmount: 0
};

function buildSlots(holiday = false, configuredGroup = group) {
  const context = {
    bookingHorizonEnd: require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,
    normalizeGroup: async () => configuredGroup,
    buildTechnicianAvailability,
    TextEncoder, ReadableStream, Response, cors: () => ({}),
    SLOT_INTERVAL: 30,
    dateValue: (value) => String(value),
    uuid: (value) => String(value),
    ApiError: class ApiError extends Error {
      constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
      }
    },
    taipeiDate: () => today,
    taipeiMinutes: () => 0,
    addDays: (date, days) => {
      const value = new Date(date + 'T00:00:00Z');
      value.setUTCDate(value.getUTCDate() + days);
      return value.toISOString().slice(0, 10);
    },
    isActiveBookingHoliday: async () => holiday,
    toMinutes: (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)),
    toTime: (value) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
    workWindow: hours.workWindow,
    slotFitsClosingTime: hours.slotFitsClosingTime,
    currentBusinessDate: hours.currentBusinessDate,
    clockTime: hours.clockTime,
    occupiedRange: hours.occupiedRange,
    overlapsWithBookingBuffer: hours.overlapsWithBookingBuffer,
    occupiedDatePaddingDays: hours.occupiedDatePaddingDays,
    localRange: hours.localRange,
    slotHasPassed: (date, start) => hours.slotHasPassed(date, start, Date.parse('2026-09-24T00:00:00+08:00')),
    timeOnBusinessDate: hours.timeOnBusinessDate,
  };
  const actual=vm.runInNewContext(slotSource + '\nslots', context);
  return (db,member,body,origin)=>{
    const actor=member||{id:'member-1'};
    const client=Object.assign(Object.create(db||{}),{
      async rpc(name,args) {
        if (name === 'member_booking_tier_privileges') {
          assert.deepEqual(Object.entries(args), [['p_member_id', actor.id]]);
          return {data:{maxOnlineBookingDays:0,minOnlineBookingDays:null},error:null};
        }
        assert.equal(name, 'platform_technician_booking_availability');
        assert.ok(db?.rpc, 'tests without an assigned technician must never query staff availability');
        return db.rpc(name, args);
      }
    });
    return actual(client,actor,body,origin);
  };
}

const range = { earliestBookingDate: '2026-09-28', latestBookingDate: '2026-10-27' };

test('group slots return both booking date limits when too early or too far', async () => {
  const slots = buildSlots();
  for (const date of ['2026-09-27', '2026-10-28']) {
    const result = await slots(null, null, { bookingDate: date });
    assert.equal(result.earliestBookingDate, range.earliestBookingDate);
    assert.equal(result.latestBookingDate, range.latestBookingDate);
    assert.equal(result.slots.length, 0);
  }
});

test('group slots retain booking limits for a holiday', async () => {
  const result = await buildSlots(true)(null, null, { bookingDate: '2026-10-01' });
  assert.equal(result.holidayBlocked, true);
  assert.equal(result.earliestBookingDate, range.earliestBookingDate);
  assert.equal(result.latestBookingDate, range.latestBookingDate);
  assert.equal(result.slots.length, 0);
});

test('group slots retain booking limits on a normally available date', async () => {
  const builder = { select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; }, in() { return this; }, like() { return this; },
    then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); } };
  const supabase = { from() { return builder; } };
  const result = await buildSlots()(supabase, null, { bookingDate: '2026-10-01' });
  assert.equal(result.earliestBookingDate, range.earliestBookingDate);
  assert.equal(result.latestBookingDate, range.latestBookingDate);
  assert.ok(result.slots.length > 0);
});


test('progressive slot batches and legacy JSON use identical ordered, overnight availability', async () => {
  const bookingDate = '2026-10-01';
  const configuredGroup = {...group, settings:{...group.settings, require_primary_technician:false,
    work_start_time:'18:00:00',work_end_time:'04:00:00',slot_interval_minutes:30,slot_buffer_minutes:10}};
  let reads = 0;
  const db = {from() {
    ++reads;
    const builder = {select:()=>builder,gte:()=>builder,lte:()=>builder,like:()=>builder,in:()=>builder,
      then(resolve) { return Promise.resolve({data:[{start_at:bookingDate+'T23:00:00+08:00',end_at:bookingDate+'T23:30:00+08:00'}],error:null}).then(resolve); }};
    return builder;
  }};
  const invoke = buildSlots(false,configuredGroup);
  const normal = await invoke(db,null,{bookingDate});
  assert.equal(reads,1);
  const stream = await invoke(db,null,{bookingDate,slotStream:1},null);
  assert.equal(reads,2,'one occupancy read per request, not one per emitted batch');
  assert.match(stream.headers.get('content-type'),/application\/x-ndjson/);
  const frames = (await stream.text()).trim().split('\n').map(JSON.parse);
  const {slots,...summary} = normal;
  const final = frames.pop();
  assert.equal(final.type,'done');
  assert.deepEqual(final.data,JSON.parse(JSON.stringify(summary)));
  assert.ok(frames.length > 1);
  assert.ok(frames.every(frame=>frame.type==='batch'&&frame.slots.length>0&&frame.slots.length<=8));
  assert.deepEqual(frames.flatMap(frame=>frame.slots),JSON.parse(JSON.stringify(slots)));
  assert.equal(slots.find(slot=>slot.startTime==='23:00').available,false);
  assert.ok(slots.some(slot=>slot.startAt.startsWith('2026-10-02')&&slot.available));
});

test('AC-BUF-008: two-day occupancy query catches buffered long-overnight neighbors without changing booking times', async () => {
  const bookingDate = '2026-10-01';
  const settings = {
    ...group.settings, require_primary_technician: false,
    work_start_time: '00:30:00', work_end_time: '00:00:00',
    max_end_overrun_minutes: 1439, slot_interval_minutes: 30,
    slot_buffer_minutes: 120,
  };
  const scenarios = [
    {
      bookedDate: '2026-09-29',
      occupied: { id: 'old-phone', start_at: '2026-09-29T23:30:00+08:00', end_at: '2026-09-30T23:29:00+08:00' },
      duration: 60, startTime: '00:30',
    },
    {
      bookedDate: '2026-10-03',
      occupied: { id: 'next-phone', start_at: '2026-10-03T00:30:00+08:00', end_at: '2026-10-03T01:00:00+08:00' },
      duration: 1439, startTime: '23:30',
    },
  ];

  for (const scenario of scenarios) {
    const queryDates = {};
    const db = { from(table) {
      assert.equal(table, 'bookings', 'optional technician must query only phone occupancy');
      const builder = {
        select() { return this; },
        gte(key, value) { queryDates.first = [key, value]; return this; },
        lte(key, value) { queryDates.last = [key, value]; return this; },
        like() { return this; },
        in() { return this; },
        then(resolve) {
          const matches = queryDates.first[1] <= scenario.bookedDate && scenario.bookedDate <= queryDates.last[1];
          return Promise.resolve({ data: matches ? [scenario.occupied] : [], error: null }).then(resolve);
        },
      };
      return builder;
    } };
    const result = await buildSlots(false, {
      ...group, settings, assignments: [], totalDurationMinutes: scenario.duration,
    })(db, null, { bookingDate });
    assert.deepEqual(queryDates.first, ['booking_date', '2026-09-29']);
    assert.deepEqual(queryDates.last, ['booking_date', '2026-10-03']);
    assert.equal(result.slots.find(slot => slot.startTime === scenario.startTime)?.available, false);
    assert.equal(result.slots.find(slot => slot.startTime === scenario.startTime)?.unavailableReason, 'occupied');
    assert.equal(result.settings.slotBufferMinutes, 120);
  }
});

test('optional onsite booking does not reserve or collide with an unselected primary technician', async () => {
  const optional={...group,settings:{...group.settings,require_primary_technician:false}};
  const builder={select(){return this;},gte(){return this;},lte(){return this;},like(){return this;},in(){return this;},then(resolve){return Promise.resolve({data:[],error:null}).then(resolve);}};
  const supabase={from(table){assert.equal(table,'bookings','only non-technician phone occupancy may be queried');return builder;}};
  const result=await buildSlots(false,optional)(supabase,null,{bookingDate:'2026-10-01'});
  assert.ok(result.slots.length>0);
  assert.ok(result.slots.every(slot=>slot.available));
  assert.equal(result.settings.requirePrimaryTechnician,false);
});

test('AC-007: group member slots grey out telephone reservations even without a technician', async () => {
  const optional={...group,settings:{...group.settings,require_primary_technician:false}};
  const bookingDate='2026-10-01';
  const phone={id:'phone-1',start_at:'2026-10-01T09:30:00+08:00',end_at:'2026-10-01T10:00:00+08:00'};
  const builder={
    select(){return this;},gte(){return this;},lte(){return this;},like(field,value){
      assert.equal(field,'request_id');assert.equal(value,'PHONE-%');return this;},
    in(field,value){assert.equal(field,'status');assert.equal(value.join(','),'pending,confirmed');return this;},
    then(resolve){return Promise.resolve({data:[phone],error:null}).then(resolve);}
  };
  const result=await buildSlots(false,optional)({from(table){assert.equal(table,'bookings');return builder;}},null,{bookingDate});
  assert.equal(result.slots.find(slot=>slot.startTime==='09:00').available,true);
  assert.equal(result.slots.find(slot=>slot.startTime==='09:30').available,false);
  assert.equal(result.slots.find(slot=>slot.startTime==='09:30').unavailableReason,'occupied');
});

test('overnight slots carry the prior business date and reject midnight overlap', async () => {
  const bookingDate = '2026-09-30';
  const overnight = { ...group, settings: { ...group.settings, work_start_time: '14:00:00', work_end_time: '02:00:00', slot_interval_minutes: 15 } };
  const occupied = { id: 'another-booking', start_at: '2026-10-01T00:15:00', end_at: '2026-10-01T01:15:00' };
  const builder = { select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; }, in() { return this; }, like() { return this; },
    then(resolve) { return Promise.resolve({ data: [occupied], error: null }).then(resolve); } };
  const result = await buildSlots(false, overnight)({ from() { return builder; } }, null, { bookingDate });
  const midnight = result.slots.find((slot) => slot.startTime === '00:30');
  assert.equal(midnight.startAt, '2026-10-01T00:30:00+08:00');
  assert.equal(midnight.endAt, '2026-10-01T01:00:00+08:00');
  assert.equal(midnight.available, false);
  assert.equal(result.slots.find((slot) => slot.startTime === '01:30').available, true);
  assert.equal(result.slots.some((slot) => slot.startTime === '01:45'), false);
});

const assignedGroup = {
  ...group,
  settings: { ...group.settings, work_end_time: '11:30:00' },
  assignments: [{ technicianId: group.primaryId, durationMinutes: 30 }],
};
const bookingDate = '2026-10-01';
const member = { id: 'member-1' };
const readKinds = ['legacy', 'phone', 'participant', 'availability'];

function occupancyDatabase(results = {}) {
  const requests = [];
  return { requests,
    rpc(name, args) {
      assert.equal(name, 'platform_technician_booking_availability');
      requests.push({ kind: 'availability', filters: Object.entries(args).map(([key, value]) =>
        [key, Array.isArray(value) ? Array.from(value) : value]) });
      return Promise.resolve(results.availability ?? { data: { schedules: [], vacations: [] }, error: null });
    },
    from(table) {
      const filters = [];
      let kind = table === 'booking_participant_reservations' ? 'participant' : 'legacy';
      const query = {
        select() { return this; },
        eq(field, value) { filters.push([field, value]); return this; },
        gte(field, value) { filters.push([field, value]); return this; },
        lte(field, value) { filters.push([field, value]); return this; },
        in(field, value) { filters.push([field, Array.from(value)]); return this; },
        like(field, value) { kind = 'phone'; filters.push([field, value]); return this; },
        maybeSingle() { kind = 'edit'; return this; },
        then(resolve, reject) {
          requests.push({ kind, filters });
          return Promise.resolve(results[kind] ?? { data: [], error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function occupiedAt(id, start, end, extra = {}) {
  return { id, start_at: `${bookingDate}T${start}:00+08:00`, end_at: `${bookingDate}T${end}:00+08:00`, ...extra };
}

test('AC-001: group availability starts all independent occupancy reads before any can finish', async () => {
  const pending = Object.fromEntries(readKinds.map((kind) => [kind, Promise.withResolvers()]));
  const db = occupancyDatabase(Object.fromEntries(readKinds.map((kind) => [kind, pending[kind].promise])));
  let responded = false;
  const operation = buildSlots(false, assignedGroup)(db, member, { bookingDate }).then((result) => {
    responded = true;
    return result;
  });
  await nextTurn();
  const startedBeforeAnyResponse = db.requests.map(({ kind }) => kind).sort();
  pending.phone.resolve({ data: [occupiedAt('phone', '09:30', '10:00')], error: null });
  pending.participant.resolve({ data: [], error: null });
  pending.legacy.resolve({ data: [], error: null });
  await nextTurn();
  const respondedBeforeLastRead = responded;
  pending.availability.resolve({ data: { schedules: [], vacations: [] }, error: null });
  const result = await operation;

  assert.deepEqual(startedBeforeAnyResponse, [...readKinds].sort());
  assert.equal(respondedBeforeLastRead, false);
  assert.equal(db.requests.length, 4);
  assert.equal(result.slots.find((slot) => slot.startTime === '09:30').available, false);
});

test('AC-002: group availability preserves each occupancy filter and excludes only the owned edit', async () => {
  const bookingId = 'edit-booking';
  const db = occupancyDatabase({
    edit: { data: { id: bookingId, status: 'confirmed' }, error: null },
    legacy: { data: [occupiedAt('legacy', '09:00', '09:30'), occupiedAt(bookingId, '10:30', '11:00')], error: null },
    phone: { data: [occupiedAt('phone', '09:30', '10:00')], error: null },
    participant: { data: [
      occupiedAt('reservation', '10:00', '10:30', { booking_id: 'other-booking', technician_id: group.primaryId }),
      occupiedAt('edited-reservation', '10:30', '11:00', { booking_id: bookingId, technician_id: group.primaryId }),
    ], error: null },
  });
  const result = await buildSlots(false, assignedGroup)(db, member, { bookingDate, bookingId });
  assert.deepEqual(db.requests[0], { kind: 'edit', filters: [['id', bookingId], ['member_id', member.id]] });
  const dateFilters = [['booking_date', '2026-09-30'], ['booking_date', '2026-10-02']];
  const activeStatus = ['status', ['pending', 'confirmed']];
  for (const { kind, filters } of db.requests.slice(1)) {
    switch (kind) {
      case 'legacy': assert.deepEqual(filters, [...dateFilters, ['technician_id', [group.primaryId]], ['party_size', 1], activeStatus]); break;
      case 'phone': assert.deepEqual(filters, [...dateFilters, ['request_id', 'PHONE-%'], activeStatus]); break;
      case 'participant': assert.deepEqual(filters, [...dateFilters, ['is_active', true], ['technician_id', [group.primaryId]]]); break;
      case 'availability': assert.deepEqual(filters, [['p_technician_ids', [group.primaryId]], ['p_date', bookingDate]]); break;
      default: assert.fail(`Unexpected query: ${kind}`);
    }
  }
  assert.deepEqual(Array.from(result.slots, (slot) => [slot.startTime, slot.available, slot.unavailableReason]), [
    ['09:00', false, 'occupied'], ['09:30', false, 'occupied'], ['10:00', false, 'occupied'],
    ['10:30', true, null], ['11:00', true, null],
  ]);
});

test('AC-002: onsite arrangements without a selected technician only query phone occupancy', async () => {
  const onsite = { ...group, settings: { ...group.settings, require_primary_technician: false } };
  const db = occupancyDatabase();
  await buildSlots(false, onsite)(db, member, { bookingDate });
  assert.deepEqual(db.requests.map(({ kind }) => kind), ['phone']);
});

test('AC-003: group availability waits for edit ownership and rejects inaccessible or closed edits', async () => {
  for (const data of [null, { status: 'cancelled' }]) {
    const edit = Promise.withResolvers();
    const db = occupancyDatabase({ edit: edit.promise });
    const operation = buildSlots(false, assignedGroup)(db, member, { bookingDate, bookingId: 'uneditable' });
    await nextTurn();
    const startedBeforeAuthorization = db.requests.map(({ kind }) => kind);
    edit.resolve({ data, error: null });
    await assert.rejects(operation, { status: 409, code: 'BOOKING_NOT_EDITABLE' });
    assert.deepEqual(startedBeforeAuthorization, ['edit']);
    assert.equal(db.requests.length, 1);
  }
});

test('AC-003: each occupancy lookup failure preserves the database error and blocks the result', async () => {
  for (const [kind, message] of [
    ['legacy', '無法讀取活動專屬技師時段。'],
    ['phone', '無法確認電話預約佔用時段。'],
    ['participant', '無法讀取技師預約時段。'],
  ]) {
    const db = occupancyDatabase({ [kind]: { data: null, error: { message: 'database unavailable' } } });
    await assert.rejects(buildSlots(false, assignedGroup)(db, member, { bookingDate }), { status: 500, code: 'DATABASE_ERROR', message });
  }
});

test('technician shift and leave use only assigned profiles and agree in legacy JSON and NDJSON', async () => {
  const schedule = { technicianId: group.primaryId, workStartTime: '09:30', workEndTime: '11:00' };
  const unrelatedLeave = { technicianId: 'different-technician', startDate: bookingDate, endDate: bookingDate };
  const db = occupancyDatabase({
    availability: { data: { schedules: [schedule], vacations: [unrelatedLeave] }, error: null },
  });
  const invoke = buildSlots(false, assignedGroup);
  const json = await invoke(db, member, { bookingDate });
  const stream = await invoke(db, member, { bookingDate, slotStream: 1 }, null);
  const frames = (await stream.text()).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    frames.filter(frame => frame.type === 'batch').flatMap(frame => frame.slots),
    JSON.parse(JSON.stringify(json.slots)),
  );
  assert.deepEqual(Array.from(json.slots, slot => [slot.startTime, slot.available, slot.unavailableReason]), [
    ['09:00', false, 'technician_unavailable'], ['09:30', true, null],
    ['10:00', true, null], ['10:30', true, null], ['11:00', false, 'technician_unavailable'],
  ]);
  assert.deepEqual(db.requests.filter(read => read.kind === 'availability').map(read => read.filters),
    Array.from({ length: 2 }, () => [['p_technician_ids', [group.primaryId]], ['p_date', bookingDate]]));
  const closed = occupancyDatabase({
    availability: { data: { schedules: [schedule], vacations: [{...unrelatedLeave, technicianId: group.primaryId}] }, error: null },
  });
  const onLeave = await invoke(closed, member, { bookingDate });
  assert.ok(onLeave.slots.length > 0 && onLeave.slots.every(slot =>
    !slot.available && slot.unavailableReason === 'technician_unavailable'));
});

test('a group slot starts only when every selected technician can complete their own service', async () => {
  const second='second-tech';
  const team={...assignedGroup,assignments:[
    {technicianId:group.primaryId,durationMinutes:30},
    {technicianId:second,durationMinutes:45},
  ]};
  const db=occupancyDatabase({availability:{data:{
    schedules:[
      {technicianId:group.primaryId,workStartTime:'09:00',workEndTime:'11:00'},
      {technicianId:second,workStartTime:'10:00',workEndTime:'12:00'},
    ],vacations:[],
  },error:null}});
  const result=await buildSlots(false,team)(db,member,{bookingDate});
  assert.deepEqual(Array.from(result.slots,slot=>[slot.startTime,slot.available]),[
    ['09:00',false],['09:30',false],['10:00',true],['10:30',true],['11:00',false],
  ]);
  assert.deepEqual(db.requests.find(read=>read.kind==='availability').filters,
    [['p_technician_ids',[group.primaryId,second]],['p_date',bookingDate]]);
});

test('a failed technician availability read never yields slots, including a partial stream', async () => {
  for (const slotStream of [0, 1]) {
    const db = occupancyDatabase({ availability: { data: null, error: { message: 'database unavailable' } } });
    await assert.rejects(buildSlots(false, assignedGroup)(db, member, { bookingDate, slotStream }, null), {
      status: 503, code: 'TECHNICIAN_AVAILABILITY_UNAVAILABLE',
      message: '暫時無法確認技師上班及休假時間，請稍後重試。',
    });
  }
});

test('the holiday database query checks only active overlaps and returns at most one small row', async () => {
  const first = source.indexOf('async function isActiveBookingHoliday(');
  const last = source.indexOf('async function normalizeGroup(', first);
  const helper = fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/booking-holiday.mjs'), 'utf8').replace('export function', 'function');
  const lookup = vm.runInNewContext(helper + '\n' + stripTypeScriptTypes(source.slice(first,last)) + '\nisActiveBookingHoliday', {
    ApiError: class ApiError extends Error {
      constructor(status,code,message){super(message);this.status=status;this.code=code;}
    },
  });
  const date = '2026-10-01';
  const sample = [
    ...Array.from({length:1200},()=>({id:'expired',item_type:'holiday',status:'active',starts_on:'2026-01-01',ends_on:'2026-01-01'})),
    { id:'current',item_type:'holiday',status:'active',starts_on:'2026-09-30',ends_on:'2026-10-02' },
  ];
  const makeDb = (rows) => {
    let filtered = [...rows];
    const evidence = {};
    const query = {
      select(columns) { evidence.columns = columns; return query; },
      eq(field, value) {filtered = filtered.filter(r=>r[field]===value);return query;},
      lte(field,value) {filtered = filtered.filter(r=>r[field]<=value);return query;},
      or(clause) {
        assert.equal(clause,`ends_on.gte.${date},and(ends_on.is.null,starts_on.eq.${date})`);
        filtered=filtered.filter(row=>row.ends_on ? row.ends_on>=date : row.starts_on===date);
        return query;
      },
      limit(n) {evidence.limit = n; filtered=filtered.slice(0,n); return query;},
      async then(ok,fail) {
        // Simulate PostgREST's maximum row response before the date-side filter.
        return Promise.resolve({data:filtered.slice(0,1000),error:null}).then(ok,fail);
      },
    };
    return {evidence, from(table){assert.equal(table,'calendar_items');return query;}};
  };
  const active = makeDb(sample);
  assert.equal(await lookup(active,date), true);
  assert.deepEqual(active.evidence,{columns:'id',limit:1});
  assert.equal(await lookup(makeDb(sample.slice(0,-1)),date), false);
  assert.equal(await lookup(makeDb([{...sample.at(-1),starts_on:date,ends_on:null}]),date), true);
  assert.equal(await lookup(makeDb([{...sample.at(-1),ends_on:null}]),date), false);
  assert.equal(await lookup(makeDb([{...sample.at(-1),status:'draft'}]),date), false);
});


test('every availability surface reuses the bounded holiday filter', () => {
  for (const route of ['booking-api','booking-group-api','booking-group-slots-api']) {
    const text=fs.readFileSync(path.join(__dirname,'../supabase/functions',route,'index.ts'),'utf8');
    assert.match(text,/readActiveBookingHoliday.+booking-holiday\.mjs/);
    assert.match(text,/isActiveBookingHoliday[\s\S]{0,180}await readActiveBookingHoliday\(/);
  }
  const settings = /const settingsFields = "([^"]+)"/.exec(source)?.[1]?.split(',');
  assert.match(source, /businessFeatures\s*\? settingsQuery\.select\(`\$\{settingsFields\},allow_member_onsite_female,allow_member_onsite_general` as const\)/);
  assert.match(source, /: settingsQuery\.select\(settingsFields\)/);
  settings.push("allow_member_onsite_female","allow_member_onsite_general");
  const actualFields = [...new Set(Array.from(source.matchAll(/\bsettings\.([a-z_]+)/g), value=>value[1]))].sort();
  assert.deepEqual([...settings].sort(),actualFields);
});

test('group slots reject a date beyond configured calendar month even if day limit allows it', async () => {
  const cfg={...group,settings:{...group.settings,min_advance_days:0,max_advance_days:90,max_advance_months:1}};
  const result=await buildSlots(false,cfg)(null,null,{bookingDate:'2026-11-01'});
  assert.equal(result.latestBookingDate,'2026-10-31');
  assert.equal(result.slots.length,0);
});
