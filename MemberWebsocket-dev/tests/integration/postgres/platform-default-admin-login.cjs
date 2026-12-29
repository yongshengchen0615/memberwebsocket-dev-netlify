const {test}=require('node:test'),assert=require('node:assert/strict');
const fixture=require('../business-platform-fixture.cjs');
const root='U'+'1'.repeat(32);
test('AC-GLOBAL-LIFF-006: root-only CAS, idempotency, audit, public read and role isolation',async()=>{
 const h=await fixture();
 try{
  const before=await h.call({action:'platform.admin-login.public'},'');
  assert.equal(before.status,200,JSON.stringify(before.body));
  assert.deepEqual(before.body.data,{adminLiffId:'2010791619-vhevCvvD',version:1});
  const requestId=crypto.randomUUID(),payload={action:'platform.root.admin-login.save',
    expectedVersion:1,requestId,adminLiffId:'2012905119-newGlobal'};
  const unauthorized=await h.call(payload,'manager');
  assert.equal(unauthorized.status,403);
  assert.equal(unauthorized.body.error.code,'PLATFORM_ADMIN_REQUIRED');
  const malformed=await h.call({...payload,adminLiffId:'bad'},'root');
  assert.equal(malformed.status,400);
  const written=await h.call(payload,'root');
  assert.equal(written.status,200,JSON.stringify(written.body));
  assert.deepEqual(written.body.data,{adminLiffId:'2012905119-newGlobal',version:2});
  const replay=await h.call(payload,'root');
  assert.equal(replay.status,200);assert.deepEqual(replay.body.data,written.body.data);
  const stale=await h.call({...payload,requestId:crypto.randomUUID(),adminLiffId:'2012905119-stale'},'root');
  assert.equal(stale.status,409);assert.equal(stale.body.error.code,'PLATFORM_CONFLICT');
  const collision=await h.call({...payload,adminLiffId:'2012905119-other'},'root');
  assert.equal(collision.status,409);
  assert.deepEqual((await h.call({action:'platform.admin-login.public'},'')).body.data,
    {adminLiffId:'2012905119-newGlobal',version:2});
  assert.deepEqual((await h.db.query(
    "select action,actor,tenant_id from platform_private.audit_events where action='ROOT_DEFAULT_ADMIN_LOGIN_UPDATED'")).rows,
    [{action:'ROOT_DEFAULT_ADMIN_LOGIN_UPDATED',actor:root,tenant_id:null}]);
  assert.equal((await h.db.query(
    "select count(*)::int n from platform_private.requests where operation='root_default_admin_login'")).rows[0].n,1);
  await assert.rejects(h.db.transaction(async tx=>{
   await tx.exec('set local role anon');await tx.query('select public.platform_default_admin_login_get()');
  }),/permission denied/);
 }finally{await h.db.close();}
});
