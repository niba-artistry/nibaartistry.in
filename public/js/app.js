'use strict';

/* Niba Artistry — customer site application */

document.documentElement.classList.add('js');

const IST_OFFSET_MIN = 330;
const PENDING_KEY = 'niba.pendingBooking';
const DISMISS_KEY = 'niba.pendingDismissed';
const isStaticSite = document.documentElement.dataset.deploymentMode === 'static';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

class ApiError extends Error {
  constructor(message, { code = 'ERROR', status = 0, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const api = {
  async request(path, { method = 'GET', body = null } = {}) {
    const options = {
      method,
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    };
    if (body !== null) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(`/api${path}`, options);
    } catch {
      throw new ApiError(
        'We could not reach the studio server. Please check your connection and try again.',
        { code: 'NETWORK_ERROR' }
      );
    }
    let payload = null;
    const type = response.headers.get('content-type') || '';
    if (type.includes('application/json')) {
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const error = payload && payload.error ? payload.error : {};
      throw new ApiError(error.message || 'Something went wrong. Please try again.', {
        code: error.code || 'REQUEST_FAILED',
        status: response.status,
        details: error.details || null
      });
    }
    return payload;
  },
  config: () => api.request('/config'),
  services: () => api.request('/services'),
  month: (service, year, month) =>
    api.request(`/availability/month?service=${encodeURIComponent(service)}&year=${year}&month=${month}`),
  day: (service, date) =>
    api.request(`/availability/day?service=${encodeURIComponent(service)}&date=${encodeURIComponent(date)}`),
  next: (service) => api.request(`/availability/next?service=${encodeURIComponent(service)}`),
  check: (payload) => api.request('/availability/check', { method: 'POST', body: payload }),
  book: (payload) => api.request('/bookings', { method: 'POST', body: payload }),
  booking: (reference) => api.request(`/bookings/${encodeURIComponent(reference)}`),
  sandboxPay: (payload) =>
    api.request('/payments/sandbox/confirm', { method: 'POST', body: payload }),
  razorpayOrder: (reference) =>
    api.request('/payments/razorpay/order', { method: 'POST', body: { reference } }),
  razorpayVerify: (payload) =>
    api.request('/payments/razorpay/verify', { method: 'POST', body: payload }),
  contact: (payload) => api.request('/contact', { method: 'POST', body: payload })
};

const state = {
  config: null,
  services: [],
  bookingService: null,
  monthView: null,
  monthData: null,
  selectedDate: null,
  selectedSlot: null,
  step: 1,
  checkedSlot: null,
  lastCustomer: null,
  currentBooking: null,
  currentPayment: null,
  paymentTimer: null,
  resumeTimer: null,
  resumePending: null,
  previousFocus: null,
  busy: false
};

/* --------------------------------------------------------------------------
   Formatting and small UI helpers
   -------------------------------------------------------------------------- */

const moneyFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0
});

function money(value) {
  return moneyFormatter.format(Number(value) || 0);
}

function formatDuration(minutes) {
  const total = Number(minutes) || 0;
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours} hr ${mins} min`;
  if (hours) return `${hours} ${hours === 1 ? 'hr' : 'hrs'}`;
  return `${mins} min`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function parseDateParts(dateStr) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  return { year, month, day };
}

function formatMonthTitle(year, month) {
  return new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function monthIndex(year, month) {
  return year * 12 + (month - 1);
}

function fromMonthIndex(index) {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return { year, month };
}

function showFeedback(element, type, message) {
  if (!element) return;
  element.classList.remove('is-error', 'is-success', 'is-info', 'is-visible');
  if (!message) return;
  element.classList.add('is-visible', `is-${type}`);
  element.textContent = message;
}

let toastTimer = null;
function toast(message) {
  const element = $('#toast');
  if (!element) return;
  element.textContent = message;
  element.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => element.classList.remove('is-visible'), 3600);
}

function setButtonBusy(button, busy, label = 'Please wait…') {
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

function readStore(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage may be unavailable */
  }
}

function removeStore(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readSession(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function scrollToBooking() {
  const target = $('#book');
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* --------------------------------------------------------------------------
   Site shell: navigation, reveal, scroll state
   -------------------------------------------------------------------------- */

function initNavigation() {
  const toggle = $('#nav-toggle');
  const nav = $('#main-nav');
  const backdrop = $('#nav-backdrop');

  const closeMenu = () => {
    if (!toggle || !nav) return;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open menu');
    nav.classList.remove('is-open');
    if (backdrop) {
      backdrop.classList.remove('is-open');
      backdrop.hidden = true;
    }
    document.body.classList.remove('menu-open');
  };

  const openMenu = () => {
    if (!toggle || !nav) return;
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'Close menu');
    nav.classList.add('is-open');
    if (backdrop) {
      backdrop.hidden = false;
      requestAnimationFrame(() => backdrop.classList.add('is-open'));
    }
    document.body.classList.add('menu-open');
  };

  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      if (toggle.getAttribute('aria-expanded') === 'true') closeMenu();
      else openMenu();
    });
    $$('.nav-link, .nav-mobile-cta', nav).forEach((link) =>
      link.addEventListener('click', closeMenu)
    );
    if (backdrop) backdrop.addEventListener('click', closeMenu);
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeMenu();
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 860) closeMenu();
    });
  }

  const header = $('#site-header');
  const floating = $('#floating-book');
  const blockers = new Set();
  const blockerElements = [$('#book'), $('.site-footer')].filter(Boolean);
  const updateFloating = () => {
    if (!floating) return;
    const paymentView = $('#payment-view');
    const allowed =
      window.scrollY > 520 &&
      blockers.size === 0 &&
      (!paymentView || paymentView.hidden);
    floating.classList.toggle('is-visible', allowed);
  };
  const onScroll = () => {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
    updateFloating();
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  if ('IntersectionObserver' in window && blockerElements.length) {
    const blockerObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) blockers.add(entry.target);
          else blockers.delete(entry.target);
        });
        updateFloating();
      },
      { threshold: 0.01 }
    );
    blockerElements.forEach((element) => blockerObserver.observe(element));
  }

  if (floating) {
    floating.addEventListener('click', scrollToBooking);
  }

  const sections = ['home', 'services', 'about', 'book', 'stories', 'faq', 'contact']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if ('IntersectionObserver' in window && sections.length) {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (!visible) return;
        $$('.nav-link').forEach((link) => {
          const active = link.getAttribute('href') === `#${visible.target.id}`;
          link.classList.toggle('is-active', active);
        });
      },
      { rootMargin: '-38% 0px -52% 0px', threshold: [0, 0.2, 0.6] }
    );
    sections.forEach((section) => observer.observe(section));
  }

  const footerYear = $('#footer-year');
  if (footerYear) footerYear.textContent = String(new Date().getFullYear());
}

