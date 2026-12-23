import { getDb, withTransaction, nextDocumentNumber, uuid, now } from '@/utils/db/database';
import { deductLotsFEFO } from '@/utils/db/lotDeduction';
import { PaymentMethod, Sale } from '@/core/domain/sales/types';
import {
  ISaleRepository,
  CreateDirectSaleDTO,
  SaleWithDetails,
} from '@/core/application/ports/ISaleRepository';

export class SqliteSaleRepository implements ISaleRepository {

  async createDirectSale(dto: CreateDirectSaleDTO): Promise<Sale> {
    return withTransaction(async (db) => {
      const saleId = uuid();
      const saleNumber = await nextDocumentNumber(db, dto.companyId, 'SALE', 'VTA');
      const createdAt = now();

      // Consolidar cantidades por (productId, variantId) para validar stock real ante líneas repetidas
      const requiredByKey = new Map<string, { productId: string; variantId: string | null; name: string; qty: number }>();
      let rawSubtotal = 0;
      let totalCost = 0;

      for (const item of dto.items) {
        const key = `${item.productId}::${item.variantId ?? ''}`;
        const prev = requiredByKey.get(key);
        if (prev) {
          prev.qty += item.quantity;
        } else {
          requiredByKey.set(key, {
            productId: item.productId,
            variantId: item.variantId ?? null,
            name: item.productName,
            qty: item.quantity,
          });
        }
        rawSubtotal += item.quantity * item.unitPrice;
        totalCost += item.quantity * (item.costPrice ?? 0);
      }

      for (const req of requiredByKey.values()) {
        const stockRows = await db.select<any[]>(
          `SELECT * FROM inventory_stock
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
           AND variant_id IS ?`,
          [dto.companyId, dto.warehouseId, req.productId, req.variantId]
        );
        const stock = stockRows[0];
        const available = stock ? Number(stock.available_stock) : 0;
        if (available < req.qty) {
          throw new Error(`Stock insuficiente para "${req.name}". Disponible: ${available}`);
        }
      }

      const discountAmount = Math.max(0, Number(dto.discountAmount ?? 0));
      const totalAmount = Math.max(0, Math.round((rawSubtotal - discountAmount) * 100) / 100);

      // Resolver turno de caja abierto si no se pasó explícitamente
      let cashShiftId = dto.cashShiftId ?? null;
      if (!cashShiftId) {
        const shiftRows = await db.select<{ id: string }[]>(
          "SELECT id FROM cash_shifts WHERE company_id = ? AND status = 'ABIERTO' ORDER BY opened_at DESC LIMIT 1",
          [dto.companyId]
        );
        cashShiftId = shiftRows?.[0]?.id ?? null;
      }

      await db.execute(
        `INSERT INTO sales (id, company_id, warehouse_id, sale_number, origin,
           customer_id, customer_name, total_amount, total_cost, discount_amount, payment_method, cash_shift_id, notes, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [saleId, dto.companyId, dto.warehouseId, saleNumber, 'VENTA_DIRECTA_MOSTRADOR',
         dto.customerId ?? null, dto.customerName ?? 'Consumidor Final',
         totalAmount, totalCost, discountAmount, dto.paymentMethod, cashShiftId, dto.notes ?? null, createdAt]
      );

      for (const item of dto.items) {
        await db.execute(
          `INSERT INTO sale_items (id, sale_id, product_id, variant_id, product_name, quantity, unit_price, historical_cost_price, subtotal)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [uuid(), saleId, item.productId, item.variantId ?? null, item.productName,
           item.quantity, item.unitPrice, item.costPrice ?? 0, item.quantity * item.unitPrice]
        );

        const stockRows = await db.select<any[]>(
          `SELECT * FROM inventory_stock
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
           AND variant_id IS ?`,
          [dto.companyId, dto.warehouseId, item.productId, item.variantId ?? null]
        );
        const stock = stockRows[0];
        const newPhysical = Number(stock.physical_stock) - item.quantity;
        await db.execute(
          'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
          [newPhysical, stock.id]
        );

        await deductLotsFEFO(db, dto.companyId, dto.warehouseId, item.productId, item.quantity);

        await db.execute(
          `INSERT INTO stock_movements
             (id, company_id, warehouse_id, product_id, variant_id, movement_type,
              reference_type, reference_id, quantity, balance_physical_after,
              balance_reserved_after, balance_available_after, unit_cost, created_at)
           VALUES (?,?,?,?,?,'SALIDA_VENTA','SALE',?,?,?,?,?,?,?)`,
          [uuid(), dto.companyId, dto.warehouseId, item.productId, item.variantId ?? null,
           saleId, item.quantity, newPhysical, Number(stock.reserved_stock),
           newPhysical - Number(stock.reserved_stock), item.costPrice ?? 0, createdAt]
        );
      }

      return {
        id: saleId,
        companyId: dto.companyId,
        saleNumber,
        origin: 'VENTA_DIRECTA_MOSTRADOR',
        customerId: dto.customerId,
        customerName: dto.customerName ?? 'Consumidor Final',
        items: dto.items.map((it, idx) => ({
          id: `${saleId}-${idx}`,
          saleId,
          productId: it.productId,
          variantId: it.variantId,
          productName: it.productName,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          historicalCostPrice: it.costPrice ?? 0,
          subtotal: it.quantity * it.unitPrice,
        })),
        totalAmount,
        totalCost,
        estimatedGrossMargin: totalAmount - totalCost,
        paymentMethod: dto.paymentMethod,
        notes: dto.notes,
        createdAt,
      };
    });
  }

  async findRecentSales(companyId: string, limit = 20): Promise<Sale[]> {
    return this.findAllSales(companyId, { limit });
  }

  async findAllSales(
    companyId: string,
    options?: { origin?: string; limit?: number }
  ): Promise<SaleWithDetails[]> {
    const db = await getDb();
    let sql = `SELECT s.*, w.name as warehouse_name
               FROM sales s
               LEFT JOIN warehouses w ON w.id = s.warehouse_id
               WHERE s.company_id = ?`;
    const params: any[] = [companyId];
    if (options?.origin) {
      sql += ' AND s.origin = ?';
      params.push(options.origin);
    }
    sql += ' ORDER BY s.created_at DESC LIMIT ?';
    params.push(options?.limit ?? 100);

    const salesRows = await db.select<any[]>(sql, params);
    if (!salesRows || salesRows.length === 0) return [];

    const saleIds = salesRows.map((r) => r.id);
    const placeholders = saleIds.map(() => '?').join(',');
    const allItemsRows = await db.select<any[]>(
      `SELECT * FROM sale_items WHERE sale_id IN (${placeholders})`,
      saleIds
    );
    const itemsBySaleId = new Map<string, any[]>();
    for (const it of allItemsRows || []) {
      const arr = itemsBySaleId.get(it.sale_id);
      if (arr) arr.push(it);
      else itemsBySaleId.set(it.sale_id, [it]);
    }

    return salesRows.map((r) => {
      const itemsRows = itemsBySaleId.get(r.id) || [];
      const totalAmount = Number(r.total_amount || 0);
      const totalCost = Number(r.total_cost || 0);
      const margin = totalAmount - totalCost;
      const marginPercentage = totalAmount > 0 ? (margin / totalAmount) * 100 : 0;

      return {
        id: r.id,
        companyId: r.company_id,
        saleNumber: r.sale_number,
        origin: r.origin as Sale['origin'],
        orderId: r.order_id ?? undefined,
        customerId: r.customer_id ?? undefined,
        customerName: r.customer_name,
        totalAmount,
        totalCost,
        estimatedGrossMargin: margin,
        marginPercentage,
        warehouseId: r.warehouse_id,
        warehouseName: r.warehouse_name ?? undefined,
        paymentMethod: r.payment_method as PaymentMethod,
        notes: r.notes ?? undefined,
        createdAt: r.created_at,
        items: itemsRows.map((it) => ({
          id: it.id,
          saleId: r.id,
          productId: it.product_id,
          variantId: it.variant_id ?? undefined,
          productName: it.product_name,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unit_price),
          historicalCostPrice: Number(it.historical_cost_price),
          subtotal: Number(it.subtotal),
        })),
      };
    });
  }

  async findSaleById(saleId: string): Promise<SaleWithDetails | null> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      `SELECT s.*, w.name as warehouse_name
       FROM sales s
       LEFT JOIN warehouses w ON w.id = s.warehouse_id
       WHERE s.id = ?`,
      [saleId]
    );
    if (!rows || rows.length === 0) return null;
    const r = rows[0];
    const itemsRows = await db.select<any[]>(
      'SELECT * FROM sale_items WHERE sale_id = ?',
      [saleId]
    );
    const totalAmount = Number(r.total_amount || 0);
    const totalCost = Number(r.total_cost || 0);
    const margin = totalAmount - totalCost;
    const marginPercentage = totalAmount > 0 ? (margin / totalAmount) * 100 : 0;

    return {
      id: r.id,
      companyId: r.company_id,
      saleNumber: r.sale_number,
      origin: r.origin as Sale['origin'],
      orderId: r.order_id ?? undefined,
      customerId: r.customer_id ?? undefined,
      customerName: r.customer_name,
      totalAmount,
      totalCost,
      estimatedGrossMargin: margin,
      marginPercentage,
      warehouseId: r.warehouse_id,
      warehouseName: r.warehouse_name ?? undefined,
      paymentMethod: r.payment_method as PaymentMethod,
      notes: r.notes ?? undefined,
      createdAt: r.created_at,
      items: (itemsRows || []).map((it) => ({
        id: it.id,
        saleId: r.id,
        productId: it.product_id,
        variantId: it.variant_id ?? undefined,
        productName: it.product_name,
        quantity: Number(it.quantity),
        unitPrice: Number(it.unit_price),
        historicalCostPrice: Number(it.historical_cost_price),
        subtotal: Number(it.subtotal),
      })),
    };
  }
}
