// AC449. A disposable transaction exercise only. Never applied to product
// schemas. Real friendship RPC, ledgers and legacy claim RPCs, isolated reward journal and queue.
// No messaging worker, merchant API or notification connection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {membershipRewardFlexForDelivery}=require('../MemberWebsocket-dev/supabase/functions/scheduled-grant-messages/membership-reward.ts');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const setup=require('../MemberWebsocket-dev/tests/integration/business-runtime-fixture.cjs');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const migration=name=>readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',name),'utf8');

for(const testAccount of [true,false]) test(
  'AC449-10: first membership and friend grants survive retries and reversed re-add ('+
  (testAccount?'test account':'synthetic regular member')+')',async t=>{
  const {membershipRewardUpdate,membershipRewardOccurrence}=await import('../MemberWebsocket-dev/supabase/functions/_shared/membership-reward-policy.mjs');
  const {db,approve}=await setup(await disposable());
  t.after(()=>db.close());
  const administrator='U'+'4'.repeat(32);
  const shop=await approve(administrator,'membership-rewards');
  const schema=shop.runtime_schema;
  assert.match(schema,/^business_[a-f0-9]{32}$/);
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const tenant=await one('select id,status,expires_at,features from platform_private.tenants where runtime_schema=$1',[schema]);
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(migration('20261205162100_event_ticket_type_issuance.sql').split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
  await db.exec(migration('20261205164554_member_friend_accept_rewards.sql'));
  await db.exec(migration('20261211055200_friend_coupon_line_notice.sql'));
  // Install the current three-argument claim path without the unrelated
  // member360 admin grants. Only the disposable tenant has a queue here.
  const claimMigration=migration('20261213111500_merchant_member360_direct_awards.sql');
  const claimFrom=claimMigration.indexOf('CREATE FUNCTION platform_private.install_direct_event_award_notice_claim(');
  const claimTo=claimMigration.indexOf('DO $rollout$',claimFrom);
  assert.ok(claimFrom>=0 && claimTo>claimFrom);
  await db.exec(claimMigration.slice(claimFrom,claimTo));
  await db.query('select platform_private.install_direct_event_award_notice_claim($1)',[schema]);

  const terms=await one(`insert into ${schema}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
    values('qa449-v1','Synthetic terms','Isolated only','active',now(),$1,$1) returning id`,[administrator]);
  const member=async letter=>{
    const pending=await one(`insert into ${schema}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
      values ($1,$2,$3,'active','pending',$4) returning id`,
      ['U'+letter.repeat(32),letter.toUpperCase().repeat(4),letter.toUpperCase()+'000000001',testAccount]);
    const activate=()=>one(`update ${schema}.members set membership_status='active' where id=$1
      returning id,status,membership_status,is_test_account,line_user_id,member_code`,[pending.id]);
    if(!testAccount)await assert.rejects(activate(),/TERMS_CONSENT_REQUIRED/);
    await db.query(`insert into ${schema}.membership_consents(member_id,terms_id) values($1,$2)`,[pending.id,terms.id]);
    return activate();
  };
  const a=await member('a'),b=await member('b');
  const scope={tenant,authorizedTenantId:tenant.id};
  const current={tenant,verifiedTenantId:tenant.id,previousStatus:'pending'};
  const points=await one(`insert into ${schema}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)
    values ('qa449','Synthetic','active','unlimited',$1,$1) returning *`,[administrator]);
  const join=membershipRewardUpdate({source:'membership_join',enabled:true,points:[{cardId:points.card_id,amount:2}]},
    {...scope,pointCard:{tenantId:tenant.id,row:points}});
  const friend=membershipRewardUpdate({source:'referral',enabled:true,serviceMinutes:30},scope);
  const request=async(actor,op,other)=>one(`select ${schema}.member_friend_action($1,$2,$3) result`,[actor.line_user_id,op,other.member_code]);
  const accept=async(actor,other)=>one(`select ${schema}.member_friend_accept($1,$2) result`,[actor.line_user_id,other.member_code]);
  const relation=()=>one(`select * from ${schema}.member_friendships where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)`,[a.id,b.id]);

  // Model one first-event claim across BOTH reward types. The individual
  // legacy unique constraints depend on card/recipient and are insufficient
  // if the merchant changes reward or the invite direction is reversed.
  await db.exec(`create table qa449_claims (shop uuid,event_key text,recipient uuid,receipt uuid unique default gen_random_uuid(),card_title text,
    primary key(shop,event_key));`);
  await db.exec(readFileSync(resolve(__dirname,'449-private-notices.sql'),'utf8'));
  async function apply(occurrence,policy,abort=false) {
    if(!policy.enabled || occurrence?.tenantId!==tenant.id || !occurrence.eventKey.startsWith(policy.source+':'))return false;
    return db.transaction(async tx=>{
      const receipt=(await tx.query('insert into qa449_claims(shop,event_key,recipient) values($1,$2,$3) on conflict do nothing returning receipt',
        [tenant.id,occurrence.eventKey,occurrence.recipientId])).rows[0];
      if(!receipt)return false;
      const requestId='MEMBERSHIP-REWARD-'+receipt.receipt;
      const recipient=(await tx.query(`select line_user_id,is_test_account from ${schema}.members
        where id=$1 and status='active' and membership_status='active' for share`,[occurrence.recipientId])).rows[0];
      assert.ok(recipient);
      if(policy.reward.points){
        const [{cardId,amount}]=policy.reward.points;
        const card=(await tx.query(`select id,title from ${schema}.point_cards where card_id=$1 and status='active'
           and expiry_mode='unlimited' for update`,[cardId])).rows[0];
        assert.ok(card);
        await tx.query('update qa449_claims set card_title=$1 where receipt=$2',[card.title,receipt.receipt]);
        await tx.query(`insert into ${schema}.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type)
          values(${schema}.new_public_id('PE'),$1,$2,$3,'Synthetic','qa449',$4,'grant')`,[occurrence.recipientId,card.id,amount,requestId]);
        await tx.query(`insert into ${schema}.point_balances(member_id,point_card_id,stamps,updated_at) values($1,$2,$3,now())
          on conflict(member_id,point_card_id) do update set stamps=${schema}.point_balances.stamps+excluded.stamps`,
          [occurrence.recipientId,card.id,amount]);
      } else {
        await tx.query(`insert into ${schema}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
          values(${schema}.new_public_id('SE'),$1,$2,'Synthetic','qa449',$3)`,[occurrence.recipientId,policy.reward.serviceMinutes,requestId]);
      }
      if(recipient.is_test_account===false){
        // Fail the transaction on a duplicate queue key. An ordinary replay
        // exits at the claim above, before any ledger or pending row changes.
        await tx.query(`insert into isolated_449.reward_notices(tenant_id,receipt,member_id,line_user_id)
          values($1,$2,$3,$4)`,[tenant.id,receipt.receipt,occurrence.recipientId,recipient.line_user_id]);
      }
      if(abort)throw Error('ROLLBACK_FIXTURE');
      return true;
    });
  }

  const queue=async()=>(await db.query(`select * from isolated_449.reward_notices order by request_id`)).rows;
  const firstJoin=membershipRewardOccurrence({...current,member:a,source:join.source,previouslyActive:false});
  const race=async(e,r)=>assert.equal((await Promise.all([apply(e,r),apply(e,r),apply(e,r)])).filter(Boolean).length,1);
  await assert.rejects(apply(firstJoin,join,true),/ROLLBACK_FIXTURE/);
  assert.deepEqual(await queue(),[]);
  await race(firstJoin,join);
  const afterJoin=await queue();
  assert.equal(afterJoin.length,testAccount?0:1);
  await request(a,'request',b);
  const friendshipEvent=async(requester,recipient,previouslyAccepted)=>membershipRewardOccurrence({...current,source:friend.source,
    member:recipient,requester,friendship:await relation(),previouslyAccepted});
  assert.equal(await friendshipEvent(a,b,false),null);
  await accept(b,a);
  const accepted=await friendshipEvent(a,b,false);
  await assert.rejects(apply(accepted,friend,true),/ROLLBACK_FIXTURE/);
  assert.deepEqual(await queue(),afterJoin);
  await race(accepted,friend);
  await request(a,'remove',b);
  await request(b,'request',a);
  await accept(a,b);
  assert.equal(await friendshipEvent(b,a,true),null);
  // Even if two stale readers lost the history flag and the reward was
  // edited, the ordered pair already owns the same claim in this tenant.
  const reversed=await friendshipEvent(b,a,false);
  assert.equal(reversed.eventKey,accepted.eventKey);
  assert.equal(await apply(reversed,{...join,source:friend.source}),false);
  assert.deepEqual((await db.query(`select member_id,stamps from ${schema}.point_balances where point_card_id=$1`,[points.id])).rows,
    [{member_id:a.id,stamps:2}]);
  assert.deepEqual((await db.query(`select member_id,minutes from ${schema}.service_time_entries where request_id like 'MEMBERSHIP-REWARD-%'`)).rows,
    [{member_id:a.id,minutes:30}]);
  assert.equal((await one("select count(*)::int n from qa449_claims")).n,2);
  const pending=await queue();
  assert.equal(pending.length,testAccount?0:2);
  if(testAccount)return;
  assert.ok(pending.every(job=>job.member_id===a.id && job.line_user_id===a.line_user_id && job.status==='pending'));
  assert.equal(new Set(pending.map(job=>job.request_id)).size,2);
  const legacy=async()=>{
    for(const args of ['20','20,true','20,true,true']){
      const jobs=(await db.query(`select * from ${schema}.claim_due_grant_messages(${args})`)).rows;
      assert.equal(jobs.length,0,'legacy claim must never receive a membership reward');
    }
  };
  await legacy();
  const claim=(shop=tenant.id)=>db.transaction(async tx=>(await tx.query(
    'select * from isolated_449.claim($1,1)',[shop])).rows);
  const finish=(job,state,shop=tenant.id)=>one('select isolated_449.finish($1,$2,$3,$4) ok',
    [shop,job.id,job.attempt_count,state]).then(r=>r.ok);
  await t.test('AC449-19 private notices cannot be claimed by legacy workers or another shop',async()=>{
    for(const role of ['anon','authenticated','service_role']){
      const rights=await one(`select has_schema_privilege($1,'isolated_449','usage') scope,
        has_table_privilege($1,'isolated_449.reward_notices','select,insert,update,delete') direct,
        has_function_privilege($1,'isolated_449.claim(uuid,integer)','execute') claim,
        has_function_privilege($1,'isolated_449.finish(uuid,uuid,integer,text)','execute') finish`,[role]);
      assert.deepEqual(rights,{scope:false,direct:false,claim:false,finish:false});
    }
    assert.deepEqual(await claim(crypto.randomUUID()),[]);
    assert.deepEqual(await queue(),pending);
    // Positive control. The old merchant RPC must still claim its own work.
    const control=await one(`insert into ${schema}.scheduled_grant_messages
      (schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,status,created_by)
      values($1,$2,$3,$4,now(),'Synthetic','pending',$5) returning id`,
      ['SGM-'+crypto.randomUUID().replaceAll('-',''),crypto.randomUUID(),a.id,a.line_user_id,administrator]);
    assert.deepEqual((await db.query(`select id from ${schema}.claim_due_grant_messages(20,true,true)`)).rows,[control]);
    await legacy();
    assert.deepEqual(await queue(),pending);
  });
  const claimRace=async()=>(await Promise.all([claim(),claim(),claim()])).flat();
  const render=async job=>{
    const grants=await db.query(`select c.shop tenant_id,c.recipient member_id,split_part(c.event_key,':',1) as source,
        $1::text request_id,c.card_title,p.amount points,s.minutes service_minutes
      from qa449_claims c
      left join ${schema}.point_entries p on p.member_id=c.recipient and p.request_id=$1 and p.entry_type='grant'
      left join ${schema}.service_time_entries s on s.member_id=c.recipient and s.request_id=$1
      where 'MEMBERSHIP-REWARD-'||c.receipt::text=$1 and c.shop=$2 and c.recipient=$3`,[job.request_id,tenant.id,job.member_id]);
    assert.equal(grants.rowCount,1);
    const member=await one(`select id,status,membership_status,line_user_id,is_test_account from ${schema}.members where id=$1`,[job.member_id]);
    return membershipRewardFlexForDelivery({tenant,job,grant:grants.rows[0],member});
  };
  await t.test('AC449-15: claim each once and render the original credit after a card rename',async()=>{
    await db.query(`update ${schema}.point_cards set title='Renamed' where id=$1`,[points.id]);
    const claims=await claimRace();
    assert.deepEqual(claims.map(j=>j.id).sort(),pending.map(j=>j.id).sort());
    assert.ok(claims.every(j=>j.attempt_count===1));
    const notices=await Promise.all(claims.map(render));
    assert.ok(notices.every(n=>n?.type==='flex'));
    assert.ok(notices.some(n=>/入會獎勵.*2 點.*Synthetic/.test(n.altText)));
    assert.ok(notices.some(n=>/好友邀請獎勵.*30 分鐘/.test(n.altText)));
    assert.deepEqual(await claim(),[]);
  });
  await t.test('AC449-16: timeout retains the same LINE retry key and a changed member binding suppresses delivery',async()=>{
    const [exhausted,retry]=pending;
    await db.query(`update isolated_449.reward_notices set updated_at=now()-interval '11 minutes',
      attempt_count=3 where id=$1`,[exhausted.id]);
    await db.query(`update isolated_449.reward_notices set updated_at=now()-interval '11 minutes' where id=$1`,[retry.id]);
    await legacy();
    assert.deepEqual(await claim(crypto.randomUUID()),[]);
    const claims=await claimRace();
    assert.equal(claims.length,1);
    const [again]=claims;
    assert.equal(again.id,retry.id);
    assert.equal(again.request_id,retry.request_id);
    assert.equal(again.attempt_count,2);
    assert.equal((await render(again)).type,'flex');
    await db.query(`update ${schema}.members set line_user_id=$1 where id=$2`,['U'+'c'.repeat(32),a.id]);
    assert.equal(await render(again),null);
    assert.equal(await finish({...again,attempt_count:1},'sent'),false);
    assert.equal(await finish(again,'sent',crypto.randomUUID()),false);
    assert.equal(await finish(again,'unsupported'),false);
    assert.equal(await finish(again,'cancelled'),true);
    assert.equal(await finish(again,'sent'),false);
    await legacy();
    const final=await queue();
    assert.equal(final.length,2);
    assert.equal(final.find(j=>j.id===exhausted.id).status,'failed');
    assert.deepEqual(await claim(),[]);
  });
});
