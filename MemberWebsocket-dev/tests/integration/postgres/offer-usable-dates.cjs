const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const template=require('../fixtures/business-template.cjs');
const read=name=>fs.readFileSync(path.join(__dirname,'../../../supabase/migrations',name+'.sql'),'utf8');
const migration='20261229152140_offer_usable_dates';
const tenant=crypto.randomUUID(), second=crypto.randomUUID(), tech=crypto.randomUUID(), alternate=crypto.randomUUID();
const schema=id=>'business_'+id.replaceAll('-','');
const s=schema(tenant);
const selected=['2096-02-29','2096-03-01'];
const event={title:'Activity',startsOn:'2096-02-28',endsOn:'2096-03-08',itemType:'event',description:'',status:'draft',linkLabel:'',linkUrl:''};
const rules={allowedTierKeys:['general'],visibilityPolicy:'eligible_only',requiredServiceIds:[],requiredServiceGroups:[],
 requiredServiceMatchMode:'any',minBookingAmountMode:'none',minBookingAmount:0,minBookingServiceIds:[],minBookingPartySize:0,maxBookingPartySize:0};

async function provision(db,name){
 if(name!=='public')await db.exec('create schema '+name);
 for(const target of ['event_tickets','calendar_items']){
  const cols=template.tables.find(table=>table.name===target).columns.map(c=>c.name+' '+c.type);
  await db.exec(`create table ${name}.${target}(${cols.join(',')},
    visibility_policy text,required_service_groups jsonb,min_booking_amount_mode text,min_booking_amount integer,
    min_booking_service_ids uuid[],min_booking_party_size smallint,max_booking_party_size smallint,
    ${target==='event_tickets'?'validity_mode text,validity_days integer':'required_service_ids uuid[],required_service_match_mode text'});
   alter table ${name}.${target} alter column updated_at set default now(),alter column id set default gen_random_uuid();`);
 }
 await db.exec(`
  create table ${name}.booking_settings(id int,primary_technician_ids uuid[]);
  insert into ${name}.booking_settings values(1,'{}');
  create table ${name}.booking_technicians(id uuid,name text,is_active bool,removed_at timestamptz);
  create table ${name}.booking_services(id uuid,title text,service_type text,is_active boolean,created_at timestamptz,deleted_at timestamptz);
  create table ${name}.realtime_events(scope text,event_type text);
  create function ${name}.new_public_id(text) returns text language sql as $$select $1||gen_random_uuid()::text$$;
  create function ${name}.ticket_service_groups_valid(jsonb) returns boolean language sql as $$select $1='[]'::jsonb$$;
  create function ${name}.event_ticket_claim_counts(uuid[]) returns table(event_ticket_id uuid,claimed_count int) language sql as $$select null::uuid,0 where false$$;
  create function ${name}.event_ticket_used_counts(uuid[]) returns table(event_ticket_id uuid,used_count int) language sql as $$select null::uuid,0 where false$$;
 `);
 const batch=read('20261127180000_event_and_activity_booking_usage_rules').split('CREATE OR REPLACE FUNCTION public.apply_calendar_batch')[1].split('CREATE OR REPLACE FUNCTION')[0];
 const bonus=read('20260910_add_grant_notification_schedule_calendar_bonus').split('create or replace function public.save_calendar_item_with_bonus')[1].split('create or replace function public.grant_member_benefits')[0];
 await db.exec(('CREATE FUNCTION public.apply_calendar_batch'+batch+'create function public.save_calendar_item_with_bonus'+bonus)
   .replaceAll('public.',name+'.').replaceAll("'public'","'"+name+"'"));
}

