const test=require('node:test'),assert=require('node:assert/strict');
const {Buffer}=require('node:buffer');
const {chat,ref,code,deviceId,digest,message,node,state,quote,original,pictures,png,reviewService}=
 require('./fixtures/relay-review.cjs');
async function scenario(options={}){
 let clock=0;
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id=options.code||code,body=message(id),events=[],mem=[],staged=[];
 const record={deviceId,chat,operationId:'op-1',leaseId:'lease-1',roomId:'native-room-1',routeEpoch:'epoch-1',destinationId:'dest-1',tenantId:'shop-1',jobId:'job-1',
   bookingId:'booking-1',bookingVersion:'ver-1',providerTaskId:'task-1',authorizationVersion:'grant-v1',replyReference:ref,displayCode:id,
   bookingDate:'2027-01-02',startTime:'09:00',messageSha256:digest(body),...options.scope};
 let tapped=false,reads=0;
 const phone=mobilerunPhone({key:'test-only',deviceId,now:()=>clock,fetchImpl:async(url,init)=>{
   assert.equal(init.redirect,'error');
   const path=url.split('/devices/'+deviceId)[1];
   events.push([init.method,path]);
   if(path==='')return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:options.busy?'other':null});
   if(path==='/ui-state'){
     reads++;
     if(options.moved&&reads===3)return Response.json(state([]));
     if(!tapped)return Response.json(options.before||state([quote(body)]));
     return Response.json(options.after||state([original(body)]));
   }
   if(path==='/tap'){
     assert.deepEqual(JSON.parse(init.body),options.point||{x:214,y:325});
     assert.equal(tapped,false);tapped=true;return new Response(null,{status:options.tapStatus??204});
   }
   if(path==='/screenshots'){
     if(options.late&&tapped)clock+=120001;
     const bytes=options.corrupt?new Uint8Array([0]):pictures[tapped&&!options.repeated?1:0];
     return new Response(bytes,{headers:{'Content-Type':options.json?'application/json':'image/png',...(options.large?{'Content-Length':'9999999'}:{}),...(options.saved?{'X-Screenshot-Saved':'true'}:{})}});
   }
   throw Error('Unexpected endpoint');
 }});
 const job={id:record.jobId,tenant_id:record.tenantId,booking_id:record.bookingId,booking_version:record.bookingVersion,
  route_epoch:record.routeEpoch,destination_id:record.destinationId,chat_name:record.chat,provider_task_id:record.providerTaskId,
  submission_reference:record.replyReference,submission_code:record.displayCode,submission_date:record.bookingDate,
  submission_time:record.startTime,submission_sha256:digest(body),status:'sent',event_kind:'created',route_mode:'dedicated',
  acceptance_only:false,failure_reason:null,pending_room_cancel:null,...options.job};
 const binding={tenantId:record.tenantId,roomId:record.roomId,deviceId,providerTaskId:record.providerTaskId,
  jobId:record.jobId,messageSha256:digest(body),nativeMessageId:'native-original',...options.receipt};
 const snapshot={complete:true,authorized:true,leaseId:record.leaseId,deviceId,roomId:record.roomId,
  routeEpoch:record.routeEpoch,destinationId:record.destinationId,authorizationVersion:record.authorizationVersion,
  tenantId:record.tenantId,bookingId:record.bookingId,bookingVersion:record.bookingVersion,status:'pending',cancelled:false,
  dispatchEvent:{tenant_id:record.tenantId,booking_id:record.bookingId,event_kind:'created',reply_reference:record.replyReference},
  currentBooking:{tenantId:record.tenantId,id:record.bookingId,status:'pending',version:record.bookingVersion},
  matchingJobs:options.collision?[job,{...job,tenant_id:'other-shop'}]:[job],
  nativeReceipt:options.noReceipt?null:binding,...options.snapshot};
 const services={
   authorize:async()=>options.denied||options.revoked&&staged.length?null:snapshot,
   claim:async()=>!options.replay,
   stagePrivate:async({operationId,kind,png})=>{
     assert.equal(operationId,record.operationId);assert.ok(png.length>262144);mem.push(png);staged.push(kind);
     return options.noMask?null:{operationId:options.mixed?'different':operationId,kind,frameId:'private-'+kind,redacted:true,private:true,tenantId:options.crossTenant?'shop-2':record.tenantId,roomId:record.roomId,authorizationVersion:record.authorizationVersion,sourceSha256:options.stale?'0'.repeat(64):digest(png)};
   },
 };
 const result=await phone.collectNativeReply(record,services);
 for(const bytes of mem)assert.ok(bytes.every(x=>x===0));
 assert.doesNotMatch(JSON.stringify(result),/合成|確認預約|ab1200|task-1|預約時間/);
 return {result,events,staged,reads};
}
test('AC952-PAIR server capture binds the full or ten-character reference to one before/tap/after operation',async()=>{
 for(const id of [code,ref]){
   const {result,events,staged,reads}=await scenario({code:id});
   assert.equal(result.status,'captured');
   assert.deepEqual(staged,['reply','original']);
   assert.equal(reads,5);
   assert.deepEqual(events.filter(([method])=>method==='POST').map(x=>x[1]),['/screenshots','/tap','/screenshots']);
   assert.equal(result.confirmed,undefined);
 }
});
test('AC952-PAIR reject ambiguity, replay, malformed or unverified scope and ordinary replies before capture',async()=>{
 const text=message(code);
 for(const args of [{busy:true},{denied:true},{replay:true},{scope:{displayCode:'abc123'}},{scope:{messageSha256:''}},
   {scope:{deviceId:'other'}},{before:state([original(text)])},{before:state([quote(text)],'別房')},
   {before:state([quote(text),quote(text)])},{before:state([quote(text),original(text)])},
   {before:state([quote(text,'未確認預約')])},{before:state([quote(text,'收到')])},{before:state([quote(text,'確認預約？')])},
   {before:state([quote(text.replace('09:00','10:00'))])},{before:state([quote(text+'…')])},
   {before:state([quote('-----取消預約-----\n'+text)])},{before:state([quote(message(ref.slice(0,8)+'…'))])}]){
    const {result,events}=await scenario(args);
    assert.equal(result.status,'pending');assert.equal(events.some(([method])=>method==='POST'),false);
 }
});
test('AC952-PAIR tap success alone cannot authorize an original or cross-pair images',async()=>{
 const text=message(code);
 for(const args of [{moved:true},{tapStatus:200},{json:true},{large:true},{late:true},{crossTenant:true},{stale:true},{corrupt:true},{mixed:true},{noMask:true},{saved:true},{repeated:true},{revoked:true},
   {after:state([quote(text)])},{after:state([original(text)],'別房')},{after:state([original(text+'多一行')])},
   {after:state([original(text),original(text)])},{after:state([original(message(ref))])}]){
    const {result,events}=await scenario(args);assert.equal(result.status,'pending');
    assert.ok(events.filter(([,path])=>path==='/tap').length<=1);
    if(args.moved||args.json||args.crossTenant||args.stale||args.large||args.revoked||args.mixed||args.noMask||args.saved||args.corrupt)assert.ok(!events.some(([,path])=>path==='/tap'));
 }
});

