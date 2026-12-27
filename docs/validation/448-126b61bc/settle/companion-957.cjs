// Run from the repository root with the existing disposable PG17 CI service
// and local Git history including c81e073b. No tokens, URLs or deployment API.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const {readFileSync, readdirSync} = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const root = process.cwd();
const tests = path.join(root, 'MemberWebsocket-dev/tests/integration');
const database = require(path.join(tests, 'postgres/database.cjs'));
const fixture = require(path.join(tests, 'business-runtime-fixture.cjs'));
const migrations = 'MemberWebsocket-dev/supabase/migrations';
const dir = path.join(root, migrations);
const sql = file => readFileSync(path.join(dir, file), 'utf8');
const git = (...args) => execFileSync('git', args, {
  encoding:'utf8', env:{...process.env, GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0'}
});
const sha256 = s => createHash('sha256').update(s).digest('hex');
const original = 'c81e073bd8a3628ff31c2a9fcf2c5bc1cad359ae';
const baseline = '6c93921590221ef1a6ea30a3ab5fd82acebd6d69';
const through = '20261226010800', end = '20261226041500';
const anchor = "if party>least(cfg.max_party_size,10) then raise exception 'INVALID_PARTY_SIZE';end if;";
const manifest = rows => rows.map(({filename, version, checksum}) => ({filename, version, checksum}));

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
async function main(){
 console.log("source",process.env.SYNTHETIC_CANDIDATE);
 const {loadReleasePlan,migrationSQL}=await import(pathToFileURL(path.join(root,'scripts/supabase-release.mjs')));
 const plan=loadReleasePlan(root,'testing');
 const h=await fixture({...await database(),beforeVisibility:true}),{db}=h;
 try{
  const actor='U'+'2'.repeat(32);
  const tenant=await h.approve(actor,'synthetic-only'), other=await h.approve('U'+'9'.repeat(32),'qa-alt');
  await prepareHistory(db);
  const q=async (s,v)=>(await db.query(s,v)).rows;
  const one=async(s,v)=>(await q(s,v))[0];
  const fn=async name=>(await one('select pg_get_functiondef($1::regprocedure) d',[name])).d;
  const svc=async(sql,args)=>db.transaction(async tx=>{await tx.exec('set local role service_role');return (await tx.query(sql,args)).rows[0].result});
  const flags=Object.fromEntries(['membership','points','events','calendar','integrations','booking','testing','usage'].map(k=>[k,['membership','booking','calendar','points','events'].includes(k)]));
  const submit=(slug)=>svc("select public.platform_submit_merchant_application($1,$2,$3,$4,null,null) result",[actor,'Future '+slug,slug,randomUUID()]);
  const approve=(app,request,root=h.root)=>svc("select public.platform_review_merchant_application($1,$2,$3,'approved','',$4,$5) result",[root,app.id,app.version,flags,request]);
  const template=async()=>(await one("select snapshot from platform_private.business_templates where version='business-v1-20261019'")).snapshot;
  const notice=t=>t.functions.find(f=>f.name==='notice_enqueue').definition;
  const dump=(path,data)=>require('node:fs').writeFileSync(__dirname+'/'+path,data);
  const baselineMigrations=plan.migrations.filter(m=>m.version<='20261226203500');
  const base={migrations:baselineMigrations};
  const early={migrations:baselineMigrations.filter(m=>m.version<'20261201133000')};
  await db.exec(migrationSQL(early,'6'.repeat(40)));
  const snap=await template();
  const noticeF=snap.functions.find(f=>f.name==='notice_enqueue');
  const admin='platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null';
  const phone='platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null';
  assert.equal(noticeF.definition.split(admin).length,2);
  noticeF.definition=noticeF.definition.replace(admin,'('+phone+' or '+admin+')');
  await db.query("update platform_private.business_templates set snapshot=$1 where version='business-v1-20261019'",[snap]);
  await db.exec(migrationSQL(base,'7'.repeat(40),{verifiedThrough:early.migrations.at(-1).version}));
  const history=notice(await template());
  const guard=await fn("public.platform_provision_business_base_20261021(uuid)");
  assert.ok(history.includes(phone));
  console.log('paired template sha256',sha256(history));
  const app=await submit('next-merchant'),id=randomUUID();
  await assert.rejects(()=>approve(app,id),/UNSCOPED_BUSINESS_FUNCTION: notice_enqueue/);
  const joint=plan;
  assert.equal(joint.migrations.length,500);
  await db.exec(migrationSQL(joint,process.env.SYNTHETIC_CANDIDATE,{verifiedThrough:base.migrations.at(-1).version}));
  assert.equal(guard,await fn('public.platform_provision_business_base_20261021(uuid)'));
  const v=await approve(app,id);
  assert.deepEqual(await approve(app,id),v);
  assert.equal(v.status,'approved');
  const next=await one("select id,slug,runtime_schema,status,isolation_verified_at is not null as verified from platform_private.tenants where slug='next-merchant'");
  assert.equal(next.status,'active');assert(next.verified);
  console.log('PASS 495→500 with paired snapshot, guard identical, replay approved');
  const ctx={h,db,tenant:next,other,actor,assert,randomUUID};
  await verify(ctx);
 }finally{await db.close();}
}
main().catch(e=>{console.error(e.name,e.code,e.message.slice(0,325),e.where?.slice(0,380));console.error(e.stack?.split('\n').filter(l=>l.includes(path.basename(__filename))).join('\n'));process.exitCode=1;});

async function verify(ctx){
 const {db,tenant:t,h,actor:owner,assert}=ctx, s=t.runtime_schema;
 const q=async (stmt,args=[]) => (await db.query(stmt.replaceAll('S.',s+'.'),args)).rows;
 const one=async(...args)=>(await q(...args))[0];
 await db.exec('begin');
 const makeTech=async label=>(await one("insert into S.booking_technicians(name,gender,created_by) values($1,'male',$2) returning id",[label,owner])).id;
 const tech=await makeTech('First'),second=await makeTech('Second'),ordinary=await makeTech('Ordinary'),guest=await makeTech('Guest');
 for(const id of [tech,second,ordinary,guest])await q("insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time) values($1,$2,'18:00','23:00')",[t.id,id]);
 await q("update S.booking_settings set technician_hours_enabled=true,primary_technician_ids=array[$1,$2]::uuid[],require_primary_technician=false,max_party_size=3,slot_interval_minutes=30,work_start_time='18:00',work_end_time='23:00' where id=1",[tech,second]);
 await q("insert into S.booking_service_types(name) values('QA')");
 const svc=(await one("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by,counts_toward_membership) values('QA',30,100,'QA',$1,true) returning id",[owner])).id;
 const terms=(await one("select id,version from S.membership_terms where status='active' order by activated_at desc limit 1"))||await one("insert into S.membership_terms(version,title,body,status,activated_at,created_by,updated_by) values('v1','QA terms','Consent','active',now(),$1,$1) returning id,version",[owner]);
 const member=async i=>{
  const uid='U'+i.repeat(32),name='QA member '+i;
  const id=(await one("insert into S.members(line_user_id,member_code,display_name) values($1,$2,$3) returning id",[uid,'QA-448-'+i,name])).id;
  await one("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01',$4,$5,'mr') joined",[uid,terms.id,terms.version,'+88691234567'+i,name]);
  assert.equal((await one("select S.has_current_membership_terms_consent($1) ok",[id])).ok,true);
  return id;
 };
 const m=await member('4'),b=await member('5'),c=await member('6');
 for(const link of [b,c])await q("insert into S.member_friendships(member_a,member_b,requested_by,status) values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')",[m,link]);
 await q("update S.members set booking_require_primary_technician=false where id=$1",[m]);
 await q("update S.membership_tier_settings set companion_booking_bonus_percent=case when tier_key='general' then 10 else 30 end");
 const day=(await one("select ((now() at time zone 'Asia/Taipei')::date+3)::text d")).d;
 const items=[await one("select id service_id,price_amount unit_price,duration_minutes,coalesce(service_type,'') service_type,counts_toward_membership,1 quantity from S.booking_services where id=$1",[svc])];
 const makeSvc=async minutes=>(await one("insert into S.booking_services(title,duration_minutes,price_amount,service_type,created_by,counts_toward_membership) values($1,$2,200,'QA',$3,true) returning id",['QA'+minutes,minutes,owner])).id;
 const svcB=await makeSvc(60),svcC=await makeSvc(90);
 const levels=await q("select tier_key,required_service_minutes,companion_booking_bonus_percent from S.membership_tier_settings order by required_service_minutes");
 console.log('tiers',levels);
 for(const [member,i] of [[b,1],[c,2]])await q("insert into S.service_time_entries(entry_id,member_id,minutes,note,created_by) values($1,$2,$3,'Synthetic prior service',$4)",['SE-PRIOR-'+i,member,levels[i].required_service_minutes,owner]);
 const card=(await one("insert into S.point_cards(card_id,title,status,expiry_mode,created_by,updated_by) values('EXCLUSIVE-NORMAL-CARD','QA normal reward','active','unlimited',$1,$1) returning id",[owner])).id;
 await q("insert into S.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from S.booking_service_types where name='QA'",[card]);
 const token='c'.repeat(64);
 await q("insert into platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')",[token,h.root,t.id]);
 await db.exec('commit');
 const service=async(sql,args)=>db.transaction(async tx=>{
  await tx.exec('set local role service_role');
  return (await tx.query(sql.replaceAll('S.',s+'.'),args)).rows[0];
 });
 const each=async fn=>{const rows=[];for(const id of [m,b,c])rows.push(await fn(id));return rows};
 const levelsNow=()=>each(async member=>(await one("select S.current_tier_key($1) t",[member])).t);
 console.log('tier keys',await levelsNow());
 assert.deepEqual(await levelsNow(),levels.slice(0,3).map(l=>l.tier_key));
 const preview=async(staff,id)=> (await service('select S.booking_owner_rewards_preview($1,$2,$3,3,$4,30,$5) result',[m,staff,day,JSON.stringify(items),id])).result;
 const part=(technicianId,serviceId,friendMemberId)=>({gender:'male',technicianId,items:[{serviceId,quantity:1}],...(friendMemberId?{friendMemberId}:{})});
 const create=async (key,time,first=second,other=tech)=>service("select b.id,b.technician_id,b.status from S.create_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,'','member',null,null,null,'[]',false,'18:00',null) b",['BOOK-'+key,m,day,time,JSON.stringify([part(first,svc),part(other,svcB,b),part(guest,svcC,c)])]);
 const confirm=async id=>(await one("update S.bookings set status='confirmed' where id=$1 returning updated_at::text",[id])).updated_at;
 const complete=async(id,version,slug=t.slug)=>(await service('select public.platform_root_native_booking_complete($1,$2,$3,$4,$5,$6) result',[slug,token,id,version,'QA complete',false])).result;
 const ledger=async id=>q("select member_id=$2 is_owner,minutes from S.service_time_entries where request_id=$1",['companion-service:'+id,m]);
 const totals=()=>each(async member=>(await one("select coalesce(sum(minutes),0)::int n from S.service_time_entries where member_id=$1",[member])).n);
 const points=()=>each(async member=>(await one("select coalesce(sum(amount),0)::int n from S.point_entries where member_id=$1 and point_card_id=$2",[member,card])).n);
 const start=await totals(),delta=async()=>(await totals()).map((n,i)=>n-start[i]);
 assert.equal((await one('select require_primary_technician from S.booking_settings where id=1')).require_primary_technician,true);
 assert.equal((await one('select booking_require_primary_technician from S.members where id=$1',[m])).booking_require_primary_technician,false);
 const shop2=(await one("select slug from platform_private.tenants where runtime_schema=$1",[ctx.other.runtime_schema])).slug;
 assert.notEqual(shop2,t.slug);
 const coupon=async()=>(await service("select S.claim_event_ticket($1,'EV-448-QA') result",['U'+'4'.repeat(32)])).result;
 await q("insert into S.event_tickets(event_ticket_id,title,ticket_type,status,allowed_tier_keys,created_by,updated_by) values('EV-448-QA','QA coupon','coupon','active',ARRAY['general'],$1,$1)",[owner]);
 const beforeClaim=await coupon();assert.equal(beforeClaim.alreadyClaimed,true);assert.ok(beforeClaim.claimId);
 assert.equal((await one("select count(*)::int n from S.event_ticket_claims where member_id=$1 and claim_id=$2",[m,beforeClaim.claimId])).n,1);
 console.log('PASS merchant mandatory primary with member exception, nonbooking automatic coupon issued and readable once');
 const a=await create('TEST-448-TRIO','18:00');
 assert.equal((await create('TEST-448-TRIO','18:00')).id,a.id);
 const assigned=await q("select position,technician_id,friend_member_id from S.booking_participants where booking_id=$1 order by position",[a.id]);
 assert.deepEqual(assigned,[{position:1,technician_id:second,friend_member_id:null},{position:2,technician_id:tech,friend_member_id:b},{position:3,technician_id:guest,friend_member_id:c}]);
 const rate=(await preview(second,a.id)).companionRate;
 assert.equal(rate,10);assert.equal(Math.floor((60+90)*rate/100),15);
 assert.deepEqual(await ledger(a.id),[]);assert.deepEqual(await delta(),[0,0,0]);
 console.log('PASS A second designated, B 60 first designated, C 90 ordinary, replay idempotent, rate',rate,'no credit before completion');
 const version=await confirm(a.id);
 assert.deepEqual(await ledger(a.id),[]);assert.deepEqual(await delta(),[0,0,0]);
 await assert.rejects(complete(a.id,version,shop2),/WORKBENCH_SESSION_INVALID/);
 assert.deepEqual(await delta(),[0,0,0]);assert.deepEqual(await points(),[0,0,0]);
 console.log('PASS wrong shop completion blocked, no minutes or points awarded');
 const actual=await complete(a.id,version);
 console.log('settled',actual.settlement.serviceMinutes,await ledger(a.id),await delta(),await points());
 assert.deepEqual(await ledger(a.id),[{is_owner:true,minutes:15}]);
 assert.deepEqual(await delta(),[45,60,0]);
 assert.deepEqual(await points(),[1,2,0]);
 await assert.rejects(complete(a.id,version),/BOOKING_CONFLICT/);
 assert.deepEqual(await delta(),[45,60,0]);assert.deepEqual(await points(),[1,2,0]);
 const expectedVersion=(await one('select updated_at::text from S.bookings where id=$1',[a.id])).updated_at;
 const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:30}]},{position:2,items:[{serviceId:svcB,quantity:1,minutes:60}]},{position:3,items:[]}];
 const correct=async(apply=false,expected=null)=>{
  const config=(await one('select version from platform_private.tenants where id=$1',[t.id])).version;
  return (await service('select public.platform_root_native_completed_booking_correct($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',[t.slug,token,a.id,expectedVersion,'QA-448-SECOND-CORRECT','QA correction',JSON.stringify(parts),apply,expected&&JSON.stringify(expected),config])).result;
 };
 await q("update S.membership_tier_settings set companion_booking_bonus_percent=99 where tier_key='general'");
 const plan=(await correct()).adjustment;
 assert.equal(plan.companionBookingBonusMinutesDelta,-9);
 assert.deepEqual(await delta(),[45,60,0]);
 await correct(true,plan);assert.deepEqual(await delta(),[36,60,0]);
 assert.equal((await correct(true,plan)).adjustment.alreadyApplied,true);
 assert.deepEqual(await delta(),[36,60,0]);assert.deepEqual(await points(),[1,2,0]);
 const historical=async()=>({
   bonus:await q('select owner_member_id=$2 is_owner,primary_technician_id=$3 is_second,bonus_percent,credited_minutes from S.companion_booking_service_credits where booking_id=$1',[a.id,m,second]),
   entries:await q("select member_id=$1 is_owner,minutes from S.service_time_entries where request_id like 'companion-service%' order by minutes desc",[m]),
   count:(await one('select count(*)::int n from S.booking_completion_adjustments where booking_id=$1',[a.id])).n,
   ordinary:await q('select member_id=$2 is_owner,minutes from S.service_time_entries where request_id=$1 order by minutes',['booking-complete:'+a.id,m]),
   base:await q("select entry_id,minutes from S.service_time_entries where entry_id like 'SE-PRIOR-%' order by entry_id"),
 });
 const snapshot=await historical();
 assert.deepEqual(snapshot,{bonus:[{is_owner:true,is_second:true,bonus_percent:10,credited_minutes:6}],entries:[{is_owner:true,minutes:15},{is_owner:true,minutes:-9}],count:1,ordinary:[{is_owner:true,minutes:30},{is_owner:false,minutes:60}],base:[{entry_id:'SE-PRIOR-1',minutes:600},{entry_id:'SE-PRIOR-2',minutes:1800}]});
 console.log('PASS correction -9 after config changed to 99%, effective 10%, repeated once, net',await delta());
 await q("update S.membership_tier_settings set companion_booking_bonus_percent=10 where tier_key='general'");
 const swapped=await create('TEST-448-REVERSE','20:00',ordinary,second);
 assert.equal((await preview(ordinary,swapped.id)).companionRate,undefined);
 assert.deepEqual((await q('select position,technician_id from S.booking_participants where booking_id=$1 order by position',[swapped.id])).map(row=>row.technician_id),[ordinary,second,guest]);
 const swappedVersion=await confirm(swapped.id);await complete(swapped.id,swappedVersion);
 assert.deepEqual(await ledger(swapped.id),[]);
 console.log('reverse A ordinary, B second, C ordinary NET',await delta(),await points());
 assert.deepEqual(await delta(),[36,120,0]);assert.deepEqual(await points(),[1,4,0]);
 await assert.rejects(complete(swapped.id,swappedVersion),/BOOKING_CONFLICT/);
 assert.deepEqual(await delta(),[36,120,0]);assert.deepEqual(await points(),[1,4,0]);

 assert.deepEqual(await historical(),snapshot);
 assert.deepEqual(await q('select member_id=$2 is_b,minutes from S.service_time_entries where request_id=$1',['booking-complete:'+swapped.id,b]),[{is_b:true,minutes:60}]);
 assert.equal((await one('select count(*)::int n from S.companion_booking_service_credits where booking_id=$1',[swapped.id])).n,0);
 assert.deepEqual(await coupon(),beforeClaim);
 assert.equal((await one("select count(*)::int n from S.event_ticket_claims where member_id=$1 and claim_id=$2",[m,beforeClaim.claimId])).n,1);
 console.log('PASS A ordinary/B second no A bonus or base; B alone +60 and +2. Replay stable, original history unchanged and coupon remains one');
}
