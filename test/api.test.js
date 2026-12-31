// End-to-end smoke test: boots the real server on a temporary database and walks through the main flows.
// Run with:  npm test
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4100 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'movilcity-test-'));
let server;

// A stand-in for api.telegram.org that records what the app sends.
const telegramCalls = [];
const fakeTelegram = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const [, token, method] = req.url.match(/^\/bot([^/]+)\/(\w+)$/) || [];
    telegramCalls.push({ token, method, body: JSON.parse(raw || '{}') });
    const results = {
      getMe: { username: 'shop_bot' },
      getUpdates: [{ message: { chat: { id: 42, type: 'private', first_name: 'Owner' } } }],
      sendMessage: { message_id: 1 },
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: results[method] }));
  });
});
const sentMessages = () => telegramCalls.filter(call => call.method === 'sendMessage').map(call => call.body.text);

function client() {
  let cookie = '';
  return async function request(method, url, body, headers = {}) {
    const isJson = body !== undefined && !(body instanceof Uint8Array);
    const res = await fetch(BASE + url, {
      method,
      headers: { 'X-Requested-With': 'app', Cookie: cookie, ...(isJson ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: isJson ? JSON.stringify(body) : body,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data };
  };
}

const admin = client();
const worker = client();

before(async () => {
  await new Promise(resolve => fakeTelegram.listen(0, '127.0.0.1', resolve));
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir,
      TELEGRAM_API_URL: `http://127.0.0.1:${fakeTelegram.address().port}`, TELEGRAM_CHECK_INTERVAL_MS: '100',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (chunk) => { if (String(chunk).includes('localhost')) resolve(); });
    server.on('exit', (code) => reject(new Error(`server exited with code ${code}`)));
  });
});

