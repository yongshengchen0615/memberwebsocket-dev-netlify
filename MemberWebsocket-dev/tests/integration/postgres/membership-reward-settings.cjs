const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const {setup,features,root,owner,other}=require('../fixtures/merchant-applications.cjs');
const sql=name=>fs.readFileSync(path.join(__dirname,'../../../supabase/migrations',name+'.sql'),'utf8');
const target='20261229173143_membership_reward_settings';
const manager='platform_admin_membership_reward_settings';
const native='platform_root_native_membership_reward_settings';
const join='membership_join',friend='referral';
const active=features(['membership','points']);
const issued=new Date().toISOString(),session='a'.repeat(64);
const uuid=()=>crypto.randomUUID();
const empty={alreadyApplied:false,settings:[join,friend].map(source=>({source,enabled:false,version:0}))};
const point=(amount=1,cardId='CARD-A')=>({points:[{cardId,amount}]});
const minutes=(serviceMinutes=30)=>({serviceMinutes});
const change=(source,reward,expectedVersion=0,enabled=true)=>({
 requestId:uuid(),expectedVersion,setting:{source,enabled,...reward},
});

async function prepare(h,modules=active){
 const {db}=h;
 // Load the original control-plane checks. Avoid unrelated frontdesk and
 // notification migrations, with no mocks for authorization or tenant data.
 await db.exec(sql('20261024142522_merchant_explicit_context'));
 await db.exec(sql('20261202220000_merchant_admin_recipient_binding').split('create table if not exists platform_private.merchant_notification_login')[0]);
 await db.exec(sql('20261203175500_merchant_operator_admin_access').split('-- A validated server-side')[0]);
 await db.exec(sql('20261205162700_merchant_operator_action_grants').split('create or replace function public.platform_root_merchant_operators')[0]);
 await db.exec(sql('20261205162800_merchant_operator_action_platform_rpc').split('do $patch$')[0]);
 await db.exec(sql('20261211092000_merchant_owner_operation_grants'));
 await db.exec(sql('20261211094600_merchant_owner_central_permissions').split('do $patch$')[0]);
 await db.exec(sql('20261205163260_root_merchant_entry_read_only'));
 await db.exec(sql('20261205164000_root_merchant_settings_authority').split('-- Use the established narrow root summary')[0]);
 await db.exec(sql('20261205164210_root_native_workbench_authority'));
 await db.exec(sql('20261205164220_root_native_workbench_handoff'));
 await h.qualify(owner);
 const a=(await h.review(await h.submit(owner,'reward-a','Reward A'),'approved',modules)).tenant;
 const b=(await h.review(await h.submit(owner,'reward-b','Reward B'),'approved',modules)).tenant;
 await h.call('platform_root_merchant_workbench_handoff',[root,a.slug,issued,new Date(Date.now()+600000).toISOString(),'admin','b'.repeat(64)]);
 await h.call('platform_root_merchant_workbench_exchange',[a.slug,'admin','b'.repeat(64),session]);
 return {a,b};
}

