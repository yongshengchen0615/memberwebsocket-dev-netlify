// AC952-R02: disposable, synthetic, no real device, secrets or outbound effects.
// Use the shipping relay migrations, not the retired scan worker. The native
// message identity and sent characters are a *separate simulated receipt*.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const setup=require('../MemberWebsocket-dev/tests/integration/fixtures/booking-event-setup.cjs');
const {fixture,line}=require('./952-synthetic-batch.cjs');
const sql=name=>readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',name+'.sql'),'utf8');

async function install(db){
  await db.exec(`create schema if not exists net;
    create table net.calls(body jsonb);
    create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
    returns bigint language sql as $$ insert into net.calls values($2);select 1::bigint $$;`);
  for(const suffix of [
    '17201700_mobilerun_booking_relay_queue',
    '18001500_mobilerun_cancel_request_snapshot',
    '18030128_mobilerun_destination_routes',
    '18085800_mobilerun_contact_authorization',
    '19000500_mobilerun_multishop_event_scope',
    '19001000_mobilerun_shared_device',
    '19001500_mobilerun_shared_dispatch',
    '19002000_mobilerun_multishop_payload',
    '19002500_mobilerun_connect_shared_worker',
    '19003000_mobilerun_shop_activation',
    '19003500_mobilerun_queue_cleanup',
    '19004000_mobilerun_shop_status',
    '19004500_mobilerun_self_serve_activation',
    '19071000_mobilerun_legacy_contact_confirmation',
    '19083630_mobilerun_save_and_enable_route',
    '19103200_mobilerun_contact_failure_reason',
    '19113200_mobilerun_recent_room_queue',
    '20003000_mobilerun_relay_queue_wait_observation',
    '22073300_mobilerun_explicit_route_switch',
    '22074000_mobilerun_merchant_forwarding_quota',
    '22084303_mobilerun_cancelled_live_guard',
    '22105300_mobilerun_cancel_per_delivered_room',
    '22114000_mobilerun_quota_delta',
    '24090100_mobilerun_booking_reply_reference'
  ])await db.exec(sql('202612'+suffix));
  for(const [file,marker] of [
    ['20261213001500_root_native_booking_confirmation','-- Keep the production owner'],
    ['20261224091000_mobilerun_reply_confirmation','-- Only the leased']
  ]){
    const source=sql(file);
    assert.ok(source.indexOf(marker)>0);
    await db.exec(source.slice(0,source.indexOf(marker)));
  }
}

