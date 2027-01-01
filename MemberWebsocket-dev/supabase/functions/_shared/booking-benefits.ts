import { completeBookingServiceTypes, completePointServiceTypes, compactBookingConditionNames } from './booking-condition-category-labels.mjs';
import { usableDatesEnabled } from './offer-usable-dates.mjs';
import { tierVisibility, loadVisibilityPolicy } from "./tier-visibility.ts";
import type { SupabaseClient } from './business-runtime.ts';
import { loadLatestPointOffers, loadLatestEventOffers, matchesBookingOfferDay } from './latest-available-offers.ts';
import { isEligibleTierActivity } from './activity-eligibility.ts';
import { chooseBookingPointOffers } from './booking-point-offer-choice.ts';
import { effectiveTicketCap, remainingTicketCount } from './tier-ticket-category-limits.mjs';

// Legacy calendar records can link to an event ticket without a populated
// source_event_ticket_id. They are ticket cards, not independent calendar activities.
function isTicketBackedCalendarActivity(item: any): boolean {
  if (item?.source_event_ticket_id) return true;
  const link = String(item?.link_url || '').trim();
  if (!link) return false;
  try {
    const params = new URL(link, 'https://calendar.invalid').searchParams;
    return params.get('source') === 'event-ticket-calendar' || params.has('eventTicketId');
  } catch {
    return false;
  }
}

