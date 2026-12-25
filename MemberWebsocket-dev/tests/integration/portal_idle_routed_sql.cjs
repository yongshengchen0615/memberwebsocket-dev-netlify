const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {fixture,root,manager}=require('./platform-fixture.cjs');
const source=name=>fs.readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8');
test('AC-IDLE-FLP-ROUTED-SQL-001: selected store policy, nonrenewing switch, explicit activity and terminal revocation',async()=>{
 const h=await fixture();try{
  const ids=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
  for(let i=0;i<3;i++)await h.db.query(`insert into platform_private.tenants(id,name,slug,owner_line_user_id,features,line_config,created_by,updated_by) values($1,$2,$3,$4,$5,'{}',$6,$6)`,[ids[i],`QA ${i}`,`idle-routed-${i}`,manager,JSON.stringify(h.tenant.features),root]);
  await h.db.exec(source('20261225001100_portal_idle_policy.sql'));
  // The real routing/session SQL runs below. Existing authority predicates are
  // stubbed with synthetic grant rows to isolate this migration's state machine.
  await h.db.exec(`create table platform_private.merchant_frontdesk_shared_source(singleton boolean,tenant_id uuid);
   create table platform_private.qa_idle_grant(tenant_id uuid primary key,enabled boolean);
   create function public.platform_shared_frontdesk_bootstrap(text,text,text,timestamptz) returns jsonb language sql as $$select '{"staff":{"status":"approved"},"stores":[]}'::jsonb$$;
   create function public.platform_shared_frontdesk_stores(text,text,text,timestamptz) returns jsonb language sql as $$select jsonb_build_object('stores',coalesce(jsonb_agg(jsonb_build_object('business',t.slug,'canConfirm',true)), '[]'::jsonb)) from platform_private.qa_idle_grant g join platform_private.tenants t on t.id=g.tenant_id where g.enabled$$;
   create function platform_private.require_shared_frontdesk_store(text,text,text,timestamptz,uuid,text) returns platform_private.tenants language plpgsql as $$declare t platform_private.tenants;begin select a.* into t from platform_private.tenants a join platform_private.qa_idle_grant g on g.tenant_id=a.id where a.id=$5 and g.enabled;if not found then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;return t;end$$;
   create function platform_private.require_source_frontdesk_store(uuid,text,text,timestamptz,uuid,text) returns platform_private.tenants language sql as $$select platform_private.require_shared_frontdesk_store($2,$3,'https://access.line.me',$4,$5,$6)$$;
   create function public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb) returns jsonb language sql as $$select '{"staff":{"status":"approved"}}'::jsonb$$;
   create function public.platform_shared_frontdesk_public() returns jsonb language sql as $$select '{"enabled":true}'::jsonb$$;
   create function public.platform_frontdesk_context_before_portal_idle(text) returns jsonb language sql as $$select jsonb_build_object('id',id) from platform_private.tenants where slug=$1$$;
   create function public.platform_frontdesk_context(text) returns jsonb language sql as $$select public.platform_frontdesk_context_before_portal_idle($1)$$;`);
  for(const id of ids)await h.db.query('insert into platform_private.qa_idle_grant values($1,true)',[id]);
  await h.db.query('insert into platform_private.merchant_frontdesk_shared_source values(true,$1)',[ids[2]]);
  const policy={member:null,technician:null,admin:null,frontdesk:4,sharedFrontdesk:5};
  for(let i=0;i<3;i++)await h.db.query('select public.platform_root_portal_idle_policy($1,$2,0,$3,$4)',[root,ids[i],JSON.stringify({...policy,sharedFrontdesk:i===1?60:5}),crypto.randomUUID()]);
  await h.db.exec(source('20261225001600_routed_frontdesk_idle.sql'));
  const key='a'.repeat(64),channel='2010791619';
  const run=async(op,target=null,k=key,sourceId=null,actor=manager)=> (await h.db.query('select public.platform_routed_frontdesk_idle($1,$2,$3,clock_timestamp(),$4,\'any\',$5,$6) r',[sourceId,actor,channel,target,k,op])).rows[0].r;
  const state=async(k=key)=>(await h.db.query('select * from platform_private.routed_frontdesk_idle_sessions where key_hash=$1',[k])).rows[0];
  assert.equal((await run('begin')).minutes,30);const initial=await state();assert.equal(new Date(initial.deadline_at)-new Date(initial.last_activity_at),30*60000);
  assert.equal((await run('select','idle-routed-0')).minutes,5);const short=await state();assert.equal(new Date(short.deadline_at)-new Date(short.last_activity_at),5*60000);
  assert.equal((await run('check','idle-routed-1')).active,true);assert.deepEqual(await state(),short,'prefetch must not select or renew');
  assert.equal((await run('select','idle-routed-1')).minutes,60);assert.deepEqual((await state()).deadline_at,short.deadline_at,'longer switch cannot extend old deadline');
  assert.equal((await run('touch','idle-routed-0')).active,false,'old target cannot renew');assert.equal((await run('touch','idle-routed-1')).active,true);
  const touched=await state();assert.equal(new Date(touched.deadline_at)-new Date(touched.last_activity_at),60*60000);
  await h.db.query('update platform_private.qa_idle_grant set enabled=false where tenant_id=$1',[ids[1]]);
  assert.deepEqual(await run('select','idle-routed-0'),{active:false,revoked:true});assert.ok((await state()).ended_at);
  await h.db.query('update platform_private.qa_idle_grant set enabled=true where tenant_id=$1',[ids[1]]);assert.equal((await run('begin')).active,false);
  const shortKey='d'.repeat(64),notYet='e'.repeat(64);
  for(const k of [shortKey,notYet]){assert.equal((await run('begin',null,k)).active,true);assert.equal((await run('select','idle-routed-1',k)).active,true);assert.equal((await run('touch','idle-routed-1',k)).active,true);}
  await h.db.query("update platform_private.routed_frontdesk_idle_sessions set last_activity_at=clock_timestamp()-interval '20 minutes',deadline_at=clock_timestamp()+interval '40 minutes' where key_hash=$1",[shortKey]);
  const save=(id,v,p)=>h.db.query('select public.platform_root_portal_idle_policy($1,$2,$3,$4,$5)',[root,id,v,JSON.stringify(p),crypto.randomUUID()]);
  await save(ids[1],1,{...policy,sharedFrontdesk:5});await save(ids[1],2,{...policy,sharedFrontdesk:60});
  assert.equal((await run('check','idle-routed-1',shortKey)).active,false,'expired without intermediate request cannot resurrect');
  assert.equal((await run('select','idle-routed-0',shortKey)).active,false);assert.equal((await run('begin',null,shortKey)).active,false);
  const pending=await state(notYet);assert.equal(new Date(pending.deadline_at)-new Date(pending.last_activity_at),5*60000);
  assert.equal((await run('touch','idle-routed-1',notYet)).active,true);
  const fresh='b'.repeat(64);assert.equal((await run('begin',null,fresh,ids[2])).minutes,4);
  assert.equal((await run('select','idle-routed-1',fresh,ids[2])).minutes,60);assert.equal(new Date((await state(fresh)).deadline_at)-new Date((await state(fresh)).last_activity_at),4*60000);
  const sourceKey='f'.repeat(64);
  assert.equal((await run('begin',null,sourceKey,ids[2])).minutes,4);
  await h.db.query("update platform_private.routed_frontdesk_idle_sessions set last_activity_at=clock_timestamp()-interval '2 minutes',deadline_at=clock_timestamp()+interval '2 minutes' where key_hash=$1",[sourceKey]);
  await save(ids[2],1,{...policy,frontdesk:1,sharedFrontdesk:60});await save(ids[2],2,{...policy,frontdesk:60,sharedFrontdesk:60});
  assert.ok((await state(sourceKey)).ended_at,'source desk uses own frontdesk policy, not shared target duration');
  assert.equal((await run('begin',null,sourceKey,ids[2])).active,false);
  assert.equal((await run('check','idle-routed-1',fresh,ids[2])).active,true,'other selected merchant is unaffected by source policy edit');
  assert.equal((await run('begin',null,fresh,null)).active,false,'same LINE channel, different source scope cannot share');assert.equal((await run('check','idle-routed-1',fresh,ids[2],root)).active,false);
 }finally{await h.db.close();}
});
