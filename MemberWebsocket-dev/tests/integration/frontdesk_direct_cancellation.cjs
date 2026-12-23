const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./business-platform-fixture.cjs');

const owner = 'U' + '2'.repeat(32);
const memberActor = 'U' + '3'.repeat(32);
const intruder = 'U' + '5'.repeat(32);
const staff = 'U' + '4'.repeat(32);
const channel = '2010999999';
const migrations = path.join(__dirname, '../../supabase/migrations');

async function migration(db, filename) {
  await db.exec(fs.readFileSync(path.join(migrations, filename), 'utf8'));
}

// Install the exact paired-insert guard contracts from their earlier migrations
// into a tenant already provisioned by this isolated suite. The actual release
// sequence installed these before the new direct-cancel migration. Rebuilding
// notice_enqueue from the generic template would erase both guards.
async function installExistingPairedNoticeGuards(db, schema) {
  for (const [filename, name] of [
    ['20261121120000_frontdesk_rejection_line_details.sql', 'frontdesk_paired_phone_source'],
    ['20261122183000_admin_rejection_frontdesk_line_scope.sql', 'admin_paired_walkin_source'],
  ]) {
    const sql = fs.readFileSync(path.join(migrations, filename), 'utf8');
    const start = sql.indexOf('create or replace function platform_private.' + name + '(');
    const revoke = sql.indexOf('revoke all on function platform_private.' + name + '(', start);
    const end = sql.indexOf(';', revoke);
    assert.ok(start >= 0 && revoke > start && end > revoke, 'production guard source exists: ' + name);
    await db.exec(sql.slice(start, end + 1));
  }
  const getDefinition = async () => (await db.query(
    "select pg_get_functiondef(to_regprocedure(format('%I.notice_enqueue()', $1::text))) as definition",
    [schema],
  )).rows[0].definition;
  const original = await getDefinition();
  const marker = "begin\n  if TG_OP = 'INSERT' then";
  assert.equal(original.split(marker).length - 1, 1, 'tenant INSERT guard anchor is unique');
  const guarded = original.replace(marker, `begin
  if TG_OP = 'INSERT' and
     (platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null
       or platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null)
    then return null;end if;
  if TG_OP = 'INSERT' then`);
  await db.exec(guarded);
  const installed = await getDefinition();
  assert.match(installed, /platform_private\.frontdesk_paired_phone_source\(TG_TABLE_SCHEMA/);
  assert.match(installed, /platform_private\.admin_paired_walkin_source\(TG_TABLE_SCHEMA/);
  return getDefinition;
}

for (const memberDirect of [false,true]) test(
  memberDirect ? 'AC-001..007: member direct cancellation is independent of frontdesk and admin-only'
    : 'AC-002..004, AC-007: legacy frontdesk direct cancellation is tenant-authorized, atomic and idempotent',
  async () => {
  const h = await fixture({beforeWebhookMigration:true});
  try {
    const tenant = await h.approve(owner, 'cancel-desk-shop');
    const schema = tenant.runtime_schema;
    const q = async (sql, args = []) => (await h.db.query(sql.replaceAll('S.', schema + '.'), args)).rows;
    const invoke = async (name, args) =>
      (await h.db.query('select public.' + name + '(' + args.map((_, i) => '$' + (i + 1)).join(',') + ') result', args)).rows[0].result;

    // Reuse the complete, real frontdesk deployment prerequisites from the
    // existing isolated integration suite. No real member or service is used.
    await h.db.exec('alter table ' + schema + ".booking_participants add column if not exists member_note text not null default ''");
    await migration(h.db, '20261026050904_line_webhook.sql');
    await migration(h.db, '20261118122150_frontdesk_booking_access.sql');
    await migration(h.db, '20261118190000_frontdesk_safeupdate_projection.sql');
    await migration(h.db, '20261119150000_frontdesk_independent_feature_grant.sql');
    await migration(h.db, '20261120114500_frontdesk_line_booking_details.sql');
    await migration(h.db, '20261120143000_frontdesk_sync_admin_confirmation.sql');
    await migration(h.db, '20261120170000_frontdesk_confirm_line_individual_totals.sql');
    const installedNoticeDefinition = await installExistingPairedNoticeGuards(h.db, schema);
    await migration(h.db, '20261124175200_frontdesk_direct_member_cancellation.sql');
    const retainedDefinition = await installedNoticeDefinition();
    assert.match(retainedDefinition, /platform_private\.frontdesk_paired_phone_source\(TG_TABLE_SCHEMA/,
      'existing frontdesk paired-rejection suppression survives direct-cancel migration');
    assert.match(retainedDefinition, /platform_private\.admin_paired_walkin_source\(TG_TABLE_SCHEMA/,
      'existing admin paired-rejection suppression survives direct-cancel migration');
    assert.match(retainedDefinition, /cancellation_reviewed_by = 'system:frontdesk'/,
      'direct-cancellation fanout is added without replacing the guards');

    // Exercise production direct-cancel SQL and the real technician outbox
    // trigger in the same disposable tenant, without sending to LINE.
    await h.db.exec(`
     create table platform_private.technician_routes(tenant_id uuid,messaging_channel_id text,envelope jsonb,config jsonb);
     create table platform_private.technician_applications(id uuid,tenant_id uuid,technician_id uuid,login_channel_id text,
       line_user_id text,status text,version int,proof_revision int,proof_channel_id text);
     create function public.platform_technician_credentials(uuid,text,int) returns jsonb language sql as
       $$select jsonb_build_object('envelope',jsonb_build_object('fixture',true))$$;
    `);
    await q('alter table S.notice_outbox drop constraint notice_outbox_channel_check');
    await q("alter table S.notice_outbox add constraint notice_outbox_channel_check check(channel in ('admin','member','frontdesk','technician'))");
    for(const f of ['20261205110000_technician_scoped_booking_cards.sql','20261205153000_technician_booking_contact_name.sql','20261205161400_technician_member_cancellation_notice.sql'])await migration(h.db,f);
    const member = (await q(
      "insert into S.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account) values($1,'CANCEL-M','ABCD654321','active','active',true) returning id",
      [memberActor]))[0].id;
    await q('update S.members set is_test_account=false where id=$1', [member]);
    await q("update S.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
    await q("insert into S.booking_service_types(name)values('CANCEL-TYPE')");
    const service = (await q(
      "insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('CANCEL SERVICE',30,100,'CANCEL-TYPE',$1) returning id",
      [owner]))[0].id;
    const makeBooking = async (technicianId = null) => (await q(
      "select (S.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'')).id id",
      ['CANCEL-' + crypto.randomUUID(), member, [{ technicianId, items: [{ serviceId: service, quantity: 1 }] }]]
    ))[0].id;
    const callCancel = (booking, actor = memberActor, memberId = member, tenantId = tenant.id, revision = null) =>
      invoke('platform_member_direct_cancel_booking', [tenantId, booking, memberId, actor, revision]);

    let booking = await makeBooking();
    if (memberDirect) {
      const legacy=await makeBooking();
      await q("update S.bookings set cancellation_requested_at=clock_timestamp(),cancellation_requested_by=$2,cancellation_source_status='pending' where id=$1",[legacy,memberActor]);
      const legacyBefore=(await q('select * from S.bookings where id=$1',[legacy]))[0];
      const confirmedLegacy=await makeBooking();
      await q("update S.bookings set status='confirmed',confirmed_at=clock_timestamp(),confirmed_by=$2 where id=$1",[confirmedLegacy,owner]);
      await q("update S.bookings set cancellation_requested_at=clock_timestamp(),cancellation_requested_by=$2,cancellation_source_status='confirmed' where id=$1",[confirmedLegacy,memberActor]);
      const historical=await makeBooking();
      await q("update S.bookings set status='cancelled',cancelled_at=clock_timestamp(),cancelled_by=$2 where id=$1",[historical,owner]);
      const historicalBefore=(await q('select * from S.bookings where id=$1',[historical]))[0];
      // Exercise actual deployed claim wrapper chain, not only original
      // template. Extract installers as in technician_booking_notices.cjs.
      await migration(h.db,'20261205162650_keep_technician_cancellation_in_dispatch.sql');
      const editClaims=fs.readFileSync(path.join(migrations,'20261212031855_admin_booking_edit_technician_notices.sql'),'utf8');
      await h.db.exec(editClaims.slice(editClaims.indexOf('create function platform_private.install_admin_tech_claim_compat'),
        editClaims.indexOf('-- Install after the existing hardened provisioner')));
      await h.db.query('select platform_private.install_admin_tech_claim_compat($1)',[schema]);
      const cancelClaims=fs.readFileSync(path.join(migrations,'20261215103001_admin_booking_cancel_claim_compat.sql'),'utf8');
      await h.db.exec(cancelClaims.slice(0,cancelClaims.indexOf('do $install$')));
      await h.db.query('select platform_private.install_admin_cancel_claim_compat($1)',[tenant.id]);
      // Represent a previous send attempt with an expired lease. Leave its
      // evidence untouched at cleanup, and skip it on the next worker claim.
      await q("update S.notice_outbox set status='sending',attempt_count=1,first_attempt_at=clock_timestamp()-interval '1 minute',next_attempt_at=clock_timestamp()-interval '1 second' where booking_id=$1 and event_key like '%:cancellation_requested:%'",[confirmedLegacy]);
      await migration(h.db,'20261222084300_member_direct_cancellation_admin_only.sql');
      // New grace applies to direct cancellation only while policy is enabled.
      // Seed elapsed synthetic appointments; restore booking creation guards
      // before exercising the real cancellation transaction.
      const makeElapsed=async minutes=>{
        const id=await makeBooking();
        await h.db.transaction(async tx=>{
          await tx.exec(`alter table ${schema}.bookings disable trigger booking_enforce_advance_window;
            alter table ${schema}.bookings disable trigger bookings_zz_enforce_live_clock`);
          await tx.query(`with t as (select date_bin(interval '5 minutes',clock_timestamp() at time zone 'Asia/Taipei','2000-01-01'::timestamp)-make_interval(mins=>$2::int) ts)
            update ${schema}.bookings b set booking_date=t.ts::date,start_time=t.ts::time,
            end_time=(t.ts+make_interval(mins=>b.total_duration_minutes))::time from t where b.id=$1`,[id,minutes]);
          await tx.exec('set constraints all immediate');
          await tx.exec(`alter table ${schema}.bookings enable trigger booking_enforce_advance_window;
            alter table ${schema}.bookings enable trigger bookings_zz_enforce_live_clock`);
        });
        return id;
      };
      const within=await makeElapsed(5),late=await makeElapsed(20);
      await q("update S.booking_no_show_policy set enabled=true,threshold_count=3,lookback_days=90,duration_count=2,duration_unit='weeks',grace_minutes=15,contact_text='fixture'");
      const graceMigration=path.join(migrations,'20261223070300_member_cancel_no_show_grace.sql');
      if(fs.existsSync(graceMigration))await migration(h.db,path.basename(graceMigration));
      const direct=(await h.db.query("select pg_get_functiondef('public.platform_member_direct_cancel_booking(uuid,uuid,uuid,text,timestamptz)'::regprocedure) d")).rows[0].d;
      const bookingLock=direct.indexOf('where id=$1 and member_id=$2 for update'),memberLock=direct.indexOf("membership_status=''active'' for share");
      assert.ok(bookingLock>0&&memberLock>bookingLock,'cancellation takes booking before member lock, matching no-show restore');
      assert.equal((await callCancel(within)).status,'cancelled','member can cancel within configured grace');
      await assert.rejects(callCancel(late),/BOOKING_TIME_PASSED/);
      assert.equal((await q('select status from S.bookings where id=$1',[late]))[0].status,'pending','late cancellation is not itself a no-show');
      assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1',[late]))[0].n,0);
      await q("update S.booking_no_show_policy set enabled=false");
      const off=await makeElapsed(5);
      await assert.rejects(callCancel(off),/BOOKING_TIME_PASSED/,'disabled policy keeps existing cancellation cutoff');
      // The real relay event trigger reads the booking row at audit insert.
      // A cancellation audit before the status update cannot retract an
      // unsent creation job, even though the member cancellation commits.
      await h.db.exec(`create table S.relay_audit_observer(booking_id uuid primary key,observed_status text);
       create function S.observe_cancel_audit() returns trigger language plpgsql security definer set search_path='' as $$
       begin if new.action='BOOKING_CANCELLED_DIRECT' then
        insert into S.relay_audit_observer select id,status from S.bookings where id=new.target_id::uuid;
       end if;return new;end $$;
       create trigger observe_cancel_audit after insert on S.booking_audit_events
       for each row execute function S.observe_cancel_audit()`.replaceAll('S.',schema+'.'));

      const closedLegacy=(await q('select * from S.bookings where id=$1',[legacy]))[0];
      assert.equal(closedLegacy.status,legacyBefore.status,'migration preserves original booking state');
      assert.equal(closedLegacy.cancellation_requested_at,null,'withdrawal removes the active request pointer so reminders and calendars resume');
      assert.equal(closedLegacy.cancellation_requested_by,null);
      assert.equal(closedLegacy.cancellation_source_status,null);
      const oldAudit=(await q("select metadata from S.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLATION_REQUEST_WITHDRAWN'",[legacy]))[0].metadata;
      assert.equal(new Date(oldAudit.requestedAt).toISOString(),new Date(legacyBefore.cancellation_requested_at).toISOString());
      assert.equal(oldAudit.requestedBy,legacyBefore.cancellation_requested_by);
      assert.equal(oldAudit.sourceStatus,legacyBefore.cancellation_source_status);
      assert.equal(oldAudit.bookingStatus,legacyBefore.status);
      assert.equal(closedLegacy.cancellation_reviewed_by,'system:legacy-request-withdrawn');
      assert.ok(closedLegacy.cancellation_reviewed_at);
      assert.equal(closedLegacy.cancellation_decision,null,'not approved, rejected, or cancelled');
      const confirmedClosed=(await q('select * from S.bookings where id=$1',[confirmedLegacy]))[0];
      assert.equal(confirmedClosed.status,'confirmed','confirmed booking remains confirmed');
      assert.equal(confirmedClosed.cancellation_source_status,null);
      assert.equal(confirmedClosed.cancellation_requested_at,null,'confirmed historical withdrawal is reminder-eligible again');
      assert.equal(confirmedClosed.cancellation_reviewed_by,'system:legacy-request-withdrawn');
      assert.deepEqual((await q("select status from S.notice_outbox where booking_id=$1 and event_key like '%:cancellation_requested:%'",[confirmedLegacy])).map(x=>x.status),['sending'],'prior in-flight outcome retained until current lease recovery');
      await q('update S.notice_config set enabled=true');
      const claimed=await q('select * from S.claim_booking_notifications_v3(20)');
      assert.ok(!claimed.some(x=>x.booking_id===confirmedLegacy && x.event_key.includes(':cancellation_requested:')),'expired legacy request cannot be sent again');
      assert.deepEqual((await q("select status from S.notice_outbox where booking_id=$1 and event_key like '%:cancellation_requested:%'",[confirmedLegacy])).map(x=>x.status),['skipped']);
      await q('update S.notice_config set enabled=false');
      assert.deepEqual((await q('select * from S.bookings where id=$1',[historical]))[0],historicalBefore,'actual cancellation history untouched');
      assert.equal((await q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLATION_REQUEST_WITHDRAWN'",[legacy]))[0].n,1);
      assert.deepEqual((await q("select status from S.notice_outbox where booking_id=$1 and event_key like '%:cancellation_requested:%'",[legacy])).map(x=>x.status),['skipped']);
      assert.equal((await q("select count(*)::int n from S.admin_booking_notifications where booking_id=$1 and kind='cancellation_requested'",[legacy]))[0].n,1,'admin historical request entry retained');
      assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and event_key like '%:cancelled:%'",[legacy]))[0].n,0,'withdrawal does not send cancellation notice');
      assert.equal((await callCancel(booking)).status,'cancelled','no frontdesk grant is required');
      assert.equal((await q('select status from S.bookings where id=$1',[legacy]))[0].status,'pending','unrelated direct cancel leaves earlier request booking untouched');
      await assert.rejects(q("select S.request_booking_cancellation($1,$2,$3,$4)",[legacy,member,memberActor,closedLegacy.updated_at]),/CANCELLATION_APPROVAL_RETIRED/,'old request API cannot reopen withdrawn application');
      await assert.rejects(q("select S.review_booking_cancellation($1,$2,$3,'approved')",[legacy,closedLegacy.updated_at,owner]),/CANCELLATION_NOT_PENDING/,'old admin review cannot approve withdrawn application');
      assert.equal((await callCancel(legacy,memberActor,member,tenant.id,closedLegacy.updated_at)).status,'cancelled','only explicit member cancellation resolves that request');
      assert.equal((await callCancel(legacy)).alreadyCancelled,true);
      const other=await h.approve('U'+'6'.repeat(32),'second-cancel-shop');
      assert.match((await h.db.query("select pg_get_functiondef(to_regprocedure(format('%I.notice_enqueue()', $1::text))) as definition",[other.runtime_schema])).rows[0].definition,/system:member-direct/,'future merchant receives updated notice template');
      await assert.rejects(callCancel(booking,memberActor,member,other.id),/MEMBERSHIP_REQUIRED/,'other business cannot act on member');
      booking = await makeBooking();
    } else await assert.rejects(callCancel(booking), /FRONTDESK_UNAVAILABLE/,
      'no super-admin grant cannot be used to cancel directly');

    await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1", [tenant.id]);
    if (memberDirect) {
      assert.equal((await callCancel(booking)).status,'cancelled','frontdesk configuration is not required');
      booking=await makeBooking();
    } else await assert.rejects(callCancel(booking), /FRONTDESK_DIRECT_CANCELLATION_DISABLED/,
      'grant alone is insufficient without a configured merchant frontdesk');

    const config = { loginChannelId: channel, liffId: channel + '-desk', messagingChannelId: '2010888888',
      oaId: '@desk', enabled: true, expectedVersion: 1,
      envelope: { version: 1, iv: 'a'.repeat(16), data: 'b'.repeat(48) } };
    const admin = (action, body = {}) => invoke('platform_frontdesk_admin',
      [owner, tenant.id, new Date().toISOString(), action,
        { requestId: crypto.randomUUID(), payloadHash: 'a'.repeat(64), ...body }]);
    const req = (action, body = {}) => invoke('platform_frontdesk_request',
      [tenant.id, staff, channel, new Date().toISOString(), action, body]);
    await admin('settings.save', config);
    await req('apply', { displayName: '櫃檯同仁', oaVerified: true,
      verifiedMessagingChannelId: '2010888888', verifiedConfigRevision: 2 });
    const staffRecord = (await admin('get')).staff[0];
    await admin('staff.save', {
      staffId: staffRecord.id, expectedVersion: staffRecord.version,
      status: 'approved', permissionMode: 'notify_only',
    });

    const before = (await q('select * from S.bookings where id=$1', [booking]))[0];
    await assert.rejects(callCancel(booking, intruder), /MEMBERSHIP_REQUIRED/,
      'another LINE principal cannot claim the member identity');
    await assert.rejects(callCancel(booking, memberActor, crypto.randomUUID()), /MEMBERSHIP_REQUIRED/,
      'an unrelated member id cannot be used');
    await assert.rejects(callCancel(booking, memberActor, member, tenant.id, new Date(0).toISOString()),
      /BOOKING_CONFLICT/, 'stale cancellation revision must be rejected');

    const result = await callCancel(booking, memberActor, member, tenant.id, before.updated_at);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.alreadyCancelled, false);
    const after = (await q('select * from S.bookings where id=$1', [booking]))[0];
    assert.equal(after.status, 'cancelled');
    assert.equal(after.cancelled_by, memberActor);
    assert.equal(after.cancellation_decision, 'approved');
    assert.equal(after.cancellation_reviewed_by, memberDirect ? 'system:member-direct' : 'system:frontdesk');
    assert.ok(after.cancellation_requested_at && after.cancellation_reviewed_at);
    const notices = await q("select channel,event_key from S.notice_outbox where booking_id=$1 and event_key like '%:cancelled:%'", [booking]);
    assert.ok(notices.some(n => n.channel === 'admin'), 'administrator cancellation notice queued');
    if (memberDirect) assert.deepEqual(notices.map(n=>n.channel),['admin'],'only original administrator receives direct cancellation');
    else assert.ok(notices.some(n => n.channel === 'frontdesk'), 'frontdesk cancellation notice queued');
    const audit = await q("select action,actor_role from S.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLED_DIRECT'", [booking]);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_role, 'member');
    if(memberDirect) assert.deepEqual(await q('select observed_status from S.relay_audit_observer where booking_id=$1',[booking]),
      [{observed_status:'cancelled'}], 'relay audit sees committed cancelled state in the same transaction');


    const repeated = await callCancel(booking);
    assert.equal(repeated.alreadyCancelled, true);
    assert.equal((await q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_CANCELLED_DIRECT'", [booking]))[0].n, 1);
    assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and event_key like '%:cancelled:%'", [booking]))[0].n, notices.length);
    await assert.rejects(
      invoke('platform_member_direct_cancel_booking', [tenant.id, booking, member, intruder, null]),
      /MEMBERSHIP_REQUIRED/, 'idempotent reply must not bypass principal check');

    const techLine='U'+'b'.repeat(32), otherTechLine='U'+'c'.repeat(32);
    const techs=(await q("insert into S.booking_technicians(name) values('已分配'),('未分配') returning id")).map(x=>x.id);
    for(const [index,recipient] of [techLine,otherTechLine].entries())await q(
      "insert into platform_private.technician_applications values(gen_random_uuid(),$1,$2,'2010888877',$3,'approved',1,1,'2010888878')",
      [tenant.id,techs[index],recipient]);
    await q("insert into platform_private.technician_routes values($1,'2010888878','{\"fixture\":true}','{\"enabled\":true,\"loginChannelId\":\"2010888877\",\"revision\":1,\"identityRevision\":1}')",[tenant.id]);
    const withTech=await makeBooking(techs[0]);
    const ownJobs=()=>q("select id,recipient from S.notice_outbox where booking_id=$1 and channel='technician'",[withTech]);
    assert.deepEqual(await ownJobs(),[],'a pending hold does not send a confirmation');
    assert.equal((await callCancel(withTech)).status,'cancelled');
    const jobs=await ownJobs();
    if (memberDirect) assert.deepEqual(jobs,[],'member-direct event never notifies technician');
    else {
    assert.deepEqual(jobs.map(x=>x.recipient),[techLine]);
    await q("update S.notice_outbox set status='sending',attempt_count=1 where id=$1",[jobs[0].id]);
    const card=await invoke('platform_technician_booking_delivery',[tenant.id,jobs[0].id,1]);
    assert.equal(card.card.kind,'cancelled');
    assert.equal(card.recipientId,techLine);
    assert.equal(Object.hasOwn(card.card,'phone'),false);
    assert.equal((await callCancel(withTech)).alreadyCancelled,true);
    assert.equal((await ownJobs()).length,1);
    }
    const second = await makeBooking();
    await admin('settings.save', { ...config, enabled: false, expectedVersion: 2 });
    if (memberDirect) {
      assert.equal((await callCancel(second)).status,'cancelled','disabling desk leaves cancellation enabled');
      const third=await makeBooking();
      await q("update S.bookings set status='confirmed',confirmed_at=clock_timestamp(),confirmed_by=$2 where id=$1",[third,owner]);
      await q("update S.members set status='disabled' where id=$1",[member]);
      await assert.rejects(callCancel(third),/MEMBERSHIP_REQUIRED/,'inactive member cannot cancel');
      await q("update S.members set status='active' where id=$1",[member]);
      await h.db.query("update platform_private.tenants set features=features||'{\"booking\":false}'::jsonb where id=$1",[tenant.id]);
      await assert.rejects(callCancel(third),/BOOKING_UNAVAILABLE/,'booking disabled fails closed');
      assert.equal((await q('select status from S.bookings where id=$1',[third]))[0].status,'confirmed');
      await h.db.query("update platform_private.tenants set features=features||'{\"booking\":true}'::jsonb where id=$1",[tenant.id]);
      await h.db.exec('set role service_role');
      assert.equal((await callCancel(third)).status,'cancelled','service_role can cancel confirmed booking');
      await h.db.exec('reset role');
      const managed=await makeBooking();
      await q("update S.bookings set status='cancelled',cancelled_at=clock_timestamp(),cancelled_by=$2 where id=$1",[managed,owner]);
      assert.deepEqual((await q("select channel from S.notice_outbox where booking_id=$1 and event_key like '%:cancelled:%'",[managed])).map(r=>r.channel),['member'],'management-initiated cancellation keeps pre-existing member notice');
      await assert.rejects(callCancel(managed),/BOOKING_NOT_CANCELLABLE/,'cannot claim an admin cancellation as idempotent member operation');
    } else {
      await assert.rejects(callCancel(second), /FRONTDESK_DIRECT_CANCELLATION_DISABLED/,
      'disabling the configuration immediately revokes direct cancellation');
      assert.equal((await q('select status from S.bookings where id=$1', [second]))[0].status, 'pending');
    }
    for (const role of ['anon', 'authenticated']) {
      await h.db.exec('set role ' + role);
      await assert.rejects(callCancel(second), /permission denied/);
      await h.db.exec('reset role');
    }
  } finally {
    await h.db.close();
  }
});
