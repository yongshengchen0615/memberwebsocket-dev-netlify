'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('AC952-012 read only the exact LINE reply transaction member confirmation receipt',async()=>{
 const {readLineReplyMemberNotices}=await import('../supabase/functions/_shared/line-reply-member-notice-records.mjs');
 const ids=Array.from({length:7},(_,i)=>'01234567-89ab-4def-8123-123456789ab'+i);
 const time='2026-12-25T09:00:00.123456+00:00';
 const pgTime='2026-12-25 09:00:00.123456+00';
 const next='2026-12-25T09:00:00.123457+00:00';
 const audit=id=>({target_id:id,created_at:time,target_type:'booking',action:'BOOKING_CONFIRMED',result:'success',
  actor_role:'system',actor_line_user_id:'system:line-quoted-reply',metadata:{source:'line-quoted-reply',previousStatus:'pending'}});
 const audits=[audit(ids[0]),{...audit(ids[1]),actor_role:'admin'},audit(ids[2]),audit(ids[3]),audit(ids[4]),audit(ids[5])];
 const notice=(id,status='accepted',overrides={})=>({booking_id:id,event_key:id+':confirmed:'+pgTime,channel:'member',created_at:time,
  accepted_at:status==='accepted'?'2026-12-25T09:00:10+00:00':null,status,...overrides});
 const notices=[notice(ids[0]),notice(ids[1]),notice(ids[2],'pending'),notice(ids[3],'accepted',{event_key:ids[3]+':confirmed:2026-12-25 09:00:00.123457+00',created_at:next}),
  notice(ids[4],'accepted',{channel:'admin'}),notice(ids[5],'accepted',{event_key:ids[5]+':modified_by_admin:'+pgTime}),notice(ids[6])];
 let fail='';
 const queried=[];
 const db={from(table){
  let data=table==='booking_audit_events'?audits:notices;let fields='';
  const q={then(ok,err){return Promise.resolve({data:data.map(row=>Object.fromEntries(fields.split(',').map(key=>[key,row[key]]))),error:fail===table?{message:'unavailable'}:null}).then(ok,err)}};
  q.select=v=>{fields=v;queried.push([table,'select',v]);return q;};
  q.in=(key,values)=>{data=data.filter(row=>values.includes(row[key]));return q;};
  q.eq=(key,value)=>{data=data.filter(row=>(key.startsWith('metadata->>')?row.metadata?.[key.slice(11)]:row[key])===value);return q;};
  q.like=(key,pattern)=>{data=data.filter(row=>row[key]?.includes(pattern.replaceAll('%','')));return q;};
  q.limit=()=>q;
  return q;
 }};
 const wanted=await readLineReplyMemberNotices(db,ids);
 assert.deepEqual([...wanted.keys()].sort(),[ids[0],ids[2]]);
 assert.deepEqual(wanted.get(ids[0]),[{status:'accepted',time:'2026-12-25T09:00:10+00:00'}]);
 assert.deepEqual(wanted.get(ids[2]),[{status:'pending',time}]);
 assert.ok(queried.every(([,method,fields])=>method!=='select'||!fields.includes('recipient')&&!fields.includes('message_text')));
 fail='notice_outbox';
 assert.equal((await readLineReplyMemberNotices(db,ids)).size,0);
 fail='booking_audit_events';
 assert.equal((await readLineReplyMemberNotices(db,ids)).size,0);
});

const actor='system:line-quoted-reply';
const tx='2026-12-25T09:00:00.123456+00:00';
const confirmed='2026-12-25T09:00:00.123459Z';
const accepted='2026-12-25T09:00:10.000001Z';
const keyTime='2026-12-25 17:00:00.123456+08';
function timesFixture(count){
 const ids=Array.from({length:count},()=>crypto.randomUUID());
 const bookings=ids.map(id=>({id,status:'confirmed',confirmed_by:actor,confirmed_at:confirmed,updated_at:accepted}));
 const audits=ids.map(target_id=>({target_id,created_at:tx,actor_line_user_id:actor,actor_role:'system',
   action:'BOOKING_CONFIRMED',result:'success',target_type:'booking',metadata:{previousStatus:'pending',source:'line-quoted-reply'}}));
 const outbox=ids.map(booking_id=>({booking_id,channel:'member',created_at:tx,event_key:booking_id+':confirmed:'+keyTime,
   status:'accepted',accepted_at:accepted}));
 const tables={bookings,booking_audit_events:audits,notice_outbox:outbox},queries=[];
 const db={from(table){
   const log={table};queries.push(log);
   let rows=tables[table];
   const q={
    select(fields){log.fields=fields;return q},
    eq(key,value){rows=rows.filter(row=>(key.startsWith('metadata->>')?row.metadata?.[key.slice(11)]:row[key])===value);return q},
    in(key,values){log.ids=values;rows=rows.filter(row=>values.includes(row[key]));return q},
    like(key,pattern){rows=rows.filter(row=>row[key].includes(pattern.replaceAll('%','')));return q},
    limit(n){log.limit=n;rows=rows.slice(0,n);return q},
    then(ok,err){
      if(db.offline===table)return Promise.reject(Error('offline')).then(ok,err);
      const data=rows.map(row=>Object.fromEntries(log.fields.split(',').map(k=>[k,row[k]])));
      return Promise.resolve({data,error:db.fail===table?{message:'unavailable'}:null}).then(ok,err);
    }
   };
   return q;
 }};
 return {ids,bookings,audits,outbox,queries,db};
}
const times=async(db,ids)=>(await import('../supabase/functions/_shared/line-reply-member-notice-records.mjs')).readVerifiedLineReplyTimes(db,ids);

