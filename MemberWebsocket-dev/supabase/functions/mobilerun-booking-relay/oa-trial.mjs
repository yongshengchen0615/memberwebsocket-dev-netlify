import { validRelayDestination } from '../_shared/mobilerun-route-input.mjs';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

// The worker can redeem an existing permit only. It cannot select a chat,
// submit a body, request a mode or supply observations via HTTP.
export async function runOaTrial({permit,deviceId,allowConfirm,allowJump,rpc,phoneFactory}){
  if(!uuid(permit)||!uuid(deviceId))return null;
  const target={p_permit:permit,p_device:deviceId};
  const grant=await rpc('mobilerun_oa_trial_begin',{...target,p_allow_confirm:allowConfirm===true});
  if(!uuid(grant?.lease))return null;
  const scope={...target,p_lease:grant.lease};
  const authorize=()=>rpc('mobilerun_oa_trial_live',scope);
  const finish=p_observed=>rpc('mobilerun_oa_trial_finish',{...scope,p_observed});
  let attempted=false;
  try{
    const {mode,chat,references}=grant;
    if((mode!=='observe'&&!(mode==='confirm'&&allowConfirm===true))||!validRelayDestination(chat)||
      !Array.isArray(references)||references.length<1||references.length>10||
      !references.every(uuid)||new Set(references).size!==references.length)return null;
    // A separate, single-use database grant is required in each phase.
    // The point stays inside the phone adapter and is never supplied via RPC.
    const reserveJump=allowJump===true&&references.length===1
      ?p_source=>rpc('mobilerun_oa_trial_jump',{...scope,p_source}):null;
    const observed=await phoneFactory().observeOaPair(chat,references,authorize,reserveJump);
    if(await authorize()!==true)throw Error('TRIAL_SCOPE_INACTIVE');
    attempted=true;
    const result=await finish(observed);
    if(!result)return null;
    const {matched,confirmed}=result;
    if(!Number.isInteger(matched)||matched<0||matched>observed.length||
      !Number.isInteger(confirmed)||confirmed<0||confirmed>matched||(mode==='observe'&&confirmed!==0))return null;
    return {matched,confirmed};
  }finally{
    // Before submission, consume on failure with zero observations. Never
    // repeat an ambiguous finish. A lost cleanup leaves only a bounded lease.
    if(!attempted)await finish([]);
  }
}
