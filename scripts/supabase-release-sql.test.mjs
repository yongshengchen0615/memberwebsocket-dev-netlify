import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { migrationSQL, productionQueries } from './supabase-release.mjs';
const require = createRequire(new URL('../MemberWebsocket-dev/tests/integration/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const sha = 'b'.repeat(40);
const migration = (version, sql) => ({ version, filename: version + '_synthetic.sql', sql, checksum: createHash('sha256').update(sql).digest('hex') });
async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE public.members(id int); INSERT INTO public.members VALUES (1); CREATE SCHEMA platform_private; CREATE TABLE platform_private.super_admins(id int);");
  return db;
}
test('511 uploads are inert, private, content-checked and consumed only on commit', async t => {
  const db = await fixture(t);
  const table = 'deployment_private.release_upload_' + sha;
  const padding = '-- $upload$ ' + '繁體'.repeat(47000) + '\n';
  const migrations = [
    migration('20261116000100', padding + 'CREATE TABLE public.batch_event(id int);'),
    migration('20261116000200', padding + 'INSERT INTO public.batch_event VALUES (41);'),
  ];
  const [a,b,apply] = productionQueries({migrations}, sha);
  await assert.rejects(db.exec(a), /BASELINE_REQUIRED/);
  await db.exec('ROLLBACK; CREATE SCHEMA deployment_private;');
  await db.exec(a);
  await assert.rejects(db.exec(a), /already exists/);
  await db.exec('ROLLBACK');
  await assert.rejects(db.exec(apply), /RELEASE_UPLOAD_MISMATCH/);
  await db.exec('ROLLBACK');
  await db.exec(b);
  assert.equal((await db.query("SELECT to_regclass('public.batch_event')::text AS name")).rows[0].name, null);
  for (const role of ['anon','authenticated','service_role']) {
    assert.equal((await db.query("SELECT has_table_privilege($1, $2, 'SELECT, INSERT, UPDATE, DELETE') AS ok", [role, table])).rows[0].ok, false);
  }
  await db.exec("UPDATE " + table + " SET body = 'SELECT 1;' WHERE version = '20261116000200';");
  await assert.rejects(db.exec(apply), /RELEASE_UPLOAD_MISMATCH/);
  await db.exec('ROLLBACK');
  await db.query('UPDATE ' + table + ' SET body=$1 WHERE version=$2', [migrations[1].sql, migrations[1].version]);
  await db.exec('CREATE TABLE public.batch_event(id int)');
  await assert.rejects(db.exec(apply), /already exists/);
  await db.exec('ROLLBACK; DROP TABLE public.batch_event;');
  await db.exec(apply);
  assert.equal((await db.query('SELECT id FROM public.batch_event')).rows[0].id, 41);
  assert.equal((await db.query('SELECT to_regclass($1)::text AS name', [table])).rows[0].name, null);
  assert.deepEqual((await db.query('SELECT checksum FROM deployment_private.schema_releases ORDER BY version')).rows.map(r => r.checksum),
    migrations.map(m => m.checksum));
});

test('AC-003 SQL executes real multi-statement DDL and does not repeat it', async t => {
  const db = await fixture(t);
  const migrations = [migration('20261116000100', 'CREATE TABLE public.release_fixture(id int); INSERT INTO public.release_fixture VALUES (1);')];
  await db.exec(migrationSQL({ migrations }, sha));
  await db.exec(migrationSQL({ migrations }, sha));
  assert.deepEqual((await db.query('SELECT * FROM public.release_fixture')).rows, [{ id: 1 }]);
  assert.equal((await db.query('SELECT count(*)::int n FROM deployment_private.schema_releases')).rows[0].n, 1);
});
test('AC-004 failure undoes earlier SQL and initial ledger creation', async t => {
  const db = await fixture(t);
  const migrations = [migration('20261116000100', 'CREATE TABLE public.release_fixture(id int); DELETE FROM public.members;'), migration('20261116000200', 'SELECT missing_column FROM public.members;')];
  await assert.rejects(db.exec(migrationSQL({ migrations }, sha)), /missing_column/);
  await db.exec('ROLLBACK');
  assert.equal((await db.query("SELECT to_regclass('public.release_fixture')::text name")).rows[0].name, null);
  assert.equal((await db.query('SELECT count(*)::int n FROM public.members')).rows[0].n, 1);
  assert.equal((await db.query("SELECT to_regnamespace('deployment_private')::text name")).rows[0].name, null);
});
test('AC-005 actual SQL refuses missing, changed, renamed and out-of-order migrations', async t => {
  const db = await fixture(t);
  const applied = migration('20261116000200', 'CREATE TABLE public.release_fixture(id int);');
  await db.exec(migrationSQL({ migrations: [applied] }, sha));
  for (const migrations of [[], [{ ...applied, checksum: 'c'.repeat(64) }], [{ ...applied, filename: '20261116000200_rename.sql' }], [migration('20261116000100', 'SELECT 1;'), applied]]) {
    await assert.rejects(db.exec(migrationSQL({ migrations }, sha)), /APPLIED_MIGRATION_DRIFT|OUT_OF_ORDER_MIGRATION/);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('SELECT count(*)::int n FROM deployment_private.schema_releases')).rows[0].n, 1);
  }
});