test('AC952-PAIR supports interleaved quotes without guessing a room, or addressing adjacent messages',async()=>{
 for(const n of [5,10]){
   const rows=[];
   for(let i=0;i<n;i++){
     const refText=i===1?code:'ffff00000'+i;
     const top=115+i*105;
     rows.push(node('chat_ui_row_text_message','',[12,top,372,top+98],[
       node('chat_ui_replied_original','',[16,top+2,350,top+60],[node('chat_ui_content_text',message(refText),[20,top+4,344,top+57])]),
       node('chat_ui_message_text',i===2?'收到':'確認預約',[18,top+61,349,top+91])]));
   }
   const args={before:state(rows),point:{x:183,y:251}};
   const positive=await scenario(args);
   assert.equal(positive.result.status,'captured');
   assert.equal(positive.events.filter(([,path])=>path==='/tap').length,1);
   rows[n-1].children[0].children[0].text=message(code);
   assert.equal((await scenario(args)).events.some(([method])=>method==='POST'),false);
 }
});

// Dec 27 field observations replayed only with independent synthetic keys,
// no customer messages or screenshots. Recognition never changes a booking.
test('AC952-PAIR five independent replies with ordinary messages, clipping, and an already visible original',async()=>{
 const words=['確認預約','已登記','確認','確認預約','確認預約'];
 for(let i=0;i<5;i++){
  const id='bb01300'+i+'-3333-4ddd-9fff-000000000000',text=message(id),args={code:id,scope:{replyReference:id}};
  const replies=[quote(text,words[i])];
  for(let j=0;j<18;j++){
   const y=565+j*33;
   replies.push(node('chat_ui_row_text_message','',[8,y,253,y+31],[node('chat_ui_message_text',words[j%5],[12,y+2,212,y+28])]));
  }
  const before=state(replies);
  if(i===0){
   const clipped=structuredClone(before);
   clipped.a11y_tree.children[1].boundsInScreen.top=-1;
   const blocked=await scenario({...args,before:clipped});
   assert.equal(blocked.result.status,'pending');
   assert.equal(blocked.events.filter(([method])=>method==='POST').length,0);
  }
  const {result}=await scenario({...args,before});
  assert.equal(result.status,'captured',words[i]);assert.equal(result.confirmed,undefined);
  assert.equal((await scenario({...args,before:state(replies.slice(1))})).result.status,'pending');
 }
});
test('AC952-PAIR co-visible original must move after the exact tap, a static pair or different room stays pending',async()=>{
 const text=message(code),body=original(text),card=quote(text,'確認');
 function move(row,delta){
   row.boundsInScreen.top+=delta;row.boundsInScreen.bottom+=delta;
   row.children.forEach(child=>move(child,delta));
 }
 move(body,-510);move(card,430);
 const before=state([body,card]),args={before,point:{x:214,y:755}};
 assert.equal((await scenario(args)).result.status,'captured');
 for(const after of [before,state([body]),state([original(text)],'另一房間'),state([original(text.replace('09:00','10:00'))])]){
  const result=await scenario({...args,after});
  assert.equal(result.result.status,'pending');assert.deepEqual(result.staged,['reply']);
 }
});

