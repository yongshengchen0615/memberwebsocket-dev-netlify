const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),site='https://booking-fixture.test',api='https://fixture.supabase.co';
const line={memberLiffId:'2010787602-member',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const config={supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'fixture',...line};
const profile={lineUserId:'U'+'1'.repeat(32),profileComplete:true,displayName:'合成會員',status:'active',surname:'陳',salutation:'mr',phone:'0912345678'};
function gate(){let release;const wait=new Promise(r=>{release=r;});return{wait,release};}
async function expectOneWeekday(button,date){
 const weekday='日一二三四五六'[new Date(date+'T00:00:00Z').getUTCDay()];
 const label=await button.getAttribute('aria-label');
 expect(label?.match(/星期[日一二三四五六]/g)).toEqual(['星期'+weekday]);
}
async function fixture(page,{memberOptions={},calendarDenied=false,bootstrapDenied=false,lazyHistory=false,firstDayFailure=false,fixtureSite=site,querySuffix='',holdBookingSdk=false,holdSnapshotHistory=false,snapshotGrant=false,benefitGrant=false,offerDetails=false,pointsPreview=false,activityPreview=false,slotStreaming=false,holdBenefits=false,technicianFilter=false,collectiveLeave=false,dayRanges,optionalPrimary=false,noDesignation=false,requiredPrimaryDated=false,requiredEmptyWorking=false,requiredEmptyWorkingScoped=false,requiredEmptyWorkingClosed=false,restrictedOnsiteDisabled=false,restrictedFemaleService=false,pendingLimitFixture=false,pendingLimitRace=false,holdBusinessContext=false,dateStaffFilter=false,primaryDateStaffFilter=false,multiPrimaryDateStaff=false,manyDateStaff=false,limitedDateStaff=false,dateHorizon=false,invalidMonthHorizon=false,nativePractice=false,nativeHistory=false,nativeSnapshot=null,nativeTierView=false,practiceTicket=null,companionFriends=[]}={}){
 if(nativePractice)await page.addInitScript(()=>{window.NativeBookingTutorialEnabled=true;});
 if(nativeSnapshot!==null)await page.addInitScript(()=>{window.qaPracticeDeviceCalls={gps:0,camera:0};Object.defineProperty(navigator.geolocation,'getCurrentPosition',{configurable:true,value:()=>{qaPracticeDeviceCalls.gps++;throw Error('教學不應讀取定位');}});Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{qaPracticeDeviceCalls.camera++;throw Error('教學不應開啟相機');}}});});
 const hold=gate(),historyHold=gate(),sdkHold=gate(),snapshotHold=gate(),benefitsHold=gate(),calls=[],requests=[],sdkRequests=[];
 const contextRequested=gate(),contextHold=gate();
 const currentMonth=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
 const today=currentMonth+'-01',closed=currentMonth+'-12',open=currentMonth+'-15',secondOpen=currentMonth+'-16';
 const nextMonth=new Date(Date.UTC(Number(currentMonth.slice(0,4)),Number(currentMonth.slice(5)),1)).toISOString().slice(0,7);
 const pendingDate=nextMonth+'-02',otherMonthConfirmed=nextMonth+'-03';
 const monthEnd=new Date(Date.UTC(Number(nextMonth.slice(0,4)),Number(nextMonth.slice(5)),0)).toISOString().slice(0,10);
 const extraStaff=manyDateStaff?Array.from({length:11},(_,i)=>({technicianId:'tech-extra-'+i,name:i===10?'50號｜完整長名稱的合成測試技師':String(10+i)+'號技師',isActive:true,allowedServiceIds:null})):[];
 if(multiPrimaryDateStaff&&manyDateStaff)extraStaff[4].name='37號｜活動專屬長名稱的合成測試技師';
 let syncRevision=0,calendarUnavailable=false,sharedCoworker=true,featureOverride={};
 let pendingBookingGate=pendingLimitFixture?{blocked:true,limit:2,recordDates:[pendingDate,open,otherMonthConfirmed],records:[
  {date:pendingDate,status:'pending',startTime:'10:00',endTime:'11:00'},
  {date:pendingDate,status:'pending',startTime:'12:00',endTime:'13:00'},
  {date:pendingDate,status:'confirmed',startTime:'15:00',endTime:'16:00'},
  {date:open,status:'confirmed',startTime:'13:00',endTime:'14:00'},
  {date:otherMonthConfirmed,status:'confirmed',startTime:'16:00',endTime:'17:00'},
 ]}:null;
 await page.route(fixtureSite+'/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p==='/business-context.js'&&holdBusinessContext){
   contextRequested.release();
   await contextHold.wait;
  }
  if(p.endsWith('config.json'))return route.fulfill({json:config});
  const f=path.resolve(root,'.'+(p.endsWith('/')?p+'index.html':p));
  if(!f.startsWith(root+path.sep)||!fs.existsSync(f))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(f)});
 });
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'fixture-token',getDecodedIDToken:()=>({name:'合成會員'})}"}));
 await page.route('https://cdn.jsdelivr.net/**',async r=>{
  sdkRequests.push(r.request().url());
  if(holdBookingSdk)await sdkHold.wait;
  return r.abort();
 });
 if(slotStreaming) await page.addInitScript(({api})=>{
  const realFetch=window.fetch.bind(window),frames=[];
  window.fixtureSlotStreams=frames;
  window.fetch=async (endpoint,init)=>{
   if(String(endpoint)===api+'/functions/v1/booking-group-slots-api'){
    const input=JSON.parse(init.body);
    const encoder=new TextEncoder();
    let stream,resolveLegacy;
    const legacy=new Promise(resolve=>{resolveLegacy=resolve;});
    const response=new Response(new ReadableStream({start(controller){stream=controller;}}),
      {headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}});
    frames.push({
     input,
     aborted:()=>init.signal?.aborted===true,
     push(frame){ stream.enqueue(encoder.encode(JSON.stringify(frame)+'\n')); },
     fragment(value){ stream.enqueue(encoder.encode(value)); },
     finish(data){ stream.enqueue(encoder.encode(JSON.stringify({type:'done',data})+'\n')); stream.close(); resolveLegacy(Response.json({ok:true,data:{...data,slots:[]}})); },
     close(){ stream.close(); },
    });
    if(input.slotStream===1)return response;
    return legacy;
   }
   return realFetch(endpoint,init);
  };
 },{api});
 await page.route(api+'/**',async r=>{
  if(r.request().method()!=='POST')return r.fulfill({status:204});
  const input=r.request().postDataJSON();calls.push(input.action);requests.push(input);
  let data={};
  if(input.action==='platform.business.public')data={business:'fixture-shop',name:'測試店',features:{booking:true,membership:true,...((snapshotGrant||pointsPreview||activityPreview)?{points:true}:{}),...(benefitGrant?{events:true}:{}),...(activityPreview?{calendar:true}:{}),...featureOverride},line};
  if((input.action==='user.booking.bootstrap'&&input.view!=='day-history')||input.action==='user.member.bootstrap')await hold.wait;
  if(input.action==='user.booking.bootstrap'){
    if(input.view==='day-history'){
     if(firstDayFailure && requests.filter(row=>row.action==='user.booking.bootstrap'&&row.view==='day-history').length===1) {
      return r.fulfill({status:503,json:{ok:false,error:{code:'DATABASE_ERROR'}}});
     }
     if(input.bookingDate===open)await historyHold.wait;
     data={historyDate:input.bookingDate,cancellationMode:'approval',bookings:input.bookingDate===open?[{
      bookingId:'old-day',bookingDate:open,status:'confirmed',startTime:'13:00',endTime:'14:00',
      totalDurationMinutes:60,totalAmount:0,items:[],
     },{
      bookingId:'completed-day',bookingDate:open,status:'completed',startTime:'14:00',endTime:'15:00',
      totalDurationMinutes:60,totalAmount:0,items:[],
     }]:pendingLimitFixture&&input.bookingDate===otherMonthConfirmed?[{
      bookingId:'later-confirmed',bookingDate:otherMonthConfirmed,status:'confirmed',startTime:'16:00',endTime:'17:00',
      totalDurationMinutes:60,totalAmount:0,items:[],
     }]:[]};
    }else{
     data={today,settings:{...memberOptions,minAdvanceDays:0,maxAdvanceDays:invalidMonthHorizon?0:dateHorizon?90:25,...(invalidMonthHorizon?{maxAdvanceMonths:1,latestBookingDate:null}:dateHorizon?{maxAdvanceMonths:1,latestBookingDate:monthEnd}:{})},services:[],bookings:[],cancellationMode:'approval'};
     if(lazyHistory&&input.view==='date-first')data.historyMode='by-date';
     if(pointsPreview) data.settings.serviceTypeRewards=[{serviceType:'腳底',pointCardId:'foot',pointCardTitle:'腳底集點卡',minutesPerPoint:30,rewardAvailable:true,rewardExpiresOn:null}];
     if(pointsPreview&&multiPrimaryDateStaff) data.settings.serviceTypeRewards.push({
      serviceType:'身體',pointCardId:'body',pointCardTitle:'身體服務專屬集點卡（合成長名稱）',
      minutesPerPoint:15,rewardAvailable:true,rewardExpiresOn:null
     });
     if(slotStreaming||technicianFilter) data.services=[
      {serviceId:'80000000-0000-4000-8000-000000000001',title:'腳底服務',description:'__TYPE__:腳底',durationMinutes:30,priceAmount:600,...(pointsPreview?{serviceType:'腳底',countsTowardMembership:true}:{})},
      {serviceId:'80000000-0000-4000-8000-000000000002',title:'指壓服務',description:'__TYPE__:身體',durationMinutes:30,priceAmount:600,...(pointsPreview&&multiPrimaryDateStaff?{serviceType:'身體',countsTowardMembership:true}:{}),...(restrictedFemaleService?{femaleRequiresFemaleTechnician:true}:{})}
     ];
    }
   }
  if(nativeHistory&&input.action==='user.booking.bootstrap'){
   data.serverNow=today+'T00:00:00Z';data.cancellationMode='direct';
   if(input.view==='day-history'&&input.bookingDate===open)data.bookings=[{bookingId:'old-day',bookingDate:open,status:'confirmed',updatedAt:today+'T01:00:00Z',startTime:'13:00',endTime:'13:40',startAt:open+'T13:00:00+08:00',endAt:open+'T13:40:00+08:00',totalDurationMinutes:40,totalAmount:600,items:[{serviceId:'80000000-0000-4000-8000-000000000001',serviceTitle:'腳底服務',quantity:1,unitDurationMinutes:30,unitPriceAmount:600}]}];
  }
  if(input.action==='user.member.bootstrap')data={profile};
  if(nativeTierView&&input.action==='user.member.monthly-tier-benefits')data={month:'2026-12',tiers:[{key:'general',label:'一般會員',styleKey:'forest',offers:[]},{key:'silver',label:'銀級會員',styleKey:'lavender',offers:[]}]};
  if(pendingLimitFixture&&input.action==='user.booking.sync.status')data={revision:String(syncRevision)};
  if(practiceTicket&&input.action==='user.booking.benefits')data={
   eventTicketMaxPerDay:1,eventTicketRemaining:practiceTicket.remaining,
   items:[{kind:'event',id:'event',selectionId:'EC-TEST',selectable:true,title:'合成活動券',statusLabel:'可使用'}],
  };
  if(practiceTicket?.pending&&input.action==='user.booking.bootstrap'&&input.view==='day-history'){
   practiceTicket.requested.release();
   await practiceTicket.pending.wait;
   if(practiceTicket.serverNow)data.serverNow=practiceTicket.serverNow;
  }
  if(input.action==='user.booking.benefits'&&holdBenefits) await benefitsHold.wait;
  if(input.action==='user.booking.benefits'&&offerDetails===true)data={eventTicketMaxPerDay:2,eventTicketRemaining:1,pointTicketMaxPerRedemption:1,items:[
    {kind:'event',id:'fixture-offer',selectionId:'fixture-offer-claim',title:'腳底優惠券',selectable:true,locked:false,requiredServiceIds:['80000000-0000-4000-8000-000000000001'],requiredServiceMatchMode:'any',conditionLabel:'每日最多使用 2 張 · 預約項目限制：需預約「腳底」項目類型'},
    {kind:'event',id:'fixture-other',selectionId:'fixture-other-claim',title:'不符合指壓券',selectable:true,locked:false,requiredServiceIds:['80000000-0000-4000-8000-000000000002'],requiredServiceMatchMode:'any',conditionLabel:'不符合不顯示'}
  ]};
  if(input.action==='user.booking.benefits'&&offerDetails?.items)data=offerDetails;
  if(slotStreaming&&input.action==='user.booking.group.bootstrap'&&input.view!=='day-history') data={settings:{maxPartySize:1,requirePrimaryTechnician:false},technicians:[]};
  if((technicianFilter||optionalPrimary||dateStaffFilter||limitedDateStaff||primaryDateStaffFilter||multiPrimaryDateStaff)&&input.action==='user.booking.group.bootstrap'&&input.view!=='day-history') data={
   settings:{maxPartySize:2,requirePrimaryTechnician:!(optionalPrimary||dateStaffFilter||limitedDateStaff),primaryTechnicianId:(dateStaffFilter||limitedDateStaff||noDesignation)?'':'tech-foot',...(noDesignation?{primaryTechnicianIds:[]}:{}),...(multiPrimaryDateStaff?{primaryTechnicianIds:['tech-foot','tech-body']}:{}),...(multiPrimaryDateStaff&&optionalPrimary?{memberPrimaryOptional:true}:{}),...(limitedDateStaff?{memberTechnicianRestricted:true,allowMemberOnsiteGeneral:false,allowMemberOnsiteFemale:false}:requiredEmptyWorkingScoped?{memberTechnicianRestricted:true}:{}),...((requiredPrimaryDated||primaryDateStaffFilter)?{allowMemberOnsiteGeneral:!restrictedOnsiteDisabled,allowMemberOnsiteFemale:!restrictedOnsiteDisabled}:{})},
   technicians:[
    {technicianId:'tech-foot',name:'腳底技師',isActive:true,allowedServiceIds:['80000000-0000-4000-8000-000000000001']},
    {technicianId:'tech-body',name:'指壓技師',isActive:true,allowedServiceIds:['80000000-0000-4000-8000-000000000002']},
    {technicianId:'tech-all',name:'全項目技師',isActive:true,allowedServiceIds:null},
    {technicianId:'tech-none',name:'未設定項目技師',isActive:true,allowedServiceIds:[]},...extraStaff
   ],
  };
  if(companionFriends.length && input.action==='user.booking.group.bootstrap' && input.view!=='day-history') data.companionFriends = companionFriends;
  if(multiPrimaryDateStaff&&manyDateStaff&&input.action==='user.booking.group.bootstrap'&&input.view!=='day-history')
   data.settings.primaryTechnicianIds.push(...extraStaff.slice(0,5).map(t=>t.technicianId));
  if(primaryDateStaffFilter&&input.action==='user.booking.group.bootstrap'&&input.view!=='day-history')data.technicians=data.technicians.filter(t=>t.technicianId!=='tech-none');
  if((limitedDateStaff||requiredEmptyWorkingScoped)&&input.action==='user.booking.group.bootstrap'&&input.view!=='day-history')data.technicians=data.technicians.filter(t=>['tech-foot','tech-body'].includes(t.technicianId));
  if(input.action==='user.booking.group.bootstrap' && input.view==='day-history')data={
   historyDate:input.bookingDate,
   bookingGroups:input.bookingDate===open ? {'old-day':{partySize:1,participants:[{items:[],memberNote:'原本的備註'}]}} : {},
  };
  if(nativeHistory&&input.action==='user.booking.group.bootstrap'&&input.view==='day-history'&&input.bookingDate===open)data.bookingGroups={'old-day':{partySize:1,technicianId:'tech-foot',technicianName:'腳底技師',participants:[{gender:'male',technicianId:'tech-foot',technicianName:'腳底技師',memberNote:'原本的備註',items:[{serviceId:'80000000-0000-4000-8000-000000000001',quantity:1,serviceTitle:'腳底服務',unitDurationMinutes:30,unitPriceAmount:600}]}]}};
  if(pendingLimitRace && input.action==='user.booking.group.create'){
    pendingBookingGate={blocked:true,limit:1,recordDates:[pendingDate]};
    return r.fulfill({status:409,json:{ok:false,error:{code:'BOOKING_PENDING_LIMIT_REACHED',message:'待確認預約已達上限。'}}});
  }
  if(optionalPrimary&&input.action==='user.booking.group.create')data={booking:{
   bookingId:'submitted-one',bookingDate:open,startTime:'10:00',endTime:'10:40',status:'pending',
   totalDurationMinutes:40,totalAmount:600,items:[],participants:input.participants,
  }};
  if(input.action==='member.list')data={requests:[],cancellationMode:nativeHistory?'direct':'approval'};
  if(input.action==='user.booking.receipt.list'){
    const target='BR-'+'1'.repeat(32), unrelated='BR-'+'2'.repeat(32);
    const rows=[
      {receiptId:target,status:'awaiting_review',createdAt:open+'T04:00:00Z',requestedBenefits:[{title:'連結收據票券'}]},
      {receiptId:unrelated,status:'bound',createdAt:open+'T05:00:00Z',requestedBenefits:[{title:'不應出現在通知中的其他票券'}]},
    ];
    if(input.receiptScope==='snapshots'&&holdSnapshotHistory) await snapshotHold.wait;
    // Deliberately return unrelated history in the fixture to exercise client-side narrowing too.
    data={snapshotLocationRequired:nativeSnapshot?.required===true,bookings:nativeSnapshot?.linked?[{bookingId:'old-day',canSubmitReceipt:true,updatedAt:today+'T01:00:00Z',receipt:null}]:[],submissions:rows};
  }
  if(nativeSnapshot!==null&&input.action==='user.booking.receipt.options')data={items:[{kind:'points',selectionId:'fixture-snapshot-points',title:'合成集點票券',selectable:true,cardId:'fixture-card',cardTitle:'腳底集點卡',pointBalance:5,pointCost:1},{kind:'event',selectionId:'fixture-location-ticket',title:'需要真實定位的合成票券',selectable:false,requiresLocation:true,disabledReason:'需要定位'}],pointTicketMaxPerRedemption:1,eventTicketMaxPerDay:1,usedTodayCount:0};
  if(nativeSnapshot?.dailyCaps&&input.action==='user.booking.receipt.options'){data.pointTicketRemaining=0;data.eventTicketRemaining=0;data.items.push({kind:'event',selectionId:'fixture-daily-event',title:'合成活動票券',selectable:true,requiresLocation:false});}
  if(input.action==='user.booking.calendar'){
   if(calendarUnavailable)return r.fulfill({status:503,json:{ok:false,error:{code:'PENDING_BOOKING_LIMIT_UNAVAILABLE'}}});
   if(input.view==='technician-leave'&&limitedDateStaff)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      workingTechniciansByDate:{[open]:['腳底技師','指壓技師']},
      workingTechnicianIdsByDate:{[open]:['tech-foot','tech-body']},
      selectableTechnicianIdsByDate:{[open]:['tech-foot','tech-body']}}}});
   if(input.view==='technician-leave'&&dateStaffFilter)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      workingTechniciansByDate:{[open]:['腳底技師','指壓技師',...extraStaff.map(t=>t.name)],[secondOpen]:['腳底技師','全項目技師']},
      workingTechnicianIdsByDate:{[open]:['tech-foot','tech-body',...extraStaff.map(t=>t.technicianId)],[secondOpen]:['tech-foot','tech-all']},
      selectableTechnicianIdsByDate:{[open]:['tech-foot','tech-body',...extraStaff.map(t=>t.technicianId)],[secondOpen]:['tech-foot','tech-all']}}}});
   if(input.view==='technician-leave'&&multiPrimaryDateStaff&&manyDateStaff){
    const first=extraStaff.filter((_,i)=>i!==4),second=[extraStaff[4],extraStaff[10]];
    const names={[open]:['腳底技師','全項目技師',...first.map(t=>t.name)],[secondOpen]:['指壓技師','全項目技師',...second.map(t=>t.name)]};
    const ids={[open]:['tech-foot','tech-all',...first.map(t=>t.technicianId)],[secondOpen]:['tech-body','tech-all',...second.map(t=>t.technicianId)]};
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],bookableTechniciansByDate:names,
      workingTechniciansByDate:names,workingTechnicianIdsByDate:ids,selectableTechnicianIdsByDate:ids}}});
   }
   if(input.view==='technician-leave'&&multiPrimaryDateStaff)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      bookableTechniciansByDate:{[open]:['腳底技師','全項目技師'],[secondOpen]:['指壓技師','全項目技師']},
      workingTechniciansByDate:{[open]:['腳底技師','全項目技師'],[secondOpen]:['指壓技師','全項目技師']},
      workingTechnicianIdsByDate:{[open]:['tech-foot','tech-all'],[secondOpen]:['tech-body','tech-all']},
      selectableTechnicianIdsByDate:{[open]:['tech-foot','tech-all'],[secondOpen]:['tech-body','tech-all']}}}});
   if(input.view==='technician-leave'&&primaryDateStaffFilter)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      bookableTechniciansByDate:{[open]:sharedCoworker?['腳底技師','指壓技師']:['腳底技師']},
      workingTechniciansByDate:{[open]:sharedCoworker?['腳底技師','指壓技師']:['腳底技師'],[secondOpen]:['全項目技師']},
      workingTechnicianIdsByDate:{[open]:sharedCoworker?['tech-foot','tech-body']:['tech-foot'],[secondOpen]:['tech-all']},
      selectableTechnicianIdsByDate:{[open]:sharedCoworker?['tech-foot','tech-body']:['tech-foot'],[secondOpen]:[]}}}});
   if(input.view==='technician-leave'&&requiredPrimaryDated)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      bookableTechniciansByDate:requiredEmptyWorking?{}:{[open]:['腳底技師','指壓技師']},
      ...(requiredEmptyWorking?{workingTechniciansByDate:{},workingTechnicianIdsByDate:{}}:{}),
      selectableTechnicianIdsByDate:{[open]:['tech-foot','tech-body']}}}});
   if(input.view==='technician-leave'&&collectiveLeave)
    return r.fulfill({json:{ok:true,data:{month:input.month,technicianLeave:[],
      bookableTechniciansByDate:{[open]:['王技師','林技師']}}}});
   if(calendarDenied)return r.fulfill({status:403,json:{ok:false,error:{code:'TERMS_RECONSENT_REQUIRED'}}});
   data={month:input.month,today,settings:{minAdvanceDays:0,maxAdvanceDays:invalidMonthHorizon?0:dateHorizon?90:25,...(invalidMonthHorizon?{maxAdvanceMonths:1,latestBookingDate:null}:dateHorizon?{maxAdvanceMonths:1,latestBookingDate:monthEnd}:{}),...(limitedDateStaff||requiredEmptyWorkingScoped?{memberTechnicianRestricted:true}:{})},...(pendingBookingGate?{pendingBookingGate}:{}),...(dayRanges ? {hoursByDate:{[open]:dayRanges[0],[secondOpen]:dayRanges[1]}} : {}),earliestBookingDate:today,latestBookingDate:invalidMonthHorizon?null:dateHorizon?monthEnd:currentMonth+'-26',
    occupiedDates:pendingLimitFixture&&input.month===nextMonth?[{date:otherMonthConfirmed,intervals:[{startTime:'16:00',endTime:'17:00',startAt:otherMonthConfirmed,endAt:otherMonthConfirmed}]}]
      :lazyHistory&&input.month===currentMonth?[{date:open,intervals:[{startTime:'13:00',endTime:'14:00',startAt:open,endAt:open}]}]:[],...(requiredEmptyWorkingScoped?{technicianLeaveSupported:true,allTechnicianLeaveDates:requiredEmptyWorkingClosed?[open,secondOpen]:[secondOpen],memberTechnicianRoster:{month:input.month,technicianLeave:[],bookableTechniciansByDate:{},workingTechniciansByDate:{},workingTechnicianIdsByDate:{},selectableTechnicianIdsByDate:requiredEmptyWorkingClosed?{}:{[open]:['tech-foot','tech-body']}}}:limitedDateStaff?{technicianLeaveSupported:true,allTechnicianLeaveDates:[secondOpen],memberTechnicianRoster:{month:input.month,technicianLeave:[],
       workingTechniciansByDate:{[open]:['腳底技師','指壓技師']},
       workingTechnicianIdsByDate:{[open]:['tech-foot','tech-body']},selectableTechnicianIdsByDate:{[open]:['tech-foot','tech-body']}}}:(dateStaffFilter||multiPrimaryDateStaff)?{technicianLeaveSupported:true}:collectiveLeave||requiredPrimaryDated||primaryDateStaffFilter?{allTechnicianLeaveDates:[secondOpen],technicianLeaveSupported:true}:{}),...(lazyHistory?{recordDates:[open,closed]}:{}),holidays:[{calendarItemId:'fixture-holiday',title:'測試店休',startsOn:closed,endsOn:closed}]};
  }
  if(bootstrapDenied&&input.action==='user.booking.bootstrap')return r.fulfill({status:403,json:{ok:false,error:{code:'MEMBERSHIP_REQUIRED'}}});
  return r.fulfill({json:{ok:true,data}});
 });
 await page.goto(fixtureSite+'/booking/?business=fixture-shop'+querySuffix,{waitUntil:'commit'});
 return {contextRequested,contextHold,hold,historyHold,sdkHold,snapshotHold,benefitsHold,sdkRequests,calls,requests,closed,open,secondOpen,pendingDate,otherMonthConfirmed,monthEnd,nextMonth,setPendingGate(gate){pendingBookingGate=gate;syncRevision++;},setCalendarUnavailable(value){calendarUnavailable=value;},setSharedCoworker(value){sharedCoworker=value;},setFeatureGrants(value){featureOverride=value;}};
}
test('booking shows its loading shell while the merchant context script is still downloading',async({page})=>{
 await page.setViewportSize({width:390,height:840});
 const h=await fixture(page,{holdBusinessContext:true});
 try{
  await h.contextRequested.wait;
  await expect(page.locator('#loadingView')).toBeVisible({timeout:2000});
  await expect(page.locator('#bookingView')).toBeHidden();
  expect(h.calls).toEqual([]);
  h.contextHold.release();
  h.hold.release();
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
  const lookups=h.requests.filter(row=>row.action==='platform.business.public');
  expect(lookups.map(row=>row.business)).toEqual(['fixture-shop']);
  expect(h.calls).toContain('user.booking.session.claim');
  expect(h.calls.indexOf('user.booking.session.claim')).toBeLessThan(h.calls.indexOf('user.booking.calendar'));
 }finally{h.contextHold.release();h.hold.release();}
});
test('booking shows authenticated date choices before service/history bootstrap and upgrades in place',async({page})=>{
 await page.setViewportSize({width:390,height:840});
 const h=await fixture(page);
 try{
  await expect(page.locator('#bookingView')).toBeVisible({timeout:4400});
  await expect(page.locator('#bookingDatePreviewStatus')).toBeVisible();
  const holiday=page.locator('#calendarGrid [data-date="'+h.closed+'"]');
  await expect(holiday).toHaveCount(0);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  await expect(page.locator('#bookingOptionsLoading')).toBeVisible();
  await expect(page.locator('#bookingReminderLeadHours option')).toHaveCount(1);
  await expect(page.locator('#bookingReminderLeadHours')).toBeEnabled();
  expect(h.calls).not.toContain('user.booking.slots');
  expect(h.calls.indexOf('user.booking.session.claim')).toBeLessThan(h.calls.indexOf('user.booking.calendar'));
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  await expect(page.locator('#bookingOptionsLoading')).toBeHidden();
  await expect(page.locator('#bookingReminderLeadHours')).toHaveValue('none');
  expect(h.calls.filter(a=>a==='user.booking.calendar')).toHaveLength(1);
  expect(h.calls).not.toContain('user.booking.slots');
 }finally{h.hold.release();}
});
test('pending cap replaces available dates even before bootstrap and restores them when a slot frees',async({page})=>{
 await page.setViewportSize({width:320,height:760});
 const h=await fixture(page,{pendingLimitFixture:true,lazyHistory:true});
 try{
  await expect(page.locator('#bookingView')).toBeVisible();
  const notice=page.locator('#bookingPendingLimitNotice');
  const capStatus = notice.getByRole('heading',{name:'待確認預約已達 2 筆上限'});
  await expect(capStatus).toBeVisible();
  const colors = await capStatus.evaluate(node => {
   const style = getComputedStyle(node);
   const parseColor = (property, token) => {
    const swatch = document.createElement('span');
    swatch.style.setProperty(property, 'var(' + token + ')');
    node.appendChild(swatch);
    const value = getComputedStyle(swatch).getPropertyValue(property);
    swatch.remove();
    return value;
   };
   return {
    foreground:style.color, background:style.backgroundColor,
    expectedForeground:parseColor('color','--theme-warning-text'),
    expectedBackground:parseColor('background-color','--theme-warning-soft'),
    panelBackground:getComputedStyle(node.closest('section')).backgroundColor,
   };
  });
  expect(colors.foreground).toBe(colors.expectedForeground);
  expect(colors.background).toBe(colors.expectedBackground);
  expect(colors.panelBackground).not.toBe(colors.expectedBackground);
  await expect(page.locator('#bookingDateList')).toBeHidden();
  await expect(page.locator('#calendarGrid .booking-date-item')).toHaveCount(0);
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  const pending=notice.locator('[data-booking-record-date="'+h.pendingDate+'"][data-booking-record-status="pending"]');
  await expect(pending).toHaveCount(2);
  await expect(notice.locator('[data-booking-record-date="'+h.pendingDate+'"][data-booking-record-status="confirmed"] .calendar-booking-times small')).toHaveText('15:00–16:00 確認預約');
  await expect(pending.first()).toBeVisible();
  await expectOneWeekday(pending.first(),h.pendingDate);
  await expect(pending.first()).toHaveAccessibleName(/10:00–11:00 待確認預約，查看當日預約$/);
  await expect(pending.first().locator('.calendar-booking-times small')).toHaveText('10:00–11:00 待確認預約');
  await require('./booking-tone.cjs').checkMemberStatus(notice.locator('.calendar-booking-times small[data-booking-time-status]'),16);
  await expect(pending.first()).toContainText('10:00–11:00');
  await expect(pending.last()).toContainText('12:00–13:00');
  expect(await pending.first().evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(colors.expectedBackground);
  expect(await pending.first().evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(await notice.locator('[data-booking-record-status="confirmed"]').first().evaluate(el=>getComputedStyle(el).backgroundColor));
  expect(await pending.first().locator('.calendar-booking-times small').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(colors.expectedBackground);
  expect(await pending.first().locator('.calendar-booking-times small').evaluate(el=>getComputedStyle(el).color)).toBe(colors.expectedForeground);
  expect(await notice.locator('[data-booking-record-status="confirmed"]').first().evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(colors.expectedBackground);
  await expect(notice.locator('#bookingRecordMonthNavigation, #bookingRecordMonthLabel, #previousBookingRecordMonth, #nextBookingRecordMonth, #refreshBookingPendingLimitButton')).toHaveCount(0);
  expect(await pending.first().evaluate(el=>el.offsetHeight)).toBeGreaterThanOrEqual(44);
  h.hold.release(); h.historyHold.release();
  await notice.locator('[data-booking-record-date="'+h.open+'"]').click();
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#bookingList')).toContainText('13:00');
  await expect(page.locator('#bookingList .status-badge.status-confirmed')).toHaveText('已確認');
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  h.setPendingGate({blocked:false,limit:1,recordDates:[]});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(notice).toBeHidden();
  await expect(page.locator('#previousBookingRecordMonth')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
 }finally{h.hold.release();h.historyHold.release();}
});

test('capped members see other-month confirmed bookings without month controls or revealing new date cards',async({page})=>{
 const h=await fixture(page,{pendingLimitFixture:true,lazyHistory:true});
 try{
  h.hold.release();
  const notice=page.locator('#bookingPendingLimitNotice');
  await expect(notice).toBeVisible();
  const other=notice.locator('[data-booking-record-date="'+h.otherMonthConfirmed+'"]');
  await expect(notice.getByRole('button',{name:'下一個月的預約紀錄'})).toHaveCount(0);
  await expect(other).toBeVisible();
  await expect(page.locator('#calendarGrid .booking-date-item')).toHaveCount(0);
  await other.click();
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#bookingList')).toContainText('16:00');
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  await expect(other).toBeFocused();
  h.setPendingGate({blocked:false,limit:1,recordDates:[]});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(notice).toBeHidden();
  await expect(page.locator('#previousBookingRecordMonth')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
 }finally{h.hold.release();h.historyHold.release();}
});

test('capped record cards survive unavailable sync and recover once the unchanged revision can be read',async({page})=>{
 await page.setViewportSize({width:768,height:900});
 const h=await fixture(page,{pendingLimitFixture:true,lazyHistory:true});
 try {
  h.hold.release();h.historyHold.release();
  const notice=page.locator('#bookingPendingLimitNotice');
  await expect(notice).toBeVisible();
  await expect.poll(()=>h.calls.filter(action=>action==='user.booking.sync.status').length).toBeGreaterThan(0);
  await expect(notice.locator('[data-booking-record-status="pending"]')).toHaveCount(2);
  const first=notice.locator('[data-booking-record-status="pending"]').first();
  await first.focus();await page.keyboard.press('Enter');
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(page.locator('#startDayBookingButton')).toBeHidden();
  await page.locator('#closeBookingDayButton').click();
  await expect(first).toBeFocused();
  h.setCalendarUnavailable(true); h.setPendingGate({blocked:false,limit:2,recordDates:[]});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(notice.locator('#bookingPendingLimitRefreshStatus')).toContainText('無法確認名額');
  await expect(notice).toBeVisible();await expect(page.locator('#bookingDateList')).toBeHidden();
  h.setCalendarUnavailable(false);
  // Same sync revision, not a fresh data change: retry must consume only on successful gate read.
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(notice).toBeHidden();
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
  h.setCalendarUnavailable(true);h.setPendingGate({blocked:false,limit:2,recordDates:[]});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(page.locator('#bookingView')).toHaveAttribute('data-booking-cap-unverified','');
  await expect(page.locator('#calendarGrid .booking-date-item')).toHaveCount(0);
  h.setCalendarUnavailable(false);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow')));
  await expect(page.locator('#bookingView')).not.toHaveAttribute('data-booking-cap-unverified','');
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
 }finally{h.hold.release();h.historyHold.release();}
});

test('first available batch can be selected before the latter batch and completion',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.setViewportSize({width:320,height:720});
 const h=await fixture(page,{slotStreaming:true,holdBenefits:true,benefitGrant:true,optionalPrimary:true});
 const available=(hour)=>({startTime:hour+':00',endTime:hour+':40',startAt:h.open+'T'+hour+':00:00+08:00',
  endAt:h.open+'T'+hour+':40:00+08:00',available:true});
 try{
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  const dateCard=page.locator('#calendarGrid [data-date="'+h.open+'"]');
  await expect(dateCard).toBeVisible();
  await expectOneWeekday(dateCard,h.open);
  await expect(dateCard).toHaveAccessibleName(/可開啟預約$/);
  expect(await dateCard.evaluate(el=>el.offsetHeight)).toBeGreaterThanOrEqual(44);
  if(process.env.DOT_VISUAL_OUT) {
   await dateCard.scrollIntoViewIfNeeded();
   await page.screenshot({path:process.env.DOT_VISUAL_OUT+'/01-member-dates.png'});
  }
  await dateCard.click();
  await page.locator('#startDayBookingButton').click();
  await page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select').selectOption('tech-foot');
  await page.locator('#servicePicker .service-category-trigger').first().click();
  await page.locator('#servicePicker .service-add-button:visible').first().click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBe(1);
  expect(await page.evaluate(()=>fixtureSlotStreams[0].input.slotStream)).toBe(1);
  const frame=JSON.stringify({type:'batch',slots:[available('10')]})+'\n';
  await page.evaluate(v=>{fixtureSlotStreams[0].fragment(v.slice(0,18)); fixtureSlotStreams[0].fragment(v.slice(18));},frame);
  const first=page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true});
  await expect(first).toBeVisible();
  const geometry=await first.evaluate(el=>({
   width:el.offsetWidth,height:el.offsetHeight,
   columns:getComputedStyle(el.parentElement).gridTemplateColumns.split(' ').length,
  }));
  expect(geometry.columns).toBe(2);
  expect(geometry.width).toBeGreaterThanOrEqual(44);
  expect(geometry.height).toBeGreaterThanOrEqual(44);
  await first.scrollIntoViewIfNeeded();
  if(process.env.DOT_VISUAL_OUT) await page.screenshot({path:process.env.DOT_VISUAL_OUT+'/01b-member-slots.png'});
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#slotGrid')).toHaveAttribute('data-loading','true');
  await expect(page.locator('#submitBookingButton')).toBeEnabled();
  await expect(page.locator('#appointmentPanel #bookingBenefits')).toBeVisible();
  await expect.poll(()=>h.calls.includes('user.booking.benefits')).toBe(true);
  await page.locator('#submitBookingButton').click();
  await expect(page.locator('#bookingConfirmSummary .booking-confirm-time')).toContainText('10:00–10:40');
  await expect(page.locator('#confirmBookingButton')).toBeEnabled();
  await expect(page.locator('#confirmBookingButton')).toHaveText('確認預約送出');
  await page.locator('#closeBookingConfirmButton').click();
  await page.evaluate(slot=>fixtureSlotStreams[0].push({type:'batch',slots:[slot]}),available('14'));
  await expect(page.locator('#slotGrid').getByRole('button',{name:'14:00', exact:true})).toBeVisible();
  await expect(first).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>fixtureSlotStreams[0].finish({totalDurationMinutes:40}));
  await expect(page.locator('#slotHint')).toContainText('共有 2 個');
 }finally{h.hold.release();h.benefitsHold.release();}
});

test('changing service while slots stream invalidates old batches and leaves later batches scoped',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{slotStreaming:true});
 try{
  h.hold.release();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#bookingOptionsLoading')).toBeHidden();
  await page.locator('#servicePicker .service-category-trigger').first().click();
  await page.locator('#servicePicker .service-add-button:visible').first().click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBe(1);
  const extra=page.locator('#servicePicker .service-category-trigger').first();
  if((await extra.getAttribute('aria-expanded'))!=='true')await extra.click();
  await page.locator('#servicePicker .service-add-button:visible').first().click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBe(2);
  expect(await page.evaluate(()=>fixtureSlotStreams[0].aborted())).toBe(true);
  const available=(hour)=>({startTime:hour+':00',endTime:hour+':40',startAt:h.open+'T'+hour+':00:00+08:00',
    endAt:h.open+'T'+hour+':40:00+08:00',available:true});
  await page.evaluate(rows=>{
   fixtureSlotStreams[0].push({type:'batch',slots:[rows[0]]});
   fixtureSlotStreams[0].finish({totalDurationMinutes:40});
   fixtureSlotStreams[1].push({type:'batch',slots:[rows[1]]});
   fixtureSlotStreams[1].close(); // Truncated after the first valid batch.
  },[available('10'),available('14')]);
  await expect(page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true})).toHaveCount(0);
  await expect(page.locator('#slotGrid').getByRole('button',{name:'14:00', exact:true})).toBeVisible();
  await expect(page.locator('#retryBookingSlotsButton')).toBeVisible();
 }finally{h.hold.release();}
});
test('calendar refusal cannot reveal a preview and booking eligibility refusal remains blocking',async({page})=>{
 const h=await fixture(page,{calendarDenied:true,bootstrapDenied:true});
 try{
  await expect.poll(()=>h.calls.includes('user.booking.calendar'),{timeout:3500}).toBe(true);
  await expect(page.locator('#bookingView')).toBeHidden();
  h.hold.release();
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#bookingView')).toBeHidden();
  expect(h.calls).not.toContain('user.booking.slots');
 }finally{h.hold.release();}
});

