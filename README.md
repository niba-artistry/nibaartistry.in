# Niba Artistry

A complete single-page website and studio dashboard for **Niba Artistry**, a bridal and occasion makeup and hair studio in **Pallikaranai, Chennai**.

The site presents services and client stories, shows **live availability**, holds a chosen slot while the client pays a deposit, and confirms the booking end to end. A password-protected dashboard lets the studio manage appointments, availability, service pricing and enquiries.

Built with **Node.js + Express + SQLite** and plain HTML/CSS/JS. No build step, no framework, no cloud services required to run locally.

---

## What's included

**Customer site (`/`)**

- Single-page layout: hero, services, about, live availability & booking, client stories, FAQs, contact
- Service cards and detail dialogs with duration, inclusions and deposit amounts
- Real server-side calendar (IST) with 30-minute slot grid, 24-hour notice, 180-day booking horizon
- Booking wizard: service → date & time → details → review → deposit payment
- Slot re-checked immediately before the booking is created, then held for 15 minutes
- Double-booking protection with a database-level conflict check
- Payment: **sandbox demo checkout** (UPI QR / card / netbanking) or **Razorpay** in live mode
- Confirmation view with reference, deposit/balance summary, downloadable `.ics` calendar file and WhatsApp share
- Resume-payment bar if a client closes the tab during the hold
- Contact form saved to the dashboard
- Responsive, keyboard-friendly, reduced-motion and print styles

**Admin dashboard (`/admin`)**

- Password login with rate limiting, signed HttpOnly cookie (8-hour session), CSRF and origin checks
- Overview: today's appointments, upcoming bookings, active holds, deposits collected
- Bookings list with status/date/search filters and a booking detail dialog
- Status updates: confirmed, completed, needs review, cancelled
- Block whole days or time ranges for travel, weddings or rest
- Edit service price, deposit percentage and visibility
- Read client enquiries and mark them read
- CSV export of the filtered bookings list

---

## Quick start (local)

Requirements: **Node.js 22.13+** (tested with Node 26) and npm.

```bash
npm install
cp .env.example .env        # Windows: Copy-Item .env.example .env
npm start
```

Open:

- Website: <http://localhost:3000>
- Dashboard: <http://localhost:3000/admin>
- Health check: <http://localhost:3000/api/health>

The default development credentials live in `.env`:

```
ADMIN_PASSWORD=NibaStudio!2026
PAYMENT_MODE=sandbox
```

> Change the admin password and `SESSION_SECRET` before putting this on a network or the internet. Never commit `.env` or share its contents.

To use another device on the same Wi-Fi, open `http://<your-computer-LAN-IP>:3000` and allow Node through the firewall. The server listens on all interfaces by default.

### Useful scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Start the server |
| `npm run dev` | Start with Node's file watcher |
| `npm test` | Run the API/integration test suite |

---

## How booking works

1. The browser fetches the month/day calendar from the server (all times **Asia/Kolkata**).
2. The client picks a service, date and start time. The server re-checks the slot before the wizard advances.
3. On **Confirm & proceed to payment**, the server checks conflicts inside a transaction and creates a `pending` booking with a **15-minute hold**. Another client cannot take the same slot while the hold is live.
4. The deposit is 30% by default (editable per service in the dashboard). The balance is paid at the studio.
5. Sandbox mode confirms the booking through the demo endpoint. Live mode verifies the Razorpay signature (and webhook) and confirms the booking.
6. If a verified Razorpay payment arrives after the hold expired and the slot is now taken, the booking is marked **Needs review** instead of being double-confirmed.

Business hours are Monday–Saturday, 9:00 AM–7:00 PM; Sunday is closed. Booking rules are configured in `.env`:

```
HOLD_MINUTES=15
MIN_LEAD_HOURS=24
MAX_ADVANCE_DAYS=180
```

The schedule itself lives in `src/config.js` (`BUSINESS_HOURS`).

---

## Payments

### Sandbox mode (current default)

Payment mode is `sandbox`. The checkout is clearly labelled **Demo checkout → no real payment will be collected**, shows a demo UPI ID and QR, and never claims that real money moved. Demo card and netbanking options exercise the same confirmation path.

Use sandbox mode for demos, UAT and training. It is deliberately refused in production unless `ALLOW_SANDBOX=1` is set.

### Razorpay live mode

Razorpay keys and a completed KYC/account activation are prerequisites. You do **not** need to change any customer-facing code to switch modes.

1. Create and activate a Razorpay account (business KYC, bank account).
2. In the Razorpay dashboard, generate **API keys** (Key ID + Key Secret).
3. In `.env` set:
   ```
   PAYMENT_MODE=razorpay
   RAZORPAY_KEY_ID=rzp_live_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=...
   ```
4. Add a webhook in Razorpay pointing to `https://<your-domain>/api/webhooks/razorpay` with the same secret. Enable `payment.captured` and `payment.failed` (the handler is idempotent).
5. Serve the site over **HTTPS** (reverse proxy such as Caddy/Nginx or a platform with TLS). Cookies are `secure` when `NODE_ENV=production`.
6. Set `NODE_ENV=production` and strong `ADMIN_PASSWORD` / `SESSION_SECRET`, then restart the server.
7. Make one small real payment end to end before announcing the link.

