const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/_shared/portal-idle-policy.mjs');
test('AC-IDLE-FLP-001: empty policy preserves existing role defaults; root is always exempt',async()=>{
 const {normalizePortalIdlePolicy,resolvePortalIdleMinutes}=await load();
 const empty=normalizePortalIdlePolicy({member:null,technician:null,admin:null,frontdesk:null,sharedFrontdesk:null});
 assert.deepEqual(empty,{member:null,technician:null,admin:null,frontdesk:null,sharedFrontdesk:null});
 for(const [role,minutes] of Object.entries({member:15,frontdesk:30,sharedFrontdesk:30,technician:null,admin:null,root:null}))assert.equal(resolvePortalIdleMinutes(empty,role),minutes);
 assert.equal(resolvePortalIdleMinutes({admin:1},'root'),null);
});
test('AC-IDLE-FLP-002: root-only setting input must contain exact five nullable roles; wrong types and root are rejected',async()=>{
 const {normalizePortalIdlePolicy,resolvePortalIdleMinutes}=await load();
 const input={member:10,technician:20,admin:45,frontdesk:7,sharedFrontdesk:12};
 assert.deepEqual(normalizePortalIdlePolicy(input),input);
 for(const bad of [0,-1,1.5,'10',NaN,Infinity,2147483648,true,{},[]]) assert.throws(()=>normalizePortalIdlePolicy({...input,member:bad}),/分鐘/);
 assert.throws(()=>normalizePortalIdlePolicy({...input,root:30}),/設定/);
 const omitted={...input};delete omitted.admin;assert.throws(()=>normalizePortalIdlePolicy(omitted),/設定/);
 assert.throws(()=>resolvePortalIdleMinutes(input,'unknown'),/角色/);
});
test('AC-IDLE-FLP-003: gateway binds verified scope, refuses missing configured marker, and never upgrades background checks',async()=>{
 const {verifyPortalIdle}=await import('../supabase/functions/_shared/portal-idle-session.mjs');const calls=[];
 const base={rpc:async(name,args)=>{calls.push({name,args});return true;},tenantId:'merchant-test',role:'technician',identity:{lineUserId:'U'+'1'.repeat(32)},channel:'2010791619',configuredMinutes:10};
 await assert.rejects(verifyPortalIdle(base),e=>e.code==='PORTAL_IDLE_REQUIRED');
 await verifyPortalIdle({...base,configuredMinutes:null});assert.equal(calls.length,0);
 const input={key:'a'.repeat(64),operation:'begin'};
 await assert.rejects(verifyPortalIdle({...base,input}),e=>e.code==='PORTAL_IDLE_INVALID');
 await verifyPortalIdle({...base,input,bootstrap:true});assert.equal(calls[0].args.p_operation,'begin');assert.equal(calls[0].args.p_role,'technician');assert.equal(calls[0].args.p_tenant_id,base.tenantId);assert.notEqual(calls[0].args.p_key_hash,input.key);
 await verifyPortalIdle({...base,input:{...input,operation:'touch'},backgroundOnly:true});assert.equal(calls.at(-1).args.p_operation,'check');
 await assert.rejects(verifyPortalIdle({...base,input:{...input,operation:'touch'}}),e=>e.code==='PORTAL_IDLE_INVALID');
 await verifyPortalIdle({...base,input:{...input,operation:'touch'},activityEndpoint:true});assert.equal(calls.at(-1).args.p_operation,'touch');
 await assert.rejects(verifyPortalIdle({...base,input:{...input,operation:'check'},rpc:async()=>false}),e=>e.code==='PORTAL_IDLE_EXPIRED');
 await assert.rejects(verifyPortalIdle({...base,role:'root',input:{...input,operation:'check'}}),e=>e.code==='PORTAL_IDLE_INVALID');
});

test('AC-IDLE-FLP-IDENTITY-002: gateway reports verified same-scope actor mismatch only for a fresh ordinary begin',async()=>{
 const {verifyPortalIdle}=await import('../supabase/functions/_shared/portal-idle-session.mjs');let mismatch=true;const calls=[];
 const rpc=async(name,args)=>{calls.push({name,args});return name==='platform_portal_idle_identity_changed'?mismatch:false;};
 const base={rpc,tenantId:'merchant-test',role:'member',identity:{lineUserId:'U'+'1'.repeat(32)},channel:'2010791619',configuredMinutes:3,input:{key:'a'.repeat(64),operation:'begin'},bootstrap:true};
 await assert.rejects(verifyPortalIdle(base),e=>e.code==='IDLE_IDENTITY_CHANGED'&&e.status===409);
 assert.deepEqual(calls.map(c=>c.name),['platform_portal_idle_session','platform_portal_idle_identity_changed']);
 assert.equal(calls[1].args.p_actor,base.identity.lineUserId);assert.equal(calls[1].args.p_tenant_id,base.tenantId);assert.equal(calls[1].args.p_channel,base.channel);
 calls.length=0;await assert.rejects(verifyPortalIdle({...base,role:'admin'}),e=>e.code==='IDLE_IDENTITY_CHANGED');
 calls.length=0;await assert.rejects(verifyPortalIdle({...base,role:'technician'}),e=>e.code==='IDLE_IDENTITY_CHANGED');
 calls.length=0;await assert.rejects(verifyPortalIdle({...base,input:{...base.input,operation:'check'}}),e=>e.code==='PORTAL_IDLE_EXPIRED');assert.equal(calls.length,1);
 calls.length=0;await assert.rejects(verifyPortalIdle({...base,role:'frontdesk'}),e=>e.code==='PORTAL_IDLE_EXPIRED');assert.equal(calls.length,1);
 mismatch=false;await assert.rejects(verifyPortalIdle(base),e=>e.code==='PORTAL_IDLE_EXPIRED');
});
