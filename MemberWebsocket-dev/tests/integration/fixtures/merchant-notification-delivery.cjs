const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const booking=require('./booking-event-setup.cjs');
const owner='U'+'2'.repeat(32),manager='U'+'4'.repeat(32),recipient='U'+'9'.repeat(32),channel='2010123456';
const migrationPath=path.join(__dirname,'../../../supabase/migrations/20261202230000_merchant_notification_claim_coalescing.sql');
async function setup(t,options){
 const h=await booking({fullPlatform:true,...options});t.after(()=>h.db.close());
 const {sealCredentials}=await import('../../../supabase/functions/_shared/platform-crypto.mjs');
 const {key}=require('../platform-fixture.cjs');
 const envelope=await sealCredentials(h.t.id+':booking:notify:admin',{channelAccessToken:'synthetic-delivery-only-token'},key);
 await h.db.query("insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,verified_at,envelope)values($1,'booking','admin','custom',$2,clock_timestamp(),$3)",[h.t.id,channel,envelope]);
 await h.db.query("insert into platform_private.merchant_notification_login(tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)values($1,$2,'2099999999','2099999999-test',$3)",[h.t.id,channel,owner]);
 await h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,approved_at)values($1,$2,'Synthetic notification manager','notification_admin','active',clock_timestamp()-interval '1 minute')",[h.t.id,manager]);
 await h.db.query("insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id)values($1,$2,$3,$4)",[h.t.id,manager,channel,recipient]);
 h.fanout=async()=>(await h.db.query('select public.platform_notification_admin_fanout($1) n',[h.t.id])).rows[0].n;
 h.claim=()=>h.q('select * from S.claim_booking_notifications(20)');
 h.modify=async(id,note)=>{
  const row=await h.state(id);
  await h.q('select S.update_group_booking_request_v2($1,$2,$3,$4,$5,$6,$7,$8,$9)',
   [id,row.updated_at,h.memberLine,'EDIT-'+crypto.randomUUID(),h.m,row.booking_date,'10:00',[{technicianId:h.tech,items:[{serviceId:h.svc,quantity:1}]}],note]);
 };
 return h;
}
module.exports=function register(test,database=async()=>({})){
 test('AC-DELIVERY-001: approved bound notification manager survives real fanout/claim without receiving booking-write permission',async t=>{
  const h=await setup(t,await database()),id=await h.make();assert.equal(await h.fanout(),1);
  const claimed=await h.claim();assert.ok(claimed.some(r=>r.recipient===manager),'bound notification manager must be claimed, not skipped');
  assert.equal((await h.q('select count(*)::int n from S.admins where line_user_id=$1',[manager]))[0].n,0);
  await assert.rejects(h.q('select S.admin_update_booking_participant_technicians_request($1,$2,$3,$4)',[id,(await h.state(id)).updated_at,manager,[{position:1,technicianId:h.tech}]]),/ADMIN_REQUIRED/);
  await h.db.query("update platform_private.merchant_admin_grants set state='suspended' where tenant_id=$1 and login_line_user_id=$2",[h.t.id,manager]);
  await h.q("update S.notice_outbox set next_attempt_at=now()-interval '1 second' where recipient=$1",[manager]);
  assert.equal((await h.claim()).filter(r=>r.recipient===manager).length,0);
  assert.equal((await h.q('select status from S.notice_outbox where recipient=$1',[manager]))[0].status,'skipped');
 });
 test('AC-DELIVERY-002: member edits coalesce atomically for managers with the original delay and latest message, then claim once',async t=>{
  const h=await setup(t,await database()),id=await h.make();await h.fanout();
  await h.q("update S.notice_outbox set status='accepted'");
  await h.modify(id,'first edit');await h.fanout();
  const first=await h.q("select * from S.notice_outbox where booking_id=$1 and recipient=$2 and coalesce_key is not null",[id,manager]);
  assert.equal(first.length,1,'member modification must reach the bound manager');
  const ownerFirst=(await h.q("select * from S.notice_outbox where booking_id=$1 and recipient=$2 and coalesce_key is not null",[id,owner]))[0];
  assert.equal(String(first[0].next_attempt_at),String(ownerFirst.next_attempt_at));
  assert.equal((await h.claim()).length,0,'the original coalescing delay must remain in force');
  await h.modify(id,'second edit');await h.fanout();
  const latest=await h.q("select * from S.notice_outbox where booking_id=$1 and recipient=$2 and status='pending'",[id,manager]);
  assert.equal(latest.length,1);assert.equal(latest[0].id,first[0].id);assert.notEqual(latest[0].event_key,first[0].event_key);
  assert.match(latest[0].message_text,/second edit/);assert.doesNotMatch(latest[0].message_text,/first edit/);
  await h.q("update S.notice_outbox set next_attempt_at=now()-interval '1 second' where coalesce_key is not null");
  assert.equal((await h.claim()).filter(r=>r.recipient===manager).length,1);
  assert.equal((await h.claim()).filter(r=>r.recipient===manager).length,0);
 });
 test('AC-DELIVERY-003: inactive/unbound managers and lifecycle-superseded modifications never become deliverable',async t=>{
  const h=await setup(t,await database()),id=await h.make();await h.fanout();await h.q("update S.notice_outbox set status='accepted'");
  await h.modify(id,'must be superseded');
  assert.equal((await h.q("select count(*)::int n from S.notice_outbox where recipient=$1 and status='pending'",[manager]))[0].n,1);
  await h.q("update S.bookings set status='cancelled',cancelled_by=$2 where id=$1",[id,owner]);
  assert.equal((await h.q("select count(*)::int n from S.notice_outbox where recipient=$1 and coalesce_key is not null and status='pending'",[manager]))[0].n,0);
  const another=await h.make();await h.fanout();
  await h.db.query("update platform_private.merchant_notification_recipients set status='revoked' where tenant_id=$1 and login_line_user_id=$2",[h.t.id,manager]);
  assert.equal((await h.claim()).filter(r=>r.recipient===manager&&r.booking_id===another).length,0);
 });
 test('AC-DELIVERY-004: upgrading existing tenant and future template preserves queue identity and frontdesk claim guard',async t=>{
  const h=await setup(t,{...await database(),beforeRecipientDelivery:true}),id=await h.make();await h.fanout();
  const before=(await h.q('select id from S.notice_outbox order by id')).map(r=>r.id);
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../../supabase/migrations/20261118122150_frontdesk_booking_access.sql'),'utf8'));
  // The current deployed template has an expanded message limit. Exercise
  // that real upgrade variant instead of only the older 2200 fixture.
  const functions=(await h.db.query("select snapshot->'functions' items from platform_private.business_templates where version='business-v1-20261019'")).rows[0].items;
  const enqueue=functions.find(f=>f.name==='notice_enqueue');
  enqueue.definition=enqueue.definition.replaceAll('left(admin_message,2200)','left(admin_message,8000)');
  await h.db.query("update platform_private.business_templates set snapshot=jsonb_set(snapshot,'{functions}',$1::jsonb) where version='business-v1-20261019'",[JSON.stringify(functions)]);
  await h.db.exec((await h.db.query('select platform_private.business_sql($1,$2) definition',[enqueue.definition,h.s])).rows[0].definition);
  const signature=h.s+'.claim_booking_notifications(integer)';
  const resultType=(await h.db.query('select prorettype::oid result from pg_proc where oid=$1::regprocedure',[signature])).rows[0].result;
  await h.db.exec(fs.readFileSync(migrationPath,'utf8'));await h.db.exec(fs.readFileSync(migrationPath,'utf8'));
  assert.deepEqual((await h.q('select id from S.notice_outbox order by id')).map(r=>r.id),before);
  const fn=(await h.db.query('select pg_get_functiondef($1::regprocedure) definition',[signature])).rows[0].definition;
  assert.match(fn,/Frontdesk access revoked/);assert.match(fn,/notification_manager_recipients/);
  assert.match((await h.db.query('select pg_get_functiondef($1::regprocedure) definition',[h.s+'.notice_enqueue()'])).rows[0].definition,/left\(admin_message,8000\)/);
  assert.equal((await h.db.query('select prorettype::oid result from pg_proc where oid=$1::regprocedure',[signature])).rows[0].result,resultType);
  assert.ok((await h.claim()).some(r=>r.recipient===manager));
  const future=await h.approve(owner,'future-notifications');
  const futureFn=(await h.db.query('select pg_get_functiondef($1::regprocedure) definition',[future.runtime_schema+'.claim_booking_notifications(integer)'])).rows[0].definition;
  assert.match(futureFn,/notification_manager_recipients/);assert.match(futureFn,/Frontdesk access revoked/);
  assert.match((await h.db.query('select pg_get_functiondef($1::regprocedure) definition',[future.runtime_schema+'.notice_enqueue()'])).rows[0].definition,/left\(admin_message,8000\)/);
  assert.equal((await h.db.query('select * from '+future.runtime_schema+'.notification_manager_recipients')).rows.length,0,
   'a new tenant cannot inherit another merchant\'s notification manager');
  for(const role of ['anon','authenticated']){
   await h.db.exec('set role '+role);
   await assert.rejects(h.q('select * from S.notification_manager_recipients'),/permission denied/);
   await h.db.exec('reset role');
  }
  assert.equal((await h.state(id)).status,'pending');
 });
 test('AC-DELIVERY-005: worker claims only the matching technician cancellation after member cancellation',async t=>{
  const h=await setup(t,await database()),id=await h.make();
  await h.q("update S.bookings set status='cancelled',cancelled_by=$2 where id=$1",[id,owner]);
  await h.q("update S.notice_outbox set status='accepted'");
  await h.q("alter table S.notice_outbox drop constraint notice_outbox_channel_check");
  const valid='technician-v2:cancelled:0:'+'a'.repeat(32);
  const confirmed='technician-v2:confirmed:1:'+'b'.repeat(32);
  const malformed='technician-v2:cancelled:0:bad';
  for(const [channel,event] of [['technician',valid],['technician',confirmed],['technician',malformed],['member',valid]])
   await h.q("insert into S.notice_outbox(booking_id,event_key,channel,recipient,message_text) values($1,$2,$3,$4,'fixture notice')",
    [id,event,channel,recipient]);
  await h.db.exec(fs.readFileSync(path.join(__dirname,'../../../supabase/migrations/20261205162650_keep_technician_cancellation_in_dispatch.sql'),'utf8'));
  const claimed=await h.claim();
  assert.deepEqual(claimed.filter(row=>row.event_key.startsWith('technician-v2:')).map(row=>[row.channel,row.event_key]),[['technician',valid]]);
  const states=(await h.q("select channel,event_key,status from S.notice_outbox where booking_id=$1 and event_key like 'technician-v2:%'",[id]));
  assert.equal(states.filter(row=>row.status==='skipped').length,3);
  assert.equal((await h.claim()).filter(row=>row.event_key===valid).length,0,'existing lease prevents double claim');
  const future=await h.approve(owner,'future-tech-cancellations');
  const futureFn=(await h.db.query('select pg_get_functiondef($1::regprocedure) definition',[future.runtime_schema+'.claim_booking_notifications(integer)'])).rows[0].definition;
  assert.match(futureFn,/q.channel = 'technician' and q.event_key ~ '\^technician-v2:cancelled/);
 });

};
