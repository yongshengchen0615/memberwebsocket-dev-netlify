const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const file=name=>path.join(__dirname,'../../../supabase/migrations/'+name+'.sql');
const sql=name=>fs.readFileSync(file(name),'utf8');
const target='20261228034000_offer_batch_use_guard';
const user='U'+'9'.repeat(32);
const gps={latitude:25,longitude:121,accuracy:5};

async function setup(h,s){
 const db=h.db;
 // Reproduce the real entitlement, ownership, expiry, quota and tier rewrites
 // of both RPCs in order. Omit the unrelated root settings UI.
 for(const name of [
   '20261030050000_ticket_booking_service_groups','20261105044538_booking_item_price_publishing',
   '20261109215000_booking_completion_calendar_bonus','20261110010659_repair_business_provisioning_contract',
   '20261110184500_general_event_ticket_amount_gate',
   '20261111122500_event_ticket_friend_transfer','20261111122600_event_ticket_friend_transfer_tenant',
   '20261111134000_event_ticket_one_time_gift_tier_exemption','20261118094500_event_ticket_amount_requires_booking',
   '20261123120000_event_ticket_automatic_issuance',
   '20261123133000_event_ticket_redemption_quota_not_issuance','20261124143000_event_ticket_relative_validity',
   '20261127010000_tier_inheritance_late_issuance',
 ])await db.exec(sql(name));
 // This fixture supplies the tier reader and the 032000 column contract.
 // Synthetic lists can be seeded without enabling the admin date writer.
 await db.exec(sql('20261204204600_booking_roster_internal_base_writers').split('create function platform_private.install_')[0]);
 await db.exec(sql('20261228032000_offer_usable_dates').split('CREATE FUNCTION platform_private.guard_offer_usable_dates')[0]);
 await db.exec(`
  create function platform_private.install_offer_usable_dates(s text) returns void language plpgsql as $body$
  begin
   execute format('alter table %I.event_tickets add column usable_dates jsonb',s);
   execute format('create function %1$I.member_booking_tier_privileges(uuid) returns jsonb language sql as
      $$select jsonb_build_object(''tierKey'',%1$I.current_tier_key($1))$$',s);
  end $body$;
  select platform_private.install_offer_usable_dates('public'),platform_private.install_offer_usable_dates('${s}');
 `);
 const dates=sql('20261228032000_offer_usable_dates');
 await db.exec('CREATE FUNCTION platform_private.provision_offer_usable_dates()'+dates
   .split('CREATE FUNCTION platform_private.provision_offer_usable_dates()')[1].split('REVOKE ALL')[0]);
 await db.exec('CREATE TRIGGER zzzz_offer_usable_dates'+dates
   .split('CREATE TRIGGER zzzz_offer_usable_dates')[1].split('-- Root settings')[0]);
 await db.exec(sql('20261205164552_tier_ticket_category_limits').split('CREATE OR REPLACE FUNCTION public.platform_root_merchant_membership_tiers')[0]);
 await db.exec(sql('20261212204500_root_native_member_direct_event_ticket').split('CREATE FUNCTION public.platform_root_native_member_event_ticket_catalog')[0]);
 await db.exec(sql('20261228033000_offer_use_guard'));
}

const day="(clock_timestamp() at time zone 'Asia/Taipei')::date";
const rpc='redeem_member_tickets_for_booking_request';
const signature=rpc+'(text,uuid,text,text[],text,jsonb)';

