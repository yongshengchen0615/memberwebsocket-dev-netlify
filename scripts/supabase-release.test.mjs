import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseTarget, loadReleasePlan, migrationSQL, deployBackend } from './supabase-release.mjs';

const sha = 'a'.repeat(40);
const hash = sql => createHash('sha256').update(sql).digest('hex');
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'release-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'MemberWebsocket-dev/supabase');
  mkdirSync(path.join(dir, 'migrations'), { recursive: true });
  mkdirSync(path.join(dir, 'functions/api'), { recursive: true });
  writeFileSync(path.join(dir, 'functions/api/index.ts'), 'Deno.serve(() => new Response("test"));');
  writeFileSync(path.join(dir, 'migrations/20261111134000_legacy.sql'), 'select 1;');
  const baseline = { schemaVersion: 1, through: '20261111134000', historical: { '20261111134000_legacy.sql': hash('select 1;') }, functions: ['api'] };
  writeFileSync(path.join(dir, 'deployment-baseline.json'), JSON.stringify(baseline));
  return { root, dir, baseline, add: (name, sql) => writeFileSync(path.join(dir, 'migrations', name), sql) };
}

test('AC-001 rejects untrusted/case-confused branches and selects only its own project', () => {
  assert.equal(releaseTarget('master').projectRef, 'dbuquirnaskrwcamdxki');
  assert.equal(releaseTarget('Integrated-Marketing-Platform').projectRef, 'bmwhojszsnxliekkhrka');
  for (const branch of ['main', 'develop', 'integrated-marketing-platform', 'constructor', '', undefined]) assert.throws(() => releaseTarget(branch), /RELEASE_BRANCH/);
});

test('AC-002 only new migrations enter the deployment plan', t => {
  const f = fixture(t);
  f.add('20261116000100_add.sql', 'create table example(id int);');
  const plan = loadReleasePlan(f.root);
  assert.deepEqual(plan.migrations.map(x => x.filename), ['20261116000100_add.sql']);
  assert.equal(plan.migrations[0].checksum, 'a77decac6dfe6e39d386184d172d16b672f3c8cb8289bde74548b4adbb33c789');
});

test('AC-002 rejects changed/deleted historical files, backdated and duplicate versions', t => {
  for (const change of [
    f => f.add('20261111134000_legacy.sql', 'delete from members;'),
    f => rmSync(path.join(f.dir, 'migrations/20261111134000_legacy.sql')),
    f => f.add('20261010000000_backfill.sql', 'select 2;'),
    f => { f.add('20261116000100_a.sql', 'select 1;'); f.add('20261116000100_b.sql', 'select 2;'); },
  ]) { const f = fixture(t); change(f); assert.throws(() => loadReleasePlan(f.root), /HISTORICAL|BACKDATED|DUPLICATE/); }
});

test('AC-006 transaction escapes in new SQL are rejected but function bodies and comments are valid', t => {
  const f = fixture(t);
  for (const sql of ['COMMIT; select 1;', 'begin; select 1; end;', 'START TRANSACTION; select 1;', '/* nested /* comment */ */ rollback;', 'select 1; PREPARE TRANSACTION \'escape\';']) {
    f.add('20261116000100_bad.sql', sql);
    assert.throws(() => loadReleasePlan(f.root), /TRANSACTION_CONTROL/);
  }
  f.add('20261116000100_bad.sql', "-- COMMIT;\nselect 'BEGIN; ROLLBACK;'; DO $body$ BEGIN PERFORM 1; END $body$;");
  assert.equal(loadReleasePlan(f.root).migrations.length, 1);
});

test('AC-008 never selects preview, retired, reset or missing Edge implementations', t => {
  for (const name of ['platform-api-preview', 'test-mode-api', 'sql-full-reset-worker', 'missing']) {
    const f = fixture(t);
    f.baseline.functions.push(name);
    writeFileSync(path.join(f.dir, 'deployment-baseline.json'), JSON.stringify(f.baseline));
    assert.throws(() => loadReleasePlan(f.root), /FUNCTION/);
  }
});

test('AC-006 missing credentials stop before any provider request', async t => {
  const f = fixture(t); let requests = 0;
  await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: '', fetchImpl: async () => { requests++; } }), /CREDENTIAL/);
  assert.equal(requests, 0);
});

