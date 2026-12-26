const test=require('node:test'),assert=require('node:assert/strict');
const lib=import('../supabase/functions/mobilerun-booking-relay/reply-work.mjs');
const scope={deviceId:'phone1',tenantId:'t1',chat:'合成房',roomId:'room1',operationId:'o1',authorizationVersion:'v1',routeEpoch:'e1',
  destinationId:'d1',jobId:'job1',bookingId:'booking1',bookingVersion:'v1',providerTaskId:'task1',
  replyReference:'aa112233-4455-4888-9999-ccddaabbccdd',displayCode:'aa11223344',messageSha256:'1'.repeat(64),bookingDate:'2030-02-02',startTime:'12:30'};
const delay=ms=>new Promise(done=>setTimeout(done,ms));
function context(){
 const releases=[],reads=[];
 const services={
   acquireRoom:async()=>({leaseId:'fresh'}),
   releaseRoom:async s=>{releases.push(s.leaseId);return true},
   authorize:async()=>null,authorizeNavigation:async()=>false,claim:async()=>false,stagePrivate:async()=>null,
   progress:{lookup:async s=>{reads.push(s.operationId);return {status:'captured'}},claim:async()=>false,finish:async()=>null},
 };
 const device={id:scope.deviceId,now:()=>performance.now()};
 return {services,device,releases,reads,run:async()=>(await lib).runReplyWork([scope],services,device)};
}
test('AC952-LEASE-01 invalid or failed post-acquisition scope checks end only the separately acquired lease',async()=>{
 for(const mode of ['empty','foreign','threw']){
   const {services,run,releases,reads}=context();
   services.acquireRoom=async(_entry,guard)=>{
     guard?.owned('own-lease');
     if(mode==='threw')throw Error('post-acquisition validation failed');
     return mode==='empty'?{leaseId:''}:{leaseId:'another-lease',tenantId:'t2'};
   };
   const result=await run();
   assert.equal(result.reason,'lease');assert.equal(result.nextIndex,0);
   assert.deepEqual(releases,['own-lease']);assert.deepEqual(reads,[]);
 }
});
test('AC952-LEASE-02 unknown ownership or contradictory unverified scope never releases or stops another owner',async()=>{
 for(const value of [null,{}, {leaseId:'unverified',roomId:'other'}, {leaseId:'unverified',deviceId:'other'}]){
   const {services,run,releases,reads}=context();
   services.acquireRoom=async()=>value;
   assert.equal((await run()).reason,'lease');assert.deepEqual(releases,[]);assert.deepEqual(reads,[]);
 }
});
test('AC952-LEASE-03 finite wait for claim, authorization, durable read and release, no late continuation',async()=>{
 for(const stage of ['acquire','lookup','authorize','release']){
   const {services,run,releases,reads}=context();
   services.budgetMs=80;
   const stall=async()=>{await delay(460);return {status:'captured'}};
   if(stage==='acquire')services.acquireRoom=async(_entry,guard)=>{guard?.owned('own-lease');await stall();return {leaseId:'own-lease'}};
   if(stage==='lookup')services.progress.lookup=stall;
   if(stage==='authorize'){services.progress.lookup=async()=>null;services.authorizeNavigation=stall;}
   if(stage==='release')services.releaseRoom=async s=>{releases.push(s.leaseId);await stall();return true};
   const start=performance.now(),result=await run();
   assert.ok(performance.now()-start<380,stage);
   assert.equal(result.reason,stage==='release'?'release':'budget',stage);
   assert.equal(result.nextIndex,stage==='release'?1:0);
   assert.deepEqual(releases,[stage==='acquire'?'own-lease':'fresh']);
   if(stage==='acquire')assert.deepEqual(reads,[]);
 }
});
test('AC952-LEASE-04 queue ownership survives failed snapshot checks, a stale snapshot cannot start a capture',async()=>{
 const {roomLeaseServices}=await lib;
 const lease='11111111-2222-4333-8444-555555555555';
 for(const mode of ['ready','inactive','failed','busy','uncertain']){
   const {services,run,reads}=context(),calls=[];
   const queue={
     acquire:async()=>{calls.push('acquire');if(mode==='uncertain')throw Error('unknown');return lease},
     snapshot:async id=>{assert.equal(id,lease);if(mode==='failed')throw Error('lost');
       return {phase:'owned',enabled:mode!=='inactive',queued:mode==='busy'?1:0,active:null}},
     release:async id=>{calls.push(id);return true},
   };
   Object.assign(services,roomLeaseServices('t1',queue));
   const result=await run();
   assert.deepEqual(calls,mode==='uncertain'?['acquire']:['acquire',lease]);
   assert.equal(result.reason,mode==='ready'?'complete':'lease');assert.equal(reads.length,mode==='ready'?1:0);
 }
});