test('AC952-PAIR same-room collisions, stale, revoked, cancelled and undocumented deliveries never start a read',async()=>{
 for(const args of [{noReceipt:true},{collision:true},{snapshot:{complete:false}},{snapshot:{authorized:false}},
    {snapshot:{status:'confirmed'}},{snapshot:{cancelled:true}},{snapshot:{roomId:'another'}},{snapshot:{bookingVersion:'v0'}},
    {snapshot:{authorizationVersion:'old'}},{job:{event_kind:'cancelled'}},{job:{submission_reference:null}},
    {job:{submission_code:null}},{job:{submission_sha256:'0'.repeat(64)}},{job:{route_epoch:'prior'}},
    {job:{acceptance_only:true}},{job:{route_mode:'shared'}},{job:{failure_reason:'uncertain'}},{job:{pending_room_cancel:{}}},
    {job:{pending_room_cancel:undefined}},{job:{booking_id:'other'}},{job:{status:'review'}},{job:{provider_task_id:'other'}},{job:{tenant_id:'other'}},
    {receipt:{nativeMessageId:null}},{receipt:{jobId:'other'}},{receipt:{roomId:'other'}},{receipt:{messageSha256:'0'.repeat(64)}}]){
   const {result,events}=await scenario(args);
   assert.equal(result.status,'pending');assert.deepEqual(events,[]);
 }
});

test('AC952-HISTORY five sent full-code mappings without live bookings cause zero reads including two cancellations',async()=>{
 for(let i=0;i<5;i++){
   const id='dd01300'+i+'-3333-4ddd-9fff-000000000000';
   const {result,events}=await scenario({code:id,scope:{replyReference:id,bookingId:'orphan-'+i},
     snapshot:{currentBooking:null,cancelled:i===1||i===2}});
   assert.equal(result.status,'pending');assert.deepEqual(events,[]);
 }
 for(const snapshot of [{dispatchEvent:null},{dispatchEvent:{event_kind:'cancelled'}},
   {currentBooking:{tenantId:'shop-1',id:'booking-1',version:'ver-1',status:'cancelled'}},
   {currentBooking:{tenantId:'shop-1',id:'booking-1',version:'ver-2',status:'pending'}}]){
   assert.deepEqual((await scenario({snapshot})).events,[]);
 }
});

