const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {fixture,root,manager}=require('./platform-fixture.cjs');
const source=name=>fs.readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8');
const empty={member:null,technician:null,admin:null,frontdesk:null,sharedFrontdesk:null};
test('AC-IDLE-FLP-SQL-001: root-only merchant idle policy is nullable, versioned, audited and tenant isolated',async()=>{
 const h=await fixture();try{const ids=[crypto.randomUUID(),crypto.randomUUID()];
  for(let i=0;i<2;i++)await h.db.query(`insert into platform_private.tenants(id,name,slug,owner_line_user_id,features,line_config,created_by,updated_by)
    values($1,$2,$3,$4,$5,'{}',$6,$6)`,[ids[i],`QA ${i}`,`idle-qa-${i}`,manager,JSON.stringify(h.tenant.features),root]);
  await h.db.exec(source('20261225001100_portal_idle_policy.sql'));
  const run=(tenant=ids[0],version=null,policy=null,requestId=null,actor=root)=>h.db.transaction(async tx=>{
   await tx.exec('set local role service_role');return (await tx.query('select public.platform_root_portal_idle_policy($1,$2,$3,$4,$5) r',[actor,tenant,version,policy&&JSON.stringify(policy),requestId])).rows[0].r;});
  assert.deepEqual(await run(),{version:0,policy:empty});
  const read=await h.call({action:'platform.root.portal-idle.get',tenantId:ids[0]});
  assert.equal(read.status,200);assert.deepEqual(read.body.data,{version:0,policy:empty});
  assert.equal((await h.call({action:'platform.root.portal-idle.get',tenantId:ids[0]},'manager')).status,403);
  const changed={...empty,member:10,frontdesk:7,sharedFrontdesk:12,admin:15};const requestId=crypto.randomUUID();
  const saved=await h.call({action:'platform.root.portal-idle.save',tenantId:ids[0],expectedVersion:0,policy:changed,requestId});
  assert.equal(saved.status,200);assert.deepEqual(saved.body.data,{version:1,policy:changed});
  assert.deepEqual(await run(ids[0],0,changed,requestId),{version:1,policy:changed});
  await assert.rejects(run(ids[1],0,changed,requestId),/PLATFORM_CONFLICT/);
  await assert.rejects(run(ids[0],0,changed,crypto.randomUUID()),/PLATFORM_CONFLICT/);
  await assert.rejects(run(ids[0],1,changed,crypto.randomUUID(),manager),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(run(ids[0],1,{...changed,root:5},crypto.randomUUID()),/PLATFORM_INVALID_INPUT/);
  for(const bad of [0,-1,1.5,'10',2147483648])await assert.rejects(run(ids[0],1,{...changed,member:bad},crypto.randomUUID()),/PLATFORM_INVALID_INPUT/);
  assert.deepEqual(await run(ids[1]),{version:0,policy:empty});
  assert.deepEqual(await run(ids[0]),{version:1,policy:changed});
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='ROOT_PORTAL_IDLE_POLICY_UPDATED'")).rows[0].n,1);
  assert.deepEqual(await run(ids[0],1,empty,crypto.randomUUID()),{version:2,policy:empty});
  for(const role of ['anon','authenticated'])assert.equal((await h.db.query("select has_function_privilege($1,'public.platform_root_portal_idle_policy(text,uuid,integer,jsonb,uuid)','execute') ok",[role])).rows[0].ok,false);
  await h.db.exec('update platform_private.super_admins set enabled=false');await assert.rejects(run(),/PLATFORM_ADMIN_REQUIRED/);
 }finally{await h.db.close();}
});
