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

test('browser baseline is sharded without filtering cases or increasing its time budget', () => {
  const browser = workflow.split('\n  browser-e2e:')[1].split('\n  browser-syntax:')[0];
  assert.match(browser, /timeout-minutes: 15\n/);
  assert.match(browser, /fail-fast: false\n/);
  assert.match(browser, /shard: \[1, 2, 3, 4, 5, 6\]/);
  const commands = [...browser.matchAll(/^        run: (.+)$/gm)].map(match => match[1]);
  assert.deepEqual(commands.filter(command => command.startsWith('npm test')), [
    'npm test -- --shard=${{ matrix.shard }}/6',
  ], 'Each shard must run the complete unfiltered suite exactly once');
  assert.doesNotMatch(browser, /continue-on-error|--grep|--retries|--max-failures/);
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
