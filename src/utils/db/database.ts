/**
 * database.ts
 * Servicio central de base de datos SQLite (via tauri-plugin-sql).
 * Reemplaza al cliente de Supabase para el modo local/desktop.
 */
import Database from '@tauri-apps/plugin-sql';

let _db: Database | null = null;
let _dbPromise: Promise<Database> | null = null;

/** Retorna la instancia única de la DB, inicializándola si es necesario. */
export async function getDb(): Promise<Database> {
  if (_db) return _db;
  if (_dbPromise) return _dbPromise;

  _dbPromise = (async () => {
    try {
      const instance = await Database.load('sqlite:stocktock.db');

      await instance.execute('PRAGMA foreign_keys = ON;');
      await instance.execute('PRAGMA journal_mode = WAL;');
      await instance.execute('PRAGMA synchronous = NORMAL;');
      await instance.execute('PRAGMA temp_store = MEMORY;');
      await instance.execute('PRAGMA cache_size = -16000;');

      await runMigrations(instance);

      _db = instance;
      return instance;
    } finally {
      _dbPromise = null;
    }
  })();

  return _dbPromise;
}

/** Genera un UUID v4 seguro usando crypto.randomUUID cuando está disponible. */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Retorna timestamp ISO-8601 en UTC. */
export function now(): string {
  return new Date().toISOString();
}

let _txQueue: Promise<unknown> = Promise.resolve();

/**
 * Ejecuta una función dentro de una transacción SQLite atómica.
 * Usa una cola secuencial (mutex) en JS para evitar solapamiento de BEGIN/COMMIT
 * sobre el pool de conexiones de tauri-plugin-sql.
 */
export async function withTransaction<T>(fn: (db: Database) => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const db = await getDb();
    await db.execute('BEGIN IMMEDIATE');
    try {
      const result = await fn(db);
      await db.execute('COMMIT');
      return result;
    } catch (err) {
      try {
        await db.execute('ROLLBACK');
      } catch {
        // Silencioso si ya se revirtió
      }
      throw err;
    }
  };

  const next = _txQueue.then(run, run);
  _txQueue = next.catch(() => {});
  return next;
}

/**
 * Genera el próximo número correlativo atómico para comprobantes (VTA, OC, PED, DEV, TRF, etc.).
 * Debe invocarse idealmente dentro de withTransaction.
 */
