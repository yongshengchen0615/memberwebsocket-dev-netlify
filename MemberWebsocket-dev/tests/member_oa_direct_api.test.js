const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('./helpers/edge-test-fs.cjs'),path=require('node:path'),vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const lineUser='U'+'1'.repeat(32),channel='2010787602';
const tenant={id:'synthetic-shop-a',features:{membership:true},line_config:{memberChannelId:channel,memberLiffId:channel+'-synthetic'}};
const bindings=JSON.stringify([{tenantId:tenant.id,memberLoginChannelId:channel,memberOaId:'@synthetic_shop'}]);

async function harness(slug,options={}){
 const {requireMemberOaBeforeActivation}=await import('../supabase/functions/_shared/member-oa-registration-gate.mjs');
 const member={id:'member-a',line_user_id:lineUser,member_code:'MA',display_name:'Synthetic',status:'active',membership_status:'pending',created_at:'2026-01-01T00:00:00Z'};
 if(options.active)Object.assign(member,{membership_status:'active',birthday:'1990-01-01',phone:'+886912345678',surname:'林',salutation:'mr'});
 Object.assign(member,options.memberPatch||{});
 let terms={id:'terms-a',version:'v1',status:'active',scope:'production',required:true,effective_at:'2020-01-01T00:00:00Z',activated_at:options.reconsent?'2026-03-01T00:00:00Z':'2020-01-01T00:00:00Z',reconsent_existing:options.reconsent===true,title:'最新條款',summary:'概要',body:'完整會員條款。'.repeat(1000)};
 let consent=false,endpoint;const calls=[],termsReads=[],memberWrites=[],dbReads=[],memberReads=[];
 const db={
  async rpc(name,args){
   if(name==='consume_api_rate_limit')return{data:options.rateLimit!==false,error:null};
   if(name==='member_service_minute_totals'){await options.profileGate;return{data:[{member_id:member.id,total_minutes:0}],error:null};}
   assert.ok(['accept_membership_terms','accept_membership_terms_api'].includes(name),name);
   const payload=args.p_payload||{lineUserId:args.p_line_user_id,birthday:args.p_birthday,phone:args.p_phone,surname:args.p_surname,salutation:args.p_salutation};
   assert.equal(payload.lineUserId,lineUser,'activation must use the server identity');
   consent=true;Object.assign(member,{membership_status:'active',joined_at:'2026-12-25T02:00:00.000Z',birthday:payload.birthday,phone:payload.phone,surname:payload.surname,salutation:payload.salutation});
   return{data:true,error:null};
  },
  from(table){
   dbReads.push(table);
   if(table==='membership_terms'){
    options.onTermsRead?.();
    if(options.replaceTermsOnRead===termsReads.length+1)terms={...terms,id:'terms-b',version:'v2',body:'更新條款完整內容'};
   }
   let row=table==='members'?member:table==='membership_terms'?terms:table==='test_mode_settings'?{maintenance_enabled:false}:null;
   let columns='*';
   const filters={};
   assert.ok(['members','membership_terms','membership_consents','membership_tier_settings','test_mode_settings','audit_logs','realtime_events'].includes(table),table);
   const q={select(fields){columns=fields??'*';return q;},eq(field,value){filters[field]=value;return q;},order(){return Promise.resolve({data:[],error:null});},
    maybeSingle(){
     if(table==='membership_consents'){
      if(options.consentReadError)return Promise.resolve({data:null,error:{message:'synthetic consent read failure'}});
      const record=options.existingConsent;
      const matches=record&&Object.entries(filters).every(([key,value])=>record[key]===value);
      return Promise.resolve({data:matches?{id:record.id}:null,error:null});
     }
     if(table==='members'){
      const matches=row&&Object.entries(filters).every(([key,value])=>row[key]===value);
      const projected=options.missingMember||!matches?null:columns==='*'?row:Object.fromEntries(columns.split(',').filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
      memberReads.push({columns,filters:{...filters},bytes:Buffer.byteLength(JSON.stringify(projected),'utf8')});
      if(options.memberReadError)return Promise.resolve({data:null,error:{message:'synthetic member read failure'}});
      return Promise.resolve({data:projected,error:null});
     }
     if(table!=='membership_terms')return Promise.resolve({data:row,error:null});
     const projected=columns==='*'?row:Object.fromEntries(columns.split(',').filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
     termsReads.push({columns,bytes:Buffer.byteLength(JSON.stringify(projected),'utf8')});
     if(options.termsErrorAt===termsReads.length)return Promise.resolve({data:null,error:{message:'synthetic read failure'}});
     return Promise.resolve({data:projected,error:null});
    },single(){return Promise.resolve({data:row,error:null});},
    update(patch){if(table==='members')memberWrites.push(patch);Object.assign(member,patch);row=member;return q;},insert(){return q;},then(resolve,reject){return Promise.resolve({data:row,error:null}).then(resolve,reject);}};
   return q;
  },
 };
 const fetchLine=async(url)=>{
  const address=String(url);calls.push(address.split('?')[0]);
  if(options.networkError)throw new Error('synthetic transport failure');
  if(options.providerStatus)return new Response('{}',{status:options.providerStatus});
  if(address.includes('/verify'))return Response.json({client_id:options.tokenChannel||channel,scope:'profile openid',expires_in:3600});
  if(address.endsWith('/profile'))return Response.json({userId:options.tokenUser||lineUser});
  if(address.endsWith('/status'))return Response.json({friendFlag:options.friend!==false});
  assert.fail('Unexpected LINE endpoint');
 };
 const environment={SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'synthetic-only',LINE_MEMBER_CHANNEL_ID:channel,MEMBER_OA_VERIFIED_LINKS_JSON:options.missingBinding?'':bindings};
 const context=vm.createContext({
    ...require('../supabase/functions/_shared/member-birthday.ts'),
  ...await import('../supabase/functions/_shared/member-invitations.mjs'),
  ...await import('../supabase/functions/_shared/monthly-tier-benefits.mjs'),
  ...await import('../supabase/functions/_shared/member-oa-registration-gate.mjs'),
  Deno:{env:{get:key=>environment[key]||''},serve(fn){endpoint=fn;}},
  businessContext:()=>options.wrongTenant?{...tenant,id:'synthetic-shop-b'}:
   options.tierDisabled?{...tenant,entitlements:{membershipTierEnabled:false}}:tenant,
  businessHandler:(_name,fn)=>fn,createClient:()=>db,readJsonObject:req=>req.json(),
  resolveUserTestIdentity:async()=>null,TestModeAuthError:class extends Error{},
  verifyLineIdTokenContract:async args=>{if(args.idToken!=='synthetic-verified-id')throw args.createError(401,'AUTH_INVALID','Invalid synthetic identity');return{lineUserId:lineUser,displayName:'Synthetic',issuedAtMs:Date.now()};},
  requireMemberOaBeforeActivation:args=>requireMemberOaBeforeActivation({...args,fetchImpl:fetchLine}),
  bookingTicketUsageError:()=>null,crypto:require('node:crypto').webcrypto,TextEncoder,Date,Response,console,
 });
 let source=fs.readFileSync(path.join(__dirname,'../supabase/functions',slug,'index.ts'),'utf8').replace(/^import .*\n/gm,'');
 if(slug==='api')source=source.replace('export default { fetch:','globalThis.apiExport = { fetch:');
 vm.runInContext(stripTypeScriptTypes(source),context);
 if(slug==='api')endpoint=context.apiExport.fetch;
 return{member,calls,termsReads,memberWrites,dbReads,memberReads,hasConsent:()=>consent,async call(patch={}){
  const response=await endpoint(new Request('https://example.invalid',{method:'POST',headers:{'content-type':'application/json',origin:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app'},body:JSON.stringify({action:'user.member.profile.save',clientType:'member',idToken:'synthetic-verified-id',lineAccessToken:'synthetic-access-token',birthday:'1990-01-01',phone:'+886912345678',surname:'林',salutation:'mr',termsId:terms.id,termsVersion:terms.version,accepted:true,...patch})}));
  return{status:response.status,body:await response.json()};
 }};
}

// RB-JOIN-001/002: Revert the OA-only requirement while preserving verified
// LINE identity, current terms, rate limiting, atomic activation and ownership.
for(const slug of ['member-profile-api','api']){
 for(const [label,options] of [
  ['missing trusted OA mapping',{missingBinding:true}],
  ['wrong tenant mapping',{wrongTenant:true}],
  ['not a LINE OA friend',{friend:false}],
  ['LINE provider outage',{providerStatus:503}],
  ['invalid OA access-token channel',{tokenChannel:'2099999999'}],
 ])test(`${slug}: 2026-10-22 enrollment rollback accepts verified LINE identity despite ${label}`,async()=>{
  const h=await harness(slug,options);
  const result=await h.call({friendFlag:false,lineUserId:'U'+'f'.repeat(32)});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(h.member.membership_status,'active');
  assert.equal(h.hasConsent(),true);
  assert.equal(h.member.line_user_id,lineUser,'caller-supplied identity cannot change target');
  assert.equal(h.calls.length,0,'restored enrollment must not invoke provider OA lookup');
 });
 test(`${slug}: invalid LINE ID token still rejects enrollment`,async()=>{
  const h=await harness(slug);
  const result=await h.call({idToken:'forged'});
  assert.equal(result.status,401,JSON.stringify(result.body));
  assert.equal(h.member.membership_status,'pending');
  assert.equal(h.hasConsent(),false);
 });
 test(`${slug}: missing consent still rejects enrollment`,async()=>{
  const h=await harness(slug);
  const result=await h.call({accepted:false});
  assert.equal(result.status,400,JSON.stringify(result.body));
  assert.equal(h.member.membership_status,'pending');
  assert.equal(h.hasConsent(),false);
 });
 test(`${slug}: rate limiter still rejects enrollment`,async()=>{
  const h=await harness(slug,{rateLimit:false});
  const result=await h.call();
  assert.equal(result.status,429,JSON.stringify(result.body));
  assert.equal(h.member.membership_status,'pending');
  assert.equal(h.hasConsent(),false);
 });
}


test('member first-screen bootstrap trims only unnecessary terms and OA from a complete authorized card',async()=>{
 const h=await harness('member-profile-api',{active:true});
 const full=(await h.call({action:'user.member.bootstrap'})).body.data;
 const {status,body}=await h.call({action:'user.member.bootstrap',view:'first-screen'});
 assert.equal(status,200,JSON.stringify(body));
 assert.equal(full.terms.body.length,7000);
 assert.equal(body.data.profile.profileComplete,true);
 assert.deepEqual(body.data.profile,full.profile);
 assert.equal(body.data.consentRequired,false);
 assert.equal(body.data.terms,undefined);
 assert.equal(body.data.memberOa,undefined);
 const needed=await harness('member-profile-api',{active:true,reconsent:true});
 const mustRenew=(await needed.call({action:'user.member.bootstrap',view:'first-screen'})).body.data;
 assert.equal(mustRenew.consentRequired,true);
 assert.equal(mustRenew.terms.body,full.terms.body);
 const newMember=await harness('member-profile-api');
 const firstJoin=(await newMember.call({action:'user.member.bootstrap',view:'first-screen'})).body.data;
 assert.equal(firstJoin.profile.membershipRequired,true);
 assert.equal(firstJoin.terms.body,full.terms.body);
 assert.ok(firstJoin.memberOa);
});

test('member bootstrap starts the verified terms read while tier data is pending',async()=>{
 let release, markTermsStarted;
 const termsStarted = new Promise(resolve => { markTermsStarted = resolve; });
 const h=await harness('member-profile-api',{active:true,profileGate:new Promise(r=>{release=r;}),onTermsRead:markTermsStarted});
 const pending=h.call({action:'user.member.bootstrap',view:'first-screen'});
 let deadline;
 try{
  await Promise.race([
   termsStarted,
   pending.then(result=>assert.fail('Bootstrap completed before reading terms: '+result.status)),
   new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('Expected the terms query before releasing the gated tier query')),2000);}),
  ]);
 }finally{clearTimeout(deadline);release();await pending;}
});

test('AC-455-MEMBER-001: complete authorized compact first screen reads metadata only, not hidden full terms over the storage connection',async()=>{
 const h=await harness('member-profile-api',{active:true});
 const full=await h.call({action:'user.member.bootstrap'});
 const compact=await h.call({action:'user.member.bootstrap',view:'first-screen'});
 assert.equal(full.status,200);assert.equal(compact.status,200);
 assert.deepEqual(compact.body.data.profile,full.body.data.profile);
 assert.equal(compact.body.data.terms,undefined);
 assert.equal(compact.body.data.consentRequired,false);
 assert.equal(h.termsReads.length,2,'no extra lookup in either normal first screen');
 assert.ok(h.termsReads[0].columns.split(',').includes('body'));
 assert.ok(!h.termsReads[1].columns.split(',').includes('body'));
 assert.ok(h.termsReads[0].bytes-h.termsReads[1].bytes>=21000,'synthetic 7000-character terms are not transferred for the compact path');
});

test('AC-455-MEMBER-002: required consent retains current full contents and a failed content reload never grants access',async()=>{
 const h=await harness('member-profile-api',{active:true,reconsent:true,replaceTermsOnRead:2});
 const res=await h.call({action:'user.member.bootstrap',view:'first-screen'});
 assert.equal(res.status,200);assert.equal(res.body.data.consentRequired,true);
 assert.equal(res.body.data.terms.id,'terms-b');assert.equal(res.body.data.terms.body,'更新條款完整內容');
 assert.equal(h.termsReads.length,2);
 assert.ok(!h.termsReads[0].columns.split(',').includes('body'));
 assert.ok(h.termsReads[1].columns.split(',').includes('body'));
 const blocked=await harness('member-profile-api',{active:true,reconsent:true,termsErrorAt:2});
 const error=await blocked.call({action:'user.member.bootstrap',view:'first-screen'});
 assert.equal(error.status,503);assert.equal(error.body.error.code,'TERMS_UNAVAILABLE');
 assert.equal(error.body.data,undefined);
 const initial=await harness('member-profile-api');
 const join=await initial.call({action:'user.member.bootstrap',view:'first-screen'});
 assert.equal(join.status,200);assert.equal(join.body.data.terms.body.length,7000);
 assert.equal(initial.termsReads.length,1,'pending registration still loads full terms directly');
 assert.ok(initial.termsReads[0].columns.split(',').includes('body'));
});

test('AC444-009 legacy membership admission preserves the canonical joined timestamp, not a second client-side join write',async()=>{
 const h=await harness('api');
 const result=await h.call();
 assert.equal(result.status,200,JSON.stringify(result.body));
 assert.equal(h.member.joined_at,'2026-12-25T02:00:00.000Z');
 assert.equal(h.memberWrites.filter(patch=>Object.hasOwn(patch,'joined_at')).length,0,'legacy path must read the committed first join instead of rewriting it');
});

test('AC-455-CATALOGUE-001: every authorized monthly offer entry reads consent metadata without transferring the full terms',async()=>{
 const h=await harness('member-profile-api',{active:true});
 const full=await h.call({action:'user.member.bootstrap'});
 assert.equal(full.status,200);
 const initialWrites=h.memberWrites.length;
 for(const clientType of ['member','points','event','calendar','booking']){
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.data.tiers.length,4);
  assert.equal(result.body.data.terms,undefined);
  const read=h.termsReads.at(-1);
  assert.ok(!read.columns.split(',').includes('body'),'catalogue consent gate must not load unused full terms');
  assert.ok(h.termsReads[0].bytes-read.bytes>=21000,'transferred projection excludes synthetic 7000-character body');
 }
 assert.equal(h.termsReads.length,6);
 assert.equal(h.memberWrites.length,initialWrites,'catalogue must not add a membership update');
});

test('AC-455-CATALOGUE-002: consent required and consent read failure stop the catalogue before tier data',async()=>{
 for(const [options,status,code] of [
  [{active:true,reconsent:true},403,'TERMS_RECONSENT_REQUIRED'],
  [{active:true,termsErrorAt:1},503,'TERMS_UNAVAILABLE'],
  [{active:true,reconsent:true,consentReadError:true},503,'TERMS_UNAVAILABLE'],
 ]){
  const h=await harness('member-profile-api',options);
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType:'calendar'});
  assert.equal(result.status,status,JSON.stringify(result.body));
  assert.equal(result.body.error.code,code);
  assert.equal(result.body.data,undefined);
  if(options.consentReadError)assert.ok(h.dbReads.includes('membership_consents'));
  assert.ok(!h.dbReads.includes('membership_tier_settings'));
  assert.equal(h.memberWrites.length,0);
 }
});

