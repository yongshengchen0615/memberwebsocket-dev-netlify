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
