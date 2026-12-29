const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/test-memberwebsocket-dev.yml'), 'utf8');
const integration = workflow.split('\n  integration:')[1].split('\n  browser-e2e:')[0];
const commandsText = integration.replace(/\\\r?\n\s*/g, ' ');
const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/integration-ci-baseline.json'), 'utf8'));
const suites = [
  'core', 'frontdesk-access', 'frontdesk-api', 'frontdesk-ui', 'frontdesk-login',
  'technician-portal', 'extended', 'extended-human',
];

test('DOM integration partitions preserve every established command within the existing time limit', () => {
  assert.deepEqual([...integration.matchAll(/^\s*timeout-minutes: (.+)$/gm)].map(match => match[1]), ['8']);
  assert.match(integration, /fail-fast: false\n/);
  assert.deepEqual(integration.match(/^        suite: \[([^\]]+)\]$/m)[1].split(', '), suites);
  for (const suite of suites) {
    assert.ok(integration.includes(`if: matrix.suite == '${suite}'`), `${suite} must execute its own complete partition`);
  }
  for (const file of ['frontdesk_access.cjs','frontdesk_api.cjs','frontdesk_legacy.cjs','frontdesk_race.cjs','frontdesk_ui.cjs','frontdesk_fresh_login.cjs']) {
    const source = `MemberWebsocket-dev/tests/integration/${file}`;
    assert.equal(integration.split(source).length - 1, 1, `${file} must execute exactly once`);
  }
  const actual = commandsText.split(/\r?\n/)
    .map(line => line.trim()).filter(line => line.startsWith('node ')).map(line => line.split(/\s+/));
  assert.deepEqual(actual, expected, 'Partitioning cannot remove, duplicate, reorder or weaken an established command');
  assert.doesNotMatch(integration, /continue-on-error|--retries|ADMIN_JOURNEY_FILTER|--test-name-pattern|--test-skip-pattern/);
});

test('AC-455-001: run admin journeys alone and keep all other extended commands in their original lane', () => {
  const steps = commandsText.split(/^      - name: /m);
  const commands = suite => steps
    .filter(step => step.includes(`        if: matrix.suite == '${suite}'\n`))
    .flatMap(step => [...step.matchAll(/^\s*(?:run: )?(node .+)$/gm)].map(match => match[1].split(/\s+/)));
  const admin = 'MemberWebsocket-dev/tests/integration/admin_human_journeys.cjs';
  const index = expected.findIndex(command => command.includes(admin));
  assert.ok(index >= 0);
  assert.deepEqual(commands('extended-human'), [expected[index]]);
  assert.deepEqual(commands('extended'), expected.slice(index + 1));
  // Include inline run commands, which the historical block-command fixture omits.
  const inputs = integration.match(/MemberWebsocket-dev\/tests\/integration\/[\w/-]+\.cjs/g);
  const dispatched = suites.flatMap(commands).flat().filter(file => file.endsWith('.cjs'));
  assert.deepEqual(dispatched.sort(), inputs.sort(), 'Each test must be dispatched by its matrix suite');
  assert.equal(new Set(inputs).size, inputs.length, 'Each DOM test file must run exactly once');
});

test('MemberWebsocket CI cancels stale runs within the same event and branch or PR', () => {
  assert.match(workflow, /concurrency:/);
  assert.match(workflow, /cancel-in-progress: true/);
  // A PR tests a synthetic merge, so it must not cancel its source branch's
  // release baseline. Different PRs may also have different target branches.
  assert.match(workflow, /group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/);
});

test('MemberWebsocket CI separates expensive test lanes and preserves aggregate validation', () => {
  for (const lane of ['regression:', 'integration:', 'browser-syntax:', 'edge-functions:', 'wiring:', 'dependency-audit:', 'validate:']) {
    assert.ok(workflow.includes('\n  ' + lane), lane + ' lane must exist');
  }
  assert.match(workflow, /needs: \[regression, integration, postgres-integration, browser-e2e, browser-syntax, edge-functions, wiring, dependency-audit\]/);
  const validate = workflow.split('\n  validate:')[1];
  assert.ok(validate.includes('INTEGRATION: ${{ needs.integration.result }}'));
  assert.ok(validate.includes('test "$INTEGRATION" = success'));
  assert.match(workflow, /POSTGRES_INTEGRATION: \$\{\{ needs\.postgres-integration\.result \}\}/);
  assert.match(workflow, /test "\$POSTGRES_INTEGRATION" = success/);
  assert.match(workflow, /test "\$BROWSER_E2E" = success/);
  assert.match(workflow, /test "\$REGRESSION" = success/);
  assert.match(workflow, /test "\$EDGE_FUNCTIONS" = success/);
  assert.match(workflow, /test "\$DEPENDENCY_AUDIT" = success/);
  assert.match(workflow, /npm audit --prefix MemberWebsocket-dev\/tests\/browser --audit-level=low/);
  assert.match(workflow, /npm audit --prefix MemberWebsocket-dev\/tests\/integration --audit-level=low/);
});

