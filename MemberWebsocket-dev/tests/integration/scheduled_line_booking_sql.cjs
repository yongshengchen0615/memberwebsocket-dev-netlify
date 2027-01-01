const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

test('AC-005 TEST scheduling ticket checks ownership, revocation, version, duplicates and canonical rollback',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const tenant=crypto.randomUUID(),shop='business_'+tenant.replaceAll('-',''),destination=crypto.randomUUID();
  const round=crypto.randomUUID(),reader=crypto.randomUUID();
  const evidence={originalIndex:1,replyIndex:2,kind:'batch',phrase:'已登記',
    originalAt:'2026-12-01T10:00',replyAt:'2026-12-01T10:00'};
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
  // External delivery, existing route policy and canonical transaction are fixtures.
  // Actual new functions and privileges are installed verbatim.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema vault; create schema extensions; create schema net; create schema platform_private;
    create view vault.decrypted_secrets as select 'synthetic' as decrypted_secret,'mobilerun_relay_worker_secret' as name;
    create function extensions.hmac(text,text,text) returns bytea language sql as $$select 'fixture'::bytea$$;
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
     returns bigint language sql as $$select 1::bigint$$;
    set search_path=platform_private;
    create table tenants(id uuid,status text,expires_at timestamptz,runtime_schema text);
    create table mobilerun_llm_hourly_policy(singleton boolean,enabled boolean,cycle_until timestamptz);
    create table mobilerun_booking_relay_lanes(tenant_id uuid,enabled boolean,phase text,lease_id uuid,lease_until timestamptz);
    create table mobilerun_route_modes(tenant_id uuid,mode text,epoch uuid);
    create table mobilerun_destination_lists(tenant_id uuid,id uuid);
    create table mobilerun_destination_bindings(id uuid,list_id uuid,active boolean,chat_name text);
    create table mobilerun_contact_grants(tenant_id uuid,destination_id uuid,route_epoch uuid);
    create table mobilerun_desk_settings(tenant_id uuid,batch_limit int);
    create table mobilerun_dispatch_events(tenant_id uuid,booking_id uuid,event_kind text,reply_reference uuid);
    create table mobilerun_booking_relay_jobs(id uuid,tenant_id uuid,booking_id uuid,event_kind text,
     booking_version timestamptz,destination_id uuid,route_epoch uuid,chat_name text,provider_task_id text,status text,
     created_at timestamptz default now(),stop_review_pending boolean default false,review_lease uuid,pending_room_cancel uuid);
    create function mobilerun_llm_configured_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
      returns boolean language sql as $$select true$$;
    create function mobilerun_desk_lookup_id(uuid,text) returns uuid language sql as $$
      select booking_id from platform_private.mobilerun_dispatch_events
      where tenant_id=$1 and left(replace(reply_reference::text,'-',''),10)=$2$$;
    insert into tenants values('${tenant}','active',null,'${shop}');
    insert into mobilerun_llm_hourly_policy values(true,false,null);
    insert into mobilerun_booking_relay_lanes values('${tenant}',true,'off',null,null);
    insert into mobilerun_route_modes values('${tenant}','dedicated',gen_random_uuid());
    insert into mobilerun_destination_lists values('${tenant}',gen_random_uuid());
    insert into mobilerun_destination_bindings select '${destination}',id,true,'fixture' from mobilerun_destination_lists;
    insert into mobilerun_contact_grants select tenant_id,'${destination}',epoch from mobilerun_route_modes;
    create schema ${shop};
    create table ${shop}.members(id uuid,line_user_id text,status text);
    insert into ${shop}.members values(gen_random_uuid(),'member','active');
    create table ${shop}.bookings(id uuid,status text,updated_at timestamptz,start_at timestamp,admin_note text,
     confirmed_at timestamptz,cancelled_at timestamptz,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,
     member_id uuid,contact_source text,request_id text,receipt_submission_id uuid,
     constraint bookings_enqueue_line_notification unique(id) deferrable initially deferred);
    create table ${shop}.notice_outbox(booking_id uuid,recipient text,channel text,event_key text,status text,
      attempt_count int,accepted_at timestamptz);
    create function confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)
    returns uuid language plpgsql as $$
    begin
      if $1<>'${shop}' or $2<>'system:line-backend-confirmation' or $5<>'preserved' or $6<=now() then raise exception 'scope';end if;
      update ${shop}.bookings set status='confirmed' where id=$3 and updated_at=$4;
      insert into ${shop}.notice_outbox values($3,'member','member',$3::text||':confirmed:1','pending',0,null);
      return $3;
    end $$;
    reset search_path;
  `);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20270101171500_test_scheduled_line_booking.sql'),'utf8'));
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(await query("select has_function_privilege($1,'public.test_request_line_booking_confirmation(uuid,uuid,uuid,uuid,timestamptz,timestamp,text,uuid)','EXECUTE') v",[role]),false);
    assert.equal(await query("select has_function_privilege($1,'public.test_line_booking_review(uuid,jsonb)','EXECUTE') v",[role]),role==='service_role');
    assert.equal(await query("select has_table_privilege($1,'platform_private.test_line_booking_requests','INSERT') v",[role]),false);
  }
  async function fixture(){
    const id=crypto.randomUUID(),ref=crypto.randomUUID(),code=ref.replaceAll('-','').slice(0,10);
    await db.exec(`
      insert into ${shop}.bookings(id,status,updated_at,start_at,admin_note,member_id,contact_source,request_id)
        select '${id}','pending','2026-01-01T00:00Z','2099-01-01 09:30','preserved',id,'member','BOOK-test' from ${shop}.members;
      insert into platform_private.mobilerun_dispatch_events values('${tenant}','${id}','created','${ref}');
      insert into platform_private.mobilerun_booking_relay_jobs(id,tenant_id,booking_id,event_kind,booking_version,
        destination_id,route_epoch,chat_name,provider_task_id,status)
        select gen_random_uuid(),tenant_id,'${id}','created','2026-01-01T00:00Z','${destination}',epoch,'fixture',gen_random_uuid()::text,'sent'
        from platform_private.mobilerun_route_modes;
    `);
    return {id,code,request:(t=tenant,d=destination,c=code)=>query(`select public.test_request_line_booking_confirmation(
      $1,$2,$3,$4,'2026-01-01T00:00Z','2099-01-01 09:30',$5,$6) v`,[round,t,d,id,c,reader])};
  }
  const review=(ticket,proof=null)=>query('select public.test_line_booking_review($1,$2) v',[ticket,proof]);
  const a=await fixture();
  await assert.rejects(a.request(crypto.randomUUID()));
  await assert.rejects(a.request(tenant,crypto.randomUUID()));
  await assert.rejects(a.request(tenant,destination,'123'));
  const ticket=await a.request();
  assert.equal((await review(ticket)).code,a.code);
  await assert.rejects(a.request());
  await assert.rejects(review(ticket,{...evidence,replyIndex:1}));
  for(const [table,off,on] of [
    ['platform_private.test_line_booking_policy','enabled=false','enabled=true'],
    ['platform_private.mobilerun_booking_relay_lanes',"phase='owned'","phase='off'"],
    ['platform_private.mobilerun_destination_bindings','active=false','active=true'],
    ['platform_private.mobilerun_llm_hourly_policy','enabled=true','enabled=false'],
    [shop+'.bookings','cancellation_requested_at=now()','cancellation_requested_at=null'],
    [shop+'.bookings','updated_at=now()',"updated_at='2026-01-01T00:00Z'"],
    [shop+'.members',"status='blocked'","status='active'"]
  ]){
    await db.exec('update '+table+' set '+off);
    await assert.rejects(review(ticket,evidence),table);
    await db.exec('update '+table+' set '+on);
  }
  await db.exec(`insert into ${shop}.notice_outbox values('${a.id}','other','member','${a.id}:confirmed:2','pending',0,null)`);
  await assert.rejects(review(ticket,evidence),/NOTICE_CONFLICT/);
  assert.equal(await query('select status v from '+shop+'.bookings'),'pending');
  await db.exec('truncate '+shop+'.notice_outbox');
  assert.equal((await review(ticket,evidence)).confirmed,true);
  await assert.rejects(review(ticket,evidence));
  assert.equal(await query('select count(*)::int v from '+shop+'.notice_outbox'),1);
  const b=await fixture();
  await db.exec(`insert into platform_private.mobilerun_desk_settings values('${tenant}',1)`);
  await assert.rejects(b.request(),/SCHEDULE_LIMIT/);
  await db.exec('truncate platform_private.mobilerun_desk_settings');
  const rejected=await b.request();
  assert.equal((await review(rejected,{rejected:true})).confirmed,false);
  await assert.rejects(review(rejected,evidence));
  for(let i=0;i<3;i++)await (await fixture()).request();
  await assert.rejects((await fixture()).request(),/SCHEDULE_LIMIT/);
});
