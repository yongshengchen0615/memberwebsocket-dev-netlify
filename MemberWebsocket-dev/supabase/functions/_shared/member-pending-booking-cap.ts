export function pendingBookingCapError(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const { message, details } = error as { message?: unknown; details?: unknown };
  if (message === "BOOKING_PENDING_LIMIT_RETRY") {
    return { code: message, message: "暫時無法送出預約，請稍後再試。" };
  }
  if (message !== "BOOKING_PENDING_LIMIT_REACHED") return null;
  const limit = typeof details === "string" && /^(?:[1-9][0-9]?|100)$/.test(details) ? details : "";
  const cap = limit ? `待確認預約已達 ${limit} 筆上限` : "待確認預約已達上限";
  return { code: message, message: `${cap}。請等管理員或櫃檯確認、拒絕，或預約取消生效後，再送出新的預約。` };
}