test('AC-455-CATALOGUE-003: only the current member and current terms consent allow tier reads',async()=>{
 const record={id:'consent-1',member_id:'member-a',terms_id:'terms-a'};
 for(const [existingConsent,allowed] of [
  [{...record,member_id:'member-b'},false],
  [{...record,terms_id:'terms-old'},false],
  [record,true],
 ]){
  const h=await harness('member-profile-api',{active:true,reconsent:true,existingConsent});
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType:'booking'});
  assert.ok(h.dbReads.includes('membership_consents'));
  assert.equal(h.dbReads.includes('membership_tier_settings'),allowed);
  assert.equal(result.status,allowed?200:403,JSON.stringify(result.body));
  if(allowed)assert.equal(result.body.data.tiers.length,4);
  else assert.equal(result.body.error.code,'TERMS_RECONSENT_REQUIRED');
  assert.equal(h.memberWrites.length,0);
 }
});

test('AC-455-CATALOGUE-004: inactive membership or disabled tiers stop before terms and catalogue reads',async()=>{
 for(const [options,code] of [[{},'MEMBERSHIP_REQUIRED'],[{active:true,tierDisabled:true},'FEATURE_DISABLED']]){
  const h=await harness('member-profile-api',options);
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType:'calendar'});
  assert.equal(result.status,403,JSON.stringify(result.body));
  assert.equal(result.body.error.code,code);
  assert.equal(result.body.data,undefined);
  for(const table of ['membership_terms','membership_consents','membership_tier_settings'])assert.ok(!h.dbReads.includes(table),table);
  assert.equal(h.memberWrites.length,0);
 }
});

