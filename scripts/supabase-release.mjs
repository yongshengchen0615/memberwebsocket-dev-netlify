import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bookingTransportSQL } from './booking-transport.mjs';

const targets = new Map([
  ['master', { projectRef: 'dbuquirnaskrwcamdxki', environment: 'production' }],
  ['Integrated-Marketing-Platform', { projectRef: 'bmwhojszsnxliekkhrka', environment: 'testing' }],
]);
const fail = code => { throw new Error(code); };
const checksum = text => createHash('sha256').update(text).digest('hex');
export function releaseTarget(branch) {
  if (!targets.has(branch)) fail('RELEASE_BRANCH_NOT_ALLOWED');
  return { ...targets.get(branch) };
}

// Only inspect top-level SQL. Function/dollar bodies, quoted identifiers,
// strings and nested comments cannot introduce transaction control commands.
function topLevelSQL(sql) {
  let result = '', i = 0;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) { const end = sql.indexOf('\n', i); i = end < 0 ? sql.length : end; result += ' '; }
    else if (sql.startsWith('/*', i)) {
      let depth = 1; i += 2;
      while (i < sql.length && depth) {
        if (sql.startsWith('/*', i)) { depth++; i += 2; }
        else if (sql.startsWith('*/', i)) { depth--; i += 2; }
        else i++;
      }
      if (depth) fail('UNTERMINATED_SQL_COMMENT');
      result += ' ';
    } else if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i++];
      const escaped = quote === "'" && /\b[eE]$/.test(sql.slice(0, i - 1));
      let closed = false;
      while (i < sql.length) {
        if (escaped && sql[i] === '\\') i += 2;
        else if (sql[i] === quote) {
          if (sql[i + 1] === quote) i += 2;
          else { i++; closed = true; break; }
        } else i++;
      }
      if (!closed) fail('UNTERMINATED_SQL_STRING');
      result += ' value ';
    } else {
      const tag = /^\$(?:[a-zA-Z_][a-zA-Z_0-9]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) fail('UNTERMINATED_SQL_BODY');
        i = end + tag[0].length; result += ' body ';
      } else result += sql[i++];
    }
  }
  return result;
}

