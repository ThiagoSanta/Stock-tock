import { getDb, uuid, now } from '@/utils/db/database';
import { StockMovement, StockMovementType } from '@/core/domain/inventory/types';
import {
  IInventoryRepository,
  InventoryStockDetailed,
  StockMovementDetailed,
  AdjustStockDTO,
  TransferStockDTO,
  TransferStockResult,
} from '@/core/application/ports/IInventoryRepository';

export class SqliteInventoryRepository implements IInventoryRepository {

  async getStockBalance(companyId: string, warehouseId?: string): Promise<InventoryStockDetailed[]> {
    const db = await getDb();
    const sql = warehouseId
      ? `SELECT s.*, p.name as p_name, p.sku as p_sku, p.unit_of_measure, p.cost_price, p.sale_price,
                p.min_stock_alert, w.name as w_name
         FROM inventory_stock s
         JOIN products p ON p.id = s.product_id
         JOIN warehouses w ON w.id = s.warehouse_id
         WHERE s.company_id = ? AND s.warehouse_id = ?`
      : `SELECT s.*, p.name as p_name, p.sku as p_sku, p.unit_of_measure, p.cost_price, p.sale_price,
                p.min_stock_alert, w.name as w_name
         FROM inventory_stock s
         JOIN products p ON p.id = s.product_id
         JOIN warehouses w ON w.id = s.warehouse_id
         WHERE s.company_id = ?`;
    const rows = await db.select<any[]>(sql, warehouseId ? [companyId, warehouseId] : [companyId]);
    return (rows || []).map((r) => ({
      id: r.id,
      productId: r.product_id,
      productName: r.p_name || 'Producto Desconocido',
      sku: r.p_sku || 'S/SKU',
      unitOfMeasure: r.unit_of_measure || 'UNIDAD',
      costPrice: Number(r.cost_price || 0),
      salePrice: Number(r.sale_price || 0),
      warehouseId: r.warehouse_id,
      warehouseName: r.w_name || 'Depósito Central',
      physicalStock: Number(r.physical_stock),
      reservedStock: Number(r.reserved_stock),
      availableStock: Number(r.available_stock),
      minStockAlert: Number(r.min_stock_alert || 0),
      totalValuation: Number(r.physical_stock) * Number(r.cost_price || 0),
    }));
  }

