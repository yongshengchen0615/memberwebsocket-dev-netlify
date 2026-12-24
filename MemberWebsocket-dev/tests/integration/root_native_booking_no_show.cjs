const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const migration = name => fs.readFileSync(path.resolve(__dirname, '../../supabase/migrations', name), 'utf8');

const name='selected root and ordinary admin share the no-show transaction without borrowing identity';
async function verify(setup) {
  const h = await setup({ fullPlatform:true });
  const {db,t,s,root,owner,q,make,memberLine}=h;
  try {
    const other=await h.approve(owner,'no-show-other');
    await db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
    await db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
    for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
      await db.exec(migration(file));
    const techAccess=migration('20261215071500_root_native_booking_technician_edit.sql');
    await db.exec(techAccess.slice(techAccess.indexOf('create function platform_private.root_booking_tech_access('),
      techAccess.indexOf('create function public.',techAccess.indexOf('create function platform_private.root_booking_tech_access('))));
    await db.exec(migration('20261215220000_root_native_booking_edit_list.sql'));
    const file=path.resolve(__dirname,'../../supabase/migrations/20261221000000_root_native_booking_no_show.sql');
    if(fs.existsSync(file))await db.exec(fs.readFileSync(file,'utf8'));
    const next=path.resolve(__dirname,'../../supabase/migrations/20261223061000_booking_no_show_start_boundary.sql');
    await db.exec(fs.readFileSync(next,'utf8'));
    const hash='a'.repeat(64);
    await db.query(`insert into platform_private.root_native_workbench_sessions
      (session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);
    const id=await make();
    const read=async booking=>(await q("select status,updated_at::text,no_show_by,admin_note from S.bookings where id=$1",[booking]))[0];
    const original=await read(id);
    const call=({slug=t.slug,token=hash,booking=id,expected=original.updated_at,note='已人工核對'}={})=>
      db.transaction(async tx=>{
        await tx.exec('set local role service_role');
        return (await tx.query('select public.platform_root_native_booking_no_show($1,$2,$3,$4,$5) result',
          [slug,token,booking,expected,note])).rows[0].result;
      });
    if(!fs.existsSync(file))await call();
    await assert.rejects(call({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(call({booking:crypto.randomUUID()}),/BOOKING_NOT_FOUND/);
    await assert.rejects(call({expected:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    await assert.rejects(call(),/BOOKING_NO_SHOW_TOO_EARLY/);
    const past=(id,recent=false)=>db.transaction(async tx=>{
      // Seed a historical booking, then restore both guards within this fixture transaction.
      await tx.exec(`alter table ${s}.bookings disable trigger booking_enforce_advance_window;
        alter table ${s}.bookings disable trigger bookings_zz_enforce_live_clock`);
      if(recent)await tx.query(`with t as (select date_bin(interval '30 minutes',clock_timestamp() at time zone 'Asia/Taipei','2000-01-01'::timestamp)-interval '1 hour' ts)
        update ${s}.bookings b set status='confirmed',booking_date=t.ts::date,start_time=t.ts::time,
         end_time=(t.ts+make_interval(mins=>b.total_duration_minutes))::time from t where b.id=$1`,[id]);
      else await tx.query(`update ${s}.bookings set status='confirmed',booking_date=(clock_timestamp() at time zone 'Asia/Taipei')::date-1 where id=$1`,[id]);
      await tx.exec('set constraints all immediate');
      await tx.exec(`alter table ${s}.bookings enable trigger booking_enforce_advance_window;
        alter table ${s}.bookings enable trigger bookings_zz_enforce_live_clock`);
    });
    const grace=await make();
    await past(grace,true);
    const policy=await require('./fixtures/booking-risk-cases.cjs').helpers(h);
    await policy.enable();
    await policy.save({grace_minutes:180});
    await assert.rejects(call({booking:grace,expected:(await read(grace)).updated_at}),/BOOKING_NO_SHOW_TOO_EARLY/);
    assert.equal((await read(grace)).status,'confirmed');
    assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1',[grace]))[0].n,0);
    // The new boundary is independent of service duration; seed an in-progress
    // appointment in the isolated fixture without changing production guards.
    const seedInProgress=async inProgress=>db.transaction(async tx=>{
      await tx.exec(`alter table ${s}.bookings disable trigger booking_enforce_advance_window;
        alter table ${s}.bookings disable trigger bookings_zz_enforce_live_clock`);
      await tx.query(`with t as (select date_bin(interval '5 minutes',clock_timestamp() at time zone 'Asia/Taipei','2000-01-01'::timestamp)-interval '10 minutes' ts)
        update ${s}.bookings b set status='confirmed',booking_date=t.ts::date,start_time=t.ts::time,
          end_time=(t.ts+make_interval(mins=>b.total_duration_minutes))::time from t where b.id=$1`,[inProgress]);
      await tx.exec('set constraints all immediate');
      await tx.exec(`alter table ${s}.bookings enable trigger booking_enforce_advance_window;
        alter table ${s}.bookings enable trigger bookings_zz_enforce_live_clock`);
    });
    const inProgress=await make(); await seedInProgress(inProgress);
    await policy.save({grace_minutes:5,threshold_count:100});
    const [times]=await q("select start_at < timezone('Asia/Taipei',clock_timestamp()) as started,end_at > timezone('Asia/Taipei',clock_timestamp()) as unfinished from S.bookings where id=$1",[inProgress]);
    assert.deepEqual(times,{started:true,unfinished:true});
    assert.deepEqual(await call({booking:inProgress,expected:(await read(inProgress)).updated_at}),{booking:{bookingId:inProgress,status:'no_show'},alreadyApplied:false});
    const [event]=await q("select e.occurred_at=(b.start_at at time zone 'Asia/Taipei') as at_start from S.booking_no_show_events e join S.bookings b on b.id=e.booking_id where e.booking_id=$1",[inProgress]);
    assert.equal(event.at_start,true,'new events must count now, never at a future service end');
    const ordinaryInProgress=await make();await seedInProgress(ordinaryInProgress);
    const ordinaryInProgressVersion=(await read(ordinaryInProgress)).updated_at;
    assert.deepEqual((await q("select S.admin_mark_booking_no_show($1,$2,$3,'普通核對') result",[owner,ordinaryInProgress,ordinaryInProgressVersion]))[0].result,{alreadyApplied:false});
    await policy.save({enabled:false});
    await past(id);
    await q("update S.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status='confirmed' where id=$1",[id,memberLine]);
    await assert.rejects(call({expected:(await read(id)).updated_at}),/BOOKING_CANCELLATION_PENDING/);
    await q("update S.bookings set cancellation_requested_at=null,cancellation_requested_by=null,cancellation_source_status=null,cancellation_reviewed_at=now(),cancellation_reviewed_by=$2,cancellation_decision='rejected' where id=$1",[id,owner]);
    const ready=await read(id);
    await db.exec(`alter table ${s}.booking_participants add column if not exists gender text`);
    const [actual]=await q('select booking_date::text,start_at::text,end_at::text from S.bookings where id=$1',[id]);
    const summary=(await db.query('select public.platform_root_native_booking_edit_list($1,$2,$3) data',
      [t.slug,hash,actual.booking_date])).rows[0].data.bookings.find(row=>row.bookingId===id);
    assert.equal(summary.startAt,actual.start_at.replace(' ','T'));
    assert.equal(summary.endAt,actual.end_at.replace(' ','T'));
    await q("update platform_private.tenants set features=features||jsonb_build_object('booking',false) where id=$1",[t.id]);
    await assert.rejects(call({expected:ready.updated_at}),/PLATFORM_FEATURE_DISABLED/);
    await q("update platform_private.tenants set features=features||jsonb_build_object('booking',true) where id=$1",[t.id]);
    await assert.rejects(db.transaction(async tx=>{
      await tx.exec('set local role authenticated');
      return tx.query('select public.platform_root_native_booking_no_show($1,$2,$3,$4,$5)',[t.slug,hash,id,ready.updated_at,'']);
    }),/permission denied/);
    assert.deepEqual(await call({expected:ready.updated_at}),{booking:{bookingId:id,status:'no_show'},alreadyApplied:false});
    const marked=await read(id);
    assert.equal(marked.status,'no_show');
    assert.equal(marked.no_show_by,root);
    assert.equal(marked.admin_note,'已人工核對');
    assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1',[id]))[0].n,1);
    assert.equal((await call({expected:ready.updated_at})).alreadyApplied,true);
    assert.deepEqual(await q("select actor_role,actor_line_user_id,metadata->>'authority' authority from S.booking_audit_events where action='BOOKING_NO_SHOW' and target_id=$1",[id]),[{actor_role:'system',actor_line_user_id:root,authority:'platform-root'}]);
    assert.deepEqual(await q("select actor from platform_private.audit_events where action='ROOT_BOOKING_NO_SHOW' and tenant_id=$1 and detail->>'bookingId'=$2",[t.id,id]),[{actor:root}]);
    assert.equal((await q('select count(*)::int n from S.booking_completion_settlements where booking_id=$1',[id]))[0].n,0);
    assert.equal((await q("select count(*)::int n from S.notice_outbox where booking_id=$1 and event_key like '%no_show%'",[id]))[0].n,0);
    const ordinary=await make();
    await past(ordinary);
    const ordinaryVersion=(await read(ordinary)).updated_at;
    await assert.rejects(q("select S.admin_mark_booking_no_show($1,$2,$3,'')",[root,ordinary,ordinaryVersion]),/ADMIN_REQUIRED/);
    assert.deepEqual((await q("select S.admin_mark_booking_no_show($1,$2,$3,'普通核對') result",[owner,ordinary,ordinaryVersion]))[0].result,{alreadyApplied:false});
    assert.deepEqual(await q("select actor_role,actor_line_user_id from S.booking_audit_events where action='BOOKING_NO_SHOW' and target_id=$1",[ordinary]),[{actor_role:'admin',actor_line_user_id:owner}]);
    // Revoke a previously marked booking within the same scoped authority.
    const restoreFile=path.resolve(__dirname,'../../supabase/migrations/20261223070400_booking_no_show_restore.sql');
    if(fs.existsSync(restoreFile))await db.exec(fs.readFileSync(restoreFile,'utf8'));
    const ordinaryBefore=await read(ordinary);
    const feed=(await q("select S.admin_booking_no_show($1,'get','{}') result",[owner]))[0].result;
    assert.equal(new Date(feed.events.find(e=>e.booking_id===ordinary).booking_updated_at).toISOString(),new Date(ordinaryBefore.updated_at).toISOString());
    await assert.rejects(q("select S.admin_booking_no_show($1,'revoke',$2)",[owner,{bookingId:ordinary,reason:'誤判核對'}]),/BOOKING_CONFLICT/);
    await q("select S.admin_booking_no_show($1,'revoke',$2) result",[owner,{bookingId:ordinary,reason:'誤判核對',expectedUpdatedAt:ordinaryBefore.updated_at}]);
    await q("select S.admin_booking_no_show($1,'revoke',$2) result",[owner,{bookingId:ordinary,reason:'誤判核對',expectedUpdatedAt:ordinaryBefore.updated_at}]);
    assert.equal((await q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_RISK_REVOKE'",[ordinary]))[0].n,1);
    assert.equal((await read(ordinary)).status,'confirmed','撤銷回確認預約');
    assert.ok((await q('select revoked_at from S.booking_no_show_events where booking_id=$1',[ordinary]))[0].revoked_at);
    const beforeRestore=await read(inProgress);
    const restore=({slug=t.slug,token=hash,booking=inProgress,expected=beforeRestore.updated_at}={})=>db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      return (await tx.query('select public.platform_root_native_booking_no_show_restore($1,$2,$3,$4,$5) result',[slug,token,booking,expected,'誤判核對'])).rows[0].result;
    });
    await assert.rejects(restore({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(restore({expected:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    const noticesBefore=(await q('select count(*)::int n from S.notice_outbox where booking_id=$1',[inProgress]))[0].n;
    assert.deepEqual(await restore(),{booking:{bookingId:inProgress,status:'confirmed'},alreadyApplied:false});
    assert.deepEqual(await restore(),{booking:{bookingId:inProgress,status:'confirmed'},alreadyApplied:true});
    assert.equal((await q('select count(*)::int n from S.notice_outbox where booking_id=$1',[inProgress]))[0].n,noticesBefore);
    assert.equal((await q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_NO_SHOW_REVOKED'",[inProgress]))[0].n,1);
    await assert.rejects(call({booking:inProgress,expected:(await read(inProgress)).updated_at}),/BOOKING_NO_SHOW_NOT_ALLOWED/);
    await assert.rejects(q("update S.bookings set status='no_show' where id=$1",[inProgress]),/BOOKING_NO_SHOW_NOT_ALLOWED/,'all alternate mark paths remain guarded');
    await policy.enable();await policy.save({threshold_count:1,grace_minutes:0});
    const counted=await make();await past(counted);
    const countedVersion=(await read(counted)).updated_at;
    await q("select S.admin_mark_booking_no_show($1,$2,$3,'核對')",[owner,counted,countedVersion]);
    assert.equal((await policy.status()).restricted,true);
    await q("select S.admin_booking_no_show($1,'revoke',$2)",[owner,{bookingId:counted,reason:'誤判',expectedUpdatedAt:(await read(counted)).updated_at}]);
    assert.equal((await policy.status()).restricted,false,'取消由此事件造成的限制');
    assert.equal((await read(counted)).status,'confirmed');
    // Exercise the metadata backfill with real removal guards installed.
    await db.exec(migration('20261128214500_member_removal_booking_risk_cleanup.sql'));
    const remarkFile=path.resolve(__dirname,'../../supabase/migrations/20261224090000_booking_no_show_remark.sql');
    const oldHistory=(await q('select marked_at::text,marked_by,revoked_at::text,revoked_by,revoke_reason from S.booking_no_show_events where booking_id=$1',[counted]))[0];
    if(fs.existsSync(remarkFile))await db.exec(fs.readFileSync(remarkFile,'utf8'));
    const restoredVersion=(await read(counted)).updated_at;
    await assert.rejects(q("update S.bookings set status='no_show' where id=$1",[counted]),/BOOKING_NO_SHOW_NOT_ALLOWED/);
    assert.deepEqual((await q("select S.admin_mark_booking_no_show($1,$2,$3,'重新核對') result",[owner,counted,restoredVersion]))[0].result,{alreadyApplied:false});
    const againMarked=(await read(counted)).updated_at;
    assert.deepEqual((await q("select S.admin_mark_booking_no_show($1,$2,$3,'重新核對') result",[owner,counted,restoredVersion]))[0].result,{alreadyApplied:true});
    await assert.rejects(q("select S.admin_mark_booking_no_show($1,$2,$3,'過期核對')",[owner,counted,countedVersion]),/BOOKING_CONFLICT/);
    assert.equal((await policy.status()).restricted,true);
    const history=await q('select id,marked_at::text,marked_by,revoked_at::text,revoked_by,revoke_reason from S.booking_no_show_events where booking_id=$1 order by marked_at',[counted]);
    assert.equal(history.length,2);
    assert.deepEqual(Object.fromEntries(Object.entries(history[0]).filter(([k])=>k!=='id')),oldHistory);
    assert.notEqual(history[0].id,history[1].id);
    assert.equal(history[1].revoked_at,null);
    assert.deepEqual(await q('select source_event_id,revoked_at is null active from S.booking_restrictions where source_booking_id=$1 order by starts_at',[counted]),[{source_event_id:history[0].id,active:false},{source_event_id:history[1].id,active:true}]);
    await q("select S.admin_booking_no_show($1,'revoke',$2)",[owner,{bookingId:counted,expectedUpdatedAt:againMarked}]);
    assert.equal((await read(counted)).status,'confirmed');
    assert.equal((await policy.status()).restricted,false);
    const latest=(await q('select revoked_by,revoke_reason from S.booking_no_show_events where id=$1',[history[1].id]))[0];
    assert.deepEqual(latest,{revoked_by:owner,revoke_reason:null});
    await q("select S.admin_booking_no_show($1,'revoke',$2)",[owner,{bookingId:counted,expectedUpdatedAt:againMarked}]);
    assert.equal((await q("select count(*)::int n from S.booking_audit_events where target_id=$1 and action='BOOKING_NO_SHOW_REVOKED'",[counted]))[0].n,2);
    const thirdVersion=(await read(counted)).updated_at;
    assert.equal((await call({booking:counted,expected:thirdVersion})).alreadyApplied,false);
    await assert.rejects(q("select S.admin_booking_no_show($1,'revoke',$2)",[owner,{bookingId:counted,expectedUpdatedAt:againMarked}]),/BOOKING_CONFLICT/);
    const thirdMarked=(await read(counted)).updated_at;
    const noReasonRoot=()=>db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      return (await tx.query('select public.platform_root_native_booking_no_show_restore($1,$2,$3,$4,$5) result',[t.slug,hash,counted,thirdMarked,null])).rows[0].result;
    });
    assert.equal((await noReasonRoot()).alreadyApplied,false);
    assert.equal((await noReasonRoot()).alreadyApplied,true);
    assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1 and revoked_at is null',[counted]))[0].n,0);
    assert.equal((await policy.status()).restricted,false);
    await assert.rejects(q("select S.admin_booking_no_show($1,'release',$2)",[owner,{}]),/INVALID_APPEAL_REASON/);
    // PostgreSQL CI runs the same fixture and additionally demonstrates
    // true row-lock serialization of repeated mark/revoke requests.
    if(typeof db.connect==='function'){
      const a=await db.connect(), c=await db.connect();
      const pid=(await c.query('select pg_backend_pid() pid')).rows[0].pid;
      assert.notEqual((await a.query('select pg_backend_pid() pid')).rows[0].pid,pid);
      const waitForLock=async()=>{
        for(let attempt=0;attempt<100;attempt++){
          if((await db.query('select wait_event_type from pg_stat_activity where pid=$1',[pid])).rows[0]?.wait_event_type==='Lock')return;
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        throw Error('EXPECTED_SECOND_CONNECTION_LOCK_WAIT');
      };
      const concurrent=async(sql,args)=>{
        await a.query('begin');
        try{
          assert.equal((await a.query(sql,args)).rows[0].result.alreadyApplied,false);
          const second=c.query(sql,args);second.catch(()=>{});
          await waitForLock();await a.query('commit');
          assert.equal((await second).rows[0].result.alreadyApplied,true);
        }catch(error){await a.query('rollback');throw error;}
      };
      const version=(await read(counted)).updated_at;
      await concurrent(`select ${s}.admin_mark_booking_no_show($1,$2,$3,'Concurrent fixture') result`,[owner,counted,version]);
      assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1 and revoked_at is null',[counted]))[0].n,1);
      assert.equal((await policy.status()).restricted,true);
      await concurrent(`select ${s}.admin_restore_booking_no_show($1,$2,$3,null) result`,[owner,counted,(await read(counted)).updated_at]);
      assert.equal((await q('select count(*)::int n from S.booking_no_show_events where booking_id=$1 and revoked_at is null',[counted]))[0].n,0);
      assert.equal((await policy.status()).restricted,false);
    }
    const newer=await h.approve(owner,'no-show-newly-provisioned');
    const signed=(await db.query('select pg_get_functiondef($1::regprocedure) definition',
      [newer.runtime_schema+'.admin_mark_booking_no_show(text,uuid,timestamptz,text)'])).rows[0].definition;
    assert.match(signed,/return platform_private.mark_booking_no_show/);
    const futureRisk=(await db.query('select pg_get_functiondef($1::regprocedure) definition',[newer.runtime_schema+'.booking_record_no_show()'])).rows[0].definition;
    assert.match(futureRisk,/new\.start_at at time zone 'Asia\/Taipei'/i);
    assert.doesNotMatch(futureRisk,/new\.end_at/);
    assert.match(futureRisk,/source_event_id/);
    assert.equal((await db.query("select count(*)::int n from pg_indexes where schemaname=$1 and indexname='booking_no_show_one_active'",[newer.runtime_schema])).rows[0].n,1);
    // Older provisioning chain reinstalls the policy functions; the restore installer must safely reapply.
    await db.query('select platform_private.install_booking_risk($1)',[newer.runtime_schema]);
    await db.query('select platform_private.install_booking_no_show_restore($1)',[newer.runtime_schema]);
    await db.query('select platform_private.install_booking_no_show_restore($1)',[newer.runtime_schema]);
    const futureRestore=(await db.query('select pg_get_functiondef($1::regprocedure) definition',[newer.runtime_schema+'.admin_booking_no_show(text,text,jsonb)'])).rows[0].definition;
    assert.match(futureRestore,/admin_restore_booking_no_show/);
    await db.query('select platform_private.install_booking_no_show_remark($1)',[newer.runtime_schema]);
    await db.query('select platform_private.install_booking_no_show_remark($1)',[newer.runtime_schema]);
    const restoredRisk=(await db.query('select pg_get_functiondef($1::regprocedure) definition',[newer.runtime_schema+'.admin_booking_no_show(text,text,jsonb)'])).rows[0].definition;
    assert.match(restoredRisk,/p_action<>''?revoke''? and reason is null/);
    const finalTrigger=(await db.query('select pg_get_functiondef($1::regprocedure) definition',[newer.runtime_schema+'.booking_record_no_show()'])).rows[0].definition;
    assert.match(finalTrigger,/source_event_id/);
  } finally {await db.close();}
}
module.exports={name,verify};
if(require.main===module)test(name,()=>verify(require('./fixtures/booking-event-setup.cjs')));
