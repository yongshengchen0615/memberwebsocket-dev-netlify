const {test,expect}=require('playwright/test');
const {startFixture,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

test('technician review permission does not expose technician roster management controls',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:false};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const list=page.locator('#bookingAdminTechnicianList');
 await expect(list.locator('.booking-admin-technician-row').first()).toBeVisible();
 await expect(page.locator('#bookingAdminNewTechnicianButton')).toBeHidden();
 await expect(list.locator('[data-booking-admin-action="disable-technician"]')).toHaveCount(0);
 await expect(list.getByRole('button',{name:/修改技師/})).toHaveCount(0);
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeHidden();
});

test('roster grant keeps the existing editor and revocation closes it in place',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:true};
 host.sessions.set(info.testId,data);
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const add=page.locator('#bookingAdminNewTechnicianButton');
 const list=page.locator('#bookingAdminTechnicianList');
 await expect(list.locator('[data-booking-admin-action="edit-technician"]').first()).toBeVisible();
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeVisible();
 await add.click();
 const modal=page.locator('#bookingAdminTechnicianModal');
 await expect(modal).toBeVisible();
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
   features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
   operatorCapabilities:{technicianReview:true,technicianRoster:false}
 });
 await expect(modal).toBeHidden();
 await expect(add).toBeHidden();
 await expect(page.locator('#bookingAdminPartySizeForm')).toBeHidden();
 await expect(list.locator('[data-booking-admin-action="edit-technician"]')).toHaveCount(0);
 await expect(list.locator('.booking-admin-technician-row').first()).toBeVisible();
});

test('revoking roster permission removes leave policy and its unsaved settings',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianReview:true,technicianRoster:true};
 host.sessions.set(info.testId,data);
 const calls=[];
 await page.route('https://**',route=>route.abort());
 await page.route(host.base+'/fixture.js',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace("const config={supabaseUrl:",
   "const config={business:'fixture-merchant',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
  await route.fulfill({response,body});
 });
 await page.route(host.base+'/functions/v1/platform-api',async route=>{
  const {action}=route.request().postDataJSON();
  if(action==='platform.technician.get')return route.fulfill({json:{ok:true,data:{canReview:true,technicians:[],applications:[]}}});
  calls.push(action);
  expect(action).toBe('platform.technician.leave-policy.get');
  await route.fulfill({json:{ok:true,data:{version:1,canSave:true,
   policy:{enabled:true,restrictWindows:false,windows:[],maxMonths:2,quotas:[]}}}});
 });
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const panel=page.locator('[data-technician-leave-policy]');
 await expect(panel).toBeVisible();
 const horizon=panel.getByLabel('最多可排幾個月');
 const apply=technicianRoster=>page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
  features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianReview:true,technicianRoster}
 });
 await panel.locator('summary').click();
 await expect(horizon).toHaveValue('2');
 await horizon.fill('7');
 await apply(false);
 await expect(panel).toBeHidden({timeout:2000});
 await expect(panel.locator('form')).toBeHidden();
 await expect(horizon).toHaveValue('');
 await apply(true);
 await expect(panel).toBeVisible();
 await panel.locator('summary').click();
 await expect(horizon).toHaveValue('2');
 expect(calls).toEqual(['platform.technician.leave-policy.get','platform.technician.leave-policy.get']);
 await expect(page.locator('#bookingAdminTechnicianList .booking-admin-technician-row').first()).toBeVisible();
});

