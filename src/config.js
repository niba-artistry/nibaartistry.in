'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const env = process.env;
const NODE_ENV = env.NODE_ENV || 'development';
const isProduction = NODE_ENV === 'production';

const RAZORPAY_KEY_ID = (env.RAZORPAY_KEY_ID || '').trim();
const RAZORPAY_KEY_SECRET = (env.RAZORPAY_KEY_SECRET || '').trim();
const keysPresent = Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET);

let PAYMENT_MODE = (env.PAYMENT_MODE || '').trim().toLowerCase();
if (!PAYMENT_MODE) PAYMENT_MODE = keysPresent ? 'razorpay' : 'sandbox';
if (!['sandbox', 'razorpay'].includes(PAYMENT_MODE)) {
  throw new Error('PAYMENT_MODE must be either "sandbox" or "razorpay".');
}
if (PAYMENT_MODE === 'razorpay' && !keysPresent) {
  throw new Error('PAYMENT_MODE=razorpay requires RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
}
if (isProduction && PAYMENT_MODE === 'sandbox' && env.ALLOW_SANDBOX !== '1') {
  throw new Error(
    'Refusing to start in sandbox payment mode in production. ' +
      'Set ALLOW_SANDBOX=1 only for a deliberate demo deployment, or configure Razorpay keys.'
  );
}

const SESSION_SECRET =
  env.SESSION_SECRET || 'insecure-development-secret-change-me-before-deploying';
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || 'NibaStudio!2026';
if (isProduction) {
  if (SESSION_SECRET.length < 32 || SESSION_SECRET.includes('insecure')) {
    throw new Error('Set a strong SESSION_SECRET (32+ random characters) before running in production.');
  }
  if (ADMIN_PASSWORD === 'NibaStudio!2026' || ADMIN_PASSWORD.length < 10) {
    throw new Error('Set a strong ADMIN_PASSWORD before running in production.');
  }
}

const BUSINESS_HOURS = {
  // Minutes from midnight, Asia/Kolkata. Sunday (0) is closed.
  0: null,
  1: { open: 9 * 60, close: 19 * 60 },
  2: { open: 9 * 60, close: 19 * 60 },
  3: { open: 9 * 60, close: 19 * 60 },
  4: { open: 9 * 60, close: 19 * 60 },
  5: { open: 9 * 60, close: 19 * 60 },
  6: { open: 9 * 60, close: 19 * 60 }
};

const config = {
  NODE_ENV,
  isProduction,
  PORT: Number(env.PORT) || 3000,
  DATA_DIR: path.resolve(__dirname, '..', env.DATA_DIR || 'data'),
  DB_PATH: path.resolve(__dirname, '..', env.DATA_DIR || 'data', 'niba.db'),
  SESSION_SECRET,
  ADMIN_PASSWORD,
  PAYMENT_MODE,
  RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: (env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  SANDBOX_UPI_ID: env.SANDBOX_UPI_ID || 'nibaartistry@demo',
  HOLD_MINUTES: Math.max(5, Math.min(60, Number(env.HOLD_MINUTES) || 15)),
  MIN_LEAD_HOURS: Math.max(0, Number(env.MIN_LEAD_HOURS) || 24),
  MAX_ADVANCE_DAYS: Math.max(7, Math.min(365, Number(env.MAX_ADVANCE_DAYS) || 180)),
  SLOT_STEP_MIN: 30,
  TIMEZONE: 'Asia/Kolkata',
  BUSINESS_HOURS,
  CURRENCY: 'INR',
  business: {
    name: 'Niba Artistry',
    tagline: 'Makeup & hair artistry for life’s most beautiful moments.',
    phoneDisplay: '+91 98404 80868',
    phoneE164: '+919840480868',
    whatsappE164: '919840480868',
    email: 'nithipriya2210@gmail.com',
    instagram: '@niba.artistry',
    instagramUrl: 'https://instagram.com/',
    address: 'Studio 12, Pallikaranai, Chennai 600100',
    city: 'Chennai',
    mapUrl:
      'https://www.google.com/maps/search/?api=1&query=Pallikaranai+Chennai+makeup+studio',
    hoursLabel: 'Mon – Sat · 9:00 AM – 7:00 PM',
    sundayLabel: 'Sunday · By appointment only'
  }
};

module.exports = config;
