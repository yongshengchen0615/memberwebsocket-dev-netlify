const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const sql=fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations/20261129102000_tier_privileges.sql'),'utf8');
const random=()=>crypto.randomUUID();

test('AC-001..008: PG17 migration, merchant blueprint, authorization, CAS and isolation',async(t)=>{
 const h=await fixture({...await database()});
 try{
  const first=(await h.approve('U'+'8'.repeat(32),'privileges-'+random().slice(0,8))).runtime_schema;
  await h.db.exec(sql);
  await t.test('public and existing tenant have new columns and restricted RPC',async()=>{
   for(const schema of ['public',first]){
    const columns=(await h.db.query('select column_name from information_schema.columns where table_schema=$1 and table_name=$2',[schema,'membership_tier_settings'])).rows.map(r=>r.column_name);
    for(const name of ['usable_tickets_per_booking','max_online_booking_days','activity_bonus_percent','activity_bonus_points'])assert.ok(columns.includes(name),schema+'.'+name);
    const hasColumn=(await h.db.query('select count(*)::integer n from information_schema.columns where table_schema=$1 and table_name=$2 and column_name=$3',[schema,'booking_completion_settlements','tier_bonus_details'])).rows[0].n;
    assert.equal(hasColumn,1);
    assert.equal((await h.db.query('select has_function_privilege($1,$2,$3) allowed',['anon',schema+'.save_tier_settings_with_privileges(text,jsonb)','EXECUTE'])).rows[0].allowed,false);
    assert.equal((await h.db.query('select has_function_privilege($1,$2,$3) allowed',['service_role',schema+'.save_tier_settings_with_privileges(text,jsonb)','EXECUTE'])).rows[0].allowed,true);
   }
  });
  await t.test('tier save retains validation and ledger-derived per-member results',async()=>{
   const rows=[
    {tierKey:'general',requiredServiceMinutes:0,styleKey:'forest',usableTicketsPerBooking:2,maxOnlineBookingDays:10,activityBonusPercent:5,activityBonusPoints:1},
    {tierKey:'silver',requiredServiceMinutes:60,styleKey:'ocean',usableTicketsPerBooking:3,maxOnlineBookingDays:20,activityBonusPercent:15,activityBonusPoints:2},
    {tierKey:'gold',requiredServiceMinutes:120,styleKey:'gold',usableTicketsPerBooking:4,maxOnlineBookingDays:40,activityBonusPercent:25,activityBonusPoints:3},
    {tierKey:'platinum',requiredServiceMinutes:180,styleKey:'platinum',usableTicketsPerBooking:5,maxOnlineBookingDays:60,activityBonusPercent:30,activityBonusPoints:4},
   ];
   await h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(rows)]);
   const stored=(await h.db.query('select tier_key,activity_bonus_percent,activity_bonus_points from public.membership_tier_settings order by required_service_minutes')).rows;
   assert.deepEqual(stored.map(r=>r.tier_key),['general','silver','gold','platinum']);
   assert.deepEqual(stored.map(r=>r.activity_bonus_percent),[5,15,25,30]);
   const member=(await h.db.query("insert into public.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,$2,'active','active',true) returning id",['U'+'7'.repeat(32),'CI-'+random().slice(0,8)])).rows[0].id;
   const lookup=async()=>(await h.db.query('select public.member_booking_tier_privileges($1) p',[member])).rows[0].p;
   assert.equal((await lookup()).maxOnlineBookingDays,10);
   await h.db.query("insert into public.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id) values(public.new_public_id('SE'),$1,120,'synthetic','synthetic',$2)",[member,'tier-integ-'+random()]);
   assert.equal((await lookup()).maxOnlineBookingDays,40);
   const bad=rows.map(x=>({...x}));bad[2].activityBonusPoints=51;
   await assert.rejects(h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(bad)]),/INVALID_TIER_PRIVILEGES/);
   assert.equal((await h.db.query("select activity_bonus_points from public.membership_tier_settings where tier_key='gold'")).rows[0].activity_bonus_points,3);
  });
  await t.test('AC-009: prevent tier max below merchant min, including when merchant settings change',async()=>{
   // A fresh isolated public schema need not contain booking_settings(id=1);
   // use an actual persisted row so both update directions exercise the DB trigger.
   await h.db.query("insert into public.booking_settings(id,updated_by,min_advance_days) values(1,'tier-ci',7) on conflict (id) do update set min_advance_days=excluded.min_advance_days");
   assert.equal((await h.db.query('select min_advance_days from public.booking_settings where id=1')).rows[0].min_advance_days,7);
   await assert.rejects(h.db.query("update public.membership_tier_settings set max_online_booking_days=3 where tier_key='general'"),/INVALID_ADVANCE_WINDOW/);
   await assert.rejects(h.db.query('update public.booking_settings set min_advance_days=11 where id=1'),/INVALID_ADVANCE_WINDOW/);
   assert.equal((await h.db.query('select min_advance_days from public.booking_settings where id=1')).rows[0].min_advance_days,7);
   assert.equal((await h.db.query("select max_online_booking_days from public.membership_tier_settings where tier_key='general'")).rows[0].max_online_booking_days,10);
  });
  await t.test('future merchant blueprint contains new table columns, RPC and trigger',async()=>{
   const snapshot=(await h.db.query("select snapshot from platform_private.business_templates where version='business-v1-20261019'")).rows[0].snapshot;
   assert.ok(snapshot.tables.find(t=>t.name==='membership_tier_settings').columns.some(c=>c.name==='activity_bonus_percent'));
   assert.ok(snapshot.functions.some(fn=>fn.name==='member_booking_tier_privileges'));
   assert.ok(snapshot.functions.some(fn=>fn.name==='award_booking_tier_activity_bonus'));
   assert.ok(snapshot.functions.some(fn=>fn.name==='tier_allows'));
   for(const schema of ['public',first]){
    const checked=(await h.db.query('select '+schema+".tier_allows('silver','{general,silver}'::text[]) allowed")).rows[0].allowed;
    assert.equal(checked,true,'existing '+schema+' ticket binding can check tier without cross-schema function');
   }
   assert.ok(snapshot.triggers.some(tr=>tr.name==='booking_tier_activity_bonus_after_settlement'));
   for(const name of ['tier_ticket_selection_limit_guard','tier_window_tier_guard','tier_window_booking_guard']) assert.ok(snapshot.triggers.some(tr=>tr.name===name),name);
   for(const name of ['enforce_tier_ticket_selection_limit','guard_tier_booking_window']) assert.ok(snapshot.functions.some(fn=>fn.name===name),name);
   const next=(await h.approve('U'+'9'.repeat(32),'privileges-new-'+random().slice(0,8))).runtime_schema;
   assert.equal((await h.db.query('select count(*)::integer n from '+next+'.membership_tier_settings')).rows[0].n,4);
   assert.equal((await h.db.query("select count(*)::integer n from information_schema.columns where table_schema=$1 and column_name='activity_bonus_percent'",[next])).rows[0].n,1);
  });
  // The original migration's guard remains tested above; now verify the
  // follow-up upgrade independently on the same existing tenant/transactions.
  const independent=fs.readFileSync(path.resolve(__dirname,
    '../../../supabase/migrations/20261129143000_tier_booking_window_independent.sql'),'utf8');
  await h.db.exec(independent);
  await t.test('AC-011: low tier max and high merchant lead time both save, with actual booking guards intact',async()=>{
    for(const schema of ['public',first]){
      const rows=(await h.db.query(
        "select tgname from pg_trigger tg join pg_class r on r.oid=tg.tgrelid join pg_namespace n on n.oid=r.relnamespace where n.nspname=$1 and tgname in ('tier_window_tier_guard','tier_window_booking_guard')",
        [schema])).rows;
      assert.equal(rows.length,0,'old validation trigger remains in '+schema);
      assert.equal((await h.db.query(
        "select count(*)::integer n from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace where ns.nspname=$1 and p.proname='guard_tier_booking_window'",
        [schema])).rows[0].n,0);
    }
    await h.db.query("update public.membership_tier_settings set max_online_booking_days=3 where tier_key='general'");
    await h.db.query('update public.booking_settings set min_advance_days=13 where id=1');
    assert.equal((await h.db.query("select max_online_booking_days from public.membership_tier_settings where tier_key='general'")).rows[0].max_online_booking_days,3);
    assert.equal((await h.db.query('select min_advance_days from public.booking_settings where id=1')).rows[0].min_advance_days,13);
    const tiers=[
      {tierKey:'general',requiredServiceMinutes:0,styleKey:'forest',maxOnlineBookingDays:2},
      {tierKey:'silver',requiredServiceMinutes:60,styleKey:'ocean',maxOnlineBookingDays:4},
      {tierKey:'gold',requiredServiceMinutes:120,styleKey:'gold',maxOnlineBookingDays:6},
      {tierKey:'platinum',requiredServiceMinutes:180,styleKey:'platinum',maxOnlineBookingDays:8}
    ];
    await h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(tiers)]);
    assert.equal((await h.db.query("select max_online_booking_days from public.membership_tier_settings where tier_key='general'")).rows[0].max_online_booking_days,2);
    const fn=(await h.db.query("select pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace where ns.nspname='public' and p.proname='enforce_booking_advance_window'")).rows[0].definition;
    assert.match(fn,/BOOKING_TOO_EARLY/);
    assert.match(fn,/BOOKING_TOO_FAR/);
  });
  const visibilitySql=fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations/20261129130000_monthly_tier_privilege_visibility.sql'),'utf8');
  await h.db.exec(visibilitySql);
  const minimumSql=fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations/20261130062000_tier_min_online_booking_days.sql'),'utf8');
  await h.db.exec(minimumSql);
  const legacySql=fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations/20261130062500_tier_notice_legacy_booking_checks.sql'),'utf8');
  await h.db.exec(legacySql);
  await t.test('AC-018: PG17 nullable tier lead time saves atomically, validates and provisions future merchants',async()=>{
    for(const schema of ['public',first]){
      const has=(await h.db.query('select count(*)::integer n from information_schema.columns where table_schema=$1 and table_name=$2 and column_name=$3',[schema,'membership_tier_settings','min_online_booking_days'])).rows[0].n;
      assert.equal(has,1);
      const anon=(await h.db.query('select has_function_privilege($1,$2,$3) allowed',['anon',schema+'.save_tier_settings_with_privileges(text,jsonb)','EXECUTE'])).rows[0].allowed;
      assert.equal(anon,false);
    }
    const current=(await h.db.query("select tier_key,required_service_minutes,style_key from public.membership_tier_settings order by required_service_minutes")).rows;
    const values=[null,0,2,365];
    const rows=current.map((r,i)=>({tierKey:r.tier_key,requiredServiceMinutes:r.required_service_minutes,styleKey:r.style_key,minOnlineBookingDays:values[i]}));
    await h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(rows)]);
    const stored=(await h.db.query('select tier_key,min_online_booking_days from public.membership_tier_settings order by required_service_minutes')).rows;
    assert.deepEqual(stored.map(x=>x.min_online_booking_days),values);
    for(const value of [-1,366,1.5,'3']){
      const rejected=rows.map(x=>({...x}));rejected[1].minOnlineBookingDays=value;
      await assert.rejects(h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(rejected)]),/INVALID_TIER_PRIVILEGES/);
    }
    assert.equal((await h.db.query("select min_online_booking_days from public.membership_tier_settings where tier_key='silver'")).rows[0].min_online_booking_days,0,'invalid save rolled back');
    const legacy=rows.map(({minOnlineBookingDays,...rest})=>rest);
    await h.db.query('select public.save_tier_settings_with_privileges($1,$2::jsonb)',[h.root,JSON.stringify(legacy)]);
    assert.equal((await h.db.query("select min_online_booking_days from public.membership_tier_settings where tier_key='silver'")).rows[0].min_online_booking_days,0,'old clients keep minimum');
    const snapshot=(await h.db.query("select snapshot from platform_private.business_templates where version='business-v1-20261019'")).rows[0].snapshot;
    assert.ok(snapshot.tables.find(x=>x.name==='membership_tier_settings').columns.some(x=>x.name==='min_online_booking_days'));
    assert.ok(snapshot.constraints.some(x=>x.name==='membership_tier_settings_min_online_booking_days_check'));
    assert.ok(snapshot.functions.find(x=>x.name==='member_booking_tier_privileges').definition.includes('minOnlineBookingDays'));
    const merchant=(await h.approve('U'+'5'.repeat(32),'tier-min-'+random().slice(0,8))).runtime_schema;
    assert.equal((await h.db.query('select count(*)::integer n from information_schema.columns where table_schema=$1 and table_name=$2 and column_name=$3',[merchant,'membership_tier_settings','min_online_booking_days'])).rows[0].n,1);
    const trigger=(await h.db.query("select pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace where ns.nspname='public' and p.proname='enforce_booking_advance_window'")).rows[0].definition;
    assert.match(trigger,/v_min_days:=coalesce\(v_tier_min_days,v_settings.min_advance_days,0\)/);
  });
  await t.test('AC-019: member booking and contact/group SQL writes honor effective notice without changing other logic',async()=>{
    const functions=['create_booking_bundle_request','update_booking_bundle_request',
      'create_group_booking_request','update_group_booking_request'];
    for(const schema of ['public',first]){
      const res=await h.db.query('select p.proname,pg_get_functiondef(p.oid) def from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname=$1 and p.proname IN (SELECT jsonb_array_elements_text($2::jsonb))',[schema,functions]);
      assert.equal(res.rows.length,4);
      for(const f of res.rows){
        assert.match(f.def,/member_booking_tier_privileges\(p_member_id\)/,'tier-bound online date for '+schema+'.'+f.proname);
        assert.match(f.def,/minOnlineBookingDays/);
        assert.match(f.def,/BOOK-%/,'only BOOK- online requests receive tier override');
        assert.match(f.def,/v_settings.min_advance_days/,'non-member calls inherit shop minimum');
        assert.match(f.def,/BOOKING_TOO_EARLY/,'retains early rejection');
      }
    }
    // Repeated migrations must not mutate code or erase existing constraints.
    await h.db.exec(legacySql);
    const blueprint=(await h.db.query("select snapshot from platform_private.business_templates where version='business-v1-20261019'")).rows[0].snapshot;
    for(const name of functions){
      const body=blueprint.functions.find(x=>x.name===name)?.definition;
      assert.ok(body,'template includes '+name);
      assert.match(body,/minOnlineBookingDays/,'future merchant uses same early-date check');
    }
    const next=(await h.approve('U'+'7'.repeat(32),'tier-min-legacy-'+random().slice(0,8))).runtime_schema;
    const fresh=await h.db.query('select p.proname,pg_get_functiondef(p.oid) def from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname=$1 and p.proname IN (SELECT jsonb_array_elements_text($2::jsonb))',[next,functions]);
    assert.equal(fresh.rows.length,4);
    for(const f of fresh.rows)assert.match(f.def,/minOnlineBookingDays/);
  });
  await t.test('AC-012: future merchant blueprint cannot reintroduce cross-setting guard',async()=>{
    const snapshot=(await h.db.query("select snapshot from platform_private.business_templates where version='business-v1-20261019'")).rows[0].snapshot;
    for(const name of ['tier_window_tier_guard','tier_window_booking_guard'])
      assert.ok(!snapshot.triggers.some(t=>t.name===name),name);
    assert.ok(!snapshot.functions.some(f=>f.name==='guard_tier_booking_window'));
    assert.ok(snapshot.functions.some(f=>f.name==='enforce_booking_advance_window'));
    assert.ok(snapshot.triggers.some(t=>t.name==='tier_ticket_selection_limit_guard'));
    const merchant=(await h.approve('U'+'6'.repeat(32),'independent-new-'+random().slice(0,8))).runtime_schema;
    const remaining=(await h.db.query(
      "select count(*)::integer n from pg_trigger tg join pg_class r on r.oid=tg.tgrelid join pg_namespace ns on ns.oid=r.relnamespace where ns.nspname=$1 and tgname in ('tier_window_tier_guard','tier_window_booking_guard')",
      [merchant])).rows[0].n;
    assert.equal(remaining,0);
  });
 }finally{await h.db.close();}
});