for (const slug of ['member-profile-api','api']) {
 test(`AC467: ${slug} accepts blank and leap day, keeps returning members active and refuses invalid days`,async()=>{
  for (const birthday of ['',undefined,'02-29','12-31','1996-02-29']) {
   const h=await harness(slug);
   const joined=await h.call({birthday});
   assert.equal(joined.status,200,JSON.stringify(joined.body));
   assert.equal(joined.body.data.profile.birthday,birthday||'');
   assert.equal(joined.body.data.profile.profileComplete,true);
   const boot=await h.call({action:'user.member.bootstrap',view:'first-screen',birthday:undefined});
   assert.equal(boot.body.data.profile.profileComplete,true);
   assert.equal(boot.body.data.profile.membershipRequired,false);
   assert.equal(h.hasConsent(),true);
  }
  for (const birthday of ['00-01','02','02-','02-30','06-31','13-01','0004-02-29','1900-02-29','2999-02-28','06-15-other',['02-29'],false]) {
   const h=await harness(slug);
   const r=await h.call({birthday});
   assert.equal(r.body.error?.code,'INVALID_BIRTHDAY',JSON.stringify(birthday));
   assert.equal(h.hasConsent(),false);
   assert.equal(h.member.membership_status,'pending');
  }
 });
}

test('AC467: only stored month/day dates lose the storage marker on profile reads',async()=>{
 for(const slug of ['member-profile-api','api']){
  const h=await harness(slug,{active:true});
  for(const [stored,expected] of [['0004-02-29','02-29'],[null,''],['2000-02-29','2000-02-29']]){
   h.member.birthday=stored;
   const r=await h.call({action:'user.member.bootstrap',view:'first-screen'});
   assert.equal(r.status,200);
   assert.equal(r.body.data.profile.birthday,expected);
   assert.equal(r.body.data.profile.profileComplete,true);
   assert.equal(JSON.stringify(r.body).includes('0004-02-29'),false);
  }
 }
});

