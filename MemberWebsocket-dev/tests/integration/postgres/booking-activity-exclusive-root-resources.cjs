const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const target='20261226040100_booking_activity_exclusive_root_resources.sql';
test('AC505-063 actual PG17 root workbench saves ordered settings with existing authority and versions',async t=>{
 const h=await require('../business-platform-fixture.cjs')({...await database()});
 try{
 const a=await h.approve('U'+'2'.repeat(32),'exclusive-root-a'),b=await h.approve('U'+'3'.repeat(32),'exclusive-root-b'),A=a.runtime_schema,B=b.runtime_schema;
 const query=(sql,args=[])=>h.db.query(sql,args),one=async(sql,args=[]) => (await query(sql,args)).rows[0];
 const seed=async(s,name)=>(await one(`insert into ${s}.booking_technicians(name) values($1) returning id`,[name])).id;
 const first=await seed(A,'A-one'),second=await seed(A,'A-two'),foreign=await seed(B,'B-one');
 for(const s of ['public',A,B]){
  await h.db.exec(`alter table ${s}.booking_settings add column if not exists allow_member_onsite_female boolean not null default false, add column if not exists allow_member_onsite_general boolean not null default false;
  alter table ${s}.booking_technicians add column if not exists removed_at timestamptz,add column if not exists gender text,add column if not exists allowed_service_ids uuid[]`);
 }
 await h.db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
 await h.db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
 await query(`update ${A}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+[first,second].join(',')+'}']);
 await query(`update ${B}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+foreign+'}']);
 await h.db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
 await h.db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
 await h.db.exec(migration('20261105044538_booking_item_price_publishing.sql').match(/create or replace function platform_private\.booking_price_authority_lock\(\)[\s\S]+?\$locks\$;/)[0]);
 await h.db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql').match(/create function platform_private\.booking_roster_replace_once\([\s\S]+?\$fn\$;/)[0]);
 for(const n of ['20261205164120_root_merchant_booking_resources.sql','20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261205164280_root_native_booking_settings.sql','20261205164505_root_preconfigure_booking_basics.sql','20261205164533_root_native_member_onsite_settings.sql','20261205164538_root_native_member_onsite_general_settings.sql'])await h.db.exec(migration(n));
 try{await h.db.exec(migration(target));}catch(e){if(e.code!=='ENOENT')throw e;}
 const token='a'.repeat(64);
 await query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,h.root,a.id]);
 const call=(action,input={},slug=a.slug,hash=token)=>h.db.transaction(async tx=>{
  await tx.exec('set local role service_role');
  return (await tx.query('select public.platform_root_native_booking_settings($1,$2,$3,$4) result',[slug,hash,action,JSON.stringify(input)])).rows[0].result;
 });
 const boot=()=>call('admin.booking.resources.bootstrap').then(r=>r.settings);
 const save=(expected,fields)=>call('admin.booking.resources.settings.save',{expectedUpdatedAt:expected,maxPartySize:3,requirePrimaryTechnician:true,...fields}).then(r=>r.settings);
 await t.test('native root boot/read and reorder return exact ordered list, old scalar preserved',async()=>{
  const before=await boot();assert.deepEqual(before.primaryTechnicianIds,[first,second]);
  const change=await save(before.updatedAt,{primaryTechnicianId:second,primaryTechnicianIds:[second,first]});
  assert.deepEqual(change.primaryTechnicianIds,[second,first]);assert.equal(change.primaryTechnicianId,second);
  const legacy=await save(change.updatedAt,{primaryTechnicianId:second});assert.deepEqual(legacy.primaryTechnicianIds,[second,first]);
  const max=await save(legacy.updatedAt,{maxPartySize:4});assert.deepEqual(max.primaryTechnicianIds,[second,first]);
 });
 await t.test('foreign designation, stale version, wrong tenant and wrong root session denied; explicit clear works',async()=>{
  const before=await boot();
  await assert.rejects(save(before.updatedAt,{primaryTechnicianIds:[foreign]}),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
  await assert.rejects(save('2020-01-01T00:00:00Z',{primaryTechnicianIds:[]}),/PLATFORM_CONFLICT/);
  await assert.rejects(call('admin.booking.resources.bootstrap',{},b.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(call('admin.booking.resources.bootstrap',{},a.slug,'b'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
  const clear=await save(before.updatedAt,{primaryTechnicianIds:[]});assert.deepEqual(clear.primaryTechnicianIds,[]);assert.equal(clear.requirePrimaryTechnician,false);
  assert.deepEqual((await one(`select primary_technician_ids from ${B}.booking_settings`)).primary_technician_ids,[foreign]);
 });
 }finally{await h.db.close();}
});
