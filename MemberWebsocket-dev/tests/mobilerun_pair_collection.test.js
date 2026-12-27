const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {nativeBatch,screen,native}=require('./fixtures/mobilerun-native-quote.cjs');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/pair-collection.mjs');

test('AC-952-PAIR-02 no source, expired operation, wrong origin or missing verifier cannot reach capture',async()=>{
  const {collectNativePair}=await load();
  let reads=0;
  const context={
    sdk:{baseURL:'https://api.mobilerun.ai/v1',devices:{screenshots:{capture(){reads++;}}}},
    async observe(){reads++;},async begin(){return null;},
  };
  assert.equal(await collectNativePair({},context),false);
  const scope=Object.fromEntries(['tenantId','destinationId','routeEpoch','deviceId','operationId','leaseId','jobId'].map(k=>[k,randomUUID()]));
  for(const expiresAt of [Date.now()-5,Date.now()+20000]){
    assert.equal(await collectNativePair({...scope,expiresAt},context),false);
  }
  assert.equal(reads,0);
});
test('AC-952-PAIR-02 allow only a dense first-line code and exact sent date/time, never project body or sender',async()=>{
  const {linesForEvidence}=await load();
  const room='Synthetic';const {sources,row}=await nativeBatch(2,room);
  const {original,reference}=sources[0],source={chat:room,reference,bookingDate:'2030-01-20',startTime:'12:20'};
  const quote=row(0,2,'已幫您安排好了'),sent=native('chat_ui_row_text_message','',[380,180,1060,565],[
    native('chat_ui_message_text',original,[400,182,1040,562])]);
  const title=original.split('\n')[0];
  const reply=screen([quote],room),landed=screen([sent],room);
  const labels=(state,stage,s=source)=>linesForEvidence(state,s,original,stage).lines.map(line=>line.text);
  assert.deepEqual(labels(reply,'reply'),[title,'已幫您安排好了']);
  assert.deepEqual(labels(landed,'original'),[title,'預約日期：2030-01-20','預約時間：12:20']);
  for(const wrong of [{reference:sources[1].reference},{chat:'elsewhere'},{bookingDate:'2030-01-21'},{startTime:'12:21'}])
    assert.throws(()=>labels(landed,'original',{...source,...wrong}));
  assert.throws(()=>labels(screen([row(0,2,'可以確認預約嗎？')],room),'reply'));
  assert.throws(()=>labels(screen([row(1,2,'預約成功')],room),'reply'));
});

