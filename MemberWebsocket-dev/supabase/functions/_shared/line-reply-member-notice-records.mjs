// Read-only provenance for the existing LINE reply confirmation member notice.
// The canonical transaction touches booking.updated_at=now(), writes the system
// audit at now(), and its deferred notification creates the :confirmed:<updated_at>
// member outbox at now(). Bind all three at full microsecond precision. No recipient,
// message text, room, model result, or provider identifier is returned.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actor = 'system:line-quoted-reply';
const states = new Set(['pending','sending','accepted','failed','skipped']);
function instant(value) {
  if (typeof value !== 'string') return null;
  const parts=value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/);
  if(!parts)return null;
  const fraction=(parts[3]||'').padEnd(6,'0');
  const offset=parts[4].length===3?parts[4]+':00':parts[4];
  const ms=Date.parse(parts[1]+'T'+parts[2]+'.'+fraction.slice(0,3)+offset);
  if(!Number.isFinite(ms))return null;
  return String(ms)+':'+fraction.slice(3);
}
/** @param {any} supabase @param {string[]} bookingIds */
export async function readLineReplyMemberNotices(supabase,bookingIds) {
  const ids=[...new Set(bookingIds.filter(id=>typeof id==='string'&&UUID.test(id)))];
  /** @type {Map<string, Array<{status:string,time:string}>>} */
  const result=new Map();
  for(let start=0;start<ids.length;start+=40){
    const batch=ids.slice(start,start+40);
    try {
    const audit=await supabase.from('booking_audit_events').select('target_id,created_at')
      .in('target_id',batch).eq('target_type','booking').eq('action','BOOKING_CONFIRMED').eq('result','success')
      .eq('actor_role','system').eq('actor_line_user_id',actor)
      .eq('metadata->>source','line-quoted-reply').eq('metadata->>previousStatus','pending').limit(1000);
    if(audit.error||!Array.isArray(audit.data)||audit.data.length>=1000)continue;
    const times=new Map();
    for(const row of audit.data){
      if(!batch.includes(row.target_id))continue;
      const key=instant(row.created_at);
      if(key)times.set(row.target_id+'|'+key,row.created_at);
    }
    const created=[...new Set(times.values())];
    const byBooking=new Map();
    for(let i=0;i<created.length;i+=40){
      const outbox=await supabase.from('notice_outbox').select('booking_id,event_key,created_at,status,accepted_at')
        .eq('channel','member').in('booking_id',batch).in('created_at',created.slice(i,i+40))
        .like('event_key','%:confirmed:%').limit(1000);
      if(outbox.error||!Array.isArray(outbox.data)||outbox.data.length>=1000)continue;
      for(const row of outbox.data){
        const id=row.booking_id;
        if(!batch.includes(id)||typeof row.event_key!=='string'||!states.has(row.status))continue;
        const prefix=id+':confirmed:';
        if(!row.event_key.startsWith(prefix))continue;
        const key=instant(row.event_key.slice(prefix.length));
        if(!key||instant(row.created_at)!==key||!times.has(id+'|'+key))continue;
        // A missing/invalid acceptance receipt must never look successful.
        const accepted=row.status==='accepted'&&instant(row.accepted_at);
        const notice={status:row.status==='accepted'&&!accepted?'sending':row.status,time:accepted?row.accepted_at:row.created_at};
        const entries=byBooking.get(id)||new Map();
        if(!entries.has(key))entries.set(key,notice);
        else entries.set(key,null); // ambiguous duplicate receipt: omit rather than infer
        byBooking.set(id,entries);
      }
    }
    for(const [id,entries] of byBooking){
      const records=[...entries.values()].filter(Boolean).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
      if(records.length)result.set(id,records);
    }
    } catch { /* supplementary history unavailable; never block the booking read */ }
  }
  return result;
}
