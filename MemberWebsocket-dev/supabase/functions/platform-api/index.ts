import { readScopedSyncRevision } from '../_shared/sync-revision.mjs';
import { loadAdminBookingBadgeCounts, loadTodayPointGrants } from '../_shared/admin-overview-stats.mjs';
import { editableBenefitContext, validateAdminBenefitChoices } from '../_shared/admin-booking-benefits.ts';
import { adminBookingRecordDetail } from '../_shared/admin-booking-record-detail.ts';
import { adminCancellationRecords } from '../_shared/admin-cancellation-records.ts';
import bookingReceiptApi from '../booking-receipt-api/index.ts';
import { adminUrl as adminReceiptUrl } from '../_shared/admin-receipt-url.ts';
import { tenantStoragePath } from '../_shared/tenant-storage-path.ts';
import { adminList as adminReceiptList } from '../_shared/admin-receipt-list.ts';
import memberApi from '../api/index.ts';
import bookingApi from '../booking-api/index.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createDeploymentLineVerifiers } from '../_shared/platform-auth.mjs';
import { adminDayBookingCopy } from '../_shared/admin-booking-day-copy.ts';
import { PlatformError } from '../_shared/platform-policy.mjs';
import { createPlatformHandler, databaseError } from '../_shared/platform-handler.mjs';
import { createPrivateRelayEvidenceReader } from '../_shared/relay-evidence-reader.mjs';
import { renderTechnicianReviewNotice } from '../_shared/technician-review-notice.ts';
import { resolvePlatformEncryptionKey } from '../_shared/platform-key.mjs';

const env = (name: string) => (Deno.env.get(name) || '').trim();
const allowedOrigins = new Set([
  'https://yongshengchen0615.github.io',
  'https://memberwebsocket-dev-netlify.netlify.app',
  'https://develop--memberwebsocket-dev-netlify.netlify.app',
  'https://platform--memberwebsocket-dev-netlify.netlify.app',
  'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app',
  ...env('ALLOWED_ORIGINS').split(',').map(x => x.trim()).filter(Boolean),
]);
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {auth:{persistSession:false,autoRefreshToken:false}});
const publicSupabaseUrl = env('SUPABASE_PUBLIC_URL') || env('SUPABASE_URL');
const lineVerifiers = createDeploymentLineVerifiers({
  projectUrl:publicSupabaseUrl,
  resolveAdminLiffId:async()=>{
    const result=await db.rpc('platform_default_admin_login_get');
    if(result.error||!result.data?.adminLiffId)throw Error('GLOBAL_ADMIN_LOGIN_UNAVAILABLE');
    return result.data.adminLiffId;
  },
});
function taipeiDay() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit',
  }).formatToParts(new Date());
  const day = (part:string) => parts.find(x=>x.type===part)?.value;
  return `${day('year')}-${day('month')}-${day('day')}`;
}