after(() => {
  server.kill();
  fakeTelegram.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('first run creates the admin account', async () => {
  assert.equal((await admin('GET', '/api/status')).data.needsSetup, true);
  const setup = await admin('POST', '/api/setup', { username: 'owner', name: 'Owner', password: 'secret1', shopName: 'Test Shop' });
  assert.equal(setup.status, 200);
  const me = await admin('GET', '/api/me');
  assert.equal(me.data.user.role, 'admin');
  assert.equal(me.data.settings.shop.name, 'Test Shop');
});

test('requests without a session are rejected', async () => {
  assert.equal((await client()('GET', '/api/day')).status, 401);
});

test('login rejects a wrong password', async () => {
  assert.equal((await client()('POST', '/api/login', { username: 'owner', password: 'nope' })).status, 401);
});

test('seeded products carry a default warranty', async () => {
  const { data } = await admin('GET', '/api/categories');
  const byName = Object.fromEntries(data.map(c => [c.name, c]));
  assert.equal(byName['Movil'].warranty, 'Producto nuevo');
  assert.equal(byName['Reparacion'].warranty, 'Reparación');
  assert.equal(byName['Tarjeta SIM'].warranty, '');
});

test('admin manages products', async () => {
  const created = await admin('POST', '/api/admin/categories', { kind: 'sale', name: 'Test product', warranty: 'Software' });
  assert.equal(created.status, 200);
  const updated = await admin('PUT', `/api/admin/categories/${created.data.id}`, { name: 'Renamed product', default_price: 9.5 });
  assert.equal(updated.status, 200);
  const all = (await admin('GET', '/api/categories?all=1')).data;
  const product = all.find(c => c.id === created.data.id);
  assert.deepEqual([product.name, product.default_price, product.warranty], ['Renamed product', 9.5, 'Software']);
});

test('products can be reordered and users change their own password', async () => {
  const sales = (await admin('GET', '/api/categories')).data.filter(c => c.kind === 'sale');
  const reversed = sales.map(c => c.id).reverse();
  assert.equal((await admin('POST', '/api/admin/categories/reorder', { ids: reversed })).status, 200);
  await admin('POST', '/api/admin/categories/reorder', { ids: sales.map(c => c.id) });

  assert.equal((await admin('POST', '/api/me/password', { current: 'wrong', password: 'secret2' })).status, 400);
  assert.equal((await admin('POST', '/api/me/password', { current: 'secret1', password: 'secret2' })).status, 200);
  assert.equal((await client()('POST', '/api/login', { username: 'owner', password: 'secret2' })).status, 200);
});

test('sales and expenses add up in the daily register', async () => {
  const categories = (await admin('GET', '/api/categories')).data;
  const sale = categories.find(c => c.kind === 'sale');
  const expense = categories.find(c => c.kind === 'expense');
  const created = await admin('POST', '/api/movements', { type: 'sale', category_id: sale.id, amount: '20,50', profit: 8, payment_method: 'Efectivo' });
  assert.equal(created.status, 200);
  // The payment method is never assumed: without it the entry is refused.
  assert.equal((await admin('POST', '/api/movements', { type: 'expense', category_id: expense.id, amount: 5 })).status, 400);
  await admin('POST', '/api/movements', { type: 'expense', category_id: expense.id, amount: 5, payment_method: 'Efectivo' });
  assert.equal((await admin('POST', '/api/movements', { type: 'sale', category_id: sale.id, amount: 10, profit: 11 })).status, 400);

  const day = (await admin('GET', '/api/day')).data;
  assert.deepEqual([day.totals.sales, day.totals.profit, day.totals.expenses, day.totals.balance], [20.5, 8, 5, 15.5]);

  await admin('PUT', `/api/movements/${created.data.id}`, { category_id: sale.id, amount: 30, profit: 10, payment_method: 'Efectivo' });
  assert.equal((await admin('GET', '/api/day')).data.totals.sales, 30);

  await admin('DELETE', `/api/movements/${created.data.id}`);
  assert.equal((await admin('GET', '/api/day')).data.totals.sales, 0);
  await admin('POST', `/api/admin/movements/${created.data.id}/restore`);
  assert.equal((await admin('GET', '/api/day')).data.totals.sales, 30);
});

test('tickets and invoices use separate numbering, warranties and the VAT switch', async () => {
  const ticket = await admin('POST', '/api/invoices', {
    kind: 'ticket', show_vat: false, discount: 2,
    items: [{ description: 'Funda', qty: 2, price: 6, warranty: 'Producto nuevo' }, { description: 'SIM', qty: 1, price: 10, warranty: 'Unknown' }],
  });
  assert.equal(ticket.data.number, 'T-1');
  const saved = (await admin('GET', `/api/invoices/${ticket.data.id}`)).data;
  assert.deepEqual([saved.subtotal, saved.total, saved.show_vat], [22, 20, false]);
  assert.match(saved.items[0].warranty_text, /3 años/);
  assert.equal(saved.items[1].warranty, '');

  assert.equal((await admin('POST', '/api/invoices', { kind: 'factura', items: [{ description: 'Movil', price: 100 }] })).status, 400);

  const invoice = await admin('POST', '/api/invoices', {
    kind: 'factura', replaces_id: ticket.data.id, show_vat: true,
    customer_name: 'Customer', customer_nif: 'X', customer_address: 'Street 1',
    customer_postcode: '28001', customer_city: 'Madrid', customer_province: 'Madrid',
    items: [{ description: 'Funda', qty: 2, price: 6 }],
  });
  assert.equal(invoice.data.number, '1');
  const full = (await admin('GET', `/api/invoices/${invoice.data.id}`)).data;
  assert.deepEqual([full.show_vat, full.replaces_number], [true, 'T-1']);
  assert.deepEqual([full.customer_postcode, full.customer_city, full.customer_province], ['28001', 'MADRID', 'MADRID']); // customer details are stored in capitals

  assert.equal((await admin('GET', '/api/invoices?kind=ticket')).data.length, 1);
  await admin('POST', `/api/invoices/${invoice.data.id}/void`);
  assert.equal((await admin('GET', `/api/invoices/${invoice.data.id}`)).data.voided, 1);
});

test('an invoice can register its sale in the daily register', async () => {
  const sale = (await admin('GET', '/api/categories')).data.find(c => c.kind === 'sale');
  const before = (await admin('GET', '/api/day')).data.sales.length;
  await admin('POST', '/api/invoices', {
    kind: 'ticket', items: [{ description: 'Cable', price: 7 }],
    register: { category_id: sale.id, profit: 3, payment_method: 'Tarjeta' },
  });
  const day = (await admin('GET', '/api/day')).data;
  assert.equal(day.sales.length, before + 1);
  assert.ok(day.sales.at(-1).invoice_id);
});

test('repair receipts are numbered, editable and tracked until collected', async () => {
  assert.equal((await admin('POST', '/api/repairs', { model: 'Phone' })).status, 400);
  const created = await admin('POST', '/api/repairs', {
    brand: 'Brand', model: 'Phone 15', customer_name: 'Customer', customer_phone: '600000000',
    unlock_code: '1234', pattern: '1-2-3-6', faults: ['Batería', 'Táctil / cristal'], notes: 'Leaves SIM', amount: '169',
  });
  assert.equal(created.data.number, 'R-1');
  const saved = (await admin('GET', `/api/repairs/${created.data.id}`)).data;
  assert.deepEqual([saved.amount, saved.status, saved.faults.length, saved.pattern], [169, 'pending', 2, '1-2-3-6']);

  await admin('PUT', `/api/repairs/${created.data.id}`, { ...saved, amount: 150, pattern: 'not-a-pattern' });
  await admin('POST', `/api/repairs/${created.data.id}/status`, { status: 'collected' });
  const collected = (await admin('GET', `/api/repairs/${created.data.id}`)).data;
  assert.deepEqual([collected.amount, collected.status, collected.pattern], [150, 'collected', '']);
  assert.ok(collected.collected_at);

  assert.equal((await admin('GET', '/api/repairs?status=pending')).data.length, 0);
  assert.equal((await admin('GET', '/api/repairs?q=Phone')).data.length, 1);
});

test('collecting a repair can charge it in the cash register once', async () => {
  const category = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Reparacion');
  const repair = await admin('POST', '/api/repairs', { model: 'Phone', customer_phone: '600', notes: 'Screen', amount: 50 });
  assert.equal((await admin('GET', '/api/repairs/summary')).data.pending, 1);

  const before = (await admin('GET', '/api/day')).data.totals;
  const register = { category_id: category.id, amount: 60, profit: 40, payment_method: 'Efectivo' };
  const collected = await admin('POST', `/api/repairs/${repair.data.id}/status`, { status: 'collected', register });
  assert.ok(collected.data.movement_id);
  const after = (await admin('GET', '/api/day')).data.totals;
  assert.deepEqual([after.sales - before.sales, after.profit - before.profit], [60, 40]);
  assert.equal((await admin('GET', `/api/repairs/${repair.data.id}`)).data.amount, 60);

  await admin('POST', `/api/repairs/${repair.data.id}/status`, { status: 'pending' });
  assert.equal((await admin('POST', `/api/repairs/${repair.data.id}/status`, { status: 'collected', register })).status, 400);
});

test('a repair goes through ready, keeps its due date and discounts the deposit', async () => {
  const category = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Reparacion');
  const before = (await admin('GET', '/api/day')).data.totals;
  const repair = await admin('POST', '/api/repairs', {
    model: 'Deposit phone', customer_phone: '611', notes: 'Screen', amount: 100, deposit: 30, due_on: '2030-01-15',
    register_deposit: { category_id: category.id, payment_method: 'Efectivo' },
  });
  const id = repair.data.id;
  assert.equal((await admin('POST', '/api/repairs', { model: 'X', customer_phone: '1', notes: 'Y', amount: 10, deposit: 20 })).status, 400);

  let saved = (await admin('GET', `/api/repairs/${id}`)).data;
  assert.deepEqual([saved.deposit, saved.due_on, saved.stage], [30, '2030-01-15', 'pending']);
  assert.equal((await admin('GET', '/api/day')).data.totals.sales - before.sales, 30);

  await admin('POST', `/api/repairs/${id}/status`, { status: 'ready' });
  assert.equal((await admin('GET', `/api/repairs/${id}`)).data.stage, 'ready');
  assert.deepEqual((await admin('GET', '/api/repairs?status=ready')).data.map(r => r.id), [id]);
  assert.equal((await admin('GET', '/api/repairs/summary')).data.ready, 1);

  await admin('PUT', `/api/repairs/${id}`, { ...saved, deposit: 5 });
  assert.equal((await admin('GET', `/api/repairs/${id}`)).data.deposit, 30);

  const tooMuch = { category_id: category.id, amount: 70, profit: 101, payment_method: 'Tarjeta' };
  assert.equal((await admin('POST', `/api/repairs/${id}/status`, { status: 'collected', register: tooMuch })).status, 400);
  const register = { category_id: category.id, amount: 70, profit: 85, payment_method: 'Tarjeta' };
  await admin('POST', `/api/repairs/${id}/status`, { status: 'collected', register });
  saved = (await admin('GET', `/api/repairs/${id}`)).data;
  assert.deepEqual([saved.stage, saved.amount], ['collected', 100]);
  const after = (await admin('GET', '/api/day')).data.totals;
  assert.deepEqual([after.sales - before.sales, after.profit - before.profit], [100, 85]);
});

test('one search finds tickets, repairs, stock and movements', async () => {
  const found = (await admin('GET', '/api/search?q=Deposit')).data;
  assert.equal(found.repairs[0].title, 'Deposit phone');
  assert.ok(found.movements.some(m => m.title.includes('Señal reparación')));
  assert.equal((await admin('GET', '/api/search?q=Funda')).data.invoices.length, 2);
  assert.equal((await admin('GET', '/api/search?q=x')).data.repairs.length, 0);
});

test('a repair can be for a laptop', async () => {
  assert.ok((await admin('GET', '/api/me')).data.settings.repairs.laptop_faults.includes('Formateo'));
  const created = await admin('POST', '/api/repairs', {
    device_type: 'laptop', brand: 'Brand', model: 'Book 14', imei: 'SN123', customer_phone: '622', faults: ['Formateo'],
  });
  const saved = (await admin('GET', `/api/repairs/${created.data.id}`)).data;
  assert.deepEqual([saved.device_type, saved.imei], ['laptop', 'SN123']);
  await admin('POST', `/api/repairs/${created.data.id}/status`, { status: 'collected' });
});

test('old pending repairs are listed as forgotten', async () => {
  const old = await admin('POST', '/api/repairs', { model: 'Old phone', customer_phone: '600', notes: 'Battery', date: '2020-01-01' });
  const forgotten = (await admin('GET', '/api/repairs?status=forgotten')).data;
  assert.deepEqual(forgotten.map(r => r.id), [old.data.id]);
  assert.equal((await admin('GET', '/api/repairs/summary')).data.forgotten, 1);
  await admin('POST', `/api/repairs/${old.data.id}/status`, { status: 'collected' });
});

test('selling a phone from stock records the sale with its profit', async () => {
  const category = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Movil');
  assert.equal((await admin('POST', '/api/admin/stock', { model: 'No cost' })).status, 400);
  const device = await admin('POST', '/api/admin/stock', { brand: 'Brand', model: 'A16', imei: '3500', condition: 'used', cost: 100, price: 150 });
  assert.equal((await admin('GET', '/api/stock')).data[0].cost, 100);

  const before = (await admin('GET', '/api/day')).data.totals;
  const sold = await admin('POST', `/api/stock/${device.data.id}/sell`, { price: 140, category_id: category.id, payment_method: 'Tarjeta' });
  assert.match(sold.data.description, /A16 IMEI 3500/);
  const after = (await admin('GET', '/api/day')).data.totals;
  assert.deepEqual([after.sales - before.sales, after.profit - before.profit], [140, 40]);

  assert.equal((await admin('GET', '/api/stock')).data.length, 0);
  assert.equal((await admin('GET', '/api/stock?sold=1')).data.length, 1);
  assert.equal((await admin('GET', '/api/search?q=3500')).data.stock[0].sold, true);
  assert.equal((await admin('POST', `/api/stock/${device.data.id}/sell`, { price: 140, category_id: category.id })).status, 400);
  assert.equal((await admin('DELETE', `/api/admin/stock/${device.data.id}`)).status, 400);
});

test('a phone keeps its RAM and storage for its label and its sale', async () => {
  const category = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Movil');
  const { data: { id } } = await admin('POST', '/api/admin/stock', { brand: 'Brand', model: 'A07', ram: '4 GB', storage: '128 GB', imei: '3511', cost: 90 });
  const listed = (await admin('GET', '/api/stock')).data.find(device => device.id === id);
  assert.deepEqual([listed.ram, listed.storage, listed.price], ['4 GB', '128 GB', null]);

  await admin('PUT', `/api/admin/stock/${id}`, { ...listed, storage: '256 GB', price: 129.9 });
  const edited = (await admin('GET', '/api/stock')).data.find(device => device.id === id);
  assert.deepEqual([edited.storage, edited.price], ['256 GB', 129.9]);

  const bulk = await admin('POST', '/api/admin/stock/bulk', { devices: [{ brand: 'Brand', model: 'A17', ram: '8 GB', storage: '256 GB', imei: '3512', cost: 150 }] });
  assert.equal(bulk.status, 200);
  assert.equal((await admin('GET', '/api/stock?q=3512')).data[0].ram, '8 GB');

  const sold = await admin('POST', `/api/stock/${id}/sell`, { price: 129.9, category_id: category.id, payment_method: 'Tarjeta' });
  assert.match(sold.data.description, /A07 4 GB\/256 GB IMEI 3511/);
  await admin('DELETE', `/api/movements/${sold.data.movement_id}`);
  const other = (await admin('GET', '/api/stock?q=3512')).data[0];
  await admin('DELETE', `/api/admin/stock/${other.id}`);
});

test('the label design comes with the settings and its colours are checked', async () => {
  const labels = (await admin('GET', '/api/me')).data.settings.labels;
  assert.deepEqual([labels.template, labels.width_mm, labels.joined], ['band', 58, true]);
  const saved = await admin('PUT', '/api/admin/settings/labels', { template: 'pill', color_accent: 'red; display:none', price_mm: '11', joined: false });
  assert.deepEqual([saved.data.template, saved.data.color_accent, saved.data.price_mm, saved.data.joined], ['pill', '#1f5fbf', 11, false]);
  await admin('PUT', '/api/admin/settings/labels', { template: 'band', price_mm: 9, joined: true });
});

test('buying a used phone adds it to stock, records the expense and keeps the identity document private', async () => {
  const expense = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Compra de móviles');
  const seller = { seller_name: 'Seller Name', seller_nif: '00000000T', seller_address: 'Street 1', model: 'Used A5', imei: '358000000000001', price: 80 };
  assert.equal((await admin('POST', '/api/purchases', { ...seller, seller_nif: '' })).status, 400);

  const before = (await admin('GET', '/api/day')).data.totals.expenses;
  const purchase = await admin('POST', '/api/purchases', { ...seller, brand: 'Brand', add_to_stock: true, expense_category_id: expense.id, payment_method: 'Efectivo' });
  assert.equal(purchase.data.number, 'C-1');
  const stored = (await admin('GET', `/api/purchases/${purchase.data.id}`)).data;
  assert.deepEqual([stored.seller_name, stored.seller_address], ['SELLER NAME', 'STREET 1']);
  assert.equal((await admin('GET', '/api/day')).data.totals.expenses - before, 80);
  const inStock = (await admin('GET', '/api/stock?q=358000000000001')).data[0];
  assert.deepEqual([inStock.condition, inStock.cost], ['used', 80]);

  const photo = Buffer.from('fake-jpeg-bytes');
  const url = `/api/purchases/${purchase.data.id}/id-document`;
  assert.equal((await admin('POST', url, photo, { 'Content-Type': 'application/pdf' })).status, 400);
  assert.equal((await admin('POST', url, photo, { 'Content-Type': 'image/jpeg' })).status, 200);
  const saved = (await admin('GET', `/api/purchases/${purchase.data.id}`)).data;
  assert.deepEqual([saved.has_id_document, saved.id_document], [true, undefined]);
  assert.equal((await admin('GET', `/api/admin/purchases/${purchase.data.id}/id-document`)).data.toString(), 'fake-jpeg-bytes');

  const register = (await admin('GET', '/api/admin/purchases-register.csv')).data.toString('utf8');
  assert.match(register, /C-1;.*SELLER NAME;00000000T;STREET 1/);
  assert.equal((await admin('GET', '/api/search?q=Seller')).data.purchases.length, 1);
});

test('RAM and storage typed as bare numbers get their unit', async () => {
  const add = async (ram, storage) => {
    const { data } = await admin('POST', '/api/admin/stock', { model: 'Units', ram, storage, cost: 1 });
    const device = (await admin('GET', '/api/stock?q=Units')).data.find(item => item.id === data.id);
    await admin('DELETE', `/api/admin/stock/${data.id}`);
    return [device.ram, device.storage];
  };
  assert.deepEqual(await add('4', '128'), ['4 GB', '128 GB']);
  assert.deepEqual(await add('8gb', '1'), ['8 GB', '1 TB']);
  assert.deepEqual(await add(' 12 GB ', '2tb'), ['12 GB', '2 TB']);
  assert.deepEqual(await add('', ''), ['', '']);
  assert.deepEqual(await add('8+8', '256 GB'), ['8+8', '256 GB']);
});

test('searching for brand and model together finds the phone', async () => {
  const phones = [
    { brand: 'Samsung', model: 'GALAXY A18 BLACK', imei: '351300000000018', cost: 100 },
    { brand: 'Redmi', model: '14C VERDE', imei: '861313131313131', cost: 90 },
  ];
  const ids = [];
  for (const phone of phones) ids.push((await admin('POST', '/api/admin/stock', phone)).data.id);
  const found = async (q) => (await admin('GET', `/api/stock?q=${encodeURIComponent(q)}`)).data.map(device => device.imei);
  assert.deepEqual(await found('Samsung Galaxy A18'), ['351300000000018']);
  assert.deepEqual(await found('galaxy samsung a18'), ['351300000000018']);
  assert.deepEqual(await found('galaxya18'), ['351300000000018']);
  assert.deepEqual(await found('redmi 14c/verde'), ['861313131313131']);
  assert.deepEqual(await found('861313131313131'), ['861313131313131']);
  // A number in the name is not found inside another phone's IMEI.
  assert.deepEqual(await found('Redmi 13'), []);
  const search = (await admin('GET', '/api/search?q=Samsung%20Galaxy%20A18')).data;
  assert.deepEqual(search.stock.map(device => device.title), ['Samsung GALAXY A18 BLACK IMEI 351300000000018']);
  for (const id of ids) await admin('DELETE', `/api/admin/stock/${id}`);
});

test('a second-hand purchase keeps RAM and storage and passes them to stock', async () => {
  const seller = { seller_name: 'Memory Seller', seller_nif: '00000002W', seller_address: 'Street 3', model: 'Memory Phone', imei: '358000000000123', price: 30 };
  const purchase = await admin('POST', '/api/purchases', { ...seller, ram: '4', storage: '128', add_to_stock: true, payment_method: 'Efectivo' });
  const stored = (await admin('GET', `/api/purchases/${purchase.data.id}`)).data;
  assert.deepEqual([stored.ram, stored.storage], ['4 GB', '128 GB']);
  const device = (await admin('GET', '/api/stock?q=358000000000123')).data[0];
  assert.deepEqual([device.ram, device.storage, device.model], ['4 GB', '128 GB', 'Memory Phone']);
  await admin('DELETE', `/api/admin/stock/${device.id}`);
});

test('a phone bought second-hand can be taken out of stock and its contract stays', async () => {
  const seller = { seller_name: 'Other Seller', seller_nif: '00000001R', seller_address: 'Street 2', model: 'Mistake', imei: '358000000000099', price: 10 };
  const purchase = await admin('POST', '/api/purchases', { ...seller, add_to_stock: true, payment_method: 'Efectivo' });
  const device = (await admin('GET', '/api/stock?q=358000000000099')).data[0];
  const removed = await admin('DELETE', `/api/admin/stock/${device.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal((await admin('GET', '/api/stock?q=358000000000099')).data.length, 0);
  const contract = (await admin('GET', `/api/purchases/${purchase.data.id}`)).data;
  assert.deepEqual([contract.number, contract.imei, contract.device_id], [purchase.data.number, '358000000000099', null]);
});

test('notices start with two templates and admins can write more', async () => {
  const starting = (await admin('GET', '/api/notices')).data;
  assert.equal(starting.length, 2);
  assert.equal((await admin('POST', '/api/admin/notices', { body: 'no title' })).status, 400);

  const created = await admin('POST', '/api/admin/notices', { title: 'Holiday hours', body: '# Closed\n- Monday' });
  await admin('PUT', `/api/admin/notices/${created.data.id}`, { title: 'Holiday hours', subtitle: 'August', body: '# Closed\n- Tuesday' });
  const saved = (await admin('GET', `/api/notices/${created.data.id}`)).data;
  assert.deepEqual([saved.subtitle, saved.body], ['August', '# Closed\n- Tuesday']);

  await admin('DELETE', `/api/admin/notices/${created.data.id}`);
  assert.equal((await admin('GET', '/api/notices')).data.length, 2);
});

test('settings are validated and saved', async () => {
  assert.equal((await admin('PUT', '/api/admin/settings/invoice', { qr_url: `https://example.com/${'x'.repeat(220)}` })).status, 400);
  const saved = await admin('PUT', '/api/admin/settings/invoice', {
    vat_rate: 10, color_title: 'not-a-colour',
    warranties: [{ name: 'Custom', text: 'One month' }, { name: '', text: 'ignored' }],
  });
  assert.equal(saved.data.vat_rate, 10);
  assert.equal(saved.data.color_title, '#283593');
  assert.deepEqual(saved.data.warranties, [{ name: 'Custom', text: 'One month' }]);
  assert.equal((await admin('PUT', '/api/admin/settings/nope', {})).status, 404);
});

test('customers are remembered from repairs and invoices, and completed over time', async () => {
  const repair = await admin('POST', '/api/repairs', {
    model: 'Phone', customer_name: 'Ana Test', customer_phone: '699 111 222', notes: 'Screen', amount: 80, part_cost: 30,
  });
  const savedRepair = (await admin('GET', `/api/repairs/${repair.data.id}`)).data;
  assert.deepEqual([savedRepair.part_cost, savedRepair.customer_name], [30, 'ANA TEST']);
  await admin('POST', '/api/invoices', {
    kind: 'factura', customer_name: 'Ana Test', customer_nif: 'Z9', customer_phone: '699111222',
    customer_address: 'Street 2', customer_city: 'Getafe', items: [{ description: 'Funda', price: 9 }],
  });

  const found = (await admin('GET', '/api/customers?q=699111')).data;
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].nif, found[0].city, found[0].name], ['Z9', 'GETAFE', 'ANA TEST']);
  const customer = (await admin('GET', `/api/customers/${found[0].id}`)).data;
  assert.deepEqual([customer.invoices.length, customer.repairs.length], [1, 1]);

  // The same phone with another NIF is somebody else.
  await admin('POST', '/api/invoices', {
    kind: 'factura', customer_name: 'Luis Test', customer_nif: 'Y8', customer_phone: '699111222',
    customer_address: 'Street 3', items: [{ description: 'Funda', price: 9 }],
  });
  assert.equal((await admin('GET', '/api/customers?q=699111')).data.length, 2);

  assert.equal((await admin('PUT', `/api/customers/${customer.id}`, { name: 'Ana Test', phone: '699111222', notes: 'VIP' })).status, 200);
  assert.equal((await admin('GET', '/api/search?q=Ana Test')).data.customers.length, 1);
  assert.equal((await admin('POST', '/api/customers', { name: 'Dup', nif: 'y8' })).status, 400);
});

