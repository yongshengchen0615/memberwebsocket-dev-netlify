const { test } = require('node:test');
const assert = require('node:assert/strict');

test('root bootstrap shows only the verified shop’s current points overview', async () => {
  const {createPlatformHandler} = await import('../supabase/functions/_shared/platform-handler.mjs');
  const business = 'fixture-shop', actor = 'U'+'3'.repeat(32);
  const origin = 'https://fixture.test', tenantId = '01234567-89ab-4def-8123-123456789abc';
  let points = true, settingsOnly = false, expireAfterTotal = false, expired = false, booking = true, events = false;
  const reads = [];
  const revisionReads = [];
  const handler = createPlatformHandler({
    allowedOrigins: new Set([origin]),
    verifyIdentity: () => assert.fail('must not impersonate merchant administrator'),
    readNativeSyncRevision: async tenant => {
      assert.equal(tenant.tenantId,tenantId);
      revisionReads.push(tenant.features.points);
      return tenant.features.points?'revision-1':'revision-2';
    },
    readNativeBookingSummary: async (tenant, includeSnapshots) => {
      assert.equal(tenant.tenantId,tenantId);
      assert.equal(includeSnapshots,points||events);
      return {pendingCount:2,accessibleReceiptPendingCount:includeSnapshots?3:0,confirmedCount:6};
    },
    readNativeTodayPoints: async tenant => {
      reads.push(tenant.tenantId);
      if (expireAfterTotal) expired = true;
      return 7;
    },
    db: { async rpc(name, args) {
      if (name==='consume_api_rate_limit') return {data:true};
      assert.equal(args.p_slug,business);
      if (name==='platform_root_merchant_workbench_session')
        return expired ? {error:{message:'WORKBENCH_SESSION_INVALID'}} :
          {data:{actor,business,tenantId,settingsOnly,features:{points,booking,events}}};
      if (name==='platform_root_native_admin_settings') return {data:{features:{points,booking,events},stats:{memberCount:3}}};
      if (name==='platform_root_native_admin_offers') return {data:{offers:[],bookingServices:[]}};
      if (name==='platform_root_native_admin_points')
        return {data:{cardRows:[],rewardRows:[],templateRows:[],bookingServices:[]}};
      assert.fail(name);
    } },
  });
  const send=(action='admin.bootstrap')=>handler(new Request(origin+'/functions/v1/platform-api',{
    method:'POST',headers:{Origin:origin},body:JSON.stringify({action,business,surface:'admin',workbenchSession:'a'.repeat(64)}),
  }));
  const ok=await send();
  assert.equal(ok.status,200);
  const result=(await ok.json()).data;
  assert.equal(result.stats.todayEntryCount,7);
  assert.equal(result.syncRevision,'revision-1');
  assert.deepEqual(result.bookingSummary,{pendingCount:2,accessibleReceiptPendingCount:3,confirmedCount:6});
  assert.deepEqual(reads,[tenantId]);
  points=false;
  const revision=await send('admin.sync.status');
  assert.deepEqual((await revision.json()).data,{revision:'revision-2'});
  assert.deepEqual(revisionReads,[true,false]);
  assert.deepEqual(reads,[tenantId]);
  const onlyBooking=(await (await send()).json()).data;
  assert.equal(Object.hasOwn(onlyBooking.stats,'todayEntryCount'),false);
  assert.deepEqual(onlyBooking.bookingSummary,{pendingCount:2,accessibleReceiptPendingCount:0,confirmedCount:6});
  events=true;
  assert.equal((await (await send()).json()).data.bookingSummary.accessibleReceiptPendingCount,3);
  booking=false;
  assert.equal((await (await send()).json()).data.bookingSummary,undefined);
  booking=true;
  settingsOnly=true; points=true;
  assert.equal(Object.hasOwn((await (await send()).json()).data.stats,'todayEntryCount'),false);
  assert.deepEqual(reads,[tenantId]);
  settingsOnly=false; expireAfterTotal=true;
  assert.equal((await send()).status,401);
  const called=revisionReads.length;
  assert.equal((await send('admin.sync.status')).status,401);
  assert.equal(revisionReads.length,called);
});
