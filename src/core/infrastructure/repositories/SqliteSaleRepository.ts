import { getDb, uuid, now } from '@/utils/db/database';
import { PaymentMethod, Sale } from '@/core/domain/sales/types';
import {
  ISaleRepository,
  CreateDirectSaleDTO,
  SaleWithDetails,
} from '@/core/application/ports/ISaleRepository';

export class SqliteSaleRepository implements ISaleRepository {

  async createDirectSale(dto: CreateDirectSaleDTO): Promise<Sale> {
    const db = await getDb();
    const saleId = uuid();
    const saleNumber = `VTA-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
    const createdAt = now();
    let totalAmount = 0;
    let totalCost = 0;

    for (const item of dto.items) {
      const stockRows = await db.select<any[]>(
        `SELECT * FROM inventory_stock
         WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
         AND (variant_id IS NULL OR variant_id = ?)`,
        [dto.companyId, dto.warehouseId, item.productId, item.variantId ?? null]
      );
      const stock = stockRows[0];
      const available = stock ? Number(stock.available_stock) : 0;
      if (available < item.quantity) {
        throw new Error(`Stock insuficiente para "${item.productName}". Disponible: ${available}`);
      }
      totalAmount += item.quantity * item.unitPrice;
      totalCost += item.quantity * (item.costPrice ?? 0);
    }

    await db.execute(
      `INSERT INTO sales (id, company_id, warehouse_id, sale_number, origin,
         customer_id, customer_name, total_amount, total_cost, payment_method, notes, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [saleId, dto.companyId, dto.warehouseId, saleNumber, 'VENTA_DIRECTA_MOSTRADOR',
       dto.customerId ?? null, dto.customerName ?? 'Consumidor Final',
       totalAmount, totalCost, dto.paymentMethod, dto.notes ?? null, createdAt]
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
         AND (variant_id IS NULL OR variant_id = ?)`,
        [dto.companyId, dto.warehouseId, item.productId, item.variantId ?? null]
      );
      const stock = stockRows[0];
      const newPhysical = Number(stock.physical_stock) - item.quantity;
      await db.execute(
        'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
        [newPhysical, stock.id]
      );

      await db.execute(
        `INSERT INTO stock_movements
           (id, company_id, warehouse_id, product_id, variant_id, movement_type,
            reference_type, reference_id, quantity, balance_physical_after,
            balance_reserved_after, balance_available_after, unit_cost)
         VALUES (?,?,?,?,?,'SALIDA_VENTA','SALE',?,?,?,?,?,?)`,
        [uuid(), dto.companyId, dto.warehouseId, item.productId, item.variantId ?? null,
         saleId, item.quantity, newPhysical, Number(stock.reserved_stock),
         newPhysical - Number(stock.reserved_stock), item.costPrice ?? 0]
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
    const result: SaleWithDetails[] = [];

    for (const r of salesRows || []) {
      const itemsRows = await db.select<any[]>(
        'SELECT * FROM sale_items WHERE sale_id = ?',
        [r.id]
      );
      const totalAmount = Number(r.total_amount || 0);
      const totalCost = Number(r.total_cost || 0);
      const margin = totalAmount - totalCost;
      const marginPercentage = totalAmount > 0 ? (margin / totalAmount) * 100 : 0;

      result.push({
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
      });
    }

    return result;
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
