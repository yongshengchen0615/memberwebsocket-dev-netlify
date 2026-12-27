import { PlatformError } from './platform-policy.mjs';
import { readRequestBytes } from './request-ingress.mjs';

const testProject='https://bmwhojszsnxliekkhrka.supabase.co';
const testOrigin='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app';
const fields=['action','idToken','tenantId','requestId','step'];
const uuid4=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const bookingId=value=>typeof value==='string'&&value.startsWith('BOOK-')&&uuid4(value.slice(5));
const disabled=()=>new PlatformError(404,'ACTION_NOT_FOUND','單筆預約測試未開放。');

// Only platform-api supplies this server-side configuration. Neither an
// allowed CORS origin nor the public project URL alone establishes TEST.
export async function platformOaStep({db,actor,body,origin,publicSupabaseUrl,readOaEnv,fetchImpl,validId}){
  if(origin!==testOrigin||publicSupabaseUrl!==testProject||readOaEnv?.('SUPABASE_URL')!==testProject)throw disabled();
  const {tenantId,requestId,step}=body;
  const pending=step==='pending';
  if(Object.keys(body).some(key=>!fields.includes(key))||!validId(tenantId)||
    (pending?Object.hasOwn(body,'requestId'):!bookingId(requestId)||!['arm','observe','confirm','revoke'].includes(step)))
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家、預約編號和測試步驟。');

  const root=await db.rpc('platform_is_root_super_admin',{p_actor:actor});
  if(root.error||root.data!==true)throw new PlatformError(403,'PLATFORM_ROOT_REQUIRED','僅原始最高管理員可操作單筆預約測試。');
  // Revocation must still work after the operator shuts off the worker.
  if(step!=='revoke'&&(readOaEnv('MOBILERUN_OA_SINGLE_ENABLED')!=='true'||
      readOaEnv('MOBILERUN_RELAY_ENABLED')!=='true'||readOaEnv('MOBILERUN_OA_TRIAL_ENABLED')!=='true'))throw disabled();
  const advance=!pending&&step!=='revoke';
  const worker=advance?readOaEnv('MOBILERUN_RELAY_WORKER_SECRET'):null;
  if(advance&&((readOaEnv('MOBILERUN_OA_TRIAL_CONFIRM_ENABLED')==='true')!==(step==='confirm')||
      typeof worker!=='string'||!/^[!-~]{1,256}$/.test(worker)))throw disabled();

  // SQL rechecks the original owner and the separately authorized, exact
  // scope at every transition. No caller-supplied grant, device or evidence.
  try{
    if(pending){
      const {data,error}=await db.rpc('platform_mobilerun_oa_pending',{p_actor:actor,p_tenant:tenantId});
      if(error||!bookingId(data?.requestId)||Object.keys(data).length!==2||
          !['approved','armed','bound','observe','confirm'].includes(data.stage))throw Error();
      return {requestId:data.requestId,stage:data.stage};
    }
    const {data,error}=await db.rpc('platform_mobilerun_oa_step',{
      p_actor:actor,p_tenant:tenantId,p_request:requestId,p_step:step,
    });
    const stage=step==='arm'?'armed':step==='revoke'?'revoked':step;
    const dispatch=step==='observe'||step==='confirm';
    if(error||data?.stage!==stage||Object.keys(data).length!==(dispatch?2:1))throw Error();
    if(!dispatch)return {stage};
    if(!uuid4(data.permit))throw Error();

    const response=await fetchImpl(testProject+'/functions/v1/mobilerun-booking-relay',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(35_000),
      headers:{'x-relay-worker':worker,'x-oa-trial-permit':data.permit},
    });
    if(response.status!==200||response.redirected||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'){
      void response.body?.cancel().catch(()=>{});
      throw Error();
    }
    const counts=JSON.parse(new TextDecoder().decode(await readRequestBytes(response,128,3000)));
    const confirmed=step==='confirm'?1:0;
    if(counts?.matched!==1||counts.confirmed!==confirmed||Object.keys(counts).length!==2)throw Error();
    return {stage,matched:1,confirmed};
  }catch{
    // A timeout may have happened after commit. Never replay an ambiguous
    // SQL step or send a second relay request, even for an empty match.
    throw new PlatformError(409,'OA_STEP_UNVERIFIED','無法確認本次結果，請停止操作並核對紀錄，勿重送。');
  }
}
