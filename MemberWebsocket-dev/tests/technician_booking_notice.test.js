const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const handler=()=>import('../supabase/functions/booking-line-notifications/technician-notice.mjs');
const composer=()=>import('../supabase/functions/booking-line-notifications/delivery.ts');
const id='29041993-9847-46ba-a575-998624bf4a7c';
const current={recipientId:'U'+'a'.repeat(32),
 token:'technician-only-token',message_text:'秘密備註 / 0912345678 / 王小明',contactName:'私人姓名',
 card:{kind:'confirmed',startAt:'2099-04-01 23:30',endAt:'2099-04-02 01:30'}};

test('technician OA uses the frontdesk confirmation Flex layout, only assigned hours and the stable retry UUID',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();const calls=[];
 const {buildBookingFlexMessage}=await composer();
 const frontdesk=buildBookingFlexMessage({id,recipient:current.recipientId,channel:'admin',attempt_count:1,
  message_text:'【櫃檯確認預約】\n日期：2099-04-01 ～ 2099-04-02\n時段：23:30–隔日 01:30（台北時間）'});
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
  const payload=JSON.parse(opts.body);
  assert.equal(payload.to,current.recipientId);
  assert.equal(payload.messages.length,1);
  const card=payload.messages[0];
  assert.equal(card.type,'flex');
  assert.equal(card.contents.header.backgroundColor,frontdesk.contents.header.backgroundColor);
  assert.deepEqual(card.contents.body,frontdesk.contents.body,'reuse the same date/time card');
  assert.match(card.altText,/櫃檯確認預約.*23:30.*隔日 01:30/);
  assert.match(JSON.stringify(card.contents.header),/技師預約通知/);
  assert.doesNotMatch(JSON.stringify(card),/秘密備註|0912345678|王小明|私人姓名|technician-only-token|bookingId|查看／處理預約|複製預約內容|確定預約|https:/);
 }
});
test('same-day technician Flex displays the date once and clearly labels Taipei time',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();
 let sent;
 const result=await deliverTechnicianBookingNotice(id,{...current,card:{...current.card,bookingName:'陳先生',startAt:'2099-04-01 10:00',endAt:'2099-04-01 11:30'}},async(_url,opts)=>{
  sent=JSON.parse(opts.body).messages[0];
  return new Response(null,{status:200});
 });
 assert.equal(result.accepted,true);
 assert.equal(sent.altText,'櫃檯確認預約｜2099-04-01｜10:00–11:30（台北時間）');
 assert.match(JSON.stringify(sent.contents),/預約人.*陳先生/);
 assert.doesNotMatch(JSON.stringify(sent.contents),/隔日|技師預約已確認/);
});
test('missing pairing or invalid technical metadata never attempts any send',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();let count=0;
 for(const invalid of [null,{...current,token:''},{...current,recipientId:'unverified'},
  {...current,card:{...current.card,startAt:'王小明'}},
  {...current,card:{...current.card,endAt:current.card.startAt}},{...current,card:{...current.card,kind:'pending'}}]){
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
 assert.match(branch,/if \(current\.data\?\.leaseExpired===true\) return;[\s\S]*if \(!current\.data\)/);
 assert.match(branch,/if \(!Number\.isFinite\(current\.data\.leaseUntil\) \|\| current\.data\.leaseUntil<=Date\.now\(\)\) return;[\s\S]*deliverTechnicianBookingNotice/);
 assert.match(branch,/finish_booking_notification/);
 assert.match(branch,/deliverTechnicianBookingNotice\(job.id,current.data\)/);
 assert.doesNotMatch(branch,/job\.message_text|MEMBER_CHANNEL|ADMIN_CHANNEL|phone|members|participant/i);
});

test('cancelled card includes unnamed booking-safe details and coworker schedules without contact phones or coworker notes',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();
 let sent;
 const result=await deliverTechnicianBookingNotice(id,{...current,card:{...current.card,
  kind:'cancelled',bookingName:'陳小姐',items:['腳底 40 分'],note:'請輕一點（調整日期 2099-04-05） ０９１２－３４５－６７８',
  phone:'0911000000',contactPhone:'+886 911 200 000',
  coworkers:[{name:'阿梅',items:['身體 60 分'],startAt:current.card.startAt,endAt:current.card.endAt,
    note:'同事私人備註',phone:'0911345679'}],
 }},async(_url,opts)=>{sent=JSON.parse(opts.body).messages[0];return new Response(null,{status:200});});
 assert.equal(result.accepted,true);
 assert.match(sent.altText,/^用戶已取消預約/);
 const view=JSON.stringify(sent.contents);
 for(const label of ['用戶已取消預約','陳小姐','腳底 40 分','請輕一點','2099-04-05','共同技師','阿梅','身體 60 分','隔日 01:30'])
  assert.ok(view.includes(label),label);
 assert.doesNotMatch(view,/0912345678|0912.?345.?678|０９１２|0911000000|886 911|同事私人備註|0911345679|https:\/\//);
});

test('admin confirmation distinguishes the sender while preserving technician LINE privacy',async()=>{
 const {deliverTechnicianBookingNotice}=await handler();
 let sent;
 const result=await deliverTechnicianBookingNotice(id,{...current,card:{...current.card,kind:'admin-confirmed',
  bookingName:'陳先生',items:['腳底'],phone:'0912345678'}},async(_url,opts)=>{
  sent=JSON.parse(opts.body).messages[0];
  return new Response(null,{status:200});
 });
 assert.equal(result.accepted,true);
 assert.match(sent.altText,/^管理端確認預約/);
 assert.match(JSON.stringify(sent.contents),/陳先生.*腳底/);
 assert.doesNotMatch(JSON.stringify(sent),/0912345678|櫃檯確認預約/);
});