export const handler = createPlatformHandler({
  db, allowedOrigins, publicSupabaseUrl,
  readPrivateRelayEvidence:createPrivateRelayEvidenceReader({
    db,projectUrl:env('SUPABASE_URL'),publicSupabaseUrl,
    enabled:Deno.env.get('MOBILERUN_PRIVATE_REVIEW_ENABLED')==='true',
  }),
  encryptionKey:() => resolvePlatformEncryptionKey({configuredKey:env('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db}),
  renderTechnicianReviewNotice,
  readNativeBookingSummary: (tenant,includeSnapshots) => loadAdminBookingBadgeCounts(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')),includeSnapshots,taipeiDay()),
  readNativeTodayPoints: tenant => loadTodayPointGrants(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')), taipeiDay()),
  readNativeSyncRevision: async tenant => {
    const day = taipeiDay();
    const grants = Object.entries(tenant.features ?? {}).sort(([a],[b])=>a.localeCompare(b));
    if (tenant.settingsOnly === true) return JSON.stringify(['settings', day, grants]);
    const scoped = Object.assign(db.schema('business_'+tenant.tenantId.replaceAll('-','')), {
      businessFeatures: tenant.features, businessEntitlements: tenant.entitlements,
    });
    const { revision } = await readScopedSyncRevision(scoped, 'admin',
      (status:number,code:string,message:string)=>new PlatformError(status,code,message));
    return JSON.stringify([revision, day, grants]);
  },
  readNativePhoneSlots: bookingApi.readNativePhoneSlots,
  registerNativePhoneBooking: bookingApi.registerNativePhoneBooking,
  readNativeBookingDay: (tenant,date) => adminDayBookingCopy(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof adminDayBookingCopy>[0],
    date,databaseError,(status,code,message)=>new PlatformError(status,code,message),
  ),
  readNativeBookingBenefitCatalog: async (tenant,input) => {
    const scoped = Object.assign(db.schema('business_'+tenant.tenantId.replaceAll('-','')), {
      businessFeatures: tenant.features, businessEntitlements: tenant.entitlements,
    }) as unknown as Parameters<typeof editableBenefitContext>[0];
    const makeError=(status:number,code:string,message:string)=>new PlatformError(status,code,message);
    const data=await editableBenefitContext(scoped,input.bookingId,makeError,databaseError,input.expectedUpdatedAt);
    if (input.benefits) validateAdminBenefitChoices(input.benefits,data,makeError);
    return {booking:{
      bookingId:data.booking.bookingId,updatedAt:data.booking.updatedAt,status:data.booking.status,
      items:data.booking.items,benefits:data.booking.benefits,
    },catalog:data.catalog};
  },
  readNativeBookingRecordDetail: (tenant,input) => adminBookingRecordDetail(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof adminBookingRecordDetail>[0],
    input,(status,code,message)=>new PlatformError(status,code,message),
  ),
  readNativeBookingStatusRecords: (tenant,view) => bookingApi.readNativeBookingStatusRecords(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof bookingApi.readNativeBookingStatusRecords>[0],
    view,
  ),
  readNativeCancellationRecords: async (tenant,view) => {
    const data=await adminCancellationRecords(
      db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof adminCancellationRecords>[0],
      (status,code,message)=>new PlatformError(status,code,message),view,
    );
    if(!Array.isArray(data.requests))throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取取消紀錄。');
    return data.requests;
  },
  registerNativeSnapshot: bookingReceiptApi.registerNativeSnapshot,
  readNativeReceiptOptions: bookingReceiptApi.readNativeReceiptOptions,
  readNativeReceiptUrl: (tenant,input) => adminReceiptUrl(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')),
    input,
    (path,expires)=>db.storage.from('booking-receipts').createSignedUrl(tenantStoragePath(path,tenant.tenantId),expires),
    (status,code,message)=>new PlatformError(status,code,message),
  ),
  readNativeReceiptList: (tenant) => adminReceiptList(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof adminReceiptList>[0],
    (status,code,message)=>new PlatformError(status,code,message),
  ),
  readNativeGrantNoticePresets:(tenant)=>memberApi.readNativeGrantNoticePresets(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof memberApi.readNativeGrantNoticePresets>[0],
  ),
  sendNativeGrantNotice:memberApi.sendNativeGrantNotice,
  readNativeMemberWorkspace: (tenant,action,input) => {
    // Platform handler only calls this after verifying the actual session.
    // The schema profile derives solely from that verified tenant UUID.
    const schema='business_'+tenant.tenantId.replaceAll('-','');
    return memberApi.readNativeAdminMemberWorkspace(db.schema(schema) as unknown as Parameters<typeof memberApi.readNativeAdminMemberWorkspace>[0],
      action,input,tenant.features);
  },
  verifyIdentity:lineVerifiers.verifyIdentity,
  verifyApplicantIdentity:lineVerifiers.verifyApplicantIdentity,
  trustedAdminChannelId:lineVerifiers.adminChannelId,
  trustedPlatformChannelId:lineVerifiers.platformChannelId,
  verifiedMemberOaBindingsJson:env('MEMBER_OA_VERIFIED_LINKS_JSON'),
});
Deno.serve(handler);