export function loadReleasePlan(root = process.cwd(), environment = 'production') {
  if (!['production', 'testing'].includes(environment)) fail('INVALID_DEPLOYMENT_ENVIRONMENT');
  const base = path.join(root, 'MemberWebsocket-dev/supabase');
  const baseline = JSON.parse(readFileSync(path.join(base, 'deployment-baseline.json'), 'utf8'));
  if (baseline.schemaVersion !== 1 || !/^\d{14}$/.test(baseline.through)) fail('INVALID_DEPLOYMENT_BASELINE');
  const dir = path.join(base, 'migrations');
  const files = readdirSync(dir).filter(name => name.endsWith('.sql')).sort();
  for (const [name, expected] of Object.entries(baseline.historical)) {
    if (!files.includes(name) || checksum(readFileSync(path.join(dir, name))) !== expected) fail('HISTORICAL_MIGRATION_CHANGED');
  }
  const testingMigrations = baseline.testingOnlyMigrations ?? [];
  const testingFunctions = baseline.testingOnlyFunctions ?? [];
  const productionFunctions = baseline.productionOnlyFunctions ?? [];
  if (!Array.isArray(productionFunctions) || productionFunctions.some(name => name !== 'line-booking-forwarder'))
    fail('INVALID_PRODUCTION_FUNCTION_MANIFEST');
  const productionMigrations = baseline.productionOnlyMigrations ?? [];
  if (!Array.isArray(productionMigrations) || new Set(productionMigrations).size !== productionMigrations.length
    || productionMigrations.some(name => !files.includes(name) || Object.hasOwn(baseline.historical, name)
      || !Array.isArray(testingMigrations) || testingMigrations.includes(name))) fail('INVALID_PRODUCTION_MIGRATION_MANIFEST');
  if (!Array.isArray(testingMigrations) || new Set(testingMigrations).size !== testingMigrations.length
    || testingMigrations.some(name => !files.includes(name) || Object.hasOwn(baseline.historical, name))) fail('INVALID_TESTING_MIGRATION_MANIFEST');
  if (!Array.isArray(testingFunctions)) fail('INVALID_FUNCTION_MANIFEST');
  const migrations = [], versions = new Set();
  for (const filename of files) {
    if (Object.hasOwn(baseline.historical, filename)) continue;
    const match = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(filename);
    if (!match || match[1] <= baseline.through) fail('BACKDATED_OR_INVALID_MIGRATION');
    if (versions.has(match[1])) fail('DUPLICATE_MIGRATION_VERSION');
    versions.add(match[1]);
    const source = readFileSync(path.join(dir, filename), 'utf8');
    let sql = source;
    // This already-published, idempotent grant repair predates this pipeline.
    // Future files must leave transaction ownership to the release runner.
    if (filename === '20261115124713_restore_platform_login_column_grants.sql') {
      sql = sql.replace(/^((?:\s*--[^\n]*\n)*\s*)BEGIN\s*;/i, '$1').replace(/COMMIT\s*;\s*$/i, '');
    }
    if (/(?:^|;)\s*(?:BEGIN\b|COMMIT\b|ROLLBACK\b|END\b|START\s+TRANSACTION\b|PREPARE\s+TRANSACTION\b|ABORT\b)/i.test(topLevelSQL(sql))) fail('MIGRATION_TRANSACTION_CONTROL_NOT_ALLOWED');
    if (!sql.trim()) fail('EMPTY_MIGRATION');
    if ((environment === 'testing' ? productionMigrations : testingMigrations).includes(filename)) continue;
    if (environment === 'production' && (/_(?:line513|mobilerun|supervised_llm_reply)_/i.test(filename)
      || /platform_private\.mobilerun_|system:line-quoted-reply|2010791619-vhevCvvD/i.test(sql))) fail('TEST_MIGRATION_IN_PRODUCTION');
    if (environment === 'testing' && /_production_platform_default_admin_login\.sql$/.test(filename)) fail('PRODUCTION_LOGIN_IN_TESTING');
    migrations.push({ filename, version: match[1], checksum: checksum(source), sql });
  }
  const retired = new Set(['test-mode-api', 'test-control-api', 'user-test-api', 'e2e-artifact-api', 'e2e-artifact-retention']);
  if (!Array.isArray(baseline.functions) || !baseline.functions.length) fail('INVALID_FUNCTION_MANIFEST');
  const allFunctions = [...baseline.functions, ...testingFunctions, ...productionFunctions];
  if (baseline.functions.includes('line-booking-forwarder') || testingFunctions.includes('line-booking-forwarder')
    || baseline.functions.includes('mobilerun-booking-relay')) fail('CROSS_ENVIRONMENT_DEVICE_FUNCTION');
  const relayFile = '20270102031000_production_booking_forwarding.sql';
  if (files.includes(relayFile) !== productionMigrations.includes(relayFile)
    || files.includes(relayFile) !== productionFunctions.includes('line-booking-forwarder')) fail('INCOMPLETE_FORWARDING_MANIFEST');
  if (new Set(allFunctions).size !== allFunctions.length) fail('INVALID_FUNCTION_MANIFEST');
  for (const name of allFunctions) {
    if (!/^[a-z][a-z0-9-]*$/.test(name) || name.endsWith('-preview') || name === 'sql-full-reset-worker' || retired.has(name)
      || !existsSync(path.join(base, 'functions', name, 'index.ts'))) fail('UNSAFE_OR_MISSING_FUNCTION');
  }
  return { migrations, functions: [...baseline.functions, ...(environment === 'testing' ? testingFunctions : productionFunctions)], through: baseline.through };
}

// A dry-run can examine missing dependencies, but the release job must stop
// before any network calls if a required definition is still TEST-only.
export function assertReleaseDependencies(plan) {
  const positions = new Map(plan.migrations.map((m, i) => [m.version, i]));
  for (const [consumer, provider] of [
    ['20261226035000', '20261224006300'], // member writers
    ['20261226040500', '20261224007000'], // companion booking credits
    ['20261221233001', '20261220183000'], // receipt dismissal
    ['20261221233101', '20261220190000'], // receipt registration
    ['20261223061000', '20261221000000'], // no-show
    ['20261223070300', '20261222084300'], // member cancellation
    ['20261223070400', '20261221000000'],
    ['20261224007000', '20261221030000'], // settlement correction
    ['20261224007100', '20261220153500'], // completion preview
    ['20261224007200', '20261220153500'],
    ['20261224007200', '20261221030000'],
    ['20261224090000', '20261223070400'],
    ['20261226040700', '20261221030000'],
    ['20261226040900', '20261220190000'],
    ['20261226041200', '20261220153500'],
  ]) {
    if (positions.has(consumer) && !(positions.get(provider) < positions.get(consumer))) {
      fail('MISSING_SQL_PREREQUISITE_' + provider);
    }
  }
}

