const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const {pathToFileURL}=require('node:url');
const root=path.join(__dirname,'../../..');

async function setup(){
 const api=fs.readFileSync(path.join(root,'supabase/functions/booking-group-slots-api/index.ts'),'utf8');
 const readFn=(start,end)=>{const pos=api.indexOf(start),last=api.indexOf(end,pos);assert.ok(pos>=0&&last>pos);return api.slice(pos,last);};
 const {activityExclusiveTechnicianIds}=await import(pathToFileURL(path.join(root,'supabase/functions/_shared/member-booking-technician-policy.mjs')));
 let contextValue={features:{membership:true,booking:true},entitlements:{}};
 const context={activityExclusiveTechnicianIds,businessContext:()=>contextValue,
  AbortController,TextEncoder,ReadableStream,Response,cors:()=>({}),setTimeout,clearTimeout};
 vm.createContext(context);
 vm.runInContext(stripTypeScriptTypes(readFn('async function readOwnerRewardPreview(','serveBusiness('),{mode:'strip'}),context);
 return {context,setContext:value=>{contextValue=value;}};
}
const plain=value=>JSON.parse(JSON.stringify(value));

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
  await db.exec(migration('20261227062300_booking_owner_companion_reward_preview.sql'));
  // Two eligible inviters only. Keep the other permissions/consent/cross-tenant controls.
  await q("update S.member_friendships set status='removed' where requested_by=$1",[general2]);
  await q("update S.members set display_name=case when id=$1 then '合成甲' else '合成乙' end where id in ($1,$2)",[general,m]);
  await q("update S.membership_tier_settings set friend_booking_bonus_percent=case when tier_key='silver' then 11 else 10 end, companion_booking_bonus_percent=case when tier_key='silver' then 10 else 30 end");
  await q('update S.booking_settings set max_party_size=3 where id=1');
  const rates=async x=>one('select tier_key,friend_booking_bonus_percent invitation,companion_booking_bonus_percent companion from S.membership_tier_settings where tier_key=S.current_tier_key($1)',[x]);
  assert.deepEqual(await rates(general),{tier_key:'general',invitation:10,companion:30});
  assert.deepEqual(await rates(m),{tier_key:'silver',invitation:11,companion:10});
  const services={};
  for(const dur of [40,60,90])services[dur]=await one("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by,counts_toward_membership) values($1,$2,100,'QA',$3,true) returning id,is_active,price_amount,service_type,duration_minutes,counts_toward_membership",['合成'+dur,dur,owner]);
  const snapshots=()=>q("select count(*)::int n,coalesce(sum(minutes),0)::int total from S.service_time_entries");
  const before=await snapshots();
  const expected=[{minutes:4,names:['合成甲']},{minutes:4,names:['合成乙']}];
  assert.deepEqual(await preview(b,second,40),expected);
  assert.deepEqual(await preview(b,second,40,null,other.runtime_schema),[]);
  assert.deepEqual(await preview(b,ordinary,40),[]);
  assert.deepEqual(await preview(b,second,40,editing),[expected[1]]);
  const {context,setContext}=await setup();
  const date=(await one("select (current_date+5)::text d")).d;
  const person=(duration,technicianId)=>({technicianId,items:[{serviceId:services[duration].id,quantity:1}],services:[services[duration]]});
  const active=async(ownerId,staff=second,legs=[],schema=s)=>{
   const staffParticipants=[person(40,staff),...legs.map((min,i)=>person(min,i===0?tech:ordinary))];
   const group={settings:{primary_technician_id:tech,primary_technician_ids:[tech,second]},participants:staffParticipants.map(()=>({})),staffParticipants};
   let called=0;
   const api={rpc:(key,args)=>{
    called++;assert.equal(key,'booking_owner_rewards_preview');assert.equal(args.p_owner,ownerId);
    assert.equal(args.p_service_minutes,40);assert.equal(args.p_party,legs.length+1);
    return {abortSignal:async signal=>{
     const row=await db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      return (await tx.query('select '+schema+'.booking_owner_rewards_preview($1,$2,$3,$4,$5,$6,$7) result',[args.p_owner,args.p_technician,args.p_date,args.p_party,JSON.stringify(args.p_items),args.p_service_minutes,args.p_booking])).rows[0];
     });
     assert.equal(signal.aborted,false);
     return {data:row.result};
    }};
   }};
   const out=await context.readOwnerRewardPreview(api,{id:ownerId},group,date,'',true);
   return {called,value:out&&plain(out)};
  };
  const invited=await active(b);
  assert.equal(invited.called,1);
  assert.deepEqual(invited.value.friendRewards,expected);
  assert.deepEqual((await active(general)).value?.friendRewards,undefined);
  assert.deepEqual((await active(b,second,[],other.runtime_schema)).value?.friendRewards,undefined);
  assert.deepEqual(await active(b,ordinary),{called:0,value:undefined});
  setContext({features:{booking:true,membership:false},entitlements:{}});
  assert.deepEqual(await active(b),{called:0,value:undefined});
  setContext({features:{booking:true,membership:true},entitlements:{}});
  console.log('PROOF-448-FRIEND',JSON.stringify(invited.value.friendRewards),'real 40 at 10/11 percent; no tier, id, disabled, different member or cross-shop disclosure');
  for(const legs of [[60,90],[60]]){
    const view=await active(m,second,legs);
    assert.equal(view.called,1);
    assert.equal(view.value.companionRate,10);
    assert.deepEqual(view.value.companionMinutesByPosition,legs);
    const estimate=Math.floor(view.value.companionMinutesByPosition.reduce((n,x)=>n+x,0)*view.value.companionRate/100);
    assert.equal(estimate,legs.length===2?15:6);
    console.log('PROOF-448-OWNER',JSON.stringify({legs,rate:view.value.companionRate,estimate}));
    assert.deepEqual(await active(m,ordinary,legs),{called:0,value:undefined});
  }
  assert.deepEqual(await snapshots(),before);
  console.log('PROOF-448-ELIGIBILITY ordinary owner receives no preview even with qualifying guest; zero service time changes');

  });
 }finally{await db.close();}
});
