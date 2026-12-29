'use strict';
// Phone stock: each device is added with its cost and sold with one click, so profit is never typed by hand.
const { all, get, run, tx } = require('../db');
const { getSetting } = require('../settings');
const { route, fail } = require('../http');
const { cents, euros, localDate, isDate, str, searchFilter, memorySize } = require('../utils');
const { recordSale } = require('./movements');

const isAdmin = (user) => user.role === 'admin';

function requireModule() {
  if (!getSetting('modules').stock) fail(403, 'El módulo de stock está desactivado');
}

// The cost reveals the profit, so workers only see it when they are allowed to see profit.
function toResponse(device, user) {
  const canSeeCost = isAdmin(user) || getSetting('permissions').worker_see_daily_profit;
  return {
    ...device,
    cost: canSeeCost ? euros(device.cost) : undefined,
    price: device.price == null ? null : euros(device.price),
  };
}

function findDevice(id) {
  const device = get('SELECT * FROM devices WHERE id = ?', Number(id));
  if (!device) fail(404, 'Móvil no encontrado');
  return device;
}

function fieldsFromBody(body) {
  const fields = {
    brand: str(body.brand, 60),
    model: str(body.model, 80),
    ram: memorySize(body.ram),
    storage: memorySize(body.storage, { terabytesUpTo: 2 }),
    imei: str(body.imei, 40),
    condition: body.condition === 'used' ? 'used' : 'new',
    cost: cents(body.cost),
    price: cents(body.price),
    notes: str(body.notes, 300),
    purchased_on: isDate(body.purchased_on) ? body.purchased_on : localDate(),
  };
  if (!fields.model) fail(400, 'Indica el modelo');
  if (fields.cost === null || fields.cost < 0) fail(400, 'Indica lo que te costó el móvil');
  return fields;
}

route('GET', '/api/stock', 'user', ({ user, query }) => {
  requireModule();
  const conditions = [query.sold === '1' ? 'd.sold_on IS NOT NULL' : 'd.sold_on IS NULL'];
  const values = [];
  if (query.q) {
    const match = searchFilter(query.q, { words: ['d.brand', 'd.model', 'd.ram', 'd.storage', 'd.notes'], whole: ['d.imei'] });
    conditions.push(match.condition);
    values.push(...match.values);
  }
  const devices = all(`SELECT d.* FROM devices d WHERE ${conditions.join(' AND ')}
                       ORDER BY COALESCE(d.sold_on, d.purchased_on) DESC, d.id DESC LIMIT ?`, ...values, query.sold === '1' ? 500 : 5000);
  return devices.map(device => toResponse(device, user));
});

route('POST', '/api/admin/stock', 'admin', ({ user, body }) => {
  requireModule();
  const f = fieldsFromBody(body);
  const { id } = run(`INSERT INTO devices (brand, model, ram, storage, imei, condition, cost, price, notes, purchased_on, user_id)
                      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    f.brand, f.model, f.ram, f.storage, f.imei, f.condition, f.cost, f.price, f.notes, f.purchased_on, user.id);
  return { ok: true, id };
});

// Adds a whole delivery note at once: either every phone is saved or none is.
route('POST', '/api/admin/stock/bulk', 'admin', ({ user, body }) => {
  requireModule();
  const devices = (Array.isArray(body.devices) ? body.devices : []).map(fieldsFromBody);
  if (!devices.length) fail(400, 'No hay ningún móvil que añadir');
  const repeated = devices.find(device => device.imei && get('SELECT 1 AS found FROM devices WHERE imei = ? AND sold_on IS NULL', device.imei));
  if (repeated) fail(400, `El IMEI ${repeated.imei} ya está en stock`);
  tx(() => devices.forEach(f => run(
    `INSERT INTO devices (brand, model, ram, storage, imei, condition, cost, price, notes, purchased_on, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    f.brand, f.model, f.ram, f.storage, f.imei, f.condition, f.cost, f.price, f.notes, f.purchased_on, user.id)));
  return { ok: true, added: devices.length };
});

route('PUT', '/api/admin/stock/:id', 'admin', ({ params, body }) => {
  const device = findDevice(params.id);
  if (device.sold_on) fail(400, 'Este móvil ya está vendido');
  const f = fieldsFromBody(body);
  // The printed label shows the name, memory and price: if any of them changes, the label is out of date.
  const labelChanged = ['brand', 'model', 'ram', 'storage', 'price'].some(field => f[field] !== device[field]);
  run(`UPDATE devices SET brand=?, model=?, ram=?, storage=?, imei=?, condition=?, cost=?, price=?, notes=?, purchased_on=?,
       label_printed_at = CASE WHEN ? THEN NULL ELSE label_printed_at END WHERE id=?`,
    f.brand, f.model, f.ram, f.storage, f.imei, f.condition, f.cost, f.price, f.notes, f.purchased_on, labelChanged ? 1 : 0, device.id);
  return { ok: true };
});

// The last sale price of each model, newest first, so the admin can reuse it (prices follow the competition,
// so the app never works one out). The browser matches models ignoring colour and spacing.
route('GET', '/api/admin/stock/recent-prices', 'admin', () => all(`
  SELECT brand, model, ram, storage, price, COALESCE(sold_on, purchased_on) AS date, MAX(id) AS id
  FROM devices WHERE price IS NOT NULL
  GROUP BY brand, model, ram, storage ORDER BY id DESC LIMIT 3000`)
  .map(({ id, ...row }) => ({ ...row, price: euros(row.price) })));

// The labels of these phones have just been printed.
route('POST', '/api/stock/labels-printed', 'user', ({ body }) => {
  requireModule();
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Number.isInteger).slice(0, 1000);
  const now = new Date();
  const stamp = `${localDate(now)} ${now.toTimeString().slice(0, 5)}`;
  tx(() => ids.forEach(id => run('UPDATE devices SET label_printed_at = ? WHERE id = ? AND sold_on IS NULL', stamp, id)));
  return { ok: true };
});

route('DELETE', '/api/admin/stock/:id', 'admin', ({ params }) => {
  const device = findDevice(params.id);
  if (device.sold_on) fail(400, 'Un móvil vendido no se puede borrar: forma parte del historial');
  // A second-hand purchase keeps its contract: it only stops pointing at the phone.
  tx(() => {
    run('UPDATE purchases SET device_id = NULL WHERE device_id = ?', device.id);
    run('DELETE FROM devices WHERE id = ?', device.id);
  });
  return { ok: true };
});

route('POST', '/api/stock/:id/sell', 'user', ({ user, params, body }) => {
  requireModule();
  const device = findDevice(params.id);
  if (device.sold_on) fail(400, 'Este móvil ya está vendido');
  const price = cents(body.price);
  if (!price || price <= 0) fail(400, 'Indica el precio de venta');

  return tx(() => {
    const memory = [device.ram, device.storage].filter(Boolean).join('/');
    const description = [device.brand, device.model, memory, device.imei && `IMEI ${device.imei}`].filter(Boolean).join(' ');
    const movementId = recordSale({
      category_id: body.category_id,
      amount: euros(price),
      profit: euros(price - device.cost),
      payment_method: body.payment_method,
      description,
    }, user);
    run('UPDATE devices SET sold_on = ?, movement_id = ? WHERE id = ?', localDate(), movementId, device.id);
    return { ok: true, movement_id: movementId, description };
  });
});
