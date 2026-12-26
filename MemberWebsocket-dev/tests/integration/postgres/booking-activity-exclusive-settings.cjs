const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const release=(db,file)=>db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
const identifier=s=>'"'+s.replaceAll('"','""')+'"';
const migration='20261226031000_booking_activity_exclusive_settings.sql';
test('AC505-050 PG17 merchant-exclusive selection is persisted and scoped across existing and new merchants',async t=>{
 const h=await fixture({...await database()});
 try{
  const a=await h.approve('U'+'2'.repeat(32),'activity-exclusive-a');
  const b=await h.approve('U'+'3'.repeat(32),'activity-exclusive-b');
  const A=identifier(a.runtime_schema),B=identifier(b.runtime_schema);
  const one=async(sql,args=[]) => (await h.db.query(sql,args)).rows[0];
  const seed=async(s,name,active=true)=>(await one(`insert into ${s}.booking_technicians(name,is_active,created_by) values($1,$2,'test:admin') returning id`,[name,active])).id;
  const a1=await seed(A,'QA A-one'),a2=await seed(A,'QA A-two'),a3=await seed(A,'QA A-disabled',false);
  const b1=await seed(B,'QA B-one');
  await h.db.exec('select 1');
  await release(h.db,'20261205164550_booking_primary_selection_policy.sql');
  await h.db.query(`update ${A}.booking_settings set primary_technician_id=$1 where id=1`,[a1]);
  await h.db.query(`update ${B}.booking_settings set primary_technician_id=$1 where id=1`,[b1]);
  await release(h.db,migration);
  const read=s=>one(`select primary_technician_id,primary_technician_ids,require_primary_technician from ${s}.booking_settings where id=1`);
  const save=(s,ids)=>h.db.query(`update ${s}.booking_settings set primary_technician_ids=$1::uuid[] where id=1`,['{'+ids.join(',')+'}']);
  await t.test('existing single selection remains authoritative for each merchant',async()=>{
   assert.deepEqual(await read(A),{primary_technician_id:a1,primary_technician_ids:[a1],require_primary_technician:true});
   assert.deepEqual(await read(B),{primary_technician_id:b1,primary_technician_ids:[b1],require_primary_technician:true});
  });
  await t.test('multiple valid choices preserve order, scalar compatibility and independent neighboring shop',async()=>{
   await save(A,[a2,a1]);
   assert.deepEqual(await read(A),{primary_technician_id:a2,primary_technician_ids:[a2,a1],require_primary_technician:true});
   assert.deepEqual(await read(B),{primary_technician_id:b1,primary_technician_ids:[b1],require_primary_technician:true});
  });
  await t.test('duplicate, disabled and foreign shop identifiers never change stored selection',async()=>{
   for(const ids of [[a1,a1],[a3],[b1],[a1,b1]])await assert.rejects(save(A,ids),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
   assert.deepEqual(await read(A),{primary_technician_id:a2,primary_technician_ids:[a2,a1],require_primary_technician:true});
  });
  await t.test('unrelated updates preserve list, old scalar writes remain compatible and clearing explicitly disables requirement',async()=>{
   await h.db.exec(`update ${A}.booking_settings set max_party_size=3 where id=1`);
   assert.deepEqual((await read(A)).primary_technician_ids,[a2,a1]);
   await h.db.query(`update ${A}.booking_settings set primary_technician_id=$1 where id=1`,[a1]);
   assert.deepEqual(await read(A),{primary_technician_id:a1,primary_technician_ids:[a1],require_primary_technician:true});
   await save(A,[]);
   assert.deepEqual(await read(A),{primary_technician_id:null,primary_technician_ids:[],require_primary_technician:false});
  });
  await t.test('future provisioned merchant gets list setting and guarded synchronization',async()=>{
   const c=await h.approve('U'+'4'.repeat(32),'activity-exclusive-c'),C=identifier(c.runtime_schema);
   const c1=await seed(C,'QA C-one');
   await save(C,[c1]);
   assert.deepEqual(await read(C),{primary_technician_id:c1,primary_technician_ids:[c1],require_primary_technician:true});
   await assert.rejects(save(C,[a1]),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
  });
 }finally{await h.db.close();}
});

test('AC505-CAL PG17 booking calendar projects only current same-merchant designations',async t=>{
 const h=await require('../business-platform-fixture.cjs')(await database());
 const {db}=h;
 try{
  const a=await h.approve('U'+'2'.repeat(32),'calendar-shop-a');
  const b=await h.approve('U'+'3'.repeat(32),'calendar-shop-b');
  const A=identifier(a.runtime_schema),B=identifier(b.runtime_schema);
  const sql=name=>fs.readFileSync(path.join(migrations,name),'utf8');
  const one=async(query,args=[]) => (await db.query(query,args)).rows[0];
  // Use the real leave tables, business gates, scalar and full-calendar functions,
  // and workbench session validation used on already configured merchants.
  await db.exec(sql('20261204204600_booking_roster_internal_base_writers.sql').match(
   /create function platform_private\.booking_roster_replace_once\([\s\S]+?\$fn\$;/)[0]);
  for(const name of [
   '20261204161000_technician_line_portal.sql','20261204200000_technician_roster_lifecycle.sql',
   '20261204201000_merchant_technician_feature_grant.sql','20261204202000_technician_calendar_grant.sql',
   '20261204203500_booking_primary_technician_calendar.sql','20261205091000_admin_technician_availability.sql',
   '20261205104000_admin_technician_leave_calendar.sql','20261205145000_technician_admin_leave_lock.sql',
   '20261205163260_root_merchant_entry_read_only.sql','20261205164120_root_merchant_booking_resources.sql',
   '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
   '20261205164280_root_native_booking_settings.sql','20261205164400_member_suspended_technician_roster.sql',
   '20261205164505_root_preconfigure_booking_basics.sql','20261205164533_root_native_member_onsite_settings.sql',
   '20261205164538_root_native_member_onsite_general_settings.sql','20261205164550_booking_primary_selection_policy.sql',
  ])await release(db,name);
  // Preserve the actual previous patch of this same calendar branch.
  await db.exec('DO $root$'+sql('20261223043000_member_booking_technician_policy.sql').split('DO $root$')[1]);
  // Use the same tier and daily-ticket installers as the existing TEST before #505.
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(sql('20261105044538_booking_item_price_publishing.sql').match(/create or replace function platform_private\.booking_price_authority_lock\(\)[\s\S]+?\$locks\$;/)[0]);
  await db.exec(sql('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  for(const fn of ['20261129102000_tier_privileges.sql','20261129130000_monthly_tier_privilege_visibility.sql','20261130062000_tier_min_online_booking_days.sql','20261205164050_root_merchant_membership_tiers.sql'])await release(db,fn);
  await db.exec(sql('20261205164529_root_preconfigure_membership_tiers.sql').split('DO $patch$')[0]);
  for (const fn of ['20261205164552_tier_ticket_category_limits.sql','20261205164555_friend_booking_service_time_bonus.sql','20261224006900_companion_booking_bonus_settings.sql']) await release(db,fn);
  await release(db,'20261226010700_tier_daily_ticket_settings.sql');
  await release(db,'20261226010800_point_ticket_daily_usage.sql');
  await release(db,migration);
  const tech=async(s,name)=>(await one(`insert into ${s}.booking_technicians(name) values($1) returning id`,[name])).id;
  const ten=await tech(A,'10'),thirtySeven=await tech(A,'37'),normal=await tech(A,'Other'),foreign=await tech(B,'Foreign');
  const configure=(s,ids)=>db.query(`update ${s}.booking_settings set primary_technician_ids=$1::uuid[] where id=1`,['{'+ids.join(',')+'}']);
  await configure(A,[thirtySeven,ten]);await configure(B,[foreign]);
  const leave=(tenant,id,start,end=start,archived=false,source='admin')=>db.query(`insert into platform_private.technician_vacations
    (tenant_id,technician_id,start_date,end_date,reason,archived_at,source)
    values($1,$2,$3,$4,'private reason',case when $5 then now() end,$6)`,[tenant,id,start,end,archived,source]);
  const startDate='2099-01-01',endDate='2099-01-31',scope='activity-exclusive';
  await leave(a.id,ten,'2098-12-31',startDate);
  await leave(a.id,thirtySeven,endDate,'2099-02-01');
  await leave(a.id,ten,'2099-01-15','2099-01-15',true);
  await leave(a.id,ten,'2099-02-01');
  await leave(a.id,normal,'2099-01-02');
  await leave(b.id,foreign,'2099-01-03');
  await leave(b.id,ten,'2099-01-04'); // shared UUID on a different tenant must not bleed into A
  await db.query(`insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)
    values($1,$2,'09:00','12:00'),($1,$3,'21:00','03:00')`,[a.id,ten,thirtySeven]);
  const token='a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
   values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,h.root,a.id]);
  const service=(statement,args)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(statement,args)).rows[0].result;
  });
  const rpc='public.platform_admin_booking_activity_exclusive_leave_calendar';
  const read=(tenant=a.id,start=startDate,end=endDate)=>service(`select ${rpc}($1,$2,$3) result`,[tenant,start,end]);
  const request={startDate,endDate,primaryOnly:false,scope};
  const root=(input=request,slug=a.slug,hash=token)=>service(
   'select public.platform_root_native_booking_settings($1,$2,$3,$4) result',
   [slug,hash,'admin.booking.technician-leave.calendar',JSON.stringify(input)]);
  const first={technicianId:ten,displayName:'10',startDate,endDate:startDate};
  const second={technicianId:thirtySeven,displayName:'37',startDate:endDate,endDate};
  const empty={scope,technicianIds:[],technicianLeaves:[]};
  const expected={scope,technicianIds:[thirtySeven,ten],technicianLeaves:[first,second]};
  // Share the actual overnight member calendar and its shift helpers with
  // this fixture so both projections read precisely the same persisted rows.
  await db.exec(`alter table ${A}.booking_settings add column if not exists technician_hours_enabled boolean;
    alter table ${A}.booking_technicians add column if not exists allowed_service_ids uuid[];
    alter table ${A}.members add column if not exists booking_allowed_technician_ids uuid[],
     add column if not exists booking_require_primary_technician boolean;
    update ${A}.booking_settings set technician_hours_enabled=true where id=1;
    insert into ${A}.booking_service_types(name) values('Calendar');
    insert into ${A}.booking_services(title,created_by,service_type) values('Calendar test','testing','Calendar')`);
  await release(db,'20261204204000_booking_roster_matching_primitives.sql');
  await db.exec(sql('20261205152800_member_show_manual_technicians.sql').split('-- Clock anchors')[0]);
  await db.exec(sql('20261205155000_technician_early_booking.sql').split('create function platform_private.technician_shift_contains')[0]);
  await db.exec(sql('20261211191734_booking_month_technician_leave_ready.sql').split('do $patch$')[0]);
  await release(db,'20261224006100_member_optional_date_projection.sql');
  await release(db,'20261226033000_booking_activity_exclusive_dates.sql');
  await release(db,'20261226040100_booking_activity_exclusive_root_resources.sql');
  await release(db,'20261226041400_booking_activity_exclusive_root_direct_resources.sql');
  // Run the actual release wrapper twice against this isolated database.
  // A retry must skip the registered migration, including the native patch.
  const {loadReleasePlan,migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const plan=loadReleasePlan(path.resolve(__dirname,'../../../..'),'testing');
  const calendar=plan.migrations.filter(m=>m.version==='20261226041500');
  assert.deepEqual(calendar.map(m=>m.filename),['20261226041500_booking_activity_exclusive_leave_calendar.sql']);
  const apply=migrationSQL({migrations:calendar},'a'.repeat(40));
  await db.exec(apply);
  await db.exec(apply);
  const {version,filename,checksum}=calendar[0];
  assert.deepEqual((await db.query('select version,filename,checksum from deployment_private.schema_releases')).rows,
   [{version,filename,checksum}]);
  await t.test('AC505 calendar follows the ordered IDs saved by direct root 041400 for the same merchant',async()=>{
   const write=async(ids)=>{
    const version=await one(`select updated_at::text as stamp from ${A}.booking_settings where id=1`);
    return service('select public.platform_root_merchant_booking_activity_exclusive_resources($1,$2,clock_timestamp(),$3,4,$4) result',
     [h.root,a.slug,version.stamp,JSON.stringify({primaryTechnicianIds:ids})]);
   };
   await write([ten,thirtySeven]);
   assert.deepEqual(await read(),{...expected,technicianIds:[ten,thirtySeven]});
   assert.deepEqual(await root(),await read());
   await write([thirtySeven]);
   assert.deepEqual(await root(),{scope,technicianIds:[thirtySeven],technicianLeaves:[second]});
   assert.deepEqual((await read(b.id)).technicianIds,[foreign]);
   await write([thirtySeven,ten]);
   assert.deepEqual(await root(),expected);
  });
  await t.test('new tenant after both 447 and 505 gets empty authorized calendar and daily quota RPC',async()=>{
   const c=await h.approve('U'+'4'.repeat(32),'calendar-shop-c');
   assert.deepEqual(await read(c.id),empty);
   const C=identifier(c.runtime_schema);
   assert.equal(await service(`select ${C}.booking_point_ticket_daily_usage($1,$2,null) result`,[crypto.randomUUID(),startDate]),0);
   const person=await tech(C,'New');
   await configure(C,[person]);
   await leave(c.id,person,startDate);
   assert.deepEqual(await read(c.id),{scope,technicianIds:[person],technicianLeaves:[{technicianId:person,displayName:'New',startDate,endDate:startDate}]});
  });
  await t.test('native calendar uses verified merchant and exact new scope without widening legacy reads',async()=>{
   assert.deepEqual(await root(),expected);
   assert.deepEqual(await root({startDate,endDate,primaryOnly:true}),{scope:'primary',technicianLeaves:[{...second,endDate:'2099-02-01'}]});
   const full=await root({startDate,endDate,primaryOnly:false});
   assert.deepEqual(full.technicianLeaves.map(item=>item.technicianId),[ten,normal,thirtySeven]);
   await assert.rejects(root({...request,primaryOnly:true}),/PLATFORM_INVALID_INPUT/);
   await assert.rejects(root({startDate,endDate,scope}),/PLATFORM_INVALID_INPUT/);
   for(const bad of ['other',null,false,['activity-exclusive']])
    await assert.rejects(root({...request,scope:bad}),/PLATFORM_INVALID_INPUT/);
   await assert.rejects(root(request,b.slug),/WORKBENCH_SESSION_INVALID/);
   await assert.rejects(root(request,a.slug,'b'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
  });
  await t.test('service projection keeps ordered IDs even on a day with no vacation',async()=>{
   assert.deepEqual(await read(),expected);
   assert.deepEqual(await read(a.id,'2099-01-15','2099-01-15'),{...expected,technicianLeaves:[]});
   assert.deepEqual(await read(b.id),{scope,technicianIds:[foreign],technicianLeaves:[
    {technicianId:foreign,displayName:'Foreign',startDate:'2099-01-03',endDate:'2099-01-03'},
   ]});
   assert.deepEqual(await read(crypto.randomUUID()),empty);
   // Clipping distinct overlapping ranges must not duplicate the marker.
   await leave(a.id,ten,startDate);
   assert.deepEqual(await read(),expected);
   await configure(A,[ten,thirtySeven]);
   assert.deepEqual((await root()).technicianIds,[ten,thirtySeven]);
   await configure(A,expected.technicianIds);
  });
  await t.test('service-only grants, finite calendar range and root range validation',async()=>{
   for(const role of ['anon','authenticated','service_role']){
    assert.equal((await one('select has_function_privilege($1,$2,\'execute\') ok',[role,rpc+'(uuid,date,date)'])).ok,role==='service_role');
   }
   for(const role of ['anon','authenticated']){
    await assert.rejects(db.transaction(async tx=>{
     await tx.exec('set local role '+role);
     await tx.query(`select ${rpc}($1,$2,$3)`,[a.id,startDate,endDate]);
    }),{code:'42501'});
   }
   for(const [from,to] of [[null,endDate],[startDate,null],[endDate,startDate],[startDate,'infinity'],[startDate,'2100-01-02']]){
    await assert.rejects(read(a.id,from,to),/PLATFORM_INVALID_INPUT/);
    await assert.rejects(root({...request,startDate:from,endDate:to}),/PLATFORM_INVALID_INPUT/);
   }
   assert.deepEqual((await read(a.id,startDate,'2100-01-01')).technicianIds,expected.technicianIds);
  });
  await t.test('overnight member slots and the admin calendar agree at both month boundaries',async()=>{
   const {id}=await one(`insert into ${A}.members(line_user_id,member_code,status,membership_status,is_test_account)
     values($1,'CAL-MEMBER','active','active',true) returning id`,['U'+'8'.repeat(32)]);
   const dates=await service('select public.platform_member_exclusive_booking_dates($1,$2,$3,$4) result',
    [a.id,id,startDate,endDate]);
   assert.equal(dates.rosterHours.endsNextDay,true);
   assert.deepEqual(dates.selectable[startDate],[thirtySeven]);
   assert.deepEqual(dates.selectable[endDate],[ten]);
   assert.deepEqual((await read()).technicianLeaves,[first,second]);
  });
  await t.test('AC505-CAL-07 owner-created schedule and leave remain visible without a LINE pairing',async()=>{
   const {day}=await one("select ((clock_timestamp() at time zone 'Asia/Taipei')::date+12)::text as day");
   const manual=await tech(A,'Manual');
   const action=(op,input={},id=manual)=>service(
    "select public.platform_admin_technician_availability($1,$2,clock_timestamp(),$3,$4,$5) result",
    ['U'+'2'.repeat(32),a.id,id,op,JSON.stringify(input)]);
   const original=await action('get');
   const saved=await action('schedule.save',{expectedVersion:original.version,workStartTime:'10:00',workEndTime:'15:00'});
   const onLeave=await action('vacation.add',{expectedVersion:saved.version,startDate:day,endDate:day});
   assert.equal(onLeave.vacations[0].source,'admin');
   assert.equal((await one('select count(*)::int n from platform_private.technician_applications where tenant_id=$1 and technician_id=$2',[a.id,manual])).n,0);
   await assert.rejects(action('get',{},foreign),/TECHNICIAN_NOT_FOUND/);
   await configure(A,[manual,ten]);
   const manualLeave={technicianId:manual,displayName:'Manual',startDate:day,endDate:day};
   const list={scope,technicianIds:[manual,ten],technicianLeaves:[manualLeave]};
   assert.deepEqual(await read(a.id,day,day),list);
   assert.deepEqual(await root({...request,startDate:day,endDate:day}),list);
   assert.deepEqual(await root({startDate:day,endDate:day,primaryOnly:true}),{scope:'primary',technicianLeaves:[manualLeave]});
  });
  await t.test('AC505-CAL-08 only the current same-shop approval authorizes technician and historical leave',async()=>{
   const worker=await tech(A,'Paired'),unpaired=await tech(A,'Unpaired');
   const link=(shop,person,status,uid)=>one(`insert into platform_private.technician_applications
    (tenant_id,technician_id,status,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values($1,$2,$3,'100001',$4,'Private application','100002',1) returning id`,[shop,person,status,'U'+uid.repeat(32)]);
   await configure(A,[worker,ten,unpaired]);
   for (const id of [worker,unpaired]) {
    await leave(a.id,id,'2099-01-12','2099-01-12',false,'technician');
    await leave(a.id,id,'2099-01-13','2099-01-13',false,'legacy');
   }
   await link(b.id,worker,'approved','a');
   const old=await link(a.id,worker,'suspended','b');
   // History remains after the pairing is released. It must not block a later approval.
   await db.query('update platform_private.technician_applications set technician_id=null where id=$1',[old.id]);
   const beforePair={scope,technicianIds:[worker,ten,unpaired],technicianLeaves:[first]};
   assert.deepEqual(await read(),beforePair);
   const {id}=await link(a.id,worker,'pending','c');
   const change=status=>db.query('update platform_private.technician_applications set status=$2 where id=$1',[id,status]);
   const pending={...beforePair,technicianIds:[ten,unpaired]};
   assert.deepEqual(await read(),pending);
   assert.deepEqual(await root(),pending);
   await change('approved');
   const dates=['2099-01-12','2099-01-13'].map(day=>({technicianId:worker,displayName:'Paired',startDate:day,endDate:day}));
   const approved={...beforePair,technicianLeaves:[first,...dates]};
   assert.deepEqual(await read(),approved);
   assert.deepEqual(await root(),approved);
   await change('suspended');
   assert.deepEqual(await read(),pending);
   assert.deepEqual(await root(),pending);
   await change('approved');
   assert.deepEqual(await read(),approved);
   // A LINE route replacement pauses the login, not this roster position.
   // Only the administrator's own entry survives the loss of approval.
   await leave(a.id,worker,'2099-01-14');
   await db.query("update platform_private.technician_applications set status='suspended',reapply_allowed=true where id=$1",[id]);
   const adminOnly={...beforePair,technicianLeaves:[first,
    {technicianId:worker,displayName:'Paired',startDate:'2099-01-14',endDate:'2099-01-14'}]};
   assert.deepEqual(await read(),adminOnly);
   assert.deepEqual(await root(),adminOnly);
   await db.query("update platform_private.technician_applications set status='pending',reapply_allowed=false where id=$1",[id]);
   await change('rejected');
   assert.deepEqual(await read(),pending);
   assert.deepEqual(await root(),pending);
  });
  await t.test('preexisting inactive, removed and individually suspended names are excluded, without disclosing reasons',async()=>{
   const retired=await tech(A,'Retired'),paused=await tech(A,'Paused');
   await configure(A,[ten,retired,paused,thirtySeven]);
   await leave(a.id,retired,startDate);await leave(a.id,paused,startDate);
   await db.query(`update ${A}.booking_technicians set is_active=false,removed_at=now() where id=$1`,[retired]);
   await db.query(`update ${A}.booking_technicians set is_active=false where id=$1`,[thirtySeven]);
   await db.query(`insert into platform_private.technician_applications
    (tenant_id,technician_id,status,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values($1,$2,'suspended','100001',$3,'Personal name','100002',1)`,[a.id,paused,'U'+'5'.repeat(32)]);
   const remaining={scope,technicianIds:[ten],technicianLeaves:[first]};
   assert.deepEqual(await read(),remaining);
   assert.deepEqual(await root(),remaining);
   await configure(A,[]);
   assert.deepEqual(await read(),empty);
   assert.deepEqual(await root(),empty);
   await configure(A,[ten]);
   assert.deepEqual(await root(),remaining);
  });
  await t.test('booking/technician grants, expiry and merchant qualification are rechecked on each read',async()=>{
   // Keep each denial local to its own transaction. The following read must
   // still see the active grant and session after the savepoint is restored.
   const denied=async(sql,rootError)=>db.transaction(async tx=>{
    await tx.exec('savepoint change');
    await tx.query(sql,[a.id]);
    await tx.exec('set local role service_role');
    assert.deepEqual((await tx.query(`select ${rpc}($1,$2,$3) result`,[a.id,startDate,endDate])).rows[0].result,empty);
    const native=tx.query('select public.platform_root_native_booking_settings($1,$2,$3,$4) result',
     [a.slug,token,'admin.booking.technician-leave.calendar',JSON.stringify(request)]);
    if(rootError)await assert.rejects(native,rootError);
    else assert.deepEqual((await native).rows[0].result,empty);
    await tx.exec('rollback to change');
   });
   await denied("update platform_private.tenants set features=features||'{\"technician\":false}' where id=$1");
   await denied("update platform_private.tenants set features=features||'{\"booking\":false}' where id=$1",/PLATFORM_FEATURE_DISABLED/);
   await denied("update platform_private.tenants set status='suspended' where id=$1",/BUSINESS_FORBIDDEN/);
   await denied("update platform_private.tenants set expires_at=now()-interval '1 minute' where id=$1",/BUSINESS_FORBIDDEN/);
   await denied(`update platform_private.admin_qualifications set status='suspended'
    where applicant_line_user_id=(select owner_line_user_id from platform_private.tenants where id=$1)`);
   assert.deepEqual((await root()).technicianIds,[ten]);
   await db.query("update platform_private.root_native_workbench_sessions set expires_at=now() where session_hash=$1",[token]);
   await assert.rejects(root(),/WORKBENCH_SESSION_INVALID/);
  });
 }finally{await db.close();}
});
