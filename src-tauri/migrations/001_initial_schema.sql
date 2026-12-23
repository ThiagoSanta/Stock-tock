-- =============================================================================
-- SCHEMA SQLite - Stock·tock v1
-- SQLite no tiene UUID nativo: se usa TEXT con lower(hex(randomblob(16)))
-- SQLite no tiene TIMESTAMPTZ: se usa TEXT (ISO-8601)
-- La lógica transaccional de los RPCs se mueve a TypeScript (capa de servicio)
-- =============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- =============================================================================
-- 1. EMPRESAS Y DEPÓSITOS
-- =============================================================================

CREATE TABLE IF NOT EXISTS companies (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    tax_id          TEXT,
    primary_currency TEXT NOT NULL DEFAULT 'ARS',
    logo_url        TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TRIGGER IF NOT EXISTS trg_companies_updated_at
AFTER UPDATE ON companies FOR EACH ROW
BEGIN
    UPDATE companies SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS warehouses (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    code        TEXT NOT NULL,
    address     TEXT,
    is_default  INTEGER NOT NULL DEFAULT 0,  -- 0=false, 1=true
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_warehouse_code_per_company UNIQUE (company_id, code)
);

CREATE TRIGGER IF NOT EXISTS trg_warehouses_updated_at
AFTER UPDATE ON warehouses FOR EACH ROW
BEGIN
    UPDATE warehouses SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

-- =============================================================================
-- 2. CATÁLOGO: CATEGORÍAS, PRODUCTOS Y VARIANTES
-- =============================================================================

CREATE TABLE IF NOT EXISTS categories (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    slug        TEXT NOT NULL,
    parent_id   TEXT REFERENCES categories(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS products (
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
);

CREATE TRIGGER IF NOT EXISTS trg_products_updated_at
AFTER UPDATE ON products FOR EACH ROW
BEGIN
    UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS product_variants (
    id          TEXT PRIMARY KEY,
    product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    sku         TEXT NOT NULL,
    barcode     TEXT,
    cost_price  REAL,
    sale_price  REAL,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- 3. INVENTARIO Y STOCK
-- =============================================================================

CREATE TABLE IF NOT EXISTS inventory_stock (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_id      TEXT REFERENCES product_variants(id) ON DELETE CASCADE,
    physical_stock  REAL NOT NULL DEFAULT 0.0 CHECK (physical_stock >= 0),
    reserved_stock  REAL NOT NULL DEFAULT 0.0 CHECK (reserved_stock >= 0),
    available_stock REAL GENERATED ALWAYS AS (physical_stock - reserved_stock) STORED,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS unique_inventory_stock_no_variant
ON inventory_stock (warehouse_id, product_id)
WHERE variant_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unique_inventory_stock_with_variant
ON inventory_stock (warehouse_id, product_id, variant_id)
WHERE variant_id IS NOT NULL;

-- Kardex: registro inmutable de movimientos
CREATE TABLE IF NOT EXISTS stock_movements (
    id                      TEXT PRIMARY KEY,
    company_id              TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id            TEXT NOT NULL REFERENCES warehouses(id),
    product_id              TEXT NOT NULL REFERENCES products(id),
    variant_id              TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    movement_type           TEXT NOT NULL,  -- INGRESO_COMPRA | EGRESO_VENTA | AJUSTE_POSITIVO | AJUSTE_NEGATIVO | TRANSFERENCIA_SALIDA | TRANSFERENCIA_ENTRADA | DEVOLUCION | INGRESO_AJUSTE
    reference_type          TEXT,           -- SALE | PURCHASE | ORDER | ADJUSTMENT | TRANSFER | RETURN
    reference_id            TEXT,
    quantity                REAL NOT NULL,
    balance_physical_after  REAL NOT NULL DEFAULT 0.0,
    balance_reserved_after  REAL NOT NULL DEFAULT 0.0,
    balance_available_after REAL NOT NULL DEFAULT 0.0,
    unit_cost               REAL,
    notes                   TEXT,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_by              TEXT
);

CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(company_id, product_id, created_at DESC);

-- Lotes / vencimientos
CREATE TABLE IF NOT EXISTS stock_lots (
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
);

CREATE INDEX IF NOT EXISTS idx_stock_lots_product ON stock_lots(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_lots_expiry ON stock_lots(expiry_date) WHERE expiry_date IS NOT NULL;

-- =============================================================================
-- 4. CLIENTES Y PROVEEDORES
-- =============================================================================

CREATE TABLE IF NOT EXISTS customers (
    id           TEXT PRIMARY KEY,
    company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    tax_id       TEXT,
    email        TEXT,
    phone        TEXT,
    address      TEXT,
    credit_limit REAL DEFAULT 0.0,
    price_list   TEXT DEFAULT 'MINORISTA',
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TRIGGER IF NOT EXISTS trg_customers_updated_at
AFTER UPDATE ON customers FOR EACH ROW
BEGIN
    UPDATE customers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS customer_payments (
    id             TEXT PRIMARY KEY,
    company_id     TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id    TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    amount         REAL NOT NULL,
    payment_method TEXT NOT NULL DEFAULT 'EFECTIVO',
    notes          TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_customer_payments_lookup ON customer_payments(company_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS suppliers (
    id         TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    tax_id     TEXT,
    email      TEXT,
    phone      TEXT,
    address    TEXT,
    contact    TEXT,
    active     INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TRIGGER IF NOT EXISTS trg_suppliers_updated_at
AFTER UPDATE ON suppliers FOR EACH ROW
BEGIN
    UPDATE suppliers SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS supplier_payments (
    id                   TEXT PRIMARY KEY,
    company_id           TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    supplier_id          TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    payment_order_number TEXT NOT NULL,
    amount               REAL NOT NULL,
    payment_method       TEXT NOT NULL DEFAULT 'EFECTIVO',
    notes                TEXT,
    created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_payment_order_number_per_company UNIQUE (company_id, payment_order_number)
);

CREATE INDEX IF NOT EXISTS idx_supplier_payments_lookup ON supplier_payments(company_id, supplier_id, created_at DESC);

-- =============================================================================
-- 5. VENTAS
-- =============================================================================

CREATE TABLE IF NOT EXISTS sales (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id),
    sale_number     TEXT NOT NULL,
    origin          TEXT NOT NULL DEFAULT 'POS',   -- POS | ORDER
    customer_id     TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name   TEXT NOT NULL DEFAULT 'Consumidor Final',
    total_amount    REAL NOT NULL DEFAULT 0.0,
    total_cost      REAL NOT NULL DEFAULT 0.0,
    payment_method  TEXT NOT NULL,
    cash_shift_id   TEXT,
    notes           TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_sale_number_per_company UNIQUE (company_id, sale_number)
);

CREATE INDEX IF NOT EXISTS idx_sales_lookup ON sales(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sale_items (
    id                   TEXT PRIMARY KEY,
    sale_id              TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id           TEXT NOT NULL REFERENCES products(id),
    variant_id           TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name         TEXT NOT NULL,
    quantity             REAL NOT NULL CHECK (quantity > 0),
    unit_price           REAL NOT NULL,
    historical_cost_price REAL NOT NULL DEFAULT 0.0,
    subtotal             REAL NOT NULL
);

-- Devoluciones de venta
CREATE TABLE IF NOT EXISTS sale_returns (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id       TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
    return_number TEXT NOT NULL,
    total_refund  REAL NOT NULL DEFAULT 0.0,
    reason        TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_return_number_per_company UNIQUE (company_id, return_number)
);

CREATE TABLE IF NOT EXISTS sale_return_items (
    id           TEXT PRIMARY KEY,
    return_id    TEXT NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
    sale_item_id TEXT NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
    product_id   TEXT NOT NULL REFERENCES products(id),
    variant_id   TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    quantity     REAL NOT NULL CHECK (quantity > 0),
    unit_price   REAL NOT NULL,
    subtotal     REAL NOT NULL
);

-- =============================================================================
-- 6. CAJA
-- =============================================================================

CREATE TABLE IF NOT EXISTS cash_shifts (
    id               TEXT PRIMARY KEY,
    company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id     TEXT NOT NULL REFERENCES warehouses(id),
    opened_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    closed_at        TEXT,
    opening_balance  REAL NOT NULL DEFAULT 0.0,
    expected_balance REAL NOT NULL DEFAULT 0.0,
    counted_balance  REAL,
    status           TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN | CLOSED
    notes            TEXT
);

CREATE TABLE IF NOT EXISTS cash_movements (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    cash_shift_id TEXT NOT NULL REFERENCES cash_shifts(id) ON DELETE CASCADE,
    type          TEXT NOT NULL,  -- INGRESO | EGRESO
    amount        REAL NOT NULL,
    concept       TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- 7. PEDIDOS (ÓRDENES)
-- =============================================================================

CREATE TABLE IF NOT EXISTS orders (
    id            TEXT PRIMARY KEY,
    company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
    order_number  TEXT NOT NULL,
    customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL DEFAULT 'Consumidor Final',
    status        TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | CONFIRMED | DISPATCHED | CANCELLED
    total_amount  REAL NOT NULL DEFAULT 0.0,
    notes         TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_order_number_per_company UNIQUE (company_id, order_number)
);

CREATE TRIGGER IF NOT EXISTS trg_orders_updated_at
AFTER UPDATE ON orders FOR EACH ROW
BEGIN
    UPDATE orders SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS order_items (
    id         TEXT PRIMARY KEY,
    order_id   TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    variant_id TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    quantity   REAL NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL,
    subtotal   REAL NOT NULL
);

-- =============================================================================
-- 8. COMPRAS A PROVEEDORES
-- =============================================================================

CREATE TABLE IF NOT EXISTS purchases (
    id              TEXT PRIMARY KEY,
    company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    warehouse_id    TEXT NOT NULL REFERENCES warehouses(id),
    supplier_id     TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    purchase_number TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | RECEIVED
    total_amount    REAL NOT NULL DEFAULT 0.0,
    notes           TEXT,
    expected_date   TEXT,
    received_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CONSTRAINT unique_purchase_number_per_company UNIQUE (company_id, purchase_number)
);

CREATE INDEX IF NOT EXISTS idx_purchases_lookup ON purchases(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS purchase_items (
    id                TEXT PRIMARY KEY,
    purchase_id       TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id        TEXT NOT NULL REFERENCES products(id),
    variant_id        TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
    quantity_ordered  REAL NOT NULL CHECK (quantity_ordered > 0),
    quantity_received REAL NOT NULL DEFAULT 0.0,
    unit_cost         REAL NOT NULL,
    subtotal          REAL NOT NULL
);

-- =============================================================================
-- 9. AUDITORÍA (LOG DE CAMBIOS)
-- =============================================================================

CREATE TABLE IF NOT EXISTS audit_log (
    id          TEXT PRIMARY KEY,
    company_id  TEXT NOT NULL,
    table_name  TEXT NOT NULL,
    record_id   TEXT NOT NULL,
    action      TEXT NOT NULL,  -- INSERT | UPDATE | DELETE
    old_data    TEXT,           -- JSON
    new_data    TEXT,           -- JSON
    created_by  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_log_lookup ON audit_log(company_id, table_name, created_at DESC);

-- =============================================================================
-- 10. DATOS INICIALES DE LA FERRETERÍA (seed)
-- =============================================================================

INSERT OR IGNORE INTO companies (id, name, tax_id, primary_currency)
VALUES ('company-local-001', 'Mi Ferretería', NULL, 'ARS');

INSERT OR IGNORE INTO warehouses (id, company_id, name, code, is_default, active)
VALUES ('warehouse-local-001', 'company-local-001', 'Depósito Principal', 'DEP-01', 1, 1);
