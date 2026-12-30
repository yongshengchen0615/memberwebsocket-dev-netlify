const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(path.resolve(__dirname, '../../supabase/migrations/20261031090000_member_booking_reminder_choice.sql'), 'utf8');
const memberId = '10000000-0000-4000-8000-000000000001';
const memberLine = 'U' + 'a'.repeat(32);

test('AC-002: existing and future tenant reminder messages preserve text, bounds, rollback and permissions', async () => {
  const db = new PGlite();
  try { await require('./fixtures/reminder-message-contract.cjs')(db); }
  finally { await db.close(); }
});

test('booking reminder SQL migration: atomic preferences, idempotency, opt-out and dispatch gate', async t => {
  const pg = process.env.CI === 'true' && process.env.POSTGRES_TEST_PORT
    ? await require('./postgres/database.cjs')() : null;
  const db = pg?.db ?? new PGlite();
  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  const one = async (sql, params = []) => (await rows(sql, params))[0];
  try {
    await db.exec(`
${pg?.rolesCreated ? '' : 'create role anon; create role authenticated; create role service_role;'}
create schema booking_notifications;
create table public.members(id uuid primary key, line_user_id text, is_test_account boolean not null default false);
create table public.booking_settings(id integer primary key, reminder_enabled boolean not null default false, reminder_time time not null default '18:00');
create table public.bookings(
  id uuid primary key default gen_random_uuid(), request_id text unique not null,
  member_id uuid references public.members(id), status text not null default 'confirmed',
  start_at timestamp without time zone, cancellation_requested_at timestamptz
);
create table booking_notifications.config(id boolean primary key default true, enabled boolean not null);
create table booking_notifications.outbox(
  id uuid primary key default gen_random_uuid(), booking_id uuid not null,
  event_key text not null, channel text, recipient text, message_text text,
  reminder_start_at timestamp without time zone, next_attempt_at timestamptz,
  status text not null default 'pending', attempt_count integer not null default 0,
  first_attempt_at timestamptz, last_error text
);
create unique index outbox_day_before_reminder_once
  on booking_notifications.outbox(event_key) where event_key ~ ':reminder:day_before$';
insert into public.members(id,line_user_id) values ('${memberId}', '${memberLine}');
insert into public.booking_settings(id,reminder_enabled,reminder_time) values (1,true,'14:30');
insert into booking_notifications.config(id,enabled) values (true,true);
insert into public.bookings(request_id,member_id,start_at)
  values ('BOOK-before-migration', '${memberId}',
   (now() at time zone 'Asia/Taipei')::date + interval '3 days 10 hours');
create function public.create_booking_bundle_with_benefits_request(
  p_request_id text, p_member_id uuid, p_booking_date date, p_start_time time,
  p_items jsonb, p_member_note text, p_benefits jsonb
) returns public.bookings language plpgsql as $stub$
declare result public.bookings;
begin
  select * into result from public.bookings where request_id = p_request_id;
  if found then return result; end if;
  insert into public.bookings(request_id,member_id,status,start_at)
    values(p_request_id,p_member_id,'confirmed',p_booking_date + p_start_time)
    returning * into result;
  return result;
end $stub$;
`);
    await db.exec(migration);
    const tomorrow = (await one("select ((now() at time zone 'Asia/Taipei')::date + 1)::text d")).d;
    const future = (await one("select ((now() at time zone 'Asia/Taipei')::date + 3)::text d")).d;
    const call = (key, enabled, time, date = future) => db.query(
      'select (public.create_booking_bundle_with_benefits_reminder($1,$2,$3,$4,$5,$6,$7,$8,$9)).*',
      [key, memberId, date, '10:00', '[]', '', '[]', enabled, time]
    );

    await t.test('existing confirmed reservations inherit prior settings; new reservations start opted out', async () => {
      const historic = await one("select reminder_enabled,reminder_time::text from public.bookings where request_id='BOOK-before-migration'");
      assert.equal(historic.reminder_enabled, true);
      assert.match(historic.reminder_time, /^14:30/);
      const created = (await call('BOOK-remind-off-01', false, '18:00')).rows[0];
      assert.equal(created.reminder_enabled, false);
      assert.match(created.reminder_time, /^18:00/);
    });

    let active;
    await t.test('enabled consent persists; identical retries are idempotent and changed retry is rejected', async () => {
      active = (await call('BOOK-remind-on-01', true, '20:15')).rows[0];
      assert.equal(active.reminder_enabled, true);
      assert.match(active.reminder_time, /^20:15/);
      assert.equal((await call('BOOK-remind-on-01', true, '20:15')).rows[0].id, active.id);
      await assert.rejects(call('BOOK-remind-on-01', false, '20:15'), /REQUEST_ID_CONFLICT/);
      assert.equal((await one("select count(*)::int n from public.bookings where request_id='BOOK-remind-on-01'")).n, 1);
    });

    await t.test('invalid seconds and late day-before time roll back the booking creation', async () => {
      await assert.rejects(call('BOOK-remind-bad-01', true, '19:00:01'), /INVALID_BOOKING_REMINDER/);
      await assert.rejects(call('BOOK-remind-late-01', true, '00:00', tomorrow), /REMINDER_TIME_PASSED/);
      assert.equal((await one("select count(*)::int n from public.bookings where request_id like 'BOOK-remind-bad-%' or request_id like 'BOOK-remind-late-%'")).n, 0);
    });

    await t.test('sync respects each booking time and ignores old global flag', async () => {
      await db.exec("update public.booking_settings set reminder_enabled=false,reminder_time='07:00' where id=1");
      await rows("update public.bookings set start_at = $1::date + time '10:00',reminder_time='00:00' where id=$2", [tomorrow, active.id]);
      await db.query("select booking_notifications.sync_day_before_reminders()");
      const queued = await one('select * from booking_notifications.outbox where booking_id=$1', [active.id]);
      assert.equal(queued.status, 'pending');
      assert.ok(queued.next_attempt_at, 'scheduled timestamp must be present');
      assert.match(queued.message_text, /預約提醒/);
    });

    await t.test('dispatch re-check permits due reminder but suppresses a subsequently opted-out booking', async () => {
      const queued = await one('select id from booking_notifications.outbox where booking_id=$1', [active.id]);
      await rows("update booking_notifications.outbox set status='sending',attempt_count=1 where id=$1", [queued.id]);
      assert.equal((await one('select public.skip_invalid_booking_reminder($1,1) valid', [queued.id])).valid, false);
      await rows('update public.bookings set reminder_enabled=false where id=$1', [active.id]);
      assert.equal((await one('select public.skip_invalid_booking_reminder($1,1) suppressed', [queued.id])).suppressed, true);
      assert.equal((await one('select status from booking_notifications.outbox where id=$1', [queued.id])).status, 'skipped');
    });

    await t.test('AC-LEAD: integer hours persist transactionally and idempotent retries cannot change them', async () => {
      await db.exec(`create schema platform_private;
        create table platform_private.tenants(id uuid primary key,runtime_schema text not null);`);
      const rollout = fs.readFileSync(path.resolve(__dirname,
        '../../supabase/migrations/20261031095500_business_booking_reminder_rollout.sql'),'utf8');
      await db.exec(rollout.split('-- Upgrade existing tenants.')[0]);
      // The fixture's earlier provisioner creates isolated tenant tables and
      // executes the actual existing reminder installer (no LINE transport).
      await db.exec(`create function public.platform_provision_business(p_id uuid)
      returns void language plpgsql as $fixture$
      declare scope text; source text;
      begin
        select runtime_schema into strict scope from platform_private.tenants where id=p_id;
        execute format('create schema %I',scope);
        execute format('create table %I.members(like public.members including all)',scope);
        execute format('create table %I.bookings(like public.bookings including all)',scope);
        execute format('alter table %I.bookings drop column if exists reminder_lead_hours',scope);
        execute format('create table %I.booking_settings(like public.booking_settings including all)',scope);
        execute format('create table %I.notice_outbox(like booking_notifications.outbox including all)',scope);
        execute format('create table %I.notice_config(like booking_notifications.config including all)',scope);
        execute format('insert into %I.notice_config values(true,true)',scope);
        select pg_get_functiondef('public.create_booking_bundle_with_benefits_request(text,uuid,date,time,jsonb,text,jsonb)'::regprocedure) into source;
        execute replace(source,'public.',format('%I.',scope));
        perform platform_private.install_booking_reminder(scope);
      end $fixture$;`);
      await db.exec(`insert into platform_private.tenants values
        ('40000000-0000-4000-8000-000000000001','business_${'a'.repeat(32)}'),
        ('40000000-0000-4000-8000-000000000002','business_${'b'.repeat(32)}');
        select public.platform_provision_business('40000000-0000-4000-8000-000000000001');`);
      await db.exec(fs.readFileSync(path.resolve(__dirname,
        '../../supabase/migrations/20261205164553_booking_reminder_lead_hours.sql'),'utf8'));
      const callLead = (requestId, hours, day = future, start = '10:00') => db.query(
        'select (public.create_booking_bundle_with_benefits_reminder($1,$2,$3,$4,$5,$6,$7,true,$8,$9)).*',
        [requestId,memberId,day,start,'[]','','[]','18:00',hours]);
      const oneHour=(await callLead('BOOK-lead-01',1)).rows[0];
      assert.equal(oneHour.reminder_lead_hours,1);
      assert.equal((await callLead('BOOK-lead-01',1)).rows[0].id,oneHour.id);
      await assert.rejects(callLead('BOOK-lead-01',2),/REQUEST_ID_CONFLICT/);
      assert.equal((await callLead('BOOK-lead-24',24)).rows[0].reminder_lead_hours,24);
      await assert.rejects(callLead('BOOK-lead-bad',25),/INVALID_BOOKING_REMINDER/);
      await assert.rejects(callLead('BOOK-lead-zero',0),/INVALID_BOOKING_REMINDER/);
      await assert.rejects(callLead('BOOK-lead-late',24,(await one("select (now() at time zone 'Asia/Taipei')::date::text as d")).d),/REMINDER_TIME_PASSED/);
      assert.equal((await one("select count(*)::int n from public.bookings where request_id in ('BOOK-lead-bad','BOOK-lead-zero','BOOK-lead-late')")).n,0);
      assert.equal((await one("select reminder_lead_hours from public.bookings where request_id='BOOK-before-migration'")).reminder_lead_hours,null);
      assert.equal((await call('BOOK-legacy-still-works',true,'07:30')).rows[0].reminder_lead_hours,null);
      const signature='public.create_booking_bundle_with_benefits_reminder(text,uuid,date,time,jsonb,text,jsonb,boolean,time,integer)';
      assert.equal((await one("select has_function_privilege('authenticated',$1,'execute') as allowed",[signature])).allowed,false);
    });

    await t.test('AC-LEAD: same key in old and future merchant schemas does not share preferences or outbox', async () => {
      const a='business_'+'a'.repeat(32), b='business_'+'b'.repeat(32);
      await rows("select public.platform_provision_business('40000000-0000-4000-8000-000000000002')");
      for(const [scope,hours,line] of [[a,1,memberLine],[b,24,'U'+'b'.repeat(32)]]) {
        await rows(`insert into ${scope}.members(id,line_user_id) values($1,$2)`,[memberId,line]);
        const booking=await one(`select (${scope}.create_booking_bundle_with_benefits_reminder(
          $1,$2,$3,$4,$5,$6,$7,true,$8,$9)).*`,['BOOK-same-tenant-key',memberId,future,'10:00','[]','','[]','18:00',hours]);
        assert.equal(booking.reminder_lead_hours,hours);
        await rows(`update ${scope}.bookings set start_at=(now() at time zone 'Asia/Taipei')+interval '8 hours' where id=$1`,[booking.id]);
        if(scope===b) {
          await rows(`update ${scope}.notice_config set enabled=false`);
          await rows(`select ${scope}.notice_sync_day_before_reminders()`);
          assert.deepEqual(await rows(`select booking_id from ${scope}.notice_outbox`),[]);
          await rows(`update ${scope}.notice_config set enabled=true`);
        }
        await rows(`select ${scope}.notice_sync_day_before_reminders()`);
        assert.deepEqual(await rows(`select booking_id,recipient from ${scope}.notice_outbox`),[{booking_id:booking.id,recipient:line}]);
        await assert.rejects(rows(`select platform_private.install_booking_reminder_lead_hours($1)`,['pg_catalog']),/BUSINESS_SCHEMA_INVALID/);
      }
    });

    await t.test('AC-LEAD: reschedule shares one outbox row, worker rechecks due time, and cancellation suppresses it', async () => {
      const result=await one(`update public.bookings set start_at=(now() at time zone 'Asia/Taipei')+interval '40 minutes'
        where request_id='BOOK-lead-01' returning id`);
      await db.query('select booking_notifications.sync_day_before_reminders()');
      const first=await one(`select q.id,q.status,q.next_attempt_at=b.start_at at time zone 'Asia/Taipei'-interval '1 hour' as correct
        from booking_notifications.outbox q join public.bookings b on b.id=q.booking_id where b.id=$1`,[result.id]);
      assert.equal(first.status,'pending');
      assert.equal(first.correct,true);
      await rows(`update public.bookings set start_at=(now() at time zone 'Asia/Taipei')+interval '2 hours' where id=$1`,[result.id]);
      await db.query('select booking_notifications.sync_day_before_reminders()');
      assert.deepEqual(await rows('select id from booking_notifications.outbox where booking_id=$1',[result.id]),[{id:first.id}]);
      await rows("update booking_notifications.outbox set status='sending',attempt_count=1 where id=$1",[first.id]);
      assert.equal((await one('select public.skip_invalid_booking_reminder($1,1) as suppress',[first.id])).suppress,true);
      await rows("update booking_notifications.outbox set status='pending',attempt_count=0 where id=$1",[first.id]);
      await rows(`update public.bookings set start_at=(now() at time zone 'Asia/Taipei')+interval '40 minutes' where id=$1`,[result.id]);
      await db.query('select booking_notifications.sync_day_before_reminders()');
      await rows("update booking_notifications.outbox set status='sending',attempt_count=1 where id=$1",[first.id]);
      assert.equal((await one('select public.skip_invalid_booking_reminder($1,1) as suppress',[first.id])).suppress,false);
      await rows("update public.bookings set cancellation_requested_at=now() where id=$1",[result.id]);
      assert.equal((await one('select public.skip_invalid_booking_reminder($1,1) as suppress',[first.id])).suppress,true);
      assert.equal((await one('select status from booking_notifications.outbox where id=$1',[first.id])).status,'skipped');
      // Even a later edit/retry must not re-send an already accepted booking reminder.
      await rows("update booking_notifications.outbox set status='accepted' where id=$1",[first.id]);
      await rows("update public.bookings set cancellation_requested_at=null where id=$1",[result.id]);
      await db.query('select booking_notifications.sync_day_before_reminders()');
      assert.deepEqual(await rows('select id,status from booking_notifications.outbox where booking_id=$1',[result.id]),
        [{id:first.id,status:'accepted'}]);
    });
    await t.test('AC-LATE-CONFIRM: confirmed transition immediately queues exactly one eligible reminder, without cron',async()=>{
      const existing='business_'+'a'.repeat(32), fresh='business_'+'c'.repeat(32);
      // No transport: these isolated mocks only record the wake request.
      await db.exec(`create table platform_private.reminder_wake_probe(tenant_id uuid);
        create function public.platform_dispatch_booking(p_id uuid) returns boolean language plpgsql as $stub$
        begin insert into platform_private.reminder_wake_probe values(p_id); return true; end $stub$;
        create function booking_notifications.dispatch(p_limit integer) returns integer language plpgsql as $stub$
        begin insert into platform_private.reminder_wake_probe values(null); return 1; end $stub$;`);
      await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261224004900_booking_reminder_late_confirmation.sql'),'utf8'));
      await rows("insert into platform_private.tenants values('40000000-0000-4000-8000-000000000003',$1)",[fresh]);
      await rows("select public.platform_provision_business('40000000-0000-4000-8000-000000000003')");
      await rows(`insert into ${fresh}.members(id,line_user_id) values($1,$2)`,[memberId,'U'+'c'.repeat(32)]);
      for(const scope of ['public',existing,fresh]){
        const outbox=scope==='public'?'booking_notifications.outbox':scope+'.notice_outbox';
        const make=async(key,interval,enabled=true,lead=1)=>await one(`insert into ${scope}.bookings(request_id,member_id,status,start_at,reminder_enabled,reminder_time,reminder_lead_hours)
          values($1,$2,'pending',(now() at time zone 'Asia/Taipei')+$3::interval,$4,'18:00',$5) returning id`,[key,memberId,interval,enabled,lead]);
        const a=await make('late-on','40 minutes'), future=await make('late-future','2 hours'), off=await make('late-off','40 minutes',false,null), elapsed=await make('late-elapsed','-10 minutes'), cancelled=await make('late-cancel','40 minutes');
        for(const row of [a,future,off,elapsed])await rows(`update ${scope}.bookings set status='confirmed' where id=$1`,[row.id]);
        await rows(`update ${scope}.bookings set status='cancelled' where id=$1`,[cancelled.id]);
        const disabled=await make('late-disabled','40 minutes'), requested=await make('late-requested','40 minutes');
        const cfg=scope==='public'?'booking_notifications.config':scope+'.notice_config';
        await rows(`update ${cfg} set enabled=false`);
        await rows(`update ${scope}.bookings set status='confirmed' where id=$1`,[disabled.id]);
        await rows(`update ${cfg} set enabled=true`);
        await rows(`update ${scope}.bookings set cancellation_requested_at=now(),status='confirmed' where id=$1`,[requested.id]);
        const testMember='10000000-0000-4000-8000-000000000002';
        await rows(`insert into ${scope}.members(id,line_user_id,is_test_account) values($1,$2,true)`,[testMember,'U'+'d'.repeat(32)]);
        const synthetic=await make('late-test-account','40 minutes');
        await rows(`update ${scope}.bookings set member_id=$1,status='confirmed' where id=$2`,[testMember,synthetic.id]);
        const result=await rows(`select booking_id,status,next_attempt_at<=now() due from ${outbox} where booking_id in (select value::uuid from jsonb_array_elements_text($1::jsonb))`,[JSON.stringify([a.id,future.id,off.id,elapsed.id,cancelled.id,disabled.id,requested.id,synthetic.id])]);
        assert.deepEqual(result,[{booking_id:a.id,status:'pending',due:true}]);
        await rows(`update ${outbox} set status='accepted',attempt_count=1,first_attempt_at=now() where booking_id=$1`,[a.id]);
        await rows(`update ${scope}.bookings set status='pending' where id=$1`,[a.id]);
        await rows(`update ${scope}.bookings set status='confirmed' where id=$1`,[a.id]);
        assert.deepEqual(await rows(`select status from ${outbox} where booking_id=$1`,[a.id]),[{status:'accepted'}]);
      }
      assert.equal((await one('select count(*)::int n from platform_private.reminder_wake_probe')).n,3);
      await db.exec(`create or replace function booking_notifications.dispatch(p_limit integer) returns integer language plpgsql as $stub$ begin raise exception 'synthetic wake failed'; end $stub$;`);
      const wakeFailed=await one(`insert into public.bookings(request_id,member_id,status,start_at,reminder_enabled,reminder_time,reminder_lead_hours)
       values('late-wake-error',$1,'pending',(now() at time zone 'Asia/Taipei')+interval '40 minutes',true,'18:00',1) returning id`,[memberId]);
      await rows("update public.bookings set status='confirmed' where id=$1",[wakeFailed.id]);
      assert.equal((await one("select status from booking_notifications.outbox where booking_id=$1",[wakeFailed.id])).status,'pending');
    });
  } finally {
    await db.close();
  }
});


