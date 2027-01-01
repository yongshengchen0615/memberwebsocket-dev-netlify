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

for (const feature of ['technician-order', 'points', 'events', 'calendar', 'none', 'membership', 'points-live', 'closed-technicians', 'closed-technicians-revoke', 'prepare-technicians', 'forged-preparation', 'closed-features', 'closed-all-tiers', 'prepare-features', 'forged-features']) {
  test('AC-ROOT-SNAPSHOT-001: workbench snapshot eligibility with only '+feature, async ({page}) => {
    const business = 'native-snapshot-parity';
    const features = {booking:true, membership:false, points:false, events:false, calendar:false,frontdesk:feature==='points'};
    const sorting=feature==='technician-order';
    const live = feature === 'points-live';
    const prep = feature === 'prepare-technicians';
    const prepFeatures = feature === 'prepare-features';
    const mismatch = feature === 'forged-preparation' || feature === 'forged-features';
    const closedFeatures = ['closed-features','closed-all-tiers','prepare-features','forged-features'].includes(feature);
    if (closedFeatures) features.booking=false;
    const revokeDraft=feature==='closed-technicians-revoke';
    const closedTechnicians = feature === 'closed-technicians' || revokeDraft || prep || mismatch;
    if (closedTechnicians) features.technician=false;
    else if(sorting)features.technician=true;
    else if (!closedFeatures && feature !== 'none') features[live?'points':feature] = true;
    let revision = '1';
    let forwardingAvailable=2;
    let draftRow={technicianId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',name:'合成預存技師',gender:'male',sortOrder:1,isActive:true,allowedServiceIds:['bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb'],pendingActivation:true,updatedAt:'2026-12-01T00:00:00Z'};
    let workStartTime='09:00';
    let resourceSettings={updatedAt:'2026-12-01T00:00:00Z',maxPartySize:2,primaryTechnicianId:'',requirePrimaryTechnician:false,allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:true};
    const liveTechnician={technicianId:'cccccccc-cccc-4ccc-accc-cccccccccccc',name:'原有技師',gender:'female',sortOrder:2,isActive:true,allowedServiceIds:[],updatedAt:'2026-12-01T00:00:00Z'};
    if(feature==='closed-technicians'||prep){
      liveTechnician.sortOrder=9999;
      draftRow={...draftRow,sortOrder:9999,pendingOrdinal:1};
    }
    let ordered=['10','37','50'].map((name,i)=>({...liveTechnician,name,sortOrder:i,
      technicianId:'cccccccc-cccc-4ccc-accc-ccccccccccc'+i}));
    if (live||revokeDraft) await page.clock.install();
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
        return ok({revision, ...(live?{merchantUsage:{expiresAt:null,forwardingQuota:{unlimited:false,available:forwardingAvailable,reserved:0}}}:{})});
      }
      if(body.action==='admin.bootstrap') return ok({authorization:'platform-root',business:{slug:business,name:'合成商家'},
        role:'總管理員',features,...(feature==='closed-all-tiers'?{entitlements:{membershipTierEnabled:false,membershipTiers:[]}}:{}),configurableFeatures:{booking:true,membership:feature!=='closed-all-tiers',points:true,events:true,eventDefinitions:true,activityDefinitions:true},memberPage:{page:1,pageSize:100,total:0,totalPages:1},syncRevision:revision,stats:{todayEntryCount:revision==='1'?7:9},
        bookingSummary:{pendingCount:revision==='1'?2:4,confirmedCount:revision==='1'?6:8,accessibleReceiptPendingCount:feature==='none'||closedTechnicians?0:3},
        members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[],...(live?{merchantUsage:{expiresAt:null,forwardingQuota:{unlimited:false,available:forwardingAvailable,reserved:0}}}:{})});
      if(sorting&&body.action==='admin.booking.resources.bootstrap')return ok({settings:resourceSettings,technicians:ordered,services:[]});
      if(sorting&&body.action==='platform.technician.get')return ok({applications:[],technicians:[]});
      if(sorting&&body.action==='admin.booking.resources.technician.reorder'){
        expect(body.rows).toEqual([ordered[2],ordered[0],ordered[1]].map(row=>[row.technicianId,row.updatedAt]));
        ordered=body.rows.map(([id],sortOrder)=>({...ordered.find(row=>row.technicianId===id),sortOrder,updatedAt:'2027-01-01T01:00:00.452901Z'}));
        return ok({rows:ordered.map(({technicianId,sortOrder,updatedAt})=>({technicianId,sortOrder,updatedAt}))});
      }
      if(body.action==='admin.booking.manage.bootstrap'||body.action==='admin.booking.resources.bootstrap')
        return ok({services:(closedTechnicians||closedFeatures)?[{serviceId:'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb',name:'合成項目',isActive:true}]:[],technicians:body.action==='admin.booking.resources.bootstrap'&&(closedTechnicians||closedFeatures)?[...(draftRow?[draftRow]:[]),liveTechnician]:[],config:{},settings:body.action==='admin.booking.resources.bootstrap'?resourceSettings:{},bookings:[]});
      if(body.action==='admin.booking.resources.settings.save'){
        resourceSettings={...resourceSettings,...Object.fromEntries(['maxPartySize','primaryTechnicianId','requirePrimaryTechnician','allowMemberOnsiteFemale','allowMemberOnsiteGeneral'].map(key=>[key,body[key]])),updatedAt:'2026-12-03T00:00:00Z'};
        return ok({settings:resourceSettings});
      }
      if(body.action==='admin.booking.resources.technician.save'){
        draftRow={...draftRow,technicianId:body.technicianId,name:body.name,gender:body.gender,sortOrder:body.sortOrder,isActive:body.isActive,allowedServiceIds:body.allowedServiceIds,pendingActivation:true,updatedAt:'2026-12-02T00:00:00Z'};
        return ok({technician:draftRow});
      }
      if(body.action==='admin.booking.resources.technician.discard-draft'){
        draftRow=null;return ok({discarded:true,technicianId:body.technicianId});
      }
      if(body.action==='platform.technician.availability.get'||body.action==='platform.technician.availability.schedule.save'){
        if(body.action.endsWith('schedule.save'))workStartTime=body.workStartTime;
        return ok({pendingActivation:true,version:'e'.repeat(64),schedule:{workStartTime,workEndTime:'19:00'},vacations:[]});
      }
      if(body.action==='platform.native-line.get') return ok({authorization:'platform-root',owner:true,permissions:{memberLineSettings:true},
        tenant:{id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',slug:business,status:'active',version:1,features,line:{},
          configurableLineFeatures:['membership','points','events','calendar','booking'],
          moduleLine:Object.fromEntries(['membership','points','events','calendar','booking'].map(key=>[key,{line:{},notifications:{}}]))}});
      if(body.action==='platform.client-display.get') return ok({authorization:'platform-root',permissions:{clientPageTitle:true},
        tenant:{name:'合成商家',slug:business,status:'active',version:1,features,siteTitle:'',clientVersionFeatures:['membership','points','events','calendar','booking'],
          clientVersionVisibility:Object.fromEntries(['membership','points','events','calendar','booking'].map(key=>[key,true]))}});
      if(body.action==='admin.members.list') return ok({members:[],memberPage:{page:1,pageSize:100,total:0,totalPages:1}});
      if(body.action==='admin.members.presence.list') return ok({members:[]});
      if(body.action==='admin.pointcards.list') return ok({cards:[],tickets:[]});
      if(body.action==='admin.terms.list') return ok({terms:[]});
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
    if(sorting){
      const names=page.locator('#bookingAdminTechnicianList .booking-admin-technician-row-main strong'),handles=page.locator('[data-technician-order-handle]');
      const save=page.getByRole('button',{name:'儲存排序'});
      const reset=page.getByRole('button',{name:'恢復排序'});
      const writes=()=>seen.filter(body=>body.action==='admin.booking.resources.technician.reorder');
      await page.locator('#technicianTab').click();
      await expect(names).toHaveText(['10','37','50']);
      await expect(handles).toHaveCount(3);
      await handles.last().dragTo(handles.first());
      await expect(names).toHaveText(['50','10','37']);
      await reset.click();
      await expect(names).toHaveText(['10','37','50']);
      await expect(save).toBeHidden();
      await handles.last().dragTo(handles.first());
      expect(writes()).toHaveLength(0);
      await save.click();
      await expect(save).toBeHidden();
      await expect(reset).toBeHidden();
      expect(writes()).toHaveLength(1);
      await page.reload();
      await page.locator('#technicianTab').click();
      await expect(names).toHaveText(['50','10','37']);
      expect(writes()).toHaveLength(1);
      return;
    }
    const frontdeskEntry=page.locator('[data-frontdesk-settings-entry]');
    // 12/22 clarified that the real root retains all merchant management
    // entries. Disabled storefront modules are visible as disabled status,
    // not authority loss for root; forged handoff still fails above.
    await expect(frontdeskEntry).toHaveAttribute('href',/openWorkbench=frontdesk/);
    await expect(frontdeskEntry).toHaveText(features.frontdesk?'櫃檯設定':'櫃檯設定（未啟用）');
    if(closedFeatures){
      for(const id of ['membersTab','cardsTab','eventsTab','calendarTab','bookingTab']){
        const tab=page.locator('#'+id);
        await expect(tab).toBeVisible();
        await expect(tab).toContainText('未啟用');
      }
      await expect(page.locator('#lineSettingsTab')).toBeVisible();
      await expect(page.locator('#clientPageTitleTab')).toBeVisible();
      await page.locator('#lineSettingsTab').click();
      for (const feature of ['membership','points','events','calendar','booking'])
        await expect(page.locator('#businessLineFeatureTab-'+feature)).toContainText('未啟用');
      await page.locator('#clientPageTitleTab').click();
      await expect(page.locator('#clientPageTitleForm')).toBeVisible();
      await expect(page.locator('[data-version-feature="booking"]').locator('..')).toContainText('未啟用');
      await page.locator('#membersTab').click();
      await expect(page.locator('#manageGrantMessagesButton')).toBeVisible();
      if(prepFeatures){
        await expect(page.locator('#sharedMemberTermsShortcut')).toBeVisible();
        await expect(page.locator('#memberTermsTab')).toBeHidden();
      }else{
        await expect(page.locator('#memberTermsTab')).toBeVisible();
        await expect(page.locator('#sharedMemberTermsShortcut')).toHaveCount(0);
        await expect(page.locator('#membersPanel .member-workspace-heading .heading-actions #manageGrantMessagesButton')).toBeVisible();
        await expect(page.locator('#businessWorkspaceStatus #manageGrantMessagesButton')).toHaveCount(0);
        await page.locator('#memberTermsTab').click();
        await expect(page.locator('#memberTermsPanel')).toBeVisible();
      }
      await page.locator('#bookingTab').click();
      await expect(page.locator('#bookingAdminPendingCount')).toBeHidden();
      await expect(page.locator('#bookingAdminConfirmedCount')).toBeHidden();
      // Only existing closed-feature settings can be loaded. Do not trigger
      // disabled storefront booking queue or automatic transaction side effects.
      expect(seen.some(x=>x.action==='admin.booking.pending-confirmations')).toBe(false);
      if(!prepFeatures){
        await page.locator('#technicianTab').click();
        await page.locator('#bookingAdminTechniciansSubtab').click();
        const row=page.getByRole('button',{name:'修改技師 合成預存技師'});
        await expect(row).toBeVisible();
        await expect(page.getByText('預存技師班表',{exact:true})).toBeHidden();
        await row.click();
        await page.evaluate(()=>window.dispatchEvent(new CustomEvent('member-admin:features-updated')));
        await expect(page.locator('#bookingAdminTechnicianModal')).toBeVisible();
        await page.locator('#bookingAdminTechnicianModalClose').click();
      }
      return;
    }
    if(closedTechnicians){
      await expect(page.locator('#technicianTab')).toHaveText(/技師（未啟用）/);
      await page.locator('#technicianTab').click();
      await expect(page.locator('#bookingAdminServicesSubtab')).toBeVisible();
      const schedule=page.getByText('預存技師班表',{exact:true});
      if(prep) {
        await expect(schedule).toBeVisible();
        await expect(page.locator('[data-technician-leave-policy]')).toBeVisible();
        await schedule.click();
        const panel=page.locator('[data-root-technician-scheduling]');
        const select=panel.locator(':scope > label > select');
        await select.selectOption(draftRow.technicianId);
        await panel.locator('[data-closed-edit-profile]').click();
        await page.locator('#bookingAdminTechnicianName').fill('合成班表技師');
        page.once('dialog',dialog=>dialog.accept());
        await page.locator('#bookingAdminSaveTechnicianButton').click();
        await expect(panel.locator('[data-load-status]')).toContainText('已預存技師設定');
        const writes=seen.filter(x=>x.action==='admin.booking.resources.technician.save');
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({technicianId:draftRow.technicianId,sortOrder:9999,name:'合成班表技師'});
        expect(writes[0]).not.toHaveProperty('pendingOrdinal');
        await expect(select.locator('option')).toHaveText(['請選擇技師','原有技師','合成班表技師（預存）']);
      } else {
        await expect(schedule).toBeHidden();
        await expect(page.locator('#bookingAdminTechniciansSubtab')).toBeVisible();
        await page.locator('#bookingAdminTechniciansSubtab').click();
        const edit=page.getByRole('button',{name:'修改技師 合成預存技師'});
        await expect(edit).toBeVisible();
        const rosterNames=page.locator('#bookingAdminTechnicianList .booking-admin-technician-row-main strong');
        if(!revokeDraft)await expect(rosterNames).toHaveText(['原有技師','合成預存技師']);
        await expect(page.locator('[data-technician-order-handle]')).toHaveCount(0);
        await expect(page.locator('[data-booking-admin-action="disable-technician"]')).toHaveCount(0);
        const rules=page.locator('#bookingAdminPartySizeForm');
        await expect(rules).toBeVisible();
        await expect(rules.locator('#bookingAdminMaxPartySize')).toHaveValue('2');
        await expect(rules.locator('#bookingAdminPrimaryTechnician option').filter({hasText:'合成預存技師'})).toHaveCount(0);
        await expect(rules.locator('#bookingAdminPrimaryTechnician option').filter({hasText:'原有技師'})).toHaveCount(1);
        if(!revokeDraft){
          await rules.locator('#bookingAdminMaxPartySize').fill('4');
          await rules.locator('#bookingAdminPrimaryTechnician').selectOption(liveTechnician.technicianId);
          page.once('dialog',dialog=>dialog.accept());
          await rules.getByRole('button',{name:'儲存預約設定'}).click();
          await expect(page.locator('#bookingAdminResourceMessage')).toContainText('已儲存');
          expect(seen.filter(x=>x.action==='admin.booking.resources.settings.save')).toEqual([expect.objectContaining({expectedUpdatedAt:'2026-12-01T00:00:00Z',maxPartySize:4,primaryTechnicianId:liveTechnician.technicianId,requirePrimaryTechnician:true})]);
        }
        await expect(page.locator('#bookingAdminTechniciansPanel [data-technician-leave-policy]')).toBeVisible();
        await edit.click();
        await expect(page.locator('#bookingAdminTechnicianModal')).toBeVisible();
        await expect(page.locator('#bookingAdminTechnicianName')).toHaveValue('合成預存技師');
        if(revokeDraft){
          revision='revoked';await page.clock.fastForward(31_000);
          await expect(page.locator('#adminView')).toBeHidden();
          await expect(page.locator('#bookingAdminTechnicianModal')).toBeHidden();
          await expect(page.locator('#bookingAdminTechnicianList')).not.toContainText('合成預存技師');
          expect(seen.some(x=>x.action==='admin.booking.resources.technician.save')).toBe(false);
          return;
        }
        await page.locator('#bookingAdminTechnicianName').fill('合成技師改名');
        page.once('dialog',dialog=>dialog.accept());
        await page.locator('#bookingAdminSaveTechnicianButton').click();
        await expect(page.getByRole('button',{name:'修改技師 合成技師改名'})).toBeVisible();
        const writes=seen.filter(x=>x.action==='admin.booking.resources.technician.save');
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({technicianId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',expectedUpdatedAt:'2026-12-01T00:00:00Z',name:'合成技師改名'});
        expect(writes[0].sortOrder).toBe(9999);
        expect(writes[0]).not.toHaveProperty('pendingOrdinal');
        await expect(rosterNames).toHaveText(['原有技師','合成技師改名']);
        expect(seen.some(x=>x.action==='platform.technician.roster.update')).toBe(false);
        await page.getByRole('button',{name:'修改技師 合成技師改名'}).click();
        const availability=page.locator('#bookingAdminTechnicianAvailability');
        await availability.locator(':scope > summary').click();
        await expect(availability.locator('[name="workStart"]')).toHaveValue('09:00');
        await availability.locator('[name="workStart"]').fill('10:00');
        await availability.getByRole('button',{name:'預存上班時段'}).click();
        await expect(availability.getByText('已預存上班時段，開通後才生效。')).toBeVisible();
        expect(seen.filter(x=>x.action==='platform.technician.availability.schedule.save')).toEqual([expect.objectContaining({technicianId:writes[0].technicianId,expectedVersion:'e'.repeat(64),workStartTime:'10:00'})]);
        await page.locator('#bookingAdminTechnicianModalClose').click();
        await page.locator('#bookingAdminServicesSubtab').click();
        await expect(page.locator('#bookingAdminTechnicianList')).not.toContainText('合成技師改名');
        await page.locator('#bookingAdminTechniciansSubtab').click();
        await expect(page.getByRole('button',{name:'修改技師 合成技師改名'})).toBeVisible();
        await page.getByRole('button',{name:'撤回預存資料'}).click();
        expect(seen.filter(x=>x.action==='admin.booking.resources.technician.discard-draft')).toHaveLength(0);
        await page.getByRole('button',{name:'確認撤回預存資料'}).click();
        await expect(page.getByRole('button',{name:'修改技師 合成技師改名'})).toHaveCount(0);
        expect(seen.filter(x=>x.action==='admin.booking.resources.technician.discard-draft')).toEqual([expect.objectContaining({technicianId:writes[0].technicianId,expectedUpdatedAt:'2026-12-02T00:00:00Z'})]);
      }
      return;
    }
    if(feature==='membership'){
      await page.locator('#membersTab').click();
      await page.locator('#memberDirectoryTab').click();
      await expect(page.locator('#memberDirectoryTab small')).toHaveText('查詢、會員 360 與強制下線');
      await expect(page.locator('#memberDirectoryPanel .member-directory-toolbar-row #manageGrantMessagesButton')).toBeVisible();
      await expect(page.locator('#membersPanel .member-workspace-heading #manageGrantMessagesButton')).toHaveCount(0);
      return;
    }
    if(feature==='points') await expect(page.locator('#todayEntryCount')).toHaveText('7');
    await expect(page.locator('#bookingTab .booking-nav-count')).toHaveText(feature==='none'?'2':'5');
    await page.locator('#bookingTab').click();
    await expect(page.locator('#bookingAdminPendingCount')).toBeVisible();
    await expect(page.locator('#bookingAdminPendingCount')).toHaveText('2');
    await expect(page.locator('#bookingAdminConfirmedCount')).toBeVisible();
    await expect(page.locator('#bookingAdminConfirmedCount')).toHaveText('6');
    if(feature==='none') await expect(page.locator('#bookingAdminAccessibleStat')).toBeHidden();
    else {await expect(page.locator('#bookingAdminAccessiblePendingCount')).toBeVisible();await expect(page.locator('#bookingAdminAccessiblePendingCount')).toHaveText('3');}
    expect(seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(false);
    if (live) {
      const usage=page.locator('[data-merchant-usage-summary]');
      await expect(usage).toContainText('剩 2 點');
      forwardingAvailable=1;
      await page.clock.fastForward(31_000);
      await expect.poll(()=>seen.filter(x=>x.action==='admin.sync.status').length).toBe(1);
      expect(seen.filter(x=>x.action==='admin.bootstrap')).toHaveLength(1);
      await expect(usage).toContainText('剩 1 點');
      forwardingAvailable=0;
      revision='2';
      await page.clock.fastForward(31_000);
      await expect(page.locator('#bookingTab .booking-nav-count')).toHaveText('7');
      await expect(page.locator('#todayEntryCount')).toHaveText('9');
      await expect(usage).toContainText('剩 0 點');
      await expect(page.locator('#bookingAdminPendingCount')).toHaveText('4');
      await expect(page.locator('#bookingAdminConfirmedCount')).toHaveText('8');
      expect(seen.filter(x=>x.action==='admin.bootstrap')).toHaveLength(2);
      expect(seen.some(x=>x.action==='admin.booking.receipt.list')).toBe(false);
      revision='revoked';
      await page.clock.fastForward(31_000);
      await expect(page.locator('#adminView')).toBeHidden();
      await expect(usage).toHaveCount(0);
      expect(await page.evaluate(()=>[...['workbenchPendingBookings','workbenchPendingSnapshots','workbenchConfirmedBookings'].map(key=>document.documentElement.dataset[key]??null)])).toEqual([null,null,null]);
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
