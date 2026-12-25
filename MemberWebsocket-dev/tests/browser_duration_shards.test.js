const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const plan=()=>import('../../scripts/run-browser-shard.mjs');
const cwd=path.resolve(__dirname,'browser');
const report=(files)=>({suites:files.map(file=>({file,specs:[{id:'spec-'+file,file,tests:[{projectId:'chromium'}]}],suites:[]}))});

test('AC-CI-BALANCE-001: every actual browser file is assigned exactly once and measured max predicted load improves',async()=>{
 const {discoverSpecFiles,planShards}=await plan();
 const evidence=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../scripts/browser-shard-weights.json'),'utf8'));
 const files=discoverSpecFiles(cwd);
 const groups=planShards(files,evidence.weights,4);
 assert.deepEqual(groups.flatMap(x=>x.files).sort(),files);
 assert.equal(new Set(groups.flatMap(x=>x.files)).size,files.length);
 assert.equal(groups.length,4);
 assert.ok(groups.every(x=>x.files.length>0));
 assert.deepEqual(planShards([...files].reverse(),evidence.weights,4),groups,'deterministic across directory enumeration');
 // Same measured run from protected TEST, using per-spec times not case count.
 const prior=Math.max(...evidence.originalShards.map(x=>x.seconds));
 assert.ok(Math.max(...groups.map(x=>x.seconds))<prior,'known dominant spec times must be spread across groups');
 assert.equal(Object.keys(evidence.weights).length,98);
 assert.equal(evidence.originalShards.reduce((n,s)=>n+s.cases,0),1294);
});

test('AC-CI-BALANCE-002: new and removed files cannot be silently lost or duplicate coverage',async()=>{
 const {planShards,assertInventory,exactFilePattern}=await plan();
 const files=['a.spec.cjs','b.spec.cjs','folder/c.spec.cjs','d.spec.cjs','new.spec.cjs'];
 const groups=planShards(files,{'a.spec.cjs':{seconds:100},'deleted.spec.cjs':{seconds:999}},4);
 assert.deepEqual(groups.flatMap(x=>x.files).sort(),[...files].sort());
 assert.ok(groups.flatMap(x=>x.files).includes('new.spec.cjs'));
 assert.throws(()=>planShards([...files,'a.spec.cjs'],{},4),/duplicate/i);
 assert.throws(()=>planShards(['../a.spec.cjs',...files],{},4),/path/i);
 assert.throws(()=>assertInventory(report(files.slice(1)),files),/inventory/i);
 assert.throws(()=>assertInventory(report([...files,'extra.spec.cjs']),files),/inventory/i);
 const pattern=new RegExp(exactFilePattern('a.spec.cjs','/repo/browser'));
 assert.equal(pattern.test('/repo/browser/a.spec.cjs'),true);
 assert.equal(pattern.test('/repo/browser/aa.spec.cjs'),false);
 assert.equal(pattern.test('/repo/browser/sub/a.spec.cjs'),false);
 assert.equal(pattern.test('/repo/browser/aXspecYcjs'),false);
});

test('AC-CI-BALANCE-003: the chosen shard must list exactly its discovered cases before running',async()=>{
 const {assertShardList,assertInventory}=await plan();
 const files=['a.spec.cjs','b.spec.cjs'];const full=assertInventory(report(files),files);
 assert.doesNotThrow(()=>assertShardList(full,report(['b.spec.cjs']),['b.spec.cjs']));
 assert.throws(()=>assertShardList(full,report(['a.spec.cjs','b.spec.cjs']),['b.spec.cjs']),/shard/i);
 assert.throws(()=>assertShardList(full,report(['a.spec.cjs']),['b.spec.cjs']),/shard/i);
 const altered=report(['b.spec.cjs']);altered.suites[0].specs[0].id='different';
 assert.throws(()=>assertShardList(full,altered,['b.spec.cjs']),/shard/i);
 const duplicated=report(['b.spec.cjs','b.spec.cjs']);
 assert.throws(()=>assertShardList(full,duplicated,['b.spec.cjs']),/duplicate/i);
 assert.throws(()=>assertInventory({suites:[]},files),/inventory/i);
});
