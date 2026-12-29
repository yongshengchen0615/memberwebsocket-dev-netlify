const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./business-runtime-fixture.cjs');

const migration = name => fs.readFileSync(path.resolve(__dirname, '../../supabase/migrations', name), 'utf8');
const tiers = ['general','silver','gold','platinum'];
const input = rows => rows.map((row,i)=>({
  tierKey:tiers[i], styleKey:'forest', requiredServiceMinutes:i*60,
  expectedUpdatedAt:row?.expectedUpdatedAt ?? row?.updatedAt,
  pointTicketsPerUse:i+2, eventTicketsPerDay:i+3,
  maxOnlineBookingDays:14, minOnlineBookingDays:2, activityBonusPercent:5, activityBonusPoints:1,
}));

test('typed ticket settings save independently across native root, merchant tiers, and newly provisioned merchants', async () => {
  const usePostgres = process.env.CI === 'true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h = await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  try {
    const id = crypto.randomUUID().slice(0,8);
    const active = await h.approve('U'+'2'.repeat(32),'typed-tier-active-'+id);
    const closed = await h.approve('U'+'3'.repeat(32),'typed-tier-closed-'+id,{membership:false,booking:true,points:true,events:true,calendar:false,integrations:false,testing:false,usage:false});
    for(const name of ['20261129102000_tier_privileges.sql','20261129130000_monthly_tier_privilege_visibility.sql','20261130062000_tier_min_online_booking_days.sql']) await h.db.exec(migration(name));
    await h.db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
    const authority = migration('20261205164000_root_merchant_settings_authority.sql');
    await h.db.exec(authority.slice(0,authority.indexOf("-- Use the established narrow root summary")));
    await h.db.exec(migration('20261205164050_root_merchant_membership_tiers.sql'));
    const drafts = migration('20261205164529_root_preconfigure_membership_tiers.sql');
    await h.db.exec(drafts.slice(0,drafts.indexOf('DO $patch$')));
    await h.db.exec(migration('20261205164552_tier_ticket_category_limits.sql'));
    await h.db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql'));
    await h.db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
    const issuedAt = new Date().toISOString();
    const root = async (tenant,settings=null) => (await h.db.query(
      'select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) as r',
      [h.root,tenant.slug,issuedAt,settings && JSON.stringify(settings)])).rows[0].r.tiers;
    const seed = await root(active);
    assert.ok(seed.every(r=>Object.hasOwn(r,'pointTicketsPerUse') && Object.hasOwn(r,'eventTicketsPerDay')));
    assert.ok(seed.every(r=>!Object.hasOwn(r,'usableTicketsPerBooking')));
    const settings = input(seed);
    const saved = await root(active,settings);
    assert.deepEqual(saved.map(r=>[r.pointTicketsPerUse,r.eventTicketsPerDay]),[[2,3],[3,4],[4,5],[5,6]]);
    assert.equal(saved[2].activityBonusPercent,5);
    assert.equal(saved[2].minOnlineBookingDays,2);
    await assert.rejects(root(active,settings),/PLATFORM_CONFLICT/);
    const invalid = input(await root(active));
    invalid[3].eventTicketsPerDay=51;
    await assert.rejects(root(active,invalid),/INVALID_TIER_PRIVILEGES/);
    assert.equal((await root(active))[3].eventTicketsPerDay,6);
    const scope = active.runtime_schema;
    const member = (await h.db.query(`insert into ${scope}.members
      (line_user_id,member_code,status,membership_status,is_test_account)
      values($1,$2,'active','active',true) returning id`,['U'+'5'.repeat(32),'CI-'+id])).rows[0].id;
    const caps = async () => (await h.db.query('select '+scope+'.member_ticket_category_caps($1) as caps',[member])).rows[0].caps;
    await h.db.exec(`insert into ${scope}.point_card_settings(id,max_tickets_per_redemption,updated_by)
      values(1,8,'test') on conflict(id) do update set max_tickets_per_redemption=excluded.max_tickets_per_redemption;
      insert into ${scope}.event_ticket_settings(id,max_tickets_per_day,updated_by)
      values(1,6,'test') on conflict(id) do update set max_tickets_per_day=excluded.max_tickets_per_day;`);
    assert.deepEqual(await caps(),{pointTicketsPerUse:2,eventTicketsPerDay:3});
    await h.db.exec(`update ${scope}.event_ticket_settings set max_tickets_per_day=1 where id=1;`);
    assert.deepEqual(await caps(),{pointTicketsPerUse:2,eventTicketsPerDay:1});
    const day = (await h.db.query('select '+scope+'.booking_event_ticket_daily_usage($1,$2,null) as n',[member,'2026-12-23'])).rows[0].n;
    assert.equal(day,0);

    // Retained data from the old aggregate setting must not constrain the
    // independent categories on an existing merchant.
    await h.db.exec(`update ${scope}.membership_tier_settings set usable_tickets_per_booking=1 where tier_key='general'`);
    await h.db.exec(`insert into ${scope}.booking_service_types(name) values('Synthetic type')`);
    const service = (await h.db.query(`insert into ${scope}.booking_services(title,created_by,service_type)
      values('Synthetic service','test','Synthetic type') returning id`)).rows[0].id;
    const booking = async (date,time) => (await h.db.query(`with booked as (
      insert into ${scope}.bookings(request_id,service_id,member_id,booking_date,start_time,end_time,technician_id)
      values($1,$2,$3,$4,$5::time,$5::time+interval '30 min',null) returning id
    ) insert into ${scope}.booking_items(booking_id,service_id,service_title,unit_duration_minutes)
      select booked.id,service.id,service.title,service.duration_minutes
      from booked cross join ${scope}.booking_services service
      where service.id in ($2,'00000000-0000-4000-8000-000000000010'::uuid)
      returning booking_id as id`,
      ['QA-'+crypto.randomUUID(),service,member,date,time])).rows[0].id;

    const card = (await h.db.query(`insert into ${scope}.point_cards(card_id,title,status,created_by,updated_by)
      values('QA-POINT','Synthetic points','active','test','test') returning id`)).rows[0].id;
    await h.db.query(`insert into ${scope}.point_balances(member_id,point_card_id,stamps) values($1,$2,20)`,[member,card]);
    for(const n of [1,2,3,9,10]){
      const offer = (await h.db.query(`insert into ${scope}.event_tickets
        (event_ticket_id,title,ticket_type,status,created_by,updated_by)
        values($1,'Synthetic event','coupon','active','test','test') returning id`,['QA-EVT-'+n])).rows[0].id;
      await h.db.query(`insert into ${scope}.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
        values($1,$2,$3,2,'coupon','Synthetic point')`,['PT-'+n,member,card]);
      await h.db.query(`insert into ${scope}.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
        values($1,$2,$3,'coupon','Synthetic event')`,['E-'+n,offer,member]);
    }
    const select = async (id,kind,ref) => h.db.query(`insert into ${scope}.booking_benefit_selections
      (booking_id,member_id,benefit_kind,benefit_ref) values($1,$2,$3,$4)`,[id,member,kind,ref]);
    const taipeiToday=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
    const dayOffset=n=>new Date(Date.parse(taipeiToday+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
    const date=dayOffset(5);
    const first=await booking(date,'10:00'), second=await booking(date,'11:00'), next=await booking(dayOffset(6),'11:00');
    await select(first,'points','PT-1');
    await select(first,'event','E-1');
    await select(first,'points','PT-2');
    await assert.rejects(select(first,'points','PT-3'),/POINT_TICKET_SELECTION_LIMIT_EXCEEDED/);
    await assert.rejects(select(second,'event','E-2'),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    await select(next,'event','E-3');
    await h.db.query(`update ${scope}.bookings set cancellation_requested_at=now(),
      cancellation_requested_by='test',cancellation_source_status='pending' where id=$1`,[first]);
    await assert.rejects(select(second,'event','E-2'),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    await h.db.query(`update ${scope}.bookings set status='cancelled',cancellation_decision='approved',
      cancellation_reviewed_at=now(),cancellation_reviewed_by='test',cancelled_by='test',cancelled_at=now()
      where id=$1`,[first]);
    await select(second,'event','E-2');
    const useOnDay = async ref => h.db.query(`update ${scope}.event_ticket_claims
      set status='used',used_at=($2::date::timestamp+interval '12 hours') AT TIME ZONE 'Asia/Taipei'
      where member_id=$1 and claim_id=$3`,[member,date,ref]);
    await assert.rejects(useOnDay('E-1'),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    // A fresh direct-to-booking redemption and its redeemed row belong
    // to the same transaction; that row is not a prior reservation.
    await assert.rejects(h.db.exec(`begin;
      update ${scope}.event_ticket_claims set status='used',
        used_at=('${date}'::date::timestamp+interval '12 hours') AT TIME ZONE 'Asia/Taipei' where claim_id='E-1';
      insert into ${scope}.booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,status)
        values('${second}','${member}','event','E-1','redeemed');
      commit;`),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    await useOnDay('E-2');
    assert.equal((await h.db.query('select '+scope+'.booking_event_ticket_daily_usage($1,$2,null) as n',
      [member,date])).rows[0].n,1,'redeeming the reserved claim is not a second use');
    await assert.rejects(h.db.query(`update ${scope}.bookings set booking_date=$2 where id=$1`,
      [next,date]),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    for (const n of [4,5,6,7,8]) await h.db.query(`insert into ${scope}.point_tickets
      (ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
      values($1,$2,$3,2,'coupon','Synthetic point')`,['PT-'+n,member,card]);
    await assert.rejects(h.db.query(`select ${scope}.redeem_point_tickets($1,ARRAY['PT-4','PT-5','PT-6'],$2)`,
      ['U'+'5'.repeat(32),'test-redemption-'+id]),/TICKET_BATCH_LIMIT_EXCEEDED/);
    await h.db.exec(`update ${scope}.event_ticket_settings set max_tickets_per_day=6 where id=1;`);
    const todayQuota = (await h.db.query(`select ${scope}.count_today_usable_event_tickets($1) as r`,['U'+'5'.repeat(32)])).rows[0].r;
    assert.equal(todayQuota.maxTicketsPerDay,3);
    const settleDate=dayOffset(7), reservedBooking=await booking(settleDate,'10:00');
    await select(reservedBooking,'event','E-9');
    await select(reservedBooking,'event','E-10');
    await h.db.exec(`update ${scope}.membership_tier_settings set event_tickets_per_day=1 where tier_key='general';`);
    await h.db.exec(`begin;
      update ${scope}.event_ticket_claims set status='used',used_at=('${settleDate}'::date::timestamp+interval '12 hours') AT TIME ZONE 'Asia/Taipei'
        where claim_id in ('E-9','E-10');
      update ${scope}.booking_benefit_selections set status='redeemed'
        where booking_id='${reservedBooking}' and benefit_kind='event';
      commit;`);
    assert.equal((await h.db.query(`select count(*)::int as n from ${scope}.booking_benefit_selections
      where booking_id=$1 and settled_event_reservation_date=$2`,[reservedBooking,settleDate])).rows[0].n,2);
    await h.db.exec(`update ${scope}.membership_tier_settings set event_tickets_per_day=3 where tier_key='general';`);

    const pointBooking=await booking(dayOffset(3),'10:00');
    await select(pointBooking,'points','PT-4');
    await select(pointBooking,'points','PT-5');
    const confirmed=(await h.db.query(`update ${scope}.bookings set status='confirmed' where id=$1 returning updated_at`,[pointBooking])).rows[0];
    await h.db.exec(`update ${scope}.membership_tier_settings set point_tickets_per_use=1 where tier_key='general'`);
    assert.equal((await h.db.query('select has_function_privilege($1,$2,$3) as allowed',
      ['service_role',scope+'.redeem_point_tickets_internal(text,text[],text,boolean)','EXECUTE'])).rows[0].allowed,false);
    await h.db.query(`select ${scope}.complete_booking_with_benefits_request($1,$2,'test','')`,[pointBooking,confirmed.updated_at]);
    assert.equal((await h.db.query(`select count(*)::int as n from ${scope}.booking_benefit_selections
      where booking_id=$1 and benefit_kind='points' and status='redeemed'`,[pointBooking])).rows[0].n,2);
    const pointBatch = [6,7,8].map(n=>({kind:'points',id:'PT-'+n}));
    await assert.rejects(h.db.query(`select ${scope}.validate_snapshot_ticket_selection($1,null,$2::jsonb,null)`,
      [member,JSON.stringify(pointBatch)]),/TICKET_BATCH_LIMIT_EXCEEDED/);

    const draft = async (payload=null) => (await h.db.query(`
      select platform_private.root_closed_member_tiers(t,$2::jsonb,$3::jsonb) as r
      from platform_private.tenants t where t.id=$1`,
      [closed.id,JSON.stringify({actor:h.root,issuedAt,sessionExpiresAt:'2099-01-01T00:00:00Z'}),
        payload && JSON.stringify(payload)])).rows[0].r;
    const draftInput = input((await draft()).tierSettings);
    draftInput[0].pointTicketsPerUse=9;
    const staged = await draft({draftOnly:true,tierSettings:draftInput});
    assert.equal(staged.tierSettings[0].pointTicketsPerUse,9);
    assert.equal(staged.tierSettings[0].eventTicketsPerDay,3);
    assert.equal((await h.db.query('select point_tickets_per_use as n from '+closed.runtime_schema+".membership_tier_settings where tier_key='general'")).rows[0].n,null);
    assert.equal((await root(active))[0].pointTicketsPerUse,1);
    await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[closed.id]);
    const activated=await root(closed);
    assert.equal(activated[0].pointTicketsPerUse,9);
    assert.equal(activated[0].eventTicketsPerDay,3);

    const future = await h.approve('U'+'4'.repeat(32),'typed-tier-future-'+id);
    assert.ok((await h.db.query('select to_regclass($1) v',
      [future.runtime_schema+'.friend_booking_service_credits'])).rows[0].v);
    const columns=(await h.db.query(`select column_name from information_schema.columns
      where table_schema=$1 and table_name='membership_tier_settings'
        and column_name in ('point_tickets_per_use','event_tickets_per_day') order by column_name`,[future.runtime_schema])).rows;
    assert.deepEqual(columns.map(r=>r.column_name),['event_tickets_per_day','point_tickets_per_use']);
    assert.equal((await h.db.query("select has_function_privilege('authenticated',$1,'EXECUTE') as allowed",
      [future.runtime_schema+'.save_tier_settings_with_privileges(text,jsonb)'])).rows[0].allowed,false);

    if (usePostgres) {
      await h.db.exec(`update ${scope}.event_ticket_settings set max_tickets_per_day=1 where id=1`);
      const raceDay=dayOffset(8);
      const ids=[await booking(raceDay,'10:00'),await booking(raceDay,'11:00')];
      for (const n of [4,5]) {
        const offer=(await h.db.query(`insert into ${scope}.event_tickets
          (event_ticket_id,title,ticket_type,status,created_by,updated_by)
          values($1,'Race event','coupon','active','test','test') returning id`,['QA-EVT-'+n])).rows[0].id;
        await h.db.query(`insert into ${scope}.event_ticket_claims
          (claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
          values($1,$2,$3,'coupon','Race event')`,['E-'+n,offer,member]);
      }
      const clients=await Promise.all([h.db.connect(),h.db.connect()]);
      await Promise.all(clients.map(client=>client.query('BEGIN')));
      await Promise.all(clients.map((client,i)=>client.query(`insert into ${scope}.booking_benefit_selections
        (booking_id,member_id,benefit_kind,benefit_ref) values($1,$2,'event',$3)`,[ids[i],member,'E-'+(i+4)])));
      const results=await Promise.allSettled(clients.map(client=>client.query('COMMIT')));
      assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
      assert.match(String(results.find(x=>x.status==='rejected').reason),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
      assert.equal((await h.db.query('select '+scope+'.booking_event_ticket_daily_usage($1,$2,null) as n',
        [member,raceDay])).rows[0].n,1);
    }

  } finally { await h.db.close(); }
});

async function installTierSettings(db) {
  for(const name of ['20261129102000_tier_privileges.sql','20261129130000_monthly_tier_privilege_visibility.sql','20261130062000_tier_min_online_booking_days.sql'])await db.exec(migration(name));
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  const authority=migration('20261205164000_root_merchant_settings_authority.sql');
  await db.exec(authority.slice(0,authority.indexOf("-- Use the established narrow root summary")));
  await db.exec(migration('20261205164050_root_merchant_membership_tiers.sql'));
  const drafts=migration('20261205164529_root_preconfigure_membership_tiers.sql');
  await db.exec(drafts.slice(0,drafts.indexOf('DO $patch$')));
  await db.exec(migration('20261205164552_tier_ticket_category_limits.sql'));
  await db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql'));
  await db.exec(migration('20261224006900_companion_booking_bonus_settings.sql'));
}

test('AC447-001: ticket settings retain zero, null and stricter caps across native, root, draft and new tenant writes',async()=>{
  const usePostgres=process.env.CI==='true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h=await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  const db=h.db, one=(sql,args=[])=>db.query(sql,args).then(r=>r.rows[0]);
  const actor='U'+'2'.repeat(32), issuedAt=new Date().toISOString();
  const root=async(tenant,settings=null)=>(await one('select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) r',
    [h.root,tenant.slug,issuedAt,settings&&JSON.stringify(settings)])).r.tiers;
  const fields=rows=>rows.map(r=>[r.pointTicketsPerUse,r.eventTicketsPerDay]);
  const values=[[0,null],[null,0],[2,1],[50,50]];
  const zeroInput=rows=>input(rows).map((row,i)=>({...row,pointTicketsPerUse:values[i][0],eventTicketsPerDay:values[i][1]}));
  const oldInput=rows=>input(rows).map(({pointTicketsPerUse,eventTicketsPerDay,...legacy})=>legacy);
  try{
    const active=await h.approve(actor,'daily-caps-active'), s=active.runtime_schema;
    const closed=await h.approve('U'+'3'.repeat(32),'daily-caps-draft',{membership:false,booking:true,points:true,events:true,calendar:false,integrations:false,testing:false,usage:false});
    await installTierSettings(db);
    const before=await root(active,input(await root(active)));
    // Apply the candidate after a merchant already has positive limits.
    await db.exec(migration('20261226010700_tier_daily_ticket_settings.sql'));
    assert.deepEqual(await root(active),before);
    const request=zeroInput(await root(active));
    assert.deepEqual(fields(await root(active,request)),values);
    await assert.rejects(root(active,request),/PLATFORM_CONFLICT/);
    const native=rows=>one('select '+s+'.save_tier_settings_with_privileges($1,$2)',[actor,JSON.stringify(rows)]);
    await native(oldInput(await root(active)));
    assert.deepEqual(fields(await root(active)),values);
    for(const field of ['pointTicketsPerUse','eventTicketsPerDay']){
      for(const bad of [-1,51,1.5,'0']){
        const invalid=zeroInput(await root(active));
        invalid[2][field]=bad;
        await assert.rejects(native(invalid),/INVALID_TIER_PRIVILEGES/);
      }
    }
    const update=zeroInput(await root(active));
    update[0].eventTicketsPerDay=0;
    await native(update);
    await assert.rejects(native(update),/CONFLICT/);
    assert.deepEqual(fields(await root(active))[0],[0,0]);
    const member=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
      values($1,'QA-447','active','active',true) returning id`,['U'+'5'.repeat(32)])).id;
    const caps=async()=>(await one('select '+s+'.member_ticket_category_caps($1) r',[member])).r;
    await db.exec(`insert into ${s}.point_card_settings(id,max_tickets_per_redemption,updated_by)
      values(1,5,'test') on conflict(id) do update set max_tickets_per_redemption=5;
      insert into ${s}.event_ticket_settings(id,max_tickets_per_day,updated_by)
      values(1,3,'test') on conflict(id) do update set max_tickets_per_day=3;`);
    assert.deepEqual(await caps(),{pointTicketsPerUse:5,eventTicketsPerDay:3});
    const clear=zeroInput(await root(active));
    clear[0].pointTicketsPerUse=null;
    await native(clear);
    assert.deepEqual(fields(await root(active))[0],[null,null]);
    assert.deepEqual(await caps(),{pointTicketsPerUse:5,eventTicketsPerDay:3});
    await db.exec(`update ${s}.point_card_settings set max_tickets_per_redemption=0;
      update ${s}.event_ticket_settings set max_tickets_per_day=0;`);
    assert.deepEqual(await caps(),{pointTicketsPerUse:0,eventTicketsPerDay:0});
    await native(input(await root(active)));
    assert.deepEqual(await caps(),{pointTicketsPerUse:2,eventTicketsPerDay:3});
    const draft=async(settings=null)=>(await one(`select platform_private.root_closed_member_tiers(t,$2::jsonb,$3::jsonb) r
      from platform_private.tenants t where id=$1`,[closed.id,JSON.stringify({actor:h.root,issuedAt,
        sessionExpiresAt:'2099-01-01T00:00:00Z'}),settings&&JSON.stringify({draftOnly:true,tierSettings:settings})])).r.tierSettings;
    const staged=zeroInput(await draft());
    assert.deepEqual(fields(await draft(staged)),values);
    await assert.rejects(draft(staged),/PLATFORM_CONFLICT/);
    assert.deepEqual(fields(await draft(oldInput(await draft()))),values);
    assert.equal((await one(`select count(*)::int n from ${closed.runtime_schema}.membership_tier_settings
      where point_tickets_per_use is not null or event_tickets_per_day is not null`)).n,0);
    await one("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[closed.id]);
    assert.deepEqual(fields(await root(closed)),values);
    const future=await h.approve('U'+'4'.repeat(32),'daily-caps-new');
    assert.deepEqual(fields(await root(future,zeroInput(await root(future)))),values);
    assert.deepEqual(fields(await root(active)),fields(before));
    for(const role of ['anon','authenticated']){
      assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') ok",
        [role,future.runtime_schema+'.save_tier_settings_with_privileges(text,jsonb)'])).ok,false);
    }
  }finally{await db.close();}
});

test('AC-004: the friend booking service bonus rate is separate, validated and preserved across legacy writes',async()=>{
  const usePostgres = process.env.CI==='true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h=await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  const one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
  try{
    const active=await h.approve('U'+'2'.repeat(32),'friend-tier-active');
    const closed=await h.approve('U'+'3'.repeat(32),'friend-tier-closed',{membership:false,booking:true,points:true,events:true,calendar:false,integrations:false,testing:false,usage:false});
    await installTierSettings(h.db);
    const issuedAt=new Date().toISOString();
    const root=async(tenant,settings=null)=>(await one('select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) r',
      [h.root,tenant.slug,issuedAt,settings&&JSON.stringify(settings)])).r.tiers;
    const withRate=rows=>input(rows).map((row,i)=>({...row,friendBookingBonusPercent:[0,12,34,100][i],companionBookingBonusPercent:[0,10,20,30][i]}));
    assert.deepEqual((await root(active)).map(row=>row.friendBookingBonusPercent),[0,0,0,0]);
    const saved=await root(active,withRate(await root(active)));
    assert.deepEqual(saved.map(row=>row.friendBookingBonusPercent),[0,12,34,100]);
    assert.deepEqual(saved.map(row=>row.companionBookingBonusPercent),[0,10,20,30]);
    assert.deepEqual(saved.map(row=>row.activityBonusPercent),[5,5,5,5]);
    for(const bad of [-1,101,1.2,'12',null]){
      const invalid=withRate(await root(active));invalid[1].friendBookingBonusPercent=bad;
      await assert.rejects(root(active,invalid),/INVALID_TIER_PRIVILEGES/);
      const invalidCompanion=withRate(await root(active));invalidCompanion[1].companionBookingBonusPercent=bad;
      await assert.rejects(root(active,invalidCompanion),/INVALID_TIER_PRIVILEGES/);
    }
    const legacy=await root(active,input(await root(active)));
    assert.deepEqual(legacy.map(row=>row.friendBookingBonusPercent),[0,12,34,100]);
    assert.deepEqual(legacy.map(row=>row.companionBookingBonusPercent),[0,10,20,30]);
    const draft=async(settings=null)=>(await one(`select platform_private.root_closed_member_tiers(t,$2::jsonb,$3::jsonb) r
      from platform_private.tenants t where id=$1`,[closed.id,JSON.stringify({actor:h.root,issuedAt,
      sessionExpiresAt:'2099-01-01T00:00:00Z'}),settings&&JSON.stringify({draftOnly:true,tierSettings:settings})])).r;
    const staged=await draft(withRate((await draft()).tierSettings));
    assert.deepEqual(staged.tierSettings.map(row=>row.friendBookingBonusPercent),[0,12,34,100]);
    assert.deepEqual(staged.tierSettings.map(row=>row.companionBookingBonusPercent),[0,10,20,30]);
    assert.equal((await one(`select friend_booking_bonus_percent r from ${closed.runtime_schema}.membership_tier_settings where tier_key='silver'`)).r,0);
    await one("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[closed.id]);
    assert.equal((await root(closed))[1].friendBookingBonusPercent,12);
    assert.equal((await root(closed))[1].companionBookingBonusPercent,10);
    const fresh=await h.approve('U'+'4'.repeat(32),'friend-tier-future');
    assert.deepEqual((await root(fresh)).map(row=>row.friendBookingBonusPercent),[0,0,0,0]);
    assert.deepEqual((await root(fresh)).map(row=>row.companionBookingBonusPercent),[0,0,0,0]);
  }finally{await h.db.close();}
});

test('AC-005: a member-origin settlement credits the requesting friend using their own rate, with append-only corrections',async()=>{
  const usePostgres=process.env.CI==='true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h=await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  const one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
  const owner='U'+'2'.repeat(32);
  try{
    const merchant=await h.approve(owner,'friend-time-active'),s=merchant.runtime_schema;
    const outsider=await h.approve('U'+'3'.repeat(32),'friend-time-isolated');
    await h.db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
    // Settings tests above cover the real save authority. Here seed just the
    // dedicated field to isolate settlement and correction behavior.
    for(const scope of [s,outsider.runtime_schema])
      await h.db.exec(`alter table ${scope}.membership_tier_settings add column friend_booking_bonus_percent integer not null default 0`);
    await h.db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql').split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
    await h.db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
    const addMember=async (scope,code,letter)=>(await one(`insert into ${scope}.members
      (line_user_id,member_code,status,membership_status,is_test_account)
      values($1,$2,'active','active',true) returning id`,['U'+letter.repeat(32),code])).id;
    const a=await addMember(s,'FRIEND-A','a'),b=await addMember(s,'FRIEND-B','b'),later=await addMember(s,'FRIEND-C','c');
    const foreign=await addMember(outsider.runtime_schema,'FRIEND-A','a');
    const sum=async(id,scope=s)=>(await one(`select coalesce(sum(minutes),0)::int n from ${scope}.service_time_entries where member_id=$1`,[id])).n;
    await one(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by)
      values('SE-FRIEND-SEED',$1,600,'Synthetic initial minutes',$2)`,[a,owner]);
    await one(`update ${s}.membership_tier_settings set friend_booking_bonus_percent=case tier_key when 'silver' then 33 when 'general' then 10 else 0 end`);
    assert.equal((await one(`select ${s}.current_tier_key($1) k`,[a])).k,'silver');
    const friendship=async (from,to)=>one(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status,updated_at)
      values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted',clock_timestamp()-interval '2 days')`,[from,to]);
    await friendship(a,b);
    const type=(await one(`insert into ${s}.booking_service_types(name) values('Referral QA') returning id`)).id;
    const card=(await one(`insert into ${s}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)
      values('FRIEND-QA-CARD','QA','active','unlimited',$1,$1) returning id`,[owner])).id;
    await one(`insert into ${s}.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point)
      values($1,$2,30)`,[type,card]);
    const service=(await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
      values('Referral QA',60,100,'Referral QA',$1) returning id`,[owner])).id;
    const tech=(await one(`insert into ${s}.booking_technicians(name,is_active) values('QA tech',true) returning id`)).id;
    await one(`update ${s}.booking_settings set primary_technician_id=$1`,[tech]);
    const create=async (key,time,booker=b,offering=service)=>(await one(`select (${s}.create_group_booking_request_v2(
      $1,$2,(now() at time zone 'Asia/Taipei')::date+5,$4::time,$3,'')).id id`,
      [key,booker,JSON.stringify([{technicianId:tech,items:[{serviceId:offering,quantity:1}]}]),time])).id;
    const settle=async id=>(await one(`select ${s}.complete_booking_with_rewards_request($1,updated_at,$2,'') r
      from ${s}.bookings where id=$1`,[id,owner])).r;
    const confirm=async (id,patch='')=>{
      await h.db.exec(`alter table ${s}.bookings disable trigger user`);
      await one(`update ${s}.bookings set status='confirmed',booking_date=(now() at time zone 'Asia/Taipei')::date-1
        ${patch} where id=$1`,[id]);
      await h.db.exec(`alter table ${s}.bookings enable trigger user`);
    };
    const booking=await create('BOOK-friend-qa-first','10:00');
    assert.equal(await sum(a),600,'no minutes at booking creation');
    await friendship(later,b);
    // Keep the friendship accepted, but just after the booking being tested.
    // Bind each scenario to its own stored timestamp regardless of runner speed.
    const acceptedAfter=async id=>{
      const row=await one(`update ${s}.member_friendships f set updated_at=o.created_at+interval '1 microsecond'
        from ${s}.bookings o where o.id=$1 and f.requested_by=$2 and o.member_id in (f.member_a,f.member_b)
        returning f.status,f.updated_at>o.created_at as late`,[id,later]);
      assert.deepEqual(row,{status:'accepted',late:true});
    };
    await acceptedAfter(booking);
    await confirm(booking);
    assert.equal((await settle(booking)).serviceMinutes,60);
    assert.equal(await sum(a),619,'A gets floor(60×33%), not B’s 10%');
    assert.equal(await sum(b),60);
    assert.equal(await sum(later),0,'acceptance after the booking is not eligible');
    assert.equal(await sum(foreign,outsider.runtime_schema),0);
    assert.equal((await one(`select count(*)::int n from ${s}.point_entries where member_id=$1`,[a])).n,0);
    await assert.rejects(settle(booking),/INVALID_BOOKING_TRANSITION|BOOKING_COMPLETION_ALREADY_SETTLED/);
    assert.equal(await sum(a),619);
    await one(`update ${s}.membership_tier_settings set friend_booking_bonus_percent=99 where tier_key='silver'`);
    const correction=async (key,minutes,apply=false,expected=null,target=booking)=>(await one(`
      select ${s}.correct_completed_booking_request($1,updated_at,$2,$3,'QA correction',$4,$5,$6) r
      from ${s}.bookings where id=$1`,[target,owner,key,JSON.stringify([{position:1,items:minutes?[{serviceId:service,quantity:1,minutes}]:[]}]),apply,expected])).r;
    const down=await correction('QA-FRIEND-MINUS',30);
    assert.equal(down.friendBookingBonusMinutesDelta,-10);
    assert.equal(await sum(a),619,'preview makes no changes');
    assert.ok(!JSON.stringify(down).includes(a),'only aggregate friend delta is shown in management');
    await correction('QA-FRIEND-MINUS',30,true,down);
    assert.equal((await correction('QA-FRIEND-MINUS',30,true,down)).alreadyApplied,true);
    assert.equal(await sum(a),609,'correction keeps the initial 33%');
    const up=await correction('QA-FRIEND-PLUS',60);
    assert.equal(up.friendBookingBonusMinutesDelta,10);
    await correction('QA-FRIEND-PLUS',60,true,up);
    assert.equal(await sum(a),619);
    const manual=await create('PHONE-friend-qa-manual','12:00');
    await confirm(manual);
    await settle(manual);
    assert.equal(await sum(a),619,'front-desk booking is not a qualifying member booking');
    const blocked=await create('BOOK-friend-qa-blocked','13:00');
    await one(`update ${s}.member_friendships set status='blocked' where requested_by=$1`,[a]);
    await confirm(blocked);
    await settle(blocked);
    assert.equal(await sum(a),619);
    await one(`update ${s}.member_friendships set status='accepted',updated_at=clock_timestamp()-interval '1 day' where requested_by=$1`,[a]);
    const noTiers=await create('BOOK-friend-qa-disabled-tiers','14:00');
    await confirm(noTiers);
    await one(`update platform_private.tenants set entitlements='{"membershipTierEnabled":false}' where id=$1`,[merchant.id]);
    await settle(noTiers);
    assert.equal(await sum(a),619);
    await one("update platform_private.tenants set entitlements='{}' where id=$1",[merchant.id]);
    const rollback=await create('BOOK-friend-qa-rollback','15:00');
    await confirm(rollback);
    await h.db.exec(`create function ${s}.qa_reject_friend_booking_finish() returns trigger language plpgsql as $$
      begin if new.status='completed' then raise exception 'QA_FRIEND_FINISH_REJECTED'; end if; return new; end $$;
      create trigger qa_reject_friend_booking_finish before update on ${s}.bookings
        for each row execute function ${s}.qa_reject_friend_booking_finish();`);
    await assert.rejects(settle(rollback),/QA_FRIEND_FINISH_REJECTED/);
    assert.equal(await sum(a),619,'original appointment failure rolls back its new credit');
    assert.equal((await one(`select count(*)::int n from ${s}.friend_booking_service_credits where booking_id=$1`,[rollback])).n,0);
    await h.db.exec(`drop trigger qa_reject_friend_booking_finish on ${s}.bookings`);
    await settle(rollback);
    assert.equal(await sum(a),678,'successful retry posts one credit at the now-current 99% rate');
    if(usePostgres){
      // Reuse the proven morning slot: confirm() moved the earlier booking
      // to yesterday, and the race should not depend on late-day availability.
      const sameBooking=await create('BOOK-friend-qa-postgres-race','10:00');
      await acceptedAfter(sameBooking);
      await confirm(sameBooking);
      const clients=await Promise.all([h.db.connect(),h.db.connect()]);
      const results=await Promise.allSettled(clients.map(c=>c.query(`select ${s}.complete_booking_with_rewards_request(
        id,updated_at,$2,'') from ${s}.bookings where id=$1`,[sameBooking,owner])));
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.match(String(results.find(r=>r.status==='rejected').reason),/BOOKING_CONFLICT|INVALID_BOOKING_TRANSITION|BOOKING_COMPLETION_ALREADY_SETTLED/);
      assert.equal(await sum(a),737,'both client attempts together post only one 59 minute credit');
      assert.equal((await one(`select count(*)::int n from ${s}.friend_booking_service_credits where booking_id=$1`,[sameBooking])).n,1);

      // Keep the second booking's owner out of the first booking's recommenders.
      await one(`update ${s}.member_friendships set status='removed' where requested_by=$1`,[later]);
      await friendship(a,later);
      await one(`update ${s}.membership_tier_settings set friend_booking_bonus_percent=case tier_key
        when 'silver' then 33 when 'gold' then 80 else friend_booking_bonus_percent end,
        required_service_minutes=case tier_key when 'gold' then 738 else required_service_minutes end`);
      const first=await create('BOOK-friend-qa-tier-race-first','10:00');
      // Use another eligible membership service with no point-card reward.
      // Otherwise the existing point-card row lock serializes these two
      // checkouts before the actual recommender row lock is exercised.
      await one(`insert into ${s}.booking_service_types(name) values('Referral QA no card')`);
      const independentService=(await one(`insert into ${s}.booking_services
        (title,duration_minutes,price_amount,service_type,created_by)
        values('Referral QA no card',60,100,'Referral QA no card',$1) returning id`,[owner])).id;
      const second=await create('BOOK-friend-qa-tier-race-second','12:00',later,independentService);
      await confirm(first);
      await confirm(second);
      const completeAt=(client,id)=>client.query(`select ${s}.complete_booking_with_rewards_request(
        id,updated_at,$2,'') from ${s}.bookings where id=$1`,[id,owner]);
      await clients[0].query('begin');
      try{
        await completeAt(clients[0],first);
        await assert.rejects(completeAt(clients[1],second),/BOOKING_CONFLICT: FRIEND_BOOKING_BONUS_BUSY/);
        assert.equal(await sum(a),737,'other sessions cannot see the uncommitted credit');
        await clients[0].query('commit');
      }finally{await clients[0].query('rollback');}
      assert.equal((await one(`select ${s}.current_tier_key($1) k`,[a])).k,'gold');
      await completeAt(clients[1],second);
      for(const [book,rate,minutes] of [[first,33,19],[second,80,48]]) {
        const credit=await one(`select bonus_percent,credited_minutes from ${s}.friend_booking_service_credits
          where booking_id=$1 and recommender_id=$2`,[book,a]);
        assert.deepEqual(credit,{bonus_percent:rate,credited_minutes:minutes});
      }
      assert.equal(await sum(a),804);
    }
    // New bookings may postdate that acceptance. End the independent
    // relation so this final fixture measures only A's frozen 33% rate.
    await one(`update ${s}.member_friendships set status='removed' where requested_by=$1
      and member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)`,[later,b]);
    const tier=(await one(`select ${s}.current_tier_key($1) k`,[a])).k;
    await one(`update ${s}.membership_tier_settings set friend_booking_bonus_percent=33 where tier_key=$1`,[tier]);
    const nonQualifying=(await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,
      created_by,counts_toward_membership) values('No service minutes',60,100,'Referral QA',$1,false) returning id`,[owner])).id;
    const zero=await create('BOOK-friend-qa-zero-original','10:00',b,nonQualifying);
    await confirm(zero);
    const beforeZero=await sum(a);
    assert.equal((await settle(zero)).serviceMinutes,0);
    assert.equal(await sum(a),beforeZero,'zero minutes creates attribution but no award');
    const credit=await one(`select bonus_percent,credited_minutes from ${s}.friend_booking_service_credits
      where booking_id=$1 and recommender_id=$2`,[zero,a]);
    assert.deepEqual(credit,{bonus_percent:33,credited_minutes:0});
    await one(`update ${s}.membership_tier_settings set friend_booking_bonus_percent=99 where tier_key=$1`,[tier]);
    const addMinutes=await correction('QA-FRIEND-ZERO-CORRECTION',60,false,null,zero);
    assert.equal(addMinutes.friendBookingBonusMinutesDelta,19);
    await correction('QA-FRIEND-ZERO-CORRECTION',60,true,addMinutes,zero);
    assert.equal(await sum(a),beforeZero+19,'zero-minute settlement retains its original rate');
    for(const role of ['anon','authenticated','service_role']){
      assert.equal((await one("select has_table_privilege($1,$2,'update') v",[role,s+'.friend_booking_service_credits'])).v,false);
    }
  }finally{await h.db.close();}
});

test('AC-006: real group completion awards qualified companions once, and correction removes cancelled companion minutes',async()=>{
 const h=await fixture();
 const {db}=h,owner='U'+'2'.repeat(32);
 const one=(sql,params=[])=>db.query(sql,params).then(r=>r.rows[0]);
 try {
  const t=await h.approve(owner,'companion-credit-qa'),s=t.runtime_schema;
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(`alter table ${s}.membership_tier_settings add column companion_booking_bonus_percent integer not null default 0`);
  await db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql').split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
  await db.exec(migration('20261224006800_booking_companion_identity.sql').split('-- Install into tenant write entrypoints')[0]);
  await one('select platform_private.install_booking_companion_columns($1)',[s]);
  await db.exec(migration('20261221030000_root_native_completed_booking_correct.sql').split('do $upgrade$')[0]);
  await one('select platform_private.install_root_completed_booking_correction($1)',[s]);
  await db.exec(migration('20261109215000_booking_completion_calendar_bonus.sql'));
  await db.exec(migration('20261224007000_companion_booking_settlement.sql').split('DO $rollout$')[0]);
  await one('select platform_private.install_companion_booking_settlement($1)',[s]);
  await db.exec(migration('20261224007200_companion_normal_primary_reward.sql').split('DO $rollout$')[0]);
  await one('select platform_private.install_companion_normal_primary_reward($1)',[s]);

  const addMember=async k=>(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)values($1,$2,'active','active',true) returning id`,['U'+k.repeat(32),'QA-CREDIT-'+k])).id;
  const a=await addMember('a'),b=await addMember('b'),c=await addMember('c');
  await one(`update ${s}.members set display_name='合成好友 B' where id=$1`,[b]);
  await one(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by)values('SE-COMPANION-SEED',$1,600,'Synthetic starting tier',$2)`,[a,owner]);
  await one(`update ${s}.membership_tier_settings set companion_booking_bonus_percent=case tier_key when 'silver' then 10 when 'gold' then 30 else 0 end`);
  await one(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted'),(least($1::uuid,$3::uuid),greatest($1::uuid,$3::uuid),$1,'accepted')`,[a,b,c]);
  const qaType=(await one(`insert into ${s}.booking_service_types(name) values('Companion QA') returning id`)).id;
  const qaCard=(await one(`insert into ${s}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)values('COMPANION-QA','同行測試集點卡','active','unlimited',$1,$1) returning id`,[owner])).id;
  await one(`insert into ${s}.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) values($1,$2,30)`,[qaType,qaCard]);
  const service=async minutes=>(await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by) values($1,$2,100,'Companion QA',$3) returning id`,['QA '+minutes,minutes,owner])).id;
  const service60=await service(60),service90=await service(90);
  const tech=async name=>(await one(`insert into ${s}.booking_technicians(name,is_active) values($1,true) returning id`,[name])).id;
  const main=await tech('QA primary'),t2=await tech('QA second'),t3=await tech('QA third');
  await one(`update ${s}.booking_settings set primary_technician_id=$1,max_party_size=3`,[main]);
  const participants=[{technicianId:main,friendMemberId:null,items:[{serviceId:service60,quantity:1}]},{technicianId:t2,friendMemberId:b,items:[{serviceId:service60,quantity:1}]},{technicianId:t3,friendMemberId:c,items:[{serviceId:service90,quantity:1}]}];
  const create=async (key,parts=participants)=>{
    const booking=(await one(`select (${s}.create_group_booking_request_v2($1,$2,(now() at time zone 'Asia/Taipei')::date+5,'10:00',$3,'')).id id`,[key,a,JSON.stringify(parts)])).id;
    await one('select platform_private.persist_booking_companions($1,$2,$3,$4,false)',[s,booking,a,JSON.stringify(parts)]);
    return booking;
  };
  const sum=async id=>(await one(`select coalesce(sum(minutes),0)::int n from ${s}.service_time_entries where member_id=$1`,[id])).n;
  const booking=await create('BOOK-companion-credit-qa');
  assert.equal(await sum(a),600);
  await db.exec(`alter table ${s}.bookings disable trigger user`);
  await one(`update ${s}.bookings set status='confirmed',booking_date=current_date-1 where id=$1`,[booking]);
  await db.exec(`alter table ${s}.bookings enable trigger user`);
  const finish=()=>one(`select ${s}.complete_booking_with_rewards_request(id,updated_at,$2,'') r from ${s}.bookings where id=$1`,[booking,owner]);
  await finish();
  assert.equal(await sum(a),675,'600 existing + 60 normal + (60+90)*10%');
  assert.equal(await sum(b),0,'friend without primary earns no new normal points or minutes');
  assert.equal(await sum(c),0);
  assert.equal((await one(`select credited_minutes from ${s}.companion_booking_service_credits where booking_id=$1`,[booking])).credited_minutes,15);
  await assert.rejects(finish(),/INVALID_BOOKING_TRANSITION|BOOKING_COMPLETION_ALREADY_SETTLED/);
  await one(`update ${s}.membership_tier_settings set companion_booking_bonus_percent=99 where tier_key='silver'`);
  const changed=[{position:1,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:2,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:3,items:[]}];
  const correct=async (key,parts,apply=false,preview=null)=>(await one(`select ${s}.correct_completed_booking_request(id,updated_at,$2,$3,'QA correction',$4,$5,$6) r from ${s}.bookings where id=$1`,[booking,owner,key,JSON.stringify(parts),apply,preview])).r;
  const preview=await correct('QA-COMPANION-CANCEL-C',changed);
  assert.equal(preview.companionBookingBonusMinutesDelta,-9);
  assert.equal(await sum(a),675,'preview never changes ledger');
  await correct('QA-COMPANION-CANCEL-C',changed,true,preview);
  assert.equal(await sum(a),666);
  assert.equal((await correct('QA-COMPANION-CANCEL-C',changed,true,preview)).alreadyApplied,true);
  assert.equal(await sum(a),666);
  const noFirst=structuredClone(changed);noFirst[0].items=[];
  const noFirstPreview=await correct('QA-COMPANION-CANCEL-A',noFirst);
  assert.equal(noFirstPreview.companionBookingBonusMinutesDelta,-6);
  await one(`update ${s}.membership_tier_settings set companion_booking_bonus_percent=10 where tier_key='silver'`);
  // Original owner did not reserve the primary; no companion bonus even
  // though an accepted guest occupies it. Ordinary reward behavior is intact.
  const notOwnerPrimary=structuredClone(participants);
  notOwnerPrimary[0].technicianId=t2;notOwnerPrimary[1].technicianId=main;
  const other=await create('BOOK-companion-owner-not-primary',notOwnerPrimary);
  await db.exec(`alter table ${s}.bookings disable trigger user`);
  await one(`update ${s}.bookings set status='confirmed',booking_date=current_date-1 where id=$1`,[other]);
  await db.exec(`alter table ${s}.bookings enable trigger user`);
  const recipientPreview=(await one(`select ${s}.booking_companion_primary_preview(ARRAY[$1::uuid]) r`,[other])).r[other];
  assert.equal(recipientPreview.position,2);assert.equal(recipientPreview.eligible,true);assert.equal(recipientPreview.name,'合成好友 B');
  assert.ok(!JSON.stringify(recipientPreview).includes(b),'staff preview does not expose friend member id');
  const priorA=await sum(a),priorB=await sum(b);
  const points=async member=>(await one(`select coalesce(sum(amount),0)::int n from ${s}.point_entries where member_id=$1 and point_card_id=$2`,[member,qaCard])).n;
  const oldApoints=await points(a),oldBpoints=await points(b);
  const completedOther=(await one(`select ${s}.complete_booking_with_rewards_request(id,updated_at,$2,'') r from ${s}.bookings where id=$1`,[other,owner])).r;
  assert.equal(completedOther.serviceRecipientMemberId,b);
  assert.equal(completedOther.serviceMinutes,60);
  assert.equal(await sum(a),priorA,'the booking owner never receives the linked friend’s normal time');
  assert.equal(await sum(b),priorB+60);
  assert.equal(await points(a),oldApoints);
  assert.equal(await points(b),oldBpoints+2);
  assert.equal((await one(`select member_id from ${s}.bookings where id=$1`,[other])).member_id,a);
  assert.equal((await one(`select count(*)::int n from ${s}.friend_booking_rewards where booking_id=$1`,[other])).n,0);
  assert.equal((await one(`select count(*)::int n from ${s}.companion_booking_service_credits where booking_id=$1`,[other])).n,0);
  const primaryFriendChange=[{position:1,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:2,items:[{serviceId:service60,quantity:1,minutes:30}]},{position:3,items:[{serviceId:service90,quantity:1,minutes:90}]}];
  const correctFriend=async(apply=false,expected=null)=>(await one(`select ${s}.correct_completed_booking_request(id,updated_at,$2,'QA-COMPANION-B-NORMAL','QA correction',$3,$4,$5) r from ${s}.bookings where id=$1`,[other,owner,JSON.stringify(primaryFriendChange),apply,expected])).r;
  const friendPreview=await correctFriend();
  assert.equal(friendPreview.serviceMinutesDelta,-30);
  assert.equal(friendPreview.after.friendRewardMinutes,0);
  assert.deepEqual(friendPreview.pointDeltas.map(row=>[row.memberId,row.delta]),[[b,-1]]);
  assert.equal(await sum(b),priorB+60);
  await correctFriend(true,friendPreview);
  assert.equal(await sum(b),priorB+30);
  assert.equal(await points(b),oldBpoints+1);
  assert.equal(await sum(a),priorA);
  assert.equal((await correctFriend(true,friendPreview)).alreadyApplied,true);
  assert.equal(await sum(b),priorB+30);
  assert.equal(await points(b),oldBpoints+1);


  const blocked=await create('BOOK-companion-primary-now-blocked',notOwnerPrimary);
  await one(`update ${s}.member_friendships set status='blocked' where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)`,[a,b]);
  const blockedPreview=(await one(`select ${s}.booking_companion_primary_preview(ARRAY[$1::uuid]) r`,[blocked])).r[blocked];
  assert.equal(blockedPreview.eligible,false);
  await db.exec(`alter table ${s}.bookings disable trigger user`);
  await one(`update ${s}.bookings set status='confirmed',booking_date=current_date-1 where id=$1`,[blocked]);
  await db.exec(`alter table ${s}.bookings enable trigger user`);
  const beforeBlockedA=await sum(a),beforeBlockedB=await sum(b);
  const blockedResult=(await one(`select ${s}.complete_booking_with_rewards_request(id,updated_at,$2,'') r from ${s}.bookings where id=$1`,[blocked,owner])).r;
  assert.equal(blockedResult.serviceMinutes,0);
  assert.equal(await sum(a),beforeBlockedA);
  assert.equal(await sum(b),beforeBlockedB);
  assert.equal(await points(a),oldApoints);
  assert.equal(await points(b),oldBpoints+1);
  const rootCorrection=(await one(`select ${s}.root_correct_completed_booking_request(id,updated_at,$2,'QA-COMPANION-ROOT-B','QA correction',$3,false,null) r from ${s}.bookings where id=$1`,[other,'U'+'f'.repeat(32),JSON.stringify([{position:1,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:2,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:3,items:[{serviceId:service90,quantity:1,minutes:90}]}])])).r;
  assert.equal(rootCorrection.serviceMinutesDelta,30);
  assert.equal(rootCorrection.after.friendRewardMinutes,0);
  assert.deepEqual(rootCorrection.pointDeltas.map(row=>[row.memberId,row.delta]),[[b,1]]);
  // Real existing activity trigger runs before companion credit. At 590
  // minutes, normal 60 and activity 20% (+12) must not promote the rate for
  // this same booking: 590 + 60 + 12 + floor(60*10%) = 668.
  await db.exec(migration('20261030050000_ticket_booking_service_groups.sql'));
  const activityRules=migration('20261127180000_event_and_activity_booking_usage_rules.sql')
    .split('CREATE OR REPLACE FUNCTION public.booking_ticket_matches_services')[0];
  await db.exec(activityRules);
  await db.exec(activityRules.replaceAll('public.',s+'.'));
  await db.exec(migration('20261129102000_tier_privileges.sql'));
  const d=await addMember('d'),e=await addMember('e');
  await one(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by)
    values('SE-COMPANION-ACTIVITY-SEED',$1,570,'Synthetic pre-activity tier',$2)`,[d,owner]);
  await one(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
    values('SE-COMPANION-OLD-ACTIVITY',$1,20,'Synthetic earlier activity bonus',$2,'booking-tier-activity:other-booking')`,[d,owner]);
  assert.equal(await sum(d),590,'past activity bonus remains part of the tier');
  await one(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status)
    values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')`,[d,e]);
  await one(`update ${s}.membership_tier_settings set companion_booking_bonus_percent=case when tier_key='general' then 10 else 30 end,
    activity_bonus_percent=case when tier_key='general' then 20 else 0 end`);
  assert.equal((await one(`select ${s}.current_tier_key($1) k`,[d])).k,'general');
  await one(`insert into ${s}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,allowed_tier_keys,created_by,updated_by)
    values('QA-COMPANION-ACTIVITY','Synthetic activity','event','active',current_date-1,current_date-1,ARRAY['general'],$1,$1)`,[owner]);
  const activityParticipants=[{technicianId:main,friendMemberId:null,items:[{serviceId:service60,quantity:1}]},
    {technicianId:t2,friendMemberId:e,items:[{serviceId:service60,quantity:1}]}];
  const activityBooking=(await one(`select (${s}.create_group_booking_request_v2($1,$2,current_date+5,'10:00',$3,'')).id id`,
    ['BOOK-companion-activity-tier',d,JSON.stringify(activityParticipants)])).id;
  await one('select platform_private.persist_booking_companions($1,$2,$3,$4,false)',[s,activityBooking,d,JSON.stringify(activityParticipants)]);
  await db.exec(`alter table ${s}.bookings disable trigger user`);
  await one(`update ${s}.bookings set status='confirmed',booking_date=current_date-1 where id=$1`,[activityBooking]);
  await db.exec(`alter table ${s}.bookings enable trigger user`);
  await one(`select ${s}.complete_booking_with_rewards_request(id,updated_at,$2,'') r from ${s}.bookings where id=$1`,[activityBooking,owner]);
  assert.equal((await one(`select minutes from ${s}.service_time_entries where member_id=$1 and request_id=$2`,[d,'booking-tier-activity:'+activityBooking])).minutes,12);
  assert.deepEqual(await one(`select bonus_percent,credited_minutes from ${s}.companion_booking_service_credits where booking_id=$1`,[activityBooking]),{bonus_percent:10,credited_minutes:6});
  assert.equal(await sum(d),668);
  assert.equal((await one(`select ${s}.current_tier_key($1) k`,[d])).k,'silver');
  const activityChange=[{position:1,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:2,items:[{serviceId:service60,quantity:1,minutes:30}]}];
  const activityCorrect=async(apply=false,expected=null)=>(await one(`select ${s}.correct_completed_booking_request(id,updated_at,$2,'QA-ACTIVITY-COMPANION-CORRECT','QA correction',$3,$4,$5) r from ${s}.bookings where id=$1`,
    [activityBooking,owner,JSON.stringify(activityChange),apply,expected])).r;
  const activityPreview=await activityCorrect();
  assert.equal(activityPreview.companionBookingBonusMinutesDelta,-3);
  await activityCorrect(true,activityPreview);
  assert.equal(await sum(d),665,'correction retains the original pre-activity rate');
  assert.equal((await activityCorrect(true,activityPreview)).alreadyApplied,true);
  assert.equal(await sum(d),665);

  // The old calendar promotion must also use the tier before the current
  // companion grant. Historical credits are still ordinary tier history.
  const calendarOwner=await addMember('4'),calendarFriend=await addMember('5');
  await one(`insert into ${s}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
    values('SE-QA-CALENDAR-SEED',$1,570,'Synthetic starting minutes',$2,null),
          ('SE-QA-CALENDAR-OLD-COMPANION',$1,20,'Synthetic earlier companion minutes',$2,'companion-service:another-booking')`,[calendarOwner,owner]);
  await one(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status)
    values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')`,[calendarOwner,calendarFriend]);
  await one(`update ${s}.membership_tier_settings set activity_bonus_percent=0,
    companion_booking_bonus_percent=case when tier_key='general' then 20 else 30 end`);
  await one(`insert into ${s}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,
       allowed_tier_keys,bonus_points_enabled,bonus_points,created_by,updated_by)
    values('QA-COMPANION-CALENDAR-GENERAL','Synthetic general activity','event','active',current_date-1,current_date-1,ARRAY['general'],true,3,$1,$1),
    ('QA-COMPANION-CALENDAR-SILVER','Synthetic silver activity','event','active',current_date-1,current_date-1,ARRAY['silver'],true,7,$1,$1)`,[owner]);
  const calendarParts=[{technicianId:main,friendMemberId:null,items:[{serviceId:service60,quantity:1}]},
    {technicianId:t2,friendMemberId:calendarFriend,items:[{serviceId:service60,quantity:1}]}];
  const calendarBooking=(await one(`select (${s}.create_group_booking_request_v2($1,$2,current_date+5,'10:00',$3,'')).id id`,
    ['BOOK-companion-calendar-tier',calendarOwner,JSON.stringify(calendarParts)])).id;
  await one('select platform_private.persist_booking_companions($1,$2,$3,$4,false)',[s,calendarBooking,calendarOwner,JSON.stringify(calendarParts)]);
  await db.exec(`alter table ${s}.bookings disable trigger user`);
  await one(`update ${s}.bookings set status='confirmed',booking_date=current_date-1 where id=$1`,[calendarBooking]);
  await db.exec(`alter table ${s}.bookings enable trigger user`);
  const calendarComplete=() => one(`select ${s}.complete_booking_with_rewards_request(id,updated_at,$2,'') r from ${s}.bookings where id=$1`,[calendarBooking,owner]);
  const calendarResult=(await calendarComplete()).r;
  assert.equal(await sum(calendarOwner),662,'590 + 60 normal + 12 companion');
  assert.equal(calendarResult.calendarBonusTotalPerCard,3,'new companion credit cannot qualify this same booking for silver events');
  assert.deepEqual(calendarResult.calendarBonusEvents.map(row=>row.calendarItemId),['QA-COMPANION-CALENDAR-GENERAL']);
  assert.equal(await points(calendarOwner),5,'2 normal +3 general event; never silver +7');
  await assert.rejects(calendarComplete(),/INVALID_BOOKING_TRANSITION|BOOKING_COMPLETION_ALREADY_SETTLED/);
  assert.equal(await points(calendarOwner),5);
  const calendarChange=[{position:1,items:[{serviceId:service60,quantity:1,minutes:60}]},{position:2,items:[]}];
  const calendarCorrect=async(apply=false,expected=null)=>(await one(`select ${s}.correct_completed_booking_request(id,updated_at,$2,'QA-CALENDAR-COMPANION-CORRECT','QA correction',$3,$4,$5) r from ${s}.bookings where id=$1`,
    [calendarBooking,owner,JSON.stringify(calendarChange),apply,expected])).r;
  const calendarPreview=await calendarCorrect();
  assert.equal(calendarPreview.companionBookingBonusMinutesDelta,-12);
  await calendarCorrect(true,calendarPreview);
  assert.equal(await sum(calendarOwner),650);
  assert.equal(await points(calendarOwner),5,'correction does not claw back the legitimately granted calendar points');
  assert.equal((await calendarCorrect(true,calendarPreview)).alreadyApplied,true);
  assert.equal(await points(calendarOwner),5);

  for(const role of ['anon','authenticated','service_role'])
    assert.equal((await one("select has_table_privilege($1,$2,'update') v",[role,s+'.companion_booking_service_credits'])).v,false);
 }finally{await db.close();}
});

test('AC449-LEGACY: omitting the retired activity rate never zeroes a merchant tier or unpublished draft',async t=>{
  const usePostgres=process.env.CI==='true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h=await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  const db=h.db, one=(query,args=[])=>db.query(query,args).then(r=>r.rows[0]);
  const actor='U'+'2'.repeat(32),issuedAt=new Date().toISOString();
  const root=async(tenant,rows=null)=>(await one('select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) r',
    [h.root,tenant.slug,issuedAt,rows&&JSON.stringify(rows)])).r.tiers;
  const rates=[0,7,16,100];
  const setup=rows=>input(rows).map((row,i)=>({...row,activityBonusPercent:rates[i]}));
  const edit=rows=>input(rows).map(({activityBonusPercent,...row})=>({...row,activityBonusPoints:4}));
  const check=rows=>{
    assert.deepEqual(rows.map(r=>r.activityBonusPercent),rates);
    assert.deepEqual(rows.map(r=>r.activityBonusPoints),[4,4,4,4]);
  };
  try{
    const active=await h.approve(actor,'legacy-active');
    const closed=await h.approve('U'+'3'.repeat(32),'legacy-closed',{membership:false,booking:true,points:true,events:true,calendar:false,integrations:false,testing:false,usage:false});
    const draft=async(rows=null)=>(await one(`select platform_private.root_closed_member_tiers(t,$2::jsonb,$3::jsonb) r
      from platform_private.tenants t where id=$1`,[closed.id,JSON.stringify({actor:h.root,issuedAt,
      sessionExpiresAt:'2099-01-01T00:00:00Z'}),rows&&JSON.stringify({draftOnly:true,tierSettings:rows})])).r.tierSettings;
    await installTierSettings(db);
    await db.exec(migration('20261226010700_tier_daily_ticket_settings.sql'));
    const scope=active.runtime_schema;
    const member=await one(`insert into ${scope}.members(line_user_id,member_code,status,membership_status,is_test_account)
      values($1,'OLD-RATE','active','active',true) returning id`,['U'+'9'.repeat(32)]);
    await one(`insert into ${scope}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
      values(${scope}.new_public_id('SE'),$1,120,'synthetic','synthetic','booking-tier-activity:legacy-449') returning id`,[member.id]);
    const ledger=async()=> (await db.query(`select * from ${scope}.service_time_entries where member_id=$1`,[member.id])).rows;
    const before=await ledger();
    assert.equal(before.length,1);
    const existing=await root(active,setup(await root(active)));
    const uncommitted=await draft(setup(await draft()));
    await db.exec(migration('20261229173147_preserve_legacy_activity_rates.sql'));
    assert.deepEqual(await root(active),existing);
    assert.deepEqual(await draft(),uncommitted);
    await t.test('AC449-LEGACY-01 native owner retains all four rates and direct browser RPC stays disabled',async()=>{
      const save=who=>one('select '+active.runtime_schema+'.save_tier_settings_with_privileges($1,$2)',[who,JSON.stringify(edit(existing))]);
      for(const role of ['anon','authenticated']){
        assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') allowed",
          [role,active.runtime_schema+'.save_tier_settings_with_privileges(text,jsonb)'])).allowed,false);
      }
      await save(actor);
      check(await root(active));
    });
    await t.test('AC449-LEGACY-02 root retains rates and optimistic concurrency checks',async()=>{
      const form=edit(await root(active,setup(await root(active))));
      check(await root(active,form));
      await assert.rejects(root(active,form),/PLATFORM_CONFLICT/);
    });
    await t.test('AC449-LEGACY-03 draft retains its own unpublished rates through activation',async()=>{
      check(await draft(edit(uncommitted)));
      await assert.rejects(draft(edit(uncommitted)),/PLATFORM_CONFLICT/);
      await one("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[closed.id]);
      check(await root(closed));
    });
    await t.test('AC449-LEGACY-04 new merchant starts at zero, explicit zero remains distinct from omission',async()=>{
      const fresh=await h.approve('U'+'4'.repeat(32),'legacy-future');
      assert.deepEqual((await root(fresh)).map(row=>row.activityBonusPercent),[0,0,0,0]);
      const saved=await root(fresh,setup(await root(fresh)));
      const kept=await root(fresh,edit(saved));
      check(kept);
      const changed=edit(kept);
      changed[2].activityBonusPercent=0;
      assert.deepEqual((await root(fresh,changed)).map(row=>row.activityBonusPercent),[0,7,0,100]);
      check(await root(active));
    });
    await t.test('AC449-LEGACY-05 a provision retry cannot reset rates or rewrite credited minutes',async()=>{
      await one('select public.platform_provision_business($1)',[active.id]);
      check(await root(active,edit(await root(active))));
      assert.deepEqual(await ledger(),before);
      for(const role of ['anon','authenticated','service_role']){
        assert.equal((await one("select has_function_privilege($1,'platform_private.install_legacy_activity_rate_compat(text)','EXECUTE') ok",[role])).ok,false);
      }
    });
  }finally{await db.close();}
});