test('AC449 PG17 membership reward settings, no fulfillment or dispatch',async t=>{
 const h=await setup({database:await database()});
 const {db}=h;
 const one=async(q,p)=>(await db.query(q,p)).rows[0];
 try{
  const {a,b}=await prepare(h);
  const s=a.runtime_schema;
  const admin=(input={},actor=owner,rev=null,tenant=a.id,at=issued,role='service_role')=>
   h.call(manager,[tenant,actor,at,rev,input],role);
  const workbench=(input={},slug=a.slug,hash=session,role='service_role')=>
   h.call(native,[slug,hash,input],role);
  const records=async()=>one(`select
    (select count(*)::int from platform_private.requests where operation in ('admin_membership_reward_settings','root_membership_reward_settings')) requests,
    (select count(*)::int from platform_private.audit_events where action='MEMBERSHIP_REWARD_SETTINGS_SAVED') audits`);
  const day="(clock_timestamp() at time zone 'Asia/Taipei')::date";
  for(const [scope,card] of [[s,'CARD-A'],[b.runtime_schema,'CARD-B']]){
   await db.query(`insert into ${scope}.point_cards(card_id,title,status,created_by,updated_by)
     values($1,$1,'active','system','system')`,[card]);
  }
  await db.exec(`insert into ${s}.point_cards(card_id,title,status,expiry_mode,expires_on,created_by,updated_by)
    values ('TODAY','Day','active','date',${day},'system','system'),('PAST','Past','active','date',${day}-1,'system','system'),
    ('DRAFT','Draft','draft','unlimited',null,'system','system'),('OLD','Old','archived','unlimited',null,'system','system')`);
  const untouched=()=>one('select '+['point_balances','point_entries','service_time_entries','service_grant_requests',
    'event_tickets','event_ticket_claims','scheduled_grant_messages','notice_outbox','friend_booking_rewards','point_cards']
    .flatMap((table)=>[s,b.runtime_schema].map((scope,i)=>
     `(select jsonb_agg(to_jsonb(r) order by to_jsonb(r)) from ${scope}.${table} r) as ${table}_${i}`)).join(','));
  const original=await untouched();
  const {migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const migration=sql(target);
  const plan={migrations:[{version:target.slice(0,14),filename:target+'.sql',sql:migration,
   checksum:require('node:crypto').createHash('sha256').update(migration).digest('hex')}]};
  const deploy=migrationSQL(plan,'a'.repeat(40));
  // Exercise the same legacy merchant lookup alongside the new operations.
  // The new settings have no previous RPC. Keep their measurements separate.
  const measure=async(query,params)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   const ms=[];
   for(let i=0;i<45;i++){
    await tx.exec('savepoint probe');
    const plan=await tx.query('explain(analyze,format json) select public.'+query,params);
    await tx.exec('rollback to savepoint probe;release savepoint probe');
    if(i>=5)ms.push(plan.rows[0]['QUERY PLAN'][0]['Execution Time']);
   }
   ms.sort((x,y)=>x-y);
   return {p50:ms[19],p95:ms[37]};
  });
  const legacy=()=>measure('platform_my_merchant_context($1,$2,$3)',[owner,a.slug,issued]);
  const before=await legacy();
  await db.exec(deploy);
  await db.exec(deploy);
  const after=await legacy();
  const timing=input=>measure(manager+'($1,$2,$3,$4,$5)',[a.id,owner,issued,null,input]);
  t.diagnostic('PG17 execution ms, 40 samples each '+JSON.stringify({
   before,after,read:await timing({}),save:await timing(change(join,point())),
  }));
  await t.test('AC-001 owners and native sessions see disabled defaults, only service role can call',async()=>{
   assert.deepEqual(await admin(),empty);
   assert.deepEqual(await workbench(),empty);
   assert.deepEqual(await admin({},owner,null,b.id),empty);
   assert.deepEqual(await records(),{requests:0,audits:0});
   assert.equal((await one('select count(*)::int n from platform_private.membership_reward_settings')).n,0);
   assert.equal((await one("select relrowsecurity ok from pg_class where oid='platform_private.membership_reward_settings'::regclass")).ok,true);
   for(const role of ['anon','authenticated','service_role']){
    const rights=await one(`select has_table_privilege($1,'platform_private.membership_reward_settings','SELECT,INSERT,UPDATE,DELETE') direct,
     has_function_privilege($1,'platform_private.apply_membership_reward_settings(platform_private.tenants,text,timestamptz,jsonb)','EXECUTE') internal`,[role]);
    assert.deepEqual(rights,{direct:false,internal:false});
    if(role!=='service_role'){
     await assert.rejects(admin({},owner,null,a.id,issued,role),/permission denied/);
     await assert.rejects(workbench({},a.slug,session,role),/permission denied/);
    }
   }
   await assert.rejects(workbench({},b.slug),/WORKBENCH_SESSION_INVALID/);
   await assert.rejects(workbench({},a.slug,'c'.repeat(64)),/WORKBENCH_SESSION_INVALID/);
   await assert.rejects(admin({},owner,1),/BUSINESS_FORBIDDEN/);
   await assert.rejects(admin({},other),/BUSINESS_FORBIDDEN/);
   await assert.rejects(admin({},owner,null,a.id,'infinity'),/ADMIN_REQUIRED/);
  });
  await t.test('AC-002 reject malformed, mixed, out-of-range or cross-tenant inputs with no side effects',async()=>{
   const valid=change(join,minutes());
   for(const input of [null,[],{...valid,tenantId:b.id},{...valid,requestId:'not-uuid'},{...valid,requestId:null},
    ...[null,-1,1.2,'0',2147483647].map(expectedVersion=>({...valid,expectedVersion})),
    ...[null,'membership','birthday'].map(source=>change(source,minutes())),change(friend,minutes(),0,'true'),
    ...[{},point(0),point(101),point('1'),point(1.2),point(1,null),point(1,'-'.repeat(121)),point(1,'//'),
      {points:[]},{points:null},{points:{}},{points:[null]},{points:[...point().points,...point().points]},
      {points:[{cardId:'CARD-A',amount:1,title:'invalid'}]},minutes(0),minutes(1441),minutes(0.5),minutes('1'),
      {...point(),...minutes()},{...minutes(),percent:20},{...minutes(),usableDates:[]}].map(r=>change(join,r))]){
    await assert.rejects(admin(input),/INVALID_MEMBERSHIP_REWARD/);
   }
   for(const card of ['CARD-B','PAST','DRAFT','OLD']){
    await assert.rejects(workbench(change(join,point(1,card))),/MEMBERSHIP_REWARD_CARD_UNAVAILABLE/);
   }
   assert.deepEqual(await records(),{requests:0,audits:0});
   assert.deepEqual(await admin(),empty);
  });
  const first=change(join,point(100,'TODAY'));
  const invite=change(friend,minutes(1440));
  await t.test('AC-003 independent award units, CAS, exact replay, request binding and audit',async()=>{
   const initial=await admin(first);
   assert.deepEqual(initial.settings,[{...first.setting,version:1},empty.settings[1]]);
   const both=await workbench(invite);
   assert.deepEqual(both,{alreadyApplied:false,settings:[initial.settings[0],{...invite.setting,version:1}]});
   assert.deepEqual(await admin(first),{...both,alreadyApplied:true});
   assert.deepEqual(await workbench(invite),{...both,alreadyApplied:true});
   await assert.rejects(admin(change(join,minutes())),/PLATFORM_CONFLICT/);
   await assert.rejects(admin({...first,expectedVersion:1}),/PLATFORM_REQUEST_CONFLICT/);
   await assert.rejects(admin({...first,setting:invite.setting}),/PLATFORM_REQUEST_CONFLICT/);
   await assert.rejects(admin(first,owner,null,b.id),/PLATFORM_REQUEST_CONFLICT/);
   await assert.rejects(workbench(first),/PLATFORM_REQUEST_CONFLICT/);
   assert.deepEqual(await records(),{requests:2,audits:2});
   assert.deepEqual(await admin({},owner,null,b.id),empty);
   assert.deepEqual(await untouched(),original);
  });
  await t.test('AC-004 pause retains an expired reward, enabling requires fresh inputs and revalidation',async()=>{
   await db.exec(`update ${s}.point_cards set expires_on=${day}-1 where card_id='TODAY'`);
   const pause=change(join,{},1,false);
   const paused=await workbench(pause);
   assert.deepEqual(paused.settings[0],{...first.setting,enabled:false,version:2});
   await assert.rejects(admin(change(join,{},2)),/INVALID_MEMBERSHIP_REWARD/);
   await assert.rejects(admin(change(join,point(1,'TODAY'),2)),/MEMBERSHIP_REWARD_CARD_UNAVAILABLE/);
   const changed=await admin(change(join,minutes(1),2));
   assert.deepEqual(changed.settings[0],{source:join,enabled:true,version:3,serviceMinutes:1});
   assert.deepEqual(await workbench(pause),{...changed,alreadyApplied:true});
   assert.deepEqual(await admin(first),{...changed,alreadyApplied:true});
   await db.exec(`update ${s}.point_cards set expires_on=${day} where card_id='TODAY'`);
   assert.deepEqual(await records(),{requests:4,audits:4});
  });
  const noGrants=await untouched();
  const manage='membership.manage',timeRight='membership.grant',pointsRight='points.grant';
  const allowed={membership:true,points:true};
  const setOwner=(version,grants,modules=allowed)=>
   h.call('platform_root_save_merchant_owner_permissions',[root,a.id,owner,version,modules,grants]);
  await t.test('AC-005 owner permissions require management plus the correct grant and current revision',async()=>{
   const update=change(friend,minutes(),1);
   await setOwner(0,[timeRight,pointsRight]);
   await assert.rejects(admin(first),/BUSINESS_FORBIDDEN/);
   await assert.rejects(admin(update,owner,1),/OPERATOR_ACTION_FORBIDDEN/);
   await setOwner(1,[manage]);
   await assert.rejects(admin(update,owner,2),/OPERATOR_ACTION_FORBIDDEN/);
   await assert.rejects(admin(change(friend,point(),1),owner,2),/OPERATOR_ACTION_FORBIDDEN/);
   await setOwner(2,[manage,timeRight]);
   await assert.rejects(admin(change(friend,point(),1),owner,3),/OPERATOR_ACTION_FORBIDDEN/);
   assert.equal((await admin(update,owner,3)).settings[1].version,2);
   await setOwner(3,[manage,pointsRight]);
   await assert.rejects(admin(update,owner,4),/OPERATOR_ACTION_FORBIDDEN/);
   assert.equal((await admin(change(friend,point(),2),owner,4)).settings[1].version,3);
   await setOwner(4,[],{points:true});
   await assert.rejects(admin({},owner,5),/OPERATOR_ACTION_FORBIDDEN/);
   assert.equal((await workbench()).settings[1].version,3);
   await setOwner(5,null,null);
   await assert.rejects(admin({},owner,null),/BUSINESS_FORBIDDEN/);
   assert.equal((await admin({},owner,6)).settings[1].version,3);
  });
  const op=(input,rev=1)=>admin(input,other,rev);
  const grant=(grants,modules=allowed)=>db.query(`update platform_private.merchant_admin_grants
    set action_grants=$3,feature_grants=$4 where tenant_id=$1 and login_line_user_id=$2`,[a.id,other,grants,modules]);
  await t.test('AC-006 delegated operators need both grants, verified identity, local administration and active scope',async()=>{
   const input=change(join,point(),3);
   await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[a.id,other,allowed,[manage,pointsRight]]);
   await assert.rejects(op(input),/ADMIN_REQUIRED/);
   await db.query(`insert into ${s}.admins(line_user_id,display_name,role,status) values($1,'Test','admin','active')`,[other]);
   await assert.rejects(op(input,null),/BUSINESS_FORBIDDEN/);
   await assert.rejects(op(input,2),/BUSINESS_FORBIDDEN/);
   await grant([pointsRight,timeRight]);
   await assert.rejects(op(input),/OPERATOR_ACTION_FORBIDDEN/);
   await grant([manage,timeRight]);
   await assert.rejects(op(input),/OPERATOR_ACTION_FORBIDDEN/);
   await grant([manage],{membership:true});
   await assert.rejects(op(input),/OPERATOR_ACTION_FORBIDDEN/);
   await grant([manage,pointsRight]);
   await assert.rejects(op(change(join,minutes(),3)),/OPERATOR_ACTION_FORBIDDEN/);
   assert.equal((await op(input)).settings[0].version,4);
   await db.query(`update ${s}.admins set status='disabled' where line_user_id=$1`,[other]);
   await assert.rejects(op(input),/ADMIN_REQUIRED/);
   await db.query(`update ${s}.admins set status='active' where line_user_id=$1`,[other]);
   await db.query(`update platform_private.merchant_admin_grants set revoked_before=clock_timestamp() where tenant_id=$1`,[a.id]);
   await assert.rejects(op(input),/BUSINESS_FORBIDDEN/);
   await db.query(`update platform_private.merchant_admin_grants set state='suspended' where tenant_id=$1`,[a.id]);
   await assert.rejects(admin(input,other,1,a.id,new Date().toISOString()),/BUSINESS_FORBIDDEN/);
  });
  const run=(input,tenant=b.id,revision=null)=>db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(`select public.${manager}($1,$2,$3,$4,$5) r`,[tenant,owner,issued,revision,input])).rows[0].r;
  });
  await t.test('AC-007 concurrent first inserts, replay and conflicting edits serialize per tenant',async()=>{
   const before=await records();
   const same=change(join,point(1,'CARD-B'));
   const pair=await Promise.all([run(same),run(same)]);
   assert.deepEqual(pair.map(x=>x.alreadyApplied).sort(),[false,true]);
   assert.deepEqual(pair[0].settings,pair[1].settings);
   const competing=await Promise.allSettled([run(change(join,minutes(1),1)),run(change(join,minutes(2),1))]);
   assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(competing.find(r=>r.status==='rejected').reason.message,'PLATFORM_CONFLICT');
   const bRows=await run({});
   assert.equal(bRows.settings[0].version,2);
   assert.equal(bRows.settings[1].version,0);
   assert.equal((await admin({},owner,6)).settings[0].version,4);
   assert.deepEqual(await records(),{requests:before.requests+2,audits:before.audits+2});
  });
  await t.test('AC-008 audit failure rolls back both request and version, same request can recover',async()=>{
   const input=change(friend,minutes());
   const before=await records();
   await db.exec(`create function platform_private.reject_reward_audit() returns trigger language plpgsql as $$
     begin raise exception 'FIXTURE_AUDIT_FAILURE';end $$;
     create trigger fixture_failure before insert on platform_private.audit_events
      for each row when (new.action='MEMBERSHIP_REWARD_SETTINGS_SAVED') execute function platform_private.reject_reward_audit()`);
   try{
    await assert.rejects(run(input),/FIXTURE_AUDIT_FAILURE/);
    assert.deepEqual(await records(),before);
    assert.equal((await run({})).settings[1].version,0);
   }finally{await db.exec('drop trigger fixture_failure on platform_private.audit_events');}
   assert.equal((await run(input)).settings[1].version,1);
   assert.deepEqual(await records(),{requests:before.requests+1,audits:before.audits+1});
  });
  await t.test('AC-009 revoked modules and expired businesses are unavailable; no grants or messages',async()=>{
   const modules=async updates=>db.query('update platform_private.tenants set features=$1 where id=$2',[updates,a.id]);
   await modules(features(['membership']));
   await assert.rejects(workbench(change(friend,point(),3)),/PLATFORM_FEATURE_DISABLED/);
   await assert.rejects(admin(change(friend,point(),3),owner,6),/PLATFORM_FEATURE_DISABLED/);
   assert.equal((await admin(change(friend,{},3,false),owner,6)).settings[1].enabled,false);
   await modules(features(['points']));
   await assert.rejects(workbench(),/PLATFORM_FEATURE_DISABLED/);
   await assert.rejects(admin({},owner,6),/PLATFORM_FEATURE_DISABLED/);
   await modules(active);
   await db.query("update platform_private.tenants set expires_at=clock_timestamp()-interval '1 minute' where id=$1",[b.id]);
   await assert.rejects(run({}),/BUSINESS_FORBIDDEN/);
   assert.deepEqual(await untouched(),noGrants);
  });
  await t.test('AC-010 card, grant revision and native session must survive real transaction waits',async()=>{
   const before=await records();
   const blocker=await db.connect(),client=await db.connect();
   const race=async(lock,params,fn,args,error)=>{
    await blocker.query('begin');
    try{
     await blocker.query(lock,params);
     const pending=client.query('select public.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args)
       .then(()=>null,e=>e.message);
     const deadline=Date.now()+5000;
     while(!(await one('select $2::int=any(pg_blocking_pids($1::int)) waiting',[client.processID,blocker.processID])).waiting){
      assert.ok(Date.now()<deadline,'the writer must wait for the authoritative row');
      await new Promise(resolve=>setTimeout(resolve,10));
     }
     await blocker.query('commit');
     assert.equal(await pending,error);
    }finally{await blocker.query('rollback');}
   };
   await client.query('set role service_role');
   await race(`update ${s}.point_cards set status='archived' where card_id='CARD-A'`,[],manager,
    [a.id,owner,issued,6,change(join,point(),4)],'MEMBERSHIP_REWARD_CARD_UNAVAILABLE');
   await race(`update platform_private.merchant_owner_permissions set version=version+1 where tenant_id=$1`,[a.id],manager,
    [a.id,owner,issued,6,change(join,minutes(),4)],'BUSINESS_FORBIDDEN');
   await race(`update platform_private.root_native_workbench_sessions set expires_at=clock_timestamp()-interval '1 second'
     where session_hash=$1`,[session],native,[a.slug,session,change(join,minutes(),4)],'WORKBENCH_SESSION_INVALID');
   await client.query('reset role');
   assert.equal((await admin({},owner,7)).settings[0].version,4);
   await assert.rejects(workbench(invite),/WORKBENCH_SESSION_INVALID/);
   assert.deepEqual(await records(),before);
  });
  await t.test('AC-011 owner and native root compete for the first revision of the same source',async()=>{
   const c=(await h.review(await h.submit(owner,'reward-c','Reward C'),'approved',modules)).tenant;
   const hash='e'.repeat(64);
   await h.call('platform_root_merchant_workbench_handoff',[root,c.slug,issued,new Date(Date.now()+600000).toISOString(),'admin','d'.repeat(64)]);
   await h.call('platform_root_merchant_workbench_exchange',[c.slug,'admin','d'.repeat(64),hash]);
   const outside=await admin({},owner,7);
   const read=()=>admin({},owner,null,c.id);
   const ownerCall=input=>[manager,[c.id,owner,issued,null,input]];
   const rootCall=input=>[native,[c.slug,hash,input]];
   const changes=async()=> (await one(`select count(*)::int total from ${c.runtime_schema}.realtime_events
     where event_type='admin.membership-rewards.save' and scope='admin'`)).total;
   const firstClient=await db.connect(),secondClient=await db.connect();
   await firstClient.query('set role service_role');
   await secondClient.query('set role service_role');
   const execute=async(client,[fn,args])=>(await client.query(
    'select public.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') r',args)).rows[0].r;
   // Hold the first write uncommitted, then observe the other entry point
   // actually waiting. Exercise both lock orders on fresh source rows.
   for(const [source,index,winner,loser,actor] of [[join,0,ownerCall,rootCall,owner],[friend,1,rootCall,ownerCall,root]]){
    const before=await records();
    const count=await changes();
    const prior=await read();
    assert.deepEqual(prior.settings[index],empty.settings[index]);
    const win=change(source,minutes(31)),otherEdit=change(source,minutes(52));
    await firstClient.query('begin');
    try{
     const result=await execute(firstClient,winner(win));
     assert.deepEqual(result.settings[index],{...win.setting,version:1});
     assert.equal(result.alreadyApplied,false);
     const pending=execute(secondClient,loser(otherEdit)).then(()=>null,e=>e.message);
     const deadline=Date.now()+5000;
     while(!(await one('select $2::int=any(pg_blocking_pids($1::int)) blocked',[secondClient.processID,firstClient.processID])).blocked){
      assert.ok(Date.now()<deadline,'the competing admin must wait for the same tenant');
      await new Promise(resolve=>setTimeout(resolve,10));
     }
     assert.deepEqual(await records(),before);
     assert.equal(await changes(),count);
     assert.deepEqual(await admin({},owner,7),outside);
     await firstClient.query('commit');
     assert.equal(await pending,'PLATFORM_CONFLICT');
    }finally{await firstClient.query('rollback');}
    assert.equal(await changes(),count+1);
    assert.deepEqual(await records(),{requests:before.requests+1,audits:before.audits+1});
    assert.deepEqual(await one(`select r.actor,r.result->>'source' source
      from platform_private.requests r join platform_private.audit_events a on a.detail->>'requestId'=r.request_id::text
      where r.request_id=$1 and a.actor=r.actor and a.tenant_id=$2 and a.action='MEMBERSHIP_REWARD_SETTINGS_SAVED'`,
      [win.requestId,c.id]),{actor,source});
    await assert.rejects(execute(secondClient,loser(otherEdit)),/PLATFORM_CONFLICT/);
    await assert.rejects(execute(secondClient,loser(win)),/PLATFORM_REQUEST_CONFLICT/);
    const retry=await execute(secondClient,loser({...otherEdit,expectedVersion:1}));
    assert.deepEqual(retry.settings[index],{...otherEdit.setting,version:2});
    assert.deepEqual(retry.settings[1-index],prior.settings[1-index]);
    assert.deepEqual(await execute(firstClient,winner(win)),{...retry,alreadyApplied:true});
    assert.deepEqual(await read(),retry);
    assert.equal(await changes(),count+2);
    assert.deepEqual(await records(),{requests:before.requests+2,audits:before.audits+2});
   }
   assert.deepEqual(await admin({},owner,7),outside);
  });
 }finally{await db.close();}
});


