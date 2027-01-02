import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseTarget, loadReleasePlan, migrationSQL, productionQueries, deployBackend } from './supabase-release.mjs';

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

test('511 production request byte cap covers JSON escaping and all 468 migrations use one application transaction', () => {
  const plan = loadReleasePlan(path.resolve(import.meta.dirname, '..'));
  const queries = productionQueries(plan, sha);
  assert.ok(queries.length > 2);
  for (const query of queries) assert.ok(Buffer.byteLength(JSON.stringify({query})) <= 512 * 1024);
  for (const q of queries.slice(0,-1)) assert.match(q, /INSERT INTO deployment_private\.release_upload_/);
  const apply = queries.at(-1);
  assert.equal((apply.match(/INSERT INTO deployment_private\.schema_releases/g) || []).length, plan.migrations.length);
  assert.match(apply, /LOCK TABLE .* IN ACCESS EXCLUSIVE MODE/);
  assert.ok(apply.indexOf('DROP TABLE deployment_private.release_upload_') < apply.indexOf('NOTIFY pgrst'));
  assert.throws(() => productionQueries({migrations:[{...plan.migrations[0], sql: '"'.repeat(300000)}]},sha),
    /DATABASE_QUERY_TOO_LARGE/);
});

test('511 partial transport or changed release policy stops before application, without retries or Edge writes', async t => {
  const f = fixture(t);
  for (const n of ['1','2']) f.add('20261116000' + n + '00_stage.sql', '--' + '中'.repeat(99000) + '\nSELECT 1;');
  for (const mode of ['413','revoked','unknown']) {
    const calls = [];
    const fetchImpl = async (_url, {method, body}) => {
      if (method === 'GET') return Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
      calls.push('upload');
      if (!JSON.parse(body).query.includes('INSERT INTO deployment_private.release_upload_')) calls.push('unexpected');
      if (calls.filter(x => x === 'upload').length === 1) return Response.json([]);
      if (mode === 'unknown') throw new Error('response lost');
      return new Response('', {status:413});
    };
    await assert.rejects(deployBackend({root:f.root, branch:'master',sha,token:'synthetic',fetchImpl,
      beforeProductionWrite:async () => {
        calls.push('guard');
        if (mode === 'revoked' && calls.includes('upload')) throw new Error('RELEASE_STOP_PROTECTION');
      }, deployFunction:async () => calls.push('edge')}),
    {message: {413:'DATABASE_HTTP_413', revoked:'RELEASE_STOP_PROTECTION', unknown:'DATABASE_OUTCOME_UNKNOWN_INSPECT_LEDGER'}[mode]});
    assert.deepEqual(calls, ['guard','guard','upload','guard',...(mode === 'revoked' ? [] : ['upload'])]);
  }
});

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
    await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'secret-token',
    beforeProductionWrite: async () => {}, fetchImpl, deployFunction: async name => edge.push(name) }), error => !/SECRET/.test(error.message) && /DATABASE/.test(error.message));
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
  const result = await deployBackend({ root: f.root, branch: 'master', sha, token: 'private',
    beforeProductionWrite: async commit => { assert.equal(commit, sha); order.push('guard'); },
    fetchImpl, deployFunction: async name => order.push(name) });
  assert.deepEqual(order, ['guard', 'GET', 'guard', 'POST', 'POST', 'guard', 'api', 'GET']);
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
    beforeProductionWrite: async () => {},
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
      beforeProductionWrite: async () => {},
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
  await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'test-token', beforeProductionWrite: async () => {}, fetchImpl: async () => { count++; return Response.json({ id: 'bmwhojszsnxliekkhrka', status: 'ACTIVE_HEALTHY' }); } }), /PROJECT_IDENTITY/);
  assert.equal(count, 1);
});

test('migration SQL refuses invalid release identities', () => {
  assert.throws(() => migrationSQL({ migrations: [] }, 'bad'), /COMMIT/);
});

