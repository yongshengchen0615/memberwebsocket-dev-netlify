const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
test('AC505-073 PG17 explicit alternate designation in ordinary and root snapshot review, no invented unnamed recipient',async(tests)=>{
 const h=await require('../fixtures/booking-event-setup.cjs')({fullPlatform:true,...await database()});
 const {db,t,s,root,owner,q,tech,m,memberLine,svc}=h;
 const one=async(sql,args=[]) => (await q(sql,args))[0];
 try{
  const other=await h.approve(owner,'exclusive-recipient-other');
  for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
   '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
   '20261105044538_booking_item_price_publishing.sql'])
   await db.exec(migration(name).split('-- Use the established narrow root summary')[0]);
  await db.exec(migration('20261119114000_snapshot_group_review_no_existing_link.sql'));
  const completion=migration('20261205161900_technician_booking_completion.sql');
  await db.exec(completion.slice(completion.indexOf('create function platform_private.assert_technician_booking_settlement_features('),completion.indexOf('create function public.platform_technician_booking_workspace(')));
  for(const scope of [s,other.runtime_schema]){
   await db.exec(`alter table ${scope}.booking_completion_settlements add column if not exists correction_context jsonb;
    alter table ${scope}.membership_tier_settings add column if not exists friend_booking_bonus_percent integer not null default 0, add column if not exists companion_booking_bonus_percent integer not null default 0;
    alter table ${scope}.booking_participants add column if not exists gender text,add column if not exists member_note text;
    alter table ${scope}.members add column if not exists booking_require_primary_technician boolean;
   `);
  }
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  const friendSettings=migration('20261205164555_friend_booking_service_time_bonus.sql');
  await db.exec(friendSettings.split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
  await db.exec(migration('20261109215000_booking_completion_calendar_bonus.sql'));
  await db.exec(migration('20261205164480_confirm_disabled_member_booking_settlement.sql').split('do $upgrade$')[0]);
  for(const scope of [s,other.runtime_schema])await db.query('select platform_private.install_disabled_member_booking_settlement($1)',[scope]);
  await db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
  await db.exec(migration('20261220153500_root_native_booking_completion.sql'));
  await db.exec(migration('20261221030000_root_native_completed_booking_correct.sql'));
  await db.exec(migration('20261224006800_booking_companion_identity.sql').split('-- Install into tenant write entrypoints')[0]);
  for(const scope of [s,other.runtime_schema])await db.query('select platform_private.install_booking_companion_columns($1)',[scope]);
  await db.exec(migration('20261224007000_companion_booking_settlement.sql'));
  await db.exec('DO $root_display$'+migration('20261224007100_booking_companion_staff_display.sql').split('DO $root_display$')[1]);
  const normal=migration('20261224007200_companion_normal_primary_reward.sql');
  await db.exec(normal);
  // Exact actual existing member consent and accepted relationship in synthetic fixture.
  const accepted=(await one("select id,version from S.membership_terms where status='active' order by activated_at desc limit 1"))||
    await one("insert into S.membership_terms(version,title,body,status,activated_at,created_by,updated_by) values('v1','QA terms','Consent','active',now(),$1,$1) returning id,version",[owner]);
  const friendLine='U'+'4'.repeat(32);
  const b=(await one("insert into S.members(line_user_id,member_code,display_name) values($1,'EXCLUSIVE-FRIEND','QA linked friend') returning id",[friendLine])).id;
  for(const [line,phone,name] of [[memberLine,'+886912345678','QA owner'],[friendLine,'+886912345679','QA linked friend']]){
   const v=await one("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr') joined",[line,accepted.id,accepted.version,phone,name]);
   assert.equal(v.joined,line===friendLine,'existing active owner reconsents; new friend joins');
  }
  for(const member of [m,b])assert.equal((await one('select S.has_current_membership_terms_consent($1) valid',[member])).valid,true);
  await q("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')",[m,b]);
  await q("update S.booking_services set counts_toward_membership=true where id=$1",[svc]);
  const thirdLine='U'+'5'.repeat(32);
  const third=(await one("insert into S.members(line_user_id,member_code,display_name) values($1,'EXCLUSIVE-REVIEW-THIRD','QA third review member') returning id",[thirdLine])).id;
  assert.equal((await one("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr') joined",[thirdLine,accepted.id,accepted.version,'+886912345680','QA third review member'])).joined,true);
  const card=(await one("insert into S.point_cards(card_id,title,status,expiry_mode,created_by,updated_by) values('EXCLUSIVE-NORMAL-CARD','QA normal reward','active','unlimited',$1,$1) returning id",[owner])).id;
  await q("insert into S.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from S.booking_service_types where name='QA'",[card]);
  await q("update S.membership_tier_settings set friend_booking_bonus_percent=10,companion_booking_bonus_percent=10");
  await db.exec(migration('20261220190000_root_native_snapshot_register.sql'));
  await db.exec(migration('20261221233101_root_snapshot_register_feature_parity.sql'));
  const second=(await one("insert into S.booking_technicians(name,created_by) values('QA exclusive second',$1) returning id",[owner])).id;
  const ordinary=(await one("insert into S.booking_technicians(name,created_by) values('QA ordinary',$1) returning id",[owner])).id;
  await db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
  await db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await q("update S.booking_settings set max_party_size=2,primary_technician_ids=$1 where id=1",['{'+[tech,second].join(',')+'}']);
  await db.exec(migration('20261226040400_booking_activity_exclusive_normal_recipient.sql'));
  await db.exec(migration('20261226113500_booking_exclusive_guest_settlement.sql'));
  await db.exec(migration('20261226040500_booking_activity_exclusive_companion_bonus.sql'));
  await db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql').split('create function platform_private.install_booking_roster_internal_base_writers')[0]);
  await db.exec(migration('20261226040800_booking_activity_exclusive_admin_phone.sql').split('DO $admin_phone$')[0]);
  try{await db.exec(migration('20261226040900_booking_activity_exclusive_admin_review.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const token='a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
    values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,root,t.id]);
  const date=(await one("select ((clock_timestamp() at time zone 'Asia/Taipei')::date-1)::text as day")).day;
  const seed=async (key,memberId)=>{
   const id='BR-'+key.repeat(32);
   const expected=(await one(`insert into S.booking_receipts(receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode)
      values($1,$2,$1,$1,'image/jpeg',100,'awaiting_review','accessible') returning updated_at::text`,[id,memberId])).updated_at;
   return {id,expected};
  };
  const item={serviceId:svc,quantity:1,minutes:30};
  const person=technicianId=>({technicianId,gender:'male',items:[item]});
  const asRoot=async(r,people,time='10:00')=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.platform_root_native_snapshot_register($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
    [t.slug,token,r.id,r.expected,date,time,JSON.stringify(people),'[]','QA snapshot'])).rows[0].result;
  });
  const asAdmin=async(r,people,time='12:00')=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(`select ${s}.register_snapshot_receipt_v2($1,$2,$3,null,$4,$5,$6,'[]','QA snapshot') result`,
    [r.id,r.expected,owner,date,time,JSON.stringify(people)])).rows[0].result;
  });
  const peopleRead=async booking=>q('select position,technician_id from S.booking_participants where booking_id=$1 order by position',[booking]);
  await tests.test('root review actual alternate first grants only owner actual service, stores exact header and replays',async()=>{
   const r=await seed('a',m),people=[person(second),person(ordinary)],result=await asRoot(r,people);
   assert.equal(result.settlement.serviceMinutes,30);
   assert.equal((await one('select technician_id from S.bookings where id=$1',[result.bookingId])).technician_id,second);
   assert.deepEqual(await peopleRead(result.bookingId),[{position:1,technician_id:second},{position:2,technician_id:ordinary}]);
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',['booking-complete:'+result.bookingId]),[{member_id:m,minutes:30}]);
   assert.deepEqual(await q('select member_id,amount from S.point_entries where request_id=$1 and point_card_id=$2',['booking-complete:'+result.bookingId,card]),[{member_id:m,amount:1}]);
   const replay=await asRoot(r,people);assert.equal(replay.bookingId,result.bookingId);assert.equal(replay.alreadyApplied,true);
  });
  await tests.test('manual ordinary administrator accepts alternate second header without inventing unnamed guest recipient',async()=>{
   const r=await seed('b',b),result=await asAdmin(r,[person(ordinary),person(second)]);
   assert.equal((await one('select technician_id from S.bookings where id=$1',[result.bookingId])).technician_id,second);
   assert.deepEqual(await peopleRead(result.bookingId),[{position:1,technician_id:ordinary},{position:2,technician_id:second}]);
   assert.equal(result.settlement.serviceMinutes,0);
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',['booking-complete:'+result.bookingId]),[]);
  });
  await tests.test('AC448-G6 scalar designation held by unnamed guest never rewards the receipt owner, including replay',async()=>{
   const r=await seed('d',b),people=[person(ordinary),person(tech)];
   const result=await asAdmin(r,people,'16:00');
   assert.deepEqual(await peopleRead(result.bookingId),[{position:1,technician_id:ordinary},{position:2,technician_id:tech}]);
   assert.equal(result.settlement.serviceMinutes,0);
   assert.equal((await asAdmin(r,people,'16:00')).alreadyApplied,true);
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',['booking-complete:'+result.bookingId]),[]);
   assert.deepEqual(await q('select member_id,amount from S.point_entries where request_id=$1',['booking-complete:'+result.bookingId]),[]);
  });
  await tests.test('required multi legacy flat payload must identify actual designation; single legacy still works',async()=>{
   const r=await seed('c',third);await assert.rejects(asRoot(r,[item],'14:00'),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED/);
   assert.deepEqual(await one('select status,booking_id from S.booking_receipts where receipt_id=$1',[r.id]),{status:'awaiting_review',booking_id:null});
   await q('update S.booking_settings set primary_technician_ids=array[$1]::uuid[] where id=1',[tech]);
   const result=await asRoot(r,[item],'14:00');
   assert.equal((await one('select technician_id from S.bookings where id=$1',[result.bookingId])).technician_id,tech);
   assert.equal(result.settlement.serviceMinutes,30);
  });
 }finally{await db.close();}
});
