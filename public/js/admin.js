'use strict';

/* Niba Artistry — studio dashboard */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  view: 'overview',
  overview: null,
  bookings: [],
  blocked: [],
  services: [],
  messages: [],
  activeBooking: null,
  serverDate: null
};

const STATUS_LABELS = {
  pending: 'Awaiting payment',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  expired: 'Expired',
  needs_review: 'Needs review'
};

class ApiError extends Error {
  constructor(message, { status = 0, code = 'ERROR' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function api(path, { method = 'GET', body = null } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') headers['x-requested-with'] = 'niba-admin';
  if (body !== null) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === null ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new ApiError('Could not reach the studio server. Check that it is running.', {
      code: 'NETWORK_ERROR'
    });
  }
  let payload = null;
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const error = payload && payload.error ? payload.error : {};
    throw new ApiError(error.message || 'Something went wrong. Please try again.', {
      status: response.status,
      code: error.code || 'REQUEST_FAILED'
    });
  }
  return payload;
}

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const moneyFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0
});

function money(value) {
  return moneyFormatter.format(Number(value) || 0);
}

function todayIst() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function parseParts(dateStr) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  return { year, month, day };
}

function dateFromString(dateStr) {
  const { year, month, day } = parseParts(dateStr);
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDateLong(dateStr) {
  const date = dateFromString(dateStr);
  if (!date) return dateStr || '—';
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
}

function formatDateShort(dateStr) {
  const date = dateFromString(dateStr);
  if (!date) return dateStr || '—';
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  }).format(date);
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
    timeZoneName: 'short'
  }).format(date);
}

function formatTodayLong(dateStr) {
  return `${formatDateLong(dateStr)} · Studio time (IST)`;
}

function statusPill(status) {
  return `<span class="status-pill is-${escapeHtml(status)}">${escapeHtml(
    STATUS_LABELS[status] || status
  )}</span>`;
}

let toastTimer = null;
function toast(message) {
  const element = $('#admin-toast');
  if (!element) return;
  element.textContent = message;
  element.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => element.classList.remove('is-visible'), 3600);
}

function showFeedback(element, type, message) {
  if (!element) return;
  element.className = 'admin-feedback';
  element.textContent = '';
  if (!message) return;
  element.classList.add(`is-${type}`);
  element.textContent = message;
}

function setBusy(button, busy, label = 'Saving…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.textContent = label;
  } else {
    button.disabled = false;
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

/* --------------------------------------------------------------------------
   Auth & shell
   -------------------------------------------------------------------------- */

function showLogin() {
  closeSidebar();
  const dashboard = $('#dashboard-view');
  const login = $('#login-view');
  if (dashboard) dashboard.hidden = true;
  if (login) login.hidden = false;
  const password = $('#login-password');
  if (password) {
    password.value = '';
    window.setTimeout(() => password.focus(), 120);
  }
}

function showDashboard() {
  const login = $('#login-view');
  const dashboard = $('#dashboard-view');
  if (login) login.hidden = true;
  if (dashboard) dashboard.hidden = false;
  const today = state.serverDate || todayIst();
  const dateLabel = $('#admin-date');
  if (dateLabel) dateLabel.textContent = formatTodayLong(today);
  const blockDate = $('#block-date');
  if (blockDate) blockDate.min = today;
  applyPaymentMode();
  switchView('overview');
  loadMessages().catch(() => {});
}

async function applyPaymentMode() {
  try {
    const config = await api('/config');
    const sandbox = config.paymentMode === 'sandbox';
    const pill = $('#mode-pill');
    if (pill) {
      pill.classList.toggle('is-live', !sandbox);
      pill.innerHTML = `<span></span> ${sandbox ? 'Sandbox mode' : 'Live payments'}`;
    }
    const note = $('#sidebar-mode-note');
    if (note) {
      note.innerHTML = sandbox
        ? 'Sandbox payments<br /><span>Demo mode · no real charges</span>'
        : 'Razorpay live<br /><span>Real payments enabled</span>';
    }
  } catch {
    /* keep the sandbox label if config cannot be read */
  }
}

async function checkSession() {
  try {
    const result = await api('/admin/me');
    if (result.authenticated) {
      showDashboard();
      return;
    }
  } catch {
    /* fall through to login */
  }
  showLogin();
}

function initLogin() {
  const form = $('#login-form');
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#login-password');
    const error = $('#login-error');
    const button = $('#login-submit');
    const password = input ? input.value : '';
    if (!password) {
      showFeedback(error, 'error', 'Please enter the studio password.');
      if (input) input.focus();
      return;
    }
    setBusy(button, true, 'Signing in…');
    showFeedback(error, '', '');
    try {
      await api('/admin/login', { method: 'POST', body: { password } });
      state.serverDate = null;
      showDashboard();
      toast('Welcome back. The calendar is ready.');
    } catch (requestError) {
      showFeedback(error, 'error', requestError.message);
      if (input) input.select();
    } finally {
      setBusy(button, false);
    }
  });
}

