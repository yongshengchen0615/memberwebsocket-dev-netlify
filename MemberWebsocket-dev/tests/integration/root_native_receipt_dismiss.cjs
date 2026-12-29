const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.resolve(__dirname, '../../supabase/migrations', name);
const read = name => fs.readFileSync(file(name), 'utf8');
const candidate = '20261220183000_root_native_receipt_dismiss.sql';

test('native root and ordinary admin dismiss only same-shop pending receipts via the shared transaction', async () => {
  const h = await require('./fixtures/booking-event-setup.cjs')({ fullPlatform:true });
  const { db,t,s,q,root,owner,m } = h;
  try {
    const other = await h.approve(owner,'receipt-other');
    await db.exec(read('20261205163260_root_merchant_entry_read_only.sql'));
    await db.exec(read('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
    await db.exec(read('20261205164210_root_native_workbench_authority.sql'));
    await db.exec(read('20261205164220_root_native_workbench_handoff.sql'));
    const hash = 'a'.repeat(64);
    await db.query(`insert into platform_private.root_native_workbench_sessions
      (session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[hash,root,t.id]);

    const a='BR-'+'1'.repeat(32), b='BR-'+'2'.repeat(32);
    const seed = async (id,status='awaiting_review') => (await q(`insert into S.booking_receipts
      (receipt_id,member_id,request_id,object_path,declared_mime_type,declared_size_bytes,status,submission_mode)
      values($1,$2,$1,$1,'image/jpeg',100,$3,'accessible') returning updated_at::text`,[id,m,status]))[0].updated_at;
    const av = await seed(a);
    const enabled=process.env.RECEIPT_DISMISS_BASELINE!=='1';
    if(enabled) await db.exec(read(candidate));
    if(enabled && process.env.ROOT_RECEIPT_LEGACY!=='1') await db.exec(read('20261221233001_root_snapshot_dismiss_feature_parity.sql'));
    const native = ({slug=t.slug,token=hash,id=a,version=av,role='service_role'}={}) =>
      db.transaction(async tx=>{
        assert.ok(['service_role','anon','authenticated'].includes(role));
        await tx.exec('set local role '+role);
        return (await tx.query('select public.platform_root_native_receipt_dismiss($1,$2,$3,$4) result',
          [slug,token,id,version])).rows[0].result;
      });
    if(!enabled) return await native();
    await assert.rejects(db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      await tx.query('select platform_private.dismiss_snapshot_receipt($1,$2,$3,$4,null)',[s,a,av,root]);
    }),/permission denied/);
    const ordinary = async (id,version,actor=owner) =>
      (await q('select S.dismiss_accessible_receipt_request($1,$2,$3) result',[id,version,actor]))[0].result;
    await assert.rejects(native({slug:other.slug}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(native({token:'b'.repeat(64)}),/WORKBENCH_SESSION_INVALID/);
    await assert.rejects(native({version:'2020-01-01T00:00:00Z'}),/BOOKING_CONFLICT/);
    await assert.rejects(native({id:'BR-'+'3'.repeat(32)}),/RECEIPT_NOT_FOUND/);
    for(const role of ['anon','authenticated']) await assert.rejects(native({role}),/permission denied/);
    await assert.rejects(ordinary(a,av,root),/ADMIN_REQUIRED/);
    const setFeatures = flags => q('update platform_private.tenants set features=features||$2::jsonb where id=$1',[t.id,JSON.stringify(flags)]);
    await setFeatures({points:false,events:false,calendar:false,membership:false});
    await assert.rejects(native(),/PLATFORM_FEATURE_DISABLED/);
    await setFeatures({booking:false,events:true});
    await assert.rejects(native(),/PLATFORM_FEATURE_DISABLED/);
    await setFeatures({booking:true});
    assert.equal(await native(),true);
    await setFeatures({events:false,calendar:true});
    const cv=await seed('BR-'+'c'.repeat(32));
    assert.equal(await native({id:'BR-'+'c'.repeat(32),version:cv}),true);
    assert.equal(await native(),true);
    assert.equal(await ordinary(b,await seed(b)),true);
    assert.deepEqual(await q(`select receipt_id, status, failure_reason from S.booking_receipts
      where receipt_id in ($1,$2) order by receipt_id`,[a,b]),
      [a,b].map(id=>({receipt_id:id,status:'failed',failure_reason:'admin-dismissed'})));
    for (const [id,actor] of [[a,root],[b,owner]]) {
      assert.deepEqual(await q('select reason from S.booking_receipt_cleanup_queue where object_path=$1',[id]),[{reason:'admin-dismissed'}]);
      assert.deepEqual(await q(`select actor_line_user_id from S.audit_logs
        where action='admin.booking.receipt.dismiss' and target_id=$1`,[id]),[{actor_line_user_id:actor}]);
    }
    const fresh = await h.approve(owner,'receipt-fresh');
    assert.notEqual(fresh.runtime_schema,s);
    const installed=await db.query('select pg_get_functiondef($1::regprocedure) d',
      [fresh.runtime_schema+'.dismiss_accessible_receipt_request(text,timestamptz,text)']);
    assert.match(installed.rows[0].d,/platform_private\.dismiss_snapshot_receipt/);
    assert.deepEqual(await q('select line_user_id from S.admins where line_user_id=$1',[root]),[]);
    await db.query("update platform_private.root_native_workbench_sessions set expires_at=clock_timestamp() where session_hash=$1",[hash]);
    await assert.rejects(native(),/WORKBENCH_SESSION_INVALID/);
  } finally { await db.close(); }
});
