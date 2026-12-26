const testProject='https://bmwhojszsnxliekkhrka.supabase.co';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Register only on TEST, even if a different deployment overrides its public URL.
// The handler verifies the original root on each request and projects the response.
// The RPC independently checks current merchant, room and consent for every read.
export function createPrivateRelayEvidenceReader({db,projectUrl,publicSupabaseUrl,enabled}){
  if(enabled!==true||projectUrl!==testProject||publicSupabaseUrl!==testProject)return null;
  return async ({actor,tenantId,operationId})=>{
    if(operationId!==null&&(typeof operationId!=='string'||!uuid.test(operationId)))return null;
    try{
      const {data,error}=await db.rpc('mobilerun_private_reply_evidence',{
        p_action:'read',p_tenant:tenantId,p_actor:actor,p_operation:operationId,
      });
      return error?null:data;
    }catch{
      // Treat unavailable storage like missing evidence. Never return raw database errors.
      return null;
    }
  };
}
