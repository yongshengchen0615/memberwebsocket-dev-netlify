const {test}=require('node:test');
const assert=require('node:assert/strict');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const {store,line,key,sql,hook,gate,prepareStores,installStoreRpcs}=require('../fixtures/membership-reward-store.cjs');
const target='20261228041000_membership_reward_awards';
const grants='platform_private.membership_reward_receipts';
const notices='platform_private.membership_reward_notices';

async function configurePoints(db,{id,s}){
 await db.exec(`
  with card as (
   insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
    values('CARD','First Card','active','system','system') returning id
  ), template as (
   insert into ${s}.ticket_templates(ticket_template_id,title,ticket_type,status,created_by,updated_by)
    values('COUPON','Coupon','coupon','active','system','system') returning id
  )
  insert into ${s}.point_card_rewards(reward_id,point_card_id,threshold_stamps,ticket_template_id)
  select 'REWARD',card.id,2,template.id from card,template`);
 await db.query(`update platform_private.membership_reward_settings set card_id='CARD',point_amount=2,
   service_minutes=null,version=version+1 where tenant_id=$1 and source='membership_join'`,[id]);
}

test('AC449 PG17 bind receipt, actual ledgers and private notification to a single success',async t=>{
 const h=await fixture(await database()),{db}=h;
 try{
  await prepareStores(h);
  const shop=await store(h,1);
  await installStoreRpcs(h);
  await db.exec(sql('20261228040000_membership_reward_first_events'));
  const {id,s,one,pending,join,action,accept,proof}=shop;
  const enable=on=>db.exec(`create or replace function ${gate}() returns boolean language sql stable
    set search_path='' as $$select ${on?'true':'false'}$$`);
  await shop.settings();
  await configurePoints(db,shop);
  await db.exec(sql(target));
  assert.equal((await one(`select ${gate}() enabled`)).enabled,false);
  await db.query(`update platform_private.tenants set credentials_configured=true,
    line_config=line_config||'{"messagingChannelId":"1234567890"}',module_line='{}' where id=$1`,[id]);
  await enable(true);
  const a=await pending(1);
  assert.equal(await join(a),true);
  const balance=async m=>one(`select (select sum(amount)::int from ${s}.point_entries where member_id=$1) added,
    (select sum(stamps)::int from ${s}.point_balances where member_id=$1) balance,
    (select count(*)::int from ${s}.point_tickets where member_id=$1 and status='available') tickets,
    (select sum(minutes)::int from ${s}.service_time_entries where member_id=$1) minutes`,[m.id]);
  const initial={added:2,balance:2,tickets:1,minutes:null};
  assert.equal((await proof(a)).eligible,true);
  assert.deepEqual(await balance(a),initial);
  const receipt=(member,friend,tenant=id)=>one(`select r.*,j.receipt queued,j.status,j.line_user_id
   from ${grants} r left join ${notices} j using(tenant_id,receipt)
   where r.tenant_id=$1 and r.event_key=$2`,[tenant,key(member,friend)]);
  const counts=()=>one(`select
    (select count(*)::int from ${grants}) credits,
    (select count(*)::int from ${notices}) pending,
    (select count(*)::int from ${s}.scheduled_grant_messages) legacy`);
  await t.test('AC-001 grant, stamps, threshold coupon and one private notice, no general job',async()=>{
   const r=await receipt(a);
   assert.equal(r.member_id,a.id);
   assert.equal(r.card_title,'First Card');
   assert.equal(r.points,2);
   assert.equal(r.line_user_id,a.line_user_id);
   assert.equal(r.queued,r.receipt);
   assert.equal(r.status,'pending');
   const entry=await one(`select request_id,member_id,amount from ${s}.point_entries where id=$1`,[r.entry_id]);
   assert.deepEqual(entry,{request_id:'MEMBERSHIP-REWARD-'+r.receipt,member_id:a.id,amount:2});
   assert.deepEqual(await counts(),{credits:1,pending:1,legacy:0});
   for(const role of ['anon','authenticated','service_role']){
    const p=await one(`select has_function_privilege($1,'${hook}(uuid,text,text)','execute') apply,
      has_table_privilege($1,'${grants}','SELECT,INSERT,UPDATE,DELETE') receipts,
      has_table_privilege($1,'${notices}','SELECT,INSERT,UPDATE,DELETE') notices`,[role]);
    assert.deepEqual(p,{apply:false,receipts:false,notices:false});
   }
  });
  await t.test('AC-002 repeated consent and old transaction proof never re-credit, no historical card rename',async()=>{
   const before=await counts(),ev=await proof(a);
   await db.exec(`update ${s}.point_cards set title='Renamed'`);
   for(let i=0;i<3;i++){
    await db.query(`select ${hook}($1,$2,$3)`,[id,key(a),ev.audit_id]);
    await join(a);
   }
   assert.deepEqual(await balance(a),initial);
   assert.equal((await receipt(a)).card_title,'First Card');
   assert.deepEqual(await counts(),before);
  });
  await t.test('AC-003 friend acceptance credits the inviter once, no reverse re-add award',async()=>{
   const b=await pending(2);
   await join(b);
   await action(a,'request',b);
   await accept(b,a);
   const r=await receipt(a,b);
   assert.equal(r.member_id,a.id);
   assert.equal(r.line_user_id,a.line_user_id);
   assert.equal(r.service_minutes,20);
   assert.equal(r.points,null);
   assert.deepEqual(await one(`select member_id,minutes,request_id from ${s}.service_time_entries where id=$1`,[r.entry_id]),
     {member_id:a.id,minutes:20,request_id:'MEMBERSHIP-REWARD-'+r.receipt});
   await action(b,'remove',a);
   await action(b,'request',a);
   await accept(a,b);
   assert.deepEqual(await balance(a),{...initial,minutes:20});
   assert.deepEqual(await balance(b),initial);
   assert.deepEqual(await counts(),{credits:3,pending:3,legacy:0});
  });
  await t.test('AC-004 notice failure rolls the whole join back; concurrent API and legacy retries credit one',async()=>{
   const m=await pending(3),before=await counts();
   await db.exec(`alter table ${notices} add constraint simulated_failure check(false) not valid`);
   try{
    await assert.rejects(join(m),/simulated_failure/);
    assert.deepEqual(await counts(),before);
    assert.equal((await proof(m)).phase,'pending');
    assert.deepEqual(await balance(m),{added:null,balance:null,tickets:0,minutes:null});
   }finally{await db.exec(`alter table ${notices} drop constraint simulated_failure`);}
   const results=await Promise.all([join(m),join(m,true),join(m)]);
   assert.equal(results.filter(Boolean).length,1);
   assert.deepEqual(await balance(m),initial);
   assert.deepEqual(await counts(),{credits:before.credits+1,pending:before.pending+1,legacy:0});
   await action(m,'request',a);
   const accepted=await Promise.all([1,2,3].map(()=>accept(a,m)));
   assert.equal(accepted.filter(v=>v.alreadyApplied===true).length,2);
   assert.deepEqual(await balance(m),{...initial,minutes:20});
   assert.deepEqual(await counts(),{credits:before.credits+2,pending:before.pending+2,legacy:0});
  });
  await t.test('AC-005 archived or expired card, feature off and release pause cannot award retroactively',async()=>{
   const before=await counts();
   const disabled=[];
   for(const [i,patch] of [
    [4,"status='archived'"],
    [5,"status='active',expiry_mode='date',expires_on=(now() at time zone 'Asia/Taipei')::date-1"]
   ]){
    await db.exec(`update ${s}.point_cards set ${patch}`);
    const m=await pending(i);
    await join(m);
    disabled.push(m);
   }
   await db.exec(`update ${s}.point_cards set expiry_mode='unlimited',expires_on=null`);
   const points=on=>db.query("update platform_private.tenants set features=jsonb_set(features,'{points}',to_jsonb($2::boolean)) where id=$1",[id,on]);
   await points(false);
   const missing=await pending(6);
   await join(missing);
   disabled.push(missing);
   await points(true);
   await enable(false);
   const paused=await pending(7);
   await join(paused);
   disabled.push(paused);
   await enable(true);
   for(const m of disabled){
    await join(m);
    assert.equal(await receipt(m),undefined);
   }
   assert.deepEqual(await counts(),before);
  });
  await t.test('AC-006 test members earn inside their shop only, never notified',async()=>{
   const before=await counts(),x=await pending(8,undefined,true),y=await pending(9,undefined,true);
   await join(x);await join(y);
   await action(x,'request',y);
   await accept(y,x);
   assert.deepEqual(await balance(x),{...initial,minutes:20});
   assert.deepEqual(await balance(y),initial);
   assert.deepEqual(await counts(),{credits:before.credits+3,pending:before.pending,legacy:0});
  });
  await t.test('AC-007 a second tenant using the same member UUID has its own setting and journal',async()=>{
   const other=await store(h,2);
   await other.settings();
   const m=await other.pending(1,a.id);
   const before=await counts();
   await other.join(m);
   const r=await receipt(m,null,other.id);
   assert.equal(r.service_minutes,10);
   assert.notEqual(r.receipt,(await receipt(a)).receipt);
   assert.equal(r.queued,null);
   assert.equal((await one(`select minutes from ${other.s}.service_time_entries where member_id=$1`,[m.id])).minutes,10);
   assert.deepEqual(await balance(a),{...initial,minutes:20});
   assert.deepEqual(await counts(),{credits:before.credits+1,pending:before.pending,legacy:0});
  });
  await t.test('AC-008 disabled notification or incomplete custom route cannot inherit a credential',async()=>{
   const before=await counts();
   const route=async membership=>db.query('update platform_private.tenants set module_line=$2 where id=$1',[id,{membership}]);
   let i=100;
   const invalidRoutes=[
    ...[null,[],false,'inherit',{member:{}},{member:{channelId:'9876543210'}},
      {member:{mode:'inherit',channelId:'9876543210'}}].map(notifications=>({credentialsConfigured:true,notifications})),
    {notifications:{member:{mode:'disabled'}}},
    {notifications:{member:{mode:'custom',channelId:'9876543210'}}},
    {credentialsConfigured:true,line:{}},
    {credentialsConfigured:true,notifications:{member:{mode:'unknown'}}},
   ];
   for(const routeConfig of invalidRoutes){
    await route(routeConfig);
    const m=await pending(i++);
    await join(m);
    assert.equal((await receipt(m)).queued,null);
    assert.deepEqual(await balance(m),initial);
   }
   assert.deepEqual(await counts(),{credits:before.credits+invalidRoutes.length,pending:before.pending,legacy:0});
   await route({credentialsConfigured:true,line:{messagingChannelId:'7654321090'},notifications:{member:{mode:'inherit',channelId:null}}});
   const next=await pending(i++);
   await join(next);
   const channel=async m=>(await one(`select channel_id from ${notices} where receipt=$1 and tenant_id=$2`,
     [(await receipt(m)).receipt,id])).channel_id;
   assert.equal(await channel(a),'1234567890');
   assert.equal(await channel(next),'7654321090');
   await db.query(`insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,verified_at,envelope)
    values($1,'membership','member','custom','9876543210',now(),jsonb_build_object('version',1,'iv',repeat('x',16),'data',repeat('y',45)))`,[id]);
   await route({notifications:{member:{mode:'custom',channelId:'9876543210'}}});
   const custom=await pending(i++);
   await join(custom);
   assert.equal(await channel(custom),'9876543210');
   assert.equal((await counts()).pending,before.pending+2);
  });
  await t.test('AC-010 distinct concurrent joins share the active point card without a store-wide conflict',async()=>{
   const x=await pending(50),y=await pending(51);
   const before=await counts();
   await db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query(`select ${s}.accept_membership_terms($1,$2,'fixture-v1',true,'1990-01-01','+886912345678','林','mr')`,
      [x.line_user_id,shop.terms]);
    assert.equal(await join(y),true);
    assert.deepEqual(await balance(y),initial);
    assert.equal((await counts()).credits,before.credits+1);
   });
   assert.deepEqual(await balance(x),initial);
   assert.deepEqual(await counts(),{credits:before.credits+2,pending:before.pending+2,legacy:0});
  });
  await t.test('AC-011 a busy inviter rolls back the acceptance and keeps the official retry signal',async()=>{
   const x=await pending(52),y=await pending(53);
   await join(x);await join(y);
   await action(x,'request',y);
   const before=await counts();
   await db.transaction(async tx=>{
    await tx.query(`select id from ${s}.members where id=$1 for no key update`,[x.id]);
    await assert.rejects(accept(y,x),{code:'55P03'});
    assert.equal((await proof(x,y)).phase,'pending');
    assert.deepEqual(await counts(),before);
   });
   await accept(y,x);
   assert.deepEqual(await balance(x),{...initial,minutes:20});
   assert.deepEqual(await counts(),{credits:before.credits+1,pending:before.pending+1,legacy:0});
  });
  await t.test('AC-012 account removal forgets the departing member but preserves an inviter’s own credit',async()=>{
   const x=await pending(66),y=await pending(67);
   const before=await counts();
   await join(x);await join(y);await action(x,'request',y);await accept(y,x);
   const saved=await receipt(x,y);
   const remove=async m=>{
    const owner=line(501);
    const job=await one(`select ${s}.begin_member_removal($1,$2,$3) r`,[owner,m.line_user_id,m.member_code]);
    assert.equal(job.r.state,'deleting');
    const result=await one(`select ${s}.finish_member_removal($1,$2) r`,[owner,job.r.jobId]);
    assert.equal(result.r.state,'complete');
   };
   await remove(y);
   assert.equal(await proof(x,y),undefined);
   assert.deepEqual(await balance(x),{...initial,minutes:20});
   assert.deepEqual(await one(`select r.event_key,r.member_id,j.line_user_id,j.status from ${grants} r
    join ${notices} j using(tenant_id,receipt) where r.tenant_id=$1 and r.receipt=$2`,[id,saved.receipt]),
    {event_key:null,member_id:x.id,line_user_id:x.line_user_id,status:'pending'});
   assert.deepEqual(await counts(),{credits:before.credits+2,pending:before.pending+2,legacy:0});
   await remove(x);
   assert.deepEqual(await counts(),before);
  });
  await t.test('AC-013 ledger writes use the default realtime triggers without extra refreshes',async()=>{
   const scopes=async pattern=>(await db.query(`select distinct scope from ${s}.realtime_events where event_type like $1 order by scope`,[pattern])).rows.map(r=>r.scope);
   for(const signal of ['data.db.point_entries.insert','data.db.service_time_entries.insert']){
    const seen=await scopes(signal);
    assert.ok(seen.includes('admin')&&seen.includes('points'),signal);
    if(signal.includes('service_time'))assert.ok(seen.includes('member'));
   }
   assert.deepEqual(await scopes('membership.reward.granted'),[]);
  });
  await t.test('AC-009 a stale inviter consent cannot earn even if the recipient can accept',async()=>{
   const inviter=await pending(30),other=await pending(31);
   await join(inviter);await join(other);
   await action(inviter,'request',other);
   // A later authoritative consent is required before granting, just as
   // for the established referral coupon path.
   await db.exec(`update ${s}.membership_terms set status='archived' where scope='production' and status='active'`);
   const terms=(await one(`insert into ${s}.membership_terms
    (version,title,body,status,required,effective_at,activated_at,created_by,updated_by,reconsent_existing)
    values('fixture-v2','New terms','Synthetic only','active',true,now(),now(),'system','system',true) returning id`)).id;
   await join(other,false,terms,'fixture-v2');
   assert.equal((await one(`select ${s}.has_current_membership_terms_consent($1) ok`,[other.id])).ok,true);
   assert.equal((await one(`select ${s}.has_current_membership_terms_consent($1) ok`,[inviter.id])).ok,false);
   const before=await counts();
   await accept(other,inviter);
   assert.equal(await receipt(inviter,other),undefined);
   assert.deepEqual(await counts(),before);
  });
 }finally{await db.close();}
});
