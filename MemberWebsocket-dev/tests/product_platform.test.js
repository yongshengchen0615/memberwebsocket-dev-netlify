const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const shared = name => import(pathToFileURL(path.join(__dirname,'../supabase/functions/_shared',name)));
const root = 'U'+'1'.repeat(32);
const tenantId='10000000-0000-4000-8000-000000000001';
const encryptionKey=Buffer.alloc(32,7).toString('base64');
async function sample() {
  const {FEATURES}=await shared('platform-policy.mjs');
  return {name:'獨立商家 A',slug:'merchant-a',ownerLineUserId:'U'+'2'.repeat(32),features:Object.fromEntries(Object.keys(FEATURES).map(k=>[k,true])),
    line:{adminChannelId:'2010791619',memberChannelId:'2010787602',messagingChannelId:'2010123456',adminLiffId:'2010791619-admin',memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',eventLiffId:'2010787602-event',calendarLiffId:'2010787602-calendar',bookingLiffId:'2010787602-booking'},
    credentials:{channelAccessToken:'synthetic-access-token-123456789',channelSecret:'a'.repeat(32)}};
}
module.exports={sample,shared,root,tenantId,encryptionKey};

test('AC-002: eight core grants remain explicit, frontdesk and legacy technician defaults are compatible, unsafe fields are rejected',async()=>{
  const {validateTenant,FEATURES}=await shared('platform-policy.mjs');
  const input=await sample();assert.deepEqual(Object.keys(validateTenant(input).features),Object.keys(FEATURES));
  for(const extra of [{role:'super_admin'},{status:'active'},{isolation_verified_at:'2026-10-17'}])assert.throws(()=>validateTenant({...input,...extra}),/不允許/);
  for(const key of Object.keys(FEATURES)) {
    const missing=structuredClone(input);delete missing.features[key];if(['frontdesk','technician'].includes(key))assert.equal(validateTenant(missing).features[key],undefined);else assert.throws(()=>validateTenant(missing),/八項/);
    const string=structuredClone(input);string.features[key]='true';assert.throws(()=>validateTenant(string),/八項/);
    const disabled=structuredClone(input);disabled.features[key]=false;assert.equal(validateTenant(disabled).features[key]===true,false);
  }
  assert.throws(()=>validateTenant({...input,features:{...input.features,unexpected:true}}),/八項/);
});
test('AC-003: enabled surfaces require matching LIFF ids; create requires both LINE credentials',async()=>{
  const {validateTenant}=await shared('platform-policy.mjs');const input=await sample();
  for(const key of ['memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId','adminLiffId']) {
    assert.throws(()=>validateTenant({...input,line:{...input.line,[key]:''}}));
    assert.throws(()=>validateTenant({...input,line:{...input.line,[key]:'9999999999-wrong'}}),/不一致/);
  }
  assert.throws(()=>validateTenant({...input,credentials:{channelAccessToken:'',channelSecret:''}}));
  assert.throws(()=>validateTenant({...input,credentials:{...input.credentials,channelSecret:'bad'}}));
  assert.throws(()=>validateTenant({...input,credentials:{...input.credentials,channelAccessToken:'x'.repeat(4001)}}));
  assert.throws(()=>validateTenant({...input,ownerLineUserId:root+'x'}));
  assert.throws(()=>validateTenant({...input,slug:'admin'}));
  const update=validateTenant({...input,credentials:{channelAccessToken:'',channelSecret:''}},false);assert.equal(update.credentials.channelAccessToken,'');
  assert.throws(()=>validateTenant({...input,credentials:{channelAccessToken:'',channelSecret:'a'.repeat(32)}},false));
});
test('AC-004: real AES-GCM encrypts independently, binds tenant id and rejects tampering/wrong key',async()=>{
  const {sealCredentials,openCredentials}=await shared('platform-crypto.mjs');const {credentials}=await sample();
  const a=await sealCredentials(tenantId,credentials,encryptionKey);const b=await sealCredentials(tenantId,credentials,encryptionKey);
  assert.notEqual(a.iv,b.iv);assert.notEqual(a.data,b.data);assert.ok(!JSON.stringify(a).includes(credentials.channelAccessToken));
  assert.deepEqual(await openCredentials(tenantId,a,encryptionKey),credentials);
  await assert.rejects(openCredentials('other-tenant',a,encryptionKey));
  await assert.rejects(openCredentials(tenantId,a,Buffer.alloc(32,9).toString('base64')));
  const tampered=Buffer.from(a.data,'base64');tampered[0]^=1;
  await assert.rejects(openCredentials(tenantId,{...a,data:tampered.toString('base64')},encryptionKey));
  for(const key of ['',Buffer.alloc(16).toString('base64'),'not-base64'])await assert.rejects(sealCredentials(tenantId,credentials,key),{status:503,code:'CREDENTIAL_STORAGE_UNAVAILABLE',message:'目前無法安全讀取或保存 LINE 設定，請聯絡平台管理員。'});
});
test('AC-004: response projection excludes ciphertext, actor fields and unexpected secret columns',async()=>{
  const {publicTenant}=await shared('platform-policy.mjs');const safe=publicTenant({id:tenantId,envelope:{data:'hidden'},channel_access_token:'hidden',created_by:root,credentials_configured:true});
  assert.equal(safe.credentialsConfigured,true);assert.doesNotMatch(JSON.stringify(safe),/hidden|created_by/);
});
test('AC-006: pending/suspended merchant cannot pass the future data-plane activation gate',async()=>{
  const {requireFeature,FEATURES}=await shared('platform-policy.mjs');
  for(const feature of Object.keys(FEATURES)) {
    const row={status:'active',isolation_verified_at:'2026-10-17',runtime_schema:'business_'+'1'.repeat(32),features:{[feature]:true}};
    assert.doesNotThrow(()=>requireFeature(row,feature));
    assert.throws(()=>requireFeature({...row,status:'pending_provisioning'},feature),e=>e.code==='TENANT_NOT_READY');
    assert.throws(()=>requireFeature({...row,status:'suspended'},feature),e=>e.code==='TENANT_NOT_READY');
    assert.throws(()=>requireFeature({...row,isolation_verified_at:null},feature));
    assert.throws(()=>requireFeature({...row,features:{[feature]:false}},feature),e=>e.code==='FEATURE_DISABLED');
  }
});
test('AC-001: transport denies untrusted origin, missing/malformed auth and oversized streams before a write',async()=>{
  const {createPlatformHandler}=await shared('platform-handler.mjs');const {PlatformError}=await shared('platform-policy.mjs');const calls=[];
  const handler=createPlatformHandler({db:{rpc:async(name)=>{calls.push(name);return {data:false};}},verifyIdentity:async()=>{throw new PlatformError(401,'AUTH_INVALID','登入已失效。');},encryptionKey:()=>encryptionKey,allowedOrigins:new Set(['https://allowed.test'])});
  const req=(body,origin='https://allowed.test')=>new Request('https://backend.test',{method:'POST',headers:{Origin:origin},body:typeof body==='string'?body:JSON.stringify(body)});
  assert.equal((await handler(req({idToken:'token'},'https://attacker.test'))).status,403);
  assert.equal((await handler(req({action:'platform.bootstrap'}))).status,401);
  assert.equal((await handler(req({idToken:'expired'}))).status,401);
  assert.equal((await handler(req('{'))).status,400);
  assert.equal((await handler(req('x'.repeat(32001)))).status,413);
  assert.equal((await handler(new Request('https://backend.test',{method:'OPTIONS',headers:{Origin:'https://allowed.test'}}))).status,204);
  assert.deepEqual(calls,[]);
});

test('AC-010: Lumen admin entry embeds applicant onboarding without sending users to another page',()=>{
 const fs=require('node:fs'); const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
 const loader=fs.readFileSync(path.join(__dirname,'../admin/productized-workspace.js'),'utf8');
 assert.ok(html.includes('id="loadingView"') && html.includes('商家管理員申請、審核狀態與已授權功能會直接在此頁面顯示'));
 assert.ok(html.includes('id="errorView"') && html.includes('產品化管理員申請與 LINE 設定會在本頁登入後顯示'));
 assert.ok(html.includes('id="productizedAdmin" class="shell" hidden'));
 assert.ok(!html.includes('href="./workspace.html"'));
 assert.ok(loader.includes("source.querySelector('#applicationWorkspace')"));
 assert.ok(loader.includes('host.replaceChildren'));
});

test('AC-020: merchant and platform use different login return storage',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const source=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
 const admin=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
 assert.match(source,/merchantEntry\?'admin-line-login-return-v1':'platform-line-login-return-v1'/);
 assert.doesNotMatch(admin,/href="\.\.\/platform\/"/);
});


