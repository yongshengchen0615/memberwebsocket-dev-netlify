const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { localTimestamp } = require('../supabase/functions/_shared/booking-hours.ts');
const { directFrontdeskCancellationEnabled } = require('../supabase/functions/_shared/frontdesk-cancellation-mode.mjs');
const { verifiedFrontdeskReplacements } = require('../supabase/functions/_shared/admin-booking-day-copy.ts');
let frontdeskMode = false, bookingMode = true, hasBusiness = false;

const source = fs.readFileSync(require('node:path').join(__dirname, '../supabase/functions/booking-api/index.ts'), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/^export default .+;$/gm, '');

const fixtureIdentity = { lineUserId: 'fixture-user', displayName: 'Fixture' };
const requireActiveAdminContract = async ({ supabase, identity, createError }) => {
  const result = await supabase.from('admins').select('*').eq('line_user_id', identity.lineUserId).maybeSingle();
  if (result.error) throw createError(500, 'DATABASE_ERROR', 'admin lookup failed');
  if (!result.data || result.data.role !== 'admin' || result.data.status !== 'active') {
    throw createError(403, 'ADMIN_PENDING', 'admin authorization required');
  }
  return result.data;
};
const verifyLineIdTokenContract = async ({ idToken, createError }) => {
  if (!idToken) throw createError(401, 'AUTH_REQUIRED', 'login required');
  return fixtureIdentity;
};
const context = vm.createContext({
  Deno: { serve() {}, env: { get() { return ''; } } },
  Date, Intl, Set, Map, console, crypto: require('node:crypto').webcrypto, TextEncoder,
  requireActiveAdminContract, verifyLineIdTokenContract, localTimestamp,
  hasCurrentTermsConsent: async () => true,
  businessContext: () => hasBusiness || frontdeskMode ? {
    features: { booking: bookingMode, frontdesk: frontdeskMode },
    module_line: { booking: { frontdesk: { enabled: frontdeskMode } } },
  } : null,
  directFrontdeskCancellationEnabled, verifiedFrontdeskReplacements,
});
vm.runInContext(stripTypeScriptTypes(source), context);

const id = '10000000-0000-4000-8000-000000000001';
const version = '2026-09-11T00:00:00.000Z';
const identity = fixtureIdentity;

function db(booking, admin = { role: 'admin', status: 'active', display_name: 'Fixture' }) {
  const writes = [];
  const rpcs = [];
  return { writes, rpcs, rpc(name, args) {
    rpcs.push({ name, args });
    return Promise.resolve({ data: { alreadyRequested: false }, error: null });
  }, from(table) {
    const result = {
      data: table === 'bookings' ? booking
        : table === 'admins' ? admin
        : table === 'members' ? { id, membership_status: 'active', status: 'active' }
        : [],
      error: null,
    };
    const q = {
      then(resolve) { return Promise.resolve(result).then(resolve); },
      update(patch) { writes.push({ table, patch }); result.data = { ...booking, ...patch }; return q; },
      insert() { return q; },
    };
    for (const key of ['select', 'eq', 'in', 'order', 'limit', 'gte']) q[key] = () => q;
    q.single = q.maybeSingle = async () => result;
    return q;
  } };
}

const booking = {
  id,
  status: 'confirmed',
  updated_at: version,
  booking_date: '2020-01-01',
  start_time: '09:00:00',
  end_time: '10:00:00',
};

test('generic booking status endpoint cannot bypass canonical completion settlement', async () => {
  const client = db(booking);
  await assert.rejects(
    context.adminStatusUpdate(client, identity, {
      bookingId: id,
      status: 'completed',
      expectedUpdatedAt: version,
    }),
    { code: 'BOOKING_COMPLETION_CANONICAL_REQUIRED' },
  );
  assert.equal(client.writes.length, 0);
});

test('pending booking can still be confirmed with actor and timestamp attribution', async () => {
  const client = db({ ...booking, status: 'pending' });
  const result = await context.adminStatusUpdate(client, identity, {
    bookingId: id,
    status: 'confirmed',
    expectedUpdatedAt: version,
  });
  assert.equal(result.booking.status, 'confirmed');
  assert.equal(client.writes[0].patch.confirmed_by, identity.lineUserId);
  assert.ok(client.writes[0].patch.confirmed_at);
});

test('stale confirmation cannot confirm a rescheduled pending appointment', async () => {
  const client = db({ ...booking, status: 'pending', updated_at: '2026-09-11T01:00:00.000Z' });
  await assert.rejects(
    context.adminStatusUpdate(client, identity, {
      bookingId: id,
      status: 'confirmed',
      expectedUpdatedAt: version,
    }),
    { code: 'BOOKING_CONFLICT' },
  );
  assert.equal(client.writes.length, 0);
});

