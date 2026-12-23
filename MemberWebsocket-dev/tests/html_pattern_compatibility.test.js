const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
function htmlFiles(dir){
 return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
  const file=path.join(dir,entry.name);
  if(entry.isDirectory()&&!['tests','supabase','node_modules'].includes(entry.name))return htmlFiles(file);
  return entry.isFile()&&entry.name.endsWith('.html')?[file]:[];
 });
}
test('every static HTML input pattern compiles with the browser Unicode Sets flag',()=>{
 const failures=[];let seen=0;
 for(const file of htmlFiles(root))for(const match of fs.readFileSync(file,'utf8').matchAll(/\bpattern\s*=\s*(["'])(.*?)\1/g)){
  seen++;
  try{new RegExp(match[2],'v');}catch(error){failures.push(`${path.relative(root,file)}: ${match[2]} (${error.message})`);}
 }
 assert.ok(seen>=32,'do not silently omit the platform form patterns');
 assert.deepEqual(failures,[]);
});
