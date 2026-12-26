import { validBookingCopyDate } from './admin-booking-day-page.mjs';

// Validate the server projection as a whole. A legacy roster cannot be
// filtered using caller-provided technician IDs or relabelled as exclusive.
const uuid=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

export function validScopedLeaveCalendar(value,scope,startDate,endDate){
  const exclusive=scope==='activity-exclusive';
  if((!exclusive&&scope!=='primary')||value?.scope!==scope||!Array.isArray(value.technicianLeaves)||
    Object.keys(value).length!==(exclusive?3:2))return false;
  const ids=new Set();
  if(exclusive){
    if(!Array.isArray(value.technicianIds))return false;
    for(const id of value.technicianIds){
      if(!uuid(id)||ids.has(id))return false;
      ids.add(id);
    }
  }
  return value.technicianLeaves.every(row=>{
    if(!uuid(row?.technicianId)||Object.keys(row).length!==4||
       typeof row.displayName!=='string'||!row.displayName.trim()||row.displayName.length>120||
       !validBookingCopyDate(row.startDate)||!validBookingCopyDate(row.endDate)||row.startDate>row.endDate)return false;
    if(exclusive)return ids.has(row.technicianId)&&row.startDate>=startDate&&row.endDate<=endDate;
    // The old primary RPC returns an overlapping vacation's original dates.
    ids.add(row.technicianId);
    return ids.size===1&&row.startDate<=endDate&&row.endDate>=startDate;
  });
}
