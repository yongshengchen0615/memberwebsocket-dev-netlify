const {pathToFileURL}=require('node:url');
const path=require('node:path');

// Both portal generations must exercise the real SQL selected for the profile.
// No LIFF value is copied from a browser expectation into the database.
module.exports=async function loginSeed(environment){
 if(!['production','testing'].includes(environment))throw Error('LOGIN_FIXTURE_ENVIRONMENT_REQUIRED');
 const root=path.resolve(__dirname,'../../../..');
 const {loadReleasePlan}=await import(pathToFileURL(path.join(root,'scripts/supabase-release.mjs')));
 const seeds=loadReleasePlan(root,environment).migrations.filter(m=>m.filename.endsWith('_platform_default_admin_login.sql'));
 if(seeds.length!==1)throw Error('ONE_ADMIN_LOGIN_SEED_REQUIRED');
 return seeds[0].sql;
};

// The two deployed LIFFs initially have distinct IDs on one Channel.
// The replacement below belongs solely to this in-memory test deployment.
const independentLogin='2999999001-IsolatedAdmin';
module.exports.independentLogin=independentLogin;
module.exports.deployment=async function deployment(environment,{rpc,root,manager,onVerify}){
 if(!['production','testing'].includes(environment))throw Error('LOGIN_FIXTURE_ENVIRONMENT_REQUIRED');
 const app=path.resolve(__dirname,'../../..');
 const profile=JSON.parse(require('node:fs').readFileSync(path.join(app,'config',environment,'config.json'),'utf8'));
 const {createDeploymentLineVerifiers}=await import(pathToFileURL(path.join(app,'supabase/functions/_shared/platform-auth.mjs')));
 const platformChannel=profile.platformLiffId.split('-')[0];
 const adminChannel=(environment==='production'?independentLogin:profile.adminLiffId).split('-')[0];
 const origin=environment==='production'?'https://memberwebsocket-dev-netlify.netlify.app':'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app';
 const verifiers=createDeploymentLineVerifiers({
  projectUrl:profile.supabaseUrl,
  resolveAdminLiffId:async()=>{
   const login=await rpc('platform_default_admin_login_get',{});
   if(login.error)throw login.error;
   return login.data.adminLiffId;
  },
  fetchImpl:async(url,options)=>{
   if(url===origin+'/config/config.json')return Response.json(profile);
   if(url!=='https://api.line.me/oauth2/v2.1/verify')throw Error('UNEXPECTED_LOGIN_PROVIDER');
   const token=options.body.get('id_token');
   // Respond with the identity's original audience, never echo the requested one.
   const aud=token==='manager'?adminChannel:platformChannel;
   const sub=token==='root'?root:['manager','manager-original'].includes(token)?manager:'';
   onVerify(url,options.body);
   const now=Math.floor(Date.now()/1000);
   return Response.json({sub,aud,name:token==='root'?'總管理員':'商家管理員',iss:'https://access.line.me',
    iat:now-10,exp:now+300},{status:sub&&options.body.get('client_id')===aud?200:400});
  }
 });
 return {publicSupabaseUrl:profile.supabaseUrl,verifyIdentity:verifiers.verifyIdentity,
  verifyApplicantIdentity:verifiers.verifyApplicantIdentity,trustedAdminChannelId:verifiers.adminChannelId,
  trustedPlatformChannelId:verifiers.platformChannelId};
};
