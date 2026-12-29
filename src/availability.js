'use strict';

const {
  BUSINESS_HOURS,
  SLOT_STEP_MIN,
  MIN_LEAD_HOURS,
  MAX_ADVANCE_DAYS
} = require('./config');
const {
  isValidDate,
  daysBetween,
  weekdayForDate,
  todayInIst,
  istTimestamp,
  minutesToTime,
  minutesToLabel,
  formatDateLong,
  addDays
} = require('./time');

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
];

function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function isActiveBooking(booking, now) {
  if (!booking) return false;
  if (booking.status === 'confirmed') return true;
  if (booking.status !== 'pending') return false;
  if (!booking.hold_expires_at) return false;
  return new Date(booking.hold_expires_at).getTime() > now.getTime();
}

function isActiveBlock(block) {
  return block && Number.isFinite(Number(block.start_min)) && Number.isFinite(Number(block.end_min));
}

function buildDayResult(dateStr, overrides = {}) {
  return {
    date: dateStr,
    label: isValidDate(dateStr) ? formatDateLong(dateStr, { weekday: 'long', month: 'long', year: 'numeric' }) : '',
    weekday: isValidDate(dateStr) ? WEEKDAY_NAMES[weekdayForDate(dateStr)] : '',
    closed: false,
    available: false,
    reason: null,
    message: '',
    slots: [],
    slotCount: 0,
    ...overrides
  };
}

/**
 * Pure slot calculation. `bookings` are rows with start_min/end_min/status and
 * `blocked` rows with start_min/end_min. All boundaries are minutes from midnight IST.
 */
function computeDayAvailability({
  dateStr,
  service,
  bookings = [],
  blocked = [],
  now = new Date(),
  hours = BUSINESS_HOURS,
  minLeadHours = MIN_LEAD_HOURS,
  maxAdvanceDays = MAX_ADVANCE_DAYS,
  slotStepMin = SLOT_STEP_MIN
}) {
  if (!isValidDate(dateStr) || !service || !Number.isFinite(Number(service.duration_min))) {
    return buildDayResult(dateStr, {
      closed: true,
      reason: 'invalid',
      message: 'Please choose a valid date.'
    });
  }

  const today = todayInIst(now);
  const offset = daysBetween(today, dateStr);

  if (offset < 0) {
    return buildDayResult(dateStr, {
      closed: true,
      reason: 'past',
      message: 'This date has already passed.'
    });
  }

  if (offset > maxAdvanceDays) {
    return buildDayResult(dateStr, {
      closed: true,
      reason: 'beyond-horizon',
      message: `Online booking is open up to ${maxAdvanceDays} days ahead.`
    });
  }

  const weekday = weekdayForDate(dateStr);
  const dayHours = hours[weekday];

  if (!dayHours) {
    return buildDayResult(dateStr, {
      closed: true,
      reason: 'closed',
      message: 'The studio is closed on this day.'
    });
  }

  const duration = Number(service.duration_min);
  const earliestStart = new Date(now.getTime() + minLeadHours * 3600000);
  const activeBookings = bookings.filter((booking) => isActiveBooking(booking, now));
  const activeBlocks = blocked.filter(isActiveBlock);
  const slots = [];

  for (
    let startMin = dayHours.open;
    startMin + duration <= dayHours.close;
    startMin += slotStepMin
  ) {
    if (istTimestamp(dateStr, startMin) < earliestStart) continue;

    const endMin = startMin + duration;
    const clashesWithBooking = activeBookings.some((booking) =>
      intervalsOverlap(startMin, endMin, Number(booking.start_min), Number(booking.end_min))
    );
    if (clashesWithBooking) continue;

    const clashesWithBlock = activeBlocks.some((block) =>
      intervalsOverlap(startMin, endMin, Number(block.start_min), Number(block.end_min))
    );
    if (clashesWithBlock) continue;

    slots.push({
      startMin,
      endMin,
      start: minutesToTime(startMin),
      end: minutesToTime(endMin),
      startLabel: minutesToLabel(startMin),
      endLabel: minutesToLabel(endMin),
      durationMin: duration
    });
  }

  const result = buildDayResult(dateStr);
  result.slots = slots;
  result.slotCount = slots.length;
  result.available = slots.length > 0;
  if (!slots.length) {
    result.reason = 'full';
    result.message =
      offset === 0
        ? `No times remain today. Online bookings need at least ${minLeadHours} hours' notice.`
        : 'Fully booked for this date. Please choose another day.';
  }

  return result;
}

function summariseMonthDay(day) {
  return {
    date: day.date,
    label: day.label,
    weekday: day.weekday,
    available: day.available,
    slotCount: day.slotCount,
    closed: day.closed,
    reason: day.reason,
    message: day.message
  };
}

/**
 * Finds the next open appointment within the booking horizon. Bookings and
 * blocks passed in must cover the full look-ahead range.
 */
function findNextAvailability({
  service,
  bookings = [],
  blocked = [],
  now = new Date(),
  hours = BUSINESS_HOURS,
  minLeadHours = MIN_LEAD_HOURS,
  maxAdvanceDays = MAX_ADVANCE_DAYS,
  slotStepMin = SLOT_STEP_MIN
}) {
  let dateStr = todayInIst(now);
  for (let offset = 0; offset <= maxAdvanceDays; offset += 1) {
    const day = computeDayAvailability({
      dateStr,
      service,
      bookings: bookings.filter((item) => !item.booking_date || item.booking_date === dateStr),
      blocked: blocked.filter((item) => !item.block_date || item.block_date === dateStr),
      now,
      hours,
      minLeadHours,
      maxAdvanceDays,
      slotStepMin
    });
    if (day.available) {
      return {
        date: dateStr,
        slot: day.slots[0],
        dayLabel: formatDateLong(dateStr, { weekday: 'short', month: 'short' }),
        fullLabel: formatDateLong(dateStr)
      };
    }
    dateStr = addDays(dateStr, 1);
  }
  return null;
}

module.exports = {
  computeDayAvailability,
  summariseMonthDay,
  findNextAvailability,
  intervalsOverlap,
  isActiveBooking,
  WEEKDAY_NAMES
};
