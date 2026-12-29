import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyPlatformPreview, previewPages, previewAssets } from './verify-platform-preview.mjs';

const commit = 'a'.repeat(40);
const base = 'https://preview.example';
const api = 'https://backend.example/functions/v1/platform-api';

const testingConfig = JSON.parse(await readFile(new URL('../MemberWebsocket-dev/config/testing/config.json', import.meta.url), 'utf8'));

async function fixture(t, mutate = () => {}) {
  const dist = await mkdtemp(path.join(tmpdir(), 'preview-smoke-'));
  t.after(() => rm(dist, { recursive: true, force: true }));
  const files = new Map();
  for (const [url, file] of [...previewPages, ...previewAssets]) {
    const body = file.endsWith('.html')
      ? `<html><small id="site-build-version" data-commit="${commit.slice(0, 7)}">v261021.000000-abcdef</small></html>`
      : (file === 'config.json' || file === 'config/config.json') ? JSON.stringify({ ...testingConfig, pricePublishing: true }) : `asset:${file}`;
    await mkdir(path.dirname(path.join(dist, file)), { recursive: true });
    await writeFile(path.join(dist, file), body);
    files.set(url, body);
  }
  const checks = [];
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: String(url), method: options.method || 'GET' });
    let response;
    if (String(url) === api) {
      response = options.method === 'OPTIONS'
        ? new Response(null, { status: 204, headers: { 'access-control-allow-origin': base, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'Origin' } })
        : Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401, headers: { 'access-control-allow-origin': base, 'cache-control': 'no-store' } });
    } else if (parsed.pathname === '/admin/platform/') {
      response = new Response(null, { status: 301, headers: { location: '/platform/' } });
    } else {
      response = new Response(files.get(parsed.pathname) ?? 'missing', { status: files.has(parsed.pathname) ? 200 : 404 });
    }
    return await mutate({ url: String(url), options, response, calls }) || response;
  };
  return { dist, calls, checks, options: { base, api, commit, dist, fetchImpl, attempts: 2, delayMs: 0, onCheck: check => checks.push(check) } };
}

test('verifies every published page, exact asset bytes, legacy redirect, preflight and authentication', async t => {
  const f = await fixture(t);
  const result = await verifyPlatformPreview(f.options);
  assert.equal(result.passedChecks, previewPages.length + previewAssets.length + 3);
  assert.equal(result.commit, commit);
  assert.ok(f.calls.some(x => x.url.endsWith('/booking/admin/')));
  assert.ok(f.calls.some(x => x.url.endsWith('/technician/')));
  assert.ok(f.checks.every(x => x.ok));
  assert.ok(f.calls.some(x => x.url === api && x.method === 'POST'));
});

test('the success summary preserves per-resource diagnostics when added to the saved report', async t => {
  const f = await fixture(t);
  const result = await verifyPlatformPreview(f.options);
  const report = { checks: f.checks };
  Object.assign(report, result, { ok: true });
  assert.equal(report.checks, f.checks);
  assert.equal(report.checks.length, previewPages.length + previewAssets.length + 3);
  assert.equal(report.passedChecks, previewPages.length + previewAssets.length + 3);
});

test('each changed UI script must match exact artifact bytes', async t => {
  for (const file of ['/technician/app.js', '/admin/technician-portal-admin.js', '/admin/business-line-settings.js', '/admin/booking-risk.js', '/points/point-transfer.js', '/member/member-invitations.js', '/member/app.js']) {
    const f = await fixture(t, ({ url }) => new URL(url).pathname === file ? new Response('stale UI script') : undefined);
    await assert.rejects(verifyPlatformPreview(f.options), /remote bytes do not match/);
  }
});

