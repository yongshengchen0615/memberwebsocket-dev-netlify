const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECIPIENT=/^U[0-9a-f]{32}$/;
const CHANNEL=/^[0-9]{5,30}$/;
const MESSAGE='有新會員成功加入，請至會員管理查看。';

// This helper is called only by the existing authenticated scheduled worker.
// Tenant is never supplied in a job or passed from the client; the scoped
// runtime derives it for the service-only RPCs. No member identity is sent.
export async function dispatchMemberJoinAdminNotices(db,{context,withAdminScope,adminToken,fetchImpl,now=Date.now}){
 const result={queued:0,claimed:0,sent:0,failed:0,cancelled:0,retry:0,uncertain:0};
 const source=context();
 if(!source||!UUID.test(String(source.id||''))||source.features?.membership!==true)return result;
 const rpc=async(name,args)=>{
  const output=await db.rpc(name,args);
  if(output?.error)throw Error('MEMBER_JOIN_NOTICE_RPC_FAILED');
  return output?.data;
 };
 let jobs;
 try{
  result.queued=Number(await rpc('platform_queue_member_join_admin_notices',{p_limit:20}))||0;
  const claimed=await rpc('platform_claim_member_join_admin_notices',{p_limit:10});
  if(!Array.isArray(claimed)||claimed.length>10||claimed.some(j=>!UUID.test(String(j?.id||''))||
     !Number.isInteger(j.attempt)||j.attempt<1||j.attempt>3)||
     new Set(claimed.map(j=>j.id)).size!==claimed.length)throw Error('MEMBER_JOIN_NOTICE_CLAIM_INVALID');
  jobs=claimed;
  result.claimed=jobs.length;
 }catch{result.failed++;return result;}
 if(!jobs.length)return result;
 async function finish(job,outcome){
  try{
   if(await rpc('platform_finish_member_join_admin_notice',{p_id:job.id,p_attempt:job.attempt,p_result:outcome})===true){
    result[outcome]++;
   }else result.failed++;
  }catch{result.failed++;}
 }
 if(source.features?.booking!==true){
  for(const job of jobs)await finish(job,'cancelled');
  return result;
 }
 let entered=false;
 try{
  await withAdminScope(async()=>{
   entered=true;
   const scoped=context(),route=scoped?.module_line?.booking?.notifications?.admin;
   // Never use the inherited member token or any unverified destination.
   const validRoute=scoped?.id===source.id&&scoped?.features?.membership===true&&scoped?.features?.booking===true&&
     route?.mode==='custom'&&CHANNEL.test(String(route.channelId||''));
   let token='';
   if(validRoute){
    try{token=adminToken()||'';}catch{}
   }
   async function dispatch(job){
    let outcome='cancelled',attempted=false;
    try{
     if(validRoute){
      if(!token)outcome='retry';
      else{
       // After credentials are loaded, re-read the live lease and binding
       // directly before network dispatch. Never retarget a queued notice.
       const proof=await rpc('platform_read_member_join_admin_notice',{p_id:job.id,p_attempt:job.attempt});
       const expiry=Date.parse(proof?.leaseUntil||'');
       if(proof&&proof.channelId===route.channelId&&RECIPIENT.test(String(proof.recipientId||''))&&
          Number.isFinite(expiry)&&expiry>now()+12_000){
        attempted=true;
        const response=await fetchImpl('https://api.line.me/v2/bot/message/push',{
         method:'POST',headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':job.id},
         body:JSON.stringify({to:proof.recipientId,messages:[{type:'text',text:MESSAGE}]}),
         signal:AbortSignal.timeout(10_000),
        });
        if(response.ok||response.status===409&&response.headers.get('x-line-accepted-request-id'))outcome='sent';
        else if(response.status===429)outcome='retry'; // explicit rejection; keep the same UUID on retry
        else if(response.status>=400&&response.status<500&&response.status!==409&&response.status!==408)outcome='failed';
        else outcome='uncertain';
       }
      }
     }
    }catch{outcome=attempted?'uncertain':'retry';}
    await finish(job,outcome);
   }
   // Bounded independently of the existing member-grant notification batch.
   for(let offset=0;offset<jobs.length;offset+=2)await Promise.all(jobs.slice(offset,offset+2).map(dispatch));
  });
 }catch{
  // A credential/scope error before the callback cannot have sent anything.
  // Once entered, the individual leases/results remain authoritative.
  if(!entered)for(const job of jobs)await finish(job,'retry');
  else result.failed++;
 }
 return result;
}
