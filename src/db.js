'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DB_PATH, DATA_DIR } = require('./config');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Signature',
    tagline TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    ideal_for TEXT NOT NULL DEFAULT '',
    service_includes TEXT NOT NULL DEFAULT '[]',
    duration_min INTEGER NOT NULL,
    price_inr INTEGER NOT NULL,
    deposit_percent INTEGER NOT NULL DEFAULT 30,
    image TEXT NOT NULL DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    service_id INTEGER NOT NULL,
    service_name TEXT NOT NULL,
    service_price INTEGER NOT NULL,
    duration_min INTEGER NOT NULL,
    booking_date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    location_type TEXT NOT NULL DEFAULT 'studio',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    total_amount INTEGER NOT NULL,
    deposit_amount INTEGER NOT NULL,
    balance_amount INTEGER NOT NULL,
    payment_mode TEXT NOT NULL DEFAULT 'sandbox',
    payment_method TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    hold_expires_at TEXT,
    razorpay_order_id TEXT,
    razorpay_payment_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (service_id) REFERENCES services(id)
  );

  CREATE INDEX IF NOT EXISTS idx_bookings_date_status
    ON bookings (booking_date, status);
  CREATE INDEX IF NOT EXISTS idx_bookings_order
    ON bookings (razorpay_order_id);

  CREATE TABLE IF NOT EXISTS blocked_times (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    block_date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_blocked_date
    ON blocked_times (block_date);

  CREATE TABLE IF NOT EXISTS payment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    booking_reference TEXT,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
`);

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors; the original error is more useful.
    }
    throw error;
  }
}

const SEED_SERVICES = [
  {
    slug: 'bridal-artistry',
    name: 'Bridal Artistry',
    category: 'The Bridal Edit',
    tagline: 'Your once-in-a-lifetime look, perfected.',
    description:
      'A calm, unhurried bridal morning with a flawless HD base, custom eye artistry and hair that holds from the first look to the final farewell.',
    ideal_for: 'Brides, weddings, receptions and wedding-week celebrations.',
    includes: [
      'Personal consultation and look planning',
      'HD airbrush base with a long-wear finish',
      'Custom eye look, lashes and colour correction',
      'Bridal hairstyling and dupatta / veil setting',
      'Pressed powder, lipstick and touch-up kit'
    ],
    duration_min: 240,
    price_inr: 18000,
    deposit_percent: 30,
    image: '/assets/service-bridal.jpg',
    featured: 1,
    sort_order: 1
  },
  {
    slug: 'engagement-reception',
    name: 'Engagement & Reception',
    category: 'Occasion Glam',
    tagline: 'Luminous, camera-ready glamour.',
    description:
      'Soft, luminous glamour designed for engagement portraits, reception evenings and milestone celebrations — polished in person and on camera.',
    ideal_for: 'Engagements, receptions, sangeet and family portraits.',
    includes: [
      'Skin preparation and long-wear base',
      'Soft glam or defined evening eye',
      'Lashes and customised lip colour',
      'Hair styling of your choice',
      'Quick touch-up guidance for the event'
    ],
    duration_min: 180,
    price_inr: 12000,
    deposit_percent: 30,
    image: '/assets/service-engagement.jpg',
    featured: 0,
    sort_order: 2
  },
  {
    slug: 'party-event-glam',
    name: 'Party & Event Glam',
    category: 'Occasion Glam',
    tagline: 'Effortless polish for every celebration.',
    description:
      'A polished, long-lasting look for cocktail evenings, birthdays, festive dinners and special events — tailored to your outfit and the occasion.',
    ideal_for: 'Parties, festive occasions, dinners and photo shoots.',
    includes: [
      'Complexion-perfecting base',
      'Occasion-appropriate eye look',
      'Optional lashes and gloss finish',
      'Hair styling or blow-out finish',
      'Long-wear setting for the evening'
    ],
    duration_min: 90,
    price_inr: 6000,
    deposit_percent: 30,
    image: '/assets/service-party.jpg',
    featured: 0,
    sort_order: 3
  },
  {
    slug: 'hair-styling-finish',
    name: 'Hair Styling & Finish',
    category: 'Hair Studio',
    tagline: 'Hair that moves beautifully, all day.',
    description:
      'A dedicated hair appointment for blow-outs, waves, sleek finishes, elegant updos and occasion styling — finished to last through the event.',
    ideal_for: 'Salon styling, events, shoots and pre-wedding portraits.',
    includes: [
      'Hair consultation and prep',
      'Blow-out, waves or sleek finish',
      'Updo and occasion styling',
      'Heat protection and finishing serum',
      'Setting spray for longevity'
    ],
    duration_min: 60,
    price_inr: 3500,
    deposit_percent: 30,
    image: '/assets/service-hair.jpg',
    featured: 0,
    sort_order: 4
  },
  {
    slug: 'bridal-trial',
    name: 'Bridal Trial Session',
    category: 'The Bridal Edit',
    tagline: 'See your wedding look before the big day.',
    description:
      'A full trial of your bridal makeup and hair, with time to refine the details together. The trial fee is credited towards your bridal booking.',
    ideal_for: 'Brides who want to test and refine their wedding-day look.',
    includes: [
      'Up to 90 minutes with the artist',
      'Full makeup and hair trial',
      'Look notes and photo reference',
      'Product and longevity guidance',
      'Trial fee credited on bridal booking'
    ],
    duration_min: 90,
    price_inr: 4500,
    deposit_percent: 100,
    image: '/assets/service-trial.jpg',
    featured: 0,
    sort_order: 5
  },
  {
    slug: 'saree-draping-addons',
    name: 'Saree Draping & Add-ons',
    category: 'Finishing Touches',
    tagline: 'The finishing details, beautifully done.',
    description:
      'Complete your look with expert saree draping, hair accessories, jewellery setting or a quick refresh before your event.',
    ideal_for: 'Wedding guests, bridesmaids and brides who need finishing touches.',
    includes: [
      'Saree or dupatta draping',
      'Pleat setting and pinning',
      'Hair accessory placement',
      'Jewellery and veil setting',
      'Final mirror check with the artist'
    ],
    duration_min: 45,
    price_inr: 2000,
    deposit_percent: 100,
    image: '/assets/service-addons.jpg',
    featured: 0,
    sort_order: 6
  }
];

function seedServices() {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM services').get();
  if (existing && Number(existing.count) > 0) return;
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO services (
      slug, name, category, tagline, description, ideal_for, service_includes,
      duration_min, price_inr, deposit_percent, image, featured, active, sort_order,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  transaction(() => {
    for (const service of SEED_SERVICES) {
      insert.run(
        service.slug,
        service.name,
        service.category,
        service.tagline,
        service.description,
        service.ideal_for,
        JSON.stringify(service.includes),
        service.duration_min,
        service.price_inr,
        service.deposit_percent,
        service.image,
        service.featured,
        service.sort_order,
        now,
        now
      );
    }
  });
}

seedServices();

module.exports = { db, transaction, SEED_SERVICES, DB_PATH };