// One synthetic scrollable chat, not a sequence of unrelated test devices.
// The first quote crosses the upper edge. Every tap leaves the original on
// screen until the collector returns to the same list by a bounded gesture.
async function runBatch(count,mode='',walk=null){
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 let jumped=null,clipped=!walk?.saved?.size,clock=1,actions=[],frames=0,claims=0;
 const scopes=Array.from({length:count},(_,i)=>{
   const replyReference='bb01300'+i+'-3333-4ddd-9fff-000000000000';
   const displayCode=replyReference.replaceAll('-','').slice(0,10);
   return {deviceId,chat,operationId:'op-'+i,leaseId:'lease-1',roomId:'room-1',routeEpoch:'epoch-1',destinationId:'dest-1',tenantId:'shop-1',
     jobId:'job-'+i,bookingId:'booking-'+i,bookingVersion:'2027-01-02T00:01:02.123456+00:00',providerTaskId:'task-'+i,
     authorizationVersion:'grant-v1',replyReference,displayCode,bookingDate:'2027-01-02',startTime:'09:00',messageSha256:digest(message(displayCode))};
 });
 if(walk){
   scopes[1].tenantId='shop-2';scopes[1].destinationId='dest-2';scopes[1].routeEpoch='epoch-2';
   scopes[1].authorizationVersion='grant-v2';
   if(walk.otherRoom)Object.assign(scopes[3],{roomId:'room-2',destinationId:'dest-3',bookingId:scopes[0].bookingId,
     displayCode:scopes[0].displayCode,replyReference:scopes[0].replyReference,messageSha256:scopes[0].messageSha256});
   if(walk.collision)scopes[1].displayCode=scopes[0].displayCode;
   if(walk.dual){
     clipped=false;
     scopes[0]={...scopes[0],nativeMessageId:'origin-1',nativeReplyId:'response-1'};
     scopes[1]={...scopes[0],operationId:'op-1',nativeReplyId:mode==='repeated-key'?'response-1':'response-2'};
     if(mode==='mixed')delete scopes[1].nativeReplyId;
     if(mode==='changed-job')scopes[1].jobId='job-x';
   }
 }
 if(mode==='duplicate')scopes[1]=scopes[0];
 if(mode==='different-room')scopes[1].roomId='room-2';
 const rowY=i=>113+99*i;
 const view=()=>{
   const rows=jumped===null?scopes.map(({displayCode},i)=>{
     const y=rowY(i)-(clipped?24:0);
     return node('chat_ui_row_text_message','',[12,y,375,y+95],[
       node('chat_ui_replied_original','',[16,y+2,350,y+61],[node('chat_ui_content_text',message(displayCode),[20,y+3,346,y+60])]),
       node('chat_ui_message_text',walk?.dual?(i===0?'已幫您登記':mode==='refusal'?'已取消':mode==='same-text'?'已幫您登記':'預約成功'):i===2?'收到':walk?'確認預約':['確認','已登記','確認預約'][i%3],[18,y+62,349,y+90])]);
   }):[original(message(scopes[jumped].displayCode))];
   if(jumped===null&&walk?.otherRoom)rows.splice(3,1);
   if(jumped===null)rows.push(node('chat_ui_row_text_message','',[10,1110,299,1150],[node('chat_ui_message_text','確認',[11,1112,280,1140])]));
   const list=node('chat_list','',[5,105,715,1160],rows);
   list.isScrollable=mode!=='no-scroll';
   return state([list],jumped!==null&&mode==='wrong-header'?'異房':chat);
 };
 const calls=new Map();
 const phone=mobilerunPhone({key:'test-only',deviceId,now:()=>mode==='timed'?performance.now():clock,fetchImpl:async(url,init)=>{
   const path=url.split('/devices/'+deviceId)[1];
   calls.set(path||'status',(calls.get(path||'status')||0)+1);
   if(path==='')return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
   if(path==='/ui-state')return Response.json(view());
   if(path==='/screenshots'&&mode==='stalled-body'){
     return new Response(new ReadableStream({cancel(){walk.cancelled=true}}),{headers:{'Content-Type':'image/png'}});
   }
   if(path==='/screenshots')return new Response(png(mode==='reuse-source'&&frames===2?1:++frames),{headers:{'Content-Type':'image/png'}});
   const args=JSON.parse(init.body);
   if(path==='/swipe'){
     actions.push(args.endY>args.startY?'reveal':'return');
     assert.equal(init.method,'POST');assert.equal(args.startX,args.endX);
     assert.ok(Math.min(args.startY,args.endY)>105&&Math.max(args.startY,args.endY)<1160);
     if(mode==='no-motion')return new Response(null,{status:204});
     if(jumped===null){assert.equal(clipped,true);assert.ok(args.endY>args.startY);clipped=false;}
     else if(mode!=='stuck'&&jumped!==walk?.stall){assert.ok(args.endY<args.startY);jumped=null;}
     if(mode==='timeout')clock+=120001;
     return new Response(null,{status:mode==='bad-response'?200:204});
   }
   if(path==='/tap'){
     const index=scopes.findIndex((_,i)=>args.y===rowY(i)+32&&args.x===183);
     actions.push(index);assert.ok(index>=0);assert.equal(clipped,false);assert.equal(jumped,null);jumped=index;
     return new Response(null,{status:204});
   }
   throw Error('unexpected device endpoint');
 }});
 const services={
   authorizeNavigation:async()=>mode!=='no-permit'&&!(mode==='revoked'&&jumped!==null),
   claim:async()=>{claims++;return true},
   authorize:async s=>({...s,complete:true,authorized:true,status:'pending',cancelled:false,
     dispatchEvent:{tenant_id:s.tenantId,booking_id:s.bookingId,event_kind:'created',reply_reference:s.replyReference},
     currentBooking:{tenantId:s.tenantId,id:s.bookingId,status:'pending',version:s.bookingVersion},
     matchingJobs:[{id:s.jobId,tenant_id:s.tenantId,booking_id:s.bookingId,booking_version:s.bookingVersion,route_epoch:s.routeEpoch,
       destination_id:s.destinationId,chat_name:s.chat,provider_task_id:s.providerTaskId,submission_reference:s.replyReference,
       submission_code:s.displayCode,submission_date:s.bookingDate,submission_time:s.startTime,submission_sha256:s.messageSha256,
       status:'sent',event_kind:'created',route_mode:'dedicated',acceptance_only:false,failure_reason:null,pending_room_cancel:null}],
     nativeReceipt:{tenantId:s.tenantId,roomId:s.roomId,deviceId,providerTaskId:s.providerTaskId,jobId:s.jobId,messageSha256:s.messageSha256,nativeMessageId:mode==='reuse-native'?'same-native':'native-'+s.jobId}}),
   stagePrivate:async({scope,operationId,kind,png})=>({operationId,kind,frameId:(mode==='reuse-frame'?'same':operationId)+'-'+kind,redacted:true,private:true,
      tenantId:scope.tenantId,roomId:scope.roomId,authorizationVersion:scope.authorizationVersion,sourceSha256:digest(png)})
 };
 if(walk){
   let active=null;const sessions=[];
   if(walk.budgetMs)services.budgetMs=walk.budgetMs;
   const key=s=>[s.tenantId,s.bookingId,s.nativeReplyId].join(':'),ledger=walk.saved;
   if(walk.spent){
     for(const s of scopes)s.operationId=crypto.randomUUID();
     services.claim=async s=>{
       const fresh=!walk.spent.has(s.operationId);
       walk.spent.add(s.operationId);
       return fresh;
     };
   }
   services.acquireRoom=async s=>{
     assert.equal(active,null);active=s.tenantId;
     sessions.push(active);clock+=2;
     return {leaseId:crypto.randomUUID()};
   };
   services.releaseRoom=async s=>{assert.equal(s.tenantId,active);active=null;return !walk.releaseFailure};
   const auth=services.authorize;
   services.authorize=async s=>{
     assert.equal(active,s.tenantId);
     const snapshot=await auth(s);
     if(walk.wake==='next'){
       if(mode==='confirmed')snapshot.status=snapshot.currentBooking.status='confirmed';
       if(mode==='stale-pending')snapshot.currentBooking.status='confirmed';
       if(mode==='cancelled')snapshot.cancelled=true;
       if(mode==='changed')snapshot.currentBooking.version='2027-01-02T00:01:02.123457+00:00';
       if(mode==='lost-authority')snapshot.authorized=false;
     }
     if(walk.dual)Object.assign(snapshot.nativeReceipt,{
       nativeMessageId:mode==='other-origin'?'other':s.nativeMessageId,
       nativeReplyId:mode==='other-reply'?'other':s.nativeReplyId,
       incoming:true,nativeQuoteVerified:mode!=='unverified',withdrawn:mode==='withdrawn',
       replyText:s.nativeReplyId==='response-1'?'已幫您登記':'預約成功'
     });
     return snapshot;
   };
   if(walk.dual&&mode!=='missing-anchor')services.verifyNativeAnchor=async(s,point)=>{
     const index=s.nativeReplyId==='response-1'?0:1;
     return mode!=='wrong-anchor'&&point.x===183&&point.y===rowY(index)+32;
   };
   services.progress={
     lookup:async s=>ledger.get(key(s))??null,
     claim:async s=>{
       if(walk.busy==='uncertain')throw Error('write unacknowledged');
       if(walk.busy||ledger.has(key(s)))return false;
       ledger.set(key(s),{operationId:s.operationId,jobId:s.jobId,status:'claimed'});
       return true;
     },
     finish:async(s,status,pair)=>{
       assert.equal(ledger.get(key(s)).operationId,s.operationId);
       if(walk.writeError)throw Error('uncertain');
       if(status==='captured')assert.notEqual(pair.replyFrameId,pair.originalFrameId);
       ledger.set(key(s),{operationId:s.operationId,jobId:s.jobId,status});
       if(walk.timeUp)clock+=120001;
       return status;
     }
   };
   const requested=walk.wake==='first'?[scopes[0]]:walk.wake==='next'?[scopes[1]]:scopes;
   const result=await phone.collectReplyWork(requested,services);
   assert.equal(active,null);
   return {result,actions,sessions,frames,calls:Object.fromEntries(calls)};
 }
 const results=await phone.collectNativeReplies(scopes,services);
 return {results,actions,frames,claims};
}
test('AC952-NAV-01 reveal a clipped quote and restore the same room after each jump, skipping non-confirmations',async()=>{
 for(const n of [5,10]){
   const {results,actions,frames,claims}=await runBatch(n);
   const selected=Array.from({length:n},(_,i)=>i).filter(i=>i!==2);
   assert.deepEqual(actions,['reveal',...selected.flatMap(i=>[i,'return'])]);
   assert.equal(frames,selected.length*2);assert.equal(claims,n);
   assert.deepEqual(results.map(r=>r.status),Array.from({length:n},(_,i)=>i===2?'pending':'captured'));
   assert.equal(new Set(results.flatMap(r=>r.status==='captured'?[r.replyFrameId,r.originalFrameId]:[])).size,frames);
   assert.doesNotMatch(JSON.stringify(results),/合成|確認|2099|2027|bb013|job-/);
 }
});
test('AC952-NAV-02 no blind Back, second tap, scrolling outside the room, or progression after lost control',async()=>{
 for(const mode of ['duplicate','different-room','no-permit','no-scroll','bad-response','timeout','no-motion','wrong-header','stuck','revoked']){
   const {results,actions,frames}=await runBatch(5,mode);
   assert.ok(results.every(x=>x.status==='pending'),mode);
   if(['duplicate','different-room','no-permit','no-scroll'].includes(mode))assert.deepEqual(actions,[],mode);
   else if(['bad-response','timeout','no-motion'].includes(mode))assert.deepEqual(actions,['reveal'],mode);
   else if(mode==='stuck')assert.deepEqual(actions,['reveal',0,'return'],mode);
   else assert.deepEqual(actions,['reveal',0],mode);
   assert.ok(frames<=2,mode);
 }
});

