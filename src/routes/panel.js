'use strict';
// Read-only figures of the day for the home panel (a tablet on the home network). It has no session:
// it sends a key the admin generates in Settings. Only a hash of the key is stored, so it is shown once.
const crypto = require('node:crypto');
const { all, get, run } = require('../db');
const { route, fail } = require('../http');
const auth = require('../auth');
const { getSetting } = require('../settings');
const { euros, localDate, addDays } = require('../utils');
const { totalsFor, withEuros } = require('./stats');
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

function checkPanelKey(req, ip) {
  if (auth.tooManyAttempts(ip, RATE_LIMIT_NAME)) fail(429, 'Demasiados intentos. Espera 15 minutos.');
  if (!keyMatches(req.headers['x-panel-clave'])) {
    auth.registerFailure(ip, RATE_LIMIT_NAME);
    fail(401, 'Clave del panel no válida');
  }
  auth.clearFailures(ip, RATE_LIMIT_NAME);
}

route('GET', '/api/panel/hoy', 'public', ({ req, ip }) => {
  checkPanelKey(req, ip);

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

// The panel's «Negocio» screen: today, 7 days, 30 days or 12 months, against the period before.
// Only numbers and category names: no customers, phones, NIFs, IMEIs, descriptions or staff.
const PERIODS = { hoy: 1, 7: 7, 30: 30, 365: 365 };
const summary = (t) => ({ ventas: t.sales_count, importe: t.sales, beneficio: t.profit, ticketMedio: t.avg_ticket,
  margen: t.margin, gastos: t.expenses_operating, neto: t.net });

function stockSummary(from, today) {
  const daysSince = (date) => Math.round((new Date(`${today}T12:00:00`) - new Date(`${date}T12:00:00`)) / 864e5);
  const inStock = all('SELECT brand, model, condition, cost, price, purchased_on FROM devices WHERE sold_on IS NULL');
  const sold = get(`SELECT COUNT(*) AS n, AVG(julianday(sold_on) - julianday(purchased_on)) AS dias
    FROM devices WHERE sold_on BETWEEN ? AND ?`, from, today);
  return {
    unidades: inStock.length,
    coste: euros(inStock.reduce((sum, d) => sum + d.cost, 0)),
    vendidos: sold.n,
    diasHastaVender: sold.dias == null ? null : Math.round(sold.dias),
    parados: inStock.map(d => ({ marca: d.brand, modelo: d.model, estado: d.condition === 'used' ? 'usado' : 'nuevo',
        dias: daysSince(d.purchased_on), coste: euros(d.cost), precio: d.price == null ? null : euros(d.price) }))
      .filter(d => d.dias >= 30).sort((a, b) => b.dias - a.dias).slice(0, 10),
  };
}

route('GET', '/api/panel/negocio', 'public', ({ req, ip, query }) => {
  checkPanelKey(req, ip);
  const period = Object.hasOwn(PERIODS, query.periodo) ? query.periodo : '30';
  const days = PERIODS[period];
  const today = localDate();
  const from = addDays(today, 1 - days);
  // «Hoy» is compared with the same weekday last week; the rest with the equally long period just before.
  const prevFrom = days === 1 ? addDays(today, -7) : addDays(from, -days);
  const prevTo = days === 1 ? prevFrom : addDays(from, -1);
  const SALES = "m.type='sale' AND m.deleted_at IS NULL AND m.date BETWEEN ? AND ?";
  const byMonth = days > 60;

  const serie = all(`SELECT ${byMonth ? 'substr(m.date,1,7)' : 'm.date'} AS clave,
        SUM(CASE WHEN m.amount > 0 THEN 1 ELSE 0 END) AS ventas, SUM(m.amount) AS importe, SUM(m.profit) AS beneficio
      FROM movements m WHERE ${SALES} GROUP BY clave ORDER BY clave`, from, today)
    .map(withEuros('importe', 'beneficio'));
  // The hour is only known when the sale was entered on the day it happened.
  const porHora = all(`SELECT CAST(substr(m.created_at,12,2) AS INTEGER) AS hora, COUNT(*) AS ventas, SUM(m.amount) AS importe
      FROM movements m WHERE ${SALES} AND m.amount > 0 AND substr(m.created_at,1,10) = m.date
      GROUP BY hora ORDER BY hora`, from, today).map(withEuros('importe'));
  const porDiaSemana = all(`SELECT CAST(strftime('%w', m.date) AS INTEGER) AS dia, COUNT(*) AS ventas,
        SUM(m.amount) AS importe, COUNT(DISTINCT m.date) AS dias
      FROM movements m WHERE ${SALES} AND m.amount > 0 GROUP BY dia ORDER BY dia`, from, today).map(withEuros('importe'));
  const categorias = all(`SELECT COALESCE(c.name,'Sin categoría') AS nombre, COALESCE(c.color,'#64748b') AS color,
        SUM(CASE WHEN m.amount > 0 THEN 1 ELSE 0 END) AS ventas, SUM(m.amount) AS importe, SUM(m.profit) AS beneficio
      FROM movements m LEFT JOIN categories c ON c.id = m.category_id
      WHERE ${SALES} GROUP BY c.id ORDER BY importe DESC LIMIT 12`, from, today).map(withEuros('importe', 'beneficio'));
  const pagos = all(`SELECT CASE WHEN m.payment_method = '' THEN 'Sin indicar' ELSE m.payment_method END AS metodo,
        COUNT(*) AS ventas, SUM(m.amount) AS importe
      FROM movements m WHERE ${SALES} AND m.amount > 0 GROUP BY metodo ORDER BY importe DESC`, from, today)
    .map(withEuros('importe'));
  // Business expenses only: personal spending is not a cost of the shop.
  const gastos = all(`SELECT COALESCE(c.name,'Sin categoría') AS nombre, COALESCE(c.expense_type,'operating') AS tipo, SUM(m.amount) AS importe
      FROM movements m LEFT JOIN categories c ON c.id = m.category_id
      WHERE m.type='expense' AND m.deleted_at IS NULL AND m.date BETWEEN ? AND ?
        AND COALESCE(c.expense_type,'operating') <> 'personal'
      GROUP BY c.id ORDER BY importe DESC LIMIT 8`, from, today).map(withEuros('importe'));

  // This month so far against the same days of last month.
  const monthStart = `${today.slice(0, 8)}01`;
  const prevMonth = new Date(`${monthStart}T12:00:00`);
  prevMonth.setMonth(prevMonth.getMonth() - 1);
  const prevMonthStart = localDate(prevMonth);
  const sameDay = addDays(prevMonthStart, Number(today.slice(8)) - 1);
  const prevMonthEnd = sameDay < monthStart ? sameDay : addDays(monthStart, -1);

  return {
    periodo: period, desde: from, hasta: today, porMes: byMonth,
    totales: summary(totalsFor(from, today)), anterior: summary(totalsFor(prevFrom, prevTo)),
    serie, porHora, porDiaSemana, categorias, pagos, gastos,
    stock: getSetting('modules').stock ? stockSummary(from, today) : null,
    mes: { actual: summary(totalsFor(monthStart, today)), anteriorMismosDias: summary(totalsFor(prevMonthStart, prevMonthEnd)) },
  };
});
