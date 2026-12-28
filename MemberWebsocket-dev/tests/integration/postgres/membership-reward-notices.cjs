const {test}=require('node:test');
const assert=require('node:assert/strict');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const {store,line,sql,gate,prepareStores,installStoreRpcs}=require('../fixtures/membership-reward-store.cjs');
const target='20261228042000_membership_reward_notice_leases';
const notices='platform_private.membership_reward_notices',epochs='platform_private.membership_reward_dispatch_epochs';
const claim='platform_claim_membership_reward_notices',read='platform_read_membership_reward_notice',finish='platform_finish_membership_reward_notice';

test('AC449 PG17 private notice isolation, dispatch epochs, immutable retry keys and live receipts',async t=>{
 const h=await fixture(await database()),{db}=h;
 try{
  await prepareStores(h);
  const a=await store(h,1);
  await installStoreRpcs(h);
  await db.exec(sql('20261228040000_membership_reward_first_events'));
  await db.exec(sql('20261228041000_membership_reward_awards'));
  const b=await store(h,2);
  const {one}=a;
  const configure=on=>db.exec(`create or replace function ${gate}() returns boolean language sql stable
    set search_path='' as $$select ${on?'true':'false'}$$`);
  const issue=async(shop,n)=>{
   const m=await shop.pending(n);
   await shop.join(m);
   return m;
  };
  const publish=async shop=>db.query(`insert into ${epochs}(tenant_id) values($1)
   on conflict(tenant_id) do update set epoch=gen_random_uuid()`,[shop.id]);
  const run=(fn,args,role='service_role')=>db.transaction(async tx=>{
   await tx.exec('set local role '+role);
   return (await tx.query('select public.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') r',args)).rows[0].r;
  });
  const take=(shop=a,limit=4)=>run(claim,[shop.id,limit]);
  const verify=(j,shop=a)=>run(read,[shop.id,j.receipt,j.attempt]);
  const complete=(j,result,shop=a)=>run(finish,[shop.id,j.receipt,j.attempt,result]);
  const state=j=>one(`select * from ${notices} where tenant_id=$1 and receipt=$2`,[j.tenantId,j.receipt]);
  const legacy=async()=>Promise.all([a,b].map(async shop=>(await db.query(`select to_jsonb(m) r from ${shop.s}.scheduled_grant_messages m order by id`)).rows));
  for(const shop of [a,b]){
   await shop.settings();
   await db.query(`update platform_private.tenants set credentials_configured=true,
     line_config=line_config||'{"messagingChannelId":"1234567890"}',module_line='{}' where id=$1`,[shop.id]);
  }
  await configure(true);
  const first=await issue(a,1);
  const history=await one(`select * from ${notices} where tenant_id=$1`,[a.id]);
  assert.equal(history.status,'pending');
  for(const status of ['pending','sending']){
   await db.query(`insert into ${a.s}.scheduled_grant_messages
    (schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,status,created_by)
    values($1,$2,$3,$4,now()-interval '1 day','Synthetic',$5,$6)`,
    ['SGM-'+crypto.randomUUID().replaceAll('-',''),crypto.randomUUID(),first.id,first.line_user_id,status,line(501)]);
  }
  const old=await legacy();
  assert.equal(old[0].length,2);
  await db.exec(sql(target));
  assert.deepEqual(await take(),[]);
  await issue(a,2);
  await publish(a);
  assert.deepEqual(await take(),[]);
  await t.test('AC-001 past or disabled work stays separate, other shops and client roles cannot claim',async()=>{
   const m=await issue(a,3);
   await issue(b,3);
   await publish(b);
   assert.deepEqual(await take(b),[]);
   for(const role of ['anon','authenticated']){
    await assert.rejects(run(claim,[a.id,1],role),{code:'42501'});
    await assert.rejects(run(read,[a.id,history.receipt,1],role),{code:'42501'});
    await assert.rejects(run(finish,[a.id,history.receipt,1,'sent'],role),{code:'42501'});
   }
   for(const limit of [0,5,null])await assert.rejects(take(a,limit),/INVALID_MEMBERSHIP_REWARD_SCOPE/);
   const claims=await take();
   assert.equal(claims.length,1);
   const j=claims[0];
   assert.deepEqual(j,{tenantId:a.id,memberId:m.id,lineUserId:m.line_user_id,channelId:'1234567890',receipt:j.receipt,attempt:1});
   assert.notEqual(j.memberId,first.id);
   assert.equal(await verify(j,b),null);
   assert.equal(await complete(j,'sent',b),false);
   const details=await verify(j);
   assert.deepEqual(Object.keys(details).sort(),['channelId','grant','job','leaseUntil','member','retryUntil']);
   assert.equal(details.grant.service_minutes,10);
   assert.equal(details.grant.request_id,'MEMBERSHIP-REWARD-'+j.receipt);
   assert.equal(details.job.id,j.receipt);
   assert.equal(details.member.id,m.id);
   assert.equal(details.channelId,j.channelId);
   assert.equal(details.job.attempt_count,1);
   assert.ok(Date.parse(details.leaseUntil)>Date.now()+12000);
   assert.ok(Date.parse(details.retryUntil)>Date.now()+22*3600000);
   assert.equal(await complete(j,'sent'),true);
   assert.equal(await complete(j,'retry'),false);
   assert.equal(await verify(j),null);
   assert.equal((await state(j)).status,'sent');
  });
  await t.test('AC-002 two parallel workers, finite lease and immutable cutoff across bounded attempts',async()=>{
   for(let i=4;i<12;i++)await issue(a,i);
   const [x,y]=await Promise.all([take(),take()]);
   assert.equal(x.length,4);assert.equal(y.length,4);
   const [retry,lost,...others]=[...x,...y];
   assert.equal(new Set([...x,...y].map(j=>j.receipt)).size,8);
   assert.deepEqual(await take(),[]);
   for(const j of others)assert.equal(await complete(j,'cancelled'),true);
   const initial=await state(retry);
   await db.query(`update ${notices} set lease_until=now()-interval '1 second' where receipt=$1`,[lost.receipt]);
   assert.equal(await verify(lost),null);
   assert.equal(await complete(lost,'sent'),false);
   assert.equal(await complete(retry,'retry'),true);
   assert.deepEqual(await take(),[]);
   assert.equal((await state(lost)).status,'uncertain');
   const due=j=>db.query(`update ${notices} set scheduled_for=now()-interval '1 second' where receipt=$1`,[j.receipt]);
   await due(retry);
   const [second]=await take();
   assert.deepEqual(second,{...retry,attempt:2});
   assert.equal(await complete(retry,'sent'),false);
   assert.equal(await verify(retry),null);
   assert.equal(await complete(second,'retry'),true);
   await due(second);
   const [third]=await take();
   assert.deepEqual(third,{...retry,attempt:3});
   assert.deepEqual((await state(third)).retry_until,initial.retry_until);
   assert.equal(await complete(third,'retry'),true);
   assert.equal((await state(third)).status,'uncertain');
   assert.deepEqual(await take(),[]);
  });
  await t.test('AC-003 a changed recipient, channel, revoked account or mismatched ledger cannot produce a message',async()=>{
   const m=await issue(a,12);
   const [j]=await take();
   assert.equal((await verify(j)).member.line_user_id,m.line_user_id);
   await db.query(`update ${a.s}.members set line_user_id=$1 where id=$2`,[line(400),m.id]);
   assert.equal(await verify(j),null);
   await db.query(`update ${a.s}.members set line_user_id=$1,status='disabled' where id=$2`,[m.line_user_id,m.id]);
   assert.equal(await verify(j),null);
   await db.query(`update ${a.s}.members set status='active' where id=$1`,[m.id]);
   const changeChannel=id=>db.query(`update platform_private.tenants set line_config=jsonb_set(line_config,
    '{messagingChannelId}',to_jsonb($1::text)) where id=$2`,[id,a.id]);
   await changeChannel('2345678901');
   assert.equal(await verify(j),null);
   await changeChannel(j.channelId);
   assert.equal((await verify(j)).channelId,j.channelId);
   await db.query(`update ${a.s}.service_time_entries set minutes=11 where member_id=$1`,[m.id]);
   assert.equal(await verify(j),null);
   assert.equal(await complete(j,'cancelled'),true);
  });
  await t.test('AC-004 disarm, new epoch and cutoff cannot replay old work, including previously leased rows',async()=>{
   await issue(a,13);
   const [j]=await take();
   await configure(false);
   assert.equal(await verify(j),null);
   assert.deepEqual(await take(),[]);
   await configure(true);
   await issue(a,14);
   await publish(a);
   assert.equal(await verify(j),null);
   assert.equal(await complete(j,'retry'),true);
   assert.deepEqual(await take(),[]);
   await issue(a,15);
   const [current]=await take();
   await db.query(`update ${notices} set retry_until=now()+interval '2 seconds' where receipt=$1`,[current.receipt]);
   assert.equal(await verify(current),null);
   assert.equal(await complete(current,'retry'),true);
   assert.equal((await state(current)).status,'uncertain');
   const future=await issue(a,16);
   await db.query(`update ${notices} set scheduled_for=now()+interval '1 hour' where tenant_id=$1 and line_user_id=$2`,
     [a.id,future.line_user_id]);
   assert.deepEqual(await take(),[]);
  });
  await t.test('AC-005 points use their original card title, reward amount, entry and tenant feature',async()=>{
   const s=b.s;
   await db.exec(`insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
    values('CARD','First Card','active','test','test')`);
   await db.query(`update platform_private.membership_reward_settings set card_id='CARD',point_amount=3,
     service_minutes=null,version=version+1 where tenant_id=$1 and source='membership_join'`,[b.id]);
   const m=await issue(b,19);
   const [j]=await take(b);
   await db.exec(`update ${s}.point_cards set title='Renamed'`);
   await db.query('update platform_private.membership_reward_settings set point_amount=8 where tenant_id=$1 and card_id is not null',[b.id]);
   const info=await verify(j,b);
   assert.deepEqual(info.grant,{tenant_id:b.id,member_id:m.id,source:'membership_join',request_id:'MEMBERSHIP-REWARD-'+j.receipt,
     card_title:'First Card',points:3,service_minutes:null});
   const toggle=on=>db.query("update platform_private.tenants set features=jsonb_set(features,'{points}',to_jsonb($1::boolean)) where id=$2",[on,b.id]);
   await toggle(false);
   assert.equal(await verify(j,b),null);
   await toggle(true);
   await db.query(`update ${s}.point_entries set amount=4 where member_id=$1`,[m.id]);
   assert.equal(await verify(j,b),null);
   assert.equal(await complete(j,'cancelled',b),true);
  });
  assert.deepEqual(await legacy(),old);
  const {epoch_id,...unchanged}=await one(`select * from ${notices} where receipt=$1`,[history.receipt]);
  assert.equal(epoch_id,null);
  assert.deepEqual(unchanged,history);
 }finally{await db.close();}
});