function initReveal() {
  const elements = $$('.reveal');
  if (!elements.length) return;
  if (!('IntersectionObserver' in window)) {
    elements.forEach((element) => element.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
  );
  elements.forEach((element) => observer.observe(element));
}

/* --------------------------------------------------------------------------
   Services
   -------------------------------------------------------------------------- */

function renderServices() {
  const grid = $('#services-grid');
  if (!grid) return;
  if (!state.services.length) {
    grid.innerHTML =
      '<p class="slot-empty">Our service menu is taking a moment to load. Please refresh the page or call the studio.</p>';
    return;
  }

  grid.innerHTML = state.services
    .map((service, index) => {
      const featured = Boolean(service.featured) || index === 0;
      return `
        <article class="service-card${featured ? ' is-featured' : ''}">
          <div class="service-card-media">
            <img src="${escapeHtml(service.image)}" alt="${escapeHtml(service.name)} by Niba Artistry" width="900" height="675" loading="lazy" />
            ${featured ? '<span class="service-card-badge">Studio signature</span>' : ''}
            <span class="service-card-price">${money(service.price)} <small>onwards</small></span>
          </div>
          <div class="service-card-body">
            <span class="service-card-category">${escapeHtml(service.category)}</span>
            <h3>${escapeHtml(service.name)}</h3>
            <p class="service-card-tagline">${escapeHtml(service.tagline)}</p>
            <div class="service-card-meta">
              <span>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M12 7v5l3.5 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
                ${formatDuration(service.durationMin)}
              </span>
              <span>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 20 6v6c0 4.8-3.4 7.8-8 9-4.6-1.2-8-4.2-8-9V6l8-3Z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="m8.5 11.5 2.4 2.4 4.6-4.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                ${money(service.deposit)} deposit
              </span>
            </div>
            <div class="service-card-actions">
              <button class="service-details-btn" type="button" data-service-details="${escapeHtml(service.slug)}">View details</button>
              <button class="btn btn-gold service-book-btn" type="button" data-book-service="${escapeHtml(service.slug)}">Book this</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  grid.setAttribute('aria-busy', 'false');
  bindServiceCardActions();
}

function findService(slug) {
  return state.services.find((service) => service.slug === slug) || null;
}

function bindServiceCardActions() {
  $$('[data-book-service]').forEach((button) => {
    button.addEventListener('click', () => {
      const slug = button.dataset.bookService;
      const service = findService(slug);
      if (!service) return;
      selectService(slug);
      scrollToBooking();
      showStep(2);
    });
  });
  $$('[data-service-details]').forEach((button) => {
    button.addEventListener('click', () => openServiceDialog(button.dataset.serviceDetails));
  });
  $$('[data-footer-service]').forEach((link) => {
    link.addEventListener('click', () => {
      const slug = link.dataset.footerService;
      if (findService(slug)) {
        selectService(slug);
        showStep(1);
      }
    });
  });
}

function populateServiceSelect() {
  const select = $('#booking-service');
  if (!select) return;
  select.innerHTML =
    '<option value="">Select a service…</option>' +
    state.services
      .map(
        (service) =>
          `<option value="${escapeHtml(service.slug)}">${escapeHtml(service.name)} — ${money(service.price)}</option>`
      )
      .join('');
}

function updateServiceQuickView() {
  const host = $('#service-quick-view');
  const button = $('#to-step-2');
  const service = state.bookingService;
  if (!host) return;
  if (!service) {
    host.hidden = true;
    host.innerHTML = '';
    if (button) button.disabled = true;
    return;
  }
  host.hidden = false;
  host.innerHTML = `
    <img src="${escapeHtml(service.image)}" alt="" width="124" height="124" />
    <div>
      <strong>${escapeHtml(service.name)}</strong>
      <span>${formatDuration(service.durationMin)} in the chair · ${service.depositPercent}% deposit (${money(service.deposit)})</span>
    </div>
    <b>${money(service.price)}</b>
  `;
  if (button) button.disabled = false;
}

function selectService(slug) {
  const service = findService(slug);
  if (!service) return;
  const select = $('#booking-service');
  if (select) select.value = slug;
  const changed = !state.bookingService || state.bookingService.slug !== slug;
  state.bookingService = service;
  updateServiceQuickView();
  if (changed) {
    state.selectedDate = null;
    state.selectedSlot = null;
    state.checkedSlot = null;
    state.monthView = null;
    state.monthData = null;
    const continueButton = $('#to-step-3');
    if (continueButton) continueButton.disabled = true;
    const slotList = $('#slot-list');
    if (slotList) {
      slotList.innerHTML = '<p class="slot-empty">Select an available date to see times. All times are IST.</p>';
    }
    const dateLabel = $('#selected-date-label');
    if (dateLabel) dateLabel.textContent = 'Select a date above';
    refreshNextAvailability(service.slug);
  }
}

function openServiceDialog(slug) {
  const service = findService(slug);
  const dialog = $('#service-dialog');
  if (!service || !dialog) return;
  const image = $('#service-dialog-image');
  if (image) {
    image.src = service.image;
    image.alt = `${service.name} by Niba Artistry`;
  }
  const category = $('#service-dialog-category');
  if (category) category.textContent = service.category;
  const title = $('#service-dialog-title');
  if (title) title.textContent = service.name;
  const tagline = $('#service-dialog-tagline');
  if (tagline) tagline.textContent = service.tagline;
  const description = $('#service-dialog-description');
  if (description) description.textContent = service.description;
  const includes = $('#service-dialog-includes');
  if (includes) {
    includes.innerHTML = service.includes.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  }
  const ideal = $('#service-dialog-ideal');
  if (ideal) ideal.textContent = service.idealFor;
  const duration = $('#service-dialog-duration');
  if (duration) duration.textContent = formatDuration(service.durationMin);
  const price = $('#service-dialog-price');
  if (price) price.textContent = money(service.price);
  const deposit = $('#service-dialog-deposit');
  if (deposit) deposit.textContent = `${money(service.deposit)} (${service.depositPercent}%)`;
  const bookButton = $('#service-dialog-book');
  if (bookButton) bookButton.dataset.slug = service.slug;

  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

async function refreshNextAvailability(slug) {
  const heroDate = $('#hero-next-date');
  const heroTime = $('#hero-next-time');
  const bookingDate = $('#booking-next-available');
  const bookingTime = $('#booking-next-time');
  const service = findService(slug);
  [heroDate, bookingDate].forEach((element) => {
    if (element) element.textContent = 'Checking the calendar…';
  });
  try {
    const data = await api.next(slug);
    if (data.next) {
      const label = data.next.dayLabel;
      const time = `${data.next.slot.startLabel}`;
      if (heroDate) heroDate.textContent = label;
      if (heroTime) heroTime.textContent = `${time} · ${service ? service.name : 'appointment'}`;
      if (bookingDate) bookingDate.textContent = data.next.fullLabel;
      if (bookingTime) bookingTime.textContent = time;
    } else {
      if (heroDate) heroDate.textContent = 'Enquire for your date';
      if (heroTime) heroTime.textContent = 'Message us — we will find a way';
      if (bookingDate) bookingDate.textContent = 'No open slots online right now';
      if (bookingTime) bookingTime.textContent = '';
    }
  } catch {
    if (heroDate) heroDate.textContent = 'Check the calendar below';
    if (heroTime) heroTime.textContent = '';
    if (bookingDate) bookingDate.textContent = 'Choose your date below';
    if (bookingTime) bookingTime.textContent = '';
  }
}

/* --------------------------------------------------------------------------
   Booking wizard
   -------------------------------------------------------------------------- */

function showStep(step) {
  state.step = step;
  $$('.booking-step').forEach((section) => {
    section.hidden = Number(section.dataset.step) !== step;
  });
  $$('[data-step-indicator]').forEach((item) => {
    const itemStep = Number(item.dataset.stepIndicator);
    item.classList.toggle('is-active', itemStep === step);
    item.classList.toggle('is-complete', itemStep < step);
    if (itemStep === step) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });

  if (step === 2) ensureCalendar();

  const widget = $('#booking-widget');
  if (widget && window.innerWidth <= 980) {
    const rect = widget.getBoundingClientRect();
    if (rect.top < 60 || rect.top > window.innerHeight - 120) {
      widget.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function ensureCalendar() {
  if (!state.bookingService || !state.config) return;
  const serviceChanged =
    !state.monthData || state.monthData.service?.slug !== state.bookingService.slug;
  if (serviceChanged) {
    const parts = parseDateParts(state.config.today);
    state.selectedDate = null;
    state.selectedSlot = null;
    loadMonth(parts.year, parts.month);
  }
}

function updateCalendarNav() {
  const previous = $('#calendar-prev');
  const next = $('#calendar-next');
  if (!state.monthView || !state.config) return;
  const today = parseDateParts(state.config.today);
  const minIndex = monthIndex(today.year, today.month);
  const maxDate = new Date(
    Date.UTC(today.year, today.month - 1, today.day) + state.config.maxAdvanceDays * 86400000
  );
  const maxIndex = monthIndex(maxDate.getUTCFullYear(), maxDate.getUTCMonth() + 1);
  const current = monthIndex(state.monthView.year, state.monthView.month);
  if (previous) previous.disabled = current <= minIndex;
  if (next) next.disabled = current >= maxIndex;
}

async function loadMonth(year, month) {
  if (!state.bookingService) return;
  const grid = $('#calendar-grid');
  const title = $('#calendar-title');
  if (title) title.textContent = formatMonthTitle(year, month);
  if (grid) {
    grid.innerHTML = '<p class="calendar-loading">Loading availability…</p>';
    grid.setAttribute('aria-busy', 'true');
  }
  const requestId = (state.monthRequest || 0) + 1;
  state.monthRequest = requestId;
  try {
    const data = await api.month(state.bookingService.slug, year, month);
    if (requestId !== state.monthRequest) return;
    state.monthView = { year, month };
    state.monthData = data;
    state.selectedDate = null;
    state.selectedSlot = null;
    const continueButton = $('#to-step-3');
    if (continueButton) continueButton.disabled = true;
    renderCalendar();
    updateCalendarNav();
  } catch (error) {
    if (requestId !== state.monthRequest) return;
    if (grid) {
      grid.innerHTML = `<p class="calendar-loading">${escapeHtml(error.message || 'Availability could not be loaded.')} <button type="button" class="inline-link" id="calendar-retry">Try again</button></p>`;
      const retry = $('#calendar-retry');
      if (retry) retry.addEventListener('click', () => loadMonth(year, month));
    }
  } finally {
    if (grid) grid.setAttribute('aria-busy', 'false');
  }
}

function renderCalendar() {
  const grid = $('#calendar-grid');
  const title = $('#calendar-title');
  if (!grid || !state.monthData || !state.monthView) return;
  const data = state.monthData;
  if (title) title.textContent = formatMonthTitle(state.monthView.year, state.monthView.month);

  const cells = [];
  for (let index = 0; index < data.firstWeekday; index += 1) {
    cells.push('<span class="calendar-day is-empty" aria-hidden="true"></span>');
  }

  for (const day of data.days) {
    const selected = day.date === state.selectedDate;
    const classes = ['calendar-day'];
    if (day.available) classes.push('is-available');
    else classes.push('is-unavailable');
    if (day.date === (state.config && state.config.today)) classes.push('is-today');
    if (selected) classes.push('is-selected');
    const status = day.available
      ? `${day.slotCount} time${day.slotCount === 1 ? '' : 's'} available`
      : day.closed
        ? 'closed'
        : 'fully booked';
    cells.push(
      `<button type="button" class="${classes.join(' ')}" data-date="${day.date}" aria-label="${escapeHtml(`${day.label}, ${status}`)}" title="${escapeHtml(day.message || status)}" aria-pressed="${selected}" ${day.available ? '' : 'disabled'}>${Number(day.date.slice(-2))}</button>`
    );
  }

  grid.innerHTML = cells.join('');
  $$('.calendar-day[data-date]', grid).forEach((button) => {
    button.addEventListener('click', () => {
      const day = data.days.find((item) => item.date === button.dataset.date);
      if (day && day.available) selectDate(day);
    });
  });
}

async function selectDate(day) {
  state.selectedDate = day.date;
  state.selectedDateLabel = day.label;
  state.selectedSlot = null;
  state.checkedSlot = null;
  const continueButton = $('#to-step-3');
  if (continueButton) continueButton.disabled = true;
  $$('.calendar-day[data-date]').forEach((button) => {
    const selected = button.dataset.date === day.date;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  const dateLabel = $('#selected-date-label');
  if (dateLabel) dateLabel.textContent = 'Loading times…';
  await loadDay(day.date);
}

async function loadDay(date) {
  if (!state.bookingService) return;
  const list = $('#slot-list');
  const requestId = (state.dayRequest || 0) + 1;
  state.dayRequest = requestId;
  if (list) {
    list.innerHTML = '<p class="slot-empty">Loading available times…</p>';
    list.setAttribute('aria-busy', 'true');
  }
  try {
    const data = await api.day(state.bookingService.slug, date);
    if (requestId !== state.dayRequest || state.selectedDate !== date) return;
    state.selectedDateLabel = data.label;
    renderSlots(data);
  } catch (error) {
    if (requestId !== state.dayRequest) return;
    if (list) {
      list.innerHTML = `<p class="slot-empty">${escapeHtml(error.message || 'Times could not be loaded. Please choose another date.')}</p>`;
    }
    const label = $('#selected-date-label');
    if (label) label.textContent = 'Select a date above';
  } finally {
    if (list) list.setAttribute('aria-busy', 'false');
  }
}

function renderSlots(day) {
  const list = $('#slot-list');
  const label = $('#selected-date-label');
  if (label) {
    label.textContent = day.available
      ? `${day.label} · IST`
      : `${day.label} · unavailable`;
  }
  if (!list) return;
  if (!day.available || !day.slots.length) {
    list.innerHTML = `<p class="slot-empty">${escapeHtml(day.message || 'No times are available on this date. Please choose another day.')}</p>`;
    return;
  }

  list.innerHTML = day.slots
    .map(
      (slot) => `
        <button type="button" class="slot-button" data-start-min="${slot.startMin}" aria-pressed="false">
          ${escapeHtml(slot.startLabel)}
          <small>until ${escapeHtml(slot.endLabel)}</small>
        </button>
      `
    )
    .join('');

  $$('.slot-button', list).forEach((button) => {
    button.addEventListener('click', () => {
      const startMin = Number(button.dataset.startMin);
      const slot = day.slots.find((item) => item.startMin === startMin);
      if (!slot) return;
      state.selectedSlot = slot;
      state.checkedSlot = null;
      $$('.slot-button', list).forEach((item) => {
        const selected = item === button;
        item.classList.toggle('is-selected', selected);
        item.setAttribute('aria-pressed', String(selected));
      });
      const continueButton = $('#to-step-3');
      if (continueButton) continueButton.disabled = false;
      if (label) label.textContent = `${day.label} · ${slot.startLabel} – ${slot.endLabel} IST`;
    });
  });
}

function clearFieldErrors() {
  $$('[data-error-for]').forEach((element) => {
    element.textContent = '';
  });
  $$('.field.has-error').forEach((field) => field.classList.remove('has-error'));
  $$('#booking-form [aria-invalid="true"]').forEach((input) =>
    input.removeAttribute('aria-invalid')
  );
}

function setFieldError(name, message) {
  const error = $(`[data-error-for="${name}"]`);
  if (error) error.textContent = message;
  const input = {
    name: '#customer-name',
    phone: '#customer-phone',
    email: '#customer-email',
    address: '#customer-address',
    consent: '#policy-consent'
  }[name];
  const element = input ? $(input) : null;
  if (element) {
    element.setAttribute('aria-invalid', 'true');
    const field = element.closest('.field');
    if (field) field.classList.add('has-error');
  }
}

function validateCustomer() {
  clearFieldErrors();
  const nameInput = $('#customer-name');
  const phoneInput = $('#customer-phone');
  const emailInput = $('#customer-email');
  const addressInput = $('#customer-address');
  const notesInput = $('#customer-notes');
  const consentInput = $('#policy-consent');
  const locationInput = $('input[name="locationType"]:checked');

  const name = nameInput ? nameInput.value.trim() : '';
  const phone = phoneInput ? phoneInput.value.trim() : '';
  const email = emailInput ? emailInput.value.trim() : '';
  const notes = notesInput ? notesInput.value.trim() : '';
  const locationType = locationInput ? locationInput.value : 'studio';
  const address = addressInput ? addressInput.value.trim() : '';
  const consent = Boolean(consentInput && consentInput.checked);

  let firstInvalid = null;
  const issues = [];
  if (name.length < 2) {
    setFieldError('name', 'Please enter your full name.');
    issues.push(nameInput);
  }
  if (!/^[0-9+\-()\s]{7,20}$/.test(phone)) {
    setFieldError('phone', 'Please enter a valid phone number.');
    issues.push(phoneInput);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setFieldError('email', 'Please enter a valid email address.');
    issues.push(emailInput);
  }
  if (locationType === 'on-location' && address.length < 6) {
    setFieldError('address', 'Please add the venue address so we can plan travel.');
    issues.push(addressInput);
  }
  if (!consent) {
    setFieldError('consent', 'Please agree to the booking policy to continue.');
    issues.push(consentInput);
  }
  firstInvalid = issues.find(Boolean) || null;

  if (firstInvalid) {
    firstInvalid.focus({ preventScroll: true });
    const field = firstInvalid.closest('.field') || firstInvalid;
    field.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return null;
  }

  return {
    name,
    email,
    phone,
    locationType,
    address: locationType === 'on-location' ? address : '',
    notes
  };
}

function updateAddressField() {
  const selected = $('input[name="locationType"]:checked');
  const field = $('#address-field');
  const input = $('#customer-address');
  if (!field || !selected) return;
  const onLocation = selected.value === 'on-location';
  field.hidden = !onLocation;
  if (input) {
    if (onLocation) input.setAttribute('required', 'required');
    else {
      input.removeAttribute('required');
      input.value = '';
      const error = $('[data-error-for="address"]');
      if (error) error.textContent = '';
      const surrounding = input.closest('.field');
      if (surrounding) surrounding.classList.remove('has-error');
      input.removeAttribute('aria-invalid');
    }
  }
}

async function handleCheckAvailability() {
  const feedback = $('#availability-feedback');
  if (!state.bookingService) {
    showFeedback(feedback, 'error', 'Please choose a service first.');
    showStep(1);
    return;
  }
  if (!state.selectedDate || !state.selectedSlot) {
    showFeedback(feedback, 'error', 'Please choose an available date and time.');
    showStep(2);
    return;
  }
  const customer = validateCustomer();
  if (!customer) {
    showFeedback(feedback, 'error', 'Please check the highlighted details below.');
    return;
  }

  const button = $('#check-availability');
  setButtonBusy(button, true, 'Checking…');
  showFeedback(feedback, '', '');
  try {
    const result = await api.check({
      service: state.bookingService.slug,
      date: state.selectedDate,
      startMin: state.selectedSlot.startMin
    });
    if (!result.available) {
      showFeedback(
        feedback,
        'error',
        `${result.message || 'That time is no longer available.'} Please choose another time.`
      );
      state.selectedSlot = null;
      const continueButton = $('#to-step-3');
      if (continueButton) continueButton.disabled = true;
      await loadDay(state.selectedDate);
      refreshNextAvailability(state.bookingService.slug);
      return;
    }

    state.checkedSlot = {
      service: state.bookingService,
      date: state.selectedDate,
      dateLabel: state.selectedDateLabel,
      slot: result.slot || state.selectedSlot
    };
    state.lastCustomer = customer;
    fillReview(customer);
    showStep(4);
    const title = $('#booking-step-4-title');
    if (title) title.focus({ preventScroll: true });
  } catch (error) {
    showFeedback(feedback, 'error', error.message);
  } finally {
    setButtonBusy(button, false);
  }
}

function fillReview(customer) {
  const checked = state.checkedSlot;
  if (!checked) return;
  const service = checked.service;
  const slot = checked.slot;
  const image = $('#review-service-image');
  if (image) {
    image.src = service.image;
    image.alt = '';
  }
  const name = $('#review-service-name');
  if (name) name.textContent = service.name;
  const when = $('#review-datetime');
  if (when) when.textContent = `${checked.dateLabel || checked.date} · ${slot.startLabel} – ${slot.endLabel} IST`;
  const nameValue = $('#review-name');
  if (nameValue) nameValue.textContent = customer.name;
  const phoneValue = $('#review-phone');
  if (phoneValue) phoneValue.textContent = customer.phone;
  const emailValue = $('#review-email');
  if (emailValue) emailValue.textContent = customer.email;
  const location = $('#review-location');
  if (location) {
    location.textContent =
      customer.locationType === 'studio' ? 'Niba Artistry studio, Pallikaranai, Chennai' : 'On location';
  }
  const total = $('#review-total');
  if (total) total.textContent = money(service.price);
  const deposit = $('#review-deposit');
  if (deposit) deposit.textContent = money(service.deposit);
  const balance = $('#review-balance');
  if (balance) balance.textContent = money(service.price - service.deposit);
  showFeedback($('#booking-error'), '', '');
}

async function handleConfirmBooking() {
  if (!state.checkedSlot || !state.lastCustomer) {
    showStep(3);
    return;
  }
  const button = $('#confirm-booking');
  const errorBox = $('#booking-error');
  setButtonBusy(button, true, 'Holding your slot…');
  showFeedback(errorBox, '', '');
  try {
    const payload = {
      serviceSlug: state.checkedSlot.service.slug,
      date: state.checkedSlot.date,
      startMin: state.checkedSlot.slot.startMin,
      customer: state.lastCustomer
    };
    const result = await api.book(payload);
    state.currentBooking = result.booking;
    state.currentPayment = result.payment;
    state.lastCustomer = payload.customer;

    const pending = {
      reference: result.booking.reference,
      expiresAt: result.booking.holdExpiresAt,
      serviceName: result.booking.serviceName,
      dateLabel: result.booking.dateLabel,
      timeLabel: result.booking.timeLabel
    };
    state.resumePending = pending;
    writeStore(PENDING_KEY, pending);
    showResumeBar(pending);
    openPaymentView(result.booking, result.payment);
  } catch (error) {
    if (['SLOT_UNAVAILABLE', 'HOLD_EXPIRED', 'BOOKING_CONFLICT'].includes(error.code)) {
      showFeedback(
        errorBox,
        'error',
        `${error.message} Your details are saved — please choose another time.`
      );
      showStep(2);
      state.selectedSlot = null;
      state.checkedSlot = null;
      const continueButton = $('#to-step-3');
      if (continueButton) continueButton.disabled = true;
      await loadDay(state.selectedDate);
      refreshNextAvailability(state.bookingService.slug);
    } else {
      showFeedback(errorBox, 'error', error.message);
    }
  } finally {
    setButtonBusy(button, false);
  }
}

function bindBookingWizard() {
  const serviceSelect = $('#booking-service');
  if (serviceSelect) {
    serviceSelect.addEventListener('change', () => {
      if (!serviceSelect.value) {
        state.bookingService = null;
        updateServiceQuickView();
        return;
      }
      selectService(serviceSelect.value);
    });
  }

  const toStep2 = $('#to-step-2');
  if (toStep2) {
    toStep2.addEventListener('click', () => {
      if (!state.bookingService) return;
      showStep(2);
    });
  }

  const toStep3 = $('#to-step-3');
  if (toStep3) {
    toStep3.addEventListener('click', () => {
      if (!state.selectedSlot) return;
      showStep(3);
      const nameInput = $('#customer-name');
      if (nameInput) nameInput.focus({ preventScroll: true });
    });
  }

  $$('[data-back]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.back);
      if (Number.isInteger(step) && step >= 1 && step <= 4) showStep(step);
    });
  });

  const previous = $('#calendar-prev');
  const next = $('#calendar-next');
  if (previous) {
    previous.addEventListener('click', () => {
      if (!state.monthView) return;
      const target = fromMonthIndex(
        monthIndex(state.monthView.year, state.monthView.month) - 1
      );
      loadMonth(target.year, target.month);
    });
  }
  if (next) {
    next.addEventListener('click', () => {
      if (!state.monthView) return;
      const target = fromMonthIndex(
        monthIndex(state.monthView.year, state.monthView.month) + 1
      );
      loadMonth(target.year, target.month);
    });
  }

  $$('input[name="locationType"]').forEach((input) =>
    input.addEventListener('change', updateAddressField)
  );

  const checkButton = $('#check-availability');
  if (checkButton) checkButton.addEventListener('click', handleCheckAvailability);

  const confirmButton = $('#confirm-booking');
  if (confirmButton) confirmButton.addEventListener('click', handleConfirmBooking);

  updateAddressField();
}

/* --------------------------------------------------------------------------
   Payment view & holds
   -------------------------------------------------------------------------- */

function clearPending() {
  removeStore(PENDING_KEY);
  state.resumePending = null;
  hideResumeBar();
}

function hideResumeBar() {
  const bar = $('#resume-bar');
  if (bar) bar.hidden = true;
  if (state.resumeTimer) {
    window.clearInterval(state.resumeTimer);
    state.resumeTimer = null;
  }
}

function updateResumeTimer() {
  const timer = $('#resume-timer');
  const pending = state.resumePending;
  if (!pending || !timer) return;
  const remaining = new Date(pending.expiresAt).getTime() - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) {
    hideResumeBar();
    clearPending();
    if (!$('#payment-view').hidden && !state.paymentComplete) expirePaymentView();
    return;
  }
  const totalSeconds = Math.floor(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  timer.textContent = `${minutes}:${pad2(seconds)}`;
}

function showResumeBar(pending) {
  if (!pending || !pending.reference || !pending.expiresAt) return;
  if (readSession(DISMISS_KEY) === pending.reference) return;
  state.resumePending = pending;
  const bar = $('#resume-bar');
  if (!bar) return;
  bar.hidden = false;
  updateResumeTimer();
  if (state.resumeTimer) window.clearInterval(state.resumeTimer);
  state.resumeTimer = window.setInterval(updateResumeTimer, 1000);
}

function stopHoldCountdown() {
  if (state.paymentTimer) {
    window.clearInterval(state.paymentTimer);
    state.paymentTimer = null;
  }
}

function startHoldCountdown(expiresAt) {
  stopHoldCountdown();
  const timeLabel = $('#hold-timer');
  const ring = $('#hold-ring-progress');
  const holdBox = $('.payment-hold');
  const totalMs = (state.currentPayment?.holdMinutes || state.config?.holdMinutes || 15) * 60000;
  const deadline = new Date(expiresAt).getTime();

  const tick = () => {
    const remaining = deadline - Date.now();
    if (!Number.isFinite(remaining)) return;
    if (remaining <= 0) {
      stopHoldCountdown();
      if (timeLabel) timeLabel.textContent = '0:00';
      expirePaymentView();
      return;
    }
    const totalSeconds = Math.floor(remaining / 1000);
    if (timeLabel) {
      timeLabel.textContent = `${Math.floor(totalSeconds / 60)}:${pad2(totalSeconds % 60)}`;
    }
    if (ring) {
      const ratio = Math.min(1, Math.max(0, remaining / totalMs));
      const circumference = 47.1;
      ring.setAttribute('stroke-dashoffset', String(circumference * (1 - ratio)));
    }
    if (holdBox) holdBox.classList.toggle('is-urgent', remaining < 120000);
  };

  tick();
  state.paymentTimer = window.setInterval(tick, 1000);
}

function renderPaymentSummary() {
  const booking = state.currentBooking;
  const payment = state.currentPayment;
  if (!booking || !payment) return;
  const service = state.services.find((item) => item.id === booking.serviceId) || null;
  const image = $('#pay-service-image');
  if (image) {
    image.src = service ? service.image : '/assets/service-bridal.jpg';
    image.alt = '';
  }
  const category = $('#pay-service-category');
  if (category) category.textContent = service ? service.category : 'Your appointment';
  const name = $('#pay-service-name');
  if (name) name.textContent = booking.serviceName;
  const date = $('#pay-date');
  if (date) date.textContent = booking.dateLabel || booking.date;
  const time = $('#pay-time');
  if (time) time.textContent = `${booking.timeLabel} IST`;
  const location = $('#pay-location');
  if (location) {
    location.textContent =
      booking.locationType === 'studio' ? 'Niba Artistry studio, Pallikaranai, Chennai' : 'On location';
  }
  const customer = $('#pay-customer');
  if (customer) customer.textContent = booking.customer?.name || 'Guest';
  const reference = $('#pay-reference');
  if (reference) reference.textContent = booking.reference;
  const total = $('#pay-total');
  if (total) total.textContent = money(booking.totals.total);
  const deposit = $('#pay-deposit');
  if (deposit) deposit.textContent = money(booking.totals.deposit);
  const balance = $('#pay-balance');
  if (balance) balance.textContent = money(booking.totals.balance);
  $$('[data-pay-amount]').forEach((element) => {
    element.textContent = money(booking.totals.deposit);
  });
  const upiId = $('#upi-id');
  if (upiId && payment.upiId) upiId.textContent = payment.upiId;
  const qr = $('#upi-qr');
  if (qr && payment.qrUrl) {
    qr.src = payment.qrUrl;
    qr.alt = `UPI QR code for the ${booking.serviceName} demo deposit`;
  }
  if (qr && !payment.qrUrl) qr.removeAttribute('src');
}

function activatePaymentTab(name) {
  $$('.payment-tab').forEach((tab) => {
    const active = tab.dataset.payTab === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.setAttribute('tabindex', active ? '0' : '-1');
  });
  $$('.payment-panel').forEach((panel) => {
    panel.hidden = panel.id !== `panel-${name}`;
  });
}

function setPaymentModeView() {
  const payment = state.currentPayment;
  const sandbox = (payment?.mode || state.config?.paymentMode) === 'sandbox';
  const sandboxBanner = $('#sandbox-banner');
  if (sandboxBanner) sandboxBanner.hidden = !sandbox;
  const tabs = $('#payment-tabs');
  if (tabs) tabs.hidden = !sandbox;
  $$('.payment-panel').forEach((panel) => {
    panel.hidden = true;
  });
  const payArea = $('#payment-pay-area');
  if (payArea) payArea.hidden = false;
  const success = $('#payment-success');
  if (success) success.hidden = true;
  const expired = $('#payment-expired');
  if (expired) expired.hidden = true;
  showFeedback($('#payment-feedback'), '', '');

  if (sandbox) {
    activatePaymentTab('upi');
    const cardNumber = $('#card-number');
    const expiry = $('#card-expiry');
    const cvv = $('#card-cvv');
    const cardName = $('#card-name');
    if (cardNumber && !cardNumber.value) cardNumber.value = '4242 4242 4242 4242';
    if (expiry && !expiry.value) expiry.value = '12 / 30';
    if (cvv && !cvv.value) cvv.value = '123';
    if (cardName && !cardName.value) cardName.value = 'Demo Guest';
  } else {
    $$('.payment-panel').forEach((panel) => {
      panel.hidden = true;
    });
    const razorpayPanel = $('#panel-razorpay');
    if (razorpayPanel) razorpayPanel.hidden = false;
  }
}

function openPaymentView(booking, payment) {
  const view = $('#payment-view');
  if (!view) return;
  state.currentBooking = booking;
  state.currentPayment = payment;
  state.paymentComplete = false;
  state.previousFocus = document.activeElement;
  renderPaymentSummary();
  setPaymentModeView();
  resetHoldPanel();
  hideResumeBar();
  view.hidden = false;
  view.setAttribute('aria-hidden', 'false');
  view.scrollTop = 0;
  document.body.classList.add('has-overlay');
  if (booking.status === 'pending') startHoldCountdown(booking.holdExpiresAt);
  else stopHoldCountdown();
  const close = $('#payment-close');
  if (close) close.focus({ preventScroll: true });
}

function resetHoldPanel() {
  stopHoldCountdown();
  const hold = $('#payment-hold');
  if (!hold) return;
  hold.classList.remove('is-complete', 'is-urgent');
  const copy = $('#hold-copy');
  if (copy) {
    copy.innerHTML =
      '<span>Your slot is held for</span><strong id="hold-timer">15:00</strong><span>Complete payment before the timer ends.</span>';
  }
  const ring = $('.hold-ring', hold);
  if (ring) {
    ring.innerHTML =
      '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="2" /><circle id="hold-ring-progress" cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="47.1" stroke-dashoffset="0" transform="rotate(-90 10 10)" /></svg>';
  }
}

function markHoldConfirmed(booking, sandbox) {
  stopHoldCountdown();
  const hold = $('#payment-hold');
  if (!hold) return;
  hold.classList.remove('is-urgent');
  hold.classList.add('is-complete');
  const copy = $('#hold-copy');
  if (copy) {
    copy.innerHTML = `<span>Deposit paid${sandbox ? ' (demo)' : ''}</span><strong>Booking confirmed</strong><span>Reference ${escapeHtml(booking.reference)}</span>`;
  }
  const ring = $('.hold-ring', hold);
  if (ring) {
    ring.innerHTML =
      '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="2" /><path d="m6.6 10.3 2.2 2.2 4.7-4.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
  }
}

function closePaymentView() {
  const view = $('#payment-view');
  if (!view || view.hidden) return;
  stopHoldCountdown();
  view.hidden = true;
  view.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('has-overlay');
  if (state.paymentComplete) {
    clearPending();
    state.currentBooking = null;
    state.currentPayment = null;
  } else if (state.resumePending) {
    showResumeBar(state.resumePending);
  }
  if (state.previousFocus && typeof state.previousFocus.focus === 'function') {
    state.previousFocus.focus({ preventScroll: true });
  }
  state.previousFocus = null;
}

function expirePaymentView() {
  const payArea = $('#payment-pay-area');
  const success = $('#payment-success');
  const expired = $('#payment-expired');
  const sandbox = $('#sandbox-banner');
  const tabs = $('#payment-tabs');
  if (payArea) payArea.hidden = true;
  if (success) success.hidden = true;
  if (expired) expired.hidden = false;
  if (sandbox) sandbox.hidden = true;
  if (tabs) tabs.hidden = true;
  if (!state.paymentComplete) {
    state.resumePending = null;
    removeStore(PENDING_KEY);
    hideResumeBar();
  }
  const rebook = $('#rebook-button');
  if (rebook) rebook.focus({ preventScroll: true });
}

function showPaymentError(message) {
  const feedback = $('#payment-feedback');
  showFeedback(feedback, 'error', message);
  if (feedback) feedback.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function handleSandboxPayment(method, button) {
  if (!state.currentBooking || state.busy) return;
  const booking = state.currentBooking;
  if (booking.holdExpiresAt && new Date(booking.holdExpiresAt).getTime() <= Date.now()) {
    expirePaymentView();
    return;
  }
  state.busy = true;
  setButtonBusy(button, true, 'Confirming demo payment…');
  showFeedback($('#payment-feedback'), '', '');
  try {
    const result = await api.sandboxPay({ reference: booking.reference, method });
    completePayment(result.booking, true, result.message);
  } catch (error) {
    if (['HOLD_EXPIRED', 'PAYMENT_WINDOW_CLOSED', 'NOT_PENDING'].includes(error.code)) {
      expirePaymentView();
    } else {
      showPaymentError(error.message);
    }
  } finally {
    state.busy = false;
    setButtonBusy(button, false);
  }
}

let razorpayLoader = null;

function loadRazorpayScript() {
  if (window.Razorpay) return Promise.resolve();
  if (razorpayLoader) return razorpayLoader;
  razorpayLoader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      razorpayLoader = null;
      reject(new Error('Razorpay checkout could not be loaded. Please check your connection.'));
    };
    document.head.appendChild(script);
  });
  return razorpayLoader;
}

async function handleRazorpayPayment(button) {
  if (!state.currentBooking || state.busy) return;
  state.busy = true;
  setButtonBusy(button, true, 'Opening secure checkout…');
  showFeedback($('#payment-feedback'), '', '');
  try {
    const orderResult = await api.razorpayOrder(state.currentBooking.reference);
    state.currentPayment = orderResult.payment;
    renderPaymentSummary();
    await loadRazorpayScript();

    const booking = state.currentBooking;
    const keyId = state.currentPayment.keyId || state.config.razorpayKeyId;
    if (!keyId) throw new Error('Payment keys are not configured. Please contact the studio.');
    const customer = state.lastCustomer || {};
    const options = {
      key: keyId,
      amount: Math.round(booking.totals.deposit * 100),
      currency: state.currentPayment.currency || 'INR',
      name: 'Niba Artistry',
      description: `${booking.serviceName} · booking deposit`,
      order_id: state.currentPayment.razorpayOrderId,
      prefill: {
        name: customer.name || booking.customer?.name || '',
        email: customer.email || '',
        contact: customer.phone || ''
      },
      notes: {
        reference: booking.reference,
        service: booking.serviceName
      },
      theme: { color: '#2a1020' },
      modal: {
        ondismiss: () => {
          state.busy = false;
          setButtonBusy(button, false);
          showFeedback(
            $('#payment-feedback'),
            'info',
            'Checkout was closed before payment. Your slot is still held until the timer runs out.'
          );
        }
      },
      handler: async (response) => {
        showFeedback($('#payment-feedback'), 'info', 'Verifying your payment…');
        try {
          const verified = await api.razorpayVerify({
            reference: booking.reference,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature
          });
          completePayment(verified.booking, false, verified.message, verified.needsReview);
        } catch (error) {
          state.busy = false;
          setButtonBusy(button, false);
          showPaymentError(
            `${error.message} If money was debited, please contact the studio with reference ${booking.reference}.`
          );
        }
      }
    };

    const checkout = new window.Razorpay(options);
    checkout.on('payment.failed', (response) => {
      state.busy = false;
      setButtonBusy(button, false);
      const description =
        response?.error?.description || 'The payment could not be completed. Please try again.';
      showPaymentError(description);
    });
    checkout.open();
    state.busy = false;
    setButtonBusy(button, false);
  } catch (error) {
    state.busy = false;
    setButtonBusy(button, false);
    showPaymentError(error.message);
  }
}

function completePayment(booking, sandbox, message, needsReview = false) {
  state.paymentComplete = true;
  state.currentBooking = booking;
  stopHoldCountdown();
  markHoldConfirmed(booking, sandbox);
  clearPending();
  const payArea = $('#payment-pay-area');
  const success = $('#payment-success');
  const expired = $('#payment-expired');
  const banner = $('#sandbox-banner');
  if (payArea) payArea.hidden = true;
  if (expired) expired.hidden = true;
  if (banner) banner.hidden = true;
  if (success) {
    success.hidden = false;
    success.setAttribute('tabindex', '-1');
  }

  const reference = $('#success-reference');
  if (reference) reference.textContent = booking.reference;
  const service = $('#success-service');
  if (service) service.textContent = booking.serviceName;
  const when = $('#success-when');
  if (when) {
    when.textContent = `${booking.dateLabel} · ${booking.timeLabel} IST`;
  }
  const deposit = $('#success-deposit');
  if (deposit) {
    deposit.textContent = `${money(booking.totals.deposit)}${sandbox ? ' (demo)' : ''}`;
  }
  const balance = $('#success-balance');
  if (balance) balance.textContent = money(booking.totals.balance);
  const messageElement = $('#success-message');
  if (messageElement) {
    messageElement.textContent = needsReview
      ? 'Your payment was received, but the studio needs to double-check this time slot. Niba will contact you shortly to confirm.'
      : message ||
        'Your appointment is confirmed. A confirmation with all the details is on its way.';
  }
  const note = $('#success-note');
  if (note) {
    note.textContent = sandbox
      ? 'Demo checkout: no money was collected. This booking confirms the flow end to end. Please arrive 5–10 minutes early.'
      : 'We cannot wait to meet you. Please arrive 5–10 minutes early, with clean, moisturised skin and dry hair.';
  }

  updateWhatsAppLink(booking);
  const view = $('#payment-view');
  if (view) view.scrollTop = 0;
  if (success) success.focus({ preventScroll: true });
  refreshNextAvailability(booking.serviceSlug || state.bookingService?.slug || 'bridal-artistry');
}

function updateWhatsAppLink(booking) {
  const link = $('#whatsapp-confirmation');
  if (!link) return;
  const text = `I've booked ${booking.serviceName} with Niba Artistry on ${booking.dateLabel} at ${booking.timeLabel} IST. Reference ${booking.reference}.`;
  link.href = `https://wa.me/919840480868?text=${encodeURIComponent(text)}`;
}

function toIcsStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function downloadCalendarFile() {
  const booking = state.currentBooking;
  if (!booking) return;
  const parts = parseDateParts(booking.date);
  if (!parts.year) return;
  const start = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day, 0, booking.startMin - IST_OFFSET_MIN)
  );
  const end = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day, 0, booking.endMin - IST_OFFSET_MIN)
  );
  const location =
    booking.locationType === 'studio'
      ? state.config?.business?.address || 'Niba Artistry, Pallikaranai, Chennai'
      : state.lastCustomer?.address || 'Venue to be confirmed';
  const description = `Appointment reference ${booking.reference}. Deposit paid: ${money(
    booking.totals.deposit
  )}. Balance at studio: ${money(booking.totals.balance)}. Please arrive 5-10 minutes early.`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Niba Artistry//Booking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${booking.reference}@nibaartistry.com`,
    `DTSTAMP:${toIcsStamp(new Date())}`,
    `DTSTART:${toIcsStamp(start)}`,
    `DTEND:${toIcsStamp(end)}`,
    `SUMMARY:${`Niba Artistry — ${booking.serviceName}`.replace(/\n/g, ' ')}`,
    `DESCRIPTION:${description.replace(/\n/g, '\\n')}`,
    `LOCATION:${location.replace(/\n/g, ' ')}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    'DESCRIPTION:Niba Artistry appointment reminder',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
  const blob = new Blob([lines], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `niba-artistry-${booking.reference}.ics`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function resumePendingPayment() {
  const pending = state.resumePending || readStore(PENDING_KEY);
  if (!pending || !pending.reference) return;
  const button = $('#resume-payment');
  setButtonBusy(button, true, 'Opening…');
  try {
    const result = await api.booking(pending.reference);
    const booking = result.booking;
    if (booking.status === 'confirmed' || booking.status === 'completed') {
      state.currentBooking = booking;
      state.currentPayment = result.payment;
      state.lastCustomer = null;
      openPaymentView(booking, result.payment);
      completePayment(booking, booking.paymentMode === 'sandbox', 'Your appointment is confirmed.');
      return;
    }
    if (booking.status !== 'pending') {
      clearPending();
      toast('That hold has expired. Please choose a new date.');
      showStep(2);
      scrollToBooking();
      return;
    }
    openPaymentView(booking, result.payment);
  } catch (error) {
    if (error.status === 404) clearPending();
    toast(error.message || 'We could not reopen your booking. Please try again.');
  } finally {
    setButtonBusy(button, false);
  }
}

function bindPaymentControls() {
  const close = $('#payment-close');
  if (close) close.addEventListener('click', closePaymentView);

  $('#payment-tabs')?.addEventListener('click', (event) => {
    const tab = event.target.closest('.payment-tab');
    if (!tab) return;
    activatePaymentTab(tab.dataset.payTab);
  });

  $('#upi-paid')?.addEventListener('click', (event) => {
    handleSandboxPayment('upi', event.currentTarget);
  });

  $('#netbanking-pay')?.addEventListener('click', (event) => {
    handleSandboxPayment('netbanking', event.currentTarget);
  });

  const cardForm = $('#card-form');
  if (cardForm) {
    cardForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const number = $('#card-number')?.value.replace(/\s/g, '') || '';
      const expiry = $('#card-expiry')?.value.trim() || '';
      const cvv = $('#card-cvv')?.value.trim() || '';
      const error = $('#card-error');
      if (!/^\d{12,19}$/.test(number)) {
        if (error) error.textContent = 'Enter any 16-digit test card number.';
        return;
      }
      if (!/^\d{2}\s*\/\s*\d{2}$/.test(expiry)) {
        if (error) error.textContent = 'Enter a test expiry date in MM / YY format.';
        return;
      }
      if (!/^\d{3,4}$/.test(cvv)) {
        if (error) error.textContent = 'Enter a 3-digit test CVV.';
        return;
      }
      if (error) error.textContent = '';
      handleSandboxPayment('card', $('#card-pay'));
    });
  }

  $('#card-expiry')?.addEventListener('input', (event) => {
    const digits = event.target.value.replace(/\D/g, '').slice(0, 4);
    event.target.value =
      digits.length > 2 ? `${digits.slice(0, 2)} / ${digits.slice(2)}` : digits;
  });
  $('#card-number')?.addEventListener('input', (event) => {
    const digits = event.target.value.replace(/\D/g, '').slice(0, 19);
    event.target.value = digits.replace(/(\d{4})(?=\d)/g, '$1 ');
  });
  $('#card-cvv')?.addEventListener('input', (event) => {
    event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4);
  });

  $('#razorpay-pay')?.addEventListener('click', (event) => {
    handleRazorpayPayment(event.currentTarget);
  });

  $('#copy-upi')?.addEventListener('click', async () => {
    const upi = $('#upi-id');
    if (!upi) return;
    try {
      await navigator.clipboard.writeText(upi.textContent.trim());
      toast('Demo UPI ID copied.');
    } catch {
      toast(`Demo UPI ID: ${upi.textContent.trim()}`);
    }
  });

  $('#rebook-button')?.addEventListener('click', () => {
    closePaymentView();
    state.selectedSlot = null;
    state.checkedSlot = null;
    showStep(2);
    scrollToBooking();
  });

  $('#success-done')?.addEventListener('click', closePaymentView);
  $('#download-ics')?.addEventListener('click', downloadCalendarFile);
  $('#resume-payment')?.addEventListener('click', resumePendingPayment);
  $('#resume-dismiss')?.addEventListener('click', () => {
    if (state.resumePending) writeSession(DISMISS_KEY, state.resumePending.reference);
    hideResumeBar();
  });

  window.addEventListener('beforeunload', (event) => {
    if (
      state.currentBooking &&
      state.currentBooking.status === 'pending' &&
      !state.paymentComplete
    ) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

/* --------------------------------------------------------------------------
   Dialogs
   -------------------------------------------------------------------------- */

function closeServiceDialog() {
  const dialog = $('#service-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function closePolicyDialog() {
  const dialog = $('#policy-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function initDialogs() {
  const serviceDialog = $('#service-dialog');
  if (serviceDialog) {
    $$('[data-close-service]').forEach((button) =>
      button.addEventListener('click', closeServiceDialog)
    );
    serviceDialog.addEventListener('click', (event) => {
      if (event.target === serviceDialog) closeServiceDialog();
    });
    const bookButton = $('#service-dialog-book');
    if (bookButton) {
      bookButton.addEventListener('click', () => {
        const slug = bookButton.dataset.slug;
        closeServiceDialog();
        if (slug && findService(slug)) {
          selectService(slug);
          showStep(2);
          scrollToBooking();
        }
      });
    }
  }

  const policyDialog = $('#policy-dialog');
  if (policyDialog) {
    $$('[data-open-policy], #open-policy').forEach((button) =>
      button.addEventListener('click', () => {
        if (typeof policyDialog.showModal === 'function') policyDialog.showModal();
        else policyDialog.setAttribute('open', '');
      })
    );
    $$('[data-close-policy]').forEach((button) =>
      button.addEventListener('click', closePolicyDialog)
    );
    policyDialog.addEventListener('click', (event) => {
      if (event.target === policyDialog) closePolicyDialog();
    });
  }
}

/* --------------------------------------------------------------------------
   Contact form
   -------------------------------------------------------------------------- */

function initContactForm() {
  const form = $('#contact-form');
  if (!form) return;
  const feedback = $('#contact-feedback');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const nameInput = $('#contact-name');
    const emailInput = $('#contact-email');
    const phoneInput = $('#contact-phone');
    const subjectInput = $('#contact-subject');
    const messageInput = $('#contact-message');
    const submit = $('#contact-submit');

    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const phone = phoneInput.value.trim();
    const subject = subjectInput.value;
    const message = messageInput.value.trim();

    [nameInput, emailInput, messageInput].forEach((input) =>
      input.removeAttribute('aria-invalid')
    );
    let firstInvalid = null;
    if (name.length < 2) {
      nameInput.setAttribute('aria-invalid', 'true');
      firstInvalid = firstInvalid || nameInput;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      emailInput.setAttribute('aria-invalid', 'true');
      firstInvalid = firstInvalid || emailInput;
    }
    if (message.length < 10) {
      messageInput.setAttribute('aria-invalid', 'true');
      firstInvalid = firstInvalid || messageInput;
    }
    if (firstInvalid) {
      showFeedback(
        feedback,
        'error',
        'Please add your name, a valid email address and a little more detail about your enquiry.'
      );
      firstInvalid.focus({ preventScroll: true });
      return;
    }

    setButtonBusy(submit, true, 'Sending…');
    showFeedback(feedback, '', '');
    try {
      const result = await api.contact({ name, email, phone, subject, message });
      showFeedback(
        feedback,
        'success',
        result.message || 'Thank you for writing to us. We will reply within one business day.'
      );
      form.reset();
      toast('Your enquiry has been sent to the studio.');
    } catch (error) {
      showFeedback(feedback, 'error', error.message);
    } finally {
      setButtonBusy(submit, false);
    }
  });

  $$('#contact-form input, #contact-form textarea').forEach((input) => {
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      if (feedback.classList.contains('is-error')) {
        showFeedback(feedback, '', '');
      }
    });
  });
}

/* --------------------------------------------------------------------------
   Initialisation
   -------------------------------------------------------------------------- */

function applySiteConfig() {
  const config = state.config;
  if (!config) return;
  $$('[data-hold-minutes]').forEach((element) => {
    element.textContent = String(config.holdMinutes);
  });
  $$('[data-min-lead]').forEach((element) => {
    element.textContent = String(config.minLeadHours);
  });
}

function restorePendingOnLoad() {
  const pending = readStore(PENDING_KEY);
  if (!pending || !pending.reference || !pending.expiresAt) return;
  if (new Date(pending.expiresAt).getTime() <= Date.now()) {
    removeStore(PENDING_KEY);
    return;
  }
  showResumeBar(pending);
}

async function loadSiteData() {
  try {
    state.config = await api.config();
    applySiteConfig();
  } catch (error) {
    toast('Studio settings could not be loaded. Booking may be unavailable.');
  }

  try {
    const data = await api.services();
    state.services = Array.isArray(data.services) ? data.services : [];
    renderServices();
    populateServiceSelect();
    const featured = state.services.find((service) => service.featured) || state.services[0];
    if (featured) refreshNextAvailability(featured.slug);
    else {
      const heroDate = $('#hero-next-date');
      if (heroDate) heroDate.textContent = 'Enquire for your date';
    }
  } catch (error) {
    const grid = $('#services-grid');
    if (grid) {
      grid.innerHTML = `<p class="slot-empty">Our services could not be loaded right now. Please refresh the page or call <a href="tel:+919840480868">+91 98404 80868</a>.</p>`;
      grid.setAttribute('aria-busy', 'false');
    }
    toast(error.message || 'Services could not be loaded.');
  }
}

function initStaticSite() {
  const serviceGrid = $('#services-grid');
  if (serviceGrid) {
    const services = [
      {
        name: 'Bridal Makeup',
        category: 'Bridal beauty',
        description: 'A considered wedding-day look, tailored to you and your celebration.',
        image: '/assets/service-bridal.jpg'
      },
      {
        name: 'Bridesmaid Makeup',
        category: 'Wedding party',
        description: 'Polished, coordinated makeup for bridesmaids and wedding guests.',
        image: '/assets/service-engagement.jpg'
      },
      {
        name: 'Puberty Makeup',
        category: 'Family celebrations',
        description: 'A gentle, age-appropriate look for the ceremony and family photos.',
        image: '/assets/service-party.jpg'
      },
      {
        name: 'Baby Shower Makeup',
        category: 'Celebrations',
        description: 'Fresh, camera-ready makeup for a joyful day with family and friends.',
        image: '/assets/service-engagement.jpg'
      },
      {
        name: 'Hair Styling',
        category: 'Hair artistry',
        description: 'Occasion-ready waves, updos and finishes chosen to suit your look.',
        image: '/assets/service-hair.jpg'
      },
      {
        name: 'Saree Draping',
        category: 'Finishing touches',
        description: 'Neat, secure draping and finishing touches for your special occasion.',
        image: '/assets/service-addons.jpg'
      }
    ];

    serviceGrid.innerHTML = services
      .map((service) => {
        const message = encodeURIComponent(
          `Hi Niba, I’m interested in ${service.name}. Please share more details.`
        );
        return `
          <article class="service-card">
            <div class="service-card-media">
              <img src="${service.image}" alt="${service.name} by Niba Artistry" width="900" height="675" loading="lazy" />
            </div>
            <div class="service-card-body">
              <span class="service-card-category">${service.category}</span>
              <h3>${service.name}</h3>
              <p class="service-card-tagline">${service.description}</p>
              <div class="service-card-actions">
                <a class="btn btn-gold" href="https://wa.me/919840480868?text=${message}" target="_blank" rel="noopener">Enquire on WhatsApp</a>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
    serviceGrid.setAttribute('aria-busy', 'false');
  }

  const heroDate = $('#hero-next-date');
  if (heroDate) heroDate.textContent = 'Enquire for your date';
  const heroTime = $('#hero-next-time');
  if (heroTime) heroTime.hidden = true;
  const heroAvailability = $('#hero-availability');
  if (heroAvailability) {
    const label = $('.float-label', heroAvailability);
    if (label) label.textContent = 'Availability';
    const liveDot = $('.live-dot', heroAvailability);
    if (liveDot) liveDot.remove();
  }

  const bookingLead = $('.booking-lede');
  if (bookingLead) {
    bookingLead.textContent =
      'Online availability and booking are not available on this site. Contact Niba directly to ask about your date, services and pricing.';
  }
  const nextSlot = $('.next-slot-panel');
  if (nextSlot) nextSlot.hidden = true;
  const bookingBenefits = $('.booking-benefits');
  if (bookingBenefits) bookingBenefits.hidden = true;
  const bookingWidget = $('#booking-widget');
  if (bookingWidget) {
    bookingWidget.innerHTML = `
      <div class="widget-head">
        <div><p class="eyebrow">Direct enquiry</p><h3>Let's plan your look</h3></div>
      </div>
      <p>Message Niba to check your date and discuss the right service for your occasion.</p>
      <a class="btn btn-gold btn-block" href="https://wa.me/919840480868?text=Hi%20Niba%2C%20I%27d%20like%20to%20enquire%20about%20an%20appointment." target="_blank" rel="noopener">Enquire on WhatsApp</a>
      <a class="text-link" href="mailto:nithipriya2210@gmail.com">Email the studio</a>
    `;
  }

  const contactForm = $('#contact-form');
  if (contactForm) {
    contactForm.innerHTML = `
      <p>For appointments and questions, contact the studio directly.</p>
      <div class="contact-form-actions">
        <a class="btn btn-plum btn-lg" href="https://wa.me/919840480868" target="_blank" rel="noopener">Message on WhatsApp</a>
        <a class="btn btn-outline btn-lg" href="mailto:nithipriya2210@gmail.com">Email Niba</a>
      </div>
    `;
  }

  const bookingFaq = $('.faq-item .faq-answer p');
  if (bookingFaq) {
    bookingFaq.textContent =
      'Online booking and payment are not available on this site. Please contact Niba directly to check availability, discuss services and arrange your appointment.';
  }
  const depositFaq = $$('.faq-item .faq-answer p')[3];
  if (depositFaq) {
    depositFaq.textContent =
      'Appointment details, deposits and any rescheduling arrangements are confirmed directly with Niba when you enquire.';
  }

  $$('a[href="/admin"]').forEach((link) => link.remove());
}

function init() {
  initNavigation();
  initReveal();
  initDialogs();
  if (isStaticSite) {
    initStaticSite();
  } else {
    bindBookingWizard();
    bindPaymentControls();
    initContactForm();
    updateAddressField();
    restorePendingOnLoad();
    loadSiteData();
  }
}

init();



