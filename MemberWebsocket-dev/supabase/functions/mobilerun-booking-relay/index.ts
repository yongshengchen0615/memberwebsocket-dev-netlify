import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { relayTick } from './queue.mjs';
import { mobilerunPhone } from './phone.mjs';
import { handleRelayWebhook } from './webhook.mjs';

const refOf = (id: string) => 'TEST-' + id.replaceAll('-', '').slice(0,16).toUpperCase();
const respond = (status: number) => new Response(null,{status});
async function equal(expected: string, actual: string) {
  if (!expected || expected.length > 256 || actual.length > 256) return false;
  const bytes = (str: string) => new TextEncoder().encode(str);
  const key = await crypto.subtle.importKey('raw',bytes(expected),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const proof = await crypto.subtle.sign('HMAC',key,bytes(expected));
  return crypto.subtle.verify('HMAC',key,proof,bytes(actual));
}

Deno.serve(async request => {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (url?.replace(/\/$/,'') !== 'https://bmwhojszsnxliekkhrka.supabase.co'||!key||
      Deno.env.get('MOBILERUN_RELAY_ENABLED') !== 'true') return respond(404);
  if (request.method !== 'POST') return respond(405);
  const workerHeader = request.headers.get('x-relay-worker');
  if (workerHeader !== null && !await equal(Deno.env.get('MOBILERUN_RELAY_WORKER_SECRET')??'',workerHeader)) return respond(401);
  const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const rpc = async (name: string,args: Record<string,unknown> = {}) => {
    const {data,error} = await db.rpc(name,args);
    if (error) throw Error('RELAY_DB_CALL_FAILED');
    return data;
  };
  async function run() {
    const id = await rpc('mobilerun_relay_next_tenant');
    if (!id) return;
    const call = (p_action: string,p_lease: string|null=null,p_job: string|null=null,p_value: string|null=null) =>
      rpc('mobilerun_relay_worker',{p_tenant:id,p_action,p_lease,p_job,p_value});
    const authorize = (lease: string, job: string, destination: string) =>
      rpc('mobilerun_relay_authorize_destination',{p_tenant:id,p_lease:lease,p_job:job,p_chat:destination});
    const authorizeDispatch = (entry: {dispatchLease:string,id:string,destination:string,ordinaryFormat?:boolean}) =>
      rpc('mobilerun_relay_authorize_dispatch',{p_tenant:id,p_lease:entry.dispatchLease,p_job:entry.id,
        p_chat:entry.destination,p_has_contact:entry.ordinaryFormat===true});
    const queue = {
      acquire: () => call('acquire'),
      release: (l: string) => call('release',l),
      snapshot: async (l: string) => {
        const state=await call('snapshot',l);
        if (!state) throw Error('RELAY_LEASE_EXPIRED');
        if (state.active) Object.assign(state.active,{reference:refOf(state.active.id)});
        return state;
      },
      reserveResume: (l: string) => call('resume',l),
      claim: async (l: string) => {
        const job=await call('claim',l);
        if(!job)return null;
        const reference=refOf(job.id);
        const source=await rpc('mobilerun_relay_claimed_payload',{p_tenant:id,p_lease:l,p_job:job.id});
        const {contact,frontdeskContact,...facts}=source??{};
        // Contact requires a live lease and a current grant for this job and destination.
        const ordinaryFormat=Boolean(contact);
        const frontdeskFormat=ordinaryFormat&&frontdeskContact===true;
        const booking=source?{...facts,reference,eventKind:job.eventKind,
          name:ordinaryFormat?contact.name:'（姓名未轉傳）',phone:ordinaryFormat?contact.phone:'（電話未轉傳）'}:null;
        const blocked=!source && !await authorize(l,job.id,job.destination);
        return {...job,reference,booking,ordinaryFormat,frontdeskFormat,allowContact:true,blocked,dispatchLease:l};
      },
      recordTask: (l: string,j: string,task: string) => call('record_task',l,j,task),
      finish: (l: string,j: string,status: string,reason: string|null=null) =>
        rpc('mobilerun_relay_record_outcome',{p_tenant:id,p_lease:l,p_job:j,p_status:status,
          p_reason:reason??(status==='review'?'uncertain':null)}),
      markIdle: (l: string) => call('mark_idle',l),
      reserveStopIfEmpty: (l: string) => call('reserve_stop',l),
      reconcileReady: (l: string) => call('reconcile_start',l,null,'ready'),
      reconcileDevice: (l: string,state: string) => call('reconcile',l,null,state),
    };
    const phone=mobilerunPhone({key:Deno.env.get('MOBILERUN_API_KEY'),deviceId:'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',
      authorizeDestination: async entry=>await authorizeDispatch(entry)===true,
      onObservation: ({stage,elapsedMs,outcome})=>console.info(JSON.stringify({event:'mobilerun_relay_api_timing',stage,elapsedMs,outcome}))});
    await relayTick({queue,phone,
      onQueueWait:(elapsedMs: number)=>console.info(JSON.stringify({event:'mobilerun_relay_queue_wait',stage:'enqueue_to_claim',elapsedMs})),
      onReceiptDiagnostic:(reason: string)=>console.warn('Mobilerun relay delivery review:',reason)});
  }
  try{
    if (workerHeader!==null){await run();return respond(204);}
    return await handleRelayWebhook(request,{
      secret:Deno.env.get('MOBILERUN_RELAY_WEBHOOK_SECRET'),ownerId:Deno.env.get('MOBILERUN_RELAY_OWNER_ID'),
      accept:async ({taskId}: {taskId:string}) => {
        // Authenticate the provider first; an incoming request cannot select a merchant.
        const wake=await rpc('mobilerun_relay_webhook_wake_task',{p_task:taskId});
        if(wake) {
          const pending=run().catch(()=>console.error('Mobilerun relay callback reconciliation deferred.'));
          (globalThis as unknown as {EdgeRuntime:{waitUntil:(task:Promise<void>)=>void}}).EdgeRuntime.waitUntil(pending);
        }
      }
    });
  }catch{
    return respond(503);
  }
});
