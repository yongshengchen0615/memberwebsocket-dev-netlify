const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=x=>fs.readFileSync(path.join(__dirname,'..',x),'utf8');
const prod='https://dbuquirnaskrwcamdxki.supabase.co',sandbox='https://bmwhojszsnxliekkhrka.supabase.co';
const origin={ [prod]:'https://memberwebsocket-dev-netlify.netlify.app',[sandbox]:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app' };

test('AC-401-001: default admin audience comes from the trusted environment LIFF',async()=>{
 const {createDeploymentLineVerifiers}=await import('../supabase/functions/_shared/platform-auth.mjs');
 for(const [projectUrl,site] of Object.entries(origin)){
  const expected=projectUrl===prod?'2011356226':'2010791619',reads=[];
  const verifiers=createDeploymentLineVerifiers({projectUrl,fetchImpl:async(url,options)=>{
    reads.push(url);assert.equal(url,site+'/config/config.json');assert.equal(options.redirect,'error');
    return Response.json({supabaseUrl:projectUrl,supabaseFunctionUrl:projectUrl+'/functions/v1/api',adminLiffId:expected+'-Admin',platformLiffId:(projectUrl===prod?'2011356226':'2012065297')+'-Root'});
  }});
  assert.equal(await verifiers.adminChannelId(),expected);
  assert.equal(await verifiers.adminChannelId(),expected);
  assert.equal(reads.length,1,'only one configuration read');
 }
});

test('AC-401-002: cross-project and malformed config fail closed before authorizing a LINE audience',async()=>{
 const {createDeploymentLineVerifiers}=await import('../supabase/functions/_shared/platform-auth.mjs');
 for(const data of [{},{supabaseUrl:sandbox,supabaseFunctionUrl:sandbox+'/functions/v1/api',adminLiffId:'2010791619-A',platformLiffId:'2012065297-B'}]){
  const verifier=createDeploymentLineVerifiers({projectUrl:prod,fetchImpl:async()=>Response.json(data)});
  await assert.rejects(verifier.adminChannelId(),err=>err.status===503&&err.code==='LINE_CONFIG_UNAVAILABLE');
 }
});

test('AC-401-003: account admin stays pinned; selected merchant admin is verified only against its server-approved Channel',async()=>{
 const business=read('supabase/functions/_shared/business-runtime.ts');
 const api=read('supabase/functions/api/index.ts');
 const contract=read('supabase/functions/_shared/auth-contract.ts');
 const handler=read('supabase/functions/_shared/platform-handler.mjs');
 const auth=read('supabase/functions/_shared/platform-auth.mjs');
 const scope=read('supabase/functions/_shared/business-scope.ts');
 assert.doesNotMatch(business,/const pinned=await deploymentAdminChannelId\(\)/,'merchant-specific verification must not load the global fallback eagerly');
 assert.match(business,/const merchantChannel=c\.adminCustomLineReady \? c\.line_config\.adminChannelId : null/);
 assert.match(business,/merchantChannel && hinted===merchantChannel \? merchantChannel : await deploymentAdminChannelId\(\)/);
 assert.match(business,/verifyMerchantAdminIdToken\(\{idToken:body\.idToken\},adminChannel\)/);
 assert.doesNotMatch(business,/adminChannel\s*=\s*body\.[A-Za-z]+/,'client input cannot choose a verifier');
 assert.match(handler,/const candidate=business\.line\?\.adminChannelId/);
 assert.match(handler,/candidate\+'-'/,'server-approved LIFF and Channel must be paired');
 assert.match(handler,/verifyApplicantIdentity\(body\.idToken,channel\)/);
 assert.doesNotMatch(handler,/const channel=body\.adminChannelId/);
 assert.match(auth,/async function verifyChannelToken/);
 // The verifier now delegates claim validation to the existing shared helper.
 // Exercise the actual authorization contract rather than its former spelling.
 const {verifyMerchantAdminIdToken}=await import('../supabase/functions/_shared/platform-auth.mjs');
 const now=1800000000000,channel='2012905119',actor='U'+'7'.repeat(32);
 const verifyAudience=aud=>verifyMerchantAdminIdToken({idToken:'synthetic-merchant-token',now:()=>now,fetchImpl:async(_url,options)=>{
   assert.equal(options.body.get('client_id'),channel,'only the server-approved audience is sent to LINE');
   return Response.json({aud,sub:actor,iss:'https://access.line.me',iat:now/1000-30,exp:now/1000+300});
 }},channel);
 assert.equal((await verifyAudience(channel)).lineUserId,actor);
 await assert.rejects(verifyAudience('2010791619'),error=>error.status===401&&error.code==='AUTH_INVALID',
  'a valid-looking token for another audience must still be rejected');
 assert.match(api,/if \(clientType === "admin"\)/);
 assert.match(api,/expectedChannelId: await channelIdFor\(clientType\)/);
 assert.match(api,/const context = businessContext\(\)/,'a trusted tenant scope supplies the verified admin audience');
 assert.match(api,/context\?\.verifiedAdmin\?\.actor && context\?\.verifiedAdminChannelId/,'unverified tenant preferences cannot select an audience');
 assert.match(api,/if \(verified\) value = verified/,'tenant requests must use the verified merchant Channel');
 assert.match(api,/value = await deploymentAdminChannelId\(\)/,'unscoped account login keeps the pinned Channel');
 assert.match(api,/isAdminLogin: clientType === "admin"/);
 assert.match(contract,/isActiveAdmin && \(/);
 assert.match(contract,/isAdminLogin === undefined \? expectedChannelId === adminChannelId : isAdminLogin === true/);
 assert.match(scope,/if\(name==='LINE_ADMIN_CHANNEL_ID'\)return c\.verifiedAdminChannelId\|\|rawEnv\(name\)\|\|'2010791619'/);
 assert.doesNotMatch(scope,/if\(name==='LINE_ADMIN_CHANNEL_ID'\)[^\n]*c\.line_config/,
  'unverified tenant LINE settings must never choose the admin audience at the environment boundary');
});

test('AC-401-004: unavailable config is not replaced by a legacy channel or a leaked provider error',async()=>{
 const {createDeploymentLineVerifiers}=await import('../supabase/functions/_shared/platform-auth.mjs');
 const verifier=createDeploymentLineVerifiers({projectUrl:prod,fetchImpl:async()=>{throw Error('internal/private')}});
 await assert.rejects(verifier.adminChannelId(),err=>err.status===503&&!err.message.includes('internal/private'));
 assert.match(read('supabase/functions/api/index.ts'),/throw new ApiError\(503,"LINE_CONFIG_UNAVAILABLE"/);
});