test('AC952-NAV-03 reused frame IDs, PNGs or native receipts block the next tap',async()=>{
 for(const mode of ['reuse-frame','reuse-native','reuse-source']){
   const {results,actions}=await runBatch(5,mode);
   assert.deepEqual(actions,['reveal',0,'return'],mode);
   assert.equal(results[0].status,'captured');
   assert.ok(results.slice(1).every(x=>x.status==='pending'),mode);
 }
});


test('AC952-WORK-01 identical replies in a shared chat get separate tenant leases, cross-room bookings only one capture',async()=>{
 const saved=new Map();
 const {result,actions,sessions}=await runBatch(5,'',{saved,otherRoom:true});
 assert.deepEqual(sessions,['shop-1','shop-2','shop-1','shop-1','shop-1']);
 assert.deepEqual(actions,['reveal',0,'return',1,'return',4,'return']);
 assert.deepEqual(result.items.map(x=>x.status),['captured','captured','unmatched','saved','captured']);
 assert.equal(saved.size,3);
 assert.ok(result.items.every(x=>Number.isFinite(x.elapsedMs)&&x.elapsedMs>=0));
 assert.doesNotMatch(JSON.stringify(result),/shop-|booking-|room-|lease-|確認|op-|bb013/);
 const again=await runBatch(5,'',{saved,otherRoom:true});
 assert.deepEqual(again.actions,[]);assert.equal(again.frames,0);
});
test('AC952-WORK-02 a common deadline or failed return saves previous operations, fresh lease resumes only untouched work',async()=>{
 for(const mode of ['timeUp','stall','releaseFailure','writeError']){
   const saved=new Map();
   const options={saved,[mode]:mode==='stall'?1:true};
   const {actions,result}=await runBatch(5,'',options);
   const index=mode==='stall'?2:1;
   assert.equal(result.nextIndex,index,mode);
   assert.ok(result.items.slice(index).every(x=>x.status==='deferred'),mode);
   assert.equal(result.items[0].status,mode==='writeError'?'review':'captured',mode);
   if(mode==='stall')assert.equal(result.items[1].status,'review');
   assert.equal(actions.filter(Number.isInteger).length,index,mode);
   const resumed=await runBatch(5,'',{saved});
   assert.ok(resumed.actions.filter(Number.isInteger).every(i=>i>=index),mode);
   assert.equal(resumed.result.items[0].status,mode==='writeError'?'review':'saved');
 }
});
test('AC952-WORK-03 contradictory shared codes and too many candidate scopes cannot open a lease',async()=>{
 for(const [n,opts] of [[5,{collision:true}],[11,{}]]){
   const run=await runBatch(n,'',{saved:new Map(),...opts});
   assert.deepEqual(run.sessions,[]);assert.deepEqual(run.actions,[]);
 }
});


