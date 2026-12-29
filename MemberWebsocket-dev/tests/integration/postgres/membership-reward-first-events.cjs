const {test}=require('node:test');
const assert=require('node:assert/strict');
const {store,line,key,sql,first,hook,gate,prepareStores,installStoreRpcs}=require('../fixtures/membership-reward-store.cjs');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const target='20261229150400_membership_reward_first_events';

test('AC449 PG17 same-transaction membership and friendship evidence',async t=>{
 const h=await fixture(await database()),{db}=h;
 try{
  await prepareStores(h);
  const shop=await store(h,1);
  await installStoreRpcs(h);
  const {id,s,pending,join,action,accept,proof,one}=shop;
  const a=await pending(1),b=await pending(2),c=await pending(3),old=await pending(4);
  for(const m of [a,b,c])assert.equal(await join(m),true);
  await action(a,'request',b);
  await accept(b,a);
  await action(a,'remove',b);
  await action(b,'request',c);
  await shop.settings();
  const unchanged=async()=> (await db.query(`select p.oid,p.proacl,p.prosecdef,pg_get_functiondef(p.oid) src
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public',$1) and p.proname in
    ('accept_membership_terms','accept_membership_terms_api','member_friend_action','member_friend_accept',
     'bind_member_referral','claim_due_grant_messages','issue_membership_join_ticket') order by p.oid`,[s])).rows;
  const before=await unchanged();
  const {migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const migration=sql(target);
  const deploy=migrationSQL({migrations:[{version:target.slice(0,14),filename:target+'.sql',sql:migration,
    checksum:require('node:crypto').createHash('sha256').update(migration).digest('hex')}]},'a'.repeat(40));
  // Identical synthetic profile, term and activation RPC on both sides
  // of rollout. Roll back each sample and exclude the first five warmups.
  const measure=()=>db.transaction(async tx=>{
   const ms=[];
   await tx.exec('set local role service_role');
   for(let i=0;i<45;i++){
    await tx.exec('savepoint trial');
    await tx.query(`insert into ${s}.members(line_user_id,member_code,membership_status,status,is_test_account)
     values($1,'BENCH','pending','active',false)`,[line(310)]);
    const query=await tx.query(`explain(analyze,format json) select ${s}.accept_membership_terms_api($1)`,
     [{lineUserId:line(310),termsId:shop.terms,termsVersion:'fixture-v1',accepted:true,birthday:'1990-01-01',
       phone:'+886912345678',surname:'林',salutation:'mr'}]);
    await tx.exec('rollback to savepoint trial;release savepoint trial');
    if(i>=5)ms.push(query.rows[0]['QUERY PLAN'][0]['Execution Time']);
   }
   ms.sort((x,y)=>x-y);
   return {p50:ms[19],p95:ms[37]};
  });
  const previous=await measure();
  await db.exec(deploy);
  await db.exec(deploy);
  const current=await measure();
  t.diagnostic('PG17 member activation execution ms, 40 samples each '+JSON.stringify({previous,current}));
  const member=await pending(5);
  const count=async()=> (await one('select count(*)::int n from platform_private.fixture_receipts')).n;
  const configure=enabled=>db.exec(`create or replace function ${gate}() returns boolean language sql stable
     set search_path='' as $$select ${enabled?'true':'false'}$$`);
  await t.test('AC-001 deployed with closed gate, no historical import or public helper access',async()=>{
   assert.ok(before.length>=10);
   assert.deepEqual(await unchanged(),before);
   assert.equal((await one(`select ${gate}() enabled`)).enabled,false);
   assert.equal((await one(`select count(*)::int n from ${first}`)).n,1);
   assert.equal((await proof(member)).phase,'pending');
   assert.equal(await join(member),true);
   const evidence=await proof(member);
   assert.equal(evidence.phase,'closed');
   assert.equal(evidence.eligible,false);
   assert.ok(evidence.audit_id);
   for(const role of ['anon','authenticated','service_role']){
    const permissions=await one(`select has_table_privilege($1,'${first}','SELECT,INSERT,UPDATE,DELETE') events,
     has_function_privilege($1,'${hook}(uuid,text,text)','EXECUTE') apply,
     has_function_privilege($1,'${gate}()','EXECUTE') gate,
     has_function_privilege($1,'platform_private.install_membership_reward_first_events(uuid,text)','EXECUTE') install`,[role]);
    assert.deepEqual(permissions,{events:false,apply:false,gate:false,install:false});
   }
   await assert.rejects(db.query("select platform_private.install_membership_reward_first_events($1,'public')",[id]),/PLATFORM_INVALID_BUSINESS_SCHEMA/);
   await db.query('select platform_private.install_membership_reward_first_events($1,$2)',[id,s]);
  });
  // Record hook invocations only in this disposable database. No account
  // balance, claim, ticket, reward outbox or legacy scheduled job is written.
  await db.exec(`create table platform_private.fixture_receipts(tenant_id uuid,event_key text,audit_id text,primary key(tenant_id,event_key));
   create or replace function ${hook}(p_tenant_id uuid,p_event_key text,p_audit_id text)
    returns void language plpgsql set search_path='' as $test$
    begin
     insert into platform_private.fixture_receipts
      select e.tenant_id,e.event_key,e.audit_id from ${first} e
       join platform_private.membership_reward_settings r on r.tenant_id=e.tenant_id and r.source=e.source
       where e.tenant_id=p_tenant_id and e.event_key=p_event_key and e.audit_id=p_audit_id
         and e.transition_xid=pg_current_xact_id() and e.eligible and e.phase='closed'
         and e.settings_version=r.version and r.enabled;
     if not found then raise exception 'UNPROVEN_FIXTURE_EVENT';end if;
    end $test$`);
  await configure(true);
  await t.test('AC-002 old pending, previous acceptance and re-consent cannot reopen history',async()=>{
   assert.equal(await join(old),true);
   assert.equal(await proof(old),undefined);
   assert.equal(await join(member),false);
   await action(b,'request',a);
   await accept(a,b);
   await accept(c,b);
   assert.equal(await proof(a,b),undefined);
   assert.equal(await proof(b,c),undefined);
   assert.equal(await count(),0);
  });
  await t.test('AC-003 two existing members form a first new pair; reverse re-add, rebind and retry never repeat it',async()=>{
   await action(a,'request',c);
   assert.equal((await proof(a,c)).phase,'pending');
   await assert.rejects(accept(a,c),/FRIEND_ACCEPT_DENIED/);
   await accept(c,a);
   const original=await proof(a,c);
   assert.equal(original.phase,'closed');
   assert.equal(original.actor_id,c.id);
   assert.equal(original.recipient_id,a.id);
   assert.equal(original.is_test_account,false);
   assert.equal(original.settings_version,1);
   assert.equal(original.eligible,true);
   const audit=await one(`select actor_line_user_id,target_id,action from ${s}.audit_logs where audit_id=$1`,[original.audit_id]);
   assert.deepEqual(audit,{actor_line_user_id:c.line_user_id,target_id:a.id,action:'FRIEND_ACCEPT'});
   await accept(c,a);
   await action(c,'remove',a);
   const rebound=await one(`update ${s}.members set line_user_id=$1 where id=$2 returning *`,[line(900),c.id]);
   await action(rebound,'request',a);
   await accept(a,rebound);
   assert.deepEqual(await proof(a,rebound),original);
   assert.equal(await count(),1);
  });
  await t.test('AC-004 new activation through both RPCs, old reactivation and retry',async()=>{
   for(const [n,legacy] of [[6,true],[7,false]]){
    const m=await pending(n);
    await assert.rejects(join(m,false,shop.terms,'wrong'),/TERMS_VERSION_STALE/);
    assert.equal((await proof(m)).phase,'pending');
    assert.equal(await join(m,legacy),true);
    const ev=await proof(m);
    assert.equal(ev.eligible,true);
    assert.equal(ev.source,'membership_join');
    assert.equal(ev.actor_id,m.id);
    assert.equal(ev.recipient_id,m.id);
    assert.equal(ev.origin_id,m.id);
    assert.equal(await join(m,!legacy),false);
    await db.query(`update ${s}.members set membership_status='pending' where id=$1`,[m.id]);
    assert.equal(await join(m),true);
    assert.deepEqual(await proof(m),ev);
   }
   assert.equal(await count(),3);
  });
  await t.test('AC-005 disabled settings consume both opportunities and re-enabling does not catch up',async()=>{
   await shop.settings(false);
   const m=await pending(8);
   await join(m);
   await action(a,'request',m);
   await accept(m,a);
   await shop.settings();
   await join(m);
   await action(a,'remove',m);
   await action(m,'request',a);
   await accept(a,m);
   for(const ev of [await proof(m),await proof(a,m)]){
    assert.equal(ev.phase,'closed');
    assert.equal(ev.eligible,false);
   }
   assert.equal(await count(),3);
  });
  await t.test('AC-006 test-only accounts need real consent, cannot pair with regular members',async()=>{
   const m=await pending(9,undefined,true),n=await pending(10,undefined,true);
   await join(m);
   const local=(await one(`insert into ${s}.membership_terms
    (version,title,body,status,required,effective_at,activated_at,created_by,updated_by,scope,e2e_member_id)
    values('test-v2','QA','Only QA','active',true,now()-interval '1 day',now(),'system','system','e2e',$1) returning id`,[n.id])).id;
   await join(n,false,local,'test-v2');
   await assert.rejects(action(a,'request',m),/FRIEND_NOT_FOUND/);
   await action(m,'request',n);
   await accept(n,m);
   for(const ev of [await proof(m),await proof(n),await proof(m,n)]){
    assert.equal(ev.eligible,true);
    assert.equal(ev.is_test_account,true);
   }
   assert.equal(await count(),6);
  });
  await t.test('AC-007 new tenant, same UUIDs; proof never depends on the separate coupon switch',async()=>{
   const next=await store(h,2);
   await next.settings();
   await db.query(`update platform_private.tenants set features=features||'{"events":false}'::jsonb where id=$1`,[next.id]);
   const firstShop=await proof(a,c);
   const left=await next.pending(1,a.id),right=await next.pending(3,c.id);
   for(const m of [left,right])assert.equal(await next.join(m),true);
   await next.action(right,'request',left);
   await next.accept(left,right);
   const otherShop=await next.proof(left,right);
   assert.equal(otherShop.eligible,true);
   assert.equal(otherShop.tenant_id,next.id);
   assert.equal(otherShop.event_key,firstShop.event_key);
   assert.notEqual(otherShop.audit_id,firstShop.audit_id);
   assert.equal(otherShop.recipient_id,c.id);
   assert.deepEqual(await proof(a,c),firstShop);
   await assert.rejects(db.query('select platform_private.install_membership_reward_first_events($1,$2)',[id,next.s]),/PLATFORM_INVALID_BUSINESS_SCHEMA/);
   assert.equal((await next.one(`select count(*)::int n from ${next.s}.scheduled_grant_messages`)).n,0);
  });
  await t.test('AC-008 missing or late audit, test fixture active at creation and disabled merchant cannot qualify',async()=>{
   const base=await count();
   const imported=await pending(11,undefined,true);
   await db.query(`update ${s}.members set membership_status='active',joined_at=now() where id=$1`,[imported.id]);
   const unproven=await proof(imported);
   assert.equal(unproven.phase,'observed');
   assert.equal(unproven.eligible,false);
   await db.query(`insert into ${s}.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
      values('late',$1,'member','MEMBERSHIP_JOIN_CONSENT','member',$2,'success',$3)`,
    [imported.line_user_id,imported.id,{termsId:shop.terms,version:'fixture-v1',scope:'production'}]);
   assert.deepEqual(await proof(imported),unproven);
   const reusable=await one(`insert into ${s}.members(line_user_id,member_code,membership_status,status,is_test_account)
     values($1,'LEGACY','active','active',true) returning id`,[line(12)]);
   assert.equal(await proof(reusable),undefined);
   const disabled=await pending(13);
   await db.query(`update platform_private.tenants set features=features||'{"membership":false}'::jsonb where id=$1`,[id]);
   assert.equal(await join(disabled),true);
   await db.query(`update platform_private.tenants set features=features||'{"membership":true}'::jsonb where id=$1`,[id]);
   assert.equal(await join(disabled),false);
   assert.equal((await proof(disabled)).eligible,false);
   assert.equal(await count(),base);
  });
  await t.test('AC-009 friendship rollback recovers the pending pair, concurrent accepts yield one proof',async()=>{
   const base=await count();
   await action(member,'request',b);
   const initial=await proof(member,b);
   assert.equal(initial.phase,'pending');
   await assert.rejects(db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query(`select ${s}.member_friend_accept($1,$2)`,[b.line_user_id,member.member_code]);
    await tx.exec('reset role');
    const ev=(await tx.query(`select eligible,transition_xid=pg_current_xact_id() same from ${first}
     where tenant_id=$1 and event_key=$2`,[id,key(b,member)])).rows[0];
    assert.deepEqual(ev,{eligible:true,same:true});
    throw Error('ROLLBACK_AFTER_PROOF');
   }),/ROLLBACK_AFTER_PROOF/);
   assert.deepEqual(await proof(member,b),initial);
   assert.equal(await count(),base);
   const results=await Promise.all([1,2,3].map(()=>accept(b,member)));
   assert.equal(results.filter(x=>x.alreadyApplied===true).length,2);
   assert.equal((await proof(b,member)).recipient_id,member.id);
   assert.equal(await count(),base+1);
  });
  await t.test('AC-010 failed admission rolls back; parallel API and legacy retries cannot grant twice',async()=>{
   const m=await pending(14);
   const base=await count();
   await assert.rejects(db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query(`select ${s}.accept_membership_terms($1,$2,'fixture-v1',true,'1990-01-01','+886912345678','林','mr')`,
      [m.line_user_id,shop.terms]);
    throw Error('ROLLBACK_ADMISSION');
   }),/ROLLBACK_ADMISSION/);
   assert.equal((await proof(m)).phase,'pending');
   assert.equal(await count(),base);
   const results=await Promise.all([join(m),join(m,true)]);
   assert.deepEqual(results.sort(),[false,true]);
   assert.equal((await proof(m)).settings_version,3);
   assert.equal(await count(),base+1);
  });
  await t.test('AC-011 cleanup on member deletion, no legacy work or award rows',async()=>{
   const disposable=await pending(15);
   assert.equal((await proof(disposable)).phase,'pending');
   await db.query(`delete from ${s}.members where id=$1`,[disposable.id]);
   assert.equal(await proof(disposable),undefined);
   for(const table of ['point_entries','service_time_entries','scheduled_grant_messages','notice_outbox']){
    assert.equal((await one(`select count(*)::int n from ${s}.${table}`)).n,0);
   }
   assert.deepEqual(await unchanged(),before);
  });
 }finally{await db.close();}
});
