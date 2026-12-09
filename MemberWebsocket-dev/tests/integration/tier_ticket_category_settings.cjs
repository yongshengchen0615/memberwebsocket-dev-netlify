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
