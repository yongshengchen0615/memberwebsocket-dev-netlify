const {test,expect}=require('playwright/test');
const {startFixture,transport,fixture}=require('./admin-fixture.cjs');
let host;
test.beforeAll(async()=>{host=await startFixture();});
test.afterAll(async()=>{await host.close();});

function gate(){
 let release;
 const wait=new Promise(resolve=>{release=resolve;});
 return {wait,release};
}
async function setup(page,info,live=false){
 const run=info.testId, calls=[], errors=[];
 const controls={calls,errors,roster:[]};
 const data=fixture();
 data.members.forEach((member,i)=>{
  member.isTestAccount=false;
  member.lineUserId='U'+String(i+1).repeat(32);
  if(!i)member.displayName='王小姐';
 });
 host.sessions.set(run,data);
 if(live)await page.route(host.base+'/fixture.js',async route=>{
  const response=await route.fetch();
  const body=(await response.text()).replace('subscribeRealtime:()=>()=>{}',
   'subscribeRealtime:(_,surface,callback)=>{window.usageChanged=callback;return ()=>{};}');
  await route.fulfill({response,body});
 });
 page.on('pageerror',e=>errors.push(e.message));
 await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
 await page.route(host.base+'/functions/v1/**',async route=>{
  const {action,operation,...payload}=route.request().postDataJSON();
  const session=host.sessions.get(run);
  const ok=data=>route.fulfill({json:{ok:true,data}});
  if(action==='admin.members.list'){
   controls.roster.push(payload);
   if(controls.blockRoster){const g=controls.blockRoster;controls.blockRoster=null;await g.wait;}
   if(controls.failRoster){
    controls.failRoster=false;
    return route.fulfill({status:503,json:{ok:false,error:{code:'TEMPORARY',message:'暫時無法載入會員'}}});
   }
  }
  if(action!=='admin.member-records.list'||!payload.usagePage)
   return ok(await transport(session,action||operation,payload,new URL(route.request().url()).pathname.split('/').at(-1)));
  const {filter,subfilter,cursor}=payload.usagePage;
  calls.push(payload);
  if(controls.block){const g=controls.block;controls.block=null;await g.wait;}
  if(controls.fail){controls.fail=false;return route.fulfill({status:503,json:{ok:false,error:{code:'TEMPORARY',message:'暫時無法載入紀錄'}}});}
  const total=!payload.lineUserId?55:payload.lineUserId===session.members[0].lineUserId?8:0;
  const offset=controls.overlap&&cursor==='20'?19:Number(cursor||0);
  const set=Array.from({length:total},(_,i)=>i+1).filter(n=>filter==='all'||filter==='presence'&&(subfilter==='all'||subfilter===(n>47?'offline':'online')));
  const rows=set.slice(offset,offset+20).map(n=>({
   recordId:'presence:'+n,occurredAt:'2026-12-31T12:00:00Z',event:n>47?'offline':'online',surface:'member',
   displayName:payload.lineUserId?'王小姐':n===1?'<img src=x onerror=alert(1)>':'會員 '+n,memberCode:'M'+n,
  }));
  return ok({records:{presence:rows},nextCursor:set.length>offset+20?String(offset+20):null});
 });
 await page.goto(host.base+'/admin/?run='+run);
 await expect(page.locator('#adminView')).toBeVisible();
 controls.member=host.sessions.get(run).members[0].lineUserId;
 await page.locator('#memberUsageTab').click();
 return controls;
}
for(const width of [320,768,1440])test('AC489-01 55 records, scroll, select and clear at '+width,async({page},info)=>{
 await page.setViewportSize({width,height:820});
 const h=await setup(page,info);
 const list=page.locator('#memberRecordsList'),rows=list.locator('article');
 await expect(rows).toHaveCount(20);
 await expect(rows.first()).toContainText('<img src=x');
 await expect(list.locator('img')).toHaveCount(0);
 expect(h.calls).toHaveLength(1);
 await rows.first().evaluate(node=>node.scrollIntoView({block:"center"}));
 const path=info.outputPath('usage-'+width+'.png');
 await page.screenshot({path});
 await info.attach('usage-'+width,{path,contentType:'image/png'});
 expect(h.calls[0].lineUserId).toBeUndefined();
 const bottom=()=>page.locator('#memberUsageLoadMore').scrollIntoViewIfNeeded();
 await bottom();await expect(rows).toHaveCount(40);
 await bottom();await expect(rows).toHaveCount(55);
 await expect(page.locator('#memberUsageFeedStatus')).toContainText('全部');
 await expect(page.locator('#memberUsageLoadMore')).toBeHidden();
 expect(new Set(await rows.evaluateAll(all=>all.map(r=>r.dataset.recordId))).size).toBe(55);
 expect(h.calls.map(c=>c.usagePage.cursor||'')).toEqual(['','20','40']);
 await page.locator('#memberUsageSelect').selectOption(h.member);
 await expect(rows).toHaveCount(8);
 await expect(rows.first()).toContainText('王小姐');
 await page.locator('#memberUsageSelect').selectOption('');
 await expect(rows).toHaveCount(20);
 expect(h.calls.at(-1).lineUserId).toBeUndefined();
 expect(h.calls.map(c=>c.usagePage.cursor||'')).toEqual(['','20','40','','']);
 expect(await page.locator('#memberUsagePanel').evaluate(n=>n.scrollWidth<=n.clientWidth+1)).toBe(true);
 expect(h.errors).toEqual([]);
});

