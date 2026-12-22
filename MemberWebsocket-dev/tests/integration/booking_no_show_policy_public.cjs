const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const setup=require('./fixtures/booking-event-setup.cjs');
const name='no-show policy without retired contact: current and new tenants, member-safe policy read, existing contact preserved';
async function verify(setupFactory){
 const h=await setupFactory();try{
  const run=async name=>h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  await run('20261223063100_booking_no_show_policy_public.sql');
  const x=await require('./fixtures/booking-risk-cases.cjs').helpers(h);
  const p={enabled:true,threshold_count:3,lookback_days:90,duration_count:2,duration_unit:'weeks',grace_minutes:15,version:1};
  assert.equal((await x.risk('save',p)).policy.enabled,true);
  const expected={enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15};
  assert.deepEqual((await x.status()).policy,expected);
  assert.deepEqual((await h.q("select scope from S.realtime_events where event_type='booking.risk.changed' order by scope")).map(x=>x.scope),['admin','member']);
  await h.q("update S.booking_no_show_policy set contact_text='private legacy contact'");
  await x.risk('save',{...p,version:2,grace_minutes:20});
  assert.equal((await h.q('select contact_text from S.booking_no_show_policy'))[0].contact_text,'private legacy contact');
  assert.deepEqual((await x.status()).policy,{...expected,graceMinutes:20});
  await assert.rejects(x.risk('save',{...p,version:2}),/BOOKING_CONFLICT/);
  await assert.rejects(x.risk('save',{...p,version:3,threshold_count:0}),/check constraint/);
  await assert.rejects(x.status('U'+'9'.repeat(32)),/MEMBER_REQUIRED/);
  await x.risk('save',{...p,version:3,enabled:false});
  assert.equal((await x.status()).policy.enabled,false);
  const other=await h.approve('U'+'4'.repeat(32),'policy-new-tenant');
  const fresh=(await h.db.query(`select ${other.runtime_schema}.admin_booking_no_show($1,'save',$2) result`,['U'+'4'.repeat(32),p])).rows[0].result;
  assert.equal(fresh.policy.enabled,true);
  assert.equal(fresh.policy.contact_text,'');
  assert.equal((await x.status()).policy.enabled,false);
 }finally{await h.db.close();}
}
module.exports={name,verify};
if(require.main===module)test(name,()=>verify(setup));