test('AC447 PG17 daily point-ticket quota shares a Taipei date across bookings and redemptions',async t=>{
 const h=await fixture(await database());
 const {db}=h;
 const read=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
 const one=async (sql,args=[]) => (await db.query(sql,args)).rows[0];
 try{
  const s=(await h.approve('U'+'2'.repeat(32),'daily-active')).runtime_schema;
  await db.exec(sql);
  await db.exec(read('20261129130000_monthly_tier_privilege_visibility.sql'));
  await db.exec(read('20261130062000_tier_min_online_booking_days.sql'));
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(read('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  await db.exec(read('20261205164050_root_merchant_membership_tiers.sql'));
  await db.exec(read('20261205164529_root_preconfigure_membership_tiers.sql').split('DO $patch$')[0]);
  await db.exec(read('20261205164552_tier_ticket_category_limits.sql'));
  await db.exec(read('20261205164555_friend_booking_service_time_bonus.sql'));
  await db.exec(read('20261224006900_companion_booking_bonus_settings.sql'));
  await db.exec(read('20261226010700_tier_daily_ticket_settings.sql'));
  await db.exec(read('20261226010800_point_ticket_daily_usage.sql'));
  const line='U'+'5'.repeat(32);
  const member=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
    values($1,'POINT-DAILY','active','active',true) returning id`,[line])).id;
  await db.exec(`insert into ${s}.booking_service_types(name) values('Quota QA');
   insert into ${s}.point_card_settings(id,max_tickets_per_redemption,updated_by) values(1,4,'test')
    on conflict(id) do update set max_tickets_per_redemption=excluded.max_tickets_per_redemption;`);
  const service=(await one(`insert into ${s}.booking_services(title,created_by,service_type)
    values('Quota fixture','test','Quota QA') returning id`)).id;
  const card=(await one(`insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
    values('DAILY-QA','Daily QA','active','test','test') returning id`)).id;
  await one(`insert into ${s}.point_balances(member_id,point_card_id,stamps) values($1,$2,80)`,[member,card]);
  await one(`insert into ${s}.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
    select 'PT-'||i,$1,$2,2,'coupon','Point QA' from generate_series(1,30) i`,[member,card]);
  const today=(await one("select (clock_timestamp() at time zone 'Asia/Taipei')::date::text d")).d;
  const day=offset=>new Date(Date.parse(today+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
  const cap=async value=>db.query(`update ${s}.membership_tier_settings set point_tickets_per_use=$1 where tier_key='general'`,[value]);
  const booking=async(date,time)=>(await one(`with booked as (
    insert into ${s}.bookings(request_id,service_id,member_id,booking_date,start_time,end_time,technician_id)
    values($1,$2,$3,$4,$5::time,$5::time+interval '30 min',null) returning id
   ) insert into ${s}.booking_items(booking_id,service_id,service_title,unit_duration_minutes)
    select booked.id,service.id,service.title,service.duration_minutes
    from booked cross join ${s}.booking_services service
    where service.id in ($2,'00000000-0000-4000-8000-000000000010'::uuid)
    returning booking_id`,['QA-'+random(),service,member,date,time])).booking_id;
  const hold=(id,n,client=db)=>client.query(`insert into ${s}.booking_benefit_selections
   (booking_id,member_id,benefit_kind,benefit_ref) values($1,$2,'points',$3)`,[id,member,'PT-'+n]);
  const usage=async(date,exclude=null)=>(await one(`select ${s}.booking_point_ticket_daily_usage($1,$2,$3) n`,[member,date,exclude])).n;
  const redeem=async(ids,request)=>(await one(`select ${s}.redeem_point_tickets($1,$2::text[],$3) r`,
    [line,'{'+ids.map(n=>'PT-'+n).join(',')+'}',request])).r;
  const balance=async()=>(await one(`select stamps from ${s}.point_balances where member_id=$1 and point_card_id=$2`,[member,card])).stamps;
  const snapshot=async picks=>(await one(`select ${s}.validate_snapshot_ticket_selection($1,null,$2::jsonb,null) result`,
    [member,JSON.stringify(picks)])).result;
  const limit=/POINT_TICKET_DAILY_LIMIT_REACHED/;
  await cap(2);
  const first=await booking(day(1),'10:00'),second=await booking(day(1),'11:00');
  await hold(first,1);await hold(first,2);
  await t.test('AC447-01 pending reservations share the day, editing excludes only its own pending rows',async()=>{
   await assert.rejects(hold(second,3),limit);
   assert.equal(await usage(day(1)),2);
   assert.equal(await usage(day(1),first),0);
   assert.equal(await usage(day(1),second),2);
  });
  await t.test('AC447-02 concurrent distinct bookings cannot take the same final place',async()=>{
   await cap(1);
   const otherCard=(await one(`insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
     values('DAILY-QA-2','Second point card','active','test','test') returning id`)).id;
   await one(`insert into ${s}.point_balances(member_id,point_card_id,stamps) values($1,$2,10)`,[member,otherCard]);
   await one(`update ${s}.point_tickets set point_card_id=$1 where ticket_id='PT-6'`,[otherCard]);
   const ids=[await booking(day(3),'10:00'),await booking(day(3),'11:00')];
   // The original point-balance guard may serialize inserts before COMMIT.
   // Let each session finish independently, with both transactions opened.
   const clients=await Promise.all([db.connect(),db.connect()]);
   await Promise.all(clients.map(c=>c.query('begin')));
   const results=await Promise.allSettled(clients.map(async(c,i)=>{
    try{await hold(ids[i],i+5,c);await c.query('commit');}
    catch(e){await c.query('rollback');throw e;}
   }));
   assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
   assert.match(String(results.find(x=>x.status==='rejected').reason),limit);
   assert.equal(await usage(day(3)),1);
  });
  await t.test('AC447-03 lowering a limit preserves same-day reservations and refuses fresh direct use',async sub=>{
   await cap(2);
   const held=await booking(day(4),'13:00');
   await one(`update ${s}.bookings set status='confirmed' where id=$1`,[held]);
   // Seed an already-confirmed arrival on the current Taipei day regardless
   // of the runner's wall clock. All ticket and settlement guards stay on.
   await db.exec(`alter table ${s}.bookings disable trigger bookings_zz_enforce_live_clock`);
   try{await one(`update ${s}.bookings set booking_date=$1 where id=$2`,[today,held]);}
   finally{await db.exec(`alter table ${s}.bookings enable trigger bookings_zz_enforce_live_clock`);}
   const point=[{kind:'points',id:'PT-9'}];
   assert.equal((await snapshot(point)).length,1);
   await hold(held,7);await hold(held,8);
   await sub.test('AC447-09 snapshot must reconsider same-day holds at submission, independently per type',async()=>{
    for(const n of [1,2]){
      const ticket=await one(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by)
         values($1,'Event','coupon','active','test','test') returning id`,['QA-EVT-'+n]);
      await one(`insert into ${s}.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
         values($1,$2,$3,'coupon','Event')`,['E-'+n,ticket.id,member]);
    }
    const event=[{kind:'event',id:'E-2'}];
    assert.equal((await snapshot(event)).length,1);
    await one(`insert into ${s}.booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref)
       values($1,$2,'event','E-1')`,[held,member]);
    try {
      await assert.rejects(snapshot(point),limit);
      await assert.rejects(snapshot(event),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
      assert.deepEqual(await snapshot([]),[]);
    } finally {
      await one(`delete from ${s}.booking_benefit_selections where booking_id=$1 and benefit_kind='event'`,[held]);
    }
   });
   await cap(1);
   await db.exec(`update ${s}.point_card_settings set max_tickets_per_redemption=1`);
   await one(`update ${s}.booking_benefit_selections set status='pending' where booking_id=$1`,[held]);
   const version=(await one(`select updated_at from ${s}.bookings where id=$1`,[held])).updated_at;
   await one(`select ${s}.complete_booking_with_benefits_request($1,$2,'test','')`,[held,version]);
   assert.equal(await balance(),76);
   await assert.rejects(redeem([9],'DAILY-NEW-CLAIM'),limit);
   assert.equal(await balance(),76);
   assert.equal((await one(`select status from ${s}.point_tickets where ticket_id='PT-9'`)).status,'available');
   assert.equal(await usage(today,held),2);
   await db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    assert.equal((await tx.query(`select ${s}.booking_point_ticket_daily_usage($1,$2) n`,[member,today])).rows[0].n,2);
   });
  });
  await t.test('AC447-04 rescheduling respects capacity, cancellation releases only on the final decision',async()=>{
   await db.exec(`update ${s}.point_card_settings set max_tickets_per_redemption=4`);
   await cap(2);
   const moved=await booking(day(2),'12:00');
   await hold(moved,4);
   const move=()=>one(`update ${s}.bookings set booking_date=$1 where id=$2`,[day(1),moved]);
   await assert.rejects(move(),limit);
   assert.equal(await usage(day(2)),1);
   await one(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by='test',
     cancellation_source_status='pending' where id=$1`,[first]);
   await assert.rejects(hold(second,3),limit);
   await one(`update ${s}.bookings set status='cancelled',cancellation_decision='approved',
     cancellation_reviewed_at=now(),cancellation_reviewed_by='test',cancelled_by='test',cancelled_at=now()
     where id=$1`,[first]);
   assert.equal(await usage(day(1)),0);
   await hold(second,3);await move();
   assert.equal(await usage(day(1)),2);
   assert.equal(await usage(day(2)),0);
   assert.equal(await usage(day(1),moved),1);
   assert.equal((await one(`select ${s}.booking_event_ticket_daily_usage($1,$2) n`,[member,day(1)])).n,0);
  });
  await t.test('AC447-05 zero and unset keep the merchant cap, and a direct replay cannot spend twice',async()=>{
   await cap(0);
   assert.equal((await redeem([9,10],'POINT-DAY-DIRECT')).alreadyApplied,false);
   assert.equal(await usage(today),4);
   assert.equal(await balance(),72);
   await cap(null);
   await assert.rejects(redeem([11],'POINT-DAY-NEXT'),limit);
   await db.exec(`update ${s}.point_card_settings set max_tickets_per_redemption=1`);
   assert.equal((await redeem([9,10],'POINT-DAY-DIRECT')).alreadyApplied,true);
   assert.equal(await balance(),72);
   await assert.rejects(redeem([11,12],'POINT-DAY-LARGE'),/TICKET_BATCH_LIMIT_EXCEEDED/);
   await db.exec(`update ${s}.point_card_settings set max_tickets_per_redemption=0`);
   await cap(0);
   assert.equal((await redeem([11],'POINT-DAY-UNLIMITED')).alreadyApplied,false);
   assert.equal(await usage(today),5);
   assert.equal(await balance(),70);
  });
  await t.test('AC447-06 Taipei midnight splits days, and changing a date cannot double-use a slot',async()=>{
   await cap(1);
   const use=(n,instant)=>one(`update ${s}.point_tickets set status='used',used_at=$2::timestamptz where ticket_id=$1`,['PT-'+n,instant]);
   await use(12,day(-4)+'T15:59:59.999999Z');
   await use(13,day(-4)+'T16:00:00Z');
   assert.equal(await usage(day(-4)),1);
   assert.equal(await usage(day(-3)),1);
   await assert.rejects(use(12,day(-4)+'T16:00:00Z'),limit);
   assert.equal(await usage(day(-4)),1);
   assert.equal(await usage(day(-3)),1);
  });
  await t.test('AC447-07 existing and future merchants have isolated daily usage and restricted RPC access',async()=>{
   const future=(await h.approve('U'+'4'.repeat(32),'daily-future')).runtime_schema;
   for(const scope of ['public',s,future]){
    const rpc=scope+'.booking_point_ticket_daily_usage(uuid,date,uuid)';
    for(const role of ['anon','authenticated','service_role']){
     assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') ok",[role,rpc])).ok,role==='service_role');
    }
    assert.equal((await one(`select ${scope}.booking_point_ticket_daily_usage($1,$2) n`,[member,today])).n,scope===s?5:0);
    assert.equal((await one("select count(*)::int n from pg_trigger where tgrelid=$1::regclass and tgname='point_daily_selection_quota'",
      [scope+'.booking_benefit_selections'])).n,1);
   }
  });
  await t.test('AC447-08 changing or settling a newly created reservation inside one transaction still uses quota',async()=>{
   await cap(1);
   const newBooking=await booking(day(3),'14:00');
   await assert.rejects(db.transaction(async tx=>{
    await hold(newBooking,14,tx);
    await tx.query(`update ${s}.booking_benefit_selections set status='redeemed' where booking_id=$1`,[newBooking]);
    await tx.query(`update ${s}.point_tickets set status='used',used_at=($1::date::timestamp at time zone 'Asia/Taipei') where ticket_id='PT-14'`,[day(3)]);
   }),limit);
   assert.equal(await usage(day(3)),1);
   assert.equal((await one(`select status from ${s}.point_tickets where ticket_id='PT-14'`)).status,'available');
   assert.equal((await one(`select count(*)::int n from ${s}.booking_benefit_selections where booking_id=$1`,[newBooking])).n,0);
  });
  await t.test('AC447-10 concurrent direct point-ticket uses with one place left',async()=>{
    assert.equal(await usage(today),5);
    await cap(6);
    const before=await balance();
    const clients=await Promise.all([db.connect(),db.connect()]);
    await Promise.all(clients.map(c=>c.query('begin')));
    const results=await Promise.allSettled(clients.map(async (c,i)=>{
      try{
        await c.query(`select ${s}.redeem_point_tickets($1,$2::text[],$3)`,[line,['PT-'+(15+i)],'DAILY-POINT-RACE-'+i]);
        await c.query('commit');
      }catch(e){await c.query('rollback');throw e;}
    }));
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1, results.map(x=>String(x.reason)).join(' '));
    assert.match(String(results.find(x=>x.status==='rejected').reason),limit);
    assert.equal(await usage(today),6);
    assert.equal(await balance(),before-2);
    assert.equal((await one(`select count(*)::int n from ${s}.point_tickets where ticket_id in ('PT-15','PT-16') and status='available'`)).n,1);
    const winner=results.findIndex(x=>x.status==='fulfilled');
    assert.equal((await redeem([15+winner],'DAILY-POINT-RACE-'+winner)).alreadyApplied,true);
    assert.equal(await balance(),before-2);
  });
  await t.test('AC447-11 concurrent direct event-ticket uses with one place left',async()=>{
    const clients=await Promise.all([db.connect(),db.connect()]);
    await Promise.all(clients.map(c=>c.query('begin')));
    const results=await Promise.allSettled(clients.map(async(c,i)=>{
      try{
        await c.query(`select ${s}.redeem_event_ticket($1,$2,null::jsonb)`,[line,'E-'+(1+i)]);
        await c.query('commit');
      }catch(e){await c.query('rollback');throw e;}
    }));
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1,results.map(x=>String(x.reason)).join(' '));
    assert.match(String(results.find(x=>x.status==='rejected').reason),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
    assert.equal((await one(`select ${s}.booking_event_ticket_daily_usage($1,$2,null) n`,[member,today])).n,1);
    assert.equal((await one(`select count(*)::int n from ${s}.event_ticket_claims where claim_id in ('E-1','E-2') and status='claimed'`)).n,1);
    assert.equal(await usage(today),6);
  });
  await t.test('AC447-12 reprovisioning an existing merchant keeps the daily limits and settlement guards',async()=>{
    await one(`select public.platform_provision_business(id) from platform_private.tenants where runtime_schema=$1`,[s]);
    assert.equal((await one(`select count(*)::int n from pg_trigger where tgrelid=$1::regclass and tgname='point_daily_selection_quota'`,[s+'.booking_benefit_selections'])).n,1);
    assert.equal(await usage(today),6);
    await assert.rejects(redeem([17],'DAILY-AFTER-REPROVISION'),limit);
  });
  await t.test('AC447-13 retrospective receipt checks actual Taipei redemption day after a lower limit',async()=>{
    const who=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
      values($1,'BACKDATED-DAILY','active','active',true) returning id`,['U'+'7'.repeat(32)])).id;
    await one(`insert into ${s}.point_balances(member_id,point_card_id,stamps) values($1,$2,20)`,[who,card]);
    await one(`insert into ${s}.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
      select 'BACK-'||i,$1,$2,2,'coupon','Backdated' from generate_series(1,4) i`,[who,card]);
    const used=async date=>(await one(`select ${s}.booking_point_ticket_daily_usage($1,$2,null) n`,[who,date])).n;
    await cap(2);
    await one(`update ${s}.point_tickets set status='used',used_at=($1::date::timestamp at time zone 'Asia/Taipei')
      where ticket_id in ('BACK-1','BACK-2')`,[day(-1)]);
    await cap(1);
    await db.exec(`update ${s}.booking_settings set require_primary_technician=false`);
    const register=async n=>{
      const id='BR-BACKDATED-'+n;
      await one(`insert into ${s}.booking_receipts(receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode)
        values($1,$2,$3,$4,'image/jpeg',100,'awaiting_review','accessible')`,[id,who,'REQUEST-DAY-'+n,'tmp/back-'+n]);
      return one(`select ${s}.register_snapshot_receipt_v2(receipt_id,updated_at,$1,null,$2,'10:00',$3,$4,'') r
        from ${s}.booking_receipts where receipt_id=$5`,['U'+'2'.repeat(32),day(-1),
          JSON.stringify([{serviceId:service,minutes:30,quantity:1}]),JSON.stringify([{kind:'points',id:'BACK-'+n}]),id]);
    };
    assert.equal(await used(today),0);
    await register(3);
    assert.equal(await used(day(-1)),2);
    assert.equal(await used(today),1);
    await assert.rejects(register(4),limit);
    assert.equal((await one(`select stamps from ${s}.point_balances where member_id=$1 and point_card_id=$2`,[who,card])).stamps,18);
  });
 }finally{await db.close();}
});

