'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'niba-artistry-test-'));

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = tempDir;
process.env.PAYMENT_MODE = 'sandbox';
process.env.ADMIN_PASSWORD = 'TestStudio!2026';
process.env.SESSION_SECRET = 'test-session-secret-that-is-long-enough-1234567890';
process.env.HOLD_MINUTES = '15';
process.env.MIN_LEAD_HOURS = '0';
process.env.MAX_ADVANCE_DAYS = '60';
process.env.SANDBOX_UPI_ID = 'test@demo';

const { app } = require('../server');
const { db } = require('../src/db');

let server;
let baseUrl;
let adminCookie = '';

function addDays(dateStr, days) {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

async function request(urlPath, { method = 'GET', body = null, headers = {} } = {}) {
  const options = {
    method,
    headers: { accept: 'application/json', ...headers }
  };
  if (body !== null) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${urlPath}`, options);
  let payload = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    payload = await response.json();
  }
  return { response, payload };
}

function adminHeaders(extra = {}) {
  return {
    'x-requested-with': 'niba-admin',
    cookie: adminCookie,
    ...extra
  };
}

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows can briefly lock WAL files; the temp folder is disposable. */
  }
});

test('health and public config report sandbox mode', async () => {
  const health = await request('/api/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.ok, true);

  const config = await request('/api/config');
  assert.equal(config.response.status, 200);
  assert.equal(config.payload.paymentMode, 'sandbox');
  assert.equal(config.payload.sandbox, true);
  assert.equal(config.payload.holdMinutes, 15);
  assert.equal(config.payload.timeZone, 'Asia/Kolkata');
  assert.match(config.payload.today, /^\d{4}-\d{2}-\d{2}$/);
});

test('public services include deposits and booking data', async () => {
  const { response, payload } = await request('/api/services');
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(payload.services));
  assert.ok(payload.services.length >= 6);

  for (const service of payload.services) {
    assert.equal(typeof service.slug, 'string');
    assert.ok(service.price > 0);
    assert.ok(service.durationMin >= 30);
    assert.ok(Number.isInteger(service.deposit));
    assert.equal(
      service.deposit,
      Math.min(service.price, Math.ceil((service.price * service.depositPercent) / 100))
    );
    assert.ok(Array.isArray(service.includes));
  }
});

test('monthly availability marks past days and Sundays correctly', async () => {
  const config = await request('/api/config');
  const today = config.payload.today;
  const [year, month] = today.split('-').map(Number);

  const { response, payload } = await request(
    `/api/availability/month?service=bridal-artistry&year=${year}&month=${month}`
  );
  assert.equal(response.status, 200);
  assert.equal(payload.year, year);
  assert.equal(payload.month, month);
  assert.ok(payload.firstWeekday >= 0 && payload.firstWeekday <= 6);
  assert.equal(
    payload.days.length,
    new Date(Date.UTC(year, month, 0)).getUTCDate()
  );

  for (const day of payload.days) {
    if (day.date < today) {
      assert.equal(day.available, false);
      assert.equal(day.reason, 'past');
    }
    if (day.weekday === 'Sunday') {
      assert.equal(day.available, false);
      assert.equal(day.closed, true);
    }
    if (day.available) {
      assert.ok(day.slotCount > 0);
      assert.notEqual(day.reason, 'past');
    }
  }
});

test('booking, conflict protection, sandbox payment and resume', async () => {
  const nextResponse = await request('/api/availability/next?service=bridal-artistry');
  assert.equal(nextResponse.response.status, 200);
  const next = nextResponse.payload.next;
  assert.ok(next, 'expected an open bridal slot');
  assert.ok(next.slot && Number.isInteger(next.slot.startMin));

  const dayResponse = await request(
    `/api/availability/day?service=bridal-artistry&date=${next.date}`
  );
  assert.equal(dayResponse.response.status, 200);
  const slot = dayResponse.payload.slots.find(
    (item) => item.startMin === next.slot.startMin
  );
  assert.ok(slot, 'expected the next slot on the day calendar');

  const check = await request('/api/availability/check', {
    method: 'POST',
    body: {
      service: 'bridal-artistry',
      date: next.date,
      startMin: slot.startMin
    }
  });
  assert.equal(check.response.status, 200);
  assert.equal(check.payload.available, true);

  const customer = {
    name: 'Test Client',
    email: 'test.client@example.com',
    phone: '+91 98765 43210',
    locationType: 'studio',
    address: '',
    notes: 'Soft glam, please.'
  };

  const created = await request('/api/bookings', {
    method: 'POST',
    body: {
      serviceSlug: 'bridal-artistry',
      date: next.date,
      startMin: slot.startMin,
      customer
    }
  });
  assert.equal(created.response.status, 201);
  const booking = created.payload.booking;
  assert.match(booking.reference, /^NA-[A-Z0-9]{6}$/);
  assert.equal(booking.status, 'pending');
  assert.equal(created.payload.payment.mode, 'sandbox');
  assert.ok(booking.holdExpiresAt);
  assert.equal(
    booking.totals.deposit,
    Math.min(booking.totals.total, Math.ceil((booking.totals.total * 30) / 100))
  );
  assert.ok(!booking.customer.email.includes('test.client@'), 'public view should mask email');

  const conflict = await request('/api/bookings', {
    method: 'POST',
    body: {
      serviceSlug: 'bridal-artistry',
      date: next.date,
      startMin: slot.startMin,
      customer: { ...customer, email: 'second.client@example.com' }
    }
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.payload.error.code, 'SLOT_UNAVAILABLE');

  const qr = await fetch(
    `${baseUrl}/api/payments/sandbox/qr?reference=${encodeURIComponent(booking.reference)}`
  );
  assert.equal(qr.status, 200);
  assert.ok((qr.headers.get('content-type') || '').includes('image/svg+xml'));

  const paid = await request('/api/payments/sandbox/confirm', {
    method: 'POST',
    body: { reference: booking.reference, method: 'upi' }
  });
  assert.equal(paid.response.status, 200);
  assert.equal(paid.payload.sandbox, true);
  assert.equal(paid.payload.booking.status, 'confirmed');

  const resumed = await request(`/api/bookings/${booking.reference}`);
  assert.equal(resumed.response.status, 200);
  assert.equal(resumed.payload.booking.status, 'confirmed');
  assert.match(resumed.payload.booking.customer.phone, /3210$/);

  const missing = await request('/api/bookings/NA-NOTREAL');
  assert.equal(missing.response.status, 404);
});

test('validation rejects malformed bookings and contact messages', async () => {
  const badBooking = await request('/api/bookings', {
    method: 'POST',
    body: {
      serviceSlug: 'bridal-artistry',
      date: '2026-02-30',
      startMin: 540,
      customer: { name: 'A', email: 'nope', phone: 'x', locationType: 'studio' }
    }
  });
  assert.equal(badBooking.response.status, 400);
  assert.equal(badBooking.payload.error.code, 'VALIDATION_ERROR');

  const shortMessage = await request('/api/contact', {
    method: 'POST',
    body: { name: 'Test', email: 'test@example.com', message: 'Hi' }
  });
  assert.equal(shortMessage.response.status, 400);

  const message = await request('/api/contact', {
    method: 'POST',
    body: {
      name: 'Priya Enquiry',
      email: 'priya@example.com',
      phone: '+91 90000 11111',
      subject: 'Bridal date in February',
      message: 'Hello Niba, could you share availability for a February wedding?'
    }
  });
  assert.equal(message.response.status, 201);
  assert.ok(message.payload.id);
});

test('admin endpoints require login and CSRF headers', async () => {
  const anonymous = await request('/api/admin/overview');
  assert.equal(anonymous.response.status, 401);

  const noHeader = await request('/api/admin/login', {
    method: 'POST',
    body: { password: 'TestStudio!2026' }
  });
  assert.equal(noHeader.response.status, 403);
  assert.equal(noHeader.payload.error.code, 'CSRF_CHECK_FAILED');

  const wrong = await request('/api/admin/login', {
    method: 'POST',
    body: { password: 'wrong-password' },
    headers: { 'x-requested-with': 'niba-admin' }
  });
  assert.equal(wrong.response.status, 401);

  const login = await request('/api/admin/login', {
    method: 'POST',
    body: { password: 'TestStudio!2026' },
    headers: { 'x-requested-with': 'niba-admin' }
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.payload.authenticated, true);
  const setCookie = login.response.headers.getSetCookie
    ? login.response.headers.getSetCookie()
    : [login.response.headers.get('set-cookie')];
  adminCookie = String(setCookie[0] || '').split(';')[0];
  assert.match(adminCookie, /^na_admin=/);

  const me = await request('/api/admin/me', { headers: { cookie: adminCookie } });
  assert.equal(me.response.status, 200);
  assert.equal(me.payload.authenticated, true);

  const overview = await request('/api/admin/overview', {
    headers: { cookie: adminCookie }
  });
  assert.equal(overview.response.status, 200);
  assert.equal(typeof overview.payload.stats.depositsCollected, 'number');
  assert.ok(Array.isArray(overview.payload.nextAppointments));

  const bookings = await request('/api/admin/bookings', {
    headers: { cookie: adminCookie }
  });
  assert.equal(bookings.response.status, 200);
  assert.ok(bookings.payload.bookings.length >= 1);
  const confirmed = bookings.payload.bookings.find((item) => item.status === 'confirmed');
  assert.ok(confirmed);
  assert.equal(confirmed.customer.email, 'test.client@example.com');
  assert.ok(confirmed.notes);

  const patchWithoutCsrf = await request(
    `/api/admin/bookings/${confirmed.reference}`,
    {
      method: 'PATCH',
      body: { status: 'completed' },
      headers: { cookie: adminCookie }
    }
  );
  assert.equal(patchWithoutCsrf.response.status, 403);
});

test('admin can manage statuses, blocked dates, services and export', async () => {
  const bookings = await request('/api/admin/bookings', {
    headers: { cookie: adminCookie }
  });
  const confirmed = bookings.payload.bookings.find((item) => item.status === 'confirmed');
  assert.ok(confirmed);

  const updated = await request(`/api/admin/bookings/${confirmed.reference}`, {
    method: 'PATCH',
    body: { status: 'completed' },
    headers: adminHeaders()
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.payload.booking.status, 'completed');

  const config = await request('/api/config');
  const blockDate = addDays(config.payload.today, 7);

  const block = await request('/api/admin/blocked', {
    method: 'POST',
    body: { date: blockDate, allDay: true, reason: 'Test wedding day' },
    headers: adminHeaders()
  });
  assert.equal(block.response.status, 201);

  const blockedList = await request('/api/admin/blocked', {
    headers: { cookie: adminCookie }
  });
  assert.equal(blockedList.response.status, 200);
  const entry = blockedList.payload.blocked.find(
    (item) => item.date === blockDate && item.allDay
  );
  assert.ok(entry);

  const dayAfterBlock = await request(
    `/api/availability/day?service=bridal-artistry&date=${blockDate}`
  );
  if (dayAfterBlock.response.status === 200) {
    assert.equal(dayAfterBlock.payload.available, false);
  }

  const removed = await request(`/api/admin/blocked/${entry.id}`, {
    method: 'DELETE',
    headers: adminHeaders()
  });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.payload.deleted, true);

  const services = await request('/api/admin/services', {
    headers: { cookie: adminCookie }
  });
  assert.equal(services.response.status, 200);
  const service = services.payload.services.find((item) => item.slug === 'bridal-artistry');
  assert.ok(service);

  const patched = await request(`/api/admin/services/${service.id}`, {
    method: 'PATCH',
    body: { price: service.price, depositPercent: 40, active: true },
    headers: adminHeaders()
  });
  assert.equal(patched.response.status, 200);
  assert.equal(patched.payload.service.depositPercent, 40);
  assert.equal(
    patched.payload.service.deposit,
    Math.ceil((patched.payload.service.price * 40) / 100)
  );

  const csv = await fetch(`${baseUrl}/api/admin/export.csv`, {
    headers: { cookie: adminCookie }
  });
  assert.equal(csv.status, 200);
  assert.ok((csv.headers.get('content-type') || '').includes('text/csv'));
  const text = await csv.text();
  assert.match(text, /Reference/);
  assert.ok(text.includes(confirmed.reference));

  const messages = await request('/api/admin/messages', {
    headers: { cookie: adminCookie }
  });
  assert.equal(messages.response.status, 200);
  const enquiry = messages.payload.messages.find(
    (message) => message.email === 'priya@example.com'
  );
  assert.ok(enquiry);
  assert.equal(enquiry.is_read, 0);

  const read = await request(`/api/admin/messages/${enquiry.id}/read`, {
    method: 'PATCH',
    headers: adminHeaders()
  });
  assert.equal(read.response.status, 200);

  const logout = await request('/api/admin/logout', {
    method: 'POST',
    headers: adminHeaders()
  });
  assert.equal(logout.response.status, 200);
  const clearedCookie = logout.response.headers.get('set-cookie') || '';
  assert.match(clearedCookie, /na_admin=;/);
  assert.match(clearedCookie, /Expires=Thu, 01 Jan 1970/);
});
