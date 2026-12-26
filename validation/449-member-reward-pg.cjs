// AC449. A disposable transaction exercise only. Never applied to product
// schemas. Real friendship RPC, ledgers and legacy claim RPCs, isolated reward journal and queue.
// No messaging worker, merchant API or notification connection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {membershipRewardFlexForDelivery}=require('../MemberWebsocket-dev/supabase/functions/scheduled-grant-messages/membership-reward.ts');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const history=require('./449-history.cjs');
const setup=require('../MemberWebsocket-dev/tests/integration/business-runtime-fixture.cjs');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const migration=name=>readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',name),'utf8');

async function fixtures(t,testAccount,count=1){
  const {membershipRewardUpdate,membershipRewardOccurrence}=await import('../MemberWebsocket-dev/supabase/functions/_shared/membership-reward-policy.mjs');
  const {db,approve}=await setup(await disposable());
  t.after(()=>db.close());
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const stores=[];
  for(let i=0;i<count;i++){
    const administrator='U'+String(i+4).repeat(32);
    const {runtime_schema:schema}=await approve(administrator,'membership-rewards-'+i);
    assert.match(schema,/^business_[a-f0-9]{32}$/);
    stores.push({administrator,schema});
  }
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(migration('20261205162100_event_ticket_type_issuance.sql').split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
  await db.exec(migration('20261205164554_member_friend_accept_rewards.sql'));
  await db.exec(migration('20261211055200_friend_coupon_line_notice.sql'));
  // Install the current three-argument claim path without the unrelated
  // member360 admin grants. Only disposable tenants have queues here.
  const claimMigration=migration('20261213111500_merchant_member360_direct_awards.sql');
  const claimFrom=claimMigration.indexOf('CREATE FUNCTION platform_private.install_direct_event_award_notice_claim(');
  const claimTo=claimMigration.indexOf('DO $rollout$',claimFrom);
  assert.ok(claimFrom>=0 && claimTo>claimFrom);
  await db.exec(claimMigration.slice(claimFrom,claimTo));
  // Model one first-event claim across BOTH reward types. The individual
  // legacy unique constraints depend on card/recipient and are insufficient
  // if the merchant changes reward or the invite direction is reversed.
  await db.exec(`create table qa449_claims (shop uuid,event_key text,recipient uuid,receipt uuid unique default gen_random_uuid(),card_title text,
    primary key(shop,event_key));`);
  await db.exec(readFileSync(resolve(__dirname,'449-private-notices.sql'),'utf8'));
  await db.exec(readFileSync(resolve(__dirname,'449-first-events.sql'),'utf8'));
  for(const store of stores){
    const {administrator,schema}=store;
    const tenant=await one('select id,status,expires_at,features from platform_private.tenants where runtime_schema=$1',[schema]);
    await db.query('select platform_private.install_direct_event_award_notice_claim($1)',[schema]);

    const terms=await one(`insert into ${schema}.membership_terms(version,title,body,status,required,effective_at,activated_at,created_by,updated_by)
      values('qa449-v1','Synthetic terms','Isolated only','active',true,now()-interval '1 day',now(),$1,$1) returning id`,[administrator]);
    const h=history(db,tenant,schema,terms,testAccount);
    const scope={tenant,authorizedTenantId:tenant.id};
    const points=await one(`insert into ${schema}.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)
      values ('qa449','Synthetic','active','unlimited',$1,$1) returning *`,[administrator]);
    const join=membershipRewardUpdate({source:'membership_join',enabled:true,points:[{cardId:points.card_id,amount:2}]},
      {...scope,pointCard:{tenantId:tenant.id,row:points}});
    const friend=membershipRewardUpdate({source:'referral',enabled:true,serviceMinutes:30},scope);
    async function apply(tx,event,policy,abort=false) {
      const occurrence=membershipRewardOccurrence(event);
      if(!policy.enabled || occurrence?.tenantId!==tenant.id || !occurrence.eventKey.startsWith(policy.source+':'))return false;
      // A copied object or receipt from a previous transaction is insufficient.
      const receipt=(await tx.query(`insert into qa449_claims(shop,event_key,recipient)
        select tenant_id,event_key,recipient_id from isolated_449.first_events
        where tenant_id=$1 and event_key=$2 and recipient_id=$3 and audit_id=$4 and eligible
          and phase='closed' and transition_xid=pg_current_xact_id()
        on conflict do nothing returning receipt`,
        [tenant.id,occurrence.eventKey,occurrence.recipientId,event.firstProof.auditId])).rows[0];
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
    }

    Object.assign(store,{db,one,h,tenant,points,join,friend,apply});
  }
  return stores;
}

for(const testAccount of [true,false]) test(
  'AC449-10: first membership and friend grants survive retries and reversed re-add ('+
  (testAccount?'test account':'synthetic regular member')+')',async t=>{
  const {membershipRewardOccurrence}=await import('../MemberWebsocket-dev/supabase/functions/_shared/membership-reward-policy.mjs');
  const [{db,one,h,schema,tenant,administrator,points,join,friend,apply}]=await fixtures(t,testAccount);
  await h.watch();
  const b=await h.pending('b');
  assert.equal(await h.activate(db,b),true,'no enabled policy while the second member joins');
  await h.enable(join);
  await h.enable(friend);
  const a=await h.pending('a');
  if(!testAccount)await assert.rejects(db.query(`update ${schema}.members set membership_status='active' where id=$1`,[a.id]),
    /TERMS_CONSENT_REQUIRED/);

  const queue=async()=>(await db.query(`select * from isolated_449.reward_notices order by request_id`)).rows;
  const admit=(abort=false,legacy=false)=>db.transaction(async tx=>{
    const event=await h.transition(tx,a,null,legacy);
    if(abort)assert.equal(event.firstProof?.action,'MEMBERSHIP_JOIN_CONSENT');
    return apply(tx,event,join,abort);
  });
  const approveFriend=(abort=false)=>db.transaction(async tx=>{
    const event=await h.transition(tx,b,a);
    if(abort)assert.equal(event.firstProof?.action,'FRIEND_ACCEPT');
    return apply(tx,event,friend,abort);
  });
  const race=async fn=>assert.equal((await Promise.all([fn(),fn(false,true),fn()])).filter(Boolean).length,1);
  await assert.rejects(admit(true),/ROLLBACK_FIXTURE/);
  assert.deepEqual(await queue(),[]);
  assert.equal((await h.member(db,a.id)).membership_status,'pending');
  await race(admit);
  assert.equal(await admit(),false);
  const afterJoin=await queue();
  assert.equal(afterJoin.length,testAccount?0:1);
  await h.request(a,'request',b);
  assert.equal((await h.pair(db,a,b)).status,'pending');
  await assert.rejects(approveFriend(true),/ROLLBACK_FIXTURE/);
  assert.deepEqual(await queue(),afterJoin);
  assert.equal((await h.pair(db,a,b)).status,'pending');
  await race(approveFriend);
  assert.equal(await approveFriend(),false);
  await h.request(a,'remove',b);
  await h.request(b,'request',a);
  await db.transaction(async tx=>{
    const reversed=await h.transition(tx,a,b);
    assert.equal(reversed.firstProof,null);
    assert.equal(membershipRewardOccurrence({...reversed,previouslyAccepted:false}),null);
    assert.equal(await apply(tx,reversed,{...join,source:friend.source}),false);
  });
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

test('AC449-20: first-event records survive cutover, reactivation, binding changes and merchant boundaries',async t=>{
  const [left,right]=await fixtures(t,false,2);
  const {db,one}=left;
  const reward=(shop,actor,requester=null)=>db.transaction(async tx=>{
    const event=await shop.h.transition(tx,actor,requester);
    return shop.apply(tx,event,requester?shop.friend:shop.join);
  });
  const enable=async shop=>{
    await shop.h.enable(shop.join);
    await shop.h.enable(shop.friend);
  };
  const record=async(shop,member,other=null)=>one(`select * from isolated_449.first_events
    where tenant_id=$1 and event_key=$2`,[shop.tenant.id,
    other?'referral:'+ [member.id,other.id].sort().join(':'):'membership_join:'+member.id]);
  const reset=async(shop,m)=>db.query(`update ${shop.schema}.members set membership_status='pending' where id=$1`,[m.id]);
  const rebind=async(shop,m,letter)=>one(`update ${shop.schema}.members set line_user_id=$2
    where id=$1 returning *`,[m.id,'U'+letter.repeat(32)]);
  const counts=async shop=>one(`select
    (select count(*)::int from qa449_claims where shop=$1) claims,
    (select count(*)::int from isolated_449.reward_notices where tenant_id=$1) notices,
    (select count(*)::int from ${shop.schema}.point_entries where created_by='qa449') entries,
    (select count(*)::int from ${shop.schema}.service_time_entries where created_by='qa449') times`,[shop.tenant.id]);

  // Build an old accepted then removed pair, an old pending pair, a pending
  // admission, and active members before starting observation in this shop.
  const d=await left.h.pending('d'),e=await left.h.pending('e'),f=await left.h.pending('f'),g=await left.h.pending('9');
  for(const m of [d,e,f])assert.equal(await left.h.activate(db,m),true);
  await left.h.request(d,'request',e);
  await left.h.accept(db,e,d);
  await left.h.request(d,'remove',e);
  await left.h.request(e,'request',f);
  const rebound=await rebind(left,e,'8');
  assert.equal((await one(`select count(*)::int n from ${left.schema}.audit_logs
    where action='FRIEND_ACCEPT' and actor_line_user_id=$1 and target_id=$2`,
    [rebound.line_user_id,d.id])).n,0,'the current LINE identity misses the old acceptance');
  await left.h.watch();
  await right.h.watch();
  await enable(left);
  await enable(right);
  for(const role of ['anon','authenticated','service_role']){
    const rights=await one(`select has_table_privilege($1,'isolated_449.first_events','select,insert,update,delete') direct,
      has_function_privilege($1,'isolated_449.watch(uuid)','execute') install`,[role]);
    assert.deepEqual(rights,{direct:false,install:false});
  }

  await t.test('AC449-21: old pending or removed relationships, old pending signup and reactivation are not new',async()=>{
    const legacy=await record(left,d,rebound);
    assert.equal(legacy.phase,'legacy');
    await left.h.request(rebound,'request',d);
    assert.equal(await reward(left,d,rebound),false);
    assert.deepEqual(await record(left,d,rebound),legacy);
    assert.equal(await reward(left,f,rebound),false);
    assert.equal(await reward(left,g),false);
    const oldJoined=(await left.h.member(db,d.id)).joined_at;
    await reset(left,d);
    assert.equal(await reward(left,d),false);
    assert.equal((await left.h.member(db,d.id)).joined_at,oldJoined);
    // When both identities predate observation, no relationship row alone
    // does not demonstrate that they have never been friends.
    await left.h.request(d,'request',f);
    assert.equal(await reward(left,f,d),false);
    assert.deepEqual(await counts(left),{claims:0,notices:0,entries:0,times:0});
  });

  // Deliberately reuse both UUIDs and LINE-shaped identities across shops.
  const a=await left.h.pending('a'),b=await left.h.pending('b');
  const otherA=await right.h.pending('a',a.id),otherB=await right.h.pending('b',b.id);
  await t.test('AC449-22: distinct member and pair claims remain independent, even across identical shop-local IDs',async()=>{
    for(const [shop,first,second] of [[left,a,b],[right,otherA,otherB]]){
      assert.equal(await reward(shop,first),true);
      assert.equal(await reward(shop,second),true);
      assert.equal(await reward(shop,first),false);
      await shop.h.request(first,'request',second);
      assert.equal(await reward(shop,second,first),true);
      assert.deepEqual(await counts(shop),{claims:3,notices:3,entries:2,times:1});
    }
    const before=await record(left,a,b);
    const changed=await rebind(left,b,'7');
    await reset(left,changed);
    assert.equal(await reward(left,changed),false);
    await left.h.request(changed,'remove',a);
    await left.h.request(changed,'request',a);
    assert.equal(await reward(left,a,changed),false);
    assert.deepEqual(await record(left,a,b),before);
    await left.h.request(a,'request',d);
    assert.equal(await reward(left,d,a),true,'a different verified pair is independent');
    assert.deepEqual(await counts(left),{claims:4,notices:4,entries:2,times:2});
    assert.deepEqual(await counts(right),{claims:3,notices:3,entries:2,times:1});
  });

  await t.test('AC449-23: disabled grants and an unclaimed committed proof cannot be backfilled',async()=>{
    const before=await counts(left);
    const c=await left.h.pending('c');
    for(const policy of [left.join,left.friend])await left.h.enable({...policy,enabled:false});
    assert.equal(await reward(left,c),false);
    await left.h.request(a,'request',c);
    assert.equal(await reward(left,c,a),false);
    const original=await record(left,c,a);
    assert.equal(original.eligible,false);
    assert.ok(original.audit_id);
    await enable(left);
    await reset(left,c);
    assert.equal(await reward(left,c),false);
    await left.h.request(c,'remove',a);
    await left.h.request(c,'request',a);
    assert.equal(await reward(left,a,c),false);
    assert.deepEqual(await record(left,c,a),original);
    const newcomer=await left.h.pending('6');
    const stale=await db.transaction(tx=>left.h.transition(tx,newcomer));
    assert.ok(stale.firstProof?.auditId);
    assert.equal(await db.transaction(tx=>left.apply(tx,stale,left.join)),false);
    assert.equal(await reward(left,newcomer),false);
    assert.deepEqual(await counts(left),before);
  });

  await t.test('AC449-24: a fabricated audit id or an activation without the canonical audit authorizes no claim',async()=>{
    const before=await counts(left);
    const imported=await left.h.pending('5');
    // Model an old import that did have terms on file, but did not produce
    // a member's canonical successful signup audit. Never change an audit.
    await db.transaction(async tx=>{
      await tx.query(`insert into ${left.schema}.membership_consents(member_id,terms_id)
        select $1,id from ${left.schema}.membership_terms where version='qa449-v1'`,[imported.id]);
      await tx.query(`update ${left.schema}.members set membership_status='active',joined_at=now() where id=$1`,[imported.id]);
      const event={source:left.join.source,tenant:left.tenant,verifiedTenantId:left.tenant.id,
        member:await left.h.member(tx,imported.id),previousStatus:'pending',previouslyActive:false};
      assert.equal(await left.apply(tx,event,left.join),false);
      const fake={tenantId:left.tenant.id,eventKey:'membership_join:'+imported.id,recipientId:imported.id,
        action:'MEMBERSHIP_JOIN_CONSENT',auditId:'AUD-'+crypto.randomUUID()};
      assert.equal(await left.apply(tx,{...event,firstProof:fake},left.join),false);
    });
    assert.equal((await record(left,imported)).audit_id,null);
    await reset(left,imported);
    assert.equal(await reward(left,imported),false);
    await left.h.request(imported,'request',d);
    assert.equal(await reward(left,d,imported),false,'neither identity has a trustworthy post-cutover admission');
    assert.deepEqual(await counts(left),before);

    const fresh=await left.h.pending('3');
    await db.transaction(async tx=>{
      const event=await left.h.transition(tx,fresh);
      assert.ok(event.firstProof?.auditId);
      const fake={...event.firstProof,auditId:'AUD-'+crypto.randomUUID()};
      assert.equal(await left.apply(tx,{...event,firstProof:fake},left.join),false);
      assert.equal(await right.apply(tx,event,right.join),false);
      assert.equal(await left.apply(tx,event,left.join),true);
      assert.equal(await left.apply(tx,event,left.join),false);
    });
    assert.deepEqual(await counts(left),{claims:before.claims+1,notices:before.notices+1,entries:before.entries+1,times:before.times});
  });
});
