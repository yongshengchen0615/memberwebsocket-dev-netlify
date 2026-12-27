// TEST control plane. The database owns the route and the expiry. Never
// forward a raw RPC response, a provider identifier, an URL or chat text.
import { PlatformError } from './platform-policy.mjs';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x);
const minutes=n=>Number.isInteger(n)&&n>=1&&n<=1440;
const prefix='platform.root.mobilerun.';
const testProject='https://bmwhojszsnxliekkhrka.supabase.co';
export const recognitionProject=(actual,publicUrl)=>actual===testProject&&publicUrl===testProject;
export const recognitionActions=new Set([prefix+'recognition.read',prefix+'recognition.save',prefix+'evidence']);

export function recognitionPreference(row,tenantId){
  if(!uuid(tenantId)||row?.tenantId!==tenantId||typeof row.enabled!=='boolean'||typeof row.ready!=='boolean'||
    !minutes(row.intervalMinutes)||!(uuid(row.revision)||(row.revision===null&&!row.enabled&&row.intervalMinutes===60)))return null;
  const {enabled,intervalMinutes,revision,ready}=row;
  return {tenantId,enabled,intervalMinutes,revision,ready};
}

function crop(image){
  const {width,height,rgb}=image??{};
  if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=2048)||width*height>160000||
     typeof rgb!=='string'||rgb.length!==width*height*4||!/^[A-Za-z0-9+/]+$/.test(rgb))return null;
  return {width,height,rgb};
}
function metadata(row,now,history=false){
  if(!uuid(row?.operationId))return null;
  const {operationId,capturedAt,expiresAt,result,missing,noticeStatus,notifiedAt}=row;
  if(!Number.isSafeInteger(capturedAt)||capturedAt<=0||capturedAt>now||
    (history?now-capturedAt>=7*86400000:!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt-capturedAt>120000)||
    (!history&&!(result==='failed'?missing==='first':missing===null||result==='review'&&missing==='second'))||
    !['confirmed','review','failed'].includes(result)||
    ![null,'pending','sending','failed','skipped','accepted'].includes(noticeStatus)||
    (result!=='confirmed'&&noticeStatus!==null))return null;
  if(noticeStatus==='accepted'){
    if(typeof notifiedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(notifiedAt)||
      !Number.isFinite(Date.parse(notifiedAt))||Date.parse(notifiedAt)<capturedAt||Date.parse(notifiedAt)>now)return null;
  }else if(notifiedAt!==null)return null;
  return {operationId,capturedAt,result,noticeStatus,notifiedAt,...(history?{}:{expiresAt,missing})};
}
function evidence(row,tenantId,operationId){
  if(row?.tenantId!==tenantId)return null;
  const now=Date.now();
  if(operationId===null){
    if(!Array.isArray(row.items)||!Array.isArray(row.history)||row.items.length+row.history.length>20)return null;
    const items=row.items.map(item=>metadata(item,now));
    const history=row.history.map(item=>metadata(item,now,true));
    const all=[...items,...history];
    if(all.some(item=>!item)||new Set(all.map(item=>item.operationId)).size!==all.length)return null;
    return {tenantId,items,history};
  }
  const item=metadata(row,now);
  if(!item||item.operationId!==operationId)return null;
  if(item.missing!==null)return {tenantId,...item,first:null,second:null};
  const first=crop(row.first),second=crop(row.second);
  return first&&second?{tenantId,...item,first,second}:null;
}

// The platform handler has already verified the platform identity, the rate
// limit and super-admin status. SQL repeats the narrow root gate under lock.
export async function recognitionRequest(db,body,actor){
  const save=body.action===prefix+'recognition.save',review=body.action===prefix+'evidence';
  const fields=['action','idToken','tenantId',...(review?['operationId']:save?['enabled','intervalMinutes','revision']:[])];
  const {tenantId,operationId=null,enabled,intervalMinutes,revision}=body;
  if(!recognitionActions.has(body.action)||!uuid(tenantId)||Object.keys(body).some(k=>!fields.includes(k))||
    (review&&operationId!==null&&!uuid(operationId))||
    (save&&(typeof enabled!=='boolean'||!minutes(intervalMinutes)||!(revision===null||uuid(revision)))))
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家、紀錄與檢查間隔。');
  const root=await db.rpc('platform_is_root_super_admin',{p_actor:actor});
  if(root?.error||root?.data!==true)throw new PlatformError(403,'PLATFORM_ROOT_REQUIRED','僅原始總管理員可使用此功能。');
  const args={p_actor:actor,p_tenant:tenantId};
  if(review){
    const r=await db.rpc('platform_mobilerun_recognition_evidence',{...args,p_operation:operationId});
    const data=!r.error&&evidence(r.data,tenantId,operationId);
    if(!data)throw new PlatformError(404,'EVIDENCE_UNAVAILABLE','紀錄不存在或已無法檢視。');
    return data;
  }
  const r=await db.rpc('platform_mobilerun_recognition',{...args,p_action:save?'save':'read',
    p_enabled:save?enabled:null,p_interval:save?intervalMinutes:null,p_revision:save?revision:null});
  const data=!r.error&&recognitionPreference(r.data,tenantId);
  if(!data||(save&&(!data.revision||data.revision===revision||data.enabled!==enabled||data.intervalMinutes!==intervalMinutes)))
    throw new PlatformError(409,'RECOGNITION_CHANGED','無法確認辨識設定，請重新讀取。');
  return data;
}
