'use strict';
// Closing the till at night and the saved cash it feeds.
// The closing counts notes only (coins are set aside without counting), after the float is left in the
// drawers, so what is typed is what is taken. It is compared with the cash sales of the day minus the
// expenses paid from the till, and a difference within the tolerance counts as balanced.
const { EventEmitter } = require('node:events');
const { all, get, run } = require('../db');
const { getSetting } = require('../settings');
const { route, fail } = require('../http');
const { cents, euros, localDate, addDays, isDate, str } = require('../utils');
const { isCash } = require('./movements');

const isAdmin = (user) => user.role === 'admin';
// The usual notes first; 500 € notes are no longer issued.
const NOTE_VALUES = [50, 20, 10, 5, 100, 200];
// Emits 'closed' with the new closing row; the Telegram summary listens to it.
const closingEvents = new EventEmitter();

// Sales without a payment method are counted as cash: that is what they are when the method is not asked.
function cashOfDay(date) {
  const rows = all(`SELECT type, amount, payment_method, cash_source FROM movements WHERE date = ? AND deleted_at IS NULL`, date);
  const inCash = (row) => isCash(row.payment_method) || !row.payment_method;
  const sales = rows.filter(row => row.type === 'sale' && inCash(row)).reduce((sum, row) => sum + row.amount, 0);
  const expenses = rows.filter(row => row.type === 'expense' && inCash(row) && row.cash_source !== 'jar').reduce((sum, row) => sum + row.amount, 0);
  return { sales, expenses, expected: sales - expenses };
}

// The expected cash gives the expenses away (cash sales are on the Caja screen), so workers who may not
// see every expense close blind: they only type what they take.
const seesExpectedCash = (user) => {
  const permissions = getSetting('permissions');
  return isAdmin(user) || (permissions.worker_see_daily_sales && permissions.worker_see_daily_expenses);
};

function closingResponse(closing, user) {
  if (!closing) return null;
  const response = {
    id: closing.id, date: closing.date, closed_by: closing.closed_by, notes: closing.notes,
    counted: JSON.parse(closing.counted || '{}'), user: closing.user_name || '', created_at: closing.created_at,
    taken: euros(closing.taken),
  };
  if (!seesExpectedCash(user)) return response;
  const tolerance = Number(getSetting('closing').tolerance) || 0;
  const difference = closing.taken - closing.expected;
  return { ...response, expected: euros(closing.expected), difference: euros(difference), balanced: Math.abs(difference) <= tolerance * 100 };
}

const findClosing = (where, value) => get(`SELECT c.*, u.name AS user_name FROM cash_closings c
                                          LEFT JOIN users u ON u.id = c.user_id WHERE ${where}`, value);

// Workers close the till of today, and look back as far as their history allows.
function closingDate(user, requested, { forWriting = false } = {}) {
  const today = localDate();
  const date = isDate(requested) ? requested : today;
  if (isAdmin(user)) return date;
  if (forWriting && date !== today) fail(403, 'Solo puedes cerrar la caja de hoy');
  const oldestAllowed = addDays(today, -(Number(getSetting('permissions').worker_history_days) || 0));
  if (date > today || date < oldestAllowed) fail(403, 'No tienes permiso para consultar ese día');
  return date;
}

function closingFields(body) {
  const closedBy = str(body.closed_by, 60);
  if (!closedBy) fail(400, 'Elige quién cierra la caja');
  const taken = cents(body.taken);
  if (taken === null || taken < 0) fail(400, 'Escribe el dinero que te llevas (los billetes, ya sin el fondo)');
  const counted = {};
  for (const value of NOTE_VALUES) {
    const units = parseInt(body.counted?.[value], 10);
    if (units > 0) counted[value] = Math.min(units, 10000);
  }
  return { closedBy, taken, counted: JSON.stringify(counted), notes: str(body.notes, 300) };
}

route('GET', '/api/closing', 'user', ({ user, query }) => {
  const date = closingDate(user, query.date);
  const settings = getSetting('closing');
  const cash = cashOfDay(date);
  const canSeeCash = seesExpectedCash(user);
  // Recent days with sales but no closing, so a forgotten one is noticed. Only from the first closing on:
  // before the shop started closing in the app, every day would look forgotten.
  const firstClosing = get('SELECT MIN(date) AS date FROM cash_closings').date;
  const from = firstClosing && firstClosing > addDays(date, -7) ? firstClosing : addDays(date, -7);
  const unclosed = !firstClosing ? [] : all(`SELECT DISTINCT m.date FROM movements m
                        WHERE m.type = 'sale' AND m.deleted_at IS NULL AND m.date BETWEEN ? AND ?
                          AND NOT EXISTS (SELECT 1 FROM cash_closings c WHERE c.date = m.date)
                        ORDER BY m.date DESC`, from, addDays(date, -1)).map(row => row.date);
  return {
    date,
    closing: closingResponse(findClosing('c.date = ?', date), user),
    expected: canSeeCash ? euros(cash.expected) : undefined,
    cash_sales: canSeeCash ? euros(cash.sales) : undefined,
    cash_expenses: canSeeCash ? euros(cash.expenses) : undefined,
    people: settings.people, tolerance: Number(settings.tolerance) || 0, float_text: settings.float_text,
    note_values: NOTE_VALUES, unclosed,
  };
});

