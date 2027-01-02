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

test('PG17 AC511: upgrade the 449 production entries in place, preserve the shop, and restore the prior database', async t => {
  const {loadReleasePlan, productionQueries, migrationSQL} = await import('../../../../scripts/supabase-release.mjs');
  const plan = loadReleasePlan(root, 'production');
  const prior = plan.migrations.filter(m => m.version <= '20261229163000');
  assert.equal(prior.length, 449);
  assert.equal(plan.migrations.length, 468);
  assert.equal(plan.migrations[467].filename, "20270102031000_production_booking_forwarding.sql");
  const h = await fixture({...await database(), beforeVisibility:true});
  const {db} = h;
  t.after(() => db.close());
  const shop = await h.approve('U'+'2'.repeat(32), 'upgrade-shop');
  await prepareHistory(db);
  await db.exec(migrationSQL({migrations:prior}, 'a'.repeat(40)));
  const s = shop.runtime_schema;
  assert.match(s, /^business_[0-9a-f]{32}$/);
  const one = async (text,args) => (await db.query(text,args)).rows[0];
  const terms = await one(`select id,version from ${s}.membership_terms where status='active' limit 1`)
    || await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
      values('v1','Join','Synthetic terms','active',now(),$1,$1) returning id,version`,['U'+'2'.repeat(32)]);
  const admission = async n => {
    const line = 'U'+String(n).repeat(32);
    const {id} = await one(`insert into ${s}.members(line_user_id,member_code,display_name,status,membership_status,is_test_account)
      values($1,$2,'Synthetic member','active','pending',false) returning id`,[line,'AC511-'+n]);
    await one(`select ${s}.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,'林','mr')`,
      [line,terms.id,terms.version,'+88691234567'+n]);
    return id;
  };
  await db.query(`update platform_private.tenants set features=features||'{"membership":true,"booking":true}'::jsonb where id=$1`,[shop.id]);
  await admission(4);
  const state = async client => (await client.query(`select id,slug,status,features,runtime_schema,
      public.platform_default_admin_login_get() as login,
      (select jsonb_agg(jsonb_build_array(id,member_code,display_name,status,membership_status)) from ${s}.members) as members,
      (select relrowsecurity from pg_class where oid=$1::regclass) as rls
    from platform_private.tenants where slug='upgrade-shop'`, [s+'.members'])).rows;
  const ledger = async client => (await client.query('select version,filename,checksum,source_sha from deployment_private.schema_releases order by version')).rows;
  const expected = (m, i) => ({version:m.version, filename:m.filename, checksum:m.checksum, source_sha:(i<prior.length?'a':'b').repeat(40)});
  const before = await state(db);
  assert.equal(before.length, 1);
  assert.equal(before[0].members.length, 1);
  assert.equal(before[0].rls, true);
  assert.deepEqual(await ledger(db), prior.map(expected));
  const restored = await db.backupRestore();
  assert.deepEqual(await state(restored.client), before);
  assert.deepEqual(await ledger(restored.client), prior.map(expected));
  // Simulate a populated database whose historical release ledger survived a loss of seed rows.
  const queue = async () => (await db.query('select public.platform_queue_member_join_admin_notices($1,20) n',[shop.id])).rows[0].n;
  const events = async () => (await db.query('select member_id from platform_private.member_join_notice_events where tenant_id=$1 order by member_id',[shop.id])).rows;
  const defaults = async client => (await client.query(`select e.enabled_at, d.enabled as notices, d.version as notice_version,
    p.enabled as shared, p.version as portal_version, m.tenant_id as source, m.version as source_version
    from platform_private.member_join_notice_epoch e cross join platform_private.default_frontdesk_notification d
    cross join platform_private.shared_frontdesk_portal p cross join platform_private.merchant_frontdesk_shared_source m`)).rows;
  const repair = sql('20261231053845_production_restore_runtime_defaults.sql');
  // Applying the repair to an intact copy must leave configured values and cutoffs alone.
  await restored.client.query(`update platform_private.shared_frontdesk_portal set version=7;
    update platform_private.default_frontdesk_notification set version=9;
    update platform_private.merchant_frontdesk_shared_source set version=11`);
  const configured = await defaults(restored.client);
  assert.equal(configured.length,1);
  await restored.client.query(repair);
  assert.deepEqual(await defaults(restored.client),configured);
  const portal = async () => (await one('select public.platform_shared_frontdesk_public() p')).p;
  const originalPortal = await portal();
  assert.deepEqual(originalPortal,{enabled:false,portalIdleRouting:true});
  assert.equal((await defaults(db)).length,1);
  await db.exec(`delete from platform_private.member_join_notice_epoch;
    delete from platform_private.default_frontdesk_notification;
    delete from platform_private.shared_frontdesk_portal;
    delete from platform_private.merchant_frontdesk_shared_source;`);
  await assert.rejects(queue(), {code:'P0002'});
  assert.deepEqual(await defaults(db),[]);
  assert.equal(await portal(),null);
  await assert.rejects(db.transaction(async tx => {
    await tx.query('insert into platform_private.merchant_frontdesk_shared_choices(tenant_id,source_version) values($1,1)',[shop.id]);
    await tx.exec(repair);
  }), /RUNTIME_DEFAULTS_REQUIRE_RECONCILIATION/);
  const missingAt = (await db.query('select clock_timestamp() t')).rows[0].t;
  let repaired;
  const requests = productionQueries(plan, 'b'.repeat(40));
  for (let pass=0;pass<2;pass++) {
    for (const request of requests) await db.exec(request);
    assert.deepEqual(await ledger(db), plan.migrations.map(expected));
    assert.deepEqual((await db.query(`select
      (select count(*)::int from platform_private.line_forward_booking_relay_lanes) as lanes,
      (select count(*)::int from platform_private.line_forward_destination_bindings) as recipients,
      (select count(*)::int from platform_private.line_forward_booking_relay_jobs) as jobs,
      (select count(*)::int from pg_trigger where tgname='line_forward_relay_member_creation') as triggers`)).rows,
      [{lanes:0,recipients:0,jobs:0,triggers:0}]);
    assert.equal(await queue(),0);
    assert.deepEqual(await portal(),originalPortal);
    assert.deepEqual(await events(),[], 'do not backfill membership events before the release');
    const current = await defaults(db);
    assert.equal(current.length,1);
    assert.deepEqual(current[0],{enabled_at:current[0].enabled_at,notices:false,notice_version:1,shared:false,portal_version:1,source:null,source_version:1});
    assert.ok((await db.query('select $1::timestamptz >= $2::timestamptz ok',[current[0].enabled_at,missingAt])).rows[0].ok);
    repaired ??= current;
    assert.deepEqual(current,repaired);
    assert.deepEqual(await state(db), before);
    const {rows} = await db.query(`select platform_private.offer_usable_dates_enabled() as dates,
      (select count(*)::int from platform_private.membership_reward_notices) as notices,
      (select count(*)::int from platform_private.platinum_exchange_settings) as opted_in,
      to_regclass($1) is null as cleaned`, ['deployment_private.release_upload_'+'b'.repeat(40)]);
    assert.deepEqual(rows, [{dates:true,notices:0,opted_in:0,cleaned:true}]);
  }
  const fresh = await admission(5);
  await queue();
  await queue();
  assert.deepEqual(await events(),[{member_id:fresh}], 'one new event, no duplicate or historical replay');
});
