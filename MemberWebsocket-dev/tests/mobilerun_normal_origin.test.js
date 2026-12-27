const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const dir='../supabase/functions/mobilerun-booking-relay/';
const load=()=>import(dir+'normal-origin.mjs');
const now=1_800_000_000_000,minute=60_000;
const ids=['tenantId','bookingId','destinationId','jobId','reference','routeEpoch','authorityVersion',
  'recipientVersion','settingsVersion','deviceId','senderId','accountId','roomId','nativeId','taskId','version'];
const limits=['confirmUntil','grantUntil','routeUntil','memberUntil','retainUntil','sourceUntil'];
const generated=names=>Object.fromEntries(names.map(k=>[k,id()]));
async function fixture(){
  const {formatRelayBooking}=await import(dir+'queue.mjs');
  const row={...generated(ids),bookingVersion:'2026-12-27T02:01:32.217533Z',
    ...Object.fromEntries(limits.map((k,i)=>[k,now+(130+i)*minute])),
    submittedAt:now,grantFrom:now-1,mode:'normal',enabled:true,routeCurrent:true,dedicated:true,recipientCurrent:true,
    tenantActive:true,sourceCurrent:true,authorityCurrent:true,contactAllowed:true,uniqueReference:true,bookingStatus:'pending',eventKind:'created',
    cancelled:false,cancellationPending:false,confirmed:false,notice:'absent',attempt:'none',pendingWake:null,
    status:'submitting',leaseId:id(),leaseUntil:now+12_000,firstSubmission:true,
    dueAt:now+120*minute,checkBudgetMs:3*minute};
  const body=formatRelayBooking({eventKind:'created',replyReference:row.reference,bookingDate:'2026-12-30',
    startTime:'10:30',name:'合成測試',phone:'0900000000',reference:'TEST-00110022',partySize:1,
    participants:[{position:1,gender:'female',technicianName:'10',items:[{serviceTitle:'測試60分',quantity:1}]}]},
    {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
  const reply=id();
  // Synthetic oracles only. No credential, service, persistent data or actual native proof.
  const calls=[],buffers=[];
  let context;
  const check=meta=>JSON.stringify(meta)===context;
  const same=bytes=>{buffers.push(bytes);return new TextDecoder().decode(bytes)===body;};
  const tag=new Uint8Array(32).fill(91);
  const auth={
    sent(meta,data){calls.push('sent');return meta.nativeId===row.nativeId&&same(data);},
    seal(meta,data){calls.push('seal');if(!same(data))return null;context=JSON.stringify(meta);return tag.slice();},
    valid(meta,value){calls.push('valid');return check(meta)&&value.length===32&&value.every(x=>x===91);},
    quoted(meta,replyId,data){calls.push('quoted');return check(meta)&&replyId===reply&&same(data);},
    currentQuote(meta,replyId,at){return check(meta)&&replyId===reply&&at>=now;},
    matches(meta,value,data){calls.push('matches');return this.valid(meta,value)&&same(data);},
  };
  return {row,body,reply,auth,calls,buffers};
}
async function submitted(){
  const {prepareNormalSubmission}=await load();
  const f=await fixture(),{row,body,auth}=f;
  const receipt=prepareNormalSubmission(row,body,auth,now);
  const binding=receipt.take({...row},now+1);
  const sent={...row,status:'sent',firstSubmission:false,leaseId:id(),leaseUntil:now+122*minute};
  return {...f,binding,sent};
}
test('AC-952-BIND-01 one original ordinary submission, short private record and strict scheduler projection',async()=>{
  const {normalProjection}=await load();
  const {binding,sent,body,buffers}=await submitted();
  assert.deepEqual(Object.keys(binding).sort(),['expiresAt','proof','submittedAt','version']);
  assert.equal(binding.expiresAt,now+130*minute);
  assert.equal(binding.proof.length,32);
  assert.doesNotMatch(JSON.stringify(binding),/合成|0900000000|預約識別碼/);
  assert.ok(body.includes('合成測試'));
  assert.ok(buffers.length>=2&&buffers.every(b=>b.every(x=>x===0)));
  assert.equal(normalProjection(sent,binding,undefined,now+10),null);
});
test('AC-952-BIND-02 first protected receipt only, no prefix, old trial, replay or later reconstruction',async()=>{
  const {prepareNormalSubmission}=await load();
  const {row,body,auth,calls}=await fixture();
  for(const patch of [{status:'running'},{status:'sent'},{firstSubmission:false},{mode:'trial'},
    {eventKind:'cancelled'},{enabled:false},{leaseUntil:now},{grantFrom:now+1},{uniqueReference:false},
    {bookingVersion:'2026-12-27T02:01:32.217Z'},{bookingVersion:'2026-02-30T01:01:01.000000Z'},
    {reference:row.reference.slice(0,10)},{contactAllowed:false},{dedicated:false},{tenantActive:false},
    {recipientCurrent:false},{routeCurrent:false},{attempt:'unknown'},{notice:'pending'},{pendingWake:id()},
    {grantUntil:now},{retainUntil:null},{sourceUntil:undefined},{submittedAt:now+1},{leaseId:null},
    ...ids.map(k=>({[k]:undefined}))]){
    assert.equal(prepareNormalSubmission({...row,...patch},body,auth,now),null,JSON.stringify(patch));
  }
  for(const text of [body.split('\n')[0],body.trimStart().slice(1),body+'\uD800',null,'']){
    assert.equal(prepareNormalSubmission(row,text,auth,now),null);
  }
  assert.deepEqual(calls,[]);
});
test('AC-952-BIND-03 no trusted authority means no token, exceptions and async verdicts cannot pass',async()=>{
  const {prepareNormalSubmission}=await load();
  for(const bad of [null,{}, {sent:()=>false},{sent:()=>Promise.resolve(true)},{seal:()=>new Uint8Array(31)},
    {seal:()=>new Uint8Array(32)},{seal:()=> 'a'.repeat(64)},{seal:()=>{throw Error('synthetic');}},
    {valid:()=>false},{valid:()=>Promise.resolve(true)}]){
    const {row,body,auth,buffers}=await fixture();
    const candidate=prepareNormalSubmission(row,body,bad==null||!Object.keys(bad).length?bad:{...auth,...bad},now);
    assert.equal(candidate?.take({...row},now+1)??null,null);
    assert.ok(buffers.every(b=>b.every(x=>x===0)));
  }
});
test('AC-952-BIND-04 a second locked read consumes the proposal even on stale state',async()=>{
  const {prepareNormalSubmission}=await load();
  for(const patch of [{firstSubmission:false},{leaseId:id()},{bookingVersion:'2026-12-27T02:01:32.217534Z'},
    {routeEpoch:id()},{confirmed:true},{memberUntil:now+100},{status:'running'},{taskId:id()},{grantFrom:now+1}]){
    const {row,body,auth}=await fixture(),p=prepareNormalSubmission(row,body,auth,now);
    assert.equal(p.take({...row,...patch},now+1),null);
    assert.equal(p.take({...row},now+2),null);
  }
  for(const t of [now-1,now+12000,NaN]){
    const {row,body,auth}=await fixture();
    assert.equal(prepareNormalSubmission(row,body,auth,now).take({...row},t),null);
  }
  const {row,body,auth}=await fixture(),p=prepareNormalSubmission(row,body,auth,now);
  assert.equal(p.take(row,now+1),null);
  const once=prepareNormalSubmission(row,body,auth,now);
  assert.ok(once.take({...row},now+1));
  assert.equal(once.take({...row},now+2),null);
});

test('AC-952-BIND-05 all limits are exclusive, never refresh or extend at read time',async()=>{
  const {prepareNormalSubmission,normalProjection}=await load();
  for(const field of limits){
    const {row,body,auth}=await fixture(),end=now+125*minute;
    row[field]=end;
    const binding=prepareNormalSubmission(row,body,auth,now).take({...row},now+1);
    assert.equal(binding.expiresAt,end);
    const r={...row,status:'sent',firstSubmission:false,leaseUntil:end+minute};
    assert.equal(normalProjection(r,binding,auth,end-1)?.expiresAt,end);
    assert.equal(normalProjection(r,binding,auth,end),null);
    assert.equal(normalProjection({...r,[field]:end+minute},binding,auth,end),null);
    assert.equal(normalProjection({...r,[field]:end-1},binding,auth,end-1),null);
    assert.equal(normalProjection(r,{...binding,expiresAt:end+minute},auth,end-1),null);
  }
});
test('AC-952-BIND-06 cold-start pass requires a known budget strictly inside the real deadline',async()=>{
  const {planNormalWake}=await load();
  const {sent,binding,auth}=await submitted();
  assert.equal(planNormalWake(sent,binding,auth,sent.dueAt)?.version,sent.version);
  assert.equal(planNormalWake(sent,binding,auth,sent.dueAt-1),null);
  for(const checkBudgetMs of [0,undefined,null,NaN,0.2,10*minute,Number.MAX_SAFE_INTEGER]){
    assert.equal(planNormalWake({...sent,checkBudgetMs},binding,auth,sent.dueAt),null);
  }
  assert.equal(planNormalWake(sent,binding,auth,sent.dueAt+7*minute),null);
  assert.equal(planNormalWake({...sent,pendingWake:id()},binding,auth,sent.dueAt),null);
});
test('AC-952-BIND-07 same store, room, source, provider task, original version and member are mandatory',async()=>{
  const {normalProjection}=await load();
  const {sent,binding,auth}=await submitted(),at=now+minute;
  const projection=normalProjection(sent,binding,auth,at);
  const {tenantId,destinationId,routeEpoch,jobId,bookingId,reference,bookingVersion,version,submittedAt}=sent;
  assert.deepEqual(projection,{kind:'normal',tenantId,destinationId,routeEpoch,jobId,bookingId,reference,
    bookingVersion,version,submittedAt,expiresAt:binding.expiresAt});
  assert.ok(Object.isFrozen(projection));
  for(const patch of [...ids.map(k=>({[k]:id()})),{submittedAt:now+1},{reference:reference.slice(0,14)+id().slice(14)},
    {bookingVersion:'2026-12-27T02:01:32.217534Z'},{status:'running'},{status:'review'},{status:'submitting'},
    {bookingStatus:'confirmed'},{confirmed:true},{cancelled:true},{cancellationPending:true},{notice:'unknown'},
    {recipientCurrent:false},{routeCurrent:false},{grantFrom:now+1},{enabled:false},{uniqueReference:false},
    {contactAllowed:false},{firstSubmission:true},{attempt:'in_flight'},{attempt:'unknown'},{leaseUntil:at}]){
    assert.equal(normalProjection({...sent,...patch},binding,auth,at),null,JSON.stringify(patch));
  }
  for(const corrupt of [undefined,null,{...binding,extra:'plaintext'},{...binding,version:id()},
    {...binding,submittedAt:now+1},{...binding,proof:new Uint8Array(32).fill(2)}]){
    assert.equal(normalProjection(sent,corrupt,auth,at),null);
  }
});
test('AC-952-BIND-08 exact original UTF-8 and independent native quote are both necessary',async()=>{
  const {prepareNormalQuote}=await load();
  const {sent,binding,auth,reply,body,buffers}=await submitted(),at=now+minute;
  const prepare=(text,adapter=auth,r=reply)=>prepareNormalQuote(sent,binding,r,text,adapter,at);
  const candidate=prepare(body);
  assert.equal(candidate.take({...sent},structuredClone(binding),at+1)?.version,binding.version);
  assert.equal(candidate.take({...sent},structuredClone(binding),at+2),null);
  for(const other of [null,id(),sent.nativeId])assert.equal(prepare(body,auth,other),null);
  for(const text of [body+'\n',body.replaceAll('\n','\r\n'),body.replace('合成測試','合成樣本'),body.slice(0,20)]){
    assert.equal(prepare(text,{...auth,quoted:()=>true}),null);
  }
  for(const patch of [{quoted:()=>false},{quoted:undefined},{matches:()=>false},{matches:()=>1},
    {quoted:()=>{throw Error('synthetic');}},{valid:()=>false}]){
    assert.equal(prepare(body,{...auth,...patch}),null);
  }
  assert.ok(buffers.every(b=>b.every(x=>x===0)));
});
test('AC-952-BIND-09 expire, revoke, cancel or spend in a different room during the read',async()=>{
  const {prepareNormalQuote}=await load();
  const {sent,binding,auth,reply,body}=await submitted();
  const at=now+minute;
  const prepare=()=>prepareNormalQuote(sent,binding,reply,body,auth,at);
  for(const patch of [{cancelled:true},{confirmed:true},{contactAllowed:false},{memberUntil:at+1},
    {recipientVersion:id()},{authorityVersion:id()},{attempt:'unknown'},{attempt:'in_flight'},
    {notice:'queued'},{leaseId:id()},{status:'review'}]){
    const candidate=prepare();
    assert.equal(candidate.take({...sent,...patch},structuredClone(binding),at+1),null);
    assert.equal(candidate.take({...sent},structuredClone(binding),at+2),null);
  }
  assert.equal(prepare().take({...sent},null,at+1),null);
  assert.equal(prepare().take({...sent},binding,at+1),null);
  assert.equal(prepare().take({...sent},structuredClone(binding),binding.expiresAt),null);
  const read=prepare(),old=auth.currentQuote;
  auth.currentQuote=()=>false;
  assert.equal(read.take({...sent},structuredClone(binding),at+2),null);
  auth.currentQuote=old;
  const stale=prepare();
  auth.valid=()=>false;
  assert.equal(stale.take({...sent},structuredClone(binding),at+2),null);
});
test('AC-952-BIND-10 retention disposes evidence and unstarted wakes without resetting delivery fences',async()=>{
  const {normalRetention}=await load();
  const {sent,binding,auth}=await submitted();
  const at=now+minute;
  for(const status of ['running','sent']){
    assert.equal(normalRetention({...sent,status},binding,at,auth),'keep');
  }
  for(const patch of [{cancelled:true},{cancellationPending:true},{confirmed:true},{recipientCurrent:false},
    {bookingStatus:'confirmed'},{mode:'trial'},{enabled:false},{contactAllowed:false},{routeCurrent:false},
    {status:'review'},{notice:'delivered'},{grantUntil:at},{memberUntil:at},{retainUntil:at}]){
    assert.equal(normalRetention({...sent,...patch},binding,at,auth),'erase-and-release-unstarted');
    for(const attempt of ['in_flight','unknown',null]){
      assert.equal(normalRetention({...sent,...patch,attempt},binding,at,auth),'erase-keep-fence');
    }
  }
  assert.equal(normalRetention(sent,binding,binding.expiresAt,auth),'erase-and-release-unstarted');
  assert.equal(normalRetention({...sent,attempt:'unknown'},binding,at,auth),'erase-keep-fence');
  assert.equal(normalRetention({...sent,attempt:'in_flight'},binding,at,auth),'keep');
  assert.equal(normalRetention({...sent,attempt:'in_flight'},binding,binding.expiresAt,auth),'erase-keep-fence');
});

test('AC-952-BIND-11 renewing the lease cannot extend a previously issued proposal',async()=>{
  const {prepareNormalSubmission,prepareNormalQuote}=await load();
  const {row,body,auth,sent,binding,reply}=await submitted();
  const submit=prepareNormalSubmission(row,body,auth,now);
  assert.equal(submit.take({...row,leaseUntil:row.leaseUntil+minute},row.leaseUntil),null);
  const quote=prepareNormalQuote(sent,binding,reply,body,auth,now+1);
  assert.equal(quote.take({...sent,leaseUntil:sent.leaseUntil+minute},structuredClone(binding),sent.leaseUntil),null);
});
test('AC-952-BIND-12 the adapter transfers its token, and the caller can discard any unused proposal',async()=>{
  const {prepareNormalSubmission}=await load();
  const {row,body,auth}=await fixture();
  let transfer;
  const cap={...auth,seal(...args){transfer=auth.seal(...args);return transfer;}};
  const unused=prepareNormalSubmission(row,body,cap,now);
  assert.ok(transfer.every(x=>x===0));
  unused.dispose();
  unused.dispose();
  assert.equal(unused.take({...row},now+1),null);
  const another=prepareNormalSubmission(row,body,cap,now);
  const value=another.take({...row},now+1);
  another.dispose();
  assert.ok(transfer.every(x=>x===0));
  assert.ok(value.proof.every(x=>x===91));
});
test('AC-952-BIND-13 rotation or an unverified record cannot survive the state transaction',async()=>{
  const {normalRetention}=await load();
  const {sent,binding,auth}=await submitted(),at=now+minute;
  for(const key of ids){
    assert.equal(normalRetention({...sent,[key]:id()},binding,at,auth),'erase-and-release-unstarted');
  }
  for(const patch of [{sourceCurrent:false},{authorityCurrent:false},{grantUntil:sent.grantUntil+1}]){
    assert.equal(normalRetention({...sent,...patch,attempt:'in_flight'},binding,at,auth),'erase-keep-fence');
  }
  assert.equal(normalRetention(sent,{...binding,proof:new Uint8Array(32).fill(17)},at,auth),'erase-and-release-unstarted');
  assert.equal(normalRetention(sent,binding,at,null),'erase-and-release-unstarted');
});

test('AC-952-BIND-14 the original compared before locking must remain the same through commit',async()=>{
  const {prepareNormalQuote}=await load();
  const {sent,binding,auth,body,reply}=await submitted(),at=now+minute;
  const service={...auth,valid:()=>true};
  const candidate=prepareNormalQuote(sent,binding,reply,body,service,at);
  const replacement=structuredClone(binding);
  replacement.proof.fill(17);
  assert.equal(candidate.take({...sent},replacement,at+1),null);
  const discarded=prepareNormalQuote(sent,binding,reply,body,service,at);
  discarded.dispose();
  assert.equal(discarded.take({...sent},structuredClone(binding),at+1),null);
});
test('AC-952-BIND-15 an asynchronous witness cannot supply a synchronous authorization',async()=>{
  const {prepareNormalSubmission,normalProjection,prepareNormalQuote}=await load();
  const {row,body,sent,binding,reply,auth}=await submitted();
  const late=async()=>{throw Error('synthetic unavailable');};
  for(const k of ['sent','seal']){
    assert.equal(prepareNormalSubmission(row,body,{...auth,[k]:late},now),null);
  }
  assert.equal(normalProjection(sent,binding,{...auth,valid:late},now+1),null);
  for(const k of ['quoted','matches']){
    assert.equal(prepareNormalQuote(sent,binding,reply,body,{...auth,[k]:late},now+1),null);
  }
  const proposal=prepareNormalQuote(sent,binding,reply,body,{...auth,currentQuote:late},now+1);
  assert.equal(proposal.take({...sent},structuredClone(binding),now+2),null);
});

test('AC-952-BIND-16 a real formatted body alone, a trial digest or another room cannot bind the event',async()=>{
  const {prepareNormalSubmission,normalProjection,prepareNormalQuote}=await load();
  const {row,body,sent,binding,reply,auth}=await submitted();
  assert.equal(prepareNormalSubmission(row,body,{...auth,sent:undefined},now),null);
  assert.equal(prepareNormalSubmission(row,body.replace('合成測試','變更'),auth,now),null);
  assert.equal(prepareNormalSubmission(row,body.replace('0900000000','0900000001'),auth,now),null);
  assert.equal(normalProjection(sent,{...binding,proof:'a'.repeat(64)},auth,now+1),null);
  const alternate={...sent,jobId:id(),destinationId:id(),roomId:id(),nativeId:id(),taskId:id()};
  assert.equal(prepareNormalQuote(alternate,binding,reply,body,auth,now+1),null);
  const p=prepareNormalQuote(sent,binding,reply,body,auth,now+1);
  assert.equal(p.take(alternate,structuredClone(binding),now+2),null);
});
test('AC-952-BIND-17 clearing a proof never makes an earlier send a fresh dispatch',async()=>{
  const {prepareNormalSubmission,normalProjection,normalRetention}=await load();
  const {sent,binding,body,auth}=await submitted();
  const cleared={...sent,firstSubmission:false};
  for(const attempt of ['in_flight','unknown']){
    const locked={...cleared,attempt,cancellationPending:true};
    assert.equal(normalRetention(locked,binding,now+1,auth),'erase-keep-fence');
    assert.equal(normalProjection(locked,binding,auth,now+1),null);
  }
  assert.equal(prepareNormalSubmission({...cleared,status:'submitting'},body,auth,now+2),null);
  assert.equal(normalProjection(cleared,null,auth,now+3),null);
});
