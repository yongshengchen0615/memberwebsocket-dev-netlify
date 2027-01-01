import { memberTechnicianPolicyInput } from './member-booking-technician-policy.mjs';
import { PlatformError } from './platform-policy.mjs';
import { MAX_STORE_SERVICE_NAME_LENGTH, normalizeStoreServiceName } from './store-service-name.mjs';
export const nativeBookingReads = new Set([
  'admin.booking.manage.bootstrap','admin.booking.resources.bootstrap','admin.booking.risk.get',
  'admin.booking.technician-leave.calendar','admin.booking.legacy-closures.list','admin.booking.member-technicians.get',
]);
export const nativeBookingWrites = new Set([
  'admin.booking.settings.save','admin.booking.messages.save','admin.booking.resources.settings.save','admin.booking.risk.save',
  'admin.booking.legacy-closures.archive','admin.booking.member-technicians.save',
]);
const messageKeys=['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage'];
const legacyMessageKeys=['holidayNotice','outOfRangeNotice'];
const fields=(input,names)=>Object.fromEntries(names.map(key=>[key,input[key]]));
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const text=value=>typeof value==='string';
const numberIn=(value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
const phone=value=>value===''||(/^[+]?[0-9][0-9 ()-]{4,24}$/.test(value)&&integer(value.replace(/[^0-9]/g,'').length,6,15));
const validPoint=point=>point&&typeof point==='object'&&!Array.isArray(point)&&text(point.name)&&point.name.trim().length>0&&
  point.name.trim().length<=100&&numberIn(point.latitude,-90,90)&&numberIn(point.longitude,-180,180)&&integer(point.radiusMeters,50,2000);

// Both workbench and direct root settings use the first ID as the legacy projection.
// An omitted list is a scalar-only save. An explicit empty list clears the designation.
export function validDesignationList(ids,uuid) {
  return Array.isArray(ids) && ids.length <= 500 &&
    ids.every(id => text(id) && uuid.test(id)) &&
    new Set(ids.map(id => id.toLowerCase())).size === ids.length;
}

export function nativeBookingInput(body,{record,nativeDate,uuid}) {
  const action=body.action;
  if(action==='admin.booking.member-technicians.get'||action==='admin.booking.member-technicians.save'){
    const input=memberTechnicianPolicyInput(body,action.endsWith('.save'));
    if(!input)throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員、技師及目前設定版本。');
    return input;
  }
  if(action==='admin.booking.technician-leave.calendar'){
    const {startDate,endDate,scope}=body;
    const day=value=>{
      if(!text(value)||!(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)))return NaN;
      const date=new Date(value+'T00:00:00Z');
      return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value?date.valueOf():NaN;
    };
    const span=day(endDate)-day(startDate);
    if(!integer(span,0,365*86400000))
      throw new PlatformError(400,'INVALID_TECHNICIAN_LEAVE_RANGE','無法確認要顯示的技師休假日期。');
    if(scope==='activity-exclusive')return {startDate,endDate,primaryOnly:false,scope};
    if(scope!==undefined&&scope!=='primary')
      throw new PlatformError(400,'INVALID_TECHNICIAN_LEAVE_SCOPE','無法確認要顯示的技師休假範圍。');
    return {startDate,endDate,primaryOnly:scope==='primary'};
  }
  if(nativeBookingReads.has(action))return {};
  if(action==='admin.booking.legacy-closures.archive'){
    const calendarItemId=text(body.calendarItemId)?body.calendarItemId.trim():'';
    if(!calendarItemId||calendarItemId.length>120||!nativeDate(body.expectedUpdatedAt))
      throw new PlatformError(409,'PLATFORM_CONFLICT','休假限制已更新，請重新整理後再操作。');
    return {calendarItemId,expectedUpdatedAt:body.expectedUpdatedAt};
  }
  const invalid=(message='請確認預約設定與版本。')=>new PlatformError(400,'PLATFORM_INVALID_INPUT',message);
  if(action==='admin.booking.risk.save'){
    const src=body.policy;
    if(!record(src)||!integer(src.version,1,2147483646)||typeof src.enabled!=='boolean'||(Object.hasOwn(src,'contact_text')&&!text(src.contact_text)))throw invalid();
    const policy={enabled:src.enabled,durationUnit:src.duration_unit||null};
    if(Object.hasOwn(src,'contact_text'))policy.contactText=src.contact_text;
    for(const [inside,outside,minimum,maximum] of [
      ['threshold_count','thresholdCount',1,100],['lookback_days','lookbackDays',1,3650],
      ['duration_count','durationCount',1,120],['grace_minutes','graceMinutes',0,1440],
    ]){
      const value=src[inside];
      if(value===''&&!src.enabled)policy[outside]=null;
      else if((text(value)&&/^\d+$/.test(value)||typeof value==='number')&&integer(Number(value),minimum,maximum))
        policy[outside]=Number(value);
      else throw invalid('請確認爽約與預約限制的數值。');
    }
    return {version:src.version,policy};
  }
  const {expectedUpdatedAt}=body;
  if(!nativeDate(expectedUpdatedAt))throw invalid('請重新載入這個設定，再儲存修改。');
  if(action==='admin.booking.messages.save'){
    const suppliedKeys=[...messageKeys,...legacyMessageKeys.filter(key=>Object.hasOwn(body,key))];
    if(!uuid.test(body.requestId||'')||suppliedKeys.some(key=>!text(body[key])))throw invalid();
    const messages=Object.fromEntries(suppliedKeys.map(key=>[key,body[key].replace(/\r\n?/g,'\n')]));
    for(const key of suppliedKeys){
      if(messages[key].length>(key==='bookingNotice'?2000:400)||
        ['pendingMessage','reminderMessage','onsiteEditMessage'].includes(key)&&!messages[key].trim())
        throw invalid('請確認通知文字及長度。');
    }
    return {expectedUpdatedAt,requestId:body.requestId,messages};
  }
  if(action==='admin.booking.resources.settings.save'){
    const hasIds=Object.hasOwn(body,'primaryTechnicianIds');
    const ids=body.primaryTechnicianIds;
    if(hasIds && (!validDesignationList(ids,uuid) || body.primaryTechnicianId!==(ids[0]||'')))
      throw invalid('請確認活動專屬技師名單。');
    if(!integer(body.maxPartySize,1,10)||(body.requirePrimaryTechnician!==undefined&&typeof body.requirePrimaryTechnician!=='boolean')||
     !text(body.primaryTechnicianId)||body.primaryTechnicianId!==''&&!uuid.test(body.primaryTechnicianId))
      throw invalid('請確認預約人數與活動專屬技師。');
    if([body.allowMemberOnsiteFemale,body.allowMemberOnsiteGeneral].some(flag=>flag!==undefined&&typeof flag!=='boolean'))
      throw invalid('請確認現場安排設定。');
    return {...fields(body,['expectedUpdatedAt','maxPartySize','primaryTechnicianId','allowMemberOnsiteFemale','allowMemberOnsiteGeneral']),
      ...(hasIds?{primaryTechnicianIds:ids}:{}),requirePrimaryTechnician:Boolean(body.primaryTechnicianId)};
  }
  if(!integer(body.slotIntervalMinutes,5,120)||body.slotIntervalMinutes%5!==0||
     !integer(body.minAdvanceDays,0,365)||!integer(body.maxAdvanceDays,0,365)||
     body.maxAdvanceDays!==0&&body.maxAdvanceDays<body.minAdvanceDays||!integer(body.pendingBookingLimit,0,100)||
     !integer(body.storeServiceMinutes,1,720)||!text(body.phoneBookingNumber)||!phone(body.phoneBookingNumber.trim()))
    throw invalid('請確認時段間隔、可預約天數、待確認上限、電話及店內服務時間。');
  if(body.maxAdvanceMonths!==undefined&&body.maxAdvanceMonths!==null&&!integer(body.maxAdvanceMonths,0,12))
    throw invalid('最多可預約月份須介於 0–12；留空代表不限。');
  if(typeof body.snapshotLocationRequired!=='boolean'||!Array.isArray(body.snapshotLocations)||
      body.snapshotLocations.length>20||body.snapshotLocations.some(point=>!validPoint(point))||
      body.snapshotLocationRequired&&body.snapshotLocations.length===0)
    throw invalid('請確認快照定位與地點資料。');
  if(body.ticketBookingRequired!==undefined&&typeof body.ticketBookingRequired!=='boolean')throw invalid();
  if(body.allowMemberBookingEdit!==undefined&&typeof body.allowMemberBookingEdit!=='boolean')throw invalid();
  if(body.bookingReceiptReviewEnabled!==undefined&&typeof body.bookingReceiptReviewEnabled!=='boolean')throw invalid();
  if(body.appendFrontdeskCopyLink!==undefined&&typeof body.appendFrontdeskCopyLink!=='boolean')throw invalid();
  for(const key of ['workStartTime','workEndTime'])if(body[key]!==undefined&&
    (!text(body[key])||!/^([01][0-9]|2[0-3]):[0-5][05]$/.test(body[key])))throw invalid('請確認工作時段。');
  const storeServiceName=normalizeStoreServiceName(body.storeServiceName);
  if(storeServiceName===null)throw invalid(`店內服務名稱須為不超過 ${MAX_STORE_SERVICE_NAME_LENGTH} 字的單行文字。`);
  return {...fields(body,['expectedUpdatedAt','slotIntervalMinutes','minAdvanceDays','maxAdvanceDays','pendingBookingLimit',
    'storeServiceMinutes','workStartTime','workEndTime','snapshotLocationRequired','ticketBookingRequired']),
    ...(storeServiceName===undefined?{}:{storeServiceName}),
    ...(body.maxAdvanceMonths===undefined?{}:{maxAdvanceMonths:body.maxAdvanceMonths}),
    ...(body.allowMemberBookingEdit===undefined?{}:{allowMemberBookingEdit:body.allowMemberBookingEdit}),
    ...(body.bookingReceiptReviewEnabled===undefined?{}:{bookingReceiptReviewEnabled:body.bookingReceiptReviewEnabled}),
    ...(body.appendFrontdeskCopyLink===undefined?{}:{appendFrontdeskCopyLink:body.appendFrontdeskCopyLink}),
    phoneBookingNumber:body.phoneBookingNumber.trim(),snapshotLocations:body.snapshotLocations.map(point=>({
      ...fields(point,['latitude','longitude','radiusMeters']),name:point.name.trim(),
    }))};
}