test('loads and renders only the selected date records, ignoring a prior slow date',async({page})=>{
 const h=await fixture(page,{lazyHistory:true});
 try{
  await expect(page.locator('#bookingView')).toBeVisible();
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  expect(h.requests.filter(r=>r.action==='user.booking.bootstrap').map(r=>r.view)).toEqual(['date-first']);
  const firstDay=page.locator('#calendarGrid [data-date="'+h.open+'"]');
  await expect(firstDay).not.toContainText('有紀錄');
  await expect(firstDay.locator('.calendar-booking-times')).toContainText('13:00–14:00');
  await firstDay.click();
  await expect(page.locator('#bookingHistoryState')).toContainText('載入');
  await expect(page.locator('#bookingEmpty')).toBeHidden();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  await page.locator('#closeBookingDayButton').click();
  await expect(page.locator('#calendarGrid [data-date="'+h.closed+'"]')).toHaveCount(0);
  await expect(page.locator('#bookingRecordDateDisclosure')).toHaveCount(0);
  await page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]').click();
  await expect(page.locator('#bookingEmpty')).toBeVisible();
  h.historyHold.release();
  await expect.poll(()=>h.requests.filter(r=>r.action==='user.booking.bootstrap'&&r.view==='day-history').map(r=>r.bookingDate)).toEqual([h.open,h.secondOpen]);
  await expect(page.locator('#bookingList [data-booking-id="old-day"]')).toHaveCount(0);
  await page.locator('#closeBookingDayButton').click();
  await firstDay.click();
  await expect(page.locator('#bookingList [data-booking-id="old-day"]')).toBeVisible();
  await expect(page.locator('#bookingList [data-booking-id="old-day"]')).toHaveAttribute('data-participant-details','1');
  await expect(page.locator('#bookingList [data-booking-id="completed-day"]')).toHaveCount(0);
  expect(h.requests.filter(r=>r.action==='user.booking.group.bootstrap'&&r.view==='date-first')).toHaveLength(1);
  expect(h.requests.filter(r=>r.action==='member.list')).toHaveLength(0);
  expect(h.requests.filter(r=>r.action==='user.booking.bootstrap'||r.action==='user.booking.group.bootstrap').every(r=>r.activeHistory===true)).toBe(true);
  await expect(page.locator('#bookingEmpty')).toBeHidden();
  expect(h.calls).not.toContain('user.booking.slots');
 }finally{h.hold.release();h.historyHold.release();}
});

