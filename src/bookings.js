'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { db, transaction } = require('./db');
const {
  computeDayAvailability,
  summariseMonthDay,
  findNextAvailability
} = require('./availability');
const {
  depositFor,
  getServiceRowBySlug,
  serializeService
} = require('./services');
const {
  isValidDate,
  daysBetween,
  todayInIst,
  addDays,
  monthRange,
  weekdayForDate,
  minutesToLabel,
  formatDateLong,
  formatDateCompact,
  nowIso
} = require('./time');
const {
  ApiError,
  SlotUnavailableError,
  HoldExpiredError,
  PaymentWindowClosedError
} = require('./errors');

const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const stmts = {
  byReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
  activeBookingsForDate: db.prepare(`
    SELECT booking_date, start_min, end_min, status, hold_expires_at
    FROM bookings
    WHERE booking_date = ?
      AND (status = 'confirmed' OR (status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at > ?))
  `),
  activeBookingsForRange: db.prepare(`
    SELECT booking_date, start_min, end_min, status, hold_expires_at
    FROM bookings
    WHERE booking_date BETWEEN ? AND ?
      AND (status = 'confirmed' OR (status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at > ?))
    ORDER BY booking_date, start_min
  `),
  blockedForDate: db.prepare(
    'SELECT block_date, start_min, end_min, reason FROM blocked_times WHERE block_date = ?'
  ),
  blockedForRange: db.prepare(
    'SELECT block_date, start_min, end_min, reason FROM blocked_times WHERE block_date BETWEEN ? AND ? ORDER BY block_date, start_min'
  ),
  expireHolds: db.prepare(`
    UPDATE bookings
    SET status = 'expired', updated_at = ?
    WHERE status = 'pending'
      AND hold_expires_at IS NOT NULL
      AND hold_expires_at <= ?
  `),
  markExpired: db.prepare(
    "UPDATE bookings SET status = 'expired', updated_at = ? WHERE reference = ? AND status = 'pending'"
  ),
  markNeedsReview: db.prepare(`
    UPDATE bookings
    SET status = 'needs_review', payment_mode = ?, payment_method = ?, razorpay_payment_id = ?, updated_at = ?
    WHERE reference = ?
  `),
  confirm: db.prepare(`
    UPDATE bookings
    SET status = 'confirmed', payment_mode = ?, payment_method = ?, razorpay_payment_id = ?, updated_at = ?
    WHERE reference = ?
  `),
  attachOrder: db.prepare(
    'UPDATE bookings SET razorpay_order_id = ?, updated_at = ? WHERE reference = ?'
  ),
  insertBooking: db.prepare(`
    INSERT INTO bookings (
      reference, service_id, service_name, service_price, duration_min,
      booking_date, start_min, end_min,
      customer_name, customer_email, customer_phone, location_type, address, notes,
      total_amount, deposit_amount, balance_amount, payment_mode, status,
      hold_expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
  `),
  conflict: db.prepare(`
    SELECT reference, booking_date, start_min, end_min
    FROM bookings
    WHERE booking_date = ?
      AND reference <> ?
      AND (status = 'confirmed' OR (status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at > ?))
      AND start_min < ?
      AND end_min > ?
    LIMIT 1
  `)
};

function expireStaleHolds(now = new Date()) {
  const stamp = now.toISOString();
  const result = stmts.expireHolds.run(stamp, stamp);
  return Number(result.changes || 0);
}

function generateReference() {
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    code += REFERENCE_ALPHABET[crypto.randomInt(REFERENCE_ALPHABET.length)];
  }
  return `NA-${code}`;
}

function makeUniqueReference() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const reference = generateReference();
    if (!stmts.byReference.get(reference)) return reference;
  }
  throw new ApiError(500, 'Could not create a booking reference. Please try again.', 'REFERENCE_FAILED');
}

function activeBookingsForDate(dateStr, now = new Date()) {
  return stmts.activeBookingsForDate.all(dateStr, now.toISOString());
}

function blockedForDate(dateStr) {
  return stmts.blockedForDate.all(dateStr);
}