async function setup(db){
 // Only the surrounding root session and ticket presentation helpers are doubles.
 // Run the real bulk, bonus, root read/save, idempotency and leave functions.
 await db.exec(`
  create schema platform_private;
  create table platform_private.tenants(id uuid primary key,runtime_schema text unique,slug text,status text default 'active',
   features jsonb default '{"events":true,"calendar":true,"booking":true}',entitlements jsonb default '{}',expires_at timestamptz,owner_line_user_id text default 'owner');
  create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
  insert into platform_private.admin_qualifications values('owner','approved');
  create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed bool);
  create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz,source text);
  create table platform_private.requests(request_id uuid primary key,actor text,operation text,payload_hash text,result jsonb);
  create table platform_private.audit_events(actor text,tenant_id uuid,action text,detail jsonb);
  create function platform_private.booking_price_authority_lock() returns void language plpgsql as $$begin end$$;
  create function platform_private.activity_ticket_type_enabled(text,text) returns boolean language sql as $$select true$$;
  create function platform_private.normalize_root_ticket_definition(jsonb,boolean) returns jsonb language sql as $$select $1$$;
  create function platform_private.require_root_merchant_settings_target(text,text,timestamptz) returns platform_private.tenants language sql as
    $$select * from platform_private.tenants where slug=$2 and $1='root'$$;
  create function public.platform_root_merchant_workbench_session(text,text,text) returns jsonb language sql as
    $$select jsonb_build_object('tenantId',id,'actor','root','issuedAt',now()) from platform_private.tenants where slug=$1 and $3='fixture'$$;
  create function platform_private.lock_root_native_workbench_session_target(text,text,text,uuid,text) returns jsonb language sql as
    $$select public.platform_root_merchant_workbench_session($1,$2,$3)$$;
 `);
 await provision(db,'public');
 await provision(db,s);
 await db.query("insert into platform_private.tenants(id,runtime_schema,slug)values($1,$2,'shop')",[tenant,s]);
 await db.exec(read('20261204204600_booking_roster_internal_base_writers').split('create function platform_private.install_')[0]);
 await db.exec(read('20261226041500_booking_activity_exclusive_leave_calendar').split('DO $native$')[0]);
 for(const file of [
  '20261205164150_root_merchant_event_tickets',
  '20261205164160_root_merchant_member_activities',
  '20261205164260_root_native_admin_offers',
  '20261205164526_root_preconfigure_new_event_tickets',
  '20261205164527_root_preconfigure_member_activities',
 ])await db.exec(read(file));
 // The remaining section patches only the unrelated fixed-ticket RPC.
 await db.exec(read('20261205164531_root_defer_calendar_integration').split("NOTIFY pgrst,")[0]);
 await db.exec(`insert into ${s}.calendar_items(calendar_item_id,item_type,starts_on) values('old','event','2096-02-29')`);
}

