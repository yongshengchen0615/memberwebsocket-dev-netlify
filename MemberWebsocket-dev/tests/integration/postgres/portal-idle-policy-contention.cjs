const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const root='U'+'1'.repeat(32),actor='U'+'2'.repeat(32),channel='2010791619';
const source=name=>fs.readFileSync(path.join(__dirname,'../../../supabase/migrations',name),'utf8');
const policy={member:null,technician:null,admin:null,frontdesk:60,sharedFrontdesk:60};
const ids=['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
const slug=i=>'idle-'+i;
async function setup(){
 const {db}=await database();
 try{
  await db.exec(`create schema platform_private;
   create table public.admins(id uuid primary key,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
   create table platform_private.tenants(id uuid primary key,slug text unique);
   create table platform_private.requests(request_id uuid primary key,actor text,operation text,payload_hash text,result jsonb);
   create table platform_private.audit_events(actor text,tenant_id uuid,action text,detail jsonb);
   create table platform_private.merchant_frontdesk_shared_source(singleton boolean,tenant_id uuid);
   create table platform_private.qa_idle_grant(tenant_id uuid primary key,enabled boolean);
   create function public.platform_shared_frontdesk_bootstrap(text,text,text,timestamptz) returns jsonb language sql as $$select '{"staff":{"status":"approved"},"stores":[]}'::jsonb$$;
   create function public.platform_shared_frontdesk_stores(text,text,text,timestamptz) returns jsonb language sql as $$select jsonb_build_object('stores',coalesce(jsonb_agg(jsonb_build_object('business',t.slug,'canConfirm',true)), '[]'::jsonb)) from platform_private.qa_idle_grant g join platform_private.tenants t on t.id=g.tenant_id where g.enabled$$;
   create function platform_private.require_shared_frontdesk_store(text,text,text,timestamptz,uuid,text) returns platform_private.tenants language plpgsql as $$declare t platform_private.tenants;begin select a.* into t from platform_private.tenants a join platform_private.qa_idle_grant g on g.tenant_id=a.id where a.id=$5 and g.enabled;if not found then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;return t;end$$;
   create function platform_private.require_source_frontdesk_store(uuid,text,text,timestamptz,uuid,text) returns platform_private.tenants language sql as $$select platform_private.require_shared_frontdesk_store($2,$3,'https://access.line.me',$4,$5,$6)$$;
   create function public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb) returns jsonb language sql as $$select '{"staff":{"status":"approved"}}'::jsonb$$;
   create function public.platform_shared_frontdesk_public() returns jsonb language sql as $$select '{"enabled":true}'::jsonb$$;
   create function public.platform_frontdesk_context_before_portal_idle(text) returns jsonb language sql as $$select jsonb_build_object('id',id) from platform_private.tenants where slug=$1$$;
   create function public.platform_frontdesk_context(text) returns jsonb language sql as $$select public.platform_frontdesk_context_before_portal_idle($1)$$;`);
  const adminId=crypto.randomUUID();
  await db.query("insert into public.admins values($1,'admin','active')",[adminId]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[adminId,root]);
  for(let i=0;i<ids.length;i++){
   await db.query('insert into platform_private.tenants values($1,$2)',[ids[i],slug(i)]);
   await db.query('insert into platform_private.qa_idle_grant values($1,true)',[ids[i]]);
  }
  for(const file of ['20261224121000_portal_idle_policy.sql','20261224121100_portal_idle_sessions.sql','20261224121500_routed_frontdesk_idle.sql'])await db.exec(source(file));
  for(const id of ids)await save(db,id,0,policy);
  return db;
 }catch(error){await db.close();throw error;}
}
const save=async(c,id,version,p)=> (await c.query('select public.platform_root_portal_idle_policy($1,$2,$3,$4,$5) r',[root,id,version,JSON.stringify(p),crypto.randomUUID()])).rows[0].r;
const ordinary=async(c,id,key,op)=> (await c.query("select public.platform_portal_idle_session($1,'frontdesk',$2,$3,$4,$5) r",[id,actor,channel,key,op])).rows[0].r;
const routed=async(c,key,op,i=null)=> (await c.query("select public.platform_routed_frontdesk_idle(null,$1,$2,clock_timestamp(),$3,'any',$4,$5) r",[actor,channel,i===null?null:slug(i),key,op])).rows[0].r;
async function waiting(db,pid){
 const stop=Date.now()+3000;
 while(Date.now()<stop){
  const result=await db.query("select exists(select 1 from pg_locks where pid=$1 and locktype='advisory' and not granted) waiting",[pid]);
  if(result.rows[0].waiting)return;
  await new Promise(resolve=>setTimeout(resolve,20));
 }
 assert.fail('root policy write did not wait for current merchant session');
}
test('AC-IDLE-FLP-PG-001: a policy save waits for old-policy checks/touches only in its store and cannot revive an expired marker',async()=>{
 const db=await setup(),holder=await db.connect(),writer=await db.connect(),other=await db.connect();
 let pending;
 try{
  const expired='a'.repeat(64),touched='b'.repeat(64),unrelated='c'.repeat(64);
  for(const k of [expired,touched])assert.equal(await ordinary(db,ids[0],k,'begin'),true);
  assert.equal(await ordinary(db,ids[1],unrelated,'begin'),true);
  await db.query("update platform_private.portal_idle_sessions set last_activity_at=clock_timestamp()-interval '20 minutes',deadline_at=clock_timestamp()+interval '40 minutes' where key_hash=$1",[expired]);
  await holder.query('begin');assert.equal(await ordinary(holder,ids[0],expired,'check'),true);assert.equal(await ordinary(holder,ids[0],touched,'touch'),true);
  const pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;
  pending=save(writer,ids[0],1,{...policy,frontdesk:5});pending.catch(()=>{});
  await waiting(db,pid);
  await other.query("set lock_timeout='500ms'");
  assert.equal(await ordinary(other,ids[1],unrelated,'touch'),true,'other merchant must not wait for writer');
  await holder.query('commit');assert.equal((await pending).version,2);pending=null;
  await save(db,ids[0],2,policy);
  assert.equal(await ordinary(db,ids[0],expired,'check'),false);
  assert.equal(await ordinary(db,ids[0],expired,'begin'),false);
  const deadline=(await db.query('select extract(epoch from deadline_at-last_activity_at)::int n from platform_private.portal_idle_sessions where key_hash=$1',[touched])).rows[0].n;
  assert.equal(deadline,300,'shorter policy persists after in-flight touch and later extension');
 }finally{await holder.query('rollback').catch(()=>{});if(pending)await pending.catch(()=>{});await db.close();}
});
test('AC-IDLE-FLP-PG-002: opposite routed selections share sorted store locks, policy write waits then affects only current target',async()=>{
 const db=await setup(),a=await db.connect(),b=await db.connect(),writer=await db.connect(),other=await db.connect();let pending;
 try{
  const ak='a'.repeat(64),bk='b'.repeat(64),ck='c'.repeat(64);
  for(const [key,i] of [[ak,0],[bk,1],[ck,2]]){
   assert.equal((await routed(db,key,'begin')).active,true);
   assert.equal((await routed(db,key,'select',i)).active,true);
   assert.equal((await routed(db,key,'touch',i)).active,true);
  }
  await db.query("update platform_private.routed_frontdesk_idle_sessions set last_activity_at=clock_timestamp()-interval '20 minutes',deadline_at=clock_timestamp()+interval '40 minutes' where key_hash=$1",[ak]);
  await Promise.all([a.query('begin'),b.query('begin')]);
  await Promise.all([a.query("set local lock_timeout='500ms'"),b.query("set local lock_timeout='500ms'")]);
  const switched=await Promise.all([routed(a,ak,'select',1),routed(b,bk,'select',0)]);
  assert.deepEqual(switched.map(s=>s.active),[true,true],'opposite cross-store switches must not deadlock');
  const pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;
  pending=save(writer,ids[1],1,{...policy,sharedFrontdesk:5});pending.catch(()=>{});
  await waiting(db,pid);
  await other.query("set lock_timeout='500ms'");
  assert.equal((await routed(other,ck,'touch',2)).active,true,'unrelated selected store remains responsive');
  await Promise.all([a.query('commit'),b.query('commit')]);assert.equal((await pending).version,2);pending=null;
  await save(db,ids[1],2,policy);
  assert.equal((await routed(db,ak,'check',1)).active,false);
  assert.equal((await routed(db,ak,'select',0)).active,false);
  assert.equal((await routed(db,bk,'check',0)).active,true,'session now selected in a different store is not invalidated');
 }finally{await Promise.allSettled([a.query('rollback'),b.query('rollback')]);if(pending)await pending.catch(()=>{});await db.close();}
});
