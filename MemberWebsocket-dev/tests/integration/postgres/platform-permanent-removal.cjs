const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs'),{resolve}=require('node:path');
const postgres=require('./database.cjs');
const migration=readFileSync(resolve(__dirname,'../../../supabase/migrations/20261203220000_platform_merchant_permanent_removal.sql'),'utf8');
const a='00000000-0000-4000-8000-000000000111',b='00000000-0000-4000-8000-000000000112';
const sa='business_'+a.replaceAll('-',''),sb='business_'+b.replaceAll('-','');
const root='U'+'1'.repeat(32),owner='U'+'2'.repeat(32),manager='U'+'3'.repeat(32);
const req='00000000-0000-4000-8000-000000000121',req2='00000000-0000-4000-8000-000000000122';
const grantTables=['merchant_notification_challenges','merchant_notification_recipients'];
const tenantTables=['applications','audit_events','frontdesk_staff','module_notification_routes','module_secrets','tenant_secrets'];
async function setup(){
 const {db}=await postgres();
 const prior=(await db.query(`select substring(v from length('pgrst.db_schemas=')+1) configured
  from pg_roles cross join lateral unnest(rolconfig) as x(v)
  where rolname='authenticator' and starts_with(v,'pgrst.db_schemas=')`)).rows[0]?.configured;
 const originalClose=db.close.bind(db);
 db.close=async()=>{
  try{
   if(prior===undefined)await db.exec('alter role authenticator reset pgrst.db_schemas');
   else{
    const sql=(await db.query("select format('alter role authenticator set pgrst.db_schemas=%L',$1::text) statement",[prior])).rows[0].statement;
    await db.exec(sql);
   }
  }finally{await originalClose();}
 };
 try{
  await db.exec(`
   create schema platform_private; create schema storage;
   create table storage.objects(bucket_id text not null,name text not null,primary key(bucket_id,name));
   create table platform_private.tenants(id uuid primary key,slug text not null,version integer not null default 1,
    status text not null,runtime_schema text,access_revoked_before timestamptz,updated_at timestamptz,updated_by text,owner_line_user_id text);
   create table platform_private.requests(request_id uuid primary key,actor text,operation text,payload_hash text,result jsonb);
   create table platform_private.merchant_admin_grants(tenant_id uuid references platform_private.tenants(id) on delete cascade,
    login_line_user_id text,version integer not null default 1,revoked_before timestamptz,
    primary key(tenant_id,login_line_user_id));
   ${grantTables.map(t=>`create table platform_private.${t}(tenant_id uuid references platform_private.tenants(id) on delete cascade,login_line_user_id text);`).join('')}
   ${tenantTables.map(t=>`create table platform_private.${t}(id uuid default gen_random_uuid(),tenant_id uuid references platform_private.tenants(id),actor text,action text,detail jsonb);`).join('')}
   create function public.platform_is_super_admin(actor text) returns boolean language sql as $$ select actor='${root}' $$;
   create function public.platform_provision_business_fixture(p_id uuid) returns void language plpgsql as $fn$
    declare exposed text;begin select split_part(v,'=',2) into exposed from (values('k=value')) x(v);end $fn$;
   create schema ${sa}; create schema ${sb};
   insert into platform_private.tenants(id,slug,status,runtime_schema,owner_line_user_id)
   values('${a}','first-shop','active','${sa}','${owner}'),('${b}','second-shop','active','${sb}','${owner}');
   ${[sa,sb].map(s=>`create table ${s}.admins(line_user_id text primary key, note text);
    create table ${s}.admin_booking_notification_reads(actor text references ${s}.admins(line_user_id) on delete cascade);
    create table ${s}.bookings(id bigint generated always as identity primary key,note text not null);
    create table ${s}.members(id bigint generated always as identity primary key, member_name text);
    create table ${s}.event_tickets(id bigint generated always as identity primary key, member_id bigint references ${s}.members(id), note text);
    create table ${s}.point_balances(member_id bigint references ${s}.members(id), points integer);
    insert into ${s}.members(member_name) values('synthetic member');
    insert into ${s}.event_tickets(member_id,note) values(1,'synthetic activity ticket');
    insert into ${s}.point_balances values(1,1);
    create view ${s}.booking_notes as select note from ${s}.bookings;
    insert into ${s}.admins values('${manager}','private manager name'),('${owner}','owner');
    insert into ${s}.admin_booking_notification_reads values('${manager}');
    insert into ${s}.bookings(note) values('shared booking');`).join('')}
   ${tenantTables.map(t=>`insert into platform_private.${t}(tenant_id) values('${a}'),('${b}');`).join('')}
   ${grantTables.map(t=>`insert into platform_private.${t} values('${a}','${manager}'),('${b}','${manager}');`).join('')}
   insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,version) values('${a}','${manager}',3),('${b}','${manager}',8);
   insert into storage.objects values('booking-receipts','${a}/member/booking/a.png'),('booking-receipts','${b}/member/booking/b.png');
   alter role authenticator set pgrst.db_schemas = 'public,${sa},${sb}';
  `);
  await db.exec(migration);
  const svc=await db.connect();await svc.query('set role service_role');
  return {db,svc};
 }catch(error){await db.close();throw error;}
}
const start=(db, args=[root,a,1,'first-shop',req])=>db.query('select public.platform_root_merchant_removal_start($1,$2,$3,$4,$5) result',args).then(r=>r.rows[0].result);
const finish=(db, args=[root,a,req])=>db.query('select public.platform_root_merchant_removal_finish($1,$2,$3) result',args).then(r=>r.rows[0].result);
const purge=(db, args=[root,a,manager,3,req2])=>db.query('select public.platform_root_purge_merchant_operator($1,$2,$3,$4,$5) result',args).then(r=>r.rows[0].result);

