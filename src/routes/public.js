'use strict';

const crypto = require('node:crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { db } = require('../db');
const {
  listServices,
  getServiceBySlug
} = require('../services');
const {
  getDayAvailabilityForService,
  getMonthAvailabilityForService,
  getNextAvailabilityForService,
  checkSlotAvailability,
  createBooking,
  attachRazorpayOrder,
  findBookingByReference,
  confirmBooking,
  cancelBooking,
  serializeBooking,
  getBookingPaymentView,
  expireStaleHolds
} = require('../bookings');
const {
  createPaymentOrder,
  verifyCheckoutSignature,
  createSandboxUpiQr,
  isRazorpayMode
} = require('../payments');
const { ApiError } = require('../errors');
const { asyncHandler, parse } = require('./helpers');
const {
  bookingBody,
  availabilityQuery,
  serviceQuery,
  dayQuery,
  monthQuery,
  contactBody,
  sandboxPaymentBody,
  razorpayVerifyBody,
  razorpayOrderBody
} = require('../validation');
const { todayInIst } = require('../time');

const router = express.Router();

const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many booking attempts. Please wait a little while or contact the studio.'
    }
  }
});

const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many messages sent. Please try again later or call the studio.'
    }
  }
});

router.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'niba-artistry',
    time: new Date().toISOString()
  });
});

router.get('/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    paymentMode: config.PAYMENT_MODE,
    razorpayKeyId: isRazorpayMode() ? config.RAZORPAY_KEY_ID : null,
    holdMinutes: config.HOLD_MINUTES,
    minLeadHours: config.MIN_LEAD_HOURS,
    maxAdvanceDays: config.MAX_ADVANCE_DAYS,
    timeZone: config.TIMEZONE,
    currency: config.CURRENCY,
    slotStepMin: config.SLOT_STEP_MIN,
    today: todayInIst(),
    serverTime: new Date().toISOString(),
    sandbox: config.PAYMENT_MODE === 'sandbox'
  });
});

router.get('/services', (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ services: listServices() });
});

router.get('/services/:slug', (req, res) => {
  const service = getServiceBySlug(String(req.params.slug || ''));
  if (!service) {
    throw new ApiError(404, 'Service not found.', 'SERVICE_NOT_FOUND');
  }
  res.json({ service });
});

router.get(
  '/availability/month',
  asyncHandler(async (req, res) => {
    const data = parse(monthQuery, req.query);
    const availability = getMonthAvailabilityForService(
      data.service,
      data.year,
      data.month
    );
    res.set('Cache-Control', 'no-store');
    res.json(availability);
  })
);

router.get(
  '/availability/day',
  asyncHandler(async (req, res) => {
    const data = parse(dayQuery, req.query);
    const availability = getDayAvailabilityForService(data.service, data.date);
    res.set('Cache-Control', 'no-store');
    res.json(availability);
  })
);

router.get(
  '/availability/next',
  asyncHandler(async (req, res) => {
    const data = parse(serviceQuery, req.query);
    const next = getNextAvailabilityForService(data.service);
    res.set('Cache-Control', 'no-store');
    res.json({ next, timeZone: config.TIMEZONE });
  })
);

router.post(
  '/availability/check',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    const data = parse(availabilityQuery, req.body);
    const result = checkSlotAvailability(data.service, data.date, data.startMin);
    res.set('Cache-Control', 'no-store');
    res.json(result);
  })
);

router.post(
  '/bookings',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    const data = parse(bookingBody, req.body);
    let booking = createBooking({
      serviceSlug: data.serviceSlug,
      dateStr: data.date,
      startMin: data.startMin,
      customer: data.customer
    });

    if (isRazorpayMode()) {
      try {
        const order = await createPaymentOrder({
          amountInr: booking.deposit_amount,
          receipt: booking.reference,
          notes: {
            reference: booking.reference,
            service: booking.service_name,
            appointment: `${booking.booking_date} ${booking.start_min}`
          }
        });
        booking = attachRazorpayOrder(booking.reference, order.id);
      } catch (error) {
        cancelBooking(booking.reference);
        console.error('[payments] Could not create Razorpay order:', error.message);
        throw new ApiError(
          502,
          'Secure payment could not be started, so your slot was released. Please try again.',
          'PAYMENT_INIT_FAILED'
        );
      }
    }

    res.status(201).json({
      booking: serializeBooking(booking),
      payment: getBookingPaymentView(booking),
      message: `Your slot is held for ${config.HOLD_MINUTES} minutes. Complete the deposit to confirm your appointment.`
    });
  })
);

router.get(
  '/bookings/:reference',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    expireStaleHolds();
    const reference = String(req.params.reference || '').toUpperCase();
    if (!/^NA-[A-Z0-9]{4,12}$/.test(reference)) {
      throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    }
    const booking = findBookingByReference(reference);
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    res.set('Cache-Control', 'no-store');
    res.json({
      booking: serializeBooking(booking),
      payment: getBookingPaymentView(booking)
    });
  })
);

