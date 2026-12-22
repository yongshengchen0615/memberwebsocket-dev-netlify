const { test } = require('node:test');
const assert = require('node:assert/strict');

test('native receipt list is a bounded on-demand read in the live admin merchant scope', async () => {
  const { createPlatformHandler } = await import('../supabase/functions/_shared/platform-handler.mjs');
  const { DEFAULT_ENTITLEMENTS } = await import('../supabase/functions/_shared/platform-entitlements.mjs');
  const origin = 'https://fixture.test', business = 'sample-shop';
  const tenantId = '01234567-89ab-4def-8123-123456789abc', actor = 'U' + '1'.repeat(32);
  const workbenchSession = 'a'.repeat(64), reads = [], limits = [];
  const receiptId = 'BR-abc3456789ab4def8123123456789abc';
  const bookingId = 'def34567-89ab-4def-8123-123456789abc';
  const urlReads = [], optionsReads = [];
  const optionsData={services:[{title:"fixture-service"}]};
  const version=1;
  const signedUrl = 'https://fixture.test/synthetic-private-url';
  const data = { submissions: [{ receiptId: 'synthetic-receipt' }], accessibleRecords: [], receipts: [] };
  let settingsOnly = false, points = true, booking = true, events = false, calendar = false, afterRead = null, next = {};
  const handler = createPlatformHandler({
    allowedOrigins: new Set([origin]),
    verifyIdentity: () => assert.fail('no general merchant login for root workspace reads'),
    readNativeReceiptList: async (tenant) => {
      reads.push(tenant.tenantId);
      assert.equal(tenant.tenantId, tenantId);
      if (afterRead) next = afterRead;
      return data;
    },
    readNativeReceiptUrl: async (tenant, input) => {
      assert.equal(tenant.tenantId, tenantId);
      urlReads.push(input);
      if (afterRead) next = afterRead;
      return { signedUrl };
    },
    readNativeReceiptOptions: async (tenant, id) => {
      optionsReads.push([tenant.tenantId,id]);
      assert.equal(tenant.features.events,events);
      assert.equal(tenant.entitlements.membershipTierEnabled,false);
      assert.deepEqual(tenant.entitlements.disabledEventTicketTypes,['birthday']);
      if(afterRead) next=afterRead;
      return optionsData;
    },
    db: { async rpc(name, args) {
      if (name === 'platform_root_merchant_workbench_session') {
        assert.equal(args.p_surface, 'admin');
        assert.match(args.p_session_hash, /^[a-f0-9]{64}$/);
        assert.notEqual(args.p_session_hash, workbenchSession);
        if (args.p_slug !== business || next.expired) return { error: { message: 'WORKBENCH_SESSION_INVALID' } };
        return { data: { tenantId, actor, business, settingsOnly, features: { booking, points, events, calendar }, ...next } };
      }
      if (name === 'platform_business_context_v2') {
        assert.deepEqual(args,{p_actor:null,p_slug:business});
        return {data:{id:tenantId,slug:business,status:'active',version:next.version??version,
          runtime_schema:'business_'+tenantId.replaceAll('-',''),isolation_verified_at:'2025-01-01',
          isolation_version:'business-v1-20261019',features:{booking,points,events,calendar},entitlements:{
            ...DEFAULT_ENTITLEMENTS,membershipTierEnabled:false,
            disabledEventTicketTypes:next.disabledEventTicketTypes??['birthday'],
          }}};
      }
      if (name === 'consume_api_rate_limit') {
        limits.push(args.p_is_write);
        return { data: true };
      }
      assert.fail('unexpected RPC: ' + name);
    } },
  });
  function send(extra = {}) {
    return handler(new Request(origin + '/functions/v1/platform-api', {
      method: 'POST', headers: { Origin: origin },
      body: JSON.stringify({ action: 'admin.booking.receipt.list', business, surface: 'admin', workbenchSession, ...extra }),
    }));
  }
  const ok = await send();
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await ok.json()).data, data);
  assert.deepEqual(reads, [tenantId]);
  assert.deepEqual(limits, [false]);

  assert.equal((await send({ business: 'another-shop' })).status, 401);
  assert.equal((await send({ surface: 'frontdesk' })).status, 403);
  assert.equal((await send({ tenantId })).status, 400);
  assert.equal((await send({ receiptId: 'synthetic-receipt' })).status, 400);
  settingsOnly = true;
  assert.equal((await send()).status, 403);
  settingsOnly = false;
  points = false;
  assert.equal((await send()).status, 403);
  points = true;
  booking = false;
  assert.equal((await send()).status, 403);
  booking = true;
  assert.equal(reads.length, 1);

  for (const [change, status] of [
    [{ expired: true }, 401], [{ actor: 'U' + '2'.repeat(32) }, 401],
    [{ tenantId: '01234567-89ab-4def-8123-999999999999' }, 401],
    [{ features: { booking: true, points: false } }, 403], [{ settingsOnly: true }, 403],
  ]) {
    next = {};
    afterRead = change;
    const denied = await send();
    assert.equal(denied.status, status, JSON.stringify(change));
    assert.doesNotMatch(await denied.text(), /synthetic-receipt/);
  }
  next = {};
  afterRead = null;
  const url = (payload) => send({ action: 'admin.booking.receipt.url', ...payload });
  for (const input of [{ receiptId }, { bookingId }]) {
    const result = await url(input);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await result.json()).data, { signedUrl });
  }
  for (const input of [{}, { receiptId, bookingId }, { receiptId: 'invalid' },
    { receiptId, objectPath: 'spoofed' }, { bookingId, tenantId }]) {
    assert.equal((await url(input)).status, 400);
  }
  assert.deepEqual(urlReads, [{ receiptId }, { bookingId }]);
  assert.equal((await url({ business: 'another-shop', receiptId })).status, 401);
  afterRead = { expired: true };
  const deniedUrl = await url({ receiptId });
  assert.equal(deniedUrl.status, 401);
  assert.doesNotMatch(await deniedUrl.text(), /synthetic-private-url/);
  next={}; afterRead=null;
  const options=(payload)=>send({action:'admin.booking.receipt.options',...payload});
  const catalog=await options({receiptId});
  assert.equal(catalog.status,200);
  assert.equal(catalog.headers.get('cache-control'),'no-store');
  assert.deepEqual((await catalog.json()).data,optionsData);
  for(const payload of [{},{receiptId,bookingId},{receiptId,memberId:bookingId},{receiptId:'bad'}])
    assert.equal((await options(payload)).status,400);
  assert.equal((await options({receiptId,business:'another-shop'})).status,401);
  assert.deepEqual(optionsReads,[[tenantId,receiptId]]);
  afterRead={version:2};
  const stale=await options({receiptId});
  assert.equal(stale.status,409);
  assert.doesNotMatch(await stale.text(),/fixture-service/);
  next={}; afterRead={disabledEventTicketTypes:['birthday','fixed']};
  const changedPolicy=await options({receiptId});
  assert.equal(changedPolicy.status,409);
  assert.doesNotMatch(await changedPolicy.text(),/fixture-service/);
  next={}; afterRead={features:{booking:true,points:false}};
  const revoked=await options({receiptId});
  assert.equal(revoked.status,403);
  assert.doesNotMatch(await revoked.text(),/fixture-service/);
  next = {}; afterRead = null; points = false;
  events = true;
  assert.equal((await send()).status, 200, 'booking and events alone admit snapshot review');
  assert.equal((await url({receiptId})).status, 200, 'events-only shop can preview a receipt');
  assert.equal((await options({receiptId})).status, 200, 'events-only shop can read snapshot review options');
  events = false; calendar = true;
  assert.equal((await send()).status, 200, 'booking and calendar alone admit snapshot review');
  assert.equal((await options({receiptId})).status, 200, 'calendar-only shop can read snapshot review options');
  afterRead = {features: {booking: true, points: false, events: false, calendar: false}};
  assert.equal((await send()).status, 403, 'revoked snapshot access discards the in-flight read');
  next = {}; afterRead = null; booking = false;
  assert.equal((await send()).status, 403, 'calendar alone cannot open booking review');
  assert.deepEqual(new Set(limits), new Set([false]));
});

