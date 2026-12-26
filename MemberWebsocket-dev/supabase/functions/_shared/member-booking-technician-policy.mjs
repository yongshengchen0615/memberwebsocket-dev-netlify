// The stored policy comes only from the server-owned member row.
// NULL/omission is the backward-compatible unrestricted policy;
// an explicit empty or invalid set must never become unrestricted.
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
export function memberTechnicianIds(member) {
 const value=member?.booking_allowed_technician_ids;
 if(value==null)return null;
 if(!Array.isArray(value)||value.some(id=>!validId(id)))return new Set();
 return new Set(value.map(id=>id.toLowerCase()));
}
export function memberTechnicianAllowed(allowed,id){
 return allowed===null || validId(id)&&allowed.has(id.toLowerCase());
}
// A present array is authoritative; omitted/null preserves legacy scalar readers.
// Stored IDs are validated by the shop-scoped setting guard.
export function activityExclusiveTechnicianIds(settings){
 const value=settings?.primary_technician_ids;
 if(value==null)return validId(settings?.primary_technician_id)?[settings.primary_technician_id.toLowerCase()]:[];
 if(!Array.isArray(value)||value.some(id=>!validId(id)))return [];
 return [...new Set(value.map(id=>id.toLowerCase()))];
}
export function hasActivityExclusiveTechnicianList(settings){
 return settings?.primary_technician_ids!=null;
}
// Derive the member policy from the verified member row only. Never accept a
// client-supplied setting or mutate the shared merchant configuration.
export function memberBookingPrimarySettings(settings,member){
 const designated=activityExclusiveTechnicianIds(settings).length>0;
 const override=member?.booking_require_primary_technician;
 const required=designated && (override===true || (override!==false && settings?.require_primary_technician===true));
 return {...settings,require_primary_technician:required,member_primary_optional:designated && override===false};
}
// Onsite is not permission to name unassigned staff. For a restricted member
// only an additional guest with the first participant explicitly on the
// designated permitted primary (even if this member may opt out) may use a merchant-enabled onsite mode. Actual
// service/gender mode and availability are validated by the group paths.
export function memberGuestOnsiteOptionsAllowed(allowed,settings){
 return allowed===null || (settings?.require_primary_technician===true || settings?.member_primary_optional===true) &&
  Number(settings?.max_party_size)>=2 && activityExclusiveTechnicianIds(settings).some(id=>memberTechnicianAllowed(allowed,id)) &&
  (settings?.allow_member_onsite_general===true || settings?.allow_member_onsite_female===true);
}
export function memberGroupTechnicianAllowed(allowed,id,settings,participants,index){
 if(memberTechnicianAllowed(allowed,id))return true;
 return !id && memberGuestOnsiteOptionsAllowed(allowed,settings) && Array.isArray(participants) &&
  participants.length>=2 && participants.length<=Number(settings.max_party_size) &&
  Number.isInteger(index) && index>0 && index<participants.length &&
  typeof participants[0]?.technicianId==='string' &&
  activityExclusiveTechnicianIds(settings).includes(participants[0].technicianId.toLowerCase());
}
export function filterMemberTechnicians(rows,allowed){
 return allowed===null?rows:rows.filter(row=>memberTechnicianAllowed(allowed,row.id));
}
export function restrictTechnicianDateProjection(data,allowed){
 if(allowed===null)return data;
 const entries=value=>Object.entries(value&&typeof value==='object'&&!Array.isArray(value)?value:{});
 const ids=value=>Array.isArray(value)?value:[];
 const restrictIds=map=>Object.fromEntries(entries(map).map(([date,values])=>[date,ids(values).filter(id=>memberTechnicianAllowed(allowed,id))]));
 // Only retain the actual authorized row's name. Do not join by name,
 // and fail closed if ids and names are absent or no longer aligned.
 const restrictNames=(names,byId)=>Object.fromEntries(entries(byId).flatMap(([date,values])=>{
   const labels=names?.[date];
   if(!Array.isArray(values)||!Array.isArray(labels)||labels.length!==values.length)return [];
   return [[date,labels.filter((_,i)=>memberTechnicianAllowed(allowed,values[i]))]];
 }));
 return {...data,workingIds:restrictIds(data.workingIds),working:restrictNames(data.working,data.workingIds),
  selectable:restrictIds(data.selectable),available:restrictNames(data.available,data.selectable)};
}
// Shared management input validation. Omission is NOT the same as clearing.
export function memberTechnicianPolicyInput(body,write){
 const lineUserId=typeof body?.lineUserId==='string'?body.lineUserId.trim():'';
 if(!lineUserId||lineUserId.length>120)return null;
 if(!write)return {lineUserId};
 const expectedUpdatedAt=body.expectedUpdatedAt;
 const allowedTechnicianIds=body.allowedTechnicianIds;
 if(typeof expectedUpdatedAt!=='string'||expectedUpdatedAt.length>80||!Number.isFinite(Date.parse(expectedUpdatedAt))
    ||!Object.hasOwn(body,'allowedTechnicianIds'))return null;
 const hasPrimary=Object.hasOwn(body,'requirePrimaryTechnician');
 if(hasPrimary && typeof body.requirePrimaryTechnician!=='boolean')return null;
 const primary=hasPrimary?{requirePrimaryTechnician:body.requirePrimaryTechnician}:{};
 if(allowedTechnicianIds===null)return {lineUserId,expectedUpdatedAt,allowedTechnicianIds,...primary};
 if(!Array.isArray(allowedTechnicianIds)||allowedTechnicianIds.length>500||allowedTechnicianIds.some(id=>!validId(id)))return null;
 const ids=allowedTechnicianIds.map(id=>id.toLowerCase());
 if(new Set(ids).size!==ids.length)return null;
 return {lineUserId,expectedUpdatedAt,allowedTechnicianIds:ids,...primary};
}
