// All browser files stay intact. Weights are measured scheduling hints only;
// Playwright's unfiltered discovery is the authoritative case inventory.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, relative, join, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const SHARDS=4;
const UNKNOWN_SECONDS=60;
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const browser=join(root,'MemberWebsocket-dev/tests/browser');
const excluded=new Set(['node_modules','playwright-report','test-results','.git']);
const validFile=name=>typeof name==='string'&&name.endsWith('.spec.cjs')&&
  !name.split('/').some(part=>!part||part==='.'||part==='..')&&!name.includes('\\')&&!name.includes('\0')&&!name.startsWith('/');
const sorted=values=>[...values].sort();
const equalSets=(a,b)=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));

export function discoverSpecFiles(directory){
 const files=[];
 function walk(dir){
  for(const entry of readdirSync(dir,{withFileTypes:true})){
   if(excluded.has(entry.name))continue;
   const full=join(dir,entry.name);
   if(entry.isDirectory())walk(full);
   else if(entry.isFile()&&entry.name.endsWith('.spec.cjs'))files.push(relative(directory,full).split(sep).join('/'));
  }
 }
 walk(directory);return sorted(files);
}
export function planShards(files,weights,number=SHARDS){
 if(!Array.isArray(files)||!Number.isInteger(number)||number<1||files.length<number)
   throw Error('Invalid browser shard inventory size');
 if(files.some(file=>!validFile(file)))throw Error('Invalid browser spec path');
 if(new Set(files).size!==files.length)throw Error('Duplicate browser spec file');
 const weight=file=>Object.hasOwn(weights??{},file)&&Number.isFinite(weights[file]?.seconds)&&weights[file].seconds>0
  ?Math.ceil(weights[file].seconds):UNKNOWN_SECONDS;
 const ranked=[...files].sort((a,b)=>weight(b)-weight(a)||(a<b?-1:a>b?1:0));
 const groups=Array.from({length:number},()=>({files:[],seconds:0}));
 for(const file of ranked){
  const group=groups.reduce((best,next)=>next.seconds<best.seconds?next:best);
  group.files.push(file);group.seconds+=weight(file);
 }
 for(const group of groups)group.files.sort();
 if(!equalSets(groups.flatMap(g=>g.files),files)||groups.some(g=>!g.files.length))throw Error('Browser shard inventory mismatch');
 return groups;
}
export function exactFilePattern(file,directory=browser){
 if(!validFile(file))throw Error('Invalid browser spec path');
 // Playwright CLI positional arguments are regexes against the full file path.
 return '^'+resolve(directory,file).split(sep).join('/').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
}

function casesFor(report){
 if(!Array.isArray(report?.suites))throw Error('Invalid Playwright discovery inventory');
 const files=new Map(),keys=new Set();
 function visit(suite){
  for(const spec of suite.specs??[]){
   const file=spec.file??suite.file;
   if(!validFile(file)||typeof spec.id!=='string'||!spec.id||!Array.isArray(spec.tests)||!spec.tests.length)
    throw Error('Invalid Playwright case inventory');
   if(!files.has(file))files.set(file,new Set());
   for(const item of spec.tests){
    const project=item.projectId??item.projectName;
    if(typeof project!=='string')throw Error('Invalid Playwright project inventory');
    const key=JSON.stringify([file,spec.id,project]);
    if(keys.has(key))throw Error('Duplicate Playwright case inventory');
    keys.add(key);files.get(file).add(key);
   }
  }
  for(const nested of suite.suites??[])visit(nested);
 }
 for(const suite of report.suites)visit(suite);
 return files;
}
export function assertInventory(report,files){
 const cases=casesFor(report);
 if(!equalSets([...cases.keys()],files))throw Error('Browser discovery inventory mismatch');
 return cases;
}
export function assertShardList(full,report,selected){
 const cases=casesFor(report);
 if(!equalSets([...cases.keys()],selected)||selected.some(file=>!full.has(file)||!equalSets(full.get(file),cases.get(file))))
   throw Error('Browser shard case inventory mismatch');
}
function list(args){
 const result=spawnSync('npm',['--silent','test','--','--list','--reporter=json',...args],
  {cwd:browser,encoding:'utf8',maxBuffer:32*1024*1024});
 if(result.error||result.status!==0){
  throw Error('Playwright discovery failed: '+(result.error?.message??result.status)+'\n'+(result.stderr??'').slice(-3000));
 }
 return JSON.parse(result.stdout);
}
function main(){
 const shard=Number(process.argv[2]);
 if(!Number.isSafeInteger(shard)||shard<1||shard>SHARDS||process.argv.length!==3)throw Error('Invalid browser shard index');
 const files=discoverSpecFiles(browser);
 const weights=JSON.parse(readFileSync(join(root,'scripts/browser-shard-weights.json'),'utf8')).weights;
 const inventory=assertInventory(list([]),files);
 const groups=planShards(files,weights,SHARDS);
 const group=groups[shard-1],patterns=group.files.map(file=>exactFilePattern(file));
 assertShardList(inventory,list(patterns),group.files);
 console.log(JSON.stringify({shard,files:group.files,cases:group.files.reduce((n,file)=>n+inventory.get(file).size,0),estimatedSeconds:group.seconds,
  allFiles:files.length,allCases:[...inventory.values()].reduce((n,keys)=>n+keys.size,0)}));
 const result=spawnSync('npm',['test','--',...patterns],{cwd:browser,stdio:'inherit'});
 if(result.error)throw result.error;
 process.exitCode=result.status===null?1:result.status;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main();
