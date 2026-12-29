'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { db } = require('../db');
const { getServiceRowById, serializeService } = require('../services');
const {
  getBookingsForAdmin,
  findBookingByReference,
  serializeBooking,
  setBookingStatus,
  listBlockedTimes,
  expireStaleHolds
} = require('../bookings');
const { ApiError } = require('../errors');
const {
  passwordMatches,
  createAdminToken,
  setAdminCookie,
  clearAdminCookie,
  requireAdmin,
  requireAdminCsrf,
  getAdminFromRequest
} = require('../auth');
const { asyncHandler, parse } = require('./helpers');
const {
  loginBody,
  adminStatusBody,
  blockedTimeBody,
  serviceUpdateBody
} = require('../validation');
const {
  todayInIst,
  addDays,
  isValidDate,
  dateToUtcMs,
  timeToMinutes,
  minutesToLabel,
  formatDateLong
} = require('../time');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many sign-in attempts. Please try again in a few minutes.'
    }
  }
});

router.post(
  '/login',
  loginLimiter,
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const data = parse(loginBody, req.body);
    if (!passwordMatches(data.password)) {
      throw new ApiError(401, 'That password is not correct.', 'INVALID_CREDENTIALS');
    }
    setAdminCookie(res, createAdminToken());
    res.json({ authenticated: true });
  })
);

router.post('/logout', requireAdminCsrf, (req, res) => {
  clearAdminCookie(res);
  res.json({ authenticated: false });
});

router.get('/me', (req, res) => {
  const session = getAdminFromRequest(req);
  if (!session) {
    return res.status(401).json({ authenticated: false });
  }
  return res.json({ authenticated: true });
});

router.use(requireAdmin);

router.get(
  '/overview',
  asyncHandler(async (req, res) => {
    expireStaleHolds();
    const today = todayInIst();
    const bookings = db.prepare('SELECT * FROM bookings').all();
    const active = bookings.filter((row) =>
      ['pending', 'confirmed', 'completed', 'needs_review'].includes(row.status)
    );
    const upcoming = active
      .filter(
        (row) =>
          ['pending', 'confirmed', 'needs_review'].includes(row.status) &&
          row.booking_date >= today
      )
      .sort((a, b) =>
        `${a.booking_date}${String(a.start_min).padStart(4, '0')}`.localeCompare(
          `${b.booking_date}${String(b.start_min).padStart(4, '0')}`
        )
      );
    const confirmed = bookings.filter((row) => row.status === 'confirmed');
    const deposits = confirmed.reduce((sum, row) => sum + Number(row.deposit_amount), 0);
    const needsReview = bookings.filter((row) => row.status === 'needs_review').length;
    const pending = bookings.filter(
      (row) =>
        row.status === 'pending' &&
        (!row.hold_expires_at || new Date(row.hold_expires_at) > new Date())
    ).length;

    res.json({
      stats: {
        today: confirmed.filter((row) => row.booking_date === today).length,
        upcoming: upcoming.length,
        pending,
        needsReview,
        depositsCollected: deposits
      },
      nextAppointments: upcoming.slice(0, 6).map((row) => serializeBooking(row, { admin: true })),
      serverDate: today
    });
  })
);

router.get('/bookings', (req, res) => {
  const rows = getBookingsForAdmin({
    status: String(req.query.status || ''),
    from: String(req.query.from || ''),
    to: String(req.query.to || ''),
    query: String(req.query.q || '')
  });
  res.json({ bookings: rows.map((row) => serializeBooking(row, { admin: true })) });
});

router.get('/bookings/:reference', (req, res) => {
  const booking = findBookingByReference(String(req.params.reference || '').toUpperCase());
  if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
  res.json({ booking: serializeBooking(booking, { admin: true }) });
});

router.patch(
  '/bookings/:reference',
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const { status } = parse(adminStatusBody, req.body);
    const updated = setBookingStatus(
      String(req.params.reference || '').toUpperCase(),
      status
    );
    res.json({ booking: serializeBooking(updated, { admin: true }) });
  })
);