test('production stops at the first changed proof, before SQL or the next Edge write', async t => {
  const f = fixture(t);
  for (const stopAt of [1, 2, 3]) {
    let checks = 0;
    const writes = [];
    await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'fixture',
      beforeProductionWrite: async () => { if (++checks === stopAt) throw new Error('RELEASE_STOP_DEPLOY_CHANGED'); },
      fetchImpl: async (url, options) => {
        if (options.method === 'GET') return Response.json({ id: 'dbuquirnaskrwcamdxki', status: 'ACTIVE_HEALTHY' });
        if (!JSON.parse(options.body).read_only) writes.push('sql');
        return Response.json([]);
      }, deployFunction: async () => writes.push('edge'),
    }), /RELEASE_STOP_DEPLOY_CHANGED/);
    assert.deepEqual(writes, stopAt < 3 ? [] : ['sql']);
  }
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
  const checks = [];
  const result = await deployBackend({ root: f.root, branch: 'master', sha, token: 'private', fetchImpl,
    beforeProductionWrite: async commit => checks.push(commit), deployFunction: async () => {} });
  assert.deepEqual(checks, [sha, sha, sha]);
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
  assert.equal(relayMigrations.filter(m=>m.filename==='20261227081500_mobilerun_quote_source_check.sql').length,1,
    'AC952-QUOTE-04: private source check occurs only once in TEST');
  assert.equal(relayMigrations.filter(m=>m.filename==='20261227092000_mobilerun_oa_submission.sql').length,1,
    'AC-952-OA-BOUND: new submission comparison is TEST-only');
  assert.equal(relayMigrations.filter(m=>m.filename==='20261227100500_mobilerun_oa_supervised_trial.sql').length,1,
    'AC-952-OA-TRIAL: supervised trial is TEST-only');
  for(const file of ['20261227102000_mobilerun_oa_preserve_reminders.sql','20261227102200_mobilerun_oa_native_jump.sql',
  '20261227115700_mobilerun_oa_retention.sql','20261227121600_mobilerun_oa_capture_scope.sql',
  '20261227123300_mobilerun_oa_prearm.sql'])
    assert.equal(relayMigrations.filter(m=>m.filename===file).length,1,'AC-952-OA: reminder, jump, retention, capture and preapproval guards once in TEST');
  const supervised='20261228024925_supervised_llm_reply_confirmation.sql';
  assert.equal(testPlan.migrations.filter(m=>m.filename===supervised).length,1);
  assert.ok(!prod.migrations.some(m=>m.filename===supervised),'AC-513: supervised confirmation grants remain TEST only');
  for(const file of ['20261229141600_line516_scheduled_windows.sql','20261229143000_line516_relay_cycle_recheck.sql']){
    assert.equal(testPlan.migrations.filter(m=>m.filename===file).length,1,'AC516: publish each migration once in TEST');
    assert.ok(!prod.migrations.some(m=>m.filename===file),'AC516: custom windows and warm checks remain TEST only');
  }
  for (const roomScan of [
    '20261229162000_line513_room_scan.sql',
    '20261230031500_line513_bounded_room_recheck.sql',
    '20261230061000_line519_frontdesk_handoff.sql',
    '20261230091500_line519_verified_handoff.sql',
    '20261230105000_line513_skip_reviewed_replies.sql',
    '20261230125200_line513_scheduled_desk_start.sql',
    '20261230141800_line513_message_backtracking.sql',
    '20261231012300_line513_pending_notice.sql',
    '20261231034000_line513_relay_only.sql',
    '20261231053844_line513_forwarding_only.sql',
  ]) {
    assert.equal(testPlan.migrations.filter(m=>m.filename===roomScan).length,1,'AC513-ROOM: deploy once in TEST');
    assert.ok(!prod.migrations.some(m=>m.filename===roomScan),'AC513-ROOM: no production change');
  }
  const ordered='20261226203500_mobilerun_ordered_forwarding.sql';
  assert.equal(relayMigrations.filter(m=>m.filename===ordered).length,1,'AC-895-R4-11: ordered forwarding once in TEST');
  assert.ok(!prod.migrations.some(m=>m.filename===ordered),'AC-895-R4-11: ordered forwarding remains TEST-only');
  const prodNames=new Set(prod.migrations.map(m=>m.filename));
  assert.deepEqual(relayMigrations.filter(m=>prodNames.has(m.filename)).map(m=>m.filename),[],
    'every Mobilerun migration must be absent from the production release plan');

});

