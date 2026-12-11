const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
let server,base;
test.beforeAll(async()=>{server=http.createServer((req,res)=>{
 if(req.url==='/sync.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(path.resolve(__dirname,'../../member-system.js')));}
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><meta charset="UTF-8"><body><output id="value"></output></body>');
});await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
test('BUSINESS_SYNC — actual browser runtime refreshes two authorized views, preserves another shop and stops cleanly',async({context})=>{
 const authority={'shop-a':{revision:'1',value:'A initial'},'shop-b':{revision:'1',value:'B initial'}},calls=[];
 const pages=[],requestsByPage=[];
 try{
  for(const business of ['shop-b','shop-a','shop-a']){
   const page=await context.newPage();pages.push(page);const pageCalls=[];requestsByPage.push(pageCalls);await page.clock.install({time:new Date('2026-10-20T00:00:00Z')});
   await page.route('https://fixture.supabase.co/**',async route=>{
    const body=route.request().postDataJSON();calls.push(body);pageCalls.push(body);const state=authority[body.business];
    if(!state)return route.fulfill({status:403,json:{ok:false,error:{code:'BUSINESS_FORBIDDEN'}}});
    return route.fulfill({json:{ok:true,data:body.action==='admin.sync.status'?{revision:state.revision,pendingTechnicianReviewCount:state.pendingTechnicianReviewCount??null}:{value:state.value}}});
   });
   await page.goto(base+'/');await page.addScriptTag({url:base+'/sync.js'});
   // install() keeps time flowing. Freeze each independent tab before starting
   // subscriptions so wall time cannot add another tab's probe to our counts.
   await page.clock.pauseAt(new Date('2026-10-20T00:01:00Z'));
   await page.evaluate(async business=>{
    const fetch=window.fetch.bind(window);window.pendingSyncRequests=0;
    window.fetch=async(...args)=>{window.pendingSyncRequests++;try{return await fetch(...args);}finally{window.pendingSyncRequests--;}};
    window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-token'};
    window.cfg={business,realtimeEnabled:true,supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic',adminLiffId:'admin',memberLiffId:'member'};
    await window.MemberSystem.signIn(window.cfg,'admin');
    window.pendingTechnicianReviewCount=undefined;
    window.addEventListener('member-system:technician-review-count',event=>{
     if(event.detail.business===business)window.pendingTechnicianReviewCount=event.detail.count;
    });
    window.stopSync=window.MemberSystem.subscribeRealtime(window.cfg,'admin',async()=>{
     const data=await window.MemberSystem.request(window.cfg,'admin','synthetic-token','admin.bootstrap',{business});document.querySelector('#value').textContent=data.value;
    });
   },business);
   await page.bringToFront();await page.clock.runFor(1);await expect(page.locator('#value')).toHaveText(authority[business].value);
  }
  const priorBootstraps=requestsByPage[2].filter(r=>r.action==='admin.bootstrap').length;
  authority['shop-a'].pendingTechnicianReviewCount=5;
  await pages[2].clock.runFor(30001);
  await expect.poll(()=>pages[2].evaluate(()=>window.pendingTechnicianReviewCount)).toBe(5);
  expect(requestsByPage[2].filter(r=>r.action==='admin.bootstrap')).toHaveLength(priorBootstraps);
  expect(await pages[0].evaluate(()=>window.pendingTechnicianReviewCount)).toBeNull();
  authority['shop-a']={revision:'2',value:'A changed'};
  await pages[2].clock.runFor(30000);await expect(pages[2].locator('#value')).toHaveText('A changed');
  await pages[1].bringToFront();await pages[1].clock.runFor(1);await expect(pages[1].locator('#value')).toHaveText('A changed');
  const before=calls.filter(c=>c.business==='shop-b'&&c.action==='admin.bootstrap').length;
  await pages[0].bringToFront();await pages[0].clock.runFor(30001);await expect(pages[0].locator('#value')).toHaveText('B initial');
  expect(calls.filter(c=>c.business==='shop-b'&&c.action==='admin.bootstrap')).toHaveLength(before);
  await pages[2].bringToFront();await pages[2].clock.runFor(1);
  // A request sent before unsubscribe may still reach the fixture afterwards;
  // drain that request before measuring whether unsubscribe starts new ones.
  await expect.poll(()=>pages[2].evaluate(()=>window.pendingSyncRequests)).toBe(0);
  await pages[2].evaluate(()=>window.stopSync());
  // Two tabs belong to shop-a; stopping the third tab must not stop the second tab.
  // Assert only this page's outgoing probes, not those of the other active tab.
  const stoppedPageRequests=()=>requestsByPage[2].filter(c=>c.business==='shop-a'&&c.action==='admin.sync.status');
  const probes=stoppedPageRequests().length;await pages[2].clock.runFor(60000);
  expect(stoppedPageRequests()).toHaveLength(probes);
 }finally{for(const page of pages)await page.close();}
});
