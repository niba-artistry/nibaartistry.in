'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const config = require('./src/config');
const publicRoutes = require('./src/routes/public');
const adminRoutes = require('./src/routes/admin');
const webhookRoutes = require('./src/routes/webhooks');
const { ApiError } = require('./src/errors');
const { expireStaleHolds } = require('./src/bookings');

const app = express();
const publicDir = path.join(__dirname, 'public');

app.disable('x-powered-by');
if (config.isProduction) app.set('trust proxy', 1);

app.use(compression());
app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          'https://checkout.razorpay.com',
          'https://*.razorpay.com'
        ],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: [
          "'self'",
          'https://api.razorpay.com',
          'https://lumberjack.razorpay.com',
          'https://*.razorpay.com'
        ],
        frameSrc: [
          "'self'",
          'https://api.razorpay.com',
          'https://checkout.razorpay.com',
          'https://*.razorpay.com'
        ],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"]
      }
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  })
);

// Razorpay webhooks must be verified against the exact raw body.
app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '200kb' }), webhookRoutes);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 900,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please try again shortly.'
    }
  }
});

app.use('/api', apiLimiter);
app.use(express.json({ limit: '100kb' }));

app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

app.get(['/', '/index.html'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.get(['/admin', '/admin.html'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(publicDir, 'admin.html'));
});

app.use(
  express.static(publicDir, {
    index: false,
    maxAge: config.isProduction ? '2h' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', config.isProduction ? '7d' : 'no-cache');
      }
    }
  })
);

app.use('/api', (req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'API endpoint not found.' }
  });
});

app.use((req, res) => {
  res.status(404).send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Page not found · Niba Artistry</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#2a1020;color:#fff9f4;font-family:system-ui,sans-serif;text-align:center;padding:2rem}a{color:#d9b671}</style></head>
<body><main><p style="letter-spacing:.3em;text-transform:uppercase;font-size:.8rem;color:#d9b671">Niba Artistry</p><h1 style="font-family:Georgia,serif;font-size:2.4rem;margin:.5rem 0">This page has wandered off.</h1><p>Let’s take you back to something beautiful.</p><p><a href="/">Return to the studio</a></p></main></body></html>`);
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) {
    return res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        details: error.details || undefined
      }
    });
  }
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' }
    });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body was too large.' }
    });
  }
  console.error('[server] Unhandled error:', error);
  return res.status(500).json({
    error: {
      code: 'SERVER_ERROR',
      message: 'Something went wrong at our end. Please try again or contact the studio.'
    }
  });
});

function start() {
  expireStaleHolds();
  const sweep = setInterval(() => {
    try {
      expireStaleHolds();
    } catch (error) {
      console.error('[bookings] Hold sweep failed:', error.message);
    }
  }, 60_000);
  sweep.unref();

  const server = app.listen(config.PORT, () => {
    console.log('');
    console.log('  Niba Artistry');
    console.log(`  ${config.isProduction ? 'Production' : 'Development'} server running at http://localhost:${config.PORT}`);
    console.log(`  Admin dashboard: http://localhost:${config.PORT}/admin`);
    console.log(`  Payment mode: ${config.PAYMENT_MODE.toUpperCase()}`);
    if (config.PAYMENT_MODE === 'sandbox') {
      console.log('  Sandbox mode: no real payments are collected. Configure Razorpay keys to go live.');
    }
    console.log('');
  });

  const shutdown = (signal) => {
    console.log(`\n[server] ${signal} received, shutting down.`);
    clearInterval(sweep);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 8000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

if (require.main === module) {
  start();
}

module.exports = { app, start };