test('AC-RM-005: reminder-message SQL migration installs root and tenant columns, keeps isolated edits and is idempotent', async () => {
  const db = new PGlite();
  const migration = fs.readFileSync(path.resolve(__dirname, '../../supabase/migrations/20261102210000_booking_reminder_message_template.sql'), 'utf8');
  const tenantA = 'business_' + 'a'.repeat(32);
  const tenantB = 'business_' + 'b'.repeat(32);
  const one = async sql => (await db.query(sql)).rows[0];
  try {
    await db.exec('create schema platform_private; create table platform_private.tenants(runtime_schema text not null);');
    await db.exec('create table public.booking_settings(id integer primary key); insert into public.booking_settings values(1);');
    for (const tenant of [tenantA, tenantB]) {
      await db.exec('create schema ' + tenant + '; create table ' + tenant + '.booking_settings(id integer primary key); insert into ' + tenant + '.booking_settings values(1);');
      await db.query('insert into platform_private.tenants(runtime_schema) values ($1)', [tenant]);
    }
    await db.exec(migration);
    const initial = await one('select reminder_message from public.booking_settings where id=1');
    assert.match(initial.reminder_message, /請準時到場/);
    assert.equal((await one('select reminder_message from ' + tenantA + '.booking_settings where id=1')).reminder_message, initial.reminder_message);
    await db.query('update ' + tenantA + '.booking_settings set reminder_message=$1 where id=1', ['A 店的提醒']);
    assert.equal((await one('select reminder_message from ' + tenantB + '.booking_settings where id=1')).reminder_message, initial.reminder_message);
    await assert.rejects(db.query('update ' + tenantA + '.booking_settings set reminder_message=$1 where id=1', ['a'.repeat(401)]), /booking_reminder_message_length_check/);
    await db.exec(migration);
    assert.equal((await one('select reminder_message from ' + tenantA + '.booking_settings where id=1')).reminder_message, 'A 店的提醒');
    assert.equal((await one('select reminder_message from ' + tenantB + '.booking_settings where id=1')).reminder_message, initial.reminder_message);
  } finally {
    await db.close();
  }
});