for(const kind of ['profile','services'])test(`isolated technician ${kind} permission edits only matching fields and closes upon revocation`,async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 const cap=kind==='profile'?'technicianProfile':'technicianServices';
 const original=Object.assign(data.technicians[0],{gender:'male',allowedServiceIds:null});
 data.operatorCapabilities={[cap]:true,technicianRoster:false};
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:740});
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const list=page.locator('#bookingAdminTechnicianList');
 const row=list.locator('.booking-admin-technician-row').filter({hasText:'QA primary'});
 await expect(page.locator('#bookingAdminNewTechnicianButton')).toBeHidden();
 await expect(row.getByRole('button',{name:/編輯基本資料|編輯可服務項目/})).toHaveCount(0);
 await expect(list.locator('[data-booking-admin-action="disable-technician"]')).toHaveCount(0);
 await row.getByRole('button',{name:/修改技師/}).click();
 const dialog=page.locator('#bookingAdminTechnicianModal');
 await expect(dialog.locator('#bookingAdminTechnicianAvailability')).toBeHidden();
 await expect(dialog.locator(kind==='profile'?'#bookingAdminTechnicianServices':'#bookingAdminTechnicianName')).toBeHidden();
 const save=dialog.getByRole('button',{name:'儲存修改'});
 await expect(dialog).toBeVisible();
 const action=`admin.booking.resources.technician.${kind}.update`;
 const writes=()=>data.calls.filter(call=>call.action===action);
 if(kind==='profile'){
  await dialog.getByLabel('技師名稱').fill('QA basic update');
 }else{
  await expect(dialog.getByRole('checkbox',{name:'QA service',exact:true})).toBeChecked();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes()).toHaveLength(0);
  await row.getByRole('button',{name:/修改技師/}).click();
  await dialog.getByRole('checkbox',{name:'QA second service'}).uncheck();
 }
 await save.click();
 await expect(dialog).toBeHidden();
 expect(writes()).toHaveLength(1);
 expect(writes()[0].payload).toMatchObject({technicianId:'tech-1',expectedUpdatedAt:original.updatedAt,requestId:expect.any(String)});
 if(kind==='profile'){
  expect(writes()[0].payload).not.toHaveProperty('serviceIds');
  expect(data.technicians[0]).toMatchObject({name:'QA basic update',allowedServiceIds:null});
 }else{
  expect(writes()[0].payload).not.toHaveProperty('name');
  expect(data.technicians[0]).toMatchObject({name:original.name,gender:'male',isActive:true,allowedServiceIds:['service-1']});
 }
 await list.getByRole('button',{name:new RegExp('修改技師.*QA '+(kind==='profile'?'basic update':'primary'))}).click();
 await expect(dialog).toBeVisible();
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
  features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianRoster:false}
 });
 await expect(dialog).toBeHidden();
 await expect(list.getByRole('button',{name:/修改技師/})).toHaveCount(0);
 expect(writes()).toHaveLength(1);
});

test('legacy technician tells service-only admin how to unlock service editing without sending a write',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 Object.assign(data.technicians[0],{gender:'unspecified',allowedServiceIds:null});
 data.operatorCapabilities={technicianServices:true,technicianRoster:false};
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:740});
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const row=page.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA primary'});
 await row.getByRole('button',{name:/修改技師/}).click();
 const dialog=page.locator('#bookingAdminTechnicianModal');
 await expect(dialog.locator('[data-technician-service-prerequisite]')).toContainText('請有技師基本資料編輯權限的管理員先補填性別');
 await expect(dialog.locator('#bookingAdminTechnicianSave')).toBeHidden();
 await expect(dialog.getByRole('button',{name:'編輯基本資料'})).toHaveCount(0);
 await dialog.getByRole('button',{name:'取消',exact:true}).click();
 expect(data.calls.filter(call=>call.action.endsWith('.services.update'))).toHaveLength(0);
});

