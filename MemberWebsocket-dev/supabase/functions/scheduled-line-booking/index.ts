import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { MOBILERUN_TEST_DEVICE_ID } from '../_shared/mobilerun-route-input.mjs';
import { review, verifyTicket } from './review.mjs';

const respond=(status:number)=>new Response(null,{status});
Deno.serve(async request=>{
  const url=Deno.env.get('SUPABASE_URL')?.replace(/\/$/,'');
  if(url!=='https://bmwhojszsnxliekkhrka.supabase.co'||Deno.env.get('MOBILERUN_RELAY_ENABLED')!=='true')return respond(404);
  if(request.method!=='POST')return respond(405);
  const ticket=request.headers.get('x-booking-ticket');
  if(!ticket||!await verifyTicket(ticket,request.headers.get('x-booking-signature'),Deno.env.get('MOBILERUN_RELAY_WORKER_SECRET')))return respond(401);
  const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),provider=Deno.env.get('MOBILERUN_API_KEY');
  const owner=Deno.env.get('MOBILERUN_RELAY_OWNER_ID');
  if(!provider||!key||!owner)return respond(503);
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const rpc=async(name:string,args:Record<string,unknown>)=>{
    const {data,error}=await db.rpc(name,args);
    if(error)throw Error('REVIEW_UNAVAILABLE');
    return data;
  };
  const readTask=async(id:string)=>{
    const response=await fetch('https://api.mobilerun.ai/v1/tasks/'+id,{
      headers:{Authorization:'Bearer '+provider},redirect:'error',signal:AbortSignal.timeout(8000)
    });
    if(!response.ok)throw Error('TASK_UNAVAILABLE');
    return (await response.json()).task;
  };
  try{
    const result=await review({ticket,rpc,readTask,owner,device:MOBILERUN_TEST_DEVICE_ID});
    return respond(result?.confirmed===true?204:409);
  }catch{
    // Never retry a transaction whose outcome may be unknown.
    return respond(409);
  }
});
