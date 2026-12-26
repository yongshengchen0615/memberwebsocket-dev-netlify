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
  const token='a'.repeat(64);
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
  const trial=process.env.AC448_MINUTES_TRIAL==='1'
    ? fs.readFileSync(path.resolve(__dirname,'../../../../validation/448-owner-minutes-trial.sql'),'utf8') : '';
  if(trial){
    await db.exec(migration('20261226042000_booking_exclusive_required_offer_scope.sql'));
    await db.exec(trial);
  }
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
   if(trial){
    const history=async()=>({
     settled:await q('select booking_id,member_id,service_minutes,reward_details,correction_context from S.booking_completion_settlements order by booking_id'),
     ledgers:[await ledger(aOwn),await ledger(bOwn),await ledger(companion)]
    });
    const previous=await history();
    assert.equal(previous.settled.length,3);
    await db.exec(trial);
    assert.deepEqual(await history(),previous,'installing the tier guard must not change posted settlements or ledgers');
   }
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
  // #448 new policy RED on existing actual root completion. The preceding
  // #505 owner/companion and activity/correction assertions stay untouched.
  await q("update S.booking_settings set primary_technician_ids=ARRAY[]::uuid[] where id=1");
  await q("update S.membership_tier_settings set activity_bonus_percent=0,activity_bonus_points=0,friend_booking_bonus_percent=10");
  const ordinaryBooking=async(member,time)=>(await one("select (S.create_group_booking_request_v2($1,$2,current_date+4,$3,$4,'')).id id",
    ['BOOK-'+crypto.randomUUID(),member,time,JSON.stringify([ordinaryItem])])).id;
  await tests.test('AC448-006 no designation: actual ordinary completion retains base minutes but grants no booking point reward',async()=>{
   const id=await ordinaryBooking(m,'10:00'),version=await confirm(id);
   const result=await complete(id,version),evidence=await ledger(id);
   console.log('AC448-006 actual base '+JSON.stringify({serviceMinutes:result.settlement.serviceMinutes,points:evidence.points.map(x=>x.amount),friend:evidence.friend.map(x=>x.minutes)}));
   assert.equal(result.settlement.serviceMinutes,30,'ordinary completion retains its existing base service minutes');
   assert.deepEqual(evidence.minutes,[{member_id:m,minutes:30}]);
   assert.deepEqual(evidence.points,[],'no designated technician, no booking points');
   assert.deepEqual(evidence.friend,[]);
  });
  await tests.test('AC448-007 invited member ordinary completion has no referral bonus without designation',async()=>{
   const id=await ordinaryBooking(b,'12:00'),version=await confirm(id);
   const result=await complete(id,version),evidence=await ledger(id);
   console.log('AC448-007 actual base '+JSON.stringify({serviceMinutes:result.settlement.serviceMinutes,points:evidence.points.map(x=>x.amount),friend:evidence.friend.map(x=>x.minutes)}));
   assert.equal(result.settlement.serviceMinutes,30);
   assert.deepEqual(evidence.minutes,[{member_id:b,minutes:30}]);
   assert.deepEqual(evidence.friend,[],'the original inviter receives nothing for an ordinary non-designated booking');
   assert.deepEqual(evidence.points,[]);
  });

  // An actual service by the same technician on two separate bookings. Only
  // eligibility at completion differs. Keep the original cases above intact.
  if(!(await one("select to_regprocedure('platform_private.install_booking_exclusive_required_offer_scope(text)') is not null installed")).installed)
   await db.exec(migration('20261226042000_booking_exclusive_required_offer_scope.sql'));
  const setRoster=ids=>q('update S.booking_settings set primary_technician_ids=$1::uuid[] where id=1',
    ['{'+ids.join(',')+'}']);
  const inScope=async id=>(await one('select S.booking_benefit_in_scope($1) eligible',[id])).eligible;
  for(const restored of [false,true]){
   const scenario=restored?'AC448-ROSTER-RESTORED':'AC448-ROSTER-REMOVED';
   await tests.test(scenario+' eligibility is checked at completion and never recomputed on replay',async()=>{
    await setRoster([ordinary,tech]);
    const id=await ordinaryBooking(b,restored?'16:00':'14:00'),version=await confirm(id);
    assert.equal(await inScope(id),true);
    await setRoster([tech]);
    assert.equal(await inScope(id),false);
    if(restored)await setRoster([tech,ordinary]);
    assert.equal(await inScope(id),restored);
    const actualItems=()=>q(`select p.technician_id,i.service_id,i.unit_duration_minutes*i.quantity as minutes
      from S.booking_participants p join S.booking_participant_items i on i.participant_id=p.id
      where p.booking_id=$1 and p.position=1`,[id]);
    const booked=await actualItems();
    assert.deepEqual(booked,[{technician_id:ordinary,service_id:svc,minutes:30}]);
    const credits=()=>q('select recommender_id,bonus_percent,credited_minutes from S.friend_booking_service_credits where booking_id=$1',[id]);
    const totals=()=>one(`select
      (select coalesce(sum(minutes),0)::int from S.service_time_entries where member_id=$1) as invitee,
      (select coalesce(sum(minutes),0)::int from S.service_time_entries where member_id=$2) as inviter,
      coalesce((select stamps from S.point_balances where member_id=$1 and point_card_id=$3),0) as stamps`,[b,m,card]);
    const before=await totals();
    const result=await complete(id,version);
    const posted=await ledger(id),after=await totals(),attribution=await credits();
    assert.deepEqual(await actualItems(),booked);
    const settlement=()=>one('select member_id,service_minutes,reward_details,correction_context from S.booking_completion_settlements where booking_id=$1',[id]);
    const original=await settlement();
    assert.equal(original.member_id,b);
    assert.equal(original.service_minutes,result.settlement.serviceMinutes);
    // Invert eligibility after completion. Replaying the old version must
    // neither turn a prior miss into a grant nor claw back an earned award.
    await setRoster(restored?[tech]:[tech,ordinary]);
    assert.equal(await inScope(id),!restored);
    await assert.rejects(complete(id,version),/BOOKING_CONFLICT/);
    assert.deepEqual(await ledger(id),posted);
    assert.deepEqual(await settlement(),original);
    assert.deepEqual(await totals(),after);
    assert.deepEqual(await credits(),attribution);
    console.log(scenario,JSON.stringify({bookedMinutes:booked[0].minutes,serviceMinutes:original.service_minutes,
      timeEntries:posted.minutes.map(r=>r.minutes),points:posted.points.map(r=>r.amount),
      referral:posted.friend.map(r=>r.minutes),creditRows:attribution.map(r=>r.credited_minutes),
      replayUnchanged:true}));
    assert.deepEqual(posted.points,restored?[{member_id:b,amount:1}]:[]);
    assert.deepEqual(posted.friend,restored?[{member_id:m,minutes:3}]:[]);
    assert.equal(after.inviter-before.inviter,restored?3:0);
    assert.equal(after.stamps-before.stamps,restored?1:0);
    assert.equal(original.service_minutes,30,'confirmed 30-minute service retains base minutes independently of booking rewards');
    assert.deepEqual(posted.minutes,[{member_id:b,minutes:30}]);
    assert.equal(after.invitee-before.invitee,30);
    if(trial && !restored){
     // The original technician now qualifies again. A correction changes
     // service duration only, without granting previously unearned rewards.
     const {version:config}=await one('select version from platform_private.tenants where id=$1',[t.id]);
     const {updated_at:stamp}=await one('select updated_at::text from S.bookings where id=$1',[id]);
     const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:60}]}];
     const correct=expected=>db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      const args=[t.slug,token,id,stamp,'QA-448-SERVICE-ONLY-CORRECT','QA duration correction',
        JSON.stringify(parts),Boolean(expected),expected&&JSON.stringify(expected),config];
      return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',args)).rows[0].result.adjustment;
     });
     const plan=await correct(null);
     assert.equal(plan.serviceMinutesDelta,30);
     assert.deepEqual(plan.after.rewards,[]);
     assert.deepEqual(await totals(),after);
     await correct(plan);
     assert.equal((await correct(plan)).alreadyApplied,true);
     assert.deepEqual(await totals(),{...after,invitee:after.invitee+30});
     assert.deepEqual(await credits(),[]);
     console.log('AC448-ROSTER-REMOVED correction 30 -> 60: one +30 service adjustment, no points or referral');
    }
   });
  }
 }finally{await db.close();}
});