for(const technicianRoster of [true,false])test(`technician service editor uses identical category controls with roster grant ${technicianRoster}`,async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianRoster,technicianServices:true,technicianProfile:false};
 Object.assign(data.technicians[0],{gender:'male',allowedServiceIds:['service-1']});
 data.services.push({...data.services[0],serviceId:'service-3',title:'QA uncategorized',serviceType:''});
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:740});
 await page.route('https://**',route=>route.abort());
 await page.route(host.base+'/fixture.js',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace("const config={supabaseUrl:",
    "const config={supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabaseUrl:");
  await route.fulfill({response,body});
 });
 await page.route(host.base+'/functions/v1/platform-api',route=>route.fulfill({json:{ok:true,data:{
  canReview:true,technicians:[],applications:[],version:'a'.repeat(64),schedule:{workStartTime:'09:00',workEndTime:'19:00'},
  profileSetup:{hoursConfigured:true,leaveConfigured:true},vacations:[],
 }}}));
 await page.goto(host.base+'/admin/?directAwardScope=1&run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const row=page.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA primary'});
 await expect(row.getByRole('button',{name:/編輯基本資料/})).toHaveCount(0);
 await expect(row.getByRole('button',{name:/編輯可服務項目/})).toHaveCount(0);
 await row.getByRole('button',{name:/修改技師/}).click();
 const dialog=page.locator('#bookingAdminTechnicianModal');
 if(technicianRoster)await expect(dialog.locator('#bookingAdminTechnicianAvailability')).toBeVisible();
 else await expect(dialog.locator('#bookingAdminTechnicianAvailability')).toBeHidden();
 await expect(dialog.locator('#bookingAdminTechnicianGender')).toBeHidden();
 const body=dialog.getByRole('group',{name:'Body'});
 await expect(body.getByRole('checkbox',{name:'QA service',exact:true})).toBeChecked();
 await expect(body.getByRole('checkbox',{name:'QA second service'})).not.toBeChecked();
 await expect(dialog.getByRole('group',{name:'其他項目'}).getByRole('checkbox',{name:'QA uncategorized'})).not.toBeChecked();
 await expect(dialog.getByLabel('技師名稱')).toBeHidden();
 await body.getByRole('checkbox',{name:'QA second service'}).check();
 await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await expect(dialog).toBeHidden();
 expect(data.calls.filter(call=>call.action==='admin.booking.resources.technician.services.update')).toHaveLength(0);
 await row.getByRole('button',{name:/修改技師/}).click();
 await expect(body.getByRole('checkbox',{name:'QA second service'})).not.toBeChecked();
 if(technicianRoster){
  await body.getByRole('checkbox',{name:'QA second service'}).check();
  await dialog.getByRole('button',{name:'儲存可服務項目'}).click();
  await expect(dialog.locator('#bookingAdminTechnicianModalMessage')).toHaveText('可服務項目已儲存。');
  await expect(dialog.locator('#bookingAdminTechnicianAvailability')).toBeVisible();
  const writes=data.calls.filter(c=>c.action.endsWith('.services.update')||c.action.endsWith('.technician.save'));
  expect(writes.map(c=>c.action)).toEqual(['admin.booking.resources.technician.services.update']);
  expect(writes[0].payload.serviceIds).toEqual(['service-1','service-2']);
 }
});

test('profile and services share one editor without gaining roster controls',async({page},info)=>{
 const data=fixture();
 data.features={membership:true,booking:true};
 data.operatorCapabilities={technicianRoster:false,technicianProfile:true,technicianServices:true};
 Object.assign(data.technicians[0],{gender:'unspecified',allowedServiceIds:null});
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:740});
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const row=page.locator('#bookingAdminTechnicianList .booking-admin-technician-row').filter({hasText:'QA primary'});
 await expect(row.getByRole('button')).toHaveCount(1);
 await row.getByRole('button',{name:/修改技師/}).click();
 const dialog=page.locator('#bookingAdminTechnicianModal');
 const service=dialog.getByRole('checkbox',{name:'QA second service'});
 await expect(dialog.locator('#bookingAdminTechnicianAvailability')).toBeHidden();
 await expect(dialog.locator('#bookingAdminTechnicianActive')).toBeHidden();
 await expect(dialog.locator('[data-technician-service-prerequisite]')).toContainText('先在上方');
 await expect(service).toBeHidden();
 await dialog.locator('#bookingAdminTechnicianGender').selectOption('male');
 await dialog.getByRole('button',{name:'儲存基本資料'}).click();
 await expect(service).toBeChecked();
 await service.uncheck();
 await dialog.getByRole('button',{name:'儲存可服務項目'}).click();
 await expect(dialog.locator('#bookingAdminTechnicianModalMessage')).toHaveText('可服務項目已儲存。');
 const writes=data.calls.filter(c=>c.action.includes('resources.technician.')&&c.action.endsWith('.update'));
 expect(writes.map(c=>c.action)).toEqual([
  'admin.booking.resources.technician.profile.update','admin.booking.resources.technician.services.update',
 ]);
 expect(writes[1].payload).not.toHaveProperty('gender');
 expect(data.technicians[0].allowedServiceIds).toEqual(['service-1']);
 await service.check();
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
  features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},
  operatorCapabilities:{technicianRoster:false,technicianProfile:true,technicianServices:false},
 });
 await expect(dialog).toBeHidden();
 await row.getByRole('button',{name:/修改技師/}).click();
 await expect(dialog.locator('#bookingAdminTechnicianGender')).toBeVisible();
 await expect(service).toHaveCount(0);
});

