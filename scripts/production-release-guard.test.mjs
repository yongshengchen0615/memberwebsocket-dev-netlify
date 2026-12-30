import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardProduction } from './production-release-guard.mjs';

const repo = 'yongshengchen0615/memberwebsocket-dev-netlify';
const path = '.github/workflows/publish-netlify.yml';
const site = '196e1d2c-8216-4ba8-aeb9-1706660adc2b';
const environmentId = 32488234987;
const sha = 'a'.repeat(40), base = 'd'.repeat(40), old = 'b'.repeat(24), fresh = 'c'.repeat(24);
const owner = () => ({ type: 'User', id: 26042202, login: 'yongshengchen0615' });
const repository = () => ({ id: 1421733212, full_name: repo, owner: owner() });
const created = '2026-01-01T00:00:00Z';
const expected = ['42', sha, old, base, Date.parse('2025-12-31T13:04:55Z')].join(':');

function fixture(event = 'push', live = old) {
  const env = { GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha, GITHUB_REPOSITORY: repo,
    GITHUB_REF: 'refs/heads/master', GITHUB_EVENT_NAME: event, GH_TOKEN: 'github-fixture',
    GITHUB_WORKFLOW_REF: repo + '/' + path + '@refs/heads/master', REVIEW_ENVIRONMENT_ID: String(environmentId),
    NETLIFY_SITE_ID: site, NETLIFY_AUTH_TOKEN: 'netlify-fixture' };
  const policy = { id: environmentId, name: 'production', can_admins_bypass: false,
    protection_rules: [{ type: 'branch_policy' }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  const branches = { total_count: 1, branch_policies: [{ name: 'master', type: 'branch' }] };
  const run = { id: 42, event, status: 'in_progress', run_attempt: 1, path, actor: owner(), triggering_actor: owner(),
    repository: repository(), head_repository: repository(), head_sha: sha, head_branch: 'master', created_at: created };
  const ref = { object: { sha } };
  const previous = { ...structuredClone(run), id: 39, head_sha: base, status: 'completed', conclusion: 'success',
    created_at: '2025-12-31T13:00:00Z', updated_at: '2025-12-31T13:05:00Z' };
  const history = { workflow_runs: [previous] };
  const deploy = { id: live, site_id: site, locked: null, state: 'ready', context: 'production', branch: 'master',
    title: 'verified-master-' + (live === fresh ? sha : base), commit_ref: null, build_id: null,
    published_at: live === fresh ? '2026-01-01T00:03:30Z' : '2025-12-31T13:04:55Z' };
  const project = { id: site, build_settings: { stop_builds: false, repo_branch: 'master', repo_path: repo },
    published_deploy: { id: live, locked: null } };
  const recent = [{ context: 'production', state: 'ready' }, { context: 'branch-deploy', branch: 'Integrated-Marketing-Platform', state: 'building' }];
  const github = 'https://api.github.com/repos/' + repo;
  const netlify = 'https://api.netlify.com/api/v1';
  const responses = new Map([
    [github + '/actions/runs/42', run], [github + '/git/ref/heads/master', ref],
    [github + '/environments/production', policy],
    [github + '/environments/production/deployment-branch-policies', branches],
    [github + '/actions/workflows/publish-netlify.yml/runs?branch=master&status=success&per_page=1', history],
    [netlify + '/sites/' + site, project], [netlify + '/deploys/' + live, deploy],
    [netlify + '/sites/' + site + '/deploys?per_page=100', recent],
  ]);
  const calls = [];
  const options = { env, now: Date.parse(created) + 300000, receipt: { site_id: site, deploy_id: fresh },
    fetchImpl: async (url, request) => {
      calls.push(url);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.Authorization, url.startsWith(github) ? 'Bearer github-fixture' : 'Bearer netlify-fixture');
      assert.ok(responses.has(url));
      return Response.json(responses.get(url));
    } };
  return { options, env, run, ref, policy, branches, previous, history, recent, project, deploy, calls };
}

for (const event of ['push', 'workflow_dispatch']) {
  for (const stopped of [true, false]) {
    test(event + ' / binds once without an approval or altering shared builds, stopped=' + stopped, async () => {
      const f = fixture(event);
      f.project.build_settings.stop_builds = stopped;
      assert.equal(await guardProduction('preflight', f.options), environmentId);
      assert.equal(f.calls.length, 4);
      assert.ok(f.calls.every(url => url.startsWith('https://api.github.com/')));
      const key = await guardProduction('bind', f.options);
      assert.equal(key, expected);
      f.env.PRODUCTION_RELEASE_BINDING = key;
      await assert.rejects(guardProduction('bind', f.options), /STOP_BINDING/);
      assert.equal(await guardProduction('before', f.options), old);
      const after = fixture(event, fresh);
      after.env.PRODUCTION_RELEASE_BINDING = key;
      assert.equal(await guardProduction('after', after.options), fresh);
      assert.ok([...after.calls, ...f.calls].every(url => !url.includes('/approvals')));
      f.env.GITHUB_RUN_ATTEMPT = '2';
      for (const stage of ['preflight', 'bind', 'before', 'after']) {
        await assert.rejects(guardProduction(stage, f.options), /STOP_SOURCE/);
      }
    });
  }
}

for (const [name, code, mutate] of [
  ['other branch', 'SOURCE', f => f.env.GITHUB_REF = 'refs/heads/main'],
  ['other trigger', 'SOURCE', f => f.env.GITHUB_EVENT_NAME = 'pull_request'],
  ['other workflow', 'SOURCE', f => f.env.GITHUB_WORKFLOW_REF = 'alternate'],
  ['queued SHA replaced', 'STALE_RUN', f => f.ref.object.sha = 'e'.repeat(40)],
  ['cancelled', 'STALE_RUN', f => f.run.status = 'completed'],
  ['same SHA rerun', 'STALE_RUN', f => f.run.run_attempt = 2],
  ['stale queue', 'EXPIRED', f => f.options.now = Date.parse(created) + 3600000],
  ['future run', 'EXPIRED', f => f.options.now = Date.parse(created) - 1],
  ['no protection', 'PROTECTION', f => f.policy.protection_rules = []],
  ['required reviewers restored', 'PROTECTION', f => f.policy.protection_rules.push({ type: 'required_reviewers' })],
  ['admin bypass', 'PROTECTION', f => f.policy.can_admins_bypass = true],
  ['unknown bypass policy', 'PROTECTION', f => delete f.policy.can_admins_bypass],
  ['all protected branches', 'PROTECTION', f => f.policy.deployment_branch_policy.protected_branches = true],
  ['custom rule removed', 'PROTECTION', f => f.policy.deployment_branch_policy.custom_branch_policies = false],
  ['wrong environment', 'PROTECTION', f => f.policy.name = 'preview'],
  ['other repository ID', 'STALE_RUN', f => f.run.repository.id++],
  ['transferred repository', 'STALE_RUN', f => f.run.repository.owner.id++],
  ['other repository name', 'STALE_RUN', f => f.run.repository.full_name = 'other/project'],
  ['unknown repository', 'STALE_RUN', f => delete f.run.repository],
  ['other head ID', 'STALE_RUN', f => f.run.head_repository.id++],
  ['other head owner', 'STALE_RUN', f => f.run.head_repository.owner.type = 'Organization'],
  ['another triggering user', 'STALE_RUN', f => f.run.triggering_actor.id++],
  ['another initiator', 'STALE_RUN', f => f.run.actor.id++],
  ['bot initiator', 'STALE_RUN', f => f.run.actor.type = 'Bot'],
  ['master tag', 'PROTECTION', f => f.branches.branch_policies[0].type = 'tag'],
  ['unknown ref type', 'PROTECTION', f => delete f.branches.branch_policies[0].type],
  ['extra branch policy', 'PROTECTION', f => f.branches.total_count++],
  ['staging branch', 'PROTECTION', f => f.branches.branch_policies[0].name = 'staging'],
  ['deleted and recreated', 'PROTECTION', f => f.policy.id++],
  ['environment output changed', 'TARGET', f => f.env.REVIEW_ENVIRONMENT_ID = '7'],
  ['site changed', 'TARGET', f => f.env.NETLIFY_SITE_ID = 'other'],
  ['wrong site', 'DEPLOY_CHANGED', f => f.deploy.site_id = 'other'],
  ['branch deploy', 'DEPLOY_CHANGED', f => f.deploy.context = 'branch-deploy'],
  ['unpublished', 'DEPLOY_CHANGED', f => f.deploy.published_at = null],
  ['wrong deploy branch', 'DEPLOY_CHANGED', f => f.deploy.branch = 'other'],
  ['native build with ambiguous lock', 'PUBLISH_CONTROLS', f => f.deploy.build_id = old],
  ['missing CLI commit field for null lock', 'PUBLISH_CONTROLS', f => delete f.deploy.commit_ref],
  ['production not ready', 'DEPLOY_CHANGED', f => f.deploy.state = 'building'],
  ['site points elsewhere', 'PUBLISH_CONTROLS', f => f.project.build_settings.repo_path = 'other/project'],
  ['production branch changed', 'PUBLISH_CONTROLS', f => f.project.build_settings.repo_branch = 'main'],
  ['unknown build settings', 'PUBLISH_CONTROLS', f => delete f.project.build_settings.stop_builds],
  ['queued production build', 'COMPETING_DEPLOY', f => f.recent[0].state = 'enqueued'],
  ['deploy review in progress', 'COMPETING_DEPLOY', f => f.recent[0].state = 'pending_review'],
  ['deployment listing missing', 'COMPETING_DEPLOY', f => f.recent.length = 0],
  ['unknown production command', 'VERSION', f => f.deploy.title = 'manual'],
  ['other commit ref', 'VERSION', f => f.deploy.commit_ref = 'e'.repeat(40)],
  ['API unavailable', 'READBACK', f => f.options.fetchImpl = async () => { throw new Error('provider-private'); }],
  ['no environment', 'READBACK', f => f.options.fetchImpl = async () => new Response('provider-private', { status: 404 })],
]) {
  test('fail closed at every relevant stage / ' + name, async () => {
    for (const stage of ['preflight','bind','before','after']) {
      if (stage === 'preflight' && !['SOURCE','STALE_RUN','EXPIRED','PROTECTION','READBACK'].includes(code)) continue;
      const f = fixture('push', stage === 'after' ? fresh : old);
      if (stage === 'before' || stage === 'after') f.env.PRODUCTION_RELEASE_BINDING = expected;
      mutate(f);
      await assert.rejects(guardProduction(stage, f.options), { message: 'RELEASE_STOP_' + code });
    }
  });
}

for (const [name, change] of [
  ['no earlier success', f => f.history.workflow_runs = []],
  ['failed', f => f.previous.conclusion = 'failure'],
  ['other repository', f => f.previous.repository.id++],
  ['other owner', f => f.previous.actor.id++],
  ['preview', f => f.previous.head_branch = 'Integrated-Marketing-Platform'],
  ['different workflow', f => f.previous.path = '.github/workflows/other.yml'],
  ['second attempt', f => f.previous.run_attempt = 2],
  ['same release', f => f.previous.head_sha = sha],
  ['other previous SHA', f => f.previous.head_sha = 'e'.repeat(40)],
  ['rollback outside the prior release', f => f.deploy.published_at = '2025-12-31T15:00:00Z'],
  ['older than claimed', f => f.deploy.published_at = '2025-12-31T12:00:00Z'],
  ['deploy changed while waiting for CI', f => f.deploy.published_at = '2026-01-01T00:03:00Z'],
]) {
  test('refuse to bind / ' + name, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(guardProduction('bind', f.options), /STOP_(BASELINE|VERSION)/);
  });
}

