const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');

test('native grant notice proof is selected-tenant, preset-bound and issued at most once across both awards',async()=>{
 const h=await require('./fixtures/booking-event-setup.cjs')({fullPlatform:true});
 const {db,t,s,q,root,owner,m,memberLine,svc}=h;
 try{
  const other=await h.approve(owner,'notice-other-tenant');
  for(const file of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
    '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261212145000_root_native_member_manual_grant.sql','20261212171000_root_native_service_item_grants.sql',
    '20261221040000_root_native_member_grant_notification.sql'])
   await db.exec(migration(file).split('-- Use the established narrow root summary')[0]);
  const hash='a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions
    (session_hash,actor,issued_at,tenant_id,surface,expires_at)
    values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);
  await q(`insert into S.grant_message_presets(preset_id,title,message,status,created_by,updated_by)
   values('PRESET-A','可用','通知甲','active',$1,$1),('PRESET-B','停用','不應送出','archived',$1,$1)`,[owner]);
  await db.query(`insert into ${other.runtime_schema}.grant_message_presets(preset_id,title,message,status,created_by,updated_by)
   values('OTHER-ONLY','其他商家','不得外流','active',$1,$1)`,[owner]);
  const rpc=(f,args,role='service_role')=>db.transaction(async tx=>{
    assert.ok(['service_role','authenticated'].includes(role));
    await tx.exec('set local role '+role);
    return (await tx.query(`select public.${f}(${args.map((_,i)=>'$'+(i+1)).join(',')}) r`,args)).rows[0].r;
  });
  const catalogMigration=path.resolve(__dirname,'../../supabase/migrations/20261224100000_service_grant_catalog_categories.sql');
  // The actual prior catalog is the RED baseline; the migration must preserve
  // existing and future merchants, scope, and the original award calculations.
  await q("insert into S.booking_service_types(name,sort_order)values('後排分類',90),('先排分類',0)");
  const catalogRows=(await q(`insert into S.booking_services(title,service_type,duration_minutes,price_amount,is_active,counts_toward_membership,requires_companion_service,created_by)
    values('先排高價','先排分類',60,1300,true,true,false,$1),('先排低價','先排分類',40,800,true,true,false,$1),
    ('後排有效','後排分類',20,450,true,true,false,$1),('停用不得出現','先排分類',40,100,false,true,false,$1) returning id,title`,[owner]));
  await db.query(`insert into ${other.runtime_schema}.booking_service_types(name,sort_order)values('他店分類',0)`);
  await db.exec(fs.readFileSync(catalogMigration,'utf8'));
  const ordinaryCatalog=(await q('select S.admin_service_grant_catalog($1) result',[owner]))[0].result;
  const nativeCatalog=await rpc('platform_root_native_service_grant_catalog',[t.slug,hash]);
  assert.deepEqual(nativeCatalog,ordinaryCatalog);
  assert.ok(Array.isArray(nativeCatalog.serviceTypes),'catalog must include actual merchant category setting order');
  assert.ok(nativeCatalog.serviceTypes.indexOf('先排分類')<nativeCatalog.serviceTypes.indexOf('後排分類'));
  assert.ok(!nativeCatalog.serviceTypes.includes('他店分類'));
  const list=new Map(nativeCatalog.services.map(item=>[item.title,item]));
  for(const [title,amount] of [['先排高價',1300],['先排低價',800],['後排有效',450]])assert.equal(list.get(title).priceAmount,amount);
  assert.equal(nativeCatalog.services.find(item=>item.serviceId==='00000000-0000-4000-8000-000000000010').serviceType,null);assert.equal(list.has('停用不得出現'),false);
  assert.deepEqual(list.get('先排高價').serviceId,catalogRows.find(row=>row.title==='先排高價').id);
  await assert.rejects(q('select S.admin_service_grant_catalog($1)',[memberLine]),/ADMIN_REQUIRED/);
  assert.deepEqual((await db.query("select has_function_privilege('anon',$1,'execute') anon,has_function_privilege('authenticated',$1,'execute') member,has_function_privilege('service_role',$1,'execute') server",[s+'.admin_service_grant_catalog(text)'])).rows[0],{anon:false,member:false,server:true});
  await assert.rejects(rpc('platform_root_native_service_grant_catalog',[other.slug,hash]),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(rpc('platform_root_native_service_grant_catalog',[t.slug,hash],'authenticated'),/permission denied/);
  const future=await h.approve(owner,'grant-catalog-new');
  await db.query(`insert into ${future.runtime_schema}.booking_service_types(name,sort_order)values('新店分類',0)`);
  const futureCatalog=(await db.query(`select ${future.runtime_schema}.admin_service_grant_catalog($1) result`,[owner])).rows[0].result;
  assert.ok(futureCatalog.serviceTypes.includes('新店分類'));
  assert.ok(!futureCatalog.serviceTypes.includes('先排分類'));
  const call=({key=crypto.randomUUID(),preset='PRESET-A',slug=t.slug,member=memberLine,minutes=40,legacy=false,role}={})=>
    rpc('platform_root_native_member_manual_grant',[slug,hash,member,key,null,minutes,...(legacy?[]:[preset])],role);
  const total=async()=> (await q('select coalesce(sum(minutes),0)::int n from S.service_time_entries where member_id=$1',[m]))[0].n;
  await assert.rejects(call({role:'authenticated'}),/permission denied/);
  await assert.rejects(call({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(call({preset:'OTHER-ONLY'}),/MESSAGE_PRESET_NOT_AVAILABLE/);
  await assert.rejects(call({preset:'PRESET-B'}),/MESSAGE_PRESET_NOT_AVAILABLE/);
  assert.equal(await total(),0);
  const key=crypto.randomUUID();
  const award=await call({key});
  assert.deepEqual(award,{applied:true,notificationProof:{memberId:m,lineUserId:memberLine,requestId:key,
    points:[],serviceMinutes:40,presetMessage:'通知甲'}});
  await q("update S.grant_message_presets set status='archived' where preset_id='PRESET-A'");
  assert.deepEqual(await call({key}),{applied:false,alreadyApplied:true});
  await assert.rejects(call({key,preset:null}),/PLATFORM_REQUEST_CONFLICT/);
  await assert.rejects(call({key,minutes:41}),/PLATFORM_REQUEST_CONFLICT/);
  await assert.rejects(call({key,member:'U'+'e'.repeat(32)}),/PLATFORM_REQUEST_CONFLICT/);
  assert.equal(await total(),40);
  const oldKey=crypto.randomUUID();
  assert.deepEqual(await call({key:oldKey,legacy:true}),{applied:true});
  assert.deepEqual(await call({key:oldKey,preset:null}),{applied:false,alreadyApplied:true});
  await assert.rejects(call({key:oldKey}),/PLATFORM_REQUEST_CONFLICT/);
  assert.equal(await total(),80);
  const testMember=(await q(`insert into S.members(line_user_id,member_code,status,membership_status,is_test_account)
    values($1,'QA-NOTICE-ONLY','active','active',true) returning line_user_id`,['U'+'8'.repeat(32)]))[0].line_user_id;
  await assert.rejects(call({member:testMember,preset:null}),/PLATFORM_MEMBER_NOT_FOUND/);
  await q("update S.grant_message_presets set status='active' where preset_id='PRESET-A'");
  const type=(await q("select id from S.booking_service_types where name='QA'"))[0].id;
  const card=(await q(`insert into S.point_cards(card_id,title,status,created_by,updated_by)
    values('NOTICE-POINT-CARD','測試集點','active',$1,$1) returning id`,[owner]))[0].id;
  await q("insert into S.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) values($1,$2,30)",[type,card]);
  const items=[{serviceId:svc,quantity:2}];
  const preview=await rpc('platform_root_native_service_grant_preview',[t.slug,hash,memberLine,JSON.stringify(items)]);
  const serviceKey=crypto.randomUUID();
  const service=async(preset,expected=preview)=>rpc('platform_root_native_service_grant_add',
    [t.slug,hash,memberLine,serviceKey,JSON.stringify(items),JSON.stringify(expected),preset]);
  await assert.rejects(service('PRESET-B'),/MESSAGE_PRESET_NOT_AVAILABLE/);
  await assert.rejects(service('PRESET-A',{...preview,serviceMinutes:45}),/SERVICE_GRANT_PREVIEW_STALE/);
  assert.equal(await total(),80);
  const granted=await service('PRESET-A');
  assert.deepEqual(granted.notificationProof,{memberId:m,lineUserId:memberLine,requestId:serviceKey,
    points:[{cardId:'NOTICE-POINT-CARD',cardTitle:'測試集點',amount:2}],serviceMinutes:60,presetMessage:'通知甲'});
  assert.equal((await service('PRESET-A')).notificationProof,undefined);
  await assert.rejects(service(null),/PLATFORM_REQUEST_CONFLICT/);
  assert.equal(await total(),140);
  assert.deepEqual(await q("select distinct actor_role,actor_line_user_id from S.audit_logs where action='admin.member-grants.add'"),
    [{actor_role:'platform-root',actor_line_user_id:root}]);
  const persisted=JSON.stringify((await q('select result from platform_private.requests where request_id in ($1,$2)',[key,serviceKey])));
  assert.ok(!persisted.includes('notificationProof')&&!persisted.includes('通知甲'));
 }finally{await db.close();}
});
