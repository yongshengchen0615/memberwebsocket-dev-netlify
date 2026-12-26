// Only server-verified native event IDs are accepted here. Keyed by the
// native room, not a title, reply wording or merchant. Never send the raw
// IDs to SQL. Absence of BOTH IDs is the legacy single-booking fence.
const key=value=>typeof value==='string'&&/^[a-zA-Z0-9_.:+-]{1,160}$/.test(value);
async function eventKeys({roomId,nativeReplyId,nativeMessageId}){
  if(nativeReplyId===undefined&&nativeMessageId===undefined)return [null,null];
  if(![roomId,nativeReplyId,nativeMessageId].every(key)||nativeReplyId===nativeMessageId)return null;
  return Promise.all([nativeReplyId,nativeMessageId].map(async id=>{
    const bytes=new TextEncoder().encode(JSON.stringify([roomId,id]));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
  }));
}

// For a private backend with the restricted progress procedures only.
// Never import a connection string, create a client, elevate a role, or
// forward user input as SQL. Each call must be its own committed statement:
// no transaction or advisory lock may span device I/O.
export function postgresReplyProgress(execute){
  if(typeof execute!=='function')throw Error('REPLY_PROGRESS_UNAVAILABLE');
  const read=async(sql,args)=>{
    const result=await execute(sql,args);
    if(result?.rows?.length!==1||!Object.hasOwn(result.rows[0],'value'))throw Error('REPLY_PROGRESS_UNAVAILABLE');
    return result.rows[0].value;
  };
  return Object.freeze({
    async lookup(s){
      const keys=await eventKeys(s);
      if(!keys)return {status:'review'};
      return read('select platform_private.mobilerun_reply_progress_lookup($1,$2,$3,$4,$5) as value',
        [s.tenantId,s.bookingId,s.jobId,...keys]);
    },
    async claim(s){
      const keys=await eventKeys(s);
      return keys?read('select platform_private.mobilerun_reply_progress_claim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as value',
        [s.tenantId,s.bookingId,s.jobId,s.leaseId,s.operationId,s.routeEpoch,s.destinationId,s.bookingVersion,s.providerTaskId,s.replyReference,...keys]):false;
    },
    async finish(s,status,pair){
      const keys=await eventKeys(s);
      return keys?read('select platform_private.mobilerun_reply_progress_finish($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as value',
        [s.tenantId,s.bookingId,s.jobId,s.leaseId,s.operationId,status,pair?.replyFrameId??null,pair?.originalFrameId??null,...keys]):null;
    },
  });
}
