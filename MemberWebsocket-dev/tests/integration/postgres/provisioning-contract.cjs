const {test}=require('node:test');
const database=require('./database.cjs');
test('PG17 AC-003: new merchant ticket/bonus schema, RPC behavior and grants',async()=>{
 await require('../fixtures/provisioning-contract.cjs')({...await database()});
});

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync, readdirSync} = require('node:fs');
const path = require('node:path');
const fixture = require('../business-runtime-fixture.cjs');
const root = path.resolve(__dirname, '../../../..');
const dir = path.join(root, 'MemberWebsocket-dev/supabase/migrations');
const sql = file => readFileSync(path.join(dir, file), 'utf8');

async function prepareHistory(db) {
  // The October fixture supplies the merchant snapshot, roles and empty
  // cron tables. Use inert local function signatures for managed extensions.
  await db.exec(`
    create schema if not exists maintenance;
    alter table cron.job add column if not exists command text;
    insert into cron.job(jobid,jobname,active,schedule,command)
      values (1,'platform-business-runtime',false,'* * * * *','select platform_tick_businesses()');
    create schema if not exists net;
    create function net.http_post(url text,body jsonb default '{}',params jsonb default '{}',headers jsonb default '{}',
      timeout_milliseconds int default 5000) returns bigint language sql as $$select 1::bigint$$;
    create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
    create function cron.unschedule(text) returns boolean language sql as $$select true$$;
    create function cron.unschedule(bigint) returns boolean language sql as $$select true$$;
    create function cron.alter_job(job_id bigint,schedule text default null,command text default null,
      database text default null,username text default null,active boolean default null) returns void language sql as $$select$$;`);
  const notices = sql('20260914065445_booking_line_notifications.sql');
  const boundary = notices.indexOf('-- Internal function only');
  assert.ok(boundary > 0);
  await db.exec(notices.slice(0, boundary));
  const enqueue = sql('20261003160000_phone_quality_and_member_sent_booking_chat.sql')
    .match(/CREATE OR REPLACE FUNCTION booking_notifications\.enqueue\(\)[\s\S]*?\$function\$[\s\S]*?\$function\$\s*;/);
  assert.ok(enqueue);
  await db.exec(enqueue[0]);
  await db.exec(sql('20261013031302_fix_snapshot_line_member_duration.sql'));
  // Omit the obsolete sandbox reset and the two risk repairs already in the fixture.
  const skip = ['20261024093000','20261025125207','20261029125700'];
  const history = readdirSync(dir).sort().filter(file => {
    const version = file.slice(0, 14);
    return file.endsWith('.sql') && version >= '20261023121931' && version <= '20261111134000' && !skip.includes(version);
  });
  assert.equal(history.length, 38);
  for (const name of history) await db.exec(sql(name));
}

// Exercise the entry points and full installer chain, including migrations
// absent from the smaller booking fixtures. Pin the historical failure so
// subsequent releases do not redefine what these two states represent.
test('PG17 AC448-SHOP: real approval rejects stale template, then provisions isolated notices once', async t => {
  const {loadReleasePlan, migrationSQL} = await import('../../../../scripts/supabase-release.mjs');
  const {migrations} = loadReleasePlan(root, 'testing');
  const before = migrations.filter(m => m.version <= '20261226203500');
  const repair = migrations.find(m => m.version === '20261227061900');
  assert.equal(before.length, 495);
  assert.ok(repair);
  const h = await fixture({...await database(), beforeVisibility:true});
  const {db} = h;
  t.after(() => db.close());
  const actor = 'U'+'2'.repeat(32);
  const existing = await h.approve(actor, 'prior-shop');
  await prepareHistory(db);
  const one = async (text, args) => (await db.query(text, args)).rows[0];
  const definition = async name => (await one('select pg_get_functiondef($1::regprocedure) d',[name])).d;
  const scope = 'public.platform_provision_business_base_20261021(uuid)';
  const template = "select snapshot from platform_private.business_templates where version='business-v1-20261019'";
  const service = (text, args) => db.transaction(async tx => {
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  await db.exec(migrationSQL({migrations:before}, '1'.repeat(40)));
  const guard = await definition(scope);
  assert.match(guard,/UNSCOPED_BUSINESS_FUNCTION/);
  const original = await definition(existing.runtime_schema+'.notice_enqueue()');
  const flags = Object.fromEntries(['membership','points','events','calendar','integrations','booking','testing','usage']
    .map(k => [k,['membership','booking','calendar'].includes(k)]));
  const application = await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
    [actor,'Synthetic new shop','fresh-shop',randomUUID()]);
  const request = randomUUID();
  const approve = (reviewer=h.root, features=flags) => service(
    "select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",
    [reviewer,application.id,application.version,features,request]);
  const fresh = "select runtime_schema,status,isolation_verified_at is not null as verified from platform_private.tenants where slug='fresh-shop'";
  await assert.rejects(approve(), e => e.code==='P0001' && e.message==='UNSCOPED_BUSINESS_FUNCTION: notice_enqueue');
  assert.equal(await one(fresh), undefined);

  // Exercise both recorded templates. Only the INSERT predicate differs.
  // Roll back the alternate shape, and require unknown shape to fail closed.
  const originalTemplate = (await one(template)).snapshot;
  const admin = 'platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null';
  const phone = 'platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null';
  const notice = snapshot => snapshot.functions.find(f => f.name==='notice_enqueue');
  const alternate = async replacement => {
    const copy = structuredClone(originalTemplate);
    notice(copy).definition = notice(copy).definition.replace(admin,replacement);
    await db.query("update platform_private.business_templates set snapshot=$1 where version='business-v1-20261019'",[copy]);
    await db.exec(repair.sql);
  };
  await db.exec('begin');
  await assert.rejects(alternate('false'), /NOTICE_BLUEPRINT_CONTRACT_CHANGED/);
  await db.exec('rollback');
  await db.exec('begin');
  await alternate('('+phone+' or '+admin+')');
  const paired = notice((await one(template)).snapshot).definition;
  await db.exec('rollback');
  assert.equal(await definition(scope),guard);

  const apply = migrationSQL({migrations:[...before,repair]},'2'.repeat(40),{verifiedThrough:before.at(-1).version});
  await db.exec(apply);
  await db.exec(apply);
  assert.equal((await one('select count(*)::int n from deployment_private.schema_releases')).n,496);
  assert.equal(await definition(scope),guard);
  assert.equal(await definition(existing.runtime_schema+'.notice_enqueue()'),original);
  const local = notice((await one(template)).snapshot).definition;
  assert.equal(local, paired);
  assert.doesNotMatch(local,/platform_private\./);
  await assert.rejects(approve(actor), /PLATFORM_ADMIN_REQUIRED/);
  const approved = await approve();
  assert.equal(approved.status,'approved');
  assert.deepEqual(await approve(),approved);
  await assert.rejects(approve(h.root,{...flags,calendar:false}),/PLATFORM_REQUEST_CONFLICT/);
  const shop = await one(fresh);
  assert.equal(shop.status,'active');
  assert.equal(shop.verified,true);
  const schema = shop.runtime_schema;
  assert.match(schema,/^business_[0-9a-f]{32}$/);
  assert.notEqual(schema,existing.runtime_schema);
  assert.deepEqual(await one(`select relrowsecurity,atthasdef from pg_class c join pg_attribute a on a.attrelid=c.oid
    where c.oid=$1::regclass and a.attname='line_picture_url'`,[schema+'.members']),{relrowsecurity:true,atthasdef:false});
  const trigger = await definition(schema+'.notice_enqueue()');
  for (const expected of [phone,admin,"frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'confirmed')",
    "frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'rejected')",'booking_store_service_display_name(max(bi.service_title))']) {
    assert.equal(trigger.split(expected).length,2,expected);
  }
  const install = 'select platform_private.install_frontdesk_paired_notice($1)';
  // Historical stores are left intact by migration. An explicit reinstall
  // repairs only the missing paired filter and can be repeated unchanged.
  await db.exec('begin');
  await db.query(install,[existing.runtime_schema]);
  await db.query(install,[existing.runtime_schema]);
  assert.equal(await definition(existing.runtime_schema+'.notice_enqueue()'),
    original.replace(admin,'('+phone+' or '+admin+')'));
  await db.exec('rollback');
  assert.equal(await definition(existing.runtime_schema+'.notice_enqueue()'),original);
  await db.query(install,[schema]);
  assert.equal(await definition(schema+'.notice_enqueue()'),trigger);
  await assert.rejects(db.query(install,['public']),/BUSINESS_SCHEMA_INVALID/);
  assert.equal((await one(`select count(*)::int n from ${schema}.members`)).n,0);

  await t.test('AC448-SHOP-REWARDS: the complete installer preserves prior shops and grants previews only to the service', async () => {
    const throughRewards = migrations.filter(m => m.version <= '20261227062300');
    assert.deepEqual(throughRewards.slice(before.length).map(m => m.version), [
      '20261227061900','20261227062000','20261227062100','20261227062200','20261227062300'
    ]);
    const upgrade = migrationSQL({migrations:throughRewards},'3'.repeat(40),{verifiedThrough:repair.version});
    await db.exec(upgrade);
    await db.exec(upgrade);
    assert.equal((await one('select count(*)::int n from deployment_private.schema_releases')).n,500);
    assert.equal(await definition(scope),guard);
    assert.equal(await definition(existing.runtime_schema+'.notice_enqueue()'),original);
    assert.equal(await definition(schema+'.notice_enqueue()'),trigger);
    assert.deepEqual(await approve(),approved);

    const next = await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
      [actor,'Synthetic rewards shop','reward-shop',randomUUID()]);
    const args = [h.root,next.id,next.version,flags,randomUUID()];
    const review = () => service("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",args);
    const result = await review();
    assert.equal(result.status,'approved');
    assert.deepEqual(await review(),result);
    const {runtime_schema:created} = await one("select runtime_schema from platform_private.tenants where slug='reward-shop' and status='active' and isolation_verified_at is not null");
    assert.match(created,/^business_[0-9a-f]{32}$/);
    const shops = [existing.runtime_schema,schema,created];
    assert.equal(new Set(shops).size,3);
    assert.equal(await definition(created+'.notice_enqueue()'),trigger.replaceAll(schema,created));
    for (const shopName of shops) {
      for (const signature of [
        'booking_benefit_in_scope(uuid)',
        'booking_owner_friend_reward_preview(uuid,uuid,integer,uuid)',
        'booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb)',
        'booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid)'
      ]) {
        assert.deepEqual(await one(`select has_function_privilege('anon',$1,'EXECUTE') outsider,
          has_function_privilege('authenticated',$1,'EXECUTE') member,
          has_function_privilege('service_role',$1,'EXECUTE') service`,[shopName+'.'+signature]),
          {outsider:false,member:false,service:true},signature);
      }
    }
  });

  await t.test('AC455-RETENTION-508: current tenant retention stays local and keeps its seven-day boundary', async () => {
    // Exercise the actual installer and the existing cleanup trigger only in
    // database.cjs's disposable synthetic PostgreSQL service. Do not change
    // the trigger, scope, grants, clock condition or scheduled cleanup.
    const through508 = migrations.filter(m => m.version <= '20261227123300');
    assert.equal(through508.length,508);
    assert.deepEqual(through508.slice(500).map(m=>m.version),[
      '20261227081500','20261227092000','20261227100500','20261227102000',
      '20261227102200','20261227115700','20261227121600','20261227123300'
    ]);
    assert.equal((await one('select count(*)::int n from deployment_private.schema_releases')).n,500);
    const shops = [existing.runtime_schema,schema];
    const retentionState = async shop => ({
      definition: await definition(shop+'.prune_realtime_events()'),
      acl: await one('select proacl::text acl from pg_proc where oid=$1::regprocedure',
        [shop+'.prune_realtime_events()']),
      index: await one('select pg_get_indexdef($1::regclass) definition',
        [shop+'.realtime_events_created_idx']),
      trigger: await one('select pg_get_triggerdef(oid) definition,tgenabled from pg_trigger where tgrelid=$1::regclass and tgname=$2',
        [shop+'.realtime_events','realtime_events_prune_after_insert'])
    });
    const templateRetention = async () => {
      const snapshot = (await one(template)).snapshot;
      return {
        functions: snapshot.functions.filter(f=>f.name==='prune_realtime_events'),
        indexes: snapshot.indexes.filter(i=>i.table==='realtime_events'),
        triggers: snapshot.triggers.filter(i=>i.table==='realtime_events')
      };
    };
    const priorTemplate = await templateRetention();
    const priorStates = await Promise.all(shops.map(retentionState));
    assert.equal(priorTemplate.functions.length,1);
    for (const state of priorStates) {
      assert.match(state.definition,/created_at\s*<\s*clock_timestamp\(\)\s*-\s*interval\s*'7 days'/i);
      assert.match(state.index.definition,/created_at/i);
      assert.equal(state.trigger.tgenabled,'O');
    }
    await db.exec(migrationSQL({migrations:through508},'4'.repeat(40),{verifiedThrough:'20261227062300'}));
    assert.equal((await one('select count(*)::int n from deployment_private.schema_releases')).n,508);
    assert.deepEqual(await templateRetention(),priorTemplate);
    assert.deepEqual(await Promise.all(shops.map(retentionState)),priorStates);
    assert.equal(await definition(scope),guard);

    // Insert two fresh events, then age them with UPDATE. This is deliberate:
    // inserting already-aged rows triggers the very behavior under test.
    // No production data, clocks, trigger definitions or permissions are edited.
    for (const shop of shops) {
      assert.match(shop,/^business_[0-9a-f]{32}$/);
      await db.query(`insert into ${shop}.realtime_events(scope,event_type)
        values ('all','AC455-retention-old'),('all','AC455-retention-recent')`);
      await db.query(`update ${shop}.realtime_events set created_at=clock_timestamp()-
        case event_type when 'AC455-retention-old' then interval '8 days' else interval '6 days' end
        where event_type in ('AC455-retention-old','AC455-retention-recent')`);
    }
    const markers = async shop => (await db.query(`select event_type from ${shop}.realtime_events
      where event_type like 'AC455-retention-%' order by event_type`)).rows.map(r=>r.event_type);
    const initial = ['AC455-retention-old','AC455-retention-recent'];
    assert.deepEqual(await markers(shops[0]),initial);
    assert.deepEqual(await markers(shops[1]),initial);
    const triggerLocal = (tx,shop) => tx.query(`insert into ${shop}.realtime_events(scope,event_type)
      values('all','AC455-retention-trigger')`);
    const forcedRollback = new Error('AC455 synthetic rollback');
    await assert.rejects(db.transaction(async tx=>{
      await triggerLocal(tx,shops[0]);
      const rows = (await tx.query(`select event_type from ${shops[0]}.realtime_events
        where event_type like 'AC455-retention-%' order by event_type`)).rows.map(r=>r.event_type);
      assert.deepEqual(rows,['AC455-retention-recent','AC455-retention-trigger']);
      throw forcedRollback;
    }), error=>error===forcedRollback);
    assert.deepEqual(await markers(shops[0]),initial);
    assert.deepEqual(await markers(shops[1]),initial);
    await triggerLocal(db,shops[0]);
    assert.deepEqual(await markers(shops[0]),['AC455-retention-recent','AC455-retention-trigger']);
    assert.deepEqual(await markers(shops[1]),initial);
    await triggerLocal(db,shops[1]);
    assert.deepEqual(await markers(shops[1]),['AC455-retention-recent','AC455-retention-trigger']);
  });

  await t.test('AC449-DAY-04 release replay installs a single date restriction for prior and new shops with writes off', async () => {
    const throughDates=migrations.filter(m=>m.version<='20261229173149');
    const migrate=migrationSQL({migrations:throughDates},'5'.repeat(40),{verifiedThrough:'20261227123300'});
    await db.exec(migrate);
    await db.exec(migrate);
    assert.equal((await one('select count(*)::int n from deployment_private.schema_releases')).n,throughDates.length);
    assert.deepEqual(await one(`select platform_private.offer_usable_dates_enabled() dates,
      platform_private.membership_reward_fulfillment_enabled() awards`),{dates:false,awards:false});
    const next=await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
      [actor,'Synthetic dates shop','dates-shop',randomUUID()]);
    const args=[h.root,next.id,next.version,{...flags,events:true},randomUUID()];
    const review=()=>service("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",args);
    const result=await review();
    assert.equal(result.status,'approved');
    assert.deepEqual(await review(),result);
    const {runtime_schema:created}=await one("select runtime_schema from platform_private.tenants where slug='dates-shop' and status='active' and isolation_verified_at is not null");
    assert.match(created,/^business_[0-9a-f]{32}$/);
    for(const shop of ['public',existing.runtime_schema,schema,created]){
      const bonus=shop+'.award_booking_tier_activity_bonus()';
      const before=await definition(bonus);
      assert.equal(before.split('platform_private.offer_usable_on(c.usable_dates,v_date)').length,2);
      assert.match(before,/booking_meets_activity_usage/);
      await db.query('select platform_private.install_activity_usable_day($1)',[shop]);
      assert.equal(await definition(bonus),before);
      const matcher=shop+'.booking_ticket_matches_services(uuid,uuid,text,text)';
      const original=await definition(matcher);
      assert.match(original,/et.usable_dates.*to_char\(b.booking_date/s);
      assert.match(await definition(shop+'.redeem_member_tickets_for_booking_request(text,uuid,text,text[],text,jsonb)'),/else v_booking.booking_date end/);
      assert.match(await definition(shop+'.redeem_event_tickets_for_booking_request(text,text[],text,jsonb,uuid)'),/offer_usable_on\(v_event.usable_dates,v_booking.booking_date\)/);
      await db.query('select platform_private.install_booking_coupon_service_day($1)',[shop]);
      assert.equal(await definition(matcher),original);
      if(shop==='public')continue;
      const preview=shop+'.booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb)';
      assert.equal((await definition(preview)).split('platform_private.offer_usable_on(c.usable_dates,p_date)').length,2);
      assert.deepEqual(await one(`select has_function_privilege('anon',$1,'execute') outsider,
        has_function_privilege('authenticated',$1,'execute') member,has_function_privilege('service_role',$1,'execute') service`,[preview]),
        {outsider:false,member:false,service:true});
    }
    for(const role of ['anon','authenticated','service_role']){
      assert.equal((await one("select has_function_privilege($1,'platform_private.install_booking_coupon_service_day(text)','execute') ok",[role])).ok,false);
      assert.equal((await one("select has_function_privilege($1,'platform_private.install_activity_usable_day(text)','execute') ok",[role])).ok,false);
    }
  });

  await t.test('AC449-LIVE-04 release replay permits original offer dates in registered shops only, leaving all new rewards off',async()=>{
    const throughActivation=migrations.filter(m=>m.version<='20261229173150');
    const applyLive=migrationSQL({migrations:throughActivation},'6'.repeat(40),{verifiedThrough:'20261229173149'});
    await db.exec(applyLive);
    await db.exec(applyLive);
    assert.deepEqual(await one(`select platform_private.offer_usable_dates_enabled() dates,
      platform_private.membership_reward_fulfillment_enabled() awards`),{dates:true,awards:false});
    for(const role of ['anon','authenticated','service_role']){
      assert.equal((await one("select has_function_privilege($1,'platform_private.offer_usable_dates_enabled()','execute') ok",[role])).ok,false);
    }
    const {runtime_schema:created}=await one("select runtime_schema from platform_private.tenants where slug='dates-shop'");
    const days=['2096-02-29','2096-03-03'];
    const ticketId='EVT-'+randomUUID();
    const saveTicket=shop=>service(`insert into ${shop}.event_tickets(event_ticket_id,title,ticket_type,status,starts_on,ends_on,usable_dates,created_by,updated_by)
      values($1,'Coupon day','coupon','draft','2096-02-28','2096-03-07',$2,'system','system') returning usable_dates result`,[ticketId,[days[1]]]);
    await assert.rejects(saveTicket(schema),/PLATFORM_FEATURE_DISABLED/);
    assert.deepEqual(await saveTicket(created),[days[1]]);
    assert.deepEqual(await service('select usable_dates result from '+created+'.event_tickets where event_ticket_id=$1',[ticketId]),[days[1]]);
    for(const shop of [existing.runtime_schema,schema,created]){
      const activity=await service(`insert into ${shop}.calendar_items(calendar_item_id,title,item_type,status,starts_on,ends_on,usable_dates,created_by,updated_by)
        values($1,'Calendar day','event','draft','2096-02-28','2096-03-07',$2,'system','system') returning usable_dates result`,['CAL-'+randomUUID(),days]);
      assert.deepEqual(activity,days);
    }
  });

  await t.test('AC449-LIVE-08 final release denies all new reward settings and notice RPCs, preserving the legacy activity path',async()=>{
    const throughLock=migrations.filter(m=>m.version<='20261229173151');
    const applyLock=migrationSQL({migrations:throughLock},'7'.repeat(40),{verifiedThrough:'20261229173150'});
    await db.exec(applyLock);
    await db.exec(applyLock);
    for(const name of ['platform_admin_membership_reward_settings(uuid,text,timestamptz,integer,jsonb)',
        'platform_root_native_membership_reward_settings(text,text,jsonb)',
        'platform_claim_membership_reward_notices(uuid,integer)',
        'platform_read_membership_reward_notice(uuid,uuid,integer)',
        'platform_finish_membership_reward_notice(uuid,uuid,integer,text)']){
      for(const role of ['anon','authenticated','service_role']){
        assert.equal((await one("select has_function_privilege($1,$2,'execute') ok",[role,'public.'+name])).ok,false,name+' '+role);
      }
    }
    assert.deepEqual(await one(`select platform_private.offer_usable_dates_enabled() dates,
      platform_private.membership_reward_fulfillment_enabled() awards`),{dates:true,awards:false});
    assert.equal((await one('select count(*)::int n from platform_private.membership_reward_notices')).n,0);
  });

  await t.test('AC455-RETENTION: existing shops and fresh approvals use the local seven-day index under contention', async () => {
    const revision = migrations.find(m => m.filename.endsWith('_merchant_realtime_retention_cutoff.sql'));
    assert.ok(revision);
    const prior = migrations.filter(m => m.version < revision.version);
    const through = prior.at(-1).version;
    await db.exec(migrationSQL({migrations:prior},'8'.repeat(40),{verifiedThrough:'20261229173151'}));
    const release = migrationSQL({migrations:[...prior,revision]},'9'.repeat(40),{verifiedThrough:through});
    const old = existing.runtime_schema;
    const state = async s => one(`select p.oid, p.proowner, p.proacl::text, p.proconfig, p.prosecdef,
      pg_get_triggerdef(t.oid) as trigger, t.tgenabled, pg_get_indexdef($2::regclass) as idx
      from pg_proc p join pg_trigger t on t.tgfoid=p.oid
      where p.oid=$1::regprocedure and t.tgname='realtime_events_prune_after_insert'`,
      [s+'.prune_realtime_events()',s+'.realtime_events_created_idx']);
    const before = await state(old);
    assert.ok(before?.idx && before.tgenabled==='O');
    const body = s => definition(s+'.prune_realtime_events()');
    const previous = await body(old);
    const originalTemplate = (await one(template)).snapshot;
    const blocker = await db.connect();
    for (const lock of [
      "select pg_advisory_xact_lock(hashtextextended('platform:business-provision',0))",
      "select id from platform_private.tenants where runtime_schema is not null for update",
      "lock table platform_private.business_templates in share mode"
    ]) {
      await blocker.query('begin');
      try {
        await blocker.query(lock);
        await assert.rejects(db.exec(release),{code:'55P03'});
      } finally {
        await blocker.query('rollback');
        await db.exec('rollback');
      }
      assert.equal((await one('select max(version) v from deployment_private.schema_releases')).v,through);
      assert.equal(await body(old),previous);
    }
    await db.exec('begin');
    try {
      await db.exec(previous.replace("interval '7 days'","interval '6 days'"));
      await assert.rejects(db.exec(revision.sql),/RETENTION_TENANT_DRIFT/);
    } finally { await db.exec('rollback'); }
    assert.deepEqual((await one(template)).snapshot,originalTemplate);
    await db.exec('begin');
    try {
      const altered = structuredClone(originalTemplate);
      altered.functions.find(f=>f.name==='prune_realtime_events').definition += '-- drift';
      await db.query("update platform_private.business_templates set snapshot=$1 where version='business-v1-20261019'",[altered]);
      await assert.rejects(db.exec(revision.sql),/RETENTION_BLUEPRINT_DRIFT/);
    } finally { await db.exec('rollback'); }

    // A normal writer's FOR SHARE must not prevent the upgrade.
    await blocker.query('begin');
    try {
      await blocker.query('select id from platform_private.tenants where runtime_schema=$1 for share',[old]);
      await db.exec(release);
    } finally { await blocker.query('rollback'); }
    await db.exec(release);
    assert.equal((await one('select count(*)::int n from deployment_private.schema_releases where version=$1',[revision.version])).n,1);
    assert.deepEqual(await state(old),before);
    assert.equal(await definition(scope),guard);

    const next = await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
      [actor,'Synthetic retention shop','retention-shop',randomUUID()]);
    await service("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",
      [h.root,next.id,next.version,flags,randomUUID()]);
    const {runtime_schema:opened} = await one("select runtime_schema from platform_private.tenants where slug='retention-shop'");
    assert.match(opened,/^business_[0-9a-f]{32}$/);
    const upgraded = await body(old);
    assert.equal(await body(opened),upgraded.replaceAll(old,opened));

    // In this isolated rollback only, pin the clock after each DST transition.
    // A strict seven-day boundary keeps equality and removes one microsecond earlier.
    for (const [instant,hours] of [['2024-03-14 12:00Z',167],['2024-11-06 12:00Z',169]]) {
      await db.exec('begin');
      try {
        await db.exec("set local timezone='America/New_York'");
        await db.exec(upgraded.replace('clock_timestamp()',`timestamptz '${instant}'`));
        await db.query(`insert into ${old}.realtime_events(scope,event_type,created_at)
          select 'admin','AC455-edge-'||i, $1::timestamptz - make_interval(hours=>$2) + i*interval '1 microsecond'
          from generate_series(-1,1) i`,[instant,hours]);
        assert.deepEqual((await db.query(`select event_type from ${old}.realtime_events
          where event_type like 'AC455-edge-%' order by event_type`)).rows.map(r=>r.event_type),
          ['AC455-edge-0','AC455-edge-1']);
      } finally { await db.exec('rollback'); }
    }
    assert.equal(await body(old),upgraded);
    for (const s of [old,opened]) {
      assert.deepEqual(await one(`select has_function_privilege('anon',$1,'execute') outsider,
        has_function_privilege('authenticated',$1,'execute') member,
        has_function_privilege('service_role',$1,'execute') service`,[s+'.prune_realtime_events()']),
        {outsider:false,member:false,service:true});
      await db.exec(`insert into ${s}.realtime_events(scope,event_type,created_at)
        select 'admin','AC455-fresh',clock_timestamp()-make_interval(secs=>i) from generate_series(1,16000) i;
        insert into ${s}.realtime_events(scope,event_type) values('admin','AC455-aged');
        update ${s}.realtime_events set created_at=clock_timestamp()-interval '8 days' where event_type='AC455-aged';
        analyze ${s}.realtime_events`);
    }
    const aged = async s => (await one(`select count(*)::int n from ${s}.realtime_events where event_type='AC455-aged'`)).n;
    const emit = (tx,s) => tx.exec(`insert into ${s}.realtime_events(scope,event_type) values ('admin','AC455-emit')`);
    const abort = new Error('synthetic rollback');
    await assert.rejects(db.transaction(async tx => {
      await emit(tx,old);
      assert.equal((await tx.query(`select count(*)::int n from ${old}.realtime_events where event_type='AC455-aged'`)).rows[0].n,0);
      throw abort;
    }),e=>e===abort);
    assert.equal(await aged(old),1);
    for (const s of [old,opened]) {
      assert.equal(await aged(s),1);
      await db.transaction(async tx => {
        await tx.exec("set local timezone='America/New_York'");
        await emit(tx,s);
        const {seq,idx} = (await tx.query(`select seq_scan::int seq,idx_scan::int idx
          from pg_stat_xact_user_tables where relid=$1::regclass`,[s+'.realtime_events'])).rows[0];
        assert.equal(seq,0,'retention must not rescan all 16,000 recent events');
        assert.ok(idx>0);
      });
      assert.equal(await aged(s),0);
      assert.equal((await one(`select count(*)::int n from ${s}.realtime_events where event_type='AC455-fresh'`)).n,16000);
    }
  });
});

