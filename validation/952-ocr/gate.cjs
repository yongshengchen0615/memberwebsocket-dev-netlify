'use strict';
// Node 24: node gate.cjs <clean 09fbc566 checkout> results.json origins.json
// Offline contract test only. The fixture supplies the missing native witnesses.
// Neither the ten digits nor the reference labels can authenticate a real job.
const {execFileSync}=require('node:child_process');
const {randomUUID:id}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const source='09fbc566a6096f8bfa46413445f9b8f50e793923';
const now=1_800_000_000_000;
const code=x=>typeof x==='string'&&/^[0-9a-f]{10}$/.test(x);
function check(pass,name){if(!pass)throw Error(name);}

function modules(root){
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:'pipe'}).trim();
  check(git('rev-parse','HEAD')===source&&!git('status','--porcelain','--untracked-files=no'),'wrong_or_dirty_checkout');
  const dir=resolve(root,'MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay');
  return {
    relayHeading:require(resolve(dir,'display-reference.mjs')).relayHeading,
    formatRelayBooking:require(resolve(dir,'queue.mjs')).formatRelayBooking,
    prepareTaskOrigin:require(resolve(dir,'normal-work.mjs')).prepareTaskOrigin,
    prepareNormalQuote:require(resolve(dir,'normal-origin.mjs')).prepareNormalQuote,
    isOaConfirmation:require(resolve(dir,'oa-confirmation.mjs')).isOaConfirmation,
  };
}

// Compare only with this panel's independently generated synthetic server rows.
// A matching display heading is a selector, never a receipt or native witness.
function uniqueEvent(api,origins,display){
  const matches=origins.filter(replyReference=>
    api.relayHeading({eventKind:'created',replyReference})==='預約識別碼：'+display+'\n\n');
  return matches.length===1?matches[0]:null;
}

function fixture(reference,formatRelayBooking){
  // A collision used only for rejection tests. Alter the final UUID digit.
  const other=reference.slice(0,-1)+(reference.endsWith('0')?'1':'0');
  const row={
    tenantId:id(),bookingId:id(),jobId:id(),destinationId:id(),routeEpoch:id(),deviceId:id(),leaseId:id(),
    taskId:id(),senderId:id(),accountId:id(),roomId:id(),nativeId:id(),version:id(),reference,
    authorityVersion:id(),recipientVersion:id(),settingsVersion:id(),bookingVersion:'2026-12-27T08:45:19.000123Z',
    mode:'normal',eventKind:'created',status:'submitting',firstSubmission:true,grantCoversCreation:true,
    bookingStatus:'pending',attempt:'none',notice:'absent',pendingWake:null,confirmed:false,
    cancelled:false,cancellationPending:false,enabled:true,dedicated:true,contactAllowed:true,
    tenantActive:true,authorityCurrent:true,recipientCurrent:true,routeCurrent:true,sourceCurrent:true,
    uniqueReference:true,grantFrom:now-2000,jobCreatedAt:now-1000,submittedAt:now,leaseUntil:now+30000,
    confirmUntil:now+61000,retainUntil:now+62000,memberUntil:now+63000,
    grantUntil:now+64000,sourceUntil:now+65000,routeUntil:now+66000,
  };
  const booking={reference:'TEST-01234567',replyReference:reference,eventKind:'created',bookingDate:'2026-12-30',
    startTime:'10:30',name:'合成',phone:'0000000000',partySize:1,
    participants:[{position:1,gender:'female',technicianName:'10',items:[{serviceTitle:'合成',quantity:1}]}]};
  const entry={booking,id:row.jobId,bookingId:row.bookingId,bookingVersion:row.bookingVersion,eventKind:'created',
    dispatchLease:row.leaseId,blocked:false,allowContact:true,ordinaryFormat:true,frontdeskFormat:true};
  const body=formatRelayBooking(booking,entry),task='fixture-provider-task',reply=id();
  const receipt={tenantId:row.tenantId,deviceId:row.deviceId,leaseId:row.leaseId,entry,task,body};
  const exact=bytes=>new TextDecoder().decode(bytes)===body;
  // A fixed test value, meaningful only in this mock. No secret or real receipt.
  let scope;
  const auth={
    taskMatches:(s,t)=>s.taskId===row.taskId&&s.jobId===row.jobId&&task===t,
    sent:(s,b)=>s.nativeId===row.nativeId&&exact(b),
    seal(s,b){if(!exact(b))return null;scope=JSON.stringify(s);return new Uint8Array(32).fill(55);},
    valid:(s,p)=>scope===JSON.stringify(s)&&p.length===32&&p.every(x=>x===55),
    quoted:(s,r,b)=>s.nativeId===row.nativeId&&r===reply&&exact(b),
    matches:(s,p,b)=>auth.valid(s,p)&&exact(b),
    currentQuote:(s,r)=>s.nativeId===row.nativeId&&r===reply,
  };
  return {row,other,body,receipt,reply,auth};
}

