import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildMemberRuntime } from './preview-member-runtime.mjs';

const origin = 'https://memberwebsocket-dev-netlify.netlify.app';
const files = ['index.html', 'config/config.json', 'config.json'];
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
const check = ok => { if (!ok) throw new Error('PRODUCTION_ENTRY_MISMATCH'); };

function load({ root, sha }) {
  check(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha));
  const bytes = files.map(name => readFileSync(join(root, name)));
  const html = bytes[0].toString('utf8');
  for (const token of ['<title>會員中心</title>', '<p class="kicker">Lumen Club</p>', '<h1>會員中心</h1>',
    '<p>這裡是正式服務。送出預約或變更後，系統會更新實際紀錄。</p>', 'id="site-build-version"',
    'data-commit="' + sha.slice(0, 7) + '"']) check(html.split(token).length === 2);
  const links = [...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]);
  const entries = ['./member/', './points/', './event/', './calendar/', './booking/', './admin/', './admin/#booking'];
  check(links.length === entries.length && entries.every((entry, i) => entry === links[i]));
  check(!/測試站|測試環境|不影響目前正式|Supabase Dev|會員中心 DEV|MemberWebsocket-dev|bmwhojszsnxliekkhrka/i.test(html));
  const expected = buildMemberRuntime({ BRANCH: 'master', CONTEXT: 'production' });
  const config = Buffer.from(JSON.stringify(expected, null, 2) + '\n');
  check(bytes[1].equals(config) && bytes[2].equals(config));
  // Bind the short badge and generated build timestamp to the full run SHA and retained bytes.
  return { bytes, seal: fingerprint(JSON.stringify([sha, ...bytes.map(fingerprint)])) };
}

export function verifyBundle(input) {
  return load(input).seal;
}

export async function verifyCdn({ root, sha, digest, fetchImpl }) {
  const { bytes, seal } = load({ root, sha });
  check(seal === digest);
  const abort = new AbortController();
  try {
    await Promise.all(files.map(async (name, i) => {
      const res = await fetchImpl(origin + '/' + (i ? name : ''), {
        method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
      });
      check(res.status === 200 && !res.redirected && res.body);
      const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      check(type === (i ? 'application/json' : 'text/html'));
      // Compare decoded HTTP entity bytes. Never print a body or trust a shared short badge.
      let offset = 0;
      for await (const chunk of res.body) {
        check(bytes[i].subarray(offset, offset + chunk.length).equals(chunk));
        offset += chunk.length;
      }
      check(offset === bytes[i].length);
    }));
  } catch {
    abort.abort();
    throw new Error('PRODUCTION_CDN_MISMATCH');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2], env = process.env;
    const input = { root: 'dist', sha: env.GITHUB_SHA, digest: env.PRODUCTION_ENTRY_DIGEST };
    check(env.GITHUB_REF === 'refs/heads/master' && env.GITHUB_RUN_ATTEMPT === '1' &&
      ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) &&
      env.GITHUB_WORKFLOW_REF === 'yongshengchen0615/memberwebsocket-dev-netlify/.github/workflows/publish-netlify.yml@refs/heads/master');
    if (mode === 'seal') {
      check(env.COMMIT_REF === input.sha);
      appendFileSync(env.GITHUB_ENV, 'PRODUCTION_ENTRY_DIGEST=' + verifyBundle(input) + '\n');
    } else if (mode === 'check') check(verifyBundle(input) === input.digest);
    else if (mode === 'readback') await verifyCdn({ ...input, fetchImpl: fetch });
    else check(false);
  } catch {
    console.error('Production landing page or public settings could not be verified');
    process.exitCode = 1;
  }
}