test('canonical member APIs must pass preflight and reject missing LINE identity', async t => {
  const f = await fixture(t);
  const endpoints = ['api', 'member-profile-api', 'member-growth-api'].map(name => `https://backend.example/functions/v1/${name}`);
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    if (!endpoints.includes(String(url))) return f.options.fetchImpl(url, options);
    calls.push({ url: String(url), method: options.method });
    // The canonical /api checks action-to-clientType before missing credentials.
    // A mismatched smoke request must fail, exactly as the real handler does.
    if (String(url).endsWith('/api') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      if (body.action !== 'user.member.profile.save' || body.clientType !== 'member') {
        return Response.json({ error: { code: 'CLIENT_TYPE_MISMATCH' } }, { status: 400 });
      }
    }
    // Growth validates its action allowlist before authentication. A profile
    // write cannot prove that the growth endpoint rejects missing identity.
    if (String(url).endsWith('/member-growth-api') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      if (body.action !== 'member.line.official-account' || body.clientType !== 'member') {
        return Response.json({ error: { code: 'CLIENT_ACTION_MISMATCH' } }, { status: 403 });
      }
      assert.deepEqual(body, { action: 'member.line.official-account', clientType: 'member' });
      const headers = new Headers(options.headers);
      assert.equal(headers.has('authorization'), false);
      assert.equal(headers.has('apikey'), false);
    }
    return options.method === 'OPTIONS'
      ? new Response(null, { status: 204, headers: { 'access-control-allow-origin': base, 'access-control-allow-methods': 'POST,OPTIONS', 'access-control-allow-headers': 'content-type,apikey', vary:'Origin' } })
      : Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401, headers: { 'access-control-allow-origin': base, 'cache-control': 'no-store' } });
  };
  const result = await verifyPlatformPreview({ ...f.options, memberApis: endpoints, fetchImpl });
  assert.equal(result.passedChecks, previewPages.length + previewAssets.length + 3 + 6);
  assert.equal(calls.length, 6);
  const growth = endpoints.find(url => url.endsWith('/member-growth-api'));
  await assert.rejects(verifyPlatformPreview({ ...f.options, memberApis: endpoints,
    fetchImpl: (url, options) => String(url) === growth && options.method === 'POST'
      ? Response.json({ error: { code: 'CLIENT_ACTION_MISMATCH' } }, {
        status: 403, headers: { 'access-control-allow-origin': base, 'cache-control': 'no-store' },
      }) : fetchImpl(url, options),
  }), /must reject without identity/);
  await assert.rejects(verifyPlatformPreview({ ...f.options, memberApis: endpoints,
    fetchImpl: (url, options) => endpoints.includes(String(url)) && options.method === 'OPTIONS'
      ? new Response(null,{status:204,headers:{'access-control-allow-origin':base}}) : fetchImpl(url,options),
  }), /preflight contract failed/);
  const diagnostics=[];
  await assert.rejects(verifyPlatformPreview({ ...f.options, memberApis: endpoints, onCheck: check=>diagnostics.push(check),
    fetchImpl: (url, options) => endpoints.includes(String(url)) && options.method === 'POST'
      ? new Response('SECRET-MEMBER-RESPONSE-SENTINEL',{status:401}) : fetchImpl(url,options),
  }), /must contain valid JSON/);
  assert.doesNotMatch(JSON.stringify(diagnostics),/SECRET-MEMBER-RESPONSE-SENTINEL/);
  await assert.rejects(verifyPlatformPreview({ ...f.options, memberApis: endpoints,
    fetchImpl: (url, options) => endpoints.includes(String(url)) && options.method === 'POST'
      ? Response.json({ ok: true }) : fetchImpl(url, options),
  }), /must reject without identity/);
});

test('Integrated verification refuses missing canonical config before any HTTP calls',async t=>{
 const f=await fixture(t);
 await assert.rejects(verifyPlatformPreview({...f.options,memberRuntimeRequired:true}),/required canonical development API routes/);
 assert.equal(f.calls.length,0);
});


test('AC-PT-003: Integrated rejects a legacy preview API route before any network calls',async t=>{
 const f=await fixture(t);
 const file=path.join(f.dist,'config.json');
 await writeFile(file,JSON.stringify({
  ...testingConfig,pricePublishing:true,
  supabaseFunctionUrl:'https://backend.example/functions/v1/api',
  memberGrowthFunctionUrl:'https://backend.example/functions/v1/member-growth-api-preview'
 }));
 await assert.rejects(verifyPlatformPreview({...f.options,memberRuntimeRequired:true,
  memberApis:['api','member-profile-api','member-growth-api'].map(name=>'https://backend.example/functions/v1/'+name)}),
  /required canonical development API routes/);
 assert.equal(f.calls.length,0);
});

test('a transient asset HTTP 500 is diagnosed and must pass the same byte check on retry', async t => {
  let seen = 0;
  const f = await fixture(t, ({ url }) => url.endsWith('/platform/app.js') && ++seen === 1
    ? new Response('internal failure', { status: 500, headers: { 'x-nf-request-id': 'request-500' } }) : undefined);
  await verifyPlatformPreview(f.options);
  assert.equal(seen, 2);
  assert.ok(f.checks.some(x => x.status === 500 && x.requestId === 'request-500' && !x.ok));
});