test('AC-LEAD: merchant approval provisions the real legacy installer chain after the relative reminder rollout', async () => {
  const pg = process.env.CI === 'true' && process.env.POSTGRES_TEST_PORT
    ? await require('./postgres/database.cjs')() : null;
  const h = await require('./business-runtime-fixture.cjs')(pg ? { db: pg.db, rolesCreated: pg.rolesCreated } : {});
  const read = name => fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  try {
    await h.db.exec(`
      create schema booking_notifications;
      create table booking_notifications.config(like public.notice_config including all);
      create table booking_notifications.outbox(like public.notice_outbox including all);
      alter table public.booking_settings add column if not exists reminder_enabled boolean not null default false;
      alter table public.booking_settings add column if not exists reminder_time time not null default '18:00';
      create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
    `);
    await h.db.exec(read('20261031090000_member_booking_reminder_choice.sql'));
    await h.db.exec(read('20261028032536_member_invitations.sql'));
    await h.db.exec(read('20261031095500_business_booking_reminder_rollout.sql').split('-- Isolated booking-only tick:')[0]);
    await h.db.exec(read('20261204204600_booking_roster_internal_base_writers.sql').split('create function platform_private.install_')[0]);
    await h.db.exec(read('20261205164400_member_suspended_technician_roster.sql'));
    await h.db.exec(read('20261205164420_member_suspended_technician_writes.sql'));
    await h.db.exec(read('20261205164540_member_booking_edit_comparison.sql').split('do $projection$')[0]);
    const before = await h.approve('U'+'e'.repeat(32),'existing-reminder-shop');
    await h.db.exec(read('20261205164553_booking_reminder_lead_hours.sql'));
    await h.db.exec(read('20261223043000_member_booking_technician_policy.sql').split('-- Root workbench:')[0]);
    await h.db.exec(read('20261224003000_member_primary_onsite_guests.sql'));
    await h.db.exec(read('20261224004900_booking_reminder_late_confirmation.sql'));
    const fresh = await h.approve('U'+'f'.repeat(32),'new-reminder-shop');
    await h.db.query('select public.platform_provision_business($1)', [fresh.id]);
    for (const shop of [before,fresh]) {
      const s = shop.runtime_schema;
      const one = (sql,args=[]) => h.db.query(sql,args).then(r=>r.rows[0]);
      const exact = sig => h.db.query('select pg_get_functiondef($1::regprocedure) as def', [s+'.'+sig]).then(r=>r.rows[0].def);
      const update = 'update_booking_bundle_with_benefits_reminder(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,jsonb,boolean,time';
      const legacy = await exact(update+')');
      const relative = await exact(update+',integer)');
      assert.match(legacy,/NULL::integer/i);
      assert.match(relative,/platform_private\.assert_member_booking_technicians_available\(/);
      assert.match(relative,/assert_member_booking_technician_policy\(/);
      assert.ok(relative.includes(shop.id),'new reminder path must retain the right merchant suspension check');
      assert.match(relative,/platform_private\.member_booking_edit_store\(/);
      assert.ok(relative.includes(s+'.bookings'),'comparison must stay in the provisioned merchant');
      assert.equal((await h.db.query("select count(*)::int n from information_schema.columns where table_schema=$1 and table_name='bookings' and column_name='reminder_lead_hours'",[s])).rows[0].n,1);
      assert.match((await one("select pg_get_functiondef($1::regprocedure) as def",[s+'.notice_sync_day_before_reminders()'])).def,
        /platform_private\.booking_reminder_due\(/);
      await h.db.query(`select ${s}.notice_sync_day_before_reminders()`);
      assert.match(await exact('notice_enqueue_late_confirmed_reminder(uuid)'),/b.id=p_booking/);
      assert.equal((await one("select has_function_privilege('authenticated',$1,'execute') as allowed",[s+'.notice_enqueue_late_confirmed_reminder(uuid)'])).allowed,false);
      assert.equal((await one("select count(*)::int n from pg_trigger t join pg_class c on t.tgrelid=c.oid join pg_namespace n on c.relnamespace=n.oid where n.nspname=$1 and t.tgname='booking_late_reminder_on_confirm'",[s])).n,1);
      const member = (await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
        values($1,'PROVISION-REMINDER','active','active',true) returning id`,[memberLine])).id;
      const tech = (await one(`insert into ${s}.booking_technicians(name,is_active) values('Reminder QA',true) returning id`)).id;
      await one(`update ${s}.booking_settings set primary_technician_id=$1`,[tech]);
      await one(`insert into ${s}.booking_service_types(name) values('Reminder QA')`);
      const service = (await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
        values('Reminder QA',60,100,'Reminder QA',$1) returning id`,[memberLine])).id;
      const reserve = (key,days) => one(`select b.id,b.reminder_lead_hours from ${s}.create_group_booking_with_benefits_reminder_v2(
        $1,$2::uuid,(now() at time zone 'Asia/Taipei')::date+$4::integer,'10:00'::time,$3::jsonb,
        '','member','','','','[]'::jsonb,true,'18:00'::time,3) b`,
      [key,member,JSON.stringify([{technicianId:tech,items:[{serviceId:service,quantity:1}]}]),days]);
      const booking = await reserve('BOOK-provisioned-reminder',5);
      assert.ok(booking.id);
      assert.equal(booking.reminder_lead_hours,3);
      assert.equal((await reserve('BOOK-provisioned-reminder',5)).id,booking.id);
      const readPolicy=()=>one(`select ${s}.admin_member_booking_technician_policy($1,$2,false,null,null) as policy`,[memberLine,memberLine]).then(x=>x.policy);
      const savePolicy=(ids,version)=>one(`select ${s}.admin_member_booking_technician_policy($1,$2,true,$3::timestamptz,$4::jsonb) as policy`,
        [memberLine,memberLine,version,JSON.stringify(ids)]).then(x=>x.policy);
      const initialPolicy=await readPolicy();
      assert.equal(initialPolicy.member.allowedTechnicianIds,null);
      const otherTech=(await one(`insert into ${s}.booking_technicians(name,is_active) values('Different QA',true) returning id`)).id;
      const restricted=await savePolicy([otherTech],initialPolicy.member.updatedAt);
      assert.deepEqual(restricted.member.allowedTechnicianIds,[otherTech]);
      await assert.rejects(savePolicy([tech],initialPolicy.member.updatedAt),/PLATFORM_CONFLICT/);
      await assert.rejects(savePolicy(['90000000-0000-4000-8000-000000000001'],restricted.member.updatedAt),/PLATFORM_INVALID_INPUT/);
      await assert.rejects(reserve('BOOK-disallowed-roster',6),/MEMBER_TECHNICIAN_RESTRICTED/);
      assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-disallowed-roster'`)).n,0);
      assert.equal((await reserve('BOOK-provisioned-reminder',5)).id,booking.id,'old replay retains original booking');
      const allowed=await savePolicy([tech],restricted.member.updatedAt);
      assert.deepEqual(allowed.member.allowedTechnicianIds,[tech]);
      const allowedBooking=await reserve('BOOK-allowed-roster',7);
      assert.ok(allowedBooking.id);
      // A restricted member can name only the allowed primary; the other
      // participant may remain unassigned when merchant permits onsite.
      // The legacy installer fixture predates the separate onsite toggles.
      await one(`alter table ${s}.booking_settings add column if not exists allow_member_onsite_general boolean not null default false, add column if not exists allow_member_onsite_female boolean not null default false`);
      const priorGroupSettings=await one(`select max_party_size,require_primary_technician,allow_member_onsite_general,allow_member_onsite_female from ${s}.booking_settings where id=1`);
      await one(`update ${s}.booking_settings set max_party_size=2,require_primary_technician=true,allow_member_onsite_general=true where id=1`);
      const reserveGroup=(key,days,second)=>one(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2(
        $1,$2::uuid,(now() at time zone 'Asia/Taipei')::date+$4::integer,'10:00'::time,$3::jsonb,
        '','member','','','','[]'::jsonb,true,'18:00'::time,3) b`,
        [key,member,JSON.stringify([{technicianId:tech,items:[{serviceId:service,quantity:1}]},{technicianId:second,items:[{serviceId:service,quantity:1}]}]),days]);
      const onsiteGuest=await reserveGroup('BOOK-primary-onsite-guest',10,null);
      assert.ok(onsiteGuest.id,'allowed primary plus an unnamed onsite guest must be bookable');
      await assert.rejects(reserveGroup('BOOK-primary-unapproved-named-guest',11,otherTech),/MEMBER_TECHNICIAN_RESTRICTED/);
      await one(`update ${s}.booking_settings set allow_member_onsite_general=false where id=1`);
      await assert.rejects(reserveGroup('BOOK-primary-disabled-onsite-guest',12,null),/ONSITE|MEMBER_TECHNICIAN_RESTRICTED/);
      // Check mode eligibility against the actual persisted guest and item,
      // not client-supplied flags. Legacy fixture predates gender columns.
      await one(`alter table ${s}.booking_participants add column if not exists gender text`);
      await one(`alter table ${s}.booking_services add column if not exists female_requires_female_technician boolean not null default false`);
      await one(`update ${s}.booking_participants set gender='female' where booking_id=$1 and position=2`,[onsiteGuest.id]);
      await one(`update ${s}.booking_services set female_requires_female_technician=true where id=$1`,[service]);
      const verifyGuest=()=>one(`select ${s}.assert_member_booking_technician_policy($1,$2)`,[member,onsiteGuest.id]);
      await one(`update ${s}.booking_settings set allow_member_onsite_general=true,allow_member_onsite_female=false where id=1`);
      await assert.rejects(verifyGuest(),/BOOKING_ONSITE_UNAVAILABLE/);
      await one(`update ${s}.booking_settings set allow_member_onsite_general=false,allow_member_onsite_female=true where id=1`);
      await verifyGuest();
      await one(`update ${s}.booking_participants set gender=null where booking_id=$1 and position=2`,[onsiteGuest.id]);
      await assert.rejects(verifyGuest(),/BOOKING_ONSITE_UNAVAILABLE/);
      await one(`update ${s}.booking_services set female_requires_female_technician=false where id=$1`,[service]);
      await one(`update ${s}.booking_settings set allow_member_onsite_general=true where id=1`);
      await verifyGuest();
      await one(`update ${s}.booking_settings set require_primary_technician=false where id=1`);
      await assert.rejects(verifyGuest(),/MEMBER_TECHNICIAN_RESTRICTED/);
      const guardAcl=await one("select has_function_privilege('anon',$1,'EXECUTE') anon,has_function_privilege('authenticated',$1,'EXECUTE') auth,has_function_privilege('service_role',$1,'EXECUTE') service",[s+'.assert_member_booking_technician_policy(uuid,uuid)']);
      assert.deepEqual(guardAcl,{anon:false,auth:false,service:false});

      await one(`update ${s}.booking_settings set max_party_size=$1,require_primary_technician=$2,allow_member_onsite_general=$3,allow_member_onsite_female=$4 where id=1`,[priorGroupSettings.max_party_size,priorGroupSettings.require_primary_technician,priorGroupSettings.allow_member_onsite_general,priorGroupSettings.allow_member_onsite_female]);
      const empty=await savePolicy([],allowed.member.updatedAt);
      assert.deepEqual(empty.member.allowedTechnicianIds,[]);
      await assert.rejects(reserve('BOOK-no-allowed-staff',8),/MEMBER_TECHNICIAN_RESTRICTED/);
      const cleared=await savePolicy(null,empty.member.updatedAt);
      assert.equal(cleared.member.allowedTechnicianIds,null);
      // Native PostgreSQL verifies an actual concurrent policy commit while an
      // online request is in flight. The local PGlite fixture still runs every
      // non-concurrent assertion; no live project participates.
      if(pg){
       const control=await pg.db.connect(),writer=await pg.db.connect();
       const pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;
       let pending;
       await control.query('begin');
       try {
        await control.query(`select ${s}.admin_member_booking_technician_policy($1,$2,true,$3,$4::jsonb)`,
         [memberLine,memberLine,cleared.member.updatedAt,JSON.stringify([otherTech])]);
        pending=writer.query(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2(
          $1,$2::uuid,(now() at time zone 'Asia/Taipei')::date+9,'10:00'::time,$3::jsonb,
          '','member','','','','[]'::jsonb,true,'18:00'::time,3) b`,
          ['BOOK-concurrent-policy',member,JSON.stringify([{technicianId:tech,items:[{serviceId:service,quantity:1}]}])]).then(()=>null,error=>error);
        let waited=false;
        for(let n=0;n<150;n++){
         if((await one('select wait_event_type from pg_stat_activity where pid=$1',[pid]))?.wait_event_type==='Lock'){waited=true;break;}
        }
        assert.equal(waited,true,'the booking must serialize behind the member policy update');
        await control.query('commit');
        const rejection=await pending;
        assert.match(String(rejection?.message),/MEMBER_TECHNICIAN_RESTRICTED/);
        assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-concurrent-policy'`)).n,0);
       } finally {
        await control.query('rollback');
        if(pending)await pending;
       }
       const state=await readPolicy();
       await savePolicy(null,state.member.updatedAt);
      }
      const privilege=await one("select has_function_privilege('anon',$1,'EXECUTE') anon,has_function_privilege('authenticated',$1,'EXECUTE') auth,has_function_privilege('service_role',$1,'EXECUTE') service",[s+'.admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb)']);
      assert.deepEqual(privilege,{anon:false,auth:false,service:true});

      await one(`insert into platform_private.technician_applications(tenant_id,technician_id,status,reapply_allowed)
        values($1,$2,'suspended',false)`,[shop.id,tech]);
      await assert.rejects(reserve('BOOK-suspended-reminder',6),/BOOKING_TECHNICIAN_UNAVAILABLE/);
      assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-suspended-reminder'`)).n,0);
    }
    // New primary-lock policy must be installed for current merchants and
    // automatically inherited through the existing future merchant installer.
    // Old explicit restrictions are not silently broadened.
    await h.db.exec(read('20261223070600_member_booking_primary_lock.sql'));
    const later=await h.approve('U'+'d'.repeat(32),'primary-lock-future-shop');
    await h.db.query('select public.platform_provision_business($1)',[later.id]);
    for(const shop of [before,fresh,later]){
      const s=shop.runtime_schema;
      const one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
      const actor='U'+'b'.repeat(32);
      await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,'PRIMARY-LOCK-QA','active','active',true)`,[actor]);
      const primary=(await one(`insert into ${s}.booking_technicians(name,is_active) values('Primary lock QA',true) returning id`)).id;
      const other=(await one(`insert into ${s}.booking_technicians(name,is_active) values('Other lock QA',true) returning id`)).id;
      await one(`update ${s}.booking_settings set primary_technician_id=$1 where id=1`,[primary]);
      const readPolicy=()=>one(`select ${s}.admin_member_booking_technician_policy($1,$1,false,null,null) policy`,[actor]).then(r=>r.policy);
      const save=(ids,version)=>one(`select ${s}.admin_member_booking_technician_policy($1,$1,true,$2,$3::jsonb) policy`,[actor,version,JSON.stringify(ids)]).then(r=>r.policy);
      // Seed existing explicit deny before a management edit.
      await one(`update ${s}.members set booking_allowed_technician_ids='{}' where line_user_id=$1`,[actor]);
      const initial=await readPolicy();
      assert.equal(initial.primaryTechnicianId,primary,'current same-store primary must be returned by the canonical policy');
      assert.deepEqual(initial.member.allowedTechnicianIds,[],'read cannot silently grant old restricted members');
      await assert.rejects(save([other],initial.member.updatedAt),/PLATFORM_INVALID_INPUT/);
      await assert.rejects(save([],initial.member.updatedAt),/PLATFORM_INVALID_INPUT/);
      const valid=await save([primary,other],initial.member.updatedAt);
      assert.deepEqual(valid.member.allowedTechnicianIds,[primary,other]);
      assert.equal((await save(null,valid.member.updatedAt)).member.allowedTechnicianIds,null);
    }
    // Optional primary is individually persisted, never a change to merchant settings.
    // All current and future runtime schemas must implement both old and new signatures.
    await h.db.exec(read('20261224006000_member_primary_preference.sql').split('-- Root workbench:')[0]);
    // Flush the in-memory fixture's WAL without replacing the live database.
    if(!pg) await h.db.exec('CHECKPOINT');
    const installed=await h.db.query('select id,runtime_schema from platform_private.tenants');
    for(const shop of [before,fresh,later]){
      assert.ok(installed.rows.some(t=>t.id===shop.id&&t.runtime_schema===shop.runtime_schema),
        'each existing merchant must retain its runtime schema');
    }
    const optionalFuture=await h.approve('U'+'7'.repeat(32),'primary-option-future-shop');
    await h.db.query('select public.platform_provision_business($1)',[optionalFuture.id]);
    const fschema=optionalFuture.runtime_schema;
    await h.db.query(`insert into ${fschema}.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,'PRIMARY-LOCK-QA','active','active',true)`,['U'+'b'.repeat(32)]);
    const fprimary=(await h.db.query(`insert into ${fschema}.booking_technicians(name,is_active) values('Primary lock QA',true) returning id`)).rows[0].id;
    await h.db.query(`insert into ${fschema}.booking_technicians(name,is_active) values('Other lock QA',true)`);
    await h.db.query(`update ${fschema}.booking_settings set primary_technician_id=$1 where id=1`,[fprimary]);
    for(const shop of [before,fresh,later,optionalFuture]){
      const s=shop.runtime_schema;
      const one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
      const actor='U'+'b'.repeat(32), peer='U'+'c'.repeat(32);
      const readPolicy=who=>one(`select ${s}.admin_member_booking_technician_policy($1,$2,false,null,null) policy`,[actor,who]).then(r=>r.policy);
      const save=(ids,version,required)=>one(`select ${s}.admin_member_booking_technician_policy($1,$1,true,$2,$3::jsonb,$4::boolean) policy`,[actor,version,JSON.stringify(ids),required]).then(r=>r.policy);
      const primary=(await one(`select primary_technician_id id from ${s}.booking_settings where id=1`)).id;
      const other=(await one(`select id from ${s}.booking_technicians where name='Other lock QA'`)).id;
      await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,'PRIMARY-OPTION-PEER','active','active',true)`,[peer]);
      const initial=await readPolicy(actor);
      assert.equal(initial.member.requirePrimaryTechnician,true);
      const changed=await save([other],initial.member.updatedAt,false);
      assert.equal(changed.member.requirePrimaryTechnician,false);
      assert.equal(changed.primaryTechnicianId,primary);
      assert.deepEqual(changed.member.allowedTechnicianIds,[other]);
      assert.equal((await readPolicy(peer)).member.requirePrimaryTechnician,true);
      assert.equal((await one(`select require_primary_technician from ${s}.booking_settings where id=1`)).require_primary_technician,true);
      await assert.rejects(save([other],initial.member.updatedAt,true),/PLATFORM_CONFLICT/);
      await assert.rejects(save([other],changed.member.updatedAt,true),/PLATFORM_INVALID_INPUT/);
      const legacy=(await one(`select ${s}.admin_member_booking_technician_policy($1,$1,true,$2,$3::jsonb) policy`,[actor,changed.member.updatedAt,JSON.stringify([other])])).policy;
      assert.equal(legacy.member.requirePrimaryTechnician,false);
      assert.equal(legacy.member.updatedAt,changed.member.updatedAt,'unchanged legacy save must not modify version/policy');
      const reenabled=await save([primary,other],legacy.member.updatedAt,true);
      assert.equal(reenabled.member.requirePrimaryTechnician,true);
      assert.equal((await one("select has_function_privilege('authenticated',$1,'execute') as allowed",[s+'.admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb,boolean)'])).allowed,false);
    }
    // The native PostgreSQL CI exercises the complete historical installer
    // chain again for an actually newly approved merchant. The PGlite path
    // already provisions four complete schemas and is memory constrained.
    if(pg){
      for(const n of ['20261224006100_member_optional_date_projection.sql','20261224006300_member_optional_booking_writers.sql','20261224006400_member_primary_persisted_guards.sql','20261224006500_member_optional_legacy_guard.sql','20261226000200_member_primary_first_participant.sql'])await h.db.exec(read(n));
      const latest=await h.approve('U'+'6'.repeat(32),'primary-option-full-chain');
      await h.db.query('select public.platform_provision_business($1)',[latest.id]);
      await h.db.exec('create table if not exists platform_private.admin_qualifications(applicant_line_user_id text,status text)');
      await h.db.query(`insert into platform_private.admin_qualifications(applicant_line_user_id,status) select $1,'approved' where not exists(select 1 from platform_private.admin_qualifications where applicant_line_user_id=$1 and status='approved')`,[latest.owner_line_user_id]);
      const s=latest.runtime_schema,one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
      const actor='U'+'6'.repeat(32);
      const member=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account,booking_require_primary_technician) values($1,'OPTIONAL-NEW','active','active',true,false) returning id`,[actor])).id;
      const main=(await one(`insert into ${s}.booking_technicians(name,is_active) values('New main QA',true) returning id`)).id;
      const other=(await one(`insert into ${s}.booking_technicians(name,is_active) values('New other QA',true) returning id`)).id;
      await one(`update ${s}.booking_settings set primary_technician_id=$1,require_primary_technician=true where id=1`,[main]);
      await one(`insert into ${s}.booking_service_types(name) values('Optional fresh QA')`);
      const service=(await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Optional fresh QA',30,100,'Optional fresh QA',$1) returning id`,[actor])).id;
      const parts=JSON.stringify([{technicianId:other,gender:'male',items:[{serviceId:service,quantity:1}]}]);
      const booking=await one(`select b.id,b.technician_id from ${s}.create_group_booking_with_benefits_reminder_v2('BOOK-fresh-complete-policy',$1,(now() at time zone 'Asia/Taipei')::date+5,'10:00',$2,'','member',null,null,null,'[]',false,'18:00',null::integer) b`,[member,parts]);
      assert.equal(booking.technician_id,other);
      // AC894-604: the actual current 11-argument member writer must roll
      // back a companion-only primary; verify the freshly provisioned guard.
      await one(`update ${s}.members set booking_require_primary_technician=null where id=$1`,[member]);
      await one(`update ${s}.booking_settings set max_party_size=2 where id=1`);
      const group=(key,a,b)=>one(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2($1,$2,(now() at time zone 'Asia/Taipei')::date+7,'10:00',$3,'','member',null,null,null,'[]',false,'18:00',null::integer) b`,[key,member,JSON.stringify([{technicianId:a,gender:'male',items:[{serviceId:service,quantity:1}]},{technicianId:b,gender:'female',items:[{serviceId:service,quantity:1}]}])]);
      await assert.rejects(group('BOOK-894-fresh-companion-only',other,main),/PRIMARY_TECHNICIAN_REQUIRED/);
      assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-894-fresh-companion-only'`)).n,0);
      assert.ok((await group('BOOK-894-fresh-self',main,other)).id);
      assert.equal((await one(`select require_primary_technician from ${s}.booking_settings where id=1`)).require_primary_technician,true);
      assert.equal((await one("select has_function_privilege('service_role',$1,'execute') allowed",[s+'.create_optional_member_booking_request_v2(text,uuid,date,time,jsonb,text,text,text,text,text)'])).allowed,false);
    }
  } finally {
    if(pg) await pg.db.close();
    else await h.db.close();
  }
});

