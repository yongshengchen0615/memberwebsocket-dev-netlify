const { test } = require('node:test');
const assert = require('node:assert/strict');

test('AC-001: direct member cancellation requires booking grant, independent of frontdesk and LINE forwarding', async () => {
  const { directFrontdeskCancellationEnabled: enabled } = await import('../supabase/functions/_shared/frontdesk-cancellation-mode.mjs');
  const grant = { features: { booking: true, frontdesk: true }, module_line: { booking: { frontdesk: { enabled: true } } } };
  assert.equal(enabled(grant), true);
  assert.equal(enabled({ ...grant, features: { booking: true, frontdesk: false } }), true);
  assert.equal(enabled({ ...grant, features: { booking: false, frontdesk: true } }), false);
  assert.equal(enabled({ ...grant, module_line: { booking: { frontdesk: { enabled: false } } } }), true);
  assert.equal(enabled({ ...grant, module_line: {} }), true);
  assert.equal(enabled({features:{booking:true}}),true);
  assert.equal(enabled({}), false);
  assert.equal(enabled(null), false);
});

test('direct cancellation maps unavailable booking policy without blaming frontdesk', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = name => fs.readFileSync(path.join(__dirname,'../supabase/functions',name,'index.ts'),'utf8');
  assert.match(source('booking-api'), /\["BOOKING_UNAVAILABLE",\s*403,\s*"FEATURE_DISABLED"/);
  assert.match(source('booking-cancellation-api'), /message\.includes\("BOOKING_UNAVAILABLE"\)\) return new ApiError\(403, "FEATURE_DISABLED"/);
});


test('retired ordinary-admin approval actions cannot reach the old review mutation',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-cancellation-api/index.ts'),'utf8');
 assert.match(source,/\["admin.approve", "admin.reject"\]\.includes\(action\)[\s\S]{0,170}CANCELLATION_APPROVAL_RETIRED/);
 assert.doesNotMatch(source,/rpc\("review_booking_cancellation"/);
});
