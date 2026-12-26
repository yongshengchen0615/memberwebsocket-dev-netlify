const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const uid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('AC505-054 PG17 persisted booking guard checks selected exclusive first member, not scalar or companion',async(t)=>{
 const {db}=await database();
 const [a,b,c,x,m,exempt,restricted,booking,first,guest,svc]=[20,21,22,23,30,31,32,40,50,51,60].map(uid);
 try{
  await db.exec(`
   create schema platform_private;create table platform_private.tenants(runtime_schema text);
   create table public.members(id uuid primary key,booking_allowed_technician_ids uuid[],booking_require_primary_technician bool);
   create table public.booking_settings(id int,primary_technician_id uuid,primary_technician_ids uuid[],require_primary_technician bool,allow_member_onsite_general bool,allow_member_onsite_female bool);
   create table public.bookings(id uuid primary key,member_id uuid,technician_id uuid,party_size int);
   create table public.booking_participants(id uuid primary key,booking_id uuid,position int,technician_id uuid,gender text);
   create table public.booking_participant_items(participant_id uuid,service_id uuid);
   create table public.booking_services(id uuid,is_active bool,female_requires_female_technician bool);
   insert into members values('${m}',array['${a}','${b}','${c}']::uuid[],null),('${exempt}',array['${c}']::uuid[],false),('${restricted}',array['${a}']::uuid[],false);
   insert into booking_settings values(1,'${a}',array['${a}','${b}']::uuid[],true,true,true);
   insert into booking_services values('${svc}',true,true);
  `);
  await db.exec(fs.readFileSync(path.join(migrations,'20261226000200_member_primary_first_participant.sql'),'utf8'));
  const migration='20261226033100_booking_activity_exclusive_member_guard.sql';
  if(fs.existsSync(path.join(migrations,migration)))await db.exec(fs.readFileSync(path.join(migrations,migration),'utf8'));
  const write=async(member,firstId,guestId=undefined)=>db.transaction(async tx=>{
   await tx.query('insert into bookings values($1,$2,$3,$4)',[booking,member,firstId,guestId===undefined?1:2]);
   if(guestId!==undefined){
    await tx.query("insert into booking_participants values($1,$2,1,$3,'male'),($4,$2,2,$5,'female')",[first,booking,firstId,guest,guestId]);
    await tx.query('insert into booking_participant_items values($1,$2)',[guest,svc]);
   }
   await tx.query('select public.assert_member_booking_technician_policy($1,$2)',[member,booking]);
  });
  const clean=()=>db.exec('delete from booking_participant_items;delete from booking_participants;delete from bookings');
  const count=async()=> (await db.query('select count(*)::int n from bookings')).rows[0].n;
  await t.test('either selected exclusive accepted, with legacy single record compatibility',async()=>{
   await write(m,b);assert.equal(await count(),1);await clean();
   await write(m,a);await clean();
  });
  await t.test('companion exclusive cannot satisfy first member, unauthorized staff never accepted; failed transaction leaves no booking',async()=>{
   await assert.rejects(write(m,c,b),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED/);
   assert.equal(await count(),0);
   await assert.rejects(write(m,b,x),/MEMBER_TECHNICIAN_RESTRICTED/);
   assert.equal(await count(),0);
  });
  await t.test('authorized onsite female guest may follow the second exclusive, rules and first-member requirement remain strict',async()=>{
   await write(m,b,null);await clean();
   await db.exec('update booking_settings set allow_member_onsite_female=false');
   await assert.rejects(write(m,b,null),/BOOKING_ONSITE_UNAVAILABLE/);assert.equal(await count(),0);
   await db.exec('update booking_settings set allow_member_onsite_female=true');
   await assert.rejects(write(m,null,b),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED|MEMBER_TECHNICIAN_RESTRICTED/);
  });
  await t.test('Member360 opt-out allows only authorized ordinary technician; scalar/clear behavior remains',async()=>{
   await write(exempt,c);await clean();
   await assert.rejects(write(exempt,b),/MEMBER_TECHNICIAN_RESTRICTED/);
   await db.exec(`update booking_settings set primary_technician_ids=array['${a}']::uuid[]`);
   await assert.rejects(write(m,b),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED/);
   await write(m,a);await clean();
   await db.exec("update booking_settings set primary_technician_ids='{}',primary_technician_id=null,require_primary_technician=false");
   await write(m,c);await clean();
  });
 }finally{await db.close();}
});