test('a refund returns part of a ticket, in its own series, and takes the money out of the register', async () => {
  const sale = (await admin('GET', '/api/categories')).data.find(c => c.kind === 'sale');
  const ticket = await admin('POST', '/api/invoices', {
    kind: 'ticket', discount: 2,
    items: [{ description: 'Funda', qty: 2, price: 6 }, { description: 'Cable', price: 8 }],
    register: { category_id: sale.id, profit: 10, payment_method: 'Efectivo' },
  });
  const salesBefore = (await admin('GET', '/api/day')).data.totals;

  const refund = await admin('POST', `/api/invoices/${ticket.data.id}/refund`, {
    items: [{ line: 0, qty: 1 }], reason: 'Defective', register: { payment_method: 'Efectivo' },
  });
  assert.equal(refund.data.number, 'R-1');
  const document = (await admin('GET', `/api/invoices/${refund.data.id}`)).data;
  assert.deepEqual([document.total, document.items[0].qty, document.rectifies_number], [-5.4, -1, ticket.data.number]);

  const day = (await admin('GET', '/api/day')).data;
  assert.deepEqual([day.sales.at(-1).amount, day.sales.at(-1).profit], [-5.4, -3]);
  assert.equal(day.totals.sales_count, salesBefore.sales_count);
  assert.equal(Math.round((salesBefore.sales - day.totals.sales) * 100), 540);

  const original = (await admin('GET', `/api/invoices/${ticket.data.id}`)).data;
  assert.deepEqual([original.refunds.length, original.refunded_qty[0]], [1, 1]);
  assert.equal((await admin('POST', `/api/invoices/${ticket.data.id}/refund`, { items: [{ line: 0, qty: 2 }] })).status, 400);
  assert.equal((await admin('POST', `/api/invoices/${refund.data.id}/refund`, { items: [{ line: 0, qty: 1 }] })).status, 400);
});

