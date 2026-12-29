const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const migration=path.resolve(__dirname,'../../supabase/migrations/20261224006800_booking_companion_identity.sql');

test('companion association is per persisted participant, rejects invalid identity and replays',async()=>{
 const h=await require('./fixtures/booking-event-setup.cjs')();
 const {db,q,s,m,make}=h;
 try {
  const id=await make();
  await q("update S.bookings set party_size=3 where id=$1",[id]);
  await q("insert into S.booking_participants(booking_id,position) values($1,2),($1,3)",[id]);
  await q('update S.members set is_test_account=true where id=$1',[m]);
  const member=async key=>(await q("insert into S.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,$2,'active','active',true) returning id",['U'+key.repeat(32),'QA-C-'+key]))[0].id;
  const b=await member('a'),c=await member('b'),unknown=await member('c');
  const foreignTenant=await h.approve('U'+'8'.repeat(32),'companion-foreign-tenant');
  const foreign=(await db.query(`insert into ${foreignTenant.runtime_schema}.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,'QA-CROSS-TENANT','active','active',true) returning id`,['U'+'d'.repeat(32)])).rows[0].id;

  await q("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted'),(least($1::uuid,$3::uuid),greatest($1::uuid,$3::uuid),$1,'accepted')",[m,b,c]);
  if(fs.existsSync(migration)) await db.exec(fs.readFileSync(migration,'utf8').split('-- Install into tenant write entrypoints')[0]);
  await db.query('select platform_private.install_booking_companion_columns($1)',[s]);
  const assign=(participants,replay=false)=>db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,$5)',[s,id,m,JSON.stringify(participants),replay]);
  const guest=(memberId)=>({friendMemberId:memberId});
  await assert.rejects(assign([guest(b),guest(null),guest(null)]),/INVALID_BOOKING_COMPANION/);
  await assert.rejects(assign([{},guest(m),guest(null)]),/INVALID_BOOKING_COMPANION/);
  await assert.rejects(assign([{},guest(b),guest(b)]),/INVALID_BOOKING_COMPANION/);
  await assert.rejects(assign([{},guest(unknown),guest(null)]),/INVALID_BOOKING_COMPANION/);
  await assert.rejects(assign([{},guest(foreign),guest(null)]),/INVALID_BOOKING_COMPANION/);
  await assign([{},guest(b),guest(c)]);
  const ids=await q("select position,friend_member_id from S.booking_participants where booking_id=$1 order by position",[id]);
  assert.deepEqual(ids,[{position:1,friend_member_id:null},{position:2,friend_member_id:b},{position:3,friend_member_id:c}]);
  await assign([{},guest(b),guest(c)],true);
  await assert.rejects(assign([{},guest(c),guest(b)],true),/REQUEST_ID_CONFLICT/);
  await q("update S.member_friendships set status='blocked' where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[m,b]);
  await assert.rejects(assign([{},guest(b),guest(c)]),/INVALID_BOOKING_COMPANION/);
  await q("update S.members set status='disabled' where id=$1",[c]);
  await assert.rejects(assign([{},guest(null),guest(c)]),/INVALID_BOOKING_COMPANION/);
  await q("update S.members set status='active' where id=$1",[c]);
  await assign([{},guest(null),guest(c)]);
  assert.equal((await q("select friend_member_id from S.booking_participants where booking_id=$1 and position=2",[id]))[0].friend_member_id,null);
 } finally { await db.close(); }
});

