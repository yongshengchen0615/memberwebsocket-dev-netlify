import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_PROJECT = 'bmwhojszsnxliekkhrka';
const TEST_BRANCH = 'Integrated-Marketing-Platform';
const contentType = 'application/x-ndjson';
const hash = value => createHash('sha256').update(value).digest('hex');
const random = size => randomBytes(size).toString('hex');
const fail = step => { throw Error('FRONTDESK_BROADCAST_PROOF_' + step); };

export async function verifyFrontdeskBroadcast({ projectRef, branch, identity, assertAbsent, create, wait, send, clear }) {
 if (projectRef !== TEST_PROJECT || branch !== TEST_BRANCH) fail('TEST_ONLY');
 if (await identity() !== TEST_PROJECT) fail('IDENTITY');
 const slug = 'fd-alert-proof-' + random(12);
 const topic = 'frontdesk-alert:' + random(32);
 const secret = random(32);
 if (assertAbsent) await assertAbsent(slug);
 let reader, checked = false, phase = 'DEPLOY';
 try {
  await create({ slug, topic, secretHash: hash(secret), expires: Date.now()+300000 });
  phase = 'HANDSHAKE';
  const response = await wait({ slug, secret });
  if (!response.ok || !response.body || response.headers.get('Content-Type')?.split(';')[0].trim() !== contentType) {
   await response.body?.cancel(); fail(phase);
  }
  reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let received = '', total = 0;
  async function expectLine(line) {
   while (!received.includes('\n')) {
    const { done, value } = await reader.read();
    if (done || (total += value.length)>128) fail(phase);
    received += decoder.decode(value, {stream:true});
   }
   const end = received.indexOf('\n');
   if (received.slice(0,end)!==line) fail(phase);
   received = received.slice(end+1);
  }
  await expectLine('ready');
  // The SQL commit happens only after the real private subscription replied.
  // A buffered HTTP transport cannot pass this handshake.
  phase = 'SEND';
  await send(topic);
  phase = 'DELIVERY';
  await expectLine('seen');
  checked = true;
 } catch {
  fail(phase); // Avoid propagating URLs, headers or provider response bodies.
 } finally {
  try { await reader?.cancel(); } catch {}
  try { await clear(slug); } catch { fail('CLEANUP'); }
 }
 if (!checked) fail('DELIVERY');
 return { status:'private-database-broadcast-verified' };
}

export function edgeSource({ topic, secretHash, expires }) {
 if (!/^frontdesk-alert:[a-f0-9]{64}$/.test(topic) || !/^[a-f0-9]{64}$/.test(secretHash) || !Number.isSafeInteger(expires)) fail('SOURCE');
 return `
import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
const url = 'https://${TEST_PROJECT}.supabase.co';
const contentType = '${contentType}';
const expected = '${secretHash}';
const topic = '${topic}';
const expires = ${expires};
const encode = new TextEncoder();
let active = false;
Deno.serve(async (request) => {
 const key = request.headers.get('x-frontdesk-proof') || '';
 if (Date.now() >= expires || request.method !== 'POST' || !/^[a-f0-9]{64}$/.test(key)) return new Response(null, { status:404 });
 const raw = await crypto.subtle.digest('SHA-256', encode.encode(key));
 const check = Array.from(new Uint8Array(raw), x => x.toString(16).padStart(2, '0')).join('');
 let unequal = 0;
 for (let i=0;i<64;i++) unequal |= check.charCodeAt(i) ^ expected.charCodeAt(i);
 if (unequal || Deno.env.get('SUPABASE_URL') !== url) return new Response(null, { status:404 });
 if (active) return new Response(null, { status:409 });
 active = true;
 const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', { auth:{persistSession:false,autoRefreshToken:false} });
 const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24000)]);
 const channel = db.channel(topic,{config:{private:true}});
 let finish = () => {};
 const body = new ReadableStream({
  start(controller) {
   let closed = false, ready = false;
   const cleanup = (close) => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort',abort);
    if (close) controller.close();
    void db.removeChannel(channel).catch(() => {}).finally(() => { active = false; });
   };
   const abort = () => cleanup(true);
   finish = () => cleanup(false);
   if (signal.aborted) { abort(); return; }
   signal.addEventListener('abort',abort,{once:true});
   channel.on('broadcast',{event:'invalidate'}, () => {
    if (closed || !ready) return;
    controller.enqueue(encode.encode('seen\\n'));
    cleanup(true);
   }).subscribe(status => {
    if (closed) return;
    if (status==='SUBSCRIBED' && !ready) {
     ready = true;
     controller.enqueue(encode.encode('ready\\n'));
    } else if (['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)) cleanup(true);
   });
  },
  cancel() { finish(); },
 }, {highWaterMark:2});
 return new Response(body,{headers:{'Content-Type':contentType,'Cache-Control':'no-store'}});
});
`;
}

