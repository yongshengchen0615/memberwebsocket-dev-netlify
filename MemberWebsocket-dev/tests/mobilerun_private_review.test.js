const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const modulePath='../supabase/functions/mobilerun-booking-relay/private-review.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const wiped=images=>Object.values(images).every(image=>image.rgb.every(n=>n===0));

async function fixture(){
  const {createPrivateReview}=await import(modulePath);
  const scope=Object.fromEntries(['tenantId','destinationId','routeEpoch','deviceId','leaseId','jobId','operationId']
    .map(field=>[field,randomUUID()]));
  const now=Date.now();
  scope.expiresAt=now+45000;
  const image=(kind,n)=>({kind,operationId:scope.operationId,width:4,height:2,rgb:new Uint8Array(24).fill(n)});
  const images={reply:image('reply',6),original:image('original',9)};
  const frame=({kind,rgb})=>({stage:kind,cropSha256:hash(rgb),cropWidth:4,cropHeight:2,
    firstRead:randomUUID(),secondRead:randomUUID(),jumpId:kind==='reply'?null:randomUUID()});
  const source={...scope,bookingId:randomUUID(),reference:randomUUID(),messageSha256:hash('original'),
    replyId:'reply',quotedId:'original',originalId:'original',roomId:'room',capturedAt:now-5,
    roomKey:hash('room'),rootKey:hash('root'),authorizationVersion:hash('version'),retainUntil:now+10000,
    reply:frame(images.reply),original:frame(images.original)};
  const actor='system:line-quoted-reply';
  const confirmation={operationId:source.operationId,jobId:source.jobId,tenantId:source.tenantId,
    bookingId:source.bookingId,reference:source.reference,routeEpoch:source.routeEpoch,
    status:'confirmed',confirmedBy:actor,confirmedAt:now,updatedAt:now,
    audit:{id:'9007199254740993',actorLineUserId:actor,actorRole:'system',action:'BOOKING_CONFIRMED',
      targetType:'booking',targetId:source.bookingId,result:'success',previousStatus:'pending',source:'line-quoted-reply'}};
  const viewer={},events=[],controller=new AbortController();
  const state={current(phase,ctx){
    events.push(phase);
    return {source,live:true,exclusive:true,authorizedRetention:true,framesVerified:true,
      pendingLease:phase==='stage',confirmation:phase==='stage'?null:confirmation,
      viewerKey:ctx===viewer?source.rootKey:null};
  }};
  const review=createPrivateReview((...args)=>state.current(...args),controller.signal);
  const stage=()=>review.stage(scope,images);
  async function published(){
    assert.equal(await stage(),true);
    assert.equal(review.publish(),true);
    const response=review.list(viewer);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const {items,...common}=await response.json();
    assert.equal(items.length,1);
    return {...common,...items[0]};
  }
  return {scope,images,viewer,controller,state,source,events,confirmation,review,stage,published};
}

test('AC-952-HOLD-01: a single masked pair stays private until bound to the actual system confirmation',async()=>{
  const {review,published,source,images,viewer,events}=await fixture();
  const chosen=await published();
  assert.ok(wiped(images));
  const {tenantId,roomKey,authorizationVersion,operationId,capturedAt,retainUntil:expiresAt}=source;
  assert.deepEqual(chosen,{tenantId,roomKey,authorizationVersion,operationId,roomNumber:1,capturedAt,expiresAt,missing:null});
  const response=review.detail(viewer,chosen);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const crop=n=>({width:4,height:2,rgb:Buffer.alloc(24,n).toString('base64')});
  assert.deepEqual(await response.json(),{...chosen,first:crop(6),second:crop(9)});
  assert.deepEqual(events,['stage','stage','publish','list','detail']);
  assert.equal(review.clear(),true);
  assert.equal(review.detail(viewer,chosen),null);
  assert.equal(review.publish(),false);
});

test('AC-952-HOLD-02: no half pair, mixed frames, expired or unsupported custody',async()=>{
  for(const change of [
    f=>delete f.images.reply,f=>f.images.original.rgb[4]++,f=>f.images.original.width=5,
    f=>f.images.original.rgb=f.images.reply.rgb.slice(),f=>f.images.reply.operationId=randomUUID(),
    f=>[f.images.reply.rgb,f.images.original.rgb]=[f.images.original.rgb,f.images.reply.rgb],
    f=>f.source.original.jumpId=null,f=>f.source.reply.firstRead=f.source.original.secondRead,
    f=>f.source.originalId='other',f=>f.source.reference='1234567890',f=>f.source.jobId=randomUUID(),
    f=>delete f.source.rootKey,f=>f.source.retainUntil=Date.now(),f=>f.controller.abort(),
    f=>f.state.current=()=>null,f=>f.state.current=()=>{throw Error('busy');},
  ]){
    const f=await fixture();
    change(f);
    assert.equal(await f.stage(),false);
    assert.ok(wiped(f.images));
    assert.equal(f.review.publish(),false);
    assert.equal(f.review.list(f.viewer),null);
  }
  for(const field of ['exclusive','live','authorizedRetention','framesVerified','pendingLease']){
    const f=await fixture(),read=f.state.current;
    f.state.current=(...args)=>({...read(...args),[field]:false});
    assert.equal(await f.stage(),false);
    assert.ok(wiped(f.images));
  }
});

