import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'yongshengchen0615/memberwebsocket-dev-netlify';
const isOwner = user => user?.id === 26042202 && user.type === 'User' && user.login === 'yongshengchen0615';
const isReleaseRepository = value => value?.id === 1421733212 && value.full_name === repo && isOwner(value.owner);
const site = '196e1d2c-8216-4ba8-aeb9-1706660adc2b';
const environmentId = 32488234987;
const workflow = '.github/workflows/publish-netlify.yml';
const deployId = value => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const releaseRun = run => run?.path === workflow && run.run_attempt === 1 &&
  ['push', 'workflow_dispatch'].includes(run.event) && run.head_branch === 'master' &&
  isReleaseRepository(run.repository) && isReleaseRepository(run.head_repository) &&
  isOwner(run.actor) && isOwner(run.triggering_actor) && commit(run.head_sha);
const terminal = new Set(['ready', 'error', 'rejected', 'canceled', 'cancelled']);

function requireProof(condition, code) {
  if (!condition) throw new Error('RELEASE_STOP_' + code);
}

// Only this job's bind step can capture a baseline. Every later writer must
// use that exact deployment, even if a different, otherwise valid one appears.
function binding(run, prior, previousSha, published) {
  return [run.id, run.head_sha, prior, previousSha, published].join(':');
}

function checkPolicy(policy, branches) {
  requireProof(policy?.id === environmentId && policy.name === 'production' &&
    policy.can_admins_bypass === false &&
    Array.isArray(policy.protection_rules) && policy.protection_rules.length === 1 &&
    policy.protection_rules[0]?.type === 'branch_policy' &&
    policy.deployment_branch_policy?.protected_branches === false &&
    policy.deployment_branch_policy.custom_branch_policies === true &&
    branches?.total_count === 1 && branches.branch_policies?.length === 1 &&
    branches.branch_policies[0]?.type === 'branch' && branches.branch_policies[0].name === 'master', 'PROTECTION');
}

function checkDeployment(project, deploy, expected, sourceSha) {
  const published = project?.published_deploy;
  requireProof(project?.id === site && project.build_settings?.repo_path === repo &&
    project.build_settings.repo_branch === 'master' && typeof project.build_settings.stop_builds === 'boolean',
    'PUBLISH_CONTROLS');
  requireProof(published?.id === expected && deploy?.id === expected && deploy.site_id === site &&
    deploy.branch === 'master' && deploy.context === 'production' && deploy.state === 'ready' &&
    Number.isFinite(Date.parse(deploy.published_at)), 'DEPLOY_CHANGED');
  requireProof(deploy.title === 'verified-master-' + sourceSha &&
    (deploy.commit_ref == null || deploy.commit_ref === sourceSha), 'VERSION');
  // Netlify CLI deployments on this site return two explicit nulls. Only
  // accept that representation with independent run provenance or a fresh
  // CLI receipt, never a missing field, conflicting values or a positive lock.
  requireProof(Object.hasOwn(published, 'locked') && Object.hasOwn(deploy, 'locked') &&
    published.locked === deploy.locked && (deploy.locked === false ||
      (deploy.locked === null && deploy.build_id === null && deploy.commit_ref === null)),
    'PUBLISH_CONTROLS');
}