Secrets belong only in `.env` (already git-ignored). Never put keys in HTML, JavaScript files, screenshots or chat.

**Go-live checklist**

- [ ] Razorpay account activated and settlement bank verified
- [ ] Live key ID + secret stored in `.env`
- [ ] Webhook URL + secret configured; `payment.captured` enabled
- [ ] `PAYMENT_MODE=razorpay`, `NODE_ENV=production`
- [ ] Strong `ADMIN_PASSWORD` and 32+ character `SESSION_SECRET`
- [ ] HTTPS certificate working
- [ ] Real phone, email, Instagram and studio address updated (see below)
- [ ] Placeholder photography replaced with Niba's portfolio
- [ ] Test booking + deposit completed and refunded/cancelled in Razorpay
- [ ] Database backup scheduled

---

## GitHub Pages (static site)

The workflow in `.github/workflows/deploy-pages.yml` publishes the contents of `public/` to GitHub Pages on every push to `main`. It copies the repository's `CNAME` file into the Pages artifact for the custom domain.

GitHub Pages cannot run the Express server or SQLite database. The Pages version therefore provides the portfolio and direct WhatsApp/email enquiries only; live availability, online booking, payment processing, the contact submission form and the admin dashboard are unavailable there. Use a Node.js host for the full booking application.

---

## Admin dashboard

- URL: `/admin`
- Authentication: server-side password check → signed token in an HttpOnly, SameSite=Strict cookie, valid 8 hours
- All mutating calls require the `x-requested-with: niba-admin` header and a same-origin `Origin`
- Login attempts are rate-limited (10 per 15 minutes per IP)
- The dashboard is excluded from search engines via `robots.txt` and a `noindex` tag

To reset the password, edit `ADMIN_PASSWORD` in `.env` and restart. Existing sessions are invalidated only when `SESSION_SECRET` changes (rotate it if a device is lost).

---

## Project layout

```
server.js                 Express app, security headers, static files, error handling
src/
  config.js               Env config, business details, hours, timezone
  db.js                   SQLite schema + seeded services
  time.js                 IST date/time helpers
  availability.js         Pure slot generation and conflict rules
  bookings.js             Holds, confirmation, serialization, admin queries
  services.js             Service serialization and deposits
  payments.js             Razorpay orders/signatures, sandbox UPI QR
  auth.js                 Admin token, cookie, CSRF/origin checks
  validation.js           Zod request schemas
  routes/public.js        Public API
  routes/admin.js         Dashboard API
  routes/webhooks.js      Razorpay webhooks
public/
  index.html              Customer single page
  admin.html              Dashboard shell
  css/styles.css          Customer design system
  css/admin.css           Dashboard design system
  js/app.js               Customer behaviour and booking flow
  js/admin.js             Dashboard behaviour
  assets/                 Placeholder photography
  favicon.svg             Monogram favicon
  robots.txt
tests/api.test.js         API + booking + admin integration tests
data/niba.db              SQLite database (created on first run, git-ignored)
```

---

## Configuration & content to customise

| What | Where |
| --- | --- |
| Phone, WhatsApp, email, Instagram, address, map link | `src/config.js` **and** the contact/footer copy in `public/index.html` |
| Opening hours | `src/config.js` (`BUSINESS_HOURS`) and the hours label there |
| Services, prices, durations, descriptions | Seed data in `src/db.js`; prices/deposits afterwards in the dashboard |
| Deposit default / per service | `deposit_percent` seed + dashboard editor |
| Hold, notice, horizon | `.env` |
| Hero and section images | `public/assets/` (keep the filenames or update the seed `image` paths) |
| FAQ, policies, stories | `public/index.html` |

The current phone number, email address and studio address are **placeholders** for the demo. Replace them before sharing the booking link publicly.

---

## Data, backups and maintenance

- SQLite file: `data/niba.db` (plus WAL files while running). Back it up regularly; for a consistent copy, stop the server or use SQLite's backup tooling.
- Expired holds are swept on requests and every 60 seconds; no cron job is required.
- Payment events are stored in `payment_events` with unique event IDs, so repeated webhooks are safe.
- To start fresh, stop the server and delete the `data/` folder. It will be recreated and re-seeded on next start.
- If you expose the site publicly, put it behind HTTPS and a reverse proxy, and keep `/admin` restricted to trusted networks where practical.

---

## Tests

```bash
npm test
```

The suite spins up the real app against a temporary SQLite database and covers: config, service serialization, monthly availability rules, next-slot booking, double-booking conflict, sandbox payment, public validation, admin authentication/CSRF, blocked dates, service pricing updates, messages and CSV export.

No live Razorpay keys are needed for tests.

---

## Image credits

The photographs in `public/assets/` are **royalty-free placeholder images from [Unsplash](https://unsplash.com)** (used under the [Unsplash License](https://unsplash.com/license)). They are not Niba's own work and should be replaced with the studio's portfolio before launch.

Photography placeholder set: bridal portrait, engagement portrait, party glam, hair styling, bridal trial, saree/add-ons detail, artist portrait, and studio interior.

---

## License

Private project for Niba Artistry. All code and copy in this repository are for the studio's use. Third-party libraries retain their own licenses.
