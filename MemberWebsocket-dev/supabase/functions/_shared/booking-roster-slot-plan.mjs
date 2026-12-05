import { technicianEarlyMinutes, technicianPolicyMinutes } from './technician-availability.mjs';

// Candidate matching for the roster-driven booking clock. Durations are
// individual service durations, not the group total including store time.
const FIVE_MINUTES_MS=300_000;
const MINUTE_MS=60_000;

/**
 * @param {{durationMinutes:number,technicianId?:string|null}[]} participants
 * @param {{id:string}[]} technicians
 * @param {number} start
 * @param {{available?:(id:string,range:{start:number,end:number})=>boolean,
 *          eligible?:(participant:any,technician:any)=>boolean,
 *          primaryId?:string,requirePrimary?:boolean}} [options]
 */
export function assignBookingRoster(participants, technicians, start, {
  available, eligible, primaryId='', requirePrimary=false,
} = {}) {
  if (!Array.isArray(participants) || !participants.length || !Array.isArray(technicians) ||
      !Number.isFinite(start) || typeof available!=='function' || typeof eligible!=='function') return null;
  const roster=new Map(technicians.filter(row=>row?.id).map(row=>[row.id,row]));
  const result=Array(participants.length).fill(null), locked=new Set();
  const candidates=[];
  for (const [index,participant] of participants.entries()) {
    if (!Number.isSafeInteger(participant.durationMinutes) || participant.durationMinutes<1) return null;
    const range={start,end:start+participant.durationMinutes*MINUTE_MS};
    const permitted=id=>Boolean(roster.has(id) && eligible(participant,roster.get(id)) && available(id,range));
    if (participant.technicianId) {
      const id=participant.technicianId;
      if (locked.has(id) || !permitted(id)) return null;
      locked.add(id);
      result[index]=id;
      candidates[index]=[];
    } else {
      candidates[index]=[...roster.keys()].filter(permitted);
    }
  }
  // Required primary must be selected explicitly. Do not silently switch
  // the customer's selected technician or put the same one in two places.
  if (requirePrimary && !locked.has(primaryId)) return null;
  const matched=new Map();
  function match(index,seen) {
    for (const id of candidates[index]) {
      if (locked.has(id) || seen.has(id)) continue;
      seen.add(id);
      if (matched.has(id) && !match(matched.get(id),seen)) continue;
      matched.set(id,index);
      return true;
    }
    return false;
  }
  for (const [index,id] of result.entries()) if (!id && !match(index,new Set())) return null;
  for (const [id,index] of matched) result[index]=id;
  return result;
}

export function rosterShiftStarts(schedules, date, stepMinutes) {
  if (!Array.isArray(schedules) || !Number.isInteger(stepMinutes) || stepMinutes<5 ||
      stepMinutes>120 || stepMinutes%5!==0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const midnight=Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0,10)!==date) return [];
  const toMinutes=value=>{
    const pair=/^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(value||'');
    return pair?Number(pair[1])*60+Number(pair[2]):null;
  };
  const starts=new Set();
  for (const shift of schedules) {
    const open=toMinutes(shift?.workStartTime), close=toMinutes(shift?.workEndTime);
    if (open===null || close===null || open===close || open%5!==0) continue;
    const end=close<open?close+1440:close;
    const first=open-Math.floor(Math.min(open,technicianEarlyMinutes(shift.earlyBookingMinutes))/stepMinutes)*stepMinutes;
    // Civil dates follow the day visible in the calendar: an overnight
    // shift contributes to both actual calendar dates, not to both copies
    // of the same start time in one day's slot picker.
    for(const dayOffset of (close<open?[-1440,0]:[0])) {
      for(let minute=first+dayOffset;minute<Math.min(end+dayOffset,1440);minute+=stepMinutes) {
        if (minute>=0) starts.add(midnight+minute*MINUTE_MS);
      }
    }
  }
  return [...starts].sort((a,b)=>a-b).filter(value=>(value-midnight)%FIVE_MINUTES_MS===0);
}

// Without a designated primary, adjacent staffed shifts may cover the
// group (including the shop's extra service time). Any booked start must
// still precede the nominal end of a shift whose extension it uses.
export function rosterOpeningCoverage(data,date) {
  const day=1440*MINUTE_MS, midnight=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(midnight))return ()=>false;
  const clock=value=>{
    const m=/^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(value||'');
    return m?(Number(m[1])*60+Number(m[2]))*MINUTE_MS:null;
  };
  const off=new Set();
  for(const v of data?.vacations||[]){
    for(const civil of [midnight,midnight+day]){
      const key=new Date(civil).toISOString().slice(0,10);
      if(v.startDate<=key&&v.endDate>=key)off.add(v.technicianId+':'+civil);
    }
  }
  const slices=[];
  for(const s of data?.schedules||[]){
    const open=clock(s.workStartTime),close=clock(s.workEndTime);
    if(open===null||close===null||open===close)continue;
    const overrun=technicianPolicyMinutes(s.maxEndOverrunMinutes)*MINUTE_MS;
    for(const anchor of [midnight-day,midnight,midnight+day]){
      const from=anchor+Math.max(0,open-technicianEarlyMinutes(s.earlyBookingMinutes)*MINUTE_MS);
      const nominalEnd=anchor+close+(close<open?day:0);
      for(const civil of [midnight,midnight+day]){
        if(off.has(s.technicianId+':'+civil))continue;
        const start=Math.max(civil,from),end=Math.min(civil+day,nominalEnd+overrun);
        if(start<end)slices.push({start,end,nominalEnd});
      }
    }
  }
  slices.sort((a,b)=>a.start-b.start);
  return range=>{
    let coveredThrough=range.start;
    for(const slice of slices){
      if(slice.start>coveredThrough)break;
      // A booking starting at/after this technician's original closing
      // cannot claim their overrun minutes, even through a merged interval.
      if(range.start>=slice.nominalEnd)continue;
      coveredThrough=Math.max(coveredThrough,slice.end);
      if(coveredThrough>=range.end)return true;
    }
    return false;
  };
}
