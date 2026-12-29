// Run from the repository root with the existing disposable PG17 CI service
// and local Git history including c81e073b. No tokens, URLs or deployment API.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const {readFileSync, readdirSync} = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const root = process.cwd();
const tests = path.join(root, 'MemberWebsocket-dev/tests/integration');
const database = require(path.join(tests, 'postgres/database.cjs'));
const fixture = require(path.join(tests, 'business-runtime-fixture.cjs'));
const migrations = 'MemberWebsocket-dev/supabase/migrations';
const dir = path.join(root, migrations);
const sql = file => readFileSync(path.join(dir, file), 'utf8');
const git = (...args) => execFileSync('git', args, {
  encoding:'utf8', env:{...process.env, GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0'}
});
const sha256 = s => createHash('sha256').update(s).digest('hex');
const original = 'c81e073bd8a3628ff31c2a9fcf2c5bc1cad359ae';
const baseline = '6c93921590221ef1a6ea30a3ab5fd82acebd6d69';
const through = '20261226010800', end = '20261226041500';
const anchor = "if party>least(cfg.max_party_size,10) then raise exception 'INVALID_PARTY_SIZE';end if;";
const manifest = rows => rows.map(({filename, version, checksum}) => ({filename, version, checksum}));

function plans(loadReleasePlan, head) {
  const release = loadReleasePlan(root, 'testing');
  const green = release.migrations.filter(m => m.version <= end);
  const prefix = green.filter(m => m.version <= through);
  assert.equal(prefix.length, 473);
  assert.equal(prefix.at(-1).version, through);
  assert.equal(green.length, 494);
  assert.equal(green.at(-1).version, end);
  assert.equal(green[473].version, '20261226031000');
  const fix = green[473 + 13];
  assert.equal(fix.version, '20261226040800');
  const file = migrations + '/' + fix.filename;
  assert.equal(sha256(git('show', head + ':' + file)), fix.checksum, 'commit the migration before verifying HEAD');
  const prior = git('show', original + ':' + file);
  const red = green.map(m => m === fix ? {...m, sql:prior, checksum:sha256(prior)} : m);
  // Pin the complete old manifest, including all 493 unchanged files.
  assert.equal(sha256(JSON.stringify(manifest(red))), '335f4fb201ac91d9d6042223e3dbad96bd2cc72f09ce705b90d1ee0528fb5738');
  assert.notEqual(fix.checksum, sha256(prior));
  return {prefix, red, green};
}

async function prepareHistory(db) {
  // The October fixture supplies the merchant snapshot, roles and empty
  // cron tables. Use inert local function signatures for managed extensions.
  await db.exec(`
    create schema if not exists maintenance;
    alter table cron.job add column if not exists command text;
    insert into cron.job(jobid,jobname,active,schedule,command)
      values (1,'platform-business-runtime',false,'* * * * *','select platform_tick_businesses()');
    create schema if not exists net;
    create function net.http_post(url text,body jsonb default '{}',params jsonb default '{}',headers jsonb default '{}',
      timeout_milliseconds int default 5000) returns bigint language sql as $$select 1::bigint$$;
    create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    create function cron.unschedule(text) returns boolean language sql as $$select true$$;
    create function cron.unschedule(bigint) returns boolean language sql as $$select true$$;
    create function cron.alter_job(job_id bigint,schedule text default null,command text default null,
      database text default null,username text default null,active boolean default null) returns void language sql as $$select$$;`);
  const notices = sql('20260914065445_booking_line_notifications.sql');
  const boundary = notices.indexOf('-- Internal function only');
  assert.ok(boundary > 0);
  await db.exec(notices.slice(0, boundary));
  const enqueue = sql('20261003160000_phone_quality_and_member_sent_booking_chat.sql')
    .match(/CREATE OR REPLACE FUNCTION booking_notifications\.enqueue\(\)[\s\S]*?\$function\$[\s\S]*?\$function\$\s*;/);
  assert.ok(enqueue);
  await db.exec(enqueue[0]);
  await db.exec(sql('20261013031302_fix_snapshot_line_member_duration.sql'));
  // Omit the obsolete sandbox reset and the two risk repairs already in the fixture.
  const skip = ['20261024093000','20261025125207','20261029125700'];
  const history = readdirSync(dir).sort().filter(file => {
    const version = file.slice(0, 14);
    return file.endsWith('.sql') && version >= '20261023121931' && version <= '20261111134000' && !skip.includes(version);
  });
  assert.equal(history.length, 38);
  for (const name of history) await db.exec(sql(name));
}

async function syntheticBooking(db, tenant, actor) {
  const shop = tenant.runtime_schema;
  assert.match(shop, /^business_[a-f0-9]{32}$/);
  const one = async (statement, args=[]) => (await db.query(statement.replaceAll('SHOP.', shop+'.'), args)).rows[0];
  const {id:tech} = await one("insert into SHOP.booking_technicians(name,gender,created_by) values('Replay QA','male',$1) returning id",[actor]);
  await one("update SHOP.booking_settings set technician_hours_enabled=true,primary_technician_id=$1,max_party_size=2,slot_interval_minutes=30 where id=1",[tech]);
  await one("insert into SHOP.booking_service_types(name) values('Replay QA')");
  const {id:svc} = await one("insert into SHOP.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Replay QA',30,100,'Replay QA',$1) returning id",[actor]);
  await one("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time) values($1,$2,'18:00','23:00')",[tenant.id,tech]);
  const request = 'PHONE-'+randomUUID();
  const people = [{gender:'male',technicianId:tech,items:[{serviceId:svc,quantity:1}]}];
  const {day} = await one("select ((statement_timestamp() at time zone 'Asia/Taipei')::date+3)::text as day");
  const create = (owner=actor) => one("select SHOP.admin_create_roster_phone_booking($1,$2,$3,'18:00','','mr',null,$4,'Replay QA') v",[request,owner,day,people]);
  const saved = await create();
  assert.equal(saved.v.status, 'confirmed');
  async function checkWriter() {
    await assert.rejects(create('U'+'7'.repeat(32)), /ADMIN_REQUIRED/);
    await db.transaction(async tx => {
      // A competing session owns this request. Replay must still wait on
      // the request lock even when the booking is already persisted.
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[request]);
      await db.exec("begin; set local lock_timeout='250ms'");
      try { await assert.rejects(create(), {code:'55P03'}); }
      finally { await db.exec('rollback'); }
    });
    assert.deepEqual(await create(), saved);
  }
  async function snapshot() {
    const rows = {};
    for (const table of ['SHOP.bookings','SHOP.booking_items','SHOP.booking_participants',
      'SHOP.booking_participant_items','SHOP.booking_participant_reservations','SHOP.booking_audit_events',
      'SHOP.notice_outbox','SHOP.booking_technicians','SHOP.members','platform_private.requests']) {
      rows[table] = await one(`select count(*)::int as n, md5(string_agg(to_jsonb(t)::text, ',' order by to_jsonb(t)::text)) as digest from ${table} t`);
    }
    assert.equal(rows['SHOP.bookings'].n,1);
    return rows;
  }
  const settings = () => one('select to_jsonb(s) as config from SHOP.booking_settings s where id=1');
  return {tech, checkWriter, snapshot, settings};
}

