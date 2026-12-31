'use strict';
// Messages to the owner's Telegram: a summary of the day when the till is closed, and a reminder when it
// is still open at a set time. Only totals are sent, never customers, phones or IMEIs.
// The bot token is kept out of the regular settings, which every logged-in user receives.
const { all, get, run } = require('../db');
const { route, fail } = require('../http');
const { getSetting } = require('../settings');
const { str, localDate, addDays } = require('../utils');
const { totalsFor } = require('./stats');
const { STAGE_CONDITIONS } = require('./repairs');
const { isCash } = require('./movements');
const { closingEvents, cashOfDay, savedCashEntries } = require('./cash');

const SECRETS_KEY = 'secret:telegram';
const API_URL = process.env.TELEGRAM_API_URL || 'https://api.telegram.org';
const CHECK_INTERVAL = Number(process.env.TELEGRAM_CHECK_INTERVAL_MS) || 60e3;
const DEFAULT_SECRETS = { token: '', bot_name: '', chat_id: null, chat_name: '', reminder_time: '22:30', reminded_on: '' };
const TOKEN_PATTERN = /^\d{5,}:[\w-]{30,}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function readSecrets() {
  const row = get('SELECT value FROM settings WHERE key = ?', SECRETS_KEY);
  return { ...DEFAULT_SECRETS, ...(row ? JSON.parse(row.value) : {}) };
}

function writeSecrets(secrets) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    SECRETS_KEY, JSON.stringify(secrets));
}

const statusOf = (secrets) => ({
  has_bot: !!secrets.token, bot_name: secrets.bot_name,
  connected: !!(secrets.token && secrets.chat_id), chat_name: secrets.chat_name, reminder_time: secrets.reminder_time,
});

