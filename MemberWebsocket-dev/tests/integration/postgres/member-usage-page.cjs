const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../fixtures/booking-event-setup.cjs');
const migration='20270101060000_member_usage_page.sql';
const features={membership:true,points:true,events:true,calendar:true,booking:true};
const insertPresence=`insert into S.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail,created_at)
 select 'AUD-'||i,case when i<=8 then $1 else $2 end,'member',
 case when i<=8 then 'user.booking.presence.offline' else 'user.pointcard.presence.online' end,'member',
 case when i<=8 then $1 else $2 end,'success','{"reason":"logout","sessionId":"private"}','2026-12-31 12:00:00.123456+08'
 from generate_series(1,55)i`;

test('AC489 PG17 merchant usage keyset and scopes',async t=>{
 const h=await fixture({...await database(),fullPlatform:true});
 const {db,q,s,owner,memberLine}=h;
 t.after(()=>db.close());
 const otherLine='U'+'4'.repeat(32);
 await q(`insert into S.members(line_user_id,display_name,member_code,is_test_account)values($1,'王小姐','M-WANG',false),($2,'演練用','M-TEST',true)`,[otherLine,'U'+'5'.repeat(32)]);
 await q(insertPresence,[otherLine,memberLine]);
 const request=(args={},schema=s,role='service_role')=>db.transaction(async tx=>{
  await tx.exec('set local role '+role);
  return (await tx.query('select '+schema+'.member_usage_page($1,$2,$3,$4,$5) data',
    [args.member??null,args.filter||'all',args.subfilter||'all',args.before??null,args.features||features])).rows[0].data;
 });
 const migrate=file=>db.exec(fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',file),'utf8'));
 // The October fixture predates physical gifts. Reuse the release's change to the
 // claims key without installing its separate public-schema transfer service.
 await q('alter table S.event_ticket_claims drop constraint event_ticket_claims_event_ticket_id_member_id_key');
 await q('create index event_claims_campaign_member_idx on S.event_ticket_claims(event_ticket_id,member_id,created_at desc)');
 await migrate(migration);
 const first=await request();
 assert.equal(first.items.length,20);
 const expected=(await q("select id from S.audit_logs where target_type='member' and action in ('user.booking.presence.offline','user.pointcard.presence.online') order by created_at desc,id desc")).map(row=>'presence:'+row.id);
 await q(`insert into S.audit_logs(audit_id,actor_role,action,target_type,target_id,result,created_at)
 values('AUD-56','member','user.member.presence.online','member',$1,'success','2027-01-01'),
 ('AUD-test','member','user.member.presence.online','member',$2,'success','2027-01-01'),
 ('AUD-admin','admin','admin.members.list','member',$1,'success','2027-01-01')`,[memberLine,'U'+'5'.repeat(32)]);
 const second=await request({before:first.next});
 const last=await request({before:second.next});
 assert.deepEqual([second.items.length,last.items.length,last.next],[20,15,null]);
 assert.deepEqual([first,second,last].flatMap(page=>page.items.map(item=>item.recordId)),expected);
 assert.deepEqual(await request({before:first.next}),second);
 const selected=await request({member:otherLine});
 assert.equal(selected.items.length,8);assert.equal(selected.next,null);
 assert.ok(selected.items.every(r=>r.memberCode==='M-WANG'&&r.displayName==='王小姐'));
 assert.equal(JSON.stringify(selected).includes('private'),false);
 assert.equal(JSON.stringify(selected).includes(otherLine),false);
 assert.deepEqual(await request({filter:'presence',subfilter:'offline'}),selected);
 assert.equal((await request()).items[0].occurredAt.slice(0,10),'2027-01-01');
 assert.equal((await request({filter:'bookings'})).items.length,0);
 for(const role of ['anon','authenticated'])await assert.rejects(request({},s,role),/permission denied/);
 await q(`insert into S.audit_logs(audit_id,actor_role,action,target_type,target_id,result,created_at)
    select 'AUD-W-'||i,'member','user.member.presence.online','member',$1,'success','2027-01-01'
    from generate_series(1,12)i`,[otherLine]);
 const exact=await request({member:otherLine});
 assert.deepEqual([exact.items.length,exact.next],[20,null]);
 const other=await h.approve(owner,'usage-second');
 assert.deepEqual(await request({},other.runtime_schema),{items:[],next:null});

 await t.test('AC489-02 point, event and booking projections match the existing activity subfilters',async()=>{
  const [{id:card}]=await q("insert into S.point_cards(card_id,title,status,created_by,updated_by)values('CARD-A','計點 A','active',$1,$1)returning id",[owner]);
  await q("insert into S.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,entry_type,reference_type)values('PE-1',$1,$2,2,'預約回饋',$3,'grant','booking')",[h.m,card,owner]);
  await q("insert into S.point_tickets(ticket_id,member_id,point_card_id,threshold_stamps,ticket_type,ticket_title)values('PT-1',$1,$2,1,'coupon','點數換券')",[h.m,card]);
  const points=await request({filter:'pointCards'});
  assert.equal(points.items.length,2);
  for(const [subfilter,title] of [['booking_reward','計點 A'],['point_ticket','點數換券']]){
   const result=await request({filter:'pointCards',subfilter});
   assert.deepEqual(result.items.map(row=>row.title),[title]);
  }
  assert.deepEqual((await request({filter:'pointCards',features:{}})).items,[]);
  const booking=await h.make();
  const pending=await request({filter:'bookings',subfilter:'pending'});
  assert.equal(pending.items[0].bookingId,booking);
  assert.equal(pending.items[0].participants[0].items[0].title,'QA service');
  assert.equal(pending.items[0].memberCode,'QA-NOTIFY');
  assert.deepEqual((await request({filter:'bookings',features:{}})).items,[]);
  assert.deepEqual((await request({filter:'bookings',member:otherLine})).items,[]);
 });

 await t.test('AC489-02 repeatable gifts retain distinct claims, but one linked calendar entry per member across a page boundary',async()=>{
  const [{id:ticket}]=await q("insert into S.event_tickets(event_ticket_id,title,ticket_type,created_by,updated_by)values('ET-1','活動一','coupon',$1,$1)returning id",[owner]);
  await q("insert into S.calendar_items(calendar_item_id,title,item_type,starts_on,ends_on,created_by,updated_by,source_event_ticket_id)values('CAL-1','週年活動','event','2027-01-01','2027-01-01',$1,$1,$2)",[owner,ticket]);
  await q("insert into S.members(line_user_id,member_code) select 'U'||md5(i::text),'M-CAL-'||i from generate_series(1,20)i");
  await q("insert into S.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title,created_at) select 'CLAIM-'||member_code,$1,id,'coupon','第一張','2026-12-01' from S.members where is_test_account=false",[ticket]);
  await q("insert into S.event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title,created_at) values('CLAIM-REPEAT',$1,$2,'coupon','第二張','2026-12-02')",[ticket,h.m]);
  const gifts=await request({filter:'eventTickets',subfilter:'coupon',member:memberLine});
  assert.equal(gifts.items.length,2);
  const events=await request({filter:'calendar',subfilter:'event',member:memberLine});
  assert.deepEqual(events.items.map(r=>r.relatedTicketTitle),['第一張']);
  assert.equal(events.items[0].occurredAt,'2027-01-01');
  const hidden=await request({filter:'calendar',member:memberLine,features:{calendar:true}});
  assert.equal(hidden.items.length,1);
  assert.equal('relatedClaimId'in hidden.items[0],false);
  const page1=await request({filter:'calendar'}),page2=await request({filter:'calendar',before:page1.next});
  assert.deepEqual([page1.items.length,page2.items.length,page2.next],[20,2,null]);
  assert.equal(new Set(page1.items.concat(page2.items).map(r=>r.recordId)).size,22);
 });

 await t.test('AC489-04 same instants across record kinds retain every page boundary exactly once',async()=>{
  await q("update S.event_ticket_claims set claimed_at='2027-01-01 00:00:00Z'");
  await q("update S.point_entries set created_at='2027-01-01 00:00:00Z'");
  await q("update S.point_tickets set earned_at='2027-01-01 00:00:00Z'");
  async function collect(filter){
   let before=null;
   const result=[];
   do{
    const page=await request({filter,before});
    if(page.next!==null)assert.equal(page.items.length,20);
    result.push(...page.items);
    assert.ok(result.length<150,'cursor must advance');
    before=page.next;
   }while(before!==null);
   return result;
  }
  const all=await collect('all');
  const kinds=['presence','point-entry','point-ticket','event-ticket','calendar','booking'];
  const kind=r=>kinds.indexOf(r.recordId.split(':')[0]);
  for(const [i,r] of all.entries()){
   if(i===0)continue;
   const previous=all[i-1];
   assert.ok(Date.parse(r.occurredAt)<=Date.parse(previous.occurredAt));
   if(Date.parse(r.occurredAt)===Date.parse(previous.occurredAt))assert.ok(kind(r)<=kind(previous));
  }
  const ids=all.map(r=>r.recordId);
  assert.equal(ids.length,68+2+23+22+1);
  assert.equal(ids.length,new Set(ids).size);
  for(const filter of ['presence','pointCards','eventTickets','calendar','bookings'])
   assert.deepEqual((await collect(filter)).map(r=>r.recordId),all.filter(r=>r.recordCategory===filter).map(r=>r.recordId));
 });

 await t.test('AC489-04 first and deep cursors seek into history inside the stored function',async()=>{
  await q(`insert into S.audit_logs(audit_id,actor_role,action,target_type,target_id,result,created_at)
    select 'LOAD-'||i,'member','user.member.presence.online','member',$1,'success',
           '2026-12-30 12:00:00+08'::timestamptz-i*interval '1 second'
    from generate_series(1,5000)i`,[memberLine]);
  await q('analyze S.audit_logs');
  await q('analyze S.members');
  const [{cursor}]=await q("select jsonb_build_array(created_at,1,id,'QA-NOTIFY') cursor from S.audit_logs where audit_id='LOAD-4900'");
  // An EXPLAIN of the standalone SELECT can show an index seek even when the
  // actual stored function plans differently. Check visits in this transaction.
  await db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   const visits=async()=>Number((await tx.query(`select idx_tup_fetch+seq_tup_read as visits
    from pg_stat_xact_user_tables where schemaname=$1 and relname='audit_logs'`,[s])).rows[0].visits);
   for(const before of [null,cursor]){
    const prior=await visits();
    const result=await tx.query('select '+s+'.member_usage_page(null,$1,$2,$3,$4) data',['all','all',before,features]);
    const delta=(await visits())-prior;
    assert.equal(result.rows[0].data.items.length,20);
    assert.ok(delta>0 && delta<250,'unexpected audit_logs visits: '+delta);
    t.diagnostic((before?'deep':'first')+' page audit row visits: '+delta);
   }
  });
 });
});
