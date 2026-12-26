// AC449. A disposable transaction exercise only. Never applied to product
// schemas. Real friendship RPC and existing ledgers, synthetic reward journal.
// No messaging worker, LINE payload, merchant API or notification connection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const setup=require('../MemberWebsocket-dev/tests/integration/business-runtime-fixture.cjs');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const migration=name=>readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',name),'utf8');

test('AC449-10: first membership and friend grants survive retries without granting again on reversed re-add',async t=>{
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
  const member=async(letter)=>one(`insert into ${schema}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values ($1,$2,$3,'active','active',true) returning id,status,membership_status,is_test_account,line_user_id,member_code`,
    ['U'+letter.repeat(32),letter.toUpperCase().repeat(4),letter.toUpperCase()+'000000001']);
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
  await db.exec(`create table qa449_claims (shop uuid,event_key text,recipient uuid,receipt uuid default gen_random_uuid(),
    primary key(shop,event_key));`);
  async function apply(occurrence,policy,abort=false) {
    if(!policy.enabled || occurrence?.tenantId!==tenant.id || !occurrence.eventKey.startsWith(policy.source+':'))return false;
    return db.transaction(async tx=>{
      const receipt=(await tx.query('insert into qa449_claims(shop,event_key,recipient) values($1,$2,$3) on conflict do nothing returning receipt',
        [tenant.id,occurrence.eventKey,occurrence.recipientId])).rows[0];
      if(!receipt)return false;
      const requestId='QA449-'+receipt.receipt;
      if(policy.reward.points){
        const [{cardId,amount}]=policy.reward.points;
        const card=(await tx.query(`select id from ${schema}.point_cards where card_id=$1 and status='active'
           and expiry_mode='unlimited' for update`,[cardId])).rows[0];
        assert.ok(card);
        await tx.query(`insert into ${schema}.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type)
          values(${schema}.new_public_id('PE'),$1,$2,$3,'Synthetic','qa449',$4,'grant')`,[occurrence.recipientId,card.id,amount,requestId]);
        await tx.query(`insert into ${schema}.point_balances(member_id,point_card_id,stamps,updated_at) values($1,$2,$3,now())
          on conflict(member_id,point_card_id) do update set stamps=${schema}.point_balances.stamps+excluded.stamps`,
          [occurrence.recipientId,card.id,amount]);
      } else {
        await tx.query(`insert into ${schema}.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
          values(${schema}.new_public_id('SE'),$1,$2,'Synthetic','qa449',$3)`,[occurrence.recipientId,policy.reward.serviceMinutes,requestId]);
      }
      if(abort)throw Error('ROLLBACK_FIXTURE');
      return true;
    });
  }

  const firstJoin=membershipRewardOccurrence({...current,member:a,source:join.source,previouslyActive:false});
  const race=async(e,r)=>assert.equal((await Promise.all([apply(e,r),apply(e,r),apply(e,r)])).filter(Boolean).length,1);
  await assert.rejects(apply(firstJoin,join,true),/ROLLBACK_FIXTURE/);
  await race(firstJoin,join);
  await request(a,'request',b);
  const friendshipEvent=async(requester,recipient,previouslyAccepted)=>membershipRewardOccurrence({...current,source:friend.source,
    member:recipient,requester,friendship:await relation(),previouslyAccepted});
  assert.equal(await friendshipEvent(a,b,false),null);
  await accept(b,a);
  const accepted=await friendshipEvent(a,b,false);
  await assert.rejects(apply(accepted,friend,true),/ROLLBACK_FIXTURE/);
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
  assert.deepEqual((await db.query(`select member_id,minutes from ${schema}.service_time_entries where request_id like 'QA449-%'`)).rows,
    [{member_id:a.id,minutes:30}]);
  assert.equal((await one("select count(*)::int n from qa449_claims")).n,2);
  assert.equal((await one(`select count(*)::int n from ${schema}.scheduled_grant_messages`)).n,0);
});