test('511 reviewed merchant operations occur exactly once with identical checksums in both plans', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const testing = loadReleasePlan(root, 'testing');
  const production = loadReleasePlan(root, 'production');
  const pinned = (plan, count) => hash(plan.migrations.slice(0, count).map(m => [m.version, m.filename, m.checksum].join('|')).join('\n'));
  // Keep the previous release's full ledger as an immutable prefix in each environment.
  assert.equal(pinned(testing, 520), 'c7d7cfe63ed9b8ae01b4be07e70077e5719bff9f3bf3c49d9409ca2580b70d52');
  assert.equal(pinned(production, 447), '65432696c9ec7e3beb270fd23fdccb66a98119ed9262cdee1175b5d2f5704d85');
  assert.equal(pinned(testing, 530), 'd5ce07da06b759a20b9da70328f6622834d84fee37301b6d1851afbd19ab0d7b');
  assert.equal(pinned(production, 449), 'bdfd6c85d9e7fecc7b1e501483eb46df2d921ec7cdc159a3f888a68936965b03');
  assert.equal(pinned(testing), '335fae898ad64a2705a635d56926be328e36abddf2fc952cd154c38da8926b87');
  assert.equal(pinned(production, 466), '144cfdc64632e9bd8daecd3379fe2cf3a93413d9f44c73c01ff3248fb701530e');
  assert.equal(pinned(production, 467), '08d0b1393b5d64d86c71e8c33e83d382cc5b80767f753e7bb900bde39ed4fdd2');
  assert.equal(pinned(production, 468), 'd6276462d5251cf5b28253a91dbb784d00dd8d4ce6e258fb30487cf16a678c7b');
  const promoted = [
    '20261229150500_friend_ticket_transfer_policy.sql',
    '20261229163000_booking_activity_exclusive_merchant_correction.sql',
    '20261229173047_optional_member_birthday.sql',
    '20261229173140_offer_usable_dates.sql',
    '20261229173141_offer_use_guard.sql',
    '20261229173142_offer_batch_use_guard.sql',
    '20261229173143_membership_reward_settings.sql',
    '20261229173144_membership_reward_first_events.sql',
    '20261229173145_membership_reward_awards.sql',
    '20261229173146_membership_reward_notice_leases.sql',
    '20261229173147_preserve_legacy_activity_rates.sql',
    '20261229173148_activity_usable_service_day.sql',
    '20261229173149_booking_coupon_service_day.sql',
    '20261229173150_enable_offer_usable_dates.sql',
    '20261229173151_keep_membership_reward_rpcs_closed.sql',
    '20261229173152_guard_root_activity_bonus_points.sql',
    '20261230024500_bidirectional_friend_rewards.sql',
    '20261230063000_merchant_realtime_retention_cutoff.sql',
    '20261230094500_platinum_exchange.sql',
  ];
  const defaults = '20261231053845_production_restore_runtime_defaults.sql';
  assert.deepEqual(production.migrations.slice(447,467).map(m => m.filename), [...promoted, defaults]);
  assert.ok(!testing.migrations.some(m => m.filename === defaults));
  for (const filename of [
    ...promoted,
    '20261220153500_root_native_booking_completion.sql',
    '20261220183000_root_native_receipt_dismiss.sql',
    '20261220190000_root_native_snapshot_register.sql',
    '20261221000000_root_native_booking_no_show.sql',
    '20261221010000_root_native_booking_cancel.sql',
    '20261221020000_root_native_booking_benefits.sql',
    '20261221030000_root_native_completed_booking_correct.sql',
    '20261221040000_root_native_member_grant_notification.sql',
    '20261221050000_technician_line_setting_acl.sql',
    '20261221233001_root_snapshot_dismiss_feature_parity.sql',
    '20261221233101_root_snapshot_register_feature_parity.sql',
    '20261222084300_member_direct_cancellation_admin_only.sql',
    '20261224090000_booking_no_show_remark.sql',
  ]) {
    const expected = testing.migrations.filter(m => m.filename === filename);
    assert.equal(expected.length, 1, filename);
    assert.deepEqual(production.migrations.filter(m => m.filename === filename), expected, filename);
  }
  for (const plan of [testing, production]) {
    assert.ok(plan.functions.includes('platform-api'));
    assert.ok(plan.functions.includes('booking-receipt-api'));
  }
});

test('511 production excludes every diagnostic device migration and the TEST login seed', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const prod = loadReleasePlan(root, 'production');
  const testing = loadReleasePlan(root, 'testing');
  const diagnostic = m => /_(?:line513|line519|mobilerun)_/i.test(m.filename) || /platform_private\.mobilerun_|system:line-quoted-reply/i.test(m.sql);
  assert.ok(testing.migrations.filter(m => /_line513_/.test(m.filename)).length >= 11);
  assert.deepEqual(prod.migrations.filter(diagnostic).map(m => m.filename), []);
  const seed = plan => plan.migrations.find(m => m.filename.endsWith('_platform_default_admin_login.sql'));
  assert.match(seed(testing).sql, /2010791619-vhevCvvD/);
  assert.doesNotMatch(seed(prod).sql, /2010791619-vhevCvvD/);
  assert.match(seed(prod).sql, /2011356226-8ztJZFaz/);
  assert.match(seed(prod).sql, /on conflict\(singleton\) do nothing/i);
  assert.notEqual(seed(prod).checksum, seed(testing).checksum);
});

