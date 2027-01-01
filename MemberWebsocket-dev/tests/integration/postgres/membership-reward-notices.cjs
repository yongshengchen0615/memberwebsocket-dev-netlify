const {test}=require('node:test');
const assert=require('node:assert/strict');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const {store,line,sql,gate,prepareStores,installStoreRpcs}=require('../fixtures/membership-reward-store.cjs');
const target='20261229173146_membership_reward_notice_leases';
const notices='platform_private.membership_reward_notices',epochs='platform_private.membership_reward_dispatch_epochs';
const claim='platform_claim_membership_reward_notices',read='platform_read_membership_reward_notice',finish='platform_finish_membership_reward_notice';

test('AC449 PG17 private notice isolation, dispatch epochs, immutable retry keys and live receipts',async t=>{
 const h=await fixture(await database()),{db}=h;
 try{
  await prepareStores(h);
  const a=await store(h,1);
  await installStoreRpcs(h);
  await db.exec(sql('20261229173144_membership_reward_first_events'));
  await db.exec(sql('20261229173145_membership_reward_awards'));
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
  await db.exec(sql('20270101161000_tenant_access_window'));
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
   assert.equal(await complete(j,'sent',b),null);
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
   assert.equal(await complete(j,'sent'),'sent');
   assert.equal(await complete(j,'retry'),null);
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
   for(const j of others)assert.equal(await complete(j,'cancelled'),'cancelled');
   const initial=await state(retry);
   await db.query(`update ${notices} set lease_until=now()-interval '1 second' where receipt=$1`,[lost.receipt]);
   assert.equal(await verify(lost),null);
   assert.equal(await complete(lost,'sent'),null);
   assert.equal(await complete(retry,'retry'),'retry');
   assert.deepEqual(await take(),[]);
   assert.equal((await state(lost)).status,'uncertain');
   const due=j=>db.query(`update ${notices} set scheduled_for=now()-interval '1 second' where receipt=$1`,[j.receipt]);
   await due(retry);
   const [second]=await take();
   assert.deepEqual(second,{...retry,attempt:2});
   assert.equal(await complete(retry,'sent'),null);
   assert.equal(await verify(retry),null);
   assert.equal(await complete(second,'retry'),'retry');
   await due(second);
   const [third]=await take();
   assert.deepEqual(third,{...retry,attempt:3});
   assert.deepEqual((await state(third)).retry_until,initial.retry_until);
   assert.equal(await complete(third,'retry'),'uncertain');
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
   assert.equal(await complete(j,'cancelled'),'cancelled');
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
   assert.equal(await complete(j,'retry'),'retry');
   assert.deepEqual(await take(),[]);
   await issue(a,15);
   const [current]=await take();
   await db.query(`update ${notices} set retry_until=now()+interval '2 seconds' where receipt=$1`,[current.receipt]);
   assert.equal(await verify(current),null);
   assert.equal(await complete(current,'retry'),'uncertain');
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
   assert.equal(await complete(j,'cancelled',b),'cancelled');
  });
  await t.test('AC-006 a live tenant must retain the same 12-second dispatch margin as its lease',async()=>{
   await issue(a,20);
   const [j]=await take();
   const prior=(await one('select expires_at from platform_private.tenants where id=$1',[a.id])).expires_at;
   await db.query("update platform_private.tenants set expires_at=clock_timestamp()+interval '8 seconds' where id=$1",[a.id]);
   try{
    assert.equal(await verify(j),null);
    // The batch's earlier tenant context had no expiry. A newly shortened
    // deadline must survive transit, without changing the original retry key.
    const cached=await one('select id,status,features,credentials_configured,line_config from platform_private.tenants where id=$1',[a.id]);
    const {expires_at}=await one(`update platform_private.tenants set expires_at=clock_timestamp()+interval '30 seconds'
      where id=$1 returning expires_at`,[a.id]);
    const details=await verify(j);
    const expires=new Date(expires_at).getTime();
    const {deliverMembershipReward}=await import('../../../supabase/functions/_shared/membership-reward-delivery.ts');
    for(const remaining of [13000,11000,-2000]){
     const calls=[];
     const result=await deliverMembershipReward(j,{
      readCurrent:async()=>({...details,tenant:{...cached,active_feature:'membership',
       credentials:{channelAccessToken:'synthetic-tenant-fixture'}}}),
      now:()=>expires-remaining,
      fetchImpl:async(_url,init)=>{
       calls.push(new Headers(init.headers).get('x-line-retry-key'));
       return new Response(null,{status:200,headers:{'x-line-request-id':crypto.randomUUID()}});
      }
     });
     assert.deepEqual(calls,remaining>12000?[j.receipt]:[]);
     assert.equal(result,remaining>12000?'sent':'cancelled');
    }
    assert.equal(Date.parse(details.leaseUntil),expires);
    assert.ok(Date.parse(details.retryUntil)>expires);
   }finally{
    await db.query('update platform_private.tenants set expires_at=$2 where id=$1',[a.id,prior]);
   }
   assert.equal((await verify(j)).job.id,j.receipt);
   assert.equal(await complete(j,'failed'),'failed');
  });
  await t.test('AC-007 a retry with 60 seconds left reports the committed uncertainty and cannot be finished twice',async()=>{
   await issue(a,21);
   const [j]=await take();
   await db.query(`update ${notices} set retry_until=clock_timestamp()+interval '60 seconds' where tenant_id=$1 and receipt=$2`,
    [a.id,j.receipt]);
   assert.equal((await verify(j)).job.id,j.receipt);
   const before=await state(j);
   const result=await complete(j,'retry');
   const after=await state(j);
   assert.equal(after.status,'uncertain');
   assert.equal(result,after.status);
   assert.equal(after.scheduled_for,before.scheduled_for);
   assert.equal(after.retry_until,before.retry_until);
   assert.equal(after.lease_until,null);
   assert.equal(await complete(j,'sent'),null);
   assert.deepEqual(await state(j),after);
   await issue(a,22);
   const [next]=await take();
   const untouched=await state(next);
   for(const attempt of [null,0,2,4])assert.equal(await complete({...next,attempt},'sent'),null);
   for(const result of [null,'pending','bogus'])assert.equal(await complete(next,result),null);
   assert.deepEqual(await state(next),untouched);
   assert.equal(await complete(next,'uncertain'),'uncertain');
  });
  await t.test('AC-008 a blocked finish checks the lease and retry cutoff after acquiring the notice row',async()=>{
   const locker=await db.connect(),finisher=await db.connect();
   await finisher.query('set role service_role');
   const race=async(j,result,change)=>{
    await locker.query('begin');
    let waiting;
    try{
     await locker.query(`select 1 from ${notices} where tenant_id=$1 and receipt=$2 for update`,[a.id,j.receipt]);
     waiting=finisher.query(`select public.${finish}($1,$2,$3,$4) r`,[a.id,j.receipt,j.attempt,result]);
     const deadline=Date.now()+5000;
     while(!(await one('select $2::int=any(pg_blocking_pids($1::int)) blocked',[finisher.processID,locker.processID])).blocked){
      assert.ok(Date.now()<deadline,'finish did not wait on the authoritative lease');
     }
     // Change the deadline only once PG confirms the other transaction is
     // blocked. This crosses the old clock sample without sleeping.
     await locker.query(`update ${notices} set ${change} where tenant_id=$1 and receipt=$2`,[a.id,j.receipt]);
     await locker.query('commit');
     return (await waiting).rows[0].r;
    }finally{
     await locker.query('rollback');
     await waiting?.catch(()=>{});
    }
   };
   try{
    await issue(a,23);await issue(a,24);
    const [late,short]=await take();
    const stale=await race(late,'sent','lease_until=clock_timestamp()');
    const retry=await race(short,'retry',"retry_until=clock_timestamp()+interval '72 seconds'");
    assert.equal((await state(late)).status,'sending','late receipt cannot write a sent outcome');
    assert.equal(stale,null);
    assert.equal((await state(short)).status,'uncertain');
    assert.equal(retry,'uncertain');
    assert.deepEqual(await take(),[]);
    assert.equal((await state(late)).status,'uncertain');
   }finally{await finisher.query('reset role');}
  });
  await t.test('AC-009 an old pending backlog does not enter the active epoch index range',async t=>{
   await publish(a);
   const historical=line(700);
   await db.query(`with receipts as (
     insert into platform_private.membership_reward_receipts(tenant_id,source,settings_version,member_id,entry_id,service_minutes)
      select $1,'membership_join',1,gen_random_uuid(),gen_random_uuid(),10 from generate_series(1,4096)
      returning tenant_id,receipt
    ) insert into ${notices}(tenant_id,receipt,line_user_id,channel_id,scheduled_for)
      select tenant_id,receipt,$2,'1234567890',now()-interval '1 day' from receipts`,[a.id,historical]);
   await publish(a);
   const member=await issue(a,25);
   const {epoch}=await one(`select epoch from ${epochs} where tenant_id=$1`,[a.id]);
   await db.exec(`analyze ${notices}`);
   const explained=await one(`explain(analyze,format json) select j.receipt from ${notices} j
     where j.tenant_id=$1 and j.epoch_id=$2 and j.status='pending' and j.scheduled_for<=now()
       and j.retry_until>now()+interval '12 seconds' and j.attempt_count<3
     order by j.scheduled_for,j.receipt limit 4 for update skip locked`,[a.id,epoch]);
   const plan=explained['QUERY PLAN'][0].Plan;
   const nodes=node=>[node,...(node.Plans||[]).flatMap(nodes)];
   const scan=nodes(plan).find(node=>node['Index Name']==='membership_reward_notices_ready');
   t.diagnostic('epoch scan rows removed '+(scan?.['Rows Removed by Filter']??'no ready index')+' / 4096');
   assert.match(scan?.['Index Cond']||'',/epoch_id/);
   assert.equal(scan['Rows Removed by Filter']||0,0);
   const [j]=await take();
   assert.equal(j.memberId,member.id);
   assert.equal(await complete(j,'sent'),'sent');
   assert.equal((await one(`select count(*)::int n from ${notices} where tenant_id=$1 and line_user_id=$2
    and status='pending' and attempt_count=0`,[a.id,historical])).n,4096);
  });
  await t.test('AC-010 the private worker counts actual PG finishes after rate limiting and a lost response',async()=>{
   const {dispatchMembershipRewardNotices}=await import('../../../supabase/functions/_shared/membership-reward-worker.ts');
   const selected=[await issue(a,26),await issue(a,27)];
   const rows=(await db.query(`update ${notices} set retry_until=clock_timestamp()+interval '60 seconds'
    where tenant_id=$1 and line_user_id in ($2,$3) and status='pending' returning receipt`,
    [a.id,...selected.map(m=>m.line_user_id)])).rows;
   assert.equal(rows.length,2);
   const attempts=[],replies=[],requested=[];
   // Use the real service_role RPCs. The only simulated transport is the
   // provider response, never a database result or a live LINE call.
   const client={async rpc(name,input){
    assert.ok(!Object.hasOwn(input,'p_tenant_id'));
    if(name===claim)return {data:await run(name,[a.id,input.p_limit])};
    const binding=[a.id,input.p_receipt,input.p_attempt];
    if(name===read)return {data:await run(name,binding)};
    assert.equal(name,finish);
    requested.push(input.p_result);
    const data=await run(name,[...binding,input.p_result]);
    replies.push(data);
    return {data};
   }};
   const tenant=await one('select id,status,features,credentials_configured,line_config from platform_private.tenants where id=$1',[a.id]);
   let current=tenant;
   const totals=await dispatchMembershipRewardNotices(client,{
    context:()=>current,
    withBusinessModule:async(feature,execute)=>{
     current={...tenant,active_feature:feature,credentials:{channelAccessToken:'synthetic-tenant-fixture'}};
     try{return await execute();}finally{current=tenant;}
    },
    fetchImpl:async(_url,init)=>{
     attempts.push(new Headers(init.headers).get('x-line-retry-key'));
     if(attempts.length===1)return new Response(null,{status:429});
     throw Error('synthetic response lost');
    },
   });
   assert.deepEqual(new Set(attempts),new Set(rows.map(r=>r.receipt)));
   assert.equal(attempts.length,2);
   assert.deepEqual(requested,['retry','retry']);
   assert.deepEqual(replies,['uncertain','uncertain']);
   assert.deepEqual(totals,{claimed:2,sent:0,failed:0,retry:0,cancelled:0,uncertain:2,claimErrors:0,finishErrors:0});
   for(const row of rows)assert.equal((await state({tenantId:a.id,receipt:row.receipt})).status,'uncertain');
  });
  await t.test('AC-011 a ledger wait cannot return evidence revoked while the reader was blocked',async t=>{
   const locker=await db.connect(),reader=await db.connect();
   await reader.query('set role service_role');
   const race=async(shop,n,change,restore)=>{
    const member=await issue(shop,n);
    const [j]=await take(shop);
    assert.equal(j.memberId,member.id);
    const args=[shop.id,j.receipt,j.attempt];
    const before=await verify(j,shop);
    assert.equal(before.job.status,'sending');
    let waiting;
    await locker.query('begin');
    try{
     const ledger=shop===a?'service_time_entries':'point_entries';
     await locker.query('lock table '+shop.s+'.'+ledger+' in access exclusive mode');
     waiting=reader.query('select public.'+read+'($1,$2,$3) r',args);
     const deadline=Date.now()+5000;
     while(!(await one('select $2::int=any(pg_blocking_pids($1::int)) blocked',[reader.processID,locker.processID])).blocked){
      assert.ok(Date.now()<deadline,'read did not wait on the credited ledger');
     }
     // The concurrent change commits BEFORE the ledger reader is released.
     if(change)await change(j);
     await locker.query('commit');
     const during=(await waiting).rows[0].r;
     const after=await verify(j,shop);
     assert.deepEqual(after,change?null:before);
     assert.deepEqual(during,after,'a blocked read must see the committed revocation');
    }finally{
     await locker.query('rollback');
     await waiting?.catch(()=>{});
     if(restore)await restore();
     await complete(j,'cancelled',shop);
    }
   };
   const feature=(shop,name,on)=>db.query('update platform_private.tenants set features=jsonb_set(features,array[$2::text],to_jsonb($3::boolean)) where id=$1',[shop.id,name,on]);
   const channel=id=>db.query("update platform_private.tenants set line_config=jsonb_set(line_config,'{messagingChannelId}',to_jsonb($2::text)) where id=$1",[a.id,id]);
   const {expires_at}=await one('select expires_at from platform_private.tenants where id=$1',[a.id]);
   try{
    await t.test('unchanged evidence survives the wait',()=>race(a,30));
    await t.test('rotated epoch',()=>race(a,31,()=>publish(a)));
    await t.test('disabled membership',()=>race(a,32,()=>feature(a,'membership',false),()=>feature(a,'membership',true)));
    await t.test('shortened tenant expiry',()=>race(a,33,
     ()=>db.query("update platform_private.tenants set expires_at=clock_timestamp()+interval '5 seconds' where id=$1",[a.id]),
     ()=>db.query('update platform_private.tenants set expires_at=$2 where id=$1',[a.id,expires_at])));
    await t.test('AC-493 moving the start into the future stops a blocked sender',()=>race(a,44,
     ()=>db.query("update platform_private.tenants set starts_at=clock_timestamp()+interval '1 hour', expiry_mode='unlimited',expires_at=null where id=$1",[a.id]),
     ()=>db.query('update platform_private.tenants set starts_at=null,expiry_mode=null,expires_at=$2 where id=$1',[a.id,expires_at])));
    await t.test('completed attempt',()=>race(a,34,async j=>assert.equal(await complete(j,'cancelled'),'cancelled')));
    await t.test('disabled recipient',()=>race(a,35,j=>db.query(`update ${a.s}.members set status='disabled' where id=$1`,[j.memberId])));
    await t.test('changed official channel',()=>race(a,36,()=>channel('2345678901'),()=>channel('1234567890')));
    await t.test('revoked points feature',()=>race(b,37,()=>feature(b,'points',false),()=>feature(b,'points',true)));
    await t.test('new attempt number',()=>race(a,38,j=>db.query(`update ${notices} set attempt_count=2 where tenant_id=$1 and receipt=$2`,[a.id,j.receipt])));
    await t.test('shortened retry window',()=>race(a,39,j=>db.query(`update ${notices} set retry_until=clock_timestamp()+interval '5 seconds'
     where tenant_id=$1 and receipt=$2`,[a.id,j.receipt])));
    await t.test('changed receipt',()=>race(a,40,j=>db.query('update platform_private.membership_reward_receipts set service_minutes=11 where tenant_id=$1 and receipt=$2',[a.id,j.receipt])));
    await t.test('closed fulfillment gate',()=>race(a,41,()=>configure(false),()=>configure(true)));
   }finally{await reader.query('reset role');}
  });
  await t.test('AC-012 a transaction-scoped snapshot cannot prove a live authorization',async()=>{
   await issue(a,42);
   const [j]=await take();
   const modes=['read committed','read uncommitted','repeatable read','serializable'];
   const proofs=await Promise.all(modes.map(mode=>db.transaction(async tx=>{
    await tx.exec('set transaction isolation level '+mode);
    await tx.exec('set local role service_role');
    return (await tx.query('select public.'+read+'($1,$2,$3) r',[a.id,j.receipt,j.attempt])).rows[0].r;
   })));
   assert.equal(proofs[0].job.id,j.receipt);
   assert.deepEqual(proofs[1],proofs[0]);
   assert.deepEqual(proofs.slice(2),[null,null]);
   assert.equal(await complete(j,'cancelled'),'cancelled');
  });
  await t.test('AC-013 same-epoch pending work is outside both expired deadline scans',async t=>{
   await publish(a);
   const {epoch}=await one(`select epoch from ${epochs} where tenant_id=$1`,[a.id]);
   await db.query(`with receipts as (
     insert into platform_private.membership_reward_receipts(tenant_id,source,settings_version,member_id,entry_id,service_minutes)
      select $1,'membership_join',1,gen_random_uuid(),gen_random_uuid(),10 from generate_series(1,16384)
      returning tenant_id,receipt
    ) insert into ${notices}(tenant_id,receipt,line_user_id,channel_id,scheduled_for)
      select tenant_id,receipt,$2,'1234567890',now()-interval '1 hour' from receipts`,[a.id,line(800)]);
   // Explain the full UPDATE as well as both deadline ranges. A hash join
   // over the target table can still read every job despite indexed CTEs.
   const cleanup=sql(target).match(/WITH expired AS \([\s\S]*?;/)[0]
    .replaceAll('p_tenant_id','$1').replaceAll('active_epoch','$2').replaceAll('at_time','now()');
   const explain=async()=>{
    await db.exec(`analyze ${notices}`);
    await db.exec('begin');
    try{
     const plan=(await one('explain(analyze,buffers,format json) '+cleanup,[a.id,epoch]))['QUERY PLAN'][0].Plan;
     const nodes=node=>[node,...(node.Plans||[]).flatMap(nodes)];
     const all=nodes(plan);
     const scans=all.filter(n=>n['Relation Name']==='membership_reward_notices'&&n['Node Type'].includes('Scan'));
     const visits=scans.reduce((total,n)=>total+n['Actual Rows']*n['Actual Loops'],0);
     const removed=scans.reduce((total,n)=>total+(n['Rows Removed by Filter']||0),0);
     t.diagnostic(`cleanup rows visited ${visits}, removed ${removed} / 16384, shared blocks ${plan['Shared Hit Blocks']}`);
     assert.equal(removed,0);
     assert.ok(visits<=40,'at most 20 locked rows and 20 update targets');
     assert.ok(!scans.some(n=>n['Node Type'].includes('Seq Scan')));
     for(const deadline of ['lease_until','retry_until']){
      const condition=all.find(n=>n['Index Cond']?.includes(deadline))?.['Index Cond']||'';
      assert.match(condition,/tenant_id/);
      assert.match(condition,/epoch_id/);
     }
     return (await one(`select count(*)::int n from ${notices}
       where tenant_id=$1 and epoch_id=$2 and status in ('cancelled','uncertain')`,[a.id,epoch])).n;
    }finally{await db.exec('rollback');}
   };
   assert.equal(await explain(),0);
   const changed=(await db.query(`with batch as (
     select receipt,row_number() over(order by receipt) as n from ${notices}
      where tenant_id=$1 and epoch_id=$2 order by receipt limit 26
    ) update ${notices} j set
      status=case when n<=3 then 'sending' else 'pending' end,
      attempt_count=case when n<=3 then 1 when n=4 then 3 else 0 end,
      lease_until=case when n=1 then now()+interval '5 minutes' when n=2 then now() end,
      retry_until=case when n>=5 then now()+interval '5 seconds' else retry_until end
     from batch where j.tenant_id=$1 and j.receipt=batch.receipt returning j.receipt,n::int`,[a.id,epoch])).rows;
   assert.equal(changed.length,26);
   assert.equal(await explain(),20);
   const counts=()=>one(`select count(*) filter(where status='cancelled')::int cancelled,
     count(*) filter(where status='uncertain')::int uncertain from ${notices} where tenant_id=$1 and epoch_id=$2`,[a.id,epoch]);
   const selected=await take();
   assert.equal(selected.length,4);
   assert.ok(selected.every(j=>!changed.some(r=>r.receipt===j.receipt)));
   assert.deepEqual(await counts(),{cancelled:17,uncertain:3});
   assert.equal((await take()).length,4);
   assert.deepEqual(await counts(),{cancelled:22,uncertain:3});
   assert.equal((await state({tenantId:a.id,receipt:changed.find(r=>r.n===1).receipt})).status,'sending');
  });
  await t.test('AC-014 an expired FIFO prefix cannot hide or delay live claims in the same epoch',async t=>{
   await publish(a);
   const {epoch}=await one(`select epoch from ${epochs} where tenant_id=$1`,[a.id]);
   const seed=(user,offset)=>db.query(`with receipts as (
     insert into platform_private.membership_reward_receipts(tenant_id,source,settings_version,member_id,entry_id,service_minutes)
      select $1,'membership_join',1,gen_random_uuid(),gen_random_uuid(),10 from generate_series(1,16384)
      returning tenant_id,receipt
    ) insert into ${notices}(tenant_id,receipt,line_user_id,channel_id,scheduled_for,retry_until,attempt_count)
      select tenant_id,receipt,$2,'1234567890',now()+$3::interval,now()+$3::interval+interval '23 hours',
       (row_number() over ()%3)::smallint from receipts`,[a.id,user,offset]);
   const expired=line(810);
   await seed(expired,'-24 hours');
   // Run the full claim statements in sequence, including the normal
   // 20-row cleanup, update targets and receipt join. Roll back after EXPLAIN.
   const migration=sql(target);
   const bind=q=>q.replaceAll('p_tenant_id','$1').replaceAll('active_epoch','$2').replaceAll('at_time','now()');
   const cleanup=bind(migration.match(/WITH expired AS \([\s\S]*?;/)[0]);
   const ready=bind(migration.match(/WITH ready AS \([\s\S]*?;/)[0]).replaceAll('p_limit','4').replace('INTO claims','');
   const explain=async(expected)=>{
    await db.exec(`analyze ${notices}; analyze platform_private.membership_reward_receipts`);
    await db.exec('begin');
    try{
     await db.exec("set local time zone 'America/New_York'");
     assert.equal((await db.query(cleanup,[a.id,epoch])).rowCount,20);
     const plan=(await one('explain(analyze,buffers,format json) '+ready,[a.id,epoch]))['QUERY PLAN'][0].Plan;
     const nodes=node=>[node,...(node.Plans||[]).flatMap(nodes)];
     const scans=nodes(plan).filter(n=>n['Relation Name']&&n['Node Type'].includes('Scan'));
     const visits=scans.reduce((sum,n)=>sum+n['Actual Rows']*n['Actual Loops'],0);
     const removed=scans.reduce((sum,n)=>sum+(n['Rows Removed by Filter']||0),0);
     t.diagnostic(`ready after 20 expired: visited ${visits}, removed ${removed} / 16384, shared blocks ${plan['Shared Hit Blocks']}`);
     assert.equal(removed,0);
     assert.ok(!scans.some(n=>n['Node Type'].includes('Seq Scan')));
     assert.ok(visits<=expected*3,'only selected notices, update targets and receipts should be visited');
     const {n}=await one(`select count(*)::int n from ${notices} where tenant_id=$1 and epoch_id=$2 and status='sending'`,[a.id,epoch]);
     assert.equal(n,expected);
    }finally{await db.exec('rollback');}
   };
   await explain(0);
   // Exercise the recent range before adding older exceptions that have
   // priority and might consume the entire claim budget on their own.
   await seed(line(811),'-15 minutes');
   await explain(4);
   // A long wait alone cannot expire a live receipt. Include earlier and
   // later old jobs, the 23-hour boundary, a future retry and recent work.
   const live=[];
   for(const [i,hours] of [-27,-26,-25,-24,-23,-4,-3,-2,-1,1].entries()){
    const m=await issue(a,50+i);
    const row=await one(`update ${notices} set scheduled_for=now()+$3::int*interval '1 hour',retry_until=now()+interval '2 hours'
     where tenant_id=$1 and line_user_id=$2 and epoch_id=$4 returning receipt`,[a.id,m.line_user_id,hours,epoch]);
    live.push(row.receipt);
   }
   const future=live.pop();
   await explain(4);
   const [left,right]=await Promise.all([take(),take()]);
   assert.equal(left.length,4);
   assert.equal(right.length,4);
   const jobs=[...left,...right];
   assert.deepEqual(new Set(jobs.map(j=>j.receipt)),new Set(live.slice(0,8)));
   for(const batch of [left,right]){
    const order=batch.map(j=>live.indexOf(j.receipt));
    assert.deepEqual(order,[...order].sort((a,b)=>a-b));
   }
   assert.equal((await verify(jobs.find(j=>j.receipt===live[0]))).job.id,live[0]);
   const latest=await take(a,1);
   assert.deepEqual(latest.map(j=>j.receipt),live.slice(8));
   assert.equal((await state({tenantId:a.id,receipt:future})).status,'pending');
   const counts=await one(`select count(*) filter(where status='pending')::int pending,
     count(*) filter(where status='sending')::int sending,
     count(*) filter(where (attempt_count=0 and status='cancelled') or (attempt_count>0 and status='uncertain'))::int closed
     from ${notices} where tenant_id=$1 and epoch_id=$2 and line_user_id=$3`,[a.id,epoch,expired]);
   assert.deepEqual(counts,{pending:16384-60,sending:0,closed:60});
  });
  assert.deepEqual(await legacy(),old);
  const {epoch_id,...unchanged}=await one(`select * from ${notices} where receipt=$1`,[history.receipt]);
  assert.equal(epoch_id,null);
  assert.deepEqual(unchanged,history);
 }finally{await db.close();}
});
