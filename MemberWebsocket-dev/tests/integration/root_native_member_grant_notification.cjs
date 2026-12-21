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
