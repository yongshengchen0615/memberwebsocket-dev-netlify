// null means the original rolling hourly policy. An omitted field is a
// legacy client or DB response and must never overwrite the stored windows.
const minute=value=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
  ?Number(value.slice(0,2))*60+Number(value.slice(3)):null;

export function recognitionWindows(rows){
  if(rows===null)return null;
  if(!Array.isArray(rows)||rows.length===0||rows.length>1440)return undefined;
  const busy=new Uint8Array(1440),windows=[];
  for(const row of rows){
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==3)return undefined;
    const {start,end,intervalHours}=row,from=minute(start),until=minute(end);
    if(from===null||until===null||from===until||!Number.isInteger(intervalHours)||intervalHours<1||intervalHours>24)
      return undefined;
    // Half-open ranges share a boundary. A wrapping segment continues its
    // original cadence the next morning, so keep it as one row for SQL.
    for(let t=from;t!==until;t=(t+1)%1440){
      if(busy[t])return undefined;
      busy[t]=1;
    }
    windows.push({start,end,intervalHours});
  }
  return windows;
}

export function recognitionSettings(value,validId){
  if(typeof value?.enabled!=='boolean'||!validId(value.revision)||value.intervalMinutes!==60)return null;
  const base={enabled:value.enabled,revision:value.revision,intervalMinutes:60};
  if(!Object.hasOwn(value,'windows'))return base;
  const windows=recognitionWindows(value.windows);
  return windows===undefined?null:{...base,windows};
}