test('AC952-TIME-01 uses the booking clock, and only a valid member acceptance reports a notification time',async()=>{
 const {db,ids,outbox}=timesFixture(9);
 const states=['accepted','pending','sending','failed','skipped'];
 states.forEach((status,i)=>outbox[i].status=status);
 [null,'not a timestamp','2027-02-29T11:00:00Z','2026-12-25T09:00:00.123458Z'].forEach((v,i)=>outbox[5+i].accepted_at=v);
 const response=await times(db,ids);
 assert.equal(response.size,9);
 for(const [i,id] of ids.entries())assert.deepEqual(response.get(id),{
   confirmedAt:confirmed,noticeStatus:states[i]??'sending',notifiedAt:i===0?accepted:null});
});

test('AC952-TIME-02 rejects historical ambiguity, actor or delivery mismatch and one-microsecond drift',async()=>{
 const {db,ids,bookings,audits,outbox}=timesFixture(18);
 bookings[1].status='cancelled';
 bookings[2].confirmed_by='admin';
 bookings[3].confirmed_at=null;
 bookings[4].confirmed_at='2026-12-25T09:00:00.123455Z';
 audits[5].actor_line_user_id='admin';
 audits[6].metadata.source='management-confirmation';
 audits[7].result='failed';
 audits[8].metadata.previousStatus='cancelled';
 audits[9].created_at='2026-12-25T09:00:00.123457Z';
 outbox[10].created_at='2026-12-25T09:00:00.123457Z';
 outbox[11].event_key=ids[11]+':confirmed:2026-12-25 09:00:00.123457+00';
 outbox[12].event_key=outbox[0].event_key;
 outbox[13].channel='admin';
 outbox[14].status='unknown';
 audits.push({...audits[15]});
 outbox.push({...outbox[16]});
 audits.push({...audits[17],created_at:'2026-10-01T09:00:00Z'});
 outbox.push({...outbox[17],event_key:ids[17]+':confirmed:2026-10-01 09:00:00+00',created_at:'2026-10-01T09:00:00Z'});
 const response=await times(db,ids);
 assert.deepEqual([...response.keys()],[ids[0]]);
});

test('AC952-TIME-03 uses bounded tenant reads, minimal fields and no fallback on partial or unavailable history',async()=>{
 const {db,ids,queries,outbox}=timesFixture(82);
 assert.equal((await times(db,[null,'other-tenant',42])).size,0);
 assert.equal(queries.length,0);
 const requested=ids.slice(0,81);
 assert.equal((await times(db,[...requested,...requested])).size,81);
 assert.equal(queries.length,9);
 const columns={bookings:'id,confirmed_at',booking_audit_events:'target_id,created_at',notice_outbox:'booking_id,event_key,created_at,status,accepted_at'};
 for(const q of queries){
   assert.equal(q.fields,columns[q.table]);
   assert.ok(q.ids.length<=40&&q.ids.every(id=>requested.includes(id)));
   assert.ok(q.limit>0&&q.limit<=1000);
 }
 for(const table of Object.keys(columns)){
   db.fail=table;
   assert.equal((await times(db,[ids[0]])).size,0);
 }
 db.fail=null;db.offline='notice_outbox';
 assert.equal((await times(db,[ids[0]])).size,0);
 db.offline=null;
 outbox.push(...Array(1000).fill(outbox[1]));
 assert.equal((await times(db,ids.slice(0,2))).size,0);
});