test('PG17 AC451: accepted friends, isolated ticket settings and one transfer under concurrent retry', async t => {
  const {loadReleasePlan, migrationSQL} = await import('../../../../scripts/supabase-release.mjs');
  const {migrations} = loadReleasePlan(root, 'testing');
  const h = await fixture({...await database(), beforeVisibility:true});
  const {db} = h;
  t.after(() => db.close());
  const owner = 'U'+'2'.repeat(32);
  const sender = 'U'+'3'.repeat(32);
  const recipient = 'U'+'4'.repeat(32);
  const existing = await h.approve(owner, 'gift-shop');
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations:migrations.filter(m=>m.version<='20261229150500')}, 'a'.repeat(40)));
  const one = async (text, args) => (await db.query(text, args)).rows[0];
  const service = (text, args) => db.transaction(async tx => {
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  const s = existing.runtime_schema;
  const rules = (await one("select platform_private.root_offer_rule_fields(null) rules")).rules;
  const offer = {definition:{title:'AC451',description:'Policy',usageMethod:'Use',usageInstructions:'Use once',
    ticketType:'coupon',status:'draft',requiresLocation:false,redemptionLocations:[],prizes:[],allowTransfer:false},
    quota:0,validityMode:'fixed',validityDays:null,startsOn:'',endsOn:'',rules};
  const save = (payload,actor=h.root,previous=null) => service(`select public.platform_root_merchant_event_tickets(
    $1,'gift-shop',clock_timestamp(),$2,$3,$4,$5,$6) result`,
    [actor,previous?.id||null,previous?.updatedAt||null,randomUUID(),'c'.repeat(64),payload]);
  const read = async id => (await service(`select public.platform_root_merchant_event_tickets(
    $1,'gift-shop',clock_timestamp()) result`,[h.root])).tickets.find(x=>x.id===id);
  await assert.rejects(save(offer,owner),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(save({...offer,definition:{...offer.definition,allowTransfer:'false'}}),/PLATFORM_INVALID_INPUT/);
  const created = await save(offer);
  const first = await read(created.id);
  assert.equal(first.definition.allowTransfer,false);
  const legacy = structuredClone(offer);
  delete legacy.definition.allowTransfer;
  await save(legacy,h.root,first);
  assert.equal((await read(created.id)).definition.allowTransfer,false);
  await assert.rejects(save(offer,h.root,first),/PLATFORM_CONFLICT/);

  // Preserve the choice when staging a new ticket while events are disabled.
  const events = enabled => db.query(`update platform_private.tenants set features=jsonb_set(features,'{events}',$1)
    where slug='gift-shop'`,[JSON.stringify(enabled)]);
  await events(false);
  const staged = await one(`select platform_private.root_closed_new_event_ticket(t,
    jsonb_build_object('actor',$1::text,'issuedAt',clock_timestamp(),'sessionExpiresAt',now()+interval '1 hour'),
    'admin.event-tickets.save',$2) draft from platform_private.tenants t where slug='gift-shop'`,
    [h.root,{offer,requestId:randomUUID(),payloadHash:'b'.repeat(64)}]);
  const projected = staged.draft.offers[0];
  assert.equal(projected.allow_transfer,false);
  assert.equal(await one(`select id from ${s}.event_tickets where event_ticket_id=$1`,[projected.event_ticket_id]),undefined);
  await events(true);
  assert.equal((await read(projected.event_ticket_id)).definition.allowTransfer,false);

  const terms = await one(`select id,version from ${s}.membership_terms where status='active' limit 1`)
    || await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
      values('v1','Gift','Synthetic terms','active',now(),$1,$1) returning id,version`,[owner]);
  const member = async (line,code,name) => {
    const {id} = await one(`insert into ${s}.members
    (line_user_id,member_code,display_name,status,membership_status,is_test_account)
    values($1,$2,$3,'active','pending',false) returning id`,[line,code,name]);
    await one(`select ${s}.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr')`,
      [line,terms.id,terms.version,line===sender?'+886912345678':'+886912345679',name]);
    return id;
  };
  const a = await member(sender,'GIFT-SENDER','林小安');
  const b = await member(recipient,'GIFT-RECEIVER','陳小明');
  const relation = async status => db.query(`update ${s}.member_friendships set status=$1 where requested_by=$2`,[status,a]);
  await db.query(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status)
    values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'pending')`,[a,b]);
  const list = async (line=sender) => (await service(`select ${s}.member_friend_action($1,'list') result`,[line])).friends;
  assert.equal((await list())[0].displayName,'陳○');
  await db.query(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,quota,allowed_tier_keys,ends_on,created_by,updated_by)
    values('AC451-REWARD','Synthetic referral','referral','active',1,array(select tier_key from ${s}.membership_tier_settings),current_date+7,$1,$1)`,[owner]);
  const accept = () => service(`select ${s}.member_friend_accept($1,'GIFT-SENDER') result`,[recipient]);
  await accept();
  await accept();
  const sources = line => service(`select ${s}.member_friend_referral_coupon_sources($1) result`,[line]);
  assert.deepEqual(Object.values(await sources(a)),['陳小明']);
  assert.deepEqual(await sources(b),{});
  assert.deepEqual(await one(`select count(*)::int n,bool_and(member_id=$1 AND status='pending') valid
    from ${s}.scheduled_grant_messages where request_id like 'FRIEND-COUPON-%'`,[a]),{n:1,valid:true});
  assert.deepEqual(await list(),[{memberCode:'GIFT-RECEIVER',displayName:'陳小明',status:'accepted',incoming:false}]);
  assert.equal((await list(recipient))[0].displayName,'林小安');
  assert.equal((await service(`select ${s}.member_friend_action($1,'lookup','GIFT-RECEIVER') result`,[sender])).displayName,'陳○');

  const {id,allow_transfer} = await one(`insert into ${s}.event_tickets(event_ticket_id,title,ticket_type,status,created_by,updated_by)
    values('AC451','Gift','coupon','draft',$1,$1) returning id,allow_transfer`,[owner]);
  assert.equal(allow_transfer,true);
  await db.query(`update ${s}.event_tickets set allow_transfer=false,status='active' where id=$1`,[id]);
  const claim = (await one(`select claim_id from ${s}.event_ticket_claims where event_ticket_id=$1 and member_id=$2`,[id,a])).claim_id;
  const request = randomUUID();
  const transfer = (key=request,shop=s,line=sender,target='GIFT-RECEIVER') =>
    service(`select ${shop}.transfer_event_ticket_to_friend($1,$2,$3,$4) result`,[line,claim,target,key]);
  const ledger = () => one(`select member_id,(select count(*)::int from ${s}.event_ticket_transfers where claim_id=$1) n
    from ${s}.event_ticket_claims where claim_id=$1`,[claim]);
  await assert.rejects(transfer(),/EVENT_TICKET_TRANSFER_DISABLED/);
  assert.deepEqual(await ledger(),{member_id:a,n:0});
  await db.query(`update ${s}.event_tickets set allow_transfer=true where id=$1`,[id]);
  await relation('blocked');
  assert.equal((await list())[0].displayName,'陳○');
  await assert.rejects(transfer(),/EVENT_TICKET_FRIEND_REQUIRED/);
  await relation('removed');
  assert.deepEqual(await list(),[]);
  assert.deepEqual(Object.values(await sources(a)),['好友']);
  await assert.rejects(transfer(),/EVENT_TICKET_FRIEND_REQUIRED/);
  await relation('accepted');
  await db.query(`update ${s}.event_ticket_claims set status='used' where claim_id=$1`,[claim]);
  await assert.rejects(transfer(),/EVENT_TICKET_TRANSFER_NOT_AVAILABLE/);
  await db.query(`update ${s}.event_ticket_claims set status='claimed' where claim_id=$1`,[claim]);
  const attempts = await Promise.all([transfer(),transfer()]);
  assert.deepEqual(attempts.map(x=>x.alreadyTransferred).sort(),[false,true]);
  await assert.rejects(transfer(randomUUID()),/EVENT_TICKET_TRANSFER_NOT_OWNED/);
  await assert.rejects(transfer(randomUUID(),s,recipient,'GIFT-SENDER'),/EVENT_TICKET_ALREADY_TRANSFERRED/);
  await db.query(`update ${s}.event_tickets set allow_transfer=false where id=$1`,[id]);
  await relation('removed');
  assert.equal((await transfer()).alreadyTransferred,true);
  assert.deepEqual(await ledger(),{member_id:b,n:1});

  const flags = Object.fromEntries(['membership','points','events','calendar','integrations','booking','testing','usage']
    .map(k => [k,['membership','events','booking','calendar'].includes(k)]));
  const next = await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
    [owner,'Synthetic second shop','gift-new',randomUUID()]);
  await service("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",
    [h.root,next.id,next.version,flags,randomUUID()]);
  const {runtime_schema:fresh} = await one("select runtime_schema from platform_private.tenants where slug='gift-new'");
  assert.match(fresh,/^business_[0-9a-f]{32}$/);
  await assert.rejects(transfer(request,fresh),/MEMBERSHIP_REQUIRED/);
  for (const shop of [s,fresh]) {
    assert.equal((await one(`select count(*)::int n from ${shop}.event_tickets where allow_transfer is null`)).n,0);
    const routine = shop+'.transfer_event_ticket_to_friend(text,text,text,text)';
    const result = await one(`select pg_get_functiondef($1::regprocedure) definition,
      has_function_privilege('anon',$1,'execute') outsider,has_function_privilege('authenticated',$1,'execute') member`,[routine]);
    assert.match(result.definition,/EVENT_TICKET_TRANSFER_DISABLED/);
    assert.equal(result.member||result.outsider,false);
  }
});