test('AC-006 SQL failure/unknown POST result never deploys Edge and provider bodies remain private', async t => {
  for (const fail of [() => new Response('SECRET DATABASE ERROR', { status: 500 }), () => { throw new Error('SECRET NETWORK ERROR'); }]) {
    const f = fixture(t); const writes = []; const edge = [];
    const fetchImpl = async (url, options) => {
      if (options.method === 'GET') return Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
      writes.push(url); return fail();
    };
    await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'secret-token', fetchImpl, deployFunction: async name => edge.push(name) }), error => !/SECRET/.test(error.message) && /DATABASE/.test(error.message));
    assert.equal(writes.length, 1, 'a mutation with unknown outcome must not be retried');
    assert.deepEqual(edge, []);
  }
});

test('AC-006 backend completes only after verified project, committed SQL and every explicit Edge function', async t => {
  const f = fixture(t); const order = [];
  const fetchImpl = async (url, options) => {
    assert.match(url, /^https:\/\/api.supabase.com\/v1\/projects\/dbuquirnaskrwcamdxki/);
    order.push(options.method);
    if (url.endsWith('/functions')) return Response.json([{ slug: 'api', version: 2, status: 'ACTIVE', verify_jwt: false }]);
    if (options.method === 'GET') return Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
    if (JSON.parse(options.body).query.startsWith('SELECT version')) return Response.json([]);
    assert.match(JSON.parse(options.body).query, /pg_advisory_xact_lock/);
    return Response.json([]);
  };
  const result = await deployBackend({ root: f.root, branch: 'master', sha, token: 'private', fetchImpl, deployFunction: async name => order.push(name) });
  assert.deepEqual(order, ['GET', 'POST', 'POST', 'api', 'GET']);
  assert.equal(result.sha, sha);
  assert.equal(result.status, 'backend-ready');
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('AC-009 testing API must prove commit and failure rollback in its own synthetic schema before deployment', async t => {
  const f = fixture(t); const calls = []; let rollbackRequests = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/functions')) return Response.json([{ slug: 'api', version: 2, status: 'ACTIVE', verify_jwt: false }]);
    if (options.method === 'GET') return Response.json({ id: 'bmwhojszsnxliekkhrka', status: 'ACTIVE_HEALTHY' });
    const { query } = JSON.parse(options.body); calls.push(query);
    if (query.includes('to_regnamespace')) return Response.json([{ exists: false }]);
    if (query.startsWith('SELECT marker')) return Response.json([{ marker: 1, partial_table: null }]);
    if (query.includes('SELECT 1/0')) { rollbackRequests++; return new Response('ERROR: 22012: division by zero', { status: 400 }); }
    if (query.includes('BOOKING_DISPATCH_DEPENDENCIES_MISSING')) return Response.json([{ready:true}]);
    return Response.json([]);
  };
  const result = await deployBackend({ root: f.root, branch: 'Integrated-Marketing-Platform', sha, token: 'private', fetchImpl, deployFunction: async () => {} });
  assert.equal(rollbackRequests, 1);
  assert.equal(result.transactionProbe, 'commit-and-rollback-verified');
  const setup = calls.findIndex(q => q.startsWith('BEGIN; CREATE SCHEMA release_probe_'));
  const failed = calls.findIndex(q => q.includes('SELECT 1/0'));
  const cleanup = calls.findIndex(q => q.startsWith('BEGIN; DROP TABLE release_probe_'));
  const migration = calls.findIndex(q => q.includes('CREATE TABLE IF NOT EXISTS deployment_private.schema_releases'));
  assert.ok(setup >= 0 && setup < failed && failed < cleanup && cleanup < migration);
  const health = calls.findIndex(q => q.includes('BOOKING_DISPATCH_DEPENDENCIES_MISSING'));
  assert.ok(health > migration, 'transport recovery follows committed ledger');
});

test('AC-009 transaction probe refuses wrong rollback state or unrelated API errors before migrations', async t => {
  for (const broken of ['state', 'provider']) {
    const f = fixture(t); let deploymentStarted = false, markerReads = 0;
    await assert.rejects(deployBackend({ root: f.root, branch: 'Integrated-Marketing-Platform', sha, token: 'private',
      fetchImpl: async (url, options) => {
        if (options.method === 'GET') return Response.json({ id: 'bmwhojszsnxliekkhrka', status: 'ACTIVE_HEALTHY' });
        const { query } = JSON.parse(options.body);
        if (query.includes('deployment_private.schema_releases')) deploymentStarted = true;
        if (query.includes('to_regnamespace')) return Response.json([{ exists: false }]);
        if (query.startsWith('SELECT marker')) { markerReads++; return Response.json([{ marker: markerReads === 2 ? 2 : 1, partial_table: null }]); }
        if (query.includes('SELECT 1/0')) return new Response(broken === 'provider' ? 'SECRET provider failure' : 'ERROR: 22012: division by zero', { status: 400 });
        return Response.json([]);
      }, deployFunction: async () => { deploymentStarted = true; },
    }), error => /TRANSACTION_PROBE|DATABASE_HTTP/.test(error.message) && !error.message.includes('SECRET'));
    assert.equal(deploymentStarted, false);
  }
});

test('AC-006 failed Edge deployment does not produce a backend-ready result', async t => {
  const f = fixture(t);
  let functionsRead = false;
  await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'token',
    fetchImpl: async (url, options) => {
      if (url.endsWith('/functions')) { functionsRead = true; return Response.json([]); }
      return options.method === 'GET' ? Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' }) : Response.json([]);
    }, deployFunction: async () => { throw new Error('EDGE_TEST_FAILURE'); },
  }), /EDGE_TEST_FAILURE/);
  assert.equal(functionsRead, false);
});

