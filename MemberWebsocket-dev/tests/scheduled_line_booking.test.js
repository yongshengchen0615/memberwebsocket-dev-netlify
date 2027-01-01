const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../supabase/functions/scheduled-line-booking/review.mjs');
const chat='test room', code='0123456789', deviceId=crypto.randomUUID(),ownerId='test-owner';
const now=Date.parse('2027-01-01T10:20:00Z');
const order={chat,code,instruction:'Read only the approved LINE room for this round',start:'2099-01-01T09:30',reader:crypto.randomUUID(),source:crypto.randomUUID(),
  job:crypto.randomUUID(),sentAfter:'2027-01-01T08:10:10Z'};
const observation={position:2,kind:'batch',targets:[],positive:true,incoming:true,phrase:'已登記'};
function reader(changes={}){
  return {task:order.instruction,ownerId,deviceId,id:order.reader,terminal:true,succeeded:true,status:'completed',
    createdAt:'2027-01-01T10:01:01Z',finishedAt:'2027-01-01T10:19:30Z',
    output:{chat,unique:true,complete:true,historyStart:true,codes:[code],excluded:[],replies:[{...observation,...changes}]}};
}
test('AC-001 exactly one affirmative observation, with actual order and quote binding',async()=>{
  const {readEvidence}=await load();
  const check=(changes)=>readEvidence(reader(changes),order,ownerId,deviceId,now);
  assert.equal(check({}).kind,'batch');
  assert.equal(check({kind:'quote',targets:[code]}).kind,'quote');
  assert.equal(check({kind:'specified',targets:[code]}).kind,'specified');
  for(const change of [{positive:false},{excluded:true},{incoming:false},{position:1},{position:0},{position:2.5},
    {originalAt:'2026-12-31T16:10'},{replyAt:'2027-01-01T18:21'},{kind:'quote'},{kind:'specified',targets:['abcdef0123']},
    {kind:'batch',targets:[code]},{phrase:'未登記'},{code:'abc'},{start:'2099-01-01T09:31'}]){
    assert.throws(()=>check(change));
  }
  for(const change of [{task:undefined},{task:'another task'},{task:order.instruction+' extra'},{id:order.source},{ownerId:'other'},{deviceId:'other'},{terminal:false},{succeeded:false},
    {createdAt:'2027-01-01T07:00:00Z'},{finishedAt:null},{finishedAt:'2027-01-01T10:21:00Z'}]){
    assert.throws(()=>readEvidence({...reader(),...change},order,ownerId,deviceId,now));
  }
  for(const change of [{chat:'another'},{unique:false},{complete:false},{items:[observation,observation]},
    {codes:[code,code]},{codes:['bad']},{codes:[1234567890]},{excluded:[code]},{excluded:null},{historyStart:'true'},
    {excluded:['aaaaaaaabb']},{replies:[]},{replies:[{...observation,position:3}]}]){
    const r=reader();Object.assign(r.output,change);
    assert.throws(()=>readEvidence(r,order,ownerId,deviceId,now));
  }
});
test('AC-006 five code-only originals, no fabricated chat dates, no approval from a code alone',async()=>{
  const {readEvidence}=await load();
  const check=(r,o=order)=>readEvidence(r,o,ownerId,deviceId,now);
  const r=reader();
  r.output.historyStart=false;
  assert.throws(()=>check(r),'incomplete history');
  r.output.codes=Array.from({length:5},(_,i)=>i?String(i).repeat(10):code);
  r.output.replies[0].position=6;
  const proof=check(r);
  assert.deepEqual(proof,{kind:'batch',phrase:'已登記',originalIndex:1,replyIndex:6,
    readerStartedAt:'2027-01-01T10:01:01.000Z',readerFinishedAt:'2027-01-01T10:19:30.000Z'});
  assert.throws(()=>check(r,{...order,sentAfter:r.finishedAt}));
  for(const change of [{position:5},{position:7},{incoming:false},{originalIndex:2},{excluded:true}]){
    const copy=structuredClone(r);
    Object.assign(copy.output.replies[0],change);
    assert.throws(()=>check(copy));
  }
  r.output.codes.push('f'.repeat(10));
  assert.throws(()=>check(r));
  r.output.codes=[code];r.output.historyStart=true;r.output.replies=[];
  assert.throws(()=>check(r));
});
test('AC-007 a quote cannot be reused as a batch boundary, cancellation excludes only that order',async()=>{
  const {readEvidence}=await load();
  const b='1111111111',r=reader({position:3});
  r.output.codes.push(b);
  const check=c=>readEvidence(r,{...order,code:c},ownerId,deviceId,now);
  r.output.excluded=[b];
  assert.throws(()=>check(b));
  assert.equal(check(code).kind,'batch');
  r.output.excluded=[];
  const quote={...observation,kind:'quote',targets:[b],position:3};
  r.output.replies.push(quote);
  assert.throws(()=>check(code));
  assert.throws(()=>check(b));
  r.output.replies=[quote];
  assert.throws(()=>check(code));
  assert.equal(check(b).kind,'quote');
  r.output.replies.push({...observation,position:4});
  assert.equal(check(code).replyIndex,4);
  assert.equal(check(b).replyIndex,4);
  r.output.replies=[{...quote,targets:[b,code]}];
  assert.throws(()=>check(b));
  r.output.replies=[{...quote,kind:'specified',targets:[b,code]}];
  assert.equal(check(b).kind,'specified');
  assert.equal(check(code).kind,'specified');
});
test('AC-008 two replies never consume a fifth original, latest applicable reply wins once',async()=>{
  const {readEvidence}=await load();
  const r=reader({position:5});
  r.output.historyStart=false;
  r.output.codes=[code,'1111111111','2222222222','3333333333'];
  r.output.replies.push({...observation,position:6,phrase:'預約成功'});
  const check=c=>readEvidence(r,{...order,code:c},ownerId,deviceId,now);
  assert.throws(()=>check(code));
  r.output.codes.push('3333333333');
  assert.throws(()=>check(code));
  r.output.codes[4]='4444444444';
  r.output.replies[0].position=6;
  r.output.replies[1].position=7;
  for(const c of r.output.codes)assert.equal(check(c).phrase,'預約成功');
  r.output.replies.reverse();
  assert.throws(()=>check(code));
  r.output.replies=[{...observation,kind:'quote',targets:[code],position:6},
    {...observation,kind:'quote',targets:[code],position:7}];
  assert.equal(check(code).replyIndex,7);
  assert.throws(()=>check(r.output.codes[4]));
});
test('AC-009 a post-boundary code needs its own later reply, target must already be visible',async()=>{
  const {readEvidence}=await load();
  const r=reader(),b='5555555555';
  r.output.codes.push(b);
  const check=c=>readEvidence(r,{...order,code:c},ownerId,deviceId,now);
  assert.throws(()=>check(b));
  const quote={...observation,position:4,kind:'quote',targets:[b]};
  r.output.replies.push(quote);
  assert.equal(check(code).replyIndex,2);
  assert.equal(check(b).originalIndex,3);
  assert.equal(check(b).replyIndex,4);
  quote.position=3;
  assert.throws(()=>check(b));
  assert.throws(()=>check(code));
});
test('AC-002 a callback is authenticated for one ticket only, before any database or provider access', async()=>{
  const {verifyTicket}=await load();
  const id=crypto.randomUUID(), key='synthetic';
  const sign=(v)=>require('node:crypto').createHmac('sha256',key).update('scheduled-line-booking:v1:'+v).digest('hex');
  assert.equal(await verifyTicket(id,sign(id),key),true);
  assert.equal(await verifyTicket(crypto.randomUUID(),sign(id),key),false);
  assert.equal(await verifyTicket(id,'',''),false);
  assert.equal(await verifyTicket(id,sign(id),'other'),false);
});

