const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const release=(db,name)=>db.exec(fs.readFileSync(path.join(migrations,name),'utf8'));
const defaults=()=>({
 membershipTiers:['general','silver','gold','platinum'],membershipTierEnabled:true,
 pointCardLimit:null,pointLotteryEnabled:true,eventTicketLimit:null,
 monthlyActivityLimit:null,technicianLimit:null,
});
const id=()=>randomUUID().slice(0,8);
const value=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0];
const bad=(run,reason)=>assert.rejects(run,reason);
test('AC-ENT-DB-001..008: PG17 tenant quota migration, root CAS, transactional ceilings, monthly exclusions and tier gates',async(t)=>{
 const h=await fixture({...await database()});
 try{
  // Provision two independent tenants BEFORE the migration; new tenant install
  // is separately guarded by the release/provisioning pipeline.
  const tenantA=await h.approve('U'+'2'.repeat(32),'ent-a-'+id());
  const tenantB=await h.approve('U'+'3'.repeat(32),'ent-b-'+id());
  const a=tenantA.runtime_schema,b=tenantB.runtime_schema,root=h.root;
  await release(h.db,'20261201224000_platform_tenant_feature_entitlements.sql');
  await release(h.db,'20261201225000_platform_tenant_quota_enforcement.sql');
  await release(h.db,'20261202000500_membership_tier_feature_toggle.sql');
  await release(h.db,'20261202001000_membership_tier_server_eligibility.sql');
  const conf={...defaults(),membershipTierEnabled:false,pointLotteryEnabled:false,
    pointCardLimit:1,eventTicketLimit:1,monthlyActivityLimit:1,technicianLimit:1};
  await t.test('old businesses default to unrestricted and refuse invalid entitlements',async()=>{
   const inherited=await value(h.db,'select entitlements from platform_private.tenants where id=$1',[tenantB.id]);
   assert.deepEqual(inherited.entitlements,defaults());
   await bad(()=>h.db.query('update platform_private.tenants set entitlements=$2::jsonb where id=$1',
    [tenantA.id,JSON.stringify({...defaults(),pointCardLimit:-1})]),/platform_tenant_entitlements_valid/);
   assert.equal((await value(h.db,"select has_function_privilege('anon','public.platform_update_tenant_feature_entitlements(text,uuid,integer,jsonb,jsonb,uuid,text)','execute') allowed")).allowed,false);
  });
  await t.test('root-only CAS, request ledger and idempotent replay are enforced in SQL',async()=>{
   const row=await value(h.db,'select features,version from platform_private.tenants where id=$1',[tenantA.id]);
   const requestId=randomUUID(),hash='a'.repeat(64),payload=JSON.stringify(conf);
   await bad(()=>h.db.query('select public.platform_update_tenant_feature_entitlements($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)',
      ['U'+'5'.repeat(32),tenantA.id,row.version,JSON.stringify(row.features),payload,requestId,hash]),/PLATFORM_ADMIN_REQUIRED/);
   const params=[root,tenantA.id,row.version,JSON.stringify(row.features),payload,requestId,hash];
   const first=(await value(h.db,'select public.platform_update_tenant_feature_entitlements($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7) result',params)).result;
   const again=(await value(h.db,'select public.platform_update_tenant_feature_entitlements($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7) result',params)).result;
   assert.equal(first.version,row.version+1);
   assert.deepEqual(first,again);
   assert.deepEqual((await value(h.db,'select entitlements from platform_private.tenants where id=$1',[tenantA.id])).entitlements,conf);
   await bad(()=>h.db.query('select public.platform_update_tenant_feature_entitlements($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)',
       [...params.slice(0,4),JSON.stringify({...conf,pointCardLimit:2}),requestId,'b'.repeat(64)]),/PLATFORM_REQUEST_CONFLICT/);
   const count=await value(h.db,"select count(*)::int n from platform_private.audit_events where tenant_id=$1 and action='TENANT_ENTITLEMENTS_UPDATED'",[tenantA.id]);
   assert.equal(count.n,1,'a replay must not create another audit event');
  });
  const insertCard=async(suffix,tenant=a)=>value(h.db,
   `insert into ${tenant}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by) values($1,'quota','active','unlimited',$2,$2) returning id`,
   ['ENT-CARD-'+suffix,root]);
  const insertTech=async(suffix,tenant=a)=>value(h.db,`insert into ${tenant}.booking_technicians(name,is_active) values($1,true) returning id`,['ENT-TECH-'+suffix]);
  const insertTicket=async(suffix,tenant=a)=>value(h.db,`insert into ${tenant}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by) values($1,'quota','coupon','active',$2,$2) returning id`,['ENT-EVENT-'+suffix,root]);
  const insertCalendar=async(suffix,start,end,tenant=a,type='event',source=null)=>value(h.db,
   `insert into ${tenant}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,source_event_ticket_id,created_by,updated_by)
      values($1,'quota',$2,'active',$3::date,$4::date,$5,$6,$6) returning id`,
   ['ENT-CAL-'+suffix,type,start,end,source,root]);
  await t.test('merchant-wide tier toggle is enforced by the database and bypasses stale coupon restrictions',async()=>{
    const off=(await value(h.db,'select entitlements from platform_private.tenants where id=$1',[tenantA.id])).entitlements;
    assert.equal(off.membershipTierEnabled,false);
    assert.equal((await value(h.db,`select ${a}.tier_allows('general',ARRAY['platinum']::text[]) eligible`)).eligible,true);
    assert.equal((await value(h.db,`select ${b}.tier_allows('general',ARRAY['platinum']::text[]) eligible`)).eligible,false);
    await h.db.query('update platform_private.tenants set entitlements=$2::jsonb where id=$1',
      [tenantA.id,JSON.stringify({...off,membershipTierEnabled:true})]);
    assert.equal((await value(h.db,`select ${a}.tier_allows('general',ARRAY['platinum']::text[]) eligible`)).eligible,false);
    await h.db.query('update platform_private.tenants set entitlements=$2::jsonb where id=$1',
      [tenantA.id,JSON.stringify(off)]);
    await bad(()=>h.db.query('update platform_private.tenants set entitlements=$2::jsonb where id=$1',
      [tenantA.id,JSON.stringify({...off,membershipTierEnabled:'false'})]),/platform_tenant_entitlements_valid/);
  });
  await t.test('point card, active technician and active ticket cannot exceed cap but other tenant is independent',async()=>{
   await insertCard('A');await bad(()=>insertCard('B'),/PLATFORM_QUOTA_EXCEEDED/);
   await insertCard('B-tenant',b);
   await insertTech('A');await bad(()=>insertTech('B'),/PLATFORM_QUOTA_EXCEEDED/);
   await insertTech('B-tenant',b);
   await insertTicket('A');await bad(()=>insertTicket('B'),/PLATFORM_QUOTA_EXCEEDED/);
   await insertTicket('B-tenant',b);
   const amount=await value(h.db,`select count(*)::int n from ${a}.point_cards where status='active'`);
   assert.equal(amount.n,1);
  });
  await t.test('two physical PostgreSQL sessions cannot concurrently exceed the same merchant card quota',async()=>{
   const limit={...conf,pointCardLimit:2};
   await h.db.query('update platform_private.tenants set entitlements=$2::jsonb where id=$1',
     [tenantA.id,JSON.stringify(limit)]);
   const one=await h.db.connect(),two=await h.db.connect();
   const sql=`insert into ${a}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)
     values($1,'concurrent','active','unlimited',$2,$2) returning id`;
   const outcomes=await Promise.allSettled([
     one.query(sql,['ENT-RACE-'+id(),root]),
     two.query(sql,['ENT-RACE-'+id(),root]),
   ]);
   assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1,
     'only the one remaining active-card slot is available');
   assert.equal(outcomes.filter(o=>o.status==='rejected' && /PLATFORM_QUOTA_EXCEEDED/.test(String(o.reason?.message))).length,1,
     'the racing request is explicitly denied, not silently lost');
   assert.equal((await value(h.db,`select count(*)::int n from ${a}.point_cards where status='active'`)).n,2);
  });
  await t.test('monthly event cap spans all touched calendar months, not fixed-ticket mirror records',async()=>{
   const approved=await value(h.db,`select id from ${a}.event_tickets where status='active' limit 1`);
   await insertCalendar('ONE','2027-01-31','2027-02-01');
   await bad(()=>insertCalendar('TWO','2027-02-10','2027-02-10'),/PLATFORM_QUOTA_EXCEEDED/);
   await insertCalendar('FIXED','2027-02-10','2027-02-10',a,'event',approved.id);
   await insertCalendar('MARCH','2027-03-01','2027-03-01');
   const n=await value(h.db,`select count(*)::int n from ${a}.calendar_items where item_type='event' and status='active' and source_event_ticket_id is null`);
   assert.equal(n.n,2);
  });
  await t.test('lottery template cannot activate; coupon remains valid',async()=>{
   await bad(()=>h.db.query(`insert into ${a}.ticket_templates(ticket_template_id,title,ticket_type,status,created_by,updated_by)
     values('ENT-LOTTO','Lottery','lottery','active',$1,$1)`,[root]),/PLATFORM_LOTTERY_DISABLED/);
   await h.db.query(`insert into ${a}.ticket_templates(ticket_template_id,title,ticket_type,status,created_by,updated_by)
     values('ENT-COUPON','Coupon','coupon','active',$1,$1)`,[root]);
   assert.equal((await value(h.db,`select count(*)::int n from ${a}.ticket_templates where status='active'`)).n,1);
  });
  await t.test('tier calculation excludes not granted rank but keeps historical service minutes',async()=>{
   const member=await value(h.db,`insert into ${a}.members(line_user_id,member_code,status,membership_status,is_test_account)
     values($1,'ENT-MEMBER','active','active',true) returning id`,['U'+'4'.repeat(32)]);
   await h.db.query(`insert into ${a}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
     values(${a}.new_public_id('SE'),$1,100000,'synthetic','synthetic',$2)`,[member.id,'ent-test-'+id()]);
   const tier=await value(h.db,`select ${a}.current_tier_key($1) tier`,[member.id]);
   assert.equal(tier.tier,'platinum');
   assert.equal((await value(h.db,`select sum(minutes)::int n from ${a}.service_time_entries where member_id=$1`,[member.id])).n,100000);
  });
  await t.test('AC-EVENT-TYPE-002: root optional ticket policy is isolated and survives legacy edits',async()=>{
   await release(h.db,'20261205162000_event_ticket_type_entitlements.sql');
   const legacy=(await value(h.db,'select entitlements from platform_private.tenants where id=$1',[tenantA.id])).entitlements;
   const write=async(settings,actor=root)=>{
    const row=await value(h.db,'select id,features,version from platform_private.tenants where id=$1',[tenantA.id]);
    return (await value(h.db,'select public.platform_update_tenant_feature_entitlements($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7) result',
       [actor,row.id,row.version,JSON.stringify(row.features),JSON.stringify(settings),randomUUID(),'d'.repeat(64)])).result;
   };
   const disabledEventTicketTypes=['lottery','referral'];
   for(const invalid of [['coupon'],['referral','referral'],['some_future_type'],null])
    await bad(()=>write({...legacy,disabledEventTicketTypes:invalid}),/PLATFORM_INVALID_ENTITLEMENTS/);
   await bad(()=>write({...legacy,disabledEventTicketTypes},'U'+'5'.repeat(32)),/PLATFORM_ADMIN_REQUIRED/);
   assert.deepEqual((await write({...legacy,disabledEventTicketTypes})).entitlements.disabledEventTicketTypes,disabledEventTicketTypes);
   const edited=await write({...legacy,technicianLimit:7});
   assert.equal(edited.entitlements.technicianLimit,7);
   assert.deepEqual(edited.entitlements.disabledEventTicketTypes,disabledEventTicketTypes);
   const latestAudit=await value(h.db,"select detail from platform_private.audit_events where tenant_id=$1 and action='TENANT_ENTITLEMENTS_UPDATED' order by created_at desc limit 1",[tenantA.id]);
   assert.deepEqual(latestAudit.detail.entitlements.disabledEventTicketTypes,disabledEventTicketTypes);
   const unchanged=await value(h.db,'select entitlements from platform_private.tenants where id=$1',[tenantB.id]);
   assert.equal(unchanged.entitlements.disabledEventTicketTypes,undefined);
   assert.deepEqual((await write({...legacy,disabledEventTicketTypes:[]})).entitlements.disabledEventTicketTypes,[]);
  });
 }finally{await h.db.close();}
});
