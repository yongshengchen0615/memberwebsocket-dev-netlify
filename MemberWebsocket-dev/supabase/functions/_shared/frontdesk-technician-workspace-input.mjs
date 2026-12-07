import { PlatformError } from './platform-policy.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const frontdeskTechnicianActions=new Set(['booking.technicians','booking.technician.list']);
export function frontdeskTechnicianWorkspaceInput(action,body){
 if(action==='booking.technicians')return {};
 const invalid=()=>{throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的技師與預約狀態。');};
 const {technicianId,status,cursor,bookingId}=body;
 if(technicianId!==null && (typeof technicianId!=='string'||!uuid.test(technicianId)))return invalid();
 if(!['pending','confirmed','new','modification'].includes(status))return invalid();
 if(bookingId!==undefined&&(typeof bookingId!=='string'||!uuid.test(bookingId)||cursor!==undefined))return invalid();
 if(cursor!==undefined&&(!cursor||typeof cursor.id!=='string'||!uuid.test(cursor.id)||
   typeof cursor.startAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(cursor.startAt)||
   !Number.isFinite(Date.parse(cursor.startAt+'Z'))))return invalid();
 return {technicianId:technicianId?.toLowerCase()??null,status,...(bookingId?{bookingId:bookingId.toLowerCase()}:{}),
  ...(cursor?{cursor:{id:cursor.id.toLowerCase(),startAt:cursor.startAt}}:{})};
}
