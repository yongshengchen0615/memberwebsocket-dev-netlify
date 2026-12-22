const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
const name='root saves the same contact-free no-show policy live and in a dormant draft without losing legacy data';
async function verify(setup){
 const h=await setup({fullPlatform:true});
 try{
  const {db,t,s,root,owner}=h;
  await db.exec(read('20261205163260_root_merchant_entry_read_only.sql'));
  await db.exec(read('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  const authority=read('20261205164000_root_merchant_settings_authority.sql');
  await db.exec(authority.slice(authority.indexOf('CREATE FUNCTION public.platform_root_merchant_settings_booking_messages('),authority.indexOf('-- Scoped common policy fields')));
  await db.exec(read('20261205164120_root_merchant_booking_resources.sql'));
  for(const f of ['20261205164140_root_merchant_booking_no_show_policy.sql','20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261205164280_root_native_booking_settings.sql','20261205164505_root_preconfigure_booking_basics.sql','20261205164506_root_preconfigure_booking_messages.sql','20261205164507_root_preconfigure_booking_risk.sql','20261223063100_booking_no_show_policy_public.sql','20261223063200_root_booking_no_show_optional_contact.sql'])await db.exec(read(f));
  const call=(p,version=1,actor=root)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.platform_root_merchant_booking_no_show_policy($1,$2,$3,$4,$5) result',[actor,t.slug,new Date(Date.now()+1000).toISOString(),version,p])).rows[0].result;
  });
  const policy={enabled:true,thresholdCount:3,lookbackDays:90,durationCount:2,durationUnit:'weeks',graceMinutes:15};
  const initial=await call(policy);assert.equal(initial.version,2);
  await assert.rejects(call(policy),/PLATFORM_CONFLICT/);
  await assert.rejects(call(policy,2,owner),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(call({...policy,contactText:null},2),/PLATFORM_INVALID_INPUT/);
  await h.q("update S.booking_no_show_policy set contact_text='private legacy contact'");
  assert.equal((await call({...policy,graceMinutes:20},2)).version,3);
  assert.equal((await h.q('select contact_text from S.booking_no_show_policy'))[0].contact_text,'private legacy contact');
  await db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1",[t.id]);
  assert.equal((await call({...policy,graceMinutes:25},3)).version,4);
  assert.equal((await db.query('select policy from platform_private.root_booking_risk_drafts where tenant_id=$1',[t.id])).rows[0].policy.contact_text,'private legacy contact');
  assert.equal((await call({...policy,graceMinutes:30,contactText:'old compatible draft'},4)).version,5);
  assert.equal((await call({...policy,graceMinutes:35},5)).version,6);
  assert.equal((await h.q('select grace_minutes from S.booking_no_show_policy'))[0].grace_minutes,20);
  assert.equal((await h.q("select count(*)::int n from S.realtime_events where event_type='booking.risk.changed'"))[0].n,4);
  await db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','true') where id=$1",[t.id]);
  assert.deepEqual((await h.q('select grace_minutes,contact_text,version from S.booking_no_show_policy'))[0],{grace_minutes:35,contact_text:'old compatible draft',version:7});
  assert.equal((await h.q("select count(*)::int n from S.realtime_events where event_type='booking.risk.changed'"))[0].n,6);
 }finally{await h.db.close();}
}
module.exports={name,verify};
if(require.main===module)test(name,()=>verify(require('./fixtures/booking-event-setup.cjs')));