test('AC449-POINTS: locked activity points on merchant and both root tier forms leave preconfiguration intact',async t=>{
  const usePostgres=process.env.CI==='true' && Boolean(process.env.POSTGRES_TEST_PORT);
  const h=await fixture(usePostgres ? await require('./postgres/database.cjs')() : {});
  const db=h.db, one=async(sql,args=[],client=db)=>(await client.query(sql,args)).rows[0];
  try{
    const owner='U'+'2'.repeat(32),shop=await h.approve(owner,'root-tier-points');
    await installTierSettings(db);
    // Exercise the real workbench handoff and both settings RPCs. The shared
    // fixture installed the draft functions before the native editor existed.
    const authority=migration('20261023235000_platform_super_admins_supabase_managed.sql');
    await db.exec(authority.slice(authority.indexOf('CREATE OR REPLACE FUNCTION public.platform_is_root_super_admin'),
      authority.indexOf('CREATE OR REPLACE FUNCTION public.platform_is_super_admin')));
    for(const file of ['20261205163260_root_merchant_entry_read_only.sql','20261205164040_root_merchant_membership_terms.sql',
      '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
      '20261205164240_root_native_admin_workspace.sql','20261205164500_root_native_shared_member_terms.sql'])await db.exec(migration(file));
    const drafts=migration('20261205164529_root_preconfigure_membership_tiers.sql');
    await db.exec(drafts.slice(drafts.indexOf('DO $patch$')));
    await db.exec(migration('20261226010700_tier_daily_ticket_settings.sql'));
    await db.exec(migration('20261229173147_preserve_legacy_activity_rates.sql'));

    const issued=new Date().toISOString(),session='a'.repeat(64),handoff='b'.repeat(64);
    const api=usePostgres?await db.connect():db;
    if(usePostgres)await api.query('set role service_role');
    await one("select public.platform_root_merchant_workbench_handoff($1,$2,$3,clock_timestamp()+interval '5 minutes','admin',$4)",
      [h.root,shop.slug,issued,handoff],api);
    await one("select public.platform_root_merchant_workbench_exchange($1,'admin',$2,$3)",[shop.slug,handoff,session],api);
    const root=async(rows=null,client=api)=>(await one('select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) r',
      [h.root,shop.slug,issued,rows&&JSON.stringify(rows)],client)).r.tiers;
    const native=async(rows=null,draftOnly=false)=>(await one('select public.platform_root_native_admin_settings($1,$2,$3,$4) r',
      [shop.slug,session,rows?'admin.member-tiers.save':'admin.bootstrap',
        JSON.stringify(rows?{tierSettings:rows,...(draftOnly?{draftOnly}:{})}:{})],api)).r.tierSettings;
    const merchantWrite=(target,actor,rows,client=api)=>one('select '+target.runtime_schema+'.save_tier_settings_with_privileges($1,$2)',
      [actor,JSON.stringify(rows)],client);
    const merchant=async(rows=null)=>{
      if(rows)await merchantWrite(shop,owner,rows);
      return root(); // Read the committed values and versions back through the other editor.
    };
    const points=rows=>rows.map(row=>row.activityBonusPoints);
    const form=rows=>input(rows).map((row,i)=>({...row,activityBonusPoints:rows[i].activityBonusPoints}));
    const enable=(name,value,client=db)=>one('update platform_private.tenants set features=jsonb_set(features,array[$2::text],$3::jsonb) where id=$1 returning features',
      [shop.id,name,JSON.stringify(value)],client);
    const audits=()=>one(`select
      (select count(*)::int from platform_private.audit_events where tenant_id=$1 and action='ROOT_MERCHANT_MEMBERSHIP_TIERS_UPDATED') platform,
      (select count(*)::int from ${shop.runtime_schema}.audit_logs where action='admin.member-tiers.save') merchant`,[shop.id]);
    const original=[0,3,4,50];
    const seed=async()=>root(input(await root()).map((row,i)=>({...row,activityBonusPoints:original[i]})));
    const initial=await seed();
    await enable('points',false);
    await db.exec(migration('20261229173152_guard_root_activity_bonus_points.sql'));
    assert.deepEqual(await root(),initial);
    t.beforeEach(async()=>{
      await enable('points',true);
      await seed();
      await enable('points',false);
    });

    const whileLocked=async(lock,write)=>{
      const blocker=await db.connect();
      await blocker.query('begin');
      try{
        await lock(blocker);
        const result=write().then(()=>null,error=>error.message);
        const deadline=Date.now()+5000;
        while(!(await one('select $1::int=any(pg_blocking_pids($2::int)) blocked',[blocker.processID,api.processID])).blocked){
          assert.ok(Date.now()<deadline,'tier writer must wait on the other transaction');
        }
        await blocker.query('commit');
        return await result;
      }finally{await blocker.query('rollback');}
    };
    for(const save of [root,native,merchant]){
      await t.test('AC449-POINTS-01 '+save.name+' accepts unchanged or omitted points and still rejects stale forms',async()=>{
        const same=form(await save());
        same[0].styleKey='mint';
        const saved=await save(same);
        assert.equal(saved[0].styleKey,'mint');
        assert.deepEqual(points(saved),original);
        if(save===merchant)await assert.rejects(save(same),e=>e.message==='CONFLICT');
        else await assert.rejects(save(same),/PLATFORM_CONFLICT/);
        const omitted=form(saved).map(({activityBonusPoints,...row})=>row);
        omitted[0].styleKey='rose';
        const updated=await save(omitted);
        assert.equal(updated[0].styleKey,'rose');
        assert.deepEqual(points(updated),original);
        assert.deepEqual(points(await root()),original);
      });
      await t.test('AC449-POINTS-02 '+save.name+' rejects the whole edit including audit if points change',async()=>{
        const before=await root(),audit=await audits();
        const changed=form(await save());
        changed[0].styleKey='midnight';
        for(const value of [0,8,null]){
          changed[1].activityBonusPoints=value;
          await assert.rejects(save(changed),/INVALID_TIER_PRIVILEGES/);
          assert.deepEqual(await root(),before);
          assert.deepEqual(await audits(),audit);
        }
      });
      if(usePostgres)await t.test('AC449-POINTS-03 '+save.name+' observes a committed points shutdown after waiting for the tenant',async()=>{
        await enable('points',true);
        const before=await root(),audit=await audits(),changed=form(await save());
        changed[2].activityBonusPoints=17;
        const error=await whileLocked(blocker=>enable('points',false,blocker),
          ()=>save===merchant?merchantWrite(shop,owner,changed):save(changed));
        assert.equal(error,'INVALID_TIER_PRIVILEGES');
        assert.deepEqual(await root(),before);
        assert.deepEqual(await audits(),audit);
      });
    }
    await t.test('AC449-POINTS-04 draft is isolated and applies at membership activation even while points are off',async()=>{
      await enable('membership',false);
      const draft=form(await native());
      draft[1].activityBonusPoints=7;
      const staged=await native(draft,true);
      assert.equal(staged[1].activityBonusPoints,7);
      assert.deepEqual(await native(),staged);
      await assert.rejects(native(draft,true),/PLATFORM_CONFLICT/);
      assert.equal((await one("select activity_bonus_points as n from "+shop.runtime_schema+".membership_tier_settings where tier_key='silver'")).n,3);
      assert.equal((await enable('membership',true)).features.points,false);
      assert.deepEqual(points(await root()),[0,7,4,50]);
      await assert.rejects(native(draft,true),/PLATFORM_CONFLICT/);
      const changed=form(await root());
      changed[1].activityBonusPoints=0;
      await assert.rejects(root(changed),/INVALID_TIER_PRIVILEGES/);
      await enable('points',true);
      assert.deepEqual(points(await root(changed)),[0,0,4,50]);
    });
    await t.test('AC449-POINTS-06 merchant keeps the existing editable field when points are open',async()=>{
      await enable('points',true);
      const editable=form(await merchant());
      editable[1].activityBonusPoints=0;
      editable[2].activityBonusPoints=16;
      assert.deepEqual(points(await merchant(editable)),[0,0,16,50]);
      const invalid=form(await merchant());
      invalid[2].activityBonusPoints=51;
      await assert.rejects(merchant(invalid),/INVALID_TIER_PRIVILEGES/);
      assert.deepEqual(points(await root()),[0,0,16,50]);
    });
    if(usePostgres)await t.test('AC449-POINTS-07 merchant and root serialize edits in either order without losing a newer version',async()=>{
      for(const first of [root,merchant]){
        const before=await root(),early=form(before),late=form(before);
        early[0].styleKey=first===root?'mint':'rose';
        late[0].styleKey='ocean';
        const error=await whileLocked(async blocker=>{
          await blocker.query('set local role service_role');
          if(first===root)await root(early,blocker);
          else await merchantWrite(shop,owner,early,blocker);
        },()=>first===root?merchantWrite(shop,owner,late):root(late));
        assert.equal(error,first===root?'CONFLICT':'PLATFORM_CONFLICT');
        const saved=await root();
        assert.equal(saved[0].styleKey,early[0].styleKey);
        assert.deepEqual(points(saved),original);
      }
    });
    await t.test('AC449-POINTS-08 provisioning again keeps the guard and current values',async()=>{
      const before=await root();
      await one('select public.platform_provision_business($1)',[shop.id]);
      assert.deepEqual(await root(),before);
      const changed=form(before);
      changed[0].activityBonusPoints=1;
      await assert.rejects(merchant(changed),/INVALID_TIER_PRIVILEGES/);
      for(const role of ['anon','authenticated','service_role']){
        assert.equal((await one("select has_function_privilege($1,'platform_private.guard_tier_activity_points(text,text)','execute') ok",[role])).ok,false);
      }
    });
    await t.test('AC449-POINTS-05 a new merchant, a wrong workbench and a revoked root retain their boundaries',async()=>{
      const other=await h.approve('U'+'3'.repeat(32),'other-tier-points');
      await one("update platform_private.tenants set features=jsonb_set(features,'{points}','false') where id=$1",[other.id]);
      const otherRoot=async(rows=null)=>(await one('select public.platform_root_merchant_membership_tiers($1,$2,$3,$4) r',
        [h.root,other.slug,issued,rows&&JSON.stringify(rows)],api)).r.tiers;
      const fresh=await otherRoot(),rows=form(fresh);
      rows[3].activityBonusPoints=9;
      await assert.rejects(otherRoot(rows),/INVALID_TIER_PRIVILEGES/);
      await assert.rejects(merchantWrite(other,'U'+'3'.repeat(32),rows),/INVALID_TIER_PRIVILEGES/);
      await assert.rejects(one("select public.platform_root_native_admin_settings($1,$2,'admin.member-tiers.save',$3)",
        [other.slug,session,JSON.stringify({tierSettings:rows})],api),/WORKBENCH_SESSION_INVALID/);
      assert.deepEqual(await otherRoot(),fresh);
      const same=form(await root()),audit=await audits();
      for(const role of ['anon','authenticated','service_role']){
        const grants=await one("select has_function_privilege($1,'public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)','execute') can_save",[role]);
        assert.equal(grants.can_save,role==='service_role');
      }
      await one('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
      for(const save of [root,native])await assert.rejects(save(same),/PLATFORM_ADMIN_REQUIRED/);
      assert.deepEqual(await audits(),audit);
    });
  }finally{await db.close();}
});
