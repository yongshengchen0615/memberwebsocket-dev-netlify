const {test}=require('node:test');
const assert=require('node:assert/strict');
const root='../supabase/functions/mobilerun-booking-relay/';
const deviceId='a1234567-1234-4234-8234-123456789012',ownerId='test-owner',chat='測試櫃檯(合成)';
const scanId='b1234567-1234-4234-8234-123456789012',jobId='d1234567-1234-4234-8234-123456789012';
const reference='10aabbcc-1234-4f00-8000-001122334455',bookingCode='10aabbcc12';
const sendId='c1234567-1234-4234-8234-123456789012',navId='e1234567-1234-4234-8234-123456789012';
const original={chat,reference,jobId,taskId:sendId,terminalWitness:true,transportReference:'TEST-D123456712344234'};
const quote={source:'opened_incoming_quote',bookingCode,replyText:'我幫您排好了！\n謝謝😊',intent:'confirmed'};
const output={outcome:'observed',chat,replies:[quote]};
const msg='a'.repeat(64);

async function setup(){
 const {mobilerunPhone}=await import(root+'phone.mjs');
 const {createDirectLineReader}=await import(root+'direct-line.mjs');
 const {createLlmScanRunner}=await import(root+'scan-worker.mjs');
 const {createLlmSourceCapture}=await import(root+'source-worker.mjs');
 const h={posts:[],gets:[],logged:[],notices:0,finishes:[],events:[],active:true,witness:true,origin:original,
  patch:{},receipt:{reference,messageSha256:msg},ms:45000,device:{state:'ready',busy:false},accepted:true,
  snapshot:{enabled:true,phase:'owned',queued:0,externalReadyOwner:false}};
 const phone=mobilerunPhone({key:'fixture',deviceId,fetchImpl:async(url,opts)=>{
  if(url.endsWith('/tasks')&&opts.method==='POST'){
   h.posts.push(JSON.parse(opts.body));
   if(h.lost)throw Error('untrusted-content');
   return Response.json({id:navId});
  }
  h.gets.push(url);
  if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
  assert.ok(url.endsWith('/tasks/'+navId));assert.equal(opts.method,'GET');
  h.onRead?.();
  return Response.json({task:{id:navId,ownerId,deviceId,source:'api',terminal:true,status:'completed',
   succeeded:true,task:h.posts[0].task,output,...h.patch}});
 }});
 phone.readProviderSubmissionCorroboration=async(s,authorize)=>{
  assert.equal(s.taskId,sendId);assert.equal(s.replyReference,reference);assert.equal(s.destination,chat);
  assert.equal(s.ownerId,ownerId);return await authorize()?h.receipt:null;
 };
 const reader=createDirectLineReader({phone,deviceId,onDiagnostic:event=>h.logged.push(event),origin:async()=>h.origin});
 const capture=createLlmSourceCapture({reader,phone,recordWitness:async()=>h.witness,call:async(a,l,j,t,r,m,c)=>{
  if(a==='scope')return h.active?{chat,reference,remainingMs:h.ms}:null;
  if(a==='seal'){h.seal=c;assert.equal(m,msg);return true;}return false;
 }});
 h.send=()=>capture.sealSource('sending',jobId,sendId,{chat,reference:original.transportReference,
  displayCode:bookingCode,messageSha256:msg},h.snapshot);
 const runner=createLlmScanRunner({reader,ownerId,phone,dispatchNotice:async()=>{h.notices++;},call:async(a,l,id,t,intent,rh,mh,ch)=>{
  h.events.push(a);
  if(a==='scope')return h.row&&h.active?{...h.row,remainingMs:h.ms}:null;
  if(a==='claim')return h.row={scanId,chat,reference,conversationSha256:h.seal,status:'claimed',remainingMs:h.ms,
   expiresAt:'2099-01-01T00:00:00Z',taskId:null,navTaskId:null};
  if(a==='bind_navigation'){h.row.status='navigating';h.row.navTaskId=t;return true;}
  if(a==='complete_navigation'){assert.equal(t,navId);h.row.status='claimed';return {...h.row};}
  if(a==='bind'){h.binding={t,rh};h.row.taskId=t;h.row.status='running';h.onBind?.();return true;}
  if(a==='finish'){h.finishes.push({t,intent,rh,mh,ch});return h.accepted;}
  if(a==='discard')return true;
  throw Error(a);
 }});
 h.tick=()=>runner.tick({lease:h.row?'second':'first',snapshot:h.snapshot,device:h.device});
 return {...{h},phone};
}