async function inspect(db) {
  const functions = {};
  const signatures = {
    merchant:'platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)',
    root:'public.platform_root_native_phone_booking_create(text,text,text,date,time,text,text,text,jsonb,jsonb,text)',
    core:'platform_private.phone_registration_roster_core(uuid,text,text,date,time,text,text,text,jsonb,text,boolean)',
    planner:'platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)',
    lock:'platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)',
    helper:'platform_private.booking_activity_exclusive_admin_selected(uuid[],jsonb)'
  };
  for (const [key, signature] of Object.entries(signatures)) {
    functions[key] = (await db.query(`
      select p.oid::text, p.proowner::text as owner, p.proacl::text as acl, pg_get_functiondef(p.oid) as def,
        p.prosecdef as definer,
        exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where grantee=0 and a.privilege_type='EXECUTE') as public,
        has_function_privilege('anon',p.oid,'EXECUTE') as anon,
        has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated,
        has_function_privilege('service_role',p.oid,'EXECUTE') as service_role
      from pg_proc p where p.oid=to_regprocedure($1)`,[signature])).rows[0];
  }
  return functions;
}

async function checkEvidence(db, before) {
  for (const [key, length, md5, pos] of [
    ['merchant',606,'48fca769f01fc36ca5f7fab8a4f070d1',0],
    ['core',12015,'f5a900d8d41e1c2a1f4013b9c7be7885',6233]
  ]) {
    const {rows} = await db.query('select length($1::text), md5($1) as md5, strpos($1,$2) as pos', [before[key].def, anchor]);
    assert.deepEqual(rows[0], {length, md5, pos});
    console.log(key, 'length', length, 'md5', md5, 'anchor', pos);
  }
  assert.equal(before.helper, undefined);
}

