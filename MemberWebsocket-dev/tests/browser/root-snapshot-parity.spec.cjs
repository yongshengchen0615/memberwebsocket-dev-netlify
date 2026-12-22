const { test, expect } = require('playwright/test');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const root = path.resolve(__dirname,'../..');
let server, base;
test.beforeAll(async () => {
  server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const name=path.resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
    if(!name.startsWith(root+path.sep)||!fs.existsSync(name)||!fs.statSync(name).isFile()){
      res.writeHead(404); return res.end();
    }
    res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'application/json'});
    return res.end(fs.readFileSync(name));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async () => new Promise(resolve=>server.close(resolve)));

for (const feature of ['points', 'events', 'calendar', 'none', 'points-live', 'closed-technicians', 'prepare-technicians', 'forged-preparation', 'closed-features', 'prepare-features', 'forged-features']) {
  test('AC-ROOT-SNAPSHOT-001: workbench snapshot eligibility with only '+feature, async ({page}) => {
    const business = 'native-snapshot-parity';
    const features = {booking:true, membership:false, points:false, events:false, calendar:false,frontdesk:feature==='points'};
    const live = feature === 'points-live';
    const prep = feature === 'prepare-technicians';
    const prepFeatures = feature === 'prepare-features';
    const mismatch = feature === 'forged-preparation' || feature === 'forged-features';
    const closedFeatures = ['closed-features','prepare-features','forged-features'].includes(feature);
    if (closedFeatures) features.booking=false;
    const closedTechnicians = feature === 'closed-technicians' || prep || mismatch;
    if (closedTechnicians) features.technician=false;
    else if (!closedFeatures && feature !== 'none') features[live?'points':feature] = true;
    let revision = '1';
    if (live) await page.clock.install();
    const seen = [];
    await page.route(/^https:\/\//,route=>route.abort());
    await page.addInitScript(({business,prep,prepFeatures}) => {
      const sessionExpiresAt = new Date(Date.now()+120000).toISOString();
      const value = {business,surface:'admin'};
      if(prep||prepFeatures) sessionStorage.setItem('platform-native-workbench-handoff-v1', JSON.stringify({...value,
        handoff:'a'.repeat(64),expiresAt:sessionExpiresAt,...(prep?{prepareTechnicians:true}:{prepareFeatures:true})}));
      else sessionStorage.setItem('platform-native-workbench-session-v1', JSON.stringify({...value,
        session:'d'.repeat(64), sessionExpiresAt}));
    }, {business,prep,prepFeatures});
    await page.route(/\/config(?:\/config)?\.json(?:\?|$)/, route => route.fulfill({json:{
      supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
      supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
    }}));
    await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
      body:'window.liff={init:()=>{window.unexpectedMerchantLogin=true; throw Error("unexpected merchant login");}};'}));
    await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'text/javascript',body:''}));
    await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
      const body = route.request().postDataJSON();
      seen.push(body);
      const ok=data=>route.fulfill({json:{ok:true,data},headers:{'Access-Control-Allow-Origin':base}});
      if(body.action==='platform.admin-login.public') return ok({adminLiffId:'2010791619-admin',version:1});
      if(body.action==='platform.business.public') return ok({business,name:'合成商家',features});
      if(body.action==='platform.root.merchant-workbench.exchange'){
        expect(body).toEqual({action:body.action,business,surface:'admin',handoff:'a'.repeat(64)});
        return ok({business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString()});
      }
      expect(body).toMatchObject({business,surface:'admin',workbenchSession:'d'.repeat(64)});
      expect(body).not.toHaveProperty('idToken');
      if(body.action==='admin.sync.status') {
        if(revision==='revoked') return route.fulfill({status:401,
          json:{ok:false,error:{code:'WORKBENCH_SESSION_INVALID'}},headers:{'Access-Control-Allow-Origin':base}});
        return ok({revision});
      }
      if(body.action==='admin.bootstrap') return ok({authorization:'platform-root',business:{slug:business,name:'合成商家'},
        role:'總管理員',features,configurableFeatures:{booking:true,membership:true,points:true,events:true,eventDefinitions:true,activityDefinitions:true},memberPage:{page:1,pageSize:100,total:0,totalPages:1},syncRevision:revision,stats:{todayEntryCount:revision==='1'?7:9},
        bookingSummary:{pendingCount:revision==='1'?2:4,accessibleReceiptPendingCount:feature==='none'||closedTechnicians?0:3},
        members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
      if(body.action==='admin.booking.manage.bootstrap'||body.action==='admin.booking.resources.bootstrap')
        return ok({services:[],technicians:[],config:{},settings:{},bookings:[]});
      if(body.action==='admin.booking.pending-confirmations') return ok({bookings:[],rejectionReasons:[]});
      if(body.action==='admin.booking.receipt.list') return ok({submissions:[],accessibleRecords:[],receipts:[]});
      return route.fulfill({status:403,json:{ok:false,error:{code:'FIXTURE_NOT_ALLOWED'}},headers:{'Access-Control-Allow-Origin':base}});
    });
    await page.goto(base+'/admin/?business='+business+'&platformWorkbench=1'+(prepFeatures||feature==='forged-features'?'&prepareFeatures=1':prep||mismatch?'&feature=technician&prepareTechnicians=1':''),{waitUntil:'domcontentloaded'});
    if(mismatch){
      await expect(page.getByText('工作台登入已失效，請從總管理端重新開啟。',{exact:true})).toBeVisible();
      expect(seen.some(x=>x.action==='admin.bootstrap'||x.action==='platform.root.merchant-workbench.exchange')).toBe(false);
      return;
    }
    await expect(page.locator('#adminView')).toBeVisible();
    const frontdeskEntry=page.locator('[data-frontdesk-settings-entry]');
    if (features.frontdesk) await expect(frontdeskEntry).toHaveAttribute('href',/openWorkbench=frontdesk/);
    else await expect(frontdeskEntry).toHaveCount(0);
    if(closedFeatures){
      for(const id of ['membersTab','cardsTab','eventsTab','calendarTab','bookingTab']){
        const tab=page.locator('#'+id);
        if(prepFeatures) await expect(tab).toBeVisible();
        else await expect(tab).toBeHidden();
      }
      if(prepFeatures){
        await page.locator('#membersTab').click();
        await expect(page.locator('#manageGrantMessagesButton')).toBeVisible();
      }else{
        await expect(page.locator('#manageGrantMessagesButton')).toBeHidden();
        expect(seen.some(x=>['admin.calendar-items.list','admin.event-tickets.list','admin.booking.pending-confirmations'].includes(x.action))).toBe(false);
      }
      return;
    }
    if(closedTechnicians){
      await expect(page.locator('#technicianTab')).toHaveText(/預約項目/);
      await page.locator('#technicianTab').click();
      await expect(page.locator('#bookingAdminServicesSubtab')).toBeVisible();
      const schedule=page.getByText('預存技師班表',{exact:true});
      if(prep) {
        await expect(schedule).toBeVisible();
        await expect(page.locator('[data-technician-leave-policy]')).toBeVisible();
      } else {
        await expect(schedule).toBeHidden();
        await expect(page.locator('[data-technician-leave-policy]')).toBeHidden();
      }
      return;
    }
    if(feature==='points') await expect(page.locator('#todayEntryCount')).toHaveText('7');
    await expect(page.locator('#bookingTab .booking-nav-count')).toHaveText(feature==='none'?'2':'5');
    expect(seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(false);
    if (live) {
      await page.clock.fastForward(31_000);
      await expect.poll(()=>seen.filter(x=>x.action==='admin.sync.status').length).toBe(1);
      expect(seen.filter(x=>x.action==='admin.bootstrap')).toHaveLength(1);
      revision='2';
      await page.clock.fastForward(31_000);
      await expect(page.locator('#bookingTab .booking-nav-count')).toHaveText('7');
      await expect(page.locator('#todayEntryCount')).toHaveText('9');
      expect(seen.filter(x=>x.action==='admin.bootstrap')).toHaveLength(2);
      expect(seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(false);
      revision='revoked';
      await page.clock.fastForward(31_000);
      await expect(page.locator('#adminView')).toBeHidden();
      const calls=seen.length;
      await page.clock.fastForward(40_000);
      expect(seen).toHaveLength(calls);
      return;
    }
    await page.locator('#bookingTab').click();
    await page.locator('#bookingAdminQueueSubtab').click();
    await expect(page.locator('#bookingTab .booking-nav-count')).toHaveText(feature==='none'?'2':'5');
    const snapshot=page.locator('#bookingAdminAccessibleMode');
    if(feature==='none'){
      await expect(snapshot).toBeHidden();
      expect(seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(false);
    }else{
      await expect(snapshot).toBeVisible();
      await snapshot.click();
      await expect.poll(()=>seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(true);
    }
    expect(await page.evaluate(()=>Boolean(window.unexpectedMerchantLogin))).toBe(false);
  });
}
