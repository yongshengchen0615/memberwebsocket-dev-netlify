import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { relayTick } from './queue.mjs';
import { mobilerunPhone } from './relay-device.mjs';
import { handleRelayWebhook } from './webhook.mjs';

import { MOBILERUN_TEST_DEVICE_ID } from '../_shared/mobilerun-route-input.mjs';

const deviceId=MOBILERUN_TEST_DEVICE_ID;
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
  const diagnosticHeader = request.headers.get('x-relay-native-proof');
  const trialHeader=request.headers.get('x-oa-trial-permit');
  if (trialHeader!==null&&workerHeader===null) return respond(401);
  if (diagnosticHeader!==null&&workerHeader===null) return respond(401);
  if (workerHeader !== null && !await equal(Deno.env.get('MOBILERUN_RELAY_WORKER_SECRET')??'',workerHeader)) return respond(401);
  const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const rpc = async (name: string,args: Record<string,unknown> = {}) => {
    const {data,error} = await db.rpc(name,args);
    if (error) throw Error('RELAY_DB_CALL_FAILED');
    return data;
  };
  async function run(deviceHint=false,readyHint=false) {
    const started=globalThis.performance?.now();
    const ordinaryWork = deviceHint?await rpc('mobilerun_relay_ready_hint_work',{p_ready:readyHint}):await rpc('mobilerun_relay_next_work');
    const id = ordinaryWork?.tenantId;
    if(!id)return;
    const call = (p_action: string,p_lease: string|null=null,p_job: string|null=null,p_value: string|null=null) =>
      rpc('mobilerun_relay_worker',{p_tenant:id,p_action,p_lease,p_job,p_value});
    const authorize = (lease: string, job: string, destination: string) =>
      rpc('mobilerun_relay_authorize_destination',{p_tenant:id,p_lease:lease,p_job:job,p_chat:destination});
    // Only read-only pre-submit RPCs. A null payload or revoked grant is
    // definitive. A transport failure may use one extra read in this tick.
    let retried=false;
    const readBeforeSubmit = async (name:'mobilerun_relay_claimed_payload'|'mobilerun_relay_authorize_dispatch',args:Record<string,unknown>) => {
      let response;
      try{response=await db.rpc(name,args);}
      catch(error){
        // Supabase usually reports transport errors with HTTP status 0.
        // A thrown fetch failure may also occur before receiving any status.
        if(!error||typeof error!=='object'||'status' in error||!('name' in error))throw error;
        const fetchFailure=error.name==='TypeError'&&'message' in error&&
          /^(?:fetch failed|failed to fetch|error sending request)\b/i.test(String(error.message));
        if(!fetchFailure&&error.name!=='NetworkError'&&error.name!=='TimeoutError')throw error;
        response={status:0,error:true,data:null};
      }
      if(!response.error)return response.data;
      const elapsed=globalThis.performance?.now()-started;
      if(retried||!(elapsed>=0&&elapsed<=12000)||![0,502,503,504].includes(response.status))
        throw Error('RELAY_DB_CALL_FAILED');
      retried=true;
      return await rpc(name,args);
    };
    const authorizeDispatch = (entry: {dispatchLease:string,id:string,destination:string,ordinaryFormat?:boolean}) =>
      readBeforeSubmit('mobilerun_relay_authorize_dispatch',{p_tenant:id,p_lease:entry.dispatchLease,p_job:entry.id,
        p_chat:entry.destination,p_has_contact:entry.ordinaryFormat===true});
    const claimEntry = async (l: string, finished?:string) => {
      const job=finished?await rpc('mobilerun_relay_claim_warm',{p_tenant:id,p_lease:l,p_finished:finished}):await call('claim',l);
      if(!job)return null;
      const reference=refOf(job.id);
      const source=await readBeforeSubmit('mobilerun_relay_claimed_payload',{p_tenant:id,p_lease:l,p_job:job.id});
      const {contact,frontdeskContact,...facts}=source??{};
      // Contact requires a live lease and a current grant for this job and destination.
      const ordinaryFormat=Boolean(contact);
      const frontdeskFormat=ordinaryFormat&&frontdeskContact===true;
      const booking=source?{...facts,reference,eventKind:job.eventKind,
        name:ordinaryFormat?contact.name:'（姓名未轉傳）',phone:ordinaryFormat?contact.phone:'（電話未轉傳）'}:null;
      const blocked=!source && !await authorize(l,job.id,job.destination);
      return {...job,reference,booking,ordinaryFormat,frontdeskFormat,allowContact:true,blocked,dispatchLease:l};
    };
    // Only the three lease lifecycle actions survive in this shared RPC.
    const replyCall = (p_action:'adopt_ready'|'observe_external_stop'|'release_external_idle',p_lease:string) =>
      rpc('mobilerun_reply_worker',{p_tenant:id,p_lease,p_action});
    const queue = {
      acquire: async () => (await rpc('mobilerun_relay_acquire_work',{p_tenant:id}))?.lease??null,
      release: (l: string) => call('release',l),
      adoptReady:(l:string)=>replyCall('adopt_ready',l),
      observeExternalStop:(l:string)=>deviceHint&&!readyHint?replyCall('observe_external_stop',l):Promise.resolve(false),
      releaseExternalIdle:(l:string)=>replyCall('release_external_idle',l),
      snapshot: async (l: string) => {
        const state=await call('snapshot',l);
        if (!state) throw Error('RELAY_LEASE_EXPIRED');
        if (state.active) Object.assign(state.active,{reference:refOf(state.active.id)});
        return state;
      },
      // Device callbacks only reconcile existing managed phones; never reserve a fresh boot.
      reserveResume: (l: string) => deviceHint?Promise.resolve(false):call('resume',l),
      claim: (l: string)=>claimEntry(l),
      claimWarm: (l: string,finished:string)=>claimEntry(l,finished),
      deferUnposted: (l:string,j:string,chat:string)=>call('defer_unposted',l,j,chat),
      recordTask: (l: string,j: string,task: string) => call('record_task',l,j,task),
      finish: (l: string,j: string,status: string,reason: string|null=null) =>
        rpc('mobilerun_relay_record_outcome',{p_tenant:id,p_lease:l,p_job:j,p_status:status,
          p_reason:reason??(status==='review'?'uncertain':null)}),
      quarantineTerminal: (lease: string,job: string,task: string,status: string) =>
        rpc('mobilerun_relay_quarantine_terminal',{p_tenant:id,p_lease:lease,p_job:job,p_task:task,p_terminal_status:status}),
      markIdle: (l: string) => call('mark_idle',l),
      reserveStopIfEmpty: (l: string) => call('reserve_stop',l),
      reserveStopAfterReceipt: (l: string,j: string) =>
        rpc('mobilerun_relay_stop_after_receipt',{p_tenant:id,p_lease:l,p_finished:j}),
      reconcileReady: (l: string) => call('reconcile_start',l,null,'ready_observed'),
      reconcileDevice: (l: string,state: string) => call('reconcile',l,null,state==='stopped'?'stopped_observed':state),
    };
    // Phone 1 only. Keep exact receipt validation for in-flight relay tasks;
    // neither old database hints nor environment flags can start a reader.
    const phone=mobilerunPhone({key:Deno.env.get('MOBILERUN_API_KEY'),deviceId,
      sourceOwnerId:Deno.env.get('MOBILERUN_RELAY_OWNER_ID'),
      authorizeDestination: async entry=>await authorizeDispatch(entry)===true,
      onObservation: ({stage,elapsedMs,outcome})=>console.info(JSON.stringify({event:'mobilerun_relay_api_timing',stage,elapsedMs,outcome}))});
    await relayTick({queue,phone,
      // A requested header check does not prove how the provider navigated.
      onWarmContinuation:({elapsedMs,outcome,verifyCurrentRoom}:{elapsedMs:number,outcome:string,verifyCurrentRoom?:boolean})=>
        console.info(JSON.stringify({event:'mobilerun_relay_warm_continuation',stage:'receipt_to_next_dispatch',elapsedMs,outcome,verifyCurrentRoom})),
      onQueueWait:(elapsedMs: number)=>console.info(JSON.stringify({event:'mobilerun_relay_queue_wait',stage:'enqueue_to_claim',elapsedMs})),
      onTaskMetrics: ({outcome,providerQueueMs,providerRunMs,steps,taskCredits}: {outcome:string,providerQueueMs?:number,providerRunMs?:number,steps?:number,taskCredits?:number})=>console.info(JSON.stringify({event:'mobilerun_relay_provider_task_metrics',outcome,providerQueueMs,providerRunMs,steps,taskCredits})),
      onPhaseObservation: ({stage,elapsedMs}: {stage:string,elapsedMs:number})=>console.info(JSON.stringify({event:'mobilerun_relay_phase_timing',stage,elapsedMs})),
      onReceiptDiagnostic:(reason: string)=>console.warn('Mobilerun relay delivery review:',reason)});
  }
  try{
    if(diagnosticHeader!==null)return respond(410);
    if(trialHeader!==null)return respond(410);
    if (workerHeader!==null){await run();return respond(204);}
    function wakeWorker(deviceHint=false,readyHint=false) {
      const pending=run(deviceHint,readyHint).catch(()=>console.error('Mobilerun relay callback reconciliation deferred.'));
      (globalThis as unknown as {EdgeRuntime:{waitUntil:(task:Promise<void>)=>void}}).EdgeRuntime.waitUntil(pending);
    }
    return await handleRelayWebhook(request,{
      secret:Deno.env.get('MOBILERUN_RELAY_WEBHOOK_SECRET'),ownerId:Deno.env.get('MOBILERUN_RELAY_OWNER_ID'),deviceId,
      accept:async ({taskId}: {taskId:string}) => {
        // Authenticate the provider first; an incoming request cannot select a merchant.
        const wake=await rpc('mobilerun_relay_webhook_wake_task',{p_task:taskId});
        if(wake)wakeWorker();
      },
      acceptDevice:async ({eventId,readyHint}: {eventId:string,readyHint:boolean}) => {
        // A durable unique ID is inserted before acknowledging. The RPC checks
        // for existing managed or newly eligible work; a hint cannot choose a tenant or confirm device state.
        const wake=await rpc('mobilerun_relay_webhook_wake_device',{p_event:eventId,p_ready:readyHint});
        if(wake)wakeWorker(true,readyHint);
      }
    });
  }catch{
    return respond(503);
  }
});
