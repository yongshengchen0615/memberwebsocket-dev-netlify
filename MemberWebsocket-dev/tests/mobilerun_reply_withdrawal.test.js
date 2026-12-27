const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
test('AC952-WITHDRAW-001: merchant and platform settings expose no retired recognition controls or receipt actions',()=>{
 const platform=read('platform/mobilerun-settings.js'),admin=read('admin/booking-panel-core.js');
 assert.doesNotMatch(platform,/reply\.read|reply\.save|reply\.label|mobilerun-reply-section|回覆文字紀錄|屬於確認預約的文字/);
 assert.match(platform,/LINE 預約回覆辨識/);
 assert.match(platform,/recognition\.save/);
 assert.match(platform,/relay-evidence-review\.js/);
 assert.match(admin,/lineReplyTimes/);
 assert.doesNotMatch(admin,/relay-evidence-review|mobilerun\.evidence|辨識紀錄|屬於確認預約的文字/);
 assert.doesNotMatch(admin,/bookingReplySettings|platform\.mobilerun\.reply\.|booking-line-reply-confirmed/);
 // Preserve ordinary forwarding, quota control, and the existing booking card.
 assert.match(platform,/LINE 預約轉傳/);
 assert.match(platform,/重新讀取/);
 assert.match(platform,/儲存/);
 assert.match(platform,/扣除/);
 assert.match(admin,/預約/);
});
test('AC952-WITHDRAW-002: stale recognition calls cannot reach the retired settings and label RPCs',()=>{
 const handler=read('supabase/functions/_shared/platform-handler.mjs');
 assert.doesNotMatch(handler,/db\.rpc\('platform_mobilerun_reply_(?:settings|review_label)'/);
 assert.match(handler,/RELAY_REPLY_RETIRED/);
});