test('pending cancellation blocks generic admin lifecycle changes', async () => {
  const client = db({
    ...booking,
    cancellation_requested_at: '2026-09-18T00:00:00.000Z',
    cancellation_reviewed_at: null,
  });
  await assert.rejects(
    context.adminStatusUpdate(client, identity, {
      bookingId: id,
      status: 'cancelled',
      expectedUpdatedAt: version,
    }),
    { code: 'BOOKING_CANCELLATION_PENDING' },
  );
  assert.equal(client.writes.length, 0);
});

test('AC-002: member cancels immediately even when frontdesk is disabled, using the canonical scoped RPC', async () => {
  const future = {...booking, booking_date:'2099-01-01',status:'cancelled'};
  const client = db(future);
  hasBusiness=true;
  try {
    const result = await context.userCancel(client, identity, { id }, { bookingId: id, expectedUpdatedAt:version });
    assert.equal(result.directCancelled, true);
    assert.equal(result.booking.status, 'cancelled');
    assert.equal(client.writes.length, 0);
    assert.equal(client.rpcs.length, 1);
    assert.equal(client.rpcs[0].name, 'platform_member_direct_cancel_booking');
    assert.equal(client.rpcs[0].args.p_booking_id, id);
    assert.equal(client.rpcs[0].args.p_member_id, id);
    assert.equal(client.rpcs[0].args.p_actor, identity.lineUserId);
    assert.equal(client.rpcs[0].args.p_expected_updated_at,version);
  } finally {hasBusiness=false;}
});

test('member cancellation does not fall back to legacy approval when booking grant or tenant is unavailable', async () => {
  const client=db(booking);
  hasBusiness=true;bookingMode=false;
  try {
    await assert.rejects(context.userCancel(client,identity,{id},{bookingId:id}),{code:'FEATURE_DISABLED'});
    assert.equal(client.rpcs.length,0);
  } finally {hasBusiness=false;bookingMode=true;}
  await assert.rejects(context.userCancel(client,identity,{id},{bookingId:id}),{code:'FEATURE_DISABLED'});
  assert.equal(client.rpcs.length,0);
});

test('AC-002: enabled frontdesk uses immediate cancellation RPC while preserving member identity', async () => {
  const future = { ...booking, booking_date: '2099-01-01',status:'cancelled' };
  const client = db(future);
  frontdeskMode = true;
  try {
    const result = await context.userCancel(client, identity, { id }, { bookingId: id, expectedUpdatedAt: version });
    assert.equal(result.directCancelled, true);
    assert.equal(client.rpcs.length, 1);
    assert.equal(client.rpcs[0].name, 'platform_member_direct_cancel_booking');
    assert.equal(client.rpcs[0].args.p_member_id, id);
    assert.equal(client.rpcs[0].args.p_actor, identity.lineUserId);
    assert.equal(client.rpcs[0].args.p_expected_updated_at, version);
  } finally { frontdeskMode = false; }
});

test('member direct cancellation never reports success if the committed status cannot be confirmed',async()=>{
  const client=db(booking);
  hasBusiness=true;
  try {
    await assert.rejects(context.userCancel(client,identity,{id},{bookingId:id}),{code:'API_RESPONSE_UNCERTAIN'});
    assert.equal(client.rpcs.length,1);
    assert.equal(client.rpcs[0].name,'platform_member_direct_cancel_booking');
  } finally {hasBusiness=false;}
});

test('member cannot reach admin status action', async () => {
  await assert.rejects(
    context.route(db(booking), identity, 'member', 'admin.booking.status.update', {}),
    { code: 'ACTION_NOT_FOUND' },
  );
});

test('inactive administrator cannot reach admin booking actions', async () => {
  const client = db(booking, { role: 'admin', status: 'pending' });
  await assert.rejects(
    context.route(client, identity, 'admin', 'admin.booking.status.update', {}),
    { code: 'ADMIN_PENDING' },
  );
  assert.equal(client.writes.length, 0);
});

test('missing login token is rejected by the shared identity contract', async () => {
  await assert.rejects(context.verifyLineIdToken('', 'member'), { code: 'AUTH_REQUIRED' });
});

test('edit rejects missing version before database mutation', async () => {
  const client = db(booking);
  await assert.rejects(context.userUpdate(client, identity, { id }, { bookingId: id }), { code: 'INVALID_INPUT' });
  assert.equal(client.writes.length, 0);
});
