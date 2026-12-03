const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./business-platform-fixture.cjs');

const owner = 'U' + '2'.repeat(32), manager = 'U' + '4'.repeat(32);
const channel = '2099999001';
const issued = () => new Date(Date.now()+1000).toISOString();
const migration = path.resolve(__dirname,'../../supabase/migrations/20261203100000_backend_admin_grants.sql');
const args = (actor, tenant, ch = channel) => [actor,tenant.id,ch,issued()];
test('AC-002/003/005/006/007/009 backend grants are per merchant, verified channel and person', async t => {
  const h = await fixture();
  t.after(()=>h.db.close());
  const rpc = async (name, values, role='service_role') => h.db.transaction(async tx=>{
    assert.ok(['service_role','authenticated','anon'].includes(role));
    await tx.exec('set local role '+role);
    return (await tx.query('select public.'+name+'('+values.map((_,i)=>'$'+(i+1)).join(',')+') result', values)).rows[0].result;
  });
  const configure = tenant => h.db.query("update platform_private.tenants set line_config=line_config||jsonb_build_object('adminChannelId',$2::text,'adminLiffId',$2::text||'-admin') where id=$1",[tenant.id,channel]);
  const existing = await h.approve(owner,'legacy-shop'); await configure(existing);
  const oldNotice = await rpc('platform_merchant_admin_access_request',[manager,existing.id,'舊通知管理員']);
  assert.equal(oldNotice.status,'pending');
  await h.db.exec(fs.readFileSync(migration,'utf8'));
  const b = await h.approve(owner,'shop-b'); await configure(b);
  const c = await h.approve(owner,'shop-c'); await configure(c);
  const access = (actor,shop,keys=[],stamp=issued(),ch=channel) => rpc('platform_backend_admin_authorize',[actor,shop.id,ch,stamp,keys]);
  assert.equal((await access(owner,existing,['booking'])).booking,true);
  await assert.rejects(access(manager,existing,[]),/BUSINESS_FORBIDDEN/);
  await assert.rejects(access(owner,b,[]),/BUSINESS_FORBIDDEN/);
  const request = (shop, resubmit=false,ch=channel) => rpc('platform_backend_admin_request',[...args(manager,shop,ch),'已驗證名稱',resubmit]);
  await assert.rejects(request(b,false,'2099999002'),/BUSINESS_FORBIDDEN/);
  const first = await request(b);
  assert.equal(first.status,'pending'); assert.deepEqual(first.permissions,{});
  assert.deepEqual(await request(b),first);
  assert.notEqual((await request(c)).id,first.id);
  const review = (item,decision,perms,reason='',requestId=crypto.randomUUID(),actor=h.root) => rpc('platform_backend_admin_review',[actor,item.id,item.version,decision,perms,reason,requestId]);
  await assert.rejects(review(first,'approved',{booking:true},'',crypto.randomUUID(),owner),/PLATFORM_ROOT_REQUIRED/);
  await assert.rejects(review(first,'approved',{platform:true}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(review(first,'approved',{frontdesk:true}),/PLATFORM_FEATURE_DISABLED/);
  await assert.rejects(review(first,'rejected',{},''),/PLATFORM_INVALID_INPUT/);
  const rejected = await review(first,'rejected',{},'資料不完整');
  assert.equal((await request(b)).status,'rejected');
  const retry = await request(b,true); assert.equal(retry.version,rejected.version+1);
  const key = crypto.randomUUID(), approved = await review(retry,'approved',{booking:true},'',key);
  assert.deepEqual(await review(retry,'approved',{booking:true},'',key),approved);
  await assert.rejects(review(retry,'approved',{membership:true},'',key),/PLATFORM_REQUEST_CONFLICT/);
  await assert.rejects(review(retry,'approved',{booking:true}),/PLATFORM_CONFLICT/);
  assert.equal((await access(manager,b,['booking'])).booking,true);
  await assert.rejects(access(manager,b,['line_settings']),/PLATFORM_FEATURE_DISABLED/);
  await assert.rejects(access(manager,c,[]),/BUSINESS_FORBIDDEN/);
  const second = await review(approved,'approved',{membership:true});
  await assert.rejects(access(manager,b,['membership'],new Date(Date.now()-60000).toISOString()),/TENANT_REAUTH_REQUIRED/);
  await assert.rejects(access(manager,b,['booking']),/PLATFORM_FEATURE_DISABLED/);
  const stopped = await review(second,'suspended',{},'停止授權');
  assert.deepEqual(await request(b,true),stopped);
  await assert.rejects(access(manager,b,[]),/BUSINESS_FORBIDDEN/);
  assert.equal((await h.db.query('select backend_admin_started_at is not null as started from platform_private.tenants where id=$1',[b.id])).rows[0].started,true);
  await assert.rejects(rpc('platform_backend_admin_list',[manager]),/PLATFORM_ROOT_REQUIRED/);
  assert.equal((await rpc('platform_backend_admin_list',[h.root])).find(row=>row.id===first.id).business,'shop-b');
  for (const role of ['anon','authenticated']) {
    await assert.rejects(rpc('platform_backend_admin_list',[h.root],role),/permission denied/);
  }
});

test('AC-001/003/004/006 applicant config ends at first approval and atomic channel switch audits actual authorized actor', async t => {
  const h = await fixture(); t.after(()=>h.db.close());
  await h.db.exec(fs.readFileSync(migration,'utf8'));
  for (const suffix of ['_merchant_runtime_transaction_guard.sql','_merchant_runtime_public_hook_guard.sql']) {
    const file=fs.readdirSync(path.dirname(migration)).find(x=>x.endsWith(suffix));
    await h.db.exec(fs.readFileSync(path.join(path.dirname(migration),file),'utf8'));
  }
  const controls = path.join(path.dirname(migration),'20261203101000_backend_admin_transactions.sql');
  if (fs.existsSync(controls)) await h.db.exec(fs.readFileSync(controls,'utf8'));
  const shop = await h.approve(owner,'channel-store');
  const one = async (tx,name,v)=>(await tx.query('select public.'+name+'('+v.map((_,i)=>'$'+(i+1)).join(',')+') result',v)).rows[0].result;
  const rpc = (name,v) => one(h.db,name,v);
  const verified = (actor,channel,action,initial=false)=>({'x-platform-backend-actor':actor,
    'x-platform-backend-tenant':shop.id,'x-platform-backend-channel':channel,'x-platform-backend-issued-at':issued(),
    'x-platform-backend-action':action,'x-platform-backend-account':String(initial)});
  const scoped = (headers,name,values)=>h.db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify(headers)]);
    await tx.query('select public.platform_business_pre_request()');
    return one(tx,name,values);
  });
  const account = verified(owner,'2010791619','initial_settings',true);
  const save = (who,old,version,next,initial=false)=>{const ctx=verified(who,old,'initial_settings',initial);
    return scoped(ctx,'platform_save_shared_login_with_admin_notice',[who,shop.id,ctx['x-platform-backend-issued-at'],
      version,crypto.randomUUID(),'b'.repeat(64),next,next+'-admin','2010791619','disabled',null,null]);};
  const first = await save(owner,'2010791619',shop.version,channel,true);
  const request = actor=>rpc('platform_backend_admin_request',[...args(actor,shop),'測試',false]);
  const approve = (g,p)=>rpc('platform_backend_admin_review',[h.root,g.id,g.version,'approved',p,'',crypto.randomUUID()]);
  await approve(await request(manager),{line_settings:true,notifications:true});
  await assert.rejects(save(owner,'2010791619',first.version,'2099999004',true),/BUSINESS_FORBIDDEN/);
  await assert.rejects(scoped(account,'platform_my_admin_line_assignment',[owner,shop.id,account['x-platform-backend-issued-at']]),/BUSINESS_FORBIDDEN/);
  const changed = await save(manager,channel,first.version,'2099999004');
  assert.equal(changed.line_config.adminChannelId,'2099999004');
  assert.equal(changed.owner_line_user_id,owner);
  assert.equal(changed.updated_by,manager);
  await assert.rejects(rpc('platform_backend_admin_authorize',[...args(manager,shop),[]]),/BUSINESS_FORBIDDEN/);
  const fresh = await rpc('platform_backend_admin_request',[...args(manager,shop,'2099999004'),'測試',false]);
  assert.equal(fresh.status,'pending');
  const audit = (await h.db.query("select actor from platform_private.audit_events where action='MERCHANT_SHARED_LOGIN_UPDATED' and tenant_id=$1 order by created_at",[shop.id])).rows;
  assert.deepEqual(audit.map(x=>x.actor),[owner,manager]);
});