test('AC-006 missing committed ledger or inactive Edge status prevents release readiness', async t => {
  for (const missingLedger of [true, false]) {
    const f = fixture(t);
    f.add('20261116000100_add.sql', 'SELECT 1;');
    const planned = loadReleasePlan(f.root).migrations;
    let deploys = 0;
    await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'token',
      fetchImpl: async (url, options) => {
        if (url.endsWith('/functions')) return Response.json([{ slug: 'api', version: 2, status: 'INACTIVE', verify_jwt: false }]);
        if (options.method === 'GET') return Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
        if (JSON.parse(options.body).query.startsWith('SELECT version')) return Response.json(missingLedger ? [] : planned);
        return Response.json([]);
      }, deployFunction: async () => { deploys++; },
    }), /DATABASE_LEDGER_NOT_COMMITTED|EDGE_READBACK_FAILED/);
    assert.equal(deploys, missingLedger ? 0 : 1);
  }
});

test('AC-001 wrong project identity prevents every write', async t => {
  const f = fixture(t); let count = 0;
  await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'test-token', fetchImpl: async () => { count++; return Response.json({ id: 'bmwhojszsnxliekkhrka', status: 'ACTIVE_HEALTHY' }); } }), /PROJECT_IDENTITY/);
  assert.equal(count, 1);
});

test('migration SQL refuses invalid release identities', () => {
  assert.throws(() => migrationSQL({ migrations: [] }, 'bad'), /COMMIT/);
});

test('AC-BN-006: missing or ambiguous testing transport health refuses all Edge deploys',async t=>{
 const f=fixture(t),events=[];
 const fetchImpl=async(url,options)=>{
  if(options.method==='GET')return Response.json({id:'bmwhojszsnxliekkhrka',status:'ACTIVE_HEALTHY'});
  const query=JSON.parse(options.body).query;events.push(query);
  if(query.includes('to_regnamespace'))return Response.json([{exists:false}]);
  if(query.startsWith('SELECT marker'))return Response.json([{marker:1,partial_table:null}]);
  if(query.includes('SELECT 1/0'))return new Response('ERROR: 22012: division by zero',{status:400});
  if(query.includes('BOOKING_DISPATCH_DEPENDENCIES_MISSING'))return Response.json([{ready:false}]);
  return Response.json([]);
 };
 let deployments=0;
 await assert.rejects(deployBackend({root:f.root,branch:'Integrated-Marketing-Platform',sha,token:'private',fetchImpl,deployFunction:async()=>{deployments++;}}),/BOOKING_DISPATCH_HEALTH_NOT_CONFIRMED/);
 assert.equal(deployments,0);
 assert.equal(events.filter(q=>q.includes('BOOKING_DISPATCH_DEPENDENCIES_MISSING')).length,1,'no unbounded retry on failed health');
});

// Release regression: the last deployed testing ledger entry is 20261124233000.
// Newly introduced calendar migrations must sort after that version because
// the exact-SHA deployer aborts an out-of-order or partially applied ledger.
test('AC-CALENDAR-RELEASE-001: visibility migrations follow the already-published frontdesk migration', () => {
  const plan = loadReleasePlan(path.resolve(import.meta.dirname, '..'));
  const calendarVersions = plan.migrations.filter(item => /_per_(?:item|tenant)_.*visibility\.sql$/.test(item.filename))
    .map(item => item.version).sort();
  assert.deepEqual(calendarVersions, ['20261124234000', '20261124234500']);
  assert.ok(calendarVersions.every(version => version > '20261124233000'), 'avoid live migration ledger OUT_OF_ORDER_MIGRATION');
  assert.ok(calendarVersions[0] < calendarVersions[1], 'public columns/RPC must precede tenant rollout');
});

