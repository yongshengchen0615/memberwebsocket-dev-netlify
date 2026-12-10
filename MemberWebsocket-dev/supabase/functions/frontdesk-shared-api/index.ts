import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createFrontdeskBroadcastListener } from '../_shared/frontdesk-alert-broadcast.mjs';
import { resolvePlatformEncryptionKey } from '../_shared/platform-key.mjs';
import { frontdeskRouteCredentials } from '../_shared/frontdesk-default.mjs';
import { createSharedFrontdeskHandler } from '../_shared/shared-frontdesk-handler.mjs';

const env=(name:string)=>(Deno.env.get(name)||'').trim();
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
const allowedOrigins=new Set([
 'https://memberwebsocket-dev-netlify.netlify.app',
 'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app',
 'https://develop--memberwebsocket-dev-netlify.netlify.app',
 ...env('ALLOWED_ORIGINS').split(',').map(value=>value.trim()).filter(Boolean),
]);
type FrontdeskNotificationRoute = {
  mode: 'custom' | 'default' | 'borrowed';
  envelope: unknown;
  credentialTenantId?: string;
};

Deno.serve(createSharedFrontdeskHandler({db,allowedOrigins,listenAlert:createFrontdeskBroadcastListener(db),trackBackground:null,
 openNotificationCredentials:async (tenantId:string,route:FrontdeskNotificationRoute)=>frontdeskRouteCredentials(tenantId,route,
   await resolvePlatformEncryptionKey({configuredKey:env('PLATFORM_CREDENTIAL_ENCRYPTION_KEY'),db})),
}));