test('AC-002/003/005 API verifies configured LINE audience and only the root reviews a recipient', async t=>{
  const h=await fixture();t.after(()=>h.db.close());
  await h.db.exec(fs.readFileSync(migration,'utf8'));
  for(const f of ['20261025011205_merchant_runtime_transaction_guard.sql','20261025013038_merchant_runtime_public_hook_guard.sql','20261203101000_backend_admin_transactions.sql'])
    await h.db.exec(fs.readFileSync(path.join(path.dirname(migration),f),'utf8'));
  const shop=await h.approve(owner,'verified-shop');
  await h.db.query("update platform_private.tenants set line_config=jsonb_build_object('adminChannelId',$2::text,'adminLiffId',$2::text||'-admin') where id=$1",[shop.id,channel]);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const observed=[];
  const db={rpc:h.rpc,withBackendHeaders(headers){return {rpc:async(name,params={})=>{
    try { return {data:await h.db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify(headers)]);
      await tx.query('select public.platform_business_pre_request()');
      const args=Object.entries(params);
      return (await tx.query('select public.'+name+'('+args.map(([k],i)=>k+'=>$'+(i+1)).join(',')+') result',args.map(([,v])=>v))).rows[0].result;
    }),error:null}; }catch(error){return {error,data:null};}
  }};}};
  const handler=createPlatformHandler({db,allowedOrigins:h.allowedOrigins,trustedAdminChannelId:async()=>'2010791619',
    verifyApplicantIdentity:async(token,trusted)=>{observed.push(trusted);return {lineUserId:manager,issuedAtMs:Date.now(),displayName:'已驗證甲'};},
    verifyIdentity:async token=>({lineUserId:token==='root'?h.root:owner,issuedAtMs:Date.now(),displayName:'平台身分'})});
  const token='a.'+Buffer.from(JSON.stringify({aud:channel})).toString('base64url')+'.x';
  const call=async(body,id=token)=>{const resp=await handler(new Request('https://backend.test',{method:'POST',body:JSON.stringify({...body,idToken:id})}));return [resp.status,await resp.json()];};
  const action='platform.backend-admin.request', review='platform.backend-admin.review';
  assert.equal((await call({action}))[0],400);
  const [status,body]=await call({action,business:shop.slug,lineUserId:owner,permissions:{line_settings:true},channel:'2098888888'});
  assert.equal(status,200,JSON.stringify(body));assert.equal(observed.at(-1),channel);
  const g=body.data;assert.equal(g.lineUserId,manager);assert.equal(g.displayName,'已驗證甲');assert.deepEqual(g.permissions,{});
  const bootstrap=()=>call({action:'platform.application.bootstrap',business:shop.slug});
  assert.equal((await bootstrap())[0],403);
  const args={action:review,grantId:g.id,expectedVersion:g.version,decision:'approved',permissions:{booking:true},reason:'',requestId:crypto.randomUUID()};
  assert.equal((await call(args))[0],403);assert.equal((await call(args,'root'))[0],200);
  const list=await call({action:'platform.backend-admin.list'},'root');assert.equal(list[0],200);assert.equal(list[1].data.admins[0].id,g.id);
  assert.ok(list[1].data.permissions.notifications);
  const [ok,workspace]=await bootstrap();assert.equal(ok,200,JSON.stringify(workspace));
  assert.deepEqual(workspace.data.backendPermissions,{booking:true});assert.equal(workspace.data.backendBootstrap,false);
  assert.equal((await call({action:'platform.assigned-liff.get',business:shop.slug}))[0],403);
});