test('AC489-02 keep rows through a failure, retry the same cursor once and deduplicate overlapping pages',async({page},info)=>{
 const h=await setup(page,info);
 const rows=page.locator('#memberRecordsList article'),more=page.locator('#memberUsageLoadMore');
 await expect(rows).toHaveCount(20);
 const hold=h.block=gate();
 h.fail=true;
 await more.evaluate(b=>{b.click();b.click();});
 await expect(more).toBeDisabled();
 await expect(page.locator('#memberUsageFeedStatus')).toContainText('正在載入');
 hold.release();
 await expect(more).toHaveText('重試載入');
 await expect(rows).toHaveCount(20);
 h.overlap=true;
 await more.evaluate(b=>b.click());
 await expect(rows).toHaveCount(39);
 await more.scrollIntoViewIfNeeded();
 await expect(rows).toHaveCount(55);
 expect(h.calls.map(c=>c.usagePage.cursor||'')).toEqual(['','20','20','39']);
 expect(new Set(await rows.evaluateAll(all=>all.map(r=>r.dataset.recordId))).size).toBe(55);
 expect(h.errors).toEqual([]);
});

test('AC489-02 remote subtype beyond first page, empty view and late response after selecting another member',async({page},info)=>{
 const h=await setup(page,info),rows=page.locator('#memberRecordsList article');
 await expect(rows).toHaveCount(20);
 const hold=h.block=gate();
 const delayed=page.waitForResponse(r=>r.request().method()==='POST'&&r.request().postDataJSON()?.usagePage?.cursor==='20');
 await page.locator('#memberUsageLoadMore').evaluate(b=>b.click());
 await expect.poll(()=>h.calls.length).toBe(2);
 await page.locator('#memberUsageSelect').selectOption(h.member);
 await expect(rows).toHaveCount(8);
 hold.release();
 await (await delayed).finished();
 await expect(rows).toHaveCount(8);
 await expect(rows.first()).toContainText('王小姐');
 await page.locator('#memberUsageSelect').selectOption('');
 await expect(rows).toHaveCount(20);
 await page.locator('[data-record-filter="presence"]').click();
 await expect.poll(()=>h.calls.at(-1).usagePage.filter).toBe('presence');
 await page.locator('#memberRecordsSubfilter').selectOption('offline');
 await expect(rows).toHaveCount(8);
 await expect(rows.first()).toContainText('會員 48');
 await page.locator('#memberRecordsSubfilter').selectOption('other');
 await expect(page.locator('#memberRecordsEmpty')).toBeVisible();
 await expect(rows).toHaveCount(0);
 expect(h.errors).toEqual([]);
});

test('AC489-03 removing the member record capability clears the page and a pending page cannot restore it',async({page},info)=>{
 const h=await setup(page,info),rows=page.locator('#memberRecordsList article');
 await expect(rows).toHaveCount(20);
 const hold=h.block=gate();
 const delayed=page.waitForResponse(r=>r.request().method()==='POST'&&r.request().postDataJSON()?.usagePage?.cursor==='20');
 await page.locator('#memberUsageLoadMore').evaluate(b=>b.click());
 await expect.poll(()=>h.calls.length).toBe(2);
 await page.evaluate(()=>window.BusinessWorkspace.apply({features:{membership:true},operatorCapabilities:{memberRecords:false}}));
 await expect(page.locator('#memberUsageTab')).toBeHidden();
 await expect(rows).toHaveCount(0);
 hold.release();
 await (await delayed).finished();
 await expect(page.locator('#memberUsageSelect option')).toHaveCount(1);
 await expect(rows).toHaveCount(0);
 expect(h.calls).toHaveLength(2);
 expect(h.errors).toEqual([]);
});

