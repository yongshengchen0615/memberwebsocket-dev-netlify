'use strict';
const assert = require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {resolve}=require('node:path');
const dir=resolve(__dirname,'../../../supabase/migrations');
const migration=file=>readFileSync(resolve(dir,file),'utf8');

// Real merchant provisioning, booking RPC, audit, deferred outbox, and TEST
// relay migrations. Only the phone transport and native witnesses are simulated.
module.exports=async function recognitionSetup(){
 const h=await require('./booking-event-setup.cjs')({fullPlatform:true});
 const {db,s,t,memberLine,root,make}=h;
 try{
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
  await db.exec(`create schema if not exists net;create table net.calls(body jsonb);
   create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
   returns bigint language sql as $$insert into net.calls values($2);select 1::bigint$$;
   alter table ${s}.booking_participants add column if not exists gender text;
   alter table ${s}.booking_services add column if not exists female_requires_female_technician boolean;
   alter table platform_private.tenants add column if not exists access_revoked_before timestamptz;`);
  await db.exec(migration('20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
  for(const file of readdirSync(dir).sort()){
   if(!/^\d{14}_mobilerun_.*\.sql$/.test(file)||file>'20261227145000_mobilerun_recognition.sql')continue;
   if(/_(?:root_sent_room_history|root_sent_room_times|member_booking_contact)\.sql$/.test(file))continue;
   await db.exec(migration(file));
  }
  const room='合成櫃檯';
  const route=await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,t.id,[room]]);
  assert.equal(route.activation.enabled,true);
  const settings=(action='read',on=null,minutes=null,version=null,actor=root)=>
    one('select public.platform_mobilerun_recognition($1,$2,$3,$4,$5,$6) v',[actor,t.id,action,on,minutes,version]);
  const before=await settings();
  assert.deepEqual(before,{tenantId:t.id,enabled:false,intervalMinutes:60,revision:null,ready:false});
  const {revision}=await settings('save',true,30);
  assert.ok(revision);
  const booking=await make();
  await db.query(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}'::jsonb)`,[memberLine,booking]);
  const reference=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[t.id,booking]);
  const job=await one("select id v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind='created'",[t.id,booking]);
  assert.ok(reference&&job);
  const lease=crypto.randomUUID();
  await db.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[t.id,lease]);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where id=$1",[job,crypto.randomUUID()]);
  return {...h,one,settings,lease,job,reference,booking,revision,room};
 }catch(error){await db.close();throw error;}
};
