const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261205163220_member_pending_booking_cap.sql'),'utf8');
const tenant='business_00000000000040008000000000000003';
const id='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const settingsArgs='time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer';

test('pending quota migration installs tenant policy, keeps legacy behavior, and enforces the active cap', async t=>{
  const db=new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema platform_private; create schema ${tenant};
      create table platform_private.tenants(id uuid primary key,runtime_schema text);
      insert into platform_private.tenants values ('00000000-0000-4000-8000-000000000003','${tenant}');
      create function public.platform_provision_business(uuid) returns void language plpgsql as $$begin end;$$;`);
    for(const schema of ['public',tenant]){
      await db.exec(`create table ${schema}.booking_settings(id integer primary key);
        insert into ${schema}.booking_settings values(1);
        create table ${schema}.bookings(request_id text primary key,member_id uuid,status text,party_size integer,cancellation_requested_at timestamptz);
        create table ${schema}.booking_audit_events(actor_line_user_id text,actor_role text,action text,target_type text,target_id text,result text,metadata jsonb);
        create function ${schema}.save_booking_shared_settings_v11(${settingsArgs}) returns ${schema}.booking_settings
          language sql as $$select * from ${schema}.booking_settings where id=1$$;`);
    }
    await db.exec(migration);
    const q=async (s,args=[]) => (await db.query(s,args)).rows;
    const create=(schema,request,member=id,status='pending',partySize=1)=>
      q(`insert into ${schema}.bookings(request_id,member_id,status,party_size) values($1,$2,$3,$4)`,[request,member,status,partySize]);
    const set=limit=>q(`select (public.save_booking_shared_settings_v12('09:00','18:00',30,0,0,'',10,false,'18:00',null,'fixture',false,false,'[]',null,null,null,$1)).pending_booking_limit as cap`,[limit]);
    await t.test('configurable cap, legacy default and input checks',async()=>{
      assert.equal((await q('select pending_booking_limit from booking_settings'))[0].pending_booking_limit,0);
      await create('public','first',id,'pending',4);
      await create('public','second');
      assert.equal((await set(1))[0].cap,1);
      await assert.rejects(set(101),/INVALID_PENDING_BOOKING_LIMIT/);
      assert.equal((await q('select count(*)::int n from bookings'))[0].n,2);
    });
    await t.test('only tenant+member pending rows count; staff and confirmed are not blocked',async()=>{
      await assert.rejects(create('public','blocked'),error=>error.message==='BOOKING_PENDING_LIMIT_REACHED'&&error.detail==='1');
      await create('public','other',other);
      await create('public','staff',null,'confirmed');
      await create('public','closed',id,'confirmed');
      await q(`update ${tenant}.booking_settings set pending_booking_limit=1 where id=1`);
      await create(tenant,'first');
      await assert.rejects(create(tenant,'blocked'),/BOOKING_PENDING_LIMIT_REACHED/);
    });
    await t.test('at a cap of two the third pending booking is rejected without hiding either record',async()=>{
      const capMember='00000000-0000-4000-8000-000000000004';
      assert.equal((await set(2))[0].cap,2);
      await create('public','cap-2-first',capMember);
      await create('public','cap-2-second',capMember);
      await assert.rejects(create('public','cap-2-third',capMember),error=>
        error.message==='BOOKING_PENDING_LIMIT_REACHED'&&error.detail==='2');
      assert.deepEqual((await q('select request_id from bookings where member_id = $1 order by request_id',[capMember]))
        .map(row=>row.request_id),['cap-2-first','cap-2-second']);
      await set(1);
    });
    await t.test('approval, rejection, and effective cancellation free capacity; requesting cancellation alone does not',async()=>{
      await q("update bookings set status='confirmed' where request_id='second'");
      await q("update bookings set cancellation_requested_at=current_timestamp where request_id='first'");
      await assert.rejects(create('public','pending-cancel'),/BOOKING_PENDING_LIMIT_REACHED/);
      await q("update bookings set status='cancelled' where request_id='first'");
      await create('public','after-cancel',id,'pending',3);
      await q("update bookings set status='rejected' where request_id='after-cancel'");
      await create('public','after-reject');
      await q("update bookings set status='confirmed' where request_id='after-reject'");
      await create('public','after-confirm');
      assert.equal((await set(0))[0].cap,0);
      await create('public','after-disable');
    });
  } finally { await db.close(); }
});
