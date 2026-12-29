import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyFrontdeskBroadcast } from './frontdesk-broadcast-proof.mjs';

const projectRef = 'bmwhojszsnxliekkhrka', branch = 'Integrated-Marketing-Platform';
const writer = new TextEncoder();

function fixture({ wrongEvent = false, startError = false } = {}) {
 const events = [];
 let stream;
 return {events,
  async identity() { events.push('identity'); return projectRef; },
  async create({slug,topic,secretHash}) {
   assert.match(slug,/^fd-alert-proof-[a-f0-9]{24}$/);
   assert.match(topic,/^frontdesk-alert:[a-f0-9]{64}$/);
   assert.match(secretHash,/^[a-f0-9]{64}$/);
   events.push('create');
   if (startError) throw Error('private diagnostic');
  },
  async wait({ secret, slug }) {
   assert.match(secret,/^[a-f0-9]{64}$/);
   assert.match(slug,/^fd-alert-proof-[a-f0-9]{24}$/);
   events.push('wait');
   return new Response(new ReadableStream({start(controller) {
    stream = controller;
    stream.enqueue(writer.encode('rea'));
    stream.enqueue(writer.encode('dy\n'));
   }}),{headers:{'Content-Type':'application/x-ndjson'}});
  },
  async send(topic) {
   assert.match(topic,/^frontdesk-alert:[a-f0-9]{64}$/);
   events.push('send');
   stream.enqueue(writer.encode(wrongEvent?'unexpected\n':'seen\n')); stream.close();
  },
  async clear(slug) { assert.match(slug,/^fd-alert-proof-[a-f0-9]{24}$/); events.push('clear'); },
 };
}

test('AC-FD-PROOF-001: test-only target, wait for private listener, then commit signal and remove probe',async()=>{
 const f=fixture();
 assert.deepEqual(await verifyFrontdeskBroadcast({projectRef,branch,...f}),{status:'private-database-broadcast-verified'});
 assert.deepEqual(f.events,['identity','create','wait','send','clear']);
});

test('AC-FD-PROOF-002: wrong branch or API project identity cannot create any function or signal',async()=>{
 const f=fixture();
 await assert.rejects(verifyFrontdeskBroadcast({projectRef,branch:'master',...f}),/TEST_ONLY/);
 await assert.rejects(verifyFrontdeskBroadcast({projectRef,branch,...f,identity:async()=> 'not-the-test-project'}),/IDENTITY/);
 assert.deepEqual(f.events,[]);
});

test('AC-FD-PROOF-003: missing correct delivery, partial deploy and cleanup are failures',async()=>{
 const wrong=fixture({wrongEvent:true});
 await assert.rejects(verifyFrontdeskBroadcast({projectRef,branch,...wrong}),/DELIVERY/);
 assert.equal(wrong.events.at(-1),'clear');
 const partial=fixture({startError:true});
 await assert.rejects(verifyFrontdeskBroadcast({projectRef,branch,...partial}),/DEPLOY/);
 assert.deepEqual(partial.events,['identity','create','clear']);
 const cleanup=fixture();
 await assert.rejects(verifyFrontdeskBroadcast({projectRef,branch,...cleanup,clear:async()=>{throw Error('private');}}),/CLEANUP/);
});

test('AC-FD-PROOF-004: generated worker uses the existing server key only after proof, exact test project and freshness',async()=>{
 const { edgeSource } = await import('./frontdesk-broadcast-proof.mjs');
 const {createHash} = await import('node:crypto');
 const vm=await import('node:vm');
 const secret='a'.repeat(64), topic='frontdesk-alert:'+'b'.repeat(64);
 const secretHash=createHash('sha256').update(secret).digest('hex');
 const sourceFor = delay => edgeSource({topic,secretHash,expires:Date.now()+delay}).split('\n').filter(line=>!line.startsWith('import ')).join('\n');
 let handler, credentialReads=0, onEvent, listenerDrops=0;
 const client={
  channel(name,{config}) {
   assert.equal(name,topic);assert.equal(config.private,true);
   return {on(type,{event},callback){assert.equal(type,'broadcast');assert.equal(event,'invalidate');onEvent=callback;return this;},
    subscribe(callback){callback('SUBSCRIBED');return this;}};
  },
  async removeChannel() { listenerDrops++; },
 };
 const context=vm.createContext({ TextEncoder,ReadableStream,Response,AbortSignal,Blob,crypto,
  Deno:{serve(fn){handler=fn;},env:{get(name){
   if (name==='SUPABASE_URL') return 'https://'+projectRef+'.supabase.co';
   credentialReads++; return 'server-only-fixture';
  }}},createClient(url,key){assert.equal(url,'https://'+projectRef+'.supabase.co');assert.equal(key,'server-only-fixture');return client;}
 });
 const post = value => new Request('https://test.invalid',{method:'POST',headers:{'x-frontdesk-proof':value}});
 vm.runInContext(sourceFor(-1000), context);
 assert.equal((await handler(post(secret))).status,404);
 vm.runInContext(sourceFor(300000),vm.createContext({...context}));
 assert.equal((await handler(post('a'.repeat(63)+'b'))).status,404);
 assert.equal(credentialReads,0);
 const response=await handler(post(secret));
 assert.equal(credentialReads,1);
 const stream=response.body.getReader();
 assert.equal(new TextDecoder().decode((await stream.read()).value),'ready\n');
 onEvent({payload:'ignored'});
 assert.equal(new TextDecoder().decode((await stream.read()).value),'seen\n');
 assert.equal((await stream.read()).done,true);
 assert.equal(listenerDrops,1);
});

test('AC-FD-PROOF-005: hosted deploy uses a parsed TOML project ID exactly matching TEST',async()=>{
 const { runHostedFrontdeskProof }=await import('./frontdesk-broadcast-proof.mjs');
 const { readFileSync }=await import('node:fs');
 const { execFileSync }=await import('node:child_process');
 let stream, compileCount=0;
 const response=(value,status=200)=>Response.json(value,{status});
 const status=await runHostedFrontdeskProof({branch,token:'fixture',deployImpl(command,args){
  assert.equal(command,'supabase');
  const workdir=args[args.indexOf('--workdir')+1];
  const filename=workdir+'/supabase/config.toml';
  assert.equal(readFileSync(filename,'utf8'),'project_id = "'+projectRef+'"\n');
  const parsed=execFileSync('python3',['-c','import sys,tomllib; print(tomllib.load(open(sys.argv[1],"rb"))["project_id"])',filename],{encoding:'utf8'}).trim();
  assert.equal(parsed,projectRef);compileCount++;
  return {status:0};
 },async fetchImpl(url,options){
  if(url.endsWith('/projects/'+projectRef))return response({id:projectRef,status:'ACTIVE_HEALTHY'});
  if(url.endsWith('/functions'))return response([]);
  if(url.includes('/functions/v1/'))return new Response(new ReadableStream({start(c){stream=c;c.enqueue(writer.encode('ready\n'));}}),{headers:{'Content-Type':'application/x-ndjson'}});
  if(url.endsWith('/database/query')){stream.enqueue(writer.encode('seen\n'));stream.close();return response([]);}
  return response({},404);
 }});
 assert.equal(compileCount,1);
 assert.deepEqual(status,{status:'private-database-broadcast-verified'});
});