export async function nextDocumentNumber(
  db: Database,
  companyId: string,
  docType: string,
  prefix: string
): Promise<string> {
  await db.execute(
    `INSERT INTO document_sequences (company_id, doc_type, last_number)
     VALUES (?, ?, 1)
     ON CONFLICT(company_id, doc_type) DO UPDATE SET last_number = last_number + 1`,
    [companyId, docType]
  );
  const rows = await db.select<{ last_number: number }[]>(
    'SELECT last_number FROM document_sequences WHERE company_id = ? AND doc_type = ?',
    [companyId, docType]
  );
  const seq = rows?.[0]?.last_number ?? 1;
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

// =============================================================================
// Sentencias DDL iniciales (cada elemento es una sentencia SQL completa y válida)
// =============================================================================

const INITIAL_SCHEMA_STATEMENTS: string[] = [
  // 1. Empresas
  `CREATE TABLE IF NOT EXISTS companies (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    tax_id           TEXT,
    primary_currency TEXT NOT NULL DEFAULT 'ARS',
    logo_url         TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_companies_updated_at
   AFTER UPDATE ON companies FOR EACH ROW
   BEGIN
     UPDATE companies SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,

  // 2. Depósitos
  `CREATE TABLE IF NOT EXISTS warehouses (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    code        TEXT NOT NULL,
    address     TEXT,
    is_default  INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_warehouse_code_per_company UNIQUE (company_id, code)
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_warehouses_updated_at
   AFTER UPDATE ON warehouses FOR EACH ROW
   BEGIN
     UPDATE warehouses SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,

  // 3. Categorías
  `CREATE TABLE IF NOT EXISTS categories (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL,
    parent_id   TEXT REFERENCES categories(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,

  // 4. Productos
  `CREATE TABLE IF NOT EXISTS products (
    id                      TEXT PRIMARY KEY,
    company_id              TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    category_id             TEXT REFERENCES categories(id) ON DELETE SET NULL,
    name                    TEXT NOT NULL,
    description             TEXT,
    sku                     TEXT NOT NULL,
    barcode                 TEXT,
    unit_of_measure         TEXT NOT NULL DEFAULT 'UNIDAD',
    cost_price              REAL NOT NULL DEFAULT 0.0,
    sale_price              REAL NOT NULL DEFAULT 0.0,
    wholesale_price         REAL,
    special_price           REAL,
    min_stock_alert         REAL NOT NULL DEFAULT 0.0,
    max_stock               REAL,
    tracks_lots_and_expiry  INTEGER NOT NULL DEFAULT 0,
    has_variants            INTEGER NOT NULL DEFAULT 0,
    image_url               TEXT,
    storage_location        TEXT,
    active                  INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_sku_per_company UNIQUE (company_id, sku)
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_products_updated_at
   AFTER UPDATE ON products FOR EACH ROW
   BEGIN
     UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,

  // 5. Variantes
  `CREATE TABLE IF NOT EXISTS product_variants (
    id          TEXT PRIMARY KEY,
    product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    sku         TEXT NOT NULL,
    barcode     TEXT,
    cost_price  REAL,
    sale_price  REAL,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,

  // 6. Inventario
  `CREATE TABLE IF NOT EXISTS inventory_stock (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_id      TEXT REFERENCES product_variants(id) ON DELETE CASCADE,
    physical_stock  REAL NOT NULL DEFAULT 0.0 CHECK (physical_stock >= 0),
    reserved_stock  REAL NOT NULL DEFAULT 0.0 CHECK (reserved_stock >= 0),
    available_stock REAL GENERATED ALWAYS AS (physical_stock - reserved_stock) STORED,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS unique_inventory_stock_no_variant
   ON inventory_stock (warehouse_id, product_id)
   WHERE variant_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS unique_inventory_stock_with_variant
   ON inventory_stock (warehouse_id, product_id, variant_id)
   WHERE variant_id IS NOT NULL`,

  // 7. Kardex
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id                      TEXT PRIMARY KEY,
    company_id              TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id            TEXT NOT NULL REFERENCES warehouses(id),
    product_id              TEXT NOT NULL REFERENCES products(id),
    variant_id              TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    movement_type           TEXT NOT NULL,
    reference_type          TEXT,
    reference_id            TEXT,
    quantity                REAL NOT NULL,
    balance_physical_after  REAL NOT NULL DEFAULT 0.0,
    balance_reserved_after  REAL NOT NULL DEFAULT 0.0,
    balance_available_after REAL NOT NULL DEFAULT 0.0,
    unit_cost               REAL,
    notes                   TEXT,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_by              TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(company_id, product_id, created_at DESC)`,

  // 8. Lotes
  `CREATE TABLE IF NOT EXISTS stock_lots (
    id               TEXT PRIMARY KEY,
    company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id     TEXT NOT NULL REFERENCES warehouses(id),
    product_id       TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    lot_number       TEXT NOT NULL,
    expiry_date      TEXT,
    initial_quantity REAL NOT NULL DEFAULT 0.0,
    current_quantity REAL NOT NULL DEFAULT 0.0,
    unit_cost        REAL NOT NULL DEFAULT 0.0,
    notes            TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_stock_lots_product ON stock_lots(product_id)`,
  `CREATE INDEX IF NOT EXISTS idx_stock_lots_expiry ON stock_lots(expiry_date) WHERE expiry_date IS NOT NULL`,

  // 9. Clientes
  `CREATE TABLE IF NOT EXISTS customers (
    id           TEXT PRIMARY KEY,
    company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    tax_id       TEXT,
    email        TEXT,
    phone        TEXT,
    address      TEXT,
    notes        TEXT,
    credit_limit REAL DEFAULT 0.0,
    price_list   TEXT DEFAULT 'MINORISTA',
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_customers_updated_at
   AFTER UPDATE ON customers FOR EACH ROW
   BEGIN
     UPDATE customers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,
  `CREATE TABLE IF NOT EXISTS customer_payments (
    id             TEXT PRIMARY KEY,
    company_id     TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id    TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    amount         REAL NOT NULL,
    payment_method TEXT NOT NULL DEFAULT 'EFECTIVO',
    notes          TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_customer_payments_lookup ON customer_payments(company_id, customer_id, created_at DESC)`,

  // 10. Proveedores
  `CREATE TABLE IF NOT EXISTS suppliers (
    id           TEXT PRIMARY KEY,
    company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    tax_id       TEXT,
    contact_name TEXT,
    email        TEXT,
    phone        TEXT,
    address      TEXT,
    notes        TEXT,
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_suppliers_updated_at
   AFTER UPDATE ON suppliers FOR EACH ROW
   BEGIN
     UPDATE suppliers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,
  `CREATE TABLE IF NOT EXISTS supplier_payments (
    id                   TEXT PRIMARY KEY,
    company_id           TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    supplier_id          TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    payment_order_number TEXT NOT NULL,
    amount               REAL NOT NULL,
    payment_method       TEXT NOT NULL DEFAULT 'EFECTIVO',
    notes                TEXT,
    created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_payment_order_number_per_company UNIQUE (company_id, payment_order_number)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_supplier_payments_lookup ON supplier_payments(company_id, supplier_id, created_at DESC)`,

  // 11. Ventas
  `CREATE TABLE IF NOT EXISTS sales (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id),
    sale_number     TEXT NOT NULL,
    origin          TEXT NOT NULL DEFAULT 'VENTA_DIRECTA_MOSTRADOR',
    order_id        TEXT,
    customer_id     TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name   TEXT NOT NULL DEFAULT 'Consumidor Final',
    total_amount    REAL NOT NULL DEFAULT 0.0,
    total_cost      REAL NOT NULL DEFAULT 0.0,
    payment_method  TEXT NOT NULL,
    cash_shift_id   TEXT,
    notes           TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_sale_number_per_company UNIQUE (company_id, sale_number)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sales_lookup ON sales(company_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sale_items (
    id                    TEXT PRIMARY KEY,
    sale_id               TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id            TEXT NOT NULL REFERENCES products(id),
    variant_id            TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name          TEXT NOT NULL,
    quantity              REAL NOT NULL CHECK (quantity > 0),
    unit_price            REAL NOT NULL,
    historical_cost_price REAL NOT NULL DEFAULT 0.0,
    subtotal              REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sale_returns (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id       TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
    return_number TEXT NOT NULL,
    total_refund  REAL NOT NULL DEFAULT 0.0,
    reason        TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_return_number_per_company UNIQUE (company_id, return_number)
  )`,
  `CREATE TABLE IF NOT EXISTS sale_return_items (
    id           TEXT PRIMARY KEY,
    return_id    TEXT NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
    sale_item_id TEXT NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
    product_id   TEXT NOT NULL REFERENCES products(id),
    variant_id   TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    quantity     REAL NOT NULL CHECK (quantity > 0),
    unit_price   REAL NOT NULL,
    subtotal     REAL NOT NULL
  )`,

  // 12. Caja
  `CREATE TABLE IF NOT EXISTS cash_shifts (
    id               TEXT PRIMARY KEY,
    company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id     TEXT NOT NULL REFERENCES warehouses(id),
    opened_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    closed_at        TEXT,
    opening_balance  REAL NOT NULL DEFAULT 0.0,
    expected_balance REAL NOT NULL DEFAULT 0.0,
    counted_balance  REAL,
    status           TEXT NOT NULL DEFAULT 'OPEN',
    notes            TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS cash_movements (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    cash_shift_id TEXT NOT NULL REFERENCES cash_shifts(id) ON DELETE CASCADE,
    type          TEXT NOT NULL,
    amount        REAL NOT NULL,
    concept       TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,

  // 13. Pedidos
  `CREATE TABLE IF NOT EXISTS orders (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
    order_number  TEXT NOT NULL,
    customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL DEFAULT 'Consumidor Final',
    status        TEXT NOT NULL DEFAULT 'BORRADOR',
    total_amount  REAL NOT NULL DEFAULT 0.0,
    notes         TEXT,
    confirmed_at  TEXT,
    dispatched_at TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_order_number_per_company UNIQUE (company_id, order_number)
  )`,
  `CREATE TRIGGER IF NOT EXISTS trg_orders_updated_at
   AFTER UPDATE ON orders FOR EACH ROW
   BEGIN
     UPDATE orders SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
   END`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id                  TEXT PRIMARY KEY,
    order_id            TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id          TEXT NOT NULL REFERENCES products(id),
    variant_id          TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name        TEXT NOT NULL,
    quantity_requested  REAL NOT NULL CHECK (quantity_requested > 0),
    quantity_dispatched REAL NOT NULL DEFAULT 0.0,
    unit_price          REAL NOT NULL,
    subtotal            REAL NOT NULL
  )`,

  // 14. Compras
  `CREATE TABLE IF NOT EXISTS purchases (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id),
    supplier_id     TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name   TEXT NOT NULL DEFAULT '',
    purchase_number TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'EMITIDA',
    total_amount    REAL NOT NULL DEFAULT 0.0,
    notes           TEXT,
    received_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_purchase_number_per_company UNIQUE (company_id, purchase_number)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_purchases_lookup ON purchases(company_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS purchase_items (
    id                TEXT PRIMARY KEY,
    purchase_id       TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id        TEXT NOT NULL REFERENCES products(id),
    variant_id        TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name      TEXT NOT NULL DEFAULT '',
    quantity_ordered  REAL NOT NULL CHECK (quantity_ordered > 0),
    quantity_received REAL NOT NULL DEFAULT 0.0,
    unit_cost         REAL NOT NULL,
    subtotal          REAL NOT NULL
  )`,

  // 15. Auditoría
  `CREATE TABLE IF NOT EXISTS audit_log (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL,
    table_name  TEXT NOT NULL,
    record_id   TEXT NOT NULL,
    action      TEXT NOT NULL,
    old_data    TEXT,
    new_data    TEXT,
    created_by  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_log_lookup ON audit_log(company_id, table_name, created_at DESC)`,

  // Seed inicial
  `INSERT OR IGNORE INTO companies (id, name, tax_id, primary_currency)
   VALUES ('company-local-001', 'Mi Ferretería', NULL, 'ARS')`,
  `INSERT OR IGNORE INTO warehouses (id, company_id, name, code, is_default, active)
   VALUES ('warehouse-local-001', 'company-local-001', 'Depósito Principal', 'DEP-01', 1, 1)`,
];

const V2_CASH_AND_PAYMENTS_STATEMENTS: string[] = [
  // Ampliar cash_shifts con columnas de turno y arqueo usadas por la UI
  `CREATE TABLE IF NOT EXISTS cash_shifts_v2 (
    id               TEXT PRIMARY KEY,
    company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id     TEXT REFERENCES warehouses(id),
    shift_type       TEXT NOT NULL DEFAULT 'TURNO_UNICO',
    cashier_name     TEXT NOT NULL DEFAULT 'Caja Mostrador',
    initial_cash     REAL NOT NULL DEFAULT 0.0,
    counted_cash     REAL,
    expected_cash    REAL,
    cash_difference  REAL,
    opened_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    closed_at        TEXT,
    opening_balance  REAL NOT NULL DEFAULT 0.0,
    expected_balance REAL NOT NULL DEFAULT 0.0,
    counted_balance  REAL,
    status           TEXT NOT NULL DEFAULT 'ABIERTO',
    notes            TEXT
  )`,
  `INSERT INTO cash_shifts_v2 (id, company_id, warehouse_id, opened_at, closed_at, opening_balance, initial_cash, expected_balance, expected_cash, counted_balance, counted_cash, status, notes)
   SELECT id, company_id, warehouse_id, opened_at, closed_at, opening_balance, opening_balance, expected_balance, expected_balance, counted_balance, counted_balance,
          CASE WHEN status = 'OPEN' THEN 'ABIERTO' WHEN status = 'CLOSED' THEN 'CERRADO' ELSE status END,
          notes
   FROM cash_shifts`,
  `DROP TABLE cash_shifts`,
  `ALTER TABLE cash_shifts_v2 RENAME TO cash_shifts`,

  // Ampliar cash_movements permitiendo movimientos de caja chica sin turno obligatorio
  `CREATE TABLE IF NOT EXISTS cash_movements_v2 (
    id               TEXT PRIMARY KEY,
    company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    cash_shift_id    TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    type             TEXT NOT NULL DEFAULT 'EGRESO',
    movement_type    TEXT NOT NULL DEFAULT 'EGRESO',
    category         TEXT NOT NULL DEFAULT 'VARIOS',
    amount           REAL NOT NULL,
    concept          TEXT NOT NULL DEFAULT '',
    description      TEXT NOT NULL DEFAULT '',
    voucher_number   TEXT,
    responsible_name TEXT,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `INSERT INTO cash_movements_v2 (id, company_id, cash_shift_id, type, movement_type, amount, concept, description, created_at)
   SELECT id, company_id, cash_shift_id, type, type, amount, concept, concept, created_at
   FROM cash_movements`,
  `DROP TABLE cash_movements`,
  `ALTER TABLE cash_movements_v2 RENAME TO cash_movements`,

  // Agregar número de recibo a cobranzas de clientes
  `ALTER TABLE customer_payments ADD COLUMN receipt_number TEXT`,
];

const V3_INTEGRITY_AND_OPERATORS_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS document_sequences (
    company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    doc_type    TEXT NOT NULL,
    last_number INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (company_id, doc_type)
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id           TEXT PRIMARY KEY,
    company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    role         TEXT NOT NULL DEFAULT 'ADMIN',
    pin_hash     TEXT,
    avatar_color TEXT NOT NULL DEFAULT 'bg-zinc-900',
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS paused_sales (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id   TEXT,
    customer_name TEXT NOT NULL DEFAULT 'Consumidor Final',
    payload_json  TEXT NOT NULL,
    total_amount  REAL NOT NULL DEFAULT 0.0,
    item_count    INTEGER NOT NULL DEFAULT 0,
    created_by    TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `ALTER TABLE sale_returns ADD COLUMN cash_shift_id TEXT`,
  `ALTER TABLE sale_returns ADD COLUMN refund_method TEXT DEFAULT 'EFECTIVO'`,
  `ALTER TABLE sales ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0.0`,
];

const MIGRATIONS: { version: number; name: string; statements: string[] }[] = [
  {
    version: 1,
    name: 'initial_schema',
    statements: INITIAL_SCHEMA_STATEMENTS,
  },
  {
    version: 2,
    name: 'cash_and_payments_columns',
    statements: V2_CASH_AND_PAYMENTS_STATEMENTS,
  },
  {
    version: 3,
    name: 'sequences_users_paused_sales',
    statements: V3_INTEGRITY_AND_OPERATORS_STATEMENTS,
  },
];

async function runMigrations(db: Database): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM _migrations ORDER BY version'
  );
  const appliedVersions = new Set(applied.map((r) => r.version));

  for (const migration of MIGRATIONS) {
    if (!appliedVersions.has(migration.version)) {
      await db.execute('BEGIN IMMEDIATE');
      try {
        for (const stmt of migration.statements) {
          await db.execute(stmt);
        }

        await db.execute(
          'INSERT INTO _migrations (version, name) VALUES (?, ?)',
          [migration.version, migration.name]
        );
        await db.execute('COMMIT');
        console.info(`[DB] Migración v${migration.version} (${migration.name}) aplicada.`);
      } catch (err) {
        try {
          await db.execute('ROLLBACK');
        } catch {
          // Silencioso
        }
        throw err;
      }
    }
  }
}
