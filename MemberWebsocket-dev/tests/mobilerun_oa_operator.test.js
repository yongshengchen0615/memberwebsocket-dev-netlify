// No database, network, credentials or device. Only public result shapes cross the process boundary.
const {test}=require('node:test');
const assert=require('node:assert/strict');
async function harness({deny='',busy=false,drop='',extra=false,wrongSha=false,closeFailed=false}={}){
 const {oneTrial}=await import('../../validation/952-one-trial.mjs');
 const [tenantId,destination,epoch,deviceId,prepared,dry,write]=Array.from({length:7},()=>crypto.randomUUID());
 const actor='U'+'a'.repeat(32),recipient='U'+'b'.repeat(32),oa='@synthetic',requestId='BOOK-'+crypto.randomUUID();
 const sql=[],posts=[],stages=[];
 const client={async query(text,values){
   assert.ok([actor,recipient,requestId,oa,prepared,dry,write,deviceId].every(id=>!text.includes(id)));
   const which=text.match(/^\/\* ([a-z-]+) \*\//)?.[1];sql.push(which);
   let row;
   switch(which){
    case 'baseline':row={ok:!wrongSha};break;
    case 'prepare':row={handle:prepared};break;
    case 'valid':row={armed:'2026-12-27 06:00:00+00'};break;
    case 'observe':row={handle:busy?null:dry};break;
    case 'confirm':assert.ok(values.includes(dry));row={handle:write};break;
    case 'audit':row={pending:!posts.includes(write),confirmed:posts.includes(write),accepted:false};break;
    case 'disarm':case 'revoke':case 'closed':
      if(closeFailed)throw Error('sensitive '+prepared);
      row={ok:true};break;
    default:throw Error('unknown fixture query');
   }
   return {rows:[row]};
 }};
 const post=async(url,o)=>{
  assert.equal(url,'https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay');
  assert.equal(o.method,'POST');assert.equal(o.redirect,'error');assert.equal(o.body,undefined);
  const permit=o.headers['x-oa-trial-permit'];posts.push(permit);
  const phase=permit===dry?'observe':'confirm';
  if(drop===phase)throw Error('sensitive '+permit);
  return Response.json({matched:1,confirmed:permit===write?1:0,...(extra?{raw:permit}:{})});
 };
 const options={client,authorize:async phase=>{stages.push(phase);return phase!==deny;},post,actor,tenantId,destination,epoch,deviceId,recipient,oa,requestId};
 const session=oneTrial(options);
 return {session,sql,posts,stages,options,oneTrial,dry,write};
}

test('AC-952-OP-01 explicit transitions, no implicit send, repeat or private output',async()=>{
 const {session:s,posts,dry,write}=await harness();
 assert.deepEqual(await s.prepare(),{state:'prepared'});assert.equal(posts.length,0);
 assert.deepEqual(await s.check(),{state:'ready-to-submit'});
 const pair=await Promise.all([s.observe(),s.observe()]);
 assert.deepEqual(pair.map(p=>p.state).sort(),['observed','stopped']);
 assert.deepEqual(posts,[dry]);
 assert.deepEqual(await s.confirm(),{state:'confirmed'});
 assert.deepEqual(await s.confirm(),{state:'stopped'});
 assert.deepEqual(posts,[dry,write]);
 assert.deepEqual(await s.reconcile(),{state:'confirmed',accepted:false});
 assert.deepEqual(await s.close(),{state:'closed'});
 assert.deepEqual(await s.close(),{state:'stopped'});
});

test('AC-952-OP-02 edition, attestation, eligibility and transport failures cannot advance',async()=>{
 for(const o of [{deny:'prepare'},{wrongSha:true},{deny:'check'},{deny:'observe'},{busy:true},{extra:true},
   {drop:'observe'},{deny:'confirm'},{drop:'confirm'},{drop:'confirm',closeFailed:true}]){
  const {session:s,posts,dry,write}=await harness(o);
  const out=[];
  for(const phase of ['prepare','check','observe','confirm','confirm','observe','close'])out.push(await s[phase]());
  assert.ok(out.every(r=>Object.keys(r).length===1&&['stopped','unknown','closed','observed','prepared','ready-to-submit'].includes(r.state)));
  assert.deepEqual(posts,o.drop==='confirm'?[dry,write]:o.extra||o.drop==='observe'||o.deny==='confirm'?[dry]:[]);
  if(o.drop)assert.ok(out.some(r=>r.state==='unknown'));
  if(o.closeFailed)assert.deepEqual(out.at(-1),{state:'unknown'});
 }
});
