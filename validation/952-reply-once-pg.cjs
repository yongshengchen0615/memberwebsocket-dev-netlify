// AC952. Disposable PG17, synthetic deliveries and independent native captures.
// No worker, device, network sender or provider is started. Only the original
// confirmation transaction and its normal audit/outbox triggers write bookings.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {isDeepStrictEqual}=require('node:util');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const setup=require('../MemberWebsocket-dev/tests/integration/fixtures/booking-event-setup.cjs');
const {fixture,reference}=require('./952-synthetic-batch.cjs');

async function installConfirmation(db){
  for(const [file,end] of [
    ['20261213001500_root_native_booking_confirmation','-- Keep the production owner'],
    ['20261224091000_mobilerun_reply_confirmation','-- Only the leased']
  ]){
    const text=readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations',file+'.sql'),'utf8');
    assert.ok(text.indexOf(end)>0,'confirmation migration boundary');
    await db.exec(text.slice(0,text.indexOf(end)));
  }
}

// Create a second real tenant in the same database. The notification guard
// is lifted only for the synthetic recipient in this throwaway schema.
async function otherShop(h){
  const owner='U'+'4'.repeat(32),memberLine='U'+'5'.repeat(32);
  const t=await h.approve(owner,'other-notification-events'),s=t.runtime_schema;
  assert.match(s,/^business_[0-9a-f]{32}$/);
  const q=async(sql,args=[])=>(await h.db.query(sql.replaceAll('S.',s+'.'),args)).rows;
  await q("update S.booking_settings set require_primary_technician=false,primary_technician_id=null,work_start_time='08:00',work_end_time='22:00'");
  const [{id:m}]=await q(`insert into S.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,'QA-OTHER','ABCD345678','active','active',true) returning id`,[memberLine]);
  await q('update S.members set is_test_account=false where id=$1',[m]);
  await q("insert into S.booking_service_types(name)values('QA')");
  const [{id:svc}]=await q(`insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('QA service',30,100,'QA',$1) returning id`,[owner]);
  await q("insert into S.booking_technicians(name,created_by)values('QA technician',$1)",[owner]);
  return {t,s,m,svc,q,memberLine};
}

async function booking(shop,time){
  const [{id}]=await shop.q('select (S.create_group_booking_request_v2($1,$2,current_date+3,$3,$4,\'\')).id id',
    ['BOOK-'+crypto.randomUUID(),shop.m,time,[{technicianId:null,items:[{serviceId:shop.svc,quantity:1}]}]]);
  const [{version}]=await shop.q('select updated_at::text as version from S.bookings where id=$1',[id]);
  return {shop,id,version};
}
const notices=({shop,id})=>shop.q(`select event_key,status,recipient,attempt_count from S.notice_outbox
  where booking_id=$1 and channel='member' order by event_key`,[id]);
const audits=({shop,id})=>shop.q(`select actor_role,metadata->>'source' as source from S.booking_audit_events
  where target_id=$1 and action='BOOKING_CONFIRMED'`,[id]);
const status=async({shop,id})=>(await shop.q('select status from S.bookings where id=$1',[id]))[0].status;

