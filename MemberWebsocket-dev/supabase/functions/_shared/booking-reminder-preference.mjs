// Request contract shared by single, roster and contact booking routes.
export function normalizeBookingReminder(body) {
  const enabled = body.reminderEnabled === undefined ? false : body.reminderEnabled;
  const time = body.reminderTime === undefined ? '18:00' : body.reminderTime;
  const hours = body.reminderLeadHours ?? null;
  if (typeof enabled !== 'boolean' || typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  if (hours !== null && (!enabled || !Number.isInteger(hours) || hours < 1 || hours > 24
      || body.reminderTime !== undefined)) return null;
  return {p_reminder_enabled:enabled,p_reminder_time:`${time}:00`,
    ...(hours === null ? {} : {p_reminder_lead_hours:hours})};
}

export function bookingReminderMatches(booking, request) {
  const hours = request.p_reminder_lead_hours ?? null;
  return booking.reminderEnabled === request.p_reminder_enabled
    && (booking.reminderLeadHours ?? null) === hours
    && (hours !== null || String(booking.reminderTime).slice(0,5) === request.p_reminder_time.slice(0,5));
}
