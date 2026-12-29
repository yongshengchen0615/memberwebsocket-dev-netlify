const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const target='20261226040000_booking_activity_exclusive_member_management.sql';
test('AC505-062 actual PG17 Member360 roster and lifecycle retain ordered designations',async(t)=>{
 const h=await require('../business-runtime-fixture.cjs')({...await database()});
 try{
 const a=await h.approve('U'+'2'.repeat(32),'exclusive-management-a'),b=await h.approve('U'+'3'.repeat(32),'exclusive-management-b'),A=a.runtime_schema,B=b.runtime_schema;
 const one=async(sql,args=[]) => (await h.db.query(sql,args)).rows[0];
 const seed=async(s,name)=>(await one(`insert into ${s}.booking_technicians(name) values($1) returning id`,[name])).id;
 const first=await seed(A,'A-one'),second=await seed(A,'A-two'),other=await seed(A,'A-three'),foreign=await seed(B,'B-one');
 for(const s of ['public',A,B]){
  await h.db.exec(`alter table ${s}.members add column if not exists booking_require_primary_technician boolean, add column if not exists booking_allowed_technician_ids uuid[]; alter table ${s}.booking_technicians add column if not exists removed_at timestamptz`);
  const old=migration('20261224006000_member_primary_preference.sql').match(/CREATE FUNCTION public\.admin_member_booking_technician_policy\([\s\S]+?\$fn\$;/)[0];
  await h.db.exec(old.replaceAll('public.',s+'.'));
 }
 await h.db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
 await h.db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
 await h.db.query(`update ${A}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+[first,second].join(',')+'}']);
 await h.db.query(`update ${B}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+foreign+'}']);
 const member='U'+'9'.repeat(32);
 await h.db.query(`insert into ${A}.members(line_user_id,member_code,booking_allowed_technician_ids) values($1,'QA-MEMBER',$2::uuid[])`,[member,'{'+first+'}']);
 const terms=(await one(`insert into ${A}.membership_terms(version,title,body,status,activated_at,created_by,updated_by) values('v1','QA 條款','同意','active',now(),$1,$1) returning id`,[a.owner_line_user_id])).id;
 const consent=await one(`select ${A}.accept_membership_terms($1,$2,'v1',true,'1990-01-01','+886912345678','測試','mr') joined`,[member,terms]);assert.equal(consent.joined,true);
 try{await h.db.exec(migration(target));}catch(e){if(e.code!=='ENOENT')throw e;}
 const read=()=>one(`select ${A}.admin_member_booking_technician_policy($1,$2,false,null,null,null) as value`,[a.owner_line_user_id,member]).then(r=>r.value);
 const save=(ids,required,version)=>one(`select ${A}.admin_member_booking_technician_policy($1,$2,true,$3,$4::jsonb,$5) as value`,[a.owner_line_user_id,member,version,JSON.stringify(ids),required]).then(r=>r.value);
 await t.test('reads expose full designation and preserve historical individual roster without widening',async()=>{
  const got=await read();assert.deepEqual(got.primaryTechnicianIds,[first,second]);assert.deepEqual(got.member.allowedTechnicianIds,[first]);
 });
 await t.test('explicit required restriction includes all configured active designations; exemption still allows narrower roster',async()=>{
  const before=await read();
  await assert.rejects(save([first],true,before.member.updatedAt),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(save([first,foreign],true,before.member.updatedAt),/PLATFORM_INVALID_INPUT/);
  const changed=await save([first,second],true,before.member.updatedAt);assert.deepEqual(changed.member.allowedTechnicianIds,[first,second]);
  const exempt=await save([other],false,changed.member.updatedAt);assert.deepEqual(exempt.member.allowedTechnicianIds,[other]);assert.equal(exempt.member.requirePrimaryTechnician,false);
 });
 await t.test('configured second designation cannot be deactivated and neighboring merchant is unchanged',async()=>{
  await assert.rejects(h.db.query(`update ${A}.booking_technicians set is_active=false where id=$1`,[second]),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
  await assert.rejects(h.db.query(`update ${A}.booking_technicians set removed_at=clock_timestamp() where id=$1`,[second]),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
  await assert.rejects(h.db.query(`delete from ${A}.booking_technicians where id=$1`,[second]),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
  await h.db.query(`update ${A}.booking_settings set primary_technician_ids='{}' where id=1`);
  await h.db.query(`update ${A}.booking_technicians set is_active=false where id=$1`,[second]);
  assert.deepEqual((await one(`select primary_technician_ids from ${B}.booking_settings`)).primary_technician_ids,[foreign]);
 });
 }finally{await h.db.close();}
});
