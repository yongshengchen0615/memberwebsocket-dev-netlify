const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const file=name=>path.join(__dirname,'../../../supabase/migrations/'+name+'.sql');
const sql=name=>fs.readFileSync(file(name),'utf8');
const target='20261229150100_offer_use_guard';
const user='U'+'9'.repeat(32);
const gps={latitude:25,longitude:121,accuracy:5};

async function setup(h,s){
 const db=h.db;
 // Reproduce the real entitlement, ownership, expiry, quota and tier rewrites
 // of both RPCs in order. Omit the unrelated root settings UI.
 for(const name of [
   '20261111122500_event_ticket_friend_transfer','20261111122600_event_ticket_friend_transfer_tenant',
   '20261111134000_event_ticket_one_time_gift_tier_exemption','20261123120000_event_ticket_automatic_issuance',
   '20261123133000_event_ticket_redemption_quota_not_issuance','20261124143000_event_ticket_relative_validity',
   '20261127010000_tier_inheritance_late_issuance',
 ])await db.exec(sql(name));
 // This fixture supplies the tier reader and the 032000 column contract.
 // Synthetic lists can be seeded without enabling the admin date writer.
 await db.exec(sql('20261204204600_booking_roster_internal_base_writers').split('create function platform_private.install_')[0]);
 await db.exec(sql('20261229150000_offer_usable_dates').split('CREATE FUNCTION platform_private.guard_offer_usable_dates')[0]);
 await db.exec(`
  create function platform_private.install_offer_usable_dates(s text) returns void language plpgsql as $body$
  begin
   execute format('alter table %I.event_tickets add column usable_dates jsonb',s);
   execute format('create function %1$I.member_booking_tier_privileges(uuid) returns jsonb language sql as
      $$select jsonb_build_object(''tierKey'',%1$I.current_tier_key($1))$$',s);
  end $body$;
  select platform_private.install_offer_usable_dates('public'),platform_private.install_offer_usable_dates('${s}');
 `);
 const dates=sql('20261229150000_offer_usable_dates');
 await db.exec('CREATE FUNCTION platform_private.provision_offer_usable_dates()'+dates
   .split('CREATE FUNCTION platform_private.provision_offer_usable_dates()')[1].split('REVOKE ALL')[0]);
 await db.exec('CREATE TRIGGER zzzz_offer_usable_dates'+dates
   .split('CREATE TRIGGER zzzz_offer_usable_dates')[1].split('-- Root settings')[0]);
 await db.exec(sql('20261205164552_tier_ticket_category_limits').split('CREATE OR REPLACE FUNCTION public.platform_root_merchant_membership_tiers')[0]);
 await db.exec(sql('20261212204500_root_native_member_direct_event_ticket').split('CREATE FUNCTION public.platform_root_native_member_event_ticket_catalog')[0]);
}