// Rehearsal must exercise exactly the same SQL as the candidate. No extra
// TEST migrations can be injected, and rehearsal is not a deployment target.
export function loadIsolatedRehearsal(root = process.cwd()) {
  const plan = loadReleasePlan(root, 'production');
  assertReleaseDependencies(plan);
  return plan;
}

const literal = value => "'" + value.replaceAll("'", "''") + "'";
function dollar(sql, stem) {
  let tag = '$' + stem + '$';
  while (sql.includes(tag)) tag = tag.slice(0, -1) + '_x$';
  return tag + sql + tag;
}
const queryBytes = query => Buffer.byteLength(JSON.stringify({ query }), 'utf8');
const uploadTable = sha => 'deployment_private.release_upload_' + sha;
const maxQueryBytes = 512 * 1024;

// Upload inert SQL text, never a partial application release. The fixed SHA
// table is created once. An interrupted upload must be reconciled, not reused.
export function productionQueries(plan, sha) {
  const direct = migrationSQL(plan, sha);
  if (queryBytes(direct) <= maxQueryBytes) return [direct];
  const table = uploadTable(sha);
  const setup = `DO $baseline$ BEGIN
  IF to_regnamespace('deployment_private') IS NULL OR to_regclass('public.members') IS NULL
    OR to_regclass('platform_private.super_admins') IS NULL THEN
    RAISE EXCEPTION 'APPLICATION_SCHEMA_BASELINE_REQUIRED';
  END IF;
END $baseline$;
CREATE TABLE ${table} (version text PRIMARY KEY, body text NOT NULL);
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ${table} FROM PUBLIC, anon, authenticated, service_role;\n`;
  const queries = [];
  const batch = rows => `BEGIN;
SET LOCAL standard_conforming_strings = on;
SET LOCAL lock_timeout = '20s';
SELECT pg_advisory_xact_lock(166838721, 1);
${queries.length ? '' : setup}INSERT INTO ${table} (version,body) VALUES
${rows.join(',\n')};
COMMIT;`;
  // Count escaped UTF-8 bytes in a single pass, including separators and envelope.
  const encoded = text => Buffer.byteLength(JSON.stringify(text)) - 2;
  const separator = encoded(',\n');
  let rows = [], bytes = queryBytes(batch([]));
  for (const m of plan.migrations) {
    const row = '(' + literal(m.version) + ',' + dollar(m.sql, 'upload') + ')';
    const size = encoded(row);
    if (rows.length && bytes + separator + size > maxQueryBytes) {
      queries.push(batch(rows));
      rows = [];
      bytes = queryBytes(batch([]));
    }
    bytes += size + (rows.length ? separator : 0);
    rows.push(row);
  }
  queries.push(batch(rows), migrationSQL(plan, sha, { staged: true }));
  // Compute and check the entire sequence before the first write.
  if (queries.some(q => queryBytes(q) > maxQueryBytes)) fail('DATABASE_QUERY_TOO_LARGE');
  return queries;
}

