import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const [baseline, output] = process.argv.slice(2);
if (!baseline || !output) throw Error('Usage: node scripts/benchmark-line-verification.mjs BASE_SHA OUTPUT.json');
const file = 'MemberWebsocket-dev/supabase/functions/_shared/platform-auth.mjs';
const baseSha = execFileSync('git', ['rev-parse', '--verify', baseline + '^{commit}'], { encoding: 'utf8' }).trim();
const candidateSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
async function load(source, name) {
  // Both versions use the same local policy/claim dependencies. No HTTP calls
  // reach LINE: only the real verifier's injected provider is synthetic.
  const resolved = source.replace(/from '(\.\/[^']+)'/g, (_, relative) =>
    `from '${new URL(relative, pathToFileURL(file)).href}'`);
  return import('data:text/javascript;base64,' + Buffer.from(resolved + '\n// ' + name).toString('base64'));
}
const versions = {
  baseline: await load(execFileSync('git', ['show', baseSha + ':' + file], { encoding: 'utf8' }), 'baseline'),
  candidate: await load(readFileSync(file, 'utf8'), 'candidate'),
};
const now = 1_800_000_000_000, samples = 30;
const results = { baseline: {}, candidate: {} };
for (const concurrency of [2, 20]) {
  for (const name of Object.keys(versions)) results[name][concurrency] = [];
  for (let sample = 0; sample < samples; sample++) {
    for (const name of sample % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      let calls = 0;
      const verifier = versions[name].createDeploymentLineVerifiers({
        projectUrl: 'https://bmwhojszsnxliekkhrka.supabase.co', now: () => now,
        fetchImpl: async (_url, options) => {
          calls++;
          // One event-loop boundary keeps overlapping requests in flight; it
          // does not pretend to reproduce a real provider's network latency.
          await new Promise(setImmediate);
          return Response.json({ sub: 'U' + '1'.repeat(32), name: 'Synthetic', aud: options.body.get('client_id'),
            iss: 'https://access.line.me', iat: now / 1000 - 30, exp: now / 1000 + 300 });
        },
      });
      const start = performance.now();
      await Promise.all(Array.from({ length: concurrency }, () => verifier.verifyApplicantIdentity('synthetic-token', '2010791619')));
      results[name][concurrency].push({ providerCalls: calls, elapsedMs: performance.now() - start });
    }
  }
}
const summary = Object.fromEntries(Object.entries(results).map(([name, scenarios]) => [name,
  Object.fromEntries(Object.entries(scenarios).map(([concurrency, raw]) => {
    const ordered = raw.map(row => row.elapsedMs).sort((a, b) => a - b);
    return [concurrency, { samples, providerCalls: raw.reduce((sum, row) => sum + row.providerCalls, 0),
      p50Ms: ordered[14], p95Ms: ordered[28] }];
  })),
]));
const report = { baseSha, candidateSha, workingTreeDiff: execFileSync('git', ['diff', '--stat'], { encoding: 'utf8' }),
  candidateSourceSha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
  node: process.version, measuredAt: new Date().toISOString(), summary, raw: results,
  limits: 'Controlled provider stub, identical claims and load, alternating versions. Measures overlapping provider-call reduction, not live LINE latency or total application traffic. Settled identity caching is prohibited and tested separately.' };
writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
