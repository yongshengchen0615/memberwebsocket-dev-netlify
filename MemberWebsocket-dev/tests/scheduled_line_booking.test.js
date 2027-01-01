const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../supabase/functions/scheduled-line-booking/review.mjs');
const chat='test room', code='0123456789', deviceId=crypto.randomUUID(),ownerId='test-owner';
const now=Date.parse('2027-01-01T10:20:00Z');
const order={chat,code,instruction:'Read only the approved LINE room for this round',start:'2099-01-01T09:30',reader:crypto.randomUUID(),source:crypto.randomUUID(),
  job:crypto.randomUUID(),sentAfter:'2027-01-01T08:10:10Z'};
const observation={code,
  originalIndex:1,replyIndex:3,kind:'batch',target:'',positive:true,excluded:false,incoming:true,phrase:'已登記'};
function reader(changes={}){
  return {task:order.instruction,ownerId,deviceId,id:order.reader,terminal:true,succeeded:true,status:'completed',
    createdAt:'2027-01-01T10:01:01Z',finishedAt:'2027-01-01T10:19:30Z',
    output:{chat,unique:true,complete:true,historyStart:true,items:[{...observation,...changes}]}};
}
test('AC-001 exactly one affirmative observation, with actual order and quote binding',async()=>{
  const {readEvidence}=await load();
  const check=(changes)=>readEvidence(reader(changes),order,ownerId,deviceId,now);
  assert.equal(check({}).kind,'batch');
  assert.equal(check({kind:'quote',target:code}).kind,'quote');
  assert.equal(check({kind:'specified',target:code}).kind,'specified');
  for(const change of [{positive:false},{excluded:true},{incoming:false},{replyIndex:1},{replyIndex:0},
    {originalAt:'2026-12-31T16:10'},{replyAt:'2027-01-01T18:21'},{kind:'quote'},{kind:'specified',target:'abcdef0123'},
    {kind:'batch',target:code},{phrase:'未登記'},{code:'abc'},{start:'2099-01-01T09:31'}]){
    assert.throws(()=>check(change));
  }
  for(const change of [{task:undefined},{task:'another task'},{task:order.instruction+' extra'},{id:order.source},{ownerId:'other'},{deviceId:'other'},{terminal:false},{succeeded:false},
    {createdAt:'2027-01-01T07:00:00Z'},{finishedAt:null},{finishedAt:'2027-01-01T10:21:00Z'}]){
    assert.throws(()=>readEvidence({...reader(),...change},order,ownerId,deviceId,now));
  }
  for(const change of [{chat:'another'},{unique:false},{complete:false},{items:[observation,observation]}]){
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
  r.output.items=Array.from({length:5},(_,i)=>({...observation,code:i?String(i).repeat(10):code,originalIndex:i+1,replyIndex:6}));
  const proof=check(r);
  assert.deepEqual(proof,{kind:'batch',phrase:'已登記',originalIndex:1,replyIndex:6,
    readerStartedAt:'2027-01-01T10:01:01.000Z',readerFinishedAt:'2027-01-01T10:19:30.000Z'});
  assert.throws(()=>check(r,{...order,sentAfter:r.finishedAt}));
  for(const change of [{code:'1'.repeat(10)},{replyIndex:5},{originalIndex:2},{excluded:true},{incoming:false}]){
    const copy=structuredClone(r);
    Object.assign(copy.output.items[0],change);
    assert.throws(()=>check(copy));
  }
  r.output.items.push({...observation,code:'f'.repeat(10),originalIndex:7,replyIndex:8});
  assert.throws(()=>check(r));
  r.output.items=[{code}];r.output.historyStart=true;
  assert.throws(()=>check(r));
});
test('AC-007 a quote cannot be reused as a batch boundary, cancellation excludes only that order',async()=>{
  const {readEvidence}=await load();
  const r=reader();
  const a=r.output.items[0];
  const b={...observation,originalIndex:2,code:'1111111111'};
  r.output.items.push(b);
  const check=row=>readEvidence(r,{...order,code:row.code},ownerId,deviceId,now);
  b.excluded=true;
  assert.throws(()=>check(b));
  assert.equal(check(a).kind,'batch');
  Object.assign(b,{kind:'quote',target:b.code,excluded:false});
  assert.throws(()=>check(a));
  assert.throws(()=>check(b));
  Object.assign(a,{kind:'none',positive:false,incoming:false,phrase:'',replyIndex:0});
  assert.throws(()=>check(a));
  assert.equal(check(b).kind,'quote');
  Object.assign(a,{kind:'batch',positive:true,incoming:true,phrase:'已登記',replyIndex:4});
  assert.equal(check(a).replyIndex,4);
  assert.equal(check(b).replyIndex,3);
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
  }
});
