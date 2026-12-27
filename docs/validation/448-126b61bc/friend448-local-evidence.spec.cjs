const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),site='https://booking-fixture.test',api='https://fixture.supabase.co';
const line={memberLiffId:'2010787602-member',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const config={supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'fixture',...line};
const profile={lineUserId:'U'+'1'.repeat(32),profileComplete:true,displayName:'合成會員',status:'active',surname:'陳',salutation:'mr',phone:'0912345678'};
function gate(){let release;const wait=new Promise(r=>{release=r;});return{wait,release};}
async function fixture(page,{scope,calendarDenied=false,bootstrapDenied=false,lazyHistory=false,firstDayFailure=false,fixtureSite=site,querySuffix='',holdBookingSdk=false,holdSnapshotHistory=false,snapshotGrant=false,benefitGrant=false,offerDetails=false,pointsPreview=false,activityPreview=false,slotStreaming=false,holdBenefits=false,technicianFilter=false,collectiveLeave=false,dayRanges,optionalPrimary=false,noDesignation=false,requiredPrimaryDated=false,requiredEmptyWorking=false,requiredEmptyWorkingScoped=false,requiredEmptyWorkingClosed=false,restrictedOnsiteDisabled=false,restrictedFemaleService=false,pendingLimitFixture=false,pendingLimitRace=false,holdBusinessContext=false,dateStaffFilter=false,primaryDateStaffFilter=false,multiPrimaryDateStaff=false,manyDateStaff=false,limitedDateStaff=false,dateHorizon=false,invalidMonthHorizon=false,nativePractice=false,nativeHistory=false,nativeSnapshot=null,nativeTierView=false,practiceTicket=null}={}){
 if(nativePractice)await page.addInitScript(()=>{window.NativeBookingTutorialEnabled=true;});
 if(nativeSnapshot!==null)await page.addInitScript(()=>{window.qaPracticeDeviceCalls={gps:0,camera:0};Object.defineProperty(navigator.geolocation,'getCurrentPosition',{configurable:true,value:()=>{qaPracticeDeviceCalls.gps++;throw Error('教學不應讀取定位');}});if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{qaPracticeDeviceCalls.camera++;throw Error('教學不應開啟相機');}});});
 const hold=gate(),historyHold=gate(),sdkHold=gate(),snapshotHold=gate(),benefitsHold=gate(),calls=[],requests=[],sdkRequests=[];
 const contextRequested=gate(),contextHold=gate();
 const currentMonth=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).format(new Date());
 const today=currentMonth+'-01',closed=currentMonth+'-12',open=currentMonth+'-15',secondOpen=currentMonth+'-16';
 const nextMonth=new Date(Date.UTC(Number(currentMonth.slice(0,4)),Number(currentMonth.slice(5)),1)).toISOString().slice(0,7);
 const pendingDate=nextMonth+'-02',otherMonthConfirmed=nextMonth+'-03';
 const monthEnd=new Date(Date.UTC(Number(nextMonth.slice(0,4)),Number(nextMonth.slice(5)),0)).toISOString().slice(0,10);
 const extraStaff=manyDateStaff?Array.from({length:11},(_,i)=>({technicianId:'tech-extra-'+i,name:i===10?'50號｜完整長名稱的合成測試技師':String(10+i)+'號技師',isActive:true,allowedServiceIds:null})):[];
 let syncRevision=0,calendarUnavailable=false,sharedCoworker=true;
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
  if(input.action==='platform.business.public')data={business:scope.shop,name:scope.shop==='fixture-shop'?'測試店':'其他測試店',features:{booking:true,membership:true,...((snapshotGrant||pointsPreview||activityPreview)?{points:true}:{}),...(benefitGrant?{events:true}:{}),...(activityPreview?{calendar:true}:{})},line};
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
     data={today,settings:{minAdvanceDays:0,maxAdvanceDays:invalidMonthHorizon?0:dateHorizon?90:25,...(invalidMonthHorizon?{maxAdvanceMonths:1,latestBookingDate:null}:dateHorizon?{maxAdvanceMonths:1,latestBookingDate:monthEnd}:{})},services:[],bookings:[],cancellationMode:'approval'};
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
  if(input.action==='user.member.bootstrap')data={profile:{...profile,lineUserId:scope.member}};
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
  if(input.action==='user.booking.benefits'&&offerDetails)data={eventTicketMaxPerDay:2,eventTicketRemaining:1,pointTicketMaxPerRedemption:1,items:[
    {kind:'event',id:'fixture-offer',selectionId:'fixture-offer-claim',title:'腳底優惠券',selectable:true,locked:false,requiredServiceIds:['80000000-0000-4000-8000-000000000001'],requiredServiceMatchMode:'any',conditionLabel:'每日最多使用 2 張 · 預約項目限制：需預約「腳底」項目類型'},
    {kind:'event',id:'fixture-other',selectionId:'fixture-other-claim',title:'不符合指壓券',selectable:true,locked:false,requiredServiceIds:['80000000-0000-4000-8000-000000000002'],requiredServiceMatchMode:'any',conditionLabel:'不符合不顯示'}
  ]};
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
  const ids=staff.map(t=>t.technicianId),names=staff.map(t=>t.name);
  if(input.action==='user.booking.bootstrap'&&input.view!=='day-history')data.services=services;
  if(input.action==='user.booking.group.bootstrap'&&input.view!=='day-history'){
    data.settings={...data.settings,maxPartySize:3,requirePrimaryTechnician:false,memberPrimaryOptional:true,
      primaryTechnicianId:ids[0],primaryTechnicianIds:ids.slice(0,2)};
    data.technicians=staff;
    data.companionFriends=[{id:guests[0],name:'好友B',gender:'male'},{id:guests[1],name:'好友C',gender:'male'}];
  }
  if(input.action==='user.booking.calendar'){
   if(input.view==='technician-leave')data={month:input.month,technicianLeave:[],
    bookableTechniciansByDate:{[open]:names},workingTechniciansByDate:{[open]:names},
    workingTechnicianIdsByDate:{[open]:ids},selectableTechnicianIdsByDate:{[open]:ids}};
   else data.technicianLeaveSupported=true;
  }
  if(bootstrapDenied&&input.action==='user.booking.bootstrap')return r.fulfill({status:403,json:{ok:false,error:{code:'MEMBERSHIP_REQUIRED'}}});
  return r.fulfill({json:{ok:true,data}});
 });
 await page.goto(fixtureSite+'/booking/?business=fixture-shop'+querySuffix,{waitUntil:'commit'});
 return {contextRequested,contextHold,hold,historyHold,sdkHold,snapshotHold,benefitsHold,sdkRequests,calls,requests,closed,open,secondOpen,pendingDate,otherMonthConfirmed,monthEnd,nextMonth,setPendingGate(gate){pendingBookingGate=gate;syncRevision++;},setCalendarUnavailable(value){calendarUnavailable=value;},setSharedCoworker(value){sharedCoworker=value;}};
}
const out=process.env.OUT;
const staff=['專屬技師一','專屬技師二','一般技師三','一般技師四'].map((name,i)=>({name,technicianId:'tech-'+(i+1),gender:'male',isActive:true,allowedServiceIds:null}));
const services=[30,60,90,40].map((durationMinutes,i)=>({serviceId:'80000000-0000-4000-8000-00000000000'+(i+1),title:'合成服務'+durationMinutes,serviceType:'身體',description:'__TYPE__:身體',durationMinutes,priceAmount:durationMinutes*20,countsTowardMembership:true,isActive:true}));
const guests=['20000000-0000-4000-8000-000000000006','20000000-0000-4000-8000-000000000007'];
const groups=[{minutes:4,names:['合成甲']},{minutes:4,names:['合成乙']}];
const card=(page,i)=>page.locator('.participant-card[data-participant-index="'+i+'"]');
const tech=(page,i)=>card(page,i).locator('.participant-technician-field select');
const rewards=page=>page.locator('#bookingRewardSummary');
async function item(page,i,serviceIndex=i){
 const c=card(page,i),name=services[serviceIndex].title;
 const b=c.getByRole('button',{name:new RegExp('增加 '+name+'$')});
 if(!await b.isVisible())await c.locator('.service-picker-fieldset .service-category-trigger:visible').first().click();
 await b.click();
}
async function chooseOwner(page,h){
 await expect(page.locator('#bookingView')).toBeVisible();
 await expect(page.locator('#bookingDateTechnicianChoices input[value="tech-2"]')).toBeEnabled();
 await page.locator('#calendarGrid [data-date="'+h.open+'"]').click();
 await page.locator('#startDayBookingButton').click();
 await tech(page,0).selectOption('tech-2');
 await item(page,0,h.scope?.invitations?3:0);
}
async function addFriend(page,i){
 await page.getByRole('button',{name:i===1?'增加第二位預約人':'增加第三位預約人'}).click();
 await card(page,i).locator('.participant-friend-field select').selectOption(guests[i-1]);
 await tech(page,i).selectOption(i===1?'tech-1':'tech-3');
 await item(page,i);
}
function save(filename,value){fs.writeFileSync(path.join(out,filename+'.json'),JSON.stringify(value,null,2));}
async function evidence(page,file){
 const r=rewards(page);
 await page.evaluate(()=>document.fonts.ready);
 await page.locator('#selectionSummary').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
 if(await r.isVisible())await r.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
 const record=await page.evaluate(()=>{
   const e=document.getElementById('bookingRewardSummary');
   const rows=Array.from(e.querySelectorAll('strong,span,b,small'),node=>{
    const {left,right,top,bottom}=node.getBoundingClientRect();
    return {tag:node.tagName,text:node.textContent,left,right,top,bottom,color:getComputedStyle(node).color};
   });
   return {business:new URL(location.href).searchParams.get('business'),window:[innerWidth,innerHeight],documentWidth:document.documentElement.scrollWidth,
    palette:document.documentElement.dataset.theme,background:getComputedStyle(e).backgroundColor,summary:e.textContent,rows,
    participantNames:[...document.querySelectorAll('.participant-card summary')].map(el=>el.innerText),
    chosenStaff:[...document.querySelectorAll('.participant-technician-field select')].map(s=>s.value),
    canBook:!document.querySelector('#submitBookingButton').disabled};
 });
 await page.screenshot({path:path.join(out,file+'.png'),animations:'disabled'});
 save(file,record);
 expect(record.documentWidth).toBeLessThanOrEqual(320);
 expect(record.rows.every(r=>r.left>=0&&r.right<=321&&r.top>=0&&r.bottom<=740)).toBeTruthy();
}
async function quote(page,h,file,techIds,friendRewards,ordinary=false){
 await expect.poll(()=>page.evaluate(()=>fixtureSlotStreams.filter(s=>!s.aborted()&&!s.used).at(-1)?.input?.participants?.map(p=>p.technicianId))).toEqual(techIds);
 const data=await page.evaluate(({date,friendRewards,ordinary,services})=>{
  const stream=fixtureSlotStreams.filter(s=>!s.aborted()&&!s.used).at(-1);
  stream.used=true;
  const participants=stream.input.participants;
  const durations=participants.map(p=>p.items.reduce((total,item)=>total+services.find(s=>s.serviceId===item.serviceId).durationMinutes*item.quantity,0));
  const totalDurationMinutes=Math.max(...durations)+10,endTime=({100:'11:40',70:'11:10',50:'10:50',40:'10:40'})[totalDurationMinutes];
  const ownerRewardPreview=ordinary?undefined:{
    ...(friendRewards?{friendRewards}:{}),
    ...(participants.length>1?{companionRate:10,companionMinutesByPosition:durations.slice(1)}:{}),
  };
  stream.push({type:'batch',slots:[{startTime:'10:00',endTime,startAt:date+'T10:00',endAt:date+'T'+endTime,available:true}]});
  stream.finish({totalDurationMinutes,ownerRewardPreview});
  return {durations,totalDurationMinutes,business:stream.input.business,techIds:participants.map(p=>p.technicianId),hasFriendId:participants.some(p=>'friendMemberId' in p),ownerRewardPreview,endTime};
 },{date:h.open,friendRewards,ordinary,services});
 save(file+'-slot',data);
 expect(data.durations).toEqual([h.scope.invitations?40:30,60,90].slice(0,techIds.length));
 expect(data.business).toBe(h.scope.shop);
 expect(data.hasFriendId).toBe(false);
 const first=page.locator('#slotGrid').getByRole('button',{name:'10:00–'+data.endTime});
 await expect(first).toBeEnabled();
 await first.click();
 await expect(page.locator('#submitBookingButton')).toBeEnabled();
}
async function setup(page,colorScheme,invitations=false){
 await page.setViewportSize({width:320,height:740});
 await page.emulateMedia({colorScheme});
 const unexpected=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{unexpected.push(new URL(r.request().url()).origin);return r.abort();});
 const scope={shop:'fixture-shop',member:profile.lineUserId,invitations};
 const h=await fixture(page,{scope,slotStreaming:true,optionalPrimary:true,activityPreview:true});
 h.hold.release();h.historyHold.release();
 await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
 await chooseOwner(page,{...h,scope});
 return {...h,scope,unexpected,errors};
}
function finish(h,file){
 const writes=h.calls.filter(x=>/\.(create|update|cancel)$/.test(x));
 save(file+'-final',{errors:h.errors,blockedOrigins:h.unexpected,writes,calls:h.calls});
 expect(writes).toEqual([]);
 expect(h.errors).toEqual([]);
}
for(const theme of ['light','dark']){
 test('friend448 320 '+theme+' distinct equal rounded invitation rewards and identity replacement',async({page})=>{
  const h=await setup(page,theme,true);
  const file=theme+'-same4';
  await quote(page,h,file,['tech-2'],groups);
  const r=rewards(page);
  await expect(r).toBeVisible();
  await expect(r.locator('.booking-reward-friends strong')).toHaveText(['每人 +4 分鐘','每人 +4 分鐘']);
  await expect(r.locator('.booking-reward-friends span')).toHaveText(['（合成甲）','（合成乙）']);
  await expect(r).not.toContainText(/合計|總計|階級|\+8 分鐘|合成甲、/);
  await evidence(page,file);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('booking:member-loaded',{detail:{profile:{lineUserId:'U'+'2'.repeat(32),salutation:'mr'}}})));
  await expect(r).toBeHidden();
  await expect(r).toHaveText('');
  await expect(page.locator('#appointmentPanel')).not.toContainText(/合成甲|合成乙|回饋好友時數/);
  await evidence(page,theme+'-account-switched');
  finish(h,file);
 });
 test('friend448 320 '+theme+' owner as second designated tech, B60+C90, remove C, owner ordinary and B exclusive',async({page})=>{
  const h=await setup(page,theme);
  await addFriend(page,1);
  await addFriend(page,2);
  await quote(page,h,theme+'-plus15',['tech-2','tech-1','tech-3']);
  const r=rewards(page);
  await expect(r.locator('.booking-reward-friends strong')).toHaveText(['好友同行加贈時數 +15 分鐘（本人）']);
  await evidence(page,theme+'-plus15');
  await page.getByRole('button',{name:'移除第三位預約人'}).click();
  await expect(r).not.toContainText('+15 分鐘');
  await quote(page,h,theme+'-plus6',['tech-2','tech-1']);
  await expect(r.locator('.booking-reward-friends strong')).toHaveText(['好友同行加贈時數 +6 分鐘（本人）']);
  await evidence(page,theme+'-plus6');
  await card(page,0).locator('summary').click();
  await tech(page,0).selectOption('tech-4');
  await expect(r).toBeHidden();
  await quote(page,h,theme+'-ordinary',['tech-4','tech-1'],null,true);
  await expect(r).toBeHidden();await expect(r).toHaveText('');
  await evidence(page,theme+'-ordinary');
  await page.locator('#submitBookingButton').click();
  await expect(page.locator('#bookingConfirmModal')).toBeVisible();
  await expect(page.locator('#confirmBookingButton')).toBeEnabled();
  await expect(page.locator('#bookingConfirmSummary')).not.toContainText('好友同行加贈');
  await page.screenshot({path:path.join(out,theme+'-ordinary-confirm.png')});
  finish(h,theme+'-companion');
 });
}

for(const theme of ['light','dark'])test('friend448 320 '+theme+' merchant change does not reveal prior names at any point',async({page})=>{
 const h=await setup(page,theme,true);
 await quote(page,h,theme+'-merchant-before',['tech-2'],groups);
 await expect(rewards(page)).toContainText('合成甲');
 await page.addInitScript(()=>{
   window.oldRewardSeen=false;
   new MutationObserver(()=>{
    const value=document.querySelector('#bookingRewardSummary')?.textContent;
    if(value&&/合成甲|合成乙|回饋好友時數/.test(value))window.oldRewardSeen=true;
   }).observe(document,{childList:true,subtree:true,characterData:true});
 });
 h.scope.shop='fixture-next';
 await page.goto(site+'/booking/?business=fixture-next',{waitUntil:'commit'});
 await chooseOwner(page,h);
 await quote(page,h,theme+'-merchant-after',['tech-2'],null,true);
 await expect(rewards(page)).toBeHidden();
 await expect(rewards(page)).toHaveText('');
 expect(await page.evaluate(()=>window.oldRewardSeen)).toBe(false);
 await evidence(page,theme+'-merchant-switched');
 finish(h,theme+'-merchant');
});
