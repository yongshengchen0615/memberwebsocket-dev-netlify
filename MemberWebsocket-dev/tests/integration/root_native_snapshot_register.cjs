const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');

test('native snapshot registration preserves the canonical receipt, settlement and authorization contract',async()=>{
  const h=await require('./fixtures/booking-event-setup.cjs')({fullPlatform:true});
  const {db,t,s,q,root,owner,m,svc}=h;
  try {
    const other=await h.approve(owner,'snapshot-other');
    for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
      '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql']){
      const sql=migration(name);
      await db.exec(name.includes('settings_authority')?sql.split('-- Use the established narrow root summary')[0]:sql);
    }
    // The base fixture is a 10/19 template. Production's price migration
    // installs the BEGIN marker expected by the newer group-review migration.
    await db.exec(migration('20261105044538_booking_item_price_publishing.sql'));
    await db.exec(migration('20261119114000_snapshot_group_review_no_existing_link.sql'));
    await db.exec(`alter table ${s}.booking_participants add column if not exists member_note text`);
    await q("update S.booking_services set counts_toward_membership=true where id=$1",[svc]);
    await q("update S.booking_settings set primary_technician_id=$1 where id=1",[h.tech]);
    const hash='1'.repeat(64), rid='BR-'+'e'.repeat(32);
    await db.query(`insert into platform_private.root_native_workbench_sessions
      (session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);
    const version=(await q(`insert into S.booking_receipts
      (receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode)
      values($1,$2,$1,$1,'image/jpeg',100,'awaiting_review','accessible')
      returning updated_at::text`,[rid,m]))[0].updated_at;
    const items=[{technicianId:h.tech,items:[{serviceId:svc,quantity:1,minutes:30}]}];
    const date=(await db.query("select ((clock_timestamp() at time zone 'Asia/Taipei')::date-1)::text as booking_day")).rows[0].booking_day;
    const call=({slug=t.slug,token=hash,expected=version,id=rid,role='service_role',quote=null,benefits=[],time='10:00'}={})=>db.transaction(async tx=>{
      assert.ok(['service_role','anon','authenticated'].includes(role));
      await tx.exec('set local role '+role);
      if(quote)await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify({
        'x-booking-price-preview':'1','x-booking-price-check':'1','x-booking-price-quote':JSON.stringify([quote]),
      })]);
      return (await tx.query('select public.platform_root_native_snapshot_register($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
        [slug,token,id,expected,date,time,JSON.stringify(items),JSON.stringify(benefits),'QA snapshot'])).rows[0].result;
    });
    if(process.env.ROOT_SNAPSHOT_REGISTER_BASELINE==='1') return await call();
    await db.exec(migration('20261220190000_root_native_snapshot_register.sql'));
    await db.exec(migration('20261221233101_root_snapshot_register_feature_parity.sql'));
    await assert.rejects(call({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({token:'2'.repeat(64)}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({expected:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    await assert.rejects(db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      await tx.query(`select ${s}.private_register_snapshot_receipt_v2($1,$2,$3,null,$4,'10:00',$5,'[]','')`,
        [rid,version,root,date,JSON.stringify(items)]);
    }),/permission denied/);
    await q("update platform_private.tenants set features=features||jsonb_build_object('points',false,'events',false,'calendar',false) where id=$1",[t.id]);
    await assert.rejects(call(),/PLATFORM_FEATURE_DISABLED/);
    await q("update platform_private.tenants set features=features||jsonb_build_object('points',true,'events',true,'calendar',true) where id=$1",[t.id]);
    for(const role of ['anon','authenticated']) await assert.rejects(call({role}),/permission denied/);
    assert.equal((await q('select status from S.booking_receipts where receipt_id=$1',[rid]))[0].status,'awaiting_review');
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where member_id=$1',[m]))[0].n,0);
    await assert.rejects(q(`select S.register_snapshot_receipt_v2($1,$2,$3,null,$4,'10:00',$5,'[]','')`,
      [rid,version,root,date,JSON.stringify(items)]),/ADMIN_REQUIRED/);
    const currentPrice=async()=> (await q('select S.booking_price_resolve($1) p',[svc]))[0].p;
    const prior=await currentPrice();
    await q("select S.booking_price_publish($1,400,null,'native-review-price',$2,$3)",[svc,owner,prior.priceVersion]);
    const asQuote=({priceVersion,priceAmount})=>({serviceId:svc,priceVersion,priceAmount});
    await assert.rejects(call({quote:asQuote(prior)}),/BOOKING_PRICE_CHANGED/);
    assert.equal((await q('select status from S.booking_receipts where receipt_id=$1',[rid]))[0].status,'awaiting_review');
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where member_id=$1',[m]))[0].n,0);
    const result=await call({quote:asQuote(await currentPrice())});
    assert.equal(result.receiptId,rid);
    assert.equal(result.settlement.bookingId,result.bookingId);
    assert.equal(result.settlement.serviceMinutes,30);
    assert.equal((await q('select unit_price_amount from S.booking_items where booking_id=$1 and service_id=$2',[result.bookingId,svc]))[0].unit_price_amount,400);
    const replay=await call();
    assert.equal(replay.bookingId,result.bookingId);
    assert.equal(replay.alreadyApplied,true);
    assert.deepEqual(await q(`select r.status,b.completed_by from S.booking_receipts r join S.bookings b
      on b.id=r.booking_id where r.receipt_id=$1`,[rid]),[{status:'bound',completed_by:root}]);
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where member_id=$1',[m]))[0].n,1);
    // Compare ordinary and native with different synthetic issued claims, but
    // the same canonical service, initial receipt state and redemption rules.
    const event=(await q(`insert into S.event_tickets(event_ticket_id,title,ticket_type,status,starts_on,ends_on,created_by,updated_by)
      values('QA-NATIVE-EVENT','QA event','coupon','active',$1::date,$1::date+2,$2,$2) returning id`,[date,owner]))[0].id;
    const otherService=(await q(`insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by)
      values('QA other service',30,100,'QA',$1) returning id`,[owner]))[0].id;
    const seedTicket=async (suffix,eventId=event)=>{
      const id='BR-'+suffix.repeat(32), claimId='QA-SNAPSHOT-'+suffix, benefits=[{kind:'event',id:claimId}];
      await q(`insert into S.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
        values($1,$2,$3,'coupon','QA event')`,[claimId,eventId,m]);
      const expected=(await q(`insert into S.booking_receipts
        (receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode,requested_benefits)
        values($1,$2,$1,$1,'image/jpeg',100,'awaiting_review','accessible',$3) returning updated_at::text`,[id,m,JSON.stringify(benefits)]))[0].updated_at;
      return {id,expected,benefits,claimId};
    };
    const a=await seedTicket('a');
    await q('update S.event_ticket_settings set max_tickets_per_day=2 where id=1');
    const claimState=async claimId=>(await q('select status from S.event_ticket_claims where claim_id=$1',[claimId]))[0].status;
    // No location proof in a newly inserted receipt.
    await q(`update S.event_tickets set requires_location=true,
      redemption_locations='[{"id":"qa","name":"QA","latitude":25.033,"longitude":121.5654,"radiusMeters":100}]' where id=$1`,[event]);
    await assert.rejects(call(a),/BOOKING_BENEFIT_LOCATION_REQUIRED/);
    await assert.strictEqual(await claimState(a.claimId),'claimed');
    await q(`update S.event_tickets set requires_location=false,redemption_locations='[]',
      required_service_ids=array[$2::uuid] where id=$1`,[event,otherService]);
    await assert.rejects(call(a),/BOOKING_BENEFIT_SERVICE_REQUIRED/);
    assert.strictEqual(await claimState(a.claimId),'claimed');
    assert.deepEqual(await q('select status,booking_id from S.booking_receipts where receipt_id=$1',[a.id]),
      [{status:'awaiting_review',booking_id:null}]);
    await q('update S.event_tickets set required_service_ids=array[$2::uuid] where id=$1',[event,svc]);
    const withTicket=await call(a);
    assert.strictEqual(await claimState(a.claimId),'used');
    const replayTicket=await call(a);
    assert.strictEqual(replayTicket.bookingId,withTicket.bookingId);
    assert.strictEqual(replayTicket.alreadyApplied,true);
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where booking_id=$1',[withTicket.bookingId]))[0].n,1);
    const legacyEvent=(await q(`insert into S.event_tickets(event_ticket_id,title,ticket_type,status,starts_on,ends_on,created_by,updated_by,required_service_ids)
      values('QA-LEGACY-EVENT','QA event','coupon','active',$1::date,$1::date+2,$2,$2,array[$3::uuid]) returning id`,[date,owner,svc]))[0].id;
    const b=await seedTicket('b',legacyEvent);
    const ordinary=(await q(`select S.register_snapshot_receipt_v2($1,$2,$3,null,$4,'13:00',$5,$6,'QA snapshot') r`,
      [b.id,b.expected,owner,date,JSON.stringify(items),JSON.stringify(b.benefits)]))[0].r;
    assert.strictEqual(await claimState(b.claimId),'used');
    assert.strictEqual(ordinary.settlement.serviceMinutes,withTicket.settlement.serviceMinutes);
    assert.strictEqual((await q('select completed_by from S.bookings where id=$1',[ordinary.bookingId]))[0].completed_by,owner);
    // Neither an events-only nor a calendar-only merchant can gain a disabled
    // ledger effect. A neutral receipt should still register when permitted.
    const neutral='BR-'+'c'.repeat(32);
    const neutralVersion=(await q(`insert into S.booking_receipts
      (receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode)
      values($1,$2,$1,$1,'image/jpeg',100,'awaiting_review','accessible') returning updated_at::text`,[neutral,m]))[0].updated_at;
    await q("update platform_private.tenants set features=features||$2::jsonb where id=$1",[t.id,JSON.stringify({points:false,membership:false,calendar:false,events:true})]);
    const request={id:neutral,expected:neutralVersion,time:'16:00'};
    await assert.rejects(call(request),/PLATFORM_FEATURE_DISABLED/);
    assert.deepEqual(await q('select status,booking_id from S.booking_receipts where receipt_id=$1',[neutral]),
      [{status:'awaiting_review',booking_id:null}]);
    await q('update S.booking_services set counts_toward_membership=false where id=$1',[svc]);
    const neutralResult=await call(request);
    assert.equal(neutralResult.receiptId,neutral);
    assert.equal(neutralResult.settlement.serviceMinutes,0);
    assert.deepEqual(neutralResult.settlement.rewards,[]);
    const fresh=await h.approve(owner,'snapshot-fresh');
    assert.notEqual(fresh.runtime_schema,s);
    for (const [fn,sig] of [
      ['private_register_snapshot_receipt_v2','text,timestamptz,text,uuid,date,time,jsonb,jsonb,text'],
      ['private_register_accessible_receipt_with_benefits_request','text,timestamptz,text,uuid,date,time,jsonb,jsonb,text'],
    ]) {
      const name=fresh.runtime_schema+'.'+fn+'('+sig+')';
      const fnCheck=(await db.query("select to_regprocedure($1) is not null as installed, has_function_privilege('service_role',to_regprocedure($1),'execute') as callable",[name])).rows[0];
      assert.deepEqual(fnCheck,{installed:true,callable:false});
    }
    assert.deepEqual(await q('select line_user_id from S.admins where line_user_id=$1',[root]),[]);

    // AC-SNAPSHOT-FIFTH-005: a truly registered snapshot with an already-used
    // ticket must use the existing completed correction transaction, retaining
    // its original receipt and settlement, and applying only the increment.
    await q("update platform_private.tenants set features=features||$2::jsonb where id=$1",[t.id,JSON.stringify({points:true,membership:true,calendar:true,events:true})]);
    await q('update S.booking_services set counts_toward_membership=true where id=$1',[svc]);
    await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
    for(const scope of [s,other.runtime_schema,fresh.runtime_schema])
      await db.exec(`alter table ${scope}.membership_tier_settings add column if not exists friend_booking_bonus_percent integer not null default 0`);
    await db.exec(migration('20261205164555_friend_booking_service_time_bonus.sql').split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
    await db.exec(migration('20261109215000_booking_completion_calendar_bonus.sql'));
    await db.exec(migration('20261205164556_friend_booking_time_settlement.sql'));
    await db.exec(migration('20261221030000_root_native_completed_booking_correct.sql'));
    await db.exec(migration('20261224006800_booking_companion_identity.sql').split('-- Install into tenant write entrypoints')[0]);
    for(const scope of [s,other.runtime_schema,fresh.runtime_schema]){
      await db.exec(`alter table ${scope}.membership_tier_settings add column if not exists companion_booking_bonus_percent integer not null default 0`);
      await db.query('select platform_private.install_booking_companion_columns($1)',[scope]);
    }
    await db.exec(migration('20261224007000_companion_booking_settlement.sql'));
    const target=withTicket.bookingId;
    const linkedReceipt=()=>q('select receipt_id,booking_id,status,object_path,bound_at from S.booking_receipts where receipt_id=$1',[a.id]);
    const originalSettlement=()=>q('select * from S.booking_completion_settlements where booking_id=$1',[target]);
    const oldReceipt=await linkedReceipt(), oldSettlement=await originalSettlement();
    const expected=(await q('select updated_at::text from S.bookings where id=$1',[target]))[0].updated_at;
    const config=(await q('select version from platform_private.tenants where id=$1',[t.id]))[0].version;
    const people=[{position:1,items:[{serviceId:svc,quantity:1,minutes:60}]}];
    const correction=(apply,preview)=>db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      return (await tx.query('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
        [t.slug,hash,target,expected,'QA-ACTUAL-SNAPSHOT-CORRECTION','QA snapshot correction',JSON.stringify(people),apply,preview&&JSON.stringify(preview),config])).rows[0].result;
    });
    const preview=(await correction(false,null)).adjustment;
    assert.equal(preview.serviceMinutesDelta,30);
    assert.deepEqual(await linkedReceipt(),oldReceipt);
    assert.deepEqual(await originalSettlement(),oldSettlement);
    const saved=await correction(true,preview);
    assert.equal(saved.booking.status,'completed');
    assert.equal(saved.adjustment.serviceMinutesDelta,30);
    assert.equal((await correction(true,preview)).adjustment.alreadyApplied,true);
    assert.deepEqual(await linkedReceipt(),oldReceipt);
    assert.deepEqual(await originalSettlement(),oldSettlement);
    assert.equal(await claimState(a.claimId),'used');
    assert.equal((await q('select count(*)::int n from S.booking_completion_adjustments where booking_id=$1',[target]))[0].n,1);
    assert.equal((await q('select count(*)::int n from S.booking_receipts where booking_id=$1',[target]))[0].n,1);
    const ordinaryTarget=ordinary.bookingId;
    const ordinaryReceipt=await q('select receipt_id,booking_id,status,object_path,bound_at from S.booking_receipts where receipt_id=$1',[b.id]);
    const ordinarySettlement=await q('select * from S.booking_completion_settlements where booking_id=$1',[ordinaryTarget]);
    const ordinaryVersion=(await q('select updated_at::text from S.bookings where id=$1',[ordinaryTarget]))[0].updated_at;
    const ordinaryCorrection=async(apply,preview)=>(await q("select S.correct_completed_booking_request($1,$2,$3,'QA-ACTUAL-ORDINARY-SNAPSHOT','QA snapshot correction',$4,$5,$6) result",
      [ordinaryTarget,ordinaryVersion,owner,JSON.stringify(people),apply,preview&&JSON.stringify(preview)]))[0].result;
    const ordinaryPreview=await ordinaryCorrection(false,null);
    assert.equal(ordinaryPreview.serviceMinutesDelta,30);
    assert.equal((await ordinaryCorrection(true,ordinaryPreview)).serviceMinutesDelta,30);
    assert.equal((await ordinaryCorrection(true,ordinaryPreview)).alreadyApplied,true);
    assert.deepEqual(await q('select receipt_id,booking_id,status,object_path,bound_at from S.booking_receipts where receipt_id=$1',[b.id]),ordinaryReceipt);
    assert.deepEqual(await q('select * from S.booking_completion_settlements where booking_id=$1',[ordinaryTarget]),ordinarySettlement);
    assert.equal(await claimState(b.claimId),'used');
    assert.equal((await q('select status from S.bookings where id=$1',[ordinaryTarget]))[0].status,'completed');
    assert.equal((await q('select count(*)::int n from S.booking_completion_adjustments where booking_id=$1',[ordinaryTarget]))[0].n,1);
    assert.equal((await q('select count(*)::int n from S.booking_receipts where booking_id=$1',[ordinaryTarget]))[0].n,1);
  } finally {await db.close();}
});
