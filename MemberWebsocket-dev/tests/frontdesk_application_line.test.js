const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const base=path.resolve(__dirname,'..');
const source=file=>readFileSync(path.join(base,file),'utf8');

test('AC-001: applicant LINE message originates in LIFF, never from the merchant bot Push API',()=>{
 const handler=source('supabase/functions/_shared/frontdesk-handler.mjs');
 assert.doesNotMatch(handler,/sendFrontdeskApplicationLineMessage|lineApplicationMessage|bot\/message\/push/);
 assert.ok(handler.includes("/bot/profile/'+identity.lineUserId"),'existing OA friend verification is preserved');
 assert.match(handler,/platform_frontdesk_request/,'application still persists server-side pending state');
 const app=source('frontdesk/app.js');
 assert.match(app,/sendFrontdeskApplicationFromCurrentChat\(result\.staff\)/);
 assert.match(app,/sdk\.sendMessages\(\[\{type:'text',text:frontdeskApplicationText\(\)\}\]\)/);
 assert.doesNotMatch(app,/lineApplicationMessage|line\.me\/R\/oaMessage\//);
});

test('AC-002: explicit reverification chat is guarded by LINE 1:1 chat, OA configuration and chat_message.write consent',()=>{
 const app=source('frontdesk/app.js');
 assert.match(app,/person\?\.status!=='pending'/);
 assert.match(app,/frontdeskPolicy\?\.oaId/);
 assert.match(app,/sdk\?\.isInClient\?\.\(\)/);
 assert.match(app,/context\?\.type!=='utou'/);
 assert.match(app,/context\.scope\.includes\('chat_message\.write'\)/);
 assert.match(app,/sdk\.permission\?\.query\?\.\('chat_message\.write'\)/);
 assert.match(app,/permission\?\.state!=='granted'/);
});

test('AC-003: first entry persists the application before reading pending status and never sends a personal chat',()=>{
 const app=source('frontdesk/app.js');
 const start=app.indexOf('if(applyOnEntry&&isJoinEntry&&!data.staff');
 const end=app.indexOf('if(data.notificationRoute)',start);
 assert.ok(start>0&&end>start);
 const automatic=app.slice(start,end);
 assert.match(automatic,/await request\('frontdesk\.apply',\{\},true\)/);
 assert.match(automatic,/await request\('frontdesk\.apply'[\s\S]+?data=await request\('frontdesk\.bootstrap'/);
 assert.match(automatic,/尚未確認送審結果/);
 assert.doesNotMatch(automatic,/sendFrontdeskApplicationFromCurrentChat|sendMessages|location\.replace|已送出訊息/);
 const explicitStart=app.indexOf("'重新驗證櫃檯官方帳號'");
 const explicitEnd=app.indexOf("account.append(b);",explicitStart);
 assert.ok(explicitStart>0&&explicitEnd>explicitStart);
 const explicit=app.slice(explicitStart,explicitEnd);
 assert.match(explicit,/b\.onclick=[\s\S]+?const result=await request\('frontdesk\.apply'\)[\s\S]+?await sendFrontdeskApplicationFromCurrentChat\(result\.staff\)/);
 assert.match(explicit,/delivery==='sent'\?'已完成官方帳號驗證並送出訊息。?|delivery==='sent'\?'已完成官方帳號驗證並送出訊息；/);
});

test('AC-004: sender text does not leak user identifiers, credentials or access grants',()=>{
 const app=source('frontdesk/app.js');
 const start=app.indexOf('function frontdeskApplicationText()');
 const end=app.indexOf('async function sendFrontdeskApplicationFromCurrentChat',start);
 assert.ok(start>=0&&end>start);
 const text=app.slice(start,end);
 assert.match(text,/櫃檯人員權限申請/);
 assert.match(text,/等待商家管理員審核/);
 assert.doesNotMatch(text,/idToken|channelAccessToken|lineUserId|permissionMode|已核准/);
});

test('AC-005: LINE app cannot auto-send to an arbitrary OA from external or unrelated contexts',()=>{
 const app=source('frontdesk/app.js');
 assert.match(app,/context\?\.type!=='utou'/);
 assert.doesNotMatch(app,/liff\.shareTargetPicker|window\.open\(.+oaMessage/);
 assert.match(app,/已完成官方帳號驗證，請聯絡管理員確認新的申請狀態/);
 assert.equal([...app.matchAll(/sendFrontdeskApplicationFromCurrentChat\(result\.staff\)/g)].length,1);
});
