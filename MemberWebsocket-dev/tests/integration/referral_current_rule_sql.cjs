const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const load=require('./fixtures/load-postgres-snapshot.cjs');
test('current referral SQL rewards only the caller, replays once and rolls back incomplete issuance',async t=>{
 const db=await load(),one=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
 try{
  for(const migration of ['20261003123000_referral_inviter_only_repeatable_rewards.sql','20261008111000_referral_actor_gets_reward.sql'])await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',migration),'utf8'));
  await db.exec('select maintenance.ensure_required_system_baseline();');
  const ids={};
  for(const [code,invite]of [['AAAA','A000000001'],['BBBB','B000000001'],['CCCC','C000000001'],['DDDD','D000000001']])ids[code]=(await one("insert into members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)values($1,$2,$3,'active','active',true)returning id",['test:referral-'+code,code,invite])).id;
  const bind=async(actor,invite,request)=>(await one('select bind_member_referral($1,$2,$3) result',['test:referral-'+actor,invite,request])).result;
  const totals=async()=>({relations:(await one('select count(*)::int n from member_referrals')).n,claims:(await one("select count(*)::int n from event_ticket_claims where ticket_type='referral'")).n,children:(await one('select count(*)::int n from event_tickets where referral_source_event_ticket_id is not null')).n,audits:(await one("select count(*)::int n from audit_logs where action='user.member.referral.bind'")).n});
  await assert.rejects(bind('AAAA','B000000001','QA-REFERRAL-MISSING'),/REFERRAL_REWARD_UNAVAILABLE/);
  const source=(await one("insert into event_tickets(event_ticket_id,title,ticket_type,status,quota,allowed_tier_keys,ends_on,created_by,updated_by)values('QA-REF-SOURCE','QA referral','referral','active',2,array(select tier_key from membership_tier_settings),current_date+7,'test:admin','test:admin')returning id")).id;
  let first;
  await t.test('caller owns a new child claim; target owns no reward; same target replay does not issue again',async()=>{
   first=await bind('AAAA','B000000001','QA-REFERRAL-FIRST');assert.equal(first.alreadyApplied,false);assert.notEqual(first.rewardEventTicketId,'QA-REF-SOURCE');
   const claim=await one('select c.member_id,c.status,e.referral_source_event_ticket_id from event_ticket_claims c join event_tickets e on e.id=c.event_ticket_id where e.event_ticket_id=$1',[first.rewardEventTicketId]);
   assert.deepEqual(claim,{member_id:ids.AAAA,status:'claimed',referral_source_event_ticket_id:source});
   assert.equal((await one('select count(*)::int n from event_ticket_claims where member_id=$1',[ids.BBBB])).n,0);
   for(const request of ['QA-REFERRAL-FIRST','QA-REFERRAL-RETRY']){const replay=await bind('AAAA','B000000001',request);assert.equal(replay.alreadyApplied,true);assert.equal(replay.referralId,first.referralId);assert.equal(replay.rewardEventTicketId,first.rewardEventTicketId);}
   assert.deepEqual(await totals(),{relations:1,claims:1,children:1,audits:1});
  });
  await t.test('distinct targets reward again; bound target, self and exhausted quota reject without writes',async()=>{
   await assert.rejects(bind('DDDD','B000000001','QA-REFERRAL-BOUND'),/REFERRAL_ALREADY_BOUND/);
   await assert.rejects(bind('AAAA','A000000001','QA-REFERRAL-SELF'),/SELF_REFERRAL_NOT_ALLOWED/);
   const second=await bind('AAAA','C000000001','QA-REFERRAL-SECOND');assert.notEqual(second.referralId,first.referralId);assert.notEqual(second.rewardEventTicketId,first.rewardEventTicketId);
   assert.equal((await one('select count(*)::int n from event_ticket_claims where member_id=$1',[ids.AAAA])).n,2);
   await assert.rejects(bind('AAAA','D000000001','QA-REFERRAL-SOLDOUT'),/REFERRAL_REWARD_SOLD_OUT/);
   assert.deepEqual(await totals(),{relations:2,claims:2,children:2,audits:2});
  });
  await t.test('failure after claim and relation inserts rolls back issuance and a retry succeeds once',async()=>{
   await db.query('update event_tickets set quota=3 where id=$1',[source]);
   await db.exec("create function public.qa_fail_referral_audit() returns trigger language plpgsql as $$ begin if new.action='user.member.referral.bind' then raise exception 'QA_REFERRAL_WRITE_FAILURE'; end if; return new; end $$;create trigger qa_referral_failure before insert on audit_logs for each row execute function public.qa_fail_referral_audit();");
   await assert.rejects(bind('AAAA','D000000001','QA-REFERRAL-FAULT'),/QA_REFERRAL_WRITE_FAILURE/);
   assert.deepEqual(await totals(),{relations:2,claims:2,children:2,audits:2});
   await db.exec('drop trigger qa_referral_failure on audit_logs;');
   const result=await bind('AAAA','D000000001','QA-REFERRAL-FAULT');assert.equal(result.alreadyApplied,false);assert.equal((await bind('AAAA','D000000001','QA-REFERRAL-FAULT')).alreadyApplied,true);
   assert.deepEqual(await totals(),{relations:3,claims:3,children:3,audits:3});
  });
  await t.test('browser database roles cannot impersonate a referral caller',async()=>{
   for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(bind('AAAA','B000000001','QA-REFERRAL-DENIED'),/permission denied/);await db.exec('reset role');}
  });
 }finally{await db.close();}
});