function initLogout() {
  const button = $('#logout-button');
  if (!button) return;
  button.addEventListener('click', async () => {
    try {
      await api('/admin/logout', { method: 'POST' });
    } catch {
      /* clearing the local view is enough */
    }
    state.bookings = [];
    state.messages = [];
    showLogin();
    toast('You have been signed out.');
  });
}

/* --------------------------------------------------------------------------
   Navigation
   -------------------------------------------------------------------------- */

const VIEW_TITLES = {
  overview: 'Overview',
  bookings: 'Bookings',
  calendar: 'Availability',
  services: 'Services & pricing',
  messages: 'Messages'
};

function openSidebar() {
  const sidebar = $('#admin-sidebar');
  const backdrop = $('#sidebar-backdrop');
  const toggle = $('#admin-menu-toggle');
  if (!sidebar) return;
  sidebar.classList.add('is-open');
  if (backdrop) backdrop.hidden = false;
  if (toggle) toggle.setAttribute('aria-expanded', 'true');
}

function closeSidebar() {
  const sidebar = $('#admin-sidebar');
  const backdrop = $('#sidebar-backdrop');
  const toggle = $('#admin-menu-toggle');
  if (sidebar) sidebar.classList.remove('is-open');
  if (backdrop) backdrop.hidden = true;
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}

function initShell() {
  $$('.admin-nav-btn').forEach((button) => {
    button.addEventListener('click', () => {
      switchView(button.dataset.view);
      closeSidebar();
    });
  });

  $$('[data-goto]').forEach((button) => {
    button.addEventListener('click', () => switchView(button.dataset.goto));
  });

  const toggle = $('#admin-menu-toggle');
  const backdrop = $('#sidebar-backdrop');
  if (toggle) {
    toggle.addEventListener('click', () => {
      const sidebar = $('#admin-sidebar');
      if (sidebar && sidebar.classList.contains('is-open')) closeSidebar();
      else openSidebar();
    });
  }
  if (backdrop) backdrop.addEventListener('click', closeSidebar);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSidebar();
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 940) closeSidebar();
  });

  $('#review-open')?.addEventListener('click', async () => {
    switchView('bookings');
    const status = $('#filter-status');
    if (status) status.value = 'needs_review';
    await loadBookings();
  });
}

function switchView(view) {
  if (!VIEW_TITLES[view]) return;
  state.view = view;
  $$('.admin-nav-btn').forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $$('.admin-view').forEach((section) => {
    section.hidden = section.id !== `view-${view}`;
  });
  const title = $('#admin-view-title');
  if (title) title.textContent = VIEW_TITLES[view];
  document.title = `${VIEW_TITLES[view]} · Niba Artistry Studio`;

  if (view === 'overview') loadOverview();
  else if (view === 'bookings') loadBookings();
  else if (view === 'calendar') loadBlocked();
  else if (view === 'services') loadServices();
  else if (view === 'messages') loadMessages();
}