test('AC952-R02-01: real relay receipt joins the private native proof, rechecks grants, and confirms atomically',async t=>{
  const options=await disposable();
  t.after(()=>options.db.close());
  const h=await setup({...options,fullPlatform:true});
  const {db,q,s,root}=h,tenant=h.t.id;
  const one=async(text,args=[])=>(await db.query(text,args)).rows[0]?.v;
  await install(db);
  const room='合成驗證房';
  await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,array[$3::text]) v',[root,tenant,room]);
  const booking=await h.make();
  // This baseline fixture has no booking-request audit generator. Use the
  // original enqueue entry point, with synthetic booking contact and facts.
  const version=(await q("update S.bookings set contact_surname='測',contact_phone='0900000000' where id=$1 returning updated_at::text",[booking]))[0].updated_at;
  assert.equal(await one("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created','{}',false) v",[tenant,booking,version]),true);
  const worker=(action,lease=null,job=null,value=null)=>one('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[tenant,action,lease,job,value]);
  const lease=await worker('acquire');
  assert.ok(lease);
  assert.equal(await worker('resume',lease),true);
  assert.equal(await worker('reconcile',lease,null,'ready'),true);
  const job=await worker('claim',lease);
  assert.equal(job?.bookingId,booking);
  assert.equal(job.destination,room);
  const payload=await one('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant,lease,job.id]);
  assert.ok(payload?.replyReference);
  assert.notEqual(payload.replyReference,booking);
  assert.equal(await one('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[tenant,lease,job.id,room]),true);
  const task='synthetic-'+crypto.randomUUID();
  assert.equal(await worker('record_task',lease,job.id,task),true);
  assert.equal(await one("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
  assert.equal(await one('select count(*)::int v from net.calls'),0);
  const {resolveSyntheticDelivery,recordSyntheticLateEvidence}=await import('./952-delivery-check.mjs');
  const {displayCode}=await import('./952-dual-shot-prototype.mjs');
  // Only the synthetic sender decides what it printed. Historical rows do
  // not have these fields and the resolver is forbidden to infer them.
  const code=displayCode(payload.replyReference);
  const {entries}=fixture(1,{1:{tenantId:tenant,roomKey:'synthetic-native-room',sentCode:code}});
  const {pair}=entries[0],op=pair.operation;
  let storageClock=0;
  async function bindCapture(pair,leaseId){
    for(const item of [pair.operation,pair.first,pair.nativeJump,pair.second])item.leaseId=leaseId;
    pair.first.withdrawn=false;
    pair.first.capturedAt=Number(await one('select ceil(extract(epoch from clock_timestamp())*1000)::bigint::text v'));
    pair.nativeJump.performedAt=pair.first.capturedAt+1;
    pair.second.capturedAt=pair.first.capturedAt+2;
    // Advance the synthetic store clock to the last observed frame.
    storageClock=pair.second.capturedAt;
  }
  await bindCapture(pair,lease);
  entries[0].vision.reply.text='已幫您登記';
  // Pair the operation with the same PG private crops used by the review UI.
  // The masked hashes are produced by storage, not supplied by the model.
  const {privateReviewStore}=await import('./952-private-store.mjs');
  const {saveSyntheticPair}=await import('./952-redacted-sample.mjs');
  const store=await privateReviewStore({db,now:()=>Math.max(Date.now(),storageClock),retentionMs:300_000,
    access:async()=>({...op,role:'collector',active:true,enabled:true})});
  await saveSyntheticPair(store,entries[0]);
  assert.equal(await store.read({actor:'collector',tenantId:tenant,operationId:op.id}),null);
  assert.ok(!JSON.stringify(entries).includes('raster'));
  await db.exec(`
    create schema synthetic_952;
    revoke all on schema synthetic_952 from public,anon,authenticated,service_role;
    create table synthetic_952.dispatch_receipts(
      job_id uuid primary key, tenant_id uuid not null, booking_id uuid not null, booking_version timestamptz not null,
      destination_id uuid not null, route_epoch uuid not null, provider_task_id text not null unique,
      device_id text not null, native_room text not null, original_key text not null, reply_reference uuid not null,
      sent_code text, verified boolean not null default false, unique(native_room,original_key));
    create table synthetic_952.captures(
      operation_id text primary key, observations jsonb not null, tenant_id uuid not null,
      destination_id uuid not null, route_epoch uuid not null, native_room text not null, original_key text not null,
      device_id text not null, lease_id text not null, granted_at timestamptz not null, grant_expires_at timestamptz not null,
      authorization_version text not null, verified boolean not null default false,
      captured_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null);
    create table synthetic_952.consumed(
      operation_id text primary key, tenant_id uuid not null, booking_id uuid not null,
      digests text[] not null, delivery_id uuid not null, original_version timestamptz not null,
      confirmed_version timestamptz not null default now(), binding text not null, reply_digest text not null,
      unique(tenant_id,booking_id));
    create table synthetic_952.late_evidence(
      operation_id text primary key, first_operation_id text not null references synthetic_952.consumed(operation_id),
      reply_digest text not null unique, digests text[] not null);
    revoke all on all tables in schema synthetic_952 from public,anon,authenticated,service_role;`);
  const inspect=(candidate=null)=>resolveSyntheticDelivery(db,op.id,candidate);
  async function insertCapture(observations){
    const {operation:scope,second}=observations[0].pair;
    const result=await db.query(`insert into synthetic_952.captures(operation_id,observations,tenant_id,destination_id,route_epoch,
      native_room,original_key,device_id,lease_id,granted_at,grant_expires_at,authorization_version,verified,expires_at)
      select $1,$2::jsonb,g.tenant_id,g.destination_id,g.route_epoch,$3,$4,$5,$6,g.granted_at,g.expires_at,$7,true,clock_timestamp()+interval '5 minutes'
      from platform_private.mobilerun_contact_grants g where tenant_id=$8`,
      [scope.id,observations,scope.roomKey,second.nativeOriginalKey,scope.deviceId,scope.leaseId,scope.authorizationVersion,tenant]);
    assert.equal(result.rowCount,1);
  }
  await insertCapture(entries);
  assert.equal(await inspect(),null,'sent alone cannot establish the native key or displayed format');
  await db.query(`insert into synthetic_952.dispatch_receipts
    select id,tenant_id,booking_id,booking_version,destination_id,route_epoch,$1,$2,$3,$4,$5,$6,true
    from platform_private.mobilerun_booking_relay_jobs where id=$7`,
    [task,op.deviceId,op.roomKey,pair.second.nativeOriginalKey,payload.replyReference,code,job.id]);
  const expected=await inspect();
  assert.equal(expected?.bookingId,booking);
  assert.equal(expected.deliveryId,job.id);
  assert.equal(expected.expectedVersion,version);
  assert.equal(expected.tenantId,tenant);
  assert.equal(await inspect({...expected,deliveryId:crypto.randomUUID()}),null);

  // Inject each fault inside a separate rollback-only transaction. Even with
  // a previously accepted candidate the final writer must reject it.
  const scenario=async fn=>{
    const undo=Error('synthetic rollback');
    await assert.rejects(db.transaction(async tx=>{
      const verify=(candidate=expected)=>resolveSyntheticDelivery({name:db.name,transaction:cb=>cb(tx)},op.id,candidate);
      await fn(tx,verify);
      throw undo;
    }),error=>{if(error!==undo)throw error;return true;});
  };
  await t.test('AC952-HISTORY five unique sent event mappings without runtime records, two also cancelled',async()=>{
    // Simulate retention of relay history after the runtime rows are gone.
    // Use the actual reference trigger and original event table, not payloads.
    await scenario(async(tx,verify)=>{
      const refs=[];
      for(let i=0;i<5;i++){
        const missing=crypto.randomUUID();
        for(const kind of i===1||i===2?['created','cancelled']:['created']){
          const event=await tx.query('insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,$3) returning reply_reference',[tenant,missing,kind]);
          if(kind==='created')refs.push(event.rows[0].reply_reference);
          await tx.query(`insert into platform_private.mobilerun_booking_relay_jobs
            select (jsonb_populate_record(null::platform_private.mobilerun_booking_relay_jobs,
             to_jsonb(j)||jsonb_build_object('id',gen_random_uuid(),'booking_id',$2::uuid,'event_kind',$3::text,
               'provider_task_id',$4::text))).*
            from platform_private.mobilerun_booking_relay_jobs j where j.id=$1`,[job.id,missing,kind,'history-'+kind+'-'+i]);
        }
      }
      assert.equal(new Set(refs).size,5);
      const rows=(await tx.query(`select e.reply_reference,j.booking_id,b.id as current_id,
          exists(select 1 from platform_private.mobilerun_booking_relay_jobs c
            where c.tenant_id=j.tenant_id and c.booking_id=j.booking_id and c.event_kind='cancelled' and c.status='sent') cancelled
        from platform_private.mobilerun_dispatch_events e
        join platform_private.mobilerun_booking_relay_jobs j using(tenant_id,booking_id,event_kind)
        left join ${s}.bookings b on b.id=e.booking_id
        where e.reply_reference in (select jsonb_array_elements_text($1::jsonb)::uuid) and e.tenant_id=$2 and e.event_kind='created'
          and j.status='sent' and j.chat_name=$3 and j.provider_task_id is not null`,[refs,tenant,room])).rows;
      assert.equal(rows.length,5);assert.equal(rows.filter(r=>r.cancelled).length,2);
      assert.equal(rows.filter(r=>r.current_id!=null).length,0);
      for(const row of rows){
        // Even attach a synthetic independent receipt to the absent booking.
        await tx.query(`update synthetic_952.dispatch_receipts r set
          job_id=j.id, booking_id=j.booking_id, provider_task_id=j.provider_task_id,
          reply_reference=$1,sent_code=$1::uuid::text
          from platform_private.mobilerun_booking_relay_jobs j
          where j.booking_id=$2 and j.event_kind='created'`,[row.reply_reference,row.booking_id]);
        assert.equal(await verify(null),null);
        assert.equal(await verify({...expected,bookingId:row.booking_id}),null);
      }
      const keys=rows.map(r=>r.booking_id);
      assert.equal((await tx.query(`select id from ${s}.bookings where id in (select jsonb_array_elements_text($1::jsonb)::uuid)`,[keys])).rowCount,0);
      assert.equal((await tx.query(`select booking_id from ${s}.notice_outbox where booking_id in (select jsonb_array_elements_text($1::jsonb)::uuid)`,[keys])).rowCount,0);
      assert.equal((await tx.query('select 1 from synthetic_952.consumed')).rowCount,0);
    });
  });
  await t.test('privileged grant and relay truth are rechecked after classification',async()=>{
    for(const mutation of [
      "update isolated_952.review set identity='substituted'",
      'delete from isolated_952.review',
      "update isolated_952.review set first_image=second_image",
      "update isolated_952.review set receipts='{}'::jsonb",
      "update isolated_952.review set room='different-room'",
      "update isolated_952.review set missing='second',first_image=null,second_image=null",
      "update isolated_952.review set captured=captured-301000,expires=expires-301000",
      'delete from synthetic_952.dispatch_receipts',
      'update synthetic_952.dispatch_receipts set sent_code=null',
      'update synthetic_952.dispatch_receipts set verified=false',
      "update synthetic_952.dispatch_receipts set provider_task_id='unrelated'",
      "update synthetic_952.dispatch_receipts set native_room='different-room'",
      "update synthetic_952.dispatch_receipts set original_key='different-original'",
      'update synthetic_952.dispatch_receipts set tenant_id=gen_random_uuid()',
      'update synthetic_952.dispatch_receipts set reply_reference=gen_random_uuid()',
      'update synthetic_952.captures set verified=false',
      "update synthetic_952.captures set expires_at=now()-interval '1 second'",
      'update platform_private.mobilerun_booking_relay_lanes set enabled=false',
      'update platform_private.mobilerun_destination_bindings set active=false',
      'update platform_private.mobilerun_route_modes set epoch=gen_random_uuid()',
      'delete from platform_private.mobilerun_contact_grants',
      "update platform_private.mobilerun_contact_grants set expires_at=now()+interval '1 day'",
      "update platform_private.mobilerun_booking_relay_jobs set status='review',failure_reason='uncertain'",
      'update platform_private.mobilerun_booking_relay_jobs set provider_task_id=null',
      'update platform_private.mobilerun_booking_relay_jobs set acceptance_only=true,destination_id=null,route_mode=null,chat_name=null,route_epoch=null',
      "update platform_private.mobilerun_booking_relay_jobs set booking_version=now()",
      "insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) select tenant_id,booking_id,'cancelled' from platform_private.mobilerun_dispatch_events",
      `update ${s}.bookings set updated_at=now()`,
      `update ${s}.bookings set cancellation_requested_at=now(),cancellation_source_status=status,cancellation_requested_by='U'||repeat('3',32)`
    ])await scenario(async(tx,verify)=>{
      await tx.query(mutation);
      assert.equal(await verify(),null,mutation);
    });
  });
  await t.test('model result, screenshot and operation mismatches cannot claim a verified receipt',async()=>{
    for(const mutate of [
      e=>e[0].pair.nativeJump.eventId='other-tap',
      e=>e[0].pair.nativeJump.usedSearch=true,
      e=>e[0].pair.second.receipt=null,
      e=>e[0].pair.second.receipt.id='different-private-ack',
      e=>e[0].pair.first.incoming=false,
      e=>e[0].pair.first.deviceId='other',
      e=>e[0].vision.reply.text='還沒確定',
      e=>e[0].vision.second.referenceLine=line(payload.replyReference),
      e=>e.push(structuredClone(e[0]))
    ])await scenario(async(tx,verify)=>{
      const altered=structuredClone(entries);
      mutate(altered);
      await tx.query('update synthetic_952.captures set observations=$1',[altered]);
      assert.equal(await verify(),null);
    });
  });
  await t.test('another operation cannot reuse an already consumed image digest',async()=>{
    for(const field of ['first','second'])await scenario(async(tx,verify)=>{
      await tx.query(`insert into synthetic_952.consumed(operation_id,tenant_id,booking_id,digests,delivery_id,
        original_version,confirmed_version,binding,reply_digest)
        values('earlier',gen_random_uuid(),gen_random_uuid(),array[$1::text],gen_random_uuid(),now(),now(),'other','earlier')`,
        [pair[field].sha256]);
      assert.equal(await verify(),null);
    });
  });
  await t.test('historical formats require the exact independent receipt, never a guessed prefix',async()=>{
    for(const text of [payload.replyReference,code.slice(0,6)])await scenario(async(tx,verify)=>{
      const altered=structuredClone(entries);
      altered[0].vision.second.referenceLine=line(text);
      await tx.query('update synthetic_952.captures set observations=$1',[altered]);
      assert.equal(await verify(null),null);
      await tx.query('update synthetic_952.dispatch_receipts set sent_code=$1',[text]);
      assert.deepEqual(await verify(null),expected);
    });
  });
  await t.test('an inactive second merchant with a colliding full reference prefix blocks the first',async()=>{
    const other=await h.approve('U'+'4'.repeat(32),'other-synthetic');
    const alias=code.slice(0,8)+'-'+code.slice(8)+'00-4000-8000-000000000001';
    await scenario(async(tx,verify)=>{
      await tx.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id) values($1)',[other.id]);
      await tx.query("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,gen_random_uuid(),'created')",[other.id]);
      await tx.query("update platform_private.mobilerun_dispatch_events set reply_reference=$1 where tenant_id=$2",[alias,other.id]);
      assert.equal(await verify(),null);
    });
  });
  await t.test('in-flight changes win without waiting and a full rollback consumes nothing',async()=>{
    for(const lock of [
      "select pg_advisory_xact_lock(1936588913,1)",
      'select * from isolated_952.review for update',
      'select * from platform_private.mobilerun_contact_grants for update',
      `select id from ${s}.bookings for update`
    ])await scenario(async tx=>{
      await tx.query(lock);
      assert.equal(await inspect(expected),null);
    });
    await scenario(async(tx,verify)=>{
      assert.deepEqual(await verify(),expected);
      assert.equal((await tx.query('select count(*)::int n from synthetic_952.consumed')).rows[0].n,1);
    });
  });
  const audit=()=>q("select actor_role,metadata->>'source' as source from S.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[booking]);
  const notice=()=>q("select status,recipient from S.notice_outbox where booking_id=$1 and channel='member'",[booking]);
  assert.equal((await h.state(booking)).status,'pending');
  assert.equal(await one('select count(*)::int v from synthetic_952.consumed'),0);
  assert.deepEqual(await audit(),[]);
  assert.deepEqual(await notice(),[]);
  const results=await Promise.all([inspect(expected),inspect(expected),inspect(expected)]);
  assert.deepEqual(results.filter(Boolean),[expected]);
  assert.equal(await inspect(expected),null);
  assert.equal(await one('select count(*)::int v from synthetic_952.consumed'),1);
  assert.equal((await h.state(booking)).status,'confirmed');
  assert.deepEqual(await audit(),[{actor_role:'system',source:'line-quoted-reply'}]);
  assert.deepEqual(await notice(),[{status:'pending',recipient:h.memberLine}]);
  assert.equal(await one('select count(*)::int v from net.calls'),0);

  // Simulate ONLY the acceptance receipt in the disposable DB. No notification
  // worker or provider runs. A later observation cannot send or confirm again.
  const accepted=await q(`update S.notice_outbox set status='accepted',accepted_at=clock_timestamp()
    where booking_id=$1 and channel='member' and status='pending'
    returning extract(epoch from accepted_at)*1000 as ms`,[booking]);
  assert.equal(accepted.length,1);
  assert.equal(await worker('release',lease),true);
  const nextLease=await worker('acquire');
  assert.ok(nextLease&&nextLease!==lease);
  assert.equal((await worker('snapshot',nextLease)).phase,'owned');
  async function laterEntry(index,reuse=false){
    const entry=fixture(index,{[index]:{tenantId:tenant,roomKey:op.roomKey,sentCode:code}}).entries.at(-1);
    const {pair:proof,vision}=entry;
    proof.nativeJump.targetMessageKey=proof.second.nativeOriginalKey=vision.second.nativeOriginalKey=pair.second.nativeOriginalKey;
    if(reuse)proof.first.nativeQuoteKey=proof.nativeJump.sourceQuoteKey=vision.first.quoteKey=pair.first.nativeQuoteKey;
    vision.reply.text='預約成功';
    await bindCapture(proof,nextLease);
    assert.ok(proof.first.capturedAt>=Number(accepted[0].ms));
    await saveSyntheticPair(store,entry,index);
    await insertCapture([entry]);
    return proof;
  }
  const late=await laterEntry(2),lateId=late.operation.id;
  assert.notEqual(late.first.nativeQuoteKey,pair.first.nativeQuoteKey);
  assert.equal(new Set([pair.first,pair.second,late.first,late.second].map(f=>f.sha256)).size,4);
  const protectedRows=()=>one(`select jsonb_build_object(
    'booking',(select to_jsonb(b) from ${s}.bookings b where b.id=$1),
    'audit',(select jsonb_agg(a order by a.id) from ${s}.booking_audit_events a where a.target_id=$1::uuid::text),
    'outbox',(select jsonb_agg(o order by o.id) from ${s}.notice_outbox o where o.booking_id=$1),
    'first',(select to_jsonb(r) from isolated_952.review r where r.operation=$2),
    'capture',(select to_jsonb(c) from synthetic_952.captures c where c.operation_id=$2),
    'claim',(select to_jsonb(k) from synthetic_952.consumed k where k.operation_id=$2)) v`,[booking,op.id]);
  const before=await protectedRows();
  assert.equal(before.claim.delivery_id,job.id);
  assert.equal(before.claim.confirmed_version,before.booking.updated_at);
  assert.equal(before.outbox.filter(o=>o.channel==='member'&&o.status==='accepted').length,1);
  assert.equal(await resolveSyntheticDelivery(db,lateId),null);
  const add=()=>recordSyntheticLateEvidence(db,lateId);
  const lateCount=()=>one('select count(*)::int v from synthetic_952.late_evidence');
  await t.test('AC952-LATE-02 rejected replays, missing evidence, changed grants and booking conflicts keep the original intact',async()=>{
    // This duplicate has a new operation, independent stored crops and an
    // intact identity. Only its previously consumed native quote key collides.
    const reused=await laterEntry(3,true);
    assert.equal(await recordSyntheticLateEvidence(db,reused.operation.id),'review');
    for(const mutation of [
      'delete from synthetic_952.consumed',
      "update synthetic_952.consumed set original_version=original_version+interval '1 microsecond'",
      "update synthetic_952.consumed set confirmed_version=confirmed_version+interval '1 microsecond'",
      "update synthetic_952.consumed set delivery_id=gen_random_uuid()",
      "update synthetic_952.consumed set binding='unrelated'",
      "update synthetic_952.captures set observations=jsonb_set(observations,'{0,vision,reply,conflicting}','true') where operation_id='op-2'",
      `update ${s}.booking_audit_events set metadata=metadata||'{"source":"management-confirmation"}'::jsonb
        where action='BOOKING_CONFIRMED'`,
      `update ${s}.notice_outbox set status='pending',accepted_at=null where channel='member'`,
      "delete from isolated_952.review where operation='op-1'",
      "update synthetic_952.captures set native_room='wrong-room' where operation_id='op-2'",
      "update synthetic_952.captures set observations=jsonb_set(observations,'{0,pair,first,withdrawn}','true') where operation_id='op-2'",
      "update synthetic_952.captures set observations=jsonb_set(observations,'{0,pair,first,withdrawn}','true') where operation_id='op-1'",
      "update synthetic_952.captures set expires_at=now()-interval '1 second' where operation_id='op-2'",
      "update isolated_952.review set first_image=second_image where operation='op-2'",
      'delete from platform_private.mobilerun_contact_grants',
      'update platform_private.mobilerun_booking_relay_lanes set lease_until=now()',
      `update ${s}.bookings set updated_at=clock_timestamp()`,
      `update ${s}.bookings set status='cancelled',cancelled_by='U'||repeat('2',32)`,
      `update ${s}.bookings set cancellation_requested_at=now(),cancellation_source_status=status,cancellation_requested_by='U'||repeat('3',32)`,
      `update ${s}.notice_outbox set accepted_at=clock_timestamp() where channel='member'`
    ])await scenario(async tx=>{
      assert.ok((await tx.query(mutation)).rowCount>0);
      const scoped={name:db.name,transaction:cb=>cb(tx)};
      assert.equal(await recordSyntheticLateEvidence(scoped,lateId),'review',mutation);
      assert.equal((await tx.query('select 1 from synthetic_952.late_evidence')).rowCount,0);
    });
    await scenario(async tx=>{
      await tx.query('select pg_advisory_xact_lock(1936588913,1)');
      assert.equal(await add(),'review');
    });
    assert.equal(await lateCount(),0);
    assert.deepEqual(await protectedRows(),before);
  });
  await t.test('AC952-LATE-03 concurrent late evidence records once without touching the original confirmation or accepted notice',async()=>{
    const attempts=await Promise.all([add(),add(),add()]);
    assert.equal(attempts.filter(x=>x==='recorded').length,1);
    assert.ok(attempts.every(x=>['recorded','review','saved'].includes(x)));
    assert.equal(await add(),'saved');
    assert.equal(await lateCount(),1);
    const row=(await db.query('select * from synthetic_952.late_evidence')).rows[0];
    assert.equal(row.operation_id,lateId);
    assert.equal(row.first_operation_id,op.id);
    assert.notEqual(row.reply_digest,before.claim.reply_digest);
    assert.deepEqual(row.digests,[late.first.sha256,late.second.sha256]);
    assert.equal(await inspect(expected),null);
    assert.equal(await resolveSyntheticDelivery(db,lateId),null);
    assert.equal(await one('select count(*)::int v from synthetic_952.consumed'),1);
    assert.deepEqual(await protectedRows(),before);
    assert.equal(await one('select count(*)::int v from net.calls'),0);
  });
});

test('AC952-R02-04: PG17 global UUID lookup matches the text oracle with bounded reads',async t=>{
  const options=await disposable();
  t.after(()=>options.db.close());
  const {db,t:{id:tenant}}=await setup({...options,fullPlatform:true});
  await install(db);
  assert.match((await db.query('show server_version')).rows[0].server_version,/^17\./);
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id) values($1)',[tenant]);
  // Deterministic fixture. The insert trigger assigns random references, so
  // replace them with boundary cases only inside this disposable database.
  const exact='e12899ab-cdef-4abc-8def-123456789012', digits=exact.replaceAll('-','');
  const lower='00000000-0000-0000-0000-000000000000',upper='ffffffff-ffff-ffff-ffff-ffffffffffff';
  const crowded='deadbeef-0000-4000-8000-000000000001';
  await db.query(`insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
    select $1::uuid,(lpad(to_hex(i*257),6,'0')||'cdef0140008000000000000001')::uuid,'created' from generate_series(1,50000) i
    union all select $1::uuid,('deadbeef-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,'created' from generate_series(1,64) i
    union all select $1::uuid,r,'created' from unnest(array[$2::uuid,$3::uuid,$4::uuid]) r`,[tenant,exact,lower,upper]);
  await db.exec('update platform_private.mobilerun_dispatch_events set reply_reference=booking_id');
  await db.query("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'cancelled')",[tenant,crowded]);
  await db.exec('analyze platform_private.mobilerun_dispatch_events');

  const oracle=`select count(*)=1 and bool_and(reply_reference=$2::uuid) as unique_target
    from platform_private.mobilerun_dispatch_events where event_kind='created' and reply_reference is not null
    and (reply_reference::text=$1 or ($1 ~ '^[0-9a-f]{6,10}$'
      and left(replace(reply_reference::text,'-',''),length($1))=$1))`;
  const explain=async(text,args)=>(await db.query('explain (analyze,buffers,timing off,format json) '+text,args)).rows[0]['QUERY PLAN'][0];
  const nodes=plan=>[plan,...(plan.Plans??[]).flatMap(nodes)];
  const blocks=p=>p.Plan['Shared Hit Blocks']+p.Plan['Shared Read Blocks'];
  const oldPlan=await explain(oracle,[digits.slice(0,10),exact]);
  t.diagnostic(`Text projection: ${blocks(oldPlan)} blocks, ${oldPlan['Execution Time']}ms`);
  const {syntheticReferenceQuery}=await import('./952-delivery-check.mjs');
  const probes=[...[6,7,8,9,10].map(n=>[digits.slice(0,n),exact,true]),[exact,exact,true],
    ['0000000000',lower,true],['ffffffffff',upper,true],['deadbeef00',crowded,false],
    [crowded,crowded,true],['edcba9',exact,false],[digits.slice(0,8),upper,false]];
  for(const [code,expected,answer] of probes){
    const {text,args}=syntheticReferenceQuery(code,expected);
    const actual=(await db.query(text,args)).rows[0].unique_target;
    assert.equal(actual,answer);
    assert.equal(actual,(await db.query(oracle,[code,expected])).rows[0].unique_target);
  }
  for(const code of [null,123456,'',digits.slice(0,5),digits.slice(0,11),digits,exact.toUpperCase(),'e1289g','e12899\n']){
    assert.equal(syntheticReferenceQuery(code,exact),null);
  }
  for(const i of [0,4,5,8]){
    const [code,expected]=probes[i],{text,args}=syntheticReferenceQuery(code,expected);
    const plan=await explain(text,args),tree=nodes(plan.Plan);
    const index=tree.find(n=>n['Index Name']==='mobilerun_reply_reference_unique');
    assert.ok(index?.['Index Cond']?.includes('reply_reference'));
    assert.equal(tree.some(n=>n['Node Type']==='Seq Scan'),false);
    assert.ok(tree.some(n=>n['Node Type']==='Limit' && n['Actual Rows']<=2));
    assert.equal(index['Actual Rows'],i===8?2:1);
    assert.ok(blocks(plan)<blocks(oldPlan));
    t.diagnostic(`UUID ${code.length} characters, ${index['Actual Rows']} hits: ${blocks(plan)} blocks, ${plan['Execution Time']}ms`);
  }
});
