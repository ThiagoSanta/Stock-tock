import { getDb, uuid, now } from '@/utils/db/database';
import { Order, OrderStatus } from '@/core/domain/orders/types';
import { Sale } from '@/core/domain/sales/types';
import { IOrderRepository, CreateOrderDTO } from '@/core/application/ports/IOrderRepository';

export class SqliteOrderRepository implements IOrderRepository {

  async findById(orderId: string): Promise<Order | null> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id,
              oi.product_name, oi.quantity_requested, oi.quantity_dispatched, oi.unit_price, oi.subtotal
       FROM orders o
       LEFT JOIN order_items oi ON oi.order_id = o.id
       WHERE o.id = ?`,
      [orderId]
    );
    if (!rows || rows.length === 0) return null;
    const r0 = rows[0];
    const order: Order = {
      id: r0.id,
      companyId: r0.company_id,
      warehouseId: r0.warehouse_id,
      orderNumber: r0.order_number,
      customerId: r0.customer_id ?? undefined,
      customerName: r0.customer_name,
      status: r0.status as OrderStatus,
      totalAmount: Number(r0.total_amount),
      notes: r0.notes ?? undefined,
      confirmedAt: r0.confirmed_at ?? undefined,
      dispatchedAt: r0.dispatched_at ?? undefined,
      createdAt: r0.created_at,
      updatedAt: r0.updated_at,
      items: [],
    };
    for (const r of rows) {
      if (r.item_id) {
        order.items.push({
          id: r.item_id,
          orderId,
          productId: r.product_id,
          variantId: r.variant_id ?? undefined,
          productName: r.product_name,
          quantityRequested: Number(r.quantity_requested),
          quantityDispatched: Number(r.quantity_dispatched || 0),
          unitPrice: Number(r.unit_price),
          subtotal: Number(r.subtotal),
        });
      }
    }
    return order;
  }

  async findOrders(companyId: string, status?: OrderStatus): Promise<Order[]> {
    const db = await getDb();
    const sql = status
      ? 'SELECT id FROM orders WHERE company_id = ? AND status = ? ORDER BY created_at DESC'
      : 'SELECT id FROM orders WHERE company_id = ? ORDER BY created_at DESC';
    const rows = await db.select<any[]>(sql, status ? [companyId, status] : [companyId]);
    const result: Order[] = [];
    for (const r of rows || []) {
      const o = await this.findById(r.id);
      if (o) result.push(o);
    }
    return result;
  }

  async createOrder(dto: CreateOrderDTO): Promise<Order> {
    const db = await getDb();
    const id = uuid();
    const orderNumber = `PED-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
    const totalAmount = dto.items.reduce((s, i) => s + i.quantityRequested * i.unitPrice, 0);