test('AC-003 two verified provider reads, reject a mismatched receipt, never retry on commit timeout',async()=>{
  const {review}=await load();
  const {relayTaskPrompt}=await import('../supabase/functions/mobilerun-booking-relay/relay-device.mjs');
  const reference='TEST-'+order.job.replaceAll('-','').slice(0,16).toUpperCase();
  const body='預約識別碼：'+code+'\n\n預約日期：2099-01-01\n預約時間：09:30\nsynthetic';
  for(const mode of ['sent','warm','wrong','different-slot','timeout']){
    const original=mode==='different-slot'?body.replace('09:30','10:30'):body;
    const source={...reader(),id:order.source,source:'api',task:relayTaskPrompt(chat,reference,original,false,mode==='warm'),
      output:{outcome:'sent_observed',chat,reference:mode==='wrong'?'other':reference}};
    const calls=[],reads=[];
    const work=review({ticket:'ticket',owner:ownerId,device:deviceId,now:()=>now,
      rpc:async(name,args)=>{
        assert.equal(name,'test_line_booking_review');calls.push(args.p_evidence);
        if(!args.p_evidence)return order;
        if(mode==='timeout')throw Error('timeout');
        return {confirmed:!args.p_evidence.rejected};
      },
      readTask:async id=>{reads.push(id);return id===order.reader?reader():source;}});
    if(mode==='timeout')await assert.rejects(work,/timeout/);
    else assert.equal((await work).confirmed,!['wrong','different-slot'].includes(mode));
    assert.deepEqual(reads,[order.reader,order.source]);assert.equal(calls.length,2);
    assert.equal(JSON.stringify(calls).includes(code),false);
  }
});