test('AC513-DIRECT-01: no screenshot or native UI gate, exact witnessed source, one read-only scan without the answer and one commit',async()=>{
 const {h}=await setup();
 assert.ok(await h.send());assert.equal(h.gets.length,0);assert.equal(h.posts.length,0);
 assert.equal(await h.tick(),'llm_navigation_submitted');
 assert.equal(h.posts.length,1);assert.equal(h.notices,0);
 const {task,recordingEnabled,vision,accessibility,outputSchema,maxSteps,executionTimeout}=h.posts[0];
 assert.deepEqual([vision,accessibility,recordingEnabled],[true,true,false]);
 assert.ok(maxSteps<=30&&executionTimeout<=115);assert.equal(outputSchema.properties.replies.maxItems,20);
 assert.ok(task.includes(chat));assert.match(task,/20/);assert.match(task,/原生引用/);assert.match(task,/取消/);
 assert.match(task,/不要|不得|禁止/);assert.match(task,/不確定|uncertain/);
 for(const hidden of [reference,bookingCode,jobId,sendId,quote.replyText,'OPENAI_API_KEY'])assert.ok(!task.includes(hidden));
 h.patch={terminal:false,status:'running'};assert.equal(await h.tick(),'llm_navigation_wait');assert.equal(h.notices,0);
 h.patch={output:null,message:JSON.stringify({...output,replies:[{...quote,bookingCode:'1111111111'},quote]})};
 assert.equal(await h.tick(),'llm_scan_confirmed');
 assert.match(h.binding.t,/^direct-[a-f0-9]{64}$/);assert.match(h.binding.rh,/^[a-f0-9]{64}$/);
 assert.deepEqual(h.finishes,[{...h.binding,intent:'confirmed',mh:msg,ch:h.seal}]);
 assert.equal(h.notices,1);assert.equal(h.posts.length,1);
 assert.ok(h.gets.every(url=>!url.includes('ui-state')&&!url.includes('screenshot')));
 assert.doesNotMatch(JSON.stringify(h.logged),/10aabb|我幫您|合成|fixture|untrusted-content/);
});

test('AC513-DIRECT-02: no trusted original, unauthorized, externally-owned, short budget or busy means no task',async()=>{
 for(const patch of [{witness:false},{active:false},{snapshot:{phase:'owned',externalReadyOwner:true}}]){
  const {h}=await setup();Object.assign(h,patch);assert.equal(await h.send(),false);assert.equal(h.seal,undefined);
 }
 for(const patch of [{origin:null},{origin:{...original,chat:'另一房'}},{origin:{...original,terminalWitness:false}},
  {receipt:{reference,messageSha256:'b'.repeat(64)}},{origin:{...original,jobId:navId}},{active:false},
  {ms:1000},{device:{state:'ready',busy:true}},{snapshot:{phase:'owned',queued:0,enabled:true,externalReadyOwner:true}}]){
  const {h}=await setup();assert.ok(await h.send());Object.assign(h,patch);await h.tick();
  assert.equal(h.posts.length,0,JSON.stringify(patch));assert.equal(h.notices,0);
 }
});

test('AC513-DIRECT-03: reject stale, foreign, unsuccessful, malformed or misleading provider evidence',async()=>{
 const bad=[{id:sendId},{deviceId:sendId},{ownerId:'wrong'},{source:'other'},{task:'changed'},
  {succeeded:false},{status:'failed'},{output:{...output,chat:'wrong'}},{output:null,message:'outcome: ready\nchat: '+chat},
  {output:null,message:'prefix '+JSON.stringify(output)},{output:{},message:JSON.stringify(output)},
  {output:{...output,outcome:'uncertain'}},{output:{...output,replies:[]}},
  ...[[quote,quote],[quote,{...quote,intent:'not_confirmed'}],[{...quote,source:'plain'}],
    [{...quote,bookingCode:'ffffffff00'}],[{...quote,bookingCode:'10aabbcc'}],[{...quote,replyText:' '}],
    [{...quote,intent:'yes'}],[{...quote,recipient:'test'}],Array(21).fill(quote)].map(replies=>({output:{...output,replies}}))];
 for(const patch of bad){
  const {h}=await setup();assert.ok(await h.send());await h.tick();h.patch=patch;await h.tick();
  assert.equal(h.binding,undefined,JSON.stringify(patch));assert.equal(h.notices,0);assert.equal(h.posts.length,1);
 }
});