// AC-TIER-RELEASE-001: the TEST release ledger already includes the atomic
// shared LINE login migration 20261202013000. An unapplied migration with an
// earlier version cannot be added after that without OUT_OF_ORDER_MIGRATION.
test('AC-TIER-RELEASE-001: tier privilege migration sorts after the testing ledger head', () => {
  const plan = loadReleasePlan(path.resolve(import.meta.dirname, '..'));
  const existing = plan.migrations.find(item => item.filename === '20261202013000_atomic_shared_login_admin_notification.sql');
  const tier = plan.migrations.find(item => item.filename === '20261202020000_membership_tier_privilege_toggle.sql');
  assert.ok(existing, 'retain previously deployed atomic shared-login migration');
  assert.ok(tier, 'tier privilege migration must participate in release plan');
  assert.ok(tier.version > existing.version, 'new migration must be later than already-applied Test ledger');
  assert.equal(plan.migrations.some(item => item.filename === '20261202002000_membership_tier_privilege_toggle.sql'), false,
    'never ship the unapplied out-of-order migration');
});

// AC-MEMBER-JOIN-RELEASE-001: the TEST ledger already includes the LINE
// reply retirement migration, so the three unpublished member join notice
// migrations must be an appended suffix, not a gap in the applied prefix.
test('AC-MEMBER-JOIN-RELEASE-001: append all unpublished member join migrations after the applied TEST ledger', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const testPlan = loadReleasePlan(root, 'testing');
  const previous = testPlan.migrations.find(item => item.filename === '20261226010300_mobilerun_reply_retired.sql');
  assert.ok(previous, 'retain the previously applied TEST migration');
  assert.equal(previous.checksum, '7cbe60f32f1ff5206cb9d431eb1f08c81d06d3ea84c2a73c6ffd9b871f63387b');
  const expected = [
    ['20261226010400_member_join_admin_notice_queue.sql', '53c4dc1b918b563c7d3afe13d6498bf44ce4880005959a8ff779702fa65fd1d1'],
    ['20261226010500_member_join_admin_notice_dispatch.sql', 'c4fa6efa0752cd97dfff9416b010470776e65948ae283f249c3466e792f6c6d4'],
    ['20261226010600_member_join_admin_notice_scheduler.sql', '1950edc92c2a00b152bfcaeb819f1db2990a047622d91c59a5f683a71fa1ab58'],
  ];
  const select = plan => plan.migrations.filter(item => /_member_join_admin_notice_(?:queue|dispatch|scheduler)\.sql$/.test(item.filename));
  const join = select(testPlan);
  assert.equal(join.length, 3);
  assert.ok(join.every(item => item.version > previous.version), 'an unpublished migration cannot precede an applied TEST ledger entry');
  assert.deepEqual(join.map(item => [item.filename, item.checksum]), expected,
    'rename only unpublished files; retain exact SQL bytes and dependency order');
  assert.deepEqual(select(loadReleasePlan(root, 'production')).map(item => [item.filename, item.checksum]), expected,
    'existing production plan participation stays unchanged');
});

// If the API cache is not refreshed, PostgreSQL can have the RPC while
// PostgREST returns PGRST202. No new migration is required to refresh it.
test('AC-SORT-RELEASE-002: existing-ledger release still sends one committed schema cache reload', async t => {
  const f = fixture(t); const sqlCalls = [];
  const fetchImpl = async (url, options) => {
    if (options.method === 'GET') {
      return url.endsWith('/functions')
        ? Response.json([{ slug: 'api', version: 2, status: 'ACTIVE', verify_jwt: false }])
        : Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
    }
    const { query } = JSON.parse(options.body);
    sqlCalls.push(query);
    return Response.json([]);
  };
  const result = await deployBackend({ root: f.root, branch: 'master', sha, token: 'private', fetchImpl, deployFunction: async () => {} });
  assert.equal(result.status, 'backend-ready');
  const migrations = sqlCalls.filter(query => query.includes('deployment_private.schema_releases') && query.startsWith('BEGIN;'));
  assert.equal(migrations.length, 1);
  assert.equal((migrations[0].match(/NOTIFY pgrst, 'reload schema';/g) || []).length, 1);
  assert.ok(migrations[0].indexOf('NOTIFY pgrst') < migrations[0].lastIndexOf('COMMIT;'));
});