route('POST', '/api/closing', 'user', ({ user, body }) => {
  const date = closingDate(user, body.date, { forWriting: true });
  if (findClosing('c.date = ?', date)) fail(400, 'La caja de este día ya está cerrada. Un administrador puede corregirla.');
  const f = closingFields(body);
  const { id } = run(`INSERT INTO cash_closings (date, closed_by, taken, expected, counted, notes, user_id) VALUES (?,?,?,?,?,?,?)`,
    date, f.closedBy, f.taken, cashOfDay(date).expected, f.counted, f.notes, user.id);
  const closing = findClosing('c.id = ?', id);
  closingEvents.emit('closed', closing);
  return closingResponse(closing, user);
});

// The expected cash is worked out again: sales or expenses of that day may have been corrected since.
route('PUT', '/api/admin/closing/:id', 'admin', ({ user, params, body }) => {
  const closing = findClosing('c.id = ?', Number(params.id));
  if (!closing) fail(404, 'Cierre no encontrado');
  const f = closingFields(body);
  run(`UPDATE cash_closings SET closed_by=?, taken=?, expected=?, counted=?, notes=?, updated_at=datetime('now','localtime') WHERE id=?`,
    f.closedBy, f.taken, cashOfDay(closing.date).expected, f.counted, f.notes, closing.id);
  return closingResponse(findClosing('c.id = ?', closing.id), user);
});

route('DELETE', '/api/admin/closing/:id', 'admin', ({ params }) => {
  run('DELETE FROM cash_closings WHERE id = ?', Number(params.id));
  return { ok: true };
});

// ---- Saved cash, read like a bank statement: newest first, with the balance after each entry.
const ENTRY_KINDS = { deposit: -1, withdrawal: -1, income: 1 };

function savedCashEntries() {
  const closings = all('SELECT id, date, created_at, closed_by, taken, expected FROM cash_closings').map(closing => ({
    kind: 'closing', closing_id: closing.id, date: closing.date, created_at: closing.created_at, amount: closing.taken,
    concept: `Cerró ${closing.closed_by}`, difference: closing.taken - closing.expected,
  }));
  const expenses = all(`SELECT m.id, m.date, m.created_at, m.amount, m.description, c.name AS category FROM movements m
                        LEFT JOIN categories c ON c.id = m.category_id
                        WHERE m.type = 'expense' AND m.cash_source = 'jar' AND m.deleted_at IS NULL`).map(expense => ({
    kind: 'expense', movement_id: expense.id, date: expense.date, created_at: expense.created_at, amount: -expense.amount,
    concept: [expense.category, expense.description].filter(Boolean).join(' · '),
  }));
  const typed = all('SELECT id, date, created_at, kind, amount, concept FROM cash_entries').map(entry => ({ ...entry }));
  const entries = [...closings, ...expenses, ...typed]
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.created_at).localeCompare(String(b.created_at)));
  let balance = 0;
  for (const entry of entries) {
    balance += entry.amount;
    entry.balance = balance;
  }
  return { entries, balance };
}

route('GET', '/api/admin/cash-account', 'admin', () => {
  const { entries, balance } = savedCashEntries();
  const tolerance = (Number(getSetting('closing').tolerance) || 0) * 100;
  return {
    balance: euros(balance),
    tolerance: tolerance / 100,
    entries: entries.reverse().slice(0, 1000).map(entry => ({
      ...entry,
      amount: euros(entry.amount), balance: euros(entry.balance),
      difference: entry.difference === undefined ? undefined : euros(entry.difference),
      balanced: entry.difference === undefined ? undefined : Math.abs(entry.difference) <= tolerance,
    })),
  };
});

// body: { kind: 'deposit' | 'withdrawal' | 'income', amount, concept, date } or { kind: 'adjustment', balance }
route('POST', '/api/admin/cash-account', 'admin', ({ user, body }) => {
  const date = isDate(body.date) ? body.date : localDate();
  let amount;
  let concept = str(body.concept, 200);
  if (body.kind === 'adjustment') {
    const real = cents(body.balance);
    if (real === null || real < 0) fail(400, 'Escribe el dinero que hay de verdad');
    amount = real - savedCashEntries().balance;
    if (!amount) return { ok: true, unchanged: true };
  } else {
    if (!ENTRY_KINDS[body.kind]) fail(400, 'Tipo de movimiento no válido');
    const value = cents(body.amount);
    if (!value || value <= 0) fail(400, 'El importe debe ser mayor que 0');
    amount = value * ENTRY_KINDS[body.kind];
  }
  const { id } = run('INSERT INTO cash_entries (date, kind, amount, concept, user_id) VALUES (?,?,?,?,?)',
    date, body.kind, amount, concept, user.id);
  return { ok: true, id };
});

route('DELETE', '/api/admin/cash-account/:id', 'admin', ({ params }) => {
  run('DELETE FROM cash_entries WHERE id = ?', Number(params.id));
  return { ok: true };
});

module.exports = { closingEvents, cashOfDay, savedCashEntries };