function getServiceForAvailability(serviceSlug) {
  const service = getServiceRowBySlug(serviceSlug);
  if (!service || !service.active) {
    throw new ApiError(404, 'That service is not available for booking.', 'SERVICE_NOT_FOUND');
  }
  return service;
}

function getDayAvailabilityForService(serviceSlug, dateStr, now = new Date()) {
  if (!isValidDate(dateStr)) {
    throw new ApiError(400, 'Please choose a valid appointment date.', 'INVALID_DATE');
  }
  const serviceRow = getServiceForAvailability(serviceSlug);
  expireStaleHolds(now);
  const day = computeDayAvailability({
    dateStr,
    service: serviceRow,
    bookings: activeBookingsForDate(dateStr, now),
    blocked: blockedForDate(dateStr),
    now
  });
  return {
    ...day,
    service: serializeService(serviceRow),
    timeZone: config.TIMEZONE
  };
}

function getMonthAvailabilityForService(serviceSlug, year, month, now = new Date()) {
  const range = monthRange(year, month);
  if (!range) throw new ApiError(400, 'Invalid month requested.', 'INVALID_MONTH');
  const serviceRow = getServiceForAvailability(serviceSlug);
  expireStaleHolds(now);

  const bookings = stmts.activeBookingsForRange.all(range.first, range.last, now.toISOString());
  const blocked = stmts.blockedForRange.all(range.first, range.last);
  const bookingsByDate = new Map();
  const blockedByDate = new Map();

  for (const booking of bookings) {
    if (!bookingsByDate.has(booking.booking_date)) bookingsByDate.set(booking.booking_date, []);
    bookingsByDate.get(booking.booking_date).push(booking);
  }
  for (const block of blocked) {
    const date = block.block_date;
    if (!blockedByDate.has(date)) blockedByDate.set(date, []);
    blockedByDate.get(date).push(block);
  }

  const days = [];
  let cursor = range.first;
  for (let index = 0; index < range.daysInMonth; index += 1) {
    const day = computeDayAvailability({
      dateStr: cursor,
      service: serviceRow,
      bookings: bookingsByDate.get(cursor) || [],
      blocked: blockedByDate.get(cursor) || [],
      now
    });
    days.push(summariseMonthDay(day));
    cursor = addDays(cursor, 1);
  }

  return {
    year,
    month,
    timeZone: config.TIMEZONE,
    today: todayInIst(now),
    firstWeekday: weekdayForDate(range.first),
    service: serializeService(serviceRow),
    days
  };
}

function getNextAvailabilityForService(serviceSlug, now = new Date()) {
  const serviceRow = getServiceForAvailability(serviceSlug);
  expireStaleHolds(now);
  const startDate = todayInIst(now);
  const endDate = addDays(startDate, config.MAX_ADVANCE_DAYS);
  const bookings = stmts.activeBookingsForRange.all(startDate, endDate, now.toISOString());
  const blocked = stmts.blockedForRange.all(startDate, endDate);
  const next = findNextAvailability({
    service: serviceRow,
    bookings,
    blocked,
    now
  });
  if (!next) return null;
  return {
    ...next,
    timeZone: config.TIMEZONE,
    service: serializeService(serviceRow)
  };
}

function checkSlotAvailability(serviceSlug, dateStr, startMin, now = new Date()) {
  const day = getDayAvailabilityForService(serviceSlug, dateStr, now);
  const slot = day.slots.find((item) => item.startMin === Number(startMin)) || null;
  return {
    available: Boolean(slot),
    date: day.date,
    dateLabel: day.label,
    dateLabelCompact: formatDateCompact(day.date),
    dayClosed: day.closed,
    message: slot
      ? `That time is available on ${formatDateLong(day.date, { weekday: 'short' })}.`
      : day.message || 'That time is no longer available.',
    slot,
    service: day.service,
    timeZone: config.TIMEZONE
  };
}

