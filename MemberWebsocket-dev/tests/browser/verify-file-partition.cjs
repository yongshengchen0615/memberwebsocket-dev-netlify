'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const adminFile='admin-human.spec.cjs';
const cli=path.join(__dirname,'node_modules','playwright','cli.js');
function listing(lane,shard){
 const args=[cli,'test','--list','--reporter=json'];
 if(shard)args.push('--shard='+shard+'/6');
 const result=spawnSync(process.execPath,args,{cwd:__dirname,env:{...process.env,BROWSER_FILE_LANE:lane},encoding:'utf8',maxBuffer:64*1024*1024});
 assert.equal(result.status,0,result.stderr||result.error?.message);
 const report=JSON.parse(result.stdout);
 assert.deepEqual(report.errors,[]);
 const entries=[];
 function walk(suite,titles=[]){
  const current=[...titles,suite.title];
  for(const spec of suite.specs||[]){
   assert.ok(spec.file&&spec.title);
   for(const test of spec.tests){
    entries.push({file:spec.file.replaceAll('\\','/'),key:JSON.stringify([spec.file.replaceAll('\\','/'),current,spec.title,test.projectName])});
   }
  }
  for(const child of suite.suites||[])walk(child,current);
 }
 for(const suite of report.suites)walk(suite);
 assert.ok(entries.length,'empty listing: '+lane+'/'+shard);
 assert.equal(new Set(entries.map(e=>e.key)).size,entries.length,'duplicate file/titlePath/project identity');
 console.log(lane||'baseline',shard||'-',entries.length);
 return entries;
}
const baseline=listing('',0);
const dedicated=listing('admin-human',0);
assert.ok(dedicated.every(e=>path.posix.basename(e.file)===adminFile));
const remaining=Array.from({length:6},(_,i)=>listing('remaining',i+1)).flat();
assert.ok(remaining.every(e=>path.posix.basename(e.file)!==adminFile));
const all=[...dedicated,...remaining];
assert.equal(new Set(all.map(e=>e.key)).size,all.length,'same identity appears in multiple lanes');
assert.deepEqual(all.map(e=>e.key).sort(),baseline.map(e=>e.key).sort(),'partition lost or changed discovered tests');
console.log('Exact whole-file parity:',baseline.length,'unique tests');