export function migrationSQL(plan, sha, { verifiedThrough = null, staged = false } = {}) {
  if (!/^[a-f0-9]{40}$/.test(sha || '')) fail('EXACT_COMMIT_REQUIRED');
  if (staged && verifiedThrough !== null) fail('INVALID_STAGED_PREFIX');
  const table = uploadTable(sha);
  // Ledger checksums cover the original file. The transport covers the exact
  // executable body, including the historical BEGIN/COMMIT normalization.
  const payload = staged ? plan.migrations.map(m => ({ version: m.version, digest: checksum(m.sql) })) : [];
  const verifyUpload = staged ? `LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM ${table} u FULL JOIN
      jsonb_to_recordset(${literal(JSON.stringify(payload))}::jsonb) AS p(version text, digest text)
      ON p.version = u.version
    WHERE p.version IS NULL OR u.version IS NULL OR
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(u.body, 'UTF8')), 'hex') IS DISTINCT FROM p.digest
  ) THEN RAISE EXCEPTION 'RELEASE_UPLOAD_MISMATCH'; END IF;` : '';
  const body = m => staged ? `(SELECT body FROM ${table} WHERE version = ${literal(m.version)})`
    : dollar(m.sql, 'migration_' + m.version);
  const entries = plan.migrations.map(({ version, filename, checksum }) => ({ version, filename, checksum }));
  const declared = literal(JSON.stringify(entries)) + '::jsonb';
  const offset = verifiedThrough === null ? 0 : entries.findIndex(m => m.version === verifiedThrough) + 1;
  if (verifiedThrough !== null && offset === 0) fail('INVALID_VERIFIED_MIGRATION_PREFIX');
  // Recheck the omitted prefix while holding the transaction lock. The full
  // manifest below still checks every stored version, filename and checksum.
  const prefixGuard = offset === 0 ? '' : `IF (SELECT count(*) FROM deployment_private.schema_releases
    WHERE version <= ${literal(verifiedThrough)}) <> ${offset}
  THEN RAISE EXCEPTION 'DATABASE_LEDGER_STALE'; END IF;`;
  return `BEGIN;
SET LOCAL standard_conforming_strings = on;
SET LOCAL lock_timeout = '20s';
SET LOCAL statement_timeout = '5min';
SELECT pg_advisory_xact_lock(166838721, 1);
DO $preflight$ BEGIN
  IF to_regclass('public.members') IS NULL OR to_regclass('platform_private.super_admins') IS NULL THEN
    RAISE EXCEPTION 'APPLICATION_SCHEMA_BASELINE_REQUIRED';
  END IF;
END $preflight$;
CREATE SCHEMA IF NOT EXISTS deployment_private;
REVOKE ALL ON SCHEMA deployment_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS deployment_private.schema_releases (
  version text PRIMARY KEY, filename text NOT NULL UNIQUE,
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  source_sha text NOT NULL CHECK (source_sha ~ '^[a-f0-9]{40}$'),
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE deployment_private.schema_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON deployment_private.schema_releases FROM PUBLIC, anon, authenticated, service_role;
DO $validate$ BEGIN
${verifyUpload}
  IF EXISTS (
    SELECT 1 FROM deployment_private.schema_releases r
    LEFT JOIN jsonb_to_recordset(${declared}) AS l(version text, filename text, checksum text)
      ON l.version = r.version AND l.filename = r.filename AND l.checksum = r.checksum
    WHERE l.version IS NULL
  ) THEN RAISE EXCEPTION 'APPLIED_MIGRATION_DRIFT'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(${declared}) AS l(version text)
    WHERE l.version < (SELECT max(version) FROM deployment_private.schema_releases)
      AND NOT EXISTS (SELECT 1 FROM deployment_private.schema_releases r WHERE r.version = l.version)
  ) THEN RAISE EXCEPTION 'OUT_OF_ORDER_MIGRATION'; END IF;
${prefixGuard}
END $validate$;
${plan.migrations.slice(offset).map(m => 'DO ' + dollar(`BEGIN
  IF NOT EXISTS (SELECT 1 FROM deployment_private.schema_releases WHERE version = ${literal(m.version)}) THEN
    EXECUTE ${body(m)};
    INSERT INTO deployment_private.schema_releases (version,filename,checksum,source_sha)
      VALUES (${literal(m.version)},${literal(m.filename)},${literal(m.checksum)},${literal(sha)});
  END IF;
END`, 'release_apply') + ';').join('\n')}
${staged ? 'DROP TABLE ' + table + ';' : ''}
-- Always synchronize the Data API signature cache, including releases whose
-- migrations were already recorded. NOTIFY is delivered only on COMMIT; a
-- failed migration cannot advertise a schema that was rolled back.
NOTIFY pgrst, 'reload schema';
COMMIT;`;
}

async function checkProduction(sha) {
  if (sha !== process.env.GITHUB_SHA) fail('RELEASE_STOP_COMMIT');
  const { guardProduction } = await import('./production-release-guard.mjs');
  await guardProduction('before');
}

