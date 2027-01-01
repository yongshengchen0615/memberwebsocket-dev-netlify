const test=require('node:test'),assert=require('node:assert/strict');
test('AC-181-001: expiry requires an actual calendar date and explicit timezone',async()=>{
 const {normalizeExpiry}=await import('../supabase/functions/_shared/tenant-access.mjs');
 assert.equal(normalizeExpiry(null),null);
 assert.equal(normalizeExpiry('2026-10-20T00:30:00+08:00'),'2026-10-19T16:30:00.000Z');
 for(const value of [undefined,'2026-02-30T00:00:00Z','2026-10-19T24:00:00Z','2026-10-19T12:00:00','not-a-date'])assert.throws(()=>normalizeExpiry(value));
});
test('AC-181-002: expired access is denied at the exact UTC boundary',async()=>{
 const {assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 const c={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{membership:true},expires_at:'2026-10-19T12:00:00.000Z'};
 assert.doesNotThrow(()=>assertBusinessAction(c,'admin.bootstrap',{},Date.parse(c.expires_at)-1));
 assert.throws(()=>assertBusinessAction(c,'admin.bootstrap',{},Date.parse(c.expires_at)),e=>e.code==='TENANT_EXPIRED');
});
test('AC-184-03: revocation rejects old verified identities after reinstatement',async()=>{
 const {assertTenantIdentity}=await import('../supabase/functions/_shared/tenant-access.mjs');
 const c={access_revoked_before:'2026-10-19T12:00:00Z'};
 for(const issuedAtMs of [0,NaN,Date.parse(c.access_revoked_before)-1,Date.parse(c.access_revoked_before)])
  assert.throws(()=>assertTenantIdentity(c,{issuedAtMs}),e=>e.code==='TENANT_REAUTH_REQUIRED');
 assert.doesNotThrow(()=>assertTenantIdentity(c,{issuedAtMs:Date.parse(c.access_revoked_before)+1000}));
});
test('AC-493-02: server enforces [start,end) for every action, without a scheduled enable job',async()=>{
 const {assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {publicTenant}=await import('../supabase/functions/_shared/platform-policy.mjs');
 const c={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{membership:true},starts_at:'2099-01-01T01:00:00Z',expires_at:'2099-01-31T01:00:00Z'};
 const start=Date.parse(c.starts_at),end=Date.parse(c.expires_at);
 for(const action of ['admin.bootstrap','user.member.bootstrap']){
  const check=(at,overrides={})=>()=>assertBusinessAction({...c,...overrides},action,{},at);
  assert.throws(check(start-1),e=>e.code==='TENANT_NOT_STARTED');
  assert.throws(check(start-1,{expires_at:null}),e=>e.code==='TENANT_NOT_STARTED');
  assert.doesNotThrow(check(start));
  assert.doesNotThrow(check(end-1));
  assert.throws(check(end),e=>e.code==='TENANT_EXPIRED');
  assert.throws(check(start,{status:'suspended'}),e=>e.code==='TENANT_SUSPENDED');
  assert.throws(check(start,{starts_at:'invalid'}),e=>e.code==='TENANT_NOT_STARTED');
  assert.doesNotThrow(check(start-1,{starts_at:null}));
 }
 const view=publicTenant(c);
 assert.equal(view.notStarted,true);assert.equal(view.expired,false);
 assert.equal(view.onboarding.adminReady,false);assert.equal(view.onboarding.stage,'scheduled');
 assert.equal(view.startsAt,c.starts_at);
});
