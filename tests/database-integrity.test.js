import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const dbTsPath = path.resolve(import.meta.dirname, '../src/utils/db/database.ts');
const dbSource = fs.readFileSync(dbTsPath, 'utf8');

test('SQLite Schema: Todas las tablas críticas están definidas en database.ts', () => {
  const expectedTables = [
    'companies',
    'warehouses',
    'categories',
    'products',
    'product_variants',
    'inventory_stock',
    'stock_movements',
    'stock_lots',
    'customers',
    'customer_payments',
    'suppliers',
    'supplier_payments',
    'purchases',
    'purchase_items',
    'orders',
    'order_items',
    'sales',
    'sale_items',
    'sale_returns',
    'sale_return_items',
    'cash_shifts',
    'cash_movements',
    'audit_log',
    'document_sequences',
    'users',
    'paused_sales',
  ];

  for (const table of expectedTables) {
    assert.ok(
      dbSource.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `La tabla "${table}" debe estar definida en src/utils/db/database.ts`
    );
  }
});

test('SQLite Integridad: Transacciones con mutex, UUID seguro y correlativos atómicos', () => {
  assert.ok(dbSource.includes('_txQueue'), 'withTransaction debe serializar transacciones con cola/mutex');
  assert.ok(dbSource.includes('BEGIN IMMEDIATE'), 'Las transacciones deben usar BEGIN IMMEDIATE');
  assert.ok(dbSource.includes('crypto.randomUUID'), 'uuid() debe usar crypto.randomUUID');
  assert.ok(dbSource.includes('nextDocumentNumber'), 'Debe existir generador atómico de correlativos');
});