// Local adapter contract only. No app, credentials, device, booking write
// or delivery. Tiny binary tags stand in for a calibrated font and are not
// evidence of the visual accuracy of a LINE version.
async function contract(change=()=>{}){
  const {deflateSync,crc32}=require('node:zlib');
  const {collectNativePair}=await load();
  const {relayTextSha256}=await import('../supabase/functions/mobilerun-booking-relay/display-reference.mjs');
  const scope=Object.fromEntries(['tenantId','destinationId','routeEpoch','deviceId','operationId','leaseId','jobId'].map(k=>[k,randomUUID()]));
  scope.expiresAt=Date.now()+25000;
  const chat='Synthetic';
  const {sources,row}=await nativeBatch(2,chat);
  const {reference,original}=sources[0];
  const source={...scope,chat,reference,bookingDate:'2030-01-20',startTime:'12:20',
    messageSha256:await relayTextSha256(original),displayId:0,roomId:'room',replyId:'reply',originalId:'original',quotedId:'original'};
  const incoming=screen([row(0,2,'預約成功')],chat);
  const landed=screen([native('chat_ui_row_text_message','',[380,180,1060,565],[
    native('chat_ui_message_text',original,[400,182,1040,562])])],chat);
  incoming.device_context.screen_bounds.height=landed.device_context.screen_bounds.height=900;
  const keys=[original.split('\n')[0],'預約成功','預約日期：2030-01-20','預約時間：12:20'];
  const glyph=n=>Uint8Array.of(10,10,10,20+n,10,10,10,10,10,10,10,10);
  const int=value=>{const b=Buffer.alloc(4);b.writeUInt32BE(value);return b;};
  const chunk=(kind,data=Buffer.alloc(0))=>{
    const bytes=Buffer.concat([Buffer.from(kind),data]);
    return Buffer.concat([int(data.length),bytes,int(crc32(bytes))]);
  };
  function payload(rows){
    const stride=1080*3+1,raw=Buffer.alloc(stride*900);
    for(const [x,y,n] of rows){
      raw.set(glyph(n).slice(0,6),stride*y+x*3+1);
      raw.set(glyph(n).slice(6),stride*(y+1)+x*3+1);
    }
    const info=Buffer.concat([int(1080),int(900),Buffer.from([8,2,0,0,0])]);
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',info),
      chunk('IDAT',deflateSync(raw)),chunk('IEND')]);
  }
  const result={requests:[],jumps:0,views:0,checks:[],bindings:[],copies:[]};
  const rows=[[[40,620,0],[40,740,1]],[[405,186,0],[405,220,2],[405,265,3]]];
  const worker={
    async begin(){return source;},
    async authorize(){return true;},
    async observe(_,stage){return {operationId:scope.operationId,roomId:source.roomId,deviceId:scope.deviceId,
      displayId:0,readId:randomUUID(),state:structuredClone(stage==='reply'?incoming:landed)};},
    typeset(_,text){return {width:2,height:2,rgb:glyph(keys.indexOf(text))};},
    sdk:{baseURL:'https://api.mobilerun.ai/v1',logLevel:'off',devices:{screenshots:{
      capture(id,options,request){
        result.requests.push({id,options,retries:request.maxRetries,redirect:request.fetchOptions.redirect});
        const r=new Response(payload(rows[result.requests.length-1]),{headers:{'content-type':'image/png'}});
        Object.defineProperty(r,'url',{value:'https://api.mobilerun.ai/v1/devices/'+id+'/screenshots?save=false&hideOverlay=true'});
        return {asResponse:async()=>r};
      },
    }}},
    async bindFrame(_,src,binding){result.bindings.push(binding);return true;},
    async reserveAndJump(_,src,point){
      result.jumps++;
      result.point=point;
      return {operationId:scope.operationId,roomId:src.roomId,replyId:src.replyId,landedId:src.originalId,jumpId:'one'};
    },
    inspect(pair){
      result.views++;
      for(const item of [pair.reply,pair.original]){
        result.checks.push([item.kind,item.rgb.some(x=>x!==0)]);
        result.copies.push(item.rgb);
      }
    },
  };
  change({worker,source,rows,result,incoming});
  result.ok=await collectNativePair(scope,worker);
  return result;
}

test('AC-952-PAIR-03 require both bindings around a single action; hand over only bounded masked lines and erase',async()=>{
  const r=await contract();
  assert.deepEqual(r.bindings.map(x=>[x.stage,x.jumpId]),[['reply',null],['original','one']]);
  assert.equal(r.ok,true);
  assert.deepEqual(r.checks,[['reply',true],['original',true]]);
  assert.equal(r.views,1);assert.equal(r.jumps,1);
  assert.deepEqual(r.point,{x:340,y:667});
  assert.ok(r.copies.every(b=>b.length<1000&&b.every(v=>v===0)));
  assert.equal(r.requests.length,2);
  for(const q of r.requests){
    assert.deepEqual(q.options,{save:false,hideOverlay:true,'X-Device-Display-ID':0});
    assert.equal(q.retries,0);assert.equal(q.redirect,'error');
  }
});
test('AC-952-PAIR-04 missing source, wrong original, unauthorized or mismatched pixels never reach a viewer',async()=>{
  for(const [change,count,jumps] of [
    [({source})=>{source.quotedId='wrong';},0,0],
    [({source})=>{source.messageSha256='0'.repeat(64);},0,0],
    [({worker})=>{worker.bindFrame=()=>false;},1,0],
    [({rows})=>{rows[0][0][2]=9;},1,0],
    [({worker})=>{worker.reserveAndJump=(_,src)=>({operationId:src.operationId,roomId:'room',replyId:'reply',landedId:'other',jumpId:'one'});},1,0],
    [({rows})=>{rows[1][0][2]=9;},2,1],
    [({worker,result})=>{worker.authorize=()=>result.requests.length<2;},2,1],
  ]){
    const r=await contract(change);
    assert.equal(r.ok,false);assert.equal(r.views,0);assert.equal(r.requests.length,count);assert.equal(r.jumps,jumps);
  }
});