test('511 production supplies the booking column and companion function prerequisites before dependent patches', () => {
  const prod = loadReleasePlan(path.resolve(import.meta.dirname, '..'), 'production');
  const names = prod.migrations.map(m => m.filename);
  for (const suffix of ['booking_calendar_month_limit','member_booking_technician_policy','companion_booking_bonus_settings','companion_booking_settlement','portal_idle_policy','portal_idle_sessions']) {
    const required = names.findIndex(n => n.endsWith('_' + suffix + '.sql'));
    assert.ok(required >= 0 && required < names.findIndex(n => n.endsWith('_booking_activity_exclusive_companion_bonus.sql')), suffix);
  }
});

test('511 rehearsal matches the candidate, fails on missing prerequisites and checks release identity before accessing production', async () => {
  const { loadIsolatedRehearsal, assertReleaseDependencies } = await import('./supabase-release.mjs');
  const root = path.resolve(import.meta.dirname, '..');
  const rehearsal = loadIsolatedRehearsal(root);
  const production = loadReleasePlan(root, 'production');
  const testing = loadReleasePlan(root, 'testing');
  assert.equal(production.migrations.length, 468);
  assert.equal(testing.migrations.length, 556);
  assert.equal(production.functions.length, 32);
  assert.deepEqual(rehearsal, production);
  assert.ok(rehearsal.migrations.every(m => !/_(mobilerun|line513|line519)_|supervised_llm_reply/.test(m.filename)));
  assert.equal(testing.migrations.filter(m => m.filename.endsWith('_platform_default_admin_login.sql')).length, 1);
  assert.throws(() => releaseTarget('rehearsal'), /RELEASE_BRANCH_NOT_ALLOWED/);
  assert.doesNotThrow(() => assertReleaseDependencies(rehearsal));
  assert.doesNotThrow(() => assertReleaseDependencies(testing));
  for (const version of [
    '20261220153500', '20261220190000', '20261221000000', '20261221030000', '20261222084300',
    '20261220183000', '20261223070400',
  ]) {
    const migrations = production.migrations.filter(m => m.version !== version);
    assert.throws(() => assertReleaseDependencies({ migrations }), new RegExp('MISSING_SQL_PREREQUISITE_' + version));
  }
  let requests = 0;
  await assert.rejects(deployBackend({root, branch:'master', sha, token:'synthetic',
    beforeProductionWrite: async () => { throw new Error('RELEASE_STOP_BINDING'); },
    fetchImpl: async () => { requests++; }}),
    /RELEASE_STOP_BINDING/);
  assert.equal(requests, 0);
});

test('511 incomplete plan fails before the first external call', async t => {
  const f = fixture(t);
  f.add('20261226041200_dependent.sql', 'select 1;');
  let requests = 0;
  await assert.rejects(deployBackend({ root: f.root, branch: 'master', sha, token: 'synthetic',
    fetchImpl: async () => { requests++; } }), /MISSING_SQL_PREREQUISITE_20261220153500/);
  assert.equal(requests, 0);
});

test('511 prevent cross-environment seed or TEST relay leakage even on an incorrect manifest', t => {
  for (const [name, environment, expected] of [
    ['20261203234501_production_platform_default_admin_login.sql','testing',/PRODUCTION_LOGIN_IN_TESTING/],
    ['20261228122130_line513_backend_technician_notice_parity.sql','production',/TEST_MIGRATION_IN_PRODUCTION/],
    ['20261217201700_mobilerun_booking_relay_queue.sql','production',/TEST_MIGRATION_IN_PRODUCTION/],
    ['20261228024925_supervised_llm_reply_confirmation.sql','production',/TEST_MIGRATION_IN_PRODUCTION/],
  ]) {
    const f = fixture(t);
    f.add(name, 'select 1;');
    assert.throws(() => loadReleasePlan(f.root, environment), expected);
  }
});

test('528 production forwarding is isolated from TEST device, scans, recipients and historical replay', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const production = loadReleasePlan(root,"production");
  const testing = loadReleasePlan(root, 'testing');
  const migration='20270102031000_production_booking_forwarding.sql';
  const device='line-booking-forwarder';
  assert.deepEqual(production.functions.filter(n=>n===device),[device]);
  assert.ok(!testing.functions.includes(device));
  assert.ok(!testing.migrations.some(m=>m.filename===migration));
  const sql=production.migrations.find(m=>m.filename===migration)?.sql;
  assert.ok(sql);
  assert.doesNotMatch(sql,/bmwhojszsnxliekkhrka|relay_test_tenant|mobilerun-booking-relay|reply_scans|reply_verified|desk_worker|llm_|native_diagnostic|cron\.schedule\s*\(/i);
  assert.match(sql,/mobilerun_relay_claim_warm/);
  assert.match(sql,/platform_root_mobilerun_sent_rooms/);
  assert.match(sql,/enable row level security/i);
  assert.match(sql,/dbuquirnaskrwcamdxki\.supabase\.co\/functions\/v1\/line-booking-forwarder/);
});
