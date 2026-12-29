import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'yongshengchen0615/memberwebsocket-dev-netlify';
// Pin both numeric identities. A rename, repository transfer, or account change
// needs a new release review, not a runtime flag or an actor-supplied login.
const isOwner = user => user?.id === 26042202 && user.type === 'User' && user.login === 'yongshengchen0615';
const isReleaseRepository = value => value?.id === 1421733212 && value.full_name === repo && isOwner(value.owner);
const site = '196e1d2c-8216-4ba8-aeb9-1706660adc2b';
// #511 only: the owner can attest to the UI state for this specific baseline.
// Never infer an unlocked deploy from an absent or null value alone.
const reviewedBaseline = '6b33b41a716020189f352497';
const workflow = '.github/workflows/publish-netlify.yml';
const deployId = value => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
const validId = value => Number.isSafeInteger(value) && value > 0;
function requireProof(condition, code) {
  if (!condition) throw new Error('RELEASE_STOP_' + code);
}

// Read-only interlock. It does not grant release authority, unlock a deploy or retry a write.
export async function guardProduction(stage, { env = process.env, fetchImpl = fetch, now = Date.now(), receipt } = {}) {
  const { GITHUB_RUN_ID: id, GITHUB_SHA: sha, GITHUB_EVENT_NAME: event } = env;
  requireProof(['preflight', 'before', 'after'].includes(stage) &&
    env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/master' &&
    env.GITHUB_WORKFLOW_REF === repo + '/' + workflow + '@refs/heads/master' &&
    env.GITHUB_RUN_ATTEMPT === '1' && ['push', 'workflow_dispatch'].includes(event) &&
    /^[1-9]\d*$/.test(id) && /^[a-f0-9]{40}$/.test(sha), 'SOURCE');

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
  const runPath = '/actions/runs/' + id;
  const [run, ref, policy, branches] = await Promise.all([
    github(runPath), github('/git/ref/heads/master'), github('/environments/production'),
    github('/environments/production/deployment-branch-policies'),
  ]);
  requireProof(run?.status === 'in_progress' && String(run.id) === id && run.run_attempt === 1 &&
    run.path === workflow && isReleaseRepository(run.repository) && isReleaseRepository(run.head_repository) &&
    run.head_sha === sha &&
    run.event === event && run.head_branch === 'master' && ref?.object?.sha === sha &&
    isOwner(run.actor) && isOwner(run.triggering_actor), 'STALE_RUN');
  const age = now - Date.parse(run.created_at);
  requireProof(age >= 0 && age < 60 * 60 * 1000, 'EXPIRED');
  const rules = Array.isArray(policy?.protection_rules)
    ? policy.protection_rules.filter(r => r?.type === 'required_reviewers') : [];
  const rule = rules.length === 1 ? rules[0] : null;
  const reviewer = Array.isArray(rule?.reviewers) && rule.reviewers.length === 1 ? rule.reviewers[0] : null;
  requireProof(policy?.deployment_branch_policy?.protected_branches === false &&
    validId(policy?.id) && policy.name === 'production' && rule?.prevent_self_review === false &&
    reviewer?.type === 'User' && isOwner(reviewer.reviewer) &&
    policy.deployment_branch_policy?.custom_branch_policies === true &&
    branches?.total_count === 1 && branches.branch_policies?.length === 1 &&
    branches.branch_policies[0].type === 'branch' && branches.branch_policies[0].name === 'master', 'PROTECTION');
  if (stage === 'preflight') return policy.id;

  requireProof(String(policy.id) === env.REVIEW_ENVIRONMENT_ID && env.NETLIFY_SITE_ID === site, 'TARGET');
  const approvals = await github(runPath + '/approvals');
  const review = Array.isArray(approvals) && approvals.length === 1 && approvals[0];
  requireProof(review?.state === 'approved' && review.environments?.length === 1 &&
    review.environments[0].id === policy.id && review.environments[0].name === policy.name &&
    isOwner(review.user), 'REVIEW');
  const prior = typeof review.comment === 'string' ? review.comment.split(' ')[3] : undefined;
  const binding = ['release', id, sha, prior].join(' ');
  const ownerConfirmed = prior === reviewedBaseline && review.comment === binding + ' netlify-unlocked-confirmed';
  requireProof(deployId(prior) && (review.comment === binding || ownerConfirmed), 'BINDING');
  const expected = stage === 'after' ? receipt?.deploy_id : prior;
  requireProof(deployId(expected) && (stage !== 'after' || (receipt.site_id === site && expected !== prior)), 'RECEIPT');
  const [project, deploy] = await Promise.all([netlify('/sites/' + site), netlify('/deploys/' + expected)]);
  requireProof(project?.id === site && project.published_deploy?.id === expected &&
    deploy?.id === expected && deploy.site_id === site && deploy.branch === 'master' &&
    deploy.context === 'production' && deploy.state === 'ready', 'DEPLOY_CHANGED');
  const published = project.published_deploy;
  const locksAgree = Object.hasOwn(published, 'locked') && Object.hasOwn(deploy, 'locked') &&
    published.locked === deploy.locked;
  const lockVerified = locksAgree && (deploy.locked === false || (deploy.locked === null && ownerConfirmed));
  const master = project.build_settings?.repo_branch === 'master';
  const stopped = project.build_settings?.stop_builds === true;
  if (!lockVerified || !master || !stopped) {
    // Report only boolean decisions. No response bodies, credentials or reviewer text.
    const error = new Error('RELEASE_STOP_PUBLISH_CONTROLS');
    error.controls = { master, stopped, locksAgree, lockVerified };
    throw error;
  }
  requireProof(stage === 'after' ? deploy.title === 'verified-master-' + sha :
    deploy.title !== 'verified-master-' + sha && deploy.commit_ref !== sha, 'VERSION');
  return expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const stage = process.argv[2];
    const receipt = stage === 'after' ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : undefined;
    const proof = await guardProduction(stage, { receipt });
    if (stage === 'preflight') appendFileSync(process.env.GITHUB_OUTPUT, 'environment_id=' + proof + '\n');
    else console.log('Production ' + stage + ' deploy verified: ' + proof);
  } catch (error) {
    if (error.message === 'RELEASE_STOP_PUBLISH_CONTROLS') console.error(JSON.stringify(error.controls));
    console.error(/^RELEASE_STOP_[A-Z_]+$/.test(error.message) ? error.message : 'RELEASE_STOP_INVALID_EVIDENCE');
    process.exitCode = 1;
  }
}