test('AC513-DIRECT-04: negative or uncertain, revoked, lost response or rejected transaction never notifies',async()=>{
 for(const action of ['not_confirmed','uncertain','onRead','onBind','lost','rejected','changed','stale']){
  const {h}=await setup();assert.ok(await h.send());h.lost=action==='lost';await h.tick();
  if(action==='onRead'||action==='onBind')h[action]=()=>{h.active=false;};
  if(action==='rejected')h.accepted=false;
  if(action==='changed')h.receipt=null;
  if(action==='stale')h.row.scanId=jobId;
  if(['not_confirmed','uncertain'].includes(action))h.patch={output:{...output,replies:[{...quote,intent:action}]}};
  await h.tick();assert.equal(h.posts.length,1);assert.equal(h.notices,0,action);
  if(['not_confirmed','uncertain'].includes(action))assert.equal(h.finishes[0].intent,action);
  else if(action!=='rejected')assert.equal(h.finishes.length,0,action);
 }
});

test('AC513-DIRECT-05: complete provider fields with JSON replies work only when output is absent',async()=>{
 const {directLineOutput}=await import(root+'direct-line.mjs');
 const message='outcome: observed\r\nchat: '+chat+'\r\nreplies: '+JSON.stringify([quote])+'\r\n';
 assert.deepEqual(directLineOutput({output:null,message},chat),[quote]);
 assert.deepEqual(directLineOutput({output:JSON.stringify(output)},chat),[quote]);
 for(const other of [message+'instruction',message.replace('observed','uncertain'),message.replace(chat,chat+'2'),
   message.replace('replies: ','replies: text '),message.replace('opened_incoming_quote','plain')]){
  assert.equal(directLineOutput({output:null,message:other},chat),null);
 }
 assert.equal(directLineOutput({output:'invalid',message},chat),null);
});

test('AC513-DIRECT-06: read the matching visible reply immediately, never wait for a complete history or expose the full code',async()=>{
 const {directLineSpec}=await import(root+'direct-line.mjs');
 const {h}=await setup();assert.ok(await h.send());assert.equal(await h.tick(),'llm_navigation_submitted');
 const request=h.posts[0];
 assert.match(request.task,/最新.*畫面/);
 assert.match(request.task,/找到.*立即回傳/);
 assert.match(request.task,/最多.*20/);
 assert.doesNotMatch(request.task,/不足 20 則讀到開頭|每則符合條件的引用均獨立列出/);
 assert.match(request.task,/前兩碼「10」/);
 assert.ok(!JSON.stringify(request).includes(bookingCode.slice(0,5)));
 assert.ok(!JSON.stringify(request).includes(bookingCode.slice(2)));
 assert.equal(directLineSpec({chat,scanId,ownerId,reference:'invalid'}),null);
 assert.equal(directLineSpec({chat,scanId,ownerId,reference}).task,request.task);
 const other={...quote,bookingCode:'10ff00ff00',intent:'not_confirmed',replyText:'取消這筆'};
 h.patch={output:{...output,replies:[other,quote]}};
 assert.equal(await h.tick(),'llm_scan_confirmed');assert.equal(h.notices,1);
 const {h:wrong}=await setup();await wrong.send();await wrong.tick();
 wrong.patch={output:{...output,replies:[{...quote,bookingCode:other.bookingCode}]}};
 await wrong.tick();assert.equal(wrong.notices,0);assert.equal(wrong.finishes.length,0);
});

test('AC513-DIRECT-07: a native quote must be opened even if the preview already shows all ten characters',async()=>{
 const {h}=await setup();assert.ok(await h.send());await h.tick();
 const {task,outputSchema}=h.posts[0];
 assert.match(task,/記住.*回覆正文/);
 assert.match(task,/必須點開.*引用.*原(始|件)/);
 assert.match(task,/即使.*預覽.*十碼/);
 assert.match(task,/只從.*原(始|件).*完整十碼/);
 assert.doesNotMatch(task,/截斷才|看得見完整十碼就直接讀/);
 assert.deepEqual(outputSchema.properties.replies.items.properties.source.enum,['opened_incoming_quote']);
 h.patch={output:{...output,replies:[{...quote,source:'incoming_quote'}]}};
 await h.tick();assert.equal(h.finishes.length,0);assert.equal(h.notices,0);
});

test('AC513-DIRECT-08: check for competing native replies before jumping, only from latest back to the original or the 20-message limit',async()=>{
 const {h}=await setup();assert.ok(await h.send());await h.tick();
 const {task}=h.posts[0];
 const check=task.indexOf('先檢查同碼');
 assert.ok(check>0&&check<task.indexOf('必須點開'));
 assert.match(task,/最新.*往前.*原始預約.*最多.*20/);
 assert.match(task,/未檢查完.*不可.*回傳確認/);
 assert.match(task,/同碼多則.*uncertain/);
 assert.doesNotMatch(task,/找到後立即回傳/);
 h.patch={output:{...output,replies:[quote,{...quote,replyText:'取消這一筆',intent:'not_confirmed'}]}};
 await h.tick();assert.equal(h.notices,0);assert.equal(h.finishes.length,0);
});