test('persistent HTTP 500 fails with the exact resource in its error', async t => {
  const f = await fixture(t, ({ url }) => url.endsWith('/config.json') ? new Response('failure', { status: 500 }) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /config\.json.*HTTP 500/);
});

test('removed LINE login gate cannot reappear in a local Platform release', async t => {
  const f = await fixture(t);
  const file = path.join(f.dist, 'platform/index.html');
  await writeFile(file, `<html><small data-commit="${commit.slice(0, 7)}"></small><section id="platformLoginGate"></section></html>`);
  await assert.rejects(verifyPlatformPreview(f.options), /retired LINE login gate/);
  assert.equal(f.calls.length, 0, 'invalid local bundle must fail before deployment traffic');
});

test('removed LINE login handlers cannot reappear in the shipped app bundle', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.dist, 'platform/app.js'), 'el("platformLoginButton").addEventListener("click",login);');
  await assert.rejects(verifyPlatformPreview(f.options), /retired LINE login gate handlers/);
  assert.equal(f.calls.length, 0);
});

test('stale HTML with a different commit never passes', async t => {
  const f = await fixture(t, ({ url, response }) => url.endsWith('/member/') ? response.text().then(body => new Response(body.replace('aaaaaaa', 'bbbbbbb'))) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /member\/.*commit/);
});

test('same-commit HTML from another build is rejected by artifact digest', async t => {
  const f = await fixture(t, ({ url, response }) => url.endsWith('/admin/') ? response.text().then(body => new Response(body + '<!-- another build -->')) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /admin\/.*artifact/);
});

test('a 200 asset with the wrong content cannot pass', async t => {
  const f = await fixture(t, ({ url }) => url.endsWith('/booking/calendar-flow.js') ? new Response('old source') : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /calendar-flow\.js.*artifact/);
});

test('wrong redirect destination is rejected', async t => {
  const f = await fixture(t, ({ url }) => url.endsWith('/admin/platform/') ? new Response(null, { status: 301, headers: { location: '/admin/' } }) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /redirect/);
});

test('API success without a token fails immediately and is never retried', async t => {
  const f = await fixture(t, ({ url, options }) => url === api && options.method === 'POST' ? Response.json({ ok: true }) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /HTTP 401/);
  assert.equal(f.calls.filter(x => x.url === api && x.method === 'POST').length, 1);
});

test('authentication rejection without origin-scoped CORS fails', async t => {
  const f = await fixture(t, ({ url, options }) => url === api && options.method === 'POST' ? Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 }) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /CORS/);
});

test('malformed API responses fail without copying response contents into diagnostics', async t => {
  const secret = 'response-content-must-not-be-logged';
  const f = await fixture(t, ({ url, options, response }) => url === api && options.method === 'POST'
    ? new Response(secret, { status: 401, headers: response.headers }) : undefined);
  await assert.rejects(verifyPlatformPreview(f.options), /valid JSON/);
  assert.equal(JSON.stringify(f.checks).includes(secret), false);
});

test('wrong auth error code, caching or preflight status cannot pass', async t => {
  for (const failure of ['error-code', 'cache', 'preflight']) {
    const f = await fixture(t, ({ url, options, response }) => {
      if (url !== api) return;
      if (failure === 'preflight' && options.method === 'OPTIONS') return new Response(null, { status: 403 });
      if (options.method !== 'POST') return;
      if (failure === 'cache') response.headers.set('cache-control', 'public');
      if (failure === 'error-code') return Response.json({ error: { code: 'WRONG_ERROR' } }, { status: 401, headers: response.headers });
    });
    await assert.rejects(verifyPlatformPreview(f.options), /AUTH_REQUIRED|no-store|HTTP 204/);
  }
});

test('transport failures retain diagnostics and persistent failures remain fatal', async t => {
  const f = await fixture(t, ({ url }) => { if (url.endsWith('/platform/')) throw new Error('network unavailable'); });
  await assert.rejects(verifyPlatformPreview(f.options), /platform\/.*network unavailable/);
  const failed = f.checks.filter(x => x.url === base + '/platform/');
  assert.equal(failed.length, 2);
  assert.ok(failed.every(x => x.ok === false && x.status === null));
  assert.equal(f.checks.filter(x => x.url === base + '/' && x.ok).length, 1);
});

test('invalid commit or retry limits fail before issuing HTTP requests', async t => {
  const f = await fixture(t);
  await assert.rejects(verifyPlatformPreview({ ...f.options, commit: 'local' }), /40-character/);
  await assert.rejects(verifyPlatformPreview({ ...f.options, attempts: 0 }), /attempts/);
  assert.equal(f.calls.length, 0);
});