test('a ticket with several lines records one sale per line, each under its product', async () => {
  const categories = (await admin('GET', '/api/categories')).data.filter(c => c.kind === 'sale');
  const [funda, cable] = [categories.find(c => c.name === 'Funda'), categories.find(c => c.name === 'Cable USB')];
  const before = (await admin('GET', '/api/day')).data.sales.length;
  const ticket = await admin('POST', '/api/invoices', {
    kind: 'ticket', discount: 2,
    items: [{ description: 'Funda', qty: 2, price: 6 }, { description: 'Cable USB', price: 8 }],
    register: { payment_method: 'Tarjeta', lines: [{ category_id: funda.id, profit: 8 }, { category_id: cable.id, profit: 5 }] },
  });
  const sales = (await admin('GET', '/api/day')).data.sales.slice(before);
  // The 2 € discount is shared in proportion (1.20 and 0.80) and comes out of each line's profit.
  assert.deepEqual(sales.map(sale => [sale.category, sale.amount, sale.profit]), [['Funda', 10.8, 6.8], ['Cable USB', 7.2, 4.2]]);
  assert.ok(sales.every(sale => sale.invoice_id === ticket.data.id && sale.payment_method === 'Tarjeta'));

  // Returning the cable takes it out under "Cable USB", with that line's profit.
  await admin('POST', `/api/invoices/${ticket.data.id}/refund`, { items: [{ line: 1, qty: 1 }], register: { payment_method: 'Tarjeta' } });
  const refund = (await admin('GET', '/api/day')).data.sales.at(-1);
  assert.deepEqual([refund.category, refund.amount, refund.profit], ['Cable USB', -7.2, -4.2]);

  const incomplete = await admin('POST', '/api/invoices', {
    kind: 'ticket', items: [{ description: 'Funda', price: 6 }, { description: 'Cable USB', price: 8 }],
    register: { lines: [{ category_id: funda.id, profit: 3 }] },
  });
  assert.equal(incomplete.status, 400);
});

