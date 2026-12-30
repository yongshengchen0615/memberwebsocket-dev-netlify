const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../fixtures/booking-event-setup.cjs');
const target='20261230064800_platinum_exchange';
const sql=n=>fs.readFileSync(path.join(__dirname,'../../../supabase/migrations',n+'.sql'),'utf8');
const uuid=()=>crypto.randomUUID();
const features={membership:true,points:true,booking:true};
const grants=['membership.manage','membership.grant','points.grant','booking.complete'];
const read='platform_admin_platinum_exchange',member='platform_member_platinum_exchange';
const rules={enabled:true,minutes:60,points:2,weeklyLimit:4,cardIds:['CARD-A','CARD-B']};
const save=(expectedVersion,setting=rules)=>({requestId:uuid(),expectedVersion,setting});
const spend=(expectedCount,cardId='CARD-A',expectedVersion=1)=>({requestId:uuid(),expectedCount,cardId,expectedVersion});
const approve=(candidate,expectedVersion=1)=>({requestId:uuid(),expectedVersion,payment:{
 bookingId:candidate.bookingId,participantId:candidate.participantId,revision:candidate.revision,minutes:candidate.minutes,paid:true,
}});

test('AC450 PG17 independent platinum minutes, paid confirmation and point issuance',async t=>{
 const {migrationSQL}=await import("../../../../scripts/supabase-release.mjs");
 const h=await fixture({...await database(),fullPlatform:true});
 const {db,q,m,owner,memberLine,svc,tech,s,t:tenant}=h;
 const one=async(sql,args)=>(await q(sql,args))[0];
 try {
  // The legacy merchant fixture predates action grants and owner revisions.
  for(const [name,until] of [
   ['20261205162700_merchant_operator_action_grants','create or replace function public.platform_root_merchant_operators'],
   ['20261205162800_merchant_operator_action_platform_rpc','do $patch$'],
   ['20261211092000_merchant_owner_operation_grants'],
   ['20261211094600_merchant_owner_central_permissions','do $patch$'],
  ])await db.exec(sql(name).split(until)[0]);
  const other=await h.approve(owner,'other-platinum-store');
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(`update platform_private.tenants set entitlements='{"membershipTiers":["general","silver","gold","platinum"],"membershipTierEnabled":true}'`);
  const rpc=(name,args,role='service_role')=>db.transaction(async tx=>{
   await tx.exec('set local role '+role);
   return (await tx.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') r',args)).rows[0].r;
  });
  const issued=new Date().toISOString();
  const admin=(input={},actor=owner,version=null,role='service_role',at=issued)=>rpc(read,[tenant.id,actor,at,version,input],role);
  const self=(input={},actor=memberLine,id=m,shop=tenant.id,role='service_role')=>rpc(member,[shop,actor,id,input],role);
  const tier=async()=>one('select S.current_tier_key($1) tier,(select sum(minutes)::int from S.service_time_entries where member_id=$1) minutes',[m]);
  const ledger=async()=>one(`select
   (select count(*)::int from platform_private.platinum_exchanges) records,
   (select sum(amount)::int from S.point_entries where member_id=$1 and created_by='platinum-exchange') issued,
   (select sum(stamps)::int from S.point_balances where member_id=$1) balance,
   (select count(*)::int from S.point_tickets where member_id=$1 and status='available') tickets`,[m]);
  await q("insert into S.point_cards(card_id,title,status,created_by,updated_by) values('CARD-A','Foot','active','system','system'),('CARD-B','Body','active','system','system'),('OLD','Old','archived','system','system')");
  await db.exec(`insert into ${other.runtime_schema}.point_cards(card_id,title,status,created_by,updated_by) values('OTHER','Other','active','system','system')`);
  await q(`with ticket as (insert into S.ticket_templates(ticket_template_id,title,ticket_type,status,created_by,updated_by)
     values('TEST','Threshold','coupon','active','system','system') returning id)
     insert into S.point_card_rewards(reward_id,point_card_id,threshold_stamps,ticket_template_id)
     select 'QA-REWARD',c.id,2,ticket.id from S.point_cards c,ticket where c.card_id='CARD-A'`);
  const terms=await one("insert into S.membership_terms(version,title,body,status,activated_at,created_by,updated_by) values('v1','Test','Consent','active',now(),$1,$1) returning id,version",[owner]);
  await one("select S.accept_membership_terms($1,$2,$3,true,'1990-01-01','+886912345678','Test','mr')",[memberLine,terms.id,terms.version]);
  await q("update S.booking_services set counts_toward_membership=true where id=$1",[svc]);
  await q("update S.booking_settings set primary_technician_id=$1",[tech]);
  const book=async(time,quantity=1,extraDays=0)=>{
   const id=(await one("select (S.create_group_booking_request_v2($1,$2,current_date+3+$5::int,$3,$4,'')).id id",
     ['BOOK-'+uuid(),m,time,[{technicianId:tech,items:[{serviceId:svc,quantity}]}],extraDays])).id;
   const version=(await one("update S.bookings set status='confirmed' where id=$1 returning updated_at",[id])).updated_at;
   await one("select S.complete_booking_with_rewards_request($1,$2,$3,'')",[id,version,owner]);
   return id;
  };
  const threshold=(await one("select required_service_minutes n from S.membership_tier_settings where tier_key='platinum'")).n;
  const grant=(minutes,key)=>q("insert into S.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id) values(S.new_public_id('SE'),$1,$2,'Fixture','test',$3)",[m,minutes,key]);
  await grant(threshold-30,'opening');
  const measure=async(sql,params)=>db.transaction(async tx=>{
   const samples=[];
   for(let i=0;i<25;i++){
    const plan=await tx.query('explain(analyze,format json) select '+sql,params);
    if(i>=5)samples.push(plan.rows[0]['QUERY PLAN'][0]['Execution Time']);
   }
   samples.sort((a,b)=>a-b);
   return {p50:samples[9],p95:samples[18]};
  });
  const base=()=>measure(s+'.current_tier_key($1)',[m]);
  const before=await base();
  await assert.rejects(admin(),/function public.platform_admin_platinum_exchange.*does not exist/);
  await assert.rejects(self(),/function public.platform_member_platinum_exchange.*does not exist/);
  const text=sql(target),migration={version:target.slice(0,14),filename:target+'.sql',sql:text,
    checksum:require('node:crypto').createHash('sha256').update(text).digest('hex')};
  const deploy=migrationSQL({migrations:[migration]},'a'.repeat(40));
  await db.exec(deploy);
  await db.exec(deploy);
  const after=await base();
  const levels=async()=>(await q('select required_minutes n from platform_private.platinum_thresholds order by effective_at')).map(x=>x.n);
  const installed=async schema=>(await one(`select exists(select 1 from pg_trigger where tgrelid=$1::regclass and tgname='platinum_threshold_change') yes`,[schema+'.membership_tier_settings'])).yes;
  const conflict=async input=>db.transaction(async tx=>{
   await tx.exec('lock table '+s+'.membership_tier_settings in row exclusive mode');
   await assert.rejects(admin(input),/PLATFORM_CONFLICT/);
  });
  await t.test('AC-001 disabled by default, service-only RPCs, operator scope and tenant isolation',async()=>{
   assert.equal((await admin()).enabled,false);
   assert.equal(await installed(s),false);
   await conflict(save(0));
   assert.deepEqual(await levels(),[]);
   assert.equal(await installed(s),false);
   assert.deepEqual(await self(),{enabled:false});
   for(const role of ['anon','authenticated','service_role']){
    for(const table of ['platinum_exchange_settings','platinum_payments','platinum_exchanges','platinum_thresholds']){
     const r=await one("select relrowsecurity rls,has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE') direct from pg_class where oid=$2::regclass",[role,'platform_private.'+table]);
     assert.deepEqual(r,{rls:true,direct:false});
    }
    if(role!=='service_role'){
     await assert.rejects(admin({},owner,null,role),/permission denied/);
     await assert.rejects(self({},memberLine,m,tenant.id,role),/permission denied/);
    }
   }
   await assert.rejects(admin({},owner,1),/BUSINESS_FORBIDDEN/);
   await assert.rejects(admin({},owner,null,'service_role','infinity'),/ADMIN_REQUIRED/);
   const actor='U'+'7'.repeat(32);
   await db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,role,state,feature_grants,action_grants)
    values($1,$2,'operator_admin','active',$3,$4)`,[tenant.id,actor,features,grants]);
   await assert.rejects(admin({},actor,1),/ADMIN_REQUIRED/);
   await q("insert into S.admins(line_user_id,display_name,role,status) values($1,'Test','admin','active')",[actor]);
   assert.equal((await admin({},actor,1)).enabled,false);
   await assert.rejects(admin({},actor,2),/BUSINESS_FORBIDDEN/);
   for(const rights of [...grants.map(key=>grants.filter(k=>k!==key)),[...grants,'membership.records-scoped']]){
    await db.query('update platform_private.merchant_admin_grants set action_grants=$2 where tenant_id=$1',[tenant.id,rights]);
    await assert.rejects(admin({},actor,1),/OPERATOR_ACTION_FORBIDDEN/);
   }
   await db.query("update platform_private.merchant_admin_grants set state='suspended' where tenant_id=$1",[tenant.id]);
   await assert.rejects(admin({},actor,1),/BUSINESS_FORBIDDEN/);
   await assert.rejects(self({},memberLine,m,other.id),/MEMBER_NOT_AVAILABLE/);
   await assert.rejects(self({},owner),/MEMBER_NOT_AVAILABLE/);
  });
  await t.test('AC-002 positive integers, actual active shop cards, version conflict and idempotent settings',async()=>{
   for(const bad of [{cardIds:[]},{cardIds:['CARD-A','CARD-A']},{minutes:-1},{points:0},{points:'1'},{weeklyLimit:1},{enabled:'true'},{minutes:1.5},{extra:true}]){
    await assert.rejects(admin(save(0,{...rules,...bad})),/INVALID_PLATINUM_EXCHANGE/);
   }
   for(const id of ['OLD','OTHER','MISSING'])await assert.rejects(admin(save(0,{...rules,cardIds:[id]})),/PLATINUM_CARD_UNAVAILABLE/);
   const request=save(0);
   const first=await admin(request);
   assert.equal(first.version,1);
   assert.equal(first.requestId,request.requestId);
   assert.equal(await installed(s),true);
   assert.equal(await installed(other.runtime_schema),false);
   await db.exec(`update ${other.runtime_schema}.membership_tier_settings set required_service_minutes=required_service_minutes+10 where tier_key='platinum'`);
   assert.deepEqual(await levels(),[threshold]);
   assert.deepEqual(first.cardIds,rules.cardIds);
   assert.equal((await admin(request)).alreadyApplied,true);
   await assert.rejects(admin({...request,setting:{...rules,minutes:99}}),/PLATFORM_REQUEST_CONFLICT/);
   await assert.rejects(admin(save(0)),/PLATFORM_CONFLICT/);
   assert.deepEqual(await self(),{enabled:false});
   await assert.rejects(self(spend(0)),/PLATINUM_ONLY/);
  });
  await t.test('AC-003 threshold-crossing booking and promotional minutes do not fund the account',async()=>{
   await book('09:00');
   await grant(150,'friend-service:'+uuid());
   assert.equal((await tier()).tier,'platinum');
   assert.deepEqual((await admin()).pending,[]);
   assert.equal((await self()).availableMinutes,0);
  });
  const first=await book('10:00');
  const tierEvent=minutes=>q(`update S.membership_tier_settings
   set required_service_minutes=$1,updated_at=now() where tier_key='platinum'`,[minutes]);
  await t.test('AC-013 honor the platinum threshold at completion, not a later rule or style change',async()=>{
   const initial=(await admin()).pending;
   assert.deepEqual(initial.map(x=>x.bookingId),[first]);
   await q("update S.membership_tier_settings set tier_label='Test name',updated_at=now()");
   assert.deepEqual((await admin()).pending,initial);
   await q("update S.membership_tier_settings set required_service_minutes=required_service_minutes+1 where tier_key='silver'");
   assert.deepEqual(await levels(),[threshold]);
   await tierEvent(threshold+1000);
   await book('15:00');
   await tierEvent(threshold-30);
   assert.deepEqual((await admin()).pending,initial,'no retroactive credit for crossing or higher-threshold bookings');
   await tierEvent(threshold);
   assert.deepEqual(await levels(),[threshold,threshold+1000,threshold-30,threshold]);
   assert.deepEqual((await admin()).pending,initial);
  });
  const beforeTier=await tier();
  await t.test('AC-004 charge confirmation required, exact delta and no debit when short',async()=>{
   const {pending}=await admin();
   assert.deepEqual(pending.map(p=>[p.bookingId,p.minutes]),[[first,30]]);
   assert.equal((await self()).availableMinutes,0);
   const request=approve(pending[0]);
   await assert.rejects(admin({...request,payment:{...request.payment,minutes:120}}),/PLATFORM_CONFLICT/);
   await assert.rejects(admin({...request,payment:{...request.payment,paid:false}}),/INVALID_PLATINUM_EXCHANGE/);
   await assert.rejects(admin({...request,payment:{...request.payment,participantId:uuid()}}),/PLATFORM_CONFLICT/);
   assert.equal((await admin(request)).requestId,request.requestId);
   assert.equal((await admin(request)).alreadyApplied,true);
   await assert.rejects(admin(approve(pending[0])),/PLATFORM_CONFLICT/);
   assert.deepEqual((await admin()).pending,[]);
   const status=await self();
   assert.equal(status.availableMinutes,30);
   assert.equal(status.missingMinutes,30);
   assert.equal(status.remainingPoints,4);
   assert.deepEqual(status.cards.map(x=>x.cardId),rules.cardIds);
   await assert.rejects(self(spend(0)),/PLATINUM_MINUTES_SHORT/);
   assert.deepEqual(await ledger(),{records:0,issued:null,balance:null,tickets:0});
   assert.deepEqual(await tier(),beforeTier);
  });
  const earn=async(time,n=1)=>{
   const booking=await book(time,n);
   const row=(await admin()).pending.find(x=>x.bookingId===booking);
   await admin(approve(row));
   return booking;
  };
  const second=await earn('11:00');
  const frozen=await tier();
  await t.test('AC-005 point failure rolls back payment debit, ticket threshold and receipt',async()=>{
   const initial=await ledger();
   await q('alter table S.point_tickets add constraint synthetic_failure check(false) not valid');
   try{await assert.rejects(self(spend(0)),/synthetic_failure/);}
   finally{await q('alter table S.point_tickets drop constraint synthetic_failure');}
   assert.deepEqual(await ledger(),initial);
   assert.equal((await self()).availableMinutes,60);
   assert.deepEqual(await tier(),frozen);
  });
  await t.test('AC-006 parallel writes are serialized, threshold ticket issued once, retry cannot change card',async()=>{
   const a=spend(0),b=spend(0,'CARD-B');
   const settled=await Promise.allSettled([self(a),self(a),self(b)]);
   const winners=settled.filter(x=>x.status==='fulfilled').map(x=>x.value);
   assert.equal(winners.filter(r=>!r.alreadyApplied).length,1);
   for(const r of settled.filter(x=>x.status==='rejected'))assert.match(r.reason.message,/PLATFORM_CONFLICT|PLATINUM_MINUTES_SHORT/);
   const winner=winners[0].cardId==='CARD-A'?a:b;
   assert.equal((await self(winner)).alreadyApplied,true);
   await assert.rejects(self({...winner,cardId:winner===a?'CARD-B':'CARD-A'}),/PLATFORM_REQUEST_CONFLICT/);
   assert.deepEqual(await ledger(),{records:1,issued:2,balance:2,tickets:winner===a?1:0});
   assert.deepEqual(await tier(),frozen);
   assert.equal((await self()).availableMinutes,0);
   assert.equal((await self()).remainingPoints,2);
  });
  await earn('12:00',2);
  await earn('14:00',2);
  const total=await tier();
  await t.test('AC-007 shared weekly ceiling, cross-week, expiry, suspension and forgery',async()=>{
   const same=spend(1,'CARD-B');
   const receipts=await Promise.all([self(same),self(same)]);
   assert.equal(receipts.filter(x=>x.alreadyApplied).length,1);
   assert.equal((await self()).remainingPoints,0);
   await assert.rejects(self(spend(2)),/PLATINUM_WEEKLY_LIMIT/);
   assert.equal((await self()).availableMinutes,60);
   assert.equal((await ledger()).balance,4);
   assert.deepEqual(await tier(),total);
   await db.exec("update platform_private.platinum_exchanges set exchanged_at=(date_trunc('week',clock_timestamp() at time zone 'Asia/Taipei')-interval '1 second') at time zone 'Asia/Taipei'");
   assert.equal((await self()).remainingPoints,4);
   await assert.rejects(self({...spend(2),minutes:1}),/INVALID_PLATINUM_EXCHANGE/);
   await assert.rejects(self(spend(2,'OTHER')),/PLATINUM_CARD_UNAVAILABLE/);
   await assert.rejects(self(spend(2,'CARD-A',2)),/PLATFORM_CONFLICT/);
   await q("update S.point_cards set expiry_mode='date',expires_on=current_date-2 where card_id='CARD-A'");
   await assert.rejects(self(spend(2)),/PLATINUM_CARD_UNAVAILABLE/);
   assert.deepEqual((await self()).cards.map(c=>c.cardId),['CARD-B']);
   await q("update S.members set status='disabled' where id=$1",[m]);
   await assert.rejects(self(spend(2,'CARD-B')),/MEMBER_NOT_AVAILABLE/);
   await q("update S.members set status='active' where id=$1",[m]);
   await db.exec("update platform_private.tenants set features=features||'{\"points\":false}'");
   await assert.rejects(self(spend(2,'CARD-B')),/BUSINESS_FORBIDDEN/);
   await db.exec("update platform_private.tenants set features=features||'{\"points\":true}'");
   assert.equal((await self(spend(2,'CARD-B'))).points,2);
   assert.equal((await ledger()).balance,6);
   assert.deepEqual(await tier(),total);
  });
  await t.test('AC-008 a correction voids the previous confirmation and cannot erase an exchange',async()=>{
   const version=(await one("select updated_at from S.bookings where id=$1",[second])).updated_at;
   const parts=[{position:1,items:[{serviceId:svc,quantity:1,minutes:15}]}];
   const args=[second,version,owner,'QA-450-CHANGE','Correction',parts];
   const correct=(apply=false,expected=null)=>one('select S.correct_completed_booking_request($1,$2,$3,$4,$5,$6,$7,$8) r',[...args,apply,expected]);
   const preview=(await correct()).r;
   assert.equal((await self()).adjustmentMinutes,0);
   await correct(true,preview);
   assert.equal((await self()).adjustmentMinutes,30);
   const row=(await admin()).pending.find(x=>x.bookingId===second);
   assert.equal(row.minutes,15);
   await admin(approve(row));
   assert.equal((await self()).adjustmentMinutes,15);
   assert.equal((await self()).availableMinutes,0);
   assert.equal((await ledger()).balance,6);
   await earn('16:00');
   assert.equal((await self()).availableMinutes,15);
   assert.equal((await self()).missingMinutes,45);
  });
  t.diagnostic('PG17 ms, 20 samples each '+JSON.stringify({before,after,
   member:await measure('public.'+member+'($1,$2,$3,$4)',[tenant.id,memberLine,m,{}]),
   admin:await measure('public.'+read+'($1,$2,$3,$4,$5)',[tenant.id,owner,issued,null,{}])}));
  await t.test('AC-009 pause even after card expiry, no retroactive awards or balance reset',async()=>{
   const old=await ledger();
   await book('17:00');
   await conflict(save(1,{enabled:false}));
   assert.equal(await installed(s),true);
   await admin(save(1,{enabled:false}));
   assert.equal(await installed(s),false);
   await tierEvent(threshold-15);
   assert.deepEqual(await levels(),[threshold,threshold+1000,threshold-30,threshold]);
   assert.deepEqual(await self(),{enabled:false});
   await assert.rejects(self(spend(3,'CARD-B')),/PLATINUM_DISABLED/);
   await book('18:00');
   await admin(save(2,{...rules,cardIds:['CARD-B']}));
   assert.equal(await installed(s),true);
   assert.deepEqual(await levels(),[threshold,threshold+1000,threshold-30,threshold,threshold-15]);
   assert.deepEqual((await admin()).pending,[]);
   assert.equal((await self()).availableMinutes,15);
   assert.deepEqual(await ledger(),old);
  });
  await t.test('AC-010 later payments remain reachable with a full unpaid first page',async()=>{
   await q('update S.booking_settings set max_advance_days=90');
   let last;
   for(let i=1;i<=51;i++)last=await book('10:00',1,i);
   const initial=await admin();
   assert.equal(initial.pending.length,50);
   assert.equal(initial.hasMore,true);
   const next=await admin({offset:50});
   assert.equal(next.offset,50);
   assert.equal(next.hasMore,false);
   assert.deepEqual(next.pending.map(row=>row.bookingId),[last]);
   assert.deepEqual((await admin({offset:0})).pending,initial.pending);
   await admin(approve(next.pending[0],3));
   assert.equal((await admin()).hasMore,false);
   assert.equal((await self()).availableMinutes,45);
   await assert.rejects(admin({offset:-1}),/INVALID_PLATINUM_EXCHANGE/);
  });
  await t.test('AC-012 threshold history, payment history and issued points survive backup and restore',async()=>{
   const {client,checksum}=await db.backupRestore();
   assert.match(checksum,/^[0-9a-f]{64}$/);
   const select=`select (select enabled from platform_private.platinum_exchange_settings) active,
    (select count(*)::int from platform_private.platinum_thresholds) changes,
    (select count(*)::int from platform_private.platinum_payments) paid,
    (select count(*)::int from platform_private.platinum_exchanges) exchanged,
    (select sum(stamps)::int from ${s}.point_balances) points`;
   const restored=(await client.query(select)).rows;
   assert.deepEqual(restored,(await db.query(select)).rows);
   assert.deepEqual(restored,[{active:true,paid:7,exchanged:3,points:6,changes:5}]);
   await client.query(`update ${s}.membership_tier_settings set required_service_minutes=required_service_minutes+1 where tier_key='platinum'`);
   assert.equal((await client.query(select)).rows[0].changes,6);
   await admin(save(3,{enabled:false}));
   assert.deepEqual(await self(),{enabled:false});
  });
 }finally{await db.close();}
});