test('failed day records can be retried without disabling the online booking action',async({page})=>{
 const h=await fixture(page,{lazyHistory:true,firstDayFailure:true});
 try{
  await expect(page.locator('#bookingDatePreviewStatus')).toBeVisible();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await expect(page.locator('#bookingHistoryState')).toContainText('載入');
  await expect.poll(()=>h.requests.filter(r=>r.action==='user.booking.bootstrap'&&r.view==='day-history').length).toBe(1);
  await expect(page.locator('#retryBookingHistoryButton')).toBeVisible();
  h.hold.release();
  await expect(page.locator('#bookingEmpty')).toBeHidden();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  h.historyHold.release();
  await page.locator('#retryBookingHistoryButton').click();
  await expect(page.locator('#bookingList [data-booking-id="old-day"]')).toBeVisible();
  await expect(page.locator('#bookingList [data-booking-id="completed-day"]')).toHaveCount(0);
  await expect(page.locator('#retryBookingHistoryButton')).toBeHidden();
  expect(h.requests.filter(r=>r.action==='user.booking.bootstrap'&&r.view==='day-history')).toHaveLength(2);
 }finally{h.hold.release();h.historyHold.release();}
});

test('test-site-only opt-in reports first usable dates before details and includes no identity data',async({page})=>{
 const h=await fixture(page,{
  fixtureSite:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app',
  querySuffix:'&startupDiagnostics=1',
 });
 try{
  const panel=page.locator('#booking-startup-diagnostics');
  await expect(panel).toContainText('日期日曆可操作');
  await expect(panel).not.toContainText('預約資料就緒');
  h.hold.release();
  await expect(panel).toContainText('預約資料就緒');
  const text=await panel.locator('pre').textContent();
  expect(text).not.toMatch(/fixture-token|合成會員|fixture-shop|2026-/);
  expect(Number(/日期日曆可操作 (\d+) ms/.exec(text)[1]))
   .toBeLessThan(Number(/預約資料就緒 (\d+) ms/.exec(text)[1]));
 }finally{h.hold.release();}
});

test('the third-party Storage SDK cannot delay booking dates and is only requested after snapshot entry',async({page})=>{
 const h=await fixture(page,{holdBookingSdk:true,snapshotGrant:true});
 try{
  await expect(page.locator('#bookingDatePreviewStatus')).toBeVisible({timeout:4000});
  expect(h.sdkRequests).toHaveLength(0);
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await page.locator('#bookingAccessibleToggle').click();
  await expect.poll(()=>h.sdkRequests.length).toEqual(1);
  await expect(page.locator('#bookingAccessiblePanel')).toBeVisible();
  await page.locator('#bookingAccessibleToggle').click();
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await page.locator('#bookingAccessibleToggle').click();
  expect(h.sdkRequests).toHaveLength(1);
 }finally{h.hold.release();h.sdkHold.release();}
});


test('AC456-SNAPSHOT-REOPEN: a late snapshot list and location policy cannot replace the new view', async ({page})=>{
  const h=await fixture(page,{snapshotGrant:true});
  const releaseOld=gate();
  const toggle=page.locator('#bookingAccessibleToggle');
  let snapshotReads=0;
  try {
    h.hold.release();
    await expect(page.locator('#bookingView')).toBeVisible();
    await expect.poll(()=>h.requests.filter(r=>r.receiptScope==='bookings').length).toBe(1);
    await page.evaluate(()=>{
      window.snapshotStatuses=[];
      window.addEventListener('booking:snapshot-location-state',event=>window.snapshotStatuses.push(event.detail.status));
    });
    await page.route('**/functions/v1/booking-receipt-api',async route=>{
      const req=route.request();
      if(req.method()==='POST' && req.postDataJSON().receiptScope==='snapshots' && ++snapshotReads===1){
        await releaseOld.wait;
        return route.fulfill({json:{ok:true,data:{submissions:[],snapshotLocationRequired:true}}});
      }
      return route.fallback();
    });
    await toggle.click();
    await expect.poll(()=>snapshotReads).toBe(1);
    // A refresh within the same view must join its pending read.
    await page.evaluate(()=>{window.oldSnapshotRead=window.BookingReceipts.refresh();});
    await toggle.click();
    await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
    expect(snapshotReads).toBe(1);
    await toggle.click();
    await expect.poll(()=>snapshotReads).toBe(2);
    const rows=page.locator('#bookingAccessiblePanel #bookingSnapshotHistory [data-receipt-id]');
    await expect(rows).toHaveCount(2);
    await expect(page.locator('#bookingAccessibleUpload')).toBeEnabled();
    await expect.poll(()=>page.evaluate(()=>window.snapshotStatuses.at(-1))).toBe('optional');
    releaseOld.release();
    expect(await page.evaluate(()=>window.oldSnapshotRead)).toBeNull();
    await expect(rows).toHaveCount(2);
    await expect(page.locator('#bookingAccessibleUpload')).toBeEnabled();
    expect(await page.evaluate(()=>window.snapshotStatuses.at(-1))).toBe('optional');
    expect(snapshotReads).toBe(2);
  } finally {
    releaseOld.release();
    h.hold.release();
  }
});

test('AC-SNAPSHOT-DEFER: normal booking does not request standalone receipts and snapshot mode reads once on demand',async({page})=>{
  const h=await fixture(page,{holdSnapshotHistory:true,snapshotGrant:true});
  const reads=()=>h.requests.filter(x=>x.action==='user.booking.receipt.list');
  const host=page.locator('#bookingSnapshotHistory');
  const toggle=page.locator('#bookingAccessibleToggle');
  try {
    h.hold.release();
    await expect(page.locator('#bookingView')).toBeVisible();
    await expect.poll(()=>reads().map(r=>r.receiptScope)).toEqual(['bookings']);
    await page.locator('[data-date="'+h.open+'"]').click();
    await expect(page.locator('#bookingDayModal')).toBeVisible();
    await expect(host).toBeHidden();
    await expect(host.locator('[data-receipt-id]')).toHaveCount(0);
    await expect(page.getByText('當天沒有快照紀錄')).toHaveCount(0);
    await page.locator('#closeBookingDayButton').click();
    await toggle.click();
    await expect.poll(()=>reads().map(r=>r.receiptScope)).toEqual(['bookings','snapshots']);
    await toggle.click();
    h.snapshotHold.release();
    await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
    await expect(host.locator('[data-receipt-id]')).toHaveCount(0);
    expect(reads().map(r=>r.receiptScope)).toEqual(['bookings','snapshots']);
    await toggle.click();
    await expect(page.locator('#bookingAccessiblePanel #bookingSnapshotHistory')).toBeVisible();
    await expect(host.locator('[data-receipt-id]')).toHaveCount(2);
    expect(reads().map(r=>r.receiptScope)).toEqual(['bookings','snapshots','snapshots']);
    await expect(page.locator('#bookingAccessibleUpload')).toBeEnabled();
    await toggle.click();
    await expect(page.locator('#bookingDayModal #bookingSnapshotHistory')).toBeHidden();
    await expect(host.locator('[data-receipt-id]')).toHaveCount(0);
    expect(reads().map(r=>r.receiptScope)).toEqual(['bookings','snapshots','snapshots']);
  }finally{h.snapshotHold.release();h.hold.release();}
});

test('AC-SNAPSHOT-LINK: explicit receipt notification requests and renders only its authorized record',async({page})=>{
  const target='BR-'+'1'.repeat(32);
  const h=await fixture(page,{querySuffix:'&receiptId='+target});
  try {
    h.hold.release();
    await expect(page.locator('#bookingDayModal')).toBeVisible();
    await expect(page.locator('#bookingAccessibleToggle')).toBeHidden();
    const host=page.locator('#bookingDayModal #bookingSnapshotHistory');
    await expect(host).toBeVisible();
    await expect(host.locator('details[data-receipt-id]')).toHaveCount(1);
    await expect(host.locator('details[data-receipt-id="'+target+'"]')).toHaveAttribute('open','');
    expect(h.requests.filter(x=>x.action==='user.booking.receipt.list').map(r=>[r.receiptScope,r.receiptId]))
      .toEqual([['linked-snapshot',target]]);
  }finally{h.hold.release();}
});

test('AC471-005: member books from the original mobile page by choosing a name directly', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const friends = [
    { id: '20000000-0000-4000-8000-000000000002', name: '小明', gender: 'male' },
    { id: '20000000-0000-4000-8000-000000000003', name: '小美', gender: 'female' },
  ];
  const h = await fixture(page, { slotStreaming: true, optionalPrimary: true, companionFriends: friends });
  try {
    h.hold.release();
    await page.locator('#calendarGrid [data-date="' + h.open + '"]').click();
    await page.locator('#startDayBookingButton').click();
    await page.locator('#servicePicker .service-category-trigger').first().click();
    await page.getByRole('button', { name: '增加 腳底服務' }).click();
    await page.getByRole('button', { name: '增加第二位預約人' }).click();
    const second = page.locator('[data-participant-index="1"]');
    const picker = second.getByRole('combobox', { name: '第二位預約同行者' });
    await expect(page.locator('[data-participant-friend]')).toHaveCount(1);
    await expect(picker.locator('option')).toHaveText(['一般同行者', '小明', '小美']);
    await picker.focus();
    await picker.selectOption({ label: '小美' });
    await expect(picker).toBeFocused();
    await expect(second.locator('.participant-gender-field select')).toHaveValue('female');
    await expect(second.locator('.participant-gender-field select')).toBeDisabled();
    await second.locator('.participant-technician-field select').selectOption('tech-body');
    await second.locator('.service-picker-fieldset .service-category-trigger').click();
    await second.getByRole('button', { name: '增加 指壓服務' }).click();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      expect(await picker.evaluate(el => el.offsetHeight >= 44 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    }
    await expect.poll(() => page.evaluate(() => fixtureSlotStreams.some(f => f.input.participants.length === 2 && !f.aborted()))).toBe(true);
    const preview = await page.evaluate(date => {
      const stream = fixtureSlotStreams.filter(f => f.input.participants.length === 2 && !f.aborted()).at(-1);
      const tomorrow = new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
      stream.push({ type: 'batch', slots: [
        { startTime: '10:00', endTime: '10:40', startAt: date + 'T10:00', endAt: date + 'T10:40', available: true },
        { startTime: '23:40', endTime: '00:20', startAt: date + 'T23:40', endAt: tomorrow + 'T00:20', available: true },
      ] });
      stream.finish({ totalDurationMinutes: 40 });
      return stream.input.participants;
    }, h.open);
    expect(preview.every(p => !('friendMemberId' in p))).toBe(true);
    await page.locator('#slotGrid').getByRole('button', { name: '23:40', exact:true }).click();
    await page.locator('#submitBookingButton').click();
    await expect(page.locator('#bookingConfirmSummary .booking-confirm-time')).toContainText('23:40–00:20（隔日結束）');
    await page.locator('#closeBookingConfirmButton').click();
    await page.locator('#slotGrid').getByRole('button', { name: '10:00', exact:true }).click();
    await page.locator('#submitBookingButton').click();
    await expect(page.locator('#bookingConfirmSummary .booking-confirm-time')).toContainText('10:00–10:40');
    await expect(page.locator('#bookingConfirmSummary')).toContainText('第二位預約 · 小美');
    await expect(page.locator('#bookingConfirmSummary')).not.toContainText(friends[1].id);
    await page.locator('#confirmBookingButton').click();
    const writes = () => h.requests.filter(r => r.action === 'user.booking.group.create');
    await expect.poll(() => writes().length).toBe(1);
    expect(writes()[0].participants.map(p => p.friendMemberId)).toEqual([null, friends[1].id]);
    expect(writes()[0].participants[1]).toMatchObject({ technicianId: 'tech-body', gender: 'female' });
  } finally { h.hold.release(); }
});

test('指定技師後只顯示該位預約人可選的項目，切回現場安排恢復完整目錄',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{technicianFilter:true,optionalPrimary:true});
 try {
  h.hold.release();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#bookingOptionsLoading')).toBeHidden();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  const picker=first.locator('#servicePicker');
  const tech=first.locator('.participant-technician-field select');
  const categories=list=>list.locator('.service-category-trigger');
  await expect(tech).toHaveValue('');
  await tech.selectOption('tech-foot');
  await expect(categories(picker)).toHaveText([/腳底/]);
  await tech.selectOption('tech-body');
  await expect(categories(picker)).toHaveText([/身體/]);
  await tech.selectOption('tech-none');
  await expect(categories(picker)).toHaveCount(0);
  await expect(first.getByText('此技師目前沒有可預約的項目')).toBeVisible();
  await tech.selectOption('tech-all');
  await expect(categories(picker)).toHaveCount(2);
  await tech.selectOption('');
  await expect(categories(picker)).toHaveCount(2);
  await tech.selectOption('tech-foot');
  await categories(picker).click();
  await picker.getByRole('button',{name:'增加 腳底服務'}).click();
  await expect(tech.locator('option[value="tech-body"]')).toHaveCount(0);
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  const extra=second.locator('.service-picker-fieldset .service-picker').first();
  const secondTech=second.locator('.participant-technician-field select');
  await expect(categories(extra)).toHaveCount(2);
  await expect(second.locator('[data-participant-friend] option')).toHaveText(['一般同行者']);
  const secondGender=second.locator('.participant-gender-field select');
  await expect(secondGender).toHaveValue('');
  await expect(secondTech).toBeDisabled();
  await expect(categories(extra).first()).toBeDisabled();
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  expect(h.requests.some(x=>x.participants?.length===2)).toBe(false);
  await secondGender.selectOption('female');
  await secondTech.selectOption('tech-body');
  await expect(categories(extra)).toHaveText([/身體/]);
  await categories(extra).click();
  await second.getByRole('button',{name:/增加 指壓服務/}).click();
  await expect(second.locator('.selected-service-item')).toContainText('指壓服務');
  const firstGender=first.locator('.participant-gender-field select');
  await expect(firstGender).toHaveValue('male');
  await expect(firstGender).toBeDisabled();
  await expect(secondGender).toHaveValue('female');
  await expect.poll(()=>h.requests.find(x=>x.participants?.length===2)?.participants.map(p=>p.gender)).toEqual(['male','female']);
  const completedGroupReads=h.requests.filter(x=>x.participants?.length===2).length;
  await secondGender.selectOption('');
  await expect(page.locator('#slotHint')).toHaveText('第二位預約尚未選擇性別。');
  await expect(second.locator('.selected-service-item')).toContainText('指壓服務');
  await expect(secondTech).toBeDisabled();
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  expect(h.requests.filter(x=>x.participants?.length===2)).toHaveLength(completedGroupReads);
  await secondGender.selectOption('female');
  await expect(page.locator('#friendBookingRecipient')).toHaveCount(0);
  await first.locator(':scope > summary').click();
  await expect(tech).toHaveValue('tech-foot');
  await expect(first.locator('.selected-service-item')).toContainText('腳底服務');
  await expect(picker).not.toContainText('指壓服務');
 }finally{h.hold.release();}
});

test('a date where all technicians are on leave is never rendered, but a date with available staff stays',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{collectiveLeave:true});
 try {
  const grid=page.locator('#calendarGrid');
  await expect(grid.locator('[data-date="'+h.open+'"]')).toBeVisible();
  await expect(grid.locator('[data-date="'+h.secondOpen+'"]')).toHaveCount(0);
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect(grid.locator('[data-date="'+h.secondOpen+'"]')).toHaveCount(0);
  const available=grid.locator('[data-date="'+h.open+'"] .booking-date-technician-available');
  await expect(available).toHaveText('王技師、林技師');
  expect(await available.evaluate(el=>{
    const color=getComputedStyle(el).color.match(/\d+/g).map(Number);
    return color[1]>color[0]&&color[1]>color[2];
  })).toBe(true);
  await grid.locator('[data-date="'+h.open+'"]').click();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  expect(h.requests.filter(a=>a.action==='user.booking.calendar'&&a.view!=='technician-leave')).toHaveLength(1);
  expect(h.requests.filter(a=>a.action==='user.booking.calendar'&&a.view==='technician-leave')).toHaveLength(1);
 } finally {h.hold.release();}
});

test('starts a member booking with the configured primary from the calendar roster without manual selection',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true});
 try{
  h.hold.release();
  const grid=page.locator('#calendarGrid');
  const open=grid.locator(`[data-date="${h.open}"]`);
  // Wait for the authenticated selectable roster, not merely the early date shell.
  await expect(page.locator('#bookingDateTechnicianFilter input[value="tech-body"]')).toBeVisible();
  await expect(open.locator('.booking-date-technician-available')).toHaveText('腳底技師');
  await expect(grid.locator(`[data-date="${h.secondOpen}"]`)).toHaveCount(0);
  await open.click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  const technician=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
  await expect(technician).toHaveValue('tech-foot');
  await expect(technician.locator('option[value="tech-body"]')).toHaveCount(0,{timeout:1500});
  await expect(technician.locator('option[value="onsite"]')).toHaveCount(0);
  await expect(technician).toBeDisabled();
  expect(h.requests.filter(a=>a.action==='user.booking.group.create')).toHaveLength(0);
 }finally{h.hold.release();}
});

test('removing a guest keeps the required first technician and only its eligible services',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true});
 try{
  h.hold.release();
  // The first member stays fixed even in a group; checked coworkers
  // remain available only to companions. Removing one must not change the first.
  await page.locator('#bookingDateTechnicianFilter input[value="tech-body"]').check();
  await page.locator('#calendarGrid').locator(`[data-date="${h.open}"]`).click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  const second=page.locator('.participant-card[data-participant-index="1"]');
  const technician=card=>card.locator('.participant-technician-field select');
  const pick=async(name)=>{
   await first.locator('#servicePicker .service-category-trigger').click();
   await first.getByRole('button',{name:`增加 ${name}`,exact:true}).click();
  };
  await pick('腳底服務');
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  await first.locator('summary').click();
  await expect(technician(first)).toBeDisabled();
  await expect(technician(first)).toHaveValue('tech-foot');
  await expect(technician(first).locator('option[value="tech-body"]')).toHaveCount(0);
  await expect(first.getByRole('button',{name:'增加 指壓服務',exact:true})).toHaveCount(0);
  await second.locator('summary').click();
  await expect(technician(second)).toBeDisabled();
  await second.locator('.participant-gender-field select').selectOption('male');
  // Chromium's Playwright disabled matcher does not support option elements.
  await expect(technician(second).locator('option[value="tech-foot"]')).toHaveAttribute('disabled','');
  await expect(technician(second).locator('option[value="tech-foot"]')).toHaveJSProperty('disabled',true);
  await technician(second).selectOption('tech-body');
  await page.getByRole('button',{name:'移除第二位預約人'}).click();
  await expect(first).toHaveAttribute('open','');
  await expect(technician(first)).toHaveValue('tech-foot');
  await expect(technician(first)).toBeDisabled();
  await expect(first.locator('.selected-service-item')).toContainText('腳底服務');
  await expect(first.getByRole('button',{name:'增加 指壓服務',exact:true})).toHaveCount(0);
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  expect(h.requests.filter(a=>a.action==='user.booking.group.create')).toHaveLength(0);
 }finally{h.hold.release();}
});

test('only the expanded date shows its own roster envelope, without an additional request',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{dayRanges:[
  {startTime:'01:00',endTime:'05:00',endsNextDay:false},
  {startTime:'22:00',endTime:'02:00',endsNextDay:true},
 ]});
 try{
  await expect(page.locator('#bookingView')).toBeVisible();
  await expect(page.locator('#bookingDayAvailability')).toBeHidden();
  const openDay=date=>page.locator(`#calendarGrid [data-date="${date}"]`).click();
  await openDay(h.open);
  const detail=page.locator('#bookingDayAvailabilityDetails');
  await expect(detail).toHaveText('01:00～05:00 · 可預約 25 天內 · 實際時段依服務與空位為準');
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect(detail).toHaveText('01:00～05:00 · 可預約 25 天內 · 實際時段依服務與空位為準');
  await page.locator('#closeBookingDayButton').click();
  await openDay(h.secondOpen);
  await expect(detail).toHaveText('22:00～隔日 02:00 · 可預約 25 天內 · 實際時段依服務與空位為準');
  await page.locator('#closeBookingDayButton').click();
  await openDay(h.secondOpen.slice(0,8)+'17');
  await expect(page.locator('#bookingDayAvailability')).toBeHidden();
  await expect(detail).toBeEmpty();
  expect(h.requests.filter(x=>x.action==='user.booking.calendar')).toHaveLength(1);
 }finally{h.hold.release();}
});

async function pickBenefitSlot(page,h,named){
  h.hold.release();
  await expect(page.locator('#bookingView')).toBeVisible();
  await page.locator(`#calendarGrid [data-date="${h.open}"]`).click();
  await page.locator('#startDayBookingButton').click();
  if(named) await page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select').selectOption('tech-foot');
  const category=page.locator('#servicePicker .service-category-trigger').first();
  if (page.viewportSize().width<=768) await category.click();
  else await expect(category).toBeHidden(); // The desktop list is already expanded.
  await page.getByRole('button',{name:'增加 腳底服務'}).click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBeGreaterThanOrEqual(1);
  await page.evaluate(date=>{
   const stream=fixtureSlotStreams.at(-1);
   stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});
   stream.finish({totalDurationMinutes:40});
  },h.open);
  await page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true}).click();
}

