'use strict';

const crypto = require('node:crypto');
const QRCode = require('qrcode');
const Razorpay = require('razorpay');
const config = require('./config');

let razorpayClient = null;

function isRazorpayMode() {
  return config.PAYMENT_MODE === 'razorpay';
}

function razorpayConfigured() {
  return Boolean(config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET);
}

function getRazorpayClient() {
  if (!razorpayConfigured()) {
    throw new Error('Razorpay keys are not configured.');
  }
  if (!razorpayClient) {
    razorpayClient = new Razorpay({
      key_id: config.RAZORPAY_KEY_ID,
      key_secret: config.RAZORPAY_KEY_SECRET
    });
  }
  return razorpayClient;
}

async function createPaymentOrder({ amountInr, receipt, notes }) {
  const client = getRazorpayClient();
  const amount = Math.round(Number(amountInr) * 100);
  if (!Number.isInteger(amount) || amount < 100) {
    throw new Error('Payment amount must be at least ₹1.');
  }
  return client.orders.create({
    amount,
    currency: config.CURRENCY,
    receipt,
    notes,
    payment_capture: 1
  });
}

function safeEqualHex(expected, received) {
  if (typeof received !== 'string' || received.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(received, 'utf8'));
  } catch {
    return false;
  }
}

function verifyCheckoutSignature({ orderId, paymentId, signature, secret = config.RAZORPAY_KEY_SECRET }) {
  if (!orderId || !paymentId || !signature || !secret) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  return safeEqualHex(expected, signature);
}

function verifyWebhookSignature({ rawBody, signature, secret = config.RAZORPAY_WEBHOOK_SECRET }) {
  if (!rawBody || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}

async function createSandboxUpiQr({ amountInr, reference }) {
  const amount = Math.max(0, Number(amountInr) || 0).toFixed(2);
  const upiUri =
    'upi://pay?' +
    new URLSearchParams({
      pa: config.SANDBOX_UPI_ID,
      pn: 'Niba Artistry',
      am: amount,
      cu: 'INR',
      tn: `Demo booking ${reference}`
    }).toString();
  return QRCode.toString(upiUri, {
    type: 'svg',
    width: 260,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#2A1020', light: '#FFF9F4' }
  });
}

module.exports = {
  isRazorpayMode,
  razorpayConfigured,
  createPaymentOrder,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  createSandboxUpiQr
};