function createBooking({ serviceSlug, dateStr, startMin, customer, now = new Date() }) {
  expireStaleHolds(now);

  return transaction(() => {
    const service = getServiceForAvailability(serviceSlug);
    const day = computeDayAvailability({
      dateStr,
      service,
      bookings: activeBookingsForDate(dateStr, now),
      blocked: blockedForDate(dateStr),
      now
    });
    const slot = day.slots.find((item) => item.startMin === Number(startMin));
    if (!slot) throw new SlotUnavailableError(day.message || undefined);

    const price = Number(service.price_inr);
    const deposit = depositFor(price, Number(service.deposit_percent));
    const reference = makeUniqueReference();
    const stamp = nowIso(now);
    const holdExpiresAt = new Date(now.getTime() + config.HOLD_MINUTES * 60000).toISOString();

    stmts.insertBooking.run(
      reference,
      service.id,
      service.name,
      price,
      Number(service.duration_min),
      dateStr,
      slot.startMin,
      slot.endMin,
      customer.name,
      customer.email,
      customer.phone,
      customer.locationType,
      customer.locationType === 'on-location' ? customer.address || '' : '',
      customer.notes || '',
      price,
      deposit,
      price - deposit,
      config.PAYMENT_MODE,
      holdExpiresAt,
      stamp,
      stamp
    );

    return stmts.byReference.get(reference);
  });
}

function attachRazorpayOrder(reference, orderId, now = new Date()) {
  stmts.attachOrder.run(orderId, nowIso(now), reference);
  return findBookingByReference(reference);
}

function findBookingByReference(reference) {
  if (!reference) return null;
  return stmts.byReference.get(reference) || null;
}

function findConflictForBooking(booking, now = new Date()) {
  return (
    stmts.conflict.get(
      booking.booking_date,
      booking.reference,
      now.toISOString(),
      booking.end_min,
      booking.start_min
    ) || null
  );
}

/**
 * Confirms a booking after payment. Sandbox payments require a live hold.
 * Verified Razorpay payments are honoured after hold expiry when the slot is
 * still open; otherwise the booking is flagged for manual review.
 */
function confirmBooking(
  reference,
  { paymentMode, paymentId = '', method = '', allowExpired = false, now = new Date() } = {}
) {
  return transaction(() => {
    const booking = stmts.byReference.get(reference);
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    if (booking.status === 'confirmed' || booking.status === 'completed') return booking;
    if (booking.status === 'cancelled' || booking.status === 'needs_review') {
      throw new PaymentWindowClosedError();
    }

    const expired =
      booking.status === 'expired' ||
      (booking.status === 'pending' &&
        booking.hold_expires_at &&
        new Date(booking.hold_expires_at).getTime() <= now.getTime());

    if (expired && !allowExpired) {
      if (booking.status === 'pending') stmts.markExpired.run(nowIso(now), reference);
      throw new HoldExpiredError();
    }

    if (expired && allowExpired) {
      const conflict = findConflictForBooking(booking, now);
      if (conflict) {
        stmts.markNeedsReview.run(paymentMode, method, paymentId, nowIso(now), reference);
        return stmts.byReference.get(reference);
      }
    }

    stmts.confirm.run(paymentMode, method, paymentId, nowIso(now), reference);
    return stmts.byReference.get(reference);
  });
}

function cancelBooking(reference, now = new Date()) {
  db.prepare(
    "UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE reference = ? AND status = 'pending'"
  ).run(nowIso(now), reference);
  return findBookingByReference(reference);
}

function setBookingStatus(reference, status, now = new Date()) {
  if (!STATUS_LABELS[status]) {
    throw new ApiError(400, 'Unknown booking status.', 'INVALID_STATUS');
  }
  const booking = findBookingByReference(reference);
  if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
  db.prepare('UPDATE bookings SET status = ?, updated_at = ? WHERE reference = ?').run(
    status,
    nowIso(now),
    reference
  );
  return findBookingByReference(reference);
}

function maskEmail(email) {
  const value = String(email || '');
  const at = value.indexOf('@');
  if (at < 1) return '•••';
  return `${value.slice(0, 1)}•••${value.slice(at)}`;
}

function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  return `•••• ••${digits.slice(-4)}`;
}