test('AC507-05: switching away from the designated technician keeps the ticket removal notice through slot reload', async ({page}) => {
  await page.setViewportSize({width:390,height:780});
  const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,benefitGrant:true,offerDetails:true});
  try {
    await pickBenefitSlot(page,h,true);
    await page.locator('#bookingBenefits').getByRole('checkbox').check();
    await expect(page.locator('#selectionSummary')).toContainText('腳底優惠券');
    const count=await page.evaluate(()=>fixtureSlotStreams.length);
    await page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select').selectOption('tech-all');
    await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBeGreaterThan(count);
    await page.evaluate(date=>{
      const stream=fixtureSlotStreams.at(-1);
      stream.push({type:'batch',slots:[{startTime:'11:00',endTime:'11:40',startAt:date+'T11:00',endAt:date+'T11:40',available:true}]});
      stream.finish({totalDurationMinutes:40});
    },h.open);
    const next=page.locator('#slotGrid').getByRole('button',{name:/11:00/});
    await expect(next).toBeVisible();
    await expect(next).toHaveAttribute('aria-pressed','false');
    await expect(page.locator('#bookingBenefits')).toBeHidden();
    await expect(page.locator('#selectionSummary')).not.toContainText('腳底優惠券');
    expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([]);
    const notice=page.locator('#formMessage');
    await expect(notice).toContainText('已取消不適用的票券');
    await expect(notice).toBeVisible();
    await next.click();
    await expect(next).toHaveAttribute('aria-pressed','true');
    await expect(notice).toBeHidden();
    await expect(page.locator('#submitBookingButton')).toBeEnabled();
    expect(h.calls).not.toContain('user.booking.group.create');
  } finally { h.hold.release(); }
});

for (const [width, colorScheme] of [[320, 'light'],[390, 'dark'],[1280, 'light'],[1280, 'dark']]) {
 test('AC507-01: inline benefits update the quote before the only confirmation '+width+'/'+colorScheme, async ({page})=>{
  await page.setViewportSize({width,height:780});
  await page.emulateMedia({colorScheme});
  const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,benefitGrant:true,offerDetails:true});
  try {
   await pickBenefitSlot(page,h,true);
   const offers=page.locator('#appointmentPanel #bookingBenefits');
   await expect(offers).toBeVisible();
   await expect(page.locator('#bookingBenefitModal')).toHaveCount(0);
   await expect(page.locator('#bookingConfirmModal')).toBeHidden();
   const choice=offers.getByRole('checkbox');
   await expect(choice).toHaveCount(1);
   await choice.check();
   await expect(choice).toBeChecked();
   await expect(page.locator('#bookingBenefitSelectionStatus')).toContainText('已選 1 張');
   await expect(page.locator('#bookingBenefitSelectionStatus')).toContainText('NT 600');
   await expect(page.locator('#selectionSummary')).toContainText('腳底優惠券');
   await expect(page.locator('#selectionSummary')).toContainText('600');
   await expect(page.locator('#selectionSummary')).not.toContainText('不符合指壓券');
   expect(await offers.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
   await page.locator('#submitBookingButton').click();
   await expect(page.locator('#bookingConfirmSummary')).toContainText('腳底優惠券');
   await expect(page.locator('#bookingConfirmSummary')).toContainText('600');
   const confirm=page.locator('#confirmBookingButton');
   await expect(confirm).toBeFocused();
   await expect(confirm).toHaveText('確認預約送出');
   await page.keyboard.press('Escape');
   await expect(page.locator('#submitBookingButton')).toBeFocused();
   await expect(choice).toBeChecked();
   await choice.uncheck();
   await expect(page.locator('#selectionSummary')).not.toContainText('腳底優惠券');
   await choice.check();
   await page.locator('#submitBookingButton').click();
   const writes=()=>h.requests.filter(x=>x.action==='user.booking.group.create');
   expect(writes()).toHaveLength(0);
   await confirm.evaluate(button=>{button.click();button.click();});
   await expect.poll(()=>writes().length).toBe(1);
   expect(writes()[0].benefits).toEqual([{kind:'event',id:'fixture-offer-claim'}]);
   expect(h.requests.filter(x=>x.action==='user.booking.benefits'&&x.bookingDate===h.open)).toHaveLength(1);
  } finally {h.hold.release();}
 });
}

test('AC507-02: merchant grants revalidate mixed selections and cannot silently drop reviewed tickets',async({page})=>{
 await page.setViewportSize({width:390,height:780});
 const offerDetails={eventTicketMaxPerDay:1,eventTicketRemaining:1,pointTicketMaxPerRedemption:1,pointTicketRemaining:1,items:[
  {kind:'event',id:'offer',selectionId:'event-claim',title:'合成活動票',selectable:true},
  {kind:'points',id:'reward',selectionId:'points-claim',title:'合成集點券',cardId:'test-card',pointCost:1,pointBalance:2,selectable:true},
  {kind:'calendar',id:'activity',title:'合成會員活動',selectable:false},
  {kind:'event',id:'expired',selectionId:'expired',title:'過期的活動券',locked:true,selectable:false},
 ]};
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,offerDetails});
 const refresh=async grants=>{
  h.setFeatureGrants(grants);
  await page.evaluate(cfg=>window.BusinessContext.refresh(cfg),config);
 };
 try {
  await pickBenefitSlot(page,h,true);
  const region=page.locator('#appointmentPanel #bookingBenefits');
  const selected=()=>page.evaluate(()=>BookingBenefits.selectionPayload());
  const submit=page.locator('#submitBookingButton'),confirm=page.locator('#confirmBookingButton');
  const writes=()=>h.requests.filter(x=>x.action==='user.booking.group.create');
  await expect(region).toBeHidden();
  expect(h.calls).not.toContain('user.booking.benefits');
  await refresh({events:true,points:true,calendar:true});
  await expect(region).toBeVisible();
  await expect(region.getByRole('checkbox')).toHaveCount(2);
  await expect(region).not.toContainText('過期的活動券');
  await expect(region).toContainText('合成會員活動');
  await expect(region.locator('[data-benefit-kind="calendar"] input')).toHaveCount(0);
  await region.locator('[data-booking-benefit-id="event-claim"]').check();
  await region.locator('[data-booking-benefit-id="points-claim"]').check();
  await expect(page.locator('#bookingBenefitSelectionStatus')).toContainText('已選 2 張');
  await submit.click();
  await expect(page.locator('#bookingConfirmSummary')).toContainText('合成活動票、合成集點券');
  await refresh({events:false,points:true,calendar:false});
  await expect(confirm).toBeDisabled();
  await expect(page.locator('#bookingConfirmMessage')).toContainText('優惠資格已變更');
  await expect(page.locator('#bookingConfirmSummary')).not.toContainText('合成活動票');
  await page.locator('#cancelBookingConfirmButton').click();
  await expect(region.getByRole('checkbox')).toHaveCount(1);
  expect(await selected()).toEqual([{kind:'points',id:'points-claim'}]);
  await expect(page.locator('#selectionSummary')).not.toContainText('合成活動票');
  await expect(page.locator('#selectionSummary')).toContainText('合成集點券');
  await refresh({events:false,points:false,calendar:false});
  await expect(region).toBeHidden();
  await expect(page.locator('#formMessage')).toContainText('已取消不適用');
  await expect(page.locator('#selectionSummary')).not.toContainText('合成集點券');
  expect(await selected()).toEqual([]);
  await refresh({events:false,points:false,calendar:true});
  await expect(region).toBeVisible();
  await expect(region).toContainText('合成會員活動');
  await expect(region).toHaveAccessibleName('活動資訊');
  await expect(region.locator('.booking-benefits-title')).toBeHidden();
  await expect(region.getByRole('checkbox')).toHaveCount(0);
  offerDetails.items=offerDetails.items.filter(item=>item.kind!=='calendar');
  await page.evaluate(()=>BookingBenefits.syncNow());
  await expect(region.locator('[data-benefit-kind="calendar"]')).toHaveCount(0);
  await expect(region).toBeHidden();
  expect(writes()).toHaveLength(0);
  await submit.click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect.poll(()=>writes().length).toBe(1);
  expect(writes()[0].benefits).toEqual([]);
 }finally{h.hold.release();}
});

async function openBenefitReview(page,h,named){
  await pickBenefitSlot(page,h,named);
  if(named) {
    await expect(page.locator('#bookingConfirmModal')).toBeHidden();
    await expect(page.locator('#bookingBenefits')).toBeVisible();
    return;
  }
  await expect(page.locator('#bookingBenefits')).toBeHidden();
  await page.locator('#submitBookingButton').click();
  await expect(page.locator('#confirmBookingButton')).toHaveText('確認預約送出');
  await page.locator('#confirmBookingButton').click();
}

test('AC448-CATALOG-05: saved admin alternatives reach the real member review through the booking projection', async ({page,context}, info) => {
  const {startFixture,fixture:adminFixture}=require('./admin-fixture.cjs');
  const {execFileSync}=require('node:child_process');
  const host=await startFixture(), session=adminFixture();
  const [first,second]=session.services;
  Object.assign(first,{serviceId:'80000000-0000-4000-8000-000000000001',title:'腳底服務',serviceType:'腳底'});
  Object.assign(second,{serviceId:'80000000-0000-4000-8000-000000000003',title:'腳底 90 分',serviceType:'腳底'});
  session.serviceTypes[0].name='腳底';
  host.sessions.set(info.testId,session);
  const admin=await context.newPage();
  try {
    await admin.route('https://**', route=>route.abort());
    await admin.goto(host.base+'/admin/?run='+encodeURIComponent(info.testId));
    await admin.locator('#eventsTab').click();
    await admin.locator('#newEventTicketButton').click();
    await admin.locator('#eventTicketTitle').fill('組合足浴券');
    await admin.locator('#eventTicketDescription').fill('活動組合');
    await admin.locator('#eventTicketUsageMethod').fill('預約使用');
    await admin.locator('#eventTicketUsageInstructions').fill('符合任一組合');
    await admin.locator('#eventTicketStatus').selectOption('active');
    await admin.locator('#eventTicketRequiredServiceMatchMode').selectOption('groups');
    const groups=admin.locator('#eventTicketRequiredServiceGroups [data-service-combination]');
    for(const service of session.services) await groups.first().locator('input[value="'+service.serviceId+'"]').check();
    await admin.locator('.ticket-service-group-add:visible').click();
    await groups.nth(1).locator('input[value="'+first.serviceId+'"]').check();
    admin.once('dialog',d=>d.accept());
    await admin.locator('#saveEventTicketButton').click();
    await expect.poll(()=>session.eventTickets.length).toBe(1);
    expect(session.unexpected).toEqual([]);
  } finally { await admin.close(); await host.close(); }
  const [saved]=session.eventTickets;
  expect(saved.requiredServiceGroups).toEqual([[first.serviceId,second.serviceId],[first.serviceId]]);
  // Model persistence and an already-issued ticket. The Edge projection and both UI flows run unchanged.
  const rows={
    booking_services:session.services.map(s=>({id:s.serviceId,title:s.title,service_type:s.serviceType})),
    event_tickets:[{id:'event',event_ticket_id:saved.eventTicketId,title:saved.title,status:saved.status,
      allowed_tier_keys:saved.allowedTierKeys,required_service_groups:saved.requiredServiceGroups,
      required_service_match_mode:saved.requiredServiceMatchMode,required_service_ids:saved.requiredServiceIds}],
  };
  const offerDetails=JSON.parse(execFileSync(process.execPath,[require.resolve('../helpers/booking-benefits-db.cjs')],{input:JSON.stringify(rows),encoding:'utf8'}));
  expect(offerDetails.items.map(item=>item.title)).toEqual([saved.title]);
  await page.setViewportSize({width:320,height:844});
  const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,benefitGrant:true,offerDetails});
  try {
    await openBenefitReview(page,h,true);
    const details=page.locator('#bookingBenefitConditions');
    await expect(page.locator('#bookingBenefits')).toBeVisible();
    await expect(details).toBeVisible();
    await details.locator('summary').focus();
    await expect(details.locator('summary')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(details).toHaveJSProperty('open',true);
    await expect(details).toContainText('腳底（所有項目） 或 腳底服務，符合其中一組即可');
    await expect(details).not.toContainText('腳底 90 分');
    await expect(details).toContainText('本次可選 1 張');
    await expect(page.locator('#bookingBenefitLimits')).toContainText('當日還可選 2 張');
    const choice=page.locator('#bookingBenefitsList input');
    await expect(choice).toBeVisible();
    await choice.focus();
    await expect(choice).toBeFocused();
    await page.keyboard.press('Space');
    await expect(choice).toBeChecked();
    await expect(choice).toBeFocused();
    await expect(details).toContainText('已選 1 張，還可選 0 張');
    expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([{kind:'event',id:'EC-AUTO'}]);
    expect(h.calls).not.toContain('user.booking.group.create');
  } finally {h.hold.release();}
});

for (const width of [320,390,1280]) test('AC448-CATALOG-06: delayed inventory and a service repaint preserve only an eligible keyboard choice '+width,async({page})=>{
  await page.setViewportSize({width,height:844});
  const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,benefitGrant:true,offerDetails:true,holdBenefits:true});
  try {
    await openBenefitReview(page,h,true);
    const details=page.locator('#bookingBenefitConditions'),summary=details.locator('summary');
    await expect(page.locator('#bookingBenefits')).toBeVisible();
    await expect(page.locator('#slotGrid .slot-button.selected')).toBeFocused();
    await expect(details).toBeHidden();
    h.benefitsHold.release();
    await expect(details).toBeVisible();
    await summary.focus();
    await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(details).toHaveJSProperty('open',true);
    const choice=page.locator('#bookingBenefitsList input');
    await expect(choice).toBeVisible();
    // The ticket decoration must not intercept the checkbox even when a normal
    // keyboard selection works. Exercise the actual pointer target after repaint.
    await choice.scrollIntoViewIfNeeded();
    expect(await choice.evaluate(input=>{
      const r=input.getBoundingClientRect();
      return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===input;
    })).toBe(true);
    await choice.check();
    await expect(choice).toBeChecked();
    await expect(page.locator('#bookingBenefitLimits')).toContainText('當日還可選 0 張');
    await choice.uncheck();
    await expect(choice).not.toBeChecked();
    await expect(page.locator('#bookingBenefitLimits')).toContainText('當日還可選 1 張');
    await choice.focus();
    const repaint=id=>page.evaluate(serviceId=>BookingBenefits.setServiceContext([{serviceId,amount:600}],1),id);
    await repaint('80000000-0000-4000-8000-000000000001');
    await expect(choice).toBeFocused();
    await page.keyboard.press('Space');
    await expect(choice).toBeChecked();
    await expect(choice).toBeFocused();
    await repaint('80000000-0000-4000-8000-000000000002');
    await expect(choice).toHaveAttribute('data-booking-benefit-id','fixture-other-claim');
    await expect(choice).not.toBeFocused();
    await expect(choice).not.toBeChecked();
    expect(await page.evaluate(()=>BookingBenefits.selectionPayload())).toEqual([]);
    expect(h.calls).not.toContain('user.booking.group.create');
  }finally{h.hold.release();h.benefitsHold.release();}
});

for(const [named,race,none] of [[false,false,false],[true,false,false],[false,true,false],[false,false,true]]) test('optional primary benefit review uses the selected participants: '+named+' / cap race '+race+' / no designation '+none,async({page})=>{
 await page.setViewportSize({width:named?320:390,height:844});
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,pendingLimitRace:race,benefitGrant:true,noDesignation:none,offerDetails:named});
 try{
  await openBenefitReview(page,h,named);
  if(named) {
   await expect(page.locator('#bookingBenefits')).toBeVisible();
   const details=page.locator('#bookingBenefitConditions'),summary=details.locator('summary');
   await expect(summary).toBeVisible();
   await expect(page.locator('#bookingBenefitsList')).not.toContainText('預約項目限制');
   await expect(page.locator('#bookingBenefitLimits')).toContainText('當日還可選 1 張');
   const readCount=h.calls.filter(x=>x==='user.booking.benefits').length;
   await summary.focus();await page.keyboard.press('Enter');
   await expect(details).toHaveAttribute('open','');
   await expect(details).toContainText('需預約「腳底」項目類型');
   await expect(details).not.toContainText('不符合指壓券');
   for(const colorScheme of ['light','dark']){
    await page.emulateMedia({colorScheme});
    await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
    const contrast=await details.evaluate(block=>{
     const rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(Number);
     const luminance=rgb=>rgb.map(value=>value/255).map(value=>value<=.04045?value/12.92:Math.pow((value+.055)/1.055,2.4)).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
     const a=luminance(rgb(getComputedStyle(block.querySelector('p')).color)),b=luminance(rgb(getComputedStyle(block).backgroundColor));
     return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   }
   expect(h.calls.filter(x=>x==='user.booking.benefits')).toHaveLength(readCount);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.keyboard.press('Enter');
   await expect(details).not.toHaveAttribute('open','');
   expect(h.calls).not.toContain('user.booking.group.create');
  } else {
   await expect.poll(()=>h.requests.filter(x=>x.action==='user.booking.group.create').length).toBe(1);
   expect(h.requests.find(x=>x.action==='user.booking.group.create').benefits).toEqual([]);
   expect(h.calls).not.toContain('user.booking.benefits');
   await expect(page.locator('#bookingBenefits')).toBeHidden();
   if(race){
    await expect(page.locator('#bookingConfirmModal')).toBeHidden();
    await expect(page.locator('#bookingPendingLimitNotice')).toBeVisible();
    await expect(page.locator('#calendarGrid .booking-date-item')).toHaveCount(0);
    await expect(page.locator('#bookingPendingLimitNotice [data-booking-record-date="'+h.pendingDate+'"]')).toBeVisible();
   }
  }
 }finally{h.hold.release();}
});

test('date technician filter intersects on-duty IDs and respects the party limit',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 const h=await fixture(page,{dateStaffFilter:true});
 h.hold.release();
 const filter=page.locator('#bookingDateTechnicianFilter');
 await expect(filter).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await filter.getByLabel('腳底技師',{exact:true}).check();
 await filter.getByLabel('指壓技師',{exact:true}).check();
 await expect(filter.getByLabel('全項目技師',{exact:true})).toBeDisabled();
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
 await expect(page.locator('#calendarGrid [data-date]')).toHaveAttribute('data-date',h.open);
 await filter.getByLabel('腳底技師',{exact:true}).uncheck();
 await filter.getByLabel('全項目技師',{exact:true}).check();
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(0);
 await expect(page.locator('#bookingDateListStatus')).toContainText('沒有符合的預約日期');
 await filter.getByRole('button',{name:'清除篩選'}).click();
 await expect(page.locator('#calendarGrid [data-date]').first()).toBeVisible();
});