test('AC518 merchant opt-in isolates shops, preserves hidden choices, checks live operation grants and workbench sessions',async()=>{
 const h=await setup({database:await database()});
 const {db}=h;
 try{
  const {a,b}=await prepare(h,features(['membership','booking']));
  for (const name of ['20261104160600_member_verified_phone_binding','20261201180500_member_profile_14_day_confirmation','20261229173047_optional_member_birthday'])
    await db.exec(sql(name));
  await require('../fixtures/member-preference-migrations.cjs')(db,[a.runtime_schema,b.runtime_schema]);
  await db.exec(sql('20270101151801_member_join_technician_settings'));
  const rpc='platform_admin_member_join_technicians';
  const admin=(input={},actor=owner,rev=null,shop=a.id,role='service_role')=>h.call(rpc,[shop,actor,issued,rev,input],role);
  const native=(input={},slug=a.slug)=>h.call('platform_root_native_member_join_technicians',[slug,session,input]);
  const save=(expectedVersion,visibleTechnicianIds)=>({expectedVersion,requestId:uuid(),setting:
    visibleTechnicianIds?{enabled:true,visibleTechnicianIds}:{enabled:false}});
  const staff=async(s,name)=>(await db.query(`insert into ${s}.booking_technicians(name) values($1) returning id`,[name])).rows[0].id;
  const shown=data=>data.technicians.filter(row=>row.visible).map(row=>row.technicianId).sort();
  const s=a.runtime_schema;
  const t1=await staff(s,'10 號'),t2=await staff(s,'37 號'),hidden=await staff(s,'50 號'),foreign=await staff(b.runtime_schema,'乙店');
  await db.query(`insert into ${s}.booking_service_types(name) values ('QA')`);
  await db.query(`insert into ${s}.booking_services(title,created_by,service_type) values ('QA',$1,'QA')`,[owner]);
  await db.query(`update ${s}.booking_settings set primary_technician_ids=array[$1::uuid] where id=1`,[hidden]);
  const first=await admin();
  assert.equal(first.enabled,false);
  assert.equal(first.version,0);
  assert.deepEqual(first,await native());
  assert.equal(first.technicians.length,3);
  assert.deepEqual(shown(first),[]);
  assert.equal(first.technicians.find(t=>t.technicianId===hidden).exclusive,true);
  assert.equal((await db.query('select count(*)::int n from platform_private.member_join_technician_settings')).rows[0].n,0);
  for(const role of ['anon','authenticated'])await assert.rejects(admin({},owner,null,a.id,role),/permission denied/);
  await assert.rejects(native({},b.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(admin(save(0,[foreign])),/INVALID_JOIN_TECHNICIANS/);
  await assert.rejects(admin(save(0,[t1,t1])),/INVALID_JOIN_TECHNICIANS/);
  const terms=(await db.query(`insert into ${s}.membership_terms(version,title,body,status,required,effective_at,activated_at,created_by,updated_by)
    values ('v1','QA','QA','active',true,now()-interval '1 day',now(),'QA','QA') returning id`)).rows[0].id;
  const enroll=async(n,ids)=>{
    const actor='U'+String(n).repeat(32);
    await db.query(`insert into ${s}.members(line_user_id,member_code,status,membership_status)
       values ($1,$2,'active','pending')`,[actor,'QA518-'+n]);
    const before=(await db.query(`select * from ${s}.member_technician_choices($1,true)`,[actor])).rows;
    const payload={lineUserId:actor,termsId:terms,termsVersion:'v1',accepted:true,phone:'+88691234567'+n,surname:'林',
      salutation:'ms',birthday:'',preferredTechnicianIds:ids};
    const enrolled=await db.query(`select ${s}.accept_membership_terms_api($1) as joined`,[JSON.stringify(payload)]);
    assert.equal(enrolled.rows[0].joined,true);
    const saved=async()=>(await db.query(`select preferred_technician_ids from ${s}.members where line_user_id=$1`,[actor])).rows[0].preferred_technician_ids;
    return {actor,before,saved};
  };
  const choice=save(0,[t1,t2]);
  assert.deepEqual(shown(await admin(choice)),[t1,t2].sort());
  assert.equal((await admin(choice)).alreadyApplied,true);
  await assert.rejects(native(save(0,[t2])),/PLATFORM_CONFLICT/);
  const firstJoin=await enroll(4,[t1,t2,hidden,foreign]);
  assert.deepEqual(firstJoin.before.map(t=>t.technicianId).sort(),[t1,t2].sort());
  assert.deepEqual(await firstJoin.saved(),[t1,t2].sort());
  const paused=await native(save(1));
  assert.equal(paused.enabled,false);
  assert.deepEqual(shown(paused),[t1,t2].sort());
  const pausedJoin=await enroll(5,[t2]);
  assert.deepEqual(pausedJoin.before,[]);
  assert.deepEqual(await pausedJoin.saved(),[]);
  assert.deepEqual(await firstJoin.saved(),[t1,t2].sort());
  const editable=(await db.query(`select * from ${s}.member_technician_choices($1,false)`,[firstJoin.actor])).rows;
  assert.ok(editable.some(t=>t.exclusive && t.technicianId===hidden),'hidden for joining only');
  const t3=await staff(s,'新技師');
  const resumed=await admin(save(2,shown(await admin())));
  assert.equal(resumed.enabled,true);
  assert.deepEqual(shown(resumed),[t1,t2].sort());
  assert.equal(resumed.technicians.find(t=>t.technicianId===t3).visible,false);
  assert.equal((await admin({},owner,null,b.id)).enabled,false);
  await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[a.id,other,{membership:true,booking:true},['membership.manage']]);
  await db.query(`insert into ${s}.admins(line_user_id,display_name,role,status) values($1,'Test','admin','active')`,[other]);
  const clear=await admin(save(3,[]),other,1);
  assert.deepEqual(shown(clear),[]);
  const hiddenJoin=await enroll(6,[hidden]);
  assert.deepEqual(hiddenJoin.before,[]);
  assert.deepEqual(await hiddenJoin.saved(),[]);
  assert.deepEqual(await firstJoin.saved(),[t1,t2].sort());
  await db.query(`update platform_private.merchant_admin_grants set action_grants=$1 where tenant_id=$2`,[['membership.terms'],a.id]);
  await assert.rejects(admin({},other,1),/OPERATOR_ACTION_FORBIDDEN/);
  await assert.rejects(admin(save(4,[t1]),other,1),/OPERATOR_ACTION_FORBIDDEN/);
  assert.equal((await native()).version,4);
  assert.equal((await db.query("select count(*)::int n from platform_private.audit_events where action='MEMBER_JOIN_TECHNICIANS_SAVED'")).rows[0].n,4);
 }finally{await db.close();}
});