router.get('/blocked', (req, res) => {
  const from = isValidDate(String(req.query.from || '')) ? String(req.query.from) : todayInIst();
  const to = isValidDate(String(req.query.to || ''))
    ? String(req.query.to)
    : addDays(todayInIst(), 120);
  const rows = listBlockedTimes(from, to).map((row) => ({
    id: row.id,
    date: row.block_date,
    dateLabel: formatDateLong(row.block_date),
    allDay: Number(row.start_min) === 0 && Number(row.end_min) === 1440,
    startMin: Number(row.start_min),
    endMin: Number(row.end_min),
    startLabel: minutesToLabel(Number(row.start_min)),
    endLabel: minutesToLabel(Number(row.end_min)),
    reason: row.reason
  }));
  res.json({ blocked: rows });
});

router.post(
  '/blocked',
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const data = parse(blockedTimeBody, req.body);
    if (dateToUtcMs(data.date) < dateToUtcMs(todayInIst())) {
      throw new ApiError(400, 'Choose today or a future date.', 'DATE_IN_PAST');
    }
    let startMin = 0;
    let endMin = 1440;
    if (!data.allDay) {
      startMin = timeToMinutes(data.startTime);
      endMin = timeToMinutes(data.endTime);
      if (startMin === null || endMin === null || endMin <= startMin) {
        throw new ApiError(400, 'The end time must be after the start time.', 'INVALID_TIME_RANGE');
      }
    }
    const info = db
      .prepare(
        'INSERT INTO blocked_times (block_date, start_min, end_min, reason, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(data.date, startMin, endMin, data.reason || '', new Date().toISOString());
    db.prepare('DELETE FROM blocked_times WHERE block_date < ?').run(
      addDays(todayInIst(), -1)
    );
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  })
);

router.delete(
  '/blocked/:id',
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new ApiError(400, 'Invalid block.', 'INVALID_ID');
    }
    db.prepare('DELETE FROM blocked_times WHERE id = ?').run(id);
    res.json({ deleted: true });
  })
);

router.get('/services', (req, res) => {
  const rows = db.prepare('SELECT * FROM services ORDER BY sort_order, id').all();
  res.json({ services: rows.map((row) => serializeService(row, { admin: true })) });
});

router.patch(
  '/services/:id',
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new ApiError(400, 'Invalid service.', 'INVALID_ID');
    }
    const data = parse(serviceUpdateBody, req.body);
    const row = getServiceRowById(id);
    if (!row) throw new ApiError(404, 'Service not found.', 'SERVICE_NOT_FOUND');
    db.prepare(
      'UPDATE services SET price_inr = ?, deposit_percent = ?, active = ?, updated_at = ? WHERE id = ?'
    ).run(
      data.price,
      data.depositPercent,
      typeof data.active === 'boolean' ? (data.active ? 1 : 0) : row.active,
      new Date().toISOString(),
      id
    );
    res.json({ service: serializeService(getServiceRowById(id), { admin: true }) });
  })
);

router.get('/messages', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM messages ORDER BY created_at DESC LIMIT 200')
    .all();
  res.json({ messages: rows });
});

router.patch(
  '/messages/:id/read',
  requireAdminCsrf,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new ApiError(400, 'Invalid message.', 'INVALID_ID');
    }
    db.prepare('UPDATE messages SET is_read = 1 WHERE id = ?').run(id);
    res.json({ read: true });
  })
);

function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

router.get('/export.csv', (req, res) => {
  const rows = getBookingsForAdmin({
    status: String(req.query.status || ''),
    from: String(req.query.from || ''),
    to: String(req.query.to || ''),
    query: String(req.query.q || '')
  });
  const header = [
    'Reference',
    'Status',
    'Service',
    'Date',
    'Start',
    'End',
    'Customer',
    'Phone',
    'Email',
    'Location',
    'Address',
    'Total INR',
    'Deposit INR',
    'Balance INR',
    'Payment mode',
    'Booked at'
  ];
  const lines = [header.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.reference,
        row.status,
        row.service_name,
        row.booking_date,
        minutesToLabel(Number(row.start_min)),
        minutesToLabel(Number(row.end_min)),
        row.customer_name,
        row.customer_phone,
        row.customer_email,
        row.location_type,
        row.address,
        row.total_amount,
        row.deposit_amount,
        row.balance_amount,
        row.payment_mode,
        row.created_at
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="niba-artistry-bookings-${todayInIst()}.csv"`
  );
  res.send('\uFEFF' + lines.join('\r\n'));
});

module.exports = router;