test('optional member legacy transactions keep the actual named technician, replay and tenant isolation',async()=>{
 const pg=process.env.CI==='true'&&process.env.POSTGRES_TEST_PORT?await require('./postgres/database.cjs')():null;
 const h=await require('./business-runtime-fixture.cjs')(pg?{db:pg.db,rolesCreated:pg.rolesCreated}:{});
 const read=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
 try{
  const shop=await h.approve('U'+'8'.repeat(32),'optional-legacy-writer-test'),s=shop.runtime_schema;
  const one=(sql,args=[])=>h.db.query(sql,args).then(r=>r.rows[0]);
  await h.db.exec(`create table if not exists platform_private.admin_qualifications(applicant_line_user_id text,status text);
    insert into platform_private.admin_qualifications select distinct owner_line_user_id,'approved' from platform_private.tenants;
    create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
    alter table ${s}.members add column booking_require_primary_technician boolean,add column booking_allowed_technician_ids uuid[];
    alter table ${s}.booking_settings add column if not exists allow_member_onsite_general boolean not null default false;
    alter table ${s}.bookings add column reminder_enabled boolean not null default false,add column reminder_time time not null default '18:00'`);
  await h.db.exec(read('20261204204600_booking_roster_internal_base_writers.sql').split('create function platform_private.install_')[0]);
  await h.db.exec(read('20261205164400_member_suspended_technician_roster.sql').split('-- The Edge adapter')[0]);
  await h.db.exec(read('20261224006100_member_optional_date_projection.sql'));
  for(const name of ['create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2']){
    const sql=read('20261031090000_member_booking_reminder_choice.sql').match(new RegExp('create or replace function public[.]'+name+'[(][\\s\\S]+?end [$]reminder_wrapper[$];'))[0];
    await h.db.exec(sql.replaceAll('public.',s+'.'));
  }
  await h.db.exec(read('20261224006300_member_optional_booking_writers.sql'));
  const actor='U'+'b'.repeat(32),peer='U'+'c'.repeat(32);
  const primary=(await one(`insert into ${s}.booking_technicians(name,is_active) values('Primary QA',true) returning id`)).id;
  const other=(await one(`insert into ${s}.booking_technicians(name,is_active) values('Other QA',true) returning id`)).id;
  const member=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account,booking_require_primary_technician,booking_allowed_technician_ids) values($1,'OPTIONAL','active','active',true,false,array[$2::uuid]) returning id`,[actor,other])).id;
  const peerId=(await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account) values($1,'REQUIRED','active','active',true) returning id`,[peer])).id;
  await one(`update ${s}.booking_settings set primary_technician_id=$1,require_primary_technician=true where id=1`,[primary]);
  await one(`insert into ${s}.booking_service_types(name) values('Optional transaction QA')`);
  const item=(await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Optional transaction QA',30,100,'Optional transaction QA',$1) returning id`,[actor])).id;
  const selected=tech=>JSON.stringify([{technicianId:tech,gender:'male',items:[{serviceId:item,quantity:1}]}]);
  const make=(id,key,tech,day)=>one(`select b.id,b.technician_id,b.updated_at,b.start_time::text from ${s}.create_group_booking_with_benefits_reminder_v2(
    $1,$2::uuid,(now() at time zone 'Asia/Taipei')::date+$4::integer,'10:00'::time,$3::jsonb,'','member',null,null,null,'[]'::jsonb,false,'18:00'::time) b`,[key,id,selected(tech),day]);
  // Install the current persisted policy and suspension projection, independent of the writer fixture.
  await h.db.exec(`alter table public.members add column if not exists booking_allowed_technician_ids uuid[],add column if not exists booking_require_primary_technician boolean`);
  await h.db.exec(read('20261224003000_member_primary_onsite_guests.sql'));
  await h.db.exec(read('20261205164420_member_suspended_technician_writes.sql').match(/create function platform_private\.member_booking_assignment_snapshot[\s\S]+?\$fn\$;/)[0]);
  await h.db.exec(read('20261224006400_member_primary_persisted_guards.sql'));
  await h.db.exec(read('20261224006500_member_optional_legacy_guard.sql'));
  await h.db.exec(read('20261226000200_member_primary_first_participant.sql'));
  await one('select platform_private.install_member_optional_writers($1,$2)',[shop.id,s]);
  await one('select platform_private.install_member_optional_legacy_guard($1)',[s]);
  const booked=await make(member,'BOOK-optional-legacy',other,5);
  assert.equal(booked.technician_id,other);
  await assert.rejects(one(`select ${s}.create_booking_bundle_request('BOOK-old-optional-ui',$1,(now() at time zone 'Asia/Taipei')::date+8,'10:00',jsonb_build_array(jsonb_build_object('serviceId',$2::uuid,'quantity',1)),'')`,[member,item]),/MEMBER_TECHNICIAN_RESTRICTED/);
  await assert.rejects(make(peerId,'BOOK-required-peer',other,6),/PRIMARY_TECHNICIAN_REQUIRED/);
  // AC894-604: actual persisted writer, not merely the browser/API hint.
  await one(`update ${s}.booking_settings set max_party_size=2 where id=1`);
  const pair=(a,b)=>JSON.stringify([{technicianId:a,gender:'male',items:[{serviceId:item,quantity:1}]},{technicianId:b,gender:'female',items:[{serviceId:item,quantity:1}]}]);
  const makePair=(key,a,b,day)=>one(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2(
   $1,$2::uuid,(now() at time zone 'Asia/Taipei')::date+$4::integer,'10:00'::time,$3::jsonb,'','member',null,null,null,'[]'::jsonb,false,'18:00'::time) b`,[key,peerId,pair(a,b),day]);
  // This compact fixture installs the old reminder wrapper. Exercise the
  // persisted guard on the real generated participant rows in a rollback;
  // the full native installer test below verifies the current writer calls it.
  await h.db.exec('begin');
  try {
   const reversed=await makePair('BOOK-894-companion-only',other,primary,10);
   await assert.rejects(one(`select ${s}.assert_member_booking_technician_policy($1,$2)`,[peerId,reversed.id]),/PRIMARY_TECHNICIAN_REQUIRED/);
  }finally{await h.db.exec('rollback');}
  assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-894-companion-only'`)).n,0);
  const first=await makePair('BOOK-894-self-required',primary,other,10);
  await one(`select ${s}.assert_member_booking_technician_policy($1,$2)`,[peerId,first.id]);

  await assert.rejects(make(member,'BOOK-optional-unlisted',primary,6),/MEMBER_TECHNICIAN_RESTRICTED/);
  assert.equal((await make(member,'BOOK-optional-legacy',other,5)).id,booked.id);
  const updated=await one(`select b.id,b.technician_id,b.start_time::text from ${s}.update_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,'BOOK-optional-edit',$4,(now() at time zone 'Asia/Taipei')::date+5,'11:00'::time,$5::jsonb,'','member',null,null,null,'[]'::jsonb,false,'18:00'::time) b`,[booked.id,booked.updated_at,actor,member,selected(other)]);
  assert.equal(updated.id,booked.id);assert.equal(updated.technician_id,other);assert.equal(updated.start_time,'11:00:00');
  const historical=await one(`update ${s}.bookings set contact_source='custom',contact_surname='王',contact_salutation='mr',contact_phone='0912345678' where id=$1 returning updated_at`,[booked.id]);
  const editedHistorical=await one(`select b.id,b.technician_id from ${s}.update_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,'BOOK-optional-custom-edit',$4,(now() at time zone 'Asia/Taipei')::date+5,'12:00'::time,$5::jsonb,'','custom','王','mr','0912345678','[]'::jsonb,false,'18:00'::time) b`,[booked.id,historical.updated_at,actor,member,selected(other)]);
  assert.equal(editedHistorical.technician_id,other);
  await one(`update ${s}.members set booking_allowed_technician_ids=null where id=$1`,[member]);
  await one(`update ${s}.booking_settings set allow_member_onsite_general=true where id=1`);
  const onsite=await make(member,'BOOK-optional-onsite',null,9);
  assert.equal(onsite.technician_id,null);
  const snapshot=()=>one('select platform_private.member_booking_assignment_snapshot($1,$2,$3,$4) assignments',[shop.id,s,onsite.id,member]);
  assert.deepEqual((await snapshot()).assignments,[]);
  await one(`update ${s}.members set booking_require_primary_technician=true,booking_allowed_technician_ids=null where id=$1`,[member]);
  assert.deepEqual((await snapshot()).assignments,[],'changing preferences does not fabricate historical assignments');
  await assert.rejects(one(`select ${s}.assert_member_booking_technician_policy($1,$2)`,[member,booked.id]),/PRIMARY_TECHNICIAN_REQUIRED/);
  await assert.rejects(make(member,'BOOK-required-again',other,7),/PRIMARY_TECHNICIAN_REQUIRED/);
  assert.equal((await one(`select require_primary_technician from ${s}.booking_settings where id=1`)).require_primary_technician,true);
  assert.equal((await one("select has_function_privilege('service_role',$1,'execute') allowed",[s+'.create_optional_member_booking_request_v2(text,uuid,date,time,jsonb,text,text,text,text,text)'])).allowed,false);
  if(pg){
   // Control and writer use separate native connections; the writer must wait
   // for the same member row and reject the now-mandatory stale selection.
   await one(`update ${s}.members set booking_require_primary_technician=false where id=$1`,[member]);
   const control=await pg.db.connect(),writer=await pg.db.connect();
   let pending;
   try{
    const pid=(await writer.query('select pg_backend_pid() pid')).rows[0].pid;
    await control.query('begin');
    await control.query(`update ${s}.members set booking_require_primary_technician=true where id=$1`,[member]);
    pending=writer.query(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2($1,$2,(now() at time zone 'Asia/Taipei')::date+7,'10:00',$3,'','member',null,null,null,'[]',false,'18:00') b`,['BOOK-optional-concurrent',member,selected(other)]).then(()=>null,e=>e);
    let waited=false;for(let n=0;n<150;n++){if((await one('select wait_event_type from pg_stat_activity where pid=$1',[pid]))?.wait_event_type==='Lock'){waited=true;break;}}
    assert.equal(waited,true);await control.query('commit');
    assert.match(String((await pending)?.message),/PRIMARY_TECHNICIAN_REQUIRED/);
    assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-optional-concurrent'`)).n,0);
   }finally{await control.query('rollback');if(pending)await pending;}
  }
 }finally{await h.db.close()}
});