function handleApiFailure(error) {
  if (error && error.status === 401) {
    showLogin();
    return true;
  }
  toast(error.message || 'Something went wrong.');
  return false;
}

/* --------------------------------------------------------------------------
   Overview
   -------------------------------------------------------------------------- */

async function loadOverview() {
  const host = $('#overview-next');
  if (host && !state.overview) host.innerHTML = '<p class="panel-empty">Loading appointments…</p>';
  try {
    const data = await api('/admin/overview');
    state.overview = data;
    state.serverDate = data.serverDate;
    const dateLabel = $('#admin-date');
    if (dateLabel) dateLabel.textContent = formatTodayLong(data.serverDate);
    const todayInput = $('#block-date');
    if (todayInput) todayInput.min = data.serverDate;
    renderOverview(data);
  } catch (error) {
    if (!handleApiFailure(error) && host) {
      host.innerHTML = `<p class="panel-empty">${escapeHtml(error.message)}</p>`;
    }
  }
}

function renderOverview(data) {
  const stats = data.stats || {};
  const setText = (id, value) => {
    const element = $(id);
    if (element) element.textContent = value;
  };
  setText('#stat-today', String(stats.today ?? 0));
  setText('#stat-upcoming', String(stats.upcoming ?? 0));
  setText('#stat-pending', String(stats.pending ?? 0));
  setText('#stat-deposits', money(stats.depositsCollected || 0));

  const banner = $('#review-banner');
  if (banner) banner.hidden = !stats.needsReview;

  const host = $('#overview-next');
  if (!host) return;
  const list = Array.isArray(data.nextAppointments) ? data.nextAppointments : [];
  if (!list.length) {
    host.innerHTML =
      '<p class="panel-empty">No upcoming appointments yet. Share the booking link and they will appear here.</p>';
    return;
  }
  host.innerHTML = list
    .map((booking) => {
      const parts = parseParts(booking.date);
      const month = parts.month
        ? new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(
            new Date(Date.UTC(parts.year, parts.month - 1, 1))
          )
        : '';
      return `
        <div class="appointment-row">
          <div class="appointment-date">
            ${escapeHtml(month)}
            <strong>${escapeHtml(String(parts.day || ''))}</strong>
            ${escapeHtml(booking.startLabel)}
          </div>
          <div class="appointment-info">
            <strong>${escapeHtml(booking.customer?.name || 'Guest')} · ${escapeHtml(booking.serviceName)}</strong>
            <span>${escapeHtml(booking.reference)} · ${escapeHtml(booking.dateLabelCompact || formatDateShort(booking.date))} · ${escapeHtml(booking.timeLabel || '')} IST</span>
          </div>
          <div class="appointment-side">
            ${statusPill(booking.status)}
            <button type="button" class="row-btn" data-open-booking="${escapeHtml(booking.reference)}">View</button>
          </div>
        </div>
      `;
    })
    .join('');
  bindOpenBookingButtons(host);
}

function bindOpenBookingButtons(root = document) {
  $$('[data-open-booking]', root).forEach((button) => {
    button.addEventListener('click', () => openBooking(button.dataset.openBooking));
  });
}

/* --------------------------------------------------------------------------
   Bookings
   -------------------------------------------------------------------------- */

function filtersQuery() {
  const params = new URLSearchParams();
  const status = $('#filter-status')?.value || '';
  const from = $('#filter-from')?.value || '';
  const to = $('#filter-to')?.value || '';
  const query = $('#filter-q')?.value.trim() || '';
  if (status) params.set('status', status);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (query) params.set('q', query);
  return params;
}