test('AC-455-CATALOGUE-005: all authorized catalogue surfaces project only the six membership and consent gate fields',async()=>{
 const h=await harness('member-profile-api',{active:true,memberPatch:{
   is_test_account:false,joined_at:'2026-04-01T00:00:00Z',
   line_picture_url:'https://example.invalid/synthetic/'+ 'x'.repeat(600),
   profile_confirmed_at:'2026-04-01T00:00:00Z',
   phone_verified_e164:'+886912345678'
 }});
 const fullBytes=Buffer.byteLength(JSON.stringify(h.member),'utf8');
 const expected=['id','status','membership_status','is_test_account','joined_at','created_at'];
 const projectedBytes=Buffer.byteLength(JSON.stringify(Object.fromEntries(expected.map(field=>[field,h.member[field]]))),'utf8');
 for(const clientType of ['member','points','event','calendar','booking']){
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType,lineUserId:'U'+'f'.repeat(32)});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.data.tiers.length,4);
  const read=h.memberReads.at(-1);
  assert.deepEqual(read.columns.split(','),expected);
  assert.deepEqual(read.filters,{line_user_id:lineUser});
  assert.equal(read.bytes,projectedBytes);
  assert.ok(fullBytes-read.bytes>=600,'unused synthetic profile content must not be fetched');
 }
 assert.equal(h.memberReads.length,5,'one lookup per call');
 assert.equal(h.memberWrites.length,0,'read-only catalogue does not update membership');
});

