const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const migrations = path.join(__dirname, '../../supabase/migrations');

const schema = (n) => 'business_1000000000004000800000000000000' + n;
const tenant = (n) => '10000000-0000-4000-8000-00000000000' + n;
const topic = s => 'frontdesk-alert:' + createHash('sha256').update(s).digest('hex');

test('AC-FD-BROADCAST-SQL-001: only committed, narrow booking invalidations; failure and unrelated writes stay isolated', async () => {
 const db = new PGlite();
 try {
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create schema platform_private; create schema realtime;
   create table platform_private.tenants(id uuid primary key,runtime_schema text);
   create table realtime.deliveries(payload jsonb,event text,topic text,private boolean);
   create table realtime.config(enabled boolean);
   insert into realtime.config values(true);
   create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void
   language plpgsql as $$begin
    if not (select enabled from realtime.config) then raise exception 'SIMULATED_REALTIME_UNAVAILABLE';end if;
    insert into realtime.deliveries values($1,$2,$3,$4);end$$;
  `);
  const createBusiness = async n => {
   const s = schema(n);
   await db.exec(`
    create schema ${s};
    create table ${s}.realtime_events(id bigint generated always as identity,scope text,event_type text);
    create table ${s}.bookings(id bigint primary key,status text,private_note text);
    create function ${s}.emit_realtime_invalidation(p_scopes text[],event_name text) returns void language sql
    as $$insert into ${s}.realtime_events(scope,event_type) select unnest($1),$2$$;
   `);
   // Reuse the actual booking-table publisher and wire the actual trigger
   // shape; this exercises the existing booking invalidation in the transaction.
   const historical = fs.readFileSync(path.join(migrations, '20260910_booking_global_hours_multi_service_realtime.sql'), 'utf8');
   await db.exec(historical.match(/create or replace function public\.notify_booking_realtime_change\(\)[\s\S]*?\$\$;/)[0]
     .replace('public.notify_booking_realtime_change',s+'.notify_booking_realtime_change')
     .replace('set search_path = public','set search_path = '+s)
     .replace('public.emit_realtime_invalidation',s+'.emit_realtime_invalidation'));
   await db.exec(`
    create trigger realtime_bookings_change after insert or update or delete on ${s}.bookings
      for each statement execute function ${s}.notify_booking_realtime_change();
    insert into platform_private.tenants values ('${tenant(n)}',null);
    update platform_private.tenants set runtime_schema='${s}' where id='${tenant(n)}';
   `);
  };
  await createBusiness(1);
  const file = fs.readdirSync(migrations).find(n => n.endsWith('_frontdesk_alert_private_broadcast.sql'));
  assert.ok(file, 'broadcast producer migration exists');
  await db.exec(fs.readFileSync(path.join(migrations,file), 'utf8'));
  await createBusiness(2);
  const rows = async () => (await db.query('select * from realtime.deliveries order by ctid')).rows;
  assert.deepEqual(await rows(), [], 'no replay when installing hooks');
  await db.exec(`
   insert into ${schema(1)}.bookings values (1,'pending','private-phone');
   update ${schema(1)}.bookings set private_note='edit' where id=1;
   update ${schema(1)}.bookings set status='confirmed' where id=1;
   insert into ${schema(2)}.bookings values (2,'pending','other-shop');
   update ${schema(2)}.bookings set status='rejected' where id=2;
   update ${schema(2)}.bookings set status='cancelled' where id=2;
  `);
  const invalidation = s => ({payload:{},event:'invalidate',topic:topic(s),private:true});
  assert.deepEqual(await rows(), [...Array(3).fill(invalidation(schema(1))),...Array(3).fill(invalidation(schema(2)))]);
  await db.exec(`
   insert into ${schema(1)}.realtime_events(scope,event_type) values
    ('member','booking.db.bookings.insert'),('admin','booking.db.booking_services.update'),('admin','member.changed');
   begin;
   delete from ${schema(1)}.bookings where id=1;
   rollback;
  `);
  assert.equal((await rows()).length,6);
  await db.exec(`
   update realtime.config set enabled=false;
   update ${schema(1)}.bookings set status='cancelled' where id=1;
  `);
  assert.equal((await db.query(`select status from ${schema(1)}.bookings where id=1`)).rows[0].status,'cancelled');
  assert.equal((await rows()).length,6);
  for (const role of ['anon','authenticated','service_role']) {
   const data = await db.query(`select has_function_privilege($1,'platform_private.frontdesk_alert_publish()','execute') as publish, has_function_privilege($1,'platform_private.frontdesk_alert_install(uuid,text)','execute') as install`, [role]);
   assert.deepEqual(data.rows[0], {publish:false,install:false});
  }
 } finally { await db.close(); }
});

test('AC-FD-BROADCAST-SQL-002: committed access withdrawal invalidates only affected private desk topics', async () => {
 const db = new PGlite();
 try {
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create schema platform_private; create schema realtime;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,expires_at timestamptz,module_line jsonb);
   create table platform_private.frontdesk_staff(id uuid primary key,tenant_id uuid,status text,permission_mode text,access_revoked_before timestamptz,display_name text);
   create table platform_private.merchant_frontdesk_shared_source(singleton boolean,tenant_id uuid,version integer);
   create table platform_private.merchant_frontdesk_shared_choices(tenant_id uuid,source_version integer);
   create table platform_private.shared_frontdesk_portal(singleton boolean,enabled boolean,login_channel_id text,identity_generation integer);
   create table platform_private.shared_frontdesk_staff(id uuid primary key,status text,access_revoked_before timestamptz,display_name text,login_channel_id text,identity_generation integer,line_user_id text);
   create function public.platform_shared_frontdesk_bootstrap(actor text,channel text,issuer text,issued timestamptz)
   returns jsonb language plpgsql as $$begin
    if issuer<>'https://access.line.me' then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
    return jsonb_build_object('staff',(select jsonb_build_object('status',status) from platform_private.shared_frontdesk_staff
      where line_user_id=actor and login_channel_id=channel),'stores',case when exists(
      select 1 from platform_private.shared_frontdesk_staff where line_user_id=actor and login_channel_id=channel and status='approved')
      then '[{"business":"shop-associated"}]'::jsonb else '[]'::jsonb end);
   end$$;
   create table platform_private.shared_frontdesk_grants(tenant_id uuid,staff_id uuid,can_review boolean,can_notify boolean,access_revoked_before timestamptz);
   create table platform_private.shared_frontdesk_stores(tenant_id uuid,enabled boolean,allow_confirm boolean,allow_reject boolean,access_revoked_before timestamptz,allow_notify boolean);
   create table platform_private.shared_frontdesk_merchant_consents(tenant_id uuid,enabled boolean,access_revoked_before timestamptz);
   create table realtime.deliveries(payload jsonb,event text,topic text,private boolean);
   create table realtime.config(enabled boolean);
   insert into realtime.config values(true);
   create function realtime.send(payload jsonb,event text,topic text,private boolean) returns void
   language plpgsql as $$begin
    if not (select enabled from realtime.config) then raise exception 'SIMULATED_REALTIME_UNAVAILABLE';end if;
    insert into realtime.deliveries values($1,$2,$3,$4);end$$;
   insert into platform_private.tenants(id,runtime_schema) values
    ('${tenant(1)}','${schema(1)}'),('${tenant(2)}','${schema(2)}'),('${tenant(3)}','${schema(3)}'),('${tenant(4)}','${schema(4)}');
   insert into platform_private.merchant_frontdesk_shared_source values (true,'${tenant(1)}',2);
   insert into platform_private.merchant_frontdesk_shared_choices values ('${tenant(2)}',2),('${tenant(3)}',1);
   insert into platform_private.frontdesk_staff values ('${tenant(4)}','${tenant(1)}','approved','review',null,'Private local');
   insert into platform_private.shared_frontdesk_portal values (true,true,'32101',1);
   insert into platform_private.shared_frontdesk_staff values ('${tenant(4)}','approved',null,'Private shared','32101',1,'U'||repeat('a',32));
   insert into platform_private.shared_frontdesk_grants values ('${tenant(2)}','${tenant(4)}',true,false,null),('${tenant(3)}','${tenant(4)}',false,true,null);
   insert into platform_private.shared_frontdesk_stores values ('${tenant(2)}',true,true,true,null,true),('${tenant(4)}',true,true,true,null,true);
   update platform_private.tenants set status='active',
    slug=case when id='${tenant(2)}' then 'shop-associated' else 'shop-unassociated' end,
    module_line='{"booking":{"frontdesk":{"pendingRedirectUrl":"https://waiting.example.test/review"}}}'::jsonb
   where id in ('${tenant(2)}','${tenant(4)}');
   insert into platform_private.shared_frontdesk_merchant_consents values ('${tenant(2)}',true,null),('${tenant(4)}',true,null);
  `);
  const file = fs.readdirSync(migrations).find(n => n.endsWith('_frontdesk_access_invalidation.sql'));
  assert.ok(file);
  await db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
  const events=async (expected,access=expected)=>{
   const got=(await db.query('select * from realtime.deliveries order by topic')).rows;
   const packet=(n,kind)=>({payload:{},event:'invalidate',topic:topic(schema(n)).replace('frontdesk-alert:',kind),private:true});
   const want=[...expected.map(n=>packet(n,'frontdesk-alert:')),...access.map(n=>packet(n,'frontdesk-access:'))].sort((a,b)=>a.topic.localeCompare(b.topic));
   assert.deepEqual(got,want);
   await db.exec('truncate realtime.deliveries');
  };
  await events([]);
  await db.exec(`
   update platform_private.frontdesk_staff set display_name='No auth change';
   update platform_private.shared_frontdesk_staff set display_name='No auth change';
   begin;
   update platform_private.frontdesk_staff set status='suspended';
   rollback;
  `);
  await events([]);
  // Per-view authorization still signals only the same authorized tenant
  // topics, including a currently adopted storefront. The event is empty.
  await db.exec(`alter table platform_private.frontdesk_staff
   add column allow_confirmed_bookings boolean not null default true,
   add column allow_modification_review boolean not null default true`);
  await db.exec(fs.readFileSync(path.join(migrations,'20261215152000_frontdesk_booking_view_invalidation.sql'),'utf8'));
  await db.exec('update platform_private.frontdesk_staff set allow_modification_review=false');
  await events([1,2]);
  await db.exec('update platform_private.frontdesk_staff set allow_modification_review=false');
  await events([]);
  const editGrant=fs.readFileSync(path.join(migrations,'20270101153400_frontdesk_booking_edit_grant.sql'),'utf8');
  await db.exec(editGrant.split('do $staff_edit$')[0]);
  await db.exec('do $edit_hint$'+editGrant.split('do $edit_hint$')[1].split("notify pgrst")[0]);
  await db.exec('update platform_private.frontdesk_staff set allow_booking_edit=false');
  await events([1,2]);
  await db.exec('update platform_private.frontdesk_staff set allow_booking_edit=false');
  await events([]);
  await db.exec('update platform_private.frontdesk_staff set allow_booking_edit=true');
  await events([1,2]);
  await db.exec('update platform_private.frontdesk_staff set allow_confirmed_bookings=false,allow_modification_review=true');
  await events([1,2]);
  await db.exec("update platform_private.frontdesk_staff set permission_mode='notify_only'");
  await events([1,2]);
  await db.exec('update platform_private.frontdesk_staff set allow_confirmed_bookings=true');
  await events([]);

  await db.exec("update platform_private.frontdesk_staff set status='suspended'");
  await events([],[1]);
  await db.exec('update platform_private.shared_frontdesk_grants set can_notify=false where not can_review');
  await events([],[3]);
  const review=async (shop,actor='U'+'a'.repeat(32))=>(await db.query(
    "select public.platform_shared_frontdesk_review_entry($1,'32101','https://access.line.me',now(),$2) data",[actor,shop])).rows[0].data;
  assert.equal((await review('shop-associated')).pendingRedirectUrl,undefined,'approved reviewers remain in the workspace');
  await db.exec("update platform_private.shared_frontdesk_staff set status='suspended'");
  await events([2]);
  assert.equal((await review('shop-associated')).pendingRedirectUrl,'https://waiting.example.test/review');
  assert.equal((await review('shop-unassociated')).pendingRedirectUrl,undefined);
  assert.equal((await review('shop-associated','U'+'b'.repeat(32))).pendingRedirectUrl,undefined);
  await db.exec("delete from platform_private.shared_frontdesk_grants where can_review");
  await events([2]);
  await db.query("update platform_private.shared_frontdesk_stores set allow_confirm=false where tenant_id=$1",[tenant(2)]);
  await events([2]);
  await db.query("update platform_private.shared_frontdesk_merchant_consents set enabled=false where tenant_id=$1",[tenant(2)]);
  await events([2]);
  await db.exec("delete from platform_private.merchant_frontdesk_shared_choices where source_version=2");
  await events([2]);
  await db.exec("update realtime.config set enabled=false; delete from platform_private.shared_frontdesk_stores");
  await events([]);
  assert.equal((await db.query('select count(*)::int n from platform_private.shared_frontdesk_stores')).rows[0].n,0);
  for(const role of ['anon','authenticated','service_role']){
   const result=await db.query("select has_function_privilege($1,'platform_private.frontdesk_access_invalidate()','execute') allowed",[role]);
   assert.equal(result.rows[0].allowed,false);
  }
 } finally { await db.close(); }
});