// Read-only. No approval, unlock, retry or change to shared TEST builds.
export async function guardProduction(stage, { env = process.env, fetchImpl = fetch, now = Date.now(), receipt } = {}) {
  const { GITHUB_RUN_ID: id, GITHUB_SHA: sha, GITHUB_EVENT_NAME: event } = env;
  requireProof(['preflight', 'bind', 'before', 'after'].includes(stage) &&
    env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/master' &&
    env.GITHUB_WORKFLOW_REF === repo + '/' + workflow + '@refs/heads/master' &&
    env.GITHUB_RUN_ATTEMPT === '1' && ['push', 'workflow_dispatch'].includes(event) &&
    /^[1-9]\d*$/.test(id) && commit(sha), 'SOURCE');

  async function read(url, token) {
    requireProof(token, 'CREDENTIAL');
    try {
      const res = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' } });
      if (res.ok) return await res.json();
    } catch { /* Provider payloads and request details are not diagnostics. */ }
    requireProof(false, 'READBACK');
  }
  const github = path => read('https://api.github.com/repos/' + repo + path, env.GH_TOKEN);
  const netlify = path => read('https://api.netlify.com/api/v1' + path, env.NETLIFY_AUTH_TOKEN);
  const [run, ref, policy, branches] = await Promise.all([
    github('/actions/runs/' + id), github('/git/ref/heads/master'), github('/environments/production'),
    github('/environments/production/deployment-branch-policies'),
  ]);
  requireProof(releaseRun(run) && run.status === 'in_progress' && String(run.id) === id &&
    run.head_sha === sha && run.event === event && ref?.object?.sha === sha, 'STALE_RUN');
  const started = Date.parse(run.created_at);
  requireProof(now >= started && now - started < 60 * 60 * 1000, 'EXPIRED');
  checkPolicy(policy, branches);
  if (stage === 'preflight') return policy.id;
  requireProof(String(policy.id) === env.REVIEW_ENVIRONMENT_ID && env.NETLIFY_SITE_ID === site, 'TARGET');

  const key = env.PRODUCTION_RELEASE_BINDING;
  if (stage === 'bind') requireProof(key === undefined, 'BINDING');
  else requireProof(typeof key === 'string' && key.length > 0, 'BINDING');
  const [,, prior, previousSha, published] = key?.split(':') ?? [];
  if (stage !== 'bind') {
    requireProof(deployId(prior) && commit(previousSha) && previousSha !== sha &&
      /^\d{13}$/.test(published) && key === binding(run, prior, previousSha, published), 'BINDING');
  }
  const after = stage === 'after';
  if (after) requireProof(receipt?.site_id === site && deployId(receipt.deploy_id) &&
    receipt.deploy_id !== prior, 'RECEIPT');

  const [project, history, recent] = await Promise.all([
    netlify('/sites/' + site),
    stage === 'bind' ? github('/actions/workflows/publish-netlify.yml/runs?branch=master&status=success&per_page=1') : null,
    netlify('/sites/' + site + '/deploys?per_page=100'),
  ]);
  // Native production builds are blocked in netlify.toml and in the build
  // command itself. Do not disable unrelated branch builds or deploy previews.
  requireProof(Array.isArray(recent) && recent.length > 0 && recent.every(item => item &&
    (terminal.has(item.state) || (['branch-deploy', 'deploy-preview'].includes(item.context) && item.branch !== 'master'))), 'COMPETING_DEPLOY');
  const expected = stage === 'bind' ? project?.published_deploy?.id : after ? receipt.deploy_id : prior;
  requireProof(deployId(expected) && project?.published_deploy?.id === expected, 'DEPLOY_CHANGED');
  const deploy = await netlify('/deploys/' + expected);
  if (stage === 'bind') {
    const previous = history?.workflow_runs?.[0];
    requireProof(releaseRun(previous) && previous.status === 'completed' && previous.conclusion === 'success' &&
      Number.isSafeInteger(previous.id) && previous.id > 0 && previous.id !== run.id && previous.head_sha !== sha, 'BASELINE');
    checkDeployment(project, deploy, expected, previous.head_sha);
    const publishedAt = Date.parse(deploy.published_at);
    requireProof(Date.parse(previous.created_at) <= publishedAt &&
      publishedAt < Date.parse(previous.updated_at) + 1000 && publishedAt < started, 'BASELINE');
    return binding(run, expected, previous.head_sha, publishedAt);
  }
  checkDeployment(project, deploy, expected, after ? sha : previousSha);
  if (after) requireProof(Date.parse(deploy.published_at) >= started, 'RECEIPT');
  else requireProof(Date.parse(deploy.published_at) === Number(published), 'DEPLOY_CHANGED');
  return expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const stage = process.argv[2];
    const receipt = stage === 'after' ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : undefined;
    const proof = await guardProduction(stage, { receipt });
    if (stage === 'preflight') appendFileSync(process.env.GITHUB_OUTPUT, 'environment_id=' + proof + '\n');
    else if (stage === 'bind') appendFileSync(process.env.GITHUB_ENV, 'PRODUCTION_RELEASE_BINDING=' + proof + '\n');
    else console.log('Production ' + stage + ' deploy verified: ' + proof);
  } catch (error) {
    console.error(/^RELEASE_STOP_[A-Z_]+$/.test(error.message) ? error.message : 'RELEASE_STOP_INVALID_EVIDENCE');
    process.exitCode = 1;
  }
}