test('AC-REMINDER-EMPTY: actual member form hides an unavailable reminder choice and restores available times without opting in', async () => {
  const { JSDOM } = require('jsdom');
  const root=path.resolve(__dirname,'../..');
  const dom=new JSDOM(fs.readFileSync(path.join(root,'booking/index.html'),'utf8'),{
    url:'https://example.test/booking/',runScripts:'outside-only',pretendToBeVisual:true
  });
  const w=dom.window;
  const listen=w.addEventListener.bind(w);
  w.addEventListener=(type,...args)=>{if(type!=='DOMContentLoaded')listen(type,...args);};
  w.eval(fs.readFileSync(path.join(root,'booking/app.js'),'utf8').trimEnd().replace(/\}\)\(\);$/, `
    window.__reminder={state,els,refreshReminderOptions,restoreReminderPreference,reminderPreference,reminderError,reminderReviewChanged:typeof reminderReviewChanged==='function'?reminderReviewChanged:null,updateConfirmationAction,confirmBooking};
  })();`));
  try{
    const {state,els,refreshReminderOptions,restoreReminderPreference,reminderPreference,reminderError,reminderReviewChanged,updateConfirmationAction,confirmBooking}=w.__reminder;
    for(const el of w.document.querySelectorAll('[id]'))els[el.id]=el;
    const choose=els.bookingReminderLeadHours, unavailable=els.bookingReminderUnavailable;
    const values=()=>[...choose.options].map(o=>o.value);
    const prefs=()=>JSON.parse(JSON.stringify(reminderPreference()));
    const clock=time=>{state.serverClockEpochMs=Date.parse(time);state.serverClockMonotonicMs=w.performance.now();};
    const slot=(date,time)=>{state.selectedSlot={startAt:date+'T'+time+':00+08:00',startTime:time};};
    clock('2026-12-24T09:30:00+08:00');slot('2026-12-24','10:00');
    refreshReminderOptions('none');
    assert.equal(choose.closest('.booking-reminder-clock').hidden,true);
    assert.equal(unavailable.hidden,false);assert.equal(unavailable.textContent,'本次預約無可用的提醒時間。');
    assert.deepEqual(values(),['none']);assert.deepEqual(prefs(),{reminderEnabled:false});assert.equal(reminderError(),'');
    slot('2026-12-24','12:00');refreshReminderOptions();
    assert.equal(choose.closest('.booking-reminder-clock').hidden,false);assert.equal(unavailable.hidden,true);
    assert.deepEqual(values(),['none','1','2']);assert.deepEqual(prefs(),{reminderEnabled:false});
    refreshReminderOptions('2');state.reminderReviewedPreference=JSON.stringify(prefs());
    clock('2026-12-24T11:00:00+08:00');refreshReminderOptions();
    assert.deepEqual(values(),['none']);assert.deepEqual(prefs(),{reminderEnabled:false});
    assert.equal(reminderReviewChanged(),true,'expired reviewed choice must require explicit review again');
    // Neither an empty nor a selected ticket payload can bypass reminder consent.
    state.selections=[{serviceId:'service'}];els.bookingDate.value='2026-12-24';
    let writes=0;w.BookingSystem={request:async()=>{writes++;throw new Error('unexpected write');}};
    els.bookingConfirmModal.classList.remove('hidden');
    for (const benefits of [[], [{kind:'event',id:'event'}]]) {
      w.BookingBenefits={selectionPayload:()=>benefits};
      updateConfirmationAction();
      await confirmBooking();
      assert.match(els.bookingConfirmMessage.textContent,/提醒時間已更新/);
      // A background ticket read must not erase the reason a different safety check stopped the write.
      for (const ready of [false,true]) {
        w.BookingBenefits.isBookingDateReady=()=>ready;
        w.dispatchEvent(new w.Event('booking:benefits-readiness'));
        assert.equal(els.confirmBookingButton.disabled,Boolean(benefits.length&&!ready));
        assert.match(els.bookingConfirmMessage.textContent,/提醒時間已更新/);
      }
    }
    assert.equal(writes,0);

    slot('2026-12-24','14:00');refreshReminderOptions();
    assert.equal(choose.value,'none','available again never opts the member back in automatically');
    // Preserve an existing valid saved edit setting when slots are temporarily reloading.
    state.editing={bookingId:'owned'};
    const saved={reminderEnabled:true,reminderLeadHours:1};
    restoreReminderPreference(saved);state.selectedSlot=null;refreshReminderOptions();
    slot('2026-12-24','14:00');refreshReminderOptions();
    assert.deepEqual(prefs(),saved);assert.deepEqual(saved,{reminderEnabled:true,reminderLeadHours:1});
    assert.equal(unavailable.hidden,true);
  }finally{dom.window.close();}
});