export async function deployBackend({ root = process.cwd(), branch, sha, token, fetchImpl = fetch, deployFunction,
  beforeProductionWrite = checkProduction }) {
  const target = releaseTarget(branch);
  if (!/^[a-f0-9]{40}$/.test(sha || '')) fail('EXACT_COMMIT_REQUIRED');
  const plan = loadReleasePlan(root, target.environment);
  if (!token) fail('SUPABASE_RELEASE_CREDENTIAL_REQUIRED');
  assertReleaseDependencies(plan);
  // Validate the bound release and live deployment before even contacting
  // the production backend. The per-write checks remain necessary.
  if (target.environment === 'production') await beforeProductionWrite(sha);
  async function request(method, resource, body, expectedSqlState) {
    let response;
    try {
      response = await fetchImpl(`https://api.supabase.com/v1/projects/${target.projectRef}${resource}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(method === 'POST' ? 360000 : 20000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { fail(method === 'POST' ? 'DATABASE_OUTCOME_UNKNOWN_INSPECT_LEDGER' : 'PROJECT_LOOKUP_UNAVAILABLE'); }
    if (!response.ok) {
      // Only the deliberately induced PostgreSQL error proves this probe reached
      // its failing statement. An unrelated provider error never counts as proof.
      if (expectedSqlState && [400, 500].includes(response.status)) {
        const errorBody = await response.text();
        if (errorBody.includes(expectedSqlState)) return { expectedFailure: true };
      }
      fail((method === 'POST' ? 'DATABASE' : 'PROJECT') + '_HTTP_' + response.status);
    }
    if (expectedSqlState) fail('TRANSACTION_PROBE_EXPECTED_FAILURE_MISSING');
    try { return await response.json(); } catch { fail(method === 'POST' ? 'DATABASE_OUTCOME_UNKNOWN_INSPECT_LEDGER' : 'PROJECT_RESPONSE_INVALID'); }
  }
  const project = await request('GET', '');
  if (project.id !== target.projectRef || project.status !== 'ACTIVE_HEALTHY') fail('PROJECT_IDENTITY_OR_HEALTH_INVALID');
  const ledgerQuery = 'SELECT version, filename, checksum FROM deployment_private.schema_releases ORDER BY version;';
  let transactionProbe = 'not-run-production';
  let verifiedThrough = null;
  if (target.environment === 'testing') {
    // Exercise the real provider's multi-statement semantics before app SQL.
    // This schema contains synthetic data only. Never use production data or
    // drop an existing namespace, and never retry a mutation with unknown outcome.
    const scope = 'release_probe_' + sha.slice(0, 12);
    const existing = await request('POST', '/database/query', {
      query: `SELECT to_regnamespace('${scope}') IS NOT NULL AS exists;`, read_only: true,
    });
    if (!Array.isArray(existing) || existing.length !== 1 || existing[0].exists !== false) fail('TRANSACTION_PROBE_SCOPE_NOT_EMPTY');
    await request('POST', '/database/query', { query: `BEGIN; CREATE SCHEMA ${scope}; REVOKE ALL ON SCHEMA ${scope} FROM PUBLIC, anon, authenticated, service_role; CREATE TABLE ${scope}.marker(value int); INSERT INTO ${scope}.marker VALUES (1); COMMIT;` });
    let probeError;
    try {
      const read = () => request('POST', '/database/query', {
        query: `SELECT marker.value AS marker, to_regclass('${scope}.partial')::text AS partial_table FROM ${scope}.marker AS marker;`, read_only: true,
      });
      const committed = await read();
      if (!Array.isArray(committed) || committed.length !== 1 || committed[0].marker !== 1 || committed[0].partial_table !== null) fail('TRANSACTION_PROBE_COMMIT_FAILED');
      await request('POST', '/database/query', { query: `BEGIN; UPDATE ${scope}.marker SET value=2; CREATE TABLE ${scope}.partial(value int); SELECT 1/0; COMMIT;` }, '22012');
      const rolledBack = await read();
      if (!Array.isArray(rolledBack) || rolledBack.length !== 1 || rolledBack[0].marker !== 1 || rolledBack[0].partial_table !== null) fail('TRANSACTION_PROBE_ROLLBACK_FAILED');
      transactionProbe = 'commit-and-rollback-verified';
    } catch (error) { probeError = error; }
    // No CASCADE: an unexpected object prevents cleanup instead of deleting it.
    try { await request('POST', '/database/query', { query: `BEGIN; DROP TABLE ${scope}.marker; DROP SCHEMA ${scope}; COMMIT;` }); }
    catch { fail('TRANSACTION_PROBE_CLEANUP_INCOMPLETE'); }
    if (probeError) throw probeError;
    if (plan.migrations.length) {
      const table = await request('POST', '/database/query', {
        query: "SELECT to_regclass('deployment_private.schema_releases') IS NOT NULL AS exists;", read_only: true,
      });
      if (!Array.isArray(table) || table.length !== 1 || typeof table[0]?.exists !== 'boolean')
        fail('DATABASE_LEDGER_PREFLIGHT_INVALID');
      if (table[0].exists) {
        const existing = await request('POST', '/database/query', { query: ledgerQuery, read_only: true });
        if (!Array.isArray(existing) || existing.length > plan.migrations.length || existing.some((row, index) => {
          const planned = plan.migrations[index];
          return row?.version !== planned.version || row?.filename !== planned.filename || row?.checksum !== planned.checksum;
        })) fail('DATABASE_LEDGER_PREFLIGHT_MISMATCH');
        verifiedThrough = existing.at(-1)?.version ?? null;
      }
    }
  }
  const queries = target.environment === 'production'
    ? productionQueries(plan, sha) : [migrationSQL(plan, sha, { verifiedThrough })];
  for (const query of queries) {
    if (target.environment === 'production') await beforeProductionWrite(sha);
    await request('POST', '/database/query', { query });
  }
  const ledger = await request('POST', '/database/query', { query: ledgerQuery, read_only: true });
  if (!Array.isArray(ledger) || ledger.length !== plan.migrations.length || plan.migrations.some(m =>
    !ledger.some(row => row.version === m.version && row.filename === m.filename && row.checksum === m.checksum))) fail('DATABASE_LEDGER_NOT_COMMITTED');
  // A data reset can leave the schema and LINE notification channels intact
  // while removing pg_cron and Vault. Restore only the approved testing tenant
  // transport on every deployment, not just when a migration version is new.
  // This guards against silently publishing a site with an inert outbox.
  if (target.environment === 'testing') {
    const health = await request('POST','/database/query',{
      query: bookingTransportSQL(branch, target.projectRef),
    });
    if (!Array.isArray(health) || health.length!==1 || health[0].ready!==true)
      fail('BOOKING_DISPATCH_HEALTH_NOT_CONFIRMED');
  }
  for (const name of plan.functions) {
    if (target.environment === 'production') await beforeProductionWrite(sha);
    if (deployFunction) await deployFunction(name, target);
    else {
      // Explicit names only. Preserve the existing verify_jwt=false contract:
      // LINE identity / internal secrets are validated by the handlers.
      const result = spawnSync('supabase', ['functions', 'deploy', name, '--project-ref', target.projectRef,
        '--use-api', '--no-verify-jwt', '--yes', '--workdir', path.join(root, 'MemberWebsocket-dev')], {
        env: { ...process.env, SUPABASE_ACCESS_TOKEN: token }, encoding: 'utf8', timeout: 180000,
        maxBuffer: 2 * 1024 * 1024,
      });
      // Provider stderr can contain source context or credentials; log only name/status.
      if (result.status !== 0 || result.error) fail('EDGE_DEPLOY_FAILED_' + name);
    }
  }
  const active = await request('GET', '/functions');
  if (!Array.isArray(active) || plan.functions.some(name => !active.some(fn => fn.slug === name && fn.status === 'ACTIVE'
    && Number.isInteger(fn.version) && fn.version > 0 && fn.verify_jwt === false))) fail('EDGE_READBACK_FAILED');
  return { status: 'backend-ready', sha, branch, ...target, transactionProbe,
    migrations: plan.migrations.map(({ filename, checksum }) => ({ filename, checksum })),
    functions: plan.functions.map(name => { const fn = active.find(row => row.slug === name); return { name, version: fn.version }; }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  if (mode === '--plan') {
    const target = releaseTarget(process.env.GITHUB_REF_NAME);
    const plan = loadReleasePlan(process.cwd(), target.environment);
    console.log(JSON.stringify({ ...target, migrations: plan.migrations.map(({ filename, checksum }) => ({ filename, checksum })), functions: plan.functions }, null, 2));
  } else if (mode === '--deploy') {
    mkdirSync('evidence', { recursive: true });
    const evidence = { sha: process.env.GITHUB_SHA, branch: process.env.GITHUB_REF_NAME, startedAt: new Date().toISOString(), status: 'failed' };
    try {
      Object.assign(evidence, await deployBackend({ branch: evidence.branch, sha: evidence.sha, token: process.env.SUPABASE_ACCESS_TOKEN }));
    } catch (error) {
      evidence.error = /^[A-Z0-9_-]+$/.test(error.message) ? error.message : 'BACKEND_RELEASE_FAILED';
      console.error(evidence.error); process.exitCode = 1;
    } finally {
      evidence.completedAt = new Date().toISOString();
      writeFileSync('evidence/backend-release.json', JSON.stringify(evidence, null, 2));
    }
  } else fail('EXPECTED_PLAN_OR_DEPLOY');
}
