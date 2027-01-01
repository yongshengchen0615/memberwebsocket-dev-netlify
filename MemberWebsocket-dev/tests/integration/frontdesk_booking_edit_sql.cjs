const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const source=name=>fs.readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8');
const identity=n=>'U'+n.repeat(32);
const owner=identity('2'), member=identity('3'), staff=identity('4'), ta=identity('a'), tb=identity('b'), tc=identity('c');
const login='2010999999';
test('frontdesk edit changes service plus technician atomically, sends only scoped notices and remains idempotent',async(tests)=>{
 const h=await fixture({beforeWebhookMigration:true,...(process.env.POSTGRES_TEST_PORT?await require('./postgres/database.cjs')():{})});
 try{
  const t=await h.approve(owner,'desk-edit-fixture'),s=t.runtime_schema;
  const foreign=await h.approve(identity('8'),'desk-edit-foreign');
  const sql=(query,args=[])=>(h.db.query(query.replaceAll('SHOP.',s+'.'),args).then(x=>x.rows));
  const rpc=(name,args)=>h.db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args).then(x=>x.rows[0].result);
  const now=()=>new Date().toISOString();
  for(const name of [
   '20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
   '20261120114500_frontdesk_line_booking_details.sql','20261120143000_frontdesk_sync_admin_confirmation.sql',
  ])await h.db.exec(source(name));
  await h.db.exec(`
   alter table ${s}.booking_participants add column if not exists member_note text not null default '';
   alter table ${s}.booking_participants add column if not exists gender text;
   alter table ${s}.bookings add column if not exists roster_civil_date bool not null default false;
   alter table ${s}.booking_services add column if not exists female_requires_female_technician bool not null default false;
   alter table ${s}.booking_technicians add column if not exists gender text not null default 'unspecified';
   alter table ${s}.booking_technicians add column if not exists allowed_service_ids uuid[];
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table platform_private.technician_routes(tenant_id uuid,messaging_channel_id text,envelope jsonb,config jsonb);
   create table platform_private.technician_applications(id uuid,tenant_id uuid,technician_id uuid,login_channel_id text,
    line_user_id text,status text,version int,proof_revision int,proof_channel_id text);
   create function public.platform_technician_credentials(p_tenant_id uuid,p_messaging_channel_id text,p_revision int)
    returns jsonb language sql as $$select jsonb_build_object('envelope',envelope) from platform_private.technician_routes
     where tenant_id=p_tenant_id and messaging_channel_id=p_messaging_channel_id and config->'revision'=to_jsonb(p_revision)$$;
   create function platform_private.merchant_frontdesk_shared_active(t platform_private.tenants)
    returns jsonb language sql as $$select null::jsonb$$;
   create function platform_private.shared_frontdesk_notice_source(t platform_private.tenants)
    returns jsonb language sql as $$select null::jsonb$$;
   create function platform_private.shared_frontdesk_notice_booking_current(s text,bid uuid)
    returns boolean language sql as $$select false$$;
   create function public.platform_shared_frontdesk_notice_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
    returns jsonb language plpgsql as $$
    declare t platform_private.tenants;r jsonb;chosen jsonb;j record;v record;
    begin
     select * into t from platform_private.tenants where id=p_tenant_id;
     execute format('select booking_id,recipient,created_at,message_text from %I.notice_outbox where id=$1',t.runtime_schema) into j using p_id;
     if j.booking_id is null or not platform_private.shared_frontdesk_notice_booking_current(t.runtime_schema,j.booking_id) then return null;end if;
     return jsonb_build_object('recipientId',j.recipient);
    end $$;
  `);
  const previous=source('20261205110000_technician_scoped_booking_cards.sql');
  await h.db.exec(previous.slice(previous.indexOf('create or replace function public.platform_technician_booking_delivery('),previous.indexOf('revoke all on function platform_private.technician_booking_card_projection')));
  await h.db.exec(source('20261204161000_technician_line_portal.sql').match(/create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for(const name of ['20261204204000_booking_roster_matching_primitives.sql','20261204204100_booking_roster_candidate_plan.sql',
    '20261204204500_booking_roster_phone_clock.sql','20261204204300_booking_roster_lock_plan.sql',
    '20261204204700_booking_roster_reservation_persistence.sql','20261205143000_frontdesk_booking_edit.sql','20261205152000_technician_notice_live_lease.sql'])
   await h.db.exec(source(name));
  await sql("alter table SHOP.notice_outbox drop constraint notice_outbox_channel_check");
  await sql("alter table SHOP.notice_outbox add constraint notice_outbox_channel_check check(channel in ('admin','member','frontdesk','technician','shared_frontdesk'))");
  await sql("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const admin=(action,body={})=>rpc('platform_frontdesk_admin',[owner,t.id,now(),action,{requestId:crypto.randomUUID(),payloadHash:'a'.repeat(64),...body}]);
  await admin('settings.save',{loginChannelId:login,liffId:login+'-desk',messagingChannelId:'2010888888',oaId:'@desk',
   enabled:true,expectedVersion:1,envelope:{version:1,iv:'a'.repeat(16),data:'b'.repeat(48)}});
  await rpc('platform_frontdesk_request',[t.id,staff,login,now(),'apply',{displayName:'櫃檯',oaVerified:true,
   verifiedMessagingChannelId:'2010888888',verifiedConfigRevision:2}]);
  const setMode=async permissionMode=>{
   const person=(await admin('get')).staff[0];
   await admin('staff.save',{staffId:person.id,expectedVersion:person.version,status:'approved',permissionMode});
  };
  await setMode('review');
  await sql("update SHOP.booking_settings set max_party_size=2,require_primary_technician=false,work_start_time='08:00',work_end_time='22:00'");
  const memberId=(await sql("insert into SHOP.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account) values($1,'FD-EDIT','ABCD123456','active','active',true) returning id",[member]))[0].id;
  await sql("update SHOP.members set is_test_account=false,surname='測試',salutation='mr',phone='+12025550123' where id=$1",[memberId]);
  await sql("insert into SHOP.booking_service_types(name) values('FD')");
  const [oldService,newService]=(await sql("insert into SHOP.booking_services(title,duration_minutes,price_amount,service_type,created_by) values('Original',30,100,'FD',$1),('New',45,200,'FD',$1) returning id",[owner])).map(x=>x.id);
  const [a,b,c]=(await sql("insert into SHOP.booking_technicians(name) values('Tech A'),('Tech B'),('Tech C') returning id")).map(x=>x.id);
  for(const [id,user] of [[a,ta],[b,tb],[c,tc]]){
   await sql("insert into platform_private.technician_schedules values($1,$2,'08:00','22:00',null)",[t.id,id]);
   await sql("insert into platform_private.technician_applications values(gen_random_uuid(),$1,$2,'333333',$3,'approved',1,1,'444444')",[t.id,id,user]);
  }
  await sql("insert into platform_private.technician_routes values($1,'444444','{\"scope\":\"fixture\"}','{\"enabled\":true,\"loginChannelId\":\"333333\",\"revision\":1,\"identityRevision\":1}')",[t.id]);
  const bid=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'')).id id",
   ['BOOK-EDIT-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
  const call=(action,body,tenant=t.id)=>rpc('platform_frontdesk_booking_edit',[tenant,staff,login,now(),action,body]);
  await assert.rejects(call('options',{bookingId:bid},foreign.id),/FRONTDESK_/);
  await setMode('notify_only');
  await assert.rejects(call('options',{bookingId:bid}),/FRONTDESK_REVIEW_REQUIRED/);
  await setMode('review');
  const options=await call('options',{bookingId:bid});
  assert.equal(options.participants[0].technicianId,a);
  assert.equal(options.services.length,2);
  const [priceTrigger]=await h.db.query(`select pg_get_functiondef(t.tgfoid) body
    from pg_trigger t where t.tgrelid=$1::regclass and t.tgname='booking_items_snapshot_price' and t.tgenabled<>'D'`,
   [s+'.booking_items']).then(r=>r.rows);
  assert.match(priceTrigger.body,/new\.unit_price_amount\s*:=/i,'fixture runs the real aggregate price trigger');
  const aggregates=()=>sql(`select id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity
    from SHOP.booking_items where booking_id=$1 order by service_id`,[bid]);
  const participantItems=()=>sql(`select i.id,i.service_id,i.service_title,i.unit_duration_minutes,i.unit_price_amount,i.quantity
    from SHOP.booking_participant_items i join SHOP.booking_participants p on p.id=i.participant_id
    where p.booking_id=$1 order by i.service_id`,[bid]);
  const payload={bookingId:bid,expectedUpdatedAt:options.updatedAt,requestId:crypto.randomUUID(),participants:[{position:1,technicianId:b,items:[{serviceId:newService,quantity:1}]}]};
  const edited=await call('save',payload);
  assert.equal(edited.changed,true);
  assert.equal(edited.booking.status,'pending');
  assert.equal(edited.booking.startTime,'10:00');
  assert.equal(edited.booking.participants[0].technician,'Tech B');
  assert.equal(edited.booking.participants[0].services[0].title,'New');
  assert.equal((await call('save',payload)).alreadyApplied,true);
  await assert.rejects(call('save',{...payload,requestId:crypto.randomUUID()}),/BOOKING_CONFLICT/);
  const notices=await sql("select * from SHOP.notice_outbox where booking_id=$1 and event_key like 'frontdesk-edit:%' order by channel,recipient",[bid]);
  assert.deepEqual(notices.map(x=>[x.channel,x.recipient]),[['admin',owner],['frontdesk',staff],['member',member],['technician',ta],['technician',tb]]);
  for(const item of notices.filter(x=>x.channel==='technician')){
   await sql("update SHOP.notice_outbox set status='sending',attempt_count=1,next_attempt_at=clock_timestamp()+interval '2 minutes' where id=$1",[item.id]);
   const delivery=await rpc('platform_technician_booking_delivery',[t.id,item.id,1]);
   assert.equal(delivery.card.kind,'frontdesk-edited');
   assert.ok(Date.parse(delivery.leaseUntil)>Date.now());
   assert.deepEqual(delivery.card.changes,[{position:1,change:item.recipient===ta?'removed':'assigned',items:[item.recipient===ta?'Original':'New']}]);
   assert.equal(await rpc('platform_technician_booking_delivery',[t.id,item.id,2]),null);
   await sql("update SHOP.notice_outbox set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",[item.id]);
   assert.deepEqual(await rpc('platform_technician_booking_delivery',[t.id,item.id,1]),{leaseExpired:true});
  }
  const noop=await call('save',{...payload,expectedUpdatedAt:edited.booking.updatedAt,requestId:crypto.randomUUID()});
  assert.equal(noop.changed,false);
  // The modern civil roster must also preserve the chosen reservation and
  // never add a duplicate while changing duration.
  await sql('update SHOP.bookings set roster_civil_date=true where id=$1',[bid]);
  const priceBefore=await aggregates(), personPriceBefore=await participantItems();
  assert.equal(priceBefore.find(x=>x.service_id===newService).unit_price_amount,200,'new aggregate uses the catalog');
  assert.equal(personPriceBefore[0].unit_price_amount,200,'new participant line uses the catalog');
  await sql("update SHOP.booking_services set price_amount=799,title='Published new name' where id=$1",[newService]);
  const modern=await call('options',{bookingId:bid});
  const sameTech={...payload,expectedUpdatedAt:modern.updatedAt,requestId:crypto.randomUUID(),
   participants:[{position:1,technicianId:b,items:[{serviceId:newService,quantity:2}]}]};
  await sql("insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) values($1,$2,current_date+3,current_date+3)",[t.id,b]);
  await assert.rejects(call('save',sameTech),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.equal((await call('options',{bookingId:bid})).participants[0].items[0].quantity,1);
  await sql('delete from platform_private.technician_vacations where tenant_id=$1',[t.id]);
  const updated=await call('save',sameTech);
  assert.equal(updated.booking.participants[0].services[0].quantity,2);
  assert.deepEqual(await aggregates(),priceBefore.map(row=>row.service_id===newService?{...row,quantity:2}:row),
   'quantity-only change retains the historic aggregate ID, name, duration and price even though the current catalog changed');
  assert.deepEqual(await participantItems(),personPriceBefore.map(row=>({...row,quantity:2})),
   'quantity change retains participant item identity and snapshots');
  assert.deepEqual(await sql("select technician_id,(extract(epoch from end_at-start_at)/60)::int minutes from SHOP.booking_participant_reservations where booking_id=$1 and is_active",[bid]),[{technician_id:b,minutes:90}]);
  const techNotices=(await sql("select recipient from SHOP.notice_outbox where booking_id=$1 and channel='technician' order by created_at,recipient",[bid])).map(x=>x.recipient);
  assert.deepEqual(techNotices,[ta,tb,tb],'only the technician with the revised items receives the second edit');
  const move=async tech=>{
   const options=await call('options',{bookingId:bid});
   return call('save',{bookingId:bid,expectedUpdatedAt:options.updatedAt,requestId:crypto.randomUUID(),
    participants:[{position:1,technicianId:tech,items:[{serviceId:newService,quantity:2}]}]});
  };
  const readJob=async item=>{
   await sql("update SHOP.notice_outbox set status='sending',attempt_count=1,next_attempt_at=clock_timestamp()+interval '2 minutes' where id=$1",[item.id]);
   return rpc('platform_technician_booking_delivery',[t.id,item.id,1]);
  };
  const techJobs=()=>sql("select id,event_key,recipient from SHOP.notice_outbox where booking_id=$1 and channel='technician' order by split_part(event_key,':',3)::int",[bid]);
  const qtyAggregates=await aggregates(),qtyPersonItems=await participantItems();
  await move(c);
  assert.deepEqual(await aggregates(),qtyAggregates,'technician-only save does not touch or reprice aggregate rows');
  assert.deepEqual(await participantItems(),qtyPersonItems,'technician-only save does not rewrite participant rows');
  const earlyRemoval=notices.find(x=>x.recipient===ta&&x.channel==='technician');
  const earlyAssign=notices.find(x=>x.recipient===tb&&x.channel==='technician');
  assert.deepEqual((await readJob(earlyRemoval)).card.changes,[{position:1,change:'removed',items:['Original']}],
   'A still receives their pending removal after A→B→C');
  assert.equal((await readJob(earlyRemoval)).card.bookingName,'','a historical removal never shares the latest contact name');
  assert.equal(await readJob(earlyAssign),null,'stale assignment to B is never sent');
  const latestBRemoval=(await techJobs()).filter(x=>x.recipient===tb).at(-1);
  assert.deepEqual((await readJob(latestBRemoval)).card.changes,[{position:1,change:'removed',items:['New ×2']}]);
  await move(a);
  assert.equal(await readJob(earlyRemoval),null,'the old removal is suppressed once A is reassigned to that position');
  await move(c);
  assert.equal(await readJob(earlyRemoval),null,'only the latest removal survives after assignment and re-removal');
  const latestARemoval=(await techJobs()).filter(x=>x.recipient===ta).at(-1);
  assert.deepEqual((await readJob(latestARemoval)).card.changes,[{position:1,change:'removed',items:['New ×2']}]);
  await sql("update SHOP.bookings set status='confirmed' where id=$1",[bid]);
  assert.deepEqual((await call('list',{})).bookings.map(x=>x.id),[bid]);
  const group=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+4,'10:00',$3,'')).id id",
   ['BOOK-GROUP-PRICE-'+crypto.randomUUID(),memberId,[
    {technicianId:a,items:[{serviceId:oldService,quantity:1}]},
    {technicianId:b,items:[{serviceId:newService,quantity:1}]},
   ]]))[0].id;
  await sql("update SHOP.booking_services set price_amount=899 where id=$1",[oldService]);
  const groupOptions=await call('options',{bookingId:group});
  await call('save',{bookingId:group,expectedUpdatedAt:groupOptions.updatedAt,requestId:crypto.randomUUID(),
   participants:[{position:1,technicianId:a,items:[{serviceId:oldService,quantity:1}]},
    {position:2,technicianId:b,items:[{serviceId:oldService,quantity:1},{serviceId:newService,quantity:1}]}]});
  assert.deepEqual(await sql(`select p.position,i.unit_price_amount from SHOP.booking_participant_items i
   join SHOP.booking_participants p on p.id=i.participant_id where p.booking_id=$1 and i.service_id=$2 order by p.position`,
   [group,oldService]),[{position:1,unit_price_amount:100},{position:2,unit_price_amount:100}],
   'adding an existing SKU to another participant uses its booking snapshot, not the live catalog');
  assert.deepEqual(await sql('select quantity,unit_price_amount from SHOP.booking_items where booking_id=$1 and service_id=$2',[group,oldService]),
   [{quantity:2,unit_price_amount:100}]);
  await h.db.exec(`
   create function public.platform_shared_frontdesk_request(p_actor text,p_channel_id text,p_issued_at timestamptz,
    p_slug text,p_action text,p_body jsonb) returns jsonb language plpgsql as $$
   declare v_id uuid;v_result jsonb;
   begin
    if jsonb_typeof(p_body) is distinct from 'object' or p_action is null then return null;end if;
    return null;
   end $$;
  `);
  await h.db.exec(source('20261205161000_shared_frontdesk_booking_edit_parity.sql'));
  const clockMigration=source('20261205155000_technician_early_booking.sql');
  await h.db.exec(clockMigration.slice(clockMigration.indexOf('create function platform_private.technician_early_open'),clockMigration.indexOf('revoke all')));
  await h.db.exec(`create function public.platform_merchant_source_frontdesk_request(p_source uuid,p_actor text,p_channel_id text,
    p_issued_at timestamptz,p_slug text,p_action text,p_body jsonb) returns jsonb language plpgsql as $$
   declare v_id uuid; v_result jsonb;
   begin
    if p_action in ('booking.edit.list','booking.edit.options','booking.edit.save') then
     select id into strict v_id from platform_private.tenants where slug=p_slug;
     v_result:=platform_private.frontdesk_booking_edit_core(v_id,p_actor,p_channel_id,p_issued_at,
      split_part(p_action,'.',3),p_body);
     return v_result;
    end if;
    return null;
   end $$`);
  const sharedNotice=source('20261205161200_shared_frontdesk_review_notice_parity.sql');
  await h.db.exec(sharedNotice.slice(sharedNotice.indexOf('create function platform_private.shared_frontdesk_review_message')));
  await h.db.exec(source('20261205161300_frontdesk_same_day_group_edit.sql'));
  await h.db.exec(source('20261205163150_frontdesk_edit_notice_comparison.sql'));
  await h.db.exec(source('20261205163160_frontdesk_technician_edit_booker_name.sql'));
  const expand=await call('options',{bookingId:bid});
  assert.equal(expand.startTime,'10:00');
  assert.equal(expand.maxPartySize,2);
  const party=[{position:1,technicianId:c,items:[{serviceId:newService,quantity:2}]},
    {position:2,gender:'female',technicianId:b,items:[{serviceId:oldService,quantity:1}]}];
  const request={bookingId:bid,expectedUpdatedAt:expand.updatedAt,participants:party};
  const slots=await call('slots',request);
  assert.equal(slots.bookingDate,expand.bookingDate);
  assert.ok(slots.slots.some(x=>x.startTime==='14:00'&&x.available));
  assert.equal((await call('options',{bookingId:bid})).updatedAt,expand.updatedAt,'preview does not update or reserve');
  // AC-FD-VIEW-GRANTS-008: real edit engine, both wrappers; fixtures
  // isolate unrelated LINE authorizers already covered by shared desk integration.
  await h.db.exec('begin');
  try{
   let migration=source('20261215134500_frontdesk_booking_view_grants.sql');
   await h.db.exec(migration.slice(0,migration.indexOf('do $install_staff_views$')));
   migration=source('20261215142500_frontdesk_booking_view_workspace.sql');
   await h.db.exec(migration.slice(0,migration.indexOf('create function platform_private.frontdesk_scoped_technician_workspace')));
   migration=source('20261124233000_frontdesk_modification_review_and_rejection_reasons.sql');
   await h.db.exec(migration.slice(0,migration.indexOf('-- The existing reason IDs')));
   await h.db.exec(source('20261205162900_frontdesk_remove_selected_participant.sql'));
   await h.db.exec(source('20261215155500_frontdesk_booking_view_edit.sql'));
   // Companion staff display is name only, under the same scoped reviewer.
   await h.db.exec(source('20261205164555_friend_booking_service_time_bonus.sql').split('CREATE FUNCTION platform_private.install_friend_booking_bonus_settings')[0]);
   await h.db.exec(source('20261224006800_booking_companion_identity.sql').split('-- Install into tenant write entrypoints')[0]);
   await h.db.query('select platform_private.install_booking_companion_columns($1)',[s]);
   const friend=(await sql("insert into SHOP.members(line_user_id,member_code,status,membership_status,is_test_account,display_name) values($1,'QA-COMPANION-STAFF','active','active',true,'合成同行姓名') returning id",[identity('9')]))[0].id;
   await sql('update SHOP.booking_participants set friend_member_id=$2,companion_selected=true where booking_id=$1 and position=2',[group,friend]);
   await h.db.exec(source('20261224007100_booking_companion_staff_display.sql').split('DO $root_display$')[0]);
   const projected=(await h.db.query('select platform_private.frontdesk_booking_json($1,$2) r',[s,group])).rows[0].r;
   assert.equal(projected.participants[1].friendName,'合成同行姓名');
   assert.ok(!JSON.stringify(projected.participants).includes(friend));
   assert.ok(!JSON.stringify(projected.participants).includes('QA-COMPANION-STAFF'));
   const groupDisplay=await call('options',{bookingId:group});
   assert.equal(groupDisplay.participants[1].friendName,'合成同行姓名');
   assert.ok(!JSON.stringify(groupDisplay.participants).includes(friend));
   assert.equal(groupDisplay.companionOwnerLocked,true,'existing friend booking must identify the nonremovable booking owner without exposing an ID');
   const firstRemoved={bookingId:group,expectedUpdatedAt:groupDisplay.updatedAt,
    participants:[{position:1,sourcePosition:2,technicianId:a,items:groupDisplay.participants[1].items.map(({serviceId,quantity})=>({serviceId,quantity}))}]};
   const beforeOwnerRemoval=await sql('select id,position,friend_member_id,companion_selected from SHOP.booking_participants where booking_id=$1 order by position',[group]);
   const companionEdit=(action,body)=>rpc('platform_merchant_source_frontdesk_request',[t.id,staff,login,now(),'desk-edit-fixture','booking.edit.'+action,body]);
   for(const route of [call,companionEdit]) for(const action of ['slots','save']){
    await h.db.exec('savepoint companion_owner_denial');
    try{
     await assert.rejects(route(action,action==='slots'?firstRemoved:{...firstRemoved,requestId:crypto.randomUUID(),startTime:'10:00'}),/FRONTDESK_COMPANION_OWNER_REQUIRED/);
    }finally{await h.db.exec('rollback to savepoint companion_owner_denial; release savepoint companion_owner_denial;');}
    assert.deepEqual(await sql('select id,position,friend_member_id,companion_selected from SHOP.booking_participants where booking_id=$1 order by position',[group]),beforeOwnerRemoval);
    assert.equal((await call('options',{bookingId:group})).updatedAt,groupDisplay.updatedAt);
   }
   // Deleted friend's marker must still prevent promotion to first, with no name.
   await sql('update SHOP.booking_participants set friend_member_id=NULL where booking_id=$1 and position=2',[group]);
   const deletedFriend=await call('options',{bookingId:group});
   assert.equal(deletedFriend.companionOwnerLocked,true);
   assert.equal(deletedFriend.participants[1].friendName,null);
   await sql('update SHOP.booking_participants set friend_member_id=$2 where booking_id=$1 and position=2',[group,friend]);


   const setViews=(confirmed,modification)=>sql('update platform_private.frontdesk_staff set allow_confirmed_bookings=$1,allow_modification_review=$2 where tenant_id=$3',[confirmed,modification,t.id]);
   const edit=(action,body)=>rpc('platform_merchant_source_frontdesk_request',[t.id,staff,login,now(),'desk-edit-fixture','booking.edit.'+action,body]);
   // Same authorized synthetic booking in both routes. The actual adopted
   // source-to-target coarse check is a separate integration fixture.
   await setViews(false,true);
   await sql("update SHOP.bookings set status='pending' where id=$1",[bid]);
   assert.equal((await call('options',{bookingId:bid})).bookingId,bid,'ordinary pending still works');
   await sql("update SHOP.bookings set status='confirmed' where id=$1",[bid]);
   const checkDenial=async operation=>{
    await h.db.exec('savepoint denied_view');
    try{await assert.rejects(operation(),/FRONTDESK_BOOKING_VIEW_FORBIDDEN/);}
    finally{await h.db.exec('rollback to savepoint denied_view; release savepoint denied_view;');}
   };
   for(const route of [call,edit]){
    await checkDenial(()=>route('list',{}));
    await checkDenial(()=>route('options',{bookingId:bid}));
    await checkDenial(()=>route('slots',request));
    await checkDenial(()=>route('save',payload)); // legacy cached request, revalidate current scope
   }
   await setViews(true,false);
   // AC-434-003: a still-approved reviewer loses only direct editing.
   const permission=source('20270101153400_frontdesk_booking_edit_grant.sql');
   await h.db.exec(permission.split('do $staff_edit$')[0]);
   await h.db.exec(permission.split('end $staff_edit$;')[1].split('do $local_probe$')[0]);
   const setEdit=allow=>sql('update platform_private.frontdesk_staff set allow_booking_edit=$1 where tenant_id=$2 and line_user_id=$3',[allow,t.id,staff]);
   const original=(await call('options',{bookingId:bid})).updatedAt;
   await setEdit(false);
   const peer=identity('6');
   await sql(`insert into platform_private.frontdesk_staff(tenant_id,login_channel_id,line_user_id,display_name,oa_verified_at,status,permission_mode)
    values ($1,$2,$3,'Other',clock_timestamp(),'approved','review')`,[t.id,login,peer]);
   const other=await rpc('platform_frontdesk_booking_edit',[t.id,peer,login,now(),'options',{bookingId:bid}]);
   assert.equal(other.bookingId,bid,'same store, independent grant');
   assert.equal((await sql(`select bool_or(has_function_privilege(role_name,
    'platform_private.frontdesk_booking_edit_for_reviewer(uuid,uuid,text,text,timestamptz,text,jsonb)','execute')) as allowed
    from unnest(array['anon','authenticated','service_role']) roles(role_name)`))[0].allowed,false);
   for(const route of [call,edit]){
    assert.ok((await route('list',{})).bookings.some(b=>b.id===bid));
    for(const [action,body] of [['options',{bookingId:bid}],['slots',request],['save',payload],['save',{...payload,requestId:crypto.randomUUID()}]]){
     await h.db.exec('savepoint edit_blocked');
     try{await assert.rejects(route(action,{...body,allowBookingEdit:true}),/FRONTDESK_EDIT_FORBIDDEN/);}
     finally{await h.db.exec('rollback to savepoint edit_blocked; release savepoint edit_blocked;');}
    }
   }
   await setEdit(true);
   assert.equal((await call('options',{bookingId:bid})).updatedAt,original);
   assert.equal((await edit('options',{bookingId:bid})).bookingId,bid);
   assert.ok((await call('list',{})).bookings.some(booking=>booking.id===bid));
   await sql("update SHOP.bookings set status='pending' where id=$1",[bid]);
   assert.equal((await call('save',payload)).alreadyApplied,true);
   await sql(`insert into SHOP.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result)
     values($1,'member','BOOKING_UPDATED','booking',$2,'success')`,[member,bid]);
   for(const route of [call,edit]){
    await checkDenial(()=>route('options',{bookingId:bid}));
    await checkDenial(()=>route('slots',request));
    await checkDenial(()=>route('save',payload));
    await checkDenial(()=>route('save',{...payload,requestId:crypto.randomUUID()}));
   }
   await setViews(false,true);
   assert.equal((await edit('options',{bookingId:bid})).bookingId,bid);
   assert.equal((await edit('save',payload)).alreadyApplied,true);
  }finally{await h.db.exec('rollback');}
  // A named roster registration using another technician is no longer an
  // all-shop hold; the historical unassigned kind is still an all-shop hold.
  await h.db.exec('begin');
  try{
   await sql('alter table SHOP.booking_settings add column if not exists technician_hours_enabled bool not null default false');
   const named=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+3,'15:00',$3,'')).id id",
     ['BOOK-OTHER-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
   await sql("update SHOP.bookings set request_id=$2,member_id=null,status='confirmed',roster_civil_date=true where id=$1",
    [named,'PHONE-'+crypto.randomUUID()]);
   await sql("update SHOP.booking_settings set technician_hours_enabled=true where id=1");
   const phoneFence=fs.readdirSync(path.join(__dirname,'../../supabase/migrations'))
    .find(name=>name.endsWith('_frontdesk_roster_phone_holds.sql'));
   if(phoneFence){
    await h.db.exec(source('20261205163170_onsite_booking_roster_capacity.sql'));
    await h.db.exec(source('20261211221933_distinguish_roster_phone_booking_capacity.sql').split('create function platform_private.install_admin_roster_phone_hold')[0]);
    await h.db.exec(source(phoneFence));
   }
   assert.ok((await call('slots',request)).slots.some(x=>x.startTime==='15:00'&&x.available),
    'editing different staff must not treat a named roster phone registration as shop-wide');
   await sql('update SHOP.bookings set roster_civil_date=false where id=$1',[named]);
   assert.equal((await call('slots',request)).slots.some(x=>x.startTime==='15:00'),false,'older phone hold remains protected');
  }finally{await h.db.exec('rollback');}
  await assert.rejects(call('save',{...request,requestId:crypto.randomUUID(),bookingDate:'2099-01-01',startTime:'14:00'}),/PLATFORM_INVALID_INPUT/);
  const conflict=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+3,'14:00',$3,'')).id id",
    ['BOOK-OTHER-'+crypto.randomUUID(),memberId,[{technicianId:c,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
  assert.equal((await call('slots',request)).slots.some(x=>x.startTime==='14:00'),false);
  await assert.rejects(call('save',{...request,requestId:crypto.randomUUID(),startTime:'14:00'}),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  assert.equal((await call('options',{bookingId:bid})).startTime,'10:00','a raced slot leaves original booking untouched');
  await sql("update SHOP.bookings set status='rejected' where id=$1",[conflict]);
  await sql('update SHOP.booking_participant_reservations set is_active=false where booking_id=$1',[conflict]);
  const moved=await call('save',{...request,requestId:crypto.randomUUID(),startTime:'14:00'});
  assert.equal(moved.booking.bookingDate,expand.bookingDate);
  assert.equal(moved.booking.startTime,'14:00');
  assert.equal(moved.booking.partySize,2);
  assert.equal(moved.booking.status,'confirmed');
  const [currentAudit]=await sql("select id from SHOP.booking_audit_events where target_id=$1 and action='FRONTDESK_BOOKING_EDITED' order by id desc limit 1",[bid]);
  const currentCards=await sql("select recipient,card from platform_private.frontdesk_edit_technician_cards($1,$2,$3)",
   [t.id,bid,currentAudit.id]);
  assert.ok(currentCards.length);
  for(const {card} of currentCards){
   assert.equal(card.bookingName,'測試先生','standard member booking has no contact surname override; use profile surname + salutation');
   assert.equal('phone' in card,false,'technician card must not expose the member phone');
  }
  assert.deepEqual((await sql('select technician_id from SHOP.booking_participant_reservations where booking_id=$1 and is_active order by technician_id',[bid])).map(x=>x.technician_id).sort(),[b,c].sort());
  const [originalNotice]=await sql(`select event_key,message_text from SHOP.notice_outbox
   where booking_id=$1 and channel='admin' and event_key like 'frontdesk-edit:%'
   order by created_at desc limit 1`,[bid]);
  const shrinkOptions=await call('options',{bookingId:bid});
  const shrunk=await call('save',{bookingId:bid,expectedUpdatedAt:shrinkOptions.updatedAt,requestId:crypto.randomUUID(),
    startTime:'15:00',participants:party.slice(0,1)});
  assert.equal(shrunk.booking.partySize,1);
  assert.equal(shrunk.booking.startTime,'15:00');
  assert.equal(shrunk.booking.status,'confirmed');
  const [lastEdit]=await sql(`select message_text from SHOP.notice_outbox
   where booking_id=$1 and channel='member' and event_key like 'frontdesk-edit:%' order by created_at desc limit 1`,[bid]);
  assert.match(lastEdit.message_text,/時段：15:00/);
  assert.match(lastEdit.message_text,/預約人數：1 位/);
  assert.match(lastEdit.message_text,/預約人：測試先生/);
  assert.match(lastEdit.message_text,/電話：\+12025550123/);
  assert.match(lastEdit.message_text,/【原預約】[\s\S]+時段：14:00[\s\S]+預約人數：2 位[\s\S]+預約技師：Tech B[\s\S]+【修改後預約】[\s\S]+時段：15:00[\s\S]+預約人數：1 位[\s\S]+預約項目：New ×2[\s\S]+預約技師：Tech C/);

  const [priorForShared]=await sql('select platform_private.shared_frontdesk_review_message($1,$2,$3) message',[s,bid,originalNotice.event_key]);
  assert.equal(priorForShared.message,originalNotice.message_text,'authorized shared renderer reuses the prior exact event after another edit');
  assert.match(priorForShared.message,/【修改後預約】[\s\S]+時段：14:00/);
  assert.equal((await sql('select platform_private.shared_frontdesk_review_message($1,$2,$3) message',[foreign.runtime_schema,bid,originalNotice.event_key]))[0].message,null,'no other merchant snapshot');
  const newestTechEdit=await techJobs();
  assert.ok(newestTechEdit.slice(-2).some(x=>x.recipient===tb),'the removed technician is included when party shrinks');
  const removedAfterShrink=await readJob(newestTechEdit.filter(x=>x.recipient===tb).at(-1));
  assert.deepEqual(removedAfterShrink.card.before.map(x=>x.items),[['Original']]);
  assert.deepEqual(removedAfterShrink.card.after,[],'removed technician receives no retained coworker details');
  const retainedAfterShrink=await readJob(newestTechEdit.filter(x=>x.recipient===tc).at(-1));
  assert.deepEqual(retainedAfterShrink.card.before.map(x=>x.items),[['New ×2']]);
  assert.deepEqual(retainedAfterShrink.card.after.map(x=>x.items),[['New ×2']]);
  assert.match(retainedAfterShrink.card.before[0].startAt,/14:00$/);
  assert.match(retainedAfterShrink.card.after[0].startAt,/15:00$/);

  // AC-DESK-PERSON-002: business SQL keeps stable retained participant rows,
  // snapshots, reservations and recipient differences when the middle is removed.
  await sql('update SHOP.booking_settings set max_party_size=3');
  const groupId=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+6,'11:00',$3,'')).id id",
   ['BOOK-REMOVE-PERSON-'+crypto.randomUUID(),memberId,[
    {technicianId:a,items:[{serviceId:oldService,quantity:1}]},
    {technicianId:b,items:[{serviceId:newService,quantity:1}]},
    {technicianId:c,items:[{serviceId:oldService,quantity:2}]},
   ]]))[0].id;
  await sql("update SHOP.booking_participants set member_note='筆記'||position::text,gender=case when position=2 then 'male' else 'female' end where booking_id=$1",[groupId]);
  const snapshot=()=>sql(`select p.id,p.position,p.gender,p.member_note,i.quantity,i.unit_price_amount,
   r.technician_id,r.start_at::text,r.end_at::text from SHOP.booking_participants p
   join SHOP.booking_participant_items i on i.participant_id=p.id
   join SHOP.booking_participant_reservations r on r.participant_id=p.id and r.is_active
   where p.booking_id=$1 order by p.position`,[groupId]);
  const roster=await snapshot();
  assert.equal(roster.length,3);
  const details=await call('options',{bookingId:groupId});
  const kept=details.participants.filter(x=>x.position!==2).map((p,i)=>({position:i+1,sourcePosition:p.position,
   technicianId:p.technicianId,items:p.items.map(({serviceId,quantity})=>({serviceId,quantity}))}));
  const draft={bookingId:groupId,expectedUpdatedAt:details.updatedAt,participants:kept};
  await assert.rejects(call('slots',draft),/INVALID_BOOKING_PARTICIPANTS/,
   'the deployed baseline understands only positional replacement, not chosen removal');
  await h.db.exec(source('20261205162900_frontdesk_remove_selected_participant.sql'));
  assert.ok((await call('slots',draft)).slots.some(x=>x.startTime==='11:00'&&x.available));
  assert.deepEqual(await snapshot(),roster,'preview and cancelling editing leave all rows unchanged');
  for(const bad of [
   [{...kept[0],sourcePosition:3},kept[1]], [{...kept[0],sourcePosition:4},kept[1]],
   [kept[0],(({sourcePosition,...p})=>p)(kept[1])], [],
  ])await assert.rejects(call('save',{...draft,participants:bad,startTime:'11:00',requestId:crypto.randomUUID()}),
   /INVALID_BOOKING_PARTICIPANTS|PLATFORM_INVALID_INPUT/);
  await assert.rejects(call('save',{...draft,expectedUpdatedAt:'2001-01-01T00:00:00Z',startTime:'11:00',requestId:crypto.randomUUID()}),/BOOKING_CONFLICT/);
  assert.deepEqual(await snapshot(),roster);
  const remove={...draft,startTime:'11:00',requestId:crypto.randomUUID()};
  const result=await call('save',remove);
  assert.equal(result.booking.partySize,2);assert.equal(result.booking.bookingDate,details.bookingDate);
  assert.equal(result.booking.startTime,'11:00');
  assert.deepEqual(await snapshot(),[roster[0],{...roster[2],position:2}],'third person keeps original ID, sex, notes, price snapshot, portions, tech, and times');
  assert.equal((await call('save',remove)).alreadyApplied,true);
  const groupJobs=await sql(`select recipient from SHOP.notice_outbox where booking_id=$1 and channel='technician'
   and event_key like 'frontdesk-edit:technician:%'`,[groupId]);
  assert.deepEqual(groupJobs,[{recipient:tb}],'only the removed technician gets an edit notice');
  assert.equal((await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+6,'11:00',$3,'')).id id",
    ['BOOK-REMOVED-SLOT-'+crypto.randomUUID(),memberId,[{technicianId:b,items:[{serviceId:newService,quantity:1}]}]])).length,1);
  const assigned=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+7,'11:00',$3,'')).id id",
   ['BOOK-REMOVED-ASSIGNED-'+crypto.randomUUID(),memberId,[
    {technicianId:a,items:[{serviceId:oldService,quantity:1}]},
    {technicianId:c,items:[{serviceId:oldService,quantity:1}]},
   ]]))[0].id;
  await sql('update SHOP.bookings set roster_civil_date=true where id=$1',[assigned]);
  // Emulate a customer who chose on-site assignment; C is reserved internally.
  const [assignedRow]=await sql('update SHOP.booking_participants set technician_id=null where booking_id=$1 and position=2 returning id',[assigned]);
  const confirmed=await call('options',{bookingId:assigned});
  const replacement={bookingId:assigned,expectedUpdatedAt:confirmed.updatedAt,participants:[
   {position:1,sourcePosition:2,technicianId:null,items:[{serviceId:oldService,quantity:1}]}
  ]};
  assert.ok((await call('slots',replacement)).slots.some(x=>x.startTime==='11:00'));
  await call('save',{...replacement,startTime:'11:00',requestId:crypto.randomUUID()});
  assert.deepEqual(await sql(`select p.id,p.position,p.technician_id,r.technician_id assigned
   from SHOP.booking_participants p join SHOP.booking_participant_reservations r on r.participant_id=p.id
   where p.booking_id=$1 and r.is_active`,[assigned]),[{id:assignedRow.id,position:1,technician_id:null,assigned:c}]);
  // A change from a named technician to on-site assignment must not apply
  // the replacement service's restriction to the original booking.
  await sql('update SHOP.booking_services set female_requires_female_technician=true where id=$1',[newService]);
  const femaleBooking=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+9,'10:00',$3,'')).id id",
   ['BOOK-FEMALE-COMPARE-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
  await sql("update SHOP.booking_participants set gender='female' where booking_id=$1",[femaleBooking]);
  const femaleOptions=await call('options',{bookingId:femaleBooking});
  await call('save',{bookingId:femaleBooking,expectedUpdatedAt:femaleOptions.updatedAt,requestId:crypto.randomUUID(),
   startTime:'11:00',participants:[{position:1,technicianId:null,items:[{serviceId:newService,quantity:1}]}]});
  const [femaleNotice]=await sql(`select event_key,message_text from SHOP.notice_outbox
    where booking_id=$1 and channel='admin' and event_key like 'frontdesk-edit:%'`,[femaleBooking]);
  const [beforeFemale,afterFemale]=femaleNotice.message_text.split('【修改後預約】');
  assert.match(beforeFemale,/預約技師：Tech A/);
  assert.doesNotMatch(beforeFemale,/現場安排女技師/);
  assert.match(afterFemale,/性別：女性[\s\S]+預約項目：Published new name[\s\S]+預約技師：現場安排女技師/);
  // Never re-evaluate the restriction at delivery time after the catalog changes.
  await sql('update SHOP.booking_services set female_requires_female_technician=false where id=$1',[newService]);
  const [persistedFemale]=await sql('select platform_private.shared_frontdesk_review_message($1,$2,$3) message',[s,femaleBooking,femaleNotice.event_key]);
  assert.equal(persistedFemale.message,femaleNotice.message_text);
  for(const migration of ['20261205163170_onsite_booking_roster_capacity.sql','20261205163171_onsite_booking_roster_persistence.sql',
   '20261205163173_frontdesk_onsite_booking_edit.sql','20261205163210_frontdesk_edit_member_service_parity.sql'])await h.db.exec(source(migration));
  const currentOnsite=await call('options',{bookingId:assigned});
  assert.equal(currentOnsite.participants[0].technicianId,null);
  const [onsiteSnapshot]=await sql('select platform_private.frontdesk_edit_sources($1,$2) sources',[s,assigned]);
  assert.equal(onsiteSnapshot.sources[0].assigned,null,'an old hold is never an actual technician assignment');
  const updatedOnsite={bookingId:assigned,expectedUpdatedAt:currentOnsite.updatedAt,requestId:crypto.randomUUID(),
    startTime:'12:00',participants:[{position:1,sourcePosition:1,technicianId:null,items:[{serviceId:oldService,quantity:1}]}]};
  assert.ok((await call('slots',{bookingId:assigned,expectedUpdatedAt:currentOnsite.updatedAt,participants:updatedOnsite.participants})).slots.some(x=>x.startTime==='12:00'&&x.available));
  await call('save',updatedOnsite);
  assert.deepEqual(await sql('select participant_id from SHOP.booking_participant_reservations where booking_id=$1 and is_active',[assigned]),[]);
  assert.equal((await sql('select technician_id from SHOP.booking_participants where booking_id=$1',[assigned]))[0].technician_id,null);
  await sql("update SHOP.booking_settings set max_party_size=2");
  // Install the current scoped edit implementation before the display-order
  // migration, in actual release order (the earlier view-grant test rolls back).
  let viewMigration=source('20261215134500_frontdesk_booking_view_grants.sql');
  await h.db.exec(viewMigration.slice(0,viewMigration.indexOf('do $install_staff_views$')));
  viewMigration=source('20261215142500_frontdesk_booking_view_workspace.sql');
  await h.db.exec(viewMigration.slice(0,viewMigration.indexOf('create function platform_private.frontdesk_scoped_technician_workspace')));
  viewMigration=source('20261124233000_frontdesk_modification_review_and_rejection_reasons.sql');
  await h.db.exec(viewMigration.slice(0,viewMigration.indexOf('-- The existing reason IDs')));
  await h.db.exec(source('20261215155500_frontdesk_booking_view_edit.sql'));
  await h.db.exec(source('20261223070000_frontdesk_edit_service_display_order.sql'));
  await sql("update SHOP.booking_service_types set sort_order=2 where name='FD'");
  await sql("insert into SHOP.booking_service_types(name,sort_order) values('Other',0)");
  const parityOptions=await call('options',{bookingId:assigned});
  assert.equal(parityOptions.maxPartySize,2);
  assert.deepEqual(parityOptions.serviceTypes,['Other','FD']);
  assert.equal(parityOptions.services.find(x=>x.id===oldService).priceAmount,899);
  assert.equal(parityOptions.services.find(x=>x.id===newService).priceAmount,799);
  // AC-FD-EDIT-ELIGIBILITY: the card's projected reason must agree with
  // the actual scoped transaction for future and elapsed bookings.
  const readCard=async id=>(await sql('select platform_private.frontdesk_booking_json($1,$2) card',[s,id]))[0].card;
  const adoptedEdit=(action,body)=>rpc('platform_merchant_source_frontdesk_request',[t.id,staff,login,now(),'desk-edit-fixture','booking.edit.'+action,body]);
  assert.equal((await readCard(assigned)).editUnavailableReason,null,'future booking stays editable');
  assert.equal((await adoptedEdit('options',{bookingId:assigned})).bookingId,assigned);
  await h.db.exec('begin');
  try {
   // A pending row can remain in the queue after its start time.
   // Simulate a booking that was valid when created and aged past its
   // start, rather than invoking creation's intentional advance-date guard.
   await h.db.exec('set constraints all immediate');
   await sql('alter table SHOP.bookings disable trigger booking_enforce_advance_window');
   await sql('alter table SHOP.bookings disable trigger bookings_zz_enforce_live_clock');
   await sql("update SHOP.bookings set status='pending',booking_date=current_date-2 where id=$1",[assigned]);
   await sql('alter table SHOP.bookings enable trigger booking_enforce_advance_window');
   await sql('alter table SHOP.bookings enable trigger bookings_zz_enforce_live_clock');
   assert.equal((await readCard(assigned)).editUnavailableReason,'started');
   for(const route of [call,adoptedEdit]){
    await h.db.exec('savepoint expired_edit');
    try {await assert.rejects(route('options',{bookingId:assigned}),/FRONTDESK_EDIT_UNAVAILABLE/);}
    finally {await h.db.exec('rollback to savepoint expired_edit; release savepoint expired_edit');}
   }
  } finally {await h.db.exec('rollback');}


  // Telephone-origin mutations remain excluded by the original server guard.
  await h.db.exec('begin');
  try {
   await sql("update SHOP.bookings set request_id=$2 where id=$1",[assigned,'PHONE-'+crypto.randomUUID()]);
   assert.equal((await readCard(assigned)).editUnavailableReason,'phone');
   await h.db.exec('savepoint phone_edit');
   try {await assert.rejects(adoptedEdit('options',{bookingId:assigned}),/FRONTDESK_EDIT_UNAVAILABLE/);}
   finally {await h.db.exec('rollback to savepoint phone_edit; release savepoint phone_edit');}
  } finally {await h.db.exec('rollback');}

  const single=updatedOnsite.participants[0];
  const invalid=[{...single,items:[{serviceId:oldService,quantity:1},{serviceId:newService,quantity:1}]}];
  const parityInput={bookingId:assigned,expectedUpdatedAt:parityOptions.updatedAt};
  for(const action of ['slots','save']){
   const invoke=participants=>call(action,{...parityInput,participants,...(action==='save'?{requestId:crypto.randomUUID(),startTime:'12:00'}:{})});
   await assert.rejects(invoke(invalid),/FRONTDESK_EDIT_DUPLICATE_SERVICE_TYPE/);
   await sql('update SHOP.booking_settings set max_party_size=1');
   await assert.rejects(invoke([single,{...single,position:2,sourcePosition:null,gender:'female'}]),/FRONTDESK_EDIT_PARTY_LIMIT/);
   await sql('update SHOP.booking_settings set max_party_size=2');
  }
  await sql('update SHOP.booking_services set requires_companion_service=true where id=$1',[newService]);
  await assert.rejects(call('slots',{...parityInput,participants:[{...single,items:[{serviceId:newService,quantity:1}]}]}),/FRONTDESK_EDIT_ADDON_REQUIRES_SERVICE/);
  assert.equal((await call('options',{bookingId:assigned})).services.find(x=>x.id===newService).requiresCompanionService,true);
  // AC-ADMIN-TECH-EDIT-01: confirmed management edits use the existing
  // transaction, even when the merchant does not have a frontdesk enabled.
  await sql("update platform_private.tenants set features=features||'{"+'"frontdesk":false'+ "}'::jsonb where id=$1", [t.id]);
  await h.db.exec(source('20261212031855_admin_booking_edit_technician_notices.sql'));
  const adminEdited=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+11,'10:00',$3,'')).id id",
   ['BOOK-ADMIN-EDIT-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
  const [{updated_at:adminVersion}]=await sql("update SHOP.bookings set status='confirmed' where id=$1 returning updated_at",[adminEdited]);
  const adminChange=(version,technician,actor=owner)=>sql(
    "select (SHOP.admin_update_booking_participant_technicians_request($1,$2,$3,$4::jsonb)).id id",
    [adminEdited,version,actor,JSON.stringify([{position:1,technicianId:technician}])]);
  await assert.rejects(adminChange('2020-01-01T00:00:00.000Z',b),/BOOKING_CONFLICT/);
  await assert.rejects(adminChange(adminVersion,b,staff),/ADMIN_REQUIRED/);
  assert.equal((await adminChange(adminVersion,b))[0].id,adminEdited);
  const editedJobs=()=>sql("select id,channel,recipient,event_key,message_text from SHOP.notice_outbox where booking_id=$1 and event_key like 'admin-edit:technician:%' order by recipient",[adminEdited]);
  const delivered=await editedJobs();
  assert.deepEqual(delivered.map(j=>[j.channel,j.recipient]),[['technician',ta],['technician',tb]]);
  await assert.rejects(adminChange(adminVersion,b),/BOOKING_CONFLICT/);
  // Repeated SQL-first wakes by the older binary must not claim a new job,
  // set its first-attempt timestamp or run down its LINE retry budget.
  const [controlJob]=await sql("insert into SHOP.notice_outbox(booking_id,event_key,channel,recipient,message_text,next_attempt_at) values($1,'compat-control','member',$2,'fixture-only','2001-01-01') returning id",[adminEdited,member]);
  for (let wake=0;wake<7;wake++){
    await sql("update SHOP.notice_outbox set next_attempt_at='2001-01-01' where booking_id=$1 and event_key like 'admin-edit:technician:%'",[adminEdited]);
    const jobs=await sql("select id,event_key from SHOP.claim_booking_notifications(20)");
    assert.ok(jobs.every(j=>!j.event_key.startsWith('admin-edit:technician:')),'old worker receives no new-version jobs');
    if(wake===0)assert.ok(jobs.some(j=>j.id===controlJob.id),'old worker still consumes original jobs');
  }
  const parked=await sql("select attempt_count,first_attempt_at,status from SHOP.notice_outbox where booking_id=$1 and event_key like 'admin-edit:technician:%'",[adminEdited]);
  assert.deepEqual(parked,[{attempt_count:0,first_attempt_at:null,status:'pending'},{attempt_count:0,first_attempt_at:null,status:'pending'}]);
  const latestAdmin=(await sql("select updated_at from SHOP.bookings where id=$1",[adminEdited]))[0].updated_at;
  await adminChange(latestAdmin,b);
  assert.deepEqual(await editedJobs(),delivered,'no-change or stale retry does not enqueue again');
  const newClaims=await sql("select id,attempt_count from SHOP.claim_booking_notifications_v2(20)");
  for(const j of delivered){
    assert.deepEqual(newClaims.find(job=>job.id===j.id),{id:j.id,attempt_count:1},'new worker starts the first real claim');
    assert.deepEqual(await rpc('platform_technician_booking_delivery',[t.id,j.id,1]),{leaseExpired:true},'mixed version leaves the job retryable');
    const message=await rpc('platform_admin_technician_edit_delivery',[t.id,j.id,1]);
    assert.equal(message.card.kind,'admin-edited');
    assert.doesNotMatch(JSON.stringify(message),/12025550123|0900000000/);
    assert.deepEqual(message.card.changes,[{position:1,change:j.recipient===ta?'removed':'assigned',items:['Original']}]);
    assert.equal(await rpc('platform_admin_technician_edit_delivery',[foreign.id,j.id,1]),null);
  }
  await sql("update platform_private.technician_applications set proof_revision=2 where tenant_id=$1 and technician_id=$2",[t.id,b]);
  assert.equal(await rpc('platform_admin_technician_edit_delivery',[t.id,delivered[1].id,1]),null,'binding changes invalidate queued jobs');
  const [{updated_at:itemVersion}]=await sql("select updated_at from SHOP.bookings where id=$1",[adminEdited]);
  await sql("update SHOP.booking_services set requires_companion_service=false where id=$1",[newService]);
  await sql("select SHOP.admin_update_booking_participant_items_request($1,$2,$3,$4::jsonb)",
    [adminEdited,itemVersion,owner,JSON.stringify([{position:1,items:[{serviceId:newService,quantity:1}]}])]);
  assert.equal((await editedJobs()).length,2,'a stale LINE binding receives nothing even after a valid item edit');
  const [{updated_at:latestItem}]=await sql("select updated_at from SHOP.bookings where id=$1",[adminEdited]);
  await sql("update platform_private.technician_applications set proof_revision=1 where tenant_id=$1 and technician_id=$2",[t.id,b]);
  await sql("select SHOP.admin_update_booking_participant_items_request($1,$2,$3,$4::jsonb)",
    [adminEdited,latestItem,owner,JSON.stringify([{position:1,items:[{serviceId:oldService,quantity:1}]}])]);
  const rebindingJobs=await editedJobs();
  assert.equal(rebindingJobs.length,3,'valid future service changes produce only one added technician outbox');
  const serviceJob=rebindingJobs.find(j=>!delivered.find(d=>d.id===j.id));
  assert.equal(serviceJob.recipient,tb);
  await sql("update SHOP.notice_outbox set status='sending',attempt_count=1,next_attempt_at=clock_timestamp()+interval '2 minutes' where id=$1",[serviceJob.id]);
  const serviceDelivery=await rpc('platform_admin_technician_edit_delivery',[t.id,serviceJob.id,1]);
  assert.equal(serviceDelivery.card.changes[0].change,'changed');
  assert.deepEqual(serviceDelivery.card.after[0].items,['Original']);
  assert.equal(await rpc('platform_admin_technician_edit_delivery',[t.id,delivered[0].id,1]),null,'superseded edit cannot disclose old assignment');
  const pending=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+12,'10:00',$3,'')).id id",
   ['BOOK-PENDING-ADMIN-EDIT-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]))[0].id;
  await sql("select SHOP.admin_update_booking_participant_technicians_request($1,(select updated_at from SHOP.bookings where id=$1),$2,$3::jsonb)",
    [pending,owner,JSON.stringify([{position:1,technicianId:b}])]);
  assert.equal((await sql("select id from SHOP.notice_outbox where booking_id=$1 and event_key like 'admin-edit:technician:%'",[pending])).length,0);
  const [acl]=await sql("select has_function_privilege('anon','platform_private.admin_technician_edit_enqueue(regtype,uuid,text,jsonb)','EXECUTE') allowed");
  assert.equal(acl.allowed,false);
  const legacy=crypto.randomUUID(),fixed='00000000-0000-4000-8000-000000000010';
  await sql(`with requested as (select * from SHOP.booking_services where id in ($2,$5)), boot as (
    insert into SHOP.bookings(id,request_id,service_id,member_id,booking_date,start_time,end_time,status,total_duration_minutes,technician_id,party_size)
    select $1,$6,$2,$3,current_date+13,'10:00','10:00'::time+make_interval(mins=>sum(duration_minutes)::int),
      'confirmed',sum(duration_minutes)::int,$4,1 from requested returning id
   )
   insert into SHOP.booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
   select boot.id,x.id,x.title,x.duration_minutes,x.price_amount,1 from boot cross join requested x`,
   [legacy,oldService,memberId,a,fixed,'BOOK-LEGACY-ADMIN-EDIT-'+crypto.randomUUID()]);
  assert.equal((await sql("select count(*)::int n from SHOP.booking_participants where booking_id=$1",[legacy]))[0].n,0);
  assert.equal((await readCard(legacy)).editUnavailableReason,'incomplete');
  await sql("select SHOP.admin_update_booking_items_request($1,(select updated_at from SHOP.bookings where id=$1),$2,$3::jsonb)",
    [legacy,owner,JSON.stringify([{serviceId:newService,quantity:1}])]);
  const legacyJobs=await sql("select recipient from SHOP.notice_outbox where booking_id=$1 and event_key like 'admin-edit:technician:%'",[legacy]);
  assert.deepEqual(legacyJobs,[{recipient:ta}],'legacy single booking uses the actual assigned technician');
  const adminGroup=(await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+14,'10:00',$3,'')).id id",
   ['BOOK-GROUP-ADMIN-EDIT-'+crypto.randomUUID(),memberId,[a,c].map(technicianId=>({technicianId,items:[{serviceId:oldService,quantity:1}]}))]))[0].id;
  await sql("update SHOP.bookings set status='confirmed' where id=$1",[adminGroup]);
  const groupChange=async (first,second)=>sql(
    "select SHOP.admin_update_booking_participant_technicians_request($1,(select updated_at from SHOP.bookings where id=$1),$2,$3::jsonb)",
    [adminGroup,owner,JSON.stringify([first,second].map((technicianId,k)=>({position:k+1,technicianId})))]);
  await groupChange(b,c);
  const [independent]=await sql("select id from SHOP.notice_outbox where booking_id=$1 and recipient=$2 and event_key like 'admin-edit:technician:%'",[adminGroup,tb]);
  await groupChange(b,a);
  await sql("update SHOP.notice_outbox set status='sending',attempt_count=1,next_attempt_at=clock_timestamp()+interval '2 minutes' where id=$1",[independent.id]);
  const untouched=await rpc('platform_admin_technician_edit_delivery',[t.id,independent.id,1]);
  assert.deepEqual(untouched.card.changes.map(x=>x.position),[1],'another participant edit does not erase the valid notification');
  const future=await h.approve(identity('7'),'admin-edit-future-fixture');
  const futureFuncs=await sql(`select count(*)::int hooked from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname=$1 and p.proname in ('admin_update_booking_participant_technicians_request',
     'admin_update_booking_participant_items_request','admin_update_booking_items_request')
     and pg_get_functiondef(p.oid) like '%admin_technician_edit_enqueue%'`,[future.runtime_schema]);
  assert.equal(futureFuncs[0].hooked,3,'future merchant inherits all three hooks');
  const [futureClaim]=await sql("select to_regprocedure(format('%I.claim_booking_notifications_v2(integer)',$1::text)) is not null ready",[future.runtime_schema]);
  assert.equal(futureClaim.ready,true);

  await sql("update platform_private.tenants set features=features||'{"+'"frontdesk":true'+ "}'::jsonb where id=$1", [t.id]);
  await setMode('notify_only');await assert.rejects(call('save',payload),/FRONTDESK_REVIEW_REQUIRED/);

  // Keep the legacy operator coverage above and then install the actual root
  // boundary and latest participant eligibility check on the same real schemas.
  // This older fixture deliberately uses a pre-price V2 booking writer.
  // Install the production gender validators, but not the unrelated V2 wrapper rewrite.
  const gender=source('20261201103000_booking_service_type_gender_and_technician_eligibility.sql');
  await h.db.exec(gender.split('    -- Use the existing V2 entrypoints:')[0]+'  END LOOP; END $gender_booking_schema$;');
  await sql(`update platform_private.business_templates set snapshot=jsonb_set(snapshot,'{functions}',snapshot->'functions' || jsonb_build_array(
    jsonb_build_object('name','validate_group_booking_eligibility','identityArgs','p_participants jsonb',
      'definition',pg_get_functiondef('public.validate_group_booking_eligibility(jsonb)'::regprocedure))))
    where version='business-v1-20261019'`);
  await h.db.exec(source('20261201114500_booking_admin_gender_eligibility_reassignment.sql'));
  await h.db.exec(source('20261205163260_root_merchant_entry_read_only.sql'));
  await h.db.exec(source('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  await h.db.exec(source('20261205164210_root_native_workbench_authority.sql'));
  await h.db.exec(source('20261205164220_root_native_workbench_handoff.sql'));
  const original=()=>sql("select pg_get_functiondef('SHOP.admin_update_booking_participant_technicians_request(uuid,timestamptz,text,jsonb)'::regprocedure) source");
  const beforeRoot=await original();
  await h.db.exec(source('20261215071500_root_native_booking_technician_edit.sql'));
  assert.deepEqual(await original(),beforeRoot,'ordinary administrator authorization and notice hooks are unchanged');
  const key='8'.repeat(64);
  await sql("insert into platform_private.root_native_workbench_sessions(session_hash,actor,tenant_id,surface,issued_at,expires_at) values($1,$2,$3,'admin',now(),now()+interval '2 minutes')",[key,h.root,t.id]);
  const [change]=await sql("select booking_date::text date, to_jsonb(updated_at)#>>'{}' version from SHOP.bookings where id=$1",[pending]);
  const rootList=slug=>rpc('platform_root_native_booking_technicians_list',[slug,key,change.date]);
  const rootEdit=(slug,id,version,technician)=>rpc('platform_root_native_booking_technicians_update',
   [slug,key,id,version,[{position:1,technicianId:technician}]]);
  const editable=await rootList(t.slug);
  assert.deepEqual(editable.bookings.map(x=>[x.bookingId,x.participants]),[[pending,[{position:1,technicianId:b}]]]);
  assert.equal(Object.hasOwn(editable.bookings[0],'phone'),false);
  await assert.rejects(rootList(foreign.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(rootEdit(foreign.slug,pending,change.version,a),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(rootEdit(t.slug,crypto.randomUUID(),change.version,a),/BOOKING_NOT_FOUND/);
  await assert.rejects(rootEdit(t.slug,pending,'2000-01-01T00:00:00Z',a),/BOOKING_CONFLICT/);
  await assert.rejects(rootEdit(t.slug,pending,change.version,crypto.randomUUID()),/BOOKING_TECHNICIAN_NOT_FOUND/);
  assert.deepEqual((await rootList(t.slug)).bookings,editable.bookings,'denials do not modify the original assignment');
  assert.equal((await rootEdit(t.slug,pending,change.version,a)).bookingId,pending);
  assert.deepEqual((await rootList(t.slug)).bookings[0].participants,[{position:1,technicianId:a}]);
  assert.deepEqual(await sql("select actor_line_user_id from SHOP.booking_audit_events where target_id=$1 and action='BOOKING_PARTICIPANT_TECHNICIANS_UPDATED' and actor_line_user_id=$2",[pending,h.root]),[{actor_line_user_id:h.root}]);
  await assert.rejects(rootEdit(t.slug,pending,change.version,b),/BOOKING_CONFLICT/);
  const [cancellation]=await sql("update SHOP.bookings set cancellation_requested_at=now(),cancellation_source_status='pending',cancellation_requested_by=$2 where id=$1 returning to_jsonb(updated_at)#>>'{}' version",[pending,member]);
  assert.deepEqual((await rootList(t.slug)).bookings,[]);
  await assert.rejects(rootEdit(t.slug,pending,cancellation.version,b),/BOOKING_CANCELLATION_PENDING/);
  assert.deepEqual(await sql("select technician_id from SHOP.booking_participants where booking_id=$1",[pending]),[{technician_id:a}]);
  assert.equal((await sql("select has_function_privilege('service_role','SHOP.root_booking_tech_command(uuid,timestamptz,text,jsonb)','execute') service"))[0].service,false);
  assert.equal((await sql("select has_function_privilege('authenticated','public.platform_root_native_booking_technicians_update(text,text,uuid,timestamptz,jsonb)','execute') member"))[0].member,false);
  // A root workbench does not create a store operator. Confirmed future
  // changes must still enqueue the exact old/new technician notifications.
  assert.deepEqual(await sql("select id from SHOP.admins where line_user_id=$1",[h.root]),[]);
  const [{id:rootConfirmed}]=await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+15,'10:00',$3,'')).id id",
   ['BOOK-ROOT-CONFIRMED-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]);
  const [rootVersion]=await sql("update SHOP.bookings set status='confirmed' where id=$1 returning to_jsonb(updated_at)#>>'{}' version",[rootConfirmed]);
  assert.equal((await rootEdit(t.slug,rootConfirmed,rootVersion.version,c)).bookingId,rootConfirmed);
  const rootNotices=()=>sql("select recipient from SHOP.notice_outbox where booking_id=$1 and channel='technician' and event_key like 'admin-edit:technician:%' order by recipient",[rootConfirmed]);
  assert.deepEqual(await rootNotices(),[{recipient:ta},{recipient:tc}],'root edit keeps old/new technician notification parity');
  await assert.rejects(rootEdit(t.slug,rootConfirmed,rootVersion.version,c),/BOOKING_CONFLICT/);
  assert.deepEqual(await rootNotices(),[{recipient:ta},{recipient:tc}]);
  assert.deepEqual(await sql("select actor_line_user_id from SHOP.booking_audit_events where target_id=$1 and action='ADMIN_TECHNICIAN_BOOKING_EDITED'",[rootConfirmed]),[{actor_line_user_id:h.root}]);
  const [currentVersion]=await sql("select to_jsonb(updated_at)#>>'{}' version from SHOP.bookings where id=$1",[rootConfirmed]);
  assert.equal((await rootEdit(t.slug,rootConfirmed,currentVersion.version,c)).bookingId,rootConfirmed);
  assert.deepEqual(await rootNotices(),[{recipient:ta},{recipient:tc}],'unchanged reassignment does not enqueue');
  await sql("select SHOP.admin_update_booking_participant_technicians_request($1,(select updated_at from SHOP.bookings where id=$1),$2,$3::jsonb)",
   [rootConfirmed,owner,JSON.stringify([{position:1,technicianId:b}])]);
  assert.deepEqual(await rootNotices(),[{recipient:ta},{recipient:tb},{recipient:tc},{recipient:tc}],'ordinary edits still use the shared notice rules');
  assert.deepEqual(await sql("select has_function_privilege('service_role','platform_private.enqueue_authorized_admin_technician_edit(text,uuid,uuid,text,jsonb)','execute') allowed"),[{allowed:false}]);
  // New service editor shares the original price, schedule, benefit checks,
  // and notification transaction without granting root a store operator role.
  const serviceList=(slug,date)=>rpc('platform_root_native_booking_service_items_list',[slug,key,date]);
  const serviceEdit=(slug,id,version,serviceId)=>rpc('platform_root_native_booking_service_items_update',
   [slug,key,id,version,[{position:1,items:[{serviceId,quantity:1}]}]]);
  await h.db.exec(source('20261215072500_root_native_booking_service_items.sql'));
  const [{date:serviceDate,version:serviceVersion,start:serviceStart}]=await sql("select booking_date::text date, to_jsonb(updated_at)#>>'{}' version, start_time::text start from SHOP.bookings where id=$1",[rootConfirmed]);
  await h.db.exec(source('20261215220000_root_native_booking_edit_list.sql'));
  const editList=(slug,date)=>rpc('platform_root_native_booking_edit_list',[slug,key,date]);
  const editProjection=await editList(t.slug,serviceDate);
  const editRow=editProjection.bookings.find(x=>x.bookingId===rootConfirmed);
  assert.equal(editRow.status,'confirmed');
  assert.equal(editRow.bookingDate,serviceDate);
  assert.equal(editRow.updatedAt,serviceVersion);
  assert.deepEqual(editRow.editCapabilities,{technician:true,items:true});
  assert.equal(Object.hasOwn(editRow,'contactPhone'),false);
  assert.deepEqual(editProjection.groups[rootConfirmed].participants.map(p=>[p.position,p.technicianId,p.items[0].serviceId]),[[1,b,oldService]]);
  assert.deepEqual((await editList(t.slug,change.date)).bookings,[],'cancellation-pending bookings are excluded from the edit list');
  await assert.rejects(editList(foreign.slug,serviceDate),/WORKBENCH_SESSION_INVALID/);
  assert.equal((await sql("select has_function_privilege('authenticated','public.platform_root_native_booking_edit_list(text,text,date)','execute') allowed"))[0].allowed,false);
  const serviceProjection=await serviceList(t.slug,serviceDate);
  const serviceRow=serviceProjection.bookings.find(x=>x.bookingId===rootConfirmed);
  assert.deepEqual(serviceRow.items,[{serviceId:oldService,quantity:1}]);
  assert.equal(Object.hasOwn(serviceRow,'phone'),false);
  assert.equal(serviceProjection.services.some(row=>row.serviceId===newService),true);
  await assert.rejects(serviceEdit(foreign.slug,rootConfirmed,serviceVersion,newService),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(serviceEdit(t.slug,rootConfirmed,'2000-01-01T00:00:00Z',newService),/BOOKING_CONFLICT/);
  await assert.rejects(serviceEdit(t.slug,rootConfirmed,serviceVersion,crypto.randomUUID()),/BOOKING_SERVICE_NOT_FOUND/);
  await assert.rejects(serviceEdit(t.slug,pending,cancellation.version,newService),/BOOKING_CANCELLATION_PENDING/);
  assert.deepEqual((await serviceList(t.slug,serviceDate)).bookings,serviceProjection.bookings);
  const savedService=await serviceEdit(t.slug,rootConfirmed,serviceVersion,newService);
  assert.equal(savedService.bookingId,rootConfirmed);
  assert.notEqual(savedService.endTime,serviceRow.endTime,'service duration updates the end time but not the original start');
  await assert.rejects(serviceEdit(t.slug,rootConfirmed,serviceVersion,oldService),/BOOKING_CONFLICT/);
  assert.deepEqual(await sql("select start_time::text start, booking_date::text date, technician_id from SHOP.bookings where id=$1",[rootConfirmed]),
   [{start:serviceStart,date:serviceDate,technician_id:b}]);
  assert.deepEqual(await sql("select service_id,unit_price_amount price from SHOP.booking_participant_items where participant_id=(select id from SHOP.booking_participants where booking_id=$1)",[rootConfirmed]),[{service_id:newService,price:799}]);
  assert.deepEqual(await rootNotices(),[{recipient:ta},{recipient:tb},{recipient:tb},{recipient:tc},{recipient:tc}],'service edits notify only the currently assigned technician');
  assert.equal((await sql("select has_function_privilege('service_role','SHOP.root_booking_service_items_command(uuid,timestamptz,text,jsonb)','execute') service"))[0].service,false);
  assert.equal((await sql("select has_function_privilege('authenticated','public.platform_root_native_booking_service_items_update(text,text,uuid,timestamptz,jsonb)','execute') member"))[0].member,false);
  await sql("update platform_private.root_native_workbench_sessions set expires_at=now()-interval '1 second' where session_hash=$1",[key]);
  await assert.rejects(rootList(t.slug),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(serviceList(t.slug,serviceDate),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(editList(t.slug,serviceDate),/WORKBENCH_SESSION_INVALID/);
  const afterRoot=await h.approve(identity('6'),'root-edit-future-fixture');
  assert.equal((await sql("select to_regprocedure(format('%I.root_booking_tech_command(uuid,timestamptz,text,jsonb)',$1::text)) is not null installed",[afterRoot.runtime_schema]))[0].installed,true);
  assert.equal((await sql("select to_regprocedure(format('%I.root_booking_service_items_command(uuid,timestamptz,text,jsonb)',$1::text)) is not null installed",[afterRoot.runtime_schema]))[0].installed,true);

  // AC505-085..087: exercise current ordinary frontdesk edit RPC with its
  // verified approved operator and actual provider-independent shared core.
  // Earlier shared wrapper tests in this fixture use isolated routing
  // substitutes; this block does not claim to test live shared authentication.
  await setMode('review');
  const [{id:exclusiveBooking}]=await sql("select (SHOP.create_group_booking_request_v2($1,$2,current_date+17,'10:00',$3,'')).id id",
   ['BOOK-505-EDIT-'+crypto.randomUUID(),memberId,[{technicianId:a,items:[{serviceId:oldService,quantity:1}]}]]);
  await sql("update SHOP.bookings set roster_civil_date=true where id=$1",[exclusiveBooking]);
  await sql("update SHOP.booking_participants set gender='male' where booking_id=$1",[exclusiveBooking]);
  await sql("update SHOP.booking_technicians set gender='male' where id in ($1,$2,$3)",[a,b,c]);
  await sql("update platform_private.technician_schedules set work_start_time=case when technician_id=$2 then '08:00'::time else '18:00'::time end,work_end_time=case when technician_id=$2 then '12:00'::time else '22:00'::time end where tenant_id=$1",[t.id,a]);
  await h.db.exec(source('20261226031000_booking_activity_exclusive_settings.sql'));
  await sql('update SHOP.booking_settings set primary_technician_ids=array[$1,$2]::uuid[] where id=1',[a,b]);
  // This fixture predates the shared phone writer. Install its private
  // prerequisites as complete statements, without unrelated provisioning
  // or public APIs. Always execute the entire #505 migration unchanged.
  const beforeInstaller=async(name,installer)=>{
   const script=source(name);
   const boundary='create function platform_private.'+installer+'(';
   const cut=script.indexOf(boundary);
   assert.ok(cut>0&&cut===script.lastIndexOf(boundary),'unexpected installer boundary: '+name);
   await h.db.exec(script.slice(0,cut));
  };
  if(!(await sql("select to_regprocedure('platform_private.booking_roster_replace_once(text,text,text)') is not null ready"))[0].ready)
   await beforeInstaller('20261204204600_booking_roster_internal_base_writers.sql','install_booking_roster_internal_base_writers');
  await beforeInstaller('20261211224909_admin_roster_phone_registration.sql','install_admin_roster_registration');
  const native=source('20261220123000_root_native_phone_registration.sql');
  const end='END $roster$;';
  const stop=native.indexOf(end);
  assert.ok(stop>0&&stop===native.lastIndexOf(end),'expected a single native roster installation');
  await h.db.exec(native.slice(0,stop+end.length));
  const merchant='platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)';
  const core='platform_private.phone_registration_roster_core(uuid,text,text,date,time,text,text,text,jsonb,text,boolean)';
  const definition=async signature=>(await sql('select pg_get_functiondef($1::regprocedure) body',[signature]))[0].body;
  const wrapper=await definition(merchant);
  assert.match(wrapper,/phone_registration_roster_core\(/);
  await h.db.exec(source('20261226040800_booking_activity_exclusive_admin_phone.sql'));
  assert.equal(await definition(merchant),wrapper,'frontdesk upgrade preserves the merchant wrapper');
  assert.equal((await definition(core)).split('booking_activity_exclusive_admin_selected(').length,2);
  // Run the exact frontdesk product migration; preserve all previous assertions.
  await h.db.exec(source('20261226041100_booking_activity_exclusive_frontdesk_edits.sql'));
  const multiOptions=await call('options',{bookingId:exclusiveBooking});
  const multiDraft={bookingId:exclusiveBooking,expectedUpdatedAt:multiOptions.updatedAt,participants:[
   {position:1,sourcePosition:1,technicianId:b,items:[{serviceId:oldService,quantity:1}]}
  ]};
  await tests.test('AC505-085 same merchant options preserve ordered active exclusive set',async()=>{
   assert.deepEqual(multiOptions.primaryTechnicianIds,[a,b]);
   assert.equal(multiOptions.primaryRequired,true);
   assert.deepEqual((await adoptedEdit('options',{bookingId:exclusiveBooking})).primaryTechnicianIds,[a,b],'isolated adopted wrapper invokes the same multi-option core');
   await assert.rejects(call('options',{bookingId:exclusiveBooking},foreign.id),/FRONTDESK_/);
  });
  await tests.test('AC505-086 selected alternate evening starts use its real shift, not first designation morning',async()=>{
   const slots=(await call('slots',multiDraft)).slots;
   assert.ok(slots.some(x=>x.startTime==='18:00'&&x.available));
   assert.equal(slots.some(x=>x.startTime==='10:00'&&x.available),false);
   assert.deepEqual((await adoptedEdit('slots',multiDraft)).slots,slots,'isolated adopted wrapper uses the same actual slot core');
  });
  await tests.test('AC505-087 normal frontdesk save keeps actual selected alternate in header, participant and allocation',async()=>{
   const request={...multiDraft,startTime:'18:00',requestId:crypto.randomUUID()};
   await call('save',request);
   const rows=await sql(`select b.technician_id header,p.technician_id selected,r.technician_id allocated
    from SHOP.bookings b join SHOP.booking_participants p on p.booking_id=b.id
    join SHOP.booking_participant_reservations r on r.participant_id=p.id and r.is_active
    where b.id=$1`,[exclusiveBooking]);
   assert.deepEqual(rows,[{header:b,selected:b,allocated:b}]);
   assert.equal((await call('save',request)).alreadyApplied,true);
  });
  await tests.test('AC505-088 manual desk group may retain nonexclusive first person with actual exclusive second',async()=>{
   const current=await call('options',{bookingId:exclusiveBooking});
   const group={bookingId:exclusiveBooking,expectedUpdatedAt:current.updatedAt,participants:[
    {position:1,technicianId:c,items:[{serviceId:oldService,quantity:1}]},
    {position:2,gender:'male',technicianId:b,items:[{serviceId:oldService,quantity:1}]}
   ]};
   assert.ok((await call('slots',group)).slots.some(x=>x.startTime==='18:00'&&x.available));
   await call('save',{...group,startTime:'18:00',requestId:crypto.randomUUID()});
   const rows=await sql(`select p.position,b.technician_id header,p.technician_id selected,r.technician_id allocated
    from SHOP.bookings b join SHOP.booking_participants p on p.booking_id=b.id
    join SHOP.booking_participant_reservations r on r.participant_id=p.id and r.is_active
    where b.id=$1 order by p.position`,[exclusiveBooking]);
   assert.deepEqual(rows,[{position:1,header:b,selected:c,allocated:c},{position:2,header:b,selected:b,allocated:b}]);
   const kept=await call('options',{bookingId:exclusiveBooking});
   const missing={bookingId:exclusiveBooking,expectedUpdatedAt:kept.updatedAt,participants:[
    {position:1,sourcePosition:1,technicianId:c,items:[{serviceId:oldService,quantity:1}]}
   ]};
   assert.equal((await call('slots',missing)).slots.some(x=>x.available),false,'removing the last actual designation cannot make ordinary C eligible');
  });

  await tests.test('AC505-091 original booked-only vacation candidate boundary excludes every configured exclusive technician',async()=>{
   // Use the exact existing candidate+name functions. Ordinary administrator
   // and both desk rejection routes use this same server-side boundary.
   // The selected booking is a synthetic real persisted C+B group above.
   await h.db.exec(source('20261124162000_frontdesk_booking_only_vacation_candidates.sql').split('-- The previously exposed full merchant roster')[0]);
   await h.db.exec(source('20261226041300_booking_activity_exclusive_vacation_candidates.sql'));
   const [{candidates}]=await sql('select platform_private.frontdesk_booked_vacation_candidates($1,$2) candidates',[s,exclusiveBooking]);
   assert.deepEqual(candidates,[{id:c,name:'Tech C'}]);
   assert.deepEqual((await sql('select platform_private.frontdesk_booked_vacation_names($1,$2,$3) names',[s,exclusiveBooking,JSON.stringify([b])]))[0].names,[]);
   assert.deepEqual((await sql('select platform_private.frontdesk_booked_vacation_names($1,$2,$3) names',[s,exclusiveBooking,JSON.stringify([c])]))[0].names,['Tech C']);
   assert.deepEqual((await sql('select platform_private.frontdesk_booked_vacation_candidates($1,$2) candidates',[foreign.runtime_schema,exclusiveBooking]))[0].candidates,[]);
   // Unrelated booked B remains eligible when it is no longer designated,
   // and the old empty configuration still returns only actual assignments.
   for(const ids of [[a],[]]){
    await sql('update SHOP.booking_settings set primary_technician_ids=$1::uuid[] where id=1',['{'+ids.join(',')+'}']);
    const [{candidates:legacy}]=await sql('select platform_private.frontdesk_booked_vacation_candidates($1,$2) candidates',[s,exclusiveBooking]);
    assert.deepEqual(legacy.map(x=>x.id),[c,b]);
   }
  });


 }finally{await h.db.close();}
});