test('AC-033: merchant projection separates approved LINE configuration from isolated business readiness',async()=>{
  const {publicTenant}=await shared('platform-policy.mjs');
  const row={id:tenantId,status:'pending_provisioning',features:{membership:true,points:false},credentials_configured:true,
    envelope:{data:'private'},isolation_verified_at:null,isolation_version:null};
  const pending=publicTenant(row);
  assert.equal(pending.capabilities.lineSettingsEnabled,true);
  assert.equal(pending.capabilities.dataPlaneVerified,false);
  assert.equal(pending.capabilities.grantedFeatures.membership,true);
  assert.equal(pending.capabilities.grantedFeatures.points,false);
  assert.doesNotMatch(JSON.stringify(pending),/private|envelope/);
  const suspended=publicTenant({...row,status:'suspended'});
  assert.equal(suspended.capabilities.lineSettingsEnabled,false);
  assert.equal(suspended.capabilities.dataPlaneVerified,false);
  const incomplete=publicTenant({...row,status:'active',isolation_verified_at:'2026-10-18'});
  assert.equal(incomplete.capabilities.dataPlaneVerified,false);
  const verified=publicTenant({...row,status:'active',isolation_verified_at:'2026-10-18',isolation_version:'business-v1-20261019',runtime_schema:'business_'+'1'.repeat(32)});
  assert.equal(verified.capabilities.dataPlaneVerified,true);
});