test('AC-002: accepting a tenant friendship evaluates the requester coupon once and does not require a campaign',async()=>{
 const h=await require('./business-runtime-fixture.cjs')();
 const db=h.db,one=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
 const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
 const owner='U'+'4'.repeat(32);
 try{
  const tenant=await h.approve(owner,'friend-coupon-existing'),s=tenant.runtime_schema;
  // The runtime fixture uses the real provisioner and roster but predates the
  // entitlement column; apply the actual policy function before this change.
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(migration('20261205162100_event_ticket_type_issuance.sql').split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
  const ids={};
  for(const [code,invite,letter]of [['AAAA','A000000001','a'],['BBBB','B000000001','b'],['CCCC','C000000001','c'],['DDDD','D000000001','d'],['EEEE','E000000001','e']]){
    const line='U'+letter.repeat(32);
    const created=await one(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account,display_name)
      values($1,$2,$3,'active','active',true,$4)returning id`,[line,code,invite,code==='BBBB'?'陳測試':'測試會員']);
    ids[code]={id:created.id,line};
  }
  await db.exec(migration('20261205164554_member_friend_accept_rewards.sql'));
  const action=(actor,op,code)=>one(`select ${s}.member_friend_action($1,$2,$3) result`,[ids[actor].line,op,code]).then(r=>r.result);
  const accept=(actor,code)=>one(`select ${s}.member_friend_accept($1,$2) result`,[ids[actor].line,code]).then(r=>r.result);
  const claims=()=>one(`select count(*)::int n from ${s}.event_ticket_claims where ticket_type='referral'`).then(r=>r.n);
  assert.equal((await action('AAAA','request','CCCC')).status,'pending');
  assert.deepEqual(await accept('CCCC','AAAA'),{status:'accepted'});
  assert.equal(await claims(),0);
  await one(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,quota,allowed_tier_keys,ends_on,created_by,updated_by)
    values('QA-FRIEND-SOURCE','QA referral','referral','active',1,array(select tier_key from ${s}.membership_tier_settings),current_date+7,$1,$1)`,[owner]);
  assert.equal((await action('AAAA','request','BBBB')).status,'pending');
  assert.equal(await claims(),0,'a pending request cannot issue a coupon');
  await assert.rejects(accept('AAAA','BBBB'),/FRIEND_ACCEPT_DENIED/);
  assert.deepEqual(await accept('BBBB','AAAA'),{status:'accepted'},'recipient does not see requester private reward');
  const reward=await one(`select inviter_member_id,invitee_member_id from ${s}.member_referrals`);
  assert.deepEqual(reward,{inviter_member_id:ids.AAAA.id,invitee_member_id:ids.BBBB.id});
  assert.equal((await one(`select member_id from ${s}.event_ticket_claims where ticket_type='referral'`)).member_id,ids.AAAA.id);
  const sources=(id)=>one(`select ${s}.member_friend_referral_coupon_sources($1) result`,[id]).then(r=>r.result);
  const claim=(await one(`select claim_id from ${s}.event_ticket_claims where ticket_type='referral'`)).claim_id;
  assert.deepEqual(await sources(ids.AAAA.id),{[claim]:'陳○（BBBB）'});
  assert.deepEqual(await sources(ids.BBBB.id),{});
  await accept('BBBB','AAAA');
  await action('AAAA','remove','BBBB');await action('AAAA','request','BBBB');await accept('BBBB','AAAA');
  await action('AAAA','request','DDDD');await accept('DDDD','AAAA');
  assert.equal(await claims(),1);
  await one(`update platform_private.tenants set entitlements='{"disabledEventTicketTypes":["referral"]}' where id=$1`,[tenant.id]);
  await one(`update ${s}.event_tickets set quota=3 where event_ticket_id='QA-FRIEND-SOURCE'`);
  await action('AAAA','request','EEEE');await accept('EEEE','AAAA');
  assert.equal(await claims(),1);
  assert.equal((await one("select has_function_privilege('authenticated',$1,'execute') v",[s+'.member_friend_accept(text,text)'])).v,false);
  const fresh=await h.approve('U'+'5'.repeat(32),'friend-coupon-future');
  assert.ok((await one('select to_regprocedure($1) sig',[fresh.runtime_schema+'.member_friend_accept(text,text)'])).sig);
 }finally{await db.close();}
});

test('new friend coupon queues one member notification and rolls back atomically',async()=>{
 const h=await require('./business-runtime-fixture.cjs')();
 const db=h.db,one=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
 const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
 const owner='U'+'4'.repeat(32);
 try{
  const tenant=await h.approve(owner,'friend-coupon-notice'),s=tenant.runtime_schema;
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(migration('20261205162100_event_ticket_type_issuance.sql').split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
  const ids={};
  const terms=await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
   values('friend-notice-v1','Fixture consent','Isolated test only','active',now(),$1,$1) returning id`,[owner]);
  // Synthetic LINE-shaped IDs exist only in this in-memory database. No worker or network.
  for(const [code,invite,letter]of [['AAAA','A000000001','a'],['BBBB','B000000001','b'],['CCCC','C000000001','c'],['DDDD','D000000001','d'],['EEEE','E000000001','e'],['FFFF','F000000001','f']]){
   const line='U'+letter.repeat(32);
   const member=await one(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,$2,$3,'active','pending',false)returning id`,[line,code,invite]);
   await one(`insert into ${s}.membership_consents(member_id,terms_id) values($1,$2)`,[member.id,terms.id]);
   await one(`update ${s}.members set membership_status='active' where id=$1`,[member.id]);
   ids[code]={id:member.id,line};
  }
  await db.exec(migration('20261205164554_member_friend_accept_rewards.sql'));
  const request=(from,to)=>one(`select ${s}.member_friend_action($1,'request',$2) result`,[ids[from].line,to]);
  const accept=(to,from)=>one(`select ${s}.member_friend_accept($1,$2) result`,[ids[to].line,from]).then(r=>r.result);
  const queued=()=>db.query(`select id,request_id,member_id,line_user_id,status,message_text from ${s}.scheduled_grant_messages order by created_at`).then(r=>r.rows);
  await request('AAAA','BBBB');
  assert.deepEqual(await accept('BBBB','AAAA'),{status:'accepted'});
  assert.deepEqual(await queued(),[],'no eligible campaign means no notice');
  await one(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,quota,allowed_tier_keys,ends_on,created_by,updated_by)
   values('QA-FRIEND-NOTICE','QA 好友券','referral','active',4,array(select tier_key from ${s}.membership_tier_settings),current_date+7,$1,$1)`,[owner]);
  await accept('BBBB','AAAA');
  assert.ok(await one(`select claim_id from ${s}.event_ticket_claims where member_id=$1`,[ids.AAAA.id]));
  await db.exec(migration('20261211055200_friend_coupon_line_notice.sql'));
  await accept('BBBB','AAAA');
  assert.deepEqual(await queued(),[],'a pre-upgrade coupon must not be notified on replay');
  await request('CCCC','DDDD');
  await db.exec('begin');
  assert.deepEqual(await accept('DDDD','CCCC'),{status:'accepted'});
  const claim=await one(`select claim_id from ${s}.event_ticket_claims where member_id=$1`,[ids.CCCC.id]);
  const rows=await queued();
  assert.equal(rows.length,1,'only a newly awarded friend coupon queues a notice');
  assert.equal(rows[0].request_id,'FRIEND-COUPON-'+claim.claim_id);
  assert.equal(rows[0].member_id,ids.CCCC.id);
  assert.equal(rows[0].line_user_id,ids.CCCC.line);
  assert.equal(rows[0].status,'pending');
  assert.match(rows[0].message_text,/QA 好友券/);
  assert.equal((await one(`select count(*)::int n from ${s}.claim_due_grant_messages(20)`)).n,0,
   'the older Edge worker must not claim friend coupons during SQL-first deployment');
  const delivery=await one(`select id,attempt_count from ${s}.claim_due_grant_messages(20,true)`);
  assert.deepEqual(delivery,{id:rows[0].id,attempt_count:1});
  assert.equal((await one(`select count(*)::int n from ${s}.claim_due_grant_messages(20,true)`)).n,0);
  await db.exec('rollback');
  assert.deepEqual(await queued(),[],'aborted transaction must not leave a notice');
  assert.equal(await one(`select claim_id from ${s}.event_ticket_claims where member_id=$1`,[ids.CCCC.id]),undefined);
  await accept('DDDD','CCCC');
  const once=await queued();
  await accept('DDDD','CCCC');
  assert.equal(once.length,1);
  assert.deepEqual(await queued(),once,'retry must retain the same outbox identity');
  await request('FFFF','EEEE');
  await db.exec(`alter table ${s}.scheduled_grant_messages add constraint fixture_queue_reject_new_recipient
   check (line_user_id <> '${ids.FFFF.line}')`);
  assert.deepEqual(await accept('EEEE','FFFF'),{status:'accepted'});
  assert.ok(await one(`select claim_id from ${s}.event_ticket_claims where member_id=$1`,[ids.FFFF.id]),'notification row error must not revoke the awarded coupon');
  await db.exec(`alter table ${s}.scheduled_grant_messages drop constraint fixture_queue_reject_new_recipient`);
  await accept('EEEE','FFFF');
  assert.deepEqual(await queued(),once,'a replay does not try to re-award or send an existing coupon');
  assert.equal((await one(`select count(*)::int n from ${s}.event_ticket_claims where member_id=$1`,[ids.FFFF.id])).n,1);
  const next=await h.approve('U'+'6'.repeat(32),'friend-coupon-notice-future');
  assert.ok((await one("select pg_get_functiondef($1::regprocedure) def",[next.runtime_schema+'.member_friend_accept(text,text)'])).def.includes('FRIEND-COUPON-'));
  assert.equal((await one("select has_function_privilege('authenticated',$1,'execute') value",[next.runtime_schema+'.member_friend_accept(text,text)'])).value,false);
  for(const role of ['anon','authenticated','service_role']) {
   assert.equal((await one("select has_function_privilege($1,$2,'execute') value",[role,next.runtime_schema+'.claim_due_grant_messages(integer,boolean)'])).value,role==='service_role');
  }
 }finally{await db.close();}
});
