// Public error descriptions deliberately exclude raw SQL and record details.
/** @param {{code?: string, message?: string, details?: string} | null | undefined} error */
export function bookingAdminDatabaseError(error) {
  if (error?.code === '57014' || error?.code === '55P03') {
    return {
      status: 503,
      code: 'BOOKING_DATABASE_BUSY',
      message: '資料庫暫時忙碌，請先重新整理確認預約狀態，再決定是否重試。',
    };
  }
  if (error?.message === 'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED') {
    return {
      status: 409,
      code: error.message,
      message: '此用戶已停用，確定要結算嗎？',
    };
  }
  if (error?.message === 'BOOKING_DISABLED_MEMBER_STATE_CHANGED') {
    return {
      status: 409,
      code: error.message,
      message: '會員狀態已變更，請重新整理並重新確認這筆預約。',
    };
  }
  if (error?.message === 'MEMBERSHIP_REQUIRED') {
    return {
      status: 409,
      code: 'MEMBERSHIP_REQUIRED',
      message: '這筆預約的會員帳號目前無法使用，請先確認會員狀態。',
    };
  }
  if (error?.message === 'SERVICE_RECIPIENT_UNAVAILABLE') {
    return {
      status: 409,
      code: 'SERVICE_RECIPIENT_UNAVAILABLE',
      message: '這筆預約的服務對象會員帳號目前無法使用，請先確認會員狀態。',
    };
  }
  return null;
}