test('testing sends only new migration bodies after an exact read-only ledger match', async t => {
  for (const drift of [false, true]) {
    const f = fixture(t);
    const applied = 'SELECT 987654321;';
    const pending = 'SELECT 123456789;';
    f.add('20261116000100_first.sql', applied);
    f.add('20261116000200_second.sql', pending);
    const plan = loadReleasePlan(f.root);
    const [first] = plan.migrations;
    let ledgerReads = 0, mutations = 0, deploys = 0;
    const run = deployBackend({
      root: f.root, branch: 'Integrated-Marketing-Platform', sha, token: 'test-token',
      fetchImpl: async (url, options) => {
        if (url.endsWith('/functions')) return Response.json([{ slug: 'api', version: 2, status: 'ACTIVE', verify_jwt: false }]);
        if (options.method === 'GET') return Response.json({ id: 'bmwhojszsnxliekkhrka', status: 'ACTIVE_HEALTHY' });
        const { query, read_only } = JSON.parse(options.body);
        if (query.includes('to_regnamespace')) return Response.json([{ exists: false }]);
        if (query.startsWith('SELECT marker')) return Response.json([{ marker: 1, partial_table: null }]);
        if (query.includes('SELECT 1/0')) return new Response('ERROR: 22012: division by zero', { status: 400 });
        if (query.startsWith("SELECT to_regclass('deployment_private.schema_releases')")) {
          assert.equal(read_only, true);
          return Response.json([{ exists: true }]);
        }
        if (query.startsWith('SELECT version')) {
          assert.equal(read_only, true);
          return Response.json(++ledgerReads === 1 ? [{ ...first, checksum: drift ? '0'.repeat(64) : first.checksum }] : plan.migrations);
        }
        if (query.includes('pg_advisory_xact_lock')) {
          mutations++;
          assert.ok(!query.includes(applied));
          assert.ok(query.includes(pending));
          assert.ok(query.includes(first.checksum));
        }
        if (query.includes('BOOKING_DISPATCH_DEPENDENCIES_MISSING')) return Response.json([{ ready: true }]);
        return Response.json([]);
      },
      deployFunction: async () => { deploys++; },
    });
    if (drift) await assert.rejects(run, /DATABASE_LEDGER_PREFLIGHT_MISMATCH/);
    else assert.equal((await run).status, 'backend-ready');
    assert.equal(ledgerReads, drift ? 1 : 2);
    assert.equal(mutations, drift ? 0 : 1);
    assert.equal(deploys, drift ? 0 : 1);
  }
});

test('Mobilerun relay is not in the protected production release plan', () => {
  const root=path.resolve(import.meta.dirname,'..');
  const prod=loadReleasePlan(root,'production');
  const testPlan=loadReleasePlan(root,'testing');
  assert.equal(prod.functions.includes('mobilerun-booking-relay'),false);
  assert.equal(testPlan.functions.includes('mobilerun-booking-relay'),true);
  const hasRelay = p => p.migrations.some(m=>m.filename==='20261217201700_mobilerun_booking_relay_queue.sql');
  assert.equal(hasRelay(prod),false);
  assert.equal(hasRelay(testPlan),true);
  const hasCancelSnapshot=p=>p.migrations.some(m=>m.filename==='20261218001500_mobilerun_cancel_request_snapshot.sql');
  assert.equal(hasCancelSnapshot(prod),false);
  assert.equal(hasCancelSnapshot(testPlan),true);
  const hasRoutes=p=>p.migrations.some(m=>m.filename==='20261218030128_mobilerun_destination_routes.sql');
  assert.equal(hasRoutes(prod),false);
  assert.equal(hasRoutes(testPlan),true);
  const hasScopedContact=p=>p.migrations.some(m=>m.filename==='20261218085800_mobilerun_contact_authorization.sql');
  assert.equal(hasScopedContact(prod),false);
  assert.equal(hasScopedContact(testPlan),true);
  const relayMigrations=testPlan.migrations.filter(m=>/_mobilerun_.*[.]sql$/.test(m.filename));
  assert.ok(relayMigrations.some(m=>m.filename==='20261219004500_mobilerun_self_serve_activation.sql'),'self-service activation must remain publishable to TEST');
  const forceRooms='20261226150500_mobilerun_force_room_settings.sql';
  assert.equal(relayMigrations.filter(m=>m.filename===forceRooms).length,1,'AC-895-R4-11: include room settings once in TEST');
  assert.ok(!prod.migrations.some(m=>m.filename===forceRooms),'AC-895-R4-11: room settings remain TEST-only');
  for(const name of ['20261226153500_mobilerun_forced_room_pairs.sql','20261226154000_mobilerun_stop_after_room_pairs.sql',
    '20261226161000_mobilerun_terminal_review_quarantine.sql','20261226170000_mobilerun_submission_fingerprint.sql']){
    assert.equal(relayMigrations.filter(m=>m.filename===name).length,1,'AC-895-R4-11: exactly once in TEST '+name);
    assert.ok(!prod.migrations.some(m=>m.filename===name),'AC-895-R4-11: never production '+name);
  }
  const prodNames=new Set(prod.migrations.map(m=>m.filename));
  assert.deepEqual(relayMigrations.filter(m=>prodNames.has(m.filename)).map(m=>m.filename),[],
    'every Mobilerun migration must be absent from the production release plan');

});