async function callTelegram(token, method, payload) {
  let response;
  try {
    response = await fetch(`${API_URL}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(15e3),
    });
  } catch {
    fail(502, 'No se puede hablar con Telegram. Revisa que el servidor tenga internet.');
  }
  const data = await response.json().catch(() => ({}));
  if (!data.ok) fail(response.status === 401 ? 400 : 502, response.status === 401 ? 'Telegram no reconoce ese token' : `Telegram respondió: ${data.description || response.status}`);
  return data.result;
}

async function send(text) {
  const secrets = readSecrets();
  if (!secrets.token || !secrets.chat_id) return false;
  await callTelegram(secrets.token, 'sendMessage', { chat_id: secrets.chat_id, text, parse_mode: 'HTML' });
  return true;
}

// ---- Message texts
const html = (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const moneyFormat = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
const money = (amountInCents) => moneyFormat.format((amountInCents || 0) / 100);
const longDate = (date) => new Date(`${date}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'numeric' });
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// Sales of the day by payment method, cash first and then the largest. Sales without a method count as cash, as in the closing.
function salesByMethod(date) {
  const totals = new Map();
  for (const row of all(`SELECT payment_method, SUM(amount) AS amount FROM movements
                         WHERE type = 'sale' AND deleted_at IS NULL AND date = ? GROUP BY payment_method`, date)) {
    const method = row.payment_method || 'Efectivo';
    totals.set(method, (totals.get(method) || 0) + row.amount);
  }
  return [...totals].filter(([, amount]) => amount).sort(([a, x], [b, y]) => isCash(b) - isCash(a) || y - x);
}

function expensesOfDay(date) {
  return get(`SELECT COALESCE(SUM(amount),0) AS total, COALESCE(SUM(CASE WHEN cash_source = 'jar' THEN amount ELSE 0 END),0) AS jar
              FROM movements WHERE type = 'expense' AND deleted_at IS NULL AND date = ?`, date);
}

const centsOf = (value) => Math.round(value * 100);

function closingSummary(closing) {
  const { date } = closing;
  const tolerance = (Number(getSetting('closing').tolerance) || 0) * 100;
  const totals = totalsFor(date, date);
  const lastWeek = totalsFor(addDays(date, -7), addDays(date, -7));
  const expenses = expensesOfDay(date);
  const difference = closing.taken - closing.expected;
  const differenceText = !difference ? 'cuadra justo'
    : `${Math.abs(difference) <= tolerance ? 'cuadra, ' : ''}${difference < 0 ? 'faltan' : 'sobran'} ${money(Math.abs(difference))}`;
  const ready = get(`SELECT COUNT(*) AS n FROM repairs r WHERE ${STAGE_CONDITIONS.ready}`).n;
  const time = String(closing.created_at || '').slice(11, 16);

  const lines = [
    `✅ <b>Caja cerrada</b> · ${html(longDate(date))}`,
    `Cerró ${html(closing.closed_by)}${time ? ` a las ${time}` : ''}`,
    '',
    `💶 Se llevó <b>${money(closing.taken)}</b> de ${money(closing.expected)} en efectivo · ${differenceText}`,
    '',
    `🧾 ${plural(totals.sales_count, 'venta', 'ventas')} · <b>${money(centsOf(totals.sales))}</b>`,
    ...salesByMethod(date).map(([method, amount]) => `   ${html(method)}: ${money(amount)}`),
    `📈 Beneficio: ${money(centsOf(totals.profit))}`,
  ];
  if (expenses.total) {
    lines.push(`📉 Gastos: ${money(expenses.total)}${expenses.jar ? ` (${money(expenses.jar)} del efectivo guardado)` : ''}`);
  }
  if (lastWeek.sales) lines.push(`📅 Mismo día de la semana pasada: ${money(centsOf(lastWeek.sales))}`);
  lines.push('', `🏦 Efectivo guardado: <b>${money(savedCashEntries().balance)}</b>`);
  if (ready) lines.push(`🔧 ${plural(ready, 'reparación lista', 'reparaciones listas')} para recoger`);
  return lines.join('\n');
}

function reminderText(date, time) {
  const totals = totalsFor(date, date);
  return [
    `⚠️ <b>Son las ${time} y la caja de hoy no está cerrada</b>`,
    `Hoy: ${plural(totals.sales_count, 'venta', 'ventas')} · ${money(centsOf(totals.sales))}, de ellos ${money(cashOfDay(date).expected)} en efectivo en los cajones.`,
  ].join('\n');
}

closingEvents.on('closed', (closing) => {
  send(closingSummary(closing)).catch(error => console.error('Telegram (cierre):', error.message));
});

// ---- Reminder: once a day, after the set time, if there were sales and nobody has closed.
async function checkReminder(now = new Date()) {
  const secrets = readSecrets();
  if (!secrets.token || !secrets.chat_id) return;
  const today = localDate(now);
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (secrets.reminded_on === today || time < secrets.reminder_time) return;
  if (get('SELECT 1 FROM cash_closings WHERE date = ?', today)) return;
  if (!get(`SELECT 1 FROM movements WHERE type = 'sale' AND deleted_at IS NULL AND date = ?`, today)) return;
  writeSecrets({ ...secrets, reminded_on: today });
  await send(reminderText(today, secrets.reminder_time));
}

function startReminders() {
  setInterval(() => checkReminder().catch(error => console.error('Telegram (aviso):', error.message)), CHECK_INTERVAL).unref();
}

// ---- Setup from Settings: paste the token, write to the bot, then pick up that chat.
route('GET', '/api/admin/telegram', 'admin', () => statusOf(readSecrets()));

route('POST', '/api/admin/telegram/token', 'admin', async ({ body }) => {
  const token = str(body.token, 100).replace(/\s/g, '');
  if (!TOKEN_PATTERN.test(token)) fail(400, 'Eso no parece un token de bot. Cópialo entero del mensaje de BotFather.');
  const bot = await callTelegram(token, 'getMe');
  writeSecrets({ ...readSecrets(), token, bot_name: bot.username || '', chat_id: null, chat_name: '' });
  return statusOf(readSecrets());
});

// The most recent private chat that wrote to the bot becomes the one that gets the messages.
route('POST', '/api/admin/telegram/connect', 'admin', async () => {
  const secrets = readSecrets();
  if (!secrets.token) fail(400, 'Primero pega el token del bot');
  const updates = await callTelegram(secrets.token, 'getUpdates', { allowed_updates: ['message'] });
  const chat = updates.map(update => update.message?.chat).filter(candidate => candidate && candidate.type === 'private').pop();
  if (!chat) fail(400, `Aún no le has escrito al bot. Abre Telegram, busca @${secrets.bot_name} y pulsa Iniciar.`);
  writeSecrets({ ...secrets, chat_id: chat.id, chat_name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '' });
  await send('👋 Listo: aquí te llegarán el resumen al cerrar la caja y el aviso si se queda sin cerrar.');
  return statusOf(readSecrets());
});

route('PUT', '/api/admin/telegram', 'admin', ({ body }) => {
  const time = str(body.reminder_time, 5);
  if (!TIME_PATTERN.test(time)) fail(400, 'Escribe la hora como 22:30');
  const secrets = readSecrets();
  // A new time today can remind again.
  writeSecrets({ ...secrets, reminder_time: time, reminded_on: time === secrets.reminder_time ? secrets.reminded_on : '' });
  return statusOf(readSecrets());
});

route('POST', '/api/admin/telegram/test', 'admin', async () => {
  const date = localDate();
  const closing = get('SELECT * FROM cash_closings WHERE date = ?', date);
  if (!await send(closing ? closingSummary(closing) : `🔔 Mensaje de prueba. Ahora mismo, sin cerrar la caja:\n${reminderText(date, new Date().toTimeString().slice(0, 5))}`)) {
    fail(400, 'Telegram no está conectado');
  }
  return { ok: true };
});

route('DELETE', '/api/admin/telegram', 'admin', () => {
  writeSecrets({ ...DEFAULT_SECRETS, reminder_time: readSecrets().reminder_time });
  return statusOf(readSecrets());
});

module.exports = { startReminders, checkReminder };
