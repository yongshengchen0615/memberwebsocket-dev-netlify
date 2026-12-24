const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migrations=path.resolve(__dirname,'../../supabase/migrations');
const source=name=>fs.readFileSync(path.join(migrations,name),'utf8');
const storeId='00000000-0000-4000-8000-000000000010';
const id=n=>'00000000-0000-4000-8000-00000000000'+n;
const name=n=>'business_'+id(n).replaceAll('-','');
const old='店內服務（肩頸／龜苓膏／熱茶）';
const version='2026-12-10T00:00:00Z';
const args10='time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer';
const args13=args10+',integer,integer,text';

test('AC-STORE-NAME-006: settings transaction preserves snapshots, old clients and tenant bounds', async()=>{
 const db=new PGlite();
 try {
  const q=async (sql,args=[]) => (await db.query(sql,args)).rows;
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema platform_private;
    create table platform_private.tenants(id uuid primary key,runtime_schema text);
    insert into platform_private.tenants values ('${id(1)}','${name(1)}'),('${id(2)}','${name(2)}');
    create function public.platform_provision_business(uuid) returns void language plpgsql as $$begin end;$$;
  `);
  const prepare=async schema=>{
   if(schema!=='public')await db.exec(`create schema ${schema}`);
   await db.exec(`
    create table ${schema}.booking_settings(id integer primary key, slot_buffer_minutes int not null default 0, updated_at timestamptz);
    insert into ${schema}.booking_settings(id,updated_at) values(1,'${version}');
    create table ${schema}.booking_services(id uuid primary key,title text,duration_minutes int,price_amount int,deleted_at timestamptz);
    insert into ${schema}.booking_services values ('${storeId}','${old}',10,0,null),('${id(9)}','個別項目',60,850,null);
    create table ${schema}.bookings(id int primary key,member_id uuid,status text);
    create table ${schema}.booking_items(service_id uuid,service_title text,unit_duration_minutes int,unit_price_amount int);
    insert into ${schema}.booking_items values ('${storeId}','${old}',10,0);
    create table ${schema}.booking_audit_events(actor_line_user_id text,actor_role text,action text,target_type text,target_id text,result text,metadata jsonb);
    create function ${schema}.save_booking_shared_settings_v10(${args10})
      returns ${schema}.booking_settings language plpgsql as $$ declare result ${schema}.booking_settings;
      begin
       if $11<>'fixture-admin' then raise exception 'ADMIN_REQUIRED'; end if;
       update ${schema}.booking_settings set updated_at=clock_timestamp() where id=1 and updated_at=$10 returning * into result;
       if not found then raise exception 'BOOKING_SETTINGS_CONFLICT'; end if;
       update ${schema}.booking_services set duration_minutes=$7 where id='${storeId}';
       return result;
      end $$;
   `);
   const leaf=source('20261130023350_booking_slot_buffer_minutes_20261130.sql').match(/create or replace function public\.save_booking_shared_settings_v11\([\s\S]*?\$function\$;/i)[0];
   await db.exec(leaf.replaceAll('public.',schema+'.'));
  };
  for(const schema of ['public',name(1),name(2)])await prepare(schema);
  await db.exec(source('20261205163220_member_pending_booking_cap.sql'));
  const file=fs.readdirSync(migrations).find(x=>x.endsWith('_booking_store_service_name.sql'));
  if(file)await db.exec(source(file).split('-- The original root workbench path')[0]);
  const sqlArgs=(label,at,actor,minutes=10)=>['09:00','18:00',30,0,0,'',minutes,false,'18:00',at,actor,false,false,'[]',null,null,null,3,label];
  const present=(schema)=>q(`select title,duration_minutes,price_amount from ${schema}.booking_services where id=$1`,[storeId]).then(x=>x[0]);
  const save=(schema,label,at=version,actor='fixture-admin',minutes=10)=>q(
    `select ${schema}.save_booking_shared_settings_v13(${args13.split(',').map((type,i)=>'$'+(i+1)+'::'+type).join(',')}) as saved`,
    sqlArgs(label,at,actor,minutes)).then(x=>x[0].saved);
  const getVersion=schema=>q(`select updated_at from ${schema}.booking_settings where id=1`).then(x=>x[0].updated_at);
  assert.deepEqual(await present(name(1)),{title:old,duration_minutes:10,price_amount:0});
  const a=await save(name(1),'  到店暖身  ');
  assert.equal(a.store_service_name,'到店暖身');
  assert.equal(a.settings.pending_booking_limit,3);
  assert.deepEqual(await present(name(1)),{title:'到店暖身',duration_minutes:10,price_amount:0});
  assert.deepEqual(await present(name(2)),{title:old,duration_minutes:10,price_amount:0});
  assert.deepEqual((await q(`select service_title,unit_duration_minutes from ${name(1)}.booking_items`))[0],
    {service_title:old,unit_duration_minutes:10});
  await assert.rejects(save(name(1),'過期',version,'fixture-admin',25),/BOOKING_SETTINGS_CONFLICT/);
  await assert.rejects(save(name(1),'未授權',await getVersion(name(1)),'another-admin',25),/ADMIN_REQUIRED/);
  await assert.rejects(save(name(1),'兩\n行',await getVersion(name(1)),'fixture-admin',25),/INVALID_STORE_SERVICE_NAME/);
  assert.deepEqual(await present(name(1)),{title:'到店暖身',duration_minutes:10,price_amount:0});
  assert.equal((await save(name(1),null,await getVersion(name(1)))).store_service_name,'到店暖身');
  assert.equal((await save(name(1),'　',await getVersion(name(1)))).store_service_name,'店內服務');
  await db.exec(`insert into platform_private.tenants values ('${id(3)}','${name(3)}');`);
  await prepare(name(3));
  await q('select public.platform_provision_business($1)',[id(3)]);
  assert.equal((await save(name(3),null)).store_service_name,'店內服務');
  // Install the additive horizon contract after the existing settings transaction.
  const prepareGuard=async schema=>{
    await db.exec(`create function ${schema}.enforce_booking_advance_window() returns trigger language plpgsql as $$
      declare v_settings ${schema}.booking_settings%rowtype; v_today date:=current_date; v_max_days integer:=0;
      begin select * into v_settings from ${schema}.booking_settings where id=1;
       v_max_days:=coalesce(v_max_days,0);
       IF v_max_days>0 AND new.booking_date>v_today+v_max_days
       THEN RAISE EXCEPTION 'BOOKING_TOO_FAR'; END IF;
       RETURN new;
      end $$;
      create table ${schema}.horizon_bookings(booking_date date);
      create trigger horizon_guard before insert on ${schema}.horizon_bookings for each row execute function ${schema}.enforce_booking_advance_window();`);
  };
  for(const schema of ['public',name(1),name(2),name(3)]) await prepareGuard(schema);
  await db.exec(source('20261223040000_booking_calendar_month_limit.sql').split('-- Root native')[0]);
  const save14=(schema,months,at,actor='fixture-admin')=>q(
    `select ${schema}.save_booking_shared_settings_v14(${(args13+',integer').split(',').map((type,i)=>'$'+(i+1)+'::'+type).join(',')}) as saved`,
    [...sqlArgs(null,at,actor),months]).then(x=>x[0].saved);
  assert.equal((await save14(name(1),0,await getVersion(name(1)))).settings.max_advance_months,0);
  await q(`insert into ${name(1)}.horizon_bookings values((date_trunc('month',current_date)+interval '1 month -1 day')::date)`);
  await assert.rejects(q(`insert into ${name(1)}.horizon_bookings values((date_trunc('month',current_date)+interval '1 month')::date)`),/BOOKING_TOO_FAR/);
  await q(`insert into ${name(2)}.horizon_bookings values((date_trunc('month',current_date)+interval '1 month')::date)`);
  assert.equal((await save(name(1),null,await getVersion(name(1)))).settings.max_advance_months,0);
  await assert.rejects(save14(name(1),13,await getVersion(name(1))),/INVALID_MAX_ADVANCE_MONTHS/);
  await assert.rejects(save14(name(1),1,version),/BOOKING_SETTINGS_CONFLICT/);
  await assert.rejects(save14(name(1),1,await getVersion(name(1)),'unauthorized'),/ADMIN_REQUIRED/);
  assert.equal((await save14(name(1),null,await getVersion(name(1)))).settings.max_advance_months,null);
  await q(`insert into ${name(1)}.horizon_bookings values((date_trunc('month',current_date)+interval '13 months')::date)`);
  await db.exec(`insert into platform_private.tenants values ('${id(4)}','${name(4)}');`);
  await prepare(name(4));
  await prepareGuard(name(4));
  await q('select public.platform_provision_business($1)',[id(4)]);
  assert.equal((await save14(name(4),1,await getVersion(name(4)))).settings.max_advance_months,1);
  await q(`insert into ${name(4)}.horizon_bookings values((date_trunc('month',current_date)+interval '2 months -1 day')::date)`);
  await assert.rejects(q(`insert into ${name(4)}.horizon_bookings values((date_trunc('month',current_date)+interval '2 months')::date)`),/BOOKING_TOO_FAR/);
  const v14signature=`${name(1)}.save_booking_shared_settings_v14(${args13},integer)`;
  assert.deepEqual((await q("select has_function_privilege('anon',$1,'EXECUTE') as anon, has_function_privilege('authenticated',$1,'EXECUTE') as authenticated, has_function_privilege('service_role',$1,'EXECUTE') as service",[v14signature]))[0],
    {anon:false,authenticated:false,service:true});
  // A disabled frontdesk cannot write the preference even from a stale editor.
  await db.exec(`alter table platform_private.tenants add column features jsonb not null default '{"booking":true,"frontdesk":true}'`);
  const copyMigration='20261224006600_booking_copy_frontdesk_preference.sql';
  if(fs.existsSync(path.join(migrations,copyMigration)))await db.exec(source(copyMigration).split('-- Root native')[0]);
  const args15=args13+',integer,boolean,boolean';
  const save15=(schema,months,changeMonths,append,at,actor='fixture-admin')=>q(
    `select ${schema}.save_booking_shared_settings_v15(${args15.split(',').map((type,i)=>'$'+(i+1)+'::'+type).join(',')}) as saved`,
    [...sqlArgs(null,at,actor),months,changeMonths,append]).then(x=>x[0].saved);
  assert.equal((await save15(name(1),2,true,false,await getVersion(name(1)))).settings.append_frontdesk_copy_link,false);
  assert.equal((await save(name(1),null,await getVersion(name(1)))).settings.append_frontdesk_copy_link,false);
  assert.equal((await save15(name(1),null,false,true,await getVersion(name(1)))).settings.max_advance_months,2);
  await assert.rejects(save15(name(1),null,false,false,version),/BOOKING_SETTINGS_CONFLICT/);
  await assert.rejects(save15(name(1),null,false,false,await getVersion(name(1)),'another-admin'),/ADMIN_REQUIRED/);
  await db.exec(`update platform_private.tenants set features='{"booking":true,"frontdesk":false}' where id='${id(1)}'`);
  const disabledVersion=await getVersion(name(1));
  await assert.rejects(save15(name(1),null,false,false,disabledVersion),/FRONTDESK_UNAVAILABLE/);
  assert.deepEqual(await getVersion(name(1)),disabledVersion);
  assert.equal((await save(name(1),null,await getVersion(name(1)))).settings.append_frontdesk_copy_link,true);
  assert.equal((await q(`select append_frontdesk_copy_link from ${name(2)}.booking_settings`))[0].append_frontdesk_copy_link,true);
  await db.exec(`insert into platform_private.tenants(id,runtime_schema) values ('${id(5)}','${name(5)}')`);
  await prepare(name(5)); await prepareGuard(name(5));
  await q('select public.platform_provision_business($1)',[id(5)]);
  assert.equal((await save15(name(5),null,false,false,await getVersion(name(5)))).settings.append_frontdesk_copy_link,false);
  assert.equal((await q(`select append_frontdesk_copy_link from ${name(2)}.booking_settings`))[0].append_frontdesk_copy_link,true);
  const v15signature=`${name(1)}.save_booking_shared_settings_v15(${args15})`;
  assert.deepEqual((await q("select has_function_privilege('anon',$1,'EXECUTE') as anon, has_function_privilege('authenticated',$1,'EXECUTE') as authenticated, has_function_privilege('service_role',$1,'EXECUTE') as service",[v15signature]))[0],{anon:false,authenticated:false,service:true});
  const signature=`${name(1)}.save_booking_shared_settings_v13(${args13})`;
  const {anon,authenticated,service}= (await q("select has_function_privilege('anon',$1,'EXECUTE') as anon, has_function_privilege('authenticated',$1,'EXECUTE') as authenticated, has_function_privilege('service_role',$1,'EXECUTE') as service",[signature]))[0];
  assert.deepEqual({anon,authenticated,service},{anon:false,authenticated:false,service:true});
 } finally { await db.close(); }
});
