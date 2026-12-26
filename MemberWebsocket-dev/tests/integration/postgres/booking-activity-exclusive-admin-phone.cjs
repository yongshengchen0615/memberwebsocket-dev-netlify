const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
test('AC505-071 PG17 administrative nonmember phone registration accepts actual alternate designation, not member first-person rule',async(tests)=>{
 const h=await require('../fixtures/admin-roster-registration.cjs')({...await database()});
 const {db,q,s,t,owner,tech,b,part,day,nonce}=h;
 const one=async(sql,args=[]) => (await q(sql,args))[0];
 try{
  await db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql').split('create function platform_private.install_booking_roster_internal_base_writers')[0]);
  const c=(await one("insert into S.booking_technicians(name,gender) values('Ordinary QA C','male') returning id")).id;
  await q("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time) values($1,$2,'18:00','23:00')",[t.id,c]);
  await q('update S.booking_settings set primary_technician_ids=array[$1,$2]::uuid[] where id=1',[tech,b]);
  try{await db.exec(migration('20261226040800_booking_activity_exclusive_admin_phone.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const create=(key,people,at='18:00',actor=owner)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(`select ${s}.admin_create_roster_phone_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) v`,
    [key,actor,day,at,'','mr',null,JSON.stringify(people),'QA multi designation'])).rows[0].v;
  });
  const group=[part('male',c),part('female',b)];
  await tests.test('nonmember phone first ordinary, second configured B is legal and keeps actual header + positions',async()=>{
   const key=nonce(),created=await create(key,group);
   assert.equal(created.status,'confirmed');
   const booking=await one('select technician_id,member_id,party_size,roster_civil_date from S.bookings where id=$1',[created.id]);
   assert.deepEqual(booking,{technician_id:b,member_id:null,party_size:2,roster_civil_date:true});
   assert.deepEqual(await q('select position,technician_id from S.booking_participants where booking_id=$1 order by position',[created.id]),[{position:1,technician_id:c},{position:2,technician_id:b}]);
   assert.equal((await create(key,group)).id,created.id);
   assert.equal((await one('select count(*)::int n from S.notice_outbox')).n,0);
   assert.deepEqual(await one('select primary_technician_id,primary_technician_ids from S.booking_settings where id=1'),{primary_technician_id:tech,primary_technician_ids:[tech,b]});
  });
  await tests.test('no configured designation, overlap or unauthorized actor still leaves no extra booking',async()=>{
   await assert.rejects(create(nonce(),[part('male',c)],'20:00'),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED/);
   await assert.rejects(create(nonce(),group,'18:00'),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
   await assert.rejects(create(nonce(),group,'20:00','U'+'f'.repeat(32)),/ADMIN_REQUIRED/);
   assert.equal((await one("select count(*)::int n from S.bookings where request_id like 'PHONE-%'")).n,1);
  });
 }finally{await db.close();}
});
