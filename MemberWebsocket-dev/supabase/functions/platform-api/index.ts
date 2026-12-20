import memberApi from '../api/index.ts';
import bookingApi from '../booking-api/index.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createDeploymentLineVerifiers } from '../_shared/platform-auth.mjs';
import { adminDayBookingCopy } from '../_shared/admin-booking-day-copy.ts';
import { PlatformError } from '../_shared/platform-policy.mjs';
import { createPlatformHandler, databaseError } from '../_shared/platform-handler.mjs';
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
const lineVerifiers = createDeploymentLineVerifiers({
  projectUrl:env('SUPABASE_PUBLIC_URL') || env('SUPABASE_URL'),
  resolveAdminLiffId:async()=>{
    const result=await db.rpc('platform_default_admin_login_get');
    if(result.error||!result.data?.adminLiffId)throw Error('GLOBAL_ADMIN_LOGIN_UNAVAILABLE');
    return result.data.adminLiffId;
  },
});
export const handler = createPlatformHandler({
  db, allowedOrigins, publicSupabaseUrl:env('SUPABASE_PUBLIC_URL') || env('SUPABASE_URL'),
  encryptionKey:() => resolvePlatformEncryptionKey({configuredKey:env('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db}),
  renderTechnicianReviewNotice,
  readNativePhoneSlots: bookingApi.readNativePhoneSlots,
  registerNativePhoneBooking: bookingApi.registerNativePhoneBooking,
  readNativeBookingDay: (tenant,date) => adminDayBookingCopy(
    db.schema('business_'+tenant.tenantId.replaceAll('-','')) as unknown as Parameters<typeof adminDayBookingCopy>[0],
    date,databaseError,(status,code,message)=>new PlatformError(status,code,message),
  ),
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

