const {test}=require('node:test');const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');const fs=require('node:fs');const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../ticket-booking-choice.js'),'utf8');
const booking=(id,title='QA service')=>({bookingId:id,bookingDate:'2099-01-01',startTime:'10:00',title});
function fixture(){const dom=new JSDOM('<main id="choice"></main>',{runScripts:'outside-only'});dom.window.eval(source);return {dom,choice:dom.window.document.getElementById('choice'),api:dom.window.TicketBookingChoice};}
test('batch choices require one booking eligible for every ticket',()=>{const {dom,api}=fixture();try{assert.deepEqual(Array.from(api.common([{eligibleBookings:[booking('A'),booking('B')]},{eligibleBookings:[booking('B'),booking('C')]}]),b=>b.bookingId),['B']);assert.equal(api.common([{eligibleBookings:[booking('A')]},{eligibleBookings:[]}]).length,0);assert.equal(api.common([]).length,0);}finally{dom.window.close();}});
test('several eligible bookings require an explicit choice and busy selector is locked',()=>{const {dom,choice,api}=fixture();try{let changes=0;api.mount(choice,[booking('A'),booking('B')],()=>changes++);assert.equal(api.selected(choice),'');const select=choice.querySelector('select');select.value='B';select.dispatchEvent(new dom.window.Event('change'));assert.equal(changes,1);assert.equal(api.selected(choice),'B');api.lock(choice,true);assert.equal(select.disabled,true);api.lock(choice,false);assert.equal(select.disabled,false);}finally{dom.window.close();}});
test('refresh preserves a valid choice and removes an outdated booking',()=>{const {dom,choice,api}=fixture();try{api.mount(choice,[booking('A')]);assert.equal(api.selected(choice),'A');api.mount(choice,[booking('A'),booking('B')]);assert.equal(api.selected(choice),'A');api.mount(choice,[]);assert.equal(api.selected(choice),'');assert.match(choice.textContent,/沒有符合條件/);}finally{dom.window.close();}});
test('booking titles render as text without injecting markup',()=>{const {dom,choice,api}=fixture();try{api.mount(choice,[booking('A','<img src=x onerror="alert(1)">')]);assert.equal(choice.querySelectorAll('img').length,0);assert.match(choice.textContent,/<img/);assert.equal(choice.querySelector('select').getAttribute('aria-label'),'本次使用的預約');}finally{dom.window.close();}});
async function pointFixture(eligibleBookings,practice=false){
 const dom=new JSDOM('<main id="ticketList"></main>',{runScripts:'outside-only',url:'https://qa.local/'}),w=dom.window,calls=[];
 if(practice)w.NativePointRedeemTutorialEnabled=true;
 w.eval(fs.readFileSync(path.join(__dirname,'../../ui-components.js'),'utf8'));w.eval(source);w.eval(fs.readFileSync(path.join(__dirname,'../../points/pointcard-ticket-overview.js'),'utf8'));
 w.fetch=async(_url,options)=>{const payload=JSON.parse(options.body);calls.push(payload);return {ok:payload.operation==='member.settings.get',json:async()=>payload.operation==='member.settings.get'?{ok:true,data:{maxTicketsPerRedemption:0}}:{ok:false,error:{code:'API_RESPONSE_UNCERTAIN',message:'QA uncertain'}}};};
 await w.PointCardTicketOverview.initialize({config:{supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture'},idToken:'fixture'});
 const card={cardId:'CARD',title:'QA Card',status:'active',stamps:20,rewards:[{thresholdStamps:5,ticketTemplateId:'template'}]};
 w.PointCardTicketOverview.renderSnapshot({cards:[card],cardDetails:{CARD:{card,tickets:[{ticketId:'POINT',ticketTemplateId:'template',thresholdStamps:5,ticketTitle:'QA coupon',status:'available',eligibleBookings}]}}});
 return {dom,w,calls};
}
test('real points overview disables a held ticket without an eligible confirmed booking',async()=>{const {dom,w,calls}=await pointFixture([]);try{assert.equal(w.document.querySelector('[data-ticket-select]').disabled,true);assert.match(w.document.getElementById('ticketList').textContent,/需先有已確認/);assert.equal(calls.filter(c=>c.operation==='member.redeem').length,0);}finally{dom.window.close();}});
test('real points modal requires booking selection and retries the identical usage request',async()=>{const {dom,w,calls}=await pointFixture([booking('A'),booking('B')]);try{
 const doc=w.document,check=doc.querySelector('[data-ticket-select]');check.checked=true;check.dispatchEvent(new w.Event('change',{bubbles:true}));doc.querySelector('.ticket-overview-use').click();
 const button=doc.querySelector('.ticket-batch-confirm'),select=doc.querySelector('[data-ticket-booking-choice] select');assert.equal(button.disabled,true);
 select.value='B';select.dispatchEvent(new w.Event('change'));assert.equal(button.disabled,false);
 const wait=async()=>{for(let i=0;i<50;i++){await new Promise(r=>setTimeout(r,1));if(button.textContent==='重新確認')return;}throw Error('Retry state not reached');};
 button.click();await wait();assert.match(doc.querySelector('[data-batch-message]').textContent,/QA uncertain/);assert.match(doc.querySelector('[data-batch-message]').textContent,/先重新整理.*勿重複/);assert.equal(select.disabled,false);button.click();await wait();
 const writes=calls.filter(c=>c.operation==='member.redeem');assert.equal(writes.length,2);assert.equal(writes[0].bookingId,'B');assert.equal(writes[0].requestId,writes[1].requestId);assert.deepEqual(writes[0].ticketIds,['POINT']);
 }finally{dom.window.close();}});

for (const issue of ['offline','invalid-json','internal','no-data','empty','other-request','wrong-count','other-ticket']) test('points redemption preserves unknown outcome on '+issue, async()=>{
 const {dom,w}=await pointFixture([booking('A')]);
 try {
  const doc=w.document, check=doc.querySelector('[data-ticket-select]');
  check.checked=true;check.dispatchEvent(new w.Event('change',{bubbles:true}));doc.querySelector('.ticket-overview-use').click();
  let calls=0;
  w.fetch=async(_,init)=>{
   calls++;
   const {requestId}=JSON.parse(init.body);
   if(issue==='offline') throw new TypeError('Failed to fetch');
   if(issue==='invalid-json') return {ok:true,json:async()=>{throw new SyntaxError('unexpected JSON');}};
   if(issue==='internal') return {ok:false,status:500,json:async()=>({ok:false,error:{code:'INTERNAL_ERROR',message:'服務暫時無法完成操作。'}})};
   const data={requestId,ticketCount:1,tickets:[{ticketId:'POINT'}]};
   if(issue==='other-request')data.requestId='OTHER';
   if(issue==='wrong-count')data.ticketCount=2;
   if(issue==='other-ticket')data.tickets=[{ticketId:'OTHER'}];
   return {ok:true,json:async()=>({ok:true,data:issue==='no-data'?undefined:issue==='empty'?{}:data})};
  };
  doc.querySelector('.ticket-batch-confirm').click();
  await new Promise(resolve=>w.setTimeout(resolve,0));
  assert.equal(calls,1);
  const message=doc.querySelector('[data-batch-message]').textContent;
  assert.match(message,/暫時無法確認.*先重新整理.*勿重複/);
  assert.doesNotMatch(message,/Failed to fetch|JSON|使用失敗/);
 } finally {dom.window.close();}
});
for(const scenario of ['restricted','unrestricted','unclaimed'])test('real event page loads '+(scenario==='restricted'?'restricted booking choices':scenario==='unrestricted'?'direct use with no selector':'unissued offer is not actionable without a booking'),async()=>{
 const owned=scenario!=='unclaimed', unrestricted=scenario==='unrestricted';
 const confirmedId = 'f4b9e063-28dc-4e84-8a83-4e41781344c1';
 const html=fs.readFileSync(path.join(__dirname,'../../event/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
 const dom=new JSDOM(html,{runScripts:'outside-only',url:'https://qa.local/event/'}),w=dom.window,calls=[];
 const currentSelections=[{kind:'points',id:'PT-OTHER',status:'pending'}];
 try{
  await new Promise(r=>setTimeout(r,0));w.eval(source);w.eval(fs.readFileSync(path.join(__dirname,'../../ticket-booking-selections.js'),'utf8'));w.confirm=()=>true;w.MembershipProgress={render(){}};
  w.MemberSystem={bindDialogKeyboard(){},loadConfig:async()=>({supabaseUrl:'https://fixture.supabase.co'}),signIn:async()=> 'fixture',subscribeRealtime(){},request:async(_c,_surface,_token,action,payload)=>{
   if(action==='user.event.bootstrap')return {profile:{displayName:'QA',tierKey:'general'},usedTickets:[],bookingSelections:[],usedTicketCount:0,offers:[{ticket:{eventTicketId:'EVENT',title:'QA event',ticketType:'coupon',description:'QA',usageMethod:'QA',usageInstructions:'QA',...(scenario==='restricted'?{minBookingAmountMode:'total',minBookingAmount:500,minBookingAmountLabel:'一般預約總金額滿 NT$500'}:{})},claim:owned?{claimId:'CLAIM',status:'available',ticketDescription:'QA'}:null,eligibleBookings:scenario==='restricted'?[booking(confirmedId)]:unrestricted?[booking('A'),booking('no-booking','不綁定預約，直接使用票券')]:[],canUse:owned,canClaim:!owned,tierEligible:true,availability:'active'}]};
   calls.push({action,payload});
   if(action==='user.event.booking-selections.detail')return {booking:{bookingId:confirmedId,status:'confirmed',editable:true,updatedAt:'2026-11-23T00:00:00Z',selections:currentSelections},options:{items:[{kind:'event',selectionId:'CLAIM',selectable:true}]}};
   if(action==='user.event.booking-selections.update')return {ok:true};
   throw Object.assign(new Error('QA location retry'),{code:'LOCATION_OUT_OF_RANGE'});
  }};
  w.eval(fs.readFileSync(path.join(__dirname,'../../event-ticket-ui.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname,'../../event/app.js'),'utf8'));w.dispatchEvent(new w.Event('DOMContentLoaded'));
  const wait=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,1));}throw Error(w.document.getElementById('errorMessage').textContent||'UI did not settle');};
  const doc=w.document;await wait(()=>!!doc.querySelector('[data-event-ticket-id]'));assert.equal(doc.getElementById('errorView').classList.contains('hidden'),true);
  doc.querySelector('[data-event-ticket-id]').click();const choice=doc.querySelector('[data-ticket-booking-choice]'),button=doc.getElementById('ticketModalAction');
  if(scenario==='restricted'){
   assert.equal(doc.querySelector('[data-ticket-action="bind-booking"]').textContent,'綁定已有預約使用');
   assert.equal(choice.hidden,false);assert.equal(button.disabled,false,'one eligible confirmed booking may be preselected');
   assert.equal(choice.querySelector('select').value,confirmedId);
   assert.equal(button.textContent,'綁定已有預約使用');
   button.click();
   await wait(()=>calls.some(call=>call.action==='user.event.booking-selections.update'));
   const writes=calls.filter(call=>call.action==='user.event.booking-selections.update');
   assert.equal(writes.length,1);
   assert.equal(writes[0].payload.bookingId,confirmedId);
   assert.equal(writes[0].payload.expectedUpdatedAt,'2026-11-23T00:00:00Z');
   assert.deepEqual(JSON.parse(JSON.stringify(writes[0].payload.benefits)),[{kind:'points',id:'PT-OTHER'},{kind:'event',id:'CLAIM'}]);
   assert.equal(calls.filter(call=>call.action==='user.event.ticket.redeem').length,0,'binding must never redeem immediately');
   assert.equal(calls.filter(call=>call.action==='member.friend.list').length,0,'binding must not load friend data');
  }else if(unrestricted){
    assert.equal(choice.hidden,true,'unrestricted ticket must hide the entire booking panel');
    assert.equal(button.disabled,false,'implicit direct-use booking must enable redemption');
    button.click();await wait(()=>calls.some(call=>call.action==='user.event.ticket.redeem') && button.textContent==='確認使用這張票券');
    const redemptions=calls.filter(call=>call.action==='user.event.ticket.redeem');
    assert.equal(redemptions.length,1);
    assert.equal(redemptions[0].payload.bookingId,'no-booking');
    assert.equal(redemptions[0].payload.claimId,'CLAIM');
  }else{assert.equal(choice.hidden,true);assert.equal(button.disabled,true,'a server-unissued ticket has no claim or use action');assert.doesNotMatch(button.textContent,/領取/);assert.equal(calls.length,0);}
 }finally{dom.window.close();}
});

test('AC-007: pointcard detail aggregates two bookings for one reward without duplicating the reward card', async () => {
  const { dom, w } = await pointFixture([]);
  try {
    const events = [];
    w.TicketBookingSelections = {
      createTicketReservationDisclosure(options) {
        events.push(options);
        const el = w.document.createElement('details');
        el.append(w.document.createElement('summary'));
        el.querySelector('summary').textContent = '預約使用明細（' +
          (options.bookingSelections.length + options.pendingSnapshots.length) + ' 筆）';
        return el;
      },
      async cancelPointTicket(bookingId, ticketId) { events.push({bookingId, ticketId}); }
    };
    const card = {
      cardId:'CARD', title:'QA Card', status:'active', stamps:20,
      rewards:[{rewardId:'R-PUBLIC',rewardDbId:'R-UUID',
        ticketTemplateId:'T-PUBLIC',ticketTemplateDbId:'T-UUID',
        thresholdStamps:5,rewardTitle:'QA coupon'}]
    };
    const ticket = (ticketId, bookingId, date, rewardId='R-UUID') => ({
      ticketId,rewardId,ticketTemplateId:'T-UUID',thresholdStamps:5,
      ticketTitle:'QA coupon',status:'available',
      reservedForBooking:Boolean(bookingId),
      bookingSelections: bookingId ? [{bookingId,bookingDate:date,
        startTime:'09:00',endTime:'10:00',status:'pending',editable:true}] : [],
      eligibleBookings:[]
    });
    w.PointCardTicketOverview.renderSnapshot({
      cards:[card],cardDetails:{CARD:{card,tickets:[
        ticket('PT-A','BOOKING-A','2026-10-21'),
        ticket('PT-B','BOOKING-B','2026-10-22'),
        ticket('PT-FREE',null,''),
        ticket('PT-OTHER','BOOKING-OTHER','2026-10-23','OTHER-REWARD')
      ]}}
    });
    assert.equal(w.document.querySelectorAll('.member-ticket').length,1);
    assert.equal(w.document.querySelectorAll('.ticket-overview-groups details').length,1);
    const data=events.find(e=>e.bookingSelections);
    assert.equal(data.bookingSelections.length,2);
    assert.match(w.document.querySelector('.ticket-overview-groups details').textContent,/2 筆/);
    assert.deepEqual(Array.from(data.bookingSelections,x=>x.bookingId),['BOOKING-A','BOOKING-B']);
    assert.deepEqual(Array.from(data.bookingSelections,x=>x.ticketId),['PT-A','PT-B']);
    await data.onCancelBooking(data.bookingSelections[1]);
    assert.deepEqual(events.filter(e => e.bookingId === 'BOOKING-B' && e.ticketId),
      [{bookingId:'BOOKING-B',ticketId:'PT-B'}],
      'cancelling the second booking must address exactly its own ticket');
  } finally {dom.window.close();}
});

test('AC-008: same reward snapshot receipts are counted once and keep their own ticket ID', async () => {
  const { dom, w } = await pointFixture([]);
  try {
    const seen=[];
    w.TicketBookingSelections={
      createTicketReservationDisclosure(options) {
        seen.push(options);
        return w.document.createElement('details');
      }
    };
    const card={cardId:'CARD',title:'QA Card',status:'active',stamps:20,
      rewards:[{rewardDbId:'R-UUID',thresholdStamps:5,rewardTitle:'QA coupon'}]};
    const ticket=(ticketId,receiptId)=>({
      ticketId,rewardId:'R-UUID',thresholdStamps:5,ticketTitle:'QA coupon',
      status:'available',pendingSnapshots:[{receiptId,updatedAt:'2026-10-16T00:00:00Z'}],
      eligibleBookings:[]
    });
    w.PointCardTicketOverview.renderSnapshot({cards:[card],
      cardDetails:{CARD:{card,tickets:[
        ticket('PT-A','RCPT-1'),ticket('PT-B','RCPT-1'),ticket('PT-C','RCPT-2')
      ]}}});
    assert.equal(seen.length,1);
    assert.deepEqual(Array.from(seen[0].pendingSnapshots,x=>x.receiptId),['RCPT-1','RCPT-2']);
    assert.equal(seen[0].pendingSnapshots[1].ticketId,'PT-C');
  } finally {dom.window.close();}
});

test('AC447-004: direct redemption shares the daily allowance, clears stale confirmations, and recovers after release',async()=>{
  const {dom,w,calls}=await pointFixture([booking('no-booking')]);
  try {
    const doc=w.document, overview=w.PointCardTicketOverview;
    const summary=doc.createElement('span');
    summary.id='ticketSummary';
    doc.body.append(summary);
    const card={cardId:'CARD',title:'Card',status:'active',stamps:20,
      rewards:[{thresholdStamps:5},{thresholdStamps:6}]};
    const tickets=card.rewards.map(({thresholdStamps},i)=>({ticketId:'T-'+i,thresholdStamps,
      ticketTitle:'QA '+i,status:'available',eligibleBookings:[booking('no-booking')]}));
    overview.renderSnapshot({cards:[card],cardDetails:{CARD:{card,tickets}}});
    const choice=i=>doc.querySelector('[data-ticket-select="T-'+i+'"]');
    const result=(remaining,cap=2)=>({ok:true,json:async()=>({ok:true,data:{
      maxTicketsPerRedemption:cap,pointTicketRemaining:remaining,
    }})});
    let remaining=1;
    w.fetch=async(url,options)=>{
      const payload=JSON.parse(options.body);
      calls.push(payload);
      assert.equal(payload.operation,'member.settings.get');
      return result(remaining);
    };
    await overview.refreshSettings();
    assert.match(summary.textContent,/每日上限 2 張.*今日剩餘 1 張/);
    choice(0).click();
    assert.equal(choice(1).disabled,true);
    doc.querySelector('.ticket-overview-use').click();
    assert.equal(doc.querySelector('#ticketBatchModal').classList.contains('hidden'),false);
    remaining=0;
    await overview.refreshSettings();
    assert.equal(doc.querySelector('#ticketBatchModal').classList.contains('hidden'),true);
    assert.equal(choice(0).checked,false);
    assert.equal(choice(0).disabled,true);
    assert.equal(doc.querySelector('.ticket-overview-use').disabled,true);
    assert.match(summary.textContent,/今日剩餘 0 張/);
    let release;
    w.fetch=()=>new Promise(resolve=>{release=resolve;});
    const older=overview.refreshSettings();
    w.fetch=async()=>result(2);
    await overview.refreshSettings();
    release(result(0));
    await older;
    assert.match(summary.textContent,/今日剩餘 2 張/);
    choice(0).click();
    assert.equal(choice(1).disabled,false);
    w.fetch=async()=>result(null,0);
    await overview.refreshSettings();
    assert.match(summary.textContent,/不限張數/);
    assert.equal(calls.some(c=>c.operation==='member.redeem'),false);
  } finally {dom.window.close();}
});

test('R3 native point ticket redemption simulates original confirmed booking flow and restores selection',async()=>{
 const {dom,w,calls}=await pointFixture([booking('A'),booking('B')],true);try{
  const doc=w.document,selectTicket=()=>doc.querySelector('[data-ticket-select]');
  selectTicket().checked=true;selectTicket().dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(w.NativePointRedeemPractice.start(()=>true),true);assert.equal(selectTicket().checked,false);
  selectTicket().checked=true;selectTicket().dispatchEvent(new w.Event('change',{bubbles:true}));
  doc.querySelector('.ticket-overview-use').click();
  const button=doc.querySelector('.ticket-batch-confirm'),select=doc.querySelector('[data-ticket-booking-choice] select');
  assert.equal(button.disabled,true);select.value='B';select.dispatchEvent(new w.Event('change'));
  button.click();assert.match(doc.querySelector('[data-batch-title]').textContent,/模擬使用完成/);
  assert.equal(calls.filter(c=>c.operation==='member.redeem').length,0);
  button.click();assert.equal(doc.getElementById('ticketBatchModal').classList.contains('hidden'),true);assert.equal(selectTicket().checked,true);
  doc.querySelector('.ticket-overview-use').click();
  assert.equal(doc.querySelector('[data-ticket-booking-choice] select').value,'','practice must not preselect a real booking');
  assert.equal(button.disabled,true);
  assert.equal(calls.filter(c=>c.operation==='member.redeem').length,0);
 }finally{dom.window.close();}
});

test('R3+AC447: a quota update after simulated redemption leaves a closable result and no stale selection',async()=>{
  const {dom,w,calls}=await pointFixture([booking('A')],true);
  try {
    const doc=w.document, overview=w.PointCardTicketOverview, practice=w.NativePointRedeemPractice;
    const choice=()=>doc.querySelector('[data-ticket-select]');
    const use=doc.querySelector('.ticket-overview-use');
    let remaining=1;
    w.fetch=async(_url,options)=>{
      const payload=JSON.parse(options.body);
      calls.push(payload);
      assert.equal(payload.operation,'member.settings.get');
      return {ok:true,json:async()=>({ok:true,data:{maxTicketsPerRedemption:2,pointTicketRemaining:remaining}})};
    };
    await overview.refreshSettings();
    assert.equal(practice.start(()=>true),true);
    choice().click();use.click();
    const result=doc.querySelector('#ticketBatchModal');
    const confirm=result.querySelector('.ticket-batch-confirm');
    confirm.click();
    assert.match(result.querySelector('[data-batch-title]').textContent,/模擬使用完成/);

    remaining=0;
    await overview.refreshSettings();
    assert.equal(result.classList.contains('hidden'),false,'a result is no longer a pending redemption');
    assert.equal(choice().checked,false);
    assert.equal(choice().disabled,true);
    assert.equal(confirm.textContent,'關閉');
    assert.equal(confirm.disabled,false);
    confirm.click();
    assert.equal(practice.active(),false);
    assert.equal(result.classList.contains('hidden'),true);

    remaining=1;
    await overview.refreshSettings();
    assert.equal(practice.start(()=>true),true);
    choice().click();
    assert.equal(use.disabled,false);
    use.click();
    assert.equal(result.classList.contains('hidden'),false);
    assert.equal(confirm.dataset.mode,'redeem');
    assert.equal(calls.every(call=>call.operation==='member.settings.get'),true);
  } finally {dom.window.close();}
});

test('R3 native point cancel practice ignores stale detached controls after eligibility refresh',async()=>{
 const {dom,w,calls}=await pointFixture([],true);try{
  w.eval(fs.readFileSync(path.join(__dirname,'../../ticket-booking-selections.js'),'utf8'));
  let realCalls=0;w.MemberSystem={request:async()=>{realCalls++;throw Error('No real mutation');}};w.confirm=()=>true;
  const card={cardId:'CARD',title:'QA card',status:'active',stamps:20,rewards:[{rewardDbId:'R-1',thresholdStamps:5,rewardTitle:'QA coupon'}]};
  const held={ticketId:'P-1',rewardId:'R-1',thresholdStamps:5,ticketTitle:'QA coupon',status:'available',reservedForBooking:true,bookingSelections:[{bookingId:'f4b9e063-28dc-4e84-8a83-4e41781344c1',status:'pending',editable:true}],eligibleBookings:[]};
  const snap={cards:[card],cardDetails:{CARD:{card,tickets:[held]}}};
  w.PointCardTicketOverview.renderSnapshot(snap);assert.equal(w.NativePointRedeemPractice.start(()=>true),true);
  const stale=w.document.querySelector('.ticket-reservation-cancel');assert.ok(stale);
  held.bookingSelections[0].editable=false;w.PointCardTicketOverview.renderSnapshot(snap);
  assert.equal(w.document.querySelector('.ticket-reservation-cancel'),null);
  stale.click();await new Promise(r=>setTimeout(r,10));
  assert.equal(realCalls,0);assert.equal(calls.filter(c=>c.operation==='member.redeem').length,0);assert.equal(held.bookingSelections.length,1);
 }finally{dom.window.close();}
});

test('R3 native event transfer uses original modal and stale practice launcher cannot reopen real modal',async()=>{
 const html=fs.readFileSync(path.join(__dirname,'../../event/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
 const dom=new JSDOM(html,{runScripts:'outside-only',url:'https://qa.local/event/'}),w=dom.window,calls=[];
 try{
  await new Promise(r=>setTimeout(r,0));w.NativeEventTicketTutorialEnabled=true;w.confirm=()=>true;w.MembershipProgress={render(){}};
  const offer={ticket:{eventTicketId:'EVENT-NATIVE',title:'QA活動券',ticketType:'coupon',description:'QA'},claim:{claimId:'CLAIM-NATIVE',status:'available'},eligibleBookings:[booking('no-booking')],canUse:true,tierEligible:true,availability:'active'};
  w.MemberSystem={bindDialogKeyboard(){},loadConfig:async()=>({}),signIn:async()=> 'fixture',subscribeRealtime(){},request:async(_c,_surface,_token,action,payload)=>{
    if(action==='user.event.bootstrap')return {profile:{displayName:'QA',memberCode:'QA-SELF'},usedTickets:[],offers:[offer],bookingSelections:[]};
    calls.push({action,payload});throw Error('Must stay local');}};
  for(const f of ['ticket-booking-choice.js','ticket-booking-selections.js','event-ticket-ui.js','event/app.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../'+f),'utf8'));
  w.dispatchEvent(new w.Event('DOMContentLoaded'));
  const doc=w.document,wait=async cond=>{for(let i=0;i<100;i++){if(cond())return;await new Promise(r=>setTimeout(r,2));}throw Error('Native event fixture did not settle');};
  await wait(()=>!doc.getElementById('eventView').classList.contains('hidden'));
  assert.equal(w.NativeEventTicketPractice.start(()=>true),true);
  const stale=doc.querySelector('[data-ticket-action="transfer"]');assert.ok(stale);stale.click();
  await wait(()=>doc.getElementById('ticketTransferFriendSelect').options.length===2);
  const select=doc.getElementById('ticketTransferFriendSelect');select.value='PRACTICE-EVENT-FRIEND';select.dispatchEvent(new w.Event('change'));
  doc.getElementById('ticketTransferButton').click();assert.match(doc.getElementById('ticketModalResult').textContent,/模擬轉贈完成/);
  w.NativeEventTicketPractice.stop();assert.equal(doc.getElementById('ticketModal').classList.contains('hidden'),true);
  stale.click();assert.equal(doc.getElementById('ticketModal').classList.contains('hidden'),true);assert.deepEqual(calls,[]);
  assert.equal(offer.claim.status,'available');
 }finally{dom.window.close();}
});