test('locks must agree, be present, and be false or two explicit CLI nulls with release provenance', async () => {
  for (const stage of ['bind','before','after']) {
    for (const siteLock of [true, false, null, undefined, 'false', 0]) {
      for (const deployLock of [true, false, null, undefined, 'false', 0]) {
        const f = fixture('push', stage === 'after' ? fresh : old);
        if (stage !== 'bind') f.env.PRODUCTION_RELEASE_BINDING = expected;
        f.project.published_deploy.locked = siteLock;
        f.deploy.locked = deployLock;
        if (siteLock === deployLock && (siteLock === false || siteLock === null)) {
          await guardProduction(stage, f.options);
        } else {
          await assert.rejects(guardProduction(stage, f.options), /STOP_PUBLISH_CONTROLS/);
        }
      }
    }
  }
});

test('writers cannot bind implicitly or reuse another attempt, SHA, environment or deploy', async () => {
  for (const key of [undefined, '', expected + ':extra', expected.replace('42:', '43:'),
    expected.replace(sha, base), expected.replace(old, 'invalid'), expected.replace(base, sha)]) {
    const f = fixture();
    f.env.PRODUCTION_RELEASE_BINDING = key;
    for (const stage of ['before','after']) await assert.rejects(guardProduction(stage, f.options), /STOP_BINDING/);
  }
  const f = fixture();
  f.env.PRODUCTION_RELEASE_BINDING = await guardProduction('bind', f.options);
  const timestamp = f.deploy.published_at;
  f.deploy.published_at = '2025-12-31T13:04:57Z';
  await assert.rejects(guardProduction('before', f.options), /STOP_DEPLOY_CHANGED/);
  f.deploy.published_at = timestamp;
  f.project.published_deploy.id = fresh;
  await assert.rejects(guardProduction('before', f.options), /STOP_DEPLOY_CHANGED/);
});