test('AC-034: verified but unapproved Platform LINE identity sees only the pending state and no self-service grant',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(path.join(__dirname,'../platform/index.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
 const notice=html.match(/<section id="platformAuthorizationNotice"[^>]*>[\s\S]*?<\/section>/)?.[0];
 assert.ok(notice,'server-denied access must have an accessible notice');
 assert.match(notice,/hidden[^>]*role="alert"/);
 assert.match(notice,/<h2[^>]*>總管理員權限尚未核准<\/h2>/);
 assert.doesNotMatch(notice,/<(?:p|ol|li|a|button)\b/i,'no review instructions or action may accompany pending state');
 assert.doesNotMatch(html,/id="platformLogin(?:Gate|Button)"/,'Platform enters LINE automatically; no separate login card or button');
 assert.match(js,/body\.error\?\.code==='PLATFORM_ADMIN_REQUIRED'&&!merchantEntry/);
 assert.match(js,/function showAuthorizationDenied\(\)/);
 assert.match(js,/window\.liff\.login\(\)/,'automatic LINE sign-in remains wired');
 assert.doesNotMatch(html,/<button[^>]*>[^<]*開通總管理員/);
});

test('AC-037: Lumen admin reuses its existing URL and hides unapproved top features',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
 const admin=fs.readFileSync(path.join(__dirname,'../admin/app.js'),'utf8');
 const mount=fs.readFileSync(path.join(__dirname,'../admin/productized-workspace.js'),'utf8');
 const platform=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
 assert.match(html,/id="productizedAdmin"[^>]*hidden/);
 assert.match(html,/productized-workspace\.js/);
 assert.match(admin,/await window\.ProductizedAdminShell\.mount\(\)/);
 assert.doesNotMatch(admin,/window\.location\.replace\(target\.href\)/);
 assert.match(mount,/fetch\('\.\/workspace\.html'/);
 assert.match(mount,/legacy\.hidden=true/);
 assert.match(platform,/tenant\.features\?\.\[feature\]!==true/);
});

test('AC-075: root cards resolve names by immutable LINE ID and render untrusted text safely',()=>{
  const fs=require('node:fs');
  const src=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
  assert.match(src,/state\.qualifications\.find\(item=>item\.applicantLineUserId===lineUserId\)/);
  assert.match(src,/typeof qualification\?\.displayName==='string'/);
  assert.match(src,/return name&&name!==lineUserId\?name:'名稱待確認'/);
  assert.match(src,/info\.textContent=\x60\$\{tenant\.slug\} · 管理員：/);
  assert.match(src,/adminDisplayName\(tenant\.ownerLineUserId\)/);
  assert.match(src,/adminDisplayName\(application\.applicantLineUserId\)/);
  assert.match(src,/LINE User ID：/);
  assert.doesNotMatch(src,/info\.innerHTML=/);
});

test('AC-ENT-001: per-tenant limits are validated, normalized, and never merge unknown fields',async()=>{
 const {DEFAULT_ENTITLEMENTS,normalizeEntitlements}=await shared('platform-entitlements.mjs');
 const defaults=structuredClone(DEFAULT_ENTITLEMENTS);
 assert.deepEqual(normalizeEntitlements(defaults),defaults);
 const custom={...defaults,membershipTierEnabled:false,pointCardLimit:0,pointLotteryEnabled:false,eventTicketLimit:4,monthlyActivityLimit:12,technicianLimit:20};
 const approved=normalizeEntitlements(custom);
 assert.deepEqual(approved.membershipTiers,['general','silver','gold','platinum']);
 assert.equal(approved.membershipTierEnabled,false);
 assert.equal(approved.pointCardLimit,0,'zero is a hard quota, not unlimited');
 assert.equal(approved.eventTicketLimit,4);
 assert.equal(approved.monthlyActivityLimit,12);
 assert.equal(approved.technicianLimit,20);
 for(const value of [-1,1.5,'3',100000,NaN,Infinity,undefined])
  assert.throws(()=>normalizeEntitlements({...custom,pointCardLimit:value}),e=>e.code==='INVALID_ENTITLEMENTS');
 for(const tiers of [[],['silver'],['general','silver'],['general','general'],['general','unknown'],'general',null])
  assert.throws(()=>normalizeEntitlements({...custom,membershipTiers:tiers}),e=>e.code==='INVALID_ENTITLEMENTS');
 for(const corrupt of [null,[],{}, {...custom,pointLotteryEnabled:'true'}, {...custom,membershipTierEnabled:'false'},
     {...custom,role:'root'}, {...custom,eventTicketLimit:'unlimited'}])
  assert.throws(()=>normalizeEntitlements(corrupt),e=>e.code==='INVALID_ENTITLEMENTS');
});

test('AC-ENT-002: merchant context keeps restricted quotas and redacts private fields',async()=>{
 const {publicTenant}=await shared('platform-policy.mjs');
 const {DEFAULT_ENTITLEMENTS}=await shared('platform-entitlements.mjs');
 const assigned={...structuredClone(DEFAULT_ENTITLEMENTS),technicianLimit:3,pointLotteryEnabled:false,membershipTierEnabled:false};
 const row={id:tenantId,entitlements:assigned,features:{membership:true,points:true},envelope:'secret-test-value'};
 const output=publicTenant(row);
 assert.deepEqual(output.entitlements,assigned);
 assert.equal(output.features.membership,true);
 assert.doesNotMatch(JSON.stringify(output),/secret-test-value/);
 assert.deepEqual(publicTenant({...row,entitlements:undefined}).entitlements,DEFAULT_ENTITLEMENTS);
 assert.throws(()=>publicTenant({...row,entitlements:{...assigned,technicianLimit:-1}}),e=>e.code==='INVALID_ENTITLEMENTS');
});

test('AC-ENT-003: root saves both grants and entitlements via authenticated one-request CAS endpoint',async()=>{
 const {createPlatformHandler}=await shared('platform-handler.mjs');
 const {FEATURES}=await shared('platform-policy.mjs');
 const {DEFAULT_ENTITLEMENTS}=await shared('platform-entitlements.mjs');
 const grants=Object.fromEntries(Object.keys(FEATURES).map(key=>[key,true]));
 const entitlements={...structuredClone(DEFAULT_ENTITLEMENTS),pointCardLimit:2,pointLotteryEnabled:false,technicianLimit:4};
 const calls=[];
 const db={rpc:async(name,params)=>{
   calls.push({name,params});
   if(name==='consume_api_rate_limit'||name==='platform_is_super_admin')return {data:true,error:null};
   if(name==='platform_update_tenant_feature_entitlements')
    return {data:{id:tenantId,features:grants,entitlements,version:2},error:null};
   assert.fail('unexpected DB RPC: '+name);
 }};
 const api=createPlatformHandler({db,allowedOrigins:new Set(['https://allowed.test']),
   verifyIdentity:async()=>({lineUserId:root,displayName:'測試總管理員',issuedAtMs:1795000000000}),
   encryptionKey:()=>encryptionKey});
 const requestBody={action:'platform.tenant.features.save',idToken:'fake-test-id',
    tenantId,requestId:'20000000-0000-4000-8000-000000000002',expectedVersion:1,
    features:grants,entitlements};
 const call=async body=>api(new Request('https://backend.test',{method:'POST',
    headers:{Origin:'https://allowed.test'},body:JSON.stringify(body)}));
 const response=await call(requestBody);
 assert.equal(response.status,200,await response.clone().text());
 const result=await response.json();
 assert.equal(result.data.tenant.entitlements.pointCardLimit,2);
 assert.equal(result.data.tenant.entitlements.pointLotteryEnabled,false);
 assert.deepEqual(calls.filter(x=>x.name==='platform_update_tenant_feature_entitlements')
   .map(x=>x.params.p_entitlements),[entitlements]);
 assert.match(calls.find(x=>x.name==='platform_update_tenant_feature_entitlements').params.p_payload_hash,/^[0-9a-f]{64}$/);
 assert.equal((await call({...requestBody,entitlements:{...entitlements,technicianLimit:-1}})).status,400);
 assert.equal(calls.filter(x=>x.name==='platform_update_tenant_feature_entitlements').length,1);
});

test('AC-TIER-001: off switch replaces per-rank editor and hides monthly tiers without API requests',async()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(path.join(__dirname,'../platform/index.html'),'utf8');
 const editor=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
 const member=fs.readFileSync(path.join(__dirname,'../member/app.js'),'utf8');
 const monthly=fs.readFileSync(path.join(__dirname,'../member/monthly-tier-benefits.js'),'utf8');
 const style=fs.readFileSync(path.join(__dirname,'../platform/platform.css'),'utf8');
 assert.match(html,/data-grant-tier-enabled/);
 assert.doesNotMatch(html,/data-grant-tier=/);
 for(const key of ['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit'])
  assert.match(html,new RegExp('data-grant-limit="'+key+'"'));
 assert.match(editor,/syncGrantDetailAvailability/);
 assert.match(style,/grant-entitlement-grid/);
 assert.match(style,/max-width:680px/);
 assert.match(member,/els.memberTier.hidden=!tierEnabled/);
 assert.match(member,/els.membershipProgress.hidden=!tierEnabled/);
 assert.match(member,/:'platinum'/);
 assert.match(monthly,/config\?\.membershipTierEnabled !== false/);
});
test('AC-TIER-002: backend keeps tier restriction when on and allows all ranks when off',async()=>{
 const fs=require('node:fs');
 const src=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/tier-visibility.ts'),'utf8');
 assert.match(src,/if \(!tierEnabled\) return \{visible:true,tierEligible:true,locked:false/);
 assert.match(src,/if \(!tierEnabled\) return true/);
 const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261202001000_membership_tier_server_eligibility.sql'),'utf8');
 assert.match(sql,/CREATE OR REPLACE FUNCTION %1\$I.tier_allows/);
 assert.match(sql,/membershipTierEnabled/);
 assert.match(sql,/install_tenant_tier_toggle/);
});

test('AC-TIER-003: tier-off stops visibility editor, protects backend saves, and bypasses booking and LINE rank filters',()=>{
 const fs=require('node:fs');
 const admin=fs.readFileSync(path.join(__dirname,'../admin/app.js'),'utf8');
 const panel=fs.readFileSync(path.join(__dirname,'../admin/ticket-visibility.js'),'utf8');
 const api=fs.readFileSync(path.join(__dirname,'../supabase/functions/api/index.ts'),'utf8');
 const activity=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/activity-eligibility.ts'),'utf8');
 const booking=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-benefits.ts'),'utf8');
 const notice=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-line-notifications/benefits.ts'),'utf8');
 assert.match(admin,/admin:membership-tier-feature-changed/);
 assert.match(admin,/node\.classList\.toggle\('hidden',!enabled\)/);
 assert.match(admin,/access\.classList\.toggle\('hidden', !isEvent \|\| !tierEnabled\)/);
 assert.match(admin,/access\.hidden = !isEvent \|\| !tierEnabled/);
 assert.match(admin,/const tierSummary = state\.entitlements\?\.membershipTierEnabled === false/);
 assert.match(panel,/section\.hidden = !enabled/);
 assert.match(panel,/if \(!tierEnabled\) \{ status\.textContent = ''; return; \}/);
 assert.match(panel,/button\.disabled = !enabled/);
 assert.match(api,/MEMBERSHIP_TIER_DISABLED/);
 assert.match(activity,/tierEligible\(tiers, tier, tierEnabled\)/);
 assert.match(activity,/tierEligible\(event\.allowed_tier_keys, tier, tierEnabled\)/);
 assert.match(booking,/businessEntitlements\?\.membershipTierEnabled !== false/);
 assert.match(booking,/isEligibleTierActivity\(item, tier, today, member\.birthday, undefined, undefined, true, tierEnabled\)/);
 assert.match(booking,/Boolean\(offer\.claimId\)/);
 assert.match(booking,/if \(!tierEnabled\) return 'platinum'/);
 assert.match(notice,/return !tierEnabled \|\| allowedTierKeys/);
 const latest=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/latest-available-offers.ts'),'utf8');
 assert.match(latest,/!tiersEnabled \|\| includeTierPreview \|\| allowed.includes\(tierKey\)/);
 assert.match(latest,/if \(!tiersEnabled\) return false/);
 assert.match(notice,/isEligibleTierActivity\(item, currentTier, today, member\.birthday, sourceEventById, claimCounts, false, tierEnabled\)/);
});

test('AC-TIER-005: merchant can skip rank thresholds, card styles and privileges without modifying historical settings',()=>{
 const fs=require('node:fs'), root=require('node:path').join(__dirname,'..');
 const admin=fs.readFileSync(require('node:path').join(root,'admin/app.js'),'utf8');
 const api=fs.readFileSync(require('node:path').join(root,'supabase/functions/api/index.ts'),'utf8');
 const booking=fs.readFileSync(require('node:path').join(root,'supabase/functions/booking-api/index.ts'),'utf8');
 for(const token of ["memberTierSettingsTab","memberTierSettingsPanel","tierTab.disabled=!enabled","tierPanel.hidden=!enabled","els.saveTierSettingsButton.disabled=!enabled"])
  assert.ok(admin.includes(token));
 assert.match(admin,/if \(state\.entitlements\?\.membershipTierEnabled === false\) return;/);
 assert.match(api,/if \(action === "admin\.member-tiers\.save"\) \{\s*if \(businessContext\(\)\?\.entitlements\?\.membershipTierEnabled === false\)/);
 assert.match(booking,/if \(businessContext\(\)\?\.entitlements\?\.membershipTierEnabled === false \|\| !member\?\.id\) return \{\};/);
});

test('AC-TIER-006: SQL privilege toggle covers existing, future and cross-tenant checks',()=>{
 const fs=require('node:fs'),p=require('node:path');
 const sql=fs.readFileSync(p.join(__dirname,'../supabase/migrations/20261202020000_membership_tier_privilege_toggle.sql'),'utf8');
 assert.match(sql,/CREATE OR REPLACE FUNCTION platform_private\.install_tenant_tier_privilege_toggle/);
 assert.match(sql,/member_tiers_enabled\(\)/);
 assert.match(sql,/member_booking_tier_privileges\(p_member_id uuid\)/);
 assert.match(sql,/v_settings\.min_advance_days/);
 assert.match(sql,/v_settings\.max_advance_days/);
 assert.match(sql,/WHEN \(%1\$I\.member_tiers_enabled\(\)\)/);
 assert.match(sql,/award_booking_tier_activity_bonus/);
 assert.match(sql,/enforce_tier_ticket_selection_limit/);
 assert.match(sql,/PERFORM platform_private\.install_tenant_tier_privilege_toggle\(s\)/);
 const workflow=fs.readFileSync(p.join(__dirname,'../../.github/workflows/test-memberwebsocket-dev.yml'),'utf8');
 assert.match(workflow,/merchant-tier-privilege-toggle\.cjs/);
});

test('AC-ENT-004: original frontdesk revocation and independent login remain intact',()=>{
 const fs=require('node:fs');
 const code=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261201224000_platform_tenant_feature_entitlements.sql'),'utf8');
 const server=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/business-runtime.ts'),'utf8');
 assert.match(code,/v_revoked/);
 assert.match(code,/access_revoked_before=clock_timestamp\(\)/);
 assert.match(code,/FRONTDESK_FEATURE_DISABLED/);
 assert.match(code,/pg_advisory_xact_lock/);
 assert.match(code,/PLATFORM_ADMIN_REQUIRED/);
 assert.match(code,/p_expected_version/);
 assert.match(server,/adminIdentityOnly/);
 assert.match(server,/if\(key==='businessEntitlements'\)return c.entitlements/);
});

test('AC-ENT-005: SQL uses serialized quota checks for each merchant and immutable historical items',()=>{
 const fs=require('node:fs');
 const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261201225000_platform_tenant_quota_enforcement.sql'),'utf8');
 for(const table of ['point_cards','event_tickets','calendar_items','booking_technicians','ticket_templates','point_tickets'])
   assert.match(sql,new RegExp('\\b'+table+'\\b'));
 for(const field of ['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit','pointLotteryEnabled'])
   assert.match(sql,new RegExp('\\b'+field+'\\b'));
 assert.match(sql,/BEFORE INSERT OR UPDATE/);
 assert.match(sql,/pg_advisory_xact_lock/);
 assert.match(sql,/FOR SHARE/);
 assert.match(sql,/source_event_ticket_id IS NULL/);
 assert.match(sql,/PLATFORM_QUOTA_EXCEEDED/);
 assert.match(sql,/current_tier_key/);
 assert.match(sql,/platform_private.tier_entitled/);
 assert.match(sql,/platform_private.install_tenant_entitlements\(s\)/);
});

test('AC-EVENT-TYPE-001: only optional activity ticket kinds can be disabled explicitly',async()=>{
 const {DEFAULT_ENTITLEMENTS,normalizeEntitlements}=await shared('platform-entitlements.mjs');
 const defaults=structuredClone(DEFAULT_ENTITLEMENTS);
 assert.deepEqual(normalizeEntitlements(defaults),defaults,'legacy payload must omit, not clear, the new switch');
 assert.deepEqual(normalizeEntitlements({...defaults,disabledEventTicketTypes:[]}).disabledEventTicketTypes,[]);
 const restricted=normalizeEntitlements({...defaults,disabledEventTicketTypes:['birthday','referral','lottery','membership_join','fixed']});
 assert.deepEqual(restricted.disabledEventTicketTypes,['lottery','referral','membership_join','fixed','birthday']);
 assert.equal(restricted.pointLotteryEnabled,true,'activity lottery is independent from point-card lottery');
 for(const invalid of [null,{},'referral',['coupon'],['unknown'],['fixed','fixed'],[false]])
  assert.throws(()=>normalizeEntitlements({...defaults,disabledEventTicketTypes:invalid}),e=>e.code==='INVALID_ENTITLEMENTS');
});

test('AC-IDLE-FLP-ADMIN-IDENTITY: actual admin activity credential path needs only verified LINE identity, not optional Messaging secret',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),{stripTypeScriptTypes}=require('node:module');
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/business-runtime.ts'),'utf8');
 const start=source.indexOf('async function credentials('),end=source.indexOf('// Server-only entry',start);
 const policyStart=source.indexOf('    const adminIdentityOnly='),policyEnd=source.indexOf('   await credentials(c,requestModule',policyStart);
 assert.ok(start>=0&&end>start&&policyStart>=0&&policyEnd>policyStart);
 const actualCredentials=stripTypeScriptTypes(source.slice(start,end));
 const actualPolicy=source.slice(policyStart,policyEnd);let secretReads=0;
 const run=(name,action)=>vm.runInNewContext(`(async()=>{${actualCredentials}\n${actualPolicy}\nawait credentials({credentials_configured:true,line_config:{},status:'active',features:{}},undefined,identityOnly);return identityOnly;})()`,{
  name,action,sessionSurface:{test:()=>false},merchantOnboarding:()=>({configurationComplete:false}),control:()=>({rpc:async()=>{secretReads++;return{error:{message:'Messaging unavailable'}};}})
 });
 assert.equal(await run('api','admin.session.status'),true);assert.equal(secretReads,0);
 await assert.rejects(run('api','admin.booking.settings.save'),/BUSINESS_CREDENTIALS_UNAVAILABLE/);assert.equal(secretReads,1);
 await assert.rejects(run('booking-admin-api','admin.session.status'),/BUSINESS_CREDENTIALS_UNAVAILABLE/);assert.equal(secretReads,2);
});
