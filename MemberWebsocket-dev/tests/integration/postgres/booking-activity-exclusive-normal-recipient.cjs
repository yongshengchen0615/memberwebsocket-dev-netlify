const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
test('AC505-068 actual root settlement attributes normal reward to the owner selected second or the linked eligible companion',async(tests)=>{
 const h=await require('../fixtures/booking-event-setup.cjs')({fullPlatform:true,...await database()});
 const {db,t,s,root,owner,q,tech,m,memberLine,svc}=h;
 const one=async(sql,args=[]) => (await q(sql,args))[0];
 try{
  const other=await h.approve(owner,'exclusive-recipient-other');
  for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
   '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
   '20261105044538_booking_item_price_publishing.sql'])
   await db.exec(migration(name).split('-- Use the established narrow root summary')[0]);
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
  const card=(await one("insert into S.point_cards(card_id,title,status,expiry_mode,created_by,updated_by) values('EXCLUSIVE-NORMAL-CARD','QA normal reward','active','unlimited',$1,$1) returning id",[owner])).id;
  await q("insert into S.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from S.booking_service_types where name='QA'",[card]);
  await q("update S.membership_tier_settings set friend_booking_bonus_percent=10,companion_booking_bonus_percent=10");
  const second=(await one("insert into S.booking_technicians(name,created_by) values('QA exclusive second',$1) returning id",[owner])).id;
  const ordinary=(await one("insert into S.booking_technicians(name,created_by) values('QA ordinary',$1) returning id",[owner])).id;
  await q("update S.booking_settings set max_party_size=2,primary_technician_id=null,require_primary_technician=false where id=1");
  const create=async(time,people)=>(await one("select (S.create_group_booking_request_v2($1,$2,current_date+3,$3,$4,'')).id id",
    ['BOOK-'+crypto.randomUUID(),m,time,JSON.stringify(people)])).id;
  const firstItem={gender:'male',technicianId:second,items:[{serviceId:svc,quantity:1}]};
  const ordinaryItem={gender:'male',technicianId:ordinary,items:[{serviceId:svc,quantity:1}]};
  const friendItem={...firstItem,friendMemberId:b};
  const aOwn=await create('10:00',[firstItem]);
  const bOwn=await create('12:00',[ordinaryItem,firstItem]);
  const companion=await create('14:00',[firstItem,ordinaryItem]);
  const activityCompanion=await create('16:00',[firstItem,ordinaryItem]);
  await db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
  await db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await q("update S.booking_settings set primary_technician_ids=$1 where id=1",['{'+[tech,second].join(',')+'}']);
  await q('update S.members set booking_require_primary_technician=false where id=$1',[m]);
  await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,bOwn,m,JSON.stringify([ordinaryItem,friendItem])]);
  await db.exec(migration('20261226040400_booking_activity_exclusive_normal_recipient.sql'));
  try{await db.exec(migration('20261226040500_booking_activity_exclusive_companion_bonus.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
  await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,companion,m,JSON.stringify([firstItem,{...ordinaryItem,friendMemberId:b}])]);
  await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,activityCompanion,m,JSON.stringify([firstItem,{...ordinaryItem,friendMemberId:b}])]);
  let token='a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
    values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,root,t.id]);
  const confirm=async id=>(await one("update S.bookings set status='confirmed' where id=$1 returning updated_at::text",[id])).updated_at;
  const preview=async(id,version)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.platform_root_native_booking_completion_preview($1,$2,$3,$4) result',[t.slug,token,id,version])).rows[0].result;
  });
  const complete=async(id,version)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.platform_root_native_booking_complete($1,$2,$3,$4,$5,$6) result',[t.slug,token,id,version,'QA complete',false])).rows[0].result;
  });
  const ledger=async id=>({
   minutes:await q("select member_id,minutes from S.service_time_entries where request_id=$1 order by member_id",['booking-complete:'+id]),
   points:await q("select member_id,amount from S.point_entries where request_id=$1 and point_card_id=$2 order by member_id",['booking-complete:'+id,card]),
   friend:await q("select member_id,minutes from S.service_time_entries where request_id=$1 or request_id=$2 or request_id like $3",
     ['friend-booking:'+id,'companion-service:'+id,'friend-service:'+id+':%'])
  });
  await tests.test('A selected configured second receives only A actual normal minutes and points',async()=>{
   const version=await confirm(aOwn);const result=await complete(aOwn,version);
   assert.equal(result.settlement.serviceMinutes,30);
   assert.deepEqual(await ledger(aOwn),{minutes:[{member_id:m,minutes:30}],points:[{member_id:m,amount:1}],friend:[]});
   const settlement=await one("select member_id,correction_context from S.booking_completion_settlements where booking_id=$1",[aOwn]);
   assert.equal(settlement.member_id,m);assert.equal(settlement.correction_context.primaryTechnicianId,second);
   await assert.rejects(complete(aOwn,version),/BOOKING_CONFLICT/);
  });
  await tests.test('A ordinary exception plus linked B configured second credits B own normal only, no A normal or bonus',async()=>{
   const version=await confirm(bOwn);
   const before=await preview(bOwn,version);
   assert.deepEqual(before.group.normalRewardFriend,{position:2,name:'QA linked friend',eligible:true});
   assert.ok(!JSON.stringify(before.group).includes(b));
   const result=await complete(bOwn,version);assert.equal(result.settlement.serviceMinutes,30);
   assert.deepEqual(await ledger(bOwn),{minutes:[{member_id:b,minutes:30}],points:[{member_id:b,amount:1}],friend:[]});
   const settlement=await one("select member_id,correction_context from S.booking_completion_settlements where booking_id=$1",[bOwn]);
   assert.equal(settlement.member_id,b);assert.equal(settlement.correction_context.primaryTechnicianId,second);
   const participant=await one("select id from S.booking_participants where booking_id=$1 and friend_member_id=$2",[bOwn,b]);
   assert.equal(settlement.correction_context.companionRewardParticipantId,participant.id);
   await assert.rejects(complete(bOwn,version),/BOOKING_CONFLICT/);
   assert.deepEqual(await ledger(bOwn),{minutes:[{member_id:b,minutes:30}],points:[{member_id:b,amount:1}],friend:[]});
  });
  await tests.test('A selected configured second freezes A actual technician and grants A tier companion bonus only',async()=>{
   const marker=await one('select companion_reserved_primary_id,companion_reserved_owner_participant_id from S.bookings where id=$1',[companion]);
   const first=await one('select id from S.booking_participants where booking_id=$1 and position=1',[companion]);
   assert.equal(marker.companion_reserved_primary_id,second);
   assert.equal(marker.companion_reserved_owner_participant_id,first.id);
   const version=await confirm(companion);await complete(companion,version);
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',[`companion-service:${companion}`]),[{member_id:m,minutes:3}]);
   const credit=await one('select owner_member_id,primary_technician_id,bonus_percent,credited_minutes from S.companion_booking_service_credits where booking_id=$1',[companion]);
   assert.deepEqual(credit,{owner_member_id:m,primary_technician_id:second,bonus_percent:10,credited_minutes:3});
   await assert.rejects(complete(companion,version),/BOOKING_CONFLICT/);
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',[`companion-service:${companion}`]),[{member_id:m,minutes:3}]);
  });
  await tests.test('A second designation earns correct activity card, pre-settlement tier companion bonus and frozen correction',async()=>{
   // Mirror the existing actual #957 activity fixture and preserve its tests.
   await db.exec(migration('20261030050000_ticket_booking_service_groups.sql'));
   const activityRules=migration('20261127180000_event_and_activity_booking_usage_rules.sql')
    .split('CREATE OR REPLACE FUNCTION public.booking_ticket_matches_services')[0];
   await db.exec(activityRules);
   await db.exec(activityRules.replaceAll('public.',s+'.'));
   await db.exec(migration('20261129102000_tier_privileges.sql'));
   try{await db.exec(migration('20261226040600_booking_activity_exclusive_tier_activity.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
   const sum=async id=>(await one('select coalesce(sum(minutes),0)::int n from S.service_time_entries where member_id=$1',[id])).n;
   const before=await sum(m);
   assert.equal(before,63,'A prior normal 30 + separate normal 30 + companion 3');
   await q("insert into S.service_time_entries(entry_id,member_id,minutes,note,created_by) values('SE-EXCLUSIVE-PRIOR',$1,$2,'Synthetic earlier service',$3)",[m,590-before-20,owner]);
   await q("insert into S.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id) values('SE-EXCLUSIVE-ACTIVITY-PRIOR',$1,20,'Synthetic earlier activity',$2,'booking-tier-activity:prior-exclusive-booking')",[m,owner]);
   assert.equal(await sum(m),590);
   await q("update S.membership_tier_settings set companion_booking_bonus_percent=case when tier_key='general' then 10 else 30 end,activity_bonus_percent=case when tier_key='general' then 20 else 0 end,activity_bonus_points=case when tier_key='general' then 1 else 0 end");
   assert.equal((await one('select S.current_tier_key($1) k',[m])).k,'general');
   const day=(await one('select booking_date::text d from S.bookings where id=$1',[activityCompanion])).d;
   await q("insert into S.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,allowed_tier_keys,created_by,updated_by) values('QA-EXCLUSIVE-ACTIVITY','Synthetic activity','event','active',$1,$1,ARRAY['general'],$2,$2)",[day,owner]);
   const version=await confirm(activityCompanion);await complete(activityCompanion,version);
   assert.equal((await one('select minutes from S.service_time_entries where member_id=$1 and request_id=$2',[m,'booking-tier-activity:'+activityCompanion])).minutes,6);
   assert.deepEqual(await q('select member_id,point_card_id,amount from S.point_entries where request_id=$1',['booking-tier-activity:'+activityCompanion]),[{member_id:m,point_card_id:card,amount:1}]);
   const award=await one('select owner_member_id,primary_technician_id,bonus_percent,credited_minutes from S.companion_booking_service_credits where booking_id=$1',[activityCompanion]);
   assert.deepEqual(award,{owner_member_id:m,primary_technician_id:second,bonus_percent:10,credited_minutes:3});
   assert.equal(await sum(m),629);
   assert.equal((await one('select S.current_tier_key($1) k',[m])).k,'silver');
   await q("update S.membership_tier_settings set companion_booking_bonus_percent=99 where tier_key='general'");
   const readVersion=async()=>(await one('select updated_at::text from S.bookings where id=$1',[activityCompanion])).updated_at;
   const config=async()=>(await one('select version from platform_private.tenants where id=$1',[t.id])).version;
   const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:30}]},{position:2,items:[]}];
   const expectedVersion=await readVersion();
   const correct=async(apply=false,expected=null)=>{
    const expectedConfig=await config();
    return db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
      [t.slug,token,activityCompanion,expectedVersion,'QA-EXCLUSIVE-COMPANION-CORRECT','QA correction',JSON.stringify(parts),apply,expected&&JSON.stringify(expected),expectedConfig])).rows[0].result;
   });};
   const beforeCorrection=(await correct()).adjustment;
   assert.equal(beforeCorrection.companionBookingBonusMinutesDelta,-3);
   assert.equal(await sum(m),629);
   await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[t.id]);
   await assert.rejects(correct(true,beforeCorrection),/FEATURE_DISABLED/);assert.equal(await sum(m),629);
   await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[t.id]);
   await correct(true,beforeCorrection);assert.equal(await sum(m),626);
   assert.equal((await correct(true,beforeCorrection)).adjustment.alreadyApplied,true);assert.equal(await sum(m),626);
  });

  await tests.test('AC448-FRIEND-PREVIEW only actual eligible inviter names and minutes, never private tiers or ids',async()=>{
   await q("update S.members set display_name='QA owner' where id=$1",[m]);
   const ownerSelected=async()=> (await one("select (S.create_group_booking_request_v2($1,$2,current_date+4,$3,$4,'')).id id",
     ['BOOK-'+crypto.randomUUID(),b,'10:00',JSON.stringify([{...firstItem,technicianId:tech}])])).id;
   const editing=await ownerSelected();
   const addFriend=async(line,n,phone,consent=true)=>{
     const id=(await one("insert into S.members(line_user_id,member_code,display_name) values($1,$2,$3) returning id",[line,'QA-'+crypto.randomUUID(),n])).id;
     if(consent)await one("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr') joined",[line,accepted.id,accepted.version,phone,n]);
     return id;
   };
   const general=await addFriend('U'+'5'.repeat(32),'QA general inviter','+886912345680');
   const general2=await addFriend('U'+'a'.repeat(32),'QA general second','+886912345685');
   const waiting=await addFriend('U'+'6'.repeat(32),'QA pending inviter','+886912345681');
   const testOther=await addFriend('U'+'7'.repeat(32),'QA different test inviter','+886912345682');
   const noConsent=await addFriend('U'+'8'.repeat(32),'QA missing consent','+886912345683',false);
   const passive=await addFriend('U'+'9'.repeat(32),'QA passive friend','+886912345684');
   for(const [id,status,requested] of [[general,'accepted',general],[general2,'accepted',general2],[waiting,'pending',waiting],[testOther,'accepted',testOther],[noConsent,'accepted',noConsent],[passive,'accepted',b]]){
     await q("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3,$4)",[b,id,requested,status]);
   }
   await q("update S.members set is_test_account=true where id=$1",[testOther]);
   await q("update S.membership_tier_settings set friend_booking_bonus_percent=case when tier_key='silver' then 20 else 10 end");
   assert.equal((await one('select S.current_tier_key($1) k',[m])).k,'silver');
   assert.equal((await one('select S.current_tier_key($1) k',[general])).k,'general');
   await db.exec(migration('20261227062100_booking_owner_friend_reward_preview.sql'));
   const preview=async(owner=b,technician=tech,minutes=30,booking=null,schema=s)=>(
    await db.query('select '+schema+'.booking_owner_friend_reward_preview($1,$2,$3,$4) result',[owner,technician,minutes,booking])).rows[0].result;
   assert.deepEqual(await preview(),[{minutes:3,names:['QA general inviter','QA general second']},{minutes:6,names:['QA owner']}]);
   assert.deepEqual(await preview(b,tech,30,editing),[{minutes:6,names:['QA owner']}],'friend accepted after existing booking creation must not qualify');
   for(const args of [[b,ordinary,30],[b,null,30],[b,tech,0],[b,tech,30,aOwn],[b,tech,30,null,other.runtime_schema],[general,tech,30]])assert.deepEqual(await preview(...args),[]);
   await q("update S.booking_settings set primary_technician_ids='{}' where id=1");
   assert.deepEqual(await preview(),[]);
   await q("update S.booking_settings set primary_technician_ids=$1 where id=1",['{'+[tech,second].join(',')+'}']);
   await assert.rejects(q("update S.booking_technicians set is_active=false where id=$1",[tech]),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
   assert.deepEqual(await preview(),[{minutes:3,names:['QA general inviter','QA general second']},{minutes:6,names:['QA owner']}]);
   await q("update S.booking_settings set primary_technician_ids=$1 where id=1",['{'+second+'}']);
   await q("update S.booking_technicians set is_active=false where id=$1",[tech]);
   assert.deepEqual(await preview(),[]);
   await q("update S.booking_technicians set is_active=true where id=$1",[tech]);
   await q("update S.booking_settings set primary_technician_ids=$1 where id=1",['{'+[tech,second].join(',')+'}']);
   await q("update S.members set status='disabled' where id=$1",[b]);
   assert.deepEqual(await preview(),[]);
   await q("update S.members set status='active' where id=$1",[b]);
   await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[t.id]);
   assert.deepEqual(await preview(),[]);
   await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[t.id]);
   const oldExpiry=(await one('select expires_at from platform_private.tenants where id=$1',[t.id])).expires_at;
   await q("update platform_private.tenants set expires_at=now()-interval '1 day' where id=$1",[t.id]);
   assert.deepEqual(await preview(),[]);
   await q("update platform_private.tenants set expires_at=$2 where id=$1",[t.id,oldExpiry]);
   assert.deepEqual(await preview(),[{minutes:3,names:['QA general inviter','QA general second']},{minutes:6,names:['QA owner']}]);
   for(const role of ['anon','authenticated','service_role'])assert.equal(
      (await one("select has_function_privilege($1,$2,'execute') ok",[role,s+'.booking_owner_friend_reward_preview(uuid,uuid,integer,uuid)'])).ok,role==='service_role');
   assert.equal((await one("select count(*)::int n from S.service_time_entries where request_id like 'friend-service:%' and member_id in ($1,$2)",[m,general])).n,0,'preview must not write credit');
   await db.exec(migration('20261227062200_booking_owner_activity_reward_preview.sql'));
   const actualService=await one("select id service_id, price_amount unit_price,duration_minutes,coalesce(service_type,'') service_type,counts_toward_membership from S.booking_services where id=$1",[svc]);
   const actualDraft=JSON.stringify([{...actualService,quantity:1}]);
   const aggregate=async(booking=null)=>(await one("select S.booking_owner_rewards_preview($1,$2,current_date+4,1,$3,30,$4) result",[b,tech,actualDraft,booking])).result;
   assert.deepEqual((await aggregate()).friendRewards,[{minutes:3,names:['QA general inviter','QA general second']},{minutes:6,names:['QA owner']}]);
   assert.deepEqual(await aggregate(aOwn),{});
   assert.deepEqual((await aggregate(editing)).friendRewards,[{minutes:6,names:['QA owner']}]);
   for(const role of ['anon','authenticated','service_role'])assert.equal(
     (await one("select has_function_privilege($1,$2,'execute') ok",[role,s+'.booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid)'])).ok,role==='service_role');
   // Future provisioning is intentionally exercised in
   // event-activity-booking-conditions.cjs, whose complete fixture supports
   // the older disabled-settlement installer without replacing its guard.
  });
  await tests.test('AC448-COMPANION-PREVIEW owner rate matches actual canonical companion settlement, not guest personal rate',async()=>{
   await db.exec(migration('20261227062300_booking_owner_companion_reward_preview.sql'));
   const actualService=await one("select id service_id,price_amount unit_price,duration_minutes,coalesce(service_type,'') service_type,counts_toward_membership from S.booking_services where id=$1",[svc]);
   const items=JSON.stringify([{...actualService,quantity:1}]);
   const date=(await one("select (current_date+5)::text d")).d;
   const ownerPreview=async(who=m,staff=second,party=2,bookingId=null)=>(await one("select S.booking_owner_rewards_preview($1,$2,$3,$4,$5,30,$6) result",[who,staff,date,party,items,bookingId])).result;
   assert.equal((await ownerPreview()).companionRate,30);
   assert.equal((await ownerPreview(m,ordinary)).companionRate,undefined);
   assert.equal((await ownerPreview(m,null)).companionRate,undefined);
   assert.equal((await ownerPreview(m,second,1)).companionRate,undefined);
   assert.equal((await ownerPreview(m,second,2,aOwn)).companionRate,undefined);
   const actual=(await one("select (S.create_group_booking_request_v2($1,$2,$3,$4,$5,'')).id id",
    ['BOOK-'+crypto.randomUUID(),m,date,'10:00',JSON.stringify([{...firstItem,technicianId:tech},ordinaryItem])])).id;
   await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,actual,m,JSON.stringify([{...firstItem,technicianId:tech},{...ordinaryItem,friendMemberId:b}])]);
   const predicted=Math.floor(actualService.duration_minutes*(await ownerPreview(m,tech,2,actual)).companionRate/100);
   assert.equal(predicted,9);
   assert.equal((await one("select count(*)::int n from S.companion_booking_service_credits where booking_id=$1",[actual])).n,0);
   const version=await confirm(actual);
   // The earlier valid expiry test revoked the root's original workbench.
   // Keep the old session denial, then obtain a fresh synthetic workbench.
   assert.equal((await one('select r.issued_at<=t.access_revoked_before invalid from platform_private.root_native_workbench_sessions r join platform_private.tenants t on t.id=r.tenant_id where r.session_hash=$1',[token])).invalid,true);
   await assert.rejects(complete(actual,version),/BUSINESS_FORBIDDEN/);
   token='b'.repeat(64);
   await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
    values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,root,t.id]);
   await complete(actual,version);
   assert.deepEqual(await q("select member_id,minutes from S.service_time_entries where request_id=$1",['companion-service:'+actual]),[{member_id:m,minutes:predicted}]);
   await assert.rejects(complete(actual,version),/BOOKING_CONFLICT/);
   assert.deepEqual(await q("select member_id,minutes from S.service_time_entries where request_id=$1",['companion-service:'+actual]),[{member_id:m,minutes:predicted}]);
   // This fixture's legacy create writer accepts the first configured tech.
   // The quote above independently established the second tech's same rate.
   const revoked=(await one("select (S.create_group_booking_request_v2($1,$2,$3,$4,$5,'')).id id",
    ['BOOK-'+crypto.randomUUID(),m,date,'12:00',JSON.stringify([{...firstItem,technicianId:tech},ordinaryItem])])).id;
   await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,revoked,m,JSON.stringify([{...firstItem,technicianId:tech},{...ordinaryItem,friendMemberId:b}])]);
   // Model the existing member removal operation's committed status from a
   // second device, then exercise the real completion transaction.
   await q("update S.member_friendships set status='removed',updated_at=now() where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[m,b]);
   const revokedVersion=await confirm(revoked);await complete(revoked,revokedVersion);
   assert.deepEqual(await q("select member_id,minutes from S.service_time_entries where request_id=$1",['companion-service:'+revoked]),[]);
   assert.equal((await one("select count(*)::int n from S.companion_booking_service_credits where booking_id=$1",[revoked])).n,0);
  });

  await tests.test('AC448-BOTH-01 both directions, same-store grouping and immutable prior bookings',async()=>{
   const credits=async()=>q('select * from S.friend_booking_service_credits order by booking_id,recommender_id');
   const book=async(who,time)=>(await one("select (S.create_group_booking_request_v2($1,$2,current_date+6,$3,$4,'')).id id",
     ['BOOK-'+crypto.randomUUID(),who,time,JSON.stringify([{...firstItem,technicianId:tech}])])).id;
   const awarded=async id=>q("select u.display_name name,e.minutes from S.service_time_entries e join S.members u on u.id=e.member_id where e.request_id like $1 order by u.display_name",['friend-service:'+id+':%']);
   const historical=await book(b,'14:00');
   await complete(historical,await confirm(historical));
   const paid=[{name:'QA general inviter',minutes:3},{name:'QA general second',minutes:3}];
   assert.deepEqual(await awarded(historical),paid,'only the original inviters under the previous policy');
   const old=await credits();
   assert.equal(old.filter(x=>x.booking_id===historical).length,2);
   const upgrade=migration('20261230024500_bidirectional_friend_rewards.sql');
   // An approval holds ROW EXCLUSIVE from its tenant INSERT until the
   // business provisioning transaction commits. Do not miss a new shop.
   await db.transaction(async tx=>{
    await tx.exec('lock table platform_private.tenants in row exclusive mode');
    await assert.rejects(db.exec(upgrade),{code:'55P03'});
   });
   await db.exec(upgrade);
   assert.deepEqual(await credits(),old);
   assert.deepEqual(await awarded(historical),paid);
   assert.deepEqual((await one('select '+other.runtime_schema+'.booking_owner_friend_reward_preview($1,$2,60,null) result',[b,tech])).result,[]);
   const names=async(who,staff=tech,minutes=60)=>(
    await one('select S.booking_owner_friend_reward_preview($1,$2,$3,null) result',[who,staff,minutes])).result;
   const passive=(await one("select id from S.members where display_name='QA passive friend'")).id;
   const general=(await one("select id from S.members where display_name='QA general inviter'")).id;
   assert.deepEqual(await names(b),[{minutes:6,names:['QA general inviter','QA general second','QA passive friend']}]);
   assert.deepEqual(await names(passive),[{minutes:6,names:['QA linked friend']}]);
   assert.deepEqual(await names(b,ordinary),[]);
   await q("update S.member_friendships set status='accepted',updated_at=now() where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[m,b]);
   assert.deepEqual(await names(m),[{minutes:6,names:['QA linked friend']}]);
   assert.deepEqual(await names(b),[{minutes:6,names:['QA general inviter','QA general second','QA passive friend']},{minutes:12,names:['QA owner']}]);
   assert.deepEqual(await credits(),old,'preview must not create/alter any credits');
   const a=await book(m,'10:00'),otherSide=await book(b,'12:00');
   const v=await confirm(a);
   assert.deepEqual(await awarded(a),[]);
   await complete(a,v);
   await assert.rejects(complete(a,v),/BOOKING_CONFLICT/);
   assert.deepEqual(await awarded(a),[{name:'QA linked friend',minutes:3}]);
   await q("update S.member_friendships set status='blocked',updated_at=now() where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[b,general]);
   await complete(otherSide,await confirm(otherSide));
   assert.deepEqual(await awarded(otherSide),[{name:'QA general second',minutes:3},{name:'QA owner',minutes:6},{name:'QA passive friend',minutes:3}]);
   // An old completion never picks up a newly eligible recipient or rate.
   await q('update S.membership_tier_settings set friend_booking_bonus_percent=99');
   const cfg=(await one('select version from platform_private.tenants where id=$1',[t.id])).version;
   const version=(await one('select updated_at::text from S.bookings where id=$1',[historical])).updated_at;
   const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:19}]}];
   const correct=async(expected=null)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
      [t.slug,token,historical,version,'AC448-OLD-FRIEND-CREDIT','QA historical attribution',JSON.stringify(parts),!!expected,expected&&JSON.stringify(expected),cfg])).rows[0].result.adjustment;
   });
   const quote=await correct();
   assert.equal(quote.friendBookingBonusMinutesDelta,-4);
   await correct(quote);
   assert.equal((await correct(quote)).alreadyApplied,true);
   assert.deepEqual((await credits()).filter(r=>r.booking_id===historical),old.filter(r=>r.booking_id===historical).map(r=>({...r,credited_minutes:1})));
  });

 }finally{await db.close();}
});
