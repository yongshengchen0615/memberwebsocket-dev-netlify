const {test}=require('node:test'),assert=require('node:assert/strict');
test('default/borrowed shared OA jobs omit customer and appointment metadata, link only to the verified tenant entrance',async()=>{
 const {sharedFrontdeskDeliveryJob}=await import('../supabase/functions/booking-line-notifications/shared-frontdesk-notice.mjs');
 const fixture={id:'async-job',recipient:'U'+'a'.repeat(32),attempt_count:1,booking_id:'private-booking',event_key:'this-is-a-private-event',
  copyText:'secret',message_text:'王小姐 0912345678 預約 2099-04-01 16:00 附件：私密'};
 const data=sharedFrontdeskDeliveryJob(fixture,{liffId:'2010555555-frontdesk',business:'my-store',permissionMode:'review'});
 assert.deepEqual(data,{
  id:fixture.id,recipient:fixture.recipient,attempt_count:1,channel:'frontdesk',
  message_text:'【櫃檯預約通知】\n請開啟你所屬商家的櫃檯頁面查看。',
  frontdeskCanReview:true,frontdeskUri:'https://liff.line.me/2010555555-frontdesk?business=my-store',
 });
 assert.equal(sharedFrontdeskDeliveryJob(fixture,{liffId:'https://untrusted.test',business:'a/b'}).frontdeskUri,undefined);
 assert.equal(sharedFrontdeskDeliveryJob(fixture,{permissionMode:'notify_only'}).frontdeskCanReview,false);
});