test('a phone sold from stock can go back on sale when it is returned', async () => {
  const phones = (await admin('GET', '/api/categories')).data.find(c => c.name === 'Movil');
  await admin('POST', '/api/admin/stock', { brand: 'Brand', model: 'Phone 64GB', imei: '351111111111111', cost: 150, price: 200 });
  const device = (await admin('GET', '/api/stock?q=351111111111111')).data[0];
  const sold = await admin('POST', `/api/stock/${device.id}/sell`, { price: 200, category_id: phones.id, payment_method: 'Efectivo' });
  const ticket = await admin('POST', '/api/invoices', { kind: 'ticket', movement_id: sold.data.movement_id, items: [{ description: 'Phone 64GB', price: 200 }] });

  const offered = (await admin('GET', `/api/invoices/${ticket.data.id}/sale`)).data.devices;
  assert.deepEqual(offered.map(d => d.id), [device.id]);
  assert.equal((await admin('POST', `/api/invoices/${ticket.data.id}/refund`, { items: [{ line: 0, qty: 1 }], restock: [99999] })).status, 400);

  const refund = await admin('POST', `/api/invoices/${ticket.data.id}/refund`, {
    items: [{ line: 0, qty: 1 }], reason: 'Exchange', restock: [device.id], register: { payment_method: 'Efectivo' },
  });
  assert.equal(refund.status, 200);
  const back = (await admin('GET', '/api/stock?q=351111111111111')).data[0];
  assert.deepEqual([back.id, back.sold_on], [device.id, null]);
  assert.match(back.notes, new RegExp(`Devuelto el .* \\(${refund.data.number} de ${ticket.data.number}\\)`));
  assert.equal((await admin('GET', `/api/invoices/${ticket.data.id}/sale`)).data.devices.length, 0);
});

test('the quarterly summary splits what was issued into base and VAT', async () => {
  const ticket = await admin('POST', '/api/invoices', { kind: 'ticket', items: [{ description: 'Exchanged', price: 20 }] });
  await admin('POST', '/api/invoices', {
    kind: 'factura', replaces_id: ticket.data.id, customer_name: 'Customer', customer_nif: 'X', customer_address: 'Street 1',
    items: [{ description: 'Exchanged', price: 20 }],
  });
  const { data } = await admin('GET', '/api/admin/quarter');
  assert.ok(data.issued.all.count >= 3);
  assert.equal(Math.round((data.issued.all.base + data.issued.all.vat) * 100), Math.round(data.issued.all.total * 100));
  assert.equal(data.issued.all.count, data.issued.tickets.count + data.issued.invoices.count);
  assert.ok(data.documents.some(document => document.is_refund && document.total < 0));
  // A ticket exchanged for an invoice is not counted twice.
  assert.ok(!data.documents.some(document => document.number === ticket.data.number));
  const csv = (await admin('GET', '/api/admin/quarter/documentos.csv')).data.toString('utf8');
  assert.match(csv, /^﻿fecha;numero;tipo/);
});

test('the accountant can get the full invoices of a quarter without the simplified ones', async () => {
  const { from, to } = (await admin('GET', '/api/admin/quarter')).data;
  const csv = (await admin('GET', '/api/admin/quarter/facturas.csv')).data.toString('utf8');
  const kinds = csv.trim().split('\r\n').slice(1).map(line => line.split(';')[2]);
  assert.ok(kinds.length >= 1);
  assert.ok(kinds.every(kind => kind.startsWith('factura') && !kind.includes('simplificada')));

  const voided = await admin('POST', '/api/invoices', {
    kind: 'factura', customer_name: 'Voided', customer_nif: 'X', customer_address: 'Street 1', items: [{ description: 'Gone', price: 5 }],
  });
  await admin('POST', `/api/invoices/${voided.data.id}/void`);
  const { data: invoices } = await admin('GET', `/api/invoices?kind=factura&from=${from}&to=${to}`);
  assert.equal(invoices.length, kinds.length);
  assert.ok(invoices.every(invoice => invoice.kind === 'factura' && !invoice.voided && invoice.items.length));
  assert.ok(!invoices.some(invoice => invoice.id === voided.data.id));
});

