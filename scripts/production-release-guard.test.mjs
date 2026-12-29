import test from 'node:test';
import assert from 'node:assert/strict';
import { guardProduction } from './production-release-guard.mjs';

const repo = 'yongshengchen0615/memberwebsocket-dev-netlify';
const path = '.github/workflows/publish-netlify.yml';
const site = '196e1d2c-8216-4ba8-aeb9-1706660adc2b';
const sha = 'a'.repeat(40), old = 'b'.repeat(24), fresh = 'c'.repeat(24);
const owner = () => ({ type: 'User', id: 26042202, login: 'yongshengchen0615' });
const repository = () => ({ id: 1421733212, full_name: repo, owner: owner() });
const created = '2026-01-01T00:00:00Z';

function fixture(event = 'push', live = old, prior = old) {
  const env = { GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha, GITHUB_REPOSITORY: repo,
    GITHUB_REF: 'refs/heads/master', GITHUB_EVENT_NAME: event, GH_TOKEN: 'github-fixture',
    GITHUB_WORKFLOW_REF: repo + '/' + path + '@refs/heads/master', REVIEW_ENVIRONMENT_ID: '3',
    NETLIFY_SITE_ID: site, NETLIFY_AUTH_TOKEN: 'netlify-fixture' };
  const rule = { type: 'required_reviewers', prevent_self_review: false, reviewers: [{ type: 'User', reviewer: owner() }] };
  const policy = { id: 3, name: 'production', protection_rules: [rule],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  const branches = { total_count: 1, branch_policies: [{ name: 'master', type: 'branch' }] };
  const run = { id: 42, event, status: 'in_progress', run_attempt: 1, path, actor: owner(), triggering_actor: owner(),
    repository: repository(), head_repository: repository(), head_sha: sha, head_branch: 'master', created_at: created };
  const ref = { object: { sha } };
  const review = { state: 'approved', user: owner(), comment: 'release 42 ' + sha + ' ' + prior,
    environments: [{ id: 3, name: 'production' }] };
  const approvals = [review];
  const deploy = { id: live, site_id: site, locked: false, state: 'ready', context: 'production', branch: 'master',
    title: live === fresh ? 'verified-master-' + sha : 'previous' };
  const project = { id: site, build_settings: { stop_builds: true, repo_branch: 'master' },
    published_deploy: { id: live, locked: false } };
  const github = 'https://api.github.com/repos/' + repo;
  const netlify = 'https://api.netlify.com/api/v1';
  const responses = new Map([
    [github + '/actions/runs/42', run], [github + '/git/ref/heads/master', ref],
    [github + '/environments/production', policy],
    [github + '/environments/production/deployment-branch-policies', branches],
    [github + '/actions/runs/42/approvals', approvals],
    [netlify + '/sites/' + site, project], [netlify + '/deploys/' + live, deploy],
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
  return { options, env, run, ref, policy, rule, branches, approvals, review, project, deploy, calls };
}

for (const event of ['push', 'workflow_dispatch']) {
  test(event + ' requires first attempt, protected environment, sole owner approval and exact release receipt', async () => {
    const check = fixture(event);
    assert.equal(await guardProduction('preflight', check.options), 3);
    assert.equal(check.calls.length, 4);
    assert.ok(check.calls.every(url => url.startsWith('https://api.github.com/')));
    assert.equal(await guardProduction('before', check.options), old);
    assert.equal(await guardProduction('after', fixture(event, fresh).options), fresh);
    check.env.GITHUB_RUN_ATTEMPT = '2';
    for (const step of ['preflight', 'before', 'after']) await assert.rejects(guardProduction(step, check.options), /STOP_SOURCE/);
  });
}

for (const [name, code, mutate] of [
  ['other branch', 'SOURCE', f => f.env.GITHUB_REF = 'refs/heads/main'],
  ['other trigger', 'SOURCE', f => f.env.GITHUB_EVENT_NAME = 'pull_request'],
  ['queued SHA replaced', 'STALE_RUN', f => f.ref.object.sha = 'e'.repeat(40)],
  ['cancelled', 'STALE_RUN', f => f.run.status = 'completed'],
  ['same SHA rerun', 'STALE_RUN', f => f.run.run_attempt = 2],
  ['stale queue', 'EXPIRED', f => f.options.now = Date.parse(created) + 3600000],
  ['no protection', 'PROTECTION', f => f.policy.protection_rules = []],
  ['self review by another named user', 'PROTECTION', f => f.rule.reviewers[0].reviewer.id = 2],
  ['prior two-person policy cannot substitute for owner policy', 'PROTECTION', f => f.rule.prevent_self_review = true],
  ['unspecified policy', 'PROTECTION', f => delete f.rule.prevent_self_review],
  ['string boolean', 'PROTECTION', f => f.rule.prevent_self_review = 'false'],
  ['team', 'PROTECTION', f => f.rule.reviewers[0].type = 'Team'],
  ['bot', 'PROTECTION', f => f.rule.reviewers[0].reviewer.type = 'Bot'],
  ['extra reviewer', 'PROTECTION', f => f.rule.reviewers.push({ type: 'User', reviewer: { ...owner(), id: 2 } })],
  ['duplicate reviewer rule', 'PROTECTION', f => f.policy.protection_rules.push(structuredClone(f.rule))],
  ['missing review identity', 'PROTECTION', f => delete f.rule.reviewers[0].reviewer],
  ['wrong owner label', 'PROTECTION', f => f.rule.reviewers[0].reviewer.login = 'other'],
  ['other repository ID', 'STALE_RUN', f => f.run.repository.id++],
  ['transferred repository', 'STALE_RUN', f => f.run.repository.owner.id++],
  ['other repository name', 'STALE_RUN', f => f.run.repository.full_name = 'other/project'],
  ['unknown repository', 'STALE_RUN', f => delete f.run.repository],
  ['other head ID', 'STALE_RUN', f => f.run.head_repository.id++],
  ['other head owner', 'STALE_RUN', f => f.run.head_repository.owner.type = 'Organization'],
  ['another triggering user', 'STALE_RUN', f => f.run.triggering_actor.id++],
  ['another initiator', 'STALE_RUN', f => f.run.actor.id++],
  ['bot initiator', 'STALE_RUN', f => f.run.actor.type = 'Bot'],
  ['no named reviewer', 'PROTECTION', f => f.rule.reviewers = []],
  ['master tag', 'PROTECTION', f => f.branches.branch_policies[0].type = 'tag'],
  ['unknown ref type', 'PROTECTION', f => delete f.branches.branch_policies[0].type],
  ['extra branch policy', 'PROTECTION', f => f.branches.total_count++],
  ['deleted and recreated', 'TARGET', f => f.policy.id++],
  ['approval omitted', 'REVIEW', f => f.approvals.pop()],
  ['rejected', 'REVIEW', f => f.review.state = 'rejected'],
  ['wrong environment', 'REVIEW', f => f.review.environments[0].id++],
  ['unlisted reviewer', 'REVIEW', f => f.review.user.id++],
  ['another actor approving own run', 'STALE_RUN', f => {
    f.run.actor.id = f.run.triggering_actor.id = f.review.user.id = f.rule.reviewers[0].reviewer.id = 2;
  }],
  ['duplicate approval', 'REVIEW', f => f.approvals.push(structuredClone(f.review))],
  ['other approving login', 'REVIEW', f => f.review.user.login = 'other'],
  ['bot approval', 'REVIEW', f => f.review.user.type = 'Bot'],
  ['missing approval identity', 'REVIEW', f => delete f.review.user],
  ['approval without binding', 'BINDING', f => delete f.review.comment],
  ['other run', 'BINDING', f => f.review.comment = f.review.comment.replace('42', '43')],
  ['different approved SHA', 'BINDING', f => f.review.comment = f.review.comment.replace(sha, 'd'.repeat(40))],
  ['deploy replaced during wait', 'DEPLOY_CHANGED', f => f.project.published_deploy.id = fresh],
  ['wrong site', 'DEPLOY_CHANGED', f => f.deploy.site_id = 'other'],
  ['locked for rollback', 'PUBLISH_CONTROLS', f => f.deploy.locked = true],
  ['unknown lock', 'PUBLISH_CONTROLS', f => f.deploy.locked = null],
  ['missing site lock', 'PUBLISH_CONTROLS', f => delete f.project.published_deploy.locked],
  ['automatic builds active', 'PUBLISH_CONTROLS', f => f.project.build_settings.stop_builds = false],
  ['already published commit', 'VERSION', f => f.deploy.title = 'verified-master-' + sha],
  ['API unavailable', 'READBACK', f => f.options.fetchImpl = async () => { throw new Error('provider-private'); }],
  ['no environment', 'READBACK', f => f.options.fetchImpl = async () => new Response('provider-private', { status: 404 })],
]) {
  test('fail closed / ' + name, async () => {
    const check = fixture();
    mutate(check);
    await assert.rejects(guardProduction('before', check.options), { message: 'RELEASE_STOP_' + code });
    if (['PROTECTION', 'READBACK', 'STALE_RUN'].includes(code)) {
      await assert.rejects(guardProduction('preflight', check.options), { message: 'RELEASE_STOP_' + code });
    }
  });
}

const baseline511 = '6b33b41a716020189f352497';
test('the superseded production deploy cannot use a manual lock confirmation', async () => {
  const prior = '6b11380270da9761b186eadd';
  const f = fixture('push', prior, prior);
  f.review.comment += ' netlify-unlocked-confirmed';
  f.deploy.locked = f.project.published_deploy.locked = null;
  await assert.rejects(guardProduction('before', f.options), /STOP_BINDING/);
});

function confirmed(event, stage) {
  const f = fixture(event, stage === 'after' ? fresh : baseline511, baseline511);
  f.review.comment += ' netlify-unlocked-confirmed';
  f.deploy.locked = f.project.published_deploy.locked = null;
  return f;
}

for (const event of ['push', 'workflow_dispatch']) {
  for (const stage of ['before', 'after']) {
    test(event + ' / ' + stage + ' requires the scoped owner confirmation for two explicit nulls', async () => {
      const f = confirmed(event, stage);
      assert.equal(await guardProduction(stage, f.options), stage === 'after' ? fresh : baseline511);
      f.review.comment = f.review.comment.split(' ').slice(0, 4).join(' ');
      await assert.rejects(guardProduction(stage, f.options), /STOP_PUBLISH_CONTROLS/);
      f.deploy.locked = f.project.published_deploy.locked = false;
      assert.equal(await guardProduction(stage, f.options), stage === 'after' ? fresh : baseline511);
    });
  }
}

test('confirmation never admits locked, mixed, malformed or absent lock values', async () => {
  for (const stage of ['before', 'after']) {
    for (const siteLock of [true, false, null, undefined, 'false', 0]) {
      for (const deployLock of [true, false, null, undefined, 'false', 0]) {
        if (siteLock === deployLock && (siteLock === false || siteLock === null)) continue;
        const f = confirmed('push', stage);
        f.project.published_deploy.locked = siteLock;
        f.deploy.locked = deployLock;
        await assert.rejects(guardProduction(stage, f.options), /STOP_PUBLISH_CONTROLS/);
      }
    }
  }
});

test('owner confirmation cannot apply to another baseline, reviewer, run, SHA or release target', async () => {
  for (const [code, change] of [
    ['BINDING', f => f.review.comment = f.review.comment.replace(baseline511, old)],
    ['BINDING', f => f.review.comment = f.review.comment.replace('42 ', '43 ')],
    ['BINDING', f => f.review.comment = f.review.comment.replace(sha, 'd'.repeat(40))],
    ['BINDING', f => f.review.comment += ' '],
    ['REVIEW', f => f.review.user.id++],
    ['EXPIRED', f => f.options.now = Date.parse(created) + 3600000],
    ['DEPLOY_CHANGED', f => f.project.published_deploy.id = fresh],
    ['PUBLISH_CONTROLS', f => f.project.build_settings.stop_builds = false],
    ['PUBLISH_CONTROLS', f => delete f.project.build_settings.stop_builds],
    ['PUBLISH_CONTROLS', f => f.project.build_settings.repo_branch = 'main'],
  ]) {
    const f = confirmed('workflow_dispatch', 'before');
    change(f);
    await assert.rejects(guardProduction('before', f.options), { message: 'RELEASE_STOP_' + code });
  }
  const f = confirmed('push', 'after');
  f.options.receipt.deploy_id = baseline511;
  await assert.rejects(guardProduction('after', f.options), /STOP_RECEIPT/);
});

test('post-publish needs CLI receipt, exact site, new deploy and matching live title even after CDN checks', async () => {
  for (const receipt of [undefined, { site_id: site, deploy_id: old }, { site_id: 'wrong', deploy_id: fresh }]) {
    await assert.rejects(guardProduction('after', { ...fixture('push', fresh).options, receipt }), /STOP_RECEIPT/);
  }
  const f = fixture('push', fresh);
  f.deploy.title = 'other';
  await assert.rejects(guardProduction('after', f.options), /STOP_VERSION/);
  f.project.published_deploy.id = old;
  await assert.rejects(guardProduction('after', f.options), /STOP_DEPLOY_CHANGED/);
});

test('policy and owner approval are read again for the same run even after the upload', async () => {
  const f = fixture('push', fresh);
  f.policy.protection_rules.unshift({ type: 'wait_timer', wait_timer: 0 });
  assert.equal(await guardProduction('preflight', f.options), 3);
  f.rule.prevent_self_review = true;
  await assert.rejects(guardProduction('after', f.options), /STOP_PROTECTION/);
  f.rule.prevent_self_review = false;
  f.review.user.id++;
  await assert.rejects(guardProduction('after', f.options), /STOP_REVIEW/);
  assert.ok(f.calls.every(url => url.startsWith('https://api.github.com/')));
});