test('AC449 PG17: shared Edge event redemption with and without bookings',async t=>{
 const h=await fixture(await database());
 const {db}=h;
 const one=async(q,p)=>(await db.query(q,p)).rows[0];
 const seed=async(scope,key,offset,location=false)=>{
  const row=await one(`insert into ${scope}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by,
       allowed_tier_keys,requires_location,redemption_locations,usable_dates)
     values($1,$1,'coupon','active','system','system','{general}',$2,
       case when $2 then '[{"name":"test","latitude":25,"longitude":121,"radiusMeters":100}]'::jsonb else '[]'::jsonb end,
       case when $3::int is null then null else jsonb_build_array(${day}+$3::int) end) returning id`,[key,location,offset]);
  return (await one(`select claim_id from ${scope}.event_ticket_claims c join ${scope}.members m on m.id=c.member_id
    where c.event_ticket_id=$1 and m.line_user_id=$2`,[row.id,user])).claim_id;
 };
 const redeem=(scope,refs,id,{who=user,booking=null,kind='event',position=null,role='service_role'}={})=>db.transaction(async tx=>{
  await tx.exec('set local role '+role);
  return (await tx.query(`select ${scope}.${rpc}($1,$2,$3,array(select jsonb_array_elements_text($4)),$5,$6) r`,
    [who,booking,kind,refs,id,position])).rows[0].r;
 });
 const setupMember=async scope=>{
  await db.query(`insert into ${scope}.members(line_user_id,display_name,member_code,membership_status,status,is_test_account)
    values($1,'Test User','MEMBER-449','active','active',true)`,[user]);
  await db.exec(`update ${scope}.event_ticket_settings set max_tickets_per_day=8`);
 };
 try{
  const s=(await h.approve('U'+'8'.repeat(32),'offer-batch-first')).runtime_schema;
  await setup(h,s);
  // Public fixture snapshots carry definitions only. Restore the original RPC grants.
  await db.exec(`revoke all on function public.${signature} from public,anon,authenticated;
    grant execute on function public.${signature} to service_role;
    insert into public.membership_tier_settings(tier_key,tier_label,required_service_minutes,style_key)
    values('general','Test',0,'forest');
    insert into public.event_ticket_settings default values`);
  await setupMember(s);
  const metadata=async()=> (await db.query(`select p.oid,p.proowner,p.prosecdef,p.proacl,p.proconfig,
    case when p.proname<>$1 then pg_get_functiondef(p.oid) end unchanged
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','${s}') and p.proname in
      ($1,'redeem_event_tickets_with_location','redeem_event_tickets_for_booking_request',
       'validate_snapshot_ticket_selection','replace_booking_benefit_selections_request','redeem_point_tickets_with_location')
    order by p.oid`,[rpc])).rows;
  const before=await metadata();
  // Compare the same non-booking RPC on the same connection and rows. Roll
  // back every sample and discard warmup executions for both definitions.
  const sample=await seed(s,'timing',0);
  const measure=async tx=>{
   const ms=[];
   await tx.exec('set local role service_role');
   for(let i=0;i<110;i++){
    await tx.exec('savepoint measure');
    const plan=await tx.query(`explain(analyze,format json) select ${s}.${rpc}($1,null,'event',array[$2::text],'timing-449')`,[user,sample]);
    await tx.exec('rollback to savepoint measure; release savepoint measure');
    if(i>=10)ms.push(plan.rows[0]['QUERY PLAN'][0]['Execution Time']);
   }
   ms.sort((a,b)=>a-b);
   await tx.exec('reset role');
   return {p50:ms[49],p95:ms[94]};
  };
  await db.transaction(async tx=>{
   const previous=await measure(tx);
   await tx.exec(sql(target));
   const next=await measure(tx);
   t.diagnostic('PG17 RPC execution ms, 100 samples each '+JSON.stringify({previous,next}));
  });
  const tenant=(await h.approve('U'+'7'.repeat(32),'offer-batch-new')).runtime_schema;
  for(const scope of [s,'public',tenant])await t.test('AC-001 non-booking single, GPS, mixed batch and retry in '+scope,async()=>{
   if(scope!==s)await setupMember(scope);
   const blocked=await seed(scope,'blocked',1);
   const legacy=await seed(scope,'legacy',null);
   const current=await seed(scope,'current',0,true);
   const position={...gps,observedAt:new Date().toISOString()};
   const state=async()=>one(`select
    (select count(*)::int from ${scope}.event_ticket_claims where status='used' or used_at is not null) used,
    (select count(*)::int from ${scope}.audit_logs where action='user.event.tickets.redeem') batches,
    (select count(*)::int from ${scope}.booking_ticket_usage_requests) requests,
    (select count(*)::int from ${scope}.booking_audit_events where action='BOOKING_TICKETS_REDEEMED') logs,
    (select count(*)::int from ${scope}.realtime_events) events`);
   const initial=await state();
   await assert.rejects(redeem(scope,[blocked],'single-449'),/EVENT_TICKET_NOT_AVAILABLE/);
   await assert.rejects(redeem(scope,[current],'location-449'),/LOCATION_REQUIRED/);
   await assert.rejects(redeem(scope,[current,legacy,blocked],'batch-449',{position}),/EVENT_TICKET_NOT_AVAILABLE/);
   assert.deepEqual(await state(),initial);
   await db.exec(`update ${scope}.event_tickets set usable_dates=jsonb_build_array(${day}) where event_ticket_id='blocked'`);
   const receipt=await redeem(scope,[current,legacy,blocked],'batch-449',{position});
   assert.equal(receipt.ticketCount,3);
   assert.equal(receipt.alreadyApplied,false);
   await db.exec(`update ${scope}.event_tickets set usable_dates=jsonb_build_array(${day}+1) where event_ticket_id='current'`);
   const final=await state();
   const {events,...counts}=final;
   assert.ok(events>initial.events);
   assert.deepEqual(counts,{used:3,batches:1,requests:1,logs:1});
   assert.deepEqual(await redeem(scope,[blocked,legacy,current],'batch-449'),{...receipt,alreadyApplied:true});
   await assert.rejects(redeem(scope,[current],'batch-449'),/REQUEST_ID_CONFLICT/);
   assert.deepEqual(await state(),final);
  });
  await t.test('AC-002 grants, isolated provisioning, unrelated functions and date switch',async()=>{
   assert.equal(before.length,14);
   assert.deepEqual(await metadata(),before);
   assert.equal((await one('select platform_private.offer_usable_dates_enabled() ok')).ok,false);
   for(const role of ['anon','authenticated','service_role']){
    const privilege=await one(`select has_function_privilege($1,'platform_private.install_offer_batch_use_guard(text)','EXECUTE') ok`,[role]);
    assert.equal(privilege.ok,false);
   }
   await assert.rejects(db.query("select platform_private.install_offer_batch_use_guard('business_00000000000000000000000000000000')"),/PLATFORM_INVALID_BUSINESS_SCHEMA/);
   for(const scope of [s,'public',tenant]){
    const def=async()=>one('select pg_get_functiondef($1::regprocedure) src',[scope+'.'+signature]);
    const original=await def();
    assert.match(original.src,/platform_private\.offer_usable_on/);
    await db.query('select platform_private.install_offer_batch_use_guard($1)',[scope]);
    assert.deepEqual(await def(),original);
    for(const role of ['anon','authenticated']){
     await assert.rejects(redeem(scope,[sample],'role-449',{role}),/permission denied/);
    }
   }
  });
  await t.test('AC-003 membership, tenant, input, amount and service rules precede date validation',async()=>{
   await assert.rejects(redeem(tenant,[sample],'foreign-449'),/BOOKING_TICKET_CONFIRMATION_REQUIRED/);
   await assert.rejects(redeem(s,[sample],'invalid-449',{who:'U'+'3'.repeat(32)}),/MEMBERSHIP_REQUIRED/);
   await assert.rejects(redeem(s,[sample],'invalid-449',{booking:crypto.randomUUID()}),/BOOKING_NOT_OWNED/);
   await assert.rejects(redeem(s,[sample,sample],'invalid-449'),/INVALID_TICKET_BATCH/);
   await assert.rejects(redeem(s,[''],'invalid-449'),/INVALID_TICKET_BATCH/);
   await assert.rejects(redeem(s,[sample],'bad'),/INVALID_REQUEST_ID/);
   const prior=(await one(`select ticket_refs from ${s}.booking_ticket_usage_requests where request_id='batch-449'`)).ticket_refs;
   await db.query(`update ${s}.members set status='disabled' where line_user_id=$1`,[user]);
   await assert.rejects(redeem(s,prior,'batch-449'),/MEMBERSHIP_REQUIRED/);
   await db.query(`update ${s}.members set status='active' where line_user_id=$1`,[user]);
   await db.exec(`update ${s}.event_tickets set min_booking_amount_mode='total',min_booking_amount=100,
      usable_dates=jsonb_build_array(${day}+1) where event_ticket_id='timing'`);
   await assert.rejects(redeem(s,[sample],'amount-449'),/BOOKING_BENEFIT_AMOUNT_REQUIRED/);
   await db.exec(`update ${s}.event_tickets set min_booking_amount_mode='none',min_booking_amount=0,
      required_service_ids='{00000000-0000-4000-8000-000000000010}' where event_ticket_id='timing'`);
   await assert.rejects(redeem(s,[sample],'service-449'),/BOOKING_TICKET_CONFIRMATION_REQUIRED/);
   assert.equal((await one(`select status from ${s}.event_ticket_claims where claim_id=$1`,[sample])).status,'claimed');
  });
  await t.test('AC-004 a confirmed booking retains its preexisting redemption and replay behavior',async()=>{
   const id=await seed(s,'booked',5);
   await db.exec(`insert into ${s}.booking_service_types(name) values('Event QA')`);
   const service=(await one(`insert into ${s}.booking_services(title,created_by,service_type,duration_minutes)
     values('Event QA','system','Event QA',20) returning id`)).id;
   const booking=(await one(`with booked as (
     insert into ${s}.bookings(request_id,service_id,member_id,status,booking_date,start_time,end_time,technician_id)
     select 'booking-449-confirmed',$2,id,'confirmed',${day}+1,'09:00','09:30',null
     from ${s}.members where line_user_id=$1 returning id
    ) insert into ${s}.booking_items(booking_id,service_id,service_title,unit_duration_minutes)
     select booked.id,item.id,item.title,item.duration_minutes from booked cross join ${s}.booking_services item
     where item.id in ($2,'00000000-0000-4000-8000-000000000010') returning booking_id`,[user,service])).booking_id;
   const result=await redeem(s,[id],'booking-449',{booking});
   assert.equal(result.ticketCount,1);
   assert.equal(result.alreadyApplied,false);
   assert.deepEqual(await redeem(s,[id],'booking-449',{booking}),{...result,alreadyApplied:true});
   assert.equal((await one(`select status from ${s}.booking_benefit_selections where booking_id=$1 and benefit_ref=$2`,[booking,id])).status,'redeemed');
   await assert.rejects(redeem(s,[id],'booking-449'),/REQUEST_ID_CONFLICT/);
  });
  await t.test('AC-005 two sessions using the same request commit exactly one batch and keep daily quota',async()=>{
   const id=await seed(tenant,'dedup',0);
   const another=await seed(tenant,'over-cap',0);
   await db.exec(`update ${tenant}.event_ticket_settings set max_tickets_per_day=4`);
   const results=await Promise.all([1,2].map(()=>redeem(tenant,[id],'concurrent-449')));
   assert.deepEqual(results.map(r=>r.alreadyApplied).sort(),[false,true]);
   const row=await one(`select
    (select count(*)::int from ${tenant}.audit_logs where target_id=$1 and action='user.event.tickets.redeem') batches,
    (select count(*)::int from ${tenant}.booking_ticket_usage_requests where request_id='concurrent-449') requests`,[results[0].requestId]);
   assert.deepEqual(row,{batches:1,requests:1});
   await assert.rejects(redeem(tenant,[another],'limit-449'),/EVENT_TICKET_DAILY_LIMIT_REACHED/);
  });
  await t.test('AC-006 point tickets sharing a reference with a blocked event are still independent',async()=>{
   const member=(await one(`select id from ${s}.members where line_user_id=$1`,[user])).id;
   const card=(await one(`insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
    values('POINT-449','QA','active','system','system') returning id`)).id;
   await db.query(`insert into ${s}.point_balances(member_id,point_card_id,stamps) values($1,$2,5)`,[member,card]);
   await db.query(`insert into ${s}.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
    values($1,$2,$3,2,'coupon','QA')`,[sample,member,card]);
   const receipt=await redeem(s,[sample],'point-449',{kind:'points'});
   assert.equal(receipt.ticketCount,1);
   assert.equal((await one(`select stamps from ${s}.point_balances where member_id=$1 and point_card_id=$2`,[member,card])).stamps,3);
   assert.equal((await one(`select status from ${s}.event_ticket_claims where claim_id=$1`,[sample])).status,'claimed');
  });
  await t.test('AC-007 a concurrent event change is rechecked under the existing event lock',async()=>{
   const id=await seed(s,'changed',0);
   const writer=await db.connect();
   const reader=await db.connect();
   try{
    await writer.query('begin');
    await writer.query(`update ${s}.event_tickets set usable_dates=jsonb_build_array(${day}+1) where event_ticket_id='changed'`);
    await reader.query('set role service_role');
    const pending=reader.query(`select ${s}.${rpc}($1,null,'event',array[$2::text],'changed-449')`,[user,id])
      .then(()=>null,err=>err.message);
    const deadline=Date.now()+5000;
    while(!(await one('select $2::int=any(pg_blocking_pids($1::int)) ok',[reader.processID,writer.processID])).ok){
     assert.ok(Date.now()<deadline,'reader must wait for the event lock');
     await new Promise(resolve=>setTimeout(resolve,10));
    }
    await writer.query('commit');
    assert.equal(await pending,'EVENT_TICKET_NOT_AVAILABLE');
    assert.equal((await one(`select status from ${s}.event_ticket_claims where claim_id=$1`,[id])).status,'claimed');
   }finally{
    await writer.query('rollback');
    await reader.query('reset role');
   }
  });
 }finally{await db.close();}
});