test('the full copy is encrypted, can be fetched with a token and opens with its password', async () => {
  assert.equal((await admin('GET', '/api/admin/backup/full')).status, 400);
  assert.equal((await admin('PUT', '/api/admin/backup/settings', { passphrase: 'short' })).status, 400);
  const { data: status } = await admin('PUT', '/api/admin/backup/settings', { passphrase: 'correct horse battery' });
  assert.ok(status.has_passphrase && status.token.length >= 32);
  assert.equal((await admin('GET', '/api/me')).data.settings['secret:backup'], undefined);

  const outsider = client();
  assert.equal((await outsider('GET', '/api/backup/full', undefined, { Authorization: 'Bearer wrong' })).status, 401);
  const copy = await outsider('GET', '/api/backup/full', undefined, { Authorization: `Bearer ${status.token}` });
  assert.equal(copy.status, 200);
  assert.ok(!copy.data.includes('SQLite format 3'));

  const { restoreArchive } = require('../src/full-backup');
  const file = path.join(dataDir, 'copy.mcbackup');
  const restored = path.join(dataDir, 'restored');
  fs.writeFileSync(file, copy.data);
  assert.throws(() => restoreArchive(file, 'wrong password', restored), /Contraseña incorrecta/);
  assert.ok(restoreArchive(file, 'correct horse battery', restored).includes('ventas.db'));
  assert.equal(fs.readFileSync(path.join(restored, 'ventas.db')).subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok((await admin('GET', '/api/admin/backup/status')).data.last_fetched_at);
});

test('workers are limited by permissions', async () => {
  await admin('POST', '/api/admin/users', { username: 'worker', name: 'Worker', password: '1234' });
  assert.equal((await worker('POST', '/api/login', { username: 'worker', password: '1234' })).status, 200);
  assert.equal((await worker('GET', '/api/admin/stats')).status, 403);

  await admin('PUT', '/api/admin/settings/permissions', { worker_see_daily_profit: false, worker_add_expenses: false });
  const day = (await worker('GET', '/api/day')).data;
  assert.equal(day.totals.profit, undefined);
  assert.equal(day.sales[0].profit, undefined);
  const expense = (await worker('GET', '/api/categories')).data.find(c => c.kind === 'expense');
  assert.equal((await worker('POST', '/api/movements', { type: 'expense', category_id: expense.id, amount: 3 })).status, 403);
  assert.equal((await worker('GET', '/api/purchases')).status, 403);
  assert.equal((await worker('POST', '/api/invoices/1/refund', { items: [{ line: 0, qty: 1 }] })).status, 403);
  assert.equal((await worker('GET', '/api/admin/quarter')).status, 403);
  assert.equal((await worker('GET', '/api/customers')).status, 200);
  assert.equal((await worker('GET', '/api/notices')).status, 200);
  assert.equal((await worker('POST', '/api/admin/notices', { title: 'x' })).status, 403);
  assert.equal((await worker('GET', '/api/admin/purchases/1/id-document')).status, 403);
  assert.equal((await worker('POST', '/api/stock/labels-printed', { ids: [] })).status, 200);
  const workerExpense = (await worker('GET', '/api/categories')).data.find(c => c.kind === 'expense');
  assert.equal((await worker('GET', '/api/admin/cash-account')).status, 403);
  const blindClosing = await worker('GET', '/api/closing');
  assert.equal(blindClosing.status, 200, 'the worker account can close the till');
  assert.equal(blindClosing.data.expected, undefined, 'without seeing every expense, the worker closes blind');
  assert.equal(blindClosing.data.cash_expenses, undefined);
  await admin('PUT', '/api/admin/settings/permissions', { worker_see_daily_expenses: true });
  assert.equal(typeof (await worker('GET', '/api/closing')).data.expected, 'number');
  await admin('PUT', '/api/admin/settings/permissions', { worker_see_daily_expenses: false });
  await admin('PUT', '/api/admin/settings/permissions', { worker_add_expenses: true });
  const jarExpense = await worker('POST', '/api/movements', { type: 'expense', category_id: workerExpense.id, amount: 1, payment_method: 'Efectivo', cash_source: 'jar' });
  assert.equal(jarExpense.status, 200, 'anyone can pay an expense with the saved cash');
  assert.equal((await admin('GET', '/api/day')).data.expenses.find(e => e.id === jarExpense.data.id).cash_source, 'jar');
  assert.equal((await admin('DELETE', `/api/movements/${jarExpense.data.id}`)).status, 200);
  await admin('PUT', '/api/admin/settings/permissions', { worker_add_expenses: false });

  // The part cost shows the margin, and a sale with a ticket is fixed once the customer has the paper.
  const repair = (await worker('GET', '/api/repairs')).data.find(r => r.model === 'Phone');
  assert.equal(repair.part_cost, undefined);
  const sale = (await worker('GET', '/api/categories')).data.find(c => c.kind === 'sale');
  const ticket = await worker('POST', '/api/invoices', {
    kind: 'ticket', items: [{ description: 'Worker sale', price: 9 }],
    register: { lines: [{ category_id: sale.id, profit: 4 }], payment_method: 'Efectivo' },
  });
  const ticketSale = (await worker('GET', '/api/day')).data.sales.find(m => m.invoice_id === ticket.data.id);
  assert.equal(ticketSale.can_edit, false);
  assert.equal((await worker('DELETE', `/api/movements/${ticketSale.id}`)).status, 403);

  // Somebody else's wrong passwords do not lock this user out.
  for (let i = 0; i < 10; i++) await client()('POST', '/api/login', { username: 'nobody', password: 'x' });
  assert.equal((await client()('POST', '/api/login', { username: 'worker', password: '1234' })).status, 200);

  const users = (await admin('GET', '/api/admin/users')).data;
  await admin('PUT', `/api/admin/users/${users.find(u => u.username === 'worker').id}`, { active: false });
  assert.equal((await worker('GET', '/api/day')).status, 401);
});

test('personal expenses leave the cash flow but not the net profit', async () => {
  const before = (await admin('GET', '/api/admin/stats')).data.totals;
  const reason = await admin('POST', '/api/admin/categories', { kind: 'expense', name: 'Home', expense_type: 'personal' });
  await admin('POST', '/api/movements', { type: 'expense', category_id: reason.data.id, amount: 40, payment_method: 'Efectivo' });
  const after = (await admin('GET', '/api/admin/stats')).data.totals;
  assert.deepEqual([after.expenses_personal, after.net, after.expenses_operating], [40, before.net, before.expenses_operating]);
  assert.equal(Math.round((before.cash - after.cash) * 100), 4000);
  assert.ok(!(await admin('GET', '/api/admin/quarter')).data.expenses.some(expense => expense.name === 'Home'));
});

test('statistics, CSV export and import', async () => {
  const stats = (await admin('GET', '/api/admin/stats')).data;
  assert.equal(stats.totals.sales, 369.4);
  assert.equal((await admin('GET', '/api/admin/year')).data.months.length, 12);
  assert.ok((await admin('GET', '/api/admin/movements')).data.length >= 3);

  const csv = (await admin('GET', '/api/admin/export.csv')).data.toString('utf8');
  assert.match(csv, /fecha;hora;tipo/);

  const imported = await admin('POST', '/api/admin/import', { csv: 'fecha;tipo;categoria;importe;beneficio\n01/09/2026;venta;Imported product;15,00;12,00\nbad;venta;;;' });
  assert.deepEqual([imported.data.imported, imported.data.errors.length], [1, 1]);

  const backup = await admin('GET', '/api/admin/backup');
  assert.equal(backup.data.subarray(0, 15).toString(), 'SQLite format 3');
});

test('the home panel reads the day with its own key and nothing else', async () => {
  const panel = client();
  const read = (key) => panel('GET', '/api/panel/hoy', undefined, key === undefined ? {} : { 'X-Panel-Clave': key });

  assert.equal((await admin('GET', '/api/admin/panel')).data.configured, false);
  assert.equal((await read()).status, 401);
  assert.equal((await read('anything')).status, 401);

  const { data: created } = await admin('POST', '/api/admin/panel/key');
  assert.match(created.key, /^[0-9a-f]{64}$/);
  assert.equal((await read()).status, 401);
  assert.equal((await read('0'.repeat(64))).status, 401);
  const status = (await admin('GET', '/api/admin/panel')).data;
  assert.deepEqual([status.configured, status.key], [true, undefined]);
  assert.equal((await admin('GET', '/api/me')).data.settings['secret:panel'], undefined);

  const { status: code, data } = await read(created.key);
  assert.equal(code, 200);
  assert.deepEqual(Object.keys(data).sort(),
    ['beneficio', 'fecha', 'importe', 'mejorDelMes', 'reparaciones', 'semanaPasada', 'ticketMedio', 'ventas']);
  assert.match(data.fecha, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(Object.keys(data.semanaPasada).sort(), ['importe', 'ventas']);
  assert.deepEqual(Object.keys(data.reparaciones).sort(), ['listas', 'pendientes']);
  const totals = (await admin('GET', `/api/admin/stats?from=${data.fecha}&to=${data.fecha}`)).data.totals;
  assert.deepEqual([data.ventas, data.importe, data.beneficio, data.ticketMedio],
    [totals.sales_count, totals.sales, totals.profit, totals.avg_ticket]);
  assert.ok(Number.isInteger(data.reparaciones.pendientes) && Number.isInteger(data.reparaciones.listas));
  assert.equal(data.mejorDelMes, data.importe > 0);

  // Only numbers come out: no customer names, phones or NIFs.
  const leaves = [data.ventas, data.importe, data.beneficio, data.ticketMedio, ...Object.values(data.semanaPasada), ...Object.values(data.reparaciones)];
  assert.ok(leaves.every(value => typeof value === 'number'));
  for (const personal of ['Customer', 'Ana Test', 'Luis Test', '600000000', '699']) assert.ok(!JSON.stringify(data).includes(personal), personal);

  // The key opens this one reading and nothing else.
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await panel(method, '/api/panel/hoy', {}, { 'X-Panel-Clave': created.key })).status, 404);
  assert.equal((await panel('GET', '/api/admin/stats', undefined, { 'X-Panel-Clave': created.key })).status, 401);
  assert.equal((await panel('POST', '/api/movements', { type: 'sale', amount: 1 }, { 'X-Panel-Clave': created.key })).status, 401);
  assert.deepEqual((await read(created.key)).data, data);

  assert.equal((await admin('DELETE', '/api/admin/panel/key')).data.configured, false);
  assert.equal((await read(created.key)).status, 401);
});

test('the home panel reads the business figures with the same key and no personal data', async () => {
  const panel = client();
  const read = (query, key) => panel('GET', `/api/panel/negocio${query}`, undefined, key === undefined ? {} : { 'X-Panel-Clave': key });
  assert.equal((await read('?periodo=7')).status, 401);
  const { data: { key } } = await admin('POST', '/api/admin/panel/key');
  assert.equal((await read('?periodo=7')).status, 401);
  assert.equal((await read('?periodo=7', 'f'.repeat(64))).status, 401);

  const { status, data } = await read('?periodo=7', key);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data).sort(), ['anterior', 'categorias', 'desde', 'gastos', 'hasta', 'mes', 'pagos',
    'periodo', 'porDiaSemana', 'porHora', 'porMes', 'serie', 'stock', 'totales']);
  assert.deepEqual([data.periodo, data.porMes], ['7', false]);
  const summaryKeys = ['beneficio', 'gastos', 'importe', 'margen', 'neto', 'ticketMedio', 'ventas'];
  for (const summary of [data.totales, data.anterior, data.mes.actual, data.mes.anteriorMismosDias]) {
    assert.deepEqual(Object.keys(summary).sort(), summaryKeys);
  }
  const totals = (await admin('GET', `/api/admin/stats?from=${data.desde}&to=${data.hasta}`)).data.totals;
  assert.deepEqual([data.totales.ventas, data.totales.importe, data.totales.beneficio], [totals.sales_count, totals.sales, totals.profit]);
  assert.ok(data.categorias.length > 0 && data.stock.unidades >= 0);

  const fallback = (await read('?periodo=abc', key)).data;
  assert.equal(fallback.periodo, '30');
  assert.equal((await read('?periodo=365', key)).data.porMes, true);

  // Nothing about the people: customers, sellers, their phones, NIFs and IMEIs, or the staff.
  const text = JSON.stringify([data, fallback]);
  for (const personal of ['Customer', 'Ana Test', 'ANA TEST', 'Luis Test', 'Seller Name', '00000000T', '600000000', '699111222',
    '699 111 222', 'Z9', 'Y8', '358000000000001', 'Street 1', 'GETAFE', 'Owner', 'Worker', 'owner', 'worker']) {
    assert.ok(!text.includes(personal), personal);
  }

  assert.equal((await panel('POST', '/api/panel/negocio', {}, { 'X-Panel-Clave': key })).status, 404);
  await admin('DELETE', '/api/admin/panel/key');
  assert.equal((await read('?periodo=7', key)).status, 401);
});

