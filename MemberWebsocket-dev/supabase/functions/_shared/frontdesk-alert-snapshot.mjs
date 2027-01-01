import { PlatformError } from './platform-policy.mjs';

const bookingId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const opaque = /^[0-9a-f]{64}$/;
const maxPending = 512;

export function frontdeskAlertInput(action, body) {
 if (body.alertSnapshot === undefined) return null;
 const input = body.alertSnapshot;
 const isValid = action === 'sync.status' && (body.frontdeskIdle !== undefined||body.portalIdle!==undefined) &&
  input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).every(key => key === 'bookingId' || key === 'listen' || key === 'accessOnly') &&
  (input.listen === undefined || input.listen === true) &&
  (input.accessOnly === undefined || (input.accessOnly === true && input.listen === true && input.bookingId === undefined)) &&
  (input.bookingId === undefined || typeof input.bookingId === 'string' && bookingId.test(input.bookingId));
 if (!isValid) throw new PlatformError(400, 'PLATFORM_INVALID_INPUT', '無法確認預約提醒範圍。');
 return { bookingId: input.bookingId ?? null, listen: input.listen === true, ...(input.accessOnly===true?{accessOnly:true}:{}) };
}

export function frontdeskAlertProjection(value) {
 const { complete, rows, bookingViews, hasPendingConfirmation } = value ?? {};
 if (typeof complete !== 'boolean' || !Array.isArray(rows) || rows.length > maxPending ||
     (!complete && rows.length) || rows.some(row => typeof row?.key !== 'string' ||
       !opaque.test(row.key) || (row.kind !== 'new' && row.kind !== 'modification')) ||
     (hasPendingConfirmation !== undefined && (complete || typeof hasPendingConfirmation !== 'boolean')) ||
     new Set(rows.map(row => row.key)).size !== rows.length ||
     (bookingViews !== undefined && (typeof bookingViews?.allowConfirmedBookings !== 'boolean' ||
       typeof bookingViews?.allowModificationReview !== 'boolean' ||
       (Object.hasOwn(bookingViews,'allowBookingEdit') && typeof bookingViews.allowBookingEdit !== 'boolean')))) {
  throw new PlatformError(503, 'FRONTDESK_DATABASE_UNAVAILABLE', '目前無法確認預約提醒，請稍後再試。');
 }
 return { complete, rows: rows.map(({ key, kind }) => ({ key, kind })),
  ...(hasPendingConfirmation===undefined?{}:{hasPendingConfirmation}),
  ...(bookingViews===undefined?{}:{bookingViews:{
   allowConfirmedBookings:bookingViews.allowConfirmedBookings,
   allowModificationReview:bookingViews.allowModificationReview,
   ...(Object.hasOwn(bookingViews,'allowBookingEdit')?{allowBookingEdit:bookingViews.allowBookingEdit}:{})
  }}) };
}