test('bronze label survives repeated saves on existing and newly provisioned merchants',async()=>{
 const h=await fixture(await database());
 const migrate=file=>h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',file),'utf8'));
 const create=async digit=>(await h.approve('U'+digit.repeat(32),'bronze-'+random().slice(0,8))).runtime_schema;
 const settings=['general','silver','gold','platinum'].map((tierKey,i)=>({
  tierKey,requiredServiceMinutes:[0,600,1800,3600][i],styleKey:['forest','ocean','gold','platinum'][i]
 }));
 const save=(s,rows=settings)=>h.db.query('select '+s+'.save_tier_settings($1,$2::jsonb)',[h.root,JSON.stringify(rows)]);
 const tiers=async s=>(await h.db.query('select * from '+s+'.membership_tier_settings order by required_service_minutes')).rows;
 const attrs=async s=>(await h.db.query("select oid,proacl::text,proconfig,prosecdef from pg_proc where pronamespace=$1::regnamespace and proname='save_tier_settings'",[s])).rows;
 const fix=()=>migrate('20261231095341_bronze_tenant_tier_label.sql');
 try{
  const original=await create('2');
  await migrate('20261128155000_general_tier_bronze_label.sql');
  const later=await create('3');
  await save(later);
  const before=await tiers(later),acl=await attrs(later);
  assert.equal(before[0].tier_label,'一般會員');
  await h.db.exec("update "+original+".membership_tier_settings set tier_label='自訂稱呼' where tier_key='general'");
  const custom=await tiers(original);
  await fix();
  assert.deepEqual(await tiers(later),before.map(row=>row.tier_key==='general'?{...row,tier_label:'銅級會員'}:row));
  assert.deepEqual(await attrs(later),acl);
  assert.deepEqual(await tiers(original),custom);
  const fresh=await create('4');
  for(const scope of [later,fresh]){
   for(let i=0;i<2;i++){
    await save(scope);
    const after=await tiers(scope);
    assert.deepEqual(after.map(r=>r.tier_label),['銅級會員','銀級會員','金級會員','白金會員']);
    assert.deepEqual(after.map(r=>[r.tier_key,r.required_service_minutes,r.style_key]),
     settings.map(r=>[r.tierKey,r.requiredServiceMinutes,r.styleKey]));
   }
   await assert.rejects(save(scope,settings.map(r=>({...r,expectedUpdatedAt:'2001-01-01T00:00:00Z'}))),/CONFLICT/);
  }
  const stable=await tiers(later);
  await fix();
  assert.deepEqual(await tiers(later),stable);
  assert.deepEqual(await tiers(original),custom);
 }finally{await h.db.close();}
});
