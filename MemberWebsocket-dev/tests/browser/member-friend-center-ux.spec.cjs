const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),base='https://friend-ui.test';
const memberCode='MEMBER-000000000000000000000000002';
async function start(page,{listErrors=0,width=320,practice=false}={}){
 await page.setViewportSize({width,height:568});
 await page.addInitScript(({memberCode,listErrors,practice})=>{
  let listCalls=0;
  if(practice)window.MemberNativeFriendsTutorialEnabled=true;
  window.friendCalls=[];
  window.MemberSystem={getSession:()=>({config:{business:'fixture-shop'},idToken:'synthetic-session'}),
   request:async(_config,_surface,_token,action,payload)=>{
    window.friendCalls.push({action,payload});
    if(action==='member.friend.list'){
     if(listCalls++<listErrors)throw Error('Fixture retry');
     return {friends:[{memberCode:'MEMBER-003',displayName:'已加入的朋友',status:'accepted'},
      {memberCode,displayName:'新收到的好友邀請',status:'pending',incoming:true}]};
    }
    if(action==='member.friend.lookup')return {memberCode,displayName:'找到的好友'};
    if(action==='member.friend.request')return {status:'pending'};
    throw Error('Unexpected fixture action '+action);
   }};
  document.addEventListener('DOMContentLoaded',()=>{
   document.documentElement.style.fontSize='150%';
   document.getElementById('memberView').classList.remove('hidden');
   document.getElementById('loadingView').classList.add('hidden');
   window.dispatchEvent(new CustomEvent('member-profile-ready',{detail:{profile:{lineUserId:'synthetic-member',memberCode:'MEMBER-001',profileComplete:true}}}));
  });
 },{memberCode,listErrors,practice});
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==base||route.request().method()!=='GET')return route.abort();
  const name=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
  const asset=path.resolve(root,'.'+name);
  if(!asset.startsWith(root+path.sep)||!fs.existsSync(asset))return route.fulfill({status:404});
  if(name==='/member/index.html'){
   const html=fs.readFileSync(asset,'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,tag=>tag.includes('./member-friends.js')?tag:'');
   return route.fulfill({contentType:'text/html',body:html});
  }
  return route.fulfill({path:asset,contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':undefined});
 });
 await page.goto(base+'/member/');
 const trigger=page.locator('#openMemberFriends');
 if(practice){await expect(trigger).toBeVisible();expect(await page.evaluate(()=>window.MemberNativeFriendsPractice.start(()=>true))).toBe(true);}
 await trigger.click();
 return {trigger,dialog:page.getByRole('dialog',{name:'好友中心'})};
}

for(const width of [320,390])test('friend center opens without raising the mobile keyboard and keeps incoming requests easy to find at '+width+'px',async({page},info)=>{
 const {trigger,dialog}=await start(page,{width});
 await expect(dialog).toBeVisible();
 await expect(dialog.locator('li')).toHaveCount(2);
 const rows=await dialog.locator('li').allInnerTexts();
 expect(rows[1]).toContain('已加入的朋友');
 expect(rows.join(' ')).not.toContain('MEMBER-');
 if(process.env.FRIEND_UI_CAPTURE==='1')await page.screenshot({path:info.outputPath('friend-center-'+width+'-large.png')});
 await expect(dialog.getByRole('heading',{name:'好友中心',exact:true})).toBeFocused();
 await expect(dialog.getByRole('listitem').first()).toContainText('收到好友邀請');
 await expect(dialog.getByRole('listitem').first().getByRole('button',{name:'暫不接受',exact:true})).toHaveAttribute('data-operation','remove');
 expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await page.keyboard.press('Escape');
 await expect(dialog).toBeHidden();
 await expect(trigger).toBeFocused();
});

test('friend center retries the list in place without clearing the lookup draft or sending an invitation',async({page})=>{
 const {dialog}=await start(page,{listErrors:1});
 const input=dialog.getByRole('textbox',{name:'好友的會員編號'});
 await input.fill(memberCode);
 await dialog.getByRole('button',{name:'重新載入好友',exact:true}).click();
 await expect(input).toHaveValue(memberCode);
 await expect(dialog.locator('li')).toHaveCount(2);
 await input.press('Enter');
 await expect(dialog.getByRole('status').filter({hasText:'找到的好友'})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'送出邀請',exact:true})).toBeFocused();
 expect(await dialog.locator('#friendStatus').innerText()).not.toContain(memberCode);
 expect(await page.evaluate(()=>window.friendCalls.map(x=>x.action))).toEqual(['member.friend.list','member.friend.list','member.friend.lookup']);
 await page.keyboard.press('Enter');
 await expect(dialog.getByRole('status').filter({hasText:'邀請已送出'})).toBeVisible();
 expect(await page.evaluate(()=>window.friendCalls.filter(x=>x.action==='member.friend.request'))).toEqual([{action:'member.friend.request',payload:{memberCode}}]);
});


test('R3 original friend center practices lookup, send, accept, remove, block and unblock without member requests',async({page})=>{
 const {dialog,trigger}=await start(page,{practice:true,width:320});
 await expect(dialog).toBeVisible();
 await expect(dialog.locator('#memberFriendListStatus')).toContainText('教學');
 const input=dialog.getByRole('textbox',{name:'好友的會員編號'});
 await input.fill('UNKNOWN-TEST');await input.press('Enter');
 await expect(dialog.locator('#friendStatus')).toContainText('找不到');
 await input.fill('PRACTICE-NEW');await input.press('Enter');
 await expect(dialog.getByRole('button',{name:'送出邀請',exact:true})).toBeVisible();
 await dialog.getByRole('button',{name:'送出邀請',exact:true}).click();
 await expect(dialog.locator('#friendStatus')).toContainText('邀請已送出');
 await expect(dialog.locator('#memberFriendList')).not.toContainText('PRACTICE-');
 const outgoing=dialog.locator('li').filter({has:page.getByText('練習好友',{exact:true})});
 await expect(outgoing).toContainText('等待對方接受');
 await outgoing.getByRole('button',{name:'取消邀請'}).click();await expect(outgoing).toHaveCount(0);
 const incoming=dialog.locator('li').filter({hasText:'練習好友（收到邀請）'});
 await incoming.getByRole('button',{name:'接受',exact:true}).click();await expect(incoming).toContainText('已加好友');
 await incoming.getByRole('button',{name:'封鎖',exact:true}).click();await expect(incoming).toContainText('已封鎖');
 await incoming.getByRole('button',{name:'解除封鎖'}).click();await expect(incoming).toHaveCount(0);
 const existing=dialog.locator('li').filter({hasText:'練習好友（已加入）'});
 await existing.getByRole('button',{name:'移除',exact:true}).click();await expect(existing).toHaveCount(0);
 expect(await page.evaluate(()=>window.friendCalls)).toEqual([]);
 await page.keyboard.press('Escape');await expect(dialog).toBeHidden();await expect(trigger).toBeFocused();
 await trigger.click();await expect(dialog.locator('li')).toHaveCount(2);
 expect(await page.evaluate(()=>window.friendCalls.map(x=>x.action))).toEqual(['member.friend.list']);
});
