const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const handler=()=>import('../supabase/functions/booking-line-notifications/technician-notice.mjs');
const id='29041993-9847-46ba-a575-998624bf4a7c';
const current={recipientId:'U'+'a'.repeat(32),startAt:'2099-04-01 23:30',endAt:'2099-04-02 01:30',
 token:'technician-only-token',message_text:'秘密備註 / 0912345678 / 王小明',contactName:'私人姓名'};
test('technician OA sends only assigned hours and stable outbox retry UUID',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();const calls=[];
 const send=async(url,opts)=>{calls.push({url,opts});return calls.length===1?new Response(null,{status:503}):
  new Response(null,{status:409,headers:{'x-line-accepted-request-id':'provider-existing'}});};
 const first=await deliverTechnicianBookingNotice(id,current,send);
 const next=await deliverTechnicianBookingNotice(id,current,send);
 assert.equal(first.retryable,true);assert.equal(next.accepted,true);
 assert.equal(next.lineRequestId,'provider-existing');
 for(const {url,opts} of calls){
  assert.equal(url,'https://api.line.me/v2/bot/message/push');
  assert.equal(opts.headers.Authorization,'Bearer technician-only-token');
  assert.equal(opts.headers['X-Line-Retry-Key'],id);
  assert.equal(opts.redirect,'error');
  assert.deepEqual(JSON.parse(opts.body),{to:current.recipientId,
   messages:[{type:'text',text:'【技師預約已確認】\n預約時段：2099-04-01 23:30 ～ 2099-04-02 01:30'}]});
 }
});
test('missing pairing or invalid technical metadata never attempts any send',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();let count=0;
 for(const invalid of [null,{...current,token:''},{...current,recipientId:'unverified'},
  {...current,startAt:'王小明'},{...current,endAt:current.startAt}]){
  assert.equal((await deliverTechnicianBookingNotice(id,invalid,async()=>{count++;})).accepted,false);
 }
 assert.equal(count,0);
});
test('tech dispatch neither falls back to member/admin token nor enriches customer details',()=>{
 const src=fs.readFileSync(path.resolve(__dirname,'../supabase/functions/booking-line-notifications/index.ts'),'utf8');
 const start=src.indexOf("if (job.channel==='technician')");
 const end=src.indexOf("if (job.channel === 'admin' ? config.data",start);
 assert.ok(start>0 && end>start);
 const branch=src.slice(start,end);
 assert.match(branch,/platform_technician_booking_delivery/);
 assert.match(branch,/finish_booking_notification/);
 assert.match(branch,/deliverTechnicianBookingNotice\(job.id,current.data\)/);
 assert.doesNotMatch(branch,/job\.message_text|MEMBER_CHANNEL|ADMIN_CHANNEL|phone|members|participant/i);
});