test('native root settlement and snapshot dismissal migrations are restricted to the protected TEST release plan', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const testing = loadReleasePlan(root, 'testing');
  const production = loadReleasePlan(root, 'production');
  for (const filename of ['20261220153500_root_native_booking_completion.sql',
    '20261220183000_root_native_receipt_dismiss.sql','20261220190000_root_native_snapshot_register.sql',
    '20261221000000_root_native_booking_no_show.sql','20261221010000_root_native_booking_cancel.sql','20261221020000_root_native_booking_benefits.sql','20261221030000_root_native_completed_booking_correct.sql','20261221040000_root_native_member_grant_notification.sql','20261221050000_technician_line_setting_acl.sql',
    '20261221233001_root_snapshot_dismiss_feature_parity.sql','20261221233101_root_snapshot_register_feature_parity.sql','20261224090000_booking_no_show_remark.sql']) {
    assert.equal(testing.migrations.filter(m => m.filename === filename).length, 1);
    assert.ok(!production.migrations.some(m => m.filename === filename));
  }
  assert.ok(testing.functions.includes('platform-api'));
  assert.ok(testing.functions.includes('booking-receipt-api'));
});

test('AC952 progress is a private TEST-only migration and never a production job', () => {
  const root=path.resolve(import.meta.dirname,'..');
  const name='20261226173500_mobilerun_reply_progress.sql';
  const entries=env=>loadReleasePlan(root,env).migrations.filter(m=>m.filename===name);
  assert.equal(entries('production').length,0);
  const testing=entries('testing');
  assert.equal(testing.length,1);
  assert.doesNotMatch(testing[0].sql,/create\s+(?:or replace\s+)?function\s+public\.|grant\s+execute|cron\.schedule|net\.http_post|confirm_authorized_merchant_booking|insert\s+into\s+\S*notice_outbox/i);
});

test('AC952 service stores manual pairs only on TEST and never starts a worker or booking transaction',()=>{
  const root=path.resolve(import.meta.dirname,'..');
  const entries=env=>loadReleasePlan(root,env).migrations.filter(m=>m.filename==='20261226194000_mobilerun_private_reply_evidence.sql');
  assert.equal(entries('production').length,0);
  const testing=entries('testing');
  assert.equal(testing.length,1);
  assert.doesNotMatch(testing[0].sql,/cron\.schedule|net\.http_post|confirm_authorized_merchant_booking|insert\s+into\s+\S*notice_outbox/i);
});

test('AC952 retention is a TEST-only local cleanup, separate from forwarding and notification schedules',()=>{
  const root=path.resolve(import.meta.dirname,'..');
  const entries=env=>loadReleasePlan(root,env).migrations.filter(m=>m.filename==='20261226200500_mobilerun_manual_reply_retention.sql');
  assert.equal(entries('production').length,0);
  const [cleanup,...extra]=entries('testing');
  assert.ok(cleanup);
  assert.equal(extra.length,0);
  assert.equal(cleanup.sql.match(/cron\.schedule\s*\(\s*'mobilerun-manual-reply-retention',\s*'30 seconds',\s*'select platform_private\.mobilerun_manual_reply_sweep\(\);'/gi)?.length,1);
  assert.match(cleanup.sql,/perform cron\.alter_job\(job_id=>task,active=>false\)/);
  assert.doesNotMatch(cleanup.sql,/net\.http|cron\.unschedule|active\s*(?:=>|:=|=)\s*true|mobilerun_relay_worker|notice_outbox|confirm_authorized_merchant_booking|grant\s+execute/i);
});