test('AC-004 TEST-only migration and worker are excluded from the production release plan',async()=>{
  const {loadReleasePlan}=await import('../../scripts/supabase-release.mjs');
  const {resolve}=require('node:path');
  for(const stage of ['testing','production']){
    const plan=loadReleasePlan(resolve(__dirname,'../..'),stage);
    assert.equal(plan.functions.includes('scheduled-line-booking'),stage==='testing');
    assert.equal(plan.migrations.some(m=>m.filename.endsWith('_test_scheduled_line_booking.sql')),stage==='testing');
    assert.equal(plan.migrations.some(m=>m.filename.endsWith('_test_line_booking_reader_v2.sql')),stage==='testing');
    assert.equal(plan.migrations.some(m=>m.filename.endsWith('_test_line_booking_reader_codes.sql')),stage==='testing');
    assert.equal(plan.migrations.some(m=>m.filename.endsWith('_test_line_booking_distinct_codes.sql')),stage==='testing');
  }
});

// Synthetic LINE transcripts at the reader/worker boundary. Test inputs model
// the reader's classifications, without contacting LINE or simulating payment.
const labels='ABCDEF';
const codesFor=letters=>Array.from(letters,letter=>String(labels.indexOf(letter)+1).repeat(10));
const general=(position,phrase='已登記')=>({...observation,position,phrase});
const quote=(position,target)=>({...general(position),kind:'quote',targets:codesFor(target)});
const specify=(position,targets)=>({...general(position),kind:'specified',targets:codesFor(targets)});
const examples=[
  // transcript, selected originals, observed replies, exclusions, expected coverage
  ['A B 今天客人比較多 好的了解 已登記 謝謝 C','AB',[general(3)],'','AB'],
  ['A B C 好的，已登記，謝謝','ABC',[general(4)],'','ABC'],
  ['A B C 引用B已登記','ABC',[quote(4,'B')],'','B'],
  ['A B 已登記 C 引用C預約成功','ABC',[general(3),{...quote(5,'C'),phrase:'預約成功'}],'','ABC'],
  ['A B C 僅A和C已登記','ABC',[specify(4,'AC')],'','AC'],
  ['A B C 兩筆已登記，未指明哪兩筆','ABC',[],'ABC',''],
  ['A B C 只有明早已登記，無十碼','ABC',[],'ABC',''],
  ['A B C 引用B已登記 引用B確認預約','ABC',[quote(4,'B'),{...quote(5,'B'),phrase:'確認預約'}],'','B'],
  ['A 已登記 B C 引用C已登記','AC',[general(2),quote(4,'C')],'','AC'],
  ['A B 已登記 請取消B','AB',[general(3)],'B','A'],
  ['A B C 已登記 B改期 C候補','ABC',[general(4)],'BC','A'],
  ['A B 已登記 撤回且範圍不明','AB',[general(3)],'AB',''],
  ['A B 好的了解 貼圖 謝謝','AB',[],'',''],
  ['A B 我方確認預約','AB',[],'',''],
  ['A B 對方引用內含已登記、正文只有詢問','AB',[],'',''],
  ['A B 尚未登記，明天再確認','AB',[],'AB',''],
  ['A B 預約成功嗎','AB',[],'',''],
  ['A A重複轉傳 B C D E 已登記','ABCDE',[general(6)],'','ABCDE'],
  ['A B C D E F 確認預約','BCDEF',[general(6,'確認預約')],'','BCDEF'],
  ['A B C D E 已登記 F','ABCDE',[general(6)],'','ABCDE'],
  ['A 已登記 B C D E F','BCDEF',[],'',''],
  ['A B C D E 已登記 F 引用F已登記','BCDEF',[general(5),quote(7,'F')],'','BCDEF'],
  ['A B C 跨日 D E 已幫您預約','ABCDE',[general(6,'已幫您預約')],'','ABCDE'],
  ['A B C D E 預約成功 已登記','ABCDE',[general(6,'預約成功'),general(7)],'','ABCDE']
];
for(const [name,selected,replies,excluded,expected] of examples){
  test('AC-010 simulated LINE evidence / '+name,async()=>{
    const {readEvidence}=await load();
    const r=reader();
    Object.assign(r.output,{codes:codesFor(selected),replies,excluded:codesFor(excluded),historyStart:selected.length<5});
    for(const [i,c] of codesFor(labels).entries()){
      const check=()=>readEvidence(r,{...order,code:c},ownerId,deviceId,now);
      if(expected.includes(labels[i])){const proof=check();assert.ok(proof.replyIndex>proof.originalIndex);}
      else assert.throws(check,/INCOMPLETE_LINE_PROOF/);
    }
  });
}