test('canonical group reminder writer attaches friends atomically and keeps retry scope',async()=>{
 const h=await require('./business-runtime-fixture.cjs')();
 const read=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
 const {db}=h;
 try {
  await db.exec(`
    create schema booking_notifications;
    create table booking_notifications.config(like public.notice_config including all);
    create table booking_notifications.outbox(like public.notice_outbox including all);
    alter table public.booking_settings add column if not exists reminder_enabled boolean not null default false;
    alter table public.booking_settings add column if not exists reminder_time time not null default '18:00';
    create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
  `);
  for(const name of ['20261031090000_member_booking_reminder_choice.sql','20261028032536_member_invitations.sql'])
    await db.exec(read(name));
  await db.exec(read('20261031095500_business_booking_reminder_rollout.sql').split('-- Isolated booking-only tick:')[0]);
  await db.exec(read('20261204204600_booking_roster_internal_base_writers.sql').split('create function platform_private.install_')[0]);
  for(const name of ['20261205164400_member_suspended_technician_roster.sql','20261205164420_member_suspended_technician_writes.sql'])await db.exec(read(name));
  await db.exec(read('20261205164540_member_booking_edit_comparison.sql').split('do $projection$')[0]);
  const t=await h.approve('U'+'e'.repeat(32),'companion-writer-shop'),s=t.runtime_schema;
  await db.exec(read('20261205164553_booking_reminder_lead_hours.sql'));
  await db.exec(read('20261223043000_member_booking_technician_policy.sql').split('-- Root workbench:')[0]);
  await db.exec(read('20261224003000_member_primary_onsite_guests.sql'));
  await db.exec(read('20261224004900_booking_reminder_late_confirmation.sql'));
  await db.exec(read('20261224006800_booking_companion_identity.sql'));
  const one=(sql,params=[])=>db.query(sql.replaceAll('S.',s+'.'),params).then(r=>r.rows[0]);
  const member=async key=>(await one("insert into S.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,$2,'active','active',true) returning id",['U'+key.repeat(32),'QA-W-'+key])).id;
  const a=await member('a'),b=await member('b'),c=await member('c');
  await one("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')",[a,b]);
  await one('alter table S.booking_services add column if not exists female_requires_female_technician boolean not null default false');
  await one("alter table S.booking_participants add column if not exists gender text,add column if not exists member_note text not null default ''");
  await one("alter table S.booking_technicians add column if not exists gender text not null default 'unspecified',add column if not exists allowed_service_ids uuid[]");
  await one('alter table S.booking_settings add column if not exists allow_member_onsite_general boolean not null default false,add column if not exists allow_member_onsite_female boolean not null default false');
  await one("update S.booking_settings set max_party_size=2,require_primary_technician=false,primary_technician_id=null,work_start_time='08:00',work_end_time='22:00',allow_member_onsite_general=true");
  await one("insert into S.booking_service_types(name) values('QA companion')");
  const svc=(await one("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('QA',30,100,'QA companion',$1) returning id",['U'+'e'.repeat(32)])).id;
  const tech=(await one("insert into S.booking_technicians(name,is_active) values('QA tech',true) returning id")).id;
  const guestTech=(await one("insert into S.booking_technicians(name,is_active) values('QA guest tech',true) returning id")).id;
  const reserve=(key,friend)=>one(`select b.id from S.create_group_booking_with_benefits_reminder_v2($1,$2,current_date+5,'10:00',$3,'','member','','','','[]',false,'18:00',null::integer) b`,
   [key,a,JSON.stringify([{technicianId:tech,gender:'male',items:[{serviceId:svc,quantity:1}],friendMemberId:null},{technicianId:guestTech,gender:'male',items:[{serviceId:svc,quantity:1}],friendMemberId:friend}])]);
  await assert.rejects(reserve('BOOK-companion-unknown',c),/INVALID_BOOKING_COMPANION/);
  assert.equal((await one("select count(*)::int n from S.bookings where request_id='BOOK-companion-unknown'")).n,0);
  const booking=await reserve('BOOK-companion-valid',b);
  assert.equal((await one('select friend_member_id from S.booking_participants where booking_id=$1 and position=2',[booking.id])).friend_member_id,b);
  assert.equal((await reserve('BOOK-companion-valid',b)).id,booking.id);
  await assert.rejects(reserve('BOOK-companion-valid',c),/REQUEST_ID_CONFLICT/);
  assert.equal((await one('select friend_member_id from S.booking_participants where booking_id=$1 and position=2',[booking.id])).friend_member_id,b);
  assert.deepEqual(Object.keys((await one('select S.booking_companion_friends($1) friends',[a])).friends[0]).sort(),['gender','id','name']);
  const update=async (key,newParts)=>(await one(`select b.id from S.update_group_booking_with_benefits_reminder_v2($1,
    (select updated_at from S.bookings where id=$1),$2,$3,$4,current_date+5,'10:00',$5,'','member','','','','[]',false,'18:00',null::integer) b`,
    [booking.id,'U'+'a'.repeat(32),key,a,JSON.stringify(newParts)])).id;
  const plain=[{technicianId:tech,gender:'male',items:[{serviceId:svc,quantity:1}]},{technicianId:guestTech,gender:'male',items:[{serviceId:svc,quantity:1}]}];
  await assert.rejects(update('BOOK-edit-legacy-omit',plain),/REQUEST_ID_CONFLICT/);
  await one("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')",[a,c]);
  const selected=plain.map((p,i)=>({...p,friendMemberId:i?c:null}));
  assert.equal(await update('BOOK-edit-friend-change',selected),booking.id);
  assert.equal((await one('select friend_member_id from S.booking_participants where booking_id=$1 and position=2',[booking.id])).friend_member_id,c);
  assert.equal(await update('BOOK-edit-friend-change',selected),booking.id);
  await assert.rejects(update('BOOK-edit-friend-change',plain.map((p,i)=>({...p,friendMemberId:i?b:null}))),/REQUEST_ID_CONFLICT/);

  await one("update S.member_friendships set status='blocked' where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[a,c]);
  assert.deepEqual((await one('select S.booking_companion_friends($1) friends',[a])).friends.map(f=>f.id),[b]);
  await assert.rejects(update('BOOK-edit-blocked-friend',selected),/INVALID_BOOKING_COMPANION/);
  assert.equal(await update('BOOK-edit-no-friend',plain.map(p=>({...p,friendMemberId:null}))),booking.id);
  assert.equal((await one('select friend_member_id from S.booking_participants where booking_id=$1 and position=2',[booking.id])).friend_member_id,null);
  const fresh=await h.approve('U'+'f'.repeat(32),'companion-future-shop');
  await db.query('select public.platform_provision_business($1)',[fresh.id]);
  assert.equal((await db.query("select count(*)::int n from information_schema.columns where table_schema=$1 and table_name='booking_participants' and column_name='friend_member_id'",[fresh.runtime_schema])).rows[0].n,1);
  assert.equal((await db.query("select has_function_privilege('anon',$1,'execute') as p",[fresh.runtime_schema+'.booking_companion_friends(uuid)'])).rows[0].p,false);


 } finally {await db.close();}
});