test('shop files can be uploaded, downloaded and deleted', async () => {
  const content = Buffer.from('hello file');
  const upload = await admin('POST', '/api/admin/files', content, { 'Content-Type': 'text/plain', 'X-File-Name': 'note.txt', 'X-Folder': 'Contratos' });
  assert.equal(upload.status, 200);
  const list = (await admin('GET', '/api/admin/files')).data;
  assert.deepEqual([list.files[0].name, list.files[0].folder, list.total.n], ['note.txt', 'Contratos', 1]);
  assert.equal((await admin('GET', `/api/admin/files/${upload.data.id}/download`)).data.toString(), 'hello file');
  await admin('PUT', `/api/admin/files/${upload.data.id}`, { name: 'renamed.txt' });
  await admin('DELETE', `/api/admin/files/${upload.data.id}`);
  assert.equal((await admin('GET', '/api/admin/files')).data.total.n, 0);
});

test('starting over removes the records and keeps the set-up', async () => {
  assert.equal((await admin('POST', '/api/admin/reset', { confirm: 'no' })).status, 400);
  assert.equal((await admin('POST', '/api/admin/reset', { confirm: 'BORRAR' })).status, 200);

  const day = (await admin('GET', '/api/day')).data;
  assert.deepEqual([day.sales.length, day.expenses.length], [0, 0]);
  for (const list of ['/api/invoices', '/api/repairs', '/api/stock', '/api/purchases', '/api/customers']) {
    assert.equal((await admin('GET', list)).data.length, 0, list);
  }
  const settings = (await admin('GET', '/api/me')).data.settings;
  assert.deepEqual([settings.invoice.next_number, settings.invoice.ticket_next_number, settings.repairs.next_number], [1, 1, 1]);
  assert.equal(settings.shop.name, 'Test Shop');
  assert.equal((await admin('GET', '/api/notices')).data.length, 2);
  assert.ok((await admin('GET', '/api/categories')).data.length > 10);

  const ticket = await admin('POST', '/api/invoices', { kind: 'ticket', items: [{ description: 'After reset', price: 5 }] });
  assert.equal(ticket.data.number, 'T-1');
});