test('AC449 PG17: independent event-ticket use and count, no changes to shared booking or batch',async t=>{
 const h=await fixture(await database());
 const {db}=h;
 const one=async(q,p)=>(await db.query(q,p)).rows[0];
 try{
  const s=(await h.approve('U'+'8'.repeat(32),'offer-use-first')).runtime_schema;
  await setup(h,s);
  const shared=async()=> (await db.query(`select n.nspname,p.proname,pg_get_functiondef(p.oid) as def,p.proacl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','${s}') and p.proname in
      ('redeem_member_tickets_for_booking_request','redeem_event_tickets_with_location','redeem_event_tickets_for_booking_request',
       'validate_snapshot_ticket_selection','replace_booking_benefit_selections_request','booking_event_ticket_daily_usage')
    order by p.oid`)).rows;
  const acl=async()=> (await db.query(`select p.oid,p.proowner,p.prosecdef,p.proacl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','${s}') and p.proname in ('redeem_event_ticket','count_today_usable_event_tickets')
    order by p.oid`)).rows;
  const before=await shared(),rights=await acl();
  await db.exec(sql(target));
  const tenant=(await h.approve('U'+'7'.repeat(32),'offer-use-new')).runtime_schema;
  await t.test('AC-01 predicate accepts only matching calendar days, independent of DateStyle and timezone',async()=>{
   const permits=async(dates,d)=>(await one('select platform_private.offer_usable_on($1::jsonb,$2::date) ok',[dates,d])).ok;
   await db.exec("set datestyle='SQL, DMY'; set timezone='Pacific/Honolulu'");
   try{
    assert.equal(await permits(null,'2028-02-29'),true);
    const midnight=await one(`select array_agg(platform_private.offer_usable_on('["2028-03-01"]',
     (u at time zone 'Asia/Taipei')::date) order by u) ok
     from unnest(array['2028-02-29 15:59:59+00','2028-02-29 16:00:00+00']::timestamptz[]) u`);
    assert.deepEqual(midnight.ok,[false,true]);
    for(const date of ['2028-02-29','2028-03-02'])assert.equal(await permits(['2028-02-29','2028-03-02'],date),true);
    for(const d of ['2028-03-01','infinity','-infinity',null])assert.equal(await permits(['2028-02-29','2028-03-02'],d),false);
    for(const list of [[],['2028-3-1'],'null','{"2028-03-01":true}','"2028-03-01"'])assert.equal(await permits(list,'2028-03-01'),false);
   }finally{await db.exec("reset datestyle; reset timezone");}
  });
  await t.test('AC-02 no booked, shared or snapshot RPC changes and write gate remains closed',async()=>{
   assert.ok(before.length>=12);
   assert.deepEqual(await shared(),before);
   assert.equal((await one('select platform_private.offer_usable_dates_enabled() ok')).ok,false);
   assert.equal(rights.length,6);
   assert.deepEqual(await acl(),rights);
   for(const role of ['anon','authenticated','service_role']){
    for(const fn of ['offer_usable_on(jsonb,date)','install_offer_use_guard(text)']){
     assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') ok",[role,'platform_private.'+fn])).ok,false);
    }
   }
   await assert.rejects(db.query("select platform_private.install_offer_use_guard('business_00000000000000000000000000000000')"),/PLATFORM_INVALID_BUSINESS_SCHEMA/);
   const installed=async()=> (await db.query(`select p.oid,pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','${s}','${tenant}') and p.proname in ('redeem_event_ticket','count_today_usable_event_tickets')
      and strpos(p.prosrc,'platform_private.offer_usable_on(')>0 order by p.oid`)).rows;
   const first=await installed();
   assert.equal(first.length,6,'existing, public and provisioned functions patched before installer replay');
   for(const scope of ['public',s,tenant])await db.query('select platform_private.install_offer_use_guard($1)',[scope]);
   assert.deepEqual(await installed(),first);
   assert.deepEqual(await acl(),rights);
  });
  const day="(clock_timestamp() at time zone 'Asia/Taipei')::date";
  const count=async scope=>(await one(`select ${scope}.count_today_usable_event_tickets($1) r`,[user])).r;
  const redeem=async(scope,id,position)=> (await one(position===undefined
    ? `select ${scope}.redeem_event_ticket($1,$2) r`
    : `select ${scope}.redeem_event_ticket($1,$2,$3) r`,position===undefined?[user,id]:[user,id,position])).r;
  const seed=async(scope,key,offset,location=false)=>{
   const row=await one(`insert into ${scope}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by,
       allowed_tier_keys,requires_location,redemption_locations,usable_dates)
     values($1,$1,'coupon','active','system','system','{general}',$2,
       case when $2 then '[{"name":"test","latitude":25,"longitude":121,"radiusMeters":100}]'::jsonb else '[]'::jsonb end,
       case when $3::int is null then null else jsonb_build_array(${day}+$3::int) end) returning id`,[key,location,offset]);
   return (await one(`select claim_id from ${scope}.event_ticket_claims where event_ticket_id=$1`,[row.id])).claim_id;
  };
  await db.exec(`insert into public.membership_tier_settings(tier_key,tier_label,required_service_minutes,style_key)
    values('general','Test',0,'forest');
    insert into public.event_ticket_settings default values`);
  for(const scope of ['public',s,tenant])await t.test('AC-03 current count and standalone RPC reject an unrelated day in '+scope,async()=>{
   await db.query(`insert into ${scope}.members(line_user_id,display_name,member_code,membership_status,status,is_test_account)
    values($1,'Test User','MEMBER-449','active','active',true)`,[user]);
   await db.exec(`update ${scope}.event_ticket_settings set max_tickets_per_day=8`);
   const blocked=await seed(scope,'blocked',1);
   const legacy=await seed(scope,'legacy',null);
   const current=await seed(scope,'current',0,true);
   const overview=await count(scope);
   await assert.rejects(redeem(scope,blocked),/EVENT_TICKET_NOT_AVAILABLE/);
   assert.equal(overview.availableTodayCount,2);
   assert.equal(overview.todayUsableCount,2);
   assert.deepEqual(await count(scope),overview);
   await assert.rejects(redeem(scope,blocked,{...gps,observedAt:new Date().toISOString()}),/EVENT_TICKET_NOT_AVAILABLE/);
   assert.equal((await one(`select count(*)::int n from ${scope}.audit_logs where target_id=$1`,[blocked])).n,0);
   await assert.rejects(redeem(scope,current,null),/LOCATION_REQUIRED/);
   assert.equal((await redeem(scope,current,{...gps,observedAt:new Date().toISOString()})).alreadyUsed,false);
   assert.equal((await redeem(scope,legacy)).alreadyUsed,false);
   await db.exec(`update ${scope}.event_tickets set usable_dates=jsonb_build_array(${day}+1) where event_ticket_id='current'`);
   assert.equal((await redeem(scope,current)).alreadyUsed,true);
   const final=await count(scope);
   assert.equal(final.usedTodayCount,2);
   assert.equal(final.remainingTodayCount,6);
   assert.equal(final.availableTodayCount,0);
  });
  await t.test('AC-04 same member identity in two businesses never authorizes another business claim',async()=>{
   const claim=await seed(s,'isolated',0);
   await assert.rejects(redeem(tenant,claim),/CLAIM_NOT_FOUND/);
   assert.equal((await count(tenant)).availableTodayCount,0);
   await db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    const row=(await tx.query(`select ${s}.count_today_usable_event_tickets($1) r`,[user])).rows[0].r;
    assert.equal(row.availableTodayCount,1);
    assert.equal((await tx.query(`select ${s}.redeem_event_ticket($1,$2) r`,[user,claim])).rows[0].r.alreadyUsed,false);
   });
  });
  await t.test('AC-05 original date range, tier and admin-issued exceptions still apply',async()=>{
   const future=await seed(s,'future',null);
   const ended=await seed(s,'ended',null);
   await db.exec(`update ${s}.event_tickets set starts_on=${day}+1 where event_ticket_id='future';
     update ${s}.event_tickets set ends_on=${day}-1 where event_ticket_id='ended'`);
   await assert.rejects(redeem(s,future),/EVENT_NOT_STARTED/);
   await assert.rejects(redeem(s,ended),/EVENT_ENDED/);
   const claim=await seed(s,'gift',0);
   await db.exec(`update ${s}.event_tickets set allowed_tier_keys='{platinum}' where event_ticket_id='gift'`);
   await assert.rejects(redeem(s,claim),/TIER_NOT_ALLOWED/);
   assert.equal((await count(s)).availableTodayCount,0);
   await db.query(`update ${s}.event_ticket_claims set administrator_issued=true where claim_id=$1`,[claim]);
   assert.equal((await count(s)).availableTodayCount,1);
   await db.exec(`update ${s}.event_tickets set usable_dates=jsonb_build_array(${day}+1) where event_ticket_id='gift'`);
   await assert.rejects(redeem(s,claim),/EVENT_TICKET_NOT_AVAILABLE/);
   assert.equal((await count(s)).availableTodayCount,0);
  });
  await t.test('AC-06 duplicate redemption is idempotent and daily limit remains enforced',async()=>{
   const id=await seed(tenant,'duplicate',0);
   const another=await seed(tenant,'over-cap',0);
   await db.exec(`update ${tenant}.event_ticket_settings set max_tickets_per_day=3`);
   const results=await Promise.all([1,2].map(()=>db.transaction(async tx=>
    (await tx.query(`select ${tenant}.redeem_event_ticket($1,$2) r`,[user,id])).rows[0].r.alreadyUsed)));
   assert.deepEqual(results.sort(),[false,true]);
   assert.equal((await one(`select count(*)::int n from ${tenant}.audit_logs where target_id=$1`,[id])).n,1);
   await assert.rejects(redeem(tenant,another),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
   const final=await count(tenant);
   assert.equal(final.usedTodayCount,3);
   assert.equal(final.availableTodayCount,1);
   assert.equal(final.todayUsableCount,0);
  });
 }finally{await db.close();}
});
