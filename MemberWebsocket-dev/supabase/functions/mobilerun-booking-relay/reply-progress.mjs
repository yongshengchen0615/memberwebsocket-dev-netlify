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
    lookup:s=>read('select platform_private.mobilerun_reply_progress_lookup($1,$2) as value',
      [s.tenantId,s.bookingId]),
    claim:s=>read('select platform_private.mobilerun_reply_progress_claim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as value',
      [s.tenantId,s.bookingId,s.jobId,s.leaseId,s.operationId,s.routeEpoch,s.destinationId,s.bookingVersion,s.providerTaskId,s.replyReference]),
    finish:(s,status,pair)=>read('select platform_private.mobilerun_reply_progress_finish($1,$2,$3,$4,$5,$6,$7,$8) as value',
      [s.tenantId,s.bookingId,s.jobId,s.leaseId,s.operationId,status,pair?.replyFrameId??null,pair?.originalFrameId??null]),
  });
}
