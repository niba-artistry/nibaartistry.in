'use strict';

const { db } = require('./db');

function parseIncludes(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function depositFor(price, percent) {
  return Math.max(0, Math.min(price, Math.ceil((price * percent) / 100)));
}

function serializeService(row, { admin = false } = {}) {
  if (!row) return null;
  const price = Number(row.price_inr);
  const depositPercent = Number(row.deposit_percent);
  const deposit = depositFor(price, depositPercent);
  const service = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    category: row.category,
    tagline: row.tagline,
    description: row.description,
    idealFor: row.ideal_for,
    includes: parseIncludes(row.service_includes),
    durationMin: Number(row.duration_min),
    price,
    depositPercent,
    deposit,
    balance: price - deposit,
    image: row.image,
    featured: Boolean(row.featured),
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order)
  };
  if (admin) {
    service.updatedAt = row.updated_at;
  }
  return service;
}

function listServices({ activeOnly = true } = {}) {
  const sql = activeOnly
    ? 'SELECT * FROM services WHERE active = 1 ORDER BY sort_order ASC, id ASC'
    : 'SELECT * FROM services ORDER BY sort_order ASC, id ASC';
  return db.prepare(sql).all().map((row) => serializeService(row));
}

function listServicesAdmin() {
  return db
    .prepare('SELECT * FROM services ORDER BY sort_order ASC, id ASC')
    .all()
    .map((row) => serializeService(row, { admin: true }));
}

function getServiceRowBySlug(slug) {
  return db.prepare('SELECT * FROM services WHERE slug = ?').get(slug) || null;
}

function getServiceBySlug(slug, { activeOnly = true } = {}) {
  const row = getServiceRowBySlug(slug);
  if (!row) return null;
  if (activeOnly && !row.active) return null;
  return serializeService(row);
}

function getServiceRowById(id) {
  return db.prepare('SELECT * FROM services WHERE id = ?').get(id) || null;
}

module.exports = {
  listServices,
  listServicesAdmin,
  getServiceBySlug,
  getServiceRowBySlug,
  getServiceRowById,
  serializeService,
  depositFor,
  parseIncludes
};
