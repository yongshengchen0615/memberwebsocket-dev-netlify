const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');

test('native completed correction shares preview rollback, ledger and real root provenance',async()=>{
  const h=await require('./fixtures/booking-event-setup.cjs')({fullPlatform:true});
  const {db,t,s,q,root,owner,m,svc,tech}=h;
  try {
    const other=await h.approve(owner,'correction-other');
    for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
      '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
      '20261105044538_booking_item_price_publishing.sql'])
      await db.exec(migration(name).split('-- Use the established narrow root summary')[0]);
    await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
    for(const scope of [s,other.runtime_schema])
      await db.exec(`alter table ${scope}.membership_tier_settings add column friend_booking_bonus_percent integer not null default 0`);
    await db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql').split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
    await db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
    await db.exec(migration('20261221030000_root_native_completed_booking_correct.sql'));
    const hash='1'.repeat(64);
    await db.query(`insert into platform_private.root_native_workbench_sessions
      (session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);
    await q('update S.booking_settings set primary_technician_id=$1 where id=1',[tech]);
    await q('update S.booking_services set counts_toward_membership=true where id=$1',[svc]);
    const card=(await q(`insert into S.point_cards(card_id,title,status,expiry_mode,created_by,updated_by)
      values('QA-CORRECTION-CARD','QA correction points','active','unlimited',$1,$1) returning id`,[owner]))[0].id;
    await q("insert into S.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from S.booking_service_types where name='QA'",[card]);
    const id=await h.make();
    await q('update S.booking_participants set technician_id=$2 where booking_id=$1',[id,tech]);
    // Simulate an already serviced synthetic appointment; restore all guards
    // before exercising either correction entry point.
    await db.transaction(async tx=>{
      await tx.exec(`alter table ${s}.bookings disable trigger user`);
      await tx.query(`update ${s}.bookings set status='confirmed',booking_date=(now() at time zone 'Asia/Taipei')::date-1 where id=$1`,[id]);
      await tx.exec(`alter table ${s}.bookings enable trigger user`);
    });
    await q('select S.complete_booking_with_rewards_request($1,updated_at,$2,\'\') from S.bookings where id=$1',[id,owner]);
    const read=async()=> (await q('select updated_at::text from S.bookings where id=$1',[id]))[0].updated_at;
    const version=await read();
    const revision=(await q('select version from platform_private.tenants where id=$1',[t.id]))[0].version;
    const participants=[{position:1,items:[{serviceId:svc,quantity:1,minutes:60}]}];
    const call=({slug=t.slug,token=hash,booking=id,expected=version,config=revision,apply=false,preview=null,
      people=participants,key='QA-ROOT-CORRECTION',role='service_role'}={})=>db.transaction(async tx=>{
      assert.ok(['service_role','anon','authenticated'].includes(role));
      await tx.exec('set local role '+role);
      return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
        [slug,token,booking,expected,key,'QA correction',JSON.stringify(people),apply,preview&&JSON.stringify(preview),config])).rows[0].result;
    });
    const minutes=async()=> (await q('select sum(minutes)::int n from S.service_time_entries where member_id=$1',[m]))[0].n;
    assert.equal(await minutes(),30);
    for(const role of ['anon','authenticated']) await assert.rejects(call({role}),/permission denied/);
    await assert.rejects(call({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({token:'2'.repeat(64)}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({config:revision+1}),/BOOKING_CONFLICT/);
    await assert.rejects(call({expected:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    await assert.rejects(q("select S.correct_completed_booking_request($1,$2,$3,'QA-NOT-ADMIN','QA correction',$4,false,null)",
      [id,version,root,JSON.stringify(participants)]),/ADMIN_REQUIRED/);
    const ordinary=(await q("select S.correct_completed_booking_request($1,$2,$3,'QA-ORDINARY','QA correction',$4,false,null) r",
      [id,version,owner,JSON.stringify(participants)]))[0].r;
    const measured=await call();
    assert.equal(measured.booking.memberId,m);
    assert.equal(measured.booking.status,'completed');
    assert.deepEqual(measured.adjustment,ordinary);
    assert.equal(measured.adjustment.serviceMinutesDelta,30);
    assert.equal(await minutes(),30);
    await assert.rejects(call({apply:true,preview:{...ordinary,serviceMinutesDelta:31}}),/CORRECTION_PREVIEW_STALE/);
    assert.equal(await minutes(),30);
    await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[t.id]);
    await assert.rejects(call({apply:true,preview:ordinary}),/FEATURE_DISABLED/);
    assert.equal(await minutes(),30);
    await q("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[t.id]);
    await q("update platform_private.tenants set features=jsonb_set(features,'{points}','false') where id=$1",[t.id]);
    await assert.rejects(call({apply:true,preview:ordinary}),/FEATURE_DISABLED/);
    await q("update platform_private.tenants set features=jsonb_set(features,'{points}','true') where id=$1",[t.id]);
    const points=async()=> (await q('select stamps from S.point_balances where member_id=$1 and point_card_id=$2',[m,card]))[0].stamps;
    assert.equal(await points(),1);
    const saved=await call({apply:true,preview:ordinary});
    assert.equal(saved.adjustment.serviceMinutesDelta,30);
    assert.ok(Date.parse(saved.booking.updatedAt)>Date.parse(version),'apply publishes a fresh booking version for the shared form');
    assert.equal(await minutes(),60);
    assert.equal((await call({apply:true,preview:ordinary})).adjustment.alreadyApplied,true);
    await assert.rejects(call({apply:true,preview:ordinary,people:[{position:1,items:[]}]}),/REQUEST_ID_CONFLICT/);
    assert.equal(await minutes(),60);
    assert.equal(await points(),2);
    const audits=await q("select actor_role,actor_line_user_id from S.booking_audit_events where target_id=$1 and action in ('BOOKING_ITEMS_UPDATED','COMPLETED_BOOKING_CORRECTED') order by id",[id]);
    assert.deepEqual(audits,[{actor_role:'system',actor_line_user_id:root},{actor_role:'system',actor_line_user_id:root}]);
    assert.deepEqual(await q("select actor from platform_private.audit_events where tenant_id=$1 and action='ROOT_COMPLETED_BOOKING_CORRECTED'",[t.id]),[{actor:root}]);
    assert.deepEqual(await q('select actor from S.booking_completion_adjustments where booking_id=$1',[id]),[{actor:root}]);
    // Snapshot registration creates the same booking_completion_settlements
    // row (verified by root_native_snapshot_register.cjs). Change source only
    // here and compare both correction entry points on that settled shape.
    const snapshotVersion=(await q("update S.bookings set request_id='receipt-register:'||id,receipt_submission_id='QA-SNAPSHOT-BOUND' where id=$1 returning updated_at::text",[id]))[0].updated_at;
    const snapshotOrdinary=(await q("select S.correct_completed_booking_request($1,$2,$3,'QA-ORDINARY-SNAPSHOT','QA correction',$4,false,null) r",
      [id,snapshotVersion,owner,JSON.stringify(participants)]))[0].r;
    assert.deepEqual((await call({key:'QA-ROOT-SNAPSHOT',expected:snapshotVersion})).adjustment,snapshotOrdinary);

  }finally{await db.close();}
});
