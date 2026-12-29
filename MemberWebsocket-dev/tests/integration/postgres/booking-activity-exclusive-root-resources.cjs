const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const target='20261226040100_booking_activity_exclusive_root_resources.sql';
test('AC505-063 actual PG17 root workbench saves ordered settings with existing authority and versions',async t=>{
 const h=await require('../business-platform-fixture.cjs')({...await database()});
 try{
 const a=await h.approve('U'+'2'.repeat(32),'exclusive-root-a'),b=await h.approve('U'+'3'.repeat(32),'exclusive-root-b'),A=a.runtime_schema,B=b.runtime_schema;
 const query=(sql,args=[])=>h.db.query(sql,args),one=async(sql,args=[]) => (await query(sql,args)).rows[0];
 const seed=async(s,name)=>(await one(`insert into ${s}.booking_technicians(name) values($1) returning id`,[name])).id;
 const first=await seed(A,'A-one'),second=await seed(A,'A-two'),ordinary=await seed(A,'A-ordinary'),foreign=await seed(B,'B-one');
 for(const s of ['public',A,B]){
  await h.db.exec(`alter table ${s}.booking_settings add column if not exists allow_member_onsite_female boolean not null default false, add column if not exists allow_member_onsite_general boolean not null default false;
  alter table ${s}.booking_technicians add column if not exists removed_at timestamptz,add column if not exists gender text,add column if not exists allowed_service_ids uuid[]`);
 }
 await h.db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
 await h.db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
 await query(`update ${A}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+[first,second].join(',')+'}']);
 await query(`update ${B}.booking_settings set primary_technician_ids=$1 where id=1`,['{'+foreign+'}']);
 await h.db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
 await h.db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
 await h.db.exec(migration('20261105044538_booking_item_price_publishing.sql').match(/create or replace function platform_private\.booking_price_authority_lock\(\)[\s\S]+?\$locks\$;/)[0]);
 await h.db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql').match(/create function platform_private\.booking_roster_replace_once\([\s\S]+?\$fn\$;/)[0]);
 for(const n of ['20261205164120_root_merchant_booking_resources.sql','20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261205164280_root_native_booking_settings.sql','20261205164505_root_preconfigure_booking_basics.sql','20261205164533_root_native_member_onsite_settings.sql','20261205164538_root_native_member_onsite_general_settings.sql','20261205164100_root_merchant_technician_roster.sql','20261205164380_root_native_roster_profile.sql','20261205164517_root_preconfigure_technician_roster.sql'])await h.db.exec(migration(n));
 try{await h.db.exec(migration(target));}catch(e){if(e.code!=='ENOENT')throw e;}
 try{await h.db.exec(migration('20261226040200_booking_activity_exclusive_root_draft_guard.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const token='a'.repeat(64);
 await query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,h.root,a.id]);
 const call=(action,input={},slug=a.slug,hash=token)=>h.db.transaction(async tx=>{
  await tx.exec('set local role service_role');
  return (await tx.query('select public.platform_root_native_booking_settings($1,$2,$3,$4) result',[slug,hash,action,JSON.stringify(input)])).rows[0].result;
 });
 const boot=()=>call('admin.booking.resources.bootstrap').then(r=>r.settings);
 const save=(expected,fields)=>call('admin.booking.resources.settings.save',{expectedUpdatedAt:expected,maxPartySize:3,requirePrimaryTechnician:true,...fields}).then(r=>r.settings);
 await t.test('native root boot/read and reorder return exact ordered list, old scalar preserved',async()=>{
  const before=await boot();assert.deepEqual(before.primaryTechnicianIds,[first,second]);
  const change=await save(before.updatedAt,{primaryTechnicianId:second,primaryTechnicianIds:[second,first]});
  assert.deepEqual(change.primaryTechnicianIds,[second,first]);assert.equal(change.primaryTechnicianId,second);
  const legacy=await save(change.updatedAt,{primaryTechnicianId:second});assert.deepEqual(legacy.primaryTechnicianIds,[second,first]);
  const max=await save(legacy.updatedAt,{maxPartySize:4});assert.deepEqual(max.primaryTechnicianIds,[second,first]);
 });
 await t.test('foreign designation, stale version, wrong tenant and wrong root session denied; explicit clear works',async()=>{
  const before=await boot();
  await assert.rejects(save(before.updatedAt,{primaryTechnicianIds:[foreign]}),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
  await assert.rejects(save('2020-01-01T00:00:00Z',{primaryTechnicianIds:[]}),/PLATFORM_CONFLICT/);
  await assert.rejects(call('admin.booking.resources.bootstrap',{},b.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(call('admin.booking.resources.bootstrap',{},a.slug,'b'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
  const clear=await save(before.updatedAt,{primaryTechnicianIds:[]});assert.deepEqual(clear.primaryTechnicianIds,[]);assert.equal(clear.requirePrimaryTechnician,false);
  assert.deepEqual((await one(`select primary_technician_ids from ${B}.booking_settings`)).primary_technician_ids,[foreign]);
 });

 await t.test('AC505-R04 verified native editor preserves alternate selection, rejects stale or foreign entries and can clear',async()=>{
  const {payloadHash}=await import('../../../supabase/functions/_shared/platform-crypto.mjs');
  const workbenchSession='8'.repeat(64);
  const digest=await payloadHash(['workbench-session','https://allowed.test',workbenchSession]);
  await query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
    values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[digest,h.root,a.id]);
  const persist=(expectedUpdatedAt,ids,extra={})=>h.call({action:'admin.booking.resources.settings.save',surface:'admin',
    business:a.slug,workbenchSession,expectedUpdatedAt,maxPartySize:4,primaryTechnicianId:ids[0]||'',primaryTechnicianIds:ids,...extra});
  const before=await boot();
  const changed=await persist(before.updatedAt,[first,second],{allowMemberOnsiteGeneral:true});
  assert.equal(changed.status,200);
  assert.deepEqual(changed.body.data.settings.primaryTechnicianIds,[first,second]);
  assert.equal(changed.body.data.settings.allowMemberOnsiteGeneral,true);
  assert.equal((await persist(before.updatedAt,[second])).status,409);
  const current=await boot();
  assert.equal((await persist(current.updatedAt,[first,foreign])).status,400);
  assert.equal((await persist(current.updatedAt,[first],{business:b.slug})).status,401);
  const legacy=await persist(current.updatedAt,[first],{primaryTechnicianIds:undefined});
  assert.deepEqual(legacy.body.data.settings.primaryTechnicianIds,[first,second]);
  const cleared=await persist(legacy.body.data.settings.updatedAt,[]);
  assert.deepEqual(cleared.body.data.settings.primaryTechnicianIds,[]);
  assert.equal((await boot()).requirePrimaryTechnician,false);
 });

 await t.test('AC505-066 closed-feature verified root draft refuses configured second while allowing ordinary draft and atomic activation',async()=>{
  const current=await boot();await save(current.updatedAt,{primaryTechnicianIds:[first,second]});
  await query("update platform_private.tenants set features=jsonb_set(features,'{technician}','false'::jsonb,true) where id=$1",[a.id]);
  const closedToken='c'.repeat(64);
  await query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[closedToken,h.root,a.id]);
  const physical=async id=>one(`select name,is_active,updated_at::text from ${A}.booking_technicians where id=$1`,[id]);
  const drafts=async()=> (await query('select technician_id,active from platform_private.root_technician_roster_drafts where tenant_id=$1 order by technician_id',[a.id])).rows;
  const profile=async(id,slug=a.slug,hash=closedToken)=>{
   const row=await physical(id);
   const input={technicianId:id,expectedUpdatedAt:row.updated_at,requestId:crypto.randomUUID(),hash:'d'.repeat(64),isActive:false,
    profile:{name:row.name,sortOrder:5,gender:'male',active:false,serviceIds:[]}};
   return h.db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query('select public.platform_root_native_roster_profile($1,$2,$3) result',[slug,hash,JSON.stringify(input)])).rows[0].result;
   });
  };
  for(const role of ['anon','authenticated']){
   assert.equal((await one("select has_function_privilege($1,'public.platform_root_native_roster_profile(text,text,jsonb)','execute') as allowed",[role])).allowed,false);
  }
  const live=await physical(second);
  await assert.rejects(h.db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   await tx.query('select public.platform_root_native_roster_profile($1,$2,$3)',[a.slug,closedToken,JSON.stringify({technicianId:second,expectedUpdatedAt:live.updated_at,isActive:false,lifecycleOnly:true})]);
  }),/TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(profile(second,b.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(profile(second,a.slug,'e'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(profile(second),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
  assert.deepEqual(await drafts(),[]);assert.equal((await physical(second)).is_active,true);
  const staged=await profile(ordinary);assert.equal(staged.technician.pendingActivation,true);
  assert.deepEqual(await drafts(),[{technician_id:ordinary,active:false}]);assert.equal((await physical(ordinary)).is_active,true);
  // A legitimate future configuration may make the draft technician designated.
  // Activation must remain atomic, preserving the draft and live active state.
  const dormant=await call('admin.booking.resources.bootstrap',{},a.slug,closedToken).then(r=>r.settings);
  await call('admin.booking.resources.settings.save',{expectedUpdatedAt:dormant.updatedAt,maxPartySize:3,requirePrimaryTechnician:true,primaryTechnicianIds:[first,second,ordinary]},a.slug,closedToken);
  const activate=()=>query("update platform_private.tenants set features=jsonb_set(features,'{technician}','true'::jsonb,true) where id=$1",[a.id]);
  await assert.rejects(activate(),/BOOKING_PRIMARY_TECHNICIAN_DISABLED/);
  assert.equal((await physical(ordinary)).is_active,true);assert.deepEqual(await drafts(),[{technician_id:ordinary,active:false}]);
  const stillDormant=await call('admin.booking.resources.bootstrap',{},a.slug,closedToken).then(r=>r.settings);
  await call('admin.booking.resources.settings.save',{expectedUpdatedAt:stillDormant.updatedAt,maxPartySize:3,requirePrimaryTechnician:true,primaryTechnicianIds:[first,second]},a.slug,closedToken);
  await activate();assert.equal((await physical(ordinary)).is_active,false);assert.deepEqual(await drafts(),[]);
  assert.deepEqual((await one(`select primary_technician_ids from ${B}.booking_settings`)).primary_technician_ids,[foreign]);
 });
 await t.test('AC505-081 root booking day edit read has all ordered designations under the same verified shop',async()=>{
  // Use the actual root authorization and date projection, not a stub. Other
  // technician mutation setup is irrelevant to this read-only entrypoint.
  const techAccess=migration('20261215071500_root_native_booking_technician_edit.sql');
  await h.db.exec(techAccess.slice(techAccess.indexOf('create function platform_private.root_booking_tech_access('),techAccess.indexOf('create function public.platform_root_native_booking_technicians_update(')));
  for(const s of [A,B])await h.db.exec('alter table '+s+'.booking_participants add column if not exists gender text');
  await h.db.exec(migration('20261215220000_root_native_booking_edit_list.sql'));
  // This fixture tests only the actual root date read. The full migration,
  // both real edit writers and reservations are covered independently in AC505-082.
  try{await h.db.exec(migration('20261226041000_booking_activity_exclusive_admin_edits.sql').split('-- Existing management edit transactions')[0]);}catch(e){if(e.code!=='ENOENT')throw e;}
  const foreignToken='f'.repeat(64);
  await query('insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,\'admin\',clock_timestamp()+interval \'5 minutes\')',[foreignToken,h.root,b.id]);
  const read=(slug=a.slug,hash=token)=>h.db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query('select public.platform_root_native_booking_edit_list($1,$2,$3) result',[slug,hash,'2026-12-26'])).rows[0].result;
  });
  const value=await read();
  assert.equal(value.primaryTechnicianId,first);
  assert.deepEqual(value.primaryTechnicianIds,[first,second]);
  assert.equal(value.settings.requirePrimaryTechnician,true);
  assert.deepEqual((await read(b.slug,foreignToken)).primaryTechnicianIds,[foreign]);
  await assert.rejects(read(b.slug,token),/WORKBENCH_SESSION_INVALID/);
  for(const role of ['anon','authenticated'])assert.equal((await one("select has_function_privilege($1,'public.platform_root_native_booking_edit_list(text,text,date)','execute') allowed",[role])).allowed,false);
 });

 await t.test('AC505-094 actual legacy root direct settings route saves an ordered multi list under prior root authority',async()=>{
  await h.db.exec(migration('20261226041400_booking_activity_exclusive_root_direct_resources.sql'));
  const get=()=>h.call({action:'platform.root.merchant-entry.booking-resources.get',business:a.slug});
  const before=(await get()).body.data;
  assert.deepEqual(before.primaryTechnicianIds,[first,second]);
  const request={action:'platform.root.merchant-entry.booking-resources.save',business:a.slug,
   expectedUpdatedAt:before.updatedAt,maxPartySize:4,primaryTechnicianIds:[second,first]};
  const result=await h.call(request);
  assert.equal(result.status,200);
  const after=(await get()).body.data;
  assert.equal(after.maxPartySize,4);assert.equal(after.primaryTechnicianId,second);assert.deepEqual(after.primaryTechnicianIds,[second,first]);
  assert.equal(after.requirePrimaryTechnician,true);
  assert.equal((await h.call(request)).status,409);
  assert.equal((await h.call({...request,expectedUpdatedAt:after.updatedAt,primaryTechnicianIds:[foreign]})).status,400);
  assert.equal((await h.call({...request,expectedUpdatedAt:after.updatedAt,primaryTechnicianIds:[second,second]})).status,400);
  assert.equal((await h.call({...request,expectedUpdatedAt:after.updatedAt},'manager')).status,403);
  assert.equal((await h.call({...request,business:b.slug})).status,409);
  for(const role of ['anon','authenticated','service_role']){
   const allowed=(await one("select has_function_privilege($1,'public.platform_root_merchant_booking_activity_exclusive_resources(text,text,timestamptz,timestamptz,integer,jsonb)','execute') allowed",[role])).allowed;
   assert.equal(allowed,role==='service_role');
  }
  assert.deepEqual((await get()).body.data.primaryTechnicianIds,[second,first]);
  const legacy={action:request.action,business:a.slug,expectedUpdatedAt:after.updatedAt,maxPartySize:5,primaryTechnicianId:second};
  assert.equal((await h.call(legacy)).status,200);
  const same=(await get()).body.data;
  assert.equal(same.maxPartySize,5);assert.deepEqual(same.primaryTechnicianIds,[second,first]);

  await query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false'::jsonb,true) where id=$1",[a.id]);
  assert.equal((await h.call({...request,expectedUpdatedAt:same.updatedAt,primaryTechnicianIds:[]})).status,403,'old direct settings must not inherit dormant native authority');
  await query("update platform_private.tenants set features=jsonb_set(features,'{booking}','true'::jsonb,true) where id=$1",[a.id]);
  assert.equal((await h.call({...request,expectedUpdatedAt:same.updatedAt,primaryTechnicianIds:[]})).status,200);
  const clear=(await get()).body.data;
  assert.deepEqual(clear.primaryTechnicianIds,[]);assert.equal(clear.requirePrimaryTechnician,false);
  assert.deepEqual((await one(`select primary_technician_ids from ${B}.booking_settings`)).primary_technician_ids,[foreign]);
 });

 }finally{await h.db.close();}
});
