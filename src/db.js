'use strict';
// SQLite through Node's built-in node:sqlite (Node >= 22.13), so the app has no dependencies.
const path = require('node:path');
const fs = require('node:fs');
const { localDate } = require('./utils');
const {
  SALE_CATEGORIES, FAVORITE_CATEGORIES, EXPENSE_CATEGORIES, PALETTE, STARTING_NOTICES, defaultWarrantyFor,
} = require('./defaults');

let Database;
try {
  ({ DatabaseSync: Database } = require('node:sqlite'));
} catch {
  console.error(`\n[ERROR] Necesitas Node.js 22.13 o superior (incluye SQLite). Versión actual: ${process.version}\n`);
  process.exit(1);
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'ventas.db');
const FILES_DIR = path.join(DATA_DIR, 'files');
const ID_DOCUMENTS_DIR = path.join(DATA_DIR, 'id-documents');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUPS_TO_KEEP = 30;
const DAILY_BACKUP = /^ventas-\d{4}-\d{2}-\d{2}\.db$/; // the copies made before a reset are never rotated out

fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(ID_DOCUMENTS_DIR, { recursive: true });

const db = new Database(DB_PATH);
// With WAL, synchronous = NORMAL never corrupts the database and does far fewer disk syncs, which matters
// on the SD card or small SSD of a home server. A power cut can lose at most the last instant of writes.
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');

// All money columns are integers in cents. Dates are 'YYYY-MM-DD' strings in local time.
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','worker')),
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A category is either a product/service that is sold or a reason for an expense.
CREATE TABLE IF NOT EXISTS categories (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  kind           TEXT NOT NULL CHECK (kind IN ('sale','expense')),
  name           TEXT NOT NULL,
  color          TEXT NOT NULL DEFAULT '#64748b',
  expense_type   TEXT CHECK (expense_type IN ('stock','operating','personal')),
  default_price  INTEGER,
  default_profit INTEGER,
  favorite       INTEGER NOT NULL DEFAULT 0,
  active         INTEGER NOT NULL DEFAULT 1,
  sort           INTEGER NOT NULL DEFAULT 0,
  warranty       TEXT NOT NULL DEFAULT ''
);

-- One row per sale or expense. Rows are never removed: deleted_at marks a soft delete.
CREATE TABLE IF NOT EXISTS movements (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  type           TEXT NOT NULL CHECK (type IN ('sale','expense')),
  date           TEXT NOT NULL,
  category_id    INTEGER REFERENCES categories(id),
  description    TEXT NOT NULL DEFAULT '',
  amount         INTEGER NOT NULL,
  profit         INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT '',
  cash_source    TEXT, -- expenses paid in cash: 'drawer' (the till) or 'jar' (the saved cash)
  user_id        INTEGER REFERENCES users(id),
  invoice_id     INTEGER REFERENCES invoices(id),
  invoice_line   INTEGER, -- which line of that document this sale is, when each line was recorded on its own
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at     TEXT,
  updated_by     INTEGER,
  deleted_at     TEXT,
  deleted_by     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mov_date ON movements(date);
CREATE INDEX IF NOT EXISTS idx_mov_type_date ON movements(type, date);

-- People the shop has made an invoice or a repair for. Documents keep their own copy of the details
-- they were issued with and point here through customer_id.
CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL DEFAULT '',
  nif        TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  postcode   TEXT NOT NULL DEFAULT '',
  city       TEXT NOT NULL DEFAULT '',
  province   TEXT NOT NULL DEFAULT '',
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- kind 'factura' is a full invoice, 'ticket' a simplified one.
-- items is JSON: [{ description, detail, qty, price, warranty, warranty_text }].
-- replaces_id links a full invoice to the ticket it replaces.
CREATE TABLE IF NOT EXISTS invoices (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  number           TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'factura' CHECK (kind IN ('factura','ticket')),
  date             TEXT NOT NULL,
  customer_name    TEXT NOT NULL DEFAULT '',
  customer_nif     TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  customer_postcode TEXT NOT NULL DEFAULT '',
  customer_city    TEXT NOT NULL DEFAULT '',
  customer_province TEXT NOT NULL DEFAULT '',
  customer_phone   TEXT NOT NULL DEFAULT '',
  items            TEXT NOT NULL,
  subtotal         INTEGER NOT NULL,
  discount         INTEGER NOT NULL DEFAULT 0,
  total            INTEGER NOT NULL,
  notes            TEXT NOT NULL DEFAULT '',
  user_id          INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  voided           INTEGER NOT NULL DEFAULT 0,
  replaces_id      INTEGER,
  show_vat         INTEGER,
  customer_id      INTEGER,
  rectifies_id     INTEGER -- set on a refund: the document it corrects. Its quantities and totals are negative.
);
CREATE INDEX IF NOT EXISTS idx_inv_kind ON invoices(kind, id);

-- Repair receipts: the slip the customer keeps while the shop has their device.
-- For a laptop, imei holds the serial number and unlock_code the user's password.
-- faults is a JSON array of names; pattern is the unlock pattern as dot numbers, e.g. '1-4-7-8'.
-- A pending repair with ready_at set is repaired and waiting for the customer.
-- deposit is what the customer paid in advance; deposit_movement_id is that payment in the register.
CREATE TABLE IF NOT EXISTS repairs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  number         TEXT NOT NULL,
  date           TEXT NOT NULL,
  device_type    TEXT NOT NULL DEFAULT 'phone', -- 'phone' | 'laptop'
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','collected')),
  collected_at   TEXT,
  customer_name  TEXT NOT NULL DEFAULT '',
  customer_nif   TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  brand          TEXT NOT NULL DEFAULT '',
  model          TEXT NOT NULL DEFAULT '',
  imei           TEXT NOT NULL DEFAULT '',
  carrier        TEXT NOT NULL DEFAULT '',
  unlock_code    TEXT NOT NULL DEFAULT '',
  pattern        TEXT NOT NULL DEFAULT '',
  faults         TEXT NOT NULL DEFAULT '[]',
  notes          TEXT NOT NULL DEFAULT '',
  condition      TEXT NOT NULL DEFAULT '',
  amount         INTEGER,
  user_id        INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  voided         INTEGER NOT NULL DEFAULT 0,
  movement_id    INTEGER REFERENCES movements(id),
  ready_at       TEXT,
  due_on         TEXT,
  deposit        INTEGER,
  deposit_movement_id INTEGER REFERENCES movements(id),
  part_cost      INTEGER, -- what the spare part cost the shop; never printed
  customer_id    INTEGER
);

