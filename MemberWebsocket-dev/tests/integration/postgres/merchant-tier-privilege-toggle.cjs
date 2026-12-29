const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const release=(db,file)=>db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
const sql=(schema)=>'"'+schema.replaceAll('"','""')+'"';
const id=()=>randomUUID().slice(0,8);

test('AC-TIER-006: PG17 disables saved rank privileges without erasing them and re-enables on Root toggle',async(t)=>{
 const h=await fixture({...await database()});
 try{
  const tenant=await h.approve('U'+'2'.repeat(32),'tier-perks-'+id());
  const s=sql(tenant.runtime_schema);
  // The real release has already installed booking price/type compatibility before
  // tier provisioning. Reproduce those dependencies instead of mocking installers.
  for(const file of [
   '20261105044538_booking_item_price_publishing.sql',
   '20261105063730_booking_immediate_price_publication_status.sql',
   '20261130094852_booking_price_metadata_update_guard.sql',
   '20261130095113_booking_type_rename_participant_snapshot_compat.sql',
   '20261130095641_booking_price_quote_conflict_precedence.sql',
   '20261129102000_tier_privileges.sql',
   '20261129143000_tier_booking_window_independent.sql',
   '20261130062000_tier_min_online_booking_days.sql',
   '20261130062500_tier_notice_legacy_booking_checks.sql',
   '20261201224000_platform_tenant_feature_entitlements.sql',
   '20261201225000_platform_tenant_quota_enforcement.sql',
   '20261202000500_membership_tier_feature_toggle.sql',
   '20261202001000_membership_tier_server_eligibility.sql',
   '20261202020000_membership_tier_privilege_toggle.sql',
  ])await release(h.db,file);
  const member=(await h.db.query(
    `insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
     values($1,$2,'active','active',true) returning id`,['U'+'3'.repeat(32),'TIER-CI-'+id()]
  )).rows[0].id;
  await h.db.query(`update ${s}.membership_tier_settings
    set usable_tickets_per_booking=2,max_online_booking_days=12,min_online_booking_days=3,
        activity_bonus_percent=20,activity_bonus_points=2 where tier_key='general'`);
  const privileges=async()=>(await h.db.query(`select ${s}.member_booking_tier_privileges($1) value`,[member])).rows[0].value;
  const enabled=async()=>(await h.db.query(`select ${s}.member_tiers_enabled() value`)).rows[0].value;
  await t.test('switch off bypasses tier RPC, bonus and ticket-cap triggers without clearing tier rows',async()=>{
   assert.equal(await enabled(),true);
   assert.equal((await privileges()).maxOnlineBookingDays,12);
   await h.db.query("update platform_private.tenants set entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','false'::jsonb) where id=$1",[tenant.id]);
   assert.equal(await enabled(),false);
   assert.deepEqual(await privileges(),{});
   const rows=(await h.db.query(`select usable_tickets_per_booking,max_online_booking_days,
      min_online_booking_days,activity_bonus_percent,activity_bonus_points
      from ${s}.membership_tier_settings where tier_key='general'`)).rows;
   assert.deepEqual(rows[0],{
     usable_tickets_per_booking:2,max_online_booking_days:12,min_online_booking_days:3,
     activity_bonus_percent:20,activity_bonus_points:2,
   });
   const triggerDefs=(await h.db.query(
     `select tgname,pg_get_triggerdef(t.oid) definition from pg_trigger t
      join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=$1 and not t.tgisinternal
       and tgname in('booking_tier_activity_bonus_after_settlement','tier_ticket_selection_limit_guard')`,
     [tenant.runtime_schema])).rows;
   assert.equal(triggerDefs.length,2);
   for(const row of triggerDefs)assert.match(row.definition,/member_tiers_enabled\(\)/);
   const window=(await h.db.query(`select pg_get_functiondef(p.oid) def
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname=$1 and p.proname='enforce_booking_advance_window'`,
     [tenant.runtime_schema])).rows[0].def;
   assert.match(window,/member_tiers_enabled\(\)/);
   assert.match(window,/v_settings\.min_advance_days/);
   assert.match(window,/v_settings\.max_advance_days/);
   assert.match(window,/BOOKING_TOO_EARLY/);
   assert.match(window,/BOOKING_TOO_FAR/);
  });
  await t.test('re-enable restores same thresholds and privileges without re-saving them',async()=>{
   await h.db.query("update platform_private.tenants set entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','true'::jsonb) where id=$1",[tenant.id]);
   assert.equal(await enabled(),true);
   const p=await privileges();
   assert.equal(p.usableTicketsPerBooking,2);
   assert.equal(p.maxOnlineBookingDays,12);
   assert.equal(p.minOnlineBookingDays,3);
   assert.equal((await h.db.query("select has_function_privilege('anon',$1,'EXECUTE') allowed",
     [tenant.runtime_schema+'.member_tiers_enabled()'])).rows[0].allowed,false);
  });
  await t.test('newly provisioned merchant receives identical enforcement and stays independent',async()=>{
   const future=await h.approve('U'+'4'.repeat(32),'tier-perks-new-'+id());
   const f=sql(future.runtime_schema);
   assert.equal((await h.db.query(`select ${f}.member_tiers_enabled() enabled`)).rows[0].enabled,true);
   const newTriggers=(await h.db.query(
     `select count(*)::int n from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=$1 and t.tgname in ('booking_tier_activity_bonus_after_settlement','tier_ticket_selection_limit_guard')
        and pg_get_triggerdef(t.oid) like '%member_tiers_enabled%'`,[future.runtime_schema])).rows[0].n;
   assert.equal(newTriggers,2);
  });
 }finally{await h.db.close();}
});