  async getKardexMovements(
    companyId: string,
    options?: { limit?: number; type?: string; productId?: string }
  ): Promise<StockMovementDetailed[]> {
    const db = await getDb();
    let sql = `SELECT m.*, p.name as p_name, p.sku as p_sku, w.name as w_name
               FROM stock_movements m
               JOIN products p ON p.id = m.product_id
               JOIN warehouses w ON w.id = m.warehouse_id
               WHERE m.company_id = ?`;
    const params: any[] = [companyId];
    if (options?.type && options.type !== 'ALL') { sql += ' AND m.movement_type = ?'; params.push(options.type); }
    if (options?.productId) { sql += ' AND m.product_id = ?'; params.push(options.productId); }
    sql += ' ORDER BY m.created_at DESC LIMIT ?';
    params.push(options?.limit ?? 50);

    const rows = await db.select<any[]>(sql, params);
    return (rows || []).map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      movementType: r.movement_type as StockMovementType,
      productId: r.product_id,
      productName: r.p_name || 'Producto',
      sku: r.p_sku || '',
      warehouseName: r.w_name || 'Depósito',
      quantity: Number(r.quantity),
      balancePhysicalAfter: Number(r.balance_physical_after),
      balanceAvailableAfter: Number(r.balance_available_after),
      unitCost: r.unit_cost != null ? Number(r.unit_cost) : undefined,
      notes: r.notes ?? undefined,
      referenceType: r.reference_type ?? undefined,
    }));
  }

  async adjustStock(dto: AdjustStockDTO): Promise<StockMovement> {
    const db = await getDb();

    const rows = await db.select<any[]>(
      `SELECT * FROM inventory_stock
       WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
       AND (variant_id IS NULL OR variant_id = ?)`,
      [dto.companyId, dto.warehouseId, dto.productId, dto.variantId ?? null]
    );

    const stockRow = rows[0];
    const stockId = stockRow?.id ?? uuid();
    const prevPhysical = stockRow ? Number(stockRow.physical_stock) : 0;
    const prevReserved = stockRow ? Number(stockRow.reserved_stock) : 0;

    let newPhysical = prevPhysical;
    const movType: StockMovementType = dto.type;
    if (dto.type === 'INGRESO_AJUSTE') {
      newPhysical += dto.quantity;
    } else {
      if (prevPhysical - prevReserved < dto.quantity) {
        throw new Error(`Stock insuficiente. Disponible: ${prevPhysical - prevReserved}`);
      }
      newPhysical -= dto.quantity;
    }

    if (!stockRow) {
      await db.execute(
        `INSERT INTO inventory_stock (id, company_id, warehouse_id, product_id, variant_id, physical_stock, reserved_stock)
         VALUES (?,?,?,?,?,?,0)`,
        [stockId, dto.companyId, dto.warehouseId, dto.productId, dto.variantId ?? null, newPhysical]
      );
    } else {
      await db.execute(
        'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
        [newPhysical, stockId]
      );
    }

    const movId = uuid();
    const createdAt = now();
    const newAvailable = newPhysical - prevReserved;
    await db.execute(
      `INSERT INTO stock_movements
         (id, company_id, warehouse_id, product_id, variant_id, movement_type, reference_type, reference_id,
          quantity, balance_physical_after, balance_reserved_after, balance_available_after, notes, created_at, created_by)
       VALUES (?,?,?,?,?,?,'MANUAL_ADJUSTMENT',?,?,?,?,?,?,?,?)`,
      [movId, dto.companyId, dto.warehouseId, dto.productId, dto.variantId ?? null,
       movType, movId, dto.quantity, newPhysical, prevReserved, newAvailable, dto.reason, createdAt, 'local-user']
    );

    return {
      id: movId,
      companyId: dto.companyId,
      warehouseId: dto.warehouseId,
      productId: dto.productId,
      variantId: dto.variantId,
      type: movType,
      quantity: dto.quantity,
      balancePhysicalAfter: newPhysical,
      referenceType: 'MANUAL_ADJUSTMENT',
      referenceId: movId,
      notes: dto.reason,
      userId: 'local-user',
      createdAt,
    };
  }

  async transferStock(dto: TransferStockDTO): Promise<TransferStockResult> {
    const db = await getDb();
    const transferId = uuid();

    const originRows = await db.select<any[]>(
      `SELECT * FROM inventory_stock
       WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
       AND (variant_id IS NULL OR variant_id = ?)`,
      [dto.companyId, dto.originWarehouseId, dto.productId, dto.variantId ?? null]
    );
    const origin = originRows[0];
    if (!origin) throw new Error('No hay registro de stock en el depósito de origen.');
    const originPhysical = Number(origin.physical_stock);
    const originReserved = Number(origin.reserved_stock);
    if (originPhysical - originReserved < dto.quantity) {
      throw new Error(`Stock insuficiente en origen. Disponible: ${originPhysical - originReserved}`);
    }

    const newOriginPhysical = originPhysical - dto.quantity;
    await db.execute(
      'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
      [newOriginPhysical, origin.id]
    );

    const destRows = await db.select<any[]>(
      `SELECT * FROM inventory_stock
       WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
       AND (variant_id IS NULL OR variant_id = ?)`,
      [dto.companyId, dto.destinationWarehouseId, dto.productId, dto.variantId ?? null]
    );
    if (destRows.length > 0) {
      const dest = destRows[0];
      await db.execute(
        'UPDATE inventory_stock SET physical_stock = physical_stock + ? WHERE id = ?',
        [dto.quantity, dest.id]
      );
    } else {
      await db.execute(
        `INSERT INTO inventory_stock (id, company_id, warehouse_id, product_id, variant_id, physical_stock, reserved_stock)
         VALUES (?,?,?,?,?,?,0)`,
        [uuid(), dto.companyId, dto.destinationWarehouseId, dto.productId, dto.variantId ?? null, dto.quantity]
      );
    }

    await db.execute(
      `INSERT INTO stock_movements
         (id, company_id, warehouse_id, product_id, movement_type, reference_type, reference_id,
          quantity, balance_physical_after, balance_reserved_after, balance_available_after, notes)
       VALUES (?,?,?,?,'TRANSFERENCIA_SALIDA','MANUAL_ADJUSTMENT',?,?,?,?,?,?)`,
      [uuid(), dto.companyId, dto.originWarehouseId, dto.productId, transferId,
       dto.quantity, newOriginPhysical, originReserved, newOriginPhysical - originReserved,
       dto.reason ?? 'Transferencia entre depósitos']
    );
    const destPhysicalAfter = (destRows[0] ? Number(destRows[0].physical_stock) : 0) + dto.quantity;
    await db.execute(
      `INSERT INTO stock_movements
         (id, company_id, warehouse_id, product_id, movement_type, reference_type, reference_id,
          quantity, balance_physical_after, balance_reserved_after, balance_available_after, notes)
       VALUES (?,?,?,?,'TRANSFERENCIA_ENTRADA','MANUAL_ADJUSTMENT',?,?,?,0,?,?)`,
      [uuid(), dto.companyId, dto.destinationWarehouseId, dto.productId, transferId,
       dto.quantity, destPhysicalAfter, destPhysicalAfter, dto.reason ?? 'Transferencia entre depósitos']
    );

    const transferNumber = `TRF-${Date.now().toString().slice(-6)}`;
    return {
      transferNumber,
      productId: dto.productId,
      quantity: dto.quantity,
      originWarehouseId: dto.originWarehouseId,
      destinationWarehouseId: dto.destinationWarehouseId,
      createdAt: now(),
    };
  }
}