test('AC952 PG17: identical replies use the delivered reference, confirmation is unique per merchant booking',async t=>{
  const {evaluateBatch}=await import('./952-dual-shot-prototype.mjs');
  const options=await disposable();
  const {db}=options;
  t.after(()=>db.close());
  assert.match((await db.query('show server_version')).rows[0].server_version,/^17\./);
  const a=await setup({...options,fullPlatform:true}),b=await otherShop(a);
  assert.notEqual(a.s,b.s);
  await installConfirmation(db);
  const first=await booking(a,'10:00'),second=await booking(b,'10:00');
  const edited=await booking(a,'12:00'),cancelled=await booking(a,'14:00');
  // Entries 1 and 3 are independent deliveries of the *same* created event.
  // Both rooms have distinct grants, operation IDs, image pairs and receipts.
  const paired=await booking(a,'16:00');
  const targets=[first,second,first,edited,cancelled,paired,paired];
  const batch=fixture(targets.length,Object.fromEntries(targets.map(({shop},i)=>[i+1,{
    tenantId:shop.t.id,roomKey:i===2?'second-room':'shared-room',sentCode:reference(i===2?1:i+1)
  }])));
  targets.forEach(({id,version},i)=>{
    Object.assign(batch.ledger.records[i],{bookingId:id,bookingVersionAtCapture:version,replyReference:batch.ledger.records[i].sentCode});
    Object.assign(batch.latest.bookings[i],{bookingId:id,version});
    batch.entries[i].vision.reply.text='確認預約';
  });
  // Entries 6 and 7 are two independently observed replies to a single
  // original delivery, so there must be no second dispatch or booking row.
  const [initial,support]=batch.entries.slice(5);
  initial.vision.reply.text='已幫您登記';
  support.vision.reply.text='預約成功';
  support.vision.second.referenceLine=initial.vision.second.referenceLine;
  support.pair.nativeJump.targetMessageKey=support.vision.second.nativeOriginalKey=
    support.pair.second.nativeOriginalKey=initial.pair.second.nativeOriginalKey;
  batch.ledger.records.pop();
  batch.latest.bookings.pop();
  // Each pass sees a current booking projection for the selected deliveries.
  // The identifier index is always global, including the other merchant/room.
  function evaluate(snapshot,indices){
    const entries=indices.map(i=>snapshot.entries[i]),rooms=new Set(entries.map(e=>e.pair.operation.roomKey));
    return evaluateBatch({entries,ledger:snapshot.ledger,
      latest:{...snapshot.latest,bookings:snapshot.latest.bookings.filter(b=>rooms.has(b.roomKey))}});
  }
  const recognized=evaluate(batch,[0,1,3,4]),alternate=evaluate(batch,[2]);
  assert.deepEqual(recognized.candidates.map(c=>c.bookingId),[first.id,second.id,edited.id,cancelled.id]);
  const [one,two,old,closed]=recognized.candidates,[otherRoom]=alternate.candidates;
  assert.equal(otherRoom.bookingId,first.id);
  assert.notEqual(one.roomKey,otherRoom.roomKey);
  assert.notEqual(one.deliveryId,otherRoom.deliveryId);
  assert.notEqual(batch.ledger.records[0].sentCode,batch.ledger.records[1].sentCode);
  await db.exec(`create schema synthetic_reply_once;
    revoke all on schema synthetic_reply_once from public,anon,authenticated,service_role;
    create table synthetic_reply_once.source(id int primary key, snapshot jsonb not null)`);
  await db.query('insert into synthetic_reply_once.source values (1,$1)',[batch]);
  const save=snapshot=>db.query('update synthetic_reply_once.source set snapshot=$1 where id=1',[snapshot]);

  async function confirm(expected,rollback=false){
    try{
      return await db.transaction(async tx=>{
        const [{snapshot}]=(await tx.query('select snapshot from synthetic_reply_once.source where id=1 for share nowait')).rows;
        const {tenantId,bookingId,expectedVersion}=expected;
        // Resolve every observed delivery of the booking from the trusted
        // snapshot. The caller cannot select or omit a competing reply.
        let verified=false;
        for(const delivery of snapshot.ledger.records.filter(r=>r.tenantId===tenantId&&r.bookingId===bookingId)){
          const indices=snapshot.entries.flatMap(({pair},i)=>pair.operation.roomKey===delivery.roomKey?[i]:[]);
          if(!indices.some(i=>snapshot.entries[i].pair.second?.nativeOriginalKey===delivery.nativeOriginalKey||
            snapshot.entries[i].pair.nativeJump?.targetMessageKey===delivery.nativeOriginalKey))continue;
          const matches=evaluate(snapshot,indices).candidates.filter(c=>c.tenantId===tenantId&&
            c.bookingId===bookingId&&c.deliveryId===delivery.deliveryId&&c.expectedVersion===expectedVersion);
          if(matches.length!==1)return false;
          if(isDeepStrictEqual(matches[0],expected))verified=true;
        }
        if(!verified)return false;
        const tenant=(await tx.query(`select runtime_schema from platform_private.tenants where id=$1
          and status='active' and features->'booking'='true'::jsonb and (expires_at is null or expires_at>clock_timestamp())
          for share nowait`,[tenantId])).rows[0];
        const schema=tenant?.runtime_schema;
        if(!schema||schema!=='business_'+tenantId.replaceAll('-',''))return false;
        const current=(await tx.query(`select updated_at::text as version,admin_note from ${schema}.bookings
          where id=$1 and status='pending' and member_id is not null and contact_source='member'
          and receipt_submission_id is null and left(request_id,5)='BOOK-'
          and (cancellation_requested_at is null or cancellation_reviewed_at is not null)
          and start_at>timezone('Asia/Taipei',clock_timestamp()) for update nowait`,[bookingId])).rows[0];
        if(!current||current.version!==expectedVersion)return false;
        const result=await tx.query("select platform_private.confirm_authorized_merchant_booking($1,'system:line-quoted-reply',$2,$3,$4,null) id",
          [schema,bookingId,current.version,current.admin_note??'']);
        assert.equal(result.rows[0].id,bookingId);
        if(rollback)throw Error('ROLLBACK_AFTER_CONFIRMATION');
        return true;
      });
    }catch(error){
      if(error.code==='55P03')return false;
      throw error;
    }
  }
  await t.test('revoked room grant, changed booking version and cancellation produce no new confirmations',async()=>{
    const revoked=structuredClone(batch);
    revoked.latest.routes.find(r=>r.tenantId===one.tenantId&&r.roomKey===one.roomKey).authorizationVersion+='-revoked';
    await save(revoked);
    assert.equal(await confirm(one),false);
    await save(batch);
    await a.q('update S.bookings set updated_at=clock_timestamp() where id=$1',[edited.id]);
    await a.q("update S.bookings set status='cancelled',cancelled_by=$2 where id=$1",[cancelled.id,a.owner]);
    // Cancellation can legitimately have its own notification. Preserve it.
    for(const [target,candidate,state] of [[edited,old,'pending'],[cancelled,closed,'cancelled']]){
      const before=await notices(target);
      assert.equal(await confirm(candidate),false);
      assert.equal(await status(target),state);
      assert.deepEqual(await notices(target),before);
      assert.deepEqual(await audits(target),[]);
    }
  });
  await t.test('rollback after the original writer leaves both shops pending, with zero member notices or confirmation audits',async()=>{
    await assert.rejects(confirm(otherRoom,true),/ROLLBACK_AFTER_CONFIRMATION/);
    for(const target of [first,second]){
      assert.equal(await status(target),'pending');
      assert.deepEqual(await notices(target),[]);
      assert.deepEqual(await audits(target),[]);
    }
  });
  await t.test('AC952-EVIDENCE-03 two replies to one original require intact independent evidence, one confirmation and one unsent notice',async()=>{
    const {candidates}=evaluate(batch,[5,6]);
    assert.equal(candidates.length,1);
    const [candidate]=candidates;
    assert.equal(candidate.bookingId,paired.id);
    assert.deepEqual(candidate.evidence.map(e=>e.operationId),[initial.pair.operation.id,support.pair.operation.id]);
    // Omitting a disagreeing reply when presenting the candidate cannot
    // remove it from the trusted snapshot that is rechecked at commit time.
    const [partial]=evaluate(batch,[5]).candidates;
    for(const wording of ['請取消','尚待確認','收到']){
      const conflict=structuredClone(batch);
      conflict.entries[6].vision.reply.text=wording;
      await save(conflict);
      assert.equal(await confirm(candidate),false);
      assert.equal(await confirm(partial),false);
      assert.equal(await status(paired),'pending');
      assert.deepEqual(await audits(paired),[]);
      assert.deepEqual(await notices(paired),[]);
    }
    const conflict=structuredClone(batch);
    conflict.entries[2].vision.reply.text='預約取消';
    await save(conflict);
    assert.equal(await confirm(one),false,'a conflicting observation in the other room prevents confirmation');
    assert.deepEqual(await notices(first),[]);
    await save(batch);
    assert.equal(await confirm(partial),false);
    const wins=await Promise.all([confirm(candidate),confirm(candidate)]);
    assert.equal(wins.filter(Boolean).length,1);
    assert.equal(await confirm(candidate),false);
    assert.equal(await status(paired),'confirmed');
    assert.deepEqual(await audits(paired),[{actor_role:'system',source:'line-quoted-reply'}]);
    const rows=await notices(paired);
    assert.equal(rows.length,1);
    assert.equal(rows[0].status,'pending');
    assert.equal(rows[0].attempt_count,0);
    assert.equal(rows[0].recipient,a.memberLine);
    const [{snapshot}]=(await db.query('select snapshot from synthetic_reply_once.source where id=1')).rows;
    assert.deepEqual(snapshot.entries.slice(5),[initial,support]);
  });
  await t.test('two shops receive one unsent member notice each under parallel delivery and cross-room replay',async()=>{
    const attempts=[one,otherRoom,two,one,two];
    const winners=await Promise.all(attempts.map(candidate=>confirm(candidate)));
    for(const target of [first,second]){
      assert.equal(attempts.filter((c,i)=>winners[i]&&c.bookingId===target.id).length,1);
      assert.equal(await status(target),'confirmed');
      assert.deepEqual(await audits(target),[{actor_role:'system',source:'line-quoted-reply'}]);
      const rows=await notices(target);
      assert.equal(rows.length,1);
      assert.equal(rows[0].status,'pending');
      assert.equal(rows[0].attempt_count,0);
      assert.equal(rows[0].recipient,target.shop.memberLine);
      for(const candidate of attempts.filter(c=>c.bookingId===target.id))assert.equal(await confirm(candidate),false);
      assert.deepEqual(await notices(target),rows);
      assert.equal((await audits(target)).length,1);
    }
  });
  await t.test('AC952-TIME-04 the tenant service reads the real writer clocks and only its own pending receipt',async()=>{
    const {readVerifiedLineReplyTimes}=await import('../MemberWebsocket-dev/supabase/functions/_shared/line-reply-member-notice-records.mjs');
    for(const {shop,id} of [first,second,paired]){
      const {s}=shop;
      assert.match(s,/^business_[0-9a-f]{32}$/);
      const source=await db.transaction(async tx=>{
        for(const table of ['bookings','booking_audit_events','notice_outbox']){
          const rights=await tx.query(`select has_table_privilege('service_role',$1,'select') as service,
            has_any_column_privilege('anon',$1,'select') as anon,
            has_any_column_privilege('authenticated',$1,'select') as member`,[s+'.'+table]);
          assert.deepEqual(rights.rows,[{service:true,anon:false,member:false}]);
        }
        await tx.query('set local role service_role');
        // Use PostgreSQL's timestamp JSON encoding (as in PostgREST). The
        // confirmation wall clock can differ from the transaction timestamp.
        const rows=await tx.query(`select
          jsonb_build_object('id',b.id,'confirmed_at',b.confirmed_at) bookings,
          jsonb_build_object('target_id',a.target_id,'created_at',a.created_at) booking_audit_events,
          jsonb_build_object('booking_id',o.booking_id,'event_key',o.event_key,'status',o.status,
            'created_at',o.created_at,'accepted_at',o.accepted_at) notice_outbox
          from ${s}.bookings b
          join ${s}.booking_audit_events a on a.target_id=b.id::text and a.target_type='booking'
            and a.actor_role='system' and a.actor_line_user_id=b.confirmed_by
            and a.metadata->>'source'='line-quoted-reply' and a.metadata->>'previousStatus'='pending'
            and a.action='BOOKING_CONFIRMED' and a.result='success'
          join ${s}.notice_outbox o on o.booking_id=b.id and o.channel='member'
            and o.created_at=a.created_at and o.event_key=b.id::text||':confirmed:'||b.updated_at::text
          where b.id in ($1,$2) and b.status='confirmed' and b.confirmed_by='system:line-quoted-reply'
            and b.confirmed_at>=a.created_at and a.created_at=b.updated_at`,[id,shop===a?second.id:first.id]);
        assert.equal(rows.rowCount,1);
        return rows.rows[0];
      });
      assert.equal(source.bookings.id,id);
      assert.equal(source.notice_outbox.accepted_at,null);
      const client={from(table){
        // SQL above applies all predicates in the scoped service role.
        const q={select:()=>q,eq:()=>q,in:()=>q,like:()=>q,limit:()=>({data:[source[table]],error:null})};
        return q;
      }};
      const times=await readVerifiedLineReplyTimes(client,[id]);
      assert.deepEqual(times.get(id),{confirmedAt:source.bookings.confirmed_at,noticeStatus:'pending',notifiedAt:null});
    }
  });
});
