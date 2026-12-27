import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { openaiReplyClassifier, recognitionTransport, recognitionWorker } from './recognition.mjs';
import { relayTick } from './queue.mjs';
import { mobilerunPhone } from './phone.mjs';
import { runOaTrial } from './oa-trial.mjs';
import { handleRelayWebhook } from './webhook.mjs';

const deviceId='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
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
  const trialEnabled = Deno.env.get('MOBILERUN_OA_TRIAL_ENABLED') === 'true';
  const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const rpc = async (name: string,args: Record<string,unknown> = {}) => {
    const {data,error} = await db.rpc(name,args);
    if (error) throw Error('RELAY_DB_CALL_FAILED');
    return data;
  };
  async function run(deviceHint=false,readyHint=false) {
    const work = deviceHint?await rpc('mobilerun_relay_ready_hint_work',{p_ready:readyHint}):await rpc('mobilerun_relay_next_work');
    const id = work?.tenantId;
    if (!id) return;
    const call = (p_action: string,p_lease: string|null=null,p_job: string|null=null,p_value: string|null=null) =>
      rpc('mobilerun_relay_worker',{p_tenant:id,p_action,p_lease,p_job,p_value});
    const authorize = (lease: string, job: string, destination: string) =>
      rpc('mobilerun_relay_authorize_destination',{p_tenant:id,p_lease:lease,p_job:job,p_chat:destination});
    const authorizeDispatch = (entry: {dispatchLease:string,id:string,destination:string,ordinaryFormat?:boolean}) =>
      rpc('mobilerun_relay_authorize_dispatch',{p_tenant:id,p_lease:entry.dispatchLease,p_job:entry.id,
        p_chat:entry.destination,p_has_contact:entry.ordinaryFormat===true});
    const claimEntry = async (l: string, finished?:string) => {
      const job=finished?await rpc('mobilerun_relay_claim_warm',{p_tenant:id,p_lease:l,p_finished:finished}):await call('claim',l);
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
    };
    const replyCall = (p_action:string,p_lease:string,p_scan:string|null=null,p_task:string|null=null,
      p_outcome:string|null=null,p_chat:string|null=null,p_refs:string[]|null=null) =>
      rpc('mobilerun_reply_worker',{p_tenant:id,p_lease,p_action,p_scan,p_task,p_outcome,p_chat,p_refs});
    const recognitionCall=(p_lease:string,p_action:string,p_job:string|null=null,p_data:Record<string,unknown>|null=null)=>
      rpc('mobilerun_recognition_worker',{p_tenant:id,p_lease,p_action,p_job,p_data});
    const endpoint=Deno.env.get('MOBILERUN_TEST_READER_URL');
    const classify=openaiReplyClassifier({enabled:Deno.env.get('MOBILERUN_TEST_LLM_ENABLED')==='true',
      model:Deno.env.get('MOBILERUN_TEST_LLM_MODEL'),key:Deno.env.get('MOBILERUN_TEST_LLM_API_KEY')});
    const recognition=trialEnabled||!endpoint||!classify||work.readerRequired!==true?null:recognitionWorker({
      deviceId,deviceHint,worker:recognitionCall,classify,
      request:recognitionTransport(endpoint,Deno.env.get('MOBILERUN_RELAY_WORKER_SECRET')),
    });
    const queue = {
      recognition,
      acquire: async () => (await rpc('mobilerun_relay_acquire_work',{p_tenant:id}))?.lease??null,
      release: (l: string) => call('release',l),
      adoptReady:(l:string)=>replyCall('adopt_ready',l),
      observeExternalStop:(l:string)=>(deviceHint&&!readyHint)||(!deviceHint&&recognition)?replyCall('observe_external_stop',l):Promise.resolve(false),
      releaseExternalIdle:(l:string)=>replyCall('release_external_idle',l),
      snapshot: async (l: string) => {
        if(!recognition&&work.readerRequired===true)await recognitionCall(l,'suspend');
        const state=await call('snapshot',l);
        if (!state) throw Error('RELAY_LEASE_EXPIRED');
        if (state.active) Object.assign(state.active,{reference:refOf(state.active.id)});
        return state;
      },
      // Device callbacks only reconcile existing managed phones; never reserve a fresh boot.
      reserveResume: (l: string) => deviceHint?Promise.resolve(false):call('resume',l),
      claim: (l: string)=>claimEntry(l),
      claimWarm: (l: string,finished:string)=>claimEntry(l,finished),
      capturePermit: trialEnabled ? (l: string,j: string) =>
        rpc('mobilerun_relay_capture_permit',{p_tenant:id,p_lease:l,p_job:j}) : null,
      recordTask: (l: string,j: string,task: string,submission?: Record<string,string>) =>
        trialEnabled && submission ? rpc('mobilerun_relay_record_submission',{p_tenant:id,p_lease:l,p_job:j,p_task:task,p_submission:submission})
          : call('record_task',l,j,task),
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
    const phone=mobilerunPhone({key:Deno.env.get('MOBILERUN_API_KEY'),deviceId,
      authorizeDestination: async entry=>await authorizeDispatch(entry)===true,
      onObservation: ({stage,elapsedMs,outcome})=>console.info(JSON.stringify({event:'mobilerun_relay_api_timing',stage,elapsedMs,outcome}))});
    await relayTick({queue,phone,
      onWarmContinuation:({elapsedMs,outcome}:{elapsedMs:number,outcome:string})=>console.info(JSON.stringify({event:'mobilerun_relay_warm_continuation',stage:'receipt_to_next_dispatch',elapsedMs,outcome})),
      onQueueWait:(elapsedMs: number)=>console.info(JSON.stringify({event:'mobilerun_relay_queue_wait',stage:'enqueue_to_claim',elapsedMs})),
      onTaskMetrics: ({outcome,providerQueueMs,providerRunMs,steps,taskCredits}: {outcome:string,providerQueueMs?:number,providerRunMs?:number,steps?:number,taskCredits?:number})=>console.info(JSON.stringify({event:'mobilerun_relay_provider_task_metrics',outcome,providerQueueMs,providerRunMs,steps,taskCredits})),
      onPhaseObservation: ({stage,elapsedMs}: {stage:string,elapsedMs:number})=>console.info(JSON.stringify({event:'mobilerun_relay_phase_timing',stage,elapsedMs})),
      onReceiptDiagnostic:(reason: string)=>console.warn('Mobilerun relay delivery review:',reason)});
  }
  try{
    if(diagnosticHeader!==null)return respond(410);
    if(trialHeader!==null){
      if(!trialEnabled)return respond(404);
      if(request.headers.has('x-mobilerun-signature')||request.headers.has('x-mobilerun-timestamp'))return respond(400);
      const counts=await runOaTrial({permit:trialHeader,deviceId,rpc,
        allowConfirm:Deno.env.get('MOBILERUN_OA_TRIAL_CONFIRM_ENABLED')==='true',
        allowJump:Deno.env.get('MOBILERUN_OA_TRIAL_JUMP_ENABLED')==='true',
        phoneFactory:()=>mobilerunPhone({key:Deno.env.get('MOBILERUN_API_KEY'),deviceId})});
      return counts?Response.json(counts,{headers:{'cache-control':'no-store'}}):respond(409);
    }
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
