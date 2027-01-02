import {MOBILERUN_TEST_DEVICE_ID} from './mobilerun-route-input.mjs';

export const productionProject='https://dbuquirnaskrwcamdxki.supabase.co';
// Pin the transferred hardware, even if the TEST binding changes later.
const transferredPhone1='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
const excluded=new Set([MOBILERUN_TEST_DEVICE_ID,transferredPhone1,'5866182a-5645-41e3-b7c8-2f00391cfc25']);
export function allowedProductionDevice(id,handover){
  // With a handover configured, never fall back to the general device policy.
  if(handover!==undefined)return handover==='phone-1'&&id===transferredPhone1;
  return typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)&&
    !excluded.has(id)&&id!=='00000000-0000-0000-0000-000000000000';
}

// Environment values only. No tenant, device, provider key or worker secret
// may come from the request, TEST configuration or the public website.
export function productionForwarding(read){
  const url=read('SUPABASE_URL');
  if(url!==productionProject||read('LINE_FORWARD_ENABLED')!=='true')return null;
  const handover=read('LINE_FORWARD_DEVICE_HANDOVER');
  const deviceId=read('LINE_FORWARD_DEVICE_ID'),ownerId=read('LINE_FORWARD_OWNER_ID');
  const workerSecret=read('LINE_FORWARD_WORKER_SECRET'),webhookSecret=read('LINE_FORWARD_WEBHOOK_SECRET');
  const providerKey=read('LINE_FORWARD_PROVIDER_KEY');
  if(!allowedProductionDevice(deviceId,handover)||!ownerId?.trim()||!providerKey?.trim()||
     ![workerSecret,webhookSecret].every(v=>typeof v==='string'&&v.trim()===v&&v.length>=32&&v.length<=256)||
     new Set([workerSecret,webhookSecret,providerKey]).size!==3)return null;
  return {url,deviceId,handover,ownerId,providerKey,workerSecret,webhookSecret};
}