test('PG17 AC429: independent member controls, stale edit and receipt guards, fresh shop and root parity', async t => {
  const {loadReleasePlan,migrationSQL} = await import('../../../../scripts/supabase-release.mjs');
  const {migrations} = loadReleasePlan(root,'testing');
  const h = await fixture({...await database(),beforeVisibility:true});
  const {db} = h;
  t.after(()=>db.close());
  const owner = 'U'+'2'.repeat(32);
  const {runtime_schema:s} = await h.approve(owner,'prior-shop');
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations},'b'.repeat(40)));
  const one = async (text,args) => (await db.query(text,args)).rows[0];
  const service = (text,args) => db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  const flags = Object.fromEntries(['membership','points','events','calendar','integrations','booking','testing','usage']
    .map(k => [k,['membership','booking','calendar'].includes(k)]));
  const application = await service('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
    [owner,'Synthetic new shop','fresh-shop',randomUUID()]);
  await service("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",
    [h.root,application.id,application.version,flags,randomUUID()]);
  const fresh = (await one("select runtime_schema from platform_private.tenants where slug='fresh-shop'")).runtime_schema;
  await db.query('insert into public.booking_settings(id,updated_by,min_advance_days) values(1,$1,0) on conflict do nothing',[h.root]);
  const read = schema=>one(`select allow_member_booking_edit as edit,booking_receipt_review_enabled as receipt,
    updated_at::text as version from ${schema}.booking_settings where id=1`);
  const enabled = async schema=>{
    const {edit,receipt} = await read(schema);
    assert.deepEqual({edit,receipt},{edit:true,receipt:true});
  };
  for (const schema of ['public',s,fresh]) {
    await enabled(schema);
    assert.deepEqual(await one(`select has_function_privilege('anon',p.oid,'execute') a,
      has_function_privilege('authenticated',p.oid,'execute') u,has_function_privilege('service_role',p.oid,'execute') r
      from pg_proc p where p.proname='save_booking_shared_settings_v16' and p.pronamespace=$1::regnamespace`,
      [schema]),{a:false,u:false,r:true});
  }
  const editCalls = [['update_booking_bundle_with_benefits_reminder',12],['update_booking_bundle_with_benefits_reminder',13],
    ['update_group_booking_with_benefits_reminder_v2',16],['update_group_booking_with_benefits_reminder_v2',17]];
  const receiptCalls = [['prepare_booking_receipt_request',6],['finalize_booking_receipt_request',7]];
  const check = async (schema,calls,expected)=>{
    for (const [name,count] of calls) {
      await assert.rejects(service(`select ${schema}.${name}(${Array(count).fill('null').join(',')}) result`),
        e=>e.code==='P0001' && (expected ? e.message===expected : !/DISABLED/.test(e.message)),name);
    }
  };
  const save = (stamp,edit,receipt,actor=owner,months=null,copy=null) => service(`select ${s}.save_booking_shared_settings_v16(
    '09:00','18:00',30,0,0,'',10,false,'18:00',$1,$2,false,false,'[]','',null,null,3,null,$5,$6,$7,$3,$4) result`,
    [stamp,actor,edit,receipt,months,months!==null,copy]);
  const first = (await read(s)).version;
  await assert.rejects(save(first,false,false,'U'+'4'.repeat(32)),/ADMIN|FORBIDDEN/);
  const settings = (await save(first,false,null)).settings;
  assert.equal(settings.allow_member_booking_edit,false);
  assert.equal(settings.booking_receipt_review_enabled,true);
  await assert.rejects(save(first,true,false),/CONFLICT/);
  await check(s,editCalls,'MEMBER_BOOKING_EDIT_DISABLED');
  await check(s,receiptCalls);
  const token = 'a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
    select $1,$2,clock_timestamp(),id,'admin',clock_timestamp()+interval '5 minutes' from platform_private.tenants where slug='prior-shop'`,[token,h.root]);
  const native = (args,slug='prior-shop')=>service('select public.platform_root_native_booking_settings($1,$2,$3,$4) result',
    [slug,token,args?'admin.booking.settings.save':'admin.booking.manage.bootstrap',args??{}]);
  const boot=(await native()).settings;
  assert.equal(boot.allowMemberBookingEdit,false);
  assert.equal(boot.bookingReceiptReviewEnabled,true);
  const input={workStartTime:'09:00',workEndTime:'18:00',slotIntervalMinutes:30,minAdvanceDays:0,maxAdvanceDays:0,
    pendingBookingLimit:3,storeServiceMinutes:10,phoneBookingNumber:'',snapshotLocationRequired:false,snapshotLocations:[],
    expectedUpdatedAt:boot.updatedAt,bookingReceiptReviewEnabled:false};
  await assert.rejects(native(input,'fresh-shop'),/SESSION|FORBIDDEN|REQUIRED/);
  await assert.rejects(native({...input,allowMemberBookingEdit:'false'}),/INVALID_INPUT/);
  const off=(await native(input)).settings;
  assert.equal(off.allowMemberBookingEdit,false);
  assert.equal(off.bookingReceiptReviewEnabled,false);
  await check(s,receiptCalls,'BOOKING_RECEIPT_REVIEW_DISABLED');
  await check(s,editCalls,'MEMBER_BOOKING_EDIT_DISABLED');
  await enabled(fresh);
  await enabled('public');
  const changed = (await save(off.updatedAt,true,null,owner,2)).settings;
  assert.equal(changed.max_advance_months,2);
  assert.equal(changed.booking_receipt_review_enabled,false);
  const frontdesk = enabled=>db.query(`update platform_private.tenants set features=features||jsonb_build_object('frontdesk',$1::boolean)
    where runtime_schema=$2`,[enabled,s]);
  await frontdesk(false);
  await assert.rejects(save(changed.updated_at,null,true,owner,null,false),/FRONTDESK_UNAVAILABLE/);
  assert.equal((await read(s)).receipt,false);
  await frontdesk(true);
  const both = (await save(changed.updated_at,null,true,owner,null,false)).settings;
  assert.equal(both.append_frontdesk_copy_link,false);
  assert.equal(both.max_advance_months,2);
  assert.equal(both.allow_member_booking_edit,true);
  await enabled(s);
  await check(s,editCalls);
  await check(s,receiptCalls);
  await db.query(`update ${fresh}.booking_settings set allow_member_booking_edit=false,booking_receipt_review_enabled=false where id=1`);
  await check(fresh,editCalls,'MEMBER_BOOKING_EDIT_DISABLED');
  await check(fresh,receiptCalls,'BOOKING_RECEIPT_REVIEW_DISABLED');
  await enabled(s);
});

test('PG17 AC429-01/02: authenticated proxy, tenant-only search, member booking, atomic retry and scoped notices',async t=>{
  const {loadReleasePlan,migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const {migrations}=loadReleasePlan(root,'testing');
  const h=await fixture({...await database(),beforeVisibility:true});
  const {db}=h;
  t.after(()=>db.close());
  const owner='U'+'2'.repeat(32), user='U'+'3'.repeat(32), desk='U'+'4'.repeat(32);
  const shop=await h.approve(owner,'proxy-shop');
  const secondOwner='U'+'5'.repeat(32);
  const elsewhere=await h.approve(secondOwner,'other-shop');
  const s=shop.runtime_schema;
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations},'a'.repeat(40)));
  const one=async(text,args)=>(await db.query(text,args)).rows[0];
  const call=(text,args)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  const {version}=await one('select version from platform_private.merchant_owner_permissions where tenant_id=$1',[shop.id])||{};
  const admin=(input,actor=owner,tenant=shop.id,grant=version??null)=>call(
    'select public.platform_admin_member_booking($1,$2,clock_timestamp(),$3,$4) result',[tenant,actor,grant,input]);
  const hash='a'.repeat(64),handoff='b'.repeat(64);
  const native=(input,key=hash)=>call("select public.platform_root_native_member_booking('proxy-shop',$1,$2) result",[key,input]);
  const search={operation:'members',query:'AC429'};
  const page={operation:'members',page:true};
  const emptyPage={members:[],nextCursor:null};
  assert.deepEqual(await admin(page),emptyPage);
  await assert.rejects(native(page),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(admin(page,user),/BUSINESS_FORBIDDEN|ADMIN_REQUIRED|OPERATOR/);
  for (const bad of [{after:''},{after:null},{after:17},{page:'true'},{limit:500},{query:'x'},{memberId:randomUUID()}])
    await assert.rejects(admin({...page,...bad}),/INVALID_PROXY_BOOKING/);
  assert.deepEqual((await admin(search)).members,[]);
  await assert.rejects(admin(search,user),/BUSINESS_FORBIDDEN|ADMIN_REQUIRED|OPERATOR/);
  await assert.rejects(admin(search,owner,shop.id,8888),/BUSINESS_FORBIDDEN/);
  await assert.rejects(native(search),/WORKBENCH_SESSION_INVALID/);
  await call("select public.platform_root_merchant_workbench_handoff($1,'proxy-shop',clock_timestamp(),clock_timestamp()+interval '10 minutes','admin',$2) result",[h.root,handoff]);
  await call("select public.platform_root_merchant_workbench_exchange('proxy-shop','admin',$1,$2) result",[handoff,hash]);
  // AC493. The native proxy reads the tenant again after taking its locks.
  // A successful earlier workbench check must not authorize a later, closed row.
  const lockedPage=()=>one(`select platform_private.admin_member_booking(t,$2,$3,true) result
    from platform_private.tenants t where id=$1`,[shop.id,h.root,page]);
  assert.deepEqual((await lockedPage()).result,emptyPage);
  await db.query(`update platform_private.tenants set starts_at=clock_timestamp()+interval '1 hour',
    expires_at=null,expiry_mode='unlimited' where id=$1`,[shop.id]);
  await assert.rejects(lockedPage(),/BUSINESS_FORBIDDEN/);
  await assert.rejects(native(page),/BUSINESS_FORBIDDEN|WORKBENCH_SESSION_INVALID/);
  await db.query(`update platform_private.tenants set starts_at=clock_timestamp() where id=$1`,[shop.id]);
  assert.deepEqual((await lockedPage()).result,emptyPage);
  const {id:technicianId}=await one(`insert into ${s}.booking_technicians(name,gender) values('10','female') returning id`);
  const {id:otherTech}=await one(`insert into ${s}.booking_technicians(name,gender) values('11','female') returning id`);
  await db.query(`update ${s}.booking_settings set require_primary_technician=true,primary_technician_id=$1,
    primary_technician_ids=array[$1::uuid],max_party_size=3,work_start_time='08:00',work_end_time='20:00',
    min_advance_days=0,max_advance_days=30,slot_interval_minutes=30,technician_hours_enabled=false`,[technicianId]);
  await db.query(`insert into ${s}.booking_service_types(name) values('AC429')`);
  const {id:serviceId}=await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('服務 1',30,100,'AC429',$1) returning id`,[owner]);
  await db.query(`insert into ${s}.frontdesk_notice_recipients(line_user_id) values($1)`,[desk]);
  const {id:memberId}=await one(`insert into ${s}.members
    (line_user_id,member_code,display_name,status,membership_status,is_test_account,surname,salutation,booking_allowed_technician_ids)
    values($1,'AC429-01','陳會員','active','pending',false,'陳','ms',array[$2::uuid]) returning id`,[user,technicianId]);
  assert.deepEqual((await admin(search)).members,[]);
  const terms=await one(`select id,version from ${s}.membership_terms where status='active' limit 1`)
    || await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
      values('v1','AC429','Synthetic terms','active',now(),$1,$1) returning id,version`,[owner]);
  await one(`select ${s}.accept_membership_terms($1,$2,$3,true,'1990-01-01','+886912345678','陳','ms')`,[user,terms.id,terms.version]);
  const list=await admin(search);
  assert.deepEqual(list.members.map(m=>m.memberId),[memberId]);
  const select={operation:'members',memberId};
  assert.deepEqual(await native(select),list);
  await assert.rejects(admin(select,secondOwner,elsewhere.id),/PROXY_MEMBER_UNAVAILABLE/);
  await assert.rejects(admin({...select,query:'AC429'}),/INVALID_PROXY_BOOKING/);
  await assert.rejects(admin({...select,memberId:null}),/INVALID_PROXY_BOOKING/);
  assert.deepEqual(await admin(page,secondOwner,elsewhere.id),emptyPage);
  // Same display names, distinct complete public codes. Exclude a disabled
  // member, an unconsented member and a test user before setting the limit.
  await db.query(`insert into ${s}.members(line_user_id,member_code,display_name,status,membership_status,is_test_account)
    select 'U'||md5('AC429-'||n),'AB'||lpad(n::text,5,'0'),'林小姐','active','pending',n=8
    from generate_series(1,37) n`);
  await db.query(`select ${s}.accept_membership_terms('U'||md5('AC429-'||n),$1,$2,true,'1990-01-01',
    '+8869123456'||lpad(n::text,2,'0'),'林','ms') from generate_series(1,37) n where n<>10`,[terms.id,terms.version]);
  await db.query(`update ${s}.members set status='disabled' where member_code='AB00004'`);
  const first=await admin(page);
  assert.equal(first.members.length,20);
  assert.ok(first.nextCursor);
  assert.deepEqual(await native(page),first);
  const more={...page,after:first.nextCursor};
  const last=await native(more);
  assert.equal(last.nextCursor,null);
  assert.equal(last.members.length,15);
  const all=[...first.members,...last.members];
  const expected=(await db.query(`select id "memberId",member_code "memberCode",display_name "displayName"
    from ${s}.members where member_code not in ('AB00004','AB00008','AB00010') order by member_code`)).rows;
  assert.deepEqual(all,expected);
  assert.deepEqual(await admin({...page,after:all[14].memberCode}),{members:all.slice(15),nextCursor:null});
  assert.deepEqual(await admin({...page,after:all.at(-1).memberCode}),emptyPage);
  assert.equal((await admin({operation:'members',query:'AB'})).members.length,10);
  const pick={operation:'members',memberId:all[24].memberId};
  const picked=await admin(pick);
  assert.deepEqual(picked,await native(pick));
  assert.equal(picked.members.length,1);
  assert.equal(picked.members[0].memberCode,all[24].memberCode);
  assert.equal(picked.members[0].salutation,'ms');
  assert.ok(picked.activeTechnicianIds.includes(technicianId));
  // Removing earlier rows must not skip the next eligible choice.
  await db.query(`update ${s}.members set status='disabled' where id in ($1,$2)`,[all[0].memberId,all[19].memberId]);
  assert.deepEqual(await admin(more),last);
  await db.query(`update ${s}.members set status='disabled' where id=$1`,[pick.memberId]);
  await assert.rejects(native(pick),/PROXY_MEMBER_UNAVAILABLE/);
  assert.deepEqual((await native({...search,query:'陳'})).members,list.members);
  assert.equal(JSON.stringify(list).includes(user),false);
  assert.equal(JSON.stringify(list).includes('phone'),false);
  assert.deepEqual((await admin({...search,query:'%'})).members,[]);
  assert.deepEqual((await admin(search,secondOwner,elsewhere.id)).members,[]);
  const operator='U'+'6'.repeat(32);
  const op=(input,grant=1)=>admin(input,operator,shop.id,grant);
  const actions=['booking.edit','membership.records-scoped','membership.records'];
  await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[shop.id,operator,{booking:true,membership:true},actions]);
  await assert.rejects(op(search),/ADMIN_REQUIRED/);
  await db.query(`insert into ${s}.admins(line_user_id,display_name,role,status) values($1,'Test','admin','active')`,[operator]);
  await assert.rejects(op(search,2),/BUSINESS_FORBIDDEN/);
  assert.deepEqual((await op(search)).members,list.members);
  assert.deepEqual(await op(page),await admin(page));
  assert.deepEqual(await op(select),list);
  const changeGrant=(grants,features={booking:true,membership:true})=>db.query(
    `update platform_private.merchant_admin_grants set action_grants=$3,feature_grants=$4 where tenant_id=$1 and login_line_user_id=$2`,
    [shop.id,operator,grants,features]);
  await changeGrant(actions.slice(0,2));
  await assert.rejects(op(search),/OPERATOR_ACTION_FORBIDDEN/);
  await assert.rejects(op(more),/OPERATOR_ACTION_FORBIDDEN/);
  await assert.rejects(op(select),/OPERATOR_ACTION_FORBIDDEN/);
  await changeGrant(actions.slice(1));
  await assert.rejects(op(search),/BUSINESS_FORBIDDEN|OPERATOR_ACTION_FORBIDDEN/);
  await changeGrant(actions,{booking:true});
  await assert.rejects(op(search),/BUSINESS_FORBIDDEN/);
  await changeGrant(actions);
  await db.query(`update ${s}.admins set status='disabled' where line_user_id=$1`,[operator]);
  await assert.rejects(op(search),/ADMIN_REQUIRED/);
  const profile={operation:'profile',memberId};
  await assert.rejects(admin(profile,secondOwner,elsewhere.id),/PROXY_MEMBER_UNAVAILABLE/);
  await db.query(`update ${s}.members set status='disabled' where id=$1`,[memberId]);
  assert.deepEqual((await admin(search)).members,[]);
  await assert.rejects(admin(profile),/PROXY_MEMBER_UNAVAILABLE/);
  await db.query(`update ${s}.members set status='active' where id=$1`,[memberId]);
  const {day}=await one("select ((clock_timestamp() at time zone 'Asia/Taipei')::date+5)::text as day");
  const participants=[{technicianId,gender:'female',items:[{serviceId,quantity:1}]}];
  const create={operation:'create',memberId,requestId:'PROXY-'+randomUUID(),bookingDate:day,startTime:'10:00',participants,adminNote:'測試'};
  await assert.rejects(admin({...create,memberId:pick.memberId}),/PROXY_MEMBER_UNAVAILABLE/);
  await assert.rejects(admin({...create,participants:[{...participants[0],technicianId:otherTech}]}),/TECHNICIAN/);
  await assert.rejects(admin({...create,participants:[{...participants[0],gender:'male'}]}),/GENDER/);
  await assert.rejects(admin({...create,memberId:randomUUID()}),/PROXY_MEMBER_UNAVAILABLE/);
  // Hold the qualification row while two independent owner lookups reach
  // their first contended lock. A shared tenant lock followed by an upgrade
  // would deadlock here. Use actual PG lock state, no timing assumptions.
  const access=(await one("select pg_get_functiondef('platform_private.require_merchant_access(text,uuid,timestamptz)'::regprocedure) src")).src;
  assert.match(access,/from platform_private\.tenants[^;]+for update/i);
  const blocker=await db.connect(), readers=await Promise.all([db.connect(),db.connect()]);
  await blocker.query('begin');
  let checks;
  try{
    await blocker.query('select id from platform_private.admin_qualifications where applicant_line_user_id=$1 for update',[owner]);
    await Promise.all(readers.map(c=>c.query('set role service_role')));
    checks=Promise.allSettled(readers.map(c=>c.query(
      'select public.platform_admin_member_booking($1,$2,clock_timestamp(),$3,$4) result',
      [shop.id,owner,version??null,{...create,operation:'inspect',requestId:'PROXY-'+randomUUID()}])));
    const until=performance.now()+8000;
    let waiting=0;
    do {
      waiting=(await one("select count(*)::int n from pg_stat_activity where pid in ($1,$2) and wait_event_type='Lock'",
        readers.map(c=>c.processID))).n;
    } while(waiting<2&&performance.now()<until);
    assert.equal(waiting,2);
    // A qualification writer can still lock the merchant in that order.
    await blocker.query('select id from platform_private.tenants where id=$1 for update nowait',[shop.id]);
  }finally{ await blocker.query('rollback'); }
  for(const check of await checks){
    if(check.status==='rejected')throw check.reason;
    assert.equal(check.value.rows[0].result.member.id,memberId);
  }
  const results=await Promise.all([admin(create),admin(create)]);
  const booking=results[0].bookingId;
  assert.equal(results[1].bookingId,booking);
  assert.equal(results[0].status,'pending');
  assert.deepEqual(results.map(x=>x.replayed).sort(),[false,true]);
  await assert.rejects(admin({...create,startTime:'11:00'}),/REQUEST_ID_CONFLICT/);
  await assert.rejects(native(create),/REQUEST_ID_CONFLICT/);
  assert.deepEqual(await one(`select b.member_id,b.status,b.admin_note,b.service_recipient_member_id,p.technician_id,
    r.is_active from ${s}.bookings b join ${s}.booking_participants p on p.booking_id=b.id
      join ${s}.booking_participant_reservations r on p.id=r.participant_id where b.id=$1`,[booking]),
    {member_id:memberId,status:'pending',admin_note:'測試',service_recipient_member_id:null,technician_id:technicianId,is_active:true});
  const notices=async id=>(await db.query(`select recipient,split_part(message_text,chr(10),1) title from ${s}.notice_outbox
    where booking_id=$1 and channel='frontdesk'`,[id])).rows;
  assert.deepEqual(await notices(booking),[{recipient:desk,title:'【登記預約申請】'}]);
  assert.equal((await one(`select count(*)::int n from ${s}.booking_audit_events where target_id=$1 and actor_line_user_id=$2 and action='BOOKING_PROXY_REQUESTED'`,[booking,owner])).n,1);
  await db.query(`delete from ${s}.frontdesk_notice_recipients where line_user_id=$1`,[desk]);
  await db.query(`update ${s}.booking_settings set technician_hours_enabled=true`);
  await db.query("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)values($1,$2,'08:00','20:00')",[shop.id,technicianId]);
  const next={...create,requestId:'PROXY-'+randomUUID(),startTime:'15:00'};
  const rootResult=await native(next);
  assert.equal((await native(next)).bookingId,rootResult.bookingId);
  assert.deepEqual(await notices(rootResult.bookingId),[]);
  assert.equal((await one(`select count(*)::int n from ${s}.bookings where member_id=$1`,[memberId])).n,2);
  assert.equal((await one(`select count(*)::int n from ${elsewhere.runtime_schema}.bookings`)).n,0);
  // Only this technician's own assignments can enter the existing date
  // projection. No access to a general member's pending request.
  const dayOf=async (id=technicianId,start=null)=>(await one(
    'select platform_private.technician_booking_day($1,$2,$3,$4) result',[s,id,start,day])).result.bookings;
  const monthOf=async id=>(await one(
    "select platform_private.technician_booking_month($1,$2,null,date_trunc('month',$3::date)::date) result",[s,id,day])).result.dates;
  const shown=await dayOf();
  assert.equal(shown.length,2);
  assert.deepEqual(shown.map(row=>row.status),['pending','pending']);
  assert.deepEqual(shown[0].assignments[0].items,['服務 1']);
  assert.equal(shown[0].assignments[0].technicianName,'10');
  for(const privateValue of ['+886',user,memberId,booking,create.adminNote])assert.equal(JSON.stringify(shown).includes(privateValue),false);
  assert.deepEqual(await dayOf(otherTech),[]);
  assert.deepEqual(await dayOf(technicianId,'2099-01-01T00:00:00Z'),[]);
  assert.deepEqual(await monthOf(technicianId),[day]);
  assert.deepEqual(await monthOf(otherTech),[]);
  // AC429-02. The two shared routes store an opaque routing marker, not a
  // copy of the local notice. Exercise the real trigger, lease and renderer.
  const {sharedFrontdeskOperationsNotice}=await import('../../../supabase/functions/booking-line-notifications/shared-frontdesk-notice.mjs');
  const sharedStaff='U'+'7'.repeat(32),portal='2010123456',provider='2010999999';
  for(const [tenant,login] of [[shop,'2010666666'],[elsewhere,provider]]){
    await db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb,
      module_line=jsonb_build_object('booking',jsonb_build_object('frontdesk',jsonb_build_object(
        'enabled',true,'loginChannelId',$2::text,'liffId',$2::text||'-desk','oaId','@local','revision',1))) where id=$1`,[tenant.id,login]);
    await db.query(`insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
      values($1,'booking','frontdesk','custom',$2,$3,now())`,[tenant.id,login,{version:1,iv:'a'.repeat(16),data:'b'.repeat(48)}]);
  }
  await db.query("update platform_private.shared_frontdesk_portal set enabled=true,login_channel_id=$1,liff_id=$1||'-shared' where singleton",[portal]);
  const staff=await one(`insert into platform_private.shared_frontdesk_staff(login_channel_id,identity_generation,line_user_id,display_name,status)
    select $1,identity_generation,$2,'Shared staff','approved' from platform_private.shared_frontdesk_portal where singleton returning id`,[portal,sharedStaff]);
  await db.query('insert into platform_private.shared_frontdesk_stores(tenant_id,enabled,allow_notify) values($1,true,true)',[shop.id]);
  await db.query('insert into platform_private.shared_frontdesk_merchant_consents(tenant_id,enabled) values($1,true)',[shop.id]);
  await db.query('insert into platform_private.shared_frontdesk_grants(tenant_id,staff_id,can_notify) values($1,$2,true)',[shop.id,staff.id]);
  await db.query(`insert into platform_private.shared_frontdesk_notice_proofs(tenant_id,staff_id,source_key)
    select id,$2,platform_private.shared_frontdesk_notice_source(t)->>'proofKey' from platform_private.tenants t where id=$1`,[shop.id,staff.id]);
  const claim=(job,tenant=shop,attempt=1)=>call('select public.platform_shared_frontdesk_notice_delivery($1,$2,$3) result',[tenant.id,job.id,attempt]);
  const deliver=async (id,marker,proxy)=>{
    const jobs=(await db.query(`update ${s}.notice_outbox set status='sending',attempt_count=1
      where booking_id=$1 and channel='shared_frontdesk' and status='pending' returning *`,[id])).rows;
    assert.equal(jobs.length,1);
    const [job]=jobs;
    assert.equal(job.message_text,marker);
    assert.equal(job.recipient,sharedStaff);
    assert.equal(await claim(job,elsewhere),null);
    assert.equal(await claim(job,shop,2),null);
    const route=await claim(job);
    assert.equal(route?.recipientId,sharedStaff);
    assert.equal(route.proxyBookingCreated,proxy?true:undefined);
    assert.equal(route.reviewMessage,null);
    const notice=sharedFrontdeskOperationsNotice(job,route);
    assert.equal(notice.message_text.startsWith('【登記預約申請】'),proxy,notice.message_text);
    for(const value of [user,memberId,id,create.adminNote,'陳會員','服務 1'])assert.equal(JSON.stringify(notice).includes(value),false);
    return job;
  };
  const ordinary=await one(`select r.id from ${s}.create_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,time '18:00',$4,'','member',null,null,null,'[]',false,time '09:00') r`,
    ['BOOK-'+randomUUID(),memberId,day,participants]);
  assert.ok(ordinary.id);
  assert.deepEqual(await dayOf(),shown);
  await deliver(ordinary.id,'櫃檯預約通知',false);
  const pair=await Promise.all(['12:00','13:30'].map(startTime=>admin({...create,requestId:'PROXY-'+randomUUID(),startTime})));
  assert.equal(new Set(pair.map(r=>r.bookingId)).size,2);
  assert.equal(pair.every(r=>r.replayed===false&&r.status==='pending'),true);
  const shared=await deliver(pair[0].bookingId,'櫃檯預約通知',true);
  // AC493. Both routes must recheck the target shop immediately before dispatch.
  const pausedClaim=async job=>{
    await db.query("update platform_private.tenants set starts_at=clock_timestamp()+interval '1 hour' where id=$1",[shop.id]);
    const result=await claim(job);
    await db.query("update platform_private.tenants set starts_at=clock_timestamp() where id=$1",[shop.id]);
    assert.equal((await claim(job))?.recipientId,sharedStaff);
    return result;
  };
  const portalWhileClosed=await pausedClaim(shared);
  await db.query('update platform_private.shared_frontdesk_grants set can_notify=false where staff_id=$1',[staff.id]);
  assert.equal(await claim(shared),null);
  const other=await one(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status)
    values($1,$2,$3,'Source desk',clock_timestamp(),'approved') returning id`,[elsewhere.id,provider,sharedStaff]);
  await db.query(`insert into platform_private.frontdesk_notification_proofs(staff_id,source_key)
    select $2,platform_private.frontdesk_effective_notification(t)->>'key' from platform_private.tenants t where id=$1`,[elsewhere.id,other.id]);
  await db.query('update platform_private.merchant_frontdesk_shared_source set tenant_id=$1,version=2 where singleton',[elsewhere.id]);
  await db.query('insert into platform_private.merchant_frontdesk_shared_choices(tenant_id,source_version) values($1,2)',[shop.id]);
  const adopted={...create,requestId:'PROXY-'+randomUUID(),startTime:'16:30'};
  const {bookingId:adoptedId}=await admin(adopted);
  assert.equal((await admin(adopted)).replayed,true);
  const adoptedJob=await deliver(adoptedId,'merchant-source:2',true);
  const sourceWhileClosed=await pausedClaim(adoptedJob);
  assert.deepEqual([portalWhileClosed===null,sourceWhileClosed===null],[true,true]);
  await db.query('update platform_private.merchant_frontdesk_shared_source set version=3 where singleton');
  assert.equal(await claim(adoptedJob),null);
  for(const role of ['anon','authenticated','service_role']){
    assert.equal((await one("select has_function_privilege($1,'platform_private.shared_frontdesk_proxy_notice(text,uuid,text)','execute') ok",[role])).ok,false);
  }
  for(const fn of ['public.platform_admin_member_booking(uuid,text,timestamptz,integer,jsonb)','public.platform_root_native_member_booking(text,text,jsonb)']){
    for(const role of ['anon','authenticated','service_role'])assert.equal((await one('select has_function_privilege($1,$2,$3) ok',[role,fn,'execute'])).ok,role==='service_role');
  }
  // AC452. Both commands use the same technician-day conflict guard. A
  // pending assignment blocks leave without returning the member's data.
  const blocked=async date=>(await one(`select platform_private.technician_leave_day_state(t,$2,date_trunc('month',$3::date)::date) result
    from platform_private.tenants t where t.id=$1`,[shop.id,technicianId,date])).result.blockedDates;
  const leave=(action='get',body={})=>call(
    'select public.platform_admin_technician_availability($1,$2,clock_timestamp(),$3,$4,$5) result',
    [owner,shop.id,technicianId,action,body]);
  const beforeLeave=await leave();
  const off=date=>leave('vacation.save',{expectedVersion:beforeLeave.version,addDates:[date],removeDates:[]});
  assert.deepEqual(await blocked(day),[day]);
  await assert.rejects(off(day),/TECHNICIAN_BOOKING_CONFLICT/);
  const {d,e}=await one("select ($1::date+1)::text d,($1::date+2)::text e",[day]);
  const reserve=date=>admin({...create,requestId:'PROXY-'+randomUUID(),bookingDate:date});
  const pending=await reserve(d);
  assert.ok((await blocked(d)).includes(d));
  await db.query(`update ${s}.bookings set status='cancelled',cancelled_by=$1,cancelled_at=clock_timestamp() where id=$2`,[owner,pending.bookingId]);
  assert.ok(!(await blocked(d)).includes(d));
  const race=await Promise.allSettled([reserve(e),off(e)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.match(race.find(x=>x.status==='rejected').reason.message,/TECHNICIAN_BOOKING_CONFLICT|BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  const afterRace=await leave();
  assert.notEqual((await blocked(e)).includes(e),afterRace.vacations.some(v=>v.startDate===e));
  const afterCancel=await leave('vacation.save',{expectedVersion:afterRace.version,addDates:[d],removeDates:[]});
  assert.ok(afterCancel.vacations.some(v=>v.startDate===d));

});

test('PG17 AC452: calendar, shift limits, one edit and independently granted booking parameters',async t=>{
  const {loadReleasePlan,migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const {migrations}=loadReleasePlan(root,'testing');
  const h=await fixture({...await database(),beforeVisibility:true});
  const {db}=h;
  t.after(()=>db.close());
  const owner='U'+'2'.repeat(32);
  const shop=await h.approve(owner,'schedule-shop');
  const s=shop.runtime_schema;
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations},'a'.repeat(40)));
  const one=async(text,args)=>(await db.query(text,args)).rows[0];
  const call=(text,args)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  const {id:tech}=await one(`insert into ${s}.booking_technicians(name,gender) values('10','female') returning id`);
  const availability=(id,action='get',body={},who=owner)=>call(
    'select public.platform_admin_technician_availability($1,$2,clock_timestamp(),$3,$4,$5) result',
    [who,shop.id,id,action,body]);
  const policy=(operation='get',input={})=>call(
    'select public.platform_admin_technician_leave_policy($1,$2,clock_timestamp(),$3,$4) result',
    [owner,shop.id,operation,input]);
  const original=await availability(tech);
  const initialPolicy=await policy();
  assert.equal(original.canEditParameters,false);
  assert.ok(Array.isArray(initialPolicy.shifts));
  assert.equal(original.canGrantTemporaryEdit,false);
  assert.equal(original.schedule.bookingBufferMinutes,undefined);
  const pairs=[['10',tech]];
  const users=['U'+'7'.repeat(32),'U'+'8'.repeat(32),'U'+'9'.repeat(32)];
  await db.query(`insert into platform_private.technician_routes(tenant_id,messaging_channel_id,envelope,bot_user_id,config)
    values($1,'2010888878','{}','U'||repeat('3',32),'{"enabled":true,"loginChannelId":"2010888877","messagingChannelId":"2010888878","identityRevision":1}')`,[shop.id]);
  for (const name of ['37','50']){
    const {id}=await one(`insert into ${s}.booking_technicians(name,gender) values($1,'female') returning id`,[name]);
    pairs.push([name,id]);
  }
  const [,second,third]=pairs.map(x=>x[1]);
  for(const [index,[name,id]] of pairs.entries()){
    await db.query(`insert into platform_private.technician_applications
     (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision,technician_id,status)
     values($1,'2010888877',$2,$3,'2010888878',1,$4,'approved')`,[shop.id,users[index],name,id]);
    await availability(id,'schedule.save',{expectedVersion:(await availability(id)).version,
     workStartTime:index===2?'18:00':'09:00',workEndTime:index===2?'02:00':'19:00'});
  }
  const self=(index,op='bootstrap',input={})=>call(
   "select public.platform_technician_request($1,$2,'2010888877',clock_timestamp(),$3,$4) result",
   [shop.id,users[index],op,input]);
  const calendar=(index,day)=>call(
   "select public.platform_technician_booking_workspace($1,$2,'2010888877',clock_timestamp(),'booking.month',$3) result",
   [shop.id,users[index],{month:day.slice(0,7)+'-01'}]);
  const {a,b,c,through,outside}=await one(`select (d+2)::text a,(d+3)::text b,(d+4)::text c,
    platform_private.technician_leave_through(d,1)::text as through,(platform_private.technician_leave_through(d,1)+1)::text as outside
    from (select (clock_timestamp() at time zone 'Asia/Taipei')::date d) days`);
  assert.deepEqual(await one(`select platform_private.technician_leave_through('2027-12-15',1)::text jan,
    platform_private.technician_leave_through('2028-01-31',1)::text feb`),{jan:'2028-01-31',feb:'2028-02-29'});
  // A different roster entry may have exactly the same hours and no
  // vacations. A draft opened for the original assignment cannot follow
  // the login to the new one. Exercise both writes without persisting a swap.
  const assigned=await self(0);
  const replaceLink=async(action,values)=>db.transaction(async tx=>{
    await tx.query(`update platform_private.technician_applications
      set technician_id=null,version=version+1 where tenant_id=$1 and technician_id in ($2,$3)`,[shop.id,tech,second]);
    await tx.query(`update platform_private.technician_applications
      set technician_id=$3,version=version+1 where tenant_id=$1 and line_user_id=$2`,[shop.id,users[0],second]);
    await tx.exec('set local role service_role');
    const ask=async(op,params)=>(await tx.query(
     "select public.platform_technician_request($1,$2,'2010888877',clock_timestamp(),$3,$4) result",
     [shop.id,users[0],op,params])).rows[0].result;
    const replacement=await ask('bootstrap',{});
    assert.deepEqual(replacement.schedule,assigned.schedule);
    assert.deepEqual(replacement.vacations,assigned.vacations);
    assert.equal(replacement.application.linked,true);
    assert.ok(!JSON.stringify(replacement).includes(second));
    await ask(action,{...values,expectedVersion:assigned.version});
    throw new Error('old assignment accepted a draft');
  });
  await assert.rejects(replaceLink('schedule.save',{workStartTime:'09:15',workEndTime:'19:00'}),/PLATFORM_CONFLICT/);
  await assert.rejects(replaceLink('vacation.edit',{addDates:[a],removeDates:[]}),/PLATFORM_CONFLICT/);
  // Stand in for Supabase Realtime in this isolated database. No transport
  // data is allowed beyond an empty private invalidation for the right shop.
  assert.equal((await self(0)).leavePolicy.revision,0);
  await db.exec(`create schema if not exists realtime;
    create table realtime.policy_frames(payload jsonb,event text,topic text,private boolean);
    create function realtime.send(jsonb,text,text,boolean) returns void language sql as
     'insert into realtime.policy_frames values($1,$2,$3,$4)';`);
  const read=await policy();
  const shiftQuotas=[{startTime:'09:00',endTime:'19:00',maxPeople:1},{startTime:'18:00',endTime:'02:00',maxPeople:1}];
  assert.deepEqual(read.shifts,shiftQuotas.map(({startTime,endTime})=>({startTime,endTime})));
  const settings={...read.policy,enabled:true,maxMonths:1,shiftQuotas};
  const save=patch=>policy('save',{version:read.version,policy:{...settings,...patch}});
  await assert.rejects(save({shiftQuotas:[{...shiftQuotas[0],startTime:'05:00'}]}),/TECHNICIAN_LEAVE_INVALID_POLICY/);
  await assert.rejects(save({shiftQuotas:[shiftQuotas[0],shiftQuotas[0]]}),/TECHNICIAN_LEAVE_INVALID_POLICY/);
  await save({});
  await assert.rejects(save({}),/PLATFORM_CONFLICT/);
  const {rows:frames}=await db.query('select * from realtime.policy_frames');
  const digest=require('node:crypto').createHash('sha256').update(shop.id).digest('hex');
  assert.deepEqual(frames,[{payload:{},event:'invalidate',topic:'technician-leave:'+digest,private:true}]);
  // Later saves must still succeed and advance the active revision when
  // the auxiliary delivery service is unavailable.
  await db.exec('drop function realtime.send(jsonb,text,text,boolean)');
  const profile=await self(0);
  assert.equal(profile.leavePolicy.latestDate,through);
  assert.equal(profile.leavePolicy.revision,read.version+1);
  assert.deepEqual(profile.leavePolicy.shift,{startTime:'09:00',endTime:'19:00'});
  assert.deepEqual(profile.leavePolicy.shiftQuotas,[shiftQuotas[0]]);
  assert.deepEqual((await self(2)).leavePolicy.shiftQuotas,[shiftQuotas[1]]);
  assert.equal(profile.schedule.earlyBookingMinutes,0);
  const edit=(i,profile,addDates,removeDates=[])=>self(i,'vacation.edit',{
    expectedVersion:profile.version,temporaryEditVersion:profile.leavePolicy.temporaryEditVersion,addDates,removeDates});
  await assert.rejects(edit(0,profile,[outside]),/TECHNICIAN_LEAVE_MONTH_LIMIT/);
  const contender=await self(1);
  const outcomes=await Promise.allSettled([edit(0,profile,[a]),edit(1,contender,[a])]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.match(outcomes.find(r=>r.status==='rejected').reason.message,/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  const winner=outcomes[0].status==='fulfilled'?0:1,loser=1-winner;
  const marked=await calendar(loser,a);
  assert.ok(marked.fullDates.includes(a));
  assert.deepEqual(marked.blockedDates,[]);
  assert.ok(!(await calendar(2,a)).fullDates.includes(a),'overlapping night shift has its own quota');
  await edit(2,await self(2),[a]);
  await edit(loser,await self(loser),[b,through]);
  await assert.rejects(self(2,'schedule.save',{workStartTime:'09:00',workEndTime:'19:00'}),
    /TECHNICIAN_SCHEDULE_LEAVE_QUOTA_EXCEEDED/);
  // A move into a full shift is legal if the same form also cancels
  // the affected leave. A failed addition must roll back both changes.
  const night=await availability(third);
  const changeShift=async(vacationDates,verify=false)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    await tx.query('select platform_private.apply_admin_technician_setup(t,$2,$3) from platform_private.tenants t where t.id=$1',
      [shop.id,third,{expectedVersion:night.version,workStartTime:'09:00',workEndTime:'19:00',
        vacationDates,removeVacationDates:[a]}]);
    if(verify){
      const {rows:[{state}]}=await tx.query('select platform_private.technician_availability_state(t,$2,false) state from platform_private.tenants t where t.id=$1',
        [shop.id,third]);
      assert.equal(state.schedule.workStartTime,'09:00');
      assert.deepEqual(state.vacations.map(x=>x.startDate),[c]);
      throw new Error('test-only rollback');
    }
  });
  await assert.rejects(changeShift([c],true),/test-only rollback/);
  await assert.rejects(changeShift([a]),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(changeShift([b]),/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  assert.equal((await availability(third)).version,night.version);
  const id=pairs[winner][1];
  const give=state=>availability(id,'vacation.grant',{expectedVersion:state.version,temporaryEditVersion:state.temporaryEditVersion});
  const before=await availability(id);
  await availability(id,'vacation.save',{expectedVersion:before.version,addDates:[c],removeDates:[]});
  const locked=await self(winner);
  await assert.rejects(edit(winner,locked,[],[c]),/TECHNICIAN_VACATION_MANAGED/);
  const current=await availability(id);
  const open=await give(current);
  assert.equal(open.temporaryEditOpen,true);
  assert.equal((await self(loser)).leavePolicy.temporaryEditOpen,false);
  await assert.rejects(give(current),/PLATFORM_CONFLICT/);
  const granted=await self(winner);
  // Imported legacy dates may lack reliable authorship. The one-use edit
  // must never silently take ownership of this data.
  const source=value=>db.query('update platform_private.technician_vacations set source=$4 where tenant_id=$1 and technician_id=$2 and start_date=$3',[shop.id,id,c,value]);
  await source('legacy');
  await assert.rejects(edit(winner,await self(winner),[],[c]),/TECHNICIAN_VACATION_MANAGED/);
  await source('admin');
  await assert.rejects(edit(winner,granted,[b],[c]),/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  await assert.rejects(edit(winner,granted,[]),/PLATFORM_INVALID_INPUT/);
  assert.deepEqual(await self(winner),granted);
  const swaps=await Promise.allSettled([edit(winner,granted,[],[c]),edit(winner,granted,[],[c])]);
  assert.equal(swaps.filter(r=>r.status==='fulfilled').length,1);
  assert.match(swaps.find(r=>r.status==='rejected').reason.message,/PLATFORM_CONFLICT/);
  const closed=await availability(id);
  assert.equal(closed.temporaryEditOpen,false);
  assert.ok(!closed.vacations.some(v=>v.startDate===c));
  await give(closed);
  await assert.rejects(edit(winner,granted,[],[c]),/PLATFORM_CONFLICT/);
  assert.equal((await self(winner)).leavePolicy.temporaryEditOpen,true);
  assert.equal((await one("select count(*)::int n from platform_private.audit_events where tenant_id=$1 and action='TECHNICIAN_TEMPORARY_LEAVE_USED'",[shop.id])).n,1);
  const operator='U'+'6'.repeat(32);
  const right='booking.technician-parameters';
  const input={expectedVersion:closed.version,earlyBookingMinutes:30,bookingBufferMinutes:10,maxEndOverrunMinutes:30};
  assert.equal(closed.schedule.earlyBookingMinutes,undefined);
  await assert.rejects(availability(id,'schedule.save',{...input,workStartTime:'09:00',workEndTime:'19:00'}),/PLATFORM_INVALID_INPUT/);
  const setParams=(obj=input,who=operator)=>availability(id,'parameters.save',obj,who);
  await assert.rejects(setParams(input,owner),/BUSINESS_FORBIDDEN/);
  await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[shop.id,operator,{booking:true},[right]]);
  const visible=await availability(id,'get',{},operator);
  assert.equal(visible.canEditParameters,true);
  assert.equal(visible.vacations,undefined);
  assert.equal(visible.schedule.workStartTime,undefined);
  await assert.rejects(availability(id,'schedule.save',{...input,workStartTime:'12:00',workEndTime:'20:00'},operator),/BUSINESS_FORBIDDEN/);
  await assert.rejects(setParams({...input,bookingBufferMinutes:121}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(setParams({...input,maxEndOverrunMinutes:181}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(setParams({...input,bookingBufferMinutes:null}),/PLATFORM_INVALID_INPUT/);
  assert.equal(closed.inheritsBookingBuffer,undefined);
  assert.equal(visible.inheritsBookingBuffer,true);
  await db.exec(`update ${s}.booking_settings set slot_buffer_minutes=5 where id=1`);
  const standard=await availability(id,'get',{},operator);
  assert.equal(standard.schedule.bookingBufferMinutes,5);
  const inherited=await setParams({expectedVersion:standard.version,earlyBookingMinutes:30,maxEndOverrunMinutes:30});
  assert.equal(inherited.inheritsBookingBuffer,true);
  assert.equal((await one('select booking_buffer_minutes m from platform_private.technician_schedules where tenant_id=$1 and technician_id=$2 and archived_at is null',[shop.id,id])).m,null);
  await db.exec(`update ${s}.booking_settings set slot_buffer_minutes=10 where id=1`);
  const refreshed=await availability(id,'get',{},operator);
  assert.equal(refreshed.schedule.bookingBufferMinutes,10);
  assert.equal((await self(winner)).schedule.bookingBufferMinutes,10);
  input.expectedVersion=refreshed.version;
  const after=await setParams();
  assert.equal(after.inheritsBookingBuffer,false);
  await assert.rejects(setParams({expectedVersion:after.version,maxEndOverrunMinutes:5}),/PLATFORM_INVALID_INPUT/);
  assert.notEqual(after.version,refreshed.version,'pinning the same effective buffer must invalidate stale admin forms');
  assert.deepEqual(after.schedule,{earlyBookingMinutes:30,bookingBufferMinutes:10,maxEndOverrunMinutes:30});
  await assert.rejects(setParams(),/PLATFORM_CONFLICT/);
  const seen=await self(winner);
  assert.deepEqual(seen.schedule,{workStartTime:'09:00',workEndTime:'19:00',earlyBookingMinutes:30,bookingBufferMinutes:10,maxEndOverrunMinutes:30});
  await assert.rejects(self(winner,'schedule.save',{...seen.schedule,expectedVersion:granted.version}),/PLATFORM_CONFLICT/);
  await self(winner,'schedule.save',{...seen.schedule,expectedVersion:seen.version,bookingBufferMinutes:20});
  assert.equal((await availability(id,'get',{},operator)).schedule.bookingBufferMinutes,20);
  await db.query("update platform_private.merchant_admin_grants set action_grants=$2 where tenant_id=$1",[shop.id,['booking.roster']]);
  await assert.rejects(setParams({...input,expectedVersion:after.version}),/BUSINESS_FORBIDDEN/);
  const hash='a'.repeat(64),handoff='b'.repeat(64);
  await call("select public.platform_root_merchant_workbench_handoff($1,'schedule-shop',clock_timestamp(),clock_timestamp()+interval '10 minutes','admin',$2) result",[h.root,handoff]);
  await call("select public.platform_root_merchant_workbench_exchange('schedule-shop','admin',$1,$2) result",[handoff,hash]);
  const rootAdmin=(operation,body={})=>call("select public.platform_root_native_technician_availability('schedule-shop',$1,$2,$3,$4) result",[hash,operation,id,body]);
  const rootRead=await rootAdmin('get');
  assert.equal(rootRead.canEditParameters,true);
  assert.equal(rootRead.schedule.bookingBufferMinutes,20);
  const zero=await rootAdmin('parameters.save',{expectedVersion:rootRead.version,bookingBufferMinutes:0,maxEndOverrunMinutes:0});
  assert.equal(zero.schedule.maxEndOverrunMinutes,0);
  assert.equal(zero.schedule.bookingBufferMinutes,0);
  assert.equal((await self(winner)).schedule.bookingBufferMinutes,0);
  const legacy=(action,token=null,data={})=>call(
    "select public.platform_root_merchant_technician_schedule($1,'schedule-shop',clock_timestamp(),$2,$3,$4,$5) result",
    [h.root,action,id,token,data]);
  const legacyView=await legacy('get');
  assert.equal(legacyView.schedule.earlyBookingMinutes,30);
  assert.equal(legacyView.canEditParameters,true);
  const latest=await legacy('parameters.save',legacyView.version,{earlyBookingMinutes:0,bookingBufferMinutes:120,maxEndOverrunMinutes:180});
  assert.equal(latest.schedule.earlyBookingMinutes,0);
  assert.equal((await self(winner)).schedule.bookingBufferMinutes,120);
  const version=(await one('select version from platform_private.merchant_owner_permissions where tenant_id=$1',[shop.id]))?.version??0;
  const grant=(v,features,actions)=>call(
    'select public.platform_root_save_merchant_owner_permissions($1,$2,$3,$4,$5,$6) result',
    [h.root,shop.id,owner,v,features,actions]);
  const enabled=await grant(version,{booking:true},[right]);
  const ownerView=await availability(id);
  assert.equal(ownerView.canEditParameters,true);
  assert.equal(ownerView.schedule.maxEndOverrunMinutes,180);
  await setParams({...input,expectedVersion:ownerView.version},owner);
  const {id:unrostered}=await one(`insert into ${s}.booking_technicians(name,gender) values('67','male') returning id`);
  await assert.rejects(availability(unrostered,'parameters.save',{...input,expectedVersion:(await availability(unrostered)).version}),/TECHNICIAN_SCHEDULE_REQUIRED/);
  await grant(enabled.version,null,null);
  assert.equal((await availability(id)).canEditParameters,false);
  await assert.rejects(setParams({...input,expectedVersion:(await availability(id)).version},owner),/BUSINESS_FORBIDDEN/);
  // A temporarily unpublished technician's already lawful leave survives.
  // If a colleague then takes that day, publishing the technician again
  // makes the day full, never removes existing leave and admits no third.
  const {reopen}=await one("select ($1::date+4)::text as reopen",[a]);
  const active=(idx,flag)=>db.query(`update ${s}.booking_technicians set is_active=$2 where id=$1`,[pairs[idx][1],flag]);
  const holiday=async idx=>{
    const tid=pairs[idx][1];
    const current=await availability(tid);
    return availability(tid,'vacation.save',{expectedVersion:current.version,addDates:[reopen],removeDates:[]});
  };
  await holiday(winner);
  await active(winner,false);
  await holiday(loser);
  await active(winner,true);
  assert.equal((await one('select count(*)::int as n from platform_private.technician_vacations where tenant_id=$1 and archived_at is null and start_date=$2',[shop.id,reopen])).n,2);
  assert.ok((await calendar(loser,reopen)).fullDates.includes(reopen));
  await db.query(`update ${s}.booking_settings set technician_hours_enabled=true`);
  const noHours=(await one('select platform_private.technician_leave_profile(t,$2) profile from platform_private.tenants t where t.id=$1',[shop.id,unrostered])).profile;
  assert.equal(noHours.shift,null);
  assert.deepEqual(noHours.shiftQuotas,[]);
  const firstHours=await availability(unrostered,'schedule.save',{expectedVersion:(await availability(unrostered)).version,workStartTime:'09:00',workEndTime:'19:00'});
  await assert.rejects(availability(unrostered,'vacation.save',{expectedVersion:firstHours.version,addDates:[reopen],removeDates:[]}),/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  const lastPolicy=await policy();
  const allMonths=await policy('save',{version:lastPolicy.version,policy:{...lastPolicy.policy,maxMonths:24}});
  assert.equal(allMonths.policy.maxMonths,24);
  const longHorizon=await self(2);
  const {last}=await one("select platform_private.technician_leave_through((clock_timestamp() at time zone 'Asia/Taipei')::date,24)::text last");
  assert.equal(longHorizon.leavePolicy.latestDate,last);
  await edit(2,longHorizon,[last]);
  assert.equal((await legacy('get')).vacationHorizon,last);
  assert.equal((await rootAdmin('get')).vacationHorizon,last);
  const lastSeen=await availability(third);
  assert.equal(lastSeen.vacationHorizon,last);
  // A later month reduction cannot strand previously lawful leave.
  const adminAssigned=await availability(id,'vacation.save',{
    expectedVersion:(await availability(id)).version,addDates:[last],removeDates:[]});
  const short=await policy('save',{version:allMonths.version,policy:{...allMonths.policy,maxMonths:1}});
  assert.equal((await self(0)).leavePolicy.revision,short.version);
  const shorter=await self(2);
  assert.equal(shorter.leavePolicy.latestDate,through);
  assert.ok(Array.isArray((await calendar(2,last)).blockedDates));
  await edit(2,shorter,[],[last]);
  await assert.rejects(edit(2,await self(2),[last]),/TECHNICIAN_LEAVE_MONTH_LIMIT|PLATFORM_INVALID_INPUT/);
  await policy('save',{version:short.version,policy:{...short.policy,enabled:false}});
  const removed=await availability(id,'vacation.save',{expectedVersion:adminAssigned.version,addDates:[],removeDates:[last]});
  assert.ok(!removed.vacations.some(v=>v.endDate===last));
  await assert.rejects(availability(id,'vacation.save',{expectedVersion:removed.version,addDates:[],removeDates:[last]}),/PLATFORM_CONFLICT/);
});

test('PG17 AC499-01/05: append, reorder, conflict, retry and live authority on the complete merchant roster',async t=>{
  const {loadReleasePlan,migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const migrations=loadReleasePlan(root,'testing').migrations.filter(m=>m.version<='20270101160002');
  const h=await fixture({...await database(),beforeVisibility:true});
  const {db}=h;
  t.after(()=>db.close());
  const owner='U'+'2'.repeat(32),operator='U'+'6'.repeat(32);
  const shop=await h.approve(owner,'order-shop'),other=await h.approve('U'+'5'.repeat(32),'other-shop');
  const s=shop.runtime_schema;
  // Model an older profile, created before gender was required on new rows.
  await db.query(`insert into ${other.runtime_schema}.booking_technicians(name,sort_order,created_by)
    values ('歷史技師',12,$1)`,[h.root]);
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations},'a'.repeat(40)));
  const one=async(text,args)=>(await db.query(text,args)).rows[0];
  const call=(text,args)=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(text,args)).rows[0].result;
  });
  const {version}=await one('select version from platform_private.merchant_owner_permissions where tenant_id=$1',[shop.id])||{};
  const admin=(input,actor=owner,grant=version??null,tenant=shop.id)=>call(
    'select public.platform_admin_reorder_technicians($1,$2,clock_timestamp(),$3,$4) result',[tenant,actor,grant,input]);
  const key='a'.repeat(64),handoff='b'.repeat(64);
  const native=(input,slug='order-shop')=>call('select public.platform_root_reorder_technicians($1,$2,$3) result',[slug,key,input]);
  const roster=async(schema=s)=>(await db.query(`select name,jsonb_build_array(id,updated_at) pair,sort_order,
     to_jsonb(k)-array['updated_at','sort_order'] fields from ${schema}.booking_technicians k
     where removed_at is null order by sort_order,name,id`)).rows;
  const payload=rows=>({rows:rows.map(r=>r.pair),requestId:randomUUID()});
  const names=async()=> (await roster()).map(r=>r.name);
  await db.query(`insert into ${s}.booking_technicians(name,sort_order,gender,is_active)
    values ('10',10,'female',true),('37',37,'male',true),('50',50,'female',true),('停用',39,'female',false)`);
  await db.query(`insert into ${other.runtime_schema}.booking_technicians(name,sort_order,gender) values ('甲',1,'male')`);
  const baseline=await roster(),elsewhere=await roster(other.runtime_schema);
  assert.deepEqual(await names(),['10','37','停用','50']);
  const [a,b,c,d]=baseline;
  await db.query(`update ${s}.booking_settings set require_primary_technician=true,primary_technician_id=$1,
    primary_technician_ids=array[$1::uuid] where id=1`,[a.pair[0]]);
  const request=payload([d,a,c,b]);
  await assert.rejects(native(request),/WORKBENCH_SESSION_INVALID/);
  await call("select public.platform_root_merchant_workbench_handoff($1,'order-shop',clock_timestamp(),clock_timestamp()+interval '10 minutes','admin',$2) result",[h.root,handoff]);
  await call("select public.platform_root_merchant_workbench_exchange('order-shop','admin',$1,$2) result",[handoff,key]);
  await assert.rejects(native(request,'other-shop'),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(admin(request,owner,12345),/BUSINESS_FORBIDDEN/);
  await assert.rejects(admin(request,operator),/FORBIDDEN|ADMIN_REQUIRED/);
  await assert.rejects(admin(payload([d,a,b])),/PLATFORM_CONFLICT/);
  await assert.rejects(admin(payload([d,a,a,b])),/INVALID_INPUT/);
  await assert.rejects(admin(payload([d,a,elsewhere[0],b])),/PLATFORM_CONFLICT/);
  await assert.rejects(admin({...request,rows:[['malformed','now']]}),/INVALID_INPUT/);
  assert.deepEqual(await roster(),baseline);
  await db.exec(`create function public.stop_transaction() returns trigger language plpgsql as $$begin
     raise exception 'SIMULATED_WRITE_FAILURE'; end$$;
    create trigger simulate_failure after update of sort_order on ${s}.booking_technicians
     for each row when (new.name='37') execute function public.stop_transaction();`);
  await assert.rejects(native(request),/SIMULATED_WRITE_FAILURE/);
  assert.deepEqual(await roster(),baseline);
  assert.equal((await one('select count(*)::int n from platform_private.requests where request_id=$1',[request.requestId])).n,0);
  await db.exec(`drop trigger simulate_failure on ${s}.booking_technicians;drop function public.stop_transaction()`);
  const success=await native(request);
  assert.deepEqual(success.rows.map(r=>[r.technicianId,r.sortOrder]),request.rows.map(([id],i)=>[id,i]));
  assert.deepEqual(await names(),['50','10','停用','37']);
  const changed=await roster();
  const visible=await call('select public.platform_member_booking_active_technicians($1) result',[shop.id]);
  const desk=await one('select platform_private.frontdesk_active_technicians($1) result',[s]);
  for(const rows of [visible,desk.result])assert.deepEqual(rows.map(row=>row.name),['50','10','37']);
  assert.deepEqual(changed.map(r=>r.fields),[d,a,c,b].map(r=>r.fields));
  assert.deepEqual(changed.map(r=>r.pair[1]),success.rows.map(r=>r.updatedAt));
  assert.deepEqual((await one(`select primary_technician_ids ids from ${s}.booking_settings where id=1`)).ids,[a.pair[0]]);
  assert.deepEqual(await native(request),success);
  await assert.rejects(native({...request,rows:request.rows.slice().reverse()}),/CONFLICT/);
  await assert.rejects(admin(request),/CONFLICT/);
  await assert.rejects(admin(payload(baseline)),/CONFLICT/);
  assert.deepEqual(await roster(),changed);
  await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[shop.id,operator,{booking:true},['booking.roster']]);
  const delegated=payload(changed.slice().reverse());
  await assert.rejects(admin(delegated,operator,1),/ADMIN_REQUIRED/);
  await db.query(`insert into ${s}.admins(line_user_id,display_name,role,status) values($1,'Test','admin','active')`,[operator]);
  const saved=await admin(delegated,operator,1);
  assert.deepEqual(await admin(delegated,operator,1),saved);
  await db.query('update platform_private.merchant_admin_grants set action_grants=$3 where tenant_id=$1 and login_line_user_id=$2',
    [shop.id,operator,['booking.technician-profile']]);
  await assert.rejects(admin(delegated,operator,1),/FORBIDDEN/);
  const before=await roster();
  const profile={name:'68',gender:'male',active:false,serviceIds:[],
    availability:{workStartTime:'09:00',workEndTime:'18:00',vacationDates:[]}};
  const add=()=>call('select public.platform_root_native_roster_profile($1,$2,$3) result',
    ['order-shop',key,{requestId:nonce,hash:'d'.repeat(64),profile,isActive:false}]);
  const nonce=randomUUID();
  assert.equal((await add()).technician.sortOrder,4);
  assert.equal((await add()).technician.sortOrder,4);
  assert.deepEqual((await roster()).slice(0,-1),before);
  await assert.rejects(admin(payload(before)),/CONFLICT/);
  const after=await roster();
  await db.query(`update ${s}.booking_technicians set updated_at=clock_timestamp() where name='68'`);
  await assert.rejects(admin(payload(after.slice().reverse())),/CONFLICT/);
  assert.deepEqual(await names(),['37','停用','10','50','68']);
  const final=payload((await roster()).reverse());
  await admin(final);
  assert.deepEqual(await names(),['68','50','10','停用','37']);
  assert.deepEqual(await roster(other.runtime_schema),elsewhere);
  const manual=body=>call("select public.platform_technician_admin($1,$2,clock_timestamp(),'roster.create',$3) result",
    [owner,shop.id,body]);
  const create={requestId:randomUUID(),name:'91',gender:'female',isActive:false,
    serviceIds:[],availability:profile.availability,requireSetup:true};
  const createResult=await manual(create);
  assert.equal(createResult.technician.sortOrder,5);
  assert.deepEqual(await manual(create),createResult);
  await db.query(`update ${s}.booking_technicians set sort_order=9999,updated_at=clock_timestamp() where name='91'`);
  assert.equal((await manual({...create,requestId:randomUUID(),name:'92'})).technician.sortOrder,6);
  assert.deepEqual(await names(),['68','50','10','停用','37','91','92']);
  await assert.rejects(native(request),/PLATFORM_CONFLICT/);
  await assert.rejects(db.exec(`update ${other.runtime_schema}.booking_technicians set name='姓名未設定'
    where name='歷史技師'`),/INVALID_TECHNICIAN_GENDER/);
  const otherGrant=(await one('select version from platform_private.merchant_owner_permissions where tenant_id=$1',[other.id]))?.version??null;
  await admin(payload(elsewhere.slice().reverse()),'U'+'5'.repeat(32),otherGrant,other.id);
  assert.deepEqual((await roster(other.runtime_schema)).map(row=>row.fields),elsewhere.slice().reverse().map(row=>row.fields));
  assert.deepEqual(await names(),['68','50','10','停用','37','91','92']);

  for(const maximum of [9999,9998])await t.test(`closed roster appends past ${maximum} without touching live profiles`,async()=>{
    const feature=maximum===9999?'technician':'booking';
    const toggle=`update platform_private.tenants set features=jsonb_set(features,'{${feature}}',$2::jsonb,true) where id=$1`;
    const last=(await roster()).at(-1);
    await db.query(`update ${s}.booking_technicians set sort_order=$2,updated_at=clock_timestamp() where id=$1`,[last.pair[0],maximum]);
    await db.query(toggle,[shop.id,'false']);
    const token=randomUUID().replaceAll('-','').repeat(2);
    await db.query(`insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
      values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[token,h.root,shop.id]);
    const snapshot=await roster(),target=snapshot.at(-1);
    const boot=async()=> (await call("select public.platform_root_native_booking_settings($1,$2,'admin.booking.resources.bootstrap','{}') result",
      ['order-shop',token])).technicians;
    const save=input=>call('select public.platform_root_native_roster_profile($1,$2,$3) result',['order-shop',token,input]);
    const draft=(name,row)=>({requestId:randomUUID(),hash:'c'.repeat(64),isActive:false,
      ...(row?{technicianId:row.technicianId,expectedUpdatedAt:row.updatedAt}:{}),
      profile:{name,gender:'female',active:false,serviceIds:[],...(row?{sortOrder:row.sortOrder}:{})}});
    const forged=draft('F'+maximum);
    forged.profile.pendingOrdinal=1;
    await assert.rejects(save(forged),/PLATFORM_INVALID_INPUT/);
    const added=[];
    // Names run backwards so falling back to a name or UUID tie-break cannot pass.
    for(const prefix of ['Z','M','A']){
      const input=draft(prefix+maximum),saved=await save(input);
      assert.deepEqual(await save(input),saved);
      assert.equal(saved.technician.sortOrder,9999);
      assert.equal(saved.technician.pendingOrdinal??0,maximum+added.length+1-9999);
      added.push(saved.technician);
    }
    const liveEdit=draft('L'+maximum,{technicianId:target.pair[0],updatedAt:target.pair[1],sortOrder:maximum});
    assert.equal((await save(liveEdit)).technician.pendingActivation,true);
    const edit=draft('Y'+maximum,added[1]),edited=await save(edit);
    assert.deepEqual(await save(edit),edited);
    assert.equal(edited.technician.pendingOrdinal,added[1].pendingOrdinal);
    await assert.rejects(save({...edit,requestId:randomUUID()}),/PLATFORM_CONFLICT/);
    await assert.rejects(save({...edit,hash:'9'.repeat(64)}),/PLATFORM_REQUEST_CONFLICT/);
    const expected=[...snapshot.slice(0,-1).map(r=>r.name),'L'+maximum,'Z'+maximum,'Y'+maximum,'A'+maximum];
    const staged=await boot();
    assert.deepEqual(staged.map(row=>row.name),expected);
    assert.deepEqual(await roster(),snapshot);
    // A stale live edit must abort activation and preserve every draft, including the overflow.
    await assert.rejects(db.transaction(async tx=>{
      await tx.query(`update ${s}.booking_technicians set updated_at=updated_at+interval '1 second' where id=$1`,[target.pair[0]]);
      await tx.query(toggle,[shop.id,'true']);
    }),/TECHNICIAN_ROSTER_DRAFT_CONFLICT/);
    assert.deepEqual(await boot(),staged);
    assert.deepEqual(await roster(),snapshot);
    await db.query(toggle,[shop.id,'true']);
    const activated=await roster();
    assert.deepEqual(activated.map(row=>row.name),expected);
    assert.deepEqual(activated.map(row=>row.sort_order),expected.map((_,i)=>i));
    assert.deepEqual(activated.slice(-3).map(row=>row.pair[0]),added.map(row=>row.technicianId));
    assert.equal((await one('select count(*)::int n from platform_private.root_technician_roster_drafts where tenant_id=$1',[shop.id])).n,0);
    for(const role of ['anon','authenticated','service_role']){
      assert.equal((await one(`select has_column_privilege($1,'platform_private.root_technician_roster_drafts',
        'append_rank','SELECT,INSERT,UPDATE') allowed`,[role])).allowed,false);
    }
  });
  for(const name of ['platform_admin_reorder_technicians','platform_root_reorder_technicians','apply_technician_order','next_technician_order']){
    assert.deepEqual(await one(`select has_function_privilege('anon',oid,'execute') a,
      has_function_privilege('authenticated',oid,'execute') u,has_function_privilege('service_role',oid,'execute') r
      from pg_proc where proname=$1`,[name]),{a:false,u:false,r:name!=='apply_technician_order'});
  }
});