    await db.execute(
      `INSERT INTO orders (id, company_id, warehouse_id, customer_id, customer_name, order_number,
         status, total_amount, notes)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, dto.companyId, dto.warehouseId, dto.customerId ?? null, dto.customerName,
       orderNumber, 'BORRADOR', totalAmount, dto.notes ?? null]
    );

    for (const item of dto.items) {
      await db.execute(
        `INSERT INTO order_items (id, order_id, product_id, variant_id, product_name, quantity_requested, quantity_dispatched, unit_price, subtotal)
         VALUES (?,?,?,?,?,?,0,?,?)`,
        [uuid(), id, item.productId, item.variantId ?? null, item.productName,
         item.quantityRequested, item.unitPrice, item.quantityRequested * item.unitPrice]
      );
    }
    return (await this.findById(id))!;
  }

  async confirmOrder(orderId: string, companyId: string): Promise<Order> {
    const db = await getDb();
    const order = await this.findById(orderId);
    if (!order) throw new Error('Pedido no encontrado.');

    for (const item of order.items) {
      const stockRows = await db.select<any[]>(
        `SELECT * FROM inventory_stock
         WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
         AND (variant_id IS NULL OR variant_id = ?)`,
        [companyId, order.warehouseId, item.productId, item.variantId ?? null]
      );
      const stock = stockRows[0];
      if (!stock) throw new Error(`Sin stock registrado para "${item.productName}"`);
      const available = Number(stock.physical_stock) - Number(stock.reserved_stock);
      if (available < item.quantityRequested) {
        throw new Error(`Stock insuficiente para confirmar "${item.productName}". Disponible: ${available}`);
      }
      await db.execute(
        'UPDATE inventory_stock SET reserved_stock = reserved_stock + ? WHERE id = ?',
        [item.quantityRequested, stock.id]
      );
    }

    await db.execute(
      'UPDATE orders SET status = ?, confirmed_at = ? WHERE id = ?',
      ['CONFIRMADO', now(), orderId]
    );
    return (await this.findById(orderId))!;
  }

  async dispatchOrder(orderId: string, companyId: string): Promise<{ order: Order; sale: Sale }> {
    const db = await getDb();
    const order = await this.findById(orderId);
    if (!order) throw new Error('Pedido no encontrado.');
    if (order.status !== 'CONFIRMADO' && order.status !== 'EN_PREPARACION') {
      throw new Error('El pedido debe estar confirmado para despacharse.');
    }

    const saleId = uuid();
    const saleNumber = `VTA-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
    const createdAt = now();

    let totalCost = 0;
    for (const item of order.items) {
      const prodRows = await db.select<any[]>('SELECT cost_price FROM products WHERE id = ?', [item.productId]);
      const costPrice = prodRows[0] ? Number(prodRows[0].cost_price || 0) : 0;
      totalCost += costPrice * item.quantityRequested;
    }

    await db.execute(
      `INSERT INTO sales (id, company_id, warehouse_id, sale_number, origin, order_id,
         customer_id, customer_name, total_amount, total_cost, payment_method, notes, created_at)
       VALUES (?,?,?,?,'PEDIDO_DESPACHADO',?,?,?,?,?,'TRANSFERENCIA',?,?)`,
      [saleId, companyId, order.warehouseId, saleNumber, orderId,
       order.customerId ?? null, order.customerName, order.totalAmount, totalCost,
       `Despacho de pedido ${order.orderNumber}`, createdAt]
    );

    for (const item of order.items) {
      const stockRows = await db.select<any[]>(
        `SELECT * FROM inventory_stock
         WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
         AND (variant_id IS NULL OR variant_id = ?)`,
        [companyId, order.warehouseId, item.productId, item.variantId ?? null]
      );
      const stock = stockRows[0];
      const newPhysical = Number(stock.physical_stock) - item.quantityRequested;
      const newReserved = Math.max(0, Number(stock.reserved_stock) - item.quantityRequested);
      await db.execute(
        'UPDATE inventory_stock SET physical_stock = ?, reserved_stock = ? WHERE id = ?',
        [newPhysical, newReserved, stock.id]
      );

      const prodRows = await db.select<any[]>('SELECT cost_price FROM products WHERE id = ?', [item.productId]);
      const costPrice = prodRows[0] ? Number(prodRows[0].cost_price || 0) : 0;

      await db.execute(
        `INSERT INTO sale_items (id, sale_id, product_id, variant_id, product_name, quantity, unit_price, historical_cost_price, subtotal)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [uuid(), saleId, item.productId, item.variantId ?? null, item.productName,
         item.quantityRequested, item.unitPrice, costPrice, item.quantityRequested * item.unitPrice]
      );

      await db.execute(
        `INSERT INTO stock_movements
           (id, company_id, warehouse_id, product_id, movement_type, reference_type, reference_id,
            quantity, balance_physical_after, balance_reserved_after, balance_available_after)
         VALUES (?,?,?,?,'SALIDA_VENTA','SALE',?,?,?,?,?)`,
        [uuid(), companyId, order.warehouseId, item.productId, saleId,
         item.quantityRequested, newPhysical, newReserved, newPhysical - newReserved]
      );

      await db.execute(
        'UPDATE order_items SET quantity_dispatched = quantity_requested WHERE id = ?',
        [item.id]
      );
    }

    await db.execute(
      'UPDATE orders SET status = ?, dispatched_at = ? WHERE id = ?',
      ['DESPACHADO_TOTAL', createdAt, orderId]
    );

    const updatedOrder = (await this.findById(orderId))!;
    const sale: Sale = {
      id: saleId,
      companyId,
      saleNumber,
      origin: 'PEDIDO_DESPACHADO',
      orderId: updatedOrder.id,
      customerId: order.customerId,
      customerName: order.customerName,
      items: [],
      totalAmount: order.totalAmount,
      totalCost,
      estimatedGrossMargin: order.totalAmount - totalCost,
      paymentMethod: 'TRANSFERENCIA',
      createdAt,
    };
    return { order: updatedOrder, sale };
  }

  async cancelOrder(orderId: string, companyId: string): Promise<Order> {
    const db = await getDb();
    const order = await this.findById(orderId);
    if (!order) throw new Error('Pedido no encontrado.');

    if (order.status === 'CONFIRMADO' || order.status === 'EN_PREPARACION') {
      for (const item of order.items) {
        await db.execute(
          `UPDATE inventory_stock SET reserved_stock = MAX(0, reserved_stock - ?)
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?`,
          [item.quantityRequested, companyId, order.warehouseId, item.productId]
        );
      }
    }

    await db.execute('UPDATE orders SET status = ? WHERE id = ?', ['CANCELADO', orderId]);
    return (await this.findById(orderId))!;
  }
}