test('AC-455-CATALOGUE-006: projected read distinguishes absent membership and database failure',async()=>{
 for(const [options,status,code] of [
  [{active:true,missingMember:true},403,'MEMBERSHIP_REQUIRED'],
  [{active:true,memberReadError:true},503,'MEMBER_READ_UNAVAILABLE'],
 ]){
  const h=await harness('member-profile-api',options);
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType:'points'});
  assert.equal(result.status,status,JSON.stringify(result.body));
  assert.equal(result.body.error.code,code);
  assert.equal(result.body.data,undefined);
  assert.equal(h.memberReads.length,1);
  assert.equal(h.memberWrites.length,0);
  for(const table of ['membership_terms','membership_consents','membership_tier_settings'])assert.ok(!h.dbReads.includes(table),table);
 }
});

test('AC-455-CATALOGUE-007: joined time and test account status preserve reconsent requirements',async()=>{
 for(const [memberPatch,allowed] of [
  [{joined_at:'2026-04-01T00:00:00Z',is_test_account:false},true],
  [{joined_at:'2026-04-01T00:00:00Z',is_test_account:true},false],
  [{joined_at:null,created_at:'2026-04-01T00:00:00Z',is_test_account:false},true],
  [{joined_at:null,created_at:'2026-01-01T00:00:00Z',is_test_account:false},false],
 ]){
  const h=await harness('member-profile-api',{active:true,reconsent:true,memberPatch});
  const result=await h.call({action:'user.member.monthly-tier-benefits',clientType:'booking'});
  assert.equal(result.status,allowed?200:403,JSON.stringify(result.body));
  if(allowed)assert.equal(result.body.data.tiers.length,4);
  else assert.equal(result.body.error.code,'TERMS_RECONSENT_REQUIRED');
  assert.equal(h.memberWrites.length,0);
 }
});