export async function loadBookingBenefits(db: SupabaseClient, member: any, tier: string, today: string, currentBookingId = '', bookingDate = '') {
  const features=(db as any).businessFeatures;
  const tierEnabled=(db as any).businessEntitlements?.membershipTierEnabled !== false;
  const allowed=(feature:string)=>!features||features[feature]===true;
  if (!['points','events','calendar'].some(allowed)) {
    return {asOf:new Date().toISOString(),items:[],eventTicketMaxPerDay:1,pointTicketMaxPerRedemption:1,pointTicketRemaining:null,eventTicketRemaining:null};
  }
  const empty={data:[],error:null};
  const offerDay = usableDatesEnabled ? bookingDate : '';
  // Member and tier are resolved by the authenticated handler, never the body.
  // Fixed-size batched reads; no ticket issuance, claim or redemption occurs here.
  const [allPointOffers, events, calendar, eventSettings, pointSettings, pendingPointSelections, pendingSnapshotReceipts, receivedGiftRes, tierSettings, tierPaletteSettings] = await Promise.all([
    loadLatestPointOffers(db, String(member.id), true, true),
    loadLatestEventOffers(db, String(member.id), tier, true, true, true, offerDay),
    allowed('calendar')?db.from('calendar_items')
      .select('calendar_item_id,title,description,item_type,starts_on,ends_on,status,allowed_tier_keys,visibility_policy,source_event_ticket_id,link_url,audience_type,audience_month,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size' + (offerDay ? ',usable_dates' : ''))
      .eq('item_type', 'event').in('status', ['active', 'targeted'])
      .is('source_event_ticket_id', null).lte('starts_on', today)
      .order('starts_on', { ascending: true }):Promise.resolve(empty),
    allowed('events')?db.from('event_ticket_settings')
      .select('max_tickets_per_day')
      .eq('id', 1)
      .maybeSingle():Promise.resolve({data:null,error:null}),
    allowed('points')?db.from('point_card_settings')
      .select('max_tickets_per_redemption')
      .eq('id', 1)
      .maybeSingle():Promise.resolve({data:null,error:null}),
    (allowed('points')||allowed('events'))?db.from('booking_benefit_selections')
      .select('booking_id,benefit_kind,benefit_ref')
      .eq('member_id', String(member.id))
      .eq('status', 'pending'):Promise.resolve(empty),
    db.from('booking_receipts')
      .select('requested_benefits')
      .eq('member_id', String(member.id))
      .eq('submission_mode', 'accessible')
      .in('status', ['pending_upload', 'awaiting_review']),
    allowed('events')?db.from('event_ticket_transfers')
      .select('claim_id').eq('receiver_member_id', String(member.id)):Promise.resolve(empty),
    db.from('membership_tier_settings')
      .select('point_tickets_per_use,event_tickets_per_day')
      .eq('tier_key', tier)
      .maybeSingle(),
    db.from('membership_tier_settings')
      .select('tier_key,style_key'),
  ]);
  if (calendar.error) throw calendar.error;
  if (eventSettings.error) throw eventSettings.error;
  if (pointSettings.error) throw pointSettings.error;
  if (pendingPointSelections.error) throw pendingPointSelections.error;
  if (pendingSnapshotReceipts.error) throw pendingSnapshotReceipts.error;
  if (receivedGiftRes.error) throw receivedGiftRes.error;
  if (tierSettings.error) throw tierSettings.error;
  if (tierPaletteSettings.error) throw tierPaletteSettings.error;
  const receivedGiftClaimIds = new Set<string>((receivedGiftRes.data || []).map((row: any) => String(row.claim_id || '')));
  // One visible reward per booking; reserve distinct physical IDs internally.
  const points = chooseBookingPointOffers(allPointOffers, pendingPointSelections.data || [], currentBookingId);
  const eventClaimsInSnapshots = new Set<string>(
    (pendingSnapshotReceipts.data || []).flatMap((receipt: any) =>
      Array.isArray(receipt.requested_benefits) ? receipt.requested_benefits : []
    ).filter((selection: any) => selection?.kind === 'event')
      .map((selection: any) => String(selection.id || '')).filter(Boolean)
  );
  const tierRows = Array.isArray(tierPaletteSettings.data) ? tierPaletteSettings.data : [];
  const tierOrder = ['general', 'silver', 'gold', 'platinum'];
  const tierStyles = new Set(['forest', 'midnight', 'ocean', 'sunset', 'lavender', 'rose', 'gold', 'platinum', 'mint', 'cherry']);
  const styleForLowestEligibleTier = (keys: unknown): string => {
    if (!tierEnabled) return 'platinum';
    const allowed = Array.isArray(keys) ? keys.map(String).filter(key => tierOrder.includes(key)) : [];
    const lowest = tierOrder.find(key => !allowed.length || allowed.includes(key));
    const style = tierRows.find((row: any) => row.tier_key === lowest)?.style_key;
    return tierStyles.has(String(style || '')) ? String(style) : '';
  };
  const eventTicketMaxPerDay = effectiveTicketCap(eventSettings.data?.max_tickets_per_day,
    tierEnabled ? tierSettings.data?.event_tickets_per_day : 0);
  const pointTicketMaxPerRedemption = effectiveTicketCap(pointSettings.data?.max_tickets_per_redemption,
    tierEnabled ? tierSettings.data?.point_tickets_per_use : 0);
  // Keep the legacy settings key. The same limit applies across every
  // booking on the selected Taipei date, including direct redemptions.
  const pointDailyUsage = allowed('points') && pointTicketMaxPerRedemption > 0 && bookingDate
    ? db.rpc('booking_point_ticket_daily_usage', {
        p_member_id: String(member.id), p_booking_date: bookingDate,
        p_exclude_booking_id: currentBookingId || null,
      })
    : Promise.resolve(null);
  const dailyUsage = allowed('events') && eventTicketMaxPerDay > 0 && bookingDate
    ? db.rpc('booking_event_ticket_daily_usage', {
        p_member_id: String(member.id), p_booking_date: bookingDate,
        p_exclude_booking_id: currentBookingId || null,
      })
    : Promise.resolve(null);
  // Ticket-backed calendar activities are represented by the canonical event
  // offer above, so expired/full/used tickets cannot reappear as activities.
  const pointCardIds = [...new Set(points.map((offer) => String(offer.pointCardId || '')).filter(Boolean))];
  const pendingPointTicketIds = [...new Set(
    (pendingPointSelections.data || []).filter((row: any) => row.benefit_kind === 'points').map((row: any) => String(row.benefit_ref || '')).filter(Boolean)
  )];
  const [pointBalancesResult, reservationTicketsResult, dayUsage, pointUsage] = await Promise.all([
    pointCardIds.length
      ? db.from('point_balances')
          .select('point_card_id,stamps')
          .eq('member_id', String(member.id))
          .in('point_card_id', pointCardIds)
      : Promise.resolve({ data: [], error: null }),
    pendingPointTicketIds.length
      ? db.from('point_tickets')
          .select('ticket_id,point_card_id,threshold_stamps')
          .eq('member_id', String(member.id))
          .in('ticket_id', pendingPointTicketIds)
      : Promise.resolve({ data: [], error: null }),
    dailyUsage, pointDailyUsage,
  ]);
  if (pointUsage?.error) throw pointUsage.error;
  if (pointUsage && (!Number.isSafeInteger(pointUsage.data) || pointUsage.data < 0)) throw new Error('BOOKING_POINT_DAILY_USAGE_INVALID');
  const pointTicketRemaining = pointUsage ? remainingTicketCount(pointTicketMaxPerRedemption, pointUsage.data) : null;
  if (dayUsage?.error) throw dayUsage.error;
  if (dayUsage && (!Number.isInteger(dayUsage.data) || dayUsage.data < 0)) throw new Error('BOOKING_EVENT_DAILY_USAGE_INVALID');
  const eventTicketRemaining = dayUsage ? remainingTicketCount(eventTicketMaxPerDay, dayUsage.data) : null;
  if (pointBalancesResult.error) throw pointBalancesResult.error;
  if (reservationTicketsResult.error) throw reservationTicketsResult.error;
  const pointBalanceByCard = new Map(
    (pointBalancesResult.data || []).map((row: any) => [String(row.point_card_id || ''), Math.max(0, Number(row.stamps || 0))])
  );
  const reservationBookingByTicket = new Map(
    (pendingPointSelections.data || []).filter((row: any) => row.benefit_kind === 'points').map((row: any) => [String(row.benefit_ref || ''), String(row.booking_id || '')])
  );
  const reservedPointsByCard = new Map<string, number>();
  const currentBookingReservedPointsByCard = new Map<string, number>();
  for (const ticket of reservationTicketsResult.data || []) {
    const cardId = String(ticket.point_card_id || '');
    const ticketId = String(ticket.ticket_id || '');
    const points = Math.max(0, Number(ticket.threshold_stamps || 0));
    if (!cardId || !ticketId || points <= 0) continue;
    reservedPointsByCard.set(cardId, Number(reservedPointsByCard.get(cardId) || 0) + points);
    if (currentBookingId && reservationBookingByTicket.get(ticketId) === currentBookingId) {
      currentBookingReservedPointsByCard.set(
        cardId,
        Number(currentBookingReservedPointsByCard.get(cardId) || 0) + points,
      );
    }
  }

  const visibilityPolicy=await loadVisibilityPolicy(db);
  const isReceivedGift=(offer:any)=>Boolean(offer.claimId && receivedGiftClaimIds.has(String(offer.claimId)));
  const visibleEvents=events.filter(offer=>(tierEnabled || Boolean(offer.claimId)) && (tierVisibility(offer.allowedTierKeys,tier,offer.visibilityPolicy || visibilityPolicy,tierEnabled).visible || isReceivedGift(offer) || (offer.claimId && offer.administratorIssued === true)));
  const activities = (calendar.data || []).filter((item: any) =>
    !isTicketBackedCalendarActivity(item) && matchesBookingOfferDay(item.usable_dates, offerDay) &&
    (isEligibleTierActivity(item, tier, today, member.birthday, undefined, undefined, true, tierEnabled) || (tierEnabled && tierVisibility(item.allowed_tier_keys,tier,item.visibility_policy || visibilityPolicy,tierEnabled).visible && isEligibleTierActivity(item,(item.allowed_tier_keys||[])[0],today,member.birthday,undefined,undefined,true,true)))
  ).slice(0, 8);
  const eligibleActivities = new Set(activities.filter((item: any) =>
    isEligibleTierActivity(item, tier, today, member.birthday, undefined, undefined, true, tierEnabled)
  ));
  const requiredServiceIds = [...new Set([
    ...points.flatMap((offer) => Array.isArray(offer.requiredServiceIds) ? offer.requiredServiceIds : []),
    ...points.flatMap((offer) => (Array.isArray(offer.requiredServiceGroups) ? offer.requiredServiceGroups : []).flat()),
    ...events.flatMap((offer) => Array.isArray(offer.requiredServiceIds) ? offer.requiredServiceIds : []),
    ...events.flatMap((offer) => (Array.isArray(offer.requiredServiceGroups) ? offer.requiredServiceGroups : []).flat()),
    ...events.flatMap((offer) => Array.isArray(offer.minBookingServiceIds) ? offer.minBookingServiceIds : []),
    ...[...eligibleActivities].flatMap((item: any) => [
      ...(Array.isArray(item.required_service_ids) ? item.required_service_ids : []),
      ...(Array.isArray(item.required_service_groups) ? item.required_service_groups.flat() : []),
      ...(Array.isArray(item.min_booking_service_ids) ? item.min_booking_service_ids : []),
    ]),
  ].map((serviceId) => String(serviceId || '')).filter(Boolean))];

  // A capped PostgREST page is not evidence that every service in a type was selected.
  const catalogue = requiredServiceIds.length
    ? await db.from('booking_services').select('id,title,service_type,is_active', {count:'exact'}).is('deleted_at', null)
    : { data: [], count: 0, error: null };
  if (catalogue.error) throw catalogue.error;
  const rows = catalogue.data || [];
  const completeTypes = completeBookingServiceTypes(rows, catalogue.count);
  const pointTypes = points.length ? completePointServiceTypes(rows, catalogue.count) : new Map();
  const requiredServiceTitleById = new Map<string,string>();
  const rememberTitles = (services: any[]) => {
    for (const service of services) {
      const id = String(service.id || '');
      const title = String(service.title || '').trim();
      if (id && title && title !== id) requiredServiceTitleById.set(id, title);
      else completeTypes.delete(String(service.service_type || '').trim());
    }
  };
  rememberTitles(rows);
  if (catalogue.count != null && catalogue.count > rows.length) {
    // Keep the supplementary lookup to one bounded request even for a very large catalogue.
    const missing = requiredServiceIds.filter(id => !requiredServiceTitleById.has(id)).slice(0, 100);
    if (missing.length) {
      const fallback = await db.from('booking_services').select('id,title').is('deleted_at', null).in('id', missing);
      if (fallback.error) throw fallback.error;
      rememberTitles(fallback.data || []);
    }
  }
  for (const id of requiredServiceIds) {
    if (!requiredServiceTitleById.has(id)) requiredServiceTitleById.set(id, '項目名稱待確認');
  }
  const requiredServiceTitlesFor = (ids: string[]) =>
    ids.map(id => requiredServiceTitleById.get(String(id)) || '項目名稱待確認');
  const groupRequirementLabelFor = (groups: string[][], types = completeTypes) =>
    groups.map(group => Array.isArray(group) && group.length
      ? compactBookingConditionNames(group, requiredServiceTitleById, types, 'all').labels.join('＋')
      : '組合資料待確認').join(' 或 ') + '，符合其中一組即可';

  const requiredServiceRequirementLabelFor = (ids: string[], matchMode: string, types = completeTypes) => {
    const {labels, fullType} = compactBookingConditionNames(ids, requiredServiceTitleById, types, matchMode);
    if (!labels.length) return '';
    if (fullType) return matchMode === 'all'
      ? `需預約「${fullType}」項目類型的所有項目`
      : `需預約「${fullType}」項目類型`;
    if (matchMode === 'all') return `需預約所有指定項目：「${labels.join('、')}」`;
    return labels.length === 1
      ? `需預約「${labels[0]}」項目`
      : `需預約「${labels.join('、')}」其中一個項目`;
  };

  const amountAndPartyFor = (offer: any) => {
    const minBookingAmountMode = offer.minBookingAmountMode || 'none';
    const minBookingAmount = Number(offer.minBookingAmount || 0);
    const minBookingServiceIds: string[] = Array.isArray(offer.minBookingServiceIds) ? offer.minBookingServiceIds : [];
    const minBookingPartySize = Number(offer.minBookingPartySize || 0);
    const maxBookingPartySize = Number(offer.maxBookingPartySize || 0);
    const minBookingPartySizeLabel = minBookingPartySize && minBookingPartySize === maxBookingPartySize ? `每筆預約須剛好 ${minBookingPartySize} 位` : minBookingPartySize && maxBookingPartySize ? `每筆預約需 ${minBookingPartySize}–${maxBookingPartySize} 位（舊版區間條件）` : minBookingPartySize ? `每筆預約至少 ${minBookingPartySize} 位` : maxBookingPartySize ? `每筆預約最多 ${maxBookingPartySize} 位` : '';
    const minBookingServiceTitles = minBookingServiceIds.map((id) =>
      requiredServiceTitleById.get(String(id)) || '已停用項目');
    const amountText = 'NT' + String.fromCharCode(36) + minBookingAmount.toLocaleString('en-US');
    const minBookingAmountLabel = minBookingAmountMode === 'none' ? '不限金額'
      : !Number.isSafeInteger(minBookingAmount) || minBookingAmount < 1
        ? '一般預約金額條件資料異常，請洽店家確認'
      : minBookingAmountMode === 'total'
        ? '一般預約總金額滿 ' + amountText
      : minBookingAmountMode === 'selected_services' && minBookingServiceIds.length
        ? '一般預約指定項目「' + minBookingServiceTitles.join('、') + '」合計滿 ' + amountText
      : '一般預約指定項目金額條件資料異常，請洽店家確認';
    return { minBookingAmountMode, minBookingAmount, minBookingServiceIds, minBookingServiceTitles, minBookingAmountLabel,
      minBookingPartySize, maxBookingPartySize, minBookingPartySizeLabel };
  };
  return {
    asOf: new Date().toISOString(),
    eventTicketMaxPerDay,
    pointTicketMaxPerRedemption,
    pointTicketRemaining,
    eventTicketRemaining,
    items: [
      ...points.map((offer) => {
        const pointCardId = String(offer.pointCardId || '');
        const totalPointBalance = pointBalanceByCard.get(pointCardId) || 0;
        const reservedPointBalance = Math.max(0, Number(reservedPointsByCard.get(pointCardId) || 0));
        const currentBookingReserved = Math.max(0, Number(currentBookingReservedPointsByCard.get(pointCardId) || 0));
        const otherBookingReserved = Math.max(0, reservedPointBalance - currentBookingReserved);
        const pointBalance = Math.max(0, totalPointBalance - otherBookingReserved);
        const pointCost = Math.max(0, Number(offer.thresholdStamps || 0));
        const requiredServiceIds = Array.isArray(offer.requiredServiceIds) ? offer.requiredServiceIds : [];
        const requiredServiceMatchMode = offer.requiredServiceMatchMode === 'all' ? 'all' : 'any';
        const requiredServiceGroups = Array.isArray(offer.requiredServiceGroups) ? offer.requiredServiceGroups : [];
        const requiredServiceTitles = requiredServiceTitlesFor(requiredServiceGroups.length ? [...new Set(requiredServiceGroups.flat())] : requiredServiceIds);
        const requiredServiceRequirementLabel = requiredServiceGroups.length ? groupRequirementLabelFor(requiredServiceGroups, pointTypes) : requiredServiceRequirementLabelFor(requiredServiceIds, requiredServiceMatchMode, pointTypes);
        // Keep detailed all-of / alternative-group rules and validation messages.
        const pointSummary = !requiredServiceGroups.length && requiredServiceMatchMode === 'any'
          ? compactBookingConditionNames(requiredServiceIds, requiredServiceTitleById, pointTypes, 'summary').labels.join('、') : '';
        const ticketId = String(offer.ticketId || '');
        const reservationBookingId = ticketId ? String(reservationBookingByTicket.get(ticketId) || '') : '';
        const reservedForOtherBooking = Boolean(reservationBookingId && reservationBookingId !== currentBookingId);
        const reservedForCurrentBooking = Boolean(reservationBookingId && reservationBookingId === currentBookingId);
        const hasTicket = Boolean(ticketId);
        const locationRestricted = offer.requiresLocation === true;
        const hasEnoughPoints = pointCost > 0 && pointBalance >= pointCost;
        return {
          kind: 'points', id: offer.rewardId, title: offer.ticketTitle,
          description: offer.ticketDescription || '',
          subtitle: `${offer.cardTitle} · 消耗 ${pointCost} 點`,
          statusLabel: !hasEnoughPoints ? '點數不足' : reservedForOtherBooking ? '已預約使用' : locationRestricted ? '可預約選用' : '可使用',
          startsOn: '', endsOn: offer.expiresOn, cardId: offer.cardId, cardTitle: offer.cardTitle, cardStyleKey: offer.styleKey,
          pointCost, pointBalance, totalPointBalance, reservedPointBalance, otherBookingReserved,
          requiredServiceIds, requiredServiceMatchMode, requiredServiceGroups, requiredServiceTitles, requiredServiceRequirementLabel,
          reservedForBooking: Boolean(reservationBookingId),
          reservedForCurrentBooking,
          requiresLocation: locationRestricted,
          // Booking selection records intent; only direct ticket redemption requires GPS.
          selectable: hasTicket && hasEnoughPoints && !reservedForOtherBooking, selectionId: offer.ticketId,
          conditionLabel: `${pointSummary ? `預約：${pointSummary} · ` : requiredServiceRequirementLabel ? `預約項目限制：${requiredServiceRequirementLabel} · ` : '預約項目限制：不限 · '}本卡可用 ${pointBalance} 點${otherBookingReserved > 0 ? ` · 其他預約已保留 ${otherBookingReserved} 點` : ''} · 此票券需 ${pointCost} 點 · ${pointTicketMaxPerRedemption === 0 ? '每日使用張數不限' : `每日最多使用 ${pointTicketMaxPerRedemption} 張`}${locationRestricted ? ' · 現場單獨使用需 GPS 定位' : ''}`,
          disabledReason: !hasTicket
            ? '目前沒有可核銷的票券'
            : !hasEnoughPoints
              ? `可用點數不足：目前可用 ${pointBalance} 點，此票券需要 ${pointCost} 點`
              : reservedForOtherBooking
                ? '此優惠目前已由其他預約保留，請稍後重新整理'
                : '',
        };
      }),
      ...visibleEvents.map((offer) => {
        const reserved = (pendingPointSelections.data || []).find((row: any) => row.benefit_kind === 'event' && row.benefit_ref === offer.claimId);
        const reservedForOtherBooking = Boolean(reserved && reserved.booking_id !== currentBookingId);
        const reservedInSnapshot = Boolean(offer.claimId && eventClaimsInSnapshots.has(String(offer.claimId)));
        const visibility=tierVisibility(offer.allowedTierKeys,tier,offer.visibilityPolicy || visibilityPolicy,tierEnabled);
        const receivedAsGift=isReceivedGift(offer);
        const administratorIssued=Boolean(offer.claimId && offer.administratorIssued === true);
        const tierEligible=visibility.tierEligible || receivedAsGift || administratorIssued;
        const locked=visibility.locked && !receivedAsGift && !administratorIssued;
        const usageExhausted=Number(offer.quota || 0)>0 && Number(offer.usedCount || 0)>=Number(offer.quota);
        const requiredServiceIds = Array.isArray(offer.requiredServiceIds) ? offer.requiredServiceIds : [];
        const requiredServiceMatchMode = offer.requiredServiceMatchMode === 'all' ? 'all' : 'any';
        const requiredServiceGroups = Array.isArray(offer.requiredServiceGroups) ? offer.requiredServiceGroups : [];
        const requiredServiceTitles = requiredServiceTitlesFor(requiredServiceGroups.length ? [...new Set(requiredServiceGroups.flat())] : requiredServiceIds);
        const requiredServiceRequirementLabel = requiredServiceGroups.length ? groupRequirementLabelFor(requiredServiceGroups) : requiredServiceRequirementLabelFor(requiredServiceIds, requiredServiceMatchMode);
        const {minBookingAmountMode, minBookingAmount, minBookingServiceIds, minBookingServiceTitles, minBookingAmountLabel,
          minBookingPartySize, maxBookingPartySize, minBookingPartySizeLabel} = amountAndPartyFor(offer);
        return {
          kind: 'event', id: offer.eventTicketId, title: offer.title,
          description: offer.description, accent: offer.accent, ticketType: offer.ticketType, quota: offer.quota, claimedCount: offer.claimedCount, usedCount: offer.usedCount,
          allowedTierKeys: offer.allowedTierKeys, tierStyleKey: styleForLowestEligibleTier(offer.allowedTierKeys), fixedTicketTemplateId: offer.fixedTicketTemplateId,
          subtitle: locked ? visibility.lockReason : !offer.claimId ? '未發放，僅供會員等級預覽' : administratorIssued ? '管理員發放 · 不限會員階級' : receivedAsGift ? '好友轉贈票券 · 不限會員階級' : '已發放，尚未使用',
          statusLabel: locked ? '需升級' : usageExhausted ? '活動使用名額已額滿' : reservedForOtherBooking ? '已預約使用，不能重複登記' : reservedInSnapshot ? '快照待審核，不能重複登記' : offer.claimId ? '可使用' : '未發放', startsOn: offer.startsOn, endsOn: offer.endsOn,
          requiresLocation: offer.requiresLocation === true,
          selectable: Boolean(offer.claimId) && tierEligible && !usageExhausted && !reservedForOtherBooking && !reservedInSnapshot,
          reservedForBooking: Boolean(reserved), reservedForCurrentBooking: Boolean(reserved && !reservedForOtherBooking), reservedInSnapshot,
          locked,
          receivedAsGift,
          ...(administratorIssued ? { sourceLabel: '管理員發放' } : {}),
          selectionId: offer.claimId || '',
          claimRequired: false, // legacy response shape: booking never issues a claim
          requiredServiceIds, requiredServiceMatchMode, requiredServiceGroups, requiredServiceTitles, requiredServiceRequirementLabel,
          minBookingAmountMode, minBookingAmount, minBookingServiceIds, minBookingServiceTitles, minBookingAmountLabel,
          minBookingPartySize, maxBookingPartySize, minBookingPartySizeLabel,
          conditionLabel: `${administratorIssued ? '管理員發放 · 使用不限會員階級 · ' : receivedAsGift ? '好友贈票 · 使用不限會員階級 · ' : ''}${eventTicketMaxPerDay === 0 ? '每日使用張數不限' : `每日最多使用 ${eventTicketMaxPerDay} 張`} · ${requiredServiceRequirementLabel ? `預約項目限制：${requiredServiceRequirementLabel}` : '預約項目限制：不限'} · ${minBookingAmountLabel}${minBookingPartySizeLabel ? ' · '+minBookingPartySizeLabel : ''}${offer.requiresLocation === true ? ' · 現場單獨使用需 GPS 定位' : ''}`,
          disabledReason: locked ? visibility.lockReason : usageExhausted ? '本活動使用名額已額滿，已發放票券仍保留在帳戶。' : reservedForOtherBooking ? '此票券已在一般預約登記，不能重複登記。' : reservedInSnapshot ? '此票券已在快照模式登記，待審核期間不能重複登記。' : !offer.claimId ? '尚未發放，不能登記或使用。' : '',
        };
      }),
      ...activities.map((item: any) => {
        const eligible = eligibleActivities.has(item);
        // Higher-tier title previews keep the response shape without disclosing the conditions.
        const requiredServiceIds = eligible && Array.isArray(item.required_service_ids) ? item.required_service_ids : [];
        const requiredServiceGroups = eligible && Array.isArray(item.required_service_groups) ? item.required_service_groups : [];
        const requiredServiceRequirementLabel = !eligible ? '' : requiredServiceGroups.length
          ? groupRequirementLabelFor(requiredServiceGroups)
          : requiredServiceRequirementLabelFor(requiredServiceIds, item.required_service_match_mode);
        const {minBookingAmountMode, minBookingAmount, minBookingAmountLabel, minBookingPartySize, maxBookingPartySize, minBookingPartySizeLabel} = amountAndPartyFor(eligible ? {
          minBookingAmountMode:item.min_booking_amount_mode, minBookingAmount:item.min_booking_amount,
          minBookingServiceIds:item.min_booking_service_ids, minBookingPartySize:item.min_booking_party_size,
          maxBookingPartySize:item.max_booking_party_size,
        } : {});
        const subtitle = eligible
          ? (tierEnabled ? '適用於目前會員階級' : '會員活動')
          : tierVisibility(item.allowed_tier_keys,tier,item.visibility_policy || visibilityPolicy,tierEnabled).lockReason;
        return {
          kind: 'calendar', id: item.calendar_item_id, title: item.title,
          description: eligible ? String(item.description ?? '').trim() : '',
          tierStyleKey: styleForLowestEligibleTier(item.allowed_tier_keys),
          subtitle,
          statusLabel: eligible ? '活動進行中' : '需升級',
          startsOn: item.starts_on || '', endsOn: item.ends_on || item.starts_on || '',
          selectable: false, selectionId: '', locked: !eligible,
          requiredServiceIds, requiredServiceGroups, requiredServiceRequirementLabel,
          minBookingAmountMode, minBookingAmount, minBookingPartySize, maxBookingPartySize,
          conditionLabel: eligible ? [
            tierEnabled && '會員條件：目前會員階級適用', '活動資訊僅供預約參考',
            requiredServiceRequirementLabel, minBookingPartySizeLabel, minBookingAmountMode !== 'none' && minBookingAmountLabel,
          ].filter(Boolean).join(' · ') : '',
          disabledReason: '',
        };
      }),
    ],
  };
}