test('AC-004 valid migration strings may contain both generated dollar-quote delimiters', async t => {
  const db = await fixture(t);
  const sql = "CREATE TABLE public.release_quote_fixture(v text); INSERT INTO public.release_quote_fixture VALUES ('$apply$'), ('$migration_20261116001000$'), ('$release_apply$');";
  await db.exec(migrationSQL({ migrations: [migration('20261116001000', sql)] }, sha));
  assert.deepEqual((await db.query('SELECT v FROM public.release_quote_fixture ORDER BY v')).rows,
    [{ v: '$apply$' }, { v: '$migration_20261116001000$' }, { v: '$release_apply$' }]);
});

// A fresh RPC can exist in pg_proc but still be missing from PostgREST's
// schema cache (PGRST202). Release always sends a transactional refresh.
test('AC-SORT-RELEASE-001: migration transaction reloads PostgREST exactly once, even with no new migrations', async t => {
  const sql = migrationSQL({ migrations: [] }, sha);
  assert.equal((sql.match(/NOTIFY pgrst, 'reload schema';/g) || []).length, 1);
  assert.ok(sql.indexOf('NOTIFY pgrst') > sql.indexOf('END $validate$;'));
  assert.ok(sql.indexOf('NOTIFY pgrst') < sql.lastIndexOf('COMMIT;'));
  const db = await fixture(t);
  await db.exec(sql);
  await db.exec(sql);
  assert.equal((await db.query('SELECT count(*)::int n FROM deployment_private.schema_releases')).rows[0].n, 0);
});

const typeSortOriginalSQL = readFileSync(new URL('../MemberWebsocket-dev/supabase/migrations/20261201130000_booking_service_type_reorder.sql', import.meta.url), 'utf8');
const tenantTypeSortSQL = readFileSync(new URL('../MemberWebsocket-dev/supabase/migrations/20261201160000_booking_service_type_reorder_tenants.sql', import.meta.url), 'utf8');
const merchantA = 'business_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const merchantB = 'business_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const merchantFuture = 'business_cccccccccccccccccccccccccccccccc';
const typeOne = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const typeTwo = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const originalVersion = '2026-12-01T00:00:00Z';

async function sortedTypeRows(db, schema) {
  return (await db.query(`select id::text as id, sort_order from ${schema}.booking_service_types order by sort_order`)).rows;
}

test('AC-SORT-TENANT-001: actual migration installs tenant-isolated reorder RPCs and future merchant blueprint', async t => {
  const db = await fixture(t);
  await db.exec(`
    CREATE FUNCTION platform_private.business_sql(p_sql text,p_schema text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path='' AS $$
      SELECT regexp_replace(p_sql,'\\mpublic\\M',p_schema,'g');
      $$;
    CREATE TABLE platform_private.tenants(runtime_schema text NOT NULL);
    CREATE TABLE platform_private.business_templates(version text PRIMARY KEY, snapshot jsonb NOT NULL);
    INSERT INTO platform_private.business_templates VALUES ('business-v1-20261019','{"functions":[]}'::jsonb);
    CREATE TABLE public.booking_service_types(id uuid PRIMARY KEY, sort_order integer NOT NULL,updated_at timestamptz NOT NULL);
    CREATE SCHEMA ${merchantA};
    CREATE SCHEMA ${merchantB};
    CREATE TABLE ${merchantA}.booking_service_types(LIKE public.booking_service_types INCLUDING ALL);
    CREATE TABLE ${merchantB}.booking_service_types(LIKE public.booking_service_types INCLUDING ALL);
    INSERT INTO platform_private.tenants VALUES ('${merchantA}'),('${merchantB}');
    INSERT INTO public.booking_service_types VALUES ('${typeOne}',0,'${originalVersion}'),('${typeTwo}',1,'${originalVersion}');
    INSERT INTO ${merchantA}.booking_service_types VALUES ('${typeOne}',0,'${originalVersion}'),('${typeTwo}',1,'${originalVersion}');
    INSERT INTO ${merchantB}.booking_service_types VALUES ('${typeOne}',0,'${originalVersion}'),('${typeTwo}',1,'${originalVersion}');
  `);
  await db.exec(typeSortOriginalSQL);
  await db.exec(tenantTypeSortSQL);
  const permissions = (await db.query(`
    select n.nspname as schema, has_function_privilege('service_role',p.oid,'EXECUTE') as service_allowed,
      has_function_privilege('anon',p.oid,'EXECUTE') as anonymous_allowed,
      has_function_privilege('authenticated',p.oid,'EXECUTE') as member_allowed
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where p.proname='reorder_booking_service_types' order by n.nspname
  `)).rows;
  assert.equal(permissions.length, 3);
  assert.deepEqual(permissions.map(row => row.schema), [merchantA,merchantB,'public']);
  assert.ok(permissions.every(row => row.service_allowed && !row.anonymous_allowed && !row.member_allowed));
  const future = (await db.query(`
    select f->>'definition' as definition, f->>'identityArgs' as signature
    from platform_private.business_templates t, jsonb_array_elements(t.snapshot->'functions') f
    where t.version='business-v1-20261019' and f->>'name'='reorder_booking_service_types'
  `)).rows;
  assert.equal(future.length, 1);
  assert.match(future[0].signature, /p_type_ids uuid\[\]/);
  assert.match(future[0].definition, /public.booking_service_types/);
  const values = `array['${typeTwo}','${typeOne}']::uuid[],array['${originalVersion}','${originalVersion}']::timestamptz[]`;
  await db.exec(`select ${merchantA}.reorder_booking_service_types(${values});`);
  assert.deepEqual((await sortedTypeRows(db, merchantA)).map(row => row.id), [typeTwo,typeOne]);
  assert.deepEqual((await sortedTypeRows(db, merchantB)).map(row => row.id), [typeOne,typeTwo]);
  assert.deepEqual((await sortedTypeRows(db, 'public')).map(row => row.id), [typeOne,typeTwo]);
  await assert.rejects(db.exec(`select ${merchantA}.reorder_booking_service_types(${values});`), /BOOKING_SERVICE_TYPE_ORDER_CONFLICT/);
  await db.exec('ROLLBACK');
  assert.deepEqual((await sortedTypeRows(db, merchantA)).map(row => row.id), [typeTwo,typeOne],
    'stale retries never overwrite canonical tenant sort order');
  await db.exec(`CREATE SCHEMA ${merchantFuture}; CREATE TABLE ${merchantFuture}.booking_service_types (LIKE public.booking_service_types INCLUDING ALL);`);
  const futureSQL = (await db.query(`
    select platform_private.business_sql(f->>'definition', '${merchantFuture}') as definition
    from platform_private.business_templates t,jsonb_array_elements(t.snapshot->'functions') f
    where t.version='business-v1-20261019' and f->>'name'='reorder_booking_service_types'
  `)).rows[0].definition;
  await db.exec(futureSQL);
  assert.equal((await db.query(`select to_regprocedure('${merchantFuture}.reorder_booking_service_types(uuid[],timestamptz[])') is not null as found`)).rows[0].found,true);
});