test('shared snapshot preview signs only the tenant catalog object, with the existing expiry', async () => {
  const { adminUrl } = await import('../supabase/functions/_shared/admin-receipt-url.ts');
  const { tenantStoragePath } = await import('../supabase/functions/_shared/tenant-storage-path.ts');
  const receiptId = 'BR-abc3456789ab4def8123123456789abc';
  const tenantId = '01234567-89ab-4def-8123-123456789abc';
  const calls = [], signed = [];
  let row = { receipt_id: receiptId, booking_id: null, object_path: 'fixtures/snapshot.png', status: 'awaiting_review' };
  const q = {
    select() { return this; },
    eq(k,v) { calls.push([k,v]); return this; },
    in(k,v) { calls.push([k,v]); return this; },
    async maybeSingle() { return { data: row }; },
  };
  const db = { from(table) { assert.equal(table, 'booking_receipts'); return q; } };
  const sign = async (path, expires) => {
    signed.push([tenantStoragePath(path,tenantId),expires]);
    return { data: { signedUrl: 'https://fixture.test/private' } };
  };
  const error = (status,code,message) => Object.assign(new Error(message),{status,code});
  const data = await adminUrl(db,{receiptId},sign,error);
  assert.equal(data.expiresInSeconds,120);
  assert.equal(data.receiptId,receiptId);
  assert.deepEqual(calls, [
    ['receipt_id',receiptId], ['submission_mode','accessible'], ['status',['awaiting_review','bound']],
  ]);
  assert.deepEqual(signed, [[tenantId+'/fixtures/snapshot.png',120]]);
  row = null;
  await assert.rejects(adminUrl(db,{receiptId},sign,error),{status:404,code:'RECEIPT_NOT_FOUND'});
  assert.equal(signed.length,1);
});
