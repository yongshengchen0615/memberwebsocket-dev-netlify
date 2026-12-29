const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');

test('root booking tickets are scoped, versioned, and preserve hidden selections without revalidation',async()=>{
  const h=await require('./fixtures/booking-event-setup.cjs')({fullPlatform:true});
  const {db,t,s,q,root,owner,m,make}=h;
  try {
    const other=await h.approve(owner,'benefits-other');
    for(const name of ['20261205163260_root_merchant_entry_read_only.sql','20261205164000_root_merchant_settings_authority.sql',
      '20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
      '20261105044538_booking_item_price_publishing.sql','20261030050000_ticket_booking_service_groups.sql','20261109175000_restore_tenant_ticket_service_groups.sql','20261110184500_general_event_ticket_amount_gate.sql',
      '20261127180000_event_and_activity_booking_usage_rules.sql','20261127181500_tenant_booking_activity_rules.sql','20261127183000_release_pending_party_benefits_on_booking_edit.sql','20261111122500_event_ticket_friend_transfer.sql','20261111122600_event_ticket_friend_transfer_tenant.sql','20261201224000_platform_tenant_feature_entitlements.sql','20261202001000_membership_tier_server_eligibility.sql']) {
      // The reduced October fixture has alternate deletion guard formatting.
      // Keep the real amount and booking functions; skip unrelated delete guards.
      const source=migration(name);
      const sql=name.includes('general_event_ticket_amount_gate')
        ? source.split('    -- Existing normal-booking transactions')[0]+
          '  end loop;\nend;\n$migration$;\ncommit;'
         : name.includes('tenant_booking_activity_rules')
          ? source.slice(0,source.indexOf('  -- Fail before any schema DDL'))+
            source.slice(source.indexOf('  FOR v_schema IN',source.indexOf('      END IF;\n    END LOOP;\n  END LOOP;')+1))
          : name.includes('tenant_feature_entitlements')
            ? source.split('COMMENT ON COLUMN platform_private.tenants.entitlements')[0]
          : name.includes('membership_tier_server_eligibility')
            ? source.split('-- Future tenant provisioning')[0]
            : source;
      await db.exec(name.includes('settings_authority')?sql.split('-- Use the established narrow root summary')[0]:sql);
    }
    await db.exec(migration('20261221020000_root_native_booking_benefits.sql'));
    const hash='b'.repeat(64);
    await db.query(`insert into platform_private.root_native_workbench_sessions
      (session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);
    const id=await make();
    const read=async()=> (await q('select updated_at::text from S.bookings where id=$1',[id]))[0].updated_at;
    const expected=await read();
    const revision=(await q('select version from platform_private.tenants where id=$1',[t.id]))[0].version;
    const call=({booking=id,slug=t.slug,token=hash,version=expected,cfg=revision,role='service_role',selections=[]}={})=>db.transaction(async tx=>{
      assert.ok(['service_role','anon','authenticated'].includes(role));
      await tx.exec('set local role '+role);
      return (await tx.query('select public.platform_root_native_booking_benefits_update($1,$2,$3,$4,$5,$6) result',
        [slug,token,booking,version,JSON.stringify(selections),cfg])).rows[0].result;
    });
    await assert.rejects(call({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({token:'c'.repeat(64)}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({booking:crypto.randomUUID()}),/BOOKING_NOT_FOUND/);
    await assert.rejects(call({version:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    await assert.rejects(call({cfg:revision+1}),/BOOKING_CONFLICT/);
    const phone=await make();
    const phoneVersion=(await q("update S.bookings set request_id='PHONE-QA-'||id where id=$1 returning updated_at::text",[phone]))[0].updated_at;
    await assert.rejects(call({booking:phone,version:phoneVersion}),/BOOKING_NOT_EDITABLE/);
    for(const role of ['anon','authenticated']) await assert.rejects(call({role}),/permission denied/);
    const cancellation=await make();
    const cancelVersion=(await q(`update S.bookings set cancellation_requested_at=now(),
      cancellation_requested_by=$2,cancellation_source_status='pending'
      where id=$1 returning updated_at::text`,[cancellation,h.memberLine]))[0].updated_at;
    await assert.rejects(call({booking:cancellation,version:cancelVersion}),/BOOKING_CANCELLATION_PENDING/);
    const snapshot=await make();
    const snapVersion=(await q("update S.bookings set request_id='receipt-register:'||id where id=$1 returning updated_at::text",[snapshot]))[0].updated_at;
    await assert.rejects(call({booking:snapshot,version:snapVersion}),/BOOKING_NOT_EDITABLE/);
    const ticket=(await q(`insert into S.event_tickets(event_ticket_id,title,ticket_type,status,starts_on,ends_on,created_by,updated_by)
      values('QA-VISIBLE','QA event','lottery','active',current_date-1,current_date+15,$1,$1) returning id`,[owner]))[0].id;
    await q(`insert into S.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title)
        values('QA-CLAIM',$1,$2,'lottery','QA event')`,[ticket,m]);
    // Disabling issuance for a subtype must not invalidate an existing claim.
    await q(`update platform_private.tenants set entitlements=entitlements||'{"disabledEventTicketTypes":["lottery"]}'::jsonb where id=$1`,[t.id]);
    const receiptId='BR-'+'e'.repeat(32);
    // An ordinary appointment with an uploaded receipt is not a standalone
    // snapshot appointment and remains eligible for ticket changes.
    await q(`insert into S.booking_receipts
      (receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,booking_id)
      values($1,$2,$1,$1,'image/jpeg',100,'awaiting_review',$3)`,[receiptId,m,id]);
    const selections=[{kind:'event',id:'QA-CLAIM'}];
    await q(`update S.event_tickets set min_booking_amount_mode='total',min_booking_amount=1000000 where id=$1`,[ticket]);
    await assert.rejects(call({selections}),/BOOKING_BENEFIT_AMOUNT_REQUIRED/);
    await q(`update S.event_tickets set min_booking_amount_mode='none',min_booking_amount=0 where id=$1`,[ticket]);
    await assert.rejects(call({selections:[...selections,...selections]}),/INVALID_BOOKING_BENEFITS/);
    const saved=await call({selections});
    assert.equal(saved.bookingId,id);
    assert.deepEqual(Object.keys(saved).sort(),['bookingId','updatedAt']);
    await assert.rejects(call(),/BOOKING_CONFLICT/);
    const before=(await q("select id,selected_at::text,status,benefit_ref from S.booking_benefit_selections where booking_id=$1",[id]))[0];
    await q("update platform_private.tenants set features=jsonb_set(features,'{events}','false') where id=$1",[t.id]);
    await q(`update S.event_tickets set min_booking_amount_mode='total',min_booking_amount=1000000 where id=$1`,[ticket]);
    await assert.rejects(call({selections,version:await read()}),/PLATFORM_FEATURE_DISABLED/);
    await call({version:await read()});
    assert.deepEqual(await q("select id,selected_at::text,status,benefit_ref from S.booking_benefit_selections where booking_id=$1",[id]),[before]);
    assert.deepEqual(await q(`select actor_role,actor_line_user_id,metadata->>'authority' authority from S.booking_audit_events
      where action='BOOKING_BENEFITS_UPDATED' and target_id=$1 order by id`,[id]),
      Array.from({length:2},()=>({actor_role:'system',actor_line_user_id:root,authority:'platform-root'})));
    assert.deepEqual(await q(`select detail from platform_private.audit_events
      where tenant_id=$1 and action='ROOT_BOOKING_BENEFITS_UPDATED'`,[t.id]),[{detail:{bookingId:id}},{detail:{bookingId:id}}]);
  }finally{await db.close();}
});
