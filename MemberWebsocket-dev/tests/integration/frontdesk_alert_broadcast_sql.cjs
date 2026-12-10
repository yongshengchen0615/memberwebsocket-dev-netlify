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
