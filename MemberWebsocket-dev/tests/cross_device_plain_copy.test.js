const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');

test('UI-456 loading and confirmation copy uses ordinary language and keeps submission protections',()=>{
 const loading=read('async-action-feedback.js');
 assert.match(loading,/請勿重複點擊，正在等待處理結果。/);
 assert.doesNotMatch(loading,/等待後端回覆/);
 const booking=read('admin/booking-admin-ux.js');
 assert.match(booking,/請勿重複點擊，正在等待處理結果。/);
 assert.match(booking,/確認後才會送出，請以系統顯示的處理結果為準。/);
 assert.match(booking,/if \(!window\.confirm\(`/);
 const benefit=read('booking/booking-benefits.js');
 assert.match(benefit,/服務完成時，系統會再次確認優惠是否符合使用條件。/);
 assert.doesNotMatch(benefit,/由後端再次驗證/);
});

test('UI-456 admin authorization explains a lawful route instead of instructing access-table edits',()=>{
 const html=read('admin/index.html');
 assert.match(html,/請聯絡總管理員完成授權後，再重新整理本頁。/);
 assert.doesNotMatch(html,/Supabase → Table Editor/);
 const app=read('admin/app.js');
 assert.match(app,/此 LINE 帳號尚未授權/);
 assert.match(app,/請聯絡總管理員確認此帳號的管理權限。/);
 assert.doesNotMatch(app,/GAS 已記錄|Admins 資料表|請檢查 Admins 的 role 與 status/);
});

test('UI-456 unsuccessful saves retain actionable warnings and no false success',()=>{
 const app=read('admin/app.js');
 for (const label of ['預約組合','最低預約金額','預約人數條件','活動票券使用期限','會員活動使用條件']) {
   assert.ok(app.includes(`未能完整儲存${label}`),label);
 }
 assert.match(app,/請勿使用此票券/);
 assert.doesNotMatch(app,/後端未保留|API 與資料庫已升級/);
 const line=read('admin/business-line-settings.js');
 assert.match(line,/尚未送出，原有設定不變。/);
 assert.doesNotMatch(line,/資料庫沒有變更|後端版本/);
 const platform=read('platform/app.js');
 assert.match(platform,/正在儲存管理設定，請稍候/);
 const desk=read('admin/frontdesk-settings/frontdesk-settings-page.js');
 assert.match(desk,/正在儲存櫃檯設定，請稍候/);
});

test('UI-456 user-visible introductory and credential copy is plain without obscuring official field names',()=>{
 const home=read('index.html');
 assert.match(home,/會員系統測試站/);
 assert.doesNotMatch(home,/Supabase Dev|獨立 LIFF|Supabase 測試站/);
 for(const file of ['admin/workspace.html','platform/index.html']){
   const html=read(file);
   assert.match(html,/憑證會安全保存，不會在畫面上顯示。/);
   assert.match(html,/Messaging API Channel ID/);
   assert.match(html,/LIFF ID/);
   assert.doesNotMatch(html,/憑證只儲存在後端/);
 }
 const recipient=read('admin/merchant-notification-self.html');
 assert.match(recipient,/登入管理端的 LINE 帳號可以不同。/);
 assert.doesNotMatch(recipient,/Provider|LIFF/);
});

test('UI-456 response messages keep DATABASE_ERROR status/code but use clear next steps',()=>{
 const responses={
   'booking-api/index.ts':'預約操作',
   'booking-contact-api/booking.ts':'預約操作',
   'booking-admin-api/index.ts':'預約管理操作',
   'booking-admin-operations/index.ts':'預約操作',
   'booking-group-api/index.ts':'預約操作',
   'grant-automation/index.ts':'操作',
   'event-ticket-links/index.ts':'操作',
   'event-ticket-extension-api/index.ts':'操作',
   'pointcard-extension-api/index.ts':'操作',
   'api/index.ts':'操作',
 };
 for(const [file,operation] of Object.entries(responses)){
   const text=read('supabase/functions/'+file);
   assert.match(text,new RegExp('ApiError\\(500,\\s*"DATABASE_ERROR",\\s*"目前無法確認'+operation+'結果，請先查看紀錄，避免重複操作。"'),file);
   assert.doesNotMatch(text,/"DATABASE_ERROR",\s*"資料庫暫時無法完成/,file);
 }
});

test('UI-456 configuration failures retain code and tell the person how to recover without developer terminology',()=>{
 const member=read('member-system.js');
 assert.match(member,/clientError\('CONFIG_ERROR', '平台連線網址尚未設定，請聯絡總管理員。'\)/);
 assert.match(member,/clientError\('AUTH_REQUIRED', '無法確認 LINE 登入身分，請重新開啟原入口；若仍無法登入，請聯絡店家或管理員。'\)/);
 assert.doesNotMatch(member,/clientError\('[^']+', '[^']*(Supabase|Edge Function|ID token|openid scope)/);
 const booking=read('booking/common.js');
 assert.match(booking,/clientError\('CONFIG_INVALID', '預約服務入口與平台設定不一致，請聯絡店家。'\)/);
 assert.doesNotMatch(booking,/clientError\('[^']+', '[^']*Supabase/);
 for(const f of ['platform/app.js','admin/frontdesk-settings/frontdesk-settings-page.js','admin/client-title-shortcut.js']){
  assert.doesNotMatch(read(f),/new Error\('[^']*API 設定不正確/);
 }
 for(const f of ['admin/merchant-admin-request.js','admin/merchant-notification-self.js','admin/notification-recipient-link.js','admin/native-admin-workbench.js']){
   assert.doesNotMatch(read(f),/Error\('[^']*(openid scope|ID token|API 設定不正確)/,f);
 }
});

test('UI-456 published operating screens avoid server jargon while preserving truthful retry and access warnings',()=>{
 const paths=['platform/index.html','platform/shared-frontdesk-settings.js','platform/app.js','frontdesk/app.js','admin/index.html','admin/booking-panel-core.js','admin/booking-risk.js','admin/workspace.html','admin/frontdesk-settings/frontdesk-settings-page.js','admin/native-admin-workbench.js','admin/ticket-visibility.js','admin/business-line-settings.js','admin/client-title-shortcut.js','admin/merchant-notification-recipients.js','admin/frontdesk-settings.js'];
 for(const file of paths)assert.doesNotMatch(read(file),/伺服器/,file);
 assert.match(read('admin/booking-panel.js'),/copyAsset\.searchParams\.set\('plain-copy', '20261225-3'\)/);
 assert.match(read('frontdesk/app.js'),/無法確認操作結果，請重試相同操作。/);
 assert.match(read('admin/booking-panel-core.js'),/設定已有更新；本頁草稿已保留。請先記下變更並重新載入，避免覆寫他人修改。/);
 assert.match(read('admin/business-line-settings.js'),/重新核對的資料與剛才儲存的設定不一致；請重試相同操作，避免覆蓋資料。/);
 assert.match(read('platform/index.html'),/到期後管理員與用戶都無法使用；恢復權限不會延長期限/);
});

test('UI-456 ordinary service errors and notification feedback use plain language without changing status codes',async()=>{
 const root='supabase/functions/';
 const {bookingAdminDatabaseError}=await import('../supabase/functions/_shared/booking-admin-database-error.mjs');
 for (const code of ['57014','55P03'])assert.deepEqual(bookingAdminDatabaseError({code}),{
  status:503,code:'BOOKING_DATABASE_BUSY',message:'系統暫時忙碌，請先重新整理確認預約狀態，再決定是否重試。'});
 const api=read(root+'api/index.ts');
 assert.match(api,/目前不支援此操作，請重新整理後再試。/);
 assert.match(api,/目前的網站入口未獲授權使用會員服務，請從店家提供的入口開啟。/);
 assert.match(read(root+'grant-automation/index.ts'),/發放已成功，但 LINE 通知尚未設定。/);
 assert.match(read(root+'_shared/platform-crypto.mjs'),/CREDENTIAL_STORAGE_UNAVAILABLE', '目前無法安全讀取或保存 LINE 設定，請聯絡平台管理員。'/);
 for(const f of ['api/index.ts','booking-api/index.ts','booking-admin-api/index.ts','booking-receipt-api/index.ts','_shared/auth-contract.ts','_shared/business-runtime.ts','_shared/platform-handler.mjs'])
   assert.doesNotMatch(read(root+f),/Supabase server 設定尚未完成|不支援的 API action|此網站來源未被允許使用會員 API|伺服器憑證/);
});