-- Phones in stock. Selling one creates a sale movement with profit = price - cost.
CREATE TABLE IF NOT EXISTS devices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  brand        TEXT NOT NULL DEFAULT '',
  model        TEXT NOT NULL,
  ram          TEXT NOT NULL DEFAULT '',
  storage      TEXT NOT NULL DEFAULT '',
  imei         TEXT NOT NULL DEFAULT '',
  condition    TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new','used')),
  cost         INTEGER NOT NULL,
  price        INTEGER,
  notes        TEXT NOT NULL DEFAULT '',
  purchased_on TEXT NOT NULL,
  sold_on      TEXT,
  label_printed_at TEXT, -- when its shop-window label was last printed; cleared when the price or name changes
  movement_id  INTEGER REFERENCES movements(id),
  user_id      INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Used phones bought from private sellers, each with a signed contract.
-- id_document is the file name, inside ID_DOCUMENTS_DIR, of the photo of the seller's identity card.
CREATE TABLE IF NOT EXISTS purchases (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  number         TEXT NOT NULL,
  date           TEXT NOT NULL,
  seller_name    TEXT NOT NULL,
  seller_nif     TEXT NOT NULL,
  seller_address TEXT NOT NULL DEFAULT '',
  seller_phone   TEXT NOT NULL DEFAULT '',
  brand          TEXT NOT NULL DEFAULT '',
  model          TEXT NOT NULL,
  ram            TEXT NOT NULL DEFAULT '',
  storage        TEXT NOT NULL DEFAULT '',
  imei           TEXT NOT NULL DEFAULT '',
  condition      TEXT NOT NULL DEFAULT '',
  price          INTEGER NOT NULL,
  payment_method TEXT NOT NULL DEFAULT '',
  id_document    TEXT,
  id_document_mime TEXT,
  device_id      INTEGER REFERENCES devices(id),
  movement_id    INTEGER REFERENCES movements(id),
  user_id        INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  voided         INTEGER NOT NULL DEFAULT 0
);

-- One till closing a day for the whole shop: the notes taken (the float already left in the drawers)
-- against the cash the day should have brought. What is taken goes into the saved cash.
CREATE TABLE IF NOT EXISTS cash_closings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL UNIQUE,
  closed_by  TEXT NOT NULL,
  taken      INTEGER NOT NULL,
  expected   INTEGER NOT NULL,
  counted    TEXT NOT NULL DEFAULT '{}', -- notes by value, when counted one by one
  notes      TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);

-- Saved cash: entries typed by hand. Closings and expenses paid from it are added when it is read.
CREATE TABLE IF NOT EXISTS cash_entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('deposit','withdrawal','income','adjustment')),
  amount     INTEGER NOT NULL, -- signed: what goes out is negative
  concept    TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Notices the shop writes and prints: policies, price lists, announcements.
