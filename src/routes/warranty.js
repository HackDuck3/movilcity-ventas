'use strict';
// Everything the shop knows about one IMEI: when it was sold and how much warranty is left, repairs,
// whether it is in stock and whether it was bought second-hand. For the counter, when a customer
// comes back with a phone.
const { all, get } = require('../db');
const { getSetting } = require('../settings');
const { route, fail } = require('../http');
const { euros, localDate } = require('../utils');
const { oldestDateVisibleTo } = require('./invoices');

// Warranties are free text ("Garantía legal de 3 años desde la entrega."): the first length found is used.
const UNITS = [[/^a[ñn]o/, 'years'], [/^mes/, 'months'], [/^semana/, 'weeks'], [/^d[ií]a/, 'days']];

function warrantyEnd(text, fromDate) {
  const match = String(text || '').toLowerCase().match(/(\d+)\s*(a[ñn]os?|mes(?:es)?|semanas?|d[ií]as?)/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = UNITS.find(([pattern]) => pattern.test(match[2]))[1];
  const end = new Date(`${fromDate}T12:00:00`);
  if (unit === 'years') end.setFullYear(end.getFullYear() + amount);
  if (unit === 'months') end.setMonth(end.getMonth() + amount);
  if (unit === 'weeks') end.setDate(end.getDate() + amount * 7);
  if (unit === 'days') end.setDate(end.getDate() + amount);
  return localDate(end);
}

const daysUntil = (date) => Math.round((new Date(`${date}T12:00:00`) - new Date(`${localDate()}T12:00:00`)) / 86400000);

function withEnd(entry, text, fromDate) {
  const ends = fromDate ? warrantyEnd(text, fromDate) : null;
  return { ...entry, ends_on: ends, days_left: ends ? daysUntil(ends) : null };
}

// Lines of tickets and invoices that name the IMEI, with the units already returned.
function salesOf(imei, user) {
  const visibleFrom = oldestDateVisibleTo(user);
  const documents = all(`SELECT id, kind, number, date, items FROM invoices
                         WHERE voided = 0 AND rectifies_id IS NULL AND items LIKE ? ORDER BY date DESC, id DESC LIMIT 20`, `%${imei}%`);
  return documents.flatMap(invoice => {
    const returned = new Map();
    for (const refund of all('SELECT items FROM invoices WHERE rectifies_id = ? AND voided = 0', invoice.id)) {
      for (const item of JSON.parse(refund.items)) returned.set(item.line, (returned.get(item.line) || 0) + Math.abs(item.qty));
    }
    return JSON.parse(invoice.items)
      .map((item, line) => ({ item, line }))
      .filter(({ item }) => `${item.description} ${item.detail || ''}`.includes(imei))
      .map(({ item, line }) => withEnd({
        source: 'invoice', invoice_id: invoice.id, kind: invoice.kind, number: invoice.number, date: invoice.date,
        description: item.description, price: euros(item.price), warranty: item.warranty, warranty_text: item.warranty_text,
        returned: (returned.get(line) || 0) >= (Number(item.qty) || 1),
        can_open: invoice.date >= visibleFrom,
      }, item.warranty_text, invoice.date));
  });
}

// A phone sold from stock without a ticket still has the warranty of its condition.
function stockSalesWithoutTicket(imei) {
  const warranties = getSetting('invoice').warranties;
  const byCondition = { new: 'Producto nuevo', used: 'Segunda mano / reacondicionado' };
  return all(`SELECT d.brand, d.model, d.condition, d.sold_on, d.price FROM devices d
              LEFT JOIN movements m ON m.id = d.movement_id
              WHERE d.imei = ? AND d.sold_on IS NOT NULL AND m.invoice_id IS NULL`, imei)
    .map(device => {
      const warranty = warranties.find(candidate => candidate.name === byCondition[device.condition]);
      return withEnd({
        source: 'stock', date: device.sold_on, description: [device.brand, device.model].filter(Boolean).join(' '),
        price: device.price == null ? null : euros(device.price),
        warranty: warranty?.name || '', warranty_text: warranty?.text || '', returned: false, can_open: false,
      }, warranty?.text, device.sold_on);
    });
}

function repairsOf(imei) {
  const warranty = getSetting('invoice').warranties.find(candidate => candidate.name === 'Reparación');
  return all(`SELECT id, number, date, brand, model, status, ready_at, collected_at FROM repairs
              WHERE voided = 0 AND imei = ? ORDER BY date DESC, id DESC LIMIT 10`, imei)
    .map(repair => withEnd({
      id: repair.id, number: repair.number, date: repair.date,
      description: [repair.brand, repair.model].filter(Boolean).join(' '),
      stage: repair.status === 'collected' ? 'collected' : repair.ready_at ? 'ready' : 'pending',
      collected_on: repair.collected_at ? repair.collected_at.slice(0, 10) : null,
      warranty_text: warranty?.text || '',
    }, warranty?.text, repair.collected_at ? repair.collected_at.slice(0, 10) : null));
}

route('GET', '/api/warranty', 'user', ({ user, query }) => {
  const imei = String(query.imei || '').replace(/\D/g, '');
  if (imei.length < 14 || imei.length > 17) fail(400, 'Escribe el IMEI completo (15 cifras)');
  const inStock = get('SELECT id, brand, model, price, purchased_on FROM devices WHERE imei = ? AND sold_on IS NULL', imei);
  const purchase = user.role === 'admin' || getSetting('permissions').worker_create_purchases
    ? get('SELECT id, number, date FROM purchases WHERE imei = ? AND voided = 0 ORDER BY id DESC', imei)
    : null;
  return {
    imei,
    sales: [...salesOf(imei, user), ...stockSalesWithoutTicket(imei)].sort((a, b) => b.date.localeCompare(a.date)),
    repairs: repairsOf(imei),
    in_stock: inStock ? { ...inStock, price: inStock.price == null ? null : euros(inStock.price) } : null,
    purchase: purchase || null,
  };
});

module.exports = { warrantyEnd };