function exercise(api,origins,display,text,blocked){
  const reference=uniqueEvent(api,origins,display);
  check(reference,'missing_or_ambiguous_origin');
  const {row,other,body,receipt,reply,auth}=fixture(reference,api.formatRelayBooking);
  const heading=api.relayHeading(receipt.entry.booking);
  check(heading==='預約識別碼：'+display+'\n\n'&&body.startsWith(heading),'heading');
  check(row.reference!==other&&api.relayHeading({...receipt.entry.booking,replyReference:other})===heading,'collision_fixture');
  function reject(name,value){
    value?.dispose?.();
    check(value===null,name);
    blocked[name]=(blocked[name]??0)+1;
  }
  reject('noMatchingEvent',uniqueEvent(api,origins.filter(r=>r!==reference),display));
  reject('sameCodeTwoEvents',uniqueEvent(api,[...origins,other],display));
  const submit=(s=row,a=auth)=>api.prepareTaskOrigin(receipt,s,a,now);
  reject('noAuthority',submit(row,null));
  reject('noTaskLink',submit(row,{...auth,taskMatches:()=>false}));
  reject('noSentWitness',submit(row,{...auth,sent:()=>false}));
  reject('noOriginalId',submit({...row,nativeId:null}));
  reject('sameCodeWrongEvent',submit({...row,reference:other}));
  const first=submit();
  check(first,'prepare_origin');
  let binding;
  try{
    binding=first.take({...row},now+1);
    check(binding,'take_origin');
  }finally{first.dispose();}
  const sent={...row,status:'sent',firstSubmission:false,leaseId:id()};
  const quote=(s=sent,b=binding,a=auth)=>api.prepareNormalQuote(s,b,reply,body,a,now+2);
  try{
    reject('noBinding',quote(sent,null));
    reject('notDelivered',quote({...sent,status:'running'}));
    reject('noNativeQuote',quote(sent,binding,{...auth,quoted:()=>false}));
    reject('ambiguous',quote({...sent,uniqueReference:false}));
    reject('alteredText',api.prepareNormalQuote(sent,binding,reply,body+' ',auth,now+2));
    // Always start from a valid proposal. Mutate only the second, locked read.
    function locked(patch,witness=auth,success=false){
      const proposal=quote(sent,binding,witness);
      check(proposal,'prepare_quote');
      const fresh=structuredClone(binding);
      try{
        const result=proposal.take({...sent,...patch},fresh,now+3);
        if(success){
          check(result?.reference===row.reference&&result.bookingId===row.bookingId&&result.jobId===row.jobId,'wrong_projection');
          reject('consumedProposal',proposal.take({...sent},fresh,now+4));
        }
        return result;
      }finally{proposal.dispose();fresh.proof.fill(0);}
    }
    const mutations={
      originalChanged:{nativeId:id()},sameCodeEventChanged:{reference:other},wrongRoom:{roomId:id()},wrongTenant:{tenantId:id()},
      revoked:{authorityCurrent:false},recipientChanged:{recipientVersion:id()},
      cancelled:{cancelled:true},cancellationPending:{cancellationPending:true},alreadyConfirmed:{confirmed:true},
      noticePending:{notice:'pending'},noticeSent:{notice:'sent'},attemptInFlight:{attempt:'in_flight'},
    };
    for(const [name,patch] of Object.entries(mutations))reject(name,locked(patch));
    reject('quoteNoLongerCurrent',locked({},{...auth,currentQuote:()=>false}));
    locked({},auth,true);
    check(api.isOaConfirmation(text)===true,'unconfirmed_reply');
  }finally{binding.proof.fill(0);}
}

function run(root,file,originFile){
  check(root&&file&&originFile,'usage');
  const api=modules(root),origins=JSON.parse(readFileSync(originFile,'utf8'));
  const {cases}=JSON.parse(readFileSync(file,'utf8'));
  check(Array.isArray(cases)&&cases.length,'empty_cases');
  check(origins&&typeof origins==='object'&&!Array.isArray(origins),'invalid_origins');
  const seen=new Set(),blocked={};
  let proposals=0;
  for(const item of cases){
    const validId=Number.isSafeInteger(item.id)||(typeof item.id==='string'&&item.id.length>0);
    check(validId&&!seen.has(String(item.id)),'invalid_id');
    seen.add(String(item.id));
    const list=origins[item.id];
    check(Object.hasOwn(origins,item.id)&&Array.isArray(list)&&new Set(list).size===list.length&&
      list.every(r=>typeof r==='string'&&api.relayHeading({eventKind:'created',replyReference:r})!==null),'invalid_event_list');
    if(item.decision==='reject'&&item.reference===null)continue;
    check(item.decision==='candidate'&&code(item.reference),'invalid_candidate');
    exercise(api,list,item.reference,item.reply,blocked);
    proposals++;
  }
  check(proposals>0,'no_candidates');
  // Only the final score can access grading labels. They never enter exercise().
  let misses=0;
  for(const item of cases){
    check(item.expected===null||code(item.expected),'invalid_expected');
    if(item.decision==='candidate')check(item.reference===item.expected,'mismatched_candidate');
    else if(item.expected!==null)misses++;
  }
  return {source,scope:'synthetic-origin-proposals-only',cases:cases.length,misses,proposals,
    negativeChecks:Object.values(blocked).reduce((sum,n)=>sum+n,0),blocked,bookingWrites:0,notifications:0};
}
module.exports={modules,fixture,now};
if(require.main===module)try{console.log(JSON.stringify(run(process.argv[2],process.argv[3],process.argv[4]),null,2));}
catch(error){
  const reason=/^[a-zA-Z_]+$/.test(error.message)?error.message:'invalid_input_or_runtime';
  console.error(JSON.stringify({error:reason}));
  process.exitCode=1;
}