test('permanent merchant removal rejects unauthorized and stale requests before locking down; removes exactly one runtime',async()=>{
 const {db,svc}=await setup();try{
  await assert.rejects(start(svc,[manager,a,1,'first-shop',req]),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(start(svc,[root,a,1,'second-shop',req]),/PLATFORM_REMOVAL_CONFIRMATION/);
  await assert.rejects(start(svc,[root,a,3,'first-shop',req]),/PLATFORM_CONFLICT/);
  await db.exec(`create view public.outside_guard as select id from ${sa}.bookings`);
  await assert.rejects(start(svc),/PLATFORM_REMOVAL_SCOPE_INVALID/);
  await db.exec('drop view public.outside_guard');
  const started=await start(svc);
  assert.deepEqual(started,{status:'removing',requestId:req,files:[{bucket:'booking-receipts',path:a+'/member/booking/a.png'}]});
  assert.equal((await start(svc,[root,a,2,'first-shop',req2])).requestId,req);
  await assert.rejects(db.query('update platform_private.tenants set status=$2 where id=$1',[a,'active']),/PLATFORM_REMOVAL_IN_PROGRESS/);
  await assert.rejects(db.query('insert into storage.objects values($1,$2)',['booking-receipts',a+'/late.png']),/TENANT_NOT_ACTIVE/);
  assert.deepEqual(await finish(svc),{status:'removing'});
  await db.query('delete from storage.objects where name=$1',[a+'/member/booking/a.png']); // simulate Storage API callback in fixture only
  assert.deepEqual(await finish(svc),{status:'removed'});
  assert.deepEqual(await start(svc),{status:'removed'});
  assert.deepEqual(await finish(svc),{status:'removed'});
  for(const t of tenantTables)assert.deepEqual((await db.query(`select tenant_id from platform_private.${t}`)).rows,[{tenant_id:b}]);
  assert.equal((await db.query('select to_regnamespace($1) gone',[sa])).rows[0].gone,null);
  assert.deepEqual((await db.query(`select note from ${sb}.booking_notes`)).rows,[{note:'shared booking'}]);
  for(const table of ['members','bookings','event_tickets','point_balances']){
   assert.equal((await db.query('select to_regclass($1) gone',[sa+'.'+table])).rows[0].gone,null,table);
   assert.equal((await db.query(`select count(*)::int n from ${sb}.${table}`)).rows[0].n,1,table);
  }
  assert.deepEqual((await db.query('select name from storage.objects')).rows,[{name:b+'/member/booking/b.png'}]);
  assert.ok((await db.query("select rolconfig from pg_roles where rolname='authenticator'")).rows[0].rolconfig.includes('pgrst.db_schemas=public,'+sb));
 }finally{await db.close();}
});

test('permanent operator removal preserves other store and business data, and fences fresh reapplication',async()=>{
 const {db,svc}=await setup();try{
  await assert.rejects(purge(svc,[manager,a,manager,3,req2]),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(purge(svc,[root,a,owner,3,req2]),/PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN/);
  await assert.rejects(purge(svc,[root,a,manager,2,req2]),/PLATFORM_CONFLICT/);
  assert.equal((await purge(svc)).status,'removed');
  for(const t of grantTables)assert.deepEqual((await db.query(`select tenant_id from platform_private.${t}`)).rows,[{tenant_id:b}]);
  assert.deepEqual((await db.query(`select line_user_id from ${sa}.admins`)).rows,[{line_user_id:owner}]);
  assert.equal((await db.query(`select count(*)::int n from ${sa}.admin_booking_notification_reads`)).rows[0].n,0);
  assert.equal((await db.query(`select count(*)::int n from ${sa}.bookings`)).rows[0].n,1);
  assert.equal((await db.query(`select count(*)::int n from ${sb}.admins`)).rows[0].n,2);
  const fresh=(await db.query('insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id) values($1,$2) returning version,revoked_before',[a,manager])).rows[0];
  assert.equal(fresh.version,4); assert.ok(fresh.revoked_before);
  assert.equal((await purge(svc)).status,'removed'); // retry of old request must not delete new grant
  assert.equal((await db.query('select count(*)::int n from platform_private.merchant_admin_grants')).rows[0].n,2);
 }finally{await db.close();}
});

test('ongoing upload commits before the initial removal manifest is taken',async()=>{
 const {db,svc}=await setup();try{
  const uploader=await db.connect();
  await uploader.query('begin');
  const late=a+'/upload-in-progress.png';
  await uploader.query('insert into storage.objects values($1,$2)',['booking-receipts',late]);
  const pending=start(svc);
  pending.catch(()=>{});
  let blocked=false;
  for(let i=0;i<200&&!blocked;i++){
   blocked=(await db.query("select exists(select 1 from pg_stat_activity where pid<>pg_backend_pid() and wait_event_type='Lock' and query like 'select public.platform_root_merchant_removal_start%') locked")).rows[0].locked;
  }
  await uploader.query('commit');
  assert.equal(blocked,true,'removal must wait for an in-flight Storage transaction');
  assert.ok((await pending).files.some(file=>file.path===late));
 }finally{await db.close();}
});