test('AC449 PG17: original offer dates stay scoped and atomic through activation and rollback',async t=>{
 const {db}=await database();
 try{
  await setup(db);
  const list=async(name=s)=>(await db.query('select calendar_item_id,usable_dates,updated_at from '+name+'.calendar_items order by calendar_item_id')).rows;
  const batch=async(item,expected='',name=s)=>db.query('select '+name+'.apply_calendar_batch($1,$2)', ['admin',[{action:'save',calendarItem:item,expectedUpdatedAt:expected}]]);
  const root=async(action,args={},session='fixture')=>(await db.query("select public.platform_root_native_admin_offers('shop',$1,$2,$3) v",[session,action,args])).rows[0].v;
  await db.exec(read(migration));
  await db.query('select platform_private.install_offer_usable_dates($1)',[s]);
  await t.test('closed gate keeps every old row and blocks writes even by direct service clients',async()=>{
   assert.equal((await list())[0].usable_dates,null);
   await assert.rejects(batch({...event,usableDates:selected}),/PLATFORM_FEATURE_DISABLED/);
   await assert.rejects(db.query("insert into public.event_tickets(ticket_type,starts_on,usable_dates)values('coupon','2096-01-01',$1)",[selected]),/PLATFORM_FEATURE_DISABLED/);
   const old=(await list())[0];
   await batch({...event,calendarItemId:'old',title:'Legacy'},old.updated_at);
   assert.equal((await list())[0].usable_dates,null);
   await batch(event,'','public');
   assert.equal((await list('public'))[0].usable_dates,null);
   for(const role of ['anon','authenticated','service_role']){
    assert.equal((await db.query("select has_function_privilege($1,'platform_private.install_offer_usable_dates(text)','execute') allowed",[role])).rows[0].allowed,false);
   }
   await assert.rejects(db.exec("select platform_private.install_offer_usable_dates('other')"),/PLATFORM_INVALID_BUSINESS_SCHEMA/);
  });
  const activate=()=>db.exec(read('20261229152150_enable_offer_usable_dates'));
  await activate();
  await t.test('AC449-01 bulk save and bonus wrapper round-trip. Omission keeps dates and explicit null removes them',async()=>{
   await batch({...event,usableDates:selected});
   assert.deepEqual((await db.query("select to_jsonb(c)->'usable_dates' d from "+s+".calendar_items c where title='Activity'")).rows[0].d,selected);
   const row=(await list()).find(x=>x.calendar_item_id!=='old');
   const update={...event,calendarItemId:row.calendar_item_id};
   await batch(update,row.updated_at);
   await assert.rejects(batch({...update,usableDates:null},row.updated_at),/CONFLICT/);
   await assert.rejects(batch({...update,usableDates:null}),/CONFLICT/);
   await assert.rejects(batch({...update,endsOn:''}),/PLATFORM_INVALID_INPUT/);
   const after=(await list()).find(x=>x.calendar_item_id===row.calendar_item_id);
   assert.deepEqual(after.usable_dates,selected);
   await batch({...update,usableDates:null},after.updated_at);
   assert.equal((await list()).find(x=>x.calendar_item_id===row.calendar_item_id).usable_dates,null);
   const bonus={...event,endsOn:'',usableDates:[event.startsOn],bonusPointsEnabled:true,bonusPoints:3};
   await db.query('select '+s+'.save_calendar_item_with_bonus($1,$2,$3)',['admin',bonus,'']);
   assert.deepEqual((await db.query('select usable_dates from '+s+'.calendar_items where bonus_points_enabled')).rows[0].usable_dates,[event.startsOn]);
  });
  await t.test('AC449-02 invalid days, derived records and unrelated types are never stored',async()=>{
   const before=await list();
   for(const value of [[],[null],{},'2096-03-01',[false],['0010-02-01'],['2096-02-30'],['2096-3-01'],['2096-03-09'],['2096-02-27'],selected.toReversed(),[...selected,selected[1]]]){
    await assert.rejects(batch({...event,usableDates:value}),/PLATFORM_INVALID_INPUT/);
   }
   for(const extra of [{itemType:'holiday'},{linkUrl:'https://example.invalid/event/?source=event-ticket-calendar&eventTicketId=EVT'},{endsOn:''}]){
    await assert.rejects(batch({...event,...extra,usableDates:selected}),/PLATFORM_INVALID_INPUT/);
   }
   await assert.rejects(db.query(`insert into ${s}.calendar_items(item_type,source_event_ticket_id,starts_on,usable_dates)values('event',gen_random_uuid(),'2096-02-29',$1)`,[[selected[0]]]),/PLATFORM_INVALID_INPUT/);
   for(const type of ['membership_join','referral']){
    await assert.rejects(db.query('insert into '+s+'.event_tickets(ticket_type,starts_on,usable_dates)values($1,$2,$3)',[type,event.startsOn,selected]),/PLATFORM_INVALID_INPUT/);
   }
   await assert.rejects(db.query('select '+s+'.apply_calendar_batch($1,$2)',['admin',[event,{...event,usableDates:[]}]]),/PLATFORM_INVALID_INPUT/);
   assert.deepEqual(await list(),before);
  });
  await t.test('old mirror links, generated tickets and original role permissions remain protected',async()=>{
   await db.exec(`insert into ${s}.calendar_items(calendar_item_id,item_type,link_url,starts_on)
      values('legacyMirror','event','https://example.invalid/event/?source=event-ticket-calendar&eventTicketId=EVT','2096-02-29')`);
   const mirror=(await list()).find(x=>x.calendar_item_id==='legacyMirror');
   await assert.rejects(batch({...event,calendarItemId:'legacyMirror',usableDates:selected},mirror.updated_at),/PLATFORM_INVALID_INPUT/);
   for(const key of ['fixed_ticket_template_id','referral_source_event_ticket_id']){
    await assert.rejects(db.query(`insert into ${s}.event_tickets(ticket_type,${key},starts_on,usable_dates)
     values('coupon',gen_random_uuid(),'2096-02-29',$1)`,[selected]),/PLATFORM_INVALID_INPUT/);
   }
   for(const role of ['anon','authenticated']){
    for(const sig of ['public.platform_root_native_admin_offers(text,text,text,jsonb)','public.save_calendar_item_with_bonus(text,jsonb,text)']){
     assert.equal((await db.query("select has_function_privilege($1,$2,'execute') allowed",[role,sig])).rows[0].allowed,false);
    }
   }
  });
  await t.test('AC449-03 root editor saves, reads, retries, checks versions and never mixes ticket and calendar selections',async()=>{
   const ticket={definition:{title:'Ticket',ticketType:'lottery',description:'',usageMethod:'',usageInstructions:'',status:'draft',prizes:[],requiresLocation:false,redemptionLocations:[]},
    startsOn:event.startsOn,endsOn:'',validityMode:'fixed',validityDays:null,quota:0,rules,usableDates:selected};
   const args=offer=>({offer,requestId:crypto.randomUUID(),payloadHash:'a'.repeat(64)});
   const req=args(ticket);
   const save='admin.event-tickets.save',read='admin.event-tickets.list';
   await assert.rejects(root(save,req,'invalid'),/query returned no rows/);
   await assert.rejects(root(save,{...req,draftOnly:true}),/PLATFORM_FEATURE_DISABLED/);
   const r=await root(save,req);
   for(const field of ['fixed_ticket_template_id','referral_source_event_ticket_id'])assert.equal(r.offers[0][field],null);
   assert.deepEqual(r.offers[0].usable_dates,selected);
   assert.equal((await root(save,req)).savedId,r.savedId);
   assert.equal((await root(read)).offers.length,1);
   const change={...args({...ticket,usableDates:['2097-01-01']}),id:r.savedId,expectedUpdatedAt:r.offers[0].updated_at};
   await root(save,change);
   await assert.rejects(root(save,{...change,...args(ticket)}),/PLATFORM_CONFLICT/);
   const {itemType,...activity}=event;
   const x=await root('admin.calendar-items.save',args({...activity,rules,usableDates:selected}));
   assert.equal(x.offers[0].source_event_ticket_id,null);
   assert.deepEqual(x.offers[0].usable_dates,selected);
   assert.deepEqual((await root('admin.calendar-items.list')).offers.find(i=>i.calendar_item_id===x.savedId).usable_dates,selected);
   assert.deepEqual((await root(read)).offers[0].usable_dates,['2097-01-01']);
   assert.deepEqual((await list('public')).map(i=>i.usable_dates),[null]);
  });
  await t.test('AC449-LIVE-03 disabling only date writes keeps saved dates and permits unrelated edits',async()=>{
   await db.exec("create or replace function platform_private.offer_usable_dates_enabled() returns boolean language sql stable set search_path='' as $$select false$$");
   try{
    await db.query("update "+s+".event_tickets set title='Kept'");
    const rows=async()=>(await root('admin.event-tickets.list')).offers;
    assert.deepEqual((await rows())[0].usable_dates,['2097-01-01']);
    await assert.rejects(db.query("update "+s+".event_tickets set usable_dates=null"),/PLATFORM_FEATURE_DISABLED/);
    await assert.rejects(db.query("update "+s+".event_tickets set usable_dates=$1",[selected]),/PLATFORM_FEATURE_DISABLED/);
    await assert.rejects(db.query("update "+s+".event_tickets set ends_on='2096-03-01'"),/PLATFORM_INVALID_INPUT/);
    assert.deepEqual((await rows())[0].usable_dates,['2097-01-01']);
   }finally{await activate();}
  });
  await t.test('AC449-LIVE-07 revoked booking, technician or offer permissions block additions and clearing saved days',async()=>{
   const enabled={events:true,calendar:true,booking:true,technician:true};
   const features=value=>db.query("update platform_private.tenants set features=$1 where id=$2",[value,tenant]);
   try{
    for(const flag of ['events','technician','booking']){
      await features({...enabled,[flag]:false});
      for(const dates of [null,selected])await assert.rejects(db.query('update '+s+'.event_tickets set usable_dates=$1',[dates]),/PLATFORM_FEATURE_DISABLED/);
    }
    await features({...enabled,calendar:false});
    await assert.rejects(batch({...event,usableDates:selected}),/PLATFORM_FEATURE_DISABLED/);
    await assert.rejects(db.query('update '+s+'.calendar_items set usable_dates=null where usable_dates is not null'),/PLATFORM_FEATURE_DISABLED/);
   }finally{await features(enabled);}
  });
  await t.test('AC449-04 future tenant, all designated off, late leave and annual windows',async()=>{
   const other=schema(second);
   await provision(db,other);
   await db.query("insert into platform_private.tenants(id,runtime_schema,slug)values($1,$2,'other')",[second,other]);
   for(const name of [s,other])await db.exec(`update ${name}.booking_settings set primary_technician_ids=array['${tech}','${alternate}']::uuid[];
     insert into ${name}.booking_technicians values('${tech}','A',true,null),('${alternate}','B',true,null)`);
   const leave=id=>db.query("insert into platform_private.technician_vacations values($1,$2,'2096-02-29','2096-03-01',null,'admin')",[tenant,id]);
   await leave(tech);
   await batch({...event,title:'late',usableDates:[selected[0]]});
   await leave(alternate);
   await assert.rejects(batch({...event,usableDates:selected}),/PLATFORM_INVALID_INPUT/);
   const item=(await db.query(`select * from ${s}.calendar_items where title='late'`)).rows[0];
   const update={...event,calendarItemId:item.calendar_item_id};
   await assert.rejects(batch({...update,usableDates:selected},item.updated_at),/PLATFORM_INVALID_INPUT/);
   await batch({...update,usableDates:[selected[0],'2096-03-02']},item.updated_at);
   const insert='insert into '+s+'.event_tickets(ticket_type,starts_on,usable_dates)values($1,$2,$3)';
   await assert.rejects(db.query(insert,['coupon','2094-01-01',['2094-01-01',...selected]]),/PLATFORM_INVALID_INPUT/);
   await db.query(insert,['coupon','2094-01-01',['2094-01-01','2097-03-01']]);
   await db.query(insert,['coupon',null,['2097-01-01']]);
   await batch({...event,usableDates:selected},'',other);
   assert.deepEqual((await list(other))[0].usable_dates,selected);
   await db.exec(`update platform_private.tenants set status='suspended' where id='${second}'`);
   await assert.rejects(batch({...event,usableDates:selected},'',other),/PLATFORM_FEATURE_DISABLED/);
  });
  await t.test('AC449-05 existing root drafts keep their reserved ticket ID and publish without selecting dates',async()=>{
   const draft=offer=>({draftOnly:true,requestId:crypto.randomUUID(),payloadHash:'b'.repeat(64),offer});
   const ticket={definition:{title:'Draft coupon',ticketType:'coupon',description:'',usageMethod:'',usageInstructions:'',status:'draft',prizes:[],requiresLocation:false,redemptionLocations:[]},
    startsOn:event.startsOn,endsOn:'',validityMode:'fixed',validityDays:null,quota:0,rules};
   const {itemType,...payload}=event;
   const activity={...payload,rules,title:'Draft activity'};
   await db.query("update platform_private.tenants set features=$1 where id=$2",[{booking:true,events:false,calendar:false},tenant]);
   for(const [action,offer] of [['admin.event-tickets.save',ticket],['admin.calendar-items.save',activity]]){
    await assert.rejects(root(action,draft({...offer,usableDates:selected})),/PLATFORM_FEATURE_DISABLED/);
   }
   const staged=await root('admin.event-tickets.save',draft(ticket));
   const reserved=staged.offers[0].event_ticket_id;
   assert.match(reserved,/^EVT-[a-f0-9]{32}$/);
   assert.equal((await root('admin.calendar-items.save',draft(activity))).pendingActivation,true);
   const getTicket=async()=>db.query('select event_ticket_id,usable_dates from '+s+'.event_tickets where event_ticket_id=$1',[reserved]);
   assert.equal((await getTicket()).rowCount,0);
   await db.query("update platform_private.tenants set features=$1 where id=$2",[{booking:true,events:true,calendar:true},tenant]);
   assert.deepEqual((await getTicket()).rows,[{event_ticket_id:reserved,usable_dates:null}]);
   const live=await root('admin.calendar-items.list');
   assert.deepEqual(live.offers.filter(x=>x.title===activity.title).map(x=>x.usable_dates),[null]);
  });
 }finally{await db.close();}
});

