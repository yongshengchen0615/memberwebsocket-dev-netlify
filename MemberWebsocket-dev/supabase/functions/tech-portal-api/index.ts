import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createTechnicianLeaveListener } from '../_shared/frontdesk-alert-broadcast.mjs';
import { createTechnicianHandler } from '../_shared/technician-handler.mjs';
import { scheduleBookingNotificationWake } from '../_shared/booking-notification-wake.mjs';
import { resolvePlatformEncryptionKey } from '../_shared/platform-key.mjs';

const env=(name:string)=>(Deno.env.get(name)||'').trim();
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
const allowedOrigins=new Set([
  'https://memberwebsocket-dev-netlify.netlify.app',
  'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app',
  'https://develop--memberwebsocket-dev-netlify.netlify.app',
  ...env('ALLOWED_ORIGINS').split(',').map(s=>s.trim()).filter(Boolean),
]);
Deno.serve(createTechnicianHandler({db,allowedOrigins,listenLeave:createTechnicianLeaveListener(db),
  wakeCompletion:async (tenantId:string,response:Response)=>{
    const runtime=(globalThis as {EdgeRuntime?:{waitUntil:(task:Promise<unknown>)=>void}}).EdgeRuntime;
    await scheduleBookingNotificationWake({
      name:'tech-portal-api',context:{id:tenantId},body:{action:'technician.booking.complete'},response,
      dispatch:(id:string)=>db.rpc('platform_dispatch_booking',{p_tenant_id:id}),
    },runtime ? (task:Promise<unknown>)=>runtime.waitUntil(task) : undefined);
  },
  encryptionKey:()=>resolvePlatformEncryptionKey({configuredKey:env('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db}),
}));
