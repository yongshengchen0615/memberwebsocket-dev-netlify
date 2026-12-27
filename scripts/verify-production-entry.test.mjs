import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildMemberRuntime } from './preview-member-runtime.mjs';
import { verifyBundle, verifyCdn } from './verify-production-entry.mjs';

const sha = 'a'.repeat(40);
const config = branch => JSON.stringify(buildMemberRuntime({ BRANCH: branch }), null, 2) + '\n';
const pages = {
  '/': '<title>會員中心</title><p class="kicker">Lumen Club</p><h1>會員中心</h1>' +
    '<p>這裡是正式服務。送出預約或變更後，系統會更新實際紀錄。</p>' +
    ['member', 'points', 'event', 'calendar', 'booking', 'admin', 'admin/#booking'].map(name =>
      '<a href="./' + name + (name.endsWith('#booking') ? '' : '/') + '">link</a>').join('') +
    '<small id="site-build-version" data-commit="aaaaaaa">v261227.120000-000001</small>',
  '/config/config.json': config('master'), '/config.json': config('master'),
};
const testing = config('Integrated-Marketing-Platform');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'prod-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'dist');
  mkdirSync(join(root, 'config'), { recursive: true });
  const put = (route, body) => writeFileSync(join(root, route === '/' ? 'index.html' : route), body);
  for (const [route, body] of Object.entries(pages)) put(route, body);
  return { dir, root, sha, put, digest: verifyBundle({ root, sha }) };
}
function mock(change = (path, body, init) => new Response(body, init)) {
  return async (url, opts) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://memberwebsocket-dev-netlify.netlify.app');
    assert.ok(Object.hasOwn(pages, pathname));
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.cache, 'no-store');
    assert.ok(!opts.headers);
    return change(pathname, pages[pathname], { headers: { 'Content-Type':
      (pathname === '/' ? 'text/html' : 'application/json') + '; charset=utf-8' } });
  };
}

test('retained master entry is checked again before writing, including both public config paths', t => {
  const f = fixture(t);
  for (const change of ['測試站','Supabase Dev','測試環境','bmwhojszsnxliekkhrka']) {
    f.put('/', pages['/'] + change);
    assert.throws(() => verifyBundle(f), /MISMATCH/);
  }
  for (const token of ['<title>會員中心</title>', 'Lumen Club', '<h1>會員中心</h1>', '更新實際紀錄', './admin/#booking', 'aaaaaaa']) {
    f.put('/', pages['/'].replace(token, 'changed'));
    assert.throws(() => verifyBundle(f), /MISMATCH/);
  }
  f.put('/', pages['/']);
  for (const path of ['/config.json','/config/config.json']) {
    for (const invalid of [testing, '{}', pages[path] + ' ', pages[path].replace('brandName','other')]) {
      f.put(path, invalid);
      assert.throws(() => verifyBundle(f), /MISMATCH/);
    }
    f.put(path, pages[path]);
  }
  f.put('/config.json', testing);
  f.put('/config/config.json', testing);
  assert.throws(() => verifyBundle(f), /MISMATCH/);
});

test('the old build timestamp, changed local artifact or same seven-character SHA prefix cannot pass', async t => {
  const f = fixture(t);
  await verifyCdn({ ...f, fetchImpl: mock() });
  let calls = 0;
  const fetchImpl = () => { calls++; throw Error('unexpected'); };
  await assert.rejects(verifyCdn({ ...f, sha: 'a'.repeat(39) + 'b', fetchImpl }), /ENTRY_MISMATCH/);
  f.put('/', pages['/'].replace('000001', '000002'));
  await assert.rejects(verifyCdn({ ...f, fetchImpl }), /ENTRY_MISMATCH/);
  assert.equal(calls, 0);
});

test('every readback attempt needs all three distinct, current files without redirects or error bodies', async t => {
  const f = fixture(t);
  for (const route of Object.keys(pages)) {
    for (const bad of [
      (body, init) => new Response(route === '/' ? body.replace('000001', '000002') : testing, init),
      (body, init) => new Response(body.slice(0,-1), init),
      (body, init) => new Response(body + 'extra', init),
      (body, init) => new Response(body, { ...init, status: 404 }),
      body => new Response(body, { headers: { 'Content-Type':'text/plain' } }),
      () => Response.redirect('https://example.invalid', 302),
      () => { throw Error('private-provider-details'); },
    ]) {
      const fetchImpl = mock((path, body, init) => route === path ? bad(body, init) : new Response(body, init));
      await assert.rejects(verifyCdn({ ...f, fetchImpl }), { message: 'PRODUCTION_CDN_MISMATCH' });
    }
  }
  const visited = [];
  await verifyCdn({ ...f, fetchImpl: mock((path, body, init) => { visited.push(path); return new Response(body, init); }) });
  assert.deepEqual(visited.sort(), Object.keys(pages).sort());
});

test('offline CLI binds seal to master, rejects other source, stale digest and mutated output', t => {
  const f = fixture(t);
  const env = { GITHUB_REF: 'refs/heads/master', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'push',
    GITHUB_SHA: sha, COMMIT_REF: sha, GITHUB_ENV: join(f.dir, 'env-file'),
    GITHUB_WORKFLOW_REF: 'yongshengchen0615/memberwebsocket-dev-netlify/.github/workflows/publish-netlify.yml@refs/heads/master' };
  const cli = (mode, changes = {}) => spawnSync(process.execPath,
    [fileURLToPath(new URL('./verify-production-entry.mjs', import.meta.url)), mode],
    { cwd: f.dir, env: { ...env, ...changes }, encoding: 'utf8' }).status;
  assert.equal(cli('seal', { COMMIT_REF: 'b'.repeat(40) }), 1);
  assert.equal(cli('seal', { GITHUB_REF: 'refs/heads/main' }), 1);
  assert.equal(cli('seal'), 0);
  assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), 'PRODUCTION_ENTRY_DIGEST=' + f.digest + '\n');
  assert.equal(cli('check'), 1);
  assert.equal(cli('check', { PRODUCTION_ENTRY_DIGEST: f.digest }), 0);
  f.put('/', pages['/'] + 'changed');
  assert.equal(cli('check', { PRODUCTION_ENTRY_DIGEST: f.digest }), 1);
});