// This operational entry point is deliberately hard-coded to the protected
// TEST branch and project. No API key is retrieved: only the temporary worker
// can use the service client already provisioned by Supabase.
export async function runHostedFrontdeskProof({branch, token, projectRef = TEST_PROJECT, fetchImpl = fetch, deployImpl = spawnSync, reviewedMigration}) {
 if (projectRef !== TEST_PROJECT || branch !== TEST_BRANCH) fail('TEST_ONLY');
 if (!token) fail('MISSING_TEST_ACCESS');
 const management = async (method, suffix = '', payload) => {
  const result = await fetchImpl('https://api.supabase.com/v1/projects/' + TEST_PROJECT + suffix, {
   method, redirect:'error', signal:AbortSignal.timeout(12000),
   headers:{authorization:'Bearer '+token,'Content-Type':'application/json'},
   ...(payload ? {body:JSON.stringify(payload)} : {}),
  });
  return result;
 };
 async function list() {
  const response = await management('GET','/functions');
  if (!response.ok) fail('LIST');
  const entries = await response.json();
  if (!Array.isArray(entries)) fail('LIST');
  return entries;
 }
 const response = await management('GET');
 if (!response.ok) fail('IDENTITY');
 const project = await response.json();
 if (project.id !== TEST_PROJECT || project.status !== 'ACTIVE_HEALTHY') fail('IDENTITY');
 if (reviewedMigration) {
  const {filename,checksum} = reviewedMigration;
  if (!/^\d{14}_frontdesk_alert_private_broadcast\.sql$/.test(filename) || !/^[a-f0-9]{64}$/.test(checksum)) fail('LEDGER');
  const metadata = await management('POST','/database/query',{query:"select to_regclass('deployment_private.schema_releases') is not null as present",read_only:true});
  if (!metadata.ok) fail('LEDGER');
  const meta = await metadata.json();
  if (!Array.isArray(meta) || meta.length!==1 || typeof meta[0].present!=='boolean') fail('LEDGER');
  if (meta[0].present) {
   const verified = await management('POST','/database/query',{query:
    `select checksum='${checksum}' as verified from deployment_private.schema_releases where filename='${filename}'`,read_only:true});
   if (!verified.ok) fail('LEDGER');
   const rows = await verified.json();
   if (!Array.isArray(rows) || rows.length>1 || (rows.length===1 && rows[0]?.verified!==true)) fail('LEDGER');
   if (rows[0]?.verified === true) return {status:'private-database-broadcast-previously-verified'};
  }
 }
 return verifyFrontdeskBroadcast({branch,projectRef,identity:async()=>project.id,
  async assertAbsent(slug) {
   if ((await list()).some(item => item.slug === slug)) fail('COLLISION');
  },
  async create({slug,topic,secretHash,expires}) {
   const workdir = mkdtempSync(path.join(tmpdir(),'fd-alert-proof-'));
   try {
    const dir = path.join(workdir,'supabase','functions',slug);
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(workdir,'supabase','config.toml'),'project_id = ' + JSON.stringify(TEST_PROJECT) + '\n');
    writeFileSync(path.join(dir,'index.ts'),edgeSource({topic,secretHash,expires}),{mode:0o600});
    const result = deployImpl('supabase',['functions','deploy',slug,'--project-ref',TEST_PROJECT,
     '--use-api','--no-verify-jwt','--yes','--workdir',workdir],
     {env:{...process.env,SUPABASE_ACCESS_TOKEN:token},stdio:'ignore',timeout:90000});
    if (result.status!==0 || result.error) fail('DEPLOY');
   } finally { rmSync(workdir,{recursive:true,force:true}); }
  },
  wait({slug,secret}) {
   return fetchImpl('https://'+TEST_PROJECT+'.supabase.co/functions/v1/'+slug,{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000),
    headers:{'x-frontdesk-proof':secret},
   });
  },
  async send(topic) {
   if (!/^frontdesk-alert:[a-f0-9]{64}$/.test(topic)) fail('TOPIC');
   const response = await management('POST','/database/query',{
    query:`select realtime.send('{}'::jsonb, 'invalidate', '${topic}', true)`,
   });
   if (!response.ok) fail('SEND');
   await response.body?.cancel();
  },
  async clear(slug) {
   if (!/^fd-alert-proof-[a-f0-9]{24}$/.test(slug)) fail('CLEANUP');
   for (let remaining=3;remaining>0;remaining--) {
    try {
     const response = await management('DELETE','/functions/'+slug);
     await response.body?.cancel();
     if ((response.ok || response.status===404) && !(await list()).some(item => item.slug===slug)) return;
    } catch {}
   }
   fail('CLEANUP_READBACK');
  },
 });
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 try {
  if (process.argv[2] !== '--if-pending') fail('EXPLICIT_PROOF_REQUIRED');
  const { loadReleasePlan } = await import('./supabase-release.mjs');
  const matches = loadReleasePlan().migrations.filter(m => /_frontdesk_alert_private_broadcast\.sql$/.test(m.filename));
  if (matches.length !== 1) fail('EXPECTED_PRODUCER');
  if (!/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || '')) fail('EXACT_SHA_REQUIRED');
  const result = await runHostedFrontdeskProof({
   branch:process.env.GITHUB_REF_NAME,token:process.env.SUPABASE_ACCESS_TOKEN,reviewedMigration:matches[0],
  });
  const sha = process.env.GITHUB_SHA;
  process.stdout.write(JSON.stringify({...result,sha})+'\n');
 } catch (error) {
  process.stderr.write((/^FRONTDESK_BROADCAST_PROOF_[A-Z_]+$/.test(error?.message) ? error.message : 'FRONTDESK_BROADCAST_PROOF_FAILED')+'\n');
  process.exitCode = 1;
 }
}