router.post(
  '/payments/sandbox/confirm',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    if (config.PAYMENT_MODE !== 'sandbox') {
      throw new ApiError(404, 'Not available.', 'NOT_FOUND');
    }
    const data = parse(sandboxPaymentBody, req.body);
    const booking = findBookingByReference(data.reference.toUpperCase());
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    const paymentId = `sbx_${crypto.randomBytes(8).toString('hex')}`;
    const confirmed = confirmBooking(booking.reference, {
      paymentMode: 'sandbox',
      paymentId,
      method: data.method,
      allowExpired: false
    });
    res.json({
      booking: serializeBooking(confirmed),
      sandbox: true,
      message:
        'Sandbox payment recorded. This was a demonstration — no money was collected. Your booking is confirmed.'
    });
  })
);

router.get(
  '/payments/sandbox/qr',
  asyncHandler(async (req, res) => {
    if (config.PAYMENT_MODE !== 'sandbox') {
      throw new ApiError(404, 'Not available.', 'NOT_FOUND');
    }
    const reference = String(req.query.reference || '').toUpperCase();
    if (!/^NA-[A-Z0-9]{4,12}$/.test(reference)) {
      throw new ApiError(400, 'Invalid booking reference.', 'INVALID_REFERENCE');
    }
    const booking = findBookingByReference(reference);
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    if (booking.status !== 'pending') {
      throw new ApiError(409, 'This booking is not awaiting payment.', 'NOT_PENDING');
    }
    const svg = await createSandboxUpiQr({
      amountInr: booking.deposit_amount,
      reference: booking.reference
    });
    res.set('Cache-Control', 'no-store');
    res.type('image/svg+xml').send(svg);
  })
);

router.post(
  '/payments/razorpay/order',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    if (!isRazorpayMode()) {
      throw new ApiError(404, 'Not available.', 'NOT_FOUND');
    }
    const data = parse(razorpayOrderBody, req.body);
    expireStaleHolds();
    const booking = findBookingByReference(data.reference.toUpperCase());
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    if (booking.status !== 'pending') {
      throw new ApiError(409, 'This booking is not awaiting payment.', 'NOT_PENDING');
    }
    if (!booking.hold_expires_at || new Date(booking.hold_expires_at) <= new Date()) {
      throw new ApiError(409, 'Your payment window has expired. Please choose a time again.', 'HOLD_EXPIRED');
    }
    if (!booking.razorpay_order_id) {
      const order = await createPaymentOrder({
        amountInr: booking.deposit_amount,
        receipt: booking.reference,
        notes: {
          reference: booking.reference,
          service: booking.service_name,
          appointment: `${booking.booking_date} ${booking.start_min}`
        }
      });
      const updated = attachRazorpayOrder(booking.reference, order.id);
      return res.json({ payment: getBookingPaymentView(updated) });
    }
    return res.json({ payment: getBookingPaymentView(booking) });
  })
);

router.post(
  '/payments/razorpay/verify',
  bookingLimiter,
  asyncHandler(async (req, res) => {
    if (!isRazorpayMode()) {
      throw new ApiError(404, 'Not available.', 'NOT_FOUND');
    }
    const data = parse(razorpayVerifyBody, req.body);
    const booking = findBookingByReference(data.reference.toUpperCase());
    if (!booking) throw new ApiError(404, 'Booking not found.', 'BOOKING_NOT_FOUND');
    if (booking.razorpay_order_id && booking.razorpay_order_id !== data.razorpay_order_id) {
      throw new ApiError(400, 'Payment order does not match this booking.', 'ORDER_MISMATCH');
    }
    const valid = verifyCheckoutSignature({
      orderId: data.razorpay_order_id,
      paymentId: data.razorpay_payment_id,
      signature: data.razorpay_signature
    });
    if (!valid) {
      throw new ApiError(400, 'Payment signature could not be verified.', 'INVALID_SIGNATURE');
    }
    const confirmed = confirmBooking(booking.reference, {
      paymentMode: 'razorpay',
      paymentId: data.razorpay_payment_id,
      method: 'razorpay',
      allowExpired: true
    });
    const needsReview = confirmed.status === 'needs_review';
    res.json({
      booking: serializeBooking(confirmed),
      needsReview,
      message: needsReview
        ? 'Your payment was received, but the slot needs a quick check. The studio will contact you shortly.'
        : 'Payment verified. Your appointment is confirmed.'
    });
  })
);

router.post(
  '/contact',
  contactLimiter,
  asyncHandler(async (req, res) => {
    const data = parse(contactBody, req.body);
    const info = db
      .prepare(
        'INSERT INTO messages (name, email, phone, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        data.name,
        data.email,
        data.phone || '',
        data.subject || 'General enquiry',
        data.message,
        new Date().toISOString()
      );
    res.status(201).json({
      id: Number(info.lastInsertRowid),
      message: 'Thank you for writing to us. We will get back to you within one business day.'
    });
  })
);

module.exports = router;