async function loadBookings() {
  const body = $('#bookings-body');
  const empty = $('#bookings-empty');
  if (body) {
    body.innerHTML = `<tr><td colspan="6"><p class="panel-empty">Loading bookings…</p></td></tr>`;
  }
  const params = filtersQuery();
  const exportLink = $('#export-csv');
  if (exportLink) {
    const suffix = params.toString();
    exportLink.href = `/api/admin/export.csv${suffix ? `?${suffix}` : ''}`;
  }
  try {
    const data = await api(`/admin/bookings?${params.toString()}`);
    state.bookings = Array.isArray(data.bookings) ? data.bookings : [];
    renderBookings();
  } catch (error) {
    if (!handleApiFailure(error) && body) {
      body.innerHTML = `<tr><td colspan="6"><p class="panel-empty">${escapeHtml(error.message)}</p></td></tr>`;
    }
  } finally {
    if (empty) empty.hidden = state.bookings.length > 0;
  }
}

function renderBookings() {
  const body = $('#bookings-body');
  const empty = $('#bookings-empty');
  if (!body) return;
  if (!state.bookings.length) {
    body.innerHTML = '';
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  body.innerHTML = state.bookings
    .map((booking) => {
      const location = booking.locationType === 'on-location' ? 'On location' : 'Studio';
      return `
        <tr>
          <td class="cell-when">
            <strong>${escapeHtml(booking.dateLabelCompact || formatDateShort(booking.date))}</strong>
            <span>${escapeHtml(booking.timeLabel || '')} · ${escapeHtml(location)}</span>
          </td>
          <td class="cell-client">
            <strong>${escapeHtml(booking.customer?.name || '—')}</strong>
            <span>${escapeHtml(booking.reference)} · ${escapeHtml(booking.customer?.phone || '')}</span>
          </td>
          <td class="cell-service">
            <strong>${escapeHtml(booking.serviceName)}</strong>
            <span>${escapeHtml(booking.paymentMode === 'sandbox' ? 'Demo payment' : 'Razorpay')}</span>
          </td>
          <td>${statusPill(booking.status)}</td>
          <td class="ta-right">${money(booking.totals?.deposit || 0)}</td>
          <td class="ta-right">
            <div class="row-actions">
              <button type="button" class="row-btn" data-open-booking="${escapeHtml(booking.reference)}">Details</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
  bindOpenBookingButtons(body);
}

function initBookingFilters() {
  const form = $('#booking-filters');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      loadBookings();
    });
  }
  $('#clear-filters')?.addEventListener('click', () => {
    const formEl = $('#booking-filters');
    if (formEl) formEl.reset();
    loadBookings();
  });
}

async function openBooking(reference) {
  const dialog = $('#booking-dialog');
  if (!dialog) return;
  let booking = state.bookings.find((item) => item.reference === reference) || null;
  try {
    if (!booking) {
      const data = await api(`/admin/bookings/${encodeURIComponent(reference)}`);
      booking = data.booking;
    } else {
      const data = await api(`/admin/bookings/${encodeURIComponent(reference)}`);
      booking = data.booking;
    }
  } catch (error) {
    handleApiFailure(error);
    return;
  }
  state.activeBooking = booking;
  renderBookingDialog(booking);
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

function renderBookingDialog(booking) {
  const reference = $('#dialog-reference');
  if (reference) reference.textContent = booking.reference;
  const body = $('#dialog-body');
  if (!body) return;
  const customer = booking.customer || {};
  const totals = booking.totals || {};
  const location =
    booking.locationType === 'on-location'
      ? `On location${booking.address ? ` — ${booking.address}` : ''}`
      : 'Niba Artistry studio, Pallikaranai, Chennai';
  body.innerHTML = `
    <div class="detail-block">
      ${statusPill(booking.status)}
      ${booking.paymentMode === 'sandbox' ? '<span class="status-pill is-pending" style="margin-left:6px">Demo payment</span>' : ''}
    </div>
    <div class="dialog-grid">
      <div>
        <span class="detail-label">Service</span>
        <span class="detail-value">${escapeHtml(booking.serviceName)}</span>
      </div>
      <div>
        <span class="detail-label">Appointment</span>
        <span class="detail-value">${escapeHtml(booking.dateLabel)}<br />${escapeHtml(booking.timeLabel)} IST</span>
      </div>
      <div>
        <span class="detail-label">Client</span>
        <span class="detail-value">${escapeHtml(customer.name || '—')}</span>
      </div>
      <div>
        <span class="detail-label">Phone</span>
        <span class="detail-value"><a href="tel:${escapeHtml(customer.phone || '')}">${escapeHtml(customer.phone || '—')}</a></span>
      </div>
      <div>
        <span class="detail-label">Email</span>
        <span class="detail-value"><a href="mailto:${escapeHtml(customer.email || '')}">${escapeHtml(customer.email || '—')}</a></span>
      </div>
      <div>
        <span class="detail-label">Location</span>
        <span class="detail-value">${escapeHtml(location)}</span>
      </div>
      <div>
        <span class="detail-label">Total</span>
        <span class="detail-value">${money(totals.total || 0)}</span>
      </div>
      <div>
        <span class="detail-label">Deposit paid / due</span>
        <span class="detail-value">${money(totals.deposit || 0)} · balance ${money(totals.balance || 0)}</span>
      </div>
      <div>
        <span class="detail-label">Payment method</span>
        <span class="detail-value">${escapeHtml(booking.paymentMethod || (booking.paymentMode === 'sandbox' ? 'Demo checkout' : '—'))}</span>
      </div>
      <div>
        <span class="detail-label">Booked</span>
        <span class="detail-value">${escapeHtml(formatTimestamp(booking.createdAt))}</span>
      </div>
    </div>
    ${
      booking.notes
        ? `<div class="detail-block" style="margin-top:16px">
            <span class="detail-label">Client notes</span>
            <p class="detail-note">${escapeHtml(booking.notes)}</p>
          </div>`
        : ''
    }
    ${
      booking.razorpayPaymentId
        ? `<div class="detail-block" style="margin-top:16px">
            <span class="detail-label">${booking.paymentMode === 'sandbox' ? 'Demo payment ID' : 'Razorpay payment'}</span>
            <span class="detail-value">${escapeHtml(booking.razorpayPaymentId)}</span>
          </div>`
        : ''
    }
  `;

  const statusSelect = $('#dialog-status');
  if (statusSelect) {
    const allowed = ['confirmed', 'completed', 'needs_review', 'cancelled'];
    statusSelect.value = allowed.includes(booking.status) ? booking.status : 'confirmed';
  }
}

function initBookingDialog() {
  const dialog = $('#booking-dialog');
  if (!dialog) return;
  $('#dialog-close')?.addEventListener('click', () => {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  });

  $('#dialog-save-status')?.addEventListener('click', async (event) => {
    const booking = state.activeBooking;
    const select = $('#dialog-status');
    if (!booking || !select) return;
    const status = select.value;
    if (!['confirmed', 'completed', 'needs_review', 'cancelled'].includes(status)) return;
    if (
      (status === 'cancelled' || status === 'needs_review') &&
      !window.confirm(
        `Change ${booking.reference} to “${STATUS_LABELS[status]}”? The slot may be released or flagged for follow-up.`
      )
    ) {
      return;
    }
    const button = event.currentTarget;
    setBusy(button, true, 'Updating…');
    try {
      const result = await api(`/admin/bookings/${encodeURIComponent(booking.reference)}`, {
        method: 'PATCH',
        body: { status }
      });
      state.activeBooking = result.booking;
      renderBookingDialog(result.booking);
      toast(`Booking ${booking.reference} is now ${STATUS_LABELS[status].toLowerCase()}.`);
      await loadBookings();
      loadOverview();
    } catch (error) {
      handleApiFailure(error);
    } finally {
      setBusy(button, false);
    }
  });
}

/* --------------------------------------------------------------------------
   Availability blocks
   -------------------------------------------------------------------------- */

function updateBlockTimeVisibility() {
  const allDay = $('#block-allday');
  const row = $('#block-time-row');
  if (!allDay || !row) return;
  row.hidden = allDay.checked;
}

async function loadBlocked() {
  const host = $('#blocked-list');
  if (host) host.innerHTML = '<p class="panel-empty">Loading blocked times…</p>';
  try {
    const data = await api('/admin/blocked');
    state.blocked = Array.isArray(data.blocked) ? data.blocked : [];
    renderBlocked();
  } catch (error) {
    if (!handleApiFailure(error) && host) {
      host.innerHTML = `<p class="panel-empty">${escapeHtml(error.message)}</p>`;
    }
  }
}

function renderBlocked() {
  const host = $('#blocked-list');
  if (!host) return;
  if (!state.blocked.length) {
    host.innerHTML =
      '<p class="panel-empty">Nothing blocked ahead. Your full studio calendar is open.</p>';
    return;
  }
  host.innerHTML = state.blocked
    .map((block) => {
      const parts = parseParts(block.date);
      const month = parts.month
        ? new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(
            new Date(Date.UTC(parts.year, parts.month - 1, 1))
          )
        : '';
      const timeLabel = block.allDay
        ? 'All day'
        : `${block.startLabel} – ${block.endLabel}`;
      return `
        <div class="blocked-row">
          <div class="blocked-date">
            ${escapeHtml(month)}
            <strong>${escapeHtml(String(parts.day || ''))}</strong>
          </div>
          <div class="blocked-info">
            <strong>${escapeHtml(block.dateLabel)}</strong>
            <span>${escapeHtml(timeLabel)}${block.reason ? ` · ${escapeHtml(block.reason)}` : ''}</span>
          </div>
          <button type="button" class="icon-btn" data-delete-block="${block.id}" aria-label="Delete block on ${escapeHtml(block.dateLabel)}" title="Delete block">×</button>
        </div>
      `;
    })
    .join('');
  $$('[data-delete-block]', host).forEach((button) => {
    button.addEventListener('click', () => deleteBlock(Number(button.dataset.deleteBlock), button));
  });
}

async function deleteBlock(id, button) {
  if (!Number.isInteger(id) || id < 1) return;
  if (!window.confirm('Remove this block and reopen the time for bookings?')) return;
  setBusy(button, true, '…');
  try {
    await api(`/admin/blocked/${id}`, { method: 'DELETE' });
    toast('The time is open again.');
    await loadBlocked();
  } catch (error) {
    handleApiFailure(error);
    setBusy(button, false);
  }
}

function initBlockedForm() {
  const form = $('#block-form');
  if (!form) return;
  const date = $('#block-date');
  if (date && !date.value) date.value = todayIst();
  const allDay = $('#block-allday');
  allDay?.addEventListener('change', updateBlockTimeVisibility);
  updateBlockTimeVisibility();
  $('#refresh-blocked')?.addEventListener('click', loadBlocked);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = $('#block-feedback');
    const button = $('#add-block');
    const chosenDate = date ? date.value : '';
    if (!chosenDate) {
      showFeedback(feedback, 'error', 'Choose a date to block.');
      return;
    }
    const payload = {
      date: chosenDate,
      allDay: Boolean(allDay && allDay.checked),
      reason: ($('#block-reason')?.value || '').trim()
    };
    if (!payload.allDay) {
      payload.startTime = $('#block-start')?.value || '';
      payload.endTime = $('#block-end')?.value || '';
      if (!payload.startTime || !payload.endTime) {
        showFeedback(feedback, 'error', 'Choose a start and end time, or block the whole day.');
        return;
      }
    }
    setBusy(button, true, 'Adding…');
    showFeedback(feedback, '', '');
    try {
      await api('/admin/blocked', { method: 'POST', body: payload });
      const reason = $('#block-reason');
      if (reason) reason.value = '';
      toast('Availability blocked. Those hours are now closed to bookings.');
      await loadBlocked();
      loadOverview();
    } catch (error) {
      showFeedback(feedback, 'error', error.message);
    } finally {
      setBusy(button, false);
    }
  });
}

/* --------------------------------------------------------------------------
   Services & pricing
   -------------------------------------------------------------------------- */

async function loadServices() {
  const host = $('#services-admin-list');
  if (host) host.innerHTML = '<p class="panel-empty">Loading services…</p>';
  try {
    const data = await api('/admin/services');
    state.services = Array.isArray(data.services) ? data.services : [];
    renderServices();
  } catch (error) {
    if (!handleApiFailure(error) && host) {
      host.innerHTML = `<p class="panel-empty">${escapeHtml(error.message)}</p>`;
    }
  }
}

function renderServices() {
  const host = $('#services-admin-list');
  if (!host) return;
  if (!state.services.length) {
    host.innerHTML = '<p class="panel-empty">No services found.</p>';
    return;
  }
  host.innerHTML = state.services
    .map(
      (service) => `
        <div class="service-admin-row" data-service-row="${service.id}">
          <div class="service-admin-name">
            <strong>${escapeHtml(service.name)}</strong>
            <span>${escapeHtml(service.category)} · ${escapeHtml(String(service.durationMin))} min${service.active ? '' : ' · hidden from site'}</span>
          </div>
          <label class="admin-field">
            <span>Price ₹</span>
            <input type="number" min="0" step="100" inputmode="numeric" value="${service.price}" data-service-price="${service.id}" aria-label="Price for ${escapeHtml(service.name)}" />
          </label>
          <label class="admin-field">
            <span>Deposit %</span>
            <input type="number" min="0" max="100" step="1" inputmode="numeric" value="${service.depositPercent}" data-service-deposit="${service.id}" aria-label="Deposit percentage for ${escapeHtml(service.name)}" />
          </label>
          <div class="deposit-preview" data-service-preview="${service.id}">
            Deposit
            <strong>${money(service.deposit)}</strong>
            Balance ${money(service.balance)}
          </div>
          <label class="service-active">
            <input type="checkbox" data-service-active="${service.id}" ${service.active ? 'checked' : ''} />
            Visible
          </label>
          <button type="button" class="admin-btn admin-btn-primary service-save" data-service-save="${service.id}">
            Save
          </button>
        </div>
      `
    )
    .join('');

  state.services.forEach((service) => {
    const price = $(`[data-service-price="${service.id}"]`);
    const percent = $(`[data-service-deposit="${service.id}"]`);
    const update = () => updateDepositPreview(service.id);
    price?.addEventListener('input', update);
    percent?.addEventListener('input', update);
    $(`[data-service-save="${service.id}"]`)?.addEventListener('click', (event) =>
      saveService(service.id, event.currentTarget)
    );
  });
}

function updateDepositPreview(id) {
  const price = Number($(`[data-service-price="${id}"]`)?.value) || 0;
  const percent = Math.max(0, Math.min(100, Number($(`[data-service-deposit="${id}"]`)?.value) || 0));
  const deposit = Math.min(price, Math.ceil((price * percent) / 100));
  const host = $(`[data-service-preview="${id}"]`);
  if (!host) return;
  host.innerHTML = `Deposit <strong>${money(deposit)}</strong> Balance ${money(price - deposit)}`;
}

async function saveService(id, button) {
  const priceInput = $(`[data-service-price="${id}"]`);
  const percentInput = $(`[data-service-deposit="${id}"]`);
  const activeInput = $(`[data-service-active="${id}"]`);
  if (!priceInput || !percentInput) return;
  const price = Math.round(Number(priceInput.value));
  const depositPercent = Math.round(Number(percentInput.value));
  if (!Number.isFinite(price) || price < 0) {
    toast('Enter a valid price.');
    priceInput.focus();
    return;
  }
  if (!Number.isFinite(depositPercent) || depositPercent < 0 || depositPercent > 100) {
    toast('Deposit percentage must be between 0 and 100.');
    percentInput.focus();
    return;
  }
  setBusy(button, true, 'Saving…');
  try {
    const data = await api(`/admin/services/${id}`, {
      method: 'PATCH',
      body: { price, depositPercent, active: Boolean(activeInput?.checked) }
    });
    const updated = data.service;
    state.services = state.services.map((service) => (service.id === id ? updated : service));
    renderServices();
    toast(`${updated.name} updated — deposit ${money(updated.deposit)}.`);
  } catch (error) {
    handleApiFailure(error);
    setBusy(button, false);
  }
}

/* --------------------------------------------------------------------------
   Messages
   -------------------------------------------------------------------------- */

async function loadMessages() {
  const host = $('#messages-list');
  if (host && !state.messages.length) {
    host.innerHTML = '<p class="panel-empty">Loading messages…</p>';
  }
  try {
    const data = await api('/admin/messages');
    state.messages = Array.isArray(data.messages) ? data.messages : [];
    renderMessages();
    updateMessagesBadge();
  } catch (error) {
    if (!handleApiFailure(error) && host) {
      host.innerHTML = `<p class="panel-empty">${escapeHtml(error.message)}</p>`;
    }
  }
}

function updateMessagesBadge() {
  const unread = state.messages.filter((message) => !message.is_read).length;
  const badge = $('#messages-badge');
  if (!badge) return;
  badge.hidden = unread === 0;
  badge.textContent = String(unread);
}

function renderMessages() {
  const host = $('#messages-list');
  if (!host) return;
  if (!state.messages.length) {
    host.innerHTML =
      '<p class="panel-empty">No enquiries yet. Messages from the website contact form will appear here.</p>';
    return;
  }
  host.innerHTML = state.messages
    .map(
      (message) => `
        <article class="message-card${message.is_read ? '' : ' is-unread'}" data-message-card="${message.id}">
          <div class="message-head">
            <div>
              <strong>${escapeHtml(message.name)}</strong>
              <span>${escapeHtml(formatTimestamp(message.created_at))}${message.is_read ? '' : ' · New'}</span>
            </div>
            ${
              message.is_read
                ? '<span class="status-pill is-completed">Read</span>'
                : `<button type="button" class="row-btn" data-message-read="${message.id}">Mark read</button>`
            }
          </div>
          ${message.subject ? `<p class="message-subject">${escapeHtml(message.subject)}</p>` : ''}
          <p class="message-body">${escapeHtml(message.message)}</p>
          <div class="message-foot">
            <div class="message-contact">
              <a href="mailto:${escapeHtml(message.email)}">${escapeHtml(message.email)}</a>
              ${message.phone ? `<a href="tel:${escapeHtml(message.phone)}">${escapeHtml(message.phone)}</a>` : ''}
            </div>
          </div>
        </article>
      `
    )
    .join('');
  $$('[data-message-read]', host).forEach((button) => {
    button.addEventListener('click', () => markMessageRead(Number(button.dataset.messageRead), button));
  });
}

async function markMessageRead(id, button) {
  if (!Number.isInteger(id) || id < 1) return;
  setBusy(button, true, '…');
  try {
    await api(`/admin/messages/${id}/read`, { method: 'PATCH' });
    state.messages = state.messages.map((message) =>
      message.id === id ? { ...message, is_read: 1 } : message
    );
    renderMessages();
    updateMessagesBadge();
    toast('Message marked as read.');
  } catch (error) {
    handleApiFailure(error);
    setBusy(button, false);
  }
}

/* --------------------------------------------------------------------------
   Initialisation
   -------------------------------------------------------------------------- */

function init() {
  initLogin();
  initLogout();
  initShell();
  initBookingFilters();
  initBookingDialog();
  initBlockedForm();
  $('#refresh-messages')?.addEventListener('click', loadMessages);
  checkSession();
}

init();
