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
    const next=(await h.approve('U'+'6'.repeat(32),'tier-min-legacy-'+random().slice(0,8))).runtime_schema;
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