test('main CI executes Edge unit tests and receipt refresh race regressions', () => {
  assert.match(workflow, /deno test \\\n\s+MemberWebsocket-dev\/supabase\/functions\/_shared\/\*_test\.ts/);
  assert.match(workflow, /MemberWebsocket-dev\/supabase\/functions\/booking-line-notifications\/delivery_test\.ts/);
  assert.match(workflow, /MemberWebsocket-dev\/tests\/integration\/receipt_refresh_state\.cjs/);
});

test('browser baseline is partitioned by whole file without filtering cases or increasing its time budget', () => {
  const browser = workflow.split('\n  browser-e2e:')[1].split('\n  browser-syntax:')[0];
  assert.deepEqual([...browser.matchAll(/^\s*timeout-minutes: (.+)$/gm)].map(m=>m[1]), ['15']);
  assert.match(browser, /fail-fast: false\n/);
  assert.deepEqual([...browser.matchAll(/^\s*- \{lane: ([\w-]+), shard: (\d+)\}$/gm)]
    .map(m=>[m[1],Number(m[2])]), [
      ['admin-human',0], ['remaining',1], ['remaining',2], ['remaining',3],
      ['remaining',4], ['remaining',5], ['remaining',6],
    ], 'Exactly one dedicated whole-file lane plus six remaining shards');
  assert.match(browser, /if: matrix\.lane == 'admin-human'\n\s+run: node verify-file-partition\.cjs/);
  assert.match(browser, /BROWSER_FILE_LANE: \$\{\{ matrix\.lane \}\}/);
  const commands = [...browser.matchAll(/^\s*(npm test(?: .*)?)$/gm)].map(m=>m[1]);
  assert.deepEqual(commands, ['npm test','npm test -- --shard=${{ matrix.shard }}/6']);
  assert.ok(browser.includes('if [ "$BROWSER_FILE_LANE" = admin-human ]; then\n            npm test\n          else\n            npm test -- --shard=${{ matrix.shard }}/6\n          fi'));
  assert.doesNotMatch(browser, /continue-on-error|--grep|--retries|--max-failures|--workers|--timeout/);
  const config = fs.readFileSync(path.join(ROOT,'MemberWebsocket-dev/tests/browser/playwright.config.cjs'),'utf8');
  assert.match(config,/testMatch:'\*\.spec\.cjs',timeout:20000,workers:1,fullyParallel:false,\.\.\.partition/);
  assert.match(config,/const adminHuman='\*\*\/admin-human\.spec\.cjs'/);
  assert.match(config,/lane==='admin-human'\?\{testMatch:adminHuman\}:lane==='remaining'\?\{testIgnore:adminHuman\}:\{\}/);
  const verify = fs.readFileSync(path.join(ROOT,'MemberWebsocket-dev/tests/browser/verify-file-partition.cjs'),'utf8');
  assert.match(verify,/'test','--list','--reporter=json'/);
  assert.match(verify,/baseline=listing\('',0\)/);
  assert.match(verify,/dedicated=listing\('admin-human',0\)/);
  assert.match(verify,/listing\('remaining',i\+1\)/);
  assert.match(verify,/new Set\(all\.map\(e=>e\.key\)\)\.size,all\.length/);
  assert.match(verify,/all\.map\(e=>e\.key\)\.sort\(\),baseline\.map\(e=>e\.key\)\.sort\(\)/);
});

test('each browser shard retains separate diagnostics and all shards gate validation', () => {
  const browser = workflow.split('\n  browser-e2e:')[1].split('\n  browser-syntax:')[0];
  assert.match(browser, /if: always\(\)/);
  assert.match(browser, /name: memberwebsocket-browser-\$\{\{ matrix\.shard \}\}-\$\{\{ github\.run_attempt \}\}/);
  const validate = workflow.split('\n  validate:')[1];
  assert.match(validate, /if: always\(\)/);
  assert.match(validate, /needs: \[[^\n]*browser-e2e/);
  assert.match(validate, /BROWSER_E2E: \$\{\{ needs\.browser-e2e\.result \}\}/);
  assert.match(validate, /test "\$BROWSER_E2E" = success/);
});