test('AC-894-ROUND2 many date technicians use a native single-row mobile scroller and retain filter behavior',async({page,context})=>{
 await page.setViewportSize({width:320,height:840});
 const h=await fixture(page,{dateStaffFilter:true,manyDateStaff:true});
 h.hold.release();
 const filter=page.locator('#bookingDateTechnicianFilter'),choices=filter.locator('#bookingDateTechnicianChoices');
 const first=choices.getByLabel('腳底技師',{exact:true}),last=choices.getByLabel('50號｜完整長名稱的合成測試技師',{exact:true});
 await expect(filter).toBeVisible({timeout:10000});
 await expect(choices.locator('label')).toHaveCount(15);
 const geometry=()=>choices.evaluate(el=>{
  const box=el.getBoundingClientRect(),labels=[...el.querySelectorAll('label')];
  return {rows:new Set(labels.map(label=>Math.round(label.getBoundingClientRect().top))).size,
   scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,scrollLeft:el.scrollLeft,
   pageWidth:document.documentElement.scrollWidth,viewport:innerWidth,
   minTapHeight:Math.min(...labels.map(label=>label.getBoundingClientRect().height)),
   maxLabelWidth:Math.max(...labels.map(label=>label.getBoundingClientRect().width)),
   boxWidth:box.width};
 });
 for(const width of [320,390]){
  await page.setViewportSize({width,height:840});
  const g=await geometry();
  expect(g.rows).toBe(1);
  expect(g.scrollWidth).toBeGreaterThan(g.clientWidth);
  expect(g.pageWidth).toBeLessThanOrEqual(g.viewport);
  expect(g.minTapHeight).toBeGreaterThanOrEqual(44);
  expect(g.maxLabelWidth).toBeLessThanOrEqual(g.clientWidth+1);
 }
 if(process.env.TECH_FILTER_SCREENSHOT_DIR)await filter.screenshot({path:process.env.TECH_FILTER_SCREENSHOT_DIR+'/894-round2-many-390.png'});
 await page.setViewportSize({width:320,height:840});
 await choices.scrollIntoViewIfNeeded();
 await first.focus(); await first.press('Space');
 await expect(first).toBeChecked();
 // Swipe the real Chromium scroll region; no custom click/drag handler.
 const client=await context.newCDPSession(page);
 await client.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
 const box=await choices.boundingBox(),y= Math.round(box.y+box.height/2),right=Math.round(box.x+box.width-14),left=Math.round(box.x+18);
 await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:right,y}]});
 for(let n=1;n<=6;n++) await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:Math.round(right+(left-right)*n/6),y}]});
 await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await expect.poll(async()=>(await geometry()).scrollLeft).toBeGreaterThan(0);
 await expect(choices.locator('input:checked')).toHaveCount(1);
 await expect(page.locator('#bookingDayModal')).toBeHidden();
 // A keyboard-focused last checkbox must scroll into view with its full label.
 await last.focus(); await last.press('Space');
 await expect(last).toBeChecked();
 await expect(first).toBeChecked();
 await expect(choices.getByLabel('指壓技師',{exact:true})).toBeDisabled();
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
 await expect(page.locator('#calendarGrid [data-date]')).toHaveAttribute('data-date',h.open);
 await expect(last).toBeInViewport();
 const textSize=await last.evaluate(input=>{const span=input.closest('label').querySelector('span');return {width:span.clientWidth,scroll:span.scrollWidth,text:span.textContent};});
 expect(textSize.text).toBe('50號｜完整長名稱的合成測試技師');
 expect(textSize.scroll).toBeLessThanOrEqual(textSize.width+1);
 await filter.getByRole('button',{name:'清除篩選'}).click();
 await expect(choices.locator('input:checked')).toHaveCount(0);
 await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toBeVisible();
 for(const width of [768,1280]){
  await page.setViewportSize({width,height:840});
  const g=await geometry();
  expect(g.rows).toBeGreaterThan(1);
  expect(g.scrollWidth).toBeLessThanOrEqual(g.clientWidth+1);
  expect(g.pageWidth).toBeLessThanOrEqual(g.viewport);
 }
});
test('selected date staff remain the only options in the new reservation',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 const h=await fixture(page,{dateStaffFilter:true});
 h.hold.release();
 const filter=page.locator('#bookingDateTechnicianFilter');
 const foot=filter.getByLabel('腳底技師',{exact:true});
 await expect(foot).toBeVisible();
 await foot.check();
 const card=page.locator('#calendarGrid [data-date="'+h.open+'"]');
 await expect(card.locator('.booking-date-technician-available')).toHaveText('腳底技師');
 for(const width of [320,390,768,1280]){
  await page.setViewportSize({width,height:840});
  const sizing=await foot.evaluate(el=>{const r=el.getBoundingClientRect(),label=el.closest('label'),t=label.querySelector('span');return {inputWidth:r.width,inputHeight:r.height,tapHeight:label.getBoundingClientRect().height,textWidth:t.clientWidth,docWidth:document.documentElement.scrollWidth,viewport:innerWidth};});
  expect(sizing.inputWidth).toBeLessThanOrEqual(24);
  expect(sizing.inputHeight).toBeLessThanOrEqual(24);
  expect(sizing.tapHeight).toBeGreaterThanOrEqual(44);
  expect(sizing.textWidth).toBeGreaterThan(40);
  expect(sizing.docWidth).toBeLessThanOrEqual(sizing.viewport);
 }
 await page.setViewportSize({width:320,height:740});
 if(process.env.TECH_FILTER_SCREENSHOT_DIR)await page.locator('#bookingDateTechnicianFilter').screenshot({path:process.env.TECH_FILTER_SCREENSHOT_DIR+'/894-member-filter.png'});
 await card.click();
 await page.locator('#startDayBookingButton').click();
 const tech=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
 await expect(tech.locator('option[value="tech-foot"]')).toHaveCount(1);
 await expect(tech.locator('option[value="tech-body"],option[value="tech-all"],option[value="onsite"]')).toHaveCount(0);
 await expect(tech.locator('option').filter({hasText:/現場安排/})).toHaveCount(0);
 await expect(tech).toHaveValue('');
 await tech.selectOption('tech-foot');
 await page.locator('#closeAppointmentButton').click();
 if(await page.locator('#bookingDayModal').isVisible())await page.locator('#closeBookingDayButton').click();
 await filter.getByRole('button',{name:'清除篩選'}).click();
 await expect(card.locator('.booking-date-technician-available')).toHaveText('腳底技師、指壓技師');
 await card.click();
 await page.locator('#startDayBookingButton').click();
 await expect(tech.locator('option[value="tech-body"]')).toHaveCount(1);
});
test('member-specific roster shows only assigned technicians and the same-day intersection',async({page})=>{
 const h=await fixture(page,{limitedDateStaff:true});
 h.hold.release();
 const filter=page.locator('#bookingDateTechnicianFilter');
 await expect(filter).toBeVisible();
 await expect(filter.locator('input')).toHaveCount(2);
 await expect(filter).not.toContainText('全項目技師');
 await expect(filter).not.toContainText('未設定項目技師');
 await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toHaveCount(0);
 await filter.getByLabel('腳底技師',{exact:true}).check();
 await filter.getByLabel('指壓技師',{exact:true}).check();
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
 await expect(page.locator('#calendarGrid [data-date]')).toHaveAttribute('data-date',h.open);
 expect(h.requests.filter(r=>r.action==='user.booking.calendar'&&r.view==='technician-leave')).toHaveLength(0);
 // When two short names already fit, the same strip should not need to scroll.
 await page.setViewportSize({width:390,height:840});
 const small=await filter.locator('#bookingDateTechnicianChoices').evaluate(el=>({
  rows:new Set([...el.querySelectorAll('label')].map(label=>Math.round(label.getBoundingClientRect().top))).size,
  width:el.clientWidth,scrollWidth:el.scrollWidth,
  checked:el.querySelectorAll('input:checked').length
 }));
 expect(small.rows).toBe(1);
 expect(small.scrollWidth).toBeLessThanOrEqual(small.width+1);
 expect(small.checked).toBe(2);
});
test('90-day window cannot navigate past the configured following calendar month',async({page})=>{
 const h=await fixture(page,{dateHorizon:true});
 h.hold.release();
 await expect(page.locator('#nextMonthButton')).toBeVisible();
 await page.locator('#nextMonthButton').click();
 await expect(page.locator('#calendarGrid [data-date="'+h.monthEnd+'"]')).toBeVisible();
 await expect(page.locator('#nextMonthButton')).toBeHidden();
 const dates=await page.locator('#calendarGrid [data-date]').evaluateAll(rows=>rows.map(r=>r.dataset.date));
 expect(dates.every(date=>date.startsWith(h.nextMonth)&&date<=h.monthEnd)).toBe(true);
});

test('configured month cap stays closed on an uncertain date even when day limit is unlimited',async({page})=>{
 const h=await fixture(page,{invalidMonthHorizon:true});h.hold.release();
 await expect(page.locator('#bookingView')).toBeVisible();
 await expect(page.locator('#bookingDateListStatus')).toContainText('這個月沒有開放線上預約的日期');
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(0);
 await expect(page.locator('#nextMonthButton')).toBeHidden();
});

test('primary date staff is fixed and only assigned coworkers with a shared working day are offered',async({page})=>{
 await page.setViewportSize({width:390,height:840});
 const h=await fixture(page,{technicianFilter:true,primaryDateStaffFilter:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  await expect(filter).toBeVisible();
  const primary=filter.locator('input[value="tech-foot"]');
  const other=filter.locator('input[value="tech-body"]');
  await expect(primary).toBeChecked();
  await expect(primary).toBeDisabled();
  await expect(other).toBeEnabled();
  await expect(filter.locator('input[value="tech-all"],input[value="tech-none"]')).toHaveCount(0);
  await other.check();
  await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
  await expect(page.locator('#calendarGrid [data-date]')).toHaveAttribute('data-date',h.open);
  await filter.getByRole('button',{name:'清除篩選'}).click();
  await expect(primary).toBeChecked();
  await expect(primary).toBeDisabled();
  await expect(other).not.toBeChecked();
  const day=page.locator('#calendarGrid [data-date="'+h.open+'"]');
  await expect(day.locator('.booking-date-technician-available')).toHaveText('腳底技師');
  await day.click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(first.locator('.participant-technician-field select')).toHaveValue('tech-foot');
  await first.locator('#servicePicker .service-category-trigger').click();
  await first.getByRole('button',{name:'增加 腳底服務',exact:true}).click();
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  await second.locator('.participant-gender-field select').selectOption('male');
  const picker=second.locator('.participant-technician-field select');
  await expect(picker.locator('option[value="tech-body"],option[value="tech-all"]')).toHaveCount(0);
  await expect(picker.locator('option').filter({hasText:/現場安排/})).toHaveCount(1);
 }finally{h.hold.release();}
});
test('primary filter retains the independently loaded authorized workday map when catalog arrives late',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,primaryDateStaffFilter:true});
 try{
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"] .booking-date-technician-available')).toHaveText('腳底技師、指壓技師');
  expect(h.requests.filter(a=>a.action==='user.booking.calendar'&&a.view==='technician-leave')).toHaveLength(1);
  h.hold.release();
  await expect(page.locator('#bookingDateTechnicianFilter input[value="tech-body"]')).toBeVisible();
  await expect(page.locator('#bookingDateTechnicianFilter input[value="tech-foot"]')).toBeChecked();
  expect(h.requests.filter(a=>a.action==='user.booking.calendar'&&a.view==='technician-leave')).toHaveLength(1);
 }finally{h.hold.release();}
});

test('legacy selectable roster respects fixed primary and preserves original onsite options',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  await expect(filter.locator('input[value="tech-foot"]')).toBeChecked();
  const day=page.locator('#calendarGrid [data-date="'+h.open+'"]');
  await expect(day.locator('.booking-date-technician-available')).toHaveText('腳底技師');
  await day.click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(first.locator('.participant-technician-field select')).toHaveValue('tech-foot');
  const add=first.getByRole('button',{name:'增加 腳底服務',exact:true});
  if(!await add.isVisible())await first.locator('#servicePicker .service-category-trigger:visible').click();
  await add.click();
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  await second.locator('.participant-gender-field select').selectOption('male');
  const picker=second.locator('.participant-technician-field select');
  await expect(picker.locator('option[value="tech-body"]')).toHaveCount(0);
  await expect(picker.locator('option').filter({hasText:/現場安排/})).toHaveCount(1);
 }finally{h.hold.release();}
});
test('required primary empty legacy working projection still uses authorized selectable IDs and shows the primary badge',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  const primary=filter.locator('input[value="tech-foot"]');
  const coworker=filter.locator('input[value="tech-body"]');
  await expect(primary).toBeChecked();
  await expect(primary).toBeDisabled();
  await expect(coworker).toBeEnabled();
  const day=page.locator('#calendarGrid [data-date="'+h.open+'"]');
  await expect(day.locator('.booking-date-technician-available')).toHaveText('腳底技師');
  await coworker.check();
  await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
  await expect(day.locator('.booking-date-technician-available')).toHaveText('腳底技師、指壓技師');
  await expect(filter.locator('input[value="tech-all"]')).toHaveCount(0);
 }finally{h.hold.release();}
});
test('restricted required-primary paired response keeps only authorized colleagues and never opens a closed date',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true,requiredEmptyWorkingScoped:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  await expect(filter.locator('input[value="tech-foot"]')).toBeChecked();
  await expect(filter.locator('input[value="tech-body"]')).toBeEnabled();
  await expect(filter.locator('input[value="tech-all"]')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"] .booking-date-technician-available')).toHaveText('腳底技師');
  await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toHaveCount(0);
  expect(h.requests.filter(a=>a.action==='user.booking.calendar'&&a.view==='technician-leave')).toHaveLength(0);
 }finally{h.hold.release();}
});
test('an explicitly empty authorized selectable roster remains closed with a fixed primary',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true,requiredEmptyWorkingScoped:true,requiredEmptyWorkingClosed:true});
 try{
  h.hold.release();
  await expect(page.locator('#bookingDateTechnicianFilter input[value="tech-foot"]')).toBeChecked();
  await expect(page.locator('#bookingDateTechnicianFilter input[value="tech-body"]')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(0);
  await expect(page.locator('#bookingDateListStatus')).toContainText('沒有符合的預約日期');
 }finally{h.hold.release();}
});
test('roster refresh prunes coworker before publishing the active dated filter',async({page})=>{
 await page.addInitScript(()=>window.addEventListener('booking:date-technicians-updated',e=>window.latestDatedFilter=e.detail));
 const h=await fixture(page,{technicianFilter:true,primaryDateStaffFilter:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  await filter.locator('input[value="tech-body"]').check();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect.poll(()=>page.evaluate(()=>window.latestDatedFilter?.selectedTechnicianIds)).toEqual(['tech-foot','tech-body']);
  h.setSharedCoworker(false);
  await page.evaluate(()=>window.dispatchEvent(new Event('booking:record-data-changed')));
  await expect(filter.locator('input[value="tech-body"]')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>window.latestDatedFilter?.selectedTechnicianIds)).toEqual(['tech-foot']);
  await expect.poll(()=>page.evaluate(()=>window.latestDatedFilter?.primaryOnlyDefault)).toBe(true);
 }finally{h.hold.release();}
});

for(const width of [390,1280]) test(`restricted primary-only group permits onsite guest without exposing unselected coworkers (${width})`,async({page})=>{
 await page.setViewportSize({width,height:844});
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true,requiredEmptyWorkingScoped:true,restrictedFemaleService:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  await expect(filter.locator('input[value="tech-foot"]')).toBeChecked();
  await expect(filter.locator('input[value="tech-body"]')).not.toBeChecked();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  const firstTech=first.locator('.participant-technician-field select');
  await expect(firstTech).toHaveValue('tech-foot');
  await expect(firstTech.locator('option[value="onsite"]')).toHaveCount(0);
  const firstAdd=first.getByRole('button',{name:'增加 腳底服務',exact:true});
  if(!await firstAdd.isVisible())await first.locator('#servicePicker .service-category-trigger:visible').click();
  await firstAdd.click();
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  const secondTech=second.locator('.participant-technician-field select');
  await second.locator('.participant-gender-field select').selectOption('female');
  await expect(secondTech.locator('option[value="tech-body"],option[value="tech-all"]')).toHaveCount(0);
  await expect(secondTech.locator('option[value="onsite"]')).toHaveText('現場安排');
  await secondTech.selectOption('onsite');
  const secondAdd=second.getByRole('button',{name:/增加 指壓服務/});
  if(!await secondAdd.isVisible())await second.locator('.service-category-trigger:visible').filter({hasText:'身體'}).click();
  await secondAdd.click();
  await expect(secondTech.locator('option:checked')).toHaveText('現場安排女技師');
  await expect.poll(()=>h.requests.find(x=>x.participants?.length===2)?.participants.map(p=>[p.technicianId,p.gender])).toEqual([['tech-foot','male'],[null,'female']]);
  await first.locator('summary').click();
  await expect(firstTech).toBeDisabled();
  // Losing the day's primary roster must still invalidate the guest's
  // onsite option and submission. Use the existing synthetic roster event.
  await page.evaluate(date=>window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{
    date,technicianIds:['tech-body'],selectedTechnicianIds:['tech-foot'],primaryOnlyDefault:true
  }})),h.open);
  await expect(firstTech).toHaveValue('');
  await expect(page.locator('#bookingNoticeModal')).toBeVisible();
  await expect(page.locator('#bookingNoticeMessage')).toContainText('已移除不符合資格的技師');
  await page.locator('#confirmBookingNoticeButton').click();
  await expect(page.locator('#bookingNoticeModal')).toBeHidden();
  if(!await second.locator('summary').evaluate(el=>el.parentElement.open))await second.locator('summary').click();
  await expect(secondTech.locator('option[value="onsite"]')).toHaveCount(0);
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
 }finally{h.hold.release();}
});
test('restricted primary-only group does not invent onsite when merchant disabled the modes',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true,requiredEmptyWorkingScoped:true,restrictedOnsiteDisabled:true});
 try{
  h.hold.release();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(first.locator('.participant-technician-field select')).toHaveValue('tech-foot');
  const add=first.getByRole('button',{name:'增加 腳底服務',exact:true});
  if(!await add.isVisible())await first.locator('#servicePicker .service-category-trigger:visible').click();
  await add.click();
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  await second.locator('.participant-gender-field select').selectOption('male');
  await expect(second.locator('.participant-technician-field option[value="onsite"],.participant-technician-field option[value="tech-body"]')).toHaveCount(0);
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
 }finally{h.hold.release();}
});

test('R3 restricted primary-only tutorial explains no eligible technician and loading without enabling writes',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,requiredPrimaryDated:true,requiredEmptyWorking:true,requiredEmptyWorkingScoped:true,restrictedOnsiteDisabled:true,nativePractice:true});
 try{
  h.hold.release();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(first.locator('.participant-technician-field select')).toHaveValue('tech-foot');
  const add=first.getByRole('button',{name:'增加 腳底服務',exact:true});
  if(!await add.isVisible())await first.locator('#servicePicker .service-category-trigger:visible').click();
  await add.click();
  await page.getByRole('button',{name:'增加第二位預約人'}).click();
  const second=page.locator('.participant-card[data-participant-index="1"]');
  await second.locator('.participant-gender-field select').selectOption('male');
  await expect(second.locator('.participant-technician-field option[value="onsite"],.participant-technician-field option[value="tech-body"]')).toHaveCount(0);
  const guide=page.locator('[data-booking-practice-step]');
  await expect(guide).toContainText('沒有可服務的技師，無法預約');
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  await page.evaluate(date=>window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:null,selectedTechnicianIds:['tech-foot'],primaryOnlyDefault:true}})),h.open);
  await expect(guide).toContainText('正在確認當天的技師名單');
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  await page.evaluate(date=>window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail:{date,technicianIds:['tech-foot'],selectedTechnicianIds:['tech-foot'],primaryOnlyDefault:true}})),h.open);
  await expect(guide).toContainText('沒有可服務的技師，無法預約');
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)/.test(x.action))).toEqual([]);
 }finally{h.hold.release();}
});

for (const width of [320,1280]) test('AC505-031: multi-activity technician date filters split authorized choices and keep either working day ('+width+')',async({page})=>{
 await page.setViewportSize({width,height:840});
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  const choices=filter.locator('#bookingDateTechnicianChoices');
  const activity=choices.locator('[data-date-staff-group="activity"]');
  const others=choices.locator('[data-date-staff-group="other"]');
  await expect(activity).toBeVisible();
  await expect(activity.getByText('活動專屬技師',{exact:true})).toBeVisible();
  await expect(others.getByText('其他可預約技師',{exact:true})).toBeVisible();
  const a=activity.locator('input[value="tech-foot"]'),b=activity.locator('input[value="tech-body"]');
  const c=others.locator('input[value="tech-all"]');
  for(const x of [a,b,c]){await expect(x).toBeEnabled();await expect(x).not.toBeChecked();}
  await expect(choices.locator('input[value="tech-none"]')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
  await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toBeVisible();
  await c.check();
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toBeVisible();
  await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toBeVisible();
  await b.check();
  await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toHaveCount(0);
  await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toBeVisible();
  await filter.getByRole('button',{name:'清除篩選'}).click();
  await expect(a).not.toBeChecked();
  await expect(b).not.toBeChecked();
  await expect(c).not.toBeChecked();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{h.hold.release();}
});

test('AC505-C07: keyboard focus keeps enlarged tablet technician labels inside the viewport',async({page})=>{
 await page.setViewportSize({width:820,height:828});
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true,manyDateStaff:true});
 h.hold.release();
 const tracks=page.locator('#bookingDateTechnicianChoices .booking-date-technician-track');
 const boxes=tracks.nth(1).locator('input');
 await expect(boxes).toHaveCount(7);
 await tracks.locator('label span').evaluateAll(names=>{
  for(const name of names)name.style.fontSize=parseFloat(getComputedStyle(name).fontSize)*2+'px';
 });
 const next=boxes.nth(3);
 await boxes.nth(2).focus();
 // Leave the checkbox inside the viewport but the bottom of its label below it.
 const height=await next.evaluate(el=>Math.ceil(el.getBoundingClientRect().bottom)+2);
 await page.setViewportSize({width:820,height});
 const bounds=()=>next.evaluate(el=>{
  const label=el.closest('label').getBoundingClientRect();
  return {top:label.top,bottom:innerHeight-label.bottom,control:innerHeight-el.getBoundingClientRect().bottom};
 });
 expect((await bounds()).control).toBeGreaterThan(0);
 expect((await bounds()).bottom).toBeLessThan(0);
 await page.keyboard.press('Tab');
 await expect(next).toBeFocused();
 expect((await bounds()).bottom).toBeGreaterThanOrEqual(4);
 expect((await bounds()).top).toBeGreaterThanOrEqual(4);
 await expect(next).not.toBeChecked();
 await expect(tracks.nth(0).locator('input:checked')).toHaveCount(0);
});

