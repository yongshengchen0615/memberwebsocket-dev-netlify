const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const prerequisites=[
 '20261030050000_ticket_booking_service_groups.sql',
 '20261105044538_booking_item_price_publishing.sql',
 '20261105063730_booking_immediate_price_publication_status.sql',
 '20261110184500_general_event_ticket_amount_gate.sql',
 '20261111122500_event_ticket_friend_transfer.sql',
 '20261111122600_event_ticket_friend_transfer_tenant.sql',
 '20261118094500_event_ticket_amount_requires_booking.sql'
];
const current=[
 '20261127180000_event_and_activity_booking_usage_rules.sql',
 '20261127181500_tenant_booking_activity_rules.sql',
 '20261127183000_release_pending_party_benefits_on_booking_edit.sql'
];
const target='20261226035000_booking_activity_exclusive_member_writers.sql';
test('AC505-059 PG17 actual member booking wrapper persists selected exclusive, replay, edit and protected scope',async(t)=>{
 const h=await require('../business-runtime-fixture.cjs')({...await database()});
 try{
  const shop=await h.approve('U'+'8'.repeat(32),'activity-exclusive-writer-fixture'), s=shop.runtime_schema;
  for(const name of prerequisites)await h.db.exec(migration(name));
  // The isolated October fixture initializes its template before applying later
  // November migrations. Real TEST already has a synchronized business blueprint.
  // Repair ONLY the synthetic fixture's blueprint from the tenant bodies generated
  // by the prerequisites, so the production migration's strict drift gate remains
  // unchanged. Verify each expected source function exists before doing so.
  const sourceNames=['booking_ticket_matches_services','ticket_has_service_requirement',
    'apply_calendar_batch','replace_booking_benefit_selections_request',
    'validate_booking_benefit_service_requirement_row','reconcile_booking_ticket_services'];
  const rows=(await h.db.query(`select p.proname,replace(pg_get_functiondef(p.oid),$1,'public') as definition
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname=$1 and p.proname=any($2::text[])`,[s,'{'+sourceNames.join(',')+'}'])).rows;
  assert.equal(rows.length,sourceNames.length,'every existing-tenant function required for baseline normalization is present');
  const originals=Object.fromEntries(rows.map(r=>[r.proname,r.definition]));
  await h.db.query(`update platform_private.business_templates
    set snapshot=jsonb_set(snapshot,'{functions}',(
      select jsonb_agg(case when $1::jsonb ? (item->>'name')
        then jsonb_set(item,'{definition}',to_jsonb($1::jsonb->>(item->>'name')))
        else item end order by ord)
      from jsonb_array_elements(snapshot->'functions') with ordinality a(item,ord)))
    where version='business-v1-20261019'`,[JSON.stringify(originals)]);
  for(const name of current)await h.db.exec(migration(name));

  const query=(sql,args=[])=>h.db.query(sql,args);
  const one=async(sql,args=[]) => (await query(sql,args)).rows[0];
  await h.db.exec(`alter table ${s}.bookings add column roster_civil_date boolean not null default false`);
  await h.db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql'));
  await query('select platform_private.install_booking_roster_internal_base_writers($1,$2)',[shop.id,s]);
  const tech=(await one(`insert into ${s}.booking_technicians(name) values('技師') returning id`)).id;
  await query(`update ${s}.booking_settings set primary_technician_id=$1,work_start_time='09:00',work_end_time='18:00'`,[tech]);
  const user='U'+'9'.repeat(32);
  const mid=(await one(`insert into ${s}.members(line_user_id,member_code) values($1,'EXCLUSIVE-WRITER-MEMBER') returning id`,[user])).id;
  const terms=(await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
    values('v1','測試條款','同意','active',now(),$1,$1) returning id`,[shop.owner_line_user_id])).id;
  const consent=await one(`select ${s}.accept_membership_terms($1,$2,'v1',true,'1990-01-01','+886912345678','測試','mr') joined`,[user,terms]);
  assert.equal(consent.joined,true);
  await query(`insert into ${s}.booking_service_types(name) values('技師項目')`);
  const service=(await one(`insert into ${s}.booking_services(title,created_by,service_type,duration_minutes,price_amount,counts_toward_membership) values('項目',$1,'技師項目',30,100,true) returning id`,[shop.owner_line_user_id])).id;

  const date=(await one("select ((now() at time zone 'Asia/Taipei')::date+2)::text date")).date;
  await h.db.exec(migration('20261204204700_booking_roster_reservation_persistence.sql'));
  // Exercise the composition against the tenant tables, not a mocked RPC.
  await h.db.exec(`
    alter table ${s}.booking_services add column female_requires_female_technician boolean not null default false;
    alter table ${s}.booking_technicians add column gender text not null default 'unspecified';
    alter table ${s}.booking_technicians add column allowed_service_ids uuid[];
    alter table ${s}.booking_participants add column gender text, add column member_note text not null default '';
    alter table ${s}.booking_settings add column technician_hours_enabled boolean not null default false;
    create table platform_private.technician_schedules (tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
    create table platform_private.technician_vacations (tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
  `);
  const next=(await one('select ($1::date+1)::text as day',[date])).day;
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null)",[shop.id,tech]);
  await h.db.exec(migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for (const file of [
    '20261204204000_booking_roster_matching_primitives.sql',
    '20261204204100_booking_roster_candidate_plan.sql',
    '20261204204500_booking_roster_phone_clock.sql',
    '20261204204300_booking_roster_lock_plan.sql',
    '20261204204800_booking_roster_atomic_writers.sql',
    '20261204204900_booking_roster_benefit_bridge.sql',
    '20261204205000_booking_roster_admin_replan.sql',
    '20261204205100_booking_roster_admin_edit_bridge.sql',
  ]) await h.db.exec(migration(file));
  await query('select platform_private.install_booking_roster_atomic_writers($1,$2)',[shop.id,s]);

  await query(`update ${s}.booking_settings set technician_hours_enabled=true`);
  await h.db.exec(`alter table ${s}.bookings add column reminder_enabled boolean not null default false,
    add column reminder_time time not null default '18:00'`);
  for(const name of ['create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2','update_booking_bundle_with_benefits_reminder','create_friend_booking_with_reminder']){
   const sql=migration('20261031090000_member_booking_reminder_choice.sql').match(
    new RegExp('create or replace function public[.]'+name+'[(][\\s\\S]+?end [$]reminder_wrapper[$];'))[0];
   await h.db.exec(sql.replaceAll('public.',s+'.'));
   if(name.startsWith('update_'))await h.db.exec(sql);
  }
  await query('select platform_private.install_booking_roster_benefit_bridge($1,$2)',[shop.id,s]);
  await h.db.exec(migration('20261205164540_member_booking_edit_comparison.sql').split('do $rollout$')[0]);
  await query('select platform_private.install_member_booking_edit_comparison($1)',[s]);
  await query('select platform_private.install_member_booking_edit_comparison($1)',[s]); // rollout replay
  await query("select platform_private.install_member_booking_edit_comparison('public')");

  await h.db.exec(migration('20261205163171_onsite_booking_roster_persistence.sql'));
  await h.db.exec(migration('20261205163174_release_old_onsite_capacity_holds.sql'));
  await h.db.exec(migration('20261205163170_onsite_booking_roster_capacity.sql'));
  await h.db.exec(migration('20261205164532_member_onsite_female_policy.sql'));
  await h.db.exec(migration('20261205164537_member_onsite_general_policy.sql'));
  await h.db.exec(`create table if not exists platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
    create table if not exists platform_private.admin_qualifications(applicant_line_user_id text,status text);
    insert into platform_private.admin_qualifications select distinct owner_line_user_id,'approved' from platform_private.tenants;
    alter table ${s}.members add column if not exists booking_require_primary_technician boolean;
    alter table ${s}.members add column if not exists booking_allowed_technician_ids uuid[]`);
  await h.db.exec(migration('20261205164400_member_suspended_technician_roster.sql').split('-- The Edge adapter')[0]);
  await h.db.exec(migration('20261224006100_member_optional_date_projection.sql'));
  await h.db.exec(migration('20261224006200_member_optional_booking_plan.sql'));
  await h.db.exec(migration('20261224006300_member_optional_booking_writers.sql'));

  await h.db.exec(`alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb;
    alter table ${s}.booking_completion_settlements add column if not exists correction_context jsonb;
    alter table ${s}.membership_tier_settings add column if not exists friend_booking_bonus_percent integer not null default 0, add column if not exists companion_booking_bonus_percent integer not null default 0;`);
  for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql','20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
   await h.db.exec(migration(name).split('-- Use the established narrow root summary')[0]);
  const completion=migration('20261205161900_technician_booking_completion.sql');
  await h.db.exec(completion.slice(completion.indexOf('create function platform_private.assert_technician_booking_settlement_features('),completion.indexOf('create function public.platform_technician_booking_workspace(')));
  const friendSettings=migration('20261205164555_friend_booking_service_time_bonus.sql');
  await h.db.exec(friendSettings.split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
  await h.db.exec(migration('20261109215000_booking_completion_calendar_bonus.sql'));
  await h.db.exec(migration('20261205164480_confirm_disabled_member_booking_settlement.sql').split('do $upgrade
  await h.db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await h.db.exec(migration('20261226033100_booking_activity_exclusive_member_guard.sql'));
  await h.db.exec(migration('20261226034000_booking_activity_exclusive_member_plan.sql'));
  const b=(await one(`insert into ${s}.booking_technicians(name,gender) values('QA exclusive B','female') returning id`)).id;
  const c=(await one(`insert into ${s}.booking_technicians(name,gender) values('QA ordinary C','male') returning id`)).id;
  await query("update platform_private.technician_schedules set work_start_time='09:00',work_end_time='12:00' where tenant_id=$1 and technician_id=$2",[shop.id,tech]);
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null),($1,$3,'19:00','23:30',null)",[shop.id,b,c]);
  await query(`update ${s}.booking_settings set primary_technician_ids=array[$1,$2]::uuid[],max_party_size=2,work_end_time='23:30',allow_member_onsite_general=true`,[tech,b]);
  await query(`update ${s}.members set booking_require_primary_technician=true,booking_allowed_technician_ids=array[$1,$2]::uuid[] where id=$3`,[b,c,mid]);
  const file=path.resolve(__dirname,'../../../supabase/migrations',target);
  await h.db.exec(migration(target));
  for(const file of ['20261226040300_booking_activity_exclusive_offer_scope.sql','20261226040400_booking_activity_exclusive_normal_recipient.sql','20261226040500_booking_activity_exclusive_companion_bonus.sql','20261129102000_tier_privileges.sql','20261226040600_booking_activity_exclusive_tier_activity.sql','20261226040700_booking_activity_exclusive_multi_recipient.sql','20261226042000_booking_exclusive_required_offer_scope.sql','20261226042100_booking_owner_friend_reward_preview.sql','20261226042200_booking_owner_activity_reward_preview.sql','20261226042300_booking_owner_companion_reward_preview.sql'])await h.db.exec(migration(file));
  const p=(id)=>({gender:'male',technicianId:id,items:[{serviceId:service,quantity:1}]});
  const group=JSON.stringify([p(b),p(c)]);
  const create=(key,slot,parts=group,day=next,owner=mid)=>one(`select b.id,b.technician_id,b.updated_at,b.start_time::text from ${s}.create_group_booking_with_benefits_reminder_v2(
   $1,$2,$3,$4,$5,'','member',null,null,null,'[]',false,'18:00') b`,[key,owner,day,slot,parts]);
  const assignments=async(id)=>(await query(`select p.position,p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p
   left join ${s}.booking_participant_reservations r on r.participant_id=p.id and r.is_active where p.booking_id=$1 order by p.position`,[id])).rows;
  const count=async(key)=>(await one(`select count(*)::int n from ${s}.bookings where request_id=$1`,[key])).n;
  await t.test('public member wrapper uses selected second exclusive and persists actual named companions; replay is idempotent',async()=>{
   const booking=await create('BOOK-505-WRITE-FIRST','19:00');
   assert.equal(booking.technician_id,b);
   assert.deepEqual(await assignments(booking.id),[{position:1,selected:b,allocated:b},{position:2,selected:c,allocated:c}]);
   assert.equal((await create('BOOK-505-WRITE-FIRST','19:00')).id,booking.id);
   assert.equal(await count('BOOK-505-WRITE-FIRST'),1);
   assert.deepEqual(await one(`select primary_technician_id,primary_technician_ids from ${s}.booking_settings where id=1`),{primary_technician_id:tech,primary_technician_ids:[tech,b]},'transaction must not change merchant-wide setting');
   assert.equal((await one("select has_function_privilege('service_role',$1,'execute') allowed",[`${s}.create_exclusive_member_roster_atomic(text,uuid,date,time,uuid,jsonb,text,text,text,text,text)`])).allowed,false);
  });
  await t.test('active hold and unauthorized first/foreign member produce no new booking',async()=>{
   const day=(await one('select ($1::date+1)::text as day',[next])).day;
   await create('BOOK-505-WRITE-HOLD-SOURCE','19:00',group,day);
   await assert.rejects(create('BOOK-505-WRITE-HOLD','19:00',group,day),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
   assert.equal(await count('BOOK-505-WRITE-HOLD'),0);
   await assert.rejects(create('BOOK-505-WRITE-COMPANION','20:30',JSON.stringify([p(c),p(b)]),day),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED|BOOKING_TECHNICIAN_UNAVAILABLE/);
   assert.equal(await count('BOOK-505-WRITE-COMPANION'),0);
   await assert.rejects(create('BOOK-505-WRITE-FOREIGN','20:30',group,day,crypto.randomUUID()),/MEMBER_PRIMARY_POLICY_CHANGED|MEMBER_TECHNICIAN_RESTRICTED|MEMBER_NOT_FOUND|BOOKING_MEMBER_NOT_FOUND|BOOKING_TECHNICIAN_UNAVAILABLE/);
   assert.equal(await count('BOOK-505-WRITE-FOREIGN'),0);
  });
  await t.test('member edit recomputes selected clock and holds; a different member cannot take ownership',async()=>{
   const day=(await one('select ($1::date+2)::text as day',[next])).day;
   const booking=await create('BOOK-505-WRITE-EDIT-SOURCE','19:00',group,day);
   const edit=(actor,req,owner=mid)=>one(`select b.id,b.technician_id,b.start_time::text from ${s}.update_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,$6,'20:30',$7,'','member',null,null,null,'[]',false,'18:00') b`,[booking.id,booking.updated_at,actor,req,owner,day,group]);
   await assert.rejects(edit('U'+'7'.repeat(32),'BOOK-505-WRITE-FOREIGN-EDIT',crypto.randomUUID()),/BOOKING_NOT_EDITABLE|MEMBER_REQUIRED|MEMBER_NOT_FOUND|UNAUTHORIZED|BOOKING_ACTOR_FORBIDDEN|BOOKING_OWNER|FORBIDDEN|MEMBER_PRIMARY_POLICY_CHANGED|MEMBER_TECHNICIAN_RESTRICTED/);
   const moved=await edit(user,'BOOK-505-WRITE-EDIT');
   assert.equal(moved.id,booking.id);assert.equal(moved.technician_id,b);assert.equal(moved.start_time,'20:30:00');
   assert.deepEqual(await assignments(moved.id),[{position:1,selected:b,allocated:b},{position:2,selected:c,allocated:c}]);
   assert.equal((await edit(user,'BOOK-505-WRITE-EDIT')).id,booking.id);
  });
  await t.test('legacy shop clock and Member360 optional path remain independent of multi roster',async()=>{
   await query(`update ${s}.booking_settings set technician_hours_enabled=false`);
   const legacyDay=(await one('select ($1::date+3)::text as day',[next])).day;
   const legacy=await create('BOOK-505-WRITE-LEGACY','15:00',JSON.stringify([p(b)]),legacyDay);
   assert.equal(legacy.technician_id,b);
   await query(`update ${s}.booking_settings set technician_hours_enabled=true`);
   await query(`update ${s}.members set booking_require_primary_technician=false,booking_allowed_technician_ids=array[$1]::uuid[] where id=$2`,[c,mid]);
   const optional=await create('BOOK-505-WRITE-OPTIONAL','19:00',JSON.stringify([p(c)]),legacyDay);
   assert.equal(optional.technician_id,c);
  });
 }finally{await h.db.close();}
});
)[0]);
  await query('select platform_private.install_disabled_member_booking_settlement($1)',[s]);
  await h.db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
  await h.db.exec(migration('20261220153500_root_native_booking_completion.sql'));
  await h.db.exec(migration('20261221030000_root_native_completed_booking_correct.sql'));
  await h.db.exec(migration('20261224006800_booking_companion_identity.sql').split('-- Install into tenant write entrypoints')[0]);
  await query('select platform_private.install_booking_companion_columns($1)',[s]);
  await h.db.exec(migration('20261224007000_companion_booking_settlement.sql'));
  await h.db.exec(migration('20261224007200_companion_normal_primary_reward.sql'));
  await h.db.exec(migration('20261205164550_booking_primary_selection_policy.sql'));
  await h.db.exec(migration('20261226031000_booking_activity_exclusive_settings.sql'));
  await h.db.exec(migration('20261226033100_booking_activity_exclusive_member_guard.sql'));
  await h.db.exec(migration('20261226034000_booking_activity_exclusive_member_plan.sql'));
  const b=(await one(`insert into ${s}.booking_technicians(name,gender) values('QA exclusive B','female') returning id`)).id;
  const c=(await one(`insert into ${s}.booking_technicians(name,gender) values('QA ordinary C','male') returning id`)).id;
  await query("update platform_private.technician_schedules set work_start_time='09:00',work_end_time='12:00' where tenant_id=$1 and technician_id=$2",[shop.id,tech]);
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null),($1,$3,'19:00','23:30',null)",[shop.id,b,c]);
  await query(`update ${s}.booking_settings set primary_technician_ids=array[$1,$2]::uuid[],max_party_size=2,work_end_time='23:30',allow_member_onsite_general=true`,[tech,b]);
  await query(`update ${s}.members set booking_require_primary_technician=true,booking_allowed_technician_ids=array[$1,$2]::uuid[] where id=$3`,[b,c,mid]);
  const file=path.resolve(__dirname,'../../../supabase/migrations',target);
  await h.db.exec(migration(target));
  const p=(id)=>({gender:'male',technicianId:id,items:[{serviceId:service,quantity:1}]});
  const group=JSON.stringify([p(b),p(c)]);
  const create=(key,slot,parts=group,day=next,owner=mid)=>one(`select b.id,b.technician_id,b.updated_at,b.start_time::text from ${s}.create_group_booking_with_benefits_reminder_v2(
   $1,$2,$3,$4,$5,'','member',null,null,null,'[]',false,'18:00') b`,[key,owner,day,slot,parts]);
  const assignments=async(id)=>(await query(`select p.position,p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p
   left join ${s}.booking_participant_reservations r on r.participant_id=p.id and r.is_active where p.booking_id=$1 order by p.position`,[id])).rows;
  const count=async(key)=>(await one(`select count(*)::int n from ${s}.bookings where request_id=$1`,[key])).n;
  await t.test('public member wrapper uses selected second exclusive and persists actual named companions; replay is idempotent',async()=>{
   const booking=await create('BOOK-505-WRITE-FIRST','19:00');
   assert.equal(booking.technician_id,b);
   assert.deepEqual(await assignments(booking.id),[{position:1,selected:b,allocated:b},{position:2,selected:c,allocated:c}]);
   assert.equal((await create('BOOK-505-WRITE-FIRST','19:00')).id,booking.id);
   assert.equal(await count('BOOK-505-WRITE-FIRST'),1);
   assert.deepEqual(await one(`select primary_technician_id,primary_technician_ids from ${s}.booking_settings where id=1`),{primary_technician_id:tech,primary_technician_ids:[tech,b]},'transaction must not change merchant-wide setting');
   assert.equal((await one("select has_function_privilege('service_role',$1,'execute') allowed",[`${s}.create_exclusive_member_roster_atomic(text,uuid,date,time,uuid,jsonb,text,text,text,text,text)`])).allowed,false);
  });
  await t.test('active hold and unauthorized first/foreign member produce no new booking',async()=>{
   const day=(await one('select ($1::date+1)::text as day',[next])).day;
   await create('BOOK-505-WRITE-HOLD-SOURCE','19:00',group,day);
   await assert.rejects(create('BOOK-505-WRITE-HOLD','19:00',group,day),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
   assert.equal(await count('BOOK-505-WRITE-HOLD'),0);
   await assert.rejects(create('BOOK-505-WRITE-COMPANION','20:30',JSON.stringify([p(c),p(b)]),day),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED|BOOKING_TECHNICIAN_UNAVAILABLE/);
   assert.equal(await count('BOOK-505-WRITE-COMPANION'),0);
   await assert.rejects(create('BOOK-505-WRITE-FOREIGN','20:30',group,day,crypto.randomUUID()),/MEMBER_PRIMARY_POLICY_CHANGED|MEMBER_TECHNICIAN_RESTRICTED|MEMBER_NOT_FOUND|BOOKING_MEMBER_NOT_FOUND|BOOKING_TECHNICIAN_UNAVAILABLE/);
   assert.equal(await count('BOOK-505-WRITE-FOREIGN'),0);
  });
  await t.test('member edit recomputes selected clock and holds; a different member cannot take ownership',async()=>{
   const day=(await one('select ($1::date+2)::text as day',[next])).day;
   const booking=await create('BOOK-505-WRITE-EDIT-SOURCE','19:00',group,day);
   const edit=(actor,req,owner=mid)=>one(`select b.id,b.technician_id,b.start_time::text from ${s}.update_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,$6,'20:30',$7,'','member',null,null,null,'[]',false,'18:00') b`,[booking.id,booking.updated_at,actor,req,owner,day,group]);
   await assert.rejects(edit('U'+'7'.repeat(32),'BOOK-505-WRITE-FOREIGN-EDIT',crypto.randomUUID()),/BOOKING_NOT_EDITABLE|MEMBER_REQUIRED|MEMBER_NOT_FOUND|UNAUTHORIZED|BOOKING_ACTOR_FORBIDDEN|BOOKING_OWNER|FORBIDDEN|MEMBER_PRIMARY_POLICY_CHANGED|MEMBER_TECHNICIAN_RESTRICTED/);
   const moved=await edit(user,'BOOK-505-WRITE-EDIT');
   assert.equal(moved.id,booking.id);assert.equal(moved.technician_id,b);assert.equal(moved.start_time,'20:30:00');
   assert.deepEqual(await assignments(moved.id),[{position:1,selected:b,allocated:b},{position:2,selected:c,allocated:c}]);
   assert.equal((await edit(user,'BOOK-505-WRITE-EDIT')).id,booking.id);
  });
  await t.test('legacy shop clock and Member360 optional path remain independent of multi roster',async()=>{
   await query(`update ${s}.booking_settings set technician_hours_enabled=false`);
   const legacyDay=(await one('select ($1::date+3)::text as day',[next])).day;
   const legacy=await create('BOOK-505-WRITE-LEGACY','15:00',JSON.stringify([p(b)]),legacyDay);
   assert.equal(legacy.technician_id,b);
   await query(`update ${s}.booking_settings set technician_hours_enabled=true`);
   await query(`update ${s}.members set booking_require_primary_technician=false,booking_allowed_technician_ids=array[$1]::uuid[] where id=$2`,[c,mid]);
   const optional=await create('BOOK-505-WRITE-OPTIONAL','19:00',JSON.stringify([p(c)]),legacyDay);
   assert.equal(optional.technician_id,c);
  });
  await t.test('AC448-MODERN actual second-exclusive member create with friend then canonical completion and edit',async()=>{
   const friendLine='U'+'7'.repeat(32),staff=shop.owner_line_user_id;
   const friend=(await one(`insert into ${s}.members(line_user_id,member_code) values($1,'QA-448-FRIEND') returning id`,[friendLine])).id;
   assert.equal((await one(`select ${s}.accept_membership_terms($1,$2,'v1',true,'1990-01-01','+886912345679','QA friend','mr') joined`,[friendLine,terms])).joined,true);
   await query(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')`,[mid,friend]);
   await query(`update ${s}.members set booking_require_primary_technician=true,booking_allowed_technician_ids=array[$1,$2]::uuid[] where id=$3`,[b,c,mid]);
   await query(`update ${s}.membership_tier_settings set activity_bonus_percent=20,activity_bonus_points=2,companion_booking_bonus_percent=30 where tier_key='general'`);
   const card=(await one(`insert into ${s}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by) values('QA-448-MODERN','QA modern card','active','unlimited',$1,$1) returning id`,[staff])).id;
   await query(`insert into ${s}.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from ${s}.booking_service_types where name='技師項目'`,[card]);
   const day=(await one('select ($1::date+4)::text as day',[next])).day;
   await query(`insert into ${s}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,allowed_tier_keys,created_by,updated_by) values('QA-448-MODERN-ACT','QA activity','event','active',$1,$1,ARRAY['general'],$2,$2)`,[day,staff]);
   const itemRow=JSON.stringify([{service_id:service,quantity:1,unit_price:100,duration_minutes:30,service_type:'技師項目',counts_toward_membership:true}]);
   const quote=async(bookingId=null,technician=b)=>(await one(`select ${s}.booking_owner_rewards_preview($1,$2,$3,2,$4,30,$5) result`,[mid,technician,day,itemRow,bookingId])).result;
   const actualQuote=await quote();
   assert.equal(actualQuote.companionRate,30);assert.equal(actualQuote.activityMinutes,6);assert.deepEqual(actualQuote.activityPoints,[{pointCardTitle:'QA modern card',points:2}]);
   const selected=JSON.stringify([{...p(b),friendMemberId:null},{...p(c),friendMemberId:friend}]);
   const makeOffer=async(label)=>{
    const code='Q-'+crypto.randomUUID().slice(0,12);
    const event=(await one(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by) values($1,$2,'coupon','active',$3,$3) returning id`,[label,'QA coupon',staff])).id;
    await query(`insert into ${s}.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','QA coupon')`,[code,event,mid]);return code;
   };
   const claim=await makeOffer('QA-448-MODERN-ONE');
   const submit=async(key,slot,claimId,parts=selected)=>h.db.transaction(async tx=>{
    const row=(await tx.query(`select b.id,b.technician_id,b.updated_at::text,b.start_time::text from ${s}.create_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,'','member',null,null,null,$6,false,'18:00') b`,[key,mid,day,slot,parts,JSON.stringify([{kind:'event',id:claimId}])])).rows[0];
    await tx.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,row.id,mid,parts]);
    row.updated_at=(await tx.query(`select updated_at::text from ${s}.bookings where id=$1`,[row.id])).rows[0].updated_at;return row;
   });
   const booked=await submit('BOOK-448-MODERN-ONE','19:00',claim);
   assert.equal(booked.technician_id,b);
   assert.deepEqual(await assignments(booked.id),[{position:1,selected:b,allocated:b},{position:2,selected:c,allocated:c}]);
   assert.equal((await one(`select friend_member_id from ${s}.booking_participants where booking_id=$1 and position=2`,[booked.id])).friend_member_id,friend);
   assert.equal((await one(`select used_at from ${s}.event_ticket_claims where claim_id=$1`,[claim])).used_at,null);
   assert.equal((await quote(booked.id)).companionRate,30);
   const confirm=async id=>(await one(`update ${s}.bookings set status='confirmed' where id=$1 returning updated_at::text version`,[id])).version;
   const complete=async(id,version)=>one(`select ${s}.complete_booking_with_benefits_request($1,$2,$3,$4) result`,[id,version,staff,'QA isolated completion']);
   const version=await confirm(booked.id);await complete(booked.id,version);
   assert.equal((await one(`select status from ${s}.bookings where id=$1`,[booked.id])).status,'completed');
   assert.equal((await one(`select credited_minutes from ${s}.companion_booking_service_credits where booking_id=$1`,[booked.id])).credited_minutes,9);
   const ledger=(await query(`select member_id,minutes from ${s}.service_time_entries where request_id=$1 or request_id=$2 or request_id=$3 order by request_id`,['booking-complete:'+booked.id,'booking-tier-activity:'+booked.id,'companion-service:'+booked.id])).rows;
   assert.deepEqual(ledger.map(row=>row.minutes).sort((a,b)=>a-b),[6,9,30]);
   assert.ok(ledger.every(row=>row.member_id===mid));
   assert.equal((await one(`select coalesce(sum(amount),0)::int n from ${s}.point_entries where point_card_id=$1 and request_id in ($2,$3)`,[card,'booking-complete:'+booked.id,'booking-tier-activity:'+booked.id])).n,3);
   assert.ok((await one(`select used_at from ${s}.event_ticket_claims where claim_id=$1`,[claim])).used_at);
   await assert.rejects(complete(booked.id,version),/BOOKING_CONFLICT|INVALID_BOOKING_TRANSITION/);
   const secondClaim=await makeOffer('QA-448-MODERN-TWO');
   const held=await submit('BOOK-448-MODERN-TWO','20:00',secondClaim);
   await query(`update ${s}.members set booking_require_primary_technician=false where id=$1`,[mid]);
   const different=JSON.stringify([{...p(c),friendMemberId:null},{...p(b),friendMemberId:friend}]);
   const moved=await h.db.transaction(async tx=>{
    const row=(await tx.query(`select x.id,x.technician_id from ${s}.update_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,$6,'20:30',$7,'','member',null,null,null,'[]',false,'18:00') x`,
    [held.id,held.updated_at,user,'BOOK-448-MODERN-MOVE',mid,day,different])).rows[0];
    await tx.query('select platform_private.persist_booking_companions($1,$2,$3,$4::jsonb,false)',[s,row.id,mid,different]);return row;
   });
   assert.equal(moved.technician_id,c);
   assert.equal((await quote(moved.id,c)).companionRate,undefined);
   const movedVersion=await confirm(moved.id);await complete(moved.id,movedVersion);
   assert.equal((await one(`select used_at from ${s}.event_ticket_claims where claim_id=$1`,[secondClaim])).used_at,null);
   assert.equal((await one(`select count(*)::int n from ${s}.companion_booking_service_credits where booking_id=$1`,[moved.id])).n,0);
   assert.deepEqual((await query(`select member_id,minutes from ${s}.service_time_entries where request_id=$1`,['booking-complete:'+moved.id])).rows,[{member_id:friend,minutes:30}]);
  });

 }finally{await h.db.close();}
});
