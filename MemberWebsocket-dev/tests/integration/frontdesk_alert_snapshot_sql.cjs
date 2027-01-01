const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const migrations = path.join(__dirname, '../../supabase/migrations');

test('AC-FD-ALERT-DB: authorized queue snapshot is complete, scoped, opaque and actionable', async () => {
 const db = new PGlite();
 try {
  const a = '10000000-0000-4000-8000-000000000001', b = '10000000-0000-4000-8000-000000000002';
  const s = a => 'business_' + a.replaceAll('-', '');
  const id = suffix => '10000000-0000-4000-8000-0000000000' + suffix;
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create schema platform_private;
   create table platform_private.tenants(id uuid primary key, slug text unique, runtime_schema text);
   insert into platform_private.tenants values ('${a}','shop-a','${s(a)}'),('${b}','shop-b','${s(b)}');
   create function public.platform_frontdesk_request(p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb)
    returns jsonb language plpgsql as $$begin
     if p_action='bootstrap' and p_tenant_id='${a}' then
      return jsonb_build_object('staff',jsonb_build_object('status',case when p_actor='local-notify' then 'approved' else 'suspended' end));
     end if;
     if p_actor<>'local-reviewer' or p_tenant_id<>'${a}' or p_action<>'sync.status' or p_body<>'{}'::jsonb then
      raise exception 'FRONTDESK_REVIEW_REQUIRED'; end if; return '{"revision":"8"}'::jsonb; end$$;
   create function platform_private.require_shared_frontdesk_store(p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,p_tenant_id uuid,p_scope text)
    returns platform_private.tenants language plpgsql as $$declare t platform_private.tenants;begin
     if p_tenant_id is distinct from '${b}'::uuid or p_issuer<>'https://access.line.me' or
      not ((p_actor='shared-reviewer' and p_scope='read') or (p_actor='shared-notify' and p_scope='notify')) then
      raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN'; end if;
     select * into strict t from platform_private.tenants where id=p_tenant_id; return t; end$$;
   create function platform_private.require_source_frontdesk_store(p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_target uuid,p_scope text)
    returns platform_private.tenants language plpgsql as $$declare t platform_private.tenants;begin
     if p_source is distinct from '${a}'::uuid or p_actor<>'source-reviewer' or p_target is distinct from '${b}'::uuid or p_scope<>'read' then
      raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN'; end if;
     select * into strict t from platform_private.tenants where id=p_target; return t; end$$;
  `);
  for (const tenant of [a, b]) await db.exec(`
   create schema ${s(tenant)};
   create table ${s(tenant)}.bookings(id uuid primary key,status text,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,name text,phone text);
   create table ${s(tenant)}.booking_audit_events(id bigint generated always as identity,actor_role text,action text,target_type text,target_id text,result text,metadata jsonb);
  `);
  await db.exec(`
   insert into ${s(a)}.bookings values ('${id('11')}','pending',null,null,'Customer A','0900000000'),
    ('${id('12')}','pending',now(),null,'Customer B','0911000000'), ('${id('13')}','pending',null,null,'Customer C','0922000000'),
    ('${id('14')}','confirmed',null,null,'Customer D','0933000000');
   insert into ${s(a)}.booking_audit_events(actor_role,action,target_type,target_id,result)
    values ('member','BOOKING_UPDATED','booking','${id('13')}','success');
   insert into ${s(b)}.bookings values ('${id('21')}','pending',null,null,'Customer E','0944000000');
  `);
  const reviewSource = fs.readFileSync(path.join(migrations, '20261124233000_frontdesk_modification_review_and_rejection_reasons.sql'), 'utf8');
  await db.exec(reviewSource.match(/create or replace function platform_private\.frontdesk_review_kind\([\s\S]*?\$kind\$;/)[0]);
  await db.exec(`
   create table platform_private.frontdesk_staff(tenant_id uuid,login_channel_id text,line_user_id text,status text,permission_mode text,
    allow_confirmed_bookings boolean,allow_modification_review boolean);
   insert into platform_private.frontdesk_staff values
    ('${a}','2010999999','local-reviewer','approved','review',true,true),
    ('${a}','2010999999','source-reviewer','approved','review',true,true);
  `);
  const scopes=fs.readFileSync(path.join(migrations,'20261215142500_frontdesk_booking_view_workspace.sql'),'utf8');
  await db.exec(scopes.slice(0,scopes.indexOf('create function platform_private.frontdesk_scoped_technician_workspace')));
  const file = fs.readdirSync(migrations).find(x => x.endsWith('_frontdesk_alert_snapshot.sql'));
  assert.ok(file, 'snapshot migration exists');
  await db.exec(fs.readFileSync(path.join(migrations, file), 'utf8'));
  await db.exec(fs.readFileSync(path.join(migrations,'20261215152500_frontdesk_booking_view_alert_scope.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(migrations,'20261216101500_frontdesk_alert_overflow_confirmation.sql'),'utf8'));
  const call = async (surface, origin, slug, actor, booking) => {
   const { rows } = await db.query('select public.platform_frontdesk_alert_snapshot($1,$2,$3,$4,$5,now(),$6) as snapshot',
    [surface, origin, slug, actor, '2010999999', booking ?? null]);
   const {topic, ...snapshot} = rows[0].snapshot;
   assert.match(topic, /^frontdesk-alert:[a-f0-9]{64}$/);
   return snapshot;
  };
  const local = await call('local', a, null, 'local-reviewer');
  assert.equal(local.complete, true);
  assert.deepEqual(local.rows.map(x => x.kind).sort(), ['modification', 'new']);
  assert.ok(local.rows.every(x => /^[0-9a-f]{64}$/.test(x.key) && Object.keys(x).sort().join() === 'key,kind'));
  assert.doesNotMatch(JSON.stringify(local), /Customer|"09\d{8}"|10000000-0000/);
  assert.equal((await call('local', a, null, 'local-reviewer', id('13'))).rows[0].kind, 'modification');
  const oldEdit = local.rows.find(x=>x.kind==='modification');
  assert.equal(oldEdit.key,(await call('local',a,null,'local-reviewer',id('13'))).rows[0].key);
  await db.query(`insert into ${s(a)}.booking_audit_events(actor_role,action,target_type,target_id,result)
    values ('member','BOOKING_UPDATED','booking',$1,'success')`,[id('13')]);
  const repeatEdit = (await call('local',a,null,'local-reviewer',id('13'))).rows[0];
  assert.equal(repeatEdit.kind,'modification');
  assert.notEqual(repeatEdit.key,oldEdit.key,'another edit of a baseline modification is a distinct alert');
  assert.equal(repeatEdit.key,(await call('local',a,null,'local-reviewer',id('13'))).rows[0].key);
  assert.equal((await call('local',a,null,'local-reviewer',id('11'))).rows[0].key,local.rows.find(x=>x.kind==='new').key);

  assert.deepEqual(await call('local', a, null, 'local-reviewer', id('21')), { complete: true, rows: [], bookingViews:{allowConfirmedBookings:true,allowModificationReview:true} });
  assert.deepEqual(await call('source', a, 'shop-b', 'source-reviewer'), await call('shared', null, 'shop-b', 'shared-reviewer'));
  await assert.rejects(call('local', b, null, 'local-reviewer'), /FRONTDESK_REVIEW_REQUIRED/);
  await assert.rejects(call('shared', null, 'shop-a', 'shared-reviewer'), /SHARED_FRONTDESK_STORE_FORBIDDEN/);
  await assert.rejects(call('source', b, 'shop-b', 'source-reviewer'), /SHARED_FRONTDESK_STORE_FORBIDDEN/);
  await assert.rejects(call('local', a, 'shop-b', 'local-reviewer'), /PLATFORM_INVALID_INPUT/);

  await db.exec("update platform_private.frontdesk_staff set allow_modification_review=false,allow_confirmed_bookings=false where line_user_id='local-reviewer'");
  const scoped=await call('local',a,null,'local-reviewer');
  assert.deepEqual(scoped.bookingViews,{allowConfirmedBookings:false,allowModificationReview:false});
  assert.deepEqual(scoped.rows.map(x=>x.kind),['new']);
  assert.deepEqual((await call('local',a,null,'local-reviewer',id('13'))).rows,[]);
  await db.exec(`with denied as (
   insert into ${s(a)}.bookings select gen_random_uuid(),'pending',null,null,null,null from generate_series(1,513) returning id
  ) insert into ${s(a)}.booking_audit_events(actor_role,action,target_type,target_id,result)
    select 'member','BOOKING_UPDATED','booking',id::text,'success' from denied`);
  assert.equal((await call('local',a,null,'local-reviewer')).complete,true,'denied work must not contribute to the cap');
  await db.exec("update platform_private.frontdesk_staff set allow_confirmed_bookings=true,allow_modification_review=true where line_user_id='local-reviewer'");
  await db.exec(`insert into ${s(a)}.bookings select gen_random_uuid(),'pending',null,null,null,null from generate_series(1,512)`);
  assert.deepEqual(await call('local', a, null, 'local-reviewer'), { complete: false, rows: [], hasPendingConfirmation:true, bookingViews:{allowConfirmedBookings:true,allowModificationReview:true} });
  assert.equal((await call('local', a, null, 'local-reviewer', id('13'))).rows.length, 1);
  await db.exec(`update ${s(a)}.bookings b set status='confirmed' where status='pending'
   and platform_private.frontdesk_review_kind('${s(a)}',b.id,'pending')='new'`);
  const overflowModifications = await call('local',a,null,'local-reviewer');
  assert.equal(overflowModifications.complete,false);
  assert.equal(overflowModifications.hasPendingConfirmation,false);
  assert.deepEqual(overflowModifications.rows,[]);
  // AC-434-006: only merchant desks use the merchant's staff grant.
  const editGrant=fs.readFileSync(path.join(migrations,'20270101153400_frontdesk_booking_edit_grant.sql'),'utf8');
  await db.exec(editGrant.split('do $staff_edit$')[0]);
  await db.exec(editGrant.split('end $staff_edit$;')[1].split('create or replace function platform_private.frontdesk_booking_edit_for_reviewer')[0]);
  const platformDesk=await call('shared',null,'shop-b','shared-reviewer');
  await db.exec("update platform_private.frontdesk_staff set allow_booking_edit=false where line_user_id='source-reviewer'");
  assert.equal((await call('local',a,null,'local-reviewer')).bookingViews.allowBookingEdit,true);
  const adopted=await call('source',a,'shop-b','source-reviewer');
  assert.equal(adopted.bookingViews.allowBookingEdit,false);
  assert.deepEqual(adopted.rows,platformDesk.rows);
  assert.deepEqual(await call('shared',null,'shop-b','shared-reviewer'),platformDesk);
  assert.equal(Object.hasOwn(platformDesk.bookingViews,'allowBookingEdit'),false);
  const accessDDL=fs.readFileSync(path.join(migrations,'20261215104500_frontdesk_access_invalidation.sql'),'utf8');
  await db.exec(accessDDL.slice(accessDDL.indexOf('create function public.platform_frontdesk_access_snapshot')));
  const access=async(surface,source,slug,actor)=>(await db.query(
    'select public.platform_frontdesk_access_snapshot($1,$2,$3,$4,$5,now()) as snapshot',
    [surface,source,slug,actor,'2010999999'])).rows[0].snapshot;
  for(const result of [await access('local',a,null,'local-notify'),await access('shared',null,'shop-b','shared-notify')]){
    assert.deepEqual(Object.keys(result),['topic']);assert.match(result.topic,/^frontdesk-access:[a-f0-9]{64}$/);
  }
  await assert.rejects(access('local',a,null,'revoked'),/FRONTDESK_REVIEW_REQUIRED/);
  await assert.rejects(access('shared',null,'shop-a','shared-notify'),/SHARED_FRONTDESK_STORE_FORBIDDEN/);
  await assert.rejects(call('local',a,null,'local-notify'),/FRONTDESK_REVIEW_REQUIRED/);
  await assert.rejects(call('shared',null,'shop-b','shared-notify'),/SHARED_FRONTDESK_STORE_FORBIDDEN/);
  assert.deepEqual((await db.query(`select
   has_function_privilege('anon','public.platform_frontdesk_access_snapshot(text,uuid,text,text,text,timestamptz)','execute') anon,
   has_function_privilege('authenticated','public.platform_frontdesk_access_snapshot(text,uuid,text,text,text,timestamptz)','execute') authenticated,
   has_function_privilege('service_role','public.platform_frontdesk_access_snapshot(text,uuid,text,text,text,timestamptz)','execute') service`)).rows[0],
   {anon:false,authenticated:false,service:true});
  const acl = (await db.query(`select
   has_function_privilege('anon','public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)','execute') anon,
   has_function_privilege('authenticated','public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)','execute') authenticated,
   has_function_privilege('service_role','public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)','execute') service`)).rows[0];
  assert.deepEqual(acl, { anon: false, authenticated: false, service: true });
 } finally {
  await db.close();
 }
});
