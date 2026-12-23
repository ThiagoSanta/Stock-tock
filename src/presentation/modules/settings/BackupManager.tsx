import React, { useState, useRef } from 'react';
import {
  Database,
  Download,
  Upload,
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  Loader2,
  FileCheck,
} from 'lucide-react';
import { getDb, withTransaction } from '@/utils/db/database';

interface BackupManagerProps {
  companyId: string;
  companyName: string;
}

export function BackupManager({ companyId, companyName }: BackupManagerProps) {
  const [downloading, setDownloading] = useState(false);
  const [lastBackupDate, setLastBackupDate] = useState<string | null>(null);

  // Estados de restauración
  const [restoring, setRestoring] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreData, setRestoreData] = useState<any | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // 1. Descarga de Backup
  const handleDownloadFullBackup = async () => {
    if (!companyId) return;
    setDownloading(true);

    try {
      const db = await getDb();

      const selectChildRows = async (table: string, fkCol: string, ids: string[]) => {
        if (ids.length === 0) return [];
        const placeholders = ids.map(() => '?').join(',');
        return db.select<any[]>(`SELECT * FROM ${table} WHERE ${fkCol} IN (${placeholders})`, ids);
      };

      // Tablas principales de la empresa
      const [
        companies,
        warehouses,
        categories,
        products,
        inventoryStock,
        stockMovements,
        customers,
        suppliers,
        sales,
        saleReturns,
        purchases,
        orders,
        customerPayments,
        cashMovements,
        cashShifts,
        stockLots,
        supplierPayments,
        auditLog,
        documentSequences,
        users,
        pausedSales,
      ] = await Promise.all([
        db.select<any[]>('SELECT * FROM companies WHERE id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM warehouses WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM categories WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM products WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM inventory_stock WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM stock_movements WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM customers WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM suppliers WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM sales WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM sale_returns WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM purchases WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM orders WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM customer_payments WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM cash_movements WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM cash_shifts WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM stock_lots WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM supplier_payments WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM audit_log WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM document_sequences WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM users WHERE company_id = ?', [companyId]),
        db.select<any[]>('SELECT * FROM paused_sales WHERE company_id = ?', [companyId]),
      ]);

      const productIds = (products || []).map((p: any) => p.id);
      const saleIds = (sales || []).map((s: any) => s.id);
      const returnIds = (saleReturns || []).map((r: any) => r.id);
      const purchaseIds = (purchases || []).map((p: any) => p.id);
      const orderIds = (orders || []).map((o: any) => o.id);

      // Tablas hijas filtradas
      const [productVariants, saleItems, saleReturnItems, purchaseItems, orderItems] = await Promise.all([
        selectChildRows('product_variants', 'product_id', productIds),
        selectChildRows('sale_items', 'sale_id', saleIds),
        selectChildRows('sale_return_items', 'return_id', returnIds),
        selectChildRows('purchase_items', 'purchase_id', purchaseIds),
        selectChildRows('order_items', 'order_id', orderIds),
      ]);

      const backupData = {
        meta: {
          system: 'Stock·tock ERP',
          version: '1.2',
          companyId,
          companyName,
          exportedAt: new Date().toISOString(),
          recordCounts: {
            products: products?.length || 0,
            stockMovements: stockMovements?.length || 0,
            sales: sales?.length || 0,
            saleReturns: saleReturns?.length || 0,
            customers: customers?.length || 0,
            suppliers: suppliers?.length || 0,
            payments: customerPayments?.length || 0,
          },
        },
        database: {
          companies: companies || [],
          warehouses: warehouses || [],
          categories: categories || [],
          products: products || [],
          productVariants: productVariants || [],
          inventoryStock: inventoryStock || [],
          stockMovements: stockMovements || [],
          customers: customers || [],
          customerPayments: customerPayments || [],
          suppliers: suppliers || [],
          sales: sales || [],
          saleItems: saleItems || [],
          saleReturns: saleReturns || [],
          saleReturnItems: saleReturnItems || [],
          purchases: purchases || [],
          purchaseItems: purchaseItems || [],
          orders: orders || [],
          orderItems: orderItems || [],
          cashMovements: cashMovements || [],
          cashShifts: cashShifts || [],
          stockLots: stockLots || [],
          supplierPayments: supplierPayments || [],
          auditLog: auditLog || [],
          documentSequences: documentSequences || [],
          users: users || [],
          pausedSales: pausedSales || [],
        },
      };

      const jsonStr = JSON.stringify(backupData, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `backup-stocktock-${timestamp}.json`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      const nowStr = new Date().toLocaleDateString('es-AR') + ' ' + new Date().toLocaleTimeString('es-AR');
      setLastBackupDate(nowStr);
    } catch (err: any) {
      console.error('Error generando backup:', err);
      setRestoreError(err?.message || 'Error generando la copia de seguridad.');
    } finally {
      setDownloading(false);
    }
  };

  // 2. Selección y parseo del archivo JSON para Restaurar
  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setRestoreFile(file);
    setRestoreError(null);
    setRestoreSuccess(null);

    try {
      const text = await file.text();
      const json = JSON.parse(text);

      if (!json.meta || !json.database) {
        throw new Error('El archivo no parece ser un respaldo válido de Stock·tock (faltan claves meta/database).');
      }

      setRestoreData(json);
    } catch (err: any) {
      setRestoreError(err?.message || 'Archivo JSON corrupto o inválido.');
      setRestoreData(null);
    }
  };

  // 3. Ejecutar Restauración Masiva
  const handleConfirmRestore = async () => {
    if (!restoreData || !restoreData.database) return;
    setRestoring(true);
    setRestoreError(null);
    setRestoreSuccess(null);

    try {
      const data = restoreData.database;

      if (restoreData.meta?.companyId && restoreData.meta.companyId !== companyId) {
        throw new Error('El respaldo pertenece a otra empresa y no puede restaurarse aquí.');
      }

      // Omitir columnas generadas antes de insertar
      const cleanStock = (data.inventoryStock || []).map(({ available_stock: _a, ...rest }: any) => rest);
      const cleanSales = (data.sales || []).map(({ estimated_gross_margin: _m, ...rest }: any) => rest);

      const ALLOWED_COLUMNS: Record<string, Set<string>> = {
        categories: new Set(['id', 'company_id', 'name', 'slug', 'parent_id', 'created_at']),
        products: new Set([
          'id', 'company_id', 'category_id', 'name', 'description', 'sku', 'barcode',
          'unit_of_measure', 'cost_price', 'sale_price', 'wholesale_price', 'special_price',
          'min_stock_alert', 'max_stock', 'tracks_lots_and_expiry', 'has_variants',
          'image_url', 'storage_location', 'active', 'created_at', 'updated_at',
        ]),
        product_variants: new Set(['id', 'product_id', 'name', 'sku', 'barcode', 'cost_price', 'sale_price', 'active', 'created_at']),
        inventory_stock: new Set(['id', 'company_id', 'warehouse_id', 'product_id', 'variant_id', 'physical_stock', 'reserved_stock', 'updated_at']),
        customers: new Set(['id', 'company_id', 'name', 'tax_id', 'email', 'phone', 'address', 'notes', 'credit_limit', 'price_list', 'active', 'created_at', 'updated_at']),
        customer_payments: new Set(['id', 'company_id', 'customer_id', 'amount', 'payment_method', 'notes', 'receipt_number', 'created_at']),
        suppliers: new Set(['id', 'company_id', 'name', 'tax_id', 'contact_name', 'email', 'phone', 'address', 'notes', 'active', 'created_at', 'updated_at']),
        orders: new Set(['id', 'company_id', 'warehouse_id', 'order_number', 'customer_id', 'customer_name', 'status', 'total_amount', 'notes', 'confirmed_at', 'dispatched_at', 'created_at', 'updated_at']),
        order_items: new Set(['id', 'order_id', 'product_id', 'variant_id', 'product_name', 'quantity_requested', 'quantity_dispatched', 'unit_price', 'subtotal']),
        purchases: new Set(['id', 'company_id', 'warehouse_id', 'supplier_id', 'supplier_name', 'purchase_number', 'status', 'total_amount', 'notes', 'received_at', 'created_at', 'updated_at']),
        purchase_items: new Set(['id', 'purchase_id', 'product_id', 'variant_id', 'product_name', 'quantity_ordered', 'quantity_received', 'unit_cost', 'subtotal']),
        sales: new Set(['id', 'company_id', 'warehouse_id', 'sale_number', 'origin', 'order_id', 'customer_id', 'customer_name', 'total_amount', 'total_cost', 'discount_amount', 'payment_method', 'cash_shift_id', 'notes', 'created_at']),
        sale_items: new Set(['id', 'sale_id', 'product_id', 'variant_id', 'product_name', 'quantity', 'unit_price', 'historical_cost_price', 'subtotal']),
        sale_returns: new Set(['id', 'company_id', 'sale_id', 'warehouse_id', 'return_number', 'total_refund', 'reason', 'cash_shift_id', 'refund_method', 'created_at']),
        sale_return_items: new Set(['id', 'return_id', 'sale_item_id', 'product_id', 'variant_id', 'quantity', 'unit_price', 'subtotal']),
        stock_movements: new Set(['id', 'company_id', 'warehouse_id', 'product_id', 'variant_id', 'movement_type', 'reference_type', 'reference_id', 'quantity', 'balance_physical_after', 'balance_reserved_after', 'balance_available_after', 'unit_cost', 'notes', 'created_at', 'created_by']),
        cash_shifts: new Set(['id', 'company_id', 'warehouse_id', 'shift_type', 'cashier_name', 'initial_cash', 'counted_cash', 'expected_cash', 'cash_difference', 'opened_at', 'closed_at', 'opening_balance', 'expected_balance', 'counted_balance', 'status', 'notes']),
        cash_movements: new Set(['id', 'company_id', 'cash_shift_id', 'type', 'movement_type', 'category', 'amount', 'concept', 'description', 'voucher_number', 'responsible_name', 'created_at']),
        stock_lots: new Set(['id', 'company_id', 'warehouse_id', 'product_id', 'lot_number', 'expiry_date', 'initial_quantity', 'current_quantity', 'unit_cost', 'notes', 'created_at', 'updated_at']),
        supplier_payments: new Set(['id', 'company_id', 'supplier_id', 'payment_order_number', 'amount', 'payment_method', 'notes', 'created_at']),
        audit_log: new Set(['id', 'company_id', 'table_name', 'record_id', 'action', 'old_data', 'new_data', 'created_by', 'created_at']),
        document_sequences: new Set(['company_id', 'doc_type', 'last_number']),
        users: new Set(['id', 'company_id', 'name', 'role', 'pin_hash', 'avatar_color', 'active', 'created_at']),
        paused_sales: new Set(['id', 'company_id', 'customer_id', 'customer_name', 'payload_json', 'total_amount', 'item_count', 'created_by', 'created_at']),
      };

      await withTransaction(async (db) => {
        const upsertTable = async (table: string, rows: any[] | undefined, conflictCols = 'id') => {
          const allowed = ALLOWED_COLUMNS[table];
          if (!allowed || !rows || rows.length === 0) return;
          for (const row of rows) {
            const cols = Object.keys(row).filter((c) => allowed.has(c));
            if (cols.length === 0) continue;
            const placeholders = cols.map(() => '?').join(',');
            const conflictSet = new Set(conflictCols.split(','));
            const updateClause = cols
              .filter((c) => !conflictSet.has(c))
              .map((c) => `${c} = excluded.${c}`)
              .join(', ');
            const sql = updateClause
              ? `INSERT INTO ${table} (${cols.join(',')}) VALUES (${placeholders}) ON CONFLICT(${conflictCols}) DO UPDATE SET ${updateClause}`
              : `INSERT OR IGNORE INTO ${table} (${cols.join(',')}) VALUES (${placeholders})`;
            await db.execute(sql, cols.map((c) => row[c]));
          }
        };

        // Upsert en orden de dependencias
        await upsertTable('categories', data.categories);
        await upsertTable('products', data.products);
        await upsertTable('product_variants', data.productVariants);
        await upsertTable('inventory_stock', cleanStock);
        await upsertTable('customers', data.customers);
        await upsertTable('customer_payments', data.customerPayments);
        await upsertTable('suppliers', data.suppliers);
        await upsertTable('orders', data.orders);
        await upsertTable('order_items', data.orderItems);
        await upsertTable('purchases', data.purchases);
        await upsertTable('purchase_items', data.purchaseItems);
        await upsertTable('sales', cleanSales);
        await upsertTable('sale_items', data.saleItems);
        await upsertTable('sale_returns', data.saleReturns);
        await upsertTable('sale_return_items', data.saleReturnItems);
        await upsertTable('stock_movements', data.stockMovements);
        await upsertTable('cash_shifts', data.cashShifts);
        await upsertTable('cash_movements', data.cashMovements);
        await upsertTable('stock_lots', data.stockLots);
        await upsertTable('supplier_payments', data.supplierPayments);
        await upsertTable('audit_log', data.auditLog);
        await upsertTable('document_sequences', data.documentSequences, 'company_id,doc_type');
        await upsertTable('users', data.users);
        await upsertTable('paused_sales', data.pausedSales);
      });

      setRestoreSuccess(
        `Restauración completada con éxito. Se importaron ${data.products?.length || 0} productos, ${data.sales?.length || 0} ventas y ${data.customers?.length || 0} clientes.`
      );
      setRestoreData(null);
      setRestoreFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err: any) {
      setRestoreError(err?.message || 'Error al restaurar los datos en SQLite.');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4 sm:p-5 space-y-6 shadow-xs font-sans">
      {/* Encabezado */}
      <div className="flex items-center justify-between pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-zinc-900 text-white flex items-center justify-center">
            <Database className="w-3.5 h-3.5" />
          </div>
          <div>
            <h3 className="font-semibold text-zinc-900 dark:text-zinc-100 text-xs uppercase tracking-wider">
              Copia de Seguridad y Restauración de Datos
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Respaldo total de existencias, costos, ventas y clientes en tu computadora
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 px-2.5 py-0.5 rounded text-[11px] font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Datos 100% Privados</span>
        </div>
      </div>

      {/* Sección 1: Descargar Backup */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
        <div className="sm:col-span-2 space-y-1.5">
          <h4 className="text-xs font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider">
            1. Generar Copia de Seguridad (.JSON)
          </h4>
          <p className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
            Descargá en cualquier momento una <strong>copia de seguridad completa en formato JSON</strong> con
            todos los artículos, compras, kardex histórico, cuentas corrientes y clientes.
          </p>
          {lastBackupDate && (
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300 font-semibold flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              <span>Último respaldo descargado: {lastBackupDate}</span>
            </p>
          )}
        </div>

        <div className="flex justify-start sm:justify-end">
          <button
            type="button"
            onClick={handleDownloadFullBackup}
            disabled={downloading}
            className="h-9 px-4 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 active:bg-zinc-950 disabled:opacity-50 text-white text-xs font-bold transition-all flex items-center gap-2 cursor-pointer shadow-xs"
          >
            {downloading ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Empaquetando datos...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>Descargar Backup (.JSON)</span>
              </>
            )}
          </button>
        </div>
      </div>

      <hr className="border-zinc-100 dark:border-zinc-800" />

      {/* Sección 2: Restaurar Backup */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h4 className="text-xs font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5 text-zinc-700 dark:text-zinc-300" />
              <span>2. Restaurar Copia de Seguridad</span>
            </h4>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              Selecciona un archivo <code>backup-stocktock-*.json</code> previo para restablecer los registros de tu negocio.
            </p>
          </div>

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleSelectRestoreFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={restoring}
              className="h-8 px-3.5 rounded-lg bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800/60 border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
            >
              <Upload className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
              <span>Seleccionar Archivo JSON</span>
            </button>
          </div>
        </div>

        {/* Mensaje de error al cargar JSON */}
        {restoreError && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-800 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{restoreError}</span>
          </div>
        )}

        {/* Mensaje de éxito al restaurar */}
        {restoreSuccess && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{restoreSuccess}</span>
          </div>
        )}

        {/* Previsualización del archivo de Backup antes de confirmar */}
        {restoreData && (
          <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCheck className="w-4 h-4 text-emerald-600" />
                <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                  Respaldo verificado: {restoreFile?.name}
                </span>
              </div>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono">
                Emitido: {new Date(restoreData.meta?.exportedAt || '').toLocaleString('es-AR')}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block">Productos</span>
                <strong className="font-mono text-zinc-900 dark:text-zinc-100">
                  {restoreData.meta?.recordCounts?.products ?? restoreData.database?.products?.length ?? 0}
                </strong>
              </div>
              <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block">Ventas</span>
                <strong className="font-mono text-zinc-900 dark:text-zinc-100">
                  {restoreData.meta?.recordCounts?.sales ?? restoreData.database?.sales?.length ?? 0}
                </strong>
              </div>
              <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block">Clientes</span>
                <strong className="font-mono text-zinc-900 dark:text-zinc-100">
                  {restoreData.meta?.recordCounts?.customers ?? restoreData.database?.customers?.length ?? 0}
                </strong>
              </div>
              <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block">Mov. Kardex</span>
                <strong className="font-mono text-zinc-900 dark:text-zinc-100">
                  {restoreData.meta?.recordCounts?.stockMovements ?? restoreData.database?.stockMovements?.length ?? 0}
                </strong>
              </div>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRestoreData(null);
                  setRestoreFile(null);
                }}
                disabled={restoring}
                className="h-8 px-3 rounded-lg bg-zinc-200 hover:bg-zinc-300 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                disabled={restoring}
                className="h-8 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                {restoring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{restoring ? 'Restaurando...' : 'Confirmar y Restaurar Datos'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
