const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
test('AC505-070 actual root settlement separately grants A and B own qualified services and frozen corrections',async(tests)=>{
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
  const bSecond={gender:'male',technicianId:tech,items:[{serviceId:svc,quantity:2}]};
  const booking=await create('10:00',[firstItem,bSecond]);
  await db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
  await db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await q("update S.booking_settings set primary_technician_ids=$1 where id=1",['{'+[tech,second].join(',')+'}']);
  await q('update S.members set booking_require_primary_technician=false where id=$1',[m]);
  await db.exec(migration('20261226040400_booking_activity_exclusive_normal_recipient.sql'));
  await db.exec(migration('20261226040500_booking_activity_exclusive_companion_bonus.sql'));
  try{await db.exec(migration('20261226040700_booking_activity_exclusive_multi_recipient.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
  await tests.test('AC505-C13 only the merchant transaction can reach private corrections, with original role and scope checks',async()=>{
   const signature='correct_completed_booking_request(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)';
   const contract=async name=>(await db.query(`select p.proowner,p.prosrc,p.proacl::text acl,p.proconfig,p.prosecdef,
    has_function_privilege('anon',p.oid,'EXECUTE') guest,
    has_function_privilege('authenticated',p.oid,'EXECUTE') member,
    has_function_privilege('service_role',p.oid,'EXECUTE') service
    from pg_proc p where p.oid=$1::regprocedure`,[name])).rows[0];
   const scopes=[s,other.runtime_schema];
   const before=await Promise.all(scopes.map(x=>contract(x+'.'+signature)));
   const rootBefore=await Promise.all(scopes.map(x=>contract(x+'.root_'+signature)));
   const upgrade=migration('20261229163000_booking_activity_exclusive_merchant_correction.sql');
   await db.exec(upgrade);
   for(const [i,scope] of scopes.entries()){
    const merchant=scope+'.'+signature;
    assert.deepEqual([before[i].guest,before[i].member,before[i].service],[false,false,true]);
    assert.deepEqual(before[i].proconfig,['search_path=""']);
    assert.deepEqual(await contract(merchant),{...before[i],prosecdef:true});
    assert.deepEqual(await contract(scope+'.root_'+signature),rootBefore[i]);
    await db.query('select platform_private.install_booking_activity_exclusive_multi_recipient($1)',[scope]);
    assert.deepEqual(await contract(merchant),{...before[i],prosecdef:true});
   }
   for(const name of ['require_companion_credit_membership(text)','booking_activity_exclusive_correct_additional_awards(text,uuid,text,text,text,jsonb,jsonb)','install_booking_activity_exclusive_multi_recipient(text)']){
    const permissions=await contract('platform_private.'+name);
    assert.deepEqual([permissions.guest,permissions.member,permissions.service],[false,false,false]);
   }
  });
  await db.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,booking,m,JSON.stringify([firstItem,{...bSecond,friendMemberId:b}])]);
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
  await tests.test('A and B own actual exclusive services yield separate normal awards, A companion only and exact replay',async()=>{
   const version=await confirm(booking);
   await complete(booking,version);
   const awards=await ledger(booking);
   assert.deepEqual(awards.minutes.map(x=>[x.member_id,x.minutes]).sort(),[[m,30],[b,60]].sort());
   assert.deepEqual(awards.points.map(x=>[x.member_id,x.amount]).sort(),[[m,1],[b,2]].sort());
   assert.deepEqual(await q('select member_id,minutes from S.service_time_entries where request_id=$1',['companion-service:'+booking]),[{member_id:m,minutes:6}]);
   assert.equal((await one('select count(*)::int n from S.friend_booking_rewards where booking_id=$1',[booking])).n,0);
   await assert.rejects(complete(booking,version),/BOOKING_CONFLICT/);
   assert.deepEqual(await ledger(booking),awards);
  });
  // Exercise #450 against the actual frozen #505 allocation. The transaction is
  // rolled back to leave the original correction assertions and balances intact.
  const verifyPayments=expected=>db.transaction(async tx=>{
   await tx.exec('savepoint payment_check');
   await tx.exec(migration('20261230064800_platinum_exchange.sql'));
   await tx.query(`insert into platform_private.platinum_exchange_settings(tenant_id,version,enabled,enabled_since,minutes,points,weekly_limit,cards)
     values($1,1,true,now()-interval '1 day',60,2,4,array[$2::uuid])`,[t.id,card]);
   await tx.query(`insert into platform_private.platinum_thresholds(tenant_id,effective_at,required_minutes)
     select $1,now()-interval '1 day',required_service_minutes from ${s}.membership_tier_settings where tier_key='platinum'`,[t.id]);
   for(const member of [m,b]){
    await tx.query(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id,created_at)
     select ${s}.new_public_id('SE'),$1,required_service_minutes,'Test','fixture',$2,now()-interval '1 day'
     from ${s}.membership_tier_settings where tier_key='platinum'`,[member,crypto.randomUUID()]);
   }
   const list=async()=>(await tx.query(`select platform_private.platinum_pending(t,now()-interval '1 day',$2,0) rows
    from platform_private.tenants t where t.id=$1`,[t.id,booking])).rows[0].rows;
   const pending=await list();
   assert.deepEqual(pending.map(r=>[r.memberId,r.minutes]).sort(),expected.sort());
   if(expected.length===2){
    const claim='QA-'+crypto.randomUUID().slice(0,12);
    await tx.query(`with coupon as (
      insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by)
       values($1,'Fixture','coupon','active','system','system') returning id)
      insert into ${s}.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
       select $1,id,$2,'coupon','Fixture' from coupon`,[claim,m]);
    await tx.query(`insert into ${s}.booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status)
     values($1,$2,'event',$3,'Fixture','pending')`,[booking,m,claim]);
    assert.deepEqual(await list(),[],'any pending coupon excludes the entire group');
    await tx.query(`update ${s}.booking_benefit_selections set status='cancelled' where booking_id=$1`,[booking]);
    assert.deepEqual(await list(),pending,'released selection restores only each recipient’s own minutes');
    await tx.query(`update ${s}.booking_participant_items set unit_price_amount=0 where participant_id=$1`,
      [pending.find(row=>row.memberId===m).participantId]);
    assert.deepEqual((await list()).map(r=>r.memberId),[b],'free service provides no paid minutes');
   }
   await tx.exec('rollback to savepoint payment_check');
  });
  await tests.test('AC450-011 regular minutes by participant, excluding bonuses, coupons and free service',
    ()=>verifyPayments([[m,30],[b,60]]));
  await tests.test('B correction uses original recipient and conversion, does not touch A normal, applies once',async()=>{
   const version=(await one('select updated_at::text from S.bookings where id=$1',[booking])).updated_at;
   const revision=(await one('select version from platform_private.tenants where id=$1',[t.id])).version;
   const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:30}]},{position:2,items:[]}];
   const call=async(apply=false,preview=null)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
      [t.slug,token,booking,version,'QA-EXCLUSIVE-MULTI-CORRECT','QA correction',JSON.stringify(parts),apply,preview&&JSON.stringify(preview),revision])).rows[0].result;
   });
   const read=async(id)=>(await one('select coalesce(sum(minutes),0)::int n from S.service_time_entries where member_id=$1',[id])).n;
   const points=async(id)=>(await one('select coalesce(sum(amount),0)::int n from S.point_entries where member_id=$1 and point_card_id=$2',[id,card])).n;
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b)],[36,60,1,2]);
   await q('update S.booking_service_type_rewards set minutes_per_point=60 where point_card_id=$1',[card]);
   await q("update S.member_friendships set status='blocked' where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)",[m,b]);
   const preview=(await call()).adjustment;
   const general=(await one("select S.correct_completed_booking_request($1,$2,$3,'QA-EXCLUSIVE-GENERAL-PREVIEW','QA correction',$4,false,null) r",[booking,version,owner,JSON.stringify(parts)])).r;
   assert.deepEqual(general,preview,'ordinary and root authorized preview share the same frozen recipient scope');
   // The merchant API uses the service role, unlike the fixture owner above.
   const merchant=(actor,apply=false,expected=null,items=parts)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(`select ${s}.correct_completed_booking_request($1,$2,$3,$4,$5,$6,$7,$8) result`,
      [booking,version,actor,'QA-EXCLUSIVE-MERCHANT-CORRECT','QA correction',JSON.stringify(items),apply,expected&&JSON.stringify(expected)])).rows[0].result;
   });
   const keepB=[{position:1,items:[{serviceId:svc,quantity:1,minutes:15}]},{position:2,items:[{serviceId:svc,quantity:2,minutes:30}]}];
   const unchangedCompanion=(await one("select S.correct_completed_booking_request($1,$2,$3,'QA-EXCLUSIVE-KEEP-B','QA correction',$4,false,null) r",[booking,version,owner,JSON.stringify(keepB)])).r;
   assert.deepEqual(await merchant(owner,false,null,keepB),unchangedCompanion,'AC505-C13 normal service correction keeps B awards');
   assert.deepEqual(await merchant(owner),preview,'AC505-C13 service role reads the merchant preview');
   await assert.rejects(merchant(memberLine),/ADMIN_REQUIRED/);
   await assert.rejects(db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query(`select ${other.runtime_schema}.correct_completed_booking_request($1,$2,$3,$4,$5,$6,false,null)`,
      [booking,version,owner,'QA-OTHER-MERCHANT-CORRECT','QA correction',JSON.stringify(parts)]);
   }),/BOOKING_NOT_EDITABLE/);
   // Exercise the real merchant write and idempotent replay inside an outer
   // rollback, keeping the original root write and all its assertions intact.
   const rollback=new Error('end merchant transaction');
   await assert.rejects(db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    const apply=async()=>(await tx.query(`select ${s}.correct_completed_booking_request($1,$2,$3,$4,$5,$6,true,$7) result`,
      [booking,version,owner,'QA-EXCLUSIVE-MERCHANT-CORRECT','QA correction',JSON.stringify(parts),JSON.stringify(preview)])).rows[0].result;
    const adjusted=await apply();
    assert.deepEqual(adjusted.pointDeltas,preview.pointDeltas);
    assert.equal((await apply()).alreadyApplied,true);
    const counts=(await tx.query(`select (select count(*)::int from ${s}.booking_completion_adjustments where booking_id=$1) adjustments,
      (select sum(amount)::int from ${s}.point_entries where member_id=$2 and point_card_id=$3) points`,[booking,b,card])).rows[0];
    assert.deepEqual(counts,{adjustments:1,points:0});
    throw rollback;
   }),error=>error===rollback);
   assert.equal((await one('select count(*)::int n from S.booking_completion_adjustments where booking_id=$1',[booking])).n,0);
   assert.equal(preview.serviceMinutesDelta,0,'A base normal unchanged');
   assert.equal(preview.companionBookingBonusMinutesDelta,-6);
   assert.deepEqual(preview.pointDeltas.map(x=>[x.memberId,x.delta]),[[b,-2]]);
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b)],[36,60,1,2]);
   const beforeBalance=async()=>(await one('select stamps from S.point_balances where member_id=$1 and point_card_id=$2',[b,card])).stamps;
   assert.equal(await beforeBalance(),2);
   await q("insert into S.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type,reference_type,reference_id) values('PE-QA-EXCLUSIVE-OTHER-USE',$1,$2,-1,'Synthetic other use',$3,'QA-OTHER-USE','adjustment','booking',$4)",[b,card,owner,booking]);
   await q('update S.point_balances set stamps=1 where member_id=$1 and point_card_id=$2',[b,card]);
   await assert.rejects(call(true,preview),/INSUFFICIENT_POINTS/);
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b),await beforeBalance()],[36,60,1,1,1]);
   await q("insert into S.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type,reference_type,reference_id) values('PE-QA-EXCLUSIVE-OTHER-RESTORE',$1,$2,1,'Synthetic other restore',$3,'QA-OTHER-RESTORE','adjustment','booking',$4)",[b,card,owner,booking]);
   await q('update S.point_balances set stamps=2 where member_id=$1 and point_card_id=$2',[b,card]);
   await assert.rejects(call(true,{...preview,pointDeltas:preview.pointDeltas.map(x=>({...x,delta:-1}))}),/CORRECTION_PREVIEW_STALE/);
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b),await beforeBalance()],[36,60,1,2,2]);
   await call(true,preview);
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b)],[30,0,1,0]);
   assert.equal((await call(true,preview)).adjustment.alreadyApplied,true);
   assert.deepEqual([await read(m),await read(b),await points(m),await points(b)],[30,0,1,0]);
  });
  await tests.test('AC450-011 corrected-away companion cannot be confirmed',()=>verifyPayments([[m,30]]));
 }finally{await db.close();}
});