test('AC-952-HOLD-03: a nearby audit or status alone cannot publish, and viewing never confirms',async()=>{
  for(const change of [
    c=>delete c.audit,c=>c.audit.id=1,c=>c.audit.id='0',c=>c.audit.source='management-confirmation',
    c=>c.audit.actorRole='admin',c=>c.audit.targetId=randomUUID(),c=>c.audit.previousStatus='confirmed',
    c=>c.audit.action='OTHER',c=>c.audit.result='failed',c=>c.status='cancelled',
    c=>c.operationId=randomUUID(),c=>c.reference=randomUUID(),c=>c.jobId=randomUUID(),c=>c.tenantId=randomUUID(),
    c=>c.routeEpoch=randomUUID(),c=>c.bookingId=randomUUID(),c=>c.confirmedBy='admin',c=>c.confirmedAt=0,
  ]){
    const f=await fixture();
    assert.ok(await f.stage());
    assert.equal(f.review.list(f.viewer),null);
    change(f.confirmation);
    assert.equal(f.review.publish(),false);
    assert.equal(f.review.list(f.viewer),null);
    assert.equal(f.review.clear(),true);
  }
});

test('AC-952-HOLD-04: each list and detail rechecks live authority, immutable route, original and audit',async()=>{
  for(const change of [
    ...['tenantId','destinationId','routeEpoch','jobId','deviceId','leaseId','reference','bookingId','operationId']
      .map(key=>f=>f.source[key]=randomUUID()),
    ...['roomKey','rootKey','authorizationVersion','messageSha256'].map(key=>f=>f.source[key]=hash('rotated')),
    f=>f.source.original.jumpId=randomUUID(),f=>f.source.original.cropSha256=hash('changed'),
    f=>f.source.retainUntil++,f=>f.confirmation.updatedAt--,f=>f.confirmation.status='cancelled',
    f=>f.confirmation.audit.id='9007199254740992',f=>f.state.current=()=>{throw Error('busy');},
  ]){
    const f=await fixture(),chosen=await f.published();
    change(f);
    assert.equal(f.review.detail(f.viewer,chosen),null);
    assert.equal(f.review.list(f.viewer),null);
    assert.equal(f.review.clear(),true);
  }
});

test('AC-952-HOLD-05: no other viewer, stale selection or substitution from another operation',async()=>{
  for(const field of ['roomKey','authorizationVersion','tenantId','operationId','capturedAt','expiresAt','missing']){
    const a=await fixture(),b=await fixture();
    const chosen=await a.published();
    await b.published();
    assert.equal(a.review.detail(a.viewer,{...chosen,[field]:null===chosen[field]?'second':'changed'}),null);
    assert.equal(b.review.detail(b.viewer,chosen),null);
    a.review.clear();b.review.clear();
  }
  const f=await fixture();
  await f.published();
  assert.equal(f.review.list({}),null);
  assert.equal(f.review.clear(),true);
});

test('AC-952-HOLD-06: revocation during hashing, reading and after publication destroys both owned buffers',async()=>{
  for(const moment of ['hash','read','after']){
    const f=await fixture();
    if(moment==='hash'){
      const pending=f.stage();
      f.controller.abort();
      assert.equal(await pending,false);
    }else{
      const chosen=await f.published(),read=f.state.current;
      if(moment==='read')f.state.current=(...args)=>{const value=read(...args);f.controller.abort();return value;};
      else f.controller.abort();
      assert.equal(f.review.detail(f.viewer,chosen),null);
    }
    assert.ok(wiped(f.images));
    assert.equal(f.review.clear(),true);
    assert.equal(f.review.list(f.viewer),null);
    assert.equal(f.review.publish(),false);
  }
});

test('AC-952-HOLD-07: bound even a longer retention by collection time, actively expire while idle',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  t.after(()=>t.mock.timers.reset());
  const f=await fixture();
  f.source.retainUntil=Date.now()+60000;
  const chosen=await f.published(),count=f.events.length;
  assert.equal(chosen.expiresAt,chosen.capturedAt+30000);
  t.mock.timers.tick(30000);
  assert.equal(f.review.detail(f.viewer,chosen),null);
  assert.equal(f.events.length,count);
  assert.equal(f.review.clear(),true);
});

test('AC-952-HOLD-08: cannot overwrite a staged operation, enter twice or renew a revoked slot',async()=>{
  const a=await fixture(),b=await fixture();
  const pending=a.stage();
  assert.equal(await a.review.stage(b.scope,b.images),false);
  assert.ok(wiped(b.images));
  assert.ok(await pending);
  const copy=await fixture();
  assert.equal(await a.review.stage(copy.scope,copy.images),false);
  assert.ok(wiped(copy.images));
  assert.ok(a.review.publish());
  assert.equal(a.review.publish(),false);
  const {items}=await a.review.list(a.viewer).json();
  assert.equal(items[0].operationId,a.scope.operationId);
  a.controller.abort();
  assert.equal(a.review.list(a.viewer),null);
});

