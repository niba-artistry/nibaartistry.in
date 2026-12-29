'use strict';

const crypto = require('node:crypto');
const config = require('./config');

const COOKIE_NAME = 'na_admin';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function passwordMatches(candidate) {
  const supplied = digest(candidate || '');
  const expected = digest(config.ADMIN_PASSWORD);
  return crypto.timingSafeEqual(supplied, expected);
}

function signPayload(encodedPayload) {
  return crypto.createHmac('sha256', config.SESSION_SECRET).update(encodedPayload).digest('base64url');
}

function createAdminToken(now = Date.now()) {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: now + SESSION_TTL_MS,
      nonce: crypto.randomBytes(9).toString('base64url')
    })
  ).toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = signPayload(payload);
  if (expected.length !== signature.length) return null;
  let valid = false;
  try {
    valid = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return null;
  }
  if (!valid) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.role !== 'admin' || typeof data.exp !== 'number' || data.exp <= Date.now()) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of String(cookieHeader).split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

function getAdminFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return verifyAdminToken(cookies[COOKIE_NAME]);
}

function setAdminCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProduction,
    path: '/',
    maxAge: SESSION_TTL_MS
  });
}

function clearAdminCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProduction,
    path: '/'
  });
}

function requireAdmin(req, res, next) {
  const session = getAdminFromRequest(req);
  if (!session) {
    return res
      .status(401)
      .json({ error: { code: 'UNAUTHORIZED', message: 'Please sign in to the admin dashboard.' } });
  }
  req.admin = session;
  return next();
}

function requireAdminCsrf(req, res, next) {
  if (req.get('x-requested-with') !== 'niba-admin') {
    return res
      .status(403)
      .json({ error: { code: 'CSRF_CHECK_FAILED', message: 'Request could not be verified.' } });
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) {
        return res
          .status(403)
          .json({ error: { code: 'ORIGIN_MISMATCH', message: 'Request origin was rejected.' } });
      }
    } catch {
      return res
        .status(403)
        .json({ error: { code: 'ORIGIN_INVALID', message: 'Request origin was rejected.' } });
    }
  }
  return next();
}

module.exports = {
  passwordMatches,
  createAdminToken,
  verifyAdminToken,
  setAdminCookie,
  clearAdminCookie,
  requireAdmin,
  requireAdminCsrf,
  getAdminFromRequest,
  COOKIE_NAME
};
