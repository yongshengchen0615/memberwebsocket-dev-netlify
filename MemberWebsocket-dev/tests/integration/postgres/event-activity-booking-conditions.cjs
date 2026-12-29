const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const root=path.resolve(__dirname,'../../../supabase/migrations');
const sql=n=>fs.readFileSync(path.join(root,n),'utf8');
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
const uuid=()=>crypto.randomUUID();

test('PG17 AC-PARTY-001..008: real booking eligibility, tenant isolation, defaults, and future tenant',async t=>{
 const h=await fixture({...await database()});
 try {
  const tenant=await h.approve('U'+'8'.repeat(32),'activity-party-'+uuid().slice(0,8));
  for(const name of prerequisites)await h.db.exec(sql(name));
  const s=tenant.runtime_schema;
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
  for(const name of current)await h.db.exec(sql(name));
  await t.test('Public/tenant DDL and function execute boundary, no legacy data loss',async()=>{
   for(const schema of ['public',s]){
    for(const [table,required] of [['event_tickets',['min_booking_party_size','max_booking_party_size']],
      ['calendar_items',['required_service_ids','required_service_match_mode','required_service_groups','min_booking_amount_mode','min_booking_amount','min_booking_service_ids','min_booking_party_size','max_booking_party_size']]]){
     const cols=(await h.db.query('select column_name from information_schema.columns where table_schema=$1 and table_name=$2',[schema,table])).rows.map(r=>r.column_name);
     for(const name of required)assert.ok(cols.includes(name),schema+'.'+table+'.'+name);
    }
    const rights=(await h.db.query("select has_function_privilege('anon',$1,'EXECUTE') denied,has_function_privilege('service_role',$1,'EXECUTE') allowed",[
     schema+'.booking_meets_activity_usage(uuid,uuid,uuid[],text,jsonb,text,integer,uuid[],integer,integer)'])).rows[0];
    assert.deepEqual(rights,{denied:false,allowed:true});
    const guard=(await h.db.query('select count(*)::integer n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname=$1 and c.relname=$2 and t.tgname=$3',[schema,'bookings','booking_party_size_benefits_guard'])).rows[0].n;
    assert.equal(guard,1);
    const binding=(await h.db.query(`select fn.nspname function_schema, t.tgenabled
      from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace n on n.oid=c.relnamespace
      join pg_proc p on p.oid=t.tgfoid join pg_namespace fn on fn.oid=p.pronamespace
      where n.nspname=$1 and c.relname='bookings' and t.tgname='booking_party_size_benefits_guard'`,[schema])).rows[0];
    assert.deepEqual(binding,{function_schema:schema,tgenabled:'O'},
      schema+' booking guard must execute its own schema function');
    const pendingGuard=(await h.db.query('select count(*)::integer n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname=$1 and c.relname=$2 and t.tgname=$3',[schema,'bookings','booking_party_pending_benefits_release'])).rows[0].n;
    assert.equal(pendingGuard,1);
    const releaseBinding=(await h.db.query(`select fn.nspname function_schema, t.tgenabled
      from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace n on n.oid=c.relnamespace
      join pg_proc p on p.oid=t.tgfoid join pg_namespace fn on fn.oid=p.pronamespace
      where n.nspname=$1 and c.relname='bookings' and t.tgname='booking_party_pending_benefits_release'`,[schema])).rows[0];
    assert.deepEqual(releaseBinding,{function_schema:schema,tgenabled:'O'},
      schema+' pending-release trigger must use its own schema function');
   }
  });
  const ids=[uuid(),uuid()];
  await h.db.query('insert into '+s+".booking_service_types(name) values('Activity rule QA')");
  for(const [i,id] of ids.entries()){
    await h.db.query('insert into '+s+'.booking_services(id,title,duration_minutes,price_amount,is_active,service_type,created_by) values($1,$2,30,$3,true,$4,$5)',[id,'Activity Rule '+i,i===0?150:200,'Activity rule QA','system']);
  }
  const tech=(await h.db.query('insert into '+s+".booking_technicians(name,is_active) values('Activity QA tech',true) returning id")).rows[0].id;
  await h.db.query('update '+s+'.booking_settings set primary_technician_id=$1',[tech]);
  const member=(await h.db.query('insert into '+s+'.members(line_user_id,display_name,member_code,membership_status,status,is_test_account) values($1,$2,$3,$4,$5,true) returning id',[
    'U'+'7'.repeat(32),'Activity Rule QA','ACT-'+uuid().slice(0,8),'active','active'])).rows[0].id;
  await h.db.query('update '+s+'.members set is_test_account=false where id=$1',[member]);
  const date=(await h.db.query("select ((now() at time zone 'Asia/Taipei')::date + 5)::text d")).rows[0].d;
  const booking=(await h.db.query('select ('+s+'.create_group_booking_request_v2($1,$2,$3,$4,$5,$6)).id id',[
    'BOOK-'+uuid(),member,date,'10:00',JSON.stringify([{technicianId:tech,items:[{serviceId:ids[0],quantity:1},{serviceId:ids[1],quantity:2}]}]),''])).rows[0].id;
  const evaluate=async({uid=member, required='{}',match='any',groups='[]',amountMode='none',amount=0,amountIds='{}',min=0,max=0}={})=>(
    await h.db.query('select '+s+'.booking_meets_activity_usage($1::uuid,$2::uuid,$3::uuid[],$4,$5::jsonb,$6,$7,$8::uuid[],$9,$10) allowed',[
      booking,uid,required,match,groups,amountMode,amount,amountIds,min,max])).rows[0].allowed;
  await t.test('Inclusive min/max limits use persisted booking party size',async()=>{
    assert.equal(await evaluate({min:1,max:1}),true);
    assert.equal(await evaluate({min:2}),false);
    assert.equal(await evaluate({max:1}),true);
    assert.equal(await evaluate({min:0,max:0}),true);
    assert.equal(await evaluate({uid:uuid()}),false,'booking belongs to another member');
    await h.db.query('update '+s+'.bookings set party_size=2 where id=$1',[booking]);
    assert.equal(await evaluate({min:2,max:2}),true);
    assert.equal(await evaluate({max:1}),false);
    assert.equal(await evaluate({min:3}),false);
  });
  await t.test('Real group service combination, total and selected amount, exact threshold',async()=>{
    assert.equal(await evaluate({required:'{'+ids[0]+'}',match:'all',min:2}),true);
    assert.equal(await evaluate({required:'{'+uuid()+'}',match:'all'}),false);
    assert.equal(await evaluate({groups:JSON.stringify([[ids[0],ids[1]]])}),true);
    assert.equal(await evaluate({groups:JSON.stringify([[ids[0],uuid()]])}),false);
    assert.equal(await evaluate({amountMode:'total',amount:550}),true);
    assert.equal(await evaluate({amountMode:'total',amount:551}),false);
    assert.equal(await evaluate({amountMode:'selected_services',amount:400,amountIds:'{'+ids[1]+'}'}),true);
    assert.equal(await evaluate({amountMode:'selected_services',amount:401,amountIds:'{'+ids[1]+'}'}),false);
    assert.equal(await evaluate({min:2,max:2,amountMode:'total',amount:550,required:'{'+ids[0]+'}',match:'all'}),true);
  });
  const ticketId=(await h.db.query('insert into '+s+".event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by,min_booking_party_size,max_booking_party_size) values($1,'Party QA','coupon','active','system','system',2,3) returning id",[
    'ACT-'+uuid()])).rows[0].id;
  const claimId='Q-'+uuid().slice(0,12);
  await h.db.query('insert into '+s+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','Party QA')",[claimId,ticketId,member]);
  await t.test('Event ticket requires booking; no bypass via direct option',async()=>{
    const required=(await h.db.query('select '+s+'.ticket_has_service_requirement($1,$2,$3) enabled',[member,'event',claimId])).rows[0].enabled;
    assert.equal(required,true);
    const matched=(await h.db.query('select '+s+'.booking_ticket_matches_services($1,$2,$3,$4) enabled',[booking,member,'event',claimId])).rows[0].enabled;
    assert.equal(matched,true);
    const forged=(await h.db.query('select '+s+'.booking_ticket_matches_services($1,$2,$3,$4) enabled',[booking,uuid(),'event',claimId])).rows[0].enabled;
    assert.equal(forged,false);
    await assert.rejects(h.db.query('update '+s+'.event_tickets set max_booking_party_size=1 where id=$1',[ticketId]),/event_ticket_booking_party_size_chk/);
  });
  await t.test('AC-PARTY-007: an edit that shrinks the booking releases pending incompatible tickets atomically',async()=>{
    await h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'Party QA','pending')",[booking,member,claimId]);
    const before=(await h.db.query('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[booking,claimId])).rows[0];
    assert.equal(before.status,'pending');
    await h.db.query('update '+s+'.bookings set party_size=1 where id=$1',[booking]);
    const result=(await h.db.query('select status,result from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[booking,claimId])).rows[0];
    assert.equal(result.status,'cancelled');
    assert.equal(result.result.cancellationReason,'booking_party_size_changed');
    assert.equal((await h.db.query('select party_size from '+s+'.bookings where id=$1',[booking])).rows[0].party_size,1);
    await h.db.query('update '+s+'.bookings set party_size=2 where id=$1',[booking]);
  });
  await t.test('AC-PARTY-008: redeemed tickets block a conflicting booking edit with no data changes',async()=>{
    // A cancelled selection is terminal. Build a separately redeemed synthetic
    // selection rather than pretending a cancelled ticket can be reactivated.
    await h.db.query('delete from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[booking,claimId]);
    const redeemed=(await h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status,redeemed_at,redeemed_by) values($1,$2,'event',$3,'Party QA','redeemed',now(),'system') returning status",[booking,member,claimId])).rows[0];
    assert.equal(redeemed.status,'redeemed');
    const evidence=(await h.db.query(`select b.party_size, et.min_booking_party_size min_required, et.max_booking_party_size max_allowed,
      selection.status selection_status,
      (select count(*)::int from ${s}.booking_benefit_selections x
       left join ${s}.event_ticket_claims claim on x.benefit_kind='event' and x.benefit_ref=claim.claim_id and x.member_id=claim.member_id
       left join ${s}.event_tickets ticket on ticket.id=claim.event_ticket_id
       where x.booking_id=$1 and x.status='redeemed' and x.benefit_kind='event'
         and (ticket.id is null or (ticket.min_booking_party_size>0 and 1<ticket.min_booking_party_size)
            or (ticket.max_booking_party_size>0 and 1>ticket.max_booking_party_size))) eligible_to_block
      from ${s}.bookings b
      join ${s}.booking_benefit_selections selection on selection.booking_id=b.id and selection.benefit_ref=$2
      join ${s}.event_ticket_claims claim on claim.claim_id=selection.benefit_ref and claim.member_id=selection.member_id
      join ${s}.event_tickets et on et.id=claim.event_ticket_id
      where b.id=$1`,[booking,claimId])).rows[0];
    assert.ok(evidence,'booking, ticket claim and redeemed selection must be linked');
    assert.equal(evidence.party_size,2,'booking has two persons before protected edit');
    assert.equal(evidence.selection_status,'redeemed');
    assert.equal(evidence.min_required,2);
    assert.equal(evidence.eligible_to_block,1,'redeemed-ticket guard must match canonical stored records');
    await assert.rejects(h.db.query('update '+s+'.bookings set party_size=1 where id=$1',[booking]),/BOOKING_BENEFIT_PARTY_SIZE_REQUIRED/);
    assert.equal((await h.db.query('select party_size from '+s+'.bookings where id=$1',[booking])).rows[0].party_size,2);
    assert.equal((await h.db.query('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[booking,claimId])).rows[0].status,'redeemed');
  });
  await t.test('Future merchant gets all new rules',async()=>{
    const future=await h.approve('U'+'6'.repeat(32),'future-activity-'+uuid().slice(0,8));
    const rs=await h.db.query('select column_name from information_schema.columns where table_schema=$1 and table_name=$2 and column_name=$3',[
      future.runtime_schema,'calendar_items','min_booking_party_size']);
    assert.equal(rs.rows.length,1);
    const fn=(await h.db.query('select to_regprocedure($1) function',[
      future.runtime_schema+'.booking_meets_activity_usage(uuid,uuid,uuid[],text,jsonb,text,integer,uuid[],integer,integer)'])).rows[0].function;
    assert.ok(fn);
    const release=(await h.db.query('select count(*)::integer n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname=$1 and c.relname=$2 and t.tgname=$3',[future.runtime_schema,'bookings','booking_party_pending_benefits_release'])).rows[0].n;
    assert.equal(release,1);
    const futureGuard=(await h.db.query(`select fn.nspname function_schema
      from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace n on n.oid=c.relnamespace
      join pg_proc p on p.oid=t.tgfoid join pg_namespace fn on fn.oid=p.pronamespace
      where n.nspname=$1 and c.relname='bookings' and t.tgname='booking_party_size_benefits_guard'`,
      [future.runtime_schema])).rows[0];
    assert.equal(futureGuard?.function_schema,future.runtime_schema,
      'new merchant guard must not execute public booking rules');
    const futureRelease=(await h.db.query(`select fn.nspname function_schema
      from pg_trigger t join pg_class c on c.oid=t.tgrelid
      join pg_namespace n on n.oid=c.relnamespace
      join pg_proc p on p.oid=t.tgfoid join pg_namespace fn on fn.oid=p.pronamespace
      where n.nspname=$1 and c.relname='bookings' and t.tgname='booking_party_pending_benefits_release'`,
      [future.runtime_schema])).rows[0];
    assert.equal(futureRelease?.function_schema,future.runtime_schema,
      'new merchant release trigger must not execute public booking rules');
  });
  await t.test('AC-TIER-BONUS-005..008: real activity eligibility, settlement-only rounded minutes and replay protection',async(tierTest)=>{
    // The fixture has applied the canonical activity eligibility migration.
    await h.db.exec(sql('20261129102000_tier_privileges.sql'));
    await tierTest.test('AC-010: existing booking ticket binding cannot exceed tier total after redeemed item',async()=>{
      await h.db.query('update '+s+".membership_tier_settings set usable_tickets_per_booking=1 where tier_key='general'");
      await h.db.query('update '+s+'.event_ticket_settings set max_tickets_per_day=10 where id=1');
      const second=(await h.db.query('insert into '+s+".event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by) values($1,'Second Tier Ticket','coupon','active','system','system') returning id",['TIER-'+uuid()])).rows[0].id;
      const secondClaim='Q-'+uuid().slice(0,12);
      await h.db.query('insert into '+s+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','Second Tier Ticket')",[secondClaim,second,member]);
      const before=(await h.db.query('select updated_at from '+s+'.bookings where id=$1',[booking])).rows[0];
      await assert.rejects(h.db.query('select '+s+'.member_update_booking_benefits_request($1,$2,$3::timestamptz,$4,$5::jsonb)',[
        'U'+'7'.repeat(32),booking,before.updated_at,'BSEL-'+uuid(),JSON.stringify([{kind:'event',id:secondClaim}])
      ]),/TIER_TICKET_SELECTION_LIMIT_EXCEEDED/);
      const active=(await h.db.query('select benefit_ref from '+s+".booking_benefit_selections where booking_id=$1 and status in ('pending','redeemed','applied')",[booking])).rows;
      assert.equal(active.some(x=>x.benefit_ref===secondClaim),false,'rejected binding must not add a second active ticket');
    });
    await h.db.query('update '+s+".membership_tier_settings set activity_bonus_percent=25,activity_bonus_points=2 where tier_key='general'");
    const serviceType=(await h.db.query('select id from '+s+".booking_service_types where name='Activity rule QA'")).rows[0].id;
    const card=(await h.db.query('insert into '+s+".point_cards(card_id,title,status,created_by,updated_by) values($1,'Tier activity QA','active','system','system') returning id",['PC-'+uuid().slice(0,12)])).rows[0].id;
    await h.db.query('insert into '+s+".booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point,created_by,updated_by) values($1,$2,60,'system','system')",[serviceType,card]);
    await h.db.query('insert into '+s+".calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,allowed_tier_keys,created_by,updated_by) values($1,'Tier bonus fixture','event','active',$2::date,$2::date,$3::text[],'system','system')",['CAL-'+uuid(),date,'{general}']);
    await h.db.query('insert into '+s+".service_time_entries(entry_id,member_id,minutes,note,created_by,request_id) values("+s+".new_public_id('SE'),$1,90,'original booking minutes','system',$2)",[member,'tier-base-'+uuid()]);
    await h.db.query('insert into '+s+".booking_completion_settlements(booking_id,member_id,service_minutes,reward_details,completed_by) values($1,$2,90,'[]'::jsonb,'system')",[booking,member]);
    const bonus=(await h.db.query('select minutes from '+s+'.service_time_entries where request_id=$1 and member_id=$2',['booking-tier-activity:'+booking,member])).rows;
    assert.deepEqual(bonus.map(row=>row.minutes),[23],'90 × 25% rounds to 23 additional membership minutes');
    const settlement=(await h.db.query('select service_minutes,tier_bonus_details from '+s+'.booking_completion_settlements where booking_id=$1',[booking])).rows[0];
    assert.equal(settlement.service_minutes,90,'actual booking duration must not change');
    assert.equal(settlement.tier_bonus_details.bonusPercent,25);
    assert.equal(settlement.tier_bonus_details.bonusMinutes,23);
    assert.equal(settlement.tier_bonus_details.bonusPoints,2);
    const reward=(await h.db.query('select amount from '+s+'.point_entries where request_id=$1 and point_card_id=$2',['booking-tier-activity:'+booking,card])).rows;
    assert.deepEqual(reward.map(row=>row.amount),[2]);
    const balance=(await h.db.query('select stamps from '+s+'.point_balances where member_id=$1 and point_card_id=$2',[member,card])).rows[0];
    assert.equal(balance.stamps,2);
    await assert.rejects(h.db.query('insert into '+s+".booking_completion_settlements(booking_id,member_id,service_minutes,reward_details,completed_by) values($1,$2,90,'[]'::jsonb,'system')",[booking,member]),/duplicate key/);
    assert.equal((await h.db.query('select count(*)::integer n from '+s+'.service_time_entries where request_id=$1',['booking-tier-activity:'+booking])).rows[0].n,1);
    assert.equal((await h.db.query('select count(*)::integer n from '+s+'.point_entries where request_id=$1',['booking-tier-activity:'+booking])).rows[0].n,1);
    assert.equal((await h.db.query('select stamps from '+s+'.point_balances where member_id=$1 and point_card_id=$2',[member,card])).rows[0].stamps,2);
  });
  await t.test('Only the actually assigned primary’s service items qualify for booking benefits',async()=>{
    // Install the exact live helper without replacing any eligibility fixture.
    const helper=sql('20261204204600_booking_roster_internal_base_writers.sql').match(
      /create function platform_private\.booking_roster_replace_once[\s\S]+?\$[a-z]*\$;/)[0];
    await h.db.exec(helper);
    await h.db.exec(sql('20261205161800_booking_primary_benefit_services.sql'));
    const get=async (q,p=[]) => (await h.db.query(q,p)).rows[0];
    const outsider=(await get('insert into '+s+".booking_technicians(name,is_active) values('Activity QA other',true) returning id")).id;
    const payload=JSON.stringify([
      {technicianId:tech,items:[{serviceId:ids[0],quantity:1}]},
      {technicianId:outsider,items:[{serviceId:ids[1],quantity:1}]},
    ]);
    await h.db.query('update '+s+'.booking_settings set max_party_size=2');
    const mixed=(await get('select ('+s+'.create_group_booking_request_v2($1,$2,$3,$4,$5,$6)).id id',
      ['BOOK-'+uuid(),member,date,'15:00',payload,''])).id;
    const eligible=async({required='{}',groups='[]',mode='none',amount=0}={})=>(await get(
      'select '+s+".booking_meets_activity_usage($1,$2,$3::uuid[],'all',$4::jsonb,$5,$6,'{}',2,2) v",
      [mixed,member,required,groups,mode,amount])).v;
    assert.equal(await eligible({required:'{'+ids[0]+'}',mode:'total',amount:150}),true);
    assert.equal(await eligible({required:'{'+ids[1]+'}'}),false);
    assert.equal(await eligible({groups:JSON.stringify([[ids[0],ids[1]]])}),false);
    assert.equal(await eligible({mode:'total',amount:151}),false);
    assert.equal((await get("select has_function_privilege('anon',$1,'execute') v",[s+'.booking_benefit_items(uuid)'])).v,false);
    await h.db.query('update '+s+'.booking_settings set require_primary_technician=false');
    const noPrimary=(await get('select ('+s+'.create_group_booking_request_v2($1,$2,$3,$4,$5,$6)).id id',
      ['BOOK-'+uuid(),member,date,'16:00',JSON.stringify([{technicianId:outsider,items:[{serviceId:ids[1],quantity:1}]}]),''])).id;
    assert.equal((await get('select '+s+'.booking_benefit_in_scope($1) v',[noPrimary])).v,false);
    await assert.rejects(h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref) values($1,$2,'points','synthetic')",
      [noPrimary,member]),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
    await h.db.query('update '+s+'.booking_settings set primary_technician_id=null');
    assert.equal(await eligible({groups:JSON.stringify([[ids[0],ids[1]]]),mode:'total',amount:350}),true);
    const future=await h.approve('U'+'5'.repeat(32),'primary-benefit-'+uuid().slice(0,8));
    assert.ok((await get('select to_regprocedure($1) v',[future.runtime_schema+'.booking_benefit_items(uuid)'])).v);
  });

  await t.test('AC505-067 booking-linked offers follow the owner actual exclusive selection without expanding companion ticket eligibility',async(scopeTest)=>{
    // The preceding actual helper migration test cleared the merchant’s old
    // designation. Create real isolated bookings first, then configure the
    // multi-designation settings so legacy writer behavior is not bypassed.
    const get=async(q,args=[]) => (await h.db.query(q,args)).rows[0];
    const second=(await get('insert into '+s+".booking_technicians(name,is_active) values('QA exclusive second',true) returning id")).id;
    const ordinary=(await get('insert into '+s+".booking_technicians(name,is_active) values('QA ordinary',true) returning id")).id;
    const next=(await get("select ($1::date+1)::text as day",[date])).day;
    const create=async(time,first,guest,bookingDay=next)=> (await get('select ('+s+'.create_group_booking_request_v2($1,$2,$3,$4,$5,$6)).id id',
      ['BOOK-'+uuid(),member,bookingDay,time,JSON.stringify([
       {technicianId:first,items:[{serviceId:ids[0],quantity:1}]},
       {technicianId:guest,items:[{serviceId:ids[1],quantity:1}]}
      ]),''])).id;
    const ownSecond=await create('10:00',second,tech);
    const companionSecond=await create('12:00',ordinary,second);
    const legacyCompanion=await create('14:00',ordinary,tech);
    const receipt=await create('16:00',second,tech);
    const reassignDay=(await get("select ($1::date+2)::text as day",[date])).day;
    const reassignItems=id=>[{technicianId:id,items:[{serviceId:ids[0],quantity:1}]}];
    const reassign=(await get('select ('+s+'.create_group_booking_request_v2($1,$2,$3,$4,$5,$6)).id id',
      ['BOOK-'+uuid(),member,reassignDay,'10:00',JSON.stringify(reassignItems(tech)),''])).id;
    await h.db.exec(sql('20261205164550_booking_primary_selection_policy.sql'));
    await h.db.exec(sql('20261226031000_booking_activity_exclusive_settings.sql'));
    await h.db.query('update '+s+'.booking_settings set primary_technician_ids=$1 where id=1',['{'+[tech,second].join(',')+'}']);
    try{await h.db.exec(sql('20261226040300_booking_activity_exclusive_offer_scope.sql'));}catch(e){if(e.code!=='ENOENT')throw e;}
    const effective=async b=>(await get('select '+s+'.booking_benefit_primary($1) id',[b])).id;
    const items=async b=>(await h.db.query('select service_id,unit_price_amount,quantity from '+s+'.booking_benefit_items($1) order by service_id',[b])).rows;
    const eligible=async(b,{required='{}',groups='[]',mode='none',amount=0}={})=>(await get(
      'select '+s+".booking_meets_activity_usage($1,$2,$3::uuid[],'all',$4::jsonb,$5,$6,'{}',2,2) v",
      [b,member,required,groups,mode,amount])).v;
    // Owner first selected the second configured technician. Companion on
    // legacy first must not satisfy owner ticket service or amount criteria.
    assert.equal(await effective(ownSecond),second);
    assert.deepEqual(await items(ownSecond),[{service_id:ids[0],unit_price_amount:150,quantity:1}]);
    assert.equal(await eligible(ownSecond,{required:'{'+ids[0]+'}',mode:'total',amount:150}),true);
    assert.equal(await eligible(ownSecond,{required:'{'+ids[1]+'}'}),false);
    assert.equal(await eligible(ownSecond,{groups:JSON.stringify([[ids[0],ids[1]]])}),false);
    assert.equal(await eligible(ownSecond,{mode:'total',amount:151}),false);
    // A's individual exemption or historical ordinary booking must not make
    // a companion's newly designated technician eligible for A's ticket.
    assert.equal(await effective(companionSecond),tech);
    assert.deepEqual(await items(companionSecond),[]);
    assert.equal(await eligible(companionSecond,{required:'{'+ids[1]+'}'}),false);
    // Preserve exactly the existing legacy scalar companion scope; no new
    // expansion of that behavior, and normal rewards handled separately.
    assert.equal(await effective(legacyCompanion),tech);
    assert.deepEqual(await items(legacyCompanion),[{service_id:ids[1],unit_price_amount:200,quantity:1}]);
    assert.equal(await eligible(legacyCompanion,{required:'{'+ids[1]+'}'}),true);
    // Existing receipt-linked booking exemption remains. No real receipt,
    // upload, external communication or service transaction is performed.
    const key='QA-RECEIPT-'+uuid();
    await h.db.query('insert into '+s+'.booking_receipts(receipt_id,booking_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes) values($1,$2,$3,$4,$5,$6,100)',
      [key,receipt,member,'QA-'+uuid(),'synthetic/'+uuid(),'image/jpeg']);
    assert.equal(await effective(receipt),null);
    assert.equal(await eligible(receipt,{groups:JSON.stringify([[ids[0],ids[1]]]),mode:'total',amount:350}),true);
    assert.equal((await get("select has_function_privilege('anon',$1,'execute') v",[s+'.booking_benefit_primary(uuid)'])).v,false);
    await h.db.query('update '+s+".booking_settings set primary_technician_ids='{}' where id=1");
    assert.equal(await effective(ownSecond),null);
    assert.equal(await eligible(ownSecond,{groups:JSON.stringify([[ids[0],ids[1]]]),mode:'total',amount:350}),true);
    const future=await h.approve('U'+'4'.repeat(32),'offer-scope-'+uuid().slice(0,8));
    const futureHelper=await get('select pg_get_functiondef($1::regprocedure) as definition',[future.runtime_schema+'.booking_benefit_primary(uuid)']);
    assert.match(futureHelper.definition,/primary_technician_ids/);
    assert.deepEqual((await get('select primary_technician_ids from '+future.runtime_schema+'.booking_settings where id=1')).primary_technician_ids,[]);
    // #448 later policy. All preceding historical AC505 baseline assertions
    // above remain unchanged; apply the new migration before new requirements.
    await h.db.exec(sql('20261227062000_booking_exclusive_required_offer_scope.sql'));
    const unrestrictedTicket=(await get('insert into '+s+".event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by) values($1,'QA unrestricted booking offer','coupon','active','system','system') returning id",['ACT-'+uuid()])).id;
    const unrestrictedClaim='Q-'+uuid().slice(0,12);
    await h.db.query('insert into '+s+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','QA unrestricted booking offer')",[unrestrictedClaim,unrestrictedTicket,member]);
    // Trigger-only evidence from m3. Seed a synthetic settlement with a
    // known 30-minute amount to test the additional activity gate separately.
    // Do not interpret this as what ordinary booking completion computes.
    await h.db.query('insert into '+s+".calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,allowed_tier_keys,created_by,updated_by) values($1,'QA owner eligibility','event','active',$2::date,$2::date,$3::text[],'system','system')",['CAL-'+uuid(),next,'{general}']);
    const settleActivityTrigger=async(id)=>{
      await h.db.query('insert into '+s+".service_time_entries(entry_id,member_id,minutes,note,created_by,request_id) values("+s+".new_public_id('SE'),$1,30,'QA seeded base minutes','system',$2)",[member,'qa-base-'+id]);
      await h.db.query('insert into '+s+".booking_completion_settlements(booking_id,member_id,service_minutes,reward_details,completed_by) values($1,$2,30,'[]'::jsonb,'system')",[id,member]);
      return (await h.db.query('select minutes from '+s+'.service_time_entries where request_id=$1 and member_id=$2',['booking-tier-activity:'+id,member])).rows;
    };
    await scopeTest.test('AC448-012a seeded settlement activity trigger cannot grant an extra bonus without a designation',async()=>{
      assert.deepEqual(await settleActivityTrigger(companionSecond),[]);
      assert.equal((await get('select minutes from '+s+'.service_time_entries where request_id=$1',['qa-base-'+companionSecond])).minutes,30);
      assert.equal((await get('select count(*)::int n from '+s+'.point_entries where request_id=$1',['booking-tier-activity:'+companionSecond])).n,0);
      assert.equal((await get('select minutes from '+s+'.service_time_entries where request_id=$1',['booking-tier-activity:'+booking])).minutes,23,'no historical recalculation');
    });
    await scopeTest.test('AC448-001 a merchant with an empty designation cannot spend booking-linked benefits',async()=>{
      assert.equal((await get('select '+s+'.booking_benefit_in_scope($1) v',[ownSecond])).v,false);
      assert.deepEqual(await items(ownSecond),[]);
      assert.equal(await eligible(ownSecond,{groups:JSON.stringify([[ids[0],ids[1]]]),mode:'total',amount:350}),false);
      assert.equal(await eligible(ownSecond),false,'no-service-condition activity also needs actual owner exclusive');
      assert.equal((await get('select '+s+".booking_ticket_matches_services($1,$2,'event',$3) enabled",[ownSecond,member,unrestrictedClaim])).enabled,false,
        'unrestricted ticket cannot be attached to a non-qualifying booking');
      await assert.rejects(h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'QA unrestricted booking offer','pending')",
        [ownSecond,member,unrestrictedClaim]),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
      assert.equal((await get('select count(*)::int n from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[ownSecond,unrestrictedClaim])).n,0);
      assert.equal((await get('select used_at from '+s+'.event_ticket_claims where claim_id=$1',[unrestrictedClaim])).used_at,null);
      assert.equal((await get('select '+s+".booking_ticket_meets_amount(null::uuid,$1,'event',$2) enabled",[member,unrestrictedClaim])).enabled,true,
        'standalone no-booking unrestricted ticket preserves old amount rules');
      // Use the previously legal time on a different fixture day; the two newly created technicians have no earlier booking there.
      const ordinaryBooking=await create('12:00',ordinary,second,date);
      assert.ok((await get('select id from '+s+'.bookings where id=$1',[ordinaryBooking])).id,'ordinary booking without benefit remains allowed');
    });
    await scopeTest.test('AC448-012d standalone point-ticket redemption preserves explicit no-booking eligibility only',async()=>{
      const cardId=(await get('insert into '+s+".point_cards(card_id,title,status,created_by,updated_by) values($1,'QA standalone','active','system','system') returning id",['QA-'+uuid()])).id;
      const pointTicket='PT-'+uuid();
      await h.db.query('insert into '+s+".point_balances(member_id,point_card_id,stamps) values($1,$2,5)",[member,cardId]);
      await h.db.query('insert into '+s+".point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title) values($1,$2,$3,1,'coupon','QA standalone')",[pointTicket,member,cardId]);
      assert.equal((await get('select '+s+'.booking_benefit_in_scope(null) ok')).ok,true);
      assert.equal((await get('select '+s+".booking_ticket_matches_services(null::uuid,$1,'points',$2) ok",[member,pointTicket])).ok,true);
      for(const ineligible of [ownSecond,uuid()]){
        assert.equal((await get('select '+s+".booking_ticket_matches_services($1,$2,'points',$3) ok",[ineligible,member,pointTicket])).ok,false);
      }
      await assert.rejects(h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'points',$3,'QA standalone','pending')",[ownSecond,member,pointTicket]),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
      assert.equal((await get('select stamps from '+s+'.point_balances where member_id=$1 and point_card_id=$2',[member,cardId])).stamps,5);
      const line=(await get('select line_user_id from '+s+'.members where id=$1',[member])).line_user_id;
      const request='QA-REDEEM-'+uuid();
      const redeem=async()=>(await get('select '+s+'.redeem_point_tickets($1,$2::text[],$3) result',[line,'{'+pointTicket+'}',request])).result;
      assert.equal((await redeem()).alreadyApplied,false);
      assert.equal((await get('select stamps from '+s+'.point_balances where member_id=$1 and point_card_id=$2',[member,cardId])).stamps,4);
      assert.equal((await redeem()).alreadyApplied,true);
      assert.equal((await get('select stamps from '+s+'.point_balances where member_id=$1 and point_card_id=$2',[member,cardId])).stamps,4);
      assert.equal((await get('select status from '+s+'.point_tickets where ticket_id=$1',[pointTicket])).status,'used');
    });
    await h.db.query('update '+s+'.booking_settings set primary_technician_ids=$1 where id=1',['{'+[tech,second].join(',')+'}']);
    await scopeTest.test('AC448-002 an ordinary owner cannot use a companion’s legacy scalar designation for the owner’s ticket',async()=>{
      assert.equal((await get('select '+s+'.booking_benefit_in_scope($1) v',[legacyCompanion])).v,false);
      assert.deepEqual(await items(legacyCompanion),[]);
      assert.equal(await eligible(legacyCompanion,{required:'{'+ids[1]+'}'}),false);
      await assert.rejects(h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'QA unrestricted booking offer','pending')",
        [legacyCompanion,member,unrestrictedClaim]),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
      assert.equal((await get('select used_at from '+s+'.event_ticket_claims where claim_id=$1',[unrestrictedClaim])).used_at,null);
    });
    await scopeTest.test('AC448-003 an actual alternate owner remains eligible only for own qualifying item',async()=>{
      assert.equal((await get('select '+s+'.booking_benefit_in_scope($1) v',[ownSecond])).v,true);
      assert.deepEqual(await items(ownSecond),[{service_id:ids[0],unit_price_amount:150,quantity:1}]);
      assert.equal(await eligible(ownSecond,{required:'{'+ids[0]+'}',mode:'total',amount:150}),true);
      assert.equal(await eligible(ownSecond,{required:'{'+ids[1]+'}'}),false);
      assert.equal((await get('select '+s+".booking_ticket_matches_services($1,$2,'event',$3) enabled",[ownSecond,member,unrestrictedClaim])).enabled,true);
      await h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'QA unrestricted booking offer','pending')",
        [ownSecond,member,unrestrictedClaim]);
      assert.equal((await get('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[ownSecond,unrestrictedClaim])).status,'pending');
      assert.equal((await get('select used_at from '+s+'.event_ticket_claims where claim_id=$1',[unrestrictedClaim])).used_at,null,'pending is not a debit');
    });
    await scopeTest.test('AC448-012b seeded qualifying owner activity trigger keeps existing 25 percent rounding',async()=>{
      assert.deepEqual(await settleActivityTrigger(ownSecond),[{minutes:8}]);
      assert.equal((await get('select '+future.runtime_schema+'.booking_benefit_in_scope($1) ok',[ownSecond])).ok,false,'a different merchant cannot qualify this booking');
      assert.equal((await get("select has_function_privilege('authenticated',$1,'execute') ok",[s+'.booking_benefit_items(uuid)'])).ok,false);
    });
    await scopeTest.test('AC448-004 a newly reviewed receipt uses actual first participant technician, not legacy receipt exemption',async()=>{
      assert.equal(await effective(receipt),second);
      assert.deepEqual(await items(receipt),[{service_id:ids[0],unit_price_amount:150,quantity:1}]);
      assert.equal(await eligible(receipt,{groups:JSON.stringify([[ids[0],ids[1]]]),mode:'total',amount:350}),false);
      await h.db.query('insert into '+s+'.booking_receipts(receipt_id,booking_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes) values($1,$2,$3,$4,$5,$6,100)',
        ['QA-RECEIPT-'+uuid(),legacyCompanion,member,'QA-'+uuid(),'synthetic/'+uuid(),'image/jpeg']);
      assert.equal((await get('select '+s+'.booking_benefit_in_scope($1) v',[legacyCompanion])).v,false);
      assert.deepEqual(await items(legacyCompanion),[]);
    });
    await scopeTest.test('AC448-013 actual booking edit and completion revalidate formerly eligible held ticket without consuming it',async()=>{
      const held='Q-'+uuid().slice(0,12);
      const heldEvent=(await get('insert into '+s+".event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by) values($1,'QA held before edit','coupon','active','system','system') returning id",['ACT-'+uuid()])).id;
      await h.db.query('insert into '+s+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','QA held before edit')",[held,heldEvent,member]);
      assert.equal((await get('select '+s+".booking_ticket_matches_services($1,$2,'event',$3) eligible",[reassign,member,held])).eligible,true);
      await h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'QA held before edit','pending')",[reassign,member,held]);
      const before=(await get('select updated_at::text v from '+s+'.bookings where id=$1',[reassign])).v;
      const memberLine=(await get('select line_user_id from '+s+'.members where id=$1',[member])).line_user_id;
      // Follow the actual configuration and edit writer, not a direct
      // participant-row mutation. No configured designation means this
      // ordinary appointment edit is allowed.
      await h.db.query('update '+s+".booking_settings set primary_technician_ids='{}' where id=1");
      await get('select ('+s+'.update_group_booking_request_v2($1,$2,$3,$4,$5,$6,$7,$8,$9)).id id',
        [reassign,before,memberLine,'BOOK-'+uuid(),member,reassignDay,'10:00',JSON.stringify(reassignItems(ordinary)),'']);
      const edited=await get('select status,technician_id from '+s+'.bookings where id=$1',[reassign]);
      assert.deepEqual(edited,{status:'pending',technician_id:ordinary});
      await h.db.query('update '+s+'.booking_settings set primary_technician_ids=$1 where id=1',['{'+[tech,second].join(',')+'}']);
      assert.equal((await get('select '+s+".booking_ticket_matches_services($1,$2,'event',$3) eligible",[reassign,member,held])).eligible,false);
      assert.equal((await get('select used_at from '+s+'.event_ticket_claims where claim_id=$1',[held])).used_at,null);
      const version=(await get('update '+s+".bookings set status='confirmed' where id=$1 returning updated_at::text v",[reassign])).v;
      // Invoke the existing tenant completion transaction, including the
      // normal pre-debit reconciliation; no external notification delivery.
      await get('select '+s+'.complete_booking_with_benefits_request($1,$2,$3,$4) result',[reassign,version,'U'+'8'.repeat(32),'QA synthetic complete']);
      const final=await get('select status from '+s+'.bookings where id=$1',[reassign]);
      assert.equal(final.status,'completed');
      assert.equal((await get('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[reassign,held])).status,'cancelled');
      assert.equal((await get('select used_at from '+s+'.event_ticket_claims where claim_id=$1',[held])).used_at,null);
      assert.equal((await get('select service_minutes from '+s+'.booking_completion_settlements where booking_id=$1',[reassign])).service_minutes,0,'ordinary completion preserves existing original service-minute policy');
      await assert.rejects(get('select '+s+'.complete_booking_with_benefits_request($1,$2,$3,$4) result',[reassign,version,'U'+'8'.repeat(32),'QA synthetic repeat']),/BOOKING_CONFLICT|INVALID_BOOKING_TRANSITION/);
      assert.equal((await get('select count(*)::int n from '+s+'.booking_completion_settlements where booking_id=$1',[reassign])).n,1);
    });
    await scopeTest.test('AC448-005 future provision and restricted execution stay intact',async()=>{
      const created=await h.approve('U'+'3'.repeat(32),'required-offers-'+uuid().slice(0,8));
      const after=await get('select pg_get_functiondef($1::regprocedure) as definition',[created.runtime_schema+'.booking_benefit_primary(uuid)']);
      assert.match(after.definition,/technician.id = ANY|technician.id=ANY/i);
      const afterItems=await get('select pg_get_functiondef($1::regprocedure) as definition',[created.runtime_schema+'.booking_benefit_items(uuid)']);
      assert.match(afterItems.definition,/p.position=1/);
      for(const schema of ['public',s,created.runtime_schema]){
        for(const name of ['booking_benefit_primary','booking_benefit_items','booking_benefit_in_scope']){
          const rights=await get("select has_function_privilege('anon',$1,'EXECUTE') outsider,has_function_privilege('service_role',$1,'EXECUTE') service",
             [schema+'.'+name+'(uuid)']);
          assert.deepEqual(rights,{outsider:false,service:true});
        }
      }
    });
    await scopeTest.test('AC448-FRIEND-PROVISION the actual future merchant chain installs the scoped read without public grants',async()=>{
      const hasEntitlements=await get("select exists(select 1 from information_schema.columns where table_schema='platform_private' and table_name='tenants' and column_name='entitlements') present");
      if(!hasEntitlements.present)await h.db.exec(sql('20261201224000_platform_tenant_feature_entitlements.sql').split('COMMENT ON COLUMN platform_private.tenants.entitlements')[0]);
      await h.db.exec(sql('20261227062100_booking_owner_friend_reward_preview.sql'));
      const created=await h.approve('U'+'9'.repeat(32),'friend-preview-'+uuid().slice(0,8));
      const name=created.runtime_schema+'.booking_owner_friend_reward_preview(uuid,uuid,integer,uuid)';
      const fn=await get('select to_regprocedure($1) installed',[name]);
      assert.ok(fn.installed);
      assert.deepEqual(await get("select has_function_privilege('anon',$1,'execute') outsider,has_function_privilege('authenticated',$1,'execute') member_role,has_function_privilege('service_role',$1,'execute') service",[name]),{outsider:false,member_role:false,service:true});
      assert.deepEqual((await get('select '+created.runtime_schema+'.booking_owner_friend_reward_preview($1,$2,$3,$4) result',[member,tech,30,null])).result,[]);
    });
    await scopeTest.test('AC448-ACTIVITY-PREVIEW draft owner projection matches settled activity rule and exact eligibility boundaries',async()=>{
      await h.db.exec(sql('20261227062200_booking_owner_activity_reward_preview.sql'));
      const draft=(id,quantity,price,counts=true)=>({service_id:id,quantity,unit_price:price,duration_minutes:30,service_type:'Activity rule QA',counts_toward_membership:counts});
      const actualDraft=[draft(ids[0],1,150),draft(ids[1],2,200)];
      const preview=async(day,staff,party,items,uid=member)=>(await get('select '+s+'.booking_owner_activity_reward_preview($1,$2,$3,$4,$5) result',[uid,staff,day,party,JSON.stringify(items)])).result;
      const original=(await get('select tier_bonus_details from '+s+'.booking_completion_settlements where booking_id=$1',[booking])).tier_bonus_details;
      const priorParty=(await get('select party_size from '+s+'.bookings where id=$1',[booking])).party_size;
      const settledPreview=await preview(date,tech,priorParty,actualDraft);
      assert.equal(settledPreview.activityMinutes,original.bonusMinutes);
      assert.deepEqual(settledPreview.activityPoints,[{pointCardTitle:'Tier activity QA',points:2}]);
      assert.equal(original.bonusPoints,2);
      assert.deepEqual(await preview(next,ordinary,2,[draft(ids[0],1,150)]),{});
      assert.deepEqual(await preview(next,null,2,[draft(ids[0],1,150)]),{});
      assert.deepEqual(await preview(next,second,2,[{...draft(ids[0],1,150),counts_toward_membership:null}]),{});
      assert.deepEqual(await preview(next,second,2,[draft(ids[0],1,150)],uuid()),{});
      const offDate=(await get("select ($1::date+10)::text d",[next])).d;
      assert.deepEqual(await preview(offDate,second,2,[draft(ids[0],1,150)]),{});
      // Require both actual owner items; a qualifying guest item must not satisfy it.
      await h.db.query('update '+s+".calendar_items set required_service_groups=$1 where title='QA owner eligibility' and starts_on=$2",[JSON.stringify([[ids[0],ids[1]]]),next]);
      assert.equal(await eligible(ownSecond,{groups:JSON.stringify([[ids[0],ids[1]]])}),false);
      assert.deepEqual(await preview(next,second,2,[draft(ids[0],1,150)]),{});
      assert.equal((await preview(next,second,2,[draft(ids[0],1,150),draft(ids[1],1,200)])).activityMinutes,15);
      await h.db.query('update '+s+".calendar_items set required_service_groups='[]',min_booking_amount_mode='selected_services',min_booking_amount=151,min_booking_service_ids=$1,min_booking_party_size=2,max_booking_party_size=2 where title='QA owner eligibility' and starts_on=$2",['{'+ids[0]+'}',next]);
      assert.deepEqual(await preview(next,second,2,[draft(ids[0],1,150)]),{});
      assert.deepEqual(await preview(next,second,1,[draft(ids[0],2,150)]),{});
      assert.equal((await preview(next,second,2,[draft(ids[0],2,150)])).activityMinutes,15);
      await h.db.query('update '+s+".calendar_items set allowed_tier_keys='{platinum}' where title='QA owner eligibility' and starts_on=$1",[next]);
      assert.deepEqual(await preview(next,second,2,[draft(ids[0],2,150)]),{});
      await h.db.query('update '+s+".calendar_items set allowed_tier_keys='{general}' where title='QA owner eligibility' and starts_on=$1",[next]);
      await h.db.query('update '+s+".point_cards set expiry_mode='date',expires_on=$1 where title='Tier activity QA'",[date]);
      const noCard=await preview(next,second,2,[draft(ids[0],2,150)]);
      assert.equal(noCard.activityMinutes,15);
      assert.ok(!noCard.activityPoints?.length,'expired card must not be promised');
      await h.db.query('update '+s+".membership_tier_settings set activity_bonus_percent=0,activity_bonus_points=0 where tier_key='general'");
      assert.deepEqual(await preview(next,second,2,[draft(ids[0],2,150)]),{});
      const stored=(await get('select tier_bonus_details from '+s+'.booking_completion_settlements where booking_id=$1',[booking])).tier_bonus_details;
      assert.deepEqual(stored,original,'preview and later configuration never rewrite actual history');
      assert.equal((await get("select has_function_privilege('anon',$1,'execute') ok",[s+'.booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb)'])).ok,false);
      await h.db.exec(sql('20261227062300_booking_owner_companion_reward_preview.sql'));
      const created=await h.approve('U'+'c'.repeat(32),'activity-preview-'+uuid().slice(0,8));
      for(const fn of ['booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb)','booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid)']){
        const name=created.runtime_schema+'.'+fn;
        assert.ok((await get('select to_regprocedure($1) installed',[name])).installed);
        assert.deepEqual(await get("select has_function_privilege('anon',$1,'execute') outsider,has_function_privilege('authenticated',$1,'execute') member_role,has_function_privilege('service_role',$1,'execute') service",[name]),{outsider:false,member_role:false,service:true});
      }
      assert.deepEqual((await get('select '+created.runtime_schema+'.booking_owner_rewards_preview($1,$2,$3,1,$4,30,null) result',[member,tech,next,JSON.stringify([draft(ids[0],1,150)])])).result,{});

    });
    await scopeTest.test('AC449-DAY: the legacy tier bonus uses the selected booking day in both quote and completion',async dayTest=>{
      // This small fixture includes neither root admin nor leave management.
      // Seed the column contract only. Full rollout and future provisioning
      // run in provisioning-contract.cjs before and after the writer opens.
      await h.db.exec(sql('20261229173141_offer_use_guard.sql').split('CREATE FUNCTION platform_private.install_offer_use_guard')[0]);
      const shops=(await h.db.query("select 'public' as name union all select runtime_schema from platform_private.tenants where runtime_schema is not null")).rows;
      for(const {name} of shops)await h.db.exec('alter table '+name+'.calendar_items add column usable_dates jsonb');
      const {excluded,selected}=await get('select ($1::date+3)::text excluded,($1::date+4)::text selected',[date]);
      const original=async()=>get('select * from '+s+'.booking_completion_settlements where booking_id=$1',[booking]);
      const history=await original();
      await h.db.exec(sql('20261229173148_activity_usable_service_day.sql'));
      await h.db.query('update '+s+".point_cards set expiry_mode='unlimited',expires_on=null where title='Tier activity QA'");
      await h.db.query('update '+s+".membership_tier_settings set activity_bonus_percent=25,activity_bonus_points=2 where tier_key='general'");
      await h.db.query('insert into '+s+".calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,usable_dates,allowed_tier_keys,created_by,updated_by) values($1,'QA selected day','event','active',$2,$3,$4,'{general}','system','system')",
        ['CAL-'+uuid(),excluded,selected,[selected]]);
      const draft=JSON.stringify([{service_id:ids[0],quantity:1,unit_price:150,duration_minutes:30,service_type:'Activity rule QA',counts_toward_membership:true}]);
      const quote=async(day,staff=tech)=>(await get('select '+s+'.booking_owner_activity_reward_preview($1,$2,$3,2,$4) result',[member,staff,day,draft])).result;
      const complete=async(day)=>{
        const id=await create('11:00',tech,ordinary,day);
        const {version}=await get('update '+s+".bookings set status='confirmed' where id=$1 returning updated_at::text version",[id]);
        await get('select '+s+'.complete_booking_with_benefits_request($1,$2,$3,$4)',[id,version,'U'+'8'.repeat(32),'QA selected day']);
        return get(`select service_minutes,
          (select coalesce(sum(minutes),0)::int from ${s}.service_time_entries where request_id=$2 and member_id=$3) bonus,
          (select coalesce(sum(amount),0)::int from ${s}.point_entries where request_id=$2 and member_id=$3) points
          from ${s}.booking_completion_settlements where booking_id=$1`,[id,'booking-tier-activity:'+id,member]);
      };
      await dayTest.test('AC449-DAY-01 unselected service day cannot advertise minutes or points',async()=>{
        assert.deepEqual(await quote(excluded),{});
      });
      await dayTest.test('AC449-DAY-02 unselected service day keeps ordinary time but credits no bonus',async()=>{
        assert.deepEqual(await complete(excluded),{service_minutes:30,bonus:0,points:0});
      });
      await dayTest.test('AC449-DAY-03 selected day preserves rounding, card, designation, and historical entries',async()=>{
        assert.deepEqual(await quote(selected,ordinary),{});
        const result=await quote(selected);
        assert.equal(result.activityMinutes,8);
        assert.deepEqual(result.activityPoints,[{pointCardTitle:'Tier activity QA',points:2}]);
        assert.deepEqual(await complete(selected),{service_minutes:30,bonus:8,points:2});
        assert.deepEqual(await original(),history);
      });
      await dayTest.test('AC449-LIVE-10 overlapping dated and legacy activities keep one tier bonus on the same booking',async()=>{
        const {service_day:day}=await get('select ($1::date+6)::text as service_day',[date]);
        for(const days of [null,[day],[day]]){
          await h.db.query(`insert into ${s}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,usable_dates,allowed_tier_keys,created_by,updated_by)
            values($1,'Overlapping activity','event','active',$2,$2,$3,'{general}','system','system')`,['CAL-'+uuid(),day,days]);
        }
        const preview=await quote(day);
        assert.equal(preview.activityMinutes,8);
        assert.deepEqual(preview.activityPoints,[{pointCardTitle:'Tier activity QA',points:2}]);
        assert.deepEqual(await complete(day),{service_minutes:30,bonus:8,points:2});
        assert.deepEqual(await original(),history);
      });
    });
    await scopeTest.test('AC449-BOOK: a linked ticket uses the stored service day, independent of Taipei redemption day',async couponTest=>{
      const day=await get(`select ((clock_timestamp() at time zone 'Asia/Taipei')::date-1)::text service,
        (clock_timestamp() at time zone 'Asia/Taipei')::date::text today`);
      // Seed only synthetic lists, with the independent, unlinked date guard
      // already installed. No changes to the writer or its release switch.
      await h.db.exec(sql('20261229173142_offer_batch_use_guard.sql').split('DO $apply$')[0]);
      const scopes=(await h.db.query("select 'public' as name union all select runtime_schema from platform_private.tenants where runtime_schema is not null")).rows;
      for(const {name} of scopes){
        // The reduced October template installs the group matcher but omits
        // its two JSON columns on later tenants. Supply the original defaults.
        await h.db.exec(`alter table ${name}.event_tickets add column usable_dates jsonb,
          add column if not exists required_service_groups jsonb not null default '[]';
          alter table ${name}.point_card_rewards add column if not exists required_service_groups jsonb not null default '[]'`);
        await h.db.query('select platform_private.install_offer_batch_use_guard($1)',[name]);
      }
      // The reduced history does not install the December root variants.
      await h.db.exec(sql('20261221020000_root_native_booking_benefits.sql').split('alter function public.platform_provision_business')[0]);
      await h.db.exec(sql('20261229173149_booking_coupon_service_day.sql'));
      await h.db.exec('update '+s+'.event_ticket_settings set max_tickets_per_day=10');
      const line='U'+'7'.repeat(32);
      const booked=async(time,first=tech,guest=ordinary)=>{
        // Use the normal writer for a valid slot, then age this synthetic
        // booking without changing the server clock or production rules.
        const id=await create(time,first,guest,(await get('select ($1::date+5)::text d',[date])).d);
        await h.db.query("update "+s+".bookings set status='confirmed' where id=$1",[id]);
        // Backdate only the synthetic confirmed row. Restore both clock
        // checks in the same transaction before any ticket can be used.
        const guards=(await h.db.query(`select quote_ident(tgname) guard from pg_trigger
          where tgrelid=$1::regclass and tgfoid in ($2::regprocedure,$3::regprocedure)`,
          [s+'.bookings',s+'.enforce_booking_advance_window()',s+'.enforce_booking_live_clock()'])).rows;
        assert.equal(guards.length,2);
        await h.db.transaction(async tx=>{
          await tx.exec('set constraints all immediate');
          for(const {guard} of guards)await tx.exec('alter table '+s+'.bookings disable trigger '+guard);
          await tx.query("update "+s+".bookings set booking_date=$2 where id=$1",[id,day.service]);
          for(const {guard} of guards)await tx.exec('alter table '+s+'.bookings enable trigger '+guard);
        });
        return id;
      };
      const claim=async dates=>{
        const ref='QA-'+uuid().slice(0,12);
        const ticket=await get('insert into '+s+".event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by,usable_dates) values($1,'QA service day','coupon','active','system','system',$2) returning id",['ACT-'+uuid(),dates]);
        await h.db.query('insert into '+s+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values($1,$2,$3,'coupon','QA service day')",[ref,ticket.id,member]);
        return ref;
      };
      const setDates=(ref,dates)=>h.db.query(`update ${s}.event_tickets e set usable_dates=$2 from ${s}.event_ticket_claims c
        where c.claim_id=$1 and c.event_ticket_id=e.id`,[ref,dates]);
      const status=async ref=>(await get('select status from '+s+'.event_ticket_claims where claim_id=$1',[ref])).status;
      const redeem=async(id,ref,key='QA-USE-'+uuid())=>(await get('select '+s+".redeem_member_tickets_for_booking_request($1,$2,'event',array[$3::text],$4) r",[line,id,ref,key])).r;
      const reserve=(id,ref)=>h.db.query('insert into '+s+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status) values($1,$2,'event',$3,'QA service day','pending')",[id,member,ref]);
      const finish=async id=>{
        const version=(await get('select updated_at::text v from '+s+'.bookings where id=$1',[id])).v;
        await get('select '+s+'.complete_booking_with_benefits_request($1,$2,$3,$4)',[id,version,'U'+'8'.repeat(32),'QA cross-midnight completion']);
      };
      const linked=await booked('09:00'),other=await booked('10:00',ordinary,tech);
      const selected=await claim([day.service]),wrong=await claim([day.today]),legacy=await claim(null);
      await couponTest.test('AC449-BOOK-01 options check the stored date and owner designation, preserving the legacy period',async()=>{
        const options=(await get('select '+s+'.member_ticket_booking_options($1) result',[member])).result.event;
        const ids=ref=>options[ref].map(row=>row.bookingId);
        assert.ok(ids(selected).includes(linked));
        assert.ok(!ids(selected).includes(other));
        assert.ok(!ids(wrong).includes(linked));
        assert.ok(ids(legacy).includes(linked));
      });
      await couponTest.test('AC449-BOOK-02 the redemption day alone cannot authorize an attachment or a debit',async()=>{
        await assert.rejects(redeem(linked,wrong),/BOOKING_BENEFIT_SERVICE_REQUIRED|EVENT_TICKET_NOT_AVAILABLE/);
        await assert.rejects(reserve(linked,wrong),/BOOKING_BENEFIT_SERVICE_REQUIRED|EVENT_TICKET_NOT_AVAILABLE/);
        await assert.rejects(redeem(other,selected),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
        assert.equal(await status(wrong),'claimed');
      });
      await couponTest.test('AC449-LIVE-05 direct calendar selections enforce service dates separately from ticket eligibility',async()=>{
        const ref='CAL-'+uuid();
        await h.db.query(`insert into ${s}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,usable_dates,created_by,updated_by)
          values($1,'Selected activity','event','active',$2,$3,$4,'system','system')`,[ref,day.service,day.today,[day.today]]);
        const reserveActivity=id=>h.db.query(`insert into ${s}.booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,title_snapshot,status)
          values($1,$2,'calendar',$3,'Selected activity','pending')`,[id,member,ref]);
        await assert.rejects(reserveActivity(linked),/BOOKING_ACTIVITY_REQUIREMENT_NOT_MET/);
        await h.db.query('update '+s+'.calendar_items set usable_dates=$1 where calendar_item_id=$2',[[day.service],ref]);
        await assert.rejects(reserveActivity(other),/BOOKING_ACTIVITY_REQUIREMENT_NOT_MET/);
        await reserveActivity(linked);
        await h.db.query('update '+s+'.calendar_items set usable_dates=$1 where calendar_item_id=$2',[[day.today],ref]);
        await h.db.query('select '+s+'.reconcile_booking_ticket_services($1)',[linked]);
        assert.equal((await get('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[linked,ref])).status,'cancelled');
      });
      await couponTest.test('AC449-LIVE-06 the first unlinked receipt uses Taipei time and replay preserves the previously held claim',async()=>{
        const key='QA-DAY-'+uuid(),ref=await claim([day.service]);
        const prepare=async()=>(await get(`select ${s}.prepare_snapshot_receipt_v2($1,$2,$3,'image/jpeg',100,null,$4,null) result`,
          [member,key,member+'/accessible/'+key+'.jpg',[{kind:'event',id:ref}]])).result;
        await assert.rejects(prepare(),/BOOKING_BENEFIT_NOT_AVAILABLE/);
        const receipts=()=>get('select count(*)::int n from '+s+'.booking_receipts where request_id=$1',[key]);
        assert.equal((await receipts()).n,0);
        await setDates(ref,[day.today]);
        const prepared=await prepare();
        assert.ok(prepared.receiptId);
        await setDates(ref,[day.service]);
        assert.equal((await prepare()).receiptId,prepared.receiptId);
        assert.equal((await receipts()).n,1);
        assert.equal(await status(ref),'claimed');
      });
      await couponTest.test('AC449-BOOK-03 service day allows a linked use, preserves actual daily counters and replay',async()=>{
        await assert.rejects(redeem(null,selected),/EVENT_TICKET_NOT_AVAILABLE/);
        const key='QA-USE-'+uuid();
        const result=await redeem(linked,selected,key);
        assert.equal(result.businessDate,day.today);
        assert.equal(result.alreadyApplied,false);
        await setDates(selected,[day.today]);
        assert.deepEqual(await redeem(linked,selected,key),{...result,alreadyApplied:true});
        assert.equal(await status(selected),'used');
        assert.equal((await redeem(null,await claim([day.today]))).businessDate,day.today);
      });
      await couponTest.test('AC449-BOOK-04 completion rechecks held claims, releases a removed date and does not spend it',async()=>{
        const id=await booked('11:00'),ref=await claim([day.service]);
        await reserve(id,ref);
        await setDates(ref,[day.today]);
        await assert.rejects(get('select '+s+'.redeem_event_tickets_for_booking_request($1,array[$2::text],$3,null,$4)',[line,ref,'QA-HELD-'+uuid(),id]),/EVENT_TICKET_NOT_AVAILABLE/);
        await finish(id);
        assert.equal(await status(ref),'claimed');
        assert.equal((await get('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[id,ref])).status,'cancelled');
      });
      await couponTest.test('AC449-BOOK-05 a valid held coupon settles once even when completed the next Taipei day',async()=>{
        const id=await booked('12:00'),ref=await claim([day.service]);
        await reserve(id,ref);
        await finish(id);
        assert.equal(await status(ref),'used');
        assert.equal((await get('select status from '+s+'.booking_benefit_selections where booking_id=$1 and benefit_ref=$2',[id,ref])).status,'redeemed');
      });
    });
  });
 }finally {await h.db.close();}
});
