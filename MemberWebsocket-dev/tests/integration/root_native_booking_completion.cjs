const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const migration = name => fs.readFileSync(path.resolve(__dirname, '../../supabase/migrations', name), 'utf8');

test('selected root can settle a confirmed member booking exactly once through canonical settlement', async () => {
  const h = await require('./fixtures/booking-event-setup.cjs')({ fullPlatform: true });
  const { db, t, s, root, owner, q, make, tech, m, memberLine } = h;
  try {
    const other = await h.approve(owner, 'settlement-other');
    await db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
    await db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
    for (const script of ['20261205164210_root_native_workbench_authority.sql',
      '20261205164220_root_native_workbench_handoff.sql']) {
      await db.exec(migration(script));
    }
    const guard = migration('20261205161900_technician_booking_completion.sql');
    await db.exec(guard.slice(guard.indexOf('create function platform_private.assert_technician_booking_settlement_features('),
      guard.indexOf('create function public.platform_technician_booking_workspace(')));
    await db.exec(`alter table ${s}.bookings
      add column if not exists cancellation_requested_at timestamptz,
      add column if not exists cancellation_reviewed_at timestamptz;
      alter table ${s}.booking_participants add column if not exists gender text,add column if not exists member_note text`);
    const hash = 'a'.repeat(64);
    await db.query(`insert into platform_private.root_native_workbench_sessions
       (session_hash,actor,issued_at,tenant_id,surface,expires_at)
       values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`, [hash, root, t.id]);
    const id = await make();
    await q('update S.booking_settings set primary_technician_id=$1 where id=1', [tech]);
    await q('update S.booking_participants set technician_id=$2 where booking_id=$1', [id, tech]);
    const version = (await q("update S.bookings set status='confirmed' where id=$1 returning updated_at::text", [id]))[0].updated_at;
    // Baseline must fail because the native transaction isn't available yet.
    await db.exec(migration('20261205164480_confirm_disabled_member_booking_settlement.sql').split('do $upgrade$')[0]);
    for (const dbSchema of [s, other.runtime_schema]) {
      await db.exec(`alter table ${dbSchema}.booking_completion_settlements add column if not exists correction_context jsonb`);
      await db.query('select platform_private.install_disabled_member_booking_settlement($1)', [dbSchema]);
    }
    const file = path.resolve(__dirname, '../../supabase/migrations/20261220153500_root_native_booking_completion.sql');
    if (fs.existsSync(file)) await db.exec(fs.readFileSync(file, 'utf8'));
    const call = ({ slug = t.slug, token = hash, booking = id, expected = version, note = '確認完成', disabled = false } = {}) =>
      db.transaction(async tx => {
        await tx.exec('set local role service_role');
        return (await tx.query('select public.platform_root_native_booking_complete($1,$2,$3,$4,$5,$6) result',
          [slug, token, booking, expected, note, disabled])).rows[0].result;
      });
    if (!fs.existsSync(file)) await call();
    await assert.rejects(call({ slug: other.slug }), /WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({ token: 'b'.repeat(64) }), /WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({ booking: crypto.randomUUID() }), /BOOKING_NOT_FOUND/);
    await assert.rejects(call({ expected: '2020-01-01T00:00:00Z' }), /BOOKING_CONFLICT/);
    await assert.rejects(call({ note: 'x'.repeat(501) }), /PLATFORM_INVALID_INPUT/);
    assert.equal((await q("select count(*)::int n from S.admins where line_user_id=$1", [root]))[0].n, 0);
    const scopedFeature = (feature, enabled) => q(
      'update platform_private.tenants set features=jsonb_set(features,array[$2::text],to_jsonb($3::boolean)) where id=$1',
      [t.id, feature, enabled]);
    await scopedFeature('booking', false);
    await assert.rejects(call(), /PLATFORM_FEATURE_DISABLED/);
    await scopedFeature('booking', true);
    await scopedFeature('membership', false);
    await assert.rejects(call(), /FEATURE_DISABLED/);
    await scopedFeature('membership', true);
    const cancelVersion = (await q("update S.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status='confirmed' where id=$1 returning updated_at::text", [id,memberLine]))[0].updated_at;
    await assert.rejects(call({ expected: cancelVersion }), /BOOKING_CANCELLATION_PENDING/);
    const readyVersion = (await q("update S.bookings set cancellation_requested_at=null,cancellation_requested_by=null,cancellation_source_status=null,cancellation_reviewed_at=now(),cancellation_reviewed_by=$2,cancellation_decision='rejected' where id=$1 returning updated_at::text", [id,owner]))[0].updated_at;
    await q(`insert into S.booking_receipts(receipt_id,booking_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status)
      values('QA-ROOT-RECEIPT',$1,$2,'QA-ROOT-RECEIPT-REQ','qa/root-receipt','image/jpeg',100,'awaiting_review')`, [id, m]);
    const preview = ({slug=t.slug, token=hash, booking=id, expected=readyVersion} = {}) => db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      return (await tx.query('select public.platform_root_native_booking_completion_preview($1,$2,$3,$4) result',
        [slug,token,booking,expected])).rows[0].result;
    });
    await assert.rejects(preview({ slug: other.slug }), /WORKBENCH_SESSION_INVALID/);
    await assert.rejects(preview({ expected: '2020-01-01T00:00:00Z' }), /BOOKING_CONFLICT/);
    const read = await preview();
    assert.equal(read.booking.bookingId,id);
    assert.equal(read.booking.status,'confirmed');
    assert.equal(read.group.participants.length,1);
    assert.equal(read.group.participants[0].items[0].unitDurationMinutes,30);
    assert.equal(read.group.participants[0].items[0].unitPriceAmount,100);
    assert.equal(Object.hasOwn(read.booking,'memberId'),false);
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where booking_id=$1',[id]))[0].n,0);
    const result = await call({ expected: readyVersion });
    assert.deepEqual(result.booking, { bookingId: id, status: 'completed' });
    assert.equal(result.settlement.serviceMinutes, 30);
    assert.equal(result.receiptId, 'QA-ROOT-RECEIPT');
    const tenantAudits=async booking=>await q(`select action,actor_role,actor_line_user_id from S.audit_logs
      where target_type='booking' and target_id=$1 and action in ('admin.booking.receipt.confirm','admin.booking.complete.disabled_member')
      order by action`,[booking]);
    assert.deepEqual(await tenantAudits(id),[{action:'admin.booking.receipt.confirm',actor_role:'platform-root',actor_line_user_id:root}]);
    assert.equal((await q('select status from S.booking_receipts where booking_id=$1', [id]))[0].status, 'bound');
    assert.deepEqual(await q("select channel,recipient from S.notice_outbox where booking_id=$1 and event_key like '%:completed:%'", [id]),
      [{ channel: 'member', recipient: memberLine }]);
    assert.equal((await q('select completed_by from S.bookings where id=$1', [id]))[0].completed_by, root);
    await assert.rejects(call({ expected: readyVersion }), /BOOKING_CONFLICT/);
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where booking_id=$1', [id]))[0].n, 1);
    assert.equal((await q("select count(*)::int n from platform_private.audit_events where action='ROOT_BOOKING_COMPLETED' and actor=$1 and detail->>'bookingId'=$2", [root,id]))[0].n, 1);
    const second = await make();
    const secondVersion = (await q("update S.bookings set status='confirmed' where id=$1 returning updated_at::text", [second]))[0].updated_at;
    const plain = await call({ booking: second, expected: secondVersion });
    assert.equal(plain.booking.bookingId, second);
    assert.equal(plain.receiptId, '');
    assert.equal((await q("select status from S.bookings where id=$1", [second]))[0].status, 'completed');
    const third = await make();
    const thirdVersion = (await q("update S.bookings set status='confirmed' where id=$1 returning updated_at::text", [third]))[0].updated_at;
    const thirdCall = (disabled = false) => call({ booking: third, expected: thirdVersion, disabled });
    await assert.rejects(thirdCall(true), /BOOKING_DISABLED_MEMBER_STATE_CHANGED/);
    const ledger = async () => (await q(`select
      (select count(*)::int from S.service_time_entries where member_id=$1) as time,
      (select count(*)::int from S.point_entries where member_id=$1) as points`, [m]))[0];
    const before = await ledger();
    await q("update S.members set status='disabled' where id=$1", [m]);
    await q(`insert into S.booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,status)
      values($1,$2,'points','QA-DISABLED-PENDING','pending')`, [third,m]);
    await q(`insert into S.booking_receipts(receipt_id,booking_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status)
      values('QA-ROOT-DISABLED',$1,$2,'QA-ROOT-DISABLED-REQ','qa/root-disabled','image/jpeg',100,'awaiting_review')`, [third,m]);
    await assert.rejects(thirdCall(), /BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED/);
    await assert.rejects(q("select S.admin_confirm_disabled_booking_completion($1,$2,$3,'QA')", [third,thirdVersion,root]), /ADMIN_REQUIRED/);
    assert.equal((await q('select status from S.booking_receipts where booking_id=$1', [third]))[0].status, 'awaiting_review');
    const disabled = await thirdCall(true);
    assert.equal(disabled.receiptId, 'QA-ROOT-DISABLED');
    assert.deepEqual(await tenantAudits(third),['admin.booking.complete.disabled_member','admin.booking.receipt.confirm']
      .map(action=>({action,actor_role:'platform-root',actor_line_user_id:root})));
    assert.equal(disabled.settlement.memberRewardsSkipped, true);
    assert.equal(disabled.settlement.serviceMinutes, 0);
    assert.deepEqual(disabled.settlement.rewards, []);
    assert.deepEqual(disabled.settlement.redemptions, []);
    assert.equal((await q("select status from S.booking_benefit_selections where booking_id=$1", [third]))[0].status, 'cancelled');
    assert.equal((await q("select status from S.members where id=$1", [m]))[0].status, 'disabled');
    assert.equal((await q('select status from S.booking_receipts where booking_id=$1', [third]))[0].status, 'bound');
    assert.equal((await q('select completed_by from S.bookings where id=$1', [third]))[0].completed_by, root);
    await assert.rejects(thirdCall(true), /BOOKING_CONFLICT/);
    assert.deepEqual(await ledger(), before);
    await q("update S.members set status='active' where id=$1", [m]);
    const fourth = await make();
    const fourthVersion = (await q("update S.bookings set status='confirmed' where id=$1 returning updated_at::text", [fourth]))[0].updated_at;
    await q("update S.members set status='disabled' where id=$1", [m]);
    await db.query('select platform_private.install_shared_disabled_member_settlement($1)', [s]);
    const merchant = (await q("select S.admin_confirm_disabled_booking_completion($1,$2,$3,'QA') result", [fourth,fourthVersion,owner]))[0].result;
    assert.equal(merchant.settlement.memberRewardsSkipped, true);
    assert.deepEqual(await tenantAudits(fourth),[{action:'admin.booking.complete.disabled_member',actor_role:'admin',actor_line_user_id:owner}]);
    assert.equal((await q('select completed_by from S.bookings where id=$1', [fourth]))[0].completed_by, owner);
    assert.deepEqual(await ledger(), before);
    for (const role of ['anon','authenticated','service_role']) {
      const row = (await q("select has_function_privilege($1,'platform_private.settle_disabled_member_booking(text,uuid,timestamptz,text,text,boolean)','execute') allowed", [role]))[0];
      assert.equal(row.allowed,false);
    }
    await db.query("update platform_private.root_native_workbench_sessions set expires_at=clock_timestamp()-interval '1 second' where session_hash=$1", [hash]);
    await assert.rejects(call({ booking: second, expected: secondVersion }), /WORKBENCH_SESSION_INVALID/);
    const fn = 'public.platform_root_native_booking_complete(text,text,uuid,timestamptz,text,boolean)';
    for (const role of ['anon','authenticated','service_role']) {
      const row = (await q("select has_function_privilege($1,$2,'execute') allowed", [role, fn]))[0];
      assert.equal(row.allowed, role === 'service_role');
    }
  } finally {
    await db.close();
  }
});