const STATUS_LABELS = {
  pending: 'Awaiting payment',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  expired: 'Expired',
  needs_review: 'Needs review'
};

function serializeBooking(row, { admin = false } = {}) {
  if (!row) return null;
  const balance = Number(row.balance_amount);
  const booking = {
    reference: row.reference,
    serviceId: row.service_id,
    serviceName: row.service_name,
    durationMin: Number(row.duration_min),
    date: row.booking_date,
    dateLabel: formatDateLong(row.booking_date),
    dateLabelCompact: formatDateCompact(row.booking_date),
    startMin: Number(row.start_min),
    endMin: Number(row.end_min),
    startLabel: minutesToLabel(Number(row.start_min)),
    endLabel: minutesToLabel(Number(row.end_min)),
    timeLabel: `${minutesToLabel(Number(row.start_min))} – ${minutesToLabel(Number(row.end_min))}`,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] || row.status,
    paymentMode: row.payment_mode,
    createdAt: row.created_at,
    holdExpiresAt: row.hold_expires_at,
    totals: {
      total: Number(row.total_amount),
      deposit: Number(row.deposit_amount),
      balance,
      currency: config.CURRENCY
    },
    locationType: row.location_type,
    notes: admin ? row.notes : ''
  };
  if (admin) {
    booking.customer = {
      name: row.customer_name,
      email: row.customer_email,
      phone: row.customer_phone,
      address: row.address
    };
    booking.address = row.address;
    booking.paymentMethod = row.payment_method;
    booking.updatedAt = row.updated_at;
    booking.razorpayOrderId = row.razorpay_order_id;
    booking.razorpayPaymentId = row.razorpay_payment_id;
  } else {
    booking.customer = {
      name: row.customer_name,
      email: maskEmail(row.customer_email),
      phone: maskPhone(row.customer_phone)
    };
    booking.hasOnLocationAddress = Boolean(row.address);
  }
  return booking;
}

function getBookingPaymentView(row) {
  if (!row) return null;
  if (config.PAYMENT_MODE === 'sandbox') {
    return {
      mode: 'sandbox',
      holdMinutes: config.HOLD_MINUTES,
      upiId: config.SANDBOX_UPI_ID,
      qrUrl: `/api/payments/sandbox/qr?reference=${encodeURIComponent(row.reference)}`
    };
  }
  return {
    mode: 'razorpay',
    holdMinutes: config.HOLD_MINUTES,
    keyId: config.RAZORPAY_KEY_ID,
    currency: config.CURRENCY,
    razorpayOrderId: row.razorpay_order_id || null
  };
}

function listBlockedTimes(startDate, endDate) {
  return db
    .prepare('SELECT * FROM blocked_times WHERE block_date BETWEEN ? AND ? ORDER BY block_date, start_min')
    .all(startDate, endDate);
}

function getBookingsForAdmin({ status = '', from = '', to = '', query = '' } = {}) {
  const clauses = [];
  const params = [];
  if (status && STATUS_LABELS[status]) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (isValidDate(from)) {
    clauses.push('booking_date >= ?');
    params.push(from);
  }
  if (isValidDate(to)) {
    clauses.push('booking_date <= ?');
    params.push(to);
  }
  if (query) {
    clauses.push(
      '(reference LIKE ? OR customer_name LIKE ? OR customer_email LIKE ? OR customer_phone LIKE ?)'
    );
    const like = `%${String(query).trim()}%`;
    params.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT * FROM bookings ${where} ORDER BY booking_date DESC, start_min DESC LIMIT 500`
    )
    .all(...params);
  return rows;
}

module.exports = {
  expireStaleHolds,
  getDayAvailabilityForService,
  getMonthAvailabilityForService,
  getNextAvailabilityForService,
  checkSlotAvailability,
  createBooking,
  attachRazorpayOrder,
  findBookingByReference,
  confirmBooking,
  cancelBooking,
  setBookingStatus,
  serializeBooking,
  getBookingPaymentView,
  listBlockedTimes,
  getBookingsForAdmin,
  generateReference,
  STATUS_LABELS
};
