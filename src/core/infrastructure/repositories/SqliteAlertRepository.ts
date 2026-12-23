import { getDb } from '@/utils/db/database';
import { IAlertRepository } from '@/core/application/ports/IAlertRepository';
import { SystemAlert, InventoryExportRow, AlertSeverity } from '@/core/domain/alerts/types';

export class SqliteAlertRepository implements IAlertRepository {

  async getSystemAlerts(companyId: string): Promise<SystemAlert[]> {
    const db = await getDb();
    const alerts: SystemAlert[] = [];

    const stockRows = await db.select<any[]>(
      `SELECT s.id, s.physical_stock, s.reserved_stock, s.available_stock,
              p.id as p_id, p.name as p_name, p.sku, p.min_stock_alert, p.max_stock,
              w.id as w_id, w.name as w_name
       FROM inventory_stock s
       JOIN products p ON p.id = s.product_id
       JOIN warehouses w ON w.id = s.warehouse_id
       WHERE s.company_id = ? AND p.active = 1 AND w.active = 1`,
      [companyId]
    );

    for (const row of stockRows || []) {
      const available = Number(row.available_stock || 0);
      const physical = Number(row.physical_stock || 0);
      const minAlert = Number(row.min_stock_alert || 0);
      const maxStock = row.max_stock ? Number(row.max_stock) : null;

      if (available <= 0) {
        alerts.push({
          id: `out-${row.id}`,
          type: 'STOCK_OUT',
          severity: 'CRITICAL',
          title: `Quiebre de stock: ${row.p_name}`,
          description: `Stock disponible en ${row.w_name} es 0 (${row.reserved_stock} un. reservadas). No se pueden emitir nuevas ventas.`,
          warehouseName: row.w_name,
          productId: row.p_id,
          productName: row.p_name,
          actionUrl: '/compras',
          actionLabel: 'Crear Orden de Compra',
          createdAt: new Date().toISOString(),
        });
      } else if (minAlert > 0 && available <= minAlert) {
        alerts.push({
          id: `low-${row.id}`,
          type: 'LOW_STOCK',
          severity: 'WARNING',
          title: `Stock mínimo alcanzado: ${row.p_name}`,
          description: `Stock disponible (${available}) en ${row.w_name} ≤ mínimo (${minAlert}).`,
          warehouseName: row.w_name,
          productId: row.p_id,
          productName: row.p_name,
          actionUrl: '/compras',
          actionLabel: 'Crear Orden de Compra',
          createdAt: new Date().toISOString(),
        });
      } else if (maxStock && physical > maxStock) {
        alerts.push({
          id: `over-${row.id}`,
          type: 'OVER_STOCK',
          severity: 'INFO',
          title: `Sobrestock: ${row.p_name}`,
          description: `Stock físico (${physical}) en ${row.w_name} supera el máximo (${maxStock}).`,
          warehouseName: row.w_name,
          productId: row.p_id,
          productName: row.p_name,
          actionUrl: '/inventario',
          actionLabel: 'Ver inventario',
          createdAt: new Date().toISOString(),
        });
      }
    }

    const order: Record<AlertSeverity, number> = { CRITICAL: 0, WARNING: 1, INFO: 2 };
    return alerts.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  }

  async getInventoryExportData(companyId: string): Promise<InventoryExportRow[]> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      `SELECT s.physical_stock, s.reserved_stock, s.available_stock,
              p.id as product_id, p.sku, p.name as product_name,
              p.cost_price, p.sale_price, p.min_stock_alert, p.max_stock,
              w.name as warehouse_name
       FROM inventory_stock s
       JOIN products p ON p.id = s.product_id
       JOIN warehouses w ON w.id = s.warehouse_id
       WHERE s.company_id = ? AND p.active = 1 AND w.active = 1
       ORDER BY p.name ASC`,
      [companyId]
    );

    return (rows || []).map((r) => {
      const physical = Number(r.physical_stock || 0);
      const reserved = Number(r.reserved_stock || 0);
      const available = Number(r.available_stock || 0);
      const minAlert = Number(r.min_stock_alert || 0);
      const maxStock = r.max_stock != null ? Number(r.max_stock) : null;
      const costPrice = Number(r.cost_price || 0);

      let status: InventoryExportRow['status'] = 'OPTIMO';
      if (available <= 0) status = 'QUIEBRE';
      else if (minAlert > 0 && available <= minAlert) status = 'BAJO_STOCK';
      else if (maxStock && physical > maxStock) status = 'SOBRESTOCK';

      return {
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        warehouseName: r.warehouse_name,
        physicalStock: physical,
        reservedStock: reserved,
        availableStock: available,
        minStockAlert: minAlert,
        costPrice,
        salePrice: Number(r.sale_price || 0),
        totalValuation: physical * costPrice,
        status,
      };
    });
  }
}