test('AC952-WORK-04 local 5/10 timing includes two tenants, one ambiguous reply and one cross-room replay',async t=>{
 for(const n of [5,10]){
   const start=performance.now();
   const {result,calls,frames}=await runBatch(n,'timed',{saved:new Map(),otherRoom:true});
   const elapsed=Math.round(performance.now()-start);
   assert.equal(result.reason,'complete');
   assert.equal(result.nextIndex,n);
   const accepted=result.items.filter(x=>x.status==='captured').length;
   assert.equal(accepted,n-2);
   assert.equal(frames,2*accepted);
   assert.equal(calls['/tap'],accepted);
   assert.equal(calls['/swipe'],accepted+1);
   assert.equal(calls['/screenshots'],frames);
   t.diagnostic(JSON.stringify({simulated:true,n,accepted,elapsed,ms:result.items.map(x=>x.elapsedMs),calls}));
 }
});

test('AC952-WORK-05 busy progress lock never advances the cursor, fresh permits can resume without reusing a consumed claim',async()=>{
 const saved=new Map(),spent=new Set();
 for(const busy of ['blocked','uncertain']){
   const first=await runBatch(5,'',{saved,spent,busy});
   assert.equal(first.result.nextIndex,0);
   assert.equal(first.result.reason,'retry_scope');
   assert.equal(first.result.items[0].status,'deferred');
   assert.deepEqual(first.actions,[]);
 }
 assert.equal(spent.size,2);
 const resumed=await runBatch(5,'',{saved,spent});
 assert.deepEqual(resumed.actions.filter(Number.isInteger),[0,1,3,4]);
 assert.equal(resumed.result.reason,'complete');
});


test('AC952-EVENT-01 same original, separate verified incoming replies and independent private pairs; no replay',async()=>{
 const saved=new Map();
 const first=await runBatch(2,'',{saved,dual:true});
 assert.deepEqual(first.result.items.map(x=>x.status),['captured','captured']);
 assert.equal(first.frames,4);assert.equal(saved.size,2);
 assert.deepEqual(first.actions,[0,'return',1,'return']);
 const again=await runBatch(2,'',{saved,dual:true});
 assert.deepEqual(again.result.items.map(x=>x.status),['saved','saved']);
 assert.deepEqual(again.actions,[]);assert.equal(again.frames,0);
 assert.doesNotMatch(JSON.stringify(first.result),/已幫|預約|response-|origin-/);
});
test('AC952-EVENT-02 a second reply needs a distinct trusted event and fresh native UI correspondence',async()=>{
 for(const mode of ['repeated-key','mixed','changed-job','other-origin','other-reply','unverified','withdrawn','refusal','same-text','wrong-anchor','missing-anchor']){
   const saved=new Map(),r=await runBatch(2,mode,{saved,dual:true});
   assert.deepEqual(r.actions,[],mode);assert.equal(r.frames,0,mode);assert.equal(saved.size,0,mode);
 }
});
test('AC952-EVENT-03 saved events still require current authority and a non-withdrawn receipt',async()=>{
 const saved=new Map();
 await runBatch(2,'',{saved,dual:true});
 for(const mode of ['no-permit','other-origin','other-reply','unverified','withdrawn']){
   const r=await runBatch(2,mode,{saved,dual:true});
   assert.equal(r.result.nextIndex,0,mode);
   assert.equal(r.result.reason,'authority_or_position',mode);
   assert.deepEqual(r.actions,[],mode);assert.equal(r.frames,0,mode);
 }
});

