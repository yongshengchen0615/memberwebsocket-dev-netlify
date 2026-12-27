'use strict';
// AC-007. No worker, provider, delivery, or production database. Exercise the
// existing admin RPC in an ephemeral PGlite merchant, plus the isolated read gate.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {modules,fixture,now}=require('./gate.cjs');
const setup=require('../../MemberWebsocket-dev/tests/integration/fixtures/booking-event-setup.cjs');

async function exercise(h,api,reference,miss,cancel){
  // Preassigned test data is independent of the scan. The scan itself gives
  // us neither a booking ID nor permission to perform an admin operation.
  const booking=await h.make(), version=(await h.state(booking)).updated_at;
  const {row,receipt,auth,reply,body}=fixture(reference,api.formatRelayBooking);
  row.tenantId=receipt.tenantId=h.t.id;
  row.bookingId=receipt.entry.bookingId=booking;
  const prepared=api.prepareTaskOrigin(receipt,row,auth,now);
  assert.ok(prepared);
  let binding;
  try{binding=prepared.take({...row},now+1);}finally{prepared.dispose();}
  assert.ok(binding);
  const notices=()=>h.q(`select recipient,status,event_key from S.notice_outbox
    where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[booking]);
  const call=actor=>h.db.query(
    'select public.platform_admin_confirm_booking($1,$2,clock_timestamp(),$3,$4,$5) result',
    [h.t.id,actor,booking,version,'']);
  async function refused(actor,reason){
    await h.db.exec('savepoint expect_denial');
    try{await assert.rejects(call(actor),reason);}
    finally{await h.db.exec('rollback to savepoint expect_denial; release savepoint expect_denial');}
  }
  async function snapshot(){
    const {status}=await h.state(booking);
    const outbox=await notices();
    return {...row,status:'sent',firstSubmission:false,bookingStatus:status,confirmed:status==='confirmed',
      cancelled:status==='cancelled',notice:outbox.length?outbox[0].status:'absent'};
  }
  const check=s=>api.prepareNormalQuote(s,binding,reply,body,auth,now+2);
  let race;
  try{
    assert.equal(miss.decision,'reject');
    assert.equal(miss.reference,null);
    assert.equal((await snapshot()).bookingStatus,'pending');
    assert.deepEqual(await notices(),[]);
    await refused(h.memberLine,/BUSINESS_FORBIDDEN|ADMIN_REQUIRED/);
    assert.deepEqual(await notices(),[]);
    // Simulate a *later* valid read in flight immediately before manual action.
    // This proves the subsequent rejection isn't due to an invalid test fixture.
    race=check(await snapshot());
    assert.ok(race);
    if(cancel){
      await h.q("update S.bookings set status='cancelled',cancelled_by=$2,cancelled_at=clock_timestamp() where id=$1",
        [booking,h.owner]);
    }else{
      assert.equal((await call(h.owner)).rows[0].result,booking);
      await refused(h.owner,/BOOKING_CONFLICT/);
    }
    await h.db.exec('set constraints all immediate');
    const fresh=await snapshot();
    assert.equal(fresh.bookingStatus,cancel?'cancelled':'confirmed');
    const copy=structuredClone(binding);
    try{assert.equal(race.take(fresh,copy,now+3),null);}finally{copy.proof.fill(0);}
    assert.equal(check(fresh),null);
    const rows=await notices();
    assert.equal(rows.length,cancel?0:1);
    if(!cancel){
      assert.equal(rows[0].recipient,h.memberLine);
      assert.equal(rows[0].status,'pending');
      assert.equal(check({...fresh,notice:'sent'}),null); // Only a simulated later delivery state.
      const audit=await h.q("select actor_role from S.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[booking]);
      assert.deepEqual(audit,[{actor_role:'admin'}]);
    }
    assert.deepEqual(await notices(),rows);
    assert.equal((await h.state(booking)).status,fresh.bookingStatus);
  }finally{race?.dispose();binding.proof.fill(0);}
}

async function run(){
  const api=modules(process.argv[2]);
  const read=name=>JSON.parse(readFileSync(resolve(process.argv[3],name),'utf8'));
  const {cases}=read('results.json'),origins=read('origins.json');
  const h=await setup({fullPlatform:true});
  try{
    // Same merchant and member-notice fixture as AC-ADMIN-CONFIRM.
    const sql=name=>readFileSync(resolve(__dirname,'../../MemberWebsocket-dev/supabase/migrations',name),'utf8');
    await h.db.exec(sql('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
    await h.db.exec(sql('20261213001500_root_native_booking_confirmation.sql'));
    const tests=[['V04',0,false],['V05',1,false],['V06',2,false],['V04',0,true]];
    for(const [id,index,cancel] of tests){
      const miss=cases.find(c=>c.id===id);
      assert.equal(miss.mode,'scaled');
      await h.db.exec('begin');
      try{await exercise(h,api,origins[id][index],miss,cancel);}
      finally{await h.db.exec('rollback');}
    }
    console.log(JSON.stringify({database:'ephemeral PGlite',manualCases:3,manualOutboxRows:3,
      cancelledCases:1,cancelledConfirmationRows:0,memberDenied:4,duplicateManualDenied:3,
      staleReadDenied:4,freshReadDenied:4,simulatedSentDenied:3,externalSends:0}));
  }finally{await h.db.close();}
}
run().catch(error=>{
  console.error(error.code||error.name,error.message.slice(0,250),error.stack.split('\n').filter(s=>s.includes('manual.cjs')));
  process.exitCode=1;
});