for(const [width,scale] of [[390,1],[320,2]])test('AC505-C06: keyboard navigation reveals complete grouped technician labels '+width+'x'+scale,async({page})=>{
 await page.setViewportSize({width,height:844});
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true,manyDateStaff:true});
 h.hold.release();
 const tracks=page.locator('#bookingDateTechnicianChoices .booking-date-technician-track');
 const boxes=i=>tracks.nth(i).locator('input');
 for(const i of [0,1])await expect(boxes(i)).toHaveCount(7);
 if(scale===2)await tracks.locator('label span').evaluateAll(names=>{
  for(const name of names)name.style.fontSize=parseFloat(getComputedStyle(name).fontSize)*2+'px';
 });
 async function visible(box){
  await expect(box).toBeFocused();
  // Do not scroll the locator into view. Include the 2px focus outline and 2px offset.
  const margin=await box.evaluate(el=>{
   const label=el.closest('label').getBoundingClientRect();
   const track=el.closest('.booking-date-technician-track').getBoundingClientRect();
   return Math.min(label.left-track.left,track.right-label.right);
  });
  expect(margin).toBeGreaterThanOrEqual(3); // Allow subpixel rounding.
 }
 const left=i=>tracks.nth(i).evaluate(el=>el.scrollLeft);
 // Assistive technology can center the checkbox again after focus or a state change.
 const centerCheckbox=box=>box.evaluate(el=>{
  const track=el.closest('.booking-date-technician-track'),before=track.scrollLeft;
  el.scrollIntoView({block:'nearest',inline:'center',behavior:'instant'});
  if(track.scrollLeft!==before)return new Promise(resolve=>{
   track.addEventListener('onscrollend' in track?'scrollend':'scroll',()=>resolve(),{once:true});
  });
 });
 await boxes(0).first().focus();
 for(const i of [0,1]){
  const other=await left(1-i);
  if(i===1){
   await page.keyboard.press('Tab');
   // Firefox puts the scrollable row itself before its first checkbox in the tab order.
   if(await tracks.nth(i).evaluate(el=>el===document.activeElement))await page.keyboard.press('Tab');
  }
  await visible(boxes(i).first());
  for(let n=1;n<7;n++){
   await page.keyboard.press('Tab');
   await visible(boxes(i).nth(n));
  }
  const last=boxes(i).last();
  await centerCheckbox(last);
  await visible(last);
  // User pans the list while the checkbox retains keyboard focus.
  const row=tracks.nth(i),bounds=await row.boundingBox();
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  // Restore keyboard focus with the pointer stationary before the very first wheel event.
  await page.keyboard.press('Shift+Tab');
  await visible(boxes(i).nth(5));
  await page.keyboard.press('Tab');
  await visible(last);
  const end=await left(i);
  expect(end).toBeGreaterThan(0);
  // Firefox limits each wheel delta to one page. Assert the first step separately.
  const step=Math.floor(bounds.width/2);
  expect(step).toBeGreaterThan(0);
  await page.mouse.wheel(-step,0);
  await expect.poll(()=>left(i)).toBe(Math.max(0,end-step));
  for(let x=end-step;x>0;x-=step)await page.mouse.wheel(-step,0);
  await expect.poll(()=>left(i)).toBe(0);
  await page.keyboard.press('Space');
  await expect(last).toBeChecked();
  await visible(last);
  await centerCheckbox(last);
  await visible(last);
  expect(await left(1-i)).toBe(other);
 }
 await expect(tracks.first()).toHaveCSS('scroll-snap-type','none');
 await expect(page.locator('#calendarGrid [data-date]')).toHaveCount(1);
 await expect(page.locator('#calendarGrid [data-date]')).toHaveAttribute('data-date',h.secondOpen);
 await page.keyboard.press('Space');
 await page.keyboard.press('Shift+Tab');
 await visible(boxes(1).nth(5));
 await expect(boxes(0).last()).toBeChecked();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for (const [width,optional,mode] of [[320,false,'all'],[1280,true,'all'],[390,false,'points'],[768,false,'none'],[390,true,'unconfigured']]) test('AC505-HINT: qualification notice '+width+' '+mode+(optional?' optional':''),async({page})=>{
  await page.setViewportSize({width,height:844});
  const all=mode==='all'||mode==='unconfigured',points=mode==='points';
  const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:mode!=='unconfigured',dateStaffFilter:mode==='unconfigured',noDesignation:mode==='unconfigured',optionalPrimary:optional,pointsPreview:all||points,benefitGrant:all,activityPreview:all});
  try{
    h.hold.release();
    const choices=page.locator('#bookingDateTechnicianChoices');
    await expect(choices.locator('input[value="tech-foot"]')).toBeVisible();
    const note=choices.locator('.booking-date-technician-benefit-note');
    await expect(page.locator('#bookingDateLegacyBenefitNote')).toBeHidden();
    if(mode==='none'||mode==='unconfigured') await expect(note).toHaveCount(0);
    else {
      const activity=choices.locator('[data-date-staff-group="activity"]');
      await expect(activity.getByRole('heading',{name:'活動專屬技師',exact:true})).toBeVisible();
      await expect(activity.locator('.booking-date-technician-benefit-note')).toHaveText(all?'須預約活動專屬技師，才可使用活動優惠、票券及集點權益。':'須預約活動專屬技師，才可使用集點權益。');
      for (const colorScheme of ['light','dark']) {
        await page.emulateMedia({colorScheme});
        await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
        await expect(note).toBeVisible();
        expect(await note.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      }
    }
    if(optional&&all){
      const other=choices.locator('input[value="tech-all"]');
      await other.check();
      await expect(other).toBeChecked();
      // The unconfigured fixture's selected ordinary technician works only
      // on secondOpen. Assert the filter excludes open before opening the day.
      const selectedDay=mode==='unconfigured'?h.secondOpen:h.open;
      if(mode==='unconfigured') await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toHaveCount(0);
      await expect(page.locator('#calendarGrid [data-date="'+selectedDay+'"]')).toBeVisible();
      await page.locator('#calendarGrid [data-date="'+selectedDay+'"]').click();
      await page.locator('#startDayBookingButton').click();
      const first=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
      await expect(first).toBeEnabled();
      await first.selectOption('tech-all');
      await expect(first).toHaveValue('tech-all');
    }
    expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toHaveLength(0);
  }finally{h.hold.release();}
});

test('AC505-HINT: missing and refreshed merchant grants never show unauthorized benefit copy',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true,optionalPrimary:true,pointsPreview:true,benefitGrant:true,activityPreview:true,holdBusinessContext:true});
 const choices=page.locator('#bookingDateTechnicianChoices');
 const note=choices.locator('.booking-date-technician-benefit-note');
 try{
   await h.contextRequested.wait;
   await expect(page.locator('#loadingView')).toBeVisible();
   await expect(note).toHaveCount(0);
   h.contextHold.release();
   h.hold.release();
   await expect(note).toHaveText('須預約活動專屬技師，才可使用活動優惠、票券及集點權益。');
   const other=choices.locator('input[value="tech-all"]');
   await other.check();
   await other.focus();
   await other.evaluate(el=>{el.dataset.hintFixtureIdentity='original';});
   const refresh=async features=>{
     h.setFeatureGrants(features);
     await page.evaluate(cfg=>window.BusinessContext.refresh(cfg),config);
   };
   await refresh({points:true,events:false,calendar:undefined});
   await expect(note).toHaveText('須預約活動專屬技師，才可使用集點權益。');
   await expect(other).toBeChecked();
   await expect(other).toBeFocused();
   await expect(other).toHaveAttribute('data-hint-fixture-identity','original');
   await refresh({points:undefined,events:false,calendar:undefined});
   await expect(note).toHaveCount(0);
   await expect(other).toBeChecked();
   await refresh({points:true,events:true,calendar:true});
   await expect(note).toHaveText('須預約活動專屬技師，才可使用活動優惠、票券及集點權益。');
   await expect(other).toBeChecked();
   await expect(other).toHaveAttribute('data-hint-fixture-identity','original');
 }finally{h.contextHold.release();h.hold.release();}
});

for(const [width,optional,granted] of [[320,false,true],[1280,true,true],[390,false,false]]) test('AC505-HINT legacy scalar '+width+' '+optional+' '+granted,async({page})=>{
 await page.setViewportSize({width,height:844});
 const h=await fixture(page,{technicianFilter:true,primaryDateStaffFilter:true,optionalPrimary:optional,pointsPreview:granted,benefitGrant:granted,activityPreview:granted});
 try{
  h.hold.release();
  const filter=page.locator('#bookingDateTechnicianFilter');
  const choices=filter.locator('#bookingDateTechnicianChoices');
  const note=filter.locator('#bookingDateLegacyBenefitNote');
  const primary=choices.locator('input[value="tech-foot"]');
  await expect(primary).toBeVisible();
  await expect(choices.locator('[data-date-staff-group="activity"]')).toHaveCount(0);
  await expect(primary.locator('..')).toContainText('活動專屬技師');
  if(optional){await expect(primary).toBeEnabled();await expect(primary).not.toBeChecked();}
  else{await expect(primary).toBeDisabled();await expect(primary).toBeChecked();}
  if(granted){
    await expect(note).toHaveText('須預約活動專屬技師，才可使用活動優惠、票券及集點權益。');
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({colorScheme});
      await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
      await expect(note).toBeVisible();
      expect(await note.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    }
  }else await expect(note).toBeHidden();
  if(optional){
   const other=choices.locator('input[value="tech-body"]');
   await other.check();
   await expect(other).toBeChecked();
   await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
   await page.locator('#startDayBookingButton').click();
   const first=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
   await expect(first).toBeEnabled();
   await first.selectOption('tech-body');
   await expect(first).toHaveValue('tech-body');
  }
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toHaveLength(0);
 }finally{h.hold.release();}
});

test('AC448-POINT-06 real mobile item badges and separately positioned preview follow actual designated technician',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,pointsPreview:true});
 try{
  h.hold.release();
  await expect(page.locator('#bookingView')).toBeVisible();
  await page.locator(`#calendarGrid [data-date="${h.open}"]`).click();
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await first.locator('.participant-technician-field select').selectOption('tech-foot');
  await page.locator('#servicePicker .service-category-trigger').first().click();
  const choice=page.locator('#servicePicker .service-choice:visible').filter({hasText:'腳底服務'});
  await expect(choice.locator('.booking-item-reward')).toHaveText('腳底集點卡 +1 點');
  await choice.getByRole('button',{name:'增加 腳底服務'}).click();
  await expect(page.locator('#selectedServiceList .booking-item-reward')).toHaveText('腳底集點卡 +1 點');
  const summary=page.locator('#bookingRewardSummary');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('本人');
  await expect(summary.locator('.booking-item-reward')).toHaveText('腳底集點卡 +1 點');
  expect(await page.locator('#selectionSummary').evaluate(e=>e.nextElementSibling.id)).toBe('bookingRewardSummary');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await first.locator('.participant-technician-field select').selectOption('tech-all');
  await expect(page.locator('#selectedServiceList .booking-item-reward')).toHaveCount(0);
  await expect(summary).toBeHidden();
  expect(h.calls).not.toContain('user.booking.benefits');
 }finally{h.hold.release();}
});

test('AC448-FRIEND-UI-02 real mobile stream keeps first slots usable, shows grouped owner reply only in final scoped metadata',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,activityPreview:true});
 try{
  h.hold.release();await expect(page.locator('#bookingView')).toBeVisible();
  await page.locator(`#calendarGrid [data-date="${h.open}"]`).click();
  await page.locator('#startDayBookingButton').click();
  const tech=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
  await tech.selectOption('tech-foot');
  await page.locator('#servicePicker .service-category-trigger').first().click();
  await page.getByRole('button',{name:'增加 腳底服務'}).click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBeGreaterThanOrEqual(1);
  await page.evaluate(date=>fixtureSlotStreams.at(-1).push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]}),h.open);
  const first=page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true});
  await expect(first).toBeVisible();
  await expect(page.locator('#bookingRewardSummary')).toBeHidden();
  await first.click();await expect(first).toHaveAttribute('aria-pressed','true');
  // AC448-BOTH-UI: the server groups names by tier and minutes without disclosing a friend's tier.
  // Two distinct tiers can yield the same number of minutes. Do not merge their separate rows.
  await page.evaluate(()=>fixtureSlotStreams.at(-1).finish({totalDurationMinutes:40,ownerRewardPreview:{
    friendRewards:[
      {minutes:3,names:['合成甲','合成乙']},{minutes:3,names:['合成丁']},{minutes:6,names:['合成丙']},
      {minutes:0,names:['未啟用']},{minutes:5,names:['']},
    ],
    activityMinutes:12,activityPoints:[{pointCardTitle:'腳底卡',points:2}],
  }}));
  const summary=page.locator('#bookingRewardSummary');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('回饋好友時數');
  await expect(summary).toContainText('會員活動服務時數 +12 分鐘');
  await expect(summary).toContainText('會員活動額外獎勵：腳底卡 +2 點');
  await expect(summary).toContainText('每人 +3 分鐘');
  await expect(summary).toContainText('（合成甲、合成乙）');
  await expect(summary).toContainText('每人 +6 分鐘');
  await expect(summary).toContainText('（合成丙）');
  const friends=summary.locator('.booking-reward-friends').filter({hasText:'回饋好友時數'});
  await expect(friends.locator('strong')).toHaveText(['每人 +3 分鐘','每人 +3 分鐘','每人 +6 分鐘']);
  await expect(friends.locator('span')).toHaveText(['（合成甲、合成乙）','（合成丁）','（合成丙）']);
  await expect(summary).not.toContainText(/未啟用|好友同行加贈時數|\+0 分鐘/);
  await expect(summary).toContainText('依完成服務當時資格發放');
  expect(await page.evaluate(()=>JSON.stringify(fixtureSlotStreams.map(f=>f.input)))).not.toMatch(/friendMemberId|friendRewards|合成甲/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await tech.selectOption('tech-all');
  await expect(summary).toBeHidden();
 }finally{h.hold.release();}
});

test('AC448-POINT-07 the second designated technician earns the same item points in the keyboard picker, selection and summary',async({page})=>{
 await page.setViewportSize({width:320,height:780});
 const h=await fixture(page,{slotStreaming:true,pointsPreview:true,multiPrimaryDateStaff:true});
 try{
  h.hold.release();
  const second=page.locator('#bookingDateTechnicianChoices input[value="tech-body"]');
  await expect(second).toBeEnabled();
  await second.focus();await page.keyboard.press('Space');
  await expect(second).toBeChecked();
  await page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]').click();
  await page.locator('#startDayBookingButton').click();
  const tech=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');
  // The date filter alone cannot designate the actual service provider.
  await expect(tech).toHaveValue('');
  await expect(page.locator('#servicePicker .booking-item-reward')).toHaveCount(0);
  await tech.focus();await page.keyboard.press('ArrowDown');
  await expect(tech).toHaveValue('tech-body');
  const picker=page.locator('#servicePicker');
  const trigger=picker.getByRole('button',{name:/身體/});
  await trigger.focus();await page.keyboard.press('Enter');
  const label='身體服務專屬集點卡（合成長名稱） +2 點';
  await expect(picker.locator('.booking-item-reward:visible')).toHaveText(label);
  await expect(picker.locator('.service-type-reward')).toHaveCount(0);
  const add=picker.getByRole('button',{name:'增加 指壓服務'});
  await add.focus();await page.keyboard.press('Space');
  const selected=page.locator('#selectedServiceList .booking-item-reward');
  const total=page.locator('#bookingRewardSummary .booking-item-reward');
  for(const badge of [selected,total])await expect(badge).toHaveText(label);
  for(const colorScheme of ['light','dark']){
   await page.emulateMedia({colorScheme});
   await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
   for(const badge of [selected,total]){
    await expect(badge).toBeVisible();
    expect(await badge.evaluate(el=>{
     const box=el.getBoundingClientRect();
     return box.left>=0&&box.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1;
    })).toBe(true);
   }
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(h.calls).not.toContain('user.booking.benefits');
  expect(h.calls).not.toContain('user.booking.group.create');
  expect(h.requests.filter(r=>r.action==='user.booking.bootstrap'&&r.view!=='day-history')).toHaveLength(1);
 }finally{h.hold.release();}
});

for(const group of [false,true])test('R3 native original booking '+(group?'group and benefit':'single and normal return')+' uses mandatory controls without writing',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,benefitGrant:true,nativePractice:true});
 const writes=()=>h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action));
 try{
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect(page.locator('#calendarGrid')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await expect(page.locator('#nativeBookingPracticeNotice')).toContainText('不會建立真實預約');
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#appointmentPanel')).toBeVisible();
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  if(group)await first.locator('.participant-technician-field select').selectOption('tech-foot');
  await first.locator('#servicePicker .service-category-trigger').first().click();
  await first.getByRole('button',{name:'增加 腳底服務'}).click();
  await page.evaluate(()=>{window.qaStalePracticeCategory=document.querySelector('#servicePicker .service-category-trigger');});
  await first.locator('[data-participant-note="0"]').fill('只在教學畫面顯示的測試備註');
  if(group){
   await page.getByRole('button',{name:'增加第二位預約人'}).click();
   const second=page.locator('.participant-card[data-participant-index="1"]');
   await expect(second.locator('.participant-gender-field select')).toHaveValue('');
   await expect(page.locator('[data-booking-practice-step]')).toContainText('性別');
   await expect(second.locator('.participant-technician-field select')).toBeDisabled();
   await expect(page.locator('#submitBookingButton')).toBeDisabled();
   await second.locator('.participant-gender-field select').selectOption('female');
   await expect(page.locator('[data-booking-practice-step]')).toContainText(/技師|服務/);
   await second.locator('.participant-technician-field select').selectOption('tech-body');
   await second.locator('.service-picker-fieldset .service-category-trigger').first().click();
   await second.getByRole('button',{name:'增加 指壓服務'}).click();
  }
  await expect.poll(()=>page.evaluate(group=>fixtureSlotStreams.some(f=>f.input.participants?.length===(group?2:1)&&!f.aborted()),group)).toBe(true);
  await page.evaluate(({date,group})=>{
   const stream=fixtureSlotStreams.filter(f=>f.input.participants?.length===(group?2:1)&&!f.aborted()).at(-1);
   stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});
   stream.finish({totalDurationMinutes:40});
  },{date:h.open,group});
  expect(await page.evaluate(()=>JSON.stringify(fixtureSlotStreams.map(f=>f.input)))).not.toContain('只在教學畫面');
  await page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true}).click();
  if(group){
   await expect(page.locator('#bookingBenefits')).toBeVisible();
   await expect(page.locator('[data-booking-practice-step]')).toContainText('適用優惠');
  }
  await page.locator('#submitBookingButton').click();
  await expect(page.locator('#bookingConfirmModal')).toBeVisible();
  await expect(page.locator('#bookingConfirmSummary')).toContainText('只在教學畫面顯示的測試備註');
  await page.locator('#confirmBookingButton').click();
  await expect(page.locator('#bookingConfirmMessage')).toContainText('模擬預約送出完成');
  expect(writes()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
  await expect(page.locator('#appointmentPanel')).toBeHidden();
  await expect(page.locator('#bookingDate')).toHaveValue('');
  expect(writes()).toEqual([]);
  if(!group){
   await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
   await page.locator('#startDayBookingButton').click();
   await expect(page.locator('[data-participant-note="0"]')).toHaveValue('');
   await expect(page.locator('#servicePicker .service-category-trigger').first()).toHaveAttribute('aria-expanded','false');
   expect(await page.evaluate(()=>{const old=window.qaStalePracticeCategory;if(!old||old.isConnected)return false;old.click();return true;})).toBe(true);
   // Re-render via the original category-independent technician selector to expose any stale Map write.
   const tech=page.locator('.participant-card[data-participant-index="0"] .participant-technician-field select');await tech.selectOption('tech-foot');await tech.selectOption('');
   await expect(page.locator('#servicePicker .service-category-trigger').first()).toHaveAttribute('aria-expanded','false');
   const streamsBefore=await page.evaluate(()=>fixtureSlotStreams.length);
   await page.locator('#servicePicker .service-category-trigger').first().click();
   await page.getByRole('button',{name:'增加 腳底服務'}).click();
   await expect.poll(()=>page.evaluate(before=>fixtureSlotStreams.slice(before).some(f=>!f.aborted()),streamsBefore)).toBe(true);
   await page.evaluate(({date,before})=>{const stream=fixtureSlotStreams.slice(before).filter(f=>!f.aborted()).at(-1);stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});stream.finish({totalDurationMinutes:40});},{date:h.open,before:streamsBefore});
   await page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true}).click();
   expect(await page.evaluate(()=>NativeBookingPractice.start(()=>true))).toBe(false);
   await page.locator('#submitBookingButton').click();
   await page.locator('#confirmBookingButton').click();
   await expect.poll(()=>writes().length).toBe(1);
  }
 }finally{h.hold.release();}
});