test('a malformed address is refused without stopping the server', async () => {
  const status = await new Promise((resolve, reject) => {
    require('node:http').get({ host: '127.0.0.1', port: PORT, path: '/%E0%A4%A' }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 400);
  assert.equal((await fetch(`${BASE}/api/status`)).status, 200);
});

test('state-changing requests need the app header', async () => {
  const res = await fetch(`${BASE}/api/logout`, { method: 'POST' });
  assert.equal(res.status, 403);
});

test('static files are compressed and revalidated with ETag', async () => {
  const first = await fetch(`${BASE}/js/app.js`, { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-encoding'), 'br');
  assert.match(first.headers.get('content-type'), /javascript/);
  assert.ok((await first.text()).length > 0);
  const etag = first.headers.get('etag');
  assert.ok(etag);

  const again = await fetch(`${BASE}/js/app.js`, { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);

  const gzip = await fetch(`${BASE}/css/app.css`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gzip.headers.get('content-encoding'), 'gzip');

  const fallback = await fetch(`${BASE}/ventas/hoy`);
  assert.equal(fallback.status, 200);
  assert.match(fallback.headers.get('content-type'), /text\/html/);
  assert.match(await fallback.text(), /<html/i);
});

test('printed labels are remembered until the price or the name changes', async () => {
  const add = async (model) => (await admin('POST', '/api/admin/stock', { brand: 'Label', model, imei: `35${Date.now()}${model.length}`, cost: 50, price: 99 })).data.id;
  const first = await add('Printed One');
  const second = await add('Printed Two');
  const find = async (id) => (await admin('GET', '/api/stock?q=Label')).data.find(device => device.id === id);
  assert.equal((await find(first)).label_printed_at, null);

  const marked = await admin('POST', '/api/stock/labels-printed', { ids: [first, second, 'x'] });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  assert.match((await find(first)).label_printed_at, /^\d{4}-\d{2}-\d{2}/);

  const keep = await find(first);
  await admin('PUT', `/api/admin/stock/${first}`, { ...keep, notes: 'only a note' });
  assert.ok((await find(first)).label_printed_at, 'a note does not change the label');
  await admin('PUT', `/api/admin/stock/${first}`, { ...keep, price: 89 });
  assert.equal((await find(first)).label_printed_at, null, 'a new price needs a new label');

  for (const id of [first, second]) await admin('DELETE', `/api/admin/stock/${id}`);
});

test('the warranty of a phone is found by its IMEI, with the days it has left', async () => {
  const imei = '356938035643809';
  await admin('PUT', '/api/admin/settings/invoice', {
    warranties: [{ name: 'Producto nuevo', text: 'Garantía legal de 3 años desde la entrega.' }, { name: 'Corta', text: 'Garantía de 3 meses.' }],
  });
  assert.equal((await admin('GET', '/api/warranty?imei=12')).status, 400);
  assert.deepEqual((await admin('GET', `/api/warranty?imei=${imei}`)).data.sales, []);

  const ticket = await admin('POST', '/api/invoices', {
    kind: 'ticket', payment_method: 'Efectivo',
    items: [{ description: 'Movil Warranty Phone', detail: `IMEI ${imei}`, price: 120, warranty: 'Producto nuevo' }, { description: 'Funda', price: 10 }],
  });
  const { data } = await admin('GET', `/api/warranty?imei=${imei}`);
  assert.equal(data.sales.length, 1);
  const sale = data.sales[0];
  assert.deepEqual([sale.number, sale.description, sale.warranty, sale.returned], [ticket.data.number, 'Movil Warranty Phone', 'Producto nuevo', false]);
  assert.equal(sale.ends_on.slice(0, 4), String(Number(sale.date.slice(0, 4)) + 3));
  assert.ok(sale.days_left > 1000);
  const short = await admin('POST', '/api/invoices', {
    kind: 'ticket', payment_method: 'Efectivo', items: [{ description: 'Repaired', detail: `IMEI ${imei}`, price: 30, warranty: 'Corta' }],
  });
  const repaired = (await admin('GET', `/api/warranty?imei=${imei}`)).data.sales.find(item => item.number === short.data.number);
  assert.ok(repaired.days_left >= 88 && repaired.days_left <= 93, String(repaired.days_left));

  const refund = await admin('POST', `/api/invoices/${ticket.data.id}/refund`, { items: [{ line: 0, qty: 1 }] });
  assert.equal(refund.status, 200, JSON.stringify(refund.data));
  const after = (await admin('GET', `/api/warranty?imei=${imei}`)).data.sales;
  assert.equal(after.find(item => item.number === ticket.data.number).returned, true);
});

test('the last sale price of each model is offered to the admin', async () => {
  const add = async (fields) => (await admin('POST', '/api/admin/stock', { cost: 50, ...fields })).data.id;
  const old = await add({ brand: 'Pricey', model: 'Model Q BLUE', ram: '4 GB', storage: '128 GB', price: 150 });
  const recent = await add({ brand: 'Pricey', model: 'Model Q BLACK', ram: '4 GB', storage: '128 GB', price: 139 });
  const unpriced = await add({ brand: 'Pricey', model: 'Model Q GREEN', ram: '4 GB', storage: '128 GB' });
  const prices = (await admin('GET', '/api/admin/stock/recent-prices')).data;
  const mine = prices.filter(item => item.brand === 'Pricey');
  assert.ok(mine.every(item => item.price != null));
  assert.equal(mine[0].price, 139, 'the most recent one comes first');
  assert.equal((await worker('GET', '/api/admin/stock/recent-prices')).status, 401);
  for (const id of [old, recent, unpriced]) await admin('DELETE', `/api/admin/stock/${id}`);
});

test('a delivery note gives each phone its cost and, when written, its sale price', async () => {
  const { parseDeliveryNote } = await import('../public/js/delivery-note.js');
  const read = (text) => parseDeliveryNote(text).map(row => [row.model, row.imei, row.cost, row.price]);
  const two = ['351111111111111', '352222222222222'];
  // A supplier's unit price and line total: the total is not a sale price.
  assert.deepEqual(read(`2 SAMSUNG GALAXY A17 5G BLACK ${two.join(', ')}. 162€ 324€`).map(row => [row[2], row[3]]), [[162, null], [162, null]]);
  // Without €, and a second amount that is not the total: cost and sale price.
  assert.deepEqual(read(`Samsung Galaxy A18 4/128 ${two.join(' ')} 165 295`), two.map(imei => ['Galaxy A18', imei, 165, 295]));
  // With words.
  assert.deepEqual(read(`Samsung A18 ${two[0]} pvp 295€ coste 165€`), [['A18', two[0], 165, 295]]);
  assert.deepEqual(read(`Redmi 14C ${two[0]}\ncompra 99 venta 149`), [['14C', two[0], 99, 149]]);
  // The quantity that starts the next line is not a price of the previous one.
  const lines = read(`Samsung A18 ${two[0]} 165 295\n2 Redmi 14C ${two[1]} 352333333333333 99 149`);
  assert.deepEqual(lines.map(row => [row[0], row[2], row[3]]), [['A18', 165, 295], ['14C', 99, 149], ['14C', 99, 149]]);
});

test('closing the till compares the notes taken with the cash of the day', async () => {
  const today = (await admin('GET', '/api/me')).data.today;
  const sale = (await admin('GET', '/api/categories')).data.find(c => c.kind === 'sale');
  const expense = (await admin('GET', '/api/categories')).data.find(c => c.kind === 'expense' && c.expense_type === 'operating');
  const before = (await admin('GET', `/api/closing?date=${today}`)).data;
  assert.equal(before.closing, null);
  assert.deepEqual(before.unclosed, [], 'no warnings before the first closing ever');

  await admin('POST', '/api/movements', { type: 'sale', category_id: sale.id, amount: 100, profit: 40, payment_method: 'Efectivo' });
  await admin('POST', '/api/movements', { type: 'sale', category_id: sale.id, amount: 50, profit: 20, payment_method: 'Tarjeta' });
  await admin('POST', '/api/movements', { type: 'expense', category_id: expense.id, amount: 20, payment_method: 'Efectivo', cash_source: 'drawer' });
  const fromJar = await admin('POST', '/api/movements', { type: 'expense', category_id: expense.id, amount: 30, payment_method: 'Efectivo', cash_source: 'jar' });
  const day = (await admin('GET', `/api/closing?date=${today}`)).data;
  assert.equal(Math.round((day.expected - before.expected) * 100), 8000, 'cash sales minus drawer expenses; card and saved cash do not count');

  assert.equal((await admin('POST', '/api/closing', { date: today, closed_by: '', taken: 10 })).status, 400);
  const closed = await admin('POST', '/api/closing', { date: today, closed_by: 'Owner', taken: day.expected - 4, notes: 'coins' });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));
  assert.equal((await admin('POST', '/api/closing', { date: today, closed_by: 'Owner', taken: 1 })).status, 400, 'one closing per day');
  const after = (await admin('GET', `/api/closing?date=${today}`)).data.closing;
  assert.deepEqual([after.closed_by, after.difference], ['Owner', -4]);

  // The saved cash: the closing goes in, the expense paid from it goes out, a bank deposit goes out.
  const account = async () => (await admin('GET', '/api/admin/cash-account')).data;
  const start = await account();
  assert.ok(start.entries.some(entry => entry.kind === 'closing' && entry.amount === after.taken));
  assert.ok(start.entries.some(entry => entry.kind === 'expense' && entry.movement_id === fromJar.data.id && entry.amount === -30));
  await admin('POST', '/api/admin/cash-account', { kind: 'deposit', amount: 25, concept: 'Banco' });
  assert.equal(Math.round(((await account()).balance - start.balance) * 100), -2500);
  await admin('POST', '/api/admin/cash-account', { kind: 'adjustment', balance: 1000 });
  assert.equal((await account()).balance, 1000);
  const deposit = (await account()).entries.find(entry => entry.kind === 'deposit');
  await admin('DELETE', `/api/admin/cash-account/${deposit.id}`);
  assert.equal((await account()).balance, 1025);

  // Only an admin deletes a closing.
  await admin('DELETE', `/api/admin/closing/${after.id}`);
  assert.equal((await admin('GET', `/api/closing?date=${today}`)).data.closing, null);
});

test('Telegram gets the summary when the till is closed and a reminder when it is not', async () => {
  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const today = (await admin('GET', '/api/me')).data.today;
  const sale = (await admin('GET', '/api/categories')).data.find(c => c.kind === 'sale');
  await admin('POST', '/api/movements', { type: 'sale', category_id: sale.id, amount: 70, profit: 30, payment_method: 'Bizum' });

  assert.equal((await admin('POST', '/api/admin/telegram/token', { token: 'not a token' })).status, 400);
  const token = '123456789:' + 'A'.repeat(35);
  const withBot = await admin('POST', '/api/admin/telegram/token', { token });
  assert.deepEqual([withBot.data.bot_name, withBot.data.connected], ['shop_bot', false]);
  assert.equal(withBot.data.token, undefined, 'the token is never sent back');
  assert.ok(!JSON.stringify((await admin('GET', '/api/me')).data.settings).includes(token), 'nor in the settings every user receives');
  assert.equal((await worker('GET', '/api/admin/telegram')).status, 401);

  const connected = await admin('POST', '/api/admin/telegram/connect');
  assert.deepEqual([connected.data.connected, connected.data.chat_name], [true, 'Owner']);
  assert.equal(telegramCalls.at(-1).body.chat_id, 42);

  // Today has sales and no closing: past the reminder time, one reminder, only once.
  assert.equal((await admin('PUT', '/api/admin/telegram', { reminder_time: '25:00' })).status, 400);
  await admin('PUT', '/api/admin/telegram', { reminder_time: '00:00' });
  await wait(400);
  const reminders = sentMessages().filter(text => text.includes('no está cerrada'));
  assert.equal(reminders.length, 1, JSON.stringify(sentMessages()));

  const day = (await admin('GET', `/api/closing?date=${today}`)).data;
  const closed = await admin('POST', '/api/closing', { date: today, closed_by: 'Owner', taken: day.expected });
  await wait(200);
  const summary = sentMessages().at(-1);
  assert.match(summary, /Caja cerrada/);
  assert.match(summary, /Cerró Owner/);
  assert.match(summary, /cuadra justo/);
  assert.match(summary, /Bizum: 70,00\s€/);
  assert.match(summary, /Efectivo guardado: <b>/);

  await admin('DELETE', `/api/admin/closing/${closed.data.id}`);
  assert.equal((await admin('DELETE', '/api/admin/telegram')).data.connected, false);
});