test('technician feature revoke closes editor and drops delayed roster while retaining service catalog',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true,technician:true};
 const capabilities=data.operatorCapabilities={technicianRoster:true,technicianProfile:true,technicianServices:true,serviceCatalog:true};
 host.sessions.set(info.testId,data);
 let armed=false,started,release;
 const waiting=new Promise(resolve=>{started=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 await page.route('https://**',route=>route.abort());
 await page.route(host.base+'/functions/v1/booking-group-api',async route=>{
  const body=route.request().postDataJSON();
  if(!armed||body.action!=='admin.booking.resources.bootstrap')return route.fallback();
  armed=false;started();
  await gate;
  await route.fulfill({json:{ok:true,data:{settings:data.settings,technicians:[{...data.technicians[0],name:'QA stale roster'}],
   services:data.services.filter(row=>row.isActive)}}});
 });
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const editor=page.locator('#bookingAdminTechnicianModal');
 const list=page.locator('#bookingAdminTechnicianList');
 await expect(list.getByRole('button',{name:/修改技師/}).first()).toBeVisible();
 await list.getByRole('button',{name:/修改技師/}).first().click();
 await expect(editor).toBeVisible();
 await expect(page.locator('[data-technician-leave-policy]')).toBeVisible();
 armed=true;
 await page.locator('#bookingAdminResourceRefreshButton').evaluate(button=>button.click());
 await waiting;
 data.features={...data.features,technician:false};
 await page.evaluate(snapshot=>window.BusinessWorkspace.apply(snapshot),{
  features:data.features,business:{slug:'fixture-merchant',name:'測試商家'},operatorCapabilities:capabilities,
 });
 await expect(editor).toBeHidden();
 await expect(page.locator('#bookingAdminTechniciansSubtab')).toBeHidden();
 await expect(page.locator('[data-technician-leave-policy]')).toBeHidden();
 await expect(page.locator('#bookingAdminServicesSubtab')).toBeVisible();
 const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.resources.bootstrap');
 release();await late;
 await expect(list.locator('.booking-admin-technician-row')).toHaveCount(0);
 await expect(list.getByText('QA stale roster')).toHaveCount(0);
 await expect(page.locator('#bookingAdminServicesSubtab')).toBeVisible();
});

test('AC-RELAY-QUOTA-003 ordinary admin workbench displays read-only expiry and current merchant available credits',async({page},info)=>{
 const data=fixture();data.features={membership:true,booking:true};
 data.business={slug:'fixture-merchant',name:'合成商家'};
 data.merchantUsage={startsAt:'2026-12-02T04:00:00Z',expiresAt:'2027-01-01T04:00:00Z',forwardingQuota:{unlimited:false,available:0,reserved:1}};
 host.sessions.set(info.testId,data);
 await page.setViewportSize({width:320,height:700});
 await page.route('https://**',route=>route.abort());
 await page.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
 const summary=page.locator('[data-merchant-usage-summary]');
 await expect(summary).toContainText('使用期限：');
 await expect(summary).toContainText('2027');
 await expect(summary).toContainText('開始時間：2026');
 await expect(summary).toContainText(/剩餘 [0-9]+ 天|已到期/);
 await expect(summary).toContainText('可轉傳點數：剩 0 點');
 await expect(summary.locator('button,input')).toHaveCount(0);
 const emit=(business,usage,offset=0)=>page.evaluate(({business,usage,offset})=>window.dispatchEvent(new CustomEvent('member-system:merchant-usage',{detail:{business,usage,observedAt:Date.now()+offset}})),{business,usage,offset});
 await emit('other-merchant',{expiresAt:null,forwardingQuota:{unlimited:true,available:null,reserved:0}});
 await expect(summary).toContainText('剩 0 點');
 await emit(data.business.slug,{expiresAt:null,forwardingQuota:{unlimited:false,available:2,reserved:0}});
 await expect(summary).toContainText('剩 2 點');
 await expect(summary).toContainText('使用期限：無期限');
 await emit(data.business.slug,{expiresAt:null,forwardingQuota:{unlimited:false,available:0,reserved:0}},-60000);
 await expect(summary).toContainText('剩 2 點');
 await emit(data.business.slug,{expiresAt:null,forwardingQuota:null},50);
 await expect(summary).not.toContainText('可轉傳點數');
 await expect(summary).toContainText('使用期限：無期限');
 await page.evaluate(()=>window.dispatchEvent(new Event('member-admin-session-cleared')));
 await expect(summary).toHaveCount(0);
});