for(const operation of ['cancel','edit','edit-expired','edit-valid','edit-slot-reload','edit-slot-restored','edit-slot-changed','edit-slot-expired','edit-draft-changed','edit-exit'])test('R3 original booking history '+operation+' is simulated without mutating the reservation',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const practiceTicket=operation.startsWith('edit-')?{remaining:1,requested:gate()}:null;
 // Simulate an already queued slot callback independently of a covered click.
 if(operation==='edit-slot-changed')await page.addInitScript(()=>{
  const listen=HTMLButtonElement.prototype.addEventListener;
  HTMLButtonElement.prototype.addEventListener=function(type,listener,...options){
   if(type==='click'&&this.matches('.slot-button')&&this.textContent.startsWith('13:00')){
    window.fixtureDeferredSlotChange=()=>listener.call(this);
    HTMLButtonElement.prototype.addEventListener=listen;
   }
   return listen.call(this,type,listener,...options);
  };
 });
 const h=await fixture(page,{nativePractice:true,nativeHistory:true,lazyHistory:true,slotStreaming:true,optionalPrimary:true,benefitGrant:true,practiceTicket});
 const writes=()=>h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|member\.request/.test(x.action));
 try{
  h.hold.release();h.historyHold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  const row=page.locator('#bookingDayModal [data-booking-id="old-day"]');
  await expect(row).toBeVisible();
  await expect(page.locator('[data-booking-practice-step]')).toContainText('新增、修改或取消');
  const action=row.getByRole('button',{name:operation==='cancel'?'取消預約':'修改預約',exact:true});
  await expect(action).toBeEnabled();
  await action.evaluate(node=>window.qaOldPracticeHistoryAction=node);
  if(operation==='cancel'){
   page.once('dialog',dialog=>dialog.dismiss());await action.click();await expect(row).toBeVisible();expect(writes()).toEqual([]);
   page.once('dialog',async dialog=>{expect(dialog.message()).toContain('不會取消真實預約');await dialog.accept();});await action.click();
   await expect(row).toHaveCount(0);await expect(page.locator('#bookingManagementStatus')).toContainText('模擬取消預約完成');
   await expect(page.locator('[data-booking-practice-step]')).toContainText('已模擬取消');
  }else{
   await action.click();await expect(page.locator('#appointmentPanel')).toBeVisible();
   await expect(page.locator('#appointmentModalTitle')).toHaveText('修改預約');
   await expect(page.locator('[data-participant-note="0"]')).toHaveValue('原本的備註');
   await page.locator('[data-participant-note="0"]').fill('只改教學備註');
   await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.some(f=>!f.aborted()))).toBe(true);
   await page.evaluate(date=>{const stream=fixtureSlotStreams.filter(f=>!f.aborted()).at(-1);stream.push({type:'batch',slots:[{startTime:'13:00',endTime:'13:40',startAt:date+'T13:00',endAt:date+'T13:40',available:true},{startTime:'14:00',endTime:'14:40',startAt:date+'T14:00',endAt:date+'T14:40',available:true}]});stream.finish({totalDurationMinutes:40});},h.open);
   await page.locator('#slotGrid').getByRole('button',{name:'14:00', exact:true}).click();
   await expect(page.locator('#slotGrid .selected')).toHaveText('14:00');
   await expect(page.locator('#bookingBenefits')).toBeVisible();
   const review=page.locator('#submitBookingButton'),use=page.locator('#confirmBookingButton');
   const clear=page.locator('#clearBookingBenefitsButton'),result=page.locator('#bookingConfirmMessage');
   if(practiceTicket){
    const ticket=page.locator('[data-booking-benefit-id="EC-TEST"]');
    await page.locator('#bookingBenefitsList').getByText('合成活動券',{exact:true}).click();await expect(ticket).toBeChecked();
    await review.click();
    await expect(page.locator('#bookingConfirmSummary')).toContainText('合成活動券');
    await expect(use).toBeEnabled();
    practiceTicket.pending=gate();
    await use.click();
    await practiceTicket.requested.wait;
    await expect(use).toBeDisabled();await expect(clear).toBeDisabled();
    if(operation==='edit-expired'){
     practiceTicket.remaining=0;
     await page.evaluate(()=>window.BookingBenefits.syncNow());
     await expect(page.locator('#bookingBenefitsStatus')).toContainText('已取消勾選');
     await expect(use).toBeDisabled();
    }
    if(operation==='edit-slot-reload'||operation==='edit-slot-restored'){
     const before=await page.evaluate(()=>fixtureSlotStreams.length);
     await page.evaluate(()=>{window.qaRefresh=MemberClientQaHooks.refresh();});
     await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.length)).toBeGreaterThan(before);
     await expect(page.locator('#slotGrid .selected')).toHaveCount(0);
     if(operation==='edit-slot-restored'){
      await page.evaluate(date=>{const stream=fixtureSlotStreams.at(-1);stream.push({type:'batch',slots:[{startTime:'14:00',endTime:'14:40',startAt:date+'T14:00',endAt:date+'T14:40',available:true}]});stream.finish({totalDurationMinutes:40});return window.qaRefresh;},h.open);
      await expect(page.locator('#slotGrid .selected')).toHaveText('14:00');
     }
    }
    if(operation==='edit-slot-changed'){
     await page.locator('#slotGrid .slot-button').first().evaluate(button=>button.click());
     await expect(page.locator('#slotGrid .selected')).toHaveText('14:00');
     await expect(page.locator('#slotGrid .selected')).toHaveAttribute('data-confirm-time','14:00–14:40');
     await page.evaluate(()=>fixtureDeferredSlotChange());
    }
    if(operation==='edit-slot-expired')practiceTicket.serverNow=h.open+'T14:00:00+08:00';
    if(operation==='edit-exit'){
     const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.request().postDataJSON()?.view==='day-history');
     await page.keyboard.press('Escape');
     await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
     practiceTicket.pending.release();
     await (await response).finished();
     await expect(page.locator('#bookingBenefits')).toBeHidden();
     await expect(result).not.toContainText('模擬修改預約完成');
     expect(writes()).toEqual([]);
     return;
    }
    const note=page.locator('[data-participant-note="0"]');
    if(operation==='edit-draft-changed'){
     await note.evaluate(el=>{el.value='新版草稿';el.dispatchEvent(new Event('input',{bubbles:true}));});
     expect(await page.evaluate(()=>BookingGroupUI.notesSnapshot()[0])).toBe('只改教學備註');
     // A restored draft may still arrive during the review without user input.
     await page.evaluate(()=>BookingGroupUI.restorePracticeDraft({participantNotes:['新版草稿']},true));
    }
    practiceTicket.pending.release();
    if(operation==='edit-draft-changed'){
     await expect(result).toContainText('預約內容已變更');
     await expect(note).toHaveValue('新版草稿');
     expect(writes()).toEqual([]);
     return;
    }
    if(operation.startsWith('edit-slot-')){
     await expect(result).toContainText('重新選擇時間');
     await expect(result).not.toContainText('模擬修改預約完成');
     await expect(note).toHaveValue('只改教學備註');
     if(operation==='edit-slot-changed'){
      await expect(page.locator('#slotGrid .selected')).toHaveText('13:00');
      await expect(page.locator('#slotGrid .selected')).toHaveAttribute('data-confirm-time','13:00–13:40');
      await page.locator('#closeBookingConfirmButton').click();
      await page.locator('[data-booking-practice-path="time"]').click();
      await page.locator('#slotGrid .slot-button').first().click();
      await review.click();await use.click();
      await expect(result).toContainText('模擬修改預約完成');
     }
     expect(writes()).toEqual([]);
     return;
    }
    if(operation==='edit-expired'){
     await expect(result).toContainText('優惠已變更');
     await expect(result).not.toContainText('模擬修改預約完成');
     expect(writes()).toEqual([]);
     await page.locator('#cancelBookingConfirmButton').click();
     await expect(clear).toBeHidden();
     await review.click();
     await use.click();
    }
   }else {await review.click();await use.click();}
   await expect(result).toContainText('模擬修改預約完成');
   if(operation==='edit-valid'){
    practiceTicket.remaining=0;
    await page.evaluate(()=>window.BookingBenefits.syncNow());
    await expect(page.locator('#bookingBenefitsStatus')).toContainText('已取消勾選');
    await expect(use).toBeDisabled();await expect(clear).toBeDisabled();
    await expect(result).toContainText('模擬修改預約完成');
   }
  }
  expect(writes()).toEqual([]);await page.keyboard.press('Escape');
  await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();await expect(row).toBeVisible();
  await expect(row).toContainText('13:00');
  expect(await page.evaluate(()=>{const old=window.qaOldPracticeHistoryAction;if(!old||old.isConnected)return false;old.click();return true;})).toBe(true);
  await expect(page.locator('#appointmentPanel')).toBeHidden();await expect(row).toBeVisible();expect(writes()).toEqual([]);
 }finally{practiceTicket?.pending?.release();h.hold.release();h.historyHold.release();}
});

for(const required of [false,true])test('R3 native snapshot '+(required?'mandatory location':'optional location')+' practices original controls without real camera, GPS or submission',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{nativePractice:true,nativeSnapshot:{required},snapshotGrant:true,benefitGrant:true,optionalPrimary:true});
 const writes=()=>h.requests.filter(x=>/user\.booking\.receipt\.(?:prepare|finalize|cancel)|user\.booking\.(?:group\.)?(?:create|update|cancel)/.test(x.action));
 let chooser=0;page.on('filechooser',()=>chooser++);
 try{
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('[data-booking-practice-path="snapshot"]').click();
  await page.locator('#bookingAccessibleToggle').click();
  await expect(page.locator('#bookingAccessiblePanel')).toBeVisible();
  const upload=page.locator('#bookingAccessibleUpload');
  if(required){
   await expect(page.locator('#bookingSnapshotLocationStatus')).toContainText('不會讀取實際位置');
   await expect(upload).toBeDisabled();await page.locator('#bookingSnapshotLocationRetry').click();
   await expect(page.locator('#bookingSnapshotLocationStatus')).toContainText('模擬定位已完成');
  }else await expect(page.locator('#bookingSnapshotLocationStatus')).toContainText('未要求快照定位');
  await expect(upload).toBeEnabled();
  if(!required){
   const cancel=page.locator('#bookingAccessibleStatus').getByRole('button',{name:'撤回登記'});
   await expect(cancel).toBeVisible();page.once('dialog',dialog=>dialog.accept());await cancel.click();
   await expect(page.locator('#bookingAccessibleStatus')).toContainText('模擬撤回收據登記完成');
   expect(writes()).toEqual([]);
  }
  await upload.click();
  const modal=page.locator('#bookingReceiptModal'),capture=page.locator('#bookingReceiptCapture'),submit=page.locator('#bookingReceiptSubmit');
  await expect(modal).toBeVisible();await expect(submit).toBeDisabled();
  await expect(modal.locator('[data-snapshot-id="fixture-snapshot-points"]')).toBeEnabled();
  await modal.locator('[data-snapshot-id="fixture-snapshot-points"]').check();
  await expect(modal.locator('[data-snapshot-id="fixture-location-ticket"]')).toBeDisabled();
  if(required)await capture.click();else await page.locator('#bookingReceiptFile').evaluate(input=>input.click());
  await expect(page.locator('#bookingReceiptPreviewWrap')).toBeVisible();
  await expect(page.locator('#bookingReceiptFileMeta')).toContainText('教學範例收據.png');
  await expect(submit).toBeEnabled();
  await page.locator('#bookingReceiptRetake').click();await expect(submit).toBeDisabled();await capture.click();
  await expect(submit).toBeEnabled();
  await submit.click();await expect(page.locator('#bookingReceiptMessage')).toContainText('模擬送出審核完成');
  expect(writes()).toEqual([]);expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});expect(chooser).toBe(0);expect(h.sdkRequests).toEqual([]);
  expect(h.requests.filter(x=>x.action==='user.booking.receipt.options').every(x=>x.location===null||x.location===undefined)).toBe(true);
  await page.keyboard.press('Escape');await expect(modal).toBeHidden();await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
  await expect(page.locator('#bookingReceiptPreview')).not.toHaveAttribute('src',/.+/);
  // Stale hidden capture can never invoke real camera after practice exit.
  await capture.evaluate(button=>button.click());expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});expect(writes()).toEqual([]);
 }finally{h.hold.release();h.snapshotHold.release();}
});

test('R3 cancellation result never replaces a different day guide and alternate actions stay available',async({page})=>{
 await page.setViewportSize({width:375,height:667});
 const h=await fixture(page,{nativePractice:true,nativeHistory:true,lazyHistory:true,optionalPrimary:true});
 const guide=page.locator('[data-booking-practice-step]'),current=page.locator('[data-booking-practice-target]');
 try{
  h.hold.release();h.historyHold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  const row=page.locator('#bookingDayModal [data-booking-id="old-day"]');
  await expect(row).toBeVisible();await expect(guide).toContainText('新增、修改或取消');
  await expect(current).toHaveCount(1);
  await expect(current).not.toHaveAttribute('id','startDayBookingButton');
  await expect(row.getByRole('button',{name:'修改預約',exact:true})).toBeInViewport();
  const cancel=row.getByRole('button',{name:'取消預約',exact:true});await expect(cancel).toBeInViewport();
  page.once('dialog',dialog=>dialog.accept());await cancel.click();
  await expect(guide).toContainText('已模擬取消');await expect(current).toHaveAttribute('id','bookingManagementStatus');
  await page.locator('#closeBookingDayButton').click();await expect(guide).toContainText('選擇日期');
  await page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]').click();
  await expect(guide).toContainText('新增、修改或取消');await expect(guide).toBeInViewport();
  await expect(current).not.toHaveAttribute('id','bookingManagementStatus');await expect(current).toBeInViewport();
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|member\.request/.test(x.action))).toEqual([]);
 }finally{h.hold.release();h.historyHold.release();}
});

test('R3 receipt guide advances from capture to enabled submit and visible completion without writes',async({page})=>{
 await page.setViewportSize({width:375,height:667});
 const h=await fixture(page,{nativePractice:true,nativeSnapshot:{required:false,linked:true},nativeHistory:true,lazyHistory:true,optionalPrimary:true,snapshotGrant:true});
 const guide=page.locator('[data-booking-practice-step]'),current=page.locator('[data-booking-practice-target]');
 try{
  h.hold.release();h.historyHold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await page.locator('#bookingDayModal [data-booking-id="old-day"]').getByRole('button',{name:'拍攝收據送出審核',exact:true}).click();
  const capture=page.locator('#bookingReceiptCapture'),submit=page.locator('#bookingReceiptSubmit');
  await expect(capture).toBeEnabled();await expect(current).toHaveAttribute('id','bookingReceiptCapture');await expect(guide).toContainText('拍攝');
  await capture.click();await expect(submit).toBeEnabled();
  await expect(current).toHaveAttribute('id','bookingReceiptSubmit');await expect(guide).toContainText('核對收據');
  await expect(guide).toBeInViewport();await expect(submit).toBeInViewport();
  await page.locator('#bookingReceiptRetake').click();await expect(submit).toBeDisabled();
  await expect(current).toHaveAttribute('id','bookingReceiptCapture');await capture.click();await expect(submit).toBeEnabled();
  await submit.click();await expect(submit).toBeDisabled();
  await expect(guide).toContainText('教學完成');await expect(current).toHaveAttribute('id','bookingReceiptMessage');
  await expect(guide).toBeInViewport();await expect(current).toBeInViewport();
  expect(h.requests.filter(x=>/user\.booking\.receipt\.(?:prepare|finalize|cancel)|user\.booking\.(?:group\.)?(?:create|update|cancel)/.test(x.action))).toEqual([]);
  expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});
 }finally{h.hold.release();h.historyHold.release();}
});

test('R3 confirmed booking linked receipt uses the original history camera control only in simulation',async({page})=>{
 const h=await fixture(page,{nativePractice:true,nativeSnapshot:{required:false,linked:true},nativeHistory:true,lazyHistory:true,optionalPrimary:true,snapshotGrant:true});
 const writes=()=>h.requests.filter(x=>/user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action));
 try{
  h.hold.release();h.historyHold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  const card=page.locator('#bookingDayModal [data-booking-id="old-day"]');
  const receipt=card.getByRole('button',{name:'拍攝收據送出審核',exact:true});
  await expect(receipt).toBeVisible();await receipt.evaluate(node=>window.qaOldLinkedReceipt=node);
  await receipt.click();const modal=page.locator('#bookingReceiptModal');
  await expect(modal).toBeVisible();await expect(page.locator('#snapshotTicketFields')).toBeHidden();
  await expect(page.locator('#bookingReceiptSubmit')).toBeDisabled();await page.locator('#bookingReceiptCapture').click();
  await expect(page.locator('#bookingReceiptFileMeta')).toContainText('教學範例收據.png');
  await page.locator('#bookingReceiptSubmit').click();await expect(page.locator('#bookingReceiptMessage')).toContainText('模擬送出審核完成');
  expect(writes()).toEqual([]);expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});
  await page.keyboard.press('Escape');await expect(modal).toBeHidden();
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();await expect(receipt).toBeVisible();
  expect(await page.evaluate(()=>{const old=window.qaOldLinkedReceipt;if(!old||old.isConnected)return false;old.click();return true;})).toBe(true);
  await expect(modal).toBeHidden();expect(writes()).toEqual([]);expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});
 }finally{h.hold.release();h.historyHold.release();}
});

test('R3 booking genuine 使用教學入口 uses original controls, blocks direct write and restores real mode',async({page})=>{
 await page.setViewportSize({width:1280,height:844});
 const h=await fixture(page,{optionalPrimary:true,slotStreaming:true});
 try{
  h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  const launcher=page.locator('#openMemberTour');
  await launcher.click();
  await expect(page.locator('#nativeBookingPracticeNotice')).toBeVisible();
  await expect(page.locator('[data-booking-practice-step]')).toContainText('第1步：選擇日期');
  await expect(page.locator('#memberPractice')).toBeHidden();
  const shell=page.locator('.app-shell');await expect(shell).toBeVisible();await expect(shell).toHaveJSProperty('inert',false);
  // Same authenticated synthetic session, genuine gateway: the practice fence must stop the request before it reaches the fixture.
  expect(await page.evaluate(async()=>{const session=BookingSystem.getSession();if(!session)throw Error('Missing synthetic member session');const results=[];for(const action of ['user.booking.group.create','user.booking.create']){try{await BookingSystem.request(session.config,'booking',session.idToken,action,{});results.push('unexpected request');}catch(error){results.push(error?.code);}}return results;})).toEqual(['PRACTICE_WRITE_DISABLED','PRACTICE_ONLY']);
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?create/.test(x.action))).toEqual([]);
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await expect(page.locator('[data-booking-practice-step]')).toContainText('新增、修改或取消');
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(first.locator('#servicePicker .service-category-trigger').first()).toBeHidden();
  await expect(page.locator('[data-booking-practice-step]')).toContainText('選擇服務');
  const service=first.getByRole('button',{name:'增加 腳底服務',exact:true});await expect(service).toBeVisible();await service.click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.some(f=>f.input.participants?.length===1&&!f.aborted()))).toBe(true);
  await page.evaluate(date=>{const stream=fixtureSlotStreams.filter(f=>f.input.participants?.length===1&&!f.aborted()).at(-1);stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});stream.finish({totalDurationMinutes:40});},h.open);
  await expect(page.locator('[data-booking-practice-step]')).toContainText('選擇時段');
  await page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true}).click();
  await expect(page.locator('[data-booking-practice-step]')).toContainText('提醒');
  await page.locator('#submitBookingButton').click();await expect(page.locator('[data-booking-practice-step]')).toContainText('核對');
  await page.locator('#confirmBookingButton').click();
  await expect(page.locator('#bookingConfirmMessage')).toContainText('模擬預約送出完成');
  await expect(page.locator('[data-booking-practice-step]')).toContainText('教學完成');
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toEqual([]);
  await page.keyboard.press('Escape');await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
  await expect(page.locator('#appointmentPanel')).toBeHidden();
  await expect(page.locator('[data-booking-practice-step]')).toHaveCount(0);
  await expect(launcher).toBeFocused();
 }finally{h.hold.release();}
});

test('R3 narrow booking tutorial highlights the current real controls and keeps guidance visible as each action completes',async({page})=>{
 await page.setViewportSize({width:375,height:667});
 const h=await fixture(page,{optionalPrimary:true,slotStreaming:true});
 try{
  h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  const launcher=page.locator('#openMemberTour');
  await launcher.click();
  const guide=page.locator('[data-booking-practice-step]');
  const current=page.locator('[data-booking-practice-target]');
  const step=async(selector,words)=>{
   await expect(guide).toContainText(words);
   await expect(guide).toBeInViewport();
   await expect(current).toHaveCount(1);
   await expect(page.locator(selector)).toHaveAttribute('data-booking-practice-target','true');
   await expect(current).toBeInViewport();
   await expect(current).toHaveCSS('outline-style','solid');
  };
  await step('#calendarGrid','選擇日期');
  await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
  await step('#startDayBookingButton','新增、修改或取消');
  await page.locator('#startDayBookingButton').click();
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await step('.participant-card[data-participant-index="0"] .service-picker-fieldset','選擇服務');
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  await step('.participant-card[data-participant-index="0"] .service-picker-fieldset','選擇服務');
  // AC961-R4: only the parent uses display:none. Tab must skip each concealed
  // child and a queued click must not start a service or issue a slot read.
  const triggers=first.locator('#servicePicker .service-category-trigger');
  const concealed=first.locator('#servicePicker .service-add-button').first();
  await expect(concealed).toBeHidden();
  await triggers.first().focus();await page.keyboard.press('Tab');
  const moved=await triggers.nth(1).evaluate(button=>document.activeElement===button);
  const ignored=await concealed.evaluate(button=>{
   let handled=false;
   button.addEventListener('click',()=>{handled=true;},{once:true});
   button.click();
   return !handled;
  });
  expect({moved,ignored}).toEqual({moved:true,ignored:true});
  expect(await page.evaluate(()=>fixtureSlotStreams.length)).toBe(0);
  await first.getByRole('button',{name:'腳底（1）',exact:true}).click();
  await step('.participant-card[data-participant-index="0"] [data-service-category-open="true"] .service-picker','增加');
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  await first.getByRole('button',{name:'增加 腳底服務',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.some(f=>f.input.participants?.length===1&&!f.aborted()))).toBe(true);
  await page.evaluate(date=>{const stream=fixtureSlotStreams.filter(f=>f.input.participants?.length===1&&!f.aborted()).at(-1);stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});stream.finish({totalDurationMinutes:40});},h.open);
  await step('#slotGrid','選擇時段');
  const slot = page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true});
  await expect(slot).toHaveAttribute('data-confirm-time','10:00–10:40');
  await slot.click();
  await step('#submitBookingButton','提醒');
  await page.locator('#submitBookingButton').click();
  await expect(page.locator('#bookingConfirmSummary .booking-confirm-time')).toContainText('10:00–10:40');
  await step('#confirmBookingButton','核對');
  await page.locator('#confirmBookingButton').click();
  await expect(guide).toContainText('教學完成');
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  await expect(current).toHaveCount(0);
  await expect(launcher).toBeFocused();
 }finally{h.hold.release();}
});

test('R3 genuine booking practice restores original opened monthly tier choice without submitting',async({page})=>{
 const h=await fixture(page,{nativeTierView:true,benefitGrant:true,optionalPrimary:true});
 try{
  h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  const widget=page.locator('[data-member-monthly-tier-widget]'),launch=page.locator('#openMemberTour');
  await widget.locator('summary').click();const general=widget.locator('button[data-tier-key="general"]'),silver=widget.locator('button[data-tier-key="silver"]');
  await expect(general).toHaveAttribute('aria-pressed','true');await silver.click();await expect(silver).toHaveAttribute('aria-pressed','true');
  await launch.click();await expect(page.locator('#nativeBookingPracticeNotice')).toBeVisible();
  await page.locator('[data-booking-practice-path="tier"]').click();
  await general.click();await expect(general).toHaveAttribute('aria-pressed','true');await widget.locator('summary').click();await expect(widget).toHaveJSProperty('open',false);
  await page.locator('#nativeBookingPracticeNotice').getByRole('button',{name:'結束教學'}).click();
  await expect(widget).toHaveJSProperty('open',true);await expect(silver).toHaveAttribute('aria-pressed','true');await expect(launch).toBeFocused();
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toEqual([]);
 }finally{h.hold.release();}
});

