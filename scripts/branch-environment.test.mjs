import test from 'node:test';
import assert from 'node:assert/strict';
import {previewMemberRuntime,buildMemberRuntime} from './preview-member-runtime.mjs';
import {blockNativePreview} from './netlify-preview-source.mjs';
import {cpSync,existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const production='https://dbuquirnaskrwcamdxki.supabase.co';
const testing='https://bmwhojszsnxliekkhrka.supabase.co';
const original={supabaseUrl:production,supabaseFunctionUrl:production+'/functions/v1/api',supabasePublishableKey:'sb_publishable_W492suU5Hb7LJIJ2DmHbZw_KVp9vB4S',memberLiffId:'synthetic'};
const liffKeys=['adminLiffId','platformLiffId'];
const featureLiffKeys=['memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId'];
const testRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const environmentProfile=branch=>{
 const folder=branch==='master'?'production':'testing';
 const data=JSON.parse(readFileSync(path.join(testRoot,'MemberWebsocket-dev/config',folder,'config.json'),'utf8'));
 const {__environmentNotes,...profile}=data;
 return profile;
};
const expectedLiff=branch=>{
 const profile=environmentProfile(branch);
 return Object.fromEntries(liffKeys.map(key=>[key,profile[key]]));
};

test('AC-007: the outer config.json is deleted and each scoped profile retains 3 Supabase and only 2 management LIFF settings',()=>{
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 assert.equal(existsSync(path.join(repo,'MemberWebsocket-dev/config.json')),false,'unused outer config.json must not return');
 const expectedKeys=['supabaseUrl','supabaseFunctionUrl','supabasePublishableKey',...liffKeys];
 for(const [branch,context,project] of [['master','production','dbuquirnaskrwcamdxki'],['Integrated-Marketing-Platform','branch-deploy','bmwhojszsnxliekkhrka']]){
  const folder=branch==='master'?'production':'testing';
  const source=JSON.parse(readFileSync(path.join(repo,'MemberWebsocket-dev/config',folder,'config.json'),'utf8'));
  assert.equal(Object.keys(source).length,10,'9 runtime settings and one editor annotation');
  assert.equal(typeof source.__environmentNotes,'object');
  for(const key of expectedKeys){
   assert.ok(Object.hasOwn(source,key),'runtime setting missing: '+key);
  }
  for(const key of featureLiffKeys)assert.equal(Object.hasOwn(source,key),false,'merchant feature must not be global: '+key);
  const runtime=buildMemberRuntime({BRANCH:branch,CONTEXT:context});
  assert.equal(runtime.__environmentNotes,undefined,'authoring notes must not reach published client');
  assert.equal(runtime.supabaseUrl,'https://'+project+'.supabase.co');
  assert.equal(runtime.supabaseFunctionUrl,runtime.supabaseUrl+'/functions/v1/api');
  assert.equal(Object.keys(runtime).length,branch==='master'?10:11);
  const {__environmentNotes,...profile}=source;
  assert.deepEqual(runtime,branch==='master'?{...profile,pricePublishing:true}:{...profile,pricePublishing:true,mobilerunReplySettingsPreview:true});
 }
});

test('AC-001: Integrated build connects all canonical APIs and Realtime to the testing project',()=>{
 const actual=previewMemberRuntime(original,{BRANCH:'Integrated-Marketing-Platform',CONTEXT:'branch-deploy'});
 assert.equal(actual.supabaseUrl,testing);
 assert.equal(actual.supabaseFunctionUrl,testing+'/functions/v1/api');
 assert.equal(actual.supabaseGrantAutomationUrl,undefined);
 assert.equal(actual.memberCalendarFunctionUrl,undefined);
 assert.equal(actual.supabasePublishableKey,environmentProfile('Integrated-Marketing-Platform').supabasePublishableKey);
 assert.deepEqual(Object.fromEntries(liffKeys.map(key=>[key,actual[key]])),expectedLiff('Integrated-Marketing-Platform'));
 assert.equal(JSON.stringify(actual).includes('dbuquirnaskrwcamdxki'),false);
 assert.equal(original.supabaseUrl,production);
});

test('AC-002: master restores the production project even if source config was testing',()=>{
 const actual=previewMemberRuntime({...original,supabaseUrl:testing,supabaseFunctionUrl:testing+'/functions/v1/api',supabasePublishableKey:'sb_publishable_Dk6cKyJ5ssJRxf7GGTlZug_K_J3GbK-'},{BRANCH:'master',CONTEXT:'production'});
 assert.equal(actual.supabaseUrl,production);
 assert.equal(actual.supabaseFunctionUrl,production+'/functions/v1/api');
 assert.equal(actual.supabaseGrantAutomationUrl,undefined);
 assert.equal(actual.memberCalendarFunctionUrl,undefined);
 assert.equal(actual.supabasePublishableKey,environmentProfile('master').supabasePublishableKey);
 assert.equal(JSON.stringify(actual).includes('bmwhojszsnxliekkhrka'),false);
});

test('AC-003: a confused Integrated identity fails instead of using production',()=>{
 for(const env of [{BRANCH:'integrated-marketing-platform',CONTEXT:'branch-deploy'},{BRANCH:'Integrated-Marketing-Platform',CONTEXT:'production'}])assert.throws(()=>previewMemberRuntime(original,env),/identity/i);
});

test('other branch names cannot select inherited object properties as projects',()=>{
 assert.deepEqual(previewMemberRuntime(original,{BRANCH:'constructor'}),original);
});

test('PR previews use the testing project and unexpected native production builds fail closed',()=>{
 const result=previewMemberRuntime(original,{NETLIFY:'true',BRANCH:'chore/review',CONTEXT:'deploy-preview'});
 assert.equal(result.supabaseUrl,testing);
 assert.equal(JSON.stringify(result).includes('dbuquirnaskrwcamdxki'),false);
 assert.equal(blockNativePreview({NETLIFY:'true',BRANCH:'chore/review',CONTEXT:'production'}),true);
});

test('AC-006: native master builds are blocked while CI can build the release',()=>{
 assert.equal(blockNativePreview({NETLIFY:'true',BRANCH:'master',CONTEXT:'production'}),true);
 assert.equal(blockNativePreview({BRANCH:'master',GITHUB_ACTIONS:'true'}),false);
});


test('AC-008: merging a poisoned test config cannot overwrite production or testing LIFF identity',()=>{
 const poisoned={...original,...Object.fromEntries(liffKeys.map(key=>[key,'1234567890-MergedTest']))};
 for(const [branch,context] of [['master','production'],['Integrated-Marketing-Platform','branch-deploy']]){
  const actual=previewMemberRuntime(poisoned,{BRANCH:branch,CONTEXT:context});
  for(const [key,value] of Object.entries(expectedLiff(branch)))assert.equal(actual[key],value,branch+': '+key);
  assert.equal(JSON.stringify(actual).includes('MergedTest'),false);
 }
});

test('AC-009/010: external variables cannot override either tracked environment config.json',()=>{
 const poisoned={...original,...Object.fromEntries(liffKeys.map(key=>[key,'1234567890-MergedTest']))};
 const env={PUBLIC_LIFF_CONFIG_PRODUCTION:'{}',PUBLIC_LIFF_CONFIG_TEST:'{"memberLiffId":"1234567890-Bad"}'};
 for(const [branch,context,ref] of [['master','production','dbuquirnaskrwcamdxki'],['Integrated-Marketing-Platform','branch-deploy','bmwhojszsnxliekkhrka']]){
  const actual=previewMemberRuntime(poisoned,{...env,BRANCH:branch,CONTEXT:context});
  for(const [key,value] of Object.entries(expectedLiff(branch)))assert.equal(actual[key],value,branch+' must use its own config.json: '+key);
  assert.equal(actual.supabaseUrl,'https://'+ref+'.supabase.co');
 }
});

test('AC-001/002: complete bundles contain only their branch project including receipt image CSP',()=>{
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const fixture=mkdtempSync(path.join(tmpdir(),'branch-environment-'));
 try {
  for(const name of ['scripts','MemberWebsocket-dev'])cpSync(path.join(repo,name),path.join(fixture,name),{recursive:true,filter:p=>!p.split(path.sep).includes('node_modules')});
  // A stale legacy file is not allowed to override either scoped config.
  // It is deliberately created only inside this disposable negative-test fixture.
  writeFileSync(path.join(fixture,'MemberWebsocket-dev/config.json'),
    'INVALID legacy JSON that the build must ignore');

  for(const [branch,context,ref,forbidden] of [['Integrated-Marketing-Platform','branch-deploy','bmwhojszsnxliekkhrka','dbuquirnaskrwcamdxki'],['master','production','dbuquirnaskrwcamdxki','bmwhojszsnxliekkhrka']]){
   const run=spawnSync(process.execPath,['scripts/build-site.mjs'],{cwd:fixture,encoding:'utf8',env:{...process.env,BRANCH:branch,CONTEXT:context,COMMIT_REF:'b'.repeat(40)}});
   assert.equal(run.status,0,run.stderr);
   const output=path.join(fixture,'dist');
   const config=JSON.parse(readFileSync(path.join(output,'config.json'),'utf8'));
   assert.equal(config.supabaseUrl,'https://'+ref+'.supabase.co');
   assert.equal(config.__environmentNotes,undefined,'authoring notes must not leak to Netlify');
   // AC511: the normal release must expose the same price editor and confirmed
   // quotes as TEST without enabling the device relay or a preview API.
   assert.equal(config.pricePublishing, true, branch);
   assert.equal(config.mobilerunReplySettingsPreview, branch==='master' ? undefined : true);
   assert.equal(config.bookingPreviewApis, undefined);
   for (const page of ['admin', 'booking', 'member', 'points', 'event', 'calendar']) {
     const html = readFileSync(path.join(output,page,'index.html'),'utf8');
     const block = html.match(/<script id="memberwebsocket-public-config" type="application\/json">([^<]*)<\/script>/);
     assert.ok(block, page);
     assert.deepEqual(JSON.parse(block[1]), config, branch+' '+page);
   }
   const bookingHtml=readFileSync(path.join(output,'booking/index.html'),'utf8');
   assert.equal(bookingHtml.includes('data-hide-member-edit="true"'),branch==='master','hide member edit only on production');
   assert.equal(bookingHtml.includes('可用的修改、取消'),branch!=='master','keep the action hint consistent');
   for(const entry of ['admin/index.html','booking/admin/index.html','frontdesk/index.html']){
     assert.equal(readFileSync(path.join(output,entry),'utf8').includes('data-hide-member-edit'),false,entry);
   }
   const home=readFileSync(path.join(output,'index.html'),'utf8');
   const template=readFileSync(path.join(fixture,'MemberWebsocket-dev/index.html'),'utf8');
   const links=html=>Array.from(html.matchAll(/<a href="([^"]+)"/g),m=>m[1]);
   assert.deepEqual(links(home),links(template),'preserve every member and management entry');
   if(branch==='master'){
    assert.doesNotMatch(home,/測試站|測試環境|不影響目前正式|Supabase Dev|會員中心 DEV|MemberWebsocket-dev/i);
    assert.match(home,/<title>會員中心<\/title>/);
    assert.match(home,/正式服務/);
   }else{
    assert.match(home,/<title>會員中心｜測試站<\/title>/);
    assert.match(home,/<h1>會員系統測試站<br>從這裡開始。<\/h1>/);
    assert.match(home,/這是測試環境，不影響正式會員系統。/);
    assert.doesNotMatch(home,/正式服務/);
   }
   for(const [key,value] of Object.entries(expectedLiff(branch)))assert.equal(config[key],value,branch+': LIFF overwritten by merged source: '+key);
   assert.equal(readFileSync(path.join(output,'admin/index.html'),'utf8').includes('https://'+ref+'.supabase.co'),true,'receipt CSP uses the same project');
   for(const file of readdirSync(output,{recursive:true}).filter(f=>/\.(html|js|json|css)$/.test(f)))assert.equal(readFileSync(path.join(output,file),'utf8').includes(forbidden),false,branch+': '+file+' leaks another project');
  }
 } finally {rmSync(fixture,{recursive:true,force:true});}
});


test('AC-014/015: editing one environment config.json changes only its own complete release config',()=>{
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const fixture=mkdtempSync(path.join(tmpdir(),'config-profiles-'));
 try{
  for(const name of ['scripts','MemberWebsocket-dev'])cpSync(path.join(repo,name),path.join(fixture,name),{recursive:true,filter:p=>!p.split(path.sep).includes('node_modules')});
  const {PUBLIC_LIFF_CONFIG_PRODUCTION:excludedProd,PUBLIC_LIFF_CONFIG_TEST:excludedTest,...baseEnv}=process.env;
  const build=(branch,context)=>{
   const run=spawnSync(process.execPath,['scripts/build-site.mjs'],{cwd:fixture,encoding:'utf8',env:{...baseEnv,BRANCH:branch,CONTEXT:context,COMMIT_REF:'b'.repeat(40)}});
   assert.equal(run.status,0,run.stderr);
   return JSON.parse(readFileSync(path.join(fixture,'dist/config.json'),'utf8'));
  };
  const prodPath=path.join(fixture,'MemberWebsocket-dev/config/production/config.json');
  const testPath=path.join(fixture,'MemberWebsocket-dev/config/testing/config.json');
  const initialProd=build('master','production');
  const initialTest=build('Integrated-Marketing-Platform','branch-deploy');
  const testSource=JSON.parse(readFileSync(testPath,'utf8'));
  testSource.brandName='TEST_ONLY_CUSTOM_BRAND';
  testSource.realtimeEnabled=false;
  for(const [index,key]of liffKeys.entries())testSource[key]='1234567890-TestingOnly'+index;
  writeFileSync(testPath,JSON.stringify(testSource));
  const changedTest=build('Integrated-Marketing-Platform','branch-deploy');
  const prodAfterTestMerge=build('master','production');
  assert.equal(changedTest.brandName,'TEST_ONLY_CUSTOM_BRAND');
  assert.equal(changedTest.realtimeEnabled,false);
  for(const [index,key]of liffKeys.entries())assert.equal(changedTest[key],'1234567890-TestingOnly'+index);
  assert.deepEqual(prodAfterTestMerge,initialProd,'testing config edit must not change production output');
  const prodSource=JSON.parse(readFileSync(prodPath,'utf8'));
  prodSource.brandName='PRODUCTION_ONLY_CUSTOM_BRAND';
  prodSource.realtimeEnabled=false;
  for(const [index,key]of liffKeys.entries())prodSource[key]='1234567890-ProductionOnly'+index;
  writeFileSync(prodPath,JSON.stringify(prodSource));
  const changedProd=build('master','production');
  const testAfterProdMerge=build('Integrated-Marketing-Platform','branch-deploy');
  assert.equal(changedProd.brandName,'PRODUCTION_ONLY_CUSTOM_BRAND');
  assert.equal(changedProd.realtimeEnabled,false);
  for(const [index,key]of liffKeys.entries())assert.equal(changedProd[key],'1234567890-ProductionOnly'+index);
  assert.deepEqual(testAfterProdMerge,changedTest,'production config edit must not change testing output');
  assert.notDeepEqual(changedProd,initialProd,'production edits must actually take effect in production');
  assert.notDeepEqual(changedTest,initialTest,'testing edits must actually take effect in testing');
 }finally{rmSync(fixture,{recursive:true,force:true});}
});

test('AC-016: malformed, secret-key or cross-project environment config blocks release',()=>{
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const fixture=mkdtempSync(path.join(tmpdir(),'config-profile-failure-'));
 try{
  for(const name of ['scripts','MemberWebsocket-dev'])cpSync(path.join(repo,name),path.join(fixture,name),{recursive:true,filter:p=>!p.split(path.sep).includes('node_modules')});
  const prodPath=path.join(fixture,'MemberWebsocket-dev/config/production/config.json');
  const source=JSON.parse(readFileSync(prodPath,'utf8'));
  const {PUBLIC_LIFF_CONFIG_PRODUCTION:excludedProd,PUBLIC_LIFF_CONFIG_TEST:excludedTest,...baseEnv}=process.env;
  const assertBuildFails=(changes,pattern)=>{
   writeFileSync(prodPath,JSON.stringify({...source,...changes}));
   const run=spawnSync(process.execPath,['scripts/build-site.mjs'],{cwd:fixture,encoding:'utf8',env:{...baseEnv,BRANCH:'master',CONTEXT:'production'}});
   assert.notEqual(run.status,0,'malformed profile must not create a deployable bundle');
   assert.match(run.stderr,pattern);
  };
  assertBuildFails({supabaseUrl:testing},/Cross-environment Supabase URL in production deployment config/);
  assertBuildFails({supabasePublishableKey:'sb_secret_dont_publish'},/Invalid production publishable key/);
  assertBuildFails({adminLiffId:'invalid'},/Invalid production: expected exactly two management LIFF IDs/);
  assertBuildFails({platformLiffId:''},/Invalid production: expected exactly two management LIFF IDs/);
  assertBuildFails({memberLiffId:'2010787602-Old'},/Invalid production deployment config/);
  assertBuildFails({unrecognized:'123'},/Invalid production deployment config/);
 }finally{rmSync(fixture,{recursive:true,force:true});}
});

test('AC-CONFIG-FOLDER-001: build never reads the outer legacy config.json',()=>{
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const fixture=mkdtempSync(path.join(tmpdir(),'source-config-ignore-'));
 try {
  for(const name of ['scripts','MemberWebsocket-dev'])
   cpSync(path.join(repo,name),path.join(fixture,name),{recursive:true,filter:p=>!p.split(path.sep).includes('node_modules')});
  writeFileSync(path.join(fixture,'MemberWebsocket-dev/config.json'),'NOT VALID JSON AND MUST NEVER BE READ');
  for(const [branch,context,expected] of [
    ['master','production',{...environmentProfile('master'),pricePublishing:true}],
    ['Integrated-Marketing-Platform','branch-deploy',{...environmentProfile('Integrated-Marketing-Platform'),pricePublishing:true,mobilerunReplySettingsPreview:true}]
  ]){
    const run=spawnSync(process.execPath,['scripts/build-site.mjs'],{
      cwd:fixture,encoding:'utf8',env:{...process.env,BRANCH:branch,CONTEXT:context,COMMIT_REF:'b'.repeat(40)}
    });
    assert.equal(run.status,0,run.stderr);
    const published=JSON.parse(readFileSync(path.join(fixture,'dist/config/config.json'),'utf8'));
    assert.deepEqual(published,expected,branch+' must use only config/'+(branch==='master'?'production':'testing')+'/config.json');
    assert.deepEqual(JSON.parse(readFileSync(path.join(fixture,'dist/config.json'),'utf8')),published);
    assert.equal(readdirSync(path.join(fixture,'dist/config')).length,1,'must publish only chosen config profile');
  }
 } finally {rmSync(fixture,{recursive:true,force:true});}
});