test('AC-952-HOLD-09: no conflicting fields or still-pending lease at publication',async()=>{
  for(const change of [
    f=>f.source.original.operationId=randomUUID(),f=>f.source.reply.roomId='unrelated',
    f=>f.source.ownerId='other',f=>f.confirmation.audit.jobId=randomUUID(),
    f=>f.confirmation.replyId=randomUUID(),f=>{const read=f.state.current;
      f.state.current=(...args)=>({...read(...args),pendingLease:true});},
  ]){
    const f=await fixture();
    change(f);
    try{assert.equal(await f.stage()&&f.review.publish(),false);}
    finally{f.review.clear();}
  }
});

test('AC-952-HOLD-10: live authority must survive both checks and cannot grant asynchronously',async()=>{
  for(const change of [
    f=>{const read=f.state.current;f.state.current=(...args)=>Promise.resolve(read(...args));},
    f=>{const read=f.state.current;f.state.current=(...args)=>{
      if(f.events.length)f.source.rootKey=hash('different');
      return read(...args);
    };},
  ]){
    const f=await fixture();
    change(f);
    assert.equal(await f.stage(),false);
    assert.equal(f.review.publish(),false);
    assert.ok(wiped(f.images));
  }
});

test('AC-952-HOLD-11: actual private copies are both zero before any further read on abort or timeout',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  t.after(()=>t.mock.timers.reset());
  for(const end of ['idle','abort','clear','audit','failure']){
    const f=await fixture(),owned=[],digest=crypto.subtle.digest;
    if(end==='failure')f.images.original.rgb[0]++;
    let pending;
    try{
      crypto.subtle.digest=function(method,bytes){owned.push(bytes);return digest.call(this,method,bytes);};
      pending=f.stage();
    }finally{crypto.subtle.digest=digest;}
    assert.equal(owned.length,2);
    assert.ok(wiped(f.images));
    assert.equal(await pending,end!=='failure');
    if(end!=='failure'){
      assert.ok(owned.every(bytes=>bytes.some(n=>n!==0)));
      if(end==='audit'){
        f.confirmation.audit.id='0';
        assert.equal(f.review.publish(),false);
      }else{
        assert.ok(f.review.publish());
        if(end==='abort')f.controller.abort();
        if(end==='clear')assert.equal(f.review.clear(),true);
        if(end==='idle')t.mock.timers.tick(10000);
      }
    }
    assert.ok(owned.every(bytes=>bytes.length===24&&bytes.every(n=>n===0)));
    assert.equal(f.review.list(f.viewer),null);
  }
});

test('AC-952-HOLD-12: require a fresh verified principal on detail independently of a valid list',async()=>{
  const a=await fixture(),choice=await a.published(),before=a.events.length;
  assert.equal(a.review.detail({},choice),null);
  assert.equal(a.events.length,before+1);
  const b=await fixture();
  assert.ok(await b.stage()&&b.review.publish());
  const {tenantId,roomKey,authorizationVersion,operationId,capturedAt,retainUntil:expiresAt}=b.source;
  try{
    assert.equal(b.review.detail(b.viewer,{tenantId,roomKey,authorizationVersion,operationId,
      capturedAt,expiresAt,missing:null,roomNumber:1}),null);
  }finally{b.review.clear();}
});

test('AC-952-HOLD-13: a public selector can never be the private owner key, and no signal means no custody',async()=>{
  const {createPrivateReview}=await import(modulePath);
  for(const key of ['roomKey','authorizationVersion','messageSha256']){
    const f=await fixture();
    f.source.rootKey=f.source[key];
    assert.equal(await f.stage(),false);
    assert.ok(wiped(f.images));
  }
  const f=await fixture();
  assert.equal(await createPrivateReview(f.state.current).stage(f.scope,f.images),false);
  assert.ok(wiped(f.images));
});

test('AC-952-HOLD-14: exact maximum pixels stay ordered across base64 chunks and expire with the lease',async()=>{
  const f=await fixture();
  f.scope.expiresAt=f.source.expiresAt=Date.now()+5000;
  const expected=[];
  for(const [index,image] of Object.values(f.images).entries()){
    const frame=f.source[image.kind];
    frame.cropWidth=image.width=400;
    frame.cropHeight=image.height=400;
    image.rgb=Uint8Array.from({length:480000},(_,i)=>(i+index)%251);
    frame.cropSha256=hash(image.rgb);
    expected.push(Buffer.from(image.rgb).toString('base64'));
  }
  const chosen=await f.published();
  assert.equal(chosen.expiresAt,f.scope.expiresAt);
  try{
    const {first,second}=await f.review.detail(f.viewer,chosen).json();
    assert.ok(first.rgb===expected[0]&&second.rgb===expected[1]);
  }finally{assert.equal(f.review.clear(),true);}
});