test('PG17 AC417: confirmed qualification removal transfers only owned merchants and retires pending reviews atomically',async t=>{
  const {loadReleasePlan,migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
  const {migrations}=loadReleasePlan(root,'testing');
  const h=await fixture({...await database(),beforeVisibility:true});
  const {db,root:reviewer}=h;
  t.after(()=>db.close());
  const identity=n=>'U'+String(n).repeat(32);
  const owner=identity(2),other=identity(3),operator=identity(4),delegate=identity(5),applicant=identity(6);
  const a=await h.approve(owner,'ac417-first'),d=await h.approve(other,'ac417-elsewhere');
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations},'a'.repeat(40)));
  const one=async(text,args)=>(await db.query(text,args)).rows[0];
  const first=await db.connect(),second=await db.connect();
  for(const session of [first,second])await session.query('set role service_role');
  const call=async(text,args,session=second)=>(await session.query(text,args)).rows[0].result;
  const qualification=user=>call('select public.platform_my_admin_qualification($1) result',[user]);
  const claim=(user,session)=>call('select public.platform_submit_admin_qualification($1,$2,$3) result',
    [user,'Synthetic applicant',randomUUID()],session);
  const qualify=q=>call("select public.platform_review_admin_qualification($1,$2,$3,'approved','',$4) result",
    [reviewer,q.id,q.version,randomUUID()]);
  const submit=(user,slug,session,key=randomUUID())=>call('select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result',
    [user,'Synthetic '+slug,slug,key],session);
  const flags=Object.fromEntries(['membership','points','events','calendar','integrations','booking','testing','usage']
    .map(key=>[key,['membership','booking','calendar'].includes(key)]));
  const review=(app,decision,session)=>call('select public.platform_review_merchant_application($1,$2,$3,$4,$5,$6,$7) result',
    [reviewer,app.id,app.version,decision,decision==='approved'?'':'Synthetic rejection',decision==='approved'?flags:null,randomUUID()],session);
  const preview=(q,actor=reviewer)=>call('select public.platform_admin_qualification_removal_preview($1,$2,$3) result',
    [actor,q.id,q.version]);
  const reason='Synthetic handover';
  const legacy=q=>call('select public.platform_remove_admin_qualification($1,$2,$3,$4,$5) result',
    [reviewer,q.id,q.version,reason,randomUUID()]);
  const remove=(q,scope,{actor=reviewer,request=randomUUID(),note=reason,session}={})=>
    call('select public.platform_remove_admin_qualification($1,$2,$3,$4,$5,$6) result',
      [actor,q.id,q.version,note,request,scope.scopeHash],session);
  const context=(user,shop,issued=null)=>call('select public.platform_my_merchant_context($1,$2,coalesce($3,clock_timestamp())) result',
    [user,shop.slug,issued]);
  const settings=(user,shop,issued=null)=>call('select public.platform_merchant_setting_context($1,$2,coalesce($3,clock_timestamp())) result',
    [user,shop.id,issued]);
  const applications=async()=>(await second.query('select public.platform_list_applications($1) result',[reviewer])).rows.map(row=>row.result);

  // Observe the actual row/request lock before committing the winning transaction.
  const race=async(write,wait)=>{
    await first.query('begin');
    let waiting;
    try{
      const result=await write();
      waiting=wait();
      waiting.catch(()=>{});
      const deadline=performance.now()+8000;
      let blocked;
      do{
        blocked=(await one('select $1=any(pg_blocking_pids($2)) blocked',[first.processID,second.processID])).blocked;
      }while(!blocked&&performance.now()<deadline);
      assert.ok(blocked,'the second RPC must wait for the first transaction');
      await first.query('commit');
      return {result,waiting};
    }catch(error){
      await first.query('rollback');
      await waiting?.catch(()=>{});
      throw error;
    }
  };

  // AC417-01/02. No root qualification exists in this legacy installation.
  const q=await qualification(owner);
  assert.equal(await qualification(reviewer),null);
  const initial=await preview(q);
  assert.deepEqual(initial,{merchants:[{name:a.name,slug:a.slug}],pendingCount:0,ownerName:'root',
    createsOwnerQualification:true,scopeHash:initial.scopeHash});
  assert.match(initial.scopeHash,/^[a-f0-9]{64}$/);
  for(const routine of ['platform_admin_qualification_removal_preview(text,uuid,integer)',
    'platform_remove_admin_qualification(text,uuid,integer,text,uuid)',
    'platform_remove_admin_qualification(text,uuid,integer,text,uuid,text)']){
    assert.deepEqual(await one(`select has_function_privilege('anon',$1,'execute') a,
      has_function_privilege('authenticated',$1,'execute') u,has_function_privilege('service_role',$1,'execute') s`,
    ['public.'+routine]),{a:false,u:false,s:true});
  }
  const protectedAccount=await qualify(await claim(delegate));
  await db.query("insert into platform_private.super_admins(line_user_id,enabled) values($1,true)",[delegate]);
  for(const actor of [owner,delegate]){
    await assert.rejects(preview(q,actor),/PLATFORM_ROOT_REQUIRED/);
    await assert.rejects(remove(q,initial,{actor}),/PLATFORM_ROOT_REQUIRED/);
  }
  await assert.rejects(preview(protectedAccount),/PLATFORM_QUALIFICATION_PROTECTED/);
  await assert.rejects(remove(protectedAccount,initial),/PLATFORM_QUALIFICATION_PROTECTED/);
  const stale={...q,version:q.version+1};
  await assert.rejects(preview(stale),/PLATFORM_CONFLICT/);
  await assert.rejects(remove(stale,initial),/PLATFORM_CONFLICT/);
  await assert.rejects(remove(q,initial,{note:'  '}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(legacy(q),/PLATFORM_CONFLICT/);
  await first.query('begin');
  try{
    assert.equal((await claim(reviewer,first)).status,'pending');
    await assert.rejects(remove(q,initial,{session:first}),/PLATFORM_TAKEOVER_QUALIFICATION_REQUIRED/);
  }finally{await first.query('rollback');}

  // AC417-05. A submitted application or an approval committed during the wait
  // invalidates the preview even though the qualification version is unchanged.
  const submission=await race(()=>submit(owner,'ac417-second',first),()=>remove(q,initial));
  await assert.rejects(submission.waiting,/PLATFORM_CONFLICT/);
  const pending=await preview(q);
  assert.equal(pending.pendingCount,1);
  const approval=await race(()=>review(submission.result,'approved',first),()=>remove(q,pending));
  await assert.rejects(approval.waiting,/PLATFORM_CONFLICT/);
  const b=approval.result.tenant;
  assert.deepEqual(await qualification(owner),q);
  const old=await submit(owner,'ac417-history');
  const prior=await preview(q);
  await review(old,'rejected');
  const c=await submit(owner,'ac417-pending');
  const unrelated=await qualify(await claim(applicant));
  const untouched=await submit(applicant,'ac417-unrelated');
  assert.equal((await preview(unrelated)).createsOwnerQualification,false);
  assert.equal(await qualification(reviewer),null);
  await assert.rejects(remove(q,prior),/PLATFORM_CONFLICT/,'same count but a different pending application');
  for(const asReviewer of [false,true]){
    await assert.rejects(call('select public.platform_remove_merchant_application($1,$2,$3,$4,$5,$6,clock_timestamp()) result',
      [asReviewer?reviewer:owner,c.id,c.slug,c.version,randomUUID(),asReviewer]),/PLATFORM_APPLICATION_NOT_REJECTED/);
  }

  // AC417-03. Preserve another administrator's independent grants on A and
  // the former owner's independent grants on D. Limit the original owner only.
  const s=a.runtime_schema;
  for(const [shop,actor] of [[a,operator],[d,owner]]){
    await db.query(`insert into platform_private.merchant_admin_grants
      (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
      values($1,$2,'operator_admin','active','{"booking":true}','["booking.edit"]')`,[shop.id,actor]);
    await db.query(`insert into ${shop.runtime_schema}.admins(line_user_id,display_name,status,role)
      values($1,'Synthetic operator','active','admin')`,[actor]);
  }
  const ownerAccess=(actor,shop,issued,version)=>call('select public.platform_recheck_owner_admin_revision($1,$2,$3,$4) result',
    [actor,shop.id,issued,version]);
  const revision=await call(`select public.platform_root_save_merchant_owner_permissions($1,$2,$3,0,
    '{"booking":true}','["booking.edit"]') result`,[reviewer,a.id,owner]);
  await call('select public.platform_root_set_merchant_settings($1,$2,$3,0,false,false,0) result',[reviewer,a.id,owner]);
  const {issued}=await one('select clock_timestamp() issued');
  assert.equal(await ownerAccess(owner,a,issued,revision.version),true);
  assert.equal((await settings(owner,a,issued)).permissions.memberLineSettings,false);
  const delegated=await settings(owner,d,issued);
  assert.equal(delegated.owner,false);
  const independent=await settings(operator,a,issued);
  assert.equal(independent.owner,false);

  // Seed actual operational rows, including an existing booking and balances.
  await db.query(`update platform_private.tenants set line_config='{"displayName":"Synthetic"}',
    module_line='{"booking":{"enabled":true}}' where id=$1`,[a.id]);
  const {id:member}=await one(`insert into ${s}.members(line_user_id,member_code,status,membership_status,is_test_account)
    values($1,'AC417','active','active',true) returning id`,[identity(7)]);
  const {id:card}=await one(`insert into ${s}.point_cards(card_id,title,status,created_by,updated_by)
    values('AC417','Fixture','active',$1,$1) returning id`,[owner]);
  await db.query(`insert into ${s}.point_balances(member_id,point_card_id,stamps) values($1,$2,9)`,[member,card]);
  await db.query(`insert into ${s}.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)
    values('AC417',$1,$2,2,'coupon','Fixture')`,[member,card]);
  await db.query(`insert into ${s}.booking_service_types(name) values('AC417')`);
  const {id:service}=await one(`insert into ${s}.booking_services(title,created_by,service_type,duration_minutes,price_amount)
    values('AC417',$1,'AC417',20,100) returning id`,[owner]);
  await db.query(`with booked as (
      insert into ${s}.bookings(request_id,service_id,member_id,status,booking_date,start_time,end_time,technician_id)
      values('AC417-booked',$1,$2,'confirmed',current_date+1,'09:00','09:30',null) returning id
    ) insert into ${s}.booking_items(booking_id,service_id,service_title,unit_duration_minutes)
    select b.id,i.id,i.title,i.duration_minutes from booked b cross join ${s}.booking_services i
    where i.id in ($1,'00000000-0000-4000-8000-000000000010')`,[service,member]);
  const price=()=>call(`select ${s}.booking_price_resolve($1) result`,[service]);
  const publish=async(amount,when)=>call(`select ${s}.booking_price_publish($1,$2,$3,$4,$5,$6) result`,
    [service,amount,when,randomUUID(),owner,(await price()).priceVersion]);
  const dates=await one(`select date_trunc('minute',now())+interval '1 hour' personal,
    date_trunc('minute',now())+interval '2 hours' central`);
  const live=await publish(110,null);
  const personal=await publish(120,dates.personal);
  const central=await call(`select public.platform_root_merchant_booking_prices($1,$2,clock_timestamp(),'publish',
    $3,null,$4,130,$5,null,$6,$7) result`,[reviewer,a.slug,service,live.id,dates.central,randomUUID(),'a'.repeat(64)]);
  const publication=id=>one(`select * from ${s}.booking_service_price_publications where id=$1`,[id]);
  const scheduled=await publication(central.publicationId);
  assert.equal(scheduled.cancelled_at,null);
  assert.equal((await publication(personal.id)).cancelled_at,null);

  const snapshot=async tables=>(await one('select jsonb_build_array('+tables.map(name=>
    `(select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from ${name} x)`).join(',')+') data')).data;
  const unchanged=()=>snapshot(['members','bookings','booking_items','point_balances','point_tickets','booking_audit_events']
    .map(name=>s+'.'+name).concat('platform_private.merchant_admin_grants',d.runtime_schema+'.admins'));
  const state=()=>snapshot(['admin_qualifications','applications','tenants','merchant_owner_permissions','merchant_setting_grants',
    'audit_events','requests'].map(name=>'platform_private.'+name).concat(s+'.booking_service_price_publications',
    s+'.admins',b.runtime_schema+'.admins',s+'.realtime_events',b.runtime_schema+'.realtime_events'));
  const operating=()=>db.query(`select id,name,slug,status,runtime_schema,features,starts_at,expires_at,line_config,module_line,
    credentials_configured,entitlements from platform_private.tenants order by id`).then(result=>result.rows);
  const operations=await operating(),data=await unchanged(),before=await state();
  const scope=await preview(q);
  assert.deepEqual(scope.merchants.slice().sort((x,y)=>x.slug.localeCompare(y.slug)),
    [a,b].map(({name,slug})=>({name,slug})));
  assert.equal(scope.pendingCount,1);
  assert.equal(scope.createsOwnerQualification,true);
  const pendingRows=async()=>(await applications()).filter(row=>row.status==='pending').map(row=>row.id).sort();
  assert.deepEqual(await pendingRows(),[c.id,untouched.id].sort());
  assert.deepEqual(await preview(q),scope);
  assert.deepEqual(await state(),before,'preview and cancellation must not change any row');

  // Fail the transaction at the receipt, after its business writes and audit.
  const request=randomUUID();
  await db.exec(`create function public.fail_ac417_receipt() returns trigger language plpgsql as $$
    begin raise exception 'AC417_RECEIPT_FAILURE'; end $$;
    create trigger fail_ac417 before insert on platform_private.requests for each row
    when (new.operation='qualification_remove') execute function public.fail_ac417_receipt()`);
  await assert.rejects(remove(q,scope,{request}),/AC417_RECEIPT_FAILURE/);
  await db.exec('drop trigger fail_ac417 on platform_private.requests');
  assert.deepEqual(await state(),before);
  assert.deepEqual(await unchanged(),data);

  // Re-enter the same removal from a second physical session before commit.
  const committed=await race(()=>remove(q,scope,{request,session:first}),()=>remove(q,scope,{request}));
  const removed=committed.result;
  assert.deepEqual(await committed.waiting,removed);
  assert.equal(removed.status,'rejected');
  assert.ok(removed.removedAt&&removed.accessRevokedBefore);
  assert.equal(removed.version,q.version+1);
  assert.equal(removed.reviewReason,reason);
  assert.deepEqual(await qualification(owner),removed);
  await assert.rejects(remove(q,scope,{request,note:'Different reason'}),/PLATFORM_REQUEST_CONFLICT/);
  await assert.rejects(remove(q,scope),/PLATFORM_CONFLICT/);
  assert.deepEqual(await operating(),operations);
  assert.deepEqual(await unchanged(),data);
  assert.equal((await price()).priceVersion,live.id);
  assert.equal((await publication(personal.id)).cancellation_reason,'authority_revoked');
  assert.deepEqual(await publication(central.publicationId),scheduled);
  await assert.rejects(publish(140,null),/ADMIN_REQUIRED/);
  const audit=await db.query(`select detail->>'requestId' request,detail->'transferredCount' moved,
    detail->'removedApplicationIds' retired from platform_private.audit_events
    where actor=$1 and action='ADMIN_QUALIFICATION_REMOVED' and detail->>'qualificationId'=$2`,[reviewer,q.id]);
  assert.deepEqual(audit.rows,[{request,moved:2,retired:[c.id]}]);
  const successor=await qualification(reviewer);
  assert.equal(successor.status,'approved');
  const transfers=await db.query(`select tenant_id from platform_private.audit_events where actor=$1
    and action='MERCHANT_OWNERSHIP_TRANSFERRED' and detail->>'requestId'=$2
    and detail->>'fromQualificationId'=$3 and detail->>'toQualificationId'=$4`,[reviewer,request,q.id,successor.id]);
  assert.deepEqual(transfers.rows.map(row=>row.tenant_id).sort(),[a.id,b.id].sort());
  for(const shop of [a,b,d]){
    const changes=await one(`select count(*)::int n from ${shop.runtime_schema}.realtime_events
      where scope='admin' and event_type='merchant.owner.changed'`);
    assert.equal(changes.n,shop===d?0:1,'only moved shops refresh administrative privileges once');
  }
  await assert.rejects(preview(successor),/PLATFORM_QUALIFICATION_PROTECTED/);
  await assert.rejects(remove(successor,scope),/PLATFORM_QUALIFICATION_PROTECTED/);
  for(const shop of [a,b]){
    const current=await context(reviewer,shop);
    assert.equal(current.qualificationId,successor.id);
    assert.equal(current.tenant.id,shop.id);
    assert.equal(current.tenant.owner_line_user_id,reviewer);
    const control=await settings(reviewer,shop);
    assert.equal(control.owner,true);
    assert.equal(control.permissions.memberLineSettings,true);
    const permissions=await call('select public.platform_root_merchant_owner_permissions($1,$2) result',[reviewer,shop.id]);
    assert.equal(permissions.ownerLineUserId,reviewer);
    assert.equal(permissions.featureGrants,null);
    assert.equal(permissions.actionGrants,null);
    const active=async actor=>(await one(`select count(*)::int n from ${shop.runtime_schema}.admins
      where line_user_id=$1 and role='admin' and status='active'`,[actor])).n;
    assert.equal(await active(reviewer),1);
    assert.equal(await active(owner),0);
    await assert.rejects(context(owner,shop,issued),/PLATFORM_QUALIFICATION_REQUIRED/);
    await assert.rejects(settings(owner,shop,issued),/BUSINESS_FORBIDDEN/);
    await assert.rejects(context(owner,shop),/PLATFORM_QUALIFICATION_REQUIRED/);
  }
  await assert.rejects(ownerAccess(owner,a,issued,revision.version),/PLATFORM_QUALIFICATION_REQUIRED/);
  assert.deepEqual(await settings(owner,d,issued),delegated);
  assert.deepEqual((await settings(operator,a)).permissions,independent.permissions);
  assert.equal((await context(other,d)).tenant.owner_line_user_id,other);

  // AC417-04. Only the targeted pending row exits active lists. Historical
  // rejections stay visible. The pre-removal review cannot approve or reject.
  const visible=await applications();
  assert.deepEqual(await pendingRows(),[untouched.id]);
  assert.equal(visible.some(row=>row.id===c.id),false);
  assert.equal(visible.find(row=>row.id===old.id).status,'rejected');
  assert.deepEqual(await one(`select status,removed_at is not null retired,tenant_id,version,reviewed_by
    from platform_private.applications where id=$1`,[c.id]),{
    status:'rejected',retired:true,tenant_id:null,version:c.version+1,reviewed_by:reviewer});
  await assert.rejects(review(c,'approved'),/PLATFORM_QUALIFICATION_REQUIRED|PLATFORM_APPLICATION_NOT_FOUND/);
  await assert.rejects(submit(owner,'ac417-late'),/PLATFORM_QUALIFICATION_REQUIRED/);

  const reapplied=await claim(owner);
  assert.equal(reapplied.status,'pending');
  assert.deepEqual(await remove(q,scope,{request}),reapplied);
  const reapproved=await qualify(reapplied);
  assert.equal(reapproved.accessRevokedBefore,removed.accessRevokedBefore);
  for(const shop of [a,b]){
    await assert.rejects(context(owner,shop),/PLATFORM_APPLICATION_NOT_FOUND/);
    await assert.rejects(settings(owner,shop),/BUSINESS_FORBIDDEN/);
    assert.equal((await context(reviewer,shop)).tenant.id,shop.id);
  }
  for(const decision of ['approved','rejected'])await assert.rejects(review(c,decision),/PLATFORM_APPLICATION_NOT_FOUND/);
  assert.deepEqual(await settings(owner,d,issued),delegated);

  // AC417-01. Pending-only, no links and existing-only paths. Removing first
  // must also reject a real application review already waiting on the lock.
  const pendingOnly=await preview(unrelated);
  assert.deepEqual(pendingOnly.merchants,[]);
  assert.equal(pendingOnly.pendingCount,1);
  await assert.rejects(legacy(unrelated),/PLATFORM_CONFLICT/);
  const raceReview=await race(()=>remove(unrelated,pendingOnly,{session:first}),()=>review(untouched,'approved'));
  await assert.rejects(raceReview.waiting,/PLATFORM_QUALIFICATION_REQUIRED|PLATFORM_APPLICATION_NOT_FOUND/);
  assert.equal((await applications()).some(row=>row.id===untouched.id),false);
  const empty=await qualify(await claim(identity(8)));
  assert.equal((await preview(empty)).pendingCount,0);
  assert.ok((await legacy(empty)).removedAt);

  // A historical approval whose tenant changed hands is not evidence of
  // ownership. A transfer during confirmation invalidates the prior scope.
  const historicalRequest=randomUUID();
  const originalSubmission=()=>submit(other,'ac417-historical',second,historicalRequest);
  const e=await review(await originalSubmission(),'approved');
  const qOther=await qualification(other),both=await preview(qOther);
  assert.equal(both.merchants.length,2);
  const transfer=await race(()=>first.query('update platform_private.tenants set owner_line_user_id=$1 where id=$2',
    [reviewer,e.tenant.id]),()=>remove(qOther,both));
  await assert.rejects(transfer.waiting,/PLATFORM_CONFLICT/);
  await assert.rejects(originalSubmission(),/PLATFORM_APPLICATION_NOT_FOUND/);
  assert.deepEqual((await second.query('select public.platform_my_merchant_applications($1) result',[other])).rows
    .map(row=>row.result.slug),[d.slug]);
  assert.equal((await call('select public.platform_my_application($1) result',[other])).slug,d.slug);
  const suspended=await call("select public.platform_review_admin_qualification($1,$2,$3,'suspended','Synthetic stop',$4) result",
    [reviewer,qOther.id,qOther.version,randomUUID()]);
  const historical=()=>one('select * from platform_private.applications where id=$1',[e.id]);
  const existing=await historical(),ownedOnly=await preview(suspended);
  assert.deepEqual(ownedOnly.merchants,[{name:d.name,slug:d.slug}]);
  assert.equal(ownedOnly.pendingCount,0);
  assert.equal(ownedOnly.createsOwnerQualification,false);
  assert.ok((await remove(suspended,ownedOnly)).removedAt);
  assert.deepEqual(await historical(),existing);
  assert.equal((await context(reviewer,d)).tenant.id,d.id);
  assert.deepEqual(await qualification(reviewer),successor);
  await db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[reviewer]);
  await assert.rejects(remove(q,scope,{request}),/PLATFORM_ROOT_REQUIRED/);
});