for(const [width,theme] of [[390,'light'],[390,'dark'],[1280,'light'],[1280,'dark']])
test('R3+AC447 native snapshot respects zero remaining ticket allowance while receipt-only practice stays available '+width+' '+theme,async({page})=>{
 await page.setViewportSize({width,height:844});
 await page.emulateMedia({colorScheme:theme});
 await page.addInitScript(theme=>document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=theme),theme);
 const h=await fixture(page,{nativeSnapshot:{required:false,dailyCaps:true},snapshotGrant:true,benefitGrant:true,optionalPrimary:true});
 const writes=()=>h.requests.filter(x=>/user\.booking\.receipt\.(?:prepare|finalize|cancel)|user\.booking\.(?:group\.)?(?:create|update|cancel)/.test(x.action));
 try{
  h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await page.locator('#openMemberTour').click();await expect(page.locator('#nativeBookingPracticeNotice')).toBeVisible();
  await page.locator('[data-booking-practice-path="snapshot"]').click();
  await page.locator('#bookingAccessibleToggle').click();await page.locator('#bookingAccessibleUpload').click();
  const modal=page.locator('#bookingReceiptModal');await expect(modal).toBeVisible();
  await expect(modal.locator('[data-snapshot-id="fixture-snapshot-points"]')).toBeDisabled();
  await expect(modal.locator('[data-snapshot-id="fixture-daily-event"]')).toBeDisabled();
  await expect(modal.locator('#snapshotTicketSelectionSummary')).toContainText('剩餘 0 張');
  await page.locator('#bookingReceiptCapture').click();await expect(page.locator('#bookingReceiptFileMeta')).toContainText('教學範例收據.png');
  // Recheck the last catalog at submit if a stale selection was restored
  // by the browser after a quota change. Neither type can bypass zero.
  for(const id of ['fixture-snapshot-points','fixture-daily-event']){
   const stale=modal.locator('[data-snapshot-id="'+id+'"]');
   await stale.evaluate(input=>{input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));});
   await page.locator('#bookingReceiptSubmit').click();
   await expect(page.locator('#bookingReceiptMessage')).toContainText('請重新確認目前可使用的票券');
   await expect(stale).not.toBeChecked();await expect(stale).toBeDisabled();
   expect(writes()).toEqual([]);
  }
  await page.locator('#bookingReceiptSubmit').click();await expect(page.locator('#bookingReceiptMessage')).toContainText('模擬送出審核完成');
  expect(writes()).toEqual([]);expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});expect(h.sdkRequests).toEqual([]);
  await page.keyboard.press('Escape');await expect(modal).toBeHidden();expect(writes()).toEqual([]);
 }finally{h.hold.release();h.snapshotHold.release();}
});

test('AC961-505: leaving practice after changing month restores the scoped multi-technician filter and eligible dates',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true,nativePractice:true,dateHorizon:true});
 const choices=page.locator('#bookingDateTechnicianChoices');
 const select=id=>choices.locator('input[value="'+id+'"]');
 const day=date=>page.locator('#calendarGrid [data-date="'+date+'"]');
 try{
  h.hold.release();
  await select('tech-all').check();
  await select('tech-body').check();
  await expect(day(h.open)).toHaveCount(0);
  await expect(day(h.secondOpen)).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('[data-booking-practice-path="filter"]').click();
  await page.locator('#bookingDateTechnicianClear').click();
  const nextRoster=page.waitForResponse(res=>{
   const r=res.request();
   if(r.method()!=='POST')return false;
   const input=r.postDataJSON();
   return input?.view==='technician-leave'&&input.month===h.nextMonth;
  });
  await page.locator('#nextMonthButton').click();
  await (await nextRoster).finished();
  await expect(page.locator('#nextMonthButton')).toBeHidden();
  await page.locator('#nativeBookingPracticeNotice button').click();
  await expect(select('tech-body')).toBeChecked();
  await expect(select('tech-all')).toBeChecked();
  await expect(day(h.secondOpen)).toBeVisible();
  await expect(day(h.open)).toHaveCount(0);
  expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toEqual([]);
 }finally{h.hold.release();h.snapshotHold.release();}
});

test('AC961-505: leaving practice respects a revised roster and reduced party size',async({page})=>{
 const h=await fixture(page,{technicianFilter:true,multiPrimaryDateStaff:true,nativePractice:true});
 const choices=page.locator('#bookingDateTechnicianChoices');
 try{
  h.hold.release();
  await choices.locator('input[value="tech-all"]').check();
  await choices.locator('input[value="tech-body"]').check();
  await expect.poll(()=>page.evaluate(()=>window.NativeBookingPractice?.start(()=>true))).toBe(true);
  await page.locator('[data-booking-practice-path="filter"]').click();
  await page.locator('#bookingDateTechnicianClear').click();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:settings-updated',{detail:{
   technicians:[{technicianId:'tech-body',name:'指壓技師',isActive:true},{technicianId:'tech-foot',name:'腳底技師',isActive:true}],
   settings:{maxPartySize:1,primaryTechnicianIds:['tech-foot','tech-body'],requirePrimaryTechnician:true}
  }})));
  await page.keyboard.press('Escape');
  await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
  await expect(choices.locator('input[value="tech-all"]')).toHaveCount(0);
  await expect(choices.locator('input[value="tech-body"]')).toBeChecked();
  await expect(page.locator('#bookingDateTechnicianLimit')).toContainText('已選 1 / 1 位');
  await expect(page.locator('#calendarGrid [data-date="'+h.secondOpen+'"]')).toBeVisible();
 }finally{h.hold.release();h.snapshotHold.release();}
});

for(const mode of ['single','multiple','optional'])test('AC961-505: original booking tutorial applies '+mode+' technician rules through the real slot request and simulated submit',async({page})=>{
 const multiple=mode==='multiple';
 await page.setViewportSize({width:mode==='optional'?1280:390,height:844});
 const h=await fixture(page,{slotStreaming:true,technicianFilter:true,multiPrimaryDateStaff:mode!=='single',optionalPrimary:mode==='optional'});
 const first=page.locator('.participant-card[data-participant-index="0"]');
 const technician=card=>card.locator('.participant-technician-field select');
 const owner=technician(first);
 const expected=multiple?['tech-body','tech-all']:mode==='single'?['tech-foot']:['tech-all'];
 const writes=()=>h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action));
 try{
  h.hold.release();
  await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await page.locator('#openMemberTour').click();
  await expect(page.locator('#nativeBookingPracticeNotice')).toBeVisible();
  await expect(page.locator('#memberPractice')).toBeHidden();
  if(multiple){
   await page.locator('[data-booking-practice-path="filter"]').click();
   const choices=page.locator('#bookingDateTechnicianChoices');
   await choices.locator('input[value="tech-all"]').check();
   await choices.locator('input[value="tech-body"]').check();
   await expect(page.locator('#calendarGrid [data-date="'+h.open+'"]')).toHaveCount(0);
   await page.locator('[data-booking-practice-path="dates"]').click();
  }
  const date=multiple?h.secondOpen:h.open;
  await page.locator('#calendarGrid [data-date="'+date+'"]').click();
  await page.locator('#startDayBookingButton').click();
  await expect(page.locator('#bookingOptionsLoading')).toBeHidden();
  await expect(page.locator('#submitBookingButton')).toBeDisabled();
  if(mode==='single'){
   await expect(owner).toBeDisabled();
   await expect(owner.locator('option[value="tech-all"]')).toHaveCount(0);
  }else{
   await expect(owner).toBeEnabled();
   if(multiple)await expect(owner.locator('option[value="tech-foot"],option[value="tech-all"]')).toHaveCount(0);
   await owner.selectOption(expected[0]);
  }
  await expect(owner).toHaveValue(expected[0]);
  if(mode!=='optional')await first.locator('#servicePicker .service-category-trigger').first().click();
  await first.getByRole('button',{name:multiple?'增加 指壓服務':'增加 腳底服務',exact:true}).click();
  if(multiple){
   await page.getByRole('button',{name:'增加第二位預約人'}).click();
   const second=page.locator('.participant-card[data-participant-index="1"]');
   await expect(technician(second)).toBeDisabled();
   await second.locator('.participant-gender-field select').selectOption('female');
   await expect(technician(second).locator('option[value="tech-body"]')).toHaveJSProperty('disabled',true);
   await technician(second).selectOption('tech-all');
   await second.locator('.service-picker-fieldset .service-category-trigger').filter({hasText:'腳底'}).first().click();
   await second.getByRole('button',{name:'第二位預約增加 腳底服務',exact:true}).click();
  }
  await expect.poll(()=>page.evaluate(count=>fixtureSlotStreams.filter(f=>!f.aborted()&&f.input.participants?.length===count).at(-1)?.input.participants.map(p=>p.technicianId),expected.length)).toEqual(expected);
  await page.evaluate(({date,count})=>{
   const stream=fixtureSlotStreams.filter(f=>!f.aborted()&&f.input.participants?.length===count).at(-1);
   stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});
   stream.finish({totalDurationMinutes:40});
  },{date,count:expected.length});
  await page.locator('#slotGrid').getByRole('button',{name:'10:00', exact:true}).click();
  await page.locator('#submitBookingButton').click();
  await page.locator('#confirmBookingButton').click();
  await expect(page.locator('#bookingConfirmMessage')).toContainText('模擬預約送出完成');
  await page.keyboard.press('Escape');
  await expect(page.locator('#nativeBookingPracticeNotice')).toHaveCount(0);
  await expect(page.locator('#bookingDate')).toHaveValue('');
  expect(writes()).toEqual([]);
 }finally{h.hold.release();h.snapshotHold.release();h.historyHold.release();}
});

for (const [edit,receipt] of [[true,false],[false,true],[false,false]]) {
 test(`AC429: actual booking actions respect independent edit=${edit}, receipt=${receipt} without disabling cancellation`,async({page})=>{
  await page.setViewportSize({width:375,height:667});
  const h=await fixture(page,{nativeSnapshot:{required:false,linked:true},nativeHistory:true,lazyHistory:true,optionalPrimary:true,
   snapshotGrant:true,memberOptions:{allowMemberBookingEdit:edit,bookingReceiptReviewEnabled:receipt}});
  try {
   const row=page.locator('#bookingDayModal [data-booking-id="old-day"]');
   const day=page.locator('#calendarGrid [data-date="'+h.open+'"]');
   // Day history may finish before the shop's editing and receipt policies.
   await expect(page.locator('#bookingDatePreviewStatus')).toBeVisible();
   await day.click();
   h.historyHold.release();
   await expect(row).toBeVisible();
   // Returning to the page can refresh ordinary receipt metadata ahead of settings.
   await page.evaluate(()=>window.BookingReceipts.refresh());
   await expect(row.getByRole('button',{name:'拍攝收據送出審核',exact:true})).toHaveCount(0);
   await expect(row.getByRole('button',{name:'修改預約',exact:true})).toHaveCount(0);
   const heading=page.locator('[aria-labelledby="myBookingsTitle"] .section-heading');
   await expect(heading).toHaveText('我的預約');
   await expect(page.getByText(/可用的修改、取消或收據操作/)).toHaveCount(0);
   if(!receipt)await page.locator('#closeBookingDayButton').click();
   h.hold.release();
   await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
   if(receipt){
    await expect(row.getByRole('button',{name:'拍攝收據送出審核',exact:true})).toBeVisible();
    await page.locator('#closeBookingDayButton').click();
   }
   await day.click();
   await expect(row.getByRole('button',{name:'取消預約',exact:true})).toBeVisible();
   await page.evaluate(()=>window.BookingReceipts.refresh());
   await expect(row.getByRole('button',{name:'修改預約',exact:true})).toHaveCount(edit?1:0);
   await expect(heading).toHaveText('我的預約');
   await expect(row.getByRole('button',{name:'現場修改',exact:true})).toHaveCount(0);
   const action=row.getByRole('button',{name:'拍攝收據送出審核',exact:true});
   await expect(action).toHaveCount(receipt?1:0);
   expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});
   if (receipt) {
    const stale=await action.elementHandle();
    await action.click();
    await expect(page.locator('#bookingReceiptModal')).toBeVisible();
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:settings-updated',
     {detail:{settings:{bookingReceiptReviewEnabled:false}}})));
    await expect(page.locator('#bookingReceiptModal')).toBeHidden();
    await expect(action).toHaveCount(0);
    await stale.evaluate(button=>button.click());
    await expect(page.locator('#bookingReceiptModal')).toBeHidden();
    // The initial authorized click opens the camera once. A stale button cannot reopen it.
    expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:1});
   }
  } finally {h.hold.release();h.historyHold.release();h.snapshotHold.release();}
 });
}

for(const [width,theme] of [[375,'dark'],[768,'light'],[1280,'dark']])test.describe('AC961-R4 booking '+width,()=>{
 test.use({viewport:{width,height:780},hasTouch:true,colorScheme:theme,
  ...(width<768?{isMobile:true,userAgent:'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Line/14.1.0'}:{})});
 test('only current native controls accept pointer, touch and keyboard',async({page})=>{
 await page.addInitScript(value=>document.addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=value),theme);
 const h=await fixture(page,{slotStreaming:true,optionalPrimary:true,nativeSnapshot:{required:false},snapshotGrant:true,
  benefitGrant:width===375,practiceTicket:width===375?{remaining:1}:null});
 const mask=page.locator('[data-practice-spotlight]');
 const guide=page.locator('[data-booking-practice-step]');
 const launch=page.locator('#openMemberTour'),toggle=page.locator('#bookingAccessibleToggle');
 const day=page.locator('#calendarGrid [data-date="'+h.open+'"]');
 const writes=()=>h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action));
 const inOpening=async(control,allowed)=>{
  await control.scrollIntoViewIfNeeded();
  await expect.poll(()=>control.evaluate(el=>{
   const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
   return [...document.querySelectorAll('[data-practice-hole="control"]')].some(hole=>{
    const edge=key=>Number(hole.getAttribute(key));
    return x>=edge('x')&&x<=edge('x')+edge('width')&&y>=edge('y')&&y<=edge('y')+edge('height');
   });
  })).toBe(allowed);
 };
 const blocked=async control=>{
  await inOpening(control,false);
  const rect=await control.boundingBox();
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  await page.mouse.click(x,y);
  await page.touchscreen.tap(x,y);
  await control.evaluate(el=>{el.focus();el.click();});
  await expect(control).not.toBeFocused();
 };
 try{
  h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
  await launch.click();await expect(guide).toContainText('選擇日期');
  await expect(toggle).toBeEnabled();
  await page.evaluate(()=>{
   window.fixtureOtherActions=[];
   for(const selector of ['#bookingAccessibleToggle','#submitBookingButton','#bookingForm','.participant-add-button','#bookingReminderLeadHours']){
    const element=document.querySelector(selector);
    for(const type of ['click','pointerdown','touchstart','submit','focus'])element?.addEventListener(type,()=>window.fixtureOtherActions.push([selector,type]));
   }
  });
  await blocked(toggle);
  expect(await page.evaluate(()=>window.fixtureOtherActions)).toEqual([]);
  await expect(page.locator('#bookingAccessiblePanel')).toBeHidden();
  await expect(mask).toBeVisible();
  await expect(mask.locator('[data-practice-shade]')).toHaveCSS('fill',/^rgba\(.+, 0\.[1-9]/);
  await expect(mask.locator('[data-practice-hole="control"]').first()).toBeAttached();
  await expect(mask.locator('[data-practice-hole="hint"]').first()).toBeAttached();
  await page.evaluate(()=>{
   document.querySelector('#submitBookingButton').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
   document.querySelector('#bookingForm').requestSubmit();
   document.querySelector('#servicePicker button')?.click();
  });
  await expect(guide).toContainText('選擇日期');
  expect(await page.evaluate(()=>window.fixtureOtherActions)).toEqual([]);
  await inOpening(day,true);
  await day.tap();
  await expect(page.locator('#bookingDayModal')).toBeVisible();
  await expect(guide).toContainText('新增、修改或取消');
  const start=page.locator('#startDayBookingButton');
  await inOpening(start,true);await start.focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(()=>Boolean(document.activeElement.closest('#bookingDayModal')))).toBe(true);
  await page.keyboard.press('Shift+Tab');await expect(start).toBeFocused();
  await page.keyboard.press('Enter');
  const first=page.locator('.participant-card[data-participant-index="0"]');
  await expect(guide).toContainText('選擇服務');
  const note=first.locator('[data-participant-note="0"]');
  await blocked(note);await blocked(page.locator('#bookingReminderLeadHours'));
  await expect(guide).toContainText('選擇服務');
  await expect(note).toHaveValue('');
  if(width===375)await first.locator('.participant-technician-field select').selectOption('tech-foot');
  await page.setViewportSize({width:width===375?768:375,height:670});
  const service=first.getByRole('button',{name:'增加 腳底服務',exact:true});
  if(!await service.isVisible())await first.locator('#servicePicker .service-category-trigger').first().tap();
  await inOpening(service,true);await service.tap();await expect(guide).toContainText('選擇時段');
  await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.some(f=>!f.aborted()))).toBe(true);
  await page.evaluate(date=>{
   const stream=fixtureSlotStreams.filter(f=>!f.aborted()).at(-1);
   stream.push({type:'batch',slots:[{startTime:'10:00',endTime:'10:40',startAt:date+'T10:00',endAt:date+'T10:40',available:true}]});
   stream.finish({totalDurationMinutes:40});
  },h.open);
  const slot=page.locator('#slotGrid .slot-button');
  await inOpening(slot,true);await slot.tap();
  await expect(guide).toContainText('提醒');
  if(width===375){
   const offer=page.locator('#bookingBenefitsList [data-booking-benefit-id="EC-TEST"]');
   await expect(guide).toContainText('適用優惠');
   await inOpening(offer,true);
   await offer.focus();await page.keyboard.press('Space');
   await expect(offer).toBeChecked();
   const clear=page.locator('#clearBookingBenefitsButton');
   await inOpening(clear,true);await clear.tap();
   await expect(offer).not.toBeChecked();
   await page.locator('#bookingBenefitsList').getByText('合成活動券',{exact:true}).tap();
   await expect(offer).toBeChecked();
  }
  await page.locator('#submitBookingButton').tap();
  await expect(guide).toContainText('核對');
  if(width===375){
   await expect(page.locator('#bookingConfirmSummary')).toContainText('合成活動券');
   await expect(page.locator('#bookingBenefitModal')).toHaveCount(0);
  }
  await inOpening(page.locator('#cancelBookingConfirmButton'),true);
  await page.locator('#cancelBookingConfirmButton').tap();
  await expect(guide).toContainText('提醒');
  if(width===375){
   const back=page.locator('[data-booking-practice-path="time"]');
   await expect(back).toBeVisible();
   await back.tap();await expect(guide).toContainText('選擇時段');
   await page.locator('#submitBookingButton').tap();
   await expect(page.locator('#bookingConfirmModal')).toBeHidden();
   await page.locator('[data-booking-practice-path="services"]').tap();
   await expect(guide).toContainText('調整這位預約人');
   await page.locator('[data-booking-practice-path="slots"]').tap();
   await expect(guide).toContainText('選擇時段');
   await slot.tap();await expect(guide).toContainText('提醒');
  }
  await page.locator('#submitBookingButton').tap();
  await page.locator('#confirmBookingButton').tap();
  await expect(guide).toContainText('教學完成');
  await page.locator('#bookingConfirmModal [data-native-practice-exit]').tap();
  await expect(mask).toHaveCount(0);await expect(guide).toHaveCount(0);
  await expect(page.locator('#appointmentPanel')).toBeHidden();
  await day.tap();await expect(page.locator('#bookingDayModal')).toBeVisible();
  await page.locator('#closeBookingDayButton').click();
  expect(writes()).toEqual([]);
  expect(await page.evaluate(()=>qaPracticeDeviceCalls)).toEqual({gps:0,camera:0});
 }finally{h.hold.release();h.historyHold.release();h.snapshotHold.release();}
 });
});

test('AC961-R4 booking clears the active mask and event guards on access loss and pagehide',async({page})=>{
 for(const reason of ['pagehide','member:access-ended']){
  const h=await fixture(page,{optionalPrimary:true});
  try{
   h.hold.release();await expect(page.locator('#bookingDatePreviewStatus')).toBeHidden();
   await page.locator('#openMemberTour').click();
   await expect(page.locator('[data-practice-spotlight]')).toBeVisible();
   await page.evaluate(name=>window.dispatchEvent(new Event(name)),reason);
   await expect(page.locator('[data-practice-spotlight],#nativeBookingPracticeNotice,[data-booking-practice-target]')).toHaveCount(0);
   expect(await page.evaluate(()=>NativeBookingPractice.active())).toBe(false);
   expect(h.requests.filter(x=>/user\.booking\.(?:group\.)?(?:create|update|cancel)|user\.booking\.receipt\.(?:prepare|finalize|cancel)/.test(x.action))).toEqual([]);
  }finally{h.hold.release();h.historyHold.release();h.snapshotHold.release();}
 }
});