test('post-publish verifies the fresh CLI receipt and detects stale or replaced deployments', async () => {
  const f = fixture('push', fresh);
  f.env.PRODUCTION_RELEASE_BINDING = expected;
  for (const receipt of [undefined, { site_id: site, deploy_id: old }, { site_id: 'wrong', deploy_id: fresh }]) {
    await assert.rejects(guardProduction('after', { ...f.options, receipt }), /STOP_RECEIPT/);
  }
  f.deploy.published_at = '2025-12-31T13:04:55Z';
  await assert.rejects(guardProduction('after', f.options), /STOP_RECEIPT/);
  f.project.published_deploy.id = old;
  await assert.rejects(guardProduction('after', f.options), /STOP_DEPLOY_CHANGED/);
});

test('the protected publish job binds once after CI, before any production changes', () => {
  const flow = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const command = 'node scripts/production-release-guard.mjs bind';
  assert.equal(flow.split(command).length, 2);
  assert.ok(flow.indexOf('node scripts/check-preview-ci.mjs') < flow.indexOf(command));
  assert.ok(flow.indexOf(command) < flow.indexOf('node scripts/supabase-release.mjs --deploy'));
  assert.match(flow, /environment: production/);
  assert.match(flow, /group: publish-netlify-master\n  cancel-in-progress: false/);
  assert.doesNotMatch(flow, /--force|--unlock|pending_deployments|PRODUCTION_RELEASE_BINDING=/);
  const netlify = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
  assert.match(netlify, /command = "node scripts\/netlify-preview-source.mjs --build"/);
  assert.match(netlify, /ignore = "node .\/scripts\/netlify-preview-source.mjs --ignore"/);
});
