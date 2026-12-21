const { test } = require('node:test');
const assert = require('node:assert/strict');

test('root completion uses the selected admin workbench, not merchant login or a caller identity', async () => {
  const { createPlatformHandler } = await import('../supabase/functions/_shared/platform-handler.mjs');
  const origin = 'https://fixture.test', business = 'sample-shop';
  const bookingId = '70000000-0000-4000-8000-000000000041';
  const expectedUpdatedAt = '2026-12-20T06:10:01.123456+00:00', workbenchSession = 'f'.repeat(64);
  const writes = [], limits = [];
  let active = true, enabled = true, settingsOnly = false;
  const handler = createPlatformHandler({
    allowedOrigins: new Set([origin]),
    verifyIdentity: () => assert.fail('do not substitute merchant LINE identity'),
    db: { async rpc(name, args) {
      if (name === 'platform_root_merchant_workbench_session') {
        assert.equal(args.p_surface, 'admin');
        return active && args.p_slug === business
          ? { data: { business, tenantId: '01234567-89ab-4def-8123-123456789abc', actor: 'U' + '1'.repeat(32), settingsOnly, features: { booking: enabled } } }
          : { error: { message: 'WORKBENCH_SESSION_INVALID' } };
      }
      if (name === 'consume_api_rate_limit') {
        limits.push(args.p_is_write);
        return { data: true };
      }
      assert.equal(name, 'platform_root_native_booking_complete');
      writes.push(args);
      return { data: { booking: { bookingId, status: 'completed' }, settlement: { serviceMinutes: 60 }, receiptId: '' } };
    } },
  });
  function send(extra = {}) {
    return handler(new Request(origin + '/functions/v1/platform-api', {
      method: 'POST', headers: { Origin: origin },
      body: JSON.stringify({ action: 'admin.booking.status.complete', business, surface: 'admin', workbenchSession,
        bookingId, expectedUpdatedAt, adminNote: '確認完成', confirmDisabledMember: true, ...extra }),
    }));
  }
  const success = await send();
  assert.equal(success.status, 200);
  assert.deepEqual((await success.json()).data.booking, { bookingId, status: 'completed' });
  assert.deepEqual(limits, [true]);
  assert.match(writes[0].p_session_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(writes[0].p_session_hash, workbenchSession);
  assert.deepEqual({ ...writes[0], p_session_hash: null }, {
    p_slug: business, p_session_hash: null, p_booking: bookingId, p_expected: expectedUpdatedAt,
    p_note: '確認完成', p_confirm_disabled: true,
  });
  assert.equal((await send({ business: 'another-shop' })).status, 401);
  assert.equal((await send({ surface: 'frontdesk' })).status, 403);
  assert.equal((await send({ expectedUpdatedAt: '2026-02-30T06:10:01Z' })).status, 400);
  assert.equal((await send({ bookingId: 'wrong' })).status, 400);
  assert.equal((await send({ actor: 'synthetic' })).status, 400);
  assert.equal((await send({ confirmDisabledMember: 'true' })).status, 400);
  assert.equal((await send({ adminNote: 'x'.repeat(501) })).status, 400);
  enabled = false;
  assert.equal((await send()).status, 403);
  enabled = true;
  settingsOnly = true;
  assert.equal((await send()).status, 403);
  settingsOnly = false;
  active = false;
  assert.equal((await send()).status, 401);
  assert.equal(writes.length, 1);
});

test('root completion preview is a read-only scoped operation and preserves optimistic version', async () => {
  const { createPlatformHandler } = await import('../supabase/functions/_shared/platform-handler.mjs');
  const origin = 'https://fixture.test', business = 'sample-shop';
  const bookingId = '70000000-0000-4000-8000-000000000041';
  const expectedUpdatedAt = '2026-12-20T06:10:01.123456+00:00', workbenchSession = 'f'.repeat(64);
  const previews = [], limits = [];
  let previewError, settingsOnly = false, bookingEnabled = true;
  const handler = createPlatformHandler({
    allowedOrigins: new Set([origin]),
    verifyIdentity: () => assert.fail('preview must use only the workbench scope'),
    db: { async rpc(name, args) {
      switch (name) {
        case 'platform_root_merchant_workbench_session':
          assert.equal(args.p_surface, 'admin');
          return args.p_slug === business
            ? { data: { business, tenantId: '01234567-89ab-4def-8123-123456789abc', actor: 'U' + '1'.repeat(32), settingsOnly, features: { booking: bookingEnabled } } }
            : { error: { message: 'WORKBENCH_SESSION_INVALID' } };
        case 'consume_api_rate_limit':
          limits.push(args.p_is_write);
          return { data: true };
        case 'platform_root_native_booking_completion_preview':
          previews.push(args);
          return previewError ? { error: { message: previewError } } : { data: { booking: { bookingId } } };
        default:
          assert.fail('unexpected RPC: ' + name);
      }
    } },
  });
  function send(extra = {}) {
    return handler(new Request(origin + '/functions/v1/platform-api', {
      method: 'POST', headers: { Origin: origin },
      body: JSON.stringify({ action: 'admin.booking.status.complete.preview', business, surface: 'admin',
        workbenchSession, bookingId, expectedUpdatedAt, ...extra }),
    }));
  }
  const success = await send();
  assert.equal(success.status, 200);
  assert.deepEqual((await success.json()).data, { booking: { bookingId } });
  assert.deepEqual(limits, [false]);
  assert.match(previews[0].p_session_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(previews[0].p_session_hash, workbenchSession);
  assert.deepEqual({ ...previews[0], p_session_hash: null }, {
    p_slug: business, p_session_hash: null, p_booking: bookingId, p_expected: expectedUpdatedAt,
  });
  assert.equal((await send({ business: 'another-shop' })).status, 401);
  assert.equal((await send({ surface: 'frontdesk' })).status, 403);
  assert.equal((await send({ expectedUpdatedAt: '2026-02-30T06:10:01Z' })).status, 400);
  assert.equal((await send({ confirmDisabledMember: true })).status, 400);
  assert.equal((await send({ idToken: 'synthetic' })).status, 400);
  settingsOnly = true;
  assert.equal((await send()).status, 403);
  settingsOnly = false;
  bookingEnabled = false;
  assert.equal((await send()).status, 403);
  assert.equal(previews.length, 1);
  bookingEnabled = true;
  previewError = 'BOOKING_CONFLICT';
  const conflict = await send();
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'BOOKING_CONFLICT');
  assert.deepEqual(new Set(limits), new Set([false]));
});
