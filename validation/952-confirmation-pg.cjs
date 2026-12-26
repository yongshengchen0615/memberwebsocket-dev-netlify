// AC952: evaluate synthetic claims in a disposable PG17 database only.
// The route and delivery are synthetic. The booking, audit and outbox are real
// fixture tables. Do not load any scan worker, secret, provider or sender.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const disposable = require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const setup = require('../MemberWebsocket-dev/tests/integration/fixtures/booking-event-setup.cjs');
const {fixture} = require('./952-synthetic-batch.cjs');

function migrationPrefix(file, end) {
  const source=readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',file),'utf8');
  const stop=source.indexOf(end);
  assert.ok(stop>0,'required migration boundary missing');
  return source.slice(0,stop);
}

test('AC952: late replies recheck scope and pending status, atomically confirm once and queue exactly one unsent member notice',async t=>{
  const {evaluateBatch}=await import('./952-dual-shot-prototype.mjs');
  const options=await disposable();
  const h=await setup({...options,fullPlatform:true});
  const {db,s,q}=h;
  t.after(()=>db.close());
  assert.match(s,/^business_[0-9a-f]{32}$/);
  // Load only the standard confirmation primitive and its system provenance
  // change. Keep the retired scan and verification functions out of this DB.
  await db.exec(migrationPrefix('20261213001500_root_native_booking_confirmation.sql','-- Keep the production owner'));
  await db.exec(migrationPrefix('20261224091000_mobilerun_reply_confirmation.sql','-- Only the leased'));
  const id=await h.make();
  const row=(await q('select updated_at::text as version from S.bookings where id=$1',[id]))[0];
  const sample=fixture(1,{1:{tenantId:h.t.id}});
  Object.assign(sample.ledger.records[0],{bookingId:id,bookingVersionAtCapture:row.version});
  Object.assign(sample.latest.bookings[0],{bookingId:id,version:row.version});
  const [candidate]=evaluateBatch(sample).candidates;
  assert.equal(candidate.bookingId,id);
  assert.equal(candidate.tenantId,h.t.id);
  // Stand-in for server-owned current route, delivered-code index and receipts.
  // The row is deliberately mutable so revocation can win after recognition.
  await db.exec('create table synthetic_scope (tenant uuid primary key,snapshot jsonb not null)');
  await db.query('insert into synthetic_scope values ($1,$2)',[h.t.id,sample]);
  const save=async snapshot=>db.query('update synthetic_scope set snapshot=$1 where tenant=$2',[snapshot,h.t.id]);
  async function confirm({rollback=false}={}) {
    try {
      return await db.transaction(async tx=>{
        const scope=await tx.query('select snapshot from synthetic_scope where tenant=$1 for share nowait',[h.t.id]);
        const input=scope.rows[0]?.snapshot;
        const b=(await tx.query(`select updated_at::text as version,status,admin_note,
          cancellation_requested_at is not null and cancellation_reviewed_at is null as cancelling,
          member_id is not null and contact_source='member' and receipt_submission_id is null
            and left(request_id,5)='BOOK-' and start_at>timezone('Asia/Taipei',clock_timestamp()) as eligible
          from ${s}.bookings where id=$1 for update nowait`,[id])).rows[0];
        if (!input || !b?.eligible || b.status!=='pending' || b.cancelling || b.version!==candidate.expectedVersion) return false;
        const {candidates}=evaluateBatch(input);
        if (candidates.length!==1 || !isDeepStrictEqual(candidates[0],candidate)) return false;
        await tx.query("select platform_private.confirm_authorized_merchant_booking($1,'system:line-quoted-reply',$2,$3,$4,null)",
          [s,id,b.version,b.admin_note??'']);
        if (rollback) throw Error('SYNTHETIC_ROLLBACK');
        return true;
      });
    } catch(e) {
      if (e.code==='55P03') return false;
      throw e;
    }
  }
  const notices=()=>q("select channel,status,recipient from S.notice_outbox where booking_id=$1 and channel='member'",[id]);
  const audits=()=>q("select actor_role,metadata->>'source' as source from S.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[id]);
  for(const change of [
    x=>x.latest.routes[0].enabled=false,
    x=>x.latest.routes[0].authorizationVersion+='-changed',
    x=>x.ledger.records[0].deliveryState='pending',
    x=>x.ledger.records[0].tenantId='other-shop',
    x=>x.ledger.records[0].bookingVersionAtCapture='changed',
    x=>x.ledger.records.push({...x.ledger.records[0],tenantId:'other-shop',bookingId:crypto.randomUUID()}),
    x=>x.entries[0].pair.second.receipt=null,
    x=>x.latest.processedOperationIds.push(candidate.operationId),
    x=>x.latest.bookings[0].cancelEventPending=true,
    x=>x.entries[0].vision.reply.text='改天再確認'
  ]) {
    const snapshot=structuredClone(sample);
    change(snapshot);
    await save(snapshot);
    assert.equal(await confirm(),false);
  }
  await save(sample);
  // No approval can pass an outstanding route revocation or an edit/cancel
  // writer holding the booking row. These tests deliberately release both locks.
  await assert.rejects(db.transaction(async tx=>{
    await tx.query('select tenant from synthetic_scope where tenant=$1 for update',[h.t.id]);
    assert.equal(await confirm(),false);
    throw Error('RELEASE_ROUTE_LOCK');
  }),/RELEASE_ROUTE_LOCK/);
  await assert.rejects(db.transaction(async tx=>{
    await tx.query(`select id from ${s}.bookings where id=$1 for update`,[id]);
    assert.equal(await confirm(),false);
    throw Error('RELEASE_TEST_LOCK');
  }),/RELEASE_TEST_LOCK/);
  await assert.rejects(confirm({rollback:true}),/SYNTHETIC_ROLLBACK/);
  assert.equal((await h.state(id)).status,'pending');
  assert.deepEqual(await audits(),[]);
  assert.deepEqual(await notices(),[]);
  const winners=await Promise.all([confirm(),confirm(),confirm()]);
  assert.equal(winners.filter(Boolean).length,1);
  assert.equal(await confirm(),false);
  assert.equal((await h.state(id)).status,'confirmed');
  assert.deepEqual(await audits(),[{actor_role:'system',source:'line-quoted-reply'}]);
  assert.deepEqual(await notices(),[{channel:'member',status:'pending',recipient:h.memberLine}]);
});