// The SQL release applies every still-pending file inside a single transaction.
// Start at each possible pending version so no migration depends on a lock
// that only an earlier, already recorded release would have acquired.
const datesPlan=[migration,'20261229152141_offer_use_guard','20261229152142_offer_batch_use_guard'];
async function redemptionDefinitions(db,scope){
 // Only %rowtype declarations are needed to compile the original functions.
 // The two companion PG17 suites execute these RPCs against the full fixture.
 for(const table of ['members','bookings','booking_ticket_usage_requests','event_ticket_claims']){
  await db.exec(`create table ${scope}.${table}(id uuid)`);
 }
 for(const fn of template.functions.filter(f=>f.definition.includes(' LANGUAGE plpgsql')
    && ['count_today_usable_event_tickets','redeem_event_ticket','redeem_member_tickets_for_booking_request'].includes(f.name))){
  await db.exec(fn.definition.replaceAll('public.',scope+'.').replaceAll("'public'","'"+scope+"'"));
 }
}

for(const [start,first] of datesPlan.entries())test('AC449 PG17 provisioning race during release from '+first,async t=>{
 const {migrationSQL}=await import('../../../../scripts/supabase-release.mjs');
 const {createHash}=require('node:crypto');
 const plan=datesPlan.map(name=>({version:name.slice(0,14),filename:name+'.sql',sql:read(name),
  checksum:createHash('sha256').update(read(name)).digest('hex')}));
 const release=n=>migrationSQL({migrations:plan.slice(0,n)},'a'.repeat(40));
 const {db}=await database();
 try{
  await setup(db);
  await db.exec('create table platform_private.super_admins(id int)');
  for(const scope of ['public',s])await redemptionDefinitions(db,scope);
  if(start)await db.exec(release(start));
  const deploy=await db.connect();
  const id=crypto.randomUUID(),scope=schema(id);
  // Release first: match CREATE TRIGGER's mode. Reads and SELECT FOR UPDATE
  // still work. A writer with a short local lock budget must fail cleanly.
  const rowLock='select id from platform_private.tenants where id=$1 for update';
  const shortWait="begin;set local lock_timeout='75ms'";
  await db.exec('begin');
  await db.exec(plan[start].sql);
  await deploy.query(shortWait);
  assert.equal((await deploy.query(rowLock,[tenant])).rowCount,1);
  await assert.rejects(deploy.query('update platform_private.tenants set slug=slug where id=$1',[tenant]),{code:'55P03'});
  await deploy.query('rollback');
  // The stronger precedent would also block readers taking a row lock.
  await db.exec('lock table platform_private.tenants in exclusive mode');
  await deploy.query(shortWait);
  await assert.rejects(deploy.query(rowLock,[tenant]),{code:'55P03'});
  await deploy.query('rollback');
  await db.exec('rollback');
  // Match merchant approval order: INSERT, provisioner transaction lock,
  // runtime creation and UPDATE. Keep this activation invisible to deployment.
  await db.exec('begin');
  await db.query("insert into platform_private.tenants(id,slug) values($1,'activating')",[id]);
  await db.exec("select pg_advisory_xact_lock(hashtextextended('platform:business-provision',0))");
  await provision(db,scope);
  await redemptionDefinitions(db,scope);
  await db.query('update platform_private.tenants set runtime_schema=$1 where id=$2',[scope,id]);

  // Activation first: a timed-out install must roll back without a partial
  // rollout. Retry with the unmodified release wrapper and its normal budget.
  await deploy.query(shortWait);
  await assert.rejects(deploy.query(plan[start].sql),{code:'55P03'});
  await deploy.query('rollback');
  const began=performance.now();
  let finished=false;
  const pending=deploy.query(release(plan.length)).then(()=>null,error=>error).finally(()=>{finished=true;});
  let waiting;
  while(!finished&&!waiting){
   waiting=(await db.query(`select mode,round(extract(epoch from clock_timestamp()-waitstart)*1000,1) ms
     from pg_locks where pid=$1 and relation='platform_private.tenants'::regclass and not granted
       and pg_backend_pid()=any(pg_blocking_pids($1))`,[deploy.processID])).rows[0];
   if(performance.now()-began>5000)break;
   if(!waiting)await new Promise(resolve=>setTimeout(resolve,10));
  }
  const commit=performance.now();
  await db.exec('commit');
  const error=await pending;
  t.diagnostic(`lock wait observed ${waiting?.ms} ms; tenant commit through release completion ${(performance.now()-commit).toFixed(1)} ms`);
  if(error)throw error;
  const inspect=async name=>(await db.query(`select count(*)::int guarded from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where n.nspname=$1
    and p.proname in ('count_today_usable_event_tickets','redeem_event_ticket','redeem_member_tickets_for_booking_request')
    and strpos(p.prosrc,'platform_private.offer_usable_on(')>0`,[name])).rows[0].guarded;
  assert.equal(await inspect(scope),3,'the concurrently activated tenant must have all three guards');
  assert.equal(waiting?.mode,'ShareRowExclusiveLock','release must wait for the tenant writer before enumeration');
  assert.equal((await db.query('select count(*)::int n from deployment_private.schema_releases')).rows[0].n,3);
  const next=crypto.randomUUID();
  await provision(db,schema(next));
  await redemptionDefinitions(db,schema(next));
  await db.query('insert into platform_private.tenants(id,runtime_schema) values($1,$2)',[next,schema(next)]);
  for(const name of ['public',s,schema(next)])assert.equal(await inspect(name),3);
 }finally{await db.close();}
});
