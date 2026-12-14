const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setup,features}=require('./fixtures/merchant-applications.cjs');
const migration='20261211092000_merchant_owner_operation_grants.sql';
const get='platform_root_merchant_owner_permissions';
const save='platform_root_save_merchant_owner_permissions';

async function isolated(){
 const h=await setup();
 try{
  await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',migration),'utf8'));
  await h.qualify(h.owner||'U'+'2'.repeat(32));
  const owner='U'+'2'.repeat(32),other='U'+'3'.repeat(32);
  await h.qualify(other);
  const open=features(['membership','points','booking']);
  const a=(await h.review(await h.submit(owner,'owner-actions-a','Owner scope A'),'approved',open)).tenant;
  const b=(await h.review(await h.submit(owner,'owner-actions-b','Owner scope B'),'approved',open)).tenant;
  const root='U'+'1'.repeat(32);
  return {...h,owner,other,root,a,b,open};
 }catch(error){await h.db.close();throw error;}
}

test('Owner permissions are per merchant, versioned and leave the venue and owner identity unchanged',async()=>{
 const h=await isolated();
 try{
  assert.deepEqual(await h.call(get,[h.root,h.a.id]),{
   tenantId:h.a.id,ownerLineUserId:h.owner,version:0,featureGrants:null,actionGrants:null,
   tenantFeatures:h.a.features,
  });
  const apply=(actor,tenant,target,version,modules,actions,role)=>
   h.call(save,[actor,tenant,target,version,modules,actions],role);
  await assert.rejects(h.call(get,[h.owner,h.a.id]),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(apply(h.owner,h.a.id,h.owner,0,{membership:true},[]),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(apply(h.root,h.a.id,h.other,0,{membership:true},[]),/PLATFORM_CONFLICT/);
  await assert.rejects(apply(h.root,h.a.id,h.owner,0,{membership:true},[],'authenticated'),/permission denied/);
  await assert.rejects(h.call(get,[h.root,h.a.id],'anon'),/permission denied/);
  const changed=await apply(h.root,h.a.id,h.owner,0,{membership:true},[
   'membership.member-status','membership.records-scoped',
  ]);
  assert.deepEqual(changed.actionGrants,['membership.member-status','membership.records-scoped']);
  assert.deepEqual(changed.featureGrants,{membership:true});
  assert.equal(changed.version,1);
  assert.equal(changed.ownerLineUserId,h.owner);
  await assert.rejects(apply(h.root,h.a.id,h.owner,0,{membership:true},null),/PLATFORM_CONFLICT/);
  assert.equal((await h.call(get,[h.root,h.b.id])).version,0);
  assert.deepEqual((await h.db.query(`select features,owner_line_user_id,version from platform_private.tenants where id=$1`,[h.a.id])).rows[0],{
    features:h.a.features,owner_line_user_id:h.owner,version:h.a.version,
  });
  const restored=await apply(h.root,h.a.id,h.owner,1,null,null);
  assert.equal(restored.version,2);
  assert.equal(restored.featureGrants,null);
  assert.equal(restored.actionGrants,null);
  const changes=(await h.db.query(`select count(*)::int as n from platform_private.audit_events
   where tenant_id=$1 and actor=$2 and action='MERCHANT_OWNER_PERMISSIONS_UPDATED'`,[h.a.id,h.root])).rows[0].n;
  assert.equal(changes,2);
 }finally{await h.db.close();}
});

test('A root cannot grant modules or operations outside the approved shop and explicit feature scope',async()=>{
 const h=await isolated();
 try{
  const set=(mods,ops)=>h.call(save,[h.root,h.a.id,h.owner,0,mods,ops]);
  await assert.rejects(set({membership:true,events:true},[]),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set({membership:true,points:false},[]),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set({},[]),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set({membership:true},['points.grant']),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set({membership:true},['membership.member-status','membership.member-status']),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set({membership:true},['membership.platform-root']),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(set(null,['membership.member-status']),/PLATFORM_INVALID_ENTITLEMENTS/);
  const saved=await set({membership:true},[]);
  assert.deepEqual(saved.actionGrants,[]);
  assert.equal(saved.version,1);
  await h.db.query("update platform_private.tenants set features=features||'{\"membership\":false}'::jsonb where id=$1",[h.a.id]);
  const latest=await h.call(get,[h.root,h.a.id]);
  assert.equal(latest.tenantFeatures.membership,false);
  assert.deepEqual(latest.featureGrants,{membership:true},'saved intent and merchant activation are separate');
 }finally{await h.db.close();}
});

test('Root HTTP permission endpoints use the authenticated actor and explicitly version both grant modes',async()=>{
 const merchantHttp=require('./fixtures/merchant-http.cjs');
 const h=await merchantHttp.setup();
 try{
  await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',migration),'utf8'));
  await h.qualify(h.owner);
  const a=(await h.review(await h.submit(h.owner,'owner-actions-api','Owner scope API'),'approved',features(['membership','points']))).tenant;
  const read={action:'platform.root.merchant-owner-permissions.get',tenantId:a.id};
  const write={action:'platform.root.merchant-owner-permissions.save',tenantId:a.id,targetLineUserId:h.owner,
   expectedVersion:0,featureGrants:{membership:true},actionGrants:['membership.member-status']};
  assert.equal((await h.platformCall(read,'manager')).status,403);
  assert.equal((await h.platformCall(write,'manager')).status,403);
  assert.equal(h.rpcCalls.filter(x=>x.name===get||x.name===save).length,0);
  const legacy=await h.platformCall(read,'root');
  assert.equal(legacy.status,200,JSON.stringify(legacy.body));
  assert.equal(legacy.body.data.grants.version,0);
  assert.equal(legacy.body.data.grants.featureGrants,null);
  assert.equal((await h.platformCall({...write,actionGrants:undefined},'root')).status,400);
  assert.equal((await h.platformCall({...write,actionGrants:['points.grant']},'root')).status,400);
  const changed=await h.platformCall({...write,actor:h.other},'root');
  assert.equal(changed.status,200,JSON.stringify(changed.body));
  assert.deepEqual(changed.body.data.grants.actionGrants,['membership.member-status']);
  assert.equal(h.rpcCalls.find(x=>x.name===save).p.p_actor,h.root);
  assert.equal((await h.platformCall(write,'root')).status,409);
 }finally{await h.db.close();}
});

test('Configured owner revisions are only server context and fence existing tenant reads and writes',async()=>{
 const h=await require('./fixtures/merchant-http.cjs').setup();
 try{
  const dir=path.resolve(__dirname,'../../supabase/migrations');
  const install=name=>h.db.exec(fs.readFileSync(path.join(dir,name),'utf8'));
  await install('20261128211251_business_routing_nonblocking_metadata.sql');
  await install('20261205162700_merchant_operator_action_grants.sql');
  await install(migration);
  await install('20261211092100_merchant_owner_runtime_scope.sql');
  await h.qualify(h.owner);
  const t=(await h.review(await h.submit(h.owner,'owner-runtime-a','Owner runtime A'),'approved',features(['membership','points']))).tenant;
  const context=()=>h.call('platform_business_context_v2',[h.owner,t.slug]);
  const row=(await h.db.query('select runtime_schema from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal((await context()).owner_admin_permissions,null);
  const at=new Date().toISOString();
  const headers={'x-platform-admin-actor':h.owner,'x-platform-admin-tenant':t.id,
    'x-platform-admin-issued-at':at,'content-profile':row.runtime_schema};
  const assertDbContext=async(extra={},readonly=false)=>{
   await h.db.exec('set role service_role; begin '+(readonly?'read only':'read write'));
   try{return await h.db.query('select platform_private.require_runtime_admin_request($1)',[{...headers,...extra}]);}
   finally{await h.db.exec('rollback; reset role');}
  };
  await assert.doesNotReject(assertDbContext());
  await assert.doesNotReject(assertDbContext({},true));
  assert.equal(await h.call('platform_recheck_owner_admin_revision',[h.owner,t.id,at,null]),true);
  await h.call(save,[h.root,t.id,h.owner,0,{membership:true},['membership.member-status']]);
  assert.deepEqual((await context()).owner_admin_permissions,{
   version:1,featureGrants:{membership:true},actionGrants:['membership.member-status'],
  });
  assert.equal((await context()).features.points,true);
  for(const readonly of [false,true]){
   await assert.rejects(assertDbContext({},readonly),/BUSINESS_ADMIN_REQUIRED/);
   await assert.doesNotReject(assertDbContext({'x-platform-admin-grant-version':'1'},readonly));
  }
  assert.equal(await h.call('platform_recheck_owner_admin_revision',[h.owner,t.id,at,null]),false);
  assert.equal(await h.call('platform_recheck_owner_admin_revision',[h.owner,t.id,at,1]),true);
  await assert.rejects(h.call('platform_recheck_owner_admin_revision',[h.other,t.id,at,1]),/MERCHANT_QUALIFICATION_REQUIRED|PLATFORM_(TENANT_NOT_FOUND|QUALIFICATION_REQUIRED)/);
  await assert.rejects(h.call('platform_business_context_v2',[null,t.slug],'authenticated'),/permission denied/);
  const publicRead=await h.platformCall({action:'platform.business.public',business:t.slug},'manager');
  assert.equal(publicRead.status,200,JSON.stringify(publicRead.body));
  assert.equal(publicRead.body.data.features.points,true);
  assert.doesNotMatch(JSON.stringify(publicRead.body),/owner_admin_permissions|member-status|featureGrants/);
  await h.call(save,[h.root,t.id,h.owner,1,null,null]);
  await assert.rejects(assertDbContext({'x-platform-admin-grant-version':'1'}),/BUSINESS_ADMIN_REQUIRED/);
  await assert.doesNotReject(assertDbContext({'x-platform-admin-grant-version':'2'}));
 }finally{await h.db.close();}
});

test('Owner central frontdesk and booking transactions honor personal permissions before their existing writes',async()=>{
 const h=await require('./fixtures/merchant-http.cjs').setup();
 try{
  const dir=path.resolve(__dirname,'../../supabase/migrations');
  const sql=name=>fs.readFileSync(path.join(dir,name),'utf8');
  await h.db.exec(sql('20261205162700_merchant_operator_action_grants.sql'));
  await h.db.exec(sql('20261204123000_frontdesk_operator_settings_access.sql').split('-- Preserve deployed frontdesk')[0]);
  await h.db.exec(sql('20261205162800_merchant_operator_action_platform_rpc.sql').split('do $patch$')[0]);
  await h.db.exec(sql('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
  await h.db.exec(sql(migration));
  await h.db.exec(sql('20261211094600_merchant_owner_central_permissions.sql'));
  await h.qualify(h.owner);
  const t=(await h.review(await h.submit(h.owner,'owner-central-a','Owner central A'),'approved',features(['membership','booking']))).tenant;
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const at=new Date().toISOString(), auth=()=>h.call('platform_frontdesk_settings_access',[h.owner,t.id,at]);
  const permission=async key=>{
   await h.db.exec('set role service_role');
   try{return await h.db.query('select platform_private.require_operator_action($1,$2,$3,$4)',[h.owner,t.id,at,key]);}
   finally{await h.db.exec('reset role');}
  };
  const set=(version,modules,actions)=>h.call(save,[h.root,t.id,h.owner,version,modules,actions]);
  const confirm=()=>h.call('platform_admin_confirm_booking',[t.id,h.owner,at,crypto.randomUUID(),at,null]);
  assert.equal(await auth(),true);
  await assert.doesNotReject(permission('booking.roster'));
  await set(0,{membership:true},['membership.member-status']);
  await assert.rejects(auth(),/BUSINESS_FORBIDDEN/);
  await assert.rejects(permission('booking.roster'),/BUSINESS_FORBIDDEN/);
  await assert.rejects(confirm(),/BUSINESS_FORBIDDEN/);
  await set(1,{booking:true,frontdesk:true},['booking.technician-review','booking.customer']);
  assert.equal(await auth(),true);
  await assert.rejects(permission('frontdesk.manage'),/BUSINESS_FORBIDDEN/);
  await assert.doesNotReject(permission('booking.technician-review'));
  await assert.rejects(permission('booking.roster'),/BUSINESS_FORBIDDEN/);
  await assert.rejects(permission('booking.review'),/BUSINESS_FORBIDDEN/);
  await assert.rejects(confirm(),/BOOKING_NOT_FOUND/,'the customer grant reaches only this confirmation transaction');
  await set(2,{booking:true,frontdesk:true},['booking.roster','frontdesk.manage']);
  await assert.doesNotReject(permission('booking.technician-review'));
  await assert.doesNotReject(permission('frontdesk.manage'));
  await assert.rejects(confirm(),/BUSINESS_FORBIDDEN/);
  await set(3,null,null);
  assert.equal(await auth(),true);
  await assert.doesNotReject(permission('frontdesk.manage'));
 }finally{await h.db.close();}
});

// Independent merchant name coverage uses the established CI lane.
{
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {setup,features} = require('./fixtures/merchant-http.cjs');

async function fixture() {
  const h = await setup();
  try {
    await h.qualify(h.owner);
    await h.qualify(h.other);
    const a = (await h.review(await h.submit(h.owner,'rename-scope-a','原商家甲'),'approved',features(['membership']))).tenant;
    const b = (await h.review(await h.submit(h.other,'rename-scope-b','原商家乙'),'approved',features(['booking']))).tenant;
    return {...h,a,b};
  } catch(error) {
    await h.db.close();
    throw error;
  }
}
const live = async (h,id) => (await h.db.query('select to_jsonb(t) as tenant from platform_private.tenants t where id=$1',[id])).rows[0].tenant;
const metadata = ({name,version,updated_at,updated_by,...stable}) => stable;

test('AC-MERCHANT-NAME-001: root renames only the selected merchant, even with unrelated modules disabled',async () => {
  const h = await fixture();
  try {
    const beforeA = await live(h,h.a.id), beforeB = await live(h,h.b.id);
    const payload = {action:'platform.root.merchant-name.save',tenantId:h.a.id,
      expectedVersion:beforeA.version,requestId:randomUUID(),name:'  晨光工作室  '};
    const first = await h.platformCall(payload,'root');
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.equal(first.body.data.tenant.name,'晨光工作室');
    assert.equal(first.body.data.tenant.slug,h.a.slug);
    const after = await live(h,h.a.id);
    assert.equal(after.name,'晨光工作室');
    assert.equal(after.version,beforeA.version+1);
    assert.deepEqual(metadata(after),metadata(beforeA));
    assert.deepEqual(await live(h,h.b.id),beforeB);
    const repeat = await h.platformCall(payload,'root');
    assert.equal(repeat.status,200);
    assert.deepEqual(await live(h,h.a.id),after);
    assert.equal((await h.platformCall({...payload,requestId:randomUUID(),name:'不應覆寫'},'root')).status,409);
    assert.equal((await h.platformCall({...payload,requestId:randomUUID(),slug:'forged-slug'},'root')).status,400);
    assert.deepEqual(await live(h,h.a.id),after);
  } finally { await h.db.close(); }
});

test('AC-MERCHANT-NAME-002: approved owner can rename own merchant, not another merchant or use root action',async () => {
  const h = await fixture();
  try {
    const beforeA = await live(h,h.a.id), beforeB = await live(h,h.b.id);
    const payload = {action:'platform.merchant-name.save',business:h.a.slug,
      expectedVersion:beforeA.version,requestId:randomUUID(),name:'商家甲新名稱'};
    assert.equal((await h.platformCall({...payload,action:'platform.root.merchant-name.save',tenantId:h.a.id},'manager')).status,403);
    assert.equal((await h.platformCall({...payload,business:h.b.slug},'manager')).status,403);
    assert.equal((await h.platformCall({...payload,tenantId:h.b.id},'manager')).status,400);
    const result = await h.platformCall(payload,'manager');
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal(result.body.data.tenant.name,'商家甲新名稱');
    assert.deepEqual(metadata(await live(h,h.a.id)),metadata(beforeA));
    assert.deepEqual(await live(h,h.b.id),beforeB);
  } finally { await h.db.close(); }
});

test('AC-MERCHANT-NAME-003: explicit merchant-specific rename grant is independent and immediately revocable',async () => {
  const h = await fixture();
  try {
    await h.db.query(`insert into platform_private.merchant_admin_grants
      (tenant_id,login_line_user_id,role,state,feature_grants) values($1,$2,'operator_admin','active','{"membership":true}')`,[h.a.id,h.other]);
    const base=(await live(h,h.a.id)).version;
    const read=() => h.platformCall({action:'platform.merchant-name.get',business:h.a.slug},'other');
    const rename=(version=base) => h.platformCall({action:'platform.merchant-name.save',business:h.a.slug,
      expectedVersion:version,requestId:randomUUID(),name:'已授權名稱'},'other');
    const grant={action:'platform.root.merchant-settings.save',tenantId:h.a.id,targetLineUserId:h.other,
      accessVersion:1,expectedVersion:0,memberLineSettings:false,clientPageTitle:false};
    assert.equal((await rename()).status,403);
    assert.equal((await read()).body.data.canRename,false);
    const allowed=await h.platformCall({...grant,merchantName:true},'root');
    assert.equal(allowed.status,200,JSON.stringify(allowed.body));
    assert.equal(allowed.body.data.grants.merchantName,true);
    assert.equal(allowed.body.data.grants.clientPageTitle,false);
    assert.equal(allowed.body.data.grants.memberLineSettings,false);
    assert.equal((await read()).body.data.canRename,true);
    const projected=await h.platformCall({action:'platform.root.merchant-settings.list',tenantId:h.a.id},'root');
    assert.equal(projected.status,200,JSON.stringify(projected.body));
    assert.equal(projected.body.data.administrators.find(row=>row.lineUserId===h.other).grants.merchantName,true);
    assert.equal((await rename()).status,200);
    const legacy=await h.platformCall({...grant,expectedVersion:1},'root');
    assert.equal(legacy.status,200,JSON.stringify(legacy.body));
    assert.equal((await read()).body.data.canRename,true);
    const revoked=await h.platformCall({...grant,expectedVersion:2,merchantName:false},'root');
    assert.equal(revoked.status,200,JSON.stringify(revoked.body));
    assert.equal(revoked.body.data.grants.merchantName,false);
    assert.equal((await rename(base+1)).status,403);
    assert.equal((await live(h,h.b.id)).name,'原商家乙');
  } finally { await h.db.close(); }
});
}

test('Technician detail grants round-trip independently and transactions preserve unrelated roster data',async()=>{
 const h=await require('./fixtures/merchant-http.cjs').setup();
 try{
  const sql=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const grantMigration=sql('20261210142116_individual_operator_listed_permissions.sql');
  const rootAnchor=grantMigration.indexOf(' -- The private implementation');
  await h.db.exec(sql('20261205162700_merchant_operator_action_grants.sql'));
  await h.db.exec(sql('20261204123000_frontdesk_operator_settings_access.sql').split('-- Preserve deployed frontdesk')[0]);
  await h.db.exec(sql('20261205162800_merchant_operator_action_platform_rpc.sql').split('do $patch$')[0]);
  await h.db.exec(sql('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
  await h.db.exec(sql(migration));
  await h.db.exec(sql('20261211094600_merchant_owner_central_permissions.sql'));
  await h.db.exec(grantMigration.slice(0,rootAnchor)+'END $migration$;');
  await h.db.exec(sql('20261214121500_technician_profile_service_grants.sql'));
  await h.qualify(h.owner);
  const t=(await h.review(await h.submit(h.owner,'scoped-technician-test','Scoped technician test'),'approved',features(['booking','membership']))).tenant;
  const {runtime_schema:s}=(await h.db.query('select runtime_schema from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.match(s,/^business_[a-f0-9]{32}$/);
  const ids={tech:crypto.randomUUID(),service:crypto.randomUUID()};
  const at=new Date().toISOString(), before='2020-10-04T00:00:00.000Z';
  await h.db.exec(`alter table ${s}.booking_technicians add column if not exists gender text default 'unspecified',
    add column if not exists allowed_service_ids uuid[],add column if not exists removed_at timestamptz;
   alter table ${s}.booking_services add column if not exists deleted_at timestamptz;`);
  await h.db.query(`insert into ${s}.booking_technicians(id,name,sort_order,is_active,updated_at) values($1,'QA staff',1,true,$2)`,[ids.tech,before]);
  await h.db.exec(`insert into ${s}.booking_service_types(name) values('QA Detail')`);
  await h.db.query(`insert into ${s}.booking_services(id,title,duration_minutes,is_active,service_type,created_by) values($1,'QA local service',60,true,'QA Detail',$2)`,[ids.service,h.owner]);
  const set=(version,keys)=>h.call(save,[h.root,t.id,h.owner,version,{booking:true},keys]);
  const body=(expected,fields)=>({technicianId:ids.tech,requestId:crypto.randomUUID(),expectedUpdatedAt:expected,...fields});
  const write=(kind,payload)=>h.call('platform_admin_patch_technician',[h.owner,t.id,at,kind,payload]);
  const otherShop=(await h.review(await h.submit(h.owner,'second-technician-scope','Second technician scope'),'approved',features(['booking','membership']))).tenant;
  const {runtime_schema:otherSchema}=(await h.db.query('select runtime_schema from platform_private.tenants where id=$1',[otherShop.id])).rows[0];
  assert.match(otherSchema,/^business_[a-f0-9]{32}$/);
  await h.db.exec(`alter table ${otherSchema}.booking_technicians add column if not exists gender text default 'unspecified',
   add column if not exists allowed_service_ids uuid[];`);
  await h.db.exec(sql('20261205154000_required_technician_gender.sql'));
  await assert.doesNotReject(set(0,['booking.technician-services']));
  await assert.rejects(write('services',body(before,{serviceIds:[ids.service]})),/TECHNICIAN_GENDER_REQUIRED_FOR_SERVICES/);
  await assert.rejects(write('profile',body(before,{name:'QA forbidden',gender:'female',sortOrder:1})),/BUSINESS_FORBIDDEN/);
  const legacy=(await h.db.query(`select gender,allowed_service_ids from ${s}.booking_technicians where id=$1`,[ids.tech])).rows[0];
  assert.deepEqual(legacy,{gender:'unspecified',allowed_service_ids:null});
  await assert.doesNotReject(set(1,['booking.technician-profile']));
  await assert.rejects(write('profile',body(before,{name:'QA incomplete',gender:'unspecified',sortOrder:1})),/INVALID_TECHNICIAN_GENDER/);
  const profile=body(before,{name:'QA changed profile',gender:'female',sortOrder:6});
  const result=await write('profile',profile);
  assert.deepEqual(await write('profile',profile),result);
  assert.equal(result.technician.allowedServiceIds,null);
  assert.equal(result.technician.isActive,true);
  await assert.rejects(write('services',body(result.technician.updatedAt,{serviceIds:[ids.service]})),/BUSINESS_FORBIDDEN/);
  await assert.doesNotReject(set(2,['booking.technician-services']));
  await assert.rejects(write('profile',profile),/BUSINESS_FORBIDDEN/);
  const next=await write('services',body(result.technician.updatedAt,{serviceIds:[ids.service]}));
  assert.deepEqual(next.technician.allowedServiceIds,[ids.service]);
  assert.equal(next.technician.name,profile.name);
  assert.equal(next.technician.gender,profile.gender);
  assert.equal(next.technician.sortOrder,profile.sortOrder);
  assert.equal(next.technician.isActive,true);
  await assert.rejects(write('services',body(result.technician.updatedAt,{serviceIds:[ids.service]})),/PLATFORM_CONFLICT/);
  const coAdmin='U'+'8'.repeat(32);
  await h.db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,display_name,role,state,feature_grants)
    values($1,$2,'QA delegated','operator_admin','pending','{}')`,[t.id,coAdmin]);
  const approve=(version,grants)=>h.call('platform_root_review_merchant_operator',[h.root,t.id,coAdmin,version,'active',
    {booking:true,_actionGrants:grants}]);
  await approve(1,['booking.technician-profile']);
  const coWrite=(kind,payload)=>h.call('platform_admin_patch_technician',
   [coAdmin,t.id,new Date(Date.now()+1000).toISOString(),kind,payload]);
  const delegated=await coWrite('profile',body(next.technician.updatedAt,{name:'QA delegated edit',gender:'male',sortOrder:8}));
  assert.equal(delegated.technician.name,'QA delegated edit');
  assert.deepEqual(delegated.technician.allowedServiceIds,[ids.service]);
  await assert.rejects(coWrite('services',body(delegated.technician.updatedAt,{serviceIds:[ids.service]})),/BUSINESS_FORBIDDEN/);
  await approve(2,[]);
  await assert.rejects(coWrite('profile',body(delegated.technician.updatedAt,{name:'QA revoked',gender:'male',sortOrder:0})),/BUSINESS_FORBIDDEN/);
  await assert.rejects(h.call('platform_admin_patch_technician',[coAdmin,otherShop.id,at,'services',
    body(delegated.technician.updatedAt,{serviceIds:[ids.service]})]),/BUSINESS_FORBIDDEN/);
  await h.db.query("update platform_private.tenants set features=features||'{\"technician\":false}'::jsonb where id=$1",[t.id]);
  await assert.rejects(set(3,['booking.technician-services']),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(approve(3,['booking.technician-profile']),/PLATFORM_INVALID_ENTITLEMENTS/);
  await assert.rejects(write('services',body(delegated.technician.updatedAt,{serviceIds:[ids.service]})),/TECHNICIAN_UNAVAILABLE/);


 }finally{await h.db.close();}
});
