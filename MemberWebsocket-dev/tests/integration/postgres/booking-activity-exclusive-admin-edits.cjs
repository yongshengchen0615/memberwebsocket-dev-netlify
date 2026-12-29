const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');

test('AC505-082 actual civil roster admin and root reassignment persist the selected alternate designation',async(tests)=>{
 const h=await require('../fixtures/admin-roster-registration.cjs')({...await database()});
 const {db,q,s,t,root,owner,m,memberLine,tech,b,svc,day,part}=h;
 const one=async(sql,args=[]) => (await q(sql,args))[0];
 try{
  await db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql'));
  await q("update S.booking_settings set primary_technician_ids=array[$1,$2]::uuid[],max_party_size=2 where id=1",[tech,b]);
  await db.exec(migration('20261226040800_booking_activity_exclusive_admin_phone.sql'));
  // Install the same current admin civil-clock writer and stored eligibility
  // checks used by the production migration sequence, not a fake writer.
  // The isolated historical fixture predates the actual V2 gender wrapper,
  // so load the exact production validator definition, without rewriting its
  // unrelated older member V2 entrypoints. The admin writer itself is real.
  const eligibility=migration('20261201103000_booking_service_type_gender_and_technician_eligibility.sql').match(
   /CREATE OR REPLACE FUNCTION %1\$I\.validate_group_booking_eligibility\(p_participants jsonb\)[\s\S]+?\$body\$;/)[0];
  for(const schema of ['public',s]){
   await db.exec('alter table '+schema+'.booking_service_types add column if not exists female_requires_female_technician boolean not null default false');
   await db.exec('alter table '+schema+'.booking_technicians add column if not exists gender text not null default \'unspecified\',add column if not exists allowed_service_ids uuid[]');
   await db.exec('alter table '+schema+'.booking_participants add column if not exists gender text');
   await db.exec(eligibility.replaceAll('%1$I',schema).replaceAll('%%','%'));
  }
  await db.exec(migration('20261201114500_booking_admin_gender_eligibility_reassignment.sql'));
  for(const name of ['20261204205000_booking_roster_admin_replan.sql','20261204205100_booking_roster_admin_edit_bridge.sql'])
   await db.exec(migration(name));
  await q('select platform_private.install_booking_roster_admin_edit_bridge($1,$2)',[t.id,s]);
  for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
   '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
   await db.exec(migration(name).split('-- Use the established narrow root summary')[0]);
  // The pending edit transactions invoke the original notification hooks;
  // this historical fixture has no external delivery worker, so install the
  // exact hook/provisioning section before that independent worker migration.
  await db.exec(migration('20261212031855_admin_booking_edit_technician_notices.sql').split('-- An old worker may still run')[0]);
  await db.exec(migration('20261215071500_root_native_booking_technician_edit.sql'));
  await db.exec(migration('20261215220000_root_native_booking_edit_list.sql'));
  await db.exec(migration('20261204204800_booking_roster_atomic_writers.sql'));
  await q('select platform_private.install_booking_roster_atomic_writers($1,$2)',[t.id,s]);
  await q("alter table S.booking_participants add column if not exists member_note text not null default ''");
  const term=(await one("select id,version from S.membership_terms where status='active' order by activated_at desc limit 1"))||
   await one("insert into S.membership_terms(version,title,body,status,activated_at,created_by,updated_by) values('v1','QA','Consent','active',now(),$1,$1) returning id,version",[owner]);
  await q("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr')",[memberLine,term.id,term.version,'+886912345678','QA owner']);
  assert.equal((await one('select S.has_current_membership_terms_consent($1) valid',[m])).valid,true);
  try{await db.exec(migration('20261226041000_booking_activity_exclusive_admin_edits.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const token='a'.repeat(64);
  await db.query("insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')",[token,root,t.id]);
  // The private member roster writer is invoked by the fixture owner only to
  // seed an actual civil-date member booking, then both edits use service role
  // and the real independently authorized management paths.
  const seed=async(time)=>one('select x.id,x.updated_at::text as expected,x.status,x.technician_id from S.create_group_booking_roster_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) x',
   ['BOOK-'+crypto.randomUUID(),m,day,time,tech,JSON.stringify([part('male',tech)]),'QA','member',null,'mr',null]);
  const assigned=async(id)=>one('select b.technician_id header,p.technician_id selected,r.technician_id allocated,b.updated_at::text as expected from S.bookings b join S.booking_participants p on p.booking_id=b.id left join S.booking_participant_reservations r on r.participant_id=p.id and r.is_active where b.id=$1',[id]);
  const edits=id=>JSON.stringify([{position:1,technicianId:id}]);
  await tests.test('ordinary admin actual B header, participant and active reservation align and stale writes reject',async()=>{
   const initial=await seed('18:30');assert.equal(initial.technician_id,tech);assert.equal(initial.status,'pending');
   const write=(actor=owner,expected=initial.expected,id=b)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select x.id from '+s+'.admin_update_booking_participant_technicians_request($1,$2,$3,$4) x',[initial.id,expected,actor,edits(id)])).rows[0].id;
   });
   await assert.rejects(write('U'+'e'.repeat(32)),/ADMIN_REQUIRED/);
   assert.equal(await write(),initial.id);
   const final=await assigned(initial.id);
   assert.deepEqual([final.header,final.selected,final.allocated],[b,b,b]);
   await assert.rejects(write(),/BOOKING_CONFLICT/);
   assert.deepEqual(await assigned(initial.id),final);
   // Replanning to an off-duty designation must still reject and leave the
   // original valid B reservation untouched. Restore only this synthetic shift.
   await q("update platform_private.technician_schedules set work_start_time='09:00',work_end_time='12:00' where tenant_id=$1 and technician_id=$2",[t.id,tech]);
   try{
    await assert.rejects(write(owner,final.expected,tech),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN|BOOKING_SLOT_OUTSIDE_WORK_HOURS/);
    assert.deepEqual(await assigned(initial.id),final);
   }finally{await q("update platform_private.technician_schedules set work_start_time='18:00',work_end_time='23:00' where tenant_id=$1 and technician_id=$2",[t.id,tech]);}
  });
  await tests.test('root native actual B header, participant and active reservation align under selected workbench',async()=>{
   const initial=await seed('21:00');assert.equal(initial.technician_id,tech);assert.equal(initial.status,'pending');
   const write=(hash=token)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select public.platform_root_native_booking_technicians_update($1,$2,$3,$4,$5) result',[t.slug,hash,initial.id,initial.expected,edits(b)])).rows[0].result;
   });
   await assert.rejects(write('f'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
   assert.equal((await write()).bookingId,initial.id);
   const final=await assigned(initial.id);
   assert.deepEqual([final.header,final.selected,final.allocated],[b,b,b]);
   assert.deepEqual(await one('select primary_technician_id,primary_technician_ids from S.booking_settings where id=1'),{primary_technician_id:tech,primary_technician_ids:[tech,b]});
  });
 }finally{await db.close();}
});
