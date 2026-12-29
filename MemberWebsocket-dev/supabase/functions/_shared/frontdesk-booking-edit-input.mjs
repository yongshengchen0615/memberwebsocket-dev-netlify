import { PlatformError } from './platform-policy.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function bookingEditInput(body, action){
 const invalid=()=>{throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新選擇預約、技師與服務項目。');};
 if(action==='list'){
  if(body.bookingId!==undefined)return invalid();
  if(body.cursor===undefined)return {};
  const c=body.cursor;
  if(!c||typeof c!=='object'||Array.isArray(c)||!uuid.test(c.id||'')||
      typeof c.startAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(c.startAt)||
      !Number.isFinite(Date.parse(c.startAt+'Z')))return invalid();
  return {cursor:{id:c.id,startAt:c.startAt}};
 }
 if(typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||body.cursor!==undefined)return invalid();
 if(action==='options')return {bookingId:body.bookingId};
 if((action==='save'&&(typeof body.requestId!=='string'||!uuid.test(body.requestId)))||typeof body.expectedUpdatedAt!=='string'||
    body.expectedUpdatedAt.length>50||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))return invalid();
 if(!Array.isArray(body.participants)||body.participants.length<1||body.participants.length>10)return invalid();
 const positions=new Set(),sources=new Set();
 const mapped=body.participants.some(p=>p&&Object.hasOwn(p,'sourcePosition'));
 const participants=body.participants.map(p=>{
  if(!p||!Number.isInteger(p.position)||p.position<1||p.position>10||positions.has(p.position)||
    !(p.technicianId===null||(typeof p.technicianId==='string'&&uuid.test(p.technicianId)))||
    !Array.isArray(p.items)||!p.items.length||p.items.length>20)return invalid();
  positions.add(p.position);
  if(mapped){
   const source=p.sourcePosition;
   if(source!==null&&(!Number.isInteger(source)||source<p.position||source>10||sources.has(source)))return invalid();
   if(source!==null)sources.add(source);
  }
  const services=new Set();
  const items=p.items.map(i=>{
   if(!i||typeof i.serviceId!=='string'||!uuid.test(i.serviceId)||services.has(i.serviceId.toLowerCase())||
      !Number.isInteger(i.quantity)||i.quantity<1||i.quantity>2)return invalid();
   services.add(i.serviceId.toLowerCase());
   return {serviceId:i.serviceId.toLowerCase(),quantity:i.quantity};
  }).sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
  if(p.gender!==undefined&&p.gender!==null&&!['male','female','unspecified'].includes(p.gender))return invalid();
  return {position:p.position,technicianId:p.technicianId?.toLowerCase()??null,items,...(mapped?{sourcePosition:p.sourcePosition}:{}),...(p.gender!==undefined?{gender:p.gender}:{})};
 }).sort((a,b)=>a.position-b.position);
 if(mapped){
  let last=0,added=false;
  for(const p of participants){
   if(p.sourcePosition===null){added=true;continue;}
   if(added||p.sourcePosition<=last)return invalid();
   last=p.sourcePosition;
  }
 }
 if(body.bookingDate!==undefined)return invalid();
 if(action==='slots'){
  if(body.startTime!==undefined||body.requestId!==undefined)return invalid();
  return {bookingId:body.bookingId,expectedUpdatedAt:body.expectedUpdatedAt,participants};
 }
 if(body.startTime!==undefined&&(typeof body.startTime!=='string'||!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.startTime)))return invalid();
 return {bookingId:body.bookingId,expectedUpdatedAt:body.expectedUpdatedAt,requestId:body.requestId,participants,...(body.startTime?{startTime:body.startTime}:{})};
}
