// Usage period calculator. UTC timestamps preserve exact access expiry semantics.
(function(root){
  'use strict';
  const DAY=86400000,MAX=Date.parse('9999-12-31T23:59:59.000Z');
  function termExpiry(startedAt,days){
    const start=Date.parse(startedAt||''),end=start+days*DAY;
    if(!Number.isFinite(start)||!Number.isSafeInteger(days)||days<1||days>36500||!Number.isFinite(end)||end>MAX)throw new RangeError('INVALID_TERM');
    return new Date(end).toISOString();
  }
  function termDays(startedAt,expiresAt){
    const start=Date.parse(startedAt||''),end=Date.parse(expiresAt||'');
    const days=(end-start)/DAY;
    return Number.isSafeInteger(days)&&days>=1&&days<=36500?days:null;
  }
  function remainingDays(expiresAt,now=Date.now()){
    if(expiresAt===null||expiresAt===undefined||expiresAt==='')return null;
    const end=Date.parse(expiresAt);
    if(!Number.isFinite(end)||!Number.isFinite(now))return null;
    return Math.max(0,Math.ceil((end-now)/DAY));
  }
  function taipeiDateTime(value){
    const date=new Date(value);
    if(!Number.isFinite(date.getTime()))return '日期未提供';
    return new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date);
  }
  function toTaipeiInput(value){
    const local=new Date(Date.parse(value)+8*3600000);
    if(!Number.isFinite(local.getTime())||local.getUTCFullYear()>9999)throw new RangeError('INVALID_DATE');
    return local.toISOString().slice(0,16);
  }
  function fromTaipeiInput(value,original){
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)||value<'2000-01-01T00:00')throw new RangeError('INVALID_DATE');
    const iso=new Date(value+':00+08:00').toISOString();
    if(toTaipeiInput(iso)!==value)throw new RangeError('INVALID_DATE');
    // Preserve the existing seconds when the minute-resolution control was untouched.
    return original&&toTaipeiInput(original)===value?new Date(original).toISOString():iso;
  }
  function adjustEnd(start,end,days,direction){
    if(![1,-1].includes(direction)||!Number.isSafeInteger(days)||days<1||days>36500)throw new RangeError('INVALID_TERM');
    const next=Date.parse(end)+direction*days*DAY;
    if(!(next>Date.parse(start))||next>MAX)throw new RangeError('INVALID_EXPIRY');
    const iso=new Date(next).toISOString();
    toTaipeiInput(iso);
    return iso;
  }
  const api=Object.freeze({toTaipeiInput,fromTaipeiInput,adjustEnd,termExpiry,termDays,remainingDays,taipeiDateTime});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.PlatformExpiryTerm=api;
})(typeof window!=='undefined'?window:globalThis);
