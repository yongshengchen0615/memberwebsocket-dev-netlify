const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs'),fixture=require('../business-platform-fixture.cjs');
const owner='U'+'2'.repeat(32),manager='U'+'4'.repeat(32),recipient='U'+'9'.repeat(32);
const migration=fs.readFileSync(path.join(__dirname,'../../../supabase/migrations/20261202220000_merchant_admin_recipient_binding.sql'),'utf8');
require('../fixtures/merchant-notification-delivery.cjs')(test,database);
async function setup(t){
 const physical=await database();t.after(()=>physical.db.close());
 const h=await fixture(physical);
 h.tenant=await h.approve(owner,'recipient-pg');
 h.issued=(await h.db.query('select clock_timestamp()::text issued')).rows[0].issued;
 h.one=async(name,args,client=h.db)=>(await client.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args)).rows[0].result;
 h.route=async(tenant,channel)=>h.db.query(`insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
  values($1,'booking','admin','custom',$2,$3,clock_timestamp())`,[tenant.id,channel,{version:1,iv:'a'.repeat(16),data:'b'.repeat(64)}]);
 await h.route(h.tenant,'2010123456');
 h.config=await h.one('platform_notification_recipient_config_save',[owner,h.tenant.id,h.issued,h.tenant.version,'2010123456','2099999999','2099999999-recipient']);
 h.begin=async(actor=owner,hash='a'.repeat(64))=>{
  await h.one('platform_notification_recipient_begin',[actor,h.tenant.id,h.issued,hash]);return hash;
 };
 h.prove=hash=>h.one('platform_notification_recipient_proof_store',[hash,recipient,'2010123456','2099999999']);
 h.finish=(hash,actor=owner,client=h.db)=>h.one('platform_notification_recipient_finish',[actor,h.tenant.id,h.issued,hash],client);
 return h;
}
test('PostgreSQL 17 AC-COMPAT-004: recipient migration upgrades without data loss; backup preserves private bindings and RPC privileges',async t=>{
 const h=await setup(t),hash=await h.begin();await h.prove(hash);await h.finish(hash);
 const before=(await h.db.query('select * from platform_private.merchant_notification_recipients')).rows;
 await h.db.exec(migration);
 assert.deepEqual((await h.db.query('select * from platform_private.merchant_notification_recipients')).rows,before);
 const backup=await h.db.backupRestore();assert.match(backup.checksum,/^[a-f0-9]{64}$/);
 assert.deepEqual((await backup.client.query('select * from platform_private.merchant_notification_recipients')).rows,before);
 const privateTables=(await backup.client.query("select relname,relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='platform_private' and c.relname in ('merchant_admin_grants','merchant_notification_login','merchant_notification_recipients','merchant_notification_challenges')")).rows;
 assert.equal(privateTables.length,4);assert.ok(privateTables.every(r=>r.relrowsecurity));
 const functions=(await backup.client.query("select p.oid::regprocedure::text signature,has_function_privilege('anon',p.oid,'EXECUTE') anon,has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated,has_function_privilege('service_role',p.oid,'EXECUTE') service from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'platform_notification_recipient_%' or p.proname in ('platform_merchant_admin_access_request','platform_merchant_admin_grants_list','platform_merchant_admin_grants_review','platform_notification_delivery_recipient','platform_notification_admin_fanout'))")).rows;
 assert.ok(functions.length>=12);assert.ok(functions.every(r=>!r.anon&&!r.authenticated&&r.service));
 for(const role of ['anon','authenticated']){
  await backup.client.query('set role '+role);
  await assert.rejects(backup.client.query('select * from platform_private.merchant_notification_recipients'),/permission denied/);
  await backup.client.query('reset role');
 }
});
test('PostgreSQL 17 AC-COMPAT-005: two physical sessions consume one proof once and commit one binding and audit event',async t=>{
 const h=await setup(t),hash=await h.begin();await h.prove(hash);
 const first=await h.db.connect(),second=await h.db.connect();
 await first.query('set role service_role');await second.query('set role service_role');
 assert.notEqual((await first.query('select pg_backend_pid() pid')).rows[0].pid,(await second.query('select pg_backend_pid() pid')).rows[0].pid);
 const results=await Promise.allSettled([h.finish(hash,owner,first),h.finish(hash,owner,second)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const denied=results.filter(r=>r.status==='rejected');assert.equal(denied.length,1);
 assert.match(denied[0].reason.message,/NOTIFICATION_BINDING_NOT_VERIFIED/);
 const rows=(await h.db.query('select login_line_user_id,notification_line_user_id,status from platform_private.merchant_notification_recipients')).rows;
 assert.deepEqual(rows,[{login_line_user_id:owner,notification_line_user_id:recipient,status:'active'}]);
 assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='ADMIN_RECIPIENT_BOUND'")).rows[0].n,1);
 assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_challenges where code_hash=$1 and used_at is not null',[hash])).rows[0].n,1);
});
test('PostgreSQL 17 AC-COMPAT-006: tenant, expiry, suspension and provider changes reject stale proofs and preserve isolated data',async t=>{
 const h=await setup(t),other=await h.approve('U'+'3'.repeat(32),'recipient-other');
 const hash=await h.begin();await h.prove(hash);
 await assert.rejects(h.one('platform_notification_recipient_finish',[owner,other.id,h.issued,hash]),/BUSINESS_FORBIDDEN/);
 assert.equal((await h.db.query('select used_at from platform_private.merchant_notification_challenges where code_hash=$1',[hash])).rows[0].used_at,null);
 await h.db.query("update platform_private.merchant_notification_challenges set expires_at=clock_timestamp()-interval '1 second' where code_hash=$1",[hash]);
 await assert.rejects(h.finish(hash),/NOTIFICATION_BINDING_NOT_VERIFIED/);
 assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients')).rows[0].n,0);
 await h.one('platform_merchant_admin_access_request',[manager,h.tenant.id,'Synthetic manager']);
 await assert.rejects(h.begin(manager),/BUSINESS_FORBIDDEN/);
 await h.one('platform_merchant_admin_grants_review',[owner,h.tenant.id,h.issued,manager,'active']);
 const managerHash=await h.begin(manager,'b'.repeat(64));await h.prove(managerHash);await h.finish(managerHash,manager);
 await h.one('platform_merchant_admin_grants_review',[owner,h.tenant.id,h.issued,manager,'suspended']);
 await assert.rejects(h.one('platform_notification_recipient_status',[manager,h.tenant.id,h.issued]),/BUSINESS_FORBIDDEN/);
 await h.one('platform_merchant_admin_grants_review',[owner,h.tenant.id,h.issued,manager,'active']);
 await assert.rejects(h.one('platform_notification_recipient_status',[manager,h.tenant.id,h.issued]),/BUSINESS_FORBIDDEN/);
 const ownerHash=await h.begin(owner,'c'.repeat(64));await h.prove(ownerHash);await h.finish(ownerHash);
 const changed=await h.one('platform_notification_recipient_config_save',[owner,h.tenant.id,h.issued,h.config.version,'2010123456','2088888888','2088888888-new']);
 assert.equal(changed.version,h.config.version+1);
 assert.deepEqual((await h.db.query("select distinct status from platform_private.merchant_notification_recipients where tenant_id=$1",[h.tenant.id])).rows,[{status:'revoked'}]);
 assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_challenges where tenant_id=$1',[h.tenant.id])).rows[0].n,0);
 assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients where tenant_id=$1',[other.id])).rows[0].n,0);
});


test('PostgreSQL 17 AC-RECIPIENT-PROGRESS-001..005: proof progress is private, finite and grants no access',async t=>{
 const h=await setup(t);
 const hash=await h.begin();
 const progress=(actor=owner,key=hash,tenant=h.tenant.id)=>h.one('platform_notification_recipient_progress',[actor,tenant,h.issued,key]);
 assert.deepEqual(await progress(),{state:'pending'});
 const recipientsBefore=(await h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients')).rows[0].n;
 assert.equal(recipientsBefore,0,'progress must not create a recipient');
 await assert.rejects(progress(manager),/BUSINESS_FORBIDDEN/,'pending/unknown manager has no proof access');
 const other=await h.approve('U'+'3'.repeat(32),'recipient-proof-foreign');
 await assert.rejects(progress(owner,hash,other.id),/BUSINESS_FORBIDDEN/,'cross-tenant requests are forbidden');
 assert.deepEqual(await progress(owner,'b'.repeat(64)),{state:'expired'},'unknown challenge is not disclosed');
 await h.prove(hash);
 assert.deepEqual(await progress(),{state:'verified'});
 assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients')).rows[0].n,0,
  'proof status cannot activate notifications');
 await h.finish(hash);
 assert.deepEqual(await progress(),{state:'expired'},'single-use proof cannot be replayed');
 const expiring=await h.begin(owner,'c'.repeat(64));
 await h.db.query("update platform_private.merchant_notification_challenges set expires_at=clock_timestamp()-interval '1 second' where code_hash=$1",[expiring]);
 assert.deepEqual(await progress(owner,expiring),{state:'expired'});
 const stale=await h.begin(owner,'d'.repeat(64));
 await h.db.query("update platform_private.module_notification_routes set channel_id='2010123499' where tenant_id=$1 and feature='booking' and purpose='admin'",[h.tenant.id]);
 assert.deepEqual(await progress(owner,stale),{state:'stale'});
 const roles=(await h.db.query("select has_function_privilege('anon','public.platform_notification_recipient_progress(text,uuid,timestamptz,text)','EXECUTE') anon,has_function_privilege('authenticated','public.platform_notification_recipient_progress(text,uuid,timestamptz,text)','EXECUTE') authenticated,has_function_privilege('service_role','public.platform_notification_recipient_progress(text,uuid,timestamptz,text)','EXECUTE') service")).rows[0];
 assert.deepEqual(roles,{anon:false,authenticated:false,service:true});
});

test('AC449-CLAIM public grants use one argument, preserve delivery state and remain service-only',async t=>{
 const {db}=await database();
 t.after(()=>db.close());
 const source=fs.readFileSync(path.join(__dirname,'../../../supabase/migrations/20260910_add_grant_notification_schedule_calendar_bonus.sql'),'utf8');
 const schema=source.indexOf('create table if not exists public.scheduled_grant_messages');
 const end=source.indexOf('create or replace function public.save_calendar_item_with_bonus');
 const claim=source.indexOf('create or replace function public.claim_due_grant_messages');
 assert.ok(schema>=0&&end>schema&&claim>end);
 await db.exec('create table public.members(id uuid primary key)');
 await db.exec(source.slice(schema,end));
 await db.exec(source.slice(claim));
 const id=crypto.randomUUID();
 await db.query('insert into public.members(id) values($1)',[id]);
 await db.query(`insert into public.scheduled_grant_messages
   (schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,created_by)
   values($1,$2,$3,$4,now(),'Synthetic grant',$5)`,
   ['SGM-'+crypto.randomUUID().replaceAll('-',''),crypto.randomUUID(),id,'U'+'6'.repeat(32),owner]);
 const stmt='select status,attempt_count from public.claim_due_grant_messages(p_limit=>20)';
 const execute=(role,sql)=>db.transaction(async tx=>{
   await tx.exec('set local role '+role);
   return (await tx.query(sql)).rows;
 });
 for(const role of ['anon','authenticated']){
   await assert.rejects(execute(role,stmt),{code:'42501'});
 }
 await assert.rejects(execute('service_role',
   'select * from public.claim_due_grant_messages(p_limit=>20,p_include_friend_coupon=>true)'),{code:'42883'});
 assert.deepEqual((await db.query('select status,attempt_count from public.scheduled_grant_messages')).rows,
   [{status:'pending',attempt_count:0}]);
 const results=await Promise.all([execute('service_role',stmt),execute('service_role',stmt)]);
 assert.deepEqual(results.flat(),[{status:'sending',attempt_count:1}]);
 assert.deepEqual(await execute('service_role',stmt),[]);
});