function checkUpgrade(before, after) {
  for (const [key, fn] of Object.entries(after)) {
    const {def, ...metadata} = fn;
    assert.ok(!fn.public && !fn.anon && !fn.authenticated);
    assert.equal(fn.service_role, key === 'root');
    if (key !== 'helper') {
      const {def:prior, ...oldMetadata} = before[key];
      assert.deepEqual(metadata, oldMetadata, key+' identity, ownership, definer and privileges');
      if (['merchant','root','lock'].includes(key)) assert.equal(def, prior);
    }
  }
  // Require exactly the new designation branch. All authorization, locking,
  // persistence, and request replay code must remain byte-for-byte unchanged.
  const add = `
 if cfg.require_primary_technician and cardinality(cfg.primary_technician_ids)>1 then
  cfg.primary_technician_id:=platform_private.booking_activity_exclusive_admin_selected(cfg.primary_technician_ids,selections);
 end if;`;
  assert.equal(after.core.def, before.core.def.replace(anchor, anchor+add));
  assert.equal(after.planner.def.split('platform_private.booking_activity_exclusive_admin_selected(').length, 2);
}

async function main() {
  const {loadReleasePlan, migrationSQL} = await import(pathToFileURL(path.join(root, 'scripts/supabase-release.mjs')));
  const head = git('rev-parse','HEAD').trim();
  const {prefix, red, green} = plans(loadReleasePlan, head);
  const h = await fixture({...await database(), beforeVisibility:true});
  const {db} = h;
  try {
    const version = (await db.query('show server_version')).rows[0].server_version;
    assert.match(version, /^17\./);
    console.log('PG', version, 'candidate', head, '040800 sha256', green[486].checksum);
    const actor = 'U'+'2'.repeat(32);
    const tenant = await h.approve(actor,'synthetic-only');
    await prepareHistory(db);
    const ledger = async () => (await db.query(`
      select xmin::text as xmin,version,filename,checksum,source_sha,applied_at
      from deployment_private.schema_releases order by version`)).rows;
    await db.exec(migrationSQL({migrations:prefix}, baseline));
    const initial = await ledger();
    assert.deepEqual(manifest(initial),manifest(prefix));
    assert.ok(initial.every(row => row.source_sha === baseline));
    assert.equal(new Set(initial.map(row => row.xmin)).size,1);
    console.log('PREFIX', initial.length, 'through', through, 'in one migrationSQL transaction');
    const booking = await syntheticBooking(db,tenant,actor);
    const before = await inspect(db), data = await booking.snapshot(), oldSettings = await booking.settings();
    await checkEvidence(db,before);
    await booking.checkWriter();
    const oldBatch = migrationSQL({migrations:red},original,{verifiedThrough:through});
    try {
      await assert.rejects(db.exec(oldBatch), {
        code:'P0001', message:'BOOKING_ROSTER_WRITE_CONTRACT_CHANGED: '+anchor
      });
    } finally { await db.exec('rollback'); }
    assert.deepEqual(await ledger(),initial);
    assert.deepEqual(await inspect(db),before);
    assert.deepEqual(await booking.snapshot(),data);
    assert.deepEqual(await booking.settings(),oldSettings);
    console.log('RED', original, 'P0001 BOOKING_ROSTER_WRITE_CONTRACT_CHANGED, rollback at 473, no data or catalog changes');

    const batch = migrationSQL({migrations:green},head,{verifiedThrough:through});
    await db.exec(batch);
    const committed = await ledger(), after = await inspect(db);
    assert.deepEqual(committed.slice(0,473),initial);
    assert.deepEqual(manifest(committed),manifest(green));
    assert.ok(committed.slice(473).every(row => row.source_sha === head));
    assert.equal(new Set(committed.slice(473).map(row => row.xmin)).size,1);
    checkUpgrade(before, after);
    await booking.checkWriter();
    assert.deepEqual(await booking.snapshot(),data);
    const settings = await booking.settings();
    assert.equal(settings.config.primary_technician_id,booking.tech);
    assert.deepEqual(settings.config.primary_technician_ids,[booking.tech]);
    console.log('GREEN 473 -> 494, all 21 atomic, ACL, lock contention, denial, idempotency and stored data verified');

    for (const [label, query] of [['same batch',batch],
      ['verified through 494',migrationSQL({migrations:green},head,{verifiedThrough:end})]]) {
      await db.exec(query);
      assert.deepEqual(await ledger(),committed);
      assert.deepEqual(await inspect(db),after);
      assert.deepEqual(await booking.snapshot(),data);
      assert.deepEqual(await booking.settings(),settings);
      console.log('REPLAY', label, '494 unchanged, including xmin and applied_at');
    }
  } finally { await db.close(); }
}

main().catch(error => {
  console.error(error.code || error.name, error.message.slice(0,300));
  console.error(error.stack?.split('\n').filter(line => line.includes(path.basename(__filename))).join('\n'));
  process.exitCode=1;
});