test('AC-SORT-TENANT-002: invalid preexisting tenant RPC aborts release with unchanged blueprint', async t => {
  const db = await fixture(t);
  await db.exec(`
    CREATE FUNCTION platform_private.business_sql(p_sql text,p_schema text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path='' AS $$
      SELECT regexp_replace(p_sql,'\\mpublic\\M',p_schema,'g');
      $$;
    CREATE TABLE platform_private.tenants(runtime_schema text NOT NULL);
    CREATE TABLE platform_private.business_templates(version text PRIMARY KEY,snapshot jsonb NOT NULL);
    INSERT INTO platform_private.business_templates VALUES ('business-v1-20261019','{"functions":[]}'::jsonb);
    CREATE TABLE public.booking_service_types(id uuid PRIMARY KEY,sort_order integer NOT NULL,updated_at timestamptz NOT NULL);
    CREATE SCHEMA ${merchantA};
    CREATE TABLE ${merchantA}.booking_service_types (LIKE public.booking_service_types INCLUDING ALL);
    INSERT INTO platform_private.tenants VALUES ('${merchantA}');
    CREATE FUNCTION ${merchantA}.reorder_booking_service_types(p_type_ids uuid[],p_expected_updated_at timestamptz[])
      RETURNS void LANGUAGE plpgsql AS 'BEGIN NULL; END;';
  `);
  await db.exec(typeSortOriginalSQL);
  await assert.rejects(db.exec(tenantTypeSortSQL), /BOOKING_TYPE_SORT_TENANT_RPC_DRIFT/);
  await db.exec('ROLLBACK');
  assert.equal((await db.query(`select count(*)::int as count from platform_private.business_templates t,
      jsonb_array_elements(t.snapshot->'functions') f where f->>'name'='reorder_booking_service_types'`)).rows[0].count,0);
});

test('testing migration omits recorded SQL bodies but fails closed if the ledger changed after preflight', async t => {
  const db = await fixture(t);
  const first = migration('20261116000100', 'CREATE TABLE public.already_installed(id int);');
  const next = migration('20261116000200', 'CREATE TABLE public.pending_install(id int);');
  await db.exec(migrationSQL({ migrations: [first] }, sha));
  const compact = migrationSQL({ migrations: [first, next] }, sha, { verifiedThrough: first.version });
  assert.ok(!compact.includes(first.sql));
  assert.ok(compact.includes(next.sql));
  await db.exec(compact);
  assert.equal((await db.query('SELECT count(*)::int n FROM deployment_private.schema_releases')).rows[0].n, 2);

  const other = await fixture(t);
  await assert.rejects(other.exec(compact), /DATABASE_LEDGER_STALE/);
  await other.exec('ROLLBACK');
  assert.equal((await other.query("SELECT to_regclass('public.pending_install')::text AS name")).rows[0].name, null);
});
