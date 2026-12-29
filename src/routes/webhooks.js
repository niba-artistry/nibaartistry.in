'use strict';

const express = require('express');
const config = require('../config');
const { db } = require('../db');
const {
  confirmBooking,
  findBookingByReference,
  serializeBooking
} = require('../bookings');
const { verifyWebhookSignature, isRazorpayMode } = require('../payments');

const router = express.Router();

function recordEvent({ eventId, eventType, reference, payload }) {
  try {
    const info = db
      .prepare(
        'INSERT OR IGNORE INTO payment_events (provider, event_id, event_type, booking_reference, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        'razorpay',
        eventId,
        eventType,
        reference || null,
        payload,
        new Date().toISOString()
      );
    return Number(info.changes || 0) > 0;
  } catch (error) {
    console.error('[webhook] Could not record payment event:', error.message);
    return false;
  }
}

router.post('/razorpay', (req, res) => {
  if (!isRazorpayMode() || !config.RAZORPAY_WEBHOOK_SECRET) {
    return res.status(503).json({ status: 'unavailable' });
  }

  const rawBody = req.body;
  const signature = req.get('x-razorpay-signature');
  if (!Buffer.isBuffer(rawBody) || !verifyWebhookSignature({ rawBody, signature })) {
    return res.status(400).json({ status: 'invalid_signature' });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ status: 'invalid_payload' });
  }

  const eventType = String(event.event || 'unknown');
  const payment = event.payload?.payment?.entity || null;
  const order = event.payload?.order?.entity || null;
  const reference =
    payment?.notes?.reference ||
    order?.notes?.reference ||
    payment?.receipt ||
    order?.receipt ||
    null;
  const eventId =
    req.get('x-razorpay-event-id') ||
    (payment?.id ? `${eventType}:${payment.id}` : `${eventType}:${Date.now()}`);

  const isNew = recordEvent({
    eventId,
    eventType,
    reference,
    payload: rawBody.toString('utf8')
  });
  if (!isNew) return res.json({ status: 'ignored_duplicate' });

  if (eventType === 'payment.captured' && payment) {
    let booking = reference ? findBookingByReference(String(reference).toUpperCase()) : null;
    if (!booking && payment.order_id) {
      booking = db
        .prepare('SELECT * FROM bookings WHERE razorpay_order_id = ?')
        .get(payment.order_id);
    }
    if (!booking) {
      console.warn('[webhook] Payment captured for unknown booking', payment.id);
      return res.json({ status: 'ok_unknown_booking' });
    }
    const confirmed = confirmBooking(booking.reference, {
      paymentMode: 'razorpay',
      paymentId: payment.id,
      method: payment.method || 'razorpay',
      allowExpired: true
    });
    if (confirmed.status === 'needs_review') {
      console.warn('[webhook] Booking needs manual review:', confirmed.reference);
    }
    console.log('[webhook] Booking payment confirmed:', confirmed.reference);
  }

  if (eventType === 'payment.failed' && payment) {
    console.warn('[webhook] Payment failed for order', payment.order_id);
  }

  return res.json({ status: 'ok' });
});

module.exports = router;
