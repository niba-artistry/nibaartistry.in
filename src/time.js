'use strict';

const { TIMEZONE } = require('./config');

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

function pad(value) {
  return String(value).padStart(2, '0');
}

function isValidDate(dateStr) {
  if (typeof dateStr !== 'string') return false;
  const match = DATE_RE.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function dateToUtcMs(dateStr) {
  if (!isValidDate(dateStr)) return NaN;
  const [year, month, day] = dateStr.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function dateParts(dateStr) {
  if (!isValidDate(dateStr)) return null;
  const [year, month, day] = dateStr.split('-').map(Number);
  return { year, month, day };
}

function weekdayForDate(dateStr) {
  return new Date(dateToUtcMs(dateStr)).getUTCDay();
}

function addDays(dateStr, amount) {
  const ms = dateToUtcMs(dateStr);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms + amount * 86400000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function daysBetween(fromDateStr, toDateStr) {
  if (!isValidDate(fromDateStr) || !isValidDate(toDateStr)) return NaN;
  return Math.round((dateToUtcMs(toDateStr) - dateToUtcMs(fromDateStr)) / 86400000);
}

function todayInIst(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function currentIstMonth(now = new Date()) {
  const [year, month] = todayInIst(now).split('-').map(Number);
  return { year, month };
}

function istTimestamp(dateStr, minutesFromMidnight) {
  const hours = Math.floor(minutesFromMidnight / 60);
  const minutes = minutesFromMidnight % 60;
  // India Standard Time has a fixed offset and observes no daylight saving.
  return new Date(`${dateStr}T${pad(hours)}:${pad(minutes)}:00+05:30`);
}

function minutesToTime(minutes) {
  const value = Math.max(0, Math.min(24 * 60, Math.round(minutes)));
  return `${pad(Math.floor(value / 60))}:${pad(value % 60)}`;
}

function timeToMinutes(time) {
  if (typeof time !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function minutesToLabel(minutes) {
  const value = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)));
  let hours = Math.floor(value / 60);
  const mins = value % 60;
  const period = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${hours}:${pad(mins)} ${period}`;
}

function formatDateLong(dateStr, options = {}) {
  if (!isValidDate(dateStr)) return '';
  const { weekday = 'long', month = 'long', year = 'numeric', day = 'numeric' } = options;
  const date = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat('en-IN', {
    weekday,
    day,
    month,
    year,
    timeZone: 'UTC'
  }).format(date);
}

function formatDateCompact(dateStr) {
  return formatDateLong(dateStr, { weekday: 'short', month: 'short' });
}

function monthRange(year, month) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const first = `${year}-${pad(month)}-01`;
  const last = `${year}-${pad(month)}-${pad(daysInMonth)}`;
  return { year, month, first, last, daysInMonth };
}

function monthRangeForDate(dateStr) {
  const parts = dateParts(dateStr);
  if (!parts) return null;
  return monthRange(parts.year, parts.month);
}

function nowIso(now = new Date()) {
  return now.toISOString();
}

module.exports = {
  pad,
  isValidDate,
  dateToUtcMs,
  dateParts,
  weekdayForDate,
  addDays,
  daysBetween,
  todayInIst,
  currentIstMonth,
  istTimestamp,
  minutesToTime,
  timeToMinutes,
  minutesToLabel,
  formatDateLong,
  formatDateCompact,
  monthRange,
  monthRangeForDate,
  nowIso
};