export const nativeCatalogReads=new Set(['admin.booking.price.catalog']);
export const nativeCatalogWrites=new Set(['admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete',
  'admin.booking.type.reorder','admin.booking.type.restore','admin.booking.service.save','admin.booking.service.delete','admin.booking.service.discard-draft',
  'admin.booking.services.batch','admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel']);
export const nativeCatalogPrices=new Set([...nativeCatalogReads,'admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel']);
const systemService='00000000-0000-4000-8000-000000000010';
export function nativeCatalogInput(body,{record,nativeDate,uuid,pricePublishTime,scheduledPrices}) {
  const action=body.action;
  const invalid=(message='請確認預約項目設定與資料版本。')=>new PlatformError(400,'PLATFORM_INVALID_INPUT',message);
  const validId=value=>text(value)&&uuid.test(value);
  const validService=value=>validId(value)&&value!==systemService;
  const name=(value,max)=>text(value)&&value.trim().length>=1&&value.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
  if(nativeCatalogPrices.has(action)){
    if(!scheduledPrices)throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','目前環境尚未啟用定時價格。');
    if(!validService(body.serviceId))throw invalid();
    if(action==='admin.booking.price.catalog')return {serviceId:body.serviceId};
    if(!validId(body.requestId))throw invalid();
    const out={requestId:body.requestId,serviceId:body.serviceId};
    if(action!=='admin.booking.price.publish'){
      if(!validId(body.publicationId)||!nativeDate(body.expectedUpdatedAt))throw invalid();
      Object.assign(out,fields(body,['publicationId','expectedUpdatedAt']));
    }
    if(action!=='admin.booking.price.cancel'){
      if(!validId(body.expectedPriceVersion)||!integer(body.priceAmount,0,10000000)||
        !['scheduled','immediate'].includes(body.mode)||action==='admin.booking.price.reschedule'&&body.mode!=='scheduled')throw invalid();
      try{out.publishAt=pricePublishTime(body.mode,body.publishAt);}catch{throw invalid('請確認價格與生效時間。');}
      Object.assign(out,fields(body,['priceAmount','expectedPriceVersion']));
    }
    return out;
  }
  if(!validId(body.requestId))throw invalid();
  if(action==='admin.booking.type.reorder'){
    if(!Array.isArray(body.typeOrders)||body.typeOrders.length<1||body.typeOrders.length>1001||
       body.typeOrders.some(row=>!record(row)||!validId(row.typeId)||!nativeDate(row.expectedUpdatedAt))||
       new Set(body.typeOrders.map(row=>row.typeId)).size!==body.typeOrders.length)throw invalid('請重新載入項目類型順序。');
    return {requestId:body.requestId,order:body.typeOrders.map(row=>({id:row.typeId,updatedAt:row.expectedUpdatedAt}))};
  }
  if(['admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete','admin.booking.type.restore'].includes(action)){
    const creating=action==='admin.booking.type.create',withoutName=['admin.booking.type.delete','admin.booking.type.restore'].includes(action);
    const out={requestId:body.requestId};
    if(!creating){
      if(!validId(body.typeId)||!nativeDate(body.expectedUpdatedAt))throw invalid('請重新載入這個項目類型。');
      Object.assign(out,fields(body,['typeId','expectedUpdatedAt']));
    }
    if(withoutName)return out;
    if(!name(body.name,80))throw invalid('項目類型名稱必須介於 1–80 字。');
    out.name=body.name.trim();
    if(Object.hasOwn(body,'rewardMinutesPerPoint')||Object.hasOwn(body,'rewardPointCardId')){
      const minutes=body.rewardMinutesPerPoint,card=body.rewardPointCardId;
      if(!(minutes===null&&card===null)&&!(integer(minutes,1,10080)&&validId(card)))throw invalid('請確認集點條件。');
      Object.assign(out,{rewardMinutesPerPoint:minutes,rewardPointCardId:card});
    }
    return out;
  }
  if(action==='admin.booking.service.discard-draft'){
    if(!validService(body.serviceId)||!nativeDate(body.expectedUpdatedAt))throw invalid('請重新載入這個項目草稿。');
    return fields(body,['requestId','serviceId','expectedUpdatedAt']);
  }
  const ops=action==='admin.booking.services.batch'?body.operations:
    [{...body,op:action==='admin.booking.service.delete'?'delete':body.serviceId?'update':'create'}];
  if(!Array.isArray(ops)||ops.length<1||ops.length>100)throw invalid();
  const identities=new Set();
  const expected=Array.isArray(body.expectedPrices)?body.expectedPrices:[];
  if(expected.length>100||expected.some(row=>!record(row)||!validService(row.serviceId)||!validId(row.priceVersion)
     ||!integer(row.priceAmount,0,10000000))||new Set(expected.map(row=>row.serviceId)).size!==expected.length)throw invalid();
  const operations=ops.map(row=>{
    if(!record(row)||!['create','update','delete'].includes(row.op))throw invalid();
    const out={op:row.op};
    if(row.op!=='create'){
      if(!validService(row.serviceId)||!nativeDate(row.expectedUpdatedAt)||identities.has(row.serviceId))throw invalid();
      identities.add(row.serviceId);
      Object.assign(out,fields(row,['serviceId','expectedUpdatedAt']));
    }
    if(row.op==='delete')return out;
    if(!name(row.title,100)||!name(row.serviceType,80)||!integer(row.durationMinutes,1,720)||!integer(row.priceAmount,0,10000000)||
       ['requiresCompanionService','femaleRequiresFemaleTechnician','isActive'].some(key=>typeof row[key]!=='boolean'))throw invalid();
    Object.assign(out,fields(row,['title','serviceType','durationMinutes','priceAmount','requiresCompanionService','femaleRequiresFemaleTechnician','isActive']));
    if(scheduledPrices&&row.op==='update'){
      const proof=expected.find(x=>x.serviceId===row.serviceId);
      if(proof)out.priceProof=fields(proof,['priceVersion','priceAmount']);
    }
    return out;
  });
  return {requestId:body.requestId,scheduledPrices,operations};
}
