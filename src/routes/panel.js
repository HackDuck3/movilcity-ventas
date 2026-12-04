'use strict';
// Read-only figures of the day for the home panel (a tablet on the home network). It has no session:
// it sends a key the admin generates in Settings. Only a hash of the key is stored, so it is shown once.
const crypto = require('node:crypto');
const { get, run } = require('../db');
const { route, fail } = require('../http');
const auth = require('../auth');
const { localDate, addDays } = require('../utils');
const { totalsFor } = require('./stats');
const { STAGE_CONDITIONS } = require('./repairs');

// Kept out of the regular settings, which every logged-in user receives.
const SECRETS_KEY = 'secret:panel';
// The login rate limit is per user name; the panel uses its own name so its failures never block a login.
const RATE_LIMIT_NAME = 'panel de casa';

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest();

function readSecrets() {
  const row = get('SELECT value FROM settings WHERE key = ?', SECRETS_KEY);
  return row ? JSON.parse(row.value) : { key_hash: '', created_at: null };
}

function writeSecrets(secrets) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    SECRETS_KEY, JSON.stringify(secrets));
}

const statusOf = (secrets) => ({ configured: !!secrets.key_hash, created_at: secrets.created_at });

function keyMatches(given) {
  const { key_hash: keyHash } = readSecrets();
  if (!keyHash || !given) return false;
  // Both sides are SHA-256 digests, so they always have the same length.
  return crypto.timingSafeEqual(sha256(given), Buffer.from(keyHash, 'hex'));
}

function countRepairs(stage) {
  return get(`SELECT COUNT(*) AS n FROM repairs r WHERE ${STAGE_CONDITIONS[stage]}`).n;
}

// True when today has taken more than every earlier day of the month that falls on the same weekday.
function bestOfMonth(today, amountToday) {
  if (amountToday <= 0) return false;
  const monthStart = `${today.slice(0, 8)}01`;
  for (let day = addDays(today, -7); day >= monthStart; day = addDays(day, -7)) {
    if (totalsFor(day, day).sales >= amountToday) return false;
  }
  return true;
}

route('GET', '/api/admin/panel', 'admin', () => statusOf(readSecrets()));

// Replaces any previous key. The key itself is only in this response.
route('POST', '/api/admin/panel/key', 'admin', () => {
  const key = crypto.randomBytes(32).toString('hex');
  const secrets = { key_hash: sha256(key).toString('hex'), created_at: new Date().toISOString() };
  writeSecrets(secrets);
  return { ...statusOf(secrets), key };
});

route('DELETE', '/api/admin/panel/key', 'admin', () => {
  const secrets = { key_hash: '', created_at: null };
  writeSecrets(secrets);
  return statusOf(secrets);
});

route('GET', '/api/panel/hoy', 'public', ({ req, ip }) => {
  if (auth.tooManyAttempts(ip, RATE_LIMIT_NAME)) fail(429, 'Demasiados intentos. Espera 15 minutos.');
  if (!keyMatches(req.headers['x-panel-clave'])) {
    auth.registerFailure(ip, RATE_LIMIT_NAME);
    fail(401, 'Clave del panel no válida');
  }
  auth.clearFailures(ip, RATE_LIMIT_NAME);

  const today = localDate();
  const lastWeek = addDays(today, -7);
  const totals = totalsFor(today, today);
  const previous = totalsFor(lastWeek, lastWeek);
  return {
    fecha: today,
    ventas: totals.sales_count,
    importe: totals.sales,
    beneficio: totals.profit,
    ticketMedio: totals.avg_ticket,
    semanaPasada: { ventas: previous.sales_count, importe: previous.sales },
    mejorDelMes: bestOfMonth(today, totals.sales),
    reparaciones: { pendientes: countRepairs('pending'), listas: countRepairs('ready') },
  };
});
