const fs=require('node:fs'),path=require('node:path');
const makeFixture=require('./booking-event-setup.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations/',name),'utf8');

// Shared by PGlite and the independent physical PG17 transactions in CI.
module.exports=async options=>{
 const h=await makeFixture({...options,fullPlatform:true});
 try {
  const {db,q,t,s,owner,tech,svc}=h;
  const one=(sql,args=[])=>q(sql,args).then(rows=>rows[0]);
  const secondShop=options?.secondShop?await h.approve(owner,options.secondShop):null;
  await db.exec(`
   alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}';
   alter table ${s}.membership_tier_settings add column if not exists usable_tickets_per_booking int;
   alter table ${s}.membership_tier_settings add column if not exists max_online_booking_days int;
   alter table ${s}.membership_tier_settings add column if not exists min_online_booking_days int;
   create table platform_private.technician_schedules(id uuid primary key default gen_random_uuid(), tenant_id uuid, technician_id uuid, work_start_time time, work_end_time time, archived_at timestamptz);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
   create table platform_private.technician_vacations(tenant_id uuid, technician_id uuid, start_date date, end_date date, archived_at timestamptz);
   alter table ${s}.bookings add column if not exists rejection_reason text;
   alter table ${s}.booking_participants add column if not exists gender text;
   alter table ${s}.booking_services add column if not exists female_requires_female_technician boolean not null default false;
   alter table ${s}.booking_technicians add column if not exists gender text not null default 'unspecified';
   alter table ${s}.booking_technicians add column if not exists allowed_service_ids uuid[];
   alter table ${s}.booking_settings add column if not exists allow_member_onsite_female boolean not null default true;
   alter table ${s}.booking_settings add column if not exists allow_member_onsite_general boolean not null default true;
  `);
  if(secondShop)await db.exec(`
   alter table ${secondShop.runtime_schema}.membership_tier_settings add column if not exists usable_tickets_per_booking int;
   alter table ${secondShop.runtime_schema}.membership_tier_settings add column if not exists max_online_booking_days int;
   alter table ${secondShop.runtime_schema}.membership_tier_settings add column if not exists min_online_booking_days int;
  `);
  await db.exec(migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for(const name of ['20261029194400_admin_phone_overlapping_booking.sql','20261202020000_membership_tier_privilege_toggle.sql',
    '20261204204000_booking_roster_matching_primitives.sql','20261204204100_booking_roster_candidate_plan.sql',
    '20261204204300_booking_roster_lock_plan.sql','20261204204400_booking_roster_civil_clock.sql',
    '20261204204500_booking_roster_phone_clock.sql','20261204204700_booking_roster_reservation_persistence.sql',
    '20261205163170_onsite_booking_roster_capacity.sql','20261205163171_onsite_booking_roster_persistence.sql'])await db.exec(migration(name));
  await q('select platform_private.install_booking_roster_phone_clock($1,$2)',[t.id,s]);
  if(secondShop)await q('select platform_private.install_booking_roster_phone_clock($1,$2)',[secondShop.id,secondShop.runtime_schema]);
  await db.exec(migration('20261211221933_distinguish_roster_phone_booking_capacity.sql'));
  await db.exec(migration('20261205164537_member_onsite_general_policy.sql').split('do $install$')[0]);
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql').split('-- The Edge adapter')[0]);
  await db.exec(migration('20261205164420_member_suspended_technician_writes.sql').split('create function platform_private.member_booking_suspension_changed')[0]);
  await db.exec(migration('20261211224909_admin_roster_phone_registration.sql'));
  const day=(await one("select ((statement_timestamp() at time zone 'Asia/Taipei')::date + 1)::text as civil_day")).civil_day;
  await q(`update S.booking_settings set technician_hours_enabled=true, max_party_size=3, max_advance_days=30,
     require_primary_technician=true,primary_technician_id=$1,slot_interval_minutes=30`,[tech]);
  const b=(await one("insert into S.booking_technicians(name,gender) values('Alternate QA','female') returning id")).id;
  await q("update S.booking_technicians set gender='male' where id=$1",[tech]);
  for(const id of [tech,b])await q("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)values($1,$2,'18:00','23:00')",[t.id,id]);
  const part=(gender,technicianId)=>({gender,technicianId,items:[{serviceId:svc,quantity:1}]});
  const people=[part('male',tech),part('female',null)];
  const nonce=()=>'PHONE-'+crypto.randomUUID();
  const base=nonce();
  const create=(request=base,participants=people,actor=owner,tenant=t.id,at='18:00')=>one(
   'select platform_private.admin_register_roster_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',
   [tenant,request,actor,day,at,'','mr',null,participants,'QA']).then(r=>r.v);
  return {...h,one,b,day,part,people,nonce,base,create,secondShop};
 }catch(error){if(error.query)error.query=error.query.slice(0,300);await h.db.close();throw error;}
};