test('AC489-04 the member picker pages separately, retries failed searches and cancels pending input on exit',async({page},info)=>{
 const h=await setup(page,info);
 const rows=page.locator('#memberRecordsList article'),select=page.locator('#memberUsageSelect');
 await expect(rows).toHaveCount(20);
 await page.locator('#memberUsageNext').click();
 await expect(select).toContainText('TEST3');
 expect(h.calls).toHaveLength(1);
 await select.selectOption({index:1});
 await expect(page.locator('#memberRecordsEmpty')).toBeVisible();
 h.failRoster=true;
 await page.locator('#memberUsageSearch').fill('王');
 await expect(rows).toHaveCount(20);
 await page.locator('#memberUsageRosterRetry').click();
 await expect(select).toBeEnabled();
 await expect(select).toContainText('王小姐');
 expect(h.roster.slice(-2).map(p=>[p.memberQuery,p.memberKind,p.memberPage])).toEqual([['王','real',1],['王','real',1]]);
 expect(h.calls).toHaveLength(3);
 const count=h.roster.length;
 await page.evaluate(()=>{
  const input=document.getElementById('memberUsageSearch');
  input.value='TEST2';
  input.dispatchEvent(new Event('input',{bubbles:true}));
  document.getElementById('memberDirectoryTab').click();
 });
 await page.locator('#memberUsageTab').click();
 await expect(select).toContainText('TEST2');
 expect(h.roster).toHaveLength(count+1);
 expect(h.errors).toEqual([]);
});

test('AC489-04 realtime preserves the loaded pages until an explicit refresh, and never joins an old request',async({page},info)=>{
 const h=await setup(page,info,true);
 const rows=page.locator('#memberRecordsList article'),refresh=page.locator('#memberUsageRefresh');
 await expect(rows).toHaveCount(20);
 await page.locator('#memberUsageLoadMore').scrollIntoViewIfNeeded();
 await expect(rows).toHaveCount(40);
 await page.evaluate(()=>window.usageChanged({reasons:['realtime'],eventTypes:['booking.completed']}));
 await expect(rows).toHaveCount(40);
 await expect(refresh).toBeVisible();
 expect(h.calls).toHaveLength(2);
 await refresh.click();
 await expect(rows).toHaveCount(20);
 expect(h.calls.map(p=>p.usagePage.cursor||'')).toEqual(['','20','']);
 await expect(refresh).toBeHidden();
 expect(h.errors).toEqual([]);
});

test('AC489-360 closing a different profile keeps the filtered member; only its explicit history action switches the picker',async({page},info)=>{
 const h=await setup(page,info);
 const rows=page.locator('#memberRecordsList article'),select=page.locator('#memberUsageSelect');
 const second=host.sessions.get(info.testId).members[1];
 const inspect=async()=>{
  await page.locator('#memberDirectoryTab').click();
  await page.locator('[data-action="view-records"]').nth(1).click();
  await expect(page.locator('#memberRecordsOverview')).toContainText(second.displayName);
 };
 await page.locator('#memberUsageSearch').fill('王');
 await expect(select.locator('option')).toHaveCount(2);
 await select.selectOption(h.member);
 await expect(rows).toHaveCount(8);
 const historyRequests=h.calls.length;
 await inspect();
 await page.locator('#closeMemberRecordsModal').click();
 await page.locator('#memberUsageTab').click();
 await expect(select).toHaveValue(h.member);
 await expect(rows).toHaveCount(8);
 await expect(page.locator('#memberUsageSelectedLabel')).toContainText('王小姐');
 expect(h.calls.at(-1).lineUserId).toBe(h.member);
 expect(h.calls).toHaveLength(historyRequests);
 await inspect();
 // A new first page can displace the member whose profile was just opened.
 const members=host.sessions.get(info.testId).members;
 members.unshift(members.pop());
 const hold=h.blockRoster=gate();
 try{
  await page.locator('#memberRecordsOpenUsage').click();
  await expect(select).toBeDisabled();
  await expect(select).toHaveValue(second.lineUserId);
 }finally{hold.release();}
 await expect(select).toBeEnabled();
 await expect(select).toHaveValue(second.lineUserId);
 await expect(select.locator('option')).toHaveCount(4);
 await expect(page.locator('#memberUsageSelectedLabel')).toContainText(second.displayName);
 await expect(page.locator('#memberUsageSearch')).toHaveValue('');
 await expect(page.locator('#memberRecordsEmpty')).toBeVisible();
 expect(h.calls.at(-1).lineUserId).toBe(second.lineUserId);
 await select.selectOption('');
 await expect(rows).toHaveCount(20);
 await select.selectOption(second.lineUserId);
 await expect(page.locator('#memberRecordsEmpty')).toBeVisible();
 expect(h.calls.at(-1).lineUserId).toBe(second.lineUserId);
 expect(h.errors).toEqual([]);
});