test('AC952-LEASE-05 stalled screenshot body is cancelled, fresh lease never repeats an uncertain claim',async()=>{
 const saved=new Map(),options={saved,dual:true,budgetMs:800};
 const alarm=setTimeout(()=>{},3000);
 try{
   const first=await runBatch(2,'stalled-body',options);
   assert.equal(first.result.reason,'budget');
   assert.equal(options.cancelled,true);assert.equal(saved.size,1);
   assert.equal(first.result.items[0].status,'review');
   assert.deepEqual(first.actions,[]);
   const resumed=await runBatch(2,'',{saved,dual:true});
   assert.deepEqual(resumed.result.items.map(x=>x.status),['review','captured']);
   assert.deepEqual(resumed.actions,[1,'return']);assert.equal(resumed.frames,2);
 }finally{clearTimeout(alarm)}
});


test('AC952-LATE-04 ordinary collector never substitutes a previous checkpoint for pending authority on a later wake',async()=>{
 const saved=new Map();
 const first=await runBatch(2,'',{saved,dual:true,wake:'first'});
 assert.deepEqual(first.result.items.map(r=>r.status),['captured']);
 assert.equal(first.frames,2);assert.equal(saved.size,1);
 const initial=structuredClone(saved);
 for(const mode of ['confirmed','stale-pending','cancelled','changed','lost-authority']){
   const next=await runBatch(2,mode,{saved,dual:true,wake:'next'});
   assert.equal(next.result.reason,'authority_or_position',mode);
   assert.equal(next.result.nextIndex,0,mode);
   assert.deepEqual(next.calls,{},mode);
   assert.deepEqual(saved,initial,mode);
 }
});

test('AC952-SERVICE-01 signed TEST worker captures only an authorized masked observation for manual review',async()=>{
 for(const id of [code,ref]){
  const r=await reviewService({code:id});
  assert.equal(r.status,204);
  assert.equal(r.frame,2);
  assert.deepEqual(r.calls.filter(x=>x!=='inspect'),['begin','claim','store','release']);
  assert.equal(r.device.filter(x=>x==='/tap').length,1);
  assert.equal(r.stored.observationSha256,r.claims[0]);
  assert.deepEqual(Object.keys(r.stored).sort(),['first','observationSha256','scope','second']);
  assert.doesNotMatch(JSON.stringify(r.stored),/合成服務|預約日期|確認預約|nativeMessageId|nativeReplyId/);
  assert.equal(r.stored.first.width,348);
  assert.equal(r.stored.second.width,345);
  assert.ok(r.stored.second.height>=34&&r.stored.second.height<=72);
  for(const image of [r.stored.first,r.stored.second]){
   const pixels=Buffer.from(image.rgb,'base64');
   assert.equal(pixels.length,image.width*image.height*3);
   assert.deepEqual([...new Set(pixels)].sort(),[240,32]);
  }
 }
});
test('AC952-SERVICE-02 untrusted worker, expired or unconfigured one-shot permit, other project and replay cannot touch the phone',async()=>{
 for(const o of [{noWorker:true},{headers:{'x-relay-worker':'wrong'}},{env:{MOBILERUN_PRIVATE_REVIEW_ENABLED:undefined}},
  {env:{MOBILERUN_PRIVATE_REVIEW_PERMIT:'{}'}},{env:{SUPABASE_URL:'https://invalid.test'}},
  {permit:{expiresAt:Date.now()-1}},{permit:{expiresAt:Date.now()+600000}},
  {headers:{'x-relay-private-review':crypto.randomUUID()}},{replay:true}]){
  const r=await reviewService(o);
  assert.ok(r.status>=400);
  assert.deepEqual(r.device,[]);
  assert.deepEqual(r.calls,o.replay?['begin']:[]);
 }
});
test('AC952-SERVICE-03 no action from stale, ambiguous, mismatched, unmasked or unverified screens',async()=>{
 const b=message(code),overlay=node('unknown','合成遮擋',[60,450,200,500]);
 for(const o of [{busy:true},{denied:true},{duplicate:true},{before:state([quote(b),quote(b)])},
  {before:state([quote(b),overlay])},{before:state([original(b)])},{before:state([quote(b)],'另一間')},
  {scope:{messageSha256:digest('wrong')}},{scope:{replyReference:crypto.randomUUID()}},{scope:{bookingDate:'2027-01-03'}},
  {reply:'無法確認'},{changed:true},{drift:true},{revoked:true},{tapStatus:200},{same:true},
  {after:state([quote(b)])},{after:state([original(b+'x')])},{after:state([original(b)],'另一間')},{unsafe:true},{storeDenied:true}]){
  const r=await reviewService(o);
  assert.equal(r.status,409,Object.keys(o).join());
  assert.equal(r.stored,null);
  assert.equal(r.calls.at(-1),'release');
  if(!o.after&&!o.same&&!o.unsafe&&!o.storeDenied&&!o.tapStatus)assert.equal(r.tapped,false);
 }
});

test('AC952-SERVICE-04 existing signed idle tick only purges expired pixels when enabled, never starts a review',async()=>{
 for(const enabled of [false,true]){
  const calls=[];
  const r=await reviewService({tick:true,env:{MOBILERUN_PRIVATE_REVIEW_ENABLED:String(enabled)},rpc:(name,args)=>{
   calls.push([name,JSON.parse(JSON.stringify(args))]);return null;
  }});
  assert.deepEqual(calls,[['mobilerun_relay_next_work',{}],
    ...(enabled?[['mobilerun_private_reply_evidence',{p_action:'purge',p_tenant:null}]]:[])]);
  assert.equal(r.status,204);
  assert.deepEqual(r.device,[]);
 }
});

