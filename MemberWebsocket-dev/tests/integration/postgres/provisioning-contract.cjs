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
    const throughDates=migrations.filter(m=>m.version<='20261229152149');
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
    const throughActivation=migrations.filter(m=>m.version<='20261229152150');
    const applyLive=migrationSQL({migrations:throughActivation},'6'.repeat(40),{verifiedThrough:'20261229152149'});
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
    const throughLock=migrations.filter(m=>m.version<='20261229152151');
    const applyLock=migrationSQL({migrations:throughLock},'7'.repeat(40),{verifiedThrough:'20261229152150'});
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
});
