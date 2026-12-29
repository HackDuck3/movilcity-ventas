'use strict';
const { fail } = require('./http');

// Money travels through the API in euros and is stored in cents.
function cents(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : parseFloat(String(value).replace(/\s|€/g, '').replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * 100) : null;
}
const euros = (amountInCents) => Math.round(Number(amountInCents || 0)) / 100;

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T12:00:00`);
  d.setDate(d.getDate() + days);
  return localDate(d);
}

const str = (value, maxLength = 500) => String(value ?? '').trim().slice(0, maxLength);
// Customer details are kept in capitals, the way the shop writes them on paper.
const upper = (value, maxLength) => str(value, maxLength).toLocaleUpperCase('es-ES');
const isColor = (s) => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s);

// Reads ?from=&to= and defaults to the current month so far.
function dateRange(query) {
  const today = localDate();
  const from = isDate(query.from) ? query.from : `${today.slice(0, 8)}01`;
  const to = isDate(query.to) ? query.to : today;
  if (from > to) fail(400, 'Rango de fechas no válido');
  return { from, to };
}

// A search box: every word typed has to be in one of the `words` columns, in any order
// ("samsung a18" finds brand Samsung + model Galaxy A18), or the whole text in one of the
// `whole` columns (numbers, phones, IMEIs), so a number in a name does not match inside an IMEI.
function searchFilter(text, { words = [], whole = [] }) {
  const typed = String(text).trim();
  const terms = typed.split(/[\s/+]+/).filter(Boolean).slice(0, 8);
  const inAny = (columns) => `(${columns.map(column => `${column} LIKE ?`).join(' OR ')})`;
  // A word may also be found with the spaces of a column removed: "iphone13" in "iPhone 13", "128gb" in "128 GB".
  const inAnyWithoutSpaces = (columns) => `(${columns.map(column => `${column} LIKE ? OR REPLACE(${column}, ' ', '') LIKE ?`).join(' OR ')})`;
  const parts = [];
  const values = [];
  if (words.length && terms.length) {
    parts.push(`(${terms.map(() => inAnyWithoutSpaces(words)).join(' AND ')})`);
    for (const term of terms) values.push(...words.flatMap(() => [`%${term}%`, `%${term}%`]));
  }
  if (whole.length) {
    parts.push(inAny(whole));
    values.push(...whole.map(() => `%${typed}%`));
  }
  return { condition: `(${parts.join(' OR ')})`, values };
}

// RAM and storage of a phone: "4" → "4 GB", "8gb" → "8 GB"; storage of 1 or 2 means terabytes. Anything else stays as typed.
function memorySize(value, { terabytesUpTo = 0 } = {}) {
  const text = str(value, 20);
  const match = text.match(/^(\d{1,4})\s*(gb|g|tb|t)?$/i);
  if (!match) return text;
  const number = Number(match[1]);
  const unit = match[2] ? (match[2][0].toLowerCase() === 't' ? 'TB' : 'GB') : (number <= terabytesUpTo ? 'TB' : 'GB');
  return `${number} ${unit}`;
}

module.exports = { cents, euros, pad, localDate, addDays, isDate, str, upper, isColor, dateRange, searchFilter, memorySize };
