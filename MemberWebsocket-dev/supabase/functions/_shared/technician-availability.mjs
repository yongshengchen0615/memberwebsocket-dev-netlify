// The timestamps used by booking-hours are Taipei civil time encoded as UTC.
// The private read contains only ranges, never applicant or customer info.
const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const minutes = value => {
  const pair = /^([01][0-9]|2[0-3]):([0-5][0-9])(?:[:][0-5][0-9])?$/.exec(value||'');
  return pair ? Number(pair[1])*60+Number(pair[2]) : null;
};
// Early opening is bound to the roster's civil date, never its previous evening.
export function technicianEarlyMinutes(value) {
  return Number.isInteger(value) && value >= 0 && value <= 180 ? value : 0;
}
// Per-technician policies are nullable during rollout. Explicit zero is a
// real override; only absent values retain the caller's effective default.
export function technicianPolicyMinutes(value, fallback=0, maximum=180) {
  return Number.isInteger(value) ? Math.min(maximum,Math.max(0,value)) : fallback;
}
export function buildTechnicianAvailability(data, {requireShift=false} = {}) {
  const shifts = new Map();
  const leaves = new Map();
  for (const row of data?.schedules||[]) {
    const start=minutes(row.workStartTime),end=minutes(row.workEndTime);
    if (start===null || end===null || start===end) throw Error('INVALID_TECHNICIAN_AVAILABILITY');
    shifts.set(row.technicianId,{start:Math.max(0,start-(requireShift?technicianEarlyMinutes(row.earlyBookingMinutes):0))*MINUTE,end:(end<start?end+1440:end)*MINUTE,
      overrun:requireShift?technicianPolicyMinutes(row.maxEndOverrunMinutes)*MINUTE:0});
  }
  for (const row of data?.vacations||[]) {
    const start=Date.parse(row.startDate+'T00:00:00Z'),end=Date.parse(row.endDate+'T00:00:00Z')+DAY;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start) throw Error('INVALID_TECHNICIAN_AVAILABILITY');
    if (!leaves.has(row.technicianId)) leaves.set(row.technicianId,[]);
    leaves.get(row.technicianId).push({start,end});
  }
  return (technicianId,range) => {
    if (!technicianId || range.end<=range.start) return !requireShift;
    if ((leaves.get(technicianId)||[]).some(leave=>range.start<leave.end && range.end>leave.start)) return false;
    const shift=shifts.get(technicianId);
    if (!shift) return !requireShift;
    const date=Math.floor(range.start/DAY)*DAY;
    return [date,date-DAY].some(day=>range.start>=day+shift.start && range.start<day+shift.end && range.end<=day+shift.end+shift.overrun);
  };
}
