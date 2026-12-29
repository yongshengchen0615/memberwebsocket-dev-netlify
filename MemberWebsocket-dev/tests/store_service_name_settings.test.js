'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const input = import('../supabase/functions/_shared/native-booking-settings.mjs');

const options = {
 record: value => value !== null && typeof value === 'object' && !Array.isArray(value),
 nativeDate: value => typeof value === 'string' && Number.isFinite(Date.parse(value)),
 uuid: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
};
const settings = {
 action: 'admin.booking.settings.save', expectedUpdatedAt: '2026-12-10T00:00:00Z',
 slotIntervalMinutes: 30, minAdvanceDays: 0, maxAdvanceDays: 30, pendingBookingLimit: 2,
 storeServiceMinutes: 10, phoneBookingNumber: '', snapshotLocationRequired: false, snapshotLocations: [],
};
const read = async extra => (await input).nativeBookingInput({...settings,...extra}, options);

test('AC-STORE-NAME-001: existing shared settings accepts one trimmed label without changing times', async () => {
 const out = await read({storeServiceName: '  到店暖身 ♨  '});
 assert.equal(out.storeServiceName,'到店暖身 ♨');
 assert.equal(out.storeServiceMinutes,10);
 assert.equal(out.pendingBookingLimit,2);
});
test('AC-STORE-NAME-002: explicit empty label resets to the default; an old client omits the change', async () => {
 assert.equal((await read({storeServiceName:'  '})).storeServiceName,'店內服務');
 assert.equal(Object.hasOwn(await read({}),'storeServiceName'),false);
});
test('AC-STORE-NAME-003: the label contract rejects control characters, long values and non-string payloads', async () => {
 for (const storeServiceName of ['\n到店', '到店\n暖身', '到店\t暖身', '到店\u2028暖身', 'a'.repeat(61), 1, null, ['到店']]) {
  await assert.rejects(read({storeServiceName}), error => error?.code==='PLATFORM_INVALID_INPUT');
 }
 assert.equal((await read({storeServiceName:'😀'.repeat(60)})).storeServiceName,'😀'.repeat(60));
});
test('calendar month horizon distinguishes omitted, null, zero, and invalid values', async () => {
 assert.equal(Object.hasOwn(await read({}),'maxAdvanceMonths'),false);
 for(const maxAdvanceMonths of [null,0,1,12])
  assert.equal((await read({maxAdvanceMonths})).maxAdvanceMonths,maxAdvanceMonths);
 for(const maxAdvanceMonths of [-1,13,1.5,'1',true,{},[]])
  await assert.rejects(read({maxAdvanceMonths}),error=>error?.code==='PLATFORM_INVALID_INPUT');
});

test('optional reservation copy URL setting accepts only a boolean and preserves omitted old-client value', async () => {
 assert.equal(Object.hasOwn(await read({}),'appendFrontdeskCopyLink'),false);
 for (const appendFrontdeskCopyLink of [true,false])
  assert.equal((await read({appendFrontdeskCopyLink})).appendFrontdeskCopyLink,appendFrontdeskCopyLink);
 for (const appendFrontdeskCopyLink of [null,0,1,'true','false',{},[]])
  await assert.rejects(read({appendFrontdeskCopyLink}),error=>error?.code==='PLATFORM_INVALID_INPUT');
});

test('AC505-R01: root resource writes retain explicit ordered choices, distinguish omitted and clear, and reject bad lists', async () => {
 const first='af46b826-37da-44b0-9687-723a602d5295',second='9a15141c-b7df-4082-be23-12ec8f149e46';
 const save=extra=>read({action:'admin.booking.resources.settings.save',maxPartySize:2,primaryTechnicianId:first,...extra});
 const selected=await save({primaryTechnicianIds:[first,second],requirePrimaryTechnician:false,allowMemberOnsiteFemale:true});
 assert.deepEqual(selected.primaryTechnicianIds,[first,second]);
 assert.equal(selected.requirePrimaryTechnician,true);
 assert.equal(selected.allowMemberOnsiteFemale,true);
 assert.equal(Object.hasOwn(await save({}),'primaryTechnicianIds'),false);
 const cleared=await save({primaryTechnicianIds:[],primaryTechnicianId:'',requirePrimaryTechnician:true});
 assert.deepEqual(cleared.primaryTechnicianIds,[]);
 assert.equal(cleared.requirePrimaryTechnician,false);
 for(const primaryTechnicianIds of [null,{},first,[],[second,first],[first,first.toUpperCase()],[first,''],[first,[second]],[first,null],
  [first,...Array.from({length:500},()=>crypto.randomUUID())]]) {
  await assert.rejects(save({primaryTechnicianIds}),error=>error?.code==='PLATFORM_INVALID_INPUT');
 }
});
