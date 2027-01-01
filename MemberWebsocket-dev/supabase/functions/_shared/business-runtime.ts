import { tenantStoragePath } from "./tenant-storage-path.ts";
import { readMerchantForwardingUsage } from './merchant-forwarding-usage.mjs';
import { createClient as baseClient } from 'npm:@supabase/supabase-js@2.57.0';
import { assertBusinessAction,assertBusinessRpc,businessResponse,actionFeatures,prepareBusinessAction,adminCanReviewTechnicians } from './business-policy.mjs';
import { frontdeskRouteCredentials } from './frontdesk-default.mjs';
import { openCredentials } from './platform-crypto.mjs';
import { resolvePlatformEncryptionKey } from './platform-key.mjs';
import { tenantExpired, tenantNotStarted, assertTenantStarted, assertTenantIdentity } from './tenant-access.mjs';
import { verifyMerchantAdminIdToken, createDeploymentLineVerifiers, lineTokenAudienceHint } from './platform-auth.mjs';
import { merchantOnboarding, featureLineReady } from './merchant-onboarding.mjs';
import { scheduleBookingNotificationWake } from './booking-notification-wake.mjs';
import { notificationToken } from './notification-routes.mjs';
import { readRequestBytes } from './request-ingress.mjs';
import { serverFailureTrace } from './server-errors.mjs';
import { adminReadRateLimitParams } from './admin-rate-budget.mjs';
import { assertOperatorAction, configuredOwnerAdminScope, operatorFeatureScope } from './merchant-operator-policy.mjs';
import { partitionRateLimitParams } from './api-rate-policy.mjs';
import { verifyPortalIdle } from './portal-idle-session.mjs';
export type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.0';
type Context=Record<string,any>;
import { scope, rawEnv, businessContext, businessEnv, businessFetch } from './business-scope.ts';
export { businessContext, businessEnv, businessFetch, memberSystemFooter } from './business-scope.ts';
// Resolve only on authenticated admin traffic; unit tests and disabled
// administration paths must never need env permissions just to import runtime.
let deployedAdminChannels: ReturnType<typeof createDeploymentLineVerifiers> | null = null;
export const deploymentAdminChannelId = () => {
 if (!deployedAdminChannels) deployedAdminChannels = createDeploymentLineVerifiers({
  projectUrl:rawEnv('SUPABASE_PUBLIC_URL') || rawEnv('SUPABASE_URL'),
  resolveAdminLiffId:async()=>{
   const result=await control().rpc('platform_default_admin_login_get');
   if(result.error||!result.data?.adminLiffId)throw Error('GLOBAL_ADMIN_LOGIN_UNAVAILABLE');
   return result.data.adminLiffId;
  },
 });
 return deployedAdminChannels.adminChannelId();
};
const control=()=>baseClient(rawEnv('SUPABASE_URL'),rawEnv('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
// Called only after provider, tenant and original session grants are verified.
export async function assertMemberPortalIdle(identity:{lineUserId:string},channel:string){
 const c=scope.getStore(),request=c?.portalIdleRequest;
 if(!c||!request||!c.portal_idle_policy)return;
 if((request.input?.operation==='touch'&&!request.action.endsWith('.session.status'))||(request.input?.operation==='end'&&!request.action.endsWith('.session.logout')))
  throw Object.assign(Error('無法確認此頁面的登入工作階段。'),{status:400,code:'PORTAL_IDLE_INVALID'});
 await verifyPortalIdle({rpc:async(name:string,args:any)=>{const result=await control().rpc(name,args);if(result.error)throw Object.assign(Error('目前無法確認登入工作階段。'),{status:503,code:'PORTAL_IDLE_UNAVAILABLE'});return result.data;},tenantId:c.id,role:'member',identity,channel:c.portalIdleMemberGroup||channel,
  configuredMinutes:c.portal_idle_policy.member??null,input:request.input,bootstrap:request.action.endsWith('.session.claim'),activityEndpoint:/\.session\.(?:status|logout)$/.test(request.action)});
}

function storageAdapter(storage:any,c:Context){return new Proxy(storage,{get(target,key){
 if(c.authorizeExternal&&['createBucket','updateBucket','emptyBucket','deleteBucket'].includes(String(key)))
  return(...args:any[])=>c.authorizeExternal().then(()=>target[key](...args));
 if(key!=='from')return typeof target[key]==='function'?target[key].bind(target):target[key];
 return(bucket:string)=>{const client=target.from(bucket);return new Proxy(client,{get(object,method){
  const original=object[method];if(typeof original!=='function')return original;
  return(...args:any[])=>{
   if(['remove','createSignedUrls'].includes(String(method)))args[0]=args[0].map((p:string)=>tenantStoragePath(p,c.id));
   else if(['move','copy'].includes(String(method))){args[0]=tenantStoragePath(args[0],c.id);args[1]=tenantStoragePath(args[1],c.id);}
   else if(String(method)==='list')args[0]=args[0]?tenantStoragePath(args[0],c.id):c.id;
   else if(['upload','update','download','createSignedUrl','createSignedUploadUrl','getPublicUrl','info','exists'].includes(String(method)))args[0]=tenantStoragePath(args[0],c.id);
   if(c.authorizeExternal&&['upload','update','remove','move','copy','createSignedUploadUrl'].includes(String(method)))
    return c.authorizeExternal().then(()=>original.apply(object,args));
   return original.apply(object,args);
  };
 }});};
}});}
export function createClient(url:string,key:string,options?:any):import('npm:@supabase/supabase-js@2.57.0').SupabaseClient{
 // Server clients use a service key, not a renewable browser login. Omitted
 // auth options must not leave a refresh interval alive after every request.
 const args=[url,key,{...options,auth:{persistSession:false,autoRefreshToken:false,...options?.auth}}] as const;
 const c=scope.getStore();if(!c)return baseClient(...args);
 const client=baseClient(args[0],args[1],{...args[2],db:{...args[2]?.db,schema:c.runtime_schema},global:{...args[2]?.global,
  fetch:async(input:RequestInfo|URL,init?:RequestInit)=>{
   const active=scope.getStore();if(active&&active.id!==c.id)throw Error('CROSS_BUSINESS_SCHEMA');
   const current=active||c,headers=new Headers(input instanceof Request?input.headers:undefined);
   new Headers(init?.headers).forEach((value,key)=>headers.set(key,value));
   // These markers are created only after provider verification, never copied
   // from request/caller headers. PostgREST validates and locks this authority
   // in the same transaction as every scoped table/RPC statement.
   for(const name of ['x-platform-admin-actor','x-platform-admin-tenant','x-platform-admin-issued-at','x-platform-admin-grant-version'])headers.delete(name);
   if(current.verifiedAdmin){
    headers.set('x-platform-admin-actor',current.verifiedAdmin.actor);
    headers.set('x-platform-admin-tenant',current.id);
    headers.set('x-platform-admin-issued-at',current.verifiedAdmin.issuedAt);
    const grantVersion=current.operatorGrantVersion??current.ownerAdminGrantVersion;
    if(grantVersion!=null)headers.set('x-platform-admin-grant-version',String(grantVersion));
   }
   init={...init,headers};
   for(let attempt=0;;attempt++){
    const result=await (args[2]?.global?.fetch||fetch)(input,init);
    if(result.ok||attempt>=6)return result;
    const error=await result.clone().json().catch(()=>null);
    // These PostgREST errors occur before SQL executes. Approval reloads its
    // schema cache asynchronously; retry only these known, non-executed requests.
    if(!['PGRST106','PGRST202','PGRST204','PGRST205'].includes(error?.code))return result;
    await new Promise(resolve=>setTimeout(resolve,250));
   }
  }}} as any);
 return new Proxy(client,{get(target,key){
  if(key==='businessFeatures')return c.features;
  if(key==='businessEntitlements')return c.entitlements;
  if(key==='storage')return storageAdapter(target.storage,c);
  if(key==='schema')return(name:string)=>{if(name!==c.runtime_schema)throw Error('CROSS_BUSINESS_SCHEMA');return client;};
  if(key==='rpc')return(name:string,params?:any,options?:any)=>{
   const active=scope.getStore();
   if(active && active.id!==c.id)throw Error('CROSS_BUSINESS_SCHEMA');
   const current=active||c;
   if(name==='platform_member_optional_booking_closed_dates'||name==='platform_member_optional_booking_date_technicians')return control().rpc(name,{
    p_tenant_id:current.id,p_member_id:params?.p_member_id,p_start_date:params?.p_start_date,p_end_date:params?.p_end_date,
   });
   if(name==='platform_member_booking_technician_closed_dates'||name==='platform_member_booking_date_technicians')return control().rpc(name,{
    p_tenant_id:current.id,...(typeof params?.p_member_id==='string'?{p_member_id:params.p_member_id}:{}),p_start_date:params?.p_start_date,p_end_date:params?.p_end_date,
   });
   if(name==='platform_booking_technician_leave_calendar'||name==='platform_admin_booking_technician_leave_calendar'||name==='platform_admin_booking_primary_technician_leave_calendar'
     ||name==='platform_admin_booking_activity_exclusive_leave_calendar')return control().rpc(name,{
    p_tenant_id:current.id,p_start_date:params?.p_start_date,p_end_date:params?.p_end_date,
   });
   if(name==='platform_booking_legacy_closures')return control().rpc(name,{
    p_tenant_id:current.id,p_actor:params?.p_actor,p_issued_at:params?.p_issued_at,p_item:params?.p_item,p_version:params?.p_version,
   });
   if(name==='platform_member_booking_active_technicians')return control().rpc(name,{p_tenant_id:current.id});
   if(name==='platform_booking_roster_hours_summary')return control().rpc(name,{p_tenant_id:current.id});
   if(name==='platform_technician_booking_availability')return control().rpc(name,{
    p_tenant_id:current.id,p_technician_ids:params?.p_technician_ids,p_date:params?.p_date,
   });
   if(name==='get_line_messaging_token')return Promise.resolve({data:notificationToken(current,'member')||null,error:null});
   // A single service-only, non-tenant SMS reservation is shared across
   // merchants. Never relax the generic cross-business schema boundary.
   if(name==='reserve_phone_sms_cooldown')return control().rpc(name,{
    p_member_hash:params?.p_member_hash,p_destination_hash:params?.p_destination_hash,
   });
   if(name==='get_grant_dispatch_secret'||name==='get_e2e_artifact_retention_secret')return control().rpc(name);
   if(name==='booking_notification_config')return control().rpc(name).then(({data,error}:any)=>({error,data:error?null:{BOOKING_NOTIFICATION_DISPATCH_SECRET:data?.BOOKING_NOTIFICATION_DISPATCH_SECRET,
    LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN:notificationToken(current,'admin'),LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN:notificationToken(current,'member'),
    ADMIN_NOTIFICATIONS_DISABLED:current.module_line?.booking?.notifications?.admin?.mode==='disabled',
    MEMBER_NOTIFICATIONS_DISABLED:current.module_line?.booking?.notifications?.member?.mode==='disabled',
    LINE_BOOKING_FRONTDESK_CHANNEL_ACCESS_TOKEN:notificationToken(current,'frontdesk'),FRONTDESK_NOTIFICATIONS_DISABLED:current.module_line?.booking?.frontdesk?.enabled!==true}}));

   // These are server-owned notification worker actions. Bind tenant and OA
   // exclusively to the verified business runtime, never caller JSON.
   if(name==='platform_booking_copy_frontdesk')
     return control().rpc(name,{p_tenant_id:current.id});
   if(name==='platform_notification_admin_fanout')
     return control().rpc(name,{p_tenant_id:current.id});
   // Separate first-join notice worker. A request/job cannot select another
   // merchant, a recipient, a channel, or arbitrary message content.
   if(name==='platform_queue_member_join_admin_notices'||name==='platform_claim_member_join_admin_notices')
     return control().rpc(name,{p_tenant_id:current.id,p_limit:params?.p_limit});
   if(name==='platform_read_member_join_admin_notice')
     return control().rpc(name,{p_tenant_id:current.id,p_id:params?.p_id,p_attempt:params?.p_attempt});
   if(name==='platform_finish_member_join_admin_notice')
     return control().rpc(name,{p_tenant_id:current.id,p_id:params?.p_id,p_attempt:params?.p_attempt,p_result:params?.p_result});
   // The private reward outbox accepts only a scoped receipt and its lease.
   // Recipient, channel and credited reward are read from the control plane.
   if(name==='platform_claim_membership_reward_notices')
     return control().rpc(name,{p_tenant_id:current.id,p_limit:params?.p_limit});
   if(name==='platform_read_membership_reward_notice')
     return control().rpc(name,{p_tenant_id:current.id,p_receipt:params?.p_receipt,p_attempt:params?.p_attempt});
   if(name==='platform_finish_membership_reward_notice')
     return control().rpc(name,{p_tenant_id:current.id,p_receipt:params?.p_receipt,p_attempt:params?.p_attempt,p_result:params?.p_result});
   if(name==='platform_notification_delivery_recipient'){
     const adminRoute=current.module_line?.booking?.notifications?.admin;
     if(adminRoute?.mode!=='custom'||!/^U[0-9a-f]{32}$/.test(params?.p_actor||''))
       return Promise.resolve({data:null,error:null});
     const db=control();
     const recipient=db.rpc(name,{
       p_tenant_id:current.id,p_actor:params.p_actor,
       p_messaging_channel_id:adminRoute.channelId
     });
     if(!Object.hasOwn(params,'p_first_attempt_at'))return recipient;
     // Only the outbox worker supplies this timestamp. Resolve the current
     // destination first, then check its verified binding. Never redirect a
     // prior attempt to a replacement, even under the same management login.
     const first=params.p_first_attempt_at;
     if(typeof first!=='string'||!Number.isFinite(Date.parse(first)))return Promise.resolve({data:null,error:null});
     return recipient.then(async result=>{
       if(result.error||!result.data?.recipientId)return result;
       const status=await db.rpc('platform_notification_recipient_status',{
         p_tenant_id:current.id,p_actor:params.p_actor,p_issued_at:first
       });
       if(status.error)return {data:null,error:status.error};
       const binding=status.data;
       // Postgres timestamps can have finer precision than JS milliseconds.
       // On a tie the binding may have changed after the original send.
       return binding?.bound===true&&binding.messagingChannelId===adminRoute.channelId&&
         typeof binding.verifiedAt==='string'&&Date.parse(binding.verifiedAt)<Date.parse(first)
         ?result:{data:null,error:null};
     });
   }
   if(name==='platform_technician_booking_delivery'||name==='platform_admin_technician_edit_delivery'||name==='platform_admin_technician_cancel_delivery'){
    // Only the private booking worker asks with its outbox ID + live lease.
    // SQL derives the recipient through a current same-tenant assignment.
    const db=control();
    return db.rpc(name,{p_tenant_id:current.id,p_id:params?.p_id,p_attempt:params?.p_attempt})
     .then(async ({data,error}:any)=>{
      if(error||!data)return {data:null,error};
      const leaseUntil=typeof data.leaseUntil==='string'?Date.parse(data.leaseUntil):NaN;
      if(data.leaseExpired===true||!Number.isFinite(leaseUntil)||leaseUntil<=Date.now())
       return {data:{leaseExpired:true},error:null};
      try{
       const key=await resolvePlatformEncryptionKey({configuredKey:rawEnv('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db});
       if(leaseUntil<=Date.now())return {data:{leaseExpired:true},error:null};
       const credential=await openCredentials(current.id+':booking:notify:technician',data.envelope,key);
       if(!credential?.channelAccessToken)throw Error('TECHNICIAN_OA_CREDENTIALS_UNAVAILABLE');
       return {data:{recipientId:data.recipientId,card:data.card,token:credential.channelAccessToken,leaseUntil},error:null};
      }catch{return {data:null,error:{message:'TECHNICIAN_OA_CREDENTIALS_UNAVAILABLE'}};}
     });
   }
   if(name==='platform_shared_frontdesk_notice_delivery'){
    const db=control();
    return db.rpc(name,{p_tenant_id:current.id,p_id:params?.p_id,p_attempt:params?.p_attempt})
     .then(async({data,error}:any)=>{
      if(error||!data)return {data:null,error};
      try{
       const {envelope,...safe}=data;
       const key=await resolvePlatformEncryptionKey({configuredKey:rawEnv('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db});
       const credentials=await frontdeskRouteCredentials(current.id,{mode:data.mode,envelope,credentialTenantId:data.credentialTenantId},key);
       if(!credentials?.channelAccessToken)throw Error('SHARED_FRONTDESK_OA_TOKEN_UNAVAILABLE');
       return {data:{...safe,token:credentials.channelAccessToken},error:null};
      }catch{return {data:null,error:{message:'SHARED_FRONTDESK_OA_TOKEN_UNAVAILABLE'}};}
     });
   }
   if(name==='platform_frontdesk_delivery'){
    const db=control();
    return db.rpc('platform_frontdesk_notification_claim_route',{
     p_tenant_id:current.id,p_actor:params?.p_actor,p_id:params?.p_id,p_attempt:params?.p_attempt,
    }).then(async({data,error}:any)=>{
     if(error||!data?.allowed||!data.mode)return {data,error};
     try{
      const {envelope,...safe}=data;
      const key=await resolvePlatformEncryptionKey({configuredKey:rawEnv('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db});
      const credentials=await frontdeskRouteCredentials(current.id,{mode:data.mode,envelope,credentialTenantId:data.credentialTenantId},key);
      if(!credentials?.channelAccessToken)throw Error('FRONTDESK_OA_TOKEN_UNAVAILABLE');
      return {data:{...safe,token:credentials.channelAccessToken},error:null};
     }catch{return {data:null,error:{message:'FRONTDESK_OA_TOKEN_UNAVAILABLE'}};}
    });
   }
   // The tenant is always the verified routing scope, never request JSON.
   if(name==='platform_member_direct_cancel_booking')return control().rpc(name,{
     p_tenant_id:current.id,p_booking_id:params?.p_booking_id,
     p_member_id:params?.p_member_id,p_actor:params?.p_actor,
     p_expected_updated_at:params?.p_expected_updated_at||null,
   });
   // The SQL endpoint is service-role only. Bind tenant, actor and issued-at
   // exclusively from the LINE-verified administrator context, not request JSON.
   if(name==='platform_admin_reject_walkin'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,
     p_actor:current.verifiedAdmin.actor,p_issued_at:current.verifiedAdmin.issuedAt,
     p_body:params?.p_body});
   }
   // Vacation rejection has the same verified LINE-admin and tenant boundary as
   // the existing atomic walk-in rejection; never accept actor or tenant from JSON.
   if(name==='platform_merchant_member_event_ticket_catalog'||name==='platform_merchant_member_direct_event_ticket'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,
     p_actor:current.verifiedAdmin.actor,p_issued_at:current.verifiedAdmin.issuedAt,
     ...(name==='platform_merchant_member_direct_event_ticket'?{
       p_line_user_id:params?.p_line_user_id,p_event_id:params?.p_event_id,p_request_id:params?.p_request_id,
       p_notify_line:params?.p_notify_line===true,
     }:{})});
   }
   if(name==='platform_admin_member_booking'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    // Preserve the trusted booking price headers on the control-plane RPC.
    return baseClient(...args).rpc(name,{p_tenant_id:current.id,p_actor:current.verifiedAdmin.actor,
     p_issued_at:current.verifiedAdmin.issuedAt,p_grant_version:current.operatorGrantVersion??current.ownerAdminGrantVersion??null,
     p_input:params?.p_input});
   }
   if(name==='platform_member_platinum_exchange')return control().rpc(name,{
    p_tenant_id:current.id,p_actor:params?.p_actor,p_member_id:params?.p_member_id,p_input:params?.p_input,
   });
   if(name==='platform_admin_member_join_technicians'||name==='platform_admin_membership_reward_settings'||name==='platform_admin_platinum_exchange'||name==='platform_admin_reorder_technicians'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,p_actor:current.verifiedAdmin.actor,
     p_issued_at:current.verifiedAdmin.issuedAt,p_grant_version:current.operatorGrantVersion??current.ownerAdminGrantVersion??null,
     p_input:params?.p_input});
   }
   if(name==='platform_admin_patch_technician'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,
     p_actor:current.verifiedAdmin.actor,p_issued_at:current.verifiedAdmin.issuedAt,
     p_kind:params?.p_kind,p_body:params?.p_body});
   }
   if(name==='platform_admin_confirm_booking'||name==='platform_admin_cancel_booking'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,
     p_actor:current.verifiedAdmin.actor,p_issued_at:current.verifiedAdmin.issuedAt,
     p_booking:params?.p_booking,p_expected:params?.p_expected,p_note:params?.p_note,
     ...(name==='platform_admin_cancel_booking'?{
      p_grant_version:current.operatorGrantVersion??current.ownerAdminGrantVersion??null,
     }:{})});
   }
   if(name==='platform_admin_reject_vacation'){
    if(!current.verifiedAdmin || params?.p_actor!==current.verifiedAdmin.actor)
     return Promise.resolve({data:null,error:{message:'ADMIN_REQUIRED'}});
    return control().rpc(name,{p_tenant_id:current.id,
     p_actor:current.verifiedAdmin.actor,p_issued_at:current.verifiedAdmin.issuedAt,
     p_body:params?.p_body});
   }
   if(name==='get_line_setting'){
    const keys:Record<string,string>={LINE_MEMBER_LIFF_ID:'memberLiffId',LINE_POINTS_LIFF_ID:'pointsLiffId',LINE_EVENT_LIFF_ID:'eventLiffId',LINE_CALENDAR_LIFF_ID:'calendarLiffId',LINE_BOOKING_LIFF_ID:'bookingLiffId',LINE_ADMIN_LIFF_ID:'adminLiffId'};
    if(keys[params?.p_key])return Promise.resolve({data:current.customLineReady?current.line_config?.[keys[params.p_key]]||null:null,error:null});
   }
   return assertBusinessRpc(current,name,params,target).then(async forwarded=>{
     const budgeted=adminReadRateLimitParams(name, forwarded || params, current.verifiedAdmin?.actor);
     return target.rpc(name,await partitionRateLimitParams(name,budgeted,current.rateAction),options);
    }).catch(error=>{
    // Optional automatic issuance during reads must not block unrelated event
    // records. Explicit manual issuance is rejected by the request preflight.
    if(name==='issue_fixed_tickets'&&error.code==='FEATURE_DISABLED')return {data:0,error:null};
    throw error;
   });
  };
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }}) as any;
}
function subject(token:unknown):string|null {
 try{const part=String(token).split('.')[1];const parsed=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/')));return /^U[0-9a-f]{32}$/.test(parsed.sub)?parsed.sub:null;}catch{return null;}
}
// This subject is only a routing hint. Administrative access is verified below;
// existing handlers retain their own LINE and private admin/member checks.
async function resolve(body:any):Promise<Context|null>{
 const slug=body.business;
 if(slug!==undefined&&(typeof slug!=='string'||!/^admin-[a-f0-9]{32}$|^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug)||slug.length>40))throw Object.assign(Error('商家入口格式不正確。'),{status:400,code:'INVALID_BUSINESS'});
 const actor=subject(body.idToken);if(!slug&&!actor)return null;
 const result=await control().rpc('platform_business_context_v2',{p_actor:actor,p_slug:slug||null});
 if(result.error)throw Object.assign(Error('目前無法確認商家權限。'),{status:503,code:'BUSINESS_ACCESS_UNAVAILABLE'});
 if(!result.data&&slug)throw Object.assign(Error('找不到商家入口。'),{status:404,code:'BUSINESS_NOT_FOUND'});
 return result.data;
}
async function assertBusinessAdmin(c:Context,body:any,name:string,action:string){
 const qualification=c.owner_qualification_status,cutoff=c.admin_access_revoked_before;
 if(!Object.hasOwn(c,'owner_qualification_status')||![null,'approved','pending','rejected','suspended'].includes(qualification)
  ||!Object.hasOwn(c,'admin_access_revoked_before')||(cutoff!==null&&(typeof cutoff!=='string'||!Number.isFinite(Date.parse(cutoff))))
  ||(c.access_revoked_before!=null&&!Number.isFinite(Date.parse(c.access_revoked_before))))
  throw Object.assign(Error('目前無法確認商家權限。'),{status:503,code:'BUSINESS_ACCESS_UNAVAILABLE'});
 if(qualification!=='approved')throw Object.assign(Error(qualification==='suspended'?'管理員資格已停權，請聯絡總管理員。':'請先取得一般管理員資格。'),
  {status:403,code:qualification==='suspended'?'PLATFORM_QUALIFICATION_SUSPENDED':'PLATFORM_QUALIFICATION_REQUIRED'});
 // Qualification revocation applies only to this administrative request. Member
 // scopes continue carrying the tenant cutoff returned by the routing RPC.
 const revoked=Math.max(Date.parse(c.access_revoked_before||'')||0,Date.parse(cutoff||'')||0);
 if(revoked)c.access_revoked_before=new Date(revoked).toISOString();
 // Resolve the trusted admin channel without loading any merchant credentials.
 // This is the same readiness rule credentials() uses for downstream handlers.
 c.adminCustomLineReady=Boolean(c.line_config?.adminLiffId?.startsWith(c.line_config?.adminChannelId+'-'));
 // Account-level login remains pinned. Merchant login accepts its configured
 // LINE audience only if matched by an untrusted JWT hint AND verified by LINE.
 // The merchant Channel comes from the trusted DB scope, never request JSON.
 const merchantChannel=c.adminCustomLineReady ? c.line_config.adminChannelId : null;
 const hinted=lineTokenAudienceHint(body.idToken);
 // A paired merchant login is independent of the shared configuration.
 // A hint only chooses from DB-trusted channels; LINE still verifies it.
 const adminChannel=merchantChannel && hinted===merchantChannel ? merchantChannel : await deploymentAdminChannelId();
 if (!/^\d{5,30}$/.test(adminChannel || '')) throw Object.assign(Error('無法確認管理員 LINE 設定。'),{status:503,code:'LINE_CONFIG_UNAVAILABLE'});
 const identity=await scope.run(c,()=>verifyMerchantAdminIdToken({idToken:body.idToken},adminChannel));
 const isOperator=identity.lineUserId!==c.owner_line_user_id;
 let operatorFeatures=null;
 if(isOperator){
  // Notification-recipient verification is not administrative authorization.
  // Only a root-reviewed, active merchant operator can pass this gate.
  const access=await control().rpc('platform_operator_authorization',{
   p_actor:identity.lineUserId,p_tenant_id:c.id,
   p_issued_at:new Date(identity.issuedAtMs).toISOString(),
  });
  if(access.error)throw Object.assign(Error('目前無法確認管理員權限。'),{code:'BUSINESS_ACCESS_UNAVAILABLE',status:503});
  operatorFeatures=operatorFeatureScope(c.features,access.data);
  if(!operatorFeatures)
   throw Object.assign(Error('尚未取得此商家的後台管理權限；通知綁定不代表後台已核准。'),{
    code:'BUSINESS_ADMIN_REQUIRED',status:403,
   });
  // A scoped operator can never inherit features from the tenant owner.
  c.operatorMerchantFeatures=c.features;
  c.features=operatorFeatures;
  c.operatorGrantVersion=access.data._grantVersion;
  c.operatorActionGrants=access.data._actionGrants;
 }else{
  const ownerAccess=configuredOwnerAdminScope(c.features,c.owner_admin_permissions);
  if(ownerAccess){
   c.ownerAdminGrantVersion=ownerAccess.version;
   if(ownerAccess.features){
    c.operatorMerchantFeatures=c.features;
    c.features=ownerAccess.features;
   }
   c.operatorActionGrants=ownerAccess.actionGrants;
  }
 }
 assertTenantIdentity(c,identity);
 c.verifiedAdminChannelId=adminChannel;
 c.verifiedAdmin={actor:identity.lineUserId,issuedAt:new Date(identity.issuedAtMs).toISOString()};
 // Scoped action grants must be authorized before an idle RPC can touch
 // or create a deadline. The separate root-native path remains unchanged.
 const {portalIdle,...grantBody}=body;
 assertOperatorAction(c.operatorActionGrants,name,action,grantBody);
 if(c.portal_idle_policy){
  const sessionAction=name==='api'&&['admin.session.claim','admin.session.status','admin.session.logout'].includes(action);
  if((portalIdle?.operation==='touch'&&!(sessionAction&&action==='admin.session.status'))||(portalIdle?.operation==='end'&&!(sessionAction&&action==='admin.session.logout')))
   throw Object.assign(Error('無法確認此頁面的登入工作階段。'),{status:400,code:'PORTAL_IDLE_INVALID'});
  // A session action needs no private setup reads: verify merchant/feature
  // availability before creating, renewing, or ending its idle marker.
  if(sessionAction)assertBusinessAction(c,action,grantBody);
  await verifyPortalIdle({rpc:async(name:string,args:any)=>{const result=await control().rpc(name,args);if(result.error)throw Object.assign(Error('目前無法確認登入工作階段。'),{status:503,code:'PORTAL_IDLE_UNAVAILABLE'});return result.data;},tenantId:c.id,role:'admin',identity,channel:adminChannel,configuredMinutes:c.portal_idle_policy.admin??null,input:portalIdle,bootstrap:sessionAction&&action==='admin.session.claim',activityEndpoint:sessionAction&&['admin.session.status','admin.session.logout'].includes(action)});
 }

 // Check the independent SQL authority again before external side effects.
 // In-flight administrative writes are also protected by SQL pre-request gates.
 c.authorizeExternal=async()=>{
  if(isOperator){
   const result=await control().rpc('platform_operator_authorization',{
    p_actor:c.verifiedAdmin.actor,p_tenant_id:c.id,p_issued_at:c.verifiedAdmin.issuedAt,
   });
   if(result.error||!result.data||result.data._grantVersion!==c.operatorGrantVersion||Object.entries(c.features).some(([feature,enabled])=>
      enabled===true&&result.data[feature]!==true))
    throw Object.assign(Error('管理權限已變更，請重新確認。'),{status:403,code:'BUSINESS_ADMIN_REQUIRED'});
   return;
  }
  const result=await control().rpc('platform_recheck_owner_admin_revision',{
   p_actor:c.verifiedAdmin.actor,p_tenant_id:c.id,p_issued_at:c.verifiedAdmin.issuedAt,
   p_grant_version:c.ownerAdminGrantVersion??null,
  });
  if(result.error||result.data!==true)throw Object.assign(Error('管理權限已變更，請重新確認。'),{status:403,code:'BUSINESS_ADMIN_REQUIRED'});
 };
}
async function credentials(c:Context,feature?:string,identityOnly=false){
 c.adminCustomLineReady=Boolean(c.line_config?.adminLiffId?.startsWith(c.line_config?.adminChannelId+'-'));
 const module=feature?c.module_line?.[feature]:null;
 c.active_feature=feature;
 if(module)c.line_config={...c.line_config,...module.line};
 const configured=module?module.credentialsConfigured===true:c.credentials_configured;
 c.customLineReady=feature?featureLineReady(feature,c.line_config):merchantOnboarding({status:c.status,features:c.features,line:c.line_config,credentialsConfigured:configured}).configurationComplete;
 // Session operations only need the trusted Login identity; no Messaging
 // envelope or notification route is needed to claim/check/close a session.
 if(identityOnly){c.notificationCredentials={};return;}
 const db=control();
 if(configured){
  const result=await db.rpc(module?'platform_module_credentials':'platform_business_credentials',module?{p_tenant_id:c.id,p_feature:feature}:{p_tenant_id:c.id});
  if(result.error||!result.data)throw Error('BUSINESS_CREDENTIALS_UNAVAILABLE');
  const key=await resolvePlatformEncryptionKey({configuredKey:rawEnv('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db});
  c.credentials=await openCredentials(module&&result.data.scope==='module'?c.id+':'+feature:c.id,module?result.data.envelope:result.data,key);
 }
 c.notificationCredentials={};
 if(module?.notifications && Object.keys(module.notifications).length){
  const result=await db.rpc('platform_notification_credentials',{p_tenant_id:c.id,p_feature:feature});
  for(const purpose of ['admin','member','frontdesk']){
   const mode=module.notifications[purpose]?.mode;
   if(mode==='disabled')c.notificationCredentials[purpose]='';
   else if(mode==='custom'){
    // A broken outgoing channel must not block non-LINE business operations.
    // Override with an empty token on failure so this purpose can never fall
    // back to a different account; delivery records its configuration failure.
    c.notificationCredentials[purpose]='';
    try{
     if(result.error||result.data?.[purpose]?.mode!=='custom')continue;
     const key=await resolvePlatformEncryptionKey({configuredKey:rawEnv('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db});
     const secret=await openCredentials(c.id+':'+feature+':notify:'+purpose,result.data[purpose].envelope,key);
     c.notificationCredentials[purpose]=secret?.channelAccessToken||'';
    }catch{ /* fail closed for this purpose only */ }
   }
  }
 }
}
// Server-only entry after a native grant has committed a fresh delivery proof.
export async function withNativeGrantNotice<T>(
 target:{tenantId:string,business:string},feature:'points'|'membership',required:string[],
 authorizeWorkbench:()=>Promise<void>,run:()=>Promise<T>,
):Promise<T>{
 const verifyContext=async()=>{
  await authorizeWorkbench();
  const result=await control().rpc('platform_business_context_v2',{p_actor:null,p_slug:target.business});
  const c=result.data as Context|null;
  if(result.error||!c||c.id!==target.tenantId||c.slug!==target.business||c.status!=='active'||tenantNotStarted(c)||tenantExpired(c)||
    c.runtime_schema!=='business_'+target.tenantId.replaceAll('-','')||!c.isolation_verified_at||
    c.isolation_version!=='business-v1-20261019'||!Number.isSafeInteger(c.version)||
    required.some(key=>c.features?.[key]!==true))throw Error('WORKBENCH_NOTICE_SCOPE_CHANGED');
  return c;
 };
 const c=await verifyContext();
 const version=c.version;
 await credentials(c,feature);
 c.authorizeExternal=async()=>{
  if((await verifyContext()).version!==version)throw Error('WORKBENCH_NOTICE_SCOPE_CHANGED');
 };
 return scope.run(c,run);
}
export async function withBusinessModule<T>(feature:string,run:()=>Promise<T>):Promise<T>{
 const current=scope.getStore();if(!current)return run();
 const c:Context={...current,credentials:undefined,notificationCredentials:undefined};
 if(c.features?.[feature]!==true)throw Object.assign(Error('此功能已停用。'),{code:'FEATURE_DISABLED',status:403});
 await credentials(c,feature);return scope.run(c,run);
}
const sessionSurface=/^user\.(member|points|event|calendar|booking)\.session\.(claim|status|logout)$/;
const identityFeatures:Record<string,string>={member:'membership',points:'points',event:'events',calendar:'calendar',booking:'booking'};
function requestModule(name:string,body:any,context?:Context):string|undefined{
 if(name==='booking-line-notifications')return 'booking';
 if(name==='scheduled-grant-messages')return undefined;
 const action=policyAction(name,body),session=sessionSurface.exec(action);
 // Session authorization deliberately remains a workspace operation in
 // actionFeatures. Its LINE identity still belongs to the named surface,
 // including logout/status after that feature's grant has been revoked.
 if(session)return identityFeatures[session[1]];
 const features=actionFeatures(action,body),primary=features?.[0];
 if(context && /^user\.member\.(bootstrap|profile\.save|terms\.accept)$/.test(action)){
  // Shared member profile/terms are also used from booking and other approved
  // LIFFs. aud is only a routing hint, never identity or authorization proof:
  // choose solely from this tenant's granted, valid LINE configurations. The
  // downstream verifier must still validate the token with LINE against the
  // selected database Channel and enforce the existing session/cutoff checks.
  let audience:unknown;
  try{audience=JSON.parse(atob(String(body.idToken).split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).aud;}catch{}
  // Test-session requests may carry no LINE ID token. Leave their existing
  // authentication branch (and malformed token rejection) to the endpoint.
  if(typeof audience!=='string')return primary;
  const candidates=Object.values(identityFeatures).filter(feature=>context.features?.[feature]===true
   && featureLineReady(feature,{...context.line_config,...context.module_line?.[feature]?.line}));
  const matched=candidates.find(feature=>({...context.line_config,...context.module_line?.[feature]?.line}).memberChannelId===audience);
  if(matched)return matched;
  // Do not fall back to a global Channel when only another configured LIFF can
  // legitimately enter this shared foundation route. Legacy unconfigured
  // tenants and an explicitly configured membership Channel retain their path.
  if(candidates.length && (!primary || !candidates.includes(primary)))throw Object.assign(Error('LINE 登入已失效，請重新登入。'),{status:401,code:'AUTH_INVALID'});
 }
 return primary;
}

const jobs=new Set(['booking-line-notifications','scheduled-grant-messages','e2e-artifact-retention']);
const jobAllowed=(name:string,c:Context)=>name==='scheduled-grant-messages'
 ? ['membership','points','events'].some(key=>c.features?.[key]):c.features?.[name==='booking-line-notifications'?'booking':'testing']===true;
function policyAction(name:string,body:any):string{
 const action=String(body.action||body.operation||'');
 if(name==='pointcard-extension-api')return ['member.settings.get','member.redeem'].includes(body.operation)?'user.pointcard.'+body.operation.slice(7):'admin.pointcard.settings.save';
 if(name==='event-ticket-extension-api')return ['member.settings.get','member.today-usable','member.redeem'].includes(body.operation)?'user.event.'+body.operation.slice(7):'admin.event-ticket.settings.save';
 if(name==='booking-cancellation-api')return body.clientType==='member'&&['member.list','member.request'].includes(body.action)?'user.booking.cancellation':'admin.booking.cancellation';
 return action;
}
export function businessHandler(name:string,handler:(request:Request)=>Response|Promise<Response>,options:{maxRequestBytes?:number;allowedOrigins?:()=>Set<string>}={}){
 return async(request:Request):Promise<Response>=>{
  if(request.method!=='POST')return handler(request);
  try{
   const origin=request.headers.get('Origin');
   if(origin&&options.allowedOrigins&&!options.allowedOrigins().has(origin)){
    void request.body?.cancel().catch(()=>{});
    throw Object.assign(Error('目前的網站入口未獲授權使用會員服務，請從店家提供的入口開啟。'),{status:403,code:'ORIGIN_NOT_ALLOWED'});
   }
   const bytes=await readRequestBytes(request,options.maxRequestBytes??8_000_000);
   // Consume once: cloning tees the untrusted stream and retains a second
   // queued copy while routing. Replay exact bytes for endpoint validation.
   request=new Request(request,{body:bytes});
   let body:any;
   try{body=JSON.parse(new TextDecoder().decode(bytes));}catch{return handler(request);}
   if(!body||typeof body!=='object'||Array.isArray(body))return handler(request);
   const c=await resolve(body);
   if(!c){
    const response=await handler(request);
    // Only after the real dispatch-secret check succeeds. Each tenant is run
    // separately, with fresh grants and its own LINE token/outbox/storage prefix.
    if(jobs.has(name)&&response.ok&&!body.business){
     const active=await control().rpc('platform_active_businesses');
     if(active.error)throw Error('BUSINESS_JOBS_UNAVAILABLE');
     for(const tenant of active.data||[]){
      if(tenantNotStarted(tenant)||!jobAllowed(name,tenant))continue;
      await credentials(tenant,requestModule(name,body));
      await scope.run(tenant,()=>handler(new Request(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({...body,business:tenant.slug})})));
     }
    }
    return response;
   }
   assertTenantStarted(c);
   const action=policyAction(name,body),admin=[body.action,body.operation,action].some(value=>String(value||'').startsWith('admin.'));
   // Internal request context is set after routing, never accepted as a rate category from the client.
   c.rateAction=action;
   if(!admin&&typeof body.idToken==='string'&&body.idToken){
    c.portalIdleRequest={action,input:body.portalIdle};
    // Capture the canonical merchant membership audience before per-feature
    // credential routing replaces c.line_config. Actual module verification
    // remains mandatory in auth-contract and precedes this shared idle group.
    const memberGroup=c.module_line?.membership?.line?.memberChannelId||c.line_config?.memberChannelId||rawEnv('LINE_MEMBER_CHANNEL_ID');
    if(/^\d{5,30}$/.test(memberGroup||''))c.portalIdleMemberGroup=memberGroup;
   }
   if(admin)await assertBusinessAdmin(c,body,name,action);
   // Session transport is not a business mutation field. Keep it out of
   // canonical payload/operation hashes so an authorized correction retry
   // after genuine relogin never becomes a different write.
   delete body.portalIdle;
   if(jobs.has(name)&&!admin){
    if(tenantExpired(c))throw Object.assign(Error('使用期限已到，請聯絡總管理員。'),{code:'TENANT_EXPIRED',status:403});
    if(c.status!=='active')throw Object.assign(Error('此商家已停用。'),{code:'TENANT_SUSPENDED',status:403});
    if(!jobAllowed(name,c))throw Object.assign(Error('此功能已停用。'),{code:'FEATURE_DISABLED',status:403});
   }else{
    const prepared=await scope.run(c,()=>prepareBusinessAction(c,action,body,createClient(rawEnv('SUPABASE_URL'),rawEnv('SUPABASE_SERVICE_ROLE_KEY'))));
    assertBusinessAction(c,action,prepared.policyBody);
    body=prepared.body;request=new Request(request,{body:JSON.stringify(body)});
   }
   const settlementRpc:Record<string,string>={
    'admin.booking.status.complete':'complete_booking_with_benefits_request',
    'admin.booking.completed.preview':'correct_completed_booking_request',
    'admin.booking.completed.correct':'correct_completed_booking_request',
    'admin.booking.receipt.register':'register_snapshot_receipt_v2',
    'admin.fixed-tickets.run':'issue_fixed_tickets',
    'admin.member-grants.add':'grant_member_benefits_with_event_bonus',
   };
   // Malformed resource IDs stay with the endpoint's existing 400 validator.
   if(settlementRpc[action]&&(!body.bookingId||/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(body.bookingId))))await scope.run(c,()=>assertBusinessRpc(c,settlementRpc[action],{
    p_booking_id:body.bookingId,p_items:body.items,p_participants:body.participants,p_benefits:body.benefits,p_points:body.points,p_member_line_user_id:body.lineUserId,p_fixed_ticket_id:body.fixedTicketId,
   },createClient(rawEnv('SUPABASE_URL'),rawEnv('SUPABASE_SERVICE_ROLE_KEY'))));
   // This read-only catalogue never sends messages or verifies a channel
   // secret. Keep LINE audience selection and all tenant/auth checks, while
   // avoiding unused Messaging/notification credential reads and decryption.
   // Management sign-in and read-only landing must never depend on optional
    // merchant Messaging/notification credentials. Identity, Owner qualification,
    // tenant state and action authorization were already verified above.
    const adminIdentityOnly=name==='api'&&[
     'admin.platinum.get','admin.platinum.save','admin.platinum.confirm',
     'admin.member-join-technicians.get','admin.member-join-technicians.save',
     'admin.bootstrap','admin.summary','admin.sync.status','admin.membership-rewards.get','admin.membership-rewards.save',
     'admin.session.claim','admin.session.logout','admin.session.status','admin.member-event-tickets.catalog','admin.member-event-tickets.issue',
    ].includes(action);
    const calendarIdentityOnly=name==='booking-admin-api'&&action==='admin.booking.technician-leave.calendar';
   const memberTechnicianIdentityOnly=name==='booking-admin-api'&&['admin.booking.member-technicians.get','admin.booking.member-technicians.save'].includes(action);
   const identityOnly=action==='user.pointcard.platinum.exchange'||sessionSurface.test(action)||adminIdentityOnly||calendarIdentityOnly||memberTechnicianIdentityOnly
     ||(name==='member-profile-api'&&action==='user.member.monthly-tier-benefits');
   await credentials(c,requestModule(name,body,c),identityOnly);
   const response=await scope.run(c,()=>handler(request));
   const edgeRuntime=(globalThis as {EdgeRuntime?:{waitUntil:(task:Promise<unknown>)=>void}}).EdgeRuntime;
   await scheduleBookingNotificationWake(
    {name,context:c,body,response,dispatch:(id:string)=>control().rpc('platform_dispatch_booking',{p_tenant_id:id})},
    edgeRuntime ? (task:Promise<unknown>)=>edgeRuntime.waitUntil(task) : undefined,
   );
   if(name==='api'&&action==='admin.sync.status'&&response.ok&&c.verifiedAdmin){
    const payload=await response.clone().json();
    const data=payload?.data;
    if(payload?.ok===true&&typeof data?.revision==='string'){
     const usage=readMerchantForwardingUsage({db:control(),verified:Boolean(c.verifiedAdmin),tenantId:c.id,
      projectUrl:rawEnv('SUPABASE_PUBLIC_URL')||rawEnv('SUPABASE_URL'),startsAt:c.starts_at??c.created_at,expiresAt:c.expires_at});
     const allowed=adminCanReviewTechnicians(c);
     // Revision observes grant changes, not application counts: a new
     // application must not reload the unrelated membership or booking panels.
     data.revision+=allowed?':t1':':t0';
     if(c.ownerAdminGrantVersion!=null)data.revision+=':owner:'+c.ownerAdminGrantVersion;
     data.pendingTechnicianReviewCount=null;
     if(allowed){
      try{
       const result=await control().rpc('platform_technician_pending_review_count',{p_tenant_id:c.id});
       if(!result.error&&Number.isSafeInteger(result.data)&&result.data>=0)data.pendingTechnicianReviewCount=result.data;
      }catch{/* Older backends or brief count failure do not block existing sync. */}
     }
     data.merchantUsage=await usage;
     return new Response(JSON.stringify(payload),{status:response.status,headers:response.headers});
    }
   }
   if((['admin.bootstrap','admin.summary','admin.pointcards.list','admin.event-tickets.list','admin.integration-overview','admin.member-records.list','user.booking.benefits'].includes(action)||action.startsWith('admin.booking.'))&&response.ok){
    const payload=await response.clone().json();if(payload.ok&&payload.data){
     payload.data=businessResponse(payload.data,c,action);
     if(action==='admin.bootstrap'&&c.verifiedAdmin)payload.data.merchantUsage=await readMerchantForwardingUsage({
      db:control(),verified:true,tenantId:c.id,projectUrl:rawEnv('SUPABASE_PUBLIC_URL')||rawEnv('SUPABASE_URL'),startsAt:c.starts_at??c.created_at,expiresAt:c.expires_at});
     return new Response(JSON.stringify(payload),{status:response.status,headers:response.headers});
    }
   }
   return response;
  }catch(error){
   const e=error as any,status=e.status||503;
   const code=e.code==='BODY_TOO_LARGE'&&options.maxRequestBytes!==undefined?'REQUEST_TOO_LARGE':e.code;
   const requestId=serverFailureTrace('business-router',status,code);
   const allowed=options.allowedOrigins?.()??new Set(['https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app','https://platform--memberwebsocket-dev-netlify.netlify.app','https://develop--memberwebsocket-dev-netlify.netlify.app','https://memberwebsocket-dev-netlify.netlify.app',...rawEnv('ALLOWED_ORIGINS').split(',')]);
   const origin=request.headers.get('Origin')||'';
   return new Response(JSON.stringify({ok:false,status,error:{code:code||'BUSINESS_UNAVAILABLE',message:e.status?e.message:'商家服務暫時無法使用，請稍後重試。',...(requestId?{requestId}:{})}}),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':allowed.has(origin)?origin:'','Vary':'Origin',...(requestId?{'X-Request-Id':requestId}:{})}});
  }
 };
}
export function serveBusiness(name:string,handler:(request:Request)=>Response|Promise<Response>){return Deno.serve(businessHandler(name,handler));}