test('AC952-ORIGIN-01 outgoing bytes must match the independent submitted digest even when the two native texts agree',async()=>{
 const {manualOriginalBand,manualQuoteChoices}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {separatedOriginal}=require('./fixtures/relay-review.cjs');
 const sent=message(code),scope={chat,displayCode:code,messageSha256:digest(sent),bookingDate:'2027-01-02',startTime:'09:00'};
 for(const text of [sent+' ',sent+'\n合成欄位',sent.replace('合成服務','另一服務'),sent]){
  const [target]=manualQuoteChoices(state([quote(text)]),scope);
  assert.ok(target);
  assert.equal(await manualOriginalBand(state([original(text)]),scope,target),null,'never infer first line from a multiline box');
  const box=await manualOriginalBand(state([separatedOriginal(text,43)]),scope,target);
  if(text!==sent)assert.equal(box,null,'two identical views cannot replace the server digest');
  else assert.deepEqual(box,{left:350,right:695,top:680,bottom:723});
 }
});

test('AC952-ORIGIN-02 no percentage crop from a multiline booking, no nameless, image-only or transient overlays',async()=>{
 const {formatRelayBooking}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const {separatedOriginal,band}=require('./fixtures/relay-review.cjs');
 const body=formatRelayBooking({bookingDate:'2027-01-02',startTime:'09:00',reference:'TEST-11223344',
  replyReference:ref,eventKind:'created',name:'合成顧客',phone:'0900000000',partySize:1,
  participants:[{position:1,items:[{serviceTitle:'合成多行項目'.repeat(22),quantity:1}]}]},
  {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 assert.match(body,/合成顧客\n電話：0900000000/);
 const exposed=original(body);
 const preview=node('image_preview','',[50,445,85,457]);
 const nameless=node('','',[360,683,395,695]);
 const split=()=>separatedOriginal(body,24);
 const overlap=split();overlap.children[0].children[1].boundsInScreen.top=699;
 const excess=split();excess.children[0].children[0].text+='\n合成顧客';
 const fake=split();fake.children[0].children[0].packageName='other.app';
 const shifted=split();shifted.children[0].children[0].boundsInScreen.bottom++;
 const samples=[band(40,442,348,68),band(350,680,345,Math.floor(360/body.split('\n').length))];
 for(const [label,options,frames] of [
   ['whole text with no line bounds',{after:state([exposed])},1],
   ['blank image overlay',{before:state([quote(body),preview])},0],
   ['unidentified overlay',{after:state([split(),nameless])},1],
   ['overlap',{after:state([overlap])},1],['disclose',{after:state([excess])},1],['foreign',{after:state([fake])},1],
   ['late overlay',{afterFrame:state([split(),nameless])},2],
   ['moving reference',{afterFrame:state([shifted])},2],
   ['text drift',{afterFrame:state([separatedOriginal(body.replace('合成顧客','合成新名'),24)])},2],
 ]){
  const r=await reviewService({before:state([quote(body)]),after:state([split()]),frames:samples,
   scope:{messageSha256:digest(body)},...options});
  assert.equal(r.status,409,label);
  assert.equal(r.frame,frames,label);
  assert.equal(r.stored,null,label);
  assert.equal(r.calls.at(-1),'release');
 }
});

test('AC952-ORIGIN-03 a title, OA profile text or syntactically valid reference cannot authorize a clipped native quote',async()=>{
 const profile=node('header_subtitle','@synthetic',[50,102,630,140]);
 const body=message(code);
 for(const visible of [body.slice(0,-1)+'…',body.slice(0,-1),body.split('\n')[0],body.slice(0,10)+'...',body.replace(code,code.slice(0,8))]){
  const r=await reviewService({before:state([profile,quote(visible)])});
  assert.equal(r.status,409);
  assert.equal(r.claims.length,0);assert.equal(r.frame,0);assert.equal(r.tapped,false);
  assert.equal(r.stored,null);assert.equal(r.calls.at(-1),'release');
 }
});

test('AC952-ORIGIN-04 the measured native heading excludes contact pixels even when the rest of the text wraps',async()=>{
 const {separatedOriginal,band}=require('./fixtures/relay-review.cjs');
 const b=message(code)+'\n預約人：合成測試\n電話：0900000000\n'+'換行'.repeat(200);
 const h=26,row=separatedOriginal(b,h);
 const bytes=png(5,(raw,stride)=>{
  for(let y=680;y<1040;y++){
   const offset=stride*y+1+350*3;
   raw.fill(y>=680+h?177:240,offset,offset+345*3);
   if(y>=684&&y<700)raw.fill(32,offset+12,offset+341*3);
  }
 });
 const r=await reviewService({before:state([quote(b)]),after:state([row]),
  scope:{messageSha256:digest(b)},frames:[band(40,442,348,68),bytes]});
 assert.equal(r.status,204);assert.equal(r.stored.second.height,h);
 const pixels=Buffer.from(r.stored.second.rgb,'base64');
 assert.deepEqual([...new Set(pixels)].sort(),[240,32]);
 assert.equal(pixels.includes(177),false);
});