CREATE TABLE IF NOT EXISTS notices (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  subtitle   TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Uploaded shop documents. The content lives on disk at FILES_DIR/<stored_name>.
CREATE TABLE IF NOT EXISTS files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  folder      TEXT NOT NULL DEFAULT 'General',
  mime        TEXT NOT NULL DEFAULT 'application/octet-stream',
  size        INTEGER NOT NULL DEFAULT 0,
  stored_name TEXT NOT NULL UNIQUE,
  note        TEXT NOT NULL DEFAULT '',
  uploaded_by INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

const all = (sql, ...params) => db.prepare(sql).all(...params);
const get = (sql, ...params) => db.prepare(sql).get(...params);

function run(sql, ...params) {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
}

function tx(work) {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const REPAIR_REWORDING = [
  ['fallo que tenga el móvil', 'fallo que tenga el equipo'],
  ['retirado el terminal objeto', 'retirado el equipo objeto'],
  ['si el terminal es bloqueado', 'si el equipo es bloqueado'],
  ['la entrega del móvil para su reparación', 'la entrega del equipo para su reparación'],
  ['el terminal no se recoge', 'el equipo no se recoge'],
];

// Brings databases created by older versions up to the schema above.
function migrate() {
  const hasColumn = (table, column) => all(`PRAGMA table_info(${table})`).some(c => c.name === column);

  allowPersonalExpenses();

  if (!hasColumn('invoices', 'replaces_id')) db.exec('ALTER TABLE invoices ADD COLUMN replaces_id INTEGER');
  if (!hasColumn('movements', 'cash_source')) db.exec('ALTER TABLE movements ADD COLUMN cash_source TEXT');
  if (!hasColumn('invoices', 'show_vat')) db.exec('ALTER TABLE invoices ADD COLUMN show_vat INTEGER');
  for (const column of ['customer_postcode', 'customer_city', 'customer_province']) {
    if (!hasColumn('invoices', column)) db.exec(`ALTER TABLE invoices ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn('movements', 'invoice_line')) db.exec('ALTER TABLE movements ADD COLUMN invoice_line INTEGER');
  for (const column of ['customer_id', 'rectifies_id']) {
    if (!hasColumn('invoices', column)) db.exec(`ALTER TABLE invoices ADD COLUMN ${column} INTEGER`);
  }
  if (!hasColumn('devices', 'label_printed_at')) db.exec('ALTER TABLE devices ADD COLUMN label_printed_at TEXT');
  for (const table of ['devices', 'purchases']) {
    for (const column of ['ram', 'storage']) {
      if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
  }
  if (!hasColumn('repairs', 'device_type')) db.exec("ALTER TABLE repairs ADD COLUMN device_type TEXT NOT NULL DEFAULT 'phone'");
  if (!hasColumn('repairs', 'movement_id')) db.exec('ALTER TABLE repairs ADD COLUMN movement_id INTEGER');
  for (const [column, type] of [['ready_at', 'TEXT'], ['due_on', 'TEXT'], ['deposit', 'INTEGER'], ['deposit_movement_id', 'INTEGER'], ['part_cost', 'INTEGER'], ['customer_id', 'INTEGER']]) {
    if (!hasColumn('repairs', column)) db.exec(`ALTER TABLE repairs ADD COLUMN ${column} ${type}`);
  }
  // Created here, after the columns above exist in older databases.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_mov_invoice ON movements(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_inv_replaces ON invoices(replaces_id);
    CREATE INDEX IF NOT EXISTS idx_inv_rectifies ON invoices(rectifies_id);
    CREATE INDEX IF NOT EXISTS idx_inv_customer ON invoices(customer_id);
    CREATE INDEX IF NOT EXISTS idx_rep_customer ON repairs(customer_id);
  `);
  if (!hasColumn('categories', 'warranty')) {
    db.exec("ALTER TABLE categories ADD COLUMN warranty TEXT NOT NULL DEFAULT ''");
    tx(() => all("SELECT id, name FROM categories WHERE kind = 'sale'").forEach(category =>
      run('UPDATE categories SET warranty = ? WHERE id = ?', defaultWarrantyFor(category.name), category.id)));
  }
  // The repair receipt is also used for laptops, so its texts say "equipo" instead of "móvil" or "terminal".
  // Only the original sentences are touched: wording the shop rewrote stays as it is.
  once('repair_texts_cover_any_device', () => {
    const row = get("SELECT value FROM settings WHERE key = 'repairs'");
    if (!row) return;
    const config = JSON.parse(row.value);
    const reword = (text) => REPAIR_REWORDING.reduce((result, [before, after]) => result.split(before).join(after), String(text || ''));
    run("UPDATE settings SET value = ? WHERE key = 'repairs'",
      JSON.stringify({ ...config, disclaimer: reword(config.disclaimer), conditions: reword(config.conditions) }));
  });
  // The spreadsheet import created this reason before the 'personal' type existed.
  once('personal_expenses_reason', () => {
    run("UPDATE categories SET expense_type = 'personal' WHERE kind = 'expense' AND name = 'Gastos personales' COLLATE NOCASE");
  });
  once('starting_notices', () => {
    for (const notice of STARTING_NOTICES) {
      run('INSERT INTO notices (title, subtitle, body) VALUES (?,?,?)', notice.title, notice.subtitle, notice.body);
    }
  });
  once('vat_breakdown_off_by_default', () => {
    const row = get("SELECT value FROM settings WHERE key = 'invoice'");
    const config = row ? JSON.parse(row.value) : {};
    // Documents issued before the per-document switch keep the look they were printed with.
    run('UPDATE invoices SET show_vat = ? WHERE show_vat IS NULL', config.show_vat === false ? 0 : 1);
    if (row) run("UPDATE settings SET value = ? WHERE key = 'invoice'", JSON.stringify({ ...config, show_vat: false }));
  });
}

// SQLite cannot change a CHECK constraint, so a categories table created before the 'personal'
// expense type existed is rebuilt with the current definition. Ids are kept, so movements still match.
function allowPersonalExpenses() {
  const { sql } = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'categories'");
  if (sql.includes("'personal'")) return;
  const columns = all('PRAGMA table_info(categories)').map(column => column.name).join(', ');
  const rebuilt = sql.replace(/IN\s*\(\s*'stock'\s*,\s*'operating'\s*\)/, "IN ('stock','operating','personal')")
    .replace(/CREATE TABLE (IF NOT EXISTS )?"?categories"?/, 'CREATE TABLE categories_rebuilt');
  if (!rebuilt.includes("'personal'")) {
    console.error('[AVISO] No se pudo añadir el tipo de gasto "personal": la tabla de categorías tiene una definición inesperada.');
    return;
  }
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(() => {
      db.exec(rebuilt);
      db.exec(`INSERT INTO categories_rebuilt (${columns}) SELECT ${columns} FROM categories`);
      db.exec('DROP TABLE categories');
      db.exec('ALTER TABLE categories_rebuilt RENAME TO categories');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// Runs a data migration a single time per database, remembering it in the settings table.
function once(name, change) {
  const key = `migration:${name}`;
  if (get('SELECT 1 AS found FROM settings WHERE key = ?', key)) return;
  tx(() => {
    change();
    run('INSERT INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(new Date().toISOString()));
  });
}

function seedCategories() {
  if (get('SELECT 1 AS found FROM categories LIMIT 1')) return;
  tx(() => {
    SALE_CATEGORIES.forEach((name, index) => {
      run('INSERT INTO categories (kind, name, color, favorite, sort, warranty) VALUES (?,?,?,?,?,?)',
        'sale', name, PALETTE[index % PALETTE.length], FAVORITE_CATEGORIES.has(name) ? 1 : 0, index, defaultWarrantyFor(name));
    });
    EXPENSE_CATEGORIES.forEach(([name, expenseType], index) => {
      run('INSERT INTO categories (kind, name, color, expense_type, sort) VALUES (?,?,?,?,?)',
        'expense', name, expenseType === 'stock' ? '#b45309' : '#475569', expenseType, index);
    });
  });
}

migrate();
seedCategories();

function snapshotTo(file) {
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

// One snapshot per day, keeping the most recent BACKUPS_TO_KEEP.
function backup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `ventas-${localDate()}.db`);
  if (fs.existsSync(file)) return file;
  snapshotTo(file);
  const snapshots = fs.readdirSync(BACKUP_DIR).filter(name => DAILY_BACKUP.test(name)).sort();
  while (snapshots.length > BACKUPS_TO_KEEP) fs.unlinkSync(path.join(BACKUP_DIR, snapshots.shift()));
  return file;
}

// Kept with the daily backups, so a reset can be undone by restoring this file.
function backupBeforeReset() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  return snapshotTo(path.join(BACKUP_DIR, `ventas-antes-de-borrar-${Date.now()}.db`));
}

const backupToTemp = () => snapshotTo(path.join(DATA_DIR, `export-${Date.now()}.db`));

module.exports = {
  db, all, get, run, tx, once, backup, backupToTemp, backupBeforeReset, DB_PATH, DATA_DIR, FILES_DIR, ID_DOCUMENTS_DIR,
};
